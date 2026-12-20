"""Connecting people to MCP services: each person signs in with their own account.

Every server is made with ``each_user_has_own_account=True`` and used through ``for_user``, so
AgentOS never lends one person's sign-in to anyone else, and keeps each sign-in encrypted.
"""

from __future__ import annotations

import re
import threading
from dataclasses import dataclass, field

from nexalware_agentos import MCP, NexalwareError, SignInRequest, sign_ins

from app import db
from app.catalog import BY_KEY, SERVICES

LINK_WAIT_SECONDS = 25
MAX_CUSTOM = 20


def account(user_id: int) -> str:
    """The user's name inside AgentOS, used for their sign-ins, runs and usage records.

    Args:
        user_id: The user's id in this app.

    Returns:
        A stable id such as ``u12``.
    """
    return f"u{user_id}"


def _same_address(a: str, b: str) -> bool:
    """Compare two MCP addresses, ignoring case and a final slash.

    Args:
        a: One address.
        b: The other.

    Returns:
        True when they are the same server.
    """
    return a.strip().rstrip("/").lower() == b.strip().rstrip("/").lower()


@dataclass(slots=True)
class Entry:
    """A service one user can connect: from the catalog or added by them.

    Fields:
        key: The MCP server's name in AgentOS.
        name: The name shown to the person.
        url: The MCP address.
        sign_in: Whether it needs the person to sign in; None when not known yet.
        category: Where it is listed.
        about: What it is for.
        custom: Added by the person.
        app_id: The variable in .env with the id of the app registered with the service, for
            services that do not let apps register themselves.
        app_secret: The variable in .env with that app's secret.
        permissions: What signing in asks the person to allow.
    """

    key: str
    name: str
    url: str
    sign_in: bool | None
    category: str
    about: str
    custom: bool = False
    app_id: str = ""
    app_secret: str = ""
    permissions: tuple[str, ...] = ()

    def server(self, user_id: int) -> MCP:
        """The MCP server, for this one user.

        Args:
            user_id: Whose account to use.

        Returns:
            The server as that user, with every tool asking before it runs.
        """
        settings: dict[str, object] = {}
        if self.app_id:
            settings = {"sign_in_app_id": self.app_id, "sign_in_app_secret": self.app_secret}
        if self.permissions:
            settings["sign_in_permissions"] = list(self.permissions)
        if not self.custom:
            settings["about"] = f"{self.name}: {self.about}"
        return MCP(self.key, url=self.url, each_user_has_own_account=True, **settings).for_user(account(user_id))


def entries(user_id: int) -> list[Entry]:
    """Every service the user can connect: the catalog, then the ones they added.

    Args:
        user_id: The user.

    Returns:
        The services.
    """
    found = [
        Entry(
            s.key, s.name, s.url, s.sign_in, s.category, s.about,
            app_id=s.app_id, app_secret=s.app_secret, permissions=s.permissions,
        )
        for s in SERVICES
    ]
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT key, name, url, sign_in FROM custom_servers WHERE user_id = ? ORDER BY name",
            (user_id,),
        ).fetchall()
    found += [
        Entry(r["key"], r["name"], r["url"], bool(r["sign_in"]), "Added by you", r["url"], True)
        for r in rows
    ]
    return found


def entry(user_id: int, key: str) -> Entry:
    """Find one service the user can connect.

    Args:
        user_id: The user.
        key: The service's key.

    Returns:
        The service.

    Raises:
        KeyError: There is no such service for this user.
    """
    for e in entries(user_id):
        if e.key == key:
            return e
    raise KeyError(key)


def connected_keys(user_id: int) -> set[str]:
    """The services the user turned on.

    Args:
        user_id: The user.

    Returns:
        Their keys.
    """
    with db.connect() as conn:
        rows = conn.execute("SELECT service FROM connected WHERE user_id = ?", (user_id,))
        return {r["service"] for r in rows}


def statuses(user_id: int) -> list[dict[str, object]]:
    """Each service with whether this user is connected to it, for the Connections page.

    Args:
        user_id: The user.

    Returns:
        One item per service, with ``status`` of ``connected``, ``needs_sign_in`` or ``off``.
    """
    turned_on = connected_keys(user_id)
    mine = [s.url for s in sign_ins() if s.user == account(user_id)]
    out = []
    for e in entries(user_id):
        signed_in = any(_same_address(e.url, url) for url in mine)
        if e.key not in turned_on:
            status = "off"
        elif signed_in or e.sign_in is False:
            status = "connected"
        else:
            status = "needs_sign_in"
        flow = _flows.get((user_id, e.key))
        out.append(
            {
                "key": e.key,
                "name": e.name,
                "about": e.about,
                "category": e.category,
                "url": e.url,
                "sign_in": e.sign_in,
                "custom": e.custom,
                "status": status,
                "error": flow.error if flow and flow.error else "",
            }
        )
    return out


def servers_for(user_id: int) -> list[MCP]:
    """The MCP servers an agent may use for this user: only the ones they turned on.

    Args:
        user_id: The user.

    Returns:
        The servers, each for this user only.
    """
    on = connected_keys(user_id)
    return [e.server(user_id) for e in entries(user_id) if e.key in on]


