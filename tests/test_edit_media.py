import errno
import runpy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

editor = runpy.run_path(str(Path(__file__).resolve().parents[1] / "bin" / "edit-media.py"))


class MediaExport(unittest.TestCase):
    def test_phone_storage_retries_without_overwrite(self):
        with tempfile.TemporaryDirectory() as tmp, patch("os.link", side_effect=PermissionError(errno.EPERM, "links disabled")):
            source = Path(tmp) / "staged"
            target = Path(tmp) / "export"
            source.write_bytes(b"first complete export")
            editor["publish_video"](source, target)
            source.write_bytes(b"second export")
            with self.assertRaises(FileExistsError):
                editor["publish_video"](source, target)
            self.assertEqual(target.read_bytes(), b"first complete export")

    def test_incomplete_copy_is_removed(self):
        with tempfile.TemporaryDirectory() as tmp, patch("os.link", side_effect=OSError(errno.ENOTSUP, "no links")):
            source = Path(tmp) / "staged"
            target = Path(tmp) / "export"
            source.write_bytes(b"staged")
            with patch("shutil.copyfileobj", side_effect=OSError(errno.ENOSPC, "full")):
                with self.assertRaises(OSError):
                    editor["publish_video"](source, target)
            self.assertFalse(target.exists())
            self.assertEqual(source.read_bytes(), b"staged")

    def test_cuts_at_start_middle_and_end(self):
        log = "silence_start: 0\nsilence_end: 2\nsilence_start: 5\nsilence_end: 7\nsilence_start: 10"
        self.assertEqual(editor["speech_spans"](log, 12), [(2, 5), (7, 10)])
        self.assertEqual(editor["speech_spans"]("", 12), [(0, 12)])
        self.assertEqual(editor["speech_spans"]("silence_start: 0", 12), [])


if __name__ == "__main__":
    unittest.main()
