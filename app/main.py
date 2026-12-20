"""AgentOS Connect: a web app where each person connects their own MCP services and asks an
agent to do tasks in them, approving every action first.

Run it with ``.venv/bin/uvicorn app.main:app --port 8000`` from the project folder.
"""

from __future__ import annotations

import asyncio
import html
import json
import logging
import os
import secrets
import time
import urllib.parse
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Literal

from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from nexalware_agentos import Agent, NexalwareError, finish_sign_in
from pydantic import BaseModel, Field, ValidationError

from app import connections, db, extras, files, history, profile, runs, security, settings, signin, voice

STATIC = Path(__file__).resolve().parent.parent / "static"
COOKIE = "connect_session"
SIGNING_IN = "connect_signing_in"
ALWAYS_HTTPS = os.environ.get("CONNECT_HTTPS") == "1"
CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
    "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
)


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    """Set up the database when the app starts.

    Args:
        _: The app.

    Yields:
        While the app runs.
    """
    db.setup()
    yield


app = FastAPI(title="AgentOS Connect", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
app.mount("/static", StaticFiles(directory=STATIC), name="static")


@app.middleware("http")
async def guard(request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
    """Block cross-site requests that change things, and add security headers to every answer.

    A change must carry the ``X-Connect`` header, which other sites cannot send without the
    browser asking this app first, and when the browser names the page it came from, that
    page must be this app.

    Args:
        request: The request.
        call_next: The rest of the app.

    Returns:
        The answer, with security headers.
    """
    if request.method in ("POST", "PUT", "PATCH", "DELETE"):
        origin = request.headers.get("origin")
        same_site = origin is None or urllib.parse.urlsplit(origin).netloc == request.headers.get("host")
        if request.headers.get("x-connect") != "1" or not same_site:
            return JSONResponse({"detail": "This request did not come from AgentOS Connect"}, status_code=403)
    response = await call_next(request)
    response.headers["Content-Security-Policy"] = CSP
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Cross-Origin-Opener-Policy"] = "same-origin"
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    elif request.url.path == "/" or request.url.path.startswith("/static/"):
        response.headers["Cache-Control"] = "no-cache"
    return response


def current_user(request: Request) -> tuple[int, str]:
    """The logged-in user, for routes that need one.

    Args:
        request: The request with the session cookie.

    Returns:
        The user's id and username.

    Raises:
        HTTPException: Nobody is logged in (401).
    """
    found = security.session_user(request.cookies.get(COOKIE))
    if found is None:
        raise HTTPException(401, "Please log in")
    return found


User = tuple[int, str]


class Email(BaseModel):
    """Where to send a code.

    Fields:
        email: The person's email address.
    """

    email: str = Field(max_length=254)


class Code(BaseModel):
    """A code from an email.

    Fields:
        code: The 6 digits.
    """

    code: str = Field(max_length=20)


class Profile(BaseModel):
    """What the assistant should call the person and know about them.

    Fields:
        name: Their name.
        about: What to keep in mind in every chat.
    """

    name: str = Field(default="", max_length=profile.MAX_NAME)
    about: str = Field(default="", max_length=profile.MAX_ABOUT)


class NewServer(BaseModel):
    """An MCP server a person adds themselves.

    Fields:
        name: What they call it.
        url: Its https address.
    """

    name: str = Field(max_length=40)
    url: str = Field(max_length=500)


MAX_QUOTE = 2000
MAX_TITLE = 80
MAX_BATCH = 8 * 1024 * 1024
_log = logging.getLogger("connect")


class WebPicture(BaseModel):
    """A picture on another website.

    Fields:
        address: Its https address.
    """

    address: str = Field(min_length=9, max_length=4000)


class Message(BaseModel):
    """A message to the agent.

    Fields:
        message: What the person asked.
        spoken: They said it, so the answer is read aloud to them.
        model: The model they chose; empty for the app's own.
        pictures: Ids of pictures they added, from POST /api/pictures.
        time_zone: Their browser's time zone.
        quote: The part of the chat they selected and reply to.
        uploads: Ids of files and folders they added, from POST /api/uploads.
    """

    message: str = Field(min_length=1, max_length=runs.MAX_MESSAGE)
    spoken: bool = False
    model: str = Field(default="", max_length=120)
    pictures: list[str] = Field(default=[], max_length=extras.MAX_PICTURES)
    time_zone: str = Field(default="", max_length=64)
    quote: str = Field(default="", max_length=MAX_QUOTE)
    uploads: list[str] = Field(default=[], max_length=files.MAX_UPLOADS)


class NewUpload(BaseModel):
    """A folder, or a few files, about to be added.

    Fields:
        name: The folder's name; empty for single files.
    """

    name: str = Field(default="", max_length=200)


class AddedFile(BaseModel):
    """One file with plain text.

    Fields:
        path: Its place and name.
        text: What is in it.
    """

    path: str = Field(max_length=1000)
    text: str


class AddedFiles(BaseModel):
    """Some of an upload's files.

    Fields:
        files: The files.
    """

    files: list[AddedFile] = Field(max_length=500)


class Title(BaseModel):
    """A new name for a chat.

    Fields:
        title: The name.
    """

    title: str = Field(min_length=1, max_length=MAX_TITLE)


class Say(BaseModel):
    """Words for the assistant's voice.

    Fields:
        text: What to say.
        language: The language the person spoke.
        conversation: The voice conversation's id, which keeps one voice.
    """

    text: str = Field(min_length=1, max_length=voice.MAX_SPOKEN)
    language: str = Field(default="", max_length=40)
    conversation: str = Field(pattern=r"^[a-z0-9-]{8,40}$")


class Answer(BaseModel):
    """A person's answer to an approval.

    Fields:
        approved: Yes or no.
        for_chat: Also allow this tool for the rest of the chat.
    """

    approved: bool
    for_chat: bool = False


def _log_in(request: Request, response: Response, user_id: int) -> None:
    """Start a session and set its cookie: not readable by scripts, and https-only on https.

    Args:
        request: The request, to tell whether the app is on https.
        response: Where the cookie goes.
        user_id: Who logged in.
    """
    response.set_cookie(
        COOKIE,
        security.new_session(user_id),
        max_age=security.SESSION_DAYS * 86400,
        httponly=True,
        samesite="lax",
        secure=ALWAYS_HTTPS or request.url.scheme == "https",
        path="/",
    )


@app.get("/", include_in_schema=False)
def home() -> FileResponse:
    """The app's single page.

    Returns:
        index.html.
    """
    return FileResponse(STATIC / "index.html")


def _on_this_computer(request: Request) -> bool:
    """Whether the person uses the app on the computer it runs on.

    Args:
        request: The request.

    Returns:
        False on a server, also behind a proxy on the same machine.
    """
    local = {"127.0.0.1", "::1", "localhost"}
    through_proxy = any(h in request.headers for h in ("x-forwarded-for", "forwarded", "x-real-ip"))
    client = request.client.host if request.client else ""
    return not ALWAYS_HTTPS and not through_proxy and client in local and request.url.hostname in local


def _keep(request: Request, response: Response, browser: str) -> None:
    """Keep a secret in this browser while the person signs in.

    Args:
        request: The request, to tell whether the app is on https.
        response: Where the cookie goes.
        browser: The secret.
    """
    response.set_cookie(
        SIGNING_IN, browser, max_age=signin.FLOW_SECONDS, httponly=True, samesite="lax",
        secure=ALWAYS_HTTPS or request.url.scheme == "https", path="/",
    )  # fmt: skip


def _return_address(request: Request, provider: str) -> str:
    """Where a provider sends the person back; it must be the address registered there.

    Args:
        request: The request.
        provider: ``google`` or ``github``.

    Returns:
        E.g. ``http://127.0.0.1:8000/sign-in/google/done``.
    """
    base = settings.get("CONNECT_ADDRESS") or str(request.base_url)
    return f"{base.rstrip('/')}/sign-in/{provider}/done"


def _back(reason: str = "") -> RedirectResponse:
    """Go back to the app's page.

    Args:
        reason: Why signing in did not work, for the person.

    Returns:
        The redirect.
    """
    return RedirectResponse(f"/?{urllib.parse.urlencode({'sign_in': reason})}" if reason else "/", status_code=303)


@app.get("/sign-in/{provider}", include_in_schema=False)
def sign_in_with(provider: Literal["google", "github"], request: Request) -> Response:
    """Send the person to Google or GitHub to sign in.

    Args:
        provider: Which one.
        request: The request.

    Returns:
        A redirect there, or back with why it is not possible.
    """
    if request.url.hostname == "localhost" and not settings.get("CONNECT_ADDRESS"):
        return RedirectResponse(str(request.url.replace(hostname="127.0.0.1")), status_code=303)
    try:
        address, browser = signin.begin(provider, _return_address(request, provider))
    except signin.SignInError as error:
        return _back(str(error))
    response = RedirectResponse(address, status_code=303)
    _keep(request, response, browser)
    return response


@app.get("/sign-in/{provider}/done", include_in_schema=False)
def signed_in_with(
    provider: Literal["google", "github"], request: Request, state: str = "", code: str = "", error: str = ""
) -> Response:
    """Where Google or GitHub sends the person back.

    Args:
        provider: Which one.
        request: The request, with the secret this browser kept.
        state: Proves the sign-in started here.
        code: What the provider gives in exchange for who they are.
        error: Why the provider said no.

    Returns:
        A redirect to the app, logged in, or with why it did not work.
    """
    if error or not code:
        response: Response = _back("You did not finish signing in. Try again, or use your email.")
    else:
        try:
            address = _return_address(request, provider)
            user_id = signin.finish(provider, address, request.cookies.get(SIGNING_IN, ""), state, code)
            response = _back()
            _log_in(request, response, user_id)
        except signin.SignInError as failed:
            response = _back(str(failed))
    response.delete_cookie(SIGNING_IN, path="/")
    return response


def _send_code(email: str, reason: str, request: Request, response: Response) -> dict[str, bool]:
    """Send a code, with a limit for each address and each network.

    Args:
        email: Where to.
        reason: ``sign_in`` or ``delete``.
        request: The request.
        response: Where the cookie goes.

    Returns:
        ``in_terminal``: no email service is set up, so the code is in the app's terminal.

    Raises:
        HTTPException: The address is not valid or the email was not sent (400), or too many (429).
    """
    client = request.client.host if request.client else ""
    if not security.login_allowed(f"code:{email.strip().lower()}") or not security.login_allowed(f"codes:{client}", 30):
        raise HTTPException(429, "That is a lot of codes. Wait 15 minutes and try again.")
    try:
        browser, in_terminal = signin.send_code(email, reason, _on_this_computer(request))
    except signin.SignInError as error:
        raise HTTPException(400, str(error)) from None
    _keep(request, response, browser)
    return {"in_terminal": in_terminal}


@app.post("/api/sign-in/email")
def email_code(body: Email, request: Request, response: Response) -> dict[str, bool]:
    """Send a code to sign in with. The answer is the same whether or not there is an account.

    Args:
        body: The email address.
        request: The request.
        response: Where the cookie goes.

    Returns:
        ``in_terminal``.
    """
    return _send_code(body.email, "sign_in", request, response)


@app.post("/api/sign-in/code")
def use_code(body: Code, request: Request, response: Response) -> dict[str, bool]:
    """Sign in with the code; a new person gets an account.

    Args:
        body: The code.
        request: The request, with the secret this browser kept.
        response: Where the session cookie goes.

    Returns:
        ok.

    Raises:
        HTTPException: The code is wrong or too old (400).
    """
    try:
        user_id = signin.with_email(request.cookies.get(SIGNING_IN, ""), body.code)
    except signin.SignInError as error:
        raise HTTPException(400, str(error)) from None
    response.delete_cookie(SIGNING_IN, path="/")
    _log_in(request, response, user_id)
    return {"ok": True}


@app.post("/api/logout")
def logout(request: Request, response: Response) -> dict[str, bool]:
    """Log out and end the session.

    Args:
        request: The request with the session cookie.
        response: Where the cookie is removed.

    Returns:
        ok.
    """
    security.end_session(request.cookies.get(COOKIE))
    response.delete_cookie(COOKIE, path="/")
    return {"ok": True}


@app.get("/api/me")
def me(user: User = Depends(current_user)) -> dict[str, Any]:
    """Who is logged in.

    Args:
        user: The logged-in user.

    Returns:
        Their username, email, name, what they told about themselves and when they joined.
    """
    return profile.get(user[0])


@app.patch("/api/me")
def save_me(body: Profile, user: User = Depends(current_user)) -> dict[str, Any]:
    """Save the person's name and what the assistant should keep in mind.

    Args:
        body: The profile.
        user: The logged-in user.

    Returns:
        The same as GET /api/me.
    """
    profile.save(user[0], body.name, body.about)
    return profile.get(user[0])


@app.post("/api/me/log-out-others")
def log_out_others(request: Request, user: User = Depends(current_user)) -> dict[str, int]:
    """Log out everywhere but here.

    Args:
        request: The request, whose session stays.
        user: The logged-in user.

    Returns:
        ``ended``: how many other devices were logged in.
    """
    return {"ended": security.end_other_sessions(user[0], request.cookies.get(COOKIE))}


def _not_working(user_id: int) -> None:
    """Make sure the assistant is not working, before something it uses is deleted.

    Args:
        user_id: The person.

    Raises:
        HTTPException: It is (409).
    """
    if runs.busy(user_id):
        raise HTTPException(409, "The assistant is still working. Wait for it, or press Stop, then try again.")


@app.post("/api/me/delete-code")
def delete_code(request: Request, response: Response, user: User = Depends(current_user)) -> dict[str, bool]:
    """Send the person a code to confirm that they want to delete their account.

    Args:
        request: The request.
        response: Where the cookie goes.
        user: The logged-in user.

    Returns:
        ``in_terminal``.
    """
    return _send_code(profile.get(user[0])["email"], "delete", request, response)


@app.post("/api/me/delete")
def delete_me(body: Code, request: Request, response: Response, user: User = Depends(current_user)) -> dict[str, bool]:
    """Delete the account: chats, pictures, sign-ins to services and personal details.

    Args:
        body: The code from the email, to be sure.
        request: The request, with the secret this browser kept.
        response: Where the cookie is removed.
        user: The logged-in user.

    Returns:
        ok.

    Raises:
        HTTPException: Wrong code (400), the assistant is working (409), or something could not be
            removed (503).
    """
    _not_working(user[0])
    try:
        if signin.check_code(request.cookies.get(SIGNING_IN, ""), body.code, "delete") != profile.get(user[0])["email"]:
            raise signin.SignInError("That code is not right. Check it and try again.")
    except signin.SignInError as error:
        raise HTTPException(400, str(error)) from None
    try:
        profile.delete_account(user[0])
    except NexalwareError as error:
        _log.exception("an account could not be deleted")
        raise HTTPException(503, "Your account could not be fully deleted right now. Please try again.") from error
    response.delete_cookie(COOKIE, path="/")
    return {"ok": True}


@app.get("/api/services")
def services(user: User = Depends(current_user)) -> list[dict[str, object]]:
    """Every service, with whether this person is connected to it.

    Args:
        user: The logged-in user.

    Returns:
        The services.
    """
    return connections.statuses(user[0])


@app.post("/api/services/{key}/connect")
def connect(key: str, user: User = Depends(current_user)) -> dict[str, str]:
    """Connect a service, starting its sign-in when it needs one.

    Args:
        key: The service.
        user: The logged-in user.

    Returns:
        What to show: connected, a sign-in link, an error, or still waiting.

    Raises:
        HTTPException: No such service (404).
    """
    try:
        return connections.connect(user[0], key)
    except KeyError as error:
        raise HTTPException(404, "No such service") from error


@app.post("/api/services/{key}/disconnect")
def disconnect(key: str, user: User = Depends(current_user)) -> dict[str, int]:
    """Disconnect a service and remove this person's sign-in to it.

    Args:
        key: The service.
        user: The logged-in user.

    Returns:
        How many sign-ins were removed.

    Raises:
        HTTPException: No such service (404).
    """
    try:
        return {"removed": connections.disconnect(user[0], key)}
    except KeyError as error:
        raise HTTPException(404, "No such service") from error


@app.post("/api/custom")
def add_custom(body: NewServer, user: User = Depends(current_user)) -> dict[str, str]:
    """Add any MCP server on the internet by its address, then connect it.

    Args:
        body: Its name and address.
        user: The logged-in user.

    Returns:
        What to show, as for connect, with the new key.

    Raises:
        HTTPException: The address or name is not allowed (400).
    """
    try:
        url = security.check_mcp_address(body.url)
        key = connections.add_custom(user[0], body.name, url)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    return {"key": key, **connections.connect(user[0], key)}


@app.get("/api/chats")
def chats(user: User = Depends(current_user)) -> list[dict[str, object]]:
    """The person's chats, newest first.

    Args:
        user: The logged-in user.

    Returns:
        Each chat's id and title.
    """
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT id, title FROM chats WHERE user_id = ? ORDER BY created DESC LIMIT 100", (user[0],)
        ).fetchall()
    return [{"id": r["id"], "title": r["title"]} for r in rows]


@app.delete("/api/chats")
def delete_chats(user: User = Depends(current_user)) -> dict[str, bool]:
    """Delete all the person's chats and what the agent remembers of them.

    Args:
        user: The logged-in user.

    Returns:
        ok.

    Raises:
        HTTPException: The assistant is working (409), or its memory could not be cleared (503).
    """
    _not_working(user[0])
    try:
        profile.delete_chats(user[0])
    except NexalwareError as error:
        _log.exception("chats could not be deleted")
        raise HTTPException(503, "Some chats could not be deleted right now. Please try again.") from error
    return {"ok": True}


@app.post("/api/chats")
def new_chat(user: User = Depends(current_user)) -> dict[str, str]:
    """Start a new chat.

    Args:
        user: The logged-in user.

    Returns:
        Its id and title.
    """
    chat_id = secrets.token_hex(8)
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO chats (id, user_id, title, created) VALUES (?, ?, 'New chat', ?)",
            (chat_id, user[0], time.time()),
        )
    return {"id": chat_id, "title": "New chat"}


