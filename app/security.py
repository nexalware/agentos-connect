"""Safety checks: sessions, limits on signing in, and MCP address checks."""

from __future__ import annotations

import hashlib
import ipaddress
import re
import secrets
import socket
import threading
import time
import urllib.parse

from app import db

SESSION_DAYS = 14
EMAIL = re.compile(r"^[^@\s]{1,64}@[^@\s.]+(\.[^@\s.]+)+$")
_attempts: dict[str, list[float]] = {}
_attempts_lock = threading.Lock()
LOGIN_TRIES = 8
LOGIN_WINDOW = 15 * 60


def _token_hash(token: str) -> str:
    """Hash a session token, so a copy of the database cannot be used to log in.

    Args:
        token: The token from the cookie.

    Returns:
        Its SHA-256 in hex.
    """
    return hashlib.sha256(token.encode()).hexdigest()


def new_session(user_id: int) -> str:
    """Start a session for a user.

    Args:
        user_id: The user's id.

    Returns:
        The token for the session cookie.
    """
    token = secrets.token_urlsafe(32)
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO sessions (token_hash, user_id, expires) VALUES (?, ?, ?)",
            (_token_hash(token), user_id, time.time() + SESSION_DAYS * 86400),
        )
    return token


def session_user(token: str | None) -> tuple[int, str] | None:
    """Find who a session cookie belongs to.

    Args:
        token: The cookie's value, if any.

    Returns:
        The user's id and username, or None when the session is missing or over.
    """
    if not token:
        return None
    with db.connect() as conn:
        row = conn.execute(
            "SELECT users.id, users.username FROM sessions JOIN users ON users.id = sessions.user_id"
            " WHERE token_hash = ? AND expires > ?",
            (_token_hash(token), time.time()),
        ).fetchone()
    return (row["id"], row["username"]) if row else None


def end_session(token: str | None) -> None:
    """End a session at logout.

    Args:
        token: The cookie's value, if any.
    """
    if token:
        with db.connect() as conn:
            conn.execute("DELETE FROM sessions WHERE token_hash = ?", (_token_hash(token),))


def end_other_sessions(user_id: int, token: str | None) -> int:
    """Log a person out everywhere but here.

    Args:
        user_id: The person.
        token: The session that stays.

    Returns:
        How many sessions ended.
    """
    with db.connect() as conn:
        return conn.execute(
            "DELETE FROM sessions WHERE user_id = ? AND token_hash != ? AND expires > ?",
            (user_id, _token_hash(token or ""), time.time()),
        ).rowcount


def login_allowed(key: str, most: int = LOGIN_TRIES) -> bool:
    """Limit tries to sign in, so codes cannot be guessed and nobody's inbox is flooded.

    Args:
        key: Who is trying, e.g. the email address.
        most: How many tries they get.

    Returns:
        False when there were too many attempts in the last 15 minutes.
    """
    now = time.time()
    with _attempts_lock:
        recent = [t for t in _attempts.get(key, []) if now - t < LOGIN_WINDOW]
        recent.append(now)
        _attempts[key] = recent
        return len(recent) <= most


def check_mcp_address(address: str) -> str:
    """Check an MCP address someone added, so the server cannot be pointed at private machines.

    Only https is allowed, and every address the host name resolves to must be on the public
    internet: not this computer, the local network or a cloud metadata service.

    Args:
        address: The address as typed.

    Returns:
        The address, trimmed.

    Raises:
        ValueError: The address is not allowed, with why in plain words.
    """
    address = address.strip()
    parts = urllib.parse.urlsplit(address)
    if parts.scheme != "https" or not parts.hostname:
        raise ValueError("The address must start with https://")
    if parts.username or parts.password or parts.fragment:
        raise ValueError("The address cannot contain a username, password or #part")
    try:
        found = socket.getaddrinfo(parts.hostname, parts.port or 443, proto=socket.IPPROTO_TCP)
    except socket.gaierror as error:
        raise ValueError(f"{parts.hostname} could not be found") from error
    for *_, sockaddr in found:
        if not ipaddress.ip_address(sockaddr[0]).is_global:
            raise ValueError(f"{parts.hostname} is not on the public internet")
    return address
