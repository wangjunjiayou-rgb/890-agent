const legacyHistoryKey='smart-canvas.all-features.recent';
export const featureDragType='application/x-smart-canvas-feature';

function readSetting(key,fallback){
    try{return JSON.parse(localStorage.getItem(key)) ?? fallback;}catch{return fallback;}
}
function featureHistoryKey(){
    try{return legacyHistoryKey+'.'+(localStorage.getItem('gpt_chat_browser_user') || 'local');}
    catch{return legacyHistoryKey+'.local';}
}
function readRecent(key){
    const current=readSetting(key,null);
    if(current!==null)return Array.isArray(current)?current:[];
    const legacy=readSetting(legacyHistoryKey,null);
    if(!Array.isArray(legacy))return [];
    try{localStorage.setItem(key,JSON.stringify(legacy));localStorage.removeItem(legacyHistoryKey);}catch{}
    return legacy;
}
async function rememberTool(key,id){
    const write=()=>{
        const ids=[id,...readRecent(key).filter(previous=>previous!==id)].slice(0,3);
        try{localStorage.setItem(key,JSON.stringify(ids));}catch{}
    };
    if(navigator.locks){
        try{await navigator.locks.request(key,write);return;}catch{}
    }
    write();
}
function element(tag,cls,text){
    const node=document.createElement(tag);
    if(cls)node.className=cls;
    if(text!=null)node.textContent=text;
    return node;
}
function icon(name){
    const node=element('i');
    node.dataset.lucide=name;
    node.setAttribute('aria-hidden','true');
    return node;
}
export function sourceGlyph(name){
    const ns='http://www.w3.org/2000/svg';
    const node=document.createElementNS(ns,'svg'),use=document.createElementNS(ns,'use');
    use.setAttribute('href','/static/images/canvas-directions/feature-icons.svg?v=f6196a4f1075#'+name);
    node.setAttribute('class','feature-glyph');
    node.setAttribute('aria-hidden','true');
    node.append(use);
    return node;
}
function control(label,glyph,cls){
    const node=element('button',cls);
    node.type='button';
    node.setAttribute('aria-label',label);
    if(glyph)node.append(sourceGlyph(glyph));
    return node;
}

