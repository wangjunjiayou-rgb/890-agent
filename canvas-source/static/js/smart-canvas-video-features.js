const titles = {
    'capture-first':'首帧', 'capture-last':'尾帧', crop:'画面裁切',
    opening:'创意片头', breakdown:'逐帧拉片', reverse:'视频提示词反推',
    'restore-background':'保留原片背景'
};

function regionPicker(stage, element, action, onChange) {
    const selection=element('div','video-feature-selection');
    stage.append(selection);
    let region,anchor;
    function show(next){
        region=next;
        Object.assign(selection.style,{left:region.x*100+'%',top:region.y*100+'%',
            width:region.width*100+'%',height:region.height*100+'%'});
        onChange(region.width*stage.clientWidth>=4 && region.height*stage.clientHeight>=4);
    }
    function point(event){
        const box=stage.getBoundingClientRect();
        return {x:Math.max(0,Math.min(1,(event.clientX-box.left)/box.width)),
            y:Math.max(0,Math.min(1,(event.clientY-box.top)/box.height))};
    }
    const initial=action==='restore-background'?{x:.3,y:.3,width:.4,height:.4}:
        {x:.1,y:.1,width:.8,height:.8};
    show(initial);
    stage.tabIndex=0;
    stage.setAttribute('aria-label','拖动框选范围，使用方向键移动选区');
    stage.onpointerdown=event=>{
        if(event.button!==0)return;
        anchor=point(event);
        stage.setPointerCapture(event.pointerId);
        show({...anchor,width:0,height:0});
    };
    stage.onpointermove=event=>{
        if(!anchor)return;
        const p=point(event);
        show({x:Math.min(anchor.x,p.x),y:Math.min(anchor.y,p.y),
            width:Math.abs(anchor.x-p.x),height:Math.abs(anchor.y-p.y)});
    };
    stage.onpointerup=()=>{anchor=null;};
    stage.onpointercancel=()=>{anchor=null;show(initial);};
    stage.onkeydown=event=>{
        const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
        if(!delta)return;
        event.preventDefault();
        const increment=event.shiftKey?.05:.01;
        show({...region,x:Math.min(1-region.width,Math.max(0,region.x+delta[0]*increment)),
            y:Math.min(1-region.height,Math.max(0,region.y+delta[1]*increment))});
    };
    const read=()=>region;
    read.show=show;
    return read;
}

export async function analyzeVideo(action, selected, invoke, ask){
    const {frames,duration,sound}=await invoke({action:'inspect'});
    const timing=frames.map((frame,index)=>'图'+(index+1)+'：'+frame.time+'秒').join('，');
    const reverse=action==='reverse';
    const instructions={
        分镜:'按能观察到的时间点、景别、风格与主体动作拆解镜头。',
        动态:'说明主体如何移动，并区分主体运动与镜头变化。',
        音乐:'根据实测音轨描述声音起伏，配乐建议单独标明。'
    };
    const task=reverse?'请根据视频写一段可直接复现该片的中文视频生成提示词，按实际可见顺序描述主体、动作、环境、运镜、风格和节奏；只输出提示词。':
        '请只输出所选维度的分析：'+selected.join('、')+'。'+selected.map(key=>instructions[key]).join('');
    const facts=reverse?sound+' 截图按所列时间抽样，不能用采样时间当作镜头切点。比较相邻样图，只写能观察到的位置、方向和动作变化。仅在画面足以确认时描述停留、运动速度或机位变化，尤其不能从最后一张图推断主体一直静止到片尾。不要从画面猜歌词、乐器或对白；音乐建议明确写为建议。':
        '截图是抽样，时间点不是精确切点。'+(selected.includes('音乐')?sound+' 不从画面猜歌词、乐器或对白。':'');
    const message=task+'\n视频长 '+duration.toFixed(2)+' 秒。'+timing+'。'+facts;
    const text=await ask({images:frames.map(f=>f.image),message});
    if(!text?.trim())throw Error('未收到分析结果，请重新尝试。');
    return {type:'text',title:titles[action],prompt:text.trim()};
}

