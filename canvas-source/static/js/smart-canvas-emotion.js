import {toolDialog,acceptTool,localPoint} from './smart-canvas-model-tools.js';
import {applyExpression,faceHandles} from './smart-canvas-expression.js';

const unit=n=>Math.max(0,Math.min(1,n));
const emotions=[
    ['欣然愉悦','骤然错愕','惊魂未定','心跳骤停','暴怒沉怒'],
    ['浅然莞尔','难以置信','受惊后退','强忍悲戚','隐忍愠怒'],
    ['含情凝望','欲言又止','淡然自若','警觉审视','眉宇凝霜'],
    ['满眼宠溺','万般无奈','触景伤情','隐忍心伤','冷眼漠然'],
    ['积郁憋闷','默然垂泪','疲惫失神','哀悼压抑','疏离冷淡']
];
function fromLandmarks(points){
    const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
    const x=unit(Math.min(...xs)),y=unit(Math.min(...ys));
    const rect={x,y,w:unit(Math.max(...xs))-x,h:unit(Math.max(...ys))-y};
    const pair=(a,b)=>[points[a],points[b]].sort((l,r)=>l[0]-r[0]).map(([x,y])=>({x,y}));
    return {rect,handles:[...pair(105,334),...pair(61,291)]};
}
function place(box,r){
    Object.assign(box.style,{left:r.x*100+'%',top:r.y*100+'%',width:r.w*100+'%',height:r.h*100+'%'});
}

