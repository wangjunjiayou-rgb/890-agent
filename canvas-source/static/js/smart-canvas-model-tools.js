import './canvas-layer-split.js';
import {removeEdgeSpill,insetAlpha} from './smart-canvas-layer-edges.js';
import {confirmCanvasAction} from './smart-canvas-tabs.js';

export const modelGridPresets=[
    ['multiview','多机位九宫格','生成严格的 3×3 九宫格，九幅等大完整画面。主体在同一地点保持姿态和朝向，由相机走到正、背、左、右、前后斜侧、俯视、仰视和远景机位。每格背景、遮挡、透视与光源相对位置应随真实机位变化。'],
    ['turnaround','角色三视图','将参考角色绘成白底标准设定板，横向并列正面、侧面、背面全身等比视图与正面肖像特写；服装、比例和发型统一。','21:9'],
    ['character','角色设定图','以参考角色制作全身、多朝向、脸部、衣料及已有道具的设定板，保持外形与服装一致。文字只标注可见部位和视图名称，省略姓名、年龄、身高、体重、履历等未经提供的资料。'],
    ['face','角色脸部三视图','在白色背景中并排展示参考人物头部正面、四分之三及侧面，强调同一身份、发型和五官比例。','16:9','2K'],
    ['story4','剧情推演四宫格','按用户的剧情描述推演一个连续小事件，有参考图时延续图中角色、环境和动作。生成单张两行两列的四格图，左上是起因，右上是行动，左下是转折，右下是结果。每一格承接前一格的动作。'],
    ['scene','场景设定图','根据用户的场景描述或参考图生成一张场景设定板，展示全貌、反向视角和环境细节。有原图时沿用地形、地标、空间关系、光照和材质。仅绘制有依据的建筑，省略无法确认的高度、距离和角度数值。'],
    ['film','电影级光影校正','对这幅图进行电影摄影光影校正，恢复亮暗层次与主体轮廓，协调环境光和肌理，保持原构图、景别和主体身份。'],
].map(([id,name,instruction,ratio='16:9',resolution='4K'])=>({id,name,instruction,ratio,resolution}));

export const gridSceneHints={
    '剧情推演四宫格':'基于当前图片推演四格剧情。也可以输入剧情描述或连接参考图。',
    '场景设定图':'基于当前图片生成场景设定图。也可以输入场景描述或连接参考图。',
    '电影级光影校正':'基于原图校正电影光影和景别。可补充所需的光照、色调或景别。'
};

export const panoramaPreset={
    id:'panorama',name:'720全景',ratio:'2:1',resolution:'2K',
    instruction:'在画面中央的 2:1 区域生成完整的等距柱状投影全景图，上下多余区域留作裁切余量。水平方向覆盖 360 度，垂直方向覆盖 180 度，左右边缘自然无缝衔接。'
};
export const portraitPreset={
    id:'portrait',name:'人像质感调节',resolution:'2K',
    instruction:'细致校正原图人像的肤色、微对比和高光，保留自然毛孔、皮肤纹理、五官比例、发丝、真实年龄与原身份。保留既有构图与光源。'
};
const editorScenes=[
    ['分镜叙事',[
        ['blocking','调度故事板','生成带有运动轨迹等调度草图分镜','根据剧情绘制一张有连续镜头、机位和人物移动路线标注的调度故事板。保持场景轴线、人物方向与遮挡关系。'],
        ['storyboard','故事板','生成完整剧情片段','根据剧情制作一张连续叙事的故事板。按阅读顺序展现镜头变化、人物行动和故事转折。'],
        ['story4','','生成四格剧情推演']]],
    ['质感调节',[
        ['portrait','','降低 AI 感，优化人物质感与光影'],
        ['film','','调整画面光影质感']]],
    ['空间与机位',[['panorama','','生成全景场景图'],['multiview','','生成多视角机位图']]],
    ['设定图',[
        ['turnaround','','正侧背视图与脸部特写'],['face','','基于一张参考图生成脸部细节三视图'],
        ['character','','角色主视觉与设定拆解'],['scene','','角色主视觉与设定拆解']]]
];
export const editorPresetGroups=editorScenes.map(([group,rows])=>({
    group,items:rows.map(([id,label,description,instruction])=>{
        const preset=id==='portrait'?portraitPreset:id==='panorama'?panoramaPreset:modelGridPresets.find(p=>p.id===id);
        return {...(preset || {id,ratio:'16:9',resolution:'4K',instruction}),name:label || preset.name,description};
    })
}));

