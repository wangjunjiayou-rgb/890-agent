const names={cutout:'抠图',layers:'图层分离',erase:'擦除',redraw:'重绘',replace:'元素编辑',panorama:'720度全景图',extend:'扩图',crop:'裁剪',rotate:'旋转',mark:'标注',grid:'宫格切分',relight:'打光',portrait:'人像质感调节'};
export {names as imageTools};
async function load(url){
    const image=new Image();image.src=url;await image.decode();return image;
}
function bitmap(w,h){
    const c=document.createElement('canvas');c.width=w;c.height=h;return c;
}
async function save(c,upload,name){
    const data=await new Promise(resolve=>c.toBlob(resolve,'image/png'));
    if(!data)throw Error('无法生成 PNG');
    return (await upload(data,name+'.png')).url;
}
export async function layerOutputs(result,mode,upload){
    const all=result.layers || [],foreground=all.filter(l=>l.zIndex>0);
    if(!foreground.length)throw Error('服务没有返回前景图层');
    const composite=async layers=>{
        const c=bitmap(result.width,result.height),ctx=c.getContext('2d');
        for(const l of layers)ctx.drawImage(await load(l.url),l.left,l.top,l.width,l.height);
        return save(c,upload,names[mode]);
    };
    return mode==='cutout'?[await composite(foreground)]:[result.compositeUrl || await composite(all)];
}
// Match the colors along each original edge to the model output. Restrict the
// correction to the overlap and adjacent extension, fading at the corner shared by two edges.
function alignExtension(generated,source,rect,band){
    const {width:w,height:h}=source,canvas=bitmap(w,h),ctx=canvas.getContext('2d',{willReadFrequently:true});
    ctx.drawImage(source,0,0);const original=ctx.getImageData(0,0,w,h).data;
    ctx.clearRect(0,0,w,h);ctx.drawImage(generated,0,0,w,h);const image=ctx.getImageData(0,0,w,h),raw=image.data;
    const dest=new Uint8ClampedArray(raw);
    function align(vertical,near){
        const start=vertical?rect.y:rect.x,length=vertical?rect.height:rect.width;
        const side=vertical?(near?rect.x:rect.x+rect.width-1):(near?rect.y:rect.y+rect.height-1);
        const extent=vertical?w:h,margin=near?side:extent-1-side;
        if(margin<3 || length<48)return;
        const along=vertical?w:1,cross=vertical?1:w,limit=vertical?h:w;
        const at=(p,q)=>4*(p*along+q*cross);
        const step=Math.max(2,Math.ceil(length/200)),reach=Math.min(96,2*Math.floor(length*.08));
        const offsets=[],anchors=8,spacing=(length-1)/anchors;
        for(let a=0;a<=anchors;a++){
            const center=Math.round(start+a*spacing),lo=Math.max(start,Math.round(center-spacing*.75)),hi=Math.min(start+length-1,Math.round(center+spacing*.75));
            let best=Infinity,baseline=0,bestShift=0;
            for(let shift=-reach;shift<=reach;shift+=2){
                let cost=0,n=0;
                for(let p=lo;p<=hi;p+=step){
                    const other=Math.max(0,Math.min(limit-1,p+shift));
                    for(const inset of [2,8]){
                        const q=side+(near?1:-1)*Math.min(inset,(vertical?rect.width:rect.height)-1),i=at(p,q),j=at(other,q);
                        for(let c=0;c<3;c++)cost+=Math.min(80,Math.abs(original[i+c]-raw[j+c]));
                        n+=3;
                    }
                }
                cost=cost/n+.04*Math.abs(shift);
                if(shift===0)baseline=cost;
                if(cost<best){best=cost;bestShift=shift;}
            }
            offsets.push(baseline-best>Math.max(3,baseline*.15)?bestShift:0);
        }
        if(!offsets.some(Boolean))return;
        const shifts=offsets.map((v,i)=>(2*v+(offsets[i-1]??v)+(offsets[i+1]??v))/4);
        for(let p=start;p<start+length;p++){
            const u=(p-start)/spacing,k=Math.min(anchors-1,Math.floor(u)),f=u-k;
            const corner=Math.min(1,(p-start)/band,(start+length-1-p)/band);
            const shift=(shifts[k]*(1-f)+shifts[k+1]*f)*corner;
            // Match the seam, then return to the provider's original coordinates in the extension.
            const fadeStart=Math.min(band,margin/2),fadeWidth=Math.min(margin-fadeStart,Math.max(band,2*Math.abs(shift)));
            for(let d=-band+1;d<fadeStart+fadeWidth;d++){
                const t=Math.max(0,(d-fadeStart)/fadeWidth),offset=shift*(1-t*t*(3-2*t));
                const from=Math.max(0,Math.min(limit-1,p+offset)),low=Math.floor(from),blend=from-low;
                const q=side+(near?-d:d),i=at(p,q),j=at(low,q),j2=at(Math.min(limit-1,low+1),q);
                const first=raw[j+3]*(1-blend),second=raw[j2+3]*blend,total=first+second;
                for(let c=0;c<3;c++)dest[i+c]=total?(raw[j+c]*first+raw[j2+c]*second)/total:0;
                dest[i+3]=total;
            }
        }
    }
    for(const vertical of [true,false])for(const near of [true,false])align(vertical,near);
    raw.set(dest);ctx.putImageData(image,0,0);return canvas;
}
// A mask endpoint can return a re-composed scene with the subject still at the
// source. Compare only pixels actually changed by the recorded move.
function ignoredPlacement(candidate,original,guide){
    const scale=Math.min(1,320/Math.max(original.width,original.height));
    const w=Math.max(1,Math.round(original.width*scale)),h=Math.max(1,Math.round(original.height*scale));
    function sample(image){
        const ctx=bitmap(w,h).getContext('2d');ctx.drawImage(image,0,0,w,h);
        return ctx.getImageData(0,0,w,h).data;
    }
    const before=sample(original),after=sample(guide),result=sample(candidate);
    let count=0,move=0,toBefore=0,toAfter=0;
    for(let i=0;i<before.length;i+=4){
        let signal=0,a=0,b=0;
        for(let k=i;k<i+4;k++){
            signal+=Math.abs(before[k]-after[k]);a+=Math.abs(result[k]-before[k]);b+=Math.abs(result[k]-after[k]);
        }
        if(signal<36)continue;
        count++;move+=signal;toBefore+=a;toAfter+=b;
    }
    return count>=12 && toAfter-toBefore>move*.25;
}