export function emotionEditor(img,upload,deliver){
    const {d,closed,status}=toolDialog('情绪调节',`<div class="emotion-columns">
        <div class="emotion-source"><canvas aria-label="图片选区"></canvas><div class="emotion-boxes"></div><span class="emotion-manual-box" hidden></span></div>
        <section><p data-hint>正在识别人物…</p><div class="mt-chips"><div class="mt-chips" data-roles></div><button data-manual>手动框选</button></div>
        <div data-controls hidden><div class="emotion-picker"><img class="emotion-example" alt="表情参考">
        <div class="emotion-axes"><span>激动</span><span>亲近</span><button class="emotion-pad" aria-label="情绪定位，使用方向键调节"><i></i></button><span>疏离</span><span>平静</span></div></div>
        <div class="emotion-readout"><span>情绪定位</span><output data-mood aria-live="polite"></output><button data-reset>还原</button></div></div></section></div>
        <div class="emotion-specs" role="group" aria-label="生成规格" hidden></div><footer><button data-cancel>取消</button><button data-ok disabled>生成</button></footer>`);
    const get=s=>d.querySelector(s),source=get('.emotion-source'),canvas=get('canvas'),ctx=canvas.getContext('2d',{willReadFrequently:true});
    const boxes=get('.emotion-boxes'),outline=get('.emotion-manual-box'),tabs=get('[data-roles]'),pad=get('.emotion-pad'),manualButton=get('[data-manual]');
    const ratio=img.width/img.height,scale=Math.min(1,900/img.width,700/img.height);
    canvas.width=Math.max(1,Math.round(scale*img.width));canvas.height=Math.max(1,Math.round(scale*img.height));
    source.style.width='min(100%, '+canvas.width+'px, '+ratio*39+'vh)';d.classList.add('emotion-dialog');
    let worker,active,anchor,manual=false,detecting=true;
    const candidates=[],roles=[];
    const specs=get('.emotion-specs'),ok=get('[data-ok]');
    get('header').append(specs);
    const settings={resolution:'2K',count:1};
    let openPicker,uploaded=[],lastEdit='';
    function closePicker(focus=false){
        if(!openPicker)return;
        const {menu,trigger}=openPicker;menu.hidden=true;trigger.setAttribute('aria-expanded','false');
        if(focus)trigger.focus();openPicker=null;
    }
    for(const [key,label,values] of [['resolution','清晰度',['1K','2K','4K']],['count','生成数量',[1,2,4]]]){
        const field=document.createElement('div'),trigger=document.createElement('button'),menu=document.createElement('div');
        const text=value=>key==='count'?value+'张':value;
        field.className='emotion-spec';menu.className='emotion-spec-menu';menu.hidden=true;
        menu.setAttribute('role','group');menu.setAttribute('aria-label',label);
        field.append(trigger,menu);specs.append(field);trigger.setAttribute('aria-expanded','false');
        function update(){
            trigger.textContent=text(settings[key]);trigger.setAttribute('aria-label',label+' '+text(settings[key]));
            Array.from(menu.children).forEach((button,index)=>button.setAttribute('aria-pressed',String(settings[key]===values[index])));
        }
        for(const value of values){
            const button=document.createElement('button');button.textContent=text(value);
            button.onclick=()=>{if(d.dataset.busy)return;settings[key]=value;update();closePicker(true);};menu.append(button);
        }
        update();
        trigger.onclick=()=>{
            if(d.dataset.busy)return;
            if(openPicker?.menu===menu){closePicker();return;}
            closePicker();openPicker={menu,trigger};menu.hidden=false;trigger.setAttribute('aria-expanded','true');
        };
    }
    d.addEventListener('click',e=>{if(!e.target.closest('.emotion-spec'))closePicker();});
    d.addEventListener('keydown',e=>{if(e.key==='Escape'&&openPicker){e.preventDefault();e.stopPropagation();closePicker(true);}});
    function paint(context,strength=1){
        const {width,height}=context.canvas;
        context.clearRect(0,0,width,height);context.drawImage(img,0,0,width,height);
        for(const role of roles)applyExpression(context,role.shape,role.energy*strength,role.closeness*strength);
    }
    function mood(){
        const {energy,closeness}=active;
        const row=2-2*energy,col=2-2*closeness;
        pad.style.setProperty('--x',(col*20+10)+'%');pad.style.setProperty('--y',(row*20+10)+'%');
        get('[data-mood]').value=emotions[row][col];
        const path='/static/images/canvas-directions/emotion/'+String(row*5+col+1).padStart(2,'0')+'.webp';
        const preview=get('.emotion-example');if(preview.getAttribute('src')!==path)preview.src=path;
        get('[data-reset]').disabled=!energy&&!closeness;
        get('[data-ok]').disabled=!roles.some(r=>r.energy||r.closeness);
        paint(ctx);
    }
    function select(shape){
        if(d.dataset.busy)return;
        active=roles.find(r=>r.shape===shape);
        if(!active){active={shape,energy:0,closeness:0};roles.push(active);}
        manual=false;render();
    }
    function render(){
        source.classList.toggle('is-manual',manual);get('[data-controls]').hidden=!active;
        specs.hidden=!active;
        if(active)specs.append(ok);else{closePicker();get('footer').append(ok);}
        const hint=get('[data-hint]');hint.hidden=Boolean(active)&&!manual;
        hint.textContent=manual?'在图中框选人物脸部':detecting?'正在识别人物…':candidates.length?'请选择人物进行操作':'未识别到人物，请手动框选';
        manualButton.textContent=manual?'取消框选':active?'手动添加':'手动框选';
        boxes.replaceChildren();tabs.replaceChildren();
        for(const [index,shape] of candidates.entries()){
            const b=document.createElement('button');b.className='emotion-face';b.setAttribute('aria-label','选择人物 '+(index+1));
            b.setAttribute('aria-pressed',String(shape===active?.shape));place(b,shape.rect);b.onclick=()=>select(shape);boxes.append(b);
        }
        for(const [index,role] of roles.entries()){
            const tab=document.createElement('span');tab.className='emotion-role';
            const b=document.createElement('button');b.textContent='角色'+(index+1);b.setAttribute('aria-pressed',String(role===active));b.onclick=()=>select(role.shape);tab.append(b);
            const remove=document.createElement('button');remove.className='emotion-remove';remove.textContent='×';remove.setAttribute('aria-label','移除角色'+(index+1));
            remove.onclick=()=>{if(d.dataset.busy)return;roles.splice(index,1);if(active===role)active=roles[Math.min(index,roles.length-1)];if(!active)get('[data-ok]').disabled=true;render();};
            tab.append(remove);tabs.append(tab);
        }
        if(active)mood();else paint(ctx);
    }
    manualButton.onclick=()=>{if(d.dataset.busy)return;manual=!manual;anchor=null;outline.hidden=true;render();};
    function rectangle(p){return {x:Math.min(p.x,anchor.x),y:Math.min(p.y,anchor.y),w:Math.abs(p.x-anchor.x),h:Math.abs(p.y-anchor.y)};}
    canvas.onpointerdown=e=>{
        if(!manual || d.dataset.busy || e.button!==0)return;
        anchor=localPoint(e,canvas);canvas.setPointerCapture(e.pointerId);place(outline,rectangle(anchor));outline.hidden=false;
    };
    canvas.onpointermove=e=>{if(anchor && canvas.hasPointerCapture(e.pointerId))place(outline,rectangle(localPoint(e,canvas)));};
    canvas.onpointercancel=()=>{anchor=null;outline.hidden=true;};
    canvas.onpointerup=e=>{
        if(!anchor || !canvas.hasPointerCapture(e.pointerId))return;
        const rect=rectangle(localPoint(e,canvas));anchor=null;outline.hidden=true;
        if(rect.w*canvas.width<6 || rect.h*canvas.height<6){status.textContent='请框住完整脸部';return;}
        status.textContent='';const shape={rect,handles:faceHandles(rect)};candidates.push(shape);select(shape);
    };
    function setPoint(e){
        const {x,y}=localPoint(e,pad);
        active.energy=1-Math.min(4,Math.floor(y*5))/2;active.closeness=1-Math.min(4,Math.floor(x*5))/2;mood();
    }
    pad.onpointerdown=e=>{if(!active || d.dataset.busy || e.button!==0)return;pad.setPointerCapture(e.pointerId);setPoint(e);};
    pad.onpointermove=e=>{if(pad.hasPointerCapture(e.pointerId)&&!d.dataset.busy)setPoint(e);};
    pad.onkeydown=e=>{
        if(!active || d.dataset.busy)return;
        const delta={ArrowUp:[.5,0],ArrowDown:[-.5,0],ArrowLeft:[0,.5],ArrowRight:[0,-.5]}[e.key];
        if(!delta)return;e.preventDefault();active.energy=Math.max(-1,Math.min(1,active.energy+delta[0]));active.closeness=Math.max(-1,Math.min(1,active.closeness+delta[1]));mood();
    };
    get('[data-reset]').onclick=()=>{if(d.dataset.busy)return;active.energy=active.closeness=0;mood();};
    get('[data-cancel]').onclick=()=>{if(!d.dataset.busy)d.close();};
    get('[data-ok]').onclick=()=>acceptTool(d,async()=>{
        closePicker();
        const edge=parseInt(settings.resolution,10)*1024,out=document.createElement('canvas');
        out.width=Math.max(1,Math.round(edge*Math.min(1,ratio)));out.height=Math.max(1,Math.round(edge*Math.min(1,1/ratio)));
        const edit=JSON.stringify([settings.resolution,roles]);
        if(edit!==lastEdit){uploaded=[];lastEdit=edit;}
        const context=out.getContext('2d',{willReadFrequently:true}),strengths=[1,.9,1.1,.8];
        for(let i=uploaded.length;i<settings.count;i++){
            paint(context,strengths[i]);
            const blob=await new Promise(resolve=>out.toBlob(resolve,'image/png'));
            if(!blob)throw Error('未能导出表情图片');
            status.textContent='正在保存 '+(i+1)+'/'+settings.count;
            const file=await upload(blob,settings.count===1?'情绪调节.png':'情绪调节-'+(i+1)+'.png');
            uploaded.push(file.url);
        }
        await deliver({urls:uploaded.slice(0,settings.count),resolution:settings.resolution,count:settings.count,width:out.width,height:out.height});
    });
    function detected(faces){
        worker?.terminate();detecting=false;
        if(!d.open)return;
        const sorted=faces.map(fromLandmarks).sort((a,b)=>a.rect.x-b.rect.x);
        candidates.push(...sorted);render();
    }
    async function detect(){
        try{
            const bitmap=await createImageBitmap(img,{resizeWidth:canvas.width,resizeHeight:canvas.height});
            if(!d.open){bitmap.close();return;}
            worker=new Worker(new URL('./smart-canvas-role-landmarks.js',import.meta.url));
            worker.onmessage=e=>detected(e.data.faces||[]);worker.onerror=()=>detected([]);
            worker.postMessage({id:1,image:bitmap,facesOnly:true},[bitmap]);
        }catch{detected([]);}
    }
    d.addEventListener('close',()=>worker?.terminate(),{once:true});render();detect();return closed;
}
