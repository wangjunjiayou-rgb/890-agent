(function(root) {
    'use strict';
    const validId=value=>typeof value==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
    const reversible=new Set(['pin','archive','section','rename']);
    const modes=new Set(['apply','archive','stop_archive','remove_schedules_archive','stop_remove_schedules_archive']);
    const itemStates=new Set(['prepared','pending','succeeded','unchanged','conflict','failed','unknown']);
    const placementStates=new Set([...itemStates,'no_op','not_started']);
    const producers=new Set(['thread-pin','project-pin','section-placement']);
    const typedKey=item=>JSON.stringify([item.kind,item.id]);
    const typedItem=item=>item && ['conversation','project'].includes(item.kind) && typeof item.id==='string' && /^[A-Za-z0-9_-]{1,150}$/.test(item.id);
    let sequence=0;
    function create({document:doc=root.document,getContext,onChange=()=>{},onNavigate,notify=()=>{},isActive=()=>true,now=Date.now}) {
        const win=doc.defaultView,make=(tag,cls,text)=>{const node=doc.createElement(tag);node.className=cls;if(text!==undefined)node.textContent=text;return node;};
        const button=(text,cls,run)=>{const node=make('button',cls,text);node.type='button';node.addEventListener('click',run);return node;};
        const dialog=make('dialog','chat-rail-dialog chat-rename-dialog chat-sidebar-confirm'),title=make('h2','','归档聊天？'),description=make('p',''),error=make('p','chat-rail-error');
        const buttons=make('div','chat-rail-dialog-actions'),cancel=button('取消','chat-rail-action',()=>finish(false)),confirm=button('归档','chat-rail-action primary',()=>finish(true));
        error.setAttribute('role','alert');error.hidden=true;dialog.setAttribute('aria-label','归档聊天');buttons.append(cancel,confirm);dialog.append(title,description,error,buttons);doc.body.append(dialog);
        const membershipDialog=make('dialog','chat-membership-confirm'),membershipForm=make('form','chat-membership-body'),membershipTitle=make('h2',''),membershipDescription=make('p',''),membershipFolders=make('ul','chat-membership-folders'),membershipFooter=make('div','chat-membership-footer');
        const membershipCancel=button('取消','chat-membership-button secondary',()=>finish(false)),membershipContinue=button('继续','chat-membership-button primary',()=>{}),membershipClose=button('','chat-membership-close',()=>finish(false));
        membershipContinue.type='submit';membershipClose.setAttribute('aria-label','关闭');membershipClose.innerHTML='<svg viewBox="0 0 21 21" width="16" height="16" fill="none" aria-hidden="true"><path d="M14.6549 5.57307C14.9283 5.2997 15.3718 5.2997 15.6451 5.57307C15.9185 5.84643 15.9185 6.28993 15.6451 6.5633L11.3903 10.8182L15.6451 15.0731L15.735 15.1834C15.9141 15.4551 15.8842 15.8242 15.6451 16.0633C15.4061 16.3024 15.0369 16.3322 14.7653 16.1531L14.6549 16.0633L10.4 11.8084L6.14515 16.0633C5.87178 16.3367 5.42828 16.3367 5.15492 16.0633C4.88155 15.7899 4.88155 15.3464 5.15492 15.0731L9.4098 10.8182L5.15492 6.5633L5.06507 6.45295C4.88597 6.18128 4.91584 5.81214 5.15492 5.57307C5.39399 5.33399 5.76313 5.30413 6.0348 5.48322L6.14515 5.57307L10.4 9.82795L14.6549 5.57307Z" fill="currentColor"/></svg>';
        const membershipId='chat-membership-'+(++sequence);membershipTitle.id=membershipId+'-title';membershipDescription.id=membershipId+'-description';membershipDialog.setAttribute('aria-labelledby',membershipTitle.id);membershipDialog.setAttribute('aria-describedby',membershipDescription.id);
        membershipFooter.append(membershipCancel,membershipContinue);membershipForm.append(membershipTitle,membershipDescription,membershipFolders,membershipFooter);membershipDialog.append(membershipForm,membershipClose);doc.body.append(membershipDialog);
        const notice=make('div','chat-app-action-notice'),message=make('span',''),undoButton=button('撤销','chat-rail-action',()=>transition('undo')),
            redoButton=button('重做','chat-rail-action',()=>transition('redo')),checkButton=button('核对结果','chat-rail-action',()=>check()),dismiss=button('关闭','chat-rail-action',()=>{notice.hidden=true;});
        notice.setAttribute('role','status');notice.setAttribute('aria-live','polite');notice.hidden=true;notice.append(message,undoButton,redoButton,checkButton,dismiss);doc.body.append(notice);
        let disposed=false,scope=null,operation=null,entries=[],uncertain=null,askResolve=null,asking=null,returnFocus=null,timer=null;
        const context=()=>getContext() || {};
        const available=()=>!disposed && (context().available===true || context().projectAvailable===true || context().placementAvailable===true || context().membershipAvailable===true || context().queueRemovalAvailable===true);
        const owned=value=>available() && context().owner===value.owner && context().api===value.api;
        const current=value=>owned(value) && context().contextKey===value.contextKey;
        const supported=entry=>context()[entry.domain==='queue'?'queueRemovalAvailable':entry.domain==='membership'?'membershipAvailable':entry.domain==='placement'?'placementAvailable':entry.domain==='project'?'projectAvailable':'available']===true;
        const reversibleEntry=entry=>entry.domain==='placement' || (entry.domain==='project'?['rename','remove'].includes(entry.request.action):reversible.has(entry.request.action));
        const endpoint=entry=>entry.domain==='membership'?'/sidebar/memberships':entry.domain==='placement'?'/sidebar/placements':entry.domain==='project'?'/sidebar/project-actions':'/sidebar/actions';
        const itemKey=entry=>entry.domain==='project'?'project_id':'conversation_id';
        const identity=(entry,item)=>['placement','membership'].includes(entry.domain)?typedKey(item):item[itemKey(entry)];
        const requestedIds=entry=>entry.domain==='membership'?entry.request.conversation_ids.map(id=>typedKey({kind:'conversation',id})):entry.domain==='placement'?entry.request.items.map(typedKey):entry.domain==='project'?[entry.request.project_id]:entry.request.conversation_ids;
        const requestId=()=>win.crypto?.randomUUID?.() || 'sidebar-'+now().toString(36)+'-'+(++sequence);
        function finish(value,focus=true,force=false) {
            if(asking?.submitted && !force)return;
            if(value && asking && asking.domain!=='membership') {asking.submitted=true;cancel.disabled=confirm.disabled=true;const resolve=askResolve;askResolve=null;resolve?.(true);return;}
            const resolve=askResolve,target=returnFocus,captured=asking;askResolve=null;asking=null;returnFocus=null;
            if(dialog.open)dialog.close();
            if(membershipDialog.open)membershipDialog.close();
            if(focus && captured && current(captured.context) && target?.isConnected)target.focus({preventScroll:true});
            resolve?.(value);
        }
        function sync() {
            const next=context();
            if(scope && (!owned(scope))) {entries=[];uncertain=null;notice.hidden=true;}
            scope={...next};
            if(operation && (!supported(operation) || !(operation.navigating || operation.phase==='perform' || operation.submitted || operation.phase==='check'?owned(operation.context):current(operation.context)))) {operation.invalid=true;operation=null;finish(false,false,true);notice.hidden=true;}
            else if(operation && !current(operation.context) && asking===operation)finish(false,false,true);
            paint();
        }
        function eligible(direction) {
            if(uncertain && owned(uncertain.context))return null;
            return [...entries].reverse().find(entry=>owned(entry.context) && supported(entry) && entry.receipt?.undo?.available && entry.receipt.undo.direction===direction && now()<entry.expires);
        }
        function can(direction) {
            syncScope();
            return available() && (!operation ? !!eligible(direction) : direction==='undo' && operation.phase==='perform' && reversibleEntry(operation) && now()-operation.started<60000);
        }
        function syncScope() {if(scope && !owned(scope)){entries=[];uncertain=null;}scope={...context()};}
        function paint() {
            undoButton.hidden=!can('undo');redoButton.hidden=!can('redo');checkButton.hidden=!uncertain || !owned(uncertain.context);
            undoButton.disabled=redoButton.disabled=!!operation && operation.phase!=='perform';checkButton.disabled=!!operation;
        }
        function show(text) {message.textContent=text;notice.hidden=false;paint();}
        function receipt(value,entry) {
            const ids=requestedIds(entry),placement=['placement','membership'].includes(entry.domain),parent=placement && !entry.producer;
            if(!value || !validId(value.owner) || !validId(value.action_id) || value.request_id!==entry.request.request_id || value.action!==entry.request.action || !['prepared','pending','committed'].includes(value.state)
                || !Number.isSafeInteger(value.revision) || value.revision<1 || !Number.isFinite(value.expires_at)
                || entry.receipt && (value.owner!==entry.receipt.owner || value.action_id!==entry.receipt.action_id || value.revision<entry.receipt.revision)
                || !Array.isArray(value.items) || value.items.length!==ids.length
                || new Set(value.items.map(item=>identity(entry,item))).size!==value.items.length
                || value.items.some(item=>!ids.includes(identity(entry,item)) || !(placement?placementStates:itemStates).has(item.state) || placement && !typedItem(item))
                || placement && value.domain!==entry.domain
                || entry.producer && value.producer!==entry.producer
                || !parent && (!value.undo || typeof value.undo.available!=='boolean' || ![null,'undo','redo'].includes(value.undo.direction)
                    || !Number.isSafeInteger(value.undo.count) || value.undo.count<0
                    || value.undo.available && (!Number.isFinite(value.undo.expires_at) || !value.undo.direction || !value.undo.count)))throw new Error('操作回执身份未能确认，请核对结果。');
            if(parent) {
                if(!Array.isArray(value.history_actions) || new Set(value.history_actions.map(item=>item.action_id)).size!==value.history_actions.length)throw new Error('移动历史尚未确认。');
                for(const phase of value.history_actions) {
                    if(!producers.has(phase.producer) || phase.owner!==value.owner || phase.state!=='committed' || !validId(phase.request_id)
                        || phase.action_id===value.action_id || !Array.isArray(phase.items) || !phase.items.length
                        || phase.items.some(item=>!ids.includes(typedKey(item)) || item.state!=='succeeded'))throw new Error('移动历史范围尚未确认。');
                    receipt(phase,{domain:'placement',producer:phase.producer,request:{action:'placement',request_id:phase.request_id,items:phase.items}});
                }
            }
            return value;
        }
        function transitionReceipt(value,entry) {
            const result=value.transition,request=entry.transitionRequest;
            if(!request || !result || result.request_id!==request.request_id || result.direction!==request.direction || !['pending','committed'].includes(result.state)
                || !Array.isArray(result.items) || new Set(result.items.map(item=>identity(entry,item))).size!==result.items.length
                || result.items.some(item=>!entry.receipt.items.some(original=>identity(entry,original)===identity(entry,item) && original.state==='succeeded') || !(entry.domain==='placement'?placementStates:itemStates).has(item.state)))
                throw new Error('撤销或重做回执尚未确认。');
        }
        function summary(value,transitioned=false) {
            const items=transitioned?value.transition.items:value.items,successful=items.filter(item=>item.state==='succeeded').length,
                unchanged=items.filter(item=>['unchanged','no_op'].includes(item.state)).length,failed=items.filter(item=>['failed','conflict'].includes(item.state)).length,unknown=items.filter(item=>item.state==='unknown').length,notStarted=items.filter(item=>item.state==='not_started').length;
            const verb=transitioned?(value.transition.direction==='undo'?'撤销':'重做'):'处理';
            const count=key=>new Set(items.flatMap(item=>Array.isArray(item.effects?.[key])?item.effects[key].filter(validId):[])).size;
            const stopped=count('stopped_task_ids'),deleted=count('deleted_schedule_ids'),requested=count('stop_requested_task_ids');
            if(value.domain==='membership') {
                const added=new Set(items.flatMap(item=>Array.isArray(item.effects?.sources_added)?item.effects.sources_added.map(source=>source?.path).filter(path=>typeof path==='string'):[])).size,
                    saved=items.filter(item=>item.effects?.membership_saved===true).length;
                return `无法移动聊天。${added?'已添加 '+added+' 个文件夹。':''}${saved?'已保存 '+saved+' 个聊天的项目归属。':''}${unknown?unknown+' 项结果未确认，请核对结果。':''}${notStarted?notStarted+' 项尚未执行。':''}`;
            }
            return `${verb}完成 ${successful} 项${unchanged?'；'+unchanged+' 项无需更改':''}${failed?'；'+failed+' 项未完成':''}${unknown?'；'+unknown+' 项结果未确认':''}${notStarted?'；'+notStarted+' 项尚未执行':''}${stopped?'；已停止 '+stopped+' 项任务':''}${deleted?'；已移除 '+deleted+' 项计划':''}${requested?'；已请求停止 '+requested+' 项任务':''}。`;
        }
        async function accept(entry,value,{transitioned=false}={}) {
            if(!owned(entry.context) || !supported(entry))return false;
            receipt(value,entry);
            if(transitioned)transitionReceipt(value,entry);
            const previousDirection=entry.receipt?.undo?.direction;
            entry.receipt=value;
            if(value.state!=='committed' || transitioned && value.transition.state!=='committed') {uncertain=entry;show('操作尚未确认，可稍后核对结果。');return false;}
            uncertain=(transitioned?value.transition.items:value.items).some(item=>item.state==='unknown')?entry:null;
            if(transitioned && uncertain!==entry)entry.transitionRequest=null;
            if(['placement','membership'].includes(entry.domain) && !entry.producer) {
                if(value.history_actions.length && !entry.historyStarted) {entries=entries.filter(record=>record.receipt.undo.direction!=='redo');entry.historyStarted=true;}
                for(const phase of value.history_actions) {
                    let record=entries.find(record=>record.domain==='placement' && record.receipt.action_id===phase.action_id);
                    if(record)receipt(phase,record);
                    else record={domain:'placement',producer:phase.producer,context:entry.context,started:entry.started,request:{action:'placement',request_id:phase.request_id,items:phase.items}};
                    record.receipt=phase;record.expires=Math.min(phase.undo.expires_at || 0,now()+60000);
                    if(now()-entry.started>=60000)record.expires=0;
                    if(phase.undo.available && !entries.includes(record))entries.push(record);
                }
            } else {
                const undo=value.undo;
                entry.expires=Math.min(undo.expires_at || 0,now()+60000);
                if(now()-entry.started>=60000 && !transitioned)entry.expires=0;
                if(undo.available && value.items.some(item=>item.state==='succeeded') && reversibleEntry(entry) && !entries.includes(entry))entries.push(entry);
                if(transitioned && !uncertain && undo.available && previousDirection!==undo.direction)
                    entries=[...entries.filter(record=>record!==entry),entry];
            }
            const savedContext={...context()};
            const refreshed=await onChange(value,{domain:entry.domain,context:entry.context,transitioned,operationContext:entry.operationContext || entry.context});
            if(!owned(savedContext) || !current(savedContext) && refreshed?.contextKey!==context().contextKey)return false;
            // onChange may deliberately navigate away from an archived current chat.
            if(entry.domain==='membership' && !value.items.some(item=>['failed','conflict','unknown','not_started'].includes(item.state))) {notice.hidden=true;paint();}
            else show(summary(value,transitioned));return true;
        }
        function ask(entry) {
            if(entry.domain==='placement')return Promise.resolve(true);
            const info=entry.receipt.confirmation;
            if(entry.domain==='membership') {
                if(!info || !['none','add_missing_sources'].includes(info.mode) || !Array.isArray(info.missing_sources)
                    || info.missing_sources.some(item=>!item || typeof item.display_name!=='string' || !item.display_name || typeof item.display_path!=='string' || !item.display_path)
                    || info.mode==='none' && info.missing_sources.length || info.mode==='add_missing_sources' && (!info.missing_sources.length || typeof info.project_name!=='string' || !info.project_name))throw new Error('移动范围未能确认，请重新操作。');
                if(info.mode==='none')return Promise.resolve(true);
                if(doc.querySelector('dialog[open]'))return Promise.resolve(false);
                membershipTitle.textContent=`将文件夹添加到 ${info.project_name}？`;membershipDescription.textContent=`${info.project_name} 中的所有聊天都将获得这些文件夹的访问权限：`;
                membershipFolders.replaceChildren();
                for(const source of info.missing_sources) {
                    const row=make('li',''),folder=make('span','chat-membership-folder-icon'),label=make('span','',source.display_name);row.title=source.display_path;
                    folder.setAttribute('aria-hidden','true');folder.innerHTML='<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path fill-rule="evenodd" clip-rule="evenodd" d="M5.55933 2.14136C6.06479 2.14136 6.55777 2.30207 6.96655 2.59937L7.81812 3.21851C8.04741 3.38523 8.32368 3.47534 8.60718 3.47534H11.9666C13.2874 3.47534 14.3582 4.54606 14.3582 5.86694V11.4666C14.3582 12.7874 13.2874 13.8582 11.9666 13.8582H4.03296C2.71229 13.8579 1.64136 12.7873 1.64136 11.4666V4.53296C1.6416 3.21244 2.71244 2.1416 4.03296 2.14136H5.55933ZM2.69214 7.85913V11.4666C2.69214 12.2074 3.29219 12.8081 4.03296 12.8083H11.9666C12.7075 12.8083 13.3083 12.2075 13.3083 11.4666V7.85913H2.69214ZM4.03296 3.19214C3.29234 3.19238 2.69239 3.79234 2.69214 4.53296V6.80835H13.3083V5.86694C13.3083 5.12596 12.7075 4.52515 11.9666 4.52515H8.60718C8.10172 4.52515 7.60874 4.36541 7.19995 4.06812L6.34839 3.448C6.11917 3.28145 5.84268 3.19214 5.55933 3.19214H4.03296Z"/></svg>';
                    row.append(folder,label);membershipFolders.append(row);
                }
                asking=entry;returnFocus=entry.returnFocus || doc.activeElement;membershipDialog.showModal();
                return new Promise(resolve=>{askResolve=resolve;});
            }
            if(entry.domain==='project') {
                if(!info || info.mode!==(entry.request.action==='remove'?'remove_project':'none'))throw new Error('项目操作范围未能确认，请重新操作。');
                if(info.mode==='none')return Promise.resolve(true);
                if(doc.querySelector('dialog[open]'))return Promise.resolve(false);
                title.textContent='移除项目？';description.textContent='仅从工作台移除项目，文件和聊天记录保留。';confirm.textContent='移除';dialog.setAttribute('aria-label','移除项目');
                return openConfirmation(entry);
            }
            if(!info || !modes.has(info.mode) || !['conversation_count','running_count','schedule_count'].every(key=>Number.isSafeInteger(info[key]) && info[key]>=0))throw new Error('归档范围未能确认，请重新操作。');
            if(info.mode==='apply')return Promise.resolve(true);
            if(doc.querySelector('dialog[open]'))return Promise.resolve(false);
            title.textContent=`归档 ${info.conversation_count} 个聊天？`;
            description.textContent=[info.running_count?`这会停止 ${info.running_count} 项正在进行的工作。`:'',info.schedule_count?`这会移除 ${info.schedule_count} 项未来计划任务。`:'','归档后仍可恢复聊天。'].filter(Boolean).join('');
            confirm.textContent=info.running_count?(info.schedule_count?'停止、移除计划并归档':'停止并归档'):(info.schedule_count?'归档并移除计划':'归档');
            dialog.setAttribute('aria-label','归档聊天');
            return openConfirmation(entry);
        }
        function openConfirmation(entry) {
            asking=entry;returnFocus=entry.returnFocus || doc.activeElement;cancel.disabled=confirm.disabled=false;error.hidden=true;dialog.showModal();cancel.focus();
            return new Promise(resolve=>{askResolve=resolve;});
        }
        async function perform(input,options={}) {
            return begin('conversation',{...input,conversation_ids:[...input.conversation_ids]},options);
        }
        async function performProject(input,options={}) {
            if(!validId(input.project_id) || !['rename','remove'].includes(input.action))return false;
            if(input.action==='rename' && (typeof input.value!=='string' || !input.value.trim()))return false;
            return begin('project',{project_id:input.project_id,action:input.action,value:input.action==='rename'?String(input.value || '').trim():null},options);
        }
        async function performPlacement(input,options={}) {
            if(!Array.isArray(input.items) || !input.items.length || input.items.some(item=>!typedItem(item)) || new Set(input.items.map(typedKey)).size!==input.items.length)return false;
            return begin('placement',{...input,action:'placement',items:input.items.map(item=>({...item})),target_visible_items:input.target_visible_items?.map(item=>({...item})),position:{...input.position,item:input.position?.item && {...input.position.item}}},options);
        }
        async function performMembership(input,options={}) {
            if(!Array.isArray(input.conversation_ids) || !input.conversation_ids.length || input.conversation_ids.some(id=>!typedItem({kind:'conversation',id})) || new Set(input.conversation_ids).size!==input.conversation_ids.length
                || input.target_project_id!==null && !typedItem({kind:'project',id:input.target_project_id}) || !['menu','drag'].includes(input.source))return false;
            return begin('membership',{action:'membership',conversation_ids:[...input.conversation_ids],target_project_id:input.target_project_id,source:input.source,source_container:input.source_container ?? null,order_revision:input.order_revision,
                position:{...(input.position || {mode:'default',before_thread_id:null}),item:input.position?.item && {...input.position.item}},target_visible_items:(input.target_visible_items || []).map(item=>({...item}))},options);
        }
        async function begin(domain,input,options) {
            sync();if(operation || !available() || !supported({domain}) || options.isCurrent && !options.isCurrent())return false;
            const entry={domain,context:{...context()},request:{...input,request_id:requestId()},returnFocus:options.returnFocus,phase:'prepare',started:now()};
            operation=entry;entry.done=run(entry,options);return entry.done;
        }
        async function run(entry,options) {
            try {
                const body={...entry.request};if(['placement','membership'].includes(entry.domain))delete body.action;
                const value=await entry.context.api.call(endpoint(entry)+'/prepare',{method:'POST',body,refreshToken:false});
                if(!current(entry.context) || !supported(entry) || entry.invalid || options.isCurrent && !options.isCurrent())return false;
                entry.receipt=receipt(value,entry);
                if(!await ask(entry) || !current(entry.context) || !supported(entry) || entry.invalid || options.isCurrent && !options.isCurrent())return false;
                if(!['placement','membership'].includes(entry.domain))entries=entries.filter(record=>record.receipt.undo.direction!=='redo');
                entry.phase='perform';entry.started=now();if(entry.domain!=='membership')show(entry.domain==='project'?'正在处理项目…':'正在处理所选聊天…');
                const performBody=entry.domain==='membership'?{request_id:entry.request.request_id,revision:entry.receipt.revision,confirmation:entry.receipt.confirmation.mode}:entry.domain==='placement'?{request_id:entry.request.request_id,revision:entry.receipt.revision,mode:'apply'}:{confirmation:entry.receipt.confirmation.mode};
                const result=await entry.context.api.call(endpoint(entry)+'/'+entry.receipt.action_id+'/perform',{method:'POST',body:performBody,refreshToken:false});
                if(!owned(entry.context) || entry.invalid)return false;
                return await accept(entry,result);
            } catch(cause) {
                if((entry.phase==='perform'?owned(entry.context):current(entry.context)) && !entry.invalid) {
                    if(entry.phase==='perform'){uncertain=entry;show('操作结果尚未确认。请核对结果；不会自动重复执行。');}
                    else notify(cause.message || '操作范围未能读取。');
                }
                return false;
            } finally {if(asking===entry)finish(false,current(entry.context),true);if(operation===entry)operation=null;paint();}
        }
        async function check() {
            sync();const entry=uncertain;if(!entry || operation || !owned(entry.context) || !supported(entry))return false;
            const checkContext={...context()};operation={domain:entry.domain,context:checkContext,phase:'check'};const active=operation;
            try {
                const value=await checkContext.api.call(endpoint(entry)+'/'+entry.receipt.action_id,{refreshToken:false});
                if(!owned(checkContext) || operation!==active)return false;
                return await accept(entry,value,{transitioned:!!entry.transitionRequest});
            } catch(cause){if(owned(checkContext))show(cause.message || '暂时无法核对结果。');return false;}
            finally{if(operation===active)operation=null;paint();}
        }
        function recordQueueRemoval(action) {
            syncScope();
            if(disposed || context().queueRemovalAvailable!==true || action.owner!==context().owner || !validId(action.taskId)
                    || !validId(action.conversationId) || typeof action.transition!=='function' || !Number.isSafeInteger(action.version)
                    || action.version<=0 || action.version%2!==1)return;
            const previous=entries.find(e=>e.domain==='queue' && e.action.taskId===action.taskId && owned(e.context));
            if(previous && previous.version>=action.version)return;
            if(previous)entries=entries.filter(e=>e!==previous);
            entries.push({domain:'queue',action,context:{...context()},version:action.version,expires:now()+60000,
                receipt:{undo:{available:true,direction:'undo'}}});
            show('已删除排队消息。');
        }
        async function transition(direction) {
            sync();
            if(operation) {
                const pending=operation;
                if(direction!=='undo' || pending.phase!=='perform' || pending.waitingUndo || !reversibleEntry(pending))return false;
                pending.waitingUndo=true;await pending.done;
                if(!owned(pending.context) || pending.invalid)return false;
            }
            const entry=eligible(direction);if(!entry || !available() || operation)return false;
            let currentContext={...context()};
            const active={domain:entry.domain,context:currentContext,phase:'transition'};operation=active;paint();
            try {
                if(entry.domain==='queue'){
                    active.submitted=true;
                    const task=await entry.action.transition(entry.version,direction);
                    if(!owned(currentContext) || operation!==active || !entries.includes(entry))return false;
                    if(task.id!==entry.action.taskId || task.conversation_id!==entry.action.conversationId
                            || task.queue_removal_version!==entry.version+1)throw new Error('排队消息的操作结果尚未确认。');
                    entry.version=task.queue_removal_version;entry.expires=now()+60000;
                    entry.receipt.undo={direction:direction==='undo'?'redo':'undo',available:direction==='undo'
                        ? ['waiting','paused'].includes(task.queue_state):task.queue_removal_restorable===true};
                    entries=[...entries.filter(other=>other!==entry),entry];
                    show(direction==='undo'?'排队消息已恢复。':'已删除排队消息。');return true;
                }
                if(entry.domain==='conversation' && onNavigate && entry.context.currentId && entry.context.currentId!==currentContext.currentId) {
                    active.navigating=true;
                    if(await onNavigate(entry.context.currentId)===false || !owned(currentContext) || context().currentId!==entry.context.currentId)return false;
                    active.context=currentContext={...context()};active.navigating=false;
                }
                if(!current(currentContext))return false;
                const body={request_id:requestId(),revision:entry.receipt.revision,direction};entry.transitionRequest=body;
                entry.operationContext={...currentContext};
                active.submitted=true;
                const value=await currentContext.api.call(endpoint(entry)+'/'+entry.receipt.action_id+'/transition',{method:'POST',body,refreshToken:false});
                if(!owned(currentContext) || operation!==active)return false;
                return await accept(entry,value,{transitioned:true});
            } catch(cause) {
                if(owned(currentContext)){
                    if(entry.domain==='queue')show(cause.message || '排队消息的操作结果尚未确认。');
                    else {uncertain=entry;show('撤销或重做结果尚未确认，请核对结果。');}
                }return false;
            } finally{if(operation===active)operation=null;paint();}
        }
        function key(event) {
            if(!available() || !isActive() || event.defaultPrevented || event.repeat || event.isComposing || event.keyCode===229 || event.altKey || event.getModifierState?.('AltGraph') || doc.querySelector('dialog[open]'))return;
            const nodes=event.composedPath?.() || [event.target];
            if(nodes.some(node=>node?.isContentEditable || node?.closest?.('input,textarea,select,[contenteditable],.cm-editor,.monaco-editor,.xterm,[role="textbox"]')))return;
            const mac=/Mac|iPhone|iPad/.test(win.navigator?.userAgentData?.platform || win.navigator?.platform || ''),primary=mac?event.metaKey&&!event.ctrlKey:event.ctrlKey&&!event.metaKey;
            if(!primary)return;
            const value=event.key?.toLowerCase(),direction=value==='z'?(event.shiftKey?'redo':'undo'):!mac && value==='y' && !event.shiftKey?'redo':null;
            if(direction && can(direction)){event.preventDefault();transition(direction);}
        }
        function dispose() {if(disposed)return;finish(false,false,true);disposed=true;if(operation)operation.invalid=true;operation=null;entries=[];uncertain=null;win.clearInterval(timer);doc.removeEventListener('keydown',key);win.removeEventListener('pagehide',hide);dialog.remove();membershipDialog.remove();notice.remove();}
        function hide(event){if(!event.persisted)dispose();}
        dialog.addEventListener('cancel',event=>{event.preventDefault();finish(false);});doc.addEventListener('keydown',key);win.addEventListener('pagehide',hide);
        membershipForm.addEventListener('submit',event=>{event.preventDefault();if(asking?.domain==='membership')finish(true);});
        membershipDialog.addEventListener('cancel',event=>{event.preventDefault();finish(false);});membershipDialog.addEventListener('close',()=>{if(asking?.domain==='membership')finish(false);});
        membershipDialog.addEventListener('click',event=>{if(event.target!==membershipDialog)return;const rect=membershipDialog.getBoundingClientRect();if(event.clientX<rect.left || event.clientX>rect.right || event.clientY<rect.top || event.clientY>rect.bottom)finish(false);});
        timer=win.setInterval(sync,200);
        return {perform,performProject,performPlacement,performMembership,recordQueueRemoval,undo:()=>transition('undo'),redo:()=>transition('redo'),check,canUndo:()=>can('undo'),canRedo:()=>can('redo'),available,sync,dispose};
    }
    const api={create};if(typeof module!=='undefined' && module.exports)module.exports=api;else root.ChatSidebarActions=api;
})(typeof window!=='undefined'?window:globalThis);
