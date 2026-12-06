(function(root){
    'use strict';
    function normalizedRoot(path){
        if(typeof path!=='string')return '';
        return /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(path)?path.replaceAll('\\','/').replace(/\/+$/,'').toLowerCase():path;
    }
    function create({context,inspect,open,changed,notify}){
        let state=null,opening=null;
        function sync(recheck=false){
            const target=context();
            if(state?.key!==target?.key){
                state?.controller?.abort();
                state=target?{key:target.key,available:false,checked:false}:null;
            }
            const record=state;
            if(!record)return Promise.resolve(false);
            if(record.pending)return record.pending;
            if(!recheck&&record.checked)return Promise.resolve(record.available);
            const controller=record.controller=new AbortController();
            const current=()=>state===record&&context()?.key===record.key;
            record.pending=(async()=>{
                let available=false;
                try{
                    const result=await inspect(target,controller.signal);
                    available=result?.repository===true&&normalizedRoot(result.root)===normalizedRoot(target.path);
                }catch(_){}
                if(!current())return false;
                record.checked=true;record.available=available;changed();
                return available;
            })().finally(()=>{record.pending=null;});
            return record.pending;
        }
        function available(){return Boolean(state?.available&&state.key===context()?.key);}
        function invoke(){
            if(!available())return false;
            const record=state,target=context();
            if(opening===record)return true;
            opening=record;
            const current=()=>state===record&&context()?.key===target.key;
            void sync(true).then(async ok=>{if(ok&&current())await open(target,current);}).catch(error=>{if(current())notify?.(error.message);}).finally(()=>{if(opening===record)opening=null;});
            return true;
        }
        return {available,sync,invoke};
    }
    const api={create};root.ChatReviewCommand=api;
    if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof window==='undefined'?globalThis:window);

