"""Generate the editor's seamless SSMF detail textures and material distribution."""

from functools import lru_cache
from io import BytesIO
import math
import random

from PIL import Image, ImageChops


DETAIL_MARKER = "-- BAR Map Editor detail textures v1"
DETAIL_MASK = "maps/editor_detail_weights.png"
DETAIL_TILE = "maps/editor_detail_tiles.png"
DETAIL_NEUTRAL = "maps/editor_detail_neutral.png"
DETAIL_SPECULAR = "maps/editor_detail_specular.png"
TILE_SIZE = 256


def png(image):
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def periodic_noise(grid):
    frequency = len(grid)
    axis = []
    for pixel in range(TILE_SIZE):
        i, fraction = divmod(pixel * frequency, TILE_SIZE)
        t = fraction / TILE_SIZE
        axis.append((i, (i + 1) % frequency, t * t * (3 - 2 * t)))
    return [
        (grid[z0][x0] + (grid[z0][x1] - grid[z0][x0]) * u) * (1 - v) +
        (grid[z1][x0] + (grid[z1][x1] - grid[z1][x0]) * u) * v
        for z0, z1, v in axis for x0, x1, u in axis
    ]


@lru_cache(maxsize=1)
def detail_sources():
    rng = random.Random(44)
    grids = {name: [[rng.uniform(-1, 1) for _ in range(frequency)] for _ in range(frequency)]
             for name, frequency in (("clumps", 9), ("grain", 105), ("warp", 4), ("grit", 38), ("stone", 12))}
    grids["points"] = [[(rng.uniform(.15, .85), rng.uniform(.15, .85), rng.uniform(-1, 1)) for _ in range(7)]
                       for _ in range(7)]
    return grids


