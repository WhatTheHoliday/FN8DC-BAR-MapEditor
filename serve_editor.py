"""Serve the Kiesbecken editor on the local Windows computer."""

from editor_locale import cookie_language, editor_language, translate as t

import argparse
from base64 import b64decode
from binascii import Error as Base64Error
from functools import cached_property, lru_cache, partial
from hashlib import sha256
from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
import math
from pathlib import Path
import re
import shutil
import socket
import struct
import subprocess
from tempfile import TemporaryDirectory, TemporaryFile
from threading import Lock
from time import monotonic, sleep
import webbrowser
from PIL import Image

from archive_tool import ArchiveToolError, resolve_seven_zip
from export_test_map import (
    BASE_TEXTURE, DEFAULT_COMPILER, DEFAULT_DATA, DEFAULT_EXTRACTOR_RADIUS, DEFAULT_MAX_METAL, DEFAULT_MAX_WIND, DEFAULT_MIN_WIND,
    DEFAULT_MAP_AUTHOR, HEIGHT_CELLS, HEIGHT_STEP, MAP_DESCRIPTION, MAP_NAME, MAP_STEM,
    LEGACY_EXTRACTOR_RADIUS, LEGACY_MAX_HEIGHT, MAX_HEIGHT, MAX_MAP_SIZE,
    METAL_CELL, METAL_INTENSITY, METAL_SPOTS, MEX_LAYOUT_VERSION, MIN_HEIGHT, ROOT,
    SIZE, SIZE_UNIT, STARTS, compile_diffuse, default_metal_profile, export_map, make_terrain,
)
from feature_previews import preview_model, preview_texture
from movement_profiles import movement_catalog
from import_sd7 import (MAX_ARCHIVE, MAX_TEXTURE_LIBRARY_BYTES, MapInfo, cached_feature_placements, cached_feature_types, metal_strength_metadata,
                        native_diffuse, read_import, read_smf, save_upload, texture_library_bytes, write_import)
from map_detail import (BASE_GRAIN_SIZE, CUSTOM_DETAIL_SIZE, DEFAULT_CUSTOM_DETAIL_PERIOD, DEFAULT_CUSTOM_DETAIL_STRENGTH,
                        MAX_CUSTOM_DETAIL_PERIOD, MAX_CUSTOM_DETAIL_STRENGTH, apply_base_grain, bake_custom_detail, detail_pixels, detail_sources, detail_tiles)
from map_diffuse import (GROUND_PAINT_BYTES, GROUND_PAINT_TILE, MAX_MAP_IMAGE_BYTES, compose_map_image,
                         composite_automatic_paint, composite_ground_paint,
                         paint_diffuse, remap_diffuse_tiles, transform_diffuse, valid_centered_mirror, valid_ring, validate_projection)
from map_features import (BAR_FEATURE_NAMES, FEATURE_LIMIT, FEATURE_PLACEMENT_VERSION, bar_features, catalog_group,
                          parse_feature_edits, parse_features)
from map_preview import install_lobby_preview
from map_text import parse_map_text, valid_map_text
from map_unit_speed import DEFAULT_UNIT_SPEED, UNIT_SPEED_FIELD, valid_unit_speed


def find_three():
    try:
        lockfile = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))
        version = lockfile["packages"]["node_modules/three"]["version"]
    except (OSError, ValueError, KeyError, TypeError):
        return None
    if not isinstance(version, str) or not re.fullmatch(r"\d+\.\d+\.\d+", version):
        return None
    candidates = (ROOT / "node_modules" / "three", ROOT / ".tools" / "editor-runtime" / f"three-{version}")
    for folder in candidates:
        if not (folder / "build" / "three.module.js").is_file():
            continue
        try:
            package = json.loads((folder / "package.json").read_text(encoding="utf-8"))
            if package["version"] == version:
                return folder
        except (OSError, ValueError, KeyError, TypeError):
            continue
    return None


WEB = ROOT / "web"
THREE_INSTALLATION = find_three()
THREE = THREE_INSTALLATION or ROOT / "node_modules" / "three"
IMPORTS = ROOT / "build" / "imports"
EDITOR_SETTINGS = ROOT / "build" / "editor-settings.json"
SERVER_STATE = ROOT / "build" / "editor-servers"
SERVER_INFO = "/api/editor-server"
SERVER_STOP_TIMEOUT = 180

MAX_RASTER_EDGE = MAX_MAP_SIZE * SIZE_UNIT // HEIGHT_STEP
MAX_RASTER_AREA = MAX_RASTER_EDGE ** 2


