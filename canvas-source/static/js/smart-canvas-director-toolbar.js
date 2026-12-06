export function directorToolbar(stage,onMode,onPhoto,onTimeline){
    const nav=document.createElement('nav');
    nav.className='director-stage-tools';nav.setAttribute('aria-label','导演台工具');
    const modes=[['translate','移动','V','mouse-pointer-2'],['rotate','旋转','R','rotate-3d'],['scale','缩放','F','expand']];
    function glyph(name){
        const icon=document.createElement('i');icon.dataset.lucide=name;icon.setAttribute('aria-hidden','true');return icon;
    }
    function button(label,icon){
        const b=document.createElement('button');b.type='button';b.dataset.tip=label;b.setAttribute('aria-label',label);
        b.append(glyph(icon));nav.append(b);return b;
    }
    const move=button('移动',modes[0][3]),photo=button('截图','camera'),time=button('动画时间轴','timeline');
    photo.setAttribute('aria-label','拍摄机位截图');
    move.setAttribute('aria-haspopup','true');move.setAttribute('aria-expanded','false');
    time.setAttribute('aria-pressed','false');
    const menu=document.createElement('div');menu.className='director-tool-modes';menu.hidden=true;
    for(const [mode,name,key,icon] of modes){
        const option=document.createElement('button'),shortcut=document.createElement('kbd');
        option.type='button';option.dataset.mode=mode;shortcut.textContent=key;
        option.setAttribute('aria-label',name);option.append(glyph(icon),name,shortcut);
        option.onclick=()=>{onMode(mode);closeMenu();move.focus();};menu.append(option);
    }
    nav.append(menu);stage.append(nav);
    const error=document.createElement('div');error.className='director-shot-error';error.setAttribute('role','alert');error.hidden=true;stage.append(error);
    function closeMenu(){menu.hidden=true;move.setAttribute('aria-expanded','false');}
    move.onclick=()=>{menu.hidden=!menu.hidden;move.setAttribute('aria-expanded',String(!menu.hidden));};
    photo.onclick=onPhoto;
    time.onclick=()=>{
        const show=time.getAttribute('aria-pressed')!=='true';
        time.setAttribute('aria-pressed',String(show));onTimeline(show);nav.classList.toggle('timeline-open',show);
    };
    const dialog=stage.closest('dialog');
    dialog.addEventListener('pointerdown',e=>{if(!nav.contains(e.target))closeMenu();});
    dialog.addEventListener('keydown',e=>{
        if(e.target.closest('dialog')!==dialog)return;
        if(e.key==='Escape' && !menu.hidden){e.preventDefault();e.stopPropagation();closeMenu();move.focus();return;}
        if(e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.target.closest('input,textarea,select,[contenteditable=true]'))return;
        const choice=modes.find(([, ,key])=>key===e.key.toUpperCase());
        if(choice && !menu.querySelector('[data-mode='+choice[0]+']').disabled){e.preventDefault();e.stopPropagation();onMode(choice[0]);closeMenu();}
    });
    window.lucide?.createIcons({root:nav});
    const shutter=photo.firstElementChild;
    const loader=document.createElementNS('http://www.w3.org/2000/svg','svg');
    loader.setAttribute('viewBox','0 0 20 20');loader.setAttribute('aria-hidden','true');
    // The director uses the libtv:loading silhouette in its 16 px progress state.
    loader.innerHTML='<path d="M6.91.49a10 10 0 0 1 6.18 0 1 1 0 1 1-.62 1.9A8 8 0 1 0 18 10a1 1 0 1 1 2 0A10 10 0 1 1 6.91.5" fill="currentColor"/>';
    return {photo,error,setSaving(saving){
        const icon=saving?loader:shutter;
        if(photo.firstElementChild!==icon)photo.replaceChildren(icon);
        photo.setAttribute('aria-busy',String(saving));photo.dataset.tip=saving?'正在上传截图…':'截图';
    },select(mode,allowed){
        const choice=modes.find(([id])=>id===mode);
        move.replaceChildren(glyph(choice[3]));window.lucide?.createIcons({root:move});
        for(const b of menu.children){b.disabled=!allowed.includes(b.dataset.mode);b.setAttribute('aria-pressed',String(b.dataset.mode===mode));}
    }};
}
