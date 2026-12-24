from editor_locale import translate as t

import re
from pathlib import Path


UNIT_SPEED_FIELD = "unitSpeedPercent"
DEFAULT_UNIT_SPEED = 100
UNIT_SPEED_GADGET = "luarules/gadgets/map_fn8dc_unit_speed.lua"
UNIT_SPEED_TEMPLATE = Path(__file__).with_name("map_unit_speed.lua")
UNIT_SPEED_LICENSE = UNIT_SPEED_TEMPLATE.parent / "LICENSES" / "GPL-2.0-or-later.txt"
UNIT_SPEED_HEADER = re.compile(
    rb"-- FN8DC BAR Karteneditor\r?\n"
    rb"(?:-- SPDX-License-Identifier: GPL-2\.0-or-later\r?\n)?"
    rb"local percent = ([0-9]{2,5})\r?\n"
)


def valid_unit_speed(value):
    return type(value) is int and 25 <= value <= 10000


def read_unit_speed(contents):
    match = UNIT_SPEED_HEADER.match(contents)
    if match:
        percent = int(match[1])
        if valid_unit_speed(percent):
            return percent
    return None


def unit_speed_gadget(percent):
    if not valid_unit_speed(percent):
        raise ValueError(t("Die Einheitengeschwindigkeit muss zwischen 25 und 10000 % liegen."))
    gadget = UNIT_SPEED_TEMPLATE.read_bytes().replace(b"local percent = 100", b"local percent = %d" % percent, 1)
    return gadget.rstrip() + b"\n\n--[=[\n" + UNIT_SPEED_LICENSE.read_bytes().rstrip() + b"\n]=]\n"
