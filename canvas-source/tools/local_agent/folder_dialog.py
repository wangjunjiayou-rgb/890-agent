"""Windows Common Item Dialog folder picker, isolated from the server's COM state."""
from __future__ import annotations

import ctypes
from functools import lru_cache
import json
import mimetypes
from pathlib import Path
import re
import sys
import uuid


class GUID(ctypes.Structure):
    _fields_ = [("data1", ctypes.c_uint32), ("data2", ctypes.c_uint16),
                ("data3", ctypes.c_uint16), ("data4", ctypes.c_ubyte * 8)]

    @classmethod
    def parse(cls, value):
        return cls.from_buffer_copy(uuid.UUID(value).bytes_le)


class _FilterSpec(ctypes.Structure):
    _fields_ = [("name", ctypes.c_wchar_p), ("pattern", ctypes.c_wchar_p)]


CLSID_FILE_OPEN = GUID.parse("dc1c5a9c-e88a-4dde-a5a1-60f82a20aef7")
IID_FILE_OPEN = GUID.parse("d57c7288-d4ad-4768-be02-9d969532d960")
IID_SHELL_ITEM = GUID.parse("43826d1e-e718-42ee-bc55-a1e261c37bfe")
IID_CUSTOMIZE = GUID.parse("e6fdd21a-163f-4975-9c8c-a69f1ba37034")
IID_DIALOG_EVENTS = GUID.parse("973510db-7d7f-452b-8975-74a85828d354")
IID_CONTROL_EVENTS = GUID.parse("36116642-d713-4b97-9b83-7484a9d00433")
IID_UNKNOWN = GUID.parse("00000000-0000-0000-c000-000000000046")
CANCELLED = 0x800704C7
FOLDER_OPTIONS = 0x20 | 0x40 | 0x800 | 0x8  # PICKFOLDERS, FORCEFILESYSTEM, PATHMUSTEXIST, NOCHANGEDIR
ATTACHMENT_OPTIONS = 0x200 | 0x40 | 0x800 | 0x1000 | 0x8  # MULTISELECT, FORCEFILESYSTEM, PATH/FILEMUSTEXIST, NOCHANGEDIR
CURRENT_FOLDER_BUTTON = 8901
CANVAS_DOCUMENTS = {".doc", ".docx", ".txt", ".md", ".markdown", ".rtf", ".pdf"}
CANVAS_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024
CANVAS_PICK_MAX = 15


@lru_cache(maxsize=1)
def canvas_media_extensions():
    mimetypes.init()
    extensions = {ext.lower() for ext, mime in {**mimetypes.types_map, **mimetypes.common_types}.items()
                  if mime.startswith(("image/", "video/", "audio/")) and re.fullmatch(r"\.[a-zA-Z0-9+-]+", ext)}
    return extensions | {".webp", ".avif", ".heic", ".heif", ".webm", ".mkv", ".m4a", ".flac", ".opus"}


def filter_canvas_attachments(attachments, *, selection=False):
    accepted, warnings, count = [], [], 0
    for item in attachments:
        path = Path(item["path"])
        suffix = path.suffix.lower()
        if item["kind"] != "file" or suffix not in CANVAS_DOCUMENTS and suffix not in canvas_media_extensions():
            warnings.append(f"{path.name}：请选择图片、视频、音频或支持的文档")
            continue
        count += 1
        if selection and count > CANVAS_PICK_MAX:
            if count == CANVAS_PICK_MAX + 1:
                warnings.append(f"一次最多选择 {CANVAS_PICK_MAX} 个附件")
            continue
        if suffix in CANVAS_DOCUMENTS and path.stat().st_size > CANVAS_DOCUMENT_MAX_BYTES:
            warnings.append(f"{path.name}：文档大小不能超过 10 MiB")
            continue
        accepted.append(item)
    return accepted, warnings


def _check(result):
    if result & 0x80000000:
        raise OSError(f"Windows 文件夹选择器错误 0x{result & 0xffffffff:08X}")


