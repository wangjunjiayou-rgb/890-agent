(function(root,factory){
    'use strict';
    if(typeof module==='object' && module.exports)module.exports=factory(require('./chat-worktrees.js'));
    else root.ChatWorktreeLifecycle=factory(root.ChatWorktrees);
})(typeof window!=='undefined'?window:globalThis,function(Worktrees){
    'use strict';
    const actions=['archive','restore'],states=new Set(['snapshotting','archiving','archived','archive_failed','restoring','registering','ready','unknown','environment_pending','environment_running','environment_failed']);
    const active=new Set(['snapshotting','archiving','restoring','registering','environment_pending','environment_running']);
    const validId=value=>typeof value==='string' && value.length>0,revision=value=>Number.isSafeInteger(value) && value>=0;
    const copy=value=>JSON.parse(JSON.stringify(value));
    function request(value,id){
        if(!value || Object.keys(value).sort().join(',')!=='operation_id,revision' || value.operation_id!==id || !revision(value.revision))throw Error('工作树恢复请求未能确认，请查询原操作。');
        return copy(value);
    }
    function lifecycle(value,tree){
        if(!value || value.worktree_id!==tree.id || !revision(value.revision) || !['available','restorable','gone','unavailable'].includes(value.availability) || !Array.isArray(value.protection_reasons) || value.protection_reasons.some(item=>typeof item!=='string') || !Array.isArray(value.allowed_actions) || value.allowed_actions.some(item=>!actions.includes(item)) || new Set(value.allowed_actions).size!==value.allowed_actions.length || value.error!==null && typeof value.error!=='string' || ![null,'pending','complete'].includes(value.cleanup_state) || value.operation_id!==null && !validId(value.operation_id))throw Error('工作树状态未能确认，请重新检查。');
        if(value.allowed_actions.includes('archive') && value.availability!=='available' || value.allowed_actions.includes('restore') && value.availability!=='restorable')throw Error('工作树动作与当前状态不一致。');
        if(value.snapshot_summary!==null && (!validId(value.snapshot_summary?.commit) || !validId(value.snapshot_summary?.original_root)))throw Error('工作树快照未能确认。');
        const op=value.active_operation;
        if(op!==null){
            if(!op || !validId(op.id) || !actions.includes(op.kind) || !states.has(op.state) || ![null,'retry_same_operation','check_operation','retry_environment'].includes(op.retry_action))throw Error('工作树原操作未能确认。');
            request(op.recovery_request,op.id);
            if(op.kind==='archive' && op.state==='archived' && (value.cleanup_state!=='pending' || value.operation_id!==op.id))throw Error('工作树清理来源未能确认。');
        }
        return copy(value);
    }
    const operation=record=>record?.observed?{...record.result?.operation,...record.observed}:record?.result?.operation;
    function finished(record){const op=operation(record);return record?.rejected || op && (op.kind==='restore' && op.state==='ready' || op.kind==='archive' && ['archived','archive_failed'].includes(op.state) && op.cleanup_state!=='pending');}
    function create({getContext,host=globalThis,onChange=()=>{},onComplete=async()=>{}}){
        const entries=new Map();let disposed=false;
        const context=()=>({...getContext() || {}}),enabled=(kind,c=context())=>c.available===true && c.api && validId(c.owner) && c.api.status?.capabilities?.['managed_worktree_'+kind]===true;
        const same=c=>{const now=context();return !disposed && c.api===now.api && c.owner===now.owner && c.contextKey===now.contextKey && c.conversationId===now.conversationId;};
        const storageKey=record=>'890-worktree-lifecycle:'+encodeURIComponent(record.owner)+':'+record.id;
        const save=record=>{try{host.sessionStorage?.setItem(storageKey(record),JSON.stringify(record));}catch(_){}};
        function entry(tree,c=context()){
            if(!validId(tree?.id) || !validId(tree?.project_id))throw Error('工作树来源未能确认。');
            const key=JSON.stringify([c.owner,tree.id]),previous=entries.get(key);
            if(previous && previous.api===c.api && previous.tree.project_id===tree.project_id)return previous;
            const value={tree:copy(tree),api:c.api,phase:'idle',value:null,error:'',record:null,busy:false,promise:null,timer:null};
            const storage=host.sessionStorage,prefix='890-worktree-lifecycle:'+encodeURIComponent(c.owner)+':',pending=[];
            try {for(let i=0;i<(storage?.length || 0);i++){
                const key=storage.key(i);if(!key?.startsWith(prefix))continue;
                const record=JSON.parse(storage.getItem(key));
                if(record?.owner!==c.owner || record.worktree_id!==tree.id || record.project_id!==tree.project_id || !actions.includes(record.kind) || !validId(record.id))continue;
                request(record.body,record.id);if(record.result)Worktrees.receipt(record.result,record);
                if(!finished(record) || record.result && !record.applied)pending.push(record);
            }
                const cleanup=pending.filter(record=>record.kind==='archive' && operation(record)?.state==='archived' && operation(record)?.cleanup_state==='pending'),running=pending.filter(record=>!cleanup.includes(record));
                if(cleanup.length>1 || running.length>1 || cleanup.length && running.length && running[0].kind!=='restore')throw Error('存在多个未确认的原操作，请核对后继续。');
                value.record=running[0] || cleanup[0] || null;
            }catch(error){value.phase='failed';value.error=value.storageError=error.message;}
            entries.set(key,value);return value;
        }
        const changed=(item,c)=>{if(same(c))onChange(item.tree.id);};
        function stop(item){if(item.timer!==null){host.clearTimeout(item.timer);item.timer=null;}}
        function schedule(item,c){
            stop(item);if(!same(c) || !active.has(operation(item.record)?.state || item.value?.active_operation?.state))return;
            item.timer=host.setTimeout(async()=>{item.timer=null;if(same(c))await check(item.tree);},1000);
        }
        function accept(item,record,result){
            const value=Worktrees.receipt(result,record),op=value.operation;
            if(!states.has(op.state) || !actions.includes(op.kind) || request(op.recovery_request,op.id).revision!==record.body.revision)throw Error('工作树原请求与回执不一致。');
            if(![null,undefined,'pending','complete'].includes(op.cleanup_state))throw Error('工作树清理状态未能确认。');
            record.result=copy(value);delete record.observed;save(record);item.record=record;return value;
        }
        async function complete(item,record,c){
            if(finished(record) && record.result && !record.applied && item.completing!==record.id && same(c)){
                item.completing=record.id;item.completionError='';
                try{await onComplete(item.tree,copy(record.result),copy(item.value));if(same(c)){record.applied=true;save(record);}}
                catch(error){if(same(c))item.error=item.completionError=error.message || '工作树状态已确认，页面内容仍待重新读取。';}
                finally{item.completing=null;}
            }
        }
        async function inspect(tree,{force=false}={}){
            const c=context(),item=entry(tree,c);
            if(!enabled('archive',c) && !enabled('restore',c))return null;
            if(item.storageError)return null;
            if(item.promise && same(item.promiseContext))return item.promise;if(!force && item.phase==='ready')return item.value;
            const ticket=item.sequence=(item.sequence || 0)+1,completionRecord=item.record;
            item.promiseContext=c;const valid=()=>same(c) && item.sequence===ticket;
            item.phase='loading';item.error='';changed(item,c);
            item.promise=(async()=>{
                try{
                    const value=lifecycle(await c.api.call('/worktrees/'+encodeURIComponent(tree.id)+'/lifecycle'),tree);
                    if(!valid())return null;
                    item.value=value;item.phase='ready';
                    const op=value.active_operation;
                    if(op && (!item.record || finished(item.record) || item.record.id===op.id)){
                        const record=item.record?.id===op.id?item.record:{owner:c.owner,id:op.id,kind:op.kind,project_id:tree.project_id,worktree_id:tree.id,body:request(op.recovery_request,op.id),result:null};
                        if(record.kind!==op.kind || record.body.revision!==request(op.recovery_request,op.id).revision)throw Error('工作树原请求来源已改变。');
                        record.observed={...copy(op),...(op.kind==='archive'?{cleanup_state:value.cleanup_state}:{})};item.record=record;save(record);
                    }
                    return value;
                }catch(error){if(valid()){item.phase='failed';item.error=error.message || '无法检查工作树状态';}return null;}
                finally{if(item.sequence===ticket)item.promise=null;}
            })();const pending=item.promise;
            const value=await pending;
            try{if(value && valid()){
                    if(completionRecord)await complete(item,completionRecord,c);
                    if(item.record!==completionRecord)await complete(item,item.record,c);
                }}finally{if(valid()){changed(item,c);schedule(item,c);}}
            return value;
        }
        async function check(tree){
            const c=context(),item=entry(tree,c),record=item.record;if(!record || item.busy || !enabled(record.kind,c))return null;
            item.busy=true;stop(item);changed(item,c);
            try {return accept(item,record,await c.api.call('/worktree-operations/'+encodeURIComponent(record.id)));}
            catch(error){if(error.status===404 && !record.result){record.not_found=true;record.rejected=[400,409].includes(record.rejection_status);save(record);}if(same(c))item.error=error.message || '原操作结果仍未确认。';return null;}
            finally{item.busy=false;if(same(c))await inspect(tree,{force:true});changed(item,c);schedule(item,c);}
        }
        async function dispatch(item,record,c){
            if(item.busy || !enabled(record.kind,c) || !same(c))return null;
            item.busy=true;stop(item);item.record=record;save(record);changed(item,c);
            try {return accept(item,record,await c.api.call(Worktrees.endpoint(record),{method:'POST',body:copy(record.body),refreshToken:false}));}
            catch(error){if([400,409].includes(error.status)){record.rejection_status=error.status;save(record);}if(same(c))item.error=error.message || '工作树操作结果未确认，请查询原操作。';return null;}
            finally{item.busy=false;changed(item,c);if(same(c))await inspect(item.tree,{force:true});}
        }
        async function mutate(kind,tree){
            const c=context(),item=entry(tree,c);if(!actions.includes(kind) || !enabled(kind,c) || item.busy)return null;
            const value=await inspect(tree,{force:true});if(!value || !same(c) || !value.allowed_actions.includes(kind))return null;
            const old=item.record;
            const cleanup=kind==='restore' && old?.kind==='archive' && value.cleanup_state==='pending' && value.active_operation?.id===old.id && value.active_operation.state==='archived';
            if(old && !finished(old) && !cleanup)return null;
            const id=host.crypto.randomUUID(),record={owner:c.owner,id,kind,project_id:tree.project_id,worktree_id:tree.id,body:{revision:value.revision,operation_id:id},result:null};
            return dispatch(item,record,c);
        }
        async function recover(tree){
            const c=context(),item=entry(tree,c),record=item.record;if(!record || record.rejected || item.busy)return null;
            const op=operation(record);
            if(op?.retry_action==='retry_same_operation' || !op && record.not_found)return dispatch(item,record,c);
            return check(tree);
        }
        return {enabled,inspect,mutate,recover,check,state:tree=>entry(tree),dispose(){disposed=true;for(const item of entries.values())stop(item);entries.clear();}};
    }
    function banner({document:doc,controller,getContext,notify=()=>{}}){
        const make=(tag,cls,text)=>{const node=doc.createElement(tag);node.className=cls;if(text!==undefined)node.textContent=text;return node;};
        const element=make('section','wt-lifecycle-banner'),title=make('strong','wt-lifecycle-title'),description=make('p','wt-description'),details=make('p','wt-description'),buttons=make('div','wt-actions');
        element.setAttribute('role','status');element.hidden=true;element.append(title,description,details,buttons);
        let scope='',tree=null,promise=null,disposed=false;
        const current=()=>{const c=getContext() || {};return {...c,tree:c.conversation?.managed_worktree_id && c.conversation.local_project?.id?{id:c.conversation.managed_worktree_id,project_id:c.conversation.local_project.id}:null};};
        const key=c=>JSON.stringify([c.owner,c.contextKey,c.conversation?.id,c.tree,c.available]);
        const supported=()=>controller.enabled('archive') || controller.enabled('restore');
        function available({whileApplying=false}={}){const c=current();if(!c.tree || !supported())return true;if(scope!==key(c) || !tree)return false;const item=controller.state(tree),op=operation(item.record);return item.phase==='ready' && item.value?.availability==='available' && !item.busy && (whileApplying || !item.completing) && !item.completionError && (!item.record || finished(item.record) || op?.kind==='archive' && op.state==='archived' && item.value.cleanup_state==='pending');}
        function render(){
            const c=current();if(disposed || !c.tree || !supported() || scope!==key(c)){element.hidden=true;return;}
            const item=controller.state(tree),value=item.value,op=operation(item.record);
            element.hidden=available() && value?.cleanup_state!=='pending';buttons.replaceChildren();if(element.hidden)return;
            element.setAttribute('aria-busy',String(item.busy || item.phase==='loading'));
            const view=item.phase==='ready'?value?.availability:'unavailable';
            const labels={restorable:['工作树已清空','此对话的工作树已被移除，以节省磁盘空间。'],gone:['当前工作目录缺失','此对话的工作目录已不存在。'],unavailable:['无法检查工作树状态','重试以验证此聊天的工作目录。'],available:['工作树可用','旧临时目录仍待清理，当前聊天可以继续。']};
            const words=item.busy || active.has(op?.state)?[Worktrees.operationLabel(op || {kind:'restore',state:'unknown'}),'正在确认原操作，请稍候。']:item.phase==='loading'?['正在检查工作树','正在确认此聊天的工作目录。']:item.completionError && view==='available'?['工作树已还原','页面内容仍待刷新，草稿已保留。']:labels[view];
            title.textContent=words[0];description.textContent=words[1];details.textContent=item.error || value?.error || value?.protection_reasons?.join('；') || '';
            const button=(text,run)=>{const node=make('button','wt-button',text);node.type='button';node.disabled=item.busy || item.phase==='loading';node.addEventListener('click',run);buttons.append(node);};
            if(value?.allowed_actions.includes('restore') && controller.enabled('restore'))button('还原工作树',()=>act(()=>controller.mutate('restore',tree)));
            if(item.record && !finished(item.record))button(op?.retry_action==='retry_same_operation'?'重试原操作':'查询原操作',()=>act(()=>controller.recover(tree)));
            else if(item.completionError)button('重新读取工作树',()=>sync({force:true}));
            else if(view==='unavailable' || view==='gone')button('重试',()=>sync({force:true}));
        }
        async function act(run){try{return await run();}catch(error){notify(error.message || '工作树状态暂未确认。');return null;}finally{render();}}
        function sync({force=false}={}){
            const c=current(),next=key(c);if(disposed)return Promise.resolve(false);
            const changed=scope!==next;scope=next;tree=c.tree;
            if(!tree || !supported()){element.hidden=true;return Promise.resolve(true);}
            if(promise && !changed && !force)return promise;
            if(!changed && !force){render();return Promise.resolve(available());}
            const selected=tree,ticket=next;
            const pending=controller.inspect(selected,{force:true}).then(()=>{if(scope!==ticket)return false;render();return available();}).finally(()=>{if(promise===pending)promise=null;});
            promise=pending;render();return pending;
        }
        async function ready(conversationId){const c=current();if(conversationId && conversationId!==c.conversation?.id)return false;const ticket=key(c);await sync({force:true});const okay=ticket===key(current()) && available();if(!okay)notify('工作树目录暂不可用，请先检查或还原工作树；草稿已保留。');return okay;}
        return {element,sync,render,available,ready,dispose(){disposed=true;element.remove();}};
    }
    return {create,lifecycle,finished,banner};
});
