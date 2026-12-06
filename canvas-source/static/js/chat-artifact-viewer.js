(function(root) {
    'use strict';
    const zoomPercentages=[25,33,50,67,75,80,90,100,110,125,150,175,200,250,300,400,500];

    function isImage(artifact) {
        return Boolean(artifact && (String(artifact.mime_type || '').startsWith('image/') ||
            [artifact.name,artifact.path].some(value=>/\.(png|jpe?g|webp|avif|gif|bmp|tiff?|svg|heic|heif)$/i.test(value || ''))));
    }

    function create({document:doc=root.document,loadBlob,download,openFolder,onAddToChat,canAddToChat,notify=()=>{},onBeforeOpen=()=>{}}) {
        const win=doc.defaultView || root, objectUrls=win.URL || root.URL;
        const cache=new Map(), pending=new Map(), observers=new Set();
        const CACHE_LIMIT=12;
        let disposed=false, selection=0, activeTask='', artifacts=[], revision=0, previousFocus=null;
        const make=(tag,className,text)=>{const node=doc.createElement(tag);if(className)node.className=className;if(text!==undefined)node.textContent=text;return node;};
        const icon=name=>{
            const svg=doc.createElementNS('http://www.w3.org/2000/svg','svg');
            svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.7');svg.setAttribute('aria-hidden','true');
            const path=doc.createElementNS('http://www.w3.org/2000/svg','path');
            path.setAttribute('d',({close:'m6 6 12 12M6 18 18 6',left:'m14 5-7 7 7 7',right:'m10 5 7 7-7 7',expand:'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5',plus:'M5 12h14M12 5v14',minus:'M5 12h14',download:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',folder:'M3 7V5h7l2 2h9v13H3z'}[name]));
            svg.append(path);return svg;
        };
        const button=(label,name,handler,className='artifact-viewer-button')=>{
            const node=make('button',className);node.type='button';if(name)node.append(icon(name));if(label){node.append(make('span','',label));node.setAttribute('aria-label',label);}node.addEventListener('click',handler);return node;
        };
        const report=error=>notify(error?.message || '图片预览未能加载，请重试。');
        const identity=(task,artifact)=>task+'\0'+artifact.id;
        const inlineUrls=()=>new Set([...doc.body.querySelectorAll('.artifact-single-image')].map(image=>image.src));
        function releaseCache() {
            const retained=disposed?new Set():inlineUrls();
            for(const [key,entry] of cache) {
                if(retained.has(entry.url))continue;
                objectUrls.revokeObjectURL(entry.url);cache.delete(key);
            }
        }
        async function urlFor(task,artifact,valid) {
            const key=identity(task,artifact);
            let entry=cache.get(key);
            if(entry) {cache.delete(key);cache.set(key,entry);return valid()?entry.url:null;}
            let request=pending.get(key);
            if(!request) {
                request=Promise.resolve().then(()=>loadBlob(task,artifact));pending.set(key,request);
                request.then(()=>{if(pending.get(key)===request)pending.delete(key);},()=>{if(pending.get(key)===request)pending.delete(key);});
            }
            const blob=await request;
            if(disposed || !valid())return null;
            entry=cache.get(key);
            if(!entry) {
                entry={url:objectUrls.createObjectURL(blob)};cache.set(key,entry);
                while(cache.size>CACHE_LIMIT) {
                    const retained=inlineUrls(),oldest=[...cache.keys()].find(item=>item!==key && !retained.has(cache.get(item).url)) || cache.keys().next().value;
                    objectUrls.revokeObjectURL(cache.get(oldest).url);cache.delete(oldest);
                }
            }
            return entry.url;
        }
        function forget(task,artifact) {
            const key=identity(task,artifact),entry=cache.get(key);
            if(entry)objectUrls.revokeObjectURL(entry.url);cache.delete(key);
        }
        async function operate(node,callback) {
            if(node.disabled)return;const focused=doc.activeElement===node;node.disabled=true;
            try {await callback();} catch(error) {report(error);if(dialog.open)status.textContent=error.message || '操作未完成，请重试。';}
            finally {node.disabled=false;if(focused && node.isConnected && doc.activeElement===doc.body)node.focus();}
        }
        const dialog=make('dialog','artifact-viewer-dialog');dialog.setAttribute('aria-label','图片预览');
        const header=make('div','artifact-viewer-header'),title=make('span','artifact-viewer-title'),counter=make('span','artifact-viewer-counter');
        counter.setAttribute('aria-live','polite');
        const zoomControls=make('div','artifact-viewer-zoom');zoomControls.setAttribute('aria-label','图片缩放');
        const zoomOut=button('','minus',()=>stepZoom(-1),'artifact-viewer-button artifact-viewer-zoom-out');zoomOut.setAttribute('aria-label','缩小图片');zoomOut.title='缩小图片（-）';
        const zoomValue=make('span','artifact-viewer-zoom-value','—');zoomValue.setAttribute('aria-label','缩放比例');zoomValue.setAttribute('aria-live','polite');
        const zoomIn=button('','plus',()=>stepZoom(1),'artifact-viewer-button artifact-viewer-zoom-in');zoomIn.setAttribute('aria-label','放大图片');zoomIn.title='放大图片（+）';
        const fitButton=button('适应窗口','expand',()=>{endDrag();layout(true);},'artifact-viewer-button artifact-viewer-fit');fitButton.title='适应窗口（0）';
        const actualButton=button('原尺寸','',()=>setZoom(1/dimensions.fit),'artifact-viewer-button artifact-viewer-actual');actualButton.title='原尺寸（1）';
        zoomOut.disabled=zoomIn.disabled=fitButton.disabled=actualButton.disabled=true;zoomControls.append(zoomOut,zoomValue,zoomIn,fitButton,actualButton);
        const headerActions=make('div','artifact-viewer-actions');
        const downloadButton=button('下载','download',()=>operate(downloadButton,()=>download(activeTask,artifacts[selection])));
        const folderButton=button('打开文件夹','folder',()=>operate(folderButton,()=>openFolder(activeTask,artifacts[selection])));
        if(download)headerActions.append(downloadButton);if(openFolder)headerActions.append(folderButton);
        const closeButton=button('','close',()=>close(),'artifact-viewer-close');closeButton.setAttribute('aria-label','关闭图片预览');headerActions.append(closeButton);
        header.append(title,counter,zoomControls,headerActions);
        const stage=make('div','artifact-viewer-stage'),mainImage=make('img','artifact-viewer-image');mainImage.alt='';mainImage.draggable=false;
        const viewport=make('div','artifact-viewer-viewport');viewport.tabIndex=0;viewport.setAttribute('role','group');
        viewport.setAttribute('aria-label','图片画布；滚轮缩放，放大后可拖动；加减键缩放，0适应窗口，1原尺寸，Shift加方向键平移');viewport.append(mainImage);
        const status=make('div','artifact-viewer-status','正在加载图片…');status.setAttribute('role','status');
        const retry=button('重新加载','',()=>{forget(activeTask,artifacts[selection]);return show(selection);},'artifact-viewer-retry');retry.hidden=true;
        const previous=button('','left',()=>show(selection-1),'artifact-viewer-arrow artifact-viewer-previous');previous.setAttribute('aria-label','上一张图片');
        const next=button('','right',()=>show(selection+1),'artifact-viewer-arrow artifact-viewer-next');next.setAttribute('aria-label','下一张图片');
        stage.append(viewport,status,retry,previous,next);
        const appshotText=make('details','appshot-text'),appshotSummary=make('summary','','窗口文字'),appshotContent=make('pre');
        appshotText.hidden=true;appshotText.append(appshotSummary,appshotContent);stage.append(appshotText);
        const thumbnails=make('div','artifact-viewer-thumbnails');thumbnails.setAttribute('aria-label','选择图片');
        dialog.append(header,stage,thumbnails);doc.body.append(dialog);
        let loaded=false,zoom=1,panX=0,panY=0,drag=null,backdropGesture=null,dimensions={width:0,height:0,imageWidth:0,imageHeight:0,fit:0};
        const clamp=(value,low,high)=>Math.max(low,Math.min(high,value));
        function transform() {
            const {width,height,imageWidth,imageHeight,fit}=dimensions;
            const limitX=Math.max(0,(imageWidth*zoom-width)/2),limitY=Math.max(0,(imageHeight*zoom-height)/2);
            panX=clamp(panX,-limitX,limitX);panY=clamp(panY,-limitY,limitY);
            mainImage.style.transform=`translate(${panX}px, ${panY}px) scale(${zoom})`;
            viewport.dataset.zoomed=String(loaded && zoom>1);viewport.dataset.dragging=String(Boolean(drag));
            const percent=fit*zoom*100;
            zoomValue.textContent=loaded && fit?Math.round(percent)+'%':'—';
            zoomOut.disabled=!loaded || !fit || percent<=Math.min(25,fit*100)+1e-8;zoomIn.disabled=!loaded || !fit || percent>=500-1e-8;
            fitButton.disabled=!loaded || !fit || zoom===1;
            actualButton.disabled=!loaded || !fit || Math.abs(fit*zoom-1)<.00001;
        }
        function layout(reset=false) {
            if(!loaded || !dialog.open || disposed)return;
            const width=viewport.clientWidth,height=viewport.clientHeight;
            if(!width || !height || !mainImage.naturalWidth || !mainImage.naturalHeight)return;
            const fit=Math.min(1,width/mainImage.naturalWidth,height/mainImage.naturalHeight);
            if(!reset && zoom!==1 && dimensions.fit)zoom=clamp(zoom*dimensions.fit/fit,Math.min(1,.25/fit),5/fit);
            dimensions={width,height,fit,imageWidth:mainImage.naturalWidth*fit,imageHeight:mainImage.naturalHeight*fit};
            mainImage.style.width=dimensions.imageWidth+'px';mainImage.style.height=dimensions.imageHeight+'px';
            zoomValue.title=`${mainImage.naturalWidth} × ${mainImage.naturalHeight} 像素`;
            if(reset) {zoom=1;panX=panY=0;}transform();
        }
        function endDrag(event) {
            if(!drag || (event?.pointerId!==undefined && event.pointerId!==drag.id))return;
            const id=drag.id;drag=null;viewport.dataset.dragging='false';
            if(viewport.hasPointerCapture?.(id))viewport.releasePointerCapture(id);
        }
        function resetView() {
            endDrag();backdropGesture=null;loaded=false;zoom=1;panX=panY=0;dimensions={width:0,height:0,imageWidth:0,imageHeight:0,fit:0};
            mainImage.style.width=mainImage.style.height='';transform();
        }
        function stepZoom(direction) {
            if(!loaded || !dimensions.fit)return;
            const fit=dimensions.fit*100,current=fit*zoom,steps=[...zoomPercentages,fit].sort((a,b)=>a-b);
            const next=direction>0?steps.find(value=>value>current+1e-8):steps.reverse().find(value=>value<current-1e-8);
            if(next!==undefined)setZoom(next/fit);
        }
        function setZoom(next,anchor={x:0,y:0}) {
            if(!loaded || !dimensions.fit || disposed || !dialog.open)return;
            endDrag();next=clamp(next,Math.min(1,.25/dimensions.fit),5/dimensions.fit);const ratio=next/zoom;
            panX=anchor.x-(anchor.x-panX)*ratio;panY=anchor.y-(anchor.y-panY)*ratio;zoom=next;
            if(zoom===1)panX=panY=0;transform();
        }
        function point(event) {
            const rect=viewport.getBoundingClientRect();
            return {x:(event.clientX-rect.left)*viewport.clientWidth/rect.width-viewport.clientWidth/2,
                y:(event.clientY-rect.top)*viewport.clientHeight/rect.height-viewport.clientHeight/2};
        }
        viewport.addEventListener('wheel',event=>{
            backdropGesture=null;
            if(!loaded || !dimensions.fit)return;
            event.preventDefault();event.stopPropagation();
            const delta=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?dimensions.height:1);
            setZoom(zoom*Math.exp(-clamp(delta,-120,120)*.002),point(event));
        },{passive:false});
        viewport.addEventListener('pointerdown',event=>{
            if(!loaded || zoom<=1 || event.button!==0 || event.isPrimary===false)return;
            event.preventDefault();viewport.focus();const p=point(event);
            drag={id:event.pointerId,x:p.x,y:p.y,panX,panY};viewport.setPointerCapture?.(event.pointerId);transform();
        });
        viewport.addEventListener('pointermove',event=>{
            if(!drag || event.pointerId!==drag.id)return;
            const p=point(event);panX=drag.panX+p.x-drag.x;panY=drag.panY+p.y-drag.y;transform();
        });
        for(const event of ['pointerup','pointercancel','lostpointercapture'])viewport.addEventListener(event,endDrag);
        const resize=()=>{endDrag();layout();};
        const resizeObserver=win.ResizeObserver?new win.ResizeObserver(resize):null;
        if(resizeObserver)resizeObserver.observe(viewport);else win.addEventListener?.('resize',resize);
        function close(options) {
            revision++;resetView();if(dialog.open)dialog.close();mainImage.removeAttribute('src');thumbnails.replaceChildren();if(!options?.preserveCache)releaseCache();
            if(previousFocus?.isConnected)previousFocus.focus();previousFocus=null;
        }
        function thumbnailRange() {
            const first=Math.max(0,Math.min(selection-3,artifacts.length-7));
            return {first,last:Math.min(artifacts.length,first+7)};
        }
        function paintThumbnails(current) {
            thumbnails.replaceChildren();thumbnails.hidden=artifacts.length<2;
            const {first,last}=thumbnailRange();
            for(let n=first;n<last;n++) {
                const artifact=artifacts[n],thumb=button('','',()=>{viewport.focus();return show(n);},'artifact-viewer-thumb');
                thumb.setAttribute('aria-label',`查看第 ${n+1} 张：${artifact.name || '图片'}`);thumb.setAttribute('aria-pressed',String(n===selection));
                const image=make('img');image.alt='';image.draggable=false;
                const number=make('span','artifact-viewer-thumb-number',String(n+1));thumb.append(image,number);thumbnails.append(thumb);
                const valid=()=>!disposed && dialog.open && current===revision;
                urlFor(activeTask,artifact,valid).then(url=>{if(url && valid())image.src=url;}).catch(()=>{});
            }
        }
        async function show(index) {
            if(disposed || !dialog.open || index<0 || index>=artifacts.length)return;
            selection=index;const current=++revision,task=activeTask,artifact=artifacts[index];
            const valid=()=>!disposed && dialog.open && current===revision;
            title.textContent=artifact.name || '图片';title.title=artifact.path || artifact.name || '';
            appshotContent.textContent=artifact.ref?.appshot?.accessibilityText || '';
            appshotText.open=false;appshotText.hidden=!appshotContent.textContent;
            counter.textContent=`${index+1} / ${artifacts.length}`;
            previous.disabled=index===0;next.disabled=index===artifacts.length-1;
            previous.hidden=next.hidden=artifacts.length<2;
            resetView();mainImage.hidden=true;mainImage.removeAttribute('src');mainImage.alt=artifact.name || '处理后的图片';
            status.hidden=false;status.textContent='正在加载图片…';retry.hidden=true;
            mainImage.onload=()=>{if(valid()){loaded=true;layout(true);mainImage.hidden=false;status.hidden=true;retry.hidden=true;}};
            mainImage.onerror=()=>{if(valid()){resetView();mainImage.hidden=true;status.hidden=false;status.textContent='这张图片暂时无法预览，可重试或下载原文件。';retry.hidden=false;}};
            paintThumbnails(current);
            try {const url=await urlFor(task,artifact,valid);if(url && valid())mainImage.src=url;}
            catch(error) {if(valid()){status.textContent=error.message || '图片加载失败，请重试。';retry.hidden=false;}}
        }
        function open(taskId,items,index=0) {
            if(disposed)return;
            const images=(items || []).filter(isImage);if(!images.length){notify('没有可预览的图片。');return;}
            onBeforeOpen();
            const selected=items?.[index];activeTask=taskId;artifacts=images;
            if(!dialog.open) {previousFocus=doc.activeElement;dialog.showModal();}
            closeButton.focus();return show(Math.max(0,images.findIndex(artifact=>artifact.id===selected?.id)));
        }
        dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
        const emptySurface=target=>target===dialog || target===header || target===stage || target===viewport;
        // Track where a gesture started so dragging an image into empty space never closes it.
        dialog.addEventListener('pointerdown',event=>{
            backdropGesture=event.button===0 && event.isPrimary!==false && emptySurface(event.target)
                ? {id:event.pointerId,x:event.clientX,y:event.clientY}:null;
        },true);
        dialog.addEventListener('pointermove',event=>{
            if(backdropGesture && event.pointerId===backdropGesture.id && Math.hypot(event.clientX-backdropGesture.x,event.clientY-backdropGesture.y)>6)backdropGesture=null;
        },true);
        dialog.addEventListener('pointercancel',()=>{backdropGesture=null;},true);
        dialog.addEventListener('click',event=>{
            const gesture=backdropGesture;backdropGesture=null;
            if(gesture && event.button===0 && emptySurface(event.target) && Math.hypot(event.clientX-gesture.x,event.clientY-gesture.y)<=6)close();
        });
        dialog.addEventListener('keydown',event=>{
            if(event.key==='Escape') {event.preventDefault();event.stopPropagation();close();}
            else if(!event.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey && ['+','=','-','0','1'].includes(event.key)) {
                event.preventDefault();event.stopPropagation();if(event.key==='0'){endDrag();layout(true);}else if(event.key==='1')setZoom(1/dimensions.fit);else setZoom(zoom*(event.key==='-'?1/1.25:1.25));
            }
            else if(!event.isComposing && event.shiftKey && event.key.startsWith('Arrow')) {
                event.preventDefault();event.stopPropagation();endDrag();
                if(loaded && zoom>1) {
                    if(event.key==='ArrowLeft')panX-=64;if(event.key==='ArrowRight')panX+=64;
                    if(event.key==='ArrowUp')panY-=64;if(event.key==='ArrowDown')panY+=64;transform();
                }
            }
            else if(!event.isComposing && (event.key==='ArrowLeft' || event.key==='ArrowRight')) {
                event.preventDefault();event.stopPropagation();show(selection+(event.key==='ArrowLeft'?-1:1));
            }
        });
        function renderSingle(taskId,artifact) {
            const card=make('div','artifact-single-card'),preview=button('','',()=>open(taskId,[artifact]),'artifact-single-preview');
            if(artifact.source_tool==='890_generate_image'){
                card.className+=' artifact-single-generated';
                if(onAddToChat && artifact.can_download!==false) {
                    const showMenu = event => {
                        if(event.type==='keydown' && !(event.key==='ContextMenu' || event.shiftKey && event.key==='F10'))return;
                        event.preventDefault();
                        card.querySelector('[popover]')?.remove();
                        const menu=make('div','pw-file-menu'),box=preview.getBoundingClientRect();
                        menu.popover='auto';menu.style.margin='0';menu.style.inset='auto';menu.setAttribute('role','menu');
                        menu.setAttribute('aria-label','图片操作');
                        const action=(label,run)=>{const item=button(label,'',()=>{
                            menu.hidePopover();if(card.isConnected)operate(preview,run);
                        },'pw-action');item.setAttribute('role','menuitem');menu.append(item);};
                        if(canAddToChat?.(taskId)!==false)action('添加到聊天',()=>onAddToChat(taskId,artifact));
                        if(download)action('下载副本',()=>download(taskId,artifact));
                        if(!image.hidden && win.ClipboardItem && win.navigator.clipboard?.write)
                            action('复制图像',async()=>{const {copyCanvasImage}=await import('./smart-canvas-clipboard.js');await copyCanvasImage(image.src);});
                        menu.addEventListener('toggle',e=>{if(e.newState==='closed')menu.remove();});
                        menu.addEventListener('keydown',e=>{
                            if(e.key==='Escape'){e.preventDefault();e.stopPropagation();menu.hidePopover();preview.focus();}
                            else if(e.key==='ArrowDown' || e.key==='ArrowUp'){e.preventDefault();const items=[...menu.children],index=items.indexOf(doc.activeElement);items[(index+(e.key==='ArrowDown'?1:-1)+items.length)%items.length].focus();}
                            else if(e.key==='Tab')menu.hidePopover();
                        });
                        card.append(menu);menu.showPopover();
                        const bounds=menu.getBoundingClientRect(),scale=menu.currentCSSZoom || 1;
                        const x=event.type==='contextmenu' && event.clientX?event.clientX:box.left,y=event.type==='contextmenu' && event.clientY?event.clientY:box.bottom;
                        menu.style.left=Math.max(4,Math.min(x,win.innerWidth-bounds.width-4))/scale+'px';
                        menu.style.top=Math.max(4,Math.min(y,win.innerHeight-bounds.height-4))/scale+'px';
                        menu.firstElementChild?.focus();
                    };
                    preview.addEventListener('contextmenu',showMenu);preview.addEventListener('keydown',showMenu);
                }
            }
            preview.setAttribute('aria-label','放大预览：'+(artifact.name || '图片'));
            // IntersectionObserver gates fetching; a hidden native lazy image would never finish loading.
            const image=make('img','artifact-single-image');image.alt=artifact.name || '处理后的图片';image.loading='eager';image.draggable=false;image.hidden=true;
            const expand=make('span','artifact-single-expand');expand.append(icon('expand'));
            const hint=make('span','artifact-single-hint','正在加载图片…');preview.append(image,hint,expand);
            const details=make('div','artifact-single-details'),name=make('span','artifact-single-name',artifact.name || '图片');name.title=artifact.path || artifact.name || '';
            const actions=make('div','artifact-single-actions');
            const retrySingle=button('重新加载','',()=>load(), 'artifact-viewer-button');retrySingle.hidden=true;actions.append(retrySingle);
            if(download) {const save=button('下载','download',()=>operate(save,()=>download(taskId,artifact)));actions.append(save);}
            if(openFolder) {const folder=button('打开文件夹','folder',()=>operate(folder,()=>openFolder(taskId,artifact)));actions.append(folder);}
            details.append(name,actions);card.append(preview,details);
            let loading=false,sequence=0;
            async function load() {
                if(disposed || loading)return;loading=true;const current=++sequence;
                const valid=()=>!disposed && current===sequence && card.isConnected;
                image.hidden=true;hint.hidden=false;hint.textContent='正在加载图片…';retrySingle.hidden=true;
                image.onload=()=>{if(valid()){image.hidden=false;hint.hidden=true;retrySingle.hidden=true;}};
                image.onerror=()=>{if(valid()){forget(taskId,artifact);hint.hidden=false;hint.textContent='图片暂时无法预览';retrySingle.hidden=false;}};
                try {const url=await urlFor(taskId,artifact,valid);if(url && valid())image.src=url;}
                catch(error) {if(valid()){hint.textContent=error.message || '图片加载失败';retrySingle.hidden=false;}}
                finally {loading=false;}
            }
            if(win.IntersectionObserver) {
                const observer=new win.IntersectionObserver(entries=>{
                    if(entries.some(entry=>entry.isIntersecting)) {observer.disconnect();observers.delete(observer);load();}
                },{rootMargin:'150px'});observers.add(observer);observer.observe(card);
            } else Promise.resolve().then(load);
            return card;
        }
        function dispose() {
            disposed=true;close();resizeObserver?.disconnect();win.removeEventListener?.('resize',resize);
            for(const observer of observers)observer.disconnect();observers.clear();pending.clear();dialog.remove();
        }
        return {renderSingle,open,close,hide:()=>close({preserveCache:true}),dispose};
    }

    const exported={create,isImage};
    if(typeof module!=='undefined' && module.exports)module.exports=exported;
    root.ChatArtifactViewer=exported;
})(typeof window!=='undefined'?window:globalThis);
