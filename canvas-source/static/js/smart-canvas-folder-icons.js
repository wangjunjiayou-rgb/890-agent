const choices=['cloud','soccer','car-1','people-id-card','coins','airplane','clapboard-wide','ticket','cookies','fire-2','maintenance','paint-brush',
    'colors','popcorn','studio-display','school','newspaper-2','camera-4','notebook','goblin-2','gamecontroller','brain-1','ghost-2','bag-2'];
function glyph(key){
    const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),use=document.createElementNS(ns,'use');
    svg.setAttribute('aria-hidden','true');use.setAttribute('href','/static/media/canvas-folders/icons.svg#'+key);svg.append(use);
    return svg;
}
export function folderArtwork(key){
    const art=document.createElement('span'),image=document.createElement('img');
    art.className='folder-artwork';art.setAttribute('aria-hidden','true');
    image.src='/static/media/canvas-folders/folder.png';image.alt='';image.draggable=false;art.append(image);
    if(choices.includes(key))art.append(glyph(key));
    return art;
}
export function folderIconMenu(menu,{element,button,icons,current,save,notify}){
    const trigger=button('更改图标',open,'chevron-right'),picker=element('div','folder-icon-picker'),preview=element('div','folder-icon-preview');
    trigger.setAttribute('role','menuitem');trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');
    picker.hidden=true;picker.setAttribute('role','group');picker.setAttribute('aria-label','图标选择');
    let busy=false,draft=current || '';
    const clear=button('清除',()=>apply('')),confirm=button('应用',()=>apply(draft),null,'folder-icon-apply');
    const grid=element('div','folder-icon-grid'),actions=element('div','folder-icon-actions');actions.append(clear,confirm);
    picker.append(preview,element('div','folder-icon-heading','图标选择'),grid,actions);
    function select(value){
        draft=value;preview.replaceChildren(folderArtwork(draft));clear.disabled=!current && !draft;
        for(const option of grid.children)option.setAttribute('aria-pressed',String(option.dataset.icon===draft));
    }
    for(const key of choices){
        const option=button('',()=>select(draft===key?'':key));option.dataset.icon=key;
        option.setAttribute('aria-label',key);option.append(glyph(key));grid.append(option);
    }
    select(draft);
    async function apply(value){
        if(busy)return;busy=true;picker.setAttribute('aria-busy','true');
        try{await save(value);}catch(error){notify(error);}finally{busy=false;picker.removeAttribute('aria-busy');}
    }
    function open(){
        picker.hidden=false;trigger.setAttribute('aria-expanded','true');
        const r=menu.getBoundingClientRect(),box=picker.getBoundingClientRect();
        picker.style.left=Math.max(6,Math.min(innerWidth-box.width-6,r.right+6+box.width<=innerWidth?r.right+6:r.left-box.width-6))+'px';
        picker.style.top=Math.max(6,Math.min(innerHeight-box.height-6,r.top))+'px';
    }
    trigger.onpointerenter=e=>{if(e.pointerType==='mouse')open();};
    menu.addEventListener('pointerover',e=>{
        if(e.pointerType==='mouse' && e.target.closest('[role="menuitem"]')?.parentElement===menu && !trigger.contains(e.target)){
            picker.hidden=true;trigger.setAttribute('aria-expanded','false');select(current || '');
        }
    });
    trigger.onkeydown=e=>{if(e.key==='ArrowRight'){e.preventDefault();open();(grid.querySelector('[aria-pressed=true]') || grid.firstElementChild).focus();}};
    picker.onkeydown=e=>{
        if(e.key==='Escape' || e.key==='ArrowLeft'){
            e.preventDefault();e.stopPropagation();picker.hidden=true;select(current || '');trigger.setAttribute('aria-expanded','false');trigger.focus();
        }
    };
    menu.append(trigger,picker);icons();return trigger;
}
