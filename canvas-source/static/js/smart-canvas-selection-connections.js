import {kinds,makeNode,portEdge,defaultVideoModel,videoModels,videoResolutions,defaultVideoResolution,videoInputs,checkVideoInputs,videoModeEdges,audioReferenceLimit} from './smart-canvas-model.js';

const choices=[['text','文本生成'],['image','图片生成'],['video','视频生成'],['audio','音频'],['script','脚本生成']];

// Stage every wire against the same prospective graph. A failed member never leaves a partial batch.
function connectionPlan(graph,ids,target){
    const sources=ids.map(id=>graph.nodes.find(n=>n.id===id));
    if(sources.some(n=>!n) || ids.includes(target.id) || !choices.some(([kind])=>kind===target.type) || target.resourceType)
        throw Error('不支持连接到该节点');
    if(sources.every(n=>n.resourceType==='reference'))throw Error('请选择可引用的内容节点');
    const incoming=graph.connections.filter(e=>e.to===target.id);
    const pending=sources.filter(n=>!incoming.some(e=>e.from===n.id));
    if(!pending.length)throw Error('选中的节点已全部连接');
    const existing=new Set(incoming.map(e=>e.from)),refs=[...graph.nodes.filter(n=>existing.has(n.id)),...pending];
    const pictures=refs.filter(n=>n.type==='image'),mixed=refs.some(n=>['audio','video','edit'].includes(n.type));
    if(target.type==='audio' && mixed)throw Error(audioReferenceLimit);
    function stage(fields){
        const draft={...target,...fields},scene={...graph,nodes:[...graph.nodes.filter(n=>n.id!==target.id),draft],
            connections:fields.imageRefMode==='references'?videoModeEdges(draft,graph,'references'):[...graph.connections]};
        for(const source of pending)scene.connections.push(portEdge(scene,source,draft));
        if(target.type==='video')checkVideoInputs(draft,videoInputs(scene,draft),true);
        return {connections:scene.connections,fields};
    }
    if(target.type!=='video')return stage({});
    const autoRefs=pictures.length>2 || mixed && pictures.length>0;
    const fields=autoRefs && !target.videoOperation?{imageRefMode:'references',videoMode:mixed?'omni':'references'}:{};
    try{return stage(fields);}
    catch(original){
        if(target.videoOperation)throw original;
        for(const model of Object.keys(videoModels)){
            if(model===(target.model || defaultVideoModel))continue;
            const settings={...fields,model};
            if(!videoResolutions(model).includes(target.resolution))settings.resolution=defaultVideoResolution(model);
            if(model==='magi-2' && target.duration===-1)settings.duration=5;
            try{return stage(settings);}catch{/* Try the next available local model. */}
        }
        throw original;
    }
}

