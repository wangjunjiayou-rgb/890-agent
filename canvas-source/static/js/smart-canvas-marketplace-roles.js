import {imageRoles,libraryRoles,presetRoles} from './smart-canvas-cast.js';
import {generateRoleImage,openCharacterStudio} from './smart-canvas-character-studio.js';
import {defaultImageModel} from './smart-canvas-model.js';
import {refreshVoices,voiceChoices,voiceSampleUrl} from './smart-canvas-voices.js';
import {drawAudioWaveform} from './smart-canvas-music-style.js';
import {openRoleCreationMenu} from './smart-canvas-role-import.js';
import {marketSearchToolbar} from './smart-canvas-market-toolbar.js';
import {previewImages} from './smart-canvas-image-preview.js';
import {confirmCanvasAction} from './smart-canvas-tabs.js';
import {sidebarDragImage} from './smart-canvas-drawer.js';
import {bindRolePreview} from './smart-canvas-role-grid.js';

const views=[
    ['半身图','3:4','从头部到腰部的单人半身肖像'],
    ['全身图','3:4','从头到脚的完整单人立绘'],
    ['情绪九宫格','1:1','同一人物的九种不同面部表情，均匀排成三行三列'],
    ['角色设定图','16:9','同一人物正面、侧面、背面的全身三视图，在同一张宽幅设定图上并排呈现']
];
const runningParts=new Set(),partChanges=new EventTarget();
function savedPartJob(key){
    const value=sessionStorage.getItem(key);
    if(!value)return {};
    // Older sessions kept just the request ID.
    return value.startsWith('{')?JSON.parse(value):{requestId:value};
}
function installPart(role,part){
    role.parts=[...role.parts.filter(p=>p.name!==part.name),part].sort((a,b)=>imageRoles.indexOf(a.name)-imageRoles.indexOf(b.name));
}

