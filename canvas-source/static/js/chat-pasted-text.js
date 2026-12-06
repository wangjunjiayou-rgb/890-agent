(function(root) {
    'use strict';
    const markerPattern=/\[粘贴文本:([a-f0-9]{12})\]/g;
    const marker=id=>`[粘贴文本:${id}]`;
    function isLong(text) {return text.length>=5000;}
    function expandText(value,items) {
        const known=new Map(items.map(item=>[item.id,item.text]));
        return String(value).replace(markerPattern,(_token,id)=>{
            if(!known.has(id))throw new Error('粘贴文本的原文尚未恢复，请重新粘贴后发送。');
            return known.get(id);
        });
    }
    function create({input,container,onChange=()=>{},contextKey=()=>null,notify=()=>{}}) {
        const doc=input.ownerDocument,view=doc.defaultView || root;
        const local=(zh,en)=>view.StudioI18n?.lang?.()==='en'?en:zh;
        const make=(tag,cls,text)=>{const node=doc.createElement(tag);node.className=cls;if(text!==undefined)node.textContent=text;return node;};
        const list=make('div','chat-pasted-list');list.hidden=true;container.append(list);
        const dialog=make('dialog','chat-pasted-editor');
        const heading=make('h2',''),text=make('textarea','chat-pasted-editor-input');text.spellcheck=false;
        function button(label,handler) {const node=make('button','chat-pasted-button',label);node.type='button';node.addEventListener('click',handler);return node;}
        const cancel=button('',()=>closeEditor()),save=button('',()=>saveEditor());
        const footer=make('div','chat-pasted-editor-footer');footer.append(cancel,save);dialog.append(heading,text,footer);doc.body.append(dialog);
        let items=new Map(),key=contextKey(),editing=null,initialEditorValue='',returnFocus=null,disposed=false;
        function closeEditor() {editing=null;text.value='';if(dialog.open)dialog.close();if(returnFocus?.isConnected)returnFocus.focus({preventScroll:true});returnFocus=null;}
        function referenced() {return [...new Set([...input.value.matchAll(markerPattern)].map(match=>match[1]))];}
        function updateLanguage() {
            dialog.setAttribute('aria-label',local('查看和编辑粘贴文本','View and edit pasted text'));
            heading.textContent=local('粘贴文本','Pasted text');text.setAttribute('aria-label',local('完整粘贴原文','Full pasted text'));
            cancel.textContent=local('取消','Cancel');save.textContent=local('保存文本','Save text');sync();
        }
        function sync() {
            if(disposed)return;
            if(!Object.is(key,contextKey())) {closeEditor();items.clear();key=contextKey();}
            list.replaceChildren();
            for(const id of referenced()) {
                const item=items.get(id),card=make('div','chat-pasted-card');
                if(!item) {card.append(make('span','',local('粘贴原文待恢复','Waiting for pasted text')));list.append(card);continue;}
                const lines=item.text.split(/\r\n|\r|\n/).length;
                const count=item.text.length.toLocaleString(),title=local(`粘贴文本 · ${count} 字符 · ${lines} 行`,`Pasted text · ${count} characters · ${lines} ${lines===1?'line':'lines'}`);
                const edit=button(local('查看 / 编辑','View / edit'),event=>openEditor(id,event.currentTarget));
                if(editing===id)returnFocus=edit;
                card.append(make('span','chat-pasted-title',title),edit,
                    button(local('还原到输入框','Restore to input'),()=>unfold(id)),button(local('移除','Remove'),()=>remove(id)));
                list.append(card);
            }
            list.hidden=!list.children.length;
        }
        function changed() {sync();onChange();}
        function emit() {input.dispatchEvent(new view.Event('input',{bubbles:true}));}
        function paste(event) {
            if(disposed || event.defaultPrevented || input.disabled || input.readOnly || event.clipboardData?.files?.length)return;
            const value=event.clipboardData?.getData('text/plain');
            if(typeof value!=='string' || !isLong(value))return;
            sync();
            let id;do {id=(view.crypto || root.crypto).randomUUID().replace(/-/g,'').slice(0,12);}while(items.has(id));
            items.set(id,{id,text:value});event.preventDefault();input.setRangeText(marker(id),input.selectionStart,input.selectionEnd,'end');emit();
        }
        function openEditor(id,trigger) {
            if(!Object.is(key,contextKey())){sync();return;}
            const item=items.get(id);if(!item || !referenced().includes(id))return;
            editing=id;returnFocus=trigger || doc.activeElement;text.value=item.text;initialEditorValue=text.value;dialog.showModal();text.focus();
        }
        function saveEditor() {
            const id=editing;sync();if(id!==editing || !items.has(id) || !referenced().includes(id))return;
            // Opening and saving without edits must retain original CRLF and trailing whitespace.
            if(text.value!==initialEditorValue)items.set(id,{id,text:text.value});
            emit();closeEditor();
        }
        function unfold(id) {
            sync();const item=items.get(id);if(!item)return;
            input.value=input.value.split(marker(id)).join(item.text);input.focus();emit();
        }
        function remove(id) {sync();if(!items.has(id))return;input.value=input.value.split(marker(id)).join('');input.focus();emit();}
        function snapshot() {return {version:1,items:referenced().map(id=>items.get(id)).filter(Boolean).map(item=>({...item}))};}
        function restore(value) {
            closeEditor();key=contextKey();items=new Map();
            for(const item of value?.version===1 && Array.isArray(value.items)?value.items:[]) {
                if(item && /^[a-f0-9]{12}$/.test(item.id) && typeof item.text==='string')items.set(item.id,{id:item.id,text:item.text});
            }
            sync();
        }
        function expand(value=input.value) {sync();return expandText(value,[...items.values()]);}
        function dispose() {if(disposed)return;closeEditor();disposed=true;view.removeEventListener?.('studio-lang-change',updateLanguage);input.removeEventListener('paste',paste);input.removeEventListener('input',changed);list.remove();dialog.remove();items.clear();}
        input.addEventListener('paste',paste);input.addEventListener('input',changed);dialog.addEventListener('cancel',event=>{event.preventDefault();closeEditor();});
        view.addEventListener?.('studio-lang-change',updateLanguage);updateLanguage();return {snapshot,restore,expand,sync,dispose};
    }
    const api={create,isLong,expandText};if(typeof module!=='undefined' && module.exports)module.exports=api;else root.ChatPastedText=api;
})(typeof window!=='undefined'?window:globalThis);
