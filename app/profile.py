"""A person's own account: who they are, and deleting what is theirs."""

from __future__ import annotations

import time
from typing import Any

from nexalware_agentos import Agent, NexalwareError

from app import connections, db

MAX_NAME = 60
MAX_ABOUT = 1500


def get(user_id: int) -> dict[str, Any]:
    """What the app knows about a person.

    Args:
        user_id: The person.

    Returns:
        ``username``, ``email``, ``name``, ``about`` and ``since``, when they joined in seconds.
    """
    with db.connect() as conn:
        row = conn.execute("SELECT username, email, name, about, created FROM users WHERE id = ?", (user_id,)).fetchone()
    return {
        "username": row["username"],
        "email": row["email"] or "",
        "name": row["name"],
        "about": row["about"],
        "since": row["created"],
    }


def save(user_id: int, name: str, about: str) -> None:
    """Save what the assistant should call a person and know about them.

    Args:
        user_id: The person.
        name: Their name; empty to use the username.
        about: Anything the assistant should keep in mind for every chat.
    """
    with db.connect() as conn:
        conn.execute("UPDATE users SET name = ?, about = ? WHERE id = ?", (" ".join(name.split()), about.strip(), user_id))


def for_agent(user_id: int) -> str:
    """Tell the agent who it works for.

    Args:
        user_id: The person.

    Returns:
        Words to add to its instructions; empty when they told nothing.
    """
    me = get(user_id)
    said = f"\n\nThe person's name is {me['name']}." if me["name"] else ""
    if me["about"]:
        said += f"\n\nWhat the person wants you to keep in mind in every chat:\n{me['about']}"
    return said


def delete_chats(user_id: int) -> None:
    """Delete every chat of a person, with its pictures and what the agent remembers of it.

    Args:
        user_id: The person.

    Raises:
        NexalwareError: The agent's memory could not be cleared; chats already cleared are gone.
    """
    with db.connect() as conn:
        chats = [r["id"] for r in conn.execute("SELECT id FROM chats WHERE user_id = ?", (user_id,))]
    agent = Agent(name="connect", memory=True)
    for chat_id in chats:
        try:
            agent.forget(f"{connections.account(user_id)}-{chat_id}")
        except NexalwareError as error:
            if error.code != "memory_off":
                raise
        with db.connect() as conn:
            conn.execute("DELETE FROM chats WHERE id = ?", (chat_id,))
    with db.connect() as conn:
        conn.execute("DELETE FROM pictures WHERE user_id = ?", (user_id,))


def delete_account(user_id: int) -> None:
    """Delete a person's chats, pictures, sign-ins to services and personal details.

    An empty row stays, so the account's number is never given to someone new, who would then see
    the old person's history.

    Args:
        user_id: The person.

    Raises:
        NexalwareError: Something could not be removed; they can try again.
    """
    delete_chats(user_id)
    with db.connect() as conn:
        used = {r["service"] for r in conn.execute("SELECT service FROM connected WHERE user_id = ?", (user_id,))}
        used |= {r["key"] for r in conn.execute("SELECT key FROM custom_servers WHERE user_id = ?", (user_id,))}
    for key in used:
        try:
            connections.disconnect(user_id, key)
        except KeyError:
            continue
    with db.connect() as conn:
        conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
        conn.execute("DELETE FROM connected WHERE user_id = ?", (user_id,))
        conn.execute("DELETE FROM identities WHERE user_id = ?", (user_id,))
        conn.execute(
            "UPDATE users SET email = NULL, username = ?, password_hash = '', name = '', about = '', created = ? WHERE id = ?",
            (f"deleted {user_id}", time.time(), user_id),
        )
