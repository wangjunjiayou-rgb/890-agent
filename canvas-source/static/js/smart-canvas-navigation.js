import {arrange} from './smart-canvas-arrange.js';
import {canvasGroupFrames} from './smart-canvas-group-frames.js';

export function canvasNavigation({board,getGraph,changed,checkpoint,applyViewport,viewAll,dimensions,canOrganize,notify}){
    const byId=id=>document.getElementById(id);
    const move=byId('moveCanvas'),edges=byId('toggleCanvasEdges'),zoom=byId('zoom'),options=byId('zoomOptions'),input=byId('zoomValue');
    const map=byId('canvasMinimap'),ctx=map.getContext('2d');
    let moveActive=false,spaceHeld=false,drawFrame=0,projection,mapPointer;
    const moveOptions=byId('canvasMoveOptions');
    const modes=[...moveOptions.querySelectorAll('[data-pan]')];
    let openingFocus;
    const hint=document.createElement('span'),modeLabel=document.createElement('span'),modeKey=document.createElement('kbd');
    hint.className='tool-mode-hint';hint.setAttribute('role','tooltip');hint.append(modeLabel,modeKey);
    move.replaceChildren(hint);move.removeAttribute('title');move.setAttribute('aria-expanded','false');
    function refreshMove(){
        const hand=moveActive || spaceHeld, label=hand?'抓手工具':'移动',key=hand?'H':'V';
        board.classList.toggle('pan-tool',hand);move.dataset.pan=String(hand);
        modeLabel.textContent=label;modeKey.textContent=key;move.setAttribute('aria-label',label);move.setAttribute('aria-keyshortcuts',key);
    }
    function setMove(active){
        moveActive=active;refreshMove();
    }
    refreshMove();moveOptions.tabIndex=-1;
    for(const mode of modes){
        mode.tabIndex=-1;mode.setAttribute('role','menuitem');mode.removeAttribute('aria-checked');
        mode.onpointermove=e=>{if(e.pointerType==='mouse' && document.activeElement!==mode)mode.focus({preventScroll:true});};
    }
    moveOptions.onpointerleave=e=>{
        if(e.pointerType==='mouse' && moveOptions.contains(document.activeElement))moveOptions.focus({preventScroll:true});
    };
    move.onclick=e=>{openingFocus=e.detail?moveOptions:modes[0];};
    move.onkeydown=e=>{
        if(e.key!=='ArrowDown' && e.key!=='ArrowUp')return;
        e.preventDefault();openingFocus=e.key==='ArrowUp'?modes.at(-1):modes[0];
        if(!moveOptions.matches(':popover-open'))moveOptions.showPopover({source:move});
        else openingFocus.focus({preventScroll:true});
    };
    moveOptions.onkeydown=e=>{
        if(e.isComposing || e.altKey || e.ctrlKey || e.metaKey)return;
        if(e.key==='Tab'){moveOptions.hidePopover();move.focus();return;}
        const i=modes.indexOf(document.activeElement);
        const next={Home:0,End:modes.length-1,ArrowDown:(i+1)%modes.length,ArrowUp:i<=0?modes.length-1:i-1}[e.key];
        if(next===undefined)return;
        e.preventDefault();e.stopPropagation();modes[next].focus({preventScroll:true});
    };
    moveOptions.onclick=e=>{
        const b=e.target.closest('[data-pan]');if(!b)return;
        setMove(b.dataset.pan==='true');moveOptions.hidePopover();move.focus();
    };
    moveOptions.addEventListener('toggle',()=>{
        const open=moveOptions.matches(':popover-open');move.setAttribute('aria-expanded',String(open));
        if(open){
            positionOptions(moveOptions,move);(openingFocus || moveOptions).focus({preventScroll:true});
        }
        openingFocus=null;
    });
    const snapPreference='smart-canvas:snap-to-grid';
    let savedSnap=localStorage.getItem(snapPreference);
    function settings(){
        const nav=getGraph()?.settings?.navigation || {};
        return {...nav,snap:savedSnap===null?(nav.snap??true):savedSnap==='true'};
    }
    window.addEventListener('storage',e=>{
        if(e.key!==snapPreference && e.key!==null)return;
        savedSnap=localStorage.getItem(snapPreference);if(!settings().snap)clearGuides();refresh();
    });
    function toggle(key){
        const graph=getGraph();if(!graph)return;
        const next={...graph.settings?.navigation,[key]:!settings()[key]};(graph.settings ||= {}).navigation=next;
        if(key==='snap'){savedSnap=String(next.snap);localStorage.setItem(snapPreference,savedSnap);if(!next.snap)clearGuides();}
        refresh();changed();
    }
    const grid=value=>Math.round(value/12)*12;
    const svgNS='http://www.w3.org/2000/svg',guides=document.createElementNS(svgNS,'svg'),guidePaths=document.createElementNS(svgNS,'g');
    guides.classList.add('canvas-alignment-guides');guides.setAttribute('aria-hidden','true');
    guides.append(guidePaths);
    function clearGuides(){guides.remove();}
    function beginSnap(moving,bounds,excludedGroups=[]){
        if(!bounds || !settings().snap)return {bounds};
        const graph=getGraph(),excluded=new Set(moving.map(n=>n.id)),groups=new Set(excludedGroups);
        const refs=graph.nodes.filter(n=>!excluded.has(n.id)).map(n=>{
            const [width,height]=dimensions(n);return {left:n.x,top:n.y,width,height};
        });
        refs.push(...canvasGroupFrames(graph.nodes,graph.settings?.emptyShotGroups,dimensions).filter(g=>!groups.has(g.id)));
        const xs=[],ys=[];
        for(const r of refs){
            xs.push(r.left,r.left+r.width,r.left+r.width/2);
            ys.push(r.top,r.top+r.height,r.top+r.height/2);
        }
        return {bounds,xs,ys,xMin:Math.min(...xs),xMax:Math.max(...xs),yMin:Math.min(...ys),yMax:Math.max(...ys)};
    }
    function nearest(start,width,refs){
        let best=8,match;
        const edges=[start,start+width,start+width/2];
        for(const target of refs)for(const value of edges){
            const distance=Math.abs(value-target);
            if(distance<best){best=distance;match={target,offset:target-value};}
        }
        return match;
    }
    function snapDrag(s,dx,dy,align=true){
        if(!settings().snap){clearGuides();return {dx,dy};}
        const r=s.bounds;
        if(!r){clearGuides();return {dx:grid(dx),dy:grid(dy)};}
        const left=grid(r.left+dx),top=grid(r.top+dy);
        const x=align && s.xs && nearest(left,r.width,s.xs),y=align && s.ys && nearest(top,r.height,s.ys);
        const paths=[];
        if(x)paths.push('M '+x.target+' '+Math.min(top,s.yMin)+' V '+Math.max(top+r.height,s.yMax));
        if(y)paths.push('M '+Math.min(left,s.xMin)+' '+y.target+' H '+Math.max(left+r.width,s.xMax));
        if(paths.length){
            const v=getGraph().viewport;
            guidePaths.setAttribute('transform','translate('+v.x+' '+v.y+') scale('+v.scale+')');
            guidePaths.replaceChildren(...paths.map(d=>{const p=document.createElementNS(svgNS,'path');p.setAttribute('d',d);return p;}));
            if(!guides.isConnected)board.append(guides);
        }else clearGuides();
        return {dx:left-r.left+(x?.offset||0),dy:top-r.top+(y?.offset||0)};
    }
    edges.onclick=()=>toggle('hideEdges');
    const tidy=byId('organizeCanvas'),review=byId('canvasTidyReview');
    let previousPositions;
    const positionKey=item=>(item.type?'node:':'group:')+item.id;
    const framed=item=>!item.type && item.kind==='group' && item.frame;
    function putPosition(item,x,y){
        if(framed(item))Object.assign(item.frame,{left:x,top:y});
        else Object.assign(item,{x,y});
    }
    function layoutState(graph){
        return JSON.stringify([graph.nodes.map(n=>[n.id,n.x,n.y,...dimensions(n),n.sliceGroup]),
            graph.connections.map(e=>[e.from,e.to]),graph.settings?.emptyShotGroups]);
    }
    async function organize(){
        const graph=getGraph();
        if(!graph || !canOrganize() || tidy.disabled || review.open || graph.nodes.length+(graph.settings?.emptyShotGroups?.length || 0)<2)return;
        const before=layoutState(graph);tidy.disabled=true;
        try{
            const moves=await arrange(graph,dimensions);
            if(getGraph()!==graph || !canOrganize() || layoutState(graph)!==before)return;
            if(!moves.length){viewAll(true);return;}
            checkpoint(true);
            previousPositions=new Map(moves.map(({node})=>[positionKey(node),framed(node)?[node.frame.left,node.frame.top]:[node.x,node.y]]));
            for(const {node,x,y} of moves)putPosition(node,x,y);
            viewAll();review.showModal();positionOptions(review,tidy);tidy.setAttribute('aria-expanded','true');
        }catch(error){notify(error);}
        finally{tidy.disabled=false;}
    }
    tidy.onclick=organize;
    review.querySelector('[data-revert]').onclick=()=>{
        const graph=getGraph(),items=[...graph.nodes,...(graph.settings?.emptyShotGroups || [])].filter(n=>previousPositions?.has(positionKey(n)));
        if(canOrganize() && items.length){
            checkpoint(true);for(const item of items)putPosition(item,...previousPositions.get(positionKey(item)));
            viewAll();
        }
        review.close();
    };
    review.querySelector('[data-keep]').onclick=()=>review.close();
    review.onclose=()=>{
        if(review.open)return;
        previousPositions=null;tidy.setAttribute('aria-expanded','false');tidy.focus({preventScroll:true});
    };
    let zoomFrame=0;
    function stopZoom(){cancelAnimationFrame(zoomFrame);zoomFrame=0;}
    function setViewport(target,duration=0,ease=t=>t<.5?4*t*t*t:1-((-2*t+2)**3)/2,onFinish){
        stopZoom();
        const graph=getGraph(),view=graph.viewport,start={...view};
        if(start.x===target.x && start.y===target.y && start.scale===target.scale){onFinish?.();return;}
        if(!duration || matchMedia('(prefers-reduced-motion: reduce)').matches){
            Object.assign(view,target);applyViewport();changed(true);onFinish?.();return;
        }
        const started=performance.now();
        function step(now){
            if(getGraph()!==graph || graph.viewport!==view)return;
            const t=Math.min(1,(now-started)/duration),mix=ease(t);
            for(const k of ['x','y','scale'])view[k]=t===1?target[k]:start[k]+(target[k]-start[k])*mix;
            applyViewport();changed(true);
            zoomFrame=t<1?requestAnimationFrame(step):0;
            if(t===1)onFinish?.();
        }
        zoomFrame=requestAnimationFrame(step);
    }
    board.addEventListener('pointerdown',stopZoom,true);
    function zoomTo(scale,x,y,duration=0){
        const graph=getGraph();if(!graph || !Number.isFinite(scale))return;
        const v=graph.viewport,bounds=board.getBoundingClientRect();
        const ax=x===undefined?bounds.width/2:x-bounds.left,ay=y===undefined?bounds.height/2:y-bounds.top;
        const next=Math.max(.1,Math.min(8,scale)),factor=next/v.scale;
        setViewport({x:ax-(ax-v.x)*factor,y:ay-(ay-v.y)*factor,scale:next},duration);
    }
    const outlierBar=byId('canvasOutliers'),jump=outlierBar.querySelector('[data-locate]');
    const emptyHint=byId('emptyViewportHint');
    let distant=[],nextDistant=0;
    let hintCanvas,dismissed=false;
    function updateEmptyHint(graph){
        const {x,y,scale}=graph.viewport;
        const left=-x/scale,top=-y/scale,right=left+board.clientWidth/scale,bottom=top+board.clientHeight/scale;
        const intersects=(nx,ny,w,h)=>nx<right && nx+w>left && ny<bottom && ny+h>top;
        const groups=graph.settings?.emptyShotGroups || [];
        const emptyView=(graph.nodes.length>0 || groups.length>0) &&
            !graph.nodes.some(n=>intersects(n.x,n.y,...dimensions(n))) &&
            !canvasGroupFrames(graph.nodes,groups,dimensions).some(g=>intersects(g.left,g.top,g.width,g.height));
        if(!emptyView || hintCanvas!==graph.id)dismissed=false;
        hintCanvas=graph.id;
        emptyHint.hidden=!emptyView || dismissed || distant.length>0;
    }
    emptyHint.querySelector('[data-fit]').onclick=fit;
    emptyHint.querySelector('[data-dismiss]').onclick=()=>{dismissed=true;emptyHint.hidden=true;};
    function updateDistant(){
        distant=distant.filter(node=>getGraph().nodes.includes(node));
        outlierBar.hidden=!distant.length;
        if(!distant.length)return;
        nextDistant%=distant.length;
        outlierBar.querySelector('span').textContent='有 '+distant.length+' 个离群节点';
        jump.textContent=distant.length===1?'定位节点':'定位下一个 ('+(nextDistant+1)+'/'+distant.length+')';
    }
    function fit(){
        const graph=getGraph();if(!graph)return;
        const nodes=graph.nodes;
        let main,left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
        const centers=nodes.map(node=>{
            const [w,h]=dimensions(node);
            left=Math.min(left,node.x);top=Math.min(top,node.y);right=Math.max(right,node.x+w);bottom=Math.max(bottom,node.y+h);
            return {node,x:node.x+w/2,y:node.y+h/2};
        });
        distant=[];nextDistant=0;
        if(nodes.length>1 && Math.min(innerWidth/(2*(right-left)),innerHeight/(2*(bottom-top)))<.1){
            const reach=8*Math.max(innerWidth,innerHeight),remaining=new Set(centers);
            main=new Set();
            while(remaining.size){
                const cluster=[remaining.values().next().value];
                remaining.delete(cluster[0]);
                for(const center of cluster)for(const other of remaining){
                    if(Math.abs(center.x-other.x)<reach && Math.abs(center.y-other.y)<reach){
                        remaining.delete(other);cluster.push(other);
                    }
                }
                if(cluster.length>main.size)main=new Set(cluster.map(c=>c.node.id));
            }
            distant=nodes.filter(n=>!main.has(n.id));
        }
        updateDistant();viewAll(true,distant.length?main:undefined);
    }
    jump.onclick=()=>{
        const node=distant[nextDistant];if(!node)return;
        const [w,h]=dimensions(node),scale=.5;
        setViewport({scale,x:board.clientWidth/2-(node.x+w/2)*scale,y:board.clientHeight/2-(node.y+h/2)*scale},300);
        nextDistant++;updateDistant();
    };
    outlierBar.querySelector('[data-dismiss]').onclick=()=>{distant=[];updateDistant();updateEmptyHint(getGraph());};
    function positionOptions(menu=options,anchor=zoom){
        const box=anchor.getBoundingClientRect();
        const centered=menu===options || menu===review;
        const left=centered?box.left+(box.width-menu.offsetWidth)/2:box.left;
        menu.style.left=Math.max(4,Math.min(left,innerWidth-menu.offsetWidth-4))+'px';
        menu.style.bottom=Math.max(4,innerHeight-box.top+8)+'px';
    }
    const macKeys=/Mac|iPhone|iPad/.test(navigator.platform);
    if(macKeys){
        for(const key of options.querySelectorAll('kbd'))key.textContent=key.textContent.replace('Ctrl','⌘');
    }
    options.tabIndex=-1;
    for(const item of options.querySelectorAll('button'))item.tabIndex=-1;
    zoom.addEventListener('keydown',e=>{
        if(e.isComposing || e.altKey || e.ctrlKey || e.metaKey || options.matches(':popover-open'))return;
        if(e.key!=='ArrowDown' && e.key!=='ArrowUp')return;
        e.preventDefault();e.stopPropagation();options.showPopover({source:zoom});
    });
    options.addEventListener('pointermove',e=>{
        const item=e.target.closest('button:not(:disabled)');
        if(e.pointerType==='mouse' && item && item!==document.activeElement)item.focus({preventScroll:true});
    });
    options.addEventListener('pointerleave',e=>{
        if(e.pointerType==='mouse' && document.activeElement?.closest('#zoomOptions button'))options.focus({preventScroll:true});
    });
    let zoomInputEdited=false,lastZoomPercent;
    options.addEventListener('beforetoggle',e=>{
        if(e.newState==='open'){
            zoomInputEdited=false;input.value=Math.round((getGraph()?.viewport.scale || 1)*100);
        }
    });
    options.addEventListener('toggle',()=>{
        zoom.setAttribute('aria-expanded',String(options.matches(':popover-open')));
        if(options.matches(':popover-open')){
            positionOptions();input.focus({preventScroll:true});
        }
    });
    input.oninput=()=>{zoomInputEdited=true;input.value=input.value.replace(/\D/g,'');};
    function commitZoomInput(){
        if(!zoomInputEdited || !getGraph())return;
        zoomInputEdited=false;
        const current=Math.round(getGraph().viewport.scale*100);
        const percent=input.value?Math.max(10,Math.min(800,Number(input.value))):current;
        input.value=String(percent);
        if(percent!==current)zoomTo(percent/100,undefined,undefined,200);
    }
    input.onblur=commitZoomInput;
    input.addEventListener('keydown',e=>{
        if(e.key==='Escape')return;
        if(e.key==='Enter' && !e.isComposing){
            e.preventDefault();commitZoomInput();
        }
        e.stopPropagation();
    });
    function cancelZoomInput(e){
        if(e.key!=='Escape' || !options.matches(':popover-open'))return;
        e.preventDefault();e.stopPropagation();
        if(e.repeat || e.isComposing)return;
        zoomInputEdited=false;input.value=Math.round(getGraph().viewport.scale*100);
        options.hidePopover();zoom.focus({preventScroll:true});
    }
    zoom.addEventListener('keydown',cancelZoomInput);
    options.addEventListener('keydown',cancelZoomInput);
    board.addEventListener('pointerdown',e=>{
        if(e.button===0 && options.matches(':popover-open')){
            commitZoomInput();options.hidePopover();
        }
    },true);
    options.addEventListener('keydown',e=>{
        if(e.altKey || e.ctrlKey || e.metaKey || e.isComposing)return;
        if(e.key==='Tab'){
            e.preventDefault();input.focus();return;
        }
        if(!['ArrowUp','ArrowDown','Home','End'].includes(e.key))return;
        const items=Array.from(options.querySelectorAll('button:not(:disabled)'));
        if(!items.length)return;
        const current=items.indexOf(e.target.closest('button'));
        let next=0;
        if(e.key==='End' || (current<0 && e.key==='ArrowUp'))next=items.length-1;
        if(current>=0 && (e.key==='ArrowUp' || e.key==='ArrowDown')){
            next=(current+(e.key==='ArrowUp'?-1:1)+items.length)%items.length;
        }
        e.preventDefault();e.stopPropagation();items[next].focus();
    });
    options.addEventListener('click',e=>{
        const b=e.target.closest('button');if(!b || !getGraph())return;
        if(b.dataset.setting){toggle(b.dataset.setting);return;}
        const action=b.dataset.zoom,scale=getGraph().viewport.scale;
        if(action==='fit')fit();
        else zoomTo(action==='in'?scale*1.2:action==='out'?scale/1.2:Number(action),undefined,undefined,action==='in'||action==='out'?200:300);
    });
    function drawMap(){
        drawFrame=0;const graph=getGraph();if(!graph || map.hidden)return;
        const v=graph.viewport,view={x:-v.x/v.scale,y:-v.y/v.scale,w:board.clientWidth/v.scale,h:board.clientHeight/v.scale};
        const boxes=graph.nodes.map(n=>{const [w,h]=dimensions(n);return {x:n.x,y:n.y,w,h};});
        for(const g of canvasGroupFrames(graph.nodes,graph.settings?.emptyShotGroups,dimensions))
            boxes.push({x:g.left,y:g.top,w:g.width,h:g.height});
        let minX=view.x,minY=view.y,maxX=view.x+view.w,maxY=view.y+view.h;
        for(const n of boxes){minX=Math.min(minX,n.x);minY=Math.min(minY,n.y);maxX=Math.max(maxX,n.x+n.w);maxY=Math.max(maxY,n.y+n.h);}
        const width=map.clientWidth,height=map.clientHeight;
        if(!width || !height)return;
        const worldPerPixel=Math.max((maxX-minX)/width,(maxY-minY)/height);
        if(!worldPerPixel)return;
        // Fit the union of the visible canvas and its nodes, with five units of map padding per side.
        const scale=Math.min(width/(width+10),height/(height+10))/worldPerPixel;
        const ox=width/2-(minX+maxX)*scale/2,oy=height/2-(minY+maxY)*scale/2;
        projection={scale,ox,oy,worldPerPixel};
        ctx.setTransform(map.width/width,0,0,map.height/height,0,0);ctx.clearRect(0,0,width,height);
        ctx.fillStyle='#525252';ctx.beginPath();
        for(const n of boxes)ctx.roundRect(ox+n.x*scale,oy+n.y*scale,n.w*scale,n.h*scale,2*scale);
        ctx.fill();
        const x=ox+view.x*scale,y=oy+view.y*scale,w=view.w*scale,h=view.h*scale;
        ctx.beginPath();ctx.rect(-2,-2,width+4,height+4);ctx.rect(x,y,w,h);
        ctx.fillStyle='#ffffff0a';ctx.fill('evenodd');
        ctx.strokeStyle='#ffffff59';ctx.lineWidth=worldPerPixel*scale;ctx.strokeRect(x,y,w,h);
    }
    map.onpointerdown=e=>{
        if(e.button!==0 || !projection || !e.isPrimary)return;
        stopZoom();mapPointer={id:e.pointerId,x:e.clientX,y:e.clientY,moved:false};
        map.setPointerCapture(e.pointerId);
    };
    map.onpointermove=e=>{
        if(mapPointer?.id!==e.pointerId || !projection)return;
        const dx=e.clientX-mapPointer.x,dy=e.clientY-mapPointer.y;
        if(!dx && !dy)return;
        Object.assign(mapPointer,{x:e.clientX,y:e.clientY,moved:true});
        const v=getGraph().viewport,factor=projection.worldPerPixel*v.scale;
        setViewport({x:v.x-dx*factor,y:v.y-dy*factor,scale:v.scale});
    };
    map.onpointerup=e=>{
        if(mapPointer?.id!==e.pointerId || !projection)return;
        if(!mapPointer.moved){
            const {scale,ox,oy}=projection,r=map.getBoundingClientRect(),v=getGraph().viewport;
            const x=(e.clientX-r.left-map.clientLeft-ox)/scale,y=(e.clientY-r.top-map.clientTop-oy)/scale;
            setViewport({x:board.clientWidth/2-x*v.scale,y:board.clientHeight/2-y*v.scale,scale:v.scale},300,
                t=>t<.5?2*t*t:1-((-2*t+2)**2)/2);
        }
        mapPointer=null;
    };
    map.onlostpointercapture=()=>{mapPointer=null;};
    map.addEventListener('wheel',e=>{
        e.preventDefault();e.stopPropagation();
        const unit=e.deltaMode===1?.05:e.deltaMode?1:.002;
        zoomTo(getGraph().viewport.scale*2**(-e.deltaY*unit*(macKeys && e.ctrlKey?10:1)));
    },{passive:false});
    map.onkeydown=e=>{
        const step={ArrowLeft:[1,0],ArrowRight:[-1,0],ArrowUp:[0,1],ArrowDown:[0,-1]}[e.key];if(!step)return;
        e.preventDefault();stopZoom();const v=getGraph().viewport;v.x+=step[0]*board.clientWidth/5;v.y+=step[1]*board.clientHeight/5;applyViewport();changed();
    };
    function refresh(){
        const graph=getGraph();if(!graph)return;
        if(distant.length)updateDistant();
        updateEmptyHint(graph);
        const nav=settings(),percent=Math.round(graph.viewport.scale*100);
        zoom.firstElementChild.textContent=percent+'%';
        if(percent!==lastZoomPercent){lastZoomPercent=percent;zoomInputEdited=false;input.value=percent;}
        edges.title=nav.hideEdges?'显示节点连线':'隐藏节点连线';edges.setAttribute('aria-label',edges.title);edges.setAttribute('aria-pressed',!!nav.hideEdges);
        board.classList.toggle('hide-node-edges',!!nav.hideEdges);map.hidden=!nav.minimap;
        for(const b of options.querySelectorAll('[data-setting]'))b.setAttribute('aria-pressed',!!nav[b.dataset.setting]);
        if(!map.hidden && !drawFrame)drawFrame=requestAnimationFrame(drawMap);
    }
    document.addEventListener('keydown',e=>{
        if(e.defaultPrevented||e.isComposing||!getGraph()||document.querySelector('dialog:modal')||e.target.closest('dialog,#agent'))return;
        const canvasFocus=board.contains(e.target) || e.target===document.body;
        if(!canvasFocus && !e.target.closest('.canvas-navigation,#canvasShortcuts,#canvasShortcutPanel'))return;
        const zoomModifier=macKeys?e.metaKey && !e.ctrlKey:e.ctrlKey && !e.metaKey;
        const zoomIn=e.key==='+' || e.key==='=' && !e.shiftKey;
        const zoomOut=e.key==='-' || e.key==='_' && e.shiftKey;
        const fitView=e.key==='0' && !e.shiftKey;
        if(zoomModifier && !e.altKey && (zoomIn || zoomOut || fitView)){
            e.preventDefault();
            if(fitView){
                if(!e.repeat)viewAll(true);
            }else zoomTo(getGraph().viewport.scale*(zoomOut?1/1.2:1.2),undefined,undefined,200);
            return;
        }
        if(e.target.closest('input,textarea,select,[contenteditable],[role=textbox]'))return;
        if(canvasFocus && !e.target.closest('button,a') && e.code==='Space' && !e.altKey && !e.ctrlKey && !e.metaKey){
            e.preventDefault();if(!spaceHeld){spaceHeld=true;refreshMove();}return;
        }
        if(e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code==='KeyF'){e.preventDefault();organize();}
        else if(!e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && ['KeyV','KeyH'].includes(e.code)){
            e.preventDefault();setMove(e.code==='KeyH');if(moveOptions.matches(':popover-open'))moveOptions.hidePopover();
        }
    });
    function releaseSpace(){if(spaceHeld){spaceHeld=false;refreshMove();}}
    document.addEventListener('keyup',e=>{if(e.code==='Space')releaseSpace();});
    window.addEventListener('blur',releaseSpace);
    const observer=new ResizeObserver(()=>{refresh();if(options.matches(':popover-open'))positionOptions();if(moveOptions.matches(':popover-open'))positionOptions(moveOptions,move);if(review.open)positionOptions(review,tidy);});observer.observe(board);
    return {refresh,zoomTo,stopZoom,setViewport,fit,pan:()=>moveActive || spaceHeld,snap:value=>settings().snap?grid(value):value,beginSnap,snapDrag,clearGuides};
}
