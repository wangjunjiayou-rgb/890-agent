(function(root) {
    'use strict';

    function isImageRef(ref) {
        const url=String(ref?.url || '').trim();
        if(!/^(https?:\/\/|\/(?!\/)|blob:|data:image\/)/i.test(url))return false;
        return String(ref?.kind || '').toLowerCase()==='image' || /^image\//i.test(ref?.mime || ref?.mime_type || '') ||
            /\.(png|jpe?g|webp|avif|gif|bmp|tiff?|svg|heic|heif)(\?|#|$)/i.test(url) || /^data:image\//i.test(url);
    }
    function nameOf(ref) {
        if(ref?.appshot)return [ref.appshot.appName,ref.appshot.windowTitle].filter(Boolean).join(' · ') || ref.name;
        if(ref?.name)return String(ref.name);
        if(/^(blob:|data:)/i.test(ref?.url || ''))return '图片';
        const tail=String(ref?.url || '').split(/[?#]/)[0].split('/').pop();
        try {return decodeURIComponent(tail || '图片');}catch(_) {return tail || '图片';}
    }
    function create(options={}) {
        const doc=options.document || root.document;
        const viewerFactory=options.viewerFactory || root.ChatArtifactViewer?.create;
        const fetcher=options.fetch || root.fetch?.bind(root),notify=options.notify || (()=>{});
        let viewer=null,sequence=0,disposed=false;
        async function readImage(ref) {
            if(options.loadBlob)return options.loadBlob(ref);
            const source=/^(blob:|data:image\/)/i.test(ref.url) ? ref.url :
                '/api/download-output?inline=1&url='+encodeURIComponent(ref.url)+'&name='+encodeURIComponent(nameOf(ref));
            const response=await fetcher(source,{credentials:'same-origin',headers:{Accept:'image/*'}});
            if(!response.ok)throw new Error('图片加载失败（'+response.status+'），请重试。');
            const blob=await response.blob();
            if(!blob.size)throw new Error('图片文件为空，请重新选择。');
            return blob;
        }
        function open(items,index=0) {
            if(disposed)return false;
            const refs=Array.isArray(items)?items:[], selected=refs[index];
            if(!isImageRef(selected)) {notify('没有可预览的图片。');return false;}
            const images=refs.map((ref,position)=>({ref,position})).filter(item=>isImageRef(item.ref)).map(({ref,position})=>({
                id:String(position),name:nameOf(ref),mime_type:/^image\//i.test(ref.mime || ref.mime_type || '') ? (ref.mime || ref.mime_type) : 'image/*',
                ref:{...ref,url:String(ref.url).trim()},source_index:position
            }));
            if(!viewer) {
                if(!viewerFactory)throw new Error('图片预览组件尚未加载。');
                viewer=viewerFactory({document:doc,notify,loadBlob:(_collection,artifact)=>readImage(artifact.ref),
                    ...(options.download?{download:(_collection,artifact)=>options.download(artifact.ref)}:{})});
            }
            return viewer.open('attachments-'+(++sequence),images,images.findIndex(item=>item.source_index===index));
        }
        function bindThumbnail(node,getItems,index=0) {
            node.tabIndex=0;node.setAttribute('role','button');
            node.setAttribute('aria-label','放大预览：'+nameOf(getItems()?.[index]));
            const activate=event=>{event.preventDefault();event.stopPropagation();return open(getItems(),index);};
            const keyboard=event=>{
                if(!event.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey && (event.key==='Enter' || event.key===' '))activate(event);
            };
            node.addEventListener('click',activate);node.addEventListener('keydown',keyboard);
            return ()=>{node.removeEventListener('click',activate);node.removeEventListener('keydown',keyboard);};
        }
        function close() {viewer?.close();}
        function dispose() {disposed=true;viewer?.dispose();viewer=null;}
        return {open,close,dispose,bindThumbnail};
    }
    const exported={create,isImageRef,nameOf};
    if(typeof module!=='undefined' && module.exports)module.exports=exported;
    root.ChatAttachmentGallery=exported;
})(typeof window!=='undefined'?window:globalThis);
