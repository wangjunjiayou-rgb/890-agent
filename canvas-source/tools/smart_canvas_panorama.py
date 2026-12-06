"""Close the horizontal wrap in a generated equirectangular image."""
import hashlib
import os
from pathlib import Path
import tempfile

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageMath, ImageOps, ImageStat


def _cut_mask(left, right):
    """Find a low-contrast top-to-bottom join; cut fine detail along that path."""
    width, height = left.size
    analysis_size = (min(width, 128), min(height, 384))
    a, b = (image.resize(analysis_size, Image.Resampling.BOX) for image in (left, right))
    delta = ImageChops.difference(a, b).convert("L")
    error = list(delta.filter(ImageFilter.GaussianBlur(1)).getdata())
    w, h = analysis_size
    # Keep some room for the feather on either side of the cut.
    margin = max(1, w // 10)
    path = bytearray(w * h)
    costs = [0.0] * w
    for y in range(h):
        row = [float("inf")] * w
        for x in range(margin, w-margin):
            prev = min(range(max(margin, x-1), min(w-margin, x+2)),
                       key=lambda i: costs[i] + abs(x-i))
            row[x] = error[y*w+x] + costs[prev] + abs(x-prev) + 3*abs(2*x/w-1)
            path[y*w+x] = prev
        costs = row
    pivot = costs.index(min(costs))
    pixels = bytearray(w*h)
    for y in reversed(range(h)):
        pixels[y*w:y*w+pivot] = b"\xff"*pivot
        pivot = path[y*w+pivot]
    return Image.frombytes("L", (w,h), bytes(pixels)).resize((width,height), Image.Resampling.BILINEAR)


def repair_seam(image):
    image = ImageOps.exif_transpose(image).convert("RGB")
    w, h = image.size
    if w < 64 or abs(w/h-2) > .03:
        raise ValueError("全景修复需要 2:1 展开图")
    def column_jump(x, other):
        diff = ImageChops.difference(image.crop((x,0,x+1,h)), image.crop((other,0,other+1,h)))
        return sum(ImageStat.Stat(diff).mean)/3
    samples = sorted(column_jump(x,x+1) for x in range(1,w-1,max(1,w//40)))
    if column_jump(0,w-1) <= max(2.5, 1.8*samples[len(samples)//2]):
        return image, False
    # Overlap strips from opposite edges. Three quarters of the original remains byte-identical.
    reach = w//8
    overlap = max(3,reach//3)
    left = image.crop((w-reach,0,w,h)).resize((reach+overlap,h),Image.Resampling.BICUBIC)
    right = image.crop((0,0,reach,h)).resize((reach+overlap,h),Image.Resampling.BICUBIC)
    a = left.crop((reach-overlap,0,reach+overlap,h))
    b = right.crop((0,0,2*overlap,h))
    mask = _cut_mask(a,b)
    fine_mask = mask.filter(ImageFilter.GaussianBlur(max(1,w/800)))
    coarse_mask = mask.filter(ImageFilter.GaussianBlur(max(2,w/110)))
    # Wide exposure blend, tighter detail blend to preserve clouds, branches and the skyline.
    radius = max(1,w/320)
    low_a, low_b = (strip.filter(ImageFilter.GaussianBlur(radius)) for strip in (a,b))
    texture = Image.composite(a,b,fine_mask)
    low_fine = Image.composite(low_a,low_b,fine_mask)
    low_wide = Image.composite(low_a,low_b,coarse_mask)
    # ImageMath operates in signed 32-bit space, avoiding intermediate colour clipping.
    channels = [ImageMath.lambda_eval(lambda p:p["t"]-p["f"]+p["w"],t=t.convert("I"),f=f.convert("I"),w=c.convert("I")).convert("L")
                for t,f,c in zip(texture.split(),low_fine.split(),low_wide.split())]
    joint = Image.merge("RGB",channels)
    patch = Image.new("RGB",(2*reach,h))
    patch.paste(left,(0,0));patch.paste(right,(reach-overlap,0));patch.paste(joint,(reach-overlap,0))
    image.paste(patch.crop((0,0,reach,h)),(w-reach,0))
    image.paste(patch.crop((reach,0,2*reach,h)),(0,0))
    return image, True


def blend_repaint(original, repaint):
    # A local repaint can invent a second sun or lamp outside the source's brightness range.
    # Use the source highlights at the same elevation, while protecting genuine nearby lights.
    size = original.width
    sample = original.resize((128, 256), Image.Resampling.BOX)
    row_colors = []
    for y in range(sample.height):
        row = sorted(sample.crop((0, y, sample.width, y + 1)).get_flattened_data(),
                     key=lambda rgb: 299*rgb[0] + 587*rgb[1] + 114*rgb[2])
        row_colors.append(tuple(round(sum(c)/5) for c in zip(*row[121:126])))
    highlights = Image.new("RGB", (1, sample.height))
    highlights.putdata(row_colors)
    highlights = highlights.filter(ImageFilter.GaussianBlur(1.5)).resize(original.size, Image.Resampling.BILINEAR)
    local = sample.convert("L").filter(ImageFilter.MaxFilter(5)).resize(original.size, Image.Resampling.BILINEAR)
    excess = ImageChops.subtract(repaint.convert("L"), ImageChops.lighter(local, highlights.convert("L")))
    repaint = Image.composite(highlights, repaint, excess.point(lambda v: 255*v/(v+5)))

    # Keep a soft transition entirely within the middle half of the square. This preserves
    # exactly three quarters of the full panorama, even if the model changed unmasked pixels.
    feather = Image.new("L", (size, 1))
    def weight(x):
        t = min(1, max(0, (min(x, size-1-x)/size - .25)/.10))
        return round(255 * t*t*(3-2*t))
    feather.putdata([weight(x) for x in range(size)])
    return Image.composite(repaint, original, feather.resize(original.size))


def digest_file(path):
    digest = hashlib.sha256()
    with open(path,"rb") as stream:
        for block in iter(lambda:stream.read(1024*1024),b""):
            digest.update(block)
    return digest.hexdigest()


def save_png(image, target):
    # A concurrent reader can only see complete PNGs.
    with tempfile.NamedTemporaryFile(dir=target.parent,suffix=".png",delete=False) as temp:
        tmp = temp.name
    try:
        image.save(tmp,"PNG")
        os.replace(tmp,target)
    finally:
        Path(tmp).unlink(missing_ok=True)


def process(source, operation, patch, resolve, destination, output_url):
    original = resolve(source)
    if not original or not Path(original).is_file():
        raise ValueError("找不到全景原图")
    key = digest_file(original)
    def name(tag):
        return "panorama_" + tag + "_v1_" + key + ".png"
    def publish(image, filename):
        target=Path(destination(filename))
        if not target.is_file():
            save_png(image,target)
        return output_url(filename)
    with Image.open(original) as file:
        w,h=file.size
        if file.getexif().get(274) in (5, 6, 7, 8):
            w,h=h,w
        if w < 64 or abs(w/h-2)>.03 or w*h>34000000:
            raise ValueError("需要 2:1 全景图，最多支持 8192 × 4096")
        if operation=="match":
            filename=name("wrap")
            if Path(destination(filename)).is_file():
                return {"url":output_url(filename)}
            result,changed=repair_seam(file)
            return {"url":publish(result,filename) if changed else source}
        image=ImageOps.exif_transpose(file).convert("RGB")
    # Centering the wrap in a square patch gives the inpainting model context on both sides.
    half=h//2
    rolled=ImageChops.offset(image,w//2,0)
    x=w//2-half
    box=(x,0,x+h,h)
    crop=rolled.crop(box)
    mask=Image.new("L",crop.size,255)
    ImageDraw.Draw(mask).rectangle((h*.33,0,h*.67,h),fill=0)
    if operation=="prepare":
        rgba=Image.new("RGBA",crop.size,"white");rgba.putalpha(mask)
        return {"source":publish(crop,name("context")),"mask":publish(rgba,name("mask"))}
    if operation!="finish":
        raise ValueError("未知全景操作")
    edit=resolve(patch)
    if not edit or not Path(edit).is_file():
        raise ValueError("找不到局部重绘结果")
    with Image.open(edit) as model_image:
        if model_image.width*model_image.height>34000000:
            raise ValueError("重绘结果超过像素限制")
        result=model_image.convert("RGB").resize(crop.size,Image.Resampling.LANCZOS)
    rolled.paste(blend_repaint(crop, result), box)
    key=hashlib.sha256((key+digest_file(edit)).encode("ascii")).hexdigest()
    return {"url":publish(ImageChops.offset(rolled,-(w//2),0),name("inpaint2"))}
