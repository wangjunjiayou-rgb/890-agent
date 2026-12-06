function bounds(width,height,angle){
    const radians=angle*Math.PI/180,c=Math.abs(Math.cos(radians)),s=Math.abs(Math.sin(radians));
    return [Math.round(width*c+height*s),Math.round(width*s+height*c)];
}

const rotationCursors=new Map();
function rotationCursor(direction){
    const degrees=(Math.round((direction-45)/45)*45+360)%360;
    if(!rotationCursors.has(degrees)){
        const curve='M3 15 Q15 17 15 3 M6 12 L3 15 L6 18 M12 6 L15 3 L18 6';
        const svg='<svg xmlns="http://www.w3.org/2000/svg" width="20" height="21" viewBox="0 0 20 21"><g fill="none" stroke-linecap="round" stroke-linejoin="round" transform="rotate('+degrees+' 10 10.5)"><path d="'+curve+'" stroke="white" stroke-width="3"/><path d="'+curve+'" stroke="black"/></g></svg>';
        rotationCursors.set(degrees,'url("data:image/svg+xml,'+encodeURIComponent(svg)+'") 10 10, crosshair');
    }
    return rotationCursors.get(degrees);
}

// Work in the node's unscaled coordinates. The original image and its centre
// remain the basis for every preview and for the final full-resolution PNG.
export function rotateOnNode({image,baseSize,findArticle,button,upload,commit,close,edges,notify,canSave}){
    const [width,height]=baseSize,bar=document.createElement('div'),stage=document.createElement('div');
    const picture=document.createElement('div'),input=document.createElement('input'),angleField=document.createElement('label');
    let article,angle=0,flipH=false,flipV=false,busy=false,confirmation,drag=null,editingAngle=false;
    bar.className='node-rotate-toolbar';bar.setAttribute('role','toolbar');bar.setAttribute('aria-label','旋转与镜像');
    stage.className='node-rotate-stage';picture.className='node-rotate-picture';
    image.draggable=false;image.alt='旋转预览';picture.append(image);stage.append(picture);
    picture.style.width=width+'px';picture.style.height=height+'px';
    input.type='text';input.inputMode='numeric';input.autocomplete='off';
    input.setAttribute('aria-label','旋转角度（0–360 整数）');
    input.onfocus=()=>{editingAngle=true;};
    input.onblur=()=>{
        editingAngle=false;
        const value=input.value.trim();
        if(/^\d+$/.test(value) && Number(value)<=360)angle=Number(value)%360;
        paint();
    };
    input.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();input.blur();}};
    angleField.append('∠ ',input,'°');
    const command=(label,fn,glyph,showText=false)=>{
        const b=button(label,fn,glyph);b.title=label;b.setAttribute('aria-label',label);
        if(!showText)b.classList.add('rotate-icon');return b;
    };
    const closeButton=command('旋转与镜像',requestClose,'x',true);
    const quarter=command('顺时针旋转 90°',()=>{angle=(angle+90)%360;paint();},'rotate-cw');
    const horizontal=command('水平镜像',()=>{flipH=!flipH;paint();},'flip-horizontal-2');
    const vertical=command('垂直镜像',()=>{flipV=!flipV;paint();},'flip-vertical-2');
    const saveButton=command('保存',save,null,true);saveButton.setAttribute('aria-label','保存旋转');
    bar.append(closeButton,angleField,quarter,horizontal,vertical,saveButton);
    for(const element of [bar,stage]){
        element.onpointerdown=e=>e.stopPropagation();element.onclick=e=>e.stopPropagation();element.ondblclick=e=>e.stopPropagation();
    }
    const handles=[];
    function pointerAngle(e){
        const box=stage.getBoundingClientRect();
        return Math.atan2(e.clientY-(box.top+box.height/2+4),e.clientX-(box.left+box.width/2))*180/Math.PI;
    }
    for(const [x,y] of [[-1,-1],[1,-1],[-1,1],[1,1]]){
        const handle=document.createElement('span');handle.className='node-rotate-handle';handle.setAttribute('aria-hidden','true');
        stage.append(handle);handles.push({handle,x,y});
        const hover=e=>{handle.style.cursor=rotationCursor(pointerAngle(e));};
        handle.onpointerenter=hover;
        handle.onpointerleave=e=>{if(!handle.hasPointerCapture(e.pointerId))handle.style.cursor='';};
        handle.onpointerdown=e=>{
            if(busy || e.button!==0)return;
            e.preventDefault();e.stopPropagation();handle.setPointerCapture(e.pointerId);
            hover(e);drag={id:e.pointerId,start:angle,initial:pointerAngle(e)};
        };
        handle.onpointermove=e=>{
            hover(e);if(!drag || drag.id!==e.pointerId)return;
            angle=(drag.start+pointerAngle(e)-drag.initial+720)%360;paint();
        };
        handle.onlostpointercapture=()=>{drag=null;};
        handle.onpointerup=handle.onpointercancel=e=>{if(handle.hasPointerCapture(e.pointerId))handle.releasePointerCapture(e.pointerId);drag=null;hover(e);};
    }
    function paint(){
        if(!article)return;
        const [w,h]=bounds(width,height,angle);
        article.style.setProperty('--rotate-width',w+'px');article.style.setProperty('--rotate-height',h+'px');
        article.style.setProperty('--rotate-dx',(width-w)/2+'px');article.style.setProperty('--rotate-dy',(height-h)/2+'px');
        // Keep the controls on screen when a tall rotated preview reaches the top of the board.
        const rect=article.getBoundingClientRect(),top=rect.top,scale=rect.width/w || 1,boardTop=article.closest('#board').getBoundingClientRect().top;
        bar.style.setProperty('--rotate-bar-top',Math.max(-bar.offsetHeight-8,(boardTop+4-top)/scale)+'px');
        picture.style.transform='translate(-50%,-50%) rotate('+angle+'deg) scale('+(flipH?-1:1)+','+(flipV?-1:1)+')';
        const radians=angle*Math.PI/180,c=Math.cos(radians),s=Math.sin(radians);
        for(const {handle,x,y} of handles){
            const dx=x*width/2,dy=y*height/2;
            handle.style.left=(w/2+(flipH?-1:1)*(dx*c-dy*s))+'px';
            handle.style.top=(h/2+4+(flipV?-1:1)*(dx*s+dy*c))+'px';
            handle.style.setProperty('--rotate-handle-angle',angle+'deg');
        }
        if(!editingAngle)input.value=String(Math.round(angle));
        horizontal.setAttribute('aria-pressed',String(flipH));vertical.setAttribute('aria-pressed',String(flipV));
        edges();
    }
    function mount(){
        const next=findArticle();
        if(next===article)return;
        article=next;if(!article){finish(false);return;}
        article.classList.add('rotating-node');article.append(stage,bar);paint();
    }
    function finish(saved){
        confirmation?.close();stopWatching();document.removeEventListener('keydown',keys,true);document.removeEventListener('wheel',wheel,true);
        article?.classList.remove('rotating-node');bar.remove();stage.remove();close(saved);
    }
    function requestClose(){
        if(busy || confirmation?.open)return;
        if(!angle && !flipH && !flipV){finish(false);return;}
        const dialog=document.createElement('dialog');confirmation=dialog;dialog.className='node-rotate-confirm';dialog.setAttribute('aria-label','退出旋转');
        const head=document.createElement('header'),title=document.createElement('strong'),message=document.createElement('p'),footer=document.createElement('footer');
        const dismiss=button('×',()=>dialog.close());dismiss.setAttribute('aria-label','关闭');
        title.textContent='退出旋转';head.append(title,dismiss);
        message.textContent='您对图像做了旋转或镜像调整，退出前是否保存？';
        footer.append(button('不保存',()=>finish(false)),button('保存',()=>{dialog.close();save();}));
        dialog.append(head,message,footer);document.body.append(dialog);dialog.onclose=()=>{dialog.remove();if(confirmation===dialog)confirmation=null;};dialog.showModal();
    }
    async function save(){
        if(busy)return;
        busy=true;bar.inert=true;
        try{
            canSave();const out=document.createElement('canvas'),w=image.naturalWidth,h=image.naturalHeight;
            const [ow,oh]=bounds(w,h,angle);if(ow*oh>50000000)throw Error('旋转后的输出尺寸过大');
            out.width=ow;out.height=oh;const ctx=out.getContext('2d');
            ctx.translate(ow/2,oh/2);ctx.rotate(angle*Math.PI/180);ctx.scale(flipH?-1:1,flipV?-1:1);ctx.drawImage(image,-w/2,-h/2);
            const blob=await new Promise(resolve=>out.toBlob(resolve,'image/png'));if(!blob)throw Error('无法保存图片');
            const {url}=await upload(blob,'旋转与镜像.png');canSave();commit(url,ow,oh,Math.round(angle)%360);finish(true);
        }catch(error){notify(error);}
        finally{busy=false;bar.inert=false;}
    }
    function keys(e){if(e.key==='Escape' && !confirmation?.open){e.preventDefault();e.stopImmediatePropagation();requestClose();}}
    function wheel(e){if(drag){e.preventDefault();e.stopPropagation();}}
    document.addEventListener('keydown',keys,true);document.addEventListener('wheel',wheel,{passive:false,capture:true});
    const viewport=document.getElementById('world'),watch=new MutationObserver(()=>{if(confirmation?.open || !article?.isConnected)return;paint();});
    watch.observe(viewport,{attributes:true,attributeFilter:['style']});
    const stopWatching=()=>watch.disconnect();
    return {mount,requestClose};
}
