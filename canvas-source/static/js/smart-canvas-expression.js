// Each handle moves a small patch of the original portrait. A smooth falloff
// leaves the boundary of the selected face and the surrounding image intact.
export function faceHandles(r){
    return [[.30,.33],[.70,.33],[.32,.72],[.68,.72]].map(([x,y])=>({x:r.x+x*r.w,y:r.y+y*r.h}));
}

export function applyExpression(ctx,shape,intensity,affinity){
    if(!shape.handles || (!intensity && !affinity))return;
    const {width,height}=ctx.canvas,r=shape.rect;
    const left=Math.floor(r.x*width),top=Math.floor(r.y*height);
    const w=Math.min(width-left,Math.ceil(r.w*width)),h=Math.min(height-top,Math.ceil(r.h*height));
    if(w<2 || h<2)return;
    const pixels=ctx.getImageData(left,top,w,h),original=new Uint8ClampedArray(pixels.data);
    const centers=shape.handles.map(p=>({x:p.x*width-left,y:p.y*height-top}));
    for(let i=0;i<centers.length;i++){
        const brow=i<2,opposite=centers[i^1],p=centers[i];
        const span=Math.max(1,Math.hypot(p.x-opposite.x,p.y-opposite.y));
        const right=i%2===1?1:-1,ux=(p.x-opposite.x)/span*right,uy=(p.y-opposite.y)/span*right;
        const along=span*(brow?-.014*intensity:.058*affinity)*right;
        const lift=span*(brow?.085*intensity:.105*affinity);
        const dx=along*ux+lift*uy,dy=along*uy-lift*ux,radius=span*(brow?.39:.47);
        for(let y=Math.max(1,Math.floor(p.y-radius));y<Math.min(h-1,p.y+radius);y++){
            for(let x=Math.max(1,Math.floor(p.x-radius));x<Math.min(w-1,p.x+radius);x++){
                const d=((x-p.x)**2+(y-p.y)**2)/(radius*radius);
                if(d>=1)continue;
                const amount=(1-d)**2*Math.min(1,x/radius*3,y/radius*3,(w-1-x)/radius*3,(h-1-y)/radius*3);
                const sx=Math.max(0,Math.min(w-1,x-dx*amount)),sy=Math.max(0,Math.min(h-1,y-dy*amount));
                const ix=Math.floor(sx),iy=Math.floor(sy),fx=sx-ix,fy=sy-iy;
                const a=(iy*w+ix)*4,b=(iy*w+Math.min(w-1,ix+1))*4,c=(Math.min(h-1,iy+1)*w+ix)*4;
                for(let k=0;k<4;k++)pixels.data[(y*w+x)*4+k]=(1-fy)*((1-fx)*original[a+k]+fx*original[b+k])+fy*((1-fx)*original[c+k]+fx*original[c+b-a+k]);
            }
        }
    }
    ctx.putImageData(pixels,left,top);
}
