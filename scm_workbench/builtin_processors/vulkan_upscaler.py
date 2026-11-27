"""Smart Vulkan GPU AI Upscaler (up to 1200 DPI) for AMD Radeon (Strix Halo).

Runs Real-ESRGAN directly on the AMD Radeon 8060S via Mesa RADV Vulkan
(realesrgan-ncnn-vulkan) and targets exactly 1200 DPI:
  - >= 1200 DPI (within 1.5% tolerance, e.g. 3264x4440 MPCFill or 2976x4157 MTG):
    SKIPPED with original bytes untouched (immune to bogus 72 DPI EXIF headers).
  - ~600-1180 DPI (e.g. 800 DPI MPCFill 2188x2980 -> 1200 DPI):
    1x pass AI 2x (realesr-animevideov3-x2) + Lanczos downsample to exact 1200 DPI (~2s/card).
  - < 600 DPI (e.g. 300 DPI Scryfall 745x1040, 100 DPI scans -> 1200 DPI):
    1 or more passes of RealESRGAN_x4plus 4x + Lanczos downsample to exact 1200 DPI.

Preserves original image format (including JPEG content under .png filenames),
ICC profiles, EXIF metadata, alpha channels, and stamps 1200 DPI metadata.
"""
from pathlib import Path
import math
import os
import struct
import subprocess
import sys
import tempfile

from PIL import Image, ImageOps

TARGET_DPI = 1200
DPI_TUPLE = (TARGET_DPI, TARGET_DPI)
SKIP_TOLERANCE = 1.015  # 3264x4440 (~1195 DPI MPCFill) counts as already 1200 DPI

# Physical card dimensions (inches)
MTG_NO_BLEED_IN = (63.0 / 25.4, 88.0 / 25.4)       # 63.0 x 88.0 mm (aspect ~0.7159)
MPC_BLEED_IN = (69.35 / 25.4, 94.35 / 25.4)        # +1/8" bleed each side (aspect ~0.7350)
MTG_TARGET_PX = (round(MTG_NO_BLEED_IN[0] * TARGET_DPI), round(MTG_NO_BLEED_IN[1] * TARGET_DPI))
MPC_TARGET_PX = (round(MPC_BLEED_IN[0] * TARGET_DPI), round(MPC_BLEED_IN[1] * TARGET_DPI))

VULKAN_BIN = Path("/home/lupinum/Work/siser-card-maker/tools/realesrgan-ncnn-vulkan/realesrgan-ncnn-vulkan")
VULKAN_MODELS = VULKAN_BIN.parent / "models"
RADEON_ICD = Path("/usr/share/vulkan/icd.d/radeon_icd.json")


def _diagnostic(image_path: Path, context: dict, action: str, reason: str) -> str:
    name = str(context.get("relative_path") or image_path.name)
    name = "".join(c if c.isprintable() else "?" for c in name)[:512]
    reason = "".join(c if c.isprintable() else "?" for c in reason)
    reason = reason.encode("utf-8", "replace")[:256].decode("utf-8", "ignore")
    suffix = " Original unchanged." if action == "skipped" else ""
    print(f"Vulkan GPU Upscaler: {action} {name!r}: {reason}.{suffix}", file=sys.stderr, flush=True)
    return reason


def _skip(image_path: Path, context: dict, reason: str) -> None:
    reason = _diagnostic(image_path, context, "skipped", reason)
    reporter = context.get("_workbench_report_skip")
    if callable(reporter):
        reporter(reason)


