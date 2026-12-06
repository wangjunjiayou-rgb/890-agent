function stamp(seconds){
    const s=seconds>0 && seconds<1?1:Math.floor(Number.isFinite(seconds)?seconds:0);
    return Math.floor(s/60)+':'+String(s%60).padStart(2,'0');
}

export function frameTitle(mode,time){
    if(mode==='capture-first')return '首帧';
    if(mode==='capture-last')return '尾帧';
    const ms=Number.isFinite(time) && time>0?Math.round(time*1000):0,seconds=Math.floor(ms/1000),hours=Math.floor(seconds/3600);
    const pad=value=>String(value).padStart(2,'0');
    return '截图 '+(hours?pad(hours)+':':'')+pad(Math.floor(seconds/60)%60)+':'+pad(seconds%60)+'.'+String(ms%1000).padStart(3,'0');
}

// Seek on a separate decoder so first/last captures never move the visible playhead.
export async function readVideoFrame(url,mode,live){
    const current=mode==='capture-current',last=mode==='capture-last';
    if(live && (live.getAttribute('src')!==url || live.currentSrc && live.currentSrc!==new URL(url,document.baseURI).href))live=null;
    const time=current?(live?.currentTime || 0):0;
    function waitFor(video,event){
        return new Promise((resolve,reject)=>{
            const finish=e=>{
                clearTimeout(timer);video.removeEventListener(event,finish);video.removeEventListener('error',finish);
                if(e?.type===event)resolve();else reject(Error('无法读取视频画面'));
            };
            const timer=setTimeout(finish,12000);
            video.addEventListener(event,finish);video.addEventListener('error',finish);
        });
    }
    let video=live,detached=false;
    try{
        const nearEnd=last && live?.readyState>=2 && Math.abs(live.currentTime-Math.max(0,live.duration-.1))<=.15;
        if(!nearEnd && (!current || !live || live.readyState<2)){
            video=document.createElement('video');detached=true;video.crossOrigin='anonymous';video.preload='auto';
            const ready=waitFor(video,'loadeddata');video.src=url;await ready;
            const at=last?Math.max(0,video.duration-.1):time;
            if(at>0 && Number.isFinite(at)){
                const sought=waitFor(video,'seeked');video.currentTime=at;await sought;
            }
        }else if(video.seeking)await waitFor(video,'seeked');
        if(!video.videoWidth || video.readyState<2)throw Error('请先载入视频');
        const canvas=document.createElement('canvas');canvas.width=video.videoWidth;canvas.height=video.videoHeight;
        canvas.getContext('2d').drawImage(video,0,0);
        const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
        if(!blob)throw Error('无法读取视频画面');
        return {blob,width:canvas.width,height:canvas.height,time};
    }finally{
        if(detached){video.removeAttribute('src');video.load();}
    }
}

function frameCaptureControl({element,button,captureGlyph,frames}){
    const capture=button('',()=>frames('capture-current'),captureGlyph);
    capture.title='截取当前帧';capture.setAttribute('aria-label',capture.title);capture.setAttribute('aria-haspopup','menu');
    const captureGroup=element('div','resource-video-capture'),choices=element('div','resource-video-choices');
    choices.setAttribute('role','menu');
    function showChoices(open){
        capture.setAttribute('aria-expanded',String(open));choices.inert=!open;
    }
    showChoices(false);
    captureGroup.onpointerenter=e=>{if(e.pointerType!=='touch')showChoices(true);};
    captureGroup.onpointerleave=()=>showChoices(false);
    captureGroup.onfocusout=e=>{if(!captureGroup.contains(e.relatedTarget))showChoices(false);};
    for(const [mode,label] of [['capture-current','截取当前帧'],['capture-first','截取首帧'],['capture-last','截取尾帧']]){
        const action=button(label,()=>frames(mode));action.setAttribute('role','menuitem');choices.append(action);
    }
    captureGroup.onkeydown=e=>{
        if(e.key==='Escape' && !choices.inert){e.preventDefault();e.stopPropagation();showChoices(false);capture.focus();return;}
        if(e.key!=='ArrowDown' && e.key!=='ArrowUp')return;
        e.preventDefault();e.stopPropagation();showChoices(true);
        const items=[...choices.children],i=items.indexOf(document.activeElement),up=e.key==='ArrowUp';
        items[i===-1?(up?items.length-1:0):(i+(up?-1:1)+items.length)%items.length].focus();
    };
    captureGroup.append(capture,choices);
    return captureGroup;
}

