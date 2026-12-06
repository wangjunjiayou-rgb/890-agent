"""Automation intent and completion policy shared by existing task consumers."""
from contextlib import closing
import json
from pathlib import Path
import re
import sqlite3

IMPORTANT_UPDATE_INSTRUCTIONS = '''状态未变或仍未到可行动阶段时保持安静；只有完成、失败、实质变化、需要用户行动，
或用户明确要求周期性更新时才通知。定时触发本身不是通知理由。
最后必须给出非空的 <heartbeat><decision>NOTIFY 或 DONT_NOTIFY</decision>
<message>一句简短说明</message></heartbeat>。不要把“或”及备选项写入最终决定。
DONT_NOTIFY 时不在 XML 外输出正文、进度或评论；NOTIFY 时可在 XML 前给出简短结果。
这些格式要求不改变工具权限或审批规则。'''


def policy(config):
    value = config.get('notification_policy')
    if value not in (None, 'failed_runs_only'):
        raise ValueError('无效的自动化通知设置')
    if type(config.get('auto_archive', False)) is not bool or config.get('auto_archive') and config['mode'] == 'followup':
        raise ValueError('自动归档仅适用于独立运行的定时任务。')
    return {'kind': 'heartbeat' if config['mode'] == 'followup' else 'cron',
            'notification_policy': value, 'auto_archive': config.get('auto_archive', False),
            'execution_environment': config.get('execution_environment', 'local'),
            'local_environment': config.get('local_environment'),
            **({'important_updates': True} if config.get('reuse_chat') and config['mode'] == 'independent' else {})}


def completion(automation, status, text):
    """Source Vo/Ho/zS contract; ordinary task text is never an automation signal."""
    parsed = None
    if automation.get('kind') not in ('cron', 'heartbeat'):
        return None
    text = text if isinstance(text, str) else ''
    body = text.strip()
    padded = re.fullmatch(r'<!\[CDATA\[ ([\s\S]*) \]\]>', text)
    important_updates = automation['kind'] == 'heartbeat' or automation.get('important_updates') is True
    if important_updates and (padded[1] if padded else text).strip() == 'DONT_NOTIFY':
        parsed = {'decision': 'DONT_NOTIFY', 'visible_text': '', 'message': None}
    else:
        blocks = list(re.finditer(r'<heartbeat>[\s\S]*?</heartbeat>', body, re.I))
        visible = re.sub(r'```(?:xml)?\s*<heartbeat>[\s\S]*?</heartbeat>\s*```', '', body, flags=re.I)
        visible = re.sub(r'<heartbeat>[\s\S]*?</heartbeat>', '', visible, flags=re.I).strip()
        if blocks and visible != body:
            block = blocks[-1][0]
            decision = re.search(r'<decision>\s*(NOTIFY|DONT_NOTIFY)\s*</decision>', block, re.I)
            message = re.search(r'<message>\s*([\s\S]*?)\s*</message>', block, re.I)
            if decision:
                message = message[1].strip() if message else ''
                cdata = re.fullmatch(r'<!\[CDATA\[([\s\S]*)\]\]>', message)
                message = cdata[1].strip() if cdata else message
                parsed = {'decision': decision[1].upper(), 'visible_text': visible, 'message': message or None}
    decision = parsed['decision'] if parsed else None
    if decision is None and important_updates and status == 'completed' and not body:
        decision = 'DONT_NOTIFY'
    if automation.get('notification_policy') == 'failed_runs_only':
        decision = 'DONT_NOTIFY' if status == 'completed' else 'NOTIFY'
    return {**automation, 'decision': decision,
            'visible_text': parsed['visible_text'] if parsed else text,
            'message': parsed['message'] if parsed else None}


