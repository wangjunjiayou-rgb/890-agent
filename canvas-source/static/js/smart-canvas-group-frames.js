export function contentFrame(nodes,dimensions,side=20,above=56){
    const left=Math.min(...nodes.map(n=>n.x))-side,top=Math.min(...nodes.map(n=>n.y))-above;
    const right=Math.max(...nodes.map(n=>n.x+dimensions(n)[0]))+side,bottom=Math.max(...nodes.map(n=>n.y+dimensions(n)[1]))+side;
    return {left,top,width:right-left,height:bottom-top};
}

export function ordinarySelectionFrame(bounds,scale,grouped=false){
    // Ports scale from 16 to 24 screen pixels; a saved group gets the zoom margin a second time.
    const portSize=Math.max(16,Math.min(24,16+8*(scale-.25)/.75));
    const zoomMargin=20*(1/Math.sqrt(scale)-1);
    const padding=20+zoomMargin*(grouped?2:1),side=padding+(8+portSize)/scale;
    return {left:bounds.left-side,top:bounds.top-padding-36,width:bounds.width+2*side,height:bounds.height+2*padding+36};
}

export function nextGroupName(graph){
    const names=graph.nodes.flatMap(n=>[n.title,n.sliceGroup?.name]);
    for(const group of graph.settings?.emptyShotGroups || [])names.push(group.name);
    let highest=0;
    for(const name of names){
        const match=typeof name==='string' && /^Group\s+(\d+)$/.exec(name.trim());
        if(match && Number.isFinite(Number(match[1])))highest=Math.max(highest,Number(match[1]));
    }
    return 'Group '+(highest+1);
}

export function groupFrame(items,dimensions){
    const n=items[0],frame=n.sliceGroup?.frame;
    if(frame && [frame.dx,frame.dy,frame.width,frame.height].every(Number.isFinite))
        return {left:n.x+frame.dx,top:n.y+frame.dy,width:frame.width,height:frame.height};
    return contentFrame(items,dimensions);
}

// Nodes and empty frames both use canvas coordinates. Parentage is a relation
// between ordinary groups, so older single-level graphs need no conversion.
export function normalGroupTree(graph,dimensions){
    const groups=new Map();
    for(const n of graph.nodes){
        const data=n.sliceGroup;
        if(!data || data.kind==='storyboard')continue;
        if(!groups.has(data.id))groups.set(data.id,{id:data.id,data,items:[],children:[]});
        groups.get(data.id).items.push(n);
    }
    for(const g of groups.values())g.rect=groupFrame(g.items,dimensions);
    for(const data of graph.settings?.emptyShotGroups || [])
        if(data.kind==='group' && data.frame && !groups.has(data.id))groups.set(data.id,{id:data.id,data,items:[],empty:data,rect:data.frame,children:[]});
    for(const g of groups.values())groups.get(g.data.parentId)?.children.push(g);
    return groups;
}

export function childFrames(group){
    const found=[],seen=new Set([group?.id]);
    for(const g of group?.children || [])visit(g);
    return found;
    function visit(g){
        if(seen.has(g.id))return;
        seen.add(g.id);found.push(g);g.children.forEach(visit);
    }
}

function shotGrid(items,dimensions){
    const group=items[0].sliceGroup,cols=Math.min(5,Math.max(1,Math.trunc(group.cols) || 1));
    const rows=Math.min(5,Math.max(Math.ceil(items.length/cols),Math.trunc(group.rows) || 1));
    const sizes=items.map(dimensions),width=Math.max(...sizes.map(s=>s[0])),height=Math.max(...sizes.map(s=>s[1]));
    return {left:Math.min(...items.map(n=>n.x)),top:Math.min(...items.map(n=>n.y)),width,height,cols,rows,compactGrid:group.compactGrid};
}
export function shotCell(grid,index){
    return {x:grid.left+(index%grid.cols)*(grid.width+(grid.compactGrid?4:44)),y:grid.top+Math.floor(index/grid.cols)*(grid.height+(grid.compactGrid?4:50))};
}
export function storyboardSlots(items,dimensions){
    const grid=shotGrid(items,dimensions),slots=[];
    for(let i=items.length;i<grid.cols*grid.rows;i++){
        const {x,y}=shotCell(grid,i);slots.push({index:i,left:x,top:y,width:grid.width,height:grid.height});
    }
    return slots;
}
export function storyboardFrame(items,dimensions){
    const compact=items[0].sliceGroup.compactGrid,side=compact?4:25;
    const frame=contentFrame(items,dimensions,side,compact?4:46);
    for(const slot of storyboardSlots(items,dimensions)){
        frame.width=Math.max(frame.width,slot.left+slot.width+side-frame.left);
        frame.height=Math.max(frame.height,slot.top+slot.height+side-frame.top);
    }
    return frame;
}
export function emptyStoryboardFrame(group,dimensions){
    if(!group.cols || !group.rows)return {left:group.x-25,top:group.y-46,width:420,height:225};
    return storyboardFrame([{type:'image',x:group.x,y:group.y,sliceGroup:{...group,kind:'storyboard'}}],dimensions);
}

