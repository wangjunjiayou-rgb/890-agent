"""Language navigation for an accepted exact file, using its original workspace context."""
from contextlib import contextmanager
from dataclasses import dataclass, field
import os
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import url2pathname

from .artifact_access import open_registered_file, validate_local_artifact
from .direct_path_metadata import inspect_path
from .file_language import FileLanguage, LANGUAGES, METHODS, position_in_text, TransportError
from .language_targets import LanguageTargets
from .selected_folders import client_scope
from .text_editor_capacity import EDITOR_READ_LIMIT
from .workspace import WorkspaceConflict
from .workspace_roots import capture_roots


@dataclass(frozen=True)
class DirectLanguageSource:
    scope_id: str
    epoch: str
    client: tuple
    record: object = field(compare=False, hash=False, repr=False)

    @property
    def client_dict(self):
        return dict(zip(('client_id', 'page_id', 'view_id'), self.client))


class _LanguageBinding:
    modern = True

    def __init__(self, exact, context, roots):
        self.exact, self.context, self.roots = exact, context, roots
        self.root = Path(roots[0]['path'])
        self.revision = getattr(context, 'revision', None) or (context.grant.scope_id, context.registry.epoch, context.root_id)

    def verify(self):
        self.exact.verify()
        self.context.verify()

    def fields(self, value):
        return self.exact.fields(value)

    def write_result(self, value, applied=True):
        try:
            self.verify()
            current = True
        except (KeyError, OSError, ValueError):
            current = False
        return {**self.fields(value), 'applied': bool(applied), 'scope_current': current}


class DirectLanguageTargets(LanguageTargets):
    def __init__(self, workspace, runtimes, direct):
        def validate(path):
            metadata = inspect_path(str(path), direct.policy)
            if metadata['kind'] != 'file':
                raise ValueError('语言定义目标必须是普通文件。')
            return validate_local_artifact(path)
        super().__init__(workspace, runtimes, validator=validate)
        self.direct = direct
        self._pending_provider_path = None

    @contextmanager
    def _binding(self, owner, source, record=None, *, write=False):
        if not isinstance(source, DirectLanguageSource):
            raise ValueError('精确文件语言来源无效。')
        with self.direct.file_binding(owner, source.scope_id, source.client_dict, source.epoch, write=write) as exact:
            if exact.record is not source.record:
                raise WorkspaceConflict('精确文件来源已改变。')
            with self._origin(owner, source, exact.origin_context, write) as (context, roots):
                binding = _LanguageBinding(exact, context, roots)
                yield binding
                if not write:
                    binding.verify()

    @contextmanager
    def _origin(self, owner, source, origin, write):
        if origin['kind'] == 'project':
            with capture_roots(self.workspace, owner, origin['project_id'], origin['expected_roots_revision']) as context:
                yield context, context.roots
        else:
            with self.direct.folders.binding(owner, origin['scope_id'], source.client_dict, source.epoch, write=write) as context:
                yield context, [{'path': str(context.root), 'root_id': context.root_id}]

    def allowed_roots(self, owner, source, root=None):
        with self._binding(owner, source) as binding:
            if root is not None and root != binding.root:
                raise WorkspaceConflict('原始语言工作目录已改变。')
            # The inherited target validator accepts a sequence of paths. These
            # entries are exact regular files, never their parent directories.
            with self.lock:
                values = [record['absolute'] for record in self.records.values()
                    if record['owner'] == owner and record['project_id'] == source and record.get('provider_returned')]
                pending = self._pending_provider_path
                if pending and pending[:2] == (owner, source):
                    values.append(pending[2])
                return values

    def offer(self, *args, **kwargs):
        raise ValueError('定义目标只能来自当前可信语言服务的实际响应。')

    def offer_from_provider(self, owner, source, root, session, path, region, position_check, contents=None, binding=None):
        if session is None or session.closed or session.root != root or binding is None:
            raise WorkspaceConflict('语言服务来源已失效。')
        binding.verify()
        path = self.validator(path)
        with self.lock:
            previous = self._pending_provider_path
            self._pending_provider_path = (owner, source, path)
            try:
                value = super().offer(owner, source, root, session, path, region, position_check, contents, binding)
                self.records[value['target']]['provider_returned'] = True
                return value
            finally:
                self._pending_provider_path = previous

    def _public(self, record, snapshot):
        value = super()._public(record, snapshot)
        value['absolute_path'] = str(record['absolute'])
        value['name'] = record['absolute'].name
        return value


