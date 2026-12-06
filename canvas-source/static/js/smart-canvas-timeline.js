import {analyzeRhythm} from './smart-canvas-beats.js';
import {customAudioRanges,phraseBeatCuts,readAudioPhrases} from './smart-canvas-audio-cut.js';

export function mediaInstallControl(panel,actions,{label='安装剪辑媒体组件',description='此电脑需要 FFmpeg 与 FFprobe 来剪辑和导出',onReady}={}){
    const url='/api/ai-singer-b/media-runtime';
    const install=document.createElement('button');
    let timer,pending=false;
    async function refresh(){
        clearTimeout(timer);
        if(pending)return;
        pending=true;
        let state;
        try{const response=await fetch(url);if(!response.ok)return;state=await response.json();}catch{return;}finally{pending=false;}
        if(!(panel.open || panel.matches(':popover-open')))return;
        if(state.ready){install.remove();await onReady?.();return;}
        if(!state.platform_supported)return;
        const running=['queued','downloading','verifying','installing'].includes(state.install_state);
        install.disabled=running;
        install.textContent=running?(state.message || '正在安装媒体组件')+' '+state.progress+'%':state.install_state==='failed'?'重试安装媒体组件':label;
        install.title=state.message || description;
        if(!install.isConnected)actions.append(install);
        if(running)timer=setTimeout(refresh,1000);
    }
    install.onclick=async()=>{
        install.disabled=true;
        try{
            const response=await fetch(url+'/install',{method:'POST'});
            if(!response.ok)throw Error('媒体组件安装未开始');
            await refresh();
        }catch(e){install.textContent='重试安装媒体组件';install.title=e.message;install.disabled=false;}
    };
    return refresh;
}
export function basicVideoTrimSource(node,graph){
    if(node.type!=='edit' || node.subtitles?.length || node.cropRatio || (node.clips?.length || 0)>1)return null;
    const clip=node.clips?.[0];
    if(clip && (clip.speed ?? 1)!==1)return null;
    const incoming=graph.connections.filter(edge=>edge.to===node.id && (!clip || edge.from===clip.source));
    if(incoming.length!==1)return null;
    const source=graph.nodes.find(peer=>peer.id===incoming[0].from);
    if(!source?.url || !['video','edit'].includes(source.type))return null;
    return node.timelineMode==='video-trim' || node.title==='片段截取 · '+source.title?source:null;
}

export function isLegacyAudioMix(node){
    return node.type==='audio' && new Set(node.clips?.map(clip=>clip.source)).size>1;
}

