"""Bounded provider launch recipes from Codex 26.1007.21434, not user commands."""
from dataclasses import dataclass, field
import json
import os
from pathlib import Path
import platform
import sys
import re
import shutil
import subprocess
import threading
import tempfile

from .language_provider_catalog import CATALOG
from .language_swift import swift_environment, swift_server
from .transport import StdioJsonRpcTransport


@dataclass
class ProviderLaunch:
    command: list
    initialization: dict = field(default_factory=dict)
    configuration: dict = field(default_factory=dict)
    environment: dict = field(default_factory=dict)
    cwd: Path | None = None
    workspace: Path | None = None
    libraries: list = field(default_factory=list)
    managed_kotlin: bool = False
    wait_for_quiescence: bool = False
    state_directory: tempfile.TemporaryDirectory | None = None
    swift_sources: tuple = ()


def clean_environment(overrides=None):
    blocked = {'NODE_OPTIONS','NODE_PATH','PYTHONPATH','PYTHONSTARTUP','JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS',
               'RUSTC_WRAPPER','RUSTC_WORKSPACE_WRAPPER','BASH_ENV','ENV'}
    additions = {key.upper() for key in (overrides or {})}
    result = {key:value for key,value in os.environ.items() if key.upper() not in blocked | additions}
    result.update(overrides or {})
    return result


class _Probe(StdioJsonRpcTransport):
    """Reuse owned process/job cleanup for the two fixed toolchain probes."""
    def __init__(self, command, cwd, environment):
        self.output, self.output_lock, self.overflow = bytearray(), threading.Lock(), False
        super().__init__(command,cwd=str(cwd),env=clean_environment(environment),stderr_limit=0)
    def _capture(self, stream):
        while chunk := stream.read1(4096):
            with self.output_lock:
                if len(self.output)+len(chunk)>65536: self.overflow=True
                else: self.output.extend(chunk)
            if self.overflow:
                self._terminate_tree(); return
    def _read_stdout(self): self._capture(self._process.stdout)
    def _read_stderr(self): self._capture(self._process.stderr)


def probe(command, cwd, environment, *, timeout=10):
    process = _Probe(command,cwd,environment)
    try:
        code=process._process.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        raise ValueError('语言工具链探测超时') from None
    finally:
        process.close()
    if process.overflow: raise ValueError('语言工具链探测输出超出限制')
    return code,bytes(process.output).decode('utf8',errors='replace')


def direct(path):
    return path is not None and Path(path).suffix.lower() not in ('.cmd','.bat')


def portable_node(product_root, project_root, lookup):
    if product_root:
        try:
            from .browser_runtime import runtime
            node,_ = runtime(product_root)
            if node.is_file(): return node
        except (OSError,ValueError): pass
    node=lookup('node',project_root)
    return node if direct(node) else None


def safe_path(commands, root, lookup):
    directories=list(dict.fromkeys(str(Path(value).parent) for value in commands if value))
    if os.name=='nt':
        cmd=lookup('cmd.exe',root)
        if cmd: directories.append(str(cmd.parent))
    else: directories.extend(['/usr/bin','/bin'])
    return os.pathsep.join(dict.fromkeys(directories))


def java_runtime(root, lookup, managed, run_probe):
    executable = 'java.exe' if os.name == 'nt' else 'java'

    def candidates():
        for key in ('JAVA_HOME', 'JDK_HOME'):
            home = Path(os.environ.get(key, ''))
            if home.is_absolute():
                yield home / 'bin' / executable
        yield lookup('java', root)
        directory = managed('jdk')
        if directory:
            yield directory / 'bin' / executable

    seen = set()
    for candidate in candidates():
        if not direct(candidate):
            continue
        java = candidate.resolve()
        if java in seen or java.is_relative_to(root) or 'node_modules' in java.parts or not java.is_file():
            continue
        seen.add(java)
        environment = {'JAVA_HOME': '', 'JDK_HOME': '', 'PATH': safe_path([java, lookup('python', root)], root, lookup)}
        try:
            code, version = run_probe([str(java), '-version'], java.parent, environment)
        except (OSError, ValueError):
            continue
        major = re.search(r'(?:java|openjdk) version "(?:1\.)?(\d+)', version, re.I)
        if code == 0 and major and int(major[1]) >= 21:
            return java, environment
    return None


def rust_command(name, root, lookup):
    from_path = lookup(name, root)
    home = Path(os.environ.get('CARGO_HOME') or Path.home() / '.cargo')
    from_home = home / 'bin' / (name + '.exe' if os.name == 'nt' else name)
    configured = os.environ.get(name.upper()) if name in ('rustc', 'cargo') else None
    for candidate in (Path(configured) if configured else None, from_path, from_home):
        if not direct(candidate) or not candidate.is_absolute() or not candidate.is_file():
            continue
        candidate = candidate.resolve()
        if not candidate.is_relative_to(root) and 'node_modules' not in candidate.parts:
            return candidate
    return None


