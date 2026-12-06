import {previewImages} from './smart-canvas-image-preview.js';

function formattedTime(value){
    if(!value)return '';
    const time=new Date(typeof value==='number' && value<1e12?value*1000:value);
    return Number.isNaN(time.getTime())?'':time.toLocaleString('zh-CN',{hour12:false});
}
function rowTime(value){
    const date=new Date(typeof value==='number' && value<1e12?value*1000:value);
    if(!value || Number.isNaN(date.getTime()))return '';
    const pad=n=>String(n).padStart(2,'0');
    return date.getFullYear()+'-'+pad(date.getMonth()+1)+'-'+pad(date.getDate())+' '+pad(date.getHours())+':'+pad(date.getMinutes());
}
export function openImageHistory({node,entries,loadMore,apply,element,button}){
    const title='选择生成历史';
    const video=node.type==='video',tag=video?'video':'img',kind=video?'视频':'图片';
    const dialog=element('dialog','image-history-dialog'),head=element('form'),preview=element(tag,'history-preview');
    if(video){preview.controls=true;preview.preload='metadata';preview.playsInline=true;}
    const status=element('output','history-status'),list=element('div','image-history-list'),actions=element('div','history-actions');
    dialog.setAttribute('aria-label',title);head.method='dialog';head.append(element('strong','',title),element('button','','关闭'));
    const choices=new Map();
    let selected,hasMore=true,offset=0;
    const confirm=button('确认选择',()=>{
        if(!selected)return;
        apply(selected);dialog.close();
    });
    const more=button('加载更多',async()=>{
        more.disabled=true;
        try{
            const page=await loadMore(offset);
            if(!dialog.open)return;
            offset+=page.count;hasMore=page.hasMore && page.count>0;
            append(page.versions);refresh();
        }finally{more.disabled=false;}
    });
    function append(versions){
        for(const version of versions){
            if(!version.url || choices.has(version.url))continue;
            const item=button('',()=>{selected=version;refresh();});
            const thumb=element(tag);thumb.src=version.url;
            if(video){thumb.muted=true;thumb.preload='metadata';thumb.playsInline=true;}
            else{thumb.alt='';thumb.loading='lazy';}
            item.append(thumb);choices.set(version.url,{version,item});list.append(item);
        }
    }
    function refresh(){
        for(const [i,{version,item}] of Array.from(choices.values()).entries()){
            const label='选择'+kind+' '+(i+1);
            item.setAttribute('aria-label',label);item.title=[label,formattedTime(version.time)].filter(Boolean).join(' · ');
            item.setAttribute('aria-pressed',String(version.url===selected?.url));
        }
        preview.hidden=!selected;
        if(selected){
            if(preview.getAttribute('src')!==selected.url)preview.src=selected.url;
            preview.setAttribute('aria-label','所选'+kind+'预览');if(!video)preview.alt='所选图片预览';
            const index=Array.from(choices.keys()).indexOf(selected.url)+1;
            status.textContent=[index+'/'+choices.size,selected.url===node.url?'当前版本':'',formattedTime(selected.time)].filter(Boolean).join(' · ');
        }else status.textContent=choices.size?(video?'请选择一个视频':'请选择一张图片'):'暂无'+kind;
        confirm.disabled=!selected || selected.url===node.url;more.hidden=!hasMore;
    }
    append(entries);
    actions.append(button('取消',()=>dialog.close()),confirm);
    dialog.append(head,preview,status,list,more,actions);
    document.body.append(dialog);dialog.onclose=()=>{if(video)preview.pause();dialog.remove();};dialog.showModal();refresh();
    more.click();
    return dialog;
}

