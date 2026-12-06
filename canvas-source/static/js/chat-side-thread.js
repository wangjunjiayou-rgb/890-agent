(function(root) {
    'use strict';
    function create(options={}) {
        const doc=options.document || root.document;
        const shell=options.container || doc.querySelector?.('.chat-shell') || doc.body;
        const main=shell.querySelector?.(':scope > .chat-main');
        const host=main?doc.createElement('div'):shell;
        if(main){host.className='chat-side-panes';shell.appendChild(host);}
        const win=doc.defaultView || root,panes=new Map(),sessions=new Map();
        const viewId=root.crypto?.randomUUID?.() || 'side-view-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
        const shares={left:0.3,right:0.3};
        let preferred='right',membership=0,lastVisible='',open=false,dragTab=null,suspendLayout=false;
        const activePanes=()=>[...panes.values()].filter(pane=>pane.current() && pane.logicalOpen());
        function attachmentSnapshot() {
            const states=activePanes().map(pane=>pane.attached()).filter(Boolean);
            return {client_scope:layout.scope && {...layout.scope},membership_revision:membership,
                registry_epoch:states[0]?.registry_epoch || null,
                side_ids:states.filter(state=>state.registry_epoch===states[0]?.registry_epoch).map(state=>state.id)};
        }
        function changed(members=false) {if(members)membership++;options.onProjectionChange?.();}
        function fit() {
            if(suspendLayout)return;
            const width=host.clientWidth || win.innerWidth || 1280,active=activePanes();
            if(active.length && !active.some(pane=>pane.side===preferred))preferred=active[0].side;
            const collapsed=active.length===2 && width<960;
            const shown=active.filter(pane=>!collapsed || pane.side===preferred);
            const overlay=width<640,limit=overlay?width:width-320;
            const widths=new Map(shown.map(pane=>[pane,overlay?width:Math.min(limit,Math.max(320,width*shares[pane.side]))]));
            if(shown.length===2) {
                const total=[...widths.values()].reduce((sum,item)=>sum+item,0);
                if(total>limit)for(const pane of shown)widths.set(pane,320+(widths.get(pane)-320)*(limit-640)/(total-640));
            }
            for(const pane of panes.values()) {
                const pixels=widths.get(pane) || 0;pane.layout(pixels,overlay,collapsed);
                shell.style?.setProperty('--side-'+pane.side,(!overlay && pixels || 0)+'px');
            }
            const ids=shown.map(pane=>pane.side+pane.current().key).join('/');
            if(ids!==lastVisible){lastVisible=ids;changed(true);}
            const now=!!shown.length;
            doc.body.classList.toggle('chat-side-thread-open',now && !disposed);
            if(open!==now){open=now;options.onOpenChange?.(now);}
            for(const pane of shown)pane.acknowledgeVisible();
        }
        function resize(side,delta) {
            const pane=panes.get(side),width=host.clientWidth || win.innerWidth;
            if(!pane || !width || width<640)return;
            const other=[...panes.values()].find(item=>item!==pane && item.shown());
            const maximum=width-320-(other?.width() || 0);
            if(other)shares[other.side]=other.width()/width;
            shares[side]=Math.min(maximum,Math.max(320,pane.width()+delta))/width;
            fit();
        }
        function move(entry,side) {
            const from=panes.get(entry.side);
            if(!from?.canMove(entry) || side===entry.side)return;
            const to=getPane(side);
            const focus=from.release(entry);
            entry.side=side;sessions.delete(entry.key);sessions.set(entry.key,entry);preferred=side;
            from.refreshTabs();to.take(entry);saved.remember(entry);fit();to.restoreFocus(focus);
        }
        function focus(side) {
            if(preferred!==side){preferred=side;fit();}
        }
        function getPane(side) {
            if(!panes.has(side))panes.set(side,createPane(options,layout,side));
            return panes.get(side);
        }
        const layout={host,viewId,sessions,scope:null,attachmentSnapshot,changed,fit,resize,move,
            remember:entry=>saved.remember(entry),forget:entry=>saved.forget(entry),menuActions:(item,run)=>saved.menuActions(item,run),
            refresh:entry=>panes.get(entry.side)?.refresh(entry),
            selected:entry=>panes.get(entry.side)?.logicalOpen() && panes.get(entry.side).current()===entry,
            focus,
            drag:entry=>{dragTab=entry;},drop:side=>{if(dragTab)move(dragTab,side);dragTab=null;},
            other:side=>panes.get(side==='left'?'right':'left'),
            showMain:()=>{close();(main?.querySelector('#messageInput') || main?.querySelector('textarea'))?.focus();}};
        let disposed=false;
        const saved=createSavedChats(options,doc,sessions,getPane,()=>disposed);
        getPane('right');
        const observer=win.ResizeObserver && new win.ResizeObserver(fit);
        observer?.observe(host);win.addEventListener?.('resize',fit);
        async function openSelection(selection) {
            if(disposed)return false;
            if(selection) {
                preferred='right';
                const right=getPane('right');if(right.logicalOpen())fit();return right.open(selection);
            }
            const restored=[...panes.values()].filter(pane=>pane.hasSession());
            const priority=restored.find(pane=>pane.side===preferred) || restored[0];
            if(!priority)return false;
            preferred=priority.side;
            let pending;
            suspendLayout=true;
            try{pending=restored.map(pane=>pane.open(undefined,pane===priority));}
            finally{suspendLayout=false;fit();}
            return (await Promise.all(pending)).some(Boolean);
        }
        function close() {
            saved.dismiss();
            suspendLayout=true;try{for(const pane of panes.values())pane.close();}finally{suspendLayout=false;fit();}
        }
        function dispose() {
            if(disposed)return;disposed=true;observer?.disconnect();win.removeEventListener?.('resize',fit);
            saved.dispose();close();for(const pane of panes.values())pane.dispose();
            if(main)host.remove();
            sessions.clear();
        }
        return {fullChatTabs:()=>[...panes.values()].flatMap(pane=>pane.fullChatTabs()),open:openSelection,openNew:()=>openSelection({fromConversation:true}),close,dispose,attachmentSnapshot,openSaved:saved.openPicker,restoreSaved:saved.restore,exportDraftTabs:saved.exportDraftTabs,restoreDraftTabs:saved.restoreDraftTabs,
            queuedAvailable:()=>!disposed && options.projectionAvailable?.()===true && options.persistentAvailable?.()===true,
            queuedScope:saved.queuedScope,
            showTransferred:saved.showTransferred,
            openQueued(parent,scope,dismiss){
                if(disposed || options.getContext?.().conversation_id!==parent)return false;
                preferred='right';return getPane('right').open({fromConversation:true},false,null,{scope,dismiss});
            },
            markRead:async(targets,attachment=attachmentSnapshot())=>{
                const results=await Promise.all(targets.map(target=>{
                    const pane=activePanes().find(pane=>pane.attached()?.id===target.id);
                    return pane?pane.markRead([target],attachment):false;
                }));return results.every(Boolean);
            },invalidate:ids=>{for(const pane of panes.values())pane.invalidate(ids);},
            acknowledgeVisible:()=>{for(const pane of panes.values())pane.acknowledgeVisible();},
            toggle:()=>open?close():openSelection(),isOpen:()=>open,
            hasSession:()=>[...panes.values()].some(pane=>pane.hasSession()),isBusy:()=>[...panes.values()].some(pane=>pane.isBusy())};
    }
    function createSavedChats(options,doc,sessions,getPane,isDisposed) {
        let picker=null,restoring=null,refreshList=null;
        const identity=()=>options.getIdentity?.() || {};
        const capture=()=>({...identity(),parent:options.getContext?.().conversation_id});
        const channel=doc.defaultView?.BroadcastChannel && new doc.defaultView.BroadcastChannel('890-saved-side-changes');
        function reconcile(change) {
            const owner=identity();
            if(change && (change.owner!==owner.owner || typeof change.id!=='string' || typeof change.thread_id!=='string' ||
                !Number.isSafeInteger(change.metadata_revision) || change.metadata_revision<0 || (typeof change.archived!=='boolean' && change.deleted!==true)))return;
            if(change && (change.conversation_id===capture().parent || change.deleted===true))refreshList?.();
            for(const entry of sessions.values()) {
                const state=entry.snapshot;
                if(!state?.persistent || entry.identity.owner!==owner.owner || entry.identity.api!==owner.api)continue;
                if(change){
                    const exact=change.conversation_id===entry.context.conversation_id && change.id===state.id && change.thread_id===state.thread_id;
                    if(!exact && change.deleted!==true)continue;
                    if(exact){
                        if(change.metadata_revision<(entry.metadataNotice || 0))continue;
                        entry.metadataNotice=change.metadata_revision;
                        if(change.archived===false && change.deleted!==true){entry.archiveCheck=(entry.archiveCheck || 0)+1;continue;}
                    }
                }
                getPane(entry.side).checkArchive(entry);
            }
        }
        if(channel)channel.onmessage=event=>{if(event.data)reconcile(event.data);};
        const onVisible=()=>{if(doc.visibilityState==='visible')reconcile();};
        doc.addEventListener?.('visibilitychange',onVisible);
        function dispose(){doc.removeEventListener?.('visibilitychange',onVisible);channel?.close();}
        function current(scope) {
            const now=capture();
            return !isDisposed() && options.persistentAvailable?.()===true && !!scope.parent && !!scope.owner &&
                now.owner===scope.owner && now.api===scope.api && now.navigation===scope.navigation && now.parent===scope.parent;
        }
        const key=(owner,parent)=>'890-side-tabs:'+JSON.stringify([owner,'local',parent]);
        function storage(){return options.tabStorage || root.sessionStorage;}
        const knownParents=new Map(),drafts=new Map();
        const draftKey=(owner,parent,row)=>JSON.stringify([owner,parent,row.id,row.thread_id]);
        function parents(owner){
            if(!knownParents.has(owner))knownParents.set(owner,new Set());
            return knownParents.get(owner);
        }
        function exportDraftTabs(owner){
            if(!owner || owner!==identity().owner)return null;
            return {owner,parents:[...parents(owner)].map(parent=>[parent,read(owner,parent).map(row=>({...row,...drafts.get(draftKey(owner,parent,row))}))]).filter(([,rows])=>rows.length)};
        }
        function restoreDraftTabs(state){
            if(!state || state.owner!==identity().owner || !Array.isArray(state.parents))return;
            for(const record of state.parents){
                if(!Array.isArray(record) || record.length!==2)continue;
                const [parent,rows]=record;
                if(typeof parent!=='string' || !parent || !Array.isArray(rows))continue;
                try{
                    if(storage()?.getItem(key(state.owner,parent))==null && options.resumeQuitWorkspace?.()){
                        storage()?.setItem(key(state.owner,parent),JSON.stringify(rows.map(({id,thread_id,side})=>({id,thread_id,side}))));
                    }
                    for(const row of rows)if(row && typeof row.id==='string' && typeof row.thread_id==='string')
                        drafts.set(draftKey(state.owner,parent,row),{draft:row.draft,quotes:row.quotes});
                    parents(state.owner).add(parent);
                }catch{}
            }
        }
        function read(owner,parent) {
            try{const rows=JSON.parse(storage()?.getItem(key(owner,parent)) || '[]');return Array.isArray(rows)?rows:[];}catch(_){return [];}
        }
        function update(entry,remove) {
            const record=entry.snapshot?.persistent===true?entry.snapshot:entry.saved;
            if(!record?.id || !record.thread_id || entry.identity.owner!==identity().owner || entry.identity.api!==identity().api)return;
            const owner=entry.identity.owner,parent=entry.context.conversation_id;
            const previous=read(owner,parent),rows=previous.filter(row=>row?.id!==record.id || remove && row.thread_id!==record.thread_id);
            if(!remove)rows.push({id:record.id,thread_id:record.thread_id,side:entry.side});
            const id=draftKey(owner,parent,record),oldDraft=drafts.get(id);
            const draft=!remove && (entry.draft || entry.quotes?.length)?{draft:entry.draft,quotes:entry.quotes.map(({id,text})=>({id,text}))}:undefined;
            if(draft)drafts.set(id,draft);else drafts.delete(id);
            parents(owner).add(parent);
            if(JSON.stringify(previous)===JSON.stringify(rows) && JSON.stringify(oldDraft)===JSON.stringify(draft))return;
            try{if(rows.length)storage()?.setItem(key(owner,parent),JSON.stringify(rows));else storage()?.removeItem(key(owner,parent));}catch(_){}
            options.onDraftChange?.();
        }
        async function list(scope,archived=false) {
            const result=await getPane('right').catalogRequest(scope.parent,archived?'?archived=true':'');
            if(!Array.isArray(result.side_chats))throw new Error('已保存的侧边聊天列表未能读取。');
            const ids=new Set();
            const items=result.side_chats.filter(item=>{
                if(!item || (item.archived===true)!==archived || item.conversation_id!==scope.parent || item.host_id!=='local' || typeof item.id!=='string' || !item.id || typeof item.thread_id!=='string' || !item.thread_id || ids.has(item.id))return false;
                ids.add(item.id);return true;
            }).map((item,index)=>({...item,title:typeof item.title==='string' && item.title.trim() || (index?'侧边聊天 '+(index+1):'侧边聊天')}));
            return {items,supportsArchived:result.supports_archived===true};
        }
        async function reveal(scope,item,side='right',focus=true) {
            if(!current(scope) || item.conversation_id!==scope.parent || item.host_id!=='local')return false;
            const entry=[...sessions.values()].find(value=>!value.discarded && value.identity.owner===scope.owner && value.identity.api===scope.api &&
                value.context.conversation_id===scope.parent && (value.snapshot?.persistent===true?value.snapshot.id:value.saved?.id)===item.id);
            if(entry) {
                if((entry.snapshot?.thread_id || entry.saved?.thread_id)!==item.thread_id || entry.closing)return false;
                return getPane(entry.side).activate(entry,false,focus);
            }
            const draft=drafts.get(draftKey(scope.owner,scope.parent,item));
            return getPane(side).open(undefined,focus,item,null,draft);
        }
        function dismiss() {
            const previous=picker;picker=null;refreshList=null;
            if(previous){previous.close();previous.remove();}
        }
        function button(label,run) {const action=doc.createElement('button');action.type='button';action.textContent=label;action.addEventListener('click',run);return action;}
        function menuActions(item,add) {
            const scope=capture();
            if(!item || !current(scope) || !Number.isSafeInteger(item.metadata_revision) || item.metadata_revision<0 || !item.id || !item.thread_id)return;
            if(item.actions?.rename===true)add('重命名',()=>modify(scope,item,'rename'));
            if(item.actions?.archive===true)add('归档',()=>modify(scope,item,'archive'));
            if(item.actions?.restore===true && item.archived===true)add('撤销归档',()=>modify(scope,item,'restore'));
            if(item.actions?.delete===true && item.host_id==='local' && item.conversation_id===scope.parent)
                add('永久删除',()=>deleteDialog(scope,item));
        }
        function modify(scope,item,action) {
            if(!current(scope))return;
            dismiss();
            const dialog=doc.createElement('dialog'),heading=doc.createElement('h3'),feedback=doc.createElement('p');
            const rename=action==='rename',title=doc.createElement('input');
            picker=dialog;dialog.className='chat-side-close-dialog chat-side-metadata-dialog';
            heading.textContent=rename?'重命名侧边聊天':'归档侧边聊天';dialog.setAttribute('aria-label',heading.textContent);dialog.appendChild(heading);
            if(rename){title.value=item.title || '';title.maxLength=60;title.setAttribute('aria-label','聊天名称');dialog.appendChild(title);}
            else feedback.textContent='将“'+item.title+'”移出已保存的侧边聊天列表？';
            feedback.setAttribute('aria-live','polite');dialog.appendChild(feedback);
            const cancel=button('取消',dismiss),confirm=button(rename?'保存':action==='restore'?'撤销归档':'归档',submit);
            let previous=null,pending=false,undo=action==='restore';
            if(undo){heading.textContent='撤销归档';dialog.setAttribute('aria-label',heading.textContent);feedback.textContent='将“'+item.title+'”恢复到已保存的侧边聊天列表？';}
            function syncEntries(result) {
                for(const entry of [...sessions.values()]) {
                    if(entry.identity.owner!==scope.owner || entry.identity.api!==scope.api || entry.context.conversation_id!==scope.parent ||
                        (entry.snapshot?.id || entry.saved?.id)!==item.id || (entry.snapshot?.thread_id || entry.saved?.thread_id)!==item.thread_id)continue;
                    const pane=getPane(entry.side);
                    if(result.archived){pane.removeEntry(entry);continue;}
                    if(result.title)entry.title=result.title;
                    if(entry.saved)Object.assign(entry.saved,result);
                    if(entry.snapshot)Object.assign(entry.snapshot,{title:result.title,metadata_revision:result.metadata_revision,actions:result.actions});
                    pane.refreshTabs();
                }
                if(result.archived)update({identity:scope,context:{conversation_id:scope.parent},saved:item},true);
            }
            async function submit() {
                if(pending || picker!==dialog || !current(scope))return;
                const value=rename?{title:title.value.trim()}:{archived:!undo};
                if(rename && (!value.title || value.title.length>60)){feedback.textContent='聊天名称应为 1–60 个字符。';return;}
                if(!previous || previous.title!==value.title || previous.archived!==value.archived)previous={
                    ...value,metadata_revision:item.metadata_revision,request_id:root.crypto?.randomUUID?.() || Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)};
                pending=true;confirm.disabled=cancel.disabled=title.disabled=true;
                try {
                    const result=await getPane('right').catalogRequest(scope.parent,'/'+encodeURIComponent(item.id)+'/metadata','PATCH',previous);
                    if(result.id!==item.id || result.thread_id!==item.thread_id || result.conversation_id!==scope.parent || result.host_id!=='local' ||
                        !Number.isSafeInteger(result.metadata_revision) || result.metadata_revision<previous.metadata_revision ||
                        (rename?result.title!==value.title:result.archived!==value.archived))throw new Error('侧边聊天修改回执不匹配。');
                    if(isDisposed() || scope.owner!==identity().owner || scope.api!==identity().api)return;
                    if(!rename)channel?.postMessage({owner:scope.owner,conversation_id:scope.parent,id:item.id,
                        thread_id:item.thread_id,metadata_revision:result.metadata_revision,archived:result.archived});
                    syncEntries(result);
                    if(picker!==dialog || !current(scope))return;
                    if(rename || undo || result.actions?.restore!==true){dismiss();return;}
                    item=result;previous=null;undo=true;feedback.textContent='已归档。';cancel.textContent='关闭';confirm.textContent='撤销归档';
                }catch(error){if(picker===dialog && current(scope)){
                    feedback.textContent=error.status===409?'聊天状态已改变，请关闭后重新读取列表。':error.message;
                }}finally{pending=false;confirm.disabled=cancel.disabled=title.disabled=false;}
            }
            dialog.appendChild(cancel);dialog.appendChild(confirm);
            dialog.addEventListener('cancel',event=>{event.preventDefault();if(!pending)dismiss();});
            title.addEventListener('keydown',event=>{if(event.key==='Enter' && !event.isComposing){event.preventDefault();submit();}});
            doc.body.appendChild(dialog);dialog.showModal();if(rename){title.focus();title.select?.();}else cancel.focus();
        }
        function pendingKey(scope){return '890-side-delete:'+JSON.stringify([scope.owner,'local',scope.parent]);}
        function pendingDeletes(scope){
            try{
                const rows=JSON.parse(storage()?.getItem(pendingKey(scope)) || '[]');
                return Array.isArray(rows)?rows.filter(row=>row?.host_id==='local' && row.conversation_id===scope.parent &&
                    typeof row.id==='string' && row.id && typeof row.thread_id==='string' && row.thread_id && typeof row.request_id==='string' && row.request_id &&
                    Number.isSafeInteger(row.metadata_revision) && row.metadata_revision>=0):[];
            }catch(_){return [];}
        }
        function rememberDelete(scope,item,clear=false){
            const rows=pendingDeletes(scope).filter(row=>row.id!==item.id || row.thread_id!==item.thread_id);
            if(!clear)rows.push(item);
            try{
                const store=storage(),key=pendingKey(scope);
                if(rows.length)store.setItem(key,JSON.stringify(rows));else store.removeItem(key);
                return true;
            }catch(_){return false;}
        }
        function deleteDialog(scope,item,recover=false){
            if(!current(scope) || item.conversation_id!==scope.parent || item.host_id!=='local')return;
            const saved=pendingDeletes(scope).find(row=>row.id===item.id && row.thread_id===item.thread_id);
            if(!saved && (recover || item.actions?.delete!==true))return;
            const op=saved || {id:item.id,thread_id:item.thread_id,host_id:'local',conversation_id:scope.parent,title:item.title,
                metadata_revision:item.metadata_revision,request_id:root.crypto?.randomUUID?.() || Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)};
            dismiss();
            const dialog=doc.createElement('dialog'),heading=doc.createElement('h3'),feedback=doc.createElement('p');
            picker=dialog;dialog.className='chat-side-close-dialog chat-side-metadata-dialog';
            heading.textContent='永久删除侧边聊天';dialog.setAttribute('aria-label',heading.textContent);
            feedback.setAttribute('aria-live','polite');feedback.textContent='永久删除“'+op.title+'”及其子智能体聊天和挂接侧聊？此操作无法撤销。';
            let next=saved?'query':'delete',busy=false;
            const cancel=button(saved?'关闭':'取消',()=>{if(!busy)dismiss();});
            const action=button(saved?'查询删除结果':'永久删除',submit);
            dialog.appendChild(heading);dialog.appendChild(feedback);dialog.appendChild(cancel);dialog.appendChild(action);
            dialog.addEventListener('cancel',e=>{e.preventDefault();if(!busy)dismiss();});
            doc.body.appendChild(dialog);dialog.showModal();cancel.focus();
            function matches(result){
                return result?.id===op.id && result.thread_id===op.thread_id && result.host_id===op.host_id && result.conversation_id===op.conversation_id &&
                    result.request_id===op.request_id && Number.isSafeInteger(result.metadata_revision) && result.metadata_revision>=op.metadata_revision;
            }
            function partial(result){
                if(!matches(result) || !Number.isSafeInteger(result.deleted_count) || result.deleted_count<0 || !Number.isSafeInteger(result.remaining_count) || result.remaining_count<1)return false;
                feedback.textContent='已删除 '+result.deleted_count+' 个聊天，仍有 '+result.remaining_count+' 个待删除。';
                next='continue';action.textContent='继续删除剩余聊天';return true;
            }
            async function submit(){
                if(busy || picker!==dialog || !current(scope))return;
                const path='/'+encodeURIComponent(op.id)+'/permanent-delete',query=next==='query';
                if(!query && !rememberDelete(scope,op)){feedback.textContent='无法保存本次删除的查询凭据，请在此浏览器允许页面存储后重试。';return;}
                busy=true;action.disabled=cancel.disabled=true;
                next='query';cancel.textContent='关闭';action.textContent='查询删除结果';
                try{
                    const pane=getPane('right'),result=query?await pane.catalogRequest(scope.parent,path+'/'+encodeURIComponent(op.request_id)):
                        await pane.catalogRequest(scope.parent,path,'POST',{thread_id:op.thread_id,metadata_revision:op.metadata_revision,request_id:op.request_id,confirmed:true});
                    if(isDisposed() || scope.owner!==identity().owner || scope.api!==identity().api)return;
                    if(!matches(result))throw Error('删除回执与原聊天不匹配。');
                    if(result.status!=='deleted' && (!current(scope) || picker!==dialog))return;
                    if(result.status==='partial' && partial(result))return;
                    if(result.status==='not_applied'){
                        rememberDelete(scope,op,true);action.hidden=true;feedback.textContent='服务已确认此次删除未执行。';return;
                    }
                    if(result.status!=='deleted' || result.deleted!==true)throw Error('删除结果尚未确认。');
                    rememberDelete(scope,op,true);
                    update({identity:scope,context:{conversation_id:scope.parent},saved:op},true);
                    for(const entry of [...sessions.values()]){
                        const state=entry.snapshot || entry.saved;
                        if(entry.identity.owner===scope.owner && entry.identity.api===scope.api && entry.context.conversation_id===scope.parent &&
                            state?.id===op.id && state.thread_id===op.thread_id)getPane(entry.side).removeEntry(entry);
                    }
                    const change={owner:scope.owner,conversation_id:scope.parent,id:op.id,thread_id:op.thread_id,metadata_revision:result.metadata_revision,deleted:true};
                    channel?.postMessage(change);reconcile(change);
                    if(current(scope) && picker===dialog){dismiss();options.notify?.('侧边聊天已永久删除。');}
                }catch(error){
                    if(current(scope) && picker===dialog){
                        if(error.status===409 && error.detail?.code==='side_chat_delete_incomplete' && partial(error.detail))return;
                        feedback.textContent=error.message+' 请查询原操作的结果。';
                    }
                }finally{busy=false;action.disabled=cancel.disabled=false;}
            }
            if(saved)return submit();
        }
        function openPicker() {
            const scope=capture();if(!current(scope))return false;
            dismiss();
            const dialog=doc.createElement('dialog'),heading=doc.createElement('h3'),body=doc.createElement('div');
            picker=dialog;dialog.className='chat-side-close-dialog chat-side-saved-list';heading.textContent='已保存的侧边聊天';
            dialog.setAttribute('aria-label',heading.textContent);body.setAttribute('aria-live','polite');
            let archived=false,loadVersion=0;
            const close=button('关闭',dismiss),toggle=button('已归档',()=>{archived=!archived;return load();});toggle.hidden=true;
            function message(text){const line=doc.createElement('p');line.textContent=text;body.replaceChildren();body.appendChild(line);}
            async function load() {
                if(picker!==dialog || !current(scope))return;
                const sequence=++loadVersion;
                message('正在读取…');
                try {
                    const {items,supportsArchived}=await list(scope,archived);if(sequence!==loadVersion || picker!==dialog || !current(scope))return;
                    toggle.hidden=!supportsArchived;toggle.textContent=archived?'显示活动聊天':'已归档';
                    body.replaceChildren();if(!items.length)message(archived?'没有已归档的侧边聊天。':'还没有已保存的侧边聊天。');
                    for(const op of pendingDeletes(scope))body.appendChild(button('查询删除结果：'+op.title,()=>deleteDialog(scope,op,true)));
                    for(const item of items){
                        const row=doc.createElement('div');row.className='chat-side-saved-row';
                        if(archived){const title=doc.createElement('span');title.textContent=item.title;row.appendChild(title);}
                        else row.appendChild(button(item.title,()=>{if(picker!==dialog || !current(scope))return false;dismiss();return reveal(scope,item);}));
                        const actions=doc.createElement('div');actions.hidden=true;actions.setAttribute('role','group');
                        menuActions(item,(label,run)=>actions.appendChild(button(label,run)));
                        if(actions.children.length){const more=button('⋯',()=>{actions.hidden=!actions.hidden;more.setAttribute('aria-expanded',String(!actions.hidden));});
                            more.setAttribute('aria-label',item.title+'的操作');more.setAttribute('aria-expanded','false');row.appendChild(more);row.appendChild(actions);}
                        body.appendChild(row);
                    }
                }catch(error){if(sequence===loadVersion && picker===dialog && current(scope)){message(error.message || '读取失败。');body.appendChild(button('重试',load));}}
            }
            dialog.addEventListener('cancel',event=>{event.preventDefault();dismiss();});
            dialog.addEventListener('close',()=>{if(picker===dialog){picker=null;refreshList=null;dialog.remove();}});
            dialog.appendChild(heading);dialog.appendChild(body);dialog.appendChild(toggle);dialog.appendChild(close);doc.body.appendChild(dialog);dialog.showModal();close.focus();refreshList=load;return load();
        }
        async function restore() {
            const scope=capture();if(!current(scope))return;
            const rows=read(scope.owner,scope.parent);
            if(!rows.length || restoring && current(restoring))return;
            restoring=scope;
            try {
                const {items}=await list(scope);
                for(const row of rows) {
                    if(!current(scope))return;
                    if(!read(scope.owner,scope.parent).some(open=>open?.id===row?.id && open?.thread_id===row?.thread_id))continue;
                    const item=items.find(value=>value.id===row?.id && value.thread_id===row?.thread_id);
                    if(item)await reveal(scope,item,row.side==='left'?'left':'right',false);
                }
            }catch(error){if(current(scope))options.notify?.('侧边聊天恢复失败，请从聊天菜单的“已保存的侧边聊天”重试。');}
            finally{if(restoring===scope)restoring=null;}
        }
        async function showTransferred(parent,id,thread){
            const scope=capture();if(!current(scope) || scope.parent!==parent)return false;
            const {items}=await list(scope);const item=items.find(row=>row.id===id && row.thread_id===thread);
            return item?reveal(scope,item):false;
        }
        async function queuedScope(parent){
            const scope=capture();if(!current(scope) || scope.parent!==parent)return null;
            const view=await getPane('right').captureScope();
            return current(scope)?view:null;
        }
        return {openPicker,restore,dismiss,dispose,menuActions,queuedScope,showTransferred,exportDraftTabs,restoreDraftTabs,remember:entry=>update(entry,false),forget:entry=>update(entry,true)};
    }
    function createPane(options,layout,side) {
        const doc=options.document || root.document,fetcher=options.fetchImpl || root.fetch.bind(root);
        const sessions=layout.sessions,viewId=layout.viewId;
        const mcpDialogs = new Set();
        let current=null,renderedEntry=null,visible=false,disposed=false,timer=null,apiToken='',openRevision=0,frozen=false,confirmation=null,activation=0,paneWidth=0;
        const identity=()=>options.getIdentity?.() || {};
        const owned=entry=>!!entry && !disposed && !entry.discarded && entry.identity.owner===identity().owner && entry.identity.api===identity().api;
        const admitted=entry=>owned(entry) && visible && !panel.hidden && current===entry && entry.navigation===identity().navigation && entry.context.conversation_id===context().conversation_id;
        const sameScope=(a,b)=>!!a && !!b && a.client_id===b.client_id && a.page_id===b.page_id && a.view_id===b.view_id;
        const counter=value=>Number.isSafeInteger(value) && value>=0;
        function projected(entry) {const state=entry?.snapshot;return options.projectionAvailable?.()===true && state && sameScope(state.client_scope,layout.scope) && typeof state.registry_epoch==='string' && ['content_revision','completion_revision','read_content_revision','read_completion_revision'].every(name=>counter(state[name]));}
        const {changed,attachmentSnapshot}=layout;
        async function captureScope() {
            if(options.projectionAvailable?.()!==true)return null;
            const session=options.getSession?.() || root.StudioSession;await session?.ready;
            if(!session?.identityOwned || !session.clientId || !session.pageId)return null;
            const next={client_id:session.clientId,page_id:session.pageId,view_id:viewId};
            if(layout.scope && !sameScope(layout.scope,next))return null;
            return layout.scope=next;
        }
        function node(tag,cls,text) { const el=doc.createElement(tag);el.className=cls || '';if(text!==undefined) el.textContent=text;return el; }
        function button(text,action,cls='') { const el=node('button',cls,text);el.type='button';el.addEventListener('click',action);return el; }
        const panel=node('aside','chat-side-thread');panel.hidden=true;panel.setAttribute('aria-label','侧边聊天');
        panel.dataset.side=side;
        const opposite=side==='left'?'right':'left',destination=opposite==='left'?'左侧':'右侧';
        const header=node('header','chat-side-thread-head'),title=node('h2','','侧边聊天');header.appendChild(title);
        const showMain=button('返回主聊天',layout.showMain);showMain.hidden=true;header.appendChild(showMain);
        const switcher=button('显示'+destination+'旁聊',()=>{layout.focus(opposite);layout.other(side)?.restoreFocus();});switcher.hidden=true;header.appendChild(switcher);
        const endButton=button('结束聊天',()=>requestClose(current),'chat-side-thread-end');header.appendChild(endButton);
        const closeButton=button('×',()=>requestClose(current),'chat-side-thread-close');closeButton.setAttribute('aria-label','关闭侧边聊天');header.appendChild(closeButton);
        const tabs=node('div','chat-side-thread-tabs');tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','侧边聊天标签');const tabButtons=new Map(),tabRows=new Map();
        const attachments=node('div','chat-side-thread-attachments'),messages=node('div','chat-side-thread-messages');messages.setAttribute('aria-live','polite');
        attachments.setAttribute('aria-label','已选引用');
        const status=node('div','chat-side-thread-status');status.setAttribute('role','status');
        const activity=node('div','chat-side-thread-activity'),requests=node('div','chat-side-thread-requests');
        const queryButton=button('查询原操作',()=>recoverOpen(current));queryButton.hidden=true;
        const composer=node('form','chat-side-thread-composer'),input=node('textarea');input.placeholder='针对这段内容提问…';input.setAttribute('aria-label','侧边聊天问题');input.maxLength=16000;
        const controls=node('div','chat-side-thread-controls'),cancelButton=button('停止',cancel),sendButton=node('button','','发送');sendButton.type='submit';
        controls.appendChild(cancelButton);controls.appendChild(sendButton);composer.appendChild(attachments);composer.appendChild(input);composer.appendChild(controls);
        panel.appendChild(header);panel.appendChild(tabs);panel.appendChild(messages);panel.appendChild(activity);panel.appendChild(requests);panel.appendChild(status);panel.appendChild(queryButton);panel.appendChild(composer);layout.host.appendChild(panel);
        const separator=node('div','chat-side-divider');separator.setAttribute('role','separator');separator.setAttribute('aria-orientation','vertical');
        separator.setAttribute('aria-label','调整'+(side==='left'?'左侧':'右侧')+'旁聊宽度');separator.tabIndex=0;panel.appendChild(separator);
        const direction=side==='left'?1:-1;
        let drag=null,moveMenu=null;
        separator.addEventListener('pointerdown',event=>{
            if(event.button!==0)return;
            event.preventDefault();separator.focus();separator.setPointerCapture(event.pointerId);
            drag={id:event.pointerId,x:event.clientX,width:paneWidth,scale:layout.host.getBoundingClientRect().width/layout.host.clientWidth};
        });
        separator.addEventListener('pointermove',event=>{
            if(drag?.id===event.pointerId)layout.resize(side,drag.width-paneWidth+direction*(event.clientX-drag.x)/drag.scale);
        });
        separator.addEventListener('lostpointercapture',()=>{drag=null;});
        separator.addEventListener('keydown',event=>{
            const steps={ArrowLeft:-16*direction,ArrowRight:16*direction,Home:-Infinity,End:Infinity};
            if(Object.hasOwn(steps,event.key)){event.preventDefault();layout.resize(side,steps[event.key]);}
        });
        function fieldFocus(field) {
            if(field!==input && !field?.dataset?.answerKey)return null;
            return {composer:field===input,answer:field.dataset.answerKey,start:field.selectionStart,end:field.selectionEnd};
        }
        panel.addEventListener('focusin',()=>{if(!panel.hidden)layout.focus(side);});
        panel.addEventListener('focusout',event=>{
            const focus=fieldFocus(event.target);
            if(focus && current)current.fieldFocus=focus;
        });
        panel.addEventListener('dragover',event=>{if(event.dataTransfer?.types.includes('application/x-890-side-tab'))event.preventDefault();});
        panel.addEventListener('drop',event=>{if(event.dataTransfer?.types.includes('application/x-890-side-tab')){event.preventDefault();layout.drop(side);}});
        function closeMoveMenu() {const previous=moveMenu;moveMenu=null;previous?.remove();}
        function showMoveMenu(entry,tab) {
            closeMoveMenu();const menu=node('div','chat-side-tab-menu'),move=button('移动到'+destination,()=>{closeMoveMenu();layout.move(entry,opposite);});
            menu.setAttribute('role','menu');move.setAttribute('role','menuitem');menu.appendChild(move);panel.appendChild(menu);
            if(entry.snapshot?.persistent===true)layout.menuActions({...entry.saved,...entry.snapshot,title:entry.title},(label,run)=>{
                const action=button(label,()=>{closeMoveMenu();run();});action.setAttribute('role','menuitem');menu.appendChild(action);
            });
            moveMenu=menu;move.focus();
            menu.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();closeMoveMenu();tab.focus();}});
            menu.addEventListener('focusout',event=>{if(moveMenu===menu && !menu.contains?.(event.relatedTarget))closeMoveMenu();});
        }

        async function request(path,method='GET',value,view=null,base='/api/local-agent/side-chats',retryToken=true) {
            const captured={...identity()},sameIdentity=()=>captured.owner===identity().owner && captured.api===identity().api;
            const headers={...(await options.getHeaders?.() || {})};
            if(!sameIdentity())throw new Error('聊天身份已切换。');
            if(!Object.keys(headers).some(name=>name.toLowerCase()==='x-local-agent-token')) {
                if(!apiToken) {
                    const bootstrap=await fetcher('/api/local-agent/status',{headers,credentials:'same-origin',cache:'no-store'});
                    if(!bootstrap.ok) throw new Error('无法读取本地助手状态，请重试。');
                    apiToken=(await bootstrap.json()).token || '';
                }
                headers['X-Local-Agent-Token']=apiToken;
            }
            if(value!==undefined) headers['Content-Type']='application/json';
            if(view)headers['X-Side-Chat-View']=JSON.stringify(view);
            if(!sameIdentity())throw new Error('聊天身份已切换。');
            const response=await fetcher(base+path,{method,headers,credentials:'same-origin',cache:'no-store',keepalive:method==='DELETE',body:value===undefined?undefined:JSON.stringify(value)});
            if(response.status===403 && retryToken && apiToken && sameIdentity()) {apiToken='';return request(path,method,value,view,base,false);}
            const result=await response.json();
            if(!response.ok) {const error=new Error(typeof result.detail==='string'?result.detail:'侧边聊天连接失败，请重试。');error.status=response.status;error.detail=result.detail;throw error;}
            return result.side_chat || result;
        }
        function entryRequest(entry,suffix='',method='GET',value) {
            const persistent=entry.openRequest?.supports_persistent===true || entry.snapshot?.persistent===true || !!entry.saved;
            const view=entry.openRequest?.client_scope || null;
            if(persistent && !view)throw new Error('侧边聊天页面身份尚未就绪。');
            return request('/'+encodeURIComponent(entry.snapshot?.id || entry.saved.id)+suffix,method,value,view);
        }
        function catalogRequest(parent,suffix='',method='GET',value) {
            return request('/'+encodeURIComponent(parent)+'/side-chats'+suffix,method,value,null,'/api/local-agent/conversations');
        }
        async function openRequest(entry,recover=false) {
            if(entry.saved) {
                const result=await catalogRequest(entry.context.conversation_id,'/'+encodeURIComponent(entry.saved.id)+'/resume','POST',entry.openRequest);
                if(result.id!==entry.saved.id || result.thread_id!==entry.saved.thread_id || result.persistent!==true ||
                    !sameScope(result.client_scope,entry.openRequest.client_scope) || result.source?.conversation_id!==entry.context.conversation_id)
                    throw new Error('侧边聊天恢复回执与所选聊天不一致。');
                return result;
            }
            const result=await request(recover?'/open-state':'','POST',entry.openRequest);
            if((result.persistent===true || entry.openRequest.supports_persistent && result.status==='starting') &&
                (!entry.openRequest.supports_persistent || result.persistent===true && !result.thread_id ||
                !sameScope(result.client_scope,entry.openRequest.client_scope) || result.source?.conversation_id!==entry.context.conversation_id))
                throw new Error('侧边聊天连接身份不一致。');
            return result;
        }
        function context() { return options.getContext?.() || {}; }
        const uniqueId=()=>root.crypto?.randomUUID?.() || Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
        const parentEntries=()=>[...sessions.values()].filter(entry=>entry.side===side && owned(entry) && entry.context.conversation_id===context().conversation_id);
        function renderTabs() {
            const entries=parentEntries();
            for(const [entry,item] of tabRows)if(!entries.includes(entry)){item.row.remove();tabRows.delete(entry);tabButtons.delete(entry);}
            for(const entry of entries) {
                if(!tabRows.has(entry)) {
                    const row=node('div','chat-side-thread-tab'),tab=button(entry.title,()=>activate(entry)),remove=button('×',()=>requestClose(entry)),indicator=node('span','chat-side-thread-tab-state','●');
                    tab.setAttribute('role','tab');tab.id='side-tab-'+entry.key;tab.setAttribute('aria-controls','side-content-'+viewId+'-'+side);remove.setAttribute('aria-label','关闭'+entry.title);
                    row.appendChild(tab);row.appendChild(remove);row.appendChild(indicator);tabs.appendChild(row);tabRows.set(entry,{row,tab,remove,indicator});tabButtons.set(entry,tab);
                    const placement=button('⋯',()=>showMoveMenu(entry,tab),'chat-side-placement');placement.setAttribute('aria-label',entry.title+'的标签操作');placement.setAttribute('aria-haspopup','menu');row.appendChild(placement);
                    tab.addEventListener('contextmenu',event=>{event.preventDefault();showMoveMenu(entry,tab);});
                    tab.draggable=true;tab.addEventListener('dragstart',event=>{layout.drag(entry);event.dataTransfer.setData('application/x-890-side-tab',side);});
                    tab.addEventListener('dragend',()=>layout.drag(null));
                    tab.addEventListener('keydown',event=>{
                        if(!['ArrowRight','ArrowLeft','Home','End'].includes(event.key))return;
                        event.preventDefault();const entries=parentEntries(),index=entries.indexOf(entry),next=entries[event.key==='Home'?0:event.key==='End'?entries.length-1:(index+(event.key==='ArrowRight'?1:-1)+entries.length)%entries.length];activate(next,true);
                    });
                }
                const {row,tab,remove,indicator}=tabRows.get(entry);row.className='chat-side-thread-tab'+(entry===current?' is-active':'');tab.textContent=entry.title;remove.setAttribute('aria-label','关闭'+entry.title);row.querySelector?.('.chat-side-placement')?.setAttribute('aria-label',entry.title+'的标签操作');tab.setAttribute('aria-selected',String(entry===current));tab.tabIndex=entry===current?0:-1;
                const state=entry.closing?'正在结束':entry.queued?'正在打开':entry.snapshot?.status==='running'?'正在回答':entry.snapshot?.unread?'未读':'';
                tab.setAttribute('aria-label',entry.title+(state?'，'+state:''));indicator.hidden=!state;indicator.setAttribute('aria-hidden','true');remove.disabled=!!entry.closing;
            }
            messages.id='side-content-'+viewId+'-'+side;messages.setAttribute('role','tabpanel');if(current)messages.setAttribute('aria-labelledby','side-tab-'+current.key);
        }
        async function activate(entry,focusTab=false,focus=true) {
            if(!owned(entry) || entry.context.conversation_id!==context().conversation_id)return false;
            finishConfirmation(false,false);if(current)current.draft=input.value;
            const opening=++openRevision;current=entry;entry.navigation=identity().navigation;entry.activation=++activation;
            input.value=entry.draft || '';setVisible(true);render();layout.remember(entry);
            const origin=doc.activeElement;await poll(entry);
            if(focus && doc.activeElement===origin && opening===openRevision && admitted(entry) && !moveMenu && !requests.contains?.(doc.activeElement)) {
                if(focusTab)tabButtons.get(entry)?.focus();else if(!entry.loading && !entry.closing)input.focus();
            }
            return true;
        }
        function finishConfirmation(accepted=false,restoreFocus=true) {
            const pending=confirmation;if(!pending)return;
            confirmation=null;const confirmed=accepted && pending.valid();
            if(confirmed && pending.checkbox.checked)try{(options.storage || root.localStorage)?.setItem('890-skip-side-chat-close-confirmation','true');}catch(_){}
            pending.dialog.close();pending.dialog.remove();if(restoreFocus && pending.valid())pending.origin?.focus();pending.resolve(confirmed);
        }
        function confirmClose(entry) {
            if(entry.saved || entry.snapshot?.persistent===true)return Promise.resolve(true);
            if(!entry.pending && !entry.snapshot?.messages?.some(message=>message.role==='user'))return Promise.resolve(true);
            try{if((options.storage || root.localStorage)?.getItem('890-skip-side-chat-close-confirmation')==='true')return Promise.resolve(true);}catch(_){}
            if(confirmation)return Promise.resolve(false);
            const navigation=identity().navigation,valid=()=>owned(entry) && visible && identity().navigation===navigation && entry.context.conversation_id===context().conversation_id;
            return new Promise(resolve=>{
                const dialog=node('dialog','chat-side-close-dialog'),heading=node('h3','','关闭侧边聊天？'),description=node('p','','此侧边聊天将永久消失，无法恢复。确定要关闭吗？'),label=node('label','chat-side-close-choice'),checkbox=node('input'),actions=node('div','chat-side-close-actions');
                heading.id='side-close-heading-'+viewId;description.id='side-close-description-'+viewId;dialog.setAttribute('aria-labelledby',heading.id);dialog.setAttribute('aria-describedby',description.id);
                checkbox.type='checkbox';label.appendChild(checkbox);label.appendChild(node('span','','不再询问'));actions.appendChild(button('取消',()=>finishConfirmation()));const confirm=button('关闭侧边聊天',()=>finishConfirmation(true),'chat-side-close-confirm');actions.appendChild(confirm);
                dialog.appendChild(heading);dialog.appendChild(description);dialog.appendChild(label);dialog.appendChild(actions);
                confirmation={dialog,checkbox,valid,resolve,origin:doc.activeElement};dialog.addEventListener('cancel',event=>{event.preventDefault();finishConfirmation();});dialog.addEventListener('close',()=>finishConfirmation(false,false));doc.body.appendChild(dialog);dialog.showModal();confirm.focus();
            });
        }
        async function requestClose(entry) {
            if(!entry || !owned(entry) || !visible || entry.closing || entry.context.conversation_id!==context().conversation_id)return false;
            if(entry.queued){
                const pending=entry.queued;entry.queued=null;entry.finishCreation();
                pending.dismiss();return removeEntry(entry,false);
            }
            if(!await confirmClose(entry))return false;
            if(!owned(entry))return false;
            return discard(entry);
        }
        function appendQuote(entry,text) {
            if(text.length>12000 || entry.quotes.length>=32 || entry.quotes.reduce((size,item)=>size+item.text.length,text.length)>64000) {
                entry.error='引用内容过长或数量过多，请先移除部分引用。';return false;
            }
            entry.quotes.push({id:uniqueId(),text});entry.error='';return true;
        }
        function renderQuotes() {
            const entry=current,signature=JSON.stringify(entry?.quotes || []);
            if(attachments.dataset.signature===signature)return;
            attachments.dataset.signature=signature;attachments.replaceChildren();
            for(const item of entry?.quotes || []) {
                const row=node('div','chat-side-thread-attachment');row.appendChild(node('blockquote','chat-side-thread-quote',item.text));
                const remove=button('×',()=>{
                    if(!admitted(entry))return;
                    entry.quotes=entry.quotes.filter(value=>value.id!==item.id);layout.remember(entry);render();
                });remove.setAttribute('aria-label','移除引用');row.appendChild(remove);attachments.appendChild(row);
            }
            attachments.hidden=!entry?.quotes.length;
        }
        function setVisible(value) {
            visible=value;layout.fit();schedule();
        }
        function applySnapshot(entry,snapshot) {
            if(entry.snapshot?.id && snapshot.id!==entry.snapshot.id)throw new Error('侧边聊天回执身份不一致。');
            if(entry.snapshot?.persistent===true && (snapshot.persistent!==true || snapshot.thread_id!==entry.snapshot.thread_id) ||
                snapshot.persistent===true && ((!entry.saved && !entry.openRequest?.supports_persistent) || !snapshot.thread_id ||
                    !sameScope(snapshot.client_scope,entry.openRequest?.client_scope) || snapshot.source?.conversation_id!==entry.context.conversation_id))
                throw new Error('侧边聊天连接身份不一致。');
            if(projected(entry) && (snapshot.registry_epoch!==entry.snapshot.registry_epoch || !sameScope(snapshot.client_scope,layout.scope)))throw Object.assign(new Error('侧边聊天已失效，请结束后重新打开。'),{status:409});
            const before=entry.snapshot;
            if(before && (snapshot.content_revision<before.content_revision || snapshot.completion_revision<before.completion_revision))return;
            for(const name of ['read_content_revision','read_completion_revision'])if(counter(before?.[name]) && counter(snapshot[name]))snapshot[name]=Math.max(before[name],snapshot[name]);
            const beforeProjection=JSON.stringify(before && [before.status,before.content_revision,before.completion_revision,before.read_content_revision,before.read_completion_revision]);
            entry.snapshot=snapshot;entry.error='';
            if(snapshot.persistent===true && !before?.persistent)layout.remember(entry);
            if(counter(snapshot.content_revision))snapshot.unread=snapshot.content_revision>snapshot.read_content_revision || snapshot.completion_revision>snapshot.read_completion_revision;
            if(beforeProjection!==JSON.stringify([snapshot.status,snapshot.content_revision,snapshot.completion_revision,snapshot.read_content_revision,snapshot.read_completion_revision]))changed();
        }
        function unavailable(entry,error) {
            entry.error=error.message;
            if([404,409].includes(error.status)) {entry.unavailable=true;changed(true);if(current===entry && !disposed)render();}
        }
        async function acknowledge(entry,watermark,attachment) {
            if(!owned(entry) || !projected(entry) || !attachment.side_ids.includes(entry.snapshot.id) || JSON.stringify(attachment)!==JSON.stringify(attachmentSnapshot()))throw new Error('侧边聊天已切换，未读状态未更改。');
            const response=await request('/'+entry.snapshot.id+'/read','POST',{client_scope:attachment.client_scope,registry_epoch:attachment.registry_epoch,...watermark});
            if(!owned(entry) || response.id!==entry.snapshot.id || !sameScope(response.client_scope,attachment.client_scope) || response.registry_epoch!==attachment.registry_epoch)return false;
            for(const name of ['read_content_revision','read_completion_revision'])if(counter(response[name]))entry.snapshot[name]=Math.max(entry.snapshot[name],response[name]);
            entry.snapshot.unread=entry.snapshot.content_revision>entry.snapshot.read_content_revision || entry.snapshot.completion_revision>entry.snapshot.read_completion_revision;
            changed();return true;
        }
        function acknowledgeVisible() {
            const entry=current;
            if(!entry || renderedEntry!==entry || !admitted(entry) || !projected(entry) || entry.unavailable || entry.ackPending || frozen || doc.hidden || panel.isConnected===false || options.isReadable?.()!==true || !entry.rendered)return;
            const watermark={...entry.rendered};
            if(watermark.content_revision<=entry.snapshot.read_content_revision && watermark.completion_revision<=entry.snapshot.read_completion_revision)return;
            entry.ackPending=true;
            acknowledge(entry,watermark,attachmentSnapshot()).then(ok=>{entry.ackPending=false;if(ok)acknowledgeVisible();},error=>{entry.ackPending=false;unavailable(entry,error);});
        }
        async function markRead(targets,attachment=attachmentSnapshot()) {
            const entry=current;
            const results=await Promise.allSettled(targets.map(target=>{
                if(!entry || target.id!==entry.snapshot?.id)return Promise.reject(new Error('侧边聊天已切换。'));
                return acknowledge(entry,{content_revision:target.content_revision,completion_revision:target.completion_revision},attachment);
            }));
            return results.every(result=>result.status==='fulfilled' && result.value===true);
        }
        function invalidate(ids) {if(current?.snapshot && ids.includes(current.snapshot.id))unavailable(current,Object.assign(new Error('侧边聊天已失效，请结束后重新打开。'),{status:404}));}
        function render() {
            const snapshot=current?.snapshot,loading=Boolean(current?.loading),busy=['starting','running','cancelling'].includes(snapshot?.status),unknown=snapshot?.status==='unknown' || current?.openUnknown;
            renderTabs();renderQuotes();
            const before=messages.scrollHeight-messages.scrollTop-messages.clientHeight,signature=JSON.stringify(snapshot?.messages || []);
            if(messages.dataset.signature!==signature) {
                messages.dataset.signature=signature;messages.replaceChildren();
                for(const message of snapshot?.messages || []) {
                    const block=node('div','chat-side-thread-message '+(message.role==='user'?'is-user':'is-assistant'));
                    if(message.role==='assistant' && options.renderMarkdown) options.renderMarkdown(block,message.content);
                    else {
                        if(message.selected_text_attachments?.length) {
                            for(const item of message.selected_text_attachments)block.appendChild(node('blockquote','chat-side-thread-quote',item.text));
                            block.appendChild(node('div','',message.content));
                        } else block.textContent=message.content;
                    }
                    messages.appendChild(block);
                }
                if(before<70) messages.scrollTop=messages.scrollHeight;
            }
            const connecting=snapshot?.status==='starting' && !snapshot.execution?.turn_id;
            const pendingTool=connecting && snapshot.execution?.projection?.requests?.some(item=>item.host===true && item.kind==='approval' && item.status==='pending');
            const waitingMcp=snapshot?.status==='running' && snapshot.execution?.projection?.requests?.some(item=>item.kind==='mcp_elicitation' && item.status==='pending');
            status.textContent=current?.error || snapshot?.error || (current?.closing?'正在结束…':pendingTool?'等待批准连接第三方工具…':loading || connecting?'正在打开…':waitingMcp?'等待你的回复':snapshot?.status==='cancelling'?'正在停止…':busy?'正在回答…':snapshot?.status==='cancelled'?'已停止':'');
            if(current?.queued)status.textContent=current.error || '正在打开侧边聊天，等待排队消息确认…';
            renderExecution();queryButton.hidden=!unknown;queryButton.disabled=loading || !!current?.closing;
            cancelButton.hidden=!['running','cancelling'].includes(snapshot?.status);cancelButton.disabled=snapshot?.status==='cancelling';
            sendButton.disabled=loading || busy || unknown || current?.closing || current?.unavailable || !current?.snapshot?.id || !input.value.trim();input.disabled=loading || !!current?.closing || !!current?.unavailable;
            if(current?.queued)input.disabled=true;
            endButton.disabled=closeButton.disabled=!!current?.closing;
            if(current && projected(current))current.rendered={content_revision:snapshot.content_revision,completion_revision:snapshot.completion_revision};
            renderedEntry=current;
            acknowledgeVisible();
        }
        function mcpKey(entry,item) {
            return JSON.stringify([entry.key,entry.snapshot.registry_epoch,item.id,item.version,item.payload.turn_id]);
        }
        function activeMcp(entry,item) {
            if(!admitted(entry) || !projected(entry) || entry.unavailable || entry.closing || frozen ||
                    entry.snapshot.status!=='running' || options.isPreparing?.()) return null;
            return entry.snapshot.execution?.projection?.requests?.find(q=>q.kind==='mcp_elicitation' &&
                q.id===item.id && q.version===item.version && q.payload?.turn_id===item.payload.turn_id && q.status==='pending');
        }
        function closeMcpDialogs(keep) {
            for(const view of mcpDialogs) if(!keep?.has(view.taskId)) {
                mcpDialogs.delete(view);
                if(view.dialog.open) view.dialog.close();
            }
        }
        function mcpCard(entry,item) {
            const key=mcpKey(entry,item);
            entry.mcpDrafts ||= new Map();
            return root.ChatMcpElicitation.card({doc,make:node,button,item,taskId:key,
                pending:item.status==='pending',awaiting:item.status==='submitted',answered:false,
                readOnly:entry.unavailable || entry.closing || !projected(entry) || entry.snapshot.status!=='running',valid:()=>!!activeMcp(entry,item),
                drafts:entry.mcpDrafts,draftKey:key,dialogs:mcpDialogs,isPreparing:()=>frozen || !!options.isPreparing?.(),
                copyUrl:url=>win.navigator.clipboard.writeText(url),
                urlOpened:()=>activeMcp(entry,item)?.url_opened===true,
                openUrl:async()=>{
                    if(!activeMcp(entry,item) || item.payload.mode!=='url') throw Error('询问已发生变化，请重新查看。');
                    const body={response_id:item.id,version:item.version,client_scope:layout.scope,registry_epoch:entry.snapshot.registry_epoch};
                    entry.mcpOpenIds ||= new Map();
                    if(!entry.mcpOpenIds.has(key)) entry.mcpOpenIds.set(key,uniqueId());
                    const result=await entryRequest(entry,'/open-question-url','POST',{...body,request_id:entry.mcpOpenIds.get(key)});
                    if(result?.opened!==true) throw Error('浏览器尚未确认打开这个地址。');
                },
                send:answers=>answer(entry,item,{version:item.version,answers})});
        }
        function renderExecution() {
            const entry=current,projection=entry?.snapshot?.execution?.projection;
            const activityKey=JSON.stringify([entry?.key,projection?.tools,projection?.plan,projection?.retrying]);
            if(activity.dataset.signature!==activityKey) {
                activity.dataset.signature=activityKey;activity.replaceChildren();
                for(const item of projection?.plan || [])activity.appendChild(node('p','',`${item.status==='completed'?'✓':'·'} ${item.step}`));
                for(const item of projection?.tools || []) {
                    const detail=node('details'),summary=node('summary','',`${item.name || item.command || item.kind} · ${item.status}`);detail.appendChild(summary);
                    if(Number.isSafeInteger(item.terminal_input_count) && item.terminal_input_count>0)
                        detail.appendChild(node('p','',`已提交 ${item.terminal_input_count} 行终端输入`));
                    if(item.output)detail.appendChild(node('pre','',item.output));activity.appendChild(detail);
                }
                if(projection?.retrying)activity.appendChild(node('p','',projection.retrying.message || '连接正在恢复…'));
            }
            if(mcpDialogs.size) closeMcpDialogs(new Set((projection?.requests || [])
                .filter(q=>q.kind==='mcp_elicitation' && activeMcp(entry,q)).map(q=>mcpKey(entry,q))));
            const requestKey=JSON.stringify([entry?.key,projection?.requests,entry?.answering,entry?.snapshot?.status,entry?.unavailable,entry?.closing]);
            if(requests.dataset.signature===requestKey)return;
            requests.dataset.signature=requestKey;requests.replaceChildren();
            for(const item of projection?.requests || []) {
                if(item.kind==='mcp_elicitation' && item.payload?.kind==='mcp_elicitation'){
                    requests.appendChild(mcpCard(entry,item));
                    continue;
                }
                const block=node('section','chat-side-thread-request');block.appendChild(node('p','',item.title || '需要你的回复'));
                if(item.reason)block.appendChild(node('p','',item.reason));
                if(item.kind==='approval' && item.file && typeof item.file.path==='string' && typeof item.file.name==='string') {
                    block.appendChild(node('p','','文件名：'+item.file.name));
                    block.appendChild(node('pre','','路径：'+item.file.path));
                    if(Number.isSafeInteger(item.file.size_bytes) && item.file.size_bytes>=0)
                        block.appendChild(node('p','','大小：'+item.file.size_bytes+' 字节'));
                }
                if(item.command)block.appendChild(node('pre','',typeof item.command==='string'?item.command:JSON.stringify(item.command)));
                const disabled=item.status!=='pending' || !!entry.answering || entry.snapshot.status==='unknown';
                const add=(label,value)=>{const control=button(label,()=>answer(entry,item,value()));control.disabled=disabled;block.appendChild(control);};
                if(item.kind==='approval') {add('允许本次操作',()=>({decision:'accept'}));add('拒绝',()=>({decision:'decline'}));}
                else if(item.kind==='question') {
                    const fields=[];entry.answerDrafts ||= {};
                    for(const question of item.questions || []) {
                        const key=item.id+':'+question.id,label=node('label','',question.question || question.header || ''),field=node('input');field.type='text';field.disabled=disabled;field.value=entry.answerDrafts[key] || '';
                        field.dataset.answerKey=key;field.setAttribute('aria-label',question.question || question.header || '回答');field.addEventListener('input',()=>{entry.answerDrafts[key]=field.value;});
                        if(question.options?.length)label.appendChild(node('small','',question.options.map(option=>option.label).join(' / ')));
                        label.appendChild(field);block.appendChild(label);fields.push([question.id,field]);
                    }
                    add('提交回复',()=>({answers:Object.fromEntries(fields.map(([id,field])=>[id,[field.value.trim()]]))}));
                }
                requests.appendChild(block);
            }
        }
        async function answer(entry,item,value) {
            const interactive=item.kind==='mcp_elicitation';
            if(!admitted(entry) || entry.answering || entry.closing || !projected(entry) || interactive && !activeMcp(entry,item)){
                if(interactive)throw Error('询问已发生变化，请重新查看。');
                return;
            }
            const payload={response_id:item.id,...value,client_scope:layout.scope,registry_epoch:entry.snapshot.registry_epoch};
            const signature=JSON.stringify(payload);entry.answerPending ||= {};
            entry.answerPending[signature] ||= {...payload,request_id:uniqueId()};
            entry.answering=true;entry.error='';render();
            try {const snapshot=await entryRequest(entry,'/answers','POST',entry.answerPending[signature]);if(owned(entry))applySnapshot(entry,snapshot);}
            catch(error) {if(owned(entry))entry.error=error.message;if(interactive)throw error;}
            finally {entry.answering=false;layout.refresh(entry);}
        }
        async function recoverOpen(entry) {
            if(!owned(entry) || entry.loading || entry.closing)return false;
            if(entry.snapshot?.id){await poll(entry);return true;}
            if(!entry.openRequest)return false;
            entry.loading=true;entry.error='';if(admitted(entry))render();
            try {
                const snapshot=await openRequest(entry,true);
                if(!owned(entry))return false;
                if(entry.queued){entry.queued=null;if(snapshot.title)entry.title=snapshot.title;}
                applySnapshot(entry,snapshot);entry.openUnknown=false;layout.remember(entry);changed(true);return true;
            }catch(error){if(owned(entry))entry.error=error.status===404?'未找到原打开操作；可以关闭此标签后重新打开。':error.message;return false;}
            finally{entry.loading=false;layout.refresh(entry);}
        }
        function schedule() {
            clearTimeout(timer);timer=null;
            const pending=[...sessions.values()].filter(entry=>entry.side===side && owned(entry) && !entry.unavailable && entry.snapshot?.id && ['starting','running','cancelling'].includes(entry.snapshot.status));
            if(!disposed && pending.length) timer=setTimeout(()=>{timer=null;Promise.all(pending.map(entry=>poll(entry))).finally(schedule);},750);
        }
        async function poll(entry=current) {
            if(!entry?.snapshot?.id || !owned(entry) || entry.unavailable) return;
            const revision=entry.revision || 0;
            const sequence=entry.pollSequence=(entry.pollSequence || 0)+1;
            try {const snapshot=await entryRequest(entry);if(owned(entry) && revision===(entry.revision || 0) && sequence===entry.pollSequence)applySnapshot(entry,snapshot);}
            catch(error) {if(owned(entry) && revision===(entry.revision || 0) && sequence===entry.pollSequence)unavailable(entry,error);}
            layout.refresh(entry);
        }
        async function checkArchive(entry) {
            if(!owned(entry) || !entry.snapshot?.persistent || !entry.openRequest?.client_scope)return;
            const sequence=entry.archiveCheck=(entry.archiveCheck || 0)+1;
            try {await entryRequest(entry);}
            catch(error) {
                const detail=error.detail,state=entry.snapshot;
                if(owned(entry) && sequence===entry.archiveCheck && error.status===410 && (detail?.code==='side_chat_archived' || detail?.code==='side_chat_deleted' && detail.host_id==='local') &&
                    detail.id===state.id && detail.thread_id===state.thread_id && detail.conversation_id===entry.context.conversation_id &&
                    Number.isSafeInteger(detail.metadata_revision) && detail.metadata_revision>=Math.max(entry.metadataNotice || 0,state.metadata_revision || 0))
                    await removeEntry(entry);
            }
        }
        async function open(selection,focus=true,saved=null,queued=null,savedDraft=null) {
            const text=typeof selection?.text==='string'?selection.text.trim():'';
            if(text && !selection.forceNew && admitted(current) && !current.queued && !current.unavailable && !current.closing) {
                current.draft=input.value;const appended=appendQuote(current,text);if(appended)layout.remember(current);render();if(!current.loading)input.focus();return appended;
            }
            const ctx={...context()},captured={...identity()},opening=++openRevision;
            const stillOpening=()=>!disposed && opening===openRevision && captured.owner===identity().owner && captured.api===identity().api && captured.navigation===identity().navigation && ctx.conversation_id===context().conversation_id;
            if(!text && !saved && !selection?.fromConversation) {
                if(selection)return false;
                const entry=parentEntries().sort((a,b)=>b.activation-a.activation)[0];return entry?activate(entry,false,focus):false;
            }
            if(current) current.draft=input.value;
            const entryKey=uniqueId();
            const index=[...sessions.values()].filter(item=>owned(item) && item.context.conversation_id===ctx.conversation_id).length+1,entry={key:entryKey,side,title:saved?.title || (index===1?'侧边聊天':'侧边聊天 '+index),activation:++activation,context:ctx,identity:captured,navigation:captured.navigation,selection:{...selection,text},saved,quotes:[],snapshot:null,draft:'',error:'',pending:null,loading:true};
            entry.creation=new Promise(resolve=>{entry.finishCreation=resolve;});
            if(saved && savedDraft){
                entry.draft=typeof savedDraft.draft==='string'?savedDraft.draft:'';
                if(Array.isArray(savedDraft.quotes))for(const quote of savedDraft.quotes){
                    if(typeof quote?.text==='string' && quote.text && !appendQuote(entry,quote.text))break;
                }
            }
            if(text && !saved && !appendQuote(entry,text))return false;
            if(queued)entry.queued=queued;
            sessions.set(entryKey,entry);current=entry;input.value=entry.draft;setVisible(true);render();
            if(queued){
                const held=()=>owned(entry) && sessions.get(entryKey)===entry && entry.queued===queued;
                let attaching=false;
                return {current:held,async settle(action){
                    if(!held() || attaching)return false;
                    if(action?.state==='unknown' || action?.state==='sending'){
                        if(action.state==='unknown'){entry.loading=false;entry.error='侧聊提交结果待核对。';layout.refresh(entry);}
                        return true;
                    }
                    if(action?.state!=='side_chat'){
                        entry.queued=null;entry.finishCreation();
                        return entry.side===side?removeEntry(entry,false):layout.other(side).removeEntry(entry,false);
                    }
                    attaching=true;
                    entry.saved={id:action.side_id,thread_id:action.thread_id,title:entry.title};
                    entry.openRequest={client_scope:queued.scope,request_id:entryKey};entry.error='';entry.loading=true;
                    try{
                        const snapshot=await openRequest(entry);
                        if(held()){
                            entry.queued=null;
                            if(snapshot.title)entry.title=snapshot.title;
                            applySnapshot(entry,snapshot);
                        }
                    }catch(error){if(held()){entry.openUnknown=true;entry.error=error.message;}}
                    finally{entry.loading=false;entry.finishCreation();if(owned(entry))layout.refresh(entry);}
                    return !!entry.snapshot;
                }};
            }
            try {
                const scope=await captureScope();if(!owned(entry) || entry.navigation!==identity().navigation || entry.context.conversation_id!==context().conversation_id || entry.closing || !layout.selected(entry)){sessions.delete(entryKey);return false;}
                if(saved && !scope)throw new Error('页面身份尚未就绪，请重新打开已保存的侧边聊天。');
                entry.openRequest=saved?{client_scope:scope,request_id:entry.key}:{...ctx,...(scope?{client_scope:scope,...(options.persistentAvailable?.()?{supports_persistent:true}:{})}:{}),request_id:entry.key,source_task_id:selection.sourceTaskId || ctx.source_task_id,
                    ...(selection.fromConversation?{}:{selection:{text,source_message_id:selection.sourceMessageId || ''}})};
                entry.snapshot=await openRequest(entry);
                if((disposed || entry.discarded) && captured.owner===identity().owner && captured.api===identity().api) await entryRequest(entry,'','DELETE');
                if(owned(entry)){layout.remember(entry);changed(true);}
            } catch(error) {entry.openUnknown=!!entry.openRequest;entry.error=saved?error.message:'打开结果尚未确认；请查询原操作，未重复创建。';}
            finally {entry.loading=false;entry.finishCreation();layout.refresh(entry);if(admitted(entry) && stillOpening() && !entry.closing)input.focus();}
            return Boolean(entry.snapshot);
        }
        function close() {openRevision++;finishConfirmation(false,false);closeMoveMenu();if(current) current.draft=input.value;setVisible(false);}
        async function send(event) {
            event?.preventDefault();const entry=current,text=input.value.trim();
            if(!entry?.snapshot?.id || !admitted(entry) || entry.unavailable || entry.closing || !text || entry.loading || ['starting','running','cancelling','unknown'].includes(entry.snapshot.status)) return;
            if(options.isPreparing?.()) {entry.error='正在保存工作，请稍候再发送。';render();return;}
            entry.draft=input.value;entry.error='';entry.loading=true;render();
            entry.revision=(entry.revision || 0)+1;
            const selected=entry.quotes.map(item=>({...item}));
            if(!entry.pending || entry.pending.message!==text || JSON.stringify(entry.pending.selected_text_attachments)!==JSON.stringify(selected)) entry.pending={message:text,selected_text_attachments:selected,request_id:uniqueId()};
            const submitted=entry.pending;
            try {
                const snapshot=await entryRequest(entry,'/messages','POST',submitted);if(!owned(entry))return;applySnapshot(entry,snapshot);
                const sentIds=new Set(submitted.selected_text_attachments.map(item=>item.id));entry.quotes=entry.quotes.filter(item=>!sentIds.has(item.id));
                entry.pending=null;entry.draft='';layout.remember(entry);if(current===entry) input.value='';
            } catch(error) {entry.error=error.message;}
            finally {entry.loading=false;layout.refresh(entry);}
        }
        async function cancel() {
            const entry=current;if(!entry?.snapshot?.id || !admitted(entry) || entry.unavailable) return;
            entry.revision=(entry.revision || 0)+1;
            try {const snapshot=await entryRequest(entry,'/cancel','POST',{});if(owned(entry))applySnapshot(entry,snapshot);}
            catch(error) {entry.error=error.message;}
            layout.refresh(entry);
        }
        async function discard(entry) {
            if(!entry || !owned(entry) || entry.closing)return false;
            entry.closing=true;entry.error='';if(current===entry){entry.draft=input.value;render();}else renderTabs();
            try {
                if(!entry.snapshot?.id && entry.loading)await entry.creation;
                if(!owned(entry))return false;
                if(!entry.saved && !entry.snapshot?.id && entry.openUnknown && entry.openRequest)entry.snapshot=await openRequest(entry,true);
                if(entry.snapshot?.id || entry.saved && entry.openRequest)await entryRequest(entry,'','DELETE');
            } catch(error) {if(error.status!==404){entry.closing=false;entry.error=error.message;if(current===entry)render();else renderTabs();return false;}}
            if(!owned(entry))return false;
            return removeEntry(entry);
        }
        async function removeEntry(entry,forget=true) {
            const entries=parentEntries(),index=entries.indexOf(entry),next=entries[index+1] || entries[index-1];
            entry.discarded=true;if(forget)layout.forget(entry);
            for(const [identity,candidate] of sessions) if(candidate===entry) sessions.delete(identity);
            if(current===entry) {
                current=null;input.value='';
                if(visible && next && next.context.conversation_id===context().conversation_id)await activate(next);
                else {close();render();}
            }else renderTabs();
            changed(true);return true;
        }
        input.addEventListener('input',()=>{if(current){current.draft=input.value;layout.remember(current);}render();});
        input.addEventListener('keydown',event=>{if(event.key==='Enter' && !event.shiftKey && !event.isComposing){event.preventDefault();send();}});
        composer.addEventListener('submit',send);
        const win=doc.defaultView || root,restore=()=>{frozen=false;acknowledgeVisible();},freeze=()=>{frozen=true;};
        let focusWindow=win;try{if(win.top?.document)focusWindow=win.top;}catch(_){}
        win.addEventListener?.('focus',acknowledgeVisible);doc.addEventListener?.('visibilitychange',acknowledgeVisible);win.addEventListener?.('pagehide',freeze);win.addEventListener?.('pageshow',restore);
        if(focusWindow!==win)focusWindow.addEventListener('focus',acknowledgeVisible);
        function dispose() {if(disposed)return;closeMcpDialogs();const ownedEntries=[...sessions.values()].filter(entry=>entry.side===side && owned(entry));disposed=true;panel.remove();clearTimeout(timer);for(const entry of ownedEntries) if(entry.snapshot?.id) entryRequest(entry,'','DELETE').catch(()=>{});
            win.removeEventListener?.('focus',acknowledgeVisible);doc.removeEventListener?.('visibilitychange',acknowledgeVisible);win.removeEventListener?.('pagehide',freeze);win.removeEventListener?.('pageshow',restore);if(focusWindow!==win)focusWindow.removeEventListener('focus',acknowledgeVisible);}
        function release(entry) {
            const focus=current===entry?(fieldFocus(doc.activeElement) || entry.fieldFocus):null;
            if(current===entry){
                entry.draft=input.value;current=parentEntries().find(item=>item!==entry) || null;
                input.value=current?.draft || '';visible=!!current;openRevision++;render();
            }
            closeMoveMenu();return focus;
        }
        function take(entry) {
            if(current)current.draft=input.value;
            current=entry;entry.activation=++activation;visible=true;openRevision++;
            input.value=entry.draft;render();schedule();
        }
        function restoreFocus(focus) {
            const field=focus?.answer?Array.from(requests.querySelectorAll('input')).find(node=>node.dataset.answerKey===focus.answer):focus?.composer?input:null;
            if(field && !field.disabled){field.focus();if(typeof focus.start==='number')field.setSelectionRange(focus.start,focus.end);}
            else tabButtons.get(current)?.focus();
        }
        function updateLayout(width,overlay,collapsed) {
            if(!width && mcpDialogs.size)closeMcpDialogs();
            paneWidth=width;panel.hidden=width===0;panel.classList.toggle('is-overlay',overlay);
            panel.style?.setProperty('--pane-width',width+'px');separator.hidden=overlay;
            separator.setAttribute('aria-valuemin','320');separator.setAttribute('aria-valuenow',String(Math.round(width)));
            switcher.hidden=!collapsed;showMain.hidden=!overlay;
        }
        return {side,open,close,dispose,markRead,invalidate,acknowledgeVisible,activate,catalogRequest,checkArchive,captureScope,hasSession:()=>parentEntries().length>0,
            isBusy:()=>[...sessions.values()].some(entry=>entry.side===side && (entry.loading || ['running','cancelling'].includes(entry.snapshot?.status))),
            current:()=>current,logicalOpen:()=>visible,shown:()=>!panel.hidden,width:()=>paneWidth,layout:updateLayout,
            fullChatTabs:()=>parentEntries().flatMap(entry=>{
                const id=entry.snapshot?.id || entry.saved?.id;
                return id?[{id:'side:'+id,title:entry.title,side,selected:visible && entry===current,
                    activate:()=>activate(entry),close:()=>requestClose(entry)}]:[];
            }),refreshTabs:renderTabs,removeEntry,release,take,restoreFocus,canMove:entry=>parentEntries().includes(entry) && visible && !entry.closing,
            attached:()=>admitted(current) && !current.unavailable && projected(current)?current.snapshot:null,
            refresh(entry){if(disposed)return;if(current===entry){if(input.value!==entry.draft)input.value=entry.draft;render();}else renderTabs();schedule();}};
    }
    function createProjection({getContext,getSideThread,getParents,onChange=()=>{},notify=()=>{}}) {
        let overlay=new Map(),sequence=0,binding='',boundContext=null,disposed=false;
        const context=()=>getContext() || {};
        const parentIds=()=>[...new Set(getParents().map(item=>item.id).filter(Boolean))];
        const attachment=()=>getSideThread()?.attachmentSnapshot();
        const signature=value=>JSON.stringify(value);
        function capture() {return {...context(),attachment:attachment(),parents:parentIds()};}
        function same(value) {const next=capture();return !disposed && next.available===true && next.owner===value.owner && next.api===value.api && next.navigation===value.navigation && next.list===value.list && signature(next.attachment)===signature(value.attachment) && signature(next.parents)===signature(value.parents);}
        function clear() {if(overlay.size){overlay=new Map();onChange();}}
        async function refresh() {
            const value=capture(),request=++sequence,snapshot=value.attachment;
            const nextBinding=signature([value.owner,value.navigation,snapshot]);
            if(binding!==nextBinding || boundContext?.api!==value.api || boundContext?.list!==value.list){binding=nextBinding;clear();}boundContext=value;
            if(!value.available || !value.api || !snapshot?.side_ids?.length || !value.parents.length){clear();return;}
            try {
                const next=new Map(),gone=[];
                for(let offset=0;offset<value.parents.length;offset+=200) {
                    const parent_ids=value.parents.slice(offset,offset+200);
                    const result=await value.api.call('/side-chats/summary',{method:'POST',body:{...snapshot,parent_ids}});
                    if(request!==sequence || !same(value))return;
                    if(!result || signature(result.client_scope)!==signature(snapshot.client_scope) || result.registry_epoch!==snapshot.registry_epoch || result.membership_revision!==snapshot.membership_revision || !Array.isArray(result.parents) || !Array.isArray(result.gone_ids))throw new Error('旁聊状态回执未能确认。');
                    for(const item of result.parents) {
                        if(!parent_ids.includes(item.parent_id) || typeof item.side_active!=='boolean' || typeof item.side_unread!=='boolean' || !Array.isArray(item.side_read_targets)
                            || item.side_read_targets.some(target=>!snapshot.side_ids.includes(target.id) || !Number.isSafeInteger(target.content_revision) || target.content_revision<0 || !Number.isSafeInteger(target.completion_revision) || target.completion_revision<0))throw new Error('旁聊状态回执范围不一致。');
                        next.set(item.parent_id,{side_active:item.side_active,side_unread:item.side_unread,side_read_targets:item.side_read_targets.map(target=>({...target})),side_attachment:snapshot});
                    }
                    gone.push(...result.gone_ids.filter(id=>snapshot.side_ids.includes(id)));
                }
                if(request!==sequence || !same(value))return;
                if(gone.length){getSideThread()?.invalidate(gone);clear();return;}
                if(signature([...overlay])!==signature([...next])) {overlay=next;onChange();}
            } catch(error) {
                if(request===sequence && same(value)) {clear();if([404,409].includes(error.status))getSideThread()?.invalidate(snapshot.side_ids);}
            }
        }
        function apply(item) {
            const value=context();
            if(!value.available || boundContext?.api!==value.api || boundContext?.list!==value.list || binding!==signature([value.owner,value.navigation,attachment()]) || !parentIds().includes(item.id))return item;
            const fields=overlay.get(item.id);return fields?{...item,...fields}:item;
        }
        async function markRead(items,readRoots) {
            const value=capture(),targets=items.flatMap(item=>item.side_read_targets || []);
            if(!same(value) || items.some(item=>item.side_read_targets?.length && signature(item.side_attachment)!==signature(value.attachment)))return false;
            const results=await Promise.allSettled([Promise.resolve().then(readRoots),Promise.resolve().then(()=>targets.length?getSideThread().markRead(targets,value.attachment):true)]);
            const ok=results.every(result=>result.status==='fulfilled' && result.value!==false);
            const next=context();
            if(!disposed && next.owner===value.owner && next.api===value.api && next.navigation===value.navigation && signature(attachment())===signature(value.attachment)) {if(!ok)notify('部分未读状态未能更新，请稍后重试；已完成的部分已保留。');await refresh();}
            return ok;
        }
        return {refresh,apply,markRead,dispose:()=>{disposed=true;sequence++;clear();}};
    }
    const api={create,createProjection};if(typeof module==='object' && module.exports) module.exports=api;else root.ChatSideThread=api;
})(typeof window!=='undefined'?window:globalThis);