export const breakdownLabels={storyboard:'分镜',cameraMoves:'动态',musicRef:'音乐'};

export function renderBreakdownCard(node,source,{element,button,model,busy,writable,setDimensions,start,stop,pick,upload,measure}){
    const card=element('section','breakdown breakdown-card');
    card.setAttribute('aria-label','逐帧拉片');
    const header=element('header');header.append(element('strong','','逐帧拉片'),element('small','',model));
    const info=element('div','breakdown-source-info'),meta=element('span');
    info.append(element('span','','视频素材'),meta);
    const media=element('div','video-feature-frame'),file=element('input');
    file.type='file';file.accept='video/*';file.hidden=true;
    const menu=element('div','breakdown-source-menu');menu.popover='auto';menu.setAttribute('aria-label','替换素材');
    const swap=button(source?.url?'':'添加视频素材',e=>{
        const box=swap.getBoundingClientRect();menu.showPopover({source:swap});
        menu.style.left=Math.max(0,Math.min(e.detail?e.clientX:box.left,innerWidth-menu.offsetWidth))+'px';
        menu.style.top=Math.max(0,Math.min(e.detail?e.clientY:box.bottom,innerHeight-menu.offsetHeight))+'px';
    },source?.url?'arrow-right-left':'video',source?.url?'breakdown-source-swap':'breakdown-empty');
    swap.disabled=!writable || busy;swap.setAttribute('aria-label',source?.url?'替换素材':'添加视频素材');swap.setAttribute('aria-haspopup','true');
    menu.append(button('上传视频',()=>{menu.hidePopover();file.click();},'upload'),button('从画布选择',()=>{menu.hidePopover();pick();},'mouse-pointer-square'));
    file.onchange=()=>{const active=file.files[0];file.value='';if(active)return upload(active);};
    const controls=element('div','video-feature-options'),footer=element('footer','video-feature-footer');
    const confirm=button('开始拉片',start,null,'preset-confirm');
    const dimensions=node.breakdownDimensions ?? Object.keys(breakdownLabels);
    let mediaReady=false;
    function refresh(){confirm.disabled=!writable || !mediaReady || !dimensions.length;}
    if(source?.url){
        const video=element('video');video.preload='metadata';video.muted=true;video.loop=true;video.playsInline=true;video.disablePictureInPicture=true;
        video.onloadedmetadata=()=>{
            mediaReady=Number.isFinite(video.duration)&&video.duration>0;
            const t=Math.floor(video.duration);
            if(mediaReady)meta.textContent=[Math.floor(t/60),t%60].map(v=>String(v).padStart(2,'0')).join(':')+' · '+video.videoWidth+'×'+video.videoHeight;
            if(video.videoWidth && video.videoHeight)media.style.aspectRatio=video.videoWidth+'/'+video.videoHeight;
            refresh();if(card.isConnected)measure(card.offsetHeight);
        };
        media.onmouseenter=()=>{if(!busy)video.play().catch(()=>{});};media.onmouseleave=()=>video.pause();
        video.src=source.url;media.append(video);
    }
    media.append(swap);
    for(const [key,label] of Object.entries(breakdownLabels)){
        const control=button(label,()=>setDimensions(dimensions.includes(key)?dimensions.filter(v=>v!==key):[...dimensions,key]));
        control.setAttribute('aria-pressed',String(dimensions.includes(key)));control.disabled=!writable || busy;controls.append(control);
    }
    if(busy){
        const running=element('span','breakdown-running','拉片中…'),cancel=button('取消',stop);
        running.setAttribute('role','status');cancel.disabled=!writable;footer.append(running,cancel);
    }else footer.append(confirm);
    const dimensionTitle=element('div','breakdown-section-title','拆解维度');
    card.append(header,info,media,dimensionTitle,controls);
    if(node.breakdownError){
        const message=element('div','video-feature-message');message.setAttribute('role','status');
        message.append(element('span','','拉片失败，请重试'));
        if(node.breakdownError!=='拉片失败，请重试')message.append(element('span','',node.breakdownError));
        card.append(message);
    }
    refresh();card.append(footer,file,menu);
    requestAnimationFrame(()=>{if(card.isConnected)measure(card.offsetHeight);});
    return card;
}

