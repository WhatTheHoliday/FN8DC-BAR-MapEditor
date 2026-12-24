"""Read installed BAR preview assets without adding them to the editor or map export."""

from editor_locale import translate as t

import gzip
from functools import lru_cache
from hashlib import sha256
from io import BytesIO
import re
import struct
import subprocess

from PIL import Image

from import_sd7 import closing, fields, tokens, zip_entries
from map_text import read_lua_string


MODEL_LIMIT = 8 * 1024 * 1024
TEXTURE_LIMIT = 32 * 1024 * 1024
TREE_MODELS = ("smallest", "small", "medium", "large")
NUMBERED_FEATURE = re.compile(
    r"""\bfor (\w+) = (\d+) , (\d+) do local name = (["'][\w]+["']) \. \. \1\b(?P<body>.*?)\b\w+ \[ name \] =""",
)
NUMBERED_OBJECT = re.compile(r"""\. object = (?:(["'][\w/]+["']) \. \. (\w+)|(name)) \. \. (["']\.s3o["'])""", re.I)


def read_gzip(path, limit):
    with gzip.open(path, "rb") as source:
        contents = source.read(limit + 1)
    if len(contents) > limit:
        raise ValueError(t("Die lokale Datei ist zu groß für die Modellvorschau."))
    return contents


@lru_cache(maxsize=3)
def game_files(data_dir):
    script = data_dir / "_script.txt"
    game = re.search(r"^\s*gametype\s*=\s*([^;]+)", script.read_text(encoding="utf-8", errors="replace"),
                     re.I | re.M) if script.is_file() else None
    installed = []
    for versions in sorted((data_dir / "rapid").glob("*/byar/versions.gz")):
        for line in read_gzip(versions, 32 * 1024 * 1024).decode("utf-8").splitlines():
            row = line.split(",", 3)
            if len(row) != 4 or not re.fullmatch(r"[a-f0-9]{32}", row[1]):
                continue
            package = data_dir / "packages" / f"{row[1]}.sdp"
            if package.is_file():
                installed.append((row[0], row[3], package))
    if not installed:
        return {}
    _, _, package = max(installed, key=lambda version: (
        bool(game and version[1].casefold() == game[1].strip().casefold()),
        version[0] in ("byar:test", "byar:stable", "byar:latest"), version[2].stat().st_mtime,
    ))
    manifest = read_gzip(package, 64 * 1024 * 1024)
    files = {}
    start = 0
    while start < len(manifest):
        length = manifest[start]
        end = start + length + 1
        if end + 24 > len(manifest):
            raise ValueError(t("Die Paketliste der BAR-Installation ist unvollständig."))
        name = manifest[start + 1:end].decode("utf-8", errors="replace").lower()
        if (name.startswith(("objects3d/", "unittextures/", "units/")) or
                name in ("gamedata/movedefs.lua", "language/de/units.json", "language/en/units.json")):
            digest = manifest[end:end + 16].hex()
            files[name] = data_dir / "pool" / digest[:2] / (digest[2:] + ".gz")
        start = end + 24
    return files


def bar_model(name):
    if re.fullmatch(r"treetype(?:[0-9]|1[0-5])", name):
        return f"fir_tree_{TREE_MODELS[int(name[8:]) % len(TREE_MODELS)]}.s3o"
    if name.startswith("rocks30_"):
        return f"rocks30/{name}.s3o"
    if name.startswith("pilha_crystal"):
        return f"{name[:-1]}_{name[-1]}.s3o"
    if name.startswith("raptor_egg_"):
        return "raptors/" + name.replace("raptor_egg_", "raptoregg_", 1) + ".s3o"
    if name == "editor_geovent":
        return "rocks30/rocks30_def_01.s3o"
    if name == "xmascomwreck":
        return "gingerbread.s3o"
    if name.startswith("candycane"):
        return "candycane.s3o" if name == "candycane1" else f"{name}.s3o"
    if name in {"armstone", "corstone", "legstone"}:
        return f"{name}.s3o"
    return None


def archive_bytes(seven_zip, archive, member, limit):
    name, size = member
    if not 0 < size <= limit:
        raise ValueError(t("Die Datei ist zu groß für die Modellvorschau."))
    contents = subprocess.run([seven_zip, "e", "-so", "-spd", "--", archive, name], capture_output=True,
                              check=True, timeout=30).stdout
    if len(contents) != size:
        raise ValueError(t("Die Datei für die Modellvorschau ist unvollständig."))
    return contents