class DirectFileLanguage(FileLanguage):
    hover_shapes = ({'contents', 'position'}, {'target', 'contents', 'position'})
    hover_scope_fields = set()

    def __init__(self, workspace, direct, **options):
        super().__init__(workspace, **options)
        self.targets.close()
        self.targets = DirectLanguageTargets(workspace, self.runtimes, direct)
        self.direct = direct

    def source(self, owner, scope_id, client, epoch):
        with self.direct.file_binding(owner, scope_id, client, epoch) as exact:
            return DirectLanguageSource(scope_id, epoch, client_scope(client), exact.record)

    def _scope_revision(self, binding):
        return (binding.exact.record['scope_id'], binding.exact.provider.folders.epoch, binding.revision)

    @contextmanager
    def _file(self, owner, source, relative, target=None, expected_root=None, root_id=None, expected_roots_revision=None, *, loading=True):
        if any(value is not None for value in (relative, expected_root, root_id, expected_roots_revision)):
            raise ValueError('精确文件语言操作不接受替换路径或根目录。')
        if target is not None:
            with self.targets.bound_document(owner, source, target, loading=loading) as (binding, path, public_path):
                yield binding, path, LANGUAGES.get(path.suffix.lower()), public_path
            return
        with self.targets._binding(owner, source) as binding:
            exact = binding.exact
            if loading and exact.identity['st_size'] > EDITOR_READ_LIMIT:
                raise ValueError('文件超过 20 MiB，请下载或使用本地编辑器打开')
            with open_registered_file(exact.path, exact.identity) as stream:
                raw = stream.read(EDITOR_READ_LIMIT+1 if loading else -1)
            if loading and len(raw) > EDITOR_READ_LIMIT:
                raise ValueError('文件超过 20 MiB，请下载或使用本地编辑器打开')
            if b'\0' in raw:
                raise ValueError('当前文件不是受支持的文本。')
            raw.decode('utf-8-sig')
            yield binding, exact.path, LANGUAGES.get(exact.path.suffix.lower()), exact.path.name

    def locations(self, owner, source, data):
        if (not isinstance(data, dict) or set(data) not in ({'contents', 'position', 'kind'}, {'target', 'contents', 'position', 'kind'}) or
                not isinstance(data['kind'], str) or data['kind'] not in METHODS):
            raise ValueError('精确文件语言导航参数无效。')
        contents = data['contents']
        if not isinstance(contents, str) or '\0' in contents:
            raise ValueError('当前文件内容无效或过大。')
        contents.encode('utf-8')
        position = position_in_text(contents, data['position'])
        with self._file(owner, source, None, data.get('target'), loading=False) as (binding, path, language, public_path):
            session = self._session(owner, source, binding.root, language, path, binding)
            if session is None or data['kind'] not in session.kinds:
                return binding.fields({'available': False, 'locations': [], 'reason': '当前语言服务不支持此导航。'})
            try:
                result = session.locations(path, language, contents, position, data['kind'])
            except (ValueError, TransportError):
                with self.lock:
                    for key, current in list(self.sessions.items()):
                        if current is session:
                            self.sessions.pop(key).close()
                return binding.fields({'available': False, 'locations': [], 'reason': '语言服务请求未完成，请稍后重试。'})
            # A response from a previous scope or project revision cannot mint any targets.
            binding.verify()
            with self.targets.result_scope(session):
                locations = []
                # Reuse consecutive references without retaining every target file.
                document_uri, document_cache = None, None
                for item in result if isinstance(result, list) else [result] if isinstance(result, dict) else []:
                    if not isinstance(item, dict):
                        continue
                    try:
                        address = item.get('targetUri', item.get('uri'))
                        region = item.get('targetSelectionRange', item.get('range'))
                        document = document_cache if address == document_uri else None
                        if document is None:
                            uri = urlsplit(address)
                            if uri.scheme != 'file' or uri.netloc or uri.query or uri.fragment:
                                continue
                            uri_path = uri.path
                            if os.name == 'nt' and len(uri_path) >= 6 and uri_path[0] == '/' and uri_path[1].isalpha() and uri_path[2:6].lower() == '%3a/':
                                uri_path = uri_path[:2]+':'+uri_path[5:]
                            target = Path(url2pathname(uri_path))
                            document = {}
                            def check(text, point):
                                if 'lines' not in document:
                                    document['lines'] = text.replace('\r\n', '\n').replace('\r', '\n').split('\n')
                                return position_in_text(text, point, lines=document['lines'])
                            template = self.targets.offer_from_provider(owner, source, binding.root, session, target, region, check,
                                contents if target == path else None, binding=binding)
                            document['template'] = {key: value for key, value in template.items() if key != 'range'}
                            document_uri, document_cache = address, document
                        start = position_in_text('', region['start'], lines=document['lines'])
                        end = position_in_text('', region['end'], lines=document['lines'])
                        if (end['line'], end['character']) < (start['line'], start['character']):
                            continue
                        record = {**document['template'], 'range': {'start': start, 'end': end}}
                        locations.append(binding.fields(record))
                    except (OSError, ValueError, KeyError, TypeError, AttributeError):
                        continue
                binding.verify()
                return binding.fields({'available': True, 'locations': locations})