export function marketplaceRoles(ui){
    const {element:E,button:B,icons,json,request}=ui;
    const voicesReady=refreshVoices().catch(()=>{});
    const panel=E('dialog','preset-library preset-gallery market-roles'),heading=E('div','market-role-head'),grid=E('div','market-role-grid');
    const status=E('p','preset-error'),tabs=E('div','market-role-tabs'),categories=E('nav','market-role-categories');
    categories.setAttribute('aria-label','素材广场类型');
    let mine=[],source='mine',loaded=false,view,limit=20,dragged,busy=false,menu,query='',partRevision=0;
    const chosen=new Set(),footer=E('div','market-role-selection'),events=new AbortController();
    const writable=()=>!busy && (!ui.canEdit || ui.canEdit());
    function reset(){chosen.clear();limit=source==='official'?30:20;grid.scrollTop=0;draw();}
    panel.setAttribute('aria-label','素材广场');panel.classList.toggle('expanded',ui.expanded);
    const iconButton=(name,icon,action)=>{const b=B('',action,icon);b.setAttribute('aria-label',name);b.title=name;return b;};
    heading.append(E('strong','','素材广场'),iconButton('关闭素材广场','panel-left-close',()=>panel.close()));
    const expand=B('',()=>expandLibrary(),null,'market-role-expand market-expand');
    const {bar,input:search,cancelPending}=marketSearchToolbar(ui,{tabs,label:'搜索人物',actions:[expand],
        onInput(){chosen.clear();showSelection();},onSearch(value){query=value.toLowerCase();reset();}});
    bar.classList.add('market-role-bar');
    for(const [id,title] of [['mine','我的'],['official','官方角色']]){
        const tab=B(title,()=>{if(source!==id){source=id;reset();}});tab.dataset.source=id;tabs.append(tab);
    }
    const scroller=()=>categories.querySelector('[role=tablist]');
    const scroll=(name,icon,dir)=>iconButton(name,icon,()=>scroller().scrollBy({left:dir*150,behavior:'smooth'}));
    const previous=scroll('向左滚动素材广场分类','chevron-left',-1),next=scroll('向右滚动素材广场分类','chevron-right',1);
    categories.append(previous,E('strong','','素材广场'),next);
    function arrows(){const list=scroller();if(list){previous.hidden=list.scrollLeft<1;next.hidden=list.scrollLeft+list.clientWidth>=list.scrollWidth-1;}}
    categories.addEventListener('scroll',arrows,true);
    const resize=new ResizeObserver(arrows);resize.observe(categories);
    panel.append(heading,categories,bar,status,grid,footer);
    function expandLibrary(fromShelfEditor=false){
        if(panel.querySelector('.role-studio'))return;
        panel.classList.add('expanded');draw();
        openCharacterStudio(ui,null,{container:panel,categories,source,detail,fromShelfEditor,onReturn:(key,destination)=>{
            if(!panel.open)return;
            if(destination==='dismiss'){panel.close();ui.dropTarget.focus({preventScroll:true});return;}
            source=key;heading.after(categories);panel.classList.remove('expanded');reset();loadShelf();
            if(destination==='collapse')expand.focus({preventScroll:true});
        }});
    }
    function createMenu(trigger){
        openRoleCreationMenu(ui,trigger,()=>edit(null),async id=>{
            view?.close();source='mine';search.value=query='';await load();detail(mine.find(r=>r.id===id));
        });
    }
    async function load(){
        const revision=partRevision,{library}=await json('/api/asset-library');
        if(revision!==partRevision)return load();
        mine=libraryRoles(library);loaded=true;draw();
    }
    partChanges.addEventListener('change',({detail:change})=>{
        const {id,part}=change;
        if(part){
            partRevision++;
            const current=mine.find(r=>r.id===id);
            if(current){
                installPart(current,part);
                draw();
            }
        }
        view?.partChanged?.(change);
    },{signal:events.signal});
    async function loadShelf(){
        status.replaceChildren();
        try{await load();}
        catch(error){status.append(document.createTextNode(error.message+' '),B('重试',loadShelf));}
    }
    function edit(role,section,fromDetail=false){
        const officialPencil=Boolean(role && !role.libraryId && !section && !fromDetail);
        return openCharacterStudio(ui,{role,section,officialPencil,onRenamed:loadShelf,onBack:fromDetail?()=>{
            view?.close();source=role && !role.libraryId?'official':'mine';chosen.clear();expandLibrary();
        }:null,onDismissCreate:fromDetail?()=>view?.close():null,onSaved:async(saved,added,message)=>{
            view?.close();
            if(added){panel.close();return;}
            source='mine';search.value=query='';await load();
            if(officialPencil && !message){expandLibrary(true);return;}
            detail(saved,message);
        }});
    }
    function rows(){return (source==='mine'?mine:presetRoles).filter(r=>[r.name,r.look,r.state,r.description].join(' ').toLowerCase().includes(query));}
    function selection(){return rows().slice(0,limit).filter(r=>chosen.has(r.id));}
    async function addRoles(roles){
        if(!roles.length || !panel.open || !writable())return;
        busy=true;panel.setAttribute('aria-busy','true');status.replaceChildren();
        const progress=E('p','market-role-adding','正在添加角色到画布…');progress.setAttribute('role','status');
        status.before(progress);
        showSelection();
        try{
            const added=[];let failed=0;
            for(const role of roles){
                try{added.push(...await ui.add([role],null,true));}
                catch{failed++;}
                if(!panel.open || (ui.canEdit && !ui.canEdit()))return;
            }
            chosen.clear();if(added.length){panel.close();ui.focusRoles(added);}
            if(failed)ui.notify(failed===roles.length?'添加角色到画布失败':failed+' 个角色添加失败');
        }
        catch(error){status.textContent=error.message;}finally{busy=false;progress.remove();panel.removeAttribute('aria-busy');if(panel.open)showSelection();}
    }
    function removeRoles(roles,trigger){
        if(!writable() || !roles.length || roles.some(role=>!role.libraryId))return;
        const message=roles.length===1?'确定删除「'+roles[0].name+'」吗？':'确定删除已选的 '+roles.length+' 个角色吗？';
        return confirmCanvasAction('role','删除角色',message,trigger,'删除',async()=>{
            busy=true;let failed=0;
            try{
                for(const role of roles){
                    try{await json('/api/asset-library/categories/'+encodeURIComponent(role.id)+'?library_id='+encodeURIComponent(role.libraryId),request('DELETE'));}
                    catch{failed++;}
                }
            }finally{
                chosen.clear();busy=false;await loadShelf();
                if(failed)status.prepend(failed+' 个角色删除失败，请重试');
            }
        });
    }
    function moreActions(role,anchor){
        if(menu?.matches(':popover-open') && anchor.popoverTargetElement===menu){
            anchor.popoverTargetAction='hide';menu.hidePopover();anchor.focus({preventScroll:true});return;
        }
        menu?.hidePopover();menu=E('div','market-role-menu market-role-actions');menu.popover='auto';menu.setAttribute('role','menu');menu.tabIndex=-1;
        const pop=menu;
        for(const [label,action,disabled] of [['添加到画布',()=>addRoles([role]),!writable()],['编辑角色',()=>edit(role),!writable()],['查看角色资产',()=>detail(role,'',anchor)],...(role.libraryId?[['删除',()=>removeRoles([role],anchor),!writable()]]:[])]){
            const item=B(label,()=>{pop.hidePopover();action();});item.disabled=!!disabled;item.setAttribute('role','menuitem');item.tabIndex=-1;
            if(label==='删除'){pop.append(E('hr'));item.classList.add('danger');}pop.append(item);
        }
        pop.onkeydown=e=>{
            if(e.key==='Escape'){e.preventDefault();e.stopPropagation();pop.hidePopover();anchor.focus({preventScroll:true});return;}
            if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;
            e.preventDefault();e.stopPropagation();const items=[...pop.querySelectorAll('button:enabled')],at=items.indexOf(document.activeElement);
            const next=e.key==='Home'?0:e.key==='End'?items.length-1:e.key==='ArrowDown'?(at+1)%items.length:at<=0?items.length-1:at-1;
            items[next]?.focus();
        };
        panel.append(pop);anchor.popoverTargetElement=pop;anchor.popoverTargetAction='show';anchor.setAttribute('aria-expanded','true');pop.showPopover();const at=anchor.getBoundingClientRect();
        pop.style.left=Math.max(4,at.right-pop.offsetWidth)+'px';pop.style.top=(at.bottom+pop.offsetHeight+4<innerHeight?at.bottom+4:at.top-pop.offsetHeight-4)+'px';
        pop.ontoggle=()=>{if(!pop.matches(':popover-open')){
            if(anchor.popoverTargetElement===pop){anchor.popoverTargetElement=null;anchor.setAttribute('aria-expanded','false');}
            pop.remove();if(menu===pop)menu=null;
        }};pop.focus({preventScroll:true});
    }
    function showSelection(){
        const visible=rows().slice(0,limit),picked=selection();
        footer.replaceChildren();footer.hidden=!picked.length;
        for(const card of grid.querySelectorAll('[data-role-id]')){
            const selected=chosen.has(card.dataset.roleId);card.querySelector('.market-role-cover').setAttribute('aria-pressed',String(selected));card.querySelector('input').checked=selected;
        }
        if(!picked.length)return;
        const all=visible.length===picked.length,select=E('input'),label=E('label');
        select.type='checkbox';select.checked=all;select.indeterminate=!all;select.disabled=busy;
        select.onchange=()=>{if(all)chosen.clear();else visible.forEach(r=>chosen.add(r.id));showSelection();footer.querySelector('input')?.focus({preventScroll:true});};
        label.append(select,E('span','','已选 '+picked.length+' 项'));
        const cancel=iconButton('清除选择','x',()=>{chosen.clear();showSelection();});cancel.disabled=busy;
        footer.append(cancel,label);
        if(source==='mine'){const del=iconButton('删除已选角色','trash-2',()=>removeRoles(picked,del));del.disabled=!writable();footer.append(del);}
        const add=B(panel.getAttribute('aria-busy')==='true'?'添加中…':'添加到画布',()=>addRoles(picked),'square-plus');add.disabled=!writable();footer.append(add);icons();
    }
    function roleCard(role){
        const card=E('article','market-role-card'),tile=E('div','market-role-tile'),img=E('img'),line=E('div','market-role-caption');
        const toggle=()=>{if(chosen.has(role.id))chosen.delete(role.id);else chosen.add(role.id);showSelection();};
        const cover=B('',toggle,null,'market-role-cover'),check=E('input'),modify=iconButton('编辑角色'+role.name,'pencil',()=>edit(role));
        const inspect=B('查看角色资产',()=>detail(role),null,'market-role-inspect'),more=iconButton(role.name+'更多操作','ellipsis',()=>moreActions(role,more));
        card.dataset.roleId=role.id;card.draggable=writable();cover.setAttribute('aria-label','选择'+role.name);
        check.type='checkbox';check.setAttribute('aria-label','选择'+role.name);check.onchange=toggle;
        modify.className='market-role-modify';modify.hidden=!writable();inspect.setAttribute('aria-label','查看'+role.name+'的角色资产');more.setAttribute('aria-haspopup','menu');more.setAttribute('aria-expanded','false');
        const hint=E('span','community-card-hint','编辑角色');hint.id='role-edit-'+crypto.randomUUID();hint.popover='manual';hint.setAttribute('role','tooltip');
        modify.removeAttribute('title');modify.append(hint);
        modify.onpointerenter=e=>{if(e.pointerType!=='touch'){modify.setAttribute('aria-describedby',hint.id);hint.showPopover({source:modify});}};
        modify.onpointerleave=modify.onpointerdown=()=>{modify.removeAttribute('aria-describedby');hint.hidePopover();};
        img.alt='';img.loading='lazy';img.draggable=false;
        cover.append(img);tile.append(cover,check,modify,inspect);
        bindRolePreview(ui,role,tile,img,(arrow,delta)=>{
            arrow.className=delta<0?'market-role-prev':'market-role-next';tile.append(arrow);
        });
        line.append(E('span','',role.name),more);card.append(tile,line);
        card.ondragstart=e=>{
            if(!writable() || e.target.closest('input,.market-role-modify,.market-role-inspect,.market-role-prev,.market-role-next,.market-role-caption button')){e.preventDefault();return;}
            e.stopPropagation();dragged=chosen.has(role.id)?selection():[role];e.dataTransfer.setData('application/x-smart-canvas-roles',role.id);e.dataTransfer.effectAllowed='copyMove';panel.dataset.dragging='true';
            sidebarDragImage(e,img);
        };
        card.ondragend=endDrag;return card;
    }
    function endDrag(){dragged=null;delete panel.dataset.dragging;}
    ui.dropTarget?.addEventListener('dragover',e=>{if(dragged){e.preventDefault();e.dataTransfer.dropEffect='copy';}},{signal:events.signal});
    ui.dropTarget?.addEventListener('drop',e=>{
        if(!dragged || !e.dataTransfer.getData('application/x-smart-canvas-roles'))return;
        e.preventDefault();const roles=dragged;endDrag();
        if(writable())ui.add(roles,{x:e.clientX,y:e.clientY}).catch(error=>{if(panel.open)status.textContent=error.message;});
    },{signal:events.signal});
    function nextPage(){
        const roles=rows();if(limit>=roles.length)return;
        const start=limit;limit+=source==='official'?30:20;
        const loadMore=grid.querySelector('.market-role-load');
        for(const role of roles.slice(start,limit))grid.insertBefore(roleCard(role),loadMore);
        if(limit>=roles.length)loadMore?.remove();
        showSelection();icons();
    }
    grid.onscroll=()=>{if(grid.scrollTop>0 && grid.scrollTop+grid.clientHeight>=grid.scrollHeight-160)nextPage();};
    function draw(){
        grid.replaceChildren();for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.dataset.source===source));
        const full=panel.classList.contains('expanded');
        expand.replaceChildren(E('i'),document.createTextNode(full?'收起':'展开'));expand.firstChild.dataset.lucide=full?'minimize-2':'maximize-2';expand.setAttribute('aria-pressed',String(full));
        if(source==='mine' && loaded && !query){
            const card=E('article'),create=B('',()=>createMenu(create),'plus','market-role-cover market-role-create');
            const label=B('创建角色',()=>createMenu(create),null,'market-role-create-label');label.setAttribute('aria-haspopup','menu');
            create.setAttribute('aria-label','添加角色');create.setAttribute('aria-haspopup','menu');
            card.append(create,label);grid.append(card);
        }
        const roles=rows();for(const role of roles.slice(0,limit))grid.append(roleCard(role));
        if(roles.length>limit)grid.append(B('加载更多',nextPage,null,'market-role-load'));
        if(!grid.children.length)grid.append(E('p','preset-empty',loaded?'没有匹配的角色':'正在读取角色库…'));
        showSelection();icons();
    }
    function detail(initial,notice='',returnTo=document.activeElement){
        let role=initial,busy=false;
        const d=E('dialog','market-role-detail'),stage=E('div','market-role-stage'),content=E('div','market-role-detail-content'),row=E('div','market-role-views'),voiceBar=E('div','market-role-voice');
        const title=E('strong','market-role-name',role.name),foot=E('footer'),message=E('div','market-role-message');
        const addNotice=E('p','market-role-add-notice');addNotice.hidden=true;
        view=d;d.setAttribute('aria-label',role.name+' · 角色详情');message.setAttribute('role','status');
        message.textContent=notice;
        const library=panel.querySelector('.role-studio[open]');
        const gallery=library?.querySelector('.studio-gallery'),galleryScroll=gallery?.scrollTop;
        const dismiss=()=>{if(!busy)d.close('dismiss');};
        const close=iconButton(library?'关闭角色资产':'关闭角色详情','x',()=>{
            if(library)returnTo=library.querySelector('.studio-library-controls [aria-label="关闭素材广场"]');
            dismiss();
        });close.classList.add('market-role-close');
        const create=B('创建新角色',()=>edit(null,undefined,true),'user-round-plus','market-role-new');
        const add=B('添加到画布',addToCanvas,'square-plus','market-role-add');
        const editRole=B('编辑角色',()=>edit(role,undefined,true),'scan-face','market-role-primary');
        if(library){
            const collapse=iconButton('收起素材广场','minimize-2',()=>{
                if(!busy){library.prepend(categories);d.close();library.close('collapse');}
            });
            collapse.classList.add('market-role-close','market-role-collapse');
            d.classList.add('in-library');d.append(categories,collapse);
        }else foot.append(create);
        foot.append(add,editRole);content.append(row,voiceBar);stage.append(content,title);d.append(close,stage,message,addNotice,foot);
        stage.onclick=e=>{if(e.target===stage)dismiss();};
        async function addToCanvas(){
            if(busy || !writable())return;busy=true;message.textContent='';content.inert=foot.inert=close.disabled=true;
            addNotice.setAttribute('role','status');addNotice.textContent='加载中...';addNotice.hidden=false;
            if(library)categories.inert=true;
            try{await ui.add([role]);d.close();panel.close();}
            catch{addNotice.setAttribute('role','alert');addNotice.textContent='加载失败，请重试';}
            finally{busy=false;content.inert=foot.inert=close.disabled=false;if(library)categories.inert=false;}
        }
        const referenceImage=()=>role.parts.find(p=>p.name===imageRoles[1]) || role.parts[0];
        function jobKey(index,previousUrl){
            const prefix='smart-canvas.role-part.'+role.id+'.'+index;
            const key=prefix+':'+(previousUrl || '');
            if(!sessionStorage.getItem(key)){
                // Earlier versions included the reference URL. A second part can finish and change the preferred reference.
                for(const reference of role.parts){
                    const oldKey=prefix+'.'+reference.url+(previousUrl?'.'+previousUrl:'');
                    const old=savedPartJob(oldKey);
                    if(!old.requestId)continue;
                    sessionStorage.setItem(key,JSON.stringify({...old,reference}));
                    sessionStorage.removeItem(oldKey);
                    break;
                }
            }
            return key;
        }
        async function generate(index,previousUrl=''){
            const key=jobKey(index,previousUrl);
            if(!writable() || !role.libraryId || runningParts.has(key))return;
            const [,ratio,instruction]=views[index],{id,libraryId}=role;
            const change={id,libraryId,index},publish=()=>partChanges.dispatchEvent(new CustomEvent('change',{detail:change}));
            const saved=savedPartJob(key);
            const reference=saved.reference || referenceImage();
            const job={requestId:saved.requestId || crypto.randomUUID(),taskId:saved.taskId,reference};
            job.onSubmitted=()=>sessionStorage.setItem(key,JSON.stringify(job));
            job.onSubmitted();runningParts.add(key);publish();
            const prompt='以参考图中的角色为唯一原型，绘制'+instruction+'。保持角色身份、五官、服装、发型和颜色一致，背景干净，画面无文字。';
            try{
                const url=await generateRoleImage(ui,[reference],prompt,job,ratio,defaultImageModel);
                const result=await json('/api/asset-library/roles/'+encodeURIComponent(id)+'/parts',request('PUT',{
                    library_id:libraryId,name:imageRoles[index],url,reference_url:reference.url,previous_url:previousUrl,request_id:job.requestId
                }));
                const part=result.category.items.find(p=>p.name===imageRoles[index]);
                change.part={name:part.name,url:part.url};sessionStorage.removeItem(key);
            }catch(error){
                change.error=error.message;
                if(error.status===409){sessionStorage.removeItem(key);change.conflict=true;}
                else sessionStorage.setItem(key,JSON.stringify({...job,error:error.message,failedTaskId:error.taskId || job.taskId}));
            }finally{runningParts.delete(key);publish();}
        }
        async function previewPart(part,label,thumbnail){
            const viewer=previewImages({urls:[thumbnail],title:label},ui);
            viewer.classList.add('market-role-image-preview');
            try{
                const original=new Image();original.src=await ui.localAsset(part);await original.decode();
                if(viewer.open)viewer.querySelector('img').src=original.src;
            }catch{ /* The installed preview stays available if its original cannot be loaded. */ }
        }
        function selectVoice(){
            d.close();edit(role,'voice');
        }
        function showVoice(){
            voiceBar.querySelector('audio')?.pause();voiceBar.replaceChildren();
            const pick=B('选择角色音色',selectVoice);
            const arrow=E('i');arrow.dataset.lucide='chevron-right';pick.append(arrow);
            if(!role.voice){voiceBar.append(pick);icons();return;}
            const retry=()=>{
                audio.pause();
                voiceBar.replaceChildren(E('span','','加载失败，请重试'),B('重试',async()=>{
                    try{await refreshVoices();}catch{return;}if(d.open)showVoice();
                }),pick);icons();
            };
            const url=voiceSampleUrl(role.voice);
            const audio=E('audio');
            if(!url){
                retry();voicesReady.then(()=>{if(d.open && voiceSampleUrl(role.voice))showVoice();});return;
            }
            audio.src=url;audio.preload='metadata';
            const play=iconButton('播放角色音色','play',()=>{if(audio.paused)audio.play().catch(retry);else audio.pause();});
            const wave=E('div','music-style-wave'),bars=E('div','music-style-bars'),seek=E('input'),time=E('span','market-role-voice-time');
            seek.type='range';seek.min=0;seek.max=1;seek.step=.001;seek.value=0;seek.setAttribute('aria-label','角色音色试听进度');
            seek.oninput=()=>{if(Number.isFinite(audio.duration))audio.currentTime=Number(seek.value)*audio.duration;};
            const update=()=>{
                const progress=audio.currentTime/(audio.duration || 1);seek.value=progress;
                [...bars.children].forEach((bar,index)=>bar.classList.toggle('played',index<progress*bars.childElementCount));
                const seconds=Math.floor((audio.paused && !audio.currentTime?audio.duration:audio.currentTime) || 0);
                time.textContent=Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
            };
            audio.onplay=audio.onpause=()=>{
                const label=audio.paused?'播放角色音色':'暂停角色音色',glyph=E('i');
                glyph.dataset.lucide=audio.paused?'play':'pause';play.replaceChildren(glyph);play.setAttribute('aria-label',label);play.title=label;icons();update();
            };
            audio.onloadedmetadata=audio.ontimeupdate=update;
            audio.onerror=retry;wave.append(bars,seek);voiceBar.append(audio,play,wave,time);voiceBar.setAttribute('aria-label',voiceChoices()[role.voice] || '角色音色');
            drawAudioWaveform(wave,bars,url,E);update();icons();
        }
        function paintPart(i){
            const [label]=views[i],part=role.parts.find(p=>p.name===imageRoles[i]),cell=E('div','market-role-view');
            const key=jobKey(i,part?.url),pending=runningParts.has(key),saved=savedPartJob(key);
            cell.setAttribute('aria-label',label);
            if(part && !pending){
                const img=E('img'),thumbnail=i===1 && role.cover?role.cover:part.url;
                img.src=thumbnail;img.alt=label;img.draggable=false;
                if(!role.libraryId){
                    const zoom=B('',()=>previewPart(part,label,thumbnail),null,'market-role-zoom');
                    zoom.setAttribute('aria-label','查看'+label);zoom.append(img);cell.append(zoom);
                }else{
                    cell.append(img);
                    if(i>=2 && writable()){
                        const overlay=E('div','market-role-regenerate');
                        const regenerate=B('重新生成',()=>generate(i,part.url));
                        regenerate.setAttribute('aria-label','重新生成'+label);overlay.append(regenerate);cell.append(overlay);
                    }
                }
            }
            else{
                cell.classList.add('missing');
                if(i!==1 && role.libraryId && (writable() || pending)){
                    cell.append(E('strong','',label));
                    if(saved.error && !pending){
                        const alert=E('span','market-role-failure','生成失败');alert.title=saved.error;alert.setAttribute('role','alert');cell.append(alert);
                        if(saved.failedTaskId){
                            const task=E('small','market-role-task'),id=E('span','','TaskID: '+saved.failedTaskId);id.title=saved.failedTaskId;
                            const copy=iconButton('复制任务编号','copy',async()=>{
                                try{await navigator.clipboard.writeText(saved.failedTaskId);message.textContent='已复制任务编号';}
                                catch{message.textContent='复制失败';}
                            });
                            task.append(id,copy);cell.append(task);
                        }
                    }
                    const action=B(pending?'生成中':'生成',()=>generate(i,part?.url),pending?'loader-circle':'zap');
                    action.disabled=pending;action.setAttribute('aria-label',pending?'生成中':'生成'+label);cell.append(action);
                }
            }
            if(row.children[i])row.children[i].replaceWith(cell);else row.append(cell);
        }
        d.partChanged=async change=>{
            if(!d.open || change.id!==role.id)return;
            if(change.conflict){
                try{await load();}catch(error){message.textContent=error.message;return;}
                if(!d.open)return;
                const current=mine.find(r=>r.id===change.id);
                if(!current){d.close();return;}
                role=current;views.forEach((_,i)=>paintPart(i));
            }else{
                if(change.part && role!==mine.find(r=>r.id===change.id))installPart(role,change.part);
                paintPart(change.index);
            }
            message.textContent=change.error || '';icons();
        }
        d.oncancel=e=>{if(e.target===d){e.preventDefault();dismiss();}};
        d.onclose=()=>{
            voiceBar.querySelector('audio')?.pause();if(view===d)view=null;
            if(library?.open && categories.parentNode===d)library.prepend(categories);
            d.remove();
            if(d.returnValue==='dismiss' && returnTo?.isConnected)returnTo.focus({preventScroll:true});
            if(d.returnValue==='dismiss' && gallery?.isConnected)gallery.scrollTop=galleryScroll;
        };
        document.body.append(d);views.forEach((_,i)=>paintPart(i));showVoice();d.showModal();icons();
        // A confirmed ID can be polled after a reload without submitting another image.
        views.forEach((_,i)=>{
            const url=role.parts.find(p=>p.name===imageRoles[i])?.url,saved=savedPartJob(jobKey(i,url));
            if(i!==1 && saved.taskId && !saved.error)generate(i,url);
        });
    }
    panel.onclose=()=>{cancelPending();events.abort();resize.disconnect();view?.close();panel.querySelector('.role-studio[open]')?.close();panel.remove();};document.body.append(panel);panel.show();draw();
    if(ui.expanded)expandLibrary();
    loadShelf();
    return panel;
}
