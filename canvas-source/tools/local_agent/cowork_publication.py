"""Match the pinned Cowork input to confirmed native events before exposing media."""
import base64
import hashlib

from .cowork_projection import project_messages
from .cowork_snapshots import CoworkSnapshots
from .ledger import LedgerConflictError
from .session_import_journal import _path_key
from .session_import_messages import _EXTERNAL_TURN


def _native_messages(turns):
    messages=[];seen=set()
    for turn in turns:
        if not _EXTERNAL_TURN.fullmatch(turn.get('id','')):
            raise LedgerConflictError('Cowork 首次发布包含来源之外的回合。')
        if turn.get('status')!='completed' or not isinstance(turn.get('items'),list):
            raise LedgerConflictError('Cowork 原生回合尚未完成。')
        for item in turn['items']:
            key=(turn['id'],item.get('id'))
            if not isinstance(key[1],str) or not key[1] or key in seen:
                raise LedgerConflictError('Cowork 原生消息标识无效。')
            seen.add(key)
            if item.get('type')=='userMessage':
                texts=[];images=[]
                if not isinstance(item.get('content'),list):raise LedgerConflictError('Cowork 用户消息无法核对。')
                for block in item['content']:
                    if block.get('type')=='text' and isinstance(block.get('text'),str):texts.append(block['text'])
                    elif block.get('type')=='image' and isinstance(block.get('url'),str):images.append(block['url'])
                    else:raise LedgerConflictError('Cowork 原生消息含未封存的输入。')
                messages.append(('user','\n'.join(texts),images))
            elif item.get('type')=='agentMessage' and isinstance(item.get('text'),str):
                messages.append(('assistant',item['text'],[]))
            else:raise LedgerConflictError('Cowork 原生消息类型无法核对。')
    return messages


def confirmed_messages(service,owner,journal,op,snapshots,turns,*,created_at):
    scope=journal.batch_scope(op['request_id']);prep=op['preparation']
    if (type(snapshots) is not CoworkSnapshots or snapshots.sources.service is not service
            or snapshots.sources.device_id!=journal.device or scope['provider']!='claude-cowork'):
        raise LedgerConflictError('Cowork 发布来源不属于当前服务。')
    with snapshots.pin_existing(owner,op['id'],scope['grant_id']) as exact:
        proof=exact['proof']
        if (proof['source_id']!=op['source_key'] or proof['revision']!=op['revision']
                or hashlib.sha256(exact['contents']['input.json']).hexdigest()!=prep['source_sha256']
                or _path_key(exact['input_path'])!=prep['source_path']):
            raise LedgerConflictError('Cowork 成功回执对应的封存已改变。')
        expected=[]
        for message in exact['document']['messages']:
            texts=[b['text'] for b in message['content'] if b['type']=='text']
            images=['data:'+b['mime_type']+';base64,'+base64.b64encode(exact['contents'][b['path']]).decode('ascii')
                    for b in message['content'] if b['type']=='image' and message['role']=='user']
            if not texts and not images:continue
            expected.append((message['role'],'\n\n'.join(texts),images))
        if _native_messages(turns)!=expected:
            raise LedgerConflictError('Cowork 原生历史与封存的图文不符，尚未发布。')
        return project_messages(service,owner,op['cid'],snapshots,op['id'],scope['grant_id'],created_at=created_at)
