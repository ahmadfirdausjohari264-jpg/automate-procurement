"""FastAPI backend for the Automate Procurement web UI."""
import os
import io
import json
import logging
import math
import re
import uuid
import zipfile
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Dict, List, Literal, Optional, Union
from urllib.parse import urlsplit

try:
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:
    pass

from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, ValidationError
from extractors.universal_extractor import UniversalExtractor
from extractors.pdf_extractor import PDFExtractor, fitz

from .ai_providers import EmptyAIResponseError, PROVIDERS, ProviderClient, get_spec, provider_label
from .auth import (
    COOKIE_NAME,
    LoginThrottle,
    bootstrap_admin,
    cookie_samesite,
    cookie_secure,
    current_user,
    decode_token,
    login_throttle,
    make_token,
    session_expiry,
    require_admin,
    user_from_token,
    user_store,
    validate_password,
)
from .email_composer import COMPOSER_ATTACHMENT_EXTENSIONS, build_attachment_zip
from .jobs import JobEditError, job_manager
from .history import HistoryStorageError
from .supplier_store import supplier_store
from .supplier_parser import parse_supplier_files
from .suppliers import SupplierFinder, quota_status, supplier_finder
from .upload_guard import MAX_REQUEST_BYTES, UploadValidationError, save_uploads
from .vsmart_store import (
    QUOTE_EXTENSIONS,
    evaluate_bids,
    validate_case_inputs,
    vsmart_store,
)
from .vsmart_parser import (
    VSMART_DOCUMENT_EXTENSIONS,
    merge_vsmart_input_suggestions,
)
from .vsmart_ai import analyze_vsmart_documents
from .vsmart_catalog import (
    CATALOG_UPLOAD_EXTENSIONS,
    CatalogEvidenceRecord,
    parse_catalog_document,
    parse_catalog_spreadsheet,
    vsmart_catalog_store,
)


class RenameRequest(BaseModel):
    """Body for renaming a saved history entry."""
    title: str


class AssistantMessage(BaseModel):
    role: Literal["user", "assistant"]
    text: str = Field(min_length=1, max_length=12000)


class AssistantChatRequest(BaseModel):
    messages: List[AssistantMessage] = Field(min_length=1, max_length=21)


class LineItemUpdate(BaseModel):
    """Editable fields for one extracted line item."""
    item_no: Optional[str] = Field(None, max_length=100)
    item_name: Optional[str] = Field(None, max_length=500)
    item_number: Optional[str] = Field(None, max_length=200)
    description: Optional[str] = Field(None, max_length=5000)
    qty: Optional[str] = Field(None, max_length=100)
    uom: Optional[str] = Field(None, max_length=100)


class EmailDraftGenerateRequest(BaseModel):
    """Whether to replace an existing editable draft with a fresh one."""
    regenerate: bool = False
    mode: str = "scratch"


class EmailDraftSummaryUpdate(BaseModel):
    """Validated editable values shown in the tender information summary."""
    reference: Optional[str] = Field(None, max_length=1000)
    client: Optional[str] = Field(None, max_length=1000)
    title: Optional[str] = Field(None, max_length=2000)
    item_count: Optional[int] = Field(None, ge=0)
    specification_status: Optional[str] = Field(None, max_length=500)
    supplier: Optional[str] = Field(None, max_length=1000)
    supplier_email: Optional[str] = Field(None, max_length=1000)
    specification_version: Optional[str] = Field(None, max_length=500)
    submission_deadline: Optional[str] = Field(None, max_length=500)
    quotation_deadline: Optional[str] = Field(None, max_length=500)
    delivery_date: Optional[str] = Field(None, max_length=500)
    delivery_address: Optional[str] = Field(None, max_length=5000)
    tender_dates: Optional[List[str]] = Field(None, max_length=100)
    notes: Optional[List[str]] = Field(None, max_length=100)
    generated_at: Optional[str] = Field(None, max_length=500)


class EmailDraftUpdateRequest(BaseModel):
    """Editable fields saved for a supplier email draft."""
    to: str = Field("", max_length=1000)
    cc: str = Field("", max_length=1000)
    bcc: str = Field("", max_length=1000)
    mode: str = "scratch"
    subject: str = Field("", max_length=1000)
    body: str = Field("", max_length=50000)
    template_format: Optional[str] = Field(None, pattern="^(formal|custom)$")
    custom_template: Optional[str] = Field(None, max_length=50000)
    composer_line_items: Optional[List[Dict]] = Field(None, max_length=100)
    composer_requirements: Optional[List[Dict]] = Field(None, max_length=100)
    composer_excluded_supplier_ids: Optional[List[str]] = Field(None, max_length=100)
    composer_file_delivery_address: Optional[str] = Field(None, max_length=5000)
    selected_attachments: List[str] = Field(default_factory=list, max_length=100)
    summary: Optional[EmailDraftSummaryUpdate] = None


class EmailAttachmentZipRequest(BaseModel):
    """Attachment IDs currently selected by the email composer."""
    selected_attachments: List[str] = Field(default_factory=list, max_length=100)


class LoginRequest(BaseModel):
    """Credentials submitted from the login screen."""
    username: str
    password: str


class RegisterRequest(BaseModel):
    username: str = Field(max_length=100)
    password: str = Field(max_length=256)
    confirm_password: str = Field(max_length=256)


class CreateUserRequest(BaseModel):
    """Body for an admin creating a new user."""
    username: str
    password: str
    display_name: Optional[str] = ""
    role: Optional[str] = "user"


class SetPasswordRequest(BaseModel):
    """Body for an admin resetting a user's password."""
    password: str


class AiSettingsRequest(BaseModel):
    """Body for updating the caller's AI provider / key / model.

    Send ``provider`` to switch the active provider, ``api_key`` to set (or
    replace) that provider's key, ``clear_key=true`` to remove it, ``model``
    to change that provider's model, and ``supplier_search_provider`` to
    choose whether supplier search also uses the active provider. Omitted
    fields are left unchanged.
    """
    provider: Optional[str] = None
    supplier_search_provider: Optional[bool] = None
    api_key: Optional[str] = None
    clear_key: bool = False
    model: Optional[str] = None


class SupplierPayload(BaseModel):
    """User-editable fields of a curated supplier directory entry."""
    company_name: Optional[str] = ""
    business_scope: Optional[str] = ""
    website: Optional[str] = ""
    email: Optional[str] = ""
    contact: Optional[str] = ""
    source: Optional[str] = ""
    notes: Optional[str] = ""
    tags: Optional[Union[List[str], str]] = Field(default_factory=list)


class SupplierImportRequest(BaseModel):
    """Bulk-add a list of suppliers (e.g. one run's shortlist) to the directory."""
    suppliers: List[SupplierPayload] = []


class SupplierSearchRequest(BaseModel):
    """Body for a standalone supplier search by item name."""
    name: str = Field(..., min_length=1, max_length=500)
    description: Optional[str] = Field("", max_length=2000)


class VSmartCaseCreate(BaseModel):
    title: str = Field("Untitled valve procurement", max_length=300)
    inputs: Dict = Field(default_factory=dict)


class VSmartCaseUpdate(BaseModel):
    title: Optional[str] = Field(None, max_length=300)
    inputs: Optional[Dict] = None
    rfq_text: Optional[str] = Field(None, max_length=50000)
    suppliers: Optional[List[Dict]] = None
    bids: Optional[List[Dict]] = None
    weights: Optional[Dict[str, float]] = None


class VSmartDiscoveryRequest(BaseModel):
    query: str = Field(..., min_length=8, max_length=1000)
    confirmed_external_search: bool = False


class VSmartRfqReviewRequest(BaseModel):
    reviewed: bool
    note: str = Field("", max_length=2000)


class VSmartSupplierReviewRequest(BaseModel):
    verification_status: str = Field(..., pattern="^(verified|rejected)$")
    note: str = Field("", max_length=2000)


class VSmartQuoteReviewRequest(BaseModel):
    fields: Dict = Field(default_factory=dict)
    reviewed: bool = False


class VSmartEvaluationRequest(BaseModel):
    weights: Dict[str, float] = Field(default_factory=lambda: {
        "technical": 40, "price": 30, "lead_time": 20, "capability": 10,
    })


class VSmartRecommendationReview(BaseModel):
    outcome: str = Field(..., pattern="^(endorsed|not_endorsed|deferred)$")
    rationale: str = Field(..., min_length=5, max_length=4000)


class VSmartCatalogMatchRequest(BaseModel):
    category: str = Field("valve", min_length=1, max_length=120)
    specifications: Dict[str, str] = Field(default_factory=dict)


_DEFAULT_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"]
_SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


