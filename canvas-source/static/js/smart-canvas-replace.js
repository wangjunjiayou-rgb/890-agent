import {createImagePrompt,readPrompt,promptSelection,writeMediaPrompt,setPromptSelection} from './smart-canvas-prompt.js';

export function replacementResultPosition(left,top,[width,height],obstacles,preferAboveOnTie=false){
    const gap=50,columns=new Set([left]);
    for(const box of obstacles){
        for(const x of [box.left-width-gap,box.left+box.width+gap])if(x>=left)columns.add(x);
    }
    let best={x:left,y:top},distance=Infinity;
    for(const x of [...columns].sort((a,b)=>a-b)){
        if((x-left)**2>=distance)break;
        const ranges=obstacles.filter(b=>x<b.left+b.width+gap && x+width+gap>b.left)
            .map(b=>[b.top-height-gap,b.top+b.height+gap]).sort((a,b)=>a[0]-b[0]);
        let y=top;
        for(let i=0;i<ranges.length;i++){
            const start=ranges[i][0];let end=ranges[i][1];
            while(i+1<ranges.length && ranges[i+1][0]<end)end=Math.max(end,ranges[++i][1]);
            if(start<top && top<end){y=top-start<end-top || (preferAboveOnTie && top-start===end-top)?start:end;break;}
        }
        const d=(x-left)**2+(y-top)**2;
        if(d<distance){best={x,y};distance=d;}
    }
    return best;
}

function paintReferences(input,media,element){
    for(const chip of input.querySelectorAll('[data-reference-id]')){
        const item=media.find(m=>m.id===chip.dataset.referenceId);
        if(!item)continue;
        chip.textContent=item.title;chip.draggable=true;
        const img=item.type==='video'||item.type==='edit'?element('span','vs-video-symbol','▶'):element('img');
        if(img.tagName==='IMG'){img.src=item.url;img.alt='';img.draggable=false;}
        else img.setAttribute('aria-hidden','true');
        chip.prepend(img);
    }
}

function bindReplacementMentions(input,media,draft,element,button){
    const menu=element('div','vs-popup vs-mentions');menu.popover='auto';menu.setAttribute('role','listbox');menu.setAttribute('aria-label','引用已添加的素材');
    input.after(menu);
    let start=0,end=0,index=0;
    function close(){if(menu.matches(':popover-open'))menu.hidePopover();input.removeAttribute('aria-activedescendant');}
    function choose(src){
        const text=readPrompt(input),token='{{Node '+src.id+'}} ';
        close();input.focus({preventScroll:true});writeMediaPrompt(input,text.slice(0,start)+token+text.slice(end),draft);paintReferences(input,media,element);
        setPromptSelection(input,start+token.length,start+token.length);close();
    }
    function select(i){
        index=i;
        [...menu.querySelectorAll('[role=option]')].forEach((el,j)=>{
            el.setAttribute('aria-selected',String(i===j));if(i===j)input.setAttribute('aria-activedescendant',el.id);
        });
    }
    function update(){
        if(document.activeElement!==input || input.getAttribute('aria-readonly')==='true'){close();return;}
        const [a,b]=promptSelection(input),text=readPrompt(input);
        const match=a===b && /@([^\s@{}]*)$/.exec(text.slice(0,a));
        if(!match){close();return;}
        const needle=match[1].toLowerCase();
        const rows=media.filter(s=>(s.title+' '+s.title.replaceAll(' ','')+' '+s.originalTitle).toLowerCase().includes(needle));
        if(!rows.length){close();return;}
        start=a-match[0].length;end=b;menu.replaceChildren();
        let group='';
        for(const [i,src] of rows.entries()){
            const heading=['video','edit'].includes(src.type)?'参考视频':'替换素材';
            if(heading!==group){menu.append(element('div','vs-mention-heading',heading));group=heading;}
            const item=button(src.title,()=>choose(src));item.tabIndex=-1;item.setAttribute('role','option');
            item.id='vs-mention-'+input.closest('[data-replace-id]').dataset.replaceId+'-'+i;item.onpointerdown=e=>e.preventDefault();item.onmouseenter=()=>select(i);
            if(src.type==='image' || src.type==='director'){const img=element('img');img.src=src.url;img.alt='';item.prepend(img);}
            else{const glyph=element('span','','▶');glyph.setAttribute('aria-hidden','true');item.prepend(glyph);}
            menu.append(item);
        }
        select(0);
        if(!menu.matches(':popover-open'))menu.showPopover();
        const selection=getSelection(),range=selection.rangeCount?selection.getRangeAt(0).cloneRange():null;
        let pos=input.getBoundingClientRect();
        if(range?.startContainer.nodeType===Node.TEXT_NODE && range.startOffset>=match[0].length){
            const node=range.startContainer,offset=range.startOffset-match[0].length;
            range.setStart(node,offset);range.setEnd(node,offset+1);pos=range.getBoundingClientRect();
        }
        const below=innerHeight-pos.bottom-4,opensBelow=below>=400 || below>=pos.top-4;
        menu.style.left=pos.left+'px';menu.style.top=opensBelow?pos.bottom+4+'px':'auto';
        menu.style.bottom=opensBelow?'auto':innerHeight-pos.top+4+'px';
    }
    input.addEventListener('input',e=>{if(!e.isComposing)update();});
    input.addEventListener('compositionend',update);input.addEventListener('blur',close);input.addEventListener('click',update);
    input.addEventListener('keydown',e=>{
        if(e.isComposing || !menu.matches(':popover-open'))return;
        const rows=menu.querySelectorAll('[role=option]');
        if(e.key==='Escape')close();
        else if(e.key==='ArrowDown'||e.key==='ArrowUp')select((index+(e.key==='ArrowDown'?1:-1)+rows.length)%rows.length);
        else if(e.key==='Enter')rows[index].click();
        else{if(['Tab','ArrowLeft','ArrowRight','Home','End'].includes(e.key))close();return;}
        e.preventDefault();e.stopPropagation();
    });
}

