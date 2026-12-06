import {cropVideoSubject} from './smart-canvas-video-subject-crop.js';

const modes={'subject-modify':'主体修改','subject-replace':'主体替换','subject-remove':'主体消除'};
const tools=[['point','点选','map-pin'],['box','框选','square-dashed'],['brush','画笔','brush'],['eraser','橡皮','eraser']];
const clamp=(n,min=0,max=1)=>Math.max(min,Math.min(max,n));
const rectOf=(a,b)=>({x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(b.x-a.x),height:Math.abs(b.y-a.y)});
const validBox=b=>b&&[b.x,b.y,b.width,b.height].every(Number.isFinite)&&b.width>0&&b.height>0;
const center=b=>({x:b.x+b.width/2,y:b.y+b.height/2});
const markBox=m=>m.candidates[m.index]?.bbox||m.geometry.bbox;
const pairWarnings={
    contained:'一个标记包含了另一个标记，可能导致修改目标不清晰',
    overlap:'两个标记存在重叠，可能导致修改目标不清晰',
    close:'两个标记距离较近，可能导致修改目标不清晰'
};
function pairWarning(box,peers,self,width,height){
    if(!box)return '';
    const contains=(a,b)=>a.x<=b.x&&a.y<=b.y&&a.x+a.width>=b.x+b.width&&a.y+a.height>=b.y+b.height;
    const diagonal=b=>Math.hypot(b.width*width,b.height*height);
    let warning='';
    for(const peer of peers){
        const b=markBox(peer);if(peer===self||!b)continue;
        if(contains(box,b)||contains(b,box))return pairWarnings.contained;
        const dx=Math.max(box.x,b.x)-Math.min(box.x+box.width,b.x+b.width);
        const dy=Math.max(box.y,b.y)-Math.min(box.y+box.height,b.y+b.height);
        if(dx<0&&dy<0)return pairWarnings.overlap;
        const gap=Math.hypot(Math.max(0,dx)*width,Math.max(0,dy)*height);
        const high=Math.max(6,.01*Math.min(width,height),.03*(diagonal(box)+diagonal(b)));
        if(gap<high)return pairWarnings.close;
        if(gap<2*high)warning=pairWarnings.close;
    }
    return warning;
}
function dimensionError(width,height,kind){
    if(Math.min(width,height)<300||Math.max(width,height)>6000)return kind+'的宽和高都需在 300–6000 像素之间。';
    if(width/height<.4||width/height>2.5)return kind+'的宽高比需在 0.4–2.5 之间。';
    if(kind==='源视频'&&(width*height<409600||width*height>8295044))return '源视频宽 × 高需在 409,600–8,295,044 像素之间。';
    return '';
}
async function replacementSize(url){
    const i=new Image();i.src=url;await i.decode();
    const error=dimensionError(i.naturalWidth,i.naturalHeight,'替换图');if(error)throw Error(error);
    return {width:i.naturalWidth,height:i.naturalHeight};
}

function makeFilmstrip(holder,url){
    const reader=document.createElement('video');
    reader.muted=true;reader.playsInline=true;reader.preload='auto';reader.crossOrigin='anonymous';
    let index=0;
    function finish(){reader.onloadeddata=reader.onseeked=reader.onerror=null;reader.removeAttribute('src');reader.load();}
    reader.onloadeddata=()=>{
        reader.onloadeddata=null;
        if(!Number.isFinite(reader.duration)||!reader.videoWidth){finish();return;}
        reader.onseeked=()=>{
            const cell=document.createElement('canvas');cell.height=92;cell.width=Math.max(1,Math.round(92*reader.videoWidth/reader.videoHeight));
            cell.getContext('2d').drawImage(reader,0,0,cell.width,cell.height);holder.append(cell);
            if(++index===12){finish();return;}
            reader.currentTime=(index+.5)*reader.duration/12;
        };
        reader.currentTime=reader.duration/24;
    };
    reader.onerror=finish;reader.src=url;
    return finish;
}