def _embedded_dpi(opened: Image.Image, exif: Image.Exif) -> float | None:
    """Read trustworthy embedded DPI (ignoring bogus <=72 DPI placeholders)."""
    candidates = []
    if opened.format == "JPEG":
        unit = opened.info.get("jfif_unit")
        dens = opened.info.get("jfif_density")
        if unit in (1, 2) and isinstance(dens, (tuple, list)) and len(dens) == 2:
            x, y = float(dens[0]), float(dens[1])
            if math.isfinite(x) and x > 0 and math.isclose(x, y, rel_tol=1e-4):
                candidates.append(x * (2.54 if unit == 2 else 1.0))
    elif "dpi" in opened.info:
        dens = opened.info["dpi"]
        if isinstance(dens, (tuple, list)) and len(dens) == 2:
            x, y = float(dens[0]), float(dens[1])
            if math.isfinite(x) and x > 0 and math.isclose(x, y, rel_tol=1e-4):
                candidates.append(x)
    if 282 in exif and 283 in exif and exif.get(296) in (2, 3):
        try:
            x, y = float(exif[282]), float(exif[283])
            if math.isfinite(x) and x > 0 and math.isclose(x, y, rel_tol=1e-4):
                candidates.append(x * (2.54 if exif[296] == 3 else 1.0))
        except Exception:
            pass
    valid = [c for c in candidates if math.isfinite(c) and c > 75.0]
    return valid[0] if valid else None


def _compute_target_size(width: int, height: int, opened: Image.Image, exif: Image.Exif):
    """Determine (target_w, target_h, effective_dpi, label) for 1200 DPI output.

    Card-shaped images (aspect 0.68..0.77) use physical card dimensions so bogus
    72 DPI EXIF tags (common on MPCFill JPEGs) never trigger absurd upscaling.
    """
    landscape = width > height
    short_side, long_side = (height, width) if landscape else (width, height)
    ratio = short_side / long_side if long_side else 0.0

    if 0.68 <= ratio <= 0.77:
        if ratio >= 0.725:
            phys_w, phys_h = MPC_BLEED_IN
            box_w, box_h = MPC_TARGET_PX
            label = "MPCFill card"
        else:
            phys_w, phys_h = MTG_NO_BLEED_IN
            box_w, box_h = MTG_TARGET_PX
            label = "MTG card"
        eff_dpi = min(short_side / phys_w, long_side / phys_h)
        target_box = (box_h, box_w) if landscape else (box_w, box_h)
        scale = min(target_box[0] / width, target_box[1] / height)
        target_w = max(1, round(width * scale))
        target_h = max(1, round(height * scale))
        return target_w, target_h, eff_dpi, scale, label

    # Non-card aspect ratio: prefer valid embedded DPI (>75), else fit MTG 1200 DPI box
    emb = _embedded_dpi(opened, exif)
    if emb is not None:
        scale = TARGET_DPI / emb
        return max(1, round(width * scale)), max(1, round(height * scale)), emb, scale, "embedded DPI"

    box_w, box_h = MTG_TARGET_PX
    target_box = (box_h, box_w) if landscape else (box_w, box_h)
    scale = min(target_box[0] / width, target_box[1] / height)
    eff_dpi = TARGET_DPI / scale if scale > 0 else float(TARGET_DPI)
    return max(1, round(width * scale)), max(1, round(height * scale)), eff_dpi, scale, "fallback box"


def _run_vulkan_pass(src_path: Path, dst_path: Path, model: str, scale: int, fmt: str) -> None:
    env = dict(os.environ)
    if RADEON_ICD.is_file():
        env["VK_ICD_FILENAMES"] = str(RADEON_ICD)

    cmd = [
        str(VULKAN_BIN),
        "-i", str(src_path),
        "-o", str(dst_path),
        "-m", str(VULKAN_MODELS),
        "-n", model,
        "-s", str(scale),
        "-t", "400",
        "-g", "0",
        "-f", fmt,
    ]
    result = subprocess.run(cmd, capture_output=True, text=True, env=env)
    if result.returncode != 0 or not dst_path.is_file():
        detail = (result.stderr or result.stdout or "").strip().splitlines()
        tail = detail[-1][:240] if detail else f"exit code {result.returncode}"
        raise RuntimeError(f"Vulkan Real-ESRGAN ({model}) failed: {tail}")


