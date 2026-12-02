# Automate Procurement

Reads an ITB / RFQ package (PDF, Word, Excel and screenshots), extracts the real
line items with Gemini, writes a formatted RFQ specification sheet, and drafts a
copy-ready quotation request email.

## What it does

1. **Read** uploaded files — PDF (text plus vision OCR for scanned pages), Word
   (`.docx/.doc/.rtf/.odt/.pages`), text (`.txt`), spreadsheets
   (`.xlsx/.xlsm/.xls/.ods/.csv`), presentations (`.pptx/.ppt/.key`), graphics
   (`.png/.jpg/.webp/.svg/.psd/.ai`) and embedded audio metadata.
2. **Classify** with Gemini: separate genuine purchasable line items from
   requirements, rules and boilerplate; extract project metadata.
- Skip specific documents by exact filename (Settings panel) if a folder
  contains terms/HSE/guide docs you do not want read.
- Produce a formatted **specification sheet** (`.docx`).
- Generate one **copy-ready RFQ email** covering all line items.
- Maintain a **Client / Contractor List** with master-directory, quick supplier
  search, and project-shortlist tabs. Drop Excel, CSV, PDF, Word, PowerPoint, or
  image files into the directory workspace to extract supplier records for review
  before saving them.
- Keep saved runs in the **JobList history** drawer rather than the navigation
  sidebar. The completed JobList's **Generate Email** step opens a free composer:
  write from scratch or optionally generate a suggestion, edit To/CC/BCC, subject,
  body, and attachments, then save or copy the draft. Attachments can be downloaded
  individually or packaged as a ZIP; emails are never sent automatically.
  The requirements list is scrollable and can be collapsed manually; its checkboxes
  control email inclusion, not approval. Line items expand naturally, except in
  fullscreen where their list is scrollable.
  The attachments card starts collapsed and can be opened manually; its dropzone
  can also be collapsed independently. The summary counts files selected for the ZIP.
  On desktop, tender details and the checklist stack on the left, with line items
  on the right. The full-width preview follows, with the format preset in its
  header and an email body that grows with its contents.

## Requirements

- Python 3.10+ (developed on 3.14)
- Node.js 20.19+ on the 20.x line, or 22.12+ on supported newer lines (for the web UI)
- A Gemini API key: https://aistudio.google.com/apikey

## Setup

```powershell
# from the repo root
python -m venv .venv
.\.venv\Scripts\Activate.ps1        # macOS/Linux: source .venv/bin/activate

pip install -r requirements.txt

# frontend deps
cd web; npm install; cd ..
```

Legacy `.doc` conversion uses Antiword or LibreOffice (`soffice`); `.ppt`, `.pages`,
and `.key` conversion falls back to LibreOffice. Install the relevant converter and
ensure it is on `PATH`. Modern Office formats use native parsers. SVG/PSD/AI
graphics are normalized for vision processing, and audio files contribute metadata only.

Create a `.env` file in the repo root (gitignored):

```
GEMINI_API_KEY=your_key_here
# optional:
GEMINI_MODEL=gemini-3.8-flash
RFQ_SIGNATURE=Best regards,
Procurement Team
```

## Run — Web UI (recommended)

Two processes, from the repo root (keep the first terminal open):

```powershell
# 1) backend  (http://localhost:8000)
autpro
python -m uvicorn server.app:app --reload --port 8000
```

```
cd web
runpro
```

Then open **http://localhost:5173** (Vite proxies `/api` → `:8000`):

1. Drag in an ITB folder or select files (PDF / Word / Excel / images).
2. Optionally click documents in **Settings · Skip Files** (or type exact filenames) to exclude them.
3. Click **RUN JOBLIST** — progress streams live.
4. When done: **Download specification sheet (.docx)** and copy the generated **quotation email**.

To build the frontend for production: `cd web; npm run build` (output in `web/dist`).
Run the frontend tests with `cd web; npm test`.

