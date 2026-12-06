(function(root){
    'use strict';
    const clamp = (n,a,b) => Math.max(a,Math.min(b,n));
    const finite = (value,fallback=0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
    const validRatio = value => Number.isFinite(Number(value)) && Number(value)>0 ? Number(value) : 0;
    const HANDLES = ['nw','n','ne','e','se','s','sw','w'];
    function dimensions(bounds){
        const width=Number(bounds?.width),height=Number(bounds?.height);
        if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1) throw new RangeError('来源图片尺寸无效');
        return {width,height};
    }
    function full(bounds){ return {x:0,y:0,...dimensions(bounds)}; }
    function normalize(rect,bounds){
        const size=dimensions(bounds);
        const width=Math.max(1,Math.round(finite(rect?.width,size.width)));
        const height=Math.max(1,Math.round(finite(rect?.height,size.height)));
        return {x:Math.round(finite(rect?.x)),y:Math.round(finite(rect?.y)),width,height};
    }
    function move(rect,dx,dy,bounds){
        const start=normalize(rect,bounds);
        return normalize({...start,x:start.x+finite(dx),y:start.y+finite(dy)},bounds);
    }
    function ratioSize(width,ratio,maxWidth=Infinity,maxHeight=Infinity){
        const maximum=Math.min(maxWidth,maxHeight*ratio);
        const desired=clamp(width,Math.min(Math.max(1,ratio),maximum),maximum);
        // Round the same continuous rectangle once; never floor away a full source edge.
        return {width:clamp(Math.round(desired),1,maxWidth),height:clamp(Math.round(desired/ratio),1,maxHeight)};
    }
    function preset(bounds,ratio=0){
        const image=dimensions(bounds),r=validRatio(ratio);
        if(!r) return full(image);
        const size=ratioSize(image.width,r,image.width,image.height);
        return normalize({x:(image.width-size.width)/2,y:(image.height-size.height)/2,...size},image);
    }
    function resize(rect,handle,dx,dy,bounds,options={}){
        const image=dimensions(bounds),start=normalize(rect,image);
        if(!HANDLES.includes(handle)) return start;
        dx=finite(dx);dy=finite(dy);
        const west=handle.includes('w'),east=handle.includes('e'),north=handle.includes('n'),south=handle.includes('s');
        const horizontal=west||east,vertical=north||south;
        const ratio=validRatio(options.ratio)||(options.shift?start.width/start.height:0);
        if(!ratio){
            let left=start.x,top=start.y,right=left+start.width,bottom=top+start.height;
            if(west) left=Math.min(Math.round(left+dx),right-1);
            if(east) right=Math.max(Math.round(right+dx),left+1);
            if(north) top=Math.min(Math.round(top+dy),bottom-1);
            if(south) bottom=Math.max(Math.round(bottom+dy),top+1);
            return {x:left,y:top,width:right-left,height:bottom-top};
        }
        const anchorX=west?start.x+start.width:east?start.x:start.x+start.width/2;
        const anchorY=north?start.y+start.height:south?start.y:start.y+start.height/2;
        const widthDelta=west?-dx:dx,heightDelta=north?-dy:dy;
        const useWidth=horizontal&&(!vertical||Math.abs(widthDelta/start.width)>=Math.abs(heightDelta/start.height));
        const desired=useWidth?start.width+widthDelta:(start.height+heightDelta)*ratio;
        const size=ratioSize(desired,ratio);
        return normalize({x:west?anchorX-size.width:east?anchorX:anchorX-size.width/2,
            y:north?anchorY-size.height:south?anchorY:anchorY-size.height/2,...size},image);
    }
    function setDimension(rect,field,value,bounds,ratio=0){
        const image=dimensions(bounds),start=normalize(rect,image);
        if(!['width','height'].includes(field)||!Number.isFinite(Number(value))) return start;
        const desired=Math.max(1,Number(value)),r=validRatio(ratio);
        const size=r?ratioSize(field==='width'?desired:desired*r,r)
            :{width:start.width,height:start.height,[field]:Math.round(desired)};
        return normalize({x:start.x+(start.width-size.width)/2,y:start.y+(start.height-size.height)/2,...size},image);
    }
    function intersection(rect,bounds){
        const image=dimensions(bounds),selection=normalize(rect,image);
        const x=Math.max(0,selection.x),y=Math.max(0,selection.y);
        const right=Math.min(image.width,selection.x+selection.width),bottom=Math.min(image.height,selection.y+selection.height);
        return right>x&&bottom>y?{x,y,width:right-x,height:bottom-y}:null;
    }
    const api={full,normalize,move,resize,preset,setDimension,intersection};
    if(typeof module!=='undefined'&&module.exports) module.exports=api;
    if(root) root.CanvasCropGeometry=api;
})(typeof window!=='undefined'?window:globalThis);