function sourceValue(source){
    return ['text','script'].includes(source.type)?source.prompt || '':source.url || '';
}
function sameValues(a,b){
    if(a===b)return true;
    if(!a || !b || typeof a!=='object' || typeof b!=='object')return false;
    const keys=Object.keys(a);return keys.length===Object.keys(b).length && keys.every(k=>Object.hasOwn(b,k)&&sameValues(a[k],b[k]));
}
export function failedHistoryKey(node){
    const r=node.receipt;
    return isFailedReceipt(node) && (r.request || r.task_id || r.upstream_task_id);
}
export function isFailedReceipt(node){
    const r=node.receipt;
    return Boolean(r && (['failed','expired','timeout','timed_out'].includes(r.status) || !r.status && (node.error || r.error)));
}
export function failureDetails(receipt={}){
    const details={};
    for(const field of ['task_id','upstream_task_id'])if(typeof receipt[field]==='string' && receipt[field])details[field]=receipt[field];
    if(receipt.timed_out===true || ['expired','timeout','timed_out'].includes(receipt.status))details.timed_out=true;
    return details;
}
function legacyFailure(node){
    const key=failedHistoryKey(node);
    if(!key || node.historyFailures?.some(v=>v.key===key) || node.historyEdits?.some(v=>v.key===key))return;
    const stamp=node.receipt.time || node.receipt.timestamp;
    return {key,status:'failed',error:node.error || node.receipt.error || '生成失败',...failureDetails(node.receipt),
        ...(Number.isFinite(stamp) && stamp>0?{time:stamp<1e12?stamp*1000:stamp}:{})};
}
export function preserveFailureReceipt(node){
    const old=legacyFailure(node);
    if(old)node.historyFailures=[old,...(node.historyFailures || [])].slice(0,10);
    else if(failedHistoryKey(node)){
        const matched=[...(node.historyFailures || []),...(node.historyEdits || [])].find(row=>row.key===failedHistoryKey(node));
        if(matched)Object.assign(matched,failureDetails(node.receipt));
    }
}
export function nodeHistoryState(entries,node,graph){
    // History counts runs. The replacement gallery still lists each output file.
    const groups=new Map();
    for(const entry of entries){
        const key=entry.batch || (node.outputs?.includes(entry.url)?node.outputs[0]:entry.url);
        let row=groups.get(key);
        if(!row){row={...entry,key,urls:[]};groups.set(key,row);}
        row.urls.push(entry.url);
        if(entry.settings)row.settings=entry.settings;
        if(entry.partialReceipt)row.partialReceipt=entry.partialReceipt;
        if(entry.url===node.url)row.url=entry.url;
    }
    const receipt=legacyFailure(node),failures=[...(node.historyFailures || []),...(receipt?[receipt]:[])].map(v=>({...v,urls:[]}));
    const failedKey=failedHistoryKey(node);
    const all=[...groups.values(),...(node.historyEdits || []).map(v=>({...v})),...failures.filter(v=>!groups.has(v.key))];
    const failed=failedKey && all.find(v=>v.key===failedKey && v.status==='failed');
    if(failed)Object.assign(failed,failureDetails(node.receipt));
    const active=all.find(v=>v.key===(failedKey || node.keptHistoryKey)) || all.find(v=>v.urls.includes(node.url));
    const sorted=all.filter(v=>v!==active).sort((a,b)=>(b.time||0)-(a.time||0));
    const rows=(active?[active,...sorted]:sorted).slice(0,10),count=rows.length;
    let draft;
    if(active){
        const saved=active.settings,current=captureHistorySettings(node,graph);
        if(saved && (!sameValues(saved.params,current.params) || !sameValues(saved.inputs,current.inputs) || saved.sources && !sameValues(saved.sources,current.sources))){
            draft={...active,key:'edit-'+crypto.randomUUID(),urls:[...active.urls],current:true,settings:current};
            rows.unshift(draft);
        }else active.current=true;
    }
    return {rows,count,draft};
}

