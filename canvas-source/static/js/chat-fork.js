(function(root) {
    'use strict';
    function create({getContext,storage=root.localStorage,newKey=()=>root.crypto.randomUUID(),lockManager=root.navigator?.locks,getWorkspaceOwner=async()=>null,onConfirmed,refresh,open,notify=()=>{},onChange=()=>{}}) {
        const pending=new Set(),capabilities=new Map(),loads=new Map();
        let identity=null,observed='',destroyed=false,serial=0;
        function context() {
            const value=getContext();
            if(destroyed || !value?.available || !value.owner || !value.api?.call)return null;
            if(!identity || identity.owner!==value.owner || identity.api!==value.api) {
                identity={owner:value.owner,api:value.api};capabilities.clear();loads.clear();observed='';
            }
            return {...value};
        }
        const same=scope=>{const value=context();return value && value.owner===scope.owner && value.api===scope.api;};
        const current=scope=>same(scope) && getContext().contextKey===scope.contextKey;
        const key=(scope,id)=>'890:chat-fork:'+encodeURIComponent(scope.owner)+':'+encodeURIComponent(id);
        function read(operationKey,id,messageId) {
            const raw=storage.getItem(operationKey);
            if(raw===null)return null;
            const value=JSON.parse(raw);
            if(!value || value.source!==id || value.source_message_id!==messageId || !/^[A-Za-z0-9_-]{8,100}$/.test(value.operation_id)
                || value.destination!==undefined && (typeof value.destination!=='string' || !value.destination || value.destination===id)
                || value.workspace_owner!==undefined && (typeof value.workspace_owner!=='string' || !value.workspace_owner || value.workspace_owner.length>200))
                throw new Error('分支操作记录无法核对，请保留记录后重试。');
            return value;
        }
        function save(name,value) {
            const raw=JSON.stringify(value);
            storage.setItem(name,raw);
            if(storage.getItem(name)!==raw)throw new Error('分支操作记录未能保存，请稍后重试。');
        }
        function busy(id) {const scope=context();return !!scope && (id ? pending.has(key(scope,id)) : [...pending].some(value=>value.startsWith(key(scope,''))));}
        function peek(id) {return context() && capabilities.get(id) || {available:false};}
        async function capability(id) {
            const scope=context();
            if(!scope || !id)return {available:false};
            const ticket=++serial;loads.set(id,ticket);
            const result=await scope.api.call('/conversations/'+encodeURIComponent(id)+'/fork');
            if(!same(scope) || loads.get(id)!==ticket)return {available:false};
            if(typeof result?.available!=='boolean' || result.available && result.latest!==true)
                throw new Error('聊天分支能力尚未确认，请重试。');
            capabilities.set(id,result);onChange();return result;
        }
        function sync(id,signature='') {
            const scope=context();
            if(!scope || !id)return;
            const value=JSON.stringify([id,signature]);
            if(value===observed)return;
            observed=value;
            const request=capability(id),ticket=loads.get(id);
            request.catch(()=>{if(same(scope) && loads.get(id)===ticket && observed===value){capabilities.delete(id);observed='';onChange();}});
        }
        async function perform(id,{isCurrent,beforeCreate,messageId}={}) {
            const scope=context();
            if(!scope || !id)return false;
            const lockKey=key(scope,id),operationKey=messageId?lockKey+':reply:'+encodeURIComponent(messageId):lockKey,valid=()=>current(scope) && (!isCurrent || isCurrent());
            if(pending.has(lockKey) || !valid())return false;
            pending.add(lockKey);onChange();
            let submitted=false,created=false;
            try {
                if(!lockManager?.request)throw new Error('当前页面无法安全协调分支操作，请在支持的浏览器中重试。');
                return await lockManager.request(lockKey,{ifAvailable:true},async lock=>{
                if(!lock){if(same(scope))notify('另一个页面正在处理此聊天的分支，请稍后重试。');return false;}
                if(!valid())return false;
                const workspaceOwner=await getWorkspaceOwner();
                if(!valid())return false;
                let saved=read(operationKey,id,messageId);
                if(!saved) {
                    if(onConfirmed && !workspaceOwner)throw new Error('页面身份尚未就绪，请刷新后重试。');
                    const available=await capability(id);
                    if(!valid())return false;
                    if(!available.available || messageId && !available.from_message)throw new Error(available.reason || '此聊天暂时无法创建分支。');
                }
                if(beforeCreate && await beforeCreate()===false || !valid())return false;
                if(!saved) {
                    saved={source:id,operation_id:newKey(),...(messageId ? {source_message_id:messageId} : {}),...(workspaceOwner ? {workspace_owner:workspaceOwner} : {})};
                    if(!/^[A-Za-z0-9_-]{8,100}$/.test(saved.operation_id))throw new Error('无法创建分支操作标识。');
                    save(operationKey,saved);
                }
                if(!saved.destination) {
                    submitted=true;
                    const result=await scope.api.call('/conversations/'+encodeURIComponent(id)+'/fork',
                        {method:'POST',body:{idempotency_key:saved.operation_id,...(messageId?{source_message_id:messageId}:{})}});
                    if(result?.operation_id!==saved.operation_id || !['pending','rejected','created'].includes(result.status)
                        || typeof result.conversation_id!=='string' || !result.conversation_id || result.conversation_id===id
                        || !['pending','completed','not_created','unavailable'].includes(result.synchronization?.status))
                        throw new Error('分支创建结果尚未确认。');
                    if(result.status==='rejected' && result.synchronization.status==='not_created') {
                        storage.removeItem(operationKey);
                        if(same(scope))notify(result.message || '创建聊天分支失败');
                        return false;
                    }
                    if(result.status!=='created' || result.synchronization.status!=='completed') {
                        if(same(scope))notify(result.message || '分支同步尚未完成，再次选择将核对同一操作。');
                        return false;
                    }
                    saved={...saved,destination:result.conversation_id};save(operationKey,saved);
                    if(same(scope) && result.sidebar_inheritance?.status==='conflict'
                        && typeof result.sidebar_inheritance.message==='string')notify(typeof result.message==='string' ? result.message : result.sidebar_inheritance.message);
                }
                if(!same(scope))return false;
                created=true;
                const ownsWorkspace=saved.workspace_owner===workspaceOwner && Boolean(workspaceOwner);
                if(onConfirmed && ownsWorkspace) {
                    if(await onConfirmed({operationId:saved.operation_id,sourceId:id,destinationId:saved.destination,owner:scope.owner})===false)
                        throw new Error('聊天分支已创建，工作区暂未恢复；再次选择可重试。');
                    if(!same(scope))return false;
                } else if(onConfirmed)notify(saved.workspace_owner ? '聊天分支已创建，工作区继承记录保留在发起页面。' : '聊天分支已创建，旧记录未登记工作区来源，保留记录供核对。');
                await refresh();
                if(!same(scope))return false;
                if(valid()) {
                    if(await open(saved.destination)===false)throw new Error('聊天分支已创建，暂未打开；再次选择可重新打开。');
                    if(!same(scope))return false;
                } else {
                    const message=root.StudioI18n?.lang?.()==='en' ? 'Branch created. Open it from the sidebar.' : '聊天分支已创建，可在任务列表中打开。';
                    notify(message,'info');return true;
                }
                if(!onConfirmed || ownsWorkspace)storage.removeItem(operationKey);
                return true;
                });
            } catch(error) {
                if(same(scope))notify(created ? error.message || '聊天分支已创建，工作区暂未恢复；再次选择可重试。' : submitted ? '分支结果尚未同步，再次选择将核对同一操作，不会重复创建。' : error.message || '创建聊天分支失败');
                return false;
            } finally {
                pending.delete(lockKey);if(same(scope))onChange();
            }
        }
        return {capability,peek,sync,busy,perform,destroy(){destroyed=true;capabilities.clear();}};
    }
    const api={create};
    if(typeof module==='object' && module.exports)module.exports=api;
    else root.ChatFork=api;
})(typeof window==='object'?window:globalThis);
