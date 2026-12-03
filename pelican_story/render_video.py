#!/usr/bin/env python3
"""Deterministic storybook renderer for 鹈鹕阿兜与顺风邮局.

Pillow cutout characters + painterly backgrounds, 12 fps limited animation.
Video has baked Chinese captions; narration is muxed separately.
"""
from __future__ import annotations

import argparse
import bisect
import json
import math
import subprocess
from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent
W, H = 1280, 720
FPS = 12
S = 2
FONT_SERIF = "/usr/share/fonts/opentype/noto-cjk-otf/NotoSerifCJKsc-Bold.otf"
FONT_SANS = "/usr/share/fonts/opentype/noto-cjk-otf/NotoSansCJKsc-Regular.otf"
FONT_SANS_BOLD = "/usr/share/fonts/opentype/noto-cjk-otf/NotoSansCJKsc-Bold.otf"
TIMELINE = json.loads((ROOT / "timeline.json").read_text(encoding="utf-8"))

PALETTE = {
    "ink": (24, 54, 59), "cream": (255, 248, 231), "teal": (37, 139, 133),
    "teal_dark": (23, 83, 88), "orange": (239, 151, 66), "yellow": (255, 205, 111),
    "coral": (224, 119, 94), "brown": (133, 83, 55), "red": (202, 80, 66),
}
SPEAKER_NAMES = {
    "narrator": "旁白", "adou": "阿兜", "xiaoman": "小满",
    "bailu": "白鹭站长", "ali": "阿栗", "tao": "陶爷爷",
}
SPEAKER_COLORS = {
    "narrator": (238, 239, 226), "adou": (255, 211, 122),
    "xiaoman": (157, 235, 216), "bailu": (205, 222, 255),
    "ali": (255, 177, 121), "tao": (205, 234, 161),
}
CHAPTER_CN = ["一", "二", "三", "四", "五", "六", "七", "八"]


@lru_cache(maxsize=32)
def font(size: int, bold: bool = False, serif: bool = False):
    path = FONT_SERIF if serif else (FONT_SANS_BOLD if bold else FONT_SANS)
    return ImageFont.truetype(path, size)


class Painter:
    def __init__(self, draw: ImageDraw.ImageDraw):
        self.d = draw

    def box(self, box):
        return tuple(int(v * S) for v in box)

    def ellipse(self, box, fill=None, outline=None, width=1):
        self.d.ellipse(self.box(box), fill=fill, outline=outline, width=width * S)

    def polygon(self, points, fill):
        self.d.polygon([(int(x * S), int(y * S)) for x, y in points], fill=fill)

    def line(self, points, fill, width=1, joint="curve"):
        self.d.line([(int(x * S), int(y * S)) for x, y in points], fill=fill,
                    width=width * S, joint=joint)

    def arc(self, box, start, end, fill, width=1):
        self.d.arc(self.box(box), start, end, fill=fill, width=width * S)

    def rounded(self, box, radius, fill=None, outline=None, width=1):
        self.d.rounded_rectangle(self.box(box), radius=radius * S, fill=fill,
                                 outline=outline, width=width * S)


def canvas(w, h):
    im = Image.new("RGBA", (w * S, h * S), (0, 0, 0, 0))
    return im, Painter(ImageDraw.Draw(im))


def finalize(im, w, h):
    return im.resize((w, h), Image.Resampling.LANCZOS)


def eye(p, x, y, mood, species="bird"):
    dark = (34, 48, 48, 255)
    if mood == "happy":
        p.arc((x - 11, y - 4, x + 11, y + 12), 190, 350, dark, 3)
    else:
        r = 8 if mood == "scared" else 6
        p.ellipse((x - r, y - r, x + r, y + r), fill=dark)
        p.ellipse((x - 2, y - 4, x + 2, y), fill=(255, 255, 245, 255))
        if mood in ("sad", "think", "work"):
            if mood == "sad":
                p.line([(x - 12, y - 15), (x + 9, y - 10)], dark, 3)
            elif mood == "work":
                p.line([(x - 11, y - 13), (x + 10, y - 13)], dark, 3)
            else:
                p.line([(x - 10, y - 14), (x + 10, y - 17)], dark, 2)


def scarf(p, neck_x, neck_y, color=(31, 145, 139, 255), flip=1):
    p.polygon([(neck_x - 25, neck_y - 4), (neck_x + 22, neck_y + 2),
               (neck_x + 17, neck_y + 22), (neck_x - 25, neck_y + 17)], color)
    p.polygon([(neck_x - 12 * flip, neck_y + 12), (neck_x - 52 * flip, neck_y + 42),
               (neck_x - 43 * flip, neck_y + 57), (neck_x + 2, neck_y + 25)], color)
    p.line([(neck_x - 48 * flip, neck_y + 45), (neck_x - 42 * flip, neck_y + 55)],
           (255, 239, 204, 170), 2)


