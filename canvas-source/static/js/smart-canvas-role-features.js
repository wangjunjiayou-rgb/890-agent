const folder='/static/images/canvas-character-studio/';
export const featurePresets=[
    ['痣','sticker_mole'],['疤痕_深','sticker_scar_1'],['疤痕_浅','sticker_scar_2'],
    ['全脸雀斑','sticker_facefreckles'],['脸颊雀斑','sticker_cheekfreckles']
].map(([name,file])=>({name,url:folder+file+'.png'}));

const prefix='贴图·',basePrefix='贴图底图·';
// A tall photograph occupies only part of the 425 × 542 reference portrait frame.
function portraitContentWidth(image){
    if(!image?.naturalWidth || !image.naturalHeight)return 0;
    const width=542*image.naturalWidth/image.naturalHeight;
    return width<425?width:0;
}
export function featureOrigin(image){
    return {x:50,y:portraitContentWidth(image)?14*550/542:14,fitPortrait:true};
}
function widthFraction(mark,image,exporting=false){
    const width=mark.fitPortrait && portraitContentWidth(image);
    if(width && exporting)return 106*mark.scale/width;
    return Math.round(106*mark.scale)/(width || 467);
}
const clamp=(v,min,max)=>Math.min(max,Math.max(min,v));
const degrees=value=>((value+180)%360+360)%360-180;
const precision=value=>Math.round(value*10000)/10000;
export const featureBaseKey=name=>basePrefix+name;
export const featureSetting=key=>key.startsWith(prefix) || key.startsWith(basePrefix) || key==='当前贴图';

export function readFeatures(style){
    const rows=[];
    for(const [key,value] of Object.entries(style)){
        if(!key.startsWith(prefix))continue;
        try{const [view,name,url,x,y,scale,rotation,fitPortrait]=JSON.parse(value);
            if(url?.startsWith('/') && [x,y,scale,rotation].every(Number.isFinite))
                rows.push({id:key.slice(prefix.length),view,name,url,x,y,scale,rotation,...(fitPortrait===true?{fitPortrait:true}:{})});
        }catch{}
    }
    if(!rows.length && style['素材·特征样式']){
        const point=/^(半身|全身)\s+(\d+)%\s+(\d+)%$/.exec(style['特征位置'] || '');
        const name=style['特征样式'],url=featurePresets.find(p=>p.name===name)?.url || style['素材·特征样式'];
        rows.push({id:'legacy',name,url,view:point?.[1] || '半身',x:Number(point?.[2] ?? 50),y:Number(point?.[3] ?? 14),scale:name==='痣'?.5:2.2,rotation:0});
    }
    return rows;
}
export function writeFeatures(style,items){
    for(const key of Object.keys(style))if(key.startsWith(prefix))delete style[key];
    for(const key of ['素材·特征样式','特征样式','特征位置','特征描述'])delete style[key];
    for(const {id,view,name,url,x,y,scale,rotation,fitPortrait} of items){
        const values=[view,name,url,precision(x),precision(y),precision(scale),precision(rotation)];
        if(fitPortrait)values.push(true);
        style[prefix+id]=JSON.stringify(values);
    }
}

// Keep transparent padding when drawing the image; only the selection handles hug the opaque pixels.
const boundsCache=new Map();
async function alphaBounds(img){
    await img.decode();
    if(boundsCache.has(img.src))return boundsCache.get(img.src);
    const scale=Math.min(1,256/Math.max(img.naturalWidth,img.naturalHeight)),canvas=document.createElement('canvas');
    const w=canvas.width=Math.max(1,Math.round(img.naturalWidth*scale)),h=canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
    const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0,w,h);
    const data=ctx.getImageData(0,0,w,h).data;let left=w,top=h,right=-1,bottom=-1;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++)if(data[(w*y+x)*4+3]>64){
        left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x);bottom=Math.max(bottom,y);
    }
    const result=right<0?[0,0,1,1]:[left/w,top/h,(right-left+1)/w,(bottom-top+1)/h];
    boundsCache.set(img.src,result);return result;
}