def _own_chat(chat_id: str, user_id: int) -> None:
    """Make sure a chat is the person's own.

    Args:
        chat_id: The chat.
        user_id: The person.

    Raises:
        HTTPException: It is not theirs, or does not exist (404).
    """
    with db.connect() as conn:
        if not conn.execute("SELECT 1 FROM chats WHERE id = ? AND user_id = ?", (chat_id, user_id)).fetchone():
            raise HTTPException(404, "No such chat")


@app.get("/api/chats/{chat_id}")
def chat_messages(chat_id: str, user: User = Depends(current_user)) -> list[dict[str, Any]]:
    """The messages of one chat.

    Args:
        chat_id: The chat.
        user: The logged-in user.

    Returns:
        Each message's id, role, text, the quote it replies to and picture ids, and the files added with it, oldest first.
    """
    _own_chat(chat_id, user[0])
    with db.connect() as conn:
        rows = conn.execute("SELECT id, role, text, quote FROM messages WHERE chat_id = ? ORDER BY id", (chat_id,)).fetchall()
        pictures: dict[int, list[str]] = {}
        for p in conn.execute(
            "SELECT p.id, p.message_id FROM pictures p JOIN messages m ON m.id = p.message_id WHERE m.chat_id = ? ORDER BY p.rowid",
            (chat_id,),
        ):
            pictures.setdefault(p["message_id"], []).append(p["id"])
    added = files.of_chat(chat_id)
    return [
        {"id": r["id"], "role": r["role"], "text": r["text"], "quote": r["quote"], "pictures": pictures.get(r["id"], []), "uploads": added.get(r["id"], [])}
        for r in rows
    ]