def draw_adou(mood="stand", mouth=False, ride=False):
    w, h = (280, 300) if ride else (260, 350)
    im, p = canvas(w, h)
    white = (252, 248, 235, 255)
    shade = (225, 228, 216, 255)
    orange = (238, 147, 57, 255)
    pouch = (247, 177, 91, 255)
    if ride:
        # legs reach toward the pedals
        p.line([(115, 210), (150, 245), (195, 238)], orange, 13)
        p.line([(95, 210), (115, 250), (160, 260)], orange, 13)
        p.polygon([(184, 232), (215, 234), (218, 246), (185, 247)], orange)
        p.polygon([(149, 253), (177, 258), (174, 269), (143, 265)], orange)
        p.ellipse((55, 105, 205, 240), fill=white)
        p.ellipse((62, 150, 145, 228), fill=shade)
        neck = [(151, 142), (154, 91), (176, 65), (202, 82), (190, 130), (181, 164)]
        p.polygon(neck, white)
        hx, hy = 184, 73
    else:
        p.polygon([(61, 206), (20, 184), (34, 230), (69, 248)], shade)
        p.line([(105, 270), (100, 316)], orange, 12)
        p.line([(151, 270), (158, 316)], orange, 12)
        p.polygon([(79, 315), (112, 311), (128, 326), (75, 329)], orange)
        p.polygon([(148, 315), (181, 315), (198, 329), (145, 329)], orange)
        p.ellipse((48, 173, 199, 292), fill=white)
        p.ellipse((57, 202, 127, 276), fill=shade)
        p.polygon([(137, 199), (139, 123), (157, 88), (185, 91),
                   (194, 123), (177, 177), (174, 215)], white)
        hx, hy = 175, 81
    # wing and mailbag
    p.ellipse((92, 177, 173, 250), fill=white, outline=(211, 218, 207, 255), width=2)
    p.line([(105, 199), (142, 225)], (210, 216, 205, 255), 3)
    p.line([(111, 215), (141, 235)], (210, 216, 205, 255), 3)
    p.line([(82, 181), (153, 242)], (35, 79, 91, 255), 8)
    p.rounded((55, 218, 117, 278), 12, fill=(36, 83, 96, 255))
    p.rounded((63, 226, 109, 247), 6, fill=(48, 105, 116, 255))
    p.ellipse((81, 246, 92, 257), fill=(238, 183, 83, 255))
    if mood == "work":
        p.rounded((133, 205, 180, 231), 3, fill=(251, 232, 187, 255),
                  outline=(196, 157, 102, 255), width=2)
        p.line([(143, 214), (169, 214)], (177, 139, 91, 255), 2)
    # head, cap, eye, beak
    p.ellipse((hx - 46, hy - 43, hx + 45, hy + 43), fill=white)
    p.polygon([(hx + 24, hy - 6), (hx + 91, hy + 4), (hx + 96, hy + 18),
               (hx + 29, hy + 17)], orange)
    if mouth:
        p.polygon([(hx + 28, hy + 13), (hx + 94, hy + 18), (hx + 78, hy + 42),
                   (hx + 37, hy + 35), (hx + 24, hy + 23)], pouch)
        p.polygon([(hx + 37, hy + 19), (hx + 86, hy + 21), (hx + 73, hy + 31),
                   (hx + 42, hy + 29)], (112, 62, 45, 255))
    else:
        p.polygon([(hx + 28, hy + 13), (hx + 93, hy + 18), (hx + 80, hy + 34),
                   (hx + 43, hy + 34), (hx + 25, hy + 23)], pouch)
        p.arc((hx + 31, hy + 9, hx + 88, hy + 34), 5, 165,
              (173, 91, 48, 255), 2)
    eye(p, hx + 15, hy - 12, mood)
    # small postal cap
    p.polygon([(hx - 34, hy - 35), (hx - 17, hy - 52), (hx + 21, hy - 49),
               (hx + 34, hy - 32)], (32, 116, 119, 255))
    p.rounded((hx - 37, hy - 35, hx + 42, hy - 26), 5, fill=(26, 91, 98, 255))
    p.rounded((hx + 16, hy - 32, hx + 48, hy - 26), 4, fill=(26, 91, 98, 255))
    scarf(p, hx - 22, hy + 33, flip=-1)
    return finalize(im, w, h)


def draw_xiaoman(mood="stand", mouth=False, ride=False):
    w, h = 230, 285
    im, p = canvas(w, h)
    brown = (139, 91, 61, 255)
    dark = (103, 65, 47, 255)
    cream = (244, 220, 177, 255)
    p.arc((5, 142, 95, 258), 80, 285, dark, 25)
    p.ellipse((55, 145, 169, 260), fill=brown)
    p.ellipse((78, 174, 151, 249), fill=cream)
    p.line([(86, 247), (80, 272)], dark, 12)
    p.line([(140, 247), (148, 272)], dark, 12)
    p.ellipse((47, 52, 91, 94), fill=dark)
    p.ellipse((145, 50, 187, 93), fill=dark)
    p.ellipse((48, 48, 181, 171), fill=brown)
    p.ellipse((69, 83, 163, 154), fill=cream)
    eye(p, 101, 88, mood)
    eye(p, 140, 86, mood)
    p.ellipse((112, 116, 132, 130), fill=(57, 43, 35, 255))
    if mouth:
        p.ellipse((108, 130, 138, 150), fill=(91, 49, 43, 255))
        p.ellipse((116, 140, 131, 148), fill=(232, 139, 130, 255))
    else:
        p.arc((108, 124, 139, 145), 15, 160, (82, 49, 39, 255), 2)
    scarf(p, 111, 157, color=(207, 75, 64, 255), flip=1)
    # tool belt and little wrench
    p.rounded((61, 205, 164, 224), 6, fill=(63, 82, 80, 255))
    p.rounded((131, 208, 157, 237), 4, fill=(43, 67, 69, 255))
    p.line([(171, 184), (188, 222)], (184, 199, 194, 255), 6)
    p.arc((177, 172, 199, 195), 20, 310, (184, 199, 194, 255), 5)
    return finalize(im, w, h)


