(function(root) {
    'use strict';
    function create({api,available,getContext,onChange=()=>{}}) {
        let value=null,valueScope=null,generation=0,saving=false;
        const context=()=>getContext?{...getContext()}:null;
        const current=before=>!getContext || !!before && before.owner===getContext()?.owner && before.api===getContext()?.api;
        function apply(next) {
            valueScope=context();
            if(JSON.stringify(value)===JSON.stringify(next))return;
            value=next;onChange(value);
        }
        async function load() {
            if(saving)return false;
            const request=++generation,scope=context();
            if(value && !current(valueScope))apply(null);
            if(!available()){apply(null);return false;}
            try {
                const next=await api.call('/sidebar/order');
                if(request!==generation || !current(scope))return false;
                apply(next);return true;
            } catch(_) {return false;}
        }
        async function save(patch) {
            if(saving)throw new Error('排序正在保存，请稍后重试。');
            if(value && !current(valueScope))apply(null);
            if(!available() || !value)throw new Error('排序信息尚未加载，请稍后重试。');
            if(patch.revision!==value.revision)throw new Error('排序已发生变化，请重新操作。');
            const scope=context();generation++;saving=true;
            let failure;
            try {const next=await api.call('/sidebar/order',{method:'PATCH',body:patch});if(current(scope))apply(next);}
            catch(error) {failure=error;}
            finally {saving=false;}
            if(!current(scope)){apply(null);return null;}
            if(failure) {
                // A lost response may already be committed; refresh once, never replay the write.
                await load();throw failure;
            }
            return value;
        }
        return {load,save,get:()=>value};
    }
    const api={create};if(typeof module!=='undefined' && module.exports)module.exports=api;else root.ChatSidebarOrder=api;
})(typeof window!=='undefined'?window:globalThis);
