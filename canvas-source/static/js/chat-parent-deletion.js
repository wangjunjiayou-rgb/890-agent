(function(root){
    'use strict';
    const statuses=new Set(['reserved','partial','unknown','deleted','not_applied']);
    const keyPattern=/^[0-9a-f]{32}$/;
    const count=value=>Number.isSafeInteger(value)&&value>=0;
    function create({api,storage,owner,requestId}){
        const prefix='890-parent-delete:'+encodeURIComponent(owner)+':';
        const key=id=>prefix+encodeURIComponent(id);
        function saved(id){
            const raw=storage.getItem(key(id));
            if(!raw)return null;
            try{const value=JSON.parse(raw);if(keyPattern.test(value.request_id)&&typeof value.revision==='string'&&value.revision)return value;}catch(_){}
            return null;
        }
        const write=(id,value)=>storage.setItem(key(id),JSON.stringify({request_id:value.request_id,revision:value.revision}));
        function clear(id,request){if(saved(id)?.request_id===request)storage.removeItem(key(id));}
        async function capable(){
            const client=api();
            if(!client)throw Error('无法连接工作台，暂时无法核对聊天。');
            const status=client.status||await client.refresh();
            return status?.capabilities?.conversation_delete_attachments===true;
        }
        function path(id){return '/conversations/'+encodeURIComponent(id)+'/deletion';}
        function verify(record,identity){
            if(!record||record.request_id!==identity.request_id||record.revision!==identity.revision||!statuses.has(record.status)||
               !count(record.completed_count)||!count(record.remaining_count)||!count(record.attachment_count)||!count(record.native_count))throw Error('删除回执与原请求不匹配，请重新核对。');
            return record;
        }
        const lookup=async(id,identity)=>verify(await api().call(path(id)+'/'+identity.request_id),identity);
        async function prepare(id,archiveSnapshot){
            let original=saved(id);
            if(!await capable()){
                if(original)throw Error('当前服务暂时无法核对已有的删除请求。');
                return null;
            }
            let record=null,preview=null;
            if(original){
                try{record=await lookup(id,original);}
                catch(error){if(error.status!==404)throw error;}
                if(archiveSnapshot && record && record.status!=='not_applied' && record.archive_snapshot!==archiveSnapshot)throw Error('已有其他删除请求，请在原入口核对。');
                if(record?.status==='deleted'){clear(id,original.request_id);return {deleted:true};}
                if(record?.status==='not_applied'){clear(id,original.request_id);record=null;original=null;}
            }
            if(!record){
                preview=await api().call(path(id));
                if(preview?.mode==='conversation_only'&&!preview.pending&&preview.attachment_count===0&&preview.native_count===0){
                    if(original)clear(id,original.request_id);return null;
                }
                if(preview?.mode!=='attachments'||!count(preview.attachment_count)||preview.attachment_count===0||!count(preview.native_count)||typeof preview.revision!=='string'||!preview.revision)throw Error('未能核对关联侧聊，无法开始删除。');
                if(preview.pending){
                    if(archiveSnapshot && preview.pending.archive_snapshot!==archiveSnapshot)throw Error('已有其他删除请求，请在原入口核对。');
                    const identity={request_id:preview.pending.request_id,revision:preview.revision};
                    if(!keyPattern.test(identity.request_id))throw Error('已有删除请求缺少有效编号。');
                    record=await lookup(id,identity);original=identity;write(id,identity);
                    if(record.status==='deleted'){clear(id,original.request_id);return {deleted:true};}
                }else if(original&&original.revision!==preview.revision){
                    clear(id,original.request_id);original=null;
                }
            }
            let uncertain=false;
            function view(){
                const source=record||preview;
                const impact='将永久删除此聊天和关联的 '+source.attachment_count+' 个侧聊，以及这些侧聊及其子代理的 '+source.native_count+' 条原生线程历史。此操作无法撤销。';
                const progress=record?' 已完成 '+record.completed_count+' 项，剩余 '+record.remaining_count+' 项。':'';
                if(record?.status==='not_applied')return {message:'上次操作未执行。请重新查看删除范围并确认。',confirmText:'重新核对'};
                if(uncertain||record?.status==='unknown')return {message:impact+progress+' 上次请求的结果待核对。',confirmText:'核对删除结果'};
                return {message:impact+progress,confirmText:record?'继续删除':'删除会话和侧聊'};
            }
            async function confirm(current){
                if(!current())return {close:true};
                if(record?.status==='not_applied'){clear(id,original.request_id);return {recheck:true};}
                const other=saved(id);
                if(other&&other.request_id!==original?.request_id)return {recheck:true};
                if(original){
                    const checking=uncertain||record?.status==='unknown',prior=record;
                    let found;
                    try{found=await lookup(id,original);}
                    catch(error){if(error.status!==404||prior)throw error;}
                    if(!current())return {close:true};
                    if(found){
                        record=found;uncertain=false;
                        if(record.status==='deleted'){clear(id,original.request_id);return {deleted:true};}
                        if(record.status==='not_applied'||checking||record.status==='unknown')return {view:view()};
                    }else if(checking){uncertain=false;return {view:view()};}
                }else{
                    original={request_id:requestId(),revision:preview.revision};write(id,original);
                }
                if(!current())return {close:true};
                uncertain=true;
                try{
                    record=verify(await api().call(path(id),{method:'POST',refreshToken:false,body:{...original,confirmed:true,...(archiveSnapshot?{archive_snapshot:archiveSnapshot}:{})}}),original);
                }catch(error){
                    if(error.status===409){
                        try{record=await lookup(id,original);}
                        catch(readError){if(readError.status===404){clear(id,original.request_id);return {recheck:true};}throw readError;}
                    }else throw error;
                }
                uncertain=false;
                if(record.status==='deleted'){clear(id,original.request_id);return {deleted:true};}
                return {view:view()};
            }
            return {attachments:true,view,confirm};
        }
        async function recover(){
            const ids=[];
            for(let i=0;i<storage.length;i++){const k=storage.key(i);if(k?.startsWith(prefix))try{ids.push(decodeURIComponent(k.slice(prefix.length)));}catch(_){}}
            if(!ids.length||!await capable())return [];
            return Promise.all(ids.map(async id=>{
                const entry=saved(id);if(!entry)return null;
                try{
                    const record=await lookup(id,entry);
                    if(record.status==='deleted'||record.status==='not_applied')clear(id,entry.request_id);
                    return {id,status:record.status};
                }catch(_){return {id,status:'unknown'};}
            }));
        }
        return {prepare,recover};
    }
    async function confirmBatch(items,{prepare,confirm,current,returnFocus,deleted}){
        const pending=new Map(items.map(({id,title})=>[id,{id,title:title || '新聊天',target:null,error:''}]));
        let attempted=false,removed=0;
        const done=id=>{pending.delete(id);deleted.push(id);};
        async function inspect(entry){
            try{
                entry.target=await prepare(entry.id);
                if(!current())return;
                entry.error='';
                if(entry.target.deleted)done(entry.id);
            }catch(error){entry.error=error.message || '暂时无法核对删除范围。';}
        }
        function view(){
            const lines=['将永久删除所选的 '+pending.size+' 个聊天及其聊天记录。此操作无法撤销。'];
            if(attempted)lines.push('已完成 '+deleted.length+' 项，剩余 '+pending.size+' 项。');
            for(const entry of pending.values()){
                const impact=entry.target?.impact();
                if(impact || entry.error)lines.push('• '+entry.title+'：'+[impact,entry.error].filter(Boolean).join(' '));
            }
            return {title:'删除 '+pending.size+' 个聊天？',message:lines.join('\n'),confirmText:attempted?'重试删除':'删除'};
        }
        for(const entry of pending.values()){
            if(!current())return 0;
            await inspect(entry);
        }
        if(!current()||!pending.size)return 0;
        await confirm({...view(),returnFocus,batchDelete:true,onConfirm:async update=>{
            attempted=true;
            for(const entry of pending.values()){
                if(!current())return false;
                if(!entry.target){
                    await inspect(entry); // A newly available impact must be confirmed before writing.
                    continue;
                }
                try{
                    const result=await entry.target.remove();
                    if(result===true){done(entry.id);removed++;}
                    else entry.error='请核对当前范围后重试。';
                }catch(error){entry.error=error.message || '删除结果暂未确认。';}
            }
            if(!current())return false;
            if(!pending.size)return true;
            update(view());
        }});
        return removed;
    }
    const api={create,confirmBatch};root.ChatParentDeletion=api;
    if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof window==='undefined'?globalThis:window);