function videoTransport(video,{element,button,icon,icons,captureGlyph,frames,initialVolume,saveVolume}){
    const controls=element('div','resource-video-controls'),time=element('output'),end=element('span');
    const seek=element('input'),volume=element('input');
    function range(input,name,max,step){
        input.type='range';input.min='0';input.max=max;input.step=step;input.value=0;
        input.setAttribute('aria-label',name);
    }
    range(seek,'播放进度',0,.01);range(volume,'音量',1,.05);
    video.controls=false;video.playsInline=true;
    video.volume=initialVolume>0 && initialVolume<=1?initialVolume:.5;video.muted=initialVolume===0;
    function setIcon(b,label,glyph){
        b.title=label;b.setAttribute('aria-label',label);b.replaceChildren(icon(glyph));
    }
    const play=button('',()=>video.paused?video.play().catch(()=>{}):video.pause());
    const mute=button('',()=>{
        if(video.muted && !video.volume)video.volume=.5;
        video.muted=!video.muted;
        saveVolume?.(video.muted?0:video.volume);
    });
    const sound=element('div','resource-video-sound'),slider=element('div','resource-volume-slider'),percent=element('span');
    volume.setAttribute('aria-orientation','vertical');slider.append(percent,volume);
    sound.append(mute,slider);controls.append(play,time,seek,end,sound);
    if(frames)controls.append(frameCaptureControl({element,button,captureGlyph,frames}));
    controls.onpointerdown=e=>e.stopPropagation();
    seek.oninput=()=>{if(video.readyState)video.currentTime=Number(seek.value);};
    volume.oninput=()=>{video.volume=Number(volume.value);video.muted=video.volume===0;};
    volume.onchange=()=>saveVolume?.(video.volume);
    function clock(){
        const duration=Number.isFinite(video.duration)?video.duration:0;
        seek.max=duration;seek.value=video.currentTime;seek.disabled=!duration;
        seek.style.setProperty('--played',(duration?100*video.currentTime/duration:0)+'%');
        time.textContent=stamp(video.currentTime);end.textContent=duration?stamp(duration):'--:--';
    }
    function updatePlay(){
        setIcon(play,video.paused?'播放':'暂停',video.paused?'play':'pause');icons();
    }
    function updateVolume(){
        const silent=video.muted || !video.volume;
        setIcon(mute,silent?'取消静音':'静音',silent?'volume-x':'volume-2');volume.value=silent?0:video.volume;
        percent.textContent=Math.round(Number(volume.value)*100);icons();
    }
    function showAudioControls(){
        if(video.audioTracks){sound.hidden=video.audioTracks.length===0;return;}
        if(!video.captureStream)return;
        try{
            const stream=video.captureStream(),tracks=stream.getTracks();
            if(tracks.length)sound.hidden=!stream.getAudioTracks().length;
            tracks.forEach(track=>track.stop());
        }catch{/* Native track inspection may be unavailable for remote media. */}
    }
    if(frames)video.addEventListener('loadeddata',showAudioControls,{once:true});
    video.addEventListener('durationchange',clock);video.addEventListener('timeupdate',clock);
    video.addEventListener('ended',()=>{video.currentTime=0;clock();});
    video.addEventListener('play',updatePlay);video.addEventListener('pause',updatePlay);
    video.addEventListener('volumechange',updateVolume);
    video.addEventListener('fullscreenchange',()=>{video.controls=document.fullscreenElement===video;});
    clock();updatePlay();updateVolume();
    return controls;
}

export function batchVideoPreview(frame,video,ui){
    video.loop=true;video.disablePictureInPicture=true;
    const controls=videoTransport(video,{...ui,initialVolume:1});
    const status=ui.element('div','video-batch-playback-status');
    status.setAttribute('role','status');status.hidden=true;
    controls.inert=true;frame.append(controls,status);
    function updateStatus(){
        const code=video.error?.code;
        const missingPicture=video.readyState>=2 && Number.isFinite(video.duration) && video.duration>0 && (!video.videoWidth || !video.videoHeight);
        const blocked=frame.classList.contains('resource-preview-active') && code!==1 && code!==2 && (code===3 || code===4 || missingPicture);
        status.hidden=!blocked;
        if(blocked){
            const hevc=/\b(?:hevc|hvc1|hev1|h[.\s-]?265)\b/i.test(video.error?.message || '');
            status.textContent=hevc?'当前浏览器无法解码此 H.265 视频，请下载查看':'当前浏览器无法播放此视频格式，请下载查看';
            video.pause();
        }
    }
    for(const event of ['loadedmetadata','loadeddata','playing','resize','error'])video.addEventListener(event,updateStatus);
    function preview(active){
        if(frame.classList.contains('resource-preview-active')===active)return;
        frame.classList.toggle('resource-preview-active',active);controls.inert=!active;
        updateStatus();
        if(active){
            video.currentTime=0;video.volume=1;video.muted=false;
            if(status.hidden)video.play().catch(()=>{});
        }else{
            video.pause();video.currentTime=0;
        }
    }
    frame.onpointermove=e=>{if(e.pointerType==='mouse')preview(true);};
    frame.onpointerleave=()=>preview(false);
}

// Keep transport state with the media element while the canvas rebuilds its selection UI.
export function resourceVideoPlayer(video,ui){
    const controls=videoTransport(video,ui);
    let attached,selected=false,active=false,timer;
    function preview(hovered){
        const next=selected || hovered;
        attached.classList.toggle('resource-preview-active',next);
        if(next===active)return;
        active=next;
        if(next && attached.isConnected && !document.fullscreenElement)video.play().catch(()=>{});
        else video.pause();
    }
    return {video,attach(frame,isSelected){
        clearTimeout(timer);attached=frame;selected=isSelected;frame.append(controls);
        frame.onpointerenter=()=>{clearTimeout(timer);timer=setTimeout(()=>preview(frame.matches(':hover')),300);};
        frame.onpointerleave=()=>{clearTimeout(timer);preview(false);};
        queueMicrotask(()=>{
            if(frame!==attached)return;
            if(!selected && !active && frame.matches(':hover'))frame.onpointerenter();
            else preview(frame.matches(':hover'));
        });
    }};
}
