(function(root){
    'use strict';
    const UNKNOWN = '上游返回了未识别的错误，尚无法确认具体原因。可复制错误诊断进一步核对。';
    const SECRET = /^(?:authorization|proxy-authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|token|secret|password|credential|signature|x-api-key)$/i;
    const DIAGNOSTIC = /^(?:error|errors|detail|message|msg|diagnostic|error_diagnostic|category|error_category|code|error_code|type|loc|param|field|http_status|status_code|status|data|id|task_id|remote_task_id|upstream_task_id|request_id|trace_id|canvas_task_id|provider_id|model|error_stage|submission_state|submission_unknown|failed_material|kind|index|name)$/i;
    function redact(value){
        return String(value ?? '')
            .replace(/\b(Bearer|Basic)\s+[^\s,;"'<>]+/gi, '$1 [已隐藏]')
            .replace(/\bsk-[a-z0-9_-]{6,}/gi, '[已隐藏]')
            .replace(/(["'](?:authorization|proxy-authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|token|secret|password|credential|signature|x-api-key)["']\s*:\s*)"(?:\\.|[^"\\])*"/gi, '$1"[已隐藏]"')
            .replace(/(["'](?:authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|token|secret|password|credential|signature)["']\s*:\s*)'(?:\\.|[^'\\])*'/gi, "$1'[已隐藏]'")
            .replace(/\b((?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|secret|password|authorization|credential|signature)\s*[:=]\s*)[^\s,;"'<>]+/gi, '$1[已隐藏]')
            .replace(/([?&](?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|secret|password|signature|x-amz-signature|x-amz-credential|x-amz-security-token)=)[^&#\s"'<>]*/gi, '$1[已隐藏]')
            .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[已隐藏]@')
            .replace(/(https?:\/\/[^\s?<>"']+)\?[^\s<>"']*/gi,'$1?[参数已隐藏]')
            .replace(/data:[^;,\s]+;base64,[a-z0-9+/=\s]+/gi,'[图片数据已省略]')
            .slice(0,12000);
    }
    function clean(value, seen=new Set()){
        if(typeof value === 'string') {
            if(/^[\[{]/.test(value.trim())) {try{return clean(JSON.parse(value),seen);} catch(_) {}}
            return redact(value);
        }
        if(value === null || typeof value !== 'object') return value;
        if(seen.has(value)) return '[循环引用]';
        seen.add(value);
        const result = Array.isArray(value) ? value.map(item=>clean(item,seen)) : Object.fromEntries(Object.entries(value).filter(([key])=>DIAGNOSTIC.test(key) || SECRET.test(key)).map(([key,item])=>[key,SECRET.test(key) ? '[已隐藏]' : clean(item,seen)]));
        seen.delete(value);
        return result;
    }
    function serialize(value){
        if(typeof value === 'string') {const result=clean(value);return typeof result === 'string' ? result : JSON.stringify(result,null,2);}
        if(value instanceof Error || (value?.message && !Object.keys(value).length)) return value.diagnostic ? serialize(value.diagnostic) : redact(value.message);
        try {return JSON.stringify(clean(value),null,2) || '';} catch(_) {return redact(String(value || ''));}
    }
    function unpack(value, depth=0){
        if(depth > 8 || value == null) return {message:''};
        if(typeof value === 'string'){
            const text=value.trim();
            if(/^[\[{]/.test(text)) {try{return unpack(JSON.parse(text),depth+1);}catch(_) {}}
            return {message:text};
        }
        if(Array.isArray(value)) return {message:value.map(item=>unpack(item,depth+1).message).filter(Boolean).join('\n')};
        if(typeof value !== 'object') return {message:String(value)};
        const nested = value.error ?? value.detail ?? ((value.data && typeof value.data === 'object' && (value.data.error || value.data.status === 'failed')) ? value.data : null) ?? value.message ?? value.msg ?? value.data ?? '';
        const inner = unpack(nested,depth+1);
        return {...inner,
            category:value.error_category || value.category || inner.category || '',
            code:inner.code || value.error_code || value.code || '',
            http_status:value.http_status || value.status_code || inner.http_status,
            diagnostic:value.error_diagnostic || value.diagnostic || inner.diagnostic || '',
        };
    }
    function describe(value, fallback=''){
        const info=unpack(value);
        const text=redact(info.message || '').trim();
        const diagnostic=redact(serialize(value));
        // Old task records kept the native HTTP status only in error_diagnostic.
        const oldSizeError = /^上游返回了?未识别的错误/.test(text) &&
            /\bunexpected status 413\b/i.test(info.diagnostic || '');
        if(oldSizeError || Number(info.http_status) === 413 || /^(?:unexpected status |HTTP )?413 Payload Too Large\b/i.test(text)) {
            const message = oldSizeError || !/[\u3400-\u9fff]/.test(text) || /413 Payload Too Large/i.test(text)
                ? '请求内容超过大小上限。请减少单次发送的内容，或分批查看图片。' : text;
            return {message,category:'request_too_large',diagnostic:info.diagnostic ? redact(serialize(info.diagnostic)) : diagnostic};
        }
        const evidence=`${info.code || ''} ${text}`.toLowerCase();
        const http=Number(info.http_status) || (/^[45]\d\d$/.test(String(info.code)) ? Number(info.code) : 0) || Number((text.match(/\b(?:http(?:\s+status)?|status(?:\s+code)?)\s*[:=]?\s*(401|403|429|50[0234])\b/i)||[])[1]);
        let category='unknown', message='';
        if(/copyright (?:restrictions?|violation)|copyright[_-](?:violation|infringement)|infringes? (?:on )?copyright/.test(evidence)){
            category='content_safety';message='上游因版权限制拒绝了请求，请核对输入内容和相关授权。';
        } else if(/the generated content was filtered by the safety system/i.test(text)){
            category='content_safety';message='生成结果被上游内容安全系统过滤，上游未提供更具体原因。';
        } else if(/your prompt or input was rejected by the content safety system/i.test(text)
            || /content[_ -]policy[_ -]violation|safety[_ -](?:violation|rejection)|moderation[_ -](?:blocked|rejected)|blocked by.*content policy/.test(evidence)){
            category='content_safety'; message='上游内容安全系统拒绝了提示词或输入内容，未提供更具体的原因。';
        } else if(/insufficient[_ -](?:quota|credits|balance)|quota exceeded|insufficient funds/.test(evidence)){
            category='quota';message='上游返回额度或余额不足，请核对接口账户。';
        } else if(http===401 || /invalid[_ -]api[_ -]key|unauthorized|authentication (?:failed|required)|incorrect api key/.test(evidence)){
            category='authentication';message='上游身份验证失败，请检查 API 密钥是否正确、有效。';
        } else if(http===403 || /permission denied|access denied|forbidden/.test(evidence)){
            category='permission';message='上游拒绝访问，请核对接口账户权限。';
        } else if(http===429 || /rate[_ -]?limit|too many requests/.test(evidence)){
            category='rate_limit';message='上游请求频率受限，请稍后重试。';
        } else if(/failed to fetch|networkerror|load failed|err_connection_refused|err_connection_reset|connection (?:refused|reset)|server disconnected|protocolerror|connecterror|readerror|writeerror/.test(evidence)){
            category='connection';message='连接服务失败，具体原因尚未确认。请检查连接并核对任务状态，避免重复提交。';
        } else if(/timed?\s*out|timeout/.test(evidence)){
            category='timeout';message='请求等待超时，尚不能据此确认生成是否失败，请先核对任务状态。';
        } else if([500,502,503,504].includes(http)){
            category='upstream';message='上游服务返回错误，请核对服务状态和原始诊断。';
        }
        // Preserve factual Chinese errors, including backend explanations. Never invent a translation.
        const chinese = /[\u3400-\u9fff]/.test(info.message || '');
        const englishReason = /your prompt or input|the generated content was filtered by the safety system|content[_ -]policy|safety[_ -](?:violation|rejection)|copyright|insufficient|quota exceeded|unauthorized|forbidden|permission denied|access denied|invalid[_ -]api|authentication|too many requests|rate[_ -]?limit|failed to fetch|networkerror|load failed|err_connection|connection (?:refused|reset)|server disconnected|protocolerror|connecterror|readerror|writeerror|timed?\s*out|timeout/i.test(text);
        const remaining = text.replace(/https?:\/\/\S+|`[^`]*`|[A-Za-z0-9]+(?:[-_./:][A-Za-z0-9]+)+/g,'').replace(/\b(?:GPT|Image|API|Key|HTTP|PNG|JPEG|JPG|WebP|px|nano|banana|Seedream|Flare|Sunburst|EXT|size|width|height|quality|model|KiB|MiB|GiB)\b/gi,'');
        if(chinese && !englishReason && !/[A-Za-z]{3,}/.test(remaining)) message=text;
        if(!message) message=text ? UNKNOWN : (/[\u3400-\u9fff]/.test(fallback) ? redact(fallback) : '请求失败，上游未返回具体错误原因。');
        const prefix=chinese && text.match(/^([^A-Za-z\n]+?[：:])\s*/);
        if(prefix && message !== text) message=prefix[1] + message;
        return {message,category:info.category || category,diagnostic:info.diagnostic ? redact(serialize(info.diagnostic)) : diagnostic};
    }
    function error(value, fallback, status){
        const input = status ? {...(typeof value === 'object' && value || {detail:value}),http_status:status} : value;
        const info=describe(input,fallback), result=new Error(info.message);
        result.category=info.category;result.diagnostic=redact(serialize(input));
        if(status) result.status=status;
        return result;
    }
    async function copy(value){
        const text=redact(serialize(value));
        try {await root.navigator.clipboard.writeText(text);return true;} catch(_) {}
        if(!root.document?.body || !root.document.execCommand) return false;
        const input=root.document.createElement('textarea');input.value=text;
        input.style.cssText='position:fixed;opacity:0;pointer-events:none';root.document.body.appendChild(input);
        try {input.select();return root.document.execCommand('copy');} catch(_) {return false;} finally {input.remove();}
    }
    const api={describe, message:(value,fallback)=>describe(value,fallback).message,
        diagnostic:value=>redact(serialize(value)), redact, error, copy};
    root.WorkbenchErrors=api;
    if(typeof module === 'object' && module.exports) module.exports=api;
})(typeof window !== 'undefined' ? window : globalThis);
