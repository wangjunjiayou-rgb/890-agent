import {readPrompt,promptSelection,setPromptSelection} from './smart-canvas-prompt.js';

export function agentReferenceThumbnail(kind,url,fallback){
    if(!['image','video'].includes(kind) || !/^(?:https:\/\/|\/(?:assets|output|static)\/)/.test(url || ''))return fallback;
    const thumb=document.createElement('span');
    const local=/^\/(?:assets|output)\//.test(url),video=kind==='video';
    const src=local?'/api/media-preview?w=100&url='+encodeURIComponent(url):url;
    function load(autoRetry){
        thumb.className='agent-reference-thumb'+(video?' video':'');thumb.setAttribute('aria-hidden','true');
        const media=document.createElement(video && !local?'video':'img');
        media.loading='lazy';media.draggable=false;
        if(media.tagName==='VIDEO'){media.muted=true;media.playsInline=true;media.preload='metadata';}
        else{media.alt='';media.decoding='async';}
        media.onerror=()=>{
            media.onerror=null;
            if(autoRetry){setTimeout(()=>{if(thumb.isConnected)load(false);},1500);return;}
            const retry=document.createElement('button'),glyph=document.createElement('i');
            retry.type='button';retry.className='agent-reference-retry';retry.title='加载失败，点击重试';
            retry.setAttribute('aria-label',retry.title);glyph.dataset.lucide='refresh-cw';retry.append(glyph);
            retry.onmousedown=e=>e.preventDefault();
            retry.onkeydown=e=>{if(e.key==='Enter' || e.key===' ')e.stopPropagation();};
            retry.onclick=e=>{
                e.stopPropagation();
                if(document.activeElement===retry)(thumb.closest('.agent-attachment-chip,.agent-inline-tag') || document.getElementById('instruction'))?.focus({preventScroll:true});
                load(false);
            };
            thumb.className='agent-reference-thumb unavailable';thumb.removeAttribute('aria-hidden');
            thumb.replaceChildren(retry);window.lucide?.createIcons({root:thumb});
        };
        thumb.replaceChildren(media);media.src=src;
    }
    load(true);return thumb;
}

// Browsers can load canvas media URLs. Native file picker paths stay private to the local agent.
export function agentReferencePreview(anchor,{url,kind,label,caption,hint}){
    let panel,timer,observer;
    const hide=()=>{
        clearTimeout(timer);
        observer?.disconnect();panel?.remove();panel=null;
        anchor.removeAttribute('aria-describedby');
        window.removeEventListener('resize',place);document.removeEventListener('scroll',place,true);
    };
    function place(){
        if(!panel)return;
        const a=anchor.getBoundingClientRect(),p=panel.getBoundingClientRect();
        if(!a.width || !a.height){hide();return;}
        panel.style.left=Math.max(8,Math.min(a.left+(a.width-p.width)/2,innerWidth-p.width-8))+'px';
        panel.style.top=(a.top-p.height-8>=8?a.top-p.height-8:Math.max(8,Math.min(a.bottom+8,innerHeight-p.height-8)))+'px';
    }
    function open(){
        if(panel || !anchor.isConnected || !anchor.getClientRects().length)return;
        if(!url && !hint && (!caption || caption.scrollWidth<=caption.clientWidth+1))return;
        panel=document.createElement('div');panel.className='agent-reference-preview';panel.popover='manual';
        panel.id='agent-preview-'+crypto.randomUUID();panel.setAttribute('role','tooltip');panel.setAttribute('aria-label',label);
        anchor.setAttribute('aria-describedby',panel.id);
        if(url){
            const media=document.createElement(kind==='video'?'video':'img');
            if(kind==='video'){media.muted=true;media.playsInline=true;media.autoplay=true;media.loop=true;media.preload='metadata';}
            else media.alt=label;
            media.addEventListener('error',hide);media.src=url;panel.append(media);
        }else panel.textContent=hint || label;
        document.body.append(panel);panel.showPopover();place();
        if(!panel)return;
        observer=new ResizeObserver(place);observer.observe(anchor);observer.observe(panel);
        window.addEventListener('resize',place);document.addEventListener('scroll',place,true);
        panel.onpointerenter=()=>clearTimeout(timer);panel.onpointerleave=leave;
    }
    function enter(){clearTimeout(timer);timer=setTimeout(open,180);}
    function leave(){clearTimeout(timer);timer=setTimeout(hide,120);}
    anchor.addEventListener('pointerenter',enter);anchor.addEventListener('pointerleave',leave);
    anchor.addEventListener('focus',enter);anchor.addEventListener('blur',leave);
    anchor.addEventListener('keydown',e=>{if(e.key==='Escape' && panel){e.stopPropagation();e.preventDefault();hide();}});
}