def process_image(image_path: Path, context: dict) -> None:
    if not VULKAN_BIN.is_file():
        raise ValueError(f"realesrgan-ncnn-vulkan binary not found at {VULKAN_BIN}")

    with Image.open(image_path) as opened:
        image_format = opened.format  # SCM may name actual JPEG content .png.
        readable_exif = True
        try:
            exif = opened.getexif()
        except (ValueError, TypeError, SyntaxError, OSError, OverflowError,
                ZeroDivisionError, struct.error):
            exif = Image.Exif()
            readable_exif = False
            opened.info.pop("exif", None)

        width, height = opened.size
        if readable_exif and exif.get(274) in (5, 6, 7, 8):
            width, height = height, width

        target_w, target_h, eff_dpi, scale, label = _compute_target_size(width, height, opened, exif)

        if scale <= SKIP_TOLERANCE:
            _skip(
                image_path,
                context,
                f"already at ~{eff_dpi:.0f} DPI ({width}×{height}, {label} >= 1200 DPI)",
            )
            return

        pixel_limit = min(200_000_000, Image.MAX_IMAGE_PIXELS or 200_000_000)
        if target_w * target_h > pixel_limit:
            raise ValueError(
                f"1200-DPI target ({target_w:,} × {target_h:,} px) exceeds safety limit ({pixel_limit:,} px)."
            )

        icc = opened.info.get("icc_profile")
        image = ImageOps.exif_transpose(opened) if readable_exif else opened.copy()
        image.load()

    exif.pop(274, None)
    if any(tag in exif for tag in (282, 283, 296)):
        exif[282] = exif[283] = TARGET_DPI
        exif[296] = 2
    for tag, value in ((256, target_w), (257, target_h), (40962, target_w), (40963, target_h)):
        if tag in exif:
            exif[tag] = value

    alpha = image.getchannel("A") if "A" in image.getbands() else None
    rgb = image.convert("RGB")
    image.close()

    _diagnostic(
        image_path,
        context,
        f"upscaling ~{eff_dpi:.0f} -> 1200 DPI ({scale:.2f}x)",
        f"{width}×{height} -> {target_w}×{target_h} ({label})",
    )

    with tempfile.TemporaryDirectory(prefix="wb_vk_") as tmp_dir:
        tmp_root = Path(tmp_dir)
        cur_path = tmp_root / "step0.png"
        rgb.save(cur_path, format="PNG", compress_level=1)
        cur_w, cur_h = rgb.size
        rgb.close()

        # Choose optimal Vulkan AI passes until current dimensions >= target (max 3 passes)
        step = 0
        while (cur_w < target_w or cur_h < target_h) and step < 3:
            step += 1
            rem = max(target_w / cur_w, target_h / cur_h)
            if rem <= 2.05:
                model, factor, out_fmt = "realesr-animevideov3-x2", 2, "jpg"
            else:
                model, factor, out_fmt = "realesrgan-x4plus", 4, "jpg"

            next_path = tmp_root / f"step{step}.{out_fmt}"
            _run_vulkan_pass(cur_path, next_path, model, factor, out_fmt)
            cur_path = next_path
            cur_w *= factor
            cur_h *= factor

        prev_max_px = Image.MAX_IMAGE_PIXELS
        Image.MAX_IMAGE_PIXELS = max(250_000_000, prev_max_px or 0)
        try:
            with Image.open(cur_path) as upscaled:
                upscaled.load()
                if upscaled.size != (target_w, target_h):
                    output = upscaled.convert("RGB").resize((target_w, target_h), Image.Resampling.LANCZOS)
                else:
                    output = upscaled.convert("RGB")
        finally:
            Image.MAX_IMAGE_PIXELS = prev_max_px

    if alpha is not None:
        if image_format == "PNG":
            scaled_alpha = alpha.resize(output.size, Image.Resampling.LANCZOS)
            output.putalpha(scaled_alpha)
            scaled_alpha.close()
        alpha.close()

    options = {"dpi": DPI_TUPLE}
    if icc:
        options["icc_profile"] = icc
    if exif:
        options["exif"] = exif.tobytes()
    if image_format == "JPEG":
        options.update(quality=95, subsampling=0, optimize=False)
    elif image_format == "PNG":
        options["optimize"] = False
    try:
        output.save(image_path, format=image_format, **options)
    finally:
        output.close()
