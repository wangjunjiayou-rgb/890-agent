// Old projects may still contain one of these effect nodes.
export const effects=[
    {id:'curtain',name:'舞台开幕',author:'890 工作台',url:'/static/images/canvas-cast/curtain.webm'},
    {id:'iris',name:'圆形揭幕',author:'890 工作台',url:'/static/images/canvas-cast/iris.webm'}
];

export function drawEffect(ctx,image,key,t){
    const {width:w,height:h}=ctx.canvas;
    const scale=Math.min(w/image.naturalWidth,h/image.naturalHeight);
    ctx.fillStyle='#172127';ctx.fillRect(0,0,w,h);
    ctx.drawImage(image,(w-image.naturalWidth*scale)/2,(h-image.naturalHeight*scale)/2,image.naturalWidth*scale,image.naturalHeight*scale);
    const progress=Math.min(1,t/.85),ease=progress*progress*(3-2*progress);
    if(key==='iris'){
        ctx.beginPath();ctx.rect(0,0,w,h);ctx.arc(w/2,h/2,Math.hypot(w,h)*ease/2,0,2*Math.PI,true);
        ctx.fillStyle='#111b24';ctx.fill('evenodd');return;
    }
    const panel=(w/2+1)*(1-ease);
    for(let i=0;i<Math.ceil(panel);i++){
        const fold=(1+Math.cos(i/Math.max(1,panel)*Math.PI*16))/2,light=Math.round(17+fold*19);
        ctx.fillStyle='hsl(351 56% '+light+'%)';ctx.fillRect(i,0,1,h);ctx.fillRect(w-1-i,0,1,h);
    }
}

export async function applyEffect(key,url){
    if(!effects.some(e=>e.id===key && e.kind!=='image'))throw Error('此特效不支持本地渲染');
    const image=new Image();image.src=url;await image.decode();
    const canvas=document.createElement('canvas'),wide=image.naturalWidth>=image.naturalHeight;
    canvas.width=wide?854:480;canvas.height=wide?480:854;
    const ctx=canvas.getContext('2d'),mime=['video/webm;codecs=vp9','video/webm;codecs=vp8','video/webm'].find(v=>window.MediaRecorder?.isTypeSupported(v));
    if(!mime || !canvas.captureStream)throw Error('当前浏览器无法录制特效，请用 Edge 或 Chrome 打开画布');
    drawEffect(ctx,image,key,0);
    const stream=canvas.captureStream(24),chunks=[];
    try{
        const recorder=new MediaRecorder(stream,{mimeType:mime,videoBitsPerSecond:1800000});
        const blob=await new Promise((resolve,reject)=>{
            let timer;
            recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
            recorder.onerror=e=>{clearInterval(timer);reject(e.error || Error('特效渲染失败'));};
            recorder.onstop=()=>{clearInterval(timer);resolve(new Blob(chunks,{type:'video/webm'}));};
            recorder.start();
            const start=performance.now();
            timer=setInterval(()=>{const t=(performance.now()-start)/2000;drawEffect(ctx,image,key,Math.min(t,1));if(t>=1){clearInterval(timer);recorder.stop();}},1000/24);
        });
        if(!blob.size)throw Error('未取得特效视频');
        return blob;
    }finally{for(const track of stream.getTracks())track.stop();}
}
