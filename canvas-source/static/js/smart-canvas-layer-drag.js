import {dimensions,makeNode} from './smart-canvas-model.js';

const format='application/x-891-layer-outline';

export function outlineLayerDrag({getGraph,canEdit,upload,notify,commit}){
    const pending=new Set();
    let dragging=null,highlightedRow=null;
    function highlight(row){
        if(row===highlightedRow)return;
        highlightedRow?.classList.remove('layer-drop-target');
        highlightedRow=row;
        highlightedRow?.classList.add('layer-drop-target');
    }
    function composition(node){
        const doc=node?.layerDocument;
        return node?.type==='image' && doc?.compositeUrl===node.url && doc?.layers?.length && (!doc.status || doc.status==='ready')?doc:null;
    }
    function media(node){
        return node?.type==='image' && node.url && !node.layerDocument && !/^(?:data|blob|asset):/i.test(node.url)?node.url:'';
    }
    function original(graph,target,source){
        const doc=target.layerDocument;
        if(doc.sourceNodeId || doc.source?.nodeId)return (doc.sourceNodeId || doc.source.nodeId)===source.id;
        const inputs=graph.connections.filter(e=>e.to===target.id && e.role==='reference_image'),url=doc.sourceUrl || target.imageEdit?.source;
        const match=url&&inputs.find(edge=>graph.nodes.some(n=>n.id===edge.from && (n.url===url || n.outputs?.includes(url))));
        return (match || (inputs.length===1 && target.imageEdit?.mode==='layers' && inputs[0]))?.from===source.id;
    }
    async function localLayerUrl(url){
        if(/^\/(?:assets|output)\//.test(url))return url;
        const img=new Image();img.crossOrigin='anonymous';img.src=url;await img.decode();
        const surface=document.createElement('canvas');surface.width=img.naturalWidth;surface.height=img.naturalHeight;
        try{
            surface.getContext('2d').drawImage(img,0,0);
            const blob=await new Promise((resolve,reject)=>surface.toBlob(b=>b?resolve(b):reject(Error('保存图层图片失败')),'image/png'));
            return (await upload(blob,'图层图片.png')).url;
        }finally{surface.width=surface.height=1;}
    }
    function state(n){return JSON.stringify([n.url,n.x,n.y,dimensions(n),n.sliceGroup,n.layerDocument]);}
    async function transfer(origin,destination,edit){
        const graph=getGraph(),target=graph.nodes.find(n=>n.id===(destination || origin.nodeId));
        const removed=destination?graph.nodes.find(n=>n.id===origin.nodeId):null,doc=composition(target);
        if(!doc || !canEdit(target) || pending.has(target.id))return;
        const layer=destination?null:doc.layers.find(l=>l.id===origin.layerId);
        if(destination){if(!media(removed) || removed===target || original(graph,target,removed) || !canEdit(removed) || pending.has(removed.id))return;}
        else if(!layer || layer.zIndex===0 || doc.layers.length<=1)return;
        pending.add(target.id);if(removed)pending.add(removed.id);
        try{
            const previous=state(target),sourceState=removed&&state(removed),draft=structuredClone(edit?.layerDocument || doc),[w,h]=dimensions(target),sx=w/doc.width,sy=h/doc.height;
            let added;
            if(removed){
                const [nw,nh]=dimensions(removed),url=await localLayerUrl(removed.url);
                draft.layers.push({id:'layer-'+crypto.randomUUID(),name:removed.title,url,left:(removed.x-target.x)/sx,top:(removed.y-target.y)/sy,
                    width:nw/sx,height:nh/sy,zIndex:Math.max(...draft.layers.map(l=>l.zIndex))+1,visible:true,opacity:1});
            }else{
                const foreground=edit?.layer || layer;
                if(!edit)draft.layers=draft.layers.filter(l=>l.id!==layer.id);
                added=makeNode('image',target.x+foreground.left*sx,target.y+foreground.top*sy,foreground.name || foreground.description || foreground.id);
                added.url=foreground.url;added.outputs=[foreground.url];added.showGenerator=false;added.layerDisplaySize={url:foreground.url,width:foreground.width*sx,height:foreground.height*sy};
            }
            const blob=await globalThis.CanvasLayerSplit.compositeBlob(draft),file=await upload(blob,'分层组合.png');
            const live=getGraph();
            if(live?.id!==graph.id || !live.nodes.includes(target) || !canEdit(target) || state(target)!==previous ||
                (removed&&(!live.nodes.includes(removed) || !canEdit(removed) || state(removed)!==sourceState || original(live,target,removed))))return;
            draft.compositeUrl=file.url;commit({target,layerDocument:draft,added,removed});return true;
        }finally{pending.delete(target.id);if(removed)pending.delete(removed.id);}
    }
    function start(item,origin,enabled){
        item.draggable=enabled;
        item.addEventListener('dragstart',e=>{
            if(!enabled){e.preventDefault();return;}
            dragging=origin;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData(format,JSON.stringify(origin));
        });
        item.addEventListener('dragend',()=>{dragging=null;highlight(null);});
    }
    function over(e){
        if(!dragging || !e.dataTransfer.types.includes(format))return false;
        e.preventDefault();e.dataTransfer.dropEffect='move';return true;
    }
    function read(e){
        return dragging && e.dataTransfer.getData(format)===JSON.stringify(dragging)?dragging:null;
    }
    return {
        async extractEdited(target,expected,edit){
            if(!getGraph()?.nodes.includes(target) || JSON.stringify(composition(target))!==expected ||
                !await transfer({nodeId:target.id,layerId:edit.layer.id},null,edit))throw Error('图层状态已变化，请重新打开编辑器。');
        },
        bindLayer(child,node,layer){
            start(child,{kind:'layer',nodeId:node.id,layerId:layer.id},Boolean(composition(node))&&canEdit(node)&&layer.zIndex!==0);
            child.addEventListener('dragover',over);
            child.addEventListener('drop',e=>{if(read(e)?.kind==='layer'){e.preventDefault();e.stopPropagation();}});
        },
        bindRow(row,item,node){
            if(node.type==='image' && !node.layerDocument)start(item,{kind:'node',nodeId:node.id},canEdit(node));
            if(!composition(node) || !canEdit(node))return;
            row.addEventListener('dragover',e=>{if(over(e))highlight(row);});
            row.addEventListener('dragleave',e=>{if(highlightedRow===row && !row.contains(e.relatedTarget))highlight(null);});
            row.addEventListener('drop',e=>{
                highlight(null);
                const origin=read(e);if(!origin)return;
                e.preventDefault();e.stopPropagation();if(origin.kind==='node')transfer(origin,node.id).catch(notify);
            });
        },
        bindList(list){
            list.addEventListener('dragover',over);
            list.addEventListener('drop',e=>{
                const origin=read(e);if(origin?.kind!=='layer')return;
                e.preventDefault();e.stopPropagation();transfer(origin).catch(notify);
            });
        }
    };
}
