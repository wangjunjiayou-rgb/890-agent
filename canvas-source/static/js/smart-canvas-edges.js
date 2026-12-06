const ns='http://www.w3.org/2000/svg';
function svgNode(name,cls){
    const el=document.createElementNS(ns,name);if(cls)el.setAttribute('class',cls);return el;
}
function edgeKey(edge){return JSON.stringify([edge.from,edge.to,edge.role]);}

function flow(d){
    const group=svgNode('g','edge-flow');
    const strokes=[[12,.06,'36 64'],[7,.12,'36 64'],...Array.from({length:6},(_,i)=>[4,.15/(1-.15*i),i?'0 '+6*i+' '+(36-6*i)+' 64':'36 64'])];
    for(const [width,opacity,dash] of strokes){
        const line=svgNode('path');line.setAttribute('d',d);line.setAttribute('pathLength',300);
        line.style.strokeWidth=width;line.style.strokeOpacity=opacity;line.style.strokeDasharray=dash;group.append(line);
    }
    return group;
}
function highlight(group){
    const current=group.querySelector('.edge-flow');
    if(!group.matches('.edge-hover,.related,[aria-pressed=true]')){current?.remove();return;}
    if(!current)group.append(flow(group.querySelector('[data-role]').getAttribute('d')));
}

export function liveConnection(){
    const group=svgNode('g','drag-connection'),halo=svgNode('path','link-halo'),line=svgNode('path','link-preview'),glow=flow('');
    group.append(halo,line,glow);
    const message=document.createElement('div');message.className='link-constraint';message.textContent='无法连接';message.hidden=true;
    document.body.append(message);
    let invalid=false,timer;
    return {group,update(d,blocked,x,y){
        for(const path of group.querySelectorAll('path'))path.setAttribute('d',d);
        message.style.left=x+'px';message.style.top=y+'px';
        if(invalid===blocked)return;
        invalid=blocked;group.classList.toggle('invalid',blocked);clearTimeout(timer);message.hidden=true;
        if(blocked)timer=setTimeout(()=>{if(group.isConnected)message.hidden=false;},600);
    },remove(){clearTimeout(timer);message.remove();group.remove();}};
}

export function canvasEdges(svg,{worldPoint,interactive,select,cut,button,icons}){
    const selected=new Set();
    let hover,point,openTimer,leaveTimer,exitTimer,scissors,frame,samples;
    svg.removeAttribute('aria-hidden');svg.setAttribute('aria-label','节点连线');svg.setAttribute('role','group');
    function reset(){
        clearTimeout(openTimer);clearTimeout(leaveTimer);clearTimeout(exitTimer);cancelAnimationFrame(frame);
        if(hover){hover.classList.remove('edge-hover');highlight(hover);}scissors?.remove();
        hover=scissors=point=samples=null;frame=0;
    }
    function position(){
        frame=0;if(!hover || !scissors || !point)return;
        const path=hover.querySelector('[data-role]'),length=path.getTotalLength();
        if(!samples)samples=Array.from({length:81},(_,i)=>path.getPointAtLength(length*i/80));
        const dist=p=>(p.x-point.x)**2+(p.y-point.y)**2;
        let best=0;for(let i=1;i<samples.length;i++)if(dist(samples[i])<dist(samples[best]))best=i;
        let at=samples[best];const from=Math.max(0,best-1),to=Math.min(80,best+1);
        for(let i=0;i<=10;i++){const p=path.getPointAtLength((from+(to-from)*i/10)*length/80);if(dist(p)<dist(at))at=p;}
        scissors.setAttribute('x',at.x-24);scissors.setAttribute('y',at.y-24);
    }
    function showCut(){
        if(!hover?.isConnected||!interactive())return;
        const edge=hover.edge;
        scissors=svgNode('foreignObject','edge-scissors');scissors.setAttribute('width',48);scissors.setAttribute('height',48);
        const control=button('',()=>{reset();cut(edge);},'scissors');control.setAttribute('aria-label','断开连线');
        scissors.append(control);hover.append(scissors);position();icons();
    }
    function render(edge,d,related,reference){
        const group=svgNode('g','graph-connection'),hit=svgNode('path','edge-hit'),line=svgNode('path','edge-line');
        group.edge=edge;group.dataset.from=edge.from;group.dataset.to=edge.to;group.setAttribute('role','button');
        group.setAttribute('aria-label','节点连线');group.setAttribute('aria-pressed',String(selected.has(edgeKey(edge))));
        group.classList.toggle('related',related);group.classList.toggle('reference',reference);
        line.dataset.role=edge.role;line.setAttribute('d',d);hit.setAttribute('d',d);group.append(hit,line);highlight(group);return group;
    }
    function pointAt(e){point=worldPoint(e.clientX,e.clientY);if(scissors&&!frame)frame=requestAnimationFrame(position);}
    svg.addEventListener('pointerover',e=>{
        const group=e.target.closest('.graph-connection');if(!group || !interactive() || e.buttons)return;
        if(group===hover){clearTimeout(leaveTimer);clearTimeout(exitTimer);scissors?.classList.remove('leaving');group.classList.add('edge-hover');highlight(group);return;}
        reset();hover=group;group.classList.add('edge-hover');highlight(group);pointAt(e);openTimer=setTimeout(showCut,1000);
    });
    svg.addEventListener('pointermove',e=>{if(hover&&!e.target.closest('.edge-scissors')&&!e.buttons)pointAt(e);});
    svg.addEventListener('pointerout',e=>{
        if(!hover||hover.contains(e.relatedTarget))return;
        clearTimeout(leaveTimer);leaveTimer=setTimeout(()=>{
            clearTimeout(openTimer);if(hover){hover.classList.remove('edge-hover');highlight(hover);}
            if(!scissors){reset();return;}
            scissors.classList.add('leaving');exitTimer=setTimeout(reset,150);
        },120);
    });
    svg.addEventListener('pointerdown',e=>{
        if(e.button!==0||!interactive()||!e.target.closest('.graph-connection'))return;
        e.preventDefault();e.stopPropagation();svg.closest('#board').focus({preventScroll:true});
    });
    svg.addEventListener('click',e=>{
        const group=e.target.closest('.graph-connection');if(!group||!interactive()||scissors)return;
        e.stopPropagation();
        const key=edgeKey(group.edge),additive=e.ctrlKey||e.metaKey;
        if(!additive)selected.clear();
        if(additive&&selected.has(key))selected.delete(key);else selected.add(key);
        select(additive);
    });
    function clear(){
        reset();if(!selected.size)return;selected.clear();
        for(const group of svg.querySelectorAll('.graph-connection[aria-pressed=true]')){group.setAttribute('aria-pressed','false');highlight(group);}
    }
    function redraw(edges){
        reset();if(!selected.size)return;
        const present=new Set(edges.map(edgeKey));for(const key of selected)if(!present.has(key))selected.delete(key);
    }
    return {render,redraw,clear,picked:edges=>edges.filter(e=>selected.has(edgeKey(e)))};
}
