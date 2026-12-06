"""Create an explicitly marked PNG download without modifying the canvas asset."""
import os
from io import BytesIO
from pathlib import Path
from urllib.parse import quote

from fastapi import HTTPException
from fastapi.responses import Response
from PIL import Image, ImageDraw, ImageFont, ImageOps, PngImagePlugin


def write_marked_png(path, destination):
    with Image.open(path) as source:
        if getattr(source, "is_animated", False):
            raise HTTPException(422, "动态图片请下载原文件")
        if source.width * source.height > Image.MAX_IMAGE_PIXELS:
            raise HTTPException(422, "图片尺寸超过水印导出上限")
        image = ImageOps.exif_transpose(source).convert("RGBA")
        scale = min(image.size) / 720
        size = max(1, round(24 * scale))
        label = "AI 生成"
        for font_name in ("msyh.ttc", "simhei.ttf"):
            font_path = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts" / font_name
            if font_path.is_file():
                font = ImageFont.truetype(str(font_path), size)
                break
        else:
            font = ImageFont.truetype(str(Path(__file__).resolve().parents[1] / "static/vendor/fonts/inter-2.ttf"), size)
            label = "AI"
        width, height = max(1, round(96 * scale)), max(1, round(36 * scale))
        badge = Image.new("RGBA", (width, height))
        draw = ImageDraw.Draw(badge)
        draw.rounded_rectangle((0, 0, width - 1, height - 1), radius=round(8 * scale),
                               fill=(0, 0, 0, 20), outline=(255, 255, 255, 140), width=max(1, round(scale)))
        left, top, right, bottom = draw.textbbox((0, 0), label, font=font)
        draw.text(((width - right - left) / 2, (height - bottom - top) / 2), label,
                  font=font, fill=(255, 255, 255, 170))
        image.alpha_composite(badge, (round(19 * scale), round(23 * scale)))
        info = PngImagePlugin.PngInfo()
        for key, value in getattr(source, "text", {}).items():
            info.add_itxt(key, value)
        image.save(destination, format="PNG", pnginfo=info,
                   **{k:image.info[k] for k in ("icc_profile","exif","dpi") if image.info.get(k)})


def marked_image_download(path, filename):
    buf = BytesIO()
    write_marked_png(path, buf)
    name = str(Path(filename).with_suffix(".png"))
    return Response(buf.getvalue(), media_type="image/png",
                    headers={"Content-Disposition": "attachment; filename*=UTF-8''" + quote(name, safe="")})