def _parse_allowed_origins() -> List[str]:
    """Read ALLOWED_ORIGINS, ignoring wildcards (invalid with credentials)."""
    origins = []
    for value in os.environ.get("ALLOWED_ORIGINS", "").split(","):
        value = value.strip().rstrip("/")
        if value and value != "*":
            origins.append(value)
    return origins or list(_DEFAULT_ORIGINS)


_ALLOWED_ORIGINS = _parse_allowed_origins()


def _origin_allowed(origin: str, request: Request) -> bool:
    """Accept configured origins and the app's own origin (same host)."""
    origin = (origin or "").strip().rstrip("/")
    if not origin:
        return True
    if origin in _ALLOWED_ORIGINS:
        return True
    try:
        parsed = urlsplit(origin)
    except ValueError:
        return False
    host = request.headers.get("host", "")
    return bool(parsed.netloc and host and parsed.netloc.casefold() == host.casefold())


def _set_session_cookie(
    response: Response, request: Request, user: Dict,
    issued_at: Optional[int] = None, expires_at: Optional[int] = None,
) -> int:
    """Issue the httpOnly session cookie with hardened attributes."""
    secure = cookie_secure(request) or cookie_samesite() == "none"
    token = make_token(user, issued_at, expires_at)
    payload = decode_token(token)
    if not payload:
        raise HTTPException(status_code=401, detail="Session expired or invalid")
    expires_at = session_expiry(int(payload["iat"]), int(payload["exp"]))
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=max(0, expires_at - int(datetime.now().timestamp())),
        httponly=True,
        samesite=cookie_samesite(),
        secure=secure,
        path="/",
    )
    return expires_at


class LimitBodySizeMiddleware:
    """Cap request bodies even when Content-Length is absent (chunked uploads)."""

    def __init__(self, app, max_bytes: int):
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http" or not scope.get("path", "").startswith("/api/"):
            await self.app(scope, receive, send)
            return

        received = 0

        async def limited_receive():
            nonlocal received
            message = await receive()
            if message.get("type") == "http.request":
                received += len(message.get("body", b""))
                if received > self.max_bytes:
                    raise HTTPException(status_code=413, detail="Upload is too large.")
            return message

        await self.app(scope, limited_receive, send)


app = FastAPI(title="Automate Procurement API", version="0.1.0")


@app.exception_handler(HistoryStorageError)
async def history_storage_error(request: Request, exc: HistoryStorageError):
    logging.getLogger(__name__).exception("History storage failure", exc_info=exc)
    return JSONResponse(status_code=503, content={
        "detail": "History storage failed. Check server logs and available storage before retrying."
    })


@app.on_event("startup")
def migrate_supplier_business_scope_tags():
    supplier_store.migrate_business_scope_tags()


# Paths that must stay reachable without a session.
_PUBLIC_PATHS = {
    "/api/health",
    "/api/auth/login",
    "/api/auth/register",
    "/api/auth/logout",
    "/api/auth/me",
    "/api/auth/status",
}


@app.middleware("http")
async def require_auth(request: Request, call_next):
    """Gate every /api route behind a valid session cookie.

    Auth endpoints and the health probe stay public so the SPA can render the
    login screen and discover whether any users exist yet.
    """
    path = request.url.path
    if path.startswith("/api") and request.method not in _SAFE_METHODS:
        source = request.headers.get("origin")
        if not source:
            referer = request.headers.get("referer", "")
            if referer:
                parts = urlsplit(referer)
                source = f"{parts.scheme}://{parts.netloc}" if parts.scheme and parts.netloc else "null"
        if source and not _origin_allowed(source, request):
            return JSONResponse(
                status_code=403, content={"detail": "Cross-origin request rejected."}
            )

    if path.startswith("/api") and path not in _PUBLIC_PATHS:
        user = user_from_token(request.cookies.get(COOKIE_NAME))
        if not user:
            return JSONResponse(status_code=401, content={"detail": "Not authenticated"})
        request.state.user = user
    return await call_next(request)


@app.middleware("http")
async def limit_request_body(request: Request, call_next):
    """Reject oversized bodies before FastAPI parses multipart uploads."""
    if request.url.path.startswith("/api/"):
        raw_length = request.headers.get("content-length")
        if raw_length is not None:
            try:
                length = int(raw_length)
            except ValueError:
                return JSONResponse(status_code=400, content={"detail": "Invalid Content-Length."})
            if length > MAX_REQUEST_BYTES:
                return JSONResponse(status_code=413, content={"detail": "Upload is too large."})
    return await call_next(request)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    """Add conservative browser hardening headers to every response."""
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    response.headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
    if request.url.path.startswith("/api"):
        response.headers.setdefault("Cache-Control", "no-store")
    if request.url.scheme == "https":
        response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    return response


