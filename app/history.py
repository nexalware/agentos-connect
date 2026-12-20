"""What the agent did for a person, from the record AgentOS keeps of every action."""

from __future__ import annotations

import datetime as dt
import re
from typing import Any

from nexalware_agentos import actions

from app import connections, db, extras
from app.catalog import BY_KEY

PAGE = 40
MAX_SHOWN = 300
BUILT_IN = {"web_fetch": "Read a web page", "read_site": "Read a website"}
OUTCOMES = {
    "done": "Done",
    "failed": "Did not work",
    "rejected": "You said no",
    "refused": "Not allowed",
    "expired": "No answer in time",
    "awaiting_approval": "Waiting for you",
    "running": "Working",
    "unknown": "May have happened. Check in the service",
}


def _what(tool: str) -> str:
    """Name an action for a person.

    Args:
        tool: The tool's name, e.g. ``github__search_repositories``.

    Returns:
        E.g. ``GitHub: Search repositories``.
    """
    if tool in BUILT_IN:
        return BUILT_IN[tool]
    service, _, action = tool.rpartition("__")
    words = action.replace("_", " ").replace("-", " ").strip().capitalize()
    if not service:
        return words
    name = BY_KEY[service].name if service in BY_KEY else service.replace("-", " ").replace("_", " ").capitalize()
    return f"{name}: {words}"


def _who(a: actions.Action, account: str) -> str:
    """Say who allowed an action.

    Args:
        a: The action.
        account: The person's name inside AgentOS.

    Returns:
        Plain words; empty when nobody was asked.
    """
    if a.approver == "named":
        return "You wrote this address"
    if a.approver.startswith(account) and a.status != "rejected":
        return "You allowed it for the whole chat" if "for the rest" in a.approver else "You allowed it"
    return ""


def page(user_id: int, before: float | None) -> dict[str, Any]:
    """One page of a person's actions, newest first.

    Args:
        user_id: The person.
        before: Only actions older than this moment, in seconds.

    Returns:
        ``actions`` ready to show, and ``more``: the moment to ask the next page from, or None.
    """
    account = connections.account(user_id)
    moment = dt.datetime.fromtimestamp(before, dt.UTC) if before else None
    found = [a for a in actions.list(agent="connect", user=account, limit=PAGE, before=moment) if a.created]
    found.sort(key=lambda a: a.created.timestamp() if a.created else 0, reverse=True)
    with db.connect() as conn:
        titles = {r["id"]: r["title"] for r in conn.execute("SELECT id, title FROM chats WHERE user_id = ?", (user_id,))}
    shown = []
    for a in found:
        chat_id = a.thread.removeprefix(f"{account}-")
        site = extras.site_to_open(a.tool, a.arguments)
        shown.append({
            "what": f"{_what(a.tool)}: {site}" if site else _what(a.tool),
            "status": a.status,
            "outcome": OUTCOMES.get(a.status, a.status),
            "who": _who(a, account),
            "when": a.created.timestamp() if a.created else 0,
            "details": {re.sub(r"(?<=[a-z])(?=[A-Z])|_", " ", k).capitalize(): str(v)[:MAX_SHOWN] for k, v in a.arguments.items()},
            "chat": chat_id if chat_id in titles else "",
            "chat_title": titles.get(chat_id, "A deleted chat"),
        })
    return {"actions": shown, "more": shown[-1]["when"] if len(found) == PAGE else None}
