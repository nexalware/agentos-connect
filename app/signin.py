"""Signing in with Google, GitHub or a code sent by email. A new person gets an account by themselves.

Every way proves that the email address is theirs, so the same address always opens the same
account. There are no passwords to steal or forget.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import re
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any

from app import db, security, settings

CODE_MINUTES = 10
CODE_TRIES = 5
FLOW_SECONDS = 600
RESEND = "https://api.resend.com/emails"
EMAIL_PAGE = """<div style="max-width:420px;margin:0 auto;padding:32px 20px;font-family:-apple-system,Segoe UI,Roboto,sans-serif;\
color:#161614"><p style="margin:0 0 24px;font-family:Georgia,serif;font-size:19px"><b>AgentOS</b> <i style="color:#1f4d3a">Connect</i></p>\
<p style="margin:0 0 14px;font-size:15px">Your code to {doing}:</p>\
<p style="margin:0 0 18px;padding:16px;border-radius:10px;background:#f1efea;font-family:Menlo,Consolas,monospace;font-size:28px;\
letter-spacing:6px;text-align:center">{code}</p><p style="margin:0;font-size:13px;line-height:1.5;color:#77756e">{note}</p></div>"""
_log = logging.getLogger("uvicorn.error")


@dataclass(frozen=True, slots=True)
class Provider:
    """A company people can sign in with.

    Fields:
        name: The name shown, e.g. ``Google``.
        ask: Where the person agrees.
        token: Where the app trades the answer for a key.
        person: Where the app asks who it is.
        permissions: What it asks for: only who they are.
        id_name: The variable in .env with the app's id.
        secret_name: The variable in .env with the app's secret.
    """

    name: str
    ask: str
    token: str
    person: str
    permissions: str
    id_name: str
    secret_name: str


PROVIDERS = {
    "google": Provider(
        "Google", "https://accounts.google.com/o/oauth2/v2/auth", "https://oauth2.googleapis.com/token",
        "https://openidconnect.googleapis.com/v1/userinfo", "openid email profile",
        "GOOGLE_SIGN_IN_ID", "GOOGLE_SIGN_IN_SECRET",
    ),
    "github": Provider(
        "GitHub", "https://github.com/login/oauth/authorize", "https://github.com/login/oauth/access_token",
        "https://api.github.com/user", "read:user user:email",
        "GITHUB_SIGN_IN_ID", "GITHUB_SIGN_IN_SECRET",
    ),
}  # fmt: skip


class SignInError(Exception):
    """Signing in did not work; the text is for the person."""


def _hash(*parts: str) -> str:
    """Hash values, so a copy of the database cannot be used to sign in.

    Args:
        parts: The values.

    Returns:
        A hash in hex.
    """
    return hashlib.sha256("\n".join(parts).encode()).hexdigest()


def is_ready(key: str) -> bool:
    """Whether the keys of a provider are in .env.

    Args:
        key: ``google`` or ``github``.

    Returns:
        True when both are.
    """
    p = PROVIDERS[key]
    return bool(settings.get(p.id_name) and settings.get(p.secret_name))


def begin(key: str, return_address: str) -> tuple[str, str]:
    """Start signing in with a provider.

    Args:
        key: ``google`` or ``github``.
        return_address: Where the provider sends the person back.

    Returns:
        The provider's page to open, and the secret to keep in this browser until they are back.

    Raises:
        SignInError: The provider's keys are missing.
    """
    p = PROVIDERS[key]
    if not is_ready(key):
        _log.warning("%s sign-in is off: add %s and %s to .env", p.name, p.id_name, p.secret_name)
        raise SignInError(f"{p.name} sign-in is not ready here yet. Use your email instead.")
    browser = secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(48)
    with db.connect() as conn:
        conn.execute("DELETE FROM sign_ins WHERE expires < ?", (time.time(),))
        conn.execute(
            "INSERT INTO sign_ins (id, kind, secret, expires) VALUES (?, ?, ?, ?)",
            (_hash(browser), key, verifier, time.time() + FLOW_SECONDS),
        )
    asked = {
        "client_id": settings.get(p.id_name),
        "redirect_uri": return_address,
        "response_type": "code",
        "scope": p.permissions,
        "state": _hash("state", browser),
        "code_challenge": base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode(),
        "code_challenge_method": "S256",
    }
    if key == "google":
        asked["prompt"] = "select_account"
    return f"{p.ask}?{urllib.parse.urlencode(asked)}", browser


def finish(key: str, return_address: str, browser: str, state: str, code: str) -> int:
    """Finish signing in when the person comes back from a provider.

    Args:
        key: ``google`` or ``github``.
        return_address: The same address as in begin.
        browser: The secret this browser kept.
        state: What the provider sent back; must belong to this browser.
        code: What the provider gives in exchange for a key.

    Returns:
        The person's id; a new account when they had none.

    Raises:
        SignInError: It did not work, with what to do.
    """
    p = PROVIDERS[key]
    with db.connect() as conn:
        row = conn.execute(
            "DELETE FROM sign_ins WHERE id = ? AND kind = ? AND expires > ? RETURNING secret", (_hash(browser), key, time.time())
        ).fetchone()
    if row is None or not hmac.compare_digest(state, _hash("state", browser)):
        raise SignInError("That took too long, or started in another browser. Please try again.")
    try:
        answer = _ask(p.token, data={
            "client_id": settings.get(p.id_name),
            "client_secret": settings.get(p.secret_name),
            "code": code,
            "code_verifier": row["secret"],
            "grant_type": "authorization_code",
            "redirect_uri": return_address,
        })
        token = answer.get("access_token")
        if not token:
            raise ValueError(f"no token: {answer.get('error', 'unknown')}")
        who = _ask(p.person, token=token)
        if key == "google":
            subject, name, handle = str(who["sub"]), str(who.get("name") or ""), ""
            email = str(who.get("email") or "") if who.get("email_verified") is True else ""
        else:
            subject, name, handle = str(who["id"]), str(who.get("name") or ""), str(who.get("login") or "")
            mails = _ask(f"{p.person}/emails", token=token)
            email = next((m["email"] for m in mails if m.get("primary") and m.get("verified")), "")
    except (OSError, ValueError, KeyError, TypeError) as error:
        _log.warning("%s sign-in failed: %s", p.name, error)
        raise SignInError(f"{p.name} sign-in did not work. Please try again, or use your email.") from error
    if not email:
        raise SignInError(f"Your {p.name} account has no confirmed email address. Use your email instead.")
    return _person(email, name, handle, (key, subject))


def _ask(address: str, *, data: dict[str, str] | None = None, body: dict[str, Any] | None = None, token: str = "") -> Any:
    """Ask another service something.

    Args:
        address: The service's address.
        data: A form to send.
        body: JSON to send instead.
        token: The key to show.

    Returns:
        Its answer.

    Raises:
        OSError: It cannot be reached or said no.
        ValueError: It did not answer with JSON.
    """
    content = json.dumps(body).encode() if body else urllib.parse.urlencode(data).encode() if data else None
    request = urllib.request.Request(address, data=content)
    if body:
        request.add_header("Content-Type", "application/json")
    request.add_header("Accept", "application/json")
    request.add_header("User-Agent", "agentos-connect")
    if token:
        request.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(request, timeout=15) as answer:
        return json.loads(answer.read(1_000_000))


def _person(email: str, name: str, handle: str, identity: tuple[str, str] | None) -> int:
    """Find the account of a confirmed email address, or make one.

    Args:
        email: The confirmed address.
        name: Their name, when the provider gives it.
        handle: Their username there, when there is one.
        identity: The provider and their number there, which stays the same if their address changes.

    Returns:
        The person's id.
    """
    email = email.strip().lower()
    with db.connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = None
        if identity:
            row = conn.execute("SELECT user_id AS id, 1 AS confirmed FROM identities WHERE provider = ? AND subject = ?", identity).fetchone()
        row = row or conn.execute("SELECT id, confirmed FROM users WHERE email = ?", (email,)).fetchone()
        if row is None:
            user_id = conn.execute(
                "INSERT INTO users (email, username, password_hash, name, confirmed, created) VALUES (?, ?, '', ?, 1, ?)",
                (email, _username(conn, handle or email.partition("@")[0]), " ".join(name.split())[:60], time.time()),
            ).lastrowid
        else:
            user_id = row["id"]
            if not row["confirmed"]:
                conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
                conn.execute("UPDATE users SET confirmed = 1, password_hash = '' WHERE id = ?", (user_id,))
        if identity:
            conn.execute("INSERT OR IGNORE INTO identities (provider, subject, user_id) VALUES (?, ?, ?)", (*identity, user_id))
    return int(user_id or 0)


def _username(conn: Any, wanted: str) -> str:
    """Pick a free username close to what a person uses elsewhere.

    Args:
        conn: The open database.
        wanted: E.g. the part of their address before ``@``.

    Returns:
        A username nobody has.
    """
    base = re.sub(r"[^a-z0-9_.-]", "", wanted.lower())[:24] or "person"
    base = base if len(base) >= 3 else f"{base}-user"
    name = base
    while conn.execute("SELECT 1 FROM users WHERE username = ?", (name,)).fetchone():
        name = f"{base}-{secrets.randbelow(100_000)}"
    return name


def send_code(email: str, reason: str, here: bool) -> tuple[str, bool]:
    """Send a 6-digit code to an email address.

    Args:
        email: The address.
        reason: ``sign_in`` or ``delete``; a code for one does not work for the other.
        here: The app and the person are on the same computer.

    Returns:
        The secret to keep in this browser until they type the code, and whether the code was
        written to the terminal, because no email service is set up yet.

    Raises:
        SignInError: The address is not valid, or the email could not be sent.
    """
    email = email.strip().lower()
    if not security.EMAIL.match(email) or len(email) > 254:
        raise SignInError("Enter a valid email address.")
    can_send = bool(settings.get("RESEND_API_KEY") and settings.get("EMAIL_FROM"))
    if not can_send and not here:
        _log.warning("email sign-in is off: add RESEND_API_KEY and EMAIL_FROM to .env")
        raise SignInError("Signing in with email is not ready here yet.")
    code = f"{secrets.randbelow(1_000_000):06d}"
    browser = secrets.token_urlsafe(32)
    if can_send:
        _send(email, code, reason)
    else:
        _log.warning("\n\n  Code for %s: %s\n  (Shown here until RESEND_API_KEY and EMAIL_FROM are both in .env.)\n", email, code)
    with db.connect() as conn:
        conn.execute("DELETE FROM sign_ins WHERE expires < ?", (time.time(),))
        conn.execute(
            "INSERT INTO sign_ins (id, kind, email, secret, expires) VALUES (?, ?, ?, ?, ?)",
            (_hash(browser), reason, email, _hash(browser, code), time.time() + CODE_MINUTES * 60),
        )
    return browser, not can_send


def _send(email: str, code: str, reason: str) -> None:
    """Send the email with the code.

    Args:
        email: Who gets it.
        code: The code.
        reason: ``sign_in`` or ``delete``.

    Raises:
        SignInError: It could not be sent.
    """
    doing = "delete your AgentOS Connect account" if reason == "delete" else "sign in to AgentOS Connect"
    note = f"It works for {CODE_MINUTES} minutes. Do not share it with anyone. If you did not ask for it, you can ignore this email."
    message = {
        "from": settings.get("EMAIL_FROM"),
        "to": [email],
        "subject": f"{code} is your AgentOS Connect code",
        "text": f"Your code to {doing} is:\n\n{code}\n\n{note}\n",
        "html": EMAIL_PAGE.format(doing=doing, code=code, note=note),
    }
    try:
        _ask(RESEND, body=message, token=settings.get("RESEND_API_KEY"))
    except urllib.error.HTTPError as error:
        _log.warning("Resend did not send the email (%s): %s", error.code, error.read(500).decode(errors="replace"))
        raise SignInError("The email could not be sent right now. Please try again in a moment.") from error
    except (OSError, ValueError) as error:
        _log.warning("Resend could not be reached: %s", error)
        raise SignInError("The email could not be sent right now. Please try again in a moment.") from error


def check_code(browser: str, code: str, reason: str) -> str:
    """Check a typed code. It works once, for a few tries, in the browser that asked for it.

    Args:
        browser: The secret this browser kept.
        code: What the person typed.
        reason: ``sign_in`` or ``delete``.

    Returns:
        The email address it proves.

    Raises:
        SignInError: It is wrong or too old.
    """
    with db.connect() as conn:
        row = conn.execute(
            "UPDATE sign_ins SET tries = tries + 1 WHERE id = ? AND kind = ? AND expires > ? AND tries < ? RETURNING email, secret",
            (_hash(browser), reason, time.time(), CODE_TRIES),
        ).fetchone()
    if row is None:
        raise SignInError("That code is too old. Ask for a new one.")
    if not hmac.compare_digest(row["secret"], _hash(browser, re.sub(r"\D", "", code))):
        raise SignInError("That code is not right. Check it and try again.")
    with db.connect() as conn:
        if not conn.execute("DELETE FROM sign_ins WHERE id = ?", (_hash(browser),)).rowcount:
            raise SignInError("That code is too old. Ask for a new one.")
    return str(row["email"])


def with_email(browser: str, code: str) -> int:
    """Sign in with a code from an email.

    Args:
        browser: The secret this browser kept.
        code: What the person typed.

    Returns:
        The person's id; a new account when they had none.

    Raises:
        SignInError: The code is wrong or too old.
    """
    return _person(check_code(browser, code, "sign_in"), "", "", None)