def _call(interface, slot, types=(), *args):
    address = ctypes.cast(interface, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents[slot]
    method = ctypes.WINFUNCTYPE(ctypes.c_int32, ctypes.c_void_p, *types)(address)
    return method(interface, *args)


def _libraries():
    # HRESULT is checked explicitly, including the expected cancel result.
    ole = ctypes.WinDLL("ole32")
    shell = ctypes.WinDLL("shell32")
    ole.CoInitializeEx.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
    ole.CoInitializeEx.restype = ctypes.c_int32
    ole.CoCreateInstance.argtypes = [ctypes.POINTER(GUID), ctypes.c_void_p, ctypes.c_uint32,
                                   ctypes.POINTER(GUID), ctypes.POINTER(ctypes.c_void_p)]
    ole.CoCreateInstance.restype = ctypes.c_int32
    ole.CoTaskMemFree.argtypes = [ctypes.c_void_p]
    ole.CoTaskMemFree.restype = None
    ole.CoUninitialize.argtypes = []
    ole.CoUninitialize.restype = None
    shell.SHCreateItemFromParsingName.argtypes = [ctypes.c_wchar_p, ctypes.c_void_p,
                                                ctypes.POINTER(GUID), ctypes.POINTER(ctypes.c_void_p)]
    shell.SHCreateItemFromParsingName.restype = ctypes.c_int32
    return ole, shell


def choose_folder(initial):
    ole, shell = _libraries()
    _check(ole.CoInitializeEx(None, 2))  # COINIT_APARTMENTTHREADED
    dialog, folder, result, display_name = (ctypes.c_void_p() for _ in range(4))
    try:
        _check(ole.CoCreateInstance(ctypes.byref(CLSID_FILE_OPEN), None, 1,
                                   ctypes.byref(IID_FILE_OPEN), ctypes.byref(dialog)))
        options = ctypes.c_uint32()
        _check(_call(dialog, 10, (ctypes.POINTER(ctypes.c_uint32),), ctypes.byref(options)))
        _check(_call(dialog, 9, (ctypes.c_uint32,), options.value | FOLDER_OPTIONS))
        _check(_call(dialog, 17, (ctypes.c_wchar_p,), "选择文件夹"))
        if initial and Path(initial).is_dir():
            _check(shell.SHCreateItemFromParsingName(str(Path(initial).resolve()), None,
                                                     ctypes.byref(IID_SHELL_ITEM), ctypes.byref(folder)))
            _check(_call(dialog, 12, (ctypes.c_void_p,), folder))  # SetFolder
        shown = _call(dialog, 3, (ctypes.c_void_p,), None)  # IModalWindow.Show
        if shown & 0xffffffff == CANCELLED:
            return ""
        _check(shown)
        _check(_call(dialog, 20, (ctypes.POINTER(ctypes.c_void_p),), ctypes.byref(result)))
        _check(_call(result, 5, (ctypes.c_uint32, ctypes.POINTER(ctypes.c_void_p)),
                     0x80058000, ctypes.byref(display_name)))  # SIGDN_FILESYSPATH
        return ctypes.wstring_at(display_name)
    finally:
        if display_name:
            ole.CoTaskMemFree(display_name)
        for interface in (result, folder, dialog):
            if interface:
                _call(interface, 2)  # IUnknown.Release
        ole.CoUninitialize()


def _item_path(item, ole):
    name = ctypes.c_void_p()
    try:
        _check(_call(item, 5, (ctypes.c_uint32, ctypes.POINTER(ctypes.c_void_p)), 0x80058000, ctypes.byref(name)))
        return ctypes.wstring_at(name)
    finally:
        if name:
            ole.CoTaskMemFree(name)


class _Interface(ctypes.Structure):
    _fields_ = [("vtable", ctypes.POINTER(ctypes.c_void_p))]


class _AttachmentEvents:
    """Own both COM event interfaces until the dialog has unadvised them."""
    def __init__(self, dialog, ole):
        self.dialog, self.ole, self.selected, self.error = dialog, ole, None, None
        self.references = 1
        pointer, dword = ctypes.c_void_p, ctypes.c_uint32
        self.callbacks, self.tables = [], []
        common = [(self.query_interface, (ctypes.POINTER(GUID), ctypes.POINTER(pointer)), ctypes.c_int32),
                  (self.add_ref, (), dword), (self.release, (), dword)]
        self.events = self.interface(common + [(self.file_ok, (pointer,), ctypes.c_int32),
            (lambda *_: 0, (pointer, pointer), ctypes.c_int32), (lambda *_: 0, (pointer,), ctypes.c_int32),
            (lambda *_: 0, (pointer,), ctypes.c_int32), (self.default_response, (pointer, pointer, ctypes.POINTER(dword)), ctypes.c_int32),
            (lambda *_: 0, (pointer,), ctypes.c_int32), (self.default_response, (pointer, pointer, ctypes.POINTER(dword)), ctypes.c_int32)])
        self.controls = self.interface(common + [(lambda *_: 0, (pointer, dword, dword), ctypes.c_int32),
            (self.button_clicked, (pointer, dword), ctypes.c_int32),
            (lambda *_: 0, (pointer, dword, ctypes.c_int32), ctypes.c_int32),
            (lambda *_: 0, (pointer, dword), ctypes.c_int32)])

    def interface(self, methods):
        factory = getattr(ctypes, "WINFUNCTYPE", ctypes.CFUNCTYPE)
        callbacks = [factory(result, ctypes.c_void_p, *types)(method) for method, types, result in methods]
        table = (ctypes.c_void_p * len(callbacks))(*(ctypes.cast(callback, ctypes.c_void_p).value for callback in callbacks))
        self.callbacks.extend(callbacks)
        self.tables.append(table)
        return _Interface(table)

    def query_interface(self, _, iid, result):
        requested = bytes(iid.contents)
        interface = self.events if requested in {bytes(IID_UNKNOWN), bytes(IID_DIALOG_EVENTS)} else self.controls if requested == bytes(IID_CONTROL_EVENTS) else None
        result[0] = ctypes.addressof(interface) if interface is not None else None
        if interface is None:
            return -2147467262  # E_NOINTERFACE
        self.add_ref(None)
        return 0

    def add_ref(self, _):
        self.references += 1
        return self.references

    def release(self, _):
        self.references -= 1
        return self.references

    @staticmethod
    def default_response(_, dialog, item, response):
        response[0] = 0
        return 0

    def file_ok(self, _, dialog):
        self.error = None
        return 0

    def button_clicked(self, _, customize, button):
        if button != CURRENT_FOLDER_BUTTON:
            return 0
        self.error = None
        folder = ctypes.c_void_p()
        try:
            _check(_call(self.dialog, 13, (ctypes.POINTER(ctypes.c_void_p),), ctypes.byref(folder)))
            selected = _item_path(folder, self.ole)
            _check(_call(self.dialog, 23, (ctypes.c_int32,), 0))  # Close(S_OK)
            self.selected = [selected]
            return 0
        except Exception as error:
            self.error = error
            return -2147467259
        finally:
            if folder:
                _call(folder, 2)


def choose_attachments(initial, *, canvas=False):
    ole, shell = _libraries()
    _check(ole.CoInitializeEx(None, 2))
    dialog, folder, customize, results = (ctypes.c_void_p() for _ in range(4))
    cookie, advised, events = ctypes.c_uint32(), False, None
    try:
        _check(ole.CoCreateInstance(ctypes.byref(CLSID_FILE_OPEN), None, 1, ctypes.byref(IID_FILE_OPEN), ctypes.byref(dialog)))
        options = ctypes.c_uint32()
        _check(_call(dialog, 10, (ctypes.POINTER(ctypes.c_uint32),), ctypes.byref(options)))
        _check(_call(dialog, 9, (ctypes.c_uint32,), (options.value & ~0x20) | ATTACHMENT_OPTIONS))
        if canvas:
            pattern = ";".join("*" + ext for ext in sorted(CANVAS_DOCUMENTS | canvas_media_extensions()))
            filters = (_FilterSpec * 1)(_FilterSpec("图片、视频、音频和文档", pattern))
        else:
            filters = (_FilterSpec * 1)(_FilterSpec("所有文件", "*.*"))
        _check(_call(dialog, 4, (ctypes.c_uint32, ctypes.POINTER(_FilterSpec)), 1, filters))
        _check(_call(dialog, 5, (ctypes.c_uint32,), 1))
        _check(_call(dialog, 17, (ctypes.c_wchar_p,), "打开" if canvas else "选择文件和文件夹"))
        _check(_call(dialog, 18, (ctypes.c_wchar_p,), "添加文件"))
        if initial and Path(initial).is_dir():
            _check(shell.SHCreateItemFromParsingName(str(Path(initial).resolve()), None, ctypes.byref(IID_SHELL_ITEM), ctypes.byref(folder)))
            _check(_call(dialog, 12, (ctypes.c_void_p,), folder))
        if not canvas:
            _check(_call(dialog, 0, (ctypes.POINTER(GUID), ctypes.POINTER(ctypes.c_void_p)), ctypes.byref(IID_CUSTOMIZE), ctypes.byref(customize)))
            _check(_call(customize, 5, (ctypes.c_uint32, ctypes.c_wchar_p), CURRENT_FOLDER_BUTTON, "选择当前文件夹"))
            events = _AttachmentEvents(dialog, ole)
            _check(_call(dialog, 7, (ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32)), ctypes.byref(events.events), ctypes.byref(cookie)))
            advised = True
        shown = _call(dialog, 3, (ctypes.c_void_p,), None)
        if shown & 0xffffffff == CANCELLED:
            return []
        _check(shown)
        if events and events.error:
            raise events.error
        if events and events.selected is not None:
            return events.selected
        _check(_call(dialog, 27, (ctypes.POINTER(ctypes.c_void_p),), ctypes.byref(results)))  # GetResults
        count = ctypes.c_uint32()
        _check(_call(results, 7, (ctypes.POINTER(ctypes.c_uint32),), ctypes.byref(count)))
        if not 0 < count.value <= 100:
            raise ValueError("一次最多添加 100 个文件或文件夹")
        paths = []
        for index in range(count.value):
            item = ctypes.c_void_p()
            try:
                _check(_call(results, 8, (ctypes.c_uint32, ctypes.POINTER(ctypes.c_void_p)), index, ctypes.byref(item)))
                paths.append(_item_path(item, ole))
            finally:
                if item:
                    _call(item, 2)
        return paths
    finally:
        if advised:
            _call(dialog, 8, (ctypes.c_uint32,), cookie.value)
        for interface in (results, customize, folder, dialog):
            if interface:
                _call(interface, 2)
        if events:
            events.release(None)
        ole.CoUninitialize()


if __name__ == "__main__":
    try:
        ctypes.windll.user32.SetProcessDPIAware()
        request = json.loads(sys.stdin.buffer.read().decode("utf-8"))
        mode = request.get("mode")
        selected = (choose_attachments(request["initial"], canvas=mode == "canvas_attachments")
                    if mode in {"attachments", "canvas_attachments"} else choose_folder(request["initial"]))
        sys.stdout.buffer.write(json.dumps(selected, ensure_ascii=False).encode("utf-8"))
    except Exception:
        sys.exit(1)
