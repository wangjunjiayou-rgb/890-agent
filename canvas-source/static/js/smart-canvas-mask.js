import {localPoint,sourceRatio} from './smart-canvas-model-tools.js';

function bitmap(w,h){const c=document.createElement('canvas');c.width=w;c.height=h;return c;}
function paintStroke(ctx,step,scale){
    const {width:w,height:h}=ctx.canvas,start=step.points[0],last=step.points.at(-1);
    ctx.save();ctx.globalCompositeOperation=step.tool==='eraser'?'destination-out':'source-over';
    ctx.fillStyle=ctx.strokeStyle='#fff';
    if(step.tool==='rect')ctx.fillRect(start.x*w,start.y*h,(last.x-start.x)*w,(last.y-start.y)*h);
    else{
        ctx.lineWidth=step.width*scale;ctx.lineCap=ctx.lineJoin='round';ctx.beginPath();
        if(step.points.length===1){ctx.arc(start.x*w,start.y*h,ctx.lineWidth/2,0,2*Math.PI);ctx.fill();}
        else{ctx.moveTo(start.x*w,start.y*h);for(const p of step.points.slice(1))ctx.lineTo(p.x*w,p.y*h);ctx.stroke();}
    }
    ctx.restore();
}
async function encode(canvas){
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));if(!blob)throw Error('无法保存蒙版');return blob;
}
function inkCount(ctx,erase){
    let count=0;
    const {width:w,height:h}=ctx.canvas;
    for(let y=0;y<h;y+=32){
        const row=ctx.getImageData(0,y,w,Math.min(32,h-y)).data;
        for(let i=3;i<row.length;i+=4)if(row[i]){if(!erase)return 1;count++;}
        if(count>w*h/2)return count;
    }
    return count;
}
// Both provider masks are derived from the same original-size binary selection.
function providerMask(ctx,blackWhite){
    const {width:w,height:h}=ctx.canvas,out=bitmap(w,h),dest=out.getContext('2d');
    for(let y=0;y<h;y+=32){
        const band=ctx.getImageData(0,y,w,Math.min(h-y,32)),data=band.data;
        for(let i=0;i<data.length;i+=4){
            const hit=data[i+3]>0;data[i]=data[i+1]=data[i+2]=hit?255:0;data[i+3]=blackWhite || !hit?255:0;
        }
        dest.putImageData(band,0,y);
    }
    return out;
}
const glyphs={brush:'paintbrush',rect:'square-dashed',eraser:'eraser',undo:'undo-2',redo:'redo-2'};
export async function paintMaskEditor(img,source,mode,upload,deliver){
    const erase=mode==='erase',name=erase?'擦除':'重绘',w=img.naturalWidth,h=img.naturalHeight;
    if(erase && Math.max(w,h)>4096)throw Error('擦除支持最长边不超过 4096 像素的静态图片');
    const board=document.getElementById('board'),world=document.getElementById('world'),nodes=document.getElementById('nodes');
    const selector='[data-id="'+CSS.escape(source.id)+'"]',d=document.createElement('dialog');
    d.className='node-mask-editor';d.setAttribute('aria-label',name);
    d.innerHTML=`<div class="mask-tool-row" role="toolbar">
        <button data-close><i data-lucide="x"></i><span></span></button><i></i>
        <button data-tool="brush" aria-label="画笔"></button><button data-tool="rect" aria-label="矩形"></button><button data-tool="eraser" aria-label="橡皮擦"></button><i></i>
        <label class="mask-brush-size"><i data-lucide="circle" aria-hidden="true"></i><input aria-label="笔刷大小" type="range" min="2" max="80" step="1" value="20"></label><i></i>
        <button data-command="undo" aria-label="撤销"></button><button data-command="redo" aria-label="重做"></button></div>
        <div class="mask-stage"><canvas aria-label="图片选区"></canvas><i class="mask-brush-ring" hidden></i></div>
        <div class="mask-submit"><textarea aria-label="重新绘制的要求" placeholder="输入重新绘制的要求" rows="2"></textarea><div><select aria-label="重绘清晰度"><option>1K</option><option selected>2K</option><option>4K</option></select><select aria-label="生成数量"><option value="1">1 张</option><option value="2">2 张</option><option value="3">3 张</option><option value="4">4 张</option></select><button data-ok disabled>生成</button></div><output role="status"></output></div>`;
    const q=s=>d.querySelector(s),bar=q('.mask-tool-row'),panel=q('.mask-submit'),stage=q('.mask-stage'),canvas=q('canvas'),ring=q('.mask-brush-ring');
    const ok=q('[data-ok]'),status=q('output'),size=q('input'),prompt=q('textarea'),quality=q('[aria-label=重绘清晰度]'),count=q('[aria-label=生成数量]');
    q('[data-close] span').textContent=name;q('[data-close]').setAttribute('aria-label','关闭'+name);bar.setAttribute('aria-label',name+'工具');
    for(const button of d.querySelectorAll('[data-tool],[data-command]')){
        const icon=document.createElement('i');icon.dataset.lucide=glyphs[button.dataset.tool || button.dataset.command];
        button.append(icon);
    }
    prompt.hidden=quality.hidden=count.hidden=erase;size.title='笔刷大小 20';
    const selected=bitmap(w,h),overlay=selected.getContext('2d',{willReadFrequently:true});
    const preview=canvas.getContext('2d'),displayScale=Math.min(1,1100/w,850/h);
    canvas.width=Math.max(1,Math.round(w*displayScale));canvas.height=Math.max(1,Math.round(h*displayScale));
    const tint=bitmap(canvas.width,canvas.height),pattern=tint.getContext('2d');
    const tile=bitmap(24,24),tileCtx=tile.getContext('2d');tileCtx.fillStyle='#d5d5d5';tileCtx.fillRect(0,0,24,24);tileCtx.fillStyle='#f2f2f2';tileCtx.fillRect(0,0,12,12);tileCtx.fillRect(12,12,12,12);
    const checker=pattern.createPattern(tile,'repeat'),steps=[],redo=[];
    let article,tool='brush',active=null,ink=0,busy=false,closed=false;
    const done=new Promise(resolve=>d.addEventListener('close',resolve,{once:true}));
    function controls(){
        for(const b of d.querySelectorAll('[data-tool]'))b.setAttribute('aria-pressed',String(tool===b.dataset.tool));
        q('[data-command=undo]').disabled=!steps.length||!!active;q('[data-command=redo]').disabled=!redo.length||!!active;
        const coverage=erase && ink>w*h/2;
        if(coverage)status.textContent='擦除区域不能超过图片面积的 50%';
        else if(status.textContent==='擦除区域不能超过图片面积的 50%')status.textContent='';
        ok.disabled=busy || !ink || coverage || !!active || (!erase && !prompt.value.trim());size.title='笔刷大小 '+size.value;
        size.style.setProperty('--mask-brush-fill',(6+52*(size.valueAsNumber-2)/78)+'px');
    }
    function draw(){
        pattern.clearRect(0,0,tint.width,tint.height);pattern.drawImage(selected,0,0,tint.width,tint.height);
        if(active && active.tool!=='rect')paintStroke(pattern,active,tint.width/w);
        pattern.save();pattern.globalCompositeOperation='source-in';
        const scale=tint.width/(stage.getBoundingClientRect().width || tint.width);checker.setTransform(new DOMMatrix().scale(scale));pattern.fillStyle=checker;pattern.fillRect(0,0,tint.width,tint.height);pattern.restore();
        preview.clearRect(0,0,canvas.width,canvas.height);preview.drawImage(img,0,0,canvas.width,canvas.height);preview.globalAlpha=.85;preview.drawImage(tint,0,0);preview.globalAlpha=1;
        if(active?.tool==='rect'){
            const a=active.points[0],b=active.points.at(-1);preview.strokeStyle='rgba(0,0,0,.55)';preview.lineWidth=2*scale;
            preview.strokeRect(a.x*canvas.width,a.y*canvas.height,(b.x-a.x)*canvas.width,(b.y-a.y)*canvas.height);
        }
    }
    function position(){
        const next=nodes.querySelector(selector),frame=next?.querySelector('.frame');if(!frame){finish();return;}
        if(next!==article){article?.classList.remove('editing-mask');article=next;article.classList.add('editing-mask');}
        const rect=frame.getBoundingClientRect(),b=board.getBoundingClientRect();
        const displayed=Math.min(rect.width/w,rect.height/h),dw=w*displayed,dh=h*displayed;
        const left=rect.left-b.left+(rect.width-dw)/2,top=rect.top-b.top+(rect.height-dh)/2;
        Object.assign(d.style,{left:left+'px',top:top+'px',width:dw+'px',height:dh+'px'});
        const clamp=(x,limit)=>Math.max(4,Math.min(x,limit-4)),place=row=>clamp(left+(dw-row.offsetWidth)/2,b.width-row.offsetWidth)-left+'px';
        bar.style.left=place(bar);bar.style.top=clamp(top-bar.offsetHeight-8,b.height-bar.offsetHeight)-top+'px';
        bar.classList.toggle('tips-below',bar.getBoundingClientRect().top<34);
        panel.style.left=place(panel);panel.style.top=clamp(top+dh+8,b.height-panel.offsetHeight)-top+'px';draw();
    }
    function finish(){
        if(closed)return;closed=true;observer.disconnect();window.removeEventListener('resize',position);document.removeEventListener('keydown',keys,true);document.removeEventListener('pointerdown',outside,true);
        article?.classList.remove('editing-mask');if(d.open)d.close();d.remove();selected.width=tint.width=tile.width=0;
    }
    function keys(e){
        if(e.key==='Escape' && CSS.supports('selector(select:open)') && panel.querySelector('select:open')){
            e.stopImmediatePropagation();return;
        }
        if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();if(!busy)finish();return;}
        if((e.ctrlKey||e.metaKey) && ['z','y'].includes(e.key.toLowerCase()) && !e.target.closest('input,textarea,select')){
            e.preventDefault();e.stopImmediatePropagation();history(e.shiftKey||e.key.toLowerCase()==='y');
        }
    }
    function outside(e){
        if(!busy && e.button===0 && !e.ctrlKey && !e.metaKey && !board.classList.contains('pan-tool') && !d.contains(e.target))finish();
    }
    function history(forward){
        if(busy||active)return;
        const source=forward?redo:steps,target=forward?steps:redo;if(!source.length)return;
        target.push(source.pop());overlay.clearRect(0,0,w,h);for(const s of steps)paintStroke(overlay,s,1);
        ink=inkCount(overlay,erase);draw();controls();
    }
    function cursor(e){
        const p=localPoint(e,canvas);ring.hidden=tool==='rect';ring.classList.toggle('eraser',tool==='eraser');
        Object.assign(ring.style,{left:p.x*100+'%',top:p.y*100+'%',width:size.value+'px',height:size.value+'px'});return p;
    }
    function sample(p){
        if(active.tool==='rect'){active.points[1]=p;return;}
        const last=active.points.at(-1);if(last.x!==p.x || last.y!==p.y)active.points.push(p);
    }
    for(const b of d.querySelectorAll('[data-tool]'))b.onclick=()=>{if(!active){tool=b.dataset.tool;ring.hidden=true;controls();}};
    q('[data-command=undo]').onclick=()=>history(false);q('[data-command=redo]').onclick=()=>history(true);q('[data-close]').onclick=()=>{if(!busy)finish();};
    size.oninput=controls;prompt.oninput=controls;
    canvas.onpointerdown=e=>{
        if(busy || active || e.button!==0 || board.classList.contains('pan-tool'))return;
        e.preventDefault();canvas.setPointerCapture(e.pointerId);const p=cursor(e);
        active={tool,width:size.valueAsNumber*w/canvas.getBoundingClientRect().width,points:[p],pointer:e.pointerId};draw();controls();
    };
    canvas.onpointermove=e=>{const p=cursor(e);if(active?.pointer===e.pointerId){sample(p);draw();}};
    canvas.onpointerleave=()=>{ring.hidden=true;};
    canvas.onpointerup=canvas.onpointercancel=e=>{
        if(active?.pointer!==e.pointerId)return;if(e.type==='pointerup')sample(cursor(e));
        paintStroke(overlay,active,1);steps.push(active);active=null;redo.length=0;ink=inkCount(overlay,erase);draw();controls();
    };
    d.addEventListener('wheel',e=>{if(active){e.preventDefault();e.stopPropagation();}},{passive:false});
    d.addEventListener('pointerdown',e=>{
        if(canvas===e.target && (e.button===1 || board.classList.contains('pan-tool')))return;
        e.stopPropagation();
    });
    for(const type of ['click','dblclick','contextmenu'])d.addEventListener(type,e=>e.stopPropagation());
    ok.onclick=async()=>{
        if(ok.disabled)return;busy=true;bar.inert=panel.inert=true;controls();status.textContent='正在保存蒙版…';
        try{
            const mask=providerMask(overlay,false),maskBlob=await encode(mask);mask.width=0;
            const edit={mode,source:source.url,mask:(await upload(maskBlob,name+'蒙版.png')).url,prompt:erase?'移除蒙版标记的物体，按周围纹理与光线补全背景。':prompt.value.trim()};
            if(erase){const bw=providerMask(overlay,true),blob=await encode(bw);bw.width=0;edit.eraseMask=(await upload(blob,'擦除黑白蒙版.png')).url;}
            else{edit.resolution=quality.value;edit.count=Number(count.value);edit.aspect=sourceRatio(w,h);}
            await deliver(edit);finish();
        }catch(error){status.textContent=error.message;}
        finally{if(!closed){busy=false;bar.inert=panel.inert=false;controls();}}
    };
    const observer=new MutationObserver(position);observer.observe(world,{attributes:true,attributeFilter:['style']});observer.observe(nodes,{childList:true});
    window.addEventListener('resize',position);document.addEventListener('keydown',keys,true);document.addEventListener('pointerdown',outside,true);
    board.append(d);d.show();globalThis.lucide?.createIcons({root:d});position();controls();return done;
}
