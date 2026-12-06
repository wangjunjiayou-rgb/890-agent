const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
const handles=['nw','n','ne','e','se','s','sw','w'];
const sessions=new WeakMap();

function draggedRect(start,mode,anchor,point,minWidth,minHeight){
    const dx=point.x-anchor.x,dy=point.y-anchor.y;
    if(mode==='move')return {...start,x:clamp(start.x+dx,0,1-start.width),y:clamp(start.y+dy,0,1-start.height)};
    if(mode==='create'){
        const width=Math.min(1,Math.max(minWidth,Math.abs(dx))),height=Math.min(1,Math.max(minHeight,Math.abs(dy)));
        return {x:clamp(Math.min(anchor.x,point.x),0,1-width),y:clamp(Math.min(anchor.y,point.y),0,1-height),width,height};
    }
    const west=mode.includes('w'),north=mode.includes('n'),right=start.x+start.width,bottom=start.y+start.height;
    let {x,y,width,height}=start;
    if(mode.length===2){
        const ratio=width/height,limit=Math.min(west?right:1-x,(north?bottom:1-y)*ratio);
        width=clamp(width+(west?-dx:dx),Math.min(limit,Math.max(minWidth,minHeight*ratio)),limit);
        height=width/ratio;
        if(west)x=right-width;
        if(north)y=bottom-height;
    }else if(mode==='e'||west){
        width=clamp(width+(west?-dx:dx),minWidth,west?right:1-x);
        if(west)x=right-width;
    }else{
        height=clamp(height+(north?-dy:dy),minHeight,north?bottom:1-y);
        if(north)y=bottom-height;
    }
    return {x,y,width,height};
}

