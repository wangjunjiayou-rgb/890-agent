import {copyScriptDrafts} from './smart-canvas-script-batch.js';
import {nodeMentionPattern,isRetiredImageTool,retiredMediaReason} from './smart-canvas-model.js';
// Copy graph references as well as the visible cards. External upstream links
// are optional and only survive while their original source still exists.
export function captureNodes(graph,ids,upstream=false){
    const members=new Set(ids);
    const empty=graph.settings?.emptyShotGroups || [],groupIds=new Set();
    const known=new Map();
    for(const n of graph.nodes)if(n.sliceGroup)known.set(n.sliceGroup.id,n.sliceGroup);
    for(const group of empty)known.set(group.id,group);
    for(const group of known.values()){
        let cursor=group;const visited=new Set();
        while(cursor && !visited.has(cursor.id)){
            if(members.has(cursor.id)){groupIds.add(group.id);break;}
            visited.add(cursor.id);cursor=known.get(cursor.parentId);
        }
    }
    for(const n of graph.nodes)if(groupIds.has(n.sliceGroup?.id))members.add(n.id);
    if(upstream==='ancestors'){
        const queue=[...members];
        while(queue.length){const id=queue.pop();for(const edge of graph.connections)if(edge.to===id && !members.has(edge.from)){members.add(edge.from);queue.push(edge.from);}}
    }
    const nodes=graph.nodes.filter(n=>members.has(n.id));
    const complete=new Set(nodes.map(n=>n.sliceGroup?.id).filter(Boolean));
    for(const n of graph.nodes)if(!members.has(n.id))complete.delete(n.sliceGroup?.id);
    for(const id of groupIds)complete.add(id);
    // Merely copying all direct leaves of a nested frame does not select the frame.
    for(const group of known.values())if(group.parentId){
        if(!groupIds.has(group.id))complete.delete(group.id);
        if(!groupIds.has(group.parentId))complete.delete(group.parentId);
    }
    return structuredClone({nodes,keepReferences:upstream===true,groups:[...complete],emptyGroups:empty.filter(g=>groupIds.has(g.id)),selectedFrames:ids.filter(id=>groupIds.has(id)),edges:graph.connections.filter(e=>members.has(e.to) && (upstream===true || members.has(e.from)))});
}