def can_be_connected(user_id: int) -> dict[str, str]:
    """The catalog services this user has not turned on, so the agent can suggest one.

    Args:
        user_id: The user.

    Returns:
        Each service's key with what it is for.
    """
    on = connected_keys(user_id)
    return {s.key: f"{s.name}: {s.about}" for s in SERVICES if s.key not in on}


@dataclass(slots=True)
class Flow:
    """A sign-in that is under way for one user and service.

    Fields:
        link: Where the person signs in, once the engine made it.
        done: The sign-in finished, or was not needed.
        error: Why it failed, in plain words.
        changed: Set when a link, the end or an error arrives.
    """

    link: str = ""
    done: bool = False
    error: str = ""
    changed: threading.Event = field(default_factory=threading.Event)

    def state(self) -> dict[str, str]:
        """What the page should show now.

        Returns:
            ``state`` of ``connected``, ``sign_in`` (with ``link``), ``error`` or ``waiting``.
        """
        if self.error:
            return {"state": "error", "message": self.error}
        if self.done:
            return {"state": "connected"}
        if self.link:
            return {"state": "sign_in", "link": self.link}
        return {"state": "waiting"}


_flows: dict[tuple[int, str], Flow] = {}
_flows_lock = threading.Lock()


def connect(user_id: int, key: str) -> dict[str, str]:
    """Turn a service on for a user and start their sign-in if it needs one.

    The engine makes the sign-in link; the person opens it, signs in with their own account,
    and the engine keeps the sign-in for this user only.

    Args:
        user_id: The user.
        key: The service.

    Returns:
        What the page should show; see Flow.state.

    Raises:
        KeyError: There is no such service for this user.
    """
    e = entry(user_id, key)
    with db.connect() as conn:
        conn.execute(
            "INSERT OR IGNORE INTO connected (user_id, service) VALUES (?, ?)", (user_id, key)
        )
    with _flows_lock:
        flow = _flows.get((user_id, key))
        if flow is None or flow.done or flow.error:
            flow = Flow()
            _flows[(user_id, key)] = flow
            threading.Thread(
                target=_sign_in, args=(user_id, e, flow), daemon=True, name=f"sign-in-{key}"
            ).start()
    flow.changed.wait(LINK_WAIT_SECONDS)
    return flow.state()


def _sign_in(user_id: int, e: Entry, flow: Flow) -> None:
    """Run one sign-in until the person finishes it, it fails, or 10 minutes pass.

    Args:
        user_id: The user.
        e: The service.
        flow: Where the link and the outcome go.
    """

    def show(request: SignInRequest) -> None:
        """Hand the sign-in link to the page.

        Args:
            request: The link from the engine.
        """
        flow.link = request.link
        flow.changed.set()

    try:
        e.server(user_id).sign_in(ask_to_sign_in=show)
        if e.custom and not flow.link:
            mine = [s.url for s in sign_ins() if s.user == account(user_id)]
            if not any(_same_address(e.url, url) for url in mine):
                with db.connect() as conn:
                    conn.execute(
                        "UPDATE custom_servers SET sign_in = 0 WHERE user_id = ? AND key = ?",
                        (user_id, e.key),
                    )
        flow.done = True
    except NexalwareError as error:
        flow.error = str(error)
    except Exception as error:
        flow.error = f"{type(error).__name__}: {error}"
    flow.changed.set()


def disconnect(user_id: int, key: str) -> int:
    """Turn a service off for a user and remove their sign-in to it.

    Args:
        user_id: The user.
        key: The service.

    Returns:
        How many sign-ins were removed.

    Raises:
        KeyError: There is no such service for this user.
    """
    e = entry(user_id, key)
    removed = e.server(user_id).sign_out() if e.sign_in is not False else 0
    with db.connect() as conn:
        conn.execute("DELETE FROM connected WHERE user_id = ? AND service = ?", (user_id, key))
        if e.custom:
            conn.execute(
                "DELETE FROM custom_servers WHERE user_id = ? AND key = ?", (user_id, key)
            )
    with _flows_lock:
        _flows.pop((user_id, key), None)
    return removed


def add_custom(user_id: int, name: str, url: str) -> str:
    """Add an MCP server the user found themselves.

    Args:
        user_id: The user.
        name: What they call it.
        url: Its address, already checked with security.check_mcp_address.

    Returns:
        Its key.

    Raises:
        ValueError: The name is empty, too many servers were added, or it is already there.
    """
    name = name.strip()[:40]
    slug = re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_")[:30]
    if not slug:
        raise ValueError("Give the server a name with letters or numbers")
    key = f"c_{slug}"
    if key in BY_KEY:
        raise ValueError("That name is taken; choose another")
    with db.connect() as conn:
        count = conn.execute(
            "SELECT COUNT(*) FROM custom_servers WHERE user_id = ?", (user_id,)
        ).fetchone()[0]
        if count >= MAX_CUSTOM:
            raise ValueError(f"You can add up to {MAX_CUSTOM} servers")
        taken = conn.execute(
            "SELECT 1 FROM custom_servers WHERE user_id = ? AND (key = ? OR url = ?)",
            (user_id, key, url),
        ).fetchone()
        if taken:
            raise ValueError("You already added a server with that name or address")
        conn.execute(
            "INSERT INTO custom_servers (user_id, key, name, url) VALUES (?, ?, ?, ?)",
            (user_id, key, name, url),
        )
    return key