export function bindFeatureBrowser({trigger,sections,run=item=>item.run(),icons=()=>{},notify=()=>{},beforeOpen,selectedMediaType,mountDrawer,releaseDrawer}){
    let panel,head,scroll,content,search,field,searchTrigger,popup,parentButton,events;
    let groups=[],leaves=[],expanded=false,searchOpen=false,busy=false,selectedType,dragged;
    function wrongMedia(item){
        return !!(selectedType && item.mediaType && item.mediaType!==selectedType);
    }
    function closeMenu(returnFocus=false){
        if(!popup)return;
        popup.remove();
        popup=null;
        parentButton.setAttribute('aria-expanded','false');
        parentButton.removeAttribute('aria-controls');
        if(returnFocus)parentButton.focus({preventScroll:true});
        parentButton=null;
    }
    function close(returnFocus=true){
        if(!panel)return;
        events.abort();
        closeMenu();
        const closing=panel;
        releaseDrawer?.(closing);
        closing.close();
        closing.inert=true;
        const transitions=closing.getAnimations();
        if(transitions.length)Promise.allSettled(transitions.map(t=>t.finished)).then(()=>closing.remove());
        else closing.remove();
        panel=null;dragged=null;
        busy=false;
        trigger.setAttribute('aria-expanded','false');
        if(returnFocus)trigger.focus({preventScroll:true});
    }
    function placePopup(){
        if(!popup)return;
        const r=parentButton.getBoundingClientRect(),margin=6;
        const width=Math.min(expanded?r.width:220,innerWidth-margin*2);
        popup.style.width=width+'px';
        const height=popup.getBoundingClientRect().height;
        let left=expanded?r.left:r.right+3;
        let top=expanded?r.bottom+3:r.top;
        if(!expanded && left+width>innerWidth-margin)left=r.left-width-3;
        if(expanded && top+height>innerHeight && r.top>innerHeight-r.bottom)top=r.top-height-3;
        popup.style.left=Math.max(margin,Math.min(left,innerWidth-width-margin))+'px';
        const verticalMargin=expanded?0:margin;
        popup.style.top=Math.max(verticalMargin,Math.min(top,innerHeight-height-verticalMargin))+'px';
    }
    function labelFor(item){
        const label=element('span','feature-label'),name=element('span','feature-name',item.label);
        label.append(name);
        if(item.badge)label.append(element('small','feature-badge',item.badge));
        if(item.modelHint){
            const mark=element('span','feature-model-mark');
            mark.title=item.modelHint;mark.setAttribute('aria-hidden','true');label.append(mark);
        }
        return label;
    }
    async function choose(item,point){
        if(busy || item.disabled || wrongMedia(item))return;
        const origin=panel,active=parentButton || document.activeElement,ownerKey=featureHistoryKey();
        let historyWrite;
        const recordPick=()=>historyWrite ??= rememberTool(ownerKey,item.id);
        busy=true;
        closeMenu();
        try{
            const result=await run(item,point,recordPick);
            if(result===false){
                if(panel===origin && active?.isConnected)active.focus({preventScroll:true});
                return;
            }
            await recordPick();
            if(panel===origin)close(false);
        }catch(error){notify(error);}
        finally{if(panel===origin)busy=false;}
    }
    function openMenu(item,target,fromKeyboard){
        const same=parentButton===target;
        closeMenu();
        if(same)return;
        parentButton=target;
        popup=element('div','feature-choices');
        popup.id='canvas-feature-choices';
        popup.setAttribute('role','menu');
        popup.setAttribute('aria-label',item.label);
        popup.setAttribute('popover','manual');
        target.setAttribute('aria-controls',popup.id);
        target.setAttribute('aria-expanded','true');
        for(const child of item.children){
            const row=control(child.label,null,'feature-choice');
            row.setAttribute('role','menuitem');
            row.dataset.featureId=child.id;
            row.disabled=!!child.disabled || wrongMedia(child);
            if(row.disabled)row.title=child.reason || '当前所选节点类型不适用';
            row.append(labelFor(child));
            row.onclick=()=>choose(child);
            popup.append(row);
        }
        panel.append(popup);
        popup.showPopover();
        placePopup();
        if(fromKeyboard)popup.querySelector('button:enabled')?.focus();
    }
    function tool(item,context){
        const row=control(item.label,null,'feature-tool');
        row.dataset.featureId=item.id;
        row.disabled=!!item.disabled || wrongMedia(item) || !!item.children?.every(wrongMedia);
        if(row.disabled)row.title=item.reason || '当前所选节点类型不适用';
        const glyph=element('span','feature-icon'),text=element('span','feature-text');
        glyph.append(item.sourceIcon?sourceGlyph(item.sourceIcon):icon(item.icon || 'shapes'));
        text.append(labelFor(item));
        if(context)text.append(element('small','feature-context',context));
        row.append(glyph,text);
        if(item.children?.length){
            row.setAttribute('aria-haspopup','menu');
            row.setAttribute('aria-expanded','false');
            const arrow=element('span','feature-chevron');
            arrow.append(sourceGlyph('chevron'));row.append(arrow);
            row.onclick=e=>openMenu(item,row,e.detail===0);
        }else{
            row.onclick=()=>choose(item);
            if(!expanded && !row.disabled && item.id==='utility.director'){
                row.draggable=true;
                row.ondragstart=e=>{dragged=item;e.dataTransfer.setData(featureDragType,item.id);e.dataTransfer.effectAllowed='copy';};
                row.ondragend=()=>{dragged=null;};
            }
        }
        return row;
    }
    function section(title,items,contextual=false){
        const part=element('section','feature-section'),grid=element('div','feature-grid');
        part.setAttribute('aria-label',title);
        for(const entry of items)grid.append(contextual?tool(entry.item,entry.context):tool(entry));
        part.append(element('h3',null,title),grid);
        return part;
    }
    function draw(){
        closeMenu();
        content.replaceChildren();
        const term=field.value.trim().toLowerCase();
        if(term){
            const matches=leaves.filter(x=>x.search.includes(term));
            if(matches.length)content.append(section('搜索结果',matches,true));
            else{
                const empty=element('div','feature-empty'),message=element('p',null,expanded?'未找到相关功能':'未找到功能');
                message.setAttribute('role','status');
                const reset=control('清空关键词',null,'feature-reset');
                reset.textContent='清空关键词';
                reset.onclick=()=>{field.value='';draw();setSearch(true);};
                empty.append(sourceGlyph('empty'),message,reset);content.append(empty);
            }
        }else{
            const recent=readRecent(featureHistoryKey()).map(id=>leaves.find(x=>x.item.id===id)?.item).filter(Boolean);
            if(recent.length)content.append(section('最近使用',recent));
            for(const group of groups)if(group.items.length)content.append(section(group.title,group.items));
        }
        scroll.scrollTop=0;
        icons();
    }
    function setSearch(open,focus=true){
        searchOpen=open;
        head.dataset.search=String(open);
        searchTrigger.hidden=open;
        searchTrigger.setAttribute('aria-expanded',String(open));
        field.disabled=!open;
        search.querySelector('.feature-clear').hidden=!open;
        if(open && focus)field.focus({preventScroll:true});
    }
    function setLayout(value){
        closeMenu();
        releaseDrawer?.(panel);
        expanded=value;
        panel.classList.toggle('feature-modal',value);
        panel.classList.toggle('feature-drawer',!value);
        head=element('div','feature-head');
        const title=element('h2',null,'全部功能');
        search=element('div','feature-search');
        searchTrigger=control('搜索功能','search','feature-search-trigger');
        field=element('input');field.type='text';field.placeholder='搜索功能';field.setAttribute('aria-label','搜索功能');
        const clear=control('清除搜索','clear','feature-clear');
        const loupe=element('span','feature-search-icon');loupe.append(sourceGlyph('search'));
        search.append(searchTrigger,loupe,field,clear);
        searchTrigger.onclick=()=>setSearch(true);
        clear.onclick=()=>{
            if(field.value){field.value='';draw();setSearch(true);}
            else{setSearch(false);searchTrigger.focus({preventScroll:true});}
        };
        search.onfocusout=e=>{
            if(expanded && !field.value && !search.contains(e.relatedTarget))setSearch(false);
        };
        field.oninput=draw;
        const toggle=control(value?'收起全部功能':'展开全部功能',value?'collapse':'expand','feature-toggle');
        toggle.title=value?'收起':'展开';
        if(!value)toggle.append(document.createTextNode('展开'));
        toggle.onclick=()=>{
            panel.close();
            setLayout(!expanded);
        };
        head.append(title,search,toggle);
        if(value){
            const exit=control('关闭','close','feature-close');
            exit.onclick=()=>close();
            head.append(exit);
        }
        content=element('div','feature-content');
        scroll=element('div','feature-scroll');scroll.append(content);
        scroll.onscroll=placePopup;
        panel.replaceChildren(head,scroll);
        setSearch(value,false);
        if(value)panel.showModal();else panel.show();
        if(!value)mountDrawer?.(panel,head);
        draw();
        if(value)setSearch(true);
        else panel.focus({preventScroll:true});
    }
    function handleKey(e){
        if(e.key==='Escape'){
            e.preventDefault();e.stopPropagation();
            if(popup)closeMenu(true);
            else if(!expanded && searchOpen){field.value='';draw();setSearch(false);searchTrigger.focus();}
            else if(expanded || panel.dataset.pinned!=='true')close();
            return;
        }
        if(popup && ['ArrowDown','ArrowUp','Home','End'].includes(e.key)){
            const items=Array.from(popup.querySelectorAll('button:enabled'));
            if(items.length){
                e.preventDefault();
                const index=items.indexOf(document.activeElement);
                let next;
                if(e.key==='Home' || (index<0 && e.key==='ArrowDown'))next=0;
                else if(e.key==='End' || (index<0 && e.key==='ArrowUp'))next=items.length-1;
                else next=(index+(e.key==='ArrowUp'?-1:1)+items.length)%items.length;
                items[next].focus();
            }
        }
        e.stopPropagation();
    }
    function open(){
        if(panel || trigger.disabled)return;
        beforeOpen?.();
        const selected=selectedMediaType?.();
        selectedType=['video','image','audio'].includes(selected)?selected:null;
        groups=typeof sections==='function'?sections():sections;
        leaves=groups.flatMap(group=>group.items.flatMap(parent=>(parent.children || [parent]).map(item=>{
            const context=[group.title,...(parent.children?[parent.label]:[])].join(' · ');
            const search=[context,item.label,...(parent.keywords || []),...(item.keywords || [])].join(' ').toLowerCase();
            return {item,context,search};
        })));
        panel=element('dialog','canvas-feature-browser');
        panel.tabIndex=-1;
        panel.setAttribute('aria-label','全部功能');
        panel.onkeydown=handleKey;
        panel.oncancel=e=>{e.preventDefault();if(popup)closeMenu(true);else close();};
        document.body.append(panel);
        events=new AbortController();
        const {signal}=events;
        document.addEventListener('pointerdown',e=>{
            if(busy || e.target.closest('dialog[open]') && !panel.contains(e.target) || trigger.contains(e.target))return;
            if(popup && !popup.contains(e.target) && !parentButton.contains(e.target))closeMenu();
            if(!expanded && !panel.contains(e.target)){if(panel.dataset.pinned!=='true')close(false);return;}
            if(e.target===panel){
                const r=panel.getBoundingClientRect();
                if(e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom)close();
            }
        },{capture:true,signal});
        window.addEventListener('resize',placePopup,{signal});
        trigger.setAttribute('aria-expanded','true');
        setLayout(false);
    }
    trigger.setAttribute('aria-haspopup','dialog');
    trigger.setAttribute('aria-expanded','false');
    trigger.querySelector('svg,i')?.replaceWith(sourceGlyph('trigger'));
    trigger.onclick=()=>{if(!panel)open();else if(expanded || panel.dataset.pinned!=='true')close();};
    function drop(transfer,point){
        if(panel && dragged && transfer.getData(featureDragType)===dragged.id)choose(dragged,point);
        dragged=null;
    }
    return {open,close,drop};
}
