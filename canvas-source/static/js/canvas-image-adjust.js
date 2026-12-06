(function(root){
    'use strict';
    const pixels=root.CanvasImageAdjustPixels;
    const scriptUrl=typeof document !== 'undefined' ? document.currentScript?.src : '';
    const groups=[['light','光线','sun'],['color','颜色','palette'],['detail','细节','scan-line'],['effects','效果','sparkles']];
    function placement(rect,width,height,viewportWidth,viewportHeight){
        return {left:Math.max(8,Math.min(rect.right+8,viewportWidth-width-8)),
            top:Math.max(8,Math.min(rect.top,viewportHeight-height-8))};
    }
    function sameParameters(first,second){
        const a=pixels.normalize(first),b=pixels.normalize(second);
        return pixels.controls.every(control => a[control.key]===b[control.key]);
    }
    function hasEdits(state){
        return Boolean(state.saveRecord) || !sameParameters(state.parameters,state.baseline)
            || !sameParameters(state.parameters,state.source?.parameters || state.baseline);
    }
    function readImage(url,signal){
        return new Promise((resolve,reject) => {
            const image=new Image(); image.crossOrigin='anonymous';
            const cleanup=() => { image.onload=image.onerror=null; signal.removeEventListener('abort',abort); };
            const abort=() => { cleanup(); image.src=''; reject(new Error('调整已关闭')); };
            image.onload=() => { cleanup(); resolve(image); };
            image.onerror=() => { cleanup(); reject(new Error('无法读取图片，请检查素材后重试')); };
            signal.addEventListener('abort',abort,{once:true});
            if(signal.aborted){ abort(); return; }
            image.src=url;
        });
    }
    class WorkerClient {
        constructor(url){
            this.pending=new Map(); this.sequence=0; this.worker=new Worker(url);
            this.worker.onmessage=({data}) => {
                const task=this.pending.get(data.id); if(!task) return;
                this.pending.delete(data.id);
                if(data.error) task.reject(new Error(data.error)); else task.resolve(data);
            };
            this.worker.onerror=() => { this.dead=true; this.fail(new Error('本地图片处理器加载失败，请刷新页面重试')); };
        }
        send(message,transfer=[]){
            if(this.dead) return Promise.reject(new Error('本地图片处理器不可用，请关闭后重新打开调整'));
            const id=++this.sequence;
            return new Promise((resolve,reject) => {
                this.pending.set(id,{resolve,reject});
                try { this.worker.postMessage({...message,id},transfer); }
                catch(error){ this.pending.delete(id); reject(error); }
            });
        }
        fail(error){ this.pending.forEach(task => task.reject(error)); this.pending.clear(); }
        destroy(){ this.dead=true; this.fail(new Error('调整已关闭')); this.worker.terminate(); }
    }
    class Editor {
        constructor(host){
            this.host=host; this.active=null; this.frame=0; this.timer=0;
            this.keydown=event => {
                if(event.key==='Escape' && this.active){ event.preventDefault(); event.stopPropagation(); void this.close({save:true}); }
            };
            document.addEventListener('keydown',this.keydown,true);
            this.pointerdown=event => {
                this.blankDown=this.active && event.button===0 && this.host.isBlankTarget?.(event.target)
                    ? {state:this.active,x:event.clientX,y:event.clientY} : null;
            };
            this.blankClick=event => {
                const down=this.blankDown; this.blankDown=null;
                if(down?.state===this.active && event.button===0 && this.host.isBlankTarget?.(event.target)
                    && Math.hypot(event.clientX-down.x,event.clientY-down.y)<=4) void this.close({save:true});
            };
            document.addEventListener('pointerdown',this.pointerdown,true);
            document.addEventListener('click',this.blankClick,true);
        }
        current(state){ return this.active===state && this.host.isCurrent(state.source); }
        async open(source){
            if(this.active?.source.key===source.key) return;
            if(this.active){
                if(!await this.close({save:true})) return;
                // Another open may have won while saving the previous image.
                if(this.active) return;
            }
            if(!this.host.isCurrent(source)) return;
            const baseline=pixels.normalize(source.parameters);
            const state={source,baseline,parameters:{...baseline},status:'loading',revision:0,rendering:false,comparing:false,loadController:new AbortController()};
            this.active=state; this.mount(); this.host.opened?.(source); this.position();
            const tick=() => {
                if(this.active!==state) return;
                if(!this.host.isCurrent(source)){
                    this.host.error?.('来源图片或画布已变化，调整未保存'); this.cancel(); return;
                }
                this.position(); this.frame=requestAnimationFrame(tick);
            };
            this.frame=requestAnimationFrame(tick);
            try {
                const originalUrl=source.original?.url || source.url;
                state.image=await readImage(this.host.imageUrl ? this.host.imageUrl(originalUrl) : originalUrl,state.loadController.signal);
                if(!this.current(state)) return;
                state.width=state.image.naturalWidth; state.height=state.image.naturalHeight;
                if(!state.width || !state.height || state.width*state.height>33554432) throw new Error('暂支持 3200 万像素以内的图片，请先缩小图片');
                const scale=Math.min(1,1280/Math.max(state.width,state.height));
                this.preview.width=Math.max(1,Math.round(state.width*scale)); this.preview.height=Math.max(1,Math.round(state.height*scale));
                const context=this.preview.getContext('2d',{willReadFrequently:true});
                context.drawImage(state.image,0,0,this.preview.width,this.preview.height);
                state.image.className='canvas-image-adjust-original'; state.image.hidden=true;
                state.image.setAttribute('aria-label','调整前原图');
                this.overlay.insertBefore(state.image,this.preview);
                const image=context.getImageData(0,0,this.preview.width,this.preview.height);
                const url=new URL('canvas-image-adjust-worker.js',scriptUrl || window.location.href);
                url.search=new URL(scriptUrl || window.location.href).search;
                this.client=new WorkerClient(this.host.workerUrl || url.href);
                await this.client.send({type:'init',width:image.width,height:image.height,buffer:image.data.buffer},[image.data.buffer]);
                if(!this.current(state)) return;
                state.status='editing'; this.updateControls();
                if(pixels.changed(state.parameters)) await this.renderPreview();
                else { this.preview.style.visibility=''; this.host.previewChanged?.(source,true); this.setStatus(''); }
            } catch(error){ if(this.active===state){ state.status='error'; this.setStatus(error.message,true); this.updateControls(); } }
        }
        mount(){
            this.navigation=null;
            const panel=this.panel=document.createElement('section'); panel.className='canvas-image-adjust-panel';
            panel.setAttribute('role','dialog'); panel.setAttribute('aria-label','调整图片');
            panel.innerHTML=`<header><strong>调整</strong><div class="canvas-image-adjust-actions">
                <button type="button" data-adjust-action="reset" aria-label="重置调整" title="重置"><i data-lucide="rotate-ccw"></i></button>
                <button type="button" data-adjust-action="auto" aria-label="自动调整" title="自动调整"><i data-lucide="wand-sparkles"></i></button>
                <button type="button" data-adjust-action="close" aria-label="关闭调整" title="关闭"><i data-lucide="x"></i></button>
                </div></header><nav aria-label="调整类别">${groups.map(([key,label,icon]) => `<button type="button" data-adjust-group="${key}" aria-label="${label}" title="${label}" aria-pressed="${key==='light'}">${root.CanvasImageAdjustIcons?.[label] || `<i data-lucide="${icon}"></i>`}</button>`).join('')}</nav>
                <div class="canvas-image-adjust-controls">${groups.map(([group]) => `<section data-adjust-section="${group}">${pixels.controls.filter(c => c.group===group).map(c => `<label class="canvas-image-adjust-control"><span>${c.label}<output data-adjust-value="${c.key}">0</output></span><input type="range" min="${c.min}" max="${c.max}" step="1" value="0" data-adjust-key="${c.key}" aria-label="${c.label}"></label>`).join('')}</section>`).join('')}</div>
                <p class="canvas-image-adjust-status" role="status">正在读取图片…</p>`;
            panel.addEventListener('pointerdown',event => event.stopPropagation());
            panel.addEventListener('wheel',event => event.stopPropagation());
            panel.addEventListener('input',event => {
                const key=event.target.dataset.adjustKey, state=this.active;
                if(!key || state?.status!=='editing') return;
                state.parameters[key]=Number(event.target.value); state.revision++; delete state.saveRecord;
                this.setControlValue(key,event.target.value);
                this.queuePreview();
            });
            panel.addEventListener('click',event => {
                const button=event.target.closest('button'); if(!button || button.disabled) return;
                const action=button.dataset.adjustAction;
                if(action==='close') void this.close({save:true});
                if(action==='reset') this.reset();
                if(action==='auto') void this.auto();
                const group=button.dataset.adjustGroup;
                if(group) this.navigateGroup(group);
            });
            panel.querySelector('.canvas-image-adjust-controls').addEventListener('scroll',event => this.syncGroup(event.currentTarget));
            const overlay=this.overlay=document.createElement('div'); overlay.className='canvas-image-adjust-overlay';
            this.preview=document.createElement('canvas'); this.preview.style.visibility='hidden'; this.preview.setAttribute('aria-label','调整效果预览'); overlay.appendChild(this.preview);
            const compare=this.compare=document.createElement('button'); compare.type='button';
            compare.className='canvas-image-adjust-compare'; compare.setAttribute('aria-label','按住查看原图'); compare.title='按住查看原图';
            compare.innerHTML='<i data-lucide="columns-2"></i>'; overlay.appendChild(compare);
            const comparison=active => this.compareOriginal(active);
            compare.addEventListener('pointerdown',event => { event.preventDefault(); event.stopPropagation(); compare.setPointerCapture(event.pointerId); comparison(true); });
            ['pointerup','pointercancel','lostpointercapture','blur'].forEach(name => compare.addEventListener(name,() => comparison(false)));
            compare.addEventListener('keydown',event => { if(event.key===' ' || event.key==='Enter'){ event.preventDefault(); comparison(true); } });
            compare.addEventListener('keyup',() => comparison(false));
            document.body.append(overlay,panel); root.lucide?.createIcons?.({root:panel}); root.lucide?.createIcons?.({root:overlay});
            this.updateControls();
        }
        compareOriginal(active){
            const state=this.active; if(!state?.image) return;
            state.comparing=active; state.image.hidden=!active;
            this.preview.style.visibility=active ? 'hidden' : '';
            this.compare.setAttribute('aria-pressed',String(active));
            // The underlying canvas node can already contain a saved adjustment.
            this.host.previewChanged?.(state.source,true);
        }
        navigateGroup(group){
            const list=this.panel.querySelector('.canvas-image-adjust-controls'), target=this.panel.querySelector(`[data-adjust-section="${group}"]`);
            // Sections are positioned relative to the scrolling list itself.
            const top=Math.max(0,Math.min(target.offsetTop,list.scrollHeight-list.clientHeight));
            this.navigation={group,top};
            list.scrollTo({top,behavior:'instant'}); this.selectGroup(group);
        }
        syncGroup(list){
            // The last sections may share the same clamped scroll position.
            if(this.navigation && Math.abs(list.scrollTop-this.navigation.top)<=1){ this.selectGroup(this.navigation.group); return; }
            this.navigation=null;
            const sections=[...list.querySelectorAll('[data-adjust-section]')];
            const visible=list.scrollTop+list.clientHeight>=list.scrollHeight-1 ? sections[sections.length-1]
                : sections.find(section => section.offsetTop+section.offsetHeight>list.scrollTop+8);
            if(visible) this.selectGroup(visible.dataset.adjustSection);
        }
        setControlValue(key,value){
            const output=this.panel.querySelector(`[data-adjust-value="${key}"]`);
            output.textContent=String(value); output.setAttribute('aria-label',String(value));
        }
        selectGroup(group){ this.panel?.querySelectorAll('[data-adjust-group]').forEach(button => button.setAttribute('aria-pressed',String(button.dataset.adjustGroup===group))); }
        position(){
            if(!this.panel || !this.active) return;
            const rect=this.host.getRect(this.active.source);
            if(!rect || rect.width<=0 || rect.height<=0){ this.panel.hidden=true; this.overlay.hidden=true; return; }
            this.panel.hidden=false; this.overlay.hidden=false;
            const placed=placement(rect,this.panel.offsetWidth,this.panel.offsetHeight,window.innerWidth,window.innerHeight);
            Object.assign(this.panel.style,{left:`${placed.left}px`,top:`${placed.top}px`});
            Object.assign(this.overlay.style,{left:`${rect.left}px`,top:`${rect.top}px`,width:`${rect.width}px`,height:`${rect.height}px`});
            this.overlay.style.setProperty('--canvas-image-adjust-clip',rect.clipPath || `inset(0 round ${rect.radius || '0px'})`);
        }
        updateControls(){
            const state=this.active; if(!state || !this.panel) return;
            this.panel.querySelectorAll('input[data-adjust-key]').forEach(input => {
                input.value=state.parameters[input.dataset.adjustKey]; input.disabled=state.status!=='editing';
                this.setControlValue(input.dataset.adjustKey,input.value);
            });
            this.panel.querySelectorAll('[data-adjust-action]').forEach(button => {
                button.disabled=button.dataset.adjustAction==='close' ? state.status==='saving' : state.status!=='editing';
            });
            this.compare.disabled=state.status!=='editing';
        }
        setStatus(message,error=false){
            if(!this.panel) return;
            const status=this.panel.querySelector('.canvas-image-adjust-status'); status.textContent=message;
            status.classList.toggle('is-error',error); status.hidden=!message;
        }
        queuePreview(){ clearTimeout(this.timer); this.timer=setTimeout(() => void this.renderPreview(),45); }
        async renderPreview(){
            const state=this.active; if(!state || state.status!=='editing' || state.rendering) return;
            const revision=state.revision; state.rendering=true;
            try {
                const result=await this.client.send({type:'preview',parameters:{...state.parameters}});
                if(this.current(state) && state.status==='editing' && state.revision===revision){
                    this.preview.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(result.buffer),result.width,result.height),0,0);
                    this.preview.style.visibility=state.comparing ? 'hidden' : '';
                    this.host.previewChanged?.(state.source,true);
                    this.setStatus('');
                }
            } catch(error){ if(this.current(state)) this.setStatus(error.message,true); }
            finally {
                state.rendering=false;
                if(this.current(state) && state.status==='editing' && state.revision!==revision) void this.renderPreview();
            }
        }
        reset(){
            const state=this.active; if(state?.status!=='editing') return;
            state.parameters=pixels.normalize(); state.revision++; delete state.saveRecord; this.updateControls(); this.queuePreview();
        }
        async auto(){
            const state=this.active; if(state?.status!=='editing') return;
            const revision=state.revision;
            try {
                const result=await this.client.send({type:'auto'});
                if(!this.current(state) || state.status!=='editing' || state.revision!==revision) return;
                state.parameters=result.parameters; state.revision++; delete state.saveRecord; this.updateControls(); this.queuePreview();
            } catch(error){ if(this.current(state)) this.setStatus(error.message,true); }
        }
        async close({save=true}={}){
            const state=this.active; if(!state) return true;
            if(state.status==='saving') return false;
            if(!save || !hasEdits(state)){ this.cancel(); return true; }
            if(!this.current(state) || !state.image){ this.setStatus('来源图片已变化，未保存调整',true); return false; }
            state.status='saving'; state.revision++; clearTimeout(this.timer); this.updateControls(); this.setStatus('正在保存调整…');
            let canvas;
            try {
                if(!pixels.changed(state.parameters)){
                    await this.host.save(state.source,null,state.width,state.height,{...state.parameters},state.saveRecord ||= {});
                    if(this.active===state) this.cancel(); return true;
                }
                canvas=document.createElement('canvas'); canvas.width=state.width; canvas.height=state.height;
                let context=canvas.getContext('2d',{willReadFrequently:true}); context.drawImage(state.image,0,0);
                const image=context.getImageData(0,0,state.width,state.height);
                canvas.width=canvas.height=1;
                const result=await this.client.send({type:'export',parameters:{...state.parameters},width:state.width,height:state.height,buffer:image.data.buffer},[image.data.buffer]);
                if(!this.current(state)) throw new Error('来源图片或画布已变化，未保存调整');
                canvas.width=result.width; canvas.height=result.height; context=canvas.getContext('2d');
                context.putImageData(new ImageData(new Uint8ClampedArray(result.buffer),result.width,result.height),0,0);
                const blob=await new Promise((resolve,reject) => canvas.toBlob(file => file ? resolve(file) : reject(new Error('无法生成调整结果')),'image/png'));
                if(!this.current(state)) throw new Error('来源图片或画布已变化，未保存调整');
                await this.host.save(state.source,blob,state.width,state.height,{...state.parameters},state.saveRecord ||= {});
                if(this.active===state) this.cancel(); return true;
            } catch(error){
                if(this.active===state){ state.status='editing'; this.updateControls(); this.setStatus(`${error.message}，请重试`,true); }
                return false;
            } finally { if(canvas) canvas.width=canvas.height=1; }
        }
        cancel(){
            const state=this.active; this.active=null; this.blankDown=null; clearTimeout(this.timer); cancelAnimationFrame(this.frame);
            this.client?.destroy(); this.client=null; this.panel?.remove(); this.overlay?.remove();
            if(this.preview) this.preview.width=this.preview.height=1;
            this.panel=this.overlay=this.preview=this.compare=null;
            if(state){
                state.loadController?.abort();
                if(state.image) state.image.src='';
                state.image=null; this.host.previewChanged?.(state.source,false); this.host.closed?.(state.source);
            }
        }
        destroy(){
            this.cancel(); document.removeEventListener('keydown',this.keydown,true);
            document.removeEventListener('pointerdown',this.pointerdown,true); document.removeEventListener('click',this.blankClick,true);
        }
    }
    root.CanvasImageAdjust={Editor,WorkerClient,placement,sameParameters,hasEdits};
})(typeof window !== 'undefined' ? window : globalThis);
