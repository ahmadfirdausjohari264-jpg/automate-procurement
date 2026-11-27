"""Sanitize RFQ email text and remove URI/email formatting artifacts."""
import re
from typing import Optional
from urllib.parse import unquote


_SECTION_TITLES = {
    "dear sir/madam,",
    "dear sir/madam:",
    "tender title:",
    "requested items:",
    "requirements:",
}


def sanitize_email_text(value: Optional[str]) -> str:
    """Decode URI text and normalize subject/body whitespace and bullets."""
    text = str(value or "")

    # Decode nested URI encoding (for example, ``%2520``) a few times.
    for _ in range(3):
        decoded = unquote(text)
        if decoded == text:
            break
        text = decoded

    # Plus signs are always literal spaces in the email text in this pipeline.
    text = text.replace("+", " ")
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", text)

    lines = []
    for raw_line in text.split("\n"):
        line = raw_line.strip()
        line = re.sub(r"^(?:\+{2,}-*|\-{2,}\+*|\+-+|-+\+)\s*", "", line)

        # URI encoders sometimes leave leading mixed sequences such as
        # "+++-" or "+--+" before the real email content.
        line = re.sub(
            r"^(?:\+\s*){2,}-*\s*"
            r"|^(?:-\s*){2,}\+*\s*"
            r"|^\+\-+\s*"
            r"|^-+\+\s*",
            "",
            line,
            count=1,
        )
        line = re.sub(r"^\+[-+]*\s*", "", line)
        line = re.sub(r"^[-+]\s+", "", line)

        if re.match(r"^[-\u2022]\s*", line):
            line = "- " + re.sub(r"^[-\u2022]\s*", "", line).strip()

        lines.append(line)

    # Collapse excessive blank lines while retaining paragraph structure.
    normalized = []
    blank_pending = False
    for line in lines:
        if not line:
            blank_pending = bool(normalized)
            continue
        if blank_pending:
            normalized.append("")
            blank_pending = False

        normalized.append(line)

    while normalized and not normalized[-1]:
        normalized.pop()

    # Keep key RFQ sections separated from adjacent content.
    spaced = []
    for line in normalized:
        key = line.lower().rstrip()
        is_section = key in _SECTION_TITLES or key.startswith("tender / rfq reference:")
        if is_section and spaced and spaced[-1] != "":
            spaced.append("")
        spaced.append(line)

    result = "\n".join(spaced)
    result = re.sub(r"\n{3,}", "\n\n", result)
    return re.sub(r"[ \t]+", " ", result).strip()