# Added last so it is the outermost middleware and also decorates early
# auth/CSRF/body-limit rejections with the right CORS headers. Never combine a
# wildcard with credentials, so origins must be explicit.
app.add_middleware(
    CORSMiddleware,
    allow_origins=_ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(LimitBodySizeMiddleware, max_bytes=MAX_REQUEST_BYTES)


# Create the first admin from ADMIN_USERNAME / ADMIN_PASSWORD on startup.
bootstrap_admin()


@app.get("/api/health")
def health():
    """Liveness probe used to check the backend is up."""
    return {"status": "ok"}


# ------------------------------------------------------------------- auth
registration_throttle = LoginThrottle(max_attempts=10, window_seconds=300)


@app.post("/api/auth/login")
def login(body: LoginRequest, request: Request, response: Response):
    """Verify credentials and set the session cookie."""
    client_ip = request.client.host if request.client else "unknown"
    retry_after = login_throttle.retry_after(client_ip, body.username)
    if retry_after:
        raise HTTPException(
            status_code=429,
            detail="Too many login attempts. Try again later.",
            headers={"Retry-After": str(retry_after)},
        )
    user = user_store.authenticate(body.username, body.password)
    if not user:
        login_throttle.record_failure(client_ip, body.username)
        raise HTTPException(status_code=401, detail="Invalid username or password.")
    login_throttle.reset(client_ip, body.username)
    expires_at = _set_session_cookie(response, request, user)
    return {"user": user, "expires_at": expires_at}


@app.post("/api/auth/register", status_code=201)
def register(body: RegisterRequest, request: Request):
    """Create a non-admin account without signing the user in."""
    client_ip = request.client.host if request.client else "unknown"
    retry_after = registration_throttle.retry_after(client_ip, client_ip)
    if retry_after:
        raise HTTPException(status_code=429, detail="Too many registration attempts. Try again later.",
                            headers={"Retry-After": str(retry_after)})
    registration_throttle.record_failure(client_ip, client_ip)
    if (body.password != body.confirm_password or len(body.password) < 8
            or not any(c.isascii() and c.isalpha() for c in body.password)
            or not any(c.isascii() and c.isdigit() for c in body.password)):
        raise HTTPException(status_code=400, detail="Incorrect password please re-enter")
    try:
        validate_password(body.password, body.username.strip())
    except ValueError:
        raise HTTPException(status_code=400, detail="Incorrect password please re-enter")
    try:
        user_store.create(body.username, body.password, role="user")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ok": True}


@app.post("/api/auth/logout")
def logout(request: Request, response: Response):
    """Clear the session cookie."""
    response.delete_cookie(
        COOKIE_NAME,
        path="/",
        httponly=True,
        samesite=cookie_samesite(),
        secure=cookie_secure(request) or cookie_samesite() == "none",
    )
    return {"ok": True}


@app.get("/api/auth/me")
def me(request: Request):
    """Return the current user, or 401 when not signed in."""
    user = user_from_token(request.cookies.get(COOKIE_NAME))
    if not user:
        raise HTTPException(status_code=401, detail="Not authenticated")
    payload = decode_token(request.cookies.get(COOKIE_NAME, ""))
    if not payload:
        raise HTTPException(status_code=401, detail="Not authenticated")
    return {"user": user, "expires_at": session_expiry(int(payload["iat"]), int(payload["exp"]))}


@app.get("/api/auth/status")
def auth_status():
    """Tell the login screen whether any account exists yet."""
    return {"has_users": user_store.count() > 0}


# ------------------------------------------------------- user admin (admin)
@app.get("/api/users")
def list_users(_: dict = Depends(require_admin)):
    """List all users (admin only)."""
    return {"users": user_store.list()}


@app.post("/api/users")
def create_user(body: CreateUserRequest, _: dict = Depends(require_admin)):
    """Create a new user (admin only)."""
    try:
        user = user_store.create(
            body.username, body.password, body.display_name or "", body.role or "user"
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return user


@app.post("/api/users/{user_id}/password")
def set_user_password(
    user_id: str,
    body: SetPasswordRequest,
    request: Request,
    response: Response,
    admin: dict = Depends(require_admin),
):
    """Reset a user's password (admin only)."""
    try:
        user = user_store.set_password(user_id, body.password)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if user is None:
        raise HTTPException(status_code=404, detail="User not found.")
    # A reset invalidates the target's existing sessions. Keep the admin's own
    # session alive when they reset their own password.
    if admin.get("id") == user_id:
        payload = decode_token(request.cookies.get(COOKIE_NAME, ""))
        if not payload:
            raise HTTPException(status_code=401, detail="Session expired or invalid")
        _set_session_cookie(response, request, user, int(payload["iat"]), int(payload["exp"]))
    return user


@app.delete("/api/users/{user_id}")
def delete_user(user_id: str, admin: dict = Depends(require_admin)):
    """Delete a user (admin only). Cannot delete your own account."""
    if admin.get("id") == user_id:
        raise HTTPException(status_code=400, detail="You cannot delete your own account.")
    if not user_store.delete(user_id):
        raise HTTPException(status_code=404, detail="User not found.")
    return {"ok": True, "id": user_id}


@app.get("/api/admin/history")
def list_all_history(_: dict = Depends(require_admin)):
    """Every user's saved runs, grouped by owner (admin only).

    This is the admin's view of user activity and is kept apart from the
    admin's own history list, which stays scoped to the signed-in account.
    """
    users = {u["id"]: u for u in user_store.list()}
    owners: List[dict] = []
    by_owner: Dict[str, List[dict]] = {}
    for entry in job_manager.history(None):
        owner_id = entry.get("owner") or ""
        by_owner.setdefault(owner_id, []).append(entry)

    for owner_id, entries in by_owner.items():
        user = users.get(owner_id)
        owners.append({
            "owner_id": owner_id,
            "username": (user or {}).get("username") or "legacy",
            "display_name": (user or {}).get("display_name")
            or ("" if user else "Legacy runs (no owner)"),
            "role": (user or {}).get("role") or "",
            "jobs": entries,
        })
    owners.sort(key=lambda o: o["username"].lower())
    return {"owners": owners}



@app.get("/api/quota")
def get_quota():
    """Last-known Google-Search grounding quota state shown in the header."""
    return quota_status()


def _ai_settings_payload(user_id: str) -> dict:
    """Full AI-settings payload: active provider, per-provider keys/models."""
    u = user_store.get(user_id) or {}
    keys = u.get("keys") or {}
    active = get_spec(u.get("ai_provider")).id
    providers = []
    for pid, spec in PROVIDERS.items():
        info = keys.get(pid) or {}
        providers.append(
            {
                "id": pid,
                "label": spec.label,
                "default_model": spec.default_model,
                "models": list(spec.models),
                "key_url": spec.key_url,
                "env_key": spec.env_key,
                "env_key_available": bool(os.environ.get(spec.env_key)),
                "has_api_key": bool(info.get("has_api_key")),
                "api_key_hint": info.get("api_key_hint"),
                "model": u.get(f"{pid}_model"),
            }
        )
    gemini = next(p for p in providers if p["id"] == "gemini")
    return {
        "provider": active,
        "supplier_search_provider": u.get("supplier_search_provider", True),
        "providers": providers,
        # Legacy Gemini-only fields kept for older clients.
        "has_api_key": gemini["has_api_key"],
        "api_key_hint": gemini["api_key_hint"],
        "model": gemini["model"],
        "env_key_available": gemini["env_key_available"],
        "default_model": gemini["default_model"],
        "fallback_models": list(get_spec("gemini").fallback_models),
    }


@app.get("/api/settings/ai")
def get_ai_settings(user: dict = Depends(current_user)):
    """Return the caller's AI settings (masked keys, never raw secrets)."""
    return _ai_settings_payload(user.get("id", ""))


@app.put("/api/settings/ai")
def update_ai_settings(body: AiSettingsRequest, user: dict = Depends(current_user)):
    """Save or clear the caller's AI provider, keys and/or model choices."""
    if body.provider is not None:
        try:
            get_spec(body.provider)
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
    if body.api_key is not None and body.api_key.strip() and len(body.api_key.strip()) < 10:
        raise HTTPException(status_code=400, detail="That API key looks too short.")
    try:
        entry = user_store.set_ai_settings(
            user.get("id", ""),
            provider=body.provider,
            supplier_search_provider=body.supplier_search_provider,
            api_key=body.api_key,
            clear_key=body.clear_key,
            model=body.model,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if entry is None:
        raise HTTPException(status_code=404, detail="User not found.")
    return _ai_settings_payload(user.get("id", ""))


def _parse_skip_files(raw: Optional[str]) -> List[str]:
    """Split the settings textarea into a clean list of filenames to skip."""
    if not raw:
        return []
    parts = raw.replace(",", "\n").splitlines()
    return [p.strip() for p in parts if p.strip()]


def _owner_scope(user: dict) -> Optional[str]:
    """The owner id a request should be limited to.

    Admins see everything (``None`` = no filter); regular users are scoped to
    their own account id.
    """
    return None if user.get("role") == "admin" else user.get("id")


def _user_api_key(user: dict, provider: str = "gemini") -> Optional[str]:
    """The key to use for a request: the user's own for this provider, else env."""
    return user_store.api_key(user.get("id", ""), provider) or None


def _user_settings(user: dict) -> dict:
    """The caller's stored AI settings record (empty dict when unknown)."""
    return user_store.get(user.get("id", "")) or {}


def _require_personal_key(user: dict, provider: str) -> str:
    """Reject AI actions until the caller has saved their own key for ``provider``."""
    key = user_store.api_key(user.get("id", ""), provider)
    if not key:
        raise HTTPException(
            status_code=403,
            detail=(
                f"Add your {provider_label(provider)} API key in Settings "
                "before using the system."
            ),
        )
    return key


@app.post("/api/assistant/chat")
def assistant_chat(body: AssistantChatRequest, user: dict = Depends(current_user)):
    """Send only the user's supplied conversation to Gemini."""
    messages = body.messages
    if (len(messages) % 2 == 0
        or any(message.role != ("user" if index % 2 == 0 else "assistant")
               or not message.text.strip() for index, message in enumerate(messages))
        or sum(len(message.text) for message in messages) > 48000):
        raise HTTPException(status_code=400, detail="Invalid or oversized chat conversation.")
    key = _require_personal_key(user, "gemini")
    try:
        client = ProviderClient(
            provider="gemini",
            api_key=key,
            model=user_store.model_for(user.get("id", ""), "gemini"),
            timeout_ms=60000,
        )
        answer = client.generate_chat([(message.role, message.text) for message in messages])
    except EmptyAIResponseError as exc:
        raise HTTPException(status_code=502, detail="Gemini returned no text. Try rephrasing your question.") from exc
    except Exception as exc:
        code = getattr(exc, "code", None)
        code = code if isinstance(code, int) else None
        logging.getLogger(__name__).error("Gemini chat failed (%s, code %s)", type(exc).__name__, code)
        if code == 429:
            raise HTTPException(status_code=429, detail="Gemini quota or rate limit reached. Try again later.") from exc
        if code in (401, 403):
            raise HTTPException(status_code=502, detail="Gemini rejected the API key. Check your Gemini settings.") from exc
        raise HTTPException(status_code=502, detail="Could not get a response from Gemini. Check your model and try again.") from exc
    return {"reply": answer}


def _owned_job(job_id: str, user: dict):
    """Load a job, raising 404 unless it belongs to the requesting user."""
    job = job_manager.get(job_id)
    if not job or not job_manager.owned_by(job_id, _owner_scope(user)):
        raise HTTPException(status_code=404, detail="Job not found.")
    return job


def _owned_vsmart_case(case_id: str, user: dict):
    """Load a V-SMART case within the caller's ownership scope."""
    try:
        record = vsmart_store.get(case_id, _owner_scope(user))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if record is None:
        raise HTTPException(status_code=404, detail="V-SMART case not found.")
    return record


def _quote_suggestions(text: str) -> Dict:
    """Suggest only explicitly labelled quote fields and retain their evidence."""
    candidates = {
        "vendor": r"(?im)^\s*(?:vendor|supplier|manufacturer)\s*(?:name)?\s*[:\-]\s*(.+?)\s*$",
        "quote_number": r"(?im)^\s*(?:quotation|quote|proposal)\s*(?:no\.?|number|ref(?:erence)?)\s*[:#\-]\s*(.+?)\s*$",
        "lead_time": r"(?im)^\s*(?:delivery|lead[\s-]*time)\s*[:\-]\s*(.+?)\s*$",
        "unit_price": r"(?im)^\s*(?:unit\s+price|unit\s+rate)\s*[:\-]\s*((?:MYR|USD|EUR|GBP|RM|\$|€|£)?\s*[\d,]+(?:\.\d{1,2})?)",
        "total_price": r"(?im)^\s*(?:total\s+(?:price|amount)|grand\s+total)\s*[:\-]\s*((?:MYR|USD|EUR|GBP|RM|\$|€|£)?\s*[\d,]+(?:\.\d{1,2})?)",
    }
    suggestions = {}
    for field, pattern in candidates.items():
        match = re.search(pattern, text)
        if match:
            line = match.group(0).strip()
            suggestions[field] = {
                "value": match.group(1).strip(),
                "evidence": line,
                "verified": False,
            }
    return suggestions


@app.post("/api/vsmart/parse-documents")
async def parse_vsmart_documents(
    files: List[UploadFile] = File(...),
    _user: dict = Depends(current_user),
):
    """Extract document text locally and return unverified, non-persisted suggestions."""
    if not files:
        raise HTTPException(status_code=400, detail="Choose at least one document.")

    try:
        with TemporaryDirectory(prefix="vsmart-parse-") as temp_dir:
            names = save_uploads(
                files,
                Path(temp_dir),
                allowed_extensions=VSMART_DOCUMENT_EXTENSIONS,
            )
            extractor = UniversalExtractor()
            results = []
            documents = []
            for name in names:
                path = Path(temp_dir) / name
                extension = path.suffix.lower()
                if extension in {".png", ".jpg", ".jpeg"}:
                    results.append({
                        "filename": name,
                        "status": "ocr_required",
                        "extracted_characters": 0,
                        "message": "Image accepted, but local OCR is not configured; no text was extracted.",
                    })
                    continue
                try:
                    text = (
                        PDFExtractor().extract_text_from_pdf(str(path))
                        if extension == ".pdf"
                        else extractor.extract_file(str(path))
                    )
                except Exception as exc:
                    results.append({
                        "filename": name,
                        "status": "error",
                        "extracted_characters": 0,
                        "message": str(exc)[:300],
                    })
                    continue

                if not text.strip():
                    results.append({
                        "filename": name,
                        "status": "no_text",
                        "extracted_characters": 0,
                        "message": "No selectable text was found in this document.",
                    })
                    continue
                documents.append((name, text[:200000]))
                results.append({
                    "filename": name,
                    "status": "parsed",
                    "extracted_characters": min(len(text), 200000),
                })

            suggestions, conflicts = merge_vsmart_input_suggestions(documents)
    except UploadValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return {
        "files": results,
        "suggested_inputs": suggestions,
        "conflicts": conflicts,
    }


@app.post("/api/vsmart/analyze-documents")
def analyze_vsmart_documents_endpoint(
    files: List[UploadFile] = File(...),
    confirmed_external_ai: bool = Form(False),
    user: dict = Depends(current_user),
):
    """Run opt-in multimodal extraction; uploads are temporary and not case-persisted."""
    if not files:
        raise HTTPException(status_code=400, detail="Choose at least one document.")
    if not confirmed_external_ai:
        raise HTTPException(
            status_code=400,
            detail="Confirm that these documents may be sent to your configured AI provider.",
        )

    settings = _user_settings(user)
    provider = get_spec(settings.get("ai_provider")).id
    _require_personal_key(user, provider)
    try:
        analysis = analyze_vsmart_documents(
            files,
            provider,
            _user_api_key(user, provider),
            settings.get(f"{provider}_model"),
        )
    except UploadValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"{provider_label(provider)} document analysis failed: {str(exc)[:300]}",
        ) from exc
    return {"provider": provider_label(provider), **analysis}


@app.post("/api/vsmart/catalog/preview")
def preview_vsmart_catalog_import(
    files: List[UploadFile] = File(...),
    confirmed_external_ai: bool = Form(False),
    user: dict = Depends(current_user),
):
    """Preview local spreadsheet rows and opt-in document extraction without persisting."""
    if not files:
        raise HTTPException(status_code=400, detail="Choose at least one catalog file.")
    if len(files) > 20:
        raise HTTPException(status_code=400, detail="Preview at most 20 catalog files at a time.")
    unsupported = [
        Path(upload.filename or "").suffix.lower()
        for upload in files
        if Path(upload.filename or "").suffix.lower() not in CATALOG_UPLOAD_EXTENSIONS
    ]
    if unsupported:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported catalog file type: {unsupported[0] or 'missing extension'}.",
        )

    uses_ai = any(Path(upload.filename or "").suffix.lower() not in {".csv", ".xlsx", ".xlsm"} for upload in files)
    provider = None
    api_key = None
    model = None
    if uses_ai:
        if not confirmed_external_ai:
            raise HTTPException(
                status_code=400,
                detail="Confirm that document files may be sent to your configured AI provider.",
            )
        settings = _user_settings(user)
        provider = get_spec(settings.get("ai_provider")).id
        _require_personal_key(user, provider)
        api_key = _user_api_key(user, provider)
        model = settings.get(f"{provider}_model")

    try:
        with TemporaryDirectory(prefix="vsmart-catalog-preview-") as temp_dir:
            temp_path = Path(temp_dir)
            filenames = save_uploads(
                files,
                temp_path,
                allowed_extensions=CATALOG_UPLOAD_EXTENSIONS,
            )
            records = []
            file_results = []
            warnings = []
            for filename in filenames:
                path = temp_path / filename
                try:
                    if path.suffix.lower() in {".csv", ".xlsx", ".xlsm"}:
                        parsed = parse_catalog_spreadsheet(path)
                        file_warnings = []
                        status = "parsed"
                    else:
                        parsed, file_warnings = parse_catalog_document(
                            path, provider, api_key, model
                        )
                        status = "parsed"
                    records.extend(parsed)
                    warnings.extend(file_warnings)
                    file_results.append({
                        "filename": filename,
                        "status": status if parsed else "no_records",
                        "record_count": len(parsed),
                    })
                except Exception as exc:
                    file_results.append({
                        "filename": filename,
                        "status": "error",
                        "record_count": 0,
                        "message": str(exc)[:400],
                    })
            if len(records) > 500:
                raise HTTPException(status_code=400, detail="This import produced more than 500 records.")
            return {
                "files": file_results,
                "records": vsmart_catalog_store.mark_duplicates(records),
                "warnings": warnings,
                "provider": provider_label(provider) if provider else None,
            }
    except UploadValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/vsmart/catalog")
def save_vsmart_catalog_import(
    files: List[UploadFile] = File(...),
    records_json: str = Form(...),
    user: dict = Depends(current_user),
):
    """Persist reviewed catalog records and retain their original source uploads."""
    if not files:
        raise HTTPException(status_code=400, detail="Re-select the source files before saving.")
    if len(files) > 20:
        raise HTTPException(status_code=400, detail="Re-select at most 20 source files before saving.")
    try:
        submitted = json.loads(records_json)
    except (TypeError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=400, detail="Catalog records are not valid JSON.") from exc
    if not isinstance(submitted, list) or not submitted or len(submitted) > 500:
        raise HTTPException(status_code=400, detail="Select between 1 and 500 catalog records to save.")

    try:
        with TemporaryDirectory(prefix="vsmart-catalog-save-") as temp_dir:
            temp_path = Path(temp_dir)
            filenames = save_uploads(
                files,
                temp_path,
                allowed_extensions=CATALOG_UPLOAD_EXTENSIONS,
            )
            source_paths = {name: temp_path / name for name in filenames}
            validated = []
            for index, value in enumerate(submitted):
                if not isinstance(value, dict):
                    raise HTTPException(status_code=400, detail=f"Catalog record {index + 1} is invalid.")
                try:
                    record = CatalogEvidenceRecord.model_validate(value)
                except ValidationError as exc:
                    raise HTTPException(
                        status_code=400,
                        detail=f"Catalog record {index + 1} has invalid fields: {str(exc)[:250]}",
                    ) from exc
                source_file = Path(str(value.get("source_file", ""))).name
                if source_file not in source_paths:
                    raise HTTPException(
                        status_code=400,
                        detail=f"Re-select the original source file '{source_file}' before saving.",
                    )
                if (
                    not record.category.strip()
                    or not record.item_name.strip()
                    or not any(str(value).strip() for value in record.specifications.values())
                ):
                    raise HTTPException(
                        status_code=400,
                        detail=f"Catalog record {index + 1} needs a category, name, and at least one specification.",
                    )
                if len(record.specifications) > 100 or len(record.evidence) > 100:
                    raise HTTPException(
                        status_code=400,
                        detail=f"Catalog record {index + 1} has too many specification fields.",
                    )
                if any(
                    len(key) > 100 or len(value) > 2000
                    for key, value in record.specifications.items()
                ) or any(
                    len(key) > 100 or len(value) > 1000
                    for key, value in record.evidence.items()
                ):
                    raise HTTPException(
                        status_code=400,
                        detail=f"Catalog record {index + 1} contains a field that is too long.",
                    )
                validated.append({
                    **record.model_dump(),
                    "source_file": source_file,
                    "source_row": value.get("source_row"),
                    "source_sheet": str(value.get("source_sheet", ""))[:120],
                })
            try:
                result = vsmart_catalog_store.add_records(
                    validated,
                    source_paths,
                    user.get("username", "user"),
                )
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            return result
    except UploadValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/vsmart/catalog")
def list_vsmart_catalog(_user: dict = Depends(current_user)):
    """List shared catalog records for any authenticated user."""
    return {"records": vsmart_catalog_store.list_records()}


@app.post("/api/vsmart/catalog/matches")
def match_vsmart_catalog(
    body: VSmartCatalogMatchRequest,
    _user: dict = Depends(current_user),
):
    """Compare only explicitly supplied values and expose differences and unknowns."""
    if len(body.specifications) > 100 or any(
        len(key) > 100 or len(value) > 2000
        for key, value in body.specifications.items()
    ):
        raise HTTPException(status_code=400, detail="Provide at most 100 specification values, each at most 2,000 characters.")
    try:
        return {
            "matches": vsmart_catalog_store.matching_records(
                body.category, body.specifications
            )
        }
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/vsmart/catalog/files/{file_id}")
def download_vsmart_catalog_source(
    file_id: str,
    _user: dict = Depends(current_user),
):
    """Download a retained source document from the shared catalog."""
    source = vsmart_catalog_store.source_file(file_id)
    if source is None:
        raise HTTPException(status_code=404, detail="Catalog source file not found.")
    path, filename = source
    return FileResponse(path, filename=filename, media_type="application/octet-stream")


@app.delete("/api/vsmart/catalog/{record_id}")
def delete_vsmart_catalog_record(
    record_id: str,
    _admin: dict = Depends(require_admin),
):
    """Allow catalog cleanup only by an administrator."""
    try:
        deleted = vsmart_catalog_store.delete_record(record_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not deleted:
        raise HTTPException(status_code=404, detail="Catalog record not found.")
    return {"deleted": True}


@app.post("/api/vsmart/cases")
def create_vsmart_case(body: VSmartCaseCreate, user: dict = Depends(current_user)):
    """Create an owner-scoped V-SMART procurement case."""
    record = vsmart_store.create(
        user.get("id", ""), user.get("username", "user"), body.inputs
    )
    if body.title.strip():
        record = vsmart_store.update(
            record["id"], user.get("id"), user.get("username", "user"),
            {"title": body.title.strip()}, detail="Case title set.",
        )
    return record


@app.get("/api/vsmart/cases")
def list_vsmart_cases(user: dict = Depends(current_user)):
    """List V-SMART cases visible to the authenticated user."""
    return {"cases": vsmart_store.list(_owner_scope(user))}


@app.get("/api/vsmart/cases/{case_id}")
def get_vsmart_case(case_id: str, user: dict = Depends(current_user)):
    """Return one V-SMART case within the caller's ownership scope."""
    return _owned_vsmart_case(case_id, user)


@app.put("/api/vsmart/cases/{case_id}")
def update_vsmart_case(
    case_id: str,
    body: VSmartCaseUpdate,
    user: dict = Depends(current_user),
):
    """Persist editable case inputs, RFQ text, bid records, and weights."""
    current = _owned_vsmart_case(case_id, user)
    changes = body.model_dump(exclude_unset=True, exclude_none=True)
    if "title" in changes:
        changes["title"] = changes["title"].strip()
    if "weights" in changes:
        weights = changes["weights"]
        keys = {"technical", "price", "lead_time", "capability"}
        if set(weights) != keys:
            raise HTTPException(status_code=400, detail="Provide exactly the four configured scoring weights.")
        if any(not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0 for value in weights.values()):
            raise HTTPException(status_code=400, detail="Scoring weights must be finite, non-negative percentages.")
        if not math.isclose(sum(weights.values()), 100, abs_tol=0.001):
            raise HTTPException(status_code=400, detail="Scoring weights must total 100%.")
    if not changes:
        return _owned_vsmart_case(case_id, user)
    if "inputs" in changes:
        changes["rfq_reviewed"] = {"reviewed": False}
        if "rfq_text" not in changes:
            changes["rfq_text"] = ""
        changes["evaluation"] = None
        changes["decision"] = None
    elif "rfq_text" in changes and changes["rfq_text"] != current.get("rfq_text"):
        changes["rfq_reviewed"] = {"reviewed": False}
    elif "bids" in changes or "weights" in changes:
        changes["evaluation"] = None
        changes["decision"] = None
    if "bids" in changes:
        action = "bid_records_saved"
        detail = "Bid records saved; previous evaluations were invalidated."
    elif "rfq_text" in changes:
        action = "rfq_draft_saved"
        detail = "RFQ draft saved; no external dispatch occurred."
    elif "inputs" in changes:
        action = "engineering_inputs_saved"
        detail = "Engineering inputs saved; previous RFQ review and evaluation were invalidated."
    else:
        action = "case_updated"
        detail = "V-SMART case configuration saved."
    record = vsmart_store.update(
        case_id, _owner_scope(user), user.get("username", "user"),
        changes, action=action, detail=detail,
    )
    return record


@app.post("/api/vsmart/cases/{case_id}/validate")
def validate_vsmart_case(case_id: str, user: dict = Depends(current_user)):
    """Record input completeness checks without asserting standards compliance."""
    record = _owned_vsmart_case(case_id, user)
    errors = validate_case_inputs(record.get("inputs") or {})
    updated = vsmart_store.append_event(
        case_id, _owner_scope(user), user.get("username", "user"),
        "engineering_inputs_validated",
        "Basic input completeness and consistency checks completed.",
        status="incomplete" if errors else "input_checks_passed",
        issues=errors,
        rule_set="input-checks-only-v1",
    )
    return {
        "case": updated,
        "status": "incomplete" if errors else "input_checks_passed",
        "issues": errors,
        "standards_status": "not_evaluated_no_approved_rule_dataset",
    }


@app.post("/api/vsmart/cases/{case_id}/rfq-review")
def review_vsmart_rfq(
    case_id: str,
    body: VSmartRfqReviewRequest,
    user: dict = Depends(current_user),
):
    """Record a user's RFQ review; this endpoint never sends an email."""
    record = _owned_vsmart_case(case_id, user)
    if body.reviewed:
        if not str(record.get("rfq_text") or "").strip():
            raise HTTPException(status_code=409, detail="Save an RFQ draft before recording a review.")
        errors = validate_case_inputs(record.get("inputs") or {})
        if errors:
            raise HTTPException(
                status_code=409,
                detail={"message": "Resolve input issues before recording the review.", "issues": errors},
            )
        review = {
            "reviewed": True,
            "reviewer": user.get("username", "user"),
            "reviewed_at": datetime.now().astimezone().isoformat(timespec="seconds"),
            "note": body.note.strip(),
        }
        action = "rfq_review_recorded"
        detail = "User recorded review of the RFQ draft; no external dispatch occurred."
    else:
        review = {"reviewed": False}
        action = "rfq_review_cleared"
        detail = "RFQ draft review status cleared."
    return vsmart_store.update(
        case_id, _owner_scope(user), user.get("username", "user"),
        {"rfq_reviewed": review}, action=action, detail=detail,
    )


@app.post("/api/vsmart/cases/{case_id}/discover")
def discover_vsmart_suppliers(
    case_id: str,
    body: VSmartDiscoveryRequest,
    user: dict = Depends(current_user),
):
    """Search suppliers using only a query explicitly confirmed by the user."""
    record = _owned_vsmart_case(case_id, user)
    if not body.confirmed_external_search:
        raise HTTPException(status_code=400, detail="Confirm the query may be sent to the configured external search provider.")
    if not (record.get("rfq_reviewed") or {}).get("reviewed"):
        raise HTTPException(status_code=409, detail="Review the RFQ draft before starting supplier discovery.")
    settings = _user_settings(user)
    provider = (
        get_spec(settings.get("ai_provider")).id
        if settings.get("supplier_search_provider", True)
        else "gemini"
    )
    _require_personal_key(user, provider)
    try:
        finder = SupplierFinder(
            provider=provider,
            model=settings.get(f"{provider}_model"),
            api_key=_user_api_key(user, provider),
        )
        found, backend = finder.find_for_item({
            "item_name": body.query.strip(),
            "description": "",
        })
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Supplier discovery failed: {str(exc)[:300]}") from exc

    candidates = []
    for supplier in found:
        candidates.append({
            **supplier,
            "verification_status": "unverified",
            "discovered_at": datetime.now().astimezone().isoformat(timespec="seconds"),
            "search_query": body.query.strip(),
            "search_backend": backend,
        })
    current = record.get("suppliers") or []
    known = {
        (str(row.get("website") or "").lower().rstrip("/") or
         str(row.get("company_name") or "").strip().lower())
        for row in current
    }
    merged = list(current)
    for candidate in candidates:
        key = str(candidate.get("website") or "").lower().rstrip("/") or str(candidate.get("company_name") or "").strip().lower()
        if key and key not in known:
            known.add(key)
            merged.append(candidate)
    updated = vsmart_store.update(
        case_id, _owner_scope(user), user.get("username", "user"),
        {"discovery_query": body.query.strip(), "suppliers": merged},
        action="supplier_discovery_completed",
        detail=f"Supplier discovery returned {len(candidates)} candidate(s); candidates remain unverified.",
    )
    return {"case": updated, "results": candidates, "backend": backend}


@app.post("/api/vsmart/cases/{case_id}/suppliers/{supplier_index}/review")
def review_vsmart_supplier(
    case_id: str,
    supplier_index: int,
    body: VSmartSupplierReviewRequest,
    user: dict = Depends(current_user),
):
    """Record a user's source review of a discovered supplier candidate."""
    record = _owned_vsmart_case(case_id, user)
    suppliers = list(record.get("suppliers") or [])
    if supplier_index < 0 or supplier_index >= len(suppliers):
        raise HTTPException(status_code=404, detail="Supplier candidate not found.")
    supplier = dict(suppliers[supplier_index])
    if not supplier.get("source"):
        raise HTTPException(status_code=409, detail="Candidate has no source evidence to review.")
    supplier.update({
        "verification_status": body.verification_status,
        "verified_by": user.get("username", "user"),
        "verified_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "review_note": body.note.strip(),
    })
    suppliers[supplier_index] = supplier
    return vsmart_store.update(
        case_id, _owner_scope(user), user.get("username", "user"),
        {"suppliers": suppliers},
        action="supplier_candidate_reviewed",
        detail=f"Supplier candidate '{supplier.get('company_name') or supplier.get('website')}' marked {body.verification_status}.",
    )


@app.post("/api/vsmart/cases/{case_id}/quotes")
async def upload_vsmart_quote(
    case_id: str,
    file: UploadFile = File(...),
    user: dict = Depends(current_user),
):
    """Store a supplier quote securely for local extraction and human review."""
    record = _owned_vsmart_case(case_id, user)
    try:
        names = save_uploads(
            [file],
            vsmart_store.quote_directory(case_id),
            allowed_extensions=QUOTE_EXTENSIONS,
        )
    except UploadValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    quote = {
        "id": uuid.uuid4().hex,
        "filename": names[0],
        "uploaded_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "extraction_status": "not_started",
        "extracted_text": "",
        "suggested_fields": {},
        "reviewed_fields": {},
        "review_status": "needs_review",
    }
    quotes = list(record.get("quotes") or []) + [quote]
    updated = vsmart_store.update(
        case_id, _owner_scope(user), user.get("username", "user"),
        {"quotes": quotes},
        action="quote_uploaded",
        detail=f"Quotation document '{names[0]}' uploaded for local extraction.",
    )
    return updated


@app.post("/api/vsmart/cases/{case_id}/quotes/{quote_id}/extract")
def extract_vsmart_quote(
    case_id: str,
    quote_id: str,
    user: dict = Depends(current_user),
):
    """Extract quote text locally and suggest explicitly labelled fields."""
    record = _owned_vsmart_case(case_id, user)
    quote = next((row for row in record.get("quotes") or [] if row.get("id") == quote_id), None)
    if quote is None:
        raise HTTPException(status_code=404, detail="Quote not found.")
    path = vsmart_store.quote_path(case_id, quote["filename"])
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Stored quote file is missing.")
    try:
        if path.suffix.lower() == ".pdf" and fitz is not None:
            doc = fitz.open(str(path))
            pages = [f"[Page {index + 1}]\n{page.get_text()}" for index, page in enumerate(doc)]
            extracted = "\n\n".join(page for page in pages if page.strip())
        else:
            extracted = UniversalExtractor().extract_file(str(path))
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"Could not extract quote text: {str(exc)[:300]}") from exc
    if not extracted.strip():
        raise HTTPException(
            status_code=422,
            detail="No selectable text was extracted. Scanned/image-only documents need OCR before review.",
        )
    truncated = len(extracted) > 120000
    extracted = extracted[:120000]
    quote = {
        **quote,
        "extraction_status": "extracted_truncated" if truncated else "extracted",
        "extracted_text": extracted,
        "suggested_fields": _quote_suggestions(extracted),
        "extracted_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "review_status": "needs_review",
    }
    quotes = [quote if row.get("id") == quote_id else row for row in record.get("quotes") or []]
    return vsmart_store.update(
        case_id, _owner_scope(user), user.get("username", "user"),
        {"quotes": quotes},
        action="quote_text_extracted",
        detail=f"Local text extraction completed for '{quote['filename']}'; all suggestions require human verification.",
    )


@app.get("/api/vsmart/cases/{case_id}/quotes/{quote_id}/file")
def download_vsmart_quote(
    case_id: str,
    quote_id: str,
    user: dict = Depends(current_user),
):
    """Download a stored quotation after enforcing case ownership."""
    record = _owned_vsmart_case(case_id, user)
    quote = next((row for row in record.get("quotes") or [] if row.get("id") == quote_id), None)
    if quote is None:
        raise HTTPException(status_code=404, detail="Quote not found.")
    path = vsmart_store.quote_path(case_id, quote["filename"])
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Stored quote file is missing.")
    return FileResponse(path, filename=quote["filename"])


@app.put("/api/vsmart/cases/{case_id}/quotes/{quote_id}/review")
def review_vsmart_quote(
    case_id: str,
    quote_id: str,
    body: VSmartQuoteReviewRequest,
    user: dict = Depends(current_user),
):
    """Save reviewer-corrected quote fields and verification status."""
    record = _owned_vsmart_case(case_id, user)
    quote = next((row for row in record.get("quotes") or [] if row.get("id") == quote_id), None)
    if quote is None:
        raise HTTPException(status_code=404, detail="Quote not found.")
    fields = {key: value for key, value in body.fields.items() if isinstance(value, (str, int, float, bool, type(None)))}
    if body.reviewed:
        missing = [
            label for key, label in (
                ("vendor", "vendor"),
                ("currency", "currency"),
                ("unit_price", "unit price"),
                ("lead_time_weeks", "lead time"),
            )
            if not str(fields.get(key) or "").strip()
        ]
        if missing:
            raise HTTPException(status_code=400, detail=f"Review requires {', '.join(missing)}.")
        try:
            if float(fields["unit_price"]) <= 0 or float(fields["lead_time_weeks"]) <= 0:
                raise ValueError
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="Reviewed unit price and lead time must be positive numbers.")
    quote = {
        **quote,
        "reviewed_fields": fields,
        "review_status": "reviewed" if body.reviewed else "needs_review",
        "reviewed_by": user.get("username", "user") if body.reviewed else None,
        "reviewed_at": datetime.now().astimezone().isoformat(timespec="seconds") if body.reviewed else None,
    }
    quotes = [quote if row.get("id") == quote_id else row for row in record.get("quotes") or []]
    return vsmart_store.update(
        case_id, _owner_scope(user), user.get("username", "user"),
        {"quotes": quotes},
        action="quote_reviewed" if body.reviewed else "quote_review_updated",
        detail=f"Reviewer {'confirmed' if body.reviewed else 'updated'} fields for '{quote['filename']}'.",
    )


