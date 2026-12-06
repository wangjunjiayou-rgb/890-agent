const sizes=[320,420,540];
export function sidebarDragImage(event,source){
    if(!source || (source instanceof HTMLImageElement && (!source.complete || !source.naturalWidth)))return;
    const rect=source.getBoundingClientRect(),width=Math.round(rect.width),height=Math.round(rect.height);
    if(!width || !height)return;
    const style=getComputedStyle(source),wrapper=document.createElement('div'),image=source.cloneNode(true);
    image.removeAttribute('class');image.removeAttribute('id');
    Object.assign(image.style,{display:'block',width:'100%',height:'100%',color:style.color,objectFit:style.objectFit,objectPosition:style.objectPosition});
    Object.assign(wrapper.style,{position:'fixed',left:'-10000px',top:'0',width:width+'px',height:height+'px',borderRadius:style.borderRadius,overflow:'hidden',pointerEvents:'none'});
    wrapper.append(image);document.body.append(wrapper);
    try{event.dataTransfer.setDragImage(wrapper,Math.max(0,Math.min(width,event.clientX-rect.left)),Math.max(0,Math.min(height,event.clientY-rect.top)));}
    finally{requestAnimationFrame(()=>wrapper.remove());}
}
export function drawerPinButton(panel,button,pinned,onChange){
    const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),use=document.createElementNS(ns,'use');
    const control=button('',()=>{pinned=!pinned;update();onChange(pinned);});
    control.classList.add('drawer-pin');svg.setAttribute('aria-hidden','true');svg.append(use);control.append(svg);
    function update(){
        panel.dataset.pinned=String(pinned);control.setAttribute('aria-pressed',String(pinned));
        control.title=pinned?'取消固定侧栏':'固定侧栏';control.setAttribute('aria-label',control.title);
        use.setAttribute('href','/static/media/canvas-sidebar.svg#'+(pinned?'pinned':'floating'));
    }
    update();return control;
}
export function bindDrawerHover(entries,ready){
    let active=null,openedByHover=false,closing;
    function closeActive(){
        if(active?.panel())active.close();
        active=null;openedByHover=false;
    }
    function protectedPanel(){
        const panel=active?.panel();
        return document.querySelector('dialog:modal') || panel?.dataset.pinned==='true' || panel?.querySelector('[data-pinned=true]') ||
            panel?.querySelector('.node-browser-head [aria-haspopup="menu"][aria-expanded="true"]') ||
            (panel?.contains(document.activeElement) && document.activeElement.matches('input,textarea,[contenteditable=true]'));
    }
    for(const entry of entries){
        const trigger=entry.trigger;
        trigger.addEventListener('pointerenter',e=>{
            if(e.pointerType!=='mouse' || e.buttons || !ready())return;
            clearTimeout(closing);
            if(entry.panel() || protectedPanel())return;
            const previous=document.activeElement;
            closeActive();active=entry;openedByHover=true;entry.open();
            if(previous?.isConnected && entry.panel()?.contains(document.activeElement))previous.focus({preventScroll:true});
        });
        trigger.addEventListener('click',e=>{
            clearTimeout(closing);
            if(entry===active && openedByHover && entry.panel()){
                e.stopImmediatePropagation();openedByHover=false;entry.commit?.();return;
            }
            if(entry!==active)closeActive();
            active=entry;openedByHover=false;
        },true);
    }
    function inside(target){return target instanceof Element && (active.trigger.contains(target) || active.panel()?.contains(target));}
    document.addEventListener('pointerout',e=>{
        if(!active || e.pointerType!=='mouse' || e.buttons || !inside(e.target) || inside(e.relatedTarget))return;
        clearTimeout(closing);
        closing=setTimeout(()=>{
            if(openedByHover && active && !active.trigger.matches(':hover') && !active.panel()?.matches(':hover') && !protectedPanel())closeActive();
        },240);
    });
    document.addEventListener('pointerover',e=>{if(active && inside(e.target))clearTimeout(closing);});
}
function refreshDrawerWidths(){
    for(const handle of document.querySelectorAll('.canvas-drawer-resize'))handle.refreshWidth();
}
export function resizeHandle(panel,key){
    const handle=document.createElement('div');handle.className='canvas-drawer-resize';handle.tabIndex=0;
    handle.setAttribute('role','separator');handle.setAttribute('aria-label','调整侧栏宽度');handle.setAttribute('aria-orientation','vertical');
    handle.setAttribute('aria-valuemin','320');handle.setAttribute('aria-valuemax','540');
    const available=()=>sizes.filter(w=>w<=innerWidth-68);
    function setWidth(value){
        const options=available(),width=options.length?options.reduce((best,w)=>Math.abs(value-w)<Math.abs(value-best)?w:best):sizes[0];
        panel.style.setProperty('--drawer-width',width+'px');handle.setAttribute('aria-valuenow',String(width));return width;
    }
    let preferred=Number(localStorage.getItem(key)),start;
    if(!sizes.includes(preferred))preferred=sizes[0];
    let width=setWidth(preferred);
    handle.refreshWidth=()=>{if(!start)width=setWidth(preferred);};
    window.addEventListener('resize',refreshDrawerWidths);
    handle.onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();start={x:e.clientX,width};handle.setPointerCapture(e.pointerId);};
    handle.onpointermove=e=>{if(start)width=setWidth(start.width+e.clientX-start.x);};
    handle.onlostpointercapture=()=>{if(start){preferred=width;localStorage.setItem(key,String(width));start=null;}};
    handle.onkeydown=e=>{
        if(!['ArrowLeft','ArrowRight'].includes(e.key))return;
        e.preventDefault();e.stopPropagation();const options=available(),next=options[options.indexOf(width)+(e.key==='ArrowRight'?1:-1)];
        if(next){preferred=width=setWidth(next);localStorage.setItem(key,String(width));}
    };
    return handle;
}