const settingFields=['prompt','model','ratio','resolution','duration','count','generateAudio','direction','videoMode','videoOperation','markers','taskPreset','videoCameraPresets','imageRefMode','imageEdit'];
export function captureHistorySettings(node,graph){
    const params=Object.fromEntries(settingFields.filter(k=>Object.hasOwn(node,k)).map(k=>[k,node[k]]));
    const inputs=graph.connections.filter(edge=>edge.to===node.id),sources={};
    for(const edge of inputs){const source=graph.nodes.find(n=>n.id===edge.from);if(source)sources[edge.from]=sourceValue(source);}
    return structuredClone({params,inputs,sources});
}
export function saveEditedVersion(node,draft){
    if(!draft)return;
    const {current,...entry}=draft;
    node.historyEdits=[{...entry,time:Date.now()},...(node.historyEdits || [])].slice(0,10);
}
export function failedHistoryPreview(record,{element,button,notify,retry}){
    const info=element('div','node-history-failure');
    const warning=element('i');warning.dataset.lucide='triangle-alert';warning.setAttribute('aria-hidden','true');
    info.append(warning,element('strong','',failureDetails(record).timed_out?'生成超时':'生成失败'));
    if(record.error){const message=element('span','failure-reason',record.error);message.title=record.error;info.append(message);}
    const taskId=record.upstream_task_id || record.task_id;
    if(typeof taskId==='string' && taskId){
        const row=element('div','failure-task-id'),label=element('span','','TaskID: '+taskId);
        const copy=button('',async()=>{
            try{await navigator.clipboard.writeText(taskId);notify('任务 ID 已复制');}
            catch{notify('复制失败');}
        },'copy','failure-copy');
        copy.title='复制任务 ID';copy.setAttribute('aria-label',copy.title);
        label.title=taskId;row.append(label,copy);info.append(row);
    }
    if(retry)info.append(button('重新生成',retry,null,'failure-retry'));
    return info;
}
export function restoreHistorySettings(node,settings,graph,validate){
    if(!settings)return 0;
    for(const key of settingFields){
        if(Object.hasOwn(settings.params,key))node[key]=structuredClone(settings.params[key]);
        else delete node[key];
    }
    graph.connections=graph.connections.filter(edge=>edge.to!==node.id);
    let skipped=0;
    for(const saved of settings.inputs){
        let source=graph.nodes.find(n=>n.id===saved.from);
        if(settings.sources && Object.hasOwn(settings.sources,saved.from)){
            const value=settings.sources[saved.from];
            if(!source || sourceValue(source)!==value){
                const types=({reference_image:['image','director'],first_frame:['image','director'],last_frame:['image','director'],video:['video','edit']})[saved.role] || [source?.type || saved.role];
                source=value?graph.nodes.find(n=>n.id!==node.id && types.includes(n.type) && sourceValue(n)===value):null;
            }
        }
        if(!source){skipped++;continue;}
        try{validate(graph,source.id,node.id,saved.role);}catch{skipped++;continue;}
        graph.connections.push({...saved,from:source.id,to:node.id});
        if(node.videoOperation?.sourceId===saved.from)node.videoOperation.sourceId=source.id;
    }
    return skipped;
}