// Labels from outside the editor stay plain text.
export function canvasAgentInput(textarea,modelIcon,attachFiles,nodeIcon,canvasId,openNode){
    for(const trigger of textarea.form?.querySelectorAll('[data-toolbar-hint]') || []){
        const tip=document.createElement('span');tip.className='agent-toolbar-hint';tip.id=trigger.id+'-hint';tip.setAttribute('role','tooltip');
        tip.textContent=trigger.getAttribute('aria-label');tip.setAttribute('aria-hidden','true');trigger.append(tip);
        function hide(){tip.setAttribute('aria-hidden','true');trigger.removeAttribute('aria-describedby');document.removeEventListener('keydown',escape,true);}
        function escape(e){if(e.key==='Escape' && !e.isComposing)hide();}
        trigger.addEventListener('pointerenter',e=>{
            if(e.pointerType!=='mouse' || trigger.disabled)return;
            tip.removeAttribute('aria-hidden');trigger.setAttribute('aria-describedby',tip.id);
            document.addEventListener('keydown',escape,true);
        });
        trigger.addEventListener('pointerleave',hide);
    }
    const input=document.createElement('div'),tags=new WeakMap();
    input.id=textarea.id;input.contentEditable='true';input.setAttribute('role','textbox');
    input.setAttribute('aria-multiline','true');input.setAttribute('aria-label',textarea.getAttribute('aria-label'));
    input.dataset.placeholder=textarea.placeholder;textarea.replaceWith(input);
    const label=skill=>'@'+(skill.title || skill.name || skill.id);
    const valueOf=row=>row.model || row.node || row.asset || row.skill;
    let bookmark=[0,0],pendingSelection=false,composing=false,imeTimer,dragged,copied;
    function selection(){
        const sel=window.getSelection();
        if(document.activeElement===input && sel.rangeCount && input.contains(sel.anchorNode) && input.contains(sel.focusNode))bookmark=promptSelection(input);
        return bookmark;
    }
    document.addEventListener('selectionchange',()=>{
        selection();
        const sel=window.getSelection(),range=document.activeElement===input && sel.rangeCount && !sel.isCollapsed?sel.getRangeAt(0):null;
        for(const chip of input.querySelectorAll('.agent-inline-tag'))chip.classList.toggle('selected',Boolean(range?.intersectsNode(chip)));
    });
    function select(start,end=start){
        const length=readPrompt(input).length;
        bookmark=[start,end].map(v=>Math.min(length,Math.max(0,v)));
        pendingSelection=document.activeElement!==input;
        if(!pendingSelection)setPromptSelection(input,...bookmark);
    }
    input.addEventListener('focus',()=>{if(pendingSelection){pendingSelection=false;setPromptSelection(input,...bookmark);}});
    function offsetBefore(chip){
        const prefix=document.createRange();prefix.selectNodeContents(input);prefix.setEndBefore(chip);
        return readPrompt(prefix.cloneContents()).length;
    }
    function entries(cls='agent-inline-tag'){
        return [...input.getElementsByClassName(cls)].filter(chip=>tags.has(chip)).map(chip=>({offset:offsetBefore(chip),...tags.get(chip)}));
    }
    function chipFor(row){
        const data=valueOf(row);
        const chip=document.createElement('span'),lead=document.createElement('span'),caption=document.createElement('span');
        const type=row.model?'model':row.node?'node':row.asset?'asset':'skill';
        const media=type==='node' || type==='asset';
        chip.className='agent-inline-tag agent-inline-'+type;chip.contentEditable='false';chip.draggable=true;chip.tabIndex=0;
        const name=label(data).slice(1),foreign=row.node?.canvasId && row.node.canvasId!==canvasId;
        if(row.model || row.asset)chip.title=name;
        const captionText=foreign?'非本画布节点':name;
        if(foreign)chip.dataset.agentLabel=label(data);
        chip.setAttribute('role','button');chip.setAttribute('aria-label',({model:'选择模型 ',node:'引用节点 ',asset:'引用素材 ',skill:'选择技能 '})[type]+(row.asset?data.name:captionText));
        lead.className='agent-inline-skill-icon';if(!media)lead.setAttribute('aria-hidden','true');lead.textContent='@';
        const glyph=foreign?nodeIcon('canvas'):media?agentReferenceThumbnail(data.kind,data.url,nodeIcon(data.kind)):row.model?modelIcon?.(data.id):document.querySelector('#canvasAgentSkill svg')?.cloneNode(true);if(glyph)lead.append(glyph);
        caption.textContent=captionText;chip.append(lead,caption);tags.set(chip,{[type]:data});
        if(row.skill || media)agentReferencePreview(chip,{label:captionText,caption,kind:data.kind,hint:foreign?'点击打开对应画布':undefined,url:media && glyph?.classList.contains('agent-reference-thumb')?data.url:undefined});
        chip.onclick=e=>{
            e.stopPropagation();input.focus();
            const range=document.createRange();range.selectNode(chip);
            const sel=window.getSelection();sel.removeAllRanges();sel.addRange(range);
            if(row.node)openNode(row.node);
        };
        chip.onkeydown=e=>{
            if(e.isComposing || !(e.key===' ' || e.key==='Enter' || e.key==='Delete' || e.key==='Backspace'))return;
            e.preventDefault();e.stopPropagation();
            if(e.key==='Delete' || e.key==='Backspace'){
                const offset=offsetBefore(chip);input.focus();replace('',offset,offset+label(data).length);changed();
            }else chip.click();
        };
        return chip;
    }
    function draw(text,rows){
        let cursor=0;const nodes=[];
        for(const row of rows){
            const {offset}=row,data=valueOf(row);
            if(!data || !(data.id || data.path || row.asset?.url) || !Number.isInteger(offset) || offset<cursor || !text.startsWith(label(data),offset))continue;
            nodes.push(text.slice(cursor,offset),chipFor(row));cursor=offset+label(data).length;
        }
        input.replaceChildren(...nodes,text.slice(cursor));
        if(text.endsWith('\n')){const pad=document.createElement('br');pad.dataset.caretPad='';input.append(pad);}
    }
    function replace(value,start,end,tag,copiedRows=[]){
        const text=readPrompt(input),rows=entries(),retained=[];
        const matches=old=>tag?.skill && old && (tag.skill.path?old.path===tag.skill.path:!old.path && old.id===tag.skill.id);
        let before=text.slice(0,start),after=text.slice(end),removedBefore=0,removedAfter=0;
        for(const row of rows){
            const name=label(valueOf(row));
            if(row.offset+name.length<=start){
                if(matches(row.skill)){
                    const i=row.offset-removedBefore;before=before.slice(0,i)+before.slice(i+name.length);removedBefore+=name.length;
                }else retained.push({...row,offset:row.offset-removedBefore});
            }else if(row.offset>=end){
                const i=row.offset-end-removedAfter;
                if(matches(row.skill)){after=after.slice(0,i)+after.slice(i+name.length);removedAfter+=name.length;}
                else retained.push({...row,offset:before.length+value.length+i});
            }
        }
        if(tag)retained.push({offset:before.length,...tag});
        for(const row of copiedRows)retained.push({...row,offset:before.length+row.offset});
        draw(before+value+after,retained.sort((a,b)=>a.offset-b.offset));select(before.length+value.length);
        return bookmark[0];
    }
    function restore(text='',rows=[],oldSkill){
        if(!rows.length && oldSkill){rows=[{offset:text.length,skill:oldSkill}];text+=label(oldSkill);}
        draw(text,rows);select(text.length);
    }
    function changed(){input.dispatchEvent(new InputEvent('input',{bubbles:true}));}
    Object.defineProperties(input,{
        value:{get:()=>readPrompt(input),set:value=>{
            const next=String(value || ''),old=readPrompt(input);
            if(next===old)return;
            if(old && next.startsWith(old))replace(next.slice(old.length),old.length,old.length);else restore(next);
        }},
        selectionStart:{get:()=>selection()[0]},selectionEnd:{get:()=>selection()[1]},
        setSelectionRange:{value:select},setRangeText:{value:(text,start,end)=>replace(text,start,end)}
    });
    input.addEventListener('compositionstart',()=>{clearTimeout(imeTimer);composing=true;});
    input.addEventListener('compositionend',()=>{imeTimer=setTimeout(()=>{composing=false;},0);});
    input.addEventListener('beforeinput',e=>{
        if(composing || e.isComposing || !['insertLineBreak','insertParagraph'].includes(e.inputType))return;
        e.preventDefault();replace('\n',...selection());changed();
    });
    function copyTags(e){
        if(!e.clipboardData)return;
        const [start,end]=selection();
        const rows=entries().filter(row=>row.offset>=start && row.offset+label(valueOf(row)).length<=end);
        if(!rows.length)return;
        const text=readPrompt(input).slice(start,end),marker=document.createElement('span');
        // Other apps receive the visible text and an opaque ticket. Only 891 can resolve its most recent copy.
        marker.dataset.agentClipboard=crypto.randomUUID();marker.textContent=text;
        copied={id:marker.dataset.agentClipboard,text,rows:rows.map(row=>({...row,offset:row.offset-start,...(row.node?{node:{canvasId,...row.node}}:{})}))};
        try{localStorage.setItem('canvas-agent-clipboard',JSON.stringify(copied));}catch{}
        e.clipboardData.setData('text/plain',text);e.clipboardData.setData('text/html',marker.outerHTML);
        e.preventDefault();
        if(e.type==='cut'){replace('',start,end);changed();}
    }
    input.addEventListener('copy',copyTags);input.addEventListener('cut',copyTags);
    input.addEventListener('paste',e=>{
        e.preventDefault();
        if(e.clipboardData?.files.length){e.stopPropagation();attachFiles(Array.from(e.clipboardData.files));return;}
        const text=e.clipboardData.getData('text/plain').replace(/\r\n?/g,'\n');
        const ticket=/data-agent-clipboard="([\da-f-]{36})"/i.exec(e.clipboardData.getData('text/html'))?.[1];
        let payload=copied;
        if(ticket && ticket!==payload?.id){try{payload=JSON.parse(localStorage.getItem('canvas-agent-clipboard'));}catch{}}
        const rows=ticket && ticket===payload?.id && payload.text===text?payload.rows:[];
        replace(text,...selection(),null,rows);changed();
    });
    input.addEventListener('dragstart',e=>{
        dragged=e.target.closest('.agent-inline-tag');
        if(dragged){const tag=tags.get(dragged);e.dataTransfer.setData('text/plain',label(valueOf(tag)));e.dataTransfer.effectAllowed='move';}
    });
    input.addEventListener('dragend',()=>dragged=null);
    input.addEventListener('dragover',e=>{
        if(e.dataTransfer.types.includes('Files')){e.preventDefault();e.stopPropagation();e.dataTransfer.dropEffect='copy';}
        else if(dragged)e.preventDefault();
    });
    input.addEventListener('drop',e=>{
        if(e.dataTransfer?.files.length){e.preventDefault();e.stopPropagation();attachFiles(Array.from(e.dataTransfer.files));return;}
        e.preventDefault();if(!dragged)return;e.stopPropagation();
        const at=document.caretRangeFromPoint(e.clientX,e.clientY);
        if(!at || !input.contains(at.startContainer) || dragged.contains(at.startContainer))return;
        at.insertNode(dragged);at.setStartAfter(dragged);at.collapse(true);input.focus();
        const sel=window.getSelection();sel.removeAllRanges();sel.addRange(at);dragged=null;changed();
    });
    restore(textarea.value);
    return {input,entries:()=>entries('agent-inline-skill'),models:()=>entries('agent-inline-model'),nodes:()=>entries('agent-inline-node'),assets:()=>entries('agent-inline-asset'),restore,get composing(){return composing;},
        insert(skill,start,end){return replace(label(skill),start,end,{skill});},
        insertNode(node,start,end){return replace(label(node),start,end,{node});},
        insertAsset(asset,start,end){return replace(label(asset),start,end,{asset});},
        insertModel(model,start,end=start){
            const next=readPrompt(input)[end],hasSpace=next && /\s/.test(next);
            const caret=replace(label(model)+(next && !hasSpace?' ':''),start,end,{model});
            if(hasSpace)select(caret+1);
            return bookmark[0];
        }};
}
