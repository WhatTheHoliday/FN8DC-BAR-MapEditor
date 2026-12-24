"""Prepare a full-map image without routing it through the editor's coarse color grid."""

from editor_locale import translate as t

import math

from PIL import Image, ImageChops, ImageDraw, ImageOps, JpegImagePlugin, PngImagePlugin, WebPImagePlugin

from export_test_map import HEIGHT_STEP, MAX_MAP_SIZE, SIZE_UNIT

MAX_MAP_IMAGE_SIDE = MAX_MAP_SIZE * SIZE_UNIT
# Allow a full-resolution uncompressed-equivalent 16-bit RGBA PNG plus container overhead.
MAX_MAP_IMAGE_BYTES = 8 * MAX_MAP_IMAGE_SIDE ** 2 + 16 * 1024 ** 2


def resize_with_edges(image, size, shift, *, extend=True):
    width, height = size
    dx, dz = shift
    x0, z0 = max(0, -dx), max(0, -dz)
    x1, z1 = min(image.width, width - dx), min(image.height, height - dz)
    left, top, right, bottom = x0 + dx, z0 + dz, x1 + dx, z1 + dz
    output = Image.new(image.mode, size)
    if (x0, z0, x1, z1) == (0, 0, image.width, image.height):
        patch = image
    else:
        # This crop can itself be larger than Pillow's generic decompression limit.
        # These dimensions are derived from the validated map projection.
        patch = image.transform((x1 - x0, z1 - z0), Image.Transform.AFFINE,
                                (1, 0, x0, 0, 1, z0), Image.Resampling.NEAREST)
    output.paste(patch, (left, top))
    if not extend:
        return output
    if left:
        output.paste(output.crop((left, top, left + 1, bottom)).resize((left, bottom - top), Image.Resampling.NEAREST), (0, top))
    if right < width:
        output.paste(output.crop((right - 1, top, right, bottom)).resize((width - right, bottom - top), Image.Resampling.NEAREST), (right, top))
    if top:
        output.paste(output.crop((0, top, width, top + 1)).resize((width, top), Image.Resampling.NEAREST), (0, 0))
    if bottom < height:
        output.paste(output.crop((0, bottom - 1, width, bottom)).resize((width, height - bottom), Image.Resampling.NEAREST), (0, bottom))
    return output


