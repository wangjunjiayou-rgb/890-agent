export async function readDepthDraft(sourceUrl,player){
    if(!player || player.getAttribute('src')!==sourceUrl || player.readyState<1){
        player=document.createElement('video');player.preload='metadata';
        await new Promise((resolve,reject)=>{
            player.onloadedmetadata=resolve;player.onerror=()=>reject(Error('无法读取来源视频。'));player.src=sourceUrl;
        });
    }
    const duration=player.duration;
    if(!Number.isFinite(duration) || duration<=0)throw Error('无法读取来源视频时长。');
    if(duration>180)throw Error('视频超过 3 分钟处理上限');
    let resolution='480p';
    try{if(duration<=30 && localStorage.getItem('smartCanvasDepthResolution')==='720p')resolution='720p';}catch{}
    return {sourceUrl,width:player.videoWidth,height:player.videoHeight,duration,resolution};
}
export function depthDraftPanel(draft,{element,button,busy,writable,error,onResolution,onConfirm}){
    const box=element('section','panel depth-draft-panel'),choices=element('div','vision-choices');
    box.setAttribute('role','group');box.setAttribute('aria-label','相对深度图');
    box.append(element('strong','','相对深度图'),element('span','','清晰度'),choices);
    for(const resolution of ['480p','720p']){
        const option=button(resolution.replace('p',' P'),()=>{
            try{localStorage.setItem('smartCanvasDepthResolution',resolution);}catch{}
            onResolution(resolution);
        });
        const tooLong=resolution==='720p' && draft.duration>30;
        option.disabled=!writable || busy || tooLong;option.value=resolution;
        if(tooLong)option.title='720 P 仅支持 30 秒以内的视频';
        option.setAttribute('aria-pressed',String(resolution===draft.resolution));choices.append(option);
    }
    const confirm=button('确认提取',onConfirm,busy?'loader-circle':null,'preset-confirm');
    confirm.disabled=!writable || busy;confirm.setAttribute('aria-busy',String(busy));
    confirm.title='使用本地 MiDaS 提取相对深度，首次使用需要下载模型。';
    if(error){const status=element('output','video-feature-message',error);box.append(status);}
    box.append(confirm);return box;
}
export function openVideoMatting(source,{element,button,icons,startMatting}){
    const title='人像抠像',original=source.url;
    const dialog=element('dialog','video-feature-dialog vision-tool'),header=element('div','preset-library-head');
    dialog.setAttribute('aria-label',title);
    header.append(element('strong','',title),button('关闭',()=>dialog.close(),'x'));
    const message=element('p','video-feature-message'),hint=element('p','vision-hint');
    message.setAttribute('role','status');
    hint.textContent='提取连续画面中的人像，输出透明背景 WebM。首次使用需要下载人像模型。';
    const media=element('video');
    const footer=element('div','video-feature-footer');
    const confirm=button('生成',()=>{
        if(confirm.disabled)return;
        const run=startMatting(source,original,media.videoWidth,media.videoHeight);
        confirm.disabled=true;dialog.close('applied');
        return run;
    },null,'preset-confirm');
    media.preload='metadata';
    media.onloadedmetadata=()=>{confirm.disabled=!(Number.isFinite(media.duration) && media.duration>0 && media.videoWidth && media.videoHeight);};
    media.onerror=()=>{message.textContent='无法读取来源视频。';};
    footer.append(confirm);dialog.append(header);
    dialog.append(hint,message,footer);
    confirm.disabled=true;
    document.body.append(dialog);dialog.showModal();icons();
    media.src=original;
    return new Promise(resolve=>{dialog.onclose=()=>{
        media.removeAttribute('src');media.load();dialog.remove();resolve(dialog.returnValue==='applied');
    };});
}
