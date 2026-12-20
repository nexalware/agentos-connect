"""Files and folders a person adds to a chat, and the tools their assistant reads them with.

They are kept in the database with the chat, never as files on this computer, so a tool can reach
only the files of its own chat. Files that usually hold passwords are refused, and keys found inside
other files are hidden from the model and never pushed.
"""

from __future__ import annotations

import os
import re
import time
from collections.abc import Callable
from pathlib import PurePosixPath
from typing import Any

from nexalware_agentos import McpToolFailed, NexalwareError, Tool, tool

from app import connections, db, documents

MAX_FILES = 3000
MAX_FILE = 1024 * 1024
MAX_DOCUMENT = 15 * 1024 * 1024
MAX_UPLOAD = 25 * 1024 * 1024
MAX_PERSON = 100 * 1024 * 1024
MAX_PATH = 300
MAX_UPLOADS = 5
DAY = 24 * 60 * 60
LINES = 400
LONGEST_READ = 30_000
LISTED = 400
MATCHES = 60
PUSH_FILES = 100
PUSH_BYTES = 900_000
PUSH = "push_files_to_github"
NAMES = {"list_files", "read_file", "search_files", PUSH}

_SECRET_NAME = re.compile(
    r"^(\.env(\..+)?|.+\.env|\.netrc|\.pgpass|\.npmrc|\.pypirc|\.htpasswd|\.git-credentials|id_(rsa|dsa|ecdsa|ed25519)|"
    r"credentials(\.json)?|service[-_]?account.*\.json|.+\.(pem|key|p12|pfx|jks|keystore|ppk|tfstate|tfvars))$",
    re.IGNORECASE,
)
_EXAMPLE_NAME = re.compile(r"\.(example|sample|template)$", re.IGNORECASE)
_KEY = re.compile(
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|\Z)"
    r"|\b(?:sk|rk|pk)[-_](?:live|test|ant|proj|svcacct)[-_][A-Za-z0-9_-]{16,}"
    r"|\bsk-[A-Za-z0-9]{32,}|\bgsk_[A-Za-z0-9]{30,}|\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}"
    r"|\bgh[opsur]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{40,}|\bglpat-[A-Za-z0-9_-]{20,}"
    r"|\bA(?:KIA|SIA)[A-Z0-9]{16}\b|\bAIza[A-Za-z0-9_-]{35}|\bxox[abprs]-[A-Za-z0-9-]{20,}|\b\d{8,10}:AA[A-Za-z0-9_-]{32,}"
)


def _path(path: str) -> str:
    """Check a file's place inside what was added.

    Args:
        path: E.g. ``shop/src/app.py``.

    Returns:
        The same with ``/`` between its parts; empty when it is not a plain place.
    """
    path = path.replace("\\", "/")
    parts = path.split("/")
    plain = len(path) <= MAX_PATH and path.isprintable() and all(p not in ("", ".", "..") for p in parts)
    return path if plain else ""


def holds_secrets(path: str) -> bool:
    """Whether a file's name says it holds passwords or keys.

    Args:
        path: The file.

    Returns:
        True for names such as ``.env`` and ``server.pem``, not for ``.env.example``.
    """
    name = PurePosixPath(path).name
    return bool(_SECRET_NAME.match(name)) and not _EXAMPLE_NAME.search(name)


def without_keys(text: str) -> str:
    """Hide keys in text the model is about to see.

    Args:
        text: From a file.

    Returns:
        The same, with each key replaced.
    """
    return _KEY.sub("[a key was hidden here]", text)


def begin(user_id: int, name: str) -> str:
    """Start adding a folder or a few files.

    Args:
        user_id: Whose they are.
        name: The folder's name; empty for single files.

    Returns:
        The upload's id.
    """
    upload_id = os.urandom(12).hex()
    with db.connect() as conn:
        conn.execute("DELETE FROM uploads WHERE message_id IS NULL AND created < ?", (time.time() - DAY,))
        conn.execute(
            "INSERT INTO uploads (id, user_id, name, created) VALUES (?, ?, ?, ?)",
            (upload_id, user_id, " ".join(name.split())[:80], time.time()),
        )
    return upload_id


