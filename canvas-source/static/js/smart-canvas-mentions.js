import {readPrompt,promptSelection,promptOffsetBefore,setPromptSelection} from './smart-canvas-prompt.js';
import {openReferenceMediaPreview} from './smart-canvas-reference-cards.js';

const names={image:'图片',video:'视频',audio:'音频',text:'文本'};
const icons={image:'image',video:'video',audio:'audio-lines',text:'type'};
const kindOf=src=>({director:'image',edit:'video',script:'text'})[src.type] || src.type;

// Measure the @ in the textarea's own wrapping and font, before focus moves to the search field.
function textareaTriggerOffset(input,start){
    const css=getComputedStyle(input),mirror=document.createElement('div'),mark=document.createElement('span');
    mirror.style.cssText='position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;box-sizing:border-box;border:0';
    for(const key of ['font','lineHeight','letterSpacing','whiteSpace','overflowWrap','wordBreak','tabSize','padding','textAlign','direction'])mirror.style[key]=css[key];
    mirror.style.width=input.clientWidth+'px';mark.textContent='@';
    mirror.append(input.value.slice(0,start),mark,input.value.slice(start+1));document.body.append(mirror);
    const rect=mark.getBoundingClientRect();mirror.remove();
    return {x:input.clientLeft+rect.x,y:input.clientTop+rect.y,height:rect.height};
}

