(function(root,factory){
    'use strict';
    if(typeof module==='object' && module.exports)module.exports=factory();
    else root.AgentChatConfiguration=factory();
})(typeof window!=='undefined'?window:globalThis,function(){
    'use strict';
    const clone=value=>value==null?value:JSON.parse(JSON.stringify(value));
    const hash=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
    const text=value=>typeof value==='string' && !!value.trim() && !/[\x00-\x1f\x7f]/.test(value);
    const sources=['configuration','explicit'],keys=['model_source','reasoning_effort_source','chat_defaults_revision'];
    const modern=value=>!!value && keys.some(key=>Object.hasOwn(value,key));
    function request(value){
        if(!modern(value))return null;
        if(!keys.every(key=>Object.hasOwn(value,key)) || !sources.includes(value.model_source) || !sources.includes(value.reasoning_effort_source) || !hash(value.chat_defaults_revision) || !text(value.model) || !(value.reasoning_effort===null || text(value.reasoning_effort)))throw new Error('聊天设置草稿不完整，请重新选择模型和思考强度。');
        return {model:value.model,reasoning_effort:value.reasoning_effort,model_source:value.model_source,reasoning_effort_source:value.reasoning_effort_source,chat_defaults_revision:value.chat_defaults_revision,...(text(value.provider)?{provider:value.provider}:{})};
    }
    function baseline(value){
        if(!value || value.version!==1 || !text(value.model) || !(value.reasoning_effort===null || text(value.reasoning_effort)) || !sources.includes(value.model_source) || !sources.includes(value.reasoning_effort_source) || !hash(value.revision) || !hash(value.configuration_revision) || !hash(value.bundle_fingerprint) || !(value.profile===null || text(value.profile)))throw new Error('聊天配置来源未能确认，请重新读取。');
        if(Object.hasOwn(value,'accepted_order')){
            if(!Number.isSafeInteger(value.accepted_order) || value.accepted_order<1 || value.state==='prepared')throw new Error('聊天设置受理顺序无效。');
        }else if(value.state!=='prepared')throw new Error('待执行聊天设置未能确认。');
        return clone(value);
    }
    function newer(current,incoming){
        const next=baseline(incoming);if(!current)return next;
        if(current.bundle_fingerprint!==next.bundle_fingerprint || current.configuration_revision!==next.configuration_revision || current.profile!==next.profile)throw new Error('聊天配置包身份已改变，请重新打开聊天。');
        if(current.accepted_order && (!next.accepted_order || next.accepted_order<current.accepted_order))return current;
        if(current.accepted_order===next.accepted_order && current.revision!==next.revision)throw new Error('聊天设置版本冲突，请重新读取。');
        return next;
    }
    function validate(value){
        if(!value || value.projection!==true || !['new','captured','legacy'].includes(value.kind))throw new Error('聊天配置读取结果未能确认。');
        if(value.kind==='legacy')return clone(value);
        if(!text(value.provider) || typeof value.usable!=='boolean' || !Array.isArray(value.models) || !value.selection || !text(value.selection.model) || !(value.selection.reasoning_effort===null || text(value.selection.reasoning_effort)))throw new Error('聊天模型列表未能确认。');
        const seen=new Set();
        for(const row of value.models){
            if(!row || !text(row.id) || seen.has(row.id) || !text(row.label) || !['list','hide'].includes(row.visibility) || !Array.isArray(row.reasoning_efforts) || row.reasoning_efforts.some(item=>!text(item)) || !(row.default_reasoning_effort===null || row.reasoning_efforts.includes(row.default_reasoning_effort)))throw new Error('聊天模型能力未能确认。');
            seen.add(row.id);
        }
        if(value.kind==='new'){
            if(!hash(value.chat_defaults?.revision) || value.user_scope?.id!=='user' || typeof value.user_scope.version!=='string' || typeof value.user_scope.writable!=='boolean' || typeof value.configuration_usable!=='boolean' || typeof value.selection_usable!=='boolean')throw new Error('新聊天默认配置版本未能确认。');
        }else{
            const selected=baseline(value.chat_settings || value.chat_configuration);
            if(selected.model!==value.selection.model || selected.reasoning_effort!==value.selection.reasoning_effort)throw new Error('聊天设置和模型来源不一致。');
        }
        return clone(value);
    }
    function create(){
        let context=null,draft=null,frozen=false;
        const selectedBaseline=()=>context?.chat_settings || context?.chat_configuration;
        const revision=()=>context?.kind==='new'?context.chat_defaults.revision:selectedBaseline()?.revision;
        function read(){
            if(draft && (frozen || !context))return clone(draft);
            if(!context || context.kind==='legacy')return null;
            return {model:draft?.model_source==='explicit'?draft.model:context.selection.model,
                reasoning_effort:draft?.reasoning_effort_source==='explicit'?draft.reasoning_effort:context.selection.reasoning_effort,
                model_source:draft?.model_source || 'configuration',reasoning_effort_source:draft?.reasoning_effort_source || 'configuration',
                chat_defaults_revision:revision(),provider:context.provider};
        }
        function load(value){
            const next=validate(value);
            if(context?.kind==='captured' && next.kind==='captured'){
                const selected=newer(selectedBaseline(),next.chat_settings || next.chat_configuration);
                delete next.chat_settings;delete next.chat_configuration;
                next[selected.accepted_order?'chat_settings':'chat_configuration']=selected;
                next.selection={model:selected.model,reasoning_effort:selected.reasoning_effort};
            }
            context=next;return read();
        }
        function observe(value){
            if(context?.kind!=='captured')return false;
            const incoming=value?.chat_settings || value?.chat_configuration;if(!incoming)return false;
            const before=revision(),selected=newer(selectedBaseline(),incoming);
            delete context.chat_settings;delete context.chat_configuration;
            context[selected.accepted_order?'chat_settings':'chat_configuration']=selected;
            context.selection={model:selected.model,reasoning_effort:selected.reasoning_effort};return before!==selected.revision;
        }
        function restore(value,{freeze=true}={}){draft=request(value);frozen=!!draft && freeze;return read();}
        function choose(field,value){
            if(!context || context.kind==='legacy')return false;
            const current=read(),next={...current};
            // A restored request retains its old token until a deliberate edit.
            // At that edit, preserve the shown pair rather than reinterpreting it.
            if(frozen && current.chat_defaults_revision!==revision())next.model_source=next.reasoning_effort_source='explicit';
            if(field==='model_configuration'){
                const row=context.models.find(item=>item.id===value?.model && item.visibility==='list');
                if(!row || value.reasoning_effort!==null && !row.reasoning_efforts.includes(value.reasoning_effort))return false;
                next.model=row.id;next.reasoning_effort=value.reasoning_effort;
                next.model_source=next.reasoning_effort_source='explicit';
            }else if(field==='model'){
                const row=context.models.find(item=>item.id===value && item.visibility==='list');if(!row)return false;
                next.model=value;next.model_source='explicit';
                if(next.reasoning_effort!==null && context.models.find(item=>item.id===current.model)?.reasoning_efforts.includes(next.reasoning_effort) && !row.reasoning_efforts.includes(next.reasoning_effort)){
                    next.reasoning_effort=row.default_reasoning_effort;next.reasoning_effort_source='explicit';
                }
            }else if(field==='reasoning_effort'){
                const row=context.models.find(item=>item.id===next.model);
                if(value!==null && !row?.reasoning_efforts.includes(value))return false;
                next.reasoning_effort=value;next.reasoning_effort_source='explicit';
            }else return false;
            draft=next;frozen=false;return true;
        }
        function ready(enabled){
            if(!enabled){if(draft || context && context.kind!=='legacy')throw new Error('此聊天使用的配置执行功能当前不可用，草稿已保留。');return null;}
            if(!context)throw new Error('正在读取聊天配置，请稍后重试。');
            if(context.kind==='legacy'){if(draft)throw new Error('现代聊天草稿不能提交到旧聊天。');return null;}
            if(!(context.kind==='new'?context.configuration_usable:context.usable))throw new Error(context.message || '当前聊天配置不可用，请检查设置。');
            const result=read(),row=context.models.find(item=>item.id===result.model);
            if(!row)throw new Error('当前模型暂不可用于配置执行，请选择可用模型。');
            if(result.reasoning_effort!==null && !row.reasoning_efforts.includes(result.reasoning_effort))throw new Error('当前模型不支持此思考强度，请重新选择。');
            if(result.chat_defaults_revision!==revision())throw new Error('草稿的聊天配置已改变，请重新选择模型或思考强度后发送。');
            return result;
        }
        function consume(sent){
            if(JSON.stringify(request(sent))!==JSON.stringify(read()))return false;
            draft=null;frozen=false;return true;
        }
        function editQueued(original,prepared){
            if(!modern(original)){restore(null);return clone(original);}
            const safe=baseline(prepared);
            if(context?.kind!=='captured' || safe.bundle_fingerprint!==selectedBaseline()?.bundle_fingerprint)throw new Error('排队消息的冻结配置未能确认，草稿已保留。');
            draft={model:safe.model,reasoning_effort:safe.reasoning_effort,model_source:'explicit',reasoning_effort_source:'explicit',chat_defaults_revision:revision(),provider:context.provider};frozen=false;
            return {...original,...read()};
        }
        function savedDefaults(value){
            const before=read();load(value);
            if(before){draft={...before,chat_defaults_revision:revision()};frozen=false;}
            return read();
        }
        const catalog=()=>Object.fromEntries((context?.models || []).map(row=>[row.id,{options:row.reasoning_efforts,default:row.default_reasoning_effort}]));
        return {load,observe,restore,choose,ready,consume,editQueued,savedDefaults,read,catalog,
            context:()=>clone(context),hasDraft:()=>!!draft,modern:()=>!!draft || !!context && context.kind!=='legacy'};
    }
    return {create,validate,baseline,newer,modern,request};
});
