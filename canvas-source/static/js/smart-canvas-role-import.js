import {imageRoles} from './smart-canvas-cast.js';

export function openRoleCreationMenu(ui,trigger,generate,created){
    const {element:E,button:B,icons}=ui;
    const existing=trigger.popoverTargetElement;
    if(existing?.matches(':popover-open')){
        trigger.popoverTargetAction='hide';existing.hidePopover();trigger.focus({preventScroll:true});return;
    }
    const menu=E('div','market-role-menu');menu.popover='auto';menu.setAttribute('role','menu');
    const item=(name,glyph,action)=>{const b=B(name,action,glyph);b.setAttribute('role','menuitem');return b;};
    const newRole=item('生成新角色','user-round-plus',()=>{menu.hidePopover();generate();});
    const branch=E('div','role-import-branch'),sub=E('div','market-role-submenu');
    const expand=item('导入已有角色','contact-round',()=>{showSub(true);local.focus();});expand.setAttribute('aria-haspopup','menu');
    const arrow=E('i');arrow.dataset.lucide='chevron-right';expand.append(arrow);
    sub.setAttribute('role','menu');sub.hidden=true;expand.setAttribute('aria-expanded','false');
    const file=E('input');file.type='file';file.accept='image/*';file.hidden=true;
    const local=item('从本地导入','upload',()=>file.click());
    const assets=item('从我的资产导入','images',async()=>{
        menu.hidePopover();
        const asset=await ui.pickRoleImage();if(asset)confirmRoleImport(ui,asset,created);
    });
    file.onchange=()=>{const image=file.files[0];if(!image?.type.startsWith('image/'))return;menu.hidePopover();confirmRoleImport(ui,{file:image,name:image.name},created);};
    sub.append(local,assets);branch.append(expand,sub);menu.append(newRole,branch,file);trigger.parentElement.append(menu);
    function showSub(open){
        sub.hidden=!open;expand.setAttribute('aria-expanded',String(open));
        if(!open)return;
        const r=expand.getBoundingClientRect();
        const narrow=innerWidth<=640;
        sub.style.left=Math.max(8,narrow?Math.min(r.left,innerWidth-sub.offsetWidth-8):r.right+sub.offsetWidth<=innerWidth-8?r.right:r.left-sub.offsetWidth)+'px';
        sub.style.top=Math.max(8,Math.min(narrow?r.bottom:r.top,innerHeight-sub.offsetHeight-8))+'px';
    }
    newRole.onpointerenter=()=>showSub(false);branch.onpointerenter=()=>showSub(true);
    menu.onkeydown=e=>{
        if(e.key==='Escape'){
            e.preventDefault();e.stopPropagation();menu.hidePopover();trigger.focus({preventScroll:true});
        }else if(e.key==='ArrowLeft' && !sub.hidden){
            e.preventDefault();e.stopPropagation();
            showSub(false);expand.focus();
        }else if(e.key==='ArrowRight' && e.target===expand){
            e.preventDefault();showSub(true);local.focus();
        }else if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)){
            e.preventDefault();e.stopPropagation();
            const options=sub.contains(e.target)?[local,assets]:[newRole,expand],i=options.indexOf(e.target);
            const next=e.key==='Home'?0:e.key==='End'?options.length-1:(i+(e.key==='ArrowDown'?1:-1)+options.length)%options.length;
            options[next].focus();
        }
    };
    trigger.popoverTargetElement=menu;trigger.popoverTargetAction='show';menu.showPopover();icons();
    const r=trigger.getBoundingClientRect(),side=trigger.classList.contains('market-role-create') && r.right+8+menu.offsetWidth<=innerWidth-8;
    const anchorLeft=trigger.classList.contains('studio-role-create')?r.right-menu.offsetWidth:r.left;
    menu.style.left=Math.max(8,side?r.right+8:Math.min(anchorLeft,innerWidth-menu.offsetWidth-8))+'px';
    menu.style.top=Math.max(8,side?Math.min(r.top,innerHeight-menu.offsetHeight-8):r.bottom+menu.offsetHeight+8>innerHeight?r.top-menu.offsetHeight-4:r.bottom+4)+'px';
    trigger.setAttribute('aria-expanded','true');
    menu.ontoggle=()=>{if(!menu.matches(':popover-open')){
        if(trigger.popoverTargetElement===menu){
            trigger.popoverTargetElement=null;trigger.setAttribute('aria-expanded','false');
            if(document.activeElement===document.body || document.activeElement===trigger.closest('dialog'))trigger.focus({preventScroll:true});
        }
        menu.remove();
    }};newRole.focus();
}

function confirmRoleImport(ui,source,created){
    const {element:E,button:B,json,request,icons}=ui;
    const dialog=E('dialog','role-import-confirm'),header=E('header'),preview=E('img'),desc=E('textarea'),label=E('label'),consent=E('input'),footer=E('footer'),error=E('output');
    dialog.setAttribute('aria-label','导入已有角色');preview.alt='角色预览';preview.src=source.file?URL.createObjectURL(source.file):source.url;
    desc.placeholder='可选：补充角色外貌、服装或气质描述';
    consent.type='checkbox';label.append(consent,document.createTextNode('我确认拥有该素材及人物形象的合法使用授权'));
    error.setAttribute('role','status');const close=B('',()=>dialog.close(),'x');close.setAttribute('aria-label','关闭');
    header.append(E('strong','','导入已有角色'),close);
    let uploaded=source.url,busy=false;
    const cancel=B('取消',()=>dialog.close()),save=B('导入并创建',async()=>{
        if(busy || !consent.checked)return;busy=true;error.textContent='';
        for(const control of [cancel,close,save,consent,desc])control.disabled=true;
        let id;
        try{
            uploaded||=(await ui.upload(source.file,source.name)).url;
            const {library}=await json('/api/asset-library');
            const dest=library.libraries.find(l=>l.id===library.active_library_id) || library.libraries[0];
            const base=(source.name || '').replace(/\.[^.]+$/,'').trim().slice(0,44) || '新角色';
            const taken=new Set(dest.categories.map(c=>c.name));
            let name=base;for(let i=2;taken.has('角色 · '+name);i++)name=base+' ('+i+')';
            const response=await json('/api/asset-library/roles',request('POST',{library_id:dest.id,name,description:desc.value.trim(),items:[{name:imageRoles[1],url:uploaded}]}));
            id=response.category.id;
        }catch(e){error.textContent=e.message;}
        finally{busy=false;for(const control of [cancel,close,save,consent,desc])control.disabled=false;save.disabled=!consent.checked;}
        if(id){dialog.close();await created(id);}
    });
    save.disabled=true;consent.onchange=()=>{save.disabled=!consent.checked;};footer.append(cancel,save);
    dialog.oncancel=e=>{if(busy)e.preventDefault();};
    dialog.onclose=()=>{if(source.file)URL.revokeObjectURL(preview.src);dialog.remove();};
    dialog.append(header,preview,desc,label,error,footer);document.body.append(dialog);dialog.showModal();icons();
}