@app.patch("/api/chats/{chat_id}")
def rename_chat(chat_id: str, body: Title, user: User = Depends(current_user)) -> dict[str, str]:
    """Give a chat another name.

    Args:
        chat_id: The chat.
        body: The new name.
        user: The logged-in user.

    Returns:
        The name as saved.

    Raises:
        HTTPException: Not their chat (404), or the name is empty (400).
    """
    _own_chat(chat_id, user[0])
    title = " ".join(body.title.split())
    if not title:
        raise HTTPException(400, "Give the chat a name")
    with db.connect() as conn:
        conn.execute("UPDATE chats SET title = ? WHERE id = ?", (title, chat_id))
    return {"title": title}


@app.delete("/api/chats/{chat_id}")
def delete_chat(chat_id: str, user: User = Depends(current_user)) -> dict[str, bool]:
    """Delete a chat with its pictures and files here, and what the agent remembers of it.

    Args:
        chat_id: The chat.
        user: The logged-in user.

    Returns:
        ok.

    Raises:
        HTTPException: Not their chat (404), the agent is working (409), or its memory could not be cleared (503).
    """
    _own_chat(chat_id, user[0])
    _not_working(user[0])
    try:
        Agent(name="connect", memory=True).forget(f"{connections.account(user[0])}-{chat_id}")
    except NexalwareError as error:
        if error.code != "memory_off":
            _log.exception("a chat could not be forgotten")
            raise HTTPException(503, "The chat could not be deleted right now. Please try again.") from error
    with db.connect() as conn:
        conn.execute("DELETE FROM chats WHERE id = ?", (chat_id,))
    return {"ok": True}