@app.post("/api/vsmart/cases/{case_id}/evaluate")
def evaluate_vsmart_case(
    case_id: str,
    body: VSmartEvaluationRequest,
    user: dict = Depends(current_user),
):
    """Evaluate current bid records with explicit mandatory gates and weights."""
    record = _owned_vsmart_case(case_id, user)
    try:
        evaluation = evaluate_bids(record.get("bids") or [], body.weights)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return vsmart_store.update(
        case_id, _owner_scope(user), user.get("username", "user"),
        {"weights": evaluation["weights"], "evaluation": evaluation},
        action="bid_evaluation_calculated",
        detail=f"Weighted bid comparison calculated using criteria version {evaluation['criteria_version']}; recommendation requires human review.",
    )


@app.post("/api/vsmart/cases/{case_id}/recommendation-review")
def review_vsmart_recommendation(
    case_id: str,
    body: VSmartRecommendationReview,
    user: dict = Depends(current_user),
):
    """Record a human review of the recommendation, not a formal award."""
    record = _owned_vsmart_case(case_id, user)
    evaluation = record.get("evaluation") or {}
    if not evaluation.get("recommendation"):
        raise HTTPException(status_code=409, detail="Calculate an evaluation with at least one eligible bid first.")
    decision = {
        "outcome": body.outcome,
        "rationale": body.rationale.strip(),
        "reviewer": user.get("username", "user"),
        "reviewed_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "is_formal_award": False,
    }
    return vsmart_store.update(
        case_id, _owner_scope(user), user.get("username", "user"),
        {"decision": decision},
        action="recommendation_review_recorded",
        detail=f"Human review recorded as '{body.outcome}'; this does not constitute a formal award.",
    )


