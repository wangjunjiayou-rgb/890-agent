import {toolDialog,acceptTool,anchorImageTool,sourceRatio} from './smart-canvas-model-tools.js';
import {lightScene,lightDirections,rearLight} from './smart-canvas-light-scene.js';

const stops=[10,25,50,75,100],assetPath='/static/media/canvas-examples/lighting/';
const brightnessDrafts=new WeakMap();
const presets=[
    ['过曝胶片',{brightness:100,prompt:'柯达胶片质感'}],['蓝色逆光',{direction:'low-back',color:'#2d34fa'}],
    ['伦勃朗光',{direction:'high-front-left'}],['赛博朋克',{prompt:'让画面拥有《银翼杀手2045》同款打光，极简背景'}],
    ['落日迷幻',{reference:'sunset.jpg'}],['神秘暗调',{brightness:10,prompt:'百叶窗打光，神秘优雅'}],
    ['黄金时刻',{prompt:'让画面光影变成“黄金时刻”'}],['诺兰冷灰',{prompt:'让画面质感变成诺兰同款冷灰色调'}]
];
const newSettings=()=>({direction:'front',brightness:50,color:'#ffffff',rim:false,rimDirection:'back',touched:{}});

export async function lightingEditor(source,deliver,frame){
    const img=new Image();img.src=source.url;await img.decode();
    const {d,closed}=toolDialog('打光效果',`<div class="light-body">
        <div class="light-stage"><div class="light-view"><button data-front="0">透视</button><button data-front="1">正面</button></div><canvas aria-label="拖动调整光源方向"></canvas></div>
        <section class="light-controls"><div>全局 <label>智能模式<input type="checkbox" role="switch" aria-label="智能模式"></label></div>
        <div class="light-direction"></div>
        <label>亮度 <span><input name="percent" type="number" min="10" max="100" aria-label="亮度数值">%</span></label>
        <input name="level" type="range" min="0" max="4" step="1" aria-label="亮度">
        <div>颜色 <button class="light-swatch" aria-label="选择灯光颜色" aria-expanded="false"></button></div>
        <div class="light-picker" hidden><div class="light-sv" aria-label="饱和度与明度"><i></i></div><input name="hue" type="range" min="0" max="360" aria-label="色相"><label>HEX <input name="hex" maxlength="7" aria-label="颜色值"></label></div>
        <label>轮廓光<input name="rim" type="checkbox" role="switch" title="开启后可增加一个背后光源，支持9种背光角度"></label></section>
        <section class="light-smart" hidden><div>智能模式</div><textarea aria-label="打光描述" rows="3" placeholder="简单描述你想实现的打光效果，或者情绪风格"></textarea>
        <div class="light-upload"><input type="file" accept="image/*" hidden><button data-upload>上传打光参考图</button><button data-remove aria-label="移除打光参考图" hidden>×</button></div><div class="light-presets"></div></section>
        </div><footer><button data-reset>重置</button><button data-ok disabled>生成</button></footer>`);
    d.classList.add('mt-light-dialog');anchorImageTool(d,closed,frame);
    const q=s=>d.querySelector(s),state={...newSettings(),front:false};
    const draft=brightnessDrafts.get(frame);
    if(draft?.url===source.url){
        state.brightness=draft.value;
        if(draft.active)state.touched.brightness=true;
    }
    const smart=q('[aria-label="智能模式"]'),panel=q('.light-smart'),desc=q('textarea'),rim=q('[name=rim]'),level=q('[name=level]'),percent=q('[name=percent]');
    const swatch=q('.light-swatch'),picker=q('.light-picker'),hex=q('[name=hex]'),hue=q('[name=hue]'),sv=q('.light-sv');
    let reference=null,s=0,v=1,h=0;
    function field(key,value){
        state[key]=value;state.touched[key]=true;
        if(key==='direction' && rearLight(value))state.rim=false;
        paint();
    }
    const draw=lightScene(q('canvas'),img,state,(key,id)=>field(key,id));
    function enableSmart(){
        panel.hidden=!smart.checked;
        d.classList.toggle('light-show-smart',smart.checked);
    }
    smart.checked=localStorage.getItem('canvas.light.smart')==='1';enableSmart();
    smart.onchange=()=>{localStorage.setItem('canvas.light.smart',smart.checked?'1':'0');enableSmart();paint();};
    for(const id of ['left','top','right','front','bottom','back']){
        const b=document.createElement('button');b.textContent=lightDirections.get(id).label;b.dataset.key=id;b.onclick=()=>field('direction',id);q('.light-direction').append(b);
    }
    for(const b of d.querySelectorAll('[data-front]'))b.onclick=()=>{state.front=b.dataset.front==='1';paint();};
    level.onmousedown=()=>field('brightness',state.brightness);
    level.oninput=()=>{state.brightness=stops[Number(level.value)];paint();};
    percent.onchange=()=>{const n=Number(percent.value);if(!percent.value || !Number.isFinite(n)){paint();return;}field('brightness',stops.reduce((a,b)=>Math.abs(a-n)<=Math.abs(b-n)?a:b));};
    rim.onchange=()=>{state.rim=rim.checked;paint();};
    function setColor(value){
        const rgb=[1,3,5].map(i=>parseInt(value.slice(i,i+2),16)/255),[r,g,b]=rgb,min=Math.min(...rgb),max=Math.max(...rgb),delta=max-min;
        h=delta?((max===r?(g-b)/delta:max===g?2+(b-r)/delta:4+(r-g)/delta)*60+360)%360:h;s=max?delta/max:0;v=max;
        field('color',value.toLowerCase());
    }
    function applyHSV(){
        const f=n=>{const k=(n+h/60)%6;return Math.round(255*v*(1-s*Math.max(0,Math.min(k,4-k,1)))).toString(16).padStart(2,'0');};
        field('color','#'+f(5)+f(3)+f(1));
    }
    swatch.onclick=()=>{picker.hidden=!picker.hidden;swatch.setAttribute('aria-expanded',!picker.hidden);if(!picker.hidden)setColor(state.color);};
    hex.onchange=()=>{const c=hex.value.trim().replace(/^#/,'');if(/^[0-9a-f]{6}$/i.test(c))setColor('#'+c);else hex.value=state.color;};
    hex.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();hex.blur();}};
    hue.oninput=()=>{h=Number(hue.value);applyHSV();};
    function selectSV(e){const r=sv.getBoundingClientRect(),bound=n=>Math.max(0,Math.min(1,n));s=bound((e.clientX-r.left)/r.width);v=1-bound((e.clientY-r.top)/r.height);applyHSV();}
    sv.onpointerdown=e=>{sv.setPointerCapture(e.pointerId);selectSV(e);};sv.onpointermove=e=>{if(sv.hasPointerCapture(e.pointerId))selectSV(e);};
    d.addEventListener('pointerdown',e=>{if(!picker.hidden && !picker.contains(e.target) && !swatch.contains(e.target)){picker.hidden=true;swatch.setAttribute('aria-expanded','false');}});
    function setReference(file,path=''){
        if(reference?.file)URL.revokeObjectURL(reference.url);
        reference=file?{file,url:URL.createObjectURL(file)}:path?{url:assetPath+path}:null;
        const b=q('[data-upload]');b.replaceChildren();
        if(reference){const thumb=new Image();thumb.src=reference.url;thumb.alt='打光参考图';b.append(thumb);}
        else b.textContent='上传打光参考图';
        q('[data-remove]').hidden=!reference;
    }
    function chooseFile(file){
        if(!file)return;
        if(!file.type.startsWith('image/')){q('.mt-status').textContent='请选择图片文件';return;}
        setReference(file);q('.mt-status').textContent='';paint();
    }
    const file=q('[type=file]');q('[data-upload]').onclick=()=>file.click();file.onchange=()=>{chooseFile(file.files[0]);file.value='';};
    q('.light-upload').ondragover=e=>e.preventDefault();q('.light-upload').ondrop=e=>{e.preventDefault();chooseFile(e.dataTransfer.files[0]);};
    q('[data-remove]').onclick=()=>{setReference(null);paint();};desc.oninput=()=>paint();
    function reset(){
        Object.assign(state,newSettings());setReference(null);desc.value='';h=0;s=0;v=1;picker.hidden=true;swatch.setAttribute('aria-expanded','false');
        q('.mt-status').textContent='';paint();
    }
    q('[data-reset]').onclick=reset;
    presets.forEach(([label,p],i)=>{
        const b=document.createElement('button'),thumb=new Image();thumb.src=assetPath+(i+1)+'.webp';thumb.alt='';b.append(thumb,label);q('.light-presets').append(b);
        b.onclick=()=>{reset();for(const key of ['direction','brightness'])if(p[key]!=null)field(key,p[key]);if(p.color)setColor(p.color);
            desc.value=p.prompt || '';setReference(null,p.reference);paint();};
    });
    function paint(){
        for(const b of q('.light-direction').children)b.setAttribute('aria-pressed',state.touched.direction && b.dataset.key===state.direction?'true':'false');
        for(const b of d.querySelectorAll('[data-front]'))b.setAttribute('aria-pressed',String(state.front===(b.dataset.front==='1')));
        q('.light-stage').classList.toggle('is-set',Boolean(state.touched.direction));
        const canvas=q('canvas');canvas.dataset.direction=state.direction;canvas.dataset.rim=state.rimDirection;
        percent.value=state.brightness;level.value=stops.indexOf(state.brightness);level.classList.toggle('is-set',Boolean(state.touched.brightness));
        swatch.style.setProperty('--color',state.color);swatch.classList.toggle('is-set',Boolean(state.touched.color));
        hex.value=state.color;hue.value=h;sv.style.setProperty('--h',h);sv.firstChild.style.left=s*100+'%';sv.firstChild.style.top=(1-v)*100+'%';
        rim.checked=state.rim;rim.disabled=rearLight(state.direction);
        q('[data-ok]').disabled=!(Object.keys(state.touched).length || state.rim || desc.value.trim() || reference);draw();
    }
    q('[data-ok]').onclick=()=>acceptTool(d,async()=>{
        const parts=['为第一张来源图重新打光。保持原画幅、取景、主体、背景形状、材质与相机位置。已有太阳、灯具和反射物保留原位置，只改变表面受光、反光和投影。'];
        if(state.touched.direction || state.rim){
            const [x,y,z]=lightDirections.get(state.direction).v;
            parts.push('主光位于画面'+lightDirections.get(state.direction).label+'。亮面应朝向光源，背光面与反向投影保留阴影。');
            if(x>.5 || x<-.5)parts.push(x>0?'主体右侧受光，左侧相对压暗。':'主体左侧受光，右侧相对压暗。');
            if(Math.abs(y)>.5)parts.push(y>0?'光从上往下投射。':'光从下往上投射。');
            if(z<-.4)parts.push('主光从主体背面照来，减弱正面照度，突出边沿。');
        }
        if(state.touched.brightness)parts.push('主光亮度 '+state.brightness+'%。');
        if(state.touched.color)parts.push('光源色值 '+state.color+'，颜色用于受光区并与环境光自然过渡。');
        if(state.rim)parts.push('另加一道来自'+lightDirections.get(state.rimDirection).label+'的轮廓光。');
        if(reference)parts.push('只从第二张参考图取光效与光色。');
        if(desc.value.trim())parts.push(desc.value.trim());
        let lightReference=reference?.file;
        if(reference && !lightReference){const response=await fetch(reference.url);if(!response.ok)throw Error('打光参考图未能加载');lightReference=new File([await response.blob()],'打光参考图.jpg',{type:'image/jpeg'});}
        await deliver({refEdit:true,prompt:parts.join(''),ratio:sourceRatio(img.naturalWidth,img.naturalHeight),lightReference});
    });
    paint();await closed;
    if(frame)brightnessDrafts.set(frame,{url:img.getAttribute('src'),value:state.brightness,active:!!state.touched.brightness});
    if(reference?.file)URL.revokeObjectURL(reference.url);
}