@app.post("/api/chats/{chat_id}/messages")
def send(chat_id: str, body: Message, user: User = Depends(current_user)) -> dict[str, str]:
    """Send a message to the agent; follow the run with /api/runs/{id}/events.

    Args:
        chat_id: The chat.
        body: The message.
        user: The logged-in user.

    Returns:
        The run's id.

    Raises:
        HTTPException: Not their chat (404), a run is already working (409), or the model is not offered
            or cannot see the pictures (400).
    """
    _own_chat(chat_id, user[0])
    if runs.busy(user[0]):
        raise HTTPException(409, "The assistant is still working on your last message. Wait for it, or press Stop.")
    chosen = extras.choice(body.model or runs.MODEL or "")
    if body.model and chosen is None:
        raise HTTPException(400, "That model is not available any more. Choose another one below the message.")
    if body.pictures and chosen is not None and not chosen.sees:
        raise HTTPException(400, f"{chosen.name} can't see pictures. Choose another model or remove the picture.")
    text = body.message.strip()
    with db.connect() as conn:
        conn.execute(
            "UPDATE chats SET title = ? WHERE id = ? AND title = 'New chat'",
            (text[:60], chat_id),
        )
    zone = extras.time_zone(body.time_zone)
    return {"run_id": runs.start(user[0], chat_id, text, body.spoken, body.model, body.pictures, zone, body.quote.strip(), body.uploads).id}