export function canvasGroupFrames(nodes,emptyGroups,dimensions){
    const groups=new Map();
    for(const node of nodes){
        const id=node.sliceGroup?.id;if(!id)continue;
        if(!groups.has(id))groups.set(id,[]);
        groups.get(id).push(node);
    }
    const frames=[];
    for(const items of groups.values()){
        const group=items[0].sliceGroup,rect=group.kind==='storyboard'?storyboardFrame(items,dimensions):groupFrame(items,dimensions);
        frames.push({...rect,id:group.id,parentId:group.parentId});
    }
    for(const group of emptyGroups || []){
        if(group.kind==='group' && group.frame)frames.push({...group.frame,id:group.id,parentId:group.parentId});
        else if(Number.isFinite(group.x) && Number.isFinite(group.y))frames.push({...emptyStoryboardFrame(group,dimensions),id:group.id,parentId:group.parentId});
    }
    return frames;
}

export function paintFrame(box,frame){
    for(const key of ['left','top','width','height'])box.style[key]=frame[key]+'px';
}

export function storeFrame(rect,nodes){
    for(const n of nodes)n.sliceGroup.frame={dx:rect.left-n.x,dy:rect.top-n.y,width:rect.width,height:rect.height};
}

export function enclose(a,b){
    const left=Math.min(a.left,b.left),top=Math.min(a.top,b.top);
    return {left,top,width:Math.max(a.left+a.width,b.left+b.width)-left,height:Math.max(a.top+a.height,b.top+b.height)-top};
}

export function startGroupDrop(graph,node,dimensions,locked){
    if(node.type==='script' || locked(node.sliceGroup?.id))return;
    const groups=new Map();
    for(const n of graph.nodes){
        const g=n.sliceGroup;
        if(!g || g.kind==='storyboard' || locked(g.id))continue;
        if(!groups.has(g.id))groups.set(g.id,{id:g.id,name:g.name,parentId:g.parentId,createdAt:g.createdAtMs ?? g.createdAt,items:[]});
        groups.get(g.id).items.push(n);
    }
    for(const g of groups.values())g.rect=groupFrame(g.items,dimensions);
    for(const g of graph.settings?.emptyShotGroups || [])
        if(g.kind==='group' && !locked(g.id))groups.set(g.id,{id:g.id,name:g.name,parentId:g.parentId,createdAt:g.createdAtMs ?? g.createdAt,items:[],rect:g.frame});
    return groups;
}

function detachNormalGroup(graph,node,old){
    delete node.sliceGroup;delete node.groupExecution;
    const remaining=old.items.filter(n=>n!==node);
    storeFrame(old.rect,remaining);
    if(!remaining.length)((graph.settings??={}).emptyShotGroups??=[]).push({id:old.id,name:old.name,...old.parentId && {parentId:old.parentId},createdAt:old.createdAt,kind:'group',frame:old.rect});
}