export function pasteNodes(graph,clip,dx,dy,newFrames=[]){
    const ids=new Map(clip.nodes.map(n=>[n.id,crypto.randomUUID()])),groups=new Map(clip.groups.map(id=>[id,crypto.randomUUID()]));
    const external=new Set(graph.nodes.map(n=>n.id)),edges=clip.edges.filter(e=>ids.has(e.from) || external.has(e.from));
    const nodes=structuredClone(clip.nodes),scriptRows=new Map();
    const remapPrompt=text=>text.replace(nodeMentionPattern,(token,id)=>ids.has(id)?'{{Node '+ids.get(id)+'}}':token);
    const remapMarkers=markers=>{for(const mark of markers || [])if(ids.has(mark.sourceId))mark.sourceId=ids.get(mark.sourceId);};
    for(const n of nodes){
        const sourceId=n.id,inputs=new Set(edges.filter(e=>e.to===sourceId).map(e=>e.from));
        n.id=ids.get(sourceId);n.x+=dx;n.y+=dy;
        if(isRetiredImageTool(n)){
            delete n.imageEdit;delete n.taskPreset;n.prompt='';
            if(n.url)n.importedAsset=true;
        }
        if(n.prompt)n.prompt=remapPrompt(n.prompt);
        remapMarkers(n.markers);
        if(ids.has(n.videoOperation?.sourceId))n.videoOperation.sourceId=ids.get(n.videoOperation.sourceId);
        for(const ref of n.replacementInputs || [])if(ids.has(ref.id))ref.id=ids.get(ref.id);
        for(const version of [...(n.imageHistory || []),...(n.videoHistory || []),...(n.historyFailures || []),...(n.historyEdits || [])]){
            const settings=version.settings;if(!settings)continue;
            if(settings.params?.prompt)settings.params.prompt=remapPrompt(settings.params.prompt);
            remapMarkers(settings.params?.markers);
            if(ids.has(settings.params?.videoOperation?.sourceId))settings.params.videoOperation.sourceId=ids.get(settings.params.videoOperation.sourceId);
            for(const edge of settings.inputs || []){edge.from=ids.get(edge.from) || edge.from;edge.to=ids.get(edge.to) || edge.to;}
            if(settings.sources)settings.sources=Object.fromEntries(Object.entries(settings.sources).map(([id,value])=>[ids.get(id) || id,typeof value==='string'?remapPrompt(value):value]));
        }
        if(groups.has(n.sliceGroup?.id))remapGroup(n.sliceGroup);else delete n.sliceGroup;
        for(const key of ['job','receipt','error','groupExecution','timelineExport'])delete n[key];
        if(n.reverseSource){if(inputs.has(n.reverseSource))n.reverseSource=ids.get(n.reverseSource) || n.reverseSource;else delete n.reverseSource;}
        if(n.clips)n.clips=n.clips.filter(c=>ids.has(c.source) || inputs.has(c.source)).map(c=>({...c,source:ids.get(c.source) || c.source}));
        if(n.effectResult){
            const id=n.effectResult.source;
            if(ids.has(id) || inputs.has(id))n.effectResult.source=ids.get(id) || id;else delete n.effectResult;
        }
        if(n.stemSource){
            if(inputs.has(n.stemSource.node))n.stemSource.node=ids.get(n.stemSource.node) || n.stemSource.node;
            else if(n.stemEngine==='demucs')delete n.stemSource;
            else delete n.stemSource.node; // Keep legacy cloud stems read-only when copied without their source.
        }
        if(n.scriptBatchOwner){if(ids.has(n.scriptBatchOwner))n.scriptBatchOwner=ids.get(n.scriptBatchOwner);else{delete n.scriptBatchOwner;delete n.scriptBatchPrompt;}}
        const renamedShots=new Map(),assetIds=copyScriptDrafts(n,ids,groups,renamedShots);
        if(renamedShots.size)scriptRows.set(n.id,renamedShots);
        for(const shot of n.shotFields || [])if(shot?.assetRefs){
            shot.assetRefs=shot.assetRefs.filter(r=>assetIds.has(r.id) || ids.has(r.id) || clip.keepReferences && external.has(r.id)).map(r=>({...r,id:assetIds.get(r.id) || ids.get(r.id) || r.id}));
            if(shot.speaker){const speaker=ids.get(shot.speaker) || shot.speaker;if(shot.assetRefs.some(r=>r.id===speaker))shot.speaker=speaker;else delete shot.speaker;}
        }
        if(n.roleSpeaker?.source){const id=n.roleSpeaker.source;if(ids.has(id))n.roleSpeaker.source=ids.get(id);else if(!clip.keepReferences || !external.has(id))delete n.roleSpeaker.source;}
    }
    function remapGroup(group){
        group.id=groups.get(group.id);
        if(groups.has(group.parentId))group.parentId=groups.get(group.parentId);else delete group.parentId;
        if(['image','video'].includes(group.storyboardGroupType) && group.sourceNodeId){
            if(ids.has(group.sourceNodeId))group.sourceNodeId=ids.get(group.sourceNodeId);
            else if(!clip.keepReferences || !external.has(group.sourceNodeId))delete group.sourceNodeId;
        }
    }
    for(const node of nodes){
        const group=node.sliceGroup,mapping=scriptRows.get(group?.sourceNodeId);
        if(!mapping || group.storyboardGroupType!=='image')continue;
        node.scriptRowHiddenUuid=mapping.get(node.scriptRowHiddenUuid) || node.scriptRowHiddenUuid;
        if(group.storyboardSourceRowHiddenUuids)group.storyboardSourceRowHiddenUuids=group.storyboardSourceRowHiddenUuids.map(id=>mapping.get(id) || id);
    }
    for(const data of clip.emptyGroups || []){
        const group=structuredClone(data);remapGroup(group);
        if(group.frame){group.frame.left+=dx;group.frame.top+=dy;}
        else {group.x+=dx;group.y+=dy;}
        ((graph.settings??={}).emptyShotGroups??=[]).push(group);
    }
    newFrames.push(...(clip.selectedFrames || []).map(id=>groups.get(id)).filter(Boolean));
    graph.nodes.push(...nodes);
    graph.connections.push(...edges.map(e=>{
        const copied={...e,from:ids.get(e.from) || e.from,to:ids.get(e.to)};
        if(copied.scriptBatch){if(ids.has(copied.scriptBatch))copied.scriptBatch=ids.get(copied.scriptBatch);else delete copied.scriptBatch;}
        return copied;
    }));
    return nodes;
}

export function dependencyOrder(graph,ids){
    const selected=new Set(ids),ordered=[],seen=new Set(),visiting=new Set();
    function visit(id){
        if(seen.has(id))return;
        if(visiting.has(id))throw Error('组内有循环连线，无法运行');
        visiting.add(id);
        for(const e of graph.connections)if(e.to===id && selected.has(e.from))visit(e.from);
        visiting.delete(id);seen.add(id);ordered.push(id);
    }
    for(const id of selected)visit(id);
    return ordered;
}

export function generationStages(graph,items){
    const members=new Set(items.map(n=>n.id));
    const incoming=graph.connections.filter(edge=>members.has(edge.from) && members.has(edge.to));
    const nodes=items.filter(n=>{
        if(n.job)return true;
        if(n.url && retiredMediaReason(n))return false;
        if(n.importedAsset || n.isSmartMattingOutput || n.isDepthMapRefOutput || ['reference','guidance','video-switch'].includes(n.resourceType))return false;
        if(n.type==='script')return !n.shots?.length || Boolean(n.prompt?.trim());
        if(n.type==='text')return n.textMode!=='write' || Boolean(n.textInstruction?.trim());
        if(!['image','video','audio'].includes(n.type))return false;
        return Boolean(n.prompt || n.imageEdit || n.soundSource || n.stemSource || !n.url || incoming.some(edge=>edge.to===n.id));
    });
    const byId=new Map(nodes.map(n=>[n.id,n])),levels=new Map(),stages=[];
    for(const id of dependencyOrder(graph,[...byId.keys()])){
        let level=0;
        for(const edge of incoming){
            if(edge.to===id && levels.has(edge.from))level=Math.max(level,levels.get(edge.from)+1);
        }
        levels.set(id,level);(stages[level]??=[]).push(byId.get(id));
    }
    return stages;
}
