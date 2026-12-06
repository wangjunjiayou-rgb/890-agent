(function(root){
    'use strict';
    function create({getContext,requestCapability,submit,onAccepted,recoveryHost=null,editorServices=null,onBusyChange=()=>{},notify=()=>{},makeId=()=>root.crypto.randomUUID()}){
        const rows=new Map(),drafts=new Map(),threads=new Map(),operations=new Map(),pendingStates=new Set();let capability=null,observed='',loading=null,ticket=0,destroyed=false,recovery=null,cacheOwner=null,mounted=null,lastUsed=0;
        if(recoveryHost)recoveryHost.hidden=true;
        const routeKey=value=>value.routeKey??'gpt-chat?conversation='+encodeURIComponent(value.conversationId);
        const context=()=>{const value=getContext();return !destroyed && value?.ownerId && value.conversationId && value.routeMounted!==false?{...value}:null;};
        const scopeKey=value=>value && JSON.stringify([value.ownerId,value.conversationId,routeKey(value),value.navigationKey]);
        const operationKey=value=>JSON.stringify([value.ownerId,value.conversationId]);
        const current=value=>scopeKey(context())===scopeKey(value) && Boolean(value);
        const belongs=(entry,value=context())=>value && entry.ownerId===value.ownerId && entry.conversationId===value.conversationId && entry.routeKey===routeKey(value) && entry.row.isConnected!==false;
        const hasAttachments=message=>['attachments','local_attachments','annotations','review_comments'].some(field=>Array.isArray(message[field]) && message[field].length>0);
        const allStates=()=>[...new Set([...drafts.values(),...operations.values()])];
        const isBusy=conversationId=>{const owner=getContext()?.ownerId;return [...pendingStates].some(state=>conversationId===undefined || state.ownerId===owner && state.conversationId===conversationId);};
        function setPending(state,pending){const before=isBusy();state.pending=pending;if(pending)pendingStates.add(state);else pendingStates.delete(state);const after=isBusy();if(before!==after)onBusyChange(after);}
        function clearDraft(state){state.text=null;state.editing=false;}
        function disposeRoute(route){for(const state of route.states){clearDraft(state);drafts.delete(state.draftKey);state.route=null;}route.states.clear();}
        function disposeThread(thread){for(const route of thread.routes.values())disposeRoute(route);thread.routes.clear();}
        function trimScopes(entries,dispose){
            while(entries.size>20){let oldest=null;for(const entry of entries.values())if(entry.mountedCount===0&&(!oldest||entry.lastUsed<oldest.lastUsed))oldest=entry;
                if(!oldest)return;entries.delete(oldest.key);dispose(oldest);}
        }
        function unmountScope(){
            if(!mounted)return;const {thread,route}=mounted;mounted=null;route.mountedCount--;route.lastUsed=++lastUsed;trimScopes(thread.routes,disposeRoute);thread.mountedCount--;thread.lastUsed=++lastUsed;trimScopes(threads,disposeThread);
        }
        function releaseScopes(){mounted=null;for(const thread of threads.values())disposeThread(thread);threads.clear();}
        function syncScopes(){
            const owner=getContext()?.ownerId||null;if(owner!==cacheOwner){releaseScopes();cacheOwner=owner;}
            const value=context();if(!value){unmountScope();return;}
            const key=routeKey(value);if(mounted?.thread.key===value.conversationId&&mounted.route.key===key)return;
            unmountScope();let thread=threads.get(value.conversationId);
            if(!thread){thread={key:value.conversationId,routes:new Map(),mountedCount:0,lastUsed:0};threads.set(thread.key,thread);}
            let route=thread.routes.get(key);if(!route){route={key,states:new Set(),mountedCount:0,lastUsed:0};thread.routes.set(key,route);}
            thread.mountedCount++;thread.lastUsed=++lastUsed;route.mountedCount++;route.lastUsed=++lastUsed;mounted={thread,route};trimScopes(thread.routes,disposeRoute);trimScopes(threads,disposeThread);
        }
        function rememberDraft(state){
            const route=mounted?.route;if(!route)return;state.route=route;state.draftKey=JSON.stringify([state.ownerId,state.conversationId,route.key,state.turnId,state.messageId]);route.states.add(state);drafts.set(state.draftKey,state);
        }
        function eligible(entry){const value=context();return belongs(entry,value) && !value.busy && !value.readOnly && capability?.scope===scopeKey(value) && capability.value.available===true && capability.value.message_id===entry.message.id;}
        function canVerify(entry,state){const value=context();return eligible(entry) || !!state && belongs(entry,value) && !value.busy && !value.readOnly && capability?.scope===scopeKey(value) && capability.retryable===true;}
        function stateFor(entry){const states=[...drafts.values()].filter(state=>state.route===mounted?.route && state.ownerId===entry.ownerId && state.conversationId===entry.conversationId && state.messageId===entry.message.id),turn=eligible(entry)?capability.value.turn_id:null;return states.find(state=>state.turnId===turn) || states.find(state=>!state.completed) || (turn?null:states.at(-1));}
        function make(doc,tag,cls,text){const node=doc.createElement(tag);node.className=cls;if(text!==undefined)node.textContent=text;return node;}
        function editorContext(entry){const value=context(),project=editorServices?.getProject?.();return {ownerId:value?.ownerId,conversationId:value?.conversationId,routeKey:value&&routeKey(value),navigationKey:value?.navigationKey,messageId:entry.message.id,project:project?.id&&project.path?{id:project.id,path:project.path}:null};}
        function removeForm(entry){if(!entry.form)return;entry.editor?.destroy();entry.editor=null;entry.form.remove();entry.form=null;entry.input=null;entry.state=null;entry.text.hidden=entry.textHidden;entry.bubble.hidden=entry.bubbleHidden;entry.bubble.classList.remove('chat-latest-edit-bubble');entry.row.classList.remove('chat-user-editing');}
        function paint(entry){
            const value=context(),state=stateFor(entry),allowed=eligible(entry);
            if(!belongs(entry,value)){entry.trigger.hidden=true;removeForm(entry);return;}
            const operation=operations.get(operationKey(value));entry.trigger.hidden=!!state?.editing || !!state?.completed || !!operation&&operation!==state || !(allowed || state?.operation || state?.rejected);
            entry.trigger.disabled=!!state?.pending || !!value.readOnly;
            if(!state?.editing){removeForm(entry);return;}
            if(entry.state!==state || entry.editor && entry.editorScope!==JSON.stringify(editorContext(entry))){
                removeForm(entry);const doc=entry.row.ownerDocument,form=make(doc,'form','chat-latest-edit-form'),actions=make(doc,'div','chat-latest-edit-actions'),cancel=make(doc,'button','chat-latest-edit-cancel','取消'),send=make(doc,'button','chat-latest-edit-send','发送'),status=make(doc,'p','chat-latest-edit-status');
                let input;
                if(editorServices&&root.ChatReviewSuggestions?.createEditor){
                    const captured=scopeKey(value);entry.editorScope=JSON.stringify(editorContext(entry));
                    const saveDraft=()=>{if(belongs(entry)&&scopeKey(context())===captured&&state.editing&&entry.editor){state.text=entry.editor.getDraftText();paint(entry);}};
                    entry.editor=root.ChatReviewSuggestions.createEditor({document:doc,value:state.text||'',maxLength:Infinity,textLinks:true,hydrateSkillMetadata:true,inlinePlacement:true,
                        getContext:()=>editorContext(entry),isCurrent:()=>belongs(entry)&&scopeKey(context())===captured&&state.editing&&!context()?.readOnly,
                        searchFiles:args=>args.project&&editorServices.searchFiles?editorServices.searchFiles(args):Promise.resolve([]),listSkills:args=>editorServices.listSkills?editorServices.listSkills(args):Promise.reject(Error('技能目录当前不可用。')),
                        onChange:saveDraft,onDraftChange:saveDraft,onSubmit:()=>sendEdit(entry),onCancel:()=>cancelEdit(entry,true),notify,
                        shouldSubmit:event=>root.AgentSettings?.shouldSendOnEnter(event,entry.editor.getText())!==false});
                    input=entry.editor.element;input.className+=' chat-latest-edit-input chat-latest-edit-rich-input';input.removeAttribute('data-placeholder');
                }else input=make(doc,'textarea','chat-latest-edit-input');
                entry.preview=make(doc,'div','chat-latest-edit-submitted');entry.preview.hidden=true;
                input.setAttribute('aria-label','编辑消息');input.rows=1;cancel.type='button';send.type='submit';status.setAttribute('role','status');actions.append(cancel,send);form.append(entry.preview,input,actions,status);
                entry.form=form;entry.input=input;entry.cancel=cancel;entry.send=send;entry.status=status;entry.state=state;entry.textHidden=entry.text.hidden;entry.bubbleHidden=entry.bubble.hidden;entry.text.hidden=true;entry.bubble.hidden=false;entry.bubble.classList.add('chat-latest-edit-bubble');entry.bubble.append(form);entry.row.classList.add('chat-user-editing');
                if(!entry.editor){input.addEventListener('input',()=>{if(!belongs(entry))return;state.text=input.value;paint(entry);});
                input.addEventListener('keydown',event=>{
                    if(event.key==='Escape'){event.preventDefault();cancelEdit(entry,true);return;}
                    if(event.defaultPrevented || event.isComposing || event.keyCode===229 || event.key!=='Enter' || event.shiftKey)return;
                    if(root.AgentSettings?.shouldSendOnEnter(event,input.value)===false)return;
                    event.preventDefault();return sendEdit(entry);
                });}
                cancel.addEventListener('click',()=>cancelEdit(entry));send.addEventListener('click',event=>{event.preventDefault();return sendEdit(entry);});form.addEventListener('submit',event=>{event.preventDefault();return sendEdit(entry);});
            }
            if(entry.editor){if(!entry.editor.isComposing&&entry.editor.getDraftText()!==(state.text||''))entry.editor.setPromptText(state.text||'');entry.editor.setDisabled(!!value.readOnly);}
            else if(entry.input.value!==state.text)entry.input.value=state.text || '';
            entry.cancel.disabled=!!state.pending;entry.send.disabled=!!state.pending || !!value.readOnly || !!state.completed || !(canVerify(entry,state) || state.operation) || !state.operation && !state.text?.trim() && !hasAttachments(entry.message);
            entry.form.dataset.submitting=String(!!state.pending);
            entry.preview.hidden=!state.pending;entry.preview.textContent=state.pending ? state.operation?.body.text ?? state.text : '';
            entry.send.setAttribute('aria-busy',String(!!state.pending));entry.status.textContent=state.pending?'正在提交修改…':state.error || '';entry.status.hidden=!entry.status.textContent;
        }
        function paintRecovery(){
            if(!recoveryHost)return;const value=context(),state=value && allStates().find(item=>item.ownerId===value.ownerId && item.conversationId===value.conversationId && !item.completed && (item.operation || item.recovered&&item.route===mounted?.route) && ![...rows.values()].some(entry=>belongs(entry,value) && stateFor(entry)===item && item.editing));
            if(!state || state.pending || state.operation?.receipt && !state.error){if(recovery)recovery.button.disabled=true;recoveryHost.hidden=true;recoveryHost.replaceChildren();recovery=null;return;}
            if(recovery?.state!==state || recovery.scope!==scopeKey(value)){
                const doc=recoveryHost.ownerDocument,card=make(doc,'div','chat-latest-edit-form chat-latest-edit-recovery'),label=make(doc,'p','chat-latest-edit-status','此前编辑尚待确认，原附件按此前提交保留。'),input=make(doc,'textarea','chat-latest-edit-input'),actions=make(doc,'div','chat-latest-edit-actions'),button=make(doc,'button','chat-latest-edit-send'),status=make(doc,'p','chat-latest-edit-status');
                input.setAttribute('aria-label','待确认的编辑正文');input.rows=1;button.type='button';status.setAttribute('role','status');actions.append(button);card.append(label,input,actions,status);recoveryHost.replaceChildren(card);recovery={state,input,button,status,label,scope:scopeKey(value)};
                input.addEventListener('input',()=>{if(recovery?.state===state && !state.operation && current(value)){state.text=input.value;paintRecovery();}});
                button.addEventListener('click',()=>{if(recovery?.state!==state || !current(value) || recoveryHost.isConnected===false)return false;return sendState(state,context());});
            }
            recoveryHost.hidden=false;const text=state.operation?.body.text ?? state.text ?? '';if(recovery.input.value!==text)recovery.input.value=text;recovery.input.readOnly=!!state.operation || !!value.readOnly;
            recovery.label.textContent=state.operation?.receipt?'消息编辑已接受，页面同步未完成。':state.operation?'此前编辑尚待确认，原附件按此前提交保留。':'此前编辑未执行，正文已保留；发送前将重新核对资格。';
            recovery.button.textContent=state.operation?.receipt?'继续同步':state.operation?'核对提交':'发送';recovery.button.disabled=!!state.pending || !!value.readOnly || !state.operation && (value.busy || !state.text?.trim() && !state.allowsEmpty);
            recovery.button.setAttribute('aria-busy',String(!!state.pending));recovery.status.textContent=state.error || '';recovery.status.hidden=!state.error;
        }
        function paintAll(){syncScopes();for(const [row,entry] of rows){if(row.isConnected===false){removeForm(entry);rows.delete(row);}else paint(entry);}paintRecovery();}
        function recoverOperation(body,value){
            if(!body || typeof body!=='object' || Object.keys(body).filter(key=>!['native_skill_refs','native_skill_text'].includes(key)).sort().join(',')!=='conversation_id,message_id,operation_id,text' || body.conversation_id!==value.conversationId || typeof body.message_id!=='string' || !body.message_id || typeof body.operation_id!=='string' || !body.operation_id || typeof body.text!=='string'
                || 'native_skill_text' in body && (typeof body.native_skill_text!=='string' || !body.native_skill_refs?.length)
                || 'native_skill_refs' in body && (!Array.isArray(body.native_skill_refs) || body.native_skill_refs.some(ref=>!ref || typeof ref!=='object' || Object.keys(ref).sort().join(',')!=='name,path' || [ref.name,ref.path].some(part=>typeof part!=='string' || !part.trim() || /[\x00-\x1f\x7f]/.test(part)))))throw new Error('待确认的消息编辑身份无法核对。');
            const states=allStates().filter(state=>state.ownerId===value.ownerId && state.conversationId===value.conversationId),existing=states.find(state=>state.operation?.body.operation_id===body.operation_id);
            if(existing){if(Object.keys(existing.operation.body).length!==Object.keys(body).length || Object.keys(body).some(key=>key==='native_skill_refs'?JSON.stringify(existing.operation.body[key]?.map(ref=>[ref.name,ref.path]))!==JSON.stringify(body[key].map(ref=>[ref.name,ref.path])):existing.operation.body[key]!==body[key]))throw new Error('待确认的消息编辑正文不一致。');return;}
            if(states.some(state=>state.operation && !state.completed))throw new Error('当前页面另有待确认的消息编辑，请先核对原操作。');
            const state={ownerId:value.ownerId,conversationId:value.conversationId,messageId:body.message_id,turnId:null,text:body.text,editing:false,pending:false,completed:false,recovered:true,structuredSkills:'native_skill_refs' in body,allowsEmpty:!body.text.trim(),operation:{body:Object.freeze({...body}),draftText:body.text,receipt:null},error:''};
            rememberDraft(state);operations.set(operationKey(state),state);
        }
        function signature(value){return JSON.stringify([scopeKey(value),!!value?.busy,!!value?.readOnly,[...rows.values()].filter(entry=>belongs(entry,value)).map(entry=>entry.message.id).sort()]);}
        async function readCapability(value,key){
            const sequence=++ticket;observed=key;capability=null;paintAll();
            try{
                const result=await requestCapability(value.conversationId);
                if(sequence!==ticket || !current(value))return null;
                if(typeof result?.available!=='boolean' || result.available && (typeof result.message_id!=='string' || !result.message_id || typeof result.turn_id!=='string' || !result.turn_id))throw new Error('消息编辑资格尚未确认。');
                if(result.pending_operation){if(result.available)throw new Error('消息编辑资格与待确认操作不一致。');recoverOperation(result.pending_operation,value);}
                capability={scope:scopeKey(value),value:result};paintAll();return result;
            }catch(error){if(sequence===ticket && current(value)){capability={scope:scopeKey(value),value:{available:false,reason:error.message},retryable:true};paintAll();}return null;}
        }
        function sync(){
            const value=context(),key=signature(value);paintAll();
            const unsynced=value && operations.get(operationKey(value));
            if(unsynced?.operation?.receipt && !unsynced.pending && !unsynced.error && !value.readOnly)return sendState(unsynced,value);
            if(key===observed)return loading?.promise || Promise.resolve(capability?.value || null);
            if(!value || value.busy && !recoveryHost || value.readOnly){observed=key;ticket++;capability=null;loading=null;paintAll();return Promise.resolve(null);}
            const promise=readCapability(value,key);loading={key,promise};promise.finally(()=>{if(loading?.promise===promise)loading=null;});return promise;
        }
        function openEdit(entry){
            if(!belongs(entry) || context().readOnly)return;let state=stateFor(entry);if(state?.pending || state?.completed || !eligible(entry) && !state?.operation && !state?.rejected)return;
            const operation=operations.get(operationKey(context()));if(operation&&operation!==state)return;
            if(!state){const value=context();state={ownerId:value.ownerId,conversationId:value.conversationId,messageId:entry.message.id,turnId:capability.value.turn_id,text:null,editing:false,pending:false,operation:null,error:'',allowsEmpty:hasAttachments(entry.message)};rememberDraft(state);}
            state.text??=state.operation?.body.text ?? String(entry.message.content || '').trim();state.editing=true;paintAll();if(entry.editor){entry.editor.restoreSelection({start:state.text.length,end:state.text.length});entry.editor.focus();}else{entry.input.focus();entry.input.setSelectionRange?.(entry.input.value.length,entry.input.value.length);}
        }
        function cancelEdit(entry,escape=false){const state=stateFor(entry);if(!state || !belongs(entry) || state.pending && !escape)return;state.text=null;state.editing=false;state.error='';paint(entry);}
        function acceptedReceipt(result,operation){return result?.state==='accepted' && result.task?.id && result.conversation?.id===operation.body.conversation_id && (!result.task.conversation_id || result.task.conversation_id===operation.body.conversation_id) && (!result.operation_id || result.operation_id===operation.body.operation_id);}
        async function sendEdit(entry){
            const state=stateFor(entry),value=context();if(!state?.editing || state.pending || state.completed || !belongs(entry,value) || value.readOnly || !state.operation && (!canVerify(entry,state) || !state.text?.trim() && !hasAttachments(entry.message)))return false;
            return sendState(state,value,entry);
        }
        async function sendState(state,value,entry=null){
            if(entry?.editor?.isComposing)return false;
            if(!current(value) || state.ownerId!==value.ownerId || state.conversationId!==value.conversationId || state.pending || state.completed || value.readOnly || !state.operation && (value.busy || !state.text?.trim() && !state.allowsEmpty))return false;
            const existing=operations.get(operationKey(state));if(existing&&existing!==state)return false;
            const submittedText=state.operation?state.operation.body.text:entry?.editor?.getSubmissionText?.()??state.text;
            const nativeSkillRefs=state.operation?undefined:entry?.editor?.getSkillReferences?.()??(state.structuredSkills?[]:undefined);
            const nativeSkillText=nativeSkillRefs?.length?entry.editor.getNativeSkillText().trim():undefined;
            if(!state.operation&&!submittedText.trim()&&!state.allowsEmpty)return false;
            setPending(state,true);state.error='';paintAll();
            try{
                if(!state.operation){
                    const result=await readCapability(value,signature(value));
                    if(!current(value) || entry && !belongs(entry))return false;
                    if(!result?.available || result.message_id!==state.messageId || state.turnId && result.turn_id!==state.turnId)throw new Error(result?.reason || '只有已完成的最新消息可以编辑，请刷新后检查。');
                    if(context().busy || context().readOnly)throw new Error('当前聊天正在处理其他操作，请稍后再编辑。');
                    state.turnId=result.turn_id;
                    const operationId=makeId();if(typeof operationId!=='string' || !operationId)throw new Error('无法创建消息编辑操作标识。');
                    state.rejected=false;
                    state.structuredSkills=nativeSkillRefs!==undefined;
                    state.operation={body:Object.freeze({conversation_id:value.conversationId,message_id:state.messageId,text:submittedText.trim(),operation_id:operationId,...(nativeSkillRefs?{native_skill_refs:nativeSkillRefs}:{}),...(nativeSkillText!==undefined?{native_skill_text:nativeSkillText}:{})}),draftText:submittedText,receipt:null};
                    operations.set(operationKey(state),state);
                }
                const operation=state.operation;
                if(!operation.receipt){
                    const result=await submit({...operation.body});
                    if(acceptedReceipt(result,operation))operation.receipt=result;
                    else if(result?.state==='rejected' && result.operation_id===operation.body.operation_id && (!result.conversation_id || result.conversation_id===operation.body.conversation_id)){
                        operations.delete(operationKey(state));state.operation=null;state.rejected=true;if(state.route)state.text??=operation.draftText;state.error=result.message || '消息编辑未执行，正文已保留；发送前将重新核对资格。';
                        if(current(value)&&state.route!==mounted?.route)rememberDraft({...state,text:operation.draftText,editing:false,pending:false,recovered:true,route:null});
                        if(current(value)){observed='';capability={scope:scopeKey(value),value:{available:false},retryable:true};}return false;
                    }
                    else if(['pending','reverted'].includes(result?.state) && (!result.operation_id || result.operation_id===operation.body.operation_id) && (!result.conversation_id || result.conversation_id===operation.body.conversation_id))throw new Error(result.message || '编辑结果尚未确认，再次发送将核对同一操作。');
                    else throw new Error('编辑结果身份尚未确认，再次发送将核对同一操作。');
                }
                // The native edit has fulfilled: its route draft clears even if the
                // user typed while waiting. Keep the receipt separately until UI sync.
                clearDraft(state);paintAll();
                if(!current(value))return false;
                if(await onAccepted(operation.receipt,{...value,messageId:state.messageId,turnId:state.turnId,operationId:operation.body.operation_id})===false){
                    if(!current(value))return false;
                    throw new Error('消息已编辑，页面状态尚未更新，请继续同步。');
                }
                state.completed=true;operations.delete(operationKey(state));if(current(value)){observed='';capability=null;}return true;
            }catch(error){state.error=error.message || '无法编辑消息';if(current(value))notify(state.error);return false;}
            finally{setPending(state,false);paintAll();}
        }
        function decorate({row,meta,message,conversationId}){
            syncScopes();const value=context();if(!value || !message?.id || message.role!=='user' || ['editing','consumed'].includes(message.local_queue_state) || !row || !meta || rows.has(row))return;
            const bubble=row.querySelector('.bubble.user'),text=row.querySelector('.bubble-text');if(!bubble || !text)return;
            const trigger=make(row.ownerDocument,'button','chat-workspace-button chat-workspace-icon-button chat-latest-edit-trigger');trigger.type='button';trigger.title='编辑消息';trigger.setAttribute('aria-label','编辑消息');const icon=make(row.ownerDocument,'i','');icon.setAttribute('data-lucide','pencil');icon.setAttribute('aria-hidden','true');trigger.append(icon);meta.append(trigger);
            const entry={row,meta,message,conversationId,ownerId:value.ownerId,routeKey:routeKey(value),bubble,text,trigger,form:null,state:null};rows.set(row,entry);trigger.addEventListener('click',()=>openEdit(entry));paint(entry);
        }
        return {decorate,sync,isBusy,destroy(){destroyed=true;ticket++;releaseScopes();for(const entry of rows.values())removeForm(entry);rows.clear();if(recoveryHost){recoveryHost.replaceChildren();recoveryHost.hidden=true;}recovery=null;}};
    }
    const api={create};if(typeof module==='object' && module.exports)module.exports=api;else root.ChatLatestEdit=api;
})(typeof window==='object'?window:globalThis);
