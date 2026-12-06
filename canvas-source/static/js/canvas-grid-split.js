(function(root){
    'use strict';
    const PRESETS=[2,3,4,5];
    const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
    function splitRects(width,height,rows,cols){
        if(![width,height,rows,cols].every(Number.isInteger)||width<1||height<1||rows<1||cols<1||rows>5||cols>5)
            throw new RangeError('图片尺寸或切分行列无效');
        if(rows>height||cols>width)throw new RangeError('图片尺寸太小，无法按此行列切分');
        const rects=[];
        for(let row=0;row<rows;row++)for(let col=0;col<cols;col++){
            const x=Math.floor(col*width/cols),y=Math.floor(row*height/rows);
            rects.push({x,y,width:Math.floor((col+1)*width/cols)-x,height:Math.floor((row+1)*height/rows)-y});
        }
        return rects;
    }
    function menuPlacement(anchor,width,height,viewportWidth,viewportHeight){
        const below=anchor.bottom+6;
        const top=below+height<=viewportHeight-8?below:anchor.top-height-6>=8?anchor.top-height-6:viewportHeight-height-8;
        return {left:Math.max(8,Math.min(anchor.left,viewportWidth-width-8)),top:Math.max(8,top)};
    }
    function submenuPlacement(anchor,width,height,viewportWidth,viewportHeight){
        const right=anchor.right+6,left=right+width<=viewportWidth-8?right:anchor.left-width-6;
        return {left:Math.max(8,Math.min(left,viewportWidth-width-8)),top:Math.max(8,Math.min(anchor.top,viewportHeight-height-8))};
    }
    function initialCuts(size,count){
        if(!Number.isInteger(size)||!Number.isInteger(count)||count<1||count>5||size<count)throw new RangeError('图片尺寸太小，无法按此行列切分');
        return Array.from({length:count+1},(_,index)=>Math.floor(index*size/count));
    }
    function validCuts(cuts){return Array.isArray(cuts)&&cuts.length>=2&&cuts.length<=6&&cuts[0]===0&&cuts.every((value,index)=>Number.isInteger(value)&&(!index||value>cuts[index-1]));}
    function rectsFromCuts(xCuts,yCuts){
        if(!validCuts(xCuts)||!validCuts(yCuts))throw new RangeError('宫格分割线无效');
        const rects=[];
        for(let row=0;row<yCuts.length-1;row++)for(let col=0;col<xCuts.length-1;col++)rects.push({x:xCuts[col],y:yCuts[row],width:xCuts[col+1]-xCuts[col],height:yCuts[row+1]-yCuts[row]});
        return rects;
    }
    function moveCut(cuts,index,value){
        if(!validCuts(cuts))throw new RangeError('宫格分割线无效');
        const next=cuts.slice();
        if(Number.isInteger(index)&&index>0&&index<cuts.length-1&&Number.isFinite(value))next[index]=clamp(Math.round(value),cuts[index-1]+1,cuts[index+1]-1);
        return next;
    }
    function loadImage(url,signal){
        return new Promise((resolve,reject)=>{
            const image=new Image();image.crossOrigin='anonymous';
            const clear=()=>{image.onload=image.onerror=null;signal.removeEventListener('abort',abort);};
            const abort=()=>{clear();image.src='';reject(new Error('宫格切分已取消'));};
            image.onload=()=>{clear();resolve(image);};image.onerror=()=>{clear();reject(new Error('无法读取原图，请检查素材后重试'));};
            signal.addEventListener('abort',abort,{once:true});if(signal.aborted){abort();return;}image.src=url;
        });
    }
    class Menu {
        constructor(host){
            this.host=host;this.active=null;this.frame=null;
            this.outside=event=>{
                if(this.active&&!this.menu?.contains(event.target)&&!this.submenu?.contains(event.target)&&!this.anchor?.contains?.(event.target))this.close();
            };
            this.keydown=event=>this.key(event);
            document.addEventListener('pointerdown',this.outside,true);
            document.addEventListener('keydown',this.keydown,true);
        }
        current(state){return this.active===state&&this.host.isCurrent(state.source);}
        open(source,anchor){
            if(this.active?.source.key===source.key&&this.current(this.active)){this.close();return;}
            this.close();if(!this.host.isCurrent(source))return;
            const state={source,status:'editing',index:0,submenu:false,hover:{rows:3,cols:3},selection:null,error:''};
            this.active=state;this.anchor=anchor;this.mount();this.host.opened?.(source);state.presenting=true;this.sync();
            const tick=()=>{
                if(this.active!==state)return;
                if(!this.host.isCurrent(source)){this.close();return;}
                this.sync();this.frame=requestAnimationFrame(tick);
            };
            this.frame=requestAnimationFrame(tick);
        }
        mount(){
            this.menu=document.createElement('section');this.menu.className='canvas-grid-split-menu';
            this.menu.setAttribute('role','menu');this.menu.setAttribute('aria-label','宫格切分');
            this.menu.innerHTML=PRESETS.map((count,index)=>`<button type="button" role="menuitem" data-grid-choice="${index}"><svg class="canvas-grid-split-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 12h18"/><path d="M12 3v18"/></svg><span>${count*count}宫格 (${count}×${count})</span></button>`).join('')
                +'<hr><button type="button" role="menuitem" data-grid-choice="4" aria-haspopup="true" aria-expanded="false"><span>自定义</span><span class="canvas-grid-split-chevron" aria-hidden="true">›</span></button><div class="canvas-grid-split-feedback" hidden><p role="status"></p><button type="button" data-grid-retry>重试打开</button></div>';
            this.submenu=document.createElement('section');this.submenu.className='canvas-grid-split-submenu';this.submenu.hidden=true;
            this.submenu.innerHTML='<header><span>自定义</span><span data-grid-size aria-live="polite">3×3</span></header><div class="canvas-grid-split-cells" role="group" aria-label="自定义切分行列">'
                +Array.from({length:25},(_,index)=>{const row=Math.floor(index/5)+1,col=index%5+1;return `<button type="button" data-grid-row="${row}" data-grid-col="${col}" aria-label="${col}×${row}"${index===0?' disabled':''}></button>`;}).join('')+'</div>';
            for(const element of [this.menu,this.submenu])for(const name of ['pointerdown','mousedown','click','dblclick','wheel'])element.addEventListener(name,event=>event.stopPropagation());
            this.menu.querySelectorAll('[data-grid-choice]').forEach(button=>{
                const index=Number(button.dataset.gridChoice);
                button.onmouseenter=()=>index===4?this.showCustom():this.choose(index,false);
                button.onfocus=()=>this.choose(index,false);
                button.onclick=()=>index===4?this.showCustom(true):this.preview(PRESETS[index],PRESETS[index]);
            });
            this.submenu.querySelectorAll('[data-grid-row]').forEach(button=>{
                const rows=Number(button.dataset.gridRow),cols=Number(button.dataset.gridCol);
                button.onmouseenter=button.onfocus=()=>this.hover(rows,cols);
                button.onclick=()=>this.preview(rows,cols);
            });
            this.menu.querySelector('[data-grid-retry]').onclick=()=>{const s=this.active?.selection;if(s)this.preview(s.rows,s.cols);};
            document.body.append(this.menu,this.submenu);this.update();
        }
        choose(index,focus){
            const state=this.active;if(!state||state.status!=='editing')return;
            state.index=index;if(index!==4)state.submenu=false;this.update();this.sync();
            if(focus)this.menu?.querySelector(`[data-grid-choice="${index}"]`)?.focus();
        }
        showCustom(focus=false){
            const state=this.active;if(!state||state.status!=='editing')return;
            state.index=4;state.submenu=true;this.update();this.sync();if(focus)this.focusCell();
        }
        hover(rows,cols){
            const state=this.active;if(!state||state.status!=='editing')return;
            state.hover={rows,cols};this.update();
        }
        focusCell(){
            const hover=this.active?.hover;if(!hover)return;
            this.submenu?.querySelector(`[data-grid-row="${hover.rows}"][data-grid-col="${hover.cols}"]`)?.focus();
        }
        key(event){
            const state=this.active;if(!state)return;
            if(event.key==='Escape'){
                // The preview begins loading before its promise settles; let its own Escape handler cancel that load.
                if(state.status==='opening'){this.close();return;}
                event.preventDefault();event.stopImmediatePropagation();this.close(true);return;
            }
            if(event.key==='Tab'){this.close();return;}
            if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Enter',' '].includes(event.key))return;
            event.preventDefault();event.stopImmediatePropagation();
            if(!this.current(state)){this.close();return;}
            if(state.status==='opening')return;
            if(state.status==='failed'){
                if(event.key==='Enter'||event.key===' '){const s=state.selection;this.preview(s.rows,s.cols);}return;
            }
            const inGrid=state.submenu&&this.submenu?.contains(document.activeElement);
            if(inGrid){
                const {rows,cols}=state.hover;
                if(event.key==='ArrowLeft'&&cols===1){state.submenu=false;this.update();this.menu.querySelector('[data-grid-choice="4"]').focus();return;}
                if(event.key==='Enter'||event.key===' '){if(rows*cols>1)this.preview(rows,cols);return;}
                const next={rows:clamp(rows+(event.key==='ArrowDown'?1:event.key==='ArrowUp'?-1:0),1,5),cols:clamp(cols+(event.key==='ArrowRight'?1:event.key==='ArrowLeft'?-1:0),1,5)};
                if(next.rows*next.cols===1){if(event.key==='ArrowUp')next.cols=2;else next.rows=2;}
                this.hover(next.rows,next.cols);this.focusCell();return;
            }
            if(event.key==='ArrowUp'||event.key==='ArrowDown'){this.choose((state.index+(event.key==='ArrowDown'?1:4))%5,true);return;}
            if(event.key==='ArrowRight'&&state.index===4){this.showCustom(true);return;}
            if(event.key==='ArrowLeft'){state.submenu=false;this.update();return;}
            if(event.key==='Enter'||event.key===' '){if(state.index===4)this.showCustom(true);else this.preview(PRESETS[state.index],PRESETS[state.index]);}
        }
        update(){
            const state=this.active;if(!state||!this.menu)return;
            const disabled=state.status!=='editing';
            this.menu.hidden=state.status==='opening';
            this.menu.querySelectorAll('[data-grid-choice]').forEach(button=>button.disabled=disabled);
            this.menu.querySelector('[data-grid-choice="4"]').setAttribute('aria-expanded',String(state.submenu));
            this.submenu.hidden=!state.submenu||state.status==='opening';
            this.submenu.querySelector('[data-grid-size]').textContent=`${state.hover.cols}×${state.hover.rows}`;
            this.submenu.querySelectorAll('[data-grid-row]').forEach(button=>{
                const row=Number(button.dataset.gridRow),col=Number(button.dataset.gridCol);
                button.disabled=disabled||row*col===1;
                button.classList.toggle('is-highlighted',row<=state.hover.rows&&col<=state.hover.cols);
            });
            const feedback=this.menu.querySelector('.canvas-grid-split-feedback');feedback.hidden=state.status==='editing';
            feedback.querySelector('p').textContent=state.status==='opening'?'正在打开预览…':state.error;
            feedback.querySelector('button').hidden=state.status!=='failed';
        }
        sync(){
            const state=this.active;if(!state||!this.menu)return;
            const raw=this.host.getAnchorRect?.(state.source,this.anchor)||this.anchor?.getBoundingClientRect?.()||this.host.getRect?.(state.source);
            if(!raw)return;
            // Both menus are outside the scaled canvas, just like the image toolbar's More menu.
            const anchor=this.anchor?.isConnected&&this.anchor.getBoundingClientRect?.();
            const scale=anchor?.height>0&&this.anchor.offsetHeight>0?anchor.height/this.anchor.offsetHeight:1;
            const size=anchor?parseFloat(window.getComputedStyle(this.anchor).fontSize)*scale:0;
            this.menu.style.fontSize=this.submenu.style.fontSize=size>0?`${size}px`:'';
            const rect={left:raw.left,top:raw.top,bottom:raw.bottom??raw.top+raw.height};
            this.menu.style.maxHeight=`${Math.max(80,window.innerHeight-16)}px`;
            const point=menuPlacement(rect,this.menu.offsetWidth||224,this.menu.offsetHeight||226,window.innerWidth,window.innerHeight);
            Object.assign(this.menu.style,{left:`${point.left}px`,top:`${point.top}px`});
            if(state.submenu){
                const choice=this.menu.querySelector('[data-grid-choice="4"]'),box=choice.getBoundingClientRect();
                const sub=submenuPlacement(box,this.submenu.offsetWidth||198,this.submenu.offsetHeight||216,window.innerWidth,window.innerHeight);
                Object.assign(this.submenu.style,{left:`${sub.left}px`,top:`${sub.top}px`,maxHeight:`${Math.max(80,window.innerHeight-16)}px`});
            }
        }
        async preview(rows,cols){
            const state=this.active;if(!state||!['editing','failed'].includes(state.status))return;
            if(!this.current(state)){this.close();return;}
            if(![rows,cols].every(value=>Number.isInteger(value)&&value>=1&&value<=5)||rows*cols===1)return;
            if(state.status==='failed'&&(rows!==state.selection.rows||cols!==state.selection.cols))return;
            state.selection={rows,cols};state.status='opening';state.error='';this.update();
            try{
                await this.host.preview(state.source,{rows,cols});
                if(this.active===state)this.close();
            }catch(error){
                if(this.active!==state)return;
                if(!this.host.isCurrent(state.source)){this.close();return;}
                state.status='failed';state.error=error.message||'无法打开宫格预览，请重试';this.update();this.sync();
                this.host.error?.(state.error);
            }
        }
        close(restoreFocus=false){
            const state=this.active,anchor=this.anchor;this.active=null;this.anchor=null;
            if(this.frame!==null)cancelAnimationFrame(this.frame);this.frame=null;
            this.menu?.remove();this.submenu?.remove();this.menu=this.submenu=null;
            if(state?.presenting)this.host.closed?.(state.source);
            if(restoreFocus&&anchor?.isConnected)anchor.focus?.();
        }
    }
    const ACTIONS={cut:'切出图片',upscale:'生成高清图片'};
    class Editor {
        constructor(host){
            this.host=host;this.active=null;this.frame=null;
            document.addEventListener('keydown',event=>{
                if(this.active&&event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();this.close();}
            },true);
            document.addEventListener('pointerdown',event=>{
                this.blankDown=this.active&&event.button===0&&this.host.isBlankTarget?.(event.target)?{state:this.active,x:event.clientX,y:event.clientY}:null;
            },true);
            document.addEventListener('click',event=>{
                const down=this.blankDown;this.blankDown=null;
                if(down?.state===this.active&&event.button===0&&this.host.isBlankTarget?.(event.target)&&Math.hypot(event.clientX-down.x,event.clientY-down.y)<=4)this.close();
            },true);
        }
        current(state){return this.active===state&&this.host.isCurrent(state.source);}
        async open(source,{rows,cols}){
            this.close();if(!this.host.isCurrent(source))return;
            const state={source,rows,cols,status:'loading',selected:new Set(),record:{},error:'',controller:new AbortController()};this.active=state;
            try{
                state.image=await loadImage(this.host.imageUrl?.(source.url)||source.url,state.controller.signal);
                if(!this.current(state)){if(this.active===state)this.close();return;}
                state.width=state.image.naturalWidth;state.height=state.image.naturalHeight;
                state.xCuts=initialCuts(state.width,cols);state.yCuts=initialCuts(state.height,rows);state.status='editing';
                this.mount();this.host.opened?.(source);state.presenting=true;this.sync();
                const tick=()=>{
                    if(this.active!==state)return;if(!this.host.isCurrent(source)){this.close();return;}
                    this.sync();this.frame=requestAnimationFrame(tick);
                };
                this.frame=requestAnimationFrame(tick);
            }catch(error){if(this.active===state){this.close();this.host.error?.(error.message);}}
        }
        mount(){
            const state=this.active;this.overlay=document.createElement('div');this.overlay.className='canvas-grid-split-overlay';
            this.overlay.innerHTML='<img draggable="false" alt="宫格切分原图">';this.overlay.querySelector('img').src=state.image.src;
            this.cells=Array.from({length:state.rows*state.cols},(_,index)=>{
                const button=document.createElement('button'),row=Math.floor(index/state.cols)+1,col=index%state.cols+1;
                button.type='button';button.className='canvas-grid-split-cell';button.setAttribute('aria-label',`${row}-${col}`);
                button.innerHTML=`<span>${row}-${col}</span>`;
                button.onpointerdown=event=>this.selectDrag(event);
                button.onclick=event=>{if(event.detail&&this.suppressClick===button){this.suppressClick=null;return;}this.toggle(index,event.ctrlKey);};
                this.overlay.appendChild(button);return button;
            });
            this.marquee=document.createElement('div');this.marquee.className='canvas-grid-split-marquee';this.marquee.hidden=true;this.overlay.appendChild(this.marquee);
            this.lines=[];
            for(const axis of ['x','y'])for(let index=1;index<state[`${axis}Cuts`].length-1;index++){
                const line=document.createElement('div');line.className=`canvas-grid-split-line ${axis}`;line.tabIndex=0;
                line.setAttribute('role','separator');line.setAttribute('aria-orientation',axis==='x'?'vertical':'horizontal');
                line.setAttribute('aria-label',`${axis==='x'?'竖向':'横向'}分割线${index}`);
                line.onpointerdown=event=>this.drag(event,axis,index);
                line.onkeydown=event=>this.lineKey(event,axis,index);this.overlay.appendChild(line);this.lines.push({element:line,axis,index});
            }
            this.panel=document.createElement('section');this.panel.className='canvas-grid-split-panel';this.panel.setAttribute('aria-label','宫格切分');
            this.panel.innerHTML='<div class="canvas-grid-split-controls"><button type="button" data-grid-cancel title="退出" aria-label="退出宫格切分"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m18 6-12 12M6 6l12 12"/></svg></button><strong>宫格切分</strong><span data-grid-status role="status">已选 0</span><div class="canvas-grid-split-actions">'
                +Object.entries(ACTIONS).map(([action,label])=>`<button type="button" data-grid-action="${action}">${label}${action==='upscale'?'<span class="canvas-grid-split-scale">2倍</span>':''}</button>`).join('')+'</div></div><p class="canvas-grid-split-error" role="status" hidden></p>';
            this.panel.querySelector('[data-grid-cancel]').onclick=()=>this.close();
            this.panel.querySelectorAll('[data-grid-action]').forEach(button=>button.onclick=()=>this.run(button.dataset.gridAction));
            for(const element of [this.overlay,this.panel])for(const name of ['pointerdown','mousedown','click','dblclick'])element.addEventListener(name,event=>event.stopPropagation());
            this.panel.addEventListener('wheel',event=>event.stopPropagation());document.body.append(this.overlay,this.panel);this.update();
        }
        toggle(index,removeOnly=false){
            const state=this.active;if(!state||state.status!=='editing'||!Number.isInteger(index)||index<0||index>=state.rows*state.cols)return;
            if(state.selected.has(index))state.selected.delete(index);else if(!removeOnly)state.selected.add(index);state.record={};this.update();
        }
        selectDrag(event){
            this.suppressClick=null;
            const state=this.active;if(!state||state.status!=='editing'||event.button!==0)return;
            const point=next=>{const rect=this.host.getRect(state.source);return !rect?.width||!rect?.height?null:{
                x:Math.max(0,Math.min(state.width,(next.clientX-rect.left)*state.width/rect.width)),
                y:Math.max(0,Math.min(state.height,(next.clientY-rect.top)*state.height/rect.height))};};
            const start=point(event);if(!start)return;
            event.preventDefault();event.stopPropagation();this.cancelDrag?.();
            const original=new Set(state.selected),element=event.currentTarget,removeOnly=event.ctrlKey;let dragging=false;
            element.setPointerCapture(event.pointerId);
            const move=next=>{
                if(next.pointerId!==event.pointerId||!this.current(state))return;
                if(!dragging&&Math.hypot(next.clientX-event.clientX,next.clientY-event.clientY)<=4)return;
                const end=point(next);if(!end)return;dragging=true;this.suppressClick=element;
                const left=Math.min(start.x,end.x),top=Math.min(start.y,end.y),right=Math.max(start.x,end.x),bottom=Math.max(start.y,end.y);
                this.marquee.hidden=false;Object.assign(this.marquee.style,{left:`${left/state.width*100}%`,top:`${top/state.height*100}%`,width:`${(right-left)/state.width*100}%`,height:`${(bottom-top)/state.height*100}%`});
                state.selected=new Set(original);
                rectsFromCuts(state.xCuts,state.yCuts).forEach((cell,index)=>{
                    if(left<cell.x+cell.width&&right>cell.x&&top<cell.y+cell.height&&bottom>cell.y){
                        if(removeOnly)state.selected.delete(index);else state.selected.add(index);
                    }
                });
                state.record={};this.update();
            };
            const cleanup=()=>{
                element.removeEventListener('pointermove',move);element.removeEventListener('pointerup',end);element.removeEventListener('pointercancel',cancel);element.removeEventListener('lostpointercapture',cancel);
                if(element.hasPointerCapture?.(event.pointerId))element.releasePointerCapture(event.pointerId);
                this.marquee.hidden=true;this.cancelDrag=null;
            };
            const end=next=>{if(next.pointerId!==event.pointerId)return;move(next);cleanup();};
            const cancel=()=>{if(this.active===state){state.selected=original;this.update();}cleanup();};
            this.cancelDrag=cancel;element.addEventListener('pointermove',move);element.addEventListener('pointerup',end);element.addEventListener('pointercancel',cancel);element.addEventListener('lostpointercapture',cancel);
        }
        setCut(axis,index,value){
            const state=this.active;if(!state||state.status!=='editing'||!['x','y'].includes(axis))return;
            state[`${axis}Cuts`]=moveCut(state[`${axis}Cuts`],index,value);state.record={};this.update();this.sync();
        }
        lineKey(event,axis,index){
            const delta=axis==='x'?{ArrowLeft:-1,ArrowRight:1}[event.key]:{ArrowUp:-1,ArrowDown:1}[event.key];
            if(!delta)return;event.preventDefault();event.stopPropagation();
            const state=this.active;if(state?.status==='editing')this.setCut(axis,index,state[`${axis}Cuts`][index]+delta);
        }
        drag(event,axis,index){
            const state=this.active;if(!state||state.status!=='editing'||event.button!==0)return;
            const rect=this.host.getRect(state.source);if(!rect?.width||!rect?.height)return;
            event.preventDefault();event.stopPropagation();this.cancelDrag?.();
            const start=state[`${axis}Cuts`].slice(),element=event.currentTarget;
            const coordinate=next=>{const live=this.host.getRect(state.source);return !live?.width||!live?.height?null:axis==='x'?(next.clientX-live.left)*state.width/live.width:(next.clientY-live.top)*state.height/live.height;};
            const initial=coordinate(event);if(initial===null)return;
            const offset=initial-start[index];element.setPointerCapture(event.pointerId);
            const move=next=>{const value=coordinate(next);if(value!==null&&this.current(state))this.setCut(axis,index,value-offset);};
            const cleanup=()=>{
                element.removeEventListener('pointermove',move);element.removeEventListener('pointerup',end);element.removeEventListener('pointercancel',cancel);element.removeEventListener('lostpointercapture',cancel);
                if(element.hasPointerCapture?.(event.pointerId))element.releasePointerCapture(event.pointerId);this.cancelDrag=null;
            };
            const end=next=>{move(next);cleanup();};
            const cancel=()=>{if(this.active===state){state[`${axis}Cuts`]=start;this.update();this.sync();}cleanup();};
            this.cancelDrag=cancel;element.addEventListener('pointermove',move);element.addEventListener('pointerup',end);element.addEventListener('pointercancel',cancel);element.addEventListener('lostpointercapture',cancel);
        }
        update(){
            const state=this.active;if(!state||!this.panel)return;
            const editing=state.status==='editing';this.cells.forEach((cell,index)=>{
                cell.disabled=!editing;cell.classList.toggle('is-selected',state.selected.has(index));cell.setAttribute('aria-pressed',String(state.selected.has(index)));
            });
            this.lines.forEach(({element,axis,index})=>{
                const cuts=state[`${axis}Cuts`];element.tabIndex=editing?0:-1;element.style.pointerEvents=editing?'':'none';
                element.setAttribute('aria-valuemin',cuts[index-1]+1);element.setAttribute('aria-valuemax',cuts[index+1]-1);element.setAttribute('aria-valuenow',cuts[index]);
            });
            this.panel.querySelector('[data-grid-status]').textContent=state.status==='running'?'正在处理…':`已选 ${state.selected.size}`;
            this.panel.querySelectorAll('[data-grid-action]').forEach(button=>{
                const action=button.dataset.gridAction;button.disabled=!state.selected.size||state.status==='running'||(state.status==='failed'&&state.action!==action);
                button.innerHTML=`${state.status==='failed'&&state.action===action?'重试':''}${ACTIONS[action]}${action==='upscale'?'<span class="canvas-grid-split-scale">2倍</span>':''}`;
            });
            const error=this.panel.querySelector('.canvas-grid-split-error');error.hidden=!state.error;error.textContent=state.error;
        }
        sync(){
            const state=this.active;if(!state||!this.overlay||!this.panel)return;
            const rect=this.host.getRect(state.source);if(!rect?.width||!rect?.height)return;
            Object.assign(this.overlay.style,{left:`${rect.left}px`,top:`${rect.top}px`,width:`${rect.width}px`,height:`${rect.height}px`});
            const sx=rect.width/state.width,sy=rect.height/state.height;
            rectsFromCuts(state.xCuts,state.yCuts).forEach((cell,index)=>Object.assign(this.cells[index].style,{left:`${cell.x*sx}px`,top:`${cell.y*sy}px`,width:`${cell.width*sx}px`,height:`${cell.height*sy}px`}));
            this.lines.forEach(({element,axis,index})=>{
                Object.assign(element.style,axis==='x'?{left:`${state.xCuts[index]*sx-4}px`,top:'0px',height:`${rect.height}px`}:{top:`${state.yCuts[index]*sy-4}px`,left:'0px',width:`${rect.width}px`});
            });
            this.panel.style.maxWidth=`${Math.max(0,window.innerWidth-16)}px`;
            Object.assign(this.panel.style,{left:`${Math.max(8,Math.min(rect.left+rect.width/2-(this.panel.offsetWidth||540)/2,window.innerWidth-(this.panel.offsetWidth||540)-8))}px`,
                top:`${Math.max(8,Math.min(rect.top+rect.height+12,window.innerHeight-(this.panel.offsetHeight||120)-8))}px`});
        }
        async run(action){
            const state=this.active;if(!state||!['editing','failed'].includes(state.status)||!state.selected.size||!Object.hasOwn(ACTIONS,action))return;
            if(!this.current(state)){this.close();return;}
            if(state.status==='failed'&&state.action!==action)return;
            this.cancelDrag?.();state.action=action;state.status='running';state.error='';this.update();
            const spec={rows:state.rows,cols:state.cols,xCuts:state.xCuts.slice(),yCuts:state.yCuts.slice(),selected:[...state.selected].sort((a,b)=>a-b),action};
            try{await this.host.run(state.source,spec,state.record);if(this.active===state)this.close();}
            catch(error){if(this.active===state){if(!this.host.isCurrent(state.source)){this.close();return;}state.status='failed';state.error=error.message||'宫格处理未完成，请重试';this.update();}}
        }
        close(){
            const state=this.active;this.cancelDrag?.();this.active=null;this.blankDown=null;this.suppressClick=null;state?.controller.abort();
            if(this.frame!==null)cancelAnimationFrame(this.frame);this.frame=null;
            this.overlay?.remove();this.panel?.remove();this.overlay=this.panel=this.marquee=null;this.cells=this.lines=[];
            if(state?.presenting)this.host.closed?.(state.source);
        }
    }
    const api={Menu,Editor,PRESETS,splitRects,initialCuts,rectsFromCuts,moveCut,menuPlacement,submenuPlacement};
    if(typeof module!=='undefined'&&module.exports)module.exports=api;
    if(root)root.CanvasGridSplit=api;
})(typeof window!=='undefined'?window:globalThis);
