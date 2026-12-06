const preferenceKey='smart-canvas.ai-watermark';
let downloadingBatch=false;

function preference(){
    try{return localStorage.getItem(preferenceKey);}catch{return null;}
}

export function showPreviewWatermark(){return preference()!=='off';}

export function watermarkSettings({element,button}){
    return new Promise(resolve=>{
        const dialog=element('dialog','canvas-watermark'),title=element('h3','','AI 生成内容水印管理规则');
        dialog.setAttribute('aria-label',title.textContent);
        const explanation=element('div','canvas-watermark-copy');
        explanation.append(element('p','','在智能画布中下载 AI 生成图片时，默认在图片上显示「AI生成」水印。'));
        const instructions=element('p','','开启去水印后，可以下载未添加显式标识的生成图片。了解原平台对公开传播 AI 生成内容的说明，请参阅');
        const help=element('a','','LiblibAI水印规范');
        help.href='https://liblibai.feishu.cn/docx/WpIqdL8fToZJJcxJ5cpcHzIgnEL';help.target='_blank';help.rel='noopener noreferrer';
        instructions.append(help,'。');explanation.append(instructions);
        const label=element('label'),toggle=element('input'),actions=element('div','canvas-watermark-actions');
        toggle.type='checkbox';toggle.setAttribute('role','switch');toggle.checked=preference()==='off';
        label.append('去 AI 水印',toggle);
        let choice=null;
        actions.append(button('保存设置',()=>{
            choice=toggle.checked?'off':'on';
            try{localStorage.setItem(preferenceKey,choice);}catch{}
            dialog.close();
        }));
        const hint=element('p','canvas-watermark-hint','保存后，你可以通过「头像 - AI 水印设置」随时调整此选项。');
        dialog.append(title,explanation,label,hint,actions);document.body.append(dialog);
        dialog.onclose=()=>{dialog.remove();resolve(choice);};dialog.showModal();
    });
}

export async function downloadCanvasMedia(node,generated,ui){
    if(node.type==='text'){
        if(!node.prompt?.trim())return;
        const link=document.createElement('a');
        link.download=((node.title || '文字').replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_').trim() || 'file')+'.txt';
        link.href=URL.createObjectURL(new Blob([node.prompt],{type:'text/plain;charset=utf-8'}));
        document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(link.href),10000);return;
    }
    const choice=generated?(preference() || await watermarkSettings(ui)):'off';
    if(!choice)return;
    const query=new URLSearchParams({url:node.url});
    const anchor=document.createElement('a');
    const title=node.title || node.userUpload?.name || '图片';
    let filename='';
    if(generated || node.type==='image'){
        const source=new URL(node.url,location.href),imageExt=/\.(png|jpe?g|webp|gif|avif|bmp|tiff?)$/i;
        const extension=choice==='on'?'.png':((source.searchParams.get('filename') || source.pathname).match(imageExt) || title.match(imageExt))?.[0];
        if(extension){
            filename=title.replace(imageExt,'').replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_')+extension;
            query.set('name',filename);
        }
    }
    if(choice==='on'){
        query.set('ai_mark','true');
        const response=await fetch('/api/download-output?'+query,{headers:{Accept:'image/png'}});
        if(!response.ok)throw Error((await response.json().catch(()=>null))?.detail || '图片下载失败');
        const objectUrl=URL.createObjectURL(await response.blob());
        anchor.href=objectUrl;anchor.download=filename;
        setTimeout(()=>URL.revokeObjectURL(objectUrl),30000);
    }else{
        anchor.href=node.url.startsWith('/static/')?node.url:'/api/download-output?'+query;
        anchor.download=filename;
    }
    document.body.append(anchor);anchor.click();anchor.remove();
}

export async function downloadNodeResults(node,urls,generated,ui){
    if(urls.length<2)return downloadCanvasMedia(node,generated.has(node.url),ui);
    if(downloadingBatch)return ui.notify('素材正在打包，请稍候');
    downloadingBatch=true;
    try{
        const choice=urls.some(url=>generated.has(url))?(preference() || await watermarkSettings(ui)):'off';
        if(!choice)return;
        const title=(node.title || '画布素材').replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_');
        const filename=title+'.zip',items=urls.map((url,i)=>({url,name:title+'_'+(i+1),mediaKind:node.type,ai_mark:choice==='on' && generated.has(url)}));
        ui.notify('正在打包 '+items.length+' 项素材');
        let job=await ui.json('/api/storage/exports',ui.request('POST',{items,filename}));
        const base='/api/storage/exports/'+encodeURIComponent(job.id);
        while(job.status==='queued' || job.status==='running'){
            await new Promise(resolve=>setTimeout(resolve,200));job=await ui.json(base);
        }
        if(job.status!=='completed')throw Error(job.error || '素材打包失败');
        const link=document.createElement('a');link.href=base+'/download';link.download=filename;
        document.body.append(link);link.click();link.remove();ui.notify('已打包 '+items.length+' 项素材');
    }finally{downloadingBatch=false;}
}
