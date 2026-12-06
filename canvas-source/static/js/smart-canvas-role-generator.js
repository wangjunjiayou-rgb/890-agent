import {mountRoleDots} from './smart-canvas-role-dots.js';
import {readRichText} from './smart-canvas-text.js';

export function roleGenerator(ui,dialog,close,back,create){
    const {element:E,button:B,icons}=ui;
    const header=E('header'),main=E('main','studio-generator-content'),status=E('p'),footer=E('footer','studio-generator-footer');
    const stage=E('div','studio-generator-model'),modelCanvas=E('canvas'),dotsCanvas=E('canvas','studio-generator-dots');
    stage.setAttribute('aria-hidden','true');dotsCanvas.setAttribute('aria-hidden','true');stage.append(modelCanvas);
    const prompt=E('div','studio-generator-prompt'),input=E('div','studio-generator-editor'),menu=E('div','studio-generator-menu');
    const file=E('input');file.type='file';file.accept='image/*';file.hidden=true;
    input.contentEditable='true';input.setAttribute('role','textbox');input.setAttribute('aria-multiline','true');
    input.dataset.placeholder='描述你的角色特征';input.setAttribute('aria-label',input.dataset.placeholder);status.setAttribute('role','status');
    const references=new Map(),objectUrls=[];
    let caret,busy=false,closed=false,motion;
    const text=()=>readRichText(input).prompt.replaceAll('\u200b','').replaceAll('\u00a0',' ');
    const current=()=>input.querySelector('.studio-generator-reference');
    input.onblur=()=>{const s=getSelection();if(s.rangeCount && input.contains(s.anchorNode))caret=s.getRangeAt(0).cloneRange();};
    function menuOpen(value){menu.hidden=!value;pick.setAttribute('aria-expanded',String(value));}
    function outside(event){if(!pick.contains(event.target) && !menu.contains(event.target))menuOpen(false);}
    function layout(){
        const value=text();input.dataset.empty=String(!value);
        prompt.classList.remove('expanded');
        prompt.classList.toggle('expanded',Boolean(current()) || value.includes('\n') || input.scrollHeight>input.clientHeight+1);
        submit.disabled=busy || !value.trim();
    }
    function choose(value){
        if(closed || !value)return;
        const previous=current(),key=crypto.randomUUID(),tag=E('span','studio-generator-reference'),image=E('img');
        let label;
        if(value.file)label=value.name.replace(/\.[^.]+$/,'');
        else{
            label='历史图库';
            try{
                const name=decodeURIComponent(new URL(value.url,location.href).pathname.split('/').filter(Boolean).at(-1) || '');
                const extension=name.lastIndexOf('.');
                label=(extension>0?name.slice(0,extension):name).trim() || label;
            }catch{}
        }
        tag.contentEditable='false';tag.dataset.roleRef=key;tag.title=label;image.alt='';image.draggable=false;
        if(value.file){image.src=URL.createObjectURL(value.file);objectUrls.push(image.src);}else image.src=value.url;
        tag.append(image,E('span','',label));references.set(key,value);
        const range=caret && input.contains(caret.commonAncestorContainer)?caret.cloneRange():document.createRange();
        if(previous)range.selectNode(previous);
        else if(!caret || !input.contains(range.commonAncestorContainer)){range.selectNodeContents(input);range.collapse(false);}
        input.focus();const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
        document.execCommand('insertHTML',false,tag.outerHTML+(previous?'':'&nbsp;'));
        menuOpen(false);layout();
    }
    const pick=B('',()=>menuOpen(menu.hidden)),icon=E('img');icon.src='/static/assets/smart-canvas/character-studio/generation-image-upload.svg';icon.alt='';pick.append(icon);
    pick.setAttribute('aria-label','选择参考图');pick.setAttribute('aria-haspopup','menu');
    const local=B('从本地上传',()=>file.click(),'upload'),assets=B('从我的资产选择',async()=>{
        menuOpen(false);const selected=await ui.pickRoleImage();if(selected && dialog.open)choose(selected);
    },'images');
    menu.setAttribute('role','menu');for(const b of [local,assets])b.setAttribute('role','menuitem');
    menu.append(local,assets);
    file.onchange=()=>{const f=file.files[0];if(f?.type.startsWith('image/'))choose({file:f,name:f.name});file.value='';};
    const submit=B('',async()=>{
        const description=text().trim(),source=references.get(current()?.dataset.roleRef);
        if(busy || !description)return;
        busy=true;menuOpen(false);motion?.setLoading(true);dots.setLoading(true);
        input.contentEditable='false';for(const el of [pick,submit,close,...header.querySelectorAll('button')])el.disabled=true;
        try{
            await create(description,source,status);
        }catch(error){status.textContent=error.message;}
        finally{
            busy=false;motion?.setLoading(false);if(!closed)dots.setLoading(false);
            input.contentEditable='true';for(const el of [pick,close,...header.querySelectorAll('button')])el.disabled=false;
            layout();
        }
    },'zap','primary');submit.setAttribute('aria-label','生成角色');submit.title='生成角色';
    submit.setAttribute('aria-keyshortcuts','Control+Enter Meta+Enter');
    input.oninput=layout;
    input.onpaste=e=>{e.preventDefault();const plain=e.clipboardData.getData('text/plain').replace(/\r\n?/g,'\n').replace(/\n+$/,'');if(plain)document.execCommand('insertText',false,plain);};
    input.ondrop=e=>e.preventDefault();
    input.onkeydown=e=>{
        if(e.key==='Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing){
            e.preventDefault();submit.click();
        }
    };
    function escape(e){if(e.key==='Escape' && !menu.hidden){e.preventDefault();e.stopPropagation();menuOpen(false);pick.focus();}}
    if(back)header.append(B('返回',back,'arrow-left'));
    header.append(close);main.append(dotsCanvas,E('h2','','创建你的新角色'),status);
    const picker=E('div','studio-generator-picker');picker.append(pick,menu,file);
    prompt.append(picker,input,submit);footer.append(prompt);
    dialog.replaceChildren(header,main,stage,footer);dialog.addEventListener('pointerdown',outside);dialog.addEventListener('keydown',escape);
    const dots=mountRoleDots(dotsCanvas,dialog);
    const timer=setTimeout(async()=>{
        try{const {mountRoleModel}=await import('./smart-canvas-role-motion.js');if(!closed){motion=mountRoleModel(stage,dialog);motion.setLoading(busy);}}
        catch{modelCanvas.dataset.ready='unavailable';}
    },matchMedia('(prefers-reduced-motion: reduce)').matches?0:500);
    const unloading=e=>{if(busy){e.preventDefault();e.returnValue='';}};
    window.addEventListener('beforeunload',unloading);
    menuOpen(false);layout();icons();input.focus();
    return ()=>{closed=true;clearTimeout(timer);motion?.dispose();dots.dispose();objectUrls.forEach(url=>URL.revokeObjectURL(url));dialog.removeEventListener('pointerdown',outside);dialog.removeEventListener('keydown',escape);window.removeEventListener('beforeunload',unloading);};
}
