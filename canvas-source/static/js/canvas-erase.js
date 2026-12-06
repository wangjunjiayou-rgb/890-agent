(function(root){
    'use strict';
    const STORAGE='canvas_erase_tasks_v1';
    const BUSY=new Set(['submitting','running','saving']);
    const clamp=(value,min,max)=>Math.max(min,Math.min(max,Number(value)));
    function storedTasks(){
        const tasks={};
        for(const name of ['sessionStorage','localStorage']){
            try { const value=JSON.parse(root[name]?.getItem(STORAGE)||'null');if(value && typeof value==='object' && !Array.isArray(value))Object.assign(tasks,value); } catch(_){}
        }
        return tasks;
    }
    function storeTasks(tasks){
        const json=JSON.stringify(tasks);
        for(const name of ['sessionStorage','localStorage']){try{root[name]?.setItem(STORAGE,json);}catch(_){}}
    }
    function taskLabel(state){
        if(['failed','recoverable','save_failed'].includes(state.status))return 'AI消除未完成';
        if(state.status==='saving')return '正在保存消除结果';
        return state.phase==='save_result'?'消除已生成，正在取回图片':'AI消除中';
    }
    function brushPoint(event,rect,width,height){
        return {x:(event.clientX-rect.left)*width/rect.width,y:(event.clientY-rect.top)*height/rect.height};
    }
    function brushDiameter(size,rect,width){return clamp(size,10,100)*width/rect.width;}
    function canGenerate(state){return state?.status==='editing' && Boolean(state.strokes?.length);}
    function paintStrokes(context,strokes,color){
        context.strokeStyle=context.fillStyle=color;context.lineCap='round';context.lineJoin='round';
        for(const stroke of strokes){
            if(!stroke.points?.length)continue;
            context.lineWidth=stroke.diameter;
            const first=stroke.points[0];
            context.beginPath();context.arc(first.x,first.y,stroke.diameter/2,0,Math.PI*2);context.fill();
            if(stroke.points.length>1){
                context.beginPath();context.moveTo(first.x,first.y);
                for(const point of stroke.points.slice(1))context.lineTo(point.x,point.y);
                context.stroke();
            }
        }
    }
    function maskCoverage(pixels){
        let marked=0;
        for(let i=0;i<pixels.length;i+=4)if(pixels[i]>=128)marked++;
        return marked/(pixels.length/4);
    }
    function createMask(state){
        const canvas=root.document.createElement('canvas');canvas.width=state.naturalWidth;canvas.height=state.naturalHeight;
        try {
            const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.fillStyle='#000';ctx.fillRect(0,0,canvas.width,canvas.height);
            paintStrokes(ctx,state.strokes,'#fff');
            const coverage=maskCoverage(ctx.getImageData(0,0,canvas.width,canvas.height).data);
            if(!coverage)throw new Error('请先涂抹需要消除的位置');
            if(coverage>0.5)throw new Error('涂抹范围请控制在图片的一半以内');
            return canvas.toDataURL('image/png');
        } finally {canvas.width=canvas.height=1;}
    }
    function readImage(url){return new Promise((resolve,reject)=>{
        const image=new Image();image.onload=()=>resolve(image);image.onerror=()=>reject(new Error('无法读取原图，请重新打开 AI消除'));image.src=url;
    });}
    class Editor {
        constructor(adapter){
            this.adapter=adapter;this.states=new Map();this.active=null;this.frame=null;this.openSerial=0;
            this.keydown=event=>{
                if(!this.active)return;
                if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();this.close();return;}
                if(event.target?.closest?.('textarea,[contenteditable="true"],input:not([type="range"])'))return;
                if((event.ctrlKey||event.metaKey) && ['z','y'].includes(event.key.toLowerCase()) && this.active.status==='editing'){
                    event.preventDefault();event.stopImmediatePropagation();this.undo(event.key.toLowerCase()==='y'||event.shiftKey);
                }
            };
            this.outside=event=>{
                this.blankDown=this.active && event.button===0 && !this.panel?.contains(event.target) && !this.overlay?.contains(event.target) && this.adapter.isBlankTarget?.(event.target)
                    ?{state:this.active,x:event.clientX,y:event.clientY}:null;
            };
            this.blankClick=event=>{
                const down=this.blankDown;this.blankDown=null;
                if(down?.state===this.active && event.button===0 && this.adapter.isBlankTarget?.(event.target)
                    && Math.hypot(event.clientX-down.x,event.clientY-down.y)<=4)this.close();
            };
            root.document.addEventListener('keydown',this.keydown,true);root.document.addEventListener('pointerdown',this.outside,true);
            root.document.addEventListener('click',this.blankClick,true);
        }
        current(state){return this.adapter.isCurrent(state.source);}
        remember(state){
            if(!state.requestId)return;
            const {source,polling,saving,...saved}=state;
            const all=storedTasks();all[state.key]={...saved,updatedAt:Date.now()};storeTasks(all);
        }
        forget(state){this.states.delete(state.key);const all=storedTasks();delete all[state.key];storeTasks(all);}
        refresh(state){this.remember(state);this.adapter.stageChanged?.(state);if(this.active===state)this.render();}
        async resume(resolveSource){
            const pending=[];
            for(const [key,saved] of Object.entries({...storedTasks(),...Object.fromEntries(this.states)})){
                if(!saved?.requestId || saved.saved)continue;
                const source=resolveSource(key);if(!source || !this.adapter.isCurrent(source))continue;
                const state=this.states.get(key)||{...saved,key};state.source=source;state.saveRecord||={};this.states.set(key,state);
                if(state.polling || state.saving || state.status==='failed'){this.refresh(state);continue;}
                state.status=state.result?'saving':'running';state.error='';this.refresh(state);
                pending.push(state.result?this.save(state):this.poll(state));
            }
            await Promise.allSettled(pending);
        }
        async open(source){
            this.close();const serial=++this.openSerial;
            let state=this.states.get(source.key)||storedTasks()[source.key];
            if(!state || state.saved){
                const image=await readImage(this.adapter.imageUrl?.(source.url)||source.url);
                if(serial!==this.openSerial || !this.adapter.isCurrent(source))return;
                if(!image.naturalWidth || !image.naturalHeight || Math.max(image.naturalWidth,image.naturalHeight)>4096)throw new Error('AI消除支持最长边不超过 4096 像素的图片');
                state={key:source.key,status:'editing',naturalWidth:image.naturalWidth,naturalHeight:image.naturalHeight,brushSize:45,strokes:[],redo:[],error:'',requestId:'',taskId:'',saveRecord:{}};
            }
            if(serial!==this.openSerial || !this.adapter.isCurrent(source))return;
            state.source=source;state.strokes||=[];state.redo||=[];state.saveRecord||={};
            if(BUSY.has(state.status) && !this.states.has(state.key))state.status='recoverable';
            this.states.set(state.key,state);this.active=state;
            this.overlay=root.document.createElement('div');this.overlay.className='canvas-erase-overlay';
            this.overlay.setAttribute('aria-label','涂抹需要消除的位置');
            this.mask=root.document.createElement('canvas');this.mask.width=state.naturalWidth;this.mask.height=state.naturalHeight;
            this.cursor=root.document.createElement('div');this.cursor.className='canvas-erase-cursor';this.cursor.hidden=true;
            this.overlay.append(this.mask,this.cursor);
            this.overlay.addEventListener('pointerdown',event=>this.startStroke(event));
            this.overlay.addEventListener('pointermove',event=>this.moveCursor(event));
            this.overlay.addEventListener('pointerleave',()=>{if(this.cursor)this.cursor.hidden=true;});
            this.panel=root.document.createElement('section');this.panel.className='canvas-erase-panel';this.panel.setAttribute('role','dialog');this.panel.setAttribute('aria-label','AI消除');
            for(const element of [this.overlay,this.panel])for(const type of ['mousedown','click','dblclick'])element.addEventListener(type,event=>event.stopPropagation());
            for(const type of ['pointerdown','wheel'])this.panel.addEventListener(type,event=>event.stopPropagation());
            root.document.body.append(this.overlay,this.panel);this.render();this.adapter.makeRoom?.(source,260);
            const tick=()=>{if(!this.active)return;if(!this.current(this.active)){this.close();return;}this.sync();this.frame=requestAnimationFrame(tick);};
            this.frame=requestAnimationFrame(tick);
            if(state.status==='recoverable')void this.poll(state);
        }
        close(){
            ++this.openSerial;this.finishStroke?.(true);
            const state=this.active;
            if(state){if(this.presenting)this.adapter.closed?.(state.source);if(state.saved || !state.requestId)this.forget(state);else this.remember(state);}
            this.presenting=false;this.active=null;this.blankDown=null;this.overlay?.remove();this.panel?.remove();this.overlay=this.panel=this.mask=this.cursor=null;
            if(this.frame!==null)cancelAnimationFrame(this.frame);this.frame=null;
        }
        moveCursor(event){
            const state=this.active;if(!state || state.status!=='editing' || !this.cursor)return;
            const rect=this.overlay.getBoundingClientRect();
            this.cursor.hidden=event.clientX<rect.left || event.clientX>rect.right || event.clientY<rect.top || event.clientY>rect.bottom;
            Object.assign(this.cursor.style,{left:`${event.clientX-rect.left}px`,top:`${event.clientY-rect.top}px`,width:`${state.brushSize}px`,height:`${state.brushSize}px`});
        }
        startStroke(event){
            const state=this.active;if(!state || state.status!=='editing' || event.button!==0 || this.finishStroke)return;
            event.preventDefault();event.stopPropagation();
            const overlay=this.overlay,rect=overlay.getBoundingClientRect();if(!rect.width || !rect.height)return;
            const stroke={diameter:brushDiameter(state.brushSize,rect,state.naturalWidth),points:[brushPoint(event,rect,state.naturalWidth,state.naturalHeight)]};
            const previousRedo=state.redo;state.strokes.push(stroke);state.redo=[];state.error='';
            overlay.setPointerCapture(event.pointerId);this.draw();this.updateControls();this.moveCursor(event);
            const move=e=>{
                if(this.active!==state)return;
                const start=Math.max(0,stroke.points.length-1),samples=e.getCoalescedEvents?.();
                for(const sample of samples?.length?samples:[e]){
                    const point=brushPoint(sample,rect,state.naturalWidth,state.naturalHeight),last=stroke.points[stroke.points.length-1];
                    if(Math.hypot(point.x-last.x,point.y-last.y)>=Math.max(0.5,stroke.diameter/12))stroke.points.push(point);
                }
                paintStrokes(this.mask.getContext('2d'),[{diameter:stroke.diameter,points:stroke.points.slice(start)}],'#9862ee');
            };
            const finish=(cancelled=false)=>{
                overlay.removeEventListener('pointermove',move);overlay.removeEventListener('pointerup',up);overlay.removeEventListener('pointercancel',cancel);
                if(overlay.hasPointerCapture(event.pointerId))overlay.releasePointerCapture(event.pointerId);
                this.finishStroke=null;
                if(cancelled){state.strokes.pop();state.redo=previousRedo;}
                this.draw();this.updateControls();
            };
            const up=e=>{move(e);finish();},cancel=()=>finish(true);
            this.finishStroke=finish;overlay.addEventListener('pointermove',move);overlay.addEventListener('pointerup',up);overlay.addEventListener('pointercancel',cancel);
        }
        undo(redo=false){
            const state=this.active;if(!state || state.status!=='editing' || this.finishStroke)return;
            const from=redo?state.redo:state.strokes,to=redo?state.strokes:state.redo;
            if(from.length)to.push(from.pop());state.error='';this.draw();this.updateControls();
        }
        clear(){
            const state=this.active;if(!state || state.status!=='editing')return;
            this.finishStroke?.(true);state.strokes=[];state.redo=[];state.error='';this.draw();this.updateControls();
        }
        draw(){
            if(!this.mask || !this.active)return;
            const context=this.mask.getContext('2d');context.clearRect(0,0,this.mask.width,this.mask.height);paintStrokes(context,this.active.strokes,'#9862ee');
        }
        render(){
            const state=this.active;if(!state || !this.panel)return;
            const editing=state.status==='editing';
            if(editing && !this.presenting){this.adapter.opened?.(state.source);this.presenting=true;}
            if(!editing && this.presenting){this.adapter.closed?.(state.source);this.presenting=false;}
            this.overlay.hidden=!editing;this.panel.hidden=BUSY.has(state.status)||state.status==='done';
            this.panel.innerHTML='<header><h2>AI消除</h2><button type="button" data-clear aria-label="清除选区" data-workbench-tooltip="清除选区"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/></svg></button></header><label class="canvas-erase-brush"><span>画笔大小</span><output></output><input type="range" min="10" max="100" step="1" aria-label="画笔大小"></label><p class="canvas-erase-error" role="status"></p><footer><button type="button" data-cancel>取消</button><button type="button" data-generate>立即使用</button></footer>';
            this.panel.querySelector('[data-clear]').onclick=()=>this.clear();this.panel.querySelector('[data-cancel]').onclick=()=>this.close();
            this.panel.querySelector('[data-generate]').onclick=()=>void this.generate();
            const slider=this.panel.querySelector('input');slider.value=state.brushSize;
            slider.oninput=()=>{state.brushSize=clamp(slider.value,10,100);this.panel.querySelector('output').textContent=state.brushSize;if(this.cursor)Object.assign(this.cursor.style,{width:`${state.brushSize}px`,height:`${state.brushSize}px`});};
            if(editing)this.draw();this.updateControls();this.sync();
        }
        updateControls(){
            const state=this.active;if(!state || !this.panel)return;
            this.panel.querySelector('[data-clear]').disabled=state.status!=='editing'||!state.strokes.length;
            this.panel.querySelector('.canvas-erase-brush').hidden=state.status!=='editing';
            this.panel.querySelector('output').textContent=state.brushSize;
            const error=this.panel.querySelector('.canvas-erase-error');error.textContent=state.error||'';error.hidden=!state.error;
            const button=this.panel.querySelector('[data-generate]');button.textContent=state.status==='recoverable'?'查询原任务':state.status==='save_failed'?'重试保存':state.status==='failed'?'返回修改':'立即使用';
            button.disabled=state.status==='editing'?!canGenerate(state):BUSY.has(state.status);
        }
        sync(){
            const state=this.active;if(!state || !this.overlay || !this.panel)return;
            const rect=this.adapter.getRect(state.source);if(!rect)return;
            Object.assign(this.overlay.style,{left:`${rect.left}px`,top:`${rect.top}px`,width:`${rect.width}px`,height:`${rect.height}px`,borderRadius:rect.radius||'0px',clipPath:rect.clipPath||'none'});
            const margin=12,width=240,left=clamp(rect.left+rect.width+8,margin,Math.max(margin,root.innerWidth-width-margin));
            const height=this.panel.offsetHeight||166,top=clamp(rect.top,margin,Math.max(margin,root.innerHeight-height-margin));
            Object.assign(this.panel.style,{left:`${left}px`,top:`${top}px`,maxHeight:`${Math.max(108,root.innerHeight-top-margin)}px`});
        }
        async generate(){
            const state=this.active;if(!state || !this.current(state))return;
            if(state.status==='recoverable'){await this.poll(state);return;}
            if(state.status==='save_failed'){await this.save(state);return;}
            if(state.status==='failed'){
                this.forget(state);Object.assign(state,{status:'editing',requestId:'',taskId:'',result:null,phase:'',error:'',saveRecord:{}});this.states.set(state.key,state);this.refresh(state);return;
            }
            if(!canGenerate(state) || this.finishStroke)return;
            let mask;try{mask=createMask(state);}catch(error){state.error=error.message;this.updateControls();return;}
            state.requestId=root.crypto?.randomUUID?.()||`erase_${Date.now()}_${Math.random().toString(36).slice(2)}`;
            state.status='submitting';state.error='';this.refresh(state);
            try {
                const response=await this.adapter.submit(state.source,{mask,clientRequestId:state.requestId}),task=response?.task||response;
                state.taskId=task.task_id||task.id;state.status='running';this.refresh(state);await this.poll(state);
            } catch(error){state.status=error.definitive?'failed':'recoverable';state.error=error.definitive?error.message:'提交结果暂时无法确认，请查询原任务，避免重复生成。';this.refresh(state);}
        }
        async poll(state){
            if(state.polling)return;state.polling=true;
            try {
                const until=Date.now()+190000;
                do {
                    const response=await this.adapter.query(state.taskId,state.requestId),task=response?.task||response;
                    state.taskId=task.id||task.task_id||state.taskId;state.phase=task.phase||'';
                    if(task.status==='succeeded'){state.result=task.result;await this.save(state);return;}
                    if(task.status==='failed'){state.status='failed';state.error=task.error||'AI消除未完成，请返回修改后重试。';this.refresh(state);return;}
                    if(['recoverable','submission_unknown','interrupted'].includes(task.status)){
                        state.status='recoverable';state.error=task.error||'暂未取回结果，请稍后查询原任务。';this.refresh(state);return;
                    }
                    state.status='running';state.error='';this.refresh(state);
                    await new Promise(resolve=>setTimeout(resolve,1500));
                } while(Date.now()<until);
                throw new Error('任务仍未返回，请稍后查询原任务。');
            } catch(error){state.status='recoverable';state.error=error.message||'网络中断，请查询原任务。';this.refresh(state);}
            finally{state.polling=false;}
        }
        async save(state){
            if(state.saving || state.saved)return;
            if(!state.result?.file?.url){state.status='recoverable';state.error='消除结果尚未就绪，请查询原任务。';this.refresh(state);return;}
            if(state.result.width!==state.naturalWidth || state.result.height!==state.naturalHeight){state.status='recoverable';state.error='消除结果尺寸与原图不一致，请查询原任务。';this.refresh(state);return;}
            if(!this.current(state)){state.status='save_failed';state.error='结果已保留，请回到来源画布重试保存。';this.refresh(state);return;}
            state.saving=true;state.status='saving';this.refresh(state);
            try {
                await this.adapter.save(state.source,state.result.file,state.result.width,state.result.height,state.saveRecord,()=>this.remember(state));
                state.status='done';state.saved=true;this.refresh(state);this.forget(state);if(this.active===state)this.close();
            } catch(error){state.status='save_failed';state.error=error.message||'结果已生成，请重试保存。';this.refresh(state);}
            finally{state.saving=false;}
        }
    }
    const api={Editor,storedTasks,taskLabel,brushPoint,brushDiameter,paintStrokes,maskCoverage,canGenerate,createMask};
    if(typeof module!=='undefined' && module.exports)module.exports=api;
    root.CanvasErase=api;
})(typeof window!=='undefined'?window:globalThis);