export function featureLayer({items,portrait,selected,editable,baked=false,editBase,select,commit,remove}){
    const layer=document.createElement('div');layer.className='studio-feature-layer';layer.dataset.testid='character-feature-layer';
    const measure=()=>{
        if(layer.offsetWidth)layer.style.setProperty('--feature-inverse-scale',String(1/Math.max(.01,layer.getBoundingClientRect().width/layer.offsetWidth)));
    };
    layer.onpointerenter=measure;requestAnimationFrame(measure);
    function markSelection(id){
        selected=id;
        for(const child of layer.children){
            const active=child.dataset.id===id && editable;child.classList.toggle('selected',active);
            child.querySelector('.studio-feature-box').setAttribute('aria-selected',String(active));
        }
        select(id);
    }
    for(const item of items){
        const art=document.createElement('div'),img=document.createElement('img'),box=document.createElement('div');
        art.className='studio-feature-art';art.dataset.id=item.id;art.dataset.testid='character-feature-asset';
        art.classList.toggle('selected',editable && selected===item.id);
        img.src=item.url;img.alt=item.name;img.draggable=false;if(baked)img.style.opacity='0';
        box.className='studio-feature-box';box.dataset.testid='character-feature-overlay';box.dataset.action='move';
        box.setAttribute('aria-selected',String(editable && selected===item.id));
        art.append(img,box);layer.append(art);
        function position(){
            art.style.left=item.x+'%';art.style.top=item.y+'%';art.style.width=(widthFraction(item,portrait)*100)+'%';
            art.style.transform='translate(-50%,-50%) rotate('+item.rotation+'deg)';
        }
        position();
        if(item.fitPortrait && portrait && !portrait.naturalWidth)portrait.addEventListener('load',position,{once:true});
        alphaBounds(img).then(([x,y,w,h])=>{
            Object.assign(box.style,{left:x*100+'%',top:y*100+'%',width:w*100+'%',height:h*100+'%'});
        }).catch(()=>{});
        if(!editable)continue;
        const handle=(action,label,corner='')=>{
            const b=document.createElement(corner?'div':'button');b.dataset.action=action;b.className='feature-'+action;
            if(corner){b.dataset.corner=corner;b.setAttribute('aria-hidden','true');}
            else{b.type='button';b.setAttribute('aria-label',label);b.title=label;}
            if(action==='rotate')b.textContent='↻';if(action==='remove')b.textContent='×';
            box.append(b);return b;
        };
        for(const corner of ['nw','ne','sw','se'])handle('scale','',corner);
        const rotate=handle('rotate','旋转'),del=handle('remove','删除贴图');
        del.onclick=event=>{event.stopPropagation();remove(item.id);};
        rotate.onkeydown=e=>{
            if(!['ArrowLeft','ArrowRight'].includes(e.key))return;
            e.preventDefault();e.stopPropagation();item.rotation=degrees(item.rotation+(e.key==='ArrowLeft'?-5:5));position();commit(item);
        };
        box.onpointerdown=e=>{
            if(e.button!==0)return;
            if(e.target.closest('[data-action="remove"]'))return;
            e.preventDefault();e.stopPropagation();
            if(baked){markSelection(item.id);editBase();return;}
            if(selected!==item.id){markSelection(item.id);return;}
            const action=e.target.closest('[data-action]').dataset.action,r=layer.getBoundingClientRect();
            if(!r.width || !r.height)return;
            const start={...item},cx=r.left+r.width*item.x/100,cy=r.top+r.height*item.y/100;
            const angle=(x,y)=>Math.atan2(y-cy,x-cx)*180/Math.PI;
            const distance=(x,y)=>Math.max(1,Math.hypot(x-cx,y-cy));
            const move=event=>{
                if(event.pointerId!==e.pointerId)return;
                if(action==='scale')item.scale=clamp(start.scale*distance(event.clientX,event.clientY)/distance(e.clientX,e.clientY),.05,8);
                else if(action==='rotate')item.rotation=degrees(start.rotation+angle(event.clientX,event.clientY)-angle(e.clientX,e.clientY));
                else{item.x=clamp(start.x+100*(event.clientX-e.clientX)/r.width,0,100);item.y=clamp(start.y+100*(event.clientY-e.clientY)/r.height,0,100);}
                position();
            };
            const end=event=>{
                if(event.pointerId!==e.pointerId)return;
                box.onpointermove=box.onpointerup=box.onpointercancel=box.onlostpointercapture=null;
                if(box.hasPointerCapture(e.pointerId))box.releasePointerCapture(e.pointerId);
                if(['x','y','scale','rotation'].some(k=>item[k]!==start[k]))commit(item);
            };
            box.onpointermove=move;box.onpointerup=box.onpointercancel=box.onlostpointercapture=end;box.setPointerCapture(e.pointerId);
        };
    }
    return layer;
}

