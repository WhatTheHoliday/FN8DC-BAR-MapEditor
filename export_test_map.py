"""Build and package the first original BAR editor test map."""

import argparse
import math
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

from PIL import Image, ImageDraw
from archive_tool import ArchiveToolError, resolve_seven_zip
from editor_locale import translate as t
from map_detail import detail_assets, with_detail_settings
from map_features import add_features
from map_text import lua_string
from map_unit_speed import DEFAULT_UNIT_SPEED, UNIT_SPEED_GADGET, unit_speed_gadget


TEXTURE_LIBRARY_MEMBER = "bar-editor/textures.json"

ROOT = Path(__file__).resolve().parent
DEFAULT_DATA = ROOT.parent / "Beyond-All-Reason" / "data"
COMPILER_FOLDERS = (
    ROOT / ".tools" / "pymapconv-v0.6.3",
    ROOT / ".tools" / "editor-runtime" / "pymapconv-v0.6.3",
)
DEFAULT_COMPILER = next((folder / "pymapconv.exe" for folder in COMPILER_FOLDERS
                         if (folder / "pymapconv.exe").is_file() and (folder / "nvdxt.exe").is_file()),
                        COMPILER_FOLDERS[0] / "pymapconv.exe")
MAP_NAME = "BAR Editor - Kiesbecken"
MAP_DESCRIPTION = "Procedural 1v1 test map for the BAR Map Editor"
DEFAULT_MAP_AUTHOR = "BAR Map Editor"
DEFAULT_MAX_METAL = 2.4
LEGACY_EXTRACTOR_RADIUS = 56
DEFAULT_EXTRACTOR_RADIUS = 64
MEX_LAYOUT_VERSION = 2
MEX_LAYOUT_MARKER = f"-- BAR Map Editor mex layout {MEX_LAYOUT_VERSION}"
DEFAULT_MIN_WIND, DEFAULT_MAX_WIND = 5, 25
VERSION = "v0.1"
MAP_STEM = "bar_editor_kiesbecken_v0_1"
SIZE = 4
SIZE_UNIT = 512
HEIGHT_STEP = 8
WORLD_SIZE = SIZE * SIZE_UNIT
HEIGHT_CELLS = WORLD_SIZE // HEIGHT_STEP
MAX_MAP_SIZE = 32  # Maximum dimensions accepted by the BAR map checklist.
BASE_TEXTURE = (0, 0, 0, 0, HEIGHT_CELLS - 1, HEIGHT_CELLS - 1)
METAL_CELL = 16
METAL_RADIUS = 3
MIN_HEIGHT, MAX_HEIGHT = 24, 800
LEGACY_MAX_HEIGHT = 152
METAL_INTENSITY = 30
STARTS = ((392, 1032), (1656, 1016))
WEST_SPOTS = ((296, 888), (296, 1176), (568, 1032), (760, 600))
METAL_SPOTS = WEST_SPOTS + tuple((WORLD_SIZE - x, WORLD_SIZE - z) for x, z in WEST_SPOTS)


def default_metal_profile(extractor_radius=DEFAULT_EXTRACTOR_RADIUS):
    radius = METAL_RADIUS
    size = 2 * radius + 1
    mask = Image.new("L", (size, size))
    ImageDraw.Draw(mask).ellipse((0, 0, size - 1, size - 1), fill=METAL_INTENSITY)
    points = [(x - radius, z - radius, mask.getpixel((x, z)))
              for z in range(size) for x in range(size) if mask.getpixel((x, z))]
    # Metal texels are centered half a cell away from the adjacent T1 build-grid positions.
    half_cell = METAL_CELL / 2
    compatible = [(x, z, value) for x, z, value in points
                  if math.hypot(abs(x) * METAL_CELL + half_cell, abs(z) * METAL_CELL + half_cell) < extractor_radius]
    return compatible or [(0, 0, METAL_INTENSITY)]


