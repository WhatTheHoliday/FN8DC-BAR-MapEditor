"""Read and edit the SMF data in an existing BAR map archive."""

from editor_locale import translate as t

from collections import deque
from dataclasses import dataclass
from functools import lru_cache
import hashlib
import json
import math
from pathlib import PurePosixPath, PureWindowsPath
import re
import shutil
import struct
import subprocess

from PIL import Image, ImageChops

from export_test_map import (
    DEFAULT_EXTRACTOR_RADIUS, DEFAULT_MAX_WIND, DEFAULT_MIN_WIND, HEIGHT_STEP, LEGACY_EXTRACTOR_RADIUS,
    MAX_MAP_SIZE, METAL_CELL, MEX_LAYOUT_MARKER, MEX_LAYOUT_VERSION, SIZE_UNIT, TEXTURE_LIBRARY_MEMBER, project_texture,
)
from map_features import FEATURE_NAME, FEATURE_PLACEMENT_VERSION, FEATURE_POINTER, add_features, read_features, write_features
from map_detail import DETAIL_MARKER, DETAIL_MASK, detail_assets, with_detail_settings
from map_diffuse import centered_mirror_axes
from map_text import MAP_TEXT_FIELDS, lua_string, read_lua_string
from map_unit_speed import DEFAULT_UNIT_SPEED, UNIT_SPEED_FIELD, UNIT_SPEED_GADGET, read_unit_speed, unit_speed_gadget


