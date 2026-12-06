import {scriptReferenceSources} from './smart-canvas-script.js';

const shotColumns=[
    ['shot_number','镜号'],['duration_seconds','时长'],['plot_description','画面描述'],
    ['video_reference','视频参考图'],['shot_size','景别'],['lighting_and_atmosphere','光影氛围'],
    ['audio_effects','音效'],['dialogue','对白'],['image_generation_prompt','分镜提示词'],['video_motion_prompt','视频提示词']
];

function csvCell(value){
    const text=String(value ?? '');
    return /[,"\r\n]/.test(text)?'"'+text.replaceAll('"','""')+'"':text;
}

export function scriptCsv(script,graph){
    if(!script.shots?.length)return '';
    const sources=scriptReferenceSources(script,graph),byId=new Map(sources.map(source=>[source.id,source]));
    const definitions=script.scriptAssets || [],byAsset=new Map(definitions.map(asset=>[asset.id,asset]));
    const inherited=sources.filter(source=>source.linked).map(source=>({id:source.id,role:'角色'}));
    const imageLink=url=>url?.startsWith('/')?new URL(url,document.baseURI).href:url || '';
    const label=([field,fallback])=>script.shotColumns?.find(column=>column.field===field)?.label ?? fallback;
    const rows=script.shots.map((description,i)=>{
        const detail=script.shotFields?.[i] || {};
        const characters=(detail.assetRefs ?? inherited).filter(ref=>ref.role==='角色').map(ref=>{
            const source=byId.get(ref.id),asset=byAsset.get(ref.id),profile=ref.roleAsset || source?.roleAsset;
            return [asset?.name || profile?.character || source?.title || '',asset?.description || profile?.description || '',imageLink(source?.url || asset?.thumbnailUrl)];
        });
        return {description,detail,characters};
    });
    const roleCount=Math.max(...rows.map(row=>row.characters.length));
    const records=[[...shotColumns.slice(0,3).map(label),...Array.from({length:roleCount},(_,i)=>['角色'+(i+1),'角色描述'+(i+1),'角色图'+(i+1)]).flat(),...shotColumns.slice(3).map(label)]];
    rows.forEach(({description,detail,characters},index)=>{
        const fields=Array.from({length:roleCount},(_,i)=>characters[i] || ['','','']).flat();
        records.push([index+1,detail.duration ?? 5,description,...fields,detail.videoReference?.referenceFrameImage,
            detail.size,detail.lighting,detail.sound,detail.dialogue,detail.finalPrompt,detail.motionPrompt]);
    });
    records.push([],['类型','名称','图片','描述提示词']);
    for(const role of ['角色','场景','道具']){
        for(const asset of definitions.filter(a=>a.role===role && a.name)){
            records.push([role,asset.name,imageLink(asset.thumbnailUrl || byId.get(asset.id)?.url),asset.description]);
        }
    }
    return '\uFEFF'+records.map(row=>row.map(csvCell).join(',')).join('\n');
}

export function downloadScriptCsv(script,graph){
    const csv=scriptCsv(script,graph);
    if(!csv)return;
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8;'}));
    link.download=((script.title || '脚本').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').trim() || 'file')+'.csv';
    try{link.click();}finally{URL.revokeObjectURL(link.href);}
}