def modern_request(service, owner, request, automation):
    """Resolve only a not-yet-submitted request; caller atomically freezes it."""
    from .configuration_admission import parse_intent
    if parse_intent(request) is not None:
        return dict(request)
    context = service.chat_configuration_context(owner, request['provider'],
        request.get('project_id'), request.get('conversation_id'))
    kind = context.get('kind')
    if kind not in ('new', 'captured') or not context.get(
            'configuration_usable' if kind == 'new' else 'usable', False):
        raise ValueError('自动化目标配置尚未就绪，请核对聊天或项目配置后手动运行。')
    baseline = (context.get('chat_settings') or context.get('chat_configuration')
                if kind == 'captured' else context.get('chat_defaults'))
    if not isinstance(baseline, dict) or not baseline.get('revision'):
        raise ValueError('自动化缺少已验证的配置版本。')
    followup = automation.get('kind') == 'heartbeat'
    result = {**request, 'provider': context['provider'],
        'model_source': 'configuration' if followup else 'explicit',
        'reasoning_effort_source': 'configuration' if followup else 'explicit',
        'chat_defaults_revision': baseline['revision'],
        'permission_source': 'configuration' if followup else request.get('permission_source', 'explicit')}
    if followup:
        result.pop('model', None)
        result.pop('reasoning_effort', None)
    else:
        result.setdefault('reasoning_effort', None)
    parse_intent(result)
    return result


def run_metadata(service, owner, task):
    """Read existing owner-scoped run metadata without constructing a scheduler."""
    database = service.directory(owner) / 'tasks.sqlite'
    if not database.is_file():
        return None
    with closing(sqlite3.connect(Path(database).resolve().as_uri() + '?mode=ro', uri=True)) as db:
        db.row_factory = sqlite3.Row
        columns = {row['name'] for row in db.execute('PRAGMA table_info(schedule_runs)')}
        if 'automation' not in columns:
            return None
        key = task.get('idempotency_key', '')
        if not key and db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_metadata'").fetchone():
            metadata = db.execute('SELECT payload FROM task_metadata WHERE task_id=?', (task['id'],)).fetchone()
            key = json.loads(metadata[0]).get('idempotency_key', '') if metadata else ''
        run_id = key.removeprefix('schedule-') if key.startswith('schedule-') else ''
        row = db.execute('SELECT r.automation,r.schedule_id,r.source,s.config FROM schedule_runs r '
                         'LEFT JOIN schedules s ON s.id=r.schedule_id WHERE r.task_id=? OR '
                         '(r.id=? AND r.task_id IS NULL)', (task['id'], run_id)).fetchone()
    if row is None:
        return None
    config = json.loads(row['config'] or '{}')
    return {'kind': 'heartbeat' if config.get('mode') == 'followup' else 'cron',
            'schedule_id': row['schedule_id'], 'source': row['source'], 'name': config.get('name'),
            'rule': config.get('rule'), 'timezone': config.get('timezone'),
            **json.loads(row['automation'] or '{}')}


def snapshot_policy(service, owner, snapshot):
    task = snapshot['task']
    metadata = run_metadata(service, owner, task)
    return completion(metadata, task['status'], snapshot.get('text', '')) if metadata else None


def is_run_request(service, owner, request):
    key = request.get('idempotency_key', '')
    if not isinstance(key, str) or not key.startswith('schedule-'):
        return False
    database = service.directory(owner) / 'tasks.sqlite'
    if not database.is_file():
        return False
    with closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schedule_runs'").fetchone():
            return False
        row = db.execute('SELECT request FROM schedule_runs WHERE id=?', (key[9:],)).fetchone()
    return row is not None and json.loads(row[0]) == request


def project_reply(service, owner, task, snapshot, conversation, message):
    """Keep the raw provider result in the ledger; project the notification envelope."""
    automation = snapshot_policy(service, owner, {**snapshot, 'task': task})
    if automation is None:
        return False
    message['automation'] = automation
    message['content'] = automation['visible_text']
    if automation['kind'] == 'heartbeat':
        for item in conversation.get('messages', []):
            if item.get('id') == message.get('reply_to'):
                item['automation_trigger'] = 'heartbeat'
    return automation['decision'] == 'DONT_NOTIFY'
