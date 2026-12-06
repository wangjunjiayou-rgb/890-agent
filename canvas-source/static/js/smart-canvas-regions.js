import {toolDialog,acceptTool,localPoint} from './smart-canvas-model-tools.js';
import {paintMaskEditor} from './smart-canvas-mask.js';
import {moveSelectedPixels} from './smart-canvas-element-move.js';

const labels={replace:'元素编辑',redraw:'重绘',erase:'擦除',layers:'图层分离',cutout:'抠图'};
const clamp=v=>Math.min(1,Math.max(0,v));
function bounds(a,b){return {x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),w:Math.abs(a.x-b.x),h:Math.abs(a.y-b.y)};}
function shapeBounds(shape){
    if(shape.rect)return shape.rect;
    const x=shape.points.map(p=>p.x),y=shape.points.map(p=>p.y),r=shape.radius;
    const rx=r*Math.min(1,1/shape.aspect),ry=r*Math.min(1,shape.aspect);
    const x0=clamp(Math.min(...x)-rx),y0=clamp(Math.min(...y)-ry);
    return {x:x0,y:y0,w:clamp(Math.max(...x)+rx)-x0,h:clamp(Math.max(...y)+ry)-y0};
}
export function parseElement(text,point,width,height){
    let obj;
    try{obj=JSON.parse(String(text).trim().replace(/^```(?:json)?\s*|\s*```$/gi,''));}
    catch{throw Error('未能读取识别结果，请重试或框选元素。');}
    if(typeof obj?.label!=='string' || !obj.label.trim() || obj.label.trim()==='无')throw Error('未识别到元素，请改用框选或画笔。');
    const coords=obj.box;
    if(!Array.isArray(coords) || coords.length!==4 || !coords.every(Number.isFinite))throw Error('识别未返回有效边界，请框选元素。');
    const [l,t,r,b]=coords.map(x=>clamp(x/1000));
    if(r<=l || b<=t || point.x<l-.02 || point.x>r+.02 || point.y<t-.02 || point.y>b+.02)
        throw Error('识别区域与点位不符，请直接框选。');
    // Leave surrounding pixels for a replacement's contour and edge blending.
    const shortEdge=Math.min(width,height);
    const pad=Math.min(shortEdge*.12,Math.max(shortEdge*.09,(r-l)*width*.35,(b-t)*height*.35));
    const dx=pad/width,dy=pad/height;
    const x=clamp(l-dx),y=clamp(t-dy);
    return {label:obj.label.trim().slice(0,64),rect:{x,y,w:clamp(r+dx)-x,h:clamp(b+dy)-y},feather:pad*.16/shortEdge};
}
function shapePath(ctx,shape,w,h,destination){
    ctx.save();
    if(destination){
        const b=shapeBounds(shape);
        ctx.translate(destination.x*w,destination.y*h);
        ctx.scale(destination.w/b.w,destination.h/b.h);
        ctx.translate(-b.x*w,-b.y*h);
    }
    if(shape.rect){
        const r=shape.rect,f=(shape.feather || 0)*Math.min(w,h);
        if(f){
            ctx.beginPath();ctx.rect(r.x*w,r.y*h,r.w*w,r.h*h);ctx.clip();ctx.filter='blur('+f/2+'px)';
        }
        ctx.fillRect(r.x*w+f,r.y*h+f,r.w*w-2*f,r.h*h-2*f);
    }
    else{
        ctx.lineWidth=2*shape.radius*Math.min(w,h);ctx.lineJoin=ctx.lineCap='round';
        const pts=shape.points;ctx.beginPath();ctx.moveTo(pts[0].x*w,pts[0].y*h);
        for(const p of pts.slice(1))ctx.lineTo(p.x*w,p.y*h);
        if(pts.length===1){ctx.lineTo(pts[0].x*w+.01,pts[0].y*h);}
        ctx.stroke();
    }
    ctx.restore();
}
function promptFor(item){
    const r=shapeBounds(item.shape),pos='原图从左 '+Math.round((r.x+r.w/2)*100)+'%、从上 '+Math.round((r.y+r.h/2)*100)+'% 的'+item.shape.label;
    if(item.target){
        const t=item.target;
        return pos+'已定位到从左 '+Math.round((t.x+t.w/2)*100)+'%、从上 '+Math.round((t.y+t.h/2)*100)+'% 的位置，目标范围为画面宽 '+Math.round(t.w*100)+'%、高 '+Math.round(t.h*100)+'%。保留原造型，只保留一个该物体，并自然补回旧位置背景。'+item.text;
    }
    return pos+'：'+item.text;
}
function inlineEditor(host,img){
    const d=document.createElement('dialog');
    d.className='sc-model-tool node-element-editor';d.setAttribute('aria-label','元素编辑');
    d.innerHTML='<header><button data-close type="button" aria-label="关闭元素编辑">× 元素编辑</button><div class="mt-chips" data-select></div><label data-brush>笔刷大小<input type="range" min="1" max="20" value="6"></label><button data-undo type="button" aria-label="撤销" title="撤销"><i data-lucide="undo-2"></i></button></header>'+
        '<div class="mt-region-stage"><canvas aria-label="图片选区"></canvas><span class="mt-hint">标记你想要修改的对象</span></div>'+
        '<div class="mt-selection-tools"><div data-actions class="mt-chips"></div><label data-text><span>修改要求</span><textarea rows="1"></textarea></label><button data-add aria-label="加入编辑队列">添加</button></div>'+
        '<footer><div class="mt-count"></div><ol class="mt-queue"></ol><div class="mt-commit"><button data-cancel>取消</button><button data-ok>生成</button></div><output class="mt-status" role="status"></output></footer>';
    let article,returnFocus=false,finish;
    const closed=new Promise(resolve=>{finish=resolve;});
    const keys=new AbortController();
    const close=()=>{if(d.dataset.busy)return false;if(d.open)d.close();return true;};
    const session={
        close,
        viewport(){},
        mount(){
            const current=host.article(),frame=current?.querySelector(':scope > .frame');
            if(!frame){close();return;}
            if(article!==current){
                article?.classList.remove('editing-element');article=current;
                article.classList.add('editing-element');article.append(d);
            }
            const width=Math.min(frame.clientWidth,frame.clientHeight*img.width/img.height);
            Object.assign(d.style,{width:width+'px',height:width*img.height/img.width+'px',
                left:frame.offsetLeft+frame.offsetWidth/2+'px',top:frame.offsetTop+frame.offsetHeight/2+'px'});
        }
    };
    if(!host.open(session))return null;
    session.mount();if(!article){host.closed(session,false);return null;}
    d.addEventListener('close',()=>{
        keys.abort();article?.classList.remove('editing-element');d.remove();host.closed(session,returnFocus);finish();
    },{once:true});
    function cancel(){returnFocus=true;close();}
    d.querySelector('[data-close]').onclick=d.querySelector('[data-cancel]').onclick=cancel;
    window.addEventListener('keydown',e=>{
        if(e.key==='Escape' && !e.isComposing){e.preventDefault();e.stopImmediatePropagation();cancel();}
    },{capture:true,signal:keys.signal});
    d.oncontextmenu=e=>{e.preventDefault();e.stopPropagation();};
    d.addEventListener('pointerdown',e=>{if(e.button===0&&!host.panning())e.stopPropagation();});
    d.show();return {d,closed,status:d.querySelector('.mt-status')};
}

