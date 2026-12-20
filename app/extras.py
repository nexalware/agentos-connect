"""What every person's agent can do besides their services: read the web, tell the time, see
pictures and use the model they choose.

Nothing here touches the computer the app runs on, so it is safe when many people use the app.
"""

from __future__ import annotations

import http.client
import ipaddress
import os
import re
import socket
import ssl
import threading
import time
import urllib.parse
from dataclasses import dataclass
from zoneinfo import available_timezones

from nexalware_agentos import models, toolbox
from nexalware_agentos.models import Image
from nexalware_agentos.toolbox import BuiltinTool

from app import db

WEBSITES = {"web_fetch", "read_site"}
ALLOWED_MODELS = [m.strip() for m in os.environ.get("CONNECT_MODELS", "").split(",") if m.strip()]
SMALLEST_CONTEXT = 32_000
MAX_PICTURE = 5 * 1024 * 1024
MAX_PICTURES = 4
MAX_WAITING_PICTURES = 20
PICTURES_STAY_FOR = 3
DAY = 24 * 60 * 60
DOWNLOAD_SECONDS = 12
MAX_REDIRECTS = 3
DOWNLOADS_A_MINUTE = 20
GROUPS = {
    "premium": "Most capable, costs the most",
    "frontier": "Best for hard tasks",
    "standard": "Good for most tasks",
    "small": "Fastest, costs the least",
}
_ADDRESS = re.compile(
    r"(?<![@\w.-])(?:https?://)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}(?![a-z0-9@-])(?::\d{2,5})?(?:[/?][^\s<>\"'`()\[\]]*)?",
    re.IGNORECASE,
)
_search: tuple[float, bool] = (0.0, False)
_search_lock = threading.Lock()
_downloads: dict[int, list[float]] = {}
_downloads_lock = threading.Lock()


@dataclass(frozen=True, slots=True)
class Choice:
    """A model a person may choose.

    Fields:
        model: Its AgentOS name, e.g. ``anthropic/claude-sonnet-5-5``.
        name: The name shown, e.g. ``Claude Sonnet 5.5``.
        group: What it is good for.
        sees: It can look at pictures.
    """

    model: str
    name: str
    group: str
    sees: bool


def shown_name(model: str) -> str:
    """Write a model's name the way people know it.

    Args:
        model: E.g. ``openai/gpt-6.2-sol``.

    Returns:
        E.g. ``GPT-6.2 Sol``.
    """
    bare = model.rsplit("/", 1)[-1].replace(":", "-")
    bare = re.sub(r"-(\d+)-(\d+)(?=-|$)", r"-\1.\2", bare)
    words = [w.upper() if w in {"gpt", "oss"} or re.fullmatch(r"\d+b", w) else w[:1].upper() + w[1:] for w in bare.split("-")]
    text = " ".join(words)
    return re.sub(r"^GPT ", "GPT-", text)


def choices() -> list[Choice]:
    """The models people may choose: those with a key that can hold a conversation with tools.

    ``CONNECT_MODELS`` keeps it to a shorter list.

    Returns:
        Each model once, the most capable group first.
    """
    found: dict[str, Choice] = {}
    for group in GROUPS:
        for m in models.list_models():
            if m.kind != "chat" or not m.usable or m.tier != group or m.model in found:
                continue
            if m.context_window < SMALLEST_CONTEXT or (ALLOWED_MODELS and m.model not in ALLOWED_MODELS):
                continue
            found[m.model] = Choice(m.model, shown_name(m.model), GROUPS[group], "image" in m.inputs)
    return list(found.values())


def choice(model: str) -> Choice | None:
    """Find a model people may choose.

    Args:
        model: Its AgentOS name.

    Returns:
        The model, or None when it may not be used here.
    """
    return next((c for c in choices() if c.model == model), None)


def _can_search() -> bool:
    """Whether web search works here: with a Claude key, or with SearXNG running on this computer.

    Returns:
        True when it does; checked at most once a minute.
    """
    global _search
    with _search_lock:
        checked, ready = _search
        if checked and time.monotonic() - checked < 60:
            return ready
        ready = any(m.usable and m.model.startswith("anthropic/") for m in models.list_models())
        if not ready:
            try:
                socket.create_connection(("127.0.0.1", 8888), timeout=0.3).close()
                ready = True
            except OSError:
                ready = False
        _search = (time.monotonic(), ready)
        return ready


