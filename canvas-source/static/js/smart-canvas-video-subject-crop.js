export async function cropVideoSubject(frame, box, upload){
    const {width,height}=frame;
    if(!(width>0 && height>0 && box?.width>0 && box.height>0))throw Error('请重新框选视频主体');
    let x=Math.max(0,Math.floor(box.x*width)),y=Math.max(0,Math.floor(box.y*height));
    let w=Math.min(width,Math.ceil(box.x*width+box.width*width))-x;
    let h=Math.min(height,Math.ceil(box.y*height+box.height*height))-y;
    if(w<=0 || h<=0)throw Error('选区超出了视频画面');
    const maxAspect=2.5;
    if(w>h*maxAspect){
        const expanded=Math.min(height,Math.ceil(w/maxAspect));
        y=Math.max(0,Math.min(height-expanded,y-Math.floor((expanded-h)/2)));h=expanded;
    }else if(h>w*maxAspect){
        const expanded=Math.min(width,Math.ceil(h/maxAspect));
        x=Math.max(0,Math.min(width-expanded,x-Math.floor((expanded-w)/2)));w=expanded;
    }
    const scale=Math.max(1,720/Math.min(w,h)),drawW=Math.round(w*scale),drawH=Math.round(h*scale);
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(drawW,Math.ceil(drawH/maxAspect));canvas.height=Math.max(drawH,Math.ceil(drawW/maxAspect));
    const ctx=canvas.getContext('2d');
    if(!ctx)throw Error('无法读取视频帧');
    if(canvas.width!==drawW || canvas.height!==drawH)ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.imageSmoothingQuality='high';
    ctx.drawImage(frame,x,y,w,h,Math.floor((canvas.width-drawW)/2),Math.floor((canvas.height-drawH)/2),drawW,drawH);
    const jpeg=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.92));
    if(!jpeg)throw Error('无法导出主体参考图');
    const file=await upload(jpeg,'视频主体.jpg');
    return {url:file.url,width:canvas.width,height:canvas.height};
}