def base64_length(size):
    return 4 * ((size + 2) // 3)


# Allow the height, diffuse and detail rasters in addition to placement and layout data.
MAX_CUSTOM_DETAIL_BYTES = 16 * 1024 ** 2
MAX_AUTOMATIC_TILE_BYTES = 8192 ** 2 * 4 + 1024 ** 2
MAX_EXPORT_JSON = (8 * 1024 ** 2 + MAX_TEXTURE_LIBRARY_BYTES + base64_length(7 * MAX_RASTER_AREA) + base64_length(2 * (MAX_RASTER_EDGE + 1) ** 2)
                   + base64_length(3 * MAX_RASTER_AREA) + 2 * base64_length(4 * MAX_RASTER_AREA)
                   + base64_length(MAX_CUSTOM_DETAIL_BYTES) + base64_length(MAX_RASTER_AREA) + base64_length((2 * BASE_GRAIN_SIZE) ** 2))
MAX_IMAGE_EXPORT_JSON = MAX_EXPORT_JSON + 3 * base64_length(3 * MAX_RASTER_AREA) + base64_length(MAX_RASTER_AREA)
MAX_GROUND_PAINT_BYTES = 4 * (MAX_MAP_SIZE * SIZE_UNIT) ** 2

IMPORTED_ASSET = re.compile(r"/api/import/([a-f0-9]{64})/(map|heights|metal|details|diffuse\.png|diffuse-native\.png|textures\.json)")
FEATURE_PREVIEW = re.compile(r"/api/(?:import/([a-f0-9]{64})/)?feature/([a-z0-9_]{1,120})/(model\.s3o|texture\.png)")
RESOURCE_FIELDS = {"maxMetal": "max_metal", "extractorRadius": "extractor_radius", "minWind": "min_wind", "maxWind": "max_wind",
                   UNIT_SPEED_FIELD: "unit_speed_percent"}
RESOURCE_DEFAULTS = {"maxMetal": DEFAULT_MAX_METAL, "extractorRadius": DEFAULT_EXTRACTOR_RADIUS,
                     "minWind": DEFAULT_MIN_WIND, "maxWind": DEFAULT_MAX_WIND, UNIT_SPEED_FIELD: DEFAULT_UNIT_SPEED}
ASSETS = {
    "/": (WEB / "index.html", "text/html; charset=utf-8"),
    "/editor.css": (WEB / "editor.css", "text/css; charset=utf-8"),
    "/range-number.js": (WEB / "range-number.js", "text/javascript; charset=utf-8"),
    "/ground-paint.js": (WEB / "ground-paint.js", "text/javascript; charset=utf-8"),
    "/map-image-preview.js": (WEB / "map-image-preview.js", "text/javascript; charset=utf-8"),
    "/editor.js": (WEB / "editor.js", "text/javascript; charset=utf-8"),
    "/i18n.js": (WEB / "i18n.js", "text/javascript; charset=utf-8"),
    "/translations.json": (WEB / "translations.json", "application/json; charset=utf-8"),
    "/terrain.js": (WEB / "terrain.js", "text/javascript; charset=utf-8"),
    "/feature-models.js": (WEB / "feature-models.js", "text/javascript; charset=utf-8"),
    "/brush.js": (WEB / "brush.js", "text/javascript; charset=utf-8"),
    "/spline-worker.js": (WEB / "spline-worker.js", "text/javascript; charset=utf-8"),
    "/terrain-shapes.js": (WEB / "terrain-shapes.js", "text/javascript; charset=utf-8"),
    "/texture.js": (WEB / "texture.js", "text/javascript; charset=utf-8"),
    "/texture-creator.js": (WEB / "texture-creator.js", "text/javascript; charset=utf-8"),
    "/model-tool.js": (WEB / "model-tool.js", "text/javascript; charset=utf-8"),
    "/model-projection.js": (WEB / "model-projection.js", "text/javascript; charset=utf-8"),
    "/mex-check.js": (WEB / "mex-check.js", "text/javascript; charset=utf-8"),
    "/resize.js": (WEB / "resize.js", "text/javascript; charset=utf-8"),
    "/mirror.js": (WEB / "mirror.js", "text/javascript; charset=utf-8"),
    "/movement.js": (WEB / "movement.js", "text/javascript; charset=utf-8"),
    "/new-map.js": (WEB / "new-map.js", "text/javascript; charset=utf-8"),
    "/vendor/three.module.js": (THREE / "build/three.module.js", "text/javascript; charset=utf-8"),
    "/vendor/three.core.js": (THREE / "build/three.core.js", "text/javascript; charset=utf-8"),
    "/vendor/OrbitControls.js": (THREE / "examples/jsm/controls/OrbitControls.js", "text/javascript; charset=utf-8"),
    "/vendor/TransformControls.js": (THREE / "examples/jsm/controls/TransformControls.js", "text/javascript; charset=utf-8"),
    "/vendor/loaders/GLTFLoader.js": (THREE / "examples/jsm/loaders/GLTFLoader.js", "text/javascript; charset=utf-8"),
    "/vendor/loaders/OBJLoader.js": (THREE / "examples/jsm/loaders/OBJLoader.js", "text/javascript; charset=utf-8"),
    "/vendor/utils/BufferGeometryUtils.js": (THREE / "examples/jsm/utils/BufferGeometryUtils.js", "text/javascript; charset=utf-8"),
}
MAP_DATA = {
    "name": MAP_NAME, "shortName": "", "description": MAP_DESCRIPTION, "author": DEFAULT_MAP_AUTHOR,
    "size": SIZE, "worldSize": SIZE * SIZE_UNIT, "heightCells": HEIGHT_CELLS,
    "sizeUnit": SIZE_UNIT, "heightStep": HEIGHT_STEP, "maxSize": MAX_MAP_SIZE,
    "textureSource": BASE_TEXTURE,
    "minHeight": MIN_HEIGHT, "maxHeight": MAX_HEIGHT, "metalCell": METAL_CELL,
    "legacyMaxHeight": LEGACY_MAX_HEIGHT,
    "defaultMaxMetal": DEFAULT_MAX_METAL, "defaultExtractorRadius": DEFAULT_EXTRACTOR_RADIUS,
    "legacyExtractorRadius": LEGACY_EXTRACTOR_RADIUS, "mexLayoutVersion": MEX_LAYOUT_VERSION,
    "defaultMinWind": DEFAULT_MIN_WIND, "defaultMaxWind": DEFAULT_MAX_WIND,
    "mapResources": RESOURCE_DEFAULTS, "defaultSpotStrength": METAL_INTENSITY, "defaultMetalProfile": default_metal_profile(),
    "starts": STARTS, "maxStarts": 254, "metalSpots": METAL_SPOTS,
    "maxFeatures": FEATURE_LIMIT,
}


@lru_cache(maxsize=1)
def terrain_assets():
    heightmap, diffuse = make_terrain()
    texture = BytesIO()
    diffuse.save(texture, format="PNG")
    return heightmap.tobytes(), texture.getvalue()


def parse_spots(payload, limits):
    if not isinstance(payload.get("metalSpots"), list):
        raise ValueError(t("Die Metallspots fehlen oder haben ein ungültiges Format."))
    spots = set()
    for spot in payload["metalSpots"]:
        if not isinstance(spot, list) or len(spot) != 2 or any(
            type(axis) is not int or not 0 <= axis < limit or axis % METAL_CELL != METAL_CELL // 2
            for axis, limit in zip(spot, limits)
        ):
            raise ValueError(t("Metallspots müssen auf dem Metallraster innerhalb der Karte liegen."))
        point = tuple(spot)
        if point in spots:
            raise ValueError(t("Auf einem Rasterfeld kann nur ein Metallspot liegen."))
        spots.add(point)
    return sorted(spots)


def parse_metal_strengths(value, count):
    if value is None:
        return [None] * count
    if (not isinstance(value, list) or len(value) != count or
            any(entry is not None and (type(entry) is not int or not 0 <= entry <= 255) for entry in value)):
        raise ValueError(t("Die Metallstärke muss je Spot eine ganze Zahl von 0 bis 255 sein."))
    return value


def parse_raster(encoded, byte_count, error):
    if encoded is None:
        return None
    if not isinstance(encoded, str) or len(encoded) != 4 * ((byte_count + 2) // 3):
        raise ValueError(error)
    try:
        data = b64decode(encoded, validate=True)
    except (Base64Error, ValueError):
        raise ValueError(error) from None
    if len(data) != byte_count:
        raise ValueError(error)
    return data


def parse_heights(encoded, limits):
    if encoded is None and limits != (SIZE * SIZE_UNIT,) * 2:
        raise ValueError(t("Für diese Kartengröße fehlt das Höhenraster."))
    width, depth = (axis // HEIGHT_STEP + 1 for axis in limits)
    data = parse_raster(encoded, 2 * width * depth, t("Das Höhenraster ist ungültig."))
    return None if data is not None and data == terrain_assets()[0] else data


def parse_height_range(value, water_level):
    if value is None:
        return None
    error = t("Der Höhenbereich muss aus zwei aufsteigenden, im SMF darstellbaren Zahlen bestehen.")
    if not isinstance(value, list) or len(value) != 2 or any(type(axis) not in (int, float) for axis in value):
        raise ValueError(error)
    try:
        low, high = (float(axis) for axis in value)
        relative = struct.unpack("<2f", struct.pack("<2f", low - water_level, high - water_level))
    except OverflowError:
        raise ValueError(error) from None
    if not (-float("inf") < relative[0] < relative[1] < float("inf")):
        raise ValueError(error)
    return low, high


def parse_custom_detail(value, width, depth):
    if value is None:
        return None
    error = t("Die eigenen Detailtexturen sind ungültig.")
    tile_bytes = CUSTOM_DETAIL_SIZE ** 2
    if not isinstance(value, dict) or not isinstance(value.get("tiles"), list):
        raise ValueError(error)
    entries = value["tiles"]
    if not 1 <= len(entries) <= MAX_CUSTOM_DETAIL_BYTES // tile_bytes:
        raise ValueError(error)
    coverage = parse_raster(value.get("coverage"), 4 * width * depth, error)
    tiles = {}
    for pair in entries:
        if not isinstance(pair, list) or len(pair) not in (2, 4, 5):
            raise ValueError(error)
        tile_id, encoded = pair[:2]
        period, strength = pair[2:4] or (DEFAULT_CUSTOM_DETAIL_PERIOD, DEFAULT_CUSTOM_DETAIL_STRENGTH)
        rotation = pair[4] if len(pair) == 5 else 0
        if (type(tile_id) is not int or not 1 <= tile_id <= 65535 or tile_id in tiles
                or type(period) is not int or not 1 <= period <= MAX_CUSTOM_DETAIL_PERIOD
                or type(strength) is not int or not 0 <= strength <= MAX_CUSTOM_DETAIL_STRENGTH
                or type(rotation) is not int or not 0 <= rotation <= 360):
            raise ValueError(error)
        pixels = parse_raster(encoded, tile_bytes, error)
        if pixels is None:
            raise ValueError(error)
        tiles[tile_id] = (pixels, period, strength, rotation % 360)
    if coverage is None:
        raise ValueError(error)
    return coverage, tiles


def parse_layout(payload, imported=None, new_map=False):
    if not isinstance(payload, dict):
        raise ValueError(t("Die Exportdaten sind ungültig."))
    size = payload.get("size", [SIZE, SIZE])
    if (not isinstance(size, list) or len(size) != 2 or
            any(type(axis) is not int or not 2 <= axis <= MAX_MAP_SIZE or axis % 2 for axis in size)):
        raise ValueError(t('Breite und Tiefe müssen gerade Werte von 2 bis {0} sein.', MAX_MAP_SIZE))
    limits = tuple(axis * SIZE_UNIT for axis in size)
    default_starts = imported["starts"] if imported else [] if new_map else [list(point) for point in STARTS]
    starts = payload.get("starts", default_starts)
    if not isinstance(starts, list) or not (0 if imported or new_map else 2) <= len(starts) <= MAP_DATA["maxStarts"]:
        raise ValueError(t("Die Anzahl der Startpositionen ist ungültig."))
    if imported and not imported["editableStarts"] and starts != default_starts:
        raise ValueError(t("Die Startpositionen dieser Karte werden per Lua berechnet."))
    if any(
        not isinstance(point, list) or len(point) != 2 or any(
            type(axis) is not int or not 0 <= axis < limit for axis, limit in zip(point, limits)
        ) for point in starts
    ) or len(set(map(tuple, starts))) != len(starts):
        raise ValueError(t("Startpositionen müssen verschieden sein und innerhalb der Karte liegen."))
    if new_map:
        return tuple(size), limits, tuple(map(tuple, starts)), BASE_TEXTURE
    default_source = imported["textureSource"] if imported else list(BASE_TEXTURE)
    source = payload.get("textureSource", default_source)
    if (not isinstance(source, list) or len(source) != 6 or any(type(value) is not int for value in source)):
        raise ValueError(t("Der Texturausschnitt ist ungültig."))
    ox, oz, left, top, right, bottom = source
    old_width, old_depth = (default_source[4] + 1, default_source[5] + 1)
    if not (abs(ox) <= MAX_MAP_SIZE * SIZE_UNIT // HEIGHT_STEP and
            abs(oz) <= MAX_MAP_SIZE * SIZE_UNIT // HEIGHT_STEP and
            0 <= left <= right < old_width and 0 <= top <= bottom < old_depth):
        raise ValueError(t("Der Texturausschnitt liegt außerhalb des Originals."))
    return tuple(size), limits, tuple(map(tuple, starts)), tuple(source)


def parse_new_map_setup(value):
    if not isinstance(value, dict):
        raise ValueError(t("Die Einstellungen der neuen Karte fehlen."))
    author = value.get("author", "")
    if not isinstance(author, str) or not valid_map_text(author):
        raise ValueError(t("Der Autorenname enthält ungültige Zeichen."))
    resources = parse_map_resources({key: value.get(key, default) for key, default in RESOURCE_DEFAULTS.items()})
    return {**{RESOURCE_FIELDS[key]: number for key, number in resources.items()}, "author": author.strip()}


def parse_map_resources(value):
    if value is None:
        return {}
    if not isinstance(value, dict) or set(value).difference(RESOURCE_FIELDS):
        raise ValueError(t("Die Ressourceneinstellungen sind ungültig."))
    if UNIT_SPEED_FIELD in value and not valid_unit_speed(value[UNIT_SPEED_FIELD]):
        raise ValueError(t("Die Einheitengeschwindigkeit muss zwischen 25 und 10000 % liegen."))
    if any(type(number) not in (int, float) or not 0 <= number <= 3.4028234663852886e38
           for key, number in value.items() if key != UNIT_SPEED_FIELD):
        raise ValueError(t("Metall- und Windwerte müssen gültige Zahlen ab 0 sein."))
    if ("minWind" in value or "maxWind" in value) and (
            "minWind" not in value or "maxWind" not in value or value["minWind"] > value["maxWind"]):
        raise ValueError(t("Der Mindestwind darf den Höchstwind nicht überschreiten."))
    return value


def parse_automatic_paint(value, width, depth):
    error = t("Die hochaufgelösten automatischen Texturen sind ungültig.")
    if not isinstance(value, dict) or not isinstance(value.get("layers"), list) or len(value["layers"]) != 4:
        raise ValueError(error)
    base = parse_raster(value.get("base"), 3 * width * depth, error)
    mask = parse_raster(value.get("mask"), 4 * width * depth, error)
    if base is None or mask is None:
        raise ValueError(error)
    layers = []
    for layer in value["layers"]:
        if layer is None:
            layers.append(None)
            continue
        if not isinstance(layer, dict):
            raise ValueError(error)
        length, period, rotation = (layer.get(key) for key in ("length", "period", "rotation"))
        if (type(length) is not int or not 1 <= length <= MAX_AUTOMATIC_TILE_BYTES or
                type(period) is not int or not 16 <= period <= 8192 or
                type(rotation) is not int or not 0 <= rotation <= 360):
            raise ValueError(error)
        layers.append((length, period, rotation))
    if not any(layers):
        raise ValueError(error)
    return base, mask, layers


def read_automatic_layers(source, layers):
    tiles = []
    digest = sha256()
    for layer in layers:
        if layer is None:
            tiles.append(None)
            continue
        length, period, rotation = layer
        with TemporaryFile() as png:
            remaining = length
            while remaining:
                chunk = source.read(min(remaining, 1024 * 1024))
                if not chunk:
                    raise ValueError(t("Eine automatische Textur wurde unvollständig übertragen."))
                png.write(chunk)
                digest.update(chunk)
                remaining -= len(chunk)
            png.seek(0)
            try:
                with Image.open(png, formats=["PNG"]) as image:
                    if not 1 <= max(image.size) <= period:
                        raise ValueError(t("Die automatische Texturkachel passt nicht zu ihrer Kachelgröße."))
                    tile = image.convert("RGBA")
            except (OSError, Image.DecompressionBombError) as error:
                raise ValueError(t("Eine automatische Texturkachel konnte nicht gelesen werden.")) from error
        tiles.append((tile, period, rotation))
    return tiles, digest.digest()


def parse_content_source(payload, imported, width, depth):
    old_width, old_depth = (imported[key] * SIZE_UNIT // HEIGHT_STEP for key in ("width", "depth"))
    original = [0, 0, 0, 0, old_width, old_depth]
    source = payload.get("contentSource", original)
    if not isinstance(source, list) or len(source) != 6 or any(type(axis) is not int or axis % 4 for axis in source):
        raise ValueError(t("Der Kartenausschnitt ist ungültig."))
    dx, dz, x0, z0, x1, z1 = source
    if source != [0] * 6 and not (0 <= x0 < x1 <= old_width and 0 <= z0 < z1 <= old_depth and
                                  0 <= x0 + dx < x1 + dx <= width and 0 <= z0 + dz < z1 + dz <= depth):
        raise ValueError(t("Der Kartenausschnitt liegt außerhalb der Karte."))
    if (width, depth) == (old_width, old_depth) and source == original:
        return None
    return tuple(source)


def parse_placement_ops(value, imported, limits):
    if value is None:
        return None
    error = t("Die Positionsänderungen der importierten Karte sind ungültig.")
    if not isinstance(value, list):
        raise ValueError(error)
    width, depth = (imported[key] * SIZE_UNIT for key in ("width", "depth"))
    operations = []
    for op in value:
        if not isinstance(op, dict):
            raise ValueError(error)
        if op.get("kind") == "resize":
            size, shift, bounds = (op.get(key) for key in ("size", "shift", "bounds"))
            if any(not isinstance(items, list) or len(items) != count or any(type(n) is not int for n in items)
                   for items, count in ((size, 2), (shift, 2), (bounds, 4))):
                raise ValueError(error)
            dx, dz = shift
            left, top, right, bottom = bounds
            if (any(n % (2 * SIZE_UNIT) or not 2 * SIZE_UNIT <= n <= MAX_MAP_SIZE * SIZE_UNIT for n in size)
                    or any(n % HEIGHT_STEP or abs(n) > MAX_MAP_SIZE * SIZE_UNIT for n in shift)
                    or (bounds != [0, 0, 0, 0] and not (
                        0 <= left < right <= width and 0 <= top < bottom <= depth and
                        0 <= left + dx < right + dx <= size[0] and 0 <= top + dz < bottom + dz <= size[1]))):
                raise ValueError(error)
            width, depth = size
            operations.append({"kind": "resize", "size": size, "shift": shift, "bounds": bounds})
        elif op.get("kind") in ("mirror", "ring", "axis", "point"):
            kind = op["kind"]
            features, boxes = op.get("features"), op.get("startBoxes")
            if type(features) is not bool or type(boxes) is not bool:
                raise ValueError(error)
            if kind == "ring":
                if not valid_ring(op):
                    raise ValueError(error)
                shape = {"count": op["count"], "source": op["source"]}
            elif kind in ("axis", "point"):
                if not valid_centered_mirror(op):
                    raise ValueError(error)
                shape = {"angle": op["angle"], "side": op["side"]}
            else:
                axes = op.get("axes")
                if (not isinstance(axes, list) or len(axes) != 2 or not any(axes) or not (features or boxes) or
                        any(type(axis) is not int or axis not in (-1, 0, 1) for axis in axes)):
                    raise ValueError(error)
                shape = {"axes": axes}
            operations.append({"kind": kind, "size": [width, depth], **shape,
                               "features": features, "startBoxes": boxes})
        else:
            raise ValueError(error)
    if (width, depth) != limits:
        raise ValueError(error)
    return operations


def resolve_bar_data(value):
    if not isinstance(value, str) or not value.strip() or any(ord(char) < 32 for char in value):
        raise ValueError(t("Gib den Pfad zur BAR-Installation oder zu ihrem data-Ordner ein."))
    folder = Path(value.strip().strip('"')).expanduser()
    if not folder.is_absolute():
        raise ValueError(t("Gib einen absoluten Pfad an, zum Beispiel E:\\BAR\\Beyond-All-Reason."))
    for candidate in (folder / "data", folder):
        data = candidate.resolve()
        if data.is_dir() and (
            ((data / "engine").is_dir() and (data / "maps").is_dir()) or
            (data.name.lower() == "data" and (data.parent / "Beyond-All-Reason.exe").is_file())
        ):
            return data
    raise ValueError(t("Unter diesem Pfad wurde kein BAR-Datenordner gefunden."))


def saved_bar_data():
    try:
        value = json.loads(EDITOR_SETTINGS.read_text(encoding="utf-8")).get("barData")
        if isinstance(value, str) and Path(value).is_absolute():
            return Path(value)
    except (OSError, ValueError, AttributeError):
        pass
    return DEFAULT_DATA.resolve()


class EditorServer(ThreadingHTTPServer):
    request_queue_size = 32
    allow_reuse_address = not hasattr(socket, "SO_EXCLUSIVEADDRUSE")
    daemon_threads = False
    timeout = 0.25

    def server_bind(self):
        if not self.allow_reuse_address:
            # Winsock's SO_REUSEADDR can let a second listener bind to an occupied port.
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()

    def __init__(self, address, handler, bar_data):
        self.bar_data = bar_data
        self.settings_lock = Lock()
        super().__init__(address, handler)

    def serve_until_stopped(self, stop_file):
        while not stop_file.exists():
            self.handle_request()

    def save_bar_data(self, bar_data):
        with self.settings_lock:
            with TemporaryDirectory(prefix="editor-settings-", dir=EDITOR_SETTINGS.parent) as temp:
                pending = Path(temp) / EDITOR_SETTINGS.name
                pending.write_text(json.dumps({"barData": str(bar_data)}, ensure_ascii=False), encoding="utf-8")
                pending.replace(EDITOR_SETTINGS)
            self.bar_data = bar_data


class EditorHandler(BaseHTTPRequestHandler):
    def __init__(self, *args, compiler, seven_zip, **kwargs):
        self.compiler = compiler
        self.seven_zip_override = seven_zip
        super().__init__(*args, **kwargs)

    @cached_property
    def seven_zip(self):
        return resolve_seven_zip(self.seven_zip_override)

    def handle_one_request(self):
        token = editor_language.set("en")
        try:
            super().handle_one_request()
        except ArchiveToolError as error:
            if error.__cause__:
                self.log_error("7-Zip setup failed: %s", error.__cause__)
            self.send_json(503, {"error": str(error)})
        finally:
            editor_language.reset(token)

    def parse_request(self):
        if not super().parse_request():
            return False
        editor_language.set(cookie_language(self.headers.get("Cookie", "")))
        return True

    @property
    def local_host(self):
        return f"127.0.0.1:{self.server.server_port}"

    def send_headers(self, status, content_type, length, filename=None, texture_id=None, map_preview=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(length))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if filename:
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
        if texture_id:
            self.send_header("X-Feature-Texture", texture_id)
        if map_preview:
            self.send_header("X-BAR-Map-Preview", map_preview)
        self.end_headers()

    def send_data(self, status, content_type, data):
        self.send_headers(status, content_type, len(data))
        self.wfile.write(data)

    def send_json(self, status, data):
        self.send_data(status, "application/json", json.dumps(data).encode("utf-8"))

    def do_GET(self):
        if self.headers.get("Host") != self.local_host:
            self.send_error(403)
            return
        request_path = self.path.partition("?")[0]
        if request_path == SERVER_INFO:
            self.send_json(200, self.server.launch_info)
        elif request_path in ASSETS:
            path, content_type = ASSETS[request_path]
            self.send_data(200, content_type, path.read_bytes())
        elif self.path == "/api/map":
            self.send_json(200, {**MAP_DATA, "featureCatalog": bar_features(editor_language.get())})
        elif self.path == "/api/movement":
            if self.headers.get("Sec-Fetch-Site") not in (None, "same-origin", "none"):
                self.send_error(403)
                return
            try:
                self.send_json(200, movement_catalog(self.server.bar_data, editor_language.get()))
            except (OSError, ValueError, LookupError) as error:
                self.log_error("Movement profiles could not be read: %s", error)
                self.send_json(422, {"error": t("Die Bewegungsprofile konnten nicht aus der BAR-Installation gelesen werden.")})
        elif self.path == "/api/editor-settings":
            if self.headers.get("Sec-Fetch-Site") not in (None, "same-origin", "none"):
                self.send_error(403)
                return
            self.send_json(200, {"barData": str(self.server.bar_data)})
        elif self.path == "/api/detail-tiles.png":
            self.send_data(200, "image/png", detail_tiles())
        elif self.path == "/api/detail-tiles.rgba":
            self.send_data(200, "application/octet-stream", detail_pixels())
        elif self.path == "/api/detail-sources":
            self.send_json(200, detail_sources())
        elif self.path == "/api/heights":
            self.send_data(200, "application/octet-stream", terrain_assets()[0])
        elif self.path == "/api/diffuse.png":
            self.send_data(200, "image/png", terrain_assets()[1])
        elif match := FEATURE_PREVIEW.fullmatch(self.path):
            self.serve_feature_preview(*match.groups())
        elif match := IMPORTED_ASSET.fullmatch(self.path):
            cache = IMPORTS / match[1]
            asset = match[2]
            if not (cache / "map.json").is_file():
                self.send_json(404, {"error": t("Importierte Karte nicht gefunden. Öffne die SD7-Datei erneut.")})
            elif asset == "map":
                metadata = json.loads((cache / "map.json").read_text(encoding="utf-8"))
                metadata["editorDetailMask"] = (cache / "details").is_file()
                metadata["editorTextureLibrary"] = (cache / "textures.json").is_file()
                if ("shortName" not in metadata or "description" not in metadata or "author" not in metadata or
                        metadata.get("mexLayoutVersion") != MEX_LAYOUT_VERSION):
                    info = MapInfo(cache / "mapinfo.lua", metadata["width"] * SIZE_UNIT, metadata["depth"] * SIZE_UNIT)
                    assets = json.loads((cache / "assets.json").read_text(encoding="utf-8"))
                    metadata.update({key: value or "" for key, value in info.text_values.items()})
                    metadata["mapResources"] = info.editor_map_resources(assets["smf"])
                if "metalProfiles" not in metadata:
                    assets = json.loads((cache / "assets.json").read_text(encoding="utf-8"))
                    metadata.update(metal_strength_metadata(points for _, _, points in assets["regions"]))
                feature_types = metadata.get("importedFeatureTypes")
                if feature_types is None:
                    feature_types = cached_feature_types(self.seven_zip, cache)
                if metadata.get("importedFeatureVersion") != FEATURE_PLACEMENT_VERSION:
                    metadata["importedFeatures"] = cached_feature_placements(self.seven_zip, cache)
                    metadata["importedFeatureVersion"] = FEATURE_PLACEMENT_VERSION
                custom = [(name, name) for name in feature_types if name not in BAR_FEATURE_NAMES]
                features = bar_features(editor_language.get())
                if custom:
                    features = [*features, catalog_group(t("Aus dieser Karte"), "prop", custom)]
                metadata["featureCatalog"] = features
                self.send_json(200, {**MAP_DATA, **metadata})
            elif asset == "diffuse-native.png":
                self.serve_native_diffuse(cache)
            elif asset == "textures.json" and (cache / asset).is_file():
                self.send_data(200, "application/json", (cache / asset).read_bytes())
            elif asset == "metal":
                data = (cache / "map.smf").read_bytes()
                width, depth, *_, offset = read_smf(data)
                self.send_data(200, "application/octet-stream", data[offset:offset + width * depth // 4])
            elif (cache / asset).is_file():
                content_type = "image/png" if asset == "diffuse.png" else "application/octet-stream"
                self.send_data(200, content_type, (cache / asset).read_bytes())
            else:
                self.send_error(404)
        else:
            self.send_error(404)

    def serve_native_diffuse(self, cache):
        with TemporaryFile() as preview:
            try:
                with native_diffuse(cache) as image:
                    image.save(preview, format="PNG", compress_level=1)
            except (OSError, ValueError) as error:
                self.log_error("Native diffuse preview failed: %s", error)
                self.send_json(500, {"error": t("Die Originaltextur der Karte konnte nicht geladen werden.")})
                return
            self.send_headers(200, "image/png", preview.tell())
            preview.seek(0)
            try:
                shutil.copyfileobj(preview, self.wfile, length=1024 * 1024)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                self.log_message("Native diffuse preview cancelled by browser.")

    def serve_feature_preview(self, map_id, name, asset):
        if (self.headers.get("Sec-Fetch-Site") not in (None, "same-origin", "none") or
                self.headers.get("Origin") not in (None, f"http://{self.local_host}")):
            self.send_error(403)
            return
        archive = None
        try:
            if map_id:
                cache = IMPORTS / map_id
                if not (cache / "map.json").is_file():
                    raise LookupError(t("Karte fehlt."))
                archive = cache / "source.sd7"
                if name not in BAR_FEATURE_NAMES:
                    types = json.loads((cache / "map.json").read_text(encoding="utf-8")).get("importedFeatureTypes")
                    if types is None:
                        types = cached_feature_types(self.seven_zip, cache)
                    if name not in types:
                        raise LookupError(t("Objekt fehlt."))
            elif name not in BAR_FEATURE_NAMES:
                raise LookupError(t("Objekt fehlt."))
            seven_zip = self.seven_zip if archive else None
            data, primary, secondary, texture_id = preview_model(seven_zip, self.server.bar_data, archive, name)
            if asset == "texture.png":
                self.send_data(200, "image/png", preview_texture(seven_zip, primary, secondary))
            else:
                self.send_headers(200, "application/octet-stream", len(data), texture_id=texture_id)
                self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            return
        except (LookupError, OSError, ValueError, subprocess.SubprocessError, struct.error):
            self.send_json(404, {"error": t("Für dieses Objekt ist keine lokale Modellvorschau verfügbar.")})

    def do_POST(self):
        if (self.headers.get("Host") != self.local_host or
                self.headers.get("Origin") != f"http://{self.local_host}"):
            self.send_error(403)
            return
        if self.path == "/api/import":
            self.import_archive()
            return
        if self.path == "/api/editor-settings":
            self.update_editor_settings()
            return
        if self.path != "/api/export":
            self.send_error(404)
            return
        with TemporaryFile() as paint_stream, TemporaryFile() as image_stream:
            self.export_archive(paint_stream, image_stream)

    def export_archive(self, paint_stream, image_stream):
        content_type = self.headers.get_content_type()
        binary_export = content_type == "application/octet-stream"
        if content_type != "application/json" and not binary_export:
            self.send_json(415, {"error": t("Das Exportformat wird nicht unterstützt.")})
            return
        try:
            bar_data = self.server.bar_data
            json_limit = MAX_IMAGE_EXPORT_JSON if binary_export else MAX_EXPORT_JSON
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= json_limit + (MAX_MAP_IMAGE_BYTES + MAX_GROUND_PAINT_BYTES + 4 * MAX_AUTOMATIC_TILE_BYTES if binary_export else 0):
                raise ValueError(t("Die Exportdaten haben eine ungültige Größe."))
            metadata = self.rfile.readline(min(length, json_limit + 1)) if binary_export else self.rfile.read(length)
            trailing = length - len(metadata) if binary_export else 0
            if binary_export and (not metadata.endswith(b"\n") or len(metadata) > json_limit or trailing <= 0):
                raise ValueError(t("Die binären Exportdaten sind ungültig."))
            payload = json.loads(metadata)
            if not isinstance(payload, dict):
                raise ValueError(t("Die Exportdaten sind ungültig."))
            new_map = payload.get("newMap", False)
            if type(new_map) is not bool or new_map and payload.get("importId") is not None:
                raise ValueError(t("Die Herkunft der Karte ist ungültig."))
            map_id = payload.get("importId")
            imported = None
            if map_id is not None:
                if not isinstance(map_id, str) or not re.fullmatch(r"[a-f0-9]{64}", map_id):
                    raise ValueError(t("Die importierte Karte konnte nicht zugeordnet werden."))
                cache = IMPORTS / map_id
                if not (cache / "map.json").is_file():
                    raise ValueError(t("Importierte Karte nicht gefunden. Öffne die SD7-Datei erneut."))
                imported = json.loads((cache / "map.json").read_text(encoding="utf-8"))
            recipes = payload.get("textureLibrary")
            texture_library = None
            if recipes is not None:
                texture_library_bytes(recipes)
                inherited = cache / "textures.json" if imported else None
                if inherited and inherited.is_file():
                    recipes = {**json.loads(inherited.read_bytes()), **recipes}
                texture_library = texture_library_bytes(recipes)
            size, limits, starts, source = parse_layout(payload, imported, new_map)
            placements = payload.get("features", [])
            feature_types = imported.get("importedFeatureTypes") if imported else ()
            if placements and feature_types is None:
                feature_types = cached_feature_types(self.seven_zip, cache)
            features = parse_features(placements, limits, feature_types or ())
            if not imported and ("nativeFeatures" in payload or "luaFeatures" in payload):
                raise ValueError(t("Die Objektplatzierungen passen nicht zur importierten Karte."))
            native_features = (parse_feature_edits(payload["nativeFeatures"], limits, "nativeSource")
                               if "nativeFeatures" in payload else None)
            lua_features = (parse_feature_edits(payload["luaFeatures"], limits, "luaSource")
                            if "luaFeatures" in payload else None)
            map_text = parse_map_text(payload.get("mapText"))
            map_resources = parse_map_resources(payload.get("mapResources"))
            map_setup = parse_new_map_setup(payload.get("mapSetup")) if new_map else {}
            if not imported:
                map_setup.update({RESOURCE_FIELDS[key]: value for key, value in map_resources.items()})
                if "author" in map_text:
                    map_setup["author"] = map_text["author"]
            spots = parse_spots(payload, limits)
            strengths = parse_metal_strengths(payload.get("metalStrengths"), len(spots))
            width, depth = (axis // HEIGHT_STEP for axis in limits)
            water_level = payload.get("waterLevel", 0)
            if type(water_level) not in (int, float):
                raise ValueError(t("Der Wasserstand muss eine gültige Zahl sein."))
            try:
                water_level = float(water_level)
            except OverflowError:
                raise ValueError(t("Der Wasserstand muss eine gültige Zahl sein.")) from None
            if not math.isfinite(water_level):
                raise ValueError(t("Der Wasserstand muss eine gültige Zahl sein."))
            height_range = parse_height_range(payload.get("heightRange"), water_level)
            if height_range is None and water_level:
                original_range = [imported["minHeight"], imported["maxHeight"]] if imported else [MIN_HEIGHT, MAX_HEIGHT]
                parse_height_range(original_range, water_level)
            if height_range and payload.get("heightmap") is None:
                raise ValueError(t("Für den neuen Höhenbereich fehlt das umgerechnete Höhenraster."))
            encoded_heights = payload.get("heightmap")
            if imported:
                content_source = parse_content_source(payload, imported, width, depth)
                placement_ops = parse_placement_ops(payload.get("placementOps"), imported, limits)
                resized = content_source is not None or source != tuple(imported["textureSource"])
                if resized and encoded_heights is None:
                    raise ValueError(t("Für die geänderte Kartengröße fehlt das Höhenraster."))
                sources = payload.get("metalSources")
                source_cells = {tuple(point) for point in imported["metalSpots"]}
                if (not isinstance(sources, list) or len(sources) != len(spots) or
                        any(point is not None and (not isinstance(point, list) or len(point) != 2 or
                                                   any(type(axis) is not int for axis in point) or
                                                   tuple(point) not in source_cells) for point in sources)):
                    raise ValueError(t("Die Metallspot-Daten passen nicht zur importierten Karte."))
                flips = payload.get("metalFlips", [0] * len(sources))
                if (not isinstance(flips, list) or len(flips) != len(sources) or
                        any(type(value) is not int or not 0 <= value <= 3 for value in flips)):
                    raise ValueError(t("Die Spiegelung der Metallspots ist ungültig."))
                texture_tiles = payload.get("textureTiles")
                if texture_tiles is not None:
                    old_w, old_h = (imported[key] * SIZE_UNIT // HEIGHT_STEP for key in ("width", "depth"))
                    if (not isinstance(texture_tiles, list) or len(texture_tiles) != width * depth // 16 or
                            any(type(value) is not int or not 0 <= value < old_w * old_h // 4 for value in texture_tiles) or
                            payload.get("texture") is None):
                        raise ValueError(t("Die gespiegelten Texturkacheln passen nicht zur importierten Karte."))
                spots = list(map(tuple, payload["metalSpots"]))
            if imported or height_range:
                heights = parse_raster(encoded_heights, 2 * (width + 1) * (depth + 1), t("Das Höhenraster ist ungültig."))
            else:
                heights = parse_heights(encoded_heights, limits)
            texture = parse_raster(payload.get("texture"), 3 * width * depth, t("Das RGB-Texturraster ist ungültig."))
            detail_mask = parse_raster(payload.get("detailMask"), 4 * width * depth, t("Die Detailtexturmaske ist ungültig."))
            custom_detail = parse_custom_detail(payload.get("customDetail"), width, depth)
            if custom_detail is not None and (texture is None or detail_mask is None):
                raise ValueError(t("Für eigene Detailtexturen fehlen Grundtextur oder Verteilungsmaske."))
            rebuild_texture = imported and any(op["kind"] in ("ring", "axis", "point") for op in (placement_ops or ()))
            if rebuild_texture and texture is None:
                raise ValueError(t("Für die Spiegelung fehlt das RGB-Texturraster."))
            projection = payload.get("mapImage")
            automatic = payload.get("automaticPaint")
            automatic_bytes = 0
            automatic_base = automatic_mask = automatic_layers = None
            if automatic is not None:
                if not binary_export or texture is None:
                    raise ValueError(t("Für automatische Texturen fehlt das Grundraster."))
                automatic_base, automatic_mask, automatic_layers = parse_automatic_paint(automatic, width, depth)
                automatic_bytes = sum(layer[0] for layer in automatic_layers if layer)
            base_grain = None
            if payload.get("baseGrain") is not None:
                grain = payload["baseGrain"]
                error = t("Die Daten der hochaufgelösten Grundtextur sind ungültig.")
                if not isinstance(grain, dict) or not new_map or projection is not None or texture is None:
                    raise ValueError(error)
                grain_size = grain.get("size", BASE_GRAIN_SIZE)
                if type(grain_size) is not int or grain_size not in (BASE_GRAIN_SIZE, 2 * BASE_GRAIN_SIZE):
                    raise ValueError(error)
                pixels = parse_raster(grain.get("pixels"), grain_size ** 2, error)
                mask = parse_raster(grain.get("mask"), width * depth, error)
                if pixels is None or mask is None:
                    raise ValueError(error)
                base_grain = pixels, mask, grain_size
            source_tiles = payload.get("paintTiles", [])
            paint_tiles = []
            paint_base = paint_opacity = None
            if not isinstance(source_tiles, list) or len(source_tiles) > limits[0] * limits[1] // GROUND_PAINT_TILE ** 2:
                raise ValueError(t("Das feine Malraster ist ungültig."))
            for coordinate in source_tiles:
                if (not isinstance(coordinate, list) or len(coordinate) != 2 or any(
                        type(axis) is not int or not 0 <= axis < extent // GROUND_PAINT_TILE
                        for axis, extent in zip(coordinate, limits))):
                    raise ValueError(t("Eine Malkachel liegt außerhalb der Karte."))
                paint_tiles.append(tuple(coordinate))
            if len(set(paint_tiles)) != len(paint_tiles):
                raise ValueError(t("Eine Malkachel ist mehrfach enthalten."))
            if paint_tiles and automatic is None:
                paint_base = parse_raster(payload.get("paintBase"), 3 * width * depth, t("Die Malgrundlage ist ungültig."))
                paint_opacity = parse_raster(payload.get("paintOpacity"), width * depth, t("Die Abdeckung des Malrasters ist ungültig."))
                if not binary_export or paint_base is None or paint_opacity is None or texture is None:
                    raise ValueError(t("Die Daten des feinen Malrasters fehlen."))
            image_length = payload.get("imageBytes", trailing if projection is not None and not paint_tiles else 0)
            if (type(image_length) is not int or not 0 <= image_length <= MAX_MAP_IMAGE_BYTES or
                    image_length + len(paint_tiles) * GROUND_PAINT_BYTES + automatic_bytes != trailing or
                    bool(image_length) != (projection is not None)):
                raise ValueError(t("Die Größe der Kartenbild- oder Malkacheldaten ist ungültig."))
            image_base = None
            image_underlay = None
            if projection is not None:
                validate_projection(projection, limits)
                image_base = parse_raster(payload.get("mapImageBase"), 3 * width * depth, t("Das Kartenbildraster ist ungültig."))
                if any(step["kind"] in ("ring", "axis", "point") for step in projection["operations"]) and image_base is None:
                    raise ValueError(t("Für die Spiegelung fehlt das Kartenbildraster."))
                if projection.get("fit") == "contain" or any(step["kind"] == "transform" for step in projection["operations"]):
                    image_underlay = parse_raster(payload.get("mapImageUnderlay"), 3 * width * depth, t("Der Boden unter dem Kartenbild ist ungültig."))
                    if image_underlay is None:
                        raise ValueError(t("Der Boden unter dem Kartenbild fehlt."))
                if texture is None:
                    raise ValueError(t("Das Kartenbildraster fehlt."))
                remaining = image_length
                while remaining:
                    chunk = self.rfile.read(min(remaining, 1024 * 1024))
                    if not chunk:
                        raise ValueError(t("Das Kartenbild wurde unvollständig übertragen."))
                    image_stream.write(chunk)
                    remaining -= len(chunk)
                image_stream.seek(0)
            paint_hash = sha256()
            remaining = len(paint_tiles) * GROUND_PAINT_BYTES
            while remaining:
                chunk = self.rfile.read(min(remaining, 1024 * 1024))
                if not chunk:
                    raise ValueError(t("Das feine Malraster wurde unvollständig übertragen."))
                paint_stream.write(chunk)
                paint_hash.update(chunk)
                remaining -= len(chunk)
            paint_stream.seek(0)
            if automatic_layers:
                automatic_tiles, automatic_digest = read_automatic_layers(self.rfile, automatic_layers)
            if new_map and (not map_text.get("name") or height_range is None or heights is None or texture is None):
                raise ValueError(t("Für die neue Karte fehlen Name, Höhenbereich, Höhenraster oder Grundtextur."))
            if imported and not imported["editableHeights"] and (water_level or height_range or (heights is not None and not resized)):
                raise ValueError(t("Die Höhenwerte dieser Karte können nicht geändert werden."))
        except (json.JSONDecodeError, UnicodeDecodeError, RecursionError):
            self.send_json(400, {"error": t("Die Exportdaten sind ungültig.")})
            return
        except ValueError as error:
            self.send_json(400, {"error": str(error)})
            return

        layout = sha256(f"mex layout {MEX_LAYOUT_VERSION}\0".encode("ascii") + json.dumps(spots).encode("ascii"))
        if features:
            layout.update(b"map features\0" + json.dumps(features).encode("ascii"))
        if native_features is not None:
            layout.update(b"native map features\0" + json.dumps(native_features).encode("ascii"))
        if lua_features is not None:
            layout.update(b"lua map features\0" + json.dumps(lua_features).encode("ascii"))
        if any(value is not None for value in strengths):
            layout.update(b"metal strengths\0" + json.dumps(list(zip(payload["metalSpots"], strengths))).encode("ascii"))
        if map_resources:
            layout.update(b"map resources\0" + json.dumps(map_resources, sort_keys=True).encode("ascii"))
        if imported:
            layout.update(json.dumps([map_id, sources]).encode("ascii"))
            if any(flips):
                layout.update(bytes(flips))
            if texture_tiles is not None:
                layout.update(struct.pack(f"<{len(texture_tiles)}I", *texture_tiles))
            if resized:
                layout.update(json.dumps([size, source, content_source]).encode("ascii"))
            if placement_ops:
                layout.update(b"placements\0" + json.dumps(placement_ops).encode("ascii"))
        else:
            layout.update(b"default height range\0" + struct.pack("<2f", MIN_HEIGHT, MAX_HEIGHT))
        if new_map:
            layout.update(b"new map\0" + json.dumps(map_setup, sort_keys=True).encode("ascii"))
        if (size, starts, source) != ((SIZE, SIZE), STARTS, BASE_TEXTURE):
            layout.update(json.dumps([size, starts, source]).encode("ascii"))
        if heights is not None:
            layout.update(heights)
        if map_text:
            layout.update(b"map metadata\0" + json.dumps(map_text, sort_keys=True).encode("ascii"))
        if height_range:
            layout.update(b"height range\0" + struct.pack("<2d", *height_range))
        if texture is not None:
            layout.update(b"diffuse\0")
            layout.update(texture)
        if detail_mask is not None:
            layout.update(b"editor detail textures v1\0" + detail_mask)
        if base_grain is not None:
            layout.update(b"full resolution ground grain\0")
            pixels, coverage, _size = base_grain
            layout.update(pixels)
            layout.update(coverage)
        if paint_tiles:
            layout.update(b"fine ground paint\0" + paint_hash.digest())
            if paint_base is not None:
                layout.update(paint_base)
                layout.update(paint_opacity)
            layout.update(json.dumps(paint_tiles).encode("ascii"))
        if custom_detail is not None:
            coverage, tiles = custom_detail
            layout.update(b"custom detail v3\0" + coverage)
            for tile_id, (tile, period, strength, rotation) in sorted(tiles.items()):
                layout.update(struct.pack("<4H", tile_id, period, strength, rotation) + tile)
        if image_length:
            layout.update(b"full map image\0" + json.dumps(projection, sort_keys=True).encode("ascii"))
            for chunk in iter(lambda: image_stream.read(1024 * 1024), b""):
                layout.update(chunk)
            image_stream.seek(0)
            if image_base is not None:
                layout.update(image_base)
            if image_underlay is not None:
                layout.update(image_underlay)
        if automatic is not None:
            layout.update(b"full resolution automatic paint v1\0" + automatic_digest)
            layout.update(json.dumps(automatic_layers).encode("ascii"))
            layout.update(automatic_base)
            layout.update(automatic_mask)
        if texture_library is not None:
            layout.update(b"editor texture library v1\0" + texture_library)
        if water_level:
            layout.update(f"water\0{water_level:.17g}".encode("ascii"))
        revision = layout.hexdigest()[:10]
        with TemporaryDirectory(prefix="browser-export-", dir=ROOT / "build") as temp:
            output = Path(temp)
            try:
                full_texture = None
                compiled_texture = None
                base_texture = automatic_base if automatic is not None else texture
                if image_length:
                    full_texture = compose_map_image(image_stream, projection, limits, base_texture, image_base, image_underlay)
                elif automatic is not None and imported and (resized or texture_tiles or rebuild_texture):
                    full_texture = native_diffuse(cache, (width, depth), texture_tiles) if texture_tiles else native_diffuse(cache)
                    with Image.open(cache / "diffuse.png") as original:
                        if texture_tiles:
                            reference = remap_diffuse_tiles(original, (width, depth), texture_tiles)
                        else:
                            operations = placement_ops or []
                            if resized and not operations:
                                shift = content_source[:2] if content_source is not None else (-source[0], -source[1])
                                operations = [{"kind": "resize", "size": limits,
                                               "shift": [axis * HEIGHT_STEP for axis in shift]}]
                            full_texture = transform_diffuse(full_texture, operations, 1)
                            reference = transform_diffuse(original, operations, HEIGHT_STEP)
                        paint_diffuse(full_texture, (width, depth), base_texture, reference.tobytes())
                elif (automatic is not None or custom_detail is not None or paint_tiles) and imported and not (resized or texture_tiles or rebuild_texture):
                    full_texture = native_diffuse(cache)
                    with Image.open(cache / "diffuse.png") as original:
                        paint_diffuse(full_texture, (width, depth), base_texture, original.tobytes())
                elif rebuild_texture or custom_detail is not None or paint_tiles or base_grain is not None or automatic is not None:
                    full_texture = Image.frombytes("RGB", (width, depth), base_texture).resize(limits, Image.Resampling.BICUBIC)
                if base_grain is not None:
                    apply_base_grain(full_texture, (width, depth), *base_grain)
                if paint_tiles:
                    composite_ground_paint(full_texture, (width, depth), texture, paint_base, paint_opacity, paint_tiles, paint_stream)
                if automatic is not None:
                    composite_automatic_paint(full_texture, (width, depth), automatic_mask, automatic_tiles)
                if custom_detail is not None:
                    bake_custom_detail(full_texture, (width, depth), *custom_detail)
                if imported and full_texture is not None:
                    compiled_texture = compile_diffuse(self.compiler, output, size, full_texture)
                archive = write_import(self.seven_zip, cache, output, revision, starts, spots, sources,
                                       heights, texture, water_level, height_range=height_range,
                                       metal_flips=flips, texture_tiles=texture_tiles,
                                       placement_ops=placement_ops,
                                       map_text=map_text,
                                       metal_strengths=strengths, map_resources=map_resources, features=features,
                                       native_features=native_features, lua_features=lua_features,
                                       resize=(width, depth, source, content_source) if resized else None,
                                       compiled_texture=compiled_texture, detail_mask=detail_mask,
                                       texture_library=texture_library) if imported else export_map(
                    self.compiler, self.seven_zip, output, metal_spots=spots, height_data=heights,
                    size=size, starts=starts, texture_source=source, texture_data=texture, water_level=water_level,
                    height_range=height_range,
                    map_name=map_text.get("name", f"{MAP_NAME} - Edit {revision}"),
                    map_stem=f"bar_map_{revision}" if new_map else f"{MAP_STEM}_edit_{revision}",
                    short_name=map_text.get("shortName", ""), description=map_text.get("description", MAP_DESCRIPTION),
                    map_setup=map_setup, features=features, full_texture=full_texture, detail_mask=detail_mask,
                    texture_library=texture_library,
                    metal_strengths={tuple(point): strength for point, strength in zip(payload["metalSpots"], strengths)
                                     if strength is not None},
                )
            except ValueError as error:
                self.send_json(400, {"error": str(error)})
                return
            except (OSError, RuntimeError, subprocess.SubprocessError) as error:
                log = output / "pymapconv.log"
                self.log_error("Export failed: %s\n%s", error,
                               log.read_text(encoding="utf-8")[-3500:] if log.is_file() else "")
                self.send_json(500, {"error": t("SD7-Export fehlgeschlagen. Details stehen im Serverfenster.")})
                return
            try:
                install_lobby_preview(self.seven_zip, archive, bar_data, output)
            except (OSError, ValueError, subprocess.SubprocessError) as error:
                self.log_error(t("Lokale BAR-Vorschau konnte nicht gespeichert werden: %s"), error)
                map_preview = "unavailable"
            else:
                map_preview = "available"
            self.send_headers(200, "application/x-7z-compressed", archive.stat().st_size, archive.name,
                              map_preview=map_preview)
            try:
                with archive.open("rb") as file:
                    shutil.copyfileobj(file, self.wfile, length=1024 * 1024)
            except (BrokenPipeError, ConnectionResetError):
                self.log_message("Download cancelled by browser.")

    def update_editor_settings(self):
        if self.headers.get_content_type() != "application/json":
            self.send_json(415, {"error": t("Die Einstellungen erwarten JSON.")})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 32_768:
                raise ValueError(t("Der BAR-Pfad hat eine ungültige Länge."))
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError(t("Die Einstellungen sind ungültig."))
            bar_data = resolve_bar_data(data.get("barData"))
        except (json.JSONDecodeError, UnicodeDecodeError, RecursionError):
            self.send_json(400, {"error": t("Die Einstellungen sind ungültig.")})
            return
        except (ValueError, OSError, RuntimeError) as error:
            self.send_json(400, {"error": str(error)})
            return
        try:
            self.server.save_bar_data(bar_data)
        except OSError as error:
            self.log_error("BAR path could not be saved: %s", error)
            self.send_json(500, {"error": t("Der Pfad konnte lokal nicht gespeichert werden.")})
            return
        self.send_json(200, {"barData": str(bar_data)})

    def import_archive(self):
        if self.headers.get_content_type() != "application/octet-stream":
            self.send_json(415, {"error": t("Wähle eine SD7-Datei aus.")})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= MAX_ARCHIVE:
                raise ValueError(t("Das SD7-Archiv darf höchstens 256 MiB groß sein."))
            IMPORTS.mkdir(parents=True, exist_ok=True)
            with TemporaryDirectory(prefix="upload-", dir=IMPORTS) as temp:
                incoming = Path(temp) / "map"
                incoming.mkdir()
                archive = incoming / "source.sd7"
                map_id = save_upload(self.rfile, length, archive)
                target = IMPORTS / map_id
                if not target.is_dir():
                    read_import(self.seven_zip, archive, incoming)
                    try:
                        incoming.rename(target)
                    except FileExistsError:
                        if not target.is_dir():
                            raise
        except (ValueError, EOFError) as error:
            self.send_json(400, {"error": str(error)})
            return
        except subprocess.SubprocessError as error:
            self.log_error("Import failed: %s", error)
            self.send_json(400, {"error": t("Das SD7-Archiv konnte nicht gelesen werden.")})
            return
        except OSError as error:
            self.log_error("Import failed: %s", error)
            self.send_json(500, {"error": t("Das SD7-Archiv konnte lokal nicht gespeichert werden.")})
            return
        self.send_json(200, {"id": map_id})


def editor_revision():
    """Fingerprint the application as it was when the server started."""
    files = [*ROOT.glob("*.py"), *WEB.rglob("*"), ROOT / "map_unit_speed.lua", ROOT / "package-lock.json"]
    digest = sha256()
    for path in sorted(path for path in files if path.is_file()):
        digest.update(path.relative_to(ROOT).as_posix().encode("utf-8") + b"\0")
        digest.update(sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def running_editor(port):
    """Return the control directory, revision, and launcher mode for this checkout's listener."""
    if port == 0:
        return None
    connection = HTTPConnection("127.0.0.1", port, timeout=1)
    try:
        try:
            connection.connect()
        except (ConnectionRefusedError, TimeoutError):
            # A timeout before connecting can mean the port is idle on Windows.
            # The exclusive bind still verifies that the port is free.
            return None
        connection.request("GET", SERVER_INFO)
        with connection.getresponse() as response:
            if response.status == 200:
                info = json.loads(response.read(1024))
                if isinstance(info, dict):
                    instance = info.get("instance")
                    revision = info.get("revision")
                    if (isinstance(instance, str) and re.fullmatch(r"editor-[a-zA-Z0-9_]{1,64}", instance) and
                            isinstance(revision, str) and re.fullmatch(r"[a-f0-9]{64}", revision)):
                        state = SERVER_STATE / instance
                        if state.is_dir():
                            return state, revision, info.get("launcherWindow") is True
            legacy = response.status == 404
        if legacy:
            connection.request("GET", "/")
            with connection.getresponse() as response:
                head = response.read(4096)
                if (b"FN8DC BAR Karteneditor</title>" in head or b"FN8DC BAR Map Editor</title>" in head) and b'href="/editor.css"' in head:
                    raise RuntimeError(
                        f"An older editor on port {port} needs a one-time manual stop. "
                        "Press Ctrl+C in its server window or close that window, then start the editor again."
                    )
    except ConnectionRefusedError:
        return None
    except (ValueError, OSError, HTTPException) as error:
        raise RuntimeError(f"Could not identify the service on port {port}: {error}") from error
    finally:
        connection.close()
    raise RuntimeError(f"Port {port} is already in use by another service or editor checkout.")


def stop_editor(state):
    print("Stopping the editor after active requests finish...", flush=True)
    try:
        (state / "stop").touch()
    except FileNotFoundError:
        return
    deadline = monotonic() + SERVER_STOP_TIMEOUT
    while state.exists():
        if monotonic() >= deadline:
            raise RuntimeError("The editor has not finished stopping. Try again after its active requests finish.")
        sleep(0.25)


def open_editor(port, no_open, reused=False):
    url = f"http://127.0.0.1:{port}"
    message = t("BAR Karteneditor läuft bereits") if reused else "BAR Map Editor"
    print(f"{message} · {url}", flush=True)
    if not no_open and not webbrowser.open(url):
        print(t('Öffne diese Adresse im Browser: {0}', url), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--compiler", type=Path, default=DEFAULT_COMPILER)
    parser.add_argument("--seven-zip", type=Path, help="Use a specific 7-Zip console executable")
    parser.add_argument("--bar-data", type=Path, help="Override the saved BAR data directory at startup")
    parser.add_argument("--no-open", action="store_true", help="Start the server without opening a browser")
    parser.add_argument("--reuse", action="store_true", help="Reuse an up-to-date editor or restart it after an update")
    parser.add_argument("--stop", action="store_true", help="Stop the editor from this checkout on the selected port")
    parser.add_argument("--launcher-window", action="store_true", help="Run the editor in the Windows launcher window")
    args = parser.parse_args()
    if not 0 <= args.port <= 65535 or (args.stop and args.port == 0):
        parser.error("Enter a valid editor port. Stopping the editor requires a specific port.")
    try:
        active = running_editor(args.port) if args.reuse or args.stop else None
        if args.stop:
            if active:
                stop_editor(active[0])
                print(f"Editor stopped on port {args.port}.", flush=True)
            else:
                print(f"The editor is already stopped on port {args.port}.", flush=True)
            return
        if THREE_INSTALLATION is None:
            parser.exit(1, t("Three.js fehlt. Nutze die Windows-Startdatei für die lokale Einrichtung "
                             "oder führe 'npm ci' im Editorordner aus ({0}).\n", ROOT))
        revision = editor_revision()
        if active:
            state, active_revision, has_launcher_window = active
            take_over = args.launcher_window and not has_launcher_window
            if active_revision == revision and not take_over and not (state / "stop").exists():
                open_editor(args.port, args.no_open, reused=True)
                return
            if active_revision != revision:
                print("Editor update detected.", flush=True)
            elif take_over:
                print("Moving the editor into this window.", flush=True)
            stop_editor(state)
        SERVER_STATE.mkdir(parents=True, exist_ok=True)
        handler = partial(EditorHandler, compiler=args.compiler.resolve(), seven_zip=args.seven_zip)
        bar_data = args.bar_data.resolve() if args.bar_data is not None else saved_bar_data()
        with TemporaryDirectory(prefix="editor-", dir=SERVER_STATE) as state_dir:
            state = Path(state_dir)
            with EditorServer(("127.0.0.1", args.port), handler, bar_data) as server:
                server.launch_info = {"instance": state.name, "revision": revision,
                                      "launcherWindow": args.launcher_window}
                if args.launcher_window:
                    print("Keep this window open while using the editor. Close it to stop the server.", flush=True)
                open_editor(server.server_port, args.no_open)
                server.serve_until_stopped(state / "stop")
    except KeyboardInterrupt:
        pass
    except (OSError, RuntimeError, ValueError) as error:
        if args.stop:
            parser.exit(1, f"Could not stop the editor: {error}\n")
        parser.exit(1, t('Der lokale Editor konnte nicht gestartet werden: {0}\n', error))


if __name__ == "__main__":
    main()
