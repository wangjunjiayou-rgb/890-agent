(function(root) {
    'use strict';
    const MAX_HTML_BYTES=20000000, MODES=['inline','fullscreen','pip'];
    function resourceHtml(result,uri) {
        const content=result?.contents?.find(item=>item.uri===uri &&
            String(item.mimeType || '').split(';')[0].trim()==='text/html');
        if(!content)throw new Error('应用没有返回可显示的 HTML 内容。');
        let bytes;
        if(typeof content.text==='string')bytes=new TextEncoder().encode(content.text);
        else if(typeof content.blob==='string') {
            if(content.blob.length>Math.ceil(MAX_HTML_BYTES/3)*4)throw new Error('应用内容超过 20 MB。');
            const value=root.atob(content.blob);bytes=Uint8Array.from(value,char=>char.charCodeAt(0));
        } else throw new Error('应用内容为空或格式不受支持。');
        if(bytes.byteLength>MAX_HTML_BYTES)throw new Error('应用内容超过 20 MB。');
        return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    }
    function proxyAddress(value,origin) {
        const url=new URL(value);
        if(url.protocol!=='http:' || !/^[a-f0-9]{48}\.890-preview\.localhost$/.test(url.hostname) ||
            !url.port || url.origin===origin || url.username || url.password || url.hash)
            throw new Error('应用隔离地址无效。');
        return url;
    }
    async function requestId(value,crypto=root.crypto) {
        if(!['number','string'].includes(typeof value))throw new Error('应用请求缺少操作标识。');
        const text=typeof value+':'+String(value);
        if(text.length<=128)return text;
        const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
        return 'sha256:'+Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join('');
    }
    function create({descriptor,api,isCurrent,isSameOwner=isCurrent,isVisible=()=>true,onFollowup,onSettings,viewerRequest:viewer,document:doc=root.document,host=root}) {
        const make=(tag,cls,text)=>{const node=doc.createElement(tag);node.className=cls;if(text!==undefined)node.textContent=text;return node;};
        const button=(label,run)=>{const node=make('button','mcp-app-button',label);node.type='button';node.addEventListener('click',run);return node;};
        const element=make('section','mcp-app-card'),header=make('header','mcp-app-header'),title=make('strong','',descriptor.title || descriptor.server_id || '应用');
        const status=make('p','mcp-app-status','正在加载应用…'),content=make('div','mcp-app-content'),surface=make('div','mcp-app-surface');
        status.setAttribute('role','status');element.setAttribute('aria-label',title.textContent);
        const retry=button('重新加载',()=>load(true)),hide=button('收起',()=>{hidden=!hidden;sync();}),panel=button('在侧栏打开',()=>display('pip')),
            fullscreen=button('展开',()=>display('fullscreen')),back=button('返回聊天',()=>{if(modes.includes('inline'))display('inline');else{hidden=true;sync();}}),
            settings=button('权限设置',()=>{if(current())onSettings?.(descriptor.server_id);});
        retry.hidden=panel.hidden=fullscreen.hidden=back.hidden=true;settings.hidden=typeof onSettings!=='function';
        header.append(title,hide,panel,fullscreen,back);content.append(surface);element.append(header,status,retry,settings,content);
        let disposed=false,hidden=false,suspended=false,loading=false,ready=false,started=false,epoch=0;
        let registration=null,viewId=host.crypto.randomUUID(),frame=null,bridge=null,guard=null,heartbeat=null,initTimer=null,themeObserver=null;
        let modes=['inline'],mode='inline',pendingDialog=null,loadFinished=null,disposal=null;
        const rpcResults=new Map(), controllers=new Set();
        const current=()=>!disposed && isCurrent();
        const usable=()=>current() && !suspended && !hidden && element.isConnected && isVisible();
        const endpoint=viewer?'/mcp/viewers':'/mcp/apps';
        const path=id=>endpoint+'/'+encodeURIComponent(id);
        const theme=()=>[doc.documentElement,doc.body].some(node=>node?.dataset?.theme==='dark' ||
            node?.classList?.contains?.('studio-theme-dark') || node?.classList?.contains?.('theme-dark'))?'dark':'light';
        function tell(message,error=false){status.textContent=message;status.hidden=!message;status.classList.toggle('is-error',error);}
        async function post(endpoint,body,signal) {
            return api.call(endpoint,{method:'POST',body,signal,refreshToken:false});
        }
        function ask({title:heading,text,editable=false,confirmLabel='允许'}) {
            if(pendingDialog || !usable())return Promise.resolve(null);
            const dialog=make('dialog','mcp-app-dialog'),caption=make('h2','',heading),value=make(editable?'textarea':'pre','mcp-app-dialog-content'),error=make('p','mcp-app-status');
            if(editable){value.value=text;value.setAttribute('aria-label','发送内容');}else value.textContent=text;
            const actions=make('div','mcp-app-dialog-actions');let finish;
            const result=new Promise(resolve=>{finish=answer=>{if(pendingDialog?.dialog!==dialog)return;pendingDialog=null;if(dialog.open)dialog.close();dialog.remove();resolve(answer);};});
            const cancel=button('取消',()=>finish(null)),confirm=button(confirmLabel,()=>{if(!usable())return finish(null);const answer=editable?value.value.trim():true;if(editable&&!answer){error.textContent='请输入要发送的内容。';return;}finish(answer);});
            actions.append(cancel,confirm);dialog.append(caption,value,error,actions);dialog.setAttribute('aria-label',heading);
            dialog.addEventListener('cancel',event=>{event.preventDefault();finish(null);});
            pendingDialog={dialog,finish};doc.body.append(dialog);dialog.showModal();(editable?value:cancel).focus();return result;
        }
        async function rpc(method,params,id,{initial=false}={}) {
            const owned=registration,ticket=epoch;
            if(!owned || !current() || (!initial&&!usable()))throw new Error('应用已暂停或聊天已改变。');
            const controller=new AbortController();controllers.add(controller);
            const request={id,method,params};
            try {
                let reply=await post(path(owned)+'/rpc',request,controller.signal);
                if(ticket!==epoch || !current())throw new Error('应用会话已改变。');
                if(reply.approval_required) {
                    const approval=reply.approval || {};
                    const answer=await ask({title:approval.title || '允许应用执行此操作？',text:[approval.reason,approval.server,approval.tool,approval.parameters?JSON.stringify(approval.parameters,null,2):''].filter(Boolean).join('\n')});
                    if(ticket!==epoch || !current())throw new Error('应用会话已改变。');
                    reply=await post(path(owned)+'/rpc',{...request,approval:answer===true},controller.signal);
                }
                if(ticket!==epoch || !current())throw new Error('应用会话已改变。');
                if(!reply || !Object.hasOwn(reply,'result'))throw new Error(reply?.error?.message || '应用操作没有返回可确认的结果。');
                return reply.result;
            } finally {controllers.delete(controller);}
        }
        function sdkRequest(method,params,extra,ticket) {
            return requestId(extra?.mcpReq?.id,host.crypto).then(async id=>{
                if(method==='openai/resources/write')id=await requestId('file-write:'+ticket+':'+id,host.crypto);
                if(ticket!==epoch || !current())throw new Error('应用会话已改变。');
                const key=registration+':'+id,signature=JSON.stringify([method,params]);
                const previous=rpcResults.get(key);
                if(previous){if(previous.signature!==signature)throw new Error('应用重复使用了不同操作的标识。');if(previous.promise)return previous.promise;}
                const promise=rpc(method,params,id);rpcResults.set(key,{signature,promise});
                if(method==='openai/resources/write')promise.catch(()=>{
                    const record=rpcResults.get(key);
                    if(record?.promise===promise)record.promise=null;
                });
                return promise;
            });
        }
        async function followup(params,extra,ticket) {
            const id=await requestId(extra?.mcpReq?.id,host.crypto);
            if(ticket!==epoch || !current())return {isError:true};
            const key=registration+':'+id,signature=JSON.stringify(['ui/message',params]);
            const prior=rpcResults.get(key);if(prior){if(prior.signature!==signature)throw new Error('应用消息标识冲突。');return prior.promise;}
            const promise=(async()=>{
                if(!usable() || params.role!=='user' || !Array.isArray(params.content) || !params.content.length ||
                    params.content.some(item=>item.type!=='text' || typeof item.text!=='string'))return {isError:true};
                const text=params.content.map(item=>item.text).join('\n');if(text.length>100000)return {isError:true};
                const answer=await ask({title:'向聊天发送消息',text,editable:true,confirmLabel:'发送'});
                if(answer===null || ticket!==epoch || !usable())return {isError:true};
                try {const result=await onFollowup?.(answer);return {isError:result!==true};}
                catch(error){tell(error.message || '消息尚未发送。',true);return {isError:true};}
            })();rpcResults.set(key,{signature,promise});return promise;
        }
        function display(next) {
            if(!usable() || !modes.includes(next))return {mode};
            mode=next;element.dataset.mode=mode;back.hidden=mode==='inline';panel.hidden=mode!=='inline'||!modes.includes('pip');fullscreen.hidden=mode!=='inline'||!modes.includes('fullscreen');
            bridge?.setHostContext({displayMode:mode,containerDimensions:{width:surface.clientWidth,maxHeight:mode==='inline'?900:host.innerHeight-100}});
            return {mode};
        }
        async function closeSession(release=true) {
            const old=registration,oldBridge=bridge,oldFrame=frame,oldGuard=guard;
            if(release)registration=null;
            bridge=null;frame=null;guard=null;ready=false;
            host.clearInterval(heartbeat);host.clearTimeout(initTimer);heartbeat=initTimer=null;
            themeObserver?.disconnect();themeObserver=null;
            pendingDialog?.finish(null);for(const controller of controllers)controller.abort();controllers.clear();rpcResults.clear();
            const closing=release && old && isSameOwner()?api.call(path(old)+'/close',{method:'POST',body:{},refreshToken:false,keepalive:true}).catch(()=>{}):null;
            if(oldBridge){try{await oldBridge.teardownResource({},{timeout:1000});}catch(_){}try{await oldBridge.close();}catch(_){}}
            if(oldGuard)host.removeEventListener('message',oldGuard,true);oldFrame?.remove();
            if(closing)await closing;
        }
        async function load(reload=false) {
            if(loading || !usable())return;
            loading=true;started=true;const ticket=++epoch;tell('正在加载应用…');retry.hidden=true;
            let finishLoad;loadFinished=new Promise(resolve=>{finishLoad=resolve;});
            try {
                await closeSession(!viewer);if(ticket!==epoch || !usable()){if(viewer && current())started=false;return;}
                // An ambiguous viewer response can follow an executed tool call. Replay this tab's operation.
                if(reload && !viewer)viewId=host.crypto.randomUUID();
                const opened=await post(endpoint+'/open',viewer?{...viewer,view_id:viewId}:{task_id:descriptor.task_id,call_id:descriptor.call_id,view_id:viewId});
                if(ticket!==epoch || !current()){if(opened?.registration_id && isSameOwner())await post(path(opened.registration_id)+'/close',{});return;}
                if(typeof opened.registration_id!=='string' || !opened.registration_id)throw new Error('应用会话未创建。');
                registration=opened.registration_id;
                const address=proxyAddress(opened.proxy_url,host.location.origin);
                const resource=await rpc('resources/read',{uri:opened.resource_uri},'resource:'+viewId,{initial:true});
                if(ticket!==epoch || !current())return;
                const html=resourceHtml(resource,opened.resource_uri);
                if(!html.trim()){tell('应用暂时没有可显示的内容。');retry.hidden=false;return;}
                const sdk=host.WorkbenchMcpApps;if(!sdk?.AppBridge || !sdk.PostMessageTransport)throw new Error('应用组件尚未加载。');
                const hostModes=MODES.filter(value=>(opened.display_modes || ['inline']).includes(value));
                if(!hostModes.length)throw new Error('应用没有支持的显示方式。');
                mode=hostModes.includes('inline')?'inline':hostModes[0];
                const currentBridge=new sdk.AppBridge(null,{name:'890 Agent',version:'1.0.0'},
                    {serverTools:{},serverResources:{},...(!viewer?{message:{text:{}}}:{})},{hostContext:{theme:theme(),displayMode:mode,availableDisplayModes:hostModes,locale:host.navigator.language}});
                bridge=currentBridge;frame=make('iframe','mcp-app-frame');frame.title=opened.title || title.textContent;
                if(host.MutationObserver){themeObserver=new host.MutationObserver(()=>{if(bridge===currentBridge)currentBridge.setHostContext({theme:theme()});});for(const node of [doc.documentElement,doc.body])if(node)themeObserver.observe(node,{attributes:true,attributeFilter:['class','data-theme']});}
                frame.setAttribute('sandbox','allow-scripts allow-same-origin allow-forms');frame.referrerPolicy='origin';
                frame.setAttribute('allow',"camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'; clipboard-read 'none'; clipboard-write 'none'");
                const currentFrame=frame;surface.append(currentFrame);
                guard=event=>{if(event.source===currentFrame.contentWindow && event.origin!==address.origin)event.stopImmediatePropagation();};host.addEventListener('message',guard,true);
                currentBridge.oncalltool=(params,extra)=>sdkRequest('tools/call',params,extra,ticket);
                currentBridge.onlisttools=(params,extra)=>sdkRequest('tools/list',params || {},extra,ticket);
                currentBridge.onreadresource=(params,extra)=>sdkRequest('resources/read',params,extra,ticket);
                if(viewer?.target?.type==='file' && opened.file_writable===true) {
                    currentBridge.fallbackRequestHandler=(request,extra)=>{
                        if(request.method!=='openai/resources/write')throw new Error('应用请求不受支持。');
                        return sdkRequest(request.method,request.params || {},extra,ticket);
                    };
                }
                currentBridge.onlistresources=(params,extra)=>sdkRequest('resources/list',params || {},extra,ticket);
                if(!viewer)currentBridge.onmessage=(params,extra)=>followup(params,extra,ticket);
                currentBridge.onrequestdisplaymode=async({mode:next})=>ticket===epoch?display(next):{mode};
                currentBridge.onsizechange=({height})=>{if(bridge===currentBridge && mode==='inline' && Number.isFinite(height))currentFrame.style.height=Math.max(80,Math.min(900,height))+'px';};
                currentBridge.onsandboxready=()=>{if(ticket===epoch && current())currentBridge.sendSandboxResourceReady({html,sandbox:'allow-scripts allow-forms'}).catch(error=>tell(error.message,true));};
                let initialized=false;
                currentBridge.oninitialized=()=>{
                    if(initialized || ticket!==epoch || !current())return;initialized=true;
                    modes=hostModes.filter(value=>(currentBridge.getAppCapabilities()?.availableDisplayModes || ['inline']).includes(value));
                    if(!modes.length){tell('应用没有支持的显示方式。',true);retry.hidden=false;closeSession(!viewer);return;}
                    back.textContent=modes.includes('inline')?(viewer?'返回查看器':'返回聊天'):'收起';
                    Promise.resolve().then(()=>currentBridge.sendToolInput({arguments:opened.input || {}})).then(()=>currentBridge.sendToolResult(opened.result || {content:[]})).then(()=>{
                        if(ticket!==epoch || !current())return;host.clearTimeout(initTimer);ready=true;tell('');display(modes.includes('inline')?'inline':modes[0]);sync();
                    }).catch(error=>tell(error.message,true));
                };
                await currentBridge.connect(new sdk.PostMessageTransport(currentFrame.contentWindow,currentFrame.contentWindow));
                if(ticket!==epoch || !current())return;
                currentFrame.src=address.href;
                initTimer=host.setTimeout(()=>{if(ticket===epoch && !ready){tell('应用初始化未完成，可以重新加载。',true);retry.hidden=false;}},30000);
                heartbeat=host.setInterval(()=>{if(ticket===epoch && usable())post(path(registration)+'/touch',{}).catch(error=>{if(ticket===epoch){++epoch;tell(error.message || '应用会话已失效，请重新加载。',true);retry.hidden=false;closeSession(!viewer);}});},60000);
            } catch(error) {
                if(ticket===epoch && current()){tell(error.message || '应用加载失败。',true);retry.hidden=false;await closeSession(!viewer);}
            } finally {loading=false;finishLoad();}
        }
        function sync() {
            if(disposed)return;
            suspended=!isCurrent() || !element.isConnected || !isVisible();
            content.hidden=hidden || suspended;hide.textContent=hidden?'显示应用':'收起';
            if(suspended || hidden){pendingDialog?.finish(null);element.dataset.mode='inline';back.hidden=true;}
            else if(ready)display(modes.includes(mode)?mode:modes[0]);
            if(!started && usable())load();
        }
        function dispose() {if(disposed)return disposal;disposed=true;++epoch;disposal=Promise.all([closeSession(),loadFinished]).finally(()=>element.remove());return disposal;}
        return {element,sync,dispose,reload:()=>load(true)};
    }
    const api={create,resourceHtml,proxyAddress,requestId};root.WorkbenchMcpAppHost=api;
    if(typeof module!=='undefined' && module.exports)module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