def draw_ali(mood="stand", mouth=False, ride=False):
    w, h = 230, 285
    im, p = canvas(w, h)
    rust = (181, 91, 55, 255)
    dark = (133, 64, 43, 255)
    cream = (247, 218, 169, 255)
    # big bushy tail
    p.ellipse((3, 112, 105, 258), fill=rust)
    p.ellipse((12, 122, 82, 235), fill=(207, 120, 70, 255))
    p.polygon([(20, 224), (39, 255), (70, 246), (57, 221)], cream)
    p.ellipse((65, 146, 174, 259), fill=rust)
    p.ellipse((87, 177, 151, 246), fill=cream)
    p.ellipse((52, 38, 91, 96), fill=rust)
    p.ellipse((146, 35, 184, 94), fill=rust)
    p.polygon([(58, 44), (68, 18), (88, 51)], rust)
    p.polygon([(151, 47), (171, 17), (180, 53)], rust)
    p.ellipse((50, 48, 184, 166), fill=rust)
    p.ellipse((75, 91, 160, 151), fill=cream)
    eye(p, 94, 88, mood)
    eye(p, 141, 86, mood)
    p.ellipse((111, 108, 132, 123), fill=(68, 45, 36, 255))
    if mouth:
        p.ellipse((108, 126, 138, 145), fill=(91, 49, 43, 255))
    else:
        p.arc((108, 120, 140, 141), 20, 160, (91, 49, 43, 255), 2)
    p.rounded((66, 199, 166, 218), 5, fill=(72, 103, 83, 255))
    p.line([(74, 179), (61, 239)], (80, 105, 84, 255), 5)
    p.line([(157, 178), (169, 238)], (80, 105, 84, 255), 5)
    # acorn pendant
    p.ellipse((108, 164, 128, 184), fill=(190, 126, 63, 255))
    p.rounded((106, 161, 130, 171), 4, fill=(101, 74, 47, 255))
    return finalize(im, w, h)


def draw_tao(mood="stand", mouth=False, ride=False):
    w, h = 255, 300
    im, p = canvas(w, h)
    skin = (126, 157, 111, 255)
    skin_d = (91, 124, 88, 255)
    shell = (126, 91, 57, 255)
    p.ellipse((47, 143, 203, 267), fill=shell)
    p.ellipse((63, 157, 188, 252), fill=(157, 116, 68, 255))
    for x, y in [(91, 178), (139, 174), (111, 215), (161, 219)]:
        p.polygon([(x, y - 17), (x + 17, y - 6), (x + 12, y + 15),
                   (x - 9, y + 16), (x - 17, y - 4)], (111, 83, 52, 255))
    p.ellipse((33, 210, 77, 252), fill=skin_d)
    p.ellipse((179, 208, 222, 251), fill=skin)
    p.line([(79, 253), (70, 282)], skin_d, 16)
    p.line([(166, 253), (176, 282)], skin_d, 16)
    p.ellipse((67, 57, 188, 175), fill=skin)
    p.ellipse((82, 91, 174, 157), fill=(174, 188, 141, 255))
    # captain / lighthouse keeper hat
    p.polygon([(68, 66), (82, 35), (166, 34), (185, 65)], (35, 73, 91, 255))
    p.rounded((59, 61, 194, 78), 8, fill=(28, 59, 77, 255))
    p.rounded((91, 43, 158, 53), 4, fill=(226, 186, 98, 255))
    eye(p, 102, 96, mood)
    eye(p, 153, 96, mood)
    # round glasses
    p.ellipse((82, 77, 121, 115), outline=(70, 67, 52, 255), width=3)
    p.ellipse((134, 77, 173, 115), outline=(70, 67, 52, 255), width=3)
    p.line([(121, 94), (134, 94)], (70, 67, 52, 255), 3)
    if mouth:
        p.ellipse((111, 128, 146, 149), fill=(77, 57, 43, 255))
    else:
        p.arc((108, 119, 150, 145), 15, 165, (77, 57, 43, 255), 3)
    p.polygon([(99, 151), (158, 151), (177, 218), (82, 218)], (40, 80, 94, 255))
    p.line([(103, 169), (152, 169)], (224, 194, 123, 255), 3)
    return finalize(im, w, h)


