import {officialCharacterRoles} from './smart-canvas-role-presets.js';
import {marketSearchToolbar} from './smart-canvas-market-toolbar.js';

export const imageRoles=['角色头像','角色立绘','表情参考','三视图'];
export const presetRoles=officialCharacterRoles.map(role=>({...role,author:'LibTV 官方角色库',columns:3}));
const rolePrefix='角色 · ';

export function libraryRoles(library){
    return library.libraries.flatMap(l=>l.categories.filter(c=>c.name.startsWith(rolePrefix)).map(c=>{
        const profile=c.roleProfile || {},character=profile.name || c.name.slice(rolePrefix.length);
        const mediaTimes=(c.items || []).map(i=>i.created_at).filter(t=>Number(t)>0);
        return {id:c.id,libraryId:l.id,characterId:profile.id || c.id,character,revision:c.role_revision ?? 0,
            createdAtMs:profile.created_at ?? (mediaTimes.length?Math.min(...mediaTimes):0),
            name:profile.styling?.['角色名称'] || (profile.id && profile.id!==c.id?character+' · '+profile.look:character),
            look:profile.look || '基础造型',state:profile.state || '',description:profile.description ?? profile.state ?? '',voice:profile.voice || '',styling:profile.styling || {},previewBase:profile.preview_base,author:'我的角色',
            parts:(c.items || []).filter(i=>i.url && (!i.kind || i.kind==='image')).map(i=>({name:i.name,url:i.url})).sort((a,b)=>imageRoles.indexOf(a.name)-imageRoles.indexOf(b.name))};
    })).filter(c=>c.parts.length);
}

