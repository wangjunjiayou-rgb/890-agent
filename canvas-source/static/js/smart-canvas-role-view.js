export function roleFilter(ui,title,values,picked,expanded,onChange){
    const {element:E}=ui,box=E('details','studio-filter-menu'),summary=E('summary'),options=E('div');
    box.classList.toggle('studio-library-filter',expanded);box.append(summary,options);
    function caption(){
        const selected=values.filter(v=>picked.has(v)).join('、');
        if(!expanded){summary.textContent=selected || title;return;}
        const label=E('span','',title);summary.replaceChildren(label);summary.classList.toggle('active',Boolean(selected));
        const glyph=E('i');
        if(!selected){glyph.dataset.lucide='chevron-down';summary.append(glyph);return;}
        const clear=E('span','studio-clear-filter');clear.tabIndex=0;clear.setAttribute('role','button');clear.setAttribute('aria-label','清除'+title+'筛选');
        glyph.dataset.lucide='x';clear.append(glyph);
        function reset(event){event.preventDefault();event.stopPropagation();picked.clear();options.querySelectorAll('input').forEach(input=>input.checked=false);caption();onChange();summary.focus();}
        clear.onclick=reset;clear.onkeydown=e=>{if(e.key==='Enter' || e.key===' ')reset(e);};
        summary.prepend(clear);summary.append(E('span','studio-filter-selected',selected));
    }
    for(const value of values){
        const row=E('label'),check=E('input');check.type='checkbox';check.checked=picked.has(value);
        if(expanded)row.append(E('span','',value),check);else row.append(check,document.createTextNode(value));
        check.onchange=()=>{if(check.checked)picked.add(value);else picked.delete(value);caption();onChange();};
        options.append(row);
    }
    caption();
    box.ontoggle=()=>{if(box.open)box.parentElement?.querySelectorAll('details[open]').forEach(other=>{if(other!==box)other.open=false;});};
    return box;
}

export function roleViewMenu(ui,{grid,order,changeView,changeOrder}){
    const {element:E,button:B}=ui;
    const root=E('div','studio-view'),menu=E('div','studio-view-menu'),sort=E('div','studio-view-sort'),flyout=E('div','studio-sort-flyout');
    const trigger=B('',()=>setOpen(menu.hidden),'sliders-horizontal');
    trigger.setAttribute('aria-label','视图');trigger.setAttribute('aria-haspopup','menu');
    const orderLabel=order==='asc'?'时间正序':'时间倒序';
    const sortButton=B('排序',()=>setSort(flyout.hidden));
    const summary=E('span','studio-sort-label',orderLabel),arrow=E('i');arrow.dataset.lucide='chevron-right';sortButton.append(summary,arrow);sortButton.setAttribute('aria-haspopup','menu');
    function setSort(open){flyout.hidden=!open;sortButton.setAttribute('aria-expanded',String(open));}
    function setOpen(open){menu.hidden=!open;trigger.setAttribute('aria-expanded',String(open));setSort(false);}
    function option(label,glyph,selected,action){
        const b=B(label,action,glyph);b.setAttribute('aria-pressed',String(selected));
        if(selected){const check=E('i','studio-view-check');check.dataset.lucide='check';b.append(check);}
        return b;
    }
    const select=(value,action)=>{setOpen(false);action(value);};
    const viewGrid=option('宫格视图','grid-2x2',grid,()=>select(true,changeView));
    const carousel=option('画廊视图','gallery-horizontal-end',!grid,()=>select(false,changeView));
    const list=E('div','studio-sort-list');list.setAttribute('role','menu');
    for(const [value,label] of [['asc','时间正序'],['desc','时间倒序']])list.append(option(label,null,order===value,()=>select(value,changeOrder)));
    flyout.append(list);sort.append(sortButton,flyout);
    sort.onpointerenter=e=>{if(e.pointerType==='mouse')setSort(true);};
    sort.onpointerleave=e=>{if(e.pointerType==='mouse')setSort(false);};
    menu.setAttribute('role','menu');menu.append(E('span','studio-view-heading','视图'),carousel,viewGrid,E('hr'),sort);
    root.append(trigger,menu);setOpen(false);
    root.addEventListener('keydown',e=>{
        if(e.key==='ArrowLeft' && e.target===sortButton){e.preventDefault();setSort(true);list.querySelector('button').focus();return;}
        if(e.key==='Escape' && !menu.hidden){
            e.preventDefault();e.stopPropagation();
            if(!flyout.hidden){setSort(false);sortButton.focus();}else{setOpen(false);trigger.focus();}
        }
    });
    root.onfocusout=e=>{if(e.relatedTarget && !root.contains(e.relatedTarget))setOpen(false);};
    return {root,dismiss:target=>{if(!root.contains(target))setOpen(false);}};
}