@app.get("/api/models")
def model_choices(user: User = Depends(current_user)) -> dict[str, Any]:
    """The models the person may choose.

    Args:
        user: The logged-in user.

    Returns:
        ``models``, and ``own``: the name of the app's own choice, or empty when AgentOS chooses.
    """
    return {
        "models": [{"model": c.model, "name": c.name, "group": c.group, "sees": c.sees} for c in extras.choices()],
        "own": extras.shown_name(runs.MODEL) if runs.MODEL else "",
    }


@app.get("/api/history")
def past_actions(before: float | None = None, user: User = Depends(current_user)) -> dict[str, Any]:
    """What the agent did for the person, newest first.

    Args:
        before: Only actions older than this moment, in seconds.
        user: The logged-in user.

    Returns:
        ``actions``, and ``more``: where the next page starts, or None.
    """
    return history.page(user[0], before)


@app.post("/api/pictures")
async def add_picture(request: Request, user: User = Depends(current_user)) -> dict[str, str]:
    """Keep a picture for the next message.

    Args:
        request: The picture as the body.
        user: The logged-in user.

    Returns:
        Its id.

    Raises:
        HTTPException: Not a picture, too large or too many (400).
    """
    data = bytearray()
    async for piece in request.stream():
        data += piece
        if len(data) > extras.MAX_PICTURE:
            break
    try:
        return {"id": await asyncio.to_thread(extras.keep_picture, user[0], bytes(data))}
    except ValueError as error:
        raise HTTPException(400, str(error)) from None


