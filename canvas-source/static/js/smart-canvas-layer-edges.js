// Compare the observed edge color to the local foreground and to the same
// foreground mixed with the original backdrop. Preserve pixels without a
// nearby opaque sample or credible evidence of color spill.
export function removeEdgeSpill(source,backdrop,width,height){
    const pixels=new Uint8ClampedArray(source),steps=[1,2,4,8,12];
    const directions=[[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[1,-1],[-1,1],[1,1]];
    let count=0;
    for(let i=0;i<pixels.length;i+=4){
        if(source[i+3]<4 || source[i+3]>247 || backdrop[i+3]<250)continue;
        const a=source[i+3]/255,x=i/4%width,y=Math.floor(i/4/width);
        let reference=-1,best=Infinity;
        for(const step of steps){
            for(const [dx,dy] of directions){
                const xx=x+dx*step,yy=y+dy*step;
                if(xx<0 || yy<0 || xx>=width || yy>=height)continue;
                const k=4*(yy*width+xx);if(source[k+3]<250)continue;
                let mixed=0,straight=0;
                for(let c=0;c<3;c++){
                    mixed+=(source[i+c]-a*source[k+c]-(1-a)*backdrop[i+c])**2;
                    straight+=(source[i+c]-source[k+c])**2;
                }
                if(mixed<best && mixed<3*22**2 && straight>mixed*2.5+3*8**2){reference=k;best=mixed;}
            }
            if(reference>=0)break;
        }
        if(reference<0)continue;
        for(let c=0;c<3;c++){
            const f=source[reference+c],inverse=(source[i+c]-(1-a)*backdrop[i+c])/a;
            // At very low alpha, a one-level source error is greatly amplified.
            pixels[i+c]=f+Math.min(1,a*4)*Math.max(-24,Math.min(24,inverse-f));
        }
        count++;
    }
    return {pixels,count};
}
// Approximate Euclidean distance to transparency; also count the outside of a cropped layer.
export function insetAlpha(source,width,height,radius){
    const pixels=new Uint8ClampedArray(source);
    if(radius<=0)return {pixels,count:0};
    const depth=new Float32Array(width*height);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
        const k=y*width+x;
        let d=source[k*4+3]<128?0:Math.min(x+1,y+1,width-x,height-y);
        if(x)d=Math.min(d,depth[k-1]+1);
        if(y){
            d=Math.min(d,depth[k-width]+1);
            if(x)d=Math.min(d,depth[k-width-1]+Math.SQRT2);
            if(x+1<width)d=Math.min(d,depth[k-width+1]+Math.SQRT2);
        }
        depth[k]=d;
    }
    let count=0;
    for(let y=height-1;y>=0;y--)for(let x=width-1;x>=0;x--){
        const k=y*width+x;let d=depth[k];
        if(x+1<width)d=Math.min(d,depth[k+1]+1);
        if(y+1<height){
            d=Math.min(d,depth[k+width]+1);
            if(x)d=Math.min(d,depth[k+width-1]+Math.SQRT2);
            if(x+1<width)d=Math.min(d,depth[k+width+1]+Math.SQRT2);
        }
        depth[k]=d;
        const i=k*4+3;
        pixels[i]=Math.min(source[i],Math.round(255*Math.max(0,Math.min(1,d-radius))));
        if(pixels[i]!==source[i])count++;
    }
    return {pixels,count};
}

