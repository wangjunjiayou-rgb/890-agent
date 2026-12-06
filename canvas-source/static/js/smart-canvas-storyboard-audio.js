const rates=[.1,.5,1,1.5,2,3,4];
const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
const clock=t=>[Math.floor(t/60),Math.floor(t%60)].map(n=>String(n).padStart(2,'0')).join(':');
const playbackClock=t=>clock(t>0 && t<1?1:t);

function pcmWave(channels,rate){
    const frames=channels[0].length,bytes=frames*channels.length*2;
    if(bytes>0xffffffff-36)throw Error('音频超过 WAV 格式大小上限');
    const header=new DataView(new ArrayBuffer(44));
    function tag(offset,text){for(let i=0;i<text.length;i++)header.setUint8(offset+i,text.charCodeAt(i));}
    tag(0,'RIFF');header.setUint32(4,36+bytes,true);tag(8,'WAVE');tag(12,'fmt ');header.setUint32(16,16,true);
    header.setUint16(20,1,true);header.setUint16(22,channels.length,true);header.setUint32(24,rate,true);
    header.setUint32(28,rate*channels.length*2,true);header.setUint16(32,channels.length*2,true);
    header.setUint16(34,16,true);tag(36,'data');header.setUint32(40,bytes,true);
    const samples=new DataView(new ArrayBuffer(bytes));let offset=0;
    for(let i=0;i<frames;i++)for(const ch of channels){const v=clamp(ch[i],-1,1);samples.setInt16(offset,v*(v<0?32768:32767),true);offset+=2;}
    return new Blob([header,samples],{type:'audio/wav'});
}

export function trimAudioSamples(buffer,start,end){
    const rate=buffer.sampleRate;
    return trimAudioFrames(buffer,Math.floor(start*rate),Math.min(buffer.length,Math.ceil(end*rate)));
}
export function trimAudioFrames(buffer,first,last){
    const channels=Array.from({length:buffer.numberOfChannels},(_,i)=>buffer.getChannelData(i).subarray(first,last));
    return {blob:pcmWave(channels,buffer.sampleRate),duration:(last-first)/buffer.sampleRate};
}
async function editSamples(buffer,mode,start,end,rate,signal){
    if(mode==='trim')return trimAudioSamples(buffer,start,end);
    const sampleRate=buffer.sampleRate,channels=Array.from({length:buffer.numberOfChannels},(_,i)=>buffer.getChannelData(i));
    const length=Math.round(buffer.length/rate),windowSize=1024,hop=256,sourceHop=Math.round(hop*rate);
    if(length*channels.length*2>0xffffffff-36)throw Error('音频超过 WAV 格式大小上限');
    const output=channels.map(()=>new Float32Array(length)),weight=new Float32Array(length);
    const hann=Float32Array.from({length:windowSize},(_,i)=>(1-Math.cos(2*Math.PI*i/(windowSize-1)))/2);
    for(let out=0,src=0;out<length;out+=hop,src+=sourceHop){
        if(out%(256*512)===0){await new Promise(resolve=>setTimeout(resolve,0));signal.throwIfAborted();}
        const take=Math.min(windowSize,length-out);
        for(let j=0;j<take;j++)weight[out+j]+=hann[j];
        const available=Math.min(take,buffer.length-src);
        for(let ch=0;ch<channels.length;ch++)for(let j=0;j<available;j++)output[ch][out+j]+=channels[ch][src+j]*hann[j];
    }
    for(const ch of output)for(let i=0;i<length;i++)ch[i]=weight[i]>.0001?ch[i]/weight[i]:0;
    return {blob:pcmWave(output,sampleRate),duration:length/sampleRate};
}

