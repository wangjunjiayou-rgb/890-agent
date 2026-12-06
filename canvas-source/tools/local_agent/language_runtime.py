"""Pinned, per-user language runtimes. No npm scripts or global installation."""
from __future__ import annotations

import hashlib
import gzip
import json
import os
from pathlib import Path, PurePosixPath
import platform
import sys
import tarfile
import tempfile
import threading
import time
from urllib.request import urlopen
import zipfile
from .language_provider_catalog import CATALOG


# Source: Codex 26.1007.21434 main-BklS_2Y2.js:1029. These are versioned
# official distribution artifacts, not floating "latest" downloads.
PYTHON = {
    'win32-x64': ('zip', 'dcfbd112bdfc8e2349e78420cb8cd8a96d2445db4cfd0711e72adea207e656de', 13138539, 'ty.exe', 'ty-x86_64-pc-windows-msvc.zip'),
    'win32-arm64': ('zip', '7525a36fc1517762bc16b91120e02d7ffff4373c47e797fce6ffaedf0bf5e05c', 12647825, 'ty.exe', 'ty-aarch64-pc-windows-msvc.zip'),
    'linux-x64': ('tar.gz', 'e446dd69dbb49443b0b1d731c296ba8eb2aa72b98ac0376433d6ae793c2e361a', 13695362, 'ty-x86_64-unknown-linux-gnu/ty', 'ty-x86_64-unknown-linux-gnu.tar.gz'),
    'linux-arm64': ('tar.gz', 'ef2f1e2815c13870e7a307bdd492b116b5e2ad66e952e300c94f18d2d5fa96c7', 12863445, 'ty-aarch64-unknown-linux-gnu/ty', 'ty-aarch64-unknown-linux-gnu.tar.gz'),
    'darwin-x64': ('tar.gz', 'e4d3ea9c822a01ef8b621db384aa724b46e94641c03d5f54e6ec0e5cd18a468e', 13086413, 'ty-x86_64-apple-darwin/ty', 'ty-x86_64-apple-darwin.tar.gz'),
    'darwin-arm64': ('tar.gz', '7777fd0e16196cbfe19166888c963aa05bcd319137b40b7d90fc505a253b673e', 12853513, 'ty-aarch64-apple-darwin/ty', 'ty-aarch64-apple-darwin.tar.gz'),
}
TYPESCRIPT = [
    {'format': 'tar.gz', 'sha256': '398cacc17fff2108652e7b4050e3182008d17063246b3fea7dcf5fae2ce1560e', 'size': 501633, 'source': 'package', 'target': 'node_modules/typescript-language-server', 'url': 'https://registry.npmjs.org/typescript-language-server/-/typescript-language-server-5.3.0.tgz'},
    {'format': 'tar.gz', 'sha256': '10e108c9cf7d5f2879053dff18515fb405abf2ccef63eaaf017d9c571687a1d3', 'size': 4377468, 'source': 'package', 'target': 'node_modules/typescript', 'url': 'https://registry.npmjs.org/typescript/-/typescript-5.9.3.tgz'},
]


KOTLIN_PATCH_VERSION = 'kotlin-263.7084.0-890.1'
KOTLIN_JAR_TARGET = 'server/plugins/kotlin/lib/modules/language-server.analyzer.kotlin.jar'
KOTLIN_ORIGINAL_JAR_SHA256 = '99ce0afabb46d5ecce12421a1d61d4f149686839995cf913edd5d6bd2fa26e30'
KOTLIN_PATCH_SHA256 = '1bf052d02b762d3f52eb9905d2553832be81b7a2f63733764c83195f68a17422'
KOTLIN_PATCH_SIZE = 68509

