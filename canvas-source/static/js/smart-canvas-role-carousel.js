const cardWidth=246;

export function roleCarousel(ui,roles,selectedId,{create,inspect,onSelect,quickAction,enter}){
    const {element:E,button:B,icons}=ui;
    const root=E('div','studio-carousel'),viewport=E('div','studio-carousel-window'),track=E('div','studio-carousel-track');
    const caption=E('div','studio-carousel-caption'),range=E('input','studio-carousel-range');
    const items=create?[null,...roles]:roles;
    let index=-1,position=0,drag,wheelTimer,wheelTarget,entranceFrame=0,entrance=[];
    function stopEntrance(){
        cancelAnimationFrame(entranceFrame);entranceFrame=0;
        for(const animation of entrance)animation.cancel();
        entrance=[];
    }
    const clamp=value=>Math.max(0,Math.min(value,items.length-1));
    const name=role=>role?.name || '创建角色';
    viewport.tabIndex=0;viewport.setAttribute('role','group');viewport.setAttribute('aria-label','角色画廊');
    range.type='range';range.min=0;range.max=items.length-1;range.step=1;range.setAttribute('aria-label','角色列表');
    const cards=items.map((role,i)=>{
        const card=E('div','studio-carousel-card');
        card.dataset.carouselIndex=i;card.setAttribute('role','group');card.setAttribute('aria-label',name(role));
        if(role){
            const cover=E('img');cover.src=role.cover || (role.parts.find(p=>p.name==='角色立绘') || role.parts[0]).url;
            cover.alt='';cover.draggable=false;cover.loading='lazy';card.append(cover);
            const detail=B('查看角色资产',()=>inspect(role),'images','studio-carousel-inspect');card.append(detail);
        }else card.append(create('studio-carousel-create'));
        track.append(card);return card;
    });
    const previous=B('',()=>select(index-1),'chevron-left','studio-carousel-arrow previous');
    const next=B('',()=>select(index+1),'chevron-right','studio-carousel-arrow next');
    previous.setAttribute('aria-label','上一个角色');next.setAttribute('aria-label','下一个角色');
    function move(value,animate){
        position=value;track.classList.toggle('settling',animate);
        track.style.transform='translateX('+(-cardWidth*(value+.5))+'px)';
        cards.forEach((card,i)=>{card.style.opacity=String(1-.8*Math.min(1,Math.abs(i-value)));});
    }
    function select(value,animate=true){
        stopEntrance();
        clearTimeout(wheelTimer);wheelTarget=null;
        const dest=Math.round(clamp(value));move(dest,animate);
        if(index===dest)return;
        if(index>=0){cards[index].removeAttribute('aria-current');cards[index].setAttribute('aria-hidden','true');cards[index].querySelector('button').tabIndex=-1;}
        index=dest;cards[index].setAttribute('aria-current','true');cards[index].setAttribute('aria-hidden','false');cards[index].querySelector('button').tabIndex=0;
        range.value=index;range.setAttribute('aria-valuetext',name(items[index]));
        previous.disabled=index===0;next.disabled=index===items.length-1;
        caption.replaceChildren(E('span','',name(items[index])));
        if(items[index])caption.append(quickAction(items[index]));
        onSelect(items[index]);icons();
    }
    cards.forEach(card=>{card.setAttribute('aria-hidden','true');card.querySelector('button').tabIndex=-1;});
    range.oninput=()=>select(+range.value);
    viewport.onkeydown=e=>{
        if(e.key!=='ArrowLeft' && e.key!=='ArrowRight')return;
        e.preventDefault();e.stopPropagation();select(index+(e.key==='ArrowLeft'?-1:1));
    };
    viewport.onpointerdown=e=>{
        if(e.button!==0 || e.target.closest('button') || drag)return;
        stopEntrance();
        clearTimeout(wheelTimer);wheelTarget=null;
        const card=e.target.closest('[data-carousel-index]');
        drag={id:e.pointerId,x:e.clientX,start:position,lastX:e.clientX,time:performance.now(),velocity:0,moved:false,card:card?Number(card.dataset.carouselIndex):index};
        viewport.focus({preventScroll:true});viewport.setPointerCapture(e.pointerId);
    };
    viewport.onpointermove=e=>{
        if(drag?.id!==e.pointerId)return;
        const dx=e.clientX-drag.x;if(!drag.moved && Math.abs(dx)<=8)return;
        drag.moved=true;viewport.dataset.dragging='true';
        const now=performance.now(),speed=(e.clientX-drag.lastX)/Math.max(8,now-drag.time);
        drag.velocity=.72*drag.velocity+.28*speed;drag.lastX=e.clientX;drag.time=now;
        const raw=drag.start-dx/cardWidth,inside=clamp(raw);move(inside+(raw-inside)*.18,false);
    };
    const release=e=>{
        if(drag?.id!==e.pointerId)return;
        const last=drag;drag=null;delete viewport.dataset.dragging;
        if(viewport.hasPointerCapture(e.pointerId))viewport.releasePointerCapture(e.pointerId);
        const elapsed=performance.now()-last.time,velocity=e.type==='pointerup'?last.velocity*Math.max(0,1-elapsed/120):0;
        select(last.moved?clamp(position)-(Math.abs(velocity)>=.18?velocity*180/cardWidth:0):(e.type==='pointerup'?last.card:index));
    };
    viewport.onpointerup=viewport.onpointercancel=viewport.onlostpointercapture=release;
    viewport.addEventListener('wheel',e=>{
        const delta=Math.abs(e.deltaX)>Math.abs(e.deltaY)?e.deltaX:-e.deltaY;
        if(!delta || drag || items.length<2)return;
        e.preventDefault();stopEntrance();clearTimeout(wheelTimer);
        const pixels=delta*(e.deltaMode===1?16:e.deltaMode===2?viewport.clientWidth:1);
        wheelTarget=clamp((wheelTarget??position)+Math.max(-1.5,Math.min(1.5,pixels*.4/172.2)));
        move(wheelTarget,false);
        wheelTimer=setTimeout(()=>{if(root.isConnected)select(delta>0?Math.ceil(wheelTarget):Math.floor(wheelTarget));},140);
    },{passive:false});
    viewport.append(track);root.append(viewport,caption);
    if(items.length>1)root.append(previous,next,range);
    select(Math.max(0,items.findIndex(role=>role?.id===selectedId)),false);
    if(enter && !matchMedia('(prefers-reduced-motion: reduce)').matches){
        entranceFrame=requestAnimationFrame(()=>{
            if(!root.isConnected)return;
            const offset=viewport.clientWidth/2+cardWidth*(index+1.5);
            entrance=cards.flatMap((card,i)=>items[i]?[card.animate(
                [{transform:'translateX('+offset+'px)'},{transform:'translateX(0)'}],
                {duration:680,delay:i*100,easing:'cubic-bezier(.33,.68,0,1)',fill:'backwards'}
            )]:[]);
        });
    }
    return root;
}
