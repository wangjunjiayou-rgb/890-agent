'use strict';
importScripts(`canvas-image-adjust-pixels.js${self.location.search}`);
let preview = null;
self.onmessage = event => {
    const {id,type,parameters,width,height,buffer}=event.data;
    try {
        if(type === 'init'){
            preview={data:new Uint8ClampedArray(buffer),width,height};
            self.postMessage({id,type:'ready'}); return;
        }
        const image=type === 'export' ? {data:new Uint8ClampedArray(buffer),width,height} : preview;
        if(!image) throw new Error('图片尚未加载完成');
        if(type === 'auto'){
            self.postMessage({id,parameters:self.CanvasImageAdjustPixels.automatic(image.data,image.width,image.height)}); return;
        }
        const result=self.CanvasImageAdjustPixels.process(image.data,image.width,image.height,parameters);
        self.postMessage({id,width:image.width,height:image.height,buffer:result.buffer},[result.buffer]);
    } catch(error){ self.postMessage({id,error:error.message || '图片调整失败'}); }
};
