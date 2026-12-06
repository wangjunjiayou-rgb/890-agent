"""Pure, local Markdown/DOCX exports; links and HTML always remain plain text."""
from io import BytesIO
import re

from docx import Document
from docx.oxml.ns import qn
from docx.shared import Inches, Pt


MAX_CONTENT_CHARS = 600000
MAX_DOCX_LINES = 20000
MAX_TABLE_COLUMNS = 64
MAX_TABLE_CELLS = 10000
DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


def _table_cells(line):
    cells = re.split(r"(?<!\\)\|", line.strip())
    if cells and not cells[0]:
        cells.pop(0)
    if cells and not cells[-1]:
        cells.pop()
    return [cell.strip().replace(r"\|", "|") for cell in cells]


def _is_table_start(lines, index):
    if index + 1 >= len(lines) or "|" not in lines[index] or "|" not in lines[index + 1]:
        return False
    header, divider = _table_cells(lines[index]), _table_cells(lines[index + 1])
    return bool(header) and len(header) == len(divider) and all(re.fullmatch(r":?-{3,}:?", cell) for cell in divider)


def _add_table(document, rows):
    columns = max(map(len, rows))
    if columns > MAX_TABLE_COLUMNS or columns * len(rows) > MAX_TABLE_CELLS:
        raise ValueError("表格过大，请拆分后导出。")
    table = document.add_table(rows=len(rows), cols=columns)
    table.style = "Table Grid"
    for row, values in zip(table.rows, rows):
        for cell, value in zip(row.cells, values):
            cell.text = value
    for cell in table.rows[0].cells:
        for paragraph in cell.paragraphs:
            for run in paragraph.runs:
                run.bold = True


def export_reply(content: str, format: str) -> tuple[bytes, str, str]:
    """Export basic Markdown structure, without rendering HTML or fetching URLs.

    Inline markup and unsupported Markdown remain literal rather than losing
    content. DOCX is a lightweight editable report, not a high-fidelity PDF.
    """
    if format not in {"md", "docx"}:
        raise ValueError("仅支持 Markdown 和 DOCX 导出。")
    if not isinstance(content, str) or not content.strip():
        raise ValueError("没有可导出的正文。")
    if len(content) > MAX_CONTENT_CHARS:
        raise ValueError("正文超过 600000 字符，请拆分后导出。")
    if format == "md":
        return content.encode("utf-8"), "text/markdown; charset=utf-8", "workbench-report.md"

    lines = content.splitlines()
    if len(lines) > MAX_DOCX_LINES:
        raise ValueError("正文行数过多，请拆分后导出。")
    document = Document()
    normal = document.styles["Normal"]
    normal.font.name = "Arial"
    normal.font.size = Pt(11)
    normal.element.get_or_add_rPr().rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")
    document.core_properties.title = "工作台报告"
    document.core_properties.author = "890智能体工作台"
    fence = ""
    index = 0
    while index < len(lines):
        line = lines[index]
        if fence:
            closing = r" {0,3}" + re.escape(fence[0]) + "{" + str(len(fence)) + r",}[ \t]*"
            if re.fullmatch(closing, line):
                fence = ""
            else:
                paragraph = document.add_paragraph()
                paragraph.paragraph_format.space_after = Pt(0)
                run = paragraph.add_run(line)
                run.font.name = "Consolas"
                run.font.size = Pt(10)
            index += 1
            continue
        opening = re.match(r"^ {0,3}(`{3,}|~{3,})(.*)$", line)
        if opening and not (opening[1][0] == "`" and "`" in opening[2]):
            fence = opening[1]
            index += 1
            continue
        if _is_table_start(lines, index):
            rows = [_table_cells(line)]
            index += 2
            while index < len(lines) and "|" in lines[index] and lines[index].strip():
                if re.match(r"^ {0,3}(`{3,}|~{3,})", lines[index]):
                    break
                rows.append(_table_cells(lines[index]))
                index += 1
            _add_table(document, rows)
            continue
        heading = re.match(r"^ {0,3}(#{1,6})[ \t]+(.+)$", line)
        item = re.match(r"^([ \t]*)([-+*]|\d+[.)])[ \t]+(.*)$", line)
        if heading:
            document.add_heading(heading[2], level=len(heading[1]))
        elif item:
            numbered = item[2][0].isdigit()
            paragraph = document.add_paragraph(
                f"{item[2]} {item[3]}" if numbered else item[3],
                style="List Paragraph" if numbered else "List Bullet",
            )
            if item[1]:
                paragraph.paragraph_format.left_indent = Inches(0.25 + min(len(item[1].expandtabs(4)), 32) / 8)
        else:
            document.add_paragraph(line)
        index += 1
    output = BytesIO()
    document.save(output)
    return output.getvalue(), DOCX_MIME, "workbench-report.docx"