def tools() -> list[BuiltinTool]:
    """The built-in tools every person's agent gets.

    Opening a website asks first, since an address can carry information out of the chat; see
    ``site_to_open`` for when the app answers by itself.

    Returns:
        The tools; web search only where it works, so nobody is told to set it up.
    """
    found = [toolbox.web_fetch.asking_first(), toolbox.read_site.asking_first(), toolbox.clock]
    return [*found, toolbox.web_search] if _can_search() else found


def site_to_open(tool: str, arguments: dict[str, object]) -> str:
    """The website a tool call opens.

    Args:
        tool: The tool's name.
        arguments: Its arguments.

    Returns:
        E.g. ``nexalware.com``; empty when it opens none.
    """
    if tool not in WEBSITES:
        return ""
    address = str(arguments.get("url", "")).strip()
    try:
        host = urllib.parse.urlsplit(address if "://" in address else f"https://{address}").hostname or ""
    except ValueError:
        return ""
    return host.lower().removeprefix("www.")


def _plain(address: str) -> str:
    """Write an address one way, so two spellings of the same page compare equal.

    Args:
        address: E.g. ``https://www.Nexalware.com/``.

    Returns:
        E.g. ``nexalware.com``; empty when it is not a plain address, such as one with a user name in it.
    """
    address = address.strip()
    try:
        parts = urllib.parse.urlsplit(address if "://" in address else f"https://{address}")
        port = f":{parts.port}" if parts.port else ""
    except ValueError:
        return ""
    if not parts.hostname or "@" in parts.netloc or parts.scheme not in ("http", "https"):
        return ""
    query = f"?{parts.query}" if parts.query else ""
    return f"{parts.hostname.removeprefix('www.')}{port}{parts.path.rstrip('/')}{query}"


def named_by_person(address: str, chat_id: str) -> bool:
    """Whether the person wrote exactly this address in the chat themselves.

    Args:
        address: The page a tool wants to open.
        chat_id: The chat.

    Returns:
        True when they did, so opening it is what they asked for. Another page of the same site is
        not enough: its address could carry something out of the chat.
    """
    wanted = _plain(address)
    with db.connect() as conn:
        rows = conn.execute("SELECT text FROM messages WHERE chat_id = ? AND role = 'user'", (chat_id,)).fetchall()
    named = {_plain(m.group(0).rstrip(".,;:!?")) for r in rows for m in _ADDRESS.finditer(r["text"])}
    return bool(wanted) and wanted in named


def time_zone(name: str) -> str:
    """Check the time zone a browser reports.

    Args:
        name: E.g. ``Africa/Lagos``.

    Returns:
        The same name, or empty when there is no such zone.
    """
    return name if name in available_timezones() else ""


def keep_picture(user_id: int, data: bytes) -> str:
    """Keep a picture until its message is sent.

    Args:
        user_id: Whose it is.
        data: The file.

    Returns:
        The picture's id.

    Raises:
        ValueError: It is not a picture, too large, or too many are waiting; the text is for the person.
    """
    if len(data) > MAX_PICTURE:
        raise ValueError("That picture is too large. Use one under 5 MB.")
    try:
        picture = Image.from_bytes(data)
    except ValueError:
        raise ValueError("That file is not a picture I can read. Use a PNG, JPEG, GIF or WebP.") from None
    picture_id = os.urandom(12).hex()
    with db.connect() as conn:
        conn.execute("DELETE FROM pictures WHERE message_id IS NULL AND created < ?", (time.time() - DAY,))
        waiting = conn.execute("SELECT COUNT(*) FROM pictures WHERE user_id = ? AND message_id IS NULL", (user_id,)).fetchone()[0]
        if waiting >= MAX_WAITING_PICTURES:
            raise ValueError("Too many pictures are waiting to be sent. Send some first.")
        conn.execute(
            "INSERT INTO pictures (id, user_id, media_type, data, created) VALUES (?, ?, ?, ?, ?)",
            (picture_id, user_id, picture.media_type, data, time.time()),
        )
    return picture_id


