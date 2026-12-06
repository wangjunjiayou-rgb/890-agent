(function(root) {
    'use strict';
    const limits = {attachments:20, files:1000, directories:1000, fileBytes:50*1024*1024, totalBytes:200*1024*1024};
    const local=(zh,en)=>root.StudioI18n?.lang?.()==='en'?en:zh;
    const limitMessage=(count=limits.attachments)=>local(`最多添加 ${count} 个附件，文件夹计为一个附件。请移除一些附件后重试。`,`You can add up to ${count} attachments. Each folder counts as one. Remove an attachment and try again.`);
    const hasFiles = transfer => Boolean(transfer?.files?.length || [...(transfer?.items || [])].some(item=>item.kind==='file') || [...(transfer?.types || [])].includes('Files'));
    function fromFiles(files) {
        return [...(files || [])].map(file=>({file,path:file.webkitRelativePath || file.name}));
    }
    function capture(transfer) {
        // Browser drag data becomes unavailable after the event; capture every handle now.
        const items=[...(transfer?.items || [])].filter(item=>item.kind==='file');
        if(!items.length) return fromFiles(transfer?.files);
        return items.map(item=>{
            let entry=null, handle=null;
            try {entry=item.webkitGetAsEntry?.();} catch(_) {}
            if(!entry) try {handle=item.getAsFileSystemHandle?.().then(value=>({value}),error=>({error}));} catch(_) {}
            return {entry,handle,file:item.getAsFile?.()};
        });
    }
    const rootCount = items => new Set(items.map((item,index)=>item.path ? item.path.split('/')[0] : index)).size;
    const isCurrent = (upload, conversation) => !upload.discarded && (upload.conversation === conversation
        || Boolean(upload.conversation?.id && upload.conversation.id === conversation?.id));
    async function collect(items, options={}) {
        const cap={...limits,...options}, files=[], directories=[], seen=new Set();let total=0;
        if(rootCount(items)>cap.attachments) throw new Error(limitMessage(cap.attachments));
        function unique(path) {
            const key=path.toLocaleLowerCase();
            if(seen.has(key)) throw new Error(local(`附件路径重复：${path}。请分次添加同名文件或文件夹。`,`Duplicate attachment path: ${path}. Add files or folders with the same name separately.`));
            seen.add(key);
        }
        function directory(path) {
            if(directories.includes(path)) return;
            unique(path);directories.push(path);
            if(directories.length>cap.directories) throw new Error(local(`一次最多添加 ${cap.directories} 个文件夹。`,`You can add up to ${cap.directories} folders at a time.`));
        }
        function add(file,path) {
            if(!file) throw new Error(local('无法读取拖入的文件，请重新拖入或点击“文件和文件夹”选择。','Could not read the dropped file. Drop it again or choose Files and folders.'));
            if(file.size>cap.fileBytes) throw new Error(local(`“${path}”超过单个文件 50 MB 的限制。`,`“${path}” exceeds the 50 MB limit per file.`));
            total+=file.size;
            if(total>cap.totalBytes) throw new Error(local('这批附件超过 200 MB，请分批添加。','These attachments exceed 200 MB. Add them in smaller batches.'));
            if(files.length>=cap.files) throw new Error(local(`一次最多添加 ${cap.files} 个文件，请分批添加。`,`You can add up to ${cap.files} files at a time. Add them in smaller batches.`));
            const parts=path.split('/');for(let i=1;i<parts.length;i++) directory(parts.slice(0,i).join('/'));
            unique(path);files.push({file,path});
        }
        async function entry(node,path) {
            if(node.isDirectory) {
                directory(path);const reader=node.createReader();
                for(;;) {
                    const batch=await new Promise((resolve,reject)=>reader.readEntries(resolve,reject));
                    if(!batch.length) break;
                    for(const child of batch) await entry(child,path+'/'+child.name);
                }
            } else if(node.isFile) add(await new Promise((resolve,reject)=>node.file(resolve,reject)),path);
            else throw new Error(local('无法读取此附件，请重新选择。','Could not read the attachment. Choose it again.'));
        }
        async function handle(node,path) {
            if(node.kind==='directory') {
                directory(path);
                for await(const child of node.values()) await handle(child,path+'/'+child.name);
            } else add(await node.getFile(),path);
        }
        for(const item of items) {
            if(item.entry) await entry(item.entry,item.entry.name);
            else if(item.handle) {
                const result=await item.handle;
                if(result.value) await handle(result.value,result.value.name);
                else if(item.file) add(item.file,item.path || item.file.name);
                else throw result.error || new Error(local('无法读取拖入的文件夹，请重新选择。','Could not read the dropped folder. Choose it again.'));
            } else add(item.file,item.path || item.file?.name);
        }
        return {files,directories,count:rootCount(items),bytes:total};
    }
    function formData(batch,appshot) {
        const form=new root.FormData();
        form.append('manifest',JSON.stringify({files:batch.files.map(({path})=>({path})),directories:batch.directories,...(appshot?{appshot}:{})}));
        for(const {file} of batch.files) form.append('files',file,file.name);
        return form;
    }
    function errorMessage(error) {
        if(error?.name==='NotReadableError' || error?.name==='NotFoundError') return local('无法读取附件。文件可能已移动、被占用，或尚未从 OneDrive 下载到本机。请下载后重新添加。','Could not read the attachment. Check that it is available locally and try adding it again.');
        if(error instanceof TypeError || /\b(?:Failed to fetch|NetworkError|Load failed)\b/i.test(error?.message || '')) return local('附件上传未完成，无法连接本地服务。请确认服务仍在运行后重试；当前消息已保留。','Could not reach the local service to upload the attachment. Your message is saved. Check the service and try again.');
        return error?.message || local('附件上传失败，请重新添加。','Upload failed. Try adding the attachment again.');
    }
    const api={limits,limitMessage,hasFiles,fromFiles,capture,rootCount,isCurrent,collect,formData,errorMessage};
    if(typeof module!=='undefined' && module.exports) module.exports=api;
    root.ChatAttachmentTransfer=api;
})(typeof window!=='undefined' ? window : globalThis);
