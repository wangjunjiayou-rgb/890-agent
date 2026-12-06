// A dedicated worker owns the converter heap for the duration of one import.
const assimpRoot='/static/vendor/assimpjs/0.0.10/';
const align4=value=>Math.ceil(value/4)*4;

function companion(uri,files){
    const path=decodeURIComponent(uri).replaceAll('\\','/');
    const name=path.split('/').pop();
    const file=files.find(file=>file.name.toLowerCase()===name.toLowerCase());
    if(!file)throw Error('缺少模型依赖文件：'+name+'。请与模型一起选择后再导入。');
    return file;
}

function dataUri(file){
    const bytes=new FileReaderSync().readAsDataURL(file);
    if(file.type)return bytes;
    const ext=file.name.split('.').pop().toLowerCase();
    const mime={bin:'application/octet-stream',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp'}[ext];
    return mime?bytes.replace(/^data:[^;,]*/, 'data:'+mime):bytes;
}

function pack(document,binary,files){
    for(const resource of [...(document.buffers||[]),...(document.images||[])]){
        if(resource.uri && !resource.uri.startsWith('data:'))resource.uri=dataUri(companion(resource.uri,files));
    }
    const json=new TextEncoder().encode(JSON.stringify(document)),size=align4(json.length);
    const output=new Uint8Array(20+size+(binary?.byteLength||0)),view=new DataView(output.buffer);
    view.setUint32(0,0x46546c67,true);view.setUint32(4,2,true);view.setUint32(8,output.byteLength,true);
    view.setUint32(12,size,true);view.setUint32(16,0x4e4f534a,true);
    output.fill(32,20,20+size);output.set(json,20);if(binary)output.set(binary,20+size);
    return output.buffer;
}

function embedGlb(bytes,files,colladaJoints){
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    if(bytes.length<20 || view.getUint32(0,true)!==0x46546c67 || view.getUint32(4,true)!==2
        || view.getUint32(8,true)!==bytes.length || view.getUint32(16,true)!==0x4e4f534a)
        throw Error('GLB 文件头无效');
    const jsonEnd=20+view.getUint32(12,true);
    if(jsonEnd>bytes.length)throw Error('GLB 数据不完整');
    const document=JSON.parse(new TextDecoder().decode(bytes.subarray(20,jsonEnd)));
    if(colladaJoints?.size)for(const node of document.nodes || []){
        const joint=colladaJoints.get(node.name);
        if(joint)node.extras={...node.extras,colladaJointName:joint};
    }
    return pack(document,bytes.subarray(jsonEnd),files);
}

self.onmessage=async({data:{main,files,colladaJoints}})=>{
    try{
        let output;
        if(main.name.toLowerCase().endsWith('.glb')){
            output=embedGlb(new Uint8Array(await main.arrayBuffer()),files);
        }else if(main.name.toLowerCase().endsWith('.gltf')){
            output=pack(JSON.parse(await main.text()),null,files);
        }else{
            if(main.name.toLowerCase().endsWith('.obj')){
                const text=await main.text();
                for(const line of text.matchAll(/^\s*mtllib[ \t]+([^\r\n#]+)/gm))companion(line[1].trim(),files);
            }
            importScripts(assimpRoot+'assimpjs.js');
            const converter=await assimpjs({locateFile:name=>assimpRoot+name}),inputs=new converter.FileList();
            let result;
            try{
                for(const entry of [main,...files])inputs.AddFile(entry.name,new Uint8Array(await entry.arrayBuffer()));
                result=converter.ConvertFileList(inputs,'glb2');
                if(!result.IsSuccess() || !result.FileCount())throw Error('无法转换该模型，请检查模型和材质文件。');
                output=embedGlb(result.GetFile(0).GetContent(),files,colladaJoints);
            }finally{result?.delete();inputs.delete();}
        }
        self.postMessage({output},[output]);
    }catch(error){self.postMessage({error:error.message||'模型解析失败'});}
};