export function startStoryboardDrop(graph,node,dimensions,normalGroups,locked,paint,notify){
    if(node.type!=='image' || locked(node.sliceGroup?.id))return;
    const groups=new Map();
    function register(data,members){
        if(locked(data.id))return;
        const empty=!members.length,items=empty?[{x:data.x,y:data.y,type:'image',sliceGroup:{...data,kind:'storyboard'}}]:members;
        groups.set(data.id,{data,items:members.slice().sort((a,b)=>a.sliceGroup.order-b.sliceGroup.order),
            grid:shotGrid(items,dimensions),rect:empty?emptyStoryboardFrame(data,dimensions):storyboardFrame(items,dimensions)});
    }
    const byId=new Map();
    for(const n of graph.nodes){
        if(n.sliceGroup?.kind!=='storyboard')continue;
        const id=n.sliceGroup.id;if(!byId.has(id))byId.set(id,[]);byId.get(id).push(n);
    }
    for(const members of byId.values())register(members[0].sliceGroup,members);
    for(const data of graph.settings?.emptyShotGroups || [])if(data.kind!=='group')register(data,[]);
    if(!groups.size)return;
    const source=groups.get(node.sliceGroup?.id),normal=normalGroups?.get(node.sliceGroup?.id);
    let target,index,full,lastWarned=0;
    function membersAt(group,include){
        const items=group.items.filter(n=>n!==node);
        if(include)items.splice(index,0,node);
        return items;
    }
    function preview(group,items){
        items.forEach((n,i)=>{if(n!==node)paint(n,shotCell(group.grid,i));});
    }
    function gridAt(x,y){
        let next;
        for(const g of groups.values()){
            const r=g.rect;
            if(x>=r.left && x<=r.left+r.width && y>=r.top && y<=r.top+r.height)next=g;
        }
        return next;
    }
    function update(){
        const [w,h]=dimensions(node),x=node.x+w/2,y=node.y+h/2;
        let next=gridAt(x,y);
        full=next && next!==source && next.data.cols>0 && next.data.rows>0 && next.items.length>=next.grid.cols*next.grid.rows;
        if(full){
            if(Date.now()-lastWarned>=1600){notify('分镜组宫格已满');lastWarned=Date.now();}
            next=undefined;
        }
        let slot=-1;
        if(next){
            const g=next.grid,total=g.cols*g.rows;
            let distance=Infinity;
            for(let i=0;i<total;i++){
                const p=shotCell(g,i),d=(x-p.x-g.width/2)**2+(y-p.y-g.height/2)**2;
                if(d<distance){distance=d;slot=i;}
            }
            slot=Math.min(slot,next.items.length-(source===next?1:0));
        }
        if(next===target && slot===index)return;
        if(target && target!==source && target!==next)for(const n of target.items)paint(n,n);
        target=next;index=slot;
        if(source && source!==target)preview(source,membersAt(source,false));
        if(target)preview(target,membersAt(target,true));
    }
    function settle(group,items){
        items.forEach((n,i)=>{Object.assign(n,shotCell(group.grid,i));n.sliceGroup.order=i;});
        if(items.length)return;
        const {id,name,createdAt,ratio,showNumbers,compactGrid}=group.data,{left:x,top:y,cols,rows}=group.grid;
        ((graph.settings??={}).emptyShotGroups??=[]).push({id,name,createdAt,ratio,showNumbers,compactGrid,x,y,cols,rows});
    }
    function finish(){
        if(source && source!==target){
            settle(source,membersAt(source,false));delete node.sliceGroup;delete node.groupExecution;
        }
        if(!target)return Boolean(full && !normal);
        if(normal)detachNormalGroup(graph,node,normal);
        if(target!==source){
            const {id,name,ratio='16:9',showNumbers,createdAt,cols,rows,compactGrid}=target.data;
            node.sliceGroup={kind:'storyboard',id,name,ratio,showNumbers,createdAt,cols,rows,compactGrid};node.ratio=ratio;
            if(!target.items.length)graph.settings.emptyShotGroups=graph.settings.emptyShotGroups.filter(g=>g.id!==id);
        }
        settle(target,membersAt(target,true));return true;
    }
    return {sourceId:source?.data.id,update,finish,overGrid(left,top){
        const [w,h]=dimensions(node);return Boolean(gridAt(left+w/2,top+h/2));
    }};
}

export function finishGroupDrop(graph,node,groups,dimensions,copy){
    if(!groups)return;
    const [width,height]=dimensions(node),right=node.x+width,bottom=node.y+height;
    const old=groups.get(node.sliceGroup?.id);
    if(old){
        const r=old.rect;
        if(right>r.left && node.x<r.left+r.width && bottom>r.top && node.y<r.top+r.height){
            storeFrame(enclose(r,contentFrame(old.items,dimensions)),old.items);return;
        }
        detachNormalGroup(graph,node,old);
    }
    if(copy)return;
    let target;
    for(const g of groups.values()){
        const r=g.rect;
        if(g===old || node.x<r.left || right>r.left+r.width || node.y<r.top || bottom>r.top+r.height)continue;
        if(!target || g.parentId===target.id)target=g;
    }
    if(target){
        const g=target,r=g.rect;
        node.sliceGroup={id:g.id,name:g.name,createdAt:g.createdAt};
        if(g.parentId)node.sliceGroup.parentId=g.parentId;
        const members=[...g.items,node];
        storeFrame(enclose(r,contentFrame(members,dimensions)),members);
        if(!g.items.length)graph.settings.emptyShotGroups=graph.settings.emptyShotGroups.filter(item=>item.id!==g.id);
        return;
    }
}

