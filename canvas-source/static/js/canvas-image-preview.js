(function(root){
    'use strict';
    // Rect is in world coordinates; bounds are the usable canvas screen coordinates.
    function fitImagePreview(rect,bounds,options={}){
        const x=Number(rect.x),y=Number(rect.y),width=Number(rect.w??rect.width),height=Number(rect.h??rect.height);
        const left=Number(bounds.left??0),top=Number(bounds.top??0);
        const areaWidth=Number(bounds.width??(bounds.right-left)),areaHeight=Number(bounds.height??(bounds.bottom-top));
        const fill=Number(options.fill??.7),minScale=Number(options.minScale??0),maxScale=Number(options.maxScale??Infinity);
        if(![x,y,width,height,left,top,areaWidth,areaHeight,fill,minScale].every(Number.isFinite)
            ||width<=0||height<=0||areaWidth<=0||areaHeight<=0||fill<=0||fill>1||minScale<0||!(maxScale>0)||maxScale<minScale){
            throw new RangeError('图片预览尺寸或缩放范围无效');
        }
        const scale=Math.max(minScale,Math.min(maxScale,areaWidth*fill/width,areaHeight*fill/height));
        return {x:left+areaWidth/2-(x+width/2)*scale,y:top+areaHeight/2-(y+height/2)*scale,scale};
    }
    const api={fitImagePreview};
    if(typeof module!=='undefined'&&module.exports)module.exports=api;
    if(root)root.CanvasImagePreview=api;
})(typeof window!=='undefined'?window:globalThis);
