(function(root) {
    'use strict';
    const identity=value=>value?.owner && value.conversationId && value.root ? JSON.stringify([value.owner,value.conversationId,value.root]):null;
    const newId=()=>root.crypto.randomUUID().replaceAll('-','');
    function create({document:doc=root.document,getContext,storage=root.sessionStorage,onSelected=()=>{},renderMarkdown}){
        const node=(tag,cls,text)=>{const el=doc.createElement(tag);el.className=cls || '';if(text!=null)el.textContent=text;return el;};
        const button=(text,action)=>{const el=node('button','',text);el.type='button';el.onclick=action;return el;};
        const panel=node('aside','environment-assistant');panel.hidden=true;panel.setAttribute('aria-label','项目环境设置');
        const header=node('header','environment-assistant-head'),heading=node('h2','','项目环境设置'),
            closeButton=button('关闭',discard),hideButton=button('收起',()=>{panel.hidden=true;});
        header.append(heading,hideButton,closeButton);
        const path=node('p','environment-assistant-path'),status=node('p','environment-assistant-status'),
            content=node('div','environment-assistant-content'),requests=node('div','environment-assistant-requests');
        status.setAttribute('role','status');content.setAttribute('aria-live','polite');
        const retry=button('查询原操作',check),form=node('form','environment-assistant-composer'),input=node('textarea'),
            stop=button('停止',cancel),send=node('button','','发送');
        const closing=node('div','environment-assistant-close-confirm'),confirmClose=button('确认关闭',()=>discard(true)),
            keep=button('继续配置',()=>{closing.hidden=true;});closing.hidden=true;
        const closeExplanation=node('p');closing.append(closeExplanation,keep,confirmClose);
        input.placeholder='继续调整项目环境…';input.setAttribute('aria-label','给项目配置助手的消息');input.maxLength=16000;send.type='submit';
        const controls=node('div','environment-assistant-controls');controls.append(stop,send);form.append(input,controls);
        panel.append(header,path,status,content,requests,retry,form,closing);doc.body.append(panel);
        let context=null,key=null,session=null,capability=null,opened=false,loading=false,disposed=false,timer=null,version=0,error='',pending=null,storageError=false;
        const drafts=new Map();let requestRenderKey='';
        const storageKey=ctx=>'890-environment-assistant:'+identity(ctx);
        const current=ctx=>!disposed && identity(ctx)===identity(getContext()) && ctx?.api===getContext()?.api && ctx?.navigation===getContext()?.navigation;
        const base=ctx=>'/conversations/'+encodeURIComponent(ctx.conversationId)+'/workspace/environment-assistant';
        const active=value=>['prepared','starting','running','closing'].includes(value?.state);
        function persist(value,ctx=context){storage.setItem(storageKey(ctx),JSON.stringify(value));if(current(ctx))pending=value;}
        function acknowledge(effect,captured){
            const stored=storage.getItem(storageKey(captured));
            if(stored===JSON.stringify(effect)){
                storage.setItem(storageKey(captured),'null');
                if(current(captured) && JSON.stringify(pending)===stored)pending=null;
            }
        }
        function show(message){error=message?.message || String(message);render();}
        function render(){
            const busy=active(session),unresolved=!!pending || storageError;
            panel.setAttribute('aria-busy',String(loading));
            path.textContent=session?.config_path || pending?.body?.config_path || '';
            const labels={prepared:'正在准备项目配置助手…',starting:'正在读取原会话并准备工具…',running:'正在配置项目环境…',
                completed:'配置助手已完成',failed:'配置助手未完成',interrupted:'已停止',unknown:'操作结果尚未确认，请查询原操作。',
                recovery_required:'服务重启后，此临时助手需要先核实清理；不会重新发送任务。',closing:'正在关闭助手…',
                cleanup_failed:'助手尚未完全关闭，可重试关闭；已生成文件会保留。',discarded:'助手已关闭，已生成文件保留。'};
            status.textContent=error || session?.message || labels[session?.state] || (loading?'正在连接…':capability?.reason || '');
            send.disabled=loading || busy || unresolved || !session?.can_send || !input.value.trim();
            input.disabled=loading || !session?.can_send || unresolved;stop.hidden=!session?.can_stop;stop.disabled=loading || unresolved;
            closeButton.disabled=loading || !session;
            closeButton.textContent=session?.state==='recovery_required'?'核实并关闭':'关闭';
            closeExplanation.textContent=session?.state==='recovery_required'?
                '仅在核实原进程已经退出后关闭此助手；无法确认时保留原状态。不会重发任务，已生成的文件会保留。':
                '关闭会停止此助手的工作，已经生成的文件会保留。';
            retry.hidden=!unresolved && !['unknown','recovery_required','cleanup_failed'].includes(session?.state);
            retry.disabled=loading;content.replaceChildren();
            for(const message of session?.projection?.messages || []){
                const block=node('div','environment-assistant-message '+(message.role==='user'?'is-user':''));
                if(message.role==='assistant' && renderMarkdown)renderMarkdown(block,message.text);else block.textContent=message.text;
                content.append(block);
            }
            for(const step of session?.projection?.plan || [])content.append(node('p','environment-assistant-step',(step.status==='completed'?'✓ ':'· ')+step.step));
            for(const tool of session?.projection?.tools || []){
                const details=node('details','environment-assistant-tool'),summary=node('summary','',(tool.name || tool.command || tool.kind)+' · '+tool.status);
                details.append(summary);if(tool.output)details.append(node('pre','',tool.output));content.append(details);
            }
            const nextRequests=JSON.stringify([session?.id,session?.projection?.requests,loading,unresolved,version]);
            if(nextRequests===requestRenderKey)return;
            requestRenderKey=nextRequests;requests.replaceChildren();
            for(const item of session?.projection?.requests || []){
                const binding={context,version,sessionId:session.id,responseId:item.id};
                const block=node('section','environment-assistant-request');block.append(node('p','',item.title || '助手需要你的回复'));
                if(item.reason)block.append(node('p','',item.reason));
                if(item.kind==='approval'){
                    if(item.command)block.append(node('pre','',item.command));
                    const accept=button('允许本次操作',()=>answer(binding,{decision:'accept'})),decline=button('拒绝',()=>answer(binding,{decision:'decline'}));
                    accept.disabled=decline.disabled=loading || unresolved || !item.can_answer;block.append(accept,decline);
                }else if(item.kind==='question'){
                    const fields=[];
                    for(const question of item.questions || []){
                        const label=node('label','',question.question || question.header || ''),field=node('input');field.type='text';
                        const draftKey=session.id+':'+item.id+':'+question.id;field.value=drafts.get(draftKey) || '';
                        field.addEventListener('input',()=>drafts.set(draftKey,field.value));field.disabled=!item.can_answer || unresolved;
                        field.setAttribute('aria-label',question.question || question.header || '');
                        if(question.options?.length)label.append(node('small','',question.options.map(option=>option.label).join(' / ')));
                        label.append(field);block.append(label);fields.push([question.id,field]);
                    }
                    const submit=button('提交回复',()=>{const answers=Object.fromEntries(fields.map(([id,field])=>[id,[field.value.trim()]]));if(Object.values(answers).every(value=>value[0]))answer(binding,{answers});});
                    submit.disabled=loading || unresolved || !item.can_answer;block.append(submit);
                }
                requests.append(block);
            }
        }
        function schedule(){
            clearTimeout(timer);timer=null;
            if(!disposed && current(context) && session && session.state!=='discarded')timer=setTimeout(()=>{timer=null;poll().finally(schedule);},900);
        }
        async function accept(value,captured){
            if(!current(captured) || !value?.id || typeof value.revision!=='number')return;
            if(session?.id===value.id && session.revision>value.revision)return;
            session=value;error='';
            if(value.selection && value.selection.scope_revision===capability?.scope_revision){
                const selected=storageKey(captured)+':selected:'+value.id+':'+value.selection.turn_id;
                if(!storage.getItem(selected)){
                    // Reserve before callback. A failed render must never repeat execution;
                    // selection only refreshes metadata and never runs setup/actions.
                    storage.setItem(selected,'1');
                    await onSelected({configPath:value.selection.config_path,scopeRevision:value.selection.scope_revision},captured);
                }
            }
            render();
        }
        async function poll(){
            const captured=context,ticket=version,sessionId=session?.id;if(!current(captured) || !sessionId || loading)return;
            try{
                const result=await captured.api.call(base(captured)+'/'+sessionId);
                if(ticket===version && session?.id===sessionId && result?.id===sessionId)await accept(result,captured);
            }catch(failure){if(current(captured) && ticket===version && session?.id===sessionId)show(failure);}
        }
        async function check(){
            const captured=context;if(!current(captured) || loading)return;
            if(storageError){await open();return;}
            if(pending){await dispatch(pending,captured);return;}
            await poll();
        }
        async function dispatch(effect,captured){
            if(loading || !current(captured))return;loading=true;error='';render();
            const ticket=version;
            try{
                const result=await captured.api.call(base(captured)+effect.path,{method:effect.method,body:effect.body,refreshToken:false});
                if(effect.kind==='create' && result.request_id!==effect.body.operation_id)throw Error('助手操作回执尚未确认。');
                if(effect.kind!=='create' && (result.id!==effect.session_id || result.request_id!==effect.body.request_id
                        || !['submitted','acknowledged','rejected'].includes(result.effect_state)))throw Error('助手会话回执尚未确认。');
                // Persist to the captured page even if navigation finished in the meantime.
                if(effect.kind==='create' || result.effect_state!=='submitted')acknowledge(effect,captured);
                if(ticket===version)await accept(result,captured);
                if(result.effect_state==='submitted' && ticket===version && current(captured))show(Error('原操作的结果尚未确认；查询会保留同一提交，不会重新执行。'));
                return result.effect_state || 'acknowledged';
            }catch(failure){if(current(captured) && ticket===version)show(failure);}
            finally{if(current(captured) && ticket===version){loading=false;render();schedule();}}
        }
        async function open(){
            await sync();const captured=context;if(!current(captured) || loading)return false;
            opened=true;panel.hidden=false;render();
            loading=true;render();const ticket=version;
            try{
                const value=await captured.api.call(base(captured));if(!current(captured) || ticket!==version)return false;capability=value;
                if(value.session)await accept(value.session,captured);
                if(pending){loading=false;await dispatch(pending,captured);return true;}
                if(value.session){if(storageError){persist(null,captured);storageError=false;}return true;}
                if(storageError)throw Error('先前操作标识无法读取，服务端暂无可确认的助手；未自动创建新任务。');
                if(value.available!==true)throw Error(value.reason || '此聊天尚不能创建项目配置助手。');
                const effect={kind:'create',path:'',method:'POST',body:{operation_id:newId(),scope_revision:value.scope_revision,config_path:value.config_path}};
                persist(effect,captured);loading=false;await dispatch(effect,captured);return true;
            }catch(failure){if(current(captured) && ticket===version)show(failure);return false;}
            finally{if(current(captured) && ticket===version){loading=false;render();schedule();}}
        }
        async function effect(kind,payload={}){
            if(!current(context) || loading || (pending || storageError) && kind!=='discard' || !session)return;
            if(kind==='discard' && pending?.kind==='discard' && pending.session_id===session.id)return await dispatch(pending,context);
            const action={kind,path:'/'+session.id+(kind==='discard'?'':'/'+kind),method:kind==='discard'?'DELETE':'POST',
                session_id:session.id,body:{request_id:newId(),expected_revision:session.revision,...payload}};
            try{persist(action);}catch(failure){show(Error('无法保存提交标识，操作尚未发送。'));return;}
            return await dispatch(action,context);
        }
        async function sendMessage(event){
            event?.preventDefault();if(!session?.can_send || !input.value.trim())return;
            const text=input.value,captured=context,ticket=version,result=await effect('messages',{message:text});
            if(current(captured) && ticket===version && result==='acknowledged' && input.value===text)input.value='';
            if(current(captured) && ticket===version)render();
        }
        async function answer(binding,payload){
            if(binding.version!==version || !current(binding.context) || session?.id!==binding.sessionId ||
                    !session.projection.requests.some(item=>item.id===binding.responseId && item.can_answer))return;
            await effect('answers',{response_id:binding.responseId,...payload});
        }
        async function cancel(){if(session?.can_stop)await effect('cancel',{expected_turn_id:session.turn_id});}
        async function discard(confirmed=false){
            if(!session || loading)return;
            if(confirmed!==true && (active(session) || pending || session.state==='recovery_required')){closing.hidden=false;return;}
            const captured=context,ticket=version;closing.hidden=true;await effect('discard');
            if(!current(captured) || ticket!==version)return;
            if(session?.state==='discarded'){session=null;opened=false;panel.hidden=true;clearTimeout(timer);render();}
        }
        async function sync(){
            const live={...getContext()},next=identity(live);
            if(disposed || (next===key && live.api===context?.api && live.navigation===context?.navigation))return;
            version++;clearTimeout(timer);context=live;key=next;session=null;capability=null;pending=null;error='';loading=false;opened=false;panel.hidden=true;input.value='';closing.hidden=true;storageError=false;drafts.clear();
            if(next){try{
                const value=JSON.parse(storage.getItem(storageKey(live)) || 'null');
                if(value!==null && !validPending(value))throw Error('invalid pending');
                pending=value;
            }catch(_){storageError=true;error='先前助手操作标识无法读取，请查询服务端状态。';}}
            render();
        }
        function validPending(value){
            if(!value || typeof value!=='object' || !value.body)return false;
            if(value.kind==='create')return value.method==='POST' && value.path==='' && /^[a-f0-9]{32}$/.test(value.body.operation_id) &&
                typeof value.body.scope_revision==='string' && typeof value.body.config_path==='string';
            return ['messages','answers','cancel','discard'].includes(value.kind) && /^[a-f0-9]{32}$/.test(value.session_id) &&
                /^[a-f0-9]{32}$/.test(value.body.request_id) && Number.isInteger(value.body.expected_revision) &&
                value.method===(value.kind==='discard'?'DELETE':'POST') &&
                value.path==='/'+value.session_id+(value.kind==='discard'?'':'/'+value.kind);
        }
        async function availability(){
            const captured={...getContext()};if(!identity(captured))return {available:false};
            const result=await captured.api.call(base(captured));
            return current(captured)?result:{available:false};
        }
        input.addEventListener('input',render);form.addEventListener('submit',sendMessage);
        return {open,sync,check,availability,element:panel,isOpen:()=>opened && !panel.hidden,
            dispose(){disposed=true;version++;clearTimeout(timer);panel.remove();}};
    }
    const exported={create};if(typeof module!=='undefined' && module.exports)module.exports=exported;root.ChatEnvironmentAssistant=exported;
})(typeof window!=='undefined'?window:globalThis);
