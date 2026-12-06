// Read the native event synchronously. Its DataTransfer is cleared after dispatch.
export function eventClipboard(data){
    const files=Array.from(data?.files || []);
    if(!files.length)for(const item of data?.items || []){
        const file=item.kind==='file' && item.getAsFile();
        if(file)files.push(file);
    }
    return {files,text:data?.getData('text/plain') || ''};
}

export async function readCanvasClipboard(clipboard){
    if(!clipboard?.read){
        return {files:[],text:await clipboard?.readText?.() || ''};
    }
    const items=await clipboard.read(),files=[];
    for(const item of items){
        const type=item.types.find(t=>/^(image|video|audio)\//.test(t));
        if(!type)continue;
        const blob=await item.getType(type);
        if(blob instanceof File){files.push(blob);continue;}
        const subtype=type.split('/')[1].split('+')[0];
        const ext=({'video/quicktime':'mov','video/x-msvideo':'avi','video/x-matroska':'mkv','audio/mpeg':'mp3','audio/mp4':'m4a'})[type] || subtype;
        const label=({image:'粘贴图片',video:'粘贴视频',audio:'粘贴音频'})[type.split('/')[0]];
        files.push(new File([blob],label+'-'+(files.length+1)+'.'+ext,{type}));
    }
    const plain=!files.length && items.find(item=>item.types.includes('text/plain'));
    const text=plain && await plain.getType('text/plain');
    return {files,text:text?await text.text():''};
}

const nodeCache='smart-canvas.copied-nodes-v1';

export function rememberCanvasNodes(clip,source){
    try{
        const value=JSON.stringify({version:1,source,clip,expiresAt:Date.now()+3*24*60*60*1000});
        if(value.length<=4500000)localStorage.setItem(nodeCache,value);
        else localStorage.removeItem(nodeCache);
    }catch{/* The in-page copy remains usable if browser storage is full or unavailable. */}
}

export function recallCanvasNodes(token,destination){
    try{
        const raw=localStorage.getItem(nodeCache);if(!raw)return null;
        const saved=JSON.parse(raw),clip=saved?.clip;
        if(saved?.version!==1 || !Number.isFinite(saved.expiresAt) || saved.expiresAt<Date.now()){
            localStorage.removeItem(nodeCache);return null;
        }
        if(clip?.token!==token || !Array.isArray(clip.nodes) || !(clip.nodes.length || clip.emptyGroups?.length) || !Array.isArray(clip.edges) || !Array.isArray(clip.groups))return null;
        if(saved.source!==destination){
            const ids=new Set(clip.nodes.map(n=>n.id));
            clip.edges=clip.edges.filter(e=>ids.has(e.from) && ids.has(e.to));clip.keepReferences=false;
        }
        return clip;
    }catch{return null;}
}

// Most browsers allow the native copy command during the original click/keypress.
// The async API also covers hosts where the synchronous command is unavailable.
export async function writeNodeToken(value){
    let handled=false;
    const copy=e=>{
        if(!e.clipboardData)return;
        e.clipboardData.setData('text/plain',value);
        e.preventDefault();handled=true;
    };
    document.addEventListener('copy',copy);
    try{if(document.execCommand?.('copy') && handled)return;}
    catch{/* The clipboard API below may still be available. */}
    finally{document.removeEventListener('copy',copy);}
    await navigator.clipboard.writeText(value);
}

export async function copyCanvasImage(url){
    if(!navigator.clipboard?.write || typeof ClipboardItem==='undefined')throw Error('当前浏览器无法复制图片，可以下载原图');
    async function png(){
        const img=new Image();img.crossOrigin='anonymous';img.src=url;await img.decode();
        const canvas=document.createElement('canvas');canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;
        canvas.getContext('2d').drawImage(img,0,0);
        return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error('图片转换失败')),'image/png'));
    }
    await navigator.clipboard.write([new ClipboardItem({'image/png':png()})]);
}
