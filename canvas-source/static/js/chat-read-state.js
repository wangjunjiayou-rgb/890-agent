(function(root){
    'use strict';
    function apply(record,update) {
        if(record?.id!==update?.id || !Number.isSafeInteger(update.read_state_revision) ||
            Number.isSafeInteger(record.read_state_revision) && record.read_state_revision>update.read_state_revision)return false;
        record.unread=update.unread===true;record.read_state_revision=update.read_state_revision;return true;
    }
    function create({request,isVisible,onChange=()=>{}}) {
        const pending=new Set();
        async function markRead(conversation) {
            const id=conversation?.id,revision=conversation?.read_state_revision,key=id+':'+revision;
            if(!id || conversation.unread!==true || !Number.isSafeInteger(revision) || !isVisible(id) || pending.has(key))return false;
            pending.add(key);
            try {
                const update=await request(id,{unread:false,read_state_revision:revision});
                if(update?.id!==id || update.unread!==false || !Number.isSafeInteger(update.read_state_revision))return false;
                onChange(update);return true;
            } catch(_) {return false;} // Leave newer or unavailable state unread until the next successful open.
            finally {pending.delete(key);}
        }
        return {markRead};
    }
    const api={create,apply};if(typeof module!=='undefined' && module.exports)module.exports=api;else root.ChatReadState=api;
})(typeof window!=='undefined'?window:globalThis);
