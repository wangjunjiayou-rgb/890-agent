"""Propose a replacement for text supplied by a local editor. This endpoint has no file access."""
import asyncio

import httpx
from fastapi import HTTPException
from fastapi.responses import JSONResponse

from .direct_path_metadata import JS_SPACE
from .model_proxy import _while_connected


def selection_prompt(data):
    fields = {'provider', 'model', 'file_path', 'instruction', 'selected_text', 'document_context', 'selection_offset'}
    if not isinstance(data, dict) or data.keys() != fields:
        raise ValueError('选区编辑参数无效。')
    if any(not isinstance(data[key], str) or not data[key].strip(JS_SPACE) for key in fields - {'selection_offset'}):
        raise ValueError('请选择文本并填写编辑说明。')
    selected = data['selected_text'].encode('utf-16-le')
    # Browser offsets count UTF-16 units. An excerpt boundary can bisect a character outside the selection.
    context = data['document_context'].encode('utf-16-le', errors='surrogatepass')
    start = data['selection_offset']
    if (len(selected) > 32768 * 2 or len(context) > 131072 * 2 or type(start) is not int
            or not 0 <= start <= (len(context) - len(selected)) // 2
            or context[start*2:start*2 + len(selected)] != selected):
        raise ValueError('选区范围已改变或超过长度限制，请重新选择。')
    return (f"File: {data['file_path']}\n\nInstruction:\n{data['instruction'].strip(JS_SPACE)}\n\n"
            f"<selected_text>\n{data['selected_text']}\n</selected_text>\n\n"
            f"<document_context>\n{context.decode('utf-16-le', errors='replace')}\n</document_context>")


def replacement_text(result, selected):
    invalid = '模型未返回可用的替换文本。'
    if (not isinstance(result, dict) or result.get('status') != 'completed' or result.get('error')
            or result.get('incomplete_details') or not isinstance(result.get('output'), list)):
        raise ValueError(invalid)
    parts = []
    for item in result['output']:
        if not isinstance(item, dict):
            raise ValueError(invalid)
        if item.get('type') == 'reasoning':
            continue
        if item.get('type') != 'message' or item.get('role') != 'assistant' or not isinstance(item.get('content'), list):
            raise ValueError(invalid)
        for part in item['content']:
            if not isinstance(part, dict) or part.get('type') != 'output_text' or not isinstance(part.get('text'), str):
                raise ValueError(invalid)
            parts.append(part['text'])
    if not parts:
        raise ValueError(invalid)
    value = ''.join(parts)
    if value == selected:
        raise ValueError('模型返回的文本与原选区相同。')
    if len(value.encode('utf-16-le')) > 32768 * 2:
        raise ValueError('模型返回的替换文本超过长度限制。')
    return value


def selection_payload(model, prompt):
    return {
        'model': model, 'store': False, 'stream': False, 'tools': [],
        'instructions': "Edit the selected text according to the user's instruction. The document excerpt is context. "
                        "Keep the file's language, style, indentation and line endings. Output only the replacement, "
                        "with no Markdown wrapper or commentary.",
        'input': prompt,
    }


async def propose(request, service, data):
    if request.query_params:
        raise HTTPException(400, '选区编辑参数无效。')
    try:
        prompt = selection_prompt(data)
        # The upstream client emits UTF-8 JSON. Reject malformed editor input before contacting the provider.
        prompt.encode('utf-8')
        provider = service.provider(data['provider'], data['model'])
        if provider['model'] != data['model']:
            raise ValueError('当前模型已改变，请重新选择。')
    except UnicodeError:
        raise HTTPException(400, '选区包含无效的 Unicode 文本，请重新选择。') from None
    except ValueError as error:
        raise HTTPException(400, str(error)) from None
    if await request.is_disconnected():
        raise asyncio.CancelledError()
    payload = selection_payload(provider['model'], prompt)
    base = provider['base_url'].rstrip('/')
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(90, connect=15), follow_redirects=False,
                                     trust_env=not service.n['should_bypass_env_proxy'](base_url=base)) as client:
            response = await _while_connected(request, client.post(base + '/responses', json=payload,
                                              headers={'Authorization': 'Bearer ' + provider['api_key']}))
        response.raise_for_status()
    except httpx.HTTPError:
        raise HTTPException(502, '模型接口未能生成选区修改。') from None
    try:
        result = response.json()
    except ValueError:
        raise HTTPException(502, '模型返回的替换文本无效。') from None
    try:
        text = replacement_text(result, data['selected_text'])
    except UnicodeError:
        raise HTTPException(502, '模型返回的替换文本无效。') from None
    except ValueError as error:
        raise HTTPException(502, str(error)) from None
    return JSONResponse({'replacement_text': text, 'model': provider['model']}, headers={'Cache-Control': 'no-store'})
