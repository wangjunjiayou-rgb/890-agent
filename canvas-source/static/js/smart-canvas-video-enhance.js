export function openVideoEnhance(source,{element,button,icons,flush,json,request,api,graph,deliver}){
    const original=source.url;
    const dialog=element('dialog','video-feature-dialog'),head=element('div','preset-library-head');
    dialog.setAttribute('aria-label','视频高清');
    const close=button('关闭',()=>dialog.close(),'x');
    head.append(element('strong','','视频高清'),close);
    const stage=element('div','video-feature-frame'),video=element('video');
    video.controls=true;video.preload='metadata';stage.append(video);
    const controls=element('div','video-feature-options'),size=element('output'),status=element('p','video-feature-message');
    status.setAttribute('role','status');
    function select(name,options,initial){
        const field=element('select'),label=element('label','',name);
        for(const [value,caption] of options)field.add(new Option(caption,value));
        field.value=initial;label.append(field);controls.append(label);return field;
    }
    const quality=select('本地增强',[['clean','时域降噪'],['detail','细节增强']],'clean');
    const scale=select('输出尺寸',[['1','原尺寸'],['2','2× 放大']],'2');
    controls.append(size);
    const footer=element('div','video-feature-footer'),cancel=button('取消',()=>dialog.close());
    const apply=button('开始增强',async()=>{
        if(apply.disabled)return;
        const stillCurrent=()=>graph().nodes.includes(source) && source.url===original;
        apply.disabled=scale.disabled=quality.disabled=true;
        status.textContent='正在本地增强视频…';
        try{
            await flush();
            if(!stillCurrent())throw Error('来源视频已变化，请重新选择');
            const result=await json(api+'/video-feature/'+encodeURIComponent(source.id),request('POST',{
                action:'enhance',source_url:original,quality:quality.value,scale:Number(scale.value)
            }));
            if(!dialog.open)return;
            if(!stillCurrent())throw Error('来源视频已变化，请重新选择');
            await deliver(source,{...result,title:'视频高清'});
            dialog.close('applied');
        }catch(error){if(dialog.open)status.textContent=error.message;}
        finally{scale.disabled=quality.disabled=false;showSize();}
    },null,'preset-confirm');
    function showSize(){
        const factor=Number(scale.value),w=Math.ceil(video.videoWidth*factor/2)*2,h=Math.ceil(video.videoHeight*factor/2)*2;
        apply.disabled=!w || !h || Math.max(w,h)>4096 || w*h>4096*2160;
        size.textContent=w && h?w+' × '+h+(apply.disabled?' · 超出 4K 范围':''):'';
    }
    video.onloadedmetadata=()=>{
        if(Math.max(video.videoWidth,video.videoHeight)*2>4096 || video.videoWidth*video.videoHeight*4>4096*2160)scale.value='1';
        showSize();
    };
    video.onerror=()=>{apply.disabled=true;status.textContent='无法读取来源视频';};
    scale.onchange=showSize;apply.disabled=true;video.src=original;
    footer.append(cancel,apply);dialog.append(head,stage,controls,status,footer);
    document.body.append(dialog);dialog.showModal();icons();
    return new Promise(resolve=>{dialog.onclose=()=>{
        video.pause();video.removeAttribute('src');video.load();dialog.remove();resolve(dialog.returnValue==='applied');
    };});
}
