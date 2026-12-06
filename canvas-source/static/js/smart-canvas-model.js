import directions from '../data/smart-canvas-directions.json' with {type:'json'};
import {cameraPrompt} from './smart-canvas-camera.js';
import {motionToken} from './smart-canvas-prompt.js';
import {guidanceDirection} from './smart-canvas-guidance-resource.js';
import {authoringPresets} from './smart-canvas-authoring-presets.js';

export const kinds = {
    text:['文本','file-text'], script:['脚本','scroll-text'], image:['图片','image'],
    video:['视频','video'], director:['导演台','box'], edit:['智能剪辑','clapperboard'], audio:['音频','audio-lines']
};
const desktopCanvas=globalThis.frameElement?.hasAttribute('data-890-canvas');
const desktopImageModels={'gpt-image-2.6-ext':'GPT Image 2.6 EXT','gpt-image-2.5-ext':'GPT Image 2.5 EXT','gpt-image-2':'GPT Image 2'};
export const imageModels = desktopCanvas ? desktopImageModels : {
    'gpt-image-2.6-flare-ext':'GPT Image 2.6 Flare','gpt-image-2.6-sunburst-ext':'GPT Image 2.6 Sunburst',
    'gpt-image-2.5-flare':'GPT Image 2.5 Flare','gpt-image-2.5-sunburst':'GPT Image 2.5 Sunburst'
};
export const imageReferenceLimit=16;
export const videoModels = {'magi-2':'MAGI-2','seedance-2-5-flash':'Seedance 2.5 Flash','doubao-seedance-2.5':'Seedance 2.5','doubao-seedance-2.0':'Seedance 2.0'};
export const defaultImageModel=desktopCanvas?'gpt-image-2.6-ext':'gpt-image-2.6-flare-ext',defaultVideoModel='doubao-seedance-2.0';
const wideGridPresets=new Set(['多机位九宫格','剧情推演四宫格','场景设定图','电影级光影校正']);
const sourceImagePresets=new Set(['电影级光影校正','多机位九宫格']);
const promptOrImagePresets=new Set(['角色三视图','角色设定图','角色脸部三视图','场景设定图']);
const retiredImagePresets=new Set(['产品设定图','25宫格连贯分镜','画面推演-3秒后','画面推演-5秒前']);
export function isRetiredImageTool(node){
    return node.type==='image' && (['upscale','emotion'].includes(node.imageEdit?.mode) || retiredImagePresets.has(imagePresetName(node)));
}
function imagePresetName(node){return node.taskPreset?.name?.replace(/\s/g,'');}
export function presetRequiresPromptOrImage(node){return node.type==='image' && promptOrImagePresets.has(imagePresetName(node));}
export function usesPanoramaPreset(node){
    return node.type==='image' && !node.importedAsset && !node.imageEdit && node.taskPreset?.name==='720全景';
}
export function usesWideGridPreset(node){
    return node.type==='image' && wideGridPresets.has(imagePresetName(node));
}
export function videoSound(node){
    return node.generateAudio ?? true;
}
export function videoResolutions(model){
    if(model==='magi-2')return ['1080p'];
    if(model==='seedance-2-5-flash')return ['480p','720p'];
    return ['480p','720p','1080p','4k'];
}
export function defaultVideoResolution(model){return model==='magi-2'?'1080p':'720p';}
export function videoDurationLimits(model){return {min:4,max:!model || model===defaultVideoModel?15:30};}
export const ratios = ['1:1','1:2','2:1','9:16','16:9','3:4','4:3','3:2','2:3','5:4','4:5','21:9','9:21','auto'];
export const image26Ratios = ['auto','1:1','16:9','9:16','3:4','4:3','3:2','2:3','5:4','4:5','2:1','1:2','21:9','9:21'];
export const videoRatios = ['auto','16:9','9:16','4:3','1:1','3:4','21:9'];
export const jobFields=['job','receipt','outputs','url','error','imageHistory','videoHistory','historyEdits','keptHistoryKey','imageBatchCollapsed','projection','layerDocument'];
export function imageBatchOutputs(node){
    if(node.type!=='image' || node.importedAsset || node.imageEdit || node.layerDocument || !Array.isArray(node.outputs))return [];
    const urls=[...new Set(node.outputs.filter(url=>typeof url==='string' && url))];
    if(urls.length<2 || !urls.includes(node.url))return [];
    return urls[0]===node.url?urls:[node.url,...urls.filter(url=>url!==node.url)];
}
export function partialImageBatchCounts(receipt,visibleCount,requested=receipt.requested_count){
    const count=value=>Number.isSafeInteger(value)&&value>=0;
    const failed=count(receipt.failed_count)?receipt.failed_count:0;
    const pending=count(receipt.unconfirmed_count)?receipt.unconfirmed_count:0;
    const total=count(requested)&&requested>0?requested:null;
    let received=visibleCount;
    if(count(receipt.result_count))received=Math.max(received,receipt.result_count);
    else if(total!==null&&count(receipt.failed_count)&&count(receipt.unconfirmed_count)){
        received=Math.max(received,total-failed-pending);
    }
    const counts={partial:true,result_count:received,failed_count:failed,unconfirmed_count:pending};
    if(total!==null&&total>=received+failed+pending){
        counts.requested_count=total;
        counts.unconfirmed_count=total-received-failed;
    }
    return counts;
}
export function visiblePartialImageCount(node){
    const {url,outputs,receipt}=node;
    if(!receipt?.partial || !url || node.job)return 0;
    if(Array.isArray(outputs))return outputs.includes(url)?new Set(outputs.filter(v=>typeof v==='string' && v)).size:0;
    // Older single-image nodes stored only the primary URL. Exclude a later upload or history selection.
    const batch=[receipt.task_id,receipt.request].filter(Boolean);
    if(!batch.length || node.importedAsset || node.userUpload?.url===url ||
        (node.keptHistoryKey && !batch.includes(node.keptHistoryKey)))return 0;
    const versions=Array.isArray(node.imageHistory)?node.imageHistory.filter(v=>v?.url===url):[];
    if(versions.some(v=>v.generated!==false && batch.includes(v.batch)))return 1;
    return versions.some(v=>v.generated===false || v.batch)?0:1;
}
export function setPrimaryImage(node,url){
    const urls=imageBatchOutputs(node),index=urls.indexOf(url);
    if(node.job || index<=0)return false;
    [urls[0],urls[index]]=[urls[index],urls[0]];
    node.outputs=urls;node.url=urls[0];
    return true;
}
export function imageVersions(node){
    const entries=node.type==='video'?node.videoHistory:node.imageHistory;
    const saved=new Map((entries || []).map(entry=>[entry.url,entry]));
    const generated=Boolean(node.receipt?.task_id && !node.error && (!node.receipt.status || ['succeeded','completed'].includes(node.receipt.status)));
    const versions=[...new Set([...(saved.has(node.url)?[]:[node.url]),...saved.keys(),...(node.outputs || [])].filter(Boolean))]
        .map(url=>saved.get(url) || {url,generated,...(url===node.url && node.projection?{projection:node.projection}:{})});
    if(node.type==='image' && node.receipt?.partial && !node.importedAsset){
        const keys=[node.receipt.request,node.receipt.task_id].filter(Boolean);
        if(!keys.length)return versions;
        const batch=versions.find(v=>v.generated!==false && keys.includes(v.batch))?.batch || keys[0];
        const files=node.outputs || [node.url],canRecover=!node.keptHistoryKey || keys.includes(node.keptHistoryKey);
        let anchor=-1;
        const archived=versions.map((v,i)=>{
            // Older canvases kept output URLs before their history entries had batch IDs.
            const belongs=v.batch?keys.includes(v.batch):canRecover && files.includes(v.url);
            if(!belongs || saved.get(v.url)?.generated===false || node.userUpload?.url===v.url)return v;
            if(anchor===-1 || v.partialReceipt)anchor=i;
            return v.batch===batch?v:{...v,batch};
        });
        if(anchor!==-1)archived[anchor]={...archived[anchor],partialReceipt:node.receipt};
        return archived;
    }
    return versions;
}
// Apply disjoint edits from two windows, including task receipts arriving during an Agent turn.
export function reconcile(base,local,remote){
    const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
    function merge(a,b,c,key,parentKey){
        if(same(b,a))return c;
        if(same(c,a)||same(b,c))return b;
        // A viewport is one camera pose. A local pan must not conflict with another page's zoom.
        if(parentKey==='graph' && key==='viewport')return b;
        if(parentKey==='graph' && key==='settings' && a===undefined)a={};
        const groups=parentKey==='settings' && key==='emptyShotGroups';
        if(groups && a===undefined)a=[];
        if(key==='nodes'||key==='connections'||(groups && [a,b,c].every(Array.isArray))){
            const identity=key==='connections'?v=>JSON.stringify([v.from,v.to,v.role]):v=>v.id;
            const maps=[a,b,c].map(list=>new Map(list.map(v=>[identity(v),v])));
            let order=[...maps[2].keys()];
            if(key==='connections'){
                for(const target of new Set(a.map(edge=>edge.to))){
                    const common=id=>maps[0].get(id)?.to===target && maps[1].has(id) && maps[2].has(id);
                    const [before,local,remote]=maps.map(map=>[...map.keys()].filter(common));
                    if(same(before,local) || same(local,remote))continue;
                    if(!same(before,remote))throw Error('引用顺序已在其他窗口修改，请刷新后核对。');
                    let index=0;order=order.map(id=>common(id)?local[index++]:id);
                }
            }
            return [...new Set([...order,...maps[1].keys()])]
                .map(id=>merge(...maps.map(m=>m.get(id)),id)).filter(Boolean);
        }
        if([a,b,c].every(v=>v && typeof v==='object' && !Array.isArray(v))){
            const result={};
            // A saved claim or terminal decision wins against another tab's stale response.
            const claim=node=>node.job?.request || node.job?.id;
            const remoteSettled=a.id && claim(a) && claim(c)!==claim(a) && (!claim(b) || claim(b)===claim(a));
            const competingSubmit=a.id && !claim(a) && claim(b) && claim(b)!==claim(c) && (claim(c) || !same(c.receipt,a.receipt));
            for(const k of new Set([...Object.keys(b),...Object.keys(c)])){
                if((remoteSettled || competingSubmit) && jobFields.includes(k)){
                    if(c[k]!==undefined)result[k]=c[k];
                    continue;
                }
                const value=merge(a[k],b[k],c[k],k,key);if(value!==undefined)result[k]=value;
            }
            return result;
        }
        throw Error('同一字段在其他窗口也已修改，请刷新后核对。');
    }
    return merge(base,local,remote,'graph');
}
// Undo and redo both pop the newest checkpoint. Older checkpoints cannot cross an unsafe step.
export function rebaseCanvasHistory(stack,previous,latest){
    if(!stack.length)return;
    const graphParts=(graph,emptyShotGroups)=>({nodes:graph.nodes,connections:graph.connections,settings:{emptyShotGroups:emptyShotGroups || []}});
    const before=graphParts(previous,previous.settings?.emptyShotGroups),after=graphParts(latest,latest.settings?.emptyShotGroups);
    const contentChanged=JSON.stringify(before)!==JSON.stringify(after);
    const viewportChanged=JSON.stringify(previous.viewport)!==JSON.stringify(latest.viewport);
    if(!contentChanged && !viewportChanged)return;
    for(let i=stack.length-1;i>=0;i--){
        const step=stack[i];
        if(viewportChanged && step.viewport)step.viewport=structuredClone(latest.viewport);
        if(!contentChanged)continue;
        try{
            const merged=reconcile(before,graphParts(step,step.emptyShotGroups),after);
            const nodes=new Set(merged.nodes.map(node=>node.id));
            if(merged.connections.some(edge=>!nodes.has(edge.from) || !nodes.has(edge.to)))throw Error('失效的引用');
            Object.assign(step,structuredClone({nodes:merged.nodes,connections:merged.connections,emptyShotGroups:merged.settings.emptyShotGroups}));
            if(step.selection){
                const groups=new Set([...step.nodes.map(n=>n.sliceGroup?.id),...step.emptyShotGroups.map(g=>g.id)]);
                if(!nodes.has(step.selection.node))step.selection.node='';
                if(!groups.has(step.selection.group))step.selection.group='';
                step.selection.members=step.selection.members.filter(id=>nodes.has(id) || groups.has(id));
            }
        }catch{
            stack.splice(0,i+1);
            break;
        }
    }
}
export function makeNode(type,x,y,title){
    return {id:crypto.randomUUID(),createdAt:Date.now(),type,x,y,title:title || kinds[type][0]+'节点',prompt:''};
}
export function isImportedMedia(n){
    return n.importedAsset===true && ['image','video','audio'].includes(n.type) && Boolean(n.url);
}
// Earlier external imports only recorded userUpload. Nodes with authoring settings or upstream
// connections keep their editor even when the currently displayed file was uploaded locally.
export function restoreImportedMedia(graph){
    const targets=new Set(graph.connections.map(edge=>edge.to));
    for(const n of graph.nodes){
        if(n.importedAsset!==undefined || !['image','video'].includes(n.type) || !n.url || n.userUpload?.url!==n.url)continue;
        if(!targets.has(n.id) && !n.prompt && n.sliceGroup?.kind!=='storyboard' && Object.keys(n).every(key=>
            ['id','type','title','x','y','url','userUpload','pixelSize','prompt','sliceGroup','roleAsset'].includes(key)))n.importedAsset=true;
    }
}
export function textSurface(n){
    if(n.type!=='text' || n.resourceType || n.reverseSource || n.audioSplit || n.prompt===authoringPresets.script)return '';
    if(n.job || n.error)return 'pending';
    return n.textMode==='write' || n.prompt?'resource':'empty';
}
const replacementHeights=new WeakMap();
const breakdownHeights=new WeakMap();
export function isBreakdownTool(n){return n.resourceType==='breakdown' && (n.breakdownTool || !n.prompt);}
export function setBreakdownHeight(n,height){
    if(!height || height===(breakdownHeights.get(n) ?? 384))return false;
    breakdownHeights.set(n,height);return true;
}
export function setReplacementHeight(n,height){
    if(height===(replacementHeights.get(n) ?? 703))return false;
    replacementHeights.set(n,height);return true;
}
export function dimensions(n){
    const layerSize=n.layerDisplaySize;
    if(n.type==='image' && layerSize?.url===n.url && Number.isFinite(layerSize?.width) && layerSize.width>0 && Number.isFinite(layerSize.height) && layerSize.height>0)
        return [layerSize.width,layerSize.height];
    if(n.effectPreset && (n.type==='image' || n.effectPreview))return [242,242];
    if(n.resourceType==='guidance')return [400,225];
    if(n.resourceType==='video-switch')return [320,replacementHeights.get(n) ?? 703];
    if(isBreakdownTool(n))return [320,breakdownHeights.get(n) ?? 384];
    const text=textSurface(n);
    if(text)return [Number.isFinite(n.nodeWidth) && n.nodeWidth>0?n.nodeWidth:350,
        text==='resource'?(Number.isFinite(n.nodeHeight) && n.nodeHeight>0?n.nodeHeight:200):350];
    if(n.type==='script' && !n.resourceType){
        if(n.scriptVersion==='legacy' && (n.shots?.length || n.job || n.error)){
            return [Number.isFinite(n.nodeWidth) && n.nodeWidth>0?n.nodeWidth:800,
                Number.isFinite(n.nodeHeight) && n.nodeHeight>0?n.nodeHeight:400];
        }
        return [350,350];
    }
    if(n.type==='audio' && n.audioSplit?.state==='done' && n.outputs?.length)return [320,146*n.outputs.length];
    if(n.type==='image' && n.sliceGroup?.kind==='storyboard'){
        const [w,h]=(n.sliceGroup.ratio || '16:9').split(':').map(Number);
        if(w>0 && h>0)return w>=h?[Math.round(350*w/h),350]:[350,Math.round(350*h/w)];
    }
    if((n.type==='image' || n.type==='audio') && n.roleAsset &&
        Number.isFinite(n.nodeWidth) && n.nodeWidth>0 && Number.isFinite(n.nodeHeight) && n.nodeHeight>0)
        return [n.nodeWidth,n.nodeHeight];
    if(!['image','video','director'].includes(n.type)) return [420,n.type==='audio'?180:240];
    if(isImportedMedia(n)){
        const size=n.pixelSize;
        if(size?.url!==n.url || !(size?.width>0 && size.height>0))return [350,350];
        const ratio=size.width/size.height;
        return ratio>=1?[Math.min(5600,Math.round(350*ratio)),350]:[350,Math.min(5600,Math.round(350/ratio))];
    }
    if(n.pixelSize?.url===n.url && n.pixelSize?.width>0 && n.pixelSize.height>0){
        const {width,height}=n.pixelSize,scale=Math.min(350/Math.min(width,height),960/Math.max(width,height));
        return [Math.max(1,Math.round(width*scale)),Math.max(1,Math.round(height*scale))];
    }
    if(n.type==='video' && !n.url && (!n.ratio || n.ratio==='auto') && n.sliceGroup?.storyboardGroupType==='video')return [622,350];
    const ratio=usesPanoramaPreset(n)?'2:1':n.ratio || (n.type==='video'?'1:1':'16:9');
    const [w,h] = ratio.split(':').map(Number);
    if(!(w>0 && h>0)) return [350,350];
    return w>=h ? [Math.round(350*w/h),350] : [350,Math.round(350*h/w)];
}
export function validateEdge(graph,source,target,role){
    if(!source || !target || source===target) throw Error('请连接两个不同的节点');
    if(graph.connections.some(e=>e.from===source && e.to===target && e.role===role)) throw Error('已有这条连线');
    if(['first_frame','last_frame'].includes(role) && graph.connections.some(e=>e.to===target && e.role===role)) throw Error('此帧已有素材');
    const seen=new Set([target]), pending=[target];
    while(pending.length){
        const id=pending.pop();
        for(const e of graph.connections.filter(e=>e.from===id)){
            if(e.to===source) throw Error('连接会形成循环');
            if(!seen.has(e.to)){seen.add(e.to);pending.push(e.to);}
        }
    }
}
export function videoImageMode(node,edges){
    const inputs=edges.filter(e=>e.to===node.id),frames=inputs.some(e=>['first_frame','last_frame'].includes(e.role));
    const refs=inputs.some(e=>e.role==='reference_image');
    if(frames && refs)return 'mixed';
    if(frames)return 'frames';
    if(refs)return 'references';
    return node.imageRefMode || 'frames';
}
export function videoInputs(graph,node,extra,extraSource){
    return (extra?[...graph.connections,extra]:graph.connections).filter(e=>e.to===node.id).map(edge=>{
        const src=edge.from===extraSource?.id?extraSource:graph.nodes?.find(v=>v.id===edge.from);
        return {kind:src?.type,role:edge.role};
    });
}
export function videoImageReferenceLimit(node){
    if(node.model==='doubao-seedance-2.5')return 30;
    return ['magi-2','seedance-2-5-flash'].includes(node.model)?10:9;
}
export function videoMediaReferenceLimit(node){
    return node.model==='doubao-seedance-2.5'?10:['seedance-2-5-flash','magi-2'].includes(node.model)?5:3;
}
export function checkVideoInputs(node,refs,submission=false){
    const newer=node.model==='doubao-seedance-2.5',flash=node.model==='seedance-2-5-flash',magi=node.model==='magi-2';
    const model=videoModels[node.model] || 'Seedance 2.0',mediaLimit=videoMediaReferenceLimit(node);
    const images=refs.filter(r=>['image','director'].includes(r.kind));
    const videos=refs.filter(r=>['video','edit'].includes(r.kind)),audios=refs.filter(r=>r.kind==='audio');
    for(const [list,limit,label] of [[images,videoImageReferenceLimit(node),'图片'],[videos,mediaLimit,'视频'],[audios,mediaLimit,'音频']]){
        if(list.length>limit)throw Error(model+' 最多支持 '+limit+' 个参考'+label+'，请先移除多余的引用');
    }
    const frames=images.some(r=>['first_frame','last_frame'].includes(r.role));
    if(submission && (magi || flash) && images.some(r=>r.role==='last_frame') && !images.some(r=>r.role==='first_frame'))throw Error('使用尾帧时必须先添加首帧');
    if(magi && frames && (videos.length || audios.length || images.some(r=>r.role==='reference_image')))throw Error('MAGI-2 的首尾帧不能与其他参考素材混用');
    if(!newer && !flash && !magi && frames && (videos.length || audios.length))throw Error('Seedance 2.0 首尾帧不能与参考音视频混用，请先切换到全能参考');
    if(submission && !newer && !flash && !magi && audios.length && !images.length && !videos.length)throw Error('Seedance 2.0 的参考音频需要同时提供图片或视频');
}
export function videoModeEdges(node,graph,mode){
    const photos=graph.connections.filter(e=>e.to===node.id && ['image','director'].includes(graph.nodes.find(n=>n.id===e.from)?.type));
    if(mode==='frames' && photos.length>2)throw Error('首尾帧最多两张，请先移除多余的图片引用');
    const first=photos.find(e=>e.role==='first_frame') || photos.find(e=>e.frameRole==='first_frame') ||
        photos.find(e=>e.role!=='last_frame' && e.frameRole!=='last_frame') || photos[0];
    const roles=new Map();
    for(const e of photos){
        let role='reference_image';
        if(mode==='image')role='first_frame';
        else if(mode==='frames')role=e===first?'first_frame':'last_frame';
        roles.set(e,role);
    }
    const connections=graph.connections.map(e=>roles.has(e)?{...e,
        ...(['first_frame','last_frame'].includes(e.role) && roles.get(e)==='reference_image'?{frameRole:e.role}:{}),role:roles.get(e)}:e);
    return connections;
}
export function frameRole(source,target,edges){
    if(['image','director'].includes(source.type) && target.type==='video'){
        const mode=videoImageMode(target,edges);
        if(mode==='mixed')throw Error('当前视频含有历史混合角色，请先选择图片引用模式');
        const used=edges.filter(e=>e.to===target.id).map(e=>e.role);
        if(mode==='references' || (used.some(r=>['audio','video'].includes(r)) && !used.some(r=>['first_frame','last_frame'].includes(r))))return 'reference_image';
        if(!used.includes('first_frame')) return 'first_frame';
        if(!used.includes('last_frame')) return 'last_frame';
        throw Error('首尾帧已就绪');
    }
    return ({image:'reference_image',director:'reference_image',edit:'video'})[source.type] || source.type;
}
export const videoGenerationModes={
    text:['文生视频','type'], omni:['全能参考','square-plus'], image:['图生视频','image'],
    frames:['首尾帧','images'], references:['图片参考','image-plus'], edit:['视频编辑','video'],
    extend:['视频续写','video']
};
export function retiredMediaReason(n){
    if(isRetiredImageTool(n))return '此图片功能已下架，已有结果仍可查看或下载。';
    if(n.toolboxAction==='enhance-video')return '视频高清已下架，可下载已有结果。';
    if(n.stemSource && n.stemEngine!=='demucs')return '云端分轨已下架，可从来源素材重新选择本地分轨。';
    if(n.type!=='video')return '';
    if(n.videoMode==='long')return '超长视频已下架，请新建视频节点并选择可用模式。';
    const op=n.videoOperation;
    if(!op || !['edit','extend'].includes(op.type))return '';
    // Older subject-edit drafts predate the explicit feature key.
    if(op.type==='edit' && (['replace','subject-remove','subject-modify','subject-replace'].includes(op.feature)
        || n.resourceType==='replace' || ['元素替换','主体消除','主体修改','主体替换'].includes(n.title)
        || (n.prompt || '').startsWith('编辑 @视频1 中的「')))return '';
    const legacyName=op.type==='edit'?'片段重拍':'智能续写';
    const legacyDefaults=!n.videoMode && n.model==='doubao-seedance-2.5' && n.resolution==='480p'
        && n.generateAudio===true && n.duration===(op.type==='edit'?-1:4);
    if(n.title!==legacyName && !legacyDefaults)return '';
    return '此专用视频工具已下架。可新建视频节点，连接原片后使用视频编辑或视频续写。';
}
const measuredVideos=new WeakMap();
export function measureVideoSource(node,url,seconds){
    if(node.url!==url || !Number.isFinite(seconds) || seconds<=0)return false;
    const old=measuredVideos.get(node);if(old?.url===url && old.seconds===seconds)return false;
    measuredVideos.set(node,{url,seconds});return true;
}
function sourceDurationIssue(node,clips,mode){
    if(!['doubao-seedance-2.5','seedance-2-5-flash'].includes(node.model) || !clips.length || !['omni','edit','extend'].includes(mode))return '';
    const values=clips.map(clip=>{const m=measuredVideos.get(clip);return m && m.url===clip.url?m.seconds:null;});
    const invalid=values.findIndex(s=>s!==null && (s<2 || s>30));
    if(invalid>=0)return '第 '+(invalid+1)+' 个参考视频需为 2–30 秒，请先裁剪或更换视频';
    if(values.reduce((sum,s)=>sum+(s || 0),0)>30.000001)return '参考视频总时长不能超过 30 秒，请裁剪或减少视频';
    if(mode==='edit' && values.every(s=>s!==null && s<4))return '视频编辑至少需要一个 4–30 秒的源视频';
    return '';
}
export function videoModeOptions(node,graph){
    const refs=orderedInputs(node,graph).map(e=>({role:e.role,preset:e.preset,source:graph.nodes.find(s=>s.id===e.from)}))
        .filter(r=>r.source && !['text','script'].includes(r.source.type));
    const hasMediaInput=refs.some(r=>r.preset!=='video-effect');
    const photos=refs.filter(r=>['image','director'].includes(r.source.type));
    const clips=refs.filter(r=>['video','edit'].includes(r.source.type));
    const clipNodes=clips.map(r=>r.source);
    const otherMedia=refs.length>photos.length;
    const needsClip=!['doubao-seedance-2.5','seedance-2-5-flash'].includes(node.model)?'当前模型不支持，请切换至 Seedance 2.5 或 Flash':
        !clips.length?'需要连接视频节点（1–'+(node.model==='doubao-seedance-2.5'?10:5)+'个）':'';
    const reasons={
        text:hasMediaInput?'已连接媒体输入，无法使用纯文生视频':'',
        omni:!refs.length?'需要连接图片、视频或音频节点':
            (!node.model || node.model==='doubao-seedance-2.0') && !photos.length && !clips.length?'此模型的音频参考还需要图片或视频':'',
        image:!photos.length?'需要连接图片节点（1个）':photos.length!==1?'当前图片数量 '+photos.length+' 个，需要 1 个':'',
        frames:!photos.length?'需要连接图片节点（1–2个）':photos.length>2?'当前图片数量 '+photos.length+' 个，需要 1–2 个':'',
        references:!photos.length?'需要连接图片节点（1–'+videoImageReferenceLimit(node)+'个）':'',
        edit:needsClip,extend:needsClip
    };
    for(const key of Object.keys(reasons)){
        if(node.videoOperation && key!==node.videoOperation.type)reasons[key]='此草稿使用所选片段，操作已固定';
        else if(!reasons[key]){
            const needed=['image','frames','references'].includes(key)?photos:refs;
            if(needed.some(r=>!r.source.url))reasons[key]='已连接的素材尚未就绪';
            else reasons[key]=sourceDurationIssue(node,clipNodes,key);
        }
    }
    const inferred=!hasMediaInput?'text':otherMedia?'omni':photos.some(r=>['first_frame','last_frame'].includes(r.role))?
        (photos.length===1?'image':photos.length===2?'frames':'omni'):'references';
    const fixed=node.videoOperation?.type;
    const selected=['edit','extend'].includes(fixed)?fixed:
        Object.hasOwn(reasons,node.videoMode) && (!reasons[node.videoMode] || sourceDurationIssue(node,clipNodes,node.videoMode))?node.videoMode:inferred;
    return {selected,reasons};
}
// The graph retains every connection. Each mode supplies only the inputs its request uses.
export function videoSubmissionEdges(node,graph){
    const {selected}=videoModeOptions(node,graph);
    const inputs=orderedInputs(node,graph);
    // After removing the first frame, single-image mode starts with the remaining still.
    const singleTail=selected==='image' && inputs.some(e=>e.role==='last_frame');
    if(node.videoOperation || !node.videoMode && !singleTail && ['doubao-seedance-2.5','seedance-2-5-flash'].includes(node.model))return inputs;
    const stills=['image','frames','references'].includes(selected),ordinary=['omni','edit','extend'].includes(selected);
    const connections=stills && (selected===node.videoMode || singleTail)?videoModeEdges(node,graph,selected):graph.connections;
    const edges=orderedInputs(node,{...graph,connections});
    return edges.flatMap(edge=>{
        const kind=graph.nodes.find(s=>s.id===edge.from)?.type;
        if(!kind || ['text','script'].includes(kind))return [edge];
        const photo=['image','director'].includes(kind);
        if(stills && !photo)return [];
        return [ordinary && photo?{...edge,role:'reference_image'}:edge];
    });
}
// Image generation consumes prompts and stills; the timeline consumes audio/video clips.
// Other authoring nodes can keep source material as context for the canvas Agent.
export function referenceEdge(graph,source,target){
    if(!source || !target)throw Error('来源或目标节点已移除');
    if(isImportedMedia(target))throw Error('素材节点只可作为来源，请连接到下游创作节点');
    if(target.job)throw Error('目标节点正在生成，完成后可更改引用');
    if(source.resourceType==='video-switch')throw Error('请从生成的视频结果连接到下游节点');
    if(target.replacementInputs)throw Error('此结果已固定生成时的素材，请在来源工具中调整');
    if(target.resourceType==='video-switch'){
        if(!source.url || ['guidance','reference'].includes(source.resourceType))throw Error('请选择有素材的视频或图片');
        const image=['image','director'].includes(source.type);
        if(!image && !['video','edit'].includes(source.type))throw Error('此工具只接受原片和参考图');
        const role=image?'reference_image':'video',inputs=graph.connections.filter(e=>e.to===target.id);
        validateEdge(graph,source.id,target.id,role);
        if(!image && inputs.some(e=>e.role==='video'))throw Error('已有原片，请使用「替换视频」');
        const limit=videoImageReferenceLimit(target);
        if(image && inputs.filter(e=>e.role==='reference_image').length>=limit)throw Error('当前模型最多支持 '+limit+' 张替换图片');
        return {from:source.id,to:target.id,role};
    }
    if(target.resourceType==='guidance')throw Error('定调素材只可作为来源');
    if(source.resourceType==='guidance'){
        if(!['image','video'].includes(target.type) || target.imageEdit || source.guidance.kind==='rhythm' && target.type!=='video')
            throw Error(source.guidance.kind==='rhythm'?'节奏需连接视频节点':'请连接图片或视频节点');
        validateEdge(graph,source.id,target.id,'guidance');return {from:source.id,to:target.id,role:'guidance'};
    }
    if(target.imageEdit?.mode==='upscale' && (!['image','director'].includes(source.type) || graph.connections.some(e=>e.to===target.id)))
        throw Error('高清节点只能引用一张图片');
    const inputs={
        image:['text','script','image','director'],
        audio:['text','script','image','director','video','edit','audio'],
        edit:['video','edit','audio']
    };
    if(inputs[target.type] && !inputs[target.type].includes(source.type))throw Error('此节点不支持该类型的引用');
    if(target.type==='image' && ['image','director'].includes(source.type) && videoInputs(graph,target).filter(r=>['image','director'].includes(r.kind)).length>=imageReferenceLimit)
        throw Error('图片生成最多支持 '+imageReferenceLimit+' 张参考图');
    if(graph.connections.some(e=>e.from===source.id && e.to===target.id))throw Error('已有这条连线');
    const role=frameRole(source,target,graph.connections);
    validateEdge(graph,source.id,target.id,role);
    const edge={from:source.id,to:target.id,role};
    if(target.type==='image' && !target.imageEdit && source.type==='image' &&
        (source.styleSource || graph.connections.some(input=>input.from===source.id && input.preset==='style')))edge.preset='style';
    if(target.type==='video'){
        const prospective={nodes:[...(graph.nodes || []),source],connections:[...graph.connections,edge]};
        checkVideoInputs(target,videoInputs({...prospective,connections:videoSubmissionEdges(target,prospective)},target));
    }
    return edge;
}
// Availability for a new canvas wire. Existing graph references retain their saved roles.
export function portEdge(graph,source,target){
    if(!source || !target)throw Error('来源或目标节点已移除');
    if(target.resourceType==='video-switch')return referenceEdge(graph,source,target);
    const sourceKind=['reference','breakdown'].includes(source.resourceType)?source.resourceType:source.type;
    const targetKind=['reference','breakdown'].includes(target.resourceType)?target.resourceType:target.type;
    const targets={
        text:['text','image','video','audio','script'], image:['text','image','video','audio','script','director'],
        video:['text','video','edit','audio','script','breakdown'], audio:['video','edit','audio'],
        edit:['text','video','audio','script'], director:[], script:[], breakdown:[]
    };
    if(targetKind==='reference' && sourceKind!=='reference' || sourceKind!=='reference' && !targets[sourceKind]?.includes(targetKind))
        throw Error('此节点不支持该类型的连接');
    if(target.type==='script' && ['video','edit'].includes(sourceKind) && target.scriptVersion!=='legacy')
        throw Error('视频参考需要连接旧版脚本');
    const legacyPixelEdit=target.pixelSize?.url && target.pixelSize.url===target.url && target.outputs?.includes(target.url) &&
        /^(?:旋转与镜像|裁剪|标注|切片 \d+-\d+)$/.test(target.title) && graph.connections.some(e=>e.to===target.id && e.role==='reference_image');
    if(target.type==='image' && (target.imageEdit || target.pixelEdit || legacyPixelEdit) && sourceKind!=='image')
        throw Error('此图片编辑节点需要连接图片');
    if(targetKind==='breakdown' && sourceKind==='video' && graph.connections.some(edge=>edge.to===target.id && graph.nodes.some(n=>n.id===edge.from && n.type==='video')))
        throw Error('逐帧拉片已连接来源视频');
    return referenceEdge(graph,source,target);
}
export function usesFrameRatio(n,graph){
    if(n.type!=='video'||!['doubao-seedance-2.5','seedance-2-5-flash'].includes(n.model))return false;
    const inputs=videoSubmissionEdges(n,graph);
    return inputs.some(e=>e.role==='first_frame'||e.role==='last_frame')
        && !inputs.some(e=>['audio','video','edit'].includes(graph.nodes.find(src=>src.id===e.from)?.type));
}
export function magiAspect(node,withFrames){
    if(withFrames && node.ratio==='21:9')return 'auto';
    if(!withFrames && (!node.ratio || node.ratio==='auto'))return '16:9';
    return node.ratio || 'auto';
}
export function orderedInputs(node,graph){
    const edges=graph.connections.filter(e=>e.to===node.id);
    if(node.type==='video'){
        const first=edges.findIndex(e=>e.role==='first_frame'),last=edges.findIndex(e=>e.role==='last_frame');
        if(last>=0 && first>last)[edges[first],edges[last]]=[edges[last],edges[first]];
    }
    return edges;
}
export const audioReferenceLimit='当前音频模型支持文字和图片参考。请移除视频或音频连线后再生成。';
export function requiredImagePresetHint(node){
    if(node.type!=='image')return '';
    const preset=imagePresetName(node);
    if(preset==='人像质感调节')return '请先连接一张已就绪的人像原图';
    if(sourceImagePresets.has(preset))return '请先连接一张已就绪的原图';
    return '';
}
export const nodeMentionPattern=/\{\{Node ([^\s{}]+)\}\}/g;
function submissionPrompt(node,refs,guide,graph){
    const media=new Map(),counts={图片:0,视频:0,音频:0},texts=new Map(),mentioned=new Set();
    for(const ref of refs){
        if(['text','script'].includes(ref.kind)){texts.set(ref.sourceId,ref);continue;}
        const label=['image','director'].includes(ref.kind)?'图片':node.type==='video'?({video:'视频',edit:'视频',audio:'音频'})[ref.kind]:null;
        if(label){const index=++counts[label];if(!media.has(ref.sourceId))media.set(ref.sourceId,'@'+label+index);}
    }
    const expand=(text,trail=[])=>text.replace(nodeMentionPattern,(_,id)=>{
        if(media.has(id))return media.get(id);
        const ref=texts.get(id);
        if(!ref){const name=graph.nodes.find(source=>source.id===id)?.title || id;throw Error('引用的素材「'+name+'」未连接或当前生成模式未使用，请重新选择素材。');}
        if(!ref.prompt?.trim())throw Error('引用的文字素材为空，请先填写内容。');
        if(trail.includes(id))throw Error('文字素材之间存在循环引用，请调整后再生成。');
        mentioned.add(id);return expand(ref.prompt,[...trail,id]);
    });
    const prompt=expand([guide,node.prompt].filter(Boolean).join('\n'));
    const inherited=[...texts.values()].filter(ref=>ref.role!=='shot').map(ref=>[ref.sourceId,expand(ref.prompt || '',[ref.sourceId])]);
    return [...inherited.filter(([id])=>!mentioned.has(id)).map(([,text])=>text),prompt].filter(Boolean).join('\n').trim();
}
export function mediaRequest(n,graph,paletteLookup){
    if(n.resourceType==='video-switch')throw Error('请在工具中点击「开始生成」，结果会添加到下游视频节点');
    if(Object.hasOwn(n,'replacementInputs')){
        const {replacementInputs:inputs,...result}=n,links=graph.connections.filter(e=>e.to===n.id);
        const tool=links.length===1 && links[0].role==='tool' && graph.nodes.find(v=>v.id===links[0].from);
        if(n.type!=='video' || tool?.resourceType!=='video-switch')throw Error('此结果与来源工具的连接已变化，请在工具中重新开始生成');
        const isEdit=n.videoOperation?.type==='edit' && n.videoOperation.feature==='replace';
        if(!(isEdit || !n.videoOperation && n.videoMode==='omni') || !['doubao-seedance-2.5','seedance-2-5-flash'].includes(n.model))
            throw Error('此结果的生成模式或模型已变化，请在来源工具中重新生成');
        if(!Array.isArray(inputs) || inputs.length<2 || inputs.some((v,i)=>!v || typeof v.id!=='string' || !v.id || typeof v.url!=='string' || !v.url || v.id===tool.id || v.id===n.id ||
            !(i?['image','director']:['video','edit']).includes(v.type)) || new Set(inputs.map(v=>v.id)).size!==inputs.length)
            throw Error('生成时保存的原片或参考图不完整，请从来源工具重新开始生成');
        if(isEdit && (n.videoOperation.sourceId!==inputs[0].id || n.videoOperation.sourceUrl!==inputs[0].url))
            throw Error('此结果保存的原片已变化，请在来源工具中重新生成');
        const snapshots=inputs.map(({id,type,url,title})=>({id,type,url,title}));
        const measured=measuredVideos.get(graph.nodes.find(v=>v.id===snapshots[0].id));
        if(measured?.url===snapshots[0].url)measuredVideos.set(snapshots[0],measured);
        return mediaRequest(result,{nodes:[result,...snapshots],connections:snapshots.map((v,i)=>({from:v.id,to:n.id,role:i?'reference_image':'video'}))},paletteLookup);
    }
    const retired=retiredMediaReason(n);if(retired)throw Error(retired);
    if(['image','video'].includes(n.type))n={...n,direction:guidanceDirection(n,graph)};
    const edges=n.type==='video'?videoSubmissionEdges(n,graph):orderedInputs(n,graph);
    const refs=edges.filter(edge=>edge.role!=='guidance' && !graph.nodes.some(node=>node.id===edge.from && node.resourceType==='reference')).map(e=>{
        const src=graph.nodes.find(v=>v.id===e.from);
        if(!src) throw Error('引用节点已移除');
        return {sourceId:src.id,url:src.url,
            role:e.role,kind:src.type,name:src.title,prompt:src.prompt,preset:e.preset};
    });
    if(n.type==='audio' && refs.some(r=>['video','edit','audio'].includes(r.kind)))throw Error(audioReferenceLimit);
    const missing=refs.find(r=>!['text','script'].includes(r.kind) && !r.url);
    if(missing) throw Error('引用尚无素材：'+missing.name);
    const guide=n.type==='image'?n.taskPreset?.instruction:'';
    let prompt=submissionPrompt(n,refs,guide,graph);
    if(n.type==='video' && n.videoCameraPresets?.length)
        prompt=prompt.replace(/【运镜：([^】\n]+)】/g,(token,name)=>n.videoCameraPresets.find(item=>motionToken(item)===token)?.prompt || name);
    if(n.type==='video'){
        const clips=refs.filter(r=>['video','edit'].includes(r.kind));
        clips.forEach((r,i)=>{if(r.preset==='video-effect')prompt+='\n参考视频 '+(i+1)+' 用作动态特效示例：'+r.name.replace(/^(特效 · |素材-特效-)/,'')+'。';});
        prompt=prompt.trim();
    }
    const pictures=refs.filter(r=>['image','director'].includes(r.kind));
    const requiredImage=requiredImagePresetHint(n);
    if(requiredImage && !pictures.some(r=>!r.preset && r.url))throw Error(requiredImage);
    if(presetRequiresPromptOrImage(n) && !n.prompt?.trim() && !pictures.some(r=>!r.preset && r.url) &&
        !refs.some(r=>r.role!=='shot' && ['text','script'].includes(r.kind) && r.prompt?.trim()))throw Error('请输入提示词或添加参考素材');
    if(!prompt && !(n.type==='audio' && pictures.length))throw Error('请先填写提示词');
    if(['image','video'].includes(n.type) && prompt.includes('@')){
        const legacyText=[...refs.filter(r=>['text','script'].includes(r.kind)).map(r=>r.prompt),guide,n.prompt].join('\n').replace(nodeMentionPattern,'');
        pictures.forEach((r,i)=>{if(r.name && legacyText.includes('@'+r.name))prompt+='\n@'+r.name+' 对应参考图 '+(i+1)+'。';});
    }
    for(const [index,ref] of pictures.entries())if(ref.preset==='style')prompt+='\n参考图 '+(index+1)+' 用于风格、材质和色调，主体以创作要求为准。';
    if(['image','video'].includes(n.type) && n.direction){
        for(const [key,label] of [['style','影视风格'],['palette','配色'],['composition','构图'],['rhythm','节奏']]){
            const name=n.direction[key];
            if(!name)continue;
            prompt+='\n'+label+'：'+name;
            const description=directions[key]?.find(card=>card.name===name)?.description;
            if(description)prompt+='\n'+description;
        }
        if(n.direction.palette){
            const colors=n.direction.paletteColors || paletteLookup?.(n.direction.palette);
            if(Array.isArray(colors) && colors.length)prompt+='\n配色色值：'+colors.join('、')+'。按这些颜色调色，保留创作要求指定的主体和光源。';
        }
        const camera=n.direction.camera || {};
        const settings=[['body','机身'],['lens','镜头'],['focal','焦距'],['aperture','光圈']]
            .filter(([key])=>camera[key]).map(([key,label])=>label+' '+camera[key]);
        if(settings.length){
            prompt+='\n相机：'+settings.join('，');
            const description=cameraPrompt(camera);
            if(description)prompt+='\n'+description;
        }
    }
    if(n.type==='audio'){
        if(pictures.length>8)throw Error('音频生成最多支持 8 张画面参考');
        if(n.audioMode==='music' && Array.isArray(n.musicStyles) && n.musicStyles.length)prompt+='\n音乐风格：'+n.musicStyles.join('、');
        const mode=n.audioMode || 'speech';
        return {prompt,mode,...(mode==='speech'?{voice:n.voice || 'alloy'}:{}),...(pictures.length?{images:pictures.map(r=>r.url)}:{}),
            ...(mode==='speech' && n.speechFormat?{speech_format:n.speechFormat}:{}),
            ...(mode==='speech' && n.speechSampleRate?{sample_rate:n.speechSampleRate}:{}),
            ...(mode==='speech' && n.speechSpeed && n.speechSpeed!==1?{speed:n.speechSpeed}:{}),
            ...(mode==='speech' && n.speechPitch?{pitch:n.speechPitch}:{}),
            ...(mode==='speech' && n.speechVolume && n.speechVolume!==1?{volume:n.speechVolume}:{})};
    }
    const images=pictures.map(({url,role,name,preset})=>({url,role:requiredImage && !preset?'source_image':role,name,kind:'image'}));
    if(['image','video'].includes(n.type))for(const mark of n.markers || []){
        if(!mark.url)continue;
        let at=images.findIndex(ref=>ref.url===mark.url);
        if((at<0 || at>=pictures.length) && mark.sourceId && pictures.some(ref=>ref.sourceId===mark.sourceId && ref.url!==mark.url))
            throw Error('标记「'+mark.label+'」对应的主图已更换。请在提示词中删除该标记，需要时在当前主图上重新标记。');
        if(at<0 && n.type==='video'){
            if(graph.connections.some(e=>e.to===n.id && graph.nodes.find(src=>src.id===e.from)?.url===mark.url))continue;
            throw Error('标记「'+mark.label+'」的参考图已移除，请重新引用或删除标记');
        }
        if(at<0){at=images.length;images.push({url:mark.url,role:'reference_image',name:'标记'+mark.id,kind:'image'});}
        prompt+='\n@标记'+mark.id+' 指参考图 '+(at+1)+' 中从左 '+mark.x+'%、从上 '+mark.y+'% 的「'+mark.label+'」。';
        const options=Array.isArray(mark.suggestions)?mark.suggestions:[];
        const sameName=options.filter(s=>s?.label===mark.label);
        if(sameName.length>1){
            const current=options[mark.selectedSuggestionIndex],box=(current?.label===mark.label?current:sameName[0]).bbox;
            if(box&&[box.x,box.y,box.width,box.height].every(Number.isFinite))
                prompt+='所选对象在原图中的边框（左、上、宽、高）为 '+[box.x,box.y,box.width,box.height].join(', ')+'。';
        }
    }
    const base={provider_id:'promo890',prompt};
    if(n.type==='video'){
        checkVideoInputs(n,refs,true);
        const {selected:mode,reasons}=videoModeOptions(n,graph);
        if(reasons[mode])throw Error(reasons[mode]);
        const selectedVideo=refs.find(r=>['video','edit'].includes(r.kind));
        const op=n.videoOperation || (['edit','extend'].includes(mode) && selectedVideo?
            {type:mode,sourceId:selectedVideo.sourceId,sourceUrl:selectedVideo.url}:null);
        if(op){
            if(!['edit','extend'].includes(op.type) || !['doubao-seedance-2.5','seedance-2-5-flash'].includes(n.model))throw Error('此视频操作需要 Seedance 2.5 或 Flash');
            const source=graph.nodes.find(s=>s.id===op.sourceId);
            if(source?.url!==op.sourceUrl || !graph.connections.some(e=>e.from===op.sourceId && e.to===n.id))throw Error('所选片段已变化，请重新创建草稿');
            const videoNumber=refs.filter(r=>['video','edit'].includes(r.kind)).findIndex(r=>r.sourceId===op.sourceId)+1;
            if(!videoNumber)throw Error('视频编辑或续写需要连接原视频');
            const instruction=op.type==='edit'?'按以下要求编辑 @视频'+videoNumber+'：':'向后续写 @视频'+videoNumber+'。';
            prompt=instruction+'\n'+prompt;
        }
        const ordinary=images.every(r=>r.role==='reference_image');
        const frames=images.some(r=>['first_frame','last_frame'].includes(r.role));
        const aspect=n.model==='magi-2'?magiAspect(n,frames):usesFrameRatio(n,graph) || !n.ratio || n.ratio==='auto'?'adaptive':n.ratio;
        const effectOnly=mode==='text' && refs.some(r=>r.preset==='video-effect');
        const explicitReference=(effectOnly || mode===n.videoMode && ['omni','references'].includes(mode)) && ['doubao-seedance-2.5','seedance-2-5-flash','magi-2'].includes(n.model);
        return {...base,prompt,model:n.model || defaultVideoModel,aspect_ratio:op?'adaptive':aspect,
            ...(op || explicitReference?{omni_reference_task_type:op?.type || 'reference'}:{}),
            duration:op?.type==='edit'?-1:Number(n.duration || 5),resolution:n.resolution || defaultVideoResolution(n.model),n:Number(n.count || 1),generate_audio:videoSound(n),images:ordinary?images.map(r=>({...r,role:''})):images,
            videos:refs.filter(r=>['video','edit'].includes(r.kind)).map(r=>r.url),audios:refs.filter(r=>r.kind==='audio').map(r=>r.url)};
    }
    const model=n.model || defaultImageModel;
    const savedDesktopVariant=desktopCanvas && /^gpt-image-2\.(?:5-(?:flare|sunburst)|6-(?:flare|sunburst)-ext)$/.test(model);
    if(!Object.hasOwn(imageModels,model) && !savedDesktopVariant)throw Error('原图片模型已下架，请先选择生成模型');
    const wide=usesWideGridPreset(n);
    if(wide && n.ratio && n.ratio!=='16:9')throw Error('此预设需要 16:9。请在生成规格中选择 16:9，或移除预设后使用原比例。');
    const ratio=usesPanoramaPreset(n)?'2:1':n.ratio || '16:9';
    return {...base,model,size:ratio,aspect_ratio:ratio,
        ...(requiredImage?{source_image_preset:imagePresetName(n)}:{}),
        resolution:model.startsWith('gpt-image-2.6-') && ratio==='auto'?'auto':n.resolution || '1K',n:Number(n.count || 1),reference_images:images};
}
