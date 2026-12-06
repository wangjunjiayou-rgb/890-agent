import {fillFrames} from './smart-canvas-video-trim.js';

export function openVideoOpening(source,{element,button,icons,invoke,append,saveDraft}){
    const dialog=element('dialog','video-feature-dialog video-opening');
    dialog.setAttribute('aria-label','创意片头');
    dialog.tabIndex=-1;
    const panel=element('div','opening-content'),header=element('header');
    const heading=element('h2'),hint=element('p');
    header.append(heading,hint);
    const frame=element('div','video-feature-frame'),video=element('video'),still=element('canvas','opening-still'),lettering=element('strong','video-feature-title');
    video.preload='auto';video.muted=true;video.playsInline=true;
    const tip=element('span','opening-track-tip','拖动定位到选择的帧');
    frame.append(video,still,lettering,tip);
    const track=element('div','opening-track'),cells=element('div','opening-cells');
    const cursor=element('i','opening-cursor');
    track.tabIndex=0;track.setAttribute('role','slider');track.setAttribute('aria-label',tip.textContent);
    track.setAttribute('aria-valuemin','0');track.setAttribute('aria-valuemax','0');
    track.append(cells,cursor);
    const title=element('input','opening-title'),settings=element('div','video-feature-options');
    title.placeholder='写下你的片名';title.setAttribute('aria-label','片头标题');title.maxLength=60;
    const color=element('input'),motion=element('select'),seconds=element('input');
    color.type='color';color.value='#ffffff';
    for(const [value,text] of [['fade','淡入'],['rise','向上浮现'],['still','静止']]){
        const option=element('option','',text);option.value=value;motion.append(option);
    }
    seconds.type='number';seconds.min='1';seconds.max='8';seconds.step='.1';seconds.value='3';seconds.required=true;
    const change=button('重新截帧',()=>{show('recapture');track.focus();});
    settings.append(change);
    for(const [name,control] of [['文字颜色',color],['文字动效',motion],['时长（秒）',seconds]]){
        const label=element('label','',name);label.append(control);settings.append(label);
    }
    const status=element('p','video-feature-message');status.setAttribute('role','status');
    const footer=element('footer','video-feature-footer');
    const confirm=button('',apply,null,'preset-confirm');footer.append(confirm);
    const close=button('',()=>dialog.close(),'x','opening-close');
    const back=button('',cancelRecapture,'arrow-left','opening-back');
    close.setAttribute('aria-label','关闭');back.setAttribute('aria-label','返回');
    panel.append(header,frame,title,settings,status,footer);dialog.append(close,back,panel);

    const saved=source.openingDraft?.sourceUrl===source.url?source.openingDraft:null;
    let step,selected=0,chosen=0,busy=false;
    function remember(){
        if(step==='design')saveDraft({sourceUrl:source.url,time:chosen,title:title.value,color:color.value,
            motion:motion.value,duration:seconds.validity.valid?seconds.valueAsNumber:3});
    }
    function seek(time){
        if(!Number.isFinite(video.duration))return;
        selected=Math.min(video.duration,Math.max(0,time));
        const ratio=selected/video.duration || 0;
        cursor.style.left='calc('+ratio+' * (100% - 48px))';
        track.setAttribute('aria-valuenow',String(Math.round(selected)));
        video.currentTime=selected;
    }
    function point(e){
        const rect=track.getBoundingClientRect();
        seek((e.clientX-rect.left-24)/Math.max(1,rect.width-48)*video.duration);
    }
    track.onpointerdown=e=>{if(busy || e.button!==0)return;e.preventDefault();track.setPointerCapture(e.pointerId);point(e);};
    track.onpointermove=e=>{if(!busy && track.hasPointerCapture(e.pointerId))point(e);};
    track.onpointerup=e=>{if(track.hasPointerCapture(e.pointerId))track.releasePointerCapture(e.pointerId);};
    function refresh(){
        lettering.textContent=title.value;lettering.style.color=color.value;
        confirm.disabled=busy || !Number.isFinite(video.duration) ||
            (step==='design' && (!title.value.trim() || !seconds.validity.valid));
        confirm.setAttribute('aria-busy',String(busy));
        change.disabled=busy;
    }
    function show(next){
        step=next;dialog.dataset.openingStep=next;
        frame.classList.remove('track-hover');
        const design=next==='design',recapture=next==='recapture';
        heading.textContent=design?'片名设计':recapture?'请截取一帧进行片名设计':'从这一刻，开始你的片头';
        hint.textContent=recapture?'从视频中截取静态帧，添加文字和动效':'从视频中选择你喜欢的一帧，再为你的作品取个名字';
        hint.hidden=design;settings.hidden=!design;title.hidden=recapture;lettering.hidden=!design;track.hidden=design;
        video.hidden=design;still.hidden=!design;
        close.hidden=recapture;back.hidden=!recapture;
        if(recapture)frame.after(track);else frame.append(track);
        confirm.textContent=design?'生成片头':recapture?'选择此帧':'进入设计';
        refresh();
    }
    function cancelRecapture(){
        seek(chosen);show('design');change.focus();
    }
    async function capture(){
        const at=Math.max(0,Math.min(selected,video.duration-.05));
        if(Math.abs(video.currentTime-at)>.000001)video.currentTime=at;
        if(video.seeking || video.readyState<2){
            await new Promise((resolve,reject)=>{
                const listeners=new AbortController(),options={signal:listeners.signal};
                const finish=error=>{clearTimeout(timer);listeners.abort();if(error)reject(error);else resolve();};
                const ready=()=>{if(!video.seeking && video.readyState>=2)finish();};
                const fail=()=>finish(Error('截帧失败，请重试。'));
                const timer=setTimeout(fail,10000);
                video.addEventListener('seeked',ready,options);video.addEventListener('loadeddata',ready,options);
                video.addEventListener('error',fail,options);dialog.addEventListener('close',fail,options);
                ready();
            });
        }
        if(!dialog.open || step==='design')return;
        still.width=video.videoWidth;still.height=video.videoHeight;
        still.getContext('2d').drawImage(video,0,0);
        chosen=selected;show('design');
    }
    async function apply(){
        if(confirm.disabled)return;
        const capturing=step!=='design';
        busy=true;refresh();status.textContent='';
        try{
            if(capturing){await capture();remember();return;}
            status.textContent='处理中…';
            const result=await invoke({action:'opening',time:chosen,title:title.value,color:color.value,motion:motion.value,duration:seconds.valueAsNumber});
            if(dialog.open){await append(result);dialog.close('applied');}
        }catch(error){status.textContent=error.message;}
        finally{
            busy=false;refresh();
            if(capturing && step==='design' && dialog.open)(title.value.trim()?change:title).focus();
        }
    }
    title.oninput=color.oninput=seconds.oninput=()=>{refresh();remember();};
    motion.onchange=remember;
    let composing=false;
    title.addEventListener('compositionstart',()=>{composing=true;});
    title.addEventListener('compositionend',()=>{composing=false;});
    dialog.addEventListener('keydown',event=>{
        if(event.key==='Escape' && (composing || event.isComposing)){event.preventDefault();event.stopPropagation();}
    });
    video.onloadedmetadata=async()=>{
        dialog.style.setProperty('--opening-ratio',String(video.videoWidth/video.videoHeight));
        track.setAttribute('aria-valuemax',String(Math.round(video.duration)));seek(selected);refresh();
        if(saved){
            title.value=saved.title;color.value=saved.color;motion.value=saved.motion;seconds.value=saved.duration;
            seek(saved.time);busy=true;refresh();
            try{await capture();}
            catch(error){if(dialog.open)status.textContent=error.message;}
            finally{busy=false;refresh();}
        }
    };
    video.onerror=()=>{status.textContent='无法读取来源视频。';confirm.disabled=true;};
    dialog.addEventListener('cancel',e=>{
        if(composing)e.preventDefault();
        else if(step==='recapture'){e.preventDefault();cancelRecapture();}
    });
    track.onmouseenter=()=>frame.classList.add('track-hover');
    track.onmouseleave=()=>frame.classList.remove('track-hover');
    show('keyframe');document.body.append(dialog);dialog.showModal();dialog.focus();icons();
    video.src=source.url;
    const clearFrames=fillFrames(cells,source.url,{count:11,height:96,midpoints:true});
    return new Promise(resolve=>{
        dialog.onclose=()=>{
            video.onloadedmetadata=video.onerror=null;video.removeAttribute('src');video.load();
            clearFrames();dialog.remove();resolve(dialog.returnValue==='applied');
        };
    });
}
