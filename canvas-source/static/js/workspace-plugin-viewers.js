(function(root) {
    'use strict';
    function fileMatches(path,viewers) {
        const name=path.split('/').pop().toLowerCase();
        const matches=[];
        for(const viewer of viewers) {
            const suffix=(viewer.extensions || []).filter(ext=>typeof ext==='string' && ext.startsWith('.') && name.endsWith(ext.toLowerCase())).sort((a,b)=>b.length-a.length)[0];
            if(suffix)matches.push({viewer,key:suffix.toLowerCase(),name});
        }
        return matches.sort((a,b)=>b.key.length-a.key.length);
    }
    const sameTool=(value,viewer)=>Array.isArray(value) && value[0]===viewer.server_id && value[1]===viewer.tool_name;
    function selectedFile(matches,extensions) {
        const name=matches[0]?.name || '';
        for(let dot=name.indexOf('.');dot!==-1;dot=name.indexOf('.',dot+1)) {
            const chosen=extensions[name.slice(dot)];
            if(chosen==='default')return null;
            const match=matches.find(row=>sameTool(chosen,row.viewer));
            if(match)return match;
        }
        return matches[0] || null;
    }
    function urlMatches(url,viewers) {
        if(!['http:','https:'].includes(url.protocol) || url.username || url.password || !root.URLPattern)return [];
        const matches=[];
        for(const viewer of viewers) {
            const pattern=(viewer.patterns || []).find(value=>{try{return new root.URLPattern(value).test(url.href);}catch(_){return false;}});
            if(pattern)matches.push({viewer,pattern});
        }
        return matches;
    }
    function preferences(api){return api.call('/mcp/viewers/preferences');}
    function savePreference(api,revision,kind,key,value,configRevision){
        return api.call('/mcp/viewers/preferences',{method:'POST',body:{revision,kind,key,value,...(configRevision!==undefined?{config_revision:configRevision}:{})},refreshToken:false});
    }
    function create({api,getContext,show,document:doc=root.document}) {
        let cached=null,prompt=null;
        const contextKey=c=>c && JSON.stringify([c.owner,c.host,c.scope.project_id,c.scope.conversation_id,c.navigation]);
        const captured=()=>api.status?.capabilities?.mcp_viewers===true && getContext() || null;
        const current=c=>contextKey(c)===contextKey(captured());
        async function discover(c) {
            const settings=await api.call('/mcp/settings');
            if(!current(c))return null;
            const key=JSON.stringify([contextKey(c),settings.revision]);
            if(cached?.key!==key) {
                const servers=settings.servers.filter(row=>row.enabled===true);
                const promise=Promise.allSettled(servers.map(async server=>{
                    const list=await api.call('/mcp/settings/'+encodeURIComponent(server.id)+'/viewers',
                        {method:'POST',body:{revision:settings.revision,scope:c.scope},refreshToken:false});
                    if(list.revision!==settings.revision || list.scope?.project_id!==c.scope.project_id ||
                        (list.scope?.conversation_id || null)!==(c.scope.conversation_id || null) || !list.source_revision)throw Error('查看器来源已变化，请重新打开。');
                    return list.viewers.filter(row=>row.server_id===server.id).map(row=>({...row,source_revision:list.source_revision}));
                })).then(results=>{
                    const failed=results.find(row=>row.status==='rejected');
                    if(failed && cached?.key===key)cached=null;
                    if(failed && results.every(row=>row.status==='rejected'))throw failed.reason;
                    return results.flatMap(row=>row.status==='fulfilled'?row.value:[]);
                });
                cached={key,promise};
                promise.catch(()=>{if(cached?.promise===promise)cached=null;});
            }
            return {viewers:await cached.promise,configRevision:settings.revision};
        }
        async function catalog(c) {
            if(!c)return null;
            const [list,prefs]=await Promise.all([discover(c),preferences(api)]);
            return current(c) && list ? {...list,prefs} : null;
        }
        async function update(data,kind,key,value) {
            const selected=kind==='origin'?value!==null:Array.isArray(value);
            data.prefs=await savePreference(api,data.prefs.revision,kind,key,value,selected?data.configRevision:undefined);
        }
        function present(c,row,target,options) {
            if(!current(c))return false;
            const {viewer}=row;
            show({context:c,viewer,target,...options,current:()=>current(c),
                request:{scope:c.scope,server_id:viewer.server_id,tool_name:viewer.tool_name,source_revision:viewer.source_revision,target}});
            return true;
        }
        async function file(target,{valid,builtin}) {
            const c=captured();let data=await catalog(c);
            if(!valid() || c&&!current(c))return true;
            if(!data)return false;
            let options=fileMatches(target.path,data.viewers);
            const first=selectedFile(options,data.prefs.extensions);
            if(!first)return false;
            function open(row) {
                return present(c,row,target,{label:target.path.split('/').pop(),builtin,options,choose:async choice=>{
                    if(!current(c))return;
                    const key=options[0]?.key || first.key;
                    try{await update(data,'extension',key,choice?[choice.viewer.server_id,choice.viewer.tool_name]:'default');}
                    catch(error){
                        if(error.status!==409)throw error;
                        const latest=await catalog(c);if(!latest)return;
                        data=latest;options=fileMatches(target.path,latest.viewers);
                        return {options,message:'查看器选项已更新，请重新选择。'};
                    }
                    if(current(c)){if(choice)open(choice);else await builtin();}
                }});
            }
            return open(first);
        }
        function cancelPrompt(){
            const active=prompt;if(!active)return;
            prompt=null;active.close();active.remove();
        }
        function allowUrl(c,url,row,data,launch,builtin,reconfirm) {
            cancelPrompt();
            const dialog=doc.createElement('dialog');prompt=dialog;dialog.className='mcp-app-dialog';
            const title=doc.createElement('h2');title.textContent='允许此查看器打开这个来源？';
            dialog.setAttribute('aria-label',title.textContent);
            const text=doc.createElement('p');text.textContent=row.viewer.title+'（'+row.viewer.server_id+'）将收到你打开的链接。允许后，此选择用于 '+url.origin+'。';
            const actions=doc.createElement('div');actions.className='mcp-app-dialog-actions';
            const fallback=doc.createElement('button');fallback.type='button';fallback.textContent='使用内置浏览器';
            const permit=doc.createElement('button');permit.type='button';permit.textContent='允许并打开';
            const error=doc.createElement('p');error.setAttribute('role','status');
            fallback.addEventListener('click',()=>{if(prompt===dialog && current(c)){cancelPrompt();builtin();}});
            permit.addEventListener('click',async()=>{
                if(permit.disabled || prompt!==dialog || !current(c))return;
                permit.disabled=true;
                try{
                    await update(data,'origin',url.origin,row.viewer.server_id);
                    if(prompt===dialog && current(c)){cancelPrompt();launch();}
                }catch(e){
                    if(e.status===409 && prompt===dialog){
                        try{
                            const latest=await catalog(c);
                            if(prompt===dialog && current(c)){cancelPrompt();reconfirm(latest);}
                            return;
                        }catch(readError){e=readError;}
                    }
                    if(prompt===dialog){error.textContent=e.message;permit.disabled=false;}
                }
            });
            dialog.addEventListener('cancel',e=>{e.preventDefault();if(prompt===dialog){cancelPrompt();if(current(c))builtin();}});
            actions.append(fallback,permit);dialog.append(title,text,error,actions);doc.body.append(dialog);dialog.showModal();fallback.focus();
        }
        async function links(){
            const c=captured(),data=await catalog(c);
            if(!data)return null;
            return (value,builtin,valid=()=>true)=>{
                if(!valid() || !current(c))return false;
                const url=new URL(value);
                if(!['http:','https:'].includes(url.protocol) || url.username || url.password)return false;
                const fallback=()=>{if(valid() && current(c))builtin();};
                function route(latest,reconfirm=false){
                    if(!latest || !valid() || !current(c))return;
                    const matches=urlMatches(url,latest.viewers),saved=latest.prefs.origins[url.origin];
                    const row=saved?matches.find(item=>item.viewer.server_id===saved):matches[0];
                    if(!row){fallback();return;}
                    const launch=()=>{if(valid())present(c,row,{type:'deepLink',url:url.href,pattern:row.pattern},{label:url.hostname,builtin});};
                    if(saved && !reconfirm)launch();else allowUrl(c,url,row,latest,launch,fallback,fresh=>route(fresh,true));
                }
                if(data.prefs.origins[url.origin]){
                    // Settings may have revoked the origin or disabled the service while this document remained open.
                    catalog(c).then(route).catch(fallback);
                }else if(urlMatches(url,data.viewers).length)route(data);
                else return false;
                return true;
            };
        }
        return {file,links,cancel:cancelPrompt};
    }
    const api={create,fileMatches,selectedFile,urlMatches,preferences,savePreference};
    root.WorkspacePluginViewers=api;
    if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
