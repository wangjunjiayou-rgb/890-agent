const presets={
    linear:['线性',0,0,1,1],easeIn:['缓入',.42,0,1,1],easeOut:['缓出',0,0,.58,1],
    easeInOut:['缓入缓出',.42,0,.58,1],smooth:['平滑',.25,.1,.25,1]
};
const clamp=x=>Math.max(0,Math.min(1,x));
const cubic=(t,p,q)=>3*(1-t)**2*t*p+3*(1-t)*t*t*q+t**3;
function presetCurve(preset){
    const [,x1,y1,x2,y2]=presets[preset];return {preset,x1,y1,x2,y2};
}
export function curveAt(track,propertyKey,start,end){
    const segments=track?.speedCurveSegments;
    return segments?.length?segments.find(s=>s.propertyKey===propertyKey && Math.abs(s.start-start)<.0005 && Math.abs(s.end-end)<.0005)?.curve:track?.speedCurve;
}
export function easedFraction(t,curve){
    if(!curve || t<=0 || t>=1 || curve.x1===curve.y1 && curve.x2===curve.y2)return t;
    let lo=0,hi=1;
    for(let i=0;i<22;i++){
        const mid=(lo+hi)/2;
        if(cubic(mid,clamp(curve.x1),clamp(curve.x2))<t)lo=mid;else hi=mid;
    }
    return cubic((lo+hi)/2,curve.y1,curve.y2);
}

export function editCameraCurve(anchor,initial,commit){
    const host=anchor.closest('.director-dialog'),timeline=anchor.closest('.director-keyframes');
    host.querySelector('.director-curve-editor')?.dispatchEvent(new Event('dismiss'));
    const editor=document.createElement('aside');editor.className='director-curve-editor';editor.setAttribute('aria-label','设置曲线');
    editor.innerHTML='<header><strong>设置曲线</strong></header><select aria-label="调整贝塞尔曲线"></select><canvas aria-label="曲线编辑器"></canvas><label>贝塞尔曲线参数<input aria-label="贝塞尔曲线参数"></label>';
    const select=editor.querySelector('select'),canvas=editor.querySelector('canvas'),input=editor.querySelector('input');
    select.add(new Option('调整贝塞尔曲线','custom'));
    for(const [key,[label]] of Object.entries(presets))select.add(new Option(label,key));
    let curve={...(initial || presetCurve('linear'))},drag=null;
    function point(x,y){return [20+209*x,229-209*y];}
    function draw(){
        const ratio=window.devicePixelRatio || 1;canvas.width=Math.round(249*ratio);canvas.height=canvas.width;
        const ctx=canvas.getContext('2d');ctx.scale(canvas.width/249,canvas.height/249);
        const fill=ctx.createLinearGradient(0,0,249,249);fill.addColorStop(0,'#383838');fill.addColorStop(1,'#303030');
        ctx.fillStyle=fill;ctx.fillRect(0,0,249,249);ctx.strokeStyle='#626262';ctx.lineWidth=2;
        ctx.beginPath();for(const y of [20.5,229.5]){ctx.moveTo(20,y);ctx.lineTo(229,y);}ctx.stroke();
        const a=point(curve.x1,curve.y1),b=point(curve.x2,curve.y2);
        ctx.strokeStyle='#5ddcff';ctx.beginPath();ctx.moveTo(20,229);ctx.lineTo(...a);ctx.moveTo(...b);ctx.lineTo(229,20);
        ctx.moveTo(20,229);ctx.bezierCurveTo(...a,...b,229,20);ctx.stroke();ctx.fillStyle=ctx.strokeStyle;
        for(const [x,y] of [a,b])ctx.fillRect(Math.round(x-3),Math.round(y-3),6,6);
        select.value=curve.preset || 'custom';input.value=[curve.x1,curve.y1,curve.x2,curve.y2].map(n=>Number(n.toFixed(2))).join(', ');
    }
    function apply(next){curve=next;draw();commit({...next});}
    select.onchange=()=>{if(presets[select.value])apply(presetCurve(select.value));};
    input.onchange=()=>{
        const values=input.value.split(',').map(v=>v.trim()===''?NaN:Number(v));
        if(values.length!==4 || !values.every(Number.isFinite)){draw();return;}
        const [x1,y1,x2,y2]=values;apply({preset:'custom',x1:clamp(x1),y1,x2:clamp(x2),y2});
    };
    input.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();input.blur();}};
    const coordinates=e=>{const r=canvas.getBoundingClientRect();return [(e.clientX-r.left)*249/r.width,(e.clientY-r.top)*249/r.height];};
    canvas.onpointerdown=e=>{
        if(e.button!==0 || drag)return;
        const [x,y]=coordinates(e),controls=[point(curve.x1,curve.y1),point(curve.x2,curve.y2)];
        const distances=controls.map(([a,b])=>Math.hypot(x-a,y-b));
        let handle=distances.indexOf(Math.min(...distances));
        if(distances[handle]>8){
            const distancesToLine=controls.map(([a,b],i)=>{
                const [sx,sy]=i?[229,20]:[20,229],dx=a-sx,dy=b-sy;
                const t=clamp(((x-sx)*dx+(y-sy)*dy)/(dx*dx+dy*dy || 1));
                return Math.hypot(x-sx-t*dx,y-sy-t*dy);
            });
            handle=distancesToLine.indexOf(Math.min(...distancesToLine));if(distancesToLine[handle]>6)return;
        }
        e.preventDefault();drag={id:e.pointerId,n:handle+1,original:curve};canvas.setPointerCapture(e.pointerId);
    };
    canvas.onpointermove=e=>{
        if(drag?.id!==e.pointerId)return;
        const [x,y]=coordinates(e);curve={...curve,preset:'custom',['x'+drag.n]:clamp((x-20)/209),['y'+drag.n]:(229-y)/209};draw();
    };
    canvas.onpointerup=e=>{
        if(drag?.id!==e.pointerId)return;
        const {original}=drag;drag=null;canvas.releasePointerCapture(e.pointerId);if(curve!==original)commit({...curve});
    };
    canvas.onpointercancel=()=>{if(drag){curve=drag.original;drag=null;draw();}};
    const listeners=new AbortController(),options={signal:listeners.signal};
    const size=new ResizeObserver(()=>editor.style.bottom=Math.max(0,window.innerHeight-timeline.getBoundingClientRect().top)+'px');
    function close(){listeners.abort();size.disconnect();editor.remove();}
    host.addEventListener('close',close,options);
    host.addEventListener('pointerdown',e=>{if(!editor.contains(e.target))close();},options);
    function dismiss(e){e.preventDefault();e.stopPropagation();close();if(anchor.isConnected)anchor.focus();}
    host.addEventListener('cancel',dismiss,options);
    document.addEventListener('keydown',e=>{
        if(e.key==='Escape' && [...document.querySelectorAll('dialog[open]')].at(-1)===host)dismiss(e);
    },{...options,capture:true});
    editor.addEventListener('dismiss',close,options);host.append(editor);size.observe(timeline);draw();
}
