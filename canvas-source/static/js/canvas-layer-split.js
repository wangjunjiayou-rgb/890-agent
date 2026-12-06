(function(root){
    'use strict';
    const STORAGE = 'canvas_layer_split_tasks_v1';
    const BUSY = new Set(['queued','submitting','running','saving']);
    const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const clamp = (value,min,max) => Math.max(min,Math.min(max,Number(value)));
    const clone = value => JSON.parse(JSON.stringify(value));
    function normalizedRegion(start,end){
        const x=clamp(Math.min(start.x,end.x),0,1), y=clamp(Math.min(start.y,end.y),0,1);
        return {x,y,w:clamp(Math.max(start.x,end.x),0,1)-x,h:clamp(Math.max(start.y,end.y),0,1)-y};
    }
    function canSubmit(state){
        return state?.status==='editing' && (state.mode==='auto' || Boolean(String(state.prompt||'').trim() || state.regions?.length));
    }
    function normalizeDocument(value){
        if(!value || !Number.isInteger(value.width) || !Number.isInteger(value.height) || value.width<1 || value.height<1 || value.width*value.height>33554432)
            throw new Error('图层文档尺寸无效，请查询原任务结果');
        if(!Array.isArray(value.layers) || !value.layers.length || value.layers.length>32) throw new Error('未收到有效图层，请查询原任务结果');
        const ids=new Set();
        const layers=value.layers.map((layer,index)=>{
            const id=String(layer.id || `layer-${index+1}`);
            if(ids.has(id)) throw new Error('图层编号重复，请检查原任务结果');
            ids.add(id);
            if(typeof layer.url!=='string' || !/^\/(?:assets|output)\//.test(layer.url)) throw new Error('图层文件尚未保存完成，请查询原任务');
            const width=Number(layer.width),height=Number(layer.height),left=Number(layer.left??0),top=Number(layer.top??0);
            if(![width,height,left,top].every(Number.isFinite) || width<=0 || height<=0 || width*height>33554432) throw new Error('图层位置或尺寸无效');
            return {...layer,id,name:String(layer.name||`图层 ${index+1}`),width,height,left,top,
                zIndex:Number.isFinite(Number(layer.zIndex))?Number(layer.zIndex):index,visible:layer.visible!==false,
                opacity:Number.isFinite(Number(layer.opacity))?clamp(layer.opacity,0,1):1};
        }).sort((a,b)=>a.zIndex-b.zIndex).map((layer,index)=>({...layer,zIndex:index}));
        if(layers.reduce((pixels,layer)=>pixels+layer.width*layer.height,value.width*value.height)>100663296)throw new Error('图层像素总量过大，请减少图层后重试');
        return {...clone(value),schemaVersion:1,layers};
    }
    function changeLayer(document,id,patch){
        const next=clone(document),layer=next.layers.find(item=>item.id===id);
        if(!layer) return next;
        for(const key of ['left','top','width','height','opacity','visible','name']) if(Object.hasOwn(patch,key)) layer[key]=patch[key];
        return normalizeDocument(next);
    }
    function reorderLayer(document,id,direction){
        const next=normalizeDocument(document),index=next.layers.findIndex(layer=>layer.id===id),target=index+direction;
        if(index<0 || target<0 || target>=next.layers.length) return next;
        [next.layers[index],next.layers[target]]=[next.layers[target],next.layers[index]];
        next.layers.forEach((layer,i)=>{layer.zIndex=i;});
        return next;
    }
    function moveLayerBefore(document,id,targetId,before=true){
        const next=normalizeDocument(document),index=next.layers.findIndex(layer=>layer.id===id);
        if(index<0 || id===targetId || !next.layers.some(layer=>layer.id===targetId))return next;
        const [layer]=next.layers.splice(index,1),target=next.layers.findIndex(item=>item.id===targetId);
        // The list is top-to-bottom, opposite to the document's stacking order.
        next.layers.splice(target+(before?1:0),0,layer);
        next.layers.forEach((item,i)=>{item.zIndex=i;});
        return next;
    }
    function moveLayer(document,id,dx,dy){
        const layer=document.layers.find(item=>item.id===id);
        return layer ? changeLayer(document,id,{left:Math.round(layer.left+dx),top:Math.round(layer.top+dy)}) : clone(document);
    }
    function hitLayer(document,point,alphaAt){
        for(const layer of [...document.layers].sort((a,b)=>b.zIndex-a.zIndex)){
            if(!layer.visible || layer.opacity<=0 || point.x<layer.left || point.y<layer.top || point.x>=layer.left+layer.width || point.y>=layer.top+layer.height)continue;
            if(alphaAt(layer,(point.x-layer.left)/layer.width,(point.y-layer.top)/layer.height)*layer.opacity>8)return layer.id;
        }
        return '';
    }
    function resizeLayer(document,id,corner,dx,dy){
        const layer=document.layers.find(item=>item.id===id);if(!layer)return clone(document);
        const sx=corner.includes('w')?-1:1,sy=corner.includes('n')?-1:1;
        const otherPixels=document.layers.filter(item=>item.id!==id).reduce((sum,item)=>sum+item.width*item.height,document.width*document.height);
        const maxScale=Math.min(30000/layer.width,30000/layer.height,Math.sqrt(Math.min(33554432,100663296-otherPixels)/(layer.width*layer.height)));
        const scale=clamp(1+(dx*sx*layer.width+dy*sy*layer.height)/(layer.width**2+layer.height**2),Math.max(1/layer.width,1/layer.height),maxScale);
        const width=Math.max(1,Math.floor(layer.width*scale)),height=Math.max(1,Math.floor(layer.height*scale));
        return changeLayer(document,id,{width,height,left:Math.round(sx<0?layer.left+layer.width-width:layer.left),top:Math.round(sy<0?layer.top+layer.height-height:layer.top)});
    }
    function stackHtml(document){
        const doc=normalizeDocument(document);
        return `<div class="canvas-layer-stack" aria-label="分层图片">${doc.layers.map(layer=>`<img draggable="false" alt="${escape(layer.name)}" data-layer-id="${escape(layer.id)}" src="${escape(layer.url)}" style="left:${layer.left/doc.width*100}%;top:${layer.top/doc.height*100}%;width:${layer.width/doc.width*100}%;height:${layer.height/doc.height*100}%;z-index:${layer.zIndex};opacity:${layer.opacity};display:${layer.visible?'block':'none'}">`).join('')}</div>`;
    }
    function readImage(url){
        return new Promise((resolve,reject)=>{const image=new Image();image.onload=()=>resolve(image);image.onerror=()=>reject(new Error('读取图层图片失败，请重试保存'));image.src=url;});
    }
    async function compositeBlob(document){
        const doc=normalizeDocument(document),surface=root.document.createElement('canvas');
        surface.width=doc.width;surface.height=doc.height;
        try {
            const context=surface.getContext('2d');
            for(const layer of doc.layers){
                if(!layer.visible || !layer.opacity)continue;
                const image=await readImage(layer.url);
                context.globalAlpha=layer.opacity;
                context.drawImage(image,layer.left,layer.top,layer.width,layer.height);
                image.src='';
            }
            return await new Promise((resolve,reject)=>surface.toBlob(blob=>blob?resolve(blob):reject(new Error('保存图层预览失败')),'image/png'));
        } finally {surface.width=surface.height=1;}
    }
    function taskValue(response){return response?.task||response;}
    function storedTasks(){
        const tasks={};
        for(const name of ['sessionStorage','localStorage']){
            try {const value=JSON.parse(root[name]?.getItem(STORAGE)||'null');if(value && typeof value==='object' && !Array.isArray(value))Object.assign(tasks,value);}catch(_){}
        }
        return tasks;
    }
    function storeTasks(tasks){
        const value=JSON.stringify(tasks);
        for(const name of ['sessionStorage','localStorage']){try{root[name]?.setItem(STORAGE,value);}catch(_){}}
    }
    class Editor {
        constructor(adapter){
            this.adapter=adapter;this.states=new Map();this.active=null;this.frame=null;
            this.keydown=event=>{if(event.key==='Escape' && this.active){event.preventDefault();event.stopImmediatePropagation();this.close();}};
            this.outside=event=>{if(this.active && this.panel && !this.panel.contains(event.target) && !this.overlay?.contains(event.target) && !this.anchor?.contains(event.target))this.close();};
            root.document.addEventListener('keydown',this.keydown,true);
            root.document.addEventListener('pointerdown',this.outside,true);
        }
        persist(state){
            if(!state.requestId)return;
            try {
                const all=storedTasks();
                const {source,polling,saving,...saved}=state;
                all[state.key]={...saved,updatedAt:Date.now()};
                storeTasks(all);
            } catch(_){}
        }
        forget(state){
            this.states.delete(state.key);
            try {const all=storedTasks();delete all[state.key];storeTasks(all);}catch(_){}
        }
        async resume(resolveSource){
            const pending=[];
            for(const [key,saved] of Object.entries({...storedTasks(),...Object.fromEntries(this.states)})){
                if(!saved?.requestId || saved.saved)continue;
                const source=resolveSource(key);if(!source || !this.adapter.isCurrent(source))continue;
                const state=this.states.get(key)||{...saved,key};
                state.source=source;state.saveRecord||={};this.states.set(key,state);
                if(state.polling || state.saving){this.refresh(state);continue;}
                if(state.status==='failed'){this.refresh(state);continue;}
                state.status=state.result?'saving':'running';state.error='';this.refresh(state);
                pending.push(state.result?this.save(state):this.poll(state));
            }
            await Promise.allSettled(pending);
        }
        open(source,anchor){
            if(this.active?.key===source.key && this.panel){this.close();return;}
            this.close();this.anchor=anchor;
            let state=this.states.get(source.key);
            if(!state){state=storedTasks()[source.key];if(state && BUSY.has(state.status))state.status='recoverable';}
            if(!state)state={key:source.key,mode:'auto',prompt:'',regions:[],status:'editing',requestId:'',taskId:'',error:'',saveRecord:{}};
            state.source=source;this.states.set(state.key,state);this.active=state;
            if(state.requestId){this.render();if(state.status==='recoverable')void this.poll(state);}
            else this.renderMenu();
            const tick=()=>{if(!this.active)return;if(!this.adapter.isCurrent(this.active.source)){this.close();return;}this.sync();this.frame=requestAnimationFrame(tick);};
            this.frame=requestAnimationFrame(tick);
        }
        close(){
            const state=this.active;
            if(state)this.adapter.presentation?.(state.source,false);
            if(state){if(state.saved || !state.requestId)this.forget(state);else this.persist(state);}
            this.active=null;this.removeUI();cancelAnimationFrame(this.frame);this.frame=null;
        }
        removeUI(){this.panel?.remove();this.overlay?.remove();this.panel=this.overlay=null;}
        panelElement(className){
            const panel=root.document.createElement('section');panel.className=className;panel.setAttribute('role','dialog');panel.setAttribute('aria-label','图层拆分');
            for(const event of ['pointerdown','mousedown','click','wheel'])panel.addEventListener(event,e=>e.stopPropagation());
            root.document.body.appendChild(panel);this.panel=panel;return panel;
        }
        renderMenu(){
            this.removeUI();
            const panel=this.panelElement('canvas-layer-menu canvas-image-action-menu');
            panel.innerHTML='<button type="button" data-auto><span>自动拆分</span></button><button type="button" data-custom><span>自定义拆分</span><span>›</span></button>';
            panel.querySelector('[data-auto]').onclick=()=>{this.active.mode='auto';void this.generate(this.active);};
            panel.querySelector('[data-custom]').onclick=()=>{this.active.mode='custom';this.render();this.adapter.makeRoom?.(this.active.source,288);};
            this.sync();
        }
        render(){
            const state=this.active;if(!state)return;this.removeUI();
            this.adapter.presentation?.(state.source,state.status==='editing' && state.mode==='custom');
            if(BUSY.has(state.status))return;
            const panel=this.panelElement('canvas-layer-panel');
            panel.innerHTML=`<header><h2>图层拆分</h2><button type="button" data-close aria-label="关闭图层拆分">×</button></header>${state.status==='editing'?'<p class="canvas-layer-hint">在图片上框选需要拆分的区域，或描述需要拆分的内容。</p><div class="canvas-layer-tokens"></div><textarea rows="4" aria-label="拆分描述" placeholder="例如：将产品、标题和背景分别拆分"></textarea>':''}<p class="canvas-layer-error" role="status"></p><footer><button type="button" data-cancel>取消</button><button type="button" data-submit></button></footer>`;
            panel.querySelector('[data-close]').onclick=panel.querySelector('[data-cancel]').onclick=()=>this.close();
            panel.querySelector('[data-submit]').onclick=()=>void this.generate(state);
            const field=panel.querySelector('textarea');
            if(field){field.value=state.prompt;field.maxLength=2000;field.oninput=()=>{state.prompt=field.value;this.updateButton();};this.mountRegions();}
            panel.querySelector('.canvas-layer-error').textContent=state.error||'';
            this.updateButton();this.sync();
        }
        updateButton(){
            const state=this.active,button=this.panel?.querySelector('[data-submit]');if(!button)return;
            button.textContent=state.status==='save_failed'?'重试保存':state.status==='recoverable'?'查询原任务':state.status==='failed'?'返回修改':'立即使用';
            button.disabled=state.status==='editing'?!canSubmit(state):BUSY.has(state.status);
        }
        mountRegions(){
            const state=this.active,overlay=root.document.createElement('div');overlay.className='canvas-layer-region-canvas';
            overlay.setAttribute('aria-label','拖动框选拆分区域');root.document.body.appendChild(overlay);this.overlay=overlay;
            overlay.addEventListener('mousedown',event=>{event.preventDefault();event.stopPropagation();});
            overlay.addEventListener('pointerdown',event=>{
                if(event.button!==0 || state.regions.length>=8)return;
                event.preventDefault();event.stopPropagation();overlay.setPointerCapture(event.pointerId);
                const rect=overlay.getBoundingClientRect(),point=e=>({x:(e.clientX-rect.left)/rect.width,y:(e.clientY-rect.top)/rect.height}),start=point(event);
                let region=normalizedRegion(start,start);const box=root.document.createElement('div');box.className='canvas-layer-region';overlay.appendChild(box);
                const move=e=>{region=normalizedRegion(start,point(e));this.positionBox(box,region);};
                const finish=e=>{overlay.removeEventListener('pointermove',move);overlay.removeEventListener('pointerup',finish);overlay.removeEventListener('pointercancel',finish);if(overlay.hasPointerCapture(event.pointerId))overlay.releasePointerCapture(event.pointerId);if(e.type==='pointerup' && region.w*rect.width>=6 && region.h*rect.height>=6)state.regions.push(region);this.renderRegions();};
                overlay.addEventListener('pointermove',move);overlay.addEventListener('pointerup',finish);overlay.addEventListener('pointercancel',finish);
            });
            this.renderRegions();
        }
        positionBox(element,region){Object.assign(element.style,{left:`${region.x*100}%`,top:`${region.y*100}%`,width:`${region.w*100}%`,height:`${region.h*100}%`});}
        renderRegions(){
            const state=this.active;if(!state || !this.overlay)return;
            this.overlay.replaceChildren();
            state.regions.forEach((region,index)=>{const box=root.document.createElement('div');box.className='canvas-layer-region';box.textContent=String(index+1);this.positionBox(box,region);this.overlay.appendChild(box);});
            const tokens=this.panel.querySelector('.canvas-layer-tokens');
            tokens.innerHTML=state.regions.map((_,index)=>`<button type="button" data-region="${index}" aria-label="移除区域 ${index+1}">区域 ${index+1}<span>×</span></button>`).join('');
            tokens.querySelectorAll('button').forEach(button=>button.onclick=()=>{state.regions.splice(Number(button.dataset.region),1);this.renderRegions();});this.updateButton();
        }
        sync(){
            if(!this.panel || !this.active)return;
            const rect=this.adapter.getRect(this.active.source);if(!rect)return;
            const menu=this.panel.classList.contains('canvas-layer-menu'),anchoredMenu=menu && this.anchor?.isConnected,anchor=anchoredMenu?this.anchor.getBoundingClientRect():rect;
            if(menu){
                const scale=anchoredMenu && anchor.height>0 && this.anchor.offsetHeight>0?anchor.height/this.anchor.offsetHeight:1;
                this.panel.style.fontSize=anchoredMenu?`${parseFloat(root.getComputedStyle(this.anchor).fontSize)*scale}px`:'';
            }
            const width=menu?184:260;
            Object.assign(this.panel.style,{left:`${Math.max(8,Math.min(root.innerWidth-width-8,menu?anchor.left:rect.right+8))}px`,top:`${Math.max(8,Math.min(root.innerHeight-this.panel.offsetHeight-8,menu?anchor.bottom+8:rect.top))}px`});
            if(this.overlay)Object.assign(this.overlay.style,{left:`${rect.left}px`,top:`${rect.top}px`,width:`${rect.width}px`,height:`${rect.height}px`,borderRadius:rect.radius||'0px',clipPath:rect.clipPath||'none'});
        }
        refresh(state){this.persist(state);this.adapter.stageChanged?.(state);if(this.active===state)this.render();}
        async generate(state){
            if(!state || !this.adapter.isCurrent(state.source) || BUSY.has(state.status))return;
            if(state.status==='recoverable')return this.poll(state);
            if(state.status==='save_failed')return this.save(state);
            if(state.status==='failed'){state.status='editing';state.requestId='';state.taskId='';state.error='';state.saveRecord={};this.forget(state);this.states.set(state.key,state);this.refresh(state);if(state.mode==='auto' && this.active===state)this.renderMenu();return;}
            if(!canSubmit(state))return;
            state.requestId=root.crypto.randomUUID();state.status='submitting';state.phase='submit';state.progress=null;state.error='';this.refresh(state);
            try {
                const task=taskValue(await this.adapter.submit(state.source,{mode:state.mode,prompt:state.mode==='auto'?'':state.prompt,regions:state.mode==='auto'?[]:clone(state.regions),client_request_id:state.requestId}));
                state.taskId=task.id||task.task_id;if(!state.taskId)throw new Error('未收到任务编号，请查询原任务');
                state.status='running';this.refresh(state);await this.poll(state);
            }catch(error){state.status=error.definitive?'failed':'recoverable';state.error=error.definitive?error.message:'提交状态暂时无法确认，请查询原任务，避免重复生成。';this.refresh(state);}
        }
        async poll(state){
            if(state.polling)return;state.polling=true;
            try {
                const deadline=Date.now()+300000;
                do {
                    const task=taskValue(await this.adapter.query(state.taskId,state.requestId));state.taskId=task.id||task.task_id||state.taskId;
                    state.phase=task.phase||'';state.progress=task.progress||null;
                    if(['completed','succeeded'].includes(task.status)){state.result=normalizeDocument(task.result?.document);await this.save(state);return;}
                    if(task.status==='failed'){state.status='failed';state.error=task.error||'拆分未完成，请返回修改后重试';this.refresh(state);return;}
                    if(['recoverable','submission_unknown','interrupted'].includes(task.status)){state.status='recoverable';state.error=task.error||'无法确认原任务状态，请保留任务后稍后查询';this.refresh(state);return;}
                    state.status='running';state.error='';this.refresh(state);
                    if(!this.adapter.isCurrent(state.source))throw new Error('任务已保留，回到来源图片后可继续查询');
                    await new Promise(resolve=>setTimeout(resolve,1800));
                }while(Date.now()<deadline);
                throw new Error('任务仍在处理，可稍后查询同一任务');
            }catch(error){state.status='recoverable';state.error=error.message||'查询失败，请稍后查询原任务';this.refresh(state);}
            finally{state.polling=false;}
        }
        async save(state){
            if(state.saving)return;
            if(!state.result)throw new Error('未收到拆分结果，请查询原任务');
            if(!this.adapter.isCurrent(state.source)){state.status='save_failed';state.error='结果已保留，回到来源画布可重试保存';this.refresh(state);return;}
            state.saving=true;state.status='saving';state.error='';state.saveRecord||={};this.refresh(state);
            try {await this.adapter.save(state.source,state.result,state.saveRecord,()=>this.persist(state));state.status='completed';state.saved=true;this.refresh(state);this.forget(state);if(this.active===state)this.close();}
            catch(error){state.status='save_failed';state.error=error.message||'结果已生成，请重试保存';this.refresh(state);}
            finally{state.saving=false;}
        }
    }
    class DocumentEditor {
        constructor(adapter){
            this.adapter=adapter;this.active=null;this.frame=null;
            this.keydown=event=>{if(event.key==='Escape' && this.active){event.preventDefault();event.stopImmediatePropagation();this.close();}};
            root.document.addEventListener('keydown',this.keydown,true);
            this.pointerdown=event=>{
                if(this.active && event.button===0 && this.adapter.isBlankTarget?.(event.target)){this.close();return;}
                this.startDrag(event);
            };
            root.document.addEventListener('pointerdown',this.pointerdown,true);
        }
        open(node){
            this.close();this.active={node,id:'',frameMode:false,saving:false,retrySave:Boolean(node.layerDocument.previewPending),error:node.layerDocument.previewPending?'图层修改已保留，预览尚未保存，请重试保存':''};
            this.panel=root.document.createElement('section');this.panel.className='canvas-layer-panel canvas-layer-document-panel';this.panel.setAttribute('role','dialog');this.panel.setAttribute('aria-label','图层');
            for(const name of ['pointerdown','mousedown','click','wheel'])this.panel.addEventListener(name,e=>e.stopPropagation());
            root.document.body.appendChild(this.panel);this.render();
            const tick=()=>{if(!this.active)return;if(!this.adapter.isCurrent(node)){this.close();return;}if(this.active.renderedDocument!==node.layerDocument)this.render();this.sync();this.frame=requestAnimationFrame(tick);};this.frame=requestAnimationFrame(tick);
        }
        close(){this.cancelDrag?.();this.cancelDrag=null;this.clearSort();this.clearOutline();this.active=null;this.panel?.remove();this.panel=null;cancelAnimationFrame(this.frame);}
        clearOutline(){this.outline?.remove();this.outline=null;}
        render({revealSelection=false}={}){
            const state=this.active;if(!state)return;
            const listScroll=this.panel.querySelector('.canvas-layer-list')?.scrollTop||0,panelScroll=this.panel.scrollTop;
            this.clearSort();
            state.renderedDocument=state.node.layerDocument;
            const doc=normalizeDocument(state.node.layerDocument),selected=doc.layers.find(layer=>layer.id===state.id);
            this.panel.innerHTML=`<header><h2>图层</h2><span class="canvas-layer-size">${doc.width} × ${doc.height}</span><button type="button" data-close aria-label="关闭图层面板">×</button></header><button type="button" class="canvas-layer-frame" data-frame aria-pressed="${!selected}">选择整体</button><p class="canvas-layer-hint">点击画面选择图层，拖动移动，拖动四角等比缩放。拖动右侧图层可调整顺序。</p><div class="canvas-layer-list">${[...doc.layers].reverse().map(layer=>`<div class="canvas-layer-row${state.id===layer.id?' selected':''}" data-row-id="${escape(layer.id)}"><button type="button" data-visible="${escape(layer.id)}" aria-label="${layer.visible?'隐藏':'显示'}${escape(layer.name)}" aria-pressed="${layer.visible}"><i data-lucide="${layer.visible?'eye':'eye-off'}"></i></button><button type="button" data-select="${escape(layer.id)}" draggable="${!state.saving}" title="拖动调整图层顺序"><img draggable="false" src="${escape(layer.url)}" alt=""><span>${escape(layer.name)}</span></button></div>`).join('')}</div><div class="canvas-layer-edit-controls"><button type="button" data-up${!selected || selected.zIndex===doc.layers.length-1?' disabled':''}>上移一层</button><button type="button" data-down${!selected || selected.zIndex===0?' disabled':''}>下移一层</button><label>不透明度<input type="range" min="0" max="100" value="${Math.round((selected?.opacity??1)*100)}" aria-label="图层不透明度"${!selected?' disabled':''}></label></div><p class="canvas-layer-error" role="status">${escape(state.error || (state.saving?'正在保存…':''))}</p><button type="button" data-retry${state.retrySave?'':' hidden'}>重试保存</button><footer><button type="button" data-download>下载 PSD</button><button type="button" data-photoshop>用 Photoshop 打开</button></footer>`;
            root.lucide?.createIcons({root:this.panel});
            this.panel.querySelector('[data-close]').onclick=()=>this.close();
            const frameButton=this.panel.querySelector('[data-frame]');frameButton.textContent=state.frameMode?'选择图层':'选择整体';frameButton.setAttribute('aria-pressed',String(Boolean(state.frameMode)));
            frameButton.onclick=()=>{state.frameMode=!state.frameMode;state.id='';this.render();};
            this.panel.querySelectorAll('[data-select]').forEach(button=>button.onclick=()=>{state.frameMode=false;state.id=button.dataset.select;this.render();});
            this.panel.querySelectorAll('[data-visible]').forEach(button=>button.onclick=()=>{const layer=doc.layers.find(item=>item.id===button.dataset.visible);void this.commit(changeLayer(doc,layer.id,{visible:!layer.visible}));});
            this.panel.querySelector('[data-up]').onclick=()=>void this.commit(reorderLayer(doc,state.id,1),false,true);
            this.panel.querySelector('[data-down]').onclick=()=>void this.commit(reorderLayer(doc,state.id,-1),false,true);
            this.panel.querySelector('input').onchange=event=>void this.commit(changeLayer(doc,state.id,{opacity:Number(event.target.value)/100}));
            this.panel.querySelector('[data-retry]').onclick=()=>void this.commit(state.node.layerDocument,true);
            this.panel.querySelector('[data-download]').onclick=()=>void this.export(false);
            this.panel.querySelector('[data-photoshop]').onclick=()=>void this.export(true);
            if(state.saving)this.panel.querySelectorAll('button:not([data-close]),input').forEach(button=>button.disabled=true);
            this.bindSort();
            this.panel.querySelector('.canvas-layer-list').scrollTop=listScroll;this.panel.scrollTop=panelScroll;
            if(revealSelection)this.revealSelectedLayer();
            this.sync();
        }
        revealSelectedLayer(){
            const list=this.panel?.querySelector('.canvas-layer-list'),row=list?.querySelector('.selected');
            if(!row)return;
            const bounds=list.getBoundingClientRect(),rect=row.getBoundingClientRect();
            if(rect.top<bounds.top)list.scrollTop-=bounds.top-rect.top;
            else if(rect.bottom>bounds.bottom)list.scrollTop+=rect.bottom-bounds.bottom;
        }
        clearSort(){
            this.sortDrag=null;
            this.panel?.querySelectorAll('.dragging,.drop-before,.drop-after').forEach(row=>row.classList.remove('dragging','drop-before','drop-after'));
        }
        bindSort(){
            const list=this.panel.querySelector('.canvas-layer-list');
            this.panel.ondragstart=event=>{
                const button=event.target.closest?.('[data-select]');
                event.stopPropagation();
                if(!button || this.active?.saving){event.preventDefault();return;}
                this.sortDrag={id:button.dataset.select};
                event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('application/x-canvas-layer',button.dataset.select);
                button.closest('.canvas-layer-row').classList.add('dragging');
            };
            this.panel.ondragover=event=>{
                event.preventDefault();event.stopPropagation();
                if(!this.sortDrag || !list.contains(event.target)){this.clearSortTarget();return;}
                event.dataTransfer.dropEffect='move';
                const bounds=list.getBoundingClientRect();
                if(event.clientY<bounds.top+24)list.scrollTop-=12;
                else if(event.clientY>bounds.bottom-24)list.scrollTop+=12;
                this.clearSortTarget();
                const target=this.sortTargetAt(list,event.clientY);if(!target)return;
                const {row,before}=target;
                row.classList.add(before?'drop-before':'drop-after');
            };
            this.panel.ondragleave=event=>{event.stopPropagation();if(!list.contains(event.relatedTarget))this.clearSortTarget();};
            this.panel.ondrop=event=>{
                event.preventDefault();event.stopPropagation();
                const drag=this.sortDrag,state=this.active,target=this.sortTargetAt(list,event.clientY);this.clearSort();
                if(!drag || !target || !state || state.saving || !list.contains(event.target))return;
                const current=normalizeDocument(state.node.layerDocument),next=moveLayerBefore(current,drag.id,target.row.dataset.rowId,target.before);
                if(next.layers.every((layer,index)=>layer.id===current.layers[index].id))return;
                state.id=drag.id;state.frameMode=false;void this.commit(next,false,true);
            };
            this.panel.ondragend=event=>{event.stopPropagation();this.clearSort();};
        }
        sortTargetAt(list,y){
            if(!this.sortDrag)return null;
            const rows=[...list.querySelectorAll('[data-row-id]')],row=rows.find(item=>y<item.getBoundingClientRect().bottom)||rows.at(-1);
            if(!row || row.dataset.rowId===this.sortDrag.id)return null;
            const rect=row.getBoundingClientRect();return {row,before:y<rect.top+rect.height/2};
        }
        clearSortTarget(){
            this.panel?.querySelectorAll('.drop-before,.drop-after').forEach(row=>row.classList.remove('drop-before','drop-after'));
        }
        sync(){
            const state=this.active;if(!state || !this.panel)return;
            const rect=this.adapter.getRect(state.node);if(!rect)return;
            Object.assign(this.panel.style,{left:`${Math.max(8,Math.min(root.innerWidth-268,rect.right+8))}px`,top:`${Math.max(8,Math.min(root.innerHeight-this.panel.offsetHeight-8,rect.top))}px`});
            const layer=(this.dragDocument||state.node.layerDocument).layers.find(item=>item.id===state.id),doc=state.node.layerDocument;
            if(!layer || !layer.visible){this.clearOutline();return;}
            if(!this.outline){
                this.outline=root.document.createElement('div');this.outline.className='canvas-layer-selection';
                for(const corner of ['nw','ne','se','sw']){
                    const handle=root.document.createElement('button');handle.type='button';handle.className=`canvas-layer-resize ${corner}`;handle.setAttribute('aria-label','等比缩放图层');
                    handle.addEventListener('pointerdown',event=>{if(this.active?.saving || event.button!==0)return;event.preventDefault();event.stopImmediatePropagation();this.beginGesture(event,handle,'resize',corner);});
                    this.outline.appendChild(handle);
                }
                root.document.body.appendChild(this.outline);
            }
            Object.assign(this.outline.style,{left:`${rect.left+layer.left/doc.width*rect.width}px`,top:`${rect.top+layer.top/doc.height*rect.height}px`,width:`${layer.width/doc.width*rect.width}px`,height:`${layer.height/doc.height*rect.height}px`});
        }
        startDrag(event){
            const state=this.active;if(!state || state.saving || state.frameMode || event.button!==0)return;
            const stack=event.target.closest?.('.canvas-layer-stack');
            if(!stack || !this.adapter.ownsElement(state.node,stack))return;
            const doc=normalizeDocument(state.node.layerDocument),rect=this.adapter.getRect(state.node);
            state.id=hitLayer(doc,{x:(event.clientX-rect.left)*doc.width/rect.width,y:(event.clientY-rect.top)*doc.height/rect.height},(layer,x,y)=>this.alphaAt(stack,layer,x,y));
            this.render({revealSelection:true});
            if(!state.id)return;
            event.preventDefault();event.stopImmediatePropagation();
            this.beginGesture(event,stack,'move');
        }
        alphaAt(stack,layer,x,y){
            const image=[...stack.querySelectorAll('[data-layer-id]')].find(item=>item.dataset.layerId===layer.id);
            if(!image?.complete || !image.naturalWidth)return 0;
            this.pickCanvas ||= root.document.createElement('canvas');this.pickCanvas.width=this.pickCanvas.height=1;
            const context=this.pickCanvas.getContext('2d',{willReadFrequently:true});
            try{context.clearRect(0,0,1,1);context.drawImage(image,Math.min(image.naturalWidth-1,Math.floor(x*image.naturalWidth)),Math.min(image.naturalHeight-1,Math.floor(y*image.naturalHeight)),1,1,0,0,1,1);return context.getImageData(0,0,1,1).data[3];}catch(_){return 0;}
        }
        beginGesture(event,element,kind,corner){
            const state=this.active;if(!state?.id || state.saving)return;
            const doc=normalizeDocument(state.node.layerDocument);
            const rect=this.adapter.getRect(state.node),start={x:event.clientX,y:event.clientY};let next=doc,moved=false,finished=false;
            const stack=this.adapter.getStack?.(state.node)||event.target.closest?.('.canvas-layer-stack');
            element.setPointerCapture(event.pointerId);
            const block=e=>{e.preventDefault();e.stopImmediatePropagation();};
            root.document.addEventListener('mousedown',block,true);
            const move=e=>{const dx=(e.clientX-start.x)*doc.width/rect.width,dy=(e.clientY-start.y)*doc.height/rect.height;moved=moved||Math.hypot(e.clientX-start.x,e.clientY-start.y)>2;next=kind==='resize'?resizeLayer(doc,state.id,corner,dx,dy):moveLayer(doc,state.id,dx,dy);this.dragDocument=next;const item=next.layers.find(l=>l.id===state.id),image=[...(stack?.querySelectorAll('[data-layer-id]')||[])].find(img=>img.dataset.layerId===state.id);if(image){image.style.left=`${item.left/doc.width*100}%`;image.style.top=`${item.top/doc.height*100}%`;image.style.width=`${item.width/doc.width*100}%`;image.style.height=`${item.height/doc.height*100}%`;}this.sync();};
            const finish=e=>{if(finished)return;finished=true;root.document.removeEventListener('mousedown',block,true);element.removeEventListener('pointermove',move);element.removeEventListener('pointerup',finish);element.removeEventListener('pointercancel',finish);element.removeEventListener('lostpointercapture',finish);if(element.hasPointerCapture(event.pointerId))element.releasePointerCapture(event.pointerId);this.dragDocument=null;this.cancelDrag=null;if(e?.type==='pointerup' && moved)void this.commit(next);else this.adapter.redraw(state.node);this.sync();};
            this.cancelDrag=()=>finish(null);
            element.addEventListener('pointermove',move);element.addEventListener('pointerup',finish);element.addEventListener('pointercancel',finish);element.addEventListener('lostpointercapture',finish);
        }
        async commit(next,retry=false,revealSelection=false){
            const state=this.active;if(!state || state.saving)return;
            state.saving=true;state.error='';state.retrySave=false;this.render();
            try{await this.adapter.commit(state.node,next,retry);}catch(error){state.error=error.message||'图层修改已保留，请重试保存';state.retrySave=true;}
            finally{state.saving=false;if(this.active===state)this.render({revealSelection});}
        }
        async export(open){
            const state=this.active;if(!state || state.saving)return;state.saving=true;state.error='';this.render();
            try{await this.adapter.export(state.node,open);}catch(error){state.error=error.message||'导出未完成，请重试';}
            finally{state.saving=false;if(this.active===state)this.render();}
        }
    }
    const api={Editor,DocumentEditor,normalizeDocument,normalizedRegion,canSubmit,changeLayer,reorderLayer,moveLayerBefore,moveLayer,hitLayer,resizeLayer,stackHtml,compositeBlob};
    if(typeof module!=='undefined' && module.exports)module.exports=api;
    root.CanvasLayerSplit=api;
})(typeof window!=='undefined'?window:globalThis);