export async function protectPixels(resultUrl,edit,upload,onMoveMismatch){
    const [generated,source,mask]=await Promise.all([resultUrl,edit.source,edit.mask].map(load));
    const {width:w,height:h}=source;
    if(edit.moveGuide){
        const guide=await load(edit.moveGuide);
        if(ignoredPlacement(generated,source,guide)){
            onMoveMismatch?.();return edit.moveGuide;
        }
    }
    let weights=mask,extension=generated;
    if(edit.mode==='extend' && edit.sourceRect){
        const {x,y,width,height}=edit.sourceRect,band=Math.min(24,Math.floor(Math.min(width,height)/8));
        weights=bitmap(w,h);const m=weights.getContext('2d');m.drawImage(mask,0,0);m.globalCompositeOperation='destination-out';
        function fade(x0,y0,x1,y1,bx,by,bw,bh){
            const g=m.createLinearGradient(x0,y0,x1,y1);g.addColorStop(0,'black');g.addColorStop(1,'transparent');
            m.fillStyle=g;m.fillRect(bx,by,bw,bh);
        }
        if(band){
            extension=alignExtension(generated,source,edit.sourceRect,band);
            if(x>0)fade(x,0,x+band,0,x,y,band,height);
            if(y>0)fade(0,y,0,y+band,x,y,width,band);
            if(x+width<w)fade(x+width,0,x+width-band,0,x+width-band,y,band,height);
            if(y+height<h)fade(0,y+height,0,y+height-band,x,y+height-band,width,band);
        }
    }
    // Mix premultiplied layers independently so a protected transparent pixel stays transparent.
    const c=bitmap(w,h),ctx=c.getContext('2d'),patch=bitmap(w,h),pixels=patch.getContext('2d');
    pixels.drawImage(extension,0,0,w,h);pixels.globalCompositeOperation='destination-out';pixels.drawImage(weights,0,0);
    ctx.drawImage(source,0,0);ctx.globalCompositeOperation='destination-in';ctx.drawImage(weights,0,0);
    ctx.globalCompositeOperation='lighter';ctx.drawImage(patch,0,0);
    return save(c,upload,names[edit.mode] || '局部编辑');
}
export async function imageTool(source,mode,upload,deliver){
    if(mode!=='extend')throw Error('未找到图片工具');
    const {outpaintEditor}=await import('./smart-canvas-outpaint.js');
    const original=source.url,img=await load(original);
    return outpaintEditor(img,async ({w,h,x,y,description,resolution,count,ratio,dedicated})=>{
        const rect={x,y,width:img.naturalWidth,height:img.naturalHeight};
        if(dedicated){
            await deliver({mode,source:original,outpaint:{width:w,height:h,source_rect:rect},prompt:'沿原图边缘自动延展场景。'});return;
        }
        const base=bitmap(w,h),mask=bitmap(w,h);base.getContext('2d').drawImage(img,x,y);
        const ctx=mask.getContext('2d');ctx.fillStyle='white';ctx.fillRect(x,y,rect.width,rect.height);
        const sourceUrl=await save(base,upload,'扩图底图'),maskUrl=await save(mask,upload,'扩图遮罩');
        const prompt='保持参考图已有区域原样，只在外围空白处沿边界延展现有场景、纹理和光线。保持原有照片边界两侧相同的透视与尺度，不重复主体或文字。'+description;
        const supported=['1:1','3:2','2:3','4:3','3:4','5:4','4:5','16:9','9:16','21:9','9:21','2:1','1:2','3:1','1:3'];
        const distance=value=>{const [a,b]=value.split(':').map(Number);return Math.abs(Math.log(w/h/(a/b)));};
        const aspect=supported.includes(ratio)?ratio:supported.reduce((best,value)=>distance(value)<distance(best)?value:best);
        await deliver({mode,source:sourceUrl,mask:maskUrl,sourceRect:rect,originalSource:original,aspect,resolution,count,prompt});
    });
}