export function renderVideoReplacement(n,{element,button,source,materialNodes,active,writable,updateDescription,onDescriptionFocus,onLayoutHeight,changeMode,chooseSource,uploadMaterial,pickMaterial,removeMaterial,generate,cap,busy,settings}){
    const root=element('section','video-replace-node');
    let measuring=false,height=0;
    function measure(){
        if(measuring || !onLayoutHeight)return;
        measuring=true;queueMicrotask(()=>{
            measuring=false;if(!root.isConnected)return;
            const current=root.offsetHeight;
            if(current>0 && height!==current){height=current;onLayoutHeight(n,height);}
        });
    }
    const locked=!writable || busy,mode=n.replacementMode==='motion'?'motion':'replace';
    const minSeconds=4;
    root.setAttribute('aria-label','元素替换');root.dataset.active=String(active);root.dataset.replaceId=n.id;
    const tabs=element('div','vs-tabs');tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','视频操作');
    for(const [value,label] of [['replace','元素替换'],['motion','动作迁移']]){
        const tab=button(label,event=>{
            if(value===mode)return;
            changeMode(value);
            if(!event.detail)document.querySelector('.video-replace-node[data-replace-id="'+CSS.escape(n.id)+'"] [role=tab][aria-selected=true]')?.focus();
        });
        tab.tabIndex=value===mode?0:-1;
        tab.setAttribute('role','tab');tab.setAttribute('aria-selected',String(value===mode));tab.disabled=locked;
        tabs.append(tab);
    }
    tabs.onkeydown=e=>{
        if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
        e.preventDefault();e.stopPropagation();
        const to=e.key==='Home'?0:e.key==='End'?1:1-[...tabs.children].indexOf(e.target);
        tabs.children[to].focus();tabs.children[to].click();
    };
    const body=element('div','vs-body');root.append(tabs,body);
    function section(label){
        const group=element('section','vs-section'),header=element('div','vs-label'),meta=element('span');
        header.append(element('span','',label),meta);group.append(header);body.append(group);
        return {group,meta};
    }
    function createPopup(trigger,content,right=false){
        content.classList.add('vs-popup');content.popover='auto';
        trigger.setAttribute('aria-haspopup',content.getAttribute('role'));trigger.setAttribute('aria-expanded','false');
        root.append(content);
        content.onpointerdown=e=>e.stopPropagation();content.onwheel=e=>e.stopPropagation();
        content.ontoggle=()=>trigger.setAttribute('aria-expanded',String(content.matches(':popover-open')));
        content.onkeydown=e=>{
            if(e.key==='Escape'){e.preventDefault();e.stopPropagation();content.hidePopover();trigger.focus();return;}
            const items=[...content.querySelectorAll('button:not(:disabled)')];
            if(!items.length || !['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;
            e.preventDefault();e.stopPropagation();
            const index=items.indexOf(document.activeElement),next=e.key==='Home'?0:e.key==='End'?items.length-1:
                (index+(e.key==='ArrowDown'?1:-1)+items.length)%items.length;
            items[next].focus();
        };
        return event=>{
            if(content.matches(':popover-open')){content.hidePopover();return;}
            content.showPopover({source:trigger});
            const rect=trigger.getBoundingClientRect(),mouse=Boolean(event.detail);
            const x=right?(rect.right+17+content.offsetWidth<=innerWidth?rect.right+17:rect.left-content.offsetWidth-17):mouse?event.clientX:rect.left;
            const y=right?rect.top:mouse?event.clientY:rect.bottom;
            content.style.left=Math.max(4,Math.min(x,innerWidth-content.offsetWidth-4))+'px';
            content.style.top=Math.max(4,Math.min(y,innerHeight-content.offsetHeight-4))+'px';
            if(!mouse)content.querySelector('button:not(:disabled)')?.focus();
        };
    }
    function materialMenu(trigger,type,upload,pick){
        const menu=element('div','vs-source-menu');menu.setAttribute('role','menu');
        menu.setAttribute('aria-label',type==='video'?'选择参考视频':'选择替换素材');
        for(const [label,icon,action] of [[type==='video'?'上传视频':'上传图片',type==='video'?'file-video':'image-up',upload],['从画布选择','mouse-pointer-2',pick]]){
            const item=button(label,()=>{menu.hidePopover();return action();},icon);item.setAttribute('role','menuitem');menu.append(item);
        }
        return createPopup(trigger,menu);
    }
    const reference=section('参考视频'),video=element('video');
    let openVideoMenu,openMaterialMenu;
    const switchVideo=button('',e=>openVideoMenu(e),source?.url?'arrow-left-right':'clapperboard',source?.url?'vs-switch':'vs-empty');
    switchVideo.setAttribute('aria-label',source?.url?'替换视频':'选择参考视频');switchVideo.disabled=locked;
    openVideoMenu=materialMenu(switchVideo,'video',()=>chooseSource('upload'),()=>chooseSource('canvas'));
    if(source?.url){
        const box=element('div','vs-source');
        video.preload='metadata';video.muted=true;video.playsInline=true;video.loop=true;video.disablePictureInPicture=true;
        video.draggable=false;video.src=source.url;
        box.onmouseenter=()=>{if(!matchMedia('(prefers-reduced-motion:reduce)').matches)video.play().catch(()=>{});};
        box.onmouseleave=()=>{video.pause();if(video.readyState>=1)video.currentTime=0;};
        box.append(video,switchVideo);reference.group.append(box);
    }else{
        switchVideo.append(element('span','',mode==='motion'?'上传视频进行动作迁移':'上传视频进行元素替换'),element('small','','视频时长 '+minSeconds+'–30s'));
        reference.group.append(switchVideo);
    }
    const material=section('替换素材'),file=element('input'),gallery=element('div','vs-materials');
    gallery.onwheel=e=>{if(gallery.scrollHeight>gallery.clientHeight)e.stopPropagation();};
    file.type='file';file.accept='image/*';file.multiple=cap-materialNodes.length>1;file.hidden=true;file.disabled=locked;
    file.onchange=()=>{const files=Array.from(file.files);file.value='';if(files.length)return uploadMaterial(files);};
    if(materialNodes.length)material.meta.textContent=materialNodes.length+'/'+cap;
    if(materialNodes.length<cap){
        const add=button('',e=>openMaterialMenu(e),materialNodes.length?'plus':null,materialNodes.length?'vs-add':'vs-empty');
        add.setAttribute('aria-label','添加替换素材');add.disabled=locked;
        if(!materialNodes.length){
            const icons=element('span','vs-empty-icons');
            for(const name of ['user-round','shirt','box']){const icon=element('i');icon.dataset.lucide=name;icons.append(icon);}
            add.append(icons,element('span','','上传你的人物、产品或衣服进行替换'),element('small','','不超过 '+cap+' 张图片'));
        }
        openMaterialMenu=materialMenu(add,'image',()=>file.click(),pickMaterial);
        (materialNodes.length?gallery:material.group).append(add);
    }
    for(const [index,item] of materialNodes.entries()){
        const thumb=element('div','vs-thumb'),img=element('img');
        thumb.title='图片'+(index+1)+(item.title?' · '+item.title:'');img.src=item.url;img.alt='';img.draggable=false;thumb.append(img);
        if(!locked){
            const remove=button('',()=>removeMaterial(item.id),'x','vs-remove');
            remove.setAttribute('aria-label','删除素材');thumb.append(remove);
        }
        gallery.append(thumb);
    }
    if(materialNodes.length)material.group.append(gallery);
    root.append(file);
    const config=section('生成设置'),models=settings.models,resolutions=settings.resolutions;
    const currentModel=models.find(m=>m.value===n.model);
    let openSettings;
    const configButton=button((currentModel?.label || '选择模型')+' · '+(n.resolution?.toUpperCase() || '选择分辨率'),e=>openSettings(e),'sliders-horizontal','vs-settings');
    const arrow=element('i');arrow.dataset.lucide='chevron-right';configButton.append(arrow);configButton.disabled=locked;
    const options=element('div','vs-settings-menu');options.setAttribute('role','dialog');options.setAttribute('aria-label','生成设置');
    function changeOption(group,value,apply){
        if(n[group]===value)return;
        apply(value);
        const latest=document.querySelector('.video-replace-node[data-replace-id="'+CSS.escape(n.id)+'"]');
        if(latest && latest!==root){
            latest.querySelector('.vs-settings').click();
            queueMicrotask(()=>latest.querySelector('.vs-settings-menu [data-option="'+CSS.escape(value)+'"]')?.focus());
        }
    }
    options.append(element('div','vs-options-title','模型'));
    for(const model of models){
        const item=button(model.label,()=>changeOption('model',model.value,settings.changeModel),null,'vs-model');
        const logo=element('img');logo.src='/static/media/model-brands/jimeng.png';logo.alt='';item.prepend(logo);item.dataset.option=model.value;
        item.setAttribute('aria-pressed',String(model.value===n.model));options.append(item);
    }
    const row=element('div','vs-resolutions');options.append(element('div','vs-options-title','分辨率'),row);
    for(const value of resolutions){
        const item=button(value.toUpperCase(),()=>changeOption('resolution',value,settings.changeResolution));
        item.dataset.option=value;
        item.setAttribute('aria-pressed',String(value===n.resolution));row.append(item);
    }
    openSettings=createPopup(configButton,options,true);config.group.append(configButton);
    const description=section('描述'),promptBox=element('div','vs-editbox');
    const media=[...(source?.url?[{...source,originalTitle:source.title,title:'视频 1'}]:[]),
        ...materialNodes.map((v,i)=>({...v,originalTitle:v.title,title:'图片 '+(i+1)}))].filter(s=>s.url);
    const draft={prompt:n.prompt || ''},input=createImagePrompt(draft,'描述你的新场景，输入 @ 可引用已添加的图片或视频',media,true);
    input.classList.add('vs-prompt');input.setAttribute('aria-label','描述');input.setAttribute('aria-readonly',String(Boolean(locked)));
    paintReferences(input,media,element);
    if(locked)input.contentEditable='false';
    // The board uses pointerdown on non-button content to start moving a node.
    input.onpointerdown=e=>e.stopPropagation();input.onwheel=e=>e.stopPropagation();
    promptBox.append(input);description.group.append(promptBox);
    if(!locked){
        bindReplacementMentions(input,media,draft,element,button);
        let dragged;
        input.addEventListener('dragstart',e=>{
            dragged=e.target.closest('[data-reference-id]');
            if(dragged){e.dataTransfer.setData('text/plain',dragged.textContent);e.dataTransfer.effectAllowed='move';e.stopPropagation();}
        });
        input.addEventListener('dragend',()=>{dragged=null;});
        input.addEventListener('dragover',e=>{if(dragged){e.preventDefault();e.dataTransfer.dropEffect='move';}});
        input.addEventListener('drop',e=>{
            if(!dragged)return;
            e.preventDefault();e.stopPropagation();
            const range=document.caretRangeFromPoint(e.clientX,e.clientY);
            if(!range || !input.contains(range.startContainer) || range.startContainer.parentElement?.closest('[data-reference-id]'))return;
            range.insertNode(dragged);input.normalize();input.dispatchEvent(new Event('input',{bubbles:true}));
        });
    }
    const footer=element('div','vs-footer'),submit=button(busy?'提交中':'开始生成',()=>{
        if(!submit.disabled)return generate({width:video.videoWidth,height:video.videoHeight});
    },null,'vs-submit');
    function sync(){
        const issue=!source?.url?'请添加参考视频':!Number.isFinite(video.duration) || video.error?'参考视频未就绪':
            video.duration<minSeconds || video.duration>30?'参考视频时长需在 '+minSeconds+'–30 秒':!materialNodes.length?'请至少添加 1 张替换素材':materialNodes.some(m=>!m.url)?'替换素材未就绪':
            materialNodes.length>cap?'替换素材超过 '+cap+' 张':!readPrompt(input).trim()?'请输入描述':!currentModel?'当前环境未配置元素替换模型':
            !resolutions.includes(n.resolution)?'请选择可用分辨率':'';
        submit.disabled=Boolean(locked || issue);submit.title=issue;
    }
    let last=readPrompt(input),editing=false;
    function commit(){
        const value=readPrompt(input);sync();if(last===value || locked)return;
        if(!editing){onDescriptionFocus?.();editing=true;}
        last=value;updateDescription(last);
    }
    input.onblur=()=>{editing=false;};
    input.oninput=e=>{measure();if(!e.isComposing)commit();};input.addEventListener('compositionend',commit);
    video.onloadedmetadata=()=>{
        const seconds=Math.floor(video.duration),pad=n=>String(n).padStart(2,'0');
        reference.meta.textContent=pad(Math.floor(seconds/60))+':'+pad(seconds%60)+' · '+video.videoWidth+'×'+video.videoHeight;sync();
    };
    video.onerror=sync;
    sync();footer.append(submit);root.append(footer);measure();return root;
}