# Official component hashes from the dated Rust release manifest.
RUST_TARGET = 'x86_64-pc-windows-msvc'
RUST_TOOLS = (
    (f'rustc-1.97.1-{RUST_TARGET}', 'rustc', '.', 132225729,
     'b45f488437194f810076ed26cdcc78bf916d40be8f0a55c183f406c909c1af3c'),
    (f'cargo-1.97.1-{RUST_TARGET}', 'cargo/bin', 'bin', 14423746,
     '5c023e6f3d9eb8bec511bfcda889668b1be6981459d1b40be0bf4444ab059563'),
    (f'rust-std-1.97.1-{RUST_TARGET}', f'rust-std-{RUST_TARGET}/lib/rustlib/{RUST_TARGET}', f'lib/rustlib/{RUST_TARGET}', 35447889,
     'ea544e8d86c9978987a91bad66a0750003840cb995c54972f34fa69343fce74b'),
    ('rust-src-1.97.1', 'rust-src/lib/rustlib/src/rust/library', 'lib/rustlib/src/rust/library', 9079434,
     '59f02b4f23fd8d7193a3cb17ea192255ccf02f1109783d7988521334891d27ae'),
)

def host_platform():
    # platform.uname/system can run `cmd /c ver` in embedded Windows Python.
    # Runtime selection only needs these process-free platform identifiers.
    machine = os.environ.get('PROCESSOR_ARCHITEW6432') or os.environ.get('PROCESSOR_ARCHITECTURE') if sys.platform == 'win32' else os.uname().machine
    return sys.platform, {'AMD64':'x64','x86_64':'x64','arm64':'arm64','aarch64':'arm64','ARM64':'arm64'}.get(machine)


def runtime_spec(name):
    if name == 'typescript':
        return {'version': 'typescript-language-server-5.3.0-typescript-5.9.3', 'resources': TYPESCRIPT,
                'expected': ['node_modules/typescript-language-server/lib/cli.mjs', 'node_modules/typescript/lib/tsserver.js']}
    system, arch = host_platform()
    if name == 'rust-tools':
        if (system, arch) != ('win32', 'x64'):
            return None
        return {'version': 'rust-1.97.1-msvc',
                'expected': ['bin/rustc.exe', 'bin/cargo.exe', 'lib/rustlib/src/rust/library/core/src/lib.rs'],
                'resources': [{'format': 'tar.gz', 'source': archive + '/' + source, 'target': target,
                               'sha256': digest, 'size': size, 'expanded_limit': 640 * 1024 * 1024,
                               'url': f'https://static.rust-lang.org/dist/2026-07-16/{archive}.tar.gz'}
                              for archive, source, target, size, digest in RUST_TOOLS]}
    if name == 'jdk':
        if (system, arch) != ('win32', 'x64'):
            return None
        return {'version': 'temurin-21.0.13+9', 'expected': ['bin/java.exe', 'bin/javac.exe', 'lib/modules'],
                'resources': [{'format': 'zip', 'source': 'jdk-21.0.13+9', 'target': '.',
                               'sha256': 'a4dbaa05fca4bd89d84584e58c459bd732efebb1722af80ab13c6516832004f9',
                               'size': 205421281, 'expanded_limit': 512 * 1024 * 1024,
                               'url': 'https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13%2B9/OpenJDK21U-jdk_x64_windows_hotspot_21.0.13_9.zip'}]}
    def resource(item):
        return {'format': item['format'], 'sha256': item['sha256'], 'size': item['sizeBytes'], 'source': item.get('sourcePath', '.'),
                'target': item['targetPath'], 'url': item['url'], 'executable': item.get('executable', False),
                'download_timeout': item.get('downloadTimeoutMs', 300000) / 1000,
                'expanded_limit': 1536 * 1024 * 1024 if name == 'kotlin' else 256 * 1024 * 1024}
    if name == 'java':
        config = CATALOG['javaConfigurations'].get(system)
        if not config: return None
        return {'version': 'java-language-server-0.1.2-config-0.1.1', 'resources': [resource(CATALOG['javaServer']), resource(config)],
                'expected': ['node_modules/@vscjava/java-language-server/server/plugins', config['targetPath'] + '/' + CATALOG['javaConfigurationNames'][system] + '/config.ini']}
    if name in ('kotlin', 'rust'):
        item = CATALOG[name].get(f'{system}-{arch}')
        if not item: return None
        expected = 'server/bin/intellij-server' + ('.exe' if system == 'win32' else '') if name == 'kotlin' else item['targetPath']
        spec = {'version': 'kotlin-lsp-263.6379.0' if name == 'kotlin' else 'rust-analyzer-2026-08-24', 'resources': [resource(item)], 'expected': [expected]}
        if name == 'kotlin' and (system, arch) == ('win32', 'x64'):
            spec.update(version=KOTLIN_PATCH_VERSION, kotlin_patch=True)
        return spec
    if name != 'python': return None
    values = PYTHON.get(f'{system}-{arch}')
    if not values:
        return None
    fmt, digest, size, source, filename = values
    target = 'ty.exe' if system == 'win32' else 'ty'
    return {'version': 'ty-0.0.82', 'expected': [target], 'resources': [
        {'format': fmt, 'sha256': digest, 'size': size, 'source': source, 'target': target,
         'url': 'https://github.com/astral-sh/ty/releases/download/0.0.82/' + filename}]}