@lru_cache(maxsize=1)
def detail_pixels():
    sources = detail_sources()
    clumps, grain, sand_warp, grit, stone = (periodic_noise(sources[name])
                                            for name in ("clumps", "grain", "warp", "grit", "stone"))
    size = TILE_SIZE
    points = sources["points"]
    cells = len(points)
    pixels = bytearray(size * size * 4)
    for i in range(size * size):
        x, z = (i % size) / size, (i // size) / size
        blades = math.sin(math.tau * (43 * x + 17 * z) + clumps[i] * 5 + grit[i])
        grass = 11 * clumps[i] + 8 * blades + 5 * grain[i]
        ripple = math.tau * (11 * z + 3 * x + .24 * sand_warp[i])
        sand = 12 * math.sin(ripple) + 5 * math.sin(ripple * 2 + .75) + 2 * grain[i]
        earth = 10 * clumps[i] + 8 * grit[i] + 7 * grain[i] - 12 * max(0, -grit[i] - .4)
        sx, sz = x * cells, z * cells
        ix, iz = int(sx), int(sz)
        distances = []
        for row in range(iz - 1, iz + 2):
            for col in range(ix - 1, ix + 2):
                dx, dz, face = points[row % cells][col % cells]
                distances.append(((sx - col - dx) ** 2 + (sz - row - dz) ** 2, face))
        distances.sort()
        gap = distances[1][0] - distances[0][0]
        rock = 10 * stone[i] + 8 * grit[i] + 6 * distances[0][1] - 28 * max(0, 1 - gap / .19) ** 2
        for channel, relief in enumerate((grass, sand, earth, rock)):
            pixels[i * 4 + channel] = round(127.5 + relief)
    return bytes(pixels)


@lru_cache(maxsize=1)
def detail_tiles():
    return png(Image.frombytes("RGBA", (TILE_SIZE, TILE_SIZE), detail_pixels()))


CUSTOM_DETAIL_SIZE = 128
CUSTOM_DETAIL_STRENGTH = .65
DEFAULT_CUSTOM_DETAIL_PERIOD = 128
DEFAULT_CUSTOM_DETAIL_STRENGTH = 100
MAX_CUSTOM_DETAIL_PERIOD = 16384
MAX_CUSTOM_DETAIL_STRENGTH = 300


def repeat_detail_pattern(pattern, size, origin, period):
    source_size = pattern.width
    repeated = Image.new("L", size)
    width, height = size
    seed_width, seed_height = min(width, period), min(height, period)
    phase_x, phase_z = (coordinate % period for coordinate in origin)
    first_width = min(seed_width, period - phase_x)
    first_height = min(seed_height, period - phase_z)

    # Fill at most one period from the world-aligned phase. For large tiles, resample
    # only the part that intersects this patch, without allocating the whole period.
    for z, source_z, rows in ((0, phase_z, first_height), (first_height, 0, seed_height - first_height)):
        for x, source_x, columns in ((0, phase_x, first_width), (first_width, 0, seed_width - first_width)):
            if not rows or not columns:
                continue
            box = (source_x, source_z, source_x + columns, source_z + rows)
            if period == source_size:
                patch = pattern.crop(box)
            else:
                source = tuple(edge * source_size / period for edge in box)
                patch = pattern.resize((columns, rows), Image.Resampling.BILINEAR, box=source)
            repeated.paste(patch, (x, z))

    # Double the completed area each time. Tiny tiles remain cheap even on large maps.
    filled = seed_width
    while filled < width:
        columns = min(filled, width - filled)
        repeated.paste(repeated.crop((0, 0, columns, seed_height)), (filled, 0))
        filled += columns
    filled = seed_height
    while filled < height:
        rows = min(filled, height - filled)
        repeated.paste(repeated.crop((0, 0, width, rows)), (0, filled))
        filled += rows
    return repeated


BASE_GRAIN_SIZE = 256


def apply_base_grain(image, cells, pixels, coverage, size=BASE_GRAIN_SIZE):
    pattern = Image.frombytes("L", (size, size), pixels)
    mask = Image.frombytes("L", cells, coverage)
    # Work in rows of one grain tile so even a large map only needs the RGB image
    # and a few small working strips in memory.
    rows = BASE_GRAIN_SIZE
    for top in range(0, image.height, rows):
        bottom = min(image.height, top + rows)
        strip = (image.width, bottom - top)
        source = (0, top * cells[1] / image.height, cells[0], bottom * cells[1] / image.height)
        weight = mask.resize(strip, Image.Resampling.BILINEAR, box=source)
        if not weight.getbbox():
            continue
        texture = repeat_detail_pattern(pattern, strip, (0, top), size)
        light = ImageChops.multiply(weight, texture.point(lambda value: max(0, value - 128))).convert("RGB")
        dark = ImageChops.multiply(weight, texture.point(lambda value: max(0, 128 - value))).convert("RGB")
        patch = image.crop((0, top, image.width, bottom))
        image.paste(ImageChops.subtract(ImageChops.add(patch, light), dark), (0, top))
    return image


def repeat_custom_detail(tile, size, origin, period, rotation=0):
    pattern = Image.frombytes("L", (CUSTOM_DETAIL_SIZE, CUSTOM_DETAIL_SIZE), tile)
    rotation %= 360
    if rotation % 90 == 0:
        if rotation:
            turns = {90: Image.Transpose.ROTATE_270, 180: Image.Transpose.ROTATE_180, 270: Image.Transpose.ROTATE_90}
            pattern = pattern.transpose(turns[rotation])
        return repeat_detail_pattern(pattern, size, origin, period)

    # Inverse-map each output patch into the same periodic world-aligned image.
    # Work in blocks so a rotated, large map never needs a second full-size source.
    if period < pattern.width:
        pattern = pattern.resize((period, period), Image.Resampling.BILINEAR)
    source_period = pattern.width
    scale = source_period / period
    radians = math.radians(rotation)
    cosine, sine = math.cos(radians) * scale, math.sin(radians) * scale
    width, height = size
    repeated = Image.new("L", size)
    block = 512
    for z in range(0, height, block):
        rows = min(block, height - z)
        world_z = origin[1] + z
        for x in range(0, width, block):
            columns = min(block, width - x)
            world_x = origin[0] + x
            u = (cosine * world_x + sine * world_z) % source_period
            v = (cosine * world_z - sine * world_x) % source_period
            u_offsets = cosine * columns, sine * rows
            v_offsets = -sine * columns, cosine * rows
            left = math.floor(u + sum(min(0, offset) for offset in u_offsets)) - 1
            top = math.floor(v + sum(min(0, offset) for offset in v_offsets)) - 1
            right = math.ceil(u + sum(max(0, offset) for offset in u_offsets)) + 1
            bottom = math.ceil(v + sum(max(0, offset) for offset in v_offsets)) + 1
            source = repeat_detail_pattern(pattern, (right - left, bottom - top), (left, top), source_period)
            matrix = (cosine, sine, u - left, -sine, cosine, v - top)
            patch = source.transform((columns, rows), Image.Transform.AFFINE, matrix, Image.Resampling.BILINEAR)
            repeated.paste(patch, (x, z))
    return repeated


def bake_custom_detail(image, cells, coverage, tiles):
    ids_low, ids_high, opacity, _ = Image.frombytes("RGBA", cells, coverage).split()
    scale = image.width // cells[0]
    for material_id, (tile, period, strength, rotation) in tiles.items():
        if not strength:
            continue
        low = material_id & 255
        high = material_id >> 8
        mask = ImageChops.multiply(ids_low.point(lambda value: 255 if value == low else 0),
                                   ids_high.point(lambda value: 255 if value == high else 0))
        mask = ImageChops.multiply(mask, opacity)
        region = mask.getbbox()
        if not region:
            continue
        x0, z0, x1, z1 = (coordinate * scale for coordinate in region)
        size = (x1 - x0, z1 - z0)
        repeated = repeat_custom_detail(tile, size, (x0, z0), period, rotation)
        weight = mask.crop(region).resize(size, Image.Resampling.NEAREST)
        amount = CUSTOM_DETAIL_STRENGTH * strength / 100
        light = ImageChops.multiply(weight, repeated.point(lambda value: round(max(0, value - 128) * amount)))
        dark = ImageChops.multiply(weight, repeated.point(lambda value: round(max(0, 128 - value) * amount)))
        patch = image.crop((x0, z0, x1, z1))
        patch = ImageChops.subtract(ImageChops.add(patch, light.convert("RGB")), dark.convert("RGB"))
        image.paste(patch, (x0, z0))
    return image


def detail_assets(mask, size):
    return {
        DETAIL_MASK: png(Image.frombytes("RGBA", size, mask)),
        DETAIL_TILE: detail_tiles(),
        DETAIL_NEUTRAL: png(Image.new("RGB", (4, 4), (128, 128, 128))),
        DETAIL_SPECULAR: png(Image.new("RGB", (4, 4), (0, 0, 0))),
    }


def with_detail_settings(text):
    if DETAIL_MARKER in text:
        return text
    return f'''{DETAIL_MARKER}
local editorMapInfo = (function(...)
{text}
end)(...)
local resources = type(editorMapInfo.resources) == "table" and editorMapInfo.resources or {{}}
editorMapInfo.resources = resources
local specular
for key, value in pairs(resources) do
  local name = type(key) == "string" and key:lower() or ""
  if name == "speculartex" then specular = value end
  if name == "detailtex" or name == "speculartex" or name == "splatdetailtex" or name == "splatdistrtex"
      or name:match("^splatdetailnormal") then
    resources[key] = nil
  end
end
resources.detailTex = "{DETAIL_NEUTRAL}"
resources.specularTex = specular or "{DETAIL_SPECULAR}"
resources.splatDetailTex = "{DETAIL_TILE}"
resources.splatDistrTex = "{DETAIL_MASK}"
local splats = type(editorMapInfo.splats) == "table" and editorMapInfo.splats or {{}}
editorMapInfo.splats = splats
for key in pairs(splats) do
  local name = type(key) == "string" and key:lower() or ""
  if name == "texscales" or name == "texmults" then splats[key] = nil end
end
splats.texScales = {{0.014, 0.008, 0.012, 0.007}}
splats.texMults = {{0.56, 0.58, 0.48, 0.62}}
return editorMapInfo
'''