export function addSelectionConnector(box,items,ui){
    const ids=items.map(n=>n.id),part=ui.element('button','selection-connect'),indicator=ui.element('span','','+');
    const help='拖拽连线或点击选择节点类型';
    part.type='button';part.setAttribute('aria-label',help);part.title=help;
    part.setAttribute('aria-haspopup','menu');part.setAttribute('aria-expanded','false');part.append(indicator);box.append(part);
    let active;
    part.onmousemove=e=>{
        if(active)return;
        const r=part.getBoundingClientRect(),clamp=n=>Math.max(-28,Math.min(28,n));
        indicator.style.transform=`translate(${clamp(e.clientX-r.left-40)}px,${clamp(e.clientY-r.top-40)}px) scale(1.1)`;
    };
    part.onmouseleave=()=>{indicator.style.transform='';};
    function open(client,at,preview){
        const graph=ui.graph(),panel=ui.element('div','port-menu selection-connect-menu');
        const names=[...new Set(items.map(n=>kinds[n.type][0]))].join('/');
        panel.setAttribute('role','menu');panel.append(ui.element('small','',`引用选中的 ${ids.length} 个${names}节点`));
        const point=at || {x:box.offsetLeft+box.offsetWidth+100,y:box.offsetTop+box.offsetHeight/2-60};
        for(const [kind,label] of choices){
            const target=makeNode(kind,point.x,point.y,kinds[kind][0]+'节点 '+(graph.nodes.length+1));
            const row=ui.button(label,()=>ui.commit(target,connectionPlan(ui.graph(),ids,target),true),kinds[kind][1],'port-menu-row');
            row.setAttribute('role','menuitem');
            try{connectionPlan(graph,ids,target);}catch(error){row.disabled=true;row.title=error.message;}
            panel.append(row);
        }
        ui.menu(client.x,client.y,[panel],part);
        const popup=panel.parentElement;
        popup.style.top=Math.max(6,Math.min(client.y-popup.offsetHeight/2,innerHeight-popup.offsetHeight-6))+'px';
        if(preview){
            part.classList.add('selection-port-detached');
            const observer=new MutationObserver(()=>{
                if(!panel.isConnected || popup.hidden){
                    observer.disconnect();preview.redraw.disconnect();part.classList.remove('selection-port-detached');preview.lines.remove();preview.tip.remove();
                }
            });
            observer.observe(popup,{childList:true,attributes:true,attributeFilter:['hidden']});
        }
    }
    function clickMenu(){
        if(part.getAttribute('aria-expanded')==='true'){ui.hideMenu();return;}
        const r=part.getBoundingClientRect();open({x:r.left+20,y:r.y+r.height/2});
    }
    function hit(client){
        const el=document.elementFromPoint(client.x,client.y)?.closest('.node');
        const target=ui.graph().nodes.find(n=>n.id===el?.dataset.id);
        if(!target)return {};
        try{return {el,target,plan:connectionPlan(ui.graph(),ids,target)};}catch{return {el};}
    }
    function clearHover(){active.el?.classList.remove('selection-link-valid','selection-link-invalid');}
    function paintLines(preview,end){
        for(const line of preview.lines.children){
            const anchor=ui.edgeAnchor(line.dataset.source,'output');
            if(anchor)line.setAttribute('d',ui.curve(anchor,end));
        }
        if(!preview.lines.isConnected)ui.edges.append(preview.lines);
    }
    function paint(){
        const {el,target,plan}=hit(active.client);
        paintLines(active,(plan && ui.edgeAnchor(target.id,'input')) || ui.worldPoint(active.client.x,active.client.y));
        active.tip.style.left=active.client.x+'px';active.tip.style.top=active.client.y+'px';
        clearHover();active.el=el;
        el?.classList.add(plan?'selection-link-valid':'selection-link-invalid');
    }
    function panFrame(now){
        if(!active?.dragging)return;
        const r=ui.board.getBoundingClientRect(),p=active.client;
        const speed=(coord,low,high)=>Math.min(1,Math.max(0,(80-(coord-low))/80))-Math.min(1,Math.max(0,(80-(high-coord))/80));
        const dt=Math.min(now-active.lastFrame,50)/1000;active.lastFrame=now;
        const dx=speed(p.x,r.left,r.right)*720*dt,dy=speed(p.y,r.top,r.bottom)*720*dt;
        if(dx || dy){ui.pan(dx,dy);paint();}
        active.frame=requestAnimationFrame(panFrame);
    }
    function stop(keepPreview=false){
        if(!active)return;
        const {pointer,frame,lines,tip,redraw}=active;clearHover();active=null;
        cancelAnimationFrame(frame);part.classList.remove('selection-port-detached');
        if(!keepPreview){redraw?.disconnect();lines.remove();tip.remove();}
        document.removeEventListener('keydown',escape,true);
        document.removeEventListener('pointermove',move);
        document.removeEventListener('pointerup',release);
        document.removeEventListener('pointercancel',cancel);
        if(part.hasPointerCapture(pointer))part.releasePointerCapture(pointer);
    }
    function escape(e){if(e.key==='Escape'){e.preventDefault();e.stopPropagation();stop();ui.hideMenu();}}
    part.onpointerdown=e=>{
        if(e.button!==0 || !e.isPrimary || active)return;
        e.stopPropagation();e.preventDefault();part.setPointerCapture(e.pointerId);
        active={pointer:e.pointerId,start:{x:e.clientX,y:e.clientY},started:performance.now(),lines:document.createElementNS('http://www.w3.org/2000/svg','g'),tip:ui.element('span','selection-connection-tip','+')};
        document.addEventListener('keydown',escape,true);
        document.addEventListener('pointermove',move);
        document.addEventListener('pointerup',release);
        document.addEventListener('pointercancel',cancel);
    };
    function move(e){
        if(active?.pointer!==e.pointerId)return;
        if(!part.isConnected){stop();return;}
        const client={x:e.clientX,y:e.clientY};
        if(!active.dragging){
            if(Math.hypot(client.x-active.start.x,client.y-active.start.y)<10)return;
            ui.hideMenu();active.dragging=true;active.lastFrame=performance.now();active.frame=requestAnimationFrame(panFrame);
            for(const id of ids){
                const line=document.createElementNS('http://www.w3.org/2000/svg','path');
                line.dataset.source=id;line.classList.add('link-preview');active.lines.append(line);
            }
            const preview=active;
            preview.redraw=new MutationObserver(()=>{
                if(preview.lines.isConnected || !part.isConnected)return;
                if(active===preview)paint();
                else if(preview.dropPoint)paintLines(preview,preview.dropPoint);
            });
            preview.redraw.observe(ui.edges,{childList:true});
            part.classList.add('selection-port-detached');document.body.append(active.tip);
        }
        active.client=client;paint();
    }
    function release(e){
        if(active?.pointer!==e.pointerId)return;
        if(!part.isConnected){stop();return;}
        const {dragging,started,start}=active,client={x:e.clientX,y:e.clientY};
        if(!dragging){
            stop();
            if(performance.now()-started<300 && Math.hypot(client.x-start.x,client.y-start.y)<10)clickMenu();
            return;
        }
        const {target,plan}=hit(client);
        const preview=active;stop(!plan);
        if(plan)ui.commit(target,plan,false);
        else{
            preview.dropPoint=ui.worldPoint(client.x,client.y);
            open({x:client.x+12,y:client.y},preview.dropPoint,preview);
        }
    }
    function cancel(e){if(active?.pointer===e.pointerId)stop();}
    part.onlostpointercapture=cancel;
    part.onclick=e=>{e.stopPropagation();if(!e.detail)clickMenu();};
}