def make_terrain():
    height_cells = HEIGHT_CELLS
    heightmap = Image.new("I;16", (height_cells + 1, height_cells + 1))
    diffuse = Image.new("RGB", (height_cells, height_cells))
    heights = heightmap.load()
    colors = diffuse.load()
    for z in range(height_cells + 1):
        nz = z / height_cells - 0.5
        for x in range(height_cells + 1):
            nx = x / height_cells - 0.5
            hills = (math.exp(-((nx - 0.12) ** 2 + (nz - 0.28) ** 2) / 0.018)
                     + math.exp(-((nx + 0.12) ** 2 + (nz + 0.28) ** 2) / 0.018))
            height = 0.10 + 0.64 * hills + 0.17 * (2 * nz) ** 6
            legacy_sample = round(height * 65535)
            heights[x, z] = round(legacy_sample * (LEGACY_MAX_HEIGHT - MIN_HEIGHT) / (MAX_HEIGHT - MIN_HEIGHT))
            if x < height_cells and z < height_cells:
                mottling = math.cos(53 * nx + 37 * nz) * math.cos(61 * nz - 39 * nx)
                colors[x, z] = (round(108 + 53 * height + 6 * mottling),
                                round(128 - 10 * height + 7 * mottling),
                                round(84 + 24 * height + 4 * mottling))

    return heightmap, diffuse


def project_texture(diffuse, width, depth, source):
    ox, oz, left, top, right, bottom = source
    columns = [max(left, min(right, x + ox)) for x in range(width)]
    rows = [max(top, min(bottom, z + oz)) for z in range(depth)]
    pixels = diffuse.load()
    projected = Image.new("RGB", (width, depth))
    projected.putdata([pixels[x, z] for z in rows for x in columns])
    return projected


