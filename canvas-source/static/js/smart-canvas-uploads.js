import {imageModels,videoModels} from './smart-canvas-model.js';

const typeNames={image:'图片',video:'视频',audio:'音频'};
const widths=[248,182,148,128,108];
export const uploadHiddenPath=(project,scope,workspace)=>'/api/smart-canvas/asset-history/hidden/uploaded'+(scope==='project'?'?'+new URLSearchParams({
    project:project || 'default',...(workspace && workspace!==project?{legacy_project:workspace}:{})
}):'');

export function assetDetailFrame({element,button,label,stageClass,dialogClass,item,items,render}){
    const dialog=element('dialog','asset-detail-modal '+dialogClass),stage=element('div',stageClass),side=element('aside');
    const title=element('strong'),head=element('header'),info=element('div','asset-detail-info'),footer=element('footer');
    const dismiss=button('',()=>dialog.close(),'x');dismiss.setAttribute('aria-label','关闭');
    const close=()=>dialog.close();
    let index=items.indexOf(item),revision=0;
    const nav=(name,delta,glyph)=>{
        const b=button('',()=>show(index+delta),glyph,'asset-detail-arrow');
        b.setAttribute('aria-label',name);return b;
    };
    const previous=nav('上一个',-1,'chevron-left'),next=nav('下一个',1,'chevron-right');
    function show(i){
        if(i<0 || i>=items.length)return;
        index=i;revision++;previous.disabled=!i;next.disabled=i===items.length-1;
        title.textContent=items[i].name || typeNames[items[i].kind] || '文本';render(items[i],stage,info);
    }
    dialog.setAttribute('aria-label',label);head.append(title,dismiss);side.append(head,info,footer);
    const frame=element('div','asset-detail-frame');frame.append(stage,side);dialog.append(frame,previous,next);
    dialog.addEventListener('keydown',e=>{
        if(e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey)return;
        if(e.target.closest('input,textarea,select,video,audio,[contenteditable]:not([contenteditable=false]),[role=slider],[role=menu],[role=listbox],[role=dialog]'))return;
        const direction=e.key==='ArrowLeft'?previous:e.key==='ArrowRight'?next:null;
        if(direction && !direction.disabled){e.preventDefault();show(index+(direction===next?1:-1));}
    });
    const outside=e=>{
        if(e.target!==dialog)return false;
        const r=dialog.getBoundingClientRect();return e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom;
    };
    let pressedOutside=false;
    dialog.onpointerdown=e=>{pressedOutside=outside(e);};
    dialog.onclick=e=>{if(pressedOutside && outside(e))close();pressedOutside=false;};
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    return {dialog,footer,close,current:()=>items[index],guard:()=>{
        const started=revision;return ()=>dialog.open && started===revision;
    },open(){document.body.append(dialog);show(index);window.lucide?.createIcons();dialog.showModal();}};
}

