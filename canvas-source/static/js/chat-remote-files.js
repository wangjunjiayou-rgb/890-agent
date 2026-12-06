(function(root) {
    'use strict';
    const remoteEditor=root.ChatRemoteFileEditor || (typeof module==='object'&&module.exports?require('./chat-remote-file-editor.js'):null);
    const scopeFields=['kind','scope_id','scope_epoch','host_id','config_revision','connection_epoch'];
    const validId=value=>typeof value==='string' && /^[A-Za-z0-9_-]{16,100}$/.test(value);
    const absolute=value=>typeof value==='string' && value.startsWith('/') && !value.startsWith('//') && !value.includes('\\') && !/[\x00-\x1f]/.test(value) && !value.split('/').some(part=>part==='..'||part==='.');
    const relative=value=>typeof value==='string' && !value.startsWith('/') && !value.includes('\\') && !/[\x00-\x1f]/.test(value) && !value.split('/').some(part=>part==='..'||part==='.');
    const contextKey=value=>value?.owner?JSON.stringify([value.owner,value.navigation,value.conversationId||null,value.projectId||null,value.root||null]):null;
    const errorMessages={host_key_mismatch:'主机指纹已变化，请核对主机身份后重新登记。',host_key_unavailable:'无法读取主机公钥，请检查主机地址、端口和 SSH 服务。',host_key_ambiguous:'主机返回的公钥不明确，请核对 SSH 配置。',host_key_confirmation_required:'请重新读取并核对主机指纹后保存。',invalid_credential_reference:'私钥文件不可用或已变化，请重新选择私钥文件。',invalid_configuration:'主机配置无效，请检查地址、端口和用户名。',invalid_roots:'远程目录无效，请检查允许浏览的路径。',configuration_changed:'主机设置已变化，请刷新列表后重试。',remote_connection_failed:'连接失败，请检查主机、私钥和 SSH 服务。',remote_file_unavailable:'远程文件不可读取，请检查路径和权限。',remote_timeout:'远程请求超时，请重试。',connection_changed:'主机连接已变化，请重新连接。',scope_changed:'文件视图已失效，请重新选择主机。',scope_not_found:'文件视图已关闭，请重新选择主机。',host_not_found:'主机已移除，请刷新列表。',too_large:'当前远程只读预览支持不超过 64 KiB 的文件。',outside_roots:'该路径不在此主机允许浏览的目录内。',file_changed:'文件已变化，请重新打开。',directory_changed:'目录已变化，请重新载入。'};
    Object.assign(errorMessages,{wsl_unavailable:'此设备的 WSL 不可用，请检查 Windows 中的 WSL 安装。',wsl_discovery_unavailable:'无法读取 WSL 发行版，请刷新发行版列表后重试。',wsl_discovery_required:'请重新发现并选择 WSL 发行版后保存。',wsl_registration_changed:'WSL 发行版登记已变化，请编辑主机并重新选择发行版。',wsl_transport_unavailable:'此版本暂不能连接 WSL 文件主机。',wsl_handshake_invalid:'WSL 连接验证未通过，请检查所选用户和允许浏览的目录。',wsl_user_changed:'WSL 用户身份已变化，请重新登记此文件主机。',wsl_guest_changed:'WSL 发行版内容身份已变化，请重新登记此文件主机。',wsl_exit_unconfirmed:'上次 WSL 请求退出尚未确认，请稍后重试。',host_already_registered:'此 WSL 发行版已登记，请编辑已有主机。'});
    const wslUnavailable=host=>errorMessages[host?.reason]||'此 WSL 文件主机当前不可用，请刷新列表或重新登记。';
    function message(error){let code=String(error?.message||'');try{const data=JSON.parse(error?.diagnostic||'null');const known=[data?.error_diagnostic,data?.detail].find(value=>typeof value==='string'&&Object.hasOwn(errorMessages,value));if(known)code=known;}catch(_){}return Object.hasOwn(errorMessages,code)?errorMessages[code]:error?.message||'远程文件操作失败。';}
    function markdownFailure(error,action){
        if(error?.name==='AbortError')return error;
        let code=error?.message;try{const data=JSON.parse(error?.diagnostic||'null');code=[data?.error_diagnostic,data?.detail].find(value=>['too_large','unsupported_file','invalid_reference'].includes(value))||code;}catch(_){}
        const text=code==='too_large'?(action==='image'?'远程图片超过 50 MiB，无法预览。':'远程 Markdown 超过 1 MiB，无法预览。'):code==='unsupported_file'?(action==='image'?'该远程资源不是可预览的图片。':'当前远程 Markdown 仅支持 UTF-8 文本。'):code==='invalid_reference'?'文件引用无效或不属于此远程主机。':message(error);
        return new Error(text,{cause:error});
    }
    function createModel({context,api,session=()=>root.StudioSession,random=()=>root.crypto.randomUUID(),onChange=()=>{},editTimers} ) {
        let view=null,serial=0,listingSerial=0,openSerial=0,openingKey=null,disposed=false,wslCatalog=null;
        let state={hosts:[],revision:null,host:null,scope:null,rootId:null,path:'',items:[],tabs:[],activeTab:null,loading:false,error:'',query:'',nextCursor:null,partial:false,truncated:false};
        const pending=new Map(),imageQueue=[],editors=new Map(),drafts=new Map(),draftOwners=new Map();let activeImages=0;
        function publish(next){state={...state,...(Array.isArray(next.items)&&!next.items.length?{partial:false,truncated:false,nextCursor:null}:{}),...next};onChange(state);}
        const current=record=>!disposed && record===view && record.key===contextKey(context()) && record.api===api();
        function auth(record){return {client_scope:record.client,scope_epoch:record.scope.scope_epoch};}
        function fire(record,path,body){record.api.call(path,{method:'DELETE',body,refreshToken:false,keepalive:true}).catch(()=>{});}
        function cancel(slot){const work=pending.get(slot);if(!work)return;pending.delete(slot);work.controller.abort();if(work.cancelPath)fire(work.record,work.cancelPath,{});else if(!work.stream && work.requestId && work.record.scope)fire(work.record,'/remote-file-scopes/'+encodeURIComponent(work.record.scope.scope_id)+'/requests/'+encodeURIComponent(work.requestId),auth(work.record));}
        function cancelQueuedImages(){for(const job of imageQueue.splice(0)){job.detach();job.reject(new DOMException('图片读取已取消。','AbortError'));}}
        function cancelAll(){cancelQueuedImages();for(const slot of [...pending.keys()])cancel(slot);}
        function revoke(record){if(record?.scope)fire(record,'/remote-file-scopes/'+encodeURIComponent(record.scope.scope_id),auth(record));}
        function retire(){retireEditors();const old=view;view=null;serial++;cancelAll();revoke(old);publish({hosts:[],revision:null,host:null,scope:null,rootId:null,path:'',items:[],tabs:[],activeTab:null,loading:false,error:'',query:'',nextCursor:null});}
        function sync(){if(view&&!current(view))retire();}
        function available(){return !disposed && Boolean(contextKey(context()) && api()?.status?.capabilities?.remote_files===true);}
        async function ensure(){
            sync();if(!available())throw new Error('此版本暂不支持远程文件浏览。');
            const key=contextKey(context()),backend=api(),client=session();await client?.ready;
            if(key!==contextKey(context()) || backend!==api() || !client?.identityOwned || !client.clientId || !client.pageId)throw new Error('当前页面身份已变化，请重新打开。');
            if(view&&current(view))return view;
            view={key,api:backend,client:{client_id:client.clientId,page_id:client.pageId,view_id:random()},scope:null,serial:++serial};return view;
        }
        async function call(slot,path,{method='GET',body,record,scoped=false,cancelPath=null,signal}={}){
            record=record || await ensure();if(!current(record))throw new Error('文件视图已变化。');
            cancel(slot);const work={record,controller:new AbortController(),requestId:scoped?random():null,cancelPath};pending.set(slot,work);
            const scope=record.scope;
            const abort=()=>{if(pending.get(slot)===work)cancel(slot);};signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
            try {
                if(work.controller.signal.aborted)throw new DOMException('文件请求已取消。','AbortError');
                const result=await record.api.call(path,{method,body:scoped?{...auth(record),request_id:work.requestId,...body}:body,signal:work.controller.signal,refreshToken:false});
                if(!current(record)||pending.get(slot)!==work||work.controller.signal.aborted)throw new DOMException('文件请求已取消。','AbortError');
                if(scoped && (record.scope!==scope || scopeFields.some(key=>result?.[key]!==scope[key]) || result.request_id!==work.requestId))throw new Error('远程文件响应范围不匹配。');
                return result;
            } finally {signal?.removeEventListener('abort',abort);if(pending.get(slot)===work)pending.delete(slot);}
        }
        function validateHost(host){
            if(!host || !validId(host.host_id) || !validId(host.config_revision) || typeof host.name!=='string' || !Array.isArray(host.allowed_roots))throw new Error('主机列表响应无效。');
            if(host.kind==='wsl'){
                if(!['disconnected','connecting','connected','unavailable'].includes(host.status)||typeof host.distribution!=='string'||!host.distribution||typeof host.username!=='string'||typeof host.available!=='boolean'||host.available!==(host.status==='connected')||(host.status==='connected'?!validId(host.connection_epoch):host.connection_epoch!==null)||(host.status==='unavailable'?(typeof host.reason!=='string'||!host.reason):host.reason!==null)||['address','port','identity_file','fingerprint'].some(key=>Object.hasOwn(host,key)))throw new Error('主机列表响应无效。');
            }else if(host.kind!=null&&host.kind!=='ssh'||!['disconnected','connecting','connected'].includes(host.status)||typeof host.address!=='string'||!Number.isInteger(host.port))throw new Error('主机列表响应无效。');
            return host;
        }
        async function refresh(){cancelWslForm();const record=await ensure(),result=await call('hosts','/remote-hosts',{record});if(typeof result?.revision!=='string'||!Array.isArray(result.hosts))throw new Error('主机列表响应无效。');const hosts=result.hosts.map(validateHost),host=state.host&&hosts.find(item=>item.host_id===state.host.host_id);if(record.scope && (!host || host.config_revision!==record.scope.config_revision || host.connection_epoch!==record.scope.connection_epoch)){retireEditors();cancelAll();revoke(record);record.scope=null;publish({scope:null,host:host||null,items:[],tabs:[],activeTab:null});}publish({hosts,revision:result.revision,...(host?{host}:{})});return result;}
        async function selectHost(hostId,projectRoot=null){
            const record=await ensure(),host=state.hosts.find(item=>item.host_id===hostId);if(!host)throw new Error('主机已移除，请刷新列表。');
            if(host.kind==='wsl'&&host.status==='unavailable')throw new Error(wslUnavailable(host));
            retireEditors();cancelAll();revoke(record);record.scope=null;const ticket=++record.serial;
            publish({host,scope:null,rootId:null,path:'',items:[],tabs:[],activeTab:null,loading:true,error:'',query:'',nextCursor:null});
            let received=null;
            try {
                let connected=host;
                if(host.status!=='connected')connected=await call('connect','/remote-file-hosts/'+encodeURIComponent(hostId)+'/connect',{record,method:'POST',body:{config_revision:host.config_revision}});
                if(!current(record)||ticket!==record.serial)throw new Error('主机选择已变化。');
                if(connected.host_id!==hostId || connected.config_revision!==host.config_revision || connected.status!=='connected' || !validId(connected.connection_epoch))throw new Error('主机连接响应不匹配。');
                if(host.kind==='wsl'){
                    if(host.status!=='connected'&&Object.keys(connected).some(key=>!['host_id','config_revision','connection_epoch','status','home'].includes(key)))throw new Error('主机连接响应不匹配。');
                    connected={connection_epoch:connected.connection_epoch,status:'connected',available:true,reason:null};
                }
                // A create response may arrive after cancellation. Its private view can still be revoked exactly.
                const controller=new AbortController(),work={record,controller};pending.set('view',work);
                try{received=await record.api.call('/remote-file-hosts/'+encodeURIComponent(hostId)+'/views',{method:'POST',signal:controller.signal,refreshToken:false,body:{config_revision:host.config_revision,connection_epoch:connected.connection_epoch,client_scope:record.client}});}finally{if(pending.get('view')===work)pending.delete('view');}
                if(!current(record)||ticket!==record.serial||controller.signal.aborted)throw new Error('主机选择已变化。');
                if(received?.kind!=='remote-files'||received.host_id!==hostId||received.config_revision!==host.config_revision||received.connection_epoch!==connected.connection_epoch||!validId(received.scope_id)||!validId(received.scope_epoch)||!Array.isArray(received.roots)||!received.roots.length||received.roots.some(item=>!validId(item.root_id)||!absolute(item.path))||new Set(received.roots.map(item=>item.root_id)).size!==received.roots.length)throw new Error('远程目录授权响应无效。');
                const chosen=projectRoot===null?received.roots[0]:received.roots.find(item=>item.path===projectRoot);
                if(!chosen)throw new Error('当前聊天的远程项目目录已变化，请重新选择项目。');
                record.scope=received;publish({host:{...host,...connected},hosts:state.hosts.map(item=>item.host_id===hostId?{...item,...connected}:item),scope:received,rootId:chosen.root_id,loading:false});
                return await tree('');
            } catch(error) {
                if(received && record.scope!==received && validId(received.scope_id) && validId(received.scope_epoch))fire({...record,scope:received},'/remote-file-scopes/'+encodeURIComponent(received.scope_id),{client_scope:record.client,scope_epoch:received.scope_epoch});
                if(current(record)&&ticket===record.serial)publish({loading:false,error:message(error)});throw error;
            }
        }
        function scope(){sync();if(!view?.scope||!current(view))throw new Error('请先连接并选择远程主机。');return view;}
        function validateItems(result,record){
            if(!Array.isArray(result?.items)||result.items.some(item=>!['file','directory'].includes(item?.kind)||!relative(item.path)||!item.path||typeof item.label!=='string'||!record.scope.roots.some(entry=>entry.root_id===item.root_id&&entry.path===item.root)))throw new Error('远程文件列表无效。');
            return result.items;
        }
        async function listing(action,body,append=false){const record=scope(),ticket=++listingSerial;publish({loading:true,error:''});try{const result=await call('listing','/remote-file-scopes/'+encodeURIComponent(record.scope.scope_id)+'/'+action,{record,method:'POST',body,scoped:true}),items=validateItems(result,record);if(action==='search'&&result.query!==body.query || action==='tree'&&(result.path!==body.path||result.root_id!==body.root_id))throw new Error('远程列表路径不匹配。');publish({items:append?[...state.items,...items]:items,loading:false,nextCursor:result.next_cursor||null,partial:result.scan_complete===false,truncated:result.truncated===true});return result;}catch(error){if(current(record)&&ticket===listingSerial&&error?.name!=='AbortError')publish({loading:false,error:message(error)});throw error;}}
        async function tree(path='',cursor=null){const record=scope();if(!relative(path)||!state.rootId)throw new Error('请先选择一个远程目录。');publish({query:'',path,...(!cursor?{items:[]}: {})});return listing('tree',{root_id:state.rootId,path,cursor},Boolean(cursor));}
        async function chooseRoot(rootId){const record=scope();if(rootId!==null&&!record.scope.roots.some(item=>item.root_id===rootId))throw new Error('目录已变化。');cancel('listing');publish({rootId,path:'',items:[],nextCursor:null});if(rootId)return tree('');publish({query:'',loading:false});}
        async function search(query){query=String(query||'').trim();const record=scope(),ticket=++listingSerial;cancel('listing');publish({query,items:[],loading:false,error:''});if(!query)return state.rootId?tree(''):null;if(query==='~'||query.startsWith('~/')||absolute(query)){publish({loading:true});try{const result=await metadata(query,'listing');const item=result.item;publish({items:item.exists===false?[]:[{...item,label:item.path.split('/').pop()||item.path,absolute:true}],error:''});return result;}catch(error){if(current(record)&&ticket===listingSerial&&error?.name!=='AbortError')publish({error:message(error)});throw error;}finally{if(current(record)&&ticket===listingSerial)publish({loading:false});}}return listing('search',{root_id:state.rootId,query});}
        async function metadata(path,slot='open'){const record=scope();const result=await call(slot,'/remote-file-scopes/'+encodeURIComponent(record.scope.scope_id)+'/metadata',{record,method:'POST',body:{path},scoped:true});const item=result.item,expected=path==='~'||path.startsWith('~/')?record.scope.home+path.slice(1):path;if(!item||!absolute(item.path)||item.path!==expected.replace(/\/$/,'')&&item.path!==expected||item.exists!==false&&!['file','directory'].includes(item.kind)||item.kind==='file'&&!validId(item.file_token))throw new Error('远程文件元数据无效。');return result;}
        const editorAvailable=()=>Boolean(remoteEditor&&api()?.status?.capabilities?.remote_file_edit===true);
        function retireEditors(){const entries=[...editors.values()];editors.clear();for(const entry of entries)entry.controller.retire();}
        const editorCurrent=entry=>current(entry.record)&&entry.record.scope===entry.source&&editors.get(entry.tab.key)===entry&&state.tabs.includes(entry.tab)&&editorAvailable();
        function validateEditor(read,file){const bom=read?.encoding==='utf-8-sig'?3:0;if(read?.path!==file.path||read.file_token!==file.file_token||read.kind!=='file'||!Array.isArray(read.identity)||read.identity.length!==2||read.identity.some(value=>!Number.isSafeInteger(value)||value<0)||typeof read.content!=='string'||read.content.includes('\0')||!['utf-8','utf-8-sig'].includes(read.encoding)||!Number.isInteger(read.size)||read.size<0||read.size>20971520||new TextEncoder().encode(read.content).length+bom!==read.size||!/^[a-f0-9]{64}$/.test(read.revision)||typeof read.editable!=='boolean'||read.editable&&read.size>10485760||read.editable&&!validId(read.editor_token)||!read.editable&&read.editor_token!=null)throw new Error('远程编辑响应无效。');return read;}
        async function readEditor(file,record,source,slot='open'){const result=await call(slot,'/remote-file-scopes/'+encodeURIComponent(source.scope_id)+'/editor/read',{record,method:'POST',body:{file_token:file.file_token},scoped:true}).catch(error=>{let code=error?.message;try{const data=JSON.parse(error?.diagnostic||'null');code=data?.error_diagnostic||data?.detail||code;}catch(_){}if(code==='too_large')throw new Error('远程文本超过 20 MiB，无法在编辑器中打开。',{cause:error});throw error;});return validateEditor(result.item,file);}
        async function refreshEditor(entry){if(!editorCurrent(entry))throw new Error('文件视图已变化，请重新打开以保留的草稿继续。');if(entry.savedReadId){const result=await call('editor-refresh-'+entry.tab.key,'/remote-file-scopes/'+encodeURIComponent(entry.source.scope_id)+'/editor/read-saved',{record:entry.record,method:'POST',body:{saved_request_id:entry.savedReadId},scoped:true});if(!editorCurrent(entry))throw new DOMException('文件视图已变化。','AbortError');if(!validId(result.item?.file_token))throw new Error('已保存文件的授权无效。');return validateEditor(result.item,{path:entry.tab.path,file_token:result.item.file_token});}const meta=entry.tab.languageTarget?{item:{path:entry.tab.path,file_token:entry.tab.file_token}}:await metadata(entry.tab.path,'editor-refresh-'+entry.tab.key);if(!editorCurrent(entry)||meta.item.exists===false)throw new Error('远程文件已变化。');const read=await readEditor(meta.item,entry.record,entry.source,'editor-refresh-'+entry.tab.key);if(!editorCurrent(entry))throw new DOMException('文件视图已变化。','AbortError');return read;}
        function validateReceipt(result,entry,requestId){if(scopeFields.some(key=>result?.[key]!==entry.source[key])||result?.request_id!==requestId)throw new Error('远程保存响应范围不匹配。');const item=result.item;if(!item||!['saved','conflict','not_applied','unknown','pending'].includes(item.outcome)||typeof item.scope_current!=='boolean'||item.applied!==(item.outcome==='saved'?true:['conflict','not_applied'].includes(item.outcome)?false:null))throw new Error('远程保存结果无效。');if(item.outcome==='saved'&&(item.path!==entry.tab.path||!/^[a-f0-9]{64}$/.test(item.revision)||!['utf-8','utf-8-sig'].includes(item.encoding)||!Number.isSafeInteger(item.size)||item.size<0||item.size>10485760))throw new Error('远程保存文件不匹配。');return item;}
        async function saveEditor(entry,value){if(!editorCurrent(entry))return {outcome:'not_applied',applied:false,scope_current:false};const id=random(),slot='editor-save-'+entry.tab.key,work={record:entry.record,controller:new AbortController(),requestId:id};entry.lastSave=id;pending.set(slot,work);try{const response=await entry.record.api.call('/remote-file-scopes/'+encodeURIComponent(entry.source.scope_id)+'/editor/save',{method:'POST',body:{...auth(entry.record),request_id:id,...value},signal:work.controller.signal,refreshToken:false}),item=validateReceipt(response,entry,id);if(!editorCurrent(entry))return {...item,scope_current:false,editor_token:undefined,file_token:undefined};if(item.outcome==='saved'&&item.scope_current){if(!validId(item.editor_token)||!validId(item.file_token))throw new Error('保存后文件授权无效。');}if(item.outcome==='not_applied'&&['file_token_invalid','file_changed'].includes(item.reason)&&item.scope_current)return {...item,refresh_required:true};return item;}catch(error){let code=error?.message;try{const diagnostic=JSON.parse(error?.diagnostic||'null');code=diagnostic?.error_diagnostic||diagnostic?.detail||code;}catch(_){}if(error?.status===409&&code==='editor_token_invalid')return {outcome:'not_applied',applied:false,scope_current:editorCurrent(entry),refresh_required:true};if(error?.status===413||error?.status===400&&code==='too_large')return {outcome:'not_applied',applied:false,scope_current:editorCurrent(entry),message:'本版本远程写入最多支持 10 MiB；修改仍保留。'};throw error;}finally{if(pending.get(slot)===work)pending.delete(slot);}}
        function bindEditor(tab,read,record,source){const ctx=context(),draftKey=JSON.stringify([ctx.owner,ctx.conversationId||null,ctx.projectId||null,source.host_id,tab.path]),entry={tab,record,source,controller:null,lastSave:null};draftOwners.set(draftKey,entry);entry.controller=remoteEditor.createState({read,draft:drafts.get(draftKey)||null,timers:editTimers,save:value=>saveEditor(entry,value),refresh:()=>refreshEditor(entry),onDraft:value=>{if(draftOwners.get(draftKey)!==entry)return;if(value)drafts.set(draftKey,value);else drafts.delete(draftKey);},onChange:value=>{tab.editorState=value;tab.contents=value.content;if(editors.get(tab.key)===entry&&current(record)&&record.scope===source){if(tab.file_token!==value.file_token)entry.savedReadId=null;tab.revision=value.revision;tab.file_token=value.file_token;}if(editors.get(tab.key)===entry&&current(record)&&record.scope===source)publish({tabs:[...state.tabs]});}});tab.editorState=entry.controller.state();tab.contents=tab.editorState.content;editors.set(tab.key,entry);return tab;}
        function editTab(key,value){const entry=editors.get(key);return Boolean(entry&&editorCurrent(entry)&&entry.controller.edit(value));}
        async function saveTab(key=state.activeTab){const entry=editors.get(key);return entry?entry.controller.saveUntilClean():true;}
        async function prepareMarkdownSource(key=state.activeTab){
            const entry=editors.get(key);if(!entry||!editorCurrent(entry)||state.activeTab!==key)throw new DOMException('文件打开已取消。','AbortError');
            const content=entry.controller.state().content;
            const isCurrent=()=>editorCurrent(entry)&&state.activeTab===key&&entry.controller.state().content===content;
            if(!await entry.controller.saveUntilClean())throw new Error('请先保存或核对文件修改，再打开预览或链接。');
            if(!isCurrent())throw new DOMException('文件内容或来源已变化。','AbortError');
            const context=markdownContext(entry.tab);
            return {context,isCurrent:()=>isCurrent()&&markdownCurrent(context)};
        }
        async function openEditorLink(key,reference){const prepared=await prepareMarkdownSource(key);return openMarkdownLink(reference,prepared);}
        async function recoverTab(key=state.activeTab){const entry=editors.get(key);if(!entry||!editorCurrent(entry))return false;let receipt=null;if(entry.controller.state().phase==='unknown'&&entry.lastSave){const response=await entry.record.api.call('/remote-file-scopes/'+encodeURIComponent(entry.source.scope_id)+'/editor/outcome',{method:'POST',body:{client_scope:entry.record.client,scope_epoch:entry.source.scope_epoch,request_id:entry.lastSave},refreshToken:false});receipt=validateReceipt(response,entry,entry.lastSave);if(!editorCurrent(entry))return false;if(receipt.outcome==='saved'&&receipt.applied===true)entry.savedReadId=entry.lastSave;}return entry.controller.recover(receipt);}
        async function reconnectTab(key=state.activeTab){const tab=state.tabs.find(tab=>tab.key===key),record=scope();if(!tab)return false;const hostId=record.scope.host_id,path=tab.path,keyBefore=record.key;await refresh();if(!current(record)||record.key!==keyBefore)return false;await selectHost(hostId);if(!current(record)||record.key!==keyBefore)return false;return openItem({absolute:true,path});}
        async function compareTab(key=state.activeTab){const entry=editors.get(key);return Boolean(entry&&editorCurrent(entry))&&entry.controller.compareDisk();}
        function resolveTab(choice,key=state.activeTab){const entry=editors.get(key);return Boolean(entry&&editorCurrent(entry)&&entry.controller.resolve(choice));}
        async function flushEditors(){for(;;){const entry=[...editors.values()].find(value=>{const current=value.controller.state();return current.dirty||current.saving||['unknown','conflict'].includes(current.phase);});if(!entry)return true;if(!await entry.controller.saveUntilClean())return false;}}
        function hasUnsaved(){return drafts.size>0||[...editors.values()].some(entry=>{const value=entry.controller.state();return value.dirty||value.saving||['unknown','conflict'].includes(value.phase);});}
        async function prepare(){if(!await flushEditors()||hasUnsaved())throw new Error('远程文件仍有未保存或未确认的修改，请回到对应聊天核对后重试。');return true;}
        function resumeEditors(){for(const entry of editors.values()){entry.controller.pause(false);if(!entry.selection?.models)entry.selection=null;}}
        const markdownAvailable=()=>api()?.status?.capabilities?.remote_markdown===true;
        const markdownFile=path=>/\.(md|markdown)$/i.test(path);
        function cancelMarkdown(){cancelQueuedImages();for(const slot of [...pending.keys()])if(slot.startsWith('markdown-'))cancel(slot);}
        async function openItem(item){
            const record=scope(),source=record.scope,path=item.absolute?item.path:item.root.replace(/\/$/,'')+'/'+item.path,ticket=++openSerial;
            if(!absolute(path))throw new Error('远程路径无效。');
            cancelMarkdown();
            openingKey=JSON.stringify([source.host_id,source.scope_id,path]);
            const metadataResult=await metadata(path),file=metadataResult.item;if(file.exists===false)throw new Error('文件不存在。');
            return openTarget(file,record,source,ticket);
        }
        async function openTarget(file,record,source,ticket,location={},originCurrent=null,preparedRead=null){
            if(ticket!==openSerial||originCurrent&&!originCurrent())throw new DOMException('文件打开已取消。','AbortError');
            if(!current(record)||record.scope!==source)throw new DOMException('文件打开已取消。','AbortError');
            if(file.kind==='directory'){const selected=source.roots.filter(entry=>file.path===entry.path||file.path.startsWith(entry.path.replace(/\/$/,'')+'/')).sort((a,b)=>b.path.length-a.path.length)[0];if(!selected)throw new Error('该目录不在授权范围内。');publish({rootId:selected.root_id});await tree(file.path===selected.path?'':file.path.slice(selected.path.replace(/\/$/,'').length+1));return {directory:true};}
            const existingKey=JSON.stringify([source.host_id,source.scope_id,file.path]),existing=state.tabs.find(tab=>tab.key===existingKey);
            if(existing?.editorState){existing.location=location;openingKey=null;publish({activeTab:existingKey});return existing;}
            if(editorAvailable()){
                const read=preparedRead||await readEditor(file,record,source);
                try{if(markdownFile(file.path))await root.ChatFileMarkdownEditor?.prepare?.();}catch(error){if(!current(record)||record.scope!==source||ticket!==openSerial||originCurrent&&!originCurrent())throw new DOMException('文件打开已取消。','AbortError');throw error;}
                if(!current(record)||record.scope!==source||ticket!==openSerial||originCurrent&&!originCurrent())throw new DOMException('文件打开已取消。','AbortError');
                const tab={key:existingKey,path:read.path,contents:read.content,revision:read.revision,scope_id:source.scope_id,file_token:read.file_token,location,...(preparedRead&&read.languageTarget!==false?{languageTarget:true,languageRoot:read.root,languageRootId:read.root_id}:{})};bindEditor(tab,read,record,source);openingKey=null;publish({tabs:[...state.tabs.filter(item=>item.key!==tab.key),tab],activeTab:tab.key,error:''});return tab;
            }
            const markdown=markdownAvailable()&&markdownFile(file.path),limit=markdown?1048576:65536;
            const response=await call('open','/remote-file-scopes/'+encodeURIComponent(source.scope_id)+(markdown?'/markdown/read':'/read'),{record,method:'POST',body:{file_token:file.file_token},scoped:true}).catch(error=>{throw markdown?markdownFailure(error,'read'):error;}),read=response.item;
            if(read?.path!==file.path||read.file_token!==file.file_token||typeof read.data!=='string'||!Number.isInteger(read.size)||read.size<0||read.size>limit||!/^[a-f0-9]{64}$/.test(read.revision))throw new Error('远程文件读取结果无效。');
            const decoded=root.atob(read.data);if(decoded.length!==read.size)throw new Error('远程文件长度不匹配。');
            const bytes=Uint8Array.from(decoded,char=>char.charCodeAt(0));if(bytes.includes(0))throw new Error('此文件是二进制文件，当前远程视图仅支持只读文本。');
            let contents;try{contents=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch(_){throw new Error('当前远程视图仅支持 UTF-8 文本。');}
            if(!current(record)||record.scope!==source||ticket!==openSerial||originCurrent&&!originCurrent())throw new DOMException('文件打开已取消。','AbortError');
            const key=JSON.stringify([source.host_id,source.scope_id,read.path]),tab={key,path:read.path,contents,revision:read.revision,scope_id:source.scope_id,file_token:read.file_token,location};
            openingKey=null;publish({tabs:[...state.tabs.filter(item=>item.key!==key),tab],activeTab:key,error:''});return tab;
        }
        function selectionEntry(tab){
            const entry=editors.get(tab?.key);
            if(!entry||!editorCurrent(entry)||state.activeTab!==tab.key||state.host?.kind!=='wsl'
                ||api()?.status?.capabilities?.wsl_editor_selection_edit!==true||tab.editorState.readOnly
                ||tab.editorState.saving||!['clean','dirty'].includes(tab.editorState.phase))return null;
            return entry;
        }
        function sameGrant(entry,grant){
            return selectionEntry(entry.tab)===entry&&entry.selection===grant&&entry.tab.file_token===grant.fileToken
                &&entry.controller.editorGrant()===grant.editorToken;
        }
        function selectionRequest(entry,grant,action,extra={},signal){
            return call(action+'-'+entry.tab.key,'/remote-file-scopes/'+encodeURIComponent(entry.source.scope_id)+'/editor/'+action,{
                record:entry.record,method:'POST',scoped:true,signal,body:{file_token:grant.fileToken,editor_token:grant.editorToken,...extra}
            });
        }
        function selectionContext(tab){
            const entry=selectionEntry(tab);
            if(!entry)return null;
            const editorToken=entry.controller.editorGrant(),fileToken=tab.file_token;
            if(!validId(editorToken)||!validId(fileToken))return null;
            if(!entry.selection||entry.selection.fileToken!==fileToken||entry.selection.editorToken!==editorToken){
                const grant=entry.selection={editorToken,fileToken,models:null,model:null};
                selectionRequest(entry,grant,'selection-edit-capabilities').then(({item})=>{
                    if(!sameGrant(entry,grant)){if(entry.selection===grant)entry.selection=null;return;}
                    if(item?.path!==tab.path||item.available!==true||!Array.isArray(item.models)
                        ||!item.models.every(model=>typeof model==='string'&&model.trim())||!item.models.includes(item.model))return;
                    grant.models=item.models;grant.model=item.model;publish({});
                }).catch(()=>{});
            }
            return entry.selection.models?entry.selection:null;
        }
        async function generateSelection(tab,selection,signal){
            const entry=selectionEntry(tab),grant=entry?.selection;
            if(!grant?.models||!sameGrant(entry,grant)||selection.provider!=='wsl'||selection.file_path!==tab.path
                ||!grant.models.includes(selection.model))throw new Error('远程文件授权或模型已变化，请重新选择。');
            const {item}=await selectionRequest(entry,grant,'selection-edit',{selection},signal);
            if(!sameGrant(entry,grant)||item?.path!==tab.path||item.model!==selection.model||typeof item.replacement_text!=='string')
                throw new Error('远程选区编辑响应不匹配。');
            return {replacement_text:item.replacement_text,model:item.model};
        }
        function languageContext(tab){
            const entry=editors.get(tab?.key);if(!entry||!editorCurrent(entry))return null;
            const selected=entry.source.roots.filter(row=>tab.path===row.path||tab.path.startsWith(row.path.replace(/\/$/,'')+'/')).sort((a,b)=>b.path.length-a.path.length)[0];
            return {owner:context().owner,scope:JSON.stringify([entry.record.key,entry.source.scope_id,entry.source.scope_epoch]),...Object.fromEntries(scopeFields.map(key=>[key,entry.source[key]])),
                tab_key:tab.key,path:tab.path,absolute_path:tab.path,file_token:tab.file_token,root:tab.languageRoot||selected?.path||null,root_id:tab.languageRootId||selected?.root_id||null,
                languageTarget:tab.languageTarget===true,contents:tab.contents,savedContent:tab.editorState.baseContent,revision:tab.revision,editable:!tab.editorState.readOnly,blameAvailable:false};
        }
        function languageCurrent(value){
            const tab=state.tabs.find(item=>item.key===value?.tab_key),actual=languageContext(tab);
            return Boolean(actual&&actual.owner===value.owner&&actual.scope===value.scope&&actual.path===value.path&&actual.file_token===value.file_token&&scopeFields.every(key=>actual[key]===value[key]));
        }
        async function languageRequest(path,body,c,{raw=false,signal}={}){
            if(!languageCurrent(c))throw new DOMException('远程文件授权已变化。','AbortError');
            const action=path.replace(/^\/language\//,'');if(!['capabilities','hover','locations','document','document-update'].includes(action)||path!=='/language/'+action||raw!==(action==='document'))throw new Error('远程代码智能操作无效。');
            if(body.path!==c.path||Object.hasOwn(body,'target'))throw new Error('远程文件来源不匹配。');
            const record=view,source=record.scope,id=random(),slot='language-'+id,work={record,controller:new AbortController(),requestId:id,stream:true};pending.set(slot,work);
            let reader=null,finished=false;
            const finish=()=>{if(finished)return;finished=true;signal?.removeEventListener('abort',abort);if(pending.get(slot)===work)pending.delete(slot);};
            const abort=()=>{work.controller.abort();reader?.cancel().catch(()=>{});finish();};signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
            const valid=()=>!work.controller.signal.aborted&&current(record)&&record.scope===source&&languageCurrent(c);
            const unwrap=(response,event=null)=>{
                if(!valid())throw new DOMException('远程文件授权已变化。','AbortError');
                if(scopeFields.some(key=>response?.[key]!==source[key])||response.request_id!==id||!response.item||event!=='error'&&response.item.path!==c.path)throw new Error('远程代码智能响应范围不匹配。');
                const item={...response.item,...Object.fromEntries(scopeFields.map(key=>[key,source[key]]))};
                if(action==='locations'&&Array.isArray(item.locations))item.locations=item.locations.map(row=>({...row,...Object.fromEntries(scopeFields.map(key=>[key,source[key]]))}));
                return item;
            };
            try{
                if(!valid())throw new DOMException('远程文件请求已取消。','AbortError');
                const parameters={...body};delete parameters.path;
                const response=await record.api.call('/remote-file-scopes/'+encodeURIComponent(source.scope_id)+path,{method:'POST',body:{...auth(record),request_id:id,file_token:c.file_token,...parameters},signal:work.controller.signal,raw,refreshToken:false});
                if(!raw){const value=unwrap(response);finish();return value;}
                if(!valid()||!response.headers?.get('content-type')?.includes('text/event-stream')||!response.body?.getReader){response.body?.cancel?.().catch(()=>{});throw new Error('远程语言文档连接不可用。');}
                reader=response.body.getReader();const decoder=new TextDecoder(),encoder=new TextEncoder();let buffer='';
                const stream=new ReadableStream({async pull(controller){try{
                    for(;;){if(!valid())throw new DOMException('远程文件授权已变化。','AbortError');let boundary=buffer.indexOf('\n\n');
                        if(boundary>=0){const frame=buffer.slice(0,boundary);buffer=buffer.slice(boundary+2);const lines=frame.split('\n'),event=lines.find(line=>line.startsWith('event:'))?.slice(6).trim();if(!event)continue;
                            if(!['ready','status','error'].includes(event))throw new Error('远程语言文档通知无效。');const value=unwrap(JSON.parse(lines.filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n')),event);
                            controller.enqueue(encoder.encode('event: '+event+'\ndata: '+JSON.stringify(value)+'\n\n'));return;}
                        const chunk=await reader.read();if(chunk.done){finish();controller.close();return;}buffer=(buffer+decoder.decode(chunk.value,{stream:true})).replace(/\r\n/g,'\n');
                    }
                }catch(error){abort();controller.error(error);}},cancel(){abort();}});
                return new Response(stream,{headers:{'content-type':'text/event-stream'}});
            }catch(error){abort();throw error;}
        }
        async function openLanguageLocation(location,c){
            if(!languageCurrent(c)||scopeFields.some(key=>location?.[key]!==c[key])||!absolute(location?.path)||!location.range)throw new Error('远程代码位置已失效。');
            const record=scope(),source=record.scope,existing=state.tabs.find(tab=>tab.path===location.path&&tab.scope_id===source.scope_id),position={line:location.range.start.line+1,column:location.range.start.character+1,end_line:location.range.end.line+1,end_column:location.range.end.character+1};
            if(existing?.editorState){existing.location=position;activateTab(existing.key);return true;}
            if(!validId(location.target)&&!validId(location.file_token))throw new Error('远程代码位置授权已失效，请重新查找。');
            const ticket=++openSerial;cancelMarkdown();openingKey=JSON.stringify([source.host_id,source.scope_id,location.path]);
            if(!validId(location.target)){const file={path:location.path,kind:'file',file_token:location.file_token};const read=await readEditor(file,record,source);return Boolean(await openTarget(file,record,source,ticket,position,()=>languageCurrent(c),{...read,languageTarget:location.languageTarget===true,root:location.root,root_id:location.root_id}));}
            const result=await call('open','/remote-file-scopes/'+encodeURIComponent(source.scope_id)+'/language/read',{record,method:'POST',body:{target:location.target},scoped:true});
            const read=validateEditor(result.item,{path:location.path,file_token:result.item?.file_token});
            if(!validId(read.file_token)||!absolute(read.root)||!validId(read.root_id)||!source.roots.some(row=>row.root_id===read.root_id&&row.path===read.root)||read.roots_revision!==source.scope_id)throw new Error('远程代码位置授权响应无效。');
            return Boolean(await openTarget({path:read.path,kind:'file',file_token:read.file_token},record,source,ticket,position,()=>languageCurrent(c),read));
        }

        function markdownContext(tab){const record=scope();if(!markdownAvailable()||state.activeTab!==tab?.key||!state.tabs.includes(tab)||!markdownFile(tab.path))throw new Error('Markdown 来源已变化。');return {tab_key:tab.key,source_revision:tab.revision,source:{...Object.fromEntries(scopeFields.map(key=>[key,record.scope[key]])),file_token:tab.file_token,path:tab.path}};}
        function markdownCurrent(context){sync();const tab=state.tabs.find(tab=>tab.key===state.activeTab);return Boolean(view&&current(view)&&view.scope&&markdownAvailable()&&tab&&context?.tab_key===tab.key&&context.source_revision===tab.revision&&context.source?.path===tab.path&&context.source.file_token===tab.file_token&&scopeFields.every(key=>context.source[key]===view.scope[key]));}
        async function markdownRequest(action,reference,{context,signal}){
            if(!markdownCurrent(context))throw new DOMException('Markdown 来源已变化。','AbortError');
            const record=scope(),result=await call('markdown-'+action+'-'+random(),'/remote-file-scopes/'+encodeURIComponent(record.scope.scope_id)+'/markdown/'+action,{record,method:'POST',scoped:true,signal,body:{file_token:context.source.file_token,source_revision:context.source_revision,reference}}).catch(error=>{throw markdownFailure(error,action);});
            if(!markdownCurrent(context))throw new DOMException('Markdown 来源已变化。','AbortError');
            const item=result.item;if(item?.reference!==reference||item.source_revision!==context.source_revision)throw new Error('Markdown 响应来源不匹配。');return item;
        }
        function pumpImages(){
            while(activeImages<2&&imageQueue.length){
                const job=imageQueue.shift();job.detach();
                if(job.options.signal?.aborted||!markdownCurrent(job.options.context)){job.reject(new DOMException('图片读取已取消。','AbortError'));continue;}
                activeImages++;
                markdownRequest('image',job.reference,job.options).then(item=>{if(!Number.isInteger(item.size)||item.size<0||item.size>50*1024*1024||typeof item.mime_type!=='string'||typeof item.contents_base64!=='string')throw new Error('远程图片响应无效。');return item;}).then(job.resolve,job.reject).finally(()=>{activeImages--;pumpImages();});
            }
        }
        function readMarkdownImage(reference,options){
            return new Promise((resolve,reject)=>{
                if(options.signal?.aborted||!markdownCurrent(options.context)){reject(new DOMException('图片读取已取消。','AbortError'));return;}
                const job={reference,options,resolve,reject,detach:()=>options.signal?.removeEventListener('abort',abort)},abort=()=>{const index=imageQueue.indexOf(job);if(index>=0){imageQueue.splice(index,1);job.detach();reject(new DOMException('图片读取已取消。','AbortError'));}};
                options.signal?.addEventListener('abort',abort,{once:true});imageQueue.push(job);pumpImages();
            });
        }
        async function openMarkdownLink(reference,options){
            const item=await markdownRequest('link',reference,options),file=item.target,location=item.location;
            if(options.signal?.aborted||!markdownCurrent(options.context)||options.isCurrent&&!options.isCurrent())throw new DOMException('文件打开已取消。','AbortError');
            if(!file||!absolute(file.path)||!['file','directory'].includes(file.kind)||file.kind==='file'&&!validId(file.file_token)||!location||typeof location!=='object'||Array.isArray(location)||Object.entries(location).some(([key,value])=>!['line','column','end_line','end_column'].includes(key)||!Number.isSafeInteger(value)||value<0))throw new Error('远程文件链接响应无效。');
            const record=scope(),source=record.scope,ticket=++openSerial;
            cancelMarkdown();openingKey=JSON.stringify([source.host_id,source.scope_id,file.path]);
            return openTarget(file,record,source,ticket,location,options.isCurrent);
        }
        async function reopenTab(path,index,source){
            if(!source || scope().scope!==source)return false;
            const ticket=++openSerial;cancelMarkdown();const record=view;
            const metadataResult=await metadata(path),file=metadataResult.item;
            if(file.exists===false || file.kind!=='file' || record.scope!==source || ticket!==openSerial)return false;
            const tab=await openTarget(file,record,source,ticket);
            if(!tab || !current(record) || record.scope!==source || state.activeTab!==tab.key)return false;
            const tabs=state.tabs.filter(item=>item.key!==tab.key);tabs.splice(Math.min(index,tabs.length),0,tab);publish({tabs});return true;
        }
        function activateTab(key){if(key!==null && !state.tabs.some(tab=>tab.key===key))return false;scope();openSerial++;openingKey=null;cancel('open');cancelMarkdown();publish({activeTab:key});return true;}
        function clearLocation(){const tab=state.tabs.find(tab=>tab.key===state.activeTab);if(tab)tab.location={};publish({tabs:[...state.tabs]});}
        function removeTab(key){const entry=editors.get(key);if(entry){cancel('selection-edit-capabilities-'+key);cancel('selection-edit-'+key);editors.delete(key);entry.controller.discard();entry.controller.retire();}if(state.activeTab===key)cancelMarkdown();if(openingKey===key){openSerial++;openingKey=null;cancel('open');}const tabs=state.tabs.filter(tab=>tab.key!==key);publish({tabs,activeTab:state.activeTab===key?tabs.at(-1)?.key||null:state.activeTab});}
        function closeTab(key,{confirmDiscard=async()=>false}={}){const entry=editors.get(key),current=entry?.controller.state();if(!entry||!current.dirty&&!current.saving&&!['unknown','conflict'].includes(current.phase))return removeTab(key);return (async()=>{if(await entry.controller.saveUntilClean()){if(editors.get(key)===entry&&editorCurrent(entry))removeTab(key);return true;}if(editors.get(key)!==entry||!editorCurrent(entry))return false;if(!await confirmDiscard(entry.tab)||editors.get(key)!==entry||!editorCurrent(entry))return false;removeTab(key);return true;})();}
        async function disconnect(host=state.host){if(!host)return;const record=await ensure();if(record.scope?.host_id===host.host_id){retireEditors();cancelAll();revoke(record);record.scope=null;publish({scope:null,items:[],tabs:[],activeTab:null,loading:false});}await call('disconnect','/remote-file-hosts/'+encodeURIComponent(host.host_id)+'/disconnect',{record,method:'POST',body:{config_revision:host.config_revision}});return refresh();}
        async function probe(address,port){const id=random();return call('probe','/remote-hosts/probe',{method:'POST',body:{address,port,request_id:id},cancelPath:'/remote-hosts/probes/'+encodeURIComponent(id)});}
        function cancelWslForm(){wslCatalog=null;cancel('wsl-discover');cancel('wsl-save');}
        async function discoverWsl(){
            cancelWslForm();const record=await ensure(),result=await call('wsl-discover','/remote-hosts/wsl-distributions',{record,method:'POST',body:{}}),rows=result?.distributions;
            if(!Array.isArray(rows)||rows.length>64||rows.some(row=>!validId(row?.discovery_id)||typeof row.name!=='string'||!row.name||row.name.length>256||/[\x00-\x1f\\/]/.test(row.name)||row.version!==2||typeof row.state!=='string'||typeof row.default!=='boolean')||new Set(rows.map(row=>row.discovery_id)).size!==rows.length)throw new Error('WSL 发行版列表响应无效。');
            wslCatalog={record,rows};return rows;
        }
        async function saveWslHost(values,host=null){
            const record=await ensure(),choice=wslCatalog?.record===record&&wslCatalog.rows.find(row=>row.discovery_id===values.discovery_id);
            if(!choice||host&&host.kind!=='wsl')throw new Error(errorMessages.wsl_discovery_required);
            const result=await call('wsl-save','/remote-hosts/wsl'+(host?'/'+encodeURIComponent(host.host_id):''),{record,method:host?'PUT':'POST',body:{revision:state.revision,...values,...(host?{config_revision:host.config_revision}:{})}});
            validateHost(result?.host);if(result.host.kind!=='wsl'||result.host.distribution!==choice.name||host&&result.host.host_id!==host.host_id)throw new Error('WSL 主机保存响应无效。');
            await refresh();if(!current(record))throw new DOMException('页面身份已变化。','AbortError');return result.host;
        }
        async function saveHost(values,host=null){const result=await call('save-host','/remote-hosts'+(host?'/'+encodeURIComponent(host.host_id):''),{method:host?'PUT':'POST',body:{revision:state.revision,...values,...(host?{config_revision:host.config_revision}: {})}});validateHost(result?.host);await refresh();return result.host;}
        async function deleteHost(host){const record=await ensure();if(record.scope?.host_id===host.host_id){retireEditors();cancelAll();revoke(record);record.scope=null;publish({scope:null,host:null,items:[],tabs:[],activeTab:null});}await call('delete-host','/remote-hosts/'+encodeURIComponent(host.host_id),{method:'DELETE',body:{revision:state.revision,config_revision:host.config_revision}});return refresh();}
        function pause({preserveSaves=false}={}){cancelWslForm();for(const entry of editors.values())entry.controller.pause();listingSerial++;openSerial++;openingKey=null;if(view)view.serial++;cancelQueuedImages();for(const slot of [...pending.keys()])if(!slot.startsWith('language-')&&(!preserveSaves||!slot.startsWith('editor-save-')&&!slot.startsWith('editor-refresh-')))cancel(slot);publish({loading:false});}
        function dispose(){if(disposed)return;retire();disposed=true;}
        return {selectionContext,generateSelection,languageContext,languageCurrent,languageRequest,openLanguageLocation,available,editorAvailable,hasUnsaved,prepare,prepareMarkdownSource,openEditorLink,editTab,saveTab,recoverTab,reconnectTab,compareTab,resolveTab,flushEditors,resumeEditors,refresh,selectHost,chooseRoot,tree,search,openItem,activateTab,closeTab,reopenTab,clearLocation,markdownContext,markdownCurrent,readMarkdownImage,openMarkdownLink,disconnect,probe,saveHost,deleteHost,discoverWsl,saveWslHost,cancelWslForm,cancelProbe:()=>cancel('probe'),pause,sync,dispose,state:()=>state};
    }
    function create({context,api,session,closedTabs=null,isActive=()=>true,document:doc=root.document,onLocal=()=>{},onActionsChange=()=>{},richView=null,getRichContext=()=>null}){
        const win=doc.defaultView||root,make=(tag,cls,text)=>{const node=doc.createElement(tag);node.className=cls||'';if(text!==undefined)node.textContent=text;return node;};
        const dialog=make('dialog','chat-remote-files');dialog.setAttribute('aria-label','远程文件');
        const header=make('header'),title=make('h2','','远程文件'),local=make('button','','本机文件'),manage=make('button','','管理文件主机'),dismiss=make('button','','关闭');header.append(title,local,manage,dismiss);
        const hint=make('p','remote-hint','聊天仍在当前执行位置运行。');
        const controls=make('div','remote-controls'),hosts=make('select'),roots=make('select'),query=make('input');hosts.setAttribute('aria-label','远程主机');roots.setAttribute('aria-label','远程目录');query.type='search';query.placeholder='搜索文件，或输入 /绝对路径、~/路径';query.setAttribute('aria-label','搜索远程文件');controls.append(hosts,roots,query);
        const up=make('button','','上一级'),crumb=make('span','remote-path'),status=make('p','remote-status'),listing=make('div','remote-results'),more=make('button','','加载更多'),tabbar=make('div','remote-tabs'),content=make('pre','remote-content');status.setAttribute('role','status');content.tabIndex=0;content.setAttribute('aria-label','远程文件内容，只读');tabbar.setAttribute('role','tablist');listing.setAttribute('aria-label','远程文件列表');
        const markdownContent=make('div','remote-content remote-markdown chat-markdown pw-file-rich'),richToggle=make('button','','停用富预览'),previewToggle=make('button','','预览');markdownContent.tabIndex=0;markdownContent.hidden=true;markdownContent.setAttribute('role','document');markdownContent.setAttribute('aria-label','远程 Markdown 富预览');richToggle.type=previewToggle.type='button';richToggle.hidden=previewToggle.hidden=true;
        const nav=make('div','remote-controls');nav.append(up,crumb);const editorBar=make('div','remote-editor-actions pw-toolbar'),editorStatus=make('span','remote-editor-status'),saveFile=make('button','','保存'),checkSave=make('button','','检查保存结果'),compareDisk=make('button','','读取磁盘并比较'),reconnectFile=make('button','','重新连接并打开'),editorHost=make('div','remote-editor'),conflict=make('section','remote-conflict'),conflictTitle=make('h3','','磁盘上的文件已变化'),diskText=make('pre'),localText=make('pre'),keepLocal=make('button','','保留本地修改'),useDisk=make('button','','使用磁盘内容');editorStatus.setAttribute('role','status');editorHost.setAttribute('aria-label','远程文件编辑器');saveFile.type=checkSave.type=compareDisk.type=reconnectFile.type=keepLocal.type=useDisk.type='button';editorBar.append(editorStatus,saveFile,checkSave,compareDisk,reconnectFile);conflict.append(conflictTitle,make('p','','请比较修改后选择要保留的内容；选择前不会自动保存。'),make('strong','','磁盘内容'),diskText,make('strong','','本地修改'),localText,useDisk,keepLocal);editorBar.hidden=editorHost.hidden=conflict.hidden=true;
        const metadataCard=root.ChatFileFrontmatter?.createCard(doc);
        dialog.append(header,hint,controls,nav,status,listing,more,tabbar,editorBar,richToggle,previewToggle,content,...(metadataCard?[metadataCard.element]:[]),editorHost,conflict,markdownContent);doc.body.append(dialog);
        const discardDialog=make('dialog','chat-remote-discard'),discardTitle=make('h2','','放弃文件修改？'),discardText=make('p','','此文件尚未保存的修改将丢失。'),continueViewing=make('button','','继续查看'),discardChanges=make('button','remote-danger','放弃修改');discardDialog.setAttribute('aria-label','放弃文件修改');discardDialog.append(discardTitle,discardText,continueViewing,discardChanges);doc.body.append(discardDialog);let discardResolve=null;
        function confirmDiscard(){if(discardResolve)return Promise.resolve(false);return new Promise(resolve=>{discardResolve=resolve;discardDialog.showModal();continueViewing.focus();});}
        function finishDiscard(value){const resolve=discardResolve;discardResolve=null;if(discardDialog.open)discardDialog.close();resolve?.(value);}
        continueViewing.onclick=()=>finishDiscard(false);discardChanges.onclick=()=>finishDiscard(true);discardDialog.addEventListener('cancel',event=>{event.preventDefault();finishDiscard(false);});
        const manager=make('dialog','chat-remote-hosts');manager.setAttribute('aria-label','管理文件主机');const hostTitle=make('h2','','管理文件主机'),hostRows=make('div','remote-host-list'),add=make('button','','添加 SSH 主机'),addWsl=make('button','','添加 WSL 发行版'),managerRefresh=make('button','','刷新列表'),managerClose=make('button','','关闭'),hostError=make('p','remote-status');hostError.setAttribute('role','status');manager.append(hostTitle,hostRows,hostError,add,addWsl,managerRefresh,managerClose);doc.body.append(manager);
        const formDialog=make('dialog','chat-remote-host-form');formDialog.setAttribute('aria-label','添加或编辑 SSH 主机');const form=make('form'),formTitle=make('h2','','添加 SSH 主机'),fields={};form.append(formTitle);
        for(const [key,label,type] of [['name','显示名称','text'],['address','主机地址','text'],['port','端口','number'],['username','SSH 用户名','text'],['identity_file','本地私钥文件路径','text'],['allowed_roots','允许浏览的远程目录（每行一个）','textarea']]){const wrap=make('label','',label),input=make(type==='textarea'?'textarea':'input');if(type!=='textarea')input.type=type;input.name=key;input.required=true;input.autocomplete='off';if(key==='port'){input.min='1';input.max='65535';input.value='22';}fields[key]=input;wrap.append(input);form.append(wrap);}
        const authNote=make('p','remote-hint','当前使用私钥文件连接；私钥内容不会显示在页面。远程目录可填 ~。'),probeButton=make('button','','读取主机指纹'),fingerprint=make('code','remote-fingerprint'),confirmLabel=make('label'),confirm=make('input'),save=make('button','','保存并连接'),formClose=make('button','','取消'),formError=make('p','remote-status');confirm.type='checkbox';confirmLabel.append(confirm,doc.createTextNode('我已核对并信任此主机指纹'));probeButton.type=formClose.type='button';save.type='submit';save.disabled=true;form.append(authNote,probeButton,fingerprint,confirmLabel,formError,save,formClose);formDialog.append(form);doc.body.append(formDialog);
        const wslDialog=make('dialog','chat-remote-host-form');wslDialog.setAttribute('aria-label','添加或编辑 WSL 文件主机');const wslForm=make('form'),wslTitle=make('h2','','添加 WSL 文件主机'),wslFields={},wslSelect=make('select'),wslSelectLabel=make('label','','WSL 2 发行版'),wslRefresh=make('button','','刷新发行版'),wslSave=make('button','','保存并连接'),wslClose=make('button','','取消'),wslError=make('p','remote-status');wslError.setAttribute('role','status');wslSelect.required=true;wslSelect.name='distribution';wslSelectLabel.append(wslSelect);wslForm.append(wslTitle,make('p','remote-hint','访问本机已安装的 WSL 2 发行版中的文件。聊天仍在当前执行位置运行。'),wslSelectLabel,wslRefresh);
        for(const [key,label,type] of [['name','显示名称','text'],['username','Linux 用户名','text'],['allowed_roots','允许浏览的 Linux 目录（每行一个）','textarea']]){const wrap=make('label','',label),input=make(type==='textarea'?'textarea':'input');if(type!=='textarea')input.type=type;input.name=key;input.required=true;input.autocomplete='off';if(key==='username')input.placeholder='已存在的 Linux 用户名';if(key==='allowed_roots')input.placeholder='~/project';wslFields[key]=input;wrap.append(input);wslForm.append(wrap);}
        wslRefresh.type=wslClose.type='button';wslSave.type='submit';wslSave.disabled=true;wslForm.append(wslError,wslSave,wslClose);wslDialog.append(wslForm);doc.body.append(wslDialog);
        let wslEditing=null,wslVersion=0,wslRows=[];
        let opened=false,returnFocus=null,returnToSettings=null,editing=null,challenge=null,formVersion=0,queryTimer=null,lifeTimer=null,renderedTabs='',renderedContent='',richSubscription=null,richContextKey=null;
        let editorMount=null,editorKey=null,closing=false,previewKey=null,modeTab=null,previewSerial=0,editorLocation='';const editorCache=new Map(),editorViews=new Map();
        const model=createModel({context,api,session,onChange:render});
        function languageContext(key=editorKey){const entry=editorViews.get(key),tab=model.state().tabs.find(value=>value.key===key),value=model.languageContext(tab);if(!entry?.mount||!value)return null;const editor=entry.mount.view,line=editor.state.doc.lineAt(editor.state.selection.main.head);return {...value,contents:editor.state.sliceDoc(),position:{line:line.number-1,character:editor.state.selection.main.head-line.from},active:opened&&model.state().activeTab===key&&previewKey!==key,documentOpen:root.ChatFileLanguage?.retainLanguageDocument(value)===true};}
        function activeSelectionTab(){return model.state().tabs.find(tab=>tab.key===editorKey&&tab.key===model.state().activeTab);}
        function editorSelectionContext(){
            if(!opened||editorHost.hidden||!editorMount||editorMount.view.state.selection.main.empty)return null;
            const tab=activeSelectionTab(),grant=model.selectionContext(tab);
            if(!grant)return null;
            const source=model.languageContext(tab),chat=root.localAgentChat,target=chat?.wslTarget;
            const preferred=target?.host_id===source.host_id&&target.config_revision===source.config_revision&&target.root===source.root
                ? chat.wslModel?.() : null;
            return {view:editorMount.view,compartment:editorMount.selectionEditCompartment,record:grant,
                path:tab.path,provider:'wsl',model:grant.models.includes(preferred)?preferred:grant.model};
        }
        const selectionEdit=root.ChatFileSelectionEdit?.mount({host:editorHost,getContext:editorSelectionContext,
            generate:(value,signal)=>model.generateSelection(activeSelectionTab(),value,signal),notify:text=>{editorStatus.textContent=text;}});
        const goToLine=root.ChatFileGoToLine?.mount({host:editorHost,getView:()=>opened && !editorHost.hidden ? editorMount?.view : null});
        const languageUI=root.ChatFileLanguage?.mount({host:editorHost,getContext:()=>languageContext(),getDocumentContexts:()=>[...editorViews.keys()].map(key=>languageContext(key)).filter(Boolean),request:(...args)=>model.languageRequest(...args),openLocation:(...args)=>model.openLanguageLocation(...args),onActionsChange,notify:error=>{editorStatus.textContent=error;},document:doc});
        function removeEditor(key){const entry=editorViews.get(key);if(!entry)return;if(editorKey===key){selectionEdit?.suspend();goToLine?.suspend();languageUI?.suspend();editorMount=null;editorKey=null;}editorViews.delete(key);if(entry.mount){editorCache.set(key,entry.mount.snapshot());entry.mount.dispose();}entry.node.remove();}
        function unmountEditor(){selectionEdit?.suspend();goToLine?.suspend();metadataCard?.update(null);if(!editorMount)return;const key=editorKey,entry=editorViews.get(key),keep=root.ChatFileLanguage?.retainLanguageDocument(languageContext(key));languageUI?.suspend();editorMount=null;editorKey=null;if(keep&&entry){entry.node.hidden=true;entry.node.inert=true;}else removeEditor(key);}
        reconnectFile.onclick=()=>run(()=>model.reconnectTab());compareDisk.onclick=()=>run(()=>model.compareTab());saveFile.onclick=()=>run(()=>model.saveTab());checkSave.onclick=()=>run(()=>model.recoverTab());keepLocal.onclick=()=>run(()=>model.resolveTab('local'));useDisk.onclick=()=>run(()=>model.resolveTab('disk'));
        const markdownRenderer=root.ChatFileMarkdownViewer?.create({container:markdownContent,isCurrent:value=>opened&&model.markdownCurrent(value),readImage:(reference,options)=>model.readMarkdownImage(reference,options).catch(error=>{if(error.name!=='AbortError')error.message=message(error);throw error;}),onLink:(reference,options)=>model.openMarkdownLink(reference,options).catch(error=>{if(error.name!=='AbortError')error.message=message(error);throw error;})});
        function showLocation(location){if(location?.line==null)return;location={...location,line:Math.max(1,location.line),...(location.end_line!=null?{end_line:Math.max(1,location.end_line)}:{})};const text=content.firstChild;if(!text)return;const lines=content.textContent.split('\n'),start=lines.slice(0,location.line-1).join('\n').length+(location.line>1?1:0)+Math.max(0,(location.column||1)-1),endLine=location.end_line||location.line,end=lines.slice(0,endLine-1).join('\n').length+(endLine>1?1:0)+(location.end_column?location.end_column-1:(lines[endLine-1]||'').length),range=doc.createRange();range.setStart(text,Math.min(start,text.length));range.setEnd(text,Math.min(Math.max(start,end),text.length));const selection=doc.getSelection();selection.removeAllRanges();selection.addRange(range);content.focus({preventScroll:true});content.scrollTop=Math.max(0,location.line-2)*(parseFloat(win.getComputedStyle(content).lineHeight)||20);}
        function richEnabled(tab){return Boolean(tab&&tab.location?.line==null&&tab.location?.column==null&&tab.location?.end_line==null&&richView?.enabled(getRichContext())!==false);}
        function editableRich(tab){return Boolean(tab?.editorState&&/\.(md|markdown)$/i.test(tab.path)&&root.ChatFileMarkdownEditor&&root.WorkspaceLibraries?.markdown&&api()?.status?.capabilities?.remote_markdown===true);}
        function openRichLink(key,reference){
            if(/^(?:https?:)?\/\//i.test(reference)){try{const url=new URL(reference.startsWith('//')?'https:'+reference:reference);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('网页链接无效。');win.open(url.href,'_blank','noopener,noreferrer');}catch(error){report(error);}return;}
            if(/^[A-Za-z][\w+.-]*:/.test(reference)&&!/^file:/i.test(reference)&&!/^[A-Za-z]:[\\/]/.test(reference)){report(new Error('此链接类型暂不支持打开。'));return;}
            return run(()=>model.openEditorLink(key,reference));
        }
        richToggle.onclick=()=>run(async()=>{const tab=model.state().tabs.find(tab=>tab.key===model.state().activeTab),key=tab?.key,enabled=!richEnabled(tab),identity=contextKey(context()),ticket=++previewSerial;if(editableRich(tab)){const prepared=await model.prepareMarkdownSource(key);if(!prepared.isCurrent())return;}else if(tab?.editorState?.dirty&&!await model.saveTab(key))return;if(ticket!==previewSerial||model.state().activeTab!==key||identity!==contextKey(context()))return;previewKey=null;model.clearLocation();richView.set(getRichContext(),enabled);});
        previewToggle.onclick=()=>run(async()=>{const key=model.state().activeTab,ticket=++previewSerial;if(previewKey===key){previewKey=null;render(model.state());return;}const prepared=await model.prepareMarkdownSource(key);if(!opened||ticket!==previewSerial||!prepared.isCurrent())return;previewKey=key;render(model.state());});
        function report(error,target=status){if(error?.name!=='AbortError')target.textContent=message(error);}
        async function run(operation,target=status){try{return await operation();}catch(error){report(error,target);return null;}}
        function option(value,label){const node=make('option','',label);node.value=value;return node;}
        function render(state){
            const selected=state.host?.host_id||'';hosts.replaceChildren(option('','选择远程主机'),...state.hosts.map(host=>{const entry=option(host.host_id,host.name+(host.kind==='wsl'?' · WSL':'')+' · '+({connected:'已连接',connecting:'连接中',disconnected:'未连接',unavailable:'不可用'}[host.status]));entry.disabled=host.status==='unavailable'||host.status==='connecting';return entry;}));hosts.value=selected;
            roots.replaceChildren(option('','全部授权目录'),...(state.scope?.roots||[]).map(item=>option(item.root_id,item.path)));roots.value=state.rootId||'';roots.disabled=!state.scope;query.disabled=!state.scope;crumb.textContent=state.path||state.scope?.roots.find(item=>item.root_id===state.rootId)?.path||'';
            status.textContent=state.error || (state.loading?'正在读取远程文件…':state.partial?'目录扫描未完成，当前仅显示已读取的结果。':state.truncated?'仅显示前 '+state.items.length+' 项结果。':!state.hosts.length?'尚未添加文件主机。':!state.scope?'请选择并连接主机。':!state.items.length?'没有匹配的文件。':'');
            listing.replaceChildren();for(const item of state.items){const row=make('button','remote-result',(item.kind==='directory'?'▸ ':'')+item.label),path=make('span','remote-result-path',item.absolute?item.path:(item.root||'')+'/'+item.path);row.type='button';row.append(path);row.addEventListener('click',()=>run(()=>model.openItem(item)));listing.append(row);}
            up.disabled=!state.scope||!state.path;more.hidden=!state.nextCursor||state.loading;
            const tabKey=JSON.stringify([state.activeTab,...state.tabs.map(tab=>[tab.key,Boolean(tab.editorState?.dirty)])]);if(tabKey!==renderedTabs){renderedTabs=tabKey;tabbar.replaceChildren();for(const tab of state.tabs){const group=make('span'),button=make('button','',tab.path.split('/').pop()),close=make('button','','×');button.dataset.fileKey=tab.key;button.setAttribute('role','tab');button.setAttribute('aria-selected',String(tab.key===state.activeTab));button.title=tab.path;if(tab.editorState?.dirty)button.textContent+=' •';button.addEventListener('click',()=>run(()=>model.activateTab(tab.key)));close.setAttribute('aria-label','关闭 '+tab.path);close.addEventListener('click',()=>run(()=>closeFileTab(tab))); group.append(button,close);tabbar.append(group);}}
            if(richView&&opened){const value=getRichContext(),key=JSON.stringify(value);if(key!==richContextKey){richSubscription?.();richContextKey=key;richSubscription=richView.subscribe(value,()=>render(model.state()));}}
            const active=state.tabs.find(tab=>tab.key===state.activeTab),edit=active?.editorState,markdown=Boolean(active&&/\.(md|markdown)$/i.test(active.path)&&api()?.status?.capabilities?.remote_markdown===true&&markdownRenderer),richEditor=editableRich(active);
            if(modeTab!==active?.key){modeTab=active?.key;previewKey=null;previewSerial++;}if(edit?.phase==='conflict')previewKey=null;
            const preview=markdown&&(richEditor?previewKey===active.key:richEnabled(active))&&edit?.phase!=='conflict',contentKey=active?JSON.stringify([active.key,active.revision,active.file_token,active.location,preview,Boolean(edit)]):'';
            hint.textContent=(state.host?.kind==='wsl'?'WSL 文件':'远程文件')+(model.editorAvailable()?'可编辑':'仅供浏览')+'；聊天仍在当前执行位置运行。';
            editorBar.hidden=!edit;editorHost.hidden=!edit||preview||!opened;conflict.hidden=!edit||edit.phase!=='conflict';
            if(edit){editorStatus.textContent=edit.error||({clean:'已保存',dirty:'修改尚未保存',saving:'正在保存…',readonly:'文件以只读方式打开',conflict:'文件冲突：自动保存已暂停',unknown:'保存结果未知；不会自动重复写入',stale:'文件授权已变化；修改仍保留',error:'保存未完成；修改仍保留'}[edit.phase]||'');saveFile.disabled=edit.readOnly||edit.saving||['conflict','unknown','stale'].includes(edit.phase)||!edit.dirty;checkSave.hidden=!['unknown','error','stale'].includes(edit.phase);reconnectFile.hidden=!['unknown','stale','error'].includes(edit.phase);reconnectFile.disabled=edit.saving;compareDisk.hidden=edit.phase!=='unknown';compareDisk.disabled=edit.saving;if(edit.disk){const tooLarge=edit.content.length>262144||edit.disk.content.length>262144||edit.content.split('\n',5001).length>5000||edit.disk.content.split('\n',5001).length>5000;diskText.textContent=tooLarge?'修改内容过大，无法显示完整差异。':edit.disk.content;localText.textContent=tooLarge?'本地修改已保留。':edit.content;keepLocal.disabled=edit.disk.readOnly;}}
            for(const [key,entry]of editorViews){const tab=state.tabs.find(value=>value.key===key);if(!tab?.editorState||!model.languageContext(tab)){removeEditor(key);continue;}entry.mount.setContent(tab.contents);entry.mount.setReadOnly(tab.editorState.readOnly||['conflict','stale'].includes(tab.editorState.phase));}
            if(!edit||!opened)unmountEditor();else if(!editorMount||editorKey!==active.key){unmountEditor();try{
                let entry=editorViews.get(active.key);if(!entry){const key=active.key,node=make('div','remote-editor-tab');node.style.height='100%';editorHost.append(node);entry={node,mount:null};editorViews.set(key,entry);
                    entry.mount=remoteEditor.mount({container:node,state:edit,path:active.path,rich:richEditor&&richEnabled(active),onLink:reference=>openRichLink(key,reference),location:active.location,cached:editorCache.get(key),onEdit:value=>model.editTab(key,value),onSave:()=>run(()=>model.saveTab(key)),onUpdate:update=>{if(editorKey===key){languageUI?.update(update);selectionEdit?.update(update);}else languageUI?.syncDocuments();}});}
                entry.node.hidden=false;entry.node.inert=false;editorMount=entry.mount;editorKey=active.key;editorLocation=JSON.stringify(active.location||{});languageUI?.attach(editorMount.view);
            }catch(error){editorStatus.textContent=message(error);}}
            if(editorMount&&editorKey===active?.key){editorMount.setReadOnly(edit.readOnly||['conflict','stale'].includes(edit.phase));editorMount.setRich(richEditor&&richEnabled(active));const locationKey=JSON.stringify(active.location||{});if(locationKey!==editorLocation){editorLocation=locationKey;if(active.location?.line!=null){const lib=root.WorkspaceLibraries,line=editorMount.view.state.doc.line(Math.min(editorMount.view.state.doc.lines,Math.max(1,active.location.line))),anchor=Math.min(line.to,line.from+Math.max(0,(active.location.column||1)-1));editorMount.view.dispatch({selection:{anchor},effects:lib.EditorView.scrollIntoView(anchor,{y:'center'})});}}}
            if(selectionEdit&&editorMount){const view=editorMount.view;queueMicrotask(()=>{if(editorMount?.view===view)selectionEdit.refresh(view);});}
            languageUI?.syncDocuments();
            metadataCard?.update(editorMount && opened && !preview && richEditor && richEnabled(active)?root.ChatFileMarkdownEditor.metadata?.(root.WorkspaceLibraries,editorMount.view.state):null);
            for(const key of [...editorCache.keys()])if(!state.tabs.some(tab=>tab.key===key))editorCache.delete(key);
            if(contentKey!==renderedContent){renderedContent=contentKey;markdownRenderer?.clear();content.textContent='';content.scrollTop=markdownContent.scrollTop=0;if(preview&&opened){const context=model.markdownContext(active);markdownRenderer.render(active.contents,context).catch(error=>{if(renderedContent===contentKey&&model.markdownCurrent(context)&&error.name!=='AbortError')markdownContent.textContent=message(error);});}else if(active&&!edit){content.textContent=active.contents;if(opened)showLocation(active.location);}}
            content.hidden=!active||preview||Boolean(edit);markdownContent.hidden=!active||!preview;richToggle.hidden=!(markdown||richEditor)||!richView;richToggle.textContent=richEditor?(richEnabled(active)?'查看源码':'富文本编辑'):(preview?'停用富预览':'启用富预览');previewToggle.hidden=!richEditor||!markdown;previewToggle.textContent=preview?'返回编辑':'预览';previewToggle.disabled=Boolean(edit?.saving||['unknown','conflict','stale'].includes(edit?.phase));
            renderHosts(state);
        }
        function renderHosts(state){hostRows.replaceChildren();for(const host of state.hosts){const row=make('section'),label=make('strong','',host.name),address=make('span','',host.kind==='wsl'?'WSL · '+host.distribution+' · '+host.username:host.username+'@'+host.address+':'+host.port),edit=make('button','','编辑'),connect=make('button','',host.status==='connected'?'断开':host.status==='unavailable'?'不可用':'连接'),remove=make('button','','移除');row.append(label,address,edit,connect,remove);if(host.status==='unavailable')row.append(make('p','remote-status',wslUnavailable(host)));connect.disabled=host.status==='unavailable'||host.status==='connecting';edit.onclick=()=>host.kind==='wsl'?editWsl(host):editHost(host);connect.onclick=()=>run(()=>host.status==='connected'?model.disconnect(host):model.selectHost(host.host_id),hostError);remove.onclick=()=>{if(win.confirm('移除'+(host.kind==='wsl'?' WSL 文件主机':' SSH 主机')+'“'+host.name+'”？'))run(()=>model.deleteHost(host),hostError);};hostRows.append(row);}}
        function invalidateWsl(){wslVersion++;wslRows=[];model.cancelWslForm();wslSave.disabled=true;}
        async function loadWsl(){
            const preferred=wslRows.find(row=>row.discovery_id===wslSelect.value)?.name||wslEditing?.distribution;invalidateWsl();const version=wslVersion,key=contextKey(context());wslSelect.replaceChildren(option('','正在发现发行版…'));wslSelect.disabled=wslRefresh.disabled=true;wslError.textContent='';
            try{const rows=await model.discoverWsl();if(version!==wslVersion||!wslDialog.open||key!==contextKey(context()))return;wslRows=rows;wslSelect.replaceChildren(option('',rows.length?'选择发行版':'没有可用的 WSL 2 发行版'),...rows.map(row=>option(row.discovery_id,row.name+(row.default?' · 默认':'')+' · '+({Stopped:'已停止',Running:'运行中'}[row.state]||row.state))));const selected=rows.find(row=>row.name===preferred)||(!wslEditing&&(rows.find(row=>row.default)||rows[0]));wslSelect.value=selected?.discovery_id||'';wslSelect.disabled=!rows.length;wslSave.disabled=!wslSelect.value;if(!rows.length)wslError.textContent='未发现可登记的 WSL 2 发行版。请先在 Windows 中安装自己的发行版，再刷新。';}
            catch(error){if(version===wslVersion&&wslDialog.open&&key===contextKey(context())){wslSelect.replaceChildren(option('','发现未完成'));report(error,wslError);}}
            finally{if(version===wslVersion&&wslDialog.open)wslRefresh.disabled=false;}
        }
        function editWsl(host=null){wslEditing=host;wslTitle.textContent=host?'编辑 WSL 文件主机':'添加 WSL 文件主机';wslFields.name.value=host?.name||'';wslFields.username.value=host?.username||'';wslFields.allowed_roots.value=(host?.allowed_roots||['~']).join('\n');wslDialog.showModal();loadWsl();wslFields.name.focus();}
        wslSelect.onchange=()=>{wslSave.disabled=!wslRows.some(row=>row.discovery_id===wslSelect.value);};wslRefresh.onclick=loadWsl;wslClose.onclick=()=>wslDialog.close();wslDialog.addEventListener('close',invalidateWsl);addWsl.onclick=()=>editWsl();managerRefresh.onclick=()=>run(()=>model.refresh(),hostError);
        wslForm.addEventListener('submit',async event=>{event.preventDefault();if(!wslForm.reportValidity()||!wslRows.some(row=>row.discovery_id===wslSelect.value))return;const version=wslVersion,key=contextKey(context());wslSave.disabled=wslRefresh.disabled=true;wslError.textContent='';try{const host=await model.saveWslHost({name:wslFields.name.value.trim(),discovery_id:wslSelect.value,username:wslFields.username.value.trim(),allowed_roots:wslFields.allowed_roots.value.split('\n').map(value=>value.trim()).filter(Boolean)},wslEditing);if(version!==wslVersion||!wslDialog.open||key!==contextKey(context()))return;wslDialog.close();manager.close();await run(()=>model.selectHost(host.host_id));}catch(error){if(version===wslVersion&&wslDialog.open&&key===contextKey(context()))report(error,wslError);}finally{if(version===wslVersion&&wslDialog.open){wslSave.disabled=false;wslRefresh.disabled=false;}}});
        function invalidateChallenge(){formVersion++;model.cancelProbe();challenge=null;confirm.checked=false;fingerprint.textContent='';save.disabled=true;}
        function editHost(host=null){editing=host;invalidateChallenge();formTitle.textContent=host?'编辑 SSH 主机':'添加 SSH 主机';formError.textContent='';for(const [key,input] of Object.entries(fields)){input.value=key==='allowed_roots'?(host?.allowed_roots||['~']).join('\n'):key==='port'?String(host?.port||22):key==='identity_file'?'':host?.[key]||'';}fields.identity_file.required=!host;fields.identity_file.placeholder=host?'留空保留已登记的私钥':'';if(host){fingerprint.textContent=host.fingerprint;confirmLabel.hidden=true;save.disabled=false;}else confirmLabel.hidden=false;formDialog.showModal();fields.name.focus();}
        function sameEndpoint(){return editing && fields.address.value.trim()===editing.address && Number(fields.port.value)===editing.port;}
        for(const key of ['address','port'])fields[key].addEventListener('input',()=>{invalidateChallenge();confirmLabel.hidden=false;if(sameEndpoint()){fingerprint.textContent=editing.fingerprint;confirmLabel.hidden=true;save.disabled=false;}});
        confirm.addEventListener('change',()=>{save.disabled=!challenge||!confirm.checked;});
        probeButton.onclick=async()=>{invalidateChallenge();const version=formVersion,address=fields.address.value.trim(),port=Number(fields.port.value);probeButton.disabled=true;try{const result=await model.probe(address,port);if(version!==formVersion||!formDialog.open)return;if(result.address!==address||result.port!==port||!validId(result.challenge_id)||typeof result.fingerprint!=='string'||result.algorithm!=='ssh-ed25519'||!Number.isFinite(result.expires_at)||result.expires_at<=Date.now())throw new Error('主机指纹响应不匹配。');challenge=result;fingerprint.textContent=result.fingerprint;confirmLabel.hidden=false;formError.textContent='请通过独立可信渠道核对指纹后勾选确认。';}catch(error){if(version===formVersion)report(error,formError);}finally{probeButton.disabled=false;}};
        form.addEventListener('submit',async event=>{event.preventDefault();if(!form.reportValidity())return;if((!sameEndpoint()||challenge)&&(!challenge||!confirm.checked||challenge.address!==fields.address.value.trim()||challenge.port!==Number(fields.port.value)||challenge.expires_at<=Date.now())){formError.textContent='请重新读取并确认此主机的指纹。';return;}const version=formVersion;save.disabled=true;const values={name:fields.name.value.trim(),address:fields.address.value.trim(),port:Number(fields.port.value),username:fields.username.value.trim(),identity_file:fields.identity_file.value.trim()||null,allowed_roots:fields.allowed_roots.value.split('\n').map(value=>value.trim()).filter(Boolean),challenge_id:challenge?.challenge_id||null,accepted_fingerprint:challenge?.fingerprint||null};try{const host=await model.saveHost(values,editing);if(version!==formVersion||!formDialog.open)return;formDialog.close();manager.close();await model.selectHost(host.host_id);}catch(error){report(error,formError);save.disabled=false;}});
        formClose.onclick=()=>formDialog.close();formDialog.addEventListener('close',invalidateChallenge);add.onclick=()=>editHost();managerClose.onclick=()=>{if(returnToSettings)run(()=>requestClose());else manager.close();};
        manager.addEventListener('cancel',event=>{if(returnToSettings){event.preventDefault();run(()=>requestClose());}});
        manage.onclick=()=>{hostError.textContent='';manager.showModal();run(()=>model.refresh(),hostError);};
        hosts.onchange=()=>{query.value='';if(hosts.value)run(()=>model.selectHost(hosts.value));};roots.onchange=()=>{query.value='';run(()=>model.chooseRoot(roots.value||null));};query.addEventListener('input',()=>{if(queryTimer)win.clearTimeout(queryTimer);queryTimer=win.setTimeout(()=>{queryTimer=null;run(()=>model.search(query.value));},120);});up.onclick=()=>run(()=>model.tree(model.state().path.split('/').slice(0,-1).join('/')));more.onclick=()=>run(()=>model.tree(model.state().path,model.state().nextCursor));
        const fileTabAction=root.ChatActionPalette?.bindFileTabs?.({panel:dialog,tabs:tabbar,entries:()=>model.state().tabs,active:()=>model.state().activeTab,
            available:()=>opened&&isActive()&&!discardDialog.open&&!closing,
            scope:()=>{const state=model.state().scope,id=contextKey(context());return ()=>model.state().scope===state&&contextKey(context())===id;},
            close:closeFileTab,activate:tab=>{model.activateTab(tab.key);tabbar.querySelector('[aria-selected="true"]')?.focus();},notify:report});
        async function closeFileTab(tab){
            const {scope,tabs}=model.state(),index=tabs.findIndex(item=>item.key===tab.key),identity=contextKey(context()),path=tab.path;
            await model.closeTab(tab.key,{confirmDiscard});
            if(!closedTabs || index<0 || !scope || model.state().scope!==scope || model.state().tabs.some(item=>item.key===tab.key))return;
            const current=()=>isActive() && contextKey(context())===identity && model.state().scope===scope;
            closedTabs.remember({current,async restore(){
                if(!current() || !opened && !await open() || !current())return false;
                if(!await model.reopenTab(path,index,scope))return false;
                if(editorMount)editorMount.view.focus();else if(!content.hidden)content.focus();else tabbar.querySelector('[aria-selected="true"]')?.focus();
                return true;
            }});
        }
        function close(focus=true,{preserveSaves=false}={}){finishDiscard(false);previewSerial++;previewKey=null;unmountEditor();opened=false;if(queryTimer)win.clearTimeout(queryTimer);queryTimer=null;model.pause({preserveSaves});markdownRenderer?.clear();renderedContent='';richSubscription?.();richSubscription=null;richContextKey=null;if(lifeTimer)win.clearInterval(lifeTimer);lifeTimer=null;for(const item of [wslDialog,formDialog,manager,dialog])if(item.open)item.close();const restore=returnToSettings;returnToSettings=null;if(focus){if(restore)restore();else returnFocus?.focus?.({preventScroll:true});}returnFocus=null;}
        async function requestClose(localFiles=false){if(closing)return;closing=true;const key=openedKey;try{if(!await model.flushEditors()){if(!await confirmDiscard())return;for(const tab of [...model.state().tabs])await model.closeTab(tab.key,{confirmDiscard:async()=>true});}if(openedKey!==key||contextKey(context())!==key)return;close(!localFiles);if(localFiles)onLocal();}finally{closing=false;}}
        dismiss.onclick=()=>run(()=>requestClose());local.onclick=()=>run(()=>requestClose(true));dialog.addEventListener('cancel',event=>{event.preventDefault();run(()=>requestClose());});
        const sync=()=>{const previous=contextKey(context());model.sync();if(opened&&(!model.available()||previous!==openedKey))close(false);else if(opened&&!isActive())close(false,{preserveSaves:true});};let openedKey=null;
        function show(){openedKey=contextKey(context());returnFocus=doc.activeElement;opened=true;model.resumeEditors();if(!dialog.open)dialog.showModal();lifeTimer=lifeTimer||win.setInterval(sync,150);}
        async function open({manageHosts=false,onReturn=null}={}){if(!isActive()||!model.available())return false;show();await run(()=>model.refresh());if(!opened)return false;if(manageHosts){returnToSettings=onReturn;manage.click();}else hosts.focus();return true;}
        const beforeunload=event=>{if(model.hasUnsaved()){event.preventDefault();event.returnValue='';}};const pagehide=event=>{close(false,{preserveSaves:true});if(!event.persisted)model.dispose();};win.addEventListener('beforeunload',beforeunload);win.addEventListener('pagehide',pagehide);doc.addEventListener('visibilitychange',sync);win.addEventListener('studio-page-visibility',sync);
        function dispose(){close(false);selectionEdit?.dispose();model.dispose();for(const key of [...editorViews.keys()])removeEditor(key);languageUI?.detach();markdownRenderer?.dispose();win.removeEventListener('pagehide',pagehide);win.removeEventListener('beforeunload',beforeunload);doc.removeEventListener('visibilitychange',sync);win.removeEventListener('studio-page-visibility',sync);dialog.remove();manager.remove();formDialog.remove();wslDialog.remove();discardDialog.remove();editorCache.clear();}
        async function toggleNavigator(target,isCurrent,focusChat){
            const matches=state=>state.scope?.host_id===target.host_id && state.scope.config_revision===target.config_revision;
            let state=model.state();
            const rootId=value=>value.scope?.roots.find(item=>item.path===target.root)?.root_id;
            if(opened && matches(state) && !state.activeTab && rootId(state) && state.rootId===rootId(state) && !state.query){
                await requestClose();
                if(!opened && isCurrent())focusChat();
                return;
            }
            const wasOpen=opened;
            if(!wasOpen)await model.refresh();
            if(!isCurrent())return;
            if(!matches(model.state())){
                if(model.hasUnsaved() && !await model.flushEditors())return;
                if(!isCurrent())return;
                const host=model.state().hosts.find(item=>item.host_id===target.host_id && item.config_revision===target.config_revision);
                if(!host)throw new Error('当前聊天的远程主机已变化，请重新选择项目。');
                await model.selectHost(host.host_id,target.root);
            }
            state=model.state();
            if(!isCurrent() || wasOpen && !opened || !matches(state))return;
            const id=rootId(state);
            if(!id)throw new Error('当前聊天的远程项目目录已变化，请重新选择项目。');
            query.value='';
            if(queryTimer)win.clearTimeout(queryTimer);queryTimer=null;
            model.activateTab(null);
            if(state.rootId!==id || state.query || state.path)await model.chooseRoot(id);
            if(!isCurrent() || wasOpen && !opened || !matches(model.state()))return;
            if(!opened)show();
            (listing.querySelector('button') || query).focus({preventScroll:true});
        }
        async function hideForNavigation(){if(opened)await requestClose();return !opened;}
        return {fileTabAction,toggleNavigator,hideForNavigation,open,close,sync,dispose,fileLanguageActions:()=>opened?[...(languageUI?.actions()||[]),...(goToLine?.actions()||[])]:null,available:model.available,isBusy:model.hasUnsaved,prepare:model.prepare,model};
    }
    const api={create,createModel,contextKey,absolute,relative};if(typeof module==='object'&&module.exports)module.exports=api;else root.ChatRemoteFiles=api;
})(typeof window!=='undefined'?window:globalThis);
