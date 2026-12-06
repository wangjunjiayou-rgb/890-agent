import {kinds} from './smart-canvas-model.js';
import {drawerPinButton,resizeHandle} from './smart-canvas-drawer.js';
import {authoringPresets} from './smart-canvas-authoring-presets.js';
import {nodeListPreview} from './smart-canvas-node-preview.js';
import {isFailedReceipt} from './smart-canvas-image-history.js';

const fileTypes={text:kinds.text,image:kinds.image,video:kinds.video,edit:kinds.edit,director:kinds.director,
    breakdown:['逐帧拉片','film'],replace:['元素替换','replace'],audio:kinds.audio,script:kinds.script,
    screenplay:['剧本','book-open']};
const selectedRatings=new Set(),foldedGroups=new Set(),groupViews=new Map();
export function expandNodeLayers(nodeId){foldedGroups.delete(nodeId);}
const viewKey='smart-canvas:node-list:view';
let selectedType='',grid=false;
try{grid=localStorage.getItem(viewKey)==='grid';}catch{}

function coverRating(n){
    return n.outputRatings?.[n.url] || 0;
}

function mediaStatus(n){
    if(n.type!=='image' && n.type!=='video')return '';
    if(n.job)return '生成中';
    return isFailedReceipt(n)?'生成失败':'';
}

function mediaUrl(value){
    const url=typeof value==='string'?value.trim():'';
    return /^(?:https?:\/\/|blob:|data:image\/|\/)/i.test(url)?url:'';
}

function fileType(n,connections){
    if(n.resourceType==='video-switch')return 'replace';
    if(Object.hasOwn(fileTypes,n.resourceType))return n.resourceType;
    if(n.type==='video' && n.title==='元素替换' && n.videoOperation?.type==='edit')return 'replace';
    if(n.type==='text' && n.prompt===authoringPresets.script)return 'screenplay';
    if(n.type==='text' && n.title?.startsWith('逐帧拉片 · ') && connections().some(e=>e.to===n.id && e.role==='video'))return 'breakdown';
    return n.type;
}

function createdAt(item){
    const stamp=item.createdAtMs ?? item.createdAt ?? item.created_at;
    return Number.isFinite(stamp) && stamp>0?stamp:0;
}
function searchMatches(terms,fields){
    return terms.every(term=>fields.some(field=>{
        const text=(field || '').toLowerCase();
        let matched=0;
        for(let i=0;i<text.length && matched<term.length;i++)if(text[i]===term[matched])matched++;
        return matched===term.length;
    }));
}
function imageLayers(node){
    const doc=node.layerDocument;
    return node.type==='image' && node.url && doc?.compositeUrl===node.url && Array.isArray(doc.layers)?doc.layers:[];
}
function orderedRows(nodes,emptyGroups,connections,query){
    const roots=[],groups=new Map(),visible=new Set(),layerParents=[],terms=query?query.split(/\s+/u):[];
    const compare=(a,b)=>b.time-a.time || a.title.localeCompare(b.title);
    function collectGroup(group){
        let row=groups.get(group.id);
        if(!row){
            row={group,title:group.name || '分组',time:createdAt(group),children:[]};
            groups.set(group.id,row);
        }
        return row;
    }
    const groupMatches=group=>!selectedType && !selectedRatings.size && searchMatches(terms,[group.name,'group','分组']);
    for(const g of emptyGroups)collectGroup(g);
    for(const node of nodes){
        const group=node.sliceGroup,type=fileType(node,connections),title=node.title || kinds[node.type][0];
        if(group)collectGroup(group);
        if((selectedType && type!==selectedType) || (selectedRatings.size && !selectedRatings.has(coverRating(node))))continue;
        const matches=searchMatches(terms,[title,type,fileTypes[type]?.[0]]);
        const layers=imageLayers(node).filter(l=>matches || [l.name,l.description,l.id,'#'+(l.zIndex+1)].filter(Boolean).join(' ').toLowerCase().includes(query))
            .sort((a,b)=>b.zIndex-a.zIndex || a.id.localeCompare(b.id));
        if(!matches && !layers.length)continue;
        if(layers.length)layerParents.push(node.id);
        const row={node,title,layers,time:createdAt(node)};
        if(!group){roots.push(row);continue;}
        const parent=groups.get(group.id);visible.add(parent);parent.children.push(row);parent.time=Math.max(parent.time,row.time);
    }
    for(const row of visible){
        const parent=groups.get(row.group.parentId);
        if(parent)visible.add(parent);
    }
    for(const row of groups.values())if(groupMatches(row.group))visible.add(row);
    for(const row of visible){
        const parent=groups.get(row.group.parentId);
        if(parent && parent!==row)parent.children.push(row);
        else roots.push(row);
    }
    const visited=new Set();
    function latest(row){
        if(!row.children || visited.has(row))return row.time;
        visited.add(row);
        for(const child of row.children)row.time=Math.max(row.time,latest(child));
        return row.time;
    }
    roots.forEach(latest);
    function flatten(row){return row.children?[row,...row.children.sort(compare).flatMap(flatten)]:[row];}
    return {rows:roots.sort(compare).flatMap(flatten),groupIds:[...visible].map(row=>row.group.id).concat(layerParents)};
}