export function editStoryboardAudio(url,mode,save,onDone,restoreFocus,mount){
    const trim=mode==='trim',title=trim?'音频截取':'变速';
    const dialog=document.createElement(mount?'section':'dialog'),request=new AbortController();
    dialog.className='story-audio-editor';dialog.setAttribute('aria-label',title);
    dialog.innerHTML='<div class="story-audio-player"><div class="story-audio-wave"><canvas aria-label="音频波形"></canvas><canvas class="story-audio-played" aria-hidden="true"></canvas><i class="story-audio-playhead" role="slider" tabindex="0" aria-label="播放位置" aria-valuemin="0"></i></div><div class="story-audio-transport"><span></span><button type="button" aria-label="播放" disabled>▶</button></div><small role="status"></small><button type="button" class="story-audio-retry" hidden>加载失败，点击重试</button></div><div class="story-audio-bar"><button type="button" aria-label="关闭">×</button><b></b><div class="story-audio-settings"></div><button class="confirm" type="button">确认</button></div>';
    const q=sel=>dialog.querySelector(sel),bar=q('.story-audio-bar'),settings=q('.story-audio-settings'),status=q('small'),confirm=q('.confirm');
    const wave=q('.story-audio-wave'),canvas=q('canvas'),played=q('.story-audio-played'),head=q('.story-audio-playhead'),play=q('[aria-label=播放]'),time=q('.story-audio-transport span'),retry=q('.story-audio-retry');
    const player=new Audio();player.preload='metadata';player.src=url;
    let buffer=null,start=0,end=0,rate=1,busy=false,closed=false,raf=0;
    let band,first,last,rangeText,spanLabel,speedSlider,speedField,slower,faster;
    q('b').textContent=title;bar.classList.toggle('speed',!trim);confirm.disabled=true;
    confirm.setAttribute('aria-label',trim?'生成截取音频':'确认变速');
    confirm.innerHTML=trim?'<span>生成</span>':'<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5m-7 7 7-7 7 7"/></svg>';
    function escape(e){if(e.key==='Escape' && e.target!==speedField){e.preventDefault();e.stopPropagation();close();}}
    function close(){if(closed)return;closed=true;request.abort();player.pause();player.removeAttribute('src');player.load();cancelAnimationFrame(raf);if(!mount)dialog.close();dialog.remove();restoreFocus?.();}
    q('[aria-label=关闭]').onclick=close;dialog.oncancel=e=>{e.preventDefault();close();};
    if(mount){
        mount.append(dialog);dialog.setAttribute('role','region');
        for(const type of ['pointerdown','click','dblclick','keydown'])dialog.addEventListener(type,e=>e.stopPropagation());
        document.addEventListener('keydown',escape,{capture:true,signal:request.signal});
        q('[aria-label=关闭]').focus({preventScroll:true});
    }else{
        dialog.onclick=e=>{if(e.target===dialog)close();};document.body.append(dialog);dialog.showModal();
    }
    const duration=()=>buffer?.duration || 0;
    function progress(){
        const t=Number.isFinite(player.currentTime)?player.currentTime:0;
        const percentage=duration()?clamp(t/duration(),0,1)*100:0;
        head.style.left=percentage+'%';head.setAttribute('aria-valuenow',t.toFixed(3));head.setAttribute('aria-valuemax',String(duration()));
        played.style.clipPath='inset(0 '+(100-percentage)+'% 0 0)';time.textContent=playbackClock(t/rate)+' / '+playbackClock(duration()/rate);
        if(trim && !player.paused && t>=end-.02){player.pause();player.currentTime=start;}
    }
    player.onplay=()=>{play.textContent='Ⅱ';play.setAttribute('aria-label','暂停');const tick=()=>{progress();if(!player.paused)raf=requestAnimationFrame(tick);};tick();};
    player.onpause=()=>{cancelAnimationFrame(raf);play.textContent='▶';play.setAttribute('aria-label','播放');progress();};
    player.ontimeupdate=progress;play.onclick=async()=>{if(!buffer)return;if(!player.paused)return player.pause();if(trim && (player.currentTime<start || player.currentTime>=end-.02))player.currentTime=start;
        try{await player.play();}catch(e){if(!closed)status.textContent=e.message;}};
    function seek(t){
        if(!buffer || busy)return;
        player.currentTime=clamp(t,trim?start:0,trim?end:duration());progress();
    }
    function seekPointer(x){const r=wave.getBoundingClientRect();seek((x-r.left)*duration()/r.width);}
    function seekDrag(e){
        if(e.button!==0 || !buffer || busy)return;
        e.preventDefault();e.stopPropagation();const el=e.currentTarget;el.setPointerCapture(e.pointerId);seekPointer(e.clientX);
        el.onpointermove=p=>{if(p.pointerId===e.pointerId)seekPointer(p.clientX);};
        el.onlostpointercapture=()=>{el.onpointermove=null;};
    }
    head.onpointerdown=seekDrag;
    head.onkeydown=e=>{
        if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
        e.preventDefault();e.stopPropagation();
        seek(e.key==='Home'?0:e.key==='End'?duration():player.currentTime+(e.key==='ArrowLeft'?-1:1)*(e.shiftKey?1:.05));
    };
    if(!trim)wave.onpointerdown=seekDrag;
    function renderRange(){
        const d=duration();if(!d)return;
        band.style.left=(100*start/d)+'%';band.style.width=(100*(end-start)/d)+'%';rangeText.textContent=clock(start)+' - '+clock(end);
        const span=end-start;spanLabel.textContent=(span>=10?span.toFixed(1).replace(/\.0$/,''):span.toFixed(2).replace(/\.00$/,''))+' s';
        for(const [el,value] of [[first,start],[last,end],[band,start]]){el.setAttribute('aria-valuenow',value.toFixed(3));el.setAttribute('aria-valuemax',String(d));}
    }
    if(trim){
        rangeText=document.createElement('output');settings.append(rangeText);
        function handle(name,cls){const el=document.createElement('span');el.className=cls;el.tabIndex=0;el.setAttribute('role','slider');el.setAttribute('aria-label',name);el.setAttribute('aria-valuemin','0');return el;}
        band=handle('移动截取范围','story-audio-band');first=handle('截取起点','start');last=handle('截取终点','end');
        spanLabel=document.createElement('span');spanLabel.className='story-audio-length';wave.append(band);band.append(first,last,spanLabel);
        function move(el,delta,a,b){
            const d=duration(),min=Math.min(.5,d);
            if(el===first)start=clamp(a+delta,0,b-min);
            else if(el===last)end=clamp(b+delta,a+min,d);
            else{start=clamp(a+delta,0,d-(b-a));end=start+(b-a);}
            renderRange();if(player.currentTime<start || player.currentTime>end)seek(player.currentTime);
        }
        for(const el of [band,first,last]){
            el.onpointerdown=e=>{
                if(e.button!==0 || !buffer || busy)return;
                e.stopPropagation();e.preventDefault();el.focus();el.setPointerCapture(e.pointerId);
                const x=e.clientX,w=wave.getBoundingClientRect().width,a=start,b=end;let dragged=false;
                el.onpointermove=p=>{if(p.pointerId!==e.pointerId)return;dragged ||= Math.hypot(p.clientX-x,p.clientY-e.clientY)>3;if(el!==band || dragged)move(el,(p.clientX-x)*duration()/w,a,b);};
                el.onpointerup=p=>{if(p.pointerId!==e.pointerId)return;if(el===band && !dragged)seekPointer(p.clientX);else if(el!==band && dragged)seek(start);};
                el.onlostpointercapture=()=>{el.onpointermove=null;el.onpointerup=null;};
            };
            el.onkeydown=e=>{
                if(!buffer || busy || !['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
                e.preventDefault();e.stopPropagation();const delta=e.key==='Home'?-duration():e.key==='End'?duration():(e.key==='ArrowRight'?1:-1)*(e.shiftKey?1:.05);
                move(el,delta,start,end);
            };
        }
    }else{
        settings.innerHTML='<span class="story-audio-endpoint">0.1x</span><span class="story-audio-rate-track"><i class="origin" aria-hidden="true"></i><i class="handle" aria-hidden="true"></i><input type="range" aria-label="变速滑块" min="0" max="6" step=".001"></span><span class="story-audio-endpoint">4.0x</span><span class="story-audio-rate-input"><input type="text" aria-label="播放速度" inputmode="decimal"><span class="story-audio-step"><button type="button" aria-label="提高速度">▴</button><button type="button" aria-label="降低速度">▾</button></span></span>';
        [speedSlider,speedField]=settings.querySelectorAll('input');[faster,slower]=settings.querySelectorAll('button');
        const track=speedSlider.parentElement;
        function setRate(value){
            if(!Number.isFinite(value))value=rate;
            rate=Math.round(clamp(value,.1,4)*100)/100;speedField.value=rate.toFixed(2)+'x';
            if(player.playbackRate!==rate)player.playbackRate=rate;
            progress();
            const i=rates.findIndex(v=>v>=rate);speedSlider.value=String(i===0?0:i-1+(rate-rates[i-1])/(rates[i]-rates[i-1]));
            track.style.setProperty('--fill',Number(speedSlider.value)/(rates.length-1));track.classList.toggle('past-origin',rate>=1);
            speedSlider.setAttribute('aria-valuetext',speedField.value);updateSteps();
        }
        function fieldRate(){const value=Number(speedField.value.trim().replace(/x$/i,''));return Number.isFinite(value)&&value>0?clamp(value,.1,4):rate;}
        function updateSteps(){const value=fieldRate();faster.disabled=value>=4;slower.disabled=value<=.1;}
        function step(n){setRate(Math.round((fieldRate()+n)*10)/10);}
        function slide(value,snap){
            let pos=clamp(value,0,rates.length-1);
            if(Math.abs(pos-Math.round(pos))<snap)pos=Math.round(pos);
            const i=Math.min(rates.length-2,Math.floor(pos));setRate(rates[i]+(rates[i+1]-rates[i])*(pos-i));
        }
        speedSlider.oninput=()=>slide(Number(speedSlider.value),.15);
        speedSlider.onpointerdown=e=>{
            if(e.button!==0)return;
            const rect=speedSlider.getBoundingClientRect(),width=Math.max(1,rect.width-12),x=e.clientX-rect.left-6;
            if(Math.abs(x-width*Number(speedSlider.value)/(rates.length-1))<=14)return;
            e.preventDefault();e.stopPropagation();slide(x/width*(rates.length-1),.15);
        };
        speedSlider.onpointerup=()=>{slide(Number(speedSlider.value),.35);speedSlider.blur();};
        speedSlider.onkeydown=e=>{if(['ArrowLeft','ArrowRight','ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();step(['ArrowRight','ArrowUp'].includes(e.key)?.1:-.1);}};
        speedField.onfocus=()=>speedField.select();speedField.oninput=updateSteps;speedField.onblur=()=>setRate(fieldRate());
        speedField.onkeydown=e=>{
            e.stopPropagation();
            if(e.key==='Escape' || e.key==='Enter'){e.preventDefault();speedField.blur();}
            else if(e.key==='ArrowUp'||e.key==='ArrowDown'){e.preventDefault();step(e.key==='ArrowUp'?.1:-.1);}
        };
        for(const button of [faster,slower])button.onmousedown=e=>e.preventDefault();
        faster.onclick=()=>step(.1);slower.onclick=()=>step(-.1);setRate(1);
    }
    confirm.onclick=async()=>{
        if(busy || !buffer)return;if(!trim && rate===1){close();return;}
        const suffix=trim?'截取':rate+'x';
        busy=true;confirm.disabled=true;confirm.setAttribute('aria-busy','true');status.textContent=trim?'正在生成截取音频，请稍候…':'正在生成变速音频，请稍候…';player.pause();
        try{
            const result=await editSamples(buffer,mode,start,end,rate,request.signal);request.signal.throwIfAborted();
            const id=await save(result.blob,result.duration,suffix,request.signal);
            if(!closed && id){close();onDone(id);}
        }catch(e){if(!closed)status.textContent=e.message;}
        finally{busy=false;if(!closed){confirm.disabled=false;confirm.removeAttribute('aria-busy');}}
    };
    async function load(){
        retry.hidden=true;status.textContent='正在读取音频…';
        try{
            const response=await fetch(url,{signal:request.signal});if(!response.ok)throw Error('无法读取音频（'+response.status+'）');
            const bytes=await response.arrayBuffer();request.signal.throwIfAborted();
            const context=new AudioContext();
            try{buffer=await context.decodeAudioData(bytes);}finally{await context.close();}
            if(closed)return;
            end=Math.min(duration(),Math.max(.5,duration()/3));if(trim)renderRange();progress();
            const w=played.width=canvas.width=Math.max(1,Math.round(wave.clientWidth)),h=played.height=canvas.height=64,ctx=canvas.getContext('2d');
            const channels=Array.from({length:buffer.numberOfChannels},(_,i)=>buffer.getChannelData(i)),peaks=[];let max=0;
            for(let x=0;x<w;x+=5){const lo=Math.floor(x*buffer.length/w),hi=Math.min(buffer.length,Math.ceil((x+5)*buffer.length/w));let peak=0;
                for(const data of channels)for(let i=lo;i<hi;i++)peak=Math.max(peak,Math.abs(data[i]));
                peaks.push(peak);max=Math.max(max,peak);
            }
            const playedCtx=played.getContext('2d');ctx.fillStyle='#b3b3b3';playedCtx.fillStyle='#262626';
            peaks.forEach((peak,i)=>{const height=Math.max(1,peak/(max||1)*h*.8);for(const layer of [ctx,playedCtx])layer.fillRect(i*5,(h-height)/2,2,height);});
            confirm.disabled=false;play.disabled=false;status.textContent='';
        }catch(e){if(!closed){status.textContent=e.message;retry.hidden=false;}}
    }
    retry.onclick=()=>{player.load();load();};load();
    return close;
}
