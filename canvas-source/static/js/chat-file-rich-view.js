(function(root) {
    'use strict';
    const prefix='890-file-rich-view-v1:';
    function identity(context) {
        if(!context || typeof context.owner!=='string' || !context.owner || context.owner.length>200 ||
            !['chat','draft'].includes(context.kind) || typeof context.id!=='string' || !context.id || context.id.length>500)
            throw new Error('文件视图的聊天身份无效。');
        return prefix+JSON.stringify([context.owner,context.kind,context.id]);
    }
    function eligible(file,location={}) {
        return Boolean(file && !file.scopeExpired && !file.scopeUnverified && !(file.target && /\.html?$/i.test(file.path || '')) && /\.(?:html?|md|markdown)$/i.test(file.path || file.name || '') &&
            location.line==null && location.endLine==null && location.column==null);
    }
    function create(options={}) {
        const listeners=new Map(),events=options.events || root;
        const storage=()=>Object.hasOwn(options,'storage')?options.storage:root.localStorage;
        function read(key) {
            try {const value=JSON.parse(storage()?.getItem(key) || 'null');return value?.version===1 && typeof value.enabled==='boolean'?value.enabled:true;}
            catch(_){return true;}
        }
        function enabled(context){return read(identity(context));}
        function publish(key){for(const listener of listeners.get(key) || [])listener(read(key));}
        function set(context,value) {
            if(typeof value!=='boolean')throw new Error('文件视图设置无效。');
            const key=identity(context),store=storage();
            if(!store)throw new Error('当前页面无法保存文件视图设置。');
            store.setItem(key,JSON.stringify({version:1,enabled:value}));publish(key);return value;
        }
        function changed(event) {
            if(event.key===null){for(const key of listeners.keys())publish(key);}
            else if(typeof event.key==='string' && listeners.has(event.key))publish(event.key);
        }
        events.addEventListener?.('storage',changed);
        function subscribe(context,listener) {
            const key=identity(context);if(typeof listener!=='function')throw new Error('文件视图监听无效。');
            if(!listeners.has(key))listeners.set(key,new Set());listeners.get(key).add(listener);
            return ()=>{const group=listeners.get(key);group?.delete(listener);if(!group?.size)listeners.delete(key);};
        }
        return {enabled,set,subscribe,shouldPreview:(context,file,location)=>eligible(file,location)&&enabled(context),
            dispose(){listeners.clear();events.removeEventListener?.('storage',changed);}};
    }
    const api={create,eligible};if(typeof module==='object' && module.exports)module.exports=api;root.ChatFileRichView=api;
})(typeof window==='undefined'?globalThis:window);