def mirror_image(image, axes):
    x, z = axes
    w, h = image.size
    if x:
        left = w // 2 if x > 0 else 0
        image.paste(ImageOps.mirror(image.crop((left, 0, left + w // 2, h))), (w // 2 - left, 0))
    if z:
        top = h // 2 if z > 0 else 0
        image.paste(ImageOps.flip(image.crop((0, top, w, top + h // 2))), (0, h // 2 - top))


def valid_ring(operation):
    count, source = operation.get("count"), operation.get("source")
    return type(count) is int and 5 <= count <= 32 and type(source) is int and 0 <= source < count


def valid_centered_mirror(operation):
    angle, side = operation.get("angle"), operation.get("side")
    return type(angle) is int and 0 <= angle < 180 and type(side) is int and side in (-1, 1)


def centered_mirror_axes(operation):
    angle = math.radians(operation["angle"])
    nx, nz = (-1, 0) if operation["angle"] == 90 else (-math.sin(angle), math.cos(angle))
    if operation["kind"] == "point":
        return nx, nz, -1, 0, -1
    return nx, nz, 1 - 2 * nx * nx, -2 * nx * nz, 1 - 2 * nz * nz


def centered_mirror_image(image, operation):
    image = image.convert("RGBA")
    width, depth = image.size
    cx, cz = width / 2, depth / 2
    nx, nz, xx, xz, zz = centered_mirror_axes(operation)
    copy = image.transform(image.size, Image.Transform.AFFINE,
                           (xx, xz, cx - xx * cx - xz * cz, xz, zz, cz - xz * cx - zz * cz),
                           Image.Resampling.BICUBIC)
    mask = Image.new("1", image.size)
    draw = ImageDraw.Draw(mask)
    side, point = operation["side"], operation["kind"] == "point"
    for z in range(depth):
        dz = z + .5 - cz
        if abs(nx) < 1e-8:
            if dz * nz * side > 0 or (dz == 0 and not point):
                draw.line((0, z, width - 1, z), fill=1)
            elif dz == 0:
                first, last = (math.ceil(cx - .5), width - 1) if nz * side > 0 else (0, math.floor(cx - .5))
                draw.line((first, z, last, z), fill=1)
            continue
        boundary = cx - .5 - dz * nz / nx
        column = round(boundary)
        tie_on_source = (not point or (nz * (column + .5 - cx) - nx * dz) * side >= 0)
        if abs(boundary - column) < 1e-8:
            boundary = column
            first = column if tie_on_source else column + 1
            last = column if tie_on_source else column - 1
        else:
            first, last = math.ceil(boundary), math.floor(boundary)
        left, right = (max(0, first), width - 1) if nx * side > 0 else (0, min(width - 1, last))
        if left <= right:
            draw.line((left, z, right, z), fill=1)
    copy.paste(image, mask=mask)
    return copy


def ring_image(image, count, source):
    """Rotate the source wedge at the resolution of the original map image."""
    image = image.convert("RGBA")
    w, h = image.size
    cx, cz = w / 2, h / 2
    result = Image.new("RGBA", (w, h))
    step = math.tau / count
    reach = math.hypot(w, h)
    edges = [(cx + reach * math.cos(-math.pi / 2 + (i - .5) * step),
              cz + reach * math.sin(-math.pi / 2 + (i - .5) * step)) for i in range(count)]
    for i, edge in enumerate(edges):
        polygon = [(cx, cz), edge, edges[(i + 1) % count]]
        left = max(0, math.floor(min(x for x, _ in polygon)))
        top = max(0, math.floor(min(z for _, z in polygon)))
        right = min(w, math.ceil(max(x for x, _ in polygon)))
        bottom = min(h, math.ceil(max(z for _, z in polygon)))
        size = (right - left, bottom - top)
        mask = Image.new("1", size)
        ImageDraw.Draw(mask).polygon([(x - left, z - top) for x, z in polygon], fill=1)
        angle = (source - i) * step
        cos, sin = math.cos(angle), math.sin(angle)
        tile = image.transform(size, Image.Transform.AFFINE,
                               (cos, -sin, cx + cos * (left - cx) - sin * (top - cz),
                                sin, cos, cz + sin * (left - cx) + cos * (top - cz)),
                               Image.Resampling.BICUBIC)
        result.paste(tile, (left, top), mask)
    return result


def project_image(image, size, pose, *, contain=False):
    width, height = size
    radians = math.radians(pose["rotation"])
    cos = math.cos(radians) / pose["scale"]
    sin = math.sin(radians) / pose["scale"]
    x = width / 2 + pose["x"]
    z = height / 2 + pose["z"]
    sx, sz = image.width / width, image.height / height
    if contain:
        sx = sz = max(sx, sz)
    # Pillow samples the source with the inverse of the browser's clockwise transform.
    coefficients = (sx * cos, sx * sin, image.width / 2 - sx * (cos * x + sin * z),
                    -sz * sin, sz * cos, image.height / 2 + sz * (sin * x - cos * z))
    if image.mode != "RGBA":
        image = image.convert("RGBA")
    return image.transform(size, Image.Transform.AFFINE, coefficients, Image.Resampling.BICUBIC)


def validate_projection(projection, expected_size):
    def pair(values):
        return isinstance(values, list) and len(values) == 2 and all(type(value) is int for value in values)

    def valid_size(values):
        return pair(values) and all(2 * SIZE_UNIT <= axis <= MAX_MAP_SIZE * SIZE_UNIT
                                    and axis % (2 * SIZE_UNIT) == 0 for axis in values)

    error = t("Die Projektion des Kartenbilds ist ungültig.")
    if (not isinstance(projection, dict) or not valid_size(projection.get("size")) or
            projection.get("fit") not in (None, "contain")):
        raise ValueError(error)
    operations = projection.get("operations")
    if not isinstance(operations, list):
        raise ValueError(error)
    size = projection["size"]
    for operation in operations:
        if not isinstance(operation, dict):
            raise ValueError(error)
        if operation.get("kind") == "mirror":
            axes = operation.get("axes")
            if not pair(axes) or not any(axes) or any(axis not in (-1, 0, 1) for axis in axes):
                raise ValueError(error)
        elif operation.get("kind") == "ring":
            if not valid_ring(operation):
                raise ValueError(error)
        elif operation.get("kind") in ("axis", "point"):
            if not valid_centered_mirror(operation):
                raise ValueError(error)
        elif operation.get("kind") == "resize":
            new_size, shift = operation.get("size"), operation.get("shift")
            if not valid_size(new_size) or not pair(shift) or any(
                offset % HEIGHT_STEP or not -old < offset < new
                for old, new, offset in zip(size, new_size, shift)
            ):
                raise ValueError(error)
            size = new_size
        elif operation.get("kind") == "transform":
            pose = operation.get("pose")
            bounds = {"x": 4 * MAX_MAP_SIZE * SIZE_UNIT, "z": 4 * MAX_MAP_SIZE * SIZE_UNIT,
                      "rotation": 360, "scale": 32}
            if not isinstance(pose, dict) or any(
                type(pose.get(key)) not in (int, float) or not -limit <= pose[key] <= limit
                for key, limit in bounds.items()
            ) or not .01 <= pose["scale"] <= 32:
                raise ValueError(error)
        else:
            raise ValueError(error)
    if tuple(size) != expected_size:
        raise ValueError(error)


def decode_map_image(stream, *, keep_alpha):
    prefix = stream.read(16)
    stream.seek(0)
    error = t("Das Kartenbild konnte nicht gelesen werden. Unterstützt werden PNG, JPEG und WebP.")
    if prefix.startswith(b"\x89PNG\r\n\x1a\n"):
        decoder = PngImagePlugin.PngImageFile
    elif prefix.startswith(b"\xff\xd8\xff"):
        decoder = JpegImagePlugin.JpegImageFile
    elif WebPImagePlugin.SUPPORTED and prefix.startswith(b"RIFF") and prefix[8:12] == b"WEBP":
        decoder = WebPImagePlugin.WebPImageFile
    else:
        raise ValueError(error)
    try:
        # Open the selected decoder and bound the dimensions before decoding pixels
        # without raising Pillow's process-wide limit for unrelated image inputs.
        with decoder(stream) as opened:
            if opened.width * opened.height > MAX_MAP_IMAGE_SIDE ** 2:
                raise ValueError(t('Das Kartenbild darf höchstens {0} Pixel enthalten.', MAX_MAP_IMAGE_SIDE ** 2))
            opened.load()
            image = ImageOps.exif_transpose(opened) if opened.getexif().get(274) in range(2, 9) else opened
            if "A" in image.getbands() or "transparency" in image.info:
                rgba = image if image.mode == "RGBA" else image.convert("RGBA")
                if keep_alpha:
                    return rgba
                rgb = Image.new("RGB", rgba.size)
                rgb.paste(rgba, mask=rgba.getchannel("A"))
                return rgb
            return image if image.mode == "RGB" else image.convert("RGB")
    except (OSError, EOFError, SyntaxError, Image.DecompressionBombError) as cause:
        raise ValueError(error) from cause


def compose_map_image(stream, projection, size, painted, reference, underlay=None):
    contain = projection.get("fit") == "contain"
    image = decode_map_image(stream, keep_alpha=contain)

    frame = tuple(projection["size"])
    operations = projection["operations"]
    first_transform = bool(operations and operations[0]["kind"] == "transform")
    if image.size != frame and not first_transform:
        if contain:
            image = project_image(image, frame, {"x": 0, "z": 0, "rotation": 0, "scale": 1}, contain=True)
        else:
            image = image.resize(frame, Image.Resampling.LANCZOS)
    for index, operation in enumerate(operations):
        if operation["kind"] == "resize":
            if contain and image.mode != "RGBA":
                image = image.convert("RGBA")
            image = resize_with_edges(image, operation["size"], operation["shift"], extend=not contain)
            frame = tuple(operation["size"])
        elif operation["kind"] == "transform":
            image = project_image(image, frame, operation["pose"], contain=contain and index == 0)
        elif operation["kind"] == "ring":
            image = ring_image(image, operation["count"], operation["source"])
        elif operation["kind"] in ("axis", "point"):
            image = centered_mirror_image(image, operation)
        else:
            mirror_image(image, operation["axes"])
    cells = tuple(axis // HEIGHT_STEP for axis in size)
    if image.mode == "RGBA":
        fallback = reference if any(op["kind"] in ("ring", "axis", "point") for op in projection["operations"]) else underlay
        background = Image.frombytes("RGB", cells, fallback).resize(size, Image.Resampling.BICUBIC)
        background.paste(image, mask=image.getchannel("A"))
        image = background
    return image if reference is None else paint_diffuse(image, cells, painted, reference)


def paint_diffuse(image, cells, painted, reference):
    if painted != reference:
        edited = Image.frombytes("RGB", cells, painted)
        original = Image.frombytes("RGB", cells, reference)
        r, g, b = ImageChops.difference(original, edited).split()
        dirty = ImageChops.lighter(r, ImageChops.lighter(g, b)).point(lambda value: 255 if value else 0)
        bounds = dirty.getbbox()
        if bounds:
            left, top, right, bottom = bounds
            patch_size = ((right - left) * HEIGHT_STEP, (bottom - top) * HEIGHT_STEP)
            mask = dirty.crop(bounds).resize(patch_size, Image.Resampling.NEAREST)
            patch = edited.resize(patch_size, Image.Resampling.BICUBIC, box=bounds)
            image.paste(patch, (left * HEIGHT_STEP, top * HEIGHT_STEP), mask)
    return image


GROUND_PAINT_TILE = 256
GROUND_PAINT_BYTES = GROUND_PAINT_TILE ** 2 * 4


def remap_diffuse_tiles(image, cells, order):
    """Apply the same SMT tile arrangement to the coarse color reference."""
    source_columns, columns = image.width // 4, cells[0] // 4
    result = Image.new("RGB", cells)
    for i, index in enumerate(order):
        x, z = (index % source_columns) * 4, (index // source_columns) * 4
        result.paste(image.crop((x, z, x + 4, z + 4)), (i % columns * 4, i // columns * 4))
    return result


def transform_diffuse(image, operations, step):
    for operation in operations:
        kind = operation["kind"]
        if kind == "resize":
            size = tuple(value // step for value in operation["size"])
            shift = tuple(value // step for value in operation["shift"])
            image = resize_with_edges(image, size, shift)
        elif kind == "mirror":
            image = mirror_image(image, operation["axes"])
        elif kind in ("axis", "point"):
            image = centered_mirror_image(image, operation)
        elif kind == "ring":
            image = ring_image(image, operation["count"], operation["source"])
    return image


def periodic_patch(source, bounds):
    left, top, right, bottom = bounds
    width, height = right - left, bottom - top
    px, pz = left % source.width, top % source.height
    seed_width, seed_height = min(width, source.width), min(height, source.height)
    split_x, split_z = min(seed_width, source.width - px), min(seed_height, source.height - pz)
    patch = Image.new("RGBA", (width, height))
    for z, sz, rows in ((0, pz, split_z), (split_z, 0, seed_height - split_z)):
        for x, sx, columns in ((0, px, split_x), (split_x, 0, seed_width - split_x)):
            if rows and columns:
                patch.paste(source.crop((sx, sz, sx + columns, sz + rows)), (x, z))
    x = seed_width
    while x < width:
        amount = min(width - x, x)
        patch.paste(patch.crop((0, 0, amount, seed_height)), (x, 0))
        x += amount
    z = seed_height
    while z < height:
        amount = min(height - z, z)
        patch.paste(patch.crop((0, 0, width, amount)), (0, z))
        z += amount
    return patch


def sample_periodic_tile(source, origin, size, axes):
    x, z = origin
    width, height = size
    a, b, d, e = axes
    u, v = (a * x + b * z) % source.width, (d * x + e * z) % source.height
    corners_u, corners_v = (a * width, b * height), (d * width, e * height)
    left = math.floor(u + sum(min(0, edge) for edge in corners_u))
    top = math.floor(v + sum(min(0, edge) for edge in corners_v))
    right = math.ceil(u + sum(max(0, edge) for edge in corners_u)) + 1
    bottom = math.ceil(v + sum(max(0, edge) for edge in corners_v)) + 1
    patch = periodic_patch(source, (left, top, right, bottom))
    return patch.transform(size, Image.Transform.AFFINE, (a, b, u - left, d, e, v - top), Image.Resampling.NEAREST)


def composite_automatic_paint(image, cells, mask, layers):
    planes = Image.frombytes("RGBA", cells, mask).split()
    for coverage, layer in zip(planes, layers):
        bounds = coverage.getbbox()
        if not bounds or layer is None:
            continue
        source, period, rotation = layer
        # The longest source edge spans the material's world-space period.
        scale = max(source.size) / period
        angle = math.radians(rotation)
        cos, sin = math.cos(angle), math.sin(angle)
        if rotation % 90 == 0:
            cos, sin = round(cos), round(sin)
        axes = (scale * cos, scale * sin, -scale * sin, scale * cos)
        left, top = (max(0, value - 1) * HEIGHT_STEP for value in bounds[:2])
        right, bottom = (min(extent, value + 1) * HEIGHT_STEP for value, extent in zip(bounds[2:], cells))
        for z in range(top, bottom, GROUND_PAINT_TILE):
            for x in range(left, right, GROUND_PAINT_TILE):
                length = min(GROUND_PAINT_TILE, right - x)
                rows = min(GROUND_PAINT_TILE, bottom - z)
                size = (length, rows)
                box = (x / HEIGHT_STEP, z / HEIGHT_STEP, (x + length) / HEIGHT_STEP, (z + rows) / HEIGHT_STEP)
                weight = coverage.resize(size, Image.Resampling.BILINEAR, box=box)
                if not weight.getbbox():
                    continue
                sample = sample_periodic_tile(source, (x, z), size, axes)
                opacity = ImageChops.multiply(weight, sample.getchannel("A"))
                image.paste(sample.convert("RGB"), (x, z), opacity)
    return image


def composite_ground_paint(image, cells, surface, base, opacity, coordinates, stream):
    if opacity is not None:
        base = Image.frombytes("RGB", cells, base)
        surface = Image.frombytes("RGB", cells, surface)
        opacity = Image.frombytes("L", cells, opacity)
    size = (GROUND_PAINT_TILE, GROUND_PAINT_TILE)
    for tx, tz in coordinates:
        x, z = tx * GROUND_PAINT_TILE, tz * GROUND_PAINT_TILE
        tile = Image.frombytes("RGBA", size, stream.read(GROUND_PAINT_BYTES))
        if not tile.getchannel("A").getbbox():
            continue
        box = (x / HEIGHT_STEP, z / HEIGHT_STEP, (x + size[0]) / HEIGHT_STEP, (z + size[1]) / HEIGHT_STEP)
        automation = opacity.resize(size, Image.Resampling.BILINEAR, box=box) if opacity is not None else None
        paint = tile.convert("RGB")
        if automation is not None and automation.getbbox():
            remaining = ImageChops.invert(automation).convert("RGB")
            unpainted = base.resize(size, Image.Resampling.BICUBIC, box=box)
            composite = surface.resize(size, Image.Resampling.BICUBIC, box=box)
            pigment = ImageChops.subtract(composite, ImageChops.multiply(unpainted, remaining))
            paint = ImageChops.add(pigment, ImageChops.multiply(paint, remaining))
        image.paste(paint, (x, z), tile.getchannel("A"))
    return image