def _relative(name):
    value = PurePosixPath(name)
    if value.is_absolute() or '..' in value.parts or '\\' in name or ':' in name or '\0' in name:
        raise ValueError('语言服务压缩包路径无效')
    return value


def extract_verified(archive, destination, resource):
    """Extract only the pinned member/subtree, rejecting links and path escapes."""
    source = _relative(resource['source'])
    target = _relative(resource['target'])
    total = 0
    seen = set()
    def copy(name, is_dir, is_file, stream, size):
        nonlocal total
        path = _relative(name)
        if path != source and source not in path.parents:
            return
        if not is_dir and not is_file:
            raise ValueError('语言服务压缩包不能包含链接或设备')
        relative = path.relative_to(source)
        result = destination.joinpath(*target.parts, *relative.parts)
        result.resolve().relative_to(destination.resolve())
        key = str(result).casefold()
        if key in seen:
            raise ValueError('语言服务压缩包存在重复文件')
        seen.add(key)
        if is_dir:
            result.mkdir(parents=True, exist_ok=True)
            return
        total += size
        if size < 0 or total > resource.get('expanded_limit', 256 * 1024 * 1024):
            raise ValueError('语言服务解压结果过大')
        result.parent.mkdir(parents=True, exist_ok=True)
        with stream() as data, result.open('xb') as output:
            remaining = size
            while remaining:
                chunk = data.read(min(65536, remaining))
                if not chunk:
                    raise ValueError('语言服务压缩包文件不完整')
                output.write(chunk)
                remaining -= len(chunk)
    if resource['format'] == 'gzip':
        result = destination.joinpath(*target.parts)
        result.parent.mkdir(parents=True, exist_ok=True)
        with gzip.open(archive, 'rb') as data, result.open('xb') as output:
            while chunk := data.read(65536):
                total += len(chunk)
                if total > resource.get('expanded_limit', 256 * 1024 * 1024): raise ValueError('语言服务解压结果过大')
                output.write(chunk)
        return
    if resource['format'] == 'zip':
        with zipfile.ZipFile(archive) as package:
            for item in package.infolist():
                mode = (item.external_attr >> 16) & 0o170000
                copy(item.filename.rstrip('/'), item.is_dir(), mode in (0, 0o100000), lambda item=item: package.open(item), item.file_size)
                if os.name != 'nt' and not item.is_dir() and (item.external_attr >> 16) & 0o111:
                    member = _relative(item.filename.rstrip('/'))
                    if member == source or source in member.parents: destination.joinpath(*target.parts, *member.relative_to(source).parts).chmod(0o755)
    else:
        with tarfile.open(archive, 'r:gz') as package:
            for item in package:
                copy(item.name.rstrip('/'), item.isdir(), item.isfile(), lambda item=item: package.extractfile(item), item.size)
    if not seen:
        raise ValueError('语言服务压缩包缺少约定文件')


