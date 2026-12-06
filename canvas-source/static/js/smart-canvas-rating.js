export function ratingSource(canvas,item){
    const n=canvas.nodes.find(node=>node.id===item.sourceNodeId);
    if(!n || ![n.url,...(n.outputs || []),...(n.imageHistory || []).map(v=>v.url),...(n.videoHistory || []).map(v=>v.url),n.timelineExport?.url].includes(item.url))
        throw Error('来源素材已变化，请重新打开生成历史。');
    return n;
}

export function setOutputRatings(node,urls,value){
    const ratings={...node.outputRatings};
    for(const url of urls){if(value)ratings[url]=value;else delete ratings[url];}
    if(Object.keys(ratings).length)node.outputRatings=ratings;else delete node.outputRatings;
}

export async function rateOtherCanvas(item,value,{json,request,current}){
    if(!current())return false;
    const path='/api/canvases/'+encodeURIComponent(item.sourceCanvasId)+'/history-rating';
    const options=request('POST',{node_id:item.sourceNodeId,url:item.url,expected:item.rating || 0,stars:value});
    const result=await json(path,options);
    if(!result.applied){
        const error=Error('此素材的评级已更新，已显示最新星级。');error.currentRating=result.rating;throw error;
    }
    return true;
}

function ratingScope(stars){
    return new Promise(resolve=>{
        const dialog=document.createElement('dialog');dialog.className='canvas-rating-confirm canvas-compact-confirm';
        dialog.setAttribute('aria-label','提示');
        const title=document.createElement('h3');title.textContent='提示';
        const message=document.createElement('p');
        message.textContent=stars?'该节点包含多个素材，请选择 '+stars+' 星评级的作用范围':'该节点包含多个素材，请选择取消评级的作用范围';
        const actions=document.createElement('footer');
        for(const [value,label] of [['cover','仅封面素材'],['all',stars?'全部评级':'全部取消']]){
            const button=document.createElement('button');button.type='button';button.textContent=label;
            button.onclick=()=>dialog.close(value);actions.append(button);
        }
        dialog.oncancel=e=>e.preventDefault();
        dialog.onclose=()=>{dialog.remove();resolve(dialog.returnValue);};
        dialog.append(title,message,actions);document.body.append(dialog);dialog.showModal();
    });
}

export function ratingMenu(nodes,{element,button,hideMenu,apply}){
    const row=element('div','canvas-context-rating'),stars=element('span'),single=nodes.length===1?nodes[0]:null;
    const current=single?.outputRatings?.[single.url] || 0;
    const paint=value=>Array.from(stars.children).forEach((b,i)=>b.classList.toggle('lit',i<value));
    for(let i=1;i<=5;i++){
        const star=button('★',async()=>{
            hideMenu();
            const value=i===current?0:i,multiple=single && new Set([single.url,...(single.outputs || [])]).size>1;
            const scope=multiple?await ratingScope(value):'all';
            if(scope)apply(value,scope);
        });
        star.setAttribute('aria-label',String(i));star.setAttribute('aria-pressed',String(i===current));
        star.onmouseenter=star.onfocus=()=>paint(i);star.onblur=()=>paint(current);
        stars.append(star);
    }
    stars.onmouseleave=()=>paint(current);paint(current);row.append('评级',stars);return row;
}
