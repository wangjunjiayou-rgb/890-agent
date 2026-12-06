(function(root) {
    'use strict';
    const VERSION='6.4.299',BASE='/static/vendor/pdfjs/'+VERSION+'/',MAX_BYTES=50*1024*1024,MAX_PAGES=2000,MAX_PIXELS=16*1024*1024;
    const ZOOM_OPTIONS=[25,50,100,150,200];let nextId=0,libraryPromise=null;
    const clamp=value=>Math.max(10,Math.min(400,Number(value)||100));
    function format(artifact) {
        const name=String(artifact?.name || artifact?.path || '');
        return /\.pdf$/i.test(name) || (!/\.[^./\\]+$/.test(name) && artifact?.mime_type==='application/pdf')?'pdf':'';
    }
    function safeLink(value) {
        try {const url=new URL(value);return ['https:','http:','mailto:'].includes(url.protocol)&&!url.username&&!url.password?url.href:null;} catch(_) {return null;}
    }
    function linkRectangle(viewport,rectangle) {
        if(!Array.isArray(rectangle)||rectangle.length!==4||!rectangle.every(Number.isFinite))return null;
        const first=viewport.convertToViewportPoint(rectangle[0],rectangle[1]),last=viewport.convertToViewportPoint(rectangle[2],rectangle[3]);
        const result=[...first,...last];return result.every(Number.isFinite)?result:null;
    }
    async function readBytes(response,signal) {
        const large=()=>new Error('PDF 超过 50 MiB，请下载后查看。');
        if(response.ok===false) {await response.body?.cancel?.();throw new Error('PDF 读取失败，请重试。');}
        if(Number(response.headers?.get('Content-Length'))>MAX_BYTES) {await response.body?.cancel?.();throw large();}
        if(!response.body?.getReader)throw new Error('当前浏览器无法读取 PDF，请下载后查看。');
        const reader=response.body.getReader(),chunks=[];let size=0;
        const check=()=>{if(signal?.aborted)throw new DOMException('预览已取消','AbortError');};
        const abort=()=>{reader.cancel().catch(()=>{});};signal?.addEventListener('abort',abort,{once:true});
        try {
            check();while(true) {const {done,value}=await reader.read();check();if(done)break;
                size+=value.byteLength;if(size>MAX_BYTES){await reader.cancel();throw large();}chunks.push(value);}
        } finally {signal?.removeEventListener('abort',abort);if(signal?.aborted)await reader.cancel().catch(()=>{});reader.releaseLock();}
        const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
        if(!new TextDecoder('latin1').decode(bytes.subarray(0,1024)).includes('%PDF-'))throw new Error('文件不是可读取的 PDF，请下载后检查。');
        return bytes;
    }
    function loadLibrary() {
        if(!libraryPromise)libraryPromise=import(BASE+'build/pdf.min.mjs').then(pdfjs=>{
            pdfjs.GlobalWorkerOptions.workerSrc=BASE+'build/pdf.worker.min.mjs';return pdfjs;
        }).catch(error=>{libraryPromise=null;throw error;});
        return libraryPromise;
    }
    function create({document:doc=root.document,loadResponse,download,openFolder,notify=()=>{},loadPdfLibrary=loadLibrary,container,onClose}={}) {
        const make=(tag,className,text)=>{const node=doc.createElement(tag);node.className=className;if(text!==undefined)node.textContent=text;return node;};
        const action=(label,run)=>{const node=make('button','artifact-pdf-action',label);node.type='button';node.addEventListener('click',run);return node;};
        function icon(node,label,kind) {
            node.textContent='';node.setAttribute('aria-label',label);node.title=label;
            const svg=doc.createElementNS?doc.createElementNS('http://www.w3.org/2000/svg','svg'):make('svg','');
            svg.setAttribute('viewBox','0 0 20 20');svg.setAttribute('aria-hidden','true');svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.5');
            const paths={download:'M10 2v10m-4-4 4 4 4-4M3 12v4a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-4',close:'m5 5 10 10M15 5 5 15',dock:'M3 4h14v12H3zM8 4v12',chevron:'m6 8 4 4 4-4',file:'M5 2h7l4 4v12H5zM12 2v5h4'};
            const path=doc.createElementNS?doc.createElementNS('http://www.w3.org/2000/svg','path'):make('path','');path.setAttribute('d',paths[kind]);path.setAttribute('stroke-linecap','round');path.setAttribute('stroke-linejoin','round');svg.append(path);node.append(svg,make('span','artifact-pdf-sr-only',label));
        }
        function menu(trigger,label) {
            const popup=make('div','artifact-pdf-menu');popup.hidden=true;popup.setAttribute('role','menu');popup.setAttribute('aria-label',label);trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');panel.append(popup);
            function closeMenu(restore=false){popup.hidden=true;trigger.setAttribute('aria-expanded','false');result.onClose?.();if(restore)trigger.focus({preventScroll:true});}
            function openMenu(){for(const other of menus)if(other.popup!==popup)other.close();popup.hidden=false;trigger.setAttribute('aria-expanded','true');const r=trigger.getBoundingClientRect(),p=panel.getBoundingClientRect();popup.style.top=(r.bottom-p.top+4)+'px';popup.style.right=Math.max(8,p.width-(r.left-p.left+r.width))+'px';popup.querySelector('button:not(:disabled)')?.focus();}
            trigger.addEventListener('click',()=>popup.hidden?openMenu():closeMenu());
            trigger.addEventListener('keydown',event=>{if(['ArrowDown','Enter',' '].includes(event.key)){event.preventDefault();openMenu();}});
            popup.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeMenu(true);return;}
                const items=[...popup.querySelectorAll('button')].filter(node=>!node.disabled&&!node.hidden),index=items.indexOf(doc.activeElement);
                if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)&&items.length){event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowDown'?1:-1)+items.length)%items.length;items[next].focus();}});
            const result={popup,trigger,close:closeMenu};menus.push(result);return result;
        }
        const panel=make('aside','artifact-pdf-panel');panel.hidden=true;panel.setAttribute('role','region');
        const heading=make('h2','artifact-pdf-title');heading.id='artifact-pdf-title-'+(++nextId);panel.setAttribute('aria-labelledby',heading.id);
        const path=make('div','artifact-pdf-path artifact-pdf-sr-only'),meta=make('div','artifact-pdf-meta'),menus=[];
        const titleButton=action('',()=>{}),titleText=make('span','artifact-pdf-title-text');titleButton.className+=' artifact-pdf-title-button';titleButton.append(titleText);heading.append(titleButton);meta.append(heading,path);
        const head=make('header','artifact-pdf-head'),controls=make('div','artifact-pdf-controls');
        const zoom=action('100%',()=>{});zoom.className+=' artifact-pdf-zoom';zoom.setAttribute('aria-label','PDF 缩放');zoom.title='缩放';
        const zoomMenu=menu(zoom,'缩放');
        for(const [value,label] of [...ZOOM_OPTIONS.map(value=>[String(value),value+'%']),['width','适合宽度']]) {const option=action(label,()=>{setZoom(value);zoomMenu.close(true);});option.dataset.zoom=value;option.setAttribute('role','menuitemradio');zoomMenu.popup.append(option);}
        const pageLabel=make('span','artifact-pdf-page-label artifact-pdf-sr-only','');pageLabel.setAttribute('aria-live','polite');
        const save=action('下载',()=>operate(save,download)),folder=action('打开文件夹',()=>operate(folder,openFolder));save.hidden=!download;folder.hidden=!openFolder;
        icon(save,'下载','download');save.className+=' artifact-pdf-icon-action';
        const titleMenu=menu(titleButton,'文件操作'),openIn=action('打开方式',()=>openSubmenu(true)),submenu=make('div','artifact-pdf-menu artifact-pdf-submenu');
        let submenuTimer=0;submenu.hidden=true;submenu.setAttribute('role','menu');submenu.setAttribute('aria-label','打开方式');
        openIn.hidden=!openFolder;openIn.className+=' artifact-pdf-submenu-trigger';openIn.setAttribute('role','menuitem');openIn.setAttribute('aria-haspopup','menu');openIn.setAttribute('aria-expanded','false');folder.setAttribute('role','menuitem');folder.hidden=false;
        titleMenu.popup.append(openIn);submenu.append(folder);doc.body.append(submenu);
        const rtlMenu=()=>root.getComputedStyle?.(openIn).direction==='rtl' || doc.documentElement?.dir==='rtl';
        function closeSubmenu(focus=false){clearTimeout(submenuTimer);submenuTimer=0;submenu.hidden=true;openIn.setAttribute('aria-expanded','false');if(focus)openIn.focus({preventScroll:true});}
        function openSubmenu(focus=false){
            clearTimeout(submenuTimer);submenuTimer=0;if(titleMenu.popup.hidden || openIn.hidden || openIn.disabled)return;
            submenu.hidden=false;openIn.setAttribute('aria-expanded','true');
            const anchor=openIn.getBoundingClientRect(),box=submenu.getBoundingClientRect(),viewport=doc.defaultView || root;
            const width=viewport.innerWidth || doc.documentElement?.clientWidth || panel.getBoundingClientRect().width,height=viewport.innerHeight || doc.documentElement?.clientHeight || 700;
            const right=anchor.right??anchor.left+anchor.width,spaceRight=width-right-10,spaceLeft=anchor.left-10;
            const leftSide=rtlMenu()?spaceLeft>=box.width || spaceLeft>=spaceRight:spaceRight<box.width && spaceLeft>spaceRight;
            submenu.style.left=Math.max(6,Math.min(width-box.width-6,leftSide?anchor.left-box.width-4:right+4))+'px';
            submenu.style.top=Math.max(6,Math.min(height-box.height-6,anchor.top))+'px';
            if(focus&&!folder.disabled)folder.focus({preventScroll:true});
        }
        titleMenu.onClose=()=>closeSubmenu();titleMenu.contains=node=>submenu.contains(node);
        const repositionSubmenu=()=>{if(!submenu.hidden)openSubmenu(false);};root.addEventListener?.('resize',repositionSubmenu);
        openIn.addEventListener('mouseenter',()=>{clearTimeout(submenuTimer);submenuTimer=setTimeout(()=>openSubmenu(false),200);});
        openIn.addEventListener('mouseleave',()=>{clearTimeout(submenuTimer);submenuTimer=0;});
        openIn.addEventListener('keydown',event=>{if([rtlMenu()?'ArrowLeft':'ArrowRight','Enter',' '].includes(event.key)){event.preventDefault();event.stopPropagation();openSubmenu(true);}});
        submenu.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();titleMenu.close(true);}else if(event.key===(rtlMenu()?'ArrowRight':'ArrowLeft')){event.preventDefault();event.stopPropagation();closeSubmenu(true);}else if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){event.preventDefault();if(!folder.disabled)folder.focus();}});
        folder.addEventListener('click',()=>titleMenu.close(true));
        const closeButton=action('',()=>onClose?onClose():close());closeButton.className+=' artifact-pdf-close artifact-pdf-icon-action';icon(closeButton,'关闭 PDF 预览','close');
        controls.append(zoom,pageLabel,save,closeButton);head.append(meta,controls);
        const status=make('p','artifact-pdf-status'),retry=action('重试',()=>current&&open(current.taskId,current.artifact));status.setAttribute('role','status');retry.hidden=true;
        const body=make('div','artifact-pdf-body'),railWrap=make('div','artifact-pdf-rail-wrap'),rail=make('nav','artifact-pdf-rail'),railList=make('div','artifact-pdf-rail-list'),scroll=make('div','artifact-pdf-scroll'),pages=make('div','artifact-pdf-pages');
        const railToggle=action('',()=>{setRail(true);records[currentPage-1]?.thumb.focus({preventScroll:true});});railToggle.className='artifact-pdf-rail-stack';railToggle.setAttribute('aria-label','显示目录');railToggle.setAttribute('aria-expanded','false');
        const railHead=make('div','artifact-pdf-rail-head'),pageCount=make('span','artifact-pdf-page-count'),dock=action('',event=>{docked=!docked;dock.setAttribute('aria-pressed',String(docked));icon(dock,docked?'取消停靠目录':'停靠目录','dock');setRail(true);scheduleLayout();});dock.className+=' artifact-pdf-icon-action';icon(dock,'停靠目录','dock');dock.setAttribute('aria-pressed','false');railHead.append(pageCount,dock);
        rail.setAttribute('aria-label','目录');rail.append(railHead,railList);railWrap.append(railToggle,rail);scroll.tabIndex=0;scroll.setAttribute('aria-label','PDF 文档，只读');scroll.append(pages);body.append(scroll,railWrap);panel.append(head,status,retry,body);
        (container || doc.querySelector('.chat-shell') || doc.body).append(panel);
        let disposed=false,current=null,previousFocus=null,controller=null,revision=0,pdf=null,pdfjs=null,loadingTask=null;
        let records=[],currentPage=1,zoomMode='width',layoutVersion=0,frame=0,rendering=0,thumbnailRendering=0,layoutFrame=0,docked=false;
        let pageObserver=null,thumbObserver=null;const visiblePages=new Set(),visibleThumbs=new Set();
        // Selection boundary handling adapted from PDF.js TextLayerBuilder 6.4.299
        // (Apache-2.0, shipped LICENSE). Plain TextLayer omits its viewer-level fix.
        const selectionLayers=new Map();let pointerDown=false,previousRange=null;
        const chromium=Number(root.navigator?.userAgentData?.brands?.find(item=>item.brand==='Chromium')?.version || /\bChrome\/(\d+)\b/.exec(root.navigator?.userAgent || '')?.[1]);
        const legacySelection=chromium>0&&chromium<148;
        function resetSelection() {for(const [text,end] of selectionLayers){text.append(end);end.style.width=end.style.height='';text.classList.remove('selecting');}previousRange=null;}
        function selectionChanged() {
            const selection=doc.getSelection?.();if(!selection?.rangeCount){resetSelection();return;}
            for(const [text,end] of selectionLayers) {
                let intersects=false;for(let index=0;index<selection.rangeCount;index++)if(selection.getRangeAt(index).intersectsNode(text)){intersects=true;break;}
                if(intersects)text.classList.add('selecting');else{text.append(end);end.style.width=end.style.height='';text.classList.remove('selecting');}
            }
            if(!legacySelection)return;
            const range=selection.getRangeAt(0),changeStart=previousRange&&(range.compareBoundaryPoints(2,previousRange)===0||range.compareBoundaryPoints(1,previousRange)===0);
            let anchor=changeStart?range.startContainer:range.endContainer;
            if(anchor?.nodeType===3)anchor=anchor.parentNode;
            if(anchor?.classList?.contains('highlight'))anchor=anchor.parentNode;
            if(!changeStart&&range.endOffset===0) {
                do {while(anchor&&!anchor.previousSibling)anchor=anchor.parentNode;anchor=anchor?.previousSibling;}while(anchor&&!anchor.childNodes.length);
            }
            const text=anchor?.parentElement?.closest('.artifact-pdf-text'),end=selectionLayers.get(text);
            if(end){end.style.width=text.style.width;end.style.height=text.style.height;end.style.userSelect='text';anchor.parentElement.insertBefore(end,changeStart?anchor:anchor.nextSibling);}
            previousRange=range.cloneRange();
        }
        const pointerStart=()=>{pointerDown=true;},pointerEnd=()=>{pointerDown=false;resetSelection();},selectionKey=()=>{if(!pointerDown)resetSelection();};
        doc.addEventListener('pointerdown',pointerStart);doc.addEventListener('pointerup',pointerEnd);doc.addEventListener('keyup',selectionKey);doc.addEventListener('selectionchange',selectionChanged);root.addEventListener?.('blur',pointerEnd);
        function bindSelection(text) {const end=make('div','artifact-pdf-selection-end');text.append(end);selectionLayers.set(text,end);text.addEventListener('mousedown',()=>text.classList.add('selecting'));}
        const requestFrame=root.requestAnimationFrame?.bind(root)||((fn)=>setTimeout(fn,0));
        const cancelFrame=root.cancelAnimationFrame?.bind(root)||clearTimeout;
        const active=request=>!disposed&&!panel.hidden&&revision===request;
        const showError=message=>{status.hidden=false;status.setAttribute('role','alert');status.textContent=message;};
        function clearPage(record) {
            record.generation++;record.renderTask?.cancel();record.textLayer?.cancel();record.renderTask=record.textLayer=null;record.rendered=false;
            for(const text of record.shell.querySelectorAll('.artifact-pdf-text'))selectionLayers.delete(text);previousRange=null;
            const focused=doc.activeElement;if(focused&&record.shell.contains?.(focused))scroll.focus({preventScroll:true});
            for(const canvas of record.shell.querySelectorAll('canvas')){canvas.width=0;canvas.height=0;}record.shell.replaceChildren();
        }
        function release() {
            pageObserver?.disconnect();thumbObserver?.disconnect();pageObserver=thumbObserver=null;
            visiblePages.clear();visibleThumbs.clear();cancelFrame(frame);cancelFrame(layoutFrame);frame=layoutFrame=0;
            for(const record of records){clearPage(record);record.thumbTask?.cancel();}
            records=[];pages.replaceChildren();railList.replaceChildren();railToggle.replaceChildren();railWrap.hidden=true;rail.hidden=true;pdf=null;menus.forEach(item=>item.close());
            const task=loadingTask;loadingTask=null;if(task)Promise.resolve(task.destroy()).catch(()=>{});
            zoom.disabled=railToggle.disabled=true;pageLabel.textContent='';
        }
        async function operate(button,callback) {
            if(!current||!callback)return;const request=revision,{taskId,artifact}=current;button.disabled=true;
            try {await callback(taskId,artifact);}catch(_){if(active(request))notify('操作未完成，请重试。');}
            finally{if(active(request))button.disabled=false;}
        }
        function scaleFor(record) {return zoomMode==='width'?clamp((Math.max(120,scroll.clientWidth-48-(records.length>1?(docked?166:24):0))/record.width)*100)/100:clamp(zoomMode)/100;}
        function setRail(opened) {rail.hidden=!opened;rail.inert=!opened;railToggle.hidden=opened;railToggle.setAttribute('aria-expanded',String(opened));body.style.setProperty('--pdf-rail-inset',records.length>1?(docked?'166px':'24px'):'0px');}
        function sizePage(record) {const scale=scaleFor(record);record.shell.style.width=(record.width*scale)+'px';record.shell.style.height=(record.height*scale)+'px';record.shell.style.setProperty('--total-scale-factor',scale*(record.userUnit||1));}
        function updateLabel() {
            pageLabel.textContent=pdf?`${currentPage} / ${pdf.numPages}`:'';
            for(const record of records){record.thumb.setAttribute('aria-current',record.number===currentPage?'page':'false');record.tick.setAttribute('data-current',String(record.number===currentPage));}
        }
        function nearest() {
            if(!records.length)return null;const top=scroll.getBoundingClientRect().top;let result=records[currentPage-1],distance=Infinity;
            for(const record of records) {const box=record.shell.getBoundingClientRect();if(box.bottom<top)continue;const value=Math.abs(box.top-top);if(value<distance){distance=value;result=record;}if(box.top>top+scroll.clientHeight)break;}
            return result;
        }
        function setZoom(value,anchorY=0,anchorX=0) {
            if(!pdf)return;const record=nearest(),rect=record?.shell.getBoundingClientRect(),viewport=scroll.getBoundingClientRect();
            const ratio=rect?Math.max(0,Math.min(1,(viewport.top+anchorY-rect.top)/rect.height)):0;
            const horizontal=rect?Math.max(0,Math.min(1,(viewport.left+anchorX-rect.left)/rect.width)):0;
            zoomMode=value==='width'?'width':clamp(value);zoom.value=String(zoomMode);zoom.textContent=Math.round(scaleFor(record||records[0])*100)+'%';
            for(const option of zoomMenu.popup.querySelectorAll('button'))option.setAttribute('aria-checked',String(option.dataset.zoom===String(zoomMode)));
            layoutVersion++;for(const item of records){clearPage(item);sizePage(item);}
            if(record){const next=record.shell.getBoundingClientRect();scroll.scrollTop+=next.top-viewport.top+next.height*ratio-anchorY;scroll.scrollLeft+=next.left-viewport.left+next.width*horizontal-anchorX;}
            schedule();
        }
        function scheduleLayout(){if(!layoutFrame)layoutFrame=requestFrame(()=>{layoutFrame=0;if(zoomMode==='width')setZoom('width');});}
        const resize=typeof root.ResizeObserver==='function'?new root.ResizeObserver(scheduleLayout):null;resize?.observe(scroll);
        async function goToPage(number) {
            const record=records[Math.max(0,Math.min(records.length-1,Number(number)-1))];if(!record)return;
            currentPage=record.number;updateLabel();record.shell.scrollIntoView({block:'start',inline:'nearest'});visiblePages.add(record);visibleThumbs.add(record);schedule();
        }
        async function destination(target,request) {
            const document_=pdf;if(!document_)return;
            try {const dest=typeof target==='string'?await document_.getDestination(target):target;if(!active(request)||document_!==pdf||!Array.isArray(dest))return;
                const number=typeof dest[0]==='number'?dest[0]+1:await document_.getPageIndex(dest[0])+1;
                if(active(request)&&document_===pdf&&Number.isInteger(number)&&number>0&&number<=records.length)await goToPage(number);
            }catch(_){if(active(request))notify('无法跳转到 PDF 中的这个位置。');}
        }
        async function addLinks(page,viewport,container,request,valid) {
            const annotations=await page.getAnnotations({intent:'display'});if(!valid())return;
            for(const item of annotations) {
                if(item.subtype!=='Link'||!Array.isArray(item.rect)||item.rect.length!==4)continue;
                const href=safeLink(item.url);if(!href&&!item.dest)continue;
                const box=linkRectangle(viewport,item.rect);if(!box)continue;
                const node=make(href?'a':'button','artifact-pdf-link');node.setAttribute('aria-label',href?'打开链接 '+href:'跳转到 PDF 页面');node.title=href||'跳转到 PDF 页面';
                if(href){node.href=href;node.target='_blank';node.rel='noopener noreferrer nofollow';}else{node.type='button';node.addEventListener('click',()=>destination(item.dest,request));}
                Object.assign(node.style,{left:Math.min(box[0],box[2])+'px',top:Math.min(box[1],box[3])+'px',width:Math.abs(box[2]-box[0])+'px',height:Math.abs(box[3]-box[1])+'px'});container.append(node);
            }
        }
        async function renderPage(record) {
            const request=revision,version=layoutVersion,generation=record.generation,document_=pdf;record.busy=true;rendering++;
            const valid=()=>active(request)&&pdf===document_&&version===layoutVersion&&generation===record.generation;
            try {
                const page=await document_.getPage(record.number);if(!valid())return;
                const base=page.getViewport({scale:1});
                if(!Number.isFinite(base.width)||!Number.isFinite(base.height)||base.width<=0||base.height<=0||Math.max(base.width,base.height)>20000)throw new Error('Page dimensions exceed preview bounds');
                record.width=base.width;record.height=base.height;record.userUnit=base.userUnit||1;sizePage(record);
                const scale=scaleFor(record),viewport=page.getViewport({scale}),canvas=make('canvas','artifact-pdf-canvas');
                const output=Math.min(root.devicePixelRatio||1,Math.sqrt(MAX_PIXELS/(viewport.width*viewport.height)),8192/Math.max(viewport.width,viewport.height));
                canvas.width=Math.max(1,Math.floor(viewport.width*output));canvas.height=Math.max(1,Math.floor(viewport.height*output));canvas.setAttribute('aria-hidden','true');
                const text=make('div','textLayer artifact-pdf-text'),links=make('div','artifact-pdf-links');record.shell.append(canvas,text,links);
                record.renderTask=page.render({canvasContext:canvas.getContext('2d'),viewport,transform:output===1?null:[output,0,0,output,0,0],annotationMode:pdfjs.AnnotationMode.DISABLE});
                record.textLayer=new pdfjs.TextLayer({container:text,textContentSource:page.streamTextContent({includeMarkedContent:true}),viewport});
                await Promise.all([record.renderTask.promise,record.textLayer.render(),addLinks(page,viewport,links,request,valid)]);
                if(valid()){bindSelection(text);record.rendered=true;record.shell.setAttribute('aria-busy','false');}
            }catch(error){if(valid()){record.shell.replaceChildren(make('p','artifact-pdf-page-error','此页无法完整显示，请下载后查看。'));record.rendered=true;}}
            finally{record.busy=false;rendering--;schedule();}
        }
        async function renderThumbnail(record) {
            const request=revision,document_=pdf;record.thumbBusy=true;thumbnailRendering++;
            try {const page=await document_.getPage(record.number);if(!active(request)||pdf!==document_)return;
                const base=page.getViewport({scale:1});
                if(!Number.isFinite(base.width)||!Number.isFinite(base.height)||base.width<=0||base.height<=0||Math.max(base.width,base.height)>20000)throw new Error('Page dimensions exceed preview bounds');
                const viewport=page.getViewport({scale:Math.min(92/base.width,160/base.height)}),canvas=make('canvas','artifact-pdf-thumbnail');
                canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);canvas.setAttribute('aria-hidden','true');
                record.thumbTask=page.render({canvasContext:canvas.getContext('2d'),viewport,annotationMode:pdfjs.AnnotationMode.DISABLE});await record.thumbTask.promise;
                if(active(request)&&pdf===document_){record.thumbImage.replaceChildren(canvas);record.thumbReady=true;}
            }catch(_){/* Page number remains usable if a thumbnail cannot render. */}
            finally{record.thumbBusy=false;thumbnailRendering--;if(active(request))record.thumbTried=true;schedule();}
        }
        function schedule(){if(!frame&&!disposed&&!panel.hidden)frame=requestFrame(paintVisible);}
        function paintVisible() {
            frame=0;if(!pdf||panel.hidden)return;const record=nearest();if(record&&record.number!==currentPage){currentPage=record.number;updateLabel();}
            if(!pageObserver){const current=records[currentPage-1];visiblePages.clear();for(const item of records.slice(Math.max(0,currentPage-2),currentPage+1))visiblePages.add(item);if(current)visibleThumbs.add(current);}
            for(const item of records)if(!visiblePages.has(item)&&(item.rendered||item.busy)&&Math.abs(item.number-currentPage)>2)clearPage(item);
            for(const item of visiblePages)if(rendering<2&&!item.busy&&!item.rendered){item.shell.setAttribute('aria-busy','true');void renderPage(item);}
            for(const item of visibleThumbs)if(thumbnailRendering<2&&!item.thumbBusy&&!item.thumbReady&&!item.thumbTried)void renderThumbnail(item);
            for(const item of records)if(item.thumbReady&&Math.abs(item.number-currentPage)>24&&!visibleThumbs.has(item)){item.thumbImage.replaceChildren();item.thumbReady=item.thumbTried=false;}
        }
        function observe() {
            if(typeof root.IntersectionObserver==='function') {
                pageObserver=new root.IntersectionObserver(entries=>{for(const entry of entries){const record=records[Number(entry.target.dataset.page)-1];if(record)(entry.isIntersecting?visiblePages.add(record):visiblePages.delete(record));}schedule();},{root:scroll,rootMargin:'500px'});
                thumbObserver=new root.IntersectionObserver(entries=>{for(const entry of entries){const record=records[Number(entry.target.dataset.page)-1];if(record)(entry.isIntersecting?visibleThumbs.add(record):visibleThumbs.delete(record));}schedule();},{root:railList,rootMargin:'150px'});
                for(const record of records){pageObserver.observe(record.shell);thumbObserver.observe(record.thumb);}
            }
            visiblePages.add(records[0]);visibleThumbs.add(records[0]);schedule();
        }
        async function open(taskId,artifact) {
            if(disposed||!format(artifact))return false;controller?.abort();release();controller=new AbortController();const signal=controller.signal,request=++revision;
            if(panel.hidden)previousFocus=doc.activeElement;current={taskId,artifact};currentPage=1;zoomMode='width';zoom.value='width';save.disabled=folder.disabled=false;
            titleText.textContent=artifact.displayName||artifact.name||String(artifact.path||'').split(/[\\/]/).pop()||'PDF';path.textContent=artifact.path||'只读预览';titleButton.title=path.textContent;titleButton.setAttribute('aria-label','文件操作：'+titleText.textContent);path.title=path.textContent;
            status.hidden=false;status.setAttribute('role','status');status.textContent='正在读取 PDF…';retry.hidden=true;panel.hidden=false;if(!container)doc.body.classList.add('artifact-pdf-open');scroll.scrollTop=scroll.scrollLeft=0;closeButton.focus();
            try {
                if(Number(artifact.size)>MAX_BYTES)throw new Error('PDF 超过 50 MiB，请下载后查看。');
                const response=await loadResponse(taskId,artifact,{signal});if(!active(request)){await response.body?.cancel?.();return false;}
                const bytes=await readBytes(response,signal);if(!active(request))return false;
                pdfjs=await loadPdfLibrary();if(!active(request))return false;
                const task=pdfjs.getDocument({data:bytes,cMapUrl:BASE+'cmaps/',cMapPacked:true,iccUrl:BASE+'iccs/',standardFontDataUrl:BASE+'standard_fonts/',wasmUrl:BASE+'wasm/',enableXfa:false,useSystemFonts:false});
                loadingTask=task;const document_=await task.promise;if(!active(request)){await task.destroy();return false;}
                if(!Number.isSafeInteger(document_.numPages)||document_.numPages<1||document_.numPages>MAX_PAGES)throw new Error('PDF 页数超出本地预览范围（最多 2000 页），请下载后查看。');
                const first=await document_.getPage(1);if(!active(request))return false;const viewport=first.getViewport({scale:1});
                if(!Number.isFinite(viewport.width)||!Number.isFinite(viewport.height)||viewport.width<=0||viewport.height<=0||Math.max(viewport.width,viewport.height)>20000)throw new Error('PDF 页面尺寸超出本地预览范围，请下载后查看。');
                pdf=document_;records=Array.from({length:pdf.numPages},(_,index)=>{
                    const number=index+1,shell=make('section','artifact-pdf-page'),thumb=action('',()=>goToPage(number)),thumbImage=make('span','artifact-pdf-thumb-image');
                    shell.dataset.page=thumb.dataset.page=String(number);shell.setAttribute('aria-label','第 '+number+' 页');thumb.className='artifact-pdf-thumb';thumb.setAttribute('aria-label','第 '+number+' 页');thumb.append(make('span','artifact-pdf-thumb-number',String(number)),thumbImage);
                    const tick=make('span','artifact-pdf-rail-tick');tick.setAttribute('aria-hidden','true');railToggle.append(tick);
                    pages.append(shell);railList.append(thumb);const record={number,shell,thumb,thumbImage,tick,width:viewport.width,height:viewport.height,userUnit:viewport.userUnit||1,generation:0};sizePage(record);return record;
                });status.hidden=true;zoom.disabled=railToggle.disabled=false;docked=false;dock.setAttribute('aria-pressed','false');icon(dock,'停靠目录','dock');railWrap.hidden=pdf.numPages<=1;pageCount.textContent=pdf.numPages+' 页';setRail(false);setZoom('width');updateLabel();observe();return true;
            }catch(error){if(active(request)){release();showError(error?.name==='PasswordException'?'此 PDF 需要密码，请下载后使用本地阅读器打开。':/^PDF |^文件不是|^当前浏览器/.test(error?.message||'')?error.message:'PDF 加载失败或文件已损坏，请重试或下载后查看。');retry.hidden=false;}return false;}
        }
        function close(){revision++;controller?.abort();controller=null;release();panel.hidden=true;if(!container)doc.body.classList.remove('artifact-pdf-open');current=null;if(!container && previousFocus?.isConnected)previousFocus.focus();previousFocus=null;}
        function keyboard(event){if(container && !panel.getClientRects().length)return;if(event.key==='Escape'&&!panel.hidden&&!event.defaultPrevented&&!doc.querySelector('dialog[open]')){event.preventDefault();event.stopPropagation();const opened=menus.find(item=>!item.popup.hidden);if(opened)opened.close(true);else if(!rail.hidden&&!docked){setRail(false);railToggle.focus({preventScroll:true});}else if(onClose)onClose();else close();}}
        function outside(event){if(!panel.hidden)for(const item of menus)if(!item.popup.contains(event.target)&&!item.trigger.contains(event.target)&&!item.contains?.(event.target))item.close();}
        railWrap.addEventListener('mouseenter',()=>setRail(true));railWrap.addEventListener('mouseleave',()=>{if(!docked&&!railWrap.contains(doc.activeElement))setRail(false);});
        railWrap.addEventListener('focusin',()=>setRail(true));railWrap.addEventListener('focusout',event=>{if(!docked&&!railWrap.contains(event.relatedTarget))setRail(false);});
        scroll.addEventListener('scroll',schedule,{passive:true});railList.addEventListener('scroll',schedule,{passive:true});
        scroll.addEventListener('wheel',event=>{if(event.ctrlKey&&pdf){event.preventDefault();const percent=scaleFor(records[currentPage-1])*100,r=scroll.getBoundingClientRect();setZoom(clamp(Math.round(percent*Math.exp(-event.deltaY*.01))),event.clientY-r.top,(event.clientX||r.left)-r.left);}},{passive:false});
        doc.addEventListener('keydown',keyboard);
        doc.addEventListener('pointerdown',outside);
        return {open,close,dispose(){disposed=true;close();resize?.disconnect();doc.removeEventListener('keydown',keyboard);doc.removeEventListener('pointerdown',outside);doc.removeEventListener('pointerdown',pointerStart);doc.removeEventListener('pointerup',pointerEnd);doc.removeEventListener('keyup',selectionKey);doc.removeEventListener('selectionchange',selectionChanged);root.removeEventListener?.('blur',pointerEnd);root.removeEventListener?.('resize',repositionSubmenu);submenu.remove();panel.remove();}};
    }
        const api={create,format,readBytes,safeLink,linkRectangle,clamp,MAX_BYTES,MAX_PAGES,MAX_PIXELS,VERSION};
    if(typeof module!=='undefined'&&module.exports)module.exports=api;root.ChatArtifactPdfViewer=api;
})(typeof window!=='undefined'?window:globalThis);