@lru_cache(maxsize=16)
def map_files(seven_zip, archive):
    entries = zip_entries(seven_zip, archive)
    models = {}
    definitions = [member for key, member in entries.items() if key.startswith("features/") and key.endswith(".lua")]
    for member in definitions[:64]:
        if not 0 < member[1] <= 1024 * 1024:
            continue
        source = archive_bytes(seven_zip, archive, member, 1024 * 1024).decode("utf-8-sig", errors="replace")
        parts = tokens(source)
        for i in range(2, len(parts)):
            if parts[i][0] != "{" or parts[i - 1][0] != "=":
                continue
            key = parts[i - 2][0]
            try:
                if key == "]" and i >= 4 and parts[i - 4][0] == "[":
                    key = read_lua_string(parts[i - 3][0]) or ""
                if not re.fullmatch(r"[\w]+", key):
                    continue
                for field, value in fields(parts, i, closing(parts, i)):
                    if field == "object" and parts[value + 1][0] in (",", ";", "}"):
                        if model := read_lua_string(parts[value][0]):
                            models[key.lower()] = model.lower()
            except ValueError:
                continue
        # A common FeaturePlacer definition pattern builds names and model paths from a numeric suffix.
        lua = " ".join(part[0] for part in parts)
        for loop in NUMBERED_FEATURE.finditer(lua):
            variable, start, end, prefix = loop.group(1, 2, 3, 4)
            obj = NUMBERED_OBJECT.search(loop["body"])
            if not obj or (not obj[3] and obj[2] != variable):
                continue
            prefix = read_lua_string(prefix)
            model_prefix = prefix if obj[3] else read_lua_string(obj[1])
            for number in range(int(start), min(int(end), int(start) + 99) + 1):
                models[f"{prefix}{number}".lower()] = f"{model_prefix}{number}.s3o".lower()
    return entries, models


def s3o_textures(data):
    if len(data) < 52 or not data.startswith(b"Spring unit\0") or struct.unpack_from("<i", data, 12)[0] != 0:
        raise ValueError(t("Ungültiges S3O-Modell."))
    textures = []
    for offset in struct.unpack_from("<2i", data, 44):
        end = data.find(b"\0", offset, offset + 512) if offset >= 52 else -1
        name = data[offset:end].decode("ascii", errors="replace").lower() if end > offset else ""
        textures.append(name.replace("\\", "/"))
    return textures


def read_asset(seven_zip, source, limit):
    if isinstance(source, tuple):
        archive, member = source
        return archive_bytes(seven_zip, archive, member, limit)
    return read_gzip(source, limit)


@lru_cache(maxsize=24)
def preview_texture(seven_zip, primary, secondary):
    if primary is None:
        raise LookupError("Keine Modelltextur gefunden.")
    with Image.open(BytesIO(read_asset(seven_zip, primary, TEXTURE_LIMIT))) as image:
        if image.width * image.height > 32_000_000:
            raise ValueError(t("Die Modelltextur ist zu groß."))
        # S3O stores its team-color mask in the diffuse alpha channel.
        color = image.convert("RGB")
        color.thumbnail((1024, 1024))
    if secondary:
        with Image.open(BytesIO(read_asset(seven_zip, secondary, TEXTURE_LIMIT))) as image:
            if image.width * image.height <= 32_000_000 and "A" in image.getbands():
                alpha = image.getchannel("A")
                if alpha.getextrema() != (255, 255):
                    color.putalpha(alpha.resize(color.size, Image.Resampling.BILINEAR))
    output = BytesIO()
    color.save(output, "PNG")
    return output.getvalue()


@lru_cache(maxsize=48)
def preview_model(seven_zip, data_dir, archive, name):
    try:
        game = game_files(data_dir)
    except (OSError, ValueError):
        game = {}
    entries, models = map_files(seven_zip, archive) if archive else ({}, {})

    def find_asset(path):
        member = entries.get(path)
        return (archive, member) if member else game.get(path)

    model = models.get(name) or bar_model(name) or f"{name}.s3o"
    if not model.endswith(".s3o"):
        raise LookupError(t("Für dieses Objekt gibt es keine S3O-Vorschau."))
    source = find_asset("objects3d/" + model.removeprefix("objects3d/"))
    if source is None:
        raise LookupError(t("Modell fehlt in der lokalen BAR-Installation oder im Kartenarchiv."))
    data = read_asset(seven_zip, source, MODEL_LIMIT)
    primary, secondary = (find_asset("unittextures/" + name.removeprefix("unittextures/"))
                          for name in s3o_textures(data))
    texture_id = sha256(repr((primary, secondary)).encode()).hexdigest() if primary else None
    return data, primary, secondary, texture_id
