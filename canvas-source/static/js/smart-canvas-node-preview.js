import {imageVersions} from './smart-canvas-model.js';
import {previewImages} from './smart-canvas-image-preview.js';
import {openVideoResultPreview} from './smart-canvas-video-preview.js';

function previewDate(node){
    if(node.createdAtMsIsLocalPlaceholder)return '—';
    const stamp=node.createdAtMs||node.createdAt||node.created_at;
    const time=new Date(stamp);if(!stamp||isNaN(time))return '—';
    return [time.getFullYear(),String(time.getMonth()+1).padStart(2,'0'),String(time.getDate()).padStart(2,'0')].join('-');
}

export function nodeListPreview(panel,{element,icon,icons,picking}){
    let current,surface,opening,closing,events,observer;
    function dismiss(){
        clearTimeout(opening);clearTimeout(closing);current=null;events?.abort();events=null;
        observer?.disconnect();observer=null;surface?.querySelector('video')?.pause();surface?.remove();surface=null;
    }
    function detail(node,kind,title){
        dismiss();
        const generated=new Set(imageVersions(node).filter(v=>v.generated).map(v=>v.url));
        const dialog=kind==='video'?openVideoResultPreview(node,null,{element,icon,icons,generated:generated.has(node.url)}):
            previewImages({urls:[node.url],title,generated},{element});
        dialog.setAttribute('aria-label','素材预览');
    }
    function bind(row,node,title,[label,icon]){
        function enter(event){
            if(event.buttons||picking?.()||panel.querySelector('.node-browser-rename,.node-browser-menu:not([hidden])'))return;
            const immediate=Boolean(surface);dismiss();current=row;
            events=new AbortController();
            const listen=(type,fn,capture=false)=>window.addEventListener(type,fn,{capture,signal:events.signal});
            listen('scroll',dismiss,true);listen('resize',dismiss);listen('blur',dismiss);
            listen('keydown',e=>{if(e.key==='Escape'&&!e.isComposing)dismiss();});
            observer=new MutationObserver(()=>{if(!row.isConnected||panel.closest('[hidden]'))dismiss();});
            if(panel.parentElement)observer.observe(panel.parentElement,{attributes:true,attributeFilter:['hidden'],childList:true});
            observer.observe(document.body,{childList:true});
            if(immediate)show();else opening=setTimeout(show,500);
        }
        function leave(){
            if(current!==row)return;
            clearTimeout(opening);clearTimeout(closing);if(surface)closing=setTimeout(dismiss,150);else dismiss();
        }
        function show(){
            if(current!==row||!row.isConnected||!row.getClientRects().length){dismiss();return;}
            const bounds=row.getBoundingClientRect(),right=bounds.right+8;
            const x=Math.max(8,Math.min(innerWidth-254,right+246<=innerWidth-8?right:bounds.left-254));
            const y=Math.max(8,Math.min(innerHeight-256,bounds.top+(bounds.height-248)/2));
            surface=element('section','node-list-preview');surface.popover='manual';surface.setAttribute('role','dialog');surface.setAttribute('aria-label','节点素材预览');
            surface.style.left=x+'px';surface.style.top=y+'px';surface.onmouseenter=()=>clearTimeout(closing);surface.onmouseleave=leave;
            const text=node.type==='text'&&!node.resourceType&&node.prompt?.trim(),kind=['image','video'].includes(node.type)&&node.url&&!node.url.startsWith('asset://')?node.type:null;
            const cover=element(text?'div':'button','node-preview-cover');
            function fallback(){
                const glyph=element('i');glyph.dataset.lucide=icon;cover.replaceChildren(glyph);cover.onclick=null;cover.tabIndex=-1;
                cover.setAttribute('aria-label','节点默认封面');cover.setAttribute('aria-disabled','true');icons();
            }
            if(text){cover.classList.add('text-cover');cover.append(element('div','node-preview-text',text));}
            else if(kind){
                const media=element(kind==='video'?'video':'img');
                cover.setAttribute('aria-label','放大预览素材');cover.onclick=()=>detail(node,kind,title);
                if(kind==='video'){media.autoplay=!matchMedia('(prefers-reduced-motion: reduce)').matches;media.muted=true;media.playsInline=true;media.loop=true;media.preload='metadata';if(node.poster)media.poster=node.poster;}
                else{media.alt='节点素材预览';media.draggable=false;}
                media.addEventListener(kind==='video'?'loadedmetadata':'load',()=>{const wide=kind==='video'?media.videoWidth>media.videoHeight:media.naturalWidth>media.naturalHeight;media.style.objectFit=wide?'cover':'contain';});
                media.onerror=fallback;media.src=node.url;cover.append(media);
            }else fallback();
            const info=element('div','node-preview-info'),type=element('span'),glyph=element('i');glyph.dataset.lucide=icon;
            const meta=element('div','node-preview-meta');type.append(glyph,document.createTextNode(label));meta.append(type,document.createTextNode('·'),element('time','',previewDate(node)));
            info.append(element('strong','',title),meta);surface.append(cover,info);panel.append(surface);surface.showPopover();icons();
        }
        row.addEventListener('mouseenter',enter);row.addEventListener('mouseleave',leave);
        row.addEventListener('mousedown',dismiss,true);row.addEventListener('dragstart',dismiss,true);
    }
    return {bind,dismiss};
}
