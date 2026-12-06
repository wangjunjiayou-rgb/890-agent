"""Lightweight Office text/data readers; no model calls, formula execution, or visual renderer."""
from __future__ import annotations

import datetime
from io import BytesIO
from pathlib import Path
import posixpath
import xml.etree.ElementTree as ET
import zipfile

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
C = "{http://schemas.openxmlformats.org/drawingml/2006/chart}"
MC = "{http://schemas.openxmlformats.org/markup-compatibility/2006}"
VISUAL_LIMIT = "读取范围：可编辑文字及可用数据；不代表完整视觉保真，图片、版式及未支持的嵌入对象可能未被读取。"


def _chunks(text, label, chunk_size):
    if not isinstance(chunk_size, int) or chunk_size < 1:
        raise ValueError("分段长度必须是正整数")
    text = str(text).strip()
    result = []
    while text:
        end = min(len(text), chunk_size)
        if end < len(text):
            boundary = text.rfind("\n", chunk_size // 2, end)
            if boundary > 0:
                end = boundary
        part, text = text[:end].strip(), text[end:].lstrip()
        if part:
            result.append({"label": f"{label} · 第 {len(result) + 1} 段", "text": part})
    return result


def _xml(archive, name):
    try:
        info = archive.getinfo(name)
    except KeyError as exc:
        raise ValueError(f"文档缺少被引用的部件：{name}") from exc
    if info.file_size > 32 * 1024 * 1024:
        raise ValueError("单个文档 XML 部件过大，请拆分文档后重试")
    raw = archive.read(name)
    declarations = raw.replace(b"\x00", b"").upper()
    if b"<!DOCTYPE" in declarations or b"<!ENTITY" in declarations:
        raise ValueError("文档包含不支持的 XML 实体声明")
    return ET.fromstring(raw)


def _word_children(node):
    if node.tag == MC + "AlternateContent":
        branch = node.find(MC + "Choice")
        if branch is None:
            branch = node.find(MC + "Fallback")
        return () if branch is None else (branch,)
    return node


def _visible_word_elements(node):
    if node.tag in {W + "del", W + "moveFrom"}:
        return
    yield node
    for child in _word_children(node):
        yield from _visible_word_elements(child)


def _word_inline(node):
    if node.tag == W + "t":
        return node.text or ""
    if node.tag in {W + "del", W + "moveFrom"}:
        return ""
    if node.tag in {W + "tab", W + "br", W + "cr"}:
        return "\t" if node.tag == W + "tab" else "\n"
    if node.tag == W + "txbxContent":
        return "\n[文本框]\n" + "\n".join(_word_blocks(node)) + "\n"
    if node.tag in {W + "footnoteReference", W + "endnoteReference"}:
        label = "脚注" if node.tag == W + "footnoteReference" else "尾注"
        return f"[{label} {node.get(W + 'id', '')}]"
    return "".join(_word_inline(child) for child in _word_children(node))


def _word_blocks(node):
    blocks = []
    for child in _word_children(node):
        if child.tag == W + "p":
            text = _word_inline(child).strip()
            if text:
                blocks.append(text)
        elif child.tag == W + "tbl":
            rows = []
            for row in child.findall(W + "tr"):
                values = [" / ".join(_word_blocks(cell)) for cell in row.findall(W + "tc")]
                if any(values):
                    rows.append(" | ".join(values))
            if rows:
                blocks.append("[表格]\n" + "\n".join(rows))
        elif child.tag not in {W + "del", W + "moveFrom", W + "sectPr"}:
            blocks.extend(_word_blocks(child))
    return blocks


def read_docx_chunks(path, chunk_size=12000):
    """Read current body, referenced header/footer parts, text boxes, and referenced notes."""
    result = []
    with zipfile.ZipFile(path) as archive:
        document = _xml(archive, "word/document.xml")
        body = document.find(W + "body")
        if body is None:
            raise ValueError("Word 文档缺少正文结构")
        parts = [("Word 正文", body)]
        references = [node for node in _visible_word_elements(document) if node.tag in {W + "headerReference", W + "footerReference"}]
        if references:
            relations = {node.get("Id"): node for node in _xml(archive, "word/_rels/document.xml.rels")}
            seen = set()
            for reference in references:
                relation = relations.get(reference.get(R + "id"))
                if relation is None or relation.get("TargetMode") == "External":
                    raise ValueError("Word 页眉/页脚引用缺失或指向外部资源")
                target = relation.get("Target", "").replace("\\", "/")
                name = posixpath.normpath(target.lstrip("/") if target.startswith("/") else posixpath.join("word", target))
                if not name.startswith("word/") or not name.endswith(".xml"):
                    raise ValueError("Word 页眉/页脚引用路径无效")
                if name not in seen:
                    seen.add(name)
                    label = "页眉" if reference.tag == W + "headerReference" else "页脚"
                    parts.append((f"Word {label} {posixpath.basename(name)}", _xml(archive, name)))
        for label, node in parts:
            result.extend(_chunks("\n\n".join(_word_blocks(node)), label, chunk_size))
        for kind, label in (("footnote", "脚注"), ("endnote", "尾注")):
            wanted = list(dict.fromkeys(node.get(W + "id") for _, part in parts
                                       for node in _visible_word_elements(part) if node.tag == W + kind + "Reference"))
            if not wanted:
                continue
            notes = _xml(archive, f"word/{kind}s.xml")
            by_id = {note.get(W + "id"): note for note in notes if note.tag == W + kind}
            for note_id in wanted:
                if note_id not in by_id:
                    raise ValueError(f"Word 缺少被引用的{label} {note_id}")
                result.extend(_chunks("\n\n".join(_word_blocks(by_id[note_id])), f"Word {label} {note_id}", chunk_size))
    if result:
        result.extend({**chunk, "kind": "coverage"} for chunk in _chunks(VISUAL_LIMIT, "Word 读取说明", chunk_size))
    return result


def _cache_points(node):
    if node is None:
        return {}
    result = {}
    for point in node.iter(C + "pt"):
        value = point.find(C + "v")
        result[int(point.get("idx", "0"))] = value.text if value is not None else ""
    return result


def _category_points(node):
    if node is None:
        return {}
    levels = list(node.iter(C + "lvl"))
    if not levels:
        return _cache_points(node)
    levels = [_cache_points(level) for level in levels]
    result = {}
    for index in levels[0]:
        labels = []
        for level in reversed(levels):
            previous = [position for position in level if position <= index]
            if previous:
                labels.append(level[max(previous)] or "")
        result[index] = " / ".join(labels)
    return result


def _chart_text(chart):
    lines = ["[图表：文件中缓存的类别/系列/数值；未重新计算或核验视觉样式]"]
    for index, series in enumerate(chart._chartSpace.iter(C + "ser"), 1):
        title = series.find(C + "tx")
        names = [node.text for node in title.iter(C + "v") if node.text] if title is not None else []
        lines.append(f"系列：{names[0] if names else str(index)}")
        categories = _category_points(series.find(C + "cat"))
        values_node = series.find(C + "val")
        if values_node is None:
            values_node = series.find(C + "yVal")
        values = _cache_points(values_node)
        xs, sizes = _cache_points(series.find(C + "xVal")), _cache_points(series.find(C + "bubbleSize"))
        if not values:
            lines.append("数值未缓存或缓存为空，未读取计算结果；不推测图表数值。")
        for point in sorted(set(categories) | set(values) | set(xs) | set(sizes)):
            value = values.get(point) or "（空）"
            if xs:
                line = f"点 {point + 1}：X={xs.get(point) or '（空）'}，Y={value}"
            else:
                line = f"{categories.get(point) or f'点 {point + 1}'}={value}"
            if sizes:
                line += f"，大小={sizes.get(point) or '（空）'}"
            lines.append(line)
    if len(lines) == 1:
        lines.append("未读取到图表系列缓存，不代表图表没有数据。")
    return "\n".join(lines)


def _slide_shapes(shapes):
    parts = []
    for shape in shapes:
        if getattr(shape, "has_text_frame", False) and shape.text.strip():
            parts.append(shape.text.strip())
        if getattr(shape, "has_table", False):
            rows = [" | ".join(cell.text.strip().replace("\n", " / ") for cell in row.cells) for row in shape.table.rows]
            parts.append("[表格]\n" + "\n".join(rows))
        if getattr(shape, "has_chart", False):
            parts.append(_chart_text(shape.chart))
        if hasattr(shape, "shapes"):
            parts.extend(_slide_shapes(shape.shapes))
    return parts


def read_pptx_chunks(path, chunk_size=12000):
    """Read editable objects recursively and native chart caches; do not render slides."""
    from pptx import Presentation
    presentation = Presentation(path)
    chunks = []
    for index, slide in enumerate(presentation.slides, 1):
        parts = _slide_shapes(slide.shapes)
        if slide.has_notes_slide:
            frame = slide.notes_slide.notes_text_frame
            if frame and frame.text.strip():
                parts.append("[演讲者备注]\n" + frame.text.strip())
        text = "\n\n".join(parts) or "（本页未读取到可编辑文字或图表缓存）"
        chunks.extend(_chunks(text, f"第 {index} 页幻灯片", chunk_size))
    if chunks:
        chunks.extend({**chunk, "kind": "coverage"} for chunk in _chunks(VISUAL_LIMIT, "PPT 读取说明", chunk_size))
    return chunks


def _source_bytes(path):
    if hasattr(path, "read"):
        position = path.tell()
        try:
            path.seek(0)
            return path.read()
        finally:
            path.seek(position)
    return Path(path).read_bytes()


def _cell_text(value):
    if isinstance(value, (datetime.datetime, datetime.date, datetime.time)):
        return value.isoformat()
    return str(value)


def read_xlsx_chunks(path, chunk_size=12000):
    """Keep formulas and separately labelled saved results; never evaluate formula code."""
    from openpyxl import load_workbook
    raw = _source_bytes(path)
    workbook = load_workbook(BytesIO(raw), read_only=True, data_only=False)
    cached = None
    chunks = []
    try:
        cached = load_workbook(BytesIO(raw), read_only=True, data_only=True)
        for sheet in workbook.worksheets:
            lines = []
            saved_rows = cached[sheet.title].iter_rows()
            for row, saved_row in zip(sheet.iter_rows(), saved_rows):
                cells = []
                for cell, saved in zip(row, saved_row):
                    value = cell.value
                    if value is None or value == "":
                        continue
                    if cell.data_type == "f":
                        formula = value if isinstance(value, str) else getattr(value, "text", "（特殊公式）")
                        result = (f"缓存结果={_cell_text(saved.value)}（保存时结果，可能过期）"
                                  if saved.value is not None else "未计算：文件没有可用缓存结果")
                        text = f"{cell.coordinate}={formula} [{result}]"
                    else:
                        text = f"{cell.coordinate}={_cell_text(value)}"
                    if cell.number_format != "General":
                        text += f" [格式：{cell.number_format}]"
                    cells.append(text)
                if cells:
                    lines.append(f"第 {next(cell.row for cell in row if cell.value is not None)} 行：" + " | ".join(cells))
            chunks.extend(_chunks("\n".join(lines) or "（空工作表）", f"工作表 {sheet.title}", chunk_size))
    finally:
        workbook.close()
        if cached is not None:
            cached.close()
    if chunks:
        chunks.extend({**chunk, "kind": "coverage"} for chunk in _chunks(VISUAL_LIMIT + " 本模块不执行公式、不刷新外部链接，不等同于 Excel 计算引擎。", "Excel 读取说明", chunk_size))
    return chunks
