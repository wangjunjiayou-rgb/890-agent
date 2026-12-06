(function(root){
    'use strict';
    const key=value=>value?.owner && value.conversationId?JSON.stringify([value.owner,value.conversationId]):null;
    const uuid=value=>typeof value==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
    const operation=value=>typeof value==='string' && /^[0-9a-f]{32}$/.test(value);
    const text=value=>typeof value==='string'?value:'';
    const id=()=>root.crypto.randomUUID().replaceAll('-','');
    const uncertain=snapshot=>snapshot?.recovery_required===true || ['unknown','cleanup_failed','recovery_required'].includes(snapshot?.state);
    function state(child){
        if(child.recovery_required)return 'unknown';
        if(child.runtime_status==='active')return 'active';
        if(['errored','interrupted','shutdown','notFound','failed','systemError','cancelled'].includes(child.status)
            || child.runtime_status==='systemError' || child.closed===true)return 'hidden';
        if(['pendingInit','waiting_input','waiting'].includes(child.status))return 'waiting';
        if(['running','inProgress'].includes(child.status))return 'active';
        if(['completed','done'].includes(child.status))return 'done';
        return 'unknown';
    }
    function members(snapshot){
        if(!uuid(snapshot?.root_thread_id))return [];
        const rows=Array.isArray(snapshot?.children)?snapshot.children:[],byId=new Map();
        for(const child of rows)if(uuid(child.id) && !byId.has(child.id))byId.set(child.id,child);
        const belongs=child=>{
            const visited=new Set([child.id]);let parent=child.parent_id;
            while(parent!==snapshot.root_thread_id){
                if(!parent || visited.has(parent) || !byId.has(parent))return false;
                visited.add(parent);parent=byId.get(parent).parent_id;
            }
            return child.id!==snapshot.root_thread_id;
        };
        return [...byId.values()].filter(belongs).map(child=>{
            const value={...child,recovery_required:child.recovery_required || uncertain(snapshot)};
            return {...value,display_state:state(value)};
        })
            .sort((a,b)=>(Number(b.updated_at)||Number(b.created_at)||0)-(Number(a.updated_at)||Number(a.created_at)||0));
    }
    function preview(child){
        const objective=text(child.objective).replace(/<[^>]*>/g,'').replace(/[`*_#]/g,'').replace(/\s+/g,' ').trim();
        return objective?Array.from(objective).slice(0,60).join(''):text(child.status_summary) ||
            (child.display_state==='done'?'':child.display_state==='unknown'?'状态待核实':'正在工作');
    }
    function elapsed(child,now=Date.now()){
        const done=child.display_state==='done',stamp=Number(done?child.last_assistant_at || child.updated_at:child.created_at);
        if(!Number.isFinite(stamp) || stamp<=0)return '';
        const seconds=Math.max(0,Math.floor((now-stamp*1000)/1000));
        const value=seconds>=3600?Math.floor(seconds/3600)+'小时':seconds>=60?Math.floor(seconds/60)+'分':seconds+'秒';
        return (child.display_state==='waiting'?'等待 · ':'')+value+(done?'前':'');
    }
    function create({document:doc=root.document,getContext,host,summaryHost,container,beforeOpen=()=>{},
                     focusParent=()=>{},renderMarkdown,storage=root.sessionStorage,pollMs=1000}){
        const node=(tag,cls,value)=>{const el=doc.createElement(tag);el.className=cls || '';if(value!=null)el.textContent=value;return el;};
        const button=(label,fn,cls='sa-action')=>{const el=node('button',cls,label);el.type='button';el.onclick=fn;return el;};
        const trigger=button('子代理',()=>open(),'sa-trigger'),summary=button('',()=>open(),'sa-inline');
        trigger.hidden=summary.hidden=true;host.append(trigger);summaryHost?.prepend(summary);
        const panel=node('aside','subagents-panel');panel.hidden=true;panel.setAttribute('aria-label','子代理');
        const header=node('header','sa-head'),back=button('←',()=>select(null)),portrait=node('span','sa-portrait'),title=node('h2','','子代理'),
            model=node('span','sa-model'),hide=button('×',close),body=node('div','sa-body'),
            status=node('p','sa-status'),requests=node('div','sa-requests'),footer=node('footer','sa-footer'),
            stop=button('停止子任务',interrupt),parent=button('返回主聊天',()=>{close();if(current(context))focusParent(context);}),
            check=button('查询原操作',checkEffect);
        back.setAttribute('aria-label','返回子代理概览');hide.setAttribute('aria-label','收起子代理面板');
        back.replaceChildren(root.ChatSubagentAvatar.icon(doc,'back'));hide.replaceChildren(root.ChatSubagentAvatar.icon(doc,'close'));
        status.setAttribute('role','status');header.append(back,portrait,title,model,hide);footer.append(stop,parent,check);
        panel.append(header,status,body,requests,footer);(container || doc.querySelector('.chat-shell') || doc.body).append(panel);
        let context=null,scope=null,version=0,snapshot=null,selected=null,detail=null,pending=null,disposed=false,
            timer=null,reading=false,readTicket=0,detailTicket=0,busy=false,unsupported=false,error='',requestSignature='',bodySignature='';
        const expanded=new Set(),drafts=new Map(),rowTimes=new Map();
        const storeKey=ctx=>'890-subagent-effect:'+key(ctx);
        const current=ctx=>!disposed && !!key(ctx) && key(ctx)===key(getContext()) && ctx?.api===getContext()?.api && ctx?.navigation===getContext()?.navigation;
        const canMutate=()=>current(context) && context.available && context.canControl===true && snapshot?.state==='running' && !uncertain(snapshot);
        const prefix=ctx=>'/conversations/'+encodeURIComponent(ctx.conversationId)+'/collaboration';
        function save(value,ctx=context){storage.setItem(storeKey(ctx),JSON.stringify(value));if(current(ctx))pending=value;}
        function clear(effect,captured){
            const raw=JSON.stringify(effect);
            if(storage.getItem(storeKey(captured))===raw){storage.setItem(storeKey(captured),'null');if(current(captured) && JSON.stringify(pending)===raw)pending=null;}
        }
        function load(){
            try{
                const value=JSON.parse(storage.getItem(storeKey(context)) || 'null');
                if(value!==null && (!operation(value.operation_id) || !['interrupt','answer'].includes(value.kind)))
                    throw new Error('原操作记录损坏，请保留此页面并核对后台记录。');
                pending=value;
            }catch(e){error=e.message;pending={corrupt:true};}
        }
        function avatar(child){
            return root.ChatSubagentAvatar.create(doc,child.id);
        }
        function render(){
            const children=members(snapshot),visible=children.filter(child=>child.display_state!=='hidden'),
                active=visible.filter(child=>child.display_state!=='done'),done=visible.filter(child=>child.display_state==='done'),
                waiting=active.filter(child=>child.display_state==='waiting').length,unknown=active.filter(child=>child.display_state==='unknown').length;
            trigger.hidden=summary.hidden=!children.length && !uncertain(snapshot);
            trigger.textContent='子代理'+(children.length?' · '+visible.length:'');
            trigger.setAttribute('aria-expanded',String(!panel.hidden));
            summary.textContent=uncertain(snapshot)?'子代理状态待核实':
                unknown?unknown+' 个子代理状态待核实'+(active.length>unknown?' · '+(active.length-unknown)+' 个仍在工作':''):
                snapshot?.root_status==='completed' && active.length?'主任务已完成，'+active.length+' 个子代理仍在工作':
                active.length?active.length+' 个子代理正在工作'+(waiting?' · '+waiting+' 个等待中':''):
                done.length?done.length+' 个子代理已完成':'没有活动的子代理';
            const child=selected?children.find(row=>row.id===selected):null;
            if(child && detail?.id===child.id)detail={...detail,...child};
            back.hidden=!selected;title.textContent=selected?(detail?.name || child?.name || '子代理'):'子代理';
            portrait.hidden=!selected;
            if(portrait.dataset.childId!==(selected || '')){portrait.dataset.childId=selected || '';portrait.replaceChildren();if(child)portrait.append(avatar(child));}
            model.textContent=selected?[detail?.model,detail?.reasoning_effort].filter(Boolean).join(' · '):'';
            status.textContent=error || snapshot?.message || (pending?'原操作正在核实，未重复提交。':
                uncertain(snapshot)?'原子代理连接仍待核实，保留已观察到的记录。':
                snapshot?.observation_complete===false?'正在核实子代理状态，以下为已观察到的任务。':'');
            stop.hidden=context?.canControl!==true || !selected || child?.status!=='inProgress' || !child.turn_id || child.recovery_required;
            stop.disabled=!canMutate() || busy || !!pending;check.hidden=!pending;check.disabled=!context?.available || busy || pending?.corrupt;
            const signature=JSON.stringify([selected,selected?detail:visible.map(row=>({
                id:row.id,name:row.name,display_state:row.display_state,objective:row.objective,status_summary:row.status_summary,
                updated_at:row.updated_at,created_at:row.created_at})),[...expanded]]);
            if(signature!==bodySignature){
                bodySignature=signature;const nearBottom=body.scrollHeight-body.scrollTop-body.clientHeight<80;
                body.replaceChildren();rowTimes.clear();
                if(!selected){
                    for(const [name,label,values,limit] of [['active','活动',active,4],['done','完成',done,10]]){
                        if(name==='done' && !values.length)continue;
                        const group=node('section','sa-group'),heading=node('h3','',label+' · '+values.length);
                        if(name==='active' && waiting)heading.append(node('span','',''+waiting+' 个等待中'));group.append(heading);
                        if(!values.length)group.append(node('p','sa-empty','没有活动的子代理'));
                        for(const item of values.slice(0,expanded.has(name)?values.length:limit)){
                            const row=button('',()=>select(item.id),'sa-row'),copy=node('span','sa-copy'),top=node('span','sa-row-head'),
                                stamp=node('time','sa-time',elapsed(item)),description=preview(item);
                            row.dataset.childId=item.id;top.append(node('span','sa-name',item.name || '子代理'),stamp);
                            rowTimes.set(item.id,stamp);
                            copy.append(top);if(description)copy.append(node('span','sa-preview',description));row.append(avatar(item),copy);group.append(row);
                        }
                        if(values.length>limit)group.append(button(expanded.has(name)?'收起':'显示全部 '+values.length+' 项',()=>{expanded.has(name)?expanded.delete(name):expanded.add(name);render();},'sa-more'));
                        body.append(group);
                    }
                }else if(detail){
                    let messages=0;
                    for(const item of detail.items || []){
                        if(item.type==='agentMessage'){
                            const block=node('div','sa-message');renderMarkdown?renderMarkdown(block,text(item.text)):block.textContent=text(item.text);body.append(block);messages++;
                        }else if(item.type==='plan'){
                            const block=node('div','sa-plan');renderMarkdown?renderMarkdown(block,text(item.text)):block.textContent=text(item.text);body.append(block);
                        }else if(['commandExecution','fileChange','mcpToolCall','webSearch','subAgentActivity','collabAgentToolCall'].includes(item.type)){
                            const log=node('details','sa-tool'),label=item.command || item.name || item.tool || item.type;
                            log.append(node('summary','',String(label)+' · '+(item.status || '')));
                            const value=item.aggregatedOutput || item.output || item.result || item.changes;
                            if(value)log.append(node('pre','',typeof value==='string'?value:JSON.stringify(value,null,2)));body.append(log);
                        }
                    }
                    if(!messages && detail.text){const block=node('div','sa-message');renderMarkdown?renderMarkdown(block,detail.text):block.textContent=detail.text;body.append(block);}
                    for(const [identity,item] of Object.entries(detail.tools || {})){
                        const log=node('details','sa-tool');log.dataset.toolId=identity;log.append(node('summary','',(item.name || '工具')+' · '+item.status));
                        if(item.result)log.append(node('pre','',JSON.stringify(item.result,null,2)));body.append(log);
                    }
                    if(['failed','errored','interrupted','cancelled'].includes(detail.status))body.append(node('p','sa-detail-state',detail.status==='interrupted' || detail.status==='cancelled'?'子任务已停止':'子任务未完成'));
                    if(detail.display_state==='unknown')body.append(node('p','sa-detail-state','子任务状态尚未确认'));
                    if(detail.parent_id && detail.parent_id!==snapshot.root_thread_id){
                        const parentNode=children.find(item=>item.id===detail.parent_id);
                        if(parentNode)body.append(button('父代理：'+(parentNode.name || '子代理'),()=>select(parentNode.id)));
                    }
                    if(nearBottom)body.scrollTop=body.scrollHeight;
                }else body.append(node('p','sa-empty','正在读取子代理记录…'));
            }
            for(const child of visible){const stamp=rowTimes.get(child.id);if(stamp)stamp.textContent=elapsed(child);}
            renderRequests();
        }
        function renderRequests(){
            const values=(snapshot?.requests || []).filter(request=>request.thread_id===selected);
            const signature=JSON.stringify([selected,values,pending,busy,version,canMutate()]);
            if(signature===requestSignature)return;requestSignature=signature;requests.replaceChildren();
            for(const item of values){
                const captured={context,version,childId:selected,turnId:item.turn_id,requestId:item.id},
                    block=node('section','sa-request'),payload=item.payload || {},disabled=!canMutate() || busy || !!pending || item.status!=='pending';
                block.append(node('p','',item.kind==='question'?'需要你的回复':'批准本次操作'));
                if(payload.reason)block.append(node('p','',payload.reason));if(payload.command)block.append(node('pre','',payload.command));
                if(item.kind==='approval'){
                    const rest=Object.fromEntries(Object.entries(payload).filter(([name])=>!['reason','command'].includes(name)));
                    if(Object.keys(rest).length){const details=node('details','sa-tool');details.append(node('summary','','操作详情'),node('pre','',JSON.stringify(rest,null,2)));block.append(details);}
                    const yes=button('允许本次操作',()=>answer(captured,{decision:'accept'})),no=button('拒绝',()=>answer(captured,{decision:'decline'}));
                    yes.disabled=no.disabled=disabled;block.append(yes,no);
                }else{
                    const fields=[];
                    for(const question of item.questions || []){
                        const label=node('label','',question.question || question.header),field=node('input');
                        field.type=question.isSecret?'password':'text';field.setAttribute('aria-label',question.question || question.header || '回答');field.disabled=disabled;
                        const k=key(context)+':'+selected+':'+item.id+':'+question.id;field.value=drafts.get(k) || '';field.oninput=()=>drafts.set(k,field.value);
                        if(question.options?.length)label.append(node('small','',question.options.map(option=>option.label).join(' / ')));
                        label.append(field);block.append(label);fields.push([question.id,field]);
                    }
                    const submit=button('提交回复',()=>{const answers=Object.fromEntries(fields.map(([k,field])=>[k,[field.value.trim()]]));if(Object.values(answers).every(row=>row[0]))answer(captured,{answers});});
                    submit.disabled=disabled;block.append(submit);
                }
                requests.append(block);
            }
        }
        function accept(value,captured){
            if(!current(captured) || !Number.isInteger(value?.revision) || value.revision<(snapshot?.revision ?? -1))return false;
            snapshot=value;const child=members(value).find(item=>item.id===selected);
            if(child)detail={...detail,...child};error='';render();return true;
        }
        function schedule(){
            clearTimeout(timer);timer=null;
            if(!disposed && current(context) && context.available && context.canControl===true && !unsupported)
                timer=setTimeout(()=>{timer=null;refresh().finally(schedule);},snapshot?.state==='closed' || snapshot?.state==='not_started'?Math.max(3000,pollMs):pollMs);
        }
        async function refresh(){
            if(reading || !current(context) || !context.available || unsupported)return;
            const captured=context,ticket=++readTicket;reading=true;
            try{const value=await captured.api.call(prefix(captured));if(current(captured) && ticket===readTicket)accept(value,captured);}
            catch(e){if(current(captured) && ticket===readTicket){if(e.status===404 && !snapshot)unsupported=true;else error=e.message || '子代理状态读取失败，保留已观察到的记录。';render();}}
            finally{if(ticket===readTicket)reading=false;}
        }
        async function select(childId){
            if(childId===null){selected=detail=null;detailTicket++;render();return;}
            if(!current(context) || !members(snapshot).some(row=>row.id===childId))return;
            selected=childId;detail=null;bodySignature='';render();
            const captured=context,ticket=++detailTicket;
            try{const value=await captured.api.call(prefix(captured)+'/children/'+encodeURIComponent(childId));
                if(!current(captured) || ticket!==detailTicket || selected!==childId || value.child?.id!==childId)return;
                if(accept(value,captured))detail={...value.child,display_state:state(value.child)};render();
            }catch(e){if(current(captured) && ticket===detailTicket && selected===childId){error=e.message;render();}}
        }
        function open(){if(!current(context))return;beforeOpen();panel.hidden=false;doc.body.classList.add('subagents-open');render();refresh();}
        function close(){panel.hidden=true;doc.body.classList.remove('subagents-open');trigger.setAttribute('aria-expanded','false');}
        async function dispatch(kind,path,body){
            if(busy || pending || !canMutate())return;
            const captured=context,effect={kind,operation_id:body.operation_id};
            try{save(effect,captured);}catch(_){error='无法保存操作标识，尚未发送。';render();return;}
            busy=true;render();
            try{
                const value=await captured.api.call(prefix(captured)+path,{method:'POST',body});
                if(current(captured))accept(value,captured);
                // Only the journal's explicit operation receipt releases a pending ID.
                await reconcile(effect,captured);
            }catch(e){if(current(captured))error=e.message || '操作结果尚未确认，请查询原操作。';}
            finally{if(current(captured)){busy=false;render();}}
        }
        async function reconcile(effect,captured){
            if(effect.corrupt)return;
            const result=await captured.api.call(prefix(captured)+'/effects/'+encodeURIComponent(effect.operation_id));
            if(result.operation_id!==effect.operation_id)return;
            if(result.state==='acknowledged')clear(effect,captured);
            if(current(captured)){
                await refresh();
                if(!current(captured))return;
                error=result.state==='submitted'?'原操作结果仍待核实，未重复提交。':
                    result.state==='not_submitted'?'暂未查到原操作回执；原请求可能仍在途中，未重新提交。':'';
                render();
            }
        }
        async function checkEffect(){
            if(busy || !pending || pending.corrupt || !context?.available)return;const captured=context,effect=pending;busy=true;render();
            try{await reconcile(effect,captured);}catch(e){if(current(captured))error=e.message;}
            finally{if(current(captured)){busy=false;render();}}
        }
        function interrupt(){
            const child=members(snapshot).find(item=>item.id===selected);
            if(!child || child.status!=='inProgress' || !child.turn_id || child.recovery_required)return;
            return dispatch('interrupt','/children/'+encodeURIComponent(child.id)+'/interrupt',
                {operation_id:id(),expected_turn_id:child.turn_id});
        }
        function answer(binding,payload){
            if(binding.version!==version || !current(binding.context) || selected!==binding.childId)return;
            const request=(snapshot?.requests || []).find(item=>item.id===binding.requestId && item.thread_id===binding.childId && item.turn_id===binding.turnId);
            if(!request || request.status!=='pending' || !canMutate())return;
            return dispatch('answer','/children/'+encodeURIComponent(binding.childId)+'/answers',
                {operation_id:id(),request_id:binding.requestId,turn_id:binding.turnId,...payload});
        }
        function sync(){
            const live=getContext(),next=key(live);
            if(next!==scope || live?.api!==context?.api || live?.navigation!==context?.navigation || live?.available!==context?.available){
                version++;readTicket++;detailTicket++;reading=busy=false;clearTimeout(timer);timer=null;context=live;scope=next;
                snapshot=selected=detail=pending=null;unsupported=false;error='';bodySignature=requestSignature='';expanded.clear();close();
                if(scope && live.canControl===true)load();render();
            }else context=live;
            if(scope && live.available && (live.canControl===true || !snapshot)){refresh();schedule();}
        }
        panel.addEventListener('keydown',event=>{if(event.key==='Escape' && !event.defaultPrevented){event.preventDefault();close();trigger.focus();}});
        render();
        return {sync,refresh,open,close,select,checkEffect,panel,trigger,summary,dispose(){disposed=true;clearTimeout(timer);version++;close();panel.remove();trigger.remove();summary.remove();}};
    }
    root.ChatSubagents={create,members,state,preview,elapsed};
    if(typeof module==='object' && module.exports)module.exports=root.ChatSubagents;
})(typeof window!=='undefined'?window:globalThis);