@app.post("/api/jobs")
async def create_job(
    files: List[UploadFile] = File(...),
    model: Optional[str] = Form(None),
    include_images: bool = Form(True),
    pattern: str = Form("*"),
    skip_files: Optional[str] = Form(None),
    user: dict = Depends(current_user),
):
    """Accept an uploaded ITB folder and queue a processing job.

    ``skip_files`` is a newline- or comma-separated list of exact filenames the
    user chose to exclude from item extraction. The job is owned by the caller.
    """
    if not files:
        raise HTTPException(status_code=400, detail="No files uploaded.")
    entry = _user_settings(user)
    provider = get_spec(entry.get("ai_provider")).id
    _require_personal_key(user, provider)
    try:
        job = job_manager.create(
            files,
            model=model or entry.get(f"{provider}_model"),
            include_images=include_images,
            pattern=pattern,
            skip_files=_parse_skip_files(skip_files),
            owner=user.get("id"),
            api_key=_user_api_key(user, provider),
            provider=provider,
        )
    except UploadValidationError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return job.to_dict()


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str, user: dict = Depends(current_user)):
    """Return the current status, logs and results of a job you own."""
    return _owned_job(job_id, user).to_dict()


@app.post("/api/jobs/{job_id}/retry")
def retry_interrupted_job(job_id: str, user: dict = Depends(current_user)):
    """Retry a run interrupted by a server restart."""
    job = _owned_job(job_id, user)
    if job.status != "error" or job.stage != "interrupted":
        raise HTTPException(status_code=409, detail="Only interrupted runs can be retried.")
    provider = get_spec((job.config or {}).get("provider") or _user_settings(user).get("ai_provider")).id
    _require_personal_key(user, provider)
    try:
        return job_manager.retry_interrupted(
            job_id, api_key=_user_api_key(user, provider), provider=provider,
        ).to_dict()
    except JobEditError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc


