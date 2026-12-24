"""Draw the ScrutifAI icon files of the command-line tool: assets/scrutifai.ico (16, 32, 48, 256) for the Windows
shortcut and assets/scrutifai.png (256) for the Linux menu entry. `scrutifai up` puts them on the desktop and in the
app menu (src/shortcut.ts).

The shapes and the light colours are those of web/public/favicon.svg (viewBox 62 23 76 76): a window with three dots
in its title bar and a cursor. Run again only when that drawing changes:

    python cli/scripts/make-icons.py        (needs Pillow)
"""

from pathlib import Path

from PIL import Image, ImageDraw

MAIN = (0x14, 0x55, 0xCF, 255)
CURSOR = (0x0E, 0x8F, 0x63, 255)
FACE = (255, 255, 255, 255)
BOX = (62.0, 23.0, 76.0)  # the viewBox: left, top, size
BIG = 2048  # drawn large, then made smaller, so the edges are smooth


def draw() -> Image.Image:
    k = BIG / BOX[2]

    def x(v: float) -> float:
        return (v - BOX[0]) * k

    def y(v: float) -> float:
        return (v - BOX[1]) * k

    img = Image.new("RGBA", (BIG, BIG), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # the window: a rounded rectangle 68 x 62 at (66, 30), corner 7, with a line of 5 on its edge
    d.rounded_rectangle((x(63.5), y(27.5), x(136.5), y(94.5)), radius=9.5 * k, fill=MAIN)
    d.rounded_rectangle((x(68.5), y(32.5), x(131.5), y(89.5)), radius=4.5 * k, fill=FACE)
    # the title bar's line, 4 thick, at y 47
    d.rectangle((x(68.5), y(45), x(131.5), y(49)), fill=MAIN)
    for cx in (79, 88, 97):
        d.ellipse((x(cx - 2.6), y(39 - 2.6), x(cx + 2.6), y(39 + 2.6)), fill=MAIN)
    # the cursor, moved to (92, 56)
    points = [(0, 0), (0, 20), (5, 15), (8, 22), (11.5, 20.5), (8.5, 13.8), (15, 13.5)]
    d.polygon([(x(92 + px), y(56 + py)) for px, py in points], fill=CURSOR)
    return img


def main() -> None:
    out = Path(__file__).resolve().parents[1] / "assets"
    out.mkdir(exist_ok=True)
    big = draw()
    big.resize((256, 256), Image.LANCZOS).save(out / "scrutifai.png", optimize=True)
    sizes = [(16, 16), (32, 32), (48, 48), (256, 256)]
    big.resize((256, 256), Image.LANCZOS).save(out / "scrutifai.ico", sizes=sizes)
    print("wrote", out / "scrutifai.png", "and", out / "scrutifai.ico")


if __name__ == "__main__":
    main()