export function bindPromptMentions(input,{target,nodes,incoming,select,assets,unavailable,notify}){
    let menu,main,side,search,selected=-1,category='',query='',start,end,allConnected=false,hideSide,swap,positionFrame,triggerRect;
    let previewTimer,preview;
    input.toggleAttribute('data-swap-references',true);
    const types=target.type==='image'?['image','text']:['image','video','audio','text'];
    const connected=new Set(incoming.map(e=>e.from)),byId=new Map(nodes.map(src=>[src.id,src]));
    const sources=[...Array.from(connected,id=>byId.get(id)),...nodes.filter(src=>!connected.has(src.id))]
        .filter(src=>src && src!==target && src.resourceType!=='reference' && types.includes(kindOf(src)) &&
            (kindOf(src)==='text'?src.prompt?.trim():src.url));
    function close(restore=false){
        if(!menu)return;
        clearTimeout(hideSide);cancelAnimationFrame(positionFrame);hidePreview();
        document.removeEventListener('keydown',keyboard,true);
        const caret=restore && swap && input.contains(swap)?promptOffsetBefore(input,swap)+readPrompt(swap).length:end;
        swap?.querySelector('.prompt-reference-swap')?.setAttribute('aria-expanded','false');swap=null;
        const dismiss=menu;menu=null;dismiss.remove();side=null;category='';allConnected=false;
        input.setAttribute('aria-expanded','false');
        if(restore && input.isConnected){input.focus({preventScroll:true});setPromptSelection(input,caret,caret);}
    }
    function listMessage(list,text){
        const label=document.createElement('div');label.className=text?'mention-heading':'mention-empty';label.textContent=text || '暂无可引用资产，请连入后操作';list.append(label);
    }
    function hidePreview(){
        clearTimeout(previewTimer);preview?.querySelector('video')?.pause();preview?.remove();preview=null;
    }
    function sourceThumb(src,glyph){
        const face=document.createElement('span'),kind=kindOf(src);
        face.className='mention-thumb';face.dataset.mediaKind=kind;face.setAttribute('aria-hidden','true');
        let url=kind==='image'?src.url:null;
        if(kind==='video'){
            if(src.poster)url=src.poster;
            else if(/^\/(assets|output)\//.test(src.url))url='/api/media-preview?w=64&url='+encodeURIComponent(src.url);
            else if(src.url.startsWith('/static/'))url='/api/smart-canvas/video-cover?url='+encodeURIComponent(src.url);
        }
        function fallback(){
            if(preview?.parentElement===face)hidePreview();
            const icon=document.createElement('i');icon.dataset.lucide=glyph;face.replaceChildren(icon);
            face.onmouseenter=face.onmouseleave=null;window.lucide?.createIcons({root:face});
        }
        if(!url){fallback();return face;}
        const img=document.createElement('img');img.alt='';img.draggable=false;img.loading='lazy';img.onerror=fallback;img.src=url;face.append(img);
        face.onmouseenter=()=>{hidePreview();previewTimer=setTimeout(()=>{
            if(img.isConnected && face.matches(':hover'))preview=openReferenceMediaPreview(face,src,kind,false);
        },200);};
        face.onmouseleave=hidePreview;return face;
    }
    function row(list,label,glyph,act,src){
        const b=document.createElement('button');b.type='button';b.setAttribute('role','option');
        if(src)b.dataset.sourceId=src.id;
        const graphic=src?sourceThumb(src,glyph):document.createElement('i');if(!src)graphic.dataset.lucide=glyph;
        const text=document.createElement('span');text.textContent=label;b.title=label;b.append(graphic,text);
        b.onpointerdown=e=>e.preventDefault();
        b.onclick=e=>{e.stopPropagation();try{act();}catch(error){notify(error);}};
        b.onmouseenter=()=>{if(list===main && !b.dataset.kind)scheduleHide();};
        list.append(b);return b;
    }
    function highlight(b){
        if(!menu)return;
        const rows=buttons();selected=rows.indexOf(b);
        for(const r of menu.querySelectorAll('button'))r.setAttribute('aria-selected',String(r===b));
        b.id='prompt-mention-current';search.setAttribute('aria-activedescendant',b.id);
        for(const r of menu.querySelectorAll('button[id]'))if(r!==b)r.removeAttribute('id');
    }
    function buttons(){return [...(side || main).querySelectorAll('button[data-source-id]:not(:disabled)')];}
    function resetHighlight(){selected=-1;search.removeAttribute('aria-activedescendant');menu.querySelector('[aria-selected=true]')?.removeAttribute('aria-selected');}
    function removeSide(){clearTimeout(hideSide);if(side){side.remove();side=null;main.querySelector('[aria-expanded=true]')?.setAttribute('aria-expanded','false');resetHighlight();}category='';}
    function scheduleHide(){clearTimeout(hideSide);if(side)hideSide=setTimeout(removeSide,180);}
    function choose(source){
        if(swap){
            if(!input.contains(swap) || !input.isContentEditable){close();return;}
            start=promptOffsetBefore(input,swap);end=start+readPrompt(swap).length;
            if(source.id===swap.dataset.referenceId){close(true);return;}
        }
        const pos=[start,end];close();select(source,...pos);
    }
    function addSource(list,src){
        const b=row(list,src.title || names[kindOf(src)],icons[kindOf(src)],()=>choose(src),src);
        const reason=unavailable(src,Boolean(swap));if(reason){b.disabled=true;b.title=reason;}
        return b;
    }
    function showType(type,b){
        clearTimeout(hideSide);if(category===type)return;
        hidePreview();
        removeSide();resetHighlight();category=type;b.setAttribute('aria-expanded','true');
        side=document.createElement('div');side.className='mention-side';menu.append(side);
        side.onmouseenter=()=>clearTimeout(hideSide);side.onmouseleave=scheduleHide;
        const matches=sources.filter(src=>kindOf(src)===type);
        for(const src of matches)addSource(side,src);
        if(!matches.length)listMessage(side);
        window.lucide?.createIcons({root:side});placeSide();
    }
    function paint(){
        hidePreview();removeSide();main.replaceChildren();main.scrollTop=0;resetHighlight();
        const kinds=swap?types.filter(type=>type!=='text'):types;
        const needle=query.toLocaleLowerCase(),matches=sources.filter(src=>kinds.includes(kindOf(src)) && (src.title || '').toLocaleLowerCase().includes(needle));
        const linked=matches.filter(src=>connected.has(src.id) && (!swap || input.referenceLabels?.has(src.id)));
        if(linked.length){
            listMessage(main,'已引用');
            for(const src of (query || allConnected?linked:linked.slice(0,12)))addSource(main,src);
            if(!query && !allConnected && linked.length>12)row(main,'更多','ellipsis',()=>{
                const top=main.scrollTop;allConnected=true;paint();main.scrollTop=top;
            });
        }
        if(query){
            for(const type of kinds){
                const matching=matches.filter(src=>kindOf(src)===type && !connected.has(src.id));
                if(matching.length){listMessage(main,names[type]);matching.forEach(src=>addSource(main,src));}
            }
            if(!main.childElementCount)listMessage(main);
        }else{
            listMessage(main,'素材引用');
            for(const type of kinds){
                const b=row(main,names[type],icons[type],()=>showType(type,b));b.dataset.kind=type;
                b.setAttribute('aria-expanded','false');b.onfocus=b.onmouseenter=()=>showType(type,b);
            }
            if(!swap)row(main,'资产','folder',()=>{const pos=[start,end];close();assets(...pos).catch(notify);});
        }
        window.lucide?.createIcons({root:main});
    }
    function display(){
        menu=document.createElement('div');menu.className='prompt-mention-menu';menu.popover='auto';
        menu.ontoggle=e=>{if(menu===e.target && !menu.matches(':popover-open'))close();};
        const panel=document.createElement('div'),label=document.createElement('label'),icon=document.createElement('i');
        panel.className='mention-main';label.className='mention-search';icon.dataset.lucide='search';
        search=document.createElement('input');search.type='text';search.placeholder='搜索';search.setAttribute('aria-label','搜索引用素材');search.autocomplete='off';search.value=query;
        search.oninput=()=>{const next=search.value.trim();if(query===next)return;query=next;allConnected=false;paint();};
        label.onmouseenter=scheduleHide;
        main=document.createElement('div');main.className='mention-list';main.setAttribute('role','listbox');
        main.setAttribute('aria-label',swap?'替换引用素材':'引用素材');label.append(icon,search);panel.append(label,main);menu.append(panel);input.after(menu);menu.showPopover();
        input.setAttribute('aria-expanded','true');
        menu.onpointerdown=menu.onclick=menu.onwheel=e=>e.stopPropagation();
        menu.onmouseleave=scheduleHide;
        menu.onfocusout=e=>{if(menu && e.relatedTarget && !menu.contains(e.relatedTarget) && !input.contains(e.relatedTarget))close();};
        window.lucide?.createIcons({root:label});document.addEventListener('keydown',keyboard,true);
        paint();
        search.focus({preventScroll:true});place();
    }
    function placeSide(){
        if(!side)return;
        const rect=menu.getBoundingClientRect(),row=main.querySelector('[data-kind="'+category+'"]').getBoundingClientRect();
        side.style.left=rect.left+404>innerWidth && rect.left>=204?'-204px':'calc(100% + 4px)';
        const offset=Math.max(0,row.top-rect.top);
        side.style.top=(offset+side.offsetHeight>rect.height?rect.height-side.offsetHeight:offset)+'px';
    }
    function place(){
        if(!input.isConnected || (swap && !input.contains(swap)) || !menu?.matches(':popover-open')){close();return;}
        const r=swap?swap.getBoundingClientRect():triggerRect(),below=innerHeight-r.bottom-4;
        const above=below<400 && below<r.top-4;
        const available=Math.max(96,Math.min(400,(above?r.top-4:below)-4));
        menu.style.setProperty('--mention-height',available+'px');
        menu.style.left=Math.max(4,Math.min(r.left,innerWidth-menu.offsetWidth-4))+'px';
        menu.style.top=Math.max(4,above?r.top-4-menu.offsetHeight:r.bottom+4)+'px';
        placeSide();positionFrame=requestAnimationFrame(place);
    }
    function update(){
        if(document.activeElement!==input)return;
        if(menu)close();
        const text=readPrompt(input),[a,b]=promptSelection(input);
        const match=a===b && /[@＠]([^\s@＠{}]*)$/.exec(text.slice(0,a));
        if(!match || input.disabled){close();return;}
        const next=a-match[0].length;
        start=next;end=a;query=match[1];
        if(match[0][0]==='＠'){
            if(input.tagName==='TEXTAREA')input.setRangeText('@',start,start+1,'preserve');
            else{
                setPromptSelection(input,start,start+1);
                const range=getSelection().getRangeAt(0);
                range.deleteContents();range.insertNode(document.createTextNode('@'));
            }
            setPromptSelection(input,a,a);
            input.dispatchEvent(new Event('input',{bubbles:true}));
        }
        if(input.tagName==='TEXTAREA'){
            const offset=textareaTriggerOffset(input,start);
            triggerRect=()=>{const r=input.getBoundingClientRect(),scale=r.width/input.offsetWidth,top=r.top+(offset.y-input.scrollTop)*scale;
                return {left:r.left+(offset.x-input.scrollLeft)*scale,top,bottom:top+offset.height*scale};};
        }else{
            const selection=getSelection(),range=selection.rangeCount?selection.getRangeAt(0).cloneRange():null;
            if(range?.endContainer.nodeType===Node.TEXT_NODE && range.endOffset>=match[0].length){
                range.setStart(range.endContainer,range.endOffset-match[0].length);range.setEnd(range.startContainer,range.startOffset+1);
            }
            triggerRect=()=>range?.getClientRects()[0] || input.getBoundingClientRect();
        }
        display();
    }
    input.addEventListener('input',e=>{if(!e.isComposing && /[@＠]/.test(e.data || ''))update();});
    input.addEventListener('compositionend',e=>{if(/[@＠]/.test(e.data))update();});
    input.addEventListener('focusout',e=>{if(!input.contains(e.relatedTarget) && !menu?.contains(e.relatedTarget))close();});
    input.addEventListener('pointerdown',e=>{if(e.target.closest('.prompt-reference-swap'))e.preventDefault();});
    input.addEventListener('click',e=>{
        const button=e.target.closest('.prompt-reference-swap');
        if(!button){close();return;}
        e.stopPropagation();
        const chip=button.closest('[data-reference-id]'),wasOpen=swap===chip;close();
        if(wasOpen || !input.isContentEditable)return;
        input.focus({preventScroll:true});swap=chip;query='';
        button.setAttribute('aria-expanded','true');display();
    });
    function keyboard(e){
        if(!menu || e.isComposing || e.keyCode===229 || e.altKey || e.ctrlKey || e.metaKey)return;
        const rows=buttons();
        if(e.key==='Escape'){close(true);}
        else if(e.key==='ArrowDown' || e.key==='ArrowUp'){
            if(rows.length){
                const i=Math.max(-1,Math.min(rows.length-1,selected+(e.key==='ArrowDown'?1:-1)));
                if(i>=0){highlight(rows[i]);rows[i].scrollIntoView({block:'nearest'});}
                else resetHighlight();
            }
        }else if(e.key==='Enter' && rows[selected])rows[selected].click();
        else return;
        e.preventDefault();e.stopPropagation();
    }
}