@app.post("/api/jobs/{job_id}/email-draft/generate")
def generate_email_draft(
    job_id: str,
    body: EmailDraftGenerateRequest,
    user: dict = Depends(current_user),
):
    """Create or explicitly regenerate a draft linked to the current specification."""
    _owned_job(job_id, user)
    try:
        job = job_manager.generate_email_draft(
            job_id,
            regenerate=body.regenerate,
            mode=body.mode,
            actor=user.get("username"),
        )
    except JobEditError as e:
        raise HTTPException(status_code=e.status_code, detail=str(e))
    return job.to_dict()


@app.post("/api/jobs/{job_id}/email-draft/attachments")
async def add_email_draft_attachments(
    job_id: str,
    files: List[UploadFile] = File(...),
    user: dict = Depends(current_user),
):
    """Add validated, optional files to an existing email draft."""
    _owned_job(job_id, user)
    if not files:
        raise HTTPException(status_code=400, detail="No attachments uploaded.")
    try:
        job = job_manager.add_email_attachments(
            job_id, files, actor=user.get("username")
        )
    except JobEditError as e:
        raise HTTPException(status_code=e.status_code, detail=str(e))
    return job.to_dict()


@app.put("/api/jobs/{job_id}/email-draft")
def save_email_draft(
    job_id: str,
    body: EmailDraftUpdateRequest,
    user: dict = Depends(current_user),
):
    """Save an editable draft and append its changes to the audit trail."""
    _owned_job(job_id, user)
    try:
        job = job_manager.save_email_draft(
            job_id, body.model_dump(exclude_unset=True), actor=user.get("username")
        )
    except JobEditError as e:
        raise HTTPException(status_code=e.status_code, detail=str(e))
    return job.to_dict()


