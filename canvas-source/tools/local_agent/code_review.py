"""Review UI metadata and verified detached targets; never a permission source."""
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import re

from tools.workspace_state import atomic_json
from .workspace import WorkspaceConflict

_PROOF = ('review_source_conversation_id', 'review_source_configuration_revision', 'review_source_bundle_fingerprint')


def validate_request(data, intent):
    review = data.get('code_review')
    present = [key for key in _PROOF if key in data]
    if review is None and not present:
        return
    if (not isinstance(review, dict)
            or set(review) != {'delivery', 'mode', 'base_branch', 'source_conversation_id'}
            or review['delivery'] not in ('inline', 'detached')
            or review['mode'] not in ('uncommitted', 'branch')
            or not isinstance(review['source_conversation_id'], str)
            or len(review['source_conversation_id']) > 128
            or not (review['base_branch'] is None or isinstance(review['base_branch'], str)
                    and 0 < len(review['base_branch']) <= 256 and '\0' not in review['base_branch'])
            or (review['mode'] == 'branch') != bool(review['base_branch'])
            or intent is None):
        raise ValueError('审阅任务参数无效。')
    source = review['source_conversation_id']
    derived = review['delivery'] == 'detached' and bool(source)
    if (derived != bool(present) or present and (len(present) != 3
            or data[_PROOF[0]] != source
            or any(not isinstance(data[key], str) or not re.fullmatch('[0-9a-f]{64}', data[key]) for key in _PROOF[1:]))
            or review['delivery'] == 'detached' and bool(data.get('conversation_id'))
            or derived and (data.get('permission_source') != 'configuration'
                            or data.get('execution_mode', 'execute') != 'execute'
                            or data.get('queue_if_busy', False))):
        raise ValueError('独立审阅缺少完整来源凭据或使用了其他聊天身份。')


def source_configuration(service, owner, data, manager):
    """Read current owned capture and CAS identity, never substitute defaults."""
    cid = data[_PROOF[0]]
    source = service.n['load_conversation'](owner, cid)
    if source.get('id') != cid or source.get('archived'):
        raise WorkspaceConflict('审阅来源聊天不存在或已归档。')
    record, baseline = service._chat_configuration_state(owner, manager, cid)
    if (record is None or record['configuration_revision'] != data[_PROOF[1]]
            or record['reference']['fingerprint'] != data[_PROOF[2]]
            or baseline['revision'] != data['chat_defaults_revision']
            or record['provider'] != data.get('provider')):
        raise WorkspaceConflict('审阅来源配置不可验证或已改变，请重新打开审阅。')
    project = service._project_for_start(service.project_store(owner), source, data.get('project_id'))
    workdir = service._conversation_workdir(source, project, data.get('workdir'))
    context = record['source_context']
    if (str(Path(workdir).resolve()) != record['runtime_base']
            or data.get('workdir') is not None and Path(data['workdir']).resolve() != Path(record['runtime_base'])
            or context.get('project_id') != (project['id'] if project else None)):
        raise WorkspaceConflict('审阅来源工作目录或项目已改变。')
    return source, record, baseline


def prepare_target(service, owner, data, source, request_path):
    """For managed trees, recover the same legal new_chat operation on retry."""
    if not source.get('managed_worktree_binding'):
        chat = service.n['new_conversation'](owner, service.n['display_title'](data['message']), persist=False)
        if source.get('local_project'):
            chat['local_project'] = deepcopy(source['local_project'])
        return chat, False
    trees = service.worktrees()
    trees.execution_binding(owner, source)
    identity = source['managed_worktree_binding']['worktree_id']
    if request_path.exists():
        prior = json.loads(request_path.read_text(encoding='utf-8'))
        if prior['request'] != data or prior.get('review_target', {}).get('worktree_id') != identity:
            raise WorkspaceConflict('独立审阅目标的原操作记录不一致。')
        target = prior['review_target']
    else:
        row = next((row for row in trees.list(owner)['worktrees'] if row['id'] == identity), None)
        if row is None or row['status'] != 'ready':
            raise WorkspaceConflict('来源工作树尚未就绪。')
        target = {'worktree_id': identity, 'revision': row['revision'],
                  'operation_id': hashlib.sha256(('review-new-chat\0' + data['idempotency_key']).encode()).hexdigest()}
        prior = {'request': data, 'conversation_id': '', 'review_target': target}
        atomic_json(request_path, prior)
    result = trees.new_chat(owner, identity, {key: target[key] for key in ('revision', 'operation_id')})
    if result['operation']['state'] != 'ready' or result.get('conversation') is None:
        raise WorkspaceConflict('独立审阅聊天尚未登记完成，请使用原提交标识核对后重试。')
    chat = result['conversation']
    if (chat['id'] == source['id'] or chat.get('messages') or service.manager(owner).list_tasks(chat['id'])
            or trees.execution_binding(owner, chat) != trees.execution_binding(owner, source)):
        raise WorkspaceConflict('独立审阅目标已有内容或工作树身份已改变。')
    prior['conversation_id'] = chat['id']
    atomic_json(request_path, prior)
    return chat, True
