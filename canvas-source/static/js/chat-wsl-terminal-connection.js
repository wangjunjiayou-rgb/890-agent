(function(root){
    'use strict';
    function binding(owner,conversation){
        const value=conversation?.wsl_target;
        if(!owner || !conversation?.id || conversation.archived || conversation.local_project || typeof value?.host_id!=='string' || !value.host_id || typeof value?.config_revision!=='string' || !value.config_revision || typeof value?.root!=='string' || !value.root.startsWith('/'))return null;
        return {owner,conversation_id:conversation.id,host_id:value.host_id,config_revision:value.config_revision,root:value.root};
    }
    function same(left,right){
        return Boolean(left && right && ['owner','conversation_id','host_id','config_revision','root'].every(k=>left[k]===right[k]));
    }
    function permissionText(path){
        if(typeof path!=='string' || !/^~\/\.890-wsl-chat\/terminal-[a-f0-9]{64}\.json$/.test(path))throw Error('WSL 终端授权路径无效。');
        return '允许此工作台账户在所选 WSL 用户下交互运行命令，请用该 WSL 用户创建 '+path+'，将文件权限设为 0600，内容填写 {"allow_interactive_shell":true}。';
    }
    function create({current,call,operationId}){
        let catalog=null,pending=null,listRead=0;
        function requireCurrent(scope){if(!same(current(),scope))throw Error('WSL 终端所属聊天或执行主机已变化。');}
        function checkedSession(session,scope,registry){
            if(!session?.id || typeof session.id!=='string' || session.conversation_id!==scope.conversation_id || session.registry_id!==registry)throw Error('WSL 终端会话身份无效。');
            return session;
        }
        async function request(scope,path,options){
            requireCurrent(scope);
            const prefix='/conversations/'+encodeURIComponent(scope.conversation_id)+'/workspace/wsl-terminals';
            const method=options?.method || 'GET';
            if(!path && method==='GET'){
                const read=++listRead,result=await call(prefix,options);requireCurrent(scope);
                if(read!==listRead)throw Error('WSL 终端列表已更新。');
                const actual=result?.scope;
                if(!actual || !['conversation_id','host_id','config_revision','root'].every(k=>actual[k]===scope[k]) ||
                   !actual.connection_epoch || !actual.scope_revision || !result.registry_id || !Array.isArray(result.sessions)){
                    catalog=null;throw Error('WSL 终端列表与当前聊天绑定不匹配。');
                }
                const ids=new Set(result.sessions.map(item=>checkedSession(item,scope,result.registry_id).id));
                catalog={scope,version:actual.scope_revision,epoch:actual.connection_epoch,registry:result.registry_id,available:result.available===true,ids};
                return result;
            }
            const found=catalog;
            if(!found?.available || !same(found.scope,scope))throw Error('请先重新检查当前 WSL 终端授权。');
            if(!path && method==='POST'){
                if(!pending || !same(pending.scope,scope) || pending.version!==found.version || pending.epoch!==found.epoch || pending.registry!==found.registry)
                    pending={scope,version:found.version,epoch:found.epoch,registry:found.registry,id:operationId()};
                const result=await call(prefix,{method:'POST',body:{operation_id:pending.id,expected_scope:found.version,cols:options.body.cols,rows:options.body.rows}});
                requireCurrent(scope);if(!same(catalog?.scope,scope) || catalog.version!==found.version || catalog.epoch!==found.epoch || catalog.registry!==found.registry)throw Error('WSL 终端连接已变化。');
                const item=checkedSession(result?.session || result,scope,found.registry);catalog.ids.add(item.id);pending=null;return result;
            }
            const match=/^\/([^/?]+)(\?after_sequence=\d+|\/input|\/resize)?$/.exec(path);
            if(!match || !found.ids.has(decodeURIComponent(match[1])) || (!match[2]?method!=='DELETE':match[2].startsWith('?')?method!=='GET':method!=='POST'))
                throw Error('此 WSL 终端不属于当前聊天。');
            const result=await call(prefix+path,options);requireCurrent(scope);
            if(!same(catalog?.scope,scope) || catalog.version!==found.version || catalog.epoch!==found.epoch || catalog.registry!==found.registry)throw Error('WSL 终端连接已变化。');
            if(method==='GET')checkedSession(result?.session,scope,found.registry);
            return result;
        }
        return {request};
    }
    const exported={binding,same,permissionText,create};
    if(typeof module!=='undefined'&&module.exports)module.exports=exported;
    else root.ChatWslTerminalConnection=exported;
})(typeof window!=='undefined'?window:globalThis);