@app.post("/api/jobs/{job_id}/email-draft/attachments/download")
def download_email_attachments(
    job_id: str,
    body: EmailAttachmentZipRequest,
    user: dict = Depends(current_user),
):
    """Download currently selected email draft documents as a ZIP package."""
    _owned_job(job_id, user)
    archive = job_manager.email_attachment_zip(job_id, body.selected_attachments)
    if archive is None:
        raise HTTPException(status_code=404, detail="No selected attachment files are available.")
    return StreamingResponse(
        io.BytesIO(archive),
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="rfq_email_attachments_{job_id}.zip"',
        },
    )


@app.get("/api/jobs/{job_id}/email-draft/attachments/file")
def download_email_attachment(
    job_id: str,
    attachment_id: str,
    user: dict = Depends(current_user),
):
    """Download one available email draft document."""
    _owned_job(job_id, user)
    attachment = job_manager.email_attachment_file(job_id, attachment_id)
    if attachment is None:
        raise HTTPException(status_code=404, detail="Attachment file is not available.")
    source, name = attachment
    return FileResponse(source, filename=name)


@app.post("/api/email-composer/attachments/package")
async def package_composer_attachments(
    files: List[UploadFile] = File(...),
    user: dict = Depends(current_user),
):
    """Package validated local composer files without persisting them."""
    if not files:
        raise HTTPException(status_code=400, detail="Select at least one attachment.")
    try:
        archive = build_attachment_zip(files)
    except UploadValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return StreamingResponse(
        io.BytesIO(archive),
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="rfq_attachments.zip"'},
    )


@app.post("/api/email-composer/parse-delivery-address")
def parse_email_composer_delivery_address(
    files: List[UploadFile] = File(...),
    user: dict = Depends(current_user),
):
    """Extract the ITB delivery address from uploaded composer documents."""
    if not files:
        raise HTTPException(status_code=400, detail="Select at least one tender document.")
    try:
        with TemporaryDirectory(prefix="email-composer-parse-") as temp_dir:
            names = save_uploads(
                files,
                Path(temp_dir),
                allowed_extensions=COMPOSER_ATTACHMENT_EXTENSIONS,
            )
            universal = UniversalExtractor()
            pdf = PDFExtractor()
            contents = []
            image_paths = []
            image_dir = Path(temp_dir) / "rendered"
            image_dir.mkdir()
            for name in names:
                path = Path(temp_dir) / name
                if path.suffix.lower() == ".pdf":
                    text = pdf.extract_text_from_pdf(str(path))
                    if fitz is not None and len(image_paths) < 12:
                        image_paths.extend(pdf.render_scanned_pages(
                            str(path),
                            str(image_dir),
                            max_pages=12 - len(image_paths),
                        ))
                else:
                    text = universal.extract_file(str(path))
                if text.strip():
                    contents.append(text.strip())
            if not contents and not image_paths:
                return {"delivery_address": None}

            from processors.ai_processor import AIProcessor

            per_file_limit = max(1000, AIProcessor.MAX_CHARS_PER_CHUNK // max(1, len(contents)))
            combined = "\n\n".join(text[:per_file_limit] for text in contents)
            parsed = AIProcessor().classify(combined, image_paths=image_paths)
            address = (parsed.get("meta") or {}).get("delivery_location")
            return {"delivery_address": address or None}
    except UploadValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Could not extract delivery address from the tender documents: {exc}",
        ) from exc


@app.patch("/api/jobs/{job_id}/items/{index}")
def update_job_item(
    job_id: str, index: int, body: LineItemUpdate,
    user: dict = Depends(current_user),
):
    """Manually edit one extracted line item and rebuild the run's outputs."""
    _owned_job(job_id, user)
    try:
        job = job_manager.update_line_item(
            job_id,
            index,
            body.model_dump(exclude_unset=True),
            actor=user.get("username"),
        )
    except JobEditError as e:
        raise HTTPException(status_code=e.status_code, detail=str(e))
    return job.to_dict()