async def _body(request: Request, most: int) -> bytes:
    """Read a request's body, but never more than is allowed.

    Args:
        request: The request.
        most: The most bytes.

    Returns:
        The body.

    Raises:
        HTTPException: It is larger (413).
    """
    data = bytearray()
    async for piece in request.stream():
        data += piece
        if len(data) > most:
            raise HTTPException(413, "That is too large to add.")
    return bytes(data)


@app.post("/api/uploads")
def new_upload(body: NewUpload, user: User = Depends(current_user)) -> dict[str, str]:
    """Start adding a folder or a few files to the next message.

    Args:
        body: The folder's name.
        user: The logged-in user.

    Returns:
        Its id.
    """
    return {"id": files.begin(user[0], body.name)}


@app.post("/api/uploads/{upload_id}/files")
async def add_files(upload_id: str, request: Request, user: User = Depends(current_user)) -> dict[str, int]:
    """Add files with plain text to an upload.

    Args:
        upload_id: The upload.
        request: The files as JSON; see AddedFiles.
        user: The logged-in user.

    Returns:
        How many were added.

    Raises:
        HTTPException: Not their upload (404), too much (400 or 413), or not as expected (422).
    """
    data = await _body(request, MAX_BATCH)
    try:
        found = AddedFiles.model_validate_json(data).files
    except ValidationError:
        raise HTTPException(422, "Those files could not be read.") from None
    return await _added(lambda: files.add(user[0], upload_id, [(f.path, f.text) for f in found]))


@app.post("/api/uploads/{upload_id}/document")
async def add_document(upload_id: str, request: Request, path: str = Query(max_length=1000), user: User = Depends(current_user)) -> dict[str, int]:
    """Add the words of a PDF or Word document to an upload.

    Args:
        upload_id: The upload.
        request: The document as the body.
        path: Its place and name.
        user: The logged-in user.

    Returns:
        How many were added.

    Raises:
        HTTPException: Not their upload (404), too large (413), or it cannot be read (400).
    """
    data = await _body(request, files.MAX_DOCUMENT)
    return await _added(lambda: files.add_document(user[0], upload_id, path, data))


async def _added(work: Callable[[], int]) -> dict[str, int]:
    """Add files without holding up other people's requests.

    Args:
        work: Adds them.

    Returns:
        How many were added.

    Raises:
        HTTPException: Not their upload (404), or the files cannot be added (400).
    """
    try:
        return {"added": await asyncio.to_thread(work)}
    except KeyError:
        raise HTTPException(404, "Those files are not waiting any more. Please add them again.") from None
    except ValueError as error:
        raise HTTPException(400, str(error)) from None


@app.delete("/api/uploads/{upload_id}")
def drop_upload(upload_id: str, user: User = Depends(current_user)) -> dict[str, bool]:
    """Remove files that were not sent.

    Args:
        upload_id: The upload.
        user: The logged-in user.

    Returns:
        ok.
    """
    files.drop(user[0], upload_id)
    return {"ok": True}


