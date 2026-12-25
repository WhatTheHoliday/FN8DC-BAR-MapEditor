"""Place BAR features in the native SMF feature list."""

from functools import lru_cache, partial
import math
import re
import struct

from editor_locale import translate as t

FEATURE_LIMIT = 4000
FEATURE_PLACEMENT_VERSION = 1
FEATURE_NAME = re.compile(r"[a-z0-9_]{1,120}")
FEATURE_POINTER = 72
FEATURE_HEADER = struct.Struct("<2i")
FEATURE_RECORD = struct.Struct("<i5f")


def catalog_group(label, icon, items):
    return {"label": label, "icon": icon, "items": list(items)}


@lru_cache(maxsize=2)
def bar_features(locale):
    label_text = partial(t, locale=locale)
    return [
        catalog_group(label_text("Bäume"), "tree", ((f"treetype{i}", label_text('Tanne · {0}', size)) for i, size in enumerate(
            (label_text("sehr klein"), label_text("klein"), label_text("mittel"), label_text("groß"))))),
        *(catalog_group(label, "rock", ((f"rocks30_{biome}_{i:02}", f"{name} {i:02}") for i in range(1, 31)))
          for biome, label, name in (("def", label_text("Felsen"), label_text("Fels")), ("moss", label_text("Moosfelsen"), label_text("Moosfels")),
                                     ("desert", label_text("Wüstenfelsen"), label_text("Wüstenfels")), ("snow", label_text("Schneefelsen"), label_text("Schneefels")))),
        catalog_group(label_text("Kristalle"), "crystal", (
            (f"pilha_crystal{color}{i}", f"{label} · {size}")
            for color, label in (("", label_text("Kristall")), ("_violet", label_text("Violett")), ("_blue", label_text("Blau")), ("_green", label_text("Grün")),
                                 ("_lime", label_text("Limette")), ("_obsidian", "Obsidian"), ("_quartz", label_text("Quarz")),
                                 ("_orange", "Orange"), ("_red", label_text("Rot")), ("_teal", label_text("Türkis")), ("_team", label_text("Teamfarbe")))
            for i, size in enumerate((label_text("klein"), label_text("mittel"), label_text("groß")), 1))),
        catalog_group("Geothermal", "geo", (("editor_geovent", label_text("Dampfquelle")), ("editor_geocrack", label_text("Bodenspalte")))),
        catalog_group(label_text("Raptor-Eier"), "prop", (
            (f"raptor_egg_{size}_{color}", label_text('Ei · {0} · {1}', label, size_label))
            for size, size_label in (("s", label_text("klein")), ("m", label_text("mittel")), ("l", label_text("groß")))
            for color, label in (("pink", label_text("Rosa")), ("white", label_text("Weiß")), ("red", label_text("Rot")), ("blue", label_text("Blau")),
                                 ("darkgreen", label_text("Dunkelgrün")), ("purple", label_text("Violett")), ("green", label_text("Grün")),
                                 ("yellow", label_text("Gelb")), ("darkred", label_text("Dunkelrot")), ("acidgreen", label_text("Leuchtgrün"))))),
        catalog_group(label_text("Dekoration"), "prop", [
            ("armstone", label_text("Grabstein · Armada")), ("corstone", label_text("Grabstein · Cortex")),
            ("legstone", label_text("Grabstein · Legion")), ("xmascomwreck", label_text("Festtagswrack")),
            *((f"candycane{i}", label_text('Zuckerstange {0}', i)) for i in range(1, 8)),
        ]),
    ]
BAR_FEATURE_NAMES = {name for group in bar_features("en") for name, _ in group["items"]}


def read_features(data):
    pointer = struct.unpack_from("<i", data, FEATURE_POINTER)[0]
    if not pointer:
        return [], []
    if not 80 <= pointer <= len(data) - FEATURE_HEADER.size:
        raise ValueError(t("Die SMF-Featureliste ist unvollständig."))
    types, count = FEATURE_HEADER.unpack_from(data, pointer)
    start = pointer + FEATURE_HEADER.size
    names = []
    if not 0 <= types <= len(data) - start or count < 0:
        raise ValueError(t("Die SMF-Featureliste ist ungültig."))
    for _ in range(types):
        end = data.find(b"\0", start)
        if end < 0:
            raise ValueError(t("Die SMF-Featureliste ist unvollständig."))
        names.append(bytes(data[start:end]))
        start = end + 1
    end = start + count * FEATURE_RECORD.size
    if end > len(data):
        raise ValueError(t("Die SMF-Featureliste ist unvollständig."))
    return names, list(FEATURE_RECORD.iter_unpack(data[start:end]))


def write_features(data, names, records):
    struct.pack_into("<i", data, FEATURE_POINTER, len(data))
    data.extend(FEATURE_HEADER.pack(len(names), len(records)))
    data.extend(b"".join(name + b"\0" for name in names))
    data.extend(b"".join(FEATURE_RECORD.pack(*record) for record in records))


def parse_features(value, limits, extra_types=()):
    allowed = BAR_FEATURE_NAMES.union(extra_types)
    if not isinstance(value, list) or len(value) > FEATURE_LIMIT:
        raise ValueError(t('Pro Karte können bis zu {0} Objekte gesetzt werden.', FEATURE_LIMIT))
    result, occupied = [], set()
    for point in value:
        if not isinstance(point, dict):
            raise ValueError(t("Eine Objektplatzierung ist ungültig."))
        name, x, z, rotation = (point.get(field) for field in ("type", "x", "z", "rotation"))
        if not isinstance(name, str) or name not in allowed:
            raise ValueError(t("Ein Objekttyp ist für diese Karte nicht verfügbar."))
        if (type(x) is not int or type(z) is not int or not 0 <= x < limits[0] or not 0 <= z < limits[1] or
                type(rotation) not in (int, float) or not 0 <= rotation < 360 or (x, z) in occupied):
            raise ValueError(t("Eine Objektposition oder Drehung ist ungültig."))
        occupied.add((x, z))
        result.append((name, x, z, rotation))
    return result


def parse_native_features(value, limits):
    if not isinstance(value, list):
        raise ValueError(t("Die SMF-Objekte passen nicht zur importierten Karte."))
    result = []
    for point in value:
        if not isinstance(point, dict):
            raise ValueError(t("Eine Objektplatzierung ist ungültig."))
        source, x, z, rotation = (point.get(field) for field in ("nativeSource", "x", "z", "rotation"))
        if (type(source) is not int or source < 0 or
                type(x) not in (int, float) or not 0 <= x < limits[0] or
                type(z) not in (int, float) or not 0 <= z < limits[1] or
                type(rotation) not in (int, float) or not 0 <= rotation < 360):
            raise ValueError(t("Eine Objektposition oder Drehung ist ungültig."))
        result.append((source, x, z, rotation))
    return result


def add_features(data, placements):
    if not placements:
        return
    names, records = read_features(data)
    indices = {name.lower(): i for i, name in enumerate(names)}
    for name, x, z, degrees in placements:
        encoded = name.encode("ascii")
        if encoded not in indices:
            indices[encoded] = len(names)
            names.append(encoded)
        heading = (round(degrees * 65536 / 360) + 32768) % 65536 - 32768
        # Recoil places native map features on the ground when loading the map.
        records.append((indices[encoded], x, 0, z, heading, 1))
    write_features(data, names, records)
