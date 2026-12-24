"""Install the preview image used by BAR's local map picker."""

from editor_locale import translate as t

from pathlib import Path, PurePosixPath, PureWindowsPath
from tempfile import NamedTemporaryFile, TemporaryDirectory

from PIL import Image

from export_test_map import HEIGHT_STEP
from import_sd7 import MapInfo, diffuse_preview, extract_member, read_smf, read_smt, tile_table, zip_entries


PREVIEW_SIZE = 1024
EDITOR_PREVIEW = "BAR Karteneditor"


def minimap_image(seven_zip, archive, entries, member, data):
    width, height, _, _, _, table, minimap, _ = read_smf(data)
    if minimap:
        image = Image.frombytes("RGBA", (PREVIEW_SIZE, PREVIEW_SIZE),
                                data[minimap:minimap + PREVIEW_SIZE ** 2 // 2], "bcn", (1,)).convert("RGB")
    else:
        files, indices = tile_table(data, table, width, height)
        directory = PurePosixPath(member[0]).parent
        tiles = bytearray()
        with TemporaryDirectory() as work:
            target = Path(work) / "preview.smt"
            for name, count in files:
                relative = (directory / name).as_posix().lower()
                tile = entries.get(relative) or entries.get(name.lower())
                if tile is None:
                    raise ValueError(t('Vorschaukacheln fehlen: {0}', name))
                extract_member(seven_zip, archive, tile, target, 128 * 1024 * 1024)
                tiles.extend(read_smt(target.read_bytes(), count))
        image = diffuse_preview(tiles, indices, width, height)

    scale = PREVIEW_SIZE / max(width, height)
    return image.resize((round(width * scale), round(height * scale)), Image.Resampling.LANCZOS)


def install_lobby_preview(seven_zip, archive, bar_data, work):
    if not bar_data.is_dir():
        raise ValueError(t("Das lokale BAR-Datenverzeichnis fehlt."))
    entries = zip_entries(seven_zip, archive)
    maps = [value for key, value in entries.items() if key.endswith(".smf")]
    if len(maps) != 1 or "mapinfo.lua" not in entries:
        raise ValueError(t("Die Vorschau benötigt genau eine SMF-Karte und eine mapinfo.lua."))
    member = maps[0]
    with TemporaryDirectory(prefix="map-preview-", dir=work) as directory:
        root = Path(directory)
        smf, info_file = root / "map.smf", root / "mapinfo.lua"
        extract_member(seven_zip, archive, member, smf, 64 * 1024 * 1024)
        extract_member(seven_zip, archive, entries["mapinfo.lua"], info_file, 1024 * 1024)
        data = smf.read_bytes()
        width, height, *_ = read_smf(data)
        info = MapInfo(info_file, width * HEIGHT_STEP, height * HEIGHT_STEP)
        name = info.name
        if info.version and info.version not in name:
            name += " " + info.version
        filename = name.replace(" ", "_") + ".jpg"
        if any(c in filename for c in '\\/:*?"<>|') or any(ord(c) < 32 for c in filename) or PureWindowsPath(filename).is_reserved():
            raise ValueError(t("Der Kartenname enthält für die lokale Vorschau ungültige Zeichen."))

        destination = bar_data / "LuaMenu" / "Images" / "Minimaps" / filename
        if not destination.parent.resolve().is_relative_to(bar_data.resolve()):
            raise ValueError(t("Der Vorschauordner liegt außerhalb des BAR-Datenverzeichnisses."))
        if destination.is_file():
            with Image.open(destination) as existing:
                if existing.getexif().get(270) != EDITOR_PREVIEW:
                    return destination

        image = minimap_image(seven_zip, archive, entries, member, data)
        destination.parent.mkdir(parents=True, exist_ok=True)
        exif = Image.Exif()
        exif[270] = EDITOR_PREVIEW
        with NamedTemporaryFile(dir=destination.parent, suffix=".jpg", delete=False) as pending:
            pending_path = Path(pending.name)
        try:
            image.save(pending_path, format="JPEG", quality=90, exif=exif)
            pending_path.replace(destination)
        finally:
            pending_path.unlink(missing_ok=True)
    return destination