def _apply_kotlin_patch(payload):
    target = payload / KOTLIN_JAR_TARGET
    if target.is_symlink() or not target.is_file() or hashlib.sha256(target.read_bytes()).hexdigest() != KOTLIN_ORIGINAL_JAR_SHA256:
        raise ValueError('Kotlin 原始运行文件校验失败')
    source = Path(__file__).parent / 'vendor/kotlin/263.6379.0-890.1/language-server.analyzer.kotlin.jar'
    patched = source.read_bytes()
    if len(patched) != KOTLIN_PATCH_SIZE or hashlib.sha256(patched).hexdigest() != KOTLIN_PATCH_SHA256:
        raise ValueError('Kotlin 内置修复文件校验失败')
    target.write_bytes(patched)


class LanguageRuntimes:
    def __init__(self, root=None, *, opener=urlopen):
        self.root = Path(root or Path(os.environ.get('LOCALAPPDATA', Path.home() / '.cache')) / '890-agent' / 'language-servers').resolve()
        self.opener = opener
        self.lock = threading.Lock()
        self.expired = set()

    def mark_expired(self, name):
        with self.lock: self.expired.add(name)

    def _valid(self, directory, spec):
        try:
            saved = json.loads((directory / 'runtime.json').read_text(encoding='utf-8'))
            if saved['version'] != spec['version'] or not all(name in saved['files'] or any(item.startswith(name.rstrip('/') + '/') for item in saved['files']) for name in spec['expected']):
                return False
            if spec.get('kotlin_patch') and saved['files'].get(KOTLIN_JAR_TARGET) != KOTLIN_PATCH_SHA256:
                return False
            for name, digest in saved['files'].items():
                path = directory.joinpath(*_relative(name).parts)
                if path.is_symlink() or not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != digest:
                    return False
            return True
        except (OSError, ValueError, KeyError, TypeError):
            return False

    def get_root(self, name):
        if name in self.expired: return None
        spec = runtime_spec(name)
        if not spec:
            return None
        target = self.root / name / spec['version']
        with self.lock:
            if self._valid(target, spec):
                return target
            # A corrupt existing cache needs explicit repair; never run its bytes.
            if target.exists():
                raise ValueError('语言服务缓存校验失败，请移除损坏缓存后重试')
            self.root.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(prefix='.install-', dir=self.root) as temporary:
                staging = Path(temporary).resolve()
                staging.relative_to(self.root)
                payload = staging / 'payload'
                payload.mkdir()
                for index, resource in enumerate(spec['resources']):
                    archive = staging / f'{index}.archive'
                    digest, size, deadline = hashlib.sha256(), 0, time.monotonic() + resource.get('download_timeout', 300)
                    with self.opener(resource['url'], timeout=30) as response, archive.open('xb') as output:
                        if not response.geturl().startswith('https://'):
                            raise ValueError('语言服务下载必须使用 HTTPS')
                        while True:
                            chunk = response.read(65536)
                            if not chunk:
                                break
                            size += len(chunk)
                            if size > resource['size'] or time.monotonic() > deadline:
                                raise ValueError('语言服务下载超过大小或时间限制')
                            digest.update(chunk)
                            output.write(chunk)
                    if size != resource['size'] or digest.hexdigest() != resource['sha256']:
                        raise ValueError('语言服务下载校验失败')
                    extract_verified(archive, payload, resource)
                    if resource.get('executable') and os.name != 'nt': (payload / resource['target']).chmod(0o755)
                if spec.get('kotlin_patch'):
                    _apply_kotlin_patch(payload)
                if not all((payload / item).exists() for item in spec['expected']):
                    raise ValueError('语言服务安装不完整')
                if name == 'python' and os.name != 'nt':
                    (payload / 'ty').chmod(0o755)
                files = {file.relative_to(payload).as_posix(): hashlib.sha256(file.read_bytes()).hexdigest()
                         for file in payload.rglob('*') if file.is_file()}
                if spec.get('kotlin_patch') and files.get(KOTLIN_JAR_TARGET) != KOTLIN_PATCH_SHA256:
                    raise ValueError('Kotlin 修复文件写入校验失败')
                (payload / 'runtime.json').write_text(json.dumps({'version': spec['version'], 'files': files}), encoding='utf-8')
                target.parent.mkdir(parents=True, exist_ok=True)
                payload.rename(target)
                return target