export function uploadBrowser({element,button,json,notify,add,save,remove}){
    let expanded=false,order='desc',density=2,uploading=false;
    function controls({host,scope,kind,counts,setKind,view,upload,viewControl}){
        function mediaTypesBar(){
            const types=element('div','smart-assets-types');
            for(const [key,label] of Object.entries({'':'全部',...typeNames})){
                const row=button(label,()=>setKind(key));row.setAttribute('aria-pressed',String(kind===key));row.setAttribute('aria-label',label);
                row.append(element('span','uploaded-count',String(counts[key] || 0)));types.append(row);
            }
            return types;
        }
        const start=button(uploading?'上传中…':'上传',()=>upload(start),'upload');start.disabled=uploading;
        if(viewControl){
            const types=mediaTypesBar();types.append(viewControl);
            if(scope==='project')types.append(start);
            host.append(types);return;
        }
        const bar=element('div','uploaded-commands'),filter=element('div','uploaded-filter');
        const menu=element('div','uploaded-filter-menu'),sort=element('div','uploaded-sort-menu');
        function closeMenu(){menu.hidden=sort.hidden=true;trigger.setAttribute('aria-expanded','false');}
        const trigger=button('',()=>{if(!menu.hidden)closeMenu();else{menu.hidden=false;trigger.setAttribute('aria-expanded','true');}},'list-filter');
        trigger.setAttribute('aria-label','筛选上传资产');trigger.title='筛选上传资产';trigger.setAttribute('aria-expanded','false');
        menu.hidden=sort.hidden=true;menu.setAttribute('role','menu');menu.setAttribute('aria-label','筛选上传资产');
        sort.setAttribute('role','menu');sort.setAttribute('aria-label','排序');
        menu.append(element('small','','文件类型'));
        for(const [key,label] of Object.entries(typeNames)){
            const row=button(label,()=>{closeMenu();setKind(kind===key?'':key);});
            row.setAttribute('role','menuitemcheckbox');row.setAttribute('aria-label',label);row.setAttribute('aria-checked',String(kind===key));menu.append(row);
        }
        const sortButton=button('排序',()=>{sort.hidden=false;});sortButton.setAttribute('role','menuitem');sortButton.setAttribute('aria-haspopup','menu');
        sortButton.onpointerenter=()=>{sort.hidden=false;};sortButton.append(element('span','',order==='desc'?'时间倒序 ›':'时间正序 ›'));menu.append(sortButton,sort);
        for(const [key,label] of [['desc','时间倒序'],['asc','时间正序']]){
            const row=button(label,()=>{order=key;closeMenu();view();});row.setAttribute('role','menuitemradio');
            row.setAttribute('aria-label',label);row.setAttribute('aria-checked',String(order===key));sort.append(row);
        }
        filter.onkeydown=e=>{if(e.key==='Escape' && !menu.hidden){e.stopPropagation();closeMenu();trigger.focus();}};
        filter.onfocusout=e=>{if(e.relatedTarget && !filter.contains(e.relatedTarget))closeMenu();};
        filter.append(trigger,menu);bar.append(filter);
        const expand=button('',()=>{expanded=!expanded;view();},expanded?'minimize-2':'maximize-2');
        expand.title=expanded?'收起':'展开';expand.setAttribute('aria-label',expand.title);expand.setAttribute('aria-expanded',String(expanded));bar.append(expand);
        if(scope==='project')bar.append(start);
        if(expanded){
            const range=element('input');range.type='range';range.min=0;range.max=4;range.step=1;range.value=density;
            range.setAttribute('aria-label','缩略图大小');range.oninput=()=>{density=Number(range.value);host.closest('.smart-assets-panel')?.style.setProperty('--uploaded-card',widths[density]+'px');};
            bar.prepend(range);host.append(mediaTypesBar());
        }
        host.append(bar);
    }
    function pick(canvasId,onDone){
        if(uploading)return;
        const files=element('input');files.type='file';files.multiple=true;files.accept='image/*,video/*,audio/*';
        files.onchange=async()=>{
            if(!files.files.length)return;
            const supported=[...files.files].filter(f=>Object.keys(typeNames).some(t=>f.type.startsWith(t+'/')));
            if(!supported.length){notify('请选择图片、视频或音频');return;}
            if(supported.length>15)notify('每次最多上传 15 个文件');
            const form=new FormData();form.append('canvas_id',canvasId);for(const file of supported.slice(0,15))form.append('files',file,file.name);
            uploading=true;onDone(null);
            try{
                const result=await json('/api/local-assets/upload',{method:'POST',body:form});
                if(!result.files?.length)throw Error('没有可保存的上传素材');
                const kinds=new Set(result.files.map(i=>i.kind));uploading=false;await onDone(kinds.size===1?[...kinds][0]:'');
            }catch(e){uploading=false;await onDone(undefined);notify(e);}
        };files.click();
    }
    async function download(item){
        const response=await fetch(item.url);if(!response.ok)throw Error('下载失败');
        const url=URL.createObjectURL(await response.blob()),link=element('a');link.href=url;
        const ext=item.url.split('?')[0].match(/\.[a-z0-9]{1,6}$/i)?.[0] || '';
        link.download=item.name?.toLowerCase().endsWith(ext.toLowerCase())?item.name:(item.name || '素材')+ext;
        link.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
    }
    function preview(item,items,history){
        const frame=assetDetailFrame({element,button,item,items,label:history?'生成历史预览':'上传素材预览',dialogClass:history?'uploaded-details history-details':'uploaded-details',stageClass:'uploaded-stage',render(a,stage,info){
            const media=element(a.kind==='image'?'img':a.kind);
            if(a.kind==='image')media.alt=a.name;
            else{media.controls=true;media.preload='metadata';if(a.kind==='video')media.playsInline=true;}
            media.src=a.url;stage.replaceChildren(media);
            const fields=element('dl'),time=history?a.generatedAt:(a.time || a.created_at);
            const date=time?new Date(time<1e12?time*1000:time):null;
            const row=(name,value)=>{const line=element('div'),dd=element('dd');dd.append(value);line.append(element('dt','',name),dd);fields.append(line);};
            if(history){
                row('创作者',a.creatorName || '—');
                const pad=n=>String(n).padStart(2,'0');
                row('创建于',date && Number.isFinite(date.getTime())?[date.getFullYear(),pad(date.getMonth()+1),pad(date.getDate())].join('-')+' '+pad(date.getHours())+':'+pad(date.getMinutes()):'—');
                const stars=element('div','history-detail-stars');
                const canRate=Boolean(history.rate && a.sourceCanvasId && a.sourceNodeId);
                const feedback=element('output','history-rating-feedback');feedback.setAttribute('aria-live','polite');
                function paint(value){
                    for(const [i,b] of [...stars.children].entries()){
                        b.classList.toggle('lit',i<value);
                        if(canRate)b.setAttribute('aria-pressed',String(i+1===a.rating));
                    }
                }
                for(let i=1;i<=5;i++){
                    const star=canRate?button('★',async()=>{
                        const value=a.rating===i?0:i,current=frame.guard();
                        for(const b of stars.children)b.disabled=true;
                        feedback.textContent='';
                        try{
                            if(await history.rate(a,value,current)){a.rating=value;paint(value);history.refresh();}
                        }catch(error){
                            if(Number.isInteger(error.currentRating)){a.rating=error.currentRating;paint(a.rating);history.refresh();}
                            if(current())feedback.textContent=error.message;
                        }finally{for(const b of stars.children)b.disabled=false;}
                    }):element('span','','★');
                    if(canRate){star.setAttribute('aria-label','评 '+i+' 星');star.onmouseenter=star.onfocus=()=>paint(i);}
                    stars.append(star);
                }
                paint(a.rating);stars.onmouseleave=stars.onfocusout=()=>paint(a.rating);
                if(!canRate){stars.setAttribute('role','img');stars.setAttribute('aria-label',a.rating?a.rating+' 星':'未评分');}
                row('评级',stars);
                const heading=element('div','history-detail-heading');heading.append(element('span','','生成信息'));
                const p=a.params || {},prompt=typeof p.prompt==='string'?p.prompt:'';
                if(prompt){
                    const copy=button('',async()=>{await navigator.clipboard.writeText(prompt);notify('已复制');},'copy');
                    copy.setAttribute('aria-label','一键复制 prompt');copy.title='一键复制 prompt';heading.append(copy);
                }
                const text=element('div','history-detail-prompt',prompt || '暂无生成信息');
                text.setAttribute('role','region');text.setAttribute('aria-label','生成信息');
                const chips=element('div','history-detail-params'),model=a.model;
                const duration=Number(p.duration);
                for(const value of [imageModels[model] || videoModels[model] || model,p.ratio,p.resolution,
                    Number.isFinite(duration) && duration>0?duration+'s':null,Number(p.count)>1?p.count+(a.kind==='image'?'张':'个'):null]){
                    if(typeof value==='string' && value)chips.append(element('span','',value));
                }
                info.replaceChildren(fields,feedback,heading,text,chips);window.lucide?.createIcons();return;
            }
            row('创作者','—');
            row('创建于',date && Number.isFinite(date.getTime())?date.toLocaleString('zh-CN',{hour12:false}):'—');
            row('文件类型',typeNames[a.kind]);row('格式',a.mime_type || a.url.split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i)?.[1] || '—');
            if(a.width && a.height)row('尺寸',a.width+' × '+a.height);
            if(Number.isFinite(a.size))row('文件大小',Number((a.size/1024).toFixed(1))+' KB');
            if(a.kind!=='image')media.addEventListener('loadedmetadata',()=>{
                if(!a.width && media.videoWidth && media.videoHeight)row('尺寸',media.videoWidth+' × '+media.videoHeight);
                if(Number.isFinite(media.duration))row('时长',Number(media.duration.toFixed(2))+' 秒');
            },{once:true});
            info.replaceChildren(fields);
        }});
        frame.footer.append(button('保存到资产',()=>save([frame.current()]),'folder-plus'),button(history?.insertLabel || '添加到画布',async()=>{const current=frame.guard();await (history?.add || add)([frame.current()],current);if(current())frame.close();},'square-plus'));
        frame.footer.append(button('删除',async()=>{const current=frame.guard(),a=frame.current();if(await (history?history.remove(a):remove([a])) && current())frame.close();},'trash-2','asset-remove'));
        frame.footer.append(button('下载',()=>download(frame.current()),'download'));
        frame.open();
    }
    return {controls,pick,preview,download,get expanded(){return expanded;},get ascending(){return order==='asc';},get width(){return widths[density];}};
}
