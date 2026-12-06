// A classic worker lets the offline MediaPipe WASM loader use importScripts.
const vendor='/static/vendor/mediapipe-vision/0.10.21/';
let detectors,faceDetector,skinSegmenter;

async function createDetectors(){
    const {FaceLandmarker,PoseLandmarker}=await import(vendor+'vision_bundle.mjs');
    const wasm={wasmLoaderPath:vendor+'vision_wasm_nosimd_internal.js',wasmBinaryPath:vendor+'vision_wasm_nosimd_internal.wasm'};
    const options=name=>({baseOptions:{modelAssetPath:vendor+name,delegate:'CPU'},runningMode:'IMAGE'});
    // The two task loaders share the worker's Emscripten factory.
    const face=await FaceLandmarker.createFromOptions(wasm,{...options('face_landmarker.task'),numFaces:4});
    const body=await PoseLandmarker.createFromOptions(wasm,options('pose_landmarker_lite.task'));
    return {face,body};
}

async function detectFaces(image){
    const {FaceLandmarker}=await import(vendor+'vision_bundle.mjs');
    faceDetector??=FaceLandmarker.createFromOptions(
        {wasmLoaderPath:vendor+'vision_wasm_nosimd_internal.js',wasmBinaryPath:vendor+'vision_wasm_nosimd_internal.wasm'},
        {baseOptions:{modelAssetPath:vendor+'face_landmarker.task',delegate:'CPU'},runningMode:'IMAGE',numFaces:8}
    );
    return (await faceDetector).detect(image).faceLandmarks.map(points=>points.map(p=>[p.x,p.y]));
}

// The portrait view uses the whole source as its crop. Similar distances leave the subject ambiguous.
function primaryFace(faces){
    const candidates=[];
    for(const points of faces){
        const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
        const left=Math.min(...xs),right=Math.max(...xs),top=Math.min(...ys),bottom=Math.max(...ys);
        const area=(right-left)*(bottom-top);
        const visible=Math.max(0,Math.min(1,right)-Math.max(0,left))*Math.max(0,Math.min(1,bottom)-Math.max(0,top));
        if(area>0 && visible>=.8*area)candidates.push({points,distance:Math.hypot((left+right-1)/2,(top+bottom-1)/2)});
    }
    candidates.sort((a,b)=>a.distance-b.distance);
    if(candidates.length>1 && candidates[1].distance-candidates[0].distance<.1)return;
    return candidates[0]?.points;
}

// The segmenter labels eyeglass rims as accessories and clear lenses as face skin.
// Exclude a lens only when the rim actually encloses its iris.
function coverClearLenses(labels,w,h,eyes){
    if(!eyes)return;
    const centers=eyes.map(([x,y])=>[Math.round(x*w),Math.round(y*h)]);
    const radius=Math.ceil(.70*Math.hypot(centers[1][0]-centers[0][0],centers[1][1]-centers[0][1]));
    for(const [cx,cy] of centers){
        if(cx<0||cy<0||cx>=w||cy>=h||labels[cy*w+cx]===5||!radius)continue;
        const left=Math.max(0,cx-radius),right=Math.min(w-1,cx+radius),top=Math.max(0,cy-radius),bottom=Math.min(h-1,cy+radius);
        const stride=right-left+1,seen=new Uint8Array(stride*(bottom-top+1)),pixels=[cy*w+cx];
        seen[(cy-top)*stride+cx-left]=1;
        let enclosed=true;
        for(let cursor=0;cursor<pixels.length;cursor++){
            const p=pixels[cursor],x=p%w,y=Math.floor(p/w);
            if(x===left||x===right||y===top||y===bottom){enclosed=false;break;}
            for(const next of [p-1,p+1,p-w,p+w]){
                const at=(Math.floor(next/w)-top)*stride+next%w-left;
                if(!seen[at]&&labels[next]!==5){seen[at]=1;pixels.push(next);}
            }
        }
        if(enclosed)for(const p of pixels)labels[p]=5;
    }
}

async function skinOccluders(image,eyes){
    const {ImageSegmenter}=await import(vendor+'vision_bundle.mjs');
    skinSegmenter??=ImageSegmenter.createFromOptions(
        {wasmLoaderPath:vendor+'vision_wasm_nosimd_internal.js',wasmBinaryPath:vendor+'vision_wasm_nosimd_internal.wasm'},
        {baseOptions:{modelAssetPath:vendor+'selfie_multiclass_256x256.tflite',delegate:'CPU'},runningMode:'IMAGE',
            outputCategoryMask:true,outputConfidenceMasks:false}
    );
    const result=(await skinSegmenter).segment(image);
    try{
        const mask=result.categoryMask;
        const labels=mask.getAsUint8Array().slice();
        coverClearLenses(labels,mask.width,mask.height,eyes);
        return {labels,w:mask.width,h:mask.height};
    }finally{result.close();}
}

onmessage=async({data:{id,image,facesOnly,skinOnly,eyes}})=>{
    try{
        if(skinOnly){
            const occluders=await skinOccluders(image,eyes);
            postMessage({id,occluders},[occluders.labels.buffer]);return;
        }
        if(facesOnly){postMessage({id,faces:await detectFaces(image)});return;}
        const {face,body}=await (detectors??=createDetectors());
        const bodyPoints=body.detect(image).landmarks[0];
        const faces=face.detect(image).faceLandmarks;
        let facePoints=primaryFace(faces);
        if(!faces.length && bodyPoints?.[0].visibility>.6){
            const [nose,left,right]=[0,2,5].map(i=>bodyPoints[i]);
            const size=Math.max(48,Math.abs(left.x-right.x)*image.width*6);
            const x=nose.x*image.width-size/2,y=nose.y*image.height-size*.52;
            const crop=new OffscreenCanvas(256,256);
            crop.getContext('2d').drawImage(image,x,y,size,size,0,0,256,256);
            const local=face.detect(crop).faceLandmarks[0];
            if(local)facePoints=local.map(p=>({x:(x+p.x*size)/image.width,y:(y+p.y*size)/image.height}));
        }
        postMessage({id,face:facePoints?.map(p=>[p.x,p.y]),body:bodyPoints?.map(p=>[p.x,p.y,p.visibility])});
    }catch{
        postMessage(skinOnly?{id,occluders:null}:{id});
    }finally{image.close();}
};
