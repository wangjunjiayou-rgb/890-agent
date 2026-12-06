(function(root) {
    'use strict';
    function parseConfiguration(values) {
        function json(value,fallback) {try{return value.trim()?JSON.parse(value):fallback;}catch(_error){throw new Error('参数或认证 JSON 格式不正确。');}}
        const server={name:values.name.trim(),transport:values.transport,enabled:values.enabled};
        if(server.transport==='http') {server.url=values.target.trim();server.headers=json(values.auth,{});}
        else {server.command=values.target.trim();server.args=json(values.args,[]);server.env=json(values.auth,{});if(values.cwd.trim())server.cwd=values.cwd.trim();}
        if(!server.name || !(server.url || server.command))throw new Error('请填写连接名称和连接目标。');
        if(server.transport==='stdio' && (!Array.isArray(server.args) || server.args.some(value=>typeof value!=='string')))throw new Error('程序参数应为 JSON 字符串数组。');
        const auth=server.headers || server.env;
        if(!auth || typeof auth!=='object' || Array.isArray(auth) || Object.values(auth).some(value=>typeof value!=='string'))throw new Error('认证字段应为名称与文本值的 JSON 对象。');
        return server;
    }
    function create({api,getApi=()=>api,notify=()=>{},document:doc=root.document}) {
        const make=(tag,cls,text)=>{const node=doc.createElement(tag);node.className=cls;if(text!==undefined)node.textContent=text;return node;};
        const dialog=make('dialog','chat-mcp-settings');dialog.setAttribute('aria-label','MCP 连接');
        const header=make('header','chat-mcp-header');header.append(make('h2','','MCP 连接'));
        function button(label,handler,cls='chat-mcp-button') {const node=make('button',cls,label);node.type='button';node.addEventListener('click',handler);return node;}
        const dismiss=button('关闭',()=>close());header.append(dismiss);
        const intro=make('p','chat-mcp-note','连接保存到本机加密存储。保存不会测试连接；测试只读取工具清单。');
        const status=make('p','chat-mcp-status');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
        const toolbar=make('div','chat-mcp-toolbar'),add=button('新增连接',()=>edit()),reload=button('刷新',()=>load());toolbar.append(add,reload);
        const list=make('div','chat-mcp-list'),editor=make('form','chat-mcp-editor');editor.hidden=true;
        const editorTitle=make('h3'),fields={};
        function field(id,label,tag='input') {const row=make('label','chat-mcp-field');row.append(make('span','',label));const node=make(tag);node.name=id;node.setAttribute('aria-label',label);if(tag==='input')node.type='text';row.append(node);fields[id]=node;return row;}
        const nameRow=field('name','连接名称'),transportRow=field('transport','连接类型','select');
        for(const [value,label] of [['http','HTTP'],['stdio','本地程序 (stdio)']]) {const option=make('option','',label);option.value=value;fields.transport.append(option);}
        const targetRow=field('target','服务器地址或程序路径'),argsRow=field('args','程序参数（JSON 数组）','textarea'),cwdRow=field('cwd','工作目录（可选）'),authRow=field('auth','认证字段（JSON 对象，留空可保留同一目标的原值）','textarea');
        fields.auth.autocomplete='off';fields.auth.spellcheck=false;fields.args.spellcheck=false;
        fields.target.autocomplete='off';fields.target.spellcheck=false;fields.args.placeholder='["--transport", "stdio"]';fields.auth.placeholder='HTTP: {"Authorization":"Bearer …"}　stdio: {"API_TOKEN":"…"}';
        const enabledRow=field('enabled','启用连接');fields.enabled.type='checkbox';
        const replaceNote=make('p','chat-mcp-note','原地址与参数不会回填。替换时请重新填写；仅连接目标完全相同才保留留空的认证。更换地址、程序、参数或目录会清除旧认证，请填写新认证或使用无认证连接。');
        const formActions=make('div','chat-mcp-toolbar'),save=make('button','chat-mcp-button','保存连接');save.type='submit';const cancelEdit=button('取消',()=>hideEditor());formActions.append(save,cancelEdit);
        editor.append(editorTitle,nameRow,transportRow,targetRow,argsRow,cwdRow,authRow,enabledRow,replaceNote,formActions);
        const result=make('section','chat-mcp-result');result.hidden=true;result.setAttribute('aria-label','连接测试结果');
        dialog.append(header,intro,status,toolbar,list,editor,result);doc.body.append(dialog);
        let snapshot={revision:'',servers:[]},editing=null,pending=false,generation=0,returnFocus=null,disposed=false;
        function call(path,options) {const current=getApi();if(!current)throw new Error('本地助手正在准备，请稍后重试。');return current.call(path,options);}
        function setPending(value) {pending=value;for(const node of dialog.querySelectorAll('button,input,textarea,select'))if(node!==dismiss)node.disabled=value;}
        function say(message) {status.textContent=message;}
        async function perform(work) {
            if(pending || disposed)return;const version=generation;setPending(true);
            try {await work(version);}catch(error) {if(version===generation && dialog.open) {say(error.message || 'MCP 操作未完成，请重试。');notify(status.textContent);}}
            finally {if(version===generation)setPending(false);}
        }
        function hideEditor() {editing=null;editor.hidden=true;fields.auth.value='';fields.args.value='';fields.target.value='';fields.cwd.value='';}
        function transportChanged() {argsRow.hidden=cwdRow.hidden=fields.transport.value!=='stdio';}
        function edit(server=null) {
            if(pending)return;editing=server;editor.hidden=false;editorTitle.textContent=server?'替换连接配置':'新增连接';fields.name.value=server?.name || '';fields.transport.value=server?.transport || 'http';fields.target.value='';fields.args.value='';fields.cwd.value='';fields.auth.value='';fields.enabled.checked=server?.enabled!==false;replaceNote.hidden=!server;transportChanged();fields.name.focus();
        }
        function apply(value) {snapshot=value;render();result.hidden=true;result.replaceChildren();}
        function render() {
            list.replaceChildren();
            for(const server of snapshot.servers) {
                const row=make('article','chat-mcp-connection'),info=make('div','chat-mcp-info');info.append(make('strong','',server.name),make('span','chat-mcp-note',`${server.transport==='stdio'?'本地程序':'HTTP'} · ${server.enabled?'已启用':'已停用'}${server.has_auth?' · 已保存认证':''}`));
                const actions=make('div','chat-mcp-row-actions');
                const toggle=button(server.enabled?'停用':'启用',()=>change({operation:'toggle',id:server.id,enabled:!server.enabled}));
                const test=button('测试连接',()=>testConnection(server));
                const replace=button('替换配置',()=>edit(server));
                const remove=button('删除',()=>{if(pending)return;confirmation.hidden=false;remove.hidden=true;});
                const confirmation=make('div','chat-mcp-row-actions');confirmation.hidden=true;confirmation.append(make('span','','删除此连接？'),button('确认删除',()=>change({operation:'delete',id:server.id})),button('取消',()=>{confirmation.hidden=true;remove.hidden=false;}));
                actions.append(toggle,test,replace,remove);row.append(info,actions,confirmation);list.append(row);
            }
            if(!snapshot.servers.length)list.append(make('p','chat-mcp-note','尚未添加 MCP 连接。'));
        }
        function load() {return perform(async version=>{say('正在加载连接…');const value=await call('/mcp/settings');if(version!==generation)return;apply(value);hideEditor();say('');});}
        function change(data) {return perform(async version=>{const value=await call('/mcp/settings',{method:'POST',body:{revision:snapshot.revision,...data}});if(version!==generation)return;apply(value);hideEditor();say('连接设置已保存。');});}
        function testConnection(server) {
            return perform(async version=>{
                const revision=snapshot.revision;say('正在测试连接并读取工具清单…');result.hidden=true;
                const value=await call('/mcp/settings/'+encodeURIComponent(server.id)+'/test',{method:'POST',body:{revision}});
                if(version!==generation || revision!==snapshot.revision || value.revision!==revision || value.id!==server.id)return;
                result.replaceChildren(make('h3','',`${server.name} · ${value.tools.length} 个工具`));
                for(const tool of value.tools) {const item=make('div','chat-mcp-tool');item.append(make('strong','',tool.name),make('p','',tool.description));result.append(item);}
                result.hidden=false;say('连接测试成功，未调用业务工具。');
            });
        }
        editor.addEventListener('submit',event=>{
            event.preventDefault();if(pending)return;
            try {const server=parseConfiguration(Object.fromEntries(Object.entries(fields).map(([key,node])=>[key,key==='enabled'?node.checked:node.value])));change({operation:editing?'replace':'create',...(editing?{id:editing.id}:{}),server});}
            catch(error) {say(error.message);}
        });
        fields.transport.addEventListener('change',transportChanged);
        function close() {generation++;pending=false;hideEditor();result.replaceChildren();result.hidden=true;if(dialog.open)dialog.close();if(returnFocus?.isConnected!==false)returnFocus?.focus?.({preventScroll:true});returnFocus=null;}
        function open() {
            if(disposed || dialog.open)return;
            if(getApi()?.status?.capabilities?.mcp_settings!==true) {notify('当前服务尚不支持 MCP 设置，请更新本地服务后再试。');return false;}
            returnFocus=doc.activeElement;dialog.showModal();setPending(false);return load();
        }
        dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
        function dispose() {close();disposed=true;dialog.remove();}
        return {open,close,dispose};
    }
    const api={create,parseConfiguration};if(typeof module!=='undefined' && module.exports)module.exports=api;else root.ChatMcpSettings=api;
})(typeof window!=='undefined'?window:globalThis);