export function cancelFrameDragOnExit(cancel){
    const escape=e=>{if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();cancel();}};
    document.addEventListener('keydown',escape,true);window.addEventListener('blur',cancel);
    return ()=>{document.removeEventListener('keydown',escape,true);window.removeEventListener('blur',cancel);};
}
export function bindGroupFrame(box,{rect,items,empty,descendants=[],dimensions,scale,navigation,selected,canDrag,select,checkpoint,move,redraw,commit}){
    paintFrame(box,rect);
    box.classList.add('normal-group');
    box.classList.toggle('group-selected',selected);
    if(selected){
        for(const dir of ['n','e','s','w','nw','ne','se','sw']){
            const handle=document.createElement('span');handle.dataset.resize=dir;box.append(handle);
        }
    }
    box.onpointerdown=e=>{
        if(e.button!==0 || !canDrag() || e.target.closest('[data-group-action]'))return;
        e.preventDefault();e.stopPropagation();
        const dir=e.target.dataset.resize,moving=[...items,...descendants.flatMap(g=>g.items)],origins=moving.map(n=>[n.x,n.y]),zoom=scale();
        box.setPointerCapture(e.pointerId);
        let moved=false,next=rect;
        const snap=!dir && navigation.beginSnap(moving,rect,[box.dataset.group,...descendants.map(g=>g.id)]);
        const cancel=()=>finish(false),unwatch=cancelFrameDragOnExit(cancel);
        box.onpointermove=event=>{
            const sx=event.clientX-e.clientX,sy=event.clientY-e.clientY;
            if(!moved){if(Math.hypot(sx,sy)<3)return;checkpoint();moved=true;box.classList.add('group-dragging');}
            const {dx,dy}=dir?{dx:sx/zoom,dy:sy/zoom}:navigation.snapDrag(snap,sx/zoom,sy/zoom);
            if(dir){
                let left=rect.left,top=rect.top,right=left+rect.width,bottom=top+rect.height;
                if(dir.includes('w'))left=Math.min(left+dx,right-120);
                if(dir.includes('e'))right=Math.max(right+dx,left+120);
                if(dir.includes('n'))top=Math.min(top+dy,bottom-80);
                if(dir.includes('s'))bottom=Math.max(bottom+dy,top+80);
                next={left,top,width:right-left,height:bottom-top};
            }else{
                next={...rect,left:rect.left+dx,top:rect.top+dy};
                moving.forEach((n,i)=>{n.x=origins[i][0]+dx;n.y=origins[i][1]+dy;move(n);});
                for(const g of descendants){
                    const frame={...g.rect,left:g.rect.left+dx,top:g.rect.top+dy};
                    if(g.empty)g.empty.frame=frame;
                    const child=box.parentElement.querySelector('.slice-group[data-group="'+CSS.escape(g.id)+'"]');
                    if(child)paintFrame(child,frame);
                }
            }
            paintFrame(box,next);redraw(next);
        };
        function finish(accepted){
            unwatch();navigation.clearGuides();box.onpointermove=box.onpointerup=box.onpointercancel=box.onlostpointercapture=null;
            if(box.hasPointerCapture(e.pointerId))box.releasePointerCapture(e.pointerId);
            if(!accepted){
                if(!moved)return;
                moving.forEach((n,i)=>{[n.x,n.y]=origins[i];move(n);});
                for(const g of descendants){
                    if(g.empty)g.empty.frame=g.rect;
                    const child=box.parentElement?.querySelector('.slice-group[data-group="'+CSS.escape(g.id)+'"]');
                    if(child)paintFrame(child,g.rect);
                }
                box.classList.remove('group-dragging');paintFrame(box,rect);redraw(rect);return;
            }
            if(moved){
                if(dir && items.length)next=enclose(next,contentFrame(items,dimensions,12,12));
                if(dir)for(const g of descendants)next=enclose(next,g.rect);
                storeFrame(next,items);if(empty)empty.frame=next;
                commit();select();
            }else select();
        }
        box.onpointerup=()=>finish(true);box.onpointercancel=box.onlostpointercapture=cancel;
    };
}
