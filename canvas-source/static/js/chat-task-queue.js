(function(root){
    'use strict';
    const key=()=>root.crypto?.randomUUID?.() || Date.now()+'-'+Math.random().toString(36).slice(2);
    function create({host,api,getConversation,settings=root.AgentSettings,isPreparing=()=>false,onBeginEdit,onCancel,onAction=()=>{},onPendingChange=()=>{},onState=()=>{},notify=()=>{},icons=()=>{}}){
        const doc=host.ownerDocument,rows=new Map(),pendingSends=new Map(),watchedActions=new Map(),ownTransfers=new Map();
        let followup=settings?.get().followup_behavior;
        const unsubscribe=settings?.subscribe?.(value=>{
            if(followup===value.followup_behavior)return;
            followup=value.followup_behavior;
            for(const row of rows.values())row.update();
        });
        let conversationId='',queue=null,serial=0,viewGeneration=0,saving=false,beginning=false,disposed=false,observed='',dragged=null,openMenu=null;
        const node=(tag,className,text)=>{const value=doc.createElement(tag);value.className=className || '';if(text!==undefined)value.textContent=text;return value;};
        const button=(label,run,className='chat-queue-action')=>{const value=node('button',className,label);value.type='button';value.addEventListener('click',run);return value;};
        const title=node('span','chat-queue-title'),list=node('div','chat-queue-list'),recovery=node('div','chat-queue-recovery'),status=node('p','chat-queue-status');status.setAttribute('role','status');
        const recoveryText=node('p','chat-queue-reason'),continueEdit=button('继续编辑',()=>beginEdit(queue?.editing?.task_id,queue?.editing));recovery.append(recoveryText,continueEdit);
        const actionStatus=node('div','chat-queue-action-status'),actionText=node('p','chat-queue-reason'),verify=button('核对状态',()=>verifySend());actionStatus.append(actionText,verify);actionStatus.setAttribute('role','status');
        host.classList.add('chat-task-queue');host.append(title,list,recovery,actionStatus,status);host.hidden=true;
        const currentId=()=>getConversation()?.id || '',enabled=()=>api.status?.capabilities?.queued_messages===true;
        const path=id=>'/conversations/'+encodeURIComponent(id)+'/queue',itemById=id=>queue?.items.find(item=>item.task_id===id);
        const actionKey=(id,action)=>id+':'+action.id+':'+action.task_id;
        const unsettled=receipt=>['sending','unknown'].includes(receipt?.state);
        const isSending=(id=conversationId)=>pendingSends.has(id) || [...watchedActions.values()].some(action=>action.conversation_id===id && action.kind!=='side_chat');
        const hasPending=()=>pendingSends.has(conversationId) || [...watchedActions.values()].some(action=>action.conversation_id===conversationId);
        const busy=()=>saving || beginning || isPreparing() || isSending();
        const editable=item=>onBeginEdit && item?.can_edit===true && !queue?.editing && !busy();
        const reorderable=()=>queue?.can_reorder===true && queue.task_ids.length>1 && !busy();
        function closeMenu(restoreFocus=false){
            if(!openMenu)return;
            const {menu,summary,actions,observer}=openMenu;openMenu=null;
            observer?.disconnect();
            doc.removeEventListener('scroll',placeMenu,true);root.removeEventListener?.('resize',placeMenu);
            actions.hidePopover?.();
            menu.open=false;summary.setAttribute('aria-expanded','false');
            if(restoreFocus)summary.focus();
        }
        function placeMenu(){
            if(!openMenu?.actions.showPopover)return;
            const {summary,actions}=openMenu,anchor=summary.getBoundingClientRect(),clip=list.getBoundingClientRect();
            const view=doc.documentElement,edge=8,gap=5;
            if(anchor.bottom<=Math.max(0,clip.top) || anchor.top>=Math.min(view.clientHeight,clip.bottom)){closeMenu();return;}
            const above=anchor.top-gap-edge,below=view.clientHeight-edge-anchor.bottom-gap;
            const flip=actions.scrollHeight>below && above>below;
            actions.style.maxHeight=Math.max(0,flip?above:below)+'px';
            const box=actions.getBoundingClientRect();
            actions.style.left=Math.max(edge,Math.min(anchor.right-box.width,view.clientWidth-edge-box.width))+'px';
            actions.style.top=(flip?anchor.top-gap-box.height:anchor.bottom+gap)+'px';
        }
        const dismissOutside=event=>{if(openMenu && !openMenu.menu.contains(event.target))closeMenu();};
        doc.addEventListener('pointerdown',dismissOutside,true);
        doc.addEventListener('focusin',dismissOutside);
        function message(text){status.textContent=text || '';status.hidden=!text;}
        function accept(value,id,result={}){
            if(disposed || id!==currentId() || id!==conversationId || value?.conversation_id!==id)return false;
            if(!Array.isArray(value.items) || !Array.isArray(value.task_ids) || typeof value.revision!=='string')return false;
            queue=value;observed=value.revision;message('');
            for(const action of value.action_receipts || []){
                const identity=actionKey(id,action),pending=pendingSends.get(id),own=pending?.id===action.id && pending.task_id===action.task_id;
                if(unsettled(action)){
                    watchedActions.set(identity,{...action,conversation_id:id});
                    if(own && action.kind==='side_chat')pendingSends.delete(id);
                    ownTransfers.get(identity)?.opening?.settle(action);
                }
                else if(['started','steered','side_chat','rejected'].includes(action.state) && (own || watchedActions.has(identity) || ownTransfers.has(identity))){
                    if(own)pendingSends.delete(id);watchedActions.delete(identity);
                    const transfer=ownTransfers.get(identity);
                    if(action.state==='rejected' && !action.opening_closed)notify(action.message || '消息未发送，请检查后重试。');
                    if(transfer?.opening)transfer.opening.settle(action);
                    else if(transfer?.generation===viewGeneration && action.state==='side_chat')Promise.resolve(root.chatSideThread?.showTransferred(id,action.side_id,action.thread_id)).catch(()=>false).then(opened=>{
                        if(!opened && id===currentId())notify('消息已移交，请从已保存的侧边聊天打开。');
                    });
                    ownTransfers.delete(identity);
                    try {Promise.resolve(onAction({...result,queue:value,action})).catch(error=>notify(error.message || '提交结果已确认，任务状态暂未刷新。'));}catch(error){notify(error.message || '提交结果已确认，任务状态暂未刷新。');}
                }
            }
            render();onPendingChange();
            try {Promise.resolve(onState(value)).catch(error=>notify(error.message || '队列已更新，输入框状态暂未同步。'));}catch(error){notify(error.message || '队列已更新，输入框状态暂未同步。');}return true;
        }
        async function refresh(){
            const id=conversationId,version=++serial;
            if(disposed || saving || !id || !enabled())return false;
            try {const result=await api.call(path(id));if(version!==serial)return false;return accept(result.queue,id,result);}
            catch(error){if(version===serial && id===currentId()){message(error.message || '队列暂时无法读取，请稍后重试。');host.hidden=false;}return false;}
        }
        const nativeHost=doc.getElementById?.('chatWslQueue');
        const linuxQueue=nativeHost && root.ChatWslNativeQueue?.create(nativeHost,api,getConversation,onAction);
        function sync(){
            linuxQueue?.sync();
            const id=currentId();if(disposed)return;
            if(id!==conversationId || !enabled()){
                conversationId=id;serial++;viewGeneration++;queue=null;observed='';clearDrag();message('');render();
                if(id && enabled())return refresh();
            }else if(id && !queue && !saving)return refresh();
        }
        function observe(value){
            if(value?.conversation_id!==currentId())return;
            sync();if(!saving && value?.revision && value.revision!==observed){observed=value.revision;return refresh();}
        }
        function fail(error,id){if(id===currentId() && id===conversationId){message(error.message || '队列修改尚未确认，请检查后重试。');render();}notify(error.message || '队列修改尚未确认，请检查后重试。');}
        async function mutation(id,operation,body,confirmed,pendingKey){
            if(saving || isPreparing() || !enabled() || isSending(id) && !operation.endsWith('/check-send') && (!pendingKey || pendingSends.get(id)?.id!==pendingKey))throw new Error('队列正在更新，请稍后重试。');
            serial++;saving=true;clearDrag();message('');render();let result,failure;
            try {result=await api.call(path(id)+operation,{method:'POST',body});}
            catch(error){
                failure=error;
                // A lost response may already have committed. Read once; never replay the POST.
                try {result=await api.call(path(id));if(confirmed?.(result))failure=null;}catch(_){}
            }finally{saving=false;}
            if(result?.queue)accept(result.queue,id,result);render();if(id!==conversationId)refresh();if(failure){failure.queueRead=result?.queue;throw failure;}return result;
        }
        async function restoreEdit(value,id=conversationId){
            const edit=value?.edit || value,editId=edit?.id || edit?.edit_id;
            if(!editId || !edit.task_id || !id)throw new Error('缺少可恢复的队列消息。');
            const latest=await api.call(path(id));accept(latest.queue,id);
            return mutation(id,'/'+encodeURIComponent(edit.task_id)+'/restore-edit',{revision:latest.queue.revision,edit_id:editId},result=>result.queue?.edit_receipts?.some(receipt=>receipt.id===editId && receipt.task_id===edit.task_id && receipt.state==='restored'));
        }
        function editContext(item,existing){
            const id=conversationId,index=queue.task_ids.indexOf(item.task_id),requestKey=key();let receipt=existing?{edit:existing,queue}:null;
            const context={conversation_id:id,task_id:item.task_id,edit_id:existing?.id || null,revision:queue.revision,
                position:{previous_task_id:queue.task_ids[index-1] || null,next_task_id:queue.task_ids[index+1] || null,index},
                async begin(){
                    if(receipt)return receipt;
                    if(id!==currentId() || id!==conversationId || !itemById(item.task_id)?.can_edit)throw new Error('聊天或队列已变化，请重新选择消息。');
                    const result=await mutation(id,'/'+encodeURIComponent(item.task_id)+'/begin-edit',{revision:context.revision,idempotency_key:requestKey},value=>value.queue?.editing?.idempotency_key===requestKey);
                    const edit=result.edit || result.queue?.editing;
                    if(!edit?.id || edit.task_id!==item.task_id)throw new Error('撤出队列尚未确认，请刷新队列后检查。');
                    receipt={...result,edit};context.edit_id=edit.id;return receipt;
                },
                async restore(value=receipt){
                    const edit=value?.edit || value;if(edit?.task_id!==item.task_id)throw new Error('缺少可恢复的队列消息。');
                    return restoreEdit(edit,id);
                }};return context;
        }
        async function beginEdit(itemId,existing){
            const item=existing || itemById(itemId),id=conversationId;
            if(disposed || !enabled() || !id || id!==currentId())return false;
            if(existing ? !onBeginEdit || busy() || existing.id!==queue?.editing?.id : !editable(item))return false;
            const context=editContext(item,existing);beginning=true;clearDrag();render();
            try {return Boolean(await onBeginEdit({...item,conversation_id:id},context));}catch(error){fail(error,id);return false;}
            finally {beginning=false;render();}
        }
        async function move(itemId,targetId,after=false){
            if(!reorderable() || !queue.task_ids.includes(itemId) || !queue.task_ids.includes(targetId) || itemId===targetId)return;
            const id=conversationId,ids=queue.task_ids.filter(value=>value!==itemId);ids.splice(ids.indexOf(targetId)+(after?1:0),0,itemId);
            try {await mutation(id,'/reorder',{revision:queue.revision,task_ids:ids},value=>JSON.stringify(value.queue?.task_ids)===JSON.stringify(ids));}catch(error){fail(error,id);}
        }
        async function sendNow(itemId,sideChat=false){
            const item=itemById(itemId),id=conversationId;
            if(disposed || id!==currentId() || !enabled() || api.status?.capabilities?.queued_message_actions!==true || (sideChat?item?.can_open_side_chat:item?.can_send_now)!==true || busy())return false;
            const generation=viewGeneration;
            let scope=null;
            if(sideChat){
                try {scope=await root.chatSideThread?.queuedScope(id);}
                catch(error){if(!disposed && generation===viewGeneration && id===currentId())fail(error,id);return false;}
            }
            if(sideChat && (disposed || generation!==viewGeneration || id!==currentId() || itemById(itemId)?.can_open_side_chat!==true || busy()))return false;
            if(sideChat && !scope){notify('暂时无法确认侧边聊天页面，原消息仍在队列中。');return false;}
            const request={id:key(),task_id:itemId},revision=queue.revision;pendingSends.set(id,request);render();onPendingChange({conversation_id:id,started:true});
            const identity=actionKey(id,request),transfer={generation};
            let sent=false;
            if(sideChat)ownTransfers.set(identity,transfer);
            try {
                if(sideChat && api.status.capabilities.queued_side_chat_openings && root.chatSideThread.openQueued){
                    const dismiss=()=>{
                        ownTransfers.delete(identity);
                        if(!sent || disposed)return;
                        api.call(path(id)+'/'+encodeURIComponent(itemId)+'/dismiss-side-chat-opening',{method:'POST',
                            body:{revision,idempotency_key:request.id,client_scope:scope}}).catch(()=>{
                            if(!disposed && id===currentId())notify('标签已关闭，移交结果请从队列或已保存的侧聊核对。');
                        });
                    };
                    transfer.opening=await root.chatSideThread.openQueued(id,scope,dismiss);
                    if(!transfer.opening?.current() || disposed || generation!==viewGeneration || id!==currentId()){
                        transfer.opening?.settle(null);ownTransfers.delete(identity);pendingSends.delete(id);return false;
                    }
                }
                const operation=sideChat?'open-in-side-chat':'send-now';
                const matches=action=>action.id===request.id && action.task_id===itemId;
                sent=true;
                const result=await mutation(id,'/'+encodeURIComponent(itemId)+'/'+operation,{revision,idempotency_key:request.id,...(sideChat?{client_scope:scope}:{})},value=>value.queue?.action_receipts?.some(matches),request.id);
                if(sideChat && id!==currentId() && result?.queue?.conversation_id===id){
                    const receipt=result.queue.action_receipts?.find(matches);
                    if(transfer.opening && receipt){
                        transfer.opening.settle(receipt);
                        if(!unsettled(receipt))ownTransfers.delete(identity);
                    }
                    if(receipt && pendingSends.get(id)?.id===request.id){
                        pendingSends.delete(id);
                        if(unsettled(receipt))watchedActions.set(actionKey(id,receipt),{...receipt,conversation_id:id});
                    }
                }
                return true;
            }catch(error){
                if(!sent || error.status>=400 && error.status<500 && error.status!==408 && error.queueRead && !(error.queueRead.action_receipts || []).some(action=>action.id===request.id && action.task_id===itemId)){
                    transfer.opening?.settle(null);
                    pendingSends.delete(id);ownTransfers.delete(actionKey(id,request));
                }else transfer.opening?.settle({state:'unknown'});
                if(!sideChat || !disposed && id===currentId() && generation===viewGeneration)fail(error,id);
                return false;
            }
            finally{render();onPendingChange();}
        }
        async function verifySend(){
            if(saving || isPreparing() || disposed || !enabled())return false;
            const id=conversationId;if(id!==currentId())return false;
            const receipts=queue?.action_receipts || [];
            const main=pendingSends.get(id) || receipts.find(receipt=>receipt.kind!=='side_chat' && receipt.state==='unknown');
            const actions=receipts.filter(receipt=>receipt.kind==='side_chat' && unsettled(receipt) && receipt.id!==main?.id);
            if(main)actions.unshift(main);
            if(!actions.length || api.status?.capabilities?.queued_message_actions!==true)return refresh();
            let checked=true;
            for(const action of actions){
                if(disposed || id!==currentId())return false;
                try {await mutation(id,'/'+encodeURIComponent(action.task_id)+'/check-send',{idempotency_key:action.id},result=>result.queue?.action_receipts?.some(receipt=>receipt.id===action.id && receipt.task_id===action.task_id && ['started','steered','side_chat','rejected'].includes(receipt.state)));}
                catch(error){if(id===currentId())fail(error,id);checked=false;}
            }
            return checked;
        }
        function clearDrag(){dragged=null;for(const row of rows.values())row.node.removeAttribute('data-drop-after');}
        function makeRow(itemId,id){
            const row=node('section','chat-queue-item'),head=node('div','chat-queue-row'),preview=node('p','chat-queue-preview');row.dataset.taskId=itemId;
            const handle=button('⠿',()=>{},'chat-queue-handle');handle.setAttribute('aria-label','拖动调整队列顺序');handle.title='拖动排序，或使用更多菜单的上移、下移';
            handle.addEventListener('dragstart',event=>{if(id!==conversationId || !reorderable()){event.preventDefault();return;}dragged={id,itemId};event.dataTransfer?.setData('text/plain',itemId);if(event.dataTransfer)event.dataTransfer.effectAllowed='move';});
            handle.addEventListener('dragend',clearDrag);
            row.addEventListener('dragover',event=>{if(dragged?.id!==conversationId || dragged.itemId===itemId || !reorderable() || !queue.task_ids.includes(dragged.itemId))return;event.preventDefault();const rect=row.getBoundingClientRect();row.dataset.dropAfter=String(event.clientY>rect.top+rect.height/2);});
            row.addEventListener('dragleave',()=>row.removeAttribute('data-drop-after'));
            row.addEventListener('drop',event=>{const source=dragged,after=row.dataset.dropAfter==='true';clearDrag();if(source?.id!==conversationId || !reorderable())return;event.preventDefault();event.stopPropagation();return move(source.itemId,itemId,after);});
            const menu=node('details','chat-queue-menu'),summary=node('summary','','⋯'),actions=node('div','chat-queue-menu-actions');summary.setAttribute('aria-label','排队消息选项');menu.append(summary,actions);
            summary.setAttribute('aria-haspopup','menu');summary.setAttribute('aria-expanded','false');
            actions.setAttribute('role','menu');actions.setAttribute('aria-label','排队消息选项');actions.setAttribute('popover','manual');
            const option=(label,run)=>{
                const control=button(label,event=>{if(id!==currentId() || !itemById(itemId))return;closeMenu(true);return run(event);});
                control.setAttribute('role','menuitem');control.tabIndex=-1;return control;
            };
            const edit=option('编辑消息',()=>beginEdit(itemId));
            const up=option('上移',()=>{const index=queue.task_ids.indexOf(itemId);return move(itemId,queue.task_ids[index-1]);});
            const down=option('下移',()=>{const index=queue.task_ids.indexOf(itemId);return move(itemId,queue.task_ids[index+1],true);});actions.append(edit,up,down);
            const side=root.chatSideThread?.queuedScope && option('在侧边聊天中打开',()=>sendNow(itemId,true));
            if(side)actions.append(side);
            const preference=settings?.set && option('',()=>{
                if(disposed || !enabled() || busy() || preference.disabled)return;
                try {settings.set({followup_behavior:followup==='queue'?'steer':'queue'});}
                catch(_){notify('跟进行为未能保存，请检查本地存储权限后重试。');}
            });
            if(preference)actions.append(preference);
            const choices=()=>[...actions.querySelectorAll('button')].filter(control=>!control.disabled && !control.hidden);
            function showMenu(last=false){
                closeMenu();
                const observer=root.ResizeObserver && new root.ResizeObserver(placeMenu);
                openMenu={menu,summary,actions,observer};menu.open=true;summary.setAttribute('aria-expanded','true');
                doc.addEventListener('scroll',placeMenu,true);root.addEventListener?.('resize',placeMenu);
                observer?.observe(list);observer?.observe(actions);
                actions.showPopover?.();placeMenu();
                const items=choices();(items[last?items.length-1:0] || summary).focus();
            }
            summary.addEventListener('click',event=>{event.preventDefault();if(menu.open)closeMenu(true);else showMenu();});
            menu.addEventListener('keydown',event=>{
                if(event.key==='Tab' && menu.open){closeMenu(true);return;}
                if(event.key==='Escape' && menu.open){event.preventDefault();event.stopPropagation();closeMenu(true);return;}
                if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key) || (!menu.open && !event.key.startsWith('Arrow')))return;
                event.preventDefault();event.stopPropagation();
                if(!menu.open){showMenu(event.key==='ArrowUp');return;}
                const items=choices(),index=items.indexOf(doc.activeElement);
                if(!items.length)return;
                const next=event.key==='Home'?0:event.key==='End'?items.length-1:
                    event.key==='ArrowDown'?(index+1)%items.length:(index<=0?items.length:index)-1;
                items[next].focus();
            });
            const remove=button('',async event=>{
                if(!onCancel || disposed || !enabled() || id!==currentId() || !itemById(itemId) || busy() || remove.disabled)return;
                try {await onCancel(itemId,event.currentTarget);if(id===currentId())await refresh();}
                catch(error){fail(error,id);}
            },'chat-queue-remove');
            remove.setAttribute('aria-label','删除排队的消息');remove.title='删除排队的消息';
            remove.innerHTML='<svg width="12" height="12" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M10.6299 1.33496C12.0335 1.33496 13.2695 2.25996 13.666 3.60645L13.8809 4.33496H17L17.1338 4.34863C17.4369 4.41057 17.665 4.67858 17.665 5C17.665 5.32142 17.4369 5.58943 17.1338 5.65137L17 5.66504H16.6543L15.8574 14.9912C15.7177 16.629 14.3478 17.8877 12.7041 17.8877H7.2959C5.75502 17.8877 4.45439 16.7815 4.18262 15.2939L4.14258 14.9912L3.34668 5.66504H3C2.63273 5.66504 2.33496 5.36727 2.33496 5C2.33496 4.63273 2.63273 4.33496 3 4.33496H6.11914L6.33398 3.60645L6.41797 3.3584C6.88565 2.14747 8.05427 1.33496 9.37012 1.33496H10.6299ZM5.46777 14.8779L5.49121 15.0537C5.64881 15.9161 6.40256 16.5576 7.2959 16.5576H12.7041C13.6571 16.5576 14.4512 15.8275 14.5322 14.8779L15.3193 5.66504H4.68164L5.46777 14.8779ZM7.66797 12.8271V8.66016C7.66797 8.29299 7.96588 7.99528 8.33301 7.99512C8.70028 7.99512 8.99805 8.29289 8.99805 8.66016V12.8271C8.99779 13.1942 8.70012 13.4912 8.33301 13.4912C7.96604 13.491 7.66823 13.1941 7.66797 12.8271ZM11.002 12.8271V8.66016C11.002 8.29289 11.2997 7.99512 11.667 7.99512C12.0341 7.9953 12.332 8.293 12.332 8.66016V12.8271C12.3318 13.1941 12.0339 13.491 11.667 13.4912C11.2999 13.4912 11.0022 13.1942 11.002 12.8271ZM9.37012 2.66504C8.60726 2.66504 7.92938 3.13589 7.6582 3.83789L7.60938 3.98145L7.50586 4.33496H12.4941L12.3906 3.98145C12.1607 3.20084 11.4437 2.66504 10.6299 2.66504H9.37012Z"/></svg>';
            const send=button('',()=>sendNow(itemId),'chat-queue-send'),reason=node('p','chat-queue-reason');head.append(handle,preview,send,remove,menu);row.append(head,reason);
            function update(){
                const item=itemById(itemId),index=queue?.task_ids.indexOf(itemId) ?? -1,canMove=reorderable() && index>=0;
                preview.textContent=item?.message || '';preview.title=item?.message || '';
                handle.disabled=!canMove;handle.draggable=canMove;handle.hidden=(queue?.task_ids.length || 0)<2;
                remove.hidden=!onCancel;
                remove.disabled=!item || busy() || ['sending','unknown'].includes(item.queue_state);
                edit.disabled=!editable(item);edit.title=item?.edit_unavailable_reason || '';up.disabled=!canMove || index===0;down.disabled=!canMove || index===queue.task_ids.length-1;
                for(const control of actions.querySelectorAll('button'))if(control!==edit && control!==up && control!==down)control.disabled=busy() || !item;
                if(side)side.hidden=item?.can_open_side_chat!==true || !root.chatSideThread?.queuedAvailable?.();
                if(preference){
                    preference.textContent=followup==='queue'?'关闭排队':'启用队列模式';
                    preference.disabled=preference.disabled || ['sending','unknown'].includes(item?.queue_state);
                }
                const action=(queue?.action_receipts || []).find(receipt=>receipt.task_id===itemId && unsettled(receipt)),local=pendingSends.get(conversationId)?.task_id===itemId;
                send.hidden=api.status?.capabilities?.queued_message_actions!==true || typeof item?.can_send_now!=='boolean';
                send.disabled=item?.can_send_now!==true || busy();send.textContent=action?.state==='unknown'?'待确认':action?.state==='sending'?'发送中…':local?'正在确认…':item?.send_now_label || 'Steer';
                send.title=item?.send_now_unavailable_reason || '不打断模型，提交这条排队消息';
                reason.textContent=item?.send_now_unavailable_reason || action?.message || item?.edit_unavailable_reason || '';reason.hidden=!reason.textContent;
            }return {node:row,update};
        }
        function render(){
            const items=enabled() && conversationId===currentId()?queue?.items || []:[],ids=items.map(item=>item.task_id);
            for(const [id,row] of rows)if(!ids.includes(id)){if(openMenu && row.node.contains(openMenu.menu))closeMenu();row.node.remove();rows.delete(id);}
            for(const id of ids){if(!rows.has(id))rows.set(id,makeRow(id,conversationId));rows.get(id).update();}
            let anchor=null;
            for(const id of ids.slice().reverse()){
                const row=rows.get(id).node,siblings=[...list.children],index=siblings.indexOf(row);
                if(row.parentElement!==list || (siblings[index+1] || null)!==anchor){
                    const focused=doc.activeElement;list.insertBefore(row,anchor);
                    if(focused && row.contains(focused) && doc.activeElement!==focused)focused.focus();
                }
                anchor=row;
            }
            placeMenu();
            title.textContent='待执行'+(items.length?' · '+items.length:'');title.title=queue?.reorder_unavailable_reason || '';
            recovery.hidden=!queue?.editing;continueEdit.disabled=busy() || !onBeginEdit;recoveryText.textContent=queue?.editing?'有一条消息已移出队列，等待在输入框中编辑或撤销。':'';
            actionStatus.hidden=!hasPending();verify.disabled=saving || isPreparing();actionText.textContent=hasPending()?'消息提交结果正在核对，请勿重复发送。':'';
            host.hidden=!enabled() || !conversationId || (!ids.length && !queue?.editing && !status.textContent && !hasPending());icons();
        }
        return {sync,observe,refresh,get:()=>queue,getEditing:()=>queue?.editing || null,restore:restoreEdit,beginEdit:itemId=>beginEdit(itemId),isSending,isAnySending:()=>pendingSends.size>0 || [...watchedActions.values()].some(action=>action.kind!=='side_chat'),
            destroy(){unsubscribe?.();linuxQueue?.destroy();disposed=true;serial++;closeMenu();doc.removeEventListener('pointerdown',dismissOutside,true);doc.removeEventListener('focusin',dismissOutside);clearDrag();host.replaceChildren();host.hidden=true;rows.clear();}};
    }
    const api={create};if(typeof module!=='undefined' && module.exports)module.exports=api;else root.ChatTaskQueue=api;
})(typeof window!=='undefined'?window:globalThis);
