import {groupFrame,storyboardFrame,emptyStoryboardFrame} from './smart-canvas-group-frames.js';

const grid=12,componentGap=150,rowWidth=3200;
const snap=value=>Math.round(value/grid)*grid;
const readingOrder=(a,b)=>Math.abs(a.y-b.y)>1?a.y-b.y:a.x-b.x;
let engine;

function layoutRoots(graph,dimensions){
    const roots=new Map(),owners=new Map();
    function add(id,node){
        if(!roots.has(id))roots.set(id,{id,items:[],neighbors:new Set(),targets:new Map()});
        const root=roots.get(id);root.items.push(node);return root;
    }
    for(const n of graph.nodes){
        const root=add(n.sliceGroup?'group:'+n.sliceGroup.id:'node:'+n.id,n);
        owners.set(n.id,root);
    }
    for(const group of graph.settings?.emptyShotGroups || [])add('group:'+group.id,group);
    for(const root of roots.values()){
        const items=root.items,first=items[0];
        let rect;
        if(first.sliceGroup?.kind==='storyboard')rect=storyboardFrame(items,dimensions);
        else if(first.sliceGroup)rect=groupFrame(items,dimensions);
        else if(first.type){
            const [width,height]=dimensions(first);rect={left:first.x,top:first.y,width,height};
        }else rect=first.kind==='group'?first.frame:emptyStoryboardFrame(first,dimensions);
        Object.assign(root,{x:rect.left,y:rect.top,width:rect.width,height:rect.height});
    }
    for(const [index,edge] of graph.connections.entries()){
        const source=owners.get(edge.from),target=owners.get(edge.to);
        if(!source || !target || source===target)continue;
        if(!source.targets.has(target))source.targets.set(target,index);
        source.neighbors.add(target);target.neighbors.add(source);
    }
    return [...roots.values()];
}

function components(roots){
    const membership=new Map(),groups=[];
    for(const root of roots){
        if(membership.has(root))continue;
        const group=[],queue=[root];groups.push(group);membership.set(root,group);
        for(const node of queue)for(const neighbor of node.neighbors){
            if(!membership.has(neighbor)){membership.set(neighbor,group);queue.push(neighbor);}
        }
    }
    // When positions coincide, ELK receives the original canvas order.
    for(const root of roots)membership.get(root).push(root);
    return groups.map(nodes=>({nodes:nodes.sort(readingOrder),x:Math.min(...nodes.map(r=>r.x)),y:Math.min(...nodes.map(r=>r.y))})).sort(readingOrder);
}

async function layer(nodes){
    if(nodes.length===1)return [{id:nodes[0].id,x:0,y:0,width:nodes[0].width,height:nodes[0].height}];
    if(!engine){
        await import('../vendor/elkjs/0.9.3/elk-api.js');
        engine??=new window.ELK({workerUrl:new URL('../vendor/elkjs/0.9.3/elk-worker.min.js',import.meta.url).href});
    }
    const edges=[];
    for(const n of nodes)for(const [target,index] of n.targets)edges.push({id:'edge:'+index,index,sources:[n.id],targets:[target.id]});
    edges.sort((a,b)=>a.index-b.index);
    const input={id:'root',children:nodes.map(({id,width,height})=>({id,width:Math.max(1,width),height:Math.max(1,height)})),edges,
        layoutOptions:{'elk.algorithm':'layered','elk.direction':'RIGHT','elk.spacing.nodeNode':'100',
            'elk.layered.spacing.nodeNodeBetweenLayers':'200','elk.padding':'[top=0,left=0,bottom=0,right=0]'}};
    try{return (await engine.layout(input)).children;}catch{return [];}
}

export async function arrange(graph,dimensions){
    const roots=layoutRoots(graph,dimensions);
    if(roots.length<2)return [];
    const byId=new Map(roots.map(root=>[root.id,root]));
    const startX=snap(Math.min(...roots.map(r=>r.x)));
    let x=startX,y=snap(Math.min(...roots.map(r=>r.y))),rowHeight=0;
    const moves=[];
    for(const component of components(roots)){
        const layout=await layer(component.nodes);
        if(!layout.length)continue;
        const left=Math.min(...layout.map(n=>n.x)),top=Math.min(...layout.map(n=>n.y));
        const width=Math.max(...layout.map(n=>n.x+n.width))-left,height=Math.max(...layout.map(n=>n.y+n.height))-top;
        if(x>startX && x+width>startX+rowWidth){x=startX;y+=rowHeight+componentGap;rowHeight=0;}
        for(const point of layout){
            const root=byId.get(point.id),dx=snap(x+point.x-left)-root.x,dy=snap(y+point.y-top)-root.y;
            if(Math.abs(dx)<=.5 && Math.abs(dy)<=.5)continue;
            for(const node of root.items){
                const emptyFrame=!node.type && node.kind==='group'?node.frame:null;
                moves.push({node,x:(emptyFrame?emptyFrame.left:node.x)+dx,y:(emptyFrame?emptyFrame.top:node.y)+dy});
            }
        }
        x+=width+componentGap;rowHeight=Math.max(rowHeight,height);
    }
    return moves;
}
