(function(root) {
    'use strict';
    function lineNumber(value,count) {
        const text=value.trim(),number=Number(text);
        if(!/^-?\d+$/.test(text) || !Number.isSafeInteger(number) || number===0)return null;
        return Math.max(1,Math.min(count,number<0?count+1+number:number));
    }
    function mountPicker({host,keyboardOwner=host,visibleView,begin}) {
        const doc=host.ownerDocument;
        let active=null;
        function dismiss({restore=false,focus=false}={}) {
            const state=active;if(!state)return;
            active=null;
            doc.removeEventListener('pointerdown',outside,true);
            state.form.remove();
            if(restore && state.previewed && state.preview.current())state.preview.restore();
            if(focus && visibleView()===state.view)state.preview.focus();
        }
        function outside(event) {
            if(active && !active.form.contains(event.target))dismiss();
        }
        function open(expected) {
            const view=visibleView();
            if(!view || expected && view!==expected)return false;
            if(active?.view===view){active.input.focus();active.input.select();return true;}
            dismiss({restore:true});
            const preview=begin(view);
            const form=doc.createElement('form'),label=doc.createElement('label'),input=doc.createElement('input'),range=doc.createElement('span'),
                error=doc.createElement('span'),closeArea=doc.createElement('span'),close=doc.createElement('button');
            const id='go-to-line-'+root.crypto.randomUUID();
            form.className='pw-go-to-line';form.setAttribute('aria-label','转到行');
            label.textContent='行';label.htmlFor=id;input.id=id;
            input.type='text';input.inputMode='numeric';input.autocomplete='off';input.setAttribute('aria-label','转到行');label.append(input);
            range.className='pw-line-range';range.id=id+'-range';range.textContent='1–'+preview.lines;input.setAttribute('aria-describedby',range.id);
            error.className='pw-line-error';error.id=id+'-error';error.textContent='请输入有效的整数行号';
            close.type='button';close.setAttribute('aria-label','关闭转到行');
            closeArea.className='pw-line-close';closeArea.append(close);form.append(label,range,error,closeArea);
            const state=active={view,preview,form,input,previewed:false};
            function jump(commit) {
                if(active!==state || visibleView()!==view || !preview.current()){dismiss();return;}
                const number=lineNumber(input.value,preview.lines);
                if(commit && number===null){input.setAttribute('aria-invalid','true');input.setAttribute('aria-errormessage',error.id);return;}
                input.removeAttribute('aria-invalid');input.removeAttribute('aria-errormessage');
                if(number===null)return;
                preview.jump(number);
                state.previewed=true;
                if(commit)dismiss({focus:true});
            }
            input.addEventListener('input',()=>jump(false));
            form.noValidate=true;
            form.addEventListener('submit',event=>{event.preventDefault();jump(true);});
            form.addEventListener('keydown',event=>{
                if(event.isComposing || event.keyCode===229)return;
                if(event.key==='Escape'){event.preventDefault();event.stopPropagation();dismiss({restore:true,focus:true});}
                else if(event.key==='Enter' && event.target===input){event.preventDefault();event.stopPropagation();jump(true);}
            });
            form.addEventListener('focusout',event=>{
                if(form.contains(event.relatedTarget))return;
                root.requestAnimationFrame(()=>{if(active===state && !form.contains(doc.activeElement))dismiss();});
            });
            close.onclick=()=>dismiss({restore:true,focus:true});
            host.append(form);doc.addEventListener('pointerdown',outside,true);input.focus();return true;
        }
        keyboardOwner.addEventListener('keydown',event=>{
            if(event.isComposing || event.keyCode===229 || event.defaultPrevented)return;
            if(root.AgentSettings?.matchesShortcut('goToLine',event) && open()){event.preventDefault();event.stopPropagation();}
        },true);
        function actions() {
            const view=visibleView();
            return view?[{id:'go-to-line',label:'转到行',description:root.AgentSettings?.shortcutLabel?.('goToLine'),
                keywords:['行号','go to line'],run:()=>open(view)}]:[];
        }
        return {actions,suspend:()=>dismiss({restore:true})};
    }
    function mount({host,getView}) {
        function visibleView(){
            const view=getView();
            return view?.dom?.isConnected && !view.state.readOnly && !view.dom.closest('[hidden],[inert]') ? view : null;
        }
        function begin(view){
            const lib=root.WorkspaceLibraries;
            if(lib.searchPanelOpen(view.state))lib.closeSearchPanel(view);
            const document=view.state.doc,selection=view.state.selection,scroll=view.scrollSnapshot(),scrollTop=view.scrollDOM.scrollTop;
            return {lines:document.lines,current:()=>view.state.doc===document && view.dom.isConnected,focus:()=>view.focus(),
                jump(number){const anchor=document.line(number).from;view.dispatch({selection:{anchor},effects:lib.EditorView.scrollIntoView(anchor,{y:'center'})});},
                restore(){view.dispatch({selection,effects:scroll});view.scrollDOM.scrollTop=scrollTop;}};
        }
        return mountPicker({host,visibleView,begin});
    }
    const api={lineNumber,mount,mountPicker};
    if(typeof module==='object' && module.exports)module.exports=api;
    else root.ChatFileGoToLine=api;
})(typeof window!=='undefined'?window:globalThis);
