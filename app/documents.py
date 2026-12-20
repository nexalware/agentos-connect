"""Takes the words out of a PDF or Word document, in a separate short-lived program.

A broken or hostile document can only stop this program, never the app, and the program gets none
of the app's keys.
"""

from __future__ import annotations

import html
import io
import re
import subprocess
import sys
import zipfile
from pathlib import Path

MAX_WORDS = 1_000_000
MAX_PAGES = 500
MAX_UNPACKED = 30 * 1024 * 1024
SECONDS = 25
KINDS = (".pdf", ".docx")


def _pdf(data: bytes) -> str:
    """The words of a PDF.

    Args:
        data: The file.

    Returns:
        Its text, with a line before each page.
    """
    from pypdf import PdfReader

    found: list[str] = []
    size = 0
    for number, page in enumerate(PdfReader(io.BytesIO(data)).pages[:MAX_PAGES], 1):
        text = page.extract_text().strip()
        if text:
            found.append(f"[Page {number}]\n{text}")
            size += len(text)
        if size > MAX_WORDS:
            break
    return "\n\n".join(found)


def _docx(data: bytes) -> str:
    """The words of a Word document.

    Args:
        data: The file.

    Returns:
        Its text, one line per paragraph.

    Raises:
        ValueError: It unpacks to far more than a document needs.
    """
    with zipfile.ZipFile(io.BytesIO(data)) as pack:
        if pack.getinfo("word/document.xml").file_size > MAX_UNPACKED:
            raise ValueError("too large")
        page = pack.read("word/document.xml").decode("utf-8", "replace")
    page = re.sub(r"<w:(?:tab|br)\b[^>]*>", " ", page)
    lines = (html.unescape(re.sub(r"<[^>]*>", "", part)).strip() for part in page.split("</w:p>"))
    return "\n".join(line for line in lines if line)


def words(name: str, data: bytes) -> str:
    """Take the words out of a document.

    Args:
        name: Its file name, which says what kind it is.
        data: The file.

    Returns:
        The text; empty when there is none, such as in a scanned PDF.

    Raises:
        ValueError: It could not be read; the text is for the person.
    """
    kind = Path(name).suffix.lower()
    try:
        done = subprocess.run(
            [sys.executable, "-m", "app.documents", kind],
            input=data, capture_output=True, timeout=SECONDS, check=True, env={"PYTHONIOENCODING": "utf-8"},
            cwd=Path(__file__).resolve().parent.parent,
        )
    except (subprocess.SubprocessError, OSError):
        raise ValueError("I could not read that document. It may be locked or damaged.") from None
    return done.stdout.decode("utf-8", "replace")


if __name__ == "__main__":
    read = {".pdf": _pdf, ".docx": _docx}[sys.argv[1]]
    sys.stdout.write(read(sys.stdin.buffer.read())[:MAX_WORDS].encode("utf-8", "replace").decode())