def draw_bailu(mood="stand", mouth=False, ride=False):
    w, h = 245, 340
    im, p = canvas(w, h)
    white = (248, 247, 235, 255)
    shade = (218, 226, 220, 255)
    p.line([(101, 275), (96, 323)], (74, 77, 65, 255), 8)
    p.line([(143, 275), (150, 323)], (74, 77, 65, 255), 8)
    p.polygon([(76, 321), (102, 316), (119, 328), (72, 331)], (222, 163, 65, 255))
    p.polygon([(143, 319), (169, 319), (184, 331), (140, 330)], (222, 163, 65, 255))
    p.ellipse((54, 166, 185, 286), fill=white)
    p.polygon([(112, 203), (106, 111), (119, 66), (148, 61),
               (160, 93), (144, 144), (145, 211)], white)
    p.ellipse((105, 43, 164, 102), fill=white)
    p.polygon([(153, 66), (228, 76), (154, 88)], (224, 166, 65, 255))
    if mouth:
        p.polygon([(154, 82), (225, 79), (203, 102), (157, 96)], (196, 127, 52, 255))
    else:
        p.line([(157, 84), (219, 80)], (151, 105, 49, 255), 2)
    eye(p, 143, 58, mood)
    p.polygon([(91, 169), (157, 166), (176, 252), (77, 252)], (36, 83, 96, 255))
    p.line([(95, 185), (157, 185)], (224, 183, 91, 255), 3)
    p.rounded((128, 207, 164, 239), 4, fill=(246, 231, 193, 255))
    p.polygon([(105, 43), (122, 28), (151, 30), (163, 44)], (33, 105, 111, 255))
    return finalize(im, w, h)


@lru_cache(maxsize=100)
def sprite(speaker, mood, talking):
    mood = mood if mood in ("stand", "happy", "sad", "scared", "think", "work") else "stand"
    return {
        "adou": draw_adou, "xiaoman": draw_xiaoman, "ali": draw_ali,
        "tao": draw_tao, "bailu": draw_bailu,
    }[speaker](mood, talking)


@lru_cache(maxsize=2)
def background(name: str):
    aliases = {"postoffice": "postoffice_room", "keeper": "keeper_room"}
    name = aliases.get(name, name)
    path = ROOT / "images" / f"{name}.jpg"
    im = Image.open(path).convert("RGB")
    # Slightly larger than the output for slow camera moves.
    return im.resize((1408, 792), Image.Resampling.LANCZOS).convert("RGBA")


@lru_cache(maxsize=1)
def caption_gradient():
    grad = Image.new("RGBA", (W, 230), (0, 0, 0, 0))
    a = np.zeros((230, W, 4), dtype=np.uint8)
    for y in range(230):
        alpha = int(205 * (y / 229) ** 1.55)
        a[y, :, :3] = (13, 42, 47)
        a[y, :, 3] = alpha
    return Image.fromarray(a, "RGBA")


@lru_cache(maxsize=1)
def glow_sprite():
    g = Image.new("RGBA", (300, 300), (0, 0, 0, 0))
    d = ImageDraw.Draw(g)
    d.ellipse((28, 35, 272, 270), fill=(255, 218, 133, 80))
    return g.filter(ImageFilter.GaussianBlur(35))


@lru_cache(maxsize=12)
def rain_layer(phase: int):
    rng = np.random.default_rng(720 + phase)
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    for _ in range(150):
        x = int(rng.integers(-80, W + 80)); y = int(rng.integers(-60, H))
        length = int(rng.integers(16, 37))
        d.line((x, y, x - 8, y + length), fill=(218, 239, 244, 90), width=2)
    return im


@lru_cache(maxsize=6)
def fog_layer(phase: int):
    rng = np.random.default_rng(910 + phase)
    im = Image.new("RGBA", (W + 260, H), (0, 0, 0, 0))
    for _ in range(18):
        x = int(rng.integers(-100, W + 100)); y = int(rng.integers(270, 610))
        ww = int(rng.integers(230, 530)); hh = int(rng.integers(45, 110))
        layer = Image.new("RGBA", (ww, hh), (226, 239, 230, 35))
        layer = layer.filter(ImageFilter.GaussianBlur(25))
        im.alpha_composite(layer, (x, y))
    return im


@lru_cache(maxsize=16)
def wheel_sprite(angle_index: int):
    im, p = canvas(140, 140)
    p.ellipse((8, 8, 132, 132), outline=(32, 67, 72, 255), width=7)
    p.ellipse((18, 18, 122, 122), outline=(225, 224, 204, 255), width=2)
    angle = angle_index * math.tau / 16
    cx = cy = 70
    for k in range(12):
        a = angle + k * math.tau / 12
        p.line([(cx, cy), (cx + 51 * math.cos(a), cy + 51 * math.sin(a))],
               (202, 211, 196, 255), 2)
    p.ellipse((60, 60, 80, 80), fill=(40, 82, 88, 255))
    return finalize(im, 140, 140)


