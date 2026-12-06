import {toolDialog,anchorImageTool} from './smart-canvas-model-tools.js';

export const anglePresets=[
    ['鱼眼视角',0,30,10,'极度特写镜头，广角镜头，边缘带有鱼眼畸变效果','镜头紧靠主体，主体正面靠近圆形像场中央；画面边缘有明显的桶形弯曲，像场外的四角呈黑色。'],
    ['倾斜视角',45,-30,5,'dutch angle，tilted frame'],
    ['正面俯拍',0,60,5,'从主体正前方上侧向下拍摄，呈现主体上表面和地面。'],
    ['正面仰拍',0,-30,5,'从正前方低机位向上拍摄，保留主体全貌及上方背景。'],
    ['全景俯拍',45,30,0,'远距离俯拍，环境占主导，主体在景中明显缩小。'],
    ['背面视角',180,0,5,'摄影机位于主体正后方，与主体同高，镜头沿主体背部中线平视。主体背面居中，左右两侧轮廓同时可见；正面被主体自身遮挡。主体保持原朝向和姿势。']
];
export function angleDirections(horizontal,pitch){
    const parts=[];
    if(horizontal)parts.push((horizontal>0?'向右':'向左')+'旋转'+Math.abs(horizontal)+'度');
    if(pitch)parts.push((pitch>0?'俯视':'仰视')+Math.abs(pitch)+'度');
    return parts;
}
export function chooseImageAngle(source,ratios,frame){
    const {d,closed,status}=toolDialog('多角度编辑器',`<div class="mt-chips"></div><div class="mt-angle"><div class="mt-orbit" title="拖动调整环绕和俯仰"><img alt="参考图"><div class="mt-sphere" aria-hidden="true"><i class="mt-orbit-camera"></i></div></div>
        <section><label>水平环绕 <output></output><input name="horizontal" type="range" min="0" max="345" step="15" value="0"></label>
        <label>垂直俯仰 <output></output><input name="pitch" type="range" min="-90" max="90" step="15" value="0"></label>
        <label>景别 <output></output><input name="zoom" type="range" min="0" max="10" step="5" value="5"></label>
        <label class="mt-angle-prompt"><span>提示词</span><input type="checkbox" role="switch" aria-label="提示词"></label>
        <textarea aria-label="额外提示词" placeholder="请输入提示词" rows="3" hidden></textarea></section></div>
        <footer><button data-reset>重置参数</button><button data-ok disabled>生成 1 张</button></footer>`);
    d.classList.add('mt-angle-dialog');
    anchorImageTool(d,closed,frame);
    const [h,v,z,enabled]=d.querySelectorAll('input'),out=d.querySelectorAll('label output'),ball=d.querySelector('.mt-orbit'),img=ball.querySelector('img'),sphere=ball.querySelector('.mt-sphere'),ok=d.querySelector('[data-ok]'),extra=d.querySelector('textarea');
    for(let angle=0;angle<180;angle+=15){
        const ring=document.createElement('i');ring.style.transform='rotateY('+angle+'deg)';sphere.append(ring);
    }
    for(let latitude=-60;latitude<=60;latitude+=15){
        const ring=document.createElement('i'),radians=latitude*Math.PI/180;
        ring.style.transform='translateY('+(75*Math.sin(radians))+'px) rotateX(90deg) scale('+Math.cos(radians)+')';sphere.append(ring);
    }
    let chosen=null,result=null,anchor;
    const view=()=>z.valueAsNumber===0?'全景':z.valueAsNumber===5?'中景':'特写';
    function update(tilt=v.valueAsNumber){
        sphere.style.transform='translate(-50%,-50%) rotateX('+tilt+'deg) rotateY('+h.value+'deg)';
        img.style.transform='translate(-50%,-50%) scale('+(.77+z.valueAsNumber*.045)+')';
        out[0].textContent=h.value+'°';out[1].textContent=v.value+'°';out[2].textContent=view();
        for(const slider of [h,v,z]){
            const position=(slider.valueAsNumber-Number(slider.min))/(Number(slider.max)-Number(slider.min))*100;
            const origin=slider===h?0:50;
            slider.style.setProperty('--fill-start',Math.min(origin,position)+'%');
            slider.style.setProperty('--fill-end',Math.max(origin,position)+'%');
        }
        extra.hidden=!enabled.checked;
        ok.disabled=!img.naturalWidth;
        for(const b of d.querySelectorAll('.mt-chips button'))b.setAttribute('aria-pressed',String(b.textContent===(chosen?.[0] || '自定义')));
    }
    const chips=d.querySelector('.mt-chips'),custom=document.createElement('button');custom.textContent='自定义';custom.onclick=()=>{chosen=null;update();};chips.append(custom);
    for(const preset of anglePresets){const b=document.createElement('button');b.textContent=preset[0];b.onclick=()=>{
        chosen=preset;h.value=preset[1];v.value=preset[2];z.value=preset[3];
        enabled.checked=preset[0]==='鱼眼视角' || preset[0]==='倾斜视角';extra.value=enabled.checked?preset[4]:'';update();
    };chips.append(b);}
    enabled.onchange=extra.oninput=()=>update();
    d.querySelector('[data-reset]').onclick=()=>{chosen=null;h.value=0;v.value=0;z.value=5;extra.value='';enabled.checked=false;update();};
    for(const input of [h,v,z])input.oninput=()=>{chosen=null;update();};
    function rotate(degrees){h.value=(Math.round(degrees/15)*15%360+360)%360;}
    for(const [direction,label,turn] of [['up','向上俯仰',0],['right','向右环绕',90],['down','向下俯仰',180],['left','向左环绕',270]]){
        const arrow=document.createElement('button');
        arrow.type='button';arrow.className='mt-angle-direction '+direction;arrow.setAttribute('aria-label',label);
        arrow.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" fill="none"><path transform="rotate('+turn+' 12 12)" d="M8 14l3.6464-3.6464a.5.5 0 0 1 .7072 0L16 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        arrow.onclick=()=>{
            if(direction==='up')v.value=Math.min(60,v.valueAsNumber+30);
            else if(direction==='down')v.value=Math.max(-30,v.valueAsNumber-30);
            else rotate(h.valueAsNumber+(direction==='right'?45:-45));
            chosen=null;update();
        };
        ball.append(arrow);
    }
    ball.onpointerdown=e=>{
        if(e.button!==0 || e.target.closest('button'))return;
        ball.setPointerCapture(e.pointerId);anchor={x:e.clientX,y:e.clientY,h:h.valueAsNumber,v:v.valueAsNumber};
    };
    ball.onpointermove=e=>{if(!anchor || !ball.hasPointerCapture(e.pointerId))return;
        rotate(anchor.h+(e.clientX-anchor.x)*.8);
        const tilt=Math.max(-90,Math.min(90,anchor.v-(e.clientY-anchor.y)*.8));
        v.value=Math.round(tilt/15)*15;chosen=null;update(tilt);
    };
    ball.onpointercancel=ball.onpointerup=()=>{if(anchor){anchor=null;update();}};
    img.onload=()=>update();img.onerror=()=>{status.textContent='参考图加载失败';update();};img.src=source.url;update();
    ok.onclick=()=>{
        const aspect=img.naturalWidth/img.naturalHeight;
        const gap=r=>{const [w,h]=r.split(':').map(Number);return Math.abs(Math.log(w/h/aspect));};
        const ratio=ratios.filter(r=>r!=='auto').reduce((a,b)=>gap(a)<=gap(b)?a:b);
        const horizontal=h.valueAsNumber>180?h.valueAsNumber-360:h.valueAsNumber,pitch=v.valueAsNumber;
        const directions=tilt=>angleDirections(horizontal,tilt).join('，') || '原方位';
        // The camera editor keeps the full orbit, while generation supports a narrower pitch.
        const generationPitch=Math.max(-30,Math.min(60,pitch));
        const presetHint=chosen && chosen!==anglePresets[0] && chosen!==anglePresets[1]?chosen[4]:'';
        const extraPrompt=enabled.checked?extra.value.trim():'';
        const lensHint=chosen?.[5] && extraPrompt===chosen[4]?'。'+chosen[5]:'';
        result={directions:chosen?.[0] || directions(pitch)+'，'+view(),ratio,prompt:'同一场景和同一主体，移动摄影机进行重新拍摄。机位相对原图'+directions(generationPitch)+'；景别为'+view()+'。保持主体身份、朝向、材质、光线与场景空间关系。新视点应展现符合机位的遮挡、透视与轮廓。'+presetHint+extraPrompt+lensHint};
        d.close();
    };
    return closed.then(()=>result);
}
