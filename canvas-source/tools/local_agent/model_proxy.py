"""Local authenticated transport for APIMart models, bound to the configured origin."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import logging
import secrets
from urllib.parse import quote, urlsplit

import httpx
from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse

CHAT_MODELS = frozenset({'claude-haiku-5-5', 'claude-sonnet-5-5'})
APIMART_HOSTS = frozenset({'api.aiuxu.com', 'api.apimart.ai'})
MAX_MODEL_REQUEST_BYTES = 128 * 1024 * 1024  # Bounded native history accepted for projection.
MAX_UPSTREAM_REQUEST_BYTES = 64 * 1024 * 1024


def route_id(base):
    return hashlib.sha256(base.encode('utf-8')).hexdigest()[:24]


def routed_provider(provider, resolved, port):
    base = resolved['base_url']
    if provider != 'promo890' or urlsplit(base).hostname not in APIMART_HOSTS:
        return resolved
    return {**resolved, 'upstream_base_url': base,
            'base_url': f'http://127.0.0.1:{int(port)}/api/local-agent/model-proxy/{quote(provider, safe="")}/{route_id(base)}/v1'}


def captured_provider(resolved, captured_base):
    # An existing conversation keeps its direct transport; new ones capture the
    # proxy and the upstream-origin digest. Neither can hide an origin change.
    if resolved.get('upstream_base_url') == captured_base:
        return {**resolved, 'base_url': captured_base}
    return resolved


def transport_environment(environment, base_url):
    target = urlsplit(base_url)
    if target.hostname != '127.0.0.1' or not target.path.startswith('/api/local-agent/model-proxy/'):
        return environment
    result = dict(environment)
    bypass = []
    for key in list(result):
        if key.upper() == 'NO_PROXY':
            bypass.extend(item.strip() for item in result.pop(key).split(',') if item.strip())
    result['NO_PROXY'] = ','.join(dict.fromkeys([*bypass, '127.0.0.1', 'localhost', '::1']))
    return result


def project_gpt_history(payload):
    """Project known foreign item metadata without mutating the saved history."""
    model, items = payload.get('model'), payload.get('input')
    if not isinstance(model, str) or not model.startswith('gpt-') or not isinstance(items, list) or payload.get('previous_response_id'):
        return payload
    projected, removed_ids = [], set()
    for item in items:
        identifier = item.get('id') if isinstance(item, dict) else None
        if isinstance(identifier, str):
            if item.get('type') == 'reasoning' and identifier.startswith(('msg_', 'rs_chat')) and not item.get('encrypted_content'):
                removed_ids.add(identifier)
                continue
            if item.get('type') == 'function_call' and identifier.startswith('msg_'):
                removed_ids.add(identifier)
                item = {key: value for key, value in item.items() if key != 'id'}
        projected.append(item)
    if not removed_ids:
        return payload
    if any(isinstance(item, dict) and item.get('type') == 'item_reference' and item.get('id') in removed_ids for item in items):
        raise ValueError('跨模型历史包含无法迁移的内部项目引用。')
    return {**payload, 'input': projected}


async def _while_connected(request, operation):
    task = asyncio.create_task(operation)
    stopped = False
    async def disconnected():
        while not stopped and not await request.is_disconnected():
            await asyncio.sleep(.25)
    watcher = asyncio.create_task(disconnected())
    try:
        await asyncio.wait({task, watcher}, return_when=asyncio.FIRST_COMPLETED)
        if task.done():
            return task.result()
        raise asyncio.CancelledError()
    finally:
        stopped = True
        task.cancel()
        watcher.cancel()
        await asyncio.gather(task, watcher, return_exceptions=True)


def _review_preview(url):
    """Reduce only the wire copy of a tool image, at its original pixel dimensions."""
    from PIL import Image

    if not isinstance(url, str) or not url.startswith(('data:image/png;base64,', 'data:image/jpeg;base64,')):
        return None
    try:
        with Image.open(io.BytesIO(base64.b64decode(url.split(',', 1)[1], validate=True))) as source:
            if source.width * source.height > 16_000_000 or getattr(source, 'is_animated', False):
                return None
            out = io.BytesIO()
            metadata = {k: source.info[k] for k in ('exif', 'icc_profile') if source.info.get(k)}
            if source.mode in ('RGB', 'L') and 'transparency' not in source.info:
                source.save(out, 'JPEG', quality=94, subsampling=0, **metadata)
                mime = 'image/jpeg'
            elif source.mode in ('P', 'RGBA', 'LA', 'L', 'RGB'):
                source.convert('RGBA').save(out, 'WEBP', quality=94, method=0, **metadata)
                mime = 'image/webp'
            else:
                return None
        preview = f'data:{mime};base64,' + base64.b64encode(out.getvalue()).decode('ascii')
        return preview if len(preview) < len(url) else None
    except (OSError, ValueError, Image.DecompressionBombError):
        return None


def _fit_review_history(payload, size):
    # Oldest tool observations first. Keep current user attachments byte-for-byte,
    # all call/output associations, descriptions and order, and the native rollout.
    items = payload.get('input')
    if isinstance(items, list):
        for item in items:
            if not isinstance(item, dict) or item.get('type') not in ('function_call_output', 'custom_tool_call_output'):
                continue
            parts = item.get('output')
            if not isinstance(parts, list):
                continue
            for part in parts:
                if not isinstance(part, dict) or part.get('type') != 'input_image':
                    continue
                url = part.get('image_url')
                preview = _review_preview(url)
                if preview:
                    part['image_url'] = preview
                    size -= len(url) - len(preview)
                    if size <= MAX_UPSTREAM_REQUEST_BYTES:
                        raw = json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
                        if len(raw) <= MAX_UPSTREAM_REQUEST_BYTES:
                            return raw
                        size = len(raw)
    raise HTTPException(413, '模型请求仍超过转发大小上限。可分批发送附件或分批回看图片。')


def install_model_proxy(app, service):
    @app.post('/api/local-agent/model-proxy/{provider}/{identity}/v1/{endpoint:path}')
    async def model_proxy(provider: str, identity: str, endpoint: str, request: Request):
        if (not request.client or request.client.host not in {'127.0.0.1', '::1'}
                or request.url.hostname not in {'localhost', '127.0.0.1', '::1'}
                or request.headers.get('origin') or request.headers.get('sec-fetch-site')
                or request.query_params):
            raise HTTPException(403, '模型转接仅供本机执行器使用。')
        if provider != 'promo890' or endpoint not in {'responses', 'responses/compact', 'responses/lite'}:
            raise HTTPException(404, '模型转接路径不可用。')
        base, headers, _ = service.n['resolve_chat_provider'](provider, '', '')
        if urlsplit(base).hostname not in APIMART_HOSTS or not secrets.compare_digest(identity, route_id(base)):
            raise HTTPException(409, '模型平台地址已改变，请在新聊天中重新选择。')
        expected = headers.get('Authorization', '')
        if not expected or not secrets.compare_digest(request.headers.get('authorization', ''), expected):
            raise HTTPException(401, '模型平台凭据已更新，请重新发送。')
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > MAX_MODEL_REQUEST_BYTES:
                raise HTTPException(413, '模型请求超过本地接收大小上限。')
            raw.extend(chunk)
        try:
            large = len(raw) > MAX_UPSTREAM_REQUEST_BYTES
            payload = await asyncio.to_thread(json.loads, raw) if large else json.loads(raw)
            if not isinstance(payload, dict):
                raise ValueError()
        except ValueError:
            raise HTTPException(400, '模型请求格式无效。') from None
        try:
            projected = project_gpt_history(payload)
        except ValueError as error:
            raise HTTPException(400, str(error)) from None
        if large:
            size = len(raw)
            del raw
            payload = projected
            raw = await asyncio.to_thread(_fit_review_history, payload, size)
        elif projected is not payload:
            payload = projected
            raw = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        else:
            raw = bytes(raw)
        adapted = payload.get('model') in CHAT_MODELS
        if adapted:
            from .chat_completions_adapter import AdapterError, to_chat_completions, from_chat_completions, iter_responses_sse
            if endpoint != 'responses':
                raise HTTPException(400, '此模型不支持该 Responses 扩展接口。')
            try:
                upstream = to_chat_completions(payload)
            except AdapterError as error:
                kinds = {kind: sum(isinstance(t, dict) and t.get('type') == kind for t in payload.get('tools', []))
                         for kind in ('function', 'namespace', 'custom', 'web_search', 'tool_search')}
                logging.getLogger(__name__).warning('Model adapter rejected request: %s; tool kinds=%s', error, kinds)
                raise HTTPException(400, str(error)) from None
            raw = json.dumps(upstream, ensure_ascii=False).encode('utf-8')
            endpoint = 'chat/completions'
        if len(raw) > MAX_UPSTREAM_REQUEST_BYTES:
            raise HTTPException(413, '模型请求超过转发大小上限。')
        forwarded = {**headers, 'Accept-Encoding': 'identity'}
        for name, value in request.headers.items():
            if name in ('openai-beta', 'openai-version') or name.startswith(('x-openai-', 'x-codex-')):
                forwarded[name] = value
        bypass = service.n['should_bypass_env_proxy'](base_url=base)
        client = httpx.AsyncClient(timeout=httpx.Timeout(90, connect=15), trust_env=not bypass, follow_redirects=False)
        try:
            try:
                result = await _while_connected(request, client.send(client.build_request('POST', base + '/' + endpoint, headers=forwarded, content=raw), stream=True))
            except (httpx.ConnectError, httpx.ConnectTimeout):
                # Retry only before a connection is established; never replay a
                # submitted generation after a read error or upstream failure.
                if bypass:
                    raise
                await client.aclose()
                client = httpx.AsyncClient(timeout=httpx.Timeout(90, connect=15), trust_env=False, follow_redirects=False)
                result = await _while_connected(request, client.send(client.build_request('POST', base + '/' + endpoint, headers=forwarded, content=raw), stream=True))
        except httpx.HTTPError:
            await client.aclose()
            raise HTTPException(502, '模型接口连接失败，请稍后重试。') from None
        except BaseException:
            await client.aclose()
            raise

        async def close():
            await result.aclose()
            await client.aclose()

        if not adapted:
            async def stream():
                try:
                    async for chunk in result.aiter_raw():
                        yield chunk
                finally:
                    await close()
            return StreamingResponse(stream(), status_code=result.status_code,
                media_type=result.headers.get('content-type', 'application/json'),
                headers={'Cache-Control': 'no-store', **{name: result.headers[name] for name in
                    ('content-encoding', 'retry-after', 'x-request-id') if name in result.headers}})
        try:
            await _while_connected(request, result.aread())
            if result.is_error:
                return JSONResponse({'error': {'message': '模型接口返回错误，请稍后重试。',
                                               'type': 'upstream_error', 'code': str(result.status_code)}}, status_code=result.status_code)
            try:
                completion = result.json()
                completion.setdefault('model', payload['model'])
                response = from_chat_completions(completion)
            except (AdapterError, ValueError):
                raise HTTPException(502, '模型接口返回了不支持的结果格式。') from None
            if payload.get('stream') is True:
                return StreamingResponse(iter_responses_sse(response), media_type='text/event-stream', headers={'Cache-Control': 'no-store'})
            return JSONResponse(response, headers={'Cache-Control': 'no-store'})
        finally:
            await close()
