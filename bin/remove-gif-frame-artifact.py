#!/usr/bin/env python3
"""Remove detached, frame-shaped artifacts from transparent animated GIFs."""

from __future__ import annotations

import argparse
import shutil
from collections import deque
from pathlib import Path
from statistics import median

from PIL import Image


def connected_components(alpha: Image.Image):
    width, height = alpha.size
    pixels = alpha.load()
    seen = bytearray(width * height)

    for y in range(height):
        for x in range(width):
            start = y * width + x
            if seen[start] or pixels[x, y] == 0:
                continue

            queue = deque([(x, y)])
            seen[start] = 1
            points = []
            x0 = x1 = x
            y0 = y1 = y

            while queue:
                px, py = queue.popleft()
                points.append((px, py))
                x0 = min(x0, px)
                x1 = max(x1, px)
                y0 = min(y0, py)
                y1 = max(y1, py)

                for ny in range(max(0, py - 1), min(height, py + 2)):
                    for nx in range(max(0, px - 1), min(width, px + 2)):
                        offset = ny * width + nx
                        if not seen[offset] and pixels[nx, ny] != 0:
                            seen[offset] = 1
                            queue.append((nx, ny))

            yield points, (x0, y0, x1, y1)


def is_frame_artifact(points, bounds, size):
    width, height = size
    x0, y0, x1, y1 = bounds
    box_width = x1 - x0 + 1
    box_height = y1 - y0 + 1
    box_area = box_width * box_height

    spans_canvas = box_width >= width * 0.70 and box_height >= height * 0.70
    near_edges = (
        x0 <= width * 0.15
        and y0 <= height * 0.15
        and x1 >= width * 0.85
        and y1 >= height * 0.85
    )
    sparse_like_an_outline = len(points) / box_area < 0.08
    return spans_canvas and near_edges and sparse_like_an_outline


def is_detached_sprite_bleed(points, largest_component_size):
    """Drop a smaller disconnected fragment leaked from a neighboring cell.

    Generated creatures are expected to be one connected silhouette. Keeping
    only components that are substantial relative to the largest one removes
    clipped wing/tail fragments without erasing the creature itself.
    """
    return len(points) < largest_component_size * 0.35


def exact_palette_frame(rgba: Image.Image):
    """Convert RGBA to GIF palette mode without changing existing RGB colors."""
    colors = []
    color_indexes = {}
    indexes = []

    for red, green, blue, alpha in rgba.getdata():
        if alpha == 0:
            indexes.append(255)
            continue
        color = (red, green, blue)
        if color not in color_indexes:
            if len(colors) >= 255:
                raise ValueError("frame contains more than 255 opaque colors")
            color_indexes[color] = len(colors)
            colors.append(color)
        indexes.append(color_indexes[color])

    frame = Image.new("P", rgba.size)
    frame.putdata(indexes)
    palette = [channel for color in colors for channel in color]
    palette.extend([0] * (768 - len(palette)))
    frame.putpalette(palette)
    frame.info["transparency"] = 255
    return frame


def bright_anchor(rgba: Image.Image):
    """Find a stable pale facial/body marking to register animation frames."""
    points = []
    for y in range(rgba.height):
        for x in range(rgba.width):
            red, green, blue, alpha = rgba.getpixel((x, y))
            if (
                alpha
                and red > 145
                and green > 120
                and blue > 95
                and max(red, green, blue) - min(red, green, blue) < 110
            ):
                points.append((x, y))
    if len(points) < 40:
        return None
    return (
        sum(x for x, _ in points) / len(points),
        sum(y for _, y in points) / len(points),
    )


def stabilize_on_bright_anchor(frames):
    anchors = [bright_anchor(frame) for frame in frames]
    valid = [anchor for anchor in anchors if anchor is not None]
    if len(valid) != len(frames):
        return frames, [None] * len(frames)

    target_x = median(anchor[0] for anchor in valid)
    target_y = median(anchor[1] for anchor in valid)
    stabilized = []
    shifts = []
    for frame, anchor in zip(frames, anchors):
        dx = round(target_x - anchor[0])
        dy = round(target_y - anchor[1])
        shifted = Image.new("RGBA", frame.size, (0, 0, 0, 0))
        shifted.alpha_composite(frame, (dx, dy))
        stabilized.append(shifted)
        shifts.append((dx, dy))
    return stabilized, shifts


def body_drift(frames):
    """Max per-frame translation of a stable body landmark, in px.

    Uses the same bright landmark as the stabilizer, so it reports whether the
    *body itself* moves frame-to-frame — the signal for trembling — and is not
    fooled by wings/fins that only change the silhouette. Returns None when no
    consistent landmark exists across every frame (unmeasurable → eyeball it)."""
    anchors = [bright_anchor(frame) for frame in frames]
    if len(anchors) < 2 or any(anchor is None for anchor in anchors):
        return None
    return max(
        max(abs(anchors[i][0] - anchors[i - 1][0]), abs(anchors[i][1] - anchors[i - 1][1]))
        for i in range(1, len(anchors))
    )


def clean_gif(source: Path, destination: Path, stabilize_bright_anchor=False):
    image = Image.open(source)
    frames = []
    durations = []
    removed_by_frame = []

    for frame_index in range(image.n_frames):
        image.seek(frame_index)
        rgba = image.convert("RGBA")
        alpha = rgba.getchannel("A")
        removed = 0

        components = list(connected_components(alpha))
        largest_component_size = max((len(points) for points, _ in components), default=0)
        for points, bounds in components:
            if not (
                is_frame_artifact(points, bounds, rgba.size)
                or is_detached_sprite_bleed(points, largest_component_size)
            ):
                continue
            for x, y in points:
                rgba.putpixel((x, y), (0, 0, 0, 0))
            removed += len(points)

        frames.append(rgba)
        durations.append(image.info.get("duration", 100))
        removed_by_frame.append(removed)

    shifts = [None] * len(frames)
    if stabilize_bright_anchor:
        frames, shifts = stabilize_on_bright_anchor(frames)

    # QA signal for the caller: how much the body still translates per frame
    # after stabilization. Printed on both the save and the no-op paths so a
    # trembling GIF can never ship silently.
    drift = body_drift(frames)
    print(f"BODY_DRIFT {'unknown' if drift is None else round(drift, 1)}")

    shifted = any(shift not in (None, (0, 0)) for shift in shifts)
    if not any(removed_by_frame) and not shifted:
        if source.resolve() != destination.resolve():
            shutil.copyfile(source, destination)
        return removed_by_frame

    palette_frames = [exact_palette_frame(frame) for frame in frames]
    destination.parent.mkdir(parents=True, exist_ok=True)
    palette_frames[0].save(
        destination,
        save_all=True,
        append_images=palette_frames[1:],
        duration=durations,
        loop=image.info.get("loop", 0),
        transparency=255,
        disposal=2,
        optimize=False,
    )
    return removed_by_frame


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--stabilize-bright-anchor", action="store_true")
    args = parser.parse_args()

    removed = clean_gif(
        args.input,
        args.output,
        stabilize_bright_anchor=args.stabilize_bright_anchor,
    )
    total = sum(removed)
    affected = sum(count > 0 for count in removed)
    print(f"removed {total} pixels from {affected}/{len(removed)} frames")


if __name__ == "__main__":
    main()
