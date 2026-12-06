import {toolDialog,acceptTool} from './smart-canvas-model-tools.js';

const ratios=['原图比例','1:1','4:3','3:4','16:9','9:16'];
const directions={tl:'左上',tr:'右上',bl:'左下',br:'右下',t:'上',b:'下',l:'左',r:'右'};
const zero=()=>({l:0,r:0,t:0,b:0});

export function outpaintEditor(image,submit){
    const {d,closed}=toolDialog('扩图',`<div class="outpaint-stage"><div class="outpaint-bounds"><img alt="原图" draggable="false"></div></div>
        <footer class="outpaint-controls"><button type="button" data-close aria-label="退出扩图">×　扩图</button>
        <select name="method" aria-label="扩图方式"><option>自动扩图</option><option>按描述扩图</option></select>
        <select name="ratio" aria-label="扩图比例"></select><select name="quality" aria-label="生成清晰度"></select>
        <select name="count" aria-label="生成数量"></select><output name="size"></output><button data-ok>生成</button></footer>
        <textarea aria-label="扩图要求" placeholder="描述希望延展的画面" rows="2" hidden></textarea>`);
    d.classList.add('canvas-outpaint-tool');d.querySelector('[data-close]').onclick=()=>{if(!d.dataset.busy)d.close();};
    const field=d.querySelector('.outpaint-stage'),box=d.querySelector('.outpaint-bounds'),photo=box.querySelector('img');
    const ratio=d.querySelector('[name=ratio]'),quality=d.querySelector('[name=quality]'),count=d.querySelector('[name=count]');
    const method=d.querySelector('[name=method]'),description=d.querySelector('textarea'),size=d.querySelector('[name=size]'),generate=d.querySelector('[data-ok]');
    const w=image.naturalWidth,h=image.naturalHeight;photo.src=image.src;
    for(const value of [...ratios,'自定义'])ratio.add(new Option(value));
    for(const value of ['1K','2K','4K'])quality.add(new Option(value));quality.value='2K';
    for(const n of [1,2,3,4])count.add(new Option(n+' 张',String(n)));
    const stageNode=document.querySelector('.node.selected > .frame'),anchor=stageNode?.getBoundingClientRect(),board=document.getElementById('board');
    const controls=d.querySelector('.outpaint-controls');
    let pads=zero(),drag,k=1;
    const aspect=()=>{const [x,y]=ratio.value.split(':').map(Number);return x&&y?x/y:w/h;};
    const geometry=()=>({w:w+pads.l+pads.r,h:h+pads.t+pads.b,x:pads.l,y:pads.t});
    function paint(){
        const g=geometry(),area=board.getBoundingClientRect();
        field.style.left=area.left+'px';field.style.top=area.top+'px';field.style.width=area.width+'px';field.style.height=area.height+'px';
        const f=field.getBoundingClientRect(),foot=method.selectedIndex===1?150:78;
        k=drag?.scale || Math.min(anchor?Math.min(anchor.width/w,anchor.height/h):1,(f.width-54)/g.w,(f.height-foot-24)/g.h);
        const fit=(n,min,max)=>Math.max(min,Math.min(max,n));
        const cx=drag?.cx ?? fit(anchor?anchor.left+anchor.width/2-f.left:f.width/2,(w/2+pads.l)*k+20,f.width-20-(w/2+pads.r)*k);
        const cy=drag?.cy ?? fit(anchor?anchor.top+anchor.height/2-f.top:f.height/2,(h/2+pads.t)*k+14,f.height-foot-(h/2+pads.b)*k);
        Object.assign(box.style,{left:(cx-(w/2+pads.l)*k)+'px',top:(cy-(h/2+pads.t)*k)+'px',width:g.w*k+'px',height:g.h*k+'px'});
        Object.assign(photo.style,{left:pads.l*k+'px',top:pads.t*k+'px',width:w*k+'px',height:h*k+'px'});
        const prompt=method.selectedIndex===1,dedicated=!prompt && count.value==='1' && Math.max(g.w,g.h)<=4096 && Math.min(g.w,g.h)>=64;
        quality.hidden=dedicated;description.hidden=!prompt;size.textContent=g.w+' × '+g.h;
        const barCenter=fit(cx+(pads.r-pads.l)*k/2,controls.offsetWidth/2+6,f.width-controls.offsetWidth/2-6);
        controls.style.left=(f.left+barCenter)+'px';controls.style.top=(f.top+fit(cy+(h/2+pads.b)*k+12,8,f.height-foot+12))+'px';
        description.style.left=controls.style.left;description.style.top=(parseFloat(controls.style.top)+controls.offsetHeight+5)+'px';
        generate.disabled=(g.w===w && g.h===h) || (prompt && !description.value.trim()) || g.w*g.h>25000000;
        generate.title=g.w===w && g.h===h?'向外拖动边框，或选择其他比例':g.w*g.h>25000000?'目标超过 2500 万像素':prompt&&!description.value.trim()?'请填写扩图要求':'';
        return dedicated;
    }
    function setRatio(){
        if(ratio.value!=='自定义'){
            const ar=aspect(),dw=Math.max(0,Math.round(h*ar)-w),dh=Math.max(0,Math.round(w/ar)-h);
            pads={l:Math.floor(dw/2),r:Math.ceil(dw/2),t:Math.floor(dh/2),b:Math.ceil(dh/2)};
        }
        paint();
    }
    for(const [side,label] of Object.entries(directions)){
        const handle=document.createElement('button');handle.type='button';handle.className='outpaint-handle';handle.dataset.side=side;
        handle.setAttribute('aria-label',label+'侧扩图拖点');handle.title='拖动'+label+'边界';
        handle.style.left=(side.includes('l')?0:side.includes('r')?100:50)+'%';handle.style.top=(side.includes('t')?0:side.includes('b')?100:50)+'%';box.append(handle);
        handle.onpointerdown=e=>{
            if(d.dataset.busy || e.button!==0)return;
            e.preventDefault();handle.setPointerCapture(e.pointerId);
            const f=field.getBoundingClientRect(),r=photo.getBoundingClientRect();
            drag={id:e.pointerId,x:e.clientX,y:e.clientY,scale:k,pads:{...pads},cx:r.left+r.width/2-f.left,cy:r.top+r.height/2-f.top,ar:ratio.value==='自定义'?0:aspect()};
            box.classList.add('resizing');
        };
        handle.onpointermove=e=>{
            if(!drag || drag.id!==e.pointerId)return;
            const dx=(e.clientX-drag.x)/drag.scale,dy=(e.clientY-drag.y)/drag.scale,p={...drag.pads};
            for(const edge of side)p[edge]=Math.max(0,Math.round(p[edge]+({l:-dx,r:dx,t:-dy,b:dy}[edge])));
            if(side.length===2 && drag.ar){
                const [v,horizontal]=side,opposite={t:'b',b:'t',l:'r',r:'l'};
                if(Math.abs(dx)>=Math.abs(dy))p[v]=Math.max(0,Math.round((w+p.l+p.r)/drag.ar)-h-p[opposite[v]]);
                else p[horizontal]=Math.max(0,Math.round((h+p.t+p.b)*drag.ar)-w-p[opposite[horizontal]]);
            }
            pads=p;paint();
        };
        handle.onlostpointercapture=()=>{
            if(!drag)return;
            if(side.length===1 && Object.keys(pads).some(e=>pads[e]!==drag.pads[e]))ratio.value='自定义';
            drag=null;box.classList.remove('resizing');paint();
        };
    }
    ratio.onchange=setRatio;method.onchange=count.onchange=description.oninput=()=>paint();
    generate.onclick=()=>acceptTool(d,async()=>{
        const dedicated=paint();if(generate.disabled)throw Error(generate.title);
        await submit({...geometry(),dedicated,ratio:ratio.value,description:method.selectedIndex?description.value.trim():'',
            resolution:quality.value,count:Number(count.value)});
    });
    const observer=new ResizeObserver(()=>paint());observer.observe(board);d.addEventListener('close',()=>observer.disconnect(),{once:true});paint();return closed;
}
