"""Retire one recovered user side only after its exact durable resources close."""
from copy import deepcopy
import threading

from .configuration_bundle import BundleReference
from .ledger import LedgerConflictError
from .owner_process_lease import store
from .side_conversation_capsule import validate_proof
from .side_conversation_policy import USER_SIDE_PURPOSES
from .skill_roots import SkillRoots

_LOCK = threading.RLock()


def discard_recovered(service, user, row, journal):
    """Internal journal row only; no native launch, replay, or browser-supplied proof."""
    with _LOCK:
        current = journal.read(row['id'])
        data, identity = current['data'], current['id']
        directory, scope = SkillRoots(service)._owner(user)
        lease_store = store(directory)
        try:
            reference = BundleReference(**data['reference'])
            lease = lease_store.read(data['proof']['lease_id'])
            if lease['kind'] not in USER_SIDE_PURPOSES:
                raise ValueError()
            side = lease['private_capsules']['side']
            proof = validate_proof(data['proof'], reference=reference, owner_scope=scope,
                accepted_cwd=side['creation']['accepted_cwd'], purpose=lease['kind'], retired_delete=True)
            cid = data['conversation_id']
            if (side['binding']['proof'] != proof or proof['operation_id'] != identity or proof['conversation_id'] != cid
                    or data['source_scope']['conversation_id'] != cid
                    or data['session']['source']['conversation_id'] != cid
                    or data['session']['context_kind'] != 'native_fork'):
                raise ValueError()
            for name in ('operation_id', 'owner_instance_id', 'generation', 'lease_id', 'source_thread_id'):
                if name in data['owner'] and data['owner'][name] != proof[name]:
                    raise ValueError()
        except (KeyError, TypeError, ValueError):
            raise LedgerConflictError('缺少完整的原侧边聊天归属证明，继续保留占用。') from None
        if any(lease[name] != proof[name] for name in
                ('lease_id', 'conversation_id', 'operation_id', 'owner_instance_id')):
            raise LedgerConflictError('原侧边聊天与进程租约不一致，继续保留占用。')
        if current['retired']:
            if data['owner']['state'] != 'discarded' or data['owner']['phase'] != 'retired' or lease['phase'] != 'released':
                raise LedgerConflictError('原侧边聊天的关闭结果尚未确认。')
        request_id = 'discard:' + identity
        request = {'kind': 'discard_recovered', 'conversation_id': cid, 'operation_id': identity,
                   'lease_id': proof['lease_id'], 'owner_instance_id': proof['owner_instance_id']}
        if current['retired'] and data.get('recovered_discard_request_id') != request_id:
            return current
        namespace = {} if lease['kind'] == 'user_side_chat' else {'lease_id': proof['lease_id']}
        effect, fresh = journal.reserve_recovered_discard(identity, request, **namespace)
        if not fresh and effect['state'] == 'acknowledged':
            if not current['retired']:
                raise LedgerConflictError('原侧边聊天的关闭回执与状态不一致。')
            return current
        if not current['retired']:
            release_owner = getattr(service.manager(user), 'release_recovered_owner', None)
            if not callable(release_owner):
                raise LedgerConflictError('当前组件无法核对原侧边聊天占用。')
            lease_store.release_recovered(proof['lease_id'], conversation_id=cid, operation_id=identity,
                owner_instance_id=proof['owner_instance_id'], proof=proof)
            release_owner(cid, identity, proof['lease_id'])
            state = deepcopy(data)
            state['owner'] = {**state['owner'], 'state': 'discarded', 'phase': 'retired'}
            state['recovered_discard_request_id'] = request_id
            state['message'] = None
            current = journal.update(identity, current['revision'], state, retired=True)
        journal.finish_recovered_discard(identity, {'state': 'discarded'}, **namespace)
        return current