The **Ask away** toolbar opens the Gemini procurement assistant. Add a personal
Gemini API key in Settings before sending a question; the key stays on the
backend. Your messages and recent conversation are sent to Gemini and may use
API quota. Documents and drafts are not included automatically: paste only text
you are permitted to share. Review the response before relying on it; the
assistant does not make changes or send emails. Chat history stays in the
current page session and is cleared on reload or sign-out. Long conversations
send only recent turns. Minimize the chat to a bar and reopen it without losing
the current conversation. Search saved runs and directory entries from the sidebar.

Press **Ctrl+F** (or **Command+F** on macOS) to toggle fullscreen, including while
editing a field. This replaces the browser's Find shortcut in the app. Press
**Esc** to exit fullscreen. Browser or embedding restrictions may block fullscreen.

## Accounts and sessions

Anyone who can reach the sign-in page can create a regular user account. New accounts
do not have administrator privileges, but can access the application's regular-user
features; restrict network access if public registration is not appropriate.
Administrators can reset passwords; the Forgot Password link directs users to an
administrator because email-based recovery is not configured. Create the first admin
using the CLI or the `ADMIN_USERNAME` and `ADMIN_PASSWORD` environment variables
before allowing registrations; environment bootstrapping runs only when no users exist.
Sessions expire at the next midnight in the backend server's local time,
regardless of activity or the user's local time. Sign in again after midnight.

The email composer warns before leaving unsaved changes or closing the page.
Session expiry still signs you out without waiting for confirmation. Standalone
composer attachments are held only in the current browser session and must be
selected again after reloading, even after saving the draft; uncommitted BCC
input and the temporary manual BCC mode are not saved.

Queued or running JobList runs that were interrupted by a backend restart are
marked interrupted. Open the run and choose Retry to process its original uploads
manually using your saved provider key; it does not restart automatically. This
recovery mechanism assumes a single backend process, not multiple workers.
History storage errors are reported in the interface; check the server logs and
available disk space before retrying.

## Offline backup and restore

Backups include `data`, `outputs`, and the root `.env` if present, including
private documents, account data, and secrets. They are **not encrypted**:
choose a private, encrypted location and never commit or share the backup.
Browser-only drafts and theme preferences are not included. If `AUTH_SECRET`
is set outside `.env`, preserve that exact value separately in secure storage;
it is required to decrypt saved AI keys.

Stop the backend, frontend and any CLI processes that can modify data before
creating or restoring a backup. The flag below is your confirmation, not an
automatic check. From the repository root, choose a **new**, non-existing folder
outside the repository (its parent must already exist):

```powershell
python -m server.backup create "C:\PrivateBackups\vsmart-backup" --server-stopped
python -m server.backup restore "C:\PrivateBackups\vsmart-backup" "C:\PrivateBackups\vsmart-restore" --server-stopped
```

Restore verifies file checksums and writes only into the new staging folder; it
does not replace the live application. With all processes still stopped, move
the existing `data`, `outputs`, and `.env` out of the repository to a safe
location, then move the corresponding restored items into the repository root.
Keep the old copies until the restored application is verified. Restore the
original external `AUTH_SECRET`, if applicable, before starting the backend.
A failed operation may leave an incomplete destination folder; inspect and
remove it before retrying with that name.

The dashboard theme switcher offers a clean light theme, dark theme and
system mode. The selected preference is saved in the browser; system mode follows
the device setting. Dashboard and composer cards use understated neutral surfaces,
with crimson reserved for primary actions and focus. Theme changes use a 750 ms
circular reveal where supported, and switch instantly for reduced motion or
browsers without View Transitions. The saved preference is applied in the page
head before the app loads; changing themes does not require a server request.

## CLI

