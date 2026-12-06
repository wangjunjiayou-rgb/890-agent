function surface(width,height){
    const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;return canvas;
}

// Reconstruct holes from the surrounding image at progressively finer resolutions.
function reconstruct(image,x,y,mask){
    const margin=Math.max(4,Math.ceil(Math.min(mask.width,mask.height)/4));
    const left=Math.max(0,x-margin),top=Math.max(0,y-margin);
    const w=Math.min(image.width,x+mask.width+margin)-left,h=Math.min(image.height,y+mask.height+margin)-top;
    const base=surface(w,h),ctx=base.getContext('2d');
    ctx.drawImage(image,left,top,w,h,0,0,w,h);
    const opaque=ctx.getImageData(0,0,w,h).data.every((value,index)=>index%4!==3||value===255);
    ctx.globalCompositeOperation='destination-out';ctx.drawImage(mask,x-left,y-top);
    const levels=[base];
    while(levels.at(-1).width>1||levels.at(-1).height>1){
        const previous=levels.at(-1),small=surface(Math.ceil(previous.width/2),Math.ceil(previous.height/2));
        small.getContext('2d').drawImage(previous,0,0,small.width,small.height);levels.push(small);
    }
    let filled=levels.pop();
    while(levels.length){
        const next=levels.pop(),context=next.getContext('2d');
        context.globalCompositeOperation='destination-over';context.drawImage(filled,0,0,next.width,next.height);filled=next;
    }
    const source=filled.getContext('2d').getImageData(x-left,y-top,mask.width,mask.height);
    if(opaque)for(let i=3;i<source.data.length;i+=4)source.data[i]=255;
    const patch=surface(mask.width,mask.height);patch.getContext('2d').putImageData(source,0,0);
    return patch;
}

function foregroundMask(patch,shape,coverage){
    if(!shape.rect)return coverage;
    const {width:w,height:h}=patch,data=patch.getContext('2d').getImageData(0,0,w,h).data;
    const palette=new Map(),cache=new Map();
    const key=i=>(data[i]>>3)*32768+(data[i+1]>>3)*1024+(data[i+2]>>3)*32+(data[i+3]>>3);
    const sample=(x,y)=>{const i=(y*w+x)*4;palette.set(key(i),i);};
    for(let x=0;x<w;x+=Math.max(1,Math.floor(w/96))){sample(x,0);sample(x,h-1);}
    for(let y=0;y<h;y+=Math.max(1,Math.floor(h/96))){sample(0,y);sample(w-1,y);}
    const mask=surface(w,h),ctx=mask.getContext('2d'),pixels=ctx.createImageData(w,h);
    for(let i=0;i<data.length;i+=4){
        const k=key(i);
        if(!cache.has(k)){
            let distance=255;
            for(const j of palette.values()){
                distance=Math.min(distance,Math.max(Math.abs(data[i]-data[j]),Math.abs(data[i+1]-data[j+1]),
                    Math.abs(data[i+2]-data[j+2]),Math.abs(data[i+3]-data[j+3])));
                if(distance<=8)break;
            }
            cache.set(k,Math.max(0,Math.min(255,(distance-8)*12)));
        }
        pixels.data[i+3]=cache.get(k);
    }
    ctx.putImageData(pixels,0,0);
    const soft=surface(w,h),s=soft.getContext('2d');
    s.filter='blur('+Math.max(1,Math.min(12,Math.round(Math.min(w,h)*.04)))+'px)';
    s.drawImage(mask,0,0);s.filter='none';
    const feather=s.getImageData(0,0,w,h);
    let area=0;
    for(let i=3;i<feather.data.length;i+=4){feather.data[i]=Math.min(255,feather.data[i]*5);area+=feather.data[i];}
    // A tight box can itself be a solid object, without any background inside it.
    if(area<255)return coverage;
    s.putImageData(feather,0,0);s.globalCompositeOperation='destination-in';s.drawImage(coverage,0,0);
    return soft;
}

