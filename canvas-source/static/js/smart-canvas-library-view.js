export function libraryDateLabel(time){
    const d=new Date(time<1e12?time*1000:time);
    if(!time || !Number.isFinite(d.getTime()))return '未知日期';
    return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
}
export function libraryVideoDurations(root,className){
    const observer=new IntersectionObserver(entries=>{
        for(const {target:card,isIntersecting} of entries){
            if(!isIntersecting)continue;
            observer.unobserve(card);
            const player=card.querySelector('video') || document.createElement('video');
            player.preload='metadata';
            player.addEventListener('loadedmetadata',()=>{
                if(!card.isConnected || !Number.isFinite(player.duration) || player.duration<=0)return;
                const duration=document.createElement('small');duration.className=className;
                duration.textContent=(Math.ceil(player.duration*10)/10).toFixed(1)+'s';card.append(duration);
            },{once:true});
            player.src=card.dataset.url;
        }
    },{root});
    return observer;
}

export function libraryViewControls({element,button,onDensity,onOrder,onRating,isRatingVisible=()=>true,widths=[248,182,148,128,108]}){
    const control=element('div','library-view-control'),tools=element('div','library-view-options');
    tools.setAttribute('popover','auto');
    const trigger=element('button'),icon=element('i');icon.dataset.lucide='sliders-horizontal';trigger.type='button';trigger.append(icon);
    trigger.title='视图管理';trigger.setAttribute('aria-label',trigger.title);trigger.setAttribute('aria-expanded','false');
    const density=element('input');density.type='range';density.min=0;density.max=4;density.value=2;
    density.setAttribute('aria-label','视图密度');density.oninput=()=>onDensity(widths[density.value]);
    let ascending=false,rating=0;
    function options(title,choices,read,apply){
        const group=element('div','library-view-group'),menu=element('div','library-view-choices'),current=element('span');
        const open=button(title,()=>{
            if(menu.matches(':popover-open')){menu.hidePopover();return;}
            menu.showPopover({source:open});
            const r=open.getBoundingClientRect(),m=menu.getBoundingClientRect(),room=r.right+6+m.width<=innerWidth-6;
            menu.style.left=Math.max(6,room?r.right+6:r.left-m.width-6)+'px';
            menu.style.top=Math.max(6,Math.min(r.top,innerHeight-m.height-6))+'px';
        });open.append(current);open.setAttribute('aria-label',title);open.setAttribute('aria-haspopup','menu');
        menu.setAttribute('popover','auto');menu.setAttribute('role','menu');menu.setAttribute('aria-label',title);
        for(const [value,label] of choices){
            const b=button(label,()=>{menu.hidePopover();if(value!==read()){apply(value);refresh();}});
            b.dataset.value=String(value);b.setAttribute('role','menuitemradio');b.setAttribute('aria-label',label);menu.append(b);
        }
        const refresh=()=>{
            current.textContent=choices.find(([value])=>value===read())[1]+' ›';
            for(const b of menu.children)b.setAttribute('aria-checked',String(b.dataset.value===String(read())));
        };
        menu.addEventListener('beforetoggle',e=>{open.setAttribute('aria-expanded',String(e.newState==='open'));refresh();});
        menu.addEventListener('keydown',e=>{if(e.key==='Escape'){e.stopPropagation();e.preventDefault();menu.hidePopover();open.focus();}});
        group.append(open,menu);refresh();return group;
    }
    const sort=options('排序',[[true,'时间正序'],[false,'时间倒序']],()=>ascending,value=>{ascending=value;onOrder(value);});
    const ratings=onRating?options('评级',[[0,'所有评级'],...[1,2,3,4,5].map(n=>[n,n+' ★'])],()=>rating,value=>{rating=value;onRating(value);}):null;
    tools.addEventListener('beforetoggle',e=>{
        const open=e.newState==='open';trigger.setAttribute('aria-expanded',String(open));
        if(!open)return;
        if(ratings)ratings.hidden=!isRatingVisible();
        const r=trigger.getBoundingClientRect(),w=Math.min(220,innerWidth-12);
        tools.style.left=Math.max(6,Math.min(innerWidth-w-6,r.right-w))+'px';tools.style.width=w+'px';
        tools.style.top=r.bottom+4+'px';
    });
    tools.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();tools.hidePopover();trigger.focus();}});
    tools.append(element('span','','视图密度'),density,sort);if(ratings)tools.append(ratings);control.append(trigger,tools);
    trigger.popoverTargetElement=tools;
    return {control,close:()=>tools.hidePopover(),get ascending(){return ascending;},get rating(){return rating;}};
}
