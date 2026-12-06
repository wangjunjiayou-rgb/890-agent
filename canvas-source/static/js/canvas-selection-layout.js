(function(root){
    'use strict';
    function plan(items,mode,{gap=24}={}){
        if(!['grid','horizontal','vertical'].includes(mode))throw new RangeError('排列方式无效');
        if(!Array.isArray(items)||!Number.isFinite(gap)||gap<0)throw new RangeError('排列参数无效');
        if(items.some(item=>!item||!['x','y','w','h'].every(key=>Number.isFinite(item[key]))||item.w<=0||item.h<=0))throw new RangeError('节点布局尺寸无效');
        if(!items.length)return [];
        const cols=mode==='horizontal'?items.length:mode==='vertical'?1:Math.ceil(Math.sqrt(items.length));
        const widths=Array(cols).fill(0),heights=Array(Math.ceil(items.length/cols)).fill(0);
        items.forEach((item,index)=>{widths[index%cols]=Math.max(widths[index%cols],item.w);heights[Math.floor(index/cols)]=Math.max(heights[Math.floor(index/cols)],item.h);});
        const starts=(sizes,origin)=>{let next=origin;return sizes.map(size=>{const position=next;next+=size+gap;return position;});};
        const xs=starts(widths,Math.min(...items.map(item=>item.x))),ys=starts(heights,Math.min(...items.map(item=>item.y)));
        return items.map((item,index)=>({id:item.id,x:xs[index%cols],y:ys[Math.floor(index/cols)],w:item.w,h:item.h}));
    }
    const api={plan};
    if(typeof module!=='undefined'&&module.exports)module.exports=api;
    if(root)root.CanvasSelectionLayout=api;
})(typeof window!=='undefined'?window:globalThis);