export function toolDialog(title,body){
    const d=document.createElement('dialog');d.className='sc-model-tool';d.setAttribute('aria-label',title);
    d.innerHTML='<header><h2></h2><button type="button" aria-label="关闭">×</button></header>'+body+'<output class="mt-status" role="status"></output>';
    d.querySelector('h2').textContent=title;d.querySelector('header button').onclick=()=>{if(!d.dataset.busy)d.close();};
    d.addEventListener('cancel',e=>{if(d.dataset.busy)e.preventDefault();});
    const closed=new Promise(resolve=>d.addEventListener('close',()=>{d.remove();resolve();},{once:true}));
    document.body.append(d);d.showModal();
    return {d,closed,status:d.querySelector('.mt-status')};
}

export function anchorImageTool(d,closed,frame){
    if(!frame)return;
    const place=()=>{
        if(!frame.isConnected)return;
        const rect=frame.getBoundingClientRect(),width=d.offsetWidth,height=d.offsetHeight;
        let left=rect.left+(rect.width-width)/2,top=rect.bottom+8;
        if(top+height>innerHeight-8){
            if(rect.top-height>=8)top=rect.top-height-8;
            else if(rect.right+width+16<=innerWidth || rect.left-width>=16){
                left=rect.right+width+16<=innerWidth?rect.right+8:rect.left-width-8;top=rect.top;
            }
        }
        d.style.margin='0';d.style.left=Math.max(8,Math.min(innerWidth-width-8,left))+'px';d.style.top=Math.max(8,Math.min(innerHeight-height-8,top))+'px';
    };
    const resize=new ResizeObserver(place);resize.observe(d);resize.observe(frame);window.addEventListener('resize',place);place();
    closed.then(()=>{resize.disconnect();window.removeEventListener('resize',place);});
}

export function sourceRatio(w,h){
    let a=w,b=h;while(b){[a,b]=[b,a%b];}
    return w/a+':'+h/a;
}

export async function acceptTool(d,operation){
    if(d.dataset.busy)return;
    d.dataset.busy='true';d.setAttribute('aria-busy','true');
    try{await operation();d.close();}
    catch(error){d.querySelector('.mt-status').textContent=error.message;}
    finally{delete d.dataset.busy;d.removeAttribute('aria-busy');}
}

export function localPoint(e,field){
    const r=field.getBoundingClientRect(),unit=n=>Math.min(1,Math.max(0,n));
    return {x:unit((e.clientX-r.left)/r.width),y:unit((e.clientY-r.top)/r.height)};
}

