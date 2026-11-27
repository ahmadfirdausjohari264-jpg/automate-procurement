"""Helpers for packaging attachments from the standalone email composer."""
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Sequence
from zipfile import ZIP_DEFLATED, ZipFile

from server.upload_guard import UploadValidationError, save_uploads


COMPOSER_ATTACHMENT_EXTENSIONS = frozenset({".pdf", ".xlsx", ".docx", ".rtf"})


def build_attachment_zip(files: Sequence) -> bytes:
    """Validate selected files and return a ZIP without retaining uploads."""
    if not files:
        raise UploadValidationError("Select at least one attachment.")

    with TemporaryDirectory(prefix="email-composer-") as temp_dir:
        names = save_uploads(
            files,
            Path(temp_dir),
            allowed_extensions=COMPOSER_ATTACHMENT_EXTENSIONS,
        )
        archive = BytesIO()
        with ZipFile(archive, "w", ZIP_DEFLATED) as zipped:
            for name in names:
                zipped.write(Path(temp_dir) / name, arcname=name)
        return archive.getvalue()
