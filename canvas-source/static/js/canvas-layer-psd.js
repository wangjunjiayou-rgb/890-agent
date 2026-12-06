(function(root){
    'use strict';
    const inWorker=typeof document==='undefined' && typeof root.importScripts==='function';
    const scriptUrl=inWorker ? root.location.href : document.currentScript?.src || new URL('/static/js/canvas-layer-psd.js',root.location.href).href;
    const vendorUrl=new URL('../vendor/js/ag-psd-31.0.2.js',scriptUrl).href;
    const maxPixels=32*1024*1024;
    const maxTotalPixels=96*1024*1024;
    let libraryPromise;
    function normalize(input){
        if(!input || input.schemaVersion!==1 || !Number.isInteger(input.width) || !Number.isInteger(input.height)
            || input.width<1 || input.height<1 || input.width>30000 || input.height>30000
            || input.width*input.height>maxPixels){
            throw new Error('图层文档尺寸无效，请重新拆分图片后导出');
        }
        if(!Array.isArray(input.layers) || !input.layers.length || input.layers.length>32){
            throw new Error('PSD 需要 1–32 个图层，请检查图层后重试');
        }
        let pixels=input.width*input.height;
        const layers=input.layers.map((layer,index) => {
            if(!layer || !Number.isFinite(layer.width) || !Number.isFinite(layer.height)
                || layer.width<1 || layer.height<1 || layer.width>30000 || layer.height>30000
                || !Number.isFinite(layer.left) || !Number.isFinite(layer.top)
                || Math.abs(layer.left)>30000 || Math.abs(layer.top)>30000
                || !Number.isFinite(layer.opacity) || layer.opacity<0 || layer.opacity>1
                || !Number.isFinite(layer.zIndex) || typeof layer.visible!=='boolean'){
                throw new Error(`第 ${index+1} 个图层的位置、尺寸或透明度无效，请调整后重试`);
            }
            let url;
            try { url=new URL(layer.url,root.location.href); } catch(_){}
            if(typeof layer.url!=='string' || !layer.url || !url || url.origin!==root.location.origin || !/^https?:$/.test(url.protocol)){
                throw new Error(`第 ${index+1} 个图层素材地址无效，请重新载入素材后导出`);
            }
            const width=Math.round(layer.width),height=Math.round(layer.height);
            if(width*height>maxPixels) throw new Error(`图层“${layer.name || index+1}”尺寸过大，请缩小图层后导出`);
            pixels+=width*height;
            return {name:String(layer.name || `图层 ${index+1}`),url:url.href,width,height,
                left:Math.round(layer.left),top:Math.round(layer.top),zIndex:layer.zIndex,visible:layer.visible,
                opacity:Math.round(layer.opacity*255)/255};
        });
        if(pixels>maxTotalPixels) throw new Error('图层像素总量过大，请缩小图层尺寸或减少图层后导出');
        return {width:input.width,height:input.height,layers:layers.sort((a,b) => a.zIndex-b.zIndex)};
    }
    function loadLibrary(){
        if(root.agPsd) return Promise.resolve(root.agPsd);
        if(!libraryPromise){
            libraryPromise=new Promise((resolve,reject) => {
                if(inWorker){
                    try { root.importScripts(vendorUrl); resolve(root.agPsd); }
                    catch(_) { reject(new Error('PSD 导出组件加载失败，请刷新页面后重试')); }
                    return;
                }
                const script=document.createElement('script');
                script.src=vendorUrl;
                script.onload=() => root.agPsd ? resolve(root.agPsd) : reject(new Error('PSD 导出组件不可用，请刷新页面后重试'));
                script.onerror=() => { script.remove(); reject(new Error('PSD 导出组件加载失败，请刷新页面后重试')); };
                document.head.appendChild(script);
            }).catch(error => { libraryPromise=undefined; throw error; });
        }
        return libraryPromise;
    }
    function canvas(width,height){
        let value;
        if(typeof root.OffscreenCanvas==='function') value=new root.OffscreenCanvas(width,height);
        else { value=document.createElement('canvas'); value.width=width; value.height=height; }
        const context=value.getContext('2d',{willReadFrequently:true});
        if(!context) throw new Error('浏览器无法创建导出画布，请关闭其他图片页面后重试');
        return {value,context};
    }
    async function decode(layer){
        try {
            const response=await root.fetch(layer.url,{credentials:'same-origin'});
            if(!response.ok) throw new Error('http');
            const blob=await response.blob();
            if(typeof root.createImageBitmap==='function') return await root.createImageBitmap(blob);
            return await new Promise((resolve,reject) => {
                const image=new root.Image(),url=URL.createObjectURL(blob);
                image.onload=() => { URL.revokeObjectURL(url); resolve(image); };
                image.onerror=() => { URL.revokeObjectURL(url); reject(new Error('image')); };
                image.src=url;
            });
        } catch(_) { throw new Error(`无法读取图层“${layer.name}”，请确认素材存在后重新导出`); }
    }
    async function write(doc){
        const library=await loadLibrary(),composite=canvas(doc.width,doc.height),children=[];
        try {
            for(const layer of doc.layers){
                const bitmap=await decode(layer);
                let raster;
                try {
                    if(!bitmap.width || !bitmap.height || bitmap.width*bitmap.height>maxPixels){
                        throw new Error(`图层“${layer.name}”原图尺寸过大或无效，请更换素材后导出`);
                    }
                    raster=canvas(layer.width,layer.height);
                    raster.context.drawImage(bitmap,0,0,layer.width,layer.height);
                    children.push({name:layer.name,left:layer.left,top:layer.top,hidden:!layer.visible,
                        opacity:layer.opacity,imageData:raster.context.getImageData(0,0,layer.width,layer.height)});
                    if(layer.visible && layer.opacity>0){
                        composite.context.globalAlpha=layer.opacity;
                        composite.context.drawImage(raster.value,layer.left,layer.top);
                    }
                } finally {
                    bitmap.close?.();
                    if(raster){ raster.value.width=1; raster.value.height=1; }
                }
            }
            const data=library.writePsdUint8Array({width:doc.width,height:doc.height,children:children.reverse(),
                imageData:composite.context.getImageData(0,0,doc.width,doc.height)},{generateThumbnail:false});
            if(data.length<26 || data[0]!==56 || data[1]!==66 || data[2]!==80 || data[3]!==83){
                throw new Error('PSD 文件生成失败，请重新导出');
            }
            return new Blob([data],{type:'image/vnd.adobe.photoshop'});
        } catch(error){
            throw new Error(`PSD 导出失败：${error.message || '浏览器内存不足'}。请检查素材或减少图层后重试`);
        } finally { composite.value.width=1; composite.value.height=1; }
    }
    if(inWorker){
        root.onmessage=async event => {
            try { root.postMessage({blob:await write(normalize(event.data))}); }
            catch(error){ root.postMessage({error:error.message || 'PSD 导出失败，请减少图层后重试'}); }
        };
        return;
    }
    root.CanvasLayerPsd={async createBlob(input){
        const doc=normalize(input);
        if(typeof root.Worker==='function' && typeof root.OffscreenCanvas==='function' && typeof root.createImageBitmap==='function'){
            return new Promise((resolve,reject) => {
                const worker=new root.Worker(scriptUrl);
                const finish=() => worker.terminate();
                worker.onmessage=({data}) => {
                    finish();
                    if(data.error) reject(new Error(data.error));
                    else if(data.blob instanceof Blob) resolve(data.blob);
                    else reject(new Error('PSD 导出结果无效，请重新导出'));
                };
                worker.onerror=() => { finish(); reject(new Error('PSD 导出组件运行失败，请刷新页面后重试')); };
                worker.postMessage({...doc,schemaVersion:1});
            });
        }
        return write(doc);
    }};
})(typeof self!=='undefined' ? self : globalThis);
