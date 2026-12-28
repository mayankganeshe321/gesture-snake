"""Generate a crisp modern neon-emerald desktop icon for Gesture Snake."""

from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

ASSETS_DIR = Path(__file__).resolve().parent / "assets"
ASSETS_DIR.mkdir(parents=True, exist_ok=True)


def make_icon() -> None:
    size = 512
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # Dark obsidian rounded squircle background
    margin = 24
    draw.rounded_rectangle(
        [margin, margin, size - margin, size - margin],
        radius=110,
        fill=(10, 16, 28, 255),
        outline=(28, 224, 150, 190),
        width=10,
    )

    # Subtle glowing inner grid halo
    glow_bg = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow_bg)
    gd.ellipse([90, 90, 422, 422], fill=(16, 185, 129, 70))
    glow_bg = glow_bg.filter(ImageFilter.GaussianBlur(52))
    img = Image.alpha_composite(img, glow_bg)

    # Subtle arcade grid lines
    grid_layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    gld = ImageDraw.Draw(grid_layer)
    for pos in range(96, size - 64, 56):
        gld.line([(pos, 72), (pos, size - 72)], fill=(34, 211, 238, 26), width=2)
        gld.line([(72, pos), (size - 72, pos)], fill=(34, 211, 238, 26), width=2)
    img = Image.alpha_composite(img, grid_layer)

    # Stylized modern S-curved glowing snake body
    path = [
        (132, 368),
        (256, 368),
        (338, 368),
        (366, 336),
        (366, 276),
        (338, 248),
        (184, 248),
        (146, 216),
        (146, 162),
        (180, 134),
        (296, 134),
    ]

    snake_glow = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    sgd = ImageDraw.Draw(snake_glow)
    sgd.line(path, fill=(16, 245, 154, 175), width=68, joint="curve")
    snake_glow = snake_glow.filter(ImageFilter.GaussianBlur(22))
    img = Image.alpha_composite(img, snake_glow)

    snake_layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    sd = ImageDraw.Draw(snake_layer)
    # Outer stroke
    sd.line(path, fill=(12, 198, 128, 255), width=56, joint="curve")
    # Inner bright highlight
    sd.line(path, fill=(94, 255, 192, 255), width=28, joint="curve")

    # Rounded tail cap
    tx, ty = path[0]
    sd.ellipse([tx - 24, ty - 24, tx + 24, ty + 24], fill=(16, 215, 140, 255))

    # Head
    hx, hy = path[-1]
    sd.ellipse([hx - 36, hy - 34, hx + 44, hy + 34], fill=(56, 250, 178, 255))
    # Eyes
    sd.ellipse([hx + 6, hy - 20, hx + 24, hy - 2], fill=(9, 17, 28, 255))
    sd.ellipse([hx + 6, hy + 4, hx + 24, hy + 22], fill=(9, 17, 28, 255))
    sd.ellipse([hx + 12, hy - 16, hx + 18, hy - 10], fill=(255, 255, 255, 255))
    sd.ellipse([hx + 12, hy + 8, hx + 18, hy + 14], fill=(255, 255, 255, 255))

    # Glowing coral/magenta food orb near head
    fx, fy = 398, 134
    orb_glow = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ogd = ImageDraw.Draw(orb_glow)
    ogd.ellipse([fx - 40, fy - 40, fx + 40, fy + 40], fill=(255, 76, 130, 190))
    orb_glow = orb_glow.filter(ImageFilter.GaussianBlur(18))
    img = Image.alpha_composite(img, orb_glow)

    sd.ellipse([fx - 22, fy - 22, fx + 22, fy + 22], fill=(255, 86, 138, 255))
    sd.ellipse([fx - 10, fy - 12, fx + 2, fy], fill=(255, 224, 236, 240))

    img = Image.alpha_composite(img, snake_layer)

    png_path = ASSETS_DIR / "snake_icon.png"
    ico_path = ASSETS_DIR / "snake_icon.ico"
    img.save(png_path, "PNG")
    img.save(
        ico_path,
        "ICO",
        sizes=[(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)],
    )
    print(f"Saved {png_path} and {ico_path}")


if __name__ == "__main__":
    make_icon()