def rust_toolchain(root, lookup, managed, run_probe):
    def candidates():
        yield rust_command('rustc', root, lookup), rust_command('cargo', root, lookup)
        tools = managed('rust-tools')
        if tools and not tools.resolve().is_relative_to(root):
            yield tools / 'bin/rustc.exe', tools / 'bin/cargo.exe'

    for rustc, cargo in candidates():
        if not rustc or not cargo and (root / 'Cargo.toml').is_file():
            continue
        environment = {'CARGO_NET_OFFLINE':'true', 'PATH':safe_path([rustc,cargo],root,lookup), 'RUSTC':str(rustc),
                       'RUSTC_WRAPPER':'', 'RUSTC_WORKSPACE_WRAPPER':'', 'RUSTUP_AUTO_INSTALL':'0'}
        try:
            code, output = run_probe([str(rustc), '--print', 'sysroot'], root, environment)
        except (OSError, ValueError):
            continue
        sysroot = Path(output.strip())
        if code == 0 and sysroot.is_absolute() and sysroot.is_dir() and not sysroot.resolve().is_relative_to(root):
            return sysroot, environment
    return None


def kotlin_workspace(root):
    return {'kotlinSettings':[{'additionalArguments':None,'additionalVisibleModuleNames':[],'compilerArguments':None,'configFileItems':[],
        'copyJsLibraryFiles':False,'dependsOnModuleNames':[],'externalProjectId':'workspace','externalSystemRunTasks':[],'flushNeeded':False,
        'implementedModuleNames':[],'isHmppEnabled':False,'isTestModule':False,'kind':'default','module':'workspace','name':'Kotlin',
        'outputDirectoryForJsLibraryFiles':None,'productionOutputPath':None,'pureKotlinSourceFolders':[str(root)],'scriptTemplates':None,
        'scriptTemplatesClasspath':None,'sourceRoots':[str(root)],'sourceSetNames':[],'targetPlatform':None,'testOutputPath':None,'useProjectSettings':True,'version':5}],
        'modules':[{'contentRoots':[{'path':str(root),'sourceRoots':[{'path':str(root),'type':'java-source'}]}],
                    'dependencies':[{'type':'moduleSource'},{'type':'inheritedSdk'}],'name':'workspace'}]}


