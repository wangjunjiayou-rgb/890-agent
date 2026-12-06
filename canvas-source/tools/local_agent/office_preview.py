"""Read-only Word text and spreadsheet cells for workspace and artifact tabs."""
from io import BytesIO
from pathlib import Path
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile, ZipFile

from tools.chat_documents import read_docx_chunks


FILE_LIMIT = 24 * 1024 * 1024
ROW_LIMIT, COLUMN_LIMIT = 120, 30


def preview(source, name, sheet=0):
    with source:
        suffix = Path(name).suffix.lower()
        if suffix not in ('.docx', '.xlsx'):
            raise ValueError('请选择 DOCX 或 XLSX 文件。')
        data = source.read(FILE_LIMIT + 1)
    if len(data) > FILE_LIMIT:
        raise ValueError('文件超过 24 MiB，请下载原稿查看。')
    try:
        with ZipFile(BytesIO(data)) as package:
            parts = package.infolist()
            if len(parts) > 16000 or sum(part.file_size for part in parts) > 4 * FILE_LIMIT:
                raise ValueError('文件解压后超出预览范围，请下载原稿查看。')
        if suffix == '.xlsx':
            return _sheet(BytesIO(data), sheet)
        chunks = [chunk for chunk in read_docx_chunks(BytesIO(data), 6000) if chunk.get('kind') != 'coverage']
        return {'kind': 'word', 'sections': chunks[:20], 'truncated': len(chunks) > 20}
    except (BadZipFile, ParseError, KeyError, IndexError, OSError) as error:
        raise ValueError('文件损坏或已加密，请下载原稿查看。') from error


def _sheet(stream, index):
    from openpyxl import load_workbook
    from openpyxl.utils import get_column_letter

    book = load_workbook(stream, read_only=True, data_only=False, keep_links=False)
    try:
        sheets = book.worksheets
        if not 0 <= index < len(sheets):
            raise ValueError('找不到该工作表。')
        selected = sheets[index]
        rows, width = [], 0
        clipped = False
        for values in selected.iter_rows(max_row=ROW_LIMIT, max_col=COLUMN_LIMIT, values_only=True):
            cells = []
            for value in values:
                # Special Excel formulas can be objects with a text attribute.
                value = getattr(value, 'text', value)
                value = '' if value is None else str(value)
                clipped |= len(value) > 512
                cells.append(value if len(value) <= 512 else value[:511] + '…')
            while cells and not cells[-1]:
                cells.pop()
            width = max(width, len(cells))
            rows.append(cells)
        while rows and not rows[-1]:
            rows.pop()
        return {'kind': 'sheet', 'names': [ws.title for ws in sheets], 'index': index,
                'columns': [get_column_letter(i + 1) for i in range(width)], 'rows': rows,
                'window': f'A1:{get_column_letter(COLUMN_LIMIT)}{ROW_LIMIT}', 'clipped_cells': clipped}
    finally:
        book.close()