@app.post("/api/pictures/from-web")
def web_picture(body: WebPicture, user: User = Depends(current_user)) -> Response:
    """Fetch a picture dragged from another website, so the page can make it smaller and add it.

    Args:
        body: Where the picture is.
        user: The logged-in user.

    Returns:
        The picture.

    Raises:
        HTTPException: It could not be fetched (400).
    """
    try:
        found = extras.web_picture(user[0], body.address)
    except ValueError as error:
        raise HTTPException(400, str(error)) from None
    return Response(found.data, media_type=found.media_type)


@app.get("/api/pictures/{picture_id}")
def show_picture(picture_id: str, user: User = Depends(current_user)) -> Response:
    """One of the person's own pictures.

    Args:
        picture_id: The picture.
        user: The logged-in user.

    Returns:
        The picture.

    Raises:
        HTTPException: Not theirs, or no such picture (404).
    """
    found = extras.picture(picture_id, user[0])
    if found is None:
        raise HTTPException(404, "No such picture")
    return Response(found.data, media_type=found.media_type)


def _next_events(run: runs.Run, seen: int, wait: float) -> tuple[list[dict[str, Any]], bool]:
    """Wait a little for events after the ones the page has.

    Args:
        run: The run.
        seen: How many events the page has.
        wait: Seconds to wait when there is nothing new.

    Returns:
        The new events, and whether the run has ended.
    """
    with run.changed:
        if len(run.events) <= seen and not run.finished:
            run.changed.wait(wait)
        return run.events[seen:], run.finished


@app.get("/api/runs/working")
def working_run(user: User = Depends(current_user)) -> dict[str, Any]:
    """The task the agent is working on, so a refreshed page can show it again.

    Args:
        user: The logged-in user.

    Returns:
        ``run_id``, its ``chat_id`` and ``title``, the ``message_id`` it answers and the messages
        ``waiting`` to be read; empty when nothing is working.
    """
    run = runs.working(user[0])
    if run is None:
        return {}
    with db.connect() as conn:
        chat = conn.execute("SELECT title FROM chats WHERE id = ?", (run.chat_id,)).fetchone()
    return {
        "run_id": run.id,
        "chat_id": run.chat_id,
        "title": chat["title"] if chat else "",
        "message_id": run.message_id,
        "waiting": [{"text": a.text, "quote": a.quote} for a in list(run.added)],
    }


@app.get("/api/runs/{run_id}/events")
async def events(run_id: str, request: Request, user: User = Depends(current_user)) -> StreamingResponse:
    """Follow a run as server-sent events, from where the page left off.

    Args:
        run_id: The run.
        request: The request, with Last-Event-ID when the browser reconnects.
        user: The logged-in user.

    Returns:
        The event stream.

    Raises:
        HTTPException: Not their run (404).
    """
    run = runs.get(run_id, user[0])
    if run is None:
        raise HTTPException(404, "No such run")
    last = request.headers.get("last-event-id", "0")
    seen = int(last) if last.isdigit() else 0

    async def stream() -> AsyncIterator[str]:
        """Send each event once, with keep-alives while the agent works.

        Yields:
            Server-sent event lines.
        """
        count = seen
        while not await request.is_disconnected():
            new, ended = await asyncio.to_thread(_next_events, run, count, 15)
            for event in new:
                count += 1
                yield f"id: {count}\ndata: {json.dumps(event)}\n\n"
            if not new:
                yield ": still working\n\n"
            if ended and count >= len(run.events):
                return

    return StreamingResponse(stream(), media_type="text/event-stream", headers={"X-Accel-Buffering": "no"})


@app.post("/api/runs/{run_id}/stop")
def stop(run_id: str, user: User = Depends(current_user)) -> dict[str, bool]:
    """Stop a run.

    Args:
        run_id: The run.
        user: The logged-in user.

    Returns:
        ok.

    Raises:
        HTTPException: Not their run (404).
    """
    run = runs.get(run_id, user[0])
    if run is None:
        raise HTTPException(404, "No such run")
    runs.stop(run)
    return {"ok": True}


@app.post("/api/runs/{run_id}/messages")
def add_message(run_id: str, body: Message, user: User = Depends(current_user)) -> dict[str, bool]:
    """Tell the agent something more while it works.

    Args:
        run_id: The run.
        body: The message.
        user: The logged-in user.

    Returns:
        ``added``; False when the run ended first, so the message needs a new one.

    Raises:
        HTTPException: Not their run (404), or too many messages are waiting (429).
    """
    run = runs.get(run_id, user[0])
    if run is None:
        raise HTTPException(404, "No such run")
    try:
        return {"added": runs.add(run, body.message.strip(), body.quote.strip(), body.spoken)}
    except runs.TooManyWaiting:
        raise HTTPException(429, "Several of your messages are still waiting to be read. Give it a moment, then send this one.") from None


