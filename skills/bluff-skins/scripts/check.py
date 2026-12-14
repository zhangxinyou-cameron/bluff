"""Validate one exported skins tree without installing or modifying it."""
import json
import re
import sys
from pathlib import Path

FIELDS = {"back": ("top", "bottom", "trim"), "face": ("top", "bottom", "trim", "black", "red"),
          "felt": ("edge", "light", "rail"),
          "chip": ("red", "blue", "gold", "black", "green", "spot", "trim")}
RESERVED = {"back": "spade", "face": "ivory", "felt": "jade", "chip": "classic"}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def color(value):
    return isinstance(value, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", value)


def shape(value, size):
    return (isinstance(value, str) and len(value) <= size and
            re.fullmatch(r"[Mm][MmLlHhVvCcSsQqTtAaZz0-9., +\-]+", value))


def read(file, limit):
    require(file.is_file() and not file.is_symlink() and 0 < file.stat().st_size <= limit, f"检查 {file.name} 类型和大小")
    return json.loads(file.read_text(encoding="utf-8-sig"))


def check(folder, slot):
    require(folder.is_dir() and not folder.is_symlink(), "请使用普通商品文件夹")
    require(re.fullmatch("[a-z][a-z0-9-]{0,39}", folder.name) and folder.name != RESERVED[slot], "商品 ID 无效或保留")
    for file in folder.iterdir():
        require(file.name in ("skin.json", "art.png", "art.json") and not file.is_symlink(), f"多余文件 {file.name}")
    data = read(folder / "skin.json", 4096)
    name, price, colors = data["name"], data["price"], data["colors"]
    require(isinstance(name, str) and name.strip() and len(name.encode("utf-16-le")) <= 32, "检查 name")
    require(type(price) is int and (price == 0 or 2 <= price <= 999999), "检查 price")
    require(all(color(colors[k]) for k in FIELDS[slot]), "检查 colors")
    if "mid" in colors:
        require(slot == "back" and color(colors["mid"]), "检查 mid")
    if data.get("stamp", "") != "":
        require(shape(data["stamp"], 320), "检查 stamp")
    if (folder / "art.json").exists():
        layers = read(folder / "art.json", 65536)
        require(isinstance(layers, list) and len(layers) <= 128, "检查图层数量")
        for i, layer in enumerate(layers):
            require(shape(layer["d"], 8192), f"检查路径 {i}")
            width = layer.get("width", 1)
            require(type(width) in (int, float) and 0.1 <= width <= 50, f"检查线宽 {i}")
            paints = [layer[k] for k in ("fill", "stroke") if k in layer]
            require(paints and all(color(v) for v in paints), f"检查颜色 {i}")
    png = folder / "art.png"
    if png.exists():
        require(png.is_file() and 33 <= png.stat().st_size <= 2097152, "PNG 大小无效")
        with png.open("rb") as fp:
            header = fp.read(24)
        require(header[:8] == b"\x89PNG\r\n\x1a\n" and header[12:16] == b"IHDR", "需要标准 PNG")
        require(all(0 < int.from_bytes(header[i:i+4], "big") <= 2048 for i in (16, 20)), "PNG 尺寸无效")


def main(root):
    count = 0
    problems = 0
    for kind in root.iterdir():
        if kind.name.startswith("."):
            continue
        require(kind.name in FIELDS and kind.is_dir() and not kind.is_symlink(), f"无效分类 {kind.name}")
        for folder in kind.iterdir():
            if folder.name.startswith("."):
                continue
            try:
                check(folder, kind.name)
                count += 1
            except (ValueError, TypeError, KeyError, OSError, AttributeError) as exc:
                print(folder, exc, file=sys.stderr)
                problems += 1
    print(f"通过 {count} 款，异常 {problems} 款")
    return int(bool(problems) or not count)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("python check.py <skins>")
    sys.exit(main(Path(sys.argv[1])))