@app.delete("/api/jobs/{job_id}/items/{index}")
def delete_job_item(
    job_id: str, index: int, user: dict = Depends(current_user),
):
    """Delete one extracted line item and rebuild the run's outputs."""
    _owned_job(job_id, user)
    try:
        job = job_manager.delete_line_item(
            job_id, index, actor=user.get("username")
        )
    except JobEditError as e:
        raise HTTPException(status_code=e.status_code, detail=str(e))
    return job.to_dict()


@app.get("/api/history")
def list_history(user: dict = Depends(current_user)):
    """Return the saved history of the signed-in account, newest first.

    Admins see only their own runs here; every account's runs are listed
    separately in the admin-only ``/api/admin/history`` view.
    """
    return {"jobs": job_manager.history(user.get("id"))}


@app.delete("/api/history/{job_id}")
def delete_history(job_id: str, user: dict = Depends(current_user)):
    """Remove a run (that you own) from history and delete its workspace."""
    if not job_manager.delete(job_id, _owner_scope(user)):
        raise HTTPException(status_code=404, detail="History entry not found.")
    return {"ok": True, "id": job_id}


@app.patch("/api/history/{job_id}")
def rename_history(job_id: str, body: RenameRequest, user: dict = Depends(current_user)):
    """Rename a saved history entry you own (sets a custom display title)."""
    title = body.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="Title must not be empty.")
    entry = job_manager.rename(job_id, title, _owner_scope(user))
    if entry is None:
        raise HTTPException(status_code=404, detail="History entry not found.")
    return entry


@app.post("/api/jobs/{job_id}/files")
async def add_job_files(
    job_id: str, files: List[UploadFile] = File(...), user: dict = Depends(current_user)
):
    """Append files to a finished job you own and reprocess only the new ones."""
    job = _owned_job(job_id, user)
    if not files:
        raise HTTPException(status_code=400, detail="No files uploaded.")
    # Keep the provider/model the run originally used so merged results match.
    provider = ((job.config or {}).get("provider") or "gemini").lower()
    _require_personal_key(user, provider)
    try:
        job = job_manager.add_and_reprocess(
            job_id, files, api_key=_user_api_key(user, provider), provider=provider
        )
    except UploadValidationError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    return job.to_dict()


@app.get("/api/jobs/{job_id}/versions/{n}/download")
def download_version(job_id: str, n: int, user: dict = Depends(current_user)):
    """Download a historical version snapshot (zip) of a finished job you own."""
    _owned_job(job_id, user)
    zip_path = job_manager.version_zip(job_id, n)
    if zip_path is None:
        raise HTTPException(status_code=404, detail="Version not found.")
    return FileResponse(
        zip_path,
        media_type="application/zip",
        filename=f"specification_sheet_{zip_path.stem}_{job_id}.zip",
    )


@app.post("/api/jobs/{job_id}/suppliers")
def find_suppliers(job_id: str, mode: str = "all", user: dict = Depends(current_user)):
    """Start supplier search for a finished run you own.

    ``mode=all`` (default) runs one batched search covering every product at
    once; ``mode=per_item`` runs a separate search per line item.
    """
    _owned_job(job_id, user)
    entry = _user_settings(user)
    # The toggle decides whether supplier search follows the user's chosen
    # provider or stays pinned to Gemini (the classic grounding behaviour).
    if entry.get("supplier_search_provider", True):
        provider = get_spec(entry.get("ai_provider")).id
    else:
        provider = "gemini"
    _require_personal_key(user, provider)
    err = supplier_finder.start(
        job_id,
        mode,
        api_key=_user_api_key(user, provider),
        provider=provider,
        model=entry.get(f"{provider}_model"),
    )
    if err:
        if err == "Job not found.":
            status = 404
        elif err == "Supplier search is already running.":
            status = 409
        else:
            status = 400
        raise HTTPException(status_code=status, detail=err)
    return job_manager.get(job_id).to_dict()


@app.get("/api/jobs/{job_id}/suppliers/download.csv")
def suppliers_csv(job_id: str, user: dict = Depends(current_user)):
    """Export every shortlisted supplier as a CSV for the buyer's records."""
    _owned_job(job_id, user)
    content = supplier_finder.build_csv(job_id)
    if content is None:
        raise HTTPException(status_code=404, detail="No supplier data found.")
    return Response(
        content=content,
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="suppliers_{job_id}.csv"'},
    )


@app.get("/api/jobs/{job_id}/download")
def download(job_id: str, user: dict = Depends(current_user)):
    """Stream the generated specification sheet DOCX for a finished job you own."""
    job = _owned_job(job_id, user)
    if job.status != "done" or not job.output_path or not Path(job.output_path).exists():
        raise HTTPException(status_code=409, detail="Result not ready.")
    return FileResponse(
        job.output_path,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        filename="specification_sheet.docx",
    )


# --------------------------------------------------------------- supplier list
@app.get("/api/suppliers")
def list_suppliers(_user: dict = Depends(current_user)):
    """Return the shared master directory to every signed-in user."""
    return {"suppliers": supplier_store.list()}


@app.post("/api/suppliers")
def create_supplier(body: SupplierPayload, user: dict = Depends(current_user)):
    """Add one supplier to your master list."""
    entry = supplier_store.add(body.model_dump(), owner=user.get("id"))
    if entry is None:
        raise HTTPException(status_code=400, detail="A supplier needs a name or website.")
    return entry


@app.post("/api/suppliers/import")
def import_suppliers(body: SupplierImportRequest, user: dict = Depends(current_user)):
    """Bulk-add suppliers (skips duplicates) and report the counts."""
    return supplier_store.add_many([s.model_dump() for s in body.suppliers], owner=user.get("id"))


@app.post("/api/suppliers/parse")
def parse_supplier_uploads(
    files: List[UploadFile] = File(...),
    user: dict = Depends(current_user),
):
    """Extract supplier rows from uploaded documents for user review."""
    if not files:
        raise HTTPException(status_code=400, detail="No files uploaded.")
    entry = _user_settings(user)
    provider = get_spec(entry.get("ai_provider")).id
    _require_personal_key(user, provider)
    try:
        return {
            "suppliers": parse_supplier_files(
                files,
                provider=provider,
                api_key=_user_api_key(user, provider),
                model=entry.get(f"{provider}_model"),
            )
        }
    except UploadValidationError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Could not parse supplier files: {str(e)[:300]}")


@app.patch("/api/suppliers/{supplier_id}")
def update_supplier(supplier_id: str, body: SupplierPayload, user: dict = Depends(current_user)):
    """Update one curated supplier's fields (only if you own it)."""
    entry = supplier_store.update(supplier_id, body.model_dump(exclude_unset=True), owner=user.get("id"))
    if entry is None:
        raise HTTPException(status_code=404, detail="Supplier not found.")
    return entry


@app.delete("/api/suppliers/{supplier_id}")
def delete_supplier(supplier_id: str, user: dict = Depends(current_user)):
    """Remove one supplier from the master list (only if you own it)."""
    if supplier_store.delete(supplier_id, owner=user.get("id")) is None:
        raise HTTPException(status_code=404, detail="Supplier not found.")
    return {"ok": True, "id": supplier_id}


@app.post("/api/suppliers/search")
def search_suppliers_by_name(body: SupplierSearchRequest, user: dict = Depends(current_user)):
    """Find suppliers for a single item given only its name (and optional description)."""
    entry = _user_settings(user)
    if entry.get("supplier_search_provider", True):
        provider = get_spec(entry.get("ai_provider")).id
    else:
        provider = "gemini"
    _require_personal_key(user, provider)
    try:
        finder = SupplierFinder(
            provider=provider,
            model=entry.get(f"{provider}_model"),
            api_key=_user_api_key(user, provider),
        )
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))
    item = {"item_name": body.name.strip(), "description": (body.description or "").strip()}
    try:
        found, backend = finder.find_for_item(item)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e)[:300])
    return {
        "item_name": item["item_name"],
        "suppliers": found,
        "backend": backend,
    }


# -- built frontend (single origin) -------------------------------------------
# Serving the compiled React app from the same origin keeps its /api calls
# relative, so the whole app can run behind one port (or one tunnel URL).
_DIST = Path(__file__).resolve().parent.parent / "web" / "dist"
if (_DIST / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=str(_DIST / "assets")), name="assets")

    @app.get("/{spa_path:path}", include_in_schema=False)
    def serve_spa(spa_path: str):
        """Serve the built SPA; API routes are matched before this fallback."""
        if spa_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not found.")
        dist_root = _DIST.resolve()
        candidate = (_DIST / spa_path).resolve()
        try:
            candidate.relative_to(dist_root)
        except ValueError:
            return FileResponse(_DIST / "index.html")
        if candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(_DIST / "index.html")