def add(user_id: int, upload_id: str, found: list[tuple[str, str]], document: bool = False) -> int:
    """Add files to an upload that was not sent yet.

    Args:
        user_id: Who adds them.
        upload_id: The upload.
        found: Each file's path and text.
        document: They are the words of a document, so they are for reading and are never pushed.

    Returns:
        How many were added; ones that may hold passwords, or are not plain text, are not.

    Raises:
        KeyError: This person has no such upload waiting.
        ValueError: It is too much; the text is for the person.
    """
    rows = []
    for path, text in found:
        path = _path(path)
        text = text.encode("utf-8", "replace").decode()
        size = len(text.encode())
        if path and not holds_secrets(path) and "\0" not in text and size <= MAX_FILE:
            rows.append((upload_id, path, text, size, int(document)))
    with db.connect() as conn:
        if not conn.execute("SELECT 1 FROM uploads WHERE id = ? AND user_id = ? AND message_id IS NULL", (upload_id, user_id)).fetchone():
            raise KeyError(upload_id)
        conn.executemany("INSERT OR REPLACE INTO upload_files (upload_id, path, text, size, document) VALUES (?, ?, ?, ?, ?)", rows)
        count, size = conn.execute("SELECT COUNT(*), COALESCE(SUM(size), 0) FROM upload_files WHERE upload_id = ?", (upload_id,)).fetchone()
        everything = conn.execute(
            "SELECT COALESCE(SUM(f.size), 0) FROM upload_files f JOIN uploads u ON u.id = f.upload_id WHERE u.user_id = ?", (user_id,)
        ).fetchone()[0]
        problem = ""
        if count > MAX_FILES or size > MAX_UPLOAD:
            problem = f"That is too much at once. Add up to {MAX_FILES:,} files and 25 MB, for example only the folder with your code."
        elif everything > MAX_PERSON:
            problem = "Your files take up too much space. Delete chats with files you no longer need, then try again."
        if problem:
            conn.execute("DELETE FROM uploads WHERE id = ?", (upload_id,))
    if problem:
        raise ValueError(problem)
    return len(rows)


def add_document(user_id: int, upload_id: str, path: str, data: bytes) -> int:
    """Add the words of a PDF or Word document.

    Args:
        user_id: Who adds it.
        upload_id: The upload.
        path: Its place and name.
        data: The file.

    Returns:
        1 when it was added.

    Raises:
        KeyError: This person has no such upload waiting.
        ValueError: It could not be read; the text is for the person.
    """
    if not path.lower().endswith(documents.KINDS):
        raise ValueError("I can read PDF and Word (.docx) documents, and files with plain text.")
    if len(data) > MAX_DOCUMENT:
        raise ValueError("That document is too large. Use one under 15 MB.")
    text = documents.words(path, data)
    if not text.strip():
        raise ValueError("There are no words I can read in that document. If it is a scan, add its pages as pictures.")
    while len(text.encode()) > MAX_FILE:
        text = text[: int(len(text) * 0.9)]
    return add(user_id, upload_id, [(path, text)], document=True)


def drop(user_id: int, upload_id: str) -> None:
    """Remove an upload that was not sent.

    Args:
        user_id: Whose it is.
        upload_id: The upload.
    """
    with db.connect() as conn:
        conn.execute("DELETE FROM uploads WHERE id = ? AND user_id = ? AND message_id IS NULL", (upload_id, user_id))


def send(user_id: int, message_id: int, upload_ids: list[str]) -> str:
    """Put uploads in a chat with the message they go with.

    Args:
        user_id: Whose they are.
        message_id: The message.
        upload_ids: The uploads.

    Returns:
        What to tell the agent about them; empty when there is nothing.
    """
    added = []
    with db.connect() as conn:
        for upload_id in upload_ids:
            conn.execute("UPDATE uploads SET message_id = ? WHERE id = ? AND user_id = ? AND message_id IS NULL", (message_id, upload_id, user_id))
            rows = conn.execute(
                "SELECT f.path, u.name FROM upload_files f JOIN uploads u ON u.id = f.upload_id WHERE u.id = ? AND u.message_id = ? ORDER BY f.path",
                (upload_id, message_id),
            ).fetchall()
            if rows and rows[0]["name"]:
                added.append(f"the folder {rows[0]['name']!r} with {len(rows)} files")
            else:
                added += [f"the file {r['path']!r}" for r in rows[:20]]
    return f"\n\n[I added {', '.join(added)} to this chat. Read them with list_files, read_file and search_files.]" if added else ""


