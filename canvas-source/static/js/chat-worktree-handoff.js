(function(root){
    'use strict';
    const states=['prepared','source_stop','git','fork','publish','server_migration','client_migration','source_archive','completed','failed','unknown'];
    const actions=[null,'continue_operation','check_operation','submit_client_state'];
    const warnings=['composer_changed','workspace_changed','attachment_unavailable','annotation_unavailable'];
    const key=value=>typeof value==='string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);
    const copy=value=>JSON.parse(JSON.stringify(value));
    const descriptor=value=>value && typeof value.id==='string' && value.id && typeof value.path==='string' && value.path;
    const isRestoredFailure=operation=>operation?.state==='failed' && operation.phase==='git'
        && operation.git?.state==='failed' && operation.git.rollback==='completed'
        && operation.retry_action===null && operation.error?.code==='git_failed_rolled_back'
        && operation.child?.published===false && operation.child.conversation_id===null;
    function composerTransfer({operation,snapshot,targetDraft,freshSettings,sidebarProject,targetMessageIds=[],reviewSnapshot}){
        const binding=operation?.binding,sourceId=operation?.source_conversation_id,targetId=operation?.child?.conversation_id;
        if(!key(operation?.id) || !sourceId || !targetId || sourceId===targetId || operation.child.published!==true || binding?.target_conversation_id!==targetId || !descriptor(binding.source_execution_project) || !descriptor(binding.target_execution_project) || sidebarProject?.id!==binding.source_project_id || typeof snapshot?.text!=='string' || typeof reviewSnapshot!=='function')throw new Error('交接草稿绑定尚未确认。');
        const marker={operation_id:operation.id,source_id:sourceId};
        if(targetDraft?.handoff_source?.operation_id===marker.operation_id && targetDraft.handoff_source.source_id===marker.source_id)return {state:'completed',warnings:[],draft:null};
        if(targetDraft!=null)return {state:'partial',warnings:['composer_changed'],draft:null};
        if(snapshot.queue_edit)throw new Error('请先处理原聊天的队列编辑，草稿尚未迁移。');
        const draft={},codes=new Set();
        for(const field of ['text','pasted_text','refs','local_refs','skill','hidden_review_comments'])if(snapshot[field]!==undefined)draft[field]=copy(snapshot[field]);
        const messages=new Set(targetMessageIds);
        draft.annotations=(snapshot.annotations || []).map(item=>{
            const value=copy(item);
            if(value.source?.conversation_id===sourceId && messages.has(value.source.message_id))value.source.conversation_id=targetId;
            else if(value.source?.conversation_id===sourceId)codes.add('annotation_unavailable');
            return value;
        });
        draft.review_comments=reviewSnapshot(snapshot.review_comments || []).map(item=>{
            if(item.source.conversation_id!==sourceId || item.source.project_id!==binding.source_execution_project.id){codes.add('annotation_unavailable');return item;}
            return {...item,localWorkspaceRoot:binding.target_execution_project.path,source:{...item.source,project_id:binding.target_execution_project.id,conversation_id:targetId}};
        });
        // These are the original diff's historical labels, not current file proof.
        draft.agent_draft={project:copy(sidebarProject),workdir:binding.target_execution_project.path};
        for(const field of ['mode','access_mode','permission_source','plugin_ids'])if(snapshot.agent_draft?.[field]!==undefined)draft.agent_draft[field]=copy(snapshot.agent_draft[field]);
        if(snapshot.request_settings && freshSettings==null)throw new Error('目标聊天配置尚未核对，草稿已保留。');
        if(freshSettings!=null)draft.request_settings=copy(freshSettings);
        draft.handoff_source=marker;
        return {state:codes.size?'partial':'completed',warnings:[...codes],draft};
    }
    function describe(operation){
        if(isRestoredFailure(operation))return '交接失败，原工作区已恢复。可以继续原聊天或重新交接。';
        if(operation?.git?.state==='completed' && operation.state==='failed' && !operation.child?.published)return 'Git 改动已迁移，聊天尚未切换。请核对原操作。';
        return {prepared:'准备交接',source_stop:'正在停止原任务',git:'正在迁移 Git 改动',fork:'正在创建目标聊天',publish:'正在绑定目标聊天',server_migration:'正在迁移聊天附属状态',client_migration:'正在保存草稿和工作区',source_archive:'正在归档原聊天',completed:'聊天交接完成',failed:'聊天交接未完成，请核对原操作',unknown:'正在核对原操作；不会重复迁移'}[operation?.state] || '正在读取交接状态';
    }
    function branchSelectionError(plan,selection){
        if(plan?.direction!=='to-worktree')return '';
        const branch=selection.worktree_branch,source=plan.branches?.source;
        if(typeof branch!=='string' || !branch.trim())return '请输入工作树分支。';
        if(branch===plan.branches?.default)return '工作树分支不能使用默认分支。';
        const keep=selection.local_branch || (branch!==source?source:null);
        if(!keep || keep===branch)return '请选择与工作树分支不同的本地保留分支。';
        return '';
    }
    function create({getContext,captureClientState,migrateClientState,storage=root.sessionStorage,newKey=()=>root.crypto.randomUUID(),lockManager=root.navigator?.locks,onChange=()=>{},onCompleted=()=>{},notify=()=>{}}){
        const pending=new Set(),records=new Map();
        const scope=()=>{const value=getContext();return value?.available && value.owner && key(value.clientId) && value.api?.call?{...value}:null;};
        const same=value=>{const now=scope();return now && now.owner===value.owner && now.clientId===value.clientId && now.api===value.api;};
        const current=value=>same(value) && getContext().contextKey===value.contextKey;
        const storageKey=(value,id)=>'890:worktree-handoff:'+encodeURIComponent(value.owner)+':'+encodeURIComponent(value.clientId)+':'+encodeURIComponent(id);
        function read(value,id){
            const name=storageKey(value,id);if(records.has(name))return records.get(name);
            const raw=storage.getItem(name);if(raw===null)return null;
            const item=JSON.parse(raw);
            if(item?.owner!==value.owner || item.clientId!==value.clientId || item.source!==id || !key(item.request?.operation_id) || typeof item.request.plan_id!=='string' || !Number.isSafeInteger(item.request.revision))throw new Error('交接记录无法核对，请保留原记录。');
            records.set(name,item);return item;
        }
        function save(value,item){
            const name=storageKey(value,item.source),raw=JSON.stringify(item);storage.setItem(name,raw);
            if(storage.getItem(name)!==raw)throw new Error('交接记录未能保存，请保留原页面后重试。');
            records.set(name,item);if(same(value))onChange(copy(item));
        }
        function accept(value,item,operation){
            if(operation?.id!==item.request.operation_id || operation.source_conversation_id!==item.source || operation.direction!==item.direction || !Number.isSafeInteger(operation.revision) || operation.revision<0 || !states.includes(operation.state) || !actions.includes(operation.retry_action))throw new Error('交接操作回执身份无法核对。');
            if(operation.child?.published){
                const binding=operation.binding;
                if(typeof operation.child.conversation_id!=='string' || !operation.child.conversation_id || operation.child.conversation_id===item.source || binding?.target_conversation_id!==operation.child.conversation_id || binding.source_project_id!==item.sourceProject || !descriptor(binding.source_execution_project) || !descriptor(binding.target_execution_project) || binding.source_execution_project.id!==item.sourceExecution.id || binding.source_execution_project.path!==item.sourceExecution.path)throw new Error('交接目标绑定无法核对。');
                if(item.operation?.child?.published && (item.operation.child.conversation_id!==operation.child.conversation_id || ['source_execution_project','target_execution_project'].some(name=>['id','path'].some(field=>item.operation.binding[name][field]!==binding[name][field]))))throw new Error('交接目标绑定已改变，请核对原操作。');
            }
            if(operation.state==='completed' && (operation.child?.published!==true || operation.git?.state!=='completed' || operation.source_archive?.state!=='completed' || !['completed','partial'].includes(operation.migration?.client?.state)))throw new Error('聊天交接尚未全部确认。');
            if(item.operation && operation.revision<item.operation.revision)throw new Error('交接回执已过期，请重新读取原操作。');
            const next={...item,notFound:false,operation:copy(operation)};save(value,next);Object.assign(item,next);return operation;
        }
        async function plan(id){const value=scope();if(!value)return null;const result=await value.api.call('/conversations/'+encodeURIComponent(id)+'/handoff');if(!current(value))return null;return result;}
        async function observe(value,item){
            let result;
            try{result=await value.api.call('/handoff-operations/'+encodeURIComponent(item.request.operation_id));}
            catch(error){if(error.status===404 && !item.operation && same(value)){const next={...item,notFound:true};save(value,next);Object.assign(item,next);}throw error;}
            if(!same(value))return null;return accept(value,item,result);
        }
        async function client(value,item,operation){
            if(!operation.child?.published || operation.phase!=='client_migration' || operation.migration?.client?.state!=='pending' || !Number.isSafeInteger(operation.migration.client.revision))throw new Error('目标聊天尚未完成发布，草稿未迁移。');
            if(!item.ack){
                const result=await migrateClientState({operation:copy(operation),snapshot:copy(item.snapshot),owner:value.owner,clientId:value.clientId,isCurrent:()=>current(value),isOwner:()=>same(value)});
                if(!same(value))return null;
                if(!['completed','partial'].includes(result?.state) || !Array.isArray(result.warnings) || result.warnings.some(code=>!warnings.includes(code)) || new Set(result.warnings).size!==result.warnings.length || result.state==='completed' && result.warnings.length)throw new Error('草稿迁移尚未确认，原操作已保留。');
                const next={...item,ack:{revision:operation.migration.client.revision,client_id:value.clientId,state:result.state,warnings:[...result.warnings]}};save(value,next);Object.assign(item,next);
            }
            if(item.ack.revision!==operation.migration.client.revision)throw new Error('草稿迁移回执版本已改变，请核对原操作。');
            const result=await value.api.call('/handoff-operations/'+encodeURIComponent(item.request.operation_id)+'/client-state',{method:'POST',body:copy(item.ack)});
            if(!same(value))return null;
            if(result?.id!==item.request.operation_id || result.source_conversation_id!==item.source || result.migration?.client?.revision!==item.ack.revision || result.migration.client.state!==item.ack.state || JSON.stringify(result.migration.client.warnings)!==JSON.stringify(item.ack.warnings))throw new Error('客户端迁移确认回执无法核对。');
            // An idempotent ACK is historical. Only a fresh GET drives the next action.
            return observe(value,item);
        }
        async function finish(value,item,operation){
            const seen=new Set();
            for(let step=0;operation && same(value) && step<states.length;step++){
                const stamp=operation.revision+':'+operation.state;
                if(seen.has(stamp))throw new Error('交接阶段未前进，请查询原操作。');seen.add(stamp);
                if(operation.retry_action==='submit_client_state'){operation=await client(value,item,operation);continue;}
                if(operation.retry_action!=='continue_operation')break;
                const result=await value.api.call('/conversations/'+encodeURIComponent(item.source)+'/handoff',{method:'POST',body:copy(item.request)});if(!same(value))return null;operation=accept(value,item,result);
            }
            if(operation?.state==='completed' && !item.opened && current(value)){
                if(await onCompleted({operation:copy(operation),isCurrent:()=>current(value)})!==false && same(value)){const next={...item,opened:true};save(value,next);Object.assign(item,next);}
            }
            return operation;
        }
        async function locked(id,work){
            const value=scope();if(!value || !id)return null;const name=storageKey(value,id);if(pending.has(name))return null;
            pending.add(name);onChange();
            try{
                if(!lockManager?.request)throw new Error('此页面无法安全协调聊天交接，请保留草稿后重试。');
                return await lockManager.request('890:handoff:'+value.owner+':'+id,{ifAvailable:true},async lock=>lock && same(value)?work(value):null);
            }catch(error){if(same(value))notify(error.message || '交接状态未确认，请查询原操作。');return null;}
            finally{pending.delete(name);if(same(value))onChange();}
        }
        function start(id,selection={}){return locked(id,async value=>{
            if(read(value,id))throw new Error('此聊天已有交接记录，请查询或继续原操作。');
            const available=await value.api.call('/conversations/'+encodeURIComponent(id)+'/handoff');if(!current(value))return null;
            if(available?.available!==true || !Number.isSafeInteger(available.revision) || available.revision<0 || typeof available.plan_id!=='string' || !available.plan_id || !['to-local','to-worktree'].includes(available.direction) || !available.source_project_id || !descriptor(available.source_execution_project))throw new Error(available?.reason || '当前聊天暂时无法交接。');
            if(Object.keys(selection).some(name=>!['worktree_branch','local_branch'].includes(name)) || available.direction==='to-local' && Object.keys(selection).length || available.direction==='to-worktree' && (typeof selection.worktree_branch!=='string' || !selection.worktree_branch.trim() || selection.local_branch!==undefined && !available.branches?.local_choices?.includes(selection.local_branch)))throw new Error('交接分支选择无法核对，请重新选择。');
            const branchError=branchSelectionError(available,selection);if(branchError)throw new Error(branchError);
            const snapshot=await captureClientState({sourceId:id,owner:value.owner,clientId:value.clientId,isCurrent:()=>current(value)});if(!current(value))return null;
            if(snapshot===false || snapshot===undefined)throw new Error('原聊天草稿尚未保存，交接没有开始。');
            const request={revision:available.revision,operation_id:newKey(),plan_id:available.plan_id,...selection};if(!key(request.operation_id))throw new Error('无法创建交接操作标识。');
            const item={owner:value.owner,clientId:value.clientId,source:id,direction:available.direction,sourceProject:available.source_project_id,sourceExecution:copy(available.source_execution_project),request,snapshot:copy(snapshot)};save(value,item);
            const result=await value.api.call('/conversations/'+encodeURIComponent(id)+'/handoff',{method:'POST',body:copy(request)});if(!same(value))return null;
            return finish(value,item,accept(value,item,result));
        });}
        function check(id){return locked(id,async value=>{const item=read(value,id);return item?observe(value,item):null;});}
        function reconcile(id){return locked(id,async value=>{
            const item=read(value,id);if(!item)return null;let failure;
            try{
                const result=await value.api.call('/handoff-operations/'+encodeURIComponent(item.request.operation_id)+'/check',{method:'POST',body:{}});
                if(!same(value))return null;accept(value,item,result);
            }catch(error){failure=error;}
            if(!same(value))return null;
            // A lost check ACK may have persisted a reconciliation; only read it back.
            const operation=await observe(value,item);if(failure)throw failure;return operation;
        });}
        function resume(id){return locked(id,async value=>{
            const item=read(value,id);if(!item)return null;let operation=await observe(value,item);if(!operation)return null;
            if(operation.state==='completed'){if(current(value))await onCompleted({operation:copy(operation),isCurrent:()=>current(value)});return operation;}
            if(operation.retry_action==='continue_operation'){
                const result=await value.api.call('/conversations/'+encodeURIComponent(id)+'/handoff',{method:'POST',body:copy(item.request)});if(!same(value))return null;operation=accept(value,item,result);
            }
            return finish(value,item,operation);
        });}
        function retrySubmission(id){return locked(id,async value=>{
            const item=read(value,id);if(!item?.notFound || item.operation)throw new Error('请先查询原交接操作。');
            let operation;
            try{operation=await observe(value,item);}catch(error){if(error.status!==404 || item.operation)throw error;}
            if(!same(value))return null;
            if(operation)return finish(value,item,operation);
            const result=await value.api.call('/conversations/'+encodeURIComponent(id)+'/handoff',{method:'POST',body:copy(item.request)});if(!same(value))return null;
            return finish(value,item,accept(value,item,result));
        });}
        function restart(id){return locked(id,async value=>{
            const item=read(value,id);if(!item)throw new Error('没有可核对的原交接记录。');
            const operation=await observe(value,item);
            if(!current(value))return null;
            if(!isRestoredFailure(operation))throw new Error('原交接尚未确认完整恢复，请继续核对原操作。');
            const nextPlan=await value.api.call('/conversations/'+encodeURIComponent(id)+'/handoff');
            if(!current(value))return null;
            if(nextPlan?.available!==true || !Number.isSafeInteger(nextPlan.revision) || nextPlan.revision<0 || !key(nextPlan.plan_id) || !['to-local','to-worktree'].includes(nextPlan.direction) || !nextPlan.source_project_id || !descriptor(nextPlan.source_execution_project))throw new Error(nextPlan?.reason || '当前聊天暂时无法重新交接。');
            // Preserve the old request/snapshot as history. Only this verified,
            // fully restored failure can leave the active conversation slot.
            const active=storageKey(value,id),history=active+':finished:'+encodeURIComponent(item.request.operation_id),raw=JSON.stringify(item),prior=storage.getItem(history);
            if(prior!==null && prior!==raw)throw new Error('原交接历史记录无法核对。');
            storage.setItem(history,raw);
            if(storage.getItem(history)!==raw)throw new Error('原交接历史尚未保存。');
            try{storage.removeItem(active);if(storage.getItem(active)!==null)throw new Error('原交接记录尚未关闭。');}
            catch(error){if(storage.getItem(active)===null)storage.setItem(active,raw);throw error;}
            records.delete(active);onChange();
            return nextPlan;
        });}
        return {plan,start,check,reconcile,resume,retrySubmission,restart,describe,busy(id){const value=scope();return !!value && pending.has(storageKey(value,id));},state(id){const value=scope();return value?copy(read(value,id)):null;}};
    }
    function mount({button,document:doc,getContext,controller,notify=()=>{}}){
        const make=(tag,text)=>{const node=doc.createElement(tag);if(text!==undefined)node.textContent=text;return node;};
        const dialog=make('dialog'),title=make('h2'),status=make('p'),details=make('p'),branches=make('div'),name=make('input'),local=make('select'),actions=make('div');
        dialog.className='la-dialog';status.setAttribute('role','status');details.className='wt-muted';name.className=local.className='wt-input';name.setAttribute('aria-label','工作树分支');local.setAttribute('aria-label','保留本地分支');
        const worktreeLabel=make('label','工作树分支'),localLabel=make('label','保留本地分支');worktreeLabel.append(name);localLabel.append(local);branches.append(worktreeLabel,localLabel);
        const action=(label,run)=>{const node=make('button',label);node.type='button';node.className='wt-button';node.addEventListener('click',run);actions.append(node);return node;};
        let identity=null,plan=null,reading=false;
        const same=()=>{const current=getContext();return identity && current.owner===identity.owner && current.clientId===identity.clientId && current.contextKey===identity.contextKey && current.conversationId===identity.conversationId;};
        const close=()=>{if(dialog.open)dialog.close();identity=null;plan=null;};
        const run=async fn=>{try{await fn();}catch(error){if(same()){status.textContent=error.message;notify(error.message);}}finally{render();}};
        const start=action('交接',()=>run(()=>controller.start(identity.conversationId,plan.direction==='to-local'?{}:{worktree_branch:name.value,...(local.value?{local_branch:local.value}:{})})));
        const check=action('查询原操作',()=>run(()=>controller.reconcile(identity.conversationId)));
        const retry=action('重试原提交',()=>run(()=>controller.retrySubmission(identity.conversationId)));
        const resume=action('继续原操作',()=>run(()=>controller.resume(identity.conversationId)));
        const restart=action('重新交接',()=>run(async()=>{
            const value=await controller.restart(identity.conversationId);
            if(value && same())setPlan(value);
        }));
        action('关闭',close);dialog.append(title,status,details,branches,actions);doc.body.append(dialog);
        function render(){
            if(!same()){close();return;}
            const item=controller.state(identity.conversationId),operation=item?.operation,busy=reading || controller.busy(identity.conversationId);
            const branchError=branchSelectionError(plan,{worktree_branch:name.value,local_branch:local.value});
            if(local.children[0])local.children[0].textContent=name.value===plan?.branches?.source?'请选择本地保留分支':'保留当前本地分支';
            title.textContent=plan?.direction==='to-local'?'交接到本地':'交接到工作树';
            if(operation)status.textContent=describe(operation);
            else if(item)status.textContent='交接结果尚未确认，请查询原操作。';
            else if(plan)status.textContent=plan.available?branchError || '原聊天将在交接完成后归档。':plan.reason || '当前聊天暂时无法交接。';
            const server=operation?.migration?.server || {},labels={title:'标题',pin:'置顶位置',browser:'浏览器标签',comments:'代码评论'};
            details.textContent=Object.keys(labels).filter(key=>server[key]==='warning').map(key=>labels[key]+'尚未完全迁移').concat((operation?.migration?.client?.warnings || []).map(code=>({composer_changed:'目标已有新草稿，原草稿已保留',workspace_changed:'工作区布局尚未迁移',attachment_unavailable:'附件尚待核对',annotation_unavailable:'部分批注保留原聊天引用'}[code] || ''))).join('；');
            branches.hidden=!!item || plan?.direction!=='to-worktree' || !plan.available;
            start.hidden=!!item || plan?.available!==true;start.disabled=busy || !!branchError;
            check.hidden=!item;check.disabled=busy;
            retry.hidden=!item?.notFound || !!operation;retry.disabled=busy;
            restart.hidden=!isRestoredFailure(operation);restart.disabled=busy;
            resume.hidden=!item || !['continue_operation','submit_client_state'].includes(operation?.retry_action) && operation?.state!=='completed';resume.disabled=busy;
            resume.textContent=operation?.state==='completed'?'打开目标聊天':operation?.retry_action==='submit_client_state'?'保存草稿并继续':'继续原操作';
        }
        function setPlan(value){
            plan=value;name.value=value?.branches?.suggested_worktree || '';local.replaceChildren();for(const item of [{value:'',label:'保留当前本地分支'},...(plan?.branches?.local_choices || []).map(value=>({value,label:value}))]){const option=make('option',item.label);option.value=item.value;local.append(option);}local.value='';
        }
        async function open(){
            const context=getContext();if(!context.available || !context.conversationId)return;
            identity={...context};plan=null;reading=true;status.textContent='正在核对交接目标…';dialog.showModal();render();
            try{
                if(controller.state(identity.conversationId))await controller.check(identity.conversationId);
                else {const value=await controller.plan(identity.conversationId);if(!same())return;setPlan(value);}
            }catch(error){if(same()){status.textContent=error.message;notify(error.message);}}
            finally{reading=false;render();}
        }
        button.addEventListener('click',open);dialog.addEventListener('cancel',close);name.addEventListener('input',render);local.addEventListener('change',render);
        function sync(){const context=getContext();button.hidden=!context.available || !context.conversationId;button.disabled=!!context.conversationId && controller.busy(context.conversationId);if(dialog.open)render();}
        return {open,sync,close,element:dialog,dispose(){close();dialog.remove();}};
    }
    const api={create,describe,isRestoredFailure,composerTransfer,mount};if(typeof module==='object' && module.exports)module.exports=api;else root.ChatWorktreeHandoff=api;
})(typeof window==='object'?window:globalThis);
