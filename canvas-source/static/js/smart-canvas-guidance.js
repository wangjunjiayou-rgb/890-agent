import {officialPalettes,paletteByName,personalPalettes,openPaletteEditor,openPaletteAction} from './smart-canvas-palette.js';
import {openCamera} from './smart-canvas-camera.js';
import {communityView,savedStyles,recordStyle,favoriteStyle} from './smart-canvas-community.js';
import {marketSearchToolbar} from './smart-canvas-market-toolbar.js';
export {cameraLabel,cameraSummary} from './smart-canvas-camera.js';
import directions from '../data/smart-canvas-directions.json' with {type:'json'};

export const guideSections = {
    style:{label:'风格',cards:directions.style.map(card=>({...card,group:'film'}))},
    palette:{label:'配色',cards:officialPalettes},composition:{label:'构图',cards:directions.composition},
    rhythm:{label:'节奏',cards:directions.rhythm},camera:{label:'相机'}
};
export function paletteColorsFor(name){return paletteByName(name)?.colors;}
// Existing projects stored only the display name. Resolve those covers without offering them as presets.
const retiredStyleCovers={'产品摄影':'product','自然纪实':'research','电影感':'emotion','东方奇幻':'palace','三维动画':'pet','分镜草图':'storyboard','超现实艺术':'design'};
const compositionAliases={'十字':'十字形','L形':'L 形','S形':'S 形','放射':'放射线'};
const compositionTabs=new WeakMap();
export function directionAsset(key,value,colors,id) {
    if(!value)return;
    const name=key==='composition'?(compositionAliases[value] || value):value;
    const card=key==='palette'?paletteByName(name,colors,id):guideSections[key]?.cards?.find(c=>c.name===name);
    if(!card && key==='style' && Object.hasOwn(retiredStyleCovers,name))return {image:'/static/images/chat-skills/'+retiredStyleCovers[name]+'.webp'};
    return card;
}
export function directionArtwork(card,cls,element){
    const source=card?.motion || card?.coverUrl || card?.image;
    if(source){
        const image=element('img',cls);image.src=source;image.alt='';image.draggable=false;return image;
    }
    const colors=element('span',cls+' guide-preview-swatches');
    for(const color of card?.colors || []){
        const swatch=element('span');swatch.style.backgroundColor=color;colors.append(swatch);
    }
    return colors;
}
export function bindGuidancePreviews(row,previews){
    if(!previews.size)return;
    const tip=document.createElement('div');
    tip.popover='manual';tip.setAttribute('role','tooltip');row.append(tip);
    let active,timer,listeners;
    function dismiss(){
        clearTimeout(timer);active=null;listeners?.abort();listeners=null;
        if(tip.matches(':popover-open'))tip.hidePopover();
    }
    function select(tile){
        const preview=previews.get(tile);
        if(!preview){dismiss();return;}
        if(active===tile)return;
        clearTimeout(timer);active=tile;
        function show(){
            if(!tile.isConnected){dismiss();return;}
            const rect=tile.getBoundingClientRect(),w=200,h=112.5;
            tip.style.left=Math.max(8,Math.min(innerWidth-w-8,rect.left+(rect.width-w)/2))+'px';
            tip.style.top=(rect.top>=h+16?rect.top-h-8:Math.max(8,Math.min(innerHeight-h-8,rect.bottom+8)))+'px';
            tip.className='guide-preview'+(preview.camera?' guide-camera-summary':'');
            tip.replaceChildren(preview.content());
            if(preview.camera)window.lucide?.createIcons({root:tip});
            tip.showPopover();
        }
        if(!listeners){
            listeners=new AbortController();
            for(const event of ['wheel','scroll','resize','pointerdown'])window.addEventListener(event,dismiss,{capture:true,passive:true,signal:listeners.signal});
            window.addEventListener('keydown',e=>{if(e.key==='Escape')dismiss();},{capture:true,signal:listeners.signal});
        }
        if(tip.matches(':popover-open'))show();else timer=setTimeout(show,60);
    }
    row.addEventListener('pointerover',e=>{
        if(e.pointerType==='touch')return;
        const tile=e.target.closest('.guide-control');
        if(tile && !tile.contains(e.relatedTarget))select(tile);
    });
    row.addEventListener('pointerleave',dismiss);
    row.addEventListener('focusin',e=>{if(e.target.matches('.guide-trigger:focus-visible'))select(e.target.closest('.guide-control'));});
    row.addEventListener('focusout',e=>{if(!row.contains(e.relatedTarget))dismiss();});
    tip.addEventListener('toggle',()=>{if(!tip.matches(':popover-open') && !tip.isConnected)dismiss();});
}
function preview(element,card,coverOnly=false) {
    if(card.colors) {
        const frame=element('span','guide-palette-cover'),sample=element('span','guide-palette');
        if(card.image){
            const img=element('img');img.src=card.image;img.alt='';img.loading='lazy';frame.append(img);
        }else frame.style.background='linear-gradient(120deg,'+card.colors.join(',')+')';
        for(const color of card.colors){const swatch=element('i');swatch.style.background=color;sample.append(swatch);}
        frame.append(sample);return frame;
    }
    if(card.image) {
        const img=element('img');
        img.src=coverOnly?(card.coverUrl || card.image):(card.localImage || card.motion || card.image);
        img.alt='';img.loading='lazy';return img;
    }
    const panel=element('span','guide-empty-cover'),icon=element('i');
    icon.dataset.lucide='film';panel.setAttribute('aria-hidden','true');panel.append(icon);return panel;
}

