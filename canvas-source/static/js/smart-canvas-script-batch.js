import {checkVideoInputs,dimensions,imageModels,imageReferenceLimit,makeNode,ratios,validateEdge,videoDurationLimits,videoModels,videoRatios,videoResolutions} from './smart-canvas-model.js';
import {normalGroupTree,storeFrame} from './smart-canvas-group-frames.js';

const roles=['角色','场景','道具'];

export function storyboardDraftPrompt(text,refs){
    const named=refs.filter(ref=>ref.title?.trim()).sort((a,b)=>b.title.length-a.title.length);
    const used=new Set();
    let body='',end=0;
    for(const match of text.matchAll(/[@＠]/g)){
        const at=match.index;
        if(at<end || /[a-z0-9]/i.test(text[at-1] || ''))continue;
        const ref=named.find(ref=>text.startsWith(ref.title,at+1) && !/[a-z0-9]/i.test(text[at+1+ref.title.length] || ''));
        if(!ref)continue;
        body+=text.slice(end,at)+ref.title;end=at+1+ref.title.length;used.add(ref.id);
    }
    if(!used.size)return text;
    const anchors=refs.filter(ref=>used.has(ref.id)).map(ref=>ref.role+' '+ref.title+' 的参考图是 {{Node '+ref.id+'}}');
    return ['资产图锚定：',...anchors,'',body+text.slice(end)].join('\n');
}

function scriptGroupPosition(graph,script){
    const sourceWidth=dimensions(script)[0];
    let right;
    for(const {data,items,rect} of normalGroupTree(graph,dimensions).values()){
        const legacyImageGroup=!data.sourceNodeId && data.name?.startsWith('分镜图 · ') && items.some(n=>n.scriptBatchOwner===script.id);
        if((data.sourceNodeId===script.id || legacyImageGroup) && rect.left>=script.x+sourceWidth/2)right=Math.max(right ?? -Infinity,rect.left+rect.width);
    }
    return {left:(right ?? (script.x+sourceWidth))+200,top:script.y};
}

function shotReferences(row,sourceNodes){
    const refs=new Map();
    for(const ref of row.refs || []){
        const source=sourceNodes.get(ref.id);
        if(!source?.url || source.url!==ref.url || !['image','director'].includes(source.type))throw Error('镜头 '+row.number+' 的参考图已变化，请重新选择');
        if(!refs.has(ref.id))refs.set(ref.id,ref);
    }
    return [...refs.values()];
}

export function createScriptVideoGroup(graph,script,rows,{model,ratio,resolution,generateAudio},beforeChange){
    if(!graph.nodes.includes(script) || script.type!=='script' || script.scriptVersion==='legacy')throw Error('请重新打开新版脚本');
    if(!rows.length)throw Error('请先选择镜头');
    if(!Object.hasOwn(videoModels,model) || !videoResolutions(model).includes(resolution) ||
        !videoRatios.includes(ratio) || (model==='magi-2' && ratio==='auto'))throw Error('请选择可用的视频模型、比例和清晰度');
    const {left,top}=scriptGroupPosition(graph,script);
    const group={id:crypto.randomUUID(),kind:'group',name:'视频组 · '+script.title,createdAt:Date.now(),sourceNodeId:script.id,storyboardGroupType:'video'};
    const cols=Math.ceil(Math.sqrt(rows.length));
    const [w,h]=dimensions({type:'video',ratio:ratio==='auto'?'16:9':ratio});
    const frame={left,top,width:80+cols*w+(cols-1)*40,height:110+Math.ceil(rows.length/cols)*(h+40)-40};
    const {min,max}=videoDurationLimits(model),nodes=[],edges=[];
    const sourceNodes=new Map(graph.nodes.map(n=>[n.id,n]));
    for(const row of [...rows].sort((a,b)=>a.number-b.number)){
        const prompt=(row.motionPrompt || row.description || '').trim(),duration=Number(row.duration);
        if(!prompt)throw Error('镜头 '+row.number+' 缺少视频提示词');
        if(!Number.isInteger(duration) || duration<min || duration>max)throw Error('镜头 '+row.number+' 的时长超过模型限制');
        const inputs=shotReferences(row,sourceNodes);
        if(!inputs.length)throw Error('镜头 '+row.number+' 缺少已生成的参考图');
        const x=left+40+nodes.length%cols*(w+40),y=top+70+Math.floor(nodes.length/cols)*(h+40);
        const node=makeNode('video',x,y,'分镜视频-#'+row.number);
        Object.assign(node,{model,ratio,resolution,duration,generateAudio,videoMode:'omni',prompt:storyboardDraftPrompt(prompt,inputs),
            scriptBatchOwner:script.id,sliceGroup:{...group}});
        checkVideoInputs(node,inputs.map(ref=>({kind:sourceNodes.get(ref.id).type,role:'reference_image'})),true);
        for(const ref of inputs)edges.push({from:ref.id,to:node.id,role:'reference_image'});
        nodes.push(node);
    }
    storeFrame(frame,nodes);
    beforeChange?.();
    graph.nodes.push(...nodes);graph.connections.push(...edges);script.linkedVideoGroupId=group.id;
    return {id:group.id,nodes,frame};
}

