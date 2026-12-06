const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
const sessions=new WeakMap();

export function fillFrames(holder,url,{count=12,height=56,midpoints=false}={}){
    const reader=document.createElement('video');
    reader.muted=true;reader.preload='auto';
    let index=0;
    const clear=()=>{reader.onloadeddata=reader.onseeked=null;reader.removeAttribute('src');reader.load();};
    function draw(){
        if(!reader.videoWidth||!Number.isFinite(reader.duration))return;
        const cell=document.createElement('canvas');
        cell.height=height;cell.width=Math.max(1,Math.round(height*reader.videoWidth/reader.videoHeight));
        cell.getContext('2d').drawImage(reader,0,0,cell.width,cell.height);
        holder.append(cell);
        if(++index===count){clear();return;}
        const position=midpoints ? index+.5 : index;
        reader.currentTime=position/count*reader.duration;
    }
    reader.onloadeddata=()=>{
        reader.onloadeddata=null;reader.onseeked=draw;
        if(midpoints)reader.currentTime=.5/count*reader.duration;
        else draw();
    };
    reader.src=url;
    return clear;
}

export function openVideoTrim(source,{element,button,icons,invoke,append,stillCurrent}){
    const layer=document.getElementById('nodes'),selector='.node[data-id="'+CSS.escape(source.id)+'"].selected';
    if(sessions.has(source)){sessions.get(source).focus({preventScroll:true});return false;}
    const bar=element('div','video-trim-bar'),track=element('div','video-trim-track'),frames=element('div','video-trim-frames');
    bar.tabIndex=-1;bar.setAttribute('role','toolbar');bar.setAttribute('aria-label','片段截取');
    const range=element('div','video-trim-range'),label=element('output'),head=element('i','video-trim-head'),guides=element('i','video-trim-guides');
    range.dataset.drag='region';range.append(label);
    track.append(frames,range,guides,head);
    for(const [side,name] of [['start','入点'],['end','出点']]){
        const handle=element('span','video-trim-handle');handle.dataset.drag=side;handle.setAttribute('role','slider');
        handle.setAttribute('aria-label',name);track.append(handle);
    }
    function control(name,glyph,action){
        const b=button('',action,glyph);b.setAttribute('aria-label',name);b.title=name;return b;
    }
    let node,video,start=0,end=0,duration=0,drag,busy=false,done=false,loop=true,snap=false,animation,finish;
    const cancel=control('退出截取片段','x',()=>close(false));
    const help=element('div','video-trim-help');help.hidden=true;
    const shortcut=control('剪辑快捷键','keyboard',()=>{help.hidden=!help.hidden;shortcut.setAttribute('aria-expanded',String(!help.hidden));});
    shortcut.setAttribute('aria-expanded','false');
    help.append(element('strong','','快捷键'),control('关闭快捷键','x',()=>shortcut.click()));
    for(const [name,key] of [['移动选区','← →'],['扩展/收缩选区','↑ ↓'],['设置入点/出点','I / O'],['退出','Esc'],['精确模式','Shift'],['快速调整','Ctrl + ↑ ↓'],['播放/暂停','Space'],['确认','Enter']]){
        const row=element('div');row.append(element('span','',name),element('kbd','',key));help.append(row);
    }
    const snapButton=control('开启整数秒吸附','magnet',()=>{snap=!snap;paint();});
    const repeat=control('关闭选区循环播放','repeat',()=>{loop=!loop;paint();});
    const confirm=control('确认截取','check',submit),status=element('span','video-trim-status');status.setAttribute('role','status');
    bar.append(cancel,element('i','video-trim-divider'),shortcut,track,snapButton,repeat,confirm,help,status);
    let stopFrames;
    function ready(){
        const length=video?.duration;
        if(!Number.isFinite(length)||length<=0)return;
        if(!duration){duration=length;end=Math.min(length,Math.max(1,length/3));stopFrames=fillFrames(frames,source.url);}
        paint();
        if(length>600||Math.min(video.videoWidth,video.videoHeight)>1080){
            status.textContent=length>600?'片段截取仅支持时长不超过 10 分钟的视频':'片段截取仅支持短边不超过 1080px 的视频';
        }
    }
    function paint(){
        confirm.disabled=!duration||busy||duration>600||Math.min(video.videoWidth,video.videoHeight)>1080;
        for(const [b,on,name] of [[snapButton,snap,'整数秒吸附'],[repeat,loop,'选区循环播放']]){
            b.disabled=confirm.disabled;b.setAttribute('aria-pressed',String(on));b.setAttribute('aria-label',b.title=(on?'关闭':'开启')+name);
        }
        if(!duration)return;
        range.style.left=100*start/duration+'%';range.style.right=100*(1-end/duration)+'%';
        label.value=(end-start).toFixed(2)+' s';
        for(const h of track.querySelectorAll('[role=slider]')){
            h.style.left=h.dataset.drag==='start'?'min('+100*start/duration+'%, calc(100% - 16px))':'max(0px, calc('+100*end/duration+'% - 16px))';
            h.setAttribute('aria-valuemin','0');h.setAttribute('aria-valuemax',String(duration));
            h.setAttribute('aria-valuenow',(h.dataset.drag==='start'?start:end).toFixed(4));
        }
        guides.style.backgroundSize=50/duration+'% 100%';
    }
    function position(e){const rect=track.getBoundingClientRect();return duration*clamp((e.clientX-rect.left)/rect.width,0,1);}
    function moveRange(next){
        const length=end-start;
        start=clamp(next,0,duration-length);end=start+length;video.currentTime=start;
    }
    function setBound(side,time){
        const min=Math.min(1,duration);
        if(side==='start'){start=clamp(time,0,end-min);video.currentTime=start;}
        else end=clamp(time,start+min,duration);
    }
    track.onpointerdown=e=>{
        if(e.button!==0||!duration||busy)return;
        e.preventDefault();e.stopPropagation();bar.focus({preventScroll:true});
        const side=e.target.closest('[data-drag]')?.dataset.drag;
        if(!side){video.currentTime=position(e);return;}
        drag={id:e.pointerId,side,time:position(e),start};track.setPointerCapture(e.pointerId);
    };
    track.onpointermove=e=>{
        if(drag?.id!==e.pointerId)return;
        let time=position(e);
        if(drag.side==='region')moveRange(drag.start+time-drag.time);
        else{
            const tick=Math.round(time*2)/2;if(snap&&Math.abs(time-tick)<=.1)time=tick;
            setBound(drag.side,time);
        }
        paint();
    };
    track.onlostpointercapture=()=>{drag=null;};
    for(const event of ['pointerdown','mousedown','click','dblclick','contextmenu'])bar.addEventListener(event,e=>{e.stopPropagation();if(event==='contextmenu')e.preventDefault();});
    function key(e){
        if(!bar.isConnected||document.querySelector('dialog:modal'))return;
        if(e.key==='Shift'){guides.hidden=false;return;}
        if(!['Escape','Enter',' ','ArrowLeft','ArrowRight','ArrowUp','ArrowDown','i','I','o','O'].includes(e.key))return;
        e.preventDefault();e.stopImmediatePropagation();
        if(busy)return;
        if(e.key==='Escape'){close(false);return;}
        if(!duration)return;
        const step=e.ctrlKey||e.metaKey?1:.1;
        switch(e.key.toLowerCase()){
            case 'enter':void submit();break;
            case ' ':if(video.paused)video.play().catch(err=>{status.textContent=err.message;});else video.pause();break;
            case 'arrowleft':moveRange(start-step);break;
            case 'arrowright':moveRange(start+step);break;
            case 'arrowup':setBound('end',end-step);break;
            case 'arrowdown':setBound('end',end+step);break;
            case 'i':setBound('start',video.currentTime);break;
            case 'o':setBound('end',video.currentTime);break;
        }
        paint();
    }
    function hideGuides(e){if(e.type==='blur'||e.key==='Shift')guides.hidden=true;}
    function updateHead(){
        if(done)return;
        if(video&&duration){if(!video.paused&&loop&&video.currentTime>=end)video.currentTime=start;head.style.left=100*video.currentTime/duration+'%';}
        animation=requestAnimationFrame(updateHead);
    }
    let addingResult=false;
    async function submit(){
        if(done||busy||confirm.disabled||!duration)return;
        busy=true;cancel.disabled=true;paint();status.textContent='正在截取…';
        try{
            const result=await invoke({action:'trim',time:start,end_time:end});
            if(done||!stillCurrent()){close(false);return;}
            const pixelSize={width:video.videoWidth,height:video.videoHeight};
            addingResult=true;await append({...result,nodeName:'剪辑',pixelSize});close(true);
        }catch(error){if(!done){addingResult=false;status.textContent=error.message;busy=false;cancel.disabled=false;paint();}}
    }
    function attach(){
        if(addingResult)return;
        const next=layer.querySelector(selector),media=next?.querySelector(':scope > .frame video');
        if(!stillCurrent()||!media){close(false);return;}
        if(node===next&&media===video)return;
        node?.classList.remove('video-trimming');video?.removeEventListener('loadedmetadata',ready);
        node=next;video=media;video.pause();node.classList.add('video-trimming');node.append(bar);
        video.addEventListener('loadedmetadata',ready);ready();icons();
    }
    function close(applied){
        if(done)return;done=true;sessions.delete(source);observer.disconnect();cancelAnimationFrame(animation);stopFrames?.();
        video?.removeEventListener('loadedmetadata',ready);node?.classList.remove('video-trimming');
        window.removeEventListener('keydown',key,true);window.removeEventListener('keyup',hideGuides);window.removeEventListener('blur',hideGuides);
        bar.remove();finish(applied);
    }
    const observer=new MutationObserver(attach),result=new Promise(resolve=>{finish=resolve;});
    sessions.set(source,bar);paint();guides.hidden=true;
    observer.observe(layer,{childList:true});window.addEventListener('keydown',key,true);window.addEventListener('keyup',hideGuides);window.addEventListener('blur',hideGuides);
    attach();if(!done){bar.focus({preventScroll:true});updateHead();}
    return result;
}