MAX_ARCHIVE = 256 * 1024 * 1024
SMF = struct.Struct("<16s7i2f7i")
SMT = struct.Struct("<16s4i")
TILE_BYTES = 680
MAX_TEXTURE_LIBRARY_BYTES = 1024 ** 2
TEXTURE_ENTRY_ID = re.compile(r"custom-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")
MAX_DETAIL_MASK = 4 * (MAX_MAP_SIZE * SIZE_UNIT // HEIGHT_STEP) ** 2 + 1024 ** 2
FEATURE_PLACER_PATH = "mapconfig/featureplacer/set.lua"
LUA_LAYOUT_PREFIX = "local config, extra = (function(...)\n"
LUA_LAYOUT_SEPARATOR = "\nend)(...)\nif type(config) ~= 'table' then return config, extra end\n"
LUA_LAYOUT_RETURN = "\nreturn config, extra\n"
LUA_OBJECT_GROUPS = 'for _, key in ipairs({"unitlist", "buildinglist", "objectlist"}) do\n'
LUA_UNIT_GROUPS = 'for _, key in ipairs({"unitlist", "buildinglist"}) do\n'
# Edited imports can retain the original tiles alongside the painted versions.
MAX_TILE_COUNT = 2 * (MAX_MAP_SIZE * SIZE_UNIT // 32) ** 2
MAX_TILE_FILE = SMT.size + TILE_BYTES * MAX_TILE_COUNT
TOKEN = re.compile(
    r"--\[(?P<comment>=*)\[.*?\](?P=comment)\]|--[^\r\n]*|"
    r"\[(?P<long>=*)\[.*?\](?P=long)\]|"
    r'''(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|'''
    r"[A-Za-z_]\w*|-?(?:0[xX][\da-fA-F]+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)|[^\s]",
    re.S,
)


def tokens(text):
    return [match for match in TOKEN.finditer(text) if not match[0].startswith("--")]


def closing(parts, start):
    depth = 1
    for i in range(start + 1, len(parts)):
        if parts[i][0] in ("{", "[", "("):
            depth += 1
        elif parts[i][0] in ("}", "]", ")"):
            depth -= 1
            if not depth:
                return i
    raise ValueError(t("Eine Lua-Tabelle in mapinfo.lua ist unvollständig."))


def fields(parts, start, end):
    i = start + 1
    while i < end:
        key = parts[i][0].lower()
        if i + 2 < end and parts[i + 1][0] == "=":
            yield key, i + 2
        elif key == "[" and i + 4 < end and parts[i + 2][0] == "]" and parts[i + 3][0] == "=":
            yield parts[i + 1][0].strip("\"'").lower(), i + 4
        if key in ("{", "[", "("):
            i = closing(parts, i)
        i += 1


def number(token):
    value = float(token) if not token.lstrip("-").lower().startswith("0x") else int(token, 16)
    if not math.isfinite(value):
        raise ValueError(t("Ungültige Zahl in mapinfo.lua."))
    return value


def static_number(parts, index):
    if parts[index + 1][0] not in (",", ";", "}"):
        raise ValueError(t("Berechneter Lua-Wert"))
    return number(parts[index][0])


class MapInfo:
    def __init__(self, path, width, depth):
        self.text = path.read_bytes().decode("utf-8-sig", errors="surrogateescape")
        self.parts = parts = tokens(self.text)
        root = None
        for i in range(len(parts) - 1):
            if parts[i][0] == "return" and parts[i + 1][0] == "{":
                root = i + 1
                break
            if (parts[i][0].lower() == "mapinfo" and i + 2 < len(parts)
                    and parts[i + 1][0] == "=" and parts[i + 2][0] == "{"):
                root = i + 2
                break
        if root is None:
            raise ValueError(t("Die Haupttabelle in mapinfo.lua konnte nicht gelesen werden."))
        self.root = root
        self.root_end = closing(parts, root)
        main = dict(fields(parts, root, self.root_end))
        self.text_indices = {key: main.get(lua_key) for key, lua_key in MAP_TEXT_FIELDS.items()}
        self.text_values = {key: self.literal(index) for key, index in self.text_indices.items()}
        self.name = self.text_values["name"]
        self.version = self.literal(main.get("version")) or ""
        if not self.name:
            raise ValueError(t("Der Kartenname in mapinfo.lua ist kein fester Textwert."))
        self.atmosphere = main.get("atmosphere")
        atmosphere = {}
        if self.atmosphere is not None and parts[self.atmosphere][0] == "{":
            atmosphere = dict(fields(parts, self.atmosphere, closing(parts, self.atmosphere)))
        # A previous export can set wind on an atmosphere table produced by Lua code.
        if len(parts) >= 5 and [part[0] for part in parts[:4]] == ["local", "barEditorWind", "=", "{"]:
            atmosphere = dict(fields(parts, 3, closing(parts, 3)))
        self.map_resources = {
            "maxMetal": self.numeric_value(main.get("maxmetal"), .02),
            "extractorRadius": self.numeric_value(main.get("extractorradius"), 500),
            "minWind": self.numeric_value(atmosphere.get("minwind"), DEFAULT_MIN_WIND),
            "maxWind": self.numeric_value(atmosphere.get("maxwind"), DEFAULT_MAX_WIND),
        }
        self.map_resources["minWind"] = min(self.map_resources["minWind"], self.map_resources["maxWind"])
        self.smf = main.get("smf")
        self.overrides = {}
        self.dynamic_height = False
        if self.smf is not None:
            if parts[self.smf][0] != "{":
                self.dynamic_height = True
            else:
                for key, index in fields(parts, self.smf, closing(parts, self.smf)):
                    if key in ("minheight", "maxheight"):
                        try:
                            self.overrides[key] = (index, static_number(parts, index))
                        except ValueError:
                            self.dynamic_height = True
        self.teams = main.get("teams")
        self.starts = []
        self.start_fields = []
        self.editable_starts = True
        if self.teams is not None:
            try:
                self.read_starts(width, depth)
            except (KeyError, ValueError):
                self.starts.clear()
                self.start_fields.clear()
                self.editable_starts = False

    def has_legacy_editor_mex_layout(self, smf):
        return (self.map_resources["extractorRadius"] == LEGACY_EXTRACTOR_RADIUS and
                MEX_LAYOUT_MARKER not in self.text and
                re.fullmatch(r"(?:bar_editor_kiesbecken_v0_1(?:_edit_[a-f0-9]{10})?|bar_map_[a-f0-9]{10})\.smf",
                             PurePosixPath(smf).name, re.I) is not None)

    def editor_map_resources(self, smf):
        resources = self.map_resources.copy()
        if self.has_legacy_editor_mex_layout(smf):
            resources["extractorRadius"] = DEFAULT_EXTRACTOR_RADIUS
        return resources

    def read_starts(self, width, depth):
        parts, teams = self.parts, self.teams
        if parts[teams][0] != "{":
            raise ValueError(t("Berechnete Teams"))
        entries = dict(fields(parts, teams, closing(parts, teams)))
        if set(entries) != {str(i) for i in range(len(entries))} or len(entries) > 254:
            raise ValueError(t("Nicht fortlaufende Team-IDs"))
        for i in range(len(entries)):
            team = entries[str(i)]
            if parts[team][0] != "{":
                raise ValueError(t("Berechnetes Team"))
            end = closing(parts, team)
            pos = dict(fields(parts, team, end))["startpos"]
            if parts[pos][0] != "{":
                raise ValueError(t("Berechnete Startposition"))
            axes = dict(fields(parts, pos, closing(parts, pos)))
            x, z = (round(static_number(parts, axes[axis])) for axis in ("x", "z"))
            if not (0 <= x < width and 0 <= z < depth) or [x, z] in self.starts:
                raise ValueError(t("Ungültige Startposition"))
            self.starts.append([x, z])
            self.start_fields.append((team, end, axes["x"], axes["z"]))

    def literal(self, index):
        if index is not None and self.parts[index + 1][0] in (",", ";", "}"):
            return read_lua_string(self.parts[index][0])
        return None

    def numeric_value(self, index, fallback):
        if index is None:
            return fallback
        try:
            return max(0, static_number(self.parts, index))
        except ValueError:
            return fallback

    def replace_fields(self, table, changes, replacements):
        parts = self.parts
        end = closing(parts, table)
        existing = dict(fields(parts, table, end))
        added = []
        for key, value in changes.items():
            index = existing.get(key.lower())
            atom = parts[index][0] if index is not None else ""
            if atom and parts[index + 1][0] in (",", ";", "}") and (
                    read_lua_string(atom) is not None or re.fullmatch(r"-?(?:\d|\.)[\deE.+-]*", atom)):
                replacements.append((parts[index].start(), parts[index].end(), value))
            else:
                field = key
                if index is not None:
                    first = index - (4 if parts[index - 2][0] == "]" else 2)
                    field = self.text[parts[first].start():parts[index - 2].end()]
                added.append(f"  {field} = {value},\n")
        if added:
            previous = parts[end - 1]
            separator = "" if previous[0] in ("{", ";", ",") else ","
            replacements.append((previous.end(), previous.end(), separator + "\n" + "".join(added)))

    def edited(self, revision, starts, water, height_range=None, map_text=None, map_resources=None):
        parts = self.parts
        replacements = []
        root_changes = {MAP_TEXT_FIELDS[key]: lua_string(value) for key, value in (map_text or {}).items()}
        if "name" not in root_changes:
            original = parts[self.text_indices["name"]][0]
            root_changes["name"] = (original[:-1] + f" - Edit {revision}" + original[-1]
                                    if original[0] in "\"'" else lua_string(f"{self.name} - Edit {revision}"))
        resources = map_resources or {}
        root_changes.update({key: repr(resources[key]) for key in ("maxMetal", "extractorRadius") if key in resources})
        wind = {key: repr(resources[key]) for key in ("minWind", "maxWind") if key in resources}
        dynamic_wind = False
        if wind:
            if self.atmosphere is None:
                root_changes["atmosphere"] = "{ " + ", ".join(f"{key} = {value}" for key, value in wind.items()) + " }"
            elif parts[self.atmosphere][0] == "{":
                self.replace_fields(self.atmosphere, wind, replacements)
            else:
                dynamic_wind = True
        self.replace_fields(self.root, root_changes, replacements)
        for axis, key in enumerate(("minheight", "maxheight")):
            if key in self.overrides and (water or height_range):
                index, value = self.overrides[key]
                bound = height_range[axis] if height_range else value
                replacements.append((parts[index].start(), parts[index].end(), f"{bound - water:.9g}"))
        if self.editable_starts and list(map(list, starts)) != self.starts:
            if len(starts) == len(self.start_fields):
                for (_, _, ix, iz), (x, z) in zip(self.start_fields, starts):
                    replacements.extend((parts[i].start(), parts[i].end(), str(v)) for i, v in ((ix, x), (iz, z)))
            else:
                teams = []
                for i, (x, z) in enumerate(starts):
                    if i < len(self.start_fields):
                        begin, end, ix, iz = self.start_fields[i]
                        team_text = self.text[parts[begin].start():parts[end].end()]
                        for index, value in sorted(((ix, x), (iz, z)), reverse=True):
                            offset = parts[begin].start()
                            team_text = team_text[:parts[index].start() - offset] + str(value) + team_text[parts[index].end() - offset:]
                    else:
                        team_text = f"{{ startPos = {{ x = {x}, z = {z} }} }}"
                    teams.append(f"  [{i}] = {team_text},")
                table = "{\n" + "\n".join(teams) + "\n}"
                if self.teams is None:
                    pos = parts[self.root].end()
                    replacements.append((pos, pos, f"\n  teams = {table},\n"))
                else:
                    end = closing(parts, self.teams)
                    replacements.append((parts[self.teams].start(), parts[end].end(), table))
        text = self.text
        for left, right, value in sorted(replacements, reverse=True):
            text = text[:left] + value + text[right:]
        if dynamic_wind:
            entries = ", ".join(f"{key.lower()} = {value}" for key, value in wind.items())
            text = (f"local barEditorWind = {{ {entries} }}\nlocal result = (function(...)\n{text}\nend)(...)\n"
                    "if type(result.atmosphere) ~= 'table' then result.atmosphere = {} end\n"
                    "for key in pairs(result.atmosphere) do\n"
                    "  if type(key) == 'string' and barEditorWind[key:lower()] ~= nil then result.atmosphere[key] = nil end\n"
                    "end\n"
                    "for key, value in pairs(barEditorWind) do result.atmosphere[key] = value end\nreturn result\n")
        return text.encode("utf-8", errors="surrogateescape")


def zip_entries(seven_zip, archive):
    result = subprocess.run([seven_zip, "l", "-slt", "-sccUTF-8", "--", archive],
                            capture_output=True, check=True, timeout=30)
    listing = result.stdout.decode("utf-8").replace("\r\n", "\n")
    entries = {}
    for record in listing.split("\n----------\n", 1)[-1].split("\n\n"):
        values = dict(line.split(" = ", 1) for line in record.splitlines() if " = " in line)
        if "Size" not in values or values.get("Folder") == "+" or values.get("Attributes", "").startswith("D"):
            continue
        name = values["Path"].replace("\\", "/")
        path = PurePosixPath(name)
        if (path.is_absolute() or path.as_posix() != name or ".." in path.parts or
                any(c in name for c in ':*?<>|"') or any(part.endswith((" ", ".")) or part.startswith("@") or
                                                        PureWindowsPath(part).is_reserved() for part in path.parts) or
                any(ord(c) < 32 for c in name) or name.lower() in entries or
                any(values.get(field) for field in ("Symbolic Link", "Hard Link")) or
                " l" in values.get("Attributes", "")):
            raise ValueError(t("Das Archiv enthält einen ungültigen oder mehrdeutigen Dateipfad."))
        entries[name.lower()] = name, int(values["Size"])
    return entries


def extract_member(seven_zip, archive, member, target, limit):
    name, length = member
    if not 0 < length <= limit:
        raise ValueError(t('{0} überschreitet die unterstützte Dateigröße.', name))
    with target.open("wb") as file:
        subprocess.run([seven_zip, "e", "-so", "-spd", "--", archive, name],
                       stdout=file, stderr=subprocess.PIPE, check=True, timeout=90)
    if target.stat().st_size != length:
        raise ValueError(t('{0} konnte nicht vollständig gelesen werden.', name))


def archived_unit_speed(seven_zip, archive, member):
    if member and 0 < member[1] <= 64 * 1024:
        contents = subprocess.run([seven_zip, "e", "-so", "-spd", "--", archive, member[0]],
                                  capture_output=True, check=True, timeout=30).stdout
        return read_unit_speed(contents)
    return None


def imported_feature_types(seven_zip, archive, data, entries):
    names = {name.decode("ascii", errors="replace").lower() for name in read_features(data)[0]}
    files = [member for key, member in entries.items() if key.startswith("features/") and key.endswith(".lua")]
    placement = entries.get(FEATURE_PLACER_PATH)
    for member in [*([placement] if placement else []), *files[:64]]:
        name, size = member
        if not 0 < size <= 1024 * 1024:
            continue
        source = subprocess.run([seven_zip, "e", "-so", "-spd", "--", archive, name],
                                capture_output=True, check=True, timeout=30).stdout
        parts = tokens(source.decode("utf-8-sig", errors="replace"))
        for i, part in enumerate(parts):
            if part[0] != "{" or i < 2 or parts[i - 1][0] != "=":
                continue
            key = parts[i - 2][0]
            if key == "]" and i >= 5 and parts[i - 4][0] == "[":
                key = (read_lua_string(parts[i - 3][0]) or "")
            try:
                if member == placement:
                    if key.lower() == "objectlist":
                        for item in range(i + 1, closing(parts, i)):
                            if parts[item][0].lower() == "name" and parts[item + 1][0] == "=":
                                names.add((read_lua_string(parts[item + 2][0]) or "").lower())
                        break
                elif any(field in ("object", "geothermal") for field, _ in fields(parts, i, closing(parts, i))):
                    if i >= 3 and parts[i - 3][0].lower() == "local":
                        continue
                    names.add(key.lower())
            except ValueError:
                continue
    return sorted(name for name in names if FEATURE_NAME.fullmatch(name))


@lru_cache(maxsize=32)
def cached_feature_types(seven_zip, cache):
    archive = cache / "source.sd7"
    return imported_feature_types(seven_zip, archive, (cache / "map.smf").read_bytes(), zip_entries(seven_zip, archive))


def featureplacer_operations(line):
    prefix = "local operations = "
    if not line.startswith(prefix):
        prefix = "local dx, dz, left, top, right, bottom = "
        if not line.startswith(prefix):
            return None
        dx, dz, *bounds = (int(value) for value in line[len(prefix):].split(","))
        if len(bounds) != 4:
            return None
        return [{"kind": "resize", "shift": (dx, dz), "bounds": bounds}]
    layout = json.loads(line[len(prefix):].replace("{", "[").replace("}", "]"))
    operations = []
    for mode, width, depth, *args in layout:
        limit = SIZE_UNIT * MAX_MAP_SIZE
        if not (0 < width <= limit and 0 < depth <= limit):
            raise ValueError("Invalid feature placement layout")
        op = {"size": (width, depth), "features": True}
        if mode == 0 and len(args) == 6:
            op.update(kind="resize", shift=args[:2], bounds=args[2:])
        elif mode == 1 and len(args) == 2 and all(axis in (-1, 0, 1) for axis in args):
            op.update(kind="mirror", axes=args)
        elif mode == 2 and len(args) == 2 and type(args[0]) is int and 5 <= args[0] <= 32 and 0 <= args[1] < args[0]:
            op.update(kind="ring", count=args[0], source=args[1])
        elif mode in (3, 4) and len(args) == 2 and math.isfinite(args[0]) and args[1] in (-1, 1):
            op.update(kind="axis" if mode == 3 else "point", angle=args[0], side=args[1])
        else:
            raise ValueError("Invalid feature placement operation")
        operations.append(op)
    return operations


@dataclass
class FeaturePlacerRow:
    name: str
    text: str
    spans: dict
    values: dict

    def at(self, x, z, heading):
        changes = []
        for field, value in (("x", x), ("z", z), ("rot", heading)):
            if self.values.get(field, 0) != value:
                start, end = self.spans.get(field, (1, 1))
                changes.append((start, end, str(value) if field in self.spans else f"rot = {value}, "))
        row = self.text
        for start, end, value in sorted(changes, reverse=True):
            row = row[:start] + value + row[end:]
        return row


@dataclass
class FeaturePlacerList:
    source: str
    bounds: tuple
    rows: list
    records: list
    wrappers: list
    editable: bool


def featureplacer_list(source):
    wrappers, operations = [], []
    editable = True
    while source.startswith(LUA_LAYOUT_PREFIX):
        body, found, suffix = source.rpartition(LUA_LAYOUT_SEPARATOR)
        if not found or not suffix.endswith(LUA_LAYOUT_RETURN):
            break
        if LUA_UNIT_GROUPS not in suffix:
            layout = featureplacer_operations(suffix.split("\n", 1)[0])
            if layout is None or suffix.count(LUA_OBJECT_GROUPS) != 1:
                editable = False
            else:
                operations.extend(reversed(layout))
        wrappers.append(suffix)
        source = body[len(LUA_LAYOUT_PREFIX):]

    parts = tokens(source)
    if not parts:
        return None
    head = [part[0] for part in parts[:4]]
    root = 1 if head[:2] == ["return", "{"] else 3 if len(head) == 4 and head[0] == "local" and head[2:] == ["=", "{"] else None
    if root is not None:
        tail = [part[0] for part in parts[closing(parts, root) + 1:] if part[0] != ";"]
        editable &= tail == ([] if root == 1 else ["return", head[1]])
    else:
        editable = False
    for i, part in enumerate(parts):
        if part[0] != "{" or i < 2 or parts[i - 1][0] != "=":
            continue
        key = parts[i - 2][0]
        if key == "]" and i >= 5 and parts[i - 4][0] == "[":
            key = read_lua_string(parts[i - 3][0]) or ""
        if key.lower() == "objectlist":
            break
    else:
        return None
    editable &= root is not None and dict(fields(parts, root, closing(parts, root))).get("objectlist") == i
    end = closing(parts, i)
    rows, records = [], []
    index = i + 1
    while index < end:
        if parts[index][0] == "{":
            last = closing(parts, index)
            try:
                placement = dict(fields(parts, index, last))
                value = placement["name"]
                name = (read_lua_string(parts[value][0]) or "").lower()
                if not FEATURE_NAME.fullmatch(name) or parts[value + 1][0] not in (",", ";", "}"):
                    raise ValueError("Computed feature name")
                x, z = (static_number(parts, placement[axis]) for axis in ("x", "z"))
                heading = 0
                if "rot" in placement:
                    rot = placement["rot"]
                    text = read_lua_string(parts[rot][0])
                    heading = number(text) if text is not None and parts[rot + 1][0] in (",", ";", "}") else static_number(parts, rot)
                start, finish = parts[index].start(), parts[last].end()
                spans = {key: (parts[placement[key]].start() - start, parts[placement[key]].end() - start)
                         for key in ("x", "z", "rot") if key in placement}
                records.append((len(rows), x, 0, z, heading, 1))
                rows.append(FeaturePlacerRow(name, source[start:finish], spans, {"x": x, "z": z, "rot": heading}))
            except (KeyError, ValueError):
                editable = False
            index = last
        elif parts[index][0] not in (",", ";"):
            editable = False
        index += 1
    records = transform_featureplacer_records(rows, records, reversed(operations))
    return FeaturePlacerList(source, (parts[i].end(), parts[end].start()), rows, records, wrappers, editable)


def transform_featureplacer_records(rows, records, operations):
    records = apply_feature_operations(records, operations)
    return [(kind, x, y, z, -1 if rows[kind].values["rot"] == -1 else heading, scale)
            for kind, x, y, z, heading, scale in records]


def visible_featureplacer_sources(layout, limits):
    width, depth = limits
    return {index for index, (_, x, _, z, heading, _) in enumerate(layout.records)
            if 0 <= x < width and 0 <= z < depth and math.isfinite(heading)}


def edited_featureplacer(source, placements, limits, operations):
    layout = featureplacer_list(source.decode("utf-8-sig", errors="surrogateescape"))
    if layout is None or not layout.editable:
        raise ValueError(t("Die FeaturePlacer-Objekte passen nicht zur importierten Karte."))
    editable = visible_featureplacer_sources(layout, limits)
    replacements = {}
    for source_index, x, z, rotation in placements:
        if source_index not in editable:
            raise ValueError(t("Die FeaturePlacer-Objekte passen nicht zur importierten Karte."))
        row, _, y, _, heading, scale = layout.records[source_index]
        if rotation != heading_degrees(heading):
            heading = (round(rotation * 65536 / 360) + 32768) % 65536 - 32768
        replacements.setdefault(source_index, []).append((row, x, y, z, heading, scale))

    if any(op["kind"] == "resize" or op["features"] for op in operations):
        remaining = [record for index, record in enumerate(layout.records) if index not in editable]
        records = [*transform_featureplacer_records(layout.rows, remaining, operations),
                   *(record for group in replacements.values() for record in group)]
    else:
        records = []
        for index, record in enumerate(layout.records):
            records.extend(replacements.get(index, ()) if index in editable else (record,))
        if records == layout.records:
            return source

    start, end = layout.bounds
    rows = (layout.rows[kind].at(x, z, heading) for kind, x, _, z, heading, _ in records)
    edited = layout.source[:start] + "\n" + ",\n".join(rows) + "\n" + layout.source[end:]
    # Existing wrappers still transform units and buildings. The object list is already in final map coordinates.
    for wrapper in reversed(layout.wrappers):
        edited = LUA_LAYOUT_PREFIX + edited + LUA_LAYOUT_SEPARATOR + wrapper.replace(LUA_OBJECT_GROUPS, LUA_UNIT_GROUPS)
    return edited.encode("utf-8", errors="surrogateescape")


def editable_feature_sources(names, records, limits):
    width, depth = limits
    names = [name.decode("ascii", errors="replace").lower() for name in names]
    return {index: names[kind] for index, (kind, x, _, z, heading, _) in enumerate(records)
            if 0 <= kind < len(names) and FEATURE_NAME.fullmatch(names[kind]) and
            0 <= x < width and 0 <= z < depth and math.isfinite(heading)}


def heading_degrees(heading):
    return (heading % 65536) * 360 / 65536


def imported_feature_placements(seven_zip, archive, data, entries, limits):
    names, records = read_features(data)
    placements = []
    for index, name in editable_feature_sources(names, records, limits).items():
        _, x, _, z, heading, _ = records[index]
        placements.append({"type": name, "x": x, "z": z, "rotation": heading_degrees(heading), "nativeSource": index})
    member = entries.get(FEATURE_PLACER_PATH)
    if member and 0 < member[1] <= 4 * 1024 * 1024:
        source = subprocess.run([seven_zip, "e", "-so", "-spd", "--", archive, member[0]],
                                capture_output=True, check=True, timeout=30).stdout
        try:
            layout = featureplacer_list(source.decode("utf-8-sig", errors="surrogateescape"))
            if layout:
                visible = visible_featureplacer_sources(layout, limits)
                for index, (kind, x, _, z, heading, _) in enumerate(layout.records):
                    if index in visible:
                        point = {"type": layout.rows[kind].name, "x": x, "z": z, "rotation": heading_degrees(heading)}
                        if layout.editable:
                            point["luaSource"] = index
                        placements.append(point)
        except (ValueError, TypeError, IndexError, OverflowError, RecursionError):
            # The editor previews literal placements and preserves scripts that compute them at runtime.
            pass
    return placements


@lru_cache(maxsize=32)
def cached_feature_placements(seven_zip, cache):
    archive = cache / "source.sd7"
    data = (cache / "map.smf").read_bytes()
    width, depth, *_ = read_smf(data)
    return imported_feature_placements(seven_zip, archive, data, zip_entries(seven_zip, archive),
                                       (width * HEIGHT_STEP, depth * HEIGHT_STEP))


def read_smf(data):
    if len(data) < SMF.size:
        raise ValueError(t("Der SMF-Header ist unvollständig."))
    magic, version, _, w, h, square, texels, tile, low, high, height, _, tiles, mini, metal, _, _ = SMF.unpack_from(data)
    max_cells = MAX_MAP_SIZE * SIZE_UNIT // HEIGHT_STEP
    if (magic, version, square, texels, tile) != (b"spring map file\0", 1, 8, 8, 32):
        raise ValueError(t("Dieses SMF-Format wird nicht unterstützt."))
    if not all(128 <= axis <= max_cells and axis % 128 == 0 for axis in (w, h)):
        raise ValueError(t('Der Editor unterstützt Karten bis {0} × {1}.', MAX_MAP_SIZE, MAX_MAP_SIZE))
    areas = [(height, 2 * (w + 1) * (h + 1)), (tiles, 8), (metal, w * h // 4)]
    if mini:
        areas.append((mini, 699048))
    if any(not SMF.size <= start <= len(data) - length for start, length in areas):
        raise ValueError(t("Das SMF enthält ungültige Rasterdaten."))
    return w, h, low, high, height, tiles, mini, metal


def tile_table(data, offset, width, depth):
    count, total = struct.unpack_from("<2i", data, offset)
    if not 1 <= count <= 32 or not 1 <= total <= MAX_TILE_COUNT:
        raise ValueError(t("Ungültige Anzahl SMT-Kacheln."))
    files = []
    start = offset + 8
    for _ in range(count):
        end = data.find(b"\0", start + 4, start + 1024)
        if end == -1:
            raise ValueError(t("Die SMF-Kacheltabelle ist unvollständig."))
        size = struct.unpack_from("<i", data, start)[0]
        name = data[start + 4:end].decode("utf-8").replace("\\", "/")
        if not 0 < size <= total:
            raise ValueError(t("Eine SMT-Datei hat eine ungültige Anzahl Kacheln."))
        files.append((name, size))
        start = end + 1
    length = width * depth // 16
    if sum(size for _, size in files) != total or start + length * 4 > len(data):
        raise ValueError(t("Die SMF-Kacheltabelle ist ungültig."))
    indices = list(struct.unpack_from(f"<{length}I", data, start))
    if max(indices) >= total:
        raise ValueError(t("Die SMF-Kacheltabelle verweist auf fehlende Kacheln."))
    return files, indices


def read_smt(data, count):
    expected = (b"spring tilefile\0", 1, count, 32, 1)
    if len(data) != SMT.size + count * TILE_BYTES or SMT.unpack_from(data) != expected:
        raise ValueError(t("Eine SMT-Datei ist unvollständig oder verwendet ein unbekanntes Format."))
    return memoryview(data)[SMT.size:]


@lru_cache(maxsize=8192)
def decode_block(block):
    return Image.frombytes("RGBA", (4, 4), block, "bcn", (1,)).convert("RGB").tobytes()


def native_diffuse(cache, cells=None, tile_order=None):
    data = (cache / "map.smf").read_bytes()
    w, h, _, _, _, table, _, _ = read_smf(data)
    files, indices = tile_table(data, table, w, h)
    buffers = load_tile_buffers(cache, files)
    if tile_order is not None:
        indices = [indices[index] for index in tile_order]
    if cells is not None:
        w, h = cells
    image = Image.new("RGB", (w * HEIGHT_STEP, h * HEIGHT_STEP))

    @lru_cache(maxsize=256)
    def tile(index):
        for buffer, (_, count) in zip(buffers, files):
            if index < count:
                offset = index * TILE_BYTES
                return Image.frombytes("RGBA", (32, 32), bytes(buffer[offset:offset + 512]), "bcn", (1,)).convert("RGB")
            index -= count

    columns = w // 4
    for i, index in enumerate(indices):
        image.paste(tile(index), (i % columns * 32, i // columns * 32))
    return image


def diffuse_preview(tile_data, indices, width, depth):
    pixels = bytearray(width * depth * 3)
    for i, index in enumerate(indices):
        end = (index + 1) * TILE_BYTES
        block = decode_block(bytes(tile_data[end - 8:end]))
        start = (i // (width // 4) * width + i % (width // 4)) * 12
        for row in range(4):
            pos = start + row * width * 3
            pixels[pos:pos + 12] = block[row * 12:row * 12 + 12]
    return Image.frombytes("RGB", (width, depth), bytes(pixels))


def metal_regions(raster, width, depth):
    """Keep broad deposits as raster data and expose discrete patches as markers."""
    visited = bytearray(len(raster))
    regions = {}
    for i, value in enumerate(raster):
        if not value or visited[i]:
            continue
        visited[i] = 1
        queue = deque([i])
        points = []
        while queue:
            index = queue.popleft()
            x, z = index % width, index // width
            points.append((x, z, raster[index]))
            for dx, dz in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                nx, nz = x + dx, z + dz
                n = nz * width + nx
                if 0 <= nx < width and 0 <= nz < depth and raster[n] and not visited[n]:
                    visited[n] = 1
                    queue.append(n)
        if len(points) > 256:
            continue
        weight = sum(v for _, _, v in points)
        cx = sum(x * v for x, _, v in points) / weight
        cz = sum(z * v for _, z, v in points) / weight
        x, z, _ = min(points, key=lambda p: (p[0] - cx) ** 2 + (p[1] - cz) ** 2)
        regions[(x, z)] = [(px - x, pz - z, v) for px, pz, v in points]
    return regions


def texture_library_bytes(recipes):
    error = t("Die Texturbibliothek der Karte ist ungültig.")
    if not isinstance(recipes, dict):
        raise ValueError(error)
    for key, entry in recipes.items():
        if (not TEXTURE_ENTRY_ID.fullmatch(key) or not isinstance(entry, dict) or
                not isinstance(entry.get("label"), str) or not 1 <= len(entry["label"]) <= 80 or
                not isinstance(entry.get("generator"), dict)):
            raise ValueError(error)
    encoded = json.dumps(recipes, ensure_ascii=True, separators=(",", ":"), allow_nan=False).encode("ascii")
    if len(encoded) > MAX_TEXTURE_LIBRARY_BYTES:
        raise ValueError(t("Die Texturbibliothek der Karte ist zu groß."))
    return encoded


def read_import(seven_zip, archive, cache):
    entries = zip_entries(seven_zip, archive)
    candidates = [member for key, member in entries.items() if key.endswith(".smf")]
    if len(candidates) != 1 or "mapinfo.lua" not in entries:
        raise ValueError(t("Die SD7-Datei braucht genau eine SMF-Karte und eine mapinfo.lua im Hauptordner."))
    member = candidates[0]
    extract_member(seven_zip, archive, member, cache / "map.smf", 32 * 1024 * 1024)
    extract_member(seven_zip, archive, entries["mapinfo.lua"], cache / "mapinfo.lua", 1024 * 1024)
    data = (cache / "map.smf").read_bytes()
    w, h, low, high, height, tile, _, metal = read_smf(data)
    info = MapInfo(cache / "mapinfo.lua", w * HEIGHT_STEP, h * HEIGHT_STEP)
    unit_speed = archived_unit_speed(seven_zip, archive, entries.get(UNIT_SPEED_GADGET))
    if TEXTURE_LIBRARY_MEMBER in entries:
        library = cache / "textures.json"
        temporary = cache / "texture-library-source"
        try:
            extract_member(seven_zip, archive, entries[TEXTURE_LIBRARY_MEMBER], temporary, MAX_TEXTURE_LIBRARY_BYTES)
            library.write_bytes(texture_library_bytes(json.loads(temporary.read_bytes())))
        except (ValueError, UnicodeError, RecursionError, subprocess.SubprocessError):
            # A damaged editor extension does not prevent opening a valid BAR map.
            pass
        finally:
            temporary.unlink(missing_ok=True)
    if DETAIL_MARKER in info.text and DETAIL_MASK in entries:
        detail_file = cache / "detail-source.png"
        extract_member(seven_zip, archive, entries[DETAIL_MASK], detail_file, MAX_DETAIL_MASK)
        with Image.open(detail_file, formats=["PNG"]) as image:
            if image.size != (w, h) or image.mode != "RGBA":
                raise ValueError(t("Die Detailtexturmaske passt nicht zum Kartenraster."))
            (cache / "details").write_bytes(image.tobytes())
        detail_file.unlink()
    low = info.overrides.get("minheight", (None, low))[1]
    high = info.overrides.get("maxheight", (None, high))[1]
    if not math.isfinite(low) or not math.isfinite(high) or low > high:
        raise ValueError(t("Die Höhenwerte der Karte sind ungültig."))
    tiles, indices = tile_table(data, tile, w, h)
    tile_files = []
    merged_tiles = bytearray()
    for i, (name, count) in enumerate(tiles):
        local = (PurePosixPath(member[0]).parent / name).as_posix().lower()
        tile_member = entries.get(local) or entries.get(name.lower())
        if tile_member is None or not tile_member[0].lower().endswith(".smt"):
            raise ValueError(t('Die referenzierte SMT-Datei {0} fehlt.', name))
        target = cache / f"tiles-{i}.smt"
        extract_member(seven_zip, archive, tile_member, target, MAX_TILE_FILE)
        merged_tiles.extend(read_smt(target.read_bytes(), count))
        tile_files.append(tile_member[0])
    diffuse_preview(merged_tiles, indices, w, h).save(cache / "diffuse.png")
    (cache / "heights").write_bytes(data[height:height + 2 * (w + 1) * (h + 1)])
    regions = metal_regions(data[metal:metal + w * h // 4], w // 2, h // 2)
    meta = {
        "name": info.name, "width": w * HEIGHT_STEP // SIZE_UNIT, "depth": h * HEIGHT_STEP // SIZE_UNIT,
        "shortName": info.text_values["shortName"] or "", "description": info.text_values["description"] or "",
        "author": info.text_values["author"] or "",
        "minHeight": low, "maxHeight": high, "editableHeights": low < high and not info.dynamic_height,
        "editableStarts": info.editable_starts, "starts": info.starts,
        "textureSource": [0, 0, 0, 0, w - 1, h - 1],
        "metalSpots": [[x * METAL_CELL + METAL_CELL // 2, z * METAL_CELL + METAL_CELL // 2] for x, z in regions],
        "mapResources": {**info.editor_map_resources(member[0]), UNIT_SPEED_FIELD: unit_speed or DEFAULT_UNIT_SPEED},
        "mexLayoutVersion": MEX_LAYOUT_VERSION,
        "importedFeatureTypes": imported_feature_types(seven_zip, archive, data, entries),
        "importedFeatureVersion": FEATURE_PLACEMENT_VERSION,
        "importedFeatures": imported_feature_placements(seven_zip, archive, data, entries, (w * HEIGHT_STEP, h * HEIGHT_STEP)),
        **metal_strength_metadata(regions.values()),
    }
    (cache / "map.json").write_text(json.dumps(meta), encoding="utf-8")
    assets = {"smf": member[0], "mapinfo": entries["mapinfo.lua"][0], "tileFiles": tile_files,
              "regions": [[x, z, points] for (x, z), points in regions.items()]}
    (cache / "assets.json").write_text(json.dumps(assets), encoding="utf-8")


def fallback_metal_profile():
    return [(x, z, 72) for x in range(-2, 3) for z in range(-2, 3) if x*x + z*z <= 5]


def metal_strength_metadata(regions):
    profiles = list(regions)
    strengths = [max(value for _, _, value in points) for points in profiles]
    return {"metalStrengths": strengths, "defaultSpotStrength": strengths[0] if strengths else 72,
            "metalProfiles": profiles, "defaultMetalProfile": profiles[0] if profiles else fallback_metal_profile()}


def edit_metal(raster, regions, spots, sources, width, depth, resize=None, flips=None, strengths=None):
    stride = width
    dx = dz = 0
    if resize:
        width, depth, source = resize
        dx, dz, x0, z0, x1, z1 = (value // 2 for value in source)
        retained = {point for point in regions if x0 <= point[0] < x1 and z0 <= point[1] < z1}
    else:
        retained = regions.keys()
    flips = [0] * len(spots) if flips is None else flips
    strengths = [None] * len(spots) if strengths is None else strengths
    kept = {source for (x, z), source, flip, strength in zip(spots, sources, flips, strengths)
            if strength is None and not flip and source in retained and source == (x - dx, z - dz)}
    for (x, z), points in regions.items():
        if (x, z) in kept:
            continue
        for ox, oz, _ in points:
            raster[(z + oz) * stride + x + ox] = 0
    if resize:
        target = bytearray(width * depth)
        for z in range(z0, z1):
            start = (z + dz) * width + x0 + dx
            target[start:start + x1 - x0] = raster[z * stride + x0:z * stride + x1]
        raster = target
    default = next(iter(regions.values()), fallback_metal_profile())
    for (x, z), source, flip, strength in zip(spots, sources, flips, strengths):
        if strength is None and not flip and source in kept and source == (x - dx, z - dz):
            continue
        points = regions.get(source, default)
        peak = max(value for _, _, value in points)
        strength = peak if strength is None else strength
        for ox, oz, value in points:
            nx, nz = x + (-ox if flip & 1 else ox), z + (-oz if flip & 2 else oz)
            if 0 <= nx < width and 0 <= nz < depth:
                index = nz * width + nx
                raster[index] = max(raster[index], (value * strength + peak // 2) // peak)
    return raster


def solid_block(rgb):
    r, g, b = rgb
    color = (round(r * 31 / 255) << 11) | (round(g * 63 / 255) << 5) | round(b * 31 / 255)
    return struct.pack("<HHI", color, color, 0)


def edit_tile(tile, original, painted):
    # Each editor texel covers 8 x 8 SMT texels. Keep the original compressed blocks
    # for untouched regions, including the original lower-resolution mip blocks.
    offset = 0
    for level in range(4):
        blocks = 8 >> level
        for z in range(blocks):
            for x in range(blocks):
                size = max(1, 4 // blocks)
                cx, cz = x * 4 // blocks, z * 4 // blocks
                cells = [dz * 4 + dx for dz in range(cz, cz + size) for dx in range(cx, cx + size)]
                if any(original[i] != painted[i] for i in cells):
                    rgb = tuple(sum(painted[i][channel] for i in cells) // len(cells) for channel in range(3))
                    tile[offset:offset + 8] = solid_block(rgb)
                offset += 8
    return tile


def edit_minimap(data, offset, original, painted):
    if not offset:
        return
    r, g, b = ImageChops.difference(original, painted).split()
    dirty = ImageChops.lighter(r, ImageChops.lighter(g, b)).point(lambda value: 255 if value else 0)
    for level in range(9):
        size = 1024 >> level
        changed = dirty.resize((size, size), Image.Resampling.BOX)
        bounds = changed.getbbox()
        if bounds:
            pixels = painted.resize((size, size), Image.Resampling.BOX).load()
            blocks = size // 4
            left, top, right, bottom = bounds
            for z in range(top // 4, (bottom + 3) // 4):
                for x in range(left // 4, (right + 3) // 4):
                    region = (x * 4, z * 4, x * 4 + 4, z * 4 + 4)
                    if changed.crop(region).getbbox():
                        rgb = [pixels[px, pz] for pz in range(region[1], region[3]) for px in range(region[0], region[2])]
                        start = offset + (z * blocks + x) * 8
                        data[start:start + 8] = solid_block(tuple(sum(c) // 16 for c in zip(*rgb)))
        offset += size * size // 2


def load_tile_buffers(cache, files):
    return [read_smt((cache / f"tiles-{i}.smt").read_bytes(), count) for i, (_, count) in enumerate(files)]


def encode_smt(count, tiles):
    return SMT.pack(b"spring tilefile\0", 1, count, 32, 1) + tiles


def edit_texture(data, cache, tile_files, w, h, tile_offset, minimap, texture, original=None, buffers=None):
    if original is None:
        with Image.open(cache / "diffuse.png") as image:
            original = image.copy()
    with original:
        painted = Image.frombytes("RGB", (w, h), texture)
        before, after = original.load(), painted.load()
        if original.tobytes() == texture:
            return None
        files, indices = tile_table(data, tile_offset, w, h)
        input_tiles = load_tile_buffers(cache, files) if buffers is None else buffers
        added = bytearray()
        total = sum(count for _, count in files)
        for i, old_index in enumerate(indices):
            x, z = i % (w // 4) * 4, i // (w // 4) * 4
            old = [before[x + dx, z + dz] for dz in range(4) for dx in range(4)]
            new = [after[x + dx, z + dz] for dz in range(4) for dx in range(4)]
            if old == new:
                continue
            index = old_index
            for source, (_, count) in zip(input_tiles, files):
                if index < count:
                    tile = bytearray(source[index * TILE_BYTES:(index + 1) * TILE_BYTES])
                    break
                index -= count
            indices[i] = total + len(added) // TILE_BYTES
            added.extend(edit_tile(tile, old, new))
        edit_minimap(data, minimap, original, painted)
    files[-1] = (files[-1][0], files[-1][1] + len(added) // TILE_BYTES)
    append_chunk(data, 60, encode_tiles(files, indices))
    return tile_files[-1], encode_smt(files[-1][1], bytes(input_tiles[-1]) + added)


REVERSED_BC1_ROW = bytes(
    ((value & 3) << 6) | ((value & 12) << 2) | ((value & 48) >> 2) | ((value & 192) >> 6)
    for value in range(256)
)


def flip_tile(tile, axes):
    result = bytearray()
    offset = 0
    for blocks in (8, 4, 2, 1):
        for z in range(blocks):
            sz = blocks - 1 - z if axes & 2 else z
            for x in range(blocks):
                sx = blocks - 1 - x if axes & 1 else x
                block = offset + (sz * blocks + sx) * 8
                result.extend(tile[block:block + 4])
                pixels = tile[block + 4:block + 8]
                if axes & 1:
                    pixels = pixels.translate(REVERSED_BC1_ROW)
                result.extend(pixels[::-1] if axes & 2 else pixels)
        offset += blocks * blocks * 8
    return result


def remap_texture_tiles(data, cache, w, h, mapping):
    base = (cache / "map.smf").read_bytes()
    old_w, old_h, _, _, _, offset, _, _ = read_smf(base)
    files, base_indices = tile_table(base, offset, old_w, old_h)
    buffers = load_tile_buffers(cache, files)
    originals = b"".join(buffers)
    extra = bytearray()
    variants = {}
    indices = []
    for value in mapping:
        position, axes = divmod(value, 4)
        index = base_indices[position]
        if axes:
            key = index, axes
            if key not in variants:
                variants[key] = (len(originals) + len(extra)) // TILE_BYTES
                start = index * TILE_BYTES
                extra.extend(flip_tile(originals[start:start + TILE_BYTES], axes))
            index = variants[key]
        indices.append(index)
    tile_offset = len(data)
    if extra:
        name, count = files[-1]
        files[-1] = (name, count + len(extra) // TILE_BYTES)
        buffers[-1] = bytes(buffers[-1]) + extra
    append_chunk(data, 60, encode_tiles(files, indices))
    preview = diffuse_preview(originals + extra, indices, w, h)
    updated_smt = encode_smt(files[-1][1], bytes(buffers[-1])) if extra else None
    return tile_offset, preview, buffers, updated_smt


def encode_tiles(files, indices):
    new_table = bytearray(struct.pack("<2i", len(files), sum(count for _, count in files)))
    for name, count in files:
        new_table.extend(struct.pack("<i", count) + name.encode("utf-8") + b"\0")
    new_table.extend(struct.pack(f"<{len(indices)}I", *indices))
    return new_table


def append_chunk(data, pointer, chunk):
    struct.pack_into("<i", data, pointer, len(data))
    data.extend(chunk)


def project_grid(values, stride, w, h, source, step):
    ox, oz, left, top, right, bottom = source
    columns = [max(left, min(right, x * step + ox)) // step for x in range(w // step)]
    rows = [max(top, min(bottom, z * step + oz)) // step * stride for z in range(h // step)]
    return [values[row + column] for row in rows for column in columns]


def transform_features(data, operations):
    if not struct.unpack_from("<i", data, FEATURE_POINTER)[0]:
        return
    names, records = read_features(data)
    write_features(data, names, apply_feature_operations(records, operations))


def edited_feature_records(data, placements, original_limits, operations):
    names, records = read_features(data)
    editable = editable_feature_sources(names, records, original_limits)
    replacements = {}
    for source, x, z, rotation in placements:
        if source not in editable:
            raise ValueError(t("Die SMF-Objekte passen nicht zur importierten Karte."))
        kind, _, y, _, heading, scale = records[source]
        if rotation != heading_degrees(heading):
            heading = (round(rotation * 65536 / 360) + 32768) % 65536 - 32768
        replacements.setdefault(source, []).append((kind, x, y, z, heading, scale))
    if not any(op["kind"] == "resize" or op["features"] for op in operations):
        result = []
        for index, record in enumerate(records):
            result.extend(replacements.get(index, ()) if index in editable else (record,))
        return names, result
    # Editable placements already use the final layout. Apply the archive operations to the remaining records.
    remaining = [record for index, record in enumerate(records) if index not in editable]
    return names, [*apply_feature_operations(remaining, operations),
                   *(record for group in replacements.values() for record in group)]


def apply_feature_operations(records, operations):
    for op in operations:
        if op["kind"] == "resize":
            dx, dz = op["shift"]
            x0, z0, x1, z1 = op["bounds"]
            records = [(kind, x + dx, y, z + dz, heading, scale)
                       for kind, x, y, z, heading, scale in records if x0 <= x < x1 and z0 <= z < z1]
        elif op["features"]:
            records = mirror_feature_records(records, op)
    return records


def mirror_feature_records(records, op):
    width, depth = op["size"]
    if op["kind"] in ("axis", "point"):
        nx, nz, xx, xz, zz = centered_mirror_axes(op)
        cx, cz, side = width / 2, depth / 2, op["side"]
        point = op["kind"] == "point"
        result = []
        for kind, x, y, z, heading, scale in records:
            dx, dz = x - cx, z - cz
            distance = (dx * nx + dz * nz) * side
            if distance < -1e-8 or (point and abs(distance) <= 1e-8 and (nz * dx - nx * dz) * side < 0):
                continue
            result.append((kind, x, y, z, heading, scale))
            rx, rz = cx + xx * dx + xz * dz, cz + xz * dx + zz * dz
            if not (0 <= rx <= width and 0 <= rz <= depth) or (abs(rx - x) < 1e-8 and abs(rz - z) < 1e-8):
                continue
            turn = heading + 32768 if point else round((.5 - op["angle"] / 180) * 65536) - heading
            result.append((kind, min(width - 1, rx), y, min(depth - 1, rz), (turn + 32768) % 65536 - 32768, scale))
        return result
    if op["kind"] == "ring":
        count, source = op["count"], op["source"]
        step = math.tau / count
        edge = -math.pi / 2 - step / 2
        cx, cz = width / 2, depth / 2
        rotations = [(math.cos(i * step), math.sin(i * step)) for i in range(count)]
        result = []
        for kind, x, y, z, heading, scale in records:
            dx, dz = x - cx, z - cz
            if not (dx or dz):
                result.append((kind, x, y, z, heading, scale))
                continue
            if int(((math.atan2(dz, dx) - edge) % math.tau) / step) != source:
                continue
            copies = [(cx + dx * cos - dz * sin, cz + dx * sin + dz * cos) for cos, sin in rotations]
            if all(0 <= nx < width and 0 <= nz < depth for nx, nz in copies):
                result.extend((kind, nx, y, nz, (heading - round(i * 65536 / count) + 32768) % 65536 - 32768, scale)
                              for i, (nx, nz) in enumerate(copies))
        return result
    axis_x, axis_z = op["axes"]
    result = []
    for kind, x, y, z, heading, scale in records:
        if (x - width / 2) * axis_x < 0 or (z - depth / 2) * axis_z < 0:
            continue
        for flip_z in (False, True) if axis_z and z != depth / 2 else (False,):
            for flip_x in (False, True) if axis_x and x != width / 2 else (False,):
                nx, nz = (width - x if flip_x else x), (depth - z if flip_z else z)
                nx = width - 1 if nx >= width else nx
                nz = depth - 1 if nz >= depth else nz
                angle = -heading if flip_x else heading
                if flip_z:
                    angle = 32768 - angle
                if flip_x or flip_z:
                    angle = (angle + 32768) % 65536 - 32768
                result.append((kind, nx, y, nz, angle, scale))
    return result


def resize_vegetation(data, old_w, old_h, w, h, source):
    cursor = SMF.size
    pointers = []
    known_headers = True
    count = struct.unpack_from("<i", data, 76)[0]
    if not 0 <= count <= (len(data) - cursor) // 8:
        raise ValueError(t("Die SMF-Erweiterungen sind ungültig."))
    for _ in range(count):
        length, kind = struct.unpack_from("<2i", data, cursor)
        if length < 8 or cursor + length > len(data):
            raise ValueError(t("Eine SMF-Erweiterung ist unvollständig."))
        if kind == 1 and length >= 12:
            offset = struct.unpack_from("<i", data, cursor + 8)[0]
            stride = old_w // 4
            end = offset + stride * (old_h // 4)
            if not SMF.size <= offset <= end <= len(data):
                raise ValueError(t("Die SMF-Vegetationskarte ist unvollständig."))
            append_chunk(data, cursor + 8, bytes(project_grid(data[offset:end], stride, w, h, source, 4)))
            pointers.append(cursor + 8)
        elif kind != 0:
            known_headers = False
        cursor += length
    return cursor, pointers, known_headers


def build_minimap(image):
    result = bytearray()
    for size in (256, 128, 64, 32, 16, 8, 4, 2, 1):
        for rgb in image.resize((size, size), Image.Resampling.BOX).getdata():
            result.extend(solid_block(rgb))
    return result


def resize_smf(data, cache, dims, heights, texture, metal_raster, operations, native_features=None):
    original_end = len(data)
    old_w, old_h, _, _, _, tile_offset, _, _ = read_smf(data)
    w, h, texture_source, _ = dims
    files, indices = tile_table(data, tile_offset, old_w, old_h)
    indices = project_grid(indices, old_w // 4, w, h, texture_source, 4)
    tile_data = b"".join(read_smt((cache / f"tiles-{i}.smt").read_bytes(), count)
                         for i, (_, count) in enumerate(files))
    original = diffuse_preview(tile_data, indices, w, h)
    del tile_data
    if texture is None:
        with Image.open(cache / "diffuse.png") as image:
            painted = project_texture(image, w, h, texture_source)
            texture = painted.tobytes()
    else:
        painted = Image.frombytes("RGB", (w, h), texture)
    type_offset = struct.unpack_from("<i", data, 56)[0]
    type_end = type_offset + old_w * old_h // 4
    if not SMF.size <= type_offset <= type_end <= len(data):
        raise ValueError(t("Die SMF-Geländetypen sind unvollständig."))
    terrain_types = bytes(project_grid(data[type_offset:type_end], old_w // 2, w, h, texture_source, 2))
    if native_features is None:
        transform_features(data, operations)
    else:
        write_features(data, *native_features)
    header_end, extra_pointers, known_headers = resize_vegetation(data, old_w, old_h, w, h, texture_source)
    struct.pack_into("<2i", data, 24, w, h)
    append_chunk(data, 52, heights)
    append_chunk(data, 56, terrain_types)
    tile_offset = len(data)
    append_chunk(data, 60, encode_tiles(files, indices))
    append_chunk(data, 64, build_minimap(painted))
    append_chunk(data, 68, metal_raster)
    if known_headers:
        # All active chunks were rebuilt. Drop their superseded copies before re-export.
        removed = original_end - header_end
        for field in [52, 56, 60, 64, 68, 72, *extra_pointers]:
            offset = struct.unpack_from("<i", data, field)[0]
            if offset >= original_end:
                struct.pack_into("<i", data, field, offset - removed)
        del data[header_end:original_end]
        tile_offset -= removed
    return tile_offset, texture, original


RING_PLACEMENT = b"""
local tau = 2 * math.pi
local atan2 = math.atan2 or math.atan
local function sectorOf(x, z, cx, cz, count)
  local step = tau / count
  local angle = atan2(z - cz, x - cx) + math.pi / 2 + step / 2
  return math.floor((angle % tau) / step)
end
local function rotatePoint(x, z, cx, cz, angle)
  local cos, sin = math.cos(angle), math.sin(angle)
  local dx, dz = x - cx, z - cz
  return cx + cos * dx - sin * dz, cz + sin * dx + cos * dz
end
local function centeredTransform(mode, width, depth, angle, side)
  local cx, cz = width / 2, depth / 2
  local radians = math.rad(angle)
  local nx, nz = -math.sin(radians), math.cos(radians)
  local function distance(x, z)
    return ((x - cx) * nx + (z - cz) * nz) * side
  end
  local function reflect(x, z)
    if mode == 4 then return width - x, depth - z end
    local offset = 2 * distance(x, z) * side
    return x - offset * nx, z - offset * nz
  end
  local function inSource(x, z)
    local d = distance(x, z)
    return d >= -1e-8 and (mode ~= 4 or math.abs(d) > 1e-8 or
      ((x - cx) * nz - (z - cz) * nx) * side >= 0)
  end
  return distance, reflect, inSource
end
"""

FEATURE_PLACEMENT = RING_PLACEMENT + b"""
local function copyPlacement(entry, x, z, flipX, flipZ, turn)
  local copy = {}
  for key, value in pairs(entry) do copy[key] = value end
  copy.x, copy.z = x, z
  local angle = tonumber(entry.rot) or 0
  if (flipX or flipZ or turn) and angle ~= -1 then
    if flipX then angle = -angle end
    if flipZ then angle = 32768 - angle end
    if turn then angle = angle - turn end
    copy.rot = (angle + 32768) % 65536 - 32768
  end
  return copy
end
for _, op in ipairs(operations) do
  local width, depth = op[2], op[3]
  local dx, dz, left, top, right, bottom = op[4], op[5], op[6], op[7], op[8], op[9]
  local _, reflect, inSource = centeredTransform(op[1], width, depth, dx, dz)
  for _, key in ipairs({"unitlist", "buildinglist", "objectlist"}) do
    local list = config[key]
    if type(list) == "table" then
      local kept = {}
      for _, entry in ipairs(list) do
        local x, z = entry.x, entry.z
        if type(x) ~= "number" or type(z) ~= "number" then
          kept[#kept + 1] = entry
        elseif op[1] == 0 then
          if x >= left and x < right and z >= top and z < bottom then
            kept[#kept + 1] = copyPlacement(entry, x + dx, z + dz)
          end
        elseif op[1] == 2 then
          local cx, cz = width / 2, depth / 2
          if x == cx and z == cz then
            kept[#kept + 1] = entry
          elseif sectorOf(x, z, cx, cz, dx) == dz then
            local copies = {}
            for i = 0, dx - 1 do
              local nx, nz = rotatePoint(x, z, cx, cz, i * tau / dx)
              if nx < 0 or nz < 0 or nx >= width or nz >= depth then break end
              copies[#copies + 1] = copyPlacement(entry, nx, nz, false, false, math.floor(i * 65536 / dx + .5))
            end
            if #copies == dx then
              for _, copy in ipairs(copies) do kept[#kept + 1] = copy end
            end
          end
        elseif op[1] >= 3 then
          if inSource(x, z) then
            kept[#kept + 1] = entry
            local nx, nz = reflect(x, z)
            if nx >= 0 and nx <= width and nz >= 0 and nz <= depth and
                (math.abs(nx - x) > 1e-8 or math.abs(nz - z) > 1e-8) then
              local turn = op[1] == 3 and -math.floor((.5 - dx / 180) * 65536 + .5) or nil
              kept[#kept + 1] = copyPlacement(entry, math.min(width - 1, nx), math.min(depth - 1, nz),
                true, op[1] == 4, turn)
            end
          end
        elseif (x - width / 2) * dx >= 0 and (z - depth / 2) * dz >= 0 then
          local maxX = dx ~= 0 and x ~= width / 2 and 1 or 0
          local maxZ = dz ~= 0 and z ~= depth / 2 and 1 or 0
          for flipZ = 0, maxZ do
            for flipX = 0, maxX do
              local nx = flipX == 1 and (x == 0 and width - 1 or width - x) or x
              local nz = flipZ == 1 and (z == 0 and depth - 1 or depth - z) or z
              kept[#kept + 1] = copyPlacement(entry, nx, nz, flipX == 1, flipZ == 1)
            end
          end
        end
      end
      config[key] = kept
    end
  end
end
"""

START_BOXES = RING_PLACEMENT + b"""
local function clipLine(polygon, distance)
  local result = {}
  local previous = polygon[#polygon]
  if not previous then return result end
  local previousDistance = distance(previous)
  local inside = previousDistance >= 0
  for _, point in ipairs(polygon) do
    local nextDistance = distance(point)
    local nextInside = nextDistance >= 0
    if nextInside ~= inside then
      local ratio = previousDistance / (previousDistance - nextDistance)
      result[#result + 1] = {previous[1] + (point[1] - previous[1]) * ratio,
                            previous[2] + (point[2] - previous[2]) * ratio}
    end
    if nextInside then result[#result + 1] = point end
    previous, previousDistance, inside = point, nextDistance, nextInside
  end
  return result
end
local function clip(polygon, axis, edge, side)
  return clipLine(polygon, function(p) return (p[axis] - edge) * side end)
end
local function area(polygon)
  local sum, previous = 0, polygon[#polygon]
  for _, point in ipairs(polygon) do
    sum = sum + previous[1] * point[2] - point[1] * previous[2]
    previous = point
  end
  return math.abs(sum)
end
local function clipBox(box, left, top, right, bottom)
  local polygons, points = {}, {}
  for _, polygon in ipairs(box.boxes) do
    if #polygon == 2 then
      local a, b = polygon[1], polygon[2]
      polygon = {a, {b[1], a[2]}, b, {a[1], b[2]}}
    end
    local clipped = clip(clip(clip(clip(polygon, 1, left, 1), 1, right, -1), 2, top, 1), 2, bottom, -1)
    if #clipped >= 3 and area(clipped) > 0 then polygons[#polygons + 1] = clipped end
  end
  for _, point in ipairs(box.startpoints or {}) do
    if point[1] >= left and point[1] < right and point[2] >= top and point[2] < bottom then
      points[#points + 1] = point
    end
  end
  return polygons, points
end
local function interiorPoint(poly)
  local low, high = poly[1][2], poly[1][2]
  for _, p in ipairs(poly) do
    low, high = math.min(low, p[2]), math.max(high, p[2])
  end
  local z = (low + high) / 2
  local crossings, prev = {}, poly[#poly]
  for _, p in ipairs(poly) do
    if (p[2] > z) ~= (prev[2] > z) then
      crossings[#crossings + 1] = prev[1] + (p[1] - prev[1]) * (z - prev[2]) / (p[2] - prev[2])
    end
    prev = p
  end
  table.sort(crossings)
  local best = 0
  local point = poly[1]
  for i = 1, #crossings - 1, 2 do
    local span = crossings[i + 1] - crossings[i]
    if span > best then
      best = span
      point = {(crossings[i] + crossings[i + 1]) / 2, z}
    end
  end
  return point
end
local function mappedBox(box, polygons, points, transform, reverse)
  local copy = {}
  for key, value in pairs(box) do copy[key] = value end
  copy.boxes, copy.startpoints = {}, {}
  for i, polygon in ipairs(polygons) do
    local mapped = {}
    for j, p in ipairs(polygon) do mapped[reverse and (#polygon + 1 - j) or j] = transform(p) end
    copy.boxes[i] = mapped
  end
  for i, p in ipairs(points) do copy.startpoints[i] = transform(p) end
  if #copy.startpoints == 0 then copy.startpoints[1] = interiorPoint(copy.boxes[1]) end
  return copy
end
local function clipBoxToLimits(box, limits)
  local polygons, points = {}, {}
  for _, poly in ipairs(box.boxes) do
    if #poly == 2 then
      local p, q = poly[1], poly[2]
      poly = {p, {q[1], p[2]}, q, {p[1], q[2]}}
    end
    for _, distance in ipairs(limits) do poly = clipLine(poly, distance) end
    if #poly >= 3 and area(poly) > 1e-6 then polygons[#polygons + 1] = poly end
  end
  for _, p in ipairs(box.startpoints or {}) do
    local inside = true
    for _, distance in ipairs(limits) do
      if distance(p) < 0 then inside = false break end
    end
    if inside then points[#points + 1] = p end
  end
  return polygons, points
end
local function ringBox(box, width, depth, count, source)
  local cx, cz = width / 2, depth / 2
  local step = tau / count
  local a = -math.pi / 2 + (source - .5) * step
  local b = a + step
  local ax, az, bx, bz = math.cos(a), math.sin(a), math.cos(b), math.sin(b)
  local limits = {
    function(p) return ax * (p[2] - cz) - az * (p[1] - cx) end,
    function(p) return bz * (p[1] - cx) - bx * (p[2] - cz) end,
  }
  for i = 0, count - 1 do
    local angle = i * step
    local cos, sin = math.cos(angle), math.sin(angle)
    local function x(p) return cx + (p[1] - cx) * cos - (p[2] - cz) * sin end
    local function z(p) return cz + (p[1] - cx) * sin + (p[2] - cz) * cos end
    limits[#limits + 1] = x
    limits[#limits + 1] = function(p) return width - x(p) end
    limits[#limits + 1] = z
    limits[#limits + 1] = function(p) return depth - z(p) end
  end
  return clipBoxToLimits(box, limits)
end
for _, op in ipairs(operations) do
  local width, depth, dx, dz = op[2], op[3], op[4], op[5]
  if op[1] == 0 then
    for key, box in pairs(config) do
      if type(box) == "table" and type(box.boxes) == "table" then
        local polygons, points = clipBox(box, op[6], op[7], op[8], op[9])
        if #polygons == 0 then
          local p = (box.startpoints or {})[1] or {width / 2 - dx, depth / 2 - dz}
          local x = math.max(64, math.min(width - 64, p[1] + dx)) - dx
          local z = math.max(64, math.min(depth - 64, p[2] + dz)) - dz
          polygons[1] = {{x-64,z-64}, {x+64,z-64}, {x+64,z+64}, {x-64,z+64}}
          points[1] = {x, z}
        end
        config[key] = mappedBox(box, polygons, points, function(p) return {p[1] + dx, p[2] + dz} end)
      end
    end
  else
    local keys, sources = {}, {}
    for key, box in pairs(config) do
      if type(key) == "number" and type(box) == "table" and type(box.boxes) == "table" then keys[#keys + 1] = key end
    end
    table.sort(keys)
    local left, top = dx == 1 and width / 2 or 0, dz == 1 and depth / 2 or 0
    local right, bottom = dx == -1 and width / 2 or width, dz == -1 and depth / 2 or depth
    local distance, reflect = centeredTransform(op[1], width, depth, dx, dz)
    local function reflectX(p) local x = reflect(p[1], p[2]); return x end
    local function reflectZ(p) local _, z = reflect(p[1], p[2]); return z end
    local limits = {
      function(p) return distance(p[1], p[2]) end, reflectX, reflectZ,
      function(p) return width - reflectX(p) end, function(p) return depth - reflectZ(p) end,
    }
    for _, key in ipairs(keys) do
      local polygons, points
      if op[1] == 2 then
        polygons, points = ringBox(config[key], width, depth, dx, dz)
      elseif op[1] >= 3 then
        polygons, points = clipBoxToLimits(config[key], limits)
      else
        polygons, points = clipBox(config[key], left, top, right, bottom)
      end
      if #polygons > 0 then sources[#sources + 1] = {config[key], polygons, points} end
    end
    if #sources > 0 then
      for _, key in ipairs(keys) do config[key] = nil end
      local key = keys[1]
      if op[1] == 2 then
        for i = 0, dx - 1 do
          for _, source in ipairs(sources) do
            config[key] = mappedBox(source[1], source[2], source[3], function(p)
              local x, z = rotatePoint(p[1], p[2], width / 2, depth / 2, i * tau / dx)
              return {math.max(0, math.min(width, x)), math.max(0, math.min(depth, z))}
            end)
            key = key + 1
          end
        end
      elseif op[1] >= 3 then
        for i = 0, 1 do
          for _, source in ipairs(sources) do
            config[key] = mappedBox(source[1], source[2], source[3], function(p)
              if i == 0 then return p end
              local x, z = reflect(p[1], p[2])
              return {math.max(0, math.min(width, x)), math.max(0, math.min(depth, z))}
            end, i == 1 and op[1] == 3)
            key = key + 1
          end
        end
      else
        for flipZ = 0, (dz ~= 0 and 1 or 0) do
          for flipX = 0, (dx ~= 0 and 1 or 0) do
            for _, source in ipairs(sources) do
              config[key] = mappedBox(source[1], source[2], source[3], function(p)
                return {flipX == 1 and width - p[1] or p[1], flipZ == 1 and depth - p[2] or p[2]}
              end, flipX ~= flipZ)
              key = key + 1
            end
          end
        end
      end
    end
  end
end
"""


def transform_lua_assets(seven_zip, archive, output, operations, *, lua_features=None, original_limits=None):
    entries = zip_entries(seven_zip, archive)
    rules = {
        FEATURE_PLACER_PATH: ("features", FEATURE_PLACEMENT),
        "mapconfig/map_startboxes.lua": ("startBoxes", START_BOXES),
    }
    scripts = {}
    for key, (option, transform) in rules.items():
        rows = []
        for op in operations:
            if op["kind"] == "resize":
                rows.append([0, *op["size"], *op["shift"], *op["bounds"]])
            elif op[option]:
                kind = op["kind"]
                if kind in ("axis", "point"):
                    rows.append([3 if kind == "axis" else 4, *op["size"], op["angle"], op["side"]])
                elif kind == "ring":
                    rows.append([2, *op["size"], op["count"], op["source"]])
                else:
                    rows.append([1, *op["size"], *op["axes"]])
        editing_objects = key == FEATURE_PLACER_PATH and lua_features is not None
        if key in entries and (rows or editing_objects):
            target = output / "original-config.lua"
            extract_member(seven_zip, archive, entries[key], target, 4 * 1024 * 1024)
            original = target.read_bytes()
            if editing_objects:
                edited = edited_featureplacer(original, lua_features, original_limits, operations)
                transform = transform.replace(LUA_OBJECT_GROUPS.encode("ascii"), LUA_UNIT_GROUPS.encode("ascii"))
            else:
                edited = original
            if rows:
                steps = ", ".join("{" + ", ".join(map(str, row)) + "}" for row in rows)
                layout = ("local operations = {" + steps + "}\n").encode("ascii")
                edited = (LUA_LAYOUT_PREFIX.encode("ascii") + edited.removeprefix(b"\xef\xbb\xbf") +
                          LUA_LAYOUT_SEPARATOR.encode("ascii") + layout + transform + LUA_LAYOUT_RETURN.encode("ascii"))
            if edited != original:
                scripts[entries[key][0]] = edited
        elif editing_objects:
            raise ValueError(t("Die FeaturePlacer-Objekte passen nicht zur importierten Karte."))
    return scripts


def write_import(seven_zip, cache, output, revision, starts, spots, sources, heights, texture, water, *,
                 height_range=None, resize=None, metal_flips=None, texture_tiles=None, placement_ops=None, map_text=None,
                 metal_strengths=None, map_resources=None, features=(), compiled_texture=None, detail_mask=None,
                 texture_library=None, native_features=None, lua_features=None):
    assets = json.loads((cache / "assets.json").read_text(encoding="utf-8"))
    data = bytearray((cache / "map.smf").read_bytes())
    w, h, low, high, height, tiles, minimap, metal = read_smf(data)
    original_limits = (w * HEIGHT_STEP, h * HEIGHT_STEP)
    operations = placement_ops or []
    if resize and not placement_ops:
        new_w, new_h, _, source = resize
        dx, dz, *bounds = (value * HEIGHT_STEP for value in (source or (0, 0, 0, 0, w, h)))
        operations = [{"kind": "resize", "size": [new_w * HEIGHT_STEP, new_h * HEIGHT_STEP],
                       "shift": [dx, dz], "bounds": bounds}]
    if native_features is not None:
        native_features = edited_feature_records(data, native_features, original_limits, operations)
    info = MapInfo(cache / "mapinfo.lua", w * HEIGHT_STEP, h * HEIGHT_STEP)
    legacy_mex_layout = info.has_legacy_editor_mex_layout(assets["smf"])
    if legacy_mex_layout:
        map_resources = {"extractorRadius": DEFAULT_EXTRACTOR_RADIUS, **(map_resources or {})}
    regions = {(x, z): points for x, z, points in assets["regions"]}
    spots = [(x // METAL_CELL, z // METAL_CELL) for x, z in spots]
    sources = [None if source is None else tuple(axis // METAL_CELL for axis in source) for source in sources]
    if any(source not in regions for source in sources if source is not None):
        raise ValueError(t("Der Export verweist auf einen unbekannten Metallspot."))
    if heights is not None and not resize:
        data[height:height + len(heights)] = heights
    if height_range or water:
        low, high = height_range or (low, high)
        struct.pack_into("<2f", data, 44, low - water, high - water)
    metal_end = metal + w * h // 4
    if resize:
        new_w, new_h, _, content = resize
        content = content or (0, 0, 0, 0, w, h)
        metal_raster = edit_metal(data[metal:metal_end], regions, spots, sources, w // 2, h // 2,
                                resize=(new_w // 2, new_h // 2, content), flips=metal_flips, strengths=metal_strengths)
        tiles, texture, original = resize_smf(data, cache, resize, heights, texture, metal_raster, operations, native_features)
        w, h, minimap = new_w, new_h, 0
    else:
        data[metal:metal_end] = edit_metal(data[metal:metal_end], regions, spots, sources, w // 2, h // 2,
                                         flips=metal_flips, strengths=metal_strengths)
        original = None
        if native_features is not None:
            write_features(data, *native_features)
        elif any(op["kind"] == "resize" or op["features"] for op in operations):
            transform_features(data, operations)
    add_features(data, features)
    # Distinguish the edited map from the original in Recoil's map data.
    struct.pack_into("<I", data, 20, int(revision[:8], 16))
    settings = info.edited(revision, starts, water, height_range, map_text, map_resources)
    if legacy_mex_layout:
        settings = (MEX_LAYOUT_MARKER + "\n").encode("ascii") + settings
    updated = {assets["smf"]: data, assets["mapinfo"]: settings}
    if texture_library is not None:
        updated[TEXTURE_LIBRARY_MEMBER] = texture_library
    if detail_mask is not None:
        updated.update(detail_assets(detail_mask, (w, h)))
        updated[assets["mapinfo"]] = with_detail_settings(settings.decode("utf-8", errors="surrogateescape")).encode(
            "utf-8", errors="surrogateescape")
    buffers = None
    if compiled_texture is not None:
        compiled_smf, compiled_smt = compiled_texture
        terrain = compiled_smf.read_bytes()
        cw, ch, _, _, _, table, mini, _ = read_smf(terrain)
        if (cw, ch) != (w, h) or not mini:
            raise ValueError(t("Die hochaufgelöste Textur passt nicht zum Kartenraster."))
        files, indices = tile_table(terrain, table, w, h)
        if len(files) != 1:
            raise ValueError(t("Der Compiler hat eine unerwartete Kacheltabelle erzeugt."))
        name = f"editor_diffuse_{revision}.smt"
        append_chunk(data, 60, encode_tiles([(name, files[0][1])], indices))
        append_chunk(data, 64, terrain[mini:mini + 699048])
        updated[PurePosixPath(assets["smf"]).with_name(name).as_posix()] = compiled_smt.read_bytes()
    elif texture_tiles is not None:
        tiles, original, buffers, updated_smt = remap_texture_tiles(data, cache, w, h, texture_tiles)
        if updated_smt is not None:
            updated[assets["tileFiles"][-1]] = updated_smt
        append_chunk(data, 64, build_minimap(Image.frombytes("RGB", (w, h), texture)))
        minimap = 0
    if texture is not None and compiled_texture is None:
        change = edit_texture(data, cache, assets["tileFiles"], w, h, tiles, minimap, texture, original, buffers)
        if change:
            updated[change[0]] = change[1]
    if operations or lua_features is not None:
        updated.update(transform_lua_assets(seven_zip, cache / "source.sd7", output, operations,
                                            lua_features=lua_features, original_limits=original_limits))
    source_archive = cache / "source.sd7"
    speed = (map_resources or {}).get(UNIT_SPEED_FIELD)
    remove_speed = None
    if speed is not None:
        member = zip_entries(seven_zip, source_archive).get(UNIT_SPEED_GADGET)
        if member and archived_unit_speed(seven_zip, source_archive, member) is None:
            raise ValueError(t("Die Karte enthält bereits ein anderes Skript mit dem Dateinamen des Geschwindigkeitsreglers."))
        if speed != DEFAULT_UNIT_SPEED:
            updated[member[0] if member else UNIT_SPEED_GADGET] = unit_speed_gadget(speed)
        elif member:
            remove_speed = member[0]
    package = output / "changes"
    for name, contents in updated.items():
        target = package / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(contents)
    archive = output / f"bar_edit_{revision}.sd7"
    shutil.copyfile(source_archive, archive)
    if remove_speed:
        subprocess.run([seven_zip, "d", "-bd", "-bso0", "-spd", archive, "--", remove_speed],
                       check=True, timeout=180)
    # Add replaces the named entries regardless of their original timestamps.
    subprocess.run([seven_zip, "a", "-t7z", "-mx=3", "-bd", "-bso0",
                    archive, "--", *updated], cwd=package, check=True, timeout=180)
    subprocess.run([seven_zip, "t", "-bso0", archive], check=True, timeout=120)
    return archive


def save_upload(stream, length, target):
    digest = hashlib.sha256()
    with target.open("wb") as file:
        while length:
            data = stream.read(min(1024 * 1024, length))
            if not data:
                raise ValueError(t("Die SD7-Datei wurde nicht vollständig übertragen."))
            if file.tell() == 0 and not data.startswith(b"7z\xbc\xaf\x27\x1c"):
                raise ValueError(t("Die Datei ist kein SD7-Archiv."))
            digest.update(data)
            file.write(data)
            length -= len(data)
    return digest.hexdigest()