@lru_cache(maxsize=1)
def bike_base():
    im, p = canvas(460, 330)
    # wheels and frame; spokes are dynamic overlays
    for cx, cy in (95, 250):
        p.ellipse((cx - 62, cy - 62, cx + 62, cy + 62),
                  outline=(30, 60, 66, 255), width=9)
    for cx, cy in (360, 250):
        p.ellipse((cx - 62, cy - 62, cx + 62, cy + 62),
                  outline=(30, 60, 66, 255), width=9)
    frame = (30, 119, 119, 255)
    for a, b in [((95, 250), (220, 250)), ((220, 250), (180, 155)),
                 ((180, 155), (95, 250)), ((180, 155), (300, 160)),
                 ((300, 160), (220, 250)), ((300, 160), (360, 250)),
                 ((180, 155), (165, 127)), ((300, 160), (292, 126))]:
        p.line([a, b], frame, 9)
    p.line([(151, 126), (198, 126)], (49, 65, 63, 255), 9)
    p.line([(279, 124), (319, 116)], (49, 65, 63, 255), 7)
    p.line([(315, 116), (327, 133)], (49, 65, 63, 255), 6)
    p.ellipse((202, 232, 238, 268), fill=(42, 69, 71, 255))
    p.line([(220, 250), (246, 267)], (196, 177, 133, 255), 5)
    p.line([(240, 267), (260, 267)], (49, 65, 63, 255), 6)
    # rear tool rack and front basket
    p.line([(72, 178), (151, 178)], (44, 74, 76, 255), 6)
    p.rounded((311, 139, 383, 194), 8, fill=(181, 132, 76, 255),
              outline=(126, 88, 55, 255), width=3)
    for x in (326, 344, 362):
        p.line([(x, 143), (x, 190)], (219, 174, 107, 255), 2)
    p.polygon([(326, 140), (349, 121), (371, 140)], (250, 232, 187, 255))
    return finalize(im, 460, 330)


def draw_bike_group(t, talking):
    im = bike_base().copy()
    angle = int((t * 18) % 16)
    wheel = wheel_sprite(angle)
    im.alpha_composite(wheel, (95 - 70, 250 - 70))
    im.alpha_composite(wheel_sprite((angle + 4) % 16), (360 - 70, 250 - 70))
    adou = draw_adou("work" if talking else "happy", talking, ride=True)
    im.alpha_composite(adou, (133, -10))
    xm = sprite("xiaoman", "happy", False).resize((126, 156), Image.Resampling.LANCZOS)
    im.alpha_composite(xm, (12, 53))
    return im


@lru_cache(maxsize=1)
def boat_base():
    im, p = canvas(460, 250)
    p.polygon([(46, 142), (409, 142), (365, 211), (103, 211)], (143, 86, 53, 255))
    p.polygon([(68, 151), (386, 151), (354, 194), (109, 194)], (196, 130, 76, 255))
    p.line([(74, 166), (377, 166)], (111, 70, 47, 255), 4)
    p.line([(260, 132), (399, 49)], (117, 81, 52, 255), 8)
    p.ellipse((389, 39, 415, 57), fill=(166, 111, 65, 255))
    return finalize(im, 460, 250)


def present_speakers(scene):
    result = []
    for line in scene["lines"]:
        if line["speaker"] != "narrator" and line["speaker"] not in result:
            result.append(line["speaker"])
    return result


def active_line(scene, t):
    for line in scene["lines"]:
        if line["start"] - 0.05 <= t <= line["end"] + 0.02:
            return line
    return None


def camera_crop(bg, scene, local_t, scene_index):
    # 4% slow push or pull, with a gentle horizontal drift.
    progress = min(1.0, max(0.0, local_t / max(1.0, scene["duration"])))
    direction = -1 if scene_index % 2 else 1
    zoom = 1.025 + 0.045 * (progress if direction == 1 else 1 - progress)
    cw, ch = int(W / zoom), int(H / zoom)
    max_x = bg.width - cw
    max_y = bg.height - ch
    cx = 0.5 + direction * 0.055 * (progress - 0.5)
    x = int(max(0, min(1, cx)) * max_x)
    y = int(0.53 * max_y)
    return bg.crop((x, y, x + cw, y + ch)).resize((W, H), Image.Resampling.BILINEAR)


def add_scene_effects(img, scene, local_t):
    bg_name = scene["background"]
    if bg_name == "forest":
        phase = int(local_t * 1.5) % 6
        fog = fog_layer(phase)
        x = int((local_t * 9) % 180) - 130
        img.alpha_composite(fog, (x, 190))
    elif bg_name == "rainvalley":
        img.alpha_composite(rain_layer(int(local_t * 10) % 12))
    elif bg_name in ("harbor", "lighthouse", "ship", "starry"):
        # moving glints on the water, kept subtle
        overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        d = ImageDraw.Draw(overlay)
        rng = np.random.default_rng(44)
        for i in range(34):
            x = int(rng.integers(0, W)); base_y = int(rng.integers(400, 650))
            if bg_name == "lighthouse" and x > 480 and x < 800:
                continue
            phase = 0.5 + 0.5 * math.sin(local_t * 1.8 + i)
            length = int(12 + 28 * phase)
            d.line((x, base_y, x + length, base_y), fill=(235, 249, 226, int(20 + 55 * phase)), width=2)
        img.alpha_composite(overlay)
    if bg_name in ("lighthouse", "starry"):
        # soft rotating beam, rendered as a translucent polygon
        overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        d = ImageDraw.Draw(overlay)
        if bg_name == "lighthouse":
            ox, oy = 649, 238
            sweep = math.sin(local_t * 0.42) * 0.75 - 0.15
        else:
            ox, oy = 932, 329
            sweep = -0.25 + math.sin(local_t * 0.25) * 0.35
        length = 1500
        a1, a2 = sweep - 0.035, sweep + 0.075
        points = [(ox, oy), (ox + length * math.cos(a1), oy + length * math.sin(a1)),
                  (ox + length * math.cos(a2), oy + length * math.sin(a2))]
        d.polygon(points, fill=(255, 241, 178, 31))
        img.alpha_composite(overlay.filter(ImageFilter.GaussianBlur(12)))
    if bg_name == "lamproom":
        pulse = 12 + int(7 * math.sin(local_t * 2.1))
        glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        gd = ImageDraw.Draw(glow)
        gd.ellipse((420, 40, 870, 430), fill=(255, 193, 88, pulse))
        img.alpha_composite(glow.filter(ImageFilter.GaussianBlur(60)))
    if bg_name in ("windmill", "town", "return"):
        overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        d = ImageDraw.Draw(overlay)
        for i in range(16):
            x = (i * 103 + int(local_t * (16 + i % 4 * 4))) % (W + 80) - 40
            y = 250 + (i * 47) % 280 + int(8 * math.sin(local_t + i))
            d.ellipse((x, y, x + 9, y + 5), fill=(224, 169, 83, 75))
        img.alpha_composite(overlay)
    return img


