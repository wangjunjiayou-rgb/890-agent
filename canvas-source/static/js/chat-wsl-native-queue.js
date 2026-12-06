(function(root){
    'use strict';
    function create(host,api,getConversation,onAction){
        const doc=host.ownerDocument, summary=doc.createElement('summary'),list=doc.createElement('div'),status=doc.createElement('p');
        summary.textContent='Linux 消息队列';list.className='chat-queue-list';status.className='la-hint';
        status.setAttribute('role','status');host.append(summary,status,list);
        let id='',state=null,serial=0,timer=null,saving=false,editing=null,disposed=false,dispatch=null;
        const button=(text,run)=>{const b=doc.createElement('button');b.type='button';b.className='la-button';b.textContent=text;b.disabled=saving;b.addEventListener('click',run);return b;};
        function schedule(){
            root.clearTimeout(timer);
            if(!disposed && host.open && !host.hidden && !doc.hidden && !editing && !saving)timer=root.setTimeout(()=>load(),6000);
        }
        async function load(change){
            if(disposed || !id || !host.open || (!change && (saving || editing)))return;
            root.clearTimeout(timer);
            const sequence=++serial,current=id;
            if(change){
                saving=true;
                for(const control of list.querySelectorAll('button,textarea'))control.disabled=true;
            }
            try{
                const route='/conversations/'+encodeURIComponent(current)+'/wsl-queue';
                const next=await api.call(route,change?{method:'POST',body:{...change,revision:state?.revision}}:undefined);
                if(id!==current || sequence!==serial || disposed)return;
                if(change?.action==='dispatch'){
                    await onAction(next);
                    if(id!==current || sequence!==serial || disposed)return;
                    dispatch=null;state=null;list.replaceChildren();status.textContent='已开始执行 Linux 队列。';
                    return;
                }
                if(change)editing=null;
                state=next;status.textContent=state.items.length?'Linux 客户端恢复线程后，会按顺序发送。':'没有待发送的 Linux 消息。';
                if(dispatch && dispatch.revision!==state.revision)dispatch=null;
                render();
            }catch(error){
                if(id===current && sequence===serial && !disposed){
                    status.textContent=error.message || 'Linux 队列暂时无法读取。';
                    if(change?.action==='update' && error.status===409){
                        status.textContent='原消息已变化，你的修改仍在输入框中。点“取消”可查看最新内容。';
                    }
                }
            }finally{
                if(sequence===serial && id===current){
                    saving=false;
                    for(const control of list.querySelectorAll('button,textarea'))control.disabled=false;
                    schedule();
                }
            }
        }
        function move(row,index){
            const ids=state.items.map(r=>r.id),from=ids.indexOf(row.id);
            [ids[from],ids[index]]=[ids[index],ids[from]];
            return load({action:'reorder',ids});
        }
        function render(){
            list.replaceChildren();
            if(state?.items.length && state.writable && !editing){
                list.append(button('继续 Linux 队列',()=>{
                    if(saving)return;
                    if(!dispatch)dispatch={action:'dispatch',key:root.crypto.randomUUID(),revision:state.revision};
                    load(dispatch);
                }));
            }
            for(const [index,row] of (state?.items || []).entries()){
                const line=doc.createElement('div');line.className='chat-queue-row';line.dataset.nativeQueueId=row.id;
                if(editing===row.id){
                    const field=doc.createElement('textarea');field.value=row.edit_text;field.maxLength=32768;field.setAttribute('aria-label','编辑 Linux 队列消息');
                    line.append(field,button('保存',()=>{if(!saving && field.value.trim())load({action:'update',id:row.id,text:field.value});}),
                        button('取消',()=>{if(saving)return;editing=null;render();load();}));
                    list.append(line);field.focus();continue;
                }
                const preview=doc.createElement('span');preview.className='chat-queue-preview';preview.textContent=row.preview;line.append(preview);
                if(state.writable && !editing){
                    if(row.edit_text!==null)line.append(button('编辑',()=>{if(saving)return;editing=row.id;serial++;root.clearTimeout(timer);render();}));
                    if(index)line.append(button('上移',()=>{if(!saving)move(row,index-1);}));
                    if(index+1<state.items.length)line.append(button('下移',()=>{if(!saving)move(row,index+1);}));
                    line.append(button('移除',()=>{if(!saving)load({action:'delete',id:row.id});}));
                }
                list.append(line);
            }
        }
        const onToggle=()=>{root.clearTimeout(timer);if(host.open && !state)status.textContent='正在读取 Linux 队列…';if(host.open && !doc.hidden)load();};
        const onVisible=()=>{if(!doc.hidden && host.open)load();else schedule();};
        host.addEventListener('toggle',onToggle);doc.addEventListener('visibilitychange',onVisible);
        return {
            sync(){
                const conversation=getConversation(),next=conversation?.wsl_target ? conversation.id || '' : '';
                if(id===next)return;
                serial++;id=next;state=null;editing=null;saving=false;dispatch=null;root.clearTimeout(timer);
                list.replaceChildren();status.textContent='';host.open=false;host.hidden=!id;
            },
            destroy(){
                disposed=true;serial++;root.clearTimeout(timer);host.removeEventListener('toggle',onToggle);
                doc.removeEventListener('visibilitychange',onVisible);host.replaceChildren();host.hidden=true;
            }
        };
    }
    root.ChatWslNativeQueue={create};
})(globalThis);
