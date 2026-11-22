# -*- coding: utf-8 -*-
"""
make-icon.py —— Lynn（风铃）应用图标生成器（终稿设计：白底 + 墨色衬线斜体 L + 朱砂帆）

设计：白卡圆角方 + Book Antiqua Bold Italic 的 "L"（墨色 --ink #37352F）+
尾部朱砂帆（--seal #D44C47，菱形，沿笔势续在飘尾末端）。配色全部来自
src/renderer/styles/tokens.css。加 --black 用纯黑字替代墨色。

用法：python scripts/make-icon.py [--black]
输出（直接写项目）：
  assets/icon-1024.png / assets/icon.png / assets/tray.png
  build/icon.png / build/icon.ico / public/favicon.ico
同时在 %TEMP%/lynn-icon-final/ 留一份镜像，并输出 design-previews/icon-redesign.png。
所有几何以 1024 视口定义、S=4 超采样渲染后 LANCZOS 缩放。
"""

import math
import os
import shutil
import sys
import tempfile

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
S = 4
CANVAS = 1024 * S

INK = (55, 53, 47, 255)        # --ink
SEAL = (212, 76, 71, 255)      # --seal
PAPER = (255, 255, 255, 255)
DARK = (13, 14, 16, 255)
WHT = (242, 242, 239, 255)     # 托盘白字
CORNER = 232
FONT = "BOOKOSBI.TTF"          # Book Antiqua Bold Italic
SIZE = 640                     # 字号（pt），字形高约 3/4 画布
SAIL = 52                      # 朱砂帆半对角

WINS = os.sep.join(["C:", "Windows", "Fonts"])


def diamond(half, color):
    """圆角菱形：圆角方块旋转 45°，内部 2x 抗锯齿"""
    side = half * 2 / math.sqrt(2)
    k = 2
    w = max(2, int(side * k))
    t = Image.new("RGBA", (w, w), (0, 0, 0, 0))
    ImageDraw.Draw(t).rounded_rectangle([0, 0, w - 1, w - 1],
                                        radius=int(w * 0.16), fill=color)
    return t.rotate(45, expand=True, resample=Image.BICUBIC)


def tail_tip(im, exclude=None):
    """字形下半部最右非背景像素 = 飘尾末端（exclude 排除不透明卡面）"""
    px = im.load()
    tip = None
    for y in range(CANVAS // 2, CANVAS, 4):
        for x in range(CANVAS - 2, 0, -4):
            p = px[x, y]
            is_bg = (exclude is not None and p[3] > 128 and
                     abs(p[0] - exclude[0]) + abs(p[1] - exclude[1]) +
                     abs(p[2] - exclude[2]) <= 60)
            if p[3] > 128 and not is_bg:
                if tip is None or x > tip[0]:
                    tip = (x, y)
                break
    return tip


def render(letter):
    im = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, CANVAS - 1, CANVAS - 1],
                        radius=CORNER * S, fill=PAPER)
    f = ImageFont.truetype(local_font, SIZE * S)
    bb = d.textbbox((0, 0), "L", font=f)
    ox = (CANVAS - (bb[2] - bb[0])) // 2 - bb[0]
    oy = (CANVAS - (bb[3] - bb[1])) // 2 - bb[1]
    d.text((ox, oy), "L", font=f, fill=letter)
    tip = tail_tip(im, exclude=PAPER)
    sail = diamond(SAIL, SEAL)
    sx = tip[0] / S + 62
    sy = tip[1] / S + 14
    im.alpha_composite(sail, (int(sx * S - sail.width / 2),
                              int(sy * S - sail.height / 2)))
    return im