// Fill the surroundings of a boxed object as well, so its halo is not left as a ring.
function removalMask(shape,coverage){
    if(!shape.rect)return coverage;
    const {width:w,height:h}=coverage,mask=surface(w,h),ctx=mask.getContext('2d');
    const pixels=coverage.getContext('2d').getImageData(0,0,w,h);
    const feather=Math.max(1,Math.min(w,h)*.12);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const k=(y*w+x)*4+3,edge=Math.min(x,y,w-1-x,h-1-y)/feather;
        pixels.data[k]*=Math.min(1,edge);
    }
    ctx.putImageData(pixels,0,0);return mask;
}

// Continue rows of the local background through a rectangular selection.
// Sampling adjacent columns preserves horizons and other horizontal texture.
function fillBox(image,x,y,w,h){
    const reach=Math.min(24,Math.ceil(w/4),x,image.width-x-w);
    if(reach<1)return null;
    const strip=surface(w+2*reach,h),ctx=strip.getContext('2d');
    ctx.drawImage(image,x-reach,y,strip.width,h,0,0,strip.width,h);
    const data=ctx.getImageData(0,0,strip.width,h).data;
    const patch=surface(w,h),out=patch.getContext('2d'),pixels=out.createImageData(w,h);
    for(let j=0;j<h;j++)for(let i=0;i<w;i++){
        const row=j*strip.width,left=(row+reach-1-Math.min(reach-1,i))*4;
        const right=(row+reach+w+Math.min(reach-1,w-1-i))*4,index=(j*w+i)*4;
        const t=(i+1)/(w+1),a=(1-t)*data[left+3],b=t*data[right+3];
        pixels.data[index+3]=a+b;
        if(a+b)for(let channel=0;channel<3;channel++)
            pixels.data[index+channel]=(a*data[left+channel]+b*data[right+channel])/(a+b);
    }
    out.putImageData(pixels,0,0);return patch;
}

export function moveSelectedPixels(image,moves,selectionBounds,drawSelection){
    const {width,height}=image,output=surface(width,height),ctx=output.getContext('2d');
    ctx.drawImage(image,0,0);
    const placements=[];
    for(const move of moves){
        const rect=selectionBounds(move.shape),x=Math.floor(rect.x*width),y=Math.floor(rect.y*height);
        if(Math.abs(rect.x-move.target.x)*width<.5 && Math.abs(rect.y-move.target.y)*height<.5 &&
            Math.abs(rect.w-move.target.w)*width<.5 && Math.abs(rect.h-move.target.h)*height<.5)continue;
        const w=Math.min(width-x,Math.max(1,Math.ceil((rect.x+rect.w)*width)-x));
        const h=Math.min(height-y,Math.max(1,Math.ceil((rect.y+rect.h)*height)-y));
        const patch=surface(w,h);patch.getContext('2d').drawImage(image,x,y,w,h,0,0,w,h);
        const coverage=surface(w,h),paint=coverage.getContext('2d');
        paint.translate(-x,-y);paint.fillStyle=paint.strokeStyle='white';drawSelection(paint,move.shape,width,height);
        const mask=foregroundMask(patch,move.shape,coverage),hole=mask===coverage?coverage:removalMask(move.shape,coverage);
        const filled=(move.shape.rect && fillBox(image,x,y,w,h)) || reconstruct(image,x,y,hole);
        const fill=filled.getContext('2d');fill.globalCompositeOperation='destination-in';fill.drawImage(hole,0,0);
        ctx.globalCompositeOperation='destination-out';ctx.drawImage(hole,x,y);
        ctx.globalCompositeOperation='lighter';ctx.drawImage(filled,x,y);ctx.globalCompositeOperation='source-over';
        const layer=patch.getContext('2d');layer.globalCompositeOperation='destination-in';layer.drawImage(mask,0,0);
        placements.push({target:move.target,patch});
    }
    // Prepare every hole before placing a foreground, also when moves cross.
    for(const {target,patch} of placements)
        ctx.drawImage(patch,target.x*width,target.y*height,target.w*width,target.h*height);
    return output;
}