export function castGallery({expanded,element,button,icons,json,add,replace,dropTarget,canEdit,asVideoReference=false,referenceModel}){
    const dialog=element('dialog','preset-library preset-gallery'),head=element('div','preset-library-head'),collections=element('div','preset-tabs');
    dialog.classList.toggle('expanded',expanded);dialog.setAttribute('aria-label',asVideoReference?'特效':replace?'更换特效':'素材广场');
    const close=button('',()=>dialog.close(),'x');close.setAttribute('aria-label','关闭');head.append(collections,close);
    const filters=element('div','preset-filters'),search=element('input');search.type='search';search.placeholder='搜索特效';search.setAttribute('aria-label',search.placeholder);filters.append(search);
    const tag=element('select');
    tag.setAttribute('aria-label','标签筛选');filters.prepend(tag);
    const grid=element('div','preset-grid'),foot=element('div','preset-selection'),err=element('p','preset-error');
    const picked=new Map();let tab='official',busy=false;
    const selector=Boolean(replace || asVideoReference);
    if(selector)dialog.classList.add('effect-selector');
    let compact,model='',keyword='',filterPopup,fullSearchTimer,composing=false,commercialOnly=false;
    const editable=()=>!busy && (!canEdit || canEdit());
    const cancel=button('取消',()=>{picked.clear();draw();},'x','effect-clear');
    cancel.setAttribute('aria-label','取消选择特效');
    function clearSelection(){picked.clear();grid.querySelector('.preset-card-main[aria-pressed=true]')?.setAttribute('aria-pressed','false');selection();}
    function setKeyword(value){keyword=value.trim().toLowerCase();picked.clear();grid.scrollTop=0;draw();}
    function collapse(){dialog.classList.remove('expanded');}
    if(!selector){
        dialog.classList.add('market-effects');
        const expand=button('展开',()=>dialog.classList.add('expanded'),'maximize-2','market-expand');
        expand.setAttribute('aria-label','展开窗口');
        const back=button('',collapse,'minimize-2');back.setAttribute('aria-label','收起窗口');head.insertBefore(back,close);
        compact=marketSearchToolbar({element,button},{tabs:collections,label:'搜索特效',closeLabel:'关闭特效搜索',submitOnEnter:true,
            actions:[filterControl(),expand],onInput:clearSelection,onSearch:setKeyword});
        search.placeholder='搜索特效';search.setAttribute('aria-label',search.placeholder);filters.replaceChildren(search,filterControl());
    }
    let catalog=[],catalogReady=false;
    function filterControl(){
        const trigger=button('',()=>openFilter(trigger),'sliders-horizontal');
        trigger.setAttribute('aria-label','筛选特效');trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');
        return trigger;
    }
    function openFilter(trigger){
        if(filterPopup?.matches(':popover-open')){filterPopup.hidePopover();return;}
        const full=dialog.classList.contains('expanded'),menu=element('div','effect-filter-menu'),choices=element('div','effect-filter-choices');
        menu.popover='auto';menu.setAttribute('role','menu');menu.setAttribute('aria-label','筛选特效');filterPopup=menu;
        let branch;
        for(const value of ['',...new Set(catalog.flatMap(item=>item.models || []))]){
            const option=button(value || '全部',()=>{
                model=value;picked.clear();grid.scrollTop=0;draw();
                if(full){menu.hidePopover();trigger.focus();}
                else{for(const item of choices.children)item.setAttribute('aria-checked',String(item===option));branch.lastChild.textContent=model || '全部';}
            });
            option.setAttribute('role','menuitemradio');option.setAttribute('aria-checked',String(model===value));choices.append(option);
        }
        if(!full){
            if(tab==='official'){
                const commercial=element('label','effect-commercial','可商用'),check=element('input');
                check.type='checkbox';check.setAttribute('role','switch');check.checked=commercialOnly;
                commercial.title='此条件用于风格素材，特效可按模型筛选';
                check.onchange=()=>{commercialOnly=check.checked;picked.clear();draw();};
                commercial.append(check);menu.append(commercial);
            }
            branch=button('模型支持',()=>showChoices(choices.hidden));branch.append(element('small','',model || '全部'));
            branch.setAttribute('role','menuitem');branch.setAttribute('aria-haspopup','menu');branch.setAttribute('aria-expanded','false');
            branch.onpointerenter=()=>showChoices(true);
            menu.firstChild?.addEventListener('pointerenter',()=>showChoices(false));menu.append(branch);
            choices.setAttribute('role','menu');choices.hidden=true;
        }
        function showChoices(open){
            choices.hidden=!open;branch.setAttribute('aria-expanded',String(open));
            if(open){
                const r=branch.getBoundingClientRect();
                choices.style.left=Math.max(4,Math.min(innerWidth-choices.offsetWidth-4,r.right+choices.offsetWidth<=innerWidth?r.right:r.left-choices.offsetWidth))+'px';
                choices.style.top=Math.max(4,Math.min(r.top,innerHeight-choices.offsetHeight-4))+'px';
            }
        }
        menu.onkeydown=e=>{
            if(e.key==='Escape' || (e.key==='ArrowLeft' && branch && !choices.hidden)){
                e.preventDefault();e.stopPropagation();
                if(branch && !choices.hidden){showChoices(false);branch.focus();}else{menu.hidePopover();trigger.focus();}
            }else if(branch && e.key==='ArrowRight' && e.target===branch){
                e.preventDefault();showChoices(true);choices.firstElementChild.focus();
            }else if(['ArrowDown','ArrowUp','Home','End'].includes(e.key) && !choices.hidden){
                e.preventDefault();const rows=[...choices.children],i=rows.indexOf(e.target);
                rows[e.key==='Home'?0:e.key==='End'?rows.length-1:(i+(e.key==='ArrowUp'?-1:1)+rows.length)%rows.length].focus();
            }
        };
        menu.classList.toggle('compact',!full);menu.append(choices);dialog.append(menu);menu.showPopover();
        const rect=trigger.getBoundingClientRect();
        menu.style.left=Math.max(4,Math.min(rect.right-menu.offsetWidth,innerWidth-menu.offsetWidth-4))+'px';
        menu.style.top=Math.max(4,Math.min(rect.bottom+4,innerHeight-menu.offsetHeight-4))+'px';
        menu.ontoggle=()=>{if(!menu.matches(':popover-open')){trigger.setAttribute('aria-expanded','false');menu.remove();if(filterPopup===menu)filterPopup=null;}};
        trigger.setAttribute('aria-expanded','true');(branch || choices.querySelector('[aria-checked=true]')).focus();
    }
    const owner=localStorage.getItem('gpt_chat_browser_user') || 'local',favoriteKey='smart-canvas.effect-favorites.'+owner,recentKey='smart-canvas.effect-recents.'+owner;
    function savedIds(key){
        try{return new Set(JSON.parse(localStorage.getItem(key) || '[]'));}catch{return new Set();}
    }
    let openMenu;
    function closeMenu(){
        if(!openMenu)return;
        openMenu.querySelector('.effect-model-list:popover-open')?.hidePopover();
        openMenu.open=false;openMenu=null;
    }
    dialog.addEventListener('pointerdown',e=>{if(!openMenu?.contains(e.target))closeMenu();});
    dialog.addEventListener('keydown',e=>{if(e.key==='Escape' && openMenu){e.preventDefault();e.stopPropagation();openMenu.querySelector('summary').focus();closeMenu();}});
    const action='添加到画布';
    const confirm=button(action,()=>submit([...picked.values()]),null,'preset-confirm');
    async function submit(items,position){
        if(!items.length || !editable())return;
        lock(true);
        try{
            await add(items,position);
            const ids=new Set([...items.map(i=>i.id),...savedIds(recentKey)]);
            try{localStorage.setItem(recentKey,JSON.stringify([...ids]));}catch{}
            if(!position)dialog.close();
        }
        catch(error){err.textContent=error.message;}
        finally{lock(false);}
    }
    let dragged;
    const dropType='application/x-smart-canvas-effect',dragEvents=new AbortController();
    function positionModelList(){
        const badge=openMenu?.querySelector('summary'),list=openMenu?.querySelector('.effect-model-list:popover-open');
        if(!list)return;
        const rect=badge.getBoundingClientRect(),box=list.getBoundingClientRect(),viewport=grid.getBoundingClientRect();
        if(rect.bottom<=viewport.top || rect.top>=viewport.bottom){closeMenu();return;}
        list.style.left=Math.max(4,Math.min(innerWidth-box.width-4,rect.left+(rect.width-box.width)/2))+'px';
        list.style.top=(rect.top>=box.height+8?rect.top-box.height-6:Math.min(rect.bottom+6,innerHeight-box.height-4))+'px';
    }
    grid.addEventListener('scroll',positionModelList);
    window.addEventListener('resize',positionModelList,{signal:dragEvents.signal});
    function endDrag(){dragged=null;delete dialog.dataset.dragging;}
    if(dropTarget && !replace && !asVideoReference){
        dropTarget.addEventListener('dragover',event=>{
            if(!dragged || !event.dataTransfer.types.includes(dropType))return;
            event.preventDefault();event.dataTransfer.dropEffect='copy';
        },{signal:dragEvents.signal});
        dropTarget.addEventListener('drop',event=>{
            if(!dragged || event.dataTransfer.getData(dropType)!==dragged.id)return;
            event.preventDefault();const item=dragged;endDrag();submit([item],{x:event.clientX,y:event.clientY});
        },{signal:dragEvents.signal});
    }
    function selection(){
        foot.hidden=!picked.size;
        confirm.disabled=!picked.size || !editable();cancel.disabled=busy;
    }
    function lock(value){busy=value;selection();dialog.setAttribute('aria-busy',String(value));for(const c of [close,...collections.children])c.disabled=value;}
    dialog.append(head);if(compact)dialog.append(compact.bar);dialog.append(filters,err,grid);
    if(!selector){foot.append(cancel,confirm);dialog.append(foot);}
    let visibleItems=[];
    function toggleFavorite(item){
        const ids=savedIds(favoriteKey);
        if(ids.has(item.id))ids.delete(item.id);else ids.add(item.id);
        try{localStorage.setItem(favoriteKey,JSON.stringify([...ids]));}catch(error){err.textContent=error.message;return;}
        draw();
        if(!dialog.querySelector('.effect-detail[open]'))(grid.querySelector('.effect-favorite[data-effect-id="'+CSS.escape(item.id)+'"]') || search).focus({preventScroll:true});
    }
    function modelRow(name){
        const row=element('div','',name),brand=name.startsWith('Seedance ')?'seedance':name.startsWith('Kling ')?'kling':'';
        if(brand){const logo=element('img');logo.src='/static/media/model-brands/effect-'+brand+'.png';logo.alt='';row.prepend(logo);}
        return row;
    }
    function preview(item){
        closeMenu();
        const view=element('dialog','preset-detail cast-preview effect-detail'),art=element('div','effect-detail-art'),side=element('div','effect-detail-side');
        view.setAttribute('closedby','any');
        const heading=element('header'),exit=button('',()=>view.close(),'x');
        const title=element('strong'),author=element('dd','effect-creator'),uses=element('dd'),models=element('dd'),info=element('dl');
        exit.setAttribute('aria-label','关闭');heading.append(title,exit);side.append(heading);
        uses.title='LibTV 素材目录收录时的应用次数';
        info.append(element('dt','','创作者'),author,element('dt','','创建于'),element('dd','','—'),element('dt','','应用次数'),uses,element('dt','','适配模型'),models);
        const actions=element('footer'),star=button('',()=>{toggleFavorite(item);syncButtons();},'star');
        const apply=button(selector?'添加':action,()=>{
            view.close();
            if(replace?.effectPreset===item.id){dialog.close();return;}
            submit([item]);
        },null,'preset-confirm');apply.disabled=!editable();actions.append(star,apply);
        const previous=button('',()=>step(-1),'chevron-left','preset-detail-step previous');
        const next=button('',()=>step(1),'chevron-right','preset-detail-step next');
        previous.setAttribute('aria-label','上一个');next.setAttribute('aria-label','下一个');
        function syncButtons(){
            const active=savedIds(favoriteKey).has(item.id),index=visibleItems.indexOf(item);
            const focused=document.activeElement;
            star.setAttribute('aria-label',active?'取消收藏':'收藏');star.setAttribute('aria-pressed',String(active));
            previous.hidden=next.hidden=visibleItems.length<2;
            previous.disabled=index<=0;next.disabled=index<0 || index>=visibleItems.length-1;
            if(view.open && (focused===next || focused===previous) && focused.disabled)exit.focus({preventScroll:true});
        }
        function show(){
            const media=element(item.kind==='image'?'img':'video');media.src=item.url;
            if(item.kind==='image')media.alt=item.name;else{media.autoplay=media.muted=media.loop=media.playsInline=true;media.preload='metadata';}
            view.setAttribute('aria-label',item.name);title.textContent=title.title=item.name;author.textContent=item.author || '—';
            if(item.sourceAvatar){const avatar=element('img');avatar.src=item.sourceAvatar;avatar.alt='';author.prepend(avatar);}
            uses.textContent=Number.isInteger(item.sourceUseCount)?item.sourceUseCount.toLocaleString('en-US'):'—';
            models.replaceChildren(...(item.models || []).map(modelRow));
            art.style.setProperty('--effect-cover','url("'+item.url+'")');art.replaceChildren(media);syncButtons();
        }
        function step(direction){
            const index=visibleItems.indexOf(item),target=index<0?null:visibleItems[index+direction];
            if(target){item=target;show();}
        }
        view.onkeydown=e=>{
            if(e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.shiftKey || e.metaKey || !['ArrowLeft','ArrowRight'].includes(e.key) || e.target.closest('input,textarea,select,video,audio,[contenteditable=true]'))return;
            e.preventDefault();e.stopPropagation();step(e.key==='ArrowLeft'?-1:1);
        };
        side.append(info,actions);view.append(art,side,previous,next);show();dialog.append(view);view.onclose=()=>view.remove();view.showModal();icons();
    }
    function draw(){
        closeMenu();grid.replaceChildren();
        const full=dialog.classList.contains('expanded');
        if(!selector && !full && tab==='recent'){tab='official';picked.clear();}
        for(const b of collections.children){
            const id=b.dataset.tab;
            b.hidden=id==='recent' && !selector && !full;
            b.textContent=id==='official'?(selector?'官方特效库':'官方特效'):id==='mine'?(selector?'我的特效库':full?'我的特效':'我的'):'最近使用';
            b.setAttribute('aria-pressed',String(id===tab));
        }
        const favorites=savedIds(favoriteKey),needle=selector?search.value.trim().toLowerCase():keyword;
        const collection=tab==='recent'?[...savedIds(recentKey)].map(id=>catalog.find(item=>item.id===id)).filter(Boolean):tab==='mine'?catalog.filter(item=>favorites.has(item.id)):catalog;
        if(selector){
            const active=referenceModel ?? tag.value,models=[...new Set(collection.flatMap(item=>item.models || []))];
            tag.replaceChildren(new Option('全部',''));
            if(models.length){const group=element('optgroup');group.label='适配模型';for(const model of models)group.append(new Option(model,model));tag.append(group);}
            if(models.includes(active))tag.value=active;
            if(catalogReady)referenceModel=undefined;
        }
        const selectedModel=selector?tag.value:model;
        const items=collection.filter(a=>(!selectedModel || a.models?.includes(selectedModel)) && (a.name+' '+a.author).toLowerCase().includes(needle));
        visibleItems=items;
        if(!items.length)grid.append(element('p','preset-empty',!catalogReady?'正在读取特效库…':needle?'没有匹配项':tab==='mine'?'暂无收藏的特效':'暂无特效'));
        for(const item of items){
            const card=element('article',selector?'preset-card':'preset-card effect-market-card'),cover=element('div','preset-cover'),main=button('',()=>{
                if(busy)return;
                if(selector){if(replace?.effectPreset===item.id)dialog.close();else submit([item]);return;}
                const clear=picked.has(item.id);picked.clear();if(!clear)picked.set(item.id,item);
                for(const entry of grid.querySelectorAll('.preset-card-main[aria-pressed=true]'))entry.setAttribute('aria-pressed','false');
                main.setAttribute('aria-pressed',String(!clear));selection();
            },null,'preset-card-main');
            const current=replace?.effectPreset===item.id;
            main.setAttribute('aria-label',item.name);main.setAttribute('aria-pressed',String(current || picked.has(item.id)));
            const media=element(item.kind==='image'?'img':'video');
            if(media.tagName==='IMG'){media.loading='lazy';media.src=item.url;media.alt=item.name;}else{media.src=item.url;media.preload='metadata';media.muted=media.loop=media.playsInline=true;main.onpointerenter=()=>media.play().catch(()=>{});main.onpointerleave=()=>{media.pause();media.currentTime=0;};}
            if(dropTarget && !replace && !asVideoReference){
                card.draggable=true;media.draggable=false;
                card.ondragstart=event=>{
                    if(!editable() || dialog.classList.contains('expanded') || event.target.closest('summary,button:not(.preset-card-main)')){event.preventDefault();return;}
                    dragged=item;dialog.dataset.dragging='true';
                    event.dataTransfer.effectAllowed='copy';event.dataTransfer.setData(dropType,item.id);
                };
                card.ondragend=endDrag;
            }
            main.append(media);
            const eye=selector?button('',()=>preview(item),'eye','preset-eye'):button('查看特效',()=>preview(item),null,'effect-view');
            if(selector)eye.setAttribute('aria-label','预览'+item.name);
            cover.append(main,eye);if(current)cover.append(element('small','effect-current','当前使用'));
            const title=element('div','effect-title');title.append(element('strong','preset-caption',item.name));
            card.append(cover,title,element('small','preset-caption',item.author));
            {
                const more=element('details','effect-more'),trigger=element('summary','','···'),menu=element('div','effect-more-menu');
                trigger.setAttribute('aria-label','更多：'+item.name);
                more.ontoggle=()=>{if(more.open){if(openMenu!==more)closeMenu();openMenu=more;}else if(openMenu===more)openMenu=null;};
                const favoriteLabel=favorites.has(item.id)?'取消收藏':'收藏';
                const star=button('',()=>toggleFavorite(item),'star','effect-favorite');star.dataset.effectId=item.id;
                star.setAttribute('aria-label',favoriteLabel);star.setAttribute('aria-pressed',String(favorites.has(item.id)));star.title=favoriteLabel;
                cover.append(star);
                if(item.models?.length){
                    const models=element('details','effect-models'),badge=element('summary'),list=element('div','effect-model-list');
                    const label='查看全部适配模型（'+item.models.length+'个）';
                    badge.setAttribute('aria-label',label);badge.append(element('i'));badge.firstChild.dataset.lucide='layers';
                    list.setAttribute('role','list');list.setAttribute('aria-label','全部适配模型');list.append(element('small','','全部适配模型'));
                    for(const name of item.models){
                        const row=modelRow(name);
                        row.setAttribute('role','listitem');list.append(row);
                    }
                    list.popover='manual';models.append(badge,list);
                    function showModels(){
                        if(openMenu===models)return;
                        closeMenu();openMenu=models;models.open=true;list.showPopover();positionModelList();
                    }
                    badge.onpointerenter=e=>{if(e.pointerType!=='touch')showModels();};
                    badge.onpointerleave=()=>{if(openMenu===models && !badge.matches(':focus-visible'))closeMenu();};
                    badge.onfocus=showModels;
                    badge.onblur=()=>{if(openMenu===models)closeMenu();};
                    badge.onclick=event=>{event.preventDefault();showModels();};
                    cover.append(models);
                }
                if(!replace){const apply=button(action,()=>submit([item]),'plus');apply.disabled=!editable();menu.append(apply);}
                menu.append(button(favoriteLabel,()=>toggleFavorite(item),'star'));
                more.append(trigger,menu);(selector?cover:title).append(more);
            }
            grid.append(card);
        }
        selection();icons();
    }
    for(const value of ['mine','official','recent']){
        const b=button('',()=>{if(tab!==value){picked.clear();commercialOnly=false;if(value==='mine')model='';grid.scrollTop=0;}tab=value;draw();});b.dataset.tab=value;collections.append(b);
    }
    let lastFull;
    function resize(){
        const full=dialog.classList.contains('expanded');if(lastFull===full)return;
        if(compact){
            clearTimeout(fullSearchTimer);compact.cancelPending();
            if(filterPopup?.matches(':popover-open'))filterPopup.hidePopover();
            const tools=compact.bar.querySelector('.market-search-tools');
            if(lastFull!==undefined){
                const value=(full?compact.input:search).value;
                keyword=value.trim().toLowerCase();compact.input.value=search.value=value;picked.clear();
            }
            (full?head:tools).prepend(collections);
            compact.bar.hidden=full;head.hidden=filters.hidden=!full;
            if(full)search.focus();else if(keyword)compact.bar.querySelector('[aria-expanded=false][aria-label="搜索特效"]')?.click();
        }
        lastFull=full;draw();
    }
    const sizeObserver=new MutationObserver(resize);sizeObserver.observe(dialog,{attributes:true,attributeFilter:['class']});
    function searchNow(){clearTimeout(fullSearchTimer);setKeyword(search.value);}
    function scheduleSearch(){clearTimeout(fullSearchTimer);if(!composing)fullSearchTimer=setTimeout(searchNow,300);}
    search.oninput=e=>{if(selector){picked.clear();draw();}else if(!composing && !e.isComposing){clearSelection();scheduleSearch();}};tag.onchange=()=>{picked.clear();draw();};
    if(!selector){
        search.addEventListener('compositionstart',()=>{composing=true;clearTimeout(fullSearchTimer);});
        search.addEventListener('compositionend',()=>{composing=false;if(search.value.trim().toLowerCase()!==keyword){clearSelection();scheduleSearch();}});
        search.onkeydown=e=>{e.stopPropagation();if(e.isComposing || composing || e.keyCode===229)return;if(e.key==='Escape'){e.preventDefault();search.value='';searchNow();}else if(e.key==='Enter'){e.preventDefault();searchNow();}};
    }
    dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});dialog.onclose=()=>{endDrag();dragEvents.abort();sizeObserver.disconnect();compact?.cancelPending();clearTimeout(fullSearchTimer);dialog.remove();};
    document.body.append(dialog);if(selector)dialog.showModal();else dialog.show();resize();
    json('/static/data/smart-canvas-effects.json').then(rows=>{catalog=rows;}).catch(error=>{err.textContent=error.message;}).finally(()=>{catalogReady=true;if(dialog.open)draw();});
    return dialog;
}