def render_tray():
    """托盘：与应用图标一致的白卡 + 墨色 L + 朱砂帆（16px 下仍可辨）"""
    im = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, CANVAS - 1, CANVAS - 1],
                        radius=CORNER * S, fill=PAPER)
    f = ImageFont.truetype(local_font, SIZE * S)
    bb = d.textbbox((0, 0), "L", font=f)
    ox = (CANVAS - (bb[2] - bb[0])) // 2 - bb[0]
    oy = (CANVAS - (bb[3] - bb[1])) // 2 - bb[1]
    d.text((ox, oy), "L", font=f, fill=INK)
    tip = tail_tip(im, exclude=PAPER)
    sail = diamond(SAIL * 1.15, SEAL)
    sx = tip[0] / S + 62
    sy = tip[1] / S + 14
    im.alpha_composite(sail, (int(sx * S - sail.width / 2),
                              int(sy * S - sail.height / 2)))
    return im


def down(im, size):
    return im.resize((size, size), Image.LANCZOS)


def save_ico(master1024, path, sizes):
    imgs = [down(master1024, s) for s in sizes]
    imgs[0].save(path, format="ICO", append_images=imgs[1:])


def main():
    global local_font
    use_black = "--black" in sys.argv
    letter = (10, 10, 10, 255) if use_black else INK

    local_font = os.path.join(tempfile.gettempdir(), FONT)
    if not os.path.exists(local_font):
        shutil.copyfile(os.path.join(WINS, FONT), local_font)

    master = down(render(letter), 1024)
    tray16 = down(render_tray(), 16)

    targets = [
        (master, os.path.join(ROOT, "assets", "icon-1024.png")),
        (down(master, 512), os.path.join(ROOT, "assets", "icon.png")),
        (down(master, 512), os.path.join(ROOT, "build", "icon.png")),
        (tray16, os.path.join(ROOT, "assets", "tray.png")),
    ]
    for im, path in targets:
        im.save(path)
        print("png:", path)

    save_ico(master, os.path.join(ROOT, "build", "icon.ico"),
             [256, 128, 64, 48, 32, 16])
    print("ico:", os.path.join(ROOT, "build", "icon.ico"))
    save_ico(down(master, 256), os.path.join(ROOT, "public", "favicon.ico"),
             [48, 32, 16])
    print("ico:", os.path.join(ROOT, "public", "favicon.ico"))

    # TEMP 镜像（沙箱提权失败时的备份交付物）
    mirror = os.path.join(tempfile.gettempdir(), "lynn-icon-final")
    os.makedirs(mirror, exist_ok=True)
    master.save(os.path.join(mirror, "icon-1024.png"))
    down(master, 512).save(os.path.join(mirror, "icon.png"))
    tray16.save(os.path.join(mirror, "tray.png"))
    save_ico(master, os.path.join(mirror, "icon.ico"), [256, 128, 64, 48, 32, 16])
    save_ico(down(master, 256), os.path.join(mirror, "favicon.ico"), [48, 32, 16])
    print("mirror:", mirror)

    # 确认拼版（大图 + 小尺寸阶梯 + 托盘）
    tile = 340
    sheet = Image.new("RGB", (tile + 26 + 460, 500), (24, 24, 26))
    d = ImageDraw.Draw(sheet)
    big = master.resize((tile, tile), Image.LANCZOS)
    sheet.paste(big, (26, 30), big)
    d.text((30, 8), "icon 1024", fill=(235, 235, 235))
    sx = tile + 46
    for s in (64, 48, 32, 24, 16):
        sm = down(master, s)
        sheet.paste(sm, (sx, 60), sm)
        sx += s + 12
    d.text((tile + 46, 38), "64/48/32/24/16", fill=(180, 180, 185))
    d.rectangle([tile + 46, 150, tile + 46 + 200, 190], fill=(20, 20, 22))
    t32 = tray16.resize((32, 32), Image.LANCZOS)
    sheet.paste(t32, (tile + 56, 154), t32)
    d.rectangle([tile + 46, 200, tile + 46 + 200, 240], fill=(240, 240, 238))
    sheet.paste(t32, (tile + 56, 204), t32)
    d.text((tile + 260, 165), "tray 16px x2 (dark/light)", fill=(180, 180, 185))
    preview = os.path.join(ROOT, "design-previews", "icon-redesign.png")
    sheet.save(preview)
    print("preview:", preview)


if __name__ == "__main__":
    main()