export function openDirection({key,initial,initialColors,initialId,save,element,button,icons,inGallery=false,expanded=false,modality,sourceNode,pickImage,uploadImage,applyCommunity}) {
    if(key==='camera')return openCamera({initial,save,element,button,icons});
    const {label,cards}=guideSections[key],film=key==='style';
    const cardTitle=card=>inGallery && key==='composition'
        ?card.name+(['框架','水平线'].includes(card.name)?'构图构图':'构图')
        :card.name;
    const dialog=element('dialog','guide-dialog'),head=element('div','guide-heading'),content=element('div','guide-body');
    if(inGallery)dialog.classList.add('preset-library','preset-gallery');
    dialog.classList.toggle('expanded',inGallery && expanded);
    const compact=()=>inGallery && !dialog.classList.contains('expanded');
    dialog.setAttribute('aria-label','选择'+(key==='style'?'影视风格':label));
    const palette=key==='palette',compositionSelector=key==='composition' && !inGallery,rhythmSelector=key==='rhythm' && !inGallery;
    dialog.classList.add('guide-'+key+'-dialog');
    const prior=palette?paletteByName(initial,initialColors,initialId):null;
    const cardValue=card=>(palette || card.id?.startsWith('lib:'))?(card.id || card.name):card.name;
    let value=palette?(prior && !prior.snapshot?cardValue(prior):undefined):key==='composition'?(compositionAliases[initial] || initial):initial;
    if(rhythmSelector)value=undefined;
    let group=film?(cards.find(c=>c.name===initial)?.group || 'film'):palette && prior?.id?'mine':'official';
    if(compositionSelector){
        value=undefined;
        group=compositionTabs.get(sourceNode) || 'official';
        dialog.setAttribute('closedby','any');
    }
    function closeButton(){
        const exit=button('',()=>dialog.close(),'x');
        exit.setAttribute('aria-label','关闭'+label);return exit;
    }
    let community,selectedCommunity,galleryIndex=0;
    const lifetime=new AbortController();
    dialog.addEventListener('close',()=>lifetime.abort(),{once:true});
    function applyCard(card){
        if(!card)return;
        if(save(card.name,palette?card.colors:undefined,card)===false)return;
        if(film)try{recordStyle({id:'film:'+card.name,name:card.name});}catch{}
        if(!inGallery || dialog.classList.contains('expanded'))dialog.close();
    }
    async function applySelection(){
        if(selectedCommunity){
            if(dialog.getAttribute('aria-busy')==='true')return;
            dialog.setAttribute('aria-busy','true');confirm.disabled=true;
            try{const url=await applyCommunity(selectedCommunity,lifetime.signal);try{recordStyle(selectedCommunity,url);}catch{}dialog.close();}
            catch(error){failure.textContent=error.message;}
            finally{dialog.removeAttribute('aria-busy');confirm.disabled=false;}
            return;
        }
        applyCard(cards.find(c=>cardValue(c)===value) || (palette?personalPalettes().find(card=>card.id===value):undefined));
    }
    const actions=element('div','guide-actions'),confirm=button(inGallery?'添加到画布':'确定',applySelection,inGallery?'square-plus':null,'preset-confirm');
    const failure=element('output','preset-error');actions.append(failure);
    const rhythmThumb=rhythmSelector?element('img','guide-rhythm-picked'):null;
    if(rhythmThumb)actions.append(rhythmThumb);
    const owner=localStorage.getItem('gpt_chat_browser_user');
    function storageName(key){return owner?key+'.'+owner:key;}
    function readList(storageKey) {
        try {const data=JSON.parse(localStorage.getItem(storageName(storageKey)));return Array.isArray(data)?data:[];}catch{return [];}
    }
    function writeList(storageKey,data){
        try {localStorage.setItem(storageName(storageKey),JSON.stringify(data));}catch{}
    }
    const recent=film?readList('smart-canvas-recent-film-style'):[];
    const dismissSelection=inGallery?closeButton():button('取消',()=>dialog.close());
    actions.append(dismissSelection,confirm);
    {
        const favoriteKey='smart-canvas-favorites-'+key;
        const favorites=new Set(readList(favoriteKey)),tabs=new Map();
        let narrow,keyword='',drawerSelection,compactGallery=false;
        const narrowTabs=new Map();
        if(inGallery && palette && !initial && (personalPalettes().length || favorites.size))group='mine';
        const offersCommunity=film && (inGallery || modality==='image') && applyCommunity;
        const groups=film?[['mine','我的风格'],['film','影视风格'],...(offersCommunity?[['plaza','Lib 风格']]:[]),['recent','最近使用']]:[['mine','我的'+label],['official','官方'+label]];
        function selectGroup(id){
            if(compositionSelector){
                if(group===id)return;
                value=undefined;
                if(sourceNode)compositionTabs.set(sourceNode,id);
            }
            if(inGallery){value=drawerSelection=undefined;galleryIndex=0;}
            group=id;refresh();
        }
        for(const [id,title] of groups){
            const tab=button(title,()=>selectGroup(id));tabs.set(id,tab);head.append(tab);
        }
        head.append(closeButton());
        const search=element('input');search.type=rhythmSelector?'text':'search';search.placeholder='搜索'+label;search.setAttribute('aria-label',search.placeholder);
        if(rhythmSelector)search.setAttribute('role','searchbox');
        const submittedSearch=compositionSelector || rhythmSelector;
        const filters=element('div','guide-filters'),grid=element('div','guide-grid'),searchBox=element(submittedSearch?'form':'label','guide-search');
        const searchIcon=element('i');searchIcon.dataset.lucide='search';searchIcon.setAttribute('aria-hidden','true');
        searchBox.append(searchIcon,search);filters.append(searchBox);
        let shiftFilm,draggingFilm,suppressFilmClick=false;
        if((film || rhythmSelector) && !inGallery){
            const moveCover=offset=>grid.style.setProperty('--film-drag',offset+'px');
            let total=0,last=0,previousDelta=0,steppedDirection=0,settleTimer;
            function settleWheel(){
                clearTimeout(settleTimer);settleTimer=undefined;total=0;
                grid.classList.remove('dragging-film');moveCover(0);
            }
            lifetime.signal.addEventListener('abort',()=>clearTimeout(settleTimer),{once:true});
            grid.addEventListener('pointerdown',event=>{
                suppressFilmClick=false;
                if(shiftFilm && event.pointerType==='mouse' && event.button===0 && !event.target.closest('.guide-pager,.guide-star')){
                    if(settleTimer)settleWheel();
                    draggingFilm={x:event.clientX,id:event.pointerId,active:false};
                }
            });
            grid.addEventListener('dragstart',event=>{if(draggingFilm)event.preventDefault();});
            grid.addEventListener('pointermove',event=>{
                if(draggingFilm?.id!==event.pointerId)return;
                const distance=event.clientX-draggingFilm.x;
                if(!draggingFilm.active){
                    if(Math.abs(distance)<4)return;
                    draggingFilm.active=true;grid.setPointerCapture(event.pointerId);grid.classList.add('dragging-film');
                }
                event.preventDefault();moveCover(distance);
            });
            function finishDrag(event){
                if(draggingFilm?.id!==event.pointerId)return;
                const distance=event.clientX-draggingFilm.x;
                suppressFilmClick=draggingFilm.active;draggingFilm=null;
                if(grid.hasPointerCapture(event.pointerId))grid.releasePointerCapture(event.pointerId);
                grid.classList.remove('dragging-film');moveCover(0);
                if(suppressFilmClick && event.type==='pointerup' && Math.abs(distance)>80)shiftFilm?.(-Math.sign(distance));
            }
            grid.addEventListener('pointerup',finishDrag);
            grid.addEventListener('pointercancel',finishDrag);
            grid.addEventListener('click',event=>{
                if(suppressFilmClick){suppressFilmClick=false;event.preventDefault();event.stopPropagation();}
            },true);
            grid.addEventListener('wheel',event=>{
                const dx=event.deltaX,amount=Math.abs(dx);
                if(!shiftFilm || draggingFilm || amount<1 || amount<Math.abs(event.deltaY))return;
                event.preventDefault();
                const now=performance.now(),direction=Math.sign(dx);
                const nextGesture=now-last>45 || (amount>8 && amount>1.5*previousDelta) || direction!==steppedDirection;
                last=now;previousDelta=amount;
                if(steppedDirection && !nextGesture)return;
                steppedDirection=0;
                total+=dx;
                if(Math.abs(total)>24){
                    shiftFilm(Math.sign(total));steppedDirection=direction;settleWheel();return;
                }
                grid.classList.add('dragging-film');moveCover(-total);
                clearTimeout(settleTimer);settleTimer=setTimeout(settleWheel,180);
            },{passive:false});
        }
        function editPalette(card){
            const editing=card?.id?card:null;
            openPaletteEditor({element,button,icons,pickImage,uploadImage,editing,forking:editing?null:card,onSaved:()=>{
                if(!editing){group='mine';value=undefined;search.value='';}
                refresh();
            }});
        }
        const create=palette?button('创建配色',()=>editPalette(),'plus','guide-create'):null;
        if(create)filters.append(create);
        let gallery=film || key==='rhythm';
        const rhythmShelf=inGallery && key==='rhythm';
        const viewRhythm=rhythmShelf?button('查看节奏',()=>showDetail(cards.find(card=>card.name===value))):null;
        if(rhythmShelf)confirm.before(viewRhythm);
        let chooser;
        if(gallery){
            chooser=element('div','guide-layout');
            const menu=element('div','guide-layout-menu');
            const layout=button('',()=>toggle(menu.hidden),'layout-grid');
            layout.setAttribute('aria-label','视图');layout.setAttribute('aria-haspopup','menu');
            menu.setAttribute('role','menu');
            function toggle(open){
                menu.hidden=!open;layout.setAttribute('aria-expanded',String(open));
                [...menu.children].forEach((b,i)=>b.setAttribute('aria-checked',String(i===((compact()?compactGallery:gallery)?0:1))));
            }
            for(const [title,mode,glyph] of [['画廊',true,'gallery-horizontal'],['宫格',false,'layout-grid']]){
                const entry=button(title,()=>{if(compact())compactGallery=mode;else gallery=mode;galleryIndex=0;toggle(false);refresh();},glyph);
                entry.setAttribute('role','menuitemradio');menu.append(entry);
            }
            toggle(false);chooser.append(layout,menu);filters.append(chooser);
            dialog.addEventListener('pointerdown',e=>{if(!chooser.contains(e.target))toggle(false);});
            dialog.addEventListener('keydown',e=>{if(e.key==='Escape' && !menu.hidden){e.preventDefault();e.stopPropagation();toggle(false);layout.focus();}});
        }
        if(inGallery){
            const choices=element('div','guide-market-tabs');
            for(const [id,title] of groups.filter(([id])=>id!=='recent')){
                const tab=button(id==='mine'?'我的':title,()=>selectGroup(id));choices.append(tab);narrowTabs.set(id,tab);
            }
            const expand=button('展开',toggleSize,'maximize-2','market-expand');
            expand.setAttribute('aria-label','展开窗口');
            const collapse=button('',toggleSize,'minimize-2');collapse.setAttribute('aria-label','收起窗口');collapse.title='收起窗口';
            head.lastChild.before(collapse);
            function toggleSize(){
                if(compact()){drawerSelection=value;value=undefined;gallery=film || key==='rhythm';}
                else value=drawerSelection;
                dialog.classList.toggle('expanded');galleryIndex=0;keyword=search.value='';narrow.cancelPending();
                refresh();content.scrollTop=0;(compact()?expand:search).focus();
            }
            narrow=marketSearchToolbar({element,button},{tabs:choices,label:'搜索'+label,actions:[...(rhythmShelf?[chooser]:[]),expand],submitOnEnter:true,
                onInput(){value=undefined;actions.hidden=true;for(const pick of grid.querySelectorAll('[aria-pressed=true].guide-choice'))pick.setAttribute('aria-pressed','false');},
                onSearch(term){keyword=term;value=undefined;galleryIndex=0;refresh();content.scrollTop=0;}});
            dialog.append(narrow.bar);
            dialog.addEventListener('close',()=>narrow.cancelPending(),{once:true});
        }
        function showDetail(card){
            if(!card)return;
            const detail=element('dialog','guide-detail'),top=element('div','guide-heading'),footer=element('div','guide-actions');
            detail.setAttribute('aria-label',card.name);
            const close=button('',()=>detail.close(),'x');close.setAttribute('aria-label','关闭详情');
            top.append(element('strong','',card.name),close);
            const image=element('img');image.src=rhythmShelf?(card.coverUrl || card.image):(card.motion || card.image);image.alt=card.name;
            const art=element('div','guide-detail-art'),side=element('div','guide-detail-side');
            art.style.setProperty('--poster','url("'+card.image+'")');art.append(image);
            function updateStar(){star.setAttribute('aria-label',favorites.has(card.name)?'取消收藏':'收藏');star.title=star.getAttribute('aria-label');star.setAttribute('aria-pressed',String(favorites.has(card.name)));}
            const star=button('',()=>{
                if(favorites.has(card.name))favorites.delete(card.name);else favorites.add(card.name);
                writeList(favoriteKey,[...favorites]);updateStar();refresh();
            },'star');
            updateStar();
            footer.append(star,button(inGallery?'添加到画布':'确定',()=>{detail.close();applyCard(card);},null,'preset-confirm'));
            side.append(top);
            if(card.description)side.append(element('p','',card.description));
            side.append(footer);detail.append(art,side);document.body.append(detail);detail.addEventListener('close',()=>detail.remove(),{once:true});
            detail.showModal();icons();
        }
        function refresh() {
            shiftFilm=null;grid.classList.remove('film-selector-gallery');
            const small=compact(),narrowPalette=small && palette,viewGroup=small && group==='recent'?'film':group;
            if(narrow){
                narrow.bar.hidden=!small;head.hidden=small;
                if(rhythmShelf){const container=small?narrow.bar.querySelector('.market-search-tools'):filters;if(chooser.parentNode!==container){if(small)container.lastChild.before(chooser);else container.append(chooser);}}
                for(const [id,tab] of narrowTabs)tab.setAttribute('aria-pressed',String(viewGroup===id));
            }
            if(create)create.hidden=narrowPalette;
            if(palette)tabs.get('mine').textContent=narrowPalette?'我的':'我的配色';
            for(const [id,tab] of tabs)tab.setAttribute('aria-pressed',String(group===id));
            if(community){community.dispose();community.view.remove();community=null;}
            selectedCommunity=null;failure.textContent='';
            const plaza=viewGroup==='plaza';
            dialog.classList.toggle('guide-plaza-active',plaza);
            actions.hidden=grid.hidden=plaza;filters.hidden=plaza || small;
            if(plaza){
                community=communityView({element,button,icons,dialog,apply:applyCommunity,modality});
                content.append(community.view);icons();return;
            }
            grid.replaceChildren();
            const mine=palette?personalPalettes():[];
            const history=film && viewGroup==='recent'?savedStyles('recent'):[];
            const recentOrder=[...new Set([...history.map(c=>c.id),...recent.map(n=>'film:'+n)])];
            const visibleCommunity=offersCommunity && ['mine','recent'].includes(viewGroup)?(viewGroup==='mine'?savedStyles('mine'):history).filter(c=>c.id.startsWith('lib:')):[];
            const needle=(small || submittedSearch?keyword:search.value).trim().toLowerCase();
            const matching=[...cards,...mine,...visibleCommunity].filter(card=>(visibleCommunity.includes(card) || (viewGroup==='mine'?favorites.has(card.name) || mine.includes(card):viewGroup==='recent'?recentOrder.includes('film:'+card.name):viewGroup==='official'?!mine.includes(card):viewGroup===card.group))
                && cardTitle(card).toLowerCase().includes(needle));
            if(viewGroup==='recent')matching.sort((a,b)=>recentOrder.indexOf(a.id || 'film:'+a.name)-recentOrder.indexOf(b.id || 'film:'+b.name));
            if(!inGallery && gallery && matching.length && !matching.some(card=>cardValue(card)===value))value=cardValue(matching[0]);
            selectedCommunity=visibleCommunity.find(card=>card.id===value);
            const carousel=small?rhythmShelf && compactGallery:gallery && !(inGallery && film && viewGroup!=='film');
            const center=matching.findIndex(card=>cardValue(card)===value);
            if((rhythmSelector || film && !inGallery && viewGroup==='film') && carousel && matching.length){
                grid.classList.add('film-selector-gallery');
                shiftFilm=delta=>{
                    const next=matching[Math.max(0,Math.min(matching.length-1,center+delta))];
                    if(next && cardValue(next)!==value){value=cardValue(next);refresh();}
                };
            }
            if(inGallery && !small && carousel && matching.length){
                galleryIndex=Math.max(0,matching.findIndex(card=>cardValue(card)===value));
                value=cardValue(matching[galleryIndex]);
            }
            if(viewRhythm){
                viewRhythm.hidden=small || !carousel;dismissSelection.hidden=!small && carousel;
            }
            grid.classList.toggle('guide-gallery',carousel);
            const sharedStars=new Set(visibleCommunity.length?savedStyles('mine').map(c=>c.id):[]);
            const shown=shiftFilm?matching.slice(Math.max(0,center-2),center+3):carousel && inGallery?matching.slice(Math.min(galleryIndex,Math.max(0,matching.length-1))).slice(0,1):carousel?matching.filter(card=>cardValue(card)===value):matching;
            if(narrowPalette && group==='mine'){
                const tile=button('',()=>editPalette(),null,'palette-gallery-create');tile.setAttribute('aria-label','新建配色');
                const art=element('span','palette-create-art'),plus=element('img');plus.src='/static/images/canvas-directions/palette-create.webp';plus.alt='';plus.draggable=false;art.append(plus);
                tile.append(art,element('span','','新建配色'));grid.append(tile);
            }
            for(const card of shown){
                const row=element('div','guide-card');
                const offset=matching.indexOf(card)-center;
                if(shiftFilm){
                    row.style.setProperty('--offset',offset);
                    row.dataset.distance=Math.abs(offset);
                    if(rhythmSelector){
                        const distance=569/2+108+347/2+(Math.abs(offset)-1)*(347+108);
                        row.style.setProperty('--rhythm-offset',Math.sign(offset)*distance/569*100+'%');
                    }
                }
                const pick=button('',()=>{
                    if(shiftFilm){if(offset)shiftFilm(offset);else showDetail(card);return;}
                    const deselect=inGallery && value===cardValue(card);
                    if(rhythmShelf && !small && carousel && deselect){showDetail(card);return;}
                    if(rhythmShelf && !carousel)galleryIndex=matching.indexOf(card);
                    value=deselect?undefined:cardValue(card);selectedCommunity=!deselect && visibleCommunity.includes(card)?card:null;
                    if(rhythmSelector){refresh();return;}
                    for(const peer of grid.querySelectorAll('.guide-choice'))peer.setAttribute('aria-pressed',String(!deselect && peer===pick));
                    confirm.disabled=deselect;if(inGallery)actions.hidden=deselect;
                },null,'guide-choice');
                pick.setAttribute('aria-pressed',String(cardValue(card)===value));
                pick.setAttribute('aria-label',cardTitle(card));
                if(rhythmSelector && shiftFilm && Math.abs(offset)>1)pick.tabIndex=-1;
                pick.append(preview(element,card,rhythmShelf),element('span','',cardTitle(card)));
                const shared=visibleCommunity.includes(card),favoriteId=palette?cardValue(card):card.name,starred=shared?sharedStars.has(card.id):favorites.has(favoriteId);
                const star=button('',()=>{
                    if(shared)favoriteStyle(card,!starred);
                    else{
                        if(starred)favorites.delete(favoriteId);else favorites.add(favoriteId);
                        writeList(favoriteKey,[...favorites]);
                    }
                    refresh();
                },'star','guide-star');
                star.title=(starred?'取消收藏':'收藏')+' · '+cardTitle(card);star.setAttribute('aria-label',star.title);star.setAttribute('aria-pressed',String(starred));
                row.append(pick);if(!mine.includes(card) || palette)row.append(star);
                if((inGallery || palette) && !shared){
                    const more=button('',()=>{options.togglePopover();},'ellipsis','gallery-card-more');
                    more.title='更多';more.setAttribute('aria-label','更多');more.setAttribute('aria-haspopup','menu');
                    const options=element('div','gallery-card-options');options.popover='auto';options.setAttribute('role','menu');
                    if(rhythmShelf && dialog.classList.contains('expanded')){
                        const detail=button('查看节奏',()=>{options.hidePopover();showDetail(card);},'eye');
                        detail.setAttribute('role','menuitem');options.append(detail);
                    }
                    const addLabel=palette?(narrowPalette?'添加到画布':inGallery?'添加至画布':'确定'):'添加到画布';
                    const add=button(addLabel,()=>{options.hidePopover();applyCard(card);},'square-plus');
                    add.setAttribute('role','menuitem');options.append(add);
                    if(palette){
                        const edit=button('编辑配色',()=>{options.hidePopover();editPalette(card);},'pencil');edit.setAttribute('role','menuitem');options.append(edit);
                    }
                    if(!mine.includes(card) || palette){
                        const favorite=button(starred?'取消收藏':'收藏',()=>{options.hidePopover();star.click();},'star');
                        favorite.setAttribute('role','menuitem');options.append(favorite);
                    }
                    if(palette && mine.includes(card)){
                        for(const title of narrowPalette?['删除']:['重命名','删除']){
                            const rename=title==='重命名',action=button(title,()=>{
                                options.hidePopover();openPaletteAction({card,rename,element,button,onSaved:()=>{
                                    if(!rename){
                                        if(value===card.id)value=undefined;
                                        favorites.delete(card.id);writeList(favoriteKey,[...favorites]);
                                    }
                                    refresh();
                                }});
                            },rename?'pencil':'trash-2');
                            action.setAttribute('role','menuitem');if(!rename)action.classList.add('palette-delete-item');options.append(action);
                        }
                    }
                    options.addEventListener('beforetoggle',event=>{
                        const open=event.newState==='open';more.setAttribute('aria-expanded',String(open));
                        if(open){const r=more.getBoundingClientRect();options.style.left=Math.max(4,r.right-180)+'px';options.style.top=Math.min(r.bottom+4,innerHeight-(options.children.length*38+10))+'px';}
                    });
                    options.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();options.hidePopover();more.focus();}});
                    row.append(more,options);
                }
                if(!shiftFilm && (card.group==='film' || (key==='rhythm' && !inGallery)) && card.image){
                    const view=button('查看'+label,()=>showDetail(card),null,'guide-view');
                    view.setAttribute('aria-label','查看'+label+'：'+card.name);row.append(view);
                }
                grid.append(row);
            }
            if(carousel && (matching.length>1 || rhythmSelector && matching.length)){
                function pager(delta,title,glyph) {
                    const b=button('',()=>{
                        if(inGallery){
                            galleryIndex=Math.max(0,Math.min(galleryIndex+delta,matching.length-1));
                            if(!small)value=cardValue(matching[galleryIndex]);
                        }
                        else if(shiftFilm){shiftFilm(delta);return;}
                        else{const index=matching.findIndex(card=>cardValue(card)===value);value=cardValue(matching[(index+delta+matching.length)%matching.length]);}
                        refresh();
                    },glyph,'guide-pager');
                    if(inGallery)b.disabled=delta<0?galleryIndex<=0:galleryIndex>=matching.length-1;
                    b.title=title;b.setAttribute('aria-label',title);return b;
                }
                grid.prepend(pager(-1,'上一个','chevron-left'));grid.append(pager(1,'下一个','chevron-right'));
            }
            if(!grid.childElementCount)grid.append(element('p','preset-empty',needle?'没有匹配项':viewGroup==='recent'?'暂无使用记录':'暂无收藏'));
            if(rhythmThumb){
                const card=matching.find(card=>cardValue(card)===value);
                rhythmThumb.hidden=!card;
                if(card){rhythmThumb.src=card.coverUrl || card.image;rhythmThumb.alt=card.name;}
            }
            confirm.disabled=compositionSelector?!value:!matching.some(card=>cardValue(card)===value);if(inGallery)actions.hidden=confirm.disabled;icons();
        }
        if(submittedSearch){
            const submit=element('button');submit.type='submit';submit.setAttribute('aria-label','搜索');
            searchIcon.replaceWith(submit);submit.append(searchIcon);
            const clear=button('',()=>{search.value=keyword='';clear.hidden=true;refresh();search.focus();},'x');
            clear.setAttribute('aria-label','清除搜索');clear.hidden=true;searchBox.append(clear);
            search.oninput=()=>{
                clear.hidden=!search.value;
                if(!search.value.trim()){keyword='';refresh();}
            };
            searchBox.onsubmit=event=>{event.preventDefault();keyword=search.value.trim().slice(0,100);refresh();};
        }else search.oninput=refresh;
        content.append(filters,grid);refresh();
    }
    dialog.append(head,content,actions);document.body.append(dialog);
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    if(inGallery){
        const shade=element('div','guidance-gallery-shade');shade.setAttribute('aria-hidden','true');
        dialog.before(shade);shade.onclick=()=>dialog.close();
        dialog.addEventListener('close',()=>shade.remove(),{once:true});
        dialog.setAttribute('aria-label','素材广场');dialog.show();
    }else dialog.showModal();
    if(!compact() && !compositionSelector)dialog.querySelector('.guide-search input')?.focus();icons();return dialog;
}