def provider(language, root, runtimes, lookup, *, product_root=None, run_probe=probe):
    """No project configuration is executed to discover provider commands."""
    def managed(name):
        try:
            directory=runtimes.get_root(name)
            return directory
        except (OSError,ValueError): return None
    owned_state = None
    def state(name):
        nonlocal owned_state
        parent = runtimes.root / '.state' / name
        parent.mkdir(parents=True, exist_ok=True)
        owned_state = tempfile.TemporaryDirectory(dir=parent, prefix='session-')
        return Path(owned_state.name)
    if language in ('javascript','javascriptreact','typescript','typescriptreact'):
        node=portable_node(product_root,root,lookup)
        if not node:return None
        directory=managed('typescript')
        if directory:
            script=directory/'node_modules/typescript-language-server/lib/cli.mjs';tsserver=directory/'node_modules/typescript/lib/tsserver.js'
        else:
            server,ts=lookup('typescript-language-server',root),lookup('tsserver',root)
            if not server or not ts:return None
            script=server.parent/'node_modules/typescript-language-server/lib/cli.mjs' if server.suffix.lower() in ('.cmd','.bat') else server
            tsserver=ts.parent/'node_modules/typescript/lib/tsserver.js' if ts.suffix.lower() in ('.cmd','.bat') else ts
            if any(not path.is_file() or path.resolve().is_relative_to(root) for path in (script,tsserver)):return None
            if script==server and (script.stat().st_size>1048576 or not re.match(rb'^#![^\n]*\bnode(?:\s|$)',script.read_bytes()[:1024])):return None
        return ProviderLaunch([str(node),str(script),'--stdio'],{'tsserver':{'path':str(tsserver),'useSyntaxServer':'never'},'disableAutomaticTypingAcquisition':True},libraries=[tsserver.parent])
    if language=='java':
        runtime=java_runtime(root,lookup,managed,run_probe)
        if not runtime:return None
        java,environment=runtime
        directory=managed('java');launch=None;data=None
        if directory:
            plugins=directory/'node_modules/@vscjava/java-language-server/server/plugins'
            jars=sorted(plugins.glob('org.eclipse.equinox.launcher_*.jar'))
            system=sys.platform
            item=CATALOG['javaConfigurations'].get(system)
            configuration=directory/item['targetPath']/CATALOG['javaConfigurationNames'][system] if item else None
            if len(jars)==1 and configuration and (configuration/'config.ini').is_file():
                data=state('java');config=data/jars[0].stem/'configuration';shutil.copytree(configuration,config);(data/'workspace').mkdir()
                launch=[str(java),'-Declipse.application=org.eclipse.jdt.ls.core.id1','-Dosgi.bundles.defaultStartLevel=4','-Dosgi.checkConfiguration=true',
                    '-Declipse.product=org.eclipse.jdt.ls.core.product','-Djava.import.generatesMetadataFilesAtProjectRoot=false','-Dfile.encoding=UTF-8','-Xmx1G',
                    '--add-modules=ALL-SYSTEM','--add-opens','java.base/java.util=ALL-UNNAMED','--add-opens','java.base/java.lang=ALL-UNNAMED',
                    '-jar',str(jars[0]),'-configuration',str(config),'-data',str(data/'workspace')]
        if not launch:
            server=lookup('jdtls',root)
            if not direct(server) or server.stat().st_size>262144:return None
            text=server.read_bytes().decode('utf8',errors='replace');first=text.split('\n')[0]
            if 'java-lsp.json' in text and 'createLspProxy' in text:return None
            python=lookup('python3',root) or lookup('python',root)
            if re.match(r'^#!.*\bpython3?(?:\s|$)',first):
                if not direct(python):return None
                launch=[str(python),str(server),'--java-executable',str(java)]
            elif first.startswith('#!'):return None
            else:launch=[str(server)]
            data=state('java');(data/'workspace').mkdir();launch += ['-data',str(data/'workspace')]
        settings=CATALOG['javaSettings']
        return ProviderLaunch(launch,{'settings':{'java':settings}},{'java':settings},environment,cwd=data,libraries=[java.parent.parent/'lib'],state_directory=owned_state)
    if language=='kotlin':
        directory=managed('kotlin');server=directory/'server/bin'/('intellij-server.exe' if os.name=='nt' else 'intellij-server') if directory else None
        if not server:server=next((value for name in ('kotlin-lsp','intellij-server') if direct(value:=lookup(name,root))),None)
        if not direct(server) or not server.is_file():return None
        data=state('kotlin');workspace=data/'workspace';workspace.mkdir()
        (workspace/'workspace.json').write_text(json.dumps(kotlin_workspace(root),ensure_ascii=False)+'\n',encoding='utf8')
        return ProviderLaunch([str(server),'--stdio','--system-path',str(data)],{'buildTools':{workspace.as_uri():'json'}},workspace=workspace,managed_kotlin=directory is not None,state_directory=owned_state)
    if language=='rust':
        tools=rust_toolchain(root,lookup,managed,run_probe)
        if not tools:return None
        sysroot,environment=tools
        server=rust_command('rust-analyzer',root,lookup)
        if server:
            try:
                code,version=run_probe([str(server),'--version'],server.parent,environment)
                if code!=0 or not version.lstrip().startswith('rust-analyzer '):server=None
            except (OSError,ValueError):server=None
        if not server:
            directory=managed('rust')
            server=directory/('rust-analyzer.exe' if os.name=='nt' else 'rust-analyzer') if directory else None
        if not direct(server):return None
        library=sysroot/'lib/rustlib/src/rust/library';sysroot=sysroot if library.is_dir() else None
        options={'cargo':{'buildScripts':{'enable':False,'rebuildOnSave':False},'noDeps':True,'sysroot':str(sysroot) if sysroot else None},
                 'checkOnSave':False,'files':{'exclude':['rust-analyzer.toml']},'procMacro':{'enable':False}}
        return ProviderLaunch([str(server)],options,{'rust-analyzer':options},environment,libraries=[library] if sysroot else [],wait_for_quiescence=True)
    if language=='swift':
        server=swift_server(root,lookup)
        command=[str(server)] if direct(server) else None
        if not command and sys.platform=='darwin':
            xcrun=Path('/usr/bin/xcrun')
            if xcrun.is_file() and not xcrun.is_relative_to(root):command=[str(xcrun),'sourcekit-lsp']
        if not command:return None
        workspace=state('swift')/'workspace';workspace.mkdir()
        env=swift_environment(server,root) if os.name=='nt' else {}
        return ProviderLaunch(command,{'backgroundIndexing':False,'swiftPM':{'forceResolvedVersions':True,'skipPlugins':True}},workspace=workspace,cwd=workspace,environment=env,state_directory=owned_state)
    return None