def draw_characters(img, chapter, scene, local_t):
    speakers = present_speakers(scene)
    current = active_line(scene, local_t + scene["start"])
    current_speaker = current["speaker"] if current else None
    talking = bool(current and current["speaker"] != "narrator")
    ride_mode = (chapter["number"] == 1 and scene["index"] == 3) or (
        chapter["number"] == 8 and scene["index"] == 2
    )
    boat_mode = scene["background"] in ("harbor", "bay") and chapter["number"] == 5 and scene["index"] == 2

    if ride_mode and "adou" in speakers:
        group = draw_bike_group(local_t, talking and current_speaker == "adou")
        base_y = 603
        x = 410 if "ali" in speakers else 405
        bob = int(math.sin(local_t * 5.0) * 2)
        img.alpha_composite(group, (x, base_y - 330 + bob))
        if "ali" in speakers:
            ali = sprite("ali", "happy", False)
            img.alpha_composite(ali, (900, base_y - 275))
        return

    if boat_mode:
        boat = boat_base()
        x = 405
        y = 535 + int(math.sin(local_t * 1.7) * 4)
        adou = sprite("adou", "work" if current_speaker == "adou" else "happy",
                      talking and current_speaker == "adou").resize((190, 228), Image.Resampling.LANCZOS)
        xm = sprite("xiaoman", "think" if current_speaker == "xiaoman" else "happy",
                    talking and current_speaker == "xiaoman").resize((150, 186), Image.Resampling.LANCZOS)
        boat.alpha_composite(adou, (115, -135))
        boat.alpha_composite(xm, (245, -105))
        img.alpha_composite(boat, (x, y))
        return

    if not speakers:
        return
    n = len(speakers)
    if n == 1:
        xs = [620]
    elif n == 2:
        xs = [435, 790]
    elif n == 3:
        xs = [330, 610, 880]
    else:
        xs = [245, 505, 765, 1015]
    base_y = 600 if scene["background"] not in ("lamproom", "keeper") else 615
    if scene["background"] == "ship":
        xs = [350, 640, 900][:n] if n <= 3 else xs
    for i, speaker in enumerate(speakers):
        line = current if current_speaker == speaker else None
        mood = line["pose"] if line else ("happy" if scene["mood"] and "重逢" in scene["mood"] else "stand")
        is_talking = bool(line)
        spr = sprite(speaker, mood, is_talking and int(local_t * 7) % 2 == 0)
        # Keep all feet on roughly the same ground while respecting different heights.
        hh = spr.height
        scale = 0.92 if speaker in ("bailu", "adou") else 0.88
        if scene["background"] == "lamproom":
            scale *= 0.90
        nw, nh = int(spr.width * scale), int(hh * scale)
        if scale != 1:
            spr = spr.resize((nw, nh), Image.Resampling.LANCZOS)
        x = xs[i] - nw // 2
        bob = int(math.sin(local_t * 2.2 + i * 1.4) * 2)
        if is_talking:
            bob -= abs(int(math.sin(local_t * 5.0) * 3))
        y = base_y - nh + bob
        # ground shadow
        sh = Image.new("RGBA", (nw + 50, 30), (0, 0, 0, 0))
        sd = ImageDraw.Draw(sh)
        sd.ellipse((10, 5, nw + 30, 25), fill=(30, 48, 43, 65))
        sh = sh.filter(ImageFilter.GaussianBlur(7))
        img.alpha_composite(sh, (x - 25, base_y - 17))
        if is_talking:
            glow = glow_sprite()
            img.alpha_composite(glow, (x + nw // 2 - 150, y + 50))
        img.alpha_composite(spr, (x, y))


def draw_scene_frame(chapter, scene, local_t, scene_index=1):
    bg = background(scene["background"])
    img = camera_crop(bg, scene, local_t, scene_index).convert("RGBA")
    img = add_scene_effects(img, scene, local_t)
    draw_characters(img, chapter, scene, local_t)
    # a subtle vignette keeps attention in the center
    vignette = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    # Corner shading is very light to preserve the watercolor palette.
    vd = ImageDraw.Draw(vignette)
    img.alpha_composite(vignette)
    return img


def wrap_caption(text, fnt, max_width):
    if fnt.getlength(text) <= max_width:
        return [text]
    # Prefer punctuation near the middle.
    punctuation = "，。！？；：、"
    candidates = [i + 1 for i, ch in enumerate(text) if ch in punctuation and 8 < i < len(text) - 4]
    if candidates:
        midpoint = min(candidates, key=lambda i: abs(i - len(text) / 2))
        first, second = text[:midpoint], text[midpoint:]
        if fnt.getlength(first) <= max_width and fnt.getlength(second) <= max_width:
            return [first, second]
    lines, current = [], ""
    for ch in text:
        trial = current + ch
        if current and fnt.getlength(trial) > max_width:
            lines.append(current)
            current = ch
        else:
            current = trial
    if current:
        lines.append(current)
    return lines


@lru_cache(maxsize=400)
def caption_layout(text: str, speaker: str):
    size = 29
    f = font(size, bold=False)
    lines = wrap_caption(text, f, 1130)
    while len(lines) > 2 and size > 23:
        size -= 1
        f = font(size)
        lines = wrap_caption(text, f, 1130)
    return tuple(lines), size


def draw_caption(img, line, chapter):
    img.alpha_composite(caption_gradient(), (0, H - 230))
    d = ImageDraw.Draw(img)
    speaker = line["speaker"]
    name = SPEAKER_NAMES[speaker]
    color = SPEAKER_COLORS[speaker]
    nf = font(19, bold=True)
    # speaker chip
    label_w = int(nf.getlength(name)) + 28
    d.rounded_rectangle((58, 566, 58 + label_w, 598), radius=14,
                        fill=(15, 47, 52, 210), outline=(*color, 150), width=1)
    d.text((72, 570), name, font=nf, fill=color)
    lines, size = caption_layout(line["text"], speaker)
    f = font(size, bold=(speaker != "narrator"))
    y = 608 if len(lines) == 1 else 604
    for i, text in enumerate(lines):
        # restrained shadow for readability over watercolor detail
        d.text((65, y + i * 37 + 2), text, font=f, fill=(5, 25, 29, 210))
        d.text((63, y + i * 37), text, font=f, fill=(255, 250, 237, 255))
    # chapter marker
    cf = font(18, bold=True)
    marker = f"第{CHAPTER_CN[chapter['number'] - 1]}章  {chapter['title']}"
    d.text((49, 31), marker, font=cf, fill=(8, 35, 40, 150))
    d.text((47, 29), marker, font=cf, fill=(255, 249, 231, 235))


def draw_centered_text(img, text, y, fnt, fill, shadow=True):
    d = ImageDraw.Draw(img)
    box = d.textbbox((0, 0), text, font=fnt)
    x = (W - (box[2] - box[0])) / 2
    if shadow:
        d.text((x + 2, y + 3), text, font=fnt, fill=(14, 41, 45, 190))
    d.text((x, y), text, font=fnt, fill=fill)


def draw_opening(t):
    bg = background("postoffice")
    progress = min(1, t / 11)
    zoom = 1.02 + 0.04 * progress
    cw, ch = int(W / zoom), int(H / zoom)
    x = (bg.width - cw) // 2; y = int((bg.height - ch) * 0.5)
    img = bg.crop((x, y, x + cw, y + ch)).resize((W, H), Image.Resampling.BILINEAR).convert("RGBA")
    veil = Image.new("RGBA", (W, H), (19, 51, 55, 72))
    img.alpha_composite(veil)
    alpha = min(1, t / 1.2, (11 - t) / 1.0)
    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    od = ImageDraw.Draw(overlay)
    od.rounded_rectangle((166, 160, 1114, 510), radius=38, fill=(20, 54, 58, int(145 * alpha)))
    img.alpha_composite(overlay)
    title_f = font(72, bold=True, serif=True)
    sub_f = font(28)
    small_f = font(22)
    col = (255, 246, 220, int(255 * alpha))
    draw_centered_text(img, "鹈鹕阿兜与顺风邮局", 224, title_f, col)
    draw_centered_text(img, "一只鹈鹕 · 一辆旧自行车 · 一封迟到的信", 337, sub_f, col)
    draw_centered_text(img, "原创温馨有声绘本故事  ·  全八章", 405, small_f,
                       (211, 235, 222, int(235 * alpha)))
    return img


def draw_chapter_card(chapter, t):
    local = t - chapter["start"]
    scene = chapter["scenes"][0]
    bg = background(scene["background"])
    img = camera_crop(bg, scene, min(local, 20), 1).convert("RGBA")
    overlay = Image.new("RGBA", (W, H), (14, 45, 51, 145))
    img.alpha_composite(overlay)
    alpha = min(1, local / 0.45, (chapter["title_duration"] - local) / 0.45)
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    nf = font(27, bold=True)
    tf = font(65, bold=True, serif=True)
    number = f"第 {CHAPTER_CN[chapter['number'] - 1]} 章"
    for text, y, fnt, color in [
        (number, 238, nf, (166, 226, 207, int(255 * alpha))),
        (chapter["title"], 302, tf, (255, 247, 225, int(255 * alpha))),
    ]:
        box = d.textbbox((0, 0), text, font=fnt)
        x = (W - (box[2] - box[0])) / 2
        d.text((x, y), text, font=fnt, fill=color)
    d.line((490, 410, 790, 410), fill=(241, 190, 108, int(210 * alpha)), width=3)
    img.alpha_composite(layer)
    return img


def draw_ending(t):
    bg = background("starry")
    img = camera_crop(bg, {"duration": 13}, min(t, 13), 2).convert("RGBA")
    overlay = Image.new("RGBA", (W, H), (13, 42, 50, 90))
    img.alpha_composite(overlay)
    alpha = min(1, t / 1.4, (13 - t) / 1.5)
    draw_centered_text(img, "故事送到了", 220, font(68, bold=True, serif=True),
                       (255, 246, 220, int(255 * alpha)))
    draw_centered_text(img, "愿你也有敢出发的勇气，和愿意一起上路的朋友。", 340, font(29),
                       (244, 244, 226, int(255 * alpha)))
    draw_centered_text(img, "全 剧 终", 443, font(25, bold=True),
                       (173, 229, 211, int(255 * alpha)))
    return img


# Flatten line starts for efficient subtitle lookup.
ALL_LINES = []
for ch in TIMELINE["chapters"]:
    for sc in ch["scenes"]:
        for ln in sc["lines"]:
            ALL_LINES.append((ch, sc, ln))
LINE_STARTS = [x[2]["start"] for x in ALL_LINES]


def chapter_for_time(t):
    for ch in TIMELINE["chapters"]:
        if ch["start"] <= t < ch["end"]:
            return ch
    return None


def frame_at(t):
    if t < TIMELINE["opening_duration"]:
        return draw_opening(t)
    if t >= TIMELINE["duration"] - TIMELINE["ending_duration"]:
        return draw_ending(t - (TIMELINE["duration"] - TIMELINE["ending_duration"]))
    ch = chapter_for_time(t)
    if ch is None:
        # final fractional frame
        return draw_ending(12.9)
    if t < ch["start"] + ch["title_duration"]:
        return draw_chapter_card(ch, t)
    scene = None
    for sc in ch["scenes"]:
        if sc["start"] <= t < sc["end"]:
            scene = sc
            break
    if scene is None:
        scene = ch["scenes"][-1]
    local = max(0, t - scene["start"])
    idx = scene["index"]
    current_img = draw_scene_frame(ch, scene, local, idx)
    transition = 0.55
    if local < transition:
        if idx > 1:
            prev = ch["scenes"][idx - 1]
            prev_local = max(0, prev["duration"] - transition + local)
            prev_img = draw_scene_frame(ch, prev, prev_local, idx - 1)
            alpha = local / transition
            current_img = Image.blend(prev_img, current_img, alpha)
        elif idx == 1:
            # Crossfade the chapter card into the first scene.
            card = draw_chapter_card(ch, ch["start"] + ch["title_duration"] - 0.01)
            current_img = Image.blend(card, current_img, local / transition)
    # Find subtitle line. Keep it visible through the short gap after speech.
    j = bisect.bisect_right(LINE_STARTS, t) - 1
    if j >= 0:
        ch2, sc2, ln = ALL_LINES[j]
        if ln["start"] - 0.08 <= t < ln["end"] + ln["gap"] + 0.03 and ch2 is ch and sc2 is scene:
            draw_caption(current_img, ln, ch)
    return current_img.convert("RGB")


def save_previews():
    times = [3.0, 17.0, 28.0, 160.0, 260.0, 520.0, 800.0, 1120.0, 1450.0, 1710.0, 1900.0]
    out = ROOT / "build" / "previews"
    out.mkdir(parents=True, exist_ok=True)
    for t in times:
        im = frame_at(t).convert("RGB")
        path = out / f"frame_{int(t):04d}.jpg"
        im.save(path, quality=91)
        print(path)


def render_chapter(number):
    ch = TIMELINE["chapters"][number - 1]
    nframes = round(ch["duration"] * FPS)
    out = ROOT / "build" / f"chapter_{number:02d}.mp4"
    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "warning", "-y",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
        "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "22",
        "-threads", "2", "-pix_fmt", "yuv420p", "-r", str(FPS), str(out),
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    try:
        for f in range(nframes):
            t = ch["start"] + f / FPS
            im = frame_at(t)
            proc.stdin.write(np.asarray(im, dtype=np.uint8).tobytes())
            if f % 300 == 0:
                print(f"ch{number} {f}/{nframes} ({f/FPS/60:.1f}min)", flush=True)
        proc.stdin.close()
        code = proc.wait()
        if code:
            raise RuntimeError(f"ffmpeg exited {code}")
    except Exception:
        proc.kill()
        raise
    print(f"finished {out}", flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--preview", action="store_true")
    ap.add_argument("--chapter", type=int)
    args = ap.parse_args()
    if args.preview:
        save_previews()
    elif args.chapter:
        render_chapter(args.chapter)
    else:
        for n in range(1, 9):
            render_chapter(n)


if __name__ == "__main__":
    main()