export function nodeListPanel({nodes,emptyGroups,connections,selected,selectedLayer,focus,focusGroup,focusLayer,layerDrag,actions,pin,pinned=false,picking,referencePickState,groupReferenceChoices,element,button,icon,icons}){
    const panel=element('section','node-browser'),head=element('div','node-browser-head');
    const previewCard=nodeListPreview(panel,{element,icon,icons,picking});
    panel.setAttribute('aria-label','节点列表');
    const search=element('input'),searchBar=element('div','node-browser-search'),filters=element('div','node-browser-filter'),groups=element('div','node-browser-groups'),list=element('div','node-browser-rows');
    layerDrag?.bindList(list);
    const actionMenu=element('div','node-browser-menu');
    actionMenu.popover='auto';actionMenu.tabIndex=-1;
    actionMenu.setAttribute('role','menu');actionMenu.setAttribute('aria-label','节点操作');actionMenu.hidden=true;
    const ratings=element('div','node-browser-filter node-browser-ratings');
    ratings.setAttribute('role','menu');ratings.setAttribute('aria-label','评级');ratings.hidden=true;
    const header=element('div','node-browser-header');
    let menuOwner,lastState,closeRatingsTimer,visibleGroupIds=[],queryText='',composing=false;
    const listState=()=>JSON.stringify([picking?.()?[selected(),connections()]:null,selectedLayer?.(),nodes().map(n=>[n.id,n.title,n.type,n.resourceType,n.url,n.poster,mediaStatus(n),coverRating(n),createdAt(n),n.sliceGroup?.id,n.sliceGroup?.name,n.sliceGroup?.parentId,n.sliceGroup && createdAt(n.sliceGroup),imageLayers(n).map(l=>[l.id,l.name,l.description,l.url,l.zIndex,l.visible])]),emptyGroups().map(g=>[g.id,g.name,g.parentId,createdAt(g)])]);
    // Remote videos without a poster only need metadata when the thumbnail is actually visible.
    const visibleVideos=new IntersectionObserver(entries=>{
        for(const {target,isIntersecting} of entries)if(isIntersecting && target.isConnected){
            visibleVideos.unobserve(target);target.src=target.dataset.src;
        }
    },{root:list});
    function mediaCover(n,tile,asGrid){
        const video=n.type==='video' || n.type==='edit',url=mediaUrl(n.url),width=asGrid?320:128;
        const poster=video?mediaUrl(n.poster):'',path=poster || url;
        let src=path,loadVideo=false;
        if(/^\/(?:assets|output)\//.test(path))src='/api/media-preview?w='+width+'&url='+encodeURIComponent(path);
        else if(video && !poster && url && !/^data:image\/|\.(?:png|jpe?g|gif|webp|bmp|avif|svg)(?:[?#]|$)/i.test(url)){
            if(url.startsWith('/static/'))src='/api/smart-canvas/video-cover?url='+encodeURIComponent(url);
            else loadVideo=true;
        }
        if(src){
            const media=element(loadVideo?'video':'img','node-browser-media');
            const play=video?element('span','node-browser-play'):null;
            if(play){play.setAttribute('aria-hidden','true');play.append(icon('play'));tile.append(play);}
            media.draggable=false;media.setAttribute('aria-hidden','true');
            media.onerror=()=>{visibleVideos.unobserve(media);media.remove();play?.remove();};
            if(loadVideo){
                media.muted=true;media.playsInline=true;media.preload='metadata';media.dataset.src=src;
                visibleVideos.observe(media);
            }else{media.alt='';media.loading='lazy';media.decoding='async';media.src=src;}
            tile.prepend(media);
        }
        const status=mediaStatus(n);
        if(status){
            const overlay=element('span','node-browser-status '+(status==='生成中'?'generating':'failed'));
            overlay.setAttribute('role','img');overlay.setAttribute('aria-label',status);overlay.title=status;
            overlay.append(icon(status==='生成中'?'loader-circle':'triangle-alert'));tile.append(overlay);
        }
    }
    function dismissActions(){
        if(actionMenu.matches(':popover-open'))actionMenu.hidePopover();
        actionMenu.hidden=true;menuOwner?.setAttribute('aria-expanded','false');menuOwner=null;
    }
    actionMenu.addEventListener('toggle',e=>{if(e.newState==='closed' && !actionMenu.matches(':popover-open'))dismissActions();});
    panel.addEventListener('pointerdown',e=>{
        if(!actionMenu.contains(e.target) && !menuOwner?.contains(e.target))dismissActions();
        if(!e.target.closest('.node-browser-head,.node-browser-filter,.node-browser-groups'))dismissHeaderMenu();
    });
    list.addEventListener('scroll',dismissActions);
    actionMenu.onkeydown=e=>{
        if(e.key==='Escape'){e.preventDefault();e.stopPropagation();menuOwner?.focus();dismissActions();return;}
        const options=[...actionMenu.querySelectorAll('button:enabled')],at=options.indexOf(document.activeElement);
        let next;
        if(e.key==='ArrowDown')next=(at+1)%options.length;
        else if(e.key==='ArrowUp')next=at<0?options.length-1:(at-1+options.length)%options.length;
        else if(e.key==='Home')next=0;
        else if(e.key==='End')next=options.length-1;
        else return;
        e.preventDefault();e.stopPropagation();options[next]?.focus();
    };
    function rename(n,item){
        previewCard.dismiss();
        const input=element('input','node-browser-rename');input.maxLength=120;input.value=n.title;input.setAttribute('aria-label','重命名节点');
        const editor=element('div','node-browser-item node-browser-editor');
        editor.classList.toggle('selected',item.getAttribute('aria-pressed')==='true');
        editor.append(...item.querySelectorAll(':scope>img,:scope>svg,:scope>.node-browser-thumb'),input);
        item.replaceWith(editor);input.focus();input.select();
        input.onkeydown=e=>{
            if(e.isComposing){e.stopPropagation();return;}
            if(e.key==='Enter'){e.preventDefault();input.blur();}
            if(e.key==='Escape'){e.stopPropagation();input.value=n.title;input.blur();}
        };
        input.onblur=()=>{
            const title=input.value.trim();
            if(title && title!==n.title)actions.rename(n,title);
            draw();
        };
    }
    function showActions(n,trigger,item){
        previewCard.dismiss();
        const open=menuOwner!==trigger;dismissActions();if(!open)return;
        actionMenu.replaceChildren();
        const items=[['复制',()=>actions.copy(n)]];
        if(!item.closest('.node-browser-cells'))items.unshift(['重命名',()=>rename(n,item)]);
        if(['image','video','audio'].includes(fileType(n,connections)) && n.url?.trim())items.push(['下载',()=>actions.download(n)]);
        items.push(['添加到Agent',()=>actions.agent(n)],['删除',()=>actions.remove(n)]);
        for(const [name,run] of items){
            const b=button(name,async()=>{
                dismissActions();await run();
                if(name!=='重命名' && panel.isConnected)draw();
            });b.setAttribute('role','menuitem');
            if(name==='删除'){b.classList.add('node-browser-delete');b.disabled=!actions.removable(n);}
            actionMenu.append(b);
        }
        menuOwner=trigger;trigger.setAttribute('aria-expanded','true');actionMenu.hidden=false;
        actionMenu.showPopover({source:trigger});
        const r=trigger.getBoundingClientRect(),w=actionMenu.offsetWidth,h=actionMenu.offsetHeight;
        actionMenu.style.left=Math.max(4,Math.min(r.right-w,innerWidth-w-4))+'px';
        actionMenu.style.top=Math.max(4,r.bottom+6+h<=innerHeight-4?r.bottom+6:r.top-h-6)+'px';
        actionMenu.focus({preventScroll:true});
    }
    search.type='text';search.placeholder='搜索节点列表';search.setAttribute('aria-label','搜索节点列表');
    filters.hidden=groups.hidden=true;
    function outsideHeaderMenu(e){
        if(!panel.contains(e.target))dismissHeaderMenu();
    }
    function dismissHeaderMenu(){
        document.removeEventListener('pointerdown',outsideHeaderMenu,true);
        filterButton.setAttribute('aria-expanded','false');groupButton.setAttribute('aria-expanded','false');
        filters.hidden=groups.hidden=true;closeRatings();
    }
    function showSearch(open){
        if(open)hideHint();
        dismissHeaderMenu();
        header.dataset.open=String(open);
        head.inert=open;searchBar.inert=!open;
        search.disabled=clear.disabled=!open;
        searchButton.setAttribute('aria-expanded',String(open));
        head.setAttribute('aria-hidden',String(open));searchBar.setAttribute('aria-hidden',String(!open));
        if(open)search.focus();else{queryText=search.value='';draw();searchButton.focus();}
    }
    function control(label,glyph,run){
        const b=button('',run,glyph);b.setAttribute('aria-label',label);b.title=label;return b;
    }
    function toggle(label,glyph,target){
        const control=button('',()=>{
            const open=target.hidden;
            dismissHeaderMenu();
            target.hidden=!open;control.setAttribute('aria-expanded',String(open));
            if(open){
                document.addEventListener('pointerdown',outsideHeaderMenu,true);
                const r=control.getBoundingClientRect(),p=panel.getBoundingClientRect();
                target.style.left=Math.max(4,Math.min(innerWidth-target.offsetWidth-4,r.right-target.offsetWidth))-p.left+'px';
                target.style.top=r.bottom-p.top+4+'px';
            }
        },glyph);
        target.setAttribute('role','menu');target.setAttribute('aria-label',label);
        control.setAttribute('aria-label',label);control.setAttribute('aria-expanded','false');
        control.setAttribute('aria-haspopup','menu');
        return control;
    }
    const searchButton=control('搜索节点列表','search',()=>showSearch(true));
    const filterButton=toggle('筛选节点列表','list-filter',filters);
    const groupButton=toggle('分组展开与收起','list-chevrons-up-down',groups);
    const pinButton=drawerPinButton(panel,button,pinned,on=>{pin(on);pinButton.removeAttribute('title');});
    const hint=element('span','node-browser-toolbar-hint');hint.popover='manual';hint.id='node-list-hint-'+crypto.randomUUID();
    hint.setAttribute('role','tooltip');header.append(hint);
    let hintOwner,hintTimer;
    function hideHint(){
        clearTimeout(hintTimer);
        if(!hintOwner)return;
        hintOwner.removeAttribute('aria-describedby');hintOwner=null;
        if(hint.matches(':popover-open'))hint.hidePopover();
    }
    function showHint(control,label){
        if(control.disabled || control.closest('[inert]') || control.getAttribute('aria-expanded')==='true')return;
        if(hintOwner!==control)hideHint();
        hintOwner=control;hint.textContent=label || control.getAttribute('aria-label');
        hint.classList.toggle('layer-title',control.classList.contains('node-browser-caption'));
        control.setAttribute('aria-describedby',hint.id);hint.showPopover({source:control});
    }
    function bindLayerTitle(caption){
        caption.onmouseenter=()=>{
            hideHint();
            if(caption.scrollWidth<=caption.clientWidth+1 || caption===document.activeElement)return;
            hintOwner=caption;
            hintTimer=setTimeout(()=>{
                if(caption.isConnected && caption.scrollWidth>caption.clientWidth+1)showHint(caption,caption.textContent);
            },300);
        };
        caption.onmouseleave=()=>{if(hintOwner===caption)hideHint();};
    }
    function bindHint(control,label){
        control.removeAttribute('title');
        control.addEventListener('pointerenter',e=>{if(e.pointerType!=='touch')showHint(control,label);});
        control.addEventListener('pointerleave',()=>{if(hintOwner===control)hideHint();});
        control.addEventListener('click',hideHint);
    }
    for(const control of [searchButton,filterButton,groupButton,pinButton])bindHint(control);
    for(const control of [searchButton,pinButton]){
        control.addEventListener('focus',()=>{if(control.matches(':focus-visible'))showHint(control);});
        control.addEventListener('blur',hideHint);
    }
    head.addEventListener('keydown',e=>{if(e.key==='Escape'&&hintOwner)hideHint();});
    const typeChip=button('',()=>{
        selectedType='';draw();filterButton.focus();
    },'x','node-browser-type-chip');
    const typeLabel=element('span');typeChip.prepend(typeLabel);
    head.append(element('strong','','节点列表'),typeChip,searchButton,filterButton,groupButton,pinButton);
    const clear=control('清空搜索节点列表','x',()=>{
        if(queryText){queryText=search.value='';draw();search.focus();}else showSearch(false);
    });
    clear.removeAttribute('title');
    const searchIcon=element('i');searchIcon.dataset.lucide='search';searchIcon.setAttribute('aria-hidden','true');
    searchBar.append(searchIcon,search,clear);header.append(head,searchBar);
    header.dataset.open='false';searchBar.inert=true;search.disabled=clear.disabled=true;
    searchBar.setAttribute('aria-hidden','true');
    searchButton.setAttribute('aria-expanded','false');
    panel.addEventListener('keydown',e=>{
        if(!ratings.hidden && (e.key==='Escape' || e.key==='ArrowLeft')){
            closeRatings();ratingButton.focus();e.preventDefault();e.stopPropagation();return;
        }
        if(e.key!=='Escape')return;
        if(!filters.hidden || !groups.hidden){
            const trigger=filters.hidden?groupButton:filterButton;dismissHeaderMenu();trigger.focus();
        }else if(!searchBar.inert)showSearch(false);
        else return;
        e.preventDefault();e.stopPropagation();
    });
    filters.append(element('small','','文件类型'));
    for(const [type,[label]] of Object.entries(fileTypes)){
        const item=button(label,()=>{
            selectedType=selectedType===type?'':type;
            dismissHeaderMenu();filterButton.focus();draw();
        });item.setAttribute('role','menuitem');item.setAttribute('aria-label',label);
        item.dataset.fileType=type;filters.append(item);
    }
    function closeRatings(){
        clearTimeout(closeRatingsTimer);ratings.hidden=true;ratingButton.setAttribute('aria-expanded','false');
    }
    function openRatings(){
        clearTimeout(closeRatingsTimer);ratings.hidden=false;ratingButton.setAttribute('aria-expanded','true');
        const r=ratingButton.getBoundingClientRect(),parent=filters.getBoundingClientRect(),p=panel.getBoundingClientRect();
        const left=parent.right+4+ratings.offsetWidth<=innerWidth?parent.right+4:parent.left-ratings.offsetWidth-4;
        ratings.style.left=Math.max(4,left)-p.left+'px';
        ratings.style.top=Math.max(4,Math.min(innerHeight-ratings.offsetHeight-4,r.top))-p.top+'px';
    }
    const ratingButton=button('评级',openRatings,null,'node-browser-rating-trigger');
    ratingButton.setAttribute('role','menuitem');ratingButton.setAttribute('aria-label','评级');
    ratingButton.setAttribute('aria-haspopup','menu');ratingButton.setAttribute('aria-expanded','false');
    const activeRatings=element('span','node-browser-rating-summary');
    ratingButton.append(activeRatings,element('span','node-browser-caret','›'));
    ratingButton.onpointerenter=openRatings;
    ratingButton.onkeydown=e=>{if(e.key==='ArrowRight'){e.preventDefault();openRatings();ratings.firstElementChild.focus();}};
    const scheduleClose=()=>{clearTimeout(closeRatingsTimer);closeRatingsTimer=setTimeout(closeRatings,150);};
    ratingButton.onpointerleave=ratings.onpointerleave=scheduleClose;
    ratings.onpointerenter=()=>clearTimeout(closeRatingsTimer);
    filters.onscroll=closeRatings;
    filters.append(ratingButton);
    for(let stars=0;stars<=5;stars++){
        const item=button(stars?String(stars):'所有评级',()=>{
            if(!stars)selectedRatings.clear();
            else if(selectedRatings.has(stars))selectedRatings.delete(stars);else selectedRatings.add(stars);
            draw();
        });
        if(stars)item.append(element('span','node-browser-star','★'));
        item.setAttribute('role','menuitemcheckbox');item.setAttribute('aria-label',stars?stars+'星':'所有评级');
        item.dataset.stars=String(stars);ratings.append(item);
    }
    filters.append(element('small','','视图'));
    for(const [name,asGrid,glyph] of [['宫格',true,'layout-grid'],['列表',false,'list']]){
        const item=button(name,()=>{
            grid=asGrid;
            try{localStorage.setItem(viewKey,grid?'grid':'list');}catch{}
            groupViews.clear();draw();dismissHeaderMenu();filterButton.focus();
        },glyph);
        item.dataset.grid=String(asGrid);item.setAttribute('role','menuitem');item.setAttribute('aria-label',name);filters.append(item);
    }
    for(const [label,collapse] of [['展开全部分组',false],['收起全部分组',true]]){
        const b=button(label,()=>{
            for(const id of visibleGroupIds){
                if(collapse)foldedGroups.add(id);else foldedGroups.delete(id);
            }
            dismissHeaderMenu();groupButton.focus();draw();
        });b.setAttribute('role','menuitem');groups.append(b);
    }
    function keepFocus(run,selector){
        const top=list.scrollTop;
        run();
        list.scrollTop=top;
        list.querySelector(selector)?.focus({preventScroll:true});
    }
    function locate(run,id,selector){
        keepFocus(run,'[data-list-id="'+CSS.escape(id)+'"] '+selector);
    }
    function draw(){
        previewCard.dismiss();
        dismissActions();
        if(list.contains(hintOwner))hideHint();
        lastState=listState();
        const query=queryText.trim().toLowerCase();
        const canvasNodes=nodes(),canvasGroups=emptyGroups();
        searchButton.disabled=!canvasNodes.length && !canvasGroups.length;
        typeChip.hidden=!selectedType;
        if(selectedType){
            typeLabel.textContent=fileTypes[selectedType][0];
            typeChip.setAttribute('aria-label','清除'+typeLabel.textContent+'筛选');
        }
        const {rows:shown,groupIds}=orderedRows(canvasNodes,canvasGroups,connections,query);
        visibleGroupIds=groupIds;
        for(const b of groups.children)b.disabled=!visibleGroupIds.length;
        const groupIcon=visibleGroupIds.length && visibleGroupIds.every(id=>foldedGroups.has(id))?'list-chevrons-down-up':'list-chevrons-up-down';
        if(groupButton.dataset.icon!==groupIcon){
            const icon=element('i');icon.dataset.lucide=groupIcon;
            groupButton.replaceChildren(icon);groupButton.dataset.icon=groupIcon;
        }
        visibleVideos.disconnect();list.replaceChildren();list.classList.toggle('grid',grid);
        for(const b of filters.querySelectorAll('[data-file-type]'))b.setAttribute('aria-pressed',String(b.dataset.fileType===selectedType));
        for(const b of ratings.children)b.setAttribute('aria-checked',String(+b.dataset.stars?selectedRatings.has(+b.dataset.stars):!selectedRatings.size));
        activeRatings.textContent=[...selectedRatings].sort().join(',');
        if(selectedRatings.size)activeRatings.append(element('span','node-browser-star','★'));
        for(const b of filters.querySelectorAll('[data-grid]'))b.setAttribute('aria-pressed',String(b.dataset.grid===String(grid)));
        const containers=new Map(),groupChoices=groupReferenceChoices?.();
        function groupContainer(group){
            if(containers.has(group.id))return containers.get(group.id);
            const block=element('div','node-browser-group'),inside=element('div','node-browser-rows');
            const row=element('div','node-browser-group-head');
            row.dataset.listId=group.id;
            const fold=selector=>locate(()=>{
                if(foldedGroups.has(group.id))foldedGroups.delete(group.id);else foldedGroups.add(group.id);
                draw();
            },group.id,'button'+selector);
            const arrow=control(group.name,foldedGroups.has(group.id)?'chevron-right':'chevron-down',()=>fold(':first-child'));
            arrow.removeAttribute('title');
            const groupGrid=groupViews.get(group.id)??grid;
            const pick=groupChoices?.(group.id);
            row.dataset.viewMode=pick?'pick':groupGrid?'grid':'list';
            arrow.setAttribute('aria-expanded',String(!foldedGroups.has(group.id)));
            row.append(arrow);
            if(pick){
                const choose=button('',()=>locate(()=>groupReferenceChoices()?.(group.id)?.apply(),group.id,'.node-browser-group-pick'),null,'node-browser-group-pick');
                choose.setAttribute('aria-pressed',String(pick.connected));
                choose.setAttribute('aria-label',pick.connected?'取消整组选择':'选择整组 '+group.name);
                const glyph=element('span','node-browser-group-symbol'),mark=element('span','node-browser-pick-mark');
                glyph.append(icon('square-dashed'));mark.append(icon(pick.connected?'check':'plus'));
                choose.append(glyph,element('span','node-browser-group-caption',group.name),mark);row.append(choose);
            }else{
                const view=control('切换'+group.name+'宫格预览','square-dashed',()=>locate(()=>{
                    groupViews.set(group.id,!groupGrid);foldedGroups.delete(group.id);draw();
                },group.id,'button:nth-child(2)'));
                bindHint(view,'切换列表 / 宫格');
                view.setAttribute('aria-pressed',String(groupGrid));
                const label=button(group.name,()=>fold('.node-browser-group-name'),null,'node-browser-group-name');
                row.append(view,label);
                if(!groupChoices){
                    const locateGroup=control('定位到分组 '+group.name,'navigation',()=>locate(()=>focusGroup(group.id),group.id,'.node-browser-locate'));
                    locateGroup.removeAttribute('title');
                    locateGroup.classList.add('node-browser-locate');row.append(locateGroup);
                }
            }
            inside.hidden=foldedGroups.has(group.id);inside.classList.toggle('grid',groupGrid);
            block.append(row,inside);(containers.get(group.parentId)||list).append(block);containers.set(group.id,inside);
            return inside;
        }
        for(const entry of shown){
            if(entry.children){groupContainer(entry.group);continue;}
            const {node:n,title}=entry,container=n.sliceGroup?containers.get(n.sliceGroup.id):list;
            const asGrid=container.classList.contains('grid');
            let parent=container;
            if(asGrid){
                parent=container.lastElementChild;
                if(!parent?.classList.contains('node-browser-cells')){
                    parent=element('div','node-browser-cells');container.append(parent);
                }
            }
            const row=element('div','node-browser-row'),actions=element('div','node-browser-actions');
            row.dataset.listId=n.id;
            const state=referencePickState?.(n);
            const layers=!asGrid && !picking?.()?entry.layers:[];
            const layersOpen=Boolean(query) || !foldedGroups.has(n.id);
            const item=button('',()=>{if(!state?.blocked)locate(()=>focus(n),n.id,'.node-browser-item');},null,'node-browser-item');
            const glyph=icon(n.type==='video'?'square-play':kinds[n.type][1]),caption=element('span','node-browser-caption',title);
            const isMedia=['image','video','edit','director'].includes(n.type);
            const cover=asGrid?element('span','node-browser-cover'):isMedia?element('span','node-browser-thumb'):item;
            cover.append(glyph);
            if(isMedia)mediaCover(n,cover,asGrid);
            if(asGrid)item.append(caption,cover);
            else{if(isMedia)item.append(cover);item.append(caption);}
            if(asGrid)item.setAttribute('aria-label','定位到节点 '+title);
            item.title=asGrid?title:'定位到节点 '+title;
            item.setAttribute('aria-pressed',String(selected()===n.id));
            if(!state && !asGrid)item.ondblclick=e=>{e.preventDefault();rename(n,item);};
            if(state){
                item.setAttribute('aria-pressed',String(Boolean(state.edges)));item.setAttribute('aria-disabled',String(Boolean(state.blocked)));
                item.setAttribute('aria-label',state.label);item.title=state.label;
            }
            const stars=coverRating(n);
            if(stars){
                const badge=element('span','node-browser-rating-badge',String(stars));
                badge.setAttribute('aria-label',stars+'星');badge.append(element('span','node-browser-star','★'));(asGrid?cover:item).append(badge);
            }
            if(state && !state.blocked){
                const mark=element('span',asGrid?'node-browser-grid-pick':'node-browser-pick-mark');
                mark.setAttribute('aria-hidden','true');mark.append(icon(state.edges?'check':'plus'));(asGrid?cover:item).append(mark);
            }
            if(layers.length){
                const toggle=control('展开或收起图层',layersOpen?'chevron-down':'chevron-right',()=>{
                    if(query)return;
                    locate(()=>{if(layersOpen)foldedGroups.add(n.id);else foldedGroups.delete(n.id);draw();},n.id,'.node-browser-layer-toggle');
                });
                toggle.removeAttribute('title');toggle.classList.add('node-browser-layer-toggle');toggle.setAttribute('aria-expanded',String(layersOpen));row.append(toggle);
            }
            row.append(item);
            if(!state){
                if(!asGrid){
                    const jump=button('',()=>locate(()=>focus(n),n.id,'.node-browser-locate'),'navigation','node-browser-locate');
                    jump.title='定位节点';jump.setAttribute('aria-label','定位到节点 '+title);actions.append(jump);
                }
                const more=button('',()=>showActions(n,more,item),'ellipsis');
                more.setAttribute('aria-haspopup','menu');more.setAttribute('aria-expanded','false');
                more.title='更多操作';more.setAttribute('aria-label',more.title);actions.append(more);row.append(actions);
            }
            parent.append(row);
            if(!asGrid)previewCard.bind(row,n,title,fileTypes[fileType(n,connections)]||kinds[n.type]);
            if(!asGrid && !picking?.())layerDrag?.bindRow(row,item,n);
            if(layersOpen)for(const layer of layers){
                const locked=layer.zIndex===0,active=selectedLayer?.(),name=layer.name || layer.description || '#'+(layer.zIndex+1);
                const child=button('',()=>keepFocus(()=>focusLayer(n,locked?'':layer.id),
                    '[data-parent-id="'+CSS.escape(n.id)+'"][data-layer-id="'+CSS.escape(layer.id)+'"]'),null,'node-browser-layer');
                child.dataset.parentId=n.id;child.dataset.layerId=layer.id;child.dataset.visible=String(layer.visible!==false);
                child.setAttribute('aria-disabled',String(locked));child.setAttribute('aria-pressed',String(!locked && active?.node===n.id && active.id===layer.id));
                const thumb=element('span','node-browser-thumb'),img=element('img','node-browser-media');
                img.alt='';img.loading='lazy';img.draggable=false;
                if(mediaUrl(layer.url)){img.src=layer.url;thumb.append(img);}
                const caption=element('span','node-browser-caption',name);bindLayerTitle(caption);
                child.append(thumb,caption);layerDrag?.bindLayer(child,n,layer);parent.append(child);
            }
        }
        if(!list.childElementCount){
            const empty=element('div','node-browser-empty'),icon=element('i');
            icon.dataset.lucide='file-x';icon.setAttribute('aria-hidden','true');empty.setAttribute('role','status');
            empty.append(icon);
            if(query){
                empty.classList.add('search-empty');
                empty.append(element('strong','','未找到节点'),element('span','','未找到匹配的资源,请尝试其他搜索词'),
                    button('清空关键词',()=>{queryText=search.value='';draw();search.focus();}));
            }else empty.append(element('strong','',selectedType || selectedRatings.size?'当前筛选下暂无节点':'画布暂无节点'));
            list.append(empty);
        }
        icons();
    }
    panel.openSearch=()=>showSearch(true);
    panel.refresh=()=>{
        if(panel.querySelector('.node-browser-rename'))return;
        if(lastState!==listState()){draw();return;}
        if(picking?.())return;
        // Keep the clicked element mounted between the two clicks of a double-click.
        const active=list.querySelector('.node-browser-item[aria-pressed=true]'),next=selected();
        if(active?.parentElement.dataset.listId===next)return;
        active?.setAttribute('aria-pressed','false');
        if(next)list.querySelector('[data-list-id="'+CSS.escape(next)+'"]>.node-browser-item')?.setAttribute('aria-pressed','true');
    };
    function commitSearch(){
        if(queryText!==search.value){queryText=search.value;draw();}
    }
    search.addEventListener('compositionstart',()=>{composing=true;});
    search.addEventListener('compositionend',()=>{composing=false;commitSearch();});
    search.oninput=e=>{if(!composing && !e.isComposing)commitSearch();};
    search.onblur=()=>{if(composing){composing=false;search.value=queryText;}};
    search.onkeydown=e=>{
        e.stopPropagation();
        if(composing || e.isComposing || e.keyCode===229)return;
        const command=/Mac|iPhone|iPad/.test(navigator.platform)?e.metaKey:e.ctrlKey;
        if(command && !e.altKey && !e.shiftKey && e.key.toLowerCase()==='f'){e.preventDefault();search.select();return;}
        if(e.key==='Escape'){e.preventDefault();showSearch(false);}
        if(e.key==='Enter')e.preventDefault();
    };
    panel.append(header,filters,groups,ratings,list,actionMenu,resizeHandle(panel,'smart-canvas:node-list-width'));draw();return panel;
}
