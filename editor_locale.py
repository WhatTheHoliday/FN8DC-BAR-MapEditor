"""Translate editor messages in the current request's locale."""

from contextvars import ContextVar
from functools import lru_cache
from http.cookies import CookieError, SimpleCookie
import json
from pathlib import Path


editor_language = ContextVar("editor_language", default="en")


def cookie_language(header):
    try:
        value = SimpleCookie(header).get("bar_editor_language")
    except CookieError:
        return "en"
    return "de" if value and value.value == "de" else "en"


@lru_cache(maxsize=1)
def english_messages():
    return json.loads((Path(__file__).with_name("web") / "translations.json").read_text(encoding="utf-8"))


def translate(message, *values, locale=None):
    if (locale or editor_language.get()) == "en":
        message = english_messages().get(message, message)
    return message.format(*values) if values else message
