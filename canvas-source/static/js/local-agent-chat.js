(function(root) {
    'use strict';
    const ACTIVE = new Set(['queued', 'running', 'waiting_input', 'cancelling']);
    const LABELS = {queued:'等待开始', running:'正在处理', waiting_input:'需要补充信息', plan_ready:'计划已准备好',
        cancelling:'正在停止', cancelled:'已停止', interrupted:'任务已中断', completed:'已完成', failed:'未完成'};
    const key = () => root.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const normalize = value => value?.task ? value : {task:value || {}};
    const otherDevice = snapshot => snapshot?.task?.execution_scope === 'other_device';
    const withdrawnQueue = snapshot => ['editing','consumed','sending','unknown'].includes(snapshot?.task?.queue_state);
    const active = snapshot => !withdrawnQueue(snapshot) && !otherDevice(snapshot) && (snapshot?.busy === true || ACTIVE.has(snapshot?.task?.status));
    const foreignStatus = task => {
        const terminal=['completed','cancelled','interrupted','failed','plan_ready'];
        const value=task.display_status || (terminal.includes(task.status)?task.status:'sync_pending');
        return terminal.includes(value) ? value : 'sync_pending';
    };
    function imageGeneration(value) {
        const image=value?.image_generation || value?.local_image_generation;
        const labels={running:'图片生成中',succeeded:'图片已生成',partial:'部分图片已生成',failed:'图片生成失败',unknown:'图片状态待核实',cancelled:'图片生成已停止'};
        if(!image || !Object.hasOwn(labels,image.state))return null;
        return {...image,label:labels[image.state]};
    }
    const durationUnits = [[86400,'天','d'],[3600,'小时','h'],[60,'分','m'],[1,'秒','s']];
    function duration(milliseconds, compact=false) {
        let seconds=Math.max(0,Math.floor(milliseconds/1000));
        const parts=[];
        for(const [size,unit,shortUnit] of durationUnits) {
            const count=Math.floor(seconds/size);
            if(count || (size===1 && !parts.length))parts.push(count+(compact?shortUnit:unit));
            seconds%=size;
        }
        return parts.join(' ');
    }

    function contextInfo(value, readOnly=false) {
        const usage=value?.token_usage, last=usage?.last, total=usage?.total;
        const valid=value=>Number.isSafeInteger(value) && value>=0, format=value=>value.toLocaleString('zh-CN');
        // Native TokenUsage::tokens_in_context_window is last.totalTokens, not cumulative total.
        const used=valid(last?.totalTokens)?last.totalTokens:null, capacity=valid(usage?.modelContextWindow) && usage.modelContextWindow>0?usage.modelContextWindow:null;
        const count=used!==null ? `上下文 ${format(used)}${capacity!==null?' / '+format(capacity):''} tokens` : capacity!==null?`上下文容量 ${format(capacity)} tokens`:'';
        const status={running:readOnly?'上下文整理记录待同步':'正在整理上下文…',completed:'已整理上下文',interrupted:'上下文整理已中断',unknown:'上下文整理状态待确认'}[value?.compaction?.status || (value?.compacted?'completed':'')] || '';
        const lines=[];
        if(used!==null)lines.push(`最近一次模型上下文：${format(used)} tokens`);
        if(capacity!==null)lines.push(`模型上下文容量：${format(capacity)} tokens`);
        for(const [key,label] of [['inputTokens','本次输入'],['cachedInputTokens','其中缓存输入'],['outputTokens','本次输出'],['reasoningOutputTokens','其中推理输出']])if(valid(last?.[key]))lines.push(`${label}：${format(last[key])} tokens`);
        if(valid(total?.totalTokens))lines.push(`此线程累计用量：${format(total.totalTokens)} tokens`);
        return {label:[status,count || (lines.length?'上下文用量':'')].filter(Boolean).join(' · '),lines};
    }

    function artifactGroups(artifacts=[]) {
        const groups = new Map(), seen = new Set();
        for(const artifact of artifacts) {
            const path = String(artifact.path || ''), normalized = path.replace(/\\/g,'/');
            const windows = /^[A-Za-z]:\//.test(normalized) || normalized.startsWith('//');
            const identity = path ? (windows ? normalized.toLocaleLowerCase() : normalized) : 'id:' + artifact.id;
            if(seen.has(identity)) continue;
            seen.add(identity);
            const split = Math.max(path.lastIndexOf('/'),path.lastIndexOf('\\'));
            const parent = split >= 0 ? path.slice(0,split) + (split === 0 || /^[A-Za-z]:$/.test(path.slice(0,split)) ? path[split] : '') : '';
            const key = parent ? (windows ? parent.replace(/\\/g,'/').toLocaleLowerCase() : parent) : 'file:' + artifact.id;
            if(!groups.has(key)) groups.set(key,{key,path:parent,files:[],images:0});
            const group = groups.get(key);group.files.push(artifact);
            if(/\.(png|jpe?g|webp|avif|gif|bmp|tiff?|svg|heic|heif)$/i.test(path || artifact.name || '') || String(artifact.mime_type || '').startsWith('image/')) group.images++;
        }
        const filename = artifact => String(artifact.name || artifact.path || '').split(/[\\/]/).pop();
        for(const group of groups.values()) {
            group.files.sort((a,b)=>filename(a).localeCompare(filename(b),undefined,{numeric:true,sensitivity:'base'}));
        }
        return [...groups.values()];
    }

    function createClient({fetch:request, headers}) {
        let token = '', status = null;
        async function refresh() {
            const response = await request('/api/local-agent/status', {headers:headers(), credentials:'same-origin', cache:'no-store'});
            if(!response.ok) throw new Error('无法读取本地助手状态。');
            status = await response.json();token = status.token || '';return status;
        }
        async function call(path, {method='GET', body, blob=false, raw=false, signal, keepalive=false, refreshToken=true}={}) {
            if(!token) throw new Error('本地助手尚未就绪，请刷新后重试。');
            const multipart = Boolean(root.FormData && body instanceof root.FormData);
            const requestHeaders = {...headers(), 'X-Local-Agent-Token':token};
            const audio = Boolean(root.Blob && body instanceof root.Blob && body.type==='audio/wav');
            if(audio)requestHeaders['Content-Type']='audio/wav';
            if(multipart) for(const name of Object.keys(requestHeaders)) if(name.toLowerCase()==='content-type') delete requestHeaders[name];
            const response = await request('/api/local-agent' + path, {method, credentials:'same-origin',...(signal ? {signal} : {}),...(keepalive ? {keepalive:true} : {}),
                headers:requestHeaders, cache:'no-store', ...(body === undefined ? {} : {body:multipart || audio ? body : JSON.stringify(body)})});
            if(response.status === 403 && refreshToken) {
                await refresh();return call(path, {method, body, blob, raw, signal, keepalive, refreshToken:false});
            }
            if(!response.ok) {
                let data;try { data = await response.json(); } catch(_) {}
                const error = root.WorkbenchErrors?.error(data, '操作未完成，请稍后重试。', response.status)
                    || new Error(typeof data?.detail === 'string' ? data.detail : '操作未完成，请稍后重试。');
                if(path.split('?')[0]==='/attachments/upload' && [400,413,422].includes(response.status) && typeof data?.detail==='string') {
                    error.message=root.WorkbenchErrors?.redact(data.detail) ?? data.detail;
                }
                if(data?.write_receipt && typeof data.write_receipt==='object' && !Array.isArray(data.write_receipt))error.write_receipt=data.write_receipt;
                error.status = response.status;throw error;
            }
            return raw ? response : blob ? response.blob() : response.json();
        }
        const client={refresh, call, get status(){return status;}};
        root.LocalAgentTaskStream?.attach(client);return client;
    }

    function plusSuggestions(input, menu, close, reposition) {
        const doc=input.ownerDocument, win=doc.defaultView;
        const empty=doc.createElement('p');
        empty.className='la-hint';empty.textContent='无结果';empty.hidden=true;
        let start=0,prefix='',suffix='',selected=null,items=[],previousAria=null,serial=0;
        function select(node,scroll=false) {
            selected?.removeAttribute('data-plus-active');
            selected=node;
            if(!node){input.removeAttribute('aria-activedescendant');return;}
            if(!node.id)node.id=menu.id+'-item-'+(++serial);
            node.setAttribute('data-plus-active','');input.setAttribute('aria-activedescendant',node.id);
            if(scroll)node.scrollIntoView({block:'nearest',inline:'nearest'});
        }
        function query() {
            const end=input.selectionEnd;
            if(input.selectionStart!==end || end<start || input.value.slice(0,start)!==prefix || input.value.slice(end)!==suffix)return null;
            const text=input.value.slice(start,end);
            return /[\r\n]/.test(text)?null:text;
        }
        function refresh() {
            if(!previousAria)return;
            const text=query();
            if(text===null){close();return;}
            const needle=text.trim().toLocaleLowerCase();
            const previous=selected;
            items=[];
            for(const node of menu.querySelectorAll('button')){
                const matches=!needle || node.textContent.toLocaleLowerCase().includes(needle);
                node.toggleAttribute('data-plus-filtered',!matches);
                if(matches && !node.hidden && !node.disabled)items.push(node);
            }
            empty.hidden=!needle || items.length>0;
            menu.toggleAttribute('data-plus-search',!!needle);
            select(items.includes(previous)?previous:items[0]);
            reposition();
        }
        function choose(event) {
            const node=event.target.closest?.('button');
            if(!previousAria || !items.includes(node))return;
            const text=query();
            if(text===null){event.preventDefault();event.stopImmediatePropagation();close();return;}
            if(text){input.setRangeText('',start,input.selectionEnd,'end');input.dispatchEvent(new win.Event('input',{bubbles:true}));}
        }
        function keyboard(event) {
            if(event.target!==input || !previousAria || event.isComposing || event.keyCode===229)return;
            if(event.key==='Tab'){close();return;}
            if(event.key==='Enter' && (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)){
                event.preventDefault();event.stopImmediatePropagation();return;
            }
            if(event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)return;
            if(!['Escape','Enter','Home','End','ArrowUp','ArrowDown'].includes(event.key))return;
            event.preventDefault();event.stopImmediatePropagation();
            if(event.key==='Escape'){close();return;}
            if(event.key==='Enter'){selected?.click();return;}
            if(!items.length)return;
            const index=items.indexOf(selected);
            const next=event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowUp'?-1:1)+items.length)%items.length;
            select(items[next],true);
        }
        function mouseDown(event){if(previousAria && event.button===0 && event.target.closest?.('button'))event.preventDefault();}
        function hover(event){const row=event.target.closest?.('button');if(previousAria && items.includes(row))select(row);}
        menu.addEventListener('mousedown',mouseDown);
        menu.addEventListener('pointermove',hover);
        menu.addEventListener('click',choose,true);
        function reset() {
            if(!previousAria)return;
            win.removeEventListener('keydown',keyboard,true);
            input.removeEventListener('input',refresh);doc.removeEventListener('selectionchange',refresh);
            select(null);empty.hidden=true;menu.removeAttribute('data-plus-search');
            for(const row of menu.querySelectorAll('[data-plus-filtered]'))row.removeAttribute('data-plus-filtered');
            for(const [key,value] of previousAria)if(value===null)input.removeAttribute(key);else input.setAttribute(key,value);
            previousAria=null;items=[];
        }
        return {refresh,reset,open(){
            if(empty.parentElement!==menu)menu.append(empty);
            start=input.selectionStart;input.setSelectionRange(start,start);
            prefix=input.value.slice(0,start);suffix=input.value.slice(start);
            previousAria=['aria-controls','aria-expanded','aria-activedescendant'].map(key=>[key,input.getAttribute(key)]);
            input.setAttribute('aria-controls',menu.id);input.setAttribute('aria-expanded','true');
            win.addEventListener('keydown',keyboard,true);input.addEventListener('input',refresh);doc.addEventListener('selectionchange',refresh);
            input.focus({preventScroll:true});refresh();
        }};
    }

    function create({controls, messages, headers, getConversation, getExecutionProject, renderMarkdown, notify,
                     onConversation=()=>{}, onText=()=>{}, onFinish=()=>{}, onAttention=()=>{}, onBusyChange=()=>{},onAvailabilityChange=()=>{},onChatSettings=()=>{},onReviewAccepted=()=>{},onAppFollowup=null,onAppSettings=null,onAttachArtifact=null,onPreviewFileSelection=null,onFileRichSource=null,fileRichEnabled=()=>true,
                     isPreparing=()=>false, ensureExecutionReady=null, onSkill=()=>{}, listSkills, onDraftChange=()=>{}, validateReferences=()=>{}, referenceStrip, pluginStrip,
                     projectStrip, onProjectChange=()=>{}, onProjectCatalog=()=>{},onSharedProjectSelection=null,queueHost,onBeginQueuedEdit,onQueueState,onQueuedMessageRemoved,onQueuedMessageRestored,onQueueRemovalHistory,contextKey=()=>'',
                     fetch:request=root.fetch.bind(root), pollMs=1000}) {
        const doc = controls.ownerDocument, api = createClient({fetch:request, headers});
        root.addEventListener?.('pagehide',event=>{if(!event.persisted)api.closeTaskStreams?.();});
        const storageKey = '890-local-agent-pending:' + (headers()['X-User-ID'] || headers()['x-user-id'] || '');
        const cards = new Map(), tracking = new Map(), maintenanceTracking = new Map();
        root.addEventListener?.('pagehide',event=>{if(!event.persisted)for(const card of cards.values())for(const widget of card.mcpApps?.values() || [])widget.dispose();});
        const defaults=()=>root.AgentSettings?.get() || {};
        const defaultAccess=()=>['request_approval','auto_review','full_access'].includes(defaults().default_access_mode) ? defaults().default_access_mode : 'full_access';
        const elicitationPending = new Set();
        const questionDrafts = new Map(), submittedQuestions = new Map(), questionDialogs = new Set();
        const questionTimers = new Map(), questionTimerStates = new Map();let questionWake = null;
        let available = false, mode = 'execute', workdir = '', defaultWorkdir = '', accessMode = defaultAccess(), localReferences = [];
        const configurationEnabled=()=>api.status?.capabilities?.configuration_layers===true;
        function permissionRequest(){return configurationEnabled()?{permission_source:'explicit'}:{};}
        let restoredDraftId = null, restoredDraft = null;
        let referenceVersion = 0, referencePending = false, draftProject = null, pluginIds = [], pluginCatalog = [];
        let draftWsl = null;
        let closeWslPicker=null;
        const wslTarget = () => getConversation()?.wsl_target || (!getConversation()?.id && draftWsl) || null;
        let wslChoice = null, wslCatalog = null, wslCatalogRevision = 0;
        const wslScope = target => target && JSON.stringify([currentId(),target.host_id,target.config_revision,target.root]);
        function wslModels(){
            const target=wslTarget();
            if(!target)return [];
            return wslCatalog?.scope===wslScope(target) ? wslCatalog.models : target.models || [target.model].filter(Boolean);
        }
        function wslModel(){
            const target=wslTarget();
            return wslChoice && wslChoice.scope===wslScope(target) ? wslChoice.model : target?.model;
        }
        function wslReasoningModels(){
            const target=wslTarget();
            if(!target)return {};
            return (wslCatalog?.scope===wslScope(target) ? wslCatalog.reasoning : target.reasoning_models) || {};
        }
        function wslEffort(){
            const target=wslTarget();
            const explicit=wslChoice?.scope===wslScope(target) && Object.hasOwn(wslChoice,'effort');
            const value=explicit?wslChoice.effort:target?.reasoning_effort;
            return wslReasoningModels()[wslModel()]?.options.includes(value)?value:null;
        }
        function chooseWslEffort(value){
            const model=wslModel(),info=wslReasoningModels()[model];
            if(!info || busy() || value!==null && !info.options.includes(value))return false;
            wslChoice={scope:wslScope(wslTarget()),model,effort:value};onDraftChange();return true;
        }
        function wslUsesApimart(){
            const target=wslTarget();
            return Boolean(target && (wslCatalog?.scope===wslScope(target) ? wslCatalog.apimart : target.apimart_pricing===true));
        }
        function chooseWslModel(model){
            if(!wslModels().includes(model) || busy())return false;
            const info=wslReasoningModels()[model],previous=wslEffort();
            wslChoice={scope:wslScope(wslTarget()),model,...(info?{effort:info.options.includes(previous)?previous:null}:{})};
            onDraftChange();return true;
        }
        async function refreshWslModels(){
            const target=wslTarget(), scope=wslScope(target);
            if(!target)return;
            const revision=++wslCatalogRevision;
            let data;
            try{data=await api.call('/wsl-chat/targets');}
            catch(error){
                if(revision!==wslCatalogRevision || scope!==wslScope(wslTarget()))return;
                wslCatalog={scope,models:[]};throw error;
            }
            if(revision!==wslCatalogRevision || scope!==wslScope(wslTarget()))return;
            const row=data.targets?.find(r=>r.host_id===target.host_id && r.config_revision===target.config_revision && r.root===target.root);
            wslCatalog={scope,models:row?.available ? row.models || [row.model] : [],apimart:row?.available && row.apimart_pricing===true,
                reasoning:row?.available?row.reasoning_models:{}};
        }
        let queuePluginChange = false;
        let creating = false, queueCreating = false, restoring = 0, navigation = 0, visibleId = null, restoringId = '', steeringId = '';
        let stoppingAll = false, pendingCreate = null, creatingPromise = null, queuePromise = null, restorePromise = null, pendingSteer = null, taskQueue = null;
        const cancellations=new Map(),stoppedConversations=new Set(),actions=new Map();
        const make = (tag, className, text) => {
            const node = doc.createElement(tag);if(className) node.className = className;
            if(text !== undefined) node.textContent = text;return node;
        };
        const button = (text, handler, className='la-button') => {
            const node = make('button', className, text);node.type = 'button';node.addEventListener('click', handler);return node;
        };
        const icon = name => {const node=make('i','la-menu-icon');node.setAttribute('data-lucide',name);node.setAttribute('aria-hidden','true');return node;};
        const sleep = ms => new Promise(resolve => root.setTimeout(resolve, ms));
        const currentId = () => getConversation()?.id || '';
        const busy = () => Boolean((creating || queueCreating) && (pendingCreate?.conversation_id || '') === currentId()
            || taskQueue?.isSending?.(currentId())
            || [...actions.values()].some(entry=>entry.pending && entry.conversationId===currentId()) || restoring > 0 && restoringId === currentId()
            || steeringId && steeringId === currentId() || [...maintenanceTracking.values()].some(item=>item.snapshot.task.conversation_id===currentId()) || [...tracking.values()].some(item => item.snapshot.task.conversation_id === currentId() && active(item.snapshot)));
        const anyBusy = () => creating || queueCreating || actions.size>0 || restoring > 0 || Boolean(steeringId) || taskQueue?.isAnySending?.() || maintenanceTracking.size>0 || [...tracking.values()].some(item => active(item.snapshot));
        const stopping = conversationId => stoppingAll || stoppedConversations.has(conversationId || '');
        const cancellationFor=conversationId=>cancellations.get('*') || cancellations.get(conversationId || '');
        const canQueue = () => available && !taskQueue?.isSending?.(currentId()) && !creating && !queueCreating && ![...actions.values()].some(entry=>entry.pending && entry.conversationId===currentId()) && !restoring && !steeringId && !cancellationFor(currentId()) && !stopping(getConversation()?.id) && !pendingCreate && !isPreparing() &&
            Boolean(getConversation()?.id) && [...tracking.values()].some(item => item.snapshot.task.conversation_id === getConversation().id &&
                active(item.snapshot) && ['running','waiting_input','queued'].includes(item.snapshot.task.status));
        const canSubmitQueueEdit = () => available && !taskQueue?.isSending?.(currentId()) && api.status?.capabilities?.queued_messages===true && Boolean(currentId()) && !creating && !queueCreating && !pendingCreate && !restoring && !steeringId && !cancellationFor(currentId()) && !stopping(currentId()) && !isPreparing() && ![...actions.values()].some(entry=>entry.pending && entry.conversationId===currentId());
        taskQueue=queueHost && root.ChatTaskQueue ? root.ChatTaskQueue.create({host:queueHost,api,getConversation,
            isPreparing:()=>isPreparing() || creating || queueCreating || Boolean(cancellationFor(currentId())) || Boolean(steeringId) || Boolean(pendingCreate) || Boolean(restoring) || [...actions.values()].some(entry=>entry.pending && entry.conversationId===currentId()),onBeginEdit:onBeginQueuedEdit,
            onCancel:(id,node)=>cancelQueued(id,node),onAction:acceptQueueAction,onPendingChange:state=>{if(state?.started){stoppingAll=false;stoppedConversations.delete(state.conversation_id);}announce();},onState:onQueueState,notify,icons:()=>root.lucide?.createIcons()}) : null;
        root.addEventListener?.('pagehide',event=>{if(!event.persisted)taskQueue?.destroy();});
        const steerTarget = () => [...tracking.values()].find(item => item.snapshot.task.conversation_id === currentId() &&
            item.snapshot.task.status === 'running' && item.snapshot.task.active_turn_id && active(item.snapshot));
        const canSteer = () => {
            const task=steerTarget()?.snapshot.task;
            if(!canQueue() || steeringId || !task || doc.querySelector?.('#messageInput [data-mention-kind="app"]'))return false;
            if(!wslTarget())return true;
            const effort=wslEffort() ?? wslReasoningModels()[wslModel()]?.default ?? null;
            return task.model===wslModel() && task.mode===mode && (task.reasoning_effort ?? null)===effort;
        };
        const canAddFiles = () => available && !referencePending && !isPreparing() && (!busy() || (wslTarget() && canQueue()));
        const atBottom = () => messages.scrollHeight - messages.scrollTop - messages.clientHeight < 120;
        function announce() {
            const state = busy(),cancellation=cancellationFor(currentId());stop.hidden = !state || [...maintenanceTracking.values()].some(item=>item.snapshot.task.conversation_id===currentId());stop.disabled = Boolean(cancellation);
            stop.textContent = cancellation ? '正在停止…' : '停止';
            projectPicker?.setDisabled(state || !available);execute.disabled = state || !available;plan.disabled = state || !available;permission.disabled = state || !available;plus.disabled = !available;
            for(const item of [requestApproval, restricted, fullAccess, addFiles]) item.disabled = state || !available;
            addFiles.disabled = !canAddFiles();
            remoteFiles.hidden=!wslTarget() || api.status?.capabilities?.wsl_composer_file_picker!==true;
            remoteFiles.disabled=!canAddFiles();
            if(wslTarget()) permission.disabled=true;
            syncProjectStrip();renderContextUsage();onBusyChange(state);
        }
        function report(error) {notify(root.WorkbenchErrors?.message(error, '操作未完成，请稍后重试。') || error?.message || '操作未完成，请稍后重试。');}
        function markdown(node, text) {
            node.classList.add('chat-markdown');renderMarkdown(node, String(text || ''));
        }
        function rememberSubmission(body) {
            pendingCreate = body;
            try {if(body) root.sessionStorage.setItem(storageKey, JSON.stringify(body));else root.sessionStorage.removeItem(storageKey);} catch(_) {}
        }
        function pathLabel() {
            const conversation = getConversation();
            const project = conversation?.local_project || (!conversation?.id ? draftProject : null);
            if(project) workdir = project.path;
            projectPicker?.setProject(project);
            syncProjectStrip();
        }
        function syncProjectStrip() {
            const conversation=getConversation();
            if(projectStrip) projectStrip.hidden = !available || Boolean(conversation?.id || conversation?.messages?.length || creating && !pendingCreate?.conversation_id);
        }
        function chooseMode(value) {
            if(busy()) return;
            mode = value;execute.hidden = value !== 'plan';plan.setAttribute('aria-checked', String(value === 'plan'));
            onDraftChange();
        }
        const execute = button('计划模式 ×', () => chooseMode('execute'), 'la-button la-plan-chip');
        execute.setAttribute('aria-label', '关闭计划模式');
        const plan = button('计划模式', () => {chooseMode(mode === 'plan' ? 'execute' : 'plan');const target=editorMenu?editor:plus;closeMenus();target.focus();});
        plan.setAttribute('role', 'menuitemcheckbox');plan.title = '先讨论方案，再由你选择执行';
        const projectPicker = projectStrip && root.LocalAgentProjects ? root.LocalAgentProjects.create({
            container:projectStrip, api, getConversation, isBusy:()=>busy() || isPreparing(), notify,
            onCatalog:onProjectCatalog,
            getWsl:wslTarget,
            onWsl:async target=>{
                if(getConversation()?.id || busy() || isPreparing())return;
                draftWsl=target;wslChoice=null;wslCatalog=null;draftProject=null;workdir='';
                syncRemoteReferences();
                pathLabel();updateAccess();announce();await onDraftChange();await onProjectChange(null,null);
            },
            onSelect:async(project, conversation)=>{
                draftWsl=null;wslChoice=null;wslCatalog=null;
                syncRemoteReferences();
                draftProject = project;
                if(conversation) onConversation(conversation);
                syncHtmlPreview();
                workdir = project?.path || defaults().default_workdir || defaultWorkdir;
                const saved = await onDraftChange();
                if(saved === false) return false;
                await onProjectChange(project, conversation);
            }
        }) : null;
        const stop = button('停止', () => cancel().catch(report), 'la-button la-stop');stop.hidden = true;
        const plus = button('+', () => toggleMenu(menu, plus), 'la-button la-add');plus.setAttribute('aria-label', '添加资料与技能');
        if(root.ChatDesktopIcons && !doc.body.classList.contains('chat-embed-panel'))plus.innerHTML=root.ChatDesktopIcons.markup('plus');
        else plus.replaceChildren(icon('plus'));
        const permission = button('工作目录', () => toggleMenu(permissions, permission), 'la-button la-permission');
        permission.setAttribute('aria-label', '任务权限');
        const menu = make('div', 'la-composer-menu'), permissions = make('div', 'la-composer-menu la-permission-menu');
        menu.id = 'la-add-menu';permissions.id = 'la-permission-menu';
        const editor=doc.getElementById?.('messageInput');
        const editorMenu=editor && !doc.body.classList.contains('chat-embed-panel') && !/Android|iPad|iPhone|iPod/i.test(root.navigator?.userAgent || '')
            ? plusSuggestions(editor,menu,closeMenus,()=>positionMenu(menu,plus)) : null;
        for(const [popup, trigger] of [[menu, plus], [permissions, permission]]) {
            popup.hidden = true;popup.setAttribute('role', 'menu');trigger.setAttribute('aria-haspopup', 'menu');
            trigger.setAttribute('aria-expanded', 'false');trigger.setAttribute('aria-controls', popup.id);
            doc.body.append(popup);
            popup.addEventListener('keydown', event => {
                const options = [...popup.querySelectorAll('button')].filter(node => !node.disabled && !node.hidden);
                if(event.key === 'Escape') {event.preventDefault();event.stopPropagation();closeMenus();trigger.focus();}
                else if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
                    event.preventDefault();const index = options.indexOf(doc.activeElement);
                    options[event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + (event.key === 'ArrowUp' ? -1 : 1) + options.length) % options.length]?.focus();
                } else if(event.key === 'Tab') {
                    if(popup===permissions && !doc.body.classList.contains('chat-embed-panel'))event.preventDefault();
                    else closeMenus();
                }
            });
            trigger.addEventListener('keydown', event => {
                if(['ArrowDown','ArrowUp'].includes(event.key)) {event.preventDefault();toggleMenu(popup, trigger, true);}
            });
        }
        const permissionLayout=root.ResizeObserver && !doc.body.classList.contains('chat-embed-panel')
            ? new root.ResizeObserver(()=>{if(!permissions.hidden)positionMenu(permissions,permission);}) : null;
        function closeMenus() {
            permissionLayout?.disconnect();
            editorMenu?.reset();
            menu.hidden = true;permissions.hidden = true;plus.setAttribute('aria-expanded', 'false');permission.setAttribute('aria-expanded', 'false');
        }
        function syncAppshot() {
            const state=root.chatComposerAppshot?.state();
            appshot.hidden=!state?.visible;appshot.disabled=!state?.enabled;
            appshotLabel.textContent=state?.label || '附加应用快照';
            if(state?.iconSmallDataURL)appshotImage.src=state.iconSmallDataURL;
            else appshotImage.removeAttribute('src');
            if(!menu.hidden){if(editorMenu)editorMenu.refresh();else positionMenu(menu,plus);}
        }
        function toggleMenu(popup, trigger, open=popup.hidden) {
            closeMenus();if(!open) return;popup.hidden = false;trigger.setAttribute('aria-expanded', 'true');
            trigger.setAttribute('aria-controls',popup.id);
            positionMenu(popup,trigger);
            if(popup===permissions && permissionLayout){
                permissionLayout.observe(doc.documentElement);
                permissionLayout.observe(permissions);
            }
            const selected=popup===permissions ? ({request_approval:requestApproval,auto_review:restricted,full_access:fullAccess}[accessMode] || requestApproval) : popup.querySelector('button');
            if(popup===menu && editorMenu)editorMenu.open();else selected?.focus();
            if(popup===menu)root.chatComposerAppshot?.prepare();
            if(popup===menu && listSkills) loadMenuSkills();
            if(popup===menu && listSkills) refreshPlugins();
        }
        function positionMenu(popup,trigger) {
            const rect = (popup === menu ? controls.closest('.composer-body') || controls : trigger).getBoundingClientRect(), body = doc.body.getBoundingClientRect();
            const scale = body.width / doc.body.offsetWidth || 1;
            if(popup===menu && !doc.body.classList.contains('chat-embed-panel')){
                const anchor=root.matchMedia?.('(width < 40rem)').matches ? trigger.getBoundingClientRect() : rect;
                const bottom=anchor.top/scale-4,width=Math.min(rect.width/scale,Math.max(0,root.innerWidth/scale-24));
                popup.style.width=width+'px';
                popup.style.left=(Math.max(12,Math.min(rect.left/scale,root.innerWidth/scale-width-12))-body.left/scale)+'px';
                popup.style.maxHeight=Math.max(0,Math.min(320,bottom-12))+'px';
                popup.style.top=(bottom-popup.offsetHeight-body.top/scale)+'px';
                return;
            }
            if(popup===permissions && !doc.body.classList.contains('chat-embed-panel')){
                const edge=7, gap=5, width=root.innerWidth/scale, height=root.innerHeight/scale;
                popup.style.maxWidth=Math.max(0,width-16)+'px';
                const above=Math.max(0,rect.top/scale-gap-edge), below=Math.max(0,height-rect.bottom/scale-gap-edge);
                popup.style.maxHeight=Math.max(above,below)+'px';
                const box=popup.getBoundingClientRect(), openAbove=box.height/scale<=above || above>=below;
                const left=Math.max(edge,Math.min(rect.left/scale+1,width-box.width/scale-edge));
                popup.style.left=(left-body.left/scale)+'px';
                popup.style.top=((openAbove?rect.top/scale-gap-box.height/scale:rect.bottom/scale+gap)-body.top/scale)+'px';
                return;
            }
            if(popup === menu) popup.style.width = `${Math.min(rect.width / scale, (root.innerWidth - 24) / scale)}px`;
            popup.style.left = `${(Math.max(10, Math.min(rect.left, root.innerWidth - popup.offsetWidth * scale - 10)) - body.left) / scale}px`;
            popup.style.top = `${(Math.max(10, rect.top - popup.offsetHeight * scale - 8) - body.top) / scale}px`;
        }
        doc.addEventListener?.('click', event => {
            const path=event.composedPath?.() || [];
            if(editorMenu && !menu.hidden && event.target===editor)return;
            if(![menu,permissions,plus,permission].some(node=>node.contains(event.target) || path.includes(node)))closeMenus();
        });
        root.addEventListener?.('resize', ()=>{if(!menu.hidden)positionMenu(menu,plus);if(!permissions.hidden)positionMenu(permissions,permission);});
        const addFiles = button('文件和文件夹', event => {event?.stopPropagation();return openReference();});
        const appshot=button('',event=>{event?.stopPropagation();closeMenus();root.chatComposerAppshot?.invoke();});
        const appshotLabel=make('span','','附加应用快照');
        const appshotImage=make('img','la-menu-icon');appshotImage.alt='';
        appshot.dataset.appshotCapture='';appshot.hidden=true;appshot.disabled=true;appshot.append(appshotImage,icon('app-window'),appshotLabel);
        const remoteFiles=button('添加远程文件',()=>openWslFiles(),'la-button la-wsl-file-action');remoteFiles.hidden=true;
        remoteFiles.prepend(icon('paperclip'));
        const skill = button('选择技能', event => {event?.stopPropagation();closeMenus();onSkill();});
        addFiles.prepend(icon('paperclip'));plan.prepend(icon('list-checks'));skill.prepend(icon('box'));
        menu.append(addFiles, appshot, remoteFiles, plan, make('hr'), skill);
        const skillList=make('div','la-inline-skills');let menuRevision=0;
        const pluginList=make('div','la-inline-skills');
        const pluginSelection=pluginStrip || make('div','la-reference-strip');if(!pluginStrip)controls.append(pluginSelection);
        async function refreshPlugins() {
            try {const result=await api.call('/plugins');pluginCatalog=result.plugins || [];renderMenuPlugins();}
            catch(_) {pluginList.replaceChildren(make('p','la-hint','插件暂时未能加载'),button('重试',refreshPlugins));if(!menu.hidden)editorMenu?.refresh();}
        }
        function selectPlugin(id,toggle=false) {
            if(!pluginCatalog.some(item=>item.id===id && item.installed && item.enabled && item.can_use))return false;
            pluginIds=pluginIds.includes(id)?(toggle?pluginIds.filter(value=>value!==id):pluginIds):[...pluginIds,id];
            if(canQueue()){queuePluginChange=true;onBusyChange(busy());}
            onDraftChange();renderMenuPlugins();root.lucide?.createIcons();return true;
        }
        function renderMenuPlugins() {
            const focusedPlugin=doc.activeElement?.dataset?.pluginId;
            pluginList.replaceChildren();
            pluginSelection.replaceChildren();
            for(const id of pluginIds){const plugin=pluginCatalog.find(item=>item.id===id),chip=make('span','la-reference-chip');chip.append(icon('puzzle'),make('span','',plugin?.name || id));const remove=button('×',()=>{pluginIds=pluginIds.filter(value=>value!==id);if(canQueue()){queuePluginChange=true;onBusyChange(busy());}renderMenuPlugins();onDraftChange();});remove.setAttribute('aria-label','移除插件 '+(plugin?.name || id));chip.append(remove);pluginSelection.append(chip);}
            const usable=pluginCatalog.filter(item=>item.installed && item.enabled && item.can_use);
            if(!usable.length)pluginList.append(make('p','la-hint','在侧栏「插件」中安装和启用插件'));
            for(const item of usable) {
                const option=button('',()=>selectPlugin(item.id,true),'la-button la-inline-skill');
                option.setAttribute('role','menuitemcheckbox');option.setAttribute('aria-checked',String(pluginIds.includes(item.id)));option.dataset.pluginId=item.id;
                option.append(icon(pluginIds.includes(item.id)?'check':'puzzle'),make('span','la-inline-skill-title',item.name || item.id),make('small','',item.description || ''));
                pluginList.append(option);
                if(focusedPlugin===item.id && !menu.hidden)option.focus();
            }
            if(!menu.hidden){root.lucide?.createIcons();if(editorMenu)editorMenu.refresh();else positionMenu(menu,plus);}
        }
        async function loadMenuSkills() {
            const revision=++menuRevision, conversation=currentId();
            skillList.replaceChildren(make('p','la-hint','正在加载技能…'));
            try {
                const skills=await listSkills();
                if(revision!==menuRevision || conversation!==currentId() || menu.hidden) return;
                skillList.replaceChildren();
                if(!skills.length) skillList.append(make('p','la-hint','暂无可用技能'));
                for(const item of skills) {
                    const option=button('',()=>{closeMenus();onSkill(item.id);},'la-button la-inline-skill');
                    option.setAttribute('role','menuitem');option.dataset.skillId=item.id;
                    option.append(icon('box'),make('span','la-inline-skill-title',item.title || item.id),make('small','',item.description || ''));
                    skillList.append(option);
                }
                root.lucide?.createIcons();if(editorMenu)editorMenu.refresh();else positionMenu(menu,plus);
            } catch(error) {
                if(revision!==menuRevision || menu.hidden) return;
                skillList.replaceChildren(make('p','la-hint','技能暂时未能加载'),button('重试',loadMenuSkills));
                editorMenu?.refresh();
            }
        }
        for(const node of menu.querySelectorAll('button')) if(node !== plan) node.setAttribute('role', 'menuitem');
        const permissionPreferenceKey='890-preferred-non-full-access:'+JSON.stringify([root.location?.origin || 'local',headers()['X-User-ID'] || headers()['x-user-id'] || '']);
        function rememberRestrictedAccess(value) {
            if(['request_approval','auto_review'].includes(value))try{root.localStorage?.setItem(permissionPreferenceKey,value);}catch(_){}
        }
        function preferredRestrictedAccess(base) {
            if(!base)return null;
            const allowed=base.fallback_modes || (base.fallback_mode?[base.fallback_mode]:[]);
            try{const preferred=root.localStorage?.getItem(permissionPreferenceKey);if(preferred && allowed.includes(preferred))return preferred;if(preferred)root.localStorage?.removeItem(permissionPreferenceKey);}catch(_){}
            return allowed.includes(base.fallback_mode)?base.fallback_mode:null;
        }
        function chooseAccess(value) {
            if(busy() || isPreparing()) return;rememberRestrictedAccess(value);accessMode = value;updateAccess();closeMenus();permission.focus();onDraftChange();
        }
        function ultraPermissionContext(base) {
            const fallback=preferredRestrictedAccess(base);
            return {access_mode:accessMode,permission_profile_id:null,fallback_mode:fallback};
        }
        function chooseUltraFallback(value) {
            if(!available || busy() || isPreparing() || !['request_approval','auto_review'].includes(value))return false;
            chooseAccess(value);return true;
        }
        function updateAccess() {
            if(wslTarget()){
                permission.replaceChildren(icon('shield-check'),make('span','','WSL 只读'));
                permission.dataset.access='request_approval';permission.title='WSL 工作目录只读，扩展权限需要批准';permission.disabled=true;return;
            }
            const shownAccess = available ? accessMode : '';
            permission.replaceChildren(icon(shownAccess === 'full_access' ? 'shield-alert' : shownAccess === 'request_approval' ? 'hand' : 'shield-check'),make('span','',!shownAccess ? '任务权限' : shownAccess === 'full_access' ? '完全访问' : shownAccess === 'auto_review' ? '帮我批准' : shownAccess === 'request_approval' ? '请求批准' : '受限权限'));
            permission.dataset.access = shownAccess;
            requestApproval.setAttribute('aria-checked', String(accessMode === 'request_approval'));
            restricted.setAttribute('aria-checked', String(accessMode === 'auto_review'));
            fullAccess.setAttribute('aria-checked', String(accessMode === 'full_access'));
            root.lucide?.createIcons();
        }
        const requestApproval = button('', () => chooseAccess('request_approval'));
        const requestApprovalCopy = make('span','la-access-copy','请求批准');requestApprovalCopy.append(make('small','','编辑工作目录外文件或使用网络前询问'));
        requestApproval.append(icon('hand'),requestApprovalCopy);
        const restricted = button('', () => chooseAccess('auto_review'));
        const restrictedCopy=make('span','la-access-copy','帮我批准');restrictedCopy.append(make('small','','仅对检测到的风险操作请求批准'));
        restricted.append(icon('shield-check'),restrictedCopy);
        let accessContext = null;
        const fullAccess = button('', () => {
            if(busy() || isPreparing()) return;
            closeMenus();
            if(accessMode === 'full_access') {permission.focus();return;}
            accessContext = getConversation();accessConfirm.showModal();cancelAccess.focus();
        });
        fullAccess.classList.add('la-full-access');
        const fullCopy=make('span','la-access-copy','完全访问权限');fullCopy.append(make('small','','访问互联网和此账户有权访问的本机文件'));
        fullAccess.append(icon('shield-alert'),fullCopy);
        for(const node of [requestApproval, restricted, fullAccess]) {
            node.setAttribute('role', 'menuitemradio');const check=icon('check');check.className+=' la-menu-check';node.append(check);
        }
        const permissionHead=make('div','la-permission-head'),permissionHelp=button('了解更多',()=>{closeMenus();permissionInfo.showModal();closePermissionInfo.focus();},'la-permission-help');
        permissionHelp.setAttribute('role','menuitem');
        permissionHead.append(make('h3','la-permission-heading','应如何批准 890 Agent 操作？'),permissionHelp);
        permissions.append(permissionHead,requestApproval,restricted,fullAccess);
        const permissionInfo=make('dialog','la-dialog la-permission-info'),permissionInfoTitle=make('h2','','任务权限说明');
        permissionInfoTitle.id='la-permission-info-title';permissionInfo.setAttribute('aria-labelledby',permissionInfoTitle.id);
        const permissionInfoHead=make('div','la-dialog-head'),permissionInfoBody=make('div','la-dialog-body'),permissionInfoFoot=make('div','la-dialog-foot');
        permissionInfoHead.append(permissionInfoTitle);
        for(const [title,text] of [['请求批准','默认在工作目录内处理文件；需要编辑目录外文件或访问网络时，向你请求批准。'],
            ['帮我批准','自动检查需要额外权限的操作；检测到需要你判断的风险时，再请求批准。'],
            ['完全访问权限','不逐次请求批准，可访问网络并处理当前 Windows 账户有权访问的本机文件；系统权限、已配置工具的授权和网络条件仍然有效。']]) {
            const section=make('section');section.append(make('strong','',title),make('p','',text));permissionInfoBody.append(section);
        }
        permissionInfoBody.append(make('p','la-hint','这些选项用于执行模式。计划模式保持只读；运行中的任务不会因查看此说明而改变权限。'));
        const closePermissionInfo=button('知道了',()=>permissionInfo.close());permissionInfoFoot.append(closePermissionInfo);
        permissionInfo.append(permissionInfoHead,permissionInfoBody,permissionInfoFoot);doc.body.append(permissionInfo);
        permissionInfo.addEventListener('close',()=>permission.focus());
        const accessConfirm = make('dialog', 'la-dialog la-access-confirm');
        const accessTitle = make('h2', '', '要开启完全访问权限吗？');accessTitle.id = 'la-access-confirm-title';
        accessConfirm.setAttribute('aria-labelledby', accessTitle.id);
        const accessHead = make('div', 'la-dialog-head');accessHead.append(accessTitle);
        const accessBody = make('div', 'la-dialog-body');
        accessBody.append(make('p', '', '890 Agent 可在不逐次请求批准的情况下，执行以下操作：'));
        const accessList = make('ul', 'la-access-list');
        for(const [title, detail] of [['文件和文件夹','读取、创建、修改、上传或删除当前 Windows 账户有权访问的文件。'],
            ['终端命令','运行命令和程序，执行当前账户权限允许的操作。'],
            ['互联网和已连接的工具','访问网络、发送数据并使用已配置的扩展工具。']]) {
            const item = make('li');item.append(make('strong', '', title), make('p', '', detail));accessList.append(item);
        }
        accessBody.append(accessList, make('p', 'la-hint', '这些操作可能造成文件丢失或数据外发。系统权限与网络条件仍然有效；你可以随时切回“帮我批准”。'));
        const accessFoot = make('div', 'la-dialog-foot');
        const cancelAccess = button('取消', () => accessConfirm.close());
        const confirmAccess = button('确认开启', () => {
            if(accessContext !== getConversation() || busy() || isPreparing()) {accessConfirm.close();return;}
            chooseAccess('full_access');accessConfirm.close();
        }, 'la-button la-primary');
        accessFoot.append(cancelAccess, confirmAccess);accessConfirm.append(accessHead, accessBody, accessFoot);doc.body.append(accessConfirm);
        accessConfirm.addEventListener('close', () => {accessContext = null;permission.focus();});
        const contextUsage=make('div','la-context-usage'),contextSummary=make('span','la-context-summary'),contextPanel=make('div','la-context-panel');
        const contextHeading=make('span','','背景信息窗口：'),contextPercent=make('span'),contextCount=make('span');
        contextPanel.id='contextUsageTooltip';contextPanel.popover='manual';contextPanel.setAttribute('role','tooltip');
        contextSummary.tabIndex=0;contextSummary.setAttribute('role','img');contextSummary.setAttribute('aria-label','背景信息窗口');
        contextSummary.setAttribute('aria-describedby',contextPanel.id);
        contextPanel.append(contextHeading,contextPercent,contextCount);contextUsage.append(contextSummary,contextPanel);contextUsage.hidden=true;
        let contextHoverTimer,contextUsageEnabled=defaults().show_context_window_usage!==false;
        function hideContextTooltip(){
            root.clearTimeout(contextHoverTimer);
            contextPanel.hidePopover?.();
        }
        function showContextTooltip(){
            if(contextUsage.hidden)return;
            contextPanel.showPopover();
            const ring=contextSummary.getBoundingClientRect(),panel=contextPanel.getBoundingClientRect();
            const scale=contextPanel.currentCSSZoom || 1;
            contextPanel.style.left=Math.max(4,Math.min(root.innerWidth-panel.width-4,ring.left+(ring.width-panel.width)/2))/scale+'px';
            const above=ring.top-panel.height-4*scale;
            const top=above>=4 ? above : Math.min(ring.bottom+4*scale,root.innerHeight-panel.height-4);
            contextPanel.style.top=Math.max(4,top)/scale+'px';
        }
        contextSummary.addEventListener('pointerenter',event=>{
            if(event.pointerType!=='touch')contextHoverTimer=root.setTimeout(showContextTooltip,150);
        });
        contextSummary.addEventListener('pointerleave',()=>{if(!contextSummary.matches(':focus-visible'))hideContextTooltip();});
        contextSummary.addEventListener('pointerdown',event=>event.preventDefault());
        contextSummary.addEventListener('focus',()=>{if(contextSummary.matches(':focus-visible'))showContextTooltip();});
        contextSummary.addEventListener('blur',hideContextTooltip);
        contextSummary.addEventListener('keydown',event=>{
            if(event.key==='Escape')hideContextTooltip();
            if(event.key==='Enter' || event.key===' ')event.preventDefault();
        });
        function latestContextSnapshot() {
            return [...cards.values()].filter(card=>card.snapshot.task.conversation_id===currentId())
                .sort((a,b)=>String(a.snapshot.task.created_at || '').localeCompare(String(b.snapshot.task.created_at || ''))).at(-1)?.snapshot;
        }
        function contextUsagePercent(usage) {
            const used=usage?.last?.totalTokens,capacity=usage?.modelContextWindow;
            return Number.isSafeInteger(used) && used>=0 && Number.isSafeInteger(capacity) && capacity>0
                ? Math.min(100,Math.round(used/capacity*100)) : null;
        }
        function renderContextUsage() {
            const usage=latestContextSnapshot()?.context_usage?.token_usage;
            const used=usage?.last?.totalTokens,capacity=usage?.modelContextWindow;
            const percent=contextUsagePercent(usage);
            contextUsage.hidden=!contextUsageEnabled || percent===null;
            if(contextUsage.hidden){
                hideContextTooltip();contextPercent.textContent='';contextCount.textContent='';return;
            }
            const usedK=Math.round(used/1000),capacityK=Math.round(capacity/1000);
            contextSummary.style.setProperty?.('--context-used',percent+'%');
            contextPercent.className=percent>=50?'la-context-muted':'';
            if(root.StudioI18n?.lang?.()==='en'){
                contextHeading.textContent='Context window:';
                contextSummary.setAttribute('aria-label','Context usage: '+percent+'%');
                contextPercent.textContent=percent<50?percent+'% used ('+(100-percent)+'% left)':percent+'% full';
                contextCount.textContent=usedK+'k / '+capacityK+'k tokens used';
            } else {
                contextHeading.textContent='背景信息窗口：';
                contextSummary.setAttribute('aria-label','上下文用量：'+percent+'%');
                contextPercent.textContent=percent+'% 已用'+(percent<50?'（剩余 '+(100-percent)+'%）':'');
                contextCount.textContent='已用 '+usedK+'k 标记，共 '+capacityK+'k';
            }
        }
        root.addEventListener?.('studio-language-preference-change',renderContextUsage);
        root.addEventListener?.('agent-settings-change',event=>{
            const enabled=event.detail?.settings?.show_context_window_usage!==false;
            if(enabled!==contextUsageEnabled){contextUsageEnabled=enabled;renderContextUsage();}
        });
        async function watchMaintenance(initial) {
            const id=initial.task.id;if(maintenanceTracking.has(id))return maintenanceTracking.get(id).promise;
            const entry={snapshot:initial,promise:null};maintenanceTracking.set(id,entry);announce();
            entry.promise=(async()=>{
                let snapshot=initial;
                try {
                    while(snapshot.maintenance?.kind==='context_compaction' && snapshot.maintenance.status==='running') {
                        const card=paint(snapshot,null);await sleep(pollMs);
                        try {snapshot=await api.call(taskPath(id));entry.snapshot=snapshot;showError(card,'');}
                        catch(error) {showError(card,'连接暂时中断，正在恢复上下文整理状态；请勿重复提交。');await sleep(Math.max(2000,pollMs));}
                    }
                    paint(snapshot,null);return snapshot;
                } finally {maintenanceTracking.delete(id);announce();}
            })();return entry.promise;
        }
        function canCompactContext(snapshot){
            return available && api.status?.capabilities?.manual_compaction===true && snapshot?.can_compact && !otherDevice(snapshot)
                && !busy() && !isPreparing() && !getConversation()?.archived;
        }
        function compactCommand(){
            const snapshot=latestContextSnapshot();
            if(!canCompactContext(snapshot))return null;
            const percent=contextUsagePercent(snapshot.context_usage?.token_usage);
            const english=root.StudioI18n?.lang?.()==='en';
            return {id:'compact',label:english?'Compact':'压缩',
                description:english?"Compact this chat's context"+(percent===null?'':' ('+percent+'% full)'):'压缩此聊天的上下文'+(percent===null?'':'（已使用 '+percent+'%）'),
                icon:'minimize-2',keywords:['compact','压缩','上下文'],requiresEmptyComposer:true};
        }
        async function compactContext() {
            const snapshot=latestContextSnapshot();
            if(!canCompactContext(snapshot))return false;
            const id=snapshot.task.id,operationId=key(),entry={snapshot,promise:null,operationId};maintenanceTracking.set(id,entry);announce();
            entry.promise=(async()=>{
                let result;
                try {result=await api.call(taskPath(id)+'/compact',{method:'POST',body:{idempotency_key:operationId}});}
                catch(error) {
                    // A lost response can follow a successful dispatch. Read the receipt;
                    // do not submit a second model operation to find out what happened.
                    try {result=await api.call(taskPath(id));} catch(_) {}
                    if(result?.maintenance?.id!==operationId)throw error;
                }
                if(result?.task?.id!==id)throw new Error('上下文状态尚未确认，请刷新后查看。');
                if(cancellationFor(snapshot.task.conversation_id) && result.maintenance?.status==='running')result=await api.call(taskPath(id)+'/cancel',{method:'POST',body:{pause_queue:true,expected_maintenance_id:operationId}});
                paint(result,null);maintenanceTracking.delete(id);
                const finished=await watchMaintenance(result);return finished.maintenance?.status!=='failed';
            })().finally(()=>{if(maintenanceTracking.get(id)===entry)maintenanceTracking.delete(id);announce();});
            return entry.promise;
        }
        const bar = make('div', 'la-control-row');bar.append(plus, permission, execute, contextUsage, stop);
        const modelPicker=doc.getElementById?.('modelPicker');
        if(modelPicker?.parentElement?.classList.contains('composer-inside-foot'))modelPicker.before(contextUsage);
        root.addEventListener?.('agent-settings-change',()=>onBusyChange(busy()));
        controls.replaceChildren(bar);controls.hidden=false;controls.setAttribute('aria-busy','true');
        plus.disabled=true;permission.disabled=true;chooseMode('execute');updateAccess();
        const serviceStatus=make('div','la-service-status'),serviceMessage=make('span');serviceStatus.hidden=true;serviceStatus.setAttribute('role','status');
        const retryService=button('重试连接',async()=>{retryService.disabled=true;try{await initialize();}finally{retryService.disabled=false;}});
        serviceStatus.append(serviceMessage,retryService);controls.append(serviceStatus);
        function showAvailability(message='') {
            controls.hidden=false;controls.setAttribute('aria-busy','false');bar.hidden=!available;serviceStatus.hidden=available;
            serviceMessage.textContent=available?'':('本地助手尚未就绪。'+(message || '请检查服务后重试连接。'));
            syncProjectStrip();
            updateAccess();
            onAvailabilityChange(available);
            announce();
        }

        const referenceList = referenceStrip || make('div', 'la-reference-strip');
        if(!referenceStrip) controls.append(referenceList);
        function setReferences(references=[]) {
            localReferences = references.map(item => ({kind:item.kind === 'directory' ? 'directory' : 'file',name:item.name,path:item.path,...(item.wsl?{wsl:item.wsl}:{})}));
            referenceList.replaceChildren();
            for(const ref of localReferences) {
                const chip = make('span', 'la-reference-chip');chip.title = ref.path;
                chip.append(make('span', '', (ref.kind === 'directory' ? '文件夹 · ' : '文件 · ') + ref.name));
                const remove = button('×', () => {setReferences(localReferences.filter(item => item.path !== ref.path));onDraftChange();});
                remove.setAttribute('aria-label', '移除引用 ' + ref.name);chip.append(remove);referenceList.append(chip);
            }
        }
        function currentReference(context) {
            return context?.version === referenceVersion && context.conversationId === (getConversation()?.id || '') && !busy() && !isPreparing();
        }
        function syncRemoteReferences(){
            closeWslPicker?.();
            const kept=localReferences.filter(ref=>!ref.wsl || wslScope(ref.wsl)===wslScope(wslTarget()));
            if(kept.length!==localReferences.length)setReferences(kept);
        }
        function openWslFiles(){
            const target=wslTarget(),scope=wslScope(target),id=getConversation()?.id||'';
            if(!target || remoteFiles.hidden || !canAddFiles() || !root.ChatWslFilePicker)return;
            closeMenus();closeWslPicker?.();
            const close=root.ChatWslFilePicker.open({doc,api,target,conversationId:id,
                current:()=>wslScope(wslTarget())===scope && canAddFiles(),
                onSelect:items=>{setReferences([...new Map([...localReferences,...items].map(ref=>[ref.path,ref])).values()]);onDraftChange();},
                onClose:()=>{if(closeWslPicker===close){closeWslPicker=null;plus.focus();}}});
            closeWslPicker=close;
        }
        async function openReference() {
            if(!canAddFiles()) return;
            if(wslTarget()){
                closeMenus();
                doc.getElementById('attachmentInput').click();
                return;
            }
            const context = {version:++referenceVersion,conversationId:getConversation()?.id || ''};
            referencePending = true;addFiles.disabled = true;closeMenus();
            try {
                const result = await api.call('/select-attachments', {method:'POST',body:{path:workdir}});
                if(!currentReference(context) || !result.attachments?.length) return;
                const next = [...new Map([...localReferences,...result.attachments].map(item => [item.path,item])).values()];
                validateReferences(next,localReferences);
                setReferences(next);
                if(await onDraftChange() === false) throw new Error('引用尚未保存，请保留当前页面并重试。');
            } catch(error) {if(currentReference(context)) report(error);}
            finally {if(context.version === referenceVersion) {referencePending = false;addFiles.disabled = !canAddFiles();}}
        }
        menu.replaceChildren(make('h3','la-menu-heading','添加'),addFiles,appshot,remoteFiles,plan,make('hr'),...(listSkills ? [make('h3','la-menu-heading','插件'),pluginList,make('h3','la-menu-heading','技能'),skillList] : [skill]));

        function taskPath(id) {return '/tasks/' + encodeURIComponent(id);}
        function ensureCard(snapshot) {
            const id = snapshot.task.id;
            if(cards.has(id)) return cards.get(id);
            const node = make('section', 'la-task-card');node.dataset.taskId = id;
            node.setAttribute('aria-label', '本地任务');
            const process = make('details', 'la-process-details'), head = make('summary', 'la-task-head la-process-summary');
            const status = make('span', 'la-task-status');status.setAttribute('role', 'status');
            const timing = make('span', 'la-task-timing');head.append(timing, status);
            const processBody = make('div', 'la-process-body');process.append(head, processBody);
            process.addEventListener('toggle',()=>{if(process.open)for(const row of process.querySelectorAll('.la-step-details'))row.refresh?.();});
            const current = make('p','la-hint la-current-activity');current.hidden=true;
            const executionNotice=make('p','la-hint la-execution-notice');executionNotice.hidden=true;executionNotice.setAttribute('role','status');
            const text = make('div', 'la-recovered-text'), error = make('p', 'la-error');error.setAttribute('role', 'status');error.hidden = true;
            const recovery = make('p', 'la-hint la-recovery-note');recovery.hidden = true;
            const queued = make('p', 'la-hint la-queued-message');queued.hidden = true;
            const uncertain = make('div', 'la-uncertain-operations');
            const progress = make('p', 'la-batch-progress');progress.hidden = true;progress.setAttribute('role','status');
            const failures = make('div', 'la-batch-failures');
            const approvals = make('div', 'la-approvals'), reviews = make('div', 'la-auto-reviews');
            const activity = make('div', 'la-activity');
            const contextStatus=make('p','la-context-status');contextStatus.setAttribute('role','status');contextStatus.hidden=true;
            const planSteps=make('ol','la-plan-steps');planSteps.hidden=true;
            const planExplanation=make('p','la-hint la-plan-explanation');planExplanation.hidden=true;
            const projection=make('p','la-hint la-projection-pending');projection.hidden=true;projection.setAttribute('role','status');
            const diff=make('details','la-turn-diff'),diffTitle=make('summary','','文件变更'),diffText=make('pre');diff.append(diffTitle,diffText);diff.hidden=true;diff.open=false;
            const schedules=make('div','la-schedule-proposals');
            const appResults=make('div','la-mcp-app-results');appResults.hidden=true;
            const pinnedPlugins=make('p','la-hint la-task-plugin-versions');pinnedPlugins.hidden=true;
            const questions = make('div', 'la-questions'), actions = make('div', 'la-task-actions'), artifacts = make('div', 'la-artifacts');
            processBody.append(pinnedPlugins, current, contextStatus, planExplanation, planSteps, activity);
            node.append(process, executionNotice, queued, progress, text, projection, error, recovery, failures, uncertain, reviews, approvals, questions, actions, schedules, diff, appResults, artifacts);
            const card = {node, appResults, process, status, timing, current, executionNotice, pinnedPlugins, activity, planSteps, projection, diff, diffText, schedules, text, error, recovery, queued, progress, failures, uncertain, reviews, approvals, questions, actions, artifacts, snapshot,
                contextStatus, planExplanation, activityRows:new Map(), activityGroups:new Map(), timelineRows:new Map(), processSegments:new Map(), scheduleRows:new Map(),
                questionSignature:'', actionSignature:'', artifactSignature:'', uncertainSignature:'', renderedText:''};
            cards.set(id, card);return card;
        }
        function mount(card) {
            const chat=getConversation(),taskKey=card.snapshot.task.idempotency_key;
            const editedOut=taskKey && chat?.id===card.snapshot.task.conversation_id && chat.edited_out_message_ids?.includes('local-user-'+taskKey);
            if(editedOut || withdrawnQueue(card.snapshot)){retireMcpApps(card);card.node.remove();for(const segment of card.processSegments.values())segment.node.remove();return;}
            if(getConversation()?.id !== card.snapshot.task.conversation_id) return;
            const task = card.snapshot.task, history = getConversation()?.messages || [];
            const replies = history.filter(message=>message.local_agent_task_id === task.id && message.role === 'assistant');
            const userId = replies.find(message=>message.reply_to)?.reply_to || (task.idempotency_key ? 'local-user-' + task.idempotency_key : '');
            const userIndex = history.findIndex(message=>message.id === userId);
            // A steer belongs inside its task's display block, even when a queued
            // successor was submitted first. It cannot anchor another task's answer.
            const rows = [...messages.querySelectorAll('.bubble-row')];
            if(card.snapshot.automation?.kind==='cron'){
                const trigger=rows.find(row=>row.dataset.messageId===userId);
                if(trigger && !trigger.querySelector('.la-scheduled-trigger')){
                    const label=make('span','la-scheduled-trigger','由已安排任务发送');
                    trigger.insertBefore(label,trigger.querySelector('.bubble'));
                    const text=trigger.querySelector('.bubble-text');
                    if(text && (text.textContent.length>220 || text.textContent.split('\n').length>4)){
                        text.classList.add('la-scheduled-preview');
                        const expand=button('显示更多',()=>{
                            const open=expand.getAttribute('aria-expanded')!=='true';
                            expand.setAttribute('aria-expanded',String(open));expand.textContent=open?'收起':'显示更多';
                            text.classList.toggle('la-scheduled-preview',!open);
                        },'la-trigger-expand');
                        expand.setAttribute('aria-expanded','false');trigger.append(expand);
                    }
                }
            }
            let nextRow;
            for(let i=userIndex+1; userIndex>=0 && i<history.length && !nextRow; i++) {
                const turn=history[i];
                if(turn.role!=='user' || (turn.local_agent_task_id && turn.steer_status))continue;
                nextRow=rows.find(row=>row.parentElement===messages && row.dataset.messageId===turn.id);
                if(nextRow)break;
                // Heartbeat triggers have no visible bubble. Their task block occupies that turn's place.
                const reply=history.find(message=>message.role==='assistant' && message.reply_to===turn.id);
                const nextTask=reply?.local_agent_task_id || [...cards.values()].find(other=>
                    other.snapshot.task.conversation_id===chat.id && 'local-user-'+other.snapshot.task.idempotency_key===turn.id)?.snapshot.task.id;
                nextRow=[...messages.children].find(node=>(nextTask && (node.dataset.taskId===nextTask || node.dataset.localAgentTaskId===nextTask)) ||
                    (reply && node.dataset.messageId===reply.id));
            }
            messages.querySelector('.empty-state')?.remove();
            const processNodes=renderActivity(card,card.snapshot,rows,history);
            let anchor=nextRow || null;
            for(const node of [...processNodes,card.node].reverse()) {
                const siblings=[...messages.children],index=siblings.indexOf(node);
                // Re-inserting an unchanged answer parent clears the browser's text selection.
                if(node.parentElement!==messages || (siblings[index+1] || null)!==anchor) {
                    if(node===card.node)retireMcpApps(card);
                    messages.insertBefore(node,anchor);
                }
                anchor=node;
            }
            // Keep the real answer between its own activity and artifacts, including after refresh.
            const replyIds = new Set(replies.map(message=>message.id));
            const replyRows = rows.filter(row=>(row.classList.contains('assistant') && row.dataset.localAgentTaskId === task.id) || replyIds.has(row.dataset.messageId));
            if(!card.text.hidden && replies.some(message=>message.content===card.renderedText &&
                    (!card.snapshot.reply_id || message.id===card.snapshot.reply_id) &&
                    replyRows.some(row=>!row.hidden && row.dataset.messageId===message.id)))card.text.hidden=true;
            const freshRows = replyRows.filter(row=>!card.node.contains(row));
            if(freshRows.length) {
                for(const old of card.node.querySelectorAll('.bubble-row')) old.remove();
                for(const row of freshRows) card.node.insertBefore(row,card.error);
            }
        }
        function renderDiff(target,value) {
            target.replaceChildren();
            const patch=String(value || ''),lines=patch.split('\n'),parsed=root.ChatProjectWorkspace?.parseUnifiedDiff?.(patch);
            const structured=parsed?.some(row=>row.type==='hunk');
            lines.forEach((line,index)=>{
                const kind=structured?(parsed[index]?.type || 'context'):line.startsWith('@@')?'hunk':
                    line.startsWith('+')&&!/^\+\+\+(?:\s|$)/.test(line)?'added':line.startsWith('-')&&!/^---(?:\s|$)/.test(line)?'removed':'context';
                const node=make('span','la-diff-line la-diff-'+kind),end=index<lines.length-1?'\n':'';
                if(kind==='added' || kind==='removed'){
                    node.append(make('span','la-diff-mark',line[0]),doc.createTextNode(line.slice(1)+end));
                }else node.textContent=line+end;
                target.append(node);
            });
        }
        function toolDiagnostic(body,data,item) {
            const detail=data.detail || item.detail || {}, structured=value=>typeof value==='string'?value:JSON.stringify(value,null,2);
            const shell=detail.type==='commandExecution' || Boolean(data.command);
            const mcpError=detail.type==='mcpToolCall' && data.status==='failed';
            const blocks=detail.type==='mcpToolCall' && Array.isArray(data.mcp_content)?data.mcp_content:[];
            const clipLive=shell && data.status==='running' && typeof data.output==='string' && data.output.length>20000;
            const output=clipLive || data.output_truncated ? '[输出已截断]\n'+(clipLive?data.output.slice(-20000):data.output) : data.output;
            body.append(make('div','la-tool-detail-title',data.command?'Shell':[detail.server,detail.tool].filter(Boolean).join(' / ') || item.label || '工具输出'));
            if(detail.cwd)body.append(make('p','la-hint','工作目录：'+detail.cwd));
            if(Number.isFinite(detail.duration_ms))body.append(make('p','la-hint','用时：'+duration(detail.duration_ms)));
            if(!data.command && !data.output && data.summary)body.append(make('p','',data.summary));
            for(const block of blocks) {
                if(block.type==='image' && /^data:image\/(?:png|jpeg|gif|webp);base64,/.test(block.src)) {
                    const image=make('img','la-mcp-image');image.alt=root.StudioI18n?.lang?.()==='en'?'Image returned by tool':'工具返回的图片';image.src=block.src;body.append(image);
                } else if(block.type==='resource_link')body.append(make('p','la-hint',(root.StudioI18n?.lang?.()==='en'?'Read ':'读取 ')+block.label));
                else if(block.type==='text')body.append(make('pre','la-live-output',block.text));
            }
            if(mcpError && output)body.append(make('div','la-tool-detail-title','错误'),make('pre','la-tool-error',output));
            for(const [label,value,className] of [
                ['',data.command?'$ '+data.command:'','la-tool-command'],['',mcpError || blocks.length?'':output,'la-live-output'],
                ['调用参数',detail.arguments,''],['返回结果',detail.result,''],['错误',detail.error,'la-tool-error']
            ]) {
                if(value===undefined || value===null || value==='')continue;
                if(label && structured(value)===data.output)continue;
                if(label)body.append(make('div','la-tool-detail-title',label));
                body.append(make('pre',className,structured(value)));
            }
            for(const change of Array.isArray(detail.changes)?detail.changes:[]) {
                const kind=typeof change.kind==='object'?change.kind?.type:change.kind;
                const label=({add:'新增',create:'新增',delete:'删除',remove:'删除',update:'修改',modify:'修改',rename:'重命名'})[kind] || kind || '变更';
                const section=make('section','la-file-change');
                section.append(make('div','la-file-change-title',[label,change.path].filter(Boolean).join(' · ')));
                if(change.move_path)section.append(make('p','la-hint','移至：'+change.move_path));
                if(change.diff) {const diff=make('pre','la-file-change-diff');renderDiff(diff,change.diff);section.append(diff);}
                body.append(section);
            }
            if(data.status==='failed' && shell) {
                body.append(make('p','la-hint','退出代码 '+(Number.isInteger(data.exit_code)?data.exit_code:'未知')));
            }
        }
        function searchSourceCount(item) {
            const n=item.detail?.source_count;
            return item.detail?.type==='webSearch' && Number.isSafeInteger(n) && n>=0 ? n : null;
        }
        function searchSources(body,sources,taskId,callId) {
            const list=make('ul','la-search-sources'),seen=new Set();
            for(const source of Array.isArray(sources)?sources:[]) {
                if(typeof source?.url!=='string')continue;
                let url;try{url=new URL(source.url);}catch{continue;}
                if(!['http:','https:'].includes(url.protocol) || url.username || url.password || seen.has(url.href))continue;
                seen.add(url.href);
                const name=typeof source.title==='string' && source.title.trim() || url.host.replace(/^www\./i,'')+url.pathname;
                const entry=make('li'),link=make('a','la-search-source',name);
                link.href=url.href;link.target='_blank';link.rel='noopener noreferrer';link.title=name;
                link.addEventListener('click',async event=>{
                    event.preventDefault();
                    try{
                        const result=await api.call(taskPath(taskId)+'/tools/'+encodeURIComponent(callId)+'/open-search-source',
                            {method:'POST',refreshToken:false,body:{url:source.url}});
                        if(result?.opened!==true)throw Error('系统浏览器未能打开这个来源。');
                    }catch(error){notify(error.message || '系统浏览器未能打开这个来源。');}
                });
                entry.append(link);list.append(entry);
            }
            if(list.children.length)body.append(list);
        }
        function activityRow(taskId,item,readOnly=false) {
            const plain=searchSourceCount(item)===0;
            const details=make(plain?'div':'details',plain?'la-search-summary':'la-step-details'),row=make(plain?'div':'summary','la-activity-row'),info=make('div','la-activity-info');
            const label=make('span'),summary=make('small','la-hint');info.append(label,summary);
            const statuses={running:'进行中',completed:'已完成',failed:'失败',cancelled:'已停止',unknown:'待核对'};
            const state=make('span','la-activity-state');
            row.append(info,state);details.append(row);
            const body=make('div','la-step-diagnostic');if(!plain)details.append(body);let loading=false,loaded=false,refreshAgain=false,diagnosticSignature='';
            async function refresh() {
                if(!details.open || !details.isConnected || !details.closest('.la-tool-group')?.open || !details.closest('.la-process-details')?.open) return;
                if(loading) {refreshAgain=true;return;}
                const requestedCount=searchSourceCount(item);
                loading=true;if(!loaded) body.textContent='正在读取执行详情…';
                try {
                    const data=await api.call(taskPath(taskId)+'/tools/'+encodeURIComponent(item.id)+'/diagnostic');
                    if(!details.isConnected || requestedCount!==searchSourceCount(item))return;
                    const pending=readOnly && ['running','unknown'].includes(item.status);
                    const signature=JSON.stringify([pending,data]);
                    if(signature !== diagnosticSignature) {
                        diagnosticSignature=signature;
                        const previous=body.querySelector('pre.la-live-output'), scroll=previous?.scrollTop || 0;
                        const following=previous && previous.scrollHeight-previous.scrollTop-previous.clientHeight < 24;
                        body.replaceChildren();
                        if(requestedCount>0)searchSources(body,data.sources,taskId,item.id);
                        else toolDiagnostic(body,data,item);
                        if(pending) body.append(make('p','la-hint','操作结果尚未同步'));
                        const output=body.querySelector('.la-live-output');if(output)output.scrollTop=following?output.scrollHeight:scroll;
                    }
                    loaded=true;
                } catch(error) {loaded=false;diagnosticSignature='';body.textContent=error.message || '详情暂时无法读取，请收起后重试。';}
                finally {loading=false;if(refreshAgain) {refreshAgain=false;refresh();}}
            }
            details.refresh=()=>{
                if(!loaded || !readOnly && item.status==='running') return refresh();
            };
            details.addEventListener('toggle',details.refresh);
            details.update = (value,nextReadOnly=readOnly) => {
                const previousStatus=item.status, previousReadOnly=readOnly, previousCount=searchSourceCount(item);item=value;readOnly=nextReadOnly;
                if(previousStatus!==item.status || previousReadOnly!==readOnly || previousCount!==searchSourceCount(item))loaded=false;
                const pending=readOnly && ['running','unknown'].includes(item.status);
                const name=item.label || '调用工具';label.textContent=item.status==='completed' && name==='运行命令'?'已运行命令':name;
                summary.textContent=pending?'':item.summary || '';summary.hidden=!summary.textContent;
                state.textContent=pending ? '执行记录待同步' : statuses[item.status] || '待核对';state.dataset.status=pending?'sync_pending':item.status;state.hidden=false;
                if(details.open && (!readOnly && (item.status==='running' || previousStatus==='running') || previousStatus!==item.status || previousReadOnly!==readOnly || !loaded)) refresh();
            };
            details.update(item);
            return details;
        }
        function activityGroup(card,key) {
            let group=card.activityGroups.get(key);if(group)return group;
            group=make('details','la-tool-group');group.open=true;
            const summary=make('summary','la-tool-group-summary'),label=make('span'),state=make('span','la-tool-group-state');
            const body=make('div','la-tool-group-body');summary.append(label,state);group.append(summary,body);
            const labels=new Set(['运行命令','读取文本','读取文件','搜索内容','查找文件','修改文件','查看图片','浏览网页','搜索网页','调用外部工具','生成图片','批量生成图片','准备脚本','查看附件内容','保存成果','调用工具']);
            let entries=[],limit=20,signature='';
            function render() {
                if(!group.open){body.replaceChildren();return;}
                const nodes=entries.slice(0,limit).map(item=>card.activityRows.get(item.id));
                if(entries.length>limit)nodes.push(button(`显示更多（剩余 ${entries.length-limit} 项）`,()=>{limit+=20;render();}));
                for(const child of [...body.children])if(!nodes.includes(child))child.remove();
                nodes.forEach((node,index)=>{if(body.children[index]!==node)body.insertBefore(node,body.children[index] || null);});
                for(const node of nodes)node.refresh?.();
            }
            group.addEventListener('toggle',render);
            group.revealActivity=id=>{
                const index=entries.findIndex(item=>item.id===id);if(index<0 || !group.isConnected)return false;
                const process=group.closest('.la-process-details');if(process)process.open=true;
                group.open=true;limit=Math.max(limit,index+1);render();return true;
            };
            group.update=(items,readOnly)=>{
                entries=items;
                const counts=new Map(),statuses={};
                for(const item of items) {
                    const name=labels.has(item.label)?item.label:'调用工具';counts.set(name,(counts.get(name) || 0)+1);
                    const status=readOnly && ['running','unknown'].includes(item.status)?'sync_pending':item.status || 'unknown';
                    statuses[status]=(statuses[status] || 0)+1;
                }
                label.textContent=[...counts].map(([name,count])=>`${name} ${count} 次`).join(' · ');
                state.textContent=[['running','进行中'],['failed','失败'],['unknown','待核对'],['cancelled','已停止'],['sync_pending','待同步']]
                    .filter(([status])=>statuses[status]).map(([status,text])=>`${statuses[status]} 项${text}`).join(' · ');
                state.hidden=!state.textContent;state.dataset.attention=String(Boolean(statuses.failed || statuses.unknown));
                const next=JSON.stringify(items.map(item=>[item.id,searchSourceCount(item)===0]));
                if(next!==signature){signature=next;render();}
            };
            card.activityGroups.set(key,group);return group;
        }
        function renderActivity(card,snapshot,messageRows,history) {
            const taskId=snapshot.task.id, activity=snapshot.activity || [];
            for(const item of activity) {
                let row=card.activityRows.get(item.id);
                if(!row || row.classList.contains('la-search-summary')!==(searchSourceCount(item)===0)) {row=activityRow(taskId,item,otherDevice(snapshot));card.activityRows.set(item.id,row);}
                else row.update(item,otherDevice(snapshot));
            }
            const items=Array.isArray(snapshot.items) ? snapshot.items : [];
            if(!card.timeline) {card.activity.replaceChildren();card.timeline=make('div','la-timeline');card.activity.append(card.timeline);}
            const ordered=[...items].sort((a,b)=>(a.sequence || 0)-(b.sequence || 0));
            const byId=new Map(activity.map(item=>[item.id,item])),used=new Set(),chunks=[];
            const steerRows=new Map(history.filter(message=>message.role==='user' && message.local_agent_task_id===taskId && message.steer_status)
                .map(message=>[message.id,messageRows.find(row=>row.dataset.messageId===message.id)]).filter(([,row])=>row));
            const seenSteers=new Set();let nodes=[];
            let pending=[],boundary='';
            function flush() {
                if(!pending.length)return;
                const group=activityGroup(card,pending[0].id);group.update(pending,otherDevice(snapshot));nodes.push(group);pending=[];
            }
            for(const item of ordered) {
                if(item.type==='tool') {
                    const nextBoundary=JSON.stringify([item.turn_id || '',item.attempt_id || '']);
                    if(nextBoundary!==boundary)flush();boundary=nextBoundary;
                    const tool=byId.get(item.call_id);
                    if(tool && !used.has(tool.id)){used.add(tool.id);pending.push(tool);}
                } else {
                    flush();
                    const clientId=item.client_id || item.clientId || (String(item.item_id || '').startsWith('steer:') ? 'local-user-'+item.item_id.slice(6) : '');
                    if(item.type==='userMessage' && steerRows.has(clientId) && !seenSteers.has(clientId)) {
                        seenSteers.add(clientId);chunks.push({before:clientId,nodes});nodes=[];
                    }
                    if(item.type==='agentMessage' && item.delivery==='async' && (snapshot.questions || []).some(question=>
                        question.payload?.kind==='async' && question.payload.item_id===item.item_id && question.payload.turn_id===item.turn_id)) continue;
                    const id=item.id || [item.thread_id,item.turn_id,item.item_id].join(':');
                    let node;
                    if((item.type==='plan' || item.type==='agentMessage' && item.phase==='commentary') && item.text) {
                        node=card.timelineRows.get(id);
                        if(!node) {node=make('div',item.type==='plan'?'la-timeline-plan':'la-commentary');node.dataset.itemId=id;card.timelineRows.set(id,node);}
                        if(node.renderedText!==item.text) {markdown(node,item.text);node.renderedText=item.text;}
                    }
                    if(node && !nodes.includes(node))nodes.push(node);
                }
            }
            flush();
            pending=activity.filter(item=>{if(used.has(item.id))return false;used.add(item.id);return true;});flush();
            function reconcile(container,children) {
                for(const node of [...container.children])if(!children.includes(node))node.remove();
                children.forEach((node,index)=>{if(container.children[index]!==node)container.insertBefore(node,container.children[index] || null);});
            }
            const kept=new Set(),processNodes=[];
            for(const chunk of chunks) {
                if(chunk.nodes.length) {
                    kept.add(chunk.before);let segment=card.processSegments.get(chunk.before);
                    if(!segment) {
                        const node=make('section','la-task-segment'),process=make('details','la-process-details'),body=make('div','la-process-body');
                        node.dataset.taskId=taskId;node.dataset.beforeMessageId=chunk.before;
                        process.append(make('summary','la-process-summary','执行过程'),body);node.append(process);
                        process.addEventListener('toggle',()=>{if(process.open)for(const row of body.querySelectorAll('.la-step-details'))row.refresh?.();});
                        segment={node,process,body};card.processSegments.set(chunk.before,segment);
                    }
                    const running=active(snapshot);
                    if(segment.running!==running){segment.process.open=running;segment.running=running;}
                    reconcile(segment.body,chunk.nodes);processNodes.push(segment.node);
                }
                processNodes.push(steerRows.get(chunk.before));
            }
            for(const [id,segment] of card.processSegments)if(!kept.has(id))segment.node.remove();
            reconcile(card.timeline,nodes);
            // Legacy or not-yet-receipted follow-ups still precede their final answer.
            for(const [id,row] of steerRows)if(!seenSteers.has(id))processNodes.push(row);
            return processNodes;
        }
        function showError(card, message, prefix='') {
            card.error.textContent = message ? prefix+(root.WorkbenchErrors?.message(message) || message) : '';card.error.hidden = !message;
            
        }
        function sameErrorMessage(value, error) {
            const normalize = text => String(text || '').trim().replace(/\s+/g,' ');
            const text=normalize(value), reason=normalize(error);
            if(!text || !reason)return false;
            // Compare raw evidence or its displayed translation, never two generic translations.
            return text===reason || Boolean(root.WorkbenchErrors &&
                (text===normalize(root.WorkbenchErrors.message(error)) || reason===normalize(root.WorkbenchErrors.message(value))));
        }
        function containsErrorMessage(value,error) {
            return sameErrorMessage(value,error) || String(value || '').split(/\n\s*\n/).some(part=>sameErrorMessage(part,error));
        }
        function scheduleProposal(taskId,proposal) {
            const config=proposal.config || {},node=make('section','la-schedule-proposal');node.dataset.callId=proposal.call_id;
            node.append(make('strong','',config.name || '定时任务'),make('p','',config.prompt || ''));
            const rule=config.rule || {},ruleText=root.LocalAgentManagement?.ruleLabel(rule) || (rule.kind==='interval'?`每 ${rule.minutes} 分钟`:rule.at || rule.time || '');
            node.append(make('p','la-hint',`${ruleText} · ${config.timezone || '本地时区'}`),make('p','la-hint',`${config.mode==='followup'?'继续指定聊天':'每次创建新聊天'} · ${config.model || '当前模型'} · ${({request_approval:'请求批准',auto_review:'帮我批准',full_access:'完全访问权限'})[config.access_mode] || '帮我批准'}`));
            node.append(make('p','la-schedule-enabled',config.enabled===false?'保存后状态：暂停，不会自动运行':'保存后状态：开启，按计划自动运行'));
            if(config.plugin_ids?.length)node.append(make('p','la-hint',`使用 ${config.plugin_ids.length} 个插件`));
            const result=make('p','la-hint');result.setAttribute('role','status');
            let saved=Boolean(proposal.saved_schedule_id || proposal.status==='saved');
            const save=button(saved?'已保存':'保存定时任务',async()=>{
                if(otherDevice(cards.get(taskId)?.snapshot) || saved || save.disabled)return;save.disabled=true;result.textContent='正在保存…';
                try {await api.call(taskPath(taskId)+'/schedule-proposals/'+encodeURIComponent(proposal.call_id)+'/accept',{method:'POST',body:{}});saved=true;save.textContent='已保存';result.textContent='定时任务已保存。';view.hidden=false;}
                catch(error){result.textContent=error.message || '保存失败，请重试。';save.disabled=false;}
            });save.disabled=saved;
            const view=button('查看定时任务',()=>root.localAgentManagement?.open('schedules'));view.hidden=!saved;
            node.append(save,view,result);node.update=value=>{if(value.saved_schedule_id || value.status==='saved'){saved=true;save.disabled=true;save.textContent='已保存';view.hidden=false;}};return node;
        }
        function lazyList(title, items, renderItem, previous) {
            const details = make('details', 'la-result-details'), summary = make('summary','',title), body = make('div','la-result-list');
            let limit = Number(previous?.dataset.limit) || 20;
            details.append(summary,body);details.open = Boolean(previous?.open);
            function render() {
                body.replaceChildren();details.dataset.limit = limit;
                for(const item of items.slice(0,limit)) body.append(renderItem(item));
                if(items.length > limit) body.append(button(`显示更多（剩余 ${items.length-limit} 项）`,()=>{limit+=20;render();}));
            }
            details.addEventListener('toggle',()=>{if(details.open) {if(!body.children.length) render();} else body.replaceChildren();});
            if(details.open) render();return details;
        }
        async function openArtifactFolder(taskId,artifact) {
            await api.call(taskPath(taskId) + '/artifacts/' + encodeURIComponent(artifact.id) + '/open-folder', {method:'POST',body:{}});
        }
        async function downloadArtifact(taskId,artifact) {
            const blob = await api.call(taskPath(taskId) + '/artifacts/' + encodeURIComponent(artifact.id) + '/download', {blob:true});
            const url = URL.createObjectURL(blob), link = make('a');link.href = url;link.download = artifact.name || '结果文件';
            doc.body.append(link);link.click();link.remove();root.setTimeout(()=>URL.revokeObjectURL(url),1000);
        }
        const canAttachArtifact=taskId=>Boolean(available && currentId() && currentId()===cards.get(taskId)?.snapshot?.task?.conversation_id && !getConversation()?.archived && !isPreparing());
        const artifactViewer = root.ChatArtifactViewer?.create({document:doc,canAddToChat:canAttachArtifact,
            loadBlob:(taskId,artifact)=>api.call(taskPath(taskId) + '/artifacts/' + encodeURIComponent(artifact.id) + '/download', {blob:true}),
            onAddToChat:onAttachArtifact && (async(taskId,artifact)=>{
                const key=contextKey(),isCurrent=()=>key===contextKey() && canAttachArtifact(taskId);
                if(!isCurrent())return;
                const blob=await api.call(taskPath(taskId)+'/artifacts/'+encodeURIComponent(artifact.id)+'/download',{blob:true});
                if(isCurrent())await onAttachArtifact(blob,artifact.name,isCurrent);
            }),download:downloadArtifact,openFolder:openArtifactFolder,notify,onBeforeOpen:()=>closeFileViewers()});
        root.addEventListener?.('pagehide',event=>{ if(!event.persisted) artifactViewer?.dispose(); });
        const textViewer = root.ChatArtifactTextViewer?.create({document:doc,renderMarkdown,download:downloadArtifact,openFolder:openArtifactFolder,notify,
            loadResponse:(taskId,artifact,{signal})=>api.call(taskPath(taskId) + '/artifacts/' + encodeURIComponent(artifact.id) + '/download', {raw:true,signal})});
        root.addEventListener?.('pagehide',event=>{if(!event.persisted)textViewer?.dispose();});
        const pdfViewer = root.ChatArtifactPdfViewer?.create({document:doc,download:downloadArtifact,openFolder:openArtifactFolder,notify,
            loadResponse:(taskId,artifact,{signal})=>api.call(taskPath(taskId) + '/artifacts/' + encodeURIComponent(artifact.id) + '/download', {raw:true,signal})});
        root.addEventListener?.('pagehide',event=>{if(!event.persisted)pdfViewer?.dispose();});
        const notebookViewer = root.ChatArtifactNotebookViewer?.create({document:doc,renderMarkdown,download:downloadArtifact,openFolder:openArtifactFolder,notify,
            loadResponse:(taskId,artifact,{signal})=>api.call(taskPath(taskId) + '/artifacts/' + encodeURIComponent(artifact.id) + '/download', {raw:true,signal})});
        root.addEventListener?.('pagehide',event=>{if(!event.persisted)notebookViewer?.dispose();});
        const previewProject=()=>getExecutionProject?getExecutionProject():getConversation()?.local_project || (!currentId()?draftProject:null);
        const htmlEnabled=()=>available && api.status?.capabilities?.html_preview===true;
        const htmlScope=()=>({conversationId:currentId(),projectId:previewProject()?.id || '',contextKey:JSON.stringify([navigation,contextKey(),previewProject()?.path || ''])});
        const directHtml=root.ChatDirectHtml?.create({api,manager:()=>root.chatSelectedFolders});
        function createHtmlViewer(container=null) {
        const viewer=root.ChatArtifactHtmlViewer?.create({document:doc,container,notify,getScope:htmlScope,onDisableRich:onFileRichSource,
            prepareSession:(source,options)=>source.kind==='direct-file'?directHtml.prepare(source,options):source,discardSource:source=>directHtml?.discard(source),
            followLink:async(source,session,{href,signal,isCurrent})=>{
                if(typeof onPreviewFileSelection!=='function'||!isCurrent())return false;
                const captured=JSON.stringify(htmlScope()),result=await directHtml.follow(source,href,{signal}),selection=result.selection,manager=root.chatSelectedFolders,temporary=selection.kind!=='project';
                if(temporary)manager.retain(selection,'html-follow');
                try{if(!isCurrent()||captured!==JSON.stringify(htmlScope()))return false;
                    // Once an authorized link is handed to normal file navigation, closing its old preview must not cancel the destination tab.
                    if(container)return (await onPreviewFileSelection({selection,richPreview:true,isCurrent:()=>captured===JSON.stringify(htmlScope())}))?.opened===true;
                    const opened=await onPreviewFileSelection({selection,signal,isCurrent:()=>isCurrent()&&captured===JSON.stringify(htmlScope())});if(opened?.opened!==true||!isCurrent())return false;
                    if(!fileRichEnabled())return true;
                    if(selection.kind==='direct-file')await viewer.openDirectFile({...selection,...manager.authorization(selection)});
                    else if(selection.kind==='project')await viewer.openProject({id:selection.project_id},selection.path,selection);
                    return true;
                }finally{if(temporary)manager.release(selection,'html-follow');}
            },
            createSession:(source,{signal,requestId,scope})=>api.call('/html-previews',{method:'POST',signal,body:{request_id:requestId,conversation_id:scope.conversationId,source}}),
            reloadSession:(session,{signal,requestId,source})=>api.call('/html-previews/'+encodeURIComponent(session.id)+'/reload',{method:'POST',signal,body:{expected_generation:session.generation,request_id:requestId,...(source?.kind==='direct-file'?{render_id:source.render_id}:{})}}),
            readSession:(session,{signal})=>api.call('/html-previews/'+encodeURIComponent(session.id)+'?generation='+encodeURIComponent(session.generation),{signal}),
            revokeSession:async session=>{try{return await api.call('/html-previews/'+encodeURIComponent(session.id),{method:'DELETE',body:{generation:session.generation},keepalive:true,refreshToken:false});}finally{await directHtml?.discard(session.source);}},
            resolveAddress:(session,{signal,requestId,currentUrl,address})=>{
                const source=session?.source;
                if(!htmlEnabled() || session?.capabilities?.address_bar!==true || (session?.conversation_id || '')!==currentId() || !source || source.kind==='project' && source.project_id!==previewProject()?.id)throw new Error('预览来源已变化，请重新打开。');
                return api.call('/html-previews/'+encodeURIComponent(session.id)+'/resolve-address',{method:'POST',signal,refreshToken:false,body:{generation:session.generation,request_id:requestId,current_url:currentUrl,address}});
            },
            openExternal:(source,session,{signal,requestId,targetId})=>{
                if(!htmlEnabled() || (session?.conversation_id || '')!==currentId() || source.kind==='project' && source.project_id!==previewProject()?.id)throw new Error('预览来源已变化，请重新打开。');
                return api.call('/html-previews/'+encodeURIComponent(session.id)+'/open-external',{method:'POST',signal,refreshToken:false,body:{generation:session.generation,request_id:requestId,...(targetId?{target_id:targetId}:{})}});
            },
            download:async source=>{
                const origin=JSON.stringify(htmlScope()),isCurrent=()=>origin===JSON.stringify(htmlScope());
                if(source.kind==='artifact') {
                    const snapshot=normalize(await api.call(taskPath(source.task_id))),artifact=snapshot.artifacts?.find(item=>item.id===source.artifact_id);
                    if(!isCurrent())return;
                    if(snapshot.task.id!==source.task_id || snapshot.task.conversation_id!==currentId() || !artifact || artifact.can_download===false)throw new Error('此成果当前不可用，请重新打开预览。');
                    const blob=await api.call(taskPath(source.task_id)+'/artifacts/'+encodeURIComponent(source.artifact_id)+'/download',{blob:true});
                    if(!isCurrent())return;
                    const url=URL.createObjectURL(blob),link=make('a');link.href=url;link.download=artifact.name || '结果文件';
                    doc.body.append(link);link.click();link.remove();root.setTimeout(()=>URL.revokeObjectURL(url),60000);return;
                }
                if(source.kind==='direct-file'){
                    const manager=root.chatSelectedFolders,scope=manager.fromSource(source),response=await manager.directFileRequest(scope,'/download',{raw:true});
                    if(response.headers?.get('X-File-Scope-Id')!==scope.scope_id||response.headers?.get('X-File-Scope-Epoch')!==scope.scope_epoch)throw new Error('预览文件下载范围已变化。');
                    const blob=await response.blob();if(!isCurrent())return;const url=URL.createObjectURL(blob),link=make('a');link.href=url;link.download=scope.name;doc.body.append(link);link.click();link.remove();root.setTimeout(()=>URL.revokeObjectURL(url),60000);return;
                }
                if(source.kind==='selected-folder'){
                    const manager=root.chatSelectedFolders,scope=manager.fromSource(source),response=await manager.request(scope,'/download?path='+encodeURIComponent(source.path),{raw:true});
                    if(response.headers?.get('X-File-Scope-Id')!==scope.scope_id || response.headers?.get('X-File-Scope-Epoch')!==scope.scope_epoch || response.headers?.get('X-Workspace-Root-Id')!==scope.root_id || decodeURIComponent(response.headers?.get('X-Workspace-Root') || '')!==scope.root)throw new Error('预览下载范围已变化。');
                    const blob=await response.blob();if(!isCurrent())return;const url=URL.createObjectURL(blob),link=make('a');link.href=url;link.download=source.path.split('/').pop();doc.body.append(link);link.click();link.remove();root.setTimeout(()=>URL.revokeObjectURL(url),60000);return;
                }
                if(source.project_id!==previewProject()?.id)throw new Error('项目已变化，请重新打开预览。');
                const selection=source.root_id?{root_id:source.root_id,expected_roots_revision:source.expected_roots_revision,expected_root:source.expected_root}:null;
                const response=await api.call('/projects/'+encodeURIComponent(source.project_id)+'/workspace/download?path='+encodeURIComponent(source.path)+(selection?'&'+new URLSearchParams(selection).toString():''),selection?{raw:true}:{blob:true});
                if(selection && (response.headers?.get('X-Workspace-Root-Id')!==selection.root_id || response.headers?.get('X-Workspace-Roots-Revision')!==selection.expected_roots_revision || decodeURIComponent(response.headers?.get('X-Workspace-Root') || '')!==selection.expected_root))throw new Error('预览下载目录范围已变化，请重新打开。');
                const blob=selection?await response.blob():response;
                if(!isCurrent())return;
                const url=URL.createObjectURL(blob),link=make('a');link.href=url;link.download=source.path.split('/').pop();
                doc.body.append(link);link.click();link.remove();root.setTimeout(()=>URL.revokeObjectURL(url),60000);
            }});
        return viewer;
        }
        const htmlViewer=createHtmlViewer(),fileHtmlViewers=new Map();
        let activeVideo=null;
        const videoViewer={
            close(){activeVideo?.close();activeVideo=null;},
            async open(taskId,artifact){
                this.close();
                const dialog=make('dialog','la-dialog la-video-preview'),head=make('div','la-dialog-head');
                const player=make('video');player.controls=true;player.playsInline=true;
                dialog.setAttribute('aria-label',artifact.name);
                head.append(make('strong','',artifact.name),button('关闭',()=>dialog.close()));
                dialog.append(head,player);doc.body.append(dialog);activeVideo=dialog;
                let url;
                dialog.addEventListener('close',()=>{
                    if(activeVideo===dialog)activeVideo=null;
                    player.pause();player.removeAttribute('src');player.load();
                    if(url)URL.revokeObjectURL(url);
                    dialog.remove();
                },{once:true});
                dialog.showModal();
                try {
                    const blob=await api.call(taskPath(taskId)+'/artifacts/'+encodeURIComponent(artifact.id)+'/download',{blob:true});
                    if(activeVideo!==dialog || !dialog.open)return false;
                    url=URL.createObjectURL(blob.slice(0,blob.size,'video/mp4'));player.src=url;
                    return true;
                } catch(error){if(activeVideo===dialog){dialog.close();report(error);}return false;}
            }
        };
        root.addEventListener?.('pagehide',()=>videoViewer.close());
        function closeFileHtml(container) {const viewer=fileHtmlViewers.get(container);if(viewer){fileHtmlViewers.delete(container);viewer.dispose();}}
        function setFileHtmlActive(container,active) {return fileHtmlViewers.get(container)?.setActive(active)===true;}
        function closeFileViewers(except) {
            if(except!==videoViewer)videoViewer.close();
            for(const viewer of fileHtmlViewers.values())if(except!==viewer)viewer.setActive(false);
            if(except!==htmlViewer)htmlViewer?.close({restoreFocus:false,reason:'other-preview'});
            if(except!==notebookViewer)notebookViewer?.close();if(except!==pdfViewer)pdfViewer?.close();if(except!==textViewer)textViewer?.close();
        }
        function syncHtmlPreview() {
            const viewers=[htmlViewer,...fileHtmlViewers.values()];if(!htmlEnabled())return Promise.all(viewers.map(viewer=>viewer?.close({restoreFocus:false,reason:'disabled'})));
            return Promise.all(viewers.map(viewer=>viewer?.syncScope()));
        }
        function fileViewer(artifact) {
            if(root.workbenchTabs?.artifactOffice && /\.(docx|xlsx|pptx)$/i.test(artifact.name || artifact.path))return {open:(taskId,item)=>root.workbenchTabs.artifactOffice(taskId,item,()=>openArtifactFolder(taskId,item))};
            if(root.workbenchTabs?.artifactDocument){
                const viewer=[root.ChatArtifactPdfViewer,root.ChatArtifactTextViewer].find(type=>type?.format(artifact));
                if(viewer)return {open:(taskId,item)=>root.workbenchTabs.artifactDocument(taskId,item,viewer,{
                    document:doc,renderMarkdown,download:downloadArtifact,openFolder:openArtifactFolder,notify,
                    loadResponse:(id,file,{signal})=>api.call(taskPath(id)+'/artifacts/'+encodeURIComponent(file.id)+'/download',{raw:true,signal})
                })};
            }
            if(/\.mp4$/i.test(artifact.name || ''))return videoViewer;
            return htmlEnabled() && htmlViewer && root.ChatArtifactHtmlViewer.format(artifact) ? htmlViewer : notebookViewer && root.ChatArtifactNotebookViewer.format(artifact) ? notebookViewer : pdfViewer && root.ChatArtifactPdfViewer.format(artifact) ? pdfViewer : textViewer && root.ChatArtifactTextViewer.format(artifact) ? textViewer : null;
        }
        function previewFile(taskId,artifact) {
            const viewer=fileViewer(artifact);if(!viewer)return false;
            artifactViewer?.hide();closeFileViewers(viewer);
            return viewer.open(taskId,artifact);
        }
        function openProjectHtml(project,path,options={}) {
            const selected=previewProject();
            if(options.container && !fileHtmlViewers.has(options.container))fileHtmlViewers.set(options.container,createHtmlViewer(options.container));
            const viewer=options.container?fileHtmlViewers.get(options.container):htmlViewer;
            if(options.kind==='direct-file'){if(!htmlEnabled() || !viewer || !directHtml || api.status?.capabilities?.direct_path_files!==true || options.isCurrent?.()===false)return Promise.resolve(false);artifactViewer?.hide();closeFileViewers(viewer);return viewer.openDirectFile(options);}
            if(options.kind==='selected-folder'){if(!htmlEnabled() || !viewer || api.status?.capabilities?.selected_folder_files!==true || options.isCurrent?.()===false)return Promise.resolve(false);artifactViewer?.hide();closeFileViewers(viewer);return viewer.openSelectedFolder(path,options);}
            if(!htmlEnabled() || !viewer || !selected || project?.id!==selected.id || project?.path!==selected.path || options.isCurrent?.()===false)return Promise.resolve(false);
            artifactViewer?.hide();closeFileViewers(viewer);return viewer.openProject(project,path,options);
        }
        function getArtifacts(taskId) {
            const snapshot=cards.get(taskId)?.snapshot;
            return snapshot?.task?.conversation_id===currentId() ? (snapshot.artifacts || []).map(item=>({...item})) : [];
        }
        async function getLastTurnDiff({project,conversationId=currentId()}={}) {
            const pathKey=value=>{
                if(typeof value!=='string' || !value || /[\0\r\n]/.test(value))return null;
                const path=value.replace(/\\/g,'/').replace(/\/+$/,'') || '/';
                return /^[A-Za-z]:\//.test(path) || /^[A-Za-z]:$/.test(path) || path.startsWith('//') ? path.toLowerCase() : path;
            };
            const projectId=project?.id, sourceProjectId=getConversation()?.local_project?.id, directory=pathKey(project?.path), version=navigation;
            const inScope=()=>conversationId===currentId() && version===navigation &&
                getConversation()?.local_project?.id===sourceProjectId && previewProject()?.id===projectId && pathKey(previewProject()?.path)===directory;
            if(!available || !conversationId || !projectId || !directory || !inScope())return null;
            if(api.status?.capabilities?.last_turn_file_changes===true) {
                const result=await api.call('/conversations/'+encodeURIComponent(conversationId)+'/last-turn-diff?project_id='+encodeURIComponent(sourceProjectId));
                if(!inScope())return null;
                const diff=result.last_turn_diff;if(diff===null)return null;
                if(!diff || typeof diff.task_id!=='string' || !diff.task_id || typeof diff.turn_id!=='string' || !diff.turn_id ||
                    pathKey(diff.workdir)!==directory || !Number.isSafeInteger(diff.sequence) || diff.sequence<1 ||
                    !['native','native-file-change'].includes(diff.source) ||
                    diff.diff!==null && (typeof diff.diff!=='string' || diff.diff.length>1048576))
                    throw new Error('回合差异的来源无法核实，请刷新后重试。');
                // Null content is an unavailable latest source; empty content is a
                // verified net-empty turn. Neither permits falling back to old data.
                return {task_id:diff.task_id,turn_id:diff.turn_id,workdir:diff.workdir,sequence:diff.sequence,
                    updated_sequence:Number.isSafeInteger(diff.updated_sequence)?diff.updated_sequence:null,
                    created_at:typeof diff.created_at==='string'?diff.created_at:null,source:diff.source,diff:diff.diff,
                    complete:typeof diff.complete==='boolean'?diff.complete:null,
                    truncated:typeof diff.truncated==='boolean'?diff.truncated:null,
                    issues:Array.isArray(diff.issues)?diff.issues.filter(item=>typeof item?.code==='string' && typeof item.message==='string').map(item=>({code:item.code,message:item.message})):[],
                    segments:Array.isArray(diff.segments)?diff.segments.map(item=>({item_ids:Array.isArray(item.item_ids)?item.item_ids.filter(id=>typeof id==='string'):[],
                        path:typeof item.path==='string'?item.path:null,source_cwd:typeof item.source_cwd==='string'?item.source_cwd:null,
                        diff:typeof item.diff==='string'?item.diff:null,complete:typeof item.complete==='boolean'?item.complete:null})):[],
                    can_expand_context:false};
            }
            // Read one authoritative conversation snapshot on demand. Card order follows the
            // queue, and task creation order does not reflect a later resumed native turn.
            const result=await api.call('/tasks?conversation_id=' + encodeURIComponent(conversationId));
            if(!inScope())return null;
            let selected=null;
            for(const value of result.tasks || []) {
                const snapshot=normalize(value),task=snapshot.task,diff=snapshot.last_turn_diff;
                if(otherDevice(snapshot) || withdrawnQueue(snapshot) || task.conversation_id!==conversationId ||
                    !task.id || pathKey(task.workdir)!==directory || !diff || pathKey(diff.workdir)!==directory ||
                    typeof diff.diff!=='string' || !diff.diff.trim() || typeof diff.turn_id!=='string' || !diff.turn_id ||
                    !Number.isSafeInteger(diff.sequence) || diff.sequence<1)continue;
                if(selected && diff.sequence<=selected.sequence)continue;
                selected={task_id:task.id,turn_id:diff.turn_id,workdir:diff.workdir,sequence:diff.sequence,diff:diff.diff,
                    truncated:typeof diff.truncated==='boolean'?diff.truncated:null,can_expand_context:false,source:'native'};
            }
            return selected;
        }
        async function openArtifact(taskId,artifactId) {
            const conversationId=currentId(),scope=JSON.stringify(htmlScope());if(!conversationId || !taskId || !artifactId)return false;
            const snapshot=normalize(await api.call(taskPath(taskId)));
            if(scope!==JSON.stringify(htmlScope()) || snapshot.task.id!==taskId || snapshot.task.conversation_id!==conversationId)return false;
            const artifact=(snapshot.artifacts || []).find(item=>item.id===artifactId);
            if(!artifact || artifact.can_download===false)return false;
            if(artifactViewer && root.ChatArtifactViewer.isImage(artifact)){closeFileViewers();await artifactViewer.open(taskId,[artifact],0);}
            else if(fileViewer(artifact))await previewFile(taskId,artifact);
            else await downloadArtifact(taskId,artifact);
            return true;
        }
        function openFolderButton(taskId, artifact, title='打开文件夹') {
            const open = button(title, async()=>{
                open.disabled = true;
                try {await openArtifactFolder(taskId,artifact);}
                catch(error) {report(error);} finally {open.disabled = false;}
            });open.disabled=artifact.can_open_folder === false;
            if(open.disabled) open.title=artifact.availability_message || '本机没有可打开的文件夹';return open;
        }
        function artifactFile(taskId, artifact) {
            const file = make('div', 'la-file'), details = make('div', 'la-file-info');
            const preview = artifact.can_download !== false && fileViewer(artifact);
            const name = preview ? button(artifact.name || '结果文件',()=>previewFile(taskId,artifact),'la-file-name') : make('strong','',artifact.name || '结果文件');
            if(preview)name.setAttribute('aria-label','预览文件：' + (artifact.name || '结果文件'));
            details.append(name, make('small', '', artifact.path || '已保存到本地'));
            if(artifact.availability_message) details.append(make('small','la-file-availability',artifact.availability_message));
            const download = button('下载', async()=>{
                download.disabled = true;
                try {
                    await downloadArtifact(taskId,artifact);
                } catch(error) {report(error);} finally {download.disabled = false;}
            });
            download.disabled=artifact.can_download === false;
            if(download.disabled) download.title=artifact.availability_message || '此文件尚未同步到本机';
            file.append(details);if(preview)file.append(button('预览',()=>previewFile(taskId,artifact)));
            file.append(download,openFolderButton(taskId,artifact));return file;
        }
        function retireMcpApps(card) {
            const widgets=[...card.mcpApps?.values() || []];
            card.mcpApps?.clear();
            card.appResults.hidden=true;
            if(!widgets.length)return;
            const retiring=Promise.all([card.mcpAppsRetiring,...widgets.map(widget=>widget.dispose())]);
            card.mcpAppsRetiring=retiring;
            retiring.then(()=>{
                if(card.mcpAppsRetiring!==retiring)return;
                card.mcpAppsRetiring=null;renderMcpApps(card);
            });
        }
        function beforeMessagesReset() {
            for(const card of cards.values())retireMcpApps(card);
        }
        function renderMcpApps(card) {
            if(card.mcpAppsRetiring)return;
            const owner=headers()['X-User-ID'] || headers()['x-user-id'] || '';
            const rows=currentId()===card.snapshot.task.conversation_id && !withdrawnQueue(card.snapshot) && !otherDevice(card.snapshot) && root.WorkbenchMcpAppHost ? card.snapshot.mcp_apps || [] : [];
            if(!rows.length && card.mcpApps?.size){retireMcpApps(card);return;}
            const wanted=new Set();card.mcpApps ||= new Map();
            for(const descriptor of rows) {
                if(descriptor.task_id!==card.snapshot.task.id || !descriptor.call_id)continue;
                const identity=JSON.stringify([owner,descriptor]);wanted.add(identity);
                let widget=card.mcpApps.get(identity);
                if(!widget) {
                    const conversationId=card.snapshot.task.conversation_id;
                    widget=root.WorkbenchMcpAppHost.create({descriptor,api,document:doc,
                        isCurrent:()=>available && currentId()===conversationId && owner===(headers()['X-User-ID'] || headers()['x-user-id'] || '') && !otherDevice(card.snapshot),
                        isSameOwner:()=>owner===(headers()['X-User-ID'] || headers()['x-user-id'] || ''),
                        onFollowup:typeof onAppFollowup==='function'?text=>onAppFollowup({text,conversationId,taskId:descriptor.task_id}):null,
                        onSettings:typeof onAppSettings==='function'?server=>onAppSettings(server):null});
                    card.mcpApps.set(identity,widget);card.appResults.append(widget.element);
                }
            }
            for(const [identity,widget] of card.mcpApps)if(!wanted.has(identity)){widget.dispose();card.mcpApps.delete(identity);}
            card.appResults.hidden=!card.mcpApps.size;
            for(const widget of card.mcpApps.values())widget.sync();
        }
        function paint(snapshot, context) {
            const previousTop=messages.scrollTop, previousHeight=messages.scrollHeight, shouldFollow=atBottom();
            const card = ensureCard(snapshot), task = snapshot.task;
            const removalVersion=task.queue_removal_version || 0,previousRemoval=card.queueRemovalVersion || 0;
            if(removalVersion<previousRemoval)return card;
            card.queueRemovalVersion=removalVersion;
            const image=imageGeneration(snapshot);
            if(task.safe_settings)onChatSettings(task.conversation_id,{chat_settings:task.safe_settings});
            if(card.transferredMessageId && card.transferredMessageId!==task.queue_transferred_message_id)return card;
            if(task.queue_transferred_message_id && !card.transferredMessageId){
                card.transferredMessageId=task.queue_transferred_message_id;
                onQueuedMessageRemoved?.({conversation_id:task.conversation_id,user_message_id:card.transferredMessageId});
            }
            taskQueue?.observe(snapshot.queue);
            if(withdrawnQueue(snapshot)){
                card.snapshot=snapshot;mount(card);
                if(task.queue_removed_message_id && (!removalVersion || removalVersion!==previousRemoval))
                    onQueuedMessageRemoved?.({conversation_id:task.conversation_id,user_message_id:task.queue_removed_message_id});
                return card;
            }
            if(removalVersion>previousRemoval && removalVersion%2===0 && task.idempotency_key)
                onQueuedMessageRestored?.({conversation_id:task.conversation_id,user_message_id:'local-user-'+task.idempotency_key});
            const readOnly=otherDevice(snapshot), displayStatus=readOnly?foreignStatus(task):task.status;
            card.executionNotice.hidden=!readOnly || displayStatus!=='sync_pending';
            card.executionNotice.textContent=card.executionNotice.hidden ? '' : '任务状态尚未同步，当前仅显示已同步记录。';
            if(context?.assistantBubble?.row) context.assistantBubble.row.dataset.localAgentTaskId = task.id;
            card.snapshot = snapshot;card.status.textContent = snapshot.busy && !ACTIVE.has(task.status) ? '正在结束任务…' : LABELS[task.status] || '正在同步状态';
            if(snapshot.maintenance?.kind==='context_compaction' && snapshot.maintenance.status==='running')card.status.textContent='正在整理上下文…';
            renderContextUsage();root.chatInfoController?.refresh();
            const currentActivity=(snapshot.activity || []).filter(item=>item.status==='running').at(-1);
            card.current.hidden=!currentActivity || !active(snapshot);
            card.current.textContent=card.current.hidden ? '' : [currentActivity.label,currentActivity.summary].filter(Boolean).join(' · ');
            const compaction=snapshot.context_usage?.compaction?.status || (snapshot.context_usage?.compacted?'completed':'');
            const maintenance=snapshot.maintenance?.kind==='context_compaction'?snapshot.maintenance:null;
            card.contextStatus.textContent=(maintenance?.status==='failed'?(maintenance.message || '上下文整理未完成，请重试。'):maintenance?.status==='completed'?'上下文已整理。':'') ||
                ({running:readOnly?'上下文整理记录待同步':'正在整理上下文…',completed:'上下文已自动压缩',interrupted:'上下文整理已中断',unknown:'上下文整理状态待确认'})[compaction] || '';
            card.contextStatus.hidden=!card.contextStatus.textContent;
            if(task.queue_state === 'waiting' && task.status === 'queued') card.status.textContent = '已排队 · 等待前面的任务';
            else if(task.queue_state === 'paused' && task.status === 'interrupted') card.status.textContent = '队列已暂停';
            card.queued.hidden = readOnly || !(task.queue_state === 'waiting' && task.status === 'queued' || task.queue_state === 'paused' && task.status === 'interrupted');
            card.queued.textContent = card.queued.hidden ? '' : task.queue_state === 'paused'
                ? '尚未执行这条消息，继续前面的任务后按顺序执行。' : '这条消息会在前面的任务完成后执行。';
            const missingArtifacts = (snapshot.artifacts || []).some(item=>item.can_download===false);
            if(!snapshot.busy && task.status === 'completed' && snapshot.uncertain_tools?.length) card.status.textContent='执行已结束 · 部分结果待核对';
            const steps=Array.isArray(snapshot.plan_steps)?snapshot.plan_steps:[],planSignature=JSON.stringify(steps);
            const explanation=typeof snapshot.plan_explanation==='string'?snapshot.plan_explanation:'';
            card.planExplanation.textContent=explanation;
            card.planExplanation.hidden=!explanation.trim();
            card.planSteps.hidden=!steps.length;
            if(planSignature!==card.planStepsSignature) {
                card.planStepsSignature=planSignature;
                card.planSteps.replaceChildren();
                for(const step of steps) {
                    const row=make('li','',step.step);
                    const status=step.status==='inProgress'?'in_progress':step.status;
                    row.dataset.status=status;
                    row.setAttribute('aria-label',({completed:'已完成',in_progress:'进行中',pending:'待处理'})[status]+'：'+step.step);
                    card.planSteps.append(row);
                }
            }
            card.projection.hidden=!snapshot.projection_pending;card.projection.textContent=snapshot.projection_pending?'任务记录已保存，聊天历史仍在同步，请稍后刷新查看。':'';
            card.diff.hidden=!snapshot.turn_diff;
            if(card.diffText.renderedDiff!==(snapshot.turn_diff || '')) {renderDiff(card.diffText,snapshot.turn_diff);card.diffText.renderedDiff=snapshot.turn_diff || '';}
            card.schedules.hidden=readOnly || Boolean(snapshot.automation);
            for(const proposal of card.schedules.hidden ? [] : snapshot.schedule_proposals || []) {
                if(!proposal.call_id || !proposal.config)continue;
                let row=card.scheduleRows.get(proposal.call_id);
                if(!row){row=scheduleProposal(task.id,proposal);card.scheduleRows.set(proposal.call_id,row);card.schedules.append(row);}else row.update(proposal);
            }
            const hasTiming=Number.isFinite(snapshot.timing?.elapsed_ms) && snapshot.timing.elapsed_ms>=0 && !(readOnly && displayStatus==='sync_pending');
            card.timing.hidden=false;
            const recordedMessages=snapshot.conversation?.messages || (getConversation()?.id===task.conversation_id?getConversation()?.messages:[]) || [];
            const recordedPlugins=recordedMessages.filter(message=>message.role==='user' && (message.id==='local-user-'+task.idempotency_key || message.local_agent_task_id===task.id)).flatMap(message=>message.local_plugins || []);
            const versions=[...new Set(recordedPlugins.filter(plugin=>plugin.id && plugin.version).map(plugin=>`${pluginCatalog.find(item=>item.id===plugin.id)?.name || plugin.id} ${plugin.version}`))];
            card.pinnedPlugins.hidden=!versions.length;card.pinnedPlugins.textContent=versions.length?'本任务固定插件版本：'+versions.join(' · '):'';
            const compactDuration=!readOnly && task.status==='completed' && !active(snapshot);
            card.timing.textContent=hasTiming ? `${readOnly?'记录用时':active(snapshot)?'已运行':'用时'} ${duration(snapshot.timing.elapsed_ms,compactDuration)}` : '执行过程';
            card.timing.title=hasTiming ? [['active_ms','执行'],['waiting_ms','等待'],['queued_ms','排队']]
                .filter(([field])=>Number.isFinite(snapshot.timing[field]) && snapshot.timing[field]>=0)
                .map(([field,label])=>`${label} ${duration(snapshot.timing[field])}`).join(' · ') : '';
            const batches = snapshot.image_batches || [];
            const currentBatch = batches.at(-1);
            const totals = Object.fromEntries(['total','completed','failed','unknown','running','pending','cancelled'].map(field=>[field,Math.max(0,Number(currentBatch?.[field]) || 0)]));
            card.progress.hidden = !totals.total;
            const progress = [`${batches.length > 1 ? '当前批次' : '图片进度'}：已保存 ${totals.completed}/${totals.total} 张`];
            for(const [field,label] of [['running',readOnly?'生成记录待同步':'生成中'],['pending',readOnly?'待处理记录待同步':'待处理'],['failed','失败'],['unknown','待核对'],['cancelled','已停止']]) if(totals[field]) progress.push(`${label} ${totals[field]}`);
            card.progress.textContent = totals.total ? progress.join(' · ') : '';
            if(!active(snapshot) && (totals.failed || totals.unknown || totals.cancelled)) {
                card.status.textContent = ['已结束',totals.failed ? `${totals.failed} 张失败` : '',totals.unknown ? `${totals.unknown} 张待核对` : '',totals.cancelled ? `${totals.cancelled} 张已停止` : ''].filter(Boolean).join(' · ');
            } else if(!active(snapshot) && task.status === 'completed' && totals.total > 0 && totals.completed === totals.total) {
                if(!missingArtifacts && !['completed_with_recovery','completed_with_issues'].includes(snapshot.outcome)) card.status.textContent = LABELS.completed;
            }
            if(!active(snapshot) && missingArtifacts) card.status.textContent = (card.status.textContent===LABELS.completed?'执行已结束':card.status.textContent)+' · 部分成果未同步';
            const batchFailures = (currentBatch?.failures || []).filter(item=>item.status === 'failed').map(item=>({...item,batchId:currentBatch.id}));
            const failureSignature = JSON.stringify(batchFailures);
            if(failureSignature !== card.failureSignature) {
                card.failureSignature = failureSignature;
                const previous = card.failures.querySelector('details');card.failures.replaceChildren();
                if(batchFailures.length) card.failures.append(lazyList(`失败明细（${batchFailures.length} 项）`,batchFailures,item=>{
                    const row = make('div','la-batch-failure');row.append(make('strong','',item.name || `图片 ${Number(item.index)+1}`));
                    row.append(make('p','la-hint',root.WorkbenchErrors?.message(item, '生成未完成，请核对任务记录。') || item.error || '生成未完成，请核对任务记录。'));
                    if(item.remote_task_id) row.append(make('small','la-hint','远端任务编号：' + item.remote_task_id));
                    return row;
                },previous));
            }
            card.recovery.hidden = readOnly || !(snapshot.uncertain_tools?.length);
            card.recovery.textContent = card.recovery.hidden ? '' : '部分操作的结果尚未确认，文件可能已经保存，云端生成也可能仍在进行。请核对实际结果后再标记；暂时不确定可以保持现状。';
            const uncertainSignature = JSON.stringify([readOnly,Boolean(snapshot.busy), snapshot.uncertain_tools || []]);
            if(uncertainSignature !== card.uncertainSignature) {
                card.uncertainSignature = uncertainSignature;
                const previous = card.uncertain.querySelector('details');card.uncertain.replaceChildren();
                if(!readOnly && snapshot.uncertain_tools?.length) card.uncertain.append(lazyList(`待核对明细（${snapshot.uncertain_tools.length} 项）`,snapshot.uncertain_tools,
                    operation=>reconcileRow(task.id,operation,card,Boolean(snapshot.busy)),previous));
            }
            card.node.dataset.status = displayStatus;
            card.node.dataset.recordedStatus = task.status;
            const history = getConversation()?.messages || [];
            const replies = history.filter(message => message.role==='assistant' && message.local_agent_task_id===task.id && (!snapshot.reply_id || message.id===snapshot.reply_id));
            const batchReply = [...history].reverse().find(message => message.role === 'assistant' && message.local_agent_task_id === task.id && message.local_image_batches?.length);
            const rawText = batches.length && task.mode !== 'plan'
                ? (readOnly ? batchReply?.content || snapshot.text || '批量任务记录，处理结果见下方任务卡。'
                    : active(snapshot) ? '正在批量处理图片，进度见下方任务卡。' : batchReply?.content || '批量任务已结束，处理结果见下方任务卡。')
                : String(task.status === 'plan_ready' ? snapshot.plan || snapshot.text || '' : snapshot.text || snapshot.plan || '');
            const text=image && task.status==='failed' && (!rawText || containsErrorMessage(rawText,snapshot.last_error)) ? image.label : rawText;
            if(context) {onText(text, context);card.text.hidden = true;}
            else {
                // Restored in-progress output is not necessarily in chat history yet.
                const historyHasText = replies.some(message => message.content===text ||
                    task.status==='failed' && message.status==='failed' && sameErrorMessage(message.error || message.content,text));
                card.text.hidden = !text || historyHasText;
                if(text !== card.renderedText) {markdown(card.text, text);card.renderedText = text;}
            }
            const replyRows=[...messages.querySelectorAll('.bubble-row')];
            // Only the reply owned by this task may inherit its image result. Historical
            // failures from other turns must keep their own result and retry controls.
            if(image && snapshot.reply_id)for(const row of replyRows) {
                if(row.dataset.localAgentTaskId!==task.id || row.dataset.messageId!==snapshot.reply_id)continue;
                const reply=replies.find(message=>message.id===snapshot.reply_id);
                if(reply?.status==='failed') {
                    const body=row.querySelector('.bubble-text');if(body)body.textContent=image.label;
                }
                const notice=row.querySelector('.la-image-model-error');if(notice)notice.hidden=image.state==='running';
            }
            const historyShowsError = replies.some(message => containsErrorMessage(message.local_agent_error?.message || message.error || message.content,snapshot.last_error) &&
                replyRows.some(row=>row.dataset.localAgentTaskId===task.id && (!message.id || row.dataset.messageId===message.id) && row.isConnected && !row.hidden &&
                    (containsErrorMessage(row.querySelector('.bubble-text')?.textContent,snapshot.last_error) ||
                        containsErrorMessage(row.querySelector('.bubble-text')?.dataset.error,snapshot.last_error) ||
                        containsErrorMessage(row.querySelector('.la-image-model-error')?.dataset.error,snapshot.last_error))));
            const outputShowsError = containsErrorMessage(text,snapshot.last_error) &&
                (context ? context.assistantBubble?.row?.isConnected : !card.text.hidden);
            showError(card, image?.state==='running' || historyShowsError || outputShowsError ? '' : snapshot.last_error
                ? (snapshot.error_diagnostic ? {message:snapshot.last_error,error_category:snapshot.error_category,error_diagnostic:snapshot.error_diagnostic} : snapshot.last_error) : '',
                image ? '模型处理未完成：' : '');
            const questions = (snapshot.questions || []).map(item => {
                const answer=submittedQuestions.get(questionKey(task.id,item));
                return answer && questionPending(item) ? {...item,status:'answered',answer} : item;
            });
            const signature = JSON.stringify([readOnly,questions.map(q=>{
                if(q.payload?.kind!=='mcp_elicitation'||!Object.hasOwn(q,'url_opened'))return q;
                const {url_opened,...visible}=q;return visible;
            })]);
            if(signature !== card.questionSignature) {
                for(const entry of questionDialogs) if(entry.taskId===task.id) {entry.dialog.close();entry.dialog.remove();questionDialogs.delete(entry);}
                card.questionSignature = signature;card.questions.replaceChildren();
                for(const item of questions) card.questions.append(questionCard(task.id, item, card));
            }
            for(const item of questions) if(item.status==='answered') clearQuestionDrafts(task.id,item);
            const approvals=readOnly ? [] : snapshot.approvals || [];
            const approvalSignature = JSON.stringify(approvals);
            if(approvalSignature !== card.approvalSignature) {
                card.approvalSignature = approvalSignature;card.approvals.replaceChildren();
                for(const item of approvals) {
                    if(item.status === 'pending') card.approvals.append(approvalCard(task.id,item,card));
                    else if(item.kind === 'guardian_denied' && item.status === 'accepted') card.approvals.append(make('p', 'la-hint', '已批准重试；实际结果以任务进度为准。'));
                }
            }
            const reviewSignature = JSON.stringify(snapshot.auto_reviews || []);
            if(reviewSignature !== card.reviewSignature) {
                card.reviewSignature = reviewSignature;card.reviews.replaceChildren();
                if(snapshot.auto_reviews?.length) {
                    const details = make('details', 'la-review-details');details.append(make('summary', '', '操作风险审查'));
                    for(const review of snapshot.auto_reviews) {
                        const row = make('p', 'la-hint'), result = review.review || {};
                        const statuses = {inProgress:'审核中',approved:'已通过',denied:'未通过',aborted:'审核已中止'};
                        const risks = {low:'低风险',medium:'中等风险',high:'高风险',critical:'极高风险'};
                        row.textContent = [statuses[result.status] || result.status || '审核中',risks[result.riskLevel] || result.riskLevel,result.rationale].filter(Boolean).join(' · ');details.append(row);
                    }
                    card.reviews.append(details);
                }
            }
            const actionSignature = readOnly + ':' + task.status + ':' + Boolean(snapshot.busy) + ':' + (snapshot.plan || '') + ':' + (task.queue_state || '');
            if(actionSignature !== card.actionSignature) {
                card.actionSignature = actionSignature;card.actions.replaceChildren();
                if(!readOnly && task.status === 'plan_ready' && !snapshot.busy) {
                    card.actions.append(button('执行计划', event => action(task.id, 'execute-plan', event.currentTarget).catch(report), 'la-button la-primary'));
                    card.actions.append(make('span', 'la-hint', '也可以在对话中继续调整计划。'));
                }
                if(!readOnly && ['interrupted', 'cancelled', 'failed'].includes(task.status) && !snapshot.busy) {
                    card.actions.append(button(task.queue_state === 'paused' ? '恢复队列' : '继续任务', event => action(task.id, 'resume', event.currentTarget).catch(report)));
                }
                if(!readOnly && (task.queue_state === 'waiting' && task.status === 'queued' || task.queue_state === 'paused' && task.status === 'interrupted')) {
                    card.actions.append(button('取消这条消息', event => cancelQueued(task.id,event.currentTarget,task.conversation_id).catch(report)));
                }
            }
            const compactArtifacts = active(snapshot) || batches.some(batch=>Number(batch.total)>1);
            const artifacts = snapshot.artifacts || [];
            const reply = replies.at(-1) || {local_agent_task_id:task.id,content:snapshot.text};
            const linked = displayStatus==='completed' && !active(snapshot) && artifacts.some(item=>item.source_tool==='890_generate_image')
                ? root.ChatWorkspace?.artifactLinks?.(reply,artifacts,getConversation()?.local_project?.path) || [] : [];
            const linkedIds = new Set(linked.map(link=>link.artifactId));
            // A registered delivery can contain reviewed replacements for earlier, immutable tool outputs.
            const finalDelivery = artifacts.some(item=>linkedIds.has(item.id) && item.managed &&
                /\.(zip|png|jpe?g|webp|avif)$/i.test(item.name || item.path || ''));
            const artifactSignature = JSON.stringify([artifacts,compactArtifacts,finalDelivery && [...linkedIds]]);
            if(artifactSignature !== card.artifactSignature) {
                card.artifactSignature = artifactSignature;
                const previous = new Map([...card.artifacts.querySelectorAll('.la-folder')].map(folder=>[folder.dataset.folder,folder.querySelector('details')]));
                const previousOthers = card.artifacts.querySelector('.la-other-files');
                card.artifacts.replaceChildren();
                const groups = artifactGroups(finalDelivery ? artifacts.filter(item=>linkedIds.has(item.id)) : artifacts), count = groups.reduce((sum,group)=>sum+group.files.length,0);
                for(const group of groups) {
                    if((finalDelivery && count<=2) || (count === 1 && !compactArtifacts) || (count <= 2 && !compactArtifacts && !groups.some(item=>item.images)) || !group.path) {
                        for(const artifact of group.files) card.artifacts.append(artifactViewer && artifact.can_download !== false && (finalDelivery || (count === 1 && !compactArtifacts)) && root.ChatArtifactViewer.isImage(artifact) ? artifactViewer.renderSingle(task.id,artifact) : artifactFile(task.id,artifact));
                        continue;
                    }
                    const folder = make('section','la-folder'), head = make('div','la-folder-head'), info = make('div','la-file-info');folder.dataset.folder = group.key;
                    const missing=group.files.filter(item=>item.can_download===false).length;
                    const label = missing ? `${group.files.length} 个成果 · ${missing} 个未同步到本机` : group.images === group.files.length ? `已保存 ${group.files.length} 张图片` : `已保存 ${group.files.length} 个文件${group.images ? `（含 ${group.images} 张图片）` : ''}`;
                    info.append(make('strong','',label),make('small','',group.path));
                    head.append(info,openFolderButton(task.id,group.files.find(item=>item.can_open_folder!==false) || group.files[0],'打开成果文件夹'));
                    if(artifactViewer && group.images) {
                        const images=group.files.filter(item=>item.can_download!==false && root.ChatArtifactViewer.isImage(item));
                        if(images.length) head.append(button(`预览图片（${images.length}）`,()=>artifactViewer.open(task.id,images,0)));
                    }
                    folder.append(head,lazyList(`查看文件（${group.files.length}）`,group.files,artifact=>artifactFile(task.id,artifact),previous.get(group.key)));
                    card.artifacts.append(folder);
                }
                if(finalDelivery) {
                    const others=artifacts.filter(item=>!linkedIds.has(item.id));
                    if(others.length) {
                        const details=lazyList(`其他任务文件（${others.length}）`,others,item=>artifactFile(task.id,item),previousOthers);
                        details.classList.add('la-other-files');card.artifacts.append(details);
                    }
                }
            }
            if(readOnly) card.status.textContent=displayStatus==='sync_pending'?'状态待同步':LABELS[displayStatus];
            if(image) {
                card.status.textContent=readOnly && image.state==='running' ? '图片生成记录待同步' : image.label;
                if(missingArtifacts && image.completed>0)card.status.textContent+=' · 部分成果未同步';
                card.node.dataset.imageState=image.state;
            } else delete card.node.dataset.imageState;
            card.status.hidden=displayStatus==='completed' && !active(snapshot) && card.status.textContent===LABELS.completed
                && !image && !snapshot.last_error && !snapshot.uncertain_tools?.length && !approvals.some(item=>item.status==='pending');
            const processActive=active(snapshot);
            const onlyFinalReply=card.status.hidden && snapshot.items?.length>0
                && snapshot.items.every(item=>item.type==='agentMessage' && item.phase==='final_answer')
                && !snapshot.activity?.length && card.contextStatus.hidden && card.pinnedPlugins.hidden && card.planSteps.hidden && card.planExplanation.hidden;
            card.node.classList.toggle('la-text-only-result',Boolean(onlyFinalReply));
            if(card.processActive!==processActive) {card.process.open=processActive;card.processActive=processActive;}
            mount(card);renderMcpApps(card);root.chatInfoController?.refresh();
            if(shouldFollow && currentId()===task.conversation_id && messages.scrollHeight>previousHeight)root.requestAnimationFrame(()=>{
                if(currentId()===task.conversation_id && messages.scrollTop>=previousTop)messages.scrollTop=messages.scrollHeight;
            });
            return card;
        }
        function approvalCard(taskId, item, card) {
            const payload = item.payload || {}, row = make('section', 'la-approval-card');
            row.append(make('strong', '', payload.title || '这项操作需要你批准'));
            if(payload.reason) row.append(make('p', 'la-hint', payload.reason));
            if(payload.command) row.append(make('pre', 'la-approval-command', payload.command));
            if(payload.cwd) row.append(make('p', 'la-hint', '工作位置：' + payload.cwd));
            if(payload.files?.length) row.append(make('p', 'la-hint', '涉及文件：' + payload.files.map(file=>typeof file === 'string' ? file : file.path || '').join('；')));
            if(payload.server || payload.tool) row.append(make('p', 'la-hint', [payload.server,payload.tool].filter(Boolean).join(' · ')));
            for(const [key,label] of [['parameters','调用参数'],['permissions','请求权限'],['grantRoot','授权目录'],['action','具体操作']]) {
                if(payload[key] == null) continue;
                const details = make('details', 'la-review-details');details.append(make('summary', '', label));
                details.append(make('pre', 'la-approval-command', typeof payload[key] === 'string' ? payload[key] : JSON.stringify(payload[key],null,2)));row.append(details);
            }
            if(item.kind === 'guardian_denied') row.append(make('p', 'la-hint', '仅授权重试这项操作，重试仍会接受风险审查。'));
            const choices = make('div', 'la-task-actions');
            async function decide(decision) {
                if(otherDevice(card.snapshot) || isPreparing() || choices.querySelector('button')?.disabled) return;
                for(const button of choices.querySelectorAll('button')) button.disabled = true;
                try {
                    const result = normalize(await api.call(taskPath(taskId) + '/approve', {method:'POST',body:{approval_id:item.id,decision,version:item.version}}));
                    showError(card,'');paint(result,null);
                    if(active(result)) {
                        const tracked = tracking.get(taskId);
                        if(tracked) {
                            if(tracked.finishing || !active(tracked.snapshot)) tracked.pendingResume = result;
                            tracked.snapshot = result;announce();
                        } else track(result,null).catch(report);
                    }
                } catch(error) {
                    showError(card,error.message);
                    for(const button of choices.querySelectorAll('button')) button.disabled = false;
                }
            }
            const acceptLabel = item.kind === 'native_command' ? '允许一次' : '仅批准此操作';
            choices.append(button('拒绝',()=>decide('decline')),button(acceptLabel,()=>decide('accept'),'la-button la-primary'));
            row.append(choices);return row;
        }
        function reconcileRow(taskId, operation, card, taskBusy) {
            const names = {commandExecution:'本地脚本', '890_generate_image':'图片生成', fileChange:'文件修改'};
            const row = make('section', 'la-uncertain-operation');row.append(make('strong', '', names[operation.name] || operation.name || '待核对操作'));
            if(operation.remote_task_id) row.append(make('p', 'la-hint', '远端任务编号：' + operation.remote_task_id));
            if(operation.output_paths?.length) row.append(make('p', 'la-hint', '已记录文件：' + operation.output_paths.join('；')));
            const choices = make('div', 'la-task-actions'), confirmation = make('div', 'la-reconcile-confirm');
            function prepare(outcome) {
                if(otherDevice(card.snapshot) || busy() || isPreparing()) return;
                confirmation.replaceChildren();
                confirmation.append(make('p', '', outcome === 'completed'
                    ? '仅在你已核对文件或远端任务，确认实际结果已经完成时选择此项。'
                    : '仅在你已核对文件或远端任务，确认没有完成结果时选择此项。之后继续任务可能重新执行并产生费用。'));
                const label = make('label', 'la-field', '核对说明（选填）'), note = make('textarea', 'la-answer');note.rows = 2;note.maxLength = 1000;label.append(note);
                const actions = make('div', 'la-task-actions');
                const confirm = button('确认核对结果', async () => {
                    if(otherDevice(card.snapshot) || confirm.disabled || busy() || isPreparing()) return;
                    confirm.disabled = true;
                    try {
                        const result = normalize(await api.call(taskPath(taskId) + '/reconcile', {method:'POST', body:{
                            call_id:operation.id, outcome, note:note.value.trim(), confirmed:true}}));
                        showError(card, '');
                        if(result.conversation) onConversation(result.conversation, null);
                        paint(result, null);
                    } catch(error) {showError(card, error.message);confirm.disabled = false;}
                }, 'la-button la-primary');
                actions.append(confirm, button('暂不确认', () => confirmation.replaceChildren()));confirmation.append(label, actions);note.focus();
            }
            for(const [outcome, text] of [['completed','已核对完成'], ['failed','确认未完成']]) {
                const choice = button(text, () => prepare(outcome));choice.disabled = taskBusy;choices.append(choice);
            }
            row.append(choices, confirmation);return row;
        }
        const questionPending = item => !item.status || item.status==='pending' || item.status==='waiting';
        const questionAwaitingConfirmation = item => ['submitted','unknown','resolved'].includes(item.delivery);
        const questionKey = (taskId,item) => JSON.stringify([taskId,item.id,item.version]);
        function questionTimerState(id, initial=false) {
            let state=questionTimerStates.get(id);
            try {state=JSON.parse(root.localStorage?.getItem(storageKey+':question:'+id) || 'null') || state;} catch(_) {}
            if(!state && initial) {state={phase:'grace',deadline:Date.now()+60000};saveQuestionTimer(id,state);}
            return state;
        }
        function saveQuestionTimer(id,state) {
            questionTimerStates.set(id,state);
            try {root.localStorage?.setItem(storageKey+':question:'+id,JSON.stringify(state));} catch(_) {}
        }
        function pauseQuestionTimer(id) {
            const state=questionTimerState(id);
            if(state && ['grace','visible'].includes(state.phase)) saveQuestionTimer(id,{...state,phase:'paused'});
            questionTimers.get(id)?.refresh();
        }
        function scheduleQuestions() {
            if(questionWake || !questionTimers.size) return;
            questionWake=root.setTimeout(()=>{questionWake=null;checkQuestions();},1000);
            questionWake?.unref?.();
        }
        function checkQuestions() {
            let again=false;
            for(const [id,timer] of questionTimers) {
                if(!timer.pending()) {questionTimers.delete(id);continue;}
                let state=questionTimerState(id);
                timer.refresh();
                if(!state || !['grace','visible'].includes(state.phase)) continue;
                again=true;
                if(!timer.valid() || isPreparing() || doc.hidden) continue;
                if(state.phase==='visible' && !timer.isOpen()) {
                    if(doc.querySelector?.('dialog[open]')) continue;
                    timer.open(true);timer.refresh();
                }
                if(Date.now()<state.deadline) continue;
                if(state.phase==='grace') {
                    // Never replace another question or an unrelated modal while it is being used.
                    if(doc.querySelector?.('dialog[open]')) continue;
                    timer.open(true);state={phase:'visible',deadline:Date.now()+60000};saveQuestionTimer(id,state);timer.refresh();
                } else {
                    // Persist before sending, so a refresh cannot automatically send a second answer.
                    saveQuestionTimer(id,{...state,phase:'submitting'});timer.refresh();timer.expire();
                }
            }
            if(again) scheduleQuestions();
        }
        function clearQuestionDrafts(taskId,item) {
            const prefix=JSON.stringify([taskId,item.id]).slice(0,-1)+',';
            for(const key of questionDrafts.keys()) if(key.startsWith(prefix)) questionDrafts.delete(key);
            for(const id of questionTimers.keys()) if(id.startsWith(prefix)) {saveQuestionTimer(id,{phase:'done'});questionTimers.delete(id);}
        }
        function mcpQuestionCard(taskId,item,card){
            const id=questionKey(taskId,item);
            const available=()=>active(card.snapshot) && card.snapshot.task.status!=='cancelling' && !getConversation()?.archived && !otherDevice(card.snapshot);
            const current=()=>currentId()===card.snapshot.task.conversation_id && available() && !stopping(currentId()) &&
                (card.snapshot.questions||[]).some(q=>q.id===item.id && q.version===item.version && questionPending(q) && !questionAwaitingConfirmation(q)) && !submittedQuestions.has(id);
            return root.ChatMcpElicitation.card({doc,make,button,item,taskId,valid:current,pending:questionPending(item),answered:item.status==='answered',awaiting:questionAwaitingConfirmation(item),
                readOnly:!available(),drafts:questionDrafts,draftKey:id,dialogs:questionDialogs,isPreparing,
                copyUrl:url=>root.navigator.clipboard.writeText(url),
                urlOpened:()=>card.snapshot.questions?.some(q=>q.id===item.id && q.version===item.version && q.url_opened===true),
                openUrl:async()=>{
                    const result=await api.call(taskPath(taskId)+'/open-question-url',{method:'POST',refreshToken:false,body:{question_id:item.id,version:item.version}});
                    if(result?.opened!==true)throw Error('浏览器尚未确认打开这个地址。');
                },
                send:async answers=>{
                    if(!current()||elicitationPending.has(id))throw Error('当前请求已更新或正在提交。');
                    elicitationPending.add(id);
                    try{
                        const result=await api.call(taskPath(taskId)+'/answer',{method:'POST',refreshToken:false,body:{question_id:item.id,version:item.version,answers}});
                        if(!current())return;
                        const snapshot=result?.task?.id===taskId && result.task.conversation_id===currentId()?normalize(result):null;
                        const q=snapshot?.questions?.find(q=>q.id===item.id);
                        if(q?.status==='answered')submittedQuestions.set(id,q.answer||answers);
                        if(q)paint(snapshot,null);
                        else paint({...card.snapshot,questions:card.snapshot.questions.map(q=>q.id===item.id&&q.version===item.version?{...q,delivery:'unknown'}:q)},null);
                    }finally{elicitationPending.delete(id);}
                }});
        }
        function questionCard(taskId, item, card) {
            if(item.payload?.kind==='mcp_elicitation')return mcpQuestionCard(taskId,item,card);
            const node=make('section','la-question-card'), questions=item.payload?.questions || [];
            node.dataset.questionId=item.id;node.tabIndex=-1;
            for(const question of questions) {
                node.append(make('p','la-question-prompt',question.question || question.header || '请补充信息'));
                if(item.status==='answered') node.append(make('p','la-question-response',(item.answer?.[question.id] || []).join('；')));
            }
            if(!questionPending(item)) {
                node.append(make('span','la-hint',item.status==='answered'?(item.answer && !Object.keys(item.answer).length?'已提交空答案':'已回答'):'问题已结束'));return node;
            }
            if(questionAwaitingConfirmation(item)) {
                const notice=make('p','la-hint',item.delivery==='unknown'?'答案是否送达尚未确认':'答案已提交，等待确认');notice.setAttribute('role','status');node.append(notice);return node;
            }
            if(otherDevice(card.snapshot)) return node;
            let entry;const id=questionKey(taskId,item);
            const openQuestion=(automatic=false)=>{
                if(!valid() || isPreparing()) return;
                if(!automatic) pauseQuestionTimer(id);
                closeMenus();
                for(const other of questionDialogs) if(other.dialog.open) other.dialog.close();
                if(!entry) entry=questionForm(taskId,item,card,open,valid);
                entry.dialog.showModal();if(!automatic) entry.fields[0]?.free.focus();entry.refreshTimer();
            };
            const open=button('',()=>openQuestion(false),'la-button la-question-open');
            open.append(icon('message-circle-question'),make('span','','回答问题'));open.setAttribute('aria-haspopup','dialog');
            const valid=()=>currentId()===card.snapshot.task.conversation_id && !getConversation()?.archived && !otherDevice(card.snapshot) && !stopping(currentId()) &&
                (card.snapshot.questions || []).some(value=>value.id===item.id && value.version===item.version && questionPending(value) && !questionAwaitingConfirmation(value)) && !submittedQuestions.has(questionKey(taskId,item));
            const pending=()=>!otherDevice(card.snapshot) && (card.snapshot.questions || []).some(value=>value.id===item.id && value.version===item.version && questionPending(value) && !questionAwaitingConfirmation(value));
            const state=questionTimerState(id,active(card.snapshot));
            if(state) {
                // A reload during delivery is uncertain; only an explicit retry may send again.
                if(state.phase==='submitting') saveQuestionTimer(id,{...state,phase:'paused'});
                questionTimers.set(id,{pending,valid,open:openQuestion,isOpen:()=>entry?.dialog.open,refresh:()=>entry?.refreshTimer(),expire:()=>entry?.submitEmpty()});scheduleQuestions();
            }
            node.append(open);return node;
        }
        function questionForm(taskId, item, card, opener, valid) {
            const draftKey=questionKey(taskId,item), draft=questionDrafts.get(draftKey) || {};
            const dialog=make('dialog','la-dialog la-question-dialog'), form = make('form', 'la-question-form'), fields = [];
            const head=make('div','la-dialog-head'), title=make('h2','','回答问题');title.id='question-title-'+key();dialog.setAttribute('aria-labelledby',title.id);
            const close=button('关闭',()=>{pauseQuestionTimer(draftKey);dialog.close();});head.append(title,close);
            const body=make('div','la-dialog-body');
            for(const question of item.payload?.questions || []) {
                const field = make('fieldset', 'la-question');field.append(make('legend', '', question.question || question.header || '请补充信息'));
                const name = 'answer-' + key(), options = [];
                for(const option of question.options || []) {
                    const label = make('label', 'la-option'), radio = make('input');radio.type = 'radio';radio.name = name;radio.value = option.label;
                    const text = make('span');text.append(make('strong', '', option.label));
                    if(option.description) text.append(make('small', '', option.description));
                    label.append(radio, text);field.append(label);options.push(radio);
                }
                const free = make('textarea', 'la-answer');free.rows = 2;free.placeholder = options.length ? '或填写自己的答案…' : '请输入答案…';
                free.setAttribute('aria-label', question.question || '你的回答');
                free.value=draft[question.id]?.text || '';
                for(const option of options) option.checked=option.value===draft[question.id]?.option;
                free.addEventListener('input', () => {if(free.value.trim()) options.forEach(option => {option.checked = false;});saveDraft();});
                options.forEach(option => option.addEventListener('change', () => {free.value = '';saveDraft();}));
                field.append(free);body.append(field);fields.push({question, free, options});
            }
            const error=make('p','la-error');error.hidden=true;error.setAttribute('role','alert');body.append(error);
            const countdown=make('p','la-question-countdown');countdown.setAttribute('role','status');countdown.setAttribute('aria-live','polite');body.append(countdown);
            const retryEmpty=button('重试提交空答案',()=>sendAnswers({},true),'la-button');retryEmpty.hidden=true;body.append(retryEmpty);
            const foot=make('div','la-dialog-foot'), cancel=button('稍后回答',()=>{pauseQuestionTimer(draftKey);dialog.close();});
            const submit = make('button', 'la-button la-primary', '提交回答');submit.type = 'submit';foot.append(cancel,submit);
            form.append(head,body,foot);dialog.append(form);doc.body.append(dialog);
            const entry={taskId,dialog,fields,submitEmpty:()=>sendAnswers({},true),refreshTimer};questionDialogs.add(entry);
            function refreshTimer() {
                const state=questionTimerState(draftKey), visible=state?.phase==='visible';
                countdown.hidden=!state || state.phase==='grace' || state.phase==='done';
                countdown.textContent=visible?`${Math.max(0,Math.ceil((state.deadline-Date.now())/1000))} 秒后提交空答案；开始回答会暂停自动处理。`:state?.phase==='submitting'?'正在提交空答案…':state?.phase==='failed'?'自动提交未完成，请重试或填写答案。':'自动处理已暂停，请回答后提交。';
                retryEmpty.hidden=state?.phase!=='failed';
            }
            for(const name of ['keydown','paste','input','change','pointerdown']) form.addEventListener(name,()=>pauseQuestionTimer(draftKey));
            function saveDraft() {questionDrafts.set(draftKey,Object.fromEntries(fields.map(({question,free,options})=>[question.id,{text:free.value,option:options.find(option=>option.checked)?.value || ''}])));}
            function showQuestionError(message) {error.textContent=message;error.hidden=!message;}
            dialog.addEventListener('close',()=>{saveDraft();if(currentId()===card.snapshot.task.conversation_id && opener.isConnected) opener.focus();});
            dialog.addEventListener('cancel',event=>{event.preventDefault();pauseQuestionTimer(draftKey);dialog.close();});
            form.addEventListener('submit', async event => {
                event.preventDefault();if(!dialog.open || submit.disabled || isPreparing()) return;
                if(!valid()) {submit.disabled=true;showQuestionError('这个问题已结束或聊天已切换，请查看最新记录。');return;}
                const answers = {};
                for(const {question, free, options} of fields) {
                    const value = free.value.trim() || options.find(option => option.checked)?.value;
                    if(!value) {free.focus();showQuestionError('请回答每个问题；暂不确定也可以直接说明。');return;}
                    answers[question.id] = [value];
                }
                pauseQuestionTimer(draftKey);await sendAnswers(answers,false);
            });
            async function sendAnswers(answers,automatic) {
                if(!valid() || submit.disabled || isPreparing()) return;
                saveDraft();submit.disabled = true;retryEmpty.disabled=true;submit.textContent='正在提交…';showQuestionError('');
                form.querySelectorAll('input,textarea').forEach(node=>{node.disabled=true;});
                try {
                    const result=await api.call(taskPath(taskId) + '/answer', {method:'POST', body:{question_id:item.id, answers, version:item.version,...(automatic?{auto_resolve:true}:{})}});
                    const returned=result?.task?.id===taskId ? normalize(result) : null;
                    let answered=returned || card.snapshot;
                    const returnedQuestion=returned?.questions?.find(value=>value.id===item.id),confirmed=returnedQuestion?.status==='answered' && returnedQuestion;
                    if(confirmed) submittedQuestions.set(draftKey,confirmed.answer || answers);
                    // A successful HTTP response is not proof that the engine accepted the answer.
                    if(!returnedQuestion) answered={...answered,questions:[...(answered.questions || []).filter(value=>value.id!==item.id),{...item,delivery:'unknown'}]};
                    if(returnedQuestion && questionPending(returnedQuestion) && !questionAwaitingConfirmation(returnedQuestion)) {
                        submit.disabled=false;submit.textContent='提交回答';form.querySelectorAll('input,textarea').forEach(node=>{node.disabled=false;});
                        if(automatic) saveQuestionTimer(draftKey,{phase:'failed'});
                    }
                    const returnFocus=dialog.open;dialog.close();
                    paint(answered,null);
                    if(confirmed) clearQuestionDrafts(taskId,item);
                    if(active(answered)) {
                        const tracked=tracking.get(taskId);
                        if(tracked) {
                            if(tracked.finishing || !active(tracked.snapshot)) tracked.pendingResume=answered;
                            tracked.snapshot=answered;announce();
                        } else track(answered,null).catch(report);
                    }
                    if(returnFocus && currentId()===card.snapshot.task.conversation_id) [...card.questions.children].find(node=>node.dataset.questionId===item.id)?.focus();
                } catch(failure) {
                    showQuestionError(failure.message);submit.disabled=!valid() || [404,409,410].includes(failure.status);submit.textContent='重试提交';
                    if(automatic) saveQuestionTimer(draftKey,{phase:'failed'});
                    retryEmpty.disabled=submit.disabled;refreshTimer();
                    form.querySelectorAll('input,textarea').forEach(node=>{node.disabled=submit.disabled;});
                }
            }
            refreshTimer();return entry;
        }
        async function track(initial, context) {
            if(initial.maintenance?.kind==='context_compaction' && initial.maintenance.status==='running')return watchMaintenance(initial);
            const id = initial.task.id;
            if(tracking.has(id)) return tracking.get(id).promise;
            const entry = {snapshot:initial, context, promise:null};tracking.set(id, entry);announce();
            entry.promise = (async () => {
                let snapshot = initial, previous=context?{}:initial;
                while(true) {
                    if(entry.pendingResume) {
                        snapshot = entry.pendingResume;entry.pendingResume = null;entry.finishing = false;context = null;
                    }
                    entry.snapshot = snapshot;
                    if(snapshot.conversation && (context || active(snapshot))) onConversation(snapshot.conversation, context);
                    const card = paint(snapshot, context);announce();
                    if(withdrawnQueue(snapshot))return snapshot;
                    if(!otherDevice(snapshot) && previous!==snapshot){
                        for(const [field,kind,pending] of [
                            ['approvals','permission',item=>item.status==='pending'],
                            ['questions','question',item=>questionPending(item) && !questionAwaitingConfirmation(item)]
                        ]){
                            for(const item of snapshot[field] || []){
                                if(item.id && pending(item) && !(previous[field] || []).some(old=>old.id===item.id && pending(old))){
                                    onAttention(snapshot,kind,item);
                                }
                            }
                        }
                    }
                    previous=snapshot;
                    if(!active(snapshot)) {
                        entry.finishing = true;
                        try {await onFinish(snapshot, context);} catch(_) {showError(card, '任务已结束，聊天记录暂未刷新。请刷新页面查看已有结果，不必重新提交。');}
                        if(entry.pendingResume) continue;
                        paint(snapshot, null);return snapshot;
                    }
                    try {
                        if(typeof api.nextSnapshot==='function') snapshot=normalize(await api.nextSnapshot(id,snapshot.last_sequence || 0));
                        else {
                            await sleep(pollMs);
                            snapshot = normalize(await api.call(taskPath(id) + '?after_sequence=' + encodeURIComponent(snapshot.last_sequence || 0)));
                        }
                        showError(card, '');
                    } catch(error) {
                        showError(card, '连接暂时中断，正在恢复任务状态；请勿重复提交。');
                        await sleep(Math.max(2000, pollMs));
                    }
                }
            })().finally(() => {api.closeTaskStream?.(id);tracking.delete(id);announce();});
            return entry.promise;
        }
        async function submit(body, context, validate=null) {
            if(pendingCreate && JSON.stringify(pendingCreate)!==JSON.stringify(body))throw new Error('原任务创建结果尚未确认，请重新连接以恢复原请求，勿重复提交。');
            if(ensureExecutionReady && !await ensureExecutionReady(body.review_source_conversation_id || body.conversation_id))throw new Error('工作树目录暂不可用，草稿已保留。');
            validate?.();
            if(creating || busy()) throw new Error('请先完成或停止当前任务。');
            creating = true;stoppingAll=false;stoppedConversations.delete(body.conversation_id || '');rememberSubmission(body);announce();
            const submissionPromise = (async () => {
                let result;
                while(!result) {
                    try {result = await api.call('/tasks', {method:'POST', body});}
                    catch(error) {
                        if(error.status && error.status < 500) {rememberSubmission(null);throw error;}
                        notify('连接暂时中断，正在用同一条请求恢复任务…');await sleep(3000);
                    }
                }
                const snapshot = normalize(result);
                if(!snapshot.task?.id) throw new Error('任务状态不完整，请刷新恢复，勿重复提交。');
                rememberSubmission(null);
                if(result.conversation) onConversation(result.conversation, context);
                if(body.code_review){try{await onReviewAccepted(body,snapshot);}catch(_){notify('审查任务已受理，请从聊天列表查看原任务，不必再次提交。');}}
                if(stopping(body.review_source_conversation_id || body.conversation_id)) await api.call(taskPath(snapshot.task.id) + '/cancel', {method:'POST', body:{pause_queue:true}});
                creating = false;return track(snapshot, context);
            })().finally(() => {if(creatingPromise===submissionPromise){creating = false;creatingPromise = null;}announce();});
            creatingPromise=submissionPromise;return submissionPromise;
        }
        function wslRequest(body, context, submissionKey) {
            const guest=wslTarget();
                const refs=context?.request?.localReferences || localReferences;
                const files=refs.filter(item=>item.wsl && wslScope(item.wsl)===wslScope(guest)).map(item=>item.path);
                if(refs.length!==files.length || (body.local_paths || []).some(path=>!files.includes(path)) ||
                    body.native_skill_refs?.length || body.mcp_resource_refs?.length || body.annotations?.length || body.review_comments?.length ||
                    body.skill_id || context?.request?.skill || body.plugin_ids?.length || pluginIds.length) throw new Error('WSL 聊天可添加上传的文件，请先移除本机路径、技能或批注。');
                const attachments=(body.reference_images || []).map(ref=>ref.attachment_id);
                if(attachments.some(id=>!id))throw new Error('请在选中 WSL 项目后重新添加这些文件。');
                const target=body.conversation_id ? null : {host_id:guest.host_id,config_revision:guest.config_revision,connection_epoch:guest.connection_epoch,root:guest.root};
                const model=wslModel();
                if(!wslModels().includes(model))throw new Error('请选择此 WSL 工作目录可用的模型。');
                const choice=wslChoice?.scope===wslScope(guest) ? {wsl_model:model,
                    ...(Object.hasOwn(wslChoice,'effort')?{wsl_reasoning_effort:wslEffort()}:{})} : {};
                return {conversation_id:body.conversation_id || '',message:body.message,idempotency_key:submissionKey,wsl_target:target,...choice,
                    ...(mode==='plan'?{execution_mode:'plan'}:{}),...(attachments.length?{attachments}:{}),...(files.length?{wsl_files:files}:{})};
        }
        async function run(body, context) {
            pathLabel();
            const submissionKey = context?.request?.localAgentKey || body.idempotency_key || key();
            if(context?.request) context.request.localAgentKey = submissionKey;
            if(wslTarget()) return submit(wslRequest(body,context,submissionKey),context);
            return submit({...body, execution_mode:mode, workdir, access_mode:accessMode,...permissionRequest(),
                plugin_ids:body.plugin_ids || pluginIds.slice(),
                project_id:getConversation()?.local_project?.id || draftProject?.id || null,
                local_paths:body.local_paths || localReferences.map(item => item.path),
                idempotency_key:submissionKey}, context);
        }
        async function runReview(body) {
            if(pendingCreate?.idempotency_key)throw new Error('原任务创建结果尚未确认，请重新连接以恢复原请求，勿重复发起审查。');
            const sourceId=getConversation()?.id || '',navigation=contextKey();
            if(!body.code_review || body.code_review.source_conversation_id!==sourceId || !['inline','detached'].includes(body.code_review.delivery))throw new Error('审查来源已改变，请重新选择。');
            pathLabel();
            const project=getExecutionProject?.() || getConversation()?.local_project || draftProject;
            const identity=JSON.stringify(project);
            const detached=body.code_review.delivery==='detached' && !!sourceId;
            const submission={...body,conversation_id:detached?'':sourceId,execution_mode:'execute',
                workdir:project?.path || workdir,project_id:getConversation()?.local_project?.id || draftProject?.id || null,
                ...(detached?{permission_source:'configuration'}:{access_mode:accessMode,...permissionRequest()}),
                plugin_ids:[],local_paths:[],reference_images:[],idempotency_key:body.idempotency_key || key()};
            return submit(submission,null,()=>{
                if(navigation!==contextKey() || sourceId!==(getConversation()?.id || '') || identity!==JSON.stringify(getExecutionProject?.() || getConversation()?.local_project || draftProject))throw new Error('聊天或项目已改变，审查未提交。');
            });
        }
        async function queue(body, context) {
            if(body.queue_edit ? !canSubmitQueueEdit() : !canQueue()) throw new Error('当前任务暂时不能追加排队消息，请稍后重试。');
            const conversationId = getConversation().id;
            if(body.conversation_id && body.conversation_id !== conversationId) throw new Error('聊天已切换，请在当前聊天中重新发送。');
            pathLabel();
            const submissionKey=context?.request?.localAgentKey || body.idempotency_key || key();
            if(context?.request)context.request.localAgentKey=submissionKey;
            if(wslTarget()) return submitQueued({...wslRequest({...body,conversation_id:conversationId},context,submissionKey),
                queue_if_busy:true,...(body.queue_edit?{queue_edit:body.queue_edit}:{})},context);
            const submission = {...body,conversation_id:conversationId,execution_mode:mode,workdir,access_mode:accessMode,...permissionRequest(),
                plugin_ids:body.plugin_ids || pluginIds.slice(),
                project_id:getConversation()?.local_project?.id || draftProject?.id || null,
                local_paths:body.local_paths || localReferences.map(item=>item.path),queue_if_busy:true,
                idempotency_key:submissionKey};
            return submitQueued(submission,context);
        }
        async function steer(body, context) {
            if(ensureExecutionReady && !await ensureExecutionReady(body.conversation_id))throw new Error('工作树目录暂不可用，草稿已保留。');
            if(!canSteer()) throw new Error('当前任务暂时不能接收补充要求，草稿已保留。');
            const target=steerTarget(), conversationId=currentId();
            if(body.conversation_id && body.conversation_id!==conversationId) throw new Error('聊天已切换，请在当前聊天中重新发送。');
            const identity=JSON.stringify([target.snapshot.task.id,target.snapshot.task.active_turn_id,body]);
            if(!pendingSteer || pendingSteer.identity!==identity) pendingSteer={identity,key:body.idempotency_key || key()};
            let content=body;
            if(wslTarget()){
                const guest=wslRequest(body,context,pendingSteer.key);
                content={conversation_id:conversationId,message:guest.message,...(guest.attachments?{attachments:guest.attachments}:{}),
                    ...(guest.wsl_files?{wsl_files:guest.wsl_files}:{})};
            }
            const submission={...content,expected_turn_id:target.snapshot.task.active_turn_id,idempotency_key:pendingSteer.key};
            steeringId=conversationId;announce();
            try {
                const result=normalize(await api.call(taskPath(target.snapshot.task.id)+'/steer',{method:'POST',body:submission}));
                target.snapshot=result;paint(result,target.context);
                if(result.conversation) onConversation(result.conversation,null);
                pendingSteer=null;
                return result;
            } finally {steeringId='';announce();}
        }
        async function acceptQueueAction(result) {
            const action=result.action,id=result.queue?.conversation_id,rejected=action?.state==='rejected',targetId=rejected?action.task_id:action?.target_task_id || (action?.state==='started'?action.task_id:null);
            if(!id || !targetId || !['started','steered','rejected','side_chat'].includes(action.state))return;
            const snapshot=normalize(!rejected && result.snapshot?.task?.id===targetId?result.snapshot:await api.call(taskPath(targetId)));
            if(snapshot.task?.conversation_id!==id || snapshot.task?.id!==targetId || otherDevice(snapshot))return;
            if(rejected || action.state==='side_chat'){
                if(result.conversation)onConversation(result.conversation,null);
                const entry=tracking.get(targetId);if(entry)entry.snapshot=snapshot;
                paint(snapshot,entry?.context);
                if(!entry && active(snapshot))track(snapshot,null).catch(report);
                announce();return;
            }
            if(action.state==='steered' && action.task_id!==targetId){
                try {const source=normalize(await api.call(taskPath(action.task_id)));
                    if(source.task?.id===action.task_id && source.task.conversation_id===id && withdrawnQueue(source)){
                        const entry=tracking.get(source.task.id);if(entry){entry.snapshot=source;entry.pendingResume=source;}
                        paint(source,null);
                    }
                }catch(error){report(error);}
            }
            if(result.conversation)onConversation(result.conversation,null);
            if(stopping(id) && action.state==='started')await api.call(taskPath(targetId)+'/cancel',{method:'POST',body:{pause_queue:true}});
            const entry=tracking.get(targetId);
            if(entry){entry.snapshot=snapshot;paint(snapshot,entry.context);}
            else track(snapshot,null).catch(report);
            announce();
        }
        async function submitQueued(submission,context) {
            if(ensureExecutionReady && !await ensureExecutionReady(submission.conversation_id))throw new Error('工作树目录暂不可用，草稿已保留。');
            queueCreating = true;rememberSubmission(submission);announce();
            queuePromise = (async()=>{
                let result;
                while(!result) {
                    try {result=await api.call('/tasks',{method:'POST',body:submission});}
                    catch(error) {
                        if(error.status && error.status<500) {rememberSubmission(null);throw error;}
                        notify('连接暂时中断，正在确认同一条排队消息…');await sleep(3000);
                    }
                }
                let snapshot=normalize(result);
                if(!snapshot.task?.id) throw new Error('排队状态不完整，请刷新恢复，勿重复提交。');
                rememberSubmission(null);
                if(stopping(submission.conversation_id)) snapshot=normalize(await api.call(taskPath(snapshot.task.id)+'/cancel',{method:'POST',body:{pause_queue:true}}));
                if(result.conversation) onConversation(result.conversation,context);
                track(snapshot,context).catch(report);
                return snapshot;
            })().finally(()=>{queueCreating=false;queuePromise=null;announce();});
            return queuePromise;
        }
        async function changeQueueRemoval(id,conversationId,owner,version,restore=false) {
            const sameOwner=()=>owner===(headers()['X-User-ID'] || headers()['x-user-id'] || '');
            if(!sameOwner() || isPreparing())throw new Error('会话状态已变化，请稍后再试。');
            const path='/conversations/'+encodeURIComponent(conversationId)+'/queue/'+encodeURIComponent(id)+(restore?'/restore-removal':'/remove');
            const matches=s=>s.task.id===id && s.task.conversation_id===conversationId && !otherDevice(s)
                && (version===undefined || s.task.queue_removal_version===version+1)
                && (restore?!s.task.queue_removed_message_id:!!s.task.queue_removed_message_id);
            let snapshot;
            try {snapshot=normalize(await api.call(path,{method:'POST',body:version===undefined?{}:{removal_version:version},refreshToken:false}));}
            catch(error){
                if(version===undefined || !sameOwner() || (error.status && error.status<500 && error.status!==408))throw error;
                snapshot=normalize(await api.call(taskPath(id),{refreshToken:false}));
                if(!matches(snapshot))throw error;
            }
            if(!sameOwner() || !matches(snapshot))throw new Error('排队消息的状态已变化，请刷新查看。');
            if(currentId()===conversationId) {
                const entry=tracking.get(id);
                if(entry){entry.snapshot=snapshot;entry.pendingResume=snapshot;}
                paint(snapshot,entry?.context);
                if(!entry && snapshot.conversation)onConversation(snapshot.conversation,null);
                if(!entry && restore && active(snapshot))track(snapshot,null).catch(report);
                if(restore || version!==undefined)await taskQueue?.refresh();
                announce();
            }
            return snapshot.task;
        }
        async function cancelQueued(id,node,conversationId=currentId()) {
            if(!conversationId || conversationId!==currentId() || otherDevice(cards.get(id)?.snapshot) || node.disabled || cancellationFor(conversationId) || isPreparing()) return;
            const owner=headers()['X-User-ID'] || headers()['x-user-id'] || '';
            node.disabled=true;
            try {
                const item=taskQueue?.get()?.items.find(row=>row.task_id===id);
                const version=api.status?.capabilities?.queued_message_removal_undo===true
                    ? item?.queue_removal_version ?? cards.get(id)?.snapshot.task.queue_removal_version ?? 0 : undefined;
                const task=await changeQueueRemoval(id,conversationId,owner,version);
                if(version!==undefined && task.queue_removal_restorable && owner===(headers()['X-User-ID'] || headers()['x-user-id'] || '')){
                    onQueueRemovalHistory?.({owner,conversationId,taskId:id,version:task.queue_removal_version,
                        transition:(revision,direction)=>changeQueueRemoval(id,conversationId,owner,revision,direction==='undo')});
                }
            } catch(error) {node.disabled=false;throw error;}
        }
        async function action(id, verb, node) {
            if(otherDevice(cards.get(id)?.snapshot) || busy() || isPreparing() || node.disabled) return;
            node.disabled = true;const entry={conversationId:cards.get(id)?.snapshot.task.conversation_id || '',pending:true,promise:null};actions.set(id,entry);stoppingAll=false;stoppedConversations.delete(entry.conversationId);announce();
            // Keep the same key on this button if a response is lost.
            node.dataset.actionKey ||= key();
            const taskActionPromise = (async () => {
                let result;
                while(!result) {
                    try {result = await api.call(taskPath(id) + '/' + verb, {method:'POST', body:{idempotency_key:node.dataset.actionKey}});}
                    catch(error) {
                        if(error.status && error.status < 500) throw error;
                        notify('连接暂时中断，正在恢复同一任务，请勿重复提交。');await sleep(3000);
                    }
                }
                const snapshot = normalize(result);
                if(stopping(entry.conversationId)) await api.call(taskPath(id) + '/cancel', {method:'POST', body:{pause_queue:true}});
                entry.pending = false;
                return track(snapshot, null);
            })().finally(() => {if(actions.get(id)===entry)actions.delete(id);node.disabled = false;announce();});
            entry.promise=taskActionPromise;return taskActionPromise;
        }
        async function cancel({all=false}={}) {
            const stopConversationId=getConversation()?.id || '',scope=all?'*':stopConversationId;
            if(cancellations.has(scope)) return cancellations.get(scope);
            for(const entry of questionDialogs) if(all || cards.get(entry.taskId)?.snapshot.task.conversation_id===stopConversationId) entry.dialog.close();
            if(all)stoppingAll=true;else stoppedConversations.add(stopConversationId);
            const inScope = snapshot => !otherDevice(snapshot) && (all || snapshot.task.conversation_id === stopConversationId);
            const pendingInScope = all || (pendingCreate?.review_source_conversation_id || pendingCreate?.conversation_id || '') === stopConversationId;
            const cancellation = (async () => {
                if(restorePromise) await restorePromise;
                const entries = [...tracking.entries(),...maintenanceTracking.entries()].filter(([,entry])=>inScope(entry.snapshot));
                const targets = new Map(entries.filter(([,entry])=>active(entry.snapshot)));
                for(const [id,card] of cards) if(inScope(card.snapshot) && ['waiting','paused'].includes(card.snapshot.task.queue_state) && ['queued','interrupted'].includes(card.snapshot.task.status)) targets.set(id,tracking.get(id));
                for(const [id,entry] of targets) {
                    const maintenanceId=entry?.snapshot.maintenance?.id || entry?.operationId;
                    const result = await api.call(taskPath(id) + '/cancel', {method:'POST', body:{pause_queue:true,...(maintenanceId?{expected_maintenance_id:maintenanceId}:{})}});
                    if(result.task && tracking.has(id)) {tracking.get(id).snapshot = result;paint(result, tracking.get(id).context);}
                    else if(result.task) paint(result,null);
                }
                await Promise.all([...entries.map(([, entry]) => entry.promise), ...(pendingInScope && creating ? [creatingPromise] : []), ...(pendingInScope && queuePromise ? [queuePromise] : []), ...[...actions.values()].filter(entry=>all || entry.conversationId===stopConversationId).map(entry=>entry.promise)]);
                await Promise.all([...tracking.values()].filter(entry=>inScope(entry.snapshot)).map(entry=>entry.promise));
            })().finally(() => {if(cancellations.get(scope)===cancellation)cancellations.delete(scope);announce();});cancellations.set(scope,cancellation);announce();return cancellation;
        }
        async function restore(conversationId) {
            if(!available || !conversationId) return;
            const version = ++navigation;restoring++;restoringId=conversationId;announce();
            try {
                const result = await api.call('/tasks?conversation_id=' + encodeURIComponent(conversationId));
                if(version !== navigation || getConversation()?.id !== conversationId) return;
                onChatSettings(conversationId,result);
                const tasks = (result.tasks || []).map(normalize);
                const latestSnapshot = tasks.at(-1), latest = latestSnapshot?.task;
                if(latest && !otherDevice(latestSnapshot) && (active(latestSnapshot) || !restoredDraft || restoredDraftId !== conversationId)) {
                    accessMode = latest.resolved_configuration?.source==='configuration' ? defaultAccess() : latest.access_mode || defaultAccess();
                    updateAccess();
                    workdir = latest.workdir || defaultWorkdir;pathLabel();
                    mode = latest.mode === 'plan' ? 'plan' : 'execute';
                    execute.hidden = mode !== 'plan';plan.setAttribute('aria-checked', String(mode === 'plan'));
                }
                for(const snapshot of tasks) {
                    paint(snapshot, null);
                    if(active(snapshot) && !tracking.has(snapshot.task.id)) track(snapshot, null).catch(report);
                }
            } catch(error) {report(error);} finally {restoring--;announce();}
        }
        function showConversation() {
            syncProjectStrip();
            syncHtmlPreview();
            taskQueue?.sync();
            const id = getConversation()?.id || '';
            for(const card of cards.values()) {mount(card);renderMcpApps(card);}
            if(id !== visibleId) {
                closeWslPicker?.();
                hideContextTooltip();
                videoViewer.close();
                artifactViewer?.hide();
                notebookViewer?.close();pdfViewer?.close();textViewer?.close();
                for(const entry of questionDialogs) entry.dialog.close();
                referenceVersion++;referencePending=false;addFiles.disabled=!canAddFiles();
                if(accessConfirm.open) accessConfirm.close();
                visibleId = id;
                queuePluginChange=false;
                if(restoredDraftId !== id) setDraft(null, id);
                closeMenus();restorePromise = restore(id);
            }
            announce();
            return restorePromise;
        }
        let catalogRequest = 0;
        async function refreshProjectCatalog() {
            const ticket = ++catalogRequest;
            const result = await api.call(onSharedProjectSelection ? '/projects?include_selection=true' : '/projects');
            if(ticket !== catalogRequest) return;
            onProjectCatalog(result.projects || []);
            if(Object.hasOwn(result,'selected_project_id')) onSharedProjectSelection?.(result.selected_project_id);
        }
        async function refreshSharedState() {
            if(!available || isPreparing()) return;
            const version = navigation, conversation = getConversation(), id = conversation?.id;
            const [, result] = await Promise.all([
                refreshProjectCatalog(),
                id ? api.call('/tasks?conversation_id=' + encodeURIComponent(id)) : null
            ]);
            if(version !== navigation || getConversation() !== conversation || isPreparing()) return;
            if(id && result)onChatSettings(id,result);
            const project = conversation?.local_project || (!id ? draftProject : null);
            if(!busy() && projectPicker && ['id','name','path'].some(key=>projectPicker.getProject()?.[key] !== project?.[key])) pathLabel();
            for(const item of result?.tasks || []) {
                const snapshot = normalize(item);
                if(tracking.has(snapshot.task.id)) continue;
                paint(snapshot,null);
                if(active(snapshot)) track(snapshot,null).catch(report);
            }
            await taskQueue?.refresh();
        }
        async function initialize(initialStatus) {
            try {
                const status = initialStatus || await api.refresh();available = Boolean(status.available);syncHtmlPreview();showAvailability(status.reason);
                defaultWorkdir = status.default_workdir || '';workdir = restoredDraft?.project===null && restoredDraft.workdir==='' ? '' : restoredDraft?.workdir || defaults().default_workdir || defaultWorkdir;
                if(!restoredDraft)accessMode=defaultAccess();
                updateAccess();pathLabel();
                if(!available) return false;
                taskQueue?.sync();
                refreshPlugins();
                if(projectPicker) {
                    try {await refreshProjectCatalog();} catch(error) {report(error);}
                }
                visibleId = getConversation()?.id || '';restorePromise = restore(visibleId);await restorePromise;
                let saved;try {saved = JSON.parse(root.sessionStorage.getItem(storageKey) || 'null');} catch(_) {}
                if(saved?.idempotency_key && (saved.code_review?.source_conversation_id ?? saved.conversation_id ?? '') === (getConversation()?.id || '')) {
                    const recovered = [...cards.values()].some(card => card.snapshot.task.idempotency_key === saved.idempotency_key);
                    if(recovered) rememberSubmission(null);
                    else if(saved.queue_if_busy) submitQueued(saved,null).catch(report);
                    else if(!busy()) submit(saved, null).catch(report);
                }
                return true;
            } catch(error) {available=false;syncHtmlPreview();showAvailability(root.WorkbenchErrors?.message(error,'连接失败，请检查服务。') || error.message);return false;}
        }

        function setDraft(draft, conversationId) {
            if(restoredDraftId !== (conversationId === 'new' ? '' : conversationId)) {
                referenceVersion++;referencePending=false;addFiles.disabled=!canAddFiles();
            }
            restoredDraftId = conversationId === 'new' ? '' : conversationId;restoredDraft = draft;
            const priorScope=wslScope(wslTarget());
            draftWsl=getConversation()?.id ? null : draft?.wsl_target || null;
            if(priorScope!==wslScope(wslTarget()))syncRemoteReferences();
            wslChoice=draft?.wsl_choice?.scope===wslScope(wslTarget()) ? draft.wsl_choice : null;
            pluginIds=Array.isArray(draft?.plugin_ids)?draft.plugin_ids.slice():[];renderMenuPlugins();
            draftProject = getConversation()?.local_project || (!getConversation()?.id ? draft?.project : null) || null;
            syncHtmlPreview();
            const hasExplicitAccess=['request_approval','auto_review','workspace_write','full_access'].includes(draft?.access_mode);
            accessMode = hasExplicitAccess && draft.permission_source!=='configuration' ? draft.access_mode : defaultAccess();
            updateAccess();
            mode = draft?.mode === 'plan' ? 'plan' : 'execute';execute.hidden = mode !== 'plan';
            plan.setAttribute('aria-checked', String(mode === 'plan'));
            workdir = draftWsl || getConversation()?.wsl_target || draft?.project===null && draft.workdir==='' ? '' : draft?.workdir || defaults().default_workdir || defaultWorkdir;pathLabel();
        }
        function followEditedTask(task) {
            const snapshot=normalize(task);
            if(task.conversation_id!==currentId() || tracking.has(task.id))return;
            if(active(snapshot))track(snapshot,null).catch(report);
            else paint(snapshot,null);
        }
        return {initialize, run, runReview, queue, steer, canQueue, canSteer, canSubmitQueueEdit, followupMode:()=>queuePluginChange || !canSteer() ? 'queue' : root.AgentSettings?.get().followup_behavior || 'steer', showConversation, beforeMessagesReset, followEditedTask, refreshSharedState, refreshProjectCatalog, cancel, isBusy:busy, isAnyBusy:anyBusy, setReferences, setDraft,
            refreshQueue:()=>taskQueue?.refresh(),getQueue:()=>taskQueue?.get() || null,getQueuedEdit:()=>taskQueue?.getEditing() || null,restoreQueuedEdit:edit=>taskQueue?.restore(edit),beginQueuedEdit:taskId=>taskQueue?.beginEdit(taskId) || false,
            openProject:options=>{if(available && !busy() && !isPreparing()) {closeMenus();return projectPicker?.open(options);}},
            openAttachments:openReference,syncAppshot,
            togglePlan:()=>{if(available && !busy() && !isPreparing()) {chooseMode(mode === 'plan' ? 'execute' : 'plan');closeMenus();}},
            visibleSnapshots:()=>[...cards.values()].map(card=>card.snapshot).filter(snapshot=>snapshot.task.conversation_id===currentId() && !withdrawnQueue(snapshot)),
            revealSourceActivity:async(taskId,callId)=>{
                const card=cards.get(taskId),row=card?.activityRows.get(callId);
                if(!row || card.snapshot?.task?.conversation_id!==currentId() || ![...card.activityGroups.values()].some(group=>group.revealActivity(callId)))return false;
                const summary=row.querySelector('summary');if(summary)row.open=true;
                row.scrollIntoView?.({block:'center'});summary?.focus();await row.refresh?.();return true;
            },
            refreshPermission:updateAccess,getUltraPermissionContext:ultraPermissionContext,setUltraFallback:chooseUltraFallback,
            getDraft:()=>({mode,access_mode:accessMode,...permissionRequest(),workdir,project:draftProject,...(draftWsl?{wsl_target:draftWsl}:{}),...(wslChoice && wslChoice.scope===wslScope(wslTarget())?{wsl_choice:{...wslChoice}}:{}),...(pluginIds.length?{plugin_ids:pluginIds.slice()}: {})}),refreshPlugins,selectPlugin,getPlugins:()=>pluginCatalog.filter(item=>item.installed && item.enabled && item.can_use).map(item=>({...item})),
            getReferences:()=>localReferences.map(item => ({...item})), isReferencePending:()=>referencePending, getArtifacts, getLastTurnDiff, openArtifact, filePreviewActions:()=>textViewer?.fileLanguageActions?.(), openProjectHtml, closeFileHtml, setFileHtmlActive, syncHtmlPreview, invalidateProjectPreview:projectId=>Promise.all([htmlViewer,...fileHtmlViewers.values()].map(viewer=>viewer?.invalidateProject(projectId))), compactContext, compactCommand,
            get available(){return available;}, get api(){return api;}, get isStopping(){return Boolean(cancellationFor(currentId()));},
            hasSideChatSource:()=>{
                const chat=getConversation();if(!chat?.id)return false;
                if(wslTarget())return api.status?.capabilities?.wsl_side_chat_command===true && [...cards.values()].some(({snapshot})=>
                    snapshot.task.conversation_id===chat.id && snapshot.task.provider==='wsl' && snapshot.task.thread_id && !otherDevice(snapshot));
                return Boolean(chat.forked_from_conversation_id || [...cards.values()].some(({snapshot})=>snapshot.task.conversation_id===chat.id && snapshot.task.thread_id && !otherDevice(snapshot)));
            },
            get wslTarget(){return wslTarget();},
            wslModels,wslModel,wslUsesApimart,wslReasoningModels,wslEffort,chooseWslEffort,chooseWslModel,refreshWslModels,
            get reasoningModels(){return api.status?.reasoning_models || {};}};
    }
    const exported = {create, createClient, normalize, artifactGroups, contextInfo, imageGeneration, isActive:status=>ACTIVE.has(status)};
    if(typeof module !== 'undefined' && module.exports) module.exports = exported;
    root.LocalAgentChat = exported;
})(typeof window !== 'undefined' ? window : globalThis);