export function nodeHistoryButton({node,read,keep,modelNames={},videoModes={},element,button,icons,notify}){
    const trigger=button('',toggle,'history');
    trigger.setAttribute('aria-label','节点历史');trigger.setAttribute('aria-expanded','false');
    const wrap=element('span','node-history-trigger');wrap.append(trigger);
    function available(){
        trigger.disabled=Boolean(node.job) || !read().rows.some(row=>!row.current || node.replacementInputs && row.status==='failed');
        wrap.tabIndex=trigger.disabled?0:-1;
        return node.job?'生成中，暂不可查看历史':trigger.disabled?'当前节点无历史版本':'';
    }
    function hint(anchor,message,hoverTarget=anchor){
        const tip=element('span','node-history-hint');tip.setAttribute('role','tooltip');tip.popover='manual';tip.id='history-tip-'+crypto.randomUUID();
        function show(){
            const text=typeof message==='function'?message():message;
            if(!text)return;
            tip.textContent=text;anchor.setAttribute('aria-describedby',tip.id);tip.showPopover({source:anchor});
        }
        function hide(){tip.hidePopover();anchor.removeAttribute('aria-describedby');}
        anchor.append(tip);hoverTarget.onpointerenter=show;hoverTarget.onpointerleave=hide;
        anchor.addEventListener('focusin',e=>{if(e.target.matches(':focus-visible'))show();});
        anchor.addEventListener('focusout',hide);anchor.addEventListener('pointerdown',hide);
    }
    available();hint(wrap,available);
    let panel,layer,stack,bar,settingsPanel,frame,boardNode,selected,dialog,abort,observer;
    const tag=node.type==='video'?'video':'img';
    function media(url,playable){
        const el=element(tag);el.src=url;
        if(tag==='video'){
            el.muted=!playable;el.controls=playable;el.playsInline=true;el.preload='metadata';
            if(playable)el.onplay=()=>{for(const other of frame.querySelectorAll('video'))if(other!==el && !other.paused)other.pause();};
        }
        else{el.alt='';el.draggable=false;}
        return el;
    }
    function reset(){
        layer?.remove();stack?.remove();bar?.remove();settingsPanel?.remove();selected=null;layer=null;stack=null;bar=null;settingsPanel=null;
        const base=frame?.querySelector(':scope > .node-history-failure');if(base)base.inert=false;
        boardNode?.classList.remove('previewing-history');
        for(const el of panel?.querySelectorAll('[aria-pressed]') || [])el.setAttribute('aria-pressed','false');
    }
    function closePanel(){
        panel?.remove();panel=null;trigger.setAttribute('aria-expanded','false');
        if(!selected && !dialog){abort?.abort();observer?.disconnect();}
    }
    function dismiss(){reset();dialog?.close();dialog=null;closePanel();}
    function previewSettings(settings){
        const params=settings.params || {},panel=element('section','node-history-settings');
        panel.setAttribute('aria-label','历史生成参数');panel.setAttribute('aria-disabled','true');
        const refs=element('div','history-settings-refs');
        for(const edge of settings.inputs || []){
            const source=settings.sources?.[edge.from];if(!source)continue;
            const image=['reference_image','first_frame','last_frame','source_image'].includes(edge.role);
            if(image || edge.role==='video'){
                const thumb=element(image?'img':'video');thumb.src=source;thumb.draggable=false;
                if(image)thumb.alt='参考图片';else{thumb.preload='metadata';thumb.muted=true;}refs.append(thumb);
            }else refs.append(element('span','',['text','script'].includes(edge.role)?source:edge.role==='audio'?'参考音频':'参考素材'));
        }
        if(refs.childElementCount)panel.append(refs);
        const prompt=element('div','history-settings-prompt',params.prompt || '未填写提示词');
        prompt.tabIndex=0;prompt.setAttribute('role','textbox');prompt.setAttribute('aria-label','历史提示词');prompt.setAttribute('aria-readonly','true');
        const sound=typeof params.generateAudio==='boolean'?(params.generateAudio?'音频开启':'音频关闭'):'';
        const specs=[modelNames[params.model] || params.model,videoModes[params.videoMode]?.[0],params.ratio,params.resolution,
            params.duration && params.duration+'s',params.count && params.count+(node.type==='video'?'个':'张'),sound].filter(Boolean);
        panel.append(prompt);
        if(specs.length)panel.append(element('div','history-settings-specs',specs.join('  |  ')));
        panel.onpointerdown=panel.ondblclick=panel.onwheel=e=>e.stopPropagation();
        const hasSelection=()=>{const sel=document.getSelection();return sel && !sel.isCollapsed && prompt.contains(sel.anchorNode);};
        panel.onclick=e=>{e.stopPropagation();if(!prompt.contains(e.target))notify('当前为历史版本，保留后可修改');
            else if(!hasSelection())setTimeout(()=>{if(panel.isConnected && !hasSelection())notify('当前为历史版本，保留后可修改');},250);};
        return panel;
    }
    function stage(row,item,draft){
        reset();
        if(row.current)return;
        selected=row;item.setAttribute('aria-pressed','true');
        const base=frame.querySelector(':scope > .node-history-failure');if(base)base.inert=true;
        layer=element('div','node-history-layer');layer.append(row.status==='failed'?failedHistoryPreview(row,{element,button,notify}):media(row.url,true));frame.append(layer);
        if(row.status!=='failed' && row.urls.length>1){
            stack=element('div','node-history-stack');stack.setAttribute('aria-hidden','true');
            for(const [i,url] of row.urls.filter(url=>url!==row.url).slice(0,3).entries()){
                const card=media(url,false);card.style.setProperty('--card',i+1);stack.prepend(card);
            }
            frame.insertBefore(stack,layer);
            layer.append(element('small','node-history-output-count',row.urls.length+(node.type==='video'?'个':'张')));
        }
        bar=element('div','node-history-confirm');bar.append(element('span','','确认保留后，本节点将使用此版本'),
            button('恢复',()=>{reset();if(!panel)closePanel();trigger.focus({preventScroll:true});}),
            button('保留此版本',()=>{keep(row,draft);dismiss();},null,'keep-version'));
        boardNode.classList.add('previewing-history');boardNode.append(bar);
        if(row.settings && boardNode.querySelector(':scope > .panel')){
            settingsPanel=previewSettings(row.settings);boardNode.append(settingsPanel);
        }
        layer.onpointerdown=bar.onpointerdown=e=>e.stopPropagation();icons();
    }
    function expand(row){
        if(node.type==='image'){
            dialog=previewImages({urls:row.urls,title:'节点历史图片'},{element});
            dialog.addEventListener('close',()=>{dialog=null;},{once:true});
            return;
        }
        let index=0;
        dialog=element('dialog','image-result-preview node-history-fullscreen');
        const close=button('关闭',()=>dialog.close()),prev=button('上一项',()=>draw(index-1)),next=button('下一项',()=>draw(index+1));
        function draw(i){
            index=i;const main=media(row.urls[i],true);
            prev.disabled=i===0;next.disabled=i===row.urls.length-1;
            dialog.replaceChildren(close,main);if(row.urls.length>1)dialog.append(prev,next);
        }
        draw(0);document.body.append(dialog);dialog.onclose=e=>{e.target.remove();dialog=null;};dialog.showModal();
    }
    function toggle(){
        if(panel){closePanel();return;}
        boardNode=trigger.closest('.node');frame=trigger.closest('.frame');
        panel=element('div','node-history-popover');panel.setAttribute('role','dialog');panel.setAttribute('aria-label','节点历史');
        panel.classList.toggle('image-history-rows',node.type==='image');
        const {rows,count:savedCount,draft}=read(),header=element('header'),count=element('span','node-history-count',savedCount+'/10');
        const info=element('i');info.dataset.lucide='info';count.append(info);count.tabIndex=0;
        hint(count,'仅保留最近 10 条，更早的记录可在生成历史中查看');
        header.append(element('strong','','节点历史'),count);
        const list=element('div','node-history-rows');
        for(const [i,row] of rows.entries()){
            const item=element('div','node-history-row');item.tabIndex=0;item.setAttribute('role','button');
            const label=rowTime(row.time) || (row===draft?'当前编辑':'版本 '+(rows.length-i));
            item.setAttribute('aria-label',label+(row.current?' 当前':''));item.setAttribute('aria-pressed',String(row.key===selected?.key));
            const failed=row.status==='failed',thumb=element('span','node-history-thumb');
            if(failed){thumb.classList.add('failed');thumb.append(element('span','history-warning','!'));}
            else thumb.append(media(row.url,false));
            if(row.urls.length>1)thumb.append(element('small','',row.urls.length));
            const time=element('span','history-time',label);
            if(node.type==='image')hint(time,()=>time.scrollWidth>time.clientWidth?label:'',item);
            else time.onmouseenter=()=>{time.title=time.scrollWidth>time.clientWidth?label:'';};
            item.append(thumb,time);
            if(row.current)item.append(element('small','current-version','当前'));
            else{
                const view=button('',()=>expand(row),failed?'eye':'maximize-2','history-enlarge');view.setAttribute('aria-label','预览');
                const control=element('span','history-enlarge-wrap');control.append(view);view.disabled=failed;
                if(failed)control.tabIndex=0;
                hint(control,failed?'该版本生成失败，不可预览':'预览');item.append(control);
            }
            item.onclick=e=>{e.stopPropagation();stage(row,item,draft);};
            item.onkeydown=e=>{if(e.target===item && e.key==='Enter'){e.preventDefault();e.stopPropagation();stage(row,item,draft);}};
            list.append(item);
        }
        panel.append(header,list);boardNode.append(panel);trigger.setAttribute('aria-expanded','true');icons();
        panel.onpointerdown=panel.ondblclick=panel.onwheel=e=>e.stopPropagation();
        const buttonRect=trigger.getBoundingClientRect(),rect=boardNode.getBoundingClientRect(),scale=rect.width/boardNode.offsetWidth;
        panel.style.top=(buttonRect.top-rect.top)/scale+'px';panel.style.left='calc('+(buttonRect.right-rect.left)/scale+'px + 20px * var(--canvas-inverse-scale))';
        if(panel.getBoundingClientRect().right>window.innerWidth && buttonRect.left>panel.getBoundingClientRect().width+20)
            panel.style.left='calc('+(buttonRect.left-rect.left)/scale+'px - '+(20+panel.offsetWidth)+'px * var(--canvas-inverse-scale))';
        if(abort && !abort.signal.aborted)return;
        abort=new AbortController();const signal=abort.signal;
        document.addEventListener('pointerdown',e=>{
            if(dialog || wrap.contains(e.target) || panel?.contains(e.target) || bar?.contains(e.target) || layer?.contains(e.target) || settingsPanel?.contains(e.target))return;
            if(!boardNode.contains(e.target))dismiss();else closePanel();
        },{capture:true,signal});
        document.addEventListener('keydown',e=>{
            if(e.key!=='Escape' || dialog)return;
            e.preventDefault();e.stopImmediatePropagation();
            if(panel)closePanel();else dismiss();
            if(!selected)trigger.focus({preventScroll:true});
        },{capture:true,signal});
        observer=new MutationObserver(()=>{if(!trigger.isConnected)dismiss();});observer.observe(boardNode.parentElement,{childList:true});
    }
    return wrap;
}