def of_chat(chat_id: str) -> dict[int, list[dict[str, Any]]]:
    """What was added to each message of a chat.

    Args:
        chat_id: The chat.

    Returns:
        By message: each upload's ``name`` and number of ``files``.
    """
    found: dict[int, list[dict[str, Any]]] = {}
    with db.connect() as conn:
        for r in conn.execute(
            "SELECT u.message_id, u.name, COUNT(f.path) AS files, MIN(f.path) AS first FROM uploads u JOIN messages m ON m.id = u.message_id "
            "JOIN upload_files f ON f.upload_id = u.id WHERE m.chat_id = ? GROUP BY u.id ORDER BY u.rowid",
            (chat_id,),
        ):
            name = r["name"] or (r["first"] if r["files"] == 1 else "")
            found.setdefault(r["message_id"], []).append({"name": name, "folder": bool(r["name"]), "files": r["files"]})
    return found


_NEWEST = (
    "SELECT f.path, f.size, f.document, {text} MAX(u.message_id) FROM upload_files f JOIN uploads u ON u.id = f.upload_id "
    "JOIN messages m ON m.id = u.message_id WHERE m.chat_id = ? AND u.user_id = ? {where} GROUP BY f.path ORDER BY f.path"
)


def _all(chat_id: str, user_id: int, folder: str = "", text: bool = False) -> list[Any]:
    """The files of one chat; when one was added twice, the newer one.

    Args:
        chat_id: The chat.
        user_id: Whose chat it is.
        folder: Only those in this folder.
        text: Also what is in them.

    Returns:
        Rows with ``path``, ``size``, ``document`` and, when asked for, ``text``.
    """
    folder = folder.strip().strip("/")
    inside = "AND substr(f.path, 1, ?) = ?" if folder else ""
    values = (len(folder) + 1, f"{folder}/") if folder else ()
    with db.connect() as conn:
        return conn.execute(_NEWEST.format(text="f.text," if text else "", where=inside), (chat_id, user_id, *values)).fetchall()


def has_any(chat_id: str) -> bool:
    """Whether a chat has files.

    Args:
        chat_id: The chat.

    Returns:
        True when it does.
    """
    with db.connect() as conn:
        return bool(conn.execute("SELECT 1 FROM uploads u JOIN messages m ON m.id = u.message_id WHERE m.chat_id = ? LIMIT 1", (chat_id,)).fetchone())


def to_push(chat_id: str, user_id: int, folder: str) -> tuple[list[tuple[str, str]], list[str]]:
    """The files a push would send, as they will be named in the repository.

    Args:
        chat_id: The chat.
        user_id: Whose chat it is.
        folder: The folder whose contents go in; empty for all files.

    Returns:
        Each path with its text, and the paths left out because they hold a key.
    """
    rows = [r for r in _all(chat_id, user_id, folder, text=True) if not r["document"]]
    top = folder.strip().strip("/")
    if not top and rows:
        tops = {r["path"].split("/")[0] if "/" in r["path"] else "" for r in rows}
        top = tops.pop() if len(tops) == 1 else ""
    cut = len(top) + 1 if top else 0
    return [(r["path"][cut:], r["text"]) for r in rows if not _KEY.search(r["text"])], [r["path"] for r in rows if _KEY.search(r["text"])]


def push_warning(chat_id: str, user_id: int, arguments: dict[str, Any]) -> str:
    """What a person should know before they allow a push.

    Args:
        chat_id: The chat.
        user_id: The person.
        arguments: What the agent wants to push, and where.

    Returns:
        How many files go, what is replaced and what is left out.
    """
    ready, left = to_push(chat_id, user_id, str(arguments.get("folder") or ""))
    words = f"{len(ready)} {'file goes' if len(ready) == 1 else 'files go'} to GitHub. Files there with the same names are replaced. In a public repository, anyone can read them."
    return f"{words} Left out because they hold a key: {', '.join(left[:5])}{' and more' if len(left) > 5 else ''}." if left else words


