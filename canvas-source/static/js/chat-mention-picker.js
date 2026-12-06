(function(root) {
    'use strict';
    let sequence=0;
    function parse(value,start,end=start) {
        const text=String(value || '');if(start!==end || start<1)return null;
        const match=/(?:^|\s)@("[^"\r\n]*|[^\s@"\\]*)$/.exec(text.slice(0,start));if(!match)return null;
        const tokenStart=match.index+(match[0][0]==='@'?0:1),quoted=match[1][0]==='"',query=quoted?match[1].slice(1):match[1];
        const tail=text.slice(start).match(quoted?/^[^"\r\n]*"?/:/^[^\s@"\\]*/)[0];
        const slash=query.lastIndexOf('/');return {query,tokenStart,tokenEnd:start+tail.length,directory:slash<0?'':query.slice(0,slash),filter:query.slice(slash+1)};
    }
    function relative(path) {return typeof path==='string' && path && !/^[\\/]/.test(path) && !/[:\\\u0000-\u001f]/.test(path) && path.split('/').every(part=>part && part!=='.' && part!=='..' && part.toLowerCase()!=='.git');}
    function canonical(path) {const value=String(path || '').replace(/\\/g,'/').replace(/\/$/,'');return /^(?:[a-z]:|\/\/)/i.test(value)?value.toLowerCase():value;}
    async function resolveReference(project,entry,api,isCurrent=()=>true) {
        if(!project?.id || !project.path || entry.kind!=='file' || !relative(entry.path))throw new Error('此文件不可引用。');
        if(entry.root_id){
            if(api.status?.capabilities?.project_file_multiroot!==true || !entry.roots_revision || !entry.root)throw new Error('文件目录范围已变化，请重新打开。');
            const result=await api.call('/projects/'+encodeURIComponent(project.id)+'/workspace/reference',{method:'POST',body:{path:entry.path,root_id:entry.root_id,expected_roots_revision:entry.roots_revision,expected_root:entry.root}});
            if(!isCurrent())return null;
            const reference=result.reference,expected=entry.root.replace(/\\/g,'/').replace(/\/$/,'')+'/'+entry.path;
            if(result.project_id!==project.id || result.path!==entry.path || result.root_id!==entry.root_id || result.root!==entry.root || result.roots_revision!==entry.roots_revision || reference?.kind!=='file' || canonical(reference.path)!==canonical(expected))throw new Error('文件引用来源已变化，请重新选择。');
            return {kind:'file',name:reference.name,path:reference.path};
        }
        const parent=entry.path.split('/').slice(0,-1).join('/');let offset=0,found;
        do {
            const page=await api.call('/projects/'+encodeURIComponent(project.id)+'/workspace/tree?path='+encodeURIComponent(parent)+'&offset='+offset);
            if(!isCurrent())return null;
            found=(page.entries || []).find(item=>item.kind==='file' && item.path===entry.path);
            if(found || !page.has_more || !Number.isInteger(page.next_offset) || page.next_offset<=offset)break;
            offset=page.next_offset;
        } while(true);
        if(!found)throw new Error('文件已移动或不可访问，请重新选择。');
        const path=String(project.path).replace(/\\/g,'/').replace(/\/$/,'')+'/'+found.path;
        const result=await api.call('/attachments/resolve',{method:'POST',body:{paths:[path]}});
        if(!isCurrent())return null;
        const reference=result.attachments?.find(item=>item.kind==='file' && canonical(item.path)===canonical(path));
        if(!reference)throw new Error('文件路径校验未通过。');return {kind:'file',name:reference.name,path:reference.path};
    }
    function create({input,anchor=()=>input,getProject=()=>null,api,getSkills=async()=>[],onSkill,onReference,
        contextKey=()=>null,enabled=()=>true,onChange=()=>{},onOpen=()=>{},notify=()=>{},getNativeSuggestion=null,getNativeSkills=null,onNativeMention,searchFiles=null,getMcpServers=null,listMcpResources=null,getBrowserTabs=null,getApps=()=>[]}) {
        const doc=input.ownerDocument,win=doc.defaultView || root,id='chatMentionPicker-'+(++sequence),panel=doc.createElement('section');
        panel.id=id;panel.className='chat-mention-picker';panel.hidden=true;panel.setAttribute('role','listbox');panel.setAttribute('aria-label','项目文件与技能');doc.body.append(panel);
        let open=false,destroyed=false,composing=false,imeGuard=false,imeTimer,context,projectKey='',directory='',entries=[],skills=[],rows=[],selected=0,nextOffset=null;
        let mcpServers=[],mcpResources=[],mcpServer=null,mcpQuery='',mcpError='',mcpLoad=null,browserTabs=[];
        let nativeEntries=[],nativeCatalog=null,nativeError='',nativeLoad=null,nativeCatalogLoad=null,nativeCatalogRequest=null,nativeSelection=null,renderedQuery=null;
        let loading=false,skillError=false,fileError='',loadVersion=0,operation=0,busy=false,previousAria=[],skillRequest=Promise.resolve([]);const listeners=[];
        const listen=(target,name,fn,options)=>{target.addEventListener(name,fn,options);listeners.push(()=>target.removeEventListener(name,fn,options));};
        const projectIdentity=()=>JSON.stringify([getProject()?.id,getProject()?.path]);
        const current=()=>{if(!getNativeSuggestion)return parse(input.value,input.selectionStart,input.selectionEnd);const native=getNativeSuggestion();return native?{query:native.query,filter:native.query,directory:'',tokenStart:native.range.from,tokenEnd:native.range.to,native}:null;};
        const valid=()=>open && !destroyed && enabled() && context===contextKey() && projectKey===projectIdentity();
        function close() {
            if(open && input.getAttribute('aria-controls')===id)for(const [name,value] of previousAria){if(value===null)input.removeAttribute(name);else input.setAttribute(name,value);}
            mcpLoad?.abort();mcpLoad=null;mcpServer=null;mcpResources=[];mcpServers=[];mcpError='';
            open=false;panel.hidden=true;loadVersion++;operation++;nativeLoad?.abort();nativeLoad=null;nativeCatalogLoad?.abort();nativeCatalogLoad=null;nativeCatalogRequest=null;nativeSelection?.abort();nativeSelection=null;busy=false;panel.removeAttribute('aria-busy');renderedQuery=null;
        }
        function position() {
            if(!open)return;const element=typeof anchor==='function'?anchor():anchor,rect=element.getBoundingClientRect(),body=doc.body.getBoundingClientRect();
            const scale=body.width/doc.body.offsetWidth || 1,width=Math.min(480,rect.width/scale,win.innerWidth/scale-24),top=(rect.top-body.top)/scale,bottom=(rect.bottom-body.top)/scale,height=win.innerHeight/scale,above=top>height-bottom;
            panel.style.width=width+'px';panel.style.left=Math.max(12,Math.min((rect.left-body.left)/scale,win.innerWidth/scale-width-12))+'px';
            panel.style.top=above?'auto':bottom+8+'px';panel.style.bottom=above?height-top+8+'px':'auto';panel.style.maxHeight=Math.max(0,Math.min(360,above?top-20:height-bottom-20))+'px';
        }
        function mark(scroll=false) {
            rows.forEach((row,index)=>{row.element.classList.toggle('is-active',index===selected);row.element.setAttribute('aria-selected',String(index===selected));});
            if(rows[selected]){input.setAttribute('aria-activedescendant',rows[selected].element.id);if(scroll)rows[selected].element.scrollIntoView?.({block:'nearest'});}else input.removeAttribute('aria-activedescendant');
        }
        function status(text) {const node=doc.createElement('p');node.className='chat-mention-status';node.textContent=text;node.setAttribute('role','status');panel.append(node);}
        function render() {
            const parsed=current();if(!valid() || !parsed)return;const old=rows[selected],key=old?.key;rows=[];panel.replaceChildren();
            function row(kind,item,label,description) {
                const element=doc.createElement('button'),index=rows.length; element.type='button';element.tabIndex=-1;element.className='chat-mention-option';element.id=id+'-'+index;element.setAttribute('role','option');
                const icon=doc.createElement('i');icon.setAttribute('data-lucide',item.kind==='browser-tab'?'globe':item.kind==='app'?'puzzle':kind==='skill'||item.kind==='skill'?'box':kind==='directory'||item.kind==='directory'?'folder':kind==='more'?'chevron-down':'file');icon.setAttribute('aria-hidden','true');
                const title=doc.createElement('span');title.textContent=label;const detail=doc.createElement('small');detail.textContent=description || '';element.append(icon,title,detail);panel.append(element);
                rows.push({kind,item,element,key:kind+':'+(item.id || item.path || '')});element.addEventListener('pointerdown',event=>event.preventDefault());element.addEventListener('click',()=>choose(index));
                element.addEventListener('pointermove',event=>{if(event.movementX || event.movementY){selected=index;mark();}});
            }
            const heading=text=>{const node=doc.createElement('div');node.className='chat-mention-group';node.textContent=text;node.setAttribute('role','presentation');panel.append(node);};
            const query=parsed.filter.toLocaleLowerCase();
            if(getNativeSuggestion&&mcpServer){
                row('mcp-back',{},'返回文件、技能和连接','');heading(mcpServer.name||mcpServer.id);
                const filter=(parsed.query.startsWith(mcpQuery)?parsed.query.slice(mcpQuery.length):parsed.query).trim().toLocaleLowerCase();
                for(const item of mcpResources.filter(item=>(item.reference.name+' '+item.reference.uri).toLocaleLowerCase().includes(filter)))row('native',item,item.display,item.reference.uri);
                if(mcpLoad)status('正在读取资源目录…');else if(!mcpResources.length&&!mcpError)status('此连接没有可引用的资源');
                if(mcpError)status(mcpError);
                selected=Math.max(0,rows.findIndex(row=>row.key===key));mark();root.lucide?.createIcons({root:panel});position();return;
            }
            if(getNativeSuggestion){
                const apps=getApps().filter(app=>(app.label+' '+app.id).toLocaleLowerCase().includes(query));
                if(apps.length){heading('应用');for(const app of apps)row('native',app,app.label,'Tab 选择');}
                const servers=mcpServers.filter(item=>(item.name+' '+item.id).toLocaleLowerCase().includes(query));
                if(servers.length){heading('MCP 资源');for(const item of servers)row('mcp-server',item,item.name||item.id,'查看可引用资源');}
                if(mcpError)status(mcpError);
                for(const item of nativeEntries)row('native',item,item.display||item.label,item.description||item.short_description||item.relative_directory||'');
                if(browserTabs.length){
                    heading('浏览器标签页');
                    for(const item of browserTabs)row('native',item,item.label,item.description);
                }
                if(!parsed.query.trim())status('输入以搜索文件和技能');
                if(fileError)status(fileError);if(nativeError)status(nativeError);
                if(nativeCatalog?.status==='partial')status('技能目录未完整加载，仅显示已确认可引用项');
            } else if(getProject()?.id) {
                heading(directory || '项目文件');if(directory)row('directory',{path:directory.split('/').slice(0,-1).join('/')},'上一级文件夹','');
                for(const entry of entries.filter(item=>String(item.name).toLocaleLowerCase().includes(query)))row(entry.kind,entry,entry.name,entry.kind==='directory'?'打开文件夹':entry.path);
                if(nextOffset!==null)row('more',{},'加载更多文件','');if(fileError)status(fileError);
            } else status('选择项目后可引用项目文件');
            if(!parsed.query.includes('/')) {
                const matches=skills.filter(item=>item?.id && `${item.title || item.id} ${item.description || ''}`.toLocaleLowerCase().includes(parsed.query.toLocaleLowerCase()));
                if(matches.length){heading(getNativeSuggestion?'执行配方':'技能');for(const item of matches)row('skill',item,item.title || item.id,item.description);}
                if(skillError)status('技能加载失败，请重新输入 @ 重试。');
            }
            if(loading)status('正在加载…');else if(!rows.length && !fileError && !skillError)status('没有匹配的文件或技能');
            selected=Math.max(0,rows.findIndex(row=>row.key===key));mark();root.lucide?.createIcons({root:panel});position();
        }
        async function loadMcpServers(){
            if(!getMcpServers)return;
            const controller=new AbortController();mcpLoad=controller;
            try{const rows=await getMcpServers({signal:controller.signal});if(valid()&&!controller.signal.aborted)mcpServers=Array.isArray(rows)?rows:[];}
            catch{if(valid()&&!controller.signal.aborted)mcpError='MCP 连接列表未加载，请重新输入 @ 重试。';}
            finally{if(mcpLoad===controller){mcpLoad=null;if(valid())render();}}
        }
        async function openMcpServer(server){
            mcpLoad?.abort();const controller=new AbortController();mcpLoad=controller;mcpServer=server;mcpResources=[];mcpQuery=current().query;mcpError='';render();
            try{const rows=await listMcpResources(server,{signal:controller.signal});if(valid()&&!controller.signal.aborted)mcpResources=rows.map(root.ChatReviewSuggestions.candidate).filter(Boolean);}
            catch(error){if(valid()&&!controller.signal.aborted)mcpError=error.message||'MCP 资源未加载，请返回后重试。';}
            finally{if(mcpLoad===controller){mcpLoad=null;if(valid())render();}}
        }
        function rankedNative(files,catalog,query){
            const compare=(a,b)=>a<b?-1:a>b?1:0,score=value=>root.ChatReviewSuggestions.fuzzyMatch(String(value||''),query).score,needle=query.trim().toLowerCase();
            const seen=new Set(),skills=(catalog?.items||[]).map(root.ChatReviewSuggestions.candidate).filter(item=>{
                if(item?.kind!=='skill'||item.referenceable===false||seen.has(item.path))return false;seen.add(item.path);
                return [item.name,item.display,'@'+item.display].some(value=>value.toLowerCase().includes(needle));
            }).map((item,index)=>({item,index,score:Math.max(score(item.name),score(item.display),score('@'+item.display))})).sort((a,b)=>b.score-a.score||compare(a.item.display,b.item.display)||a.index-b.index).map(value=>value.item);
            return [...skills.map(item=>({item,priority:2,terms:[item.name,'@'+item.display]})),...files.map(item=>({item,priority:3,terms:[item.path]}))]
                .map((value,index)=>({...value,index,score:Math.max(score(value.item.display||value.item.label),...value.terms.map(score))}))
                .filter(value=>value.score>0).sort((a,b)=>a.priority-b.priority||b.score-a.score||a.index-b.index).slice(0,8).map(value=>value.item);
        }
        function readNativeSkills(){
            if(!nativeCatalogLoad)nativeCatalogLoad=new AbortController();
            if(!nativeCatalogRequest){
                const signal=nativeCatalogLoad.signal,request=Promise.resolve().then(()=>signal.aborted?null:getNativeSkills({signal}));
                nativeCatalogRequest=request;
                const clear=()=>{if(nativeCatalogRequest===request)nativeCatalogRequest=null;};request.then(clear,clear);
            }
            return nativeCatalogRequest;
        }
        async function loadNative(parsed,includeSkills){
            nativeLoad?.abort();const controller=new AbortController();nativeLoad=controller;const version=++loadVersion,query=parsed.query,suggestion=parsed.native,project={...getProject()};
            renderedQuery=JSON.stringify(suggestion);loading=true;fileError='';nativeError='';nativeEntries=[];nativeCatalog=null;browserTabs=[];render();
            if(includeSkills)skillRequest=Promise.resolve().then(getSkills);
            const active=()=>valid()&&version===loadVersion&&!controller.signal.aborted&&JSON.stringify(current()?.native)===JSON.stringify(suggestion);
            let matches=[],pending=getBrowserTabs?4:3;
            const paint=()=>{if(active()){nativeEntries=rankedNative(matches,nativeCatalog,query);loading=--pending>0;render();}};
            const fileSearch=query.trim()&&project.id?new Promise(resolve=>{
                const cancel=()=>{win.clearTimeout(timer);resolve(false);};
                const timer=win.setTimeout(()=>{controller.signal.removeEventListener('abort',cancel);resolve(true);},100);
                controller.signal.addEventListener('abort',cancel,{once:true});
            }).then(ready=>{
                if(!ready||!active())return null;
                if(searchFiles)return searchFiles({project,query,signal:controller.signal});
                return api.call('/projects/'+encodeURIComponent(project.id)+'/workspace/file-search?query='+encodeURIComponent(query),{signal:controller.signal});
            }):Promise.resolve(null);
            await Promise.all([
                getBrowserTabs&&Promise.resolve().then(()=>getBrowserTabs(controller.signal)).then(items=>{
                    if(!active())return;
                    const needle=query.trim().toLowerCase();
                    browserTabs=items.filter(item=>(item.label+' '+item.description).toLowerCase().includes(needle)).slice(0,needle?100:3);
                }).catch(()=>{}).finally(paint),
                fileSearch.then(response=>{
                    if(!active()||!response)return;
                    if(response.project_id===project.id&&canonical(response.root)===canonical(project.path)&&Array.isArray(response.items))matches=response.items.map(root.ChatReviewSuggestions.candidate).filter(item=>item&&['file','directory'].includes(item.kind)&&relative(item.path.endsWith('/')?item.path.slice(0,-1):item.path)&&canonical(item.fs_path)===canonical(canonical(project.path)+'/'+item.path));
                    else fileError='项目文件返回范围不匹配，请重新输入查询。';
                }).catch(()=>{if(active())fileError='项目文件搜索失败，请重新输入查询。';}).finally(paint),
                Promise.resolve().then(()=>query.trim()&&getNativeSkills?readNativeSkills():null).then(response=>{
                    if(!active()||!response)return;
                    if(response.kind==='skill-catalog'&&Array.isArray(response.items)&&JSON.stringify(response.context)===suggestion.scope)nativeCatalog=response;
                    else nativeError='技能目录返回范围不匹配，请重新输入查询。';
                }).catch(()=>{if(active())nativeError='技能目录加载失败，请重新输入查询。';}).finally(paint),
                skillRequest.then(value=>{if(active()){skills=Array.isArray(value)?value:[];skillError=false;}}).catch(()=>{if(active()){skills=[];skillError=true;}}).finally(paint)
            ]);
        }
        async function load(offset=0,includeSkills=false) {
            const version=++loadVersion;loading=true;fileError='';if(!offset)entries=[];render();const project=getProject(),path=directory;
            if(includeSkills)skillRequest=Promise.resolve().then(getSkills);
            const results=await Promise.allSettled([project?.id && (!path || relative(path))?api.call('/projects/'+encodeURIComponent(project.id)+'/workspace/tree?path='+encodeURIComponent(path)+'&offset='+offset):Promise.resolve({entries:[]}),skillRequest]);
            if(!valid() || version!==loadVersion)return;
            const [files,catalog]=results;
            if(files.status==='fulfilled') {const page=files.value;entries.push(...(page.entries || []).filter(item=>['file','directory'].includes(item.kind) && relative(item.path) && item.path.split('/').slice(0,-1).join('/')===path));nextOffset=page.has_more && Number.isInteger(page.next_offset) && page.next_offset>offset?page.next_offset:null;}
            else {fileError='项目文件加载失败，请重新输入 @ 重试。';nextOffset=null;}
            if(catalog.status==='fulfilled'){skills=Array.isArray(catalog.value)?catalog.value:[];skillError=false;}else {skills=[];skillError=true;}
            loading=false;render();
        }
        function refresh() {
            const parsed=current();if(destroyed)return;if(!enabled() || composing || !parsed){close();return;}
            if(open && !valid())close();
            if(getNativeSuggestion&&busy)return;
            if(!open) {
                onOpen();context=contextKey();projectKey=projectIdentity();directory=parsed.directory;open=true;panel.hidden=false;skills=[];entries=[];nextOffset=null;selected=0;
                previousAria=['aria-controls','aria-expanded','aria-activedescendant','aria-autocomplete'].map(name=>[name,input.getAttribute(name)]);
                input.setAttribute('aria-controls',id);input.setAttribute('aria-expanded','true');input.setAttribute('aria-autocomplete','list');if(getNativeSuggestion){loadMcpServers();loadNative(parsed,true);}else load(0,true);
            } else if(getNativeSuggestion&&!mcpServer&&renderedQuery!==JSON.stringify(parsed.native)){loadNative(parsed,false);}
            else if(!getNativeSuggestion&&directory!==parsed.directory) {directory=parsed.directory;nextOffset=null;load();}
            render();
        }
        function replace(parsed,text) {
            input.value=input.value.slice(0,parsed.tokenStart)+text+input.value.slice(parsed.tokenEnd);const caret=parsed.tokenStart+text.length;input.setSelectionRange(caret,caret);
            input.dispatchEvent(new win.Event('input',{bubbles:true}));onChange();input.focus({preventScroll:true});
        }
        async function choose(index,complete=false) {
            const row=rows[index],parsed=current();if(busy || !valid() || !row || !parsed)return;
            if(row.kind==='mcp-server'){if(listMcpResources)await openMcpServer(row.item);return;}
            if(row.kind==='mcp-back'){mcpLoad?.abort();mcpLoad=null;mcpServer=null;mcpError='';loadNative(parsed,false);return;}
            if(row.kind==='native'){
                const controller=new AbortController();nativeSelection=controller;const ticket=++operation,suggestion=parsed.native;
                const isCurrent=()=>valid()&&!composing&&!imeGuard&&!controller.signal.aborted&&ticket===operation&&JSON.stringify(current()?.native)===JSON.stringify(suggestion);
                busy=true;panel.setAttribute('aria-busy','true');
                try{const accepted=await onNativeMention?.(row.item,{suggestion,isCurrent,signal:controller.signal,complete});if(accepted&&ticket===operation){close();if(complete&&row.item.kind==='directory')refresh();}}
                catch(error){if(isCurrent())notify(error.message||'引用未完成，请重试。');}
                finally{if(nativeSelection===controller){nativeSelection=null;busy=false;panel.removeAttribute('aria-busy');if(open&&!isCurrent())close();}}
                return;
            }
            if(row.kind==='more'){if(!loading)await load(nextOffset);return;}
            if(row.kind==='directory') {const value=row.item.path?row.item.path+'/':'';replace(parsed,'@'+(/\s/.test(value)?'"':'')+value);return;}
            const ticket=++operation,key=contextKey(),project= {...getProject()},identity=projectIdentity(),text=input.value,start=input.selectionStart,end=input.selectionEnd;
            const isCurrent=()=>valid() && ticket===operation && key===contextKey() && identity===projectIdentity() && input.value===text && input.selectionStart===start && input.selectionEnd===end;
            busy=true;panel.setAttribute('aria-busy','true');
            try {
                let accepted=false;
                if(row.kind==='skill')accepted=onSkill?await onSkill(row.item,{isCurrent}):false;
                else {const reference=await resolveReference(project,row.item,api,isCurrent);if(reference && isCurrent())accepted=onReference?await onReference(reference,{isCurrent}):false;}
                if(accepted!==false && isCurrent()){close();replace(parsed,'');}
            } catch(error) {if(isCurrent())notify(error.message || '引用未完成，请重试。');}
            finally {busy=false;panel.removeAttribute('aria-busy');if(open){if(!isCurrent())close();else render();}}
        }
        listen(input,'keydown',event=>{
            if(composing || imeGuard || event.isComposing || event.keyCode===229){if(event.key==='Enter' || event.keyCode===229)event.stopImmediatePropagation();return;}
            if(!open)return;if(!valid() || !current()){close();return;}
            if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();close();return;}
            if(event.key==='Tab'){if(getNativeSuggestion&&rows[selected]?.kind==='native'){event.preventDefault();event.stopImmediatePropagation();choose(selected,true);}else close();return;}
            if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){event.preventDefault();event.stopImmediatePropagation();if(rows.length)selected=event.key==='Home'?0:event.key==='End'?rows.length-1:(selected+(event.key==='ArrowDown'?1:-1)+rows.length)%rows.length;mark(true);return;}
            if(event.key==='Enter' && !event.shiftKey){event.preventDefault();event.stopImmediatePropagation();choose(selected);}
        },true);
        listen(input,'input',refresh);if(getNativeSuggestion)listen(input,'chat-composer-change',refresh);listen(input,'click',refresh);listen(input,'keyup',event=>{if(open && !['ArrowUp','ArrowDown','Home','End','Enter','Escape'].includes(event.key))refresh();});
        listen(input,'compositionstart',()=>{composing=true;close();});listen(input,'compositionend',()=>{composing=false;imeGuard=true;win.clearTimeout(imeTimer);imeTimer=win.setTimeout(()=>imeGuard=false,0);refresh();});
        listen(doc,'pointerdown',event=>{if(open && event.target!==input && !input.contains?.(event.target) && !panel.contains(event.target))close();});listen(doc,'selectionchange',()=>{if(open && (!current() || !valid()))close();});
        listen(win,'resize',position);listen(win,'studio-ui-scale-change',position);
        return {refresh,close,isOpen:()=>open,destroy(){destroyed=true;close();win.clearTimeout(imeTimer);listeners.splice(0).forEach(remove=>remove());panel.remove();}};
    }
    const exported={parse,relative,resolveReference,create};if(typeof module!=='undefined' && module.exports)module.exports=exported;else root.ChatMentionPicker=exported;
})(typeof window!=='undefined'?window:globalThis);
