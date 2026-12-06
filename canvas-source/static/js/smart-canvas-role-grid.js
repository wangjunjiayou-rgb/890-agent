import {sourceGlyph} from './smart-canvas-feature-browser.js';

function roleCover(role){
    return role.cover || role.parts.find(p=>p.name==='角色立绘')?.url || role.parts[0]?.url;
}

export function bindRolePreview(ui,role,target,img,appendArrow,disabled=()=>false){
    const main=role.parts.find(p=>p.name==='角色立绘')?.url;
    const urls=[...new Set([roleCover(role),main,...role.parts.map(p=>p.url)].filter(Boolean))];
    let timer,index=0,ready=false;
    if(urls.length)img.src=urls[0];
    function cancel(){clearTimeout(timer);timer=null;}
    function prepare(){
        if(ready || timer || disabled() || urls.length<2)return;
        timer=setTimeout(()=>{
            timer=null;if(!target.isConnected || disabled())return;
            ready=true;
            for(const [delta,label] of [[-1,'上一张'],[1,'下一张']]){
                const icon=sourceGlyph('nt-chevron-right-small');
                if(delta<0)icon.style.transform='scaleX(-1)';
                const arrow=ui.button('',()=>{
                    index=(index+delta+urls.length)%urls.length;img.src=urls[index];img.classList.toggle('alternate',index!==0);
                },icon);
                arrow.setAttribute('aria-label',label+role.name+'预览');arrow.draggable=false;
                arrow.onpointerdown=arrow.ondragstart=e=>{e.preventDefault();e.stopPropagation();};
                arrow.ondblclick=arrow.onkeydown=arrow.onkeyup=e=>e.stopPropagation();
                appendArrow(arrow,delta);
            }
        },120);
    }
    target.addEventListener('pointerenter',prepare);target.addEventListener('pointerleave',cancel);target.addEventListener('focusin',prepare);
    return cancel;
}

export function roleGrid(ui,roles,{selection,isMulti,toggle,inspect,edit,quickAction}){
    const {element:E,button:B}=ui,grid=E('div','studio-role-grid');
    const cards=roles.map(role=>{
        const card=E('article','studio-grid-card'),portrait=E('div','studio-grid-portrait'),img=E('img');
        let startedMulti=false;
        img.loading='lazy';img.decoding='async';img.alt='';img.draggable=false;
        const choose=B('',event=>{
            if(event.detail>1 && !startedMulti)return;
            startedMulti=isMulti();toggle(role);
        },null,'studio-grid-select');choose.setAttribute('aria-label',role.name);
        choose.ondblclick=()=>{if(!startedMulti){if(selection.has(role.id))toggle(role);inspect(role);}};
        const check=E('span','studio-grid-check'),checkIcon=E('i');checkIcon.dataset.lucide='check';check.append(checkIcon);check.ariaHidden='true';
        const view=B('查看角色资产',()=>inspect(role),null,'studio-grid-inspect'),modify=B('',()=>edit(role),'pencil','studio-grid-edit');
        modify.setAttribute('aria-label','编辑角色'+role.name);
        const caption=E('div','studio-grid-caption');caption.append(E('span','',role.name),quickAction(role));
        portrait.append(img,view,modify);card.append(choose,check,portrait,caption);grid.append(card);
        const cancel=bindRolePreview(ui,role,card,img,(arrow,delta)=>{
            arrow.className='studio-grid-arrow';arrow.dataset.direction=delta;portrait.append(arrow);
        },isMulti);
        return ()=>{
            const checked=selection.has(role.id);card.classList.toggle('checked',checked);choose.setAttribute('aria-pressed',String(checked));
            if(isMulti())cancel();
        };
    });
    grid.refreshSelection=()=>{grid.classList.toggle('multi',isMulti());cards.forEach(refresh=>refresh());};
    grid.refreshSelection();return grid;
}

export function roleGridSelection(ui,roles,{toggle,cancel,insert,remove,busy}){
    const {element:E,button:B}=ui,bar=E('div','studio-grid-selection'),portraits=E('div','studio-selected-roles');
    bar.setAttribute('aria-label','已选角色操作栏');portraits.setAttribute('aria-label','已选角色');
    for(const role of roles){
        const tile=E('span'),img=E('img'),unselect=B('',()=>toggle(role),'x');img.src=roleCover(role);img.alt=role.name;
        unselect.setAttribute('aria-label','取消选择'+role.name);tile.append(img,unselect);portraits.append(tile);
    }
    const add=B(busy?'添加中…':'添加到画布',()=>insert(roles),null,'primary');add.disabled=!roles.length;
    bar.append(portraits,B('取消',cancel));
    if(roles.length&&roles.every(r=>r.libraryId)){const del=B('',()=>remove(roles),'trash-2');del.setAttribute('aria-label','删除已选角色');bar.append(del);}
    bar.append(add);if(busy)bar.querySelectorAll('button').forEach(b=>b.disabled=true);return bar;
}