export async function timeline(n,graph,saveChanges,exportTimeline,initialField){
    let sources;
    if(n.type==='edit'){
        const source=basicVideoTrimSource(n,graph);
        if(!source)throw Error('旧剪辑草稿仅支持下载已有成品');
        sources=[source];
    }else if(n.type==='audio'){
        const sourceIds=new Set(n.clips?.map(c=>c.source));
        if(isLegacyAudioMix(n))throw Error('旧多素材草稿仅支持下载已有成品');
        const connections=graph.connections.filter(e=>e.to===n.id);
        const connected=connections.map(e=>graph.nodes.find(v=>v.id===e.from)).filter(v=>v?.url && ['audio','video','edit'].includes(v.type));
        if(sourceIds.size)sources=[n,...connected].filter(v=>sourceIds.has(v.id) && (v.url || v.sourceUrl));
        else sources=n.url || n.sourceUrl?[n]:connected;
        if(sources.length>1)throw Error('请从单个素材打开音频编辑');
    }else throw Error('请选择视频片段或音频素材');
    if(!sources.length)throw Error('请先上传或连接音视频素材');
    if(!n.clips){n.clips=sources.map(s=>({source:s.id,start:0,end:0,speed:1,volume:1}));saveChanges();}
    const dialog=document.createElement('dialog');dialog.className='timeline-dialog';document.body.append(dialog);
    const head=document.createElement('form');head.method='dialog';head.innerHTML='<strong></strong><button>关闭</button>';head.querySelector('strong').textContent=n.type==='audio'?'音频编辑':'片段截取';
    const tracks=document.createElement('div'),actions=document.createElement('div'),status=document.createElement('output');
    const preview=document.createElement(n.type==='audio'?'audio':'video');preview.controls=true;preview.style.cssText='max-height:30vh;max-width:100%';
    const mediaUrl=s=>(s.id===n.id && s.sourceUrl) || s.url;
    let previewClip;
    function previewSource(source,clip,time=clip?.start || 0){
        previewClip=clip;
        if(preview.getAttribute('src')!==mediaUrl(source))preview.src=mediaUrl(source);
        preview.currentTime=time;
        preview.playbackRate=clip?.speed || 1;
        preview.volume=Math.min(1,clip?.volume ?? 1);
    }
    preview.ontimeupdate=()=>{
        if(!preview.paused && previewClip?.end && preview.currentTime>=previewClip.end){
            preview.pause();preview.currentTime=previewClip.end;
        }
    };
    const first=sources.find(s=>s.id===n.clips[0]?.source) || sources[0];
    previewSource(first,n.clips[0]);
    dialog.append(head,preview,tracks,actions,status);dialog.showModal();
    mediaInstallControl(dialog,actions)();
    const command=(caption,fn)=>{const b=document.createElement('button');b.textContent=caption;b.onclick=fn;return b;};
    const positions=[],lengths=new Map(),starts=new Map();
    let copiedClip;
    const historyKeys=['clips'],past=[],future=[];
    const snapshot=()=>structuredClone(Object.fromEntries(historyKeys.filter(key=>key in n).map(key=>[key,n[key]])));
    let last=snapshot(),editing=null;
    const undo=command('撤销',()=>restore(past,future)),redo=command('重做',()=>restore(future,past));
    const refreshHistory=()=>{undo.disabled=!past.length;redo.disabled=!future.length;};
    function changed(field){
        const next=snapshot();
        if(JSON.stringify(next)!==JSON.stringify(last)){
            if(!field || field!==editing){past.push(last);if(past.length>100)past.shift();}
            last=next;future.length=0;editing=field;refreshHistory();
        }
        saveChanges();
    }
    function restore(from,to){
        if(!from.length)return;
        const index=Math.max(0,n.clips.indexOf(previewClip)),head=Number(ruler.value);
        preview.pause();to.push(last);last=from.pop();editing=null;
        for(const key of historyKeys){if(key in last)n[key]=structuredClone(last[key]);else delete n[key];}
        previewClip=n.clips[Math.min(index,n.clips.length-1)];
        draw();
        if(!ruler.disabled)seekTimeline(Math.min(head,Number(ruler.max)),false);
        else if(previewClip){const source=sources.find(s=>s.id===previewClip.source);if(source)previewSource(source,previewClip);}
        else {preview.removeAttribute('src');preview.load();}
        refreshHistory();saveChanges();
    }
    dialog.addEventListener('focusout',()=>{editing=null;});
    dialog.addEventListener('keydown',event=>{
        if(event.isComposing || !(event.ctrlKey || event.metaKey) || event.altKey)return;
        const key=event.key.toLowerCase();if(!['z','y'].includes(key))return;
        event.preventDefault();event.stopPropagation();
        if(key==='y' || event.shiftKey)restore(future,past);else restore(past,future);
    });
    const navigation=document.createElement('section');navigation.className='timeline-navigation';navigation.setAttribute('aria-label','时间线定位');
    const bar=document.createElement('div'),clock=document.createElement('output'),scale=document.createElement('div'),ruler=document.createElement('input');
    bar.className='timeline-navigation-tools';scale.className='timeline-scale';
    ruler.type='range';ruler.min='0';ruler.step='.01';ruler.value='0';ruler.setAttribute('aria-label','时间线播放头');
    const snap=command('吸附',()=>snap.setAttribute('aria-pressed',String(snap.getAttribute('aria-pressed')!=='true')));
    snap.title='播放头吸附到片段边界';snap.setAttribute('aria-pressed','true');
    function timecode(seconds){
        const frames=Math.round(Math.max(0,seconds)*25),pad=i=>String(i).padStart(2,'0');
        return pad(Math.floor(frames/1500))+':'+pad(Math.floor(frames/25)%60)+':'+pad(frames%25);
    }
    function showHead(t){
        if(!Number.isFinite(t))t=0;
        ruler.value=String(Math.max(0,Math.min(t,Number(ruler.max))));
        clock.textContent=timecode(Number(ruler.value))+' / '+timecode(Number(ruler.max));
    }
    function syncHead(){
        if(starts.has(previewClip))showHead(starts.get(previewClip)+(preview.currentTime-(previewClip.start || 0))/(previewClip.speed || 1));
    }
    function clipDuration(clip){return ((clip.end || lengths.get(clip.source))-(clip.start || 0))/(clip.speed || 1);}
    function seekTimeline(position,withSnap){
        const max=Number(ruler.max);
        if(!Number.isFinite(max) || !max)return;
        let t=Math.min(max,Math.max(0,position));
        if(withSnap && snap.getAttribute('aria-pressed')==='true'){
            const points=[0,max];
            for(const c of n.clips)points.push(starts.get(c),starts.get(c)+clipDuration(c));
            const nearest=points.filter(Number.isFinite).reduce((p,v)=>Math.abs(v-t)<Math.abs(p-t)?v:p,0);
            const threshold=Math.min(.2,Math.max(.04,max*9/Math.max(1,ruler.clientWidth)));
            if(Math.abs(nearest-t)<=threshold)t=nearest;
        }
        const clip=n.clips.filter(c=>starts.get(c)<=t+.00001).at(-1);
        const source=sources.find(s=>s.id===clip?.source);
        if(source){preview.pause();previewSource(source,clip,(clip.start || 0)+Math.max(0,Math.min(clipDuration(clip),t-starts.get(clip)))*(clip.speed || 1));}
        showHead(t);
    }
    ruler.oninput=()=>seekTimeline(Number(ruler.value),true);
    for(const event of ['timeupdate','seeked','loadedmetadata'])preview.addEventListener(event,syncHead);
    bar.append(undo,redo,snap,clock);navigation.append(bar,ruler,scale);dialog.insertBefore(navigation,tracks);refreshHistory();
    function updateRuler(duration){
        ruler.disabled=!(Number.isFinite(duration) && duration>0);ruler.max=ruler.disabled?'0':String(duration);scale.replaceChildren();
        if(!ruler.disabled){
            const step=[.2,.5,1,2,5,10,20,30,60,120,300,600].find(s=>duration/s<=7) || 900;
            for(let i=0;i<duration-step*.3;i+=step){
                const mark=document.createElement('span');mark.style.left=100*i/duration+'%';mark.textContent=Number(i.toFixed(1))+'s';scale.append(mark);
            }
        }
        showHead(Number(ruler.value));syncHead();
    }
    function updatePositions(){
        let offset=0;starts.clear();
        for(const [i,clip] of n.clips.entries()){
            starts.set(clip,offset);
            positions[i].textContent=Number.isFinite(offset)?'片段起点 '+Number(offset.toFixed(2))+' 秒':'片段起点待计算';
            offset+=((clip.end || lengths.get(clip.source))-(clip.start || 0))/(clip.speed || 1);
        }
        updateRuler(offset);
    }
    const probes=[];
    function draw(){
        const head=Number(ruler.value);
        tracks.replaceChildren();
        positions.length=0;
        for(const [i,clip] of n.clips.entries()){
            const row=document.createElement('fieldset'),label=document.createElement('legend');
            label.textContent=(i+1)+' · '+(clip.transcript || sources.find(s=>s.id===clip.source)?.title || '来源已断开');row.append(label);
            const position=document.createElement('small');positions.push(position);row.append(position);
            const source=sources.find(s=>s.id===clip.source);
            const options=[['start','素材入点（秒）'],['end','素材出点（0 为结尾）']];
            if(n.type==='audio')options.push(['speed','倍速']);
            options.push(['volume','音量']);
            for(const [key,title] of options){
                const l=document.createElement('label');l.textContent=title;const input=document.createElement('input');input.type='number';input.step='.1';input.min=key==='speed'?'.5':'0';if(['volume','speed'].includes(key))input.max='2';
                input.dataset.field=key;input.value=clip[key] ?? (['speed','volume'].includes(key)?1:0);input.oninput=()=>{clip[key]=Number(input.value);changed(input);updatePositions();};l.append(input);row.append(l);
            }
            row.append(command('预览',()=>{if(!source)return;previewSource(source,clip);preview.play().catch(e=>status.textContent=e.message);}));
            if(n.type==='audio')row.append(command('在播放头切分',()=>{
                    const point=preview.currentTime,end=clip.end || preview.duration;
                    if(!source || previewClip!==clip || !(point>(clip.start || 0) && point<end)){status.textContent='请先预览此片段，将播放头移到片段内';return;}
                    const right={...clip,start:point,fadeIn:0};
                    n.clips.splice(i,1,{...clip,end:point},right);previewClip=right;status.textContent='';changed();draw();
                }),
                command('复制片段',()=>{copiedClip={...clip};status.textContent='已复制片段';}),
                command('上移',()=>{if(i){n.clips.splice(i-1,0,n.clips.splice(i,1)[0]);changed();draw();}}),command('移除',()=>{n.clips.splice(i,1);changed();draw();}));tracks.append(row);
        }
        updatePositions();
        if(!n.clips.includes(previewClip)){
            if(!ruler.disabled)seekTimeline(head,false);
            else {preview.pause();previewClip=null;preview.removeAttribute('src');preview.load();}
        }
    }
    for(const source of sources){
        const probe=document.createElement(source.type==='audio'?'audio':'video');probe.preload='metadata';
        probe.onloadedmetadata=()=>{lengths.set(source.id,probe.duration);if(dialog.open)updatePositions();};
        probe.src=mediaUrl(source);probes.push(probe);
    }
    const select=document.createElement('select');sources.forEach(s=>select.add(new Option(s.title,s.id)));
    if(n.type==='audio'){
        const controls=document.createElement('div'),interval=document.createElement('select');
        const instruction=document.createElement('input');
        instruction.setAttribute('aria-label','自定义切分指令');
        instruction.placeholder='例如：截取0–2秒，或在第5和12秒切开';
        const custom=command('应用自定义切分',()=>{
            const clip=previewClip,i=n.clips.indexOf(clip),source=sources.find(s=>s.id===clip?.source);
            if(i<0 || !source){status.textContent='请先选择要切分的片段';return;}
            try{
                const ranges=customAudioRanges(instruction.value,clip.start || 0,clip.end || lengths.get(clip.source) || preview.duration);
                if(n.clips.length-1+ranges.length>60)throw Error('时间线最多支持 60 段');
                const parts=ranges.map(([start,end])=>({...clip,start,end}));
                n.clips.splice(i,1,...parts);previewSource(source,parts[0]);changed();draw();
                status.textContent='已保留 '+parts.length+' 段';
            }catch(error){status.textContent=error.message;}
        });
        interval.setAttribute('aria-label','节拍切分间隔');
        for(const count of [1,2,4,8,16])interval.add(new Option('每 '+count+' 拍',String(count)));
        interval.value='4';let suggestion;
        const controller=new AbortController();dialog.addEventListener('close',()=>controller.abort(),{once:true});
        const phrases=command('识别歌词与对白',()=>analyzeClip('phrases'));
        const smart=command('智能切分',()=>analyzeClip('smart'));
        const analyze=command('识别节拍',()=>analyzeClip('beats')),lines=document.createElement('ol');
        async function analyzeClip(mode){
            const transcribe=mode!=='beats';
            const clip=previewClip,index=n.clips.indexOf(clip),source=sources.find(s=>s.id===clip?.source);
            if(index<0 || !source){status.textContent='请先预览要切分的音频片段';return;}
            const url=mediaUrl(source),start=clip.start || 0,end=clip.end || 0;
            suggestion=null;apply.disabled=true;analyze.disabled=phrases.disabled=smart.disabled=true;lines.replaceChildren();
            status.textContent=mode==='smart'?'正在识别语句与节拍…':transcribe?'正在识别歌词与对白…':'正在识别节拍…';
            try{
                let result;
                if(transcribe){
                    const segments=await readAudioPhrases(url,controller.signal,mode==='smart');
                    result={segments:segments.filter(s=>s.end>start && (!end || s.start<end))};
                    if(mode==='smart'){
                        let rhythm;
                        try{rhythm=await analyzeRhythm(url,start,end,controller.signal);}
                        catch(error){if(!result.segments.length || !error.message.includes('未检测到稳定节拍'))throw error;}
                        if(result.segments.length)result.points=rhythm?.points || [];
                        else result=rhythm;
                    }else if(!result.segments.length)throw Error('当前片段没有可识别的歌词或对白');
                }else result=await analyzeRhythm(url,start,end,controller.signal);
                if(!dialog.open || n.clips[index]!==clip || mediaUrl(source)!==url)return;
                suggestion={...result,clip,start,end,url,mode};apply.disabled=false;
                interval.hidden=Boolean(result.segments);apply.textContent=mode==='smart'?'应用智能切分':transcribe?'按语句切分':'按节拍切分';
                if(result.segments){
                    for(const seg of result.segments){const line=document.createElement('li');line.textContent=seg.start.toFixed(2)+' 秒 · '+seg.text;lines.append(line);}
                    status.textContent='识别到 '+result.segments.length+' 句'+(mode==='smart'?'、'+result.points.length+' 个节拍':'');
                }else status.textContent='约 '+result.bpm+' BPM，检测到 '+result.points.length+' 个节拍';
            }catch(error){if(dialog.open)status.textContent=error.message;}finally{analyze.disabled=phrases.disabled=smart.disabled=false;}
        }
        const apply=command('按节拍切分',()=>{
            if(!suggestion)return;
            const {clip,start,end,url,points,segments}=suggestion,source=sources.find(s=>s.id===clip.source),i=n.clips.indexOf(clip);
            if(i<0 || previewClip!==clip || !source || mediaUrl(source)!==url || (clip.start || 0)!==start || (clip.end || 0)!==end){
                status.textContent='片段已变更，请重新识别';apply.disabled=true;return;
            }
            const stop=end || lengths.get(clip.source) || preview.duration;
            if(!Number.isFinite(stop)){status.textContent='正在读取源音频时长';return;}
            const candidates=segments?phraseBeatCuts(segments,points || [],start,stop):points.filter((_,j)=>(j+1)%Number(interval.value)===0);
            const cuts=[...new Set(candidates.filter(p=>p>start+.06 && p<stop-.06))];
            if(!cuts.length){status.textContent='当前片段内没有可用的切分点';return;}
            if(n.clips.length+cuts.length>60){status.textContent='时间线最多 60 段，请增大间隔或缩短片段';return;}
            const parts=[start,...cuts].map((p,j)=>({...clip,start:p,end:cuts[j] ?? end,
                ...(segments?{transcript:segments[j===0?0:candidates.indexOf(p)+1].text}:{})}));
            n.clips.splice(i,1,...parts);suggestion=null;apply.disabled=true;previewSource(source,parts[0]);changed();draw();
            status.textContent='已切分为 '+parts.length+' 段';
        });
        apply.disabled=true;controls.append(analyze,phrases,smart,interval,apply,lines);
        const customControls=document.createElement('div');customControls.append(instruction,custom);
        actions.append(customControls,controls);
        if(initialField==='beats')analyze.focus();
        if(initialField==='smart')smart.focus();
        if(initialField==='custom')instruction.focus();
    }
    if(n.type==='audio'){
        const wave=document.createElement('canvas');wave.width=600;wave.height=64;wave.style.cssText='width:100%;height:48px';wave.setAttribute('aria-label','源音频波形');
        dialog.insertBefore(wave,tracks);
        const controller=new AbortController();dialog.addEventListener('close',()=>controller.abort(),{once:true});
        (async()=>{let audio;try{
            const response=await fetch(preview.src,{signal:controller.signal});if(!response.ok)return;
            if(Number(response.headers.get('content-length'))>32*1024*1024)return;
            const bytes=await response.arrayBuffer();if(bytes.byteLength>32*1024*1024 || !dialog.open)return;
            audio=new AudioContext();const decoded=await audio.decodeAudioData(bytes),samples=decoded.getChannelData(0),ctx=wave.getContext('2d');
            ctx.fillStyle='#9bbfc0';for(let x=0;x<wave.width;x++){
                const begin=Math.floor(samples.length*x/wave.width),end=Math.floor(samples.length*(x+1)/wave.width);
                let peak=0;for(let j=begin;j<end;j+=Math.max(1,Math.floor((end-begin)/100)))peak=Math.max(peak,Math.abs(samples[j]));
                ctx.fillRect(x,32-31*peak,1,Math.max(1,62*peak));
            }
            wave.onclick=e=>{const r=wave.getBoundingClientRect();preview.currentTime=(e.clientX-r.left)/r.width*decoded.duration;};
        }catch{wave.remove();}finally{if(audio)await audio.close();}})();
    }
    if(n.type==='audio')actions.append(select,command('添加片段',()=>{n.clips.push({source:select.value,start:0,end:0,speed:1,volume:1});changed();draw();}),
        command('粘贴到播放头',()=>{
            const index=n.clips.indexOf(previewClip),point=preview.currentTime;
            if(!copiedClip || index<0){status.textContent='请先复制片段并选择播放位置';return;}
            const start=previewClip.start || 0,end=previewClip.end || preview.duration;
            if(!Number.isFinite(end)){status.textContent='正在读取素材时长';return;}
            const paste={...copiedClip,fadeIn:0};
            if(point<=start+.02)n.clips.splice(index,0,paste);
            else if(point>=end-.02)n.clips.splice(index+1,0,paste);
            else{const right={...previewClip,start:point,fadeIn:0};previewClip.end=point;n.clips.splice(index+1,0,paste,right);}
            changed();draw();status.textContent='已粘贴片段';
        }));
    const save=command('导出',async()=>{save.disabled=true;try{
        if(n.type==='audio' && n.url && !n.sourceUrl)n.sourceUrl=n.url;
        changed();await exportTimeline(n);draw();status.textContent='已保存到节点';
    }catch(e){status.textContent=e.message;}finally{save.disabled=false;}});actions.append(save);
    draw();if(initialField)tracks.querySelector('[data-field="'+initialField+'"]')?.focus();
    dialog.addEventListener('close',()=>{preview.pause();for(const probe of probes){probe.removeAttribute('src');probe.load();}dialog.remove();},{once:true});
}
