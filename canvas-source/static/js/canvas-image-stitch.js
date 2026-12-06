(function(root){
    'use strict';
    function layout(images,direction='horizontal'){
        if(!['horizontal','vertical'].includes(direction)||!Array.isArray(images)||images.length<2)throw new RangeError('请至少选择两张图片进行拼图');
        const sizes=images.map(image=>({width:Number(image.naturalWidth??image.width),height:Number(image.naturalHeight??image.height)}));
        if(sizes.some(size=>!Number.isFinite(size.width)||!Number.isFinite(size.height)||size.width<=0||size.height<=0))throw new RangeError('图片尺寸无效');
        const horizontal=direction==='horizontal',cross=Math.max(...sizes.map(size=>horizontal?size.height:size.width));
        const shared=Math.max(1,Math.round(cross));let offset=0;
        const items=sizes.map(size=>{
            const length=Math.max(1,Math.round(shared*(horizontal?size.width/size.height:size.height/size.width)));
            const item=horizontal?{x:offset,y:0,width:length,height:shared}:{x:0,y:offset,width:shared,height:length};offset+=length;return item;
        });
        return {direction,width:horizontal?offset:shared,height:horizontal?shared:offset,items};
    }
    function reorder(order,from,to){
        if(!Number.isInteger(from)||!Number.isInteger(to)||from<0||from>=order.length||to<0||to>=order.length||from===to)return order.slice();
        const next=order.slice(),[item]=next.splice(from,1);next.splice(to,0,item);return next;
    }
    function draw(context,images,plan){
        if(images.length!==plan.items.length)throw new RangeError('拼图素材数量已变化');
        images.forEach((image,index)=>{
            const rect=plan.items[index];context.drawImage(image,0,0,image.naturalWidth??image.width,image.naturalHeight??image.height,rect.x,rect.y,rect.width,rect.height);
        });
    }
    async function encode(images,plan){
        if(!Number.isInteger(plan.width)||!Number.isInteger(plan.height)||plan.width<1||plan.height<1
            ||plan.width>32767||plan.height>32767||plan.width*plan.height>64*1024*1024)throw new Error('拼图尺寸过大，请减少图片后重试');
        const canvas=root.document.createElement('canvas');canvas.width=plan.width;canvas.height=plan.height;
        try{
            const context=canvas.getContext('2d');if(!context)throw new Error('图片尺寸过大，无法生成拼图');
            draw(context,images,plan);
            const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
            if(!blob)throw new Error('拼图生成失败，请减少图片后重试');return blob;
        }finally{canvas.width=canvas.height=1;}
    }
    function readImage(url,signal){return new Promise((resolve,reject)=>{
        const image=new Image();image.crossOrigin='anonymous';
        const clear=()=>{image.onload=image.onerror=null;signal.removeEventListener('abort',abort);};
        const abort=()=>{clear();image.src='';reject(new Error('拼图已取消'));};
        image.onload=()=>{clear();if(image.naturalWidth&&image.naturalHeight)resolve(image);else reject(new Error('图片尺寸无效'));};
        image.onerror=()=>{clear();reject(new Error('无法读取拼图图片，请检查素材后重试'));};
        signal.addEventListener('abort',abort,{once:true});if(signal.aborted){abort();return;}image.src=url;
    });}
    class Editor{
        constructor(host){
            this.host=host;this.active=null;this.frame=null;
            this.keydown=event=>{
                if(!this.active)return;
                if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();this.close();return;}
                if(event.key==='Tab'&&this.panel){
                    const buttons=[...this.panel.querySelectorAll('button:not(:disabled)')],index=buttons.indexOf(root.document.activeElement);
                    if(buttons.length&&(event.shiftKey?index<=0:index===buttons.length-1||index<0)){
                        event.preventDefault();buttons[event.shiftKey?buttons.length-1:0].focus();
                    }
                }
            };
            root.document.addEventListener('keydown',this.keydown,true);
            root.addEventListener?.('resize',()=>{if(this.active)this.render();});
        }
        current(state){return this.active===state&&this.host.isCurrent(state.source);}
        async open(source,items){
            this.close();if(!this.host.isCurrent(source))return;
            if(!Array.isArray(items)||items.length<2||items.some(item=>!item?.url)){this.host.error?.('请至少选择两张图片进行拼图');return;}
            const state={source,items:items.map((item,index)=>({...item,index})),order:items.map((_,index)=>index),direction:'horizontal',status:'loading',record:{},error:'',controller:new AbortController()};
            this.active=state;this.previousFocus=root.document.activeElement;
            this.mount();this.host.opened?.(source);state.presenting=true;
            const tick=()=>{if(this.active!==state)return;if(!this.host.isCurrent(source)){this.close();return;}this.frame=requestAnimationFrame(tick);};
            this.frame=requestAnimationFrame(tick);
            try{
                const images=await Promise.all(state.items.map(item=>readImage(this.host.imageUrl?.(item.url,item.name)||item.url,state.controller.signal)));
                if(!this.current(state)){if(this.active===state)this.close();return;}
                state.items.forEach((item,index)=>item.image=images[index]);state.status='editing';this.render();this.panel?.querySelector('[data-stitch-direction]')?.focus();
            }catch(error){if(this.active===state){this.close();this.host.error?.(error.message);}}
        }
        mount(){
            this.backdrop=root.document.createElement('div');this.backdrop.className='canvas-image-stitch-backdrop';
            this.panel=root.document.createElement('section');this.panel.className='canvas-image-stitch-dialog';
            this.panel.setAttribute('role','dialog');this.panel.setAttribute('aria-modal','true');this.panel.setAttribute('aria-label','拼图');
            this.panel.innerHTML='<header><h2>拼图</h2><button type="button" data-stitch-close aria-label="关闭拼图" title="关闭拼图"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button></header><div class="canvas-image-stitch-row"><span class="canvas-image-stitch-label" id="canvas-image-stitch-options-label">选项</span><div class="canvas-image-stitch-directions" role="group" aria-labelledby="canvas-image-stitch-options-label"><button type="button" data-stitch-direction="vertical">纵向拼接</button><button type="button" data-stitch-direction="horizontal">横向拼接</button></div></div><div class="canvas-image-stitch-row"><span class="canvas-image-stitch-label" id="canvas-image-stitch-preview-label">预览</span><div class="canvas-image-stitch-preview" aria-labelledby="canvas-image-stitch-preview-label"><div class="canvas-image-stitch-stage" role="group" aria-label="拼图图片，拖动调整顺序"></div><span class="canvas-image-stitch-loading" role="status">读取图片…</span></div></div><div class="canvas-image-stitch-info"><span>拖动图片调整顺序</span><output data-stitch-size></output></div><p class="canvas-image-stitch-error" role="status" hidden></p><footer><button type="button" data-stitch-cancel>取消</button><button type="button" data-stitch-generate>生成拼图</button></footer>';
            this.stage=this.panel.querySelector('.canvas-image-stitch-stage');
            this.panel.querySelectorAll('[data-stitch-direction]').forEach(button=>button.onclick=()=>this.setDirection(button.dataset.stitchDirection));
            this.panel.querySelector('[data-stitch-close]').onclick=()=>this.close();this.panel.querySelector('[data-stitch-cancel]').onclick=()=>this.close();this.panel.querySelector('[data-stitch-generate]').onclick=()=>this.complete();
            this.buttons=this.active.items.map(item=>{
                const button=root.document.createElement('button');button.type='button';button.className='canvas-image-stitch-item';
                const image=root.document.createElement('img');image.alt='';image.draggable=false;button.appendChild(image);button.dataset.stitchIndex=String(item.index);
                button.addEventListener('pointerdown',event=>this.drag(event,item.index));
                button.addEventListener('keydown',event=>{
                    if(!event.altKey||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;
                    event.preventDefault();event.stopPropagation();const state=this.active;if(!state||state.status!=='editing')return;
                    const from=state.order.indexOf(item.index),to=from+(['ArrowLeft','ArrowUp'].includes(event.key)?-1:1);this.setOrder(reorder(state.order,from,to));button.focus();
                });
                this.stage.appendChild(button);return button;
            });
            for(const type of ['pointerdown','mousedown','click','dblclick','wheel','keydown'])this.panel.addEventListener(type,event=>event.stopPropagation());
            this.backdrop.addEventListener('pointerdown',event=>{if(event.target===this.backdrop&&event.button===0)this.close();});
            this.backdrop.appendChild(this.panel);root.document.body.appendChild(this.backdrop);this.render();this.panel.querySelector('[data-stitch-cancel]').focus();
        }
        setDirection(direction){
            const state=this.active;if(!state||state.status!=='editing'||!['horizontal','vertical'].includes(direction)||state.direction===direction)return;
            this.cancelDrag?.();state.direction=direction;state.record={};state.error='';this.render();
        }
        setOrder(order){
            const state=this.active;if(!state||state.status!=='editing'||order.length!==state.items.length||new Set(order).size!==order.length||order.some(index=>!Number.isInteger(index)||!state.items[index]))return;
            state.order=order.slice();state.record={};state.error='';this.render();
        }
        plan(state=this.active){return layout(state.order.map(index=>state.items[index].image),state.direction);}
        render(){
            const state=this.active;if(!state||!this.panel)return;
            const editing=state.status==='editing',loading=state.status==='loading';
            this.panel.querySelectorAll('[data-stitch-direction]').forEach(button=>{button.disabled=!editing;button.setAttribute('aria-pressed',String(button.dataset.stitchDirection===state.direction));});
            this.panel.querySelector('.canvas-image-stitch-loading').hidden=!loading;
            const error=this.panel.querySelector('.canvas-image-stitch-error');error.textContent=state.error;error.hidden=!state.error;
            const generate=this.panel.querySelector('[data-stitch-generate]');generate.disabled=loading||state.status==='saving';generate.textContent=state.status==='saving'?'保存中…':state.status==='save_failed'?'重试保存':'生成拼图';
            if(loading){this.stage.hidden=true;return;}this.stage.hidden=false;
            const plan=this.plan(state),preview=this.panel.querySelector('.canvas-image-stitch-preview');
            const availableWidth=Math.max(1,(preview.clientWidth||Math.min(718,root.innerWidth-74))-24),availableHeight=Math.max(1,(preview.clientHeight||220)-24);
            const scale=Math.min(availableWidth/plan.width,availableHeight/plan.height,1);
            Object.assign(this.stage.style,{width:`${plan.width*scale}px`,height:`${plan.height*scale}px`});
            this.panel.querySelector('[data-stitch-size]').textContent=`${plan.width} × ${plan.height}`;
            state.order.forEach((index,position)=>{
                const item=state.items[index],button=this.buttons[index],rect=plan.items[position];
                button.disabled=!editing;button.setAttribute('aria-label',`第 ${position+1} 张：${item.name||'图片'}，拖动调整顺序`);button.title=item.name||`图片 ${position+1}`;
                button.classList.toggle('dragging',this.dragging?.index===index);if(button.querySelector('img').src!==item.image.src)button.querySelector('img').src=item.image.src;
                Object.assign(button.style,{left:`${rect.x*scale}px`,top:`${rect.y*scale}px`,width:`${rect.width*scale}px`,height:`${rect.height*scale}px`});
                if(!this.dragging)this.stage.appendChild(button);
            });
        }
        drag(event,index){
            const state=this.active;if(!state||state.status!=='editing'||event.button!==0||this.dragging)return;
            event.preventDefault();const button=event.currentTarget,original=state.order.slice(),drag={index,x:event.clientX,y:event.clientY,moved:false};this.dragging=drag;
            button.setPointerCapture(event.pointerId);
            const move=next=>{
                if(!this.current(state))return;
                if(!drag.moved&&Math.hypot(next.clientX-drag.x,next.clientY-drag.y)<6)return;drag.moved=true;
                const plan=this.plan(state),bounds=this.stage.getBoundingClientRect(),horizontal=state.direction==='horizontal';
                if(bounds.width<=0||bounds.height<=0)return;
                const coordinate=(horizontal?(next.clientX-bounds.left)/bounds.width*plan.width:(next.clientY-bounds.top)/bounds.height*plan.height);
                const to=plan.items.filter((rect,position)=>state.order[position]!==index&&coordinate>=(horizontal?rect.x+rect.width/2:rect.y+rect.height/2)).length;
                const from=state.order.indexOf(index);if(from!==to)this.setOrder(reorder(state.order,from,to));else this.render();
            };
            const cleanup=()=>{
                button.removeEventListener('pointermove',move);button.removeEventListener('pointerup',up);button.removeEventListener('pointercancel',cancel);button.removeEventListener('lostpointercapture',cancel);
                if(button.hasPointerCapture?.(event.pointerId))button.releasePointerCapture(event.pointerId);this.dragging=null;this.cancelDrag=null;this.render();
            };
            const up=next=>{move(next);cleanup();},cancel=()=>{if(this.active===state)this.setOrder(original);cleanup();};this.cancelDrag=cancel;
            button.addEventListener('pointermove',move);button.addEventListener('pointerup',up);button.addEventListener('pointercancel',cancel);button.addEventListener('lostpointercapture',cancel);
        }
        async complete(){
            const state=this.active;if(!state||!['editing','save_failed'].includes(state.status)||!this.current(state))return;
            this.cancelDrag?.();state.status='saving';state.error='';this.render();
            try{
                const record=state.record;record.plan ||= this.plan(state);record.order ||= state.order.slice();
                if(!record.blob)record.blob=await encode(record.order.map(index=>state.items[index].image),record.plan);
                if(!this.current(state)){if(this.active===state)this.close();return;}
                if(!record.file){
                    record.file=await this.host.upload(record.blob,`${String(state.source.name||'图片').replace(/\.[^.]+$/,'')}_拼图.png`);
                    if(!record.file?.url)throw new Error('拼图上传失败，请重试');
                }
                if(!this.current(state)){if(this.active===state)this.close();return;}
                await this.host.save(state.source,record.file,record.plan.width,record.plan.height,record);
                if(this.active===state)this.close();
            }catch(error){if(this.active===state){state.status='save_failed';state.error=error.message||'拼图未保存，请重试';this.render();}}
        }
        close(){
            const state=this.active;this.cancelDrag?.();this.active=null;state?.controller.abort();
            if(state?.presenting)this.host.closed?.(state.source);
            this.backdrop?.remove();this.backdrop=this.panel=this.stage=null;this.buttons=[];
            if(this.frame!==null)cancelAnimationFrame(this.frame);this.frame=null;
            if(this.previousFocus?.isConnected)this.previousFocus.focus();this.previousFocus=null;
        }
    }
    const api={layout,reorder,draw,encode,Editor};
    if(typeof module!=='undefined'&&module.exports)module.exports=api;
    if(root)root.CanvasImageStitch=api;
})(typeof window!=='undefined'?window:globalThis);