def make_inputs(work, metal_spots, height_data, size, texture_source, texture_data=None, metal_strengths=None,
                extractor_radius=DEFAULT_EXTRACTOR_RADIUS, full_texture=None):
    if height_data is None or (texture_data is None and full_texture is None):
        heightmap, diffuse = make_terrain()
    world_x, world_z = (axis * SIZE_UNIT for axis in size)
    cells_x, cells_z = world_x // HEIGHT_STEP, world_z // HEIGHT_STEP
    if height_data is not None:
        heightmap = Image.frombytes("I;16", (cells_x + 1, cells_z + 1), height_data)
    if full_texture is not None:
        texture = full_texture
    elif texture_data is not None:
        diffuse = Image.frombytes("RGB", (cells_x, cells_z), texture_data)
    elif size != (SIZE, SIZE) or texture_source != BASE_TEXTURE:
        diffuse = project_texture(diffuse, cells_x, cells_z, texture_source)
    if full_texture is None:
        texture = diffuse.resize((world_x, world_z), Image.Resampling.BICUBIC)
    texture.save(work / "diffuse.bmp")
    heightmap.save(work / "height.png")

    # Write directly to Recoil's 16-world-unit metal grid to avoid resampling.
    metal = Image.new("RGB", (world_x // METAL_CELL, world_z // METAL_CELL))
    strengths = metal_strengths or {}
    profile = default_metal_profile(extractor_radius)
    for x, z in sorted(metal_spots, key=lambda spot: strengths.get(tuple(spot), METAL_INTENSITY)):
        px, pz = x // METAL_CELL, z // METAL_CELL
        intensity = strengths.get((x, z), METAL_INTENSITY)
        for dx, dz, _ in profile:
            if 0 <= px + dx < metal.width and 0 <= pz + dz < metal.height:
                metal.putpixel((px + dx, pz + dz), (intensity, 0, 0))
    metal.save(work / "metal.bmp")


def make_mapinfo(map_name, map_stem, starts, description=MAP_DESCRIPTION, short_name="", *,
                 author=DEFAULT_MAP_AUTHOR, max_metal=DEFAULT_MAX_METAL, extractor_radius=DEFAULT_EXTRACTOR_RADIUS,
                 min_wind=DEFAULT_MIN_WIND, max_wind=DEFAULT_MAX_WIND):
    teams = "\n".join(
        f"    [{team}] = {{ startPos = {{ x = {x}, z = {z} }} }},"
        for team, (x, z) in enumerate(starts)
    )
    return f'''{MEX_LAYOUT_MARKER}
return {{
  name = {lua_string(map_name)},
  version = "{VERSION}",
  shortname = {lua_string(short_name)},
  description = {lua_string(description)},
  author = {lua_string(author)},
  modType = 3,
  mapFile = "maps/{map_stem}.smf",
  maxMetal = {max_metal},
  extractorRadius = {extractor_radius},
  autoShowMetal = true,
  atmosphere = {{ minWind = {min_wind}, maxWind = {max_wind} }},
  teams = {{
{teams}
  }},
}}
'''


def compile_map(compiler, work, smf, low, high, log):
    texture_compiler = compiler.with_name("nvdxt.exe")
    if not compiler.is_file() or not texture_compiler.is_file():
        raise ValueError(t("PyMapConv oder nvdxt.exe fehlt. Starte den Editor mit der Windows-Startdatei, "
                           "um PyMapConv lokal einzurichten, oder gib einen Pfad mit --compiler an."))
    smt = smf.with_suffix(".smt")
    # PyMapConv creates a fixed ./temp directory and looks up nvdxt.exe in its working directory.
    shutil.copyfile(texture_compiler, work / "nvdxt.exe")
    # Recoil places water at Y=0, so encode terrain relative to the chosen water level.
    command = [compiler, "-o", smf, "-t", work / "diffuse.bmp", "-a", work / "height.png",
               "-m", work / "metal.bmp", f"-n={low}", f"-x={high}", "-g", ""]
    # PyMapConv 0.6.3 exits with 1 on the CLI even after a successful export.
    result = subprocess.run(command, cwd=work, capture_output=True, text=True,
                            errors="replace", timeout=180)
    compiler_output = result.stdout + result.stderr
    log.write_text(compiler_output, encoding="utf-8")
    if (result.returncode not in (0, 1) or not smf.is_file() or not smt.is_file()
            or "All Done!" not in result.stdout or "Traceback" in compiler_output):
        raise RuntimeError(f"PyMapConv failed; see {log}")
    with smf.open("rb") as smf_file, smt.open("rb") as smt_file:
        if (smf_file.read(16) != b"spring map file\0" or
                smt_file.read(16) != b"spring tilefile\0"):
            raise RuntimeError("Unexpected SMF/SMT magic; refusing to publish the archive")
    return smf, smt


def compile_diffuse(compiler, output, size, image):
    work = output / "texture-compiler"
    work.mkdir(parents=True)
    width, height = (axis * SIZE_UNIT // HEIGHT_STEP for axis in size)
    make_inputs(work, (), bytes(2 * (width + 1) * (height + 1)), size, BASE_TEXTURE, full_texture=image)
    return compile_map(compiler, work, work / "diffuse.smf", MIN_HEIGHT, MAX_HEIGHT, output / "pymapconv.log")


def export_map(compiler, seven_zip, output, *, metal_spots=METAL_SPOTS,
               map_name=MAP_NAME, map_stem=MAP_STEM, height_data=None,
               size=(SIZE, SIZE), starts=STARTS, texture_source=BASE_TEXTURE, texture_data=None,
               water_level=0, height_range=None, description=MAP_DESCRIPTION, short_name="", map_setup=None,
               metal_strengths=None, features=(), full_texture=None, detail_mask=None, texture_library=None):
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="export-", dir=output) as temp:
        work = Path(temp)
        package = work / "package"
        maps = package / "maps"
        maps.mkdir(parents=True)
        setup = dict(map_setup or {})
        speed = setup.pop("unit_speed_percent", DEFAULT_UNIT_SPEED)
        make_inputs(work, metal_spots, height_data, size, texture_source, texture_data, metal_strengths,
                    setup.get("extractor_radius", DEFAULT_EXTRACTOR_RADIUS), full_texture)
        info = make_mapinfo(map_name, map_stem, starts, description, short_name, **setup)
        if detail_mask is not None:
            detail_size = tuple(axis * SIZE_UNIT // HEIGHT_STEP for axis in size)
            for name, contents in detail_assets(detail_mask, detail_size).items():
                (package / name).write_bytes(contents)
            info = with_detail_settings(info)
        (package / "mapinfo.lua").write_text(info, encoding="utf-8")

        smf = maps / f"{map_stem}.smf"
        # Recoil places water at Y=0, so encode terrain relative to the chosen water level.
        low, high = height_range or (MIN_HEIGHT, MAX_HEIGHT)
        compile_map(compiler, work, smf, low - water_level, high - water_level, output / "pymapconv.log")
        if features:
            data = bytearray(smf.read_bytes())
            add_features(data, features)
            smf.write_bytes(data)

        archive = work / f"{map_stem}.sd7"
        members = ["mapinfo.lua", "maps"]
        if texture_library is not None:
            library = package / TEXTURE_LIBRARY_MEMBER
            library.parent.mkdir()
            library.write_bytes(texture_library)
            members.append(TEXTURE_LIBRARY_MEMBER)
        if speed != DEFAULT_UNIT_SPEED:
            gadget = package / UNIT_SPEED_GADGET
            gadget.parent.mkdir(parents=True)
            gadget.write_bytes(unit_speed_gadget(speed))
            members.append(UNIT_SPEED_GADGET)
        subprocess.run([seven_zip, "a", "-t7z", "-mx=5", "-bd", "-bso0", archive,
                        *members], cwd=package, check=True)
        subprocess.run([seven_zip, "t", "-bso0", archive], check=True)
        target = output / archive.name
        archive.replace(target)
    return target


def install_map(archive, data):
    maps = data / "maps"
    if not maps.is_dir():
        raise RuntimeError(f"BAR maps directory missing: {maps}")
    target = maps / archive.name
    with tempfile.TemporaryDirectory(prefix="map-export-", dir=maps) as temp:
        incoming = Path(temp) / archive.name
        shutil.copyfile(archive, incoming)
        try:
            incoming.replace(target)
        except PermissionError as error:
            raise RuntimeError(f"Cannot replace {target}. Close any match using this map and retry.") from error
    return target


def write_startscript(output, data):
    # The last local start script identifies a game version already in BAR's Rapid cache.
    previous_script = (data / "_script.txt").read_text(encoding="utf-8-sig", errors="replace")
    game = re.search(r"^\s*gametype\s*=\s*(Beyond All Reason[^;{}\r\n]*);", previous_script, re.I | re.M)
    if not game:
        raise RuntimeError("No installed BAR game version found in data/_script.txt")
    startscript = output / "start-test-match.txt"
    startscript.write_text(f'''[GAME]
{{
  GameType={game[1]};
  MapName={MAP_NAME} {VERSION};
  IsHost=1;
  HostIP=127.0.0.1;
  HostPort=0;
  MyPlayerName=Player;
  StartPosType=0;
  RecordDemo=0;
  [PLAYER0] {{ Name=Player; Team=0; }}
  [AI0] {{ Name=SimpleAI; ShortName=SimpleAI; Team=1; Host=0; }}
  [TEAM0] {{ TeamLeader=0; AllyTeam=0; Side=Armada; RGBColor=0.25 0.58 0.95; }}
  [TEAM1] {{ TeamLeader=0; AllyTeam=1; Side=Cortex; RGBColor=0.95 0.36 0.28; }}
  [ALLYTEAM0] {{ NumAllies=0; }}
  [ALLYTEAM1] {{ NumAllies=0; }}
}}
''', encoding="utf-8")
    return startscript


def launch_match(data, engine, startscript, run_dir):
    settings = run_dir / "springsettings.cfg"
    font = (engine.parent / "fonts" / "FreeSansBold.otf").as_posix()
    settings.write_text(f"""Fullscreen = 0
XResolutionWindowed = 1280
YResolutionWindowed = 800
FontFile = {font}
SmallFontFile = {font}
SpringData = {data.as_posix()};{engine.parent.as_posix()}
""", encoding="utf-8")
    return subprocess.Popen([engine, "--only-local", "--isolation", "--isolation-dir", data,
                             "--write-dir", run_dir, "--config", settings, startscript],
                            cwd=engine.parent)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--compiler", type=Path, default=DEFAULT_COMPILER)
    parser.add_argument("--seven-zip", type=Path, help="Use a specific 7-Zip console executable")
    parser.add_argument("--output", type=Path, default=ROOT / "build")
    parser.add_argument("--bar-data", type=Path, default=DEFAULT_DATA)
    parser.add_argument("--install", action="store_true", help="Copy the map to BAR and write a 1v1 start script")
    parser.add_argument("--play", action="store_true", help="Install the map and open a local 1v1 against SimpleAI")
    parser.add_argument("--engine", type=Path, help="Use this spring.exe with --play")
    args = parser.parse_args()
    try:
        seven_zip = resolve_seven_zip(args.seven_zip)
        archive = export_map(args.compiler.resolve(), seven_zip, args.output.resolve())
        print(f"Export: {archive}")
        if args.install or args.play:
            from map_preview import install_lobby_preview

            data = args.bar_data.resolve()
            startscript = write_startscript(archive.parent, data)
            print(f"Installed: {install_map(archive, data)}")
            try:
                preview = install_lobby_preview(seven_zip, archive, data, archive.parent)
                print(f"BAR map preview: {preview}")
            except (OSError, ValueError, subprocess.SubprocessError) as error:
                print(f"BAR map preview could not be saved: {error}")
            print(f"Start script: {startscript}")
        if args.play:
            engine = args.engine.resolve() if args.engine else max(data.glob("engine/recoil_*/spring.exe"), default=None)
            if engine is None or not engine.is_file():
                raise RuntimeError("No Recoil installation found; pass --engine with the path to spring.exe")
            run_dir = Path(tempfile.mkdtemp(prefix="match-", dir=archive.parent))
            process = launch_match(data, engine, startscript, run_dir)
            print(f"Recoil PID {process.pid}; log: {run_dir / 'infolog.txt'}")
    except (ArchiveToolError, OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
