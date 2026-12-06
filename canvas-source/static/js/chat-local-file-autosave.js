(function(root){
    'use strict';
    function create({authorityKey,read,initialContent,sendSave,isCurrent,onChange=()=>{},onDraft=()=>{},kind='text',requiresApplied=true,timers={set:(fn,ms)=>setTimeout(fn,ms),clear:id=>clearTimeout(id)}}){
        if(typeof authorityKey!=='string'||!authorityKey||!read||typeof read.content!=='string'||typeof read.revision!=='string'||typeof sendSave!=='function'||typeof isCurrent!=='function'||!['text','markdown'].includes(kind))throw new TypeError('Invalid local file controller input');
        if(initialContent!==undefined&&typeof initialContent!=='string')throw new TypeError('Invalid restored file content');
        let base={...read},content=initialContent??read.content,phase=read.diskReadFailed?'stale':read.readOnly?(content!==read.content?'stale':'readonly'):content!==read.content?'dirty':'clean',saveTimer=null,draftTimer=null,drain=null,flight=null,paused=false,retired=false,error='',draftError='',unresolved=false,lastResult=null,reconciliation=null;
        const draftDelay=kind==='markdown'?500:550,dirty=()=>base.diskReadFailed===true||content!==base.content;
        const blocked=()=>['unknown','conflict','stale','error'].includes(phase);
        const state=()=>({authorityKey,content,baseContent:base.content,revision:base.revision,encoding:base.encoding,readOnly:Boolean(base.readOnly),dirty:dirty(),phase,saving:Boolean(drain||flight),error,draftError,unresolved,lastResult,reconciliation});
        function current(){if(!retired&&!isCurrent()){retired=true;paused=true;phase='stale';clearSave();}return !retired;}
        const emit=()=>{if(current())onChange(state());};
        function clearSave(){if(saveTimer!==null)timers.clear(saveTimer);saveTimer=null;}
        function flushDraft(){
            if(draftTimer!==null)timers.clear(draftTimer);draftTimer=null;
            if(!current())return false;
            const value=dirty()||unresolved||phase==='conflict'?{authorityKey,content,baseContent:base.content,revision:base.revision,encoding:base.encoding,unresolved}:null;
            try{onDraft(value,{authorityKey});draftError='';}catch(failure){draftError=failure?.message||'Draft could not be stored';}
            return !draftError;
        }
        function schedule(){clearSave();if(current()&&!paused&&!base.readOnly&&dirty()&&!blocked())saveTimer=timers.set(()=>{saveTimer=null;save({automatic:true});},3000);}
        function edit(value){
            if(!current()||base.readOnly||typeof value!=='string')return false;
            if(value===content)return true;content=value;
            if(!blocked())phase=flight?'saving':dirty()?'dirty':'clean';
            if(draftTimer!==null)timers.clear(draftTimer);
            draftTimer=timers.set(()=>{draftTimer=null;flushDraft();emit();},draftDelay);
            schedule();emit();return true;
        }
        async function saveOne(){
            const submitted=content,captured=base;
            const request=Object.freeze({authorityKey,content:submitted,revision:captured.revision,encoding:captured.encoding});
            phase='saving';error='';reconciliation=null;
            const skipped=Symbol();
            const work=Promise.resolve().then(()=>current()?sendSave(request):skipped).then(result=>{
                if(result===skipped){lastResult=Object.freeze({confirmed:true,applied:false,reason:'stale-before-send'});return false;}
                if((result?.applied===true||!requiresApplied&&result?.applied===undefined)&&(!requiresApplied||typeof result?.scope_current==='boolean')&&typeof result?.revision==='string'&&result.revision&&result.content===submitted){
                    lastResult=Object.freeze({confirmed:true,applied:result.applied===true?true:null,revision:result.revision});unresolved=false;
                    if(!current())return false;
                    base={...captured,content:submitted,revision:result.revision};
                    phase=result.scope_current===false?'stale':dirty()?'dirty':'clean';return result.scope_current!==false;
                }
                if(result?.applied===false){
                    lastResult=Object.freeze({confirmed:true,applied:false});unresolved=false;
                    phase=!current()||result.scope_current===false?'stale':'error';
                    error=result.message||'Save was not applied';return false;
                }
                phase=current()?'unknown':'stale';unresolved=true;lastResult=Object.freeze({confirmed:false,applied:null});error='Save outcome is unknown';return false;
            }).catch(failure=>{
                phase=current()?'unknown':'stale';unresolved=true;lastResult=Object.freeze({confirmed:false,applied:null});error=failure?.message||'Save outcome is unknown';return false;
            }).finally(()=>{if(flight===work)flight=null;flushDraft();emit();});
            flight=work;emit();return work;
        }
        function save({automatic=false,retry=false}={}){
            if(drain)return drain;
            if(!current()||base.readOnly||automatic&&paused||blocked()&&!(phase==='error'&&retry&&!automatic))return Promise.resolve(false);
            clearSave();
            const work=Promise.resolve().then(async()=>{
                while(dirty()){
                    if(!current()||automatic&&paused)return false;
                    if(!await saveOne())return false;
                }
                return current()&&!['unknown','conflict','stale'].includes(phase);
            }).finally(()=>{if(drain===work)drain=null;clearSave();emit();});
            drain=work;emit();return work;
        }
        function reconcile(disk,choice){
            // A fresh authorized read is supplied by the caller. It is not an outcome receipt.
            if(!current()||drain||flight||disk?.authorityKey!==authorityKey||typeof disk.content!=='string'||typeof disk.revision!=='string'||!['local','disk','compare'].includes(choice))return false;
            if(unresolved){
                if(choice!=='compare')return false;
                reconciliation=Object.freeze({revision:disk.revision,content:disk.content,matchesDraft:disk.content===content,choice:'compare',settled:false});
                phase='unknown';error='Disk was observed, but the earlier write may still complete';emit();return true;
            }
            if(choice==='compare'&&disk.content!==content&&disk.content!==base.content){phase='conflict';clearSave();flushDraft();emit();return true;}
            base={...disk};if(choice==='disk')content=disk.content;
            phase=base.readOnly?(dirty()?'stale':'readonly'):dirty()?'dirty':'clean';error='';
            unresolved=false;reconciliation=Object.freeze({revision:disk.revision,matchesDraft:disk.content===content,choice});
            flushDraft();schedule();emit();return true;
        }
        function canLeave(){return !dirty()&&!drain&&!flight&&!unresolved&&phase!=='conflict';}
        async function prepare(){flushDraft();if(blocked())return canLeave();await save();flushDraft();return canLeave();}
        function pause(value=true){paused=Boolean(value);clearSave();flushDraft();if(!paused)schedule();emit();}
        function invalidate(){retired=true;paused=true;clearSave();phase='stale';flushDraft();emit();}
        function discard(){
            // Caller must obtain an explicit discard gesture. Accepted writes are never cancelled here.
            if(drain||flight)return false;const wasUnknown=unresolved;content=base.content;clearSave();unresolved=false;error='';reconciliation=Object.freeze({choice:'discard'});phase=retired?'stale':base.readOnly?'readonly':'clean';flushDraft();if(wasUnknown){retired=true;paused=true;phase='stale';}emit();return true;
        }
        schedule();return Object.freeze({state,edit,save,prepare,reconcile,canLeave,pause,invalidate,discard,flushDraft});
    }
    const api=Object.freeze({create});if(typeof module==='object'&&module.exports)module.exports=api;else root.ChatLocalFileAutosave=api;
})(typeof window!=='undefined'?window:globalThis);
