import {sourceGlyph} from './smart-canvas-feature-browser.js';

const defaults=['angle','grid','layers','panorama',null];
export const resultToolItems={
    angle:['多角度','orbit'],grid:['宫格切分','grid-3x3'],layers:['图层分离','layers'],
    panorama:['720度全景图','view'],portraitMenu:['人像质感调节','scan-face'],extend:['扩图','expand'],
    gridMenu:['九宫格','grid-3x3'],relight:['打光','sun'],cutout:['抠图','scissors'],erase:['擦除','eraser'],
    redraw:['重绘','brush'],crop:['裁剪','crop'],reverse:['提示词反推','scan-text']
};
const imageTools={items:resultToolItems,defaults,pref:'smart-canvas:image-toolbar-slots'};
export function toolSlots(config=imageTools){
    try{const stored=JSON.parse(localStorage.getItem(config.pref));
        const values=config===imageTools && Array.isArray(stored)?stored.map(id=>id==='upscale'?null:id):stored;
        if(Array.isArray(values) && values.length===config.defaults.length){
            const filled=config===imageTools?values.filter(id=>id!==null):values;
            if(filled.length>=2 && new Set(filled).size===filled.length && filled.every(id=>Object.hasOwn(config.items,id)))return values;
        }
    }catch{/* Use the default slots if local browser preferences are unavailable. */}
    return [...config.defaults];
}
export function customizeTools({element,button,render,icons,imageItems,returnFocus},config=imageTools){
    if(config===imageTools)return customizeImageTools({element,button,render,icons,imageItems,returnFocus});
    let slots=toolSlots(config),current=0;
    const dialog=element('dialog','tool-customization'),head=element('header'),row=element('div','tool-slots');
    const search=element('input'),list=element('div','tool-candidates'),actions=element('div','custom-toolbar-actions');
    dialog.setAttribute('aria-label','自定义工具栏');head.append(element('strong','','自定义工具栏'),button('关闭',()=>dialog.close()));
    search.type='search';search.placeholder='搜索工具';search.setAttribute('aria-label','搜索工具');
    function reorder(from,to){if(from<0 || to<0 || to>=slots.length || from>=slots.length)return;
        slots.splice(to,0,slots.splice(from,1)[0]);current=to;draw();row.children[to].focus();}
    function draw(){
        row.replaceChildren();
        slots.forEach((id,i)=>{
            const [name,glyph]=config.items[id],item=button(name,()=>{current=i;draw();row.children[i].focus();},glyph);
            item.setAttribute('aria-label','位置 '+(i+1)+' · '+name);item.setAttribute('aria-pressed',i===current);item.draggable=true;
            item.ondragstart=e=>e.dataTransfer.setData('text/x-result-tool',id);
            item.ondragover=e=>e.preventDefault();item.ondrop=e=>{e.preventDefault();reorder(slots.indexOf(e.dataTransfer.getData('text/x-result-tool')),i);};
            item.onkeydown=e=>{if(e.altKey && ['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();reorder(i,i+(e.key==='ArrowLeft'?-1:1));}};
            row.append(item);
        });
        list.replaceChildren();
        for(const [id,[name,glyph]] of Object.entries(config.items)){
            if(!name.includes(search.value.trim()))continue;
            const pick=button(name,()=>{slots[current]=id;draw();},glyph);pick.disabled=slots.includes(id);list.append(pick);
        }
        icons();
    }
    search.oninput=draw;
    actions.append(button('恢复默认',()=>{slots=[...config.defaults];current=0;draw();}),button('取消',()=>dialog.close()),
        button('确定',()=>{localStorage.setItem(config.pref,JSON.stringify(slots));dialog.close();render();},null,'apply'));
    dialog.append(head,row,search,list,actions);dialog.onclose=()=>dialog.remove();document.body.append(dialog);dialog.showModal();draw();row.firstChild.focus();
}

function customizeImageTools({element,button,render,icons,imageItems,returnFocus}){
    let slots=toolSlots(),current=-1,pointerDismiss=false;
    const d=element('dialog','tool-customization image-tool-customization'),head=element('header'),heading=element('div'),preview=element('div','image-tool-preview'),row=element('div','image-tool-slots');
    const picker=element('div','image-tool-picker'),search=element('input'),options=element('div','image-tool-options');
    const hint=element('div','image-tool-scroll-hint'),list=element('div','image-tool-options-wrap'),searchRow=element('div','image-tool-search');
    const minimum=element('p','image-tool-minimum'),foot=element('footer','custom-toolbar-actions');
    minimum.setAttribute('role','alert');hint.setAttribute('aria-hidden','true');preview.append(row);list.append(options,hint);
    const fixed={replace:['元素编辑','wand-sparkles'],rotate:['旋转','rotate-cw'],mark:['标注','pencil'],download:['下载','download'],preview:['预览','maximize-2']};
    const ids={slices:'grid','portrait-options':'portraitMenu',presets:'gridMenu'};
    const catalog=imageItems.map(item=>{
        const key=item.id.slice(6),id=ids[key] || key,[label]=(resultToolItems[id] || fixed[id]);
        return {id,label,icon:item.sourceIcon,terms:[label,item.label,...(item.children || []).map(child=>child.label)]};
    });
    for(const id of ['download','preview']){const [label]=fixed[id];catalog.push({id,label,terms:[label]});}
    d.setAttribute('closedby','any');d.setAttribute('aria-label','自定义工具栏');heading.append(element('strong','','自定义工具栏'),element('p','','选择你希望展示在工具栏上的工具，拖动调整顺序'));
    const close=button('',()=>d.close(),'x');close.setAttribute('aria-label','关闭');head.append(heading,close);
    search.type='search';search.placeholder='搜索功能';search.setAttribute('aria-label','搜索功能');
    const magnifier=element('i');magnifier.dataset.lucide='search';searchRow.append(magnifier,search);
    picker.popover='manual';picker.setAttribute('role','dialog');picker.setAttribute('aria-label','选择工具');picker.append(searchRow,list);
    const reset=button('恢复默认',()=>{slots=[...defaults];dismiss();draw();},'rotate-ccw');
    const save=button('保存',()=>{
        if(slots.filter(Boolean).length<2)return;
        try{
            if(slots.every((id,i)=>id===defaults[i]))localStorage.removeItem(imageTools.pref);
            else localStorage.setItem(imageTools.pref,JSON.stringify(slots));
        }catch{minimum.textContent='保存失败，请重试';minimum.hidden=false;return;}
        d.close('saved');render();
    },null,'apply');
    function dismiss(){if(picker.matches(':popover-open'))picker.hidePopover();current=-1;}
    function move(from,to){if(to<0 || to>=slots.length || from<0 || from===to)return;dismiss();slots.splice(to,0,slots.splice(from,1)[0]);draw();row.children[to].querySelector('.slot-grip').focus();}
    function scrollHint(){hint.hidden=options.scrollTop+options.clientHeight>=options.scrollHeight-1;}
    function positionPicker(){
        if(current<0 || !picker.matches(':popover-open'))return;
        const r=row.children[current].querySelector('.slot-choice').getBoundingClientRect(),h=picker.offsetHeight;
        const below=innerHeight-r.bottom-8,above=r.top-8,top=below>=h || below>=above?r.bottom+8:r.top-h-8;
        picker.style.left=Math.max(6,Math.min(r.left,innerWidth-picker.offsetWidth-6))+'px';
        picker.style.top=Math.max(6,Math.min(top,innerHeight-h-6))+'px';
    }
    function choices(){
        options.replaceChildren();
        const query=search.value.trim().toLocaleLowerCase();
        for(const {id,label,icon,terms} of catalog){
            if(!terms.some(term=>term.toLocaleLowerCase().includes(query)))continue;
            const b=button('',()=>{const i=current;slots[i]=id;dismiss();draw();row.children[i].querySelector('.slot-choice').focus();},icon?sourceGlyph(icon):fixed[id][1]);
            b.append(element('span','',label));
            if(slots[current]===id){
                const check=element('i','slot-current-check');check.dataset.lucide='check';check.setAttribute('aria-hidden','true');b.append(check);
            }
            b.disabled=id in fixed || slots.includes(id);options.append(b);
        }
        if(!options.children.length)options.append(element('p','','未找到相关功能'));options.scrollTop=0;icons();scrollHint();positionPicker();
    }
    function show(i,trigger){
        if(current===i && picker.matches(':popover-open')){dismiss();return;}
        const alreadyOpen=picker.matches(':popover-open');current=i;search.value='';choices();
        if(!alreadyOpen)picker.showPopover({source:trigger});scrollHint();
        for(const entry of row.querySelectorAll('.slot-choice'))entry.setAttribute('aria-expanded',String(entry===trigger));
        positionPicker();search.focus();
    }
    function draw(){
        row.replaceChildren();
        slots.forEach((id,i)=>{
            const item=catalog.find(item=>item.id===id),label=item?.label || '添加',cell=element('div','image-tool-slot'),pick=button('',()=>show(i,pick),item?sourceGlyph(item.icon):'plus','slot-choice');
            pick.append(element('span','',label));
            pick.setAttribute('aria-label','第'+(i+1)+'个槽位：'+label);pick.setAttribute('aria-haspopup','dialog');pick.setAttribute('aria-expanded','false');cell.append(pick);
            if(id){
                const grip=button('',()=>show(i,pick),'arrow-left-right','slot-grip'),remove=button('',()=>{dismiss();slots[i]=null;draw();row.children[i].firstChild.focus();},'x','slot-remove');
                grip.setAttribute('aria-label','拖动调整'+label+'的位置');remove.setAttribute('aria-label','移除'+label);
                cell.dataset.draggable='true';cell.onpointerdown=e=>{if(e.target.closest('.slot-remove') || e.button!==0 || !e.isPrimary)return;trackSlot(e,cell,i);};
                cell.onkeydown=e=>{if((e.target===grip || e.altKey) && ['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();e.stopPropagation();move(i,i+(e.key==='ArrowLeft'?-1:1));}};
                cell.append(grip,remove);
            }
            row.append(cell);
        });
        minimum.textContent='请至少设置2个功能';minimum.hidden=slots.filter(Boolean).length>=2;save.disabled=!minimum.hidden;icons();
    }
    picker.addEventListener('toggle',()=>{if(!picker.matches(':popover-open')){current=-1;row.querySelector('[aria-expanded=true]')?.setAttribute('aria-expanded','false');}});
    d.addEventListener('pointerdown',e=>{
        pointerDismiss=true;
        if(!picker.contains(e.target) && !e.target.closest('.slot-choice,.slot-grip'))dismiss();
    });
    let cancelDrag=null;
    function trackSlot(start,cell,from){
        const cells=Array.from(row.children),rects=cells.map(el=>el.getBoundingClientRect()),r=rects[from];
        let overlay=null,to=from;
        const events=new AbortController(),on=(type,fn)=>window.addEventListener(type,fn,{signal:events.signal});
        function end(commit){
            events.abort();cancelDrag=null;
            if(!overlay)return;
            overlay.remove();cell.classList.remove('sorting');for(const el of cells)el.style.removeProperty('transform');
            if(commit && to!==from)move(from,to);
        }
        cancelDrag=()=>end(false);
        on('pointermove',e=>{
            if(e.pointerId!==start.pointerId)return;
            const dx=e.clientX-start.clientX,dy=e.clientY-start.clientY;
            if(!overlay){
                if(Math.hypot(dx,dy)<3)return;
                dismiss();overlay=cell.querySelector('.slot-choice').cloneNode(true);overlay.removeAttribute('aria-label');overlay.removeAttribute('aria-expanded');
                overlay.className='image-tool-drag';overlay.setAttribute('aria-hidden','true');overlay.tabIndex=-1;overlay.inert=true;d.append(overlay);
                Object.assign(overlay.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px'});cell.classList.add('sorting');
                cell.setPointerCapture(e.pointerId);
            }
            overlay.style.transform='translate('+dx+'px,'+dy+'px)';
            const center=r.left+r.width/2+dx;
            to=rects.reduce((closest,rect,i)=>Math.abs(center-rect.left-rect.width/2)<Math.abs(center-rects[closest].left-rects[closest].width/2)?i:closest,from);
            cells.forEach((el,i)=>{
                const next=i>from && i<=to?i-1:i<from && i>=to?i+1:i;
                el.style.transform='translateX('+(rects[next].left-rects[i].left)+'px)';
            });
        });
        on('pointerup',e=>{if(e.pointerId===start.pointerId)end(true);});
        on('pointercancel',e=>{if(e.pointerId===start.pointerId)end(false);});
        on('blur',()=>end(false));
    }
    d.addEventListener('keydown',e=>{
        pointerDismiss=false;
        e.stopPropagation();
        if(e.key!=='Escape')return;
        if(cancelDrag){e.preventDefault();cancelDrag();}
        else if(picker.matches(':popover-open')){
            e.preventDefault();const cell=row.children[current];dismiss();cell?.querySelector('.slot-choice').focus();
        }
    });
    d.addEventListener('cancel',e=>{if(cancelDrag){e.preventDefault();cancelDrag();}});
    options.onscroll=scrollHint;search.oninput=choices;
    foot.append(reset,button('取消',()=>d.close()),save);d.append(head,preview,minimum,foot,picker);document.body.append(d);draw();
    const layout=new ResizeObserver(positionPicker);layout.observe(d);layout.observe(picker);preview.onscroll=positionPicker;window.addEventListener('resize',positionPicker);
    d.onclose=()=>{
        dismiss();cancelDrag?.();layout.disconnect();window.removeEventListener('resize',positionPicker);d.remove();
        if(!pointerDismiss || d.returnValue==='saved')returnFocus?.();
    };d.showModal();
}