@app.get("/api/voice")
def voice_ready(user: User = Depends(current_user)) -> dict[str, bool]:
    """Whether the assistant can listen and speak with the keys this app has.

    Args:
        user: The logged-in user.

    Returns:
        ``listen`` and ``speak``.
    """
    return voice.ready()


def _voice_failed(error: NexalwareError) -> HTTPException:
    """Turn a voice failure into an answer the page can wait for or show.

    Args:
        error: What the engine said.

    Returns:
        429 with how long to wait when every voice is busy, else 503.
    """
    if error.code == "upstream_rate_limited":
        wait = str(max(1, round(error.retry_after or 5)))
        return HTTPException(429, "The voice service is busy", headers={"Retry-After": wait})
    return HTTPException(503, "Voice is not working right now. You can still type.")


@app.post("/api/voice/listen")
async def listen(
    request: Request,
    early: bool = False,
    language: str = Query(default="", pattern="^([a-z]{2})?$"),
    user: User = Depends(current_user),
) -> dict[str, str]:
    """Turn what the person said into text. The recording is not kept.

    Args:
        request: A WAV file as the body.
        early: The person is still talking; these words are only shown until the final ones come.
        language: The language they said they speak, e.g. ``en``; empty to find out from the sound.
        user: The logged-in user.

    Returns:
        ``text`` and ``language``.

    Raises:
        HTTPException: Too long (413), too many (429), not audio (400) or no voice service (503).
    """
    if not voice.allowed("early" if early else "listen", user[0]):
        raise HTTPException(429, "That is a lot of talking. Wait a minute and try again.", headers={"Retry-After": "20"})
    recording = bytearray()
    async for piece in request.stream():
        recording += piece
        if len(recording) > voice.MAX_RECORDING:
            raise HTTPException(413, "That was too long. Say it in shorter parts.")
    if not recording.startswith(b"RIFF"):
        raise HTTPException(400, "That is not a recording")
    try:
        return await asyncio.to_thread(voice.listen, bytes(recording), connections.account(user[0]), language, early)
    except NexalwareError as error:
        raise _voice_failed(error) from error


@app.post("/api/voice/speak")
def speak(body: Say, user: User = Depends(current_user)) -> Response:
    """Say a sentence or two.

    Args:
        body: The words, the language and the conversation.
        user: The logged-in user.

    Returns:
        The audio.

    Raises:
        HTTPException: Too many (429) or no voice service (503).
    """
    if not voice.allowed("speak", user[0]):
        raise HTTPException(429, "The voice needs a short rest", headers={"Retry-After": "10"})
    try:
        sound, kind = voice.speak(body.text, body.language, connections.account(user[0]), body.conversation)
    except NexalwareError as error:
        raise _voice_failed(error) from error
    return Response(sound, media_type=kind)


@app.post("/api/approvals/{approval_id}")
def answer(approval_id: str, body: Answer, user: User = Depends(current_user)) -> dict[str, bool]:
    """Answer an approval: run the action or not.

    Args:
        approval_id: The approval.
        body: Yes or no, and whether for the rest of the chat.
        user: The logged-in user; only the run's user can answer.

    Returns:
        ok.

    Raises:
        HTTPException: No such approval for this person, or it was answered already (404).
    """
    if not runs.decide(approval_id, user[0], body.approved, body.for_chat):
        raise HTTPException(404, "This question was already answered or has expired")
    return {"ok": True}


@app.get("/nexalware/signed-in", include_in_schema=False)
def signed_in(request: Request) -> HTMLResponse:
    """Where people come back after signing in, when the app runs on a server.

    Used when ``sign_in_return_address`` in nexalware.toml is this page's https address. On
    one computer the engine shows its own page instead.

    Args:
        request: The return from the service, with ``state`` and ``code``.

    Returns:
        A page telling the person they can go back.
    """
    try:
        server = finish_sign_in(str(request.url))
        title, text = "Connected", f"You are connected to {server}. You can close this tab and go back."
        status = 200
    except NexalwareError as error:
        title, text, status = "Not connected", str(error), 400
    page = (
        "<!doctype html><meta charset=utf-8><title>AgentOS Connect</title>"
        "<link rel=icon type=image/png href=/static/icon.png>"
        "<link rel=stylesheet href=/static/style.css>"
        f"<main class=done-page><h1>{html.escape(title)}</h1><p>{html.escape(text)}</p></main>"
    )
    return HTMLResponse(page, status_code=status)