def tools(user_id: int, chat_id: str) -> list[Tool]:
    """The tools for the files of one chat.

    Args:
        user_id: Whose chat it is.
        chat_id: The chat; the tools can reach no other.

    Returns:
        The tools; none when the chat has no files, and pushing only while GitHub is connected.
    """
    if not has_any(chat_id):
        return []
    made: list[Callable[..., str]] = []

    def list_files(folder: str = "") -> str:
        """List the files the person added to this chat.

        Args:
            folder: Only what is in this folder, e.g. "shop/src"; empty for everything.
        """
        rows = _all(chat_id, user_id, folder)
        if not rows:
            return "There are no files there. Use an empty folder to list everything."
        if len(rows) <= LISTED:
            return "\n".join(f"{r['path']} ({r['size']:,} bytes)" for r in rows)
        depth = folder.strip("/").count("/") + 2 if folder.strip("/") else 2
        counts: dict[str, int] = {}
        for r in rows:
            parts = r["path"].split("/")
            place = "/".join(parts[:depth]) + ("/" if len(parts) > depth else "")
            counts[place] = counts.get(place, 0) + 1
        lines = [f"{place} ({n} files)" if place.endswith("/") else place for place, n in counts.items()]
        return f"{len(rows)} files. List a folder to see inside it:\n" + "\n".join(lines[:LISTED])

    def read_file(path: str, from_line: int = 1) -> str:
        """Read a file the person added to this chat.

        Args:
            path: The file, as list_files shows it.
            from_line: The first line to read, for a long file.
        """
        with db.connect() as conn:
            row = conn.execute(_NEWEST.format(text="f.text,", where="AND f.path = ?"), (chat_id, user_id, path.strip())).fetchone()
        if row is None:
            return "There is no such file. Find its full path with list_files or search_files."
        lines = without_keys(row["text"]).splitlines()
        first = max(1, from_line)
        shown, size = [], 0
        for number, line in enumerate(lines[first - 1 : first - 1 + LINES], first):
            line = f"{number}\t{line[:2000]}"
            size += len(line)
            if size > LONGEST_READ:
                break
            shown.append(line)
        end = first + len(shown) - 1
        more = f"\n[{len(lines) - end} more lines. Go on with from_line={end + 1}.]" if end < len(lines) else ""
        return "\n".join(shown) + more if shown else "There is nothing there."

    def search_files(words: str, folder: str = "") -> str:
        """Find where words appear in the files the person added, in their names or in their text.

        Args:
            words: The exact words to look for; large and small letters are the same.
            folder: Only in this folder; empty for everywhere.
        """
        wanted = words.strip().lower()
        if not wanted:
            return "Say which words to look for."
        found: list[str] = []
        for r in _all(chat_id, user_id, folder, text=True):
            if wanted in r["path"].lower():
                found.append(f"{r['path']} (the name)")
            if wanted in r["text"].lower():
                lines = without_keys(r["text"]).splitlines()
                found += [f"{r['path']}:{n}: {line.strip()[:200]}" for n, line in enumerate(lines, 1) if wanted in line.lower()]
            if len(found) > MATCHES:
                return "\n".join(found[:MATCHES]) + "\n[There are more. Use longer words or a folder.]"
        return "\n".join(found) or "Those words are not in the files."

    made += [list_files, read_file, search_files]
    ready = [tool(f) for f in made]
    return [*ready, _push_tool(user_id, chat_id)] if "github" in connections.connected_keys(user_id) else ready


def _push_tool(user_id: int, chat_id: str) -> Tool:
    """The tool that puts a chat's files in a GitHub repository with the person's own sign-in.

    Args:
        user_id: Whose files and sign-in.
        chat_id: The chat.

    Returns:
        The tool, which always asks first.
    """

    def push_files_to_github(owner: str, repository: str, commit_message: str, branch: str = "main", folder: str = "") -> str:
        """Put the files the person added to this chat in a GitHub repository, exactly as they are.

        Use this instead of writing the files yourself. The repository and the branch must exist; a
        new repository needs its first commit (autoInit) before this works.

        Args:
            owner: The person or organization the repository belongs to.
            repository: Its name.
            commit_message: What the commit says.
            branch: The branch to put them on.
            folder: The added folder whose contents go in the repository; empty for everything added.
        """
        files, left = to_push(chat_id, user_id, folder)
        if not files:
            raise RuntimeError("There are no files to push there. Check the folder with list_files.")
        batches: list[list[dict[str, str]]] = [[]]
        size = 0
        for path, text in files:
            length = len(text.encode())
            if batches[-1] and (len(batches[-1]) >= PUSH_FILES or size + length > PUSH_BYTES):
                batches.append([])
                size = 0
            batches[-1].append({"path": path, "content": text})
            size += length
        github = connections.entry(user_id, "github").server(user_id)
        done = 0
        for number, batch in enumerate(batches, 1):
            part = f" ({number} of {len(batches)})" if len(batches) > 1 else ""
            try:
                github.call("push_files", owner=owner, repo=repository, branch=branch, message=commit_message + part, files=batch)
            except (McpToolFailed, NexalwareError) as error:
                raise RuntimeError(f"GitHub did not take the files: {error}. {done} of {len(files)} files are there already.") from None
            done += len(batch)
        said = f"{done} files are now in https://github.com/{owner}/{repository} on the branch {branch}."
        return said + (f" Left out because they hold a key: {', '.join(left[:20])}." if left else "")

    return tool(push_files_to_github, approval=True, effects=["network"], parallel=False)
