import {editStoryboardAudio} from './smart-canvas-storyboard-audio.js';
import {storyboardLayout} from './smart-canvas-storyboard-layout.js';
import {storyboardAgentDock} from './smart-canvas-storyboard-dock.js';
import {legacyScriptCsv} from './smart-canvas-script-legacy.js';

const groups=[
    {name:'文本',types:['text','script'],glyph:'scroll-text'},
    {name:'图片',types:['image','director'],glyph:'image'},
    {name:'视频',types:['video','edit'],glyph:'video'},
    {name:'音频',types:['audio'],glyph:'audio-lines'}
];

export function bindStoryboard({trigger,canvasId,agentPane,openAgent,closeAgent,notify,nodes,connections,current,select,focus,agent,canSelect,openClip,saveAudioEdit,menu,positionMenu,hideMenu,element,button,icon,icons}) {
    const view=element('section','storyboard');view.setAttribute('aria-label','故事板');view.hidden=true;
    const assets=element('section','storyboard-assets'),head=element('div','storyboard-heading'),library=element('div','storyboard-library');
    const inspector=element('section','storyboard-inspector');inspector.setAttribute('aria-label','素材详情');
    const splitter=element('div','storyboard-splitter');splitter.setAttribute('role','separator');splitter.setAttribute('aria-orientation','vertical');splitter.setAttribute('aria-label','调整素材详情宽度');splitter.tabIndex=0;
    const collapseKey='smart-canvas.storyboard.collapsed.';
    const scrollableLists='.storyboard-text-list,.storyboard-image-list';
    const mountSections=storyboardLayout(element,()=>{libraryKey='';renderLibrary();icons();});
    const collapsed=new Set(),history=[];
    for(const group of groups){
        if(localStorage.getItem(collapseKey+group.types[0])==='1')collapsed.add(group.name);
    }
    let cursor=-1,playTimer,libraryKey='',detailId='',previewKey='',controlsKey='',outputIndex=0,fullscreen,closeAudioEdit;
    const preview=element('div','storyboard-preview');
    function tool(label,action,glyph) {
        const b=button('',action,glyph);b.setAttribute('aria-label',label);b.title=label;return b;
    }
    const back=tool('后退',()=>visit(cursor-1),'arrow-left'),forward=tool('前进',()=>visit(cursor+1),'arrow-right');
    const searchBox=element('div','storyboard-search'),search=element('input');
    search.type='search';search.placeholder='搜索名称';search.setAttribute('aria-label',search.placeholder);
    const searchToggle=tool(search.placeholder,()=>{showSearch(true);search.focus();},'search');
    const clearSearch=tool('清空',()=>{search.value='';search.oninput();search.focus();},'x');
    function showSearch(open){
        searchBox.classList.toggle('open',open);search.tabIndex=open?0:-1;clearSearch.hidden=!search.value;
        searchToggle.setAttribute('aria-expanded',String(open));
    }
    search.onblur=()=>{if(!search.value)showSearch(false);};
    search.onkeydown=e=>{
        if(e.key!=='Escape')return;
        e.stopPropagation();e.preventDefault();
        if(search.value){search.value='';search.oninput();}else search.blur();
    };
    searchBox.append(searchToggle,search,clearSearch);showSearch(false);
    const returning=button('返回节点画布',()=>leave(),'workflow','storyboard-return');
    const selectedIds=new Set();
    let selecting=false,submitting=false;
    const batchToggle=tool('批量操作',()=>setSelecting(!selecting),'list');
    const batchBar=element('div','storyboard-batch');batchBar.setAttribute('role','toolbar');batchBar.setAttribute('aria-label','批量操作');
    const checkLabel=element('label'),count=element('span'),allToggle=element('input');
    allToggle.type='checkbox';allToggle.onchange=()=>{
        const keys=matchingIds(),remove=keys.length && keys.every(key=>selectedIds.has(key));
        for(const key of keys){if(remove)selectedIds.delete(key);else selectedIds.add(key);}
        syncBatch();
    };
    const cancel=tool('退出批量操作',()=>{setSelecting(false);batchToggle.focus();},'x');
    const add=button('添加到对话',()=>applyBatch(false),'message-square'),save=button('下载',()=>applyBatch(true),'download');
    checkLabel.append(allToggle,count);batchBar.append(cancel,checkLabel,add,save);batchBar.hidden=true;
    head.append(element('h2','','项目素材'),back,forward,searchBox,batchToggle);
    const content=element('div','storyboard-content');
    assets.append(head,library);content.append(assets,splitter,inspector,batchBar);view.append(content,returning);document.body.append(view);
    const dock=storyboardAgentDock({view,content,canvasId,pane:agentPane,openAgent,closeAgent,notify,element,button,icon,menu,positionMenu,hideMenu});
    const detailWidthKey='smart-canvas.storyboard.detail-width',savedDetailWidth=Number(localStorage.getItem(detailWidthKey));
    if(savedDetailWidth>0)view.style.setProperty('--story-detail-preferred',savedDetailWidth+'px');

    function matchingIds(){
        const all=nodes(),filter=search.value.trim().toLowerCase();
        return ['图片','视频','文本','音频'].flatMap(name=>{
            const types=groups.find(group=>group.name===name).types;
            return all.filter(n=>types.includes(n.type) && (n.title || name).toLowerCase().includes(filter)).map(n=>n.id);
        });
    }
    function selectedNodes(){
        const byId=new Map(nodes().map(n=>[n.id,n]));
        return [...selectedIds].map(id=>byId.get(id)).filter(Boolean);
    }
    const isLegacy=n=>n.type==='script' && n.scriptVersion==='legacy';
    const canDownload=n=>isLegacy(n)?Boolean(n.shots?.length):Boolean(n.url || (['text','script'].includes(n.type) && (n.prompt || n.shots?.length)));
    function archiveItems(selected){
        return selected.flatMap(n=>{
            if(isLegacy(n)){
                const text=legacyScriptCsv(n,{nodes:nodes(),connections:connections()});
                const name=(n.title || '脚本').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').trim() || 'file';
                return text?[{name:name+'.csv',kind:'script',text}]:[];
            }
            if(n.type==='text' || n.type==='script'){
                const text=[n.prompt,...(n.shots || [])].filter(Boolean).join('\n');
                return text?[{name:n.title,kind:'text',text}]:[];
            }
            return n.url?[{name:n.title,url:n.url}]:[];
        });
    }
    async function downloadArchive(selected){
        const filename='故事板素材.zip',response=await fetch('/api/canvas-assets/download',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({filename,items:archiveItems(selected)})});
        if(!response.ok)throw Error('素材下载失败（'+response.status+'）');
        const a=element('a');a.download=filename;a.href=URL.createObjectURL(await response.blob());a.click();
        setTimeout(()=>URL.revokeObjectURL(a.href),30000);
    }
    function syncBatch(){
        batchToggle.hidden=!canSelect() || !nodes().some(n=>groups.some(group=>group.types.includes(n.type)));
        if(batchToggle.hidden){selecting=false;selectedIds.clear();}
        batchToggle.setAttribute('aria-pressed',String(selecting));batchBar.hidden=!selecting;
        view.classList.toggle('selecting',selecting);
        const currentId=current()?.id;
        for(const card of library.querySelectorAll('.storyboard-card')){
            card.setAttribute('aria-pressed',String(selecting?selectedIds.has(card.dataset.nodeId):currentId===card.dataset.nodeId));
        }
        if(!selecting)return;
        const selected=selectedNodes(),keys=matchingIds(),all=keys.length>0 && keys.every(key=>selectedIds.has(key));
        count.textContent=selected.length?'已选择 '+selected.length+' 项':'全选当前页';
        cancel.disabled=submitting;allToggle.disabled=submitting || !keys.length;
        allToggle.checked=all;allToggle.indeterminate=!all && selected.length>0;
        add.disabled=submitting || !selected.length;save.disabled=submitting || !selected.some(canDownload);
    }
    function setSelecting(on){
        selecting=on;selectedIds.clear();
        if(on && current())choose('');
        syncBatch();
    }
    function addToChat(items,from){
        return agent(items,from);
    }
    async function applyBatch(exporting){
        if(submitting || !selecting)return;
        const selected=selectedNodes();if(!selected.length)return;
        submitting=true;syncBatch();
        try{
            if(exporting){
                const items=selected.filter(canDownload);
                if(items.length===1 && items[0].type==='text')download(items[0]);
                else await downloadArchive(items);
            }else{
                await addToChat(selected,add);
            }
            setSelecting(false);
        }finally{submitting=false;syncBatch();}
    }
    document.addEventListener('keydown',e=>{
        if(!selecting || view.hidden || e.key!=='Escape' || e.isComposing || e.keyCode===229)return;
        setSelecting(false);batchToggle.focus({preventScroll:true});
    });

    function visit(index) {
        const id=history[index];
        if(id && !nodes().some(n=>n.id===id))return;
        cursor=index;select(id || '');
    }
    function choose(id) {
        if(history[cursor]!==id){
            history.splice(cursor+1);history.push(id);
            if(history.length>50)history.shift();
            cursor=history.length-1;
        }
        select(id);
    }
    function stopPlayback(){clearInterval(playTimer);playTimer=null;}
    function leave(n) {
        if(view.hidden)return;
        stopPlayback();setSelecting(false);view.hidden=true;document.body.classList.remove('show-storyboard');hideMenu();dock.leave();
        window.history.replaceState({...window.history.state,storyboardCanvas:null,storyboardAgentWasOpen:null},'');
        closeAudioEdit?.();fullscreen?.close();detailId='';previewKey='';outputIndex=0;
        inspector.replaceChildren();preview.replaceChildren();
        if(n)focus(n);else select(current()?.id || '');
        trigger.focus({preventScroll:true});
    }
    function open() {
        hideMenu();if(!view.hidden)return;
        view.hidden=false;document.body.classList.add('show-storyboard');
        const entry=window.history.state,wasOpen=dock.enter(trigger,entry?.storyboardCanvas===canvasId?entry.storyboardAgentWasOpen:undefined);
        window.history.replaceState({...entry,storyboardCanvas:canvasId,storyboardAgentWasOpen:wasOpen},'');
        showSearch(Boolean(search.value));choose(current()?.id || '');
    }
    trigger.setAttribute('aria-haspopup','menu');
    trigger.onclick=()=>{
        if(trigger.getAttribute('aria-expanded')==='true'){hideMenu();return;}
        const rect=trigger.getBoundingClientRect(),canvas=button('节点画布',()=>view.hidden?hideMenu():leave(),'workflow'),story=button('故事板',open,'gallery-horizontal-end');
        for(const [b,checked] of [[canvas,view.hidden],[story,!view.hidden]]){b.setAttribute('role','menuitemradio');b.setAttribute('aria-checked',String(checked));}
        menu(rect.left,rect.top-82,[canvas,story],trigger);
    };

    function media(n,thumbnail=false,url=n.url) {
        const isText=['text','script'].includes(n.type);
        if(url && !isText){
            const tag={image:'img',director:'img',video:'video',edit:'video',audio:'audio'}[n.type];
            if(thumbnail && tag==='audio')return icon('audio-lines');
            const item=element(tag);item.src=url;
            if(tag==='img'){item.alt=thumbnail?'':n.title || '图片';item.loading='lazy';}
            else {item.preload='metadata';item.controls=!thumbnail;if(tag==='video'){item.playsInline=true;item.muted=thumbnail;}}
            return item;
        }
        const content=[n.prompt,...(n.shots || [])].filter(Boolean).join('\n');
        if(isText && content)return element(thumbnail?'span':'pre','storyboard-text',content);
        return icon(groups.find(g=>g.types.includes(n.type))?.glyph || 'file');
    }
    function download(n,url) {
        if(isLegacy(n))return downloadArchive([n]);
        const a=element('a');
        if(url){
            const source=new URL(url,location.href),title=n.title || n.userUpload?.name || n.type;
            const ext=/\.(png|jpe?g|webp|gif|avif|bmp|tiff?|mp4|mov|webm|m4v|mkv|mp3|wav|m4a|aac|flac|ogg|opus)$/i;
            const suffix=(source.searchParams.get('filename') || source.pathname).match(ext)?.[0] || title.match(ext)?.[0] || '';
            const name=title.replace(ext,'').replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_')+suffix;
            a.href=url.startsWith('/static/')?url:'/api/download-output?'+new URLSearchParams({url,name});
            a.download=name;
        }else{
            a.href=URL.createObjectURL(new Blob([[n.prompt,...(n.shots || [])].filter(Boolean).join('\n')],{type:'text/plain;charset=utf-8'}));
            a.download=(n.title || '文本')+'.txt';
        }
        a.click();if(!url)setTimeout(()=>URL.revokeObjectURL(a.href),1000);
    }
    function autoplay(player){
        player.play().catch(error=>{
            if(error.name==='NotAllowedError' && player.isConnected){player.muted=true;player.play().catch(()=>{});}
        });
    }
    function expandVideo(player,title){
        const dialog=element('dialog','storyboard-fullscreen'),large=element('video'),head=element('header');
        let lastTime=player.currentTime;
        player.pause();large.src=player.currentSrc || player.src;large.controls=true;large.playsInline=true;
        large.muted=player.muted;large.volume=player.volume;large.playbackRate=player.playbackRate;
        large.onloadedmetadata=()=>{large.currentTime=lastTime;autoplay(large);};
        dialog.setAttribute('aria-label',title);head.append(element('strong','',title),tool('关闭',()=>dialog.close(),'x'));
        dialog.append(head,large);view.append(dialog);fullscreen=dialog;
        dialog.onclose=()=>{
            if(large.readyState && large.currentTime>0)lastTime=large.currentTime;
            large.pause();if(player.isConnected && player.readyState)player.currentTime=lastTime;
            dialog.remove();if(fullscreen===dialog)fullscreen=null;
        };
        dialog.showModal();icons();
    }
    function updatePreview(n,urls){
        outputIndex=Math.min(outputIndex,Math.max(0,urls.length-1));
        const url=urls[outputIndex],text=['text','script'].includes(n.type)?[n.prompt,...(n.shots || [])].filter(Boolean).join('\n'):'';
        const key=JSON.stringify([n.id,n.type,url,text]);
        if(previewKey!==key){
            fullscreen?.close();previewKey=key;controlsKey='';
            const item=media(n,false,url);
            preview.replaceChildren(item);
            if(item.tagName==='VIDEO'){
                const expand=tool('全屏展开',()=>expandVideo(item,current()?.title || '视频'),'maximize');
                expand.className='storyboard-expand';preview.append(expand);
                item.addEventListener('loadedmetadata',()=>{if(item.isConnected)autoplay(item);},{once:true});
            }
        }
        const controls=JSON.stringify([urls,outputIndex]);
        if(controlsKey===controls)return;
        controlsKey=controls;
        for(const control of preview.querySelectorAll('.storyboard-output-control'))control.remove();
        if(urls.length>1){
            const step=delta=>{outputIndex=(outputIndex+delta+urls.length)%urls.length;updatePreview(n,urls);icons();};
            const prev=tool('上一个',()=>step(-1),'chevron-left'),next=tool('下一个',()=>step(1),'chevron-right');
            prev.className='storyboard-output-control prev';next.className='storyboard-output-control next';
            preview.append(prev,next,element('span','storyboard-output-control count',(outputIndex+1)+' / '+urls.length));
        }
    }
    function renderLibrary() {
        const filter=search.value.trim().toLowerCase(),all=nodes();
        const key=JSON.stringify([filter,Boolean(current()),[...collapsed],all.map(n=>[n.id,n.type,n.title,n.url,
            ...(['text','script'].includes(n.type)?[n.prompt,n.shots]:[]),n.sliceGroup])]);
        if(libraryKey===key){syncBatch();return;}
        const offsets=new Map([...library.querySelectorAll(scrollableLists)].map(list=>[list.className,list.scrollTop]));
        libraryKey=key;library.replaceChildren();
        const shotGroups=new Map(),sections=new Map();
        for(const n of all)if(n.sliceGroup?.kind==='storyboard'){
            if(!shotGroups.has(n.sliceGroup.id))shotGroups.set(n.sliceGroup.id,{name:n.sliceGroup.name,key:n.sliceGroup.id,members:[]});
            shotGroups.get(n.sliceGroup.id).members.push(n);
        }
        for(const group of [...shotGroups.values(),...groups]){
            const members=group.members?.sort((a,b)=>a.sliceGroup.order-b.sliceGroup.order) || all.filter(n=>group.types.includes(n.type) && n.sliceGroup?.kind!=='storyboard');
            if(!members.length)continue;
            const matching=members.filter(n=>(n.title || group.name).toLowerCase().includes(filter));
            const key=group.key || group.name,isCollapsed=collapsed.has(key);
            const section=element('section','storyboard-section');
            if(isCollapsed)section.dataset.collapsed='true';
            if(group.types)sections.set(group.types[0],section);else library.append(section);
            const heading=element('header','storyboard-group-heading'),title=element('h3','',group.name);
            title.append(element('span','storyboard-group-total',members.length));
            const toggle=()=>{
                if(isCollapsed)collapsed.delete(key);else collapsed.add(key);
                if(group.types){
                    const setting=collapseKey+group.types[0];
                    if(isCollapsed)localStorage.removeItem(setting);else localStorage.setItem(setting,'1');
                }
                renderLibrary();icons();
                library.querySelector(`.storyboard-group-toggle[data-group="${CSS.escape(key)}"]`)?.focus({preventScroll:true});
            };
            const fold=tool((isCollapsed?'展开':'收起')+group.name,toggle,isCollapsed?'chevron-right':'chevron-down');
            fold.className='storyboard-group-toggle';fold.dataset.group=key;
            fold.setAttribute('aria-expanded',String(!isCollapsed));
            heading.ondblclick=e=>{if(e.target===heading)toggle();};
            heading.append(title);
            if(filter)heading.append(element('span','storyboard-match',matching.length?'匹配 '+matching.length:'无匹配'));
            heading.append(fold);section.append(heading);
            if(isCollapsed)continue;
            if(!matching.length){
                section.append(element('p','storyboard-no-match','未匹配到'+group.name));continue;
            }
            const textList=group.types?.includes('text');
            const audioList=group.types?.includes('audio');
            const items=element('div',textList?'storyboard-text-list':audioList?'storyboard-audio-list':'storyboard-cards');
            if(group.types?.includes('image')){
                const scroller=element('div','storyboard-image-list');scroller.append(items);section.append(scroller);
            }else section.append(items);
            for(const n of matching){
                const wrap=element('div','storyboard-card-wrap');
                const b=button('',()=>{
                    if(selecting){if(!submitting){if(!selectedIds.delete(n.id))selectedIds.add(n.id);syncBatch();}return;}
                    stopPlayback();choose(n.id);
                },null,'storyboard-card');
                if(textList || audioList)b.append(icon(audioList?'music-2':n.type==='script'?'align-left':'file-text'));
                else{const thumb=element('span','storyboard-thumb');thumb.append(media(n,true));b.append(thumb);}
                b.append(element('span','',n.title || group.name));b.setAttribute('aria-label','查看素材 · '+(n.title || group.name));
                b.dataset.nodeId=n.id;wrap.append(b);
                const quick=button('对话',()=>addToChat([n],quick),'message-square','storyboard-chat-shortcut');
                quick.title='添加到对话';wrap.append(quick);
                items.append(wrap);
            }
        }
        mountSections(library,sections,Boolean(current()));
        dock.sync(library.querySelectorAll('.storyboard-section-column').length,Boolean(current()),sections.size>0 || Boolean(current()));
        for(const list of library.querySelectorAll(scrollableLists))list.scrollTop=offsets.get(list.className) || 0;
        syncBatch();
    }
    search.oninput=()=>{showSearch(true);renderLibrary();icons();};
    function refresh() {
        if(view.hidden)return;
        const n=current(),changedCard=detailId!==(n?.id || ''),scroll=changedCard?0:inspector.scrollTop;
        if(n && selecting)setSelecting(false);
        for(let i=history.length-1;i>=0;i--)if(history[i] && !nodes().some(v=>v.id===history[i])){
            history.splice(i,1);if(i<=cursor)cursor--;
        }
        back.disabled=cursor<=0;forward.disabled=cursor>=history.length-1;
        renderLibrary();
        if(view.classList.contains('inspecting')!==Boolean(n)){
            view.classList.toggle('inspecting',Boolean(n));
            for(const list of library.querySelectorAll(scrollableLists))list.scrollTop=0;
        }
        if(changedCard){closeAudioEdit?.();fullscreen?.close();detailId=n?.id || '';previewKey='';outputIndex=0;inspector.replaceChildren();}
        if(!n){preview.replaceChildren();return;}
        const urls=['image','video'].includes(n.type) && n.outputs?.includes(n.url)
            ?[...new Set([n.url,...n.outputs].filter(url=>typeof url==='string' && url))]:(n.url?[n.url]:[]);
        const main=element('div','storyboard-inspector-head'),actions=element('div','storyboard-inspector-actions');
        const locate=()=>leave(n);
        main.append(element('h3','',n.title || '素材详情'),tool('关闭素材详情',()=>choose(''),'x'));
        if(n.sliceGroup?.kind==='storyboard'){
            const shots=nodes().filter(s=>s.sliceGroup?.id===n.sliceGroup.id).sort((a,b)=>a.sliceGroup.order-b.sliceGroup.order);
            const index=shots.indexOf(n),step=direction=>{stopPlayback();choose(shots[index+direction].id);};
            const prev=button('上一镜',()=>step(-1),'chevron-left'),next=button('下一镜',()=>step(1),'chevron-right');
            prev.disabled=index===0;next.disabled=index===shots.length-1;
            const play=button(playTimer?'暂停':'顺序播放',()=>{
                if(playTimer){stopPlayback();refresh();return;}
                if(index===shots.length-1)choose(shots[0].id);
                playTimer=setInterval(()=>{
                    const at=shots.findIndex(s=>s.id===current()?.id);
                    if(at<0 || at+1>=shots.length){stopPlayback();refresh();return;}
                    choose(shots[at+1].id);
                },1500);refresh();
            },playTimer?'pause':'play');play.disabled=shots.length<2;
            actions.append(prev,element('span','',(index+1)+' / '+shots.length),next,play);
        }
        const addDetail=button('添加到对话',()=>addToChat([n],addDetail),'message-square-plus');
        actions.append(addDetail);
        if(canDownload(n))actions.append(button('下载',()=>download(n,urls[outputIndex]),'download'));
        const more=button('更多',()=>{
            const rect=more.getBoundingClientRect();
            const items=[button('定位到节点画布',locate,'locate')];
            if(n.type==='audio' && n.url){
                for(const [name,glyph] of [['音频截取','scissors'],['节拍切分','music-2'],['变速','gauge'],['人声与伴奏分离','audio-lines']])
                    items.push(button(name,()=>{
                        if(name!=='音频截取' && name!=='变速'){leave(n);return openClip(n,name);}
                        hideMenu();preview.querySelector('audio')?.pause();
                        const url=n.url;
                        closeAudioEdit=editStoryboardAudio(url,name==='音频截取'?'trim':'speed',
                            (blob,duration,suffix,signal)=>saveAudioEdit(n,url,blob,duration,suffix,signal),choose,
                            ()=>{closeAudioEdit=null;inspector.querySelector('.storyboard-inspector-actions button:last-child')?.focus();});
                    },glyph));
            }
            menu(rect.left,rect.bottom,items,more);
        },'ellipsis');actions.append(more);
        if(preview.parentNode!==inspector)inspector.append(main,actions,preview);
        else{inspector.querySelector('.storyboard-inspector-head').replaceWith(main);inspector.querySelector('.storyboard-inspector-actions').replaceWith(actions);}
        updatePreview(n,urls);
        const panel=document.querySelector('#nodes .node.selected .panel');
        if(panel){inspector.querySelector(':scope > .panel')?.remove();inspector.append(panel);}
        inspector.scrollTop=scroll;
    }
    const resize=width=>{
        const clamped=Math.max(0,Math.min(Math.max(400,width),content.clientWidth-232));
        const rounded=Math.round(clamped);view.style.setProperty('--story-detail-preferred',rounded+'px');
        splitter.setAttribute('aria-valuenow',String(rounded));localStorage.setItem(detailWidthKey,String(rounded));
    };
    splitter.onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();splitter.setPointerCapture(e.pointerId);};
    splitter.onpointermove=e=>{if(splitter.hasPointerCapture(e.pointerId))resize(content.getBoundingClientRect().right-e.clientX);};
    splitter.onpointerup=e=>{if(splitter.hasPointerCapture(e.pointerId))splitter.releasePointerCapture(e.pointerId);};
    splitter.ondblclick=()=>{view.style.removeProperty('--story-detail-preferred');localStorage.removeItem(detailWidthKey);splitter.setAttribute('aria-valuenow',String(inspector.clientWidth));};
    splitter.onkeydown=e=>{
        if(['ArrowRight','ArrowLeft'].includes(e.key)){e.preventDefault();resize(inspector.clientWidth+(e.key==='ArrowLeft'?24:-24));}
    };
    return {refresh,leave,open,openGroup(items){open();stopPlayback();choose([...items].sort((a,b)=>a.sliceGroup.order-b.sliceGroup.order)[0].id);}};
}
