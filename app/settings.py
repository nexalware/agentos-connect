"""The app's own settings from ``.env``: the keys for signing in and for sending email.

Model keys in the same file are left alone; only the AgentOS engine reads those.
"""

from __future__ import annotations

import os
from pathlib import Path

ENV = Path(__file__).resolve().parent.parent / ".env"
NAMES = {
    "GOOGLE_SIGN_IN_ID", "GOOGLE_SIGN_IN_SECRET", "GITHUB_SIGN_IN_ID", "GITHUB_SIGN_IN_SECRET",
    "RESEND_API_KEY", "EMAIL_FROM", "CONNECT_ADDRESS",
}  # fmt: skip


def get(name: str) -> str:
    """Read one setting: from the environment first, then from ``.env``.

    Args:
        name: One of NAMES.

    Returns:
        Its value, or empty when it is not set.

    Raises:
        KeyError: The app may not read this setting.
    """
    if name not in NAMES:
        raise KeyError(name)
    if value := os.environ.get(name, "").strip():
        return value
    if not ENV.exists():
        return ""
    for line in ENV.read_text(encoding="utf-8").splitlines():
        key, found, value = line.strip().removeprefix("export ").partition("=")
        if found and key.strip() == name:
            return value.strip().strip("\"'")
    return ""
