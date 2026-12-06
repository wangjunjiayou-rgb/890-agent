(function(root) {
    'use strict';
    function open({doc,api,target,conversationId,current,onSelect,onClose}) {
        const el=(tag,classes,text)=>{
            const node=doc.createElement(tag);
            if(classes)node.className=classes;
            if(text)node.textContent=text;
            return node;
        };
        const button=(text,classes,act)=>{
            const node=el('button',classes,text);node.type='button';node.addEventListener('click',act);return node;
        };
        const dialog=el('dialog','la-dialog la-question-dialog la-wsl-file-picker');
        dialog.setAttribute('aria-label','选择远程文件');
        const title=el('h2','la-dialog-title','选择远程文件');
        const nav=el('div','la-wsl-file-nav'), directory=el('input');
        directory.disabled=true;directory.setAttribute('aria-label','当前文件夹路径');
        const up=button('↑','la-button',()=>load(path.split('/').slice(0,-1).join('/')));
        up.setAttribute('aria-label','前往上级文件夹');nav.append(up,directory);
        const list=el('div','la-wsl-file-list'),state=el('div','la-hint');
        list.setAttribute('aria-label','文件和文件夹');state.setAttribute('role','status');
        const more=button('加载更多','la-button',()=>load(path,cursor));
        const foot=el('div','la-dialog-foot');
        const cancel=button('取消','la-button',()=>dialog.close());
        const choose=button('选择','la-button la-primary',()=>{
            if(!current()||!selection.size)return dialog.close();
            onSelect([...selection.values()]);dialog.close();
        });
        choose.disabled=true;foot.append(cancel,choose);
        const body=el('div','la-dialog-body');body.append(title,nav,list,state,more);
        dialog.append(body,foot);doc.body.append(dialog);
        const selection=new Map();let active=null,path='',cursor=null;
        dialog.addEventListener('keydown',event=>event.stopPropagation());
        dialog.addEventListener('click',event=>{if(event.target===dialog) {
            const box=dialog.getBoundingClientRect();
            if(event.clientX<box.left||event.clientX>box.right||event.clientY<box.top||event.clientY>box.bottom)dialog.close();
        }});
        dialog.addEventListener('close',()=>{active?.abort();dialog.remove();onClose();},{once:true});
        function addEntry(item){
            if(item.kind==='directory'){
                const folder=button(item.label,'la-wsl-file-row',()=>load(item.path));
                folder.prepend(el('span','la-wsl-folder-icon','›'));folder.title=item.fs_path;
                list.append(folder);return;
            }
            const row=el('label','la-wsl-file-row'),checkbox=el('input');
            checkbox.type='checkbox';checkbox.checked=selection.has(item.fs_path);
            checkbox.addEventListener('change',()=>{
                if(checkbox.checked)selection.set(item.fs_path,{kind:'file',name:item.label,path:item.fs_path,
                    wsl:{host_id:target.host_id,config_revision:target.config_revision,root:target.root}});
                else selection.delete(item.fs_path);
                choose.disabled=!selection.size;
            });
            row.title=item.fs_path;row.append(checkbox,el('span','',item.label));list.append(row);
        }
        async function load(next,continuation=null){
            active?.abort();const controller=new AbortController();active=controller;
            path=next;up.disabled=!path;directory.value=target.root.replace(/\/$/,'')+'/'+path;
            if(!continuation)list.replaceChildren();
            more.hidden=true;state.textContent='正在加载文件夹…';
            try{
                const selector=conversationId?null:{host_id:target.host_id,config_revision:target.config_revision,
                    connection_epoch:target.connection_epoch,root:target.root};
                const page=await api.call('/wsl-chat/file-tree',{method:'POST',signal:controller.signal,
                    body:{conversation_id:conversationId,target:selector,path,cursor:continuation}});
                if(controller.signal.aborted||!dialog.open||!current())return;
                if(page.root!==target.root||page.path!==path)throw Error('工作目录已变化，请重新选择。');
                for(const item of page.items)addEntry(item);
                state.textContent=!page.scan_complete?'此目录只返回了部分条目。':list.childElementCount?'':'此目录中没有文件或文件夹。';
                cursor=page.next;more.hidden=!cursor;
            }catch(error){
                if(controller.signal.aborted||!dialog.open||!current())return;
                state.textContent='无法加载此文件夹。';cursor=continuation;more.hidden=!cursor;
            }
        }
        dialog.showModal();load('');
        return ()=>{active?.abort();if(dialog.open)dialog.close();};
    }
    root.ChatWslFilePicker={open};
})(typeof window==='object'?window:globalThis);