export function createScriptImageGroup(graph,script,rows,{model,ratio,resolution},beforeChange){
    if(!graph.nodes.includes(script) || script.type!=='script' || script.scriptVersion==='legacy')throw Error('请重新打开新版脚本');
    if(!rows.length)throw Error('请先选择镜头');
    if(!Object.hasOwn(imageModels,model) || !ratios.includes(ratio) || !['1K','2K','4K'].includes(resolution))throw Error('请选择可用的图片模型、比例和清晰度');
    const ordered=[...rows].sort((a,b)=>a.number-b.number),sourceNodes=new Map(graph.nodes.map(n=>[n.id,n]));
    const group={id:crypto.randomUUID(),name:'分镜图 · '+script.title,kind:'group',sourceNodeId:script.id,storyboardGroupType:'image',layout:'vertical',createdAt:Date.now()};
    if(ordered.length!==script.shots?.length)group.storyboardSourceRowHiddenUuids=ordered.map(r=>r.id);
    const {left,top}=scriptGroupPosition(graph,script),[w,h]=dimensions({type:'image',ratio}),nodes=[],edges=[];
    // The release reserves the initial frame and then reflows its children using the ordinary vertical layout.
    const frame={left,top,width:w+80,height:Math.max(60+ordered.length*(h+40),66+ordered.length*(h+36))};
    for(const row of ordered){
        const refs=shotReferences(row,sourceNodes),text=(row.imagePrompt || row.description || '').trim();
        if(!text)throw Error('镜头 '+row.number+' 缺少图片提示词');
        if(refs.length>imageReferenceLimit)throw Error('镜头 '+row.number+' 最多支持 '+imageReferenceLimit+' 张参考图');
        const node=makeNode('image',left+36,top+66+nodes.length*(h+36),'镜头 '+row.number);
        Object.assign(node,{model,ratio,resolution,prompt:storyboardDraftPrompt(text,refs),scriptBatchOwner:script.id,
            scriptRowHiddenUuid:row.id,sliceGroup:{...group}});
        nodes.push(node);
        for(const ref of refs)edges.push({from:ref.id,to:node.id,role:'reference_image'});
    }
    storeFrame(frame,nodes);beforeChange?.();
    graph.nodes.push(...nodes);graph.connections.push(...edges);script.linkedImageGroupId=group.id;
    return {id:group.id,nodes,frame};
}

export function refreshScriptImagePrompt(graph,node){
    const script=graph.nodes.find(n=>n.id===node.sliceGroup?.sourceNodeId && n.type==='script');
    if(!script)return;
    const index=(script.shots || []).findIndex((_,i)=>(script.shotFields?.[i]?.shotId || 'row-'+i)===node.scriptRowHiddenUuid);
    if(index<0)return;
    const detail=script.shotFields?.[index],text=detail?.finalPrompt || script.shots[index] || '';
    const definitions=new Map((script.scriptAssets || []).map(a=>[a.id,a])),refs=[];
    for(const edge of graph.connections.filter(e=>e.to===node.id && e.role==='reference_image')){
        const source=graph.nodes.find(n=>n.id===edge.from);
        if(!source)continue;
        const definition=definitions.get(source.id);
        refs.push({id:source.id,title:definition?.name || source.title,role:detail?.assetRefs?.find(a=>a.id===source.id)?.role || definition?.role || '角色'});
    }
    node.title='分镜 #'+(index+1);
    node.prompt=storyboardDraftPrompt(text,refs);
}

export function copyScriptDrafts(node,ids,groups,renamedShots=new Map()){
    for(const key of ['linkedVideoGroupId','linkedImageGroupId']){
        if(groups?.has(node[key]))node[key]=groups.get(node[key]);
        else delete node[key];
    }
    const assets=new Map();
    for(const shot of node.shotFields || []){
        if(!shot.shotId)continue;
        const old=shot.shotId,next=crypto.randomUUID();renamedShots.set(old,next);
        shot.imageDraftId=ids.get(shot.imageDraftId || old+'-image') || next+'-image';
        shot.videoDraftId=ids.get(shot.videoDraftId || old+'-video') || next+'-video';shot.shotId=next;
    }
    for(const asset of node.scriptAssets || []){
        const previous=asset.id;asset.id=ids.get(previous) || crypto.randomUUID();assets.set(previous,asset.id);
        asset.shots=asset.shots.filter(id=>renamedShots.has(id)).map(id=>renamedShots.get(id));
    }
    return assets;
}

