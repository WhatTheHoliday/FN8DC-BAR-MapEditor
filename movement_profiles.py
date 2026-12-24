"""Read terrain movement limits and display names from the installed BAR package."""

from editor_locale import translate as t

from functools import lru_cache
import json
import re

from feature_previews import game_files, read_gzip
from export_test_map import HEIGHT_STEP
from import_sd7 import closing, fields, number, tokens


UNIT_CLASS = re.compile(r"""^\s*movementclass\s*=\s*["']([\w]+)["']""", re.I | re.M)
CAN_FLY = re.compile(r"^\s*canfly\s*=\s*true\b", re.I | re.M)
CAN_MOVE = re.compile(r"^\s*canmove\s*=\s*true\b", re.I | re.M)
MOVE_TYPE = re.compile(r"^(?:SPEED_CLASS\.)?(tank|kbot|hover|ship)$", re.I)
FACTIONS = ("arm", "cor", "leg", "raptor", "scav")
SPECIAL_FACTIONS = {"raptors": "raptor", "scavengers": "scav"}


def source_text(path):
    return read_gzip(path, 1024 * 1024).decode("utf-8-sig", errors="replace")


def named_tables(parts):
    return {parts[i + 1][0].lower(): i + 3 for i in range(len(parts) - 3)
            if parts[i][0] == "local" and parts[i + 2][0] == "=" and parts[i + 3][0] == "{"}


def read_profiles(source):
    parts = tokens(source)
    tables = named_tables(parts)
    table = tables.get("movedatas")
    if table is None:
        raise ValueError(t("Die Bewegungsprofile dieser BAR-Version konnten nicht gelesen werden."))

    def values(start):
        return {key: i for key, i in fields(parts, start, closing(parts, start))}

    def scalar(i):
        if parts[i + 1][0] == "." and parts[i][0].lower() in tables:
            i = values(tables[parts[i][0].lower()])[parts[i + 2][0].lower()]
        return number(parts[i][0])

    def limit(entry, key, default):
        return scalar(entry[key]) if key in entry else default

    divided_slope = bool(re.search(r"\.maxslope\s*=\s*\w+\.maxslope\s*/\s*1\.5\b", source, re.I))
    profiles = {}
    for id_, start in values(table).items():
        if parts[start][0] != "{":
            continue
        entry = values(start)
        if parts[i := entry.get("speedmodclass", start)][0].lower() == "speed_class":
            match = MOVE_TYPE.fullmatch("".join(part[0] for part in parts[i:i + 3]))
            if not match:
                continue
            category = match[1].lower()
        else:
            category = ("ship" if "boat" in id_ or "ship" in id_ else "hover" if "hover" in id_ else
                        "tank" if "tank" in id_ else "kbot")
        kind = "ground" if category in ("kbot", "tank") else category
        footprint_x = limit(entry, "footprintx", limit(entry, "footprint", 1))
        footprint_z = limit(entry, "footprintz", footprint_x)
        # Recoil doubles the MoveDef dimensions and uses an odd number of heightmap squares.
        footprint = [(2 * max(1, int(axis)) - 1) * HEIGHT_STEP for axis in (footprint_x, footprint_z)]
        profile = {"id": id_, "kind": kind, "category": category, "maxSlope": None, "minDepth": None, "maxDepth": None,
                   "footprint": footprint}
        if kind == "ship":
            profile["minDepth"] = limit(entry, "minwaterdepth", -1e6)
        else:
            slope = limit(entry, "maxslope", None)
            default_slope = 22.5 if kind == "hover" else 90
            profile["maxSlope"] = default_slope if slope is None else min(90, max(0, slope * (1 if divided_slope else 1.5)))
        if kind == "ground":
            depth = limit(entry, "maxwaterdepth", None)
            if "depthmodparams" in entry:
                param = entry["depthmodparams"]
                depth_table = param if parts[param][0] == "{" else tables.get(parts[param][0].lower())
                if depth_table is not None:
                    depth_limit = limit(values(depth_table), "maxheight", None)
                    if depth_limit is not None:
                        depth = depth_limit if depth is None else min(depth, depth_limit)
            profile["maxDepth"] = depth
        profiles[id_] = profile
    return profiles


def unit_names(files, locale):
    names = {}
    for language in (("en", "de") if locale == "de" else ("de", "en")):
        path = files.get(f"language/{language}/units.json")
        if path:
            data = json.loads(source_text(path))
            names.update(data.get("units", {}).get("names", {}))
    return names


@lru_cache(maxsize=6)
def movement_catalog(data_dir, locale="en"):
    files = game_files(data_dir)
    movedefs = files.get("gamedata/movedefs.lua")
    if not movedefs:
        raise LookupError(t("In der gewählten BAR-Installation fehlen die Bewegungsprofile."))
    profiles = read_profiles(source_text(movedefs))
    if not profiles:
        raise LookupError(t("In der gewählten BAR-Installation wurden keine Bewegungsprofile gefunden."))
    names = unit_names(files, locale)
    units = []
    for name, path in files.items():
        if not name.startswith("units/") or not name.endswith(".lua") or not path.is_file():
            continue
        source = source_text(path)
        if not CAN_MOVE.search(source):
            continue
        id_ = name.rsplit("/", 1)[-1][:-4]
        move_class = UNIT_CLASS.search(source)
        profile = "air" if CAN_FLY.search(source) else move_class[1].lower() if move_class else None
        if profile == "air" or profile in profiles:
            faction = SPECIAL_FACTIONS.get(name.split("/")[1])
            if faction is None:
                faction = next((faction for faction in FACTIONS if id_.startswith(faction)), "other")
            units.append({"id": id_, "name": names.get(id_) or id_, "profile": profile, "faction": faction})
    profiles["air"] = {"id": "air", "kind": "air", "category": "air", "maxSlope": None, "minDepth": None, "maxDepth": None}
    return {"profiles": sorted(profiles.values(), key=lambda item: item["id"]),
            "units": sorted(units, key=lambda unit: (unit["name"].casefold(), unit["id"]))}