export async function runVideoFeature(action, source, ui){
    if(action==='matting')return (await import('./smart-canvas-video-vision.js')).openVideoMatting(source,ui);
    const {element,button,json,request,api,flush,deliver,graph,ask}=ui;
    const sourceUrl=source.url;
    const stillCurrent=()=>graph().nodes.includes(source) && source.url===sourceUrl;
    async function invoke(payload){
        await flush();
        if(!stillCurrent())throw Error('来源视频已改变，请重新选择。');
        return json(api+'/video-feature/'+encodeURIComponent(source.id),request('POST',{...payload,source_url:sourceUrl}));
    }
    async function append(result){
        if(!stillCurrent())throw Error('来源视频已改变，请重新选择。');
        await deliver(source,{title:titles[action],...result});
    }
    if(action==='opening'){
        const {openVideoOpening}=await import('./smart-canvas-video-opening.js');
        return openVideoOpening(source,{element,button,icons:ui.icons,invoke,append,saveDraft:draft=>{
            if(stillCurrent())ui.saveOpeningDraft(draft);
        }});
    }
    if(action==='crop'){
        const {openVideoCrop}=await import('./smart-canvas-video-crop.js');
        return openVideoCrop(source,{element,button,icons:ui.icons,invoke,append,stillCurrent});
    }
    if(action==='trim'){
        const {openVideoTrim}=await import('./smart-canvas-video-trim.js');
        return openVideoTrim(source,{element,button,icons:ui.icons,invoke,append,stillCurrent});
    }
    if(action==='result-check' || action==='result-check-silent'){
        const silent=action==='result-check-silent',extend=source.videoOperation?.type==='extend';
        const dialog=element('dialog','group-tool-dialog'),heading=extend?'检查续写连续性':'对齐原片时长';
        const header=element('header'),message=element('p','','正在核对原片和结果…'),footer=element('footer');
        message.setAttribute('role','status');dialog.setAttribute('aria-label',heading);
        if(!silent){
            header.append(element('strong','',heading),button('关闭',()=>dialog.close(),'x'));
            dialog.append(header,message,footer);document.body.append(dialog);
            dialog.onclose=()=>dialog.remove();dialog.showModal();ui.icons();
        }
        try{
            const check=await invoke({action:'check-result'});
            if(!stillCurrent() || source.videoOperation?.sourceUrl!==check.sourceUrl)return;
            if(!graph().nodes.some(s=>s.id===source.videoOperation.sourceId && s.url===check.sourceUrl))return;
            if(JSON.stringify(source.videoQuality)!==JSON.stringify(check))ui.saveCheck(check);
            if(silent || !dialog.open)return;
            if(extend){
                message.textContent=check.returnTime==null?'未检测到明确的片头回跳并重演原片的迹象。':
                    '疑似重复原片。续写的首帧接近原片末帧，但约 '+check.returnTime.toFixed(2)+' 秒处回到了原片开头，后续多个时点再次出现相同画面。';
            }else{
                message.textContent='原片视频轨 '+check.sourceDuration.toFixed(3)+' 秒，结果 '+check.resultDuration.toFixed(3)+' 秒。';
                if(check.framesToAdd){
                    message.textContent+=' 副本将延长最后一帧，补齐 '+check.framesToAdd+' 帧，并保留现有音轨。';
                    const align=button('另存补尾副本',async()=>{
                        align.disabled=true;
                        try{
                            const copy=await invoke({action:'align-duration'});
                            if(dialog.open){await append(copy);dialog.close();}
                        }catch(error){message.textContent=error.message;align.disabled=false;}
                    });footer.append(align);
                }else message.textContent+=Math.abs(check.sourceDuration-check.resultDuration)<.003?' 视频时长一致。':' 此差值或帧率不适合延长尾帧。';
            }
        }catch(error){if(silent)throw error;message.textContent=error.message;}
        return true;
    }
    if(action==='capture-first' || action==='capture-last'){
        await append(await invoke({action}));
        return true;
    }
    if(!titles[action])throw Error('未找到该视频工具。');
    const dialog=element('dialog','video-feature-dialog'),header=element('div','preset-library-head');
    dialog.setAttribute('aria-label',titles[action]);
    header.append(element('strong','',titles[action]),button('关闭',()=>dialog.close(),'x'));
    const stage=element('div','video-feature-frame'),video=element('video');
    video.preload='auto';video.playsInline=true;video.src=sourceUrl;
    stage.append(video);
    const timeline=element('input'),stamp=element('output','','0.00 秒');
    timeline.type='range';timeline.min='0';timeline.step='.01';timeline.value='0';timeline.disabled=true;
    timeline.setAttribute('aria-label','拖动定位到选择的帧');
    timeline.oninput=()=>{video.pause();video.currentTime=Number(timeline.value);};
    video.ontimeupdate=()=>{timeline.value=String(video.currentTime);stamp.value=video.currentTime.toFixed(2)+' 秒';};
    const transport=element('div','video-feature-transport');
    const play=button('播放',()=>video.paused?video.play():video.pause());
    video.onplay=()=>{play.textContent='暂停';};video.onpause=()=>{play.textContent='播放';};
    transport.append(play,timeline,stamp);
    const controls=element('div','video-feature-options'),message=element('p','video-feature-message');
    message.setAttribute('role','status');
    const cancel=button('取消',()=>dialog.close());
    const confirm=button('确定',submit,null,'preset-confirm');
    const footer=element('div','video-feature-footer');
    footer.append(cancel,confirm);
    dialog.append(header,stage,transport,controls,message,footer);
    let getRegion,validRegion=true,busy=false;
    const keyedRegions=[];
    function refresh(){
        confirm.disabled=busy || !Number.isFinite(video.duration) || !validRegion ||
            (action==='restore-background' && (!keyedRegions[0] || !keyedRegions[1]));
    }
    function label(name,input){
        const wrap=element('label','',name);wrap.append(input);controls.append(wrap);
    }
    if(action==='restore-background'){
        let active=0;
        const choose=index=>{
            if(!getRegion || !Number.isFinite(video.duration))return;
            if(validRegion)keyedRegions[active]={...getRegion()};
            else keyedRegions[active]=null;
            active=index;
            getRegion.show(keyedRegions[index] || keyedRegions[1-index] || {x:.3,y:.3,width:.4,height:.4});
            video.currentTime=index?Math.max(0,video.duration-.04):0;
            buttons.forEach((btn,i)=>btn.setAttribute('aria-pressed',String(index===i)));
            refresh();
        };
        const buttons=['首帧范围','尾帧范围'].map((name,index)=>button(name,()=>choose(index)));
        controls.append(element('span','','分别框选首尾帧的编辑范围。中间范围按直线移动，框外使用原片画面和原声。'),...buttons);
        buttons[0].setAttribute('aria-pressed','true');
        getRegion=regionPicker(stage,element,action,ok=>{
            validRegion=ok;
            if(getRegion)keyedRegions[active]=ok?{...getRegion()}:null;
            refresh();
        });
        keyedRegions[0]={...getRegion()};
        transport.hidden=true;
    }
    async function submit(){
        if(confirm.disabled)return;
        busy=true;refresh();video.pause();message.textContent='处理中…';
        try{
            const result=await invoke(action==='restore-background'?{action,region:keyedRegions[0],end_region:keyedRegions[1]}:{action,region:getRegion()});
            if(dialog.open){await append(result);dialog.close('applied');}
        }catch(error){message.textContent=error.message;}
        finally{busy=false;refresh();}
    }
    video.onloadedmetadata=()=>{
        timeline.max=String(video.duration);timeline.disabled=false;
        stage.style.width='min(100%, '+(48*video.videoWidth/video.videoHeight)+'vh)';
        validRegion=true;refresh();
    };
    video.onerror=()=>{message.textContent='无法读取来源视频。';refresh();};
    document.body.append(dialog);dialog.showModal();ui.icons();refresh();
    return new Promise(resolve=>{dialog.onclose=()=>{video.pause();video.removeAttribute('src');video.load();dialog.remove();resolve(dialog.returnValue==='applied');};});
}
