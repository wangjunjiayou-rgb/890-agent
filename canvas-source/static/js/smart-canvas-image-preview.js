import {imageBatchOutputs,imageVersions} from './smart-canvas-model.js';
import {showPreviewWatermark} from './smart-canvas-image-download.js';

export function openImagePreview(source,ui){
    const batch=imageBatchOutputs(source),urls=batch.length?batch:[source.url];
    const generated=new Set(imageVersions(source).filter(v=>v.generated).map(v=>v.url));
    const dialog=previewImages({urls,title:source.title || '图片',generated},ui);
    dialog.classList.add('image-result-preview');return dialog;
}

export function previewImages({urls,index=0,title='图片',generated},{element}){
    if(!urls.length)return;
    const dialog=element('dialog','canvas-image-preview'),frame=element('div','canvas-image-preview-frame');
    const stage=element('div','canvas-image-preview-stage'),content=element('div','canvas-image-preview-content');
    const image=element('img'),badge=element('small','image-result-badge','AI生成');
    const previousFocus=document.activeElement;
    let scale=1,x=0,y=0,fitWidth=0,fitHeight=0,drag=null,touchDistance=0;
    function control(label,glyph,cls,action){
        const b=element('button',cls),icon=element('i');icon.dataset.lucide=glyph;
        b.type='button';b.setAttribute('aria-label',label);b.append(icon);b.onclick=action;return b;
    }
    const close=control('关闭','x','preview-close',()=>dialog.close());
    const previous=control('上一张','chevron-left','preview-previous',()=>show(index-1));
    const next=control('下一张','chevron-right','preview-next',()=>show(index+1));
    function paint(){
        const limitX=Math.abs(stage.clientWidth-fitWidth*scale)/2,limitY=Math.abs(stage.clientHeight-fitHeight*scale)/2;
        x=Math.max(-limitX,Math.min(limitX,x));y=Math.max(-limitY,Math.min(limitY,y));
        content.style.transform='translate('+x+'px,'+y+'px) scale('+scale+')';
    }
    function fit(){
        if(!image.naturalWidth || !image.naturalHeight)return;
        const ratio=Math.min(stage.clientWidth/image.naturalWidth,stage.clientHeight/image.naturalHeight);
        fitWidth=image.naturalWidth*ratio;fitHeight=image.naturalHeight*ratio;
        content.style.width=fitWidth+'px';content.style.height=fitHeight+'px';paint();
    }
    function reset(){scale=1;x=0;y=0;paint();}
    function zoom(value,clientX,clientY){
        const bounds=stage.getBoundingClientRect(),target=Math.min(5,Math.max(.5,value)),factor=1-target/scale;
        x+=(clientX-bounds.left-bounds.width/2-x)*factor;
        y+=(clientY-bounds.top-bounds.height/2-y)*factor;
        scale=target;paint();
    }
    function show(i){
        if(i<0 || i>=urls.length)return;
        index=i;drag=null;touchDistance=0;reset();
        image.src=urls[i];image.alt=urls.length>1?title+'（'+(i+1)+'/'+urls.length+'）':title;
        previous.hidden=i===0;next.hidden=i===urls.length-1;
        badge.hidden=!generated?.has(urls[i]) || !showPreviewWatermark();
    }
    stage.addEventListener('wheel',e=>{
        e.preventDefault();
        if(e.ctrlKey || e.metaKey)zoom(scale+(e.deltaY>0?-.06:.06),e.clientX,e.clientY);
        else{x-=e.deltaX;y-=e.deltaY;paint();}
    },{passive:false});
    function pan(point){
        if(!drag)return;
        x+=point.clientX-drag.clientX;y+=point.clientY-drag.clientY;drag=point;paint();
    }
    stage.onpointerdown=e=>{if(e.pointerType!=='touch' && e.button===0)drag=e;};
    stage.onpointermove=e=>{if(e.pointerType!=='touch')pan(e);};
    stage.onpointerup=stage.onpointerleave=stage.onpointercancel=()=>{drag=null;};
    const distance=(a,b)=>Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);
    stage.addEventListener('touchstart',e=>{
        const [a,b]=e.touches;
        if(e.touches.length===2){drag=null;touchDistance=distance(a,b);}
        else if(e.touches.length===1){drag=a;touchDistance=0;}
    });
    stage.addEventListener('touchmove',e=>{
        const [a,b]=e.touches;
        if(e.touches.length===2 && touchDistance){
            e.preventDefault();
            const span=distance(a,b);
            zoom(scale*span/touchDistance,(a.clientX+b.clientX)/2,(a.clientY+b.clientY)/2);touchDistance=span;
        }else if(e.touches.length===1)pan(a);
    },{passive:false});
    const endTouch=()=>{drag=null;touchDistance=0;};
    stage.addEventListener('touchend',endTouch);stage.addEventListener('touchcancel',endTouch);
    image.ondblclick=reset;image.draggable=false;image.onload=fit;
    dialog.onkeydown=e=>{
        if(!['ArrowLeft','ArrowRight','Escape'].includes(e.key))return;
        e.preventDefault();e.stopPropagation();
        if(e.key==='Escape')dialog.close();else show(index+(e.key==='ArrowLeft'?-1:1));
    };
    // Hiding the focused last/first arrow returns keyboard events to the body.
    const bodyKeys=e=>{if(dialog.open && e.target===document.body)dialog.onkeydown(e);};
    dialog.onclick=e=>{if(e.target===dialog)dialog.close();};
    dialog.oncontextmenu=e=>e.preventDefault();
    dialog.setAttribute('aria-label',title+'预览');
    content.append(image,badge);stage.append(content);frame.append(stage,close);dialog.append(previous,next,frame);
    const overflow=document.body.style.overflow,observer=new ResizeObserver(fit);
    dialog.onclose=()=>{observer.disconnect();document.removeEventListener('keydown',bodyKeys,true);document.body.style.overflow=overflow;dialog.remove();previousFocus?.focus({preventScroll:true});};
    document.body.append(dialog);show(Math.max(0,Math.min(index,urls.length-1)));window.lucide?.createIcons();
    dialog.showModal();dialog.focus({preventScroll:true});document.addEventListener('keydown',bodyKeys,true);document.body.style.overflow='hidden';observer.observe(stage);return dialog;
}