export async function layerEditor(source,upload,deliver,selectedId='',onExtract){
    const lib=globalThis.CanvasLayerSplit,initial=lib.normalizeDocument(source.layerDocument),draft=structuredClone(initial);
    const {d,closed,status}=toolDialog('编辑图层','<div class="mt-columns"><div class="mt-layer-stage"></div><section><div class="mt-layer-list"></div><label>预览背景<select data-proof aria-label="预览背景"><option value="">原背景</option><option value="#181818">深色衬底</option><option value="#f5f5f5">浅色衬底</option></select></label><button data-spill disabled>去除边缘底色</button><label>收边宽度（像素）<input data-inset type="number" min="1" max="32" step="1" value="2"></label><button data-contract disabled>收缩原始边缘</button><button data-reset>还原位置</button></section></div><footer><button data-ok disabled>合并</button></footer>');
    const stage=d.querySelector('.mt-layer-stage'),list=d.querySelector('.mt-layer-list'),ok=d.querySelector('[data-ok]');
    const canvas=document.createElement('canvas');canvas.width=draft.width;canvas.height=draft.height;stage.append(canvas);
    let selected=draft.layers.find(l=>l.id===selectedId && l.zIndex>0)?.id || '',drag;
    const proof=d.querySelector('[data-proof]'),spill=d.querySelector('[data-spill]'),inset=d.querySelector('[data-inset]'),contract=d.querySelector('[data-contract]');
    let adjusting=false;
    async function surface(url){
        const img=new Image();img.src=url;await img.decode();
        const c=document.createElement('canvas');c.width=img.naturalWidth;c.height=img.naturalHeight;const ctx=c.getContext('2d',{willReadFrequently:true});
        ctx.drawImage(img,0,0);return {img,ctx};
    }
    const surfaces=await Promise.all(draft.layers.map(l=>surface(l.url))).catch(error=>{d.close();throw error;});
    const originalLayers=initial.layers.map(l=>JSON.stringify(l));
    const changedCount=()=>draft.layers.filter((l,i)=>surfaces[i].pending || JSON.stringify(l)!==originalLayers[i]).length;
    const close=d.querySelector('header button');
    async function requestClose(){
        if(adjusting || d.dataset.busy)return;
        const count=changedCount();
        if(count && !await confirmCanvasAction('layers','放弃本次图层调整？',
            '已调整 '+count+' 个图层且尚未生成，关闭后不会保留。已分离的图层会保留在原节点，下次可直接打开。',close,'放弃'))return;
        d.close();
    }
    close.onclick=requestClose;
    d.addEventListener('cancel',e=>{e.preventDefault();requestClose();});
    function draw(){
        const ctx=canvas.getContext('2d');ctx.clearRect(0,0,canvas.width,canvas.height);
        if(proof.value){ctx.fillStyle=proof.value;ctx.fillRect(0,0,canvas.width,canvas.height);}
        draft.layers.forEach((l,i)=>{if(l.visible && (!proof.value || l.id===selected)){
            const point=drag?.layer===l?drag:l;ctx.globalAlpha=l.opacity;ctx.drawImage(surfaces[i].img,point.left,point.top,l.width,l.height);
        }});ctx.globalAlpha=1;
        const layer=draft.layers.find(l=>l.id===selected);if(layer){
            const point=drag?.layer===layer?drag:layer;ctx.strokeStyle='#56c8ff';ctx.lineWidth=Math.max(1,draft.width/450);ctx.strokeRect(point.left,point.top,layer.width,layer.height);
        }
        inset.disabled=contract.disabled=spill.disabled=adjusting || !layer || layer.zIndex===0;spill.textContent=layer?.edgeOriginalUrl?'还原边缘':'去除边缘底色';
        ok.disabled=adjusting || !changedCount();
        for(const b of list.children)b.setAttribute('aria-pressed',String(b.dataset.id===selected));
    }
    for(const l of [...draft.layers].reverse()){
        const b=document.createElement('button');b.textContent=l.zIndex===0?'背景 · 已锁定':l.name;b.disabled=l.zIndex===0;b.dataset.id=l.id;
        b.onclick=()=>{selected=l.id;draw();};list.append(b);
    }
    canvas.onpointerdown=e=>{
        if(d.dataset.busy || adjusting || e.button!==0 || drag)return;
        const p=localPoint(e,canvas),pt={x:p.x*draft.width,y:p.y*draft.height};
        const hitDoc=proof.value?{...draft,layers:draft.layers.filter(l=>l.id===selected)}:draft;
        const id=lib.hitLayer(hitDoc,pt,(l,x,y)=>{const s=surfaces[draft.layers.indexOf(l)];return s.ctx.getImageData(Math.min(s.img.width-1,Math.floor(x*s.img.width)),Math.min(s.img.height-1,Math.floor(y*s.img.height)),1,1).data[3];});
        if(proof.value && !id)return;
        const l=draft.layers.find(item=>item.id===id);selected=l?.zIndex>0?id:'';
        if(selected){drag={layer:l,clientX:e.clientX,clientY:e.clientY,pointerId:e.pointerId,left:l.left,top:l.top};canvas.setPointerCapture(e.pointerId);}
        draw();
    };
    function cancelDrag(){
        if(!drag)return;
        const {pointerId}=drag;drag=null;
        if(canvas.hasPointerCapture(pointerId))canvas.releasePointerCapture(pointerId);
        draw();
    }
    canvas.onpointermove=e=>{
        if(drag?.pointerId!==e.pointerId)return;
        if(!(e.buttons&1)){cancelDrag();return;}
        const rect=canvas.getBoundingClientRect();
        drag.left=drag.layer.left+(e.clientX-drag.clientX)*draft.width/rect.width;
        drag.top=drag.layer.top+(e.clientY-drag.clientY)*draft.height/rect.height;drag.moved=true;draw();
    };
    canvas.onpointerup=e=>{
        if(drag?.pointerId!==e.pointerId || e.button!==0)return;
        const {layer,left,top,moved}=drag,rect=canvas.getBoundingClientRect();
        const outside=e.clientX<rect.left || e.clientX>rect.right || e.clientY<rect.top || e.clientY>rect.bottom;
        const offImage=left+layer.width<=0 || top+layer.height<=0 || left>=draft.width || top>=draft.height;
        if(onExtract && moved && (outside || offImage)){
            cancelDrag();
            void acceptTool(d,async()=>{
                const next=await prepareLayers(),[foreground]=next.layers.splice(draft.layers.indexOf(layer),1);
                await onExtract({layer:{...foreground,left,top},layerDocument:next});
            });
        }else{
            if(moved){layer.left=Math.round(left);layer.top=Math.round(top);}cancelDrag();
        }
    };
    canvas.onpointercancel=canvas.onlostpointercapture=e=>{if(drag?.pointerId===e.pointerId)cancelDrag();};
    canvas.onpointerout=e=>{if(!e.relatedTarget && drag?.pointerId===e.pointerId)cancelDrag();};
    const visibility=()=>{if(document.hidden)cancelDrag();};
    window.addEventListener('blur',cancelDrag);document.addEventListener('visibilitychange',visibility);
    closed.then(()=>{window.removeEventListener('blur',cancelDrag);document.removeEventListener('visibilitychange',visibility);});
    d.querySelector('[data-reset]').onclick=()=>{if(!d.dataset.busy){draft.layers.forEach((l,i)=>{l.left=initial.layers[i].left;l.top=initial.layers[i].top;});draw();}};
    proof.onchange=()=>{if(proof.value && !selected)selected=draft.layers.find(l=>l.zIndex>0)?.id || '';draw();};
    spill.onclick=async()=>{
        const index=draft.layers.findIndex(l=>l.id===selected),l=draft.layers[index];if(!l || d.dataset.busy)return;
        adjusting=true;draw();
        try{
            if(l.edgeOriginalUrl){
                if(!/^\/(assets|output)\//.test(l.edgeOriginalUrl))throw Error('原始图层不可用');
                surfaces[index]=await surface(l.edgeOriginalUrl);l.url=l.edgeOriginalUrl;delete l.edgeOriginalUrl;status.textContent='已还原边缘';
            }else{
                const s=surfaces[index],w=s.img.width,h=s.img.height,bgIndex=draft.layers.findIndex(v=>v.zIndex===0),bg=initial.layers[bgIndex];
                if(!bg)throw Error('缺少原背景图层');
                const base=document.createElement('canvas');base.width=w;base.height=h;
                const ctx=base.getContext('2d',{willReadFrequently:true}),origin=l.matteOrigin || initial.layers[index];
                const sx=w/origin.width,sy=h/origin.height;ctx.drawImage(surfaces[bgIndex].img,(bg.left-origin.left)*sx,(bg.top-origin.top)*sy,bg.width*sx,bg.height*sy);
                const image=s.ctx.getImageData(0,0,w,h),result=removeEdgeSpill(image.data,ctx.getImageData(0,0,w,h).data,w,h);
                if(!result.count){status.textContent='未检出可修正的半透明边缘';return;}
                image.data.set(result.pixels);s.ctx.putImageData(image,0,0);s.img=s.ctx.canvas;s.pending=true;l.edgeOriginalUrl=l.url;status.textContent='已修正 '+result.count+' 个半透明像素';
            }
        }catch(error){status.textContent=error.message;}
        finally{adjusting=false;draw();}
    };
    contract.onclick=async()=>{
        const index=draft.layers.findIndex(l=>l.id===selected),layer=draft.layers[index];
        if(!layer || adjusting || d.dataset.busy || !inset.reportValidity())return;
        const radius=inset.valueAsNumber;if(!Number.isInteger(radius))return;
        adjusting=true;draw();
        try{
            const original=layer.edgeOriginalUrl || layer.url,s=await surface(original);
            const w=s.img.width,h=s.img.height,image=s.ctx.getImageData(0,0,w,h),result=insetAlpha(image.data,w,h,radius);
            if(!result.pixels.some((value,i)=>i%4===3 && value)){status.textContent='收边宽度过大，请调小后重试';return;}
            image.data.set(result.pixels);s.ctx.putImageData(image,0,0);s.img=s.ctx.canvas;s.pending=true;
            surfaces[index]=s;layer.edgeOriginalUrl=original;status.textContent='原始边缘已向内收缩 '+radius+' 像素';
        }catch(error){status.textContent=error.message;}
        finally{adjusting=false;draw();}
    };
    async function prepareLayers(){
        const next=structuredClone(draft);
        for(const [i,l] of next.layers.entries()){
            if(l.zIndex>0 && !l.matteOrigin && (l.left!==initial.layers[i].left || l.top!==initial.layers[i].top)){
                const {left,top,width,height}=initial.layers[i];l.matteOrigin={left,top,width,height};
            }
            if(surfaces[i].pending){
                const blob=await new Promise((resolve,reject)=>surfaces[i].ctx.canvas.toBlob(b=>b?resolve(b):reject(Error('图层编码失败')),'image/png'));
                l.url=(await upload(blob,'修正边缘.png')).url;
                draft.layers[i].url=l.url;surfaces[i].pending=false;
            }
        }
        return next;
    }
    ok.onclick=()=>acceptTool(d,async()=>{
        const next=await prepareLayers();
        const file=await upload(await lib.compositeBlob(next),'合并图层.png');next.compositeUrl=file.url;await deliver({urls:[file.url],layerDocument:next});
    });
    status.textContent='点选前景并拖动，合并后得到新的图片。';draw();return closed;
}
