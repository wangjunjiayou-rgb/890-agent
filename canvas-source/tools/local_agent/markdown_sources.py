"""A held Markdown source, shared by image reads and explicit link actions."""
from contextlib import ExitStack, contextmanager
from copy import deepcopy
import hashlib
import re

from .artifact_access import file_identity, open_registered_file
from .workspace import WorkspaceConflict


@contextmanager
def markdown_source(workspace, folders, direct_paths, owner, conversation_id, source, revision, current, *, write=False):
    service = workspace.service
    if not isinstance(conversation_id, str) or len(conversation_id) > 200:
        raise ValueError('预览会话无效。')
    if not isinstance(source, dict) or not isinstance(revision, str) or not re.fullmatch('[a-f0-9]{64}', revision):
        raise ValueError('文档操作需要当前来源与读取版本。')
    if any(not isinstance(value, str) or not value for key, value in source.items() if key != 'client_scope'):
        raise ValueError('文档来源字段无效。')
    conversation = service.n['load_conversation'](owner, conversation_id) if conversation_id else None
    if conversation_id and not conversation:
        raise KeyError(conversation_id)
    execution = None
    if source.get('project_id') and conversation and conversation.get('managed_worktree_binding') is not None:
        execution = deepcopy(service.worktrees().execution_binding(owner, conversation))
        if execution['id'] != source['project_id']:
            raise WorkspaceConflict('当前聊天的工作树已改变。')
    if str(source.get('project_id', '')).startswith('managed-worktree-') and execution is None:
        raise WorkspaceConflict('请在已绑定工作树的聊天中打开文档。')
    with ExitStack() as grants:
        kind = source.get('kind')
        if kind == 'project':
            selection = {key: source[key] for key in ('expected_root', 'root_id', 'expected_roots_revision') if key in source}
            if set(source) - set(selection) != {'kind', 'project_id', 'path'}:
                raise ValueError('文档项目范围无效。')
            project = execution or (conversation or {}).get('local_project') or {}
            if project.get('id') and project['id'] != source['project_id']:
                raise WorkspaceConflict('文档不属于当前聊天项目。')
            binding = grants.enter_context(workspace.file_binding(owner, source['project_id'], **selection, write=write))
            path = workspace.resolve(binding.root, source['path'])
        elif kind == 'selected-folder':
            if set(source) != {'kind', 'scope_id', 'scope_epoch', 'client_scope', 'path'}:
                raise ValueError('文档文件夹范围无效。')
            binding = grants.enter_context(folders.binding(owner, source['scope_id'], source['client_scope'], source['scope_epoch'], write=write))
            path = workspace.resolve(binding.root, source['path'])
        elif kind == 'direct-file':
            if set(source) != {'kind', 'scope_id', 'scope_epoch', 'client_scope'}:
                raise ValueError('文档文件范围无效。')
            binding = grants.enter_context(direct_paths.file_binding(owner, source['scope_id'], source['client_scope'], source['scope_epoch'], write=write))
            path = binding.path
        else:
            raise ValueError('文档来源无效。')
        if path.suffix.lower() not in {'.md', '.markdown'}:
            raise ValueError('此入口仅支持 Markdown 文档。')
        identity = file_identity(path.stat())
        original = grants.enter_context(open_registered_file(path, identity))
        digest = hashlib.sha256()
        while block := original.read(65536):
            digest.update(block)
        if digest.hexdigest() != revision:
            raise WorkspaceConflict('文档已改变，请重新读取预览。')
        current()
        def verify():
            binding.verify()
            current()
            if execution is not None:
                latest = service.n['load_conversation'](owner, conversation_id)
                if service.worktrees().execution_binding(owner, latest) != execution:
                    raise WorkspaceConflict('当前聊天的工作树已改变。')
        yield path, binding, verify
