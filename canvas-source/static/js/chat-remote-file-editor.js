(function(root){
    'use strict';
    function createState({read,draft=null,save,refresh,onChange=()=>{},onDraft=()=>{},timers={set:(fn,ms)=>setTimeout(fn,ms),clear:id=>clearTimeout(id)}}){
        let base={...read},content=draft?.content??read.content,phase='clean',disk=null,promise=null,retired=false,paused=false,autosave=null,snapshot=null,error='',lastSubmission=null,readSerial=0,reading=false,readPromise=null,unknownHistory=false;
        unknownHistory=draft?.unknownHistory===true;
        if(draft&&draft.baseContent!==read.content&&content!==read.content){phase='conflict';disk=read;}else if(content!==read.content)phase='dirty';
        if(!read.editable)phase=content===read.content?'readonly':phase;
        if(unknownHistory)error=content===read.content?'当前磁盘已是此内容；旧保存请求的结果仍未知。':'旧保存请求的结果仍未知；本地修改已保留，请核对磁盘内容。';
        const dirty=()=>content!==base.content;
        const state=()=>({content,baseContent:base.content,revision:base.revision,file_token:base.file_token,encoding:base.encoding,size:base.size,readOnly:!base.editable,dirty:dirty(),phase,disk:disk?{content:disk.content,revision:disk.revision,readOnly:!disk.editable}:null,saving:Boolean(promise)||reading,error,unknownHistory});
        function emit(){onChange(state());}
        function clearSave(){if(autosave!==null)timers.clear(autosave);autosave=null;}
        function flushDraft(){if(snapshot!==null)timers.clear(snapshot);snapshot=null;onDraft(dirty()||phase==='conflict'||phase==='unknown'?{content,baseContent:base.content,encoding:base.encoding,unknownHistory}:null);}
        function schedule(){clearSave();if(!retired&&!paused&&dirty()&&base.editable&&base.editor_token&&!['conflict','unknown','stale'].includes(phase))autosave=timers.set(()=>{autosave=null;saveUntilClean();},3000);}
        function edit(value){if(retired||!base.editable||phase==='conflict'||typeof value!=='string')return false;if(value===content)return true;content=value;error='';if(!['unknown','stale'].includes(phase))phase=dirty()?'dirty':'clean';if(snapshot!==null)timers.clear(snapshot);snapshot=timers.set(flushDraft,500);schedule();emit();return true;}
        function readCurrent(){const ticket=++readSerial,captured=base;reading=true;clearSave();emit();const work=Promise.resolve().then(async()=>{try{const latest=await refresh();if(retired||ticket!==readSerial||base!==captured)return false;clearSave();if(latest.content===content){base=latest;phase=latest.editable?'clean':'readonly';disk=null;}else if(latest.content===base.content){base=latest;phase=latest.editable?'dirty':'stale';disk=null;}else{disk=latest;phase='conflict';}error='';flushDraft();return phase!=='conflict';}finally{if(ticket===readSerial)reading=false;if(readPromise===work)readPromise=null;emit();}});readPromise=work;return work;}
        async function saveOnce(){
            clearSave();if(retired||reading||['conflict','unknown','stale'].includes(phase))return false;if(!dirty())return true;if(!base.editable||!base.editor_token)return false;
            if(promise)return promise;
            const submitted=content,captured=base;let knownNotWritten=false;lastSubmission={content:submitted,base:captured};
            const work=Promise.resolve().then(()=>save({content:submitted,revision:captured.revision,editor_token:captured.editor_token})).then(async result=>{
                if(result?.outcome==='saved'&&result.applied===true){base={...captured,...result,content:submitted,editable:result.scope_current===true&&Boolean(result.editor_token)};disk=null;if(retired||!base.editable)phase='stale';else phase=dirty()?'dirty':'clean';error=result.durability==='unconfirmed'?'文件已写入，但持久化确认未完成。':'';return !retired&&base.editable;}
                if(retired)return false;
                knownNotWritten=result?.applied===false;
                if(result?.outcome==='conflict'&&result.applied===false||result?.outcome==='not_applied'&&result.applied===false&&result.refresh_required){await readCurrent();return !dirty()&&phase==='clean';}
                if(result?.outcome==='not_applied'&&result.applied===false){phase=result.scope_current===false?'stale':'error';error=result.message||'保存未完成，修改仍保留。请检查连接后重试。';return false;}
                phase='unknown';unknownHistory=true;error='尚不能确认是否已写入。请先检查保存结果，不会自动重复写入。';return false;
            }).catch(failure=>{if(!retired){phase=knownNotWritten?'error':'unknown';if(!knownNotWritten)unknownHistory=true;error=failure?.message||'尚不能确认保存结果。';}return false;}).finally(()=>{if(promise===work)promise=null;flushDraft();emit();});
            promise=work;phase='saving';emit();return work;
        }
        async function saveUntilClean(){if(promise&&!await promise)return false;if(readPromise){try{await readPromise;}catch(_){return false;}}let ok=await saveOnce();while(ok&&dirty()&&!retired&&!paused)ok=await saveOnce();return ok&&!dirty();}
        function resolve(choice){if(phase!=='conflict'||!disk||!['local','disk'].includes(choice))return false;const latest=disk;disk=null;base=latest;if(choice==='disk')content=latest.content;phase=dirty()?(base.editable?'dirty':'stale'):(base.editable?'clean':'readonly');flushDraft();emit();if(choice==='local')schedule();return true;}
        async function recover(receipt){if(promise||retired)return false;if(phase==='unknown'){if(!receipt||!['saved','not_applied','conflict'].includes(receipt.outcome)){error='保存结果仍未确认，请稍后再次检查。';emit();return false;}if(receipt.outcome==='saved'&&receipt.applied===true&&lastSubmission)base={...lastSubmission.base,content:lastSubmission.content};}return readCurrent();}
        async function compareDisk(){if(promise||retired)return false;const unknown=phase==='unknown';await readCurrent();if(unknown){unknownHistory=true;error=dirty()?'旧保存请求的结果仍未知；当前磁盘与本地修改不同。':'当前磁盘已是此内容；旧保存请求的结果仍未知。';emit();}return true;}
        function pause(value=true){paused=value;clearSave();flushDraft();}
        function retire(){retired=true;paused=true;readSerial++;reading=false;clearSave();phase='stale';flushDraft();emit();}
        function discard(){content=base.content;disk=null;error='';phase=base.editable?'clean':'readonly';clearSave();flushDraft();emit();}
        return {state,editorGrant:()=>base.editable?base.editor_token:null,edit,saveUntilClean,refresh:readCurrent,recover,compareDisk,resolve,pause,retire,discard,flushDraft};
    }
    function mount({container,state,path,onEdit,onSave,onLink,onUpdate=()=>{},rich=false,location={},cached=null}){
        const lib=root.WorkspaceLibraries;if(!lib?.EditorView||!lib?.EditorState)throw new Error('文件编辑器尚未加载，请稍后重试。');
        const markdown=/\.(md|markdown)$/i.test(path),extension=markdown?lib.markdown?.({base:lib.markdownLanguage,completeHTMLTags:false,extensions:root.ChatFileMarkdownMath.syntax()}):/\.(js|jsx|ts|tsx|json)$/i.test(path)?lib.javascript?.():/\.py$/i.test(path)?lib.python?.():/\.(html|htm)$/i.test(path)?lib.html?.():/\.css$/i.test(path)?lib.css?.():[];
        let readonly=state.readOnly||['conflict','stale'].includes(state.phase),richMode=Boolean(rich&&markdown&&root.ChatFileMarkdownEditor);
        const reuse=cached?.state&&cached.richCompartment&&cached.selectionEditCompartment&&cached.state.sliceDoc()===state.content,compartment=reuse?cached.compartment:new lib.Compartment(),richCompartment=reuse?cached.richCompartment:new lib.Compartment(),selectionEditCompartment=reuse?cached.selectionEditCompartment:new lib.Compartment(),readOnlyExtension=[lib.EditorState.readOnly.of(readonly),lib.EditorView.editable.of(!readonly)],richExtension=()=>root.ChatFileMarkdownEditor.extensions({lib,onLink});
        const view=new lib.EditorView({parent:container,state:reuse?cached.state:lib.EditorState.create({doc:state.content,extensions:[lib.basicSetup,extension||[],root.ChatArtifactNotebookViewer?.syntaxTheme?.(lib)||[],lib.EditorState.lineSeparator.of(state.content.includes('\r\n')?'\r\n':'\n'),compartment.of(readOnlyExtension),selectionEditCompartment.of([]),richCompartment.of(richMode?richExtension():[]),lib.EditorView.theme({'&':{height:'100%',backgroundColor:'var(--chat-panel)',color:'var(--chat-text)'},'.cm-scroller':{overflow:'auto',fontFamily:'var(--font-code-family,Consolas,monospace)',fontSize:'var(--font-code-size,12px)',lineHeight:'round(nearest, calc(var(--font-code-size,12px) * 1.8), 1px)'},'.cm-content':{padding:'12px 0'},'.cm-gutters':{backgroundColor:'var(--chat-panel)',color:'var(--chat-muted)',borderRight:'1px solid var(--chat-line)'},'.cm-cursor':{borderLeftColor:'var(--chat-text)'},'.cm-activeLine,.cm-activeLineGutter':{backgroundColor:'var(--chat-soft)'}}),lib.EditorView.updateListener.of(update=>{if(update.docChanged)onEdit(update.state.sliceDoc());onUpdate(update);})]})});
        if(reuse)view.dispatch({effects:[compartment.reconfigure(readOnlyExtension),richCompartment.reconfigure(richMode?richExtension():[])]});
        const keydown=event=>{if((event.ctrlKey||event.metaKey)&&!event.altKey&&event.key.toLowerCase()==='s'){event.preventDefault();event.stopPropagation();onSave();}};container.addEventListener('keydown',keydown,true);
        if(location.line!=null){const line=view.state.doc.line(Math.min(view.state.doc.lines,Math.max(1,location.line))),anchor=Math.min(line.to,line.from+Math.max(0,(location.column||1)-1));view.dispatch({selection:{anchor},effects:lib.EditorView.scrollIntoView(anchor,{y:'center'})});}
        else if(cached?.scrollTop!=null)view.scrollDOM.scrollTop=cached.scrollTop;
        return {view,selectionEditCompartment,setContent(value){if(view.state.sliceDoc()!==value)view.dispatch({changes:{from:0,to:view.state.doc.length,insert:value}});},get readonly(){return readonly;},get rich(){return richMode;},setReadOnly(value){value=Boolean(value);if(value===readonly)return;readonly=value;view.dispatch({effects:compartment.reconfigure([lib.EditorState.readOnly.of(value),lib.EditorView.editable.of(!value)])});},setRich(value){value=Boolean(value&&markdown&&root.ChatFileMarkdownEditor);if(value===richMode)return;richMode=value;view.dispatch({effects:richCompartment.reconfigure(value?richExtension():[])});},snapshot:()=>({state:view.state,compartment,richCompartment,selectionEditCompartment,readonly,scrollTop:view.scrollDOM.scrollTop}),dispose(){container.removeEventListener('keydown',keydown,true);view.destroy();}};
    }
    const api={createState,mount};if(typeof module==='object'&&module.exports)module.exports=api;else root.ChatRemoteFileEditor=api;
})(typeof window!=='undefined'?window:globalThis);
