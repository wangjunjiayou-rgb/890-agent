(function(root){
    'use strict';
    const geometry=root.CanvasCropGeometry||(typeof require==='function'?require('./canvas-crop-geometry.js'):null);
    const RATIOS=[['原始比例',0],['1:1',1],['3:4',3/4],['2:3',2/3],['9:16',9/16],['4:3',4/3],['3:2',3/2],['16:9',16/9],['4:5',4/5],['5:4',5/4]];
    const HANDLES=['nw','n','ne','e','se','s','sw','w'];
    function panelPlacement(rect,width,height,viewportWidth,viewportHeight){
        return {left:Math.max(8,Math.min(rect.right+8,viewportWidth-width-8)),
            top:Math.max(8,Math.min(rect.top,viewportHeight-height-8))};
    }
    function readImage(url,signal){
        return new Promise((resolve,reject)=>{
            const image=new Image();image.crossOrigin='anonymous';
            const clear=()=>{image.onload=image.onerror=null;signal.removeEventListener('abort',abort);};
            const abort=()=>{clear();image.src='';reject(new Error('裁剪已取消'));};
            image.onload=()=>{clear();resolve(image);};
            image.onerror=()=>{clear();reject(new Error('无法读取原图，请检查素材后重试'));};
            signal.addEventListener('abort',abort,{once:true});
            if(signal.aborted){abort();return;}
            image.src=url;
        });
    }
    class Editor {
        constructor(host){
            this.host=host;this.active=null;this.frame=null;
            this.keydown=event=>{
                if(event.key==='Escape'&&this.active){event.preventDefault();event.stopImmediatePropagation();this.cancel();}
            };
            this.pointerdown=event=>{
                this.blankDown=this.active&&event.button===0&&this.host.isBlankTarget?.(event.target)
                    ?{state:this.active,x:event.clientX,y:event.clientY}:null;
            };
            this.blankClick=event=>{
                const down=this.blankDown;this.blankDown=null;
                if(down?.state===this.active&&event.button===0&&this.host.isBlankTarget?.(event.target)
                    &&Math.hypot(event.clientX-down.x,event.clientY-down.y)<=4)this.cancel();
            };
            document.addEventListener('keydown',this.keydown,true);
            document.addEventListener('pointerdown',this.pointerdown,true);
            document.addEventListener('click',this.blankClick,true);
        }
        current(state){return this.active===state&&this.host.isCurrent(state.source);}
        async open(source){
            if(this.active?.source.key===source.key&&this.current(this.active))return;
            this.close();
            if(!this.host.isCurrent(source))return;
            const state={source,status:'loading',ratio:0,preset:null,error:'',record:{},controller:new AbortController()};
            this.active=state;
            try{
                state.image=await readImage(this.host.imageUrl?.(source.url)||source.url,state.controller.signal);
                if(!this.current(state)){if(this.active===state)this.close();return;}
                state.bounds={width:state.image.naturalWidth,height:state.image.naturalHeight};
                state.rect=geometry.full(state.bounds);state.status='editing';
                this.mount();this.host.opened?.(source);state.presenting=true;
                this.host.makeRoom?.(source,280);this.sync();
                const tick=()=>{
                    if(this.active!==state)return;
                    if(!this.host.isCurrent(source)){this.close();return;}
                    this.sync();this.frame=requestAnimationFrame(tick);
                };
                this.frame=requestAnimationFrame(tick);
            }catch(error){if(this.active===state){this.close();this.host.error?.(error.message);}}
        }
        mount(){
            const state=this.active;
            this.overlay=document.createElement('div');this.overlay.className='canvas-crop-overlay';
            this.overlay.innerHTML='<div class="canvas-crop-surface"><img draggable="false" alt="裁剪原图"><div data-shade="top"></div><div data-shade="bottom"></div><div data-shade="left"></div><div data-shade="right"></div></div><div class="canvas-crop-frame"><div class="canvas-crop-grid"></div></div>';
            this.overlay.querySelector('img').src=state.image.src;
            this.selection=this.overlay.querySelector('.canvas-crop-frame');
            this.selection.addEventListener('pointerdown',event=>{
                if(!event.target.closest('[data-crop-handle]'))this.drag(event,'move');
            });
            for(const handle of HANDLES){
                const button=document.createElement('button');button.type='button';button.className=`canvas-crop-handle ${handle}`;
                button.dataset.cropHandle=handle;button.setAttribute('aria-label',`裁剪${handle}`);
                button.addEventListener('pointerdown',event=>this.drag(event,handle));this.selection.appendChild(button);
            }
            this.panel=document.createElement('section');this.panel.className='canvas-crop-panel';
            this.panel.setAttribute('role','dialog');this.panel.setAttribute('aria-label','裁剪');
            this.panel.innerHTML=`<header><h2>裁剪</h2></header><div class="canvas-crop-dimensions"><label><span>W</span><input type="number" min="1" step="1" data-crop-width aria-label="裁剪宽度"></label><button type="button" data-crop-lock aria-label="锁定比例" title="锁定比例" aria-pressed="false"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M9 10V7a3 3 0 0 1 6 0v3M9 14v3a3 3 0 0 0 6 0v-3M12 9v6"/></svg></button><label><span>H</span><input type="number" min="1" step="1" data-crop-height aria-label="裁剪高度"></label></div><div class="canvas-crop-presets"><p>预设</p><div class="canvas-crop-ratios">${RATIOS.map(([label,ratio],index)=>`<button type="button" data-crop-preset="${index}"><span class="canvas-crop-check"></span><i style="--ratio:${ratio||state.bounds.width/state.bounds.height}"></i><span>${label}</span></button>`).join('')}</div></div><p class="canvas-crop-error" role="status" hidden></p><footer><button type="button" data-crop-cancel>取消</button><button type="button" data-crop-complete>完成</button></footer>`;
            for(const element of [this.overlay,this.panel]){
                for(const name of ['pointerdown','mousedown','click','dblclick'])element.addEventListener(name,event=>event.stopPropagation());
            }
            this.panel.addEventListener('wheel',event=>event.stopPropagation());
            this.panel.querySelector('[data-crop-cancel]').onclick=()=>this.cancel();
            this.panel.querySelector('[data-crop-complete]').onclick=()=>this.complete();
            this.panel.querySelector('[data-crop-lock]').onclick=()=>this.toggleLock();
            for(const field of ['width','height']){
                const input=this.panel.querySelector(`[data-crop-${field}]`);
                input.onchange=()=>this.setDimension(field,input.value);
                input.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();this.setDimension(field,input.value);input.blur();}};
            }
            this.panel.querySelectorAll('[data-crop-preset]').forEach(button=>{
                button.onclick=()=>this.setPreset(Number(button.dataset.cropPreset));
            });
            document.body.append(this.overlay,this.panel);this.updateControls();
        }
        edit(rect){
            const state=this.active;if(!state||state.status!=='editing')return;
            state.rect=rect;if(!state.ratio)state.preset=null;state.error='';state.record={};this.sync();this.updateControls();
        }
        setDimension(field,value){
            const state=this.active;if(!state||state.status!=='editing')return;
            this.edit(geometry.setDimension(state.rect,field,value,state.bounds,state.ratio));
        }
        toggleLock(){
            const state=this.active;if(!state||state.status!=='editing')return;
            state.ratio=state.ratio?0:state.rect.width/state.rect.height;
            if(!state.ratio)state.preset=null;this.updateControls();
        }
        setPreset(index){
            const state=this.active,item=RATIOS[index];if(!state||state.status!=='editing'||!item)return;
            state.ratio=item[1]||state.bounds.width/state.bounds.height;
            this.edit(geometry.preset(state.bounds,item[1]));state.preset=index;this.updateControls();
        }
        drag(event,handle){
            const state=this.active;if(!state||state.status!=='editing'||event.button!==0)return;
            const rect=this.host.getRect(state.source);if(!rect?.width||!rect?.height)return;
            event.preventDefault();event.stopPropagation();
            this.cancelDrag?.();
            const start={...state.rect},element=event.currentTarget;
            const initial={x:(event.clientX-rect.left)*state.bounds.width/rect.width,y:(event.clientY-rect.top)*state.bounds.height/rect.height};
            element.setPointerCapture(event.pointerId);
            const move=next=>{
                if(!this.current(state))return;
                const live=this.host.getRect(state.source);if(!live?.width||!live?.height)return;
                const dx=(next.clientX-live.left)*state.bounds.width/live.width-initial.x;
                const dy=(next.clientY-live.top)*state.bounds.height/live.height-initial.y;
                this.edit(handle==='move'?geometry.move(start,dx,dy,state.bounds)
                    :geometry.resize(start,handle,dx,dy,state.bounds,{ratio:state.ratio,shift:next.shiftKey}));
            };
            const cleanup=()=>{
                element.removeEventListener('pointermove',move);element.removeEventListener('pointerup',end);
                element.removeEventListener('pointercancel',cancel);element.removeEventListener('lostpointercapture',cancel);
                if(element.hasPointerCapture?.(event.pointerId))element.releasePointerCapture(event.pointerId);
                this.cancelDrag=null;
            };
            const end=next=>{move(next);cleanup();};
            const cancel=()=>{if(this.active===state)this.edit(start);cleanup();};
            this.cancelDrag=cancel;
            element.addEventListener('pointermove',move);element.addEventListener('pointerup',end);
            element.addEventListener('pointercancel',cancel);element.addEventListener('lostpointercapture',cancel);
        }
        updateControls(){
            const state=this.active;if(!state||!this.panel)return;
            const editing=state.status==='editing',busy=state.status==='saving';
            this.panel.querySelectorAll('input,[data-crop-preset],[data-crop-lock]').forEach(control=>control.disabled=!editing);
            for(const field of ['width','height'])this.panel.querySelector(`[data-crop-${field}]`).value=state.rect[field];
            const lock=this.panel.querySelector('[data-crop-lock]');lock.setAttribute('aria-pressed',String(Boolean(state.ratio)));
            lock.title=state.ratio?'解除比例锁定':'锁定比例';lock.setAttribute('aria-label',lock.title);
            this.panel.querySelectorAll('[data-crop-preset]').forEach(button=>{
                const selected=Number(button.dataset.cropPreset)===state.preset;
                button.setAttribute('aria-pressed',String(selected));button.querySelector('.canvas-crop-check').textContent=selected?'✓':'';
            });
            const complete=this.panel.querySelector('[data-crop-complete]');complete.disabled=busy;
            complete.textContent=busy?'保存中…':state.status==='save_failed'?'重试保存':'完成';
            const error=this.panel.querySelector('.canvas-crop-error');error.textContent=state.error;error.hidden=!state.error;
        }
        sync(){
            const state=this.active;if(!state||!this.overlay||!this.panel)return;
            const rect=this.host.getRect(state.source);if(!rect?.width||!rect?.height)return;
            Object.assign(this.overlay.style,{left:`${rect.left}px`,top:`${rect.top}px`,width:`${rect.width}px`,height:`${rect.height}px`});
            const crop=state.rect,sx=rect.width/state.bounds.width,sy=rect.height/state.bounds.height;
            const x=crop.x*sx,y=crop.y*sy,width=crop.width*sx,height=crop.height*sy;
            Object.assign(this.selection.style,{left:`${x}px`,top:`${y}px`,width:`${width}px`,height:`${height}px`});
            const left=Math.max(0,Math.min(rect.width,x)),right=Math.max(0,Math.min(rect.width,x+width));
            const top=Math.max(0,Math.min(rect.height,y)),bottom=Math.max(0,Math.min(rect.height,y+height));
            const shades={top:[0,0,rect.width,top],bottom:[0,bottom,rect.width,rect.height-bottom],left:[0,top,left,bottom-top],right:[right,top,rect.width-right,bottom-top]};
            for(const [name,[left,top,w,h]] of Object.entries(shades))Object.assign(this.overlay.querySelector(`[data-shade="${name}"]`).style,{left:`${left}px`,top:`${top}px`,width:`${Math.max(0,w)}px`,height:`${Math.max(0,h)}px`});
            this.panel.style.maxHeight=`${Math.max(120,window.innerHeight-16)}px`;
            const point=panelPlacement({right:rect.left+rect.width,top:rect.top},this.panel.offsetWidth||260,this.panel.offsetHeight||510,window.innerWidth,window.innerHeight);
            Object.assign(this.panel.style,{left:`${point.left}px`,top:`${point.top}px`});
        }
        async complete(){
            const state=this.active;if(!state||!['editing','save_failed'].includes(state.status)||!this.current(state))return;
            this.cancelDrag?.();
            const rect=geometry.intersection(state.rect,state.bounds);
            if(!rect){
                const preset=state.preset===null?null:RATIOS[state.preset];
                if(preset)state.ratio=preset[1]||state.bounds.width/state.bounds.height;
                state.rect=geometry.preset(state.bounds,state.ratio);state.record={};state.status='editing';
                state.error='裁剪范围未包含原图，已恢复到原图范围';this.sync();this.updateControls();return;
            }
            state.status='saving';state.error='';this.updateControls();
            try{
                const record=state.record;
                if(!record.file){
                    if(!record.blob){
                        const canvas=document.createElement('canvas');canvas.width=rect.width;canvas.height=rect.height;
                        canvas.getContext('2d').drawImage(state.image,rect.x,rect.y,rect.width,rect.height,0,0,rect.width,rect.height);
                        record.blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
                        if(!record.blob)throw new Error('无法保存裁剪结果，请重试');
                    }
                    if(!this.current(state)){if(this.active===state)this.close();return;}
                    const name=`${String(state.source.name||'图片').replace(/\.[^.]+$/,'')}_裁剪.png`;
                    record.file=await this.host.upload(record.blob,name);
                    if(!record.file?.url)throw new Error('裁剪结果上传失败，请重试');
                }
                if(!this.current(state)){if(this.active===state)this.close();return;}
                await this.host.save(state.source,record.file,rect.width,rect.height,record);
                if(this.active===state)this.close();
            }catch(error){
                if(this.active===state){state.status='save_failed';state.error=error.message||'裁剪结果未保存，请重试';this.updateControls();}
            }
        }
        cancel(){this.close();}
        close(){
            const state=this.active;this.cancelDrag?.();this.active=null;this.blankDown=null;
            state?.controller.abort();if(state?.presenting)this.host.closed?.(state.source);
            this.overlay?.remove();this.panel?.remove();this.overlay=this.panel=this.selection=null;
            if(this.frame!==null)cancelAnimationFrame(this.frame);this.frame=null;
        }
    }
    const api={Editor,RATIOS,panelPlacement};
    if(typeof module!=='undefined'&&module.exports)module.exports=api;
    if(root)root.CanvasCrop=api;
})(typeof window!=='undefined'?window:globalThis);