def picture(picture_id: str, user_id: int) -> Image | None:
    """Find one of the person's pictures.

    Args:
        picture_id: The picture.
        user_id: Who asks; other people's pictures are not found.

    Returns:
        The picture, or None.
    """
    with db.connect() as conn:
        row = conn.execute("SELECT media_type, data FROM pictures WHERE id = ? AND user_id = ?", (picture_id, user_id)).fetchone()
    return Image(row["data"], row["media_type"]) if row else None


class _PublicSite(http.client.HTTPSConnection):
    """A connection that goes only to the public internet.

    The address is checked and used in one step, so a name cannot point somewhere else in between.
    """

    def connect(self) -> None:
        """Connect to the first address of the site, when all of them are public."""
        found = socket.getaddrinfo(self.host, self.port, proto=socket.IPPROTO_TCP)
        if not all(ipaddress.ip_address(a[4][0]).is_global for a in found):
            raise OSError("not a public address")
        plain = socket.create_connection(found[0][4][:2], timeout=self.timeout)
        self.sock = ssl.create_default_context().wrap_socket(plain, server_hostname=self.host)


def _download(address: str) -> bytes:
    """Download a small public file over https, following a few redirects.

    Args:
        address: Where it is.

    Returns:
        The file.

    Raises:
        OSError: It is not public, too large, too slow or not there.
    """
    until = time.monotonic() + DOWNLOAD_SECONDS
    for _ in range(MAX_REDIRECTS + 1):
        parts = urllib.parse.urlsplit(address)
        if parts.scheme != "https" or not parts.hostname or "@" in parts.netloc or parts.port not in (None, 443):
            raise OSError("not a plain https address")
        site = _PublicSite(parts.hostname, timeout=5)
        try:
            path = urllib.parse.quote(parts.path or "/", safe="/%:@!$&'()*+,;=~-._")
            query = f"?{urllib.parse.quote(parts.query, safe='/%:@!$&()*+,;=~-._?')}" if parts.query else ""
            site.request("GET", path + query, headers={"Accept": "image/*", "User-Agent": "Mozilla/5.0 (compatible; picture fetcher)"})
            answer = site.getresponse()
            if answer.status in (301, 302, 303, 307, 308):
                address = urllib.parse.urljoin(address, answer.getheader("Location", ""))
                continue
            if answer.status != 200:
                raise OSError(f"the site answered {answer.status}")
            data = bytearray()
            while piece := answer.read1(65536):
                data += piece
                if len(data) > MAX_PICTURE or time.monotonic() > until:
                    raise OSError("too large or too slow")
            return bytes(data)
        except (http.client.HTTPException, ValueError) as error:
            raise OSError(str(error)) from error
        finally:
            site.close()
    raise OSError("too many redirects")


def web_picture(user_id: int, address: str) -> Image:
    """Fetch a picture the person dragged from another website, when the browser gave only its address.

    Args:
        user_id: The person.
        address: The picture's address.

    Returns:
        The picture.

    Raises:
        ValueError: It could not be fetched; the text is for the person.
    """
    now = time.monotonic()
    with _downloads_lock:
        recent = [t for t in _downloads.get(user_id, []) if now - t < 60]
        if len(recent) >= DOWNLOADS_A_MINUTE:
            raise ValueError("That is a lot of pictures at once. Wait a minute and try again.")
        _downloads[user_id] = [*recent, now]
    try:
        return Image.from_bytes(_download(address))
    except (OSError, ValueError):
        raise ValueError("That website did not give me the picture. Copy the picture and paste it here instead.") from None


def recent_pictures(chat_id: str) -> list[Image]:
    """The newest pictures of a chat, sent again for a few messages so people can ask more about them.

    The agent's memory keeps text only.

    Args:
        chat_id: The chat, with the new message already saved.

    Returns:
        The pictures of the newest message that has any, when it is one of the last few.
    """
    with db.connect() as conn:
        latest = [r["id"] for r in conn.execute(
            "SELECT id FROM messages WHERE chat_id = ? AND role = 'user' ORDER BY id DESC LIMIT ?", (chat_id, PICTURES_STAY_FOR)
        )]
        for message_id in latest:
            rows = conn.execute("SELECT media_type, data FROM pictures WHERE message_id = ? ORDER BY rowid", (message_id,)).fetchall()
            if rows:
                return [Image(r["data"], r["media_type"]) for r in rows]
    return []
