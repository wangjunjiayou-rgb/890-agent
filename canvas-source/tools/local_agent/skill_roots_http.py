"""Skill-location management shares the authenticated local-agent boundary."""
from __future__ import annotations

import asyncio

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

from .skill_roots import SkillRoots


def install_skill_root_routes(router, service, user, body, converted, picker):
    roots = getattr(service, 'skill_roots', None)
    if roots is None:
        roots = SkillRoots(service)
        service.skill_roots = roots

    async def payload(request, fields):
        if request.query_params:
            raise HTTPException(400, '技能目录请求不接受查询参数。')
        value = await body(request)
        if set(value) != set(fields):
            raise HTTPException(400, '技能目录请求参数无效。')
        return value

    async def run(method, *args):
        try:
            value = await asyncio.to_thread(method, *args)
            return JSONResponse(value, headers={'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'})
        except Exception as error:
            raise converted(error) from None

    @router.get('/skills/locations')
    async def locations(request: Request):
        owner = user(request)
        if request.query_params:
            raise HTTPException(400, '技能目录请求不接受查询参数。')
        return await run(roots.snapshot, owner)

    @router.post('/skills/locations/select')
    async def select(request: Request):
        owner = user(request)
        data = await payload(request, ('role',))
        return await run(roots.select, owner, data['role'], picker)

    @router.post('/skills/locations')
    async def bind(request: Request):
        owner = user(request)
        data = await payload(request, ('selection_id', 'revision'))
        return await run(roots.bind, owner, data['selection_id'], data['revision'])

    @router.post('/skills/locations/project')
    async def project(request: Request):
        owner = user(request)
        data = await payload(request, ('role', 'project_id', 'path', 'revision'))
        return await run(roots.bind_project, owner, data['role'], data['project_id'], data['path'], data['revision'])

    @router.delete('/skills/locations/{binding_id}')
    async def remove(request: Request, binding_id: str):
        owner = user(request)
        data = await payload(request, ('revision',))
        return await run(roots.remove, owner, binding_id, data['revision'])