export async function recognizeAssets(shots,previous,ask){
    const raw=await ask({message:JSON.stringify(shots.map((s,i)=>({number:i+1,description:s.description}))),
        system_prompt:'你是分镜美术指导。提取画面中实际出现且需要保持一致的角色、场景和道具。同一实体跨镜合并。仅输出 JSON 数组，各项含 role（角色、场景、道具之一）、name（简短唯一名称）、description（可独立生成设定图的中文外观描述）、shots（出现的镜号整数数组，从1开始）。无需设定图时输出 []。'});
    const result=JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g,''));
    if(!Array.isArray(result))throw Error('未收到有效的资产清单，请重新识别');
    const assets=new Map();
    for(const item of result){
        if(!roles.includes(item?.role) || typeof item.name!=='string' || !item.name.trim() ||
            typeof item.description!=='string' || !item.description.trim() || !Array.isArray(item.shots) || !item.shots.length ||
            item.shots.some(v=>!Number.isInteger(v) || v<1 || v>shots.length))throw Error('资产名称、描述或镜号有误，请重新识别');
        const name=item.name.trim(),key=item.role+'·'+name;
        if(!assets.has(key)){
            const existing=previous.find(a=>a.role===item.role && (a.sourceName || a.name)===name);
            assets.set(key,{id:existing?.id || crypto.randomUUID(),sourceName:name,name:existing?.name || name,
                role:item.role,description:existing?.description || item.description.trim(),enabled:existing?.enabled!==false,shots:[]});
        }
        const target=assets.get(key);
        target.shots=[...new Set([...target.shots,...item.shots.map(v=>shots[v-1].id)])];
    }
    return [...assets.values()];
}

export function batchState(node){
    if(!node)return '待建草稿';
    if(node.job)return '进行中';
    if(node.receipt?.status==='failed')return '失败';
    if(node.url)return '已完成';
    if(node.receipt)return '已停止';
    return '草稿';
}

export async function runScriptBatch(graph,script,specs,action,{place,changed,flush,generate,active}){
    const pending=[],issues=[];
    let created=0,skipped=0,submitted=0,imageGroup;
    for(const spec of specs){
        const existing=graph.nodes.find(n=>n.id===spec.id),state=batchState(existing);
        if(existing && existing.scriptBatchOwner!==script.id){issues.push(spec.title+'：此草稿属于其他剧本');continue;}
        if(action==='retry' && state!=='失败' || ['进行中','已完成','已停止'].includes(state) ||
            state==='失败' && action!=='retry'){skipped++;continue;}
        try{
            if(!spec.prompt.trim())throw Error('请先填写提示词');
            const draft=existing || makeNode(spec.type,spec.kind==='asset'?script.x-800:script.x+(spec.type==='video'?1500:750),script.y,spec.title);
            const refs=spec.inputs.map(([id,role])=>{
                if(!graph.nodes.some(n=>n.id===id))throw Error(role==='first_frame'?'请先创建此镜头的分镜图草稿':'请先创建引用的设定图草稿');
                return {from:id,to:spec.id,role};
            });
            if(spec.kind==='asset')refs.push({from:spec.id,to:script.id,role:'reference_image'});
            const links=graph.connections.filter(e=>e.scriptBatch!==spec.id);
            for(const edge of refs){
                if(links.some(e=>e.from===edge.from && e.to===edge.to && e.role===edge.role))continue;
                validateEdge({...graph,connections:links},edge.from,edge.to,edge.role);
                links.push({...edge,scriptBatch:spec.id});
            }
            if(!existing){
                draft.id=spec.id;draft.scriptBatchOwner=script.id;
                if(spec.kind==='image' && script.scriptVersion!=='legacy'){
                    imageGroup??={id:crypto.randomUUID(),name:'分镜图 · '+script.title,createdAt:Date.now()};
                    draft.sliceGroup={...imageGroup};
                }
                if(spec.type==='video'){draft.duration=spec.duration;draft.resolution='480p';}
                place(draft,graph.nodes);graph.nodes.push(draft);created++;
            }
            if(!existing || draft.prompt===draft.scriptBatchPrompt)draft.prompt=spec.prompt;
            draft.scriptBatchPrompt=spec.prompt;graph.connections=links;changed();
            if(action!=='draft')pending.push(draft);
        }catch(error){issues.push(spec.title+'：'+error.message);}
    }
    await flush();
    for(const draft of pending){
        if(!active() || !graph.nodes.includes(draft))break;
        try{await generate(draft);if(draft.receipt?.status==='failed' && !draft.job)throw Error(draft.error || '提交失败');submitted++;}
        catch(error){issues.push(draft.title+'：'+error.message);}
    }
    return ['新建 '+created+' 个草稿',action!=='draft'?'提交 '+submitted+' 项':'',skipped?'跳过 '+skipped+' 项':'',...issues].filter(Boolean).join('；');
}
