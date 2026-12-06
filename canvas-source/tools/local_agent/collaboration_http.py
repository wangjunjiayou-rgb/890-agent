"""No raw native method, owner-home, cwd, child input or free configuration API."""
from fastapi import Request


def install_routes(router, service, bound_request, terminal_body):
    prefix = '/conversations/{conversation_id}/collaboration'

    def snapshot(user, cid, child_id=None):
        manager = service.manager(user)
        if getattr(manager, 'collaboration', None) is not None:
            return manager.collaboration.snapshot(cid, child_id=child_id)
        from .collaboration_history import snapshot as read_history
        return read_history(service, user, cid, child_id)

    def controls(user):
        from .workspace import WorkspaceConflict
        owner = getattr(service.manager(user), 'collaboration', None)
        if owner is None:
            raise WorkspaceConflict('主动多智能体执行不可用。')
        return owner

    def interrupt(user, cid, data, child_id=None):
        return controls(user).interrupt(cid, data, child_id=child_id)

    def answer(user, cid, child_id, data):
        return controls(user).answer(cid, child_id, data)

    def effect(user, cid, operation_id):
        return controls(user).effect(cid, operation_id)

    @router.get(prefix + '/effects/{operation_id}')
    async def operation(request: Request, conversation_id: str, operation_id: str):
        return await bound_request(request, conversation_id, effect, operation_id)

    @router.get(prefix)
    async def overview(request: Request, conversation_id: str):
        return await bound_request(request, conversation_id, snapshot)

    @router.get(prefix + '/children/{child_id}')
    async def detail(request: Request, conversation_id: str, child_id: str):
        return await bound_request(request, conversation_id, snapshot, child_id)

    @router.post(prefix + '/interrupt')
    async def stop(request: Request, conversation_id: str):
        fields = ('operation_id', 'expected_root_turn_id')
        data = await terminal_body(request, fields, fields)
        return await bound_request(request, conversation_id, interrupt, data)

    @router.post(prefix + '/children/{child_id}/interrupt')
    async def stop_child(request: Request, conversation_id: str, child_id: str):
        fields = ('operation_id', 'expected_turn_id')
        data = await terminal_body(request, fields, fields)
        return await bound_request(request, conversation_id, interrupt, data, child_id)

    @router.post(prefix + '/children/{child_id}/answers')
    async def respond(request: Request, conversation_id: str, child_id: str):
        data = await terminal_body(request, ('operation_id', 'request_id', 'turn_id', 'decision', 'answers'),
                                   ('operation_id', 'request_id', 'turn_id'))
        return await bound_request(request, conversation_id, answer, child_id, data)
