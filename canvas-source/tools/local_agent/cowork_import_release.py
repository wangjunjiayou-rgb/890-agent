"""Private Cowork candidate. Never falls back to the ordinary import release."""
from pathlib import PureWindowsPath
import os
import re
import threading
import time

PARENT_SHA256 = '1e8f71598cef16cb2b2ebc8972a1d3758f5963059f9659ebb826ec02943bed5a'
RELEASE = {'version': '0.157.1', 'path': 'tools/local_agent/vendor/configuration-launcher/0.157.1-cowork-import-864462aa/windows-x64/workbench-app-server.exe', 'sha256': '864462aab95b474a730f8da8fb6c874fb5c96d71d24fe187a03ba72b2d13fdd9', 'size': 210452480}
PROVIDERS = ('claude-cowork',)
_AVAILABLE_KEY = None
_AVAILABLE_LOCK = threading.Lock()


def for_identity(identity):
    from .configuration_launcher import LauncherError, RELEASE as base_release, CATALOG_RELEASE
    from .session_import_release import PARENT_SHA256 as ordinary_sha256
    from .session_import_release import for_identity as parent_identity
    parent = parent_identity(identity)
    release = RELEASE
    if (parent['sha256'] != PARENT_SHA256 or type(release) is not dict
            or set(release) != {'version', 'path', 'sha256', 'size'}
            or release['version'] != parent['version']
            or not isinstance(release['sha256'], str) or not re.fullmatch('[0-9a-f]{64}', release['sha256'])
            or release['sha256'] in (parent['sha256'], ordinary_sha256,
                                     base_release['sha256'], CATALOG_RELEASE['sha256'])
            or type(release['size']) is not int or release['size'] <= 0
            or not isinstance(release['path'], str) or not release['path'] or '\0' in release['path']):
        raise LauncherError('cowork-import-release')
    path = PureWindowsPath(release['path'])
    if path.drive or path.root or '..' in path.parts or ':' in release['path']:
        raise LauncherError('cowork-import-release')
    return dict(release)


def _change_time(stream):
    """Windows stat ctime is creation time; use the actual NTFS change timestamp."""
    import ctypes
    from ctypes import wintypes
    import msvcrt

    class FileBasicInfo(ctypes.Structure):
        _fields_ = [(name, ctypes.c_longlong) for name in
                    ('CreationTime', 'LastAccessTime', 'LastWriteTime', 'ChangeTime')]
        _fields_ += [('FileAttributes', wintypes.DWORD)]

    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    query = kernel.GetFileInformationByHandleEx
    query.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    query.restype = wintypes.BOOL
    details = FileBasicInfo()
    if not query(msvcrt.get_osfhandle(stream.fileno()), 0, ctypes.byref(details), ctypes.sizeof(details)):
        raise OSError(ctypes.get_last_error(), 'Cannot inspect Cowork executable identity')
    return details.ChangeTime


def available(root):
    """Check fixed bytes once per file identity; launch still independently pins/hashes."""
    global _AVAILABLE_KEY
    if os.name != 'nt' or RELEASE is None:
        return False
    from . import configuration_launcher as launcher
    from .artifact_access import file_identity, open_registered_file, validate_local_artifact
    from pathlib import Path
    with _AVAILABLE_LOCK:
        try:
            release = for_identity(launcher.identity('scalar_catalog_v5', compatible_successor=True))
            path = validate_local_artifact(Path(root) / release['path'])
            with open_registered_file(path, file_identity(path.stat())) as stream:
                details = os.fstat(stream.fileno())
                key = (tuple(release[name] for name in ('version', 'path', 'sha256', 'size')),
                       os.path.normcase(str(path)), details.st_dev, details.st_ino, details.st_size,
                       details.st_mtime_ns, details.st_ctime_ns, _change_time(stream))
                if key == _AVAILABLE_KEY:
                    return True
                _AVAILABLE_KEY = None
                # Hold this identity stable while the existing verifier pins parents and hashes.
                with launcher._executable(root, time.monotonic() + 30, threading.Event(), release):
                    _AVAILABLE_KEY = key
                    return True
        except (OSError, ValueError, TypeError, KeyError, launcher.LauncherError):
            _AVAILABLE_KEY = None
            return False


def providers(root):
    """Providers that can currently be offered using this registered private backend."""
    return PROVIDERS if available(root) else ()


def supports(root, provider):
    return provider in PROVIDERS and available(root)