export async function regionEditor(source,mode,upload,deliver,recognize,host){
    const img=new Image();img.src=source.url;await img.decode();
    if(img.width*img.height>25000000)throw Error('请选择不超过 2500 万像素的来源图');
    if(mode==='redraw' || mode==='erase')return paintMaskEditor(img,source,mode,upload,deliver);
    const split=mode==='layers';
    if((split||mode==='cutout') && img.width*img.height<262144)throw Error('分层和抠图需要至少 262144 像素');
    if(mode==='cutout')return deliver({mode,source:source.url,regions:[],prompt:'保留主体，去除背景。'});
    const ui=host?inlineEditor(host,img):toolDialog(labels[mode],`<div class="mt-columns"><div class="mt-region-stage"><canvas aria-label="图片选区"></canvas></div>
        <section><div class="mt-chips" data-select></div><label data-brush>笔刷大小 <input type="range" min="1" max="20" value="6"></label>
        <div data-actions class="mt-chips"></div><label data-text><span>修改要求</span><textarea rows="3"></textarea></label>
        <button data-add>加入编辑队列</button><ol class="mt-queue"></ol></section></div><footer><button data-ok></button></footer>`);
    if(!ui)return;const {d,closed,status}=ui;
    const canvas=d.querySelector('canvas'),edges=globalThis.CanvasLayerSplit,ok=d.querySelector('[data-ok]'),add=d.querySelector('[data-add]'),txt=d.querySelector('textarea');
    const displayScale=Math.min(1,1100/img.width,800/img.height);canvas.width=Math.max(1,Math.round(img.width*displayScale));canvas.height=Math.max(1,Math.round(img.height*displayScale));
    const ctx=canvas.getContext('2d'),queue=[];
    let tool=split?'box':mode==='replace'?'point':'brush',action='change',selection,target,editingItem,choosingTarget=false,editOpen=false,anchor,serial=0,pending=false;
    const textWrap=d.querySelector('[data-text]'),brush=d.querySelector('[data-brush]'),width=brush.querySelector('input'),actions=d.querySelector('[data-actions]');
    actions.hidden=mode!=='replace';
    if(split){textWrap.querySelector('span').textContent='描述主体（可选）';add.textContent='加入框选区域';txt.placeholder='自动分层会重建背景，合并效果可能与原图有差异';}
    ok.textContent=split?'拆分':'生成';
    function radio(container,name,id,method){
        const b=document.createElement('button');b.type='button';b.textContent=name;b.dataset.key=id;b.onclick=method;
        if(host && container.matches('[data-select]')){
            b.title=name;b.setAttribute('aria-label',name);
            const glyph=document.createElement('i');glyph.dataset.lucide={point:'map-pin',box:'square-dashed',brush:'pencil'}[id];b.replaceChildren(glyph);
        }
        container.append(b);
    }
    for(const [id,name] of (split?[['box','框选']]:[['point','点选'],['box','框选'],['brush','画笔']])){
        radio(d.querySelector('[data-select]'),name,id,()=>{if(host&&tool===id)return;serial++;pending=false;selection=target=anchor=editingItem=null;tool=id;choosingTarget=false;editOpen=false;status.textContent='';draw();});
    }
    for(const [id,name] of [['change','修改'],['move','移动']])radio(actions,name,id,()=>{action=id;editOpen=true;target=null;choosingTarget=id==='move'&&Boolean(selection);draw();if(host&&id==='change')txt.focus();});
    const chooseTarget=document.createElement('button');chooseTarget.textContent='选择目标位置';chooseTarget.onclick=()=>{choosingTarget=true;draw();};actions.after(chooseTarget);
    if(host){
        globalThis.lucide?.createIcons({root:d});
        d.querySelector('[data-undo]').onclick=()=>{
            if(selection||pending){serial++;selection=target=anchor=editingItem=null;pending=choosingTarget=editOpen=false;txt.value='';}
            else queue.pop();
            status.textContent='';redrawQueue();draw();
        };
    }
    const stage=canvas.parentElement,moveBox=document.createElement('div');
    moveBox.className='mt-move-box';moveBox.hidden=true;stage.append(moveBox);
    const corners=['nw','ne','sw','se'];
    const cornerNames=['左上','右上','左下','右下'];
    for(const [i,corner] of corners.entries()){
        const handle=document.createElement('button');handle.type='button';handle.dataset.corner=corner;
        handle.setAttribute('aria-label','调整目标'+cornerNames[i]+'角');moveBox.append(handle);
    }
    function moveOverlay(){
        const visible=mode==='replace'&&action==='move'&&selection&&(!anchor||target);
        moveBox.hidden=!visible;
        if(!visible)return;
        const b=target||shapeBounds(selection);
        Object.assign(moveBox.style,{left:(canvas.offsetLeft+canvas.offsetWidth*b.x)+'px',top:(canvas.offsetTop+canvas.offsetHeight*b.y)+'px',width:canvas.offsetWidth*b.w+'px',height:canvas.offsetHeight*b.h+'px'});
        for(const handle of moveBox.children)handle.hidden=!target;
    }
    const observer=new ResizeObserver(moveOverlay);observer.observe(canvas);closed.finally(()=>observer.disconnect());
    let dragging=null;
    moveBox.onpointerdown=e=>{
        if(e.button!==0||host?.panning()||d.dataset.busy||!selection)return;
        e.preventDefault();moveBox.setPointerCapture(e.pointerId);
        dragging={start:localPoint(e,canvas),rect:target||shapeBounds(selection),previous:target,corner:e.target.dataset.corner};
    };
    function dragMove(e){
        const p=localPoint(e,canvas),{rect:b,start,corner}=dragging;
        if(corner){
            const c=canvas.getBoundingClientRect(),wMin=Math.min(12/c.width,b.w),hMin=Math.min(12/c.height,b.h);
            const right=b.x+b.w,bottom=b.y+b.h;
            const l=corner.endsWith('w')?Math.min(p.x,right-wMin):b.x;
            const t=corner.startsWith('n')?Math.min(p.y,bottom-hMin):b.y;
            target={x:l,y:t,w:(corner.endsWith('e')?Math.max(p.x,l+wMin):right)-l,h:(corner.startsWith('s')?Math.max(p.y,t+hMin):bottom)-t};
        }else target={...b,x:Math.min(1-b.w,Math.max(0,b.x+p.x-start.x)),y:Math.min(1-b.h,Math.max(0,b.y+p.y-start.y))};
        choosingTarget=false;draw();
    }
    moveBox.onpointermove=e=>{if(dragging&&moveBox.hasPointerCapture(e.pointerId))dragMove(e);};
    moveBox.onpointerup=e=>{if(dragging&&moveBox.hasPointerCapture(e.pointerId)){dragMove(e);dragging=null;status.textContent='';txt.focus();}};
    moveBox.onpointercancel=()=>{if(dragging){target=dragging.previous;choosingTarget=!target;dragging=null;draw();}};
    function draw(){
        ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);
        function overlay(shape,color,offset){ctx.fillStyle=ctx.strokeStyle=color;shapePath(ctx,shape,canvas.width,canvas.height,offset);}
        function paint(shape,dest,active){
            if(!host){overlay(shape,active?'rgba(242,117,82,.47)':'rgba(83,168,255,.34)');if(dest)overlay(shape,'rgba(132,228,144,.45)',dest);return;}
            const w=canvas.width,h=canvas.height,b=shapeBounds(shape);
            ctx.save();ctx.strokeStyle='#fff';ctx.lineWidth=canvas.width/(canvas.clientWidth||canvas.width);
            if(shape.rect)ctx.strokeRect(b.x*w,b.y*h,b.w*w,b.h*h);else overlay(shape,'rgba(255,255,255,.36)');
            if(dest){
                ctx.globalAlpha=.55;ctx.drawImage(img,b.x*img.width,b.y*img.height,b.w*img.width,b.h*img.height,dest.x*w,dest.y*h,dest.w*w,dest.h*h);
                ctx.globalAlpha=1;ctx.strokeRect(dest.x*w,dest.y*h,dest.w*w,dest.h*h);ctx.setLineDash([3,4]);
                ctx.beginPath();ctx.moveTo(b.x*w,b.y*h);ctx.lineTo(dest.x*w,dest.y*h);
                ctx.moveTo((b.x+b.w)*w,(b.y+b.h)*h);ctx.lineTo((dest.x+dest.w)*w,(dest.y+dest.h)*h);ctx.stroke();
            }
            ctx.restore();
        }
        for(const item of queue)if(item!==editingItem)paint(item.shape,item.target,false);
        if(selection)paint(selection,target,true);
        brush.hidden=tool!=='brush';if(mode==='replace'){
            textWrap.hidden=action==='move'&&!target;
            textWrap.querySelector('span').textContent=action==='move'?'补充移动说明':'修改要求';
        }
        chooseTarget.hidden=mode!=='replace'||action!=='move'||!selection;
        if(choosingTarget)status.textContent='拖动选区或点选元素的新位置';
        if(host){
            d.querySelector('[data-undo]').disabled=!selection&&!pending&&!queue.length;
            const pop=d.querySelector('.mt-selection-tools'),b=target||(selection&&shapeBounds(selection));
            chooseTarget.hidden=true;pop.hidden=!b||!!anchor||action==='move'&&editOpen&&!target;
            if(b){
                pop.style.left=(b.x+b.w)*100+'%';pop.style.top=b.y*100+'%';
                if(!pop.hidden){
                    const screen=pop.getBoundingClientRect(),scale=canvas.getBoundingClientRect().width/canvas.offsetWidth;
                    const rightOverflow=screen.right-innerWidth+6;
                    if(rightOverflow>0)pop.style.left=((b.x+b.w)*canvas.offsetWidth-rightOverflow/scale)+'px';
                    if(screen.top<8)pop.style.top=((b.y+b.h)*canvas.offsetHeight+pop.offsetHeight+12)+'px';
                }
            }
            actions.hidden=editOpen;textWrap.hidden=add.hidden=!editOpen;
            txt.placeholder=action==='move'?'补充移动说明':'输入修改要求';
            d.querySelector('.mt-hint').hidden=!!selection||pending||queue.length>0;
            d.querySelector('.mt-count').textContent=queue.length?'编辑内容　'+queue.length+' 处':'编辑内容　待添加';
            d.querySelector('.mt-commit').hidden=!queue.length;
            const list=d.querySelector('.mt-queue'),busy=!!selection||pending;
            list.toggleAttribute('data-draft',busy);
            for(const button of list.querySelectorAll('button'))button.disabled=busy;
        }
        moveOverlay();
        for(const b of d.querySelectorAll('[data-select] button'))b.setAttribute('aria-pressed',String(b.dataset.key===tool));
        for(const b of actions.children)b.setAttribute('aria-pressed',String(b.dataset.key===action));
        add.disabled=!selection || pending || (action==='move'&&!target);
        ok.disabled=pending || (host?!!selection||!queue.length:(!split && !selection && !queue.length) || (action==='move'&&selection&&!target));
    }
    function redrawQueue(){
        const list=d.querySelector('.mt-queue');list.replaceChildren();queue.forEach((q,index)=>{
            const li=document.createElement('li'),caption=q.shape.label+' · '+(q.text || '移动');
            if(host){
                const open=document.createElement('button'),edit=document.createElement('button');
                open.type=edit.type='button';open.className='mt-queue-summary';open.textContent=caption;
                edit.className='mt-queue-edit';edit.setAttribute('aria-label','编辑第 '+(index+1)+' 项');edit.title='编辑';edit.innerHTML='<i data-lucide="pencil"></i>';
                open.onclick=edit.onclick=()=>{
                    if(selection||pending||d.dataset.busy)return;
                    editingItem=q;selection=structuredClone(q.shape);target=q.target?{...q.target}:null;tool=q.tool;
                    action=target?'move':'change';editOpen=true;choosingTarget=false;txt.value=q.text;status.textContent='';draw();txt.focus();
                };
                li.append(open,edit);
            }else li.append(document.createTextNode(q.target?q.shape.label+' · 移动':q.shape.label+' · '+q.text));
            const rm=document.createElement('button');rm.textContent='×';rm.setAttribute('aria-label','移除第 '+(index+1)+' 项');
            rm.onclick=()=>{queue.splice(index,1);redrawQueue();draw();};li.append(rm);list.append(li);
        });
        if(host)globalThis.lucide?.createIcons({root:list});
    }
    function makeItem(){
        if(!selection)throw Error('请先在图片上选择元素');
        let text=txt.value.trim();
        if(split)text=text || '框选主体';
        if(action==='move'){if(!target)throw Error('请选择移动目的地');}
        else if(!text)throw Error('请填写选区修改要求');
        return {shape:selection,text,target,tool};
    }
    add.onclick=()=>{try{
        const item=makeItem();
        if(editingItem)queue[queue.indexOf(editingItem)]=item;else queue.push(item);
        selection=target=editingItem=null;choosingTarget=false;if(!split)txt.value='';status.textContent='';redrawQueue();draw();
    }catch(error){status.textContent=error.message;}};
    txt.addEventListener('keydown',e=>{
        if(action!=='move'||e.key!=='Enter'||e.isComposing||e.shiftKey||add.disabled)return;
        e.preventDefault();add.click();
    });
    canvas.onpointerdown=async e=>{
        if(e.button!==0||host?.panning()||d.dataset.busy)return;
        const p=localPoint(e,canvas);const turn=++serial;pending=false;status.textContent='';
        if(choosingTarget && selection){
            const b=target||shapeBounds(selection);
            target={...b,x:Math.min(1-b.w,Math.max(0,p.x-b.w/2)),y:Math.min(1-b.h,Math.max(0,p.y-b.h/2))};
            choosingTarget=false;draw();txt.focus();return;
        }
        if(editingItem)return;
        target=null;anchor=p;
        if(host){editOpen=false;action='change';txt.value='';}
        if(tool==='point'){
            selection=null;anchor=null;pending=true;draw();status.textContent='正在识别所点元素…';
            try{const response=await recognize({images:[source.url],message:'识别从左 '+Math.round(p.x*1000)+'/1000、从上 '+Math.round(p.y*1000)+'/1000 的位置所点的局部物体。只返回 JSON，格式 {"label":"简短中文名","box":[左,上,右,下]}，以左上为原点，各坐标在 0 到 1000。边框紧贴被点物体，点在小部件则框该部件。无法识别请使用 label 无。'});
                if(turn!==serial||!d.open)return;selection=parseElement(response,p,img.width,img.height);status.textContent='识别为「'+selection.label+'」，高亮区域可通过框选或画笔重选。';choosingTarget=action==='move';
            }catch(error){if(turn===serial)status.textContent=error.message;}
            finally{if(turn===serial){pending=false;draw();}}return;
        }
        canvas.setPointerCapture(e.pointerId);
        selection=tool==='box'?{label:'框选区域',rect:bounds(p,p)}:{label:'涂抹区域',points:[p],radius:Number(width.value)/200,aspect:img.width/img.height};draw();
    };
    canvas.onpointermove=e=>{if(!canvas.hasPointerCapture(e.pointerId))return;
        if(!anchor)return;
        const p=localPoint(e,canvas);if(tool==='box')selection.rect=bounds(anchor,p);else selection.points.push(p);draw();};
    canvas.onpointerup=e=>{if(!anchor)return;anchor=null;
        if(tool==='box' && (selection.rect.w*img.width<2 || selection.rect.h*img.height<2))selection=null;
        choosingTarget=action==='move'&&Boolean(selection);draw();};
    canvas.onpointercancel=()=>{anchor=null;selection=null;draw();};
    ok.onclick=()=>acceptTool(d,async()=>{
        const items=selection?[...queue,makeItem()]:queue;
        if(split){
            const regions=items.map(q=>edges.normalizedRegion({x:q.shape.rect.x,y:q.shape.rect.y},{x:q.shape.rect.x+q.shape.rect.w,y:q.shape.rect.y+q.shape.rect.h}));
            if(regions.length>16)throw Error('最多可框选 16 个区域');
            await deliver({mode,source:source.url,regions,prompt:txt.value.trim()});return;
        }
        if(!items.length)throw Error('请先加入编辑项');
        const moves=items.filter(item=>item.target);
        let moveGuide;
        if(moves.length){
            const positioned=moveSelectedPixels(img,moves,shapeBounds,shapePath);
            const png=await new Promise(resolve=>positioned.toBlob(resolve,'image/png'));
            if(!png)throw Error('无法保存移动后的图片');
            moveGuide=(await upload(png,'元素移动.png')).url;
            if(items.every(item=>item.target&&!item.text)){
                await deliver({mode,source:source.url,urls:[moveGuide]});return;
            }
        }
        const mask=document.createElement('canvas');mask.width=img.width;mask.height=img.height;
        const m=mask.getContext('2d');m.fillStyle='#fff';m.fillRect(0,0,mask.width,mask.height);m.globalCompositeOperation='destination-out';
        for(const item of items){shapePath(m,item.shape,mask.width,mask.height);if(item.target)shapePath(m,item.shape,mask.width,mask.height,item.target);}
        const blob=await new Promise(resolve=>mask.toBlob(resolve,'image/png'));if(!blob)throw Error('无法生成遮罩');
        const uploaded=await upload(blob,'局部编辑遮罩.png');
        const prompt='只编辑透明蒙版指定区域。\n'+(moveGuide?'参考图中的移动已完成，保持对象在目标位置，修整旧位置的补景和新位置的融合。\n':'')+items.map((q,i)=>(i+1)+'. '+promptFor(q)).join('\n')+'\n其他区域保持原图，修改边界和周围自然衔接。';
        await deliver({mode,mask:uploaded.url,source:source.url,...(moveGuide?{moveGuide}:{}),prompt});
    });
    draw();return closed;
}
