(function(root){
    'use strict';
    function create({button,workspace,context,api,browser,ensureChat,selectProject,notify}){
        const doc=button.ownerDocument,body=doc.body;
        function el(tag,css,text){const node=doc.createElement(tag);node.className=css;if(text!==undefined)node.textContent=text;return node;}
        function act(label,run,css=''){
            const node=el('button',css,label);node.type='button';
            node.onclick=()=>Promise.resolve().then(run).catch(error=>notify(error.message));return node;
        }
        const panel=el('aside','wb-tabs'),head=el('header','wb-tabs-head'),strip=el('div','wb-tabs-strip'),stage=el('div','wb-tabs-stage');
        panel.id='workbenchTabsPanel';button.setAttribute('aria-controls',panel.id);
        panel.hidden=true;panel.setAttribute('aria-label','工作区标签页');strip.setAttribute('role','tablist');
        const plus=act('＋',()=>home()),hide=act('收起',toggle);
        plus.setAttribute('aria-label','新建标签页');head.append(strip,plus,hide);panel.append(head,stage);body.append(panel);
        let scope='',visible=false,active=null,serial=0,web=null,tabSignature='';
        const tabs=new Map();
        const identity=()=>{const c=context();return JSON.stringify([c.owner,c.chat,c.project?.id,c.project?.path]);};
        function reset(){
            for(const tab of tabs.values())tab.dispose?.();
            tabs.clear();stage.replaceChildren();active=null;web=null;tabSignature='';visible=false;
            if(body.dataset.wbSurface){delete body.dataset.wbSurface;root.chatContentView?.sync();}paint();
        }
        function sync(){const now=identity();if(now!==scope){reset();scope=now;}}
        function paint(){
            panel.hidden=!visible;button.setAttribute('aria-expanded',String(visible));
            const toggleLabel=visible?'隐藏标签页':'显示标签页';
            button.setAttribute('aria-label',toggleLabel);button.title=toggleLabel+' (Ctrl+Shift+B)';
            if(!active)return;
            const surface=visible?active.kind:'stowed';
            if(body.dataset.wbSurface!==surface){body.dataset.wbSurface=surface;root.chatContentView?.sync();browser()?.syncSurface?.();}
            for(const tab of tabs.values())if(tab.node)tab.node.hidden=tab!==active;
            const signature=JSON.stringify([active.id,...Array.from(tabs.values(),t=>[t.id,t.title])]);
            if(signature===tabSignature)return;tabSignature=signature;strip.replaceChildren();
            for(const tab of tabs.values()){
                const wrap=el('div','wb-tab'),link=act(tab.title,()=>activate(tab));link.setAttribute('role','tab');
                link.setAttribute('aria-selected',String(tab===active));link.title=tab.title;
                const close=act('×',()=>remove(tab),'wb-close');close.setAttribute('aria-label','关闭 '+tab.title);
                wrap.append(link,close);strip.append(wrap);if(tab===active)wrap.scrollIntoView({block:'nearest',inline:'nearest'});
            }
        }
        function show(tab){
            if(active?.kind==='home' && tab.kind!=='home' && !tabs.has(tab.id)){
                active.dispose?.();active.node.remove();tabs.delete(active.id);
            }
            if(!tabs.has(tab.id)){tabs.set(tab.id,tab);if(tab.node)stage.append(tab.node);}
            active=tabs.get(tab.id);visible=true;paint();return active;
        }
        async function activate(tab){
            if(!tabs.has(tab.id))return;
            show(tab);await tab.activate?.();
        }
        async function remove(tab){
            if(!tabs.has(tab.id))return;
            if(tab.close && await tab.close()===false)return;
            if(tab.kind==='web' && tab.close)return; // The browser snapshot already reconciles renumbered tabs.
            tab.dispose?.();tab.node?.remove();tabs.delete(tab.id);
            if(active===tab){active=null;const last=Array.from(tabs.values()).pop();if(last)await activate(last);else home();}
            else paint();
        }
        function toggle(){sync();if(!active)return home();visible=!visible;paint();if(!visible)button.focus();else if(active.kind==='home')active.node.querySelector('input')?.focus();}
        function browserChanged(snapshot){
            if(!snapshot || snapshot.conversation_id!==context().chat)return;
            web=snapshot;
            if(active?.kind==='web' || [...tabs.values()].some(t=>t.kind==='web'))syncWeb();
        }
        function syncWeb(){
            if(!web)return;
            const ids=new Set(),viewingWeb=active?.kind==='web';
            for(const page of web.tabs || []){
                const id='web:'+web.session_id+':'+page.index;
                ids.add(id);
                const tab=tabs.get(id) || {id,kind:'web'};
                tab.title=page.title || page.url || '网页';
                const target={session_id:web.session_id,index:page.index,url:page.url,title:page.title};
                tab.activate=()=>browser().workspaceTab('select',target);
                tab.close=()=>browser().workspaceTab('close',target);
                tabs.set(id,tab);if(viewingWeb && page.current)active=tab;
            }
            for(const [id,t] of tabs)if(t.kind==='web' && id!=='browser' && !ids.has(id))tabs.delete(id);
            if(ids.size)tabs.delete('browser');
            if(active && !tabs.has(active.id)){
                const next=Array.from(tabs.values()).pop();
                if(next){active=next;if(visible)next.activate?.();}
                else {active=null;if(visible)home();}
            }
            paint();
        }
        async function website(url){
            if(!context().chat && !await ensureChat())return;
            sync();show({id:'browser',title:'浏览器',kind:'web'});
            await browser().workspaceTab('new',url);syncWeb();
        }
        async function projectTab(kind){
            const project=context().project;
            if(!project && kind==='files' && root.localAgentChat?.visibleSnapshots().some(s=>s.artifacts?.length)){
                active?.node?.querySelector('input')?.focus();return;
            }
            if(!project){selectProject();return;}
            const tab=show({id:kind,title:kind==='files'?'文件':'终端',kind:'project',
                activate:()=>workspace.open({tab:kind})});
            await workspace.open({tab:kind,launchTerminal:kind==='terminal' && !tab.started});tab.started=true;
        }
        function fileChanged(){
            if(!visible || active?.kind!=='project')return;
            const files=workspace.fullChatTabs(),ids=new Set(files.map(f=>f.id));
            for(const [id] of tabs)if(id.startsWith('file:') && !ids.has(id))tabs.delete(id);
            for(const file of files){
                const tab=tabs.get(file.id) || {id:file.id,kind:'project'};
                Object.assign(tab,{title:file.title,close:file.close,activate:async()=>{await workspace.open({tab:'files',restoreFile:false});await file.activate();}});
                tabs.set(tab.id,tab);
                if(file.selected && workspace.panel.querySelector('#pw-tab-files')?.getAttribute('aria-selected')==='true')active=tab;
            }
            paint();
        }
        const fileStrip=workspace.panel.querySelector('.pw-file-tabs');
        if(fileStrip)new MutationObserver(fileChanged).observe(fileStrip,{childList:true,subtree:true,attributes:true,attributeFilter:['aria-selected']});
        function officeReader(host,status,read){
            const select=el('select','wb-sheet-select'),content=el('div','wb-office-content');
            select.setAttribute('aria-label','工作表');select.hidden=true;
            host.append(select,content);content.tabIndex=0;
            let controller;
            async function open(){
                controller?.abort();controller=new AbortController();const {signal}=controller;
                content.replaceChildren();status.textContent='正在读取文件…';content.setAttribute('aria-busy','true');
                try{
                    const data=await read(signal,Number(select.value)||0);
                    if(signal.aborted)return;
                    if(data.kind==='word'){
                        for(const section of data.sections){
                            const text=el('p','wb-word-text',section.text);text.setAttribute('aria-label',section.label);content.append(text);
                        }
                        status.textContent=data.sections.length?(data.truncated?'文字预览 · 已显示前 20 段':'文字预览'):'此文档没有可预览的文字。';
                        return;
                    }
                    select.replaceChildren(...data.names.map((name,i)=>{const item=el('option','',name);item.value=i;return item;}));
                    select.value=data.index;select.hidden=data.names.length<2;
                    status.textContent='只读预览 · '+data.window+(data.clipped_cells?' · 长单元格已截断':'');
                    if(!data.rows.length){content.textContent='此范围没有数据。';return;}
                    const table=el('table','wb-sheet-grid'),head=table.createTHead().insertRow();
                    table.setAttribute('aria-label',data.names[data.index]);head.append(el('td',''));
                    for(const label of data.columns){const th=el('th','',label);th.scope='col';head.append(th);}
                    const body=table.createTBody();
                    data.rows.forEach((cells,i)=>{
                        const row=body.insertRow(),number=el('th','',i+1);number.scope='row';row.append(number);
                        data.columns.forEach((_,j)=>row.append(el('td','',cells[j]??'')));
                    });
                    content.append(table);
                }catch(error){if(!signal.aborted)status.textContent=error.message;}
                finally{if(!signal.aborted)content.removeAttribute('aria-busy');}
            }
            select.onchange=open;
            return {open,dispose:()=>controller?.abort()};
        }
        function officeTab({id,title,preview,download,external,externalLabel='用系统应用打开'}){
            sync();const existing=tabs.get(id);if(existing){show(existing);return true;}
            const slides=/\.pptx$/i.test(title),node=el('section','wb-document'),tools=el('div','wb-document-actions'),host=el('div',slides?'wb-pdf-host':'wb-office-host'),status=el('p','wb-doc-status');
            status.setAttribute('role','status');
            const tab=show({id,title,kind:'document',node});
            const viewer=slides?root.ChatArtifactPdfViewer.create({container:host,notify,onClose:()=>remove(tab),
                loadResponse:async(_id,_file,{signal})=>{try{return await preview(signal);}catch(error){status.textContent=error.message;throw error;}}}):officeReader(host,status,preview);
            tab.dispose=()=>viewer.dispose();
            const load=()=>{status.textContent='';return viewer.open(id,{name:title.replace(/\.pptx$/i,'.pdf'),displayName:title,path:title});};
            tools.append(act('刷新预览',load));if(external)tools.append(act(externalLabel,external));
            if(download)tools.append(act('下载原稿',download));
            node.append(tools,status,host);load().catch(error=>notify(error.message));return true;
        }
        function saveBlob(blob,name){const url=URL.createObjectURL(blob),a=el('a','');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);}
        function projectOffice(project,path,selection){
            const query=new URLSearchParams({path,expected_root:selection.root || project.path});
            if(selection.root_id){query.set('root_id',selection.root_id);query.set('expected_roots_revision',selection.roots_revision);}
            const base='/projects/'+encodeURIComponent(project.id)+'/workspace';
            const name=path.split('/').pop();
            const slides=/\.pptx$/i.test(name);
            return officeTab({id:'office:'+project.id+':'+query,title:name,preview:(signal,sheet)=>slides?api().call(base+'/presentation-preview?'+query,{raw:true,signal}):api().call(base+'/office-preview?'+query+'&sheet='+sheet,{signal}),
                download:async()=>saveBlob(await api().call(base+'/download?'+query,{blob:true}),name),
                external:()=>api().call(base+'/open',{method:'POST',body:Object.fromEntries(query)})});
        }
        function artifactOffice(taskId,artifact,openFolder){
            const base='/tasks/'+encodeURIComponent(taskId)+'/artifacts/'+encodeURIComponent(artifact.id);
            const title=artifact.name || artifact.path.split(/[\\/]/).pop(),slides=/\.pptx$/i.test(title);
            return officeTab({id:'artifact:'+taskId+':'+artifact.id,title,
                external:artifact.can_open_folder!==false && openFolder,externalLabel:'打开所在文件夹',
                preview:(signal,sheet)=>slides?api().call(base+'/presentation-preview',{raw:true,signal}):api().call(base+'/office-preview?sheet='+sheet,{signal}),
                download:artifact.can_download!==false && (async()=>saveBlob(await api().call(base+'/download',{blob:true}),title))});
        }
        function artifactDocument(taskId,artifact,viewerType,options){
            sync();
            const id='artifact:'+taskId+':'+artifact.id,existing=tabs.get(id);
            if(existing){show(existing);return true;}
            const node=el('section','wb-document'),tab=show({id,title:artifact.name,kind:'document',node});
            const viewer=viewerType.create({...options,container:node,onClose:()=>remove(tab)});
            tab.dispose=()=>viewer.dispose();
            return viewer.open(taskId,artifact);
        }
        function showSources(node){
            sync();return show({id:'conversation-sources',title:'来源',kind:'sources',node});
        }
        function home(){
            sync();
            const box=el('section','wb-home'),content=el('div','wb-home-content'),form=el('form','wb-search'),input=el('input',''),results=el('div','wb-results'),cards=el('div','wb-cards'),status=el('p','wb-doc-status');
            input.placeholder='搜索文件或输入 URL';input.setAttribute('aria-label',input.placeholder);
            let timer,queryVersion=0,firstAction=null;
            const tab=show({id:'new:'+(++serial),kind:'home',title:'新标签页',node:box,dispose:()=>clearTimeout(timer)});
            const current=()=>tabs.get(tab.id)===tab && scope===identity() && active===tab;
            function selectResult(label,run){const item=act(label,run);results.append(item);firstAction ||= item;}
            async function search(){
                const version=++queryVersion,q=input.value.trim();results.replaceChildren();firstAction=null;status.textContent='';
                if(!q)return;
                const isFile=/\.(md|markdown|pptx|pdf|docx|xlsx|txt|csv|json|html?)$/i.test(q);
                const isUrl=/^https?:\/\//i.test(q) || /^(localhost|127\.0\.0\.1)([:/]|$)/i.test(q) || (!isFile && /^[\w-]+(?:\.[\w-]+)+([:/?]|$)/.test(q));
                if(isUrl){selectResult('打开网址　'+q,()=>website(root.LocalAgentBrowser.addressURL(q)));return;}
                const project=context().project;
                for(const snap of root.localAgentChat?.visibleSnapshots() || []){
                    for(const item of snap.artifacts || [])if(item.can_download!==false && (item.name || '').toLowerCase().includes(q.toLowerCase()))selectResult(item.name+'　· 聊天成果',()=>root.localAgentChat.openArtifact(snap.task.id,item.id));
                }
                if(project){
                    try{
                        const value=await api().call('/projects/'+encodeURIComponent(project.id)+'/workspace/file-search?query='+encodeURIComponent(q));
                        if(!current() || version!==queryVersion || value.root!==project.path)return;
                        for(const item of value.items.filter(i=>i.kind==='file').slice(0,16))selectResult(item.path,async()=>{
                            show({id:'files',title:'文件',kind:'project',activate:()=>workspace.open({tab:'files'})});
                            await workspace.open({path:item.path,projectId:project.id,expectedRoot:project.path});fileChanged();
                        });
                    }catch(error){if(current() && version===queryVersion)status.textContent=error.message;}
                }
                if(current() && version===queryVersion && !firstAction && !status.textContent)status.textContent='没有找到匹配的文件';
            }
            input.oninput=()=>{++queryVersion;firstAction=null;clearTimeout(timer);timer=setTimeout(search,130);};
            form.onsubmit=async event=>{event.preventDefault();clearTimeout(timer);await search();if(current())firstAction?.click();};
            function createFile(ext){
                const project=context().project;if(!project){selectProject();return;}
                const edit=el('form','wb-create'),name=el('input','');name.value=ext==='md'?'未命名页面.md':'未命名演示文稿.pptx';name.setAttribute('aria-label','文件名');
                const submit=el('button','','创建');edit.append(name,submit,act('取消',()=>{edit.remove();cards.hidden=false;input.focus();}));
                cards.hidden=true;content.append(edit);name.focus();name.setSelectionRange(0,name.value.lastIndexOf('.'));
                edit.onsubmit=async event=>{
                    event.preventDefault();if(submit.disabled || !current())return;submit.disabled=true;
                    try{let path=name.value.trim();if(!path.toLowerCase().endsWith('.'+ext))path+='.'+ext;
                        const saved=await api().call('/projects/'+encodeURIComponent(project.id)+'/workspace/new-document',{method:'POST',body:{name:path,expected_root:project.path}});
                        if(!current())return;edit.remove();cards.hidden=false;
                        show({id:'files',title:'文件',kind:'project',activate:()=>workspace.open({tab:'files'})});await workspace.open({path:saved.path,projectId:project.id,expectedRoot:project.path});fileChanged();
                    }catch(error){status.textContent=error.message;}finally{submit.disabled=false;}
                };
            }
            for(const [label,symbol,run] of [['终端','terminal',()=>projectTab('terminal')],['新建页面','file-pen-line',()=>createFile('md')],['文件','folder-open',()=>projectTab('files')],['新建演示文稿','presentation',()=>createFile('pptx')]]){
                const card=act(label,run),icon=el('i','');icon.dataset.lucide=symbol;card.prepend(icon);cards.append(card);
            }
            form.append(input);content.append(form,results,el('h3','','打开'),cards,status);box.append(content);
            root.lucide?.createIcons();input.focus();return tab;
        }
        for(const id of ['projectWorkspaceButton','localBrowserButton']){
            doc.getElementById(id)?.addEventListener('click',()=>{
                if(!visible){delete body.dataset.wbSurface;root.chatContentView?.sync();return;}
                if(id==='localBrowserButton'){show({id:'browser',kind:'web',title:'浏览器'});syncWeb();}
                else show({id:'files',kind:'project',title:'文件',activate:()=>workspace.open({tab:'files'})});
            },true);
        }
        button.addEventListener('click',toggle);
        doc.addEventListener('keydown',event=>{if((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase()==='b'){event.preventDefault();if(!event.repeat)toggle();}});
        return {toggle,home,sync,showSources,projectOffice,artifactOffice,artifactDocument,browserChanged,fileChanged,showProject:()=>projectTab('files')};
    }
    root.ChatWorkbenchTabs={create};
})(window);
