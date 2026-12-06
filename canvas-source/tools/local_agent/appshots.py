"""Project only the appshot permission of the current conversation host."""
import re

from .configuration_requirements import RequirementsUnavailable
from .remote_host_files import wsl_chat_guest as guest
from .remote_host_files.wsl_chat_tasks import current_selector, registered_target, same_target
from .remote_host_files.wsl_chat_transport import WslChatTransport


def permits(snapshot):
    if not isinstance(snapshot, dict) or 'requirements' not in snapshot:
        raise RequirementsUnavailable('无法读取应用快照策略。')
    raw = snapshot['requirements']
    if raw is None:
        return True
    if not isinstance(raw, dict) or raw.get('allowAppshots') is not None and type(raw['allowAppshots']) is not bool:
        raise RequirementsUnavailable('应用快照策略格式无效。')
    return raw.get('allowAppshots') is not False


def guest_permission(hosts, owner, descriptor, root):
    settings, authority = guest._describe(hosts, owner, descriptor, root)
    # Start the fixed guest provider without starting or resuming a conversation.
    config = dict(settings, action='start', scope_prefix=['appshot-policy', authority, settings['root']])
    stream = WslChatTransport(hosts, owner, descriptor, guest._bootstrap(config))
    try:
        guest._guest_status(stream)
        guest._initialize(stream)
        allowed = permits(stream.request('configRequirements/read', {}, timeout=10))
        stream.verify()
        return allowed
    finally:
        stream.close()


def policy(service, owner, data):
    if set(data) != {'conversation_id', 'target'}:
        raise ValueError('应用快照上下文无效。')
    cid, selector = data['conversation_id'], data['target']
    if not isinstance(cid, str) or cid and (not re.fullmatch('[0-9a-f]{32}', cid) or selector is not None):
        raise ValueError('请选择当前聊天的执行主机。')

    def bound():
        with service.conversation_lock:
            chat = service.n['load_conversation'](owner, cid)
            if not chat or chat.get('archived'):
                raise ValueError('当前聊天不可用。')
            return chat.get('wsl_target')

    selected = bound() if cid else None
    if selected:
        selector = current_selector(service, owner, selected)
    local = service.configuration_requirements(owner)
    allowed = permits(local)
    if allowed and selector is not None:
        hosts, descriptor, binding = registered_target(service.wsl_hosts, owner, selector)
        if cid and not same_target(selected, binding):
            raise ValueError('聊天的执行主机已改变。')
        allowed = guest_permission(hosts, owner, descriptor, binding['root'])
        if registered_target(service.wsl_hosts, owner, selector)[2] != binding:
            raise ValueError('WSL 工作目录已改变。')
    service.verify_configuration_requirements(local)
    if cid and bound() != selected:
        raise ValueError('聊天的执行主机已改变。')
    return {'allowed': allowed}
