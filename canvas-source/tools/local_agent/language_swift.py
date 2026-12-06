"""Private SourceKit-LSP workspace for editable Windows Swift files."""
import json
import os
from pathlib import Path

from .workspace import ProjectWorkspace


def swift_server(root, lookup):
    server = lookup('sourcekit-lsp', root)
    if server or os.name != 'nt':
        return server
    configured = Path(os.environ.get('SOURCEKIT_TOOLCHAIN_PATH', ''))
    if configured.is_absolute():
        server = (configured / 'usr/bin/sourcekit-lsp.exe').resolve()
        if not server.is_relative_to(root) and server.is_file():
            return server
    return None


def swift_sources(root, current):
    """Use the conventional package target or the active file's flat source directory."""
    if current.name == 'Package.swift' or not current.is_relative_to(root):
        return ()
    parts = current.relative_to(root).parts
    recursive = len(parts) >= 3 and parts[0] in ('Sources', 'Tests')
    directories = [root / parts[0] / parts[1] if recursive else current.parent]
    files = []
    entries = 0
    size = 0
    try:
        while directories:
            for path in directories.pop().iterdir():
                entries += 1
                if entries > 2048:
                    return ()
                if path.name.startswith('.') or path.name == 'Package.swift':
                    continue
                info = path.lstat()
                if path.is_symlink() or getattr(info, 'st_file_attributes', 0) & 0x400:
                    continue
                if path.is_dir() and recursive:
                    directories.append(path)
                elif path.suffix.lower() == '.swift' and path.is_file():
                    checked = ProjectWorkspace.resolve(root, path.relative_to(root).as_posix())
                    size += info.st_size
                    if len(files) >= 64 or size > 4 * 1024 * 1024:
                        return ()
                    files.append((checked, info.st_mtime_ns, info.st_size))
    except (OSError, ValueError):
        return ()
    return tuple(sorted(files))


def prepare_swift_workspace(options, root, sources, probe):
    options.swift_sources = sources
    if not sources:
        return
    server = Path(options.command[0])
    compiler = server.with_name('swiftc.exe')
    frontend = server.with_name('swift-frontend.exe')
    if not all(path.is_file() and not path.resolve().is_relative_to(root) for path in (compiler, frontend)):
        return
    workspace = options.workspace
    paths = [str(path) for path, _, _ in sources]
    args = ['-typecheck', '-module-name', 'WorkbenchModule', '-module-cache-path', str(workspace/'modules'),
            '-index-store-path', str(workspace/'index/store')]
    sdk = options.environment.get('SDKROOT')
    if sdk:
        args.extend(['-sdk', sdk])
    command = [str(compiler), *args, *paths]
    database = [{'file': path, 'directory': str(workspace), 'arguments': command} for path in paths]
    (workspace/'compile_commands.json').write_text(json.dumps(database), encoding='utf-8')
    options.initialization['defaultWorkspaceType'] = 'compilationDatabase'
    # Swift type checking needs a distinct unit per primary file for cross-file references.
    # Output names identify records in the private index. No object files are emitted.
    index = [str(frontend), *args]
    for number, path in enumerate(paths):
        index.extend(['-primary-file', path, '-index-unit-output-path', str(workspace/f'{number}.o')])
    try:
        probe(index, workspace, options.environment, timeout=20)
    except (OSError, ValueError):
        pass  # Open incomplete sources for editing and semantic lookup even if indexing fails.


def swift_environment(server, root):
    """Reuse the official installed/portable Windows tree without changing the host environment."""
    if server.parent.name.casefold() != 'bin' or server.parent.parent.name.casefold() != 'usr':
        return {}
    toolchain = server.parent.parent.parent
    if toolchain.parent.name.casefold() != 'toolchains':
        return {}
    version = toolchain.name.partition('+')[0]
    install = toolchain.parent.parent
    sdk = Path(os.environ.get('SDKROOT') or install/'Platforms'/version/'Windows.platform/Developer/SDKs/Windows.sdk')
    runtime = install/'Runtimes'/version/'usr/bin'
    env = {'SOURCEKIT_TOOLCHAIN_PATH': str(toolchain)}
    if sdk.is_absolute() and sdk.is_dir() and not sdk.resolve().is_relative_to(root):
        env['SDKROOT'] = str(sdk)
    if runtime.is_dir() and not runtime.resolve().is_relative_to(root):
        env['PATH'] = os.pathsep.join([str(server.parent), str(runtime), os.environ.get('PATH','')])
    return env
