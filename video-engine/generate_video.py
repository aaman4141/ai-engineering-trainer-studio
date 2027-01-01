#!/usr/bin/env python3
"""
Local AI Explainer Video Generator
Renders a narrated 1280x720 HD MP4 video from a structured lesson storyboard JSON.
Supports edge-tts (neural voices) with automatic fallback to macOS `say`.
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import textwrap
from pathlib import Path

try:
    from PIL import Image, ImageDraw, ImageFont
except ImportError:
    print(json.dumps({
        "stage": "error",
        "error": "Pillow is not installed. Run: python3 -m pip install pillow edge-tts"
    }), flush=True)
    sys.exit(2)


WIDTH, HEIGHT = 1280, 720

# Palette matching Trainer App studio theme
BG_DARK = (11, 15, 25)
CARD_BG = (17, 24, 39)
CARD_ALT = (23, 32, 51)
BORDER = (41, 53, 72)
TEXT_WHITE = (243, 244, 246)
TEXT_MUTED = (156, 163, 175)
ACCENT_INDIGO = (99, 102, 241)
ACCENT_CYAN = (6, 182, 212)
ACCENT_EMERALD = (16, 185, 129)
ACCENT_AMBER = (245, 158, 11)
ACCENT_ROSE = (244, 63, 94)

BADGE_COLORS = {
    "INTRO": ACCENT_INDIGO,
    "CONCEPT": ACCENT_CYAN,
    "ARCHITECTURE": (139, 92, 246),
    "EXAMPLE": ACCENT_EMERALD,
    "PITFALL": ACCENT_ROSE,
    "RECAP": ACCENT_AMBER,
}


def emit(stage: str, progress: int, message: str = "", **extra):
    payload = {"stage": stage, "progress": progress, "message": message}
    payload.update(extra)
    print(json.dumps(payload), flush=True)


def load_font(candidates, size: int):
    for path in candidates:
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size=size)
            except Exception:
                continue
    return ImageFont.load_default()


SANS_BOLD = [
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    "/System/Library/Fonts/HelveticaNeue.ttc",
    "/System/Library/Fonts/Supplemental/Helvetica.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
]
SANS_REG = [
    "/System/Library/Fonts/Supplemental/Arial.ttf",
    "/System/Library/Fonts/HelveticaNeue.ttc",
    "/System/Library/Fonts/Supplemental/Helvetica.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]
MONO_REG = [
    "/System/Library/Fonts/Menlo.ttc",
    "/System/Library/Fonts/Monaco.ttf",
    "/System/Library/Fonts/Supplemental/Courier New.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
]


def draw_gradient_bar(draw: ImageDraw.ImageDraw, x0, y0, x1, y1, c0, c1):
    width = max(1, x1 - x0)
    for i in range(width):
        t = i / width
        r = int(c0[0] + (c1[0] - c0[0]) * t)
        g = int(c0[1] + (c1[1] - c0[1]) * t)
        b = int(c0[2] + (c1[2] - c0[2]) * t)
        draw.line([(x0 + i, y0), (x0 + i, y1)], fill=(r, g, b))


def wrap_lines(draw, text, font, max_width, max_lines=3):
    if not text:
        return []
    words = text.split()
    lines, cur = [], ""
    for w in words:
        trial = (cur + " " + w).strip()
        bbox = draw.textbbox((0, 0), trial, font=font)
        if bbox[2] - bbox[0] <= max_width:
            cur = trial
        else:
            if cur:
                lines.append(cur)
            cur = w
            if len(lines) >= max_lines - 1:
                break
    if cur and len(lines) < max_lines:
        lines.append(cur)
    return lines


def render_scene_image(storyboard: dict, scene: dict, idx: int, total: int, out_path: str):
    img = Image.new("RGB", (WIDTH, HEIGHT), BG_DARK)
    draw = ImageDraw.Draw(img)

    f_meta = load_font(SANS_BOLD, 16)
    f_badge = load_font(SANS_BOLD, 15)
    f_title = load_font(SANS_BOLD, 42)
    f_sub = load_font(SANS_REG, 22)
    f_bullet = load_font(SANS_REG, 24)
    f_code = load_font(MONO_REG, 19)
    f_step = load_font(SANS_BOLD, 17)
    f_take = load_font(SANS_BOLD, 19)
    f_caption = load_font(SANS_REG, 19)

    # Subtle ambient glow bands
    draw_gradient_bar(draw, 0, 0, WIDTH, 6, ACCENT_INDIGO, ACCENT_CYAN)

    # Subtle background grid dots
    for gx in range(40, WIDTH, 64):
        for gy in range(40, HEIGHT - 80, 64):
            draw.ellipse((gx, gy, gx + 2, gy + 2), fill=(26, 34, 52))

    # Top metadata row
    topic = str(storyboard.get("topic") or "Engineering Trainer")
    level = str(storyboard.get("level") or "Adaptive")
    mod_num = storyboard.get("moduleNumber", 1)
    mod_tot = storyboard.get("totalModules", 3)
    meta_text = f"{topic.upper()}  •  {level.upper()}  •  MODULE {mod_num}/{mod_tot}"
    draw.text((64, 34), meta_text, font=f_meta, fill=ACCENT_CYAN)

    # Scene counter pill (top-right)
    scene_label = f"Scene {idx + 1} / {total}"
    sb = draw.textbbox((0, 0), scene_label, font=f_meta)
    sw = sb[2] - sb[0] + 28
    draw.rounded_rectangle([WIDTH - 64 - sw, 26, WIDTH - 64, 58], radius=16, fill=CARD_ALT, outline=BORDER, width=1)
    draw.text((WIDTH - 64 - sw + 14, 33), scene_label, font=f_meta, fill=TEXT_MUTED)

    # Badge pill
    badge = str(scene.get("badge") or "CONCEPT").upper()
    bcolor = BADGE_COLORS.get(badge, ACCENT_INDIGO)
    bb = draw.textbbox((0, 0), badge, font=f_badge)
    bw = bb[2] - bb[0] + 30
    draw.rounded_rectangle([64, 78, 64 + bw, 110], radius=8, fill=bcolor)
    draw.text((79, 85), badge, font=f_badge, fill=(255, 255, 255))

    # Scene title
    title = str(scene.get("title") or f"Scene {idx + 1}")
    title_lines = wrap_lines(draw, title, f_title, WIDTH - 128, max_lines=2)
    ty = 124
    for line in title_lines:
        draw.text((64, ty), line, font=f_title, fill=TEXT_WHITE)
        ty += 50

    # Subtitle on Scene 1
    if idx == 0 and storyboard.get("subtitle"):
        draw.text((64, ty + 4), str(storyboard["subtitle"])[:88], font=f_sub, fill=TEXT_MUTED)
        ty += 34

    content_top = max(ty + 18, 206)
    bullets = [str(b) for b in (scene.get("bullets") or []) if b][:4]
    code_snippet = str(scene.get("codeSnippet") or "").strip()
    diagram_steps = [str(s) for s in (scene.get("diagramSteps") or []) if s][:5]
    takeaway = str(scene.get("takeaway") or "").strip()

    has_code = bool(code_snippet)

    if has_code:
        # Split layout: bullets left, code panel right
        left_w = 520
        draw.rounded_rectangle([64, content_top, 64 + left_w, 502], radius=16, fill=CARD_BG, outline=BORDER, width=1)
        by = content_top + 28
        for b in bullets:
            draw.ellipse([90, by + 9, 102, by + 21], fill=bcolor)
            lines = wrap_lines(draw, b, f_bullet, left_w - 66, max_lines=2)
            for ln in lines:
                draw.text((118, by), ln, font=f_bullet, fill=TEXT_WHITE)
                by += 31
            by += 18

        # Right code panel
        rx0 = 64 + left_w + 28
        rx1 = WIDTH - 64
        draw.rounded_rectangle([rx0, content_top, rx1, 502], radius=16, fill=(10, 14, 24), outline=BORDER, width=1)
        # Window chrome bar
        draw.rounded_rectangle([rx0, content_top, rx1, content_top + 38], radius=16, fill=CARD_ALT)
        draw.rectangle([rx0, content_top + 20, rx1, content_top + 38], fill=CARD_ALT)
        draw.ellipse([rx0 + 18, content_top + 13, rx0 + 30, content_top + 25], fill=(239, 68, 68))
        draw.ellipse([rx0 + 38, content_top + 13, rx0 + 50, content_top + 25], fill=(245, 158, 11))
        draw.ellipse([rx0 + 58, content_top + 13, rx0 + 70, content_top + 25], fill=(16, 185, 129))
        code_lang = str(scene.get("codeLang") or "example").upper()
        draw.text((rx1 - 104, content_top + 11), code_lang, font=f_meta, fill=TEXT_MUTED)

        cy = content_top + 56
        for raw_line in code_snippet.splitlines()[:10]:
            clipped = raw_line[:48]
            color = TEXT_MUTED if clipped.lstrip().startswith("#") else (165, 243, 252)
            draw.text((rx0 + 22, cy), clipped, font=f_code, fill=color)
            cy += 26
    else:
        # Full-width bullets card + optional diagram strip below
        card_bottom = 408 if diagram_steps else 502
        draw.rounded_rectangle([64, content_top, WIDTH - 64, card_bottom], radius=16, fill=CARD_BG, outline=BORDER, width=1)
        by = content_top + 26
        for b in bullets:
            draw.ellipse([96, by + 9, 108, by + 21], fill=bcolor)
            lines = wrap_lines(draw, b, f_bullet, WIDTH - 208, max_lines=2)
            for ln in lines:
                draw.text((126, by), ln, font=f_bullet, fill=TEXT_WHITE)
                by += 32
            by += 14

        if diagram_steps:
            dy0, dy1 = 428, 502
            n = len(diagram_steps)
            gap = 34
            total_w = WIDTH - 128
            box_w = (total_w - gap * (n - 1)) // n
            for i, step in enumerate(diagram_steps):
                bx0 = 64 + i * (box_w + gap)
                bx1 = bx0 + box_w
                outline_c = bcolor if i == n - 1 else BORDER
                fill_c = (24, 34, 58) if i == n - 1 else CARD_ALT
                draw.rounded_rectangle([bx0, dy0, bx1, dy1], radius=12, fill=fill_c, outline=outline_c, width=2)
                st_lines = wrap_lines(draw, step, f_step, box_w - 20, max_lines=2)
                sy = dy0 + (dy1 - dy0 - len(st_lines) * 21) // 2
                for sl in st_lines:
                    sb = draw.textbbox((0, 0), sl, font=f_step)
                    tx = bx0 + (box_w - (sb[2] - sb[0])) // 2
                    draw.text((tx, sy), sl, font=f_step, fill=TEXT_WHITE)
                    sy += 21
                if i < n - 1:
                    ax0 = bx1 + 6
                    ax1 = bx1 + gap - 6
                    ay = (dy0 + dy1) // 2
                    draw.line([(ax0, ay), (ax1, ay)], fill=ACCENT_CYAN, width=3)
                    draw.polygon([(ax1, ay), (ax1 - 9, ay - 6), (ax1 - 9, ay + 6)], fill=ACCENT_CYAN)

    # Takeaway strip
    if takeaway:
        draw.rounded_rectangle([64, 522, WIDTH - 64, 574], radius=10, fill=(20, 29, 52), outline=bcolor, width=1)
        draw.text((84, 536), f"KEY TAKEAWAY:  {takeaway[:88]}", font=f_take, fill=TEXT_WHITE)

    # Bottom caption bar (synced narration preview)
    draw.rectangle([0, 604, WIDTH, HEIGHT], fill=(7, 10, 18))
    draw.line([(0, 604), (WIDTH, 604)], fill=BORDER, width=1)
    narration = str(scene.get("narration") or "")
    cap_lines = wrap_lines(draw, narration, f_caption, WIDTH - 140, max_lines=2)
    cy = 626 if len(cap_lines) == 2 else 642
    for ln in cap_lines:
        cb = draw.textbbox((0, 0), ln, font=f_caption)
        cx = (WIDTH - (cb[2] - cb[0])) // 2
        draw.text((cx, cy), ln, font=f_caption, fill=(229, 231, 235))
        cy += 28

    # Progress bar along very bottom
    prog_w = int(WIDTH * ((idx + 1) / max(1, total)))
    draw_gradient_bar(draw, 0, HEIGHT - 6, prog_w, HEIGHT, ACCENT_INDIGO, ACCENT_CYAN)

    img.save(out_path, "PNG")


def synthesize_audio(text: str, out_audio: str, tts_engine: str, voice: str, tmpdir: str):
    """Creates an audio file (m4a/mp3/aiff) for the narration text and returns its path."""
    clean_text = " ".join(text.split())
    if not clean_text:
        clean_text = "Let's review this key concept."

    use_edge = tts_engine == "edge-tts" or (tts_engine == "auto" and shutil.which("edge-tts"))
    if use_edge:
        mp3_path = out_audio + ".mp3"
        edge_voice = voice if voice and "Neural" in voice else "en-US-AndrewNeural"
        try:
            proc = subprocess.run(
                ["edge-tts", "--voice", edge_voice, "--text", clean_text, "--write-media", mp3_path],
                capture_output=True, text=True, timeout=45
            )
            if proc.returncode == 0 and os.path.exists(mp3_path) and os.path.getsize(mp3_path) > 500:
                return mp3_path, "edge-tts"
        except Exception:
            pass

    # Fallback: macOS built-in `say`
    say_bin = shutil.which("say") or "/usr/bin/say"
    if os.path.exists(say_bin):
        aiff_path = out_audio + ".aiff"
        cmd = [say_bin, "-o", aiff_path, "-r", "178"]
        if voice and "Neural" not in voice:
            cmd.extend(["-v", voice])
        cmd.append(clean_text)
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=45)
        if proc.returncode == 0 and os.path.exists(aiff_path) and os.path.getsize(aiff_path) > 500:
            return aiff_path, "macos-say"

    # Last-resort silent audio track (for air-gapped Linux/Docker containers)
    ffmpeg_bin = shutil.which("ffmpeg")
    if ffmpeg_bin:
        est_dur = max(4.0, min(14.0, len(clean_text.split()) / 2.4))
        wav_path = out_audio + ".wav"
        proc = subprocess.run(
            [
                ffmpeg_bin, "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo",
                "-t", f"{est_dur:.2f}", wav_path
            ],
            capture_output=True, text=True, timeout=20
        )
        if proc.returncode == 0 and os.path.exists(wav_path):
            return wav_path, "silent-captions"

    raise RuntimeError("No working TTS engine found (tried edge-tts, macOS say, and silent fallback).")


def probe_duration(media_path: str) -> float:
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        return 6.0
    proc = subprocess.run(
        [
            ffprobe, "-v", "error", "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1", media_path
        ],
        capture_output=True, text=True
    )
    try:
        return max(2.5, float(proc.stdout.strip()))
    except Exception:
        return 6.0


def build_video(storyboard_path: str, output_mp4: str, tts_engine: str, voice: str):
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        emit("error", 0, error="ffmpeg is not installed. Run: /opt/homebrew/bin/brew install ffmpeg")
        sys.exit(3)

    with open(storyboard_path, "r", encoding="utf-8") as f:
        storyboard = json.load(f)

    scenes = storyboard.get("scenes") or []
    if not scenes:
        emit("error", 0, error="Storyboard contains no scenes.")
        sys.exit(4)

    Path(output_mp4).parent.mkdir(parents=True, exist_ok=True)
    used_tts = None

    with tempfile.TemporaryDirectory(prefix="trainer_vid_") as tmpdir:
        clips = []
        total = len(scenes)

        for i, scene in enumerate(scenes):
            base_pct = int(10 + (i / total) * 70)
            emit("voicing", base_pct, f"Generating voiceover for scene {i + 1} of {total}...")
            audio_path, used_tts = synthesize_audio(
                str(scene.get("narration") or scene.get("title") or ""),
                os.path.join(tmpdir, f"audio_{i}"),
                tts_engine,
                voice,
                tmpdir,
            )
            dur = probe_duration(audio_path) + 0.45

            emit("rendering", base_pct + 6, f"Rendering HD slide {i + 1} of {total}...")
            img_path = os.path.join(tmpdir, f"slide_{i}.png")
            render_scene_image(storyboard, scene, i, total, img_path)

            clip_path = os.path.join(tmpdir, f"clip_{i}.mp4")
            # Encode single scene clip with subtle fade-in/out and padded silence
            vf = (
                f"scale={WIDTH}:{HEIGHT},format=yuv420p,"
                f"fade=t=in:st=0:d=0.25,fade=t=out:st={max(0.5, dur - 0.3):.2f}:d=0.25"
            )
            cmd = [
                ffmpeg, "-y",
                "-loop", "1", "-framerate", "24", "-t", f"{dur:.2f}", "-i", img_path,
                "-i", audio_path,
                "-vf", vf,
                "-af", "apad",
                "-t", f"{dur:.2f}",
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
                "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2",
                "-movflags", "+faststart",
                clip_path,
            ]
            proc = subprocess.run(cmd, capture_output=True, text=True)
            if proc.returncode != 0:
                emit("error", base_pct, error=f"ffmpeg failed on scene {i + 1}: {proc.stderr[-300:]}")
                sys.exit(5)
            clips.append(clip_path)

        emit("encoding", 88, "Stitching final HD explainer video...")
        concat_file = os.path.join(tmpdir, "concat.txt")
        with open(concat_file, "w", encoding="utf-8") as cf:
            for c in clips:
                cf.write(f"file '{c}'\n")

        final_cmd = [
            ffmpeg, "-y", "-f", "concat", "-safe", "0", "-i", concat_file,
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "128k",
            "-movflags", "+faststart",
            output_mp4,
        ]
        proc = subprocess.run(final_cmd, capture_output=True, text=True)
        if proc.returncode != 0:
            emit("error", 90, error=f"ffmpeg concat failed: {proc.stderr[-300:]}")
            sys.exit(6)

    total_dur = probe_duration(output_mp4)
    emit(
        "ready",
        100,
        "Video ready!",
        outputPath=output_mp4,
        durationSec=round(total_dur, 1),
        ttsEngine=used_tts,
        scenesCount=len(scenes),
    )


def main():
    parser = argparse.ArgumentParser(description="Generate narrated AI explainer video (MP4).")
    parser.add_argument("--storyboard", required=True, help="Path to storyboard JSON file.")
    parser.add_argument("--output", required=True, help="Destination .mp4 path.")
    parser.add_argument("--tts-engine", default="auto", choices=["auto", "edge-tts", "macos-say"])
    parser.add_argument("--voice", default="", help="Optional TTS voice name.")
    args = parser.parse_args()
    build_video(args.storyboard, args.output, args.tts_engine, args.voice)


if __name__ == "__main__":
    main()
