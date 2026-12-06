(function(root){
    'use strict';
    const TOOLS=[['rect','矩形'],['brush','画笔'],['arrow','箭头'],['text','文本'],['eraser','橡皮擦'],['mark','标记'],['fill','实色填充框']];
    const COLORS=['#ffcf24','#ff7a1a','#ff3b5f','#ff1d1d','#8956ff','#4191ff','#ffffff'];
    const HANDLES=['nw','n','ne','e','se','s','sw','w'];
    const ICONS={exit:'<path d="m16 17 5-5-5-5"/><path d="M21 12H9"/><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>',rect:'<rect x="4" y="4" width="16" height="16" rx="2"/>',brush:'<path d="m5 14 9-10 6 5-9 10-7 1 1-6Zm7-8 6 5M5 14l6 5"/>',arrow:'<path d="M5 19 19 5M7 5h12v12"/>',text:'<path d="M5 5h14M12 5v15M9 20h6M5 5v3M19 5v3"/>',eraser:'<path d="m4 14 9-10 7 6-9 10H9l-5-4v-2Zm5-5 7 6M11 20h10"/>',mark:'<path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2"/>',fill:'<rect x="4" y="4" width="16" height="16" rx="2" fill="currentColor"/>',undo:'<path d="M4 4v6h6M4 10a8 8 0 1 1 1 9"/>',redo:'<path d="M20 4v6h-6M20 10a8 8 0 1 0-1 9"/>'};
    const icon=name=>`<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]||''}</svg>`;
    const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
    const copy=value=>JSON.parse(JSON.stringify(value));
    function point(event,rect,bounds){
        return {x:clamp((event.clientX-rect.left)*bounds.width/rect.width,0,bounds.width),
            y:clamp((event.clientY-rect.top)*bounds.height/rect.height,0,bounds.height)};
    }
    function arrowGeometry(item){
        const a=item.points?.[0],tip=item.points?.at(-1);if(!a||!tip)return null;
        const length=Math.hypot(tip.x-a.x,tip.y-a.y);if(!length)return null;
        const ux=(tip.x-a.x)/length,uy=(tip.y-a.y)/length,width=Math.min(item.width||1,length/4);
        const head=Math.min(Math.max(10,width*4)*Math.cos(Math.PI/6),length*.7),spread=head*Math.tan(Math.PI/6);
        const base={x:tip.x-ux*head,y:tip.y-uy*head};
        return {a,tip,base,width,left:{x:base.x-uy*spread,y:base.y+ux*spread},right:{x:base.x+uy*spread,y:base.y-ux*spread}};
    }
    function itemBounds(item,bounds){
        const points=item.points||[{x:item.x,y:item.y}],pad=(item.width||1)/2;
        let x=Math.min(...points.map(p=>p.x))-pad,y=Math.min(...points.map(p=>p.y))-pad;
        let right=Math.max(...points.map(p=>p.x))+pad,bottom=Math.max(...points.map(p=>p.y))+pad;
        if(item.type==='text'){x=item.x;y=item.y;right=x+item.textWidth;bottom=y+item.textHeight;}
        if(item.type==='mark'){x=item.x-item.size/2;y=item.y-item.size/2;right=x+item.size;bottom=y+item.size;}
        if(item.type==='arrow'){
            const arrow=arrowGeometry(item);
            if(arrow){
                const radius=arrow.width/2,{a,base,tip,left:wingLeft,right:wingRight}=arrow;
                x=Math.min(a.x-radius,base.x-radius,tip.x,wingLeft.x,wingRight.x);
                y=Math.min(a.y-radius,base.y-radius,tip.y,wingLeft.y,wingRight.y);
                right=Math.max(a.x+radius,base.x+radius,tip.x,wingLeft.x,wingRight.x);
                bottom=Math.max(a.y+radius,base.y+radius,tip.y,wingLeft.y,wingRight.y);
            }
        }
        x=clamp(x,0,bounds.width);y=clamp(y,0,bounds.height);
        return {x,y,w:Math.max(0,Math.min(bounds.width,right)-x),h:Math.max(0,Math.min(bounds.height,bottom)-y)};
    }
    function pct(box,bounds){return Object.fromEntries(['x','y','w','h'].map(key=>[key,Number((box[key]/(['x','w'].includes(key)?bounds.width:bounds.height)).toFixed(4))]));}
    function segmentDistance(p,a,b){
        const dx=b.x-a.x,dy=b.y-a.y,length=dx*dx+dy*dy,t=length?clamp(((p.x-a.x)*dx+(p.y-a.y)*dy)/length,0,1):0;
        return Math.hypot(p.x-a.x-t*dx,p.y-a.y-t*dy);
    }
    function hitItem(item,p,bounds,tolerance=0){
        const box=itemBounds(item,bounds),near=(a,b)=>segmentDistance(p,a,b)<=tolerance+(item.width||1)/2;
        if(item.type==='text'||item.type==='fill')return p.x>=box.x-tolerance&&p.x<=box.x+box.w+tolerance&&p.y>=box.y-tolerance&&p.y<=box.y+box.h+tolerance;
        if(item.type==='mark')return Math.hypot(p.x-item.x,p.y-item.y)<=item.size/2+tolerance;
        const points=item.points||[];
        if(item.type==='rect'&&points.length>1){
            const a=points[0],b=points.at(-1),c={x:b.x,y:a.y},d={x:a.x,y:b.y};return near(a,c)||near(c,b)||near(b,d)||near(d,a);
        }
        if(item.type==='arrow'&&points.length>1){
            const arrow=arrowGeometry(item);if(!arrow)return false;
            const {a,base,tip:b,left:c,right:d}=arrow;
            const side=(a,b)=>(p.x-b.x)*(a.y-b.y)-(a.x-b.x)*(p.y-b.y),sides=[side(b,c),side(c,d),side(d,b)];
            return segmentDistance(p,a,base)<=tolerance+arrow.width/2
                ||segmentDistance(p,b,c)<=tolerance||segmentDistance(p,c,d)<=tolerance||segmentDistance(p,d,b)<=tolerance
                ||!(sides.some(v=>v<0)&&sides.some(v=>v>0));
        }
        return points.some((a,index)=>near(a,points[index+1]||a));
    }
    function eraseAt(items,p,bounds,tolerance){
        const index=items.findLastIndex(item=>hitItem(item,p,bounds,tolerance));return index<0?items:items.filter((_,i)=>i!==index);
    }
    function textLines(text,width,measure){
        return String(text).split('\n').flatMap(paragraph=>{
            const lines=[];let line='';
            for(const char of paragraph){if(line&&measure(line+char)>width){lines.push(line);line=char;}else line+=char;}
            lines.push(line);return lines;
        });
    }
    const smartFont=size=>`600 ${size}px ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto`;
    function textLayout(ctx,item,text,bounds){
        if(item.smartStyle){
            ctx.font=smartFont(item.size);
            const lines=text.split('\n');
            return {lines,width:Math.max(0,...lines.map(line=>ctx.measureText(line).width)),height:lines.length*item.size*1.2,baseline:item.size};
        }
        ctx.font=`${item.size}px sans-serif`;
        const lines=textLines(text,Math.max(1,(bounds.width-item.x)/(item.scaleX||1)),line=>ctx.measureText(line).width);
        const metrics=ctx.measureText('Mg'),ascent=metrics.fontBoundingBoxAscent??item.size*.8,descent=metrics.fontBoundingBoxDescent??item.size*.2;
        return {lines,width:Math.max(0,...lines.map(line=>ctx.measureText(line).width)),height:lines.length*item.size*1.25,
            baseline:(item.size*1.25-ascent-descent)/2+ascent};
    }
    function transformItem(item,from,to){
        const result=copy(item),sx=to.w/Math.max(1,from.w),sy=to.h/Math.max(1,from.h);
        const move=p=>({x:to.x+(p.x-from.x)*sx,y:to.y+(p.y-from.y)*sy});
        if(item.points)result.points=item.points.map(move);
        if(Number.isFinite(item.x)&&Number.isFinite(item.y))Object.assign(result,move(item));
        if(item.type==='text'){
            result.scaleX=(item.scaleX||1)*sx;result.scaleY=(item.scaleY||1)*sy;result.textWidth=item.textWidth*sx;result.textHeight=item.textHeight*sy;
        }else if(item.type==='mark'){result.size=item.size*Math.min(sx,sy);result.borderWidth=(item.borderWidth||0)*Math.min(sx,sy);result.numberSize=(item.numberSize||20)*Math.min(sx,sy);}
        else result.width=item.width*Math.sqrt(sx*sy);
        return result;
    }
    function resizeBounds(box,handle,dx,dy,bounds,shift=false){
        if(handle==='move')return {...box,x:clamp(box.x+dx,0,Math.max(0,bounds.width-box.w)),y:clamp(box.y+dy,0,Math.max(0,bounds.height-box.h))};
        const result={...box},right=box.x+box.w,bottom=box.y+box.h;
        if(handle.includes('w')){result.x=clamp(box.x+dx,0,right-1);result.w=right-result.x;}
        if(handle.includes('e'))result.w=clamp(box.w+dx,1,bounds.width-box.x);
        if(handle.includes('n')){result.y=clamp(box.y+dy,0,bottom-1);result.h=bottom-result.y;}
        if(handle.includes('s'))result.h=clamp(box.h+dy,1,bounds.height-box.y);
        if(shift){
            const ratio=box.w/box.h,widthFirst=Math.abs(result.w-box.w)>=Math.abs(result.h-box.h)*ratio;
            let w=widthFirst?result.w:result.h*ratio,h=w/ratio;
            const maxW=handle.includes('w')?right:bounds.width-box.x,maxH=handle.includes('n')?bottom:bounds.height-box.y;
            const scale=Math.min(1,maxW/w,maxH/h);w*=scale;h*=scale;
            result.w=w;result.h=h;if(handle.includes('w'))result.x=right-w;if(handle.includes('n'))result.y=bottom-h;
        }
        return result;
    }
    function colorName(color){return ({'#ffcf24':'yellow','#ff7a1a':'orange','#ff3b5f':'pink','#ff1d1d':'red','#8956ff':'purple','#4191ff':'blue','#ffffff':'white'})[String(color||'').toLowerCase()]||color||'';}
    function colorLabel(color){return ({yellow:'黄色',orange:'橙色',pink:'粉色',red:'红色',purple:'紫色',blue:'蓝色',white:'白色'})[colorName(color)]||color;}
    function annotationMeta(items,bounds){
        const annotations=items.filter(item=>item.type!=='eraser').map(item=>{
            const bbox=itemBounds(item,bounds);
            return {id:item.id,type:item.type,color:item.color,colorName:colorName(item.color),bbox,bboxPct:pct(bbox,bounds),
                ...(item.text?{text:item.text}:item.type==='mark'?{text:String(item.number)}:{}),...(item.size?{size:item.size}:{})};
        }).filter(item=>item.bbox.w>0&&item.bbox.h>0);
        if(!annotations.length)return null;
        const x=Math.min(...annotations.map(item=>item.bbox.x)),y=Math.min(...annotations.map(item=>item.bbox.y));
        const bbox={x,y,w:Math.max(...annotations.map(item=>item.bbox.x+item.bbox.w))-x,h:Math.max(...annotations.map(item=>item.bbox.y+item.bbox.h))-y};
        const last=annotations.at(-1);
        return {type:last.type,color:last.color,colorName:last.colorName,image:{w:bounds.width,h:bounds.height},bbox,bboxPct:pct(bbox,bounds),annotations};
    }
    function drawItem(ctx,item,rectangleJoin='miter'){
        ctx.save();ctx.strokeStyle=item.color;ctx.fillStyle=item.color;ctx.lineWidth=item.width||1;ctx.lineCap='round';ctx.lineJoin=item.smartStyle&&item.type==='rect'?rectangleJoin:'round';
        const points=item.points||[],a=points[0],b=points.at(-1);
        if(item.type==='text'){
            ctx.font=item.smartStyle?smartFont(item.size):`${item.size}px sans-serif`;ctx.textBaseline=Number.isFinite(item.baseline)?'alphabetic':'top';ctx.translate(item.x,item.y);ctx.scale(item.scaleX||1,item.scaleY||1);
            (item.lines||item.text.split('\n')).forEach((line,index)=>ctx.fillText(line,0,index*item.size*(item.smartStyle?1.2:1.25)+(item.baseline||0)));
        }else if(item.type==='mark'){
            ctx.beginPath();ctx.arc(item.x,item.y,item.size/2,0,Math.PI*2);ctx.fill();
            ctx.strokeStyle='#ffffff';ctx.lineWidth=item.borderWidth||2.304;ctx.stroke();
            ctx.fillStyle='#ffffff';ctx.font=`700 ${item.numberSize||20}px sans-serif`;ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(String(item.number),item.x,item.y);
        }else if(a&&b){
            if(item.type==='rect'||item.type==='fill'){
                const rect=[Math.min(a.x,b.x),Math.min(a.y,b.y),Math.abs(b.x-a.x),Math.abs(b.y-a.y)];
                if(item.type==='fill')ctx.fillRect(...rect);else if(item.smartStyle)ctx.strokeRect(...rect);else {ctx.beginPath();ctx.roundRect(...rect,Math.min(item.width/2,rect[2]/2,rect[3]/2));ctx.stroke();}
            }else if(item.type==='arrow'){
                const arrow=arrowGeometry(item);
                if(arrow){
                    // Keep the round shaft cap inside the head, never at or beyond its sharp tip.
                    ctx.lineWidth=arrow.width;ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(arrow.base.x,arrow.base.y);ctx.stroke();
                    ctx.beginPath();ctx.moveTo(b.x,b.y);ctx.lineTo(arrow.left.x,arrow.left.y);
                    ctx.lineTo(arrow.right.x,arrow.right.y);ctx.closePath();ctx.fill();
                }
            }else{
                if(item.type==='eraser')ctx.globalCompositeOperation='destination-out';
                ctx.beginPath();ctx.moveTo(a.x,a.y);
                for(const p of points.slice(1))ctx.lineTo(p.x,p.y);
                if(points.length===1){ctx.lineTo(a.x+.01,a.y+.01);}ctx.stroke();
            }
        }
        ctx.restore();
    }
    class History {
        constructor(){this.items=[];this.undoStack=[];this.redoStack=[];}
        commit(items){this.undoStack.push(copy(this.items));this.items=copy(items);this.redoStack=[];}
        undo(){if(!this.undoStack.length)return false;this.redoStack.push(copy(this.items));this.items=this.undoStack.pop();return true;}
        redo(){if(!this.redoStack.length)return false;this.undoStack.push(copy(this.items));this.items=this.redoStack.pop();return true;}
    }
    function readImage(url,signal){
        return new Promise((resolve,reject)=>{
            const image=new Image();image.crossOrigin='anonymous';
            const clear=()=>{image.onload=image.onerror=null;signal.removeEventListener('abort',abort);};
            const abort=()=>{clear();image.src='';reject(new Error('标注已取消'));};
            image.onload=()=>{clear();resolve(image);};image.onerror=()=>{clear();reject(new Error('无法读取原图，请重新打开标注'));};
            signal.addEventListener('abort',abort,{once:true});if(signal.aborted){abort();return;}image.src=url;
        });
    }
    class Editor {
        constructor(host){
            this.host=host;this.active=null;this.frame=null;this.serial=0;
            this.keydown=event=>{
                if(!this.active)return;
                if(event.isComposing||event.keyCode===229||this.active.textComposing)return;
                if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();if(this.textEditor)this.cancelText();else this.cancel();return;}
                if(event.target?.closest?.('input,textarea,[contenteditable="true"]'))return;
                if(this.host.smartCanvas&&['Delete','Backspace'].includes(event.key)){
                    event.preventDefault();event.stopImmediatePropagation();
                    const state=this.active;if(state.selectedId){this.commit(state.history.items.filter(item=>item.id!==state.selectedId));state.selectedId=null;this.syncSelection();}
                    return;
                }
                if((event.ctrlKey||event.metaKey)&&['z','y'].includes(event.key.toLowerCase())){
                    event.preventDefault();event.stopImmediatePropagation();this.undo(event.key.toLowerCase()==='y'||event.shiftKey);return;
                }
            };
            this.pointerdown=event=>{
                if(this.host.smartCanvas&&this.active&&!event.target.closest?.('.canvas-annotate-colors'))this.hidePalette();
                this.blankDown=this.active&&event.button===0&&this.host.isBlankTarget?.(event.target)?{state:this.active,x:event.clientX,y:event.clientY}:null;
            };
            this.blankClick=event=>{
                const down=this.blankDown;this.blankDown=null;
                if(down?.state===this.active&&event.button===0&&this.host.isBlankTarget?.(event.target)&&Math.hypot(event.clientX-down.x,event.clientY-down.y)<=4)this.cancel();
            };
            document.addEventListener('keydown',this.keydown,true);document.addEventListener('pointerdown',this.pointerdown,true);document.addEventListener('click',this.blankClick,true);
        }
        current(state){return this.active===state&&this.host.isCurrent(state.source);}
        async open(source){
            if(this.active?.source.key===source.key&&this.current(this.active))return;this.close();if(!this.host.isCurrent(source))return;
            const state={source,status:'loading',history:new History(),tool:'brush',color:'#ff1d1d',width:8,size:34,error:'',record:{},controller:new AbortController()};
            if(this.host.smartCanvas)Object.assign(state,{color:'#ff0000',width:4,size:22});
            this.active=state;
            try{
                state.image=await readImage(this.host.imageUrl?.(source.url)||source.url,state.controller.signal);
                if(!this.current(state)){if(this.active===state)this.close();return;}
                if(this.host.smartCanvas && state.image.naturalWidth*state.image.naturalHeight>25000000)throw Error('请选择不超过 2500 万像素的图片');
                state.bounds={width:state.image.naturalWidth,height:state.image.naturalHeight};state.status='editing';
                this.mount();this.host.opened?.(source);state.presenting=true;this.sync();
                const tick=()=>{if(this.active!==state)return;if(!this.host.isCurrent(source)){this.close();return;}this.sync();this.frame=requestAnimationFrame(tick);};
                this.frame=requestAnimationFrame(tick);
            }catch(error){if(this.active===state){this.close();this.host.error?.(error.message);}}
        }
        mount(){
            const state=this.active;
            this.overlay=document.createElement('div');this.overlay.className='canvas-annotate-overlay';
            const image=document.createElement('img');image.src=state.image.src;image.alt='标注原图';image.draggable=false;
            this.surface=document.createElement('canvas');this.surface.width=state.bounds.width;this.surface.height=state.bounds.height;
            this.surface.setAttribute('aria-label','标注画面');this.overlay.append(image,this.surface);
            this.surface.addEventListener('pointerdown',event=>this.draw(event));
            this.surface.addEventListener('dblclick',event=>this.editText(event));
            this.surface.addEventListener('pointermove',event=>{
                if(this.cancelDrag||!this.current(state))return;const rect=this.host.getRect(state.source);if(!rect?.width||!rect?.height)return;
                const p=point(event,rect,state.bounds),hit=state.tool!=='eraser'&&state.history.items.some(item=>hitItem(item,p,state.bounds,3*state.bounds.width/rect.width));
                this.surface.style.cursor=hit?'move':state.tool==='text'?'text':'crosshair';
            });
            this.selection=document.createElement('div');this.selection.className='canvas-annotate-selection';this.selection.hidden=true;
            for(const handle of HANDLES){
                const button=document.createElement('button');button.type='button';button.className=`canvas-annotate-handle ${handle}`;button.setAttribute('aria-label',`缩放标注${handle}`);
                button.addEventListener('pointerdown',event=>this.transform(event,handle));this.selection.appendChild(button);
            }
            this.overlay.appendChild(this.selection);
            this.panel=document.createElement('section');this.panel.className='canvas-annotate-toolbar';this.panel.setAttribute('aria-label','标注工具');this.panel.setAttribute('role','toolbar');
            this.panel.innerHTML=this.host.toolbar?.()??`<button type="button" data-annotate-exit aria-label="退出标注">${icon('exit')}<span>退出</span></button><i class="canvas-annotate-divider"></i>${TOOLS.map(([tool,label])=>`<button type="button" data-annotate-tool="${tool}" title="${label}" aria-label="${label}" aria-pressed="${tool===state.tool}">${icon(tool)}</button>`).join('')}<div class="canvas-annotate-colors"><button type="button" data-annotate-palette title="颜色" aria-label="颜色" aria-expanded="false"><i class="canvas-annotate-color-dot"></i></button><div class="canvas-annotate-palette" hidden>${COLORS.map(color=>`<button type="button" data-annotate-color="${color}" style="--swatch:${color}" title="${colorLabel(color)}" aria-label="${colorLabel(color)}"></button>`).join('')}<label title="自定义颜色" aria-label="自定义颜色"><span>＋</span><input type="color" aria-label="自定义标注颜色" value="${state.color}"></label></div></div><i class="canvas-annotate-divider"></i><button type="button" data-annotate-undo title="撤销" aria-label="撤销">${icon('undo')}</button><button type="button" data-annotate-redo title="反撤销" aria-label="反撤销">${icon('redo')}</button><button type="button" data-annotate-save>保存</button><p class="canvas-annotate-error" role="status" hidden></p>`;
            for(const element of [this.overlay,this.panel])for(const name of ['pointerdown','mousedown','click','dblclick'])element.addEventListener(name,event=>event.stopPropagation());
            this.panel.addEventListener('wheel',event=>event.stopPropagation());
            this.panel.querySelector('[data-annotate-exit]').onclick=()=>this.cancel();this.panel.querySelector('[data-annotate-save]').onclick=()=>this.complete();
            this.panel.querySelector('[data-annotate-undo]').onclick=()=>this.undo();this.panel.querySelector('[data-annotate-redo]').onclick=()=>this.undo(true);
            this.panel.querySelectorAll('[data-annotate-tool]').forEach(button=>button.onclick=()=>this.setTool(button.dataset.annotateTool));
            this.panel.querySelector('[data-annotate-palette]').onclick=()=>{
                const palette=this.panel.querySelector('.canvas-annotate-palette');palette.hidden=!palette.hidden;this.panel.querySelector('[data-annotate-palette]').setAttribute('aria-expanded',String(!palette.hidden));
            };
            this.panel.querySelectorAll('[data-annotate-color]').forEach(button=>button.onclick=()=>this.setColor(button.dataset.annotateColor));
            const custom=this.panel.querySelector('input[type=color]');if(custom)custom.oninput=event=>this.setColor(event.target.value);
            const width=this.panel.querySelector('input[type=range]');if(width)width.oninput=()=>{state.width=width.valueAsNumber;this.updateControls();};
            if(this.host.smartCanvas){this.panel.classList.add('smart-mark-tools');this.overlay.classList.add('smart-mark-image');}
            document.body.append(this.overlay,this.panel);this.updateControls();this.render();
        }
        setTool(tool){
            const state=this.active;if(!state||state.status!=='editing'||!TOOLS.some(item=>item[0]===tool))return;
            if(this.finishText()===false)return;state.tool=tool;this.hidePalette();this.updateControls();
        }
        setColor(color){
            const state=this.active;if(!state||state.status!=='editing')return;
            state.color=color;this.hidePalette();this.updateControls();
        }
        hidePalette(){const palette=this.panel?.querySelector('.canvas-annotate-palette');if(palette)palette.hidden=true;this.panel?.querySelector('[data-annotate-palette]')?.setAttribute('aria-expanded','false');}
        render(){
            const state=this.active;if(!state||!this.surface)return;
            const ctx=this.surface.getContext('2d');ctx.clearRect(0,0,state.bounds.width,state.bounds.height);
            const items=state.draftItems||state.history.items;
            const rectangleJoin=items.some(item=>item.type==='brush')?'round':'miter';
            if(this.host.smartCanvas){
                for(const type of ['brush','rect','text'])for(const item of items)if(item.type===type&&item.id!==state.text?.id)drawItem(ctx,item,rectangleJoin);
            }else for(const item of items)if(item.id!==state.text?.id)drawItem(ctx,item);
            if(state.draft)drawItem(ctx,state.draft,rectangleJoin);
            this.syncSelection();
        }
        updateControls(){
            const state=this.active;if(!state||!this.panel)return;
            const editing=state.status==='editing';this.panel.querySelectorAll('button,input').forEach(button=>button.disabled=!editing);
            this.panel.querySelector('[data-annotate-exit]').disabled=false;
            this.panel.querySelectorAll('[data-annotate-tool]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.annotateTool===state.tool)));
            this.panel.querySelector('[data-annotate-undo]').disabled=!editing||!state.history.undoStack.length;
            this.panel.querySelector('[data-annotate-redo]').disabled=!editing||!state.history.redoStack.length;
            const save=this.panel.querySelector('[data-annotate-save]');save.disabled=state.status==='saving'||(!state.history.items.some(item=>item.type!=='eraser')&&!this.textEditor?.value.trim());
            save.textContent=state.status==='saving'?'保存中…':state.status==='save_failed'?'重试保存':'保存';
            this.panel.querySelector('.canvas-annotate-color-dot').style.background=state.color;
            this.panel.querySelectorAll('[data-annotate-color]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.annotateColor===state.color)));
            if(this.host.smartCanvas){
                save.disabled=state.status==='saving';
                this.panel.style.setProperty('--mark-width-fill',((state.width-1)/39*52+6)+'px');
            }
            const error=this.panel.querySelector('.canvas-annotate-error');error.textContent=state.error;error.hidden=!state.error;
        }
        sync(){
            const state=this.active;if(!state||!this.overlay||!this.panel)return;
            const rect=this.host.getRect(state.source);if(!rect?.width||!rect?.height)return;
            Object.assign(this.overlay.style,{left:`${rect.left}px`,top:`${rect.top}px`,width:`${rect.width}px`,height:`${rect.height}px`});
            const width=this.panel.offsetWidth||520,height=this.panel.offsetHeight||44;
            Object.assign(this.panel.style,{left:`${Math.max(8,Math.min(rect.left+(rect.width-width)/2,window.innerWidth-width-8))}px`,top:`${Math.max(8,Math.min(rect.top-height-12,window.innerHeight-height-8))}px`});
            this.host.positionToolbar?.(this.panel,rect);
            this.syncSelection();
            this.syncText(rect);
        }
        syncText(rect=this.host.getRect(this.active?.source)){
            const state=this.active;if(!this.textEditor||!state?.text||!rect?.width||!rect?.height)return;
            const item=state.text,layout=textLayout(this.surface.getContext('2d'),item,this.textEditor.value,state.bounds);
            const sx=rect.width/state.bounds.width,sy=rect.height/state.bounds.height;
            Object.assign(this.textEditor.style,{left:`${item.x*sx}px`,top:`${item.y*sy}px`,fontSize:`${item.size}px`,
                width:`${Math.max(2,layout.width)+.01}px`,height:`${layout.height}px`,transform:`scale(${sx*(item.scaleX||1)}, ${sy*(item.scaleY||1)})`});
        }
        syncSelection(){
            const state=this.active;if(!state||!this.selection)return;
            const item=(state.draftItems||state.history.items).find(item=>item.id===state.selectedId);
            this.selection.hidden=!item||Boolean(state.text);if(!item)return;
            const rect=this.host.getRect(state.source);if(!rect?.width||!rect?.height)return;
            const box=itemBounds(item,state.bounds),sx=rect.width/state.bounds.width,sy=rect.height/state.bounds.height;
            Object.assign(this.selection.style,{left:`${box.x*sx}px`,top:`${box.y*sy}px`,width:`${box.w*sx}px`,height:`${box.h*sy}px`});
        }
        draw(event){
            const state=this.active;if(!state||state.status!=='editing'||event.button!==0)return;
            const rect=this.host.getRect(state.source);if(!rect?.width||!rect?.height)return;
            event.preventDefault();event.stopPropagation();if(this.finishText()===false)return;this.hidePalette();
            if(this.host.smartCanvas)this.cancelDrag?.();
            const start=point(event,rect,state.bounds),scale=state.bounds.width/rect.width;
            if(state.tool==='eraser'){this.erase(event,start,scale);return;}
            const hit=state.history.items.findLast(item=>hitItem(item,start,state.bounds,3*scale));
            if(hit){state.selectedId=hit.id;this.syncSelection();this.transform(event,'move');return;}
            state.selectedId=null;this.syncSelection();
            const inkScale=rect.inkScale??scale;
            if(state.tool==='text'){this.beginText(start,inkScale);return;}
            const item={id:`ann_${Date.now()}_${++this.serial}`,type:state.tool,color:state.color,width:state.width*inkScale,smartStyle:Boolean(this.host.smartCanvas),points:[start]};
            if(state.tool==='mark'){
                Object.assign(item,{x:start.x,y:start.y,size:38.4*scale,borderWidth:2.304*scale,numberSize:20*scale,number:1+Math.max(0,...state.history.items.filter(item=>item.type==='mark').map(item=>item.number))});this.commit([...state.history.items,item]);return;
            }
            const element=event.currentTarget;state.draft=item;this.render();element.setPointerCapture(event.pointerId);
            const sampledShape=this.host.smartCanvas&&(item.type==='brush'||item.type==='rect');
            const otherPointer=next=>sampledShape&&next.pointerId!==event.pointerId;
            const move=next=>{
                if(otherPointer(next)||!this.current(state))return;const live=this.host.getRect(state.source);if(!live?.width||!live?.height)return;
                const end=point(next,live,state.bounds);
                if(['brush','eraser'].includes(item.type))item.points.push(end);else item.points=[start,end];this.render();
            };
            const cleanup=()=>{
                element.removeEventListener('pointermove',move);element.removeEventListener('pointerup',end);element.removeEventListener('pointercancel',interrupted);element.removeEventListener('lostpointercapture',lostCapture);
                if(sampledShape)element.removeEventListener('pointerleave',end);
                if(element.hasPointerCapture?.(event.pointerId))element.releasePointerCapture(event.pointerId);this.cancelDrag=null;
            };
            const end=next=>{
                if(otherPointer(next))return;
                if(!sampledShape)move(next);
                state.draft=null;cleanup();
                const last=item.points.at(-1),visible=item.type==='brush'||(item.type==='arrow'?Math.hypot(last.x-start.x,last.y-start.y)>.5:Math.abs(last.x-start.x)>.5&&Math.abs(last.y-start.y)>.5);
                const distinct=item.points.some(p=>p.x!==start.x||p.y!==start.y);
                const largeEnough=item.type==='rect'?Math.abs(last.x-start.x)>=2*inkScale&&Math.abs(last.y-start.y)>=2*inkScale:distinct;
                if(this.current(state)&&visible&&(!this.host.smartCanvas||largeEnough))this.commit([...state.history.items,item]);else this.render();
            };
            const cancel=()=>{state.draft=null;cleanup();this.render();};this.cancelDrag=cancel;
            const interrupted=sampledShape?end:cancel;
            const lostCapture=next=>{if(!otherPointer(next))cancel();};
            element.addEventListener('pointermove',move);element.addEventListener('pointerup',end);element.addEventListener('pointercancel',interrupted);element.addEventListener('lostpointercapture',lostCapture);
            if(sampledShape)element.addEventListener('pointerleave',end);
        }
        transform(event,handle){
            const state=this.active;if(!state||state.status!=='editing'||event.button!==0)return;
            const item=state.history.items.find(item=>item.id===state.selectedId),rect=this.host.getRect(state.source);if(!item||!rect?.width||!rect?.height)return;
            event.preventDefault();event.stopPropagation();
            const initial=point(event,rect,state.bounds),box=itemBounds(item,state.bounds),element=event.currentTarget;let changed=false;
            element.setPointerCapture(event.pointerId);
            const move=next=>{
                if(!this.current(state))return;const live=this.host.getRect(state.source);if(!live?.width||!live?.height)return;
                const current=point(next,live,state.bounds),dx=current.x-initial.x,dy=current.y-initial.y;changed=changed||Math.hypot(dx,dy)>.5;
                if(!changed)return;const transformed=transformItem(item,box,resizeBounds(box,handle,dx,dy,state.bounds,next.shiftKey||['text','mark'].includes(item.type)));
                state.draftItems=state.history.items.map(existing=>existing===item?transformed:existing);this.render();
            };
            const cleanup=()=>{
                element.removeEventListener('pointermove',move);element.removeEventListener('pointerup',end);element.removeEventListener('pointercancel',cancel);element.removeEventListener('lostpointercapture',cancel);
                if(element.hasPointerCapture?.(event.pointerId))element.releasePointerCapture(event.pointerId);this.cancelDrag=null;
            };
            const end=next=>{move(next);const items=state.draftItems;state.draftItems=null;cleanup();if(this.current(state)&&changed&&items)this.commit(items);else this.render();};
            const cancel=()=>{state.draftItems=null;cleanup();this.render();};this.cancelDrag=cancel;
            element.addEventListener('pointermove',move);element.addEventListener('pointerup',end);element.addEventListener('pointercancel',cancel);element.addEventListener('lostpointercapture',cancel);
        }
        erase(event,start,scale){
            const state=this.active,element=event.currentTarget;state.draftItems=eraseAt(state.history.items,start,state.bounds,4*scale);this.render();element.setPointerCapture(event.pointerId);
            const move=next=>{
                if(!this.current(state))return;const rect=this.host.getRect(state.source);if(!rect?.width||!rect?.height)return;
                state.draftItems=eraseAt(state.draftItems,point(next,rect,state.bounds),state.bounds,4*state.bounds.width/rect.width);this.render();
            };
            const cleanup=()=>{
                element.removeEventListener('pointermove',move);element.removeEventListener('pointerup',end);element.removeEventListener('pointercancel',cancel);element.removeEventListener('lostpointercapture',cancel);
                if(element.hasPointerCapture?.(event.pointerId))element.releasePointerCapture(event.pointerId);this.cancelDrag=null;
            };
            const end=()=>{const items=state.draftItems;state.draftItems=null;cleanup();if(this.current(state)&&items!==state.history.items)this.commit(items);else this.render();};
            const cancel=()=>{state.draftItems=null;cleanup();this.render();};this.cancelDrag=cancel;
            element.addEventListener('pointermove',move);element.addEventListener('pointerup',end);element.addEventListener('pointercancel',cancel);element.addEventListener('lostpointercapture',cancel);
        }
        editText(event){
            const state=this.active;if(!state||state.status!=='editing'||event.button!==0||state.textComposing)return;
            const rect=this.host.getRect(state.source);if(!rect?.width||!rect?.height)return;
            const p=point(event,rect,state.bounds),item=state.history.items.findLast(item=>hitItem(item,p,state.bounds));
            if(item?.type!=='text')return;
            event.preventDefault();event.stopPropagation();this.finishText();this.cancelDrag?.();this.beginText(p,state.bounds.width/rect.width,item);
        }
        beginText(position,scale,existing=null){
            const state=this.active;state.text=existing?copy(existing):{id:`ann_${Date.now()}_${++this.serial}`,type:'text',x:position.x,y:position.y,size:state.size*scale,color:state.color};
            if(this.host.smartCanvas&&!existing){state.text.smartStyle=true;state.text.size=Math.max(1,Math.round(state.text.size));state.text.y-=state.text.size;}
            state.textComposing=false;state.textBlurPending=false;
            const input=document.createElement('textarea');this.textEditor=input;input.className='canvas-annotate-text';input.setAttribute('aria-label','标注文案');
            input.style.color=state.text.color;input.style.setProperty('--canvas-annotate-text-color',state.text.color);input.rows=1;input.value=existing?.text||'';input.spellcheck=false;
            input.addEventListener('keydown',event=>{
                event.stopPropagation();
                if(this.host.smartCanvas&&event.key==='Enter'&&(event.ctrlKey||event.metaKey)&&!event.isComposing){event.preventDefault();this.finishText();}
            });
            input.addEventListener('input',()=>{this.syncText();this.updateControls();});
            input.addEventListener('compositionstart',()=>{state.textComposing=true;});
            input.addEventListener('compositionend',()=>{state.textComposing=false;if(this.active!==state||this.textEditor!==input)return;this.syncText();if(state.textBlurPending)this.finishText();});
            input.addEventListener('blur',()=>{if(this.active!==state||this.textEditor!==input)return;if(state.textComposing)state.textBlurPending=true;else this.finishText();});
            this.overlay.appendChild(input);this.render();this.syncText();this.updateControls();input.focus();
        }
        finishText(){
            const state=this.active;if(!state?.text||!this.textEditor)return;
            if(state.textComposing)return false;
            const input=this.textEditor,text=input.value,item=state.text,existing=state.history.items.find(value=>value.id===item.id);
            this.textEditor=null;state.text=null;state.textBlurPending=false;input.remove();
            if(!text.trim()||existing?.text===text){this.render();this.updateControls();return;}
            const layout=textLayout(this.surface.getContext('2d'),item,text,state.bounds);
            Object.assign(item,{text,lines:layout.lines,baseline:layout.baseline,textWidth:layout.width*(item.scaleX||1),textHeight:layout.height*(item.scaleY||1)});
            this.commit(existing?state.history.items.map(value=>value.id===item.id?item:value):[...state.history.items,item]);
        }
        cancelText(){
            const state=this.active;if(!state?.text||!this.textEditor)return;
            const input=this.textEditor;this.textEditor=null;state.text=null;state.textComposing=false;state.textBlurPending=false;input.remove();
            this.render();this.updateControls();
        }
        commit(items){
            const state=this.active;if(!state||state.status!=='editing')return;
            state.history.commit(items);if(this.host.smartCanvas&&state.history.undoStack.length>29)state.history.undoStack.shift();state.record={};state.error='';this.render();this.updateControls();
        }
        undo(redo=false){
            const state=this.active;if(!state||state.status!=='editing')return;
            if(this.finishText?.()===false)return;this.cancelDrag?.();
            if(state.history[redo?'redo':'undo']()){state.record={};state.error='';this.render();this.updateControls();}
        }
        async complete(){
            const state=this.active;if(!state||!['editing','save_failed'].includes(state.status)||!this.current(state))return;
            if(this.finishText?.()===false)return;this.cancelDrag?.();if(!this.host.smartCanvas&&!state.history.items.some(item=>item.type!=='eraser'))return;
            state.status='saving';state.error='';this.updateControls();
            try{
                const record=state.record,{width,height}=state.bounds;
                if(!record.blob){
                    const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
                    const ctx=canvas.getContext('2d');
                    if(this.host.smartCanvas){ctx.fillStyle='#fff';ctx.fillRect(0,0,width,height);}
                    ctx.drawImage(state.image,0,0,width,height);
                    if(this.host.smartCanvas){
                        const rectangleJoin=state.history.items.some(item=>item.type==='brush')?'round':'miter';
                        for(const type of ['brush','rect','text'])for(const item of state.history.items)if(item.type===type)drawItem(ctx,item,rectangleJoin);
                    }else{
                        const layer=document.createElement('canvas');layer.width=width;layer.height=height;
                        const draw=layer.getContext('2d');for(const item of state.history.items)drawItem(draw,item);ctx.drawImage(layer,0,0);
                    }
                    record.blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
                    if(!record.blob)throw new Error('无法保存标注结果，请重试');
                    if(this.host.smartCanvas&&record.blob.size>20*1024*1024){
                        const smaller=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.92));
                        if(smaller?.type==='image/jpeg'&&smaller.size>0&&smaller.size<record.blob.size)record.blob=smaller;
                    }
                    record.metadata={cleanReferenceUrl:state.source.cleanReferenceUrl||state.source.url,
                        cleanReferenceName:state.source.cleanReferenceName||state.source.name||'图片',annotationMeta:annotationMeta(state.history.items,state.bounds)};
                }
                if(!this.current(state)){if(this.active===state)this.close();return;}
                if(!record.file){
                    const extension=record.blob.type==='image/jpeg'?'jpg':'png';
                    record.file=await this.host.upload(record.blob,`${String(state.source.name||'图片').replace(/\.[^.]+$/,'')}_标注.${extension}`);
                    if(!record.file?.url)throw new Error('标注结果上传失败，请重试');
                }
                if(!this.current(state)){if(this.active===state)this.close();return;}
                await this.host.save(state.source,record.file,width,height,record,record.metadata);
                if(this.active===state)this.close();
            }catch(error){if(this.active===state){state.status='save_failed';state.error=error.message||'标注结果未保存，请重试';this.updateControls();}}
        }
        cancel(){this.close();}
        close(){
            const state=this.active;this.cancelDrag?.();this.active=null;this.blankDown=null;this.textEditor?.remove();this.textEditor=null;
            state?.controller.abort();if(state?.presenting)this.host.closed?.(state.source);
            this.overlay?.remove();this.panel?.remove();this.overlay=this.panel=this.surface=this.selection=null;
            if(this.frame!==null)cancelAnimationFrame(this.frame);this.frame=null;
        }
    }
    const api={TOOLS,COLORS,point,itemBounds,hitItem,eraseAt,textLines,textLayout,transformItem,resizeBounds,annotationMeta,drawItem,History,Editor};
    if(typeof module!=='undefined'&&module.exports)module.exports=api;
    if(root)root.CanvasAnnotate=api;
})(typeof window!=='undefined'?window:globalThis);
