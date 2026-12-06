(function(root){
    'use strict';
    function create({api,manager,compiler=()=>root.ChatHtmlDependencies,random=()=>root.crypto.randomUUID()}){
        const prefix=source=>'/file-scopes/files/'+encodeURIComponent(source.scope_id)+'/html-renders';
        const auth=source=>({client_scope:source.client_scope,scope_epoch:source.scope_epoch});
        function same(left,right){return left?.kind==='direct-file'&&right?.kind==='direct-file'&&['scope_id','scope_epoch'].every(key=>left[key]===right[key])&&['client_id','page_id','view_id'].every(key=>left.client_scope?.[key]===right.client_scope?.[key]);}
        async function discard(source){if(source?.kind!=='direct-file'||!source.render_id)return;try{await api.call(prefix(source)+'/'+encodeURIComponent(source.render_id),{method:'DELETE',refreshToken:false,keepalive:true,body:auth(source)});}catch(_){} }
        async function prepare(source,{signal,previousLinks}={}){
            if(source.kind!=='direct-file')return source;
            const folders=manager(),scope=folders.fromSource(source),compile=compiler()?.compile;
            if(scope.kind!=='direct-file'||typeof compile!=='function')throw new Error('HTML 依赖组件尚未就绪。');
            const current=()=>!signal?.aborted&&folders.live(scope);let prepared;
            try{
                if(!current())throw new Error('HTML 文件视图已变化。');
                const start=await api.call(prefix(source),{method:'POST',signal,body:{...auth(source),request_id:random()}});
                if(typeof start?.render_id!=='string'||!/^[A-Za-z0-9_-]{16,100}$/.test(start.render_id))throw new Error('HTML 准备回执无效。');
                prepared={kind:'direct-file',...auth(source),scope_id:scope.scope_id,render_id:start.render_id};
                if(!current()||start.entryPath!==scope.absolute_path||typeof start.contents!=='string'||typeof start.resourceRoot!=='string'||typeof start.revision!=='string')throw new Error('HTML 文件来源已变化。');
                const result=await compile({contents:start.contents,entryPath:start.entryPath,resourceRoot:start.resourceRoot,signal,previousLinks,readResource:async(relative,{signal:resourceSignal}={})=>{
                    if(!current())throw new Error('HTML 文件视图已变化。');
                    const response=await api.call(prefix(source)+'/'+encodeURIComponent(start.render_id)+'/resource',{method:'POST',signal:resourceSignal || signal,body:{...auth(source),relative_path:relative}});
                    if(!current()||typeof response?.contents_base64!=='string'||!Number.isSafeInteger(response.size)||response.size<0)throw new Error('HTML 资源回执无效。');
                    const binary=root.atob(response.contents_base64),bytes=Uint8Array.from(binary,char=>char.charCodeAt(0));if(bytes.length!==response.size)throw new Error('HTML 资源长度不匹配。');return bytes;
                }});
                if(!current())throw new Error('HTML 文件视图已变化。');
                const committed=await api.call(prefix(source)+'/'+encodeURIComponent(start.render_id)+'/commit',{method:'POST',signal,body:{...auth(source),contents:result.contents,links:result.links}});
                if(!current()||!same(committed?.source,prepared)||committed.source.render_id!==prepared.render_id)throw new Error('HTML 提交回执不匹配。');
                return committed.source;
            }catch(error){if(prepared)await discard(prepared);throw error;}
        }
        async function follow(source,href,options={}){const folders=manager(),scope=folders.fromSource(source);return folders.directFollow(scope,source.render_id,href,options);}
        return {prepare,discard,follow};
    }
    const api={create};if(typeof module==='object'&&module.exports)module.exports=api;root.ChatDirectHtml=api;
})(typeof window==='undefined'?globalThis:window);
