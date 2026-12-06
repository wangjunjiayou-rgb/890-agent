(function(root,factory){
    'use strict';
    if(typeof module==='object' && module.exports)module.exports=factory();
    else root.ChatWorktrees=factory();
})(typeof window!=='undefined'?window:globalThis,function(){
    'use strict';
    const states=new Set(['creating','created','registering','ready','create_failed','registration_failed','unknown','snapshotting','archiving','archived','archive_failed','restoring','environment_pending','environment_running','environment_failed']);
    const active=new Set(['creating','created','registering','environment_pending','environment_running']);
    const labels={creating:'正在创建工作树',created:'已创建工作树',registering:'工作树已创建，正在关联聊天',ready:'已创建工作树',create_failed:'创建工作树未成功',registration_failed:'工作树已创建，关联待恢复',unknown:'正在确认原操作结果'};
    const worktreePath='M15.8 11.535c.367 0 .665.298.665.665v5a.665.665 0 0 1-.665.665h-5a.665.665 0 1 1 0-1.33h3.394l-3.565-3.564a.666.666 0 0 1 .942-.942l3.564 3.565V12.2c0-.367.298-.665.665-.665Zm0-9.4c.367 0 .665.298.665.665v5a.665.665 0 0 1-1.33 0V4.405l-5.128 5.128c-.323.324-.558.565-.842.74a2.668 2.668 0 0 1-.771.319c-.324.078-.662.073-1.12.073H1.93a.665.665 0 1 1 0-1.33h5.345c.52 0 .673-.005.809-.037.136-.033.266-.086.385-.16.12-.072.23-.177.598-.545l5.128-5.128H10.8a.665.665 0 0 1 0-1.33h5Z';
    const icon='<svg viewBox="0 0 20 20" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="'+worktreePath+'"/></svg>';
    const newChatIcon='<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 5.29883C8.28995 5.29883 8.52539 5.53427 8.52539 5.82422V7.47461H10.1758C10.4655 7.47487 10.7012 7.71021 10.7012 8C10.7012 8.28979 10.4655 8.52513 10.1758 8.52539H8.52539V10.1748C8.52539 10.4648 8.28995 10.7002 8 10.7002C7.71005 10.7002 7.47461 10.4648 7.47461 10.1748V8.52539H5.8252C5.53525 8.52539 5.2998 8.28995 5.2998 8C5.2998 7.71005 5.53525 7.47461 5.8252 7.47461H7.47461V5.82422C7.47461 5.53427 7.71005 5.29883 8 5.29883Z" fill="currentColor"/> <path fill-rule="evenodd" clip-rule="evenodd" d="M8 1.80762C11.575 1.80762 14.5254 4.55257 14.5254 8C14.5253 9.3817 13.9636 10.3597 13.4502 11.3633L13.8203 13.0381C13.9268 13.5182 13.4887 13.9417 13.0127 13.8184L11.2451 13.3594C10.2407 13.829 9.21523 14.1914 8 14.1914C4.42513 14.1914 1.4748 11.4473 1.47461 8C1.47461 4.55257 4.42502 1.80762 8 1.80762ZM8 2.8584C4.94756 2.8584 2.52539 5.18821 2.52539 8C2.52558 10.8116 4.94768 13.1416 8 13.1416C8.90842 13.1416 9.70752 12.8992 10.5576 12.5215L10.9248 12.3516L11.0332 12.3115C11.1067 12.2912 11.1833 12.2832 11.2598 12.2891L11.374 12.3086L12.6572 12.6406L12.3936 11.4541C12.3606 11.3057 12.3798 11.1502 12.4482 11.0146C13.0198 9.88293 13.4745 9.1334 13.4746 8C13.4746 5.18821 11.0524 2.8584 8 2.8584Z" fill="currentColor"/></svg>';
    const validId=value=>typeof value==='string' && value.length>0;
    const revision=value=>Number.isSafeInteger(value) && value>=0;
    const copy=value=>JSON.parse(JSON.stringify(value));
    function row(value){
        if(!value || !validId(value.id) || !validId(value.project_id) || !validId(value.root) || !validId(value.workspace_root) || !revision(value.revision) || !Array.isArray(value.attached_chat_ids) || value.attached_chat_ids.some(id=>!validId(id)) || !Array.isArray(value.protection_reasons) || !['not_requested','pending','running','succeeded','continued','failed','cancelled','unknown'].includes(value.setup?.status))throw new Error('工作树记录未能确认，请刷新。');
        return value;
    }
    function receipt(value,request){
        const op=value?.operation;
        if(!op || op.id!==request.id || op.kind!==request.kind || !states.has(op.state) || ![null,'retry_attach','retry_same_operation','check_operation','retry_environment'].includes(op.retry_action) || request.worktree_id && op.worktree_id!==request.worktree_id || value.worktree && (row(value.worktree).id!==op.worktree_id || value.worktree.project_id!==request.project_id) || value.conversation && value.conversation.id!==op.conversation_id || request.body?.conversation_id && op.conversation_id!==request.body.conversation_id || op.error!==null && (!op.error || typeof op.error.message!=='string' || typeof op.error.phase!=='string'))throw new Error('工作树操作结果未能确认，请查询原操作。');
        if(op.worktreeinclude_copied!==undefined && (op.kind!=='create' || !revision(op.worktreeinclude_copied)))throw new Error('工作树复制结果未能确认，请查询原操作。');
        if(op.state==='ready' && (!value.worktree || request.kind==='new_chat' && (!value.conversation || !validId(op.conversation_id) || value.conversation.local_project?.id!==request.project_id || value.conversation.managed_worktree_id!==op.worktree_id)))throw new Error('工作树关联结果未能确认，请查询原操作。');
        return value;
    }
    function operationLabel(op){
        if(op.state?.startsWith('environment_'))return ({environment_pending:'等待环境脚本',environment_running:'正在运行环境脚本',environment_failed:'工作树已保留，环境脚本未完成'})[op.state];
        if(op.kind==='create' && op.state==='creating' && op.upstream?.state==='refreshing')return '正在获取最新更改';
        if(op.kind==='create' && op.state==='creating' && op.upstream?.state==='stopping')return '正在停止获取，随后使用本地已有更改';
        if(op.kind==='archive')return ({snapshotting:'正在保存工作树快照',archiving:'正在归档工作树',archived:op.cleanup_state==='pending'?'工作树已归档，临时目录待清理':'工作树已归档',archive_failed:'工作树归档未完成'})[op.state] || '正在确认原归档结果';
        if(op.kind==='restore')return ({restoring:'正在还原工作树',registering:'工作树已还原，正在恢复聊天目录',ready:'工作树已还原'})[op.state] || '正在确认原还原结果';
        if(op.kind==='new_chat' && op.state==='ready')return '已在工作树中新建聊天';
        if(op.kind==='attach' && op.state==='ready')return '已关联聊天';
        return labels[op.state] || '正在确认原操作结果';
    }
    function copiedSummary(op){
        return op?.kind==='create' && revision(op.worktreeinclude_copied) && op.worktreeinclude_copied>0?`已从 .worktreeinclude 复制 ${op.worktreeinclude_copied} 个文件`:null;
    }
    function upstreamWarning(op){
        const warning='无法刷新上游，已使用本地缓存的 Git 状态。';
        return op?.kind==='create' && op.upstream?.state==='failed' && op.upstream.warning===warning?warning:null;
    }
    function endpoint(record){
        if(record.kind==='create')return '/worktrees';
        if(['archive','restore'].includes(record.kind))return '/worktrees/'+encodeURIComponent(record.worktree_id)+'/'+record.kind;
        return '/worktrees/'+encodeURIComponent(record.worktree_id)+(record.kind==='attach'?'/attachments':'/conversations');
    }
    function watchUpstream({api,record,host=globalThis,isCurrent,onChange}){
        let stopped=false,timer=null,value=null,busy=false,error=null,mutation=0;
        const current=()=>!stopped && isCurrent();
        const publish=response=>{const next=receipt(response,record);if(current()){value=next;error=null;onChange({operation:copy(next.operation),busy,error,skip});}};
        const schedule=()=>{if(current())timer=host.setTimeout(read,1000);};
        async function read(){
            timer=null;if(!current())return;const ticket=mutation;
            try{const response=await api.call('/worktree-operations/'+encodeURIComponent(record.id));if(ticket===mutation)publish(response);}
            catch(_){/* Initial intent may not yet exist. Never repeat create here. */}
            finally{schedule();}
        }
        async function skip(){
            if(!current() || busy || value?.operation.upstream?.can_skip!==true)return;
            busy=true;mutation++;onChange({operation:copy(value.operation),busy,error:null,skip});
            try{publish(await api.call('/worktree-operations/'+encodeURIComponent(record.id)+'/skip-upstream',{method:'POST',body:{},refreshToken:false}));}
            catch(failure){if(current())error=failure.message || '跳过更新尚未确认，请继续查询原创建操作。';}
            finally{mutation++;busy=false;if(current())onChange({operation:copy(value.operation),busy,error,skip});}
        }
        schedule();
        return {dispose(){stopped=true;if(timer!==null)host.clearTimeout(timer);timer=null;onChange(null);}};
    }
    function create({document:doc,host=globalThis,getContext,isCurrent=()=>true,onOpen=()=>{},notify=()=>{},lifecycle=null}){
        let disposed=false,epoch=0,loading=false,writing=false,timer=null,abort=null,context=null,project=null,rows=[];
        let environmentChooser=null;
        const environmentViews=new Map();
        const records=new Map(),refreshes=new Map(),watchers=new Set(),make=(tag,cls,text)=>{const node=doc.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node;};
        const button=(text,run,cls='wt-button')=>{const node=make('button',cls,text);node.type='button';node.addEventListener('click',run);return node;};
        const element=make('div','worktree-panel'),header=make('div','wt-header'),list=make('div','wt-list'),operations=make('div','wt-operations'),status=make('p','wt-status');status.setAttribute('role','status');
        const refresh=button('刷新',()=>load()),title=make('h3','wt-heading','Worktrees');header.append(title,refresh);
        const form=make('form','wt-create'),name=make('input','wt-input'),source=make('select','wt-input'),ref=make('input','wt-input');
        name.placeholder='名称（可选）';name.setAttribute('aria-label','工作树名称');name.maxLength=64;ref.placeholder='分支或引用';ref.setAttribute('aria-label','分支或引用');ref.hidden=true;
        for(const [value,text] of [['default','默认远端分支'],['branch','指定分支或引用'],['working-tree','当前工作区']]){const option=make('option','',text);option.value=value;source.append(option);}source.value='default';source.setAttribute('aria-label','工作树起始状态');
        source.addEventListener('change',()=>{ref.hidden=source.value!=='branch';update();});
        ref.addEventListener('input',update);name.addEventListener('input',update);
        const submit=make('button','wt-button wt-create-submit','新建本地工作树');submit.type='submit';form.append(name,source,ref,submit);
        form.addEventListener('submit',event=>{event.preventDefault();return createTree();});
        element.append(header,status,form,operations,list);
        const capture=()=>{const c=getContext();return c?.available===true && c.api && validId(c.owner)?{...c,projectId:c.projectId || null,conversationId:c.conversationId || null}:null;};
        const current=c=>{const now=capture();return !disposed && isCurrent() && c && now && c.owner===now.owner && c.api===now.api && c.projectId===now.projectId && c.contextKey===now.contextKey && c.conversationId===now.conversationId;};
        const locked=()=>loading || writing || !current(context) || getContext()?.busy===true;
        const unresolved=(kind,treeId)=>[...records.values()].some(record=>!record.rejected && record.kind===kind && record.project_id===(project?.id || context?.projectId || record.project_id) && (!treeId || record.worktree_id===treeId) && !['ready','create_failed'].includes(record.result?.operation.state));
        const storageKey=(owner,id)=>'890-worktree-operation:'+encodeURIComponent(owner)+':'+encodeURIComponent(id);
        const save=record=>{try{host.sessionStorage?.setItem(storageKey(record.owner,record.id),JSON.stringify(record));}catch(_){}};
        function restore(c){
            records.clear();const storage=host.sessionStorage,prefix=storageKey(c.owner,'');
            try{for(let i=0;i<(storage?.length || 0);i++){
                const key=storage.key(i);if(!key?.startsWith(prefix))continue;
                const record=JSON.parse(storage.getItem(key));
                if(record?.owner!==c.owner || !validId(record.id) || !['create','attach','new_chat'].includes(record.kind) || record.body?.operation_id!==record.id || c.projectId && record.project_id!==c.projectId || record.kind!=='create' && !validId(record.worktree_id))continue;
                if(record.result)receipt(record.result,record);
                records.set(record.id,record);
            }}catch(_){status.textContent='部分工作树操作记录无法读取，请刷新列表确认。';}
        }
        function update(){
            const blocked=locked();refresh.disabled=loading || writing || !current(context);form.hidden=!project;
            environmentChooser?.setBusy(blocked);
            submit.disabled=blocked || !project || environmentChooser && !environmentChooser.ready() || unresolved('create') || source.value==='branch' && !ref.value.trim();
            for(const field of [name,source,ref])field.disabled=blocked;
            element.setAttribute('aria-busy',String(loading || writing));
        }
        function stopTimer(){if(timer!==null){host.clearTimeout(timer);timer=null;}}
        function schedule(){
            stopTimer();if(!current(context))return;
            const pending=[...records.values()].some(record=>active.has(record.result?.operation.state));
            timer=host.setTimeout(async()=>{timer=null;if(!current(context))return;if(pending){for(const record of [...records.values()])if(active.has(record.result?.operation.state))await check(record);}else await load();},pending?1000:60000);
        }
        function environmentView(id){
            if(!host.ChatLocalEnvironments || getContext()?.api?.status?.capabilities?.local_environments!==true)return null;
            if(!environmentViews.has(id)){
                const view=host.ChatLocalEnvironments.operation({document:doc,host,getContext,isCurrent,operationId:id,onChange:value=>{
                    const record=records.get(id);
                    if(record && value.parent_state!==record.result?.operation.state && !writing)check(record);
                    if(!record && lifecycle)for(const tree of rows){
                        const item=lifecycle.state(tree),op=item.record?.observed || item.record?.result?.operation;
                        if(item.record?.id===id && op?.state!==value.parent_state && !item.busy)lifecycle.check(tree);
                    }
                }});
                environmentViews.set(id,view);view.refresh();
            }
            return environmentViews.get(id);
        }
        function render(){
            list.replaceChildren();operations.replaceChildren();
            const chats=new Map((getContext()?.conversations || []).map(chat=>[chat.id,chat]));
            const groups=new Map();for(const tree of rows){if(!groups.has(tree.project_id))groups.set(tree.project_id,[]);groups.get(tree.project_id).push(tree);}
            for(const [projectId,trees] of groups){
                const group=make('section','wt-group'),heading=make('h4','wt-repository',project?.id===projectId?project.path:(getContext()?.projects || []).find(item=>item.id===projectId)?.path || '未知代码仓库');group.append(heading);
                for(const tree of trees.sort((a,b)=>b.attached_chat_ids.length-a.attached_chat_ids.length)){
                    const item=make('div','wt-row'),top=make('div','wt-row-top'),text=make('div','wt-row-copy'),actions=make('div','wt-actions');
                    text.append(make('div','wt-row-title','工作树'),make('div','wt-path',tree.workspace_root),make('div','wt-description','使用相同文件和分支开始全新聊天'));
                    const life=lifecycle && (lifecycle.enabled('archive') || lifecycle.enabled('restore'))?lifecycle.state(tree):null;
                    const usable=!life || life.phase==='ready' && life.value?.availability==='available' && !life.busy;
                    const start=button('在此工作树中新建聊天',()=>newChat(tree),'wt-button wt-new-chat');const symbol=make('span','wt-icon');symbol.innerHTML=newChatIcon;start.append(symbol);start.disabled=locked() || unresolved('new_chat',tree.id) || tree.status!=='ready' || !usable;actions.append(start);
                    if(context?.conversationId && !tree.attached_chat_ids.includes(context.conversationId)){
                        const attach=button('关联当前聊天',()=>attachChat(tree,context.conversationId));attach.disabled=locked() || unresolved('attach',tree.id) || tree.status!=='ready' || !usable;actions.append(attach);
                    }
                    if(life){
                        for(const kind of life.value?.allowed_actions || [])if(lifecycle.enabled(kind)){
                            const action=button(kind==='archive'?'归档工作树':'还原工作树',()=>lifecycleAction(tree,kind));action.disabled=locked() || life.busy || life.phase!=='ready';actions.append(action);
                        }
                        const op=life.record?.observed || life.record?.result?.operation;
                        if(life.record && !life.record.rejected && (op?.retry_action || !op)){
                            const retry=button(op?.retry_action==='retry_same_operation'?'重试原操作':'查询原操作',()=>lifecycleAction(tree));retry.disabled=locked() || life.busy;actions.append(retry);
                        }
                        const stateText=life.error || life.value?.error || life.value?.protection_reasons?.join('；');
                        if(stateText)text.append(make('p','wt-description',stateText));
                        if(op)text.append(make('p','wt-status',operationLabel(op)));
                        if(life.value?.allowed_actions.includes('archive'))text.append(make('p','wt-description','归档会保存本地更改和未推送提交的快照，然后移除工作树。聊天记录会保留。'));
                        if(life.value?.availability==='restorable')text.append(make('p','wt-description','工作树已清空，可从已保存的快照还原。'));
                        if(life.value?.cleanup_state==='pending')text.append(make('p','wt-description','旧临时目录待清理；请使用原操作重试清理。'));
                    }
                    top.append(text,actions);item.append(top);
                    if(life?.record?.id){const view=environmentView(life.record.id);if(view)item.append(view.element);}
                    const links=make('div','wt-conversations');links.append(make('div','wt-description','已知对话'));
                    if(!tree.attached_chat_ids.length)links.append(make('div','wt-description','未找到关联到此工作树的对话'));
                    for(const id of tree.attached_chat_ids){const chat=chats.get(id),link=button(chat?.title || '无标题对话',()=>{if(current(context))return onOpen(id);},'wt-chat-link');if(chat?.pinned)link.title='已置顶';links.append(link);}
                    item.append(links);group.append(item);
                }
                list.append(group);
            }
            if(!rows.length && !loading)list.append(make('p','wt-empty','尚无工作树'));
            for(const record of records.values()){
                const refreshing=refreshes.get(record.id),op=refreshing?.operation || record.result?.operation || {kind:record.kind,state:'unknown',retry_action:record.not_found?'retry_same_operation':'check_operation'},box=make('div','wt-operation');box.setAttribute('data-operation-id',record.id);
                box.append(make('div','wt-operation-title',record.rejected?'请求未受理，请修改后重试':operationLabel(op)));
                const copied=copiedSummary(op);if(copied)box.append(make('p','wt-description wt-copy-summary',copied));
                const warning=upstreamWarning(op);if(warning)box.append(make('p','wt-description wt-upstream-warning',warning));
                if(refreshing?.error)box.append(make('p','wt-description',refreshing.error));
                if(op.upstream?.can_skip===true && refreshing){const skip=button('跳过更新',refreshing.skip);skip.title='停止获取，并使用本地已有的更改创建工作树';skip.disabled=refreshing.busy || !current(context);box.append(skip);}
                if(op.error?.message)box.append(make('p','wt-description',op.error.message));
                if(op.state==='ready' && record.kind==='new_chat')box.append(button('打开聊天',()=>{if(current(context))return onOpen(op.conversation_id); }));
                if(op.retry_action && !record.rejected){
                    const retry=button(op.retry_action==='retry_attach'?'重试关联':op.retry_action==='retry_same_operation'?'重试原操作':'查询原操作',()=>recover(record));retry.disabled=locked();box.append(retry);
                }
                if(active.has(op.state))box.setAttribute('aria-busy','true');
                const environment=record.body?.environment || op.environment || op.state?.startsWith('environment_');
                if(environment){const view=environmentView(record.id);if(view)box.append(view.element);}
                operations.append(box);
            }
            update();
        }
        async function load(){
            stopTimer();abort?.abort();const c=capture(),ticket=++epoch;context=c;project=null;rows=[];
            if(!current(c)){status.textContent='当前服务尚不支持托管工作树。';render();return false;}
            abort=new host.AbortController();loading=true;status.textContent='正在获取工作树详细信息…';restore(c);render();
            try{
                const value=await c.api.call('/worktrees'+(c.projectId?'?project_id='+encodeURIComponent(c.projectId):''),{signal:abort.signal});
                if(ticket!==epoch || !current(c))return false;
                if(!value || !Array.isArray(value.worktrees) || c.projectId && (value.project?.id!==c.projectId || !revision(value.project.revision)))throw new Error('工作树项目来源未能确认，请刷新。');
                rows=value.worktrees.map(row);if(c.projectId && rows.some(tree=>tree.project_id!==c.projectId))throw new Error('工作树项目来源未能确认，请刷新。');
                project=value.project;status.textContent='';
                if(environmentChooser)await environmentChooser.load(project);
                if(lifecycle)await Promise.all(rows.map(tree=>lifecycle.inspect(tree,{force:true})));
            }catch(error){if(ticket!==epoch || !current(c))return false;status.textContent=error.message || '无法加载工作树';}
            finally{if(ticket===epoch && current(c)){loading=false;render();schedule();}}
            return true;
        }
        function makeRecord(kind,body,tree){
            const id=host.crypto.randomUUID(),c=context;
            return {owner:c.owner,id,kind,project_id:tree?.project_id || project.id,worktree_id:tree?.id || null,body:{...body,operation_id:id},result:null};
        }
        function rememberResult(record,value){
            record.result=copy(receipt(value,record));save(record);
            if(value.worktree){const index=rows.findIndex(tree=>tree.id===value.worktree.id);if(index<0)rows.push(value.worktree);else rows[index]=value.worktree;}
        }
        async function dispatch(record){
            if(locked())return null;const c=context;writing=true;records.set(record.id,record);save(record);render();
            const watcher=record.kind==='create'?watchUpstream({api:c.api,record,host,isCurrent:()=>current(c),onChange:value=>{if(!current(c))return;if(value)refreshes.set(record.id,value);else refreshes.delete(record.id);render();}}):null;
            if(watcher)watchers.add(watcher);
            let value=null;
            try{
                value=receipt(await c.api.call(endpoint(record),{method:'POST',body:copy(record.body),refreshToken:false}),record);
                // Save the receipt for the captured owner even if navigation changed while the write completed.
                record.result=copy(value);save(record);
                if(!current(c))return value;rememberResult(record,value);status.textContent='';
                if(record.kind==='attach' && value.operation.state==='ready')for(const previous of records.values())if(previous.kind==='create' && previous.result?.operation.worktree_id===record.worktree_id && previous.result.operation.conversation_id===value.operation.conversation_id && previous.result.operation.state==='registration_failed')await check(previous,true);
                if(record.kind==='new_chat' && value.operation.state==='ready')await onOpen(value.operation.conversation_id,value.conversation);
            }catch(error){
                if(current(c))status.textContent=error.message || '操作结果未确认，请查询原操作。';
                if([400,409].includes(error.status)){record.rejection_status=error.status;save(record);}
                // A missing or invalid reply does not authorize a second create.
            }finally{watcher?.dispose();watchers.delete(watcher);writing=false;if(current(context)){render();schedule();}}
            return value;
        }
        async function check(record,afterWrite=false){
            if(!current(context) || writing && !afterWrite)return null;const c=context;let value=null;
            try{
                value=receipt(await c.api.call('/worktree-operations/'+encodeURIComponent(record.id)),record);
                record.result=copy(value);save(record);if(current(c)){rememberResult(record,value);status.textContent='';}
            }catch(error){
                if(error.status===404 && !record.result){record.not_found=true;record.rejected=[400,409].includes(record.rejection_status);save(record);}
                if(current(c))status.textContent=record.rejected?'请求未受理，请修改后重试。':error.message || '原操作结果仍未确认，请稍后查询。';
            }
            finally{if(current(c)){render();schedule();}}return value;
        }
        async function recover(record){
            if(locked())return null;
            const op=record.result?.operation;
            if(op?.retry_action==='retry_same_operation' || !op && record.not_found && !record.rejected)return dispatch(record);
            if(op?.retry_action==='retry_attach'){
                const tree=record.result?.worktree;
                if(!tree || !validId(op.conversation_id)){status.textContent='关联目标未能确认，请查询原操作。';return check(record);}
                return attachChat(tree,op.conversation_id);
            }
            return check(record);
        }
        async function createTree(){
            if(locked() || !project || unresolved('create') || source.value==='branch' && !ref.value.trim())return null;
            const body={project_id:project.id,project_revision:project.revision};
            if(name.value.trim())body.name=name.value.trim();
            if(source.value==='branch')body.starting_state={type:'branch',ref:ref.value.trim()};
            else if(source.value==='working-tree')body.starting_state={type:'working-tree'};
            if(context.conversationId)body.conversation_id=context.conversationId;
            if(environmentChooser){try{const selected=environmentChooser.selection();if(selected!==undefined)body.environment=selected;}catch(error){status.textContent=error.message;return null;}}
            return dispatch(makeRecord('create',body));
        }
        const newChat=tree=>locked() || unresolved('new_chat',tree.id)?null:dispatch(makeRecord('new_chat',{revision:tree.revision},tree));
        const attachChat=(tree,conversationId)=>locked() || unresolved('attach',tree.id)?null:dispatch(makeRecord('attach',{revision:tree.revision,conversation_id:conversationId},tree));
        async function lifecycleAction(tree,kind){
            if(locked() || !lifecycle)return null;const captured=context;
            try{return kind?await lifecycle.mutate(kind,tree):await lifecycle.recover(tree);}
            catch(error){if(current(captured))notify(error.message || '工作树操作暂未完成。');return null;}
            finally{if(current(captured))await load();}
        }
        if(host.ChatLocalEnvironments){environmentChooser=host.ChatLocalEnvironments.chooser({document:doc,host,getContext,isCurrent,onChange:update});form.append(environmentChooser.element);}
        return {element,load,createTree,newChat,attachChat,check,recover,refresh:()=>{if(current(context))render();},dispose(){disposed=true;epoch++;abort?.abort();stopTimer();environmentChooser?.dispose();for(const view of environmentViews.values())view.dispose();for(const watcher of watchers)watcher.dispose();watchers.clear();}};
    }
    function dialog({document:doc,host=globalThis,getContext,onOpen,notify,lifecycle=null}){
        const node=doc.createElement('dialog');node.className='worktree-dialog';node.setAttribute('aria-label','Worktrees');
        const close=doc.createElement('button');close.type='button';close.className='wt-close';close.textContent='×';close.setAttribute('aria-label','关闭工作树');node.append(close);doc.body.append(node);
        let controller=null,returnFocus=null,projectId=null;
        function dismiss(){controller?.dispose();controller=null;if(node.open)node.close();returnFocus?.focus();}
        close.addEventListener('click',dismiss);node.addEventListener('cancel',event=>{event.preventDefault();dismiss();});
        return {open(project){controller?.dispose();projectId=project?.id || getContext()?.projectId || null;returnFocus=doc.activeElement;controller=create({document:doc,host,getContext:()=>({...getContext(),projectId}),isCurrent:()=>node.open,onOpen:async(...args)=>{dismiss();return onOpen(...args);},notify,lifecycle});node.replaceChildren(close,controller.element);if(!node.open)node.showModal();return controller.load();},refresh:()=>controller?.refresh(),close:dismiss,dispose(){dismiss();node.remove();}};
    }
    async function prepareFirstSend({api,owner,projectId,state,save,isCurrent,host=globalThis,onProgress=()=>{},onUpstream=null,onOperation=()=>{}}){
        if(state.owner!==owner || state.project_id!==projectId)throw new Error('工作树请求属于原项目，请返回原项目恢复。');
        const checkpoint=()=>{if(!isCurrent())throw new Error('工作树创建记录已保留，请返回原页面继续。');};
        async function persist(){await save(copy(state));checkpoint();}
        async function perform(record,fresh){
            const watcher=record.kind==='create' && onUpstream?watchUpstream({api,record,host,isCurrent,onChange:value=>{if(isCurrent()){onUpstream(value);if(value)onProgress(value.error || [operationLabel(value.operation),copiedSummary(value.operation)].filter(Boolean).join(' · '));}}}):null;
            try{
            let value=record.result;
            const publish=async response=>{value=receipt(response,record);record.result=copy(value);await persist();onProgress([operationLabel(value.operation),copiedSummary(state.create?.result?.operation),upstreamWarning(state.create?.result?.operation)].filter(Boolean).join(' · '));};
            checkpoint();onOperation(record);
            if(fresh){
                // Persist the exact operation body before any request can reach the server.
                await persist();
                await publish(await api.call(endpoint(record),{method:'POST',body:copy(record.body),refreshToken:false}));
            }else{
                try{await publish(await api.call('/worktree-operations/'+encodeURIComponent(record.id)));}
                catch(error){
                    if(error.status!==404)throw error;
                    checkpoint();await publish(await api.call(endpoint(record),{method:'POST',body:copy(record.body),refreshToken:false}));
                }
                if(value.operation.retry_action==='retry_same_operation'){checkpoint();await publish(await api.call(endpoint(record),{method:'POST',body:copy(record.body),refreshToken:false}));}
            }
            while(active.has(value.operation.state)){
                await new Promise(resolve=>host.setTimeout(resolve,1000));checkpoint();
                await publish(await api.call('/worktree-operations/'+encodeURIComponent(record.id)));
            }
            if(value.operation.state!=='ready')throw new Error(value.operation.error?.message || operationLabel(value.operation));
            return value;
            }finally{watcher?.dispose();}
        }
        checkpoint();
        let fresh=!state.create;
        if(fresh){
            const catalog=await api.call('/worktrees?project_id='+encodeURIComponent(projectId));checkpoint();
            if(catalog?.project?.id!==projectId || !revision(catalog.project.revision))throw new Error('工作树项目来源未能确认，请刷新。');
            const id=host.crypto.randomUUID();state.create={owner,id,kind:'create',project_id:projectId,worktree_id:null,body:{project_id:projectId,project_revision:catalog.project.revision,operation_id:id,...(state.starting_state?{starting_state:copy(state.starting_state)}:{}),...(state.environment!==undefined?{environment:copy(state.environment)}:{})},result:null};
        }
        const created=await perform(state.create,fresh);checkpoint();
        fresh=!state.chat;
        if(fresh){const id=host.crypto.randomUUID();state.chat={owner,id,kind:'new_chat',project_id:projectId,worktree_id:created.worktree.id,body:{revision:created.worktree.revision,operation_id:id},result:null};}
        const bound=await perform(state.chat,fresh);checkpoint();
        return {conversation:bound.conversation,worktree:bound.worktree};
    }
    function executionProject(value,conversation){
        const project=value?.execution_project;
        if(value?.source_project_id!==conversation?.local_project?.id || value?.worktree_id!==conversation?.managed_worktree_id || !project || !validId(project.id) || !validId(project.name) || !validId(project.path) || project.id===conversation.local_project.id || project.path===conversation.local_project.path)throw new Error('工作树执行目录未能确认，请重新加载原聊天。');
        return {id:project.id,name:project.name,path:project.path};
    }
    function workspaceContext({getContext,onChange=()=>{},notify=()=>{}}){
        let identity='',entry=null,controller=null,disposed=false;
        const key=value=>JSON.stringify([value.owner,value.navigation,value.conversation?.id,value.conversation?.managed_worktree_id,value.conversation?.local_project,value.ready!==false]);
        const state=()=>getContext() || {};
        function get(){
            const value=state();
            if(!value.conversation?.managed_worktree_id)return value.conversation?.local_project || (!value.conversation?.id?value.draftProject:null) || null;
            return !disposed && key(value)===identity && entry?.status==='ready'?entry.project:null;
        }
        function sync({retry=false}={}){
            const value=state(),next=key(value);
            if(disposed)return Promise.resolve(null);
            if(next===identity && !retry)return entry?.promise || Promise.resolve(get());
            controller?.abort();controller=null;identity=next;entry=null;
            if(!value.conversation?.managed_worktree_id)return Promise.resolve(get());
            if(value.ready===false){entry={status:'waiting'};return Promise.resolve(null);}
            const current=entry={status:'loading',project:null},signal=(controller=new AbortController()).signal;
            const valid=()=>!disposed && entry===current && key(state())===next && !signal.aborted;
            current.promise=Promise.resolve().then(()=>value.api.call('/conversations/'+encodeURIComponent(value.conversation.id)+'/worktree-context',{signal})).then(result=>{
                if(!valid())return null;current.project=executionProject(result,value.conversation);current.status='ready';onChange();return current.project;
            }).catch(error=>{if(valid()){current.status='failed';current.error=error.message;notify(error.message || '工作树执行目录暂未确认。');onChange();}return null;});
            return current.promise;
        }
        return {get,sync,status:()=>key(state())===identity?entry?.status || 'local':'loading',dispose(){disposed=true;controller?.abort();entry=null;}};
    }
    return {create,dialog,prepareFirstSend,row,receipt,operationLabel,endpoint,icon,executionProject,workspaceContext};
});