```powershell
# Extract ITB content and generate the spec sheet
python cli.py extract --itb-dir ./data/itb --pattern "*ITB*" --skip "GTC.pdf,Exhibit V.pdf"

# List what matches a folder and how much text each file yields
python cli.py analyze --itb-dir ./data/itb --pattern "*ITB*"

# Step 3: vendors + RFQ package
python cli.py setup-vendors
python cli.py dispatch --spec-sheet ./outputs/specification_sheet.docx

# Full workflow (extract + setup vendors)
python cli.py run-all
```

`extract` options: `--itb-dir`, `--output`, `--pattern` (default `*ITB*`), `--images`, `--no-images`, `--model`, `--skip`.

## Configuration

`.env` (repo root, gitignored):

| Variable | Required | Notes |
|---|---|---|
| `GEMINI_API_KEY` | yes | https://aistudio.google.com/apikey |
| `GEMINI_MODEL` | no | defaults to `gemini-3.8-flash` |
| `RFQ_SIGNATURE` | no | signature block for the quotation email |
| `AUTH_SECRET` | prod | signs sessions and encrypts saved AI keys; changing it signs everyone out |
| `ALLOWED_ORIGINS` | prod | comma-separated credentialed CORS origins; wildcards are ignored |
| `COOKIE_SECURE` | no | auto-detects HTTPS; set `true` when TLS terminates at a proxy |
| `COOKIE_SAMESITE` | no | `strict` (default), `lax` or `none` |
| `PASSWORD_MIN_LENGTH` | no | admin-created accounts and password resets default to 4; self-registration requires at least 8 characters, a letter and a number, or this minimum if higher |
| `MAX_UPLOAD_FILE_MB` | no | per-file limit, default 100 |
| `MAX_UPLOAD_TOTAL_MB` | no | per-request limit, default 250 |
| `MAX_UPLOAD_FILES` | no | files per job, default 100 |

Free-tier Gemini quota is ~20 requests/day **per model**. The processor falls back through
several models and caches results in `data/.ai_cache/`, so repeat runs cost no extra quota.

## Project structure

```
server/            FastAPI backend (app.py, jobs.py, pipeline.py, history.py)
processors/        Gemini classification (ai_processor.py)
extractors/        PDF (pdf_extractor.py) + Word/Excel (office_extractor.py)
generators/        Spec sheet (enhanced_spec_sheet.py), RFQ email (rfq_email_generator.py),
                   RFQ dispatch (rfq_dispatcher.py), layout reference (technicalSpecFormat.py)
cli.py             Command-line entry point
web/               Vite + React + Tailwind UI (history sidebar + results)
data/              uploads, workspaces, history index, vendor list, AI cache (gitignored)
outputs/           Generated documents (gitignored)
```

## Notes

- `data/itb/`, `data/uploads/`, `data/workspaces/`, `data/.ai_cache/` and `outputs/` are gitignored and may hold
  confidential bid documents — never commit them.
- Finished runs are saved to a **history** sidebar (left of the UI) and persist across restarts
  in `data/history.json` + `data/workspaces/<job_id>/job.json`. Reopen any past run to view its
  line items, RFQ email and download its spec sheet; hover an entry to **rename** or **delete**
  it (delete removes the stored workspace too).
- **Add files to a finished run**: use "+ Add Files to ITB" above the results.
  Uploading extra documents/screenshots reprocesses *only the new (or changed) files* with
  Gemini and merges their line items into the existing run, then rebuilds the spec sheet
  and RFQ email — no need to re-run the whole folder. Per-file content hashes (stored in the
  job config) avoid double-processing, so a re-uploaded file with new content is picked up.
- The pipeline log collapses when a run completes. Open **Version History** above the
  results to inspect audit events or download earlier snapshots; **Generate Email**
  remains available below the results.
- A completed run replaces the upload area with an active-ITB strip; use **Expand
  Drop Zone** or **New Upload / Re-upload** to reopen the upload controls.
- The RFQ email is generated deterministically (no API calls) — one email covering all line items.
