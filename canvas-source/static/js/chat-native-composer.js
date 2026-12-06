(function(root){
    'use strict';
    function create({textarea,getContext,listSkills,searchFiles,verifyResource,onInput=()=>{},onKeyDown=()=>{},notify=()=>{}}){
        const doc=textarea.ownerDocument,win=doc.defaultView||root,input=doc.createElement('div'),pasteListeners=new Set();
        const id=textarea.id;let placeholder=textarea.placeholder||'',editor,context,key,disabled=Boolean(textarea.disabled),readOnly=Boolean(textarea.readOnly),destroyed=false,imeGuard=false,imeTimer;
        textarea.id=id+'Legacy';textarea.hidden=true;textarea.setAttribute('aria-hidden','true');input.id=id;textarea.parentNode.insertBefore(input,textarea);
        const current=()=>!destroyed&&key===JSON.stringify(getContext())&&Boolean(context?.ownerId);
        const changed=()=>{if(current()){textarea.value=editor.getDraftText();onInput();}};
        const keydown=event=>{if(current()&&!editor.isComposing&&!imeGuard&&!event.isComposing&&event.keyCode!==229)onKeyDown(event);};
        function mount(value){
            input.removeEventListener('keydown',keydown);editor?.destroy();context=JSON.parse(JSON.stringify(getContext()||{}));key=JSON.stringify(context);
            editor=root.ChatReviewSuggestions.createEditor({document:doc,element:input,value,maxLength:Infinity,textLinks:true,hydrateSkillMetadata:true,inlinePlacement:true,trailingCaret:true,triggers:['$'],cancelOnEscape:false,
                disabled:disabled||!context.ownerId,readOnly,getContext:()=>getContext(),isCurrent:current,listSkills,searchFiles,verifyResource,shouldSubmit:()=>false,
                beforePaste:event=>{if(event.clipboardData?.files?.length||Array.from(event.clipboardData?.items||[]).some(item=>item.kind==='file')){event.preventDefault();return;}for(const listener of pasteListeners){listener(event);if(event.defaultPrevented)break;}},onChange:changed,onDraftChange:changed,
                onTransaction:()=>{if(current())input.dispatchEvent(new win.Event('chat-composer-change'));},
                onCompositionEnd:()=>{imeGuard=true;win.clearTimeout(imeTimer);imeTimer=win.setTimeout(()=>imeGuard=false,0);},notify});
            input.className+=' chat-native-composer';input.setAttribute('aria-label','消息');input.setAttribute('data-placeholder',placeholder);input.addEventListener('keydown',keydown);
        }
        function sync(){
            if(destroyed)return;
            const next=getContext()||{};if(JSON.stringify(next)===key)return;
            const sameDraft=next.ownerId===context?.ownerId&&next.navigationKey===context?.navigationKey&&(next.conversationId===context?.conversationId||!context?.conversationId);
            const text=sameDraft&&next.ownerId?editor.getDraftText():'';mount(text);textarea.value=text;
        }
        function restore(value){sync();editor.setPromptText(String(value??''));textarea.value=editor.getDraftText();}
        Object.defineProperties(input,{
            value:{get(){if(getContext()?.ownerId!==context?.ownerId)sync();return editor.getText();},set(value){sync();const next=String(value??''),before=editor.getText();if(next===before)return;if(!next||disabled||readOnly||!context.ownerId){restore(next);return;}let start=0,end=0;while(start<before.length&&start<next.length&&before[start]===next[start])start++;while(end<before.length-start&&end<next.length-start&&before[before.length-end-1]===next[next.length-end-1])end++;editor.replaceRange(next.slice(start,next.length-end),start,before.length-end);textarea.value=editor.getDraftText();}},
            selectionStart:{get(){return editor.getSelection().start;}},selectionEnd:{get(){return editor.getSelection().end;}},
            disabled:{get(){return disabled;},set(value){disabled=Boolean(value);editor?.setDisabled(disabled||readOnly||!context?.ownerId);}},
            readOnly:{get(){return readOnly;},set(value){readOnly=Boolean(value);editor?.setDisabled(disabled||readOnly||!context?.ownerId);}},
            placeholder:{get(){return placeholder;},set(value){placeholder=String(value);input.setAttribute('data-placeholder',placeholder);}}
        });
        input.setSelectionRange=(start,end=start,direction)=>editor.restoreSelection({start,end,backward:direction==='backward'});
        input.setRangeText=(value,start=input.selectionStart,end=input.selectionEnd,mode='preserve')=>{
            const text=String(value),selection=editor.getSelection(),delta=text.length-(end-start);
            const after=mode==='select'?{start,end:start+text.length}:mode==='start'?{start,end:start}:mode==='end'?{start:start+text.length,end:start+text.length}:
                {start:selection.start>end?selection.start+delta:selection.start>start?start:selection.start,end:selection.end>end?selection.end+delta:selection.end>start?start+text.length:selection.end};
            return editor.replaceRange(text,start,end,after);
        };
        // Only the existing long-paste handler is invoked before the rich editor's paste handler.
        // Other listeners and properties still belong to the real, stable visible input element.
        const pasteInput=new Proxy(input,{get(target,name){if(name==='addEventListener')return (type,listener,options)=>type==='paste'?pasteListeners.add(listener):target.addEventListener(type,listener,options);if(name==='removeEventListener')return (type,listener,options)=>type==='paste'?pasteListeners.delete(listener):target.removeEventListener(type,listener,options);const value=Reflect.get(target,name,target);return typeof value==='function'?value.bind(target):value;},set(target,name,value){return Reflect.set(target,name,value,target);}});
        mount(textarea.value||'');
        return {input,pasteInput,sync,restore,getDraftText(){sync();return editor.getDraftText();},getSubmissionText(){sync();return editor.getSubmissionText();},
            getSkillReferences(){sync();return imeGuard?[]:editor.getSkillReferences();},
            getResourceReferences(){sync();return imeGuard?[]:editor.getResourceReferences();},
            getAppIds(){sync();return imeGuard?[]:editor.getAppIds();},
            getNativeSkillText(){sync();return editor.getNativeSkillText();},
            getSlashSuggestion(){sync();return imeGuard?null:editor.getSlashSuggestion();},
            insertSkillSuggestion(item,suggestion,options){sync();return imeGuard?Promise.resolve(false):editor.insertSkillSuggestion(item,suggestion,options);},
            getMentionSuggestion(){sync();return imeGuard?null:editor.getMentionSuggestion();},
            insertMentionSuggestion(item,suggestion,options){sync();return imeGuard?Promise.resolve(false):editor.insertMentionSuggestion(item,suggestion,options);},
            get isComposing(){return editor.isComposing||imeGuard;},close(){editor.close();},
            destroy(){if(destroyed)return;destroyed=true;editor.destroy();win.clearTimeout(imeTimer);input.removeEventListener('keydown',keydown);pasteListeners.clear();input.remove();textarea.id=id;textarea.hidden=false;textarea.removeAttribute('aria-hidden');}};
    }
    const api={create};if(typeof module!=='undefined'&&module.exports)module.exports=api;root.ChatNativeComposer=api;
})(typeof window==='undefined'?globalThis:window);
