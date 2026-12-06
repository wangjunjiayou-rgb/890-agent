(function(root){
    'use strict';
    const fields=['kind','host_id','scope_id','scope_epoch','root_id','root'];
    const fileFields=['kind','host_id','scope_id','scope_epoch','absolute_path','name'];
    const scopeFields=value=>value?.kind==='direct-file'?fileFields:fields;
    const copy=value=>Object.fromEntries(scopeFields(value).map(key=>[key,value[key]]));
    const identity=value=>value?.owner?JSON.stringify([value.owner,value.navigation,value.conversationId||null,value.projectId||null,value.root||null]):null;
    function create({context,api,session=()=>root.StudioSession,random=()=>root.crypto.randomUUID(),onInvalidate=()=>{}}){
        let view=null,generation=0,direct=null;const scopes=new Map(),picks=new Map();
        const current=record=>record===view && record.key===identity(context()) && record.api===api();
        const body=record=>({client_scope:record.client,scope_epoch:record.epoch});
        function retire(){
            const old=view;view=null;generation++;
            direct?.cancel();direct=null;
            for(const pick of picks.values()){pick.controller.abort();pick.api.call('/file-scopes/picks/'+encodeURIComponent(pick.id),{method:'DELETE',refreshToken:false,body:pick.body}).catch(()=>{});}picks.clear();
            const prior=[...scopes.values()];scopes.clear();for(const item of prior)onInvalidate(copy(item.scope));
            if(old?.epoch)old.api.call('/file-scopes/revoke-view',{method:'POST',refreshToken:false,body:body(old),keepalive:true}).catch(()=>{});
        }
        function sync(){if(view&&!current(view))retire();}
        async function ensure(){
            sync();const owner=context(),key=identity(owner),client=session(),backend=api();
            if(!key || backend?.status?.capabilities?.selected_folder_files!==true)throw new Error('此页面暂不支持选择文件夹。');
            await client?.ready;
            if(!client?.identityOwned || !client.clientId || !client.pageId || key!==identity(context()) || backend!==api())throw new Error('文件视图身份已变化，请重新打开。');
            if(view&&current(view))return view.ready;
            const record={key,api:backend,client:{client_id:client.clientId,page_id:client.pageId,view_id:random()},epoch:null,generation:++generation};view=record;
            record.ready=(async()=>{const result=await backend.call('/file-scopes/status');
                if(!current(record))throw new Error('文件视图身份已变化，请重新打开。');
                if(result?.host_id!=='local'||!/^[a-f0-9]{32}$/.test(result.scope_epoch))throw new Error('临时文件范围无效。');
                record.epoch=result.scope_epoch;return record;
            })();
            try{return await record.ready;}catch(error){if(view===record)view=null;throw error;}
        }
        async function fresh(signal){
            let record=await ensure();if(signal?.aborted)return null;
            const status=await record.api.call('/file-scopes/status');
            if(!current(record)||signal?.aborted)return null;
            if(status?.host_id!=='local'||!/^[a-f0-9]{32}$/.test(status.scope_epoch))throw new Error('临时文件范围无效。');
            if(status.scope_epoch!==record.epoch){retire();record=await ensure();if(signal?.aborted)return null;}
            return record;
        }
        function validate(value,record){
            if(value?.kind!=='selected-folder'||value.host_id!=='local'||value.scope_epoch!==record.epoch||!/^[A-Za-z0-9_-]{32}$/.test(value.scope_id)||!/^[a-f0-9]{64}$/.test(value.root_id)||typeof value.root!=='string'||!value.root)throw new Error('临时文件范围无效。');
            return copy(value);
        }
        function live(scope){sync();const item=scopes.get(scope?.scope_id);return Boolean(item&&current(item.view)&&scopeFields(item.scope).every(key=>item.scope[key]===scope[key]));}
        function retain(scope,key){if(!live(scope))throw new Error('所选文件夹授权已失效，草稿已保留，请重新选择同一文件夹。');scopes.get(scope.scope_id).references.add(key);}
        function release(scope,key){const item=scopes.get(scope?.scope_id);if(!item)return;item.references.delete(key);if(item.references.size)return;scopes.delete(scope.scope_id);item.view.api.call('/file-scopes/'+(item.scope.kind==='direct-file'?'direct/files/':'')+encodeURIComponent(scope.scope_id),{method:'DELETE',refreshToken:false,body:body(item.view)}).catch(()=>{});}
        async function pick({initial,signal}={}){
            const record=await fresh(signal);if(!record)return null;
            const id=random(),controller=new AbortController(),payload={...body(record),request_id:id,...(initial?{initial}:{})};
            const pending={id,api:record.api,body:body(record),controller};picks.set(id,pending);
            const cancel=()=>{controller.abort();record.api.call('/file-scopes/picks/'+encodeURIComponent(id),{method:'DELETE',refreshToken:false,body:body(record)}).catch(()=>{});};
            signal?.addEventListener('abort',cancel,{once:true});
            try{
                const result=await record.api.call('/file-scopes/pick',{method:'POST',refreshToken:false,body:payload,signal:controller.signal});
                if(!current(record)||signal?.aborted||controller.signal.aborted){if(result?.scope_id)record.api.call('/file-scopes/'+encodeURIComponent(result.scope_id),{method:'DELETE',refreshToken:false,body:body(record)}).catch(()=>{});return null;}
                if(result?.cancelled===true){if(result.scope_epoch!==record.epoch)throw new Error('临时文件范围无效。');return null;}
                const scope=validate(result,record);scopes.set(scope.scope_id,{scope,view:record,references:new Set()});return scope;
            }catch(error){cancel();throw error;
            }finally{picks.delete(id);signal?.removeEventListener('abort',cancel);}
        }
        async function directLookup({scope,query,signal}){
            const record=await fresh(signal);if(!record)return null;
            if(record.api.status?.capabilities?.direct_path_files!==true || identity(scope)!==record.key)throw new Error('路径查询范围已变化，请重新打开。');
            let context;
            if(scope.picked){if(!live(scope.picked))throw new Error('所选文件夹授权已失效，请重新选择。');context={kind:'selected-folder',scope_id:scope.picked.scope_id};}
            else{if(!scope.projectId || typeof scope.roots_revision!=='string' || !scope.roots_revision)throw new Error('请先选择文件夹，再查询路径。');context={kind:'project',project_id:scope.projectId,expected_roots_revision:scope.roots_revision};}
            direct?.cancel();
            const id=random(),controller=new AbortController(),auth=body(record);let cancelled=false;
            const cancel=()=>{if(cancelled || pending.handedOff)return;cancelled=true;controller.abort();signal?.removeEventListener('abort',cancel);record.api.call('/file-scopes/direct/lookups/'+encodeURIComponent(id),{method:'DELETE',refreshToken:false,body:auth,keepalive:true}).catch(()=>{});};
            const pending={id,record,auth,controller,cancel,signal,item:null,scope};direct=pending;signal?.addEventListener('abort',cancel,{once:true});
            try{
                const result=await record.api.call('/file-scopes/direct/lookup',{method:'POST',refreshToken:false,body:{...auth,request_id:id,input:query,context},signal:controller.signal});
                if(direct!==pending || !current(record) || signal?.aborted || controller.signal.aborted){cancel();return null;}
                if(result?.mode!=='direct' || result.host_id!=='local' || result.scope_epoch!==record.epoch || result.query!==query || result.request_id!==id || !Object.hasOwn(result,'item') || result.item!==null && (typeof result.item?.lookup_id!=='string' || !result.item.lookup_id))throw new Error('路径查询回执不匹配，请重试。');
                pending.item=result.item;return result;
            }catch(error){cancel();if(direct===pending)direct=null;throw error;}
        }
        async function directAccept({item,signal}){
            const pending=direct;
            if(!pending || pending.accepting || !current(pending.record) || pending.controller.signal.aborted || pending.item?.lookup_id!==item?.lookup_id || signal?.aborted)throw new Error('路径查询已过期，请重新搜索。');
            pending.accepting=true;const controller=new AbortController(),cancel=()=>{controller.abort();pending.cancel();};signal?.addEventListener('abort',cancel,{once:true});
            try{
                const result=await pending.record.api.call('/file-scopes/direct/accept',{method:'POST',refreshToken:false,body:{...pending.auth,lookup_id:item.lookup_id},signal:controller.signal});
                if(direct!==pending || !current(pending.record) || signal?.aborted || controller.signal.aborted){cancel();return null;}
                const selected=result?.selection;
                if(!selected || selected.host_id!=='local' || selected.absolute_path!==pending.item.absolute_path || selected.entry_kind!==pending.item.kind)throw new Error('路径选择回执不匹配，请重新搜索。');
                if(selected.kind!=='direct-file' && (typeof selected.path!=='string' || selected.path.startsWith('/') || /[\\:]/.test(selected.path) || selected.path.split('/').some(part=>part==='..'||part==='.') || !selected.path && selected.entry_kind!=='directory'))throw new Error('路径选择结果无效。');
                if(selected.kind==='project'){
                    if(pending.scope.picked || selected.project_id!==pending.scope.projectId || selected.roots_revision!==pending.scope.roots_revision || !pending.scope.roots?.some(root=>root.root_id===selected.root_id && root.path===selected.root))throw new Error('项目目录范围已变化，请重新搜索。');
                }else{
                    let scope;
                    if(selected.kind==='selected-folder'){
                        scope=validate(selected,pending.record);
                        if(pending.scope.picked)verify(scope,pending.scope.picked);
                        else if(selected.origin!=='direct-directory' || selected.entry_kind!=='directory' || selected.path!=='')throw new Error('文件夹选择回执不匹配。');
                    }else if(selected.kind==='direct-file'){
                        if(pending.scope.picked || selected.scope_epoch!==pending.record.epoch || !/^[A-Za-z0-9_-]{32}$/.test(selected.scope_id) || selected.entry_kind!=='file' || typeof selected.name!=='string' || !selected.name || /[\\/]/.test(selected.name) || Object.hasOwn(selected,'root') || Object.hasOwn(selected,'project_id'))throw new Error('精确文件范围无效。');scope=copy(selected);
                    }else throw new Error('路径选择类型无效。');
                    const existing=scopes.get(scope.scope_id);if(existing)verify(scope,existing.scope);else scopes.set(scope.scope_id,{scope,view:pending.record,references:new Set()});
                }
                pending.handedOff=true;pending.signal?.removeEventListener('abort',pending.cancel);direct=null;return selected;
            }catch(error){cancel();if(direct===pending)direct=null;throw error;
            }finally{pending.accepting=false;signal?.removeEventListener('abort',cancel);}
        }
        function verify(value,scope){if(!scopeFields(scope).every(key=>value?.[key]===scope[key]))throw new Error('文件范围回执不匹配，草稿已保留。');return value;}
        function authorization(scope){if(!live(scope))throw new Error('所选文件夹授权已失效，草稿已保留，请重新选择同一文件夹。');return body(scopes.get(scope.scope_id).view);}
        function fromSource(source){const item=scopes.get(source?.scope_id);if(!item||source.scope_epoch!==item.scope.scope_epoch||!live(item.scope)||['client_id','page_id','view_id'].some(key=>source.client_scope?.[key]!==item.view.client[key]))throw new Error('预览来源授权已失效，请重新选择文件夹。');return copy(item.scope);}
        async function targetRequest(scope,path,options={}){
            if(scope?.kind!=='selected-folder')throw new Error('语言目标来源类型无效。');
            const auth=authorization(scope),record=scopes.get(scope.scope_id).view;
            if(!/^\/language\/target\/(read|save|open|capabilities|locations|hover|document|document-update)$/.test(path)||typeof options.body?.target!=='string')throw new Error('语言目标操作无效。');
            const result=await record.api.call('/file-scopes'+path,{...options,method:'POST',body:{...options.body,...auth}});
            if(options.raw)return result;verify(result,scope);if(!live(scope)&&result.applied!==true)throw new Error('文件视图已变化。');return result;
        }
        async function request(scope,path,options={}){
            if(scope?.kind!=='selected-folder')throw new Error('文件夹来源类型无效。');
            if(!live(scope))throw new Error('所选文件夹授权已失效，草稿已保留，请重新选择同一文件夹。');
            const record=scopes.get(scope.scope_id).view,prefix='/file-scopes/'+encodeURIComponent(scope.scope_id)+'/workspace';
            const method=options.method||'GET';let url=prefix+path,args={...options};
            if(method==='GET')url+=(path.includes('?')?'&':'?')+new URLSearchParams({...record.client,scope_epoch:record.epoch});
            else args.body={...options.body,...body(record)};
            const result=await record.api.call(url,args);
            if(options.raw)return result;
            verify(result,scope);
            // A completed write retains its real applied receipt, even if the scope was revoked during it.
            if(!live(scope)&&result?.applied!==true)throw new Error('文件视图已变化。');
            return result;
        }
        async function directFileRequest(scope,path,options={}){
            if(scope?.kind!=='direct-file' || !/^\/(file|download|reference|open-targets|open-with|open)$/.test(path) || Object.hasOwn(options.body || {},'path'))throw new Error('精确文件操作无效。');
            const auth=authorization(scope),record=scopes.get(scope.scope_id).view,method=options.method || 'GET';let url='/file-scopes/files/'+encodeURIComponent(scope.scope_id)+path,args={...options};
            if(method==='GET')url+='?'+new URLSearchParams({...record.client,scope_epoch:record.epoch});else args.body={...options.body,...auth};
            const result=await record.api.call(url,args);if(options.raw)return result;verify(result,scope);if(!live(scope)&&result.applied!==true)throw new Error('文件视图已变化。');return result;
        }
        async function directAncestors(scope){
            const auth=authorization(scope),record=scopes.get(scope.scope_id).view;
            if(scope.kind!=='direct-file')throw new Error('精确文件来源无效。');
            const result=await record.api.call('/file-scopes/direct/files/'+encodeURIComponent(scope.scope_id)+'/ancestors',{method:'POST',body:auth});
            if(!live(scope) || result?.host_id!==scope.host_id || result.scope_id!==scope.scope_id || result.scope_epoch!==scope.scope_epoch || !Array.isArray(result?.items) || result.items.some(item=>typeof item.label!=='string' || typeof item.absolute_path!=='string' || typeof item.available!=='boolean' || item.available && (typeof item.ancestor_id!=='string' || !item.ancestor_id)))throw new Error('文件所在目录已变化，请重新打开。');
            scopes.get(scope.scope_id).ancestors=result.items;return result;
        }
        async function directLanguageRequest(scope,path,options={}){
            if(scope?.kind!=='direct-file'||!/^\/language\/(?:target\/)?(capabilities|locations|read|save|open|hover|document|document-update)$/.test(path)||Object.hasOwn(options.body || {},'path'))throw new Error('精确文件语言操作无效。');
            const auth=authorization(scope),record=scopes.get(scope.scope_id).view,target=path.includes('/target/'),token=options.body?.target;
            if(target&&(typeof token!=='string'||!/^[A-Za-z0-9_-]{32,80}$/.test(token))||!target&&token!==undefined)throw new Error('语言目标身份无效。');
            const value=await record.api.call('/file-scopes/files/'+encodeURIComponent(scope.scope_id)+path,{...options,method:'POST',body:{...options.body,...auth}});
            if(options.raw)return value;
            if(!['kind','host_id','scope_id','scope_epoch'].every(key=>value?.[key]===scope[key])||target&&/(read|save|open)$/.test(path)&&value.target!==token)throw new Error('语言目标回执不匹配，草稿已保留。');
            if(!live(scope)&&value.applied!==true)throw new Error('文件视图已变化。');
            if(!target)verify(value,scope);
            return {...value,...copy(scope),...(target?{target:token,target_absolute_path:value.displayPath || value.absolute_path}:{}),...(Array.isArray(value.locations)?{locations:value.locations.map(item=>{if(!/^[A-Za-z0-9_-]{32,80}$/.test(item.target))throw new Error('语言定义目标回执无效。');return {...item,...copy(scope),target_absolute_path:item.displayPath};})}:{})};
        }
        async function directBlameRequest(scope,path,options={}){
            if(scope?.kind!=='direct-file'||scope.target||!/^\/blame(?:\/events)?$/.test(path)||Object.keys(options.body||{}).some(key=>!['revision','refresh'].includes(key)))throw new Error('精确文件 Git 查询无效。');
            const auth=authorization(scope),record=scopes.get(scope.scope_id).view,result=await record.api.call('/file-scopes/files/'+encodeURIComponent(scope.scope_id)+path,{...options,method:'POST',body:{...options.body,...auth}});
            if(options.raw)return result;verify(result,scope);if(!live(scope))throw new Error('文件视图已变化。');return {...result,path:scope.name};
        }
        async function directFollow(scope,renderId,href,{signal}={}){
            const auth=authorization(scope),record=scopes.get(scope.scope_id).view;
            if(scope.kind!=='direct-file'||!/^[A-Za-z0-9_-]{16,100}$/.test(renderId)||!/^https:\/\/890-preview-link\.invalid\/[A-Za-z0-9_-]{16,100}$/.test(href))throw new Error('HTML 链接身份无效。');
            const result=await record.api.call('/file-scopes/files/'+encodeURIComponent(scope.scope_id)+'/html-renders/'+encodeURIComponent(renderId)+'/follow',{method:'POST',signal,body:{...auth,href}}),selection=result?.selection;
            try{
                if(!live(scope)||!current(record)||signal?.aborted)throw new Error('预览文件视图已变化。');
                if(!selection||selection.host_id!=='local'||selection.entry_kind!=='file'||typeof selection.absolute_path!=='string'||!selection.absolute_path)throw new Error('HTML 链接选择回执不匹配。');
                if(selection.kind==='direct-file'){
                    if(selection.scope_epoch!==record.epoch||!/^[A-Za-z0-9_-]{32}$/.test(selection.scope_id)||typeof selection.name!=='string'||!selection.name||/[\\/]/.test(selection.name)||Object.hasOwn(selection,'root')||Object.hasOwn(selection,'project_id'))throw new Error('HTML 精确文件回执无效。');
                    const next=copy(selection),existing=scopes.get(next.scope_id);if(existing)verify(next,existing.scope);else scopes.set(next.scope_id,{scope:next,view:record,references:new Set()});
                }else if(selection.kind!=='project'||typeof selection.project_id!=='string'||!selection.project_id||!/^[a-f0-9]{64}$/.test(selection.root_id)||typeof selection.roots_revision!=='string'||!selection.roots_revision||typeof selection.path!=='string'||!selection.path||/^[\\/]|[:\0]/.test(selection.path)||selection.path.replace(/\\/g,'/').split('/').some(part=>part==='..'||part==='.'))throw new Error('HTML 项目文件回执无效。');
                return result;
            }catch(error){if(selection?.kind==='direct-file'&&selection.scope_id&&!scopes.has(selection.scope_id))record.api.call('/file-scopes/direct/files/'+encodeURIComponent(selection.scope_id),{method:'DELETE',refreshToken:false,body:auth}).catch(()=>{});throw error;}
        }
        async function markdownFileRequest(operation,payload,{signal,isCurrent=()=>true}={}){
            if(!['info','action','download'].includes(operation))throw new Error('不支持的 Markdown 文件动作。');
            const record=await fresh(signal);if(!record || !isCurrent())throw new Error('Markdown 文件视图已变化。');
            if(record.api.status?.capabilities?.markdown_file_link_actions!==true)throw new Error('此服务暂不支持 Markdown 文件动作。');
            const request=JSON.parse(JSON.stringify(payload)),source=request.source,ownerContext={...context()};
            if(source?.kind==='project'){
                if(source.project_id!==ownerContext.projectId)throw new Error('Markdown 项目范围已变化。');
            }else if(!['selected-folder','direct-file'].includes(source?.kind) || fromSource(source).kind!==source.kind)throw new Error('Markdown 文件授权已失效。');
            const fields=['conversation_id','source','reference','revision'];
            if(operation!=='info')fields.push('target_stamp');
            if(operation==='action'){
                if(!['external-primary','open-with','reveal','copy-path','copy-contents'].includes(request.action))throw new Error('不支持的 Markdown 文件动作。');
                fields.push('action');if(request.action==='open-with'){fields.push('target_id');if(Object.hasOwn(request,'target_revision'))fields.push('target_revision');}
            }
            if(Object.keys(request).length!==fields.length || fields.some(key=>!Object.hasOwn(request,key)) || operation!=='info'&&!/^[a-f0-9]{64}$/.test(request.target_stamp))throw new Error('Markdown 文件动作参数无效。');
            const result=await record.api.call('/file-markdown/link-'+operation,{method:'POST',refreshToken:false,raw:operation==='download',signal,body:{...request,view:body(record)}});
            const valid=()=>current(record)&&!signal?.aborted&&isCurrent();
            if(operation==='download'){
                if(!valid() || result.headers?.get('X-Markdown-Source-Revision')!==request.revision || result.headers?.get('X-Markdown-Target-Stamp')!==request.target_stamp){try{await result.body?.cancel();}catch(_){}throw new Error('Markdown 下载来源已变化。');}
                return result;
            }
            if(result?.reference!==request.reference || result.source_revision!==request.revision || !/^[a-f0-9]{64}$/.test(result.target_stamp) || operation!=='info'&&result.target_stamp!==request.target_stamp)throw new Error('Markdown 文件动作回执不匹配。');
            if(operation==='info'){
                if(!valid())throw new Error('Markdown 文件视图已变化。');
                if(!['file','directory'].includes(result.kind) || typeof result.resolved_path!=='string' || !result.resolved_path || typeof result.name!=='string' || !result.name || !Array.isArray(result.targets) || result.targets.some(target=>!target || typeof target.id!=='string' || !target.id || typeof target.label!=='string' || !target.label) || !result.capabilities || ['open_with','external_primary','reveal','copy_path','copy_contents','download'].some(key=>typeof result.capabilities[key]!=='boolean'))throw new Error('Markdown 文件菜单回执无效。');
                return result;
            }
            if(result.action!==request.action || typeof result.scope_current!=='boolean')throw new Error('Markdown 文件动作回执不匹配。');
            if(request.action.startsWith('copy-')){
                if(result.state!=='ready' || result.applied!==false || result.scope_current!==true || typeof result.text!=='string' || !valid())throw new Error('Markdown 复制来源已变化。');
            }else if(!['requested','completed','failed'].includes(result.state) || result.applied!==true || typeof result.target_id!=='string' || request.action==='open-with'&&result.target_id!==request.target_id)throw new Error('Markdown 打开结果未确认，请核对实际应用状态，不要重复打开。');
            return result;
        }
        async function markdownLink(payload,{signal,isCurrent=()=>true}={}){
            const record=await fresh(signal);if(!record || !isCurrent())throw new Error('Markdown 文件视图已变化。');
            if(record.api.status?.capabilities?.markdown_file_links!==true)throw new Error('此服务暂不支持 Markdown 文件链接。');
            const request=JSON.parse(JSON.stringify(payload)),source=request.source,ownerContext={...context()};
            if(source?.kind==='project'){
                if(source.project_id!==ownerContext.projectId)throw new Error('Markdown 项目范围已变化。');
            }else if(!['selected-folder','direct-file'].includes(source?.kind) || fromSource(source).kind!==source.kind)throw new Error('Markdown 文件授权已失效。');
            const result=await record.api.call('/file-markdown/open-link',{method:'POST',refreshToken:false,signal,body:{...request,view:body(record)}}),selection=result?.selection;
            try{
                if(result?.reference!==request.reference || result.source_revision!==request.revision || typeof result.scope_current!=='boolean')throw new Error('Markdown 链接回执不匹配，请核对实际打开状态。');
                if(result.state!=='preview'){
                    if(!['requested','completed','failed'].includes(result.state) || result.applied!==true || selection)throw new Error('Markdown 打开回执无效，请勿重复打开。');
                    return result;
                }
                if(result.applied!==false || result.scope_current!==true || !request.browser_preview || !current(record) || signal?.aborted || !isCurrent())throw new Error('Markdown 文件视图已变化。');
                if(!selection || selection.host_id!=='local' || selection.entry_kind!=='file' || typeof selection.absolute_path!=='string' || !/\.html?$/i.test(selection.absolute_path))throw new Error('Markdown 预览目标回执无效。');
                if(selection.kind==='direct-file'){
                    if(selection.scope_epoch!==record.epoch || !/^[A-Za-z0-9_-]{32}$/.test(selection.scope_id) || typeof selection.name!=='string' || !selection.name || /[\\/]/.test(selection.name) || Object.hasOwn(selection,'root') || Object.hasOwn(selection,'project_id'))throw new Error('Markdown 精确文件回执无效。');
                    const next=copy(selection),existing=scopes.get(next.scope_id);if(existing)verify(next,existing.scope);else scopes.set(next.scope_id,{scope:next,view:record,references:new Set()});
                }else if(selection.kind==='selected-folder'){
                    const next=validate(selection,record),existing=scopes.get(next.scope_id);if(!existing || existing.view!==record)throw new Error('Markdown 文件夹授权已失效。');verify(next,existing.scope);
                }else if(selection.kind!=='project' || selection.project_id!==ownerContext.projectId || !/^[a-f0-9]{64}$/.test(selection.root_id) || typeof selection.root!=='string' || !selection.root || typeof selection.roots_revision!=='string' || !selection.roots_revision)throw new Error('Markdown 项目目标回执无效。');
                if(selection.kind!=='direct-file' && (typeof selection.path!=='string' || !selection.path || /^[\\/]|[:\0]/.test(selection.path) || selection.path.replace(/\\/g,'/').split('/').some(part=>part==='..'||part==='.')))throw new Error('Markdown 文件路径回执无效。');
                return result;
            }catch(error){
                if(selection?.kind==='direct-file' && /^[A-Za-z0-9_-]{32}$/.test(selection.scope_id) && selection.scope_epoch===record.epoch && !scopes.has(selection.scope_id))record.api.call('/file-scopes/direct/files/'+encodeURIComponent(selection.scope_id),{method:'DELETE',refreshToken:false,body:body(record)}).catch(()=>{});
                throw error;
            }
        }
        async function directAncestor(scope,id){
            const auth=authorization(scope),entry=scopes.get(scope.scope_id),record=entry.view,item=entry.ancestors?.find(value=>value.available && value.ancestor_id===id);
            if(scope.kind!=='direct-file'||!item)throw new Error('文件所在目录已变化，请重新打开。');
            const result=await record.api.call('/file-scopes/direct/files/'+encodeURIComponent(scope.scope_id)+'/ancestor',{method:'POST',body:{...auth,ancestor_id:id}}),selection=result?.selection;
            try{
                if(!live(scope) || !current(record))throw new Error('文件视图已变化。');
                const next=validate(selection,record);
                if(selection.origin!=='direct-ancestor'||selection.path!==''||selection.entry_kind!=='directory'||selection.absolute_path!==item.absolute_path)throw new Error('文件所在目录回执不匹配。');
                const previous=scopes.get(next.scope_id);if(previous)verify(next,previous.scope);else scopes.set(next.scope_id,{scope:next,view:record,references:new Set()});return selection;
            }catch(error){if(selection?.scope_id&&!scopes.has(selection.scope_id))record.api.call('/file-scopes/'+encodeURIComponent(selection.scope_id),{method:'DELETE',refreshToken:false,body:auth}).catch(()=>{});throw error;}
        }
        root.addEventListener?.('pagehide',retire);
        return {ensure,pick,directLookup,directAccept,directFileRequest,directAncestors,directAncestor,directLanguageRequest,directBlameRequest,directFollow,markdownLink,markdownFileRequest,retain,release,live,request,targetRequest,authorization,fromSource,verify,sync,retire,scope:copy,dispose(){retire();root.removeEventListener?.('pagehide',retire);}};
    }
    const api={create,identity,fields,fileFields,scope:copy};if(typeof module==='object'&&module.exports)module.exports=api;else root.ChatSelectedFolders=api;
})(typeof window!=='undefined'?window:globalThis);
