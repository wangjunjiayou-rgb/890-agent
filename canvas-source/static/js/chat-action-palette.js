(function(root) {
    'use strict';
    let nextId=0;
    function filterActions(actions,query) {
        const terms=String(query || '').trim().toLocaleLowerCase().split(/\s+/).filter(Boolean),seen=new Set();
        return (actions || []).filter(action=>{
            if(!action || !action.id || !action.label || typeof action.run!=='function' || seen.has(action.id))return false;
            seen.add(action.id);
            const text=[action.id,action.label,action.description,...[].concat(action.keywords || [])].join(' ').toLocaleLowerCase();
            return terms.every(term=>text.includes(term));
        });
    }
    function createClosedTabs() {
        const history=[];
        let pending=Promise.resolve();
        const latest=()=>history.findLastIndex(route=>route.current());
        function remember(route) {history.push(route);if(history.length>25)history.shift();}
        function reopen() {
            const candidates=history.filter(route=>route.current()).reverse();
            const run=async()=>{
                for(const route of candidates){
                    const index=history.indexOf(route);if(index<0||!route.current())continue;
                    history.splice(index,1);
                    try{if(await route.restore())return true;}catch(error){if(route.current())remember(route);throw error;}
                }
                return false;
            };
            const result=pending.then(run);pending=result.catch(()=>{});return result;
        }
        return {remember,reopen,available:()=>latest()>=0};
    }
    function bindFileTabs({panel,tabs,entries,active,available,scope,awaitSelection,close,activate,notify}){
        const doc=tabs.ownerDocument,win=doc.defaultView||root;
        let busy=false,hideMenu=()=>{};
        function confirmCloseAll(){
            const dialog=doc.createElement('dialog'),title=doc.createElement('h3'),message=doc.createElement('p'),footer=doc.createElement('div');
            const cancel=doc.createElement('button'),confirm=doc.createElement('button');
            dialog.className='pw-revert-dialog';title.textContent='是否关闭所有标签页？';title.id='close-file-tabs-'+(++nextId);
            dialog.setAttribute('aria-labelledby',title.id);message.className='pw-revert-description';message.textContent='此窗格内未固定的标签页将全部关闭。';
            footer.className='pw-revert-footer';cancel.className='pw-action pw-revert-cancel';confirm.className='pw-action pw-revert-confirm';
            cancel.type=confirm.type='button';cancel.textContent='取消';confirm.textContent='关闭';cancel.autofocus=true;
            cancel.onclick=()=>dialog.close();confirm.onclick=()=>dialog.close('confirmed');
            footer.append(cancel,confirm);dialog.append(title,message,footer);panel.append(dialog);
            return new Promise(resolve=>{
                dialog.addEventListener('close',()=>{dialog.remove();resolve(dialog.returnValue==='confirmed');},{once:true});
                dialog.showModal();cancel.focus();
            });
        }
        function command(target,id='close-other-tabs'){
            const strip=entries(),index=strip.indexOf(target),current=scope();
            const other=id==='close-other-tabs',all=id==='close-all-tabs';
            let batch;
            if(all)batch=strip.slice().reverse();
            else if(other)batch=strip.filter(entry=>entry!==target).reverse();
            else if(id==='close-right-tabs')batch=strip.slice(index+1).reverse();
            else batch=[target];
            const valid=()=>current()&&available()&&entries().includes(target);
            const disabled=busy||index<0||!batch.length||(all&&strip.length===1);
            async function run(){
                if(disabled||busy||!valid())return;
                busy=true;
                try{
                    if(awaitSelection&&!await awaitSelection())return;
                    if(!valid())return;
                    if(all&&(!await confirmCloseAll()||!valid()))return;
                    for(const entry of batch){
                        if(!current()||!available()||!all&&!entries().includes(target))return;
                        if(entries().includes(entry))try{await close(entry);}catch(error){notify(error);}
                    }
                    if(other&&valid())await activate(target,valid);
                }finally{busy=false;}
            }
            const labels={'close-tab':'关闭','close-other-tabs':'关闭其他标签页','close-right-tabs':'关闭右侧标签页','close-all-tabs':'关闭所有标签页'};
            return {id,label:labels[id],description:other?'Ctrl + Alt + W':'',keywords:other?['close other tabs']:[],disabled,run};
        }
        function action(origin){
            if(!win.AgentSettings?.desktopShortcuts?.()||!available()||!panel.contains(origin))return null;
            const target=entries().find(entry=>entry.key===active());
            return target?command(target):null;
        }
        function showMenu(event,node){
            const target=entries().find(entry=>entry.key===node?.dataset.fileKey);
            if(!target||!available())return;
            hideMenu();event.preventDefault();event.stopPropagation();
            const menu=doc.createElement('div'),buttons=[];
            menu.className='pw-file-menu';menu.setAttribute('role','menu');menu.setAttribute('aria-label','文件标签页');
            for(const id of ['close-tab','close-other-tabs','close-right-tabs','close-all-tabs']){
                const item=command(target,id),button=doc.createElement('button');
                button.className='pw-action';button.type='button';button.setAttribute('role','menuitem');button.textContent=item.label;button.disabled=item.disabled;
                button.onclick=()=>{hideMenu(true);item.run().catch(notify);};menu.append(button);
                if(!button.disabled)buttons.push(button);
            }
            panel.append(menu);menu.tabIndex=-1;
            const rect=node.getBoundingClientRect(),x=event.type==='contextmenu'?event.clientX:rect.left,y=event.type==='contextmenu'?event.clientY:rect.bottom;
            menu.style.left=Math.max(0,Math.min(x,win.innerWidth-menu.offsetWidth))+'px';menu.style.top=Math.max(0,Math.min(y,win.innerHeight-menu.offsetHeight))+'px';
            const outside=e=>{if(!menu.contains(e.target))hideMenu();};
            hideMenu=(restore=false)=>{hideMenu=()=>{};doc.removeEventListener('pointerdown',outside,true);menu.remove();if(restore&&node.isConnected)node.focus();};
            doc.addEventListener('pointerdown',outside,true);
            menu.addEventListener('focusout',e=>{if(!menu.contains(e.relatedTarget))hideMenu();});
            menu.addEventListener('keydown',e=>{
                if(e.key==='Escape'){e.preventDefault();e.stopPropagation();hideMenu(true);return;}
                if(!buttons.length||!['ArrowUp','ArrowDown','Home','End'].includes(e.key))return;
                e.preventDefault();e.stopPropagation();
                const index=buttons.indexOf(doc.activeElement);
                const next=e.key==='Home'?0:e.key==='End'?buttons.length-1:(index+(e.key==='ArrowUp'?-1:1)+buttons.length)%buttons.length;
                buttons[next].focus();
            });
            (buttons[0]||menu).focus();
        }
        tabs.addEventListener('contextmenu',e=>showMenu(e,e.target.closest?.('[role="tab"]')));
        tabs.addEventListener('keydown',e=>{if((e.key==='ContextMenu'||e.shiftKey&&e.key==='F10')&&!e.repeat)showMenu(e,e.target.closest?.('[role="tab"]'));});
        panel.addEventListener('keydown',e=>{
            if(e.defaultPrevented||e.isComposing||e.repeat||!e.ctrlKey||!e.altKey||e.metaKey||e.shiftKey||e.key.toLowerCase()!=='w')return;
            const item=action(e.target);if(!item||item.disabled)return;
            e.preventDefault();e.stopPropagation();item.run().catch(notify);
        });
        return action;
    }
    function create({button,getActions,getContextActions=()=>[],chats,resources,files,remoteFiles,onOpenActions=()=>{},contextKey=()=>null,notify=()=>{},document:doc=button?.ownerDocument || root.document}) {
        const view=doc.defaultView || root,id=`chat-action-palette-${++nextId}`;
        const updateShortcut=()=>{if(button && view.AgentSettings?.shortcutLabel)button.title='快捷操作 ('+view.AgentSettings.shortcutLabel('palette')+')';};
        updateShortcut();const unsubscribeShortcut=view.AgentSettings?.subscribe?.(updateShortcut);
        function make(tag,cls,text) {const node=doc.createElement(tag);node.className=cls;if(text!==undefined)node.textContent=text;return node;}
        const dialog=make('dialog','chat-action-palette');dialog.setAttribute('aria-label','快捷操作');
        const header=make('div','chat-action-palette-header');
        const input=make('input','chat-action-palette-input');input.type='search';input.placeholder='搜索操作…';input.autocomplete='off';input.spellcheck=false;
        input.setAttribute('role','combobox');input.setAttribute('aria-label','搜索快捷操作');input.setAttribute('aria-autocomplete','list');input.setAttribute('aria-expanded','false');input.setAttribute('aria-controls',`${id}-list`);
        const dismiss=make('button','chat-action-palette-dismiss','Esc');dismiss.type='button';dismiss.setAttribute('aria-label','关闭快捷操作');
        const list=make('div','chat-action-palette-list');list.id=`${id}-list`;list.setAttribute('role','listbox');list.setAttribute('aria-label','可用操作');
        const status=make('div','chat-action-palette-status');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
        const help=make('div','chat-action-palette-help','↑ ↓ 选择　Enter 打开　Esc 关闭');
        const scopes=make('div','chat-action-palette-scopes');scopes.hidden=true;scopes.setAttribute('role','tablist');scopes.setAttribute('aria-label','搜索范围');
        const scopeLabel=make('span','chat-action-palette-project'),tabs=new Map();
        for(const [key,label] of [['all','全部'],['actions','操作'],['chats','聊天'],['space','资料空间'],['files','文件'],['text','文本']]){
            if(!chats && (key==='all' || key==='chats') || key==='space' && !resources || key==='text' && !files?.canSearchText)continue;
            const tab=make('button','',label);tab.type='button';tab.setAttribute('role','tab');tabs.set(key,tab);scopes.append(tab);
        }
        scopes.append(scopeLabel);
        const rootButton=make('button','chat-file-root-button'),rootMenu=make('div','chat-file-root-menu');rootButton.type='button';rootButton.hidden=true;rootButton.setAttribute('aria-haspopup','menu');rootButton.setAttribute('aria-expanded','false');rootButton.setAttribute('aria-label','选择搜索目录');rootMenu.hidden=true;rootMenu.setAttribute('role','menu');rootMenu.setAttribute('aria-label','搜索目录');scopes.append(rootButton);
        const fileMask=make('input','chat-search-file-mask');fileMask.type='text';fileMask.maxLength=128;fileMask.placeholder='文件类型，如 *.md';fileMask.setAttribute('aria-label','文件类型');fileMask.hidden=true;scopes.append(fileMask);
        const remoteButton=make('button','chat-file-root-button','远程主机');remoteButton.type='button';remoteButton.hidden=true;remoteButton.onclick=()=>{close(false);remoteFiles?.open();};scopes.append(remoteButton);
        header.append(input,dismiss);dialog.append(header,list,status,help,scopes,rootMenu);doc.body.append(dialog);
        let actions=[],selected=-1,opened=false,openedContext=null,returnFocus=null,timer=null,disposed=false,modalOwner=null;
        let resourceRows=[],resourceError='',resourceLoading=false;
        let mode='actions',fileState={items:[]},fileScope=null,chatRows=[],chatLoading=false,chatError='',chatRequest=null,chatTimer;
        const queries=new Map(),usesChats=()=>mode==='all'||mode==='chats',isFileMode=(value=mode)=>value==='files'||value==='text';
        const QuickOpen=files && (root.ChatFileQuickOpen || (typeof module==='object' && module.exports?require('./chat-file-quick-open.js'):null));
        const fileSearch=QuickOpen?.create({...files,onChange:state=>{fileState=state;if(opened && isFileMode())renderFiles();else if(opened && mode==='all')render(true);}});
        function syncOuterRail(){
            if(chats && view.frameElement)view.parent.postMessage({type:'studio-search-dialog'},view.location.origin);
        }
        function filesAvailable(){return !modalOwner && Boolean(fileSearch && QuickOpen.scopeKey(files.context()));}
        function clearTimer() {if(timer!==null)view.clearInterval(timer);timer=null;}
        function close(focus=true) {
            if(!opened && !dialog.open)return;
            opened=false;modalOwner=null;closeRoots();stopChatSearch();fileSearch?.stop();clearTimer();input.setAttribute('aria-expanded','false');input.removeAttribute('aria-activedescendant');
            const target=returnFocus;returnFocus=null;
            if(dialog.open)dialog.close();syncOuterRail();
            const focusTarget=target?.id==='chatSearchTrigger' ? doc.getElementById('messageInput') || target : target;
            if(focus && focusTarget?.isConnected!==false)focusTarget?.focus?.({preventScroll:true});
        }
        function sync() {
            if(opened && modalOwner && (!modalOwner.open || !modalOwner.isConnected)){close(false);return false;}
            if(opened && !Object.is(openedContext,contextKey())) {close(false);return false;}
            if(opened && isFileMode() && !fileSearch.current()){close(false);return false;}
            return opened && !disposed;
        }
        function select(index,scroll=false) {
            selected=index;
            const rows=[...list.children].filter(node=>node.getAttribute('role')==='option');
            rows.forEach((node,i)=>node.setAttribute('aria-selected',String(i===selected)));
            const row=rows[selected];
            if(row) {input.setAttribute('aria-activedescendant',row.id);if(scroll)row.scrollIntoView({block:'nearest'});}
            else input.removeAttribute('aria-activedescendant');
        }
        function stopChatSearch(){
            clearTimeout(chatTimer);chatRequest?.abort();chatRequest=null;
        }
        function searchChats(){
            stopChatSearch();
            const query=input.value.trim();chatRows=[];chatLoading=false;chatError='';
            resourceRows=[];resourceLoading=false;resourceError='';
            if(!usesChats() && mode!=='space')return;
            if(!query && usesChats())chatRows=chats.recent();
            if(!query && mode!=='space' && !(mode==='all' && resources)){render();return;}
            const request=new AbortController();chatRequest=request;chatLoading=!!query && usesChats();resourceLoading=!!resources && (mode==='space'||mode==='all');render();
            chatTimer=setTimeout(async()=>{
                const current=()=>!request.signal.aborted && sync();
                if(resourceLoading)resources(query,request.signal).then(rows=>{if(current())resourceRows=rows;})
                    .catch(error=>{if(current())resourceError=error.message || '无法读取资料';})
                    .finally(()=>{if(current()){resourceLoading=false;render(true);}});
                if(chatLoading){
                    try{
                        const data=await chats.search(query,{signal:request.signal,limit:40});
                        if(current())chatRows=data.conversations || [];
                    }catch(error){if(current())chatError=error.message || '无法搜索聊天';}
                    if(current()){chatLoading=false;render(true);}
                }
            },150);
        }
        function render(preserve=false) {
            if(!sync())return;
            if(isFileMode()){renderFiles();return;}
            const previous=preserve?actions[selected]?.id:null;
            const query=input.value.trim(),unified=chats && !modalOwner;
            actions=mode==='chats'||mode==='space'?[]:filterActions([...getActions(),...getContextActions(returnFocus)],query);
            if(usesChats()){
                if(mode==='all' && !query)actions=actions.filter(item=>item.id==='new' || item.id==='open-folder');
                actions=actions.map(item=>({...item,group:query?'操作':'快捷操作'}));
                const recent=mode==='all'?chatRows.slice(0,5):chatRows;
                const ordered=!query && mode==='chats'?[...recent.filter(item=>item.pinned),...recent.filter(item=>!item.pinned)]:recent;
                for(const item of ordered){
                    actions.push({id:'chat:'+item.id,label:item.title || '新聊天',description:item.local_project?.name,
                        group:!query && mode==='chats' && item.pinned?'置顶聊天':'聊天',chat:item});
                }
            }
            if(resources && (mode==='space'||mode==='all')){
                for(const item of (mode==='space'?resourceRows:resourceRows.slice(0,5)))actions.push({...item,group:'本地资料',resource:true});
            }
            if(mode==='all' && fileScope)for(const file of (fileState.items || []).slice(0,5)){
                actions.push({id:'file:'+JSON.stringify([file.root_id,file.path]),label:file.label,description:file.relative_directory || file.root,
                    group:query?'文件':'最近的文件',file});
            }
            list.replaceChildren();let lastGroup;
            actions.forEach((action,index)=>{
                const row=make('div','chat-action-palette-option');row.id=`${id}-option-${index}`;row.setAttribute('role','option');row.setAttribute('aria-disabled',String(!!action.disabled));
                if(action.id==='capture-appshot')row.dataset.appshotCapture='';
                if(action.group && lastGroup!==action.group){
                    const heading=make('div','chat-search-group-label',action.group);heading.setAttribute('role','presentation');list.append(heading);lastGroup=action.group;
                }
                if(unified){
                    const name=action.file||action.resource?'File':action.chat?'MessageCircle':action.id==='new'?'SquarePen':action.id==='open-folder'?'FolderOpen':'Command';
                    const shape=root.lucide?.icons?.[name],image=make('span','chat-search-result-icon');
                    image.setAttribute('aria-hidden','true');
                    if(action.file && root.ChatFileIcons?.getSvg(action.file.path,action.file.kind))image.innerHTML=root.ChatFileIcons.getSvg(action.file.path,action.file.kind);
                    else if(shape)image.append(root.lucide.createElement(shape));
                    row.append(image);
                }
                row.append(make('span','chat-action-palette-label',action.label));
                if(action.description){
                    const hint=make('span','chat-action-palette-description',action.description);
                    if(unified && ['new','open-folder'].includes(action.id))hint.className+=' chat-search-key';
                    row.append(hint);
                }
                row.addEventListener('click',()=>execute(action.id));
                row.addEventListener('pointermove',event=>{if(!action.disabled && (event.movementX || event.movementY))select(index);});
                list.append(row);
            });
            const retained=actions.findIndex(action=>action.id===previous && !action.disabled);
            select(retained>=0?retained:actions.findIndex(action=>!action.disabled));
            const loading=(mode==='space' || usesChats()) && (resourceLoading || chatLoading || mode==='all' && fileScope && fileState.loading);
            if(unified)dialog.classList.toggle('chat-search-loading',!!loading);
            status.textContent=(mode==='space' || mode==='all') && resourceError ? resourceError : usesChats() && chatError ? chatError : actions.length ? (unified?'':`${actions.length} 项操作`) :
                loading?'':unified?'没有匹配项':'没有匹配的操作';
            list.setAttribute('aria-busy',String(!!loading));
            status.hidden=!status.textContent;
        }
        function fragments(node,text,ranges,dimUnmatched=false){
            let offset=0;const valid=[];
            for(const range of Array.isArray(ranges)?ranges:[]){
                const start=range.startOffset,end=range.endOffset;
                if(!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<offset || end<=start || end>text.length)continue;
                valid.push(range);offset=end;
            }
            offset=0;const unmatchedClass=dimUnmatched && valid.length?'chat-file-unmatched':'';
            for(const {startOffset:start,endOffset:end} of valid){
                if(start>offset)node.append(make('span',unmatchedClass,text.slice(offset,start)));
                node.append(make('span','chat-file-match',text.slice(start,end)));offset=end;
            }
            if(offset<text.length)node.append(make('span',unmatchedClass,text.slice(offset)));
        }
        function renderFiles(){
            if(!sync())return;
            status.hidden=false;remoteButton.hidden=!remoteFiles?.available();
            const previous=actions[selected] && JSON.stringify([actions[selected].root_id,actions[selected].path,actions[selected].line]);actions=fileState.items || [];list.replaceChildren();
            if(fileState.direct && fileState.error && !fileState.loading && !fileState.opening)actions=[{retry:true,label:'无法检查路径，选择以重试',path:'direct-path-retry'}];
            rootButton.hidden=!fileScope?.pickable && (!fileScope?.multiRoot || !fileState.roots?.length);scopeLabel.hidden=!rootButton.hidden;
            rootButton.setAttribute('aria-haspopup',fileScope?.pickable&&!fileScope.projectId?'dialog':'menu');
            const selectedRoot=fileState.roots?.find(item=>item.root_id===fileState.rootId);rootButton.textContent=fileState.picked?'在 '+fileState.picked.root.split(/[\\/]/).filter(Boolean).pop()+' 中':selectedRoot?'在 '+selectedRoot.label+' 中':fileState.roots?.length>1?'文件夹':fileScope?.name || '文件夹';rootButton.title=fileState.picked?.root || selectedRoot?.path || fileScope?.root || '';rootButton.disabled=!!(fileState.opening || fileState.picking);
            list.setAttribute('aria-label',fileState.query?'文件':'最近文件');
            actions.forEach((item,index)=>{
                if(item.retry){const row=make('div','chat-action-palette-option',item.label);row.id=`${id}-option-${index}`;row.setAttribute('role','option');row.setAttribute('aria-disabled','false');row.title=fileState.error;row.addEventListener('click',()=>selectFile(item));row.addEventListener('pointermove',event=>{if(event.movementX || event.movementY)select(index);});list.append(row);return;}
                const row=make('div','chat-action-palette-option chat-file-option');row.id=`${id}-option-${index}`;row.setAttribute('role','option');row.setAttribute('aria-disabled',String(Boolean(fileState.opening)));row.title=(item.root?item.root+'/':'')+item.path;
                const icon=make('span','chat-file-icon');icon.setAttribute('aria-hidden','true');
                const fileIcon=root.ChatFileIcons?.getSvg(item.path,item.kind);if(fileIcon)icon.innerHTML=fileIcon;else icon.append(QuickOpen.createIcon(doc,item.kind));
                const title=make('span','chat-file-name');fragments(title,item.line?item.label+':'+item.line:item.label,item.label_fragments,true);
                const pathOnly=Boolean(item.direct || fileState.query && item.path_fragments?.length && !item.label_fragments?.length),hasDescription=Boolean(item.relative_directory && !pathOnly);
                const line=make('span','chat-file-line'+(hasDescription?' has-description':''));line.append(title);
                if(hasDescription)line.append(make('span','chat-file-parent',item.relative_directory));
                if(!item.direct && fileState.roots?.length>1)line.append(make('span','chat-file-parent',fileState.roots.find(entry=>entry.root_id===item.root_id)?.label || ''));
                const text=make('span','chat-file-text');text.append(line);
                if(item.line)text.append(make('span','chat-file-path',item.preview));
                if(pathOnly){const path=make('span','chat-file-path');if(item.direct)path.textContent=fileState.query;else fragments(path,item.path,item.path_fragments);text.append(path);}
                row.append(icon,text);row.addEventListener('click',()=>selectFile(item));row.addEventListener('pointermove',event=>{if(!fileState.opening && (event.movementX || event.movementY))select(index);});list.append(row);
            });
            const retained=actions.findIndex(item=>JSON.stringify([item.root_id,item.path,item.line])===previous);select(retained>=0?retained:actions.length?0:-1);
            let message=fileState.opening?'正在打开…':fileState.loading?(fileState.direct?'正在检查文件…':fileState.query?'搜索文件…':'加载最近文件…'):fileState.error || (fileState.emptyScope?'请先选择文件夹，再搜索文件':null) || (actions.length?(fileState.query?'文件':'最近文件'):(fileState.query?'没有匹配的文件':'输入名称搜索文件'));
            if(mode==='text' && !fileState.opening && !fileState.error){
                message=fileState.emptyScope?'请先选择文件夹，再搜索文本':!input.value.trim()?'输入要在文件中查找的文本':fileState.loading?'正在搜索…':actions.length?'匹配行':'没有匹配项';
            }
            if(fileState.partial && !fileState.opening && !fileState.error){
                if(actions.length)message+=' · 仅显示已扫描范围内的结果';
                else message=fileState.query?'扫描未完成，已扫描范围内没有匹配的文件':'扫描未完成，已扫描范围内没有最近文件';
            }
            if(fileState.truncated)message+=' · 仅显示前 '+actions.length+' 项结果';
            if(fileState.issues?.length)message+=' · '+fileState.issues.join('；');
            status.textContent=message;
            if((fileState.error || fileState.partial) && !fileState.direct && !fileState.opening && !fileState.loading){const retry=make('button','chat-file-retry','重试');retry.type='button';retry.onclick=()=>fileSearch.query(input.value,true);status.append(retry);}
        }
        function closeRoots(focus=false){rootMenu.hidden=true;rootButton.setAttribute('aria-expanded','false');if(focus)rootButton.focus();}
        function openRoots(){
            if(fileScope?.pickable&&!fileScope.projectId){fileSearch.chooseFolder().finally(()=>{if(mode==='files'&&dialog.open)rootButton.focus();});return;}
            if(rootButton.hidden || rootButton.disabled)return;rootMenu.replaceChildren();
            for(const entry of (fileScope?.projectId?[{root_id:null,label:fileScope?.name || '所有项目文件夹'},...(fileState.roots || [])]:[])){const option=make('button','',entry.label);option.type='button';option.setAttribute('role','menuitemradio');option.setAttribute('aria-checked',String(!fileState.picked && entry.root_id===fileState.rootId));option.title=entry.path || fileScope?.root || '';option.onclick=()=>{closeRoots();fileSearch.chooseRoot(entry.root_id);input.focus();};rootMenu.append(option);}
            if(fileScope?.pickable){const choose=make('button','','选择文件夹…');choose.type='button';choose.setAttribute('role','menuitem');choose.onclick=async()=>{closeRoots();await fileSearch.chooseFolder();if(mode==='files'&&dialog.open)rootButton.focus();};rootMenu.append(choose);}
            rootMenu.hidden=false;rootButton.setAttribute('aria-expanded','true');(rootMenu.querySelector('[aria-checked="true"]') || rootMenu.firstElementChild)?.focus();
        }
        rootButton.onclick=()=>rootMenu.hidden?openRoots():closeRoots(true);
        rootMenu.addEventListener('keydown',event=>{if(event.isComposing)return;const items=[...rootMenu.children],index=items.indexOf(doc.activeElement);if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeRoots(true);return;}const next=event.key==='Home'?0:event.key==='End'?items.length-1:event.key==='ArrowDown'?(index+1)%items.length:event.key==='ArrowUp'?(index-1+items.length)%items.length:null;if(next!==null){event.preventDefault();event.stopPropagation();items[next]?.focus();}});
        async function selectFile(item){
            if(!sync() || (!isFileMode() && mode!=='all'))return;
            const sourceMode=mode;
            if(item?.retry){fileSearch.query(input.value,true);return;}
            const result=await fileSearch.select(item);
            if(!result || !sync() || mode!==sourceMode)return;
            close(false);result.focus?.();
        }
        function setMode(next,{restore=false}={}){
            if(isFileMode(next) && (!filesAvailable() || next==='text' && !files.canSearchText?.()) || (next==='chats' || next==='all') && (!chats || modalOwner) || next==='space' && (!resources || modalOwner))return false;
            closeRoots();stopChatSearch();rootButton.hidden=true;remoteButton.hidden=next!=='files'||!remoteFiles?.available();scopeLabel.hidden=false;
            fileSearch?.stop();mode=next;fileState={items:[]};fileScope=(isFileMode(next)||next==='all') && filesAvailable()?files.context():null;
            dialog.className='chat-action-palette'+(chats && !modalOwner?' chat-action-palette-unified':'')+(isFileMode(next)?' chat-action-palette-files':'');
            const frame=view.frameElement;
            if(frame && chats && !modalOwner){
                const rect=frame.getBoundingClientRect(),zoom=dialog.currentCSSZoom || 1;
                const offset=(view.parent.innerWidth/2-rect.left-rect.width/2)/zoom;
                dialog.style.setProperty('--search-window-offset',offset+'px');
            }
            const placeholder={all:'搜索 890 Agent',chats:'搜索聊天',actions:'搜索操作…',space:'搜索本地资料',files:'搜索文件',text:'在文件中查找'}[next];
            dialog.setAttribute('aria-label',next==='actions'?'快捷操作':placeholder);input.placeholder=placeholder;input.maxLength=isFileMode(next)?256:1024;
            input.setAttribute('aria-label',next==='files'?'搜索项目文件':next==='actions'?'搜索快捷操作':placeholder);
            scopes.hidden=!!modalOwner || (!chats && !filesAvailable());help.hidden=isFileMode(next)||!!chats;fileMask.hidden=next!=='text';
            for(const [name,tab] of tabs){
                tab.hidden=isFileMode(name) && (!filesAvailable() || name==='text' && !files.canSearchText?.());
                tab.setAttribute('aria-selected',String(name===next));tab.tabIndex=name===next?0:-1;
            }
            scopeLabel.textContent=next==='files'?fileScope?.name || '':'';scopeLabel.title=next==='files'?fileScope?.root || '':'';
            if(isFileMode(next)){
                if(restore && next==='files')input.value=queries.get(QuickOpen.historyKey(fileScope)) || '';
                if(!fileSearch.begin({text:next==='text',mask:fileMask.value}))return false;fileSearch.query(input.value,true);
            }else{
                list.setAttribute('aria-label',usesChats() || next==='space'?'搜索结果':'可用操作');
                if(usesChats() || next==='space'){searchChats();if(fileScope && fileSearch.begin())fileSearch.query(input.value,true);}
                else render();
                if(next==='actions'||next==='all')onOpenActions();
            }
            input.focus();return true;
        }
        function move(delta) {
            if(!sync())return;
            const enabled=actions.map((action,index)=>action.disabled?-1:index).filter(index=>index>=0);
            if(!enabled.length)return;
            if(isFileMode() && fileState.opening)return;
            const current=enabled.indexOf(selected),index=current<0?(delta>0?0:enabled.length-1):isFileMode()?Math.max(0,Math.min(enabled.length-1,current+delta)):(current+delta+enabled.length)%enabled.length;
            select(enabled[index],true);
        }
        function execute(actionId) {
            if(!sync())return;
            const entry=actions.find(item=>item.id===actionId);
            if(entry?.resource){close();Promise.resolve().then(()=>entry.run()).catch(error=>notify(error.message));return;}
            if(entry?.file){selectFile(entry.file);return;}
            if(entry?.chat){close();Promise.resolve().then(()=>chats.open(entry.chat)).catch(error=>notify(error.message));return;}
            // Availability can change while a task runs; resolve the current callback before invoking it.
            const action=filterActions([...getActions(),...getContextActions(returnFocus)],'').find(item=>item.id===actionId);
            if(!action || action.disabled) {render(true);return;}
            close();
            try {Promise.resolve(action.run()).catch(error=>notify(error?.message || '暂时无法打开此操作'));}
            catch(error) {notify(error?.message || '暂时无法打开此操作');}
        }
        function open({mode:requested,query:initialQuery}={}) {
            if(disposed)return false;
            const others=[...doc.querySelectorAll('dialog[open]')].filter(node=>node!==dialog);
            requested??=chats && !others.length?'all':'actions';
            if(others.length && (requested!=='actions' || others.length!==1 || !others[0].classList.contains('chat-remote-files')))return false;
            if(isFileMode(requested) && !filesAvailable())return false;
            if(opened && sync()) {if(mode!==requested)setMode(requested);input.focus();return true;}
            modalOwner=others[0]||null;returnFocus=doc.activeElement;openedContext=contextKey();opened=true;input.value='';
            let selection='';
            if(requested==='files' && returnFocus?.type!=='password'){
                if(typeof returnFocus?.value==='string' && Number.isSafeInteger(returnFocus.selectionStart) && Number.isSafeInteger(returnFocus.selectionEnd))selection=returnFocus.value.slice(returnFocus.selectionStart,returnFocus.selectionEnd).trim();
                else{const range=doc.getSelection?.();if(returnFocus?.contains?.(range?.anchorNode) && returnFocus?.contains?.(range?.focusNode))selection=String(range).trim();}
                if(selection.length>256 || /[\r\n\0]/.test(selection))selection='';
            }
            if(requested==='files' && typeof initialQuery==='string')selection=initialQuery.trim();
            input.value=selection;
            if(!setMode(requested,{restore:!selection})){opened=false;return false;}dialog.showModal();syncOuterRail();input.setAttribute('aria-expanded','true');input.focus();
            // The caller can also sync immediately; polling only exists while this modal is open.
            timer=view.setInterval(()=>{if(sync() && mode==='all' && Boolean(fileScope)!==filesAvailable())setMode('all');},200);return true;
        }
        function globalKey(event) {
            if(event.defaultPrevented || event.isComposing || event.repeat || event.altKey)return;
            if(view.AgentSettings?.desktopShortcuts?.() && event.ctrlKey && !event.metaKey && event.shiftKey && event.key.toLowerCase()==='t'){
                if(opened || [...doc.querySelectorAll('dialog[open]')].some(node=>!node.classList.contains('chat-remote-files')))return;
                const action=getActions().find(item=>item.id==='reopen-closed-tab');if(!action||action.disabled)return;
                event.preventDefault();event.stopPropagation();Promise.resolve(action.run()).catch(error=>notify(error.message));return;
            }
            const matches=view.AgentSettings?.matchesShortcut;
            if(matches?!matches('palette',event):(!event.shiftKey || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase()!=='p'))return;
            if(opened && mode==='all'){close();event.preventDefault();event.stopPropagation();return;}
            if(open()) {event.preventDefault();event.stopPropagation();}
        }
        function nextScope(delta){
            const names=[...tabs].filter(([,tab])=>!tab.hidden).map(([key])=>key);
            const next=(names.indexOf(mode)+delta+names.length)%names.length;return names[next];
        }
        function inputKey(event) {
            if(event.defaultPrevented || event.isComposing || event.keyCode===229)return;
            if(event.key==='Tab' && !event.ctrlKey && !event.metaKey && !event.altKey && !scopes.hidden){event.preventDefault();event.stopPropagation();setMode(nextScope(event.shiftKey?-1:1));return;}
            if(isFileMode()){
                if(event.key==='Home' || event.key==='End'){event.preventDefault();event.stopPropagation();if(!fileState.opening)select(event.key==='Home'?0:actions.length-1,true);return;}
                const key=event.key.toLowerCase(),delta=event.key==='ArrowDown' || event.ctrlKey && ['n','j'].includes(key)?1:event.key==='ArrowUp' || event.ctrlKey && ['p','k'].includes(key)?-1:0;
                if(delta){event.preventDefault();event.stopPropagation();if(event.metaKey)select(delta>0?actions.length-1:0,true);else move(delta);return;}
                if(event.key==='Enter'){event.preventDefault();event.stopPropagation();if(!event.repeat && actions[selected])selectFile(actions[selected]);return;}
            }
            if(event.key==='ArrowDown' || event.key==='ArrowUp') {event.preventDefault();event.stopPropagation();move(event.key==='ArrowDown'?1:-1);}
            else if(event.key==='Enter') {event.preventDefault();event.stopPropagation();if(!event.repeat && actions[selected])execute(actions[selected].id);}
        }
        dialog.addEventListener('keydown',event=>{
            if(event.key==='F6' && chats && !modalOwner && (mode!=='files' || rootButton.hidden) && !event.defaultPrevented && !event.isComposing){event.preventDefault();event.stopPropagation();if(doc.activeElement===input)tabs.get(mode).focus();else input.focus();return;}
            if(event.key==='F6' && !event.defaultPrevented && !event.isComposing && mode==='files' && !rootButton.hidden && !rootButton.disabled){event.preventDefault();event.stopPropagation();closeRoots();if(doc.activeElement===input)rootButton.focus();else input.focus();return;}
            if(event.key==='Escape' && !event.defaultPrevented && !event.isComposing && event.keyCode!==229){event.preventDefault();event.stopPropagation();close();}
        });
        function cancel(event) {event.preventDefault();close();}
        function closed() {if(!dialog.open) {syncOuterRail();opened=false;modalOwner=null;stopChatSearch();fileSearch?.stop();clearTimer();returnFocus=null;input.setAttribute('aria-expanded','false');}}
        function trigger() {open();}
        function pagehide(event) {if(!event.persisted)dispose();}
        function dispose() {
            if(disposed)return;close(false);disposed=true;unsubscribeShortcut?.();button?.removeEventListener('click',trigger);doc.removeEventListener('keydown',globalKey);view.removeEventListener?.('pagehide',pagehide);dialog.remove();
        }
        fileMask.addEventListener('input',()=>{if(mode==='text' && sync())fileSearch.setMask(fileMask.value);});
        input.addEventListener('input',()=>{if(isFileMode() && sync()){if(mode==='files')queries.set(QuickOpen.historyKey(fileScope),input.value);fileSearch.query(input.value);}else if((mode==='space'||usesChats()) && sync()){searchChats();if(fileScope)fileSearch.query(input.value);}else render();});input.addEventListener('keydown',inputKey);dismiss.addEventListener('click',()=>close());
        for(const [name,tab] of tabs)tab.addEventListener('click',()=>setMode(name));
        scopes.addEventListener('keydown',event=>{if(event.target!==rootButton && ['ArrowLeft','ArrowRight','Home','End'].includes(event.key) && !event.isComposing){event.preventDefault();event.stopPropagation();const next=event.key==='Home'?[...tabs.keys()][0]:event.key==='End'?[...tabs].filter(([,tab])=>!tab.hidden).at(-1)[0]:nextScope(event.key==='ArrowLeft'?-1:1);setMode(next);tabs.get(next).focus();}});
        dialog.addEventListener('click',event=>{if(event.target!==dialog)return;const box=dialog.getBoundingClientRect();if(event.clientX<box.left || event.clientX>box.right || event.clientY<box.top || event.clientY>box.bottom)close();});
        dialog.addEventListener('cancel',cancel);dialog.addEventListener('close',closed);button?.addEventListener('click',trigger);doc.addEventListener('keydown',globalKey);view.addEventListener?.('pagehide',pagehide);
        return {open,close,sync,refresh:()=>render(true),dispose,isOpen:()=>opened};
    }
    const api={create,filterActions,createClosedTabs,bindFileTabs};if(typeof module!=='undefined' && module.exports)module.exports=api;else root.ChatActionPalette=api;
})(typeof window!=='undefined'?window:globalThis);
