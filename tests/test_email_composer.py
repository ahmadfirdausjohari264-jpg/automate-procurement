from io import BytesIO
import unittest
from zipfile import ZipFile

from server.email_composer import build_attachment_zip
from server.upload_guard import UploadValidationError


class Upload:
    def __init__(self, filename, content):
        self.filename = filename
        self.file = BytesIO(content)


class EmailComposerTests(unittest.TestCase):
    def test_attachment_zip_contains_only_sanitized_uploaded_files(self):
        archive_bytes = build_attachment_zip([
            Upload("../specification.pdf", b"%PDF-1.7\nexample"),
            Upload("terms.rtf", b"{\\rtf1 example}"),
        ])

        with ZipFile(BytesIO(archive_bytes)) as archive:
            self.assertEqual(archive.namelist(), ["specification.pdf", "terms.rtf"])
            self.assertEqual(archive.read("specification.pdf"), b"%PDF-1.7\nexample")

    def test_attachment_zip_rejects_unapproved_extensions(self):
        with self.assertRaises(UploadValidationError):
            build_attachment_zip([Upload("notes.txt", b"not allowed")])


if __name__ == "__main__":
    unittest.main()
