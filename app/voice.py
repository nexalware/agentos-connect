"""Live voice: turns what the person says into text, and the assistant's words into speech.

The engine picks the provider, e.g. Groq or OpenAI, and moves to the next one when the first is
busy or fails. Recordings are never stored.
"""

from __future__ import annotations

import os
import threading
import time

from nexalware_agentos import Labels, NexalwareError, audio, models

MAX_RECORDING = 4 * 1024 * 1024
MAX_SPOKEN = 400
LISTEN_MODEL = os.environ.get("CONNECT_LISTEN_MODEL") or "nexalware/transcribe"
CAREFUL_MODEL = "groq/whisper-large-v3"
SPEAK_MODEL = os.environ.get("CONNECT_SPEAK_MODEL") or "nexalware/speech"
VOICES = [v.strip() for v in os.environ.get("CONNECT_VOICES", "nova,diana").split(",") if v.strip()]
ENGLISH = {"", "en", "english"}
ANY_LANGUAGE = ["nova"]
LIMITS = {"listen": 30, "early": 40, "speak": 120}

_used: dict[tuple[str, int], list[float]] = {}
_lock = threading.Lock()


def allowed(job: str, user_id: int) -> bool:
    """Limit how often one person may use voice, since every call costs money.

    Args:
        job: ``listen``, ``early`` (words shown while the person still talks) or ``speak``.
        user_id: The person.

    Returns:
        False when they reached the limit for this minute.
    """
    now = time.monotonic()
    with _lock:
        recent = [t for t in _used.get((job, user_id), []) if now - t < 60]
        if len(recent) < LIMITS[job]:
            recent.append(now)
            _used[(job, user_id)] = recent
            return True
        _used[(job, user_id)] = recent
        return False


def ready() -> dict[str, bool]:
    """Whether a provider that can listen, and one that can speak, has a key.

    Returns:
        ``listen`` and ``speak``.
    """
    kinds = {m.kind for m in models.list_models() if m.usable}
    return {"listen": "transcription" in kinds, "speak": "speech" in kinds}


def _careful_model() -> str:
    """The model for a person's final words, where being right matters more than being quick.

    Returns:
        The most accurate one with a key, unless the app's owner chose one.
    """
    if LISTEN_MODEL == "nexalware/transcribe" and any(m.usable and m.model == CAREFUL_MODEL for m in models.list_models()):
        return CAREFUL_MODEL
    return LISTEN_MODEL


def listen(recording: bytes, account: str, language: str = "", early: bool = False) -> dict[str, str]:
    """Turn a recording into text.

    Args:
        recording: A WAV file.
        account: The person's name inside AgentOS, for usage records.
        language: The language the person speaks, e.g. ``en``; empty to find out from the sound.
        early: They are still talking, so being quick matters most.

    Returns:
        ``text``, and the ``language`` the provider heard.
    """
    labels = Labels(user=account)
    model = LISTEN_MODEL if early else _careful_model()
    try:
        heard = audio.transcribe(
            recording, media_type="audio/wav", model=model, language=language or None, labels=labels, timeout=30
        )
    except NexalwareError:
        if model == LISTEN_MODEL:
            raise
        heard = audio.transcribe(
            recording, media_type="audio/wav", model=LISTEN_MODEL, language=language or None, labels=labels, timeout=30
        )
    return {"text": heard.text.strip(), "language": heard.language.lower()}


def speak(text: str, language: str, account: str, conversation: str) -> tuple[bytes, str]:
    """Turn a sentence or two into speech, in the same voice for the whole conversation.

    Args:
        text: What to say.
        language: The language the person spoke; other than English, a voice that speaks many
            languages is used when there is one.
        account: The person's name inside AgentOS, for usage records.
        conversation: The voice conversation's id.

    Returns:
        The audio and its media type.
    """
    labels = Labels(user=account, thread=f"{account}-voice-{conversation}")
    voices = VOICES if language.lower() in ENGLISH else ANY_LANGUAGE + VOICES
    if SPEAK_MODEL != "nexalware/speech":
        known = {v.name for v in audio.list_voices() if v.model == SPEAK_MODEL}
        voices = [v for v in voices if v in known]
    speech = audio.speak(text, voice=voices or None, model=SPEAK_MODEL, labels=labels, timeout=40)
    return speech.audio, speech.media_type
