import {showPreviewWatermark} from './smart-canvas-image-download.js';

function timestamp(value){
    const seconds=Number.isFinite(value)?Math.floor(value):0;
    return Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
}

export function openVideoResultPreview(source,inline,{element,icon,icons,generated}){
    const url=source.url,focus=document.activeElement,start=inline?.currentTime || 0,resume=inline && !inline.paused;
    const dialog=element('dialog','result-video-preview'),head=element('header'),stage=element('div','result-video-stage');
    const video=element('video'),controls=element('div','result-video-controls'),row=element('div','result-video-row');
    const title=source.title || '视频',events=new AbortController(),options={signal:events.signal},overflow=document.body.style.overflow;
    dialog.setAttribute('aria-label',title+'预览');
    stage.tabIndex=0;stage.setAttribute('role','region');stage.setAttribute('aria-label','视频播放器');
    function action(label,glyph,run){
        const b=element('button');b.type='button';b.setAttribute('aria-label',label);b.title=label;
        b.append(icon(glyph));b.onclick=run;return b;
    }
    function glyph(button,label,name){
        button.setAttribute('aria-label',label);button.title=label;button.replaceChildren(icon(name));icons();
    }
    const close=action('关闭 (ESC)','x',()=>dialog.close());head.append(element('span','',title),close);
    const toggle=()=>{if(video.paused)video.play().catch(()=>{});else video.pause();};
    const play=action('播放','play',toggle),time=element('span','result-video-time');
    const more=action('更多播放选项','ellipsis',()=>menu(more.getAttribute('aria-expanded')!=='true'));
    const actions=element('div','result-video-extra');
    function menu(open){more.setAttribute('aria-expanded',String(open));actions.classList.toggle('open',open);}
    menu(false);
    const speed=element('button','','1x');speed.type='button';speed.title='播放速度';speed.setAttribute('aria-label','播放速度');
    speed.onclick=()=>{const rates=[1,1.5,2];video.playbackRate=rates.find(rate=>rate>video.playbackRate) || 1;};
    video.onratechange=()=>{speed.textContent=video.playbackRate+'x';};
    const sound=element('div','result-video-sound');
    const mute=action('静音','volume-2',()=>{if(video.muted && !video.volume)video.volume=.5;video.muted=!video.muted;});
    const volume=element('input'),pct=element('output'),level=element('div');
    volume.type='range';volume.min=0;volume.max=1;volume.step=.01;volume.value=1;volume.setAttribute('aria-label','音量');
    volume.setAttribute('aria-orientation','vertical');
    volume.oninput=()=>{video.volume=volume.valueAsNumber;video.muted=!video.volume;};
    video.onvolumechange=()=>{const silent=video.muted||!video.volume;glyph(mute,silent?'取消静音':'静音',silent?'volume-x':'volume-2');
        volume.value=silent?0:video.volume;pct.value=String(Math.round(volume.valueAsNumber*100));
        try{localStorage.setItem('canvas-video-volume',String(video.volume));localStorage.setItem('canvas-video-muted',String(video.muted));}catch{}};
    pct.value='100';level.append(pct,volume);sound.append(mute,level);actions.append(speed,sound);
    try{
        const saved=localStorage.getItem('canvas-video-volume'),level=Number(saved);
        if(saved!==null && Number.isFinite(level) && level>=0 && level<=1)video.volume=level;
        video.muted=localStorage.getItem('canvas-video-muted')==='true';
    }catch{}
    const screen=action('全屏','maximize-2',async()=>{
        if(document.fullscreenElement===stage)await document.exitFullscreen().catch(()=>{});
        else if(document.fullscreenEnabled)await stage.requestFullscreen().catch(()=>{});
        else video.webkitEnterFullscreen?.();
    });
    document.addEventListener('fullscreenchange',()=>{const full=document.fullscreenElement===stage;glyph(screen,full?'退出全屏':'全屏',full?'minimize-2':'maximize-2');wake();},options);
    const seek=element('input','result-video-seek');seek.type='range';seek.min=0;seek.step='any';seek.value=0;seek.setAttribute('aria-label','播放进度');
    seek.oninput=()=>{if(video.readyState>=1)video.currentTime=seek.valueAsNumber;};
    function clock(){
        const t=video.currentTime,length=video.duration,known=Number.isFinite(length)&&length>0;
        time.textContent=timestamp(t)+' / '+timestamp(length);seek.disabled=!known;seek.max=known?length:0;seek.value=t;
        seek.style.setProperty('--played',(known?100*t/length:0)+'%');
    }
    video.playsInline=true;video.preload='auto';video.autoplay=true;
    if(inline?.poster || source.poster)video.poster=inline?.poster || source.poster;
    video.loop=!inline;
    video.onloadedmetadata=()=>{if(Number.isFinite(start)&&start>0)video.currentTime=Math.min(start,video.duration);clock();
        if(!inline && video.videoWidth && video.videoHeight){
            dialog.style.setProperty('--media-width',video.videoWidth+'px');
            dialog.style.setProperty('--media-ratio',video.videoWidth/video.videoHeight);
        }
        if(video.audioTracks)sound.hidden=!video.audioTracks.length;};
    video.onloadeddata=()=>{
        if(!video.audioTracks && typeof video.captureStream==='function'){
            try{const stream=video.captureStream(),tracks=stream.getTracks();
                if(tracks.length)sound.hidden=!stream.getAudioTracks().length;tracks.forEach(t=>t.stop());
            }catch{/* Some media sources cannot be inspected. */}
        }
    };
    video.onplay=()=>{glyph(play,'暂停','pause');controls.classList.remove('paused');};video.onpause=()=>{glyph(play,'播放','play');controls.classList.add('paused');};
    video.onended=()=>{video.currentTime=0;clock();glyph(play,'播放','play');controls.classList.add('paused');};
    video.ontimeupdate=video.ondurationchange=clock;video.onclick=toggle;
    let timer;
    function wake(){
        dialog.classList.remove('idle');clearTimeout(timer);timer=setTimeout(()=>dialog.classList.add('idle'),3000);
    }
    dialog.onpointermove=wake;dialog.oncontextmenu=e=>e.preventDefault();
    const shortcuts=new Set([' ','k','m','f','ArrowLeft','j','ArrowRight','l','ArrowUp','ArrowDown','<','>']);
    let pressedKey;
    function playerKey(e){
        if(e.altKey || e.ctrlKey || e.metaKey || !shortcuts.has(e.key))return;
        if(e.target instanceof HTMLInputElement || (e.key===' ' && e.target.closest('button')))return;
        e.preventDefault();e.stopPropagation();
        if(e.type==='keydown'){pressedKey=e.key;return;}
        if(pressedKey!==e.key)return;
        pressedKey=null;
        switch(e.key){
            case ' ':case 'k':toggle();break;
            case 'm':mute.click();break;
            case 'f':screen.click();break;
            case 'j':case 'ArrowLeft':case 'l':case 'ArrowRight':
                if(Number.isFinite(video.duration))video.currentTime=Math.max(0,Math.min(video.duration,video.currentTime+(['j','ArrowLeft'].includes(e.key)?-10:10)));
                break;
            case 'ArrowUp':case 'ArrowDown':
                video.volume=Math.max(0,Math.min(1,video.volume+(e.key==='ArrowUp'?.025:-.025)));
                if(video.volume>0)video.muted=false;
                break;
            case '<':case '>':
                video.playbackRate=Math.max(.25,Math.min(2,video.playbackRate+(e.key==='>'?.25:-.25)));break;
        }
        wake();
    }
    stage.onkeydown=stage.onkeyup=playerKey;
    dialog.onpointerdown=e=>{wake();if(!actions.contains(e.target)&&!more.contains(e.target))menu(false);};
    dialog.onkeydown=e=>{
        wake();
        if(!inline && e.key==='Escape'){e.preventDefault();e.stopPropagation();dialog.close();return;}
        if(e.key==='Escape'&&more.getAttribute('aria-expanded')==='true'){e.preventDefault();e.stopPropagation();menu(false);more.focus();}
    };
    dialog.onclose=()=>{
        clearTimeout(timer);events.abort();const position=video.readyState>=1?video.currentTime:start;
        video.pause();video.removeAttribute('src');video.load();dialog.remove();
        if(!inline)document.body.style.overflow=overflow;
        if(inline?.isConnected && inline.getAttribute('src')===url && inline.readyState>=1){
            if(Number.isFinite(position))inline.currentTime=position;
            if(resume)inline.play().catch(()=>{});
        }
        if(focus?.isConnected)focus.focus({preventScroll:true});
    };
    row.append(play,time,more,actions,screen);controls.append(row,seek);stage.append(video,controls);
    if(inline)dialog.append(head,stage);
    else{
        const frame=element('div','node-video-preview-frame');dialog.classList.add('node-video-preview');document.body.style.overflow='hidden';
        if(generated && showPreviewWatermark())stage.append(element('small','image-result-badge','AI生成'));
        close.setAttribute('aria-label','关闭');frame.append(stage,close);dialog.append(frame);
        dialog.onclick=e=>{if(e.target===dialog)dialog.close();};
    }
    document.body.append(dialog);inline?.pause();dialog.showModal();video.src=url;clock();icons();wake();video.play().catch(()=>{});
    return dialog;
}
