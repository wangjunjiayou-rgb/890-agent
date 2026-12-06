const cloudTypes={splat:'Splat',ksplat:'KSplat',spz:'Spz',ply:'Ply'};
const meshTypes=['glb','gltf','obj','fbx','stl','dae'];
export const propFileTypes=[...meshTypes,...Object.keys(cloudTypes)].map(x=>'.'+x).join(',');
const sizeLimit=50*1024*1024;
const extension=file=>file.name.split('.').pop().toLowerCase();
const splats=()=>import('/static/vendor/gaussian-splats-3d/0.4.7/gaussian-splats-3d.module.js');

async function meshFile(main,files){
    // Assimp omits joints with no direct vertex weights from the exported skin.
    // Keep the original joint names for articulated ancestors such as the pelvis.
    let colladaJoints;
    if(extension(main)==='dae'){
        const xml=new DOMParser().parseFromString(await main.text(),'application/xml');
        colladaJoints=new Map();
        for(const node of xml.getElementsByTagNameNS('*','node')){
            if(node.getAttribute('type')!=='JOINT')continue;
            const id=node.getAttribute('id'),name=node.getAttribute('sid') || node.getAttribute('name') || id;
            if(name)colladaJoints.set(id || name,name);
        }
    }
    const worker=new Worker('/static/js/smart-canvas-model-convert.js?v=155868593be2');
    try{
        const bytes=await new Promise((resolve,reject)=>{
            worker.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data.output);
            worker.onerror=()=>reject(Error('无法加载道具转换组件'));
            worker.postMessage({main,files,colladaJoints});
        });
        return new File([bytes],main.name.replace(/\.[^.]+$/,'.glb'),{type:'model/gltf-binary'});
    }finally{worker.terminate();}
}

export async function prepareProp(files){
    const roots=files.filter(f=>meshTypes.includes(extension(f)) || extension(f) in cloudTypes);
    if(roots.length!==1)throw Error('请选择一个模型，可同时选中它的材质、贴图和缓冲文件。');
    if(files.reduce((sum,file)=>sum+file.size,0)>sizeLimit)throw Error('模型和依赖文件合计不能超过 50 MiB');
    const main=roots[0],type=extension(main);
    const companions=files.filter(f=>f!==main);
    if(type==='ksplat' || (type==='glb' && !companions.length))return main;
    if(new Set(companions.map(f=>f.name.toLowerCase())).size!==companions.length)
        throw Error('依赖文件有重名，请确认材质和贴图名称后再导入。');
    if(meshTypes.includes(type))return meshFile(main,companions);
    if(type==='ply'){
        const header=await main.slice(0,16384).text();
        if(!/property\s+\w+\s+(?:scale_0|packed_scale)\b/.test(header))return meshFile(main,companions);
    }
    if(type==='splat' && (!main.size || main.size%32))throw Error('SPLAT 点记录长度无效');
    const library=await splats(),loader=library[cloudTypes[type]+'Loader'];
    const buffer=await loader.loadFromFileData(await main.arrayBuffer(),1,1,true,type==='splat'?undefined:2);
    if(!buffer.getSplatCount())throw Error('点云中没有可显示的数据');
    return new File([buffer.bufferData],main.name.replace(/\.[^.]+$/,'.ksplat'),{type:'application/octet-stream'});
}

export async function gaussianScene(bytes,renderer,camera){
    const {DropInViewer,SceneFormat}=await splats();
    const viewer=new DropInViewer({sharedMemoryForWorkers:false,gpuAcceleratedSort:false,sphericalHarmonicsDegree:2});
    const url=URL.createObjectURL(new Blob([bytes]));
    try{
        viewer.viewer.updateForDropInMode(renderer,camera);
        await viewer.addSplatScene(url,{format:SceneFormat.KSplat,showLoadingUI:false});
        const bounds=viewer.splatMesh.computeBoundingBox(true);
        if(bounds.isEmpty())throw Error('点云中没有可显示的数据');
        viewer.userData.disposeCloud=()=>viewer.dispose();
        return {scene:viewer,bounds};
    }catch(error){await viewer.dispose();throw error;}
    finally{URL.revokeObjectURL(url);}
}
