"""Local, static previews of ordinary PPTX files. The original is never edited."""
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import os
import shutil
import subprocess
import threading
from zipfile import BadZipFile, ZipFile

from lxml import etree


LIMIT = 50 * 1024 * 1024
_slot = threading.BoundedSemaphore(1)


def blank_document(name):
    if name.lower().endswith('.md'):
        return b''
    if name.lower().endswith('.pptx'):
        from pptx import Presentation
        deck = Presentation()
        deck.slides.add_slide(deck.slide_layouts[6])
        output = BytesIO()
        deck.save(output)
        return output.getvalue()
    raise ValueError('请选择 Markdown 或 PPTX 文件。')


def preview(source):
    with source:
        data = source.read(LIMIT + 1)
    if len(data) > LIMIT:
        raise ValueError('演示文稿超过 50 MiB，请用系统应用打开。')
    try:
        with ZipFile(BytesIO(data)) as package:
            entries = package.infolist()
            if (len(entries) > 16000 or sum(entry.file_size for entry in entries) > LIMIT * 6
                    or 'ppt/presentation.xml' not in package.namelist()):
                raise ValueError('演示文稿超出预览范围或格式不正确。')
            for entry in entries:
                name = entry.filename.lower()
                if ('vbaproject' in name or '/activex/' in name
                        or '/embeddings/' in name and not name.endswith('.xlsx')):
                    raise ValueError('此演示文稿包含嵌入对象，请用系统应用打开。')
                if name.endswith('.rels'):
                    links = etree.fromstring(package.read(entry), parser=etree.XMLParser(resolve_entities=False, no_network=True))
                    if any(rel.get('TargetMode', '').lower() == 'external' and not rel.get('Type', '').endswith('/hyperlink') for rel in links):
                        raise ValueError('此演示文稿引用了外部资源，请用系统应用打开。')
    except (BadZipFile, etree.XMLSyntaxError) as error:
        raise ValueError('文件损坏或已加密，请用系统应用打开。') from error
    if not _slot.acquire(blocking=False):
        raise ValueError('正在转换其他演示文稿，请稍后刷新预览。')
    try:
        with TemporaryDirectory(prefix='890-slides-') as directory:
            work = Path(directory)
            (work / 'slides.pptx').write_bytes(data)
            office = shutil.which('soffice') or next((str(Path(base)/'LibreOffice/program/soffice.exe')
                for base in [os.environ.get('ProgramFiles'), os.environ.get('ProgramFiles(x86)')]
                if base and (Path(base)/'LibreOffice/program/soffice.exe').is_file()), None)
            if office:
                command = [office, '-env:UserInstallation=' + (work/'profile').as_uri(), '--headless',
                           '--convert-to', 'pdf', '--outdir', str(work), str(work/'slides.pptx')]
            elif os.name == 'nt':
                command = [shutil.which('pwsh') or 'powershell.exe', '-NoProfile', '-NonInteractive', '-File', str(Path(__file__).with_name('presentation_export.ps1'))]
            else:
                raise ValueError('本机未检测到演示文稿转换组件，可安装 LibreOffice 或下载原稿。')
            try:
                subprocess.run(command, cwd=work, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               timeout=75, check=True, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            except (subprocess.SubprocessError, OSError) as error:
                raise ValueError('未能转换演示文稿。请确认本机已安装 PowerPoint 或 LibreOffice，也可用系统应用打开原稿。') from error
            pdf = work/'slides.pdf'
            if not pdf.is_file() or not 0 < pdf.stat().st_size <= LIMIT:
                raise ValueError('未生成可预览的 PDF，请下载原稿。')
            return pdf.read_bytes()
    finally:
        _slot.release()