export function openVideoCrop(source,{element,button,icons,invoke,append,stillCurrent}){
    const layer=document.getElementById('nodes'),selector='.node[data-id="'+CSS.escape(source.id)+'"]';
    const existing=sessions.get(source);
    if(existing){existing.focus({preventScroll:true});return false;}
    let rect={x:.1,y:.1,width:.8,height:.8},pixelSize,node,video,drag,busy=false,done=false,finish;
    const stage=element('div','video-crop-stage'),selection=element('div','video-crop-rect');
    stage.tabIndex=0;stage.setAttribute('aria-label','画面裁切选区');stage.append(selection);
    const size=element('span','video-crop-size');selection.append(size);
    for(const side of handles){
        const handle=element('button');handle.type='button';handle.dataset.side=side;handle.setAttribute('aria-label','resize-'+side);selection.append(handle);
    }
    const bar=element('div','video-crop-bar');bar.setAttribute('role','toolbar');bar.setAttribute('aria-label','画面裁切');
    const label=element('output'),cancel=button('',()=>close(false),'x'),confirm=button('',submit,'arrow-up');
    function buttonLabel(target,text){target.setAttribute('aria-label',text);target.title=text;}
    buttonLabel(cancel,'退出裁剪');buttonLabel(confirm,'生成裁剪');bar.append(cancel,label,confirm);
    const error=element('span','video-crop-error');error.setAttribute('role','status');bar.append(error);
    function paint(){
        const width=video?.videoWidth,height=video?.videoHeight;
        if(!width||!height){confirm.disabled=true;return;}
        const frame=stage.parentElement;
        if(!frame)return;
        const fit=Math.min(frame.clientWidth/width,frame.clientHeight/height);
        stage.style.width=width*fit+'px';stage.style.height=height*fit+'px';
        Object.assign(selection.style,{left:rect.x*100+'%',top:rect.y*100+'%',width:rect.width*100+'%',height:rect.height*100+'%'});
        function pixels(fraction,start,total){
            const remaining=Math.max(1,total-Math.round(start*total));
            return 2*Math.floor(Math.max(16,Math.min(remaining,Math.round(fraction*total)))/2);
        }
        pixelSize={width:pixels(rect.width,rect.x,width),height:pixels(rect.height,rect.y,height)};
        size.textContent=pixelSize.width+' x '+pixelSize.height;
        label.textContent=busy?'正在裁剪…':size.textContent;
        confirm.disabled=busy;
    }
    function position(event){
        const b=stage.getBoundingClientRect();
        return {x:clamp((event.clientX-b.left)/b.width,0,1),y:clamp((event.clientY-b.top)/b.height,0,1)};
    }
    stage.onpointerdown=event=>{
        event.stopPropagation();
        if(event.button!==0||busy||drag)return;
        event.preventDefault();
        stage.focus({preventScroll:true});stage.setPointerCapture(event.pointerId);
        drag={id:event.pointerId,start:rect,anchor:position(event),mode:event.target.dataset.side||(selection.contains(event.target)?'move':'create')};
    };
    stage.onpointermove=event=>{
        if(drag?.id!==event.pointerId)return;
        const bounds=stage.getBoundingClientRect();
        rect=draggedRect(drag.start,drag.mode,drag.anchor,position(event),Math.min(1,Math.max(.03,28/bounds.width)),Math.min(1,Math.max(.03,28/bounds.height)));
        paint();
    };
    stage.onpointerup=stage.onlostpointercapture=()=>{drag=null;};
    stage.onpointercancel=()=>{if(drag){rect=drag.start;drag=null;paint();}};
    for(const target of [stage,bar]){
        for(const type of ['mousedown','click','dblclick','contextmenu'])target.addEventListener(type,event=>{event.stopPropagation();if(type==='contextmenu')event.preventDefault();});
    }
    bar.onpointerdown=event=>event.stopPropagation();
    stage.onkeydown=event=>{
        const step=event.shiftKey ? .05 : .01,axes={ArrowLeft:[-step,0],ArrowRight:[step,0],ArrowUp:[0,-step],ArrowDown:[0,step]};
        if(busy||!axes[event.key])return;
        event.preventDefault();event.stopPropagation();const [dx,dy]=axes[event.key];
        rect={...rect,x:clamp(rect.x+dx,0,1-rect.width),y:clamp(rect.y+dy,0,1-rect.height)};paint();
    };
    function escape(event){
        if(event.key!=='Escape'||!stage.isConnected||document.querySelector('dialog:modal'))return;
        event.preventDefault();event.stopImmediatePropagation();if(!busy)close(false);
    }
    function close(applied){
        if(done)return;done=true;
        sessions.delete(source);
        changes.disconnect();resize.disconnect();video?.removeEventListener('loadedmetadata',paint);
        window.removeEventListener('keydown',escape,true);
        node?.classList.remove('video-cropping');stage.remove();bar.remove();finish(applied);
    }
    function attach(){
        const next=layer.querySelector(selector+'.selected'),frame=next?.querySelector(':scope > .frame'),media=frame?.querySelector('video');
        if(!stillCurrent() || (!media&&!busy)){close(false);return;}
        if(!media)return;
        if(next===node&&media===video)return;
        node?.classList.remove('video-cropping');video?.removeEventListener('loadedmetadata',paint);resize.disconnect();
        node=next;video=media;video.pause();node.classList.add('video-cropping');
        frame.append(stage);node.append(bar);video.addEventListener('loadedmetadata',paint);
        resize.observe(frame);paint();icons();
    }
    async function submit(){
        if(busy||!video?.videoWidth||done)return;
        busy=true;confirm.disabled=cancel.disabled=true;bar.setAttribute('aria-busy','true');buttonLabel(confirm,'正在裁剪');label.textContent='正在裁剪…';error.textContent='';
        try{
            const result=await invoke({action:'crop',region:rect});
            if(done||!stillCurrent()){close(false);return;}
            close(true);await append({...result,nodeName:source.title+'_裁剪',pixelSize});
        }catch(problem){
            if(done)throw problem;
            if(!bar.isConnected){close(false);throw problem;}
            error.textContent=problem.message;
        }finally{
            busy=false;cancel.disabled=false;bar.removeAttribute('aria-busy');buttonLabel(confirm,'生成裁剪');paint();
        }
    }
    const resize=new ResizeObserver(paint),changes=new MutationObserver(attach);
    const result=new Promise(resolve=>{finish=resolve;});
    sessions.set(source,stage);changes.observe(layer,{childList:true});window.addEventListener('keydown',escape,true);attach();
    if(!done)stage.focus({preventScroll:true});
    return result;
}
