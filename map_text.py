"""Editable map metadata and Lua string literals."""

from editor_locale import translate as t

import json
import re


MAP_TEXT_FIELDS = {"name": "name", "shortName": "shortname", "description": "description", "author": "author"}
LUA_ESCAPES = {b"a": b"\a", b"b": b"\b", b"f": b"\f", b"n": b"\n", b"r": b"\r", b"t": b"\t", b"v": b"\v",
               b"\r\n": b"\n", b"\r": b"\n"}


def parse_map_text(value):
    if value is None:
        return {}
    if not isinstance(value, dict) or set(value).difference(MAP_TEXT_FIELDS):
        raise ValueError(t("Die Kartenangaben sind ungültig."))
    result = {}
    for key, text in value.items():
        if not isinstance(text, str):
            raise ValueError(t("Die Kartenangaben müssen aus Text bestehen."))
        text = text.replace("\r\n", "\n").replace("\r", "\n").strip()
        allowed = "\n\t" if key == "description" else ""
        if not valid_map_text(text, allowed):
            raise ValueError(t("Die Kartenangaben enthalten ungültige Zeichen."))
        if key == "name" and not text:
            raise ValueError(t("Gib einen Kartennamen ein."))
        result[key] = text
    return result


def valid_map_text(text, allowed=""):
    return all((ord(char) >= 32 or char in allowed) and ord(char) != 127 and not 0xD800 <= ord(char) <= 0xDFFF
               for char in text)


def lua_string(text):
    return json.dumps(text, ensure_ascii=False)


def read_lua_string(token):
    if token[:1] in ("'", '"'):
        def unescape(match):
            value = match[1]
            if value.isdigit() and int(value) <= 255:
                return bytes([int(value)])
            return LUA_ESCAPES.get(value, value)

        encoded = token[1:-1].encode("utf-8", errors="surrogateescape")
        return re.sub(rb"\\(\d{1,3}|\r\n|.)", unescape, encoded, flags=re.S).decode("utf-8", errors="replace")
    long_string = re.fullmatch(r"\[(=*)\[(.*?)\]\1\]", token, flags=re.S)
    if long_string:
        return re.sub(r"^(?:\r\n|\r|\n)", "", long_string[2], count=1).replace("\r\n", "\n").replace("\r", "\n")
    return None
