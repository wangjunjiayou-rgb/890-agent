(function(root){
    'use strict';
    const STORAGE = 'canvas_outpaint_tasks_v1';
    const LIMIT = 4096;
    const SCALES = [1,1.5,2,3,4];
    const BUSY = new Set(['submitting', 'running', 'saving']);
    const RATIOS = {
        '通用': [['原始比例',0],['1:1',1],['3:4',3/4],['2:3',2/3],['9:16',9/16],['4:3',4/3],['3:2',3/2],['16:9',16/9],['4:5',4/5],['5:4',5/4]],
        '小红书': [['竖版 3:4',3/4],['方图 1:1',1],['横版 4:3',4/3]],
        '微信公众号': [['封面 2.35:1',2.35],['次条封面 1:1',1],['正文配图 3:4',3/4]],
        '抖音': [['竖版 9:16',9/16],['横版 16:9',16/9],['方图 1:1',1]]
    };
    const clamp = (n,a,b) => Math.max(a, Math.min(b,n));
    const escape = text => String(text ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    function geometry(state){
        const f = state.target, i = state.image;
        const width = Math.round(f.w), height = Math.round(f.h);
        const imageWidth = Math.round(i.w), imageHeight = Math.round(i.h);
        return {width, height, source_rect:{x:Math.round(i.x-f.x), y:Math.round(i.y-f.y), width:imageWidth, height:imageHeight}};
    }
    function invalidGeometry(state){
        const p = geometry(state), r = p.source_rect;
        if(![p.width,p.height,r.x,r.y,r.width,r.height].every(Number.isFinite)) return '图片范围无效';
        if(p.width<64 || p.height<64 || p.width>LIMIT || p.height>LIMIT) return '扩图尺寸需在 64–4096 像素之间';
        if(r.width<1 || r.height<1 || r.x<0 || r.y<0 || r.x+r.width>p.width || r.y+r.height>p.height) return '请将完整原图放在扩图范围内';
        return '';
    }
    function canGenerate(state){
        const p=geometry(state),r=p.source_rect;
        return state.status==='editing' && !invalidGeometry(state) && (r.width<p.width || r.height<p.height);
    }
    function setTargetSize(state,width,height){
        const f=state.target;
        const w=clamp(Math.round(width),64,LIMIT), h=clamp(Math.round(height),64,LIMIT);
        state.target={x:f.x+(f.w-w)/2,y:f.y+(f.h-h)/2,w,h};
    }
    function presetDimensions(state,ratio,scale){
        const r=ratio || state.naturalWidth/state.naturalHeight;
        let w=state.naturalWidth, h=state.naturalHeight;
        if(w/h<r) w=h*r; else h=w/r;
        return {w:Math.round(w*scale),h:Math.round(h*scale)};
    }
    function scaleChoices(state){
        const ratio=state.ratio==='custom'?state.target.w/state.target.h:state.ratio;
        return SCALES.map(value=>{
            const size=presetDimensions(state,ratio,value);
            const disabled=size.w>LIMIT || size.h>LIMIT;
            return {value,...size,disabled,tooltip:disabled?`${size.w} × ${size.h}，最终尺寸超出扩图限制（最大 4096 × 4096）`:''};
        });
    }
    function scaleLabel(state){
        const value=state.scale==='custom'?Math.min(state.target.w/state.naturalWidth,state.target.h/state.naturalHeight):state.scale;
        return `${Number(Number(value).toFixed(2))}x`;
    }
    function setPreset(state,ratio,scale=state.scale){
        state.ratio=ratio;
        state.scale=scale==='custom' ? 1 : Number(scale);
        // Do not silently crop or downscale the original when a preset exceeds provider limits.
        const {w,h}=presetDimensions(state,ratio,state.scale);
        const f=state.target;
        state.target={x:f.x+(f.w-w)/2,y:f.y+(f.h-h)/2,w,h};
    }
    function moveImage(state,dx,dy,start=state.image){
        const f=state.target;
        state.image={...start,x:clamp(start.x+dx,f.x,f.x+f.w-start.w),y:clamp(start.y+dy,f.y,f.y+f.h-start.h)};
    }
    function resizeImage(state,handle,dx,dy,start=state.image){
        const f=state.target, west=handle.includes('w'), north=handle.includes('n');
        const anchorX=west?start.x+start.w:start.x, anchorY=north?start.y+start.h:start.y;
        const horizontal=(west?-dx:dx)/start.w, vertical=(north?-dy:dy)/start.h;
        const delta=Math.abs(horizontal)>Math.abs(vertical)?horizontal:vertical;
        const maxW=west?anchorX-f.x:f.x+f.w-anchorX;
        const maxH=north?anchorY-f.y:f.y+f.h-anchorY;
        const factor=clamp(1+delta,1/Math.min(start.w,start.h),Math.min(maxW/start.w,maxH/start.h));
        const w=start.w*factor,h=start.h*factor;
        state.image={x:west?anchorX-w:anchorX,y:north?anchorY-h:anchorY,w,h};
        state.scale='custom';
    }
    function resizeTarget(state,handle,dx,dy,start=state.target){
        const i=state.image;
        let l=start.x,t=start.y,r=l+start.w,b=t+start.h;
        if(handle.includes('w')) l=clamp(l+dx,r-LIMIT,Math.min(i.x,r-64));
        if(handle.includes('e')) r=clamp(r+dx,Math.max(i.x+i.w,l+64),l+LIMIT);
        if(handle.includes('n')) t=clamp(t+dy,b-LIMIT,Math.min(i.y,b-64));
        if(handle.includes('s')) b=clamp(b+dy,Math.max(i.y+i.h,t+64),t+LIMIT);
        state.target={x:l,y:t,w:r-l,h:b-t}; state.scale='custom'; state.ratio='custom';
    }
    function readImage(url){ return new Promise((resolve,reject)=>{ const img=new Image(); img.onload=()=>resolve(img); img.onerror=()=>reject(new Error('无法读取来源图片')); img.src=url; }); }
    function storedTasks(){
        const tasks={};
        for(const name of ['localStorage','sessionStorage']){
            try {
                const value=JSON.parse(root[name]?.getItem(STORAGE)||'{}');
                if(!value || typeof value!=='object' || Array.isArray(value))continue;
                for(const [key,task] of Object.entries(value))if(task && (!tasks[key] || Number(task.updatedAt||0)>=Number(tasks[key].updatedAt||0)))tasks[key]=task;
            }catch(_){}
        }
        return tasks;
    }
    function storeTasks(tasks){
        const value=JSON.stringify(tasks);
        for(const name of ['sessionStorage','localStorage']){try{root[name]?.setItem(STORAGE,value);}catch(_){}}
    }
    class Editor {
        constructor(adapter){
            this.adapter=adapter; this.states=new Map(); this.active=null; this.frame=null; this.openSerial=0;
            this.onEscape=e=>{ if(e.key==='Escape' && this.active){ e.stopPropagation(); this.close(); } };
            document.addEventListener('keydown',this.onEscape,true);
        }
        current(state){ return this.adapter.isCurrent(state.source); }
        remember(state){
            if(!state.requestId) return;
            try {
                const entries=storedTasks();
                const {source,polling,saving,...data}=state;
                entries[state.key]={...data,updatedAt:Date.now()};
                storeTasks(entries);
            } catch(_){}
        }
        forget(state){
            this.states.delete(state.key);
            try { const entries=storedTasks(); delete entries[state.key]; storeTasks(entries); } catch(_){}
        }
        refresh(state){ this.remember(state); this.adapter.stageChanged?.(state); if(this.active===state) this.render(); }
        async resume(resolveSource){
            const pending=[];
            for(const [key,saved] of Object.entries({...storedTasks(),...Object.fromEntries(this.states)})){
                if(!(saved?.requestId || saved?.taskId) || saved.saved || saved.status==='done')continue;
                const source=resolveSource(key);if(!source || !this.adapter.isCurrent(source))continue;
                const state=this.states.get(key)||{...saved,key};state.source=source;state.saveRecord||={};
                state.saveRecord.taskId||=state.requestId||state.taskId;
                state.saveRecord.nodeId||=`img_outpaint_${state.requestId||state.taskId}`;
                this.states.set(key,state);
                if(state.polling || state.saving || state.status==='failed'){this.refresh(state);continue;}
                state.status=state.result?'saving':'running';state.error='';this.refresh(state);
                pending.push(state.result?this.save(state):this.poll(state));
            }
            await Promise.allSettled(pending);
        }
        async open(source){
            this.close(); const serial=++this.openSerial;
            let state=this.states.get(source.key);
            if(!state){
                state=storedTasks()[source.key];
            }
            if(!state || state.status==='done'){
                const img=await readImage(this.adapter.imageUrl?.(source.url)||source.url);
                if(serial!==this.openSerial || !this.adapter.isCurrent(source)) return;
                state={key:source.key,status:'editing',naturalWidth:img.naturalWidth,naturalHeight:img.naturalHeight,
                    target:{x:0,y:0,w:img.naturalWidth,h:img.naturalHeight},image:{x:0,y:0,w:img.naturalWidth,h:img.naturalHeight},
                    preset:'通用',ratio:0,scale:1,error:'',requestId:'',taskId:'',saveRecord:{}};
            }
            state.source=source;
            state.saveRecord||={};
            if(BUSY.has(state.status) && !this.states.has(state.key)) state.status='recoverable';
            this.states.set(state.key,state); this.active=state;
            this.overlay=document.createElement('div'); this.overlay.className='canvas-outpaint-overlay';
            this.overlay.innerHTML='<div class="canvas-outpaint-target"><div class="canvas-outpaint-grid"></div></div><div class="canvas-outpaint-source"><img draggable="false" alt="扩图原图"></div><div class="canvas-outpaint-metadata"><span class="canvas-outpaint-name"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg><span></span></span><span class="canvas-outpaint-size"></span></div>';
            this.target=this.overlay.querySelector('.canvas-outpaint-target');
            this.sourceElement=this.overlay.querySelector('.canvas-outpaint-source');
            this.metadata=this.overlay.querySelector('.canvas-outpaint-metadata');
            const name=source.name || source.node?.name || '图片';
            this.metadata.querySelector('.canvas-outpaint-name > span').textContent=name.replace(/\.(png|jpe?g|webp|gif|avif|bmp)$/i,'');
            this.metadata.querySelector('.canvas-outpaint-name').setAttribute('data-workbench-tooltip',name);
            this.sourceElement.querySelector('img').src=this.adapter.imageUrl?.(source.url)||source.url;
            for(const h of ['nw','n','ne','e','se','s','sw','w']) this.handle(this.target,h,'target');
            for(const h of ['nw','ne','se','sw']) this.handle(this.sourceElement,h,'image');
            this.sourceElement.addEventListener('pointerdown',e=>{ if(!e.target.closest('[data-handle]')) this.drag(e,'move',''); });
            this.overlay.addEventListener('pointerdown',e=>e.stopPropagation());
            this.panel=document.createElement('section'); this.panel.className='canvas-outpaint-panel'; this.panel.setAttribute('role','dialog'); this.panel.setAttribute('aria-label','扩图');
            this.panel.addEventListener('pointerdown',e=>e.stopPropagation());
            this.panel.addEventListener('wheel',e=>e.stopPropagation());
            document.body.append(this.overlay,this.panel);
            this.render(); this.adapter.makeRoom?.(source,260);
            const tick=()=>{ if(!this.active) return; if(!this.current(this.active)){this.close();return;} this.sync();this.frame=requestAnimationFrame(tick); };
            this.frame=requestAnimationFrame(tick);
            if(state.status==='recoverable') this.poll(state);
            else if(state.status==='save_failed' && state.result) this.refresh(state);
        }
        close(){
            ++this.openSerial;
            const state=this.active;
            if(state){ if(this.presenting) this.adapter.closed?.(state.source); if(!state.requestId) this.forget(state); }
            this.presenting=false;
            this.active=null; this.overlay?.remove();this.panel?.remove();this.overlay=null;this.panel=null;
            if(this.frame!==null) cancelAnimationFrame(this.frame); this.frame=null;
        }
        handle(parent,handle,kind){
            const button=document.createElement('button'); button.type='button'; button.className=`canvas-outpaint-handle ${handle}`;
            button.dataset.handle=handle; button.setAttribute('aria-label',`${kind==='image'?'原图':'扩图范围'}${handle}`);
            button.addEventListener('pointerdown',e=>this.drag(e,kind,handle)); parent.appendChild(button);
        }
        drag(event,kind,handle){
            const state=this.active;
            if(!state || state.status!=='editing' || event.button!==0) return;
            event.preventDefault();event.stopPropagation();
            const rect=this.adapter.getRect(state.source), pixels=rect.width/state.naturalWidth;
            const start={...(kind==='target'?state.target:state.image)}, x=event.clientX,y=event.clientY;
            const element=event.currentTarget; element.setPointerCapture(event.pointerId);
            const move=e=>{
                if(this.active!==state) return;
                const dx=(e.clientX-x)/pixels,dy=(e.clientY-y)/pixels;
                if(kind==='target') resizeTarget(state,handle,dx,dy,start);
                else if(kind==='image') resizeImage(state,handle,dx,dy,start);
                else moveImage(state,dx,dy,start);
                state.error=''; this.sync();this.updateControls();
            };
            const end=()=>{ element.removeEventListener('pointermove',move);element.removeEventListener('pointerup',end);element.removeEventListener('pointercancel',end);this.render(); };
            element.addEventListener('pointermove',move); element.addEventListener('pointerup',end); element.addEventListener('pointercancel',end);
        }
        render(){
            const s=this.active;if(!s||!this.panel)return;
            const editing=s.status==='editing';
            if(editing && !this.presenting){this.adapter.opened?.(s.source);this.presenting=true;}
            if(!editing && this.presenting){this.adapter.closed?.(s.source);this.presenting=false;}
            this.overlay.hidden=!editing;
            this.panel.hidden=BUSY.has(s.status)||s.status==='done';
            const rows=RATIOS[s.preset]||RATIOS['通用'];
            const label=s.status==='recoverable'?'查询任务':s.status==='save_failed'?'重试保存':s.status==='failed'?'返回修改':'生成';
            this.panel.innerHTML=`<header><h2>扩图</h2></header><div class="canvas-outpaint-scroll"><label class="canvas-outpaint-field">缩放比例<select data-scale aria-label="缩放比例" ${editing?'':'disabled'}>${scaleChoices(s).map(choice=>`<option value="${choice.value}" ${String(s.scale)===String(choice.value)?'selected':''} ${choice.disabled?'disabled':''} data-workbench-tooltip="${escape(choice.tooltip)}">${choice.value}x</option>`).join('')}</select></label><label class="canvas-outpaint-presets">预设<select data-preset aria-label="预设" ${editing?'':'disabled'}>${Object.keys(RATIOS).map(v=>`<option ${s.preset===v?'selected':''}>${v}</option>`).join('')}</select></label><div class="canvas-outpaint-ratios">${rows.map(([label,ratio])=>`<button type="button" data-ratio="${ratio}" class="${s.ratio===ratio?'active':''}" ${editing?'':'disabled'}><span class="canvas-outpaint-check">${s.ratio===ratio?'✓':''}</span><i style="--ratio:${ratio||s.naturalWidth/s.naturalHeight}"></i><span>${label}</span></button>`).join('')}</div><div class="canvas-outpaint-custom" ${s.scale==='custom'?'':'hidden'}><label>宽<input type="number" min="64" max="4096" step="1" data-width aria-label="扩图宽度" value="${Math.round(s.target.w)}"></label><span>×</span><label>高<input type="number" min="64" max="4096" step="1" data-height aria-label="扩图高度" value="${Math.round(s.target.h)}"></label></div></div><p class="canvas-outpaint-error" role="status"></p><footer><button type="button" data-cancel>取消</button><button type="button" data-generate>${label}</button></footer>`;
            this.panel.querySelector('[data-cancel]').onclick=()=>this.close();
            this.panel.querySelector('[data-generate]').onclick=()=>this.generate();
            this.panel.querySelector('[data-scale]').onchange=e=>{
                const choice=scaleChoices(s).find(item=>item.value===Number(e.target.value));
                if(choice && !choice.disabled) setPreset(s,s.ratio==='custom'?s.target.w/s.target.h:s.ratio,choice.value);
                this.render();
            };
            this.panel.querySelector('[data-preset]').onchange=e=>{s.preset=e.target.value;this.render();};
            this.panel.querySelectorAll('[data-ratio]').forEach(b=>b.onclick=()=>{setPreset(s,Number(b.dataset.ratio));this.render();});
            for(const name of ['width','height']) this.panel.querySelector(`[data-${name}]`).onchange=()=>{
                setTargetSize(s,Number(this.panel.querySelector('[data-width]').value),Number(this.panel.querySelector('[data-height]').value));s.ratio='custom';this.render();
            };
            this.updateControls();this.sync();
        }
        updateControls(){
            const s=this.active;if(!s||!this.panel)return;
            const scale=this.panel.querySelector('[data-scale]');
            if(scale){
                for(const choice of scaleChoices(s)){
                    const option=[...scale.options].find(item=>item.value===String(choice.value));
                    if(option){option.disabled=choice.disabled;option.setAttribute('data-workbench-tooltip',choice.tooltip);}
                }
                scale.dataset.displayLabel=scaleLabel(s);
                scale.value=s.scale==='custom'?'':String(s.scale);
                // The workbench replaces native selects with buttons; input synchronizes their labels.
                scale.dispatchEvent(new Event('input',{bubbles:true}));
            }
            const custom=this.panel.querySelector('.canvas-outpaint-custom');
            if(custom) custom.hidden=s.scale!=='custom';
            for(const [field,value] of [['width',s.target.w],['height',s.target.h]]){
                const input=this.panel.querySelector(`[data-${field}]`);
                if(input && document.activeElement!==input) input.value=Math.round(value);
            }
            this.panel.querySelectorAll('[data-ratio]').forEach(button=>{
                const active=Number(button.dataset.ratio)===s.ratio;
                button.classList.toggle('active',active);
                button.querySelector('.canvas-outpaint-check').textContent=active?'✓':'';
            });
            const error=s.error || (s.status==='editing'?invalidGeometry(s):'');
            const message=this.panel.querySelector('.canvas-outpaint-error');message.textContent=error;message.hidden=!error;
            this.panel.querySelector('[data-generate]').disabled=s.status==='editing'?!canGenerate(s):BUSY.has(s.status);
        }
        sync(){
            const s=this.active;if(!s||!this.overlay||!this.panel)return;
            const base=this.adapter.getRect(s.source);if(!base)return;
            const pixel=base.width/s.naturalWidth;
            const rect=r=>({left:base.left+r.x*pixel,top:base.top+r.y*pixel,width:r.w*pixel,height:r.h*pixel});
            const f=rect(s.target),i=rect(s.image);
            for(const [el,r] of [[this.target,f],[this.sourceElement,i]]) Object.assign(el.style,{left:`${r.left}px`,top:`${r.top}px`,width:`${r.width}px`,height:`${r.height}px`});
            Object.assign(this.metadata.style,{left:`${i.left}px`,top:`${i.top-24}px`,width:`${f.width}px`});
            this.metadata.querySelector('.canvas-outpaint-size').textContent=`${Math.round(s.target.w)} × ${Math.round(s.target.h)}`;
            const margin=12, panelWidth=240, left=Math.min(window.innerWidth-panelWidth-margin,Math.max(margin,f.left+f.width+8));
            Object.assign(this.panel.style,{left:`${left}px`,top:`${Math.max(margin,Math.min(f.top,window.innerHeight-120))}px`,maxHeight:`${Math.max(108,window.innerHeight-Math.max(margin,f.top)-margin)}px`});
        }
        async generate(){
            const s=this.active;if(!s||!this.current(s))return;
            if(s.status==='recoverable'){await this.poll(s);return;}
            if(s.status==='save_failed'){await this.save(s);return;}
            if(s.status==='failed'){s.status='editing';s.requestId='';s.taskId='';s.error='';s.saveRecord={};this.forget(s);this.states.set(s.key,s);this.refresh(s);return;}
            if(!canGenerate(s))return;
            s.requestId=root.crypto?.randomUUID?.()||`outpaint_${Date.now()}_${Math.random().toString(36).slice(2)}`;
            s.saveRecord={nodeId:`img_outpaint_${s.requestId}`,taskId:s.requestId};
            const draft=geometry(s);s.width=draft.width;s.height=draft.height;
            s.status='submitting';s.error='';this.refresh(s);
            try {
                const task=await this.adapter.submit(s.source,{...draft,clientRequestId:s.requestId});
                s.taskId=task.task_id||task.id;s.status='running';this.refresh(s);await this.poll(s);
            } catch(e){s.status=e.definitive?'failed':'recoverable';s.error=e.definitive?e.message:'提交结果暂时无法确认，请查询原任务，避免重复生成。';this.refresh(s);}
        }
        async poll(s){
            if(s.polling || s.saving || s.saved || !this.current(s))return;s.polling=true;
            try {
                const until=Date.now()+190000;
                do {
                    if(!this.current(s)){s.status='recoverable';this.refresh(s);return;}
                    const task=await this.adapter.query(s.taskId,s.requestId);
                    s.taskId=task.id||task.task_id||s.taskId;
                    if(!this.current(s)){s.status='recoverable';this.refresh(s);return;}
                    if(task.status==='succeeded'){s.result=task.result;await this.save(s);return;}
                    if(task.status==='failed'){s.status='failed';s.error=task.error||'扩图未完成，请返回修改后重试。';this.refresh(s);return;}
                    if(['submission_unknown','interrupted'].includes(task.status)){s.status='recoverable';s.error=task.error||'无法确认原任务状态，请保留任务并核对服务记录。';this.refresh(s);return;}
                    s.status='running';s.error='';this.refresh(s);
                    await new Promise(resolve=>setTimeout(resolve,1500));
                } while(Date.now()<until);
                throw new Error('任务仍未返回，请稍后查询原任务。');
            } catch(e){s.status='recoverable';s.error=e.message||'网络中断，请查询原任务。';this.refresh(s);}
            finally{s.polling=false;}
        }
        async save(s){
            if(s.saving || s.saved)return;
            if(!s.result?.file?.url){s.status='recoverable';s.error='扩图结果尚未就绪，请查询原任务。';this.refresh(s);return;}
            if(!this.current(s)){s.status='save_failed';s.error='结果已保留，请回到来源画布重试保存。';this.refresh(s);return;}
            s.saving=true;s.status='saving';s.saveRecord||={};s.saveRecord.taskId||=s.requestId||s.taskId;s.saveRecord.nodeId||=`img_outpaint_${s.requestId||s.taskId}`;this.refresh(s);
            try {await this.adapter.save(s.source,s.result.file,s.result.width,s.result.height,s.saveRecord,()=>this.remember(s));s.status='done';s.saved=true;this.refresh(s);this.forget(s);if(this.active===s)this.close();}
            catch(e){s.status='save_failed';s.error=e.message||'结果已生成，请重试保存。';this.refresh(s);}
            finally{s.saving=false;}
        }
    }
    const api={Editor,RATIOS,geometry,invalidGeometry,canGenerate,setTargetSize,setPreset,scaleChoices,scaleLabel,moveImage,resizeImage,resizeTarget};
    if(typeof module!=='undefined'&&module.exports)module.exports=api;
    root.CanvasOutpaint=api;
})(typeof window!=='undefined'?window:globalThis);