export function openVideoSubjectPicker({source,mode,graph,element,button,icons,upload,recognize,commit,chooseReplacement,stillCurrent}){
    const title=modes[mode],sourceUrl=source?.url;
    if(!title||!sourceUrl)throw Error('请先选择有成片的视频节点');
    const existing=document.querySelector('dialog.video-subject-picker');
    if(existing){existing.focus();return Promise.resolve(false);}
    const limit=mode==='subject-replace'?2:4,entry=document.activeElement;
    const dlg=element('dialog','video-subject-picker'),stage=element('div','video-subject-stage');
    dlg.setAttribute('aria-label',title);
    const toolbar=element('div','video-subject-tools'),frame=element('div','video-subject-frame'),foot=element('div','video-subject-footer');
    frame.tabIndex=0;frame.setAttribute('aria-label','视频画面标记区');
    const media=element('video'),ink=element('canvas','video-subject-ink'),pins=element('div','video-subject-pins');
    media.preload='auto';media.muted=true;media.playsInline=true;media.crossOrigin='anonymous';
    const film=element('div','video-subject-film'),thumbs=element('div','video-subject-thumbs'),seek=element('input'),badgeRow=element('div','video-subject-times');
    seek.type='range';seek.min='0';seek.step='.01';seek.value='0';seek.disabled=true;seek.setAttribute('aria-label','选择视频帧');
    const progress=element('i','video-subject-playhead'),previewFrame=element('canvas','video-subject-preview-frame'),count=element('output'),notice=element('div','video-subject-notice');
    previewFrame.width=previewFrame.height=88;previewFrame.setAttribute('aria-label','当前帧预览');
    notice.setAttribute('role','status');notice.setAttribute('aria-live','polite');
    let activeTool='point',selected=null,marks=[],gesture=null,pending=null,done=false,busy=false,committing=false,external=false,finish;
    let size=.04,brushDraft=[];
    const erasedMarks=new Set();
    const result=new Promise(resolve=>{finish=resolve;}),controller=new AbortController();
    const action=(label,glyph,fn)=>{const b=button('',fn,glyph);b.setAttribute('aria-label',label);b.title=label;return b;};
    const closeBtn=action('退出','x',()=>close(false)),reset=action('重置标记','rotate-ccw',()=>{marks=[];brushDraft=[];erasedMarks.clear();selected=null;pending=null;gesture=null;notice.textContent='';paint();});
    const toolsUI=new Map(tools.map(([key,name,glyph])=>[key,action(name,glyph,()=>chooseTool(key))]));
    const brush=element('input','video-subject-brushsize');brush.type='range';brush.min='.01';brush.max='.12';brush.step='.005';brush.value=size;
    brush.setAttribute('aria-label','笔刷大小');brush.oninput=()=>{size=brush.valueAsNumber;};
    const boxBar=element('div','video-subject-boxbar');
    const cancelBox=action('取消框选','x',()=>{pending=null;paint();frame.focus();});
    const confirmBox=action('确认框选','check',()=>{if(!pending)return;const geom=pending;pending=null;add(geom);});boxBar.append(cancelBox,confirmBox);
    const confirm=button(mode==='subject-remove'?'生成':'确认',()=>submit());confirm.className='video-subject-confirm';
    const name=element('div','video-subject-name',source.title||'视频节点');
    toolbar.setAttribute('role','toolbar');toolbar.setAttribute('aria-label',title+'工具');closeBtn.append(element('span','',title),count);
    toolbar.append(closeBtn,element('i','video-subject-divider'),...toolsUI.values(),element('i','video-subject-divider'),brush,reset);
    film.append(thumbs,badgeRow,progress,seek);foot.append(previewFrame,film,confirm);frame.append(media,name,ink,pins,boxBar);
    stage.append(toolbar,frame,foot,notice);dlg.append(stage);document.body.append(dlg);dlg.showModal();
    const stopFilm=makeFilmstrip(thumbs,sourceUrl);
    function available(){return !done&&dlg.isConnected&&graph.nodes.some(n=>n.id===source.id&&n.url===sourceUrl)&&(!stillCurrent||stillCurrent());}
    function alive(){if(available())return true;if(!done)close(false,true);return false;}
    const watcher=setInterval(()=>{if(!committing)alive();},350);
    function close(applied,force=false){
        if(done||committing&&!force)return;
        done=true;controller.abort();clearInterval(watcher);observer.disconnect();stopFilm();media.removeAttribute('src');media.load();
        marks=[];gesture=pending=null;dlg.remove();if(entry?.isConnected)entry.focus({preventScroll:true});finish(applied);
    }
    dlg.addEventListener('cancel',event=>{
        event.preventDefault();const pane=stage.querySelector('.video-subject-library');
        if(pane){pane.remove();frame.focus();}else if(!external)close(false);
    });
    dlg.addEventListener('close',()=>{if(!external&&!dlg.open)close(false);});
    const observer=new ResizeObserver(()=>drawInk());observer.observe(frame);
    function chooseTool(key){if(busy||key===activeTool)return;finishStrokes();activeTool=key;pending=gesture=null;notice.textContent='';paint();}
    function timeTo(n){
        if(busy||!alive()||seek.disabled)return;
        finishStrokes();media.pause();selected=null;pending=gesture=null;media.currentTime=clamp(n,0,Math.max(0,media.duration-.001));syncTime();
    }
    seek.oninput=()=>timeTo(seek.valueAsNumber);
    function syncTime(){
        if(!Number.isFinite(media.duration))return;
        seek.value=media.currentTime;progress.style.left=100*media.currentTime/media.duration+'%';
        seek.setAttribute('aria-valuetext',media.currentTime.toFixed(2)+' / '+media.duration.toFixed(2)+' 秒');
        if(media.readyState>=2){
            const w=media.videoWidth,h=media.videoHeight,s=Math.min(w,h);
            if(s>0)previewFrame.getContext('2d').drawImage(media,(w-s)/2,(h-s)/2,s,s,0,0,88,88);
        }
        paint();
    }
    media.onloadedmetadata=()=>{
        if(!alive())return;
        const problem=Number.isFinite(media.duration)&&media.duration>=4&&media.duration<=30?dimensionError(media.videoWidth,media.videoHeight,'源视频'):'本机视频编辑支持 4–30 秒的源片，请先截取合适的片段。';
        seek.max=media.duration||0;seek.disabled=!!problem;
        frame.style.setProperty('--subject-ratio',media.videoWidth+'/'+media.videoHeight);
        frame.style.setProperty('--subject-aspect',media.videoWidth/media.videoHeight);
        frame.style.setProperty('--subject-width',media.videoWidth+'px');
        if(problem)notice.textContent=problem;
        syncTime();
    };
    media.onloadeddata=media.onseeked=syncTime;media.onerror=()=>{if(done)return;seek.disabled=true;notice.textContent='无法读取视频，请重新打开源视频后再试。';paint();};media.src=sourceUrl;
    function note(t){notice.textContent=t;}
    function normalized(e){const b=frame.getBoundingClientRect();return {x:clamp((e.clientX-b.left)/b.width),y:clamp((e.clientY-b.top)/b.height)};}
    function drawInk(){
        const w=frame.clientWidth,h=frame.clientHeight;
        if(!w||!h)return;
        ink.width=w;ink.height=h;const ctx=ink.getContext('2d');
        ctx.lineWidth=1.5;ctx.fillStyle='rgba(47,107,255,.16)';
        const peers=marks.filter(onThisFrame),warningColor='#ff9a2d';
        const warningFor=(box,m)=>pairWarning(box,peers,m,media.videoWidth,media.videoHeight);
        for(const m of peers.filter(m=>!m.collapsed)){
            const b=markBox(m),warning=warningFor(b,m);
            ctx.strokeStyle=warning?warningColor:'#2f6bff';
            if(b){ctx.fillRect(b.x*w,b.y*h,b.width*w,b.height*h);ctx.strokeRect(b.x*w,b.y*h,b.width*w,b.height*h);}
            if(m.geometry.tool==='brush')paintStrokes(m.geometry.strokes,m.geometry.brushSize,warning);
        }
        function paintStrokes(strokes,radius,warning){
            ctx.save();ctx.lineCap=ctx.lineJoin='round';ctx.strokeStyle=warning?warningColor:'rgba(47,107,255,.48)';ctx.lineWidth=Math.max(2,radius*Math.min(w,h));
            for(const points of strokes){ctx.beginPath();points.forEach((p,i)=>i?ctx.lineTo(p.x*w,p.y*h):ctx.moveTo(p.x*w,p.y*h));ctx.stroke();}
            ctx.restore();
        }
        const g=gesture||pending;
        if(brushDraft.length||g?.tool==='brush'){
            const strokes=g?.tool==='brush'?[...brushDraft,g.points]:brushDraft;
            const draft={points:strokes.flat()};setGestureBox(draft);
            paintStrokes(strokes,size,warningFor(draft.bbox));
        }
        if(g?.tool==='box'&&g.bbox){const b=g.bbox;ctx.save();ctx.setLineDash([4,4]);ctx.strokeStyle='#2f6bff';
            if(pending){ctx.beginPath();ctx.rect(0,0,w,h);ctx.rect(b.x*w,b.y*h,b.width*w,b.height*h);ctx.fillStyle='#0009';ctx.fill('evenodd');ctx.strokeStyle='white';}
            if(warningFor(b))ctx.strokeStyle=warningColor;
            ctx.strokeRect(b.x*w,b.y*h,b.width*w,b.height*h);ctx.restore();}
    }
    function tooSmall(box,area=box?.width*box?.height){
        if(!box)return false;
        const w=media.videoWidth,h=media.videoHeight;
        return Math.min(box.width*w,box.height*h)<Math.max(12,.012*Math.min(w,h))||area<.0004;
    }
    function canSubmit(){
        const ready=marks.filter(m=>m.candidates.length>0);
        return ready.length>0&&!pending&&!gesture&&!brushDraft.length&&!marks.some(m=>m.loading||m.uploading||tooSmall(m.candidates[m.index]?.bbox||m.geometry.bbox))&&
            (mode!=='subject-replace'||ready.every(m=>m.replacement));
    }
    function onThisFrame(m){return Math.abs(media.currentTime-m.time)<.1;}
    function remove(m){erasedMarks.delete(m);marks=marks.filter(v=>v!==m);if(selected===m)selected=null;paint();}
    function paint(){
        if(done)return;
        if(!notice.textContent||Object.values(pairWarnings).includes(notice.textContent)){
            notice.textContent=selected?.candidates.length&&onThisFrame(selected)
                ?pairWarning(markBox(selected),marks.filter(onThisFrame),selected,media.videoWidth,media.videoHeight):'';
        }
        toolsUI.forEach((b,k)=>{b.disabled=busy;b.setAttribute('aria-pressed',String(k===activeTool));});
        brush.hidden=!['brush','eraser'].includes(activeTool);brush.disabled=busy;count.textContent=marks.length+'/'+limit;
        reset.disabled=busy||!marks.length&&!pending&&!brushDraft.length;
        confirm.disabled=busy||!canSubmit();closeBtn.disabled=committing;boxBar.hidden=!pending;confirmBox.disabled=busy;
        if(pending){
            const b=pending.bbox;boxBar.style.left='clamp(39px,'+((b.x+b.width/2)*100)+'%,calc(100% - 39px))';
            boxBar.style.top='clamp(0px,calc('+((b.y+b.height)*100)+'% + 8px),calc(100% - 36px))';
        }
        pins.replaceChildren();badgeRow.replaceChildren();drawInk();
        for(const [idx,m] of marks.entries()){
            const badge=button(String(idx+1),()=>timeTo(m.time));badge.title='跳到标记 '+(idx+1);badge.setAttribute('aria-label',badge.title);
            badge.disabled=busy;badge.style.left=clamp(m.time/(media.duration||1))*100+'%';badgeRow.append(badge);
            if(!onThisFrame(m))continue;
            const cand=m.candidates[m.index],b=cand?.bbox||m.geometry.bbox,point=b?{x:b.x+b.width/2,y:b.y}:m.geometry.point;
            const pin=button(String(idx+1),()=>{if(!busy){selected=m;m.collapsed=false;paint();}});pin.className='video-subject-pin';pin.setAttribute('aria-label','标记 '+(idx+1));pin.disabled=busy;
            pin.setAttribute('aria-pressed',String(selected===m));pin.dataset.failed=badge.dataset.failed=String(!cand&&!m.loading);
            pin.style.left='clamp(12px,'+point.x*100+'%,calc(100% - 12px))';pin.style.top='clamp(12px,'+point.y*100+'%,calc(100% - 12px))';pins.append(pin);
            if(m.collapsed)continue;
            const card=element('div','video-subject-card');card.style.setProperty('--anchor',point.x*100+'%');
            card.style.top='clamp(0px, calc('+point.y*100+'% + 12px), max(0px, 100% - 51px))';card.setAttribute('role','group');card.setAttribute('aria-label','标记 '+(idx+1)+' 设置');pins.append(card);
            const bar=element('div','video-subject-cardrow');card.append(bar);
            if(m.loading){bar.append(element('span','','识别中…'));}
            else if(!cand){
                bar.append(element('span','','识别失败'),action('重试识别','rotate-ccw',()=>analyze(m)));
                if(m.geometry.tool==='box'||m.geometry.tool==='brush')card.append(button('使用此选区',()=>{m.candidates=[{label:'手动选区',bbox:m.geometry.bbox}];m.index=0;note('已使用手动选区');paint();}));
                else card.append(button('重新框选',()=>{remove(m);chooseTool('box');}));
            }else{
                const choices=element('select');choices.setAttribute('aria-label','识别对象');choices.disabled=busy;
                m.candidates.forEach((v,i)=>choices.add(new Option(v.label,String(i),false,m.index===i)));
                choices.onchange=()=>{m.index=Number(choices.value);m.crop=null;paint();};bar.append(choices);
                if(mode==='subject-modify'){
                    const desc=element('input');desc.placeholder='描述想要如何更改画面';desc.setAttribute('aria-label','修改描述');desc.value=m.description;desc.disabled=busy;desc.oninput=()=>{m.description=desc.value;};card.append(desc);
                }else if(mode==='subject-replace'){
                    const wrapper=element('div','video-subject-target'),menu=element('div','video-subject-target-menu');menu.hidden=true;
                    const toggle=(state)=>{menu.hidden=!state;target.setAttribute('aria-expanded',String(state));};
                    const target=button(m.uploading?'正在上传…':m.replacement?'预览替换主体':'添加替换主体',()=>{
                        if(!m.replacement){toggle(true);return;}
                        toggle(false);const preview=element('div','video-subject-library'),i=element('img');
                        preview.setAttribute('role','group');preview.setAttribute('aria-label','预览替换主体');i.alt='替换主体';i.src=m.replacement.url;
                        const head=element('div'),dismiss=action('关闭预览','x',()=>{preview.remove();target.focus();});
                        head.append(element('strong','','预览替换主体'),dismiss);preview.append(head,i);stage.append(preview);icons();dismiss.focus();
                    });
                    target.disabled=m.uploading||busy;target.setAttribute('aria-label',target.textContent);target.setAttribute('aria-expanded','false');
                    if(m.replacement){const img=element('img');img.alt='替换图';img.src=m.replacement.url;target.prepend(img);}
                    menu.append(button('本地上传',()=>{toggle(false);file.click();}),button('历史图库',()=>{toggle(false);selectHistory(m);}));
                    const file=element('input');file.type='file';file.accept='image/*';file.hidden=true;file.setAttribute('aria-label','上传替换主体图');
                    file.onchange=()=>{const f=file.files[0];file.value='';if(f)replaceWith(m,async()=>{
                        const tmp=URL.createObjectURL(f);
                        try{
                            const dimensions=await replacementSize(tmp);if(!alive()||!marks.includes(m))return;
                            const r=await upload(f,f.name);return {url:r.url,...dimensions};
                        }finally{URL.revokeObjectURL(tmp);}
                    },true);};
                    wrapper.onmouseenter=()=>{if(!target.disabled)toggle(true);};wrapper.onmouseleave=()=>toggle(false);wrapper.onfocusout=e=>{if(!wrapper.contains(e.relatedTarget))toggle(false);};
                    wrapper.append(target,menu,file);card.append(wrapper);
                }
            }
            if(cand){const keep=action('确认此标记','check',()=>{m.collapsed=true;selected=null;paint();frame.focus();});keep.disabled=busy;bar.append(keep);}
            if(selected===m){const del=action('删除标记','x',()=>remove(m));del.disabled=busy;del.className='video-subject-delete';del.style.left='clamp(15px,calc('+point.x*100+'% + 16px),calc(100% - 12px))';del.style.top='clamp(10px,calc('+point.y*100+'% - 12px),calc(100% - 12px))';pins.append(del);}
        }
        icons();
    }
    async function replaceWith(m,provider,checkedFile=false){
        if(m.uploading||busy)return;
        m.uploading=true;note('');paint();
        try{
            const asset=await provider();if(!asset?.url||!alive()||!marks.includes(m))return;
            const dimensions=checkedFile?{width:asset.width,height:asset.height}:await replacementSize(asset.url);
            if(alive()&&marks.includes(m))m.replacement={...asset,...dimensions};
        }catch(err){if(alive()&&marks.includes(m))note(err.message||'替换图加载失败，请重试。');}
        finally{m.uploading=false;if(alive())paint();}
    }
    function selectHistory(m){
        if(chooseReplacement){
            replaceWith(m,async()=>{external=true;dlg.close();try{return await chooseReplacement(controller.signal);}finally{if(available())dlg.showModal();external=false;}});
            return;
        }
        const list=element('div','video-subject-library');list.setAttribute('role','group');list.setAttribute('aria-label','历史图库');
        const header=element('div');header.append(element('strong','','历史图库'),action('返回主体编辑','x',()=>list.remove()));list.append(header);
        const grid=element('div','video-subject-library-grid');list.append(grid);
        for(const n of graph.nodes.filter(n=>['image','director'].includes(n.type)&&n.url)){
            const b=button(n.title||'图片',()=>{list.remove();replaceWith(m,async()=>({url:n.url,sourceId:n.id}));}),img=element('img');img.alt='';img.src=n.url;b.prepend(img);grid.append(b);
        }
        if(!grid.children.length)grid.textContent='暂无图片。可返回编辑并从本地上传。';
        stage.append(list);icons();header.querySelector('button').focus();
    }
    async function analyze(m){
        const revision=(m.revision||0)+1;m.revision=revision;
        m.loading=true;m.candidates=[];m.index=0;m.crop=null;note('');paint();
        try{
            const result=await recognize(m.frame,m.geometry);
            if(!alive()||!marks.includes(m)||revision!==m.revision)return;
            m.candidates=(Array.isArray(result)?result:[]).filter(c=>validBox(c.bbox)&&c.label);
            if(!m.candidates.length)note('没有识别到主体。可重试识别，或框选主体范围。');
            else if(tooSmall(m.candidates[0].bbox))note('识别范围过小，请选择其他对象或重新框选。');
        }catch(err){if(alive()&&marks.includes(m)&&revision===m.revision)note(err.message||'识别失败，可重试或重新框选。');}
        finally{if(revision===m.revision){m.loading=false;if(alive()&&marks.includes(m))paint();}}
    }
    function add(geometry){
        if(!alive()||busy||seek.disabled||media.seeking||media.readyState<2)return;
        if(marks.length>=limit){note('最多可添加 '+limit+' 个标记');return;}
        const canvas=element('canvas');canvas.width=media.videoWidth;canvas.height=media.videoHeight;canvas.getContext('2d').drawImage(media,0,0);
        const m={geometry,time:media.currentTime,frame:canvas,description:'',candidates:[],index:0};marks.push(m);selected=m;analyze(m);
    }
    function eraseAt(p){
        const w=media.videoWidth,h=media.videoHeight,from=gesture.previous||p;
        const dx=(p.x-from.x)*w,dy=(p.y-from.y)*h,length=dx*dx+dy*dy;
        gesture.previous=p;
        for(const m of marks.filter(m=>m.geometry.tool==='brush'&&onThisFrame(m))){
            const radius=(m.geometry.brushSize+size)*Math.min(w,h)/2,remaining=[];let changed=false;
            for(const stroke of m.geometry.strokes){
                let strokePart=[];const save=()=>{if(strokePart.length>1)remaining.push(strokePart);strokePart=[];};
                for(let i=0;i<stroke.length;i++){
                    const a=stroke[i-1]||stroke[i],b=stroke[i],samples=Math.max(1,Math.ceil(Math.hypot((b.x-a.x)*w,(b.y-a.y)*h)/Math.max(2,radius/2)));
                    for(let j=1;j<=samples;j++){
                        const q={x:a.x+(b.x-a.x)*j/samples,y:a.y+(b.y-a.y)*j/samples};
                        const x=(q.x-from.x)*w,y=(q.y-from.y)*h,t=length?clamp((x*dx+y*dy)/length):0;
                        if(Math.hypot(x-dx*t,y-dy*t)<=radius){changed=true;save();}else strokePart.push(q);
                    }
                }
                save();
            }
            if(!changed)continue;
            if(!remaining.length){remove(m);continue;}
            m.geometry.strokes=remaining;m.geometry.points=remaining.flat();setGestureBox(m.geometry);
            m.geometry.point=center(m.geometry.bbox);m.candidates=[];m.crop=null;m.revision=(m.revision||0)+1;m.loading=true;erasedMarks.add(m);
        }
        drawInk();
    }
    function setGestureBox(g){
        if(g.tool==='box'){g.bbox=rectOf(g.points[0],g.points.at(-1));return;}
        const xs=g.points.map(p=>p.x),ys=g.points.map(p=>p.y),pad=(g.brushSize||size)*Math.min(frame.clientWidth,frame.clientHeight)/2;
        g.bbox=rectOf({x:clamp(Math.min(...xs)-pad/frame.clientWidth),y:clamp(Math.min(...ys)-pad/frame.clientHeight)},{x:clamp(Math.max(...xs)+pad/frame.clientWidth),y:clamp(Math.max(...ys)+pad/frame.clientHeight)});
    }
    frame.onpointerdown=e=>{
        if(e.button!==0||e.target.closest('button,input,select,.video-subject-card')||!alive()||busy||seek.disabled||media.seeking||media.readyState<2)return;
        e.preventDefault();media.pause();const p=normalized(e);
        if(activeTool==='eraser'){gesture={tool:'eraser',pointer:e.pointerId};frame.setPointerCapture(e.pointerId);eraseAt(p);return;}
        if(marks.length>=limit){note('最多可添加 '+limit+' 个标记');return;}
        if(pending)return;selected=null;
        if(activeTool==='point'){add({tool:'point',point:p});return;}
        gesture={tool:activeTool,points:[p],pointer:e.pointerId};frame.setPointerCapture(e.pointerId);paint();
    };
    frame.onpointermove=e=>{if(!gesture||e.pointerId!==gesture.pointer)return;const p=normalized(e);if(gesture.tool==='eraser'){eraseAt(p);return;}gesture.points.push(p);setGestureBox(gesture);drawInk();};
    frame.onpointerup=e=>{
        if(!gesture||e.pointerId!==gesture.pointer)return;
        const g=gesture;gesture=null;
        if(g.tool==='eraser'){if(!e.shiftKey)finishStrokes();paint();return;}
        g.points.push(normalized(e));setGestureBox(g);
        if(!validBox(g.bbox)){paint();return;}
        if(tooSmall(g.bbox)){note('选区太小，请扩大范围后重试。');paint();return;}
        const value={tool:g.tool,point:center(g.bbox),bbox:g.bbox};
        if(g.tool==='brush'){brushDraft.push(g.points);if(!e.shiftKey)finishBrush();else paint();}
        else{pending=value;paint();confirmBox.focus({preventScroll:true});}
    };
    function finishBrush(){
        if(!brushDraft.length)return;
        const g={tool:'brush',strokes:brushDraft,points:brushDraft.flat(),brushSize:size};brushDraft=[];
        setGestureBox(g);g.point=center(g.bbox);add(g);
    }
    function finishStrokes(){
        finishBrush();
        for(const m of erasedMarks)analyze(m);
        erasedMarks.clear();
    }
    dlg.addEventListener('pointerdown',e=>{
        if(!frame.contains(e.target)&&!closeBtn.contains(e.target)&&!reset.contains(e.target)&&!gesture)finishStrokes();
    },true);
    window.addEventListener('keyup',e=>{if(dlg.open&&e.key==='Shift'&&!gesture)finishStrokes();},{signal:controller.signal});
    window.addEventListener('keydown',e=>{
        if(!dlg.open||busy||!selected||!['Delete','Backspace'].includes(e.key)||stage.querySelector('.video-subject-library'))return;
        if(e.target instanceof HTMLElement&&(e.target.matches('input,textarea')||e.target.isContentEditable))return;
        e.preventDefault();e.stopPropagation();remove(selected);
    },{capture:true,signal:controller.signal});
    frame.onpointercancel=()=>{const g=gesture;gesture=null;if(g?.tool==='eraser')finishStrokes();paint();};
    frame.onkeydown=e=>{if(e.target===frame&&activeTool==='point'&&(e.key==='Enter'||e.key===' ')){e.preventDefault();add({tool:'point',point:{x:.5,y:.5}});}};
    async function submit(){
        if(!alive()||busy||!canSubmit())return;
        busy=true;note('正在准备主体参考图…');paint();
        try{
            const prepared=[];
            for(const m of marks.filter(m=>m.candidates.length)){
                const candidate=m.candidates[m.index];
                if(!m.crop)m.crop=await cropVideoSubject(m.frame,candidate.bbox,upload);
                if(!alive())return;
                prepared.push({label:candidate.label,description:m.description.trim(),sourceImage:m.crop,replacement:m.replacement,frameTime:m.time});
            }
            if(!alive())return;
            committing=true;paint();await commit(prepared);close(true,true);
        }catch(err){if(alive())note(err.message||'保存失败，请重新确认。');}
        finally{committing=busy=false;if(!done)paint();}
    }
    paint();closeBtn.focus({preventScroll:true});return result;
}
