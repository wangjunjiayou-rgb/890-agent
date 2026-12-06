(function(root){
    'use strict';
    function create({context,storage=()=>root.sessionStorage,notify=()=>{},nonce=()=>root.crypto.randomUUID()}) {
        let warned=false,loadingScope=null,confirmed=null;const loading=new Map();
        const object=value=>value && typeof value==='object' && !Array.isArray(value);
        function identity(){const value=context();return value?.owned===true && ['owner','clientId','pageId'].every(key=>typeof value[key]==='string' && value[key])?JSON.stringify([value.owner,value.clientId,value.pageId]):null;}
        function key(scope){return '890-chat-composer-pending:'+scope;}
        function failed(){if(!warned){warned=true;notify('当前标签页无法暂存输入草稿，请等待页面保存完成或复制输入内容后再刷新。');}}
        function parse(raw,scope){
            if(!raw)return null;
            const value=JSON.parse(raw);
            if(value.version!==1 || value.scope!==scope || typeof value.id!=='string' || typeof value.complete!=='boolean' || !object(value.composers))throw new Error('Invalid composer recovery');
            return value;
        }
        function capture(composers,{partial=false}={}){
            const scope=identity();if(!scope)return null;
            const name=key(scope);let previous=null,snapshot=null,complete=false;
            try {
                previous=storage().getItem(name);
                const before=parse(previous,scope),value=JSON.parse(JSON.stringify(composers));
                if(!object(value))throw new Error('Invalid composers');
                const merged=partial?{...(before?.composers || {}),...value}:value;
                complete=!partial || before?.complete===true;snapshot=JSON.stringify(merged);
                if(!previous && complete && confirmed?.scope===scope && confirmed.snapshot===snapshot)return {scope,name,raw:null,snapshot,complete};
                let raw=previous;
                if(!before || before.complete!==complete || JSON.stringify(before.composers)!==snapshot) {
                    raw=JSON.stringify({version:1,scope,id:nonce(),complete,composers:merged});
                    storage().setItem(name,raw);
                }
                warned=false;return {scope,name,raw,snapshot,complete};
            } catch(_){failed();return {scope,name,raw:previous,snapshot,complete};}
        }
        function restore(saved){
            const scope=identity(),baseline=object(saved)?saved:{};if(!scope)return baseline;
            if(object(saved))confirmed={scope,snapshot:JSON.stringify(saved)};
            try {
                const pending=parse(storage().getItem(key(scope)),scope);
                return {...(pending?.complete?{}:baseline),...(pending?.composers || {}),...(scope===loadingScope?Object.fromEntries(loading):{})};
            } catch(_){failed();return {...baseline,...(scope===loadingScope?Object.fromEntries(loading):{})};}
        }
        function remember(conversation,previous,current,composers,ready){
            const scope=identity();if(scope!==loadingScope){loading.clear();loadingScope=scope;}if(!scope)return;
            if(ready){loading.clear();capture(composers);return;}
            try {
                const empty=key=>key==='text'?'':key==='pasted_text'?{version:1,items:[]}:[];
                if(['text','pasted_text','annotations','review_comments','refs','local_refs'].some(key=>JSON.stringify(previous?.[key]??empty(key))!==JSON.stringify(current?.[key]??empty(key))))
                    loading.set(conversation,JSON.parse(JSON.stringify(current)));
                if(loading.size)capture(Object.fromEntries(loading),{partial:true});
            }catch(_){failed();}
        }
        function acknowledge(receipt){
            if(!receipt || receipt.scope!==identity() || receipt.name!==key(receipt.scope))return false;
            try {
                if(receipt.complete && receipt.snapshot!==null)confirmed={scope:receipt.scope,snapshot:receipt.snapshot};
                if(storage().getItem(receipt.name)!==receipt.raw)return false;
                storage().removeItem(receipt.name);warned=false;return true;
            } catch(_){failed();return false;}
        }
        return {capture,restore,remember,acknowledge};
    }
    const api={create};if(typeof module!=='undefined' && module.exports)module.exports=api;root.ChatComposerRecovery=api;
})(typeof window!=='undefined'?window:globalThis);