export function featurePicker({ui,presetsKey,items,selectedUrl,onAdd,onError}){
    const {element:E,button:B}=ui,group=E('fieldset','studio-feature-options'),grid=E('div');
    group.append(E('legend','','纹身 & 疤痕'),grid);
    let stored=[];try{stored=JSON.parse(localStorage.getItem(presetsKey)) || [];}catch{}
    const recent=[],known=new Set(featurePresets.map(p=>p.url));
    function remember(option){
        if(!option?.url || known.has(option.url) || recent.length>=32)return;
        known.add(option.url);recent.push({name:option.name,url:option.url});
    }
    items.forEach(remember);if(Array.isArray(stored))stored.forEach(remember);
    for(const [index,option] of [...featurePresets,...recent].entries()){
        const personal=index>=featurePresets.length,b=B('',()=>onAdd(option)),pill=E('span','studio-feature-pill'),img=E('img');
        img.alt='';img.src=option.url;pill.append(img);b.append(pill,E('span','studio-feature-label',personal?'自定义':option.name));
        if(personal){b.title=option.name;b.setAttribute('aria-label','使用自定义贴图 '+option.name);}
        b.setAttribute('aria-pressed',String(option.url===selectedUrl));b.dataset.featureUrl=option.url;grid.append(b);
    }
    const file=E('input');file.type='file';file.accept='image/*';file.hidden=true;file.setAttribute('aria-label','上传自定义贴图');
    const custom=B('',()=>file.click()),pill=E('span','studio-feature-pill');
    const icon=E('i');icon.dataset.lucide='upload';pill.append(icon);custom.append(pill,E('span','studio-feature-label','自定义'));grid.append(custom);group.append(file);
    file.onchange=async()=>{
        const source=file.files[0];if(!source)return;custom.disabled=true;custom.setAttribute('aria-busy','true');
        try{
            const image=await createImageBitmap(source);image.close();
            const asset=await ui.upload(source,source.name);
            const option={name:source.name.replace(/\.[^.]+$/,'').slice(0,50) || '自定义',url:asset.url};
            try{localStorage.setItem(presetsKey,JSON.stringify([option,...recent.filter(r=>r.url!==option.url)].slice(0,32)));}catch{}
            if(group.isConnected)onAdd(option);
        }catch(e){if(group.isConnected)onError(e.message || '贴图上传失败');}
        finally{file.value='';custom.disabled=false;custom.removeAttribute('aria-busy');}
    };
    return group;
}

export async function renderFeatureParts(ui,parts,items,roleNames,cache){
    const load=async url=>{const img=new Image();img.src=url;await img.decode();return img;};
    return Promise.all(parts.map(async part=>{
        const marks=items.filter(m=>(parts.find(p=>p.name===roleNames[m.view==='半身'?0:1]) || parts[0])===part);
        if(!marks.length)return part;
        const key=JSON.stringify([part,marks]);if(cache.has(key))return cache.get(key);
        const base=await load(await ui.localAsset(part)),canvas=document.createElement('canvas');
        canvas.width=base.naturalWidth;canvas.height=base.naturalHeight;
        const ctx=canvas.getContext('2d');ctx.drawImage(base,0,0);
        for(const m of marks){
            const img=await load(m.url),w=canvas.width*widthFraction(m,base,true),h=w*img.naturalHeight/img.naturalWidth;
            ctx.save();ctx.translate(canvas.width*m.x/100,canvas.height*m.y/100);ctx.rotate(m.rotation*Math.PI/180);
            ctx.drawImage(img,-w/2,-h/2,w,h);ctx.restore();
        }
        const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));if(!blob)throw Error('角色贴图导出失败');
        const asset={name:part.name,url:(await ui.upload(blob,part.name+'-特征.png')).url};cache.set(key,asset);return asset;
    }));
}
