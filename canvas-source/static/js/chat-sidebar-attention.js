(function(root) {
    'use strict';
    const id=value=>typeof value==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
    function next(items,currentId) {
        const ordered=items.filter(item=>id(item?.id) && ['waiting','unread'].includes(item.state))
            .sort((a,b)=>(a.state==='waiting'?0:1)-(b.state==='waiting'?0:1) || b.updated_at-a.updated_at || a.id.localeCompare(b.id));
        const index=ordered.findIndex(item=>item.id===currentId);
        const target=ordered[index+1] || ordered[0];
        return target && target.id!==currentId ? target : null;
    }
    function create({document:doc=root.document,getContext,getCurrentId,onOpen,onChange=()=>{},notify=()=>{},isActive=()=>true,storage=doc.defaultView.localStorage}) {
        const win=doc.defaultView,make=(tag,cls,text)=>{const node=doc.createElement(tag);node.className=cls;if(text!==undefined)node.textContent=text;return node;};
        const dialog=make('dialog','chat-rail-dialog chat-rename-dialog'),title=make('h2','','清除所有未读标记？');
        const message=make('p','','这会将所有聊天和定时任务更新标记为已读。'),label=make('label','chat-attention-skip'),skip=make('input','');skip.type='checkbox';
        label.append(skip,make('span','','不再询问'));dialog.setAttribute('aria-label','清除所有未读标记');
        const actions=make('div','chat-rail-dialog-actions'),cancel=make('button','chat-rail-action','取消'),confirm=make('button','chat-rail-action primary','清除全部');
        cancel.type=confirm.type='button';actions.append(cancel,confirm);dialog.append(title,message,label,actions);doc.body.append(dialog);
        let disposed=false,pending=false,navigating=false,resolveDialog=null,dialogContext=null,returnFocus=null,timer=null;
        const current=context=>!disposed && getContext()?.available===true && getContext()?.api===context.api && getContext()?.owner===context.owner && getContext()?.contextKey===context.contextKey;
        const available=()=>!disposed && getContext()?.available===true;
        function finish(accepted,focus=true) {
            const resolve=resolveDialog,context=dialogContext,target=returnFocus;resolveDialog=null;dialogContext=null;returnFocus=null;
            if(timer!==null)win.clearInterval(timer);timer=null;
            if(dialog.open)dialog.close();
            if(focus && context && current(context) && target?.isConnected)target.focus({preventScroll:true});
            resolve?.(accepted);
        }
        function sync(){if(dialogContext && !current(dialogContext))finish(false,false);}
        function ask(context) {
            if(doc.querySelector('dialog[open]'))return Promise.resolve(false);
            returnFocus=doc.activeElement;dialogContext=context;skip.checked=false;dialog.showModal();cancel.focus();
            timer=win.setInterval(sync,100);
            return new Promise(resolve=>{resolveDialog=resolve;});
        }
        async function clearAll() {
            if(pending || !available())return false;
            pending=true;const context={...getContext()};
            try {
                const snapshot=await context.api.call('/sidebar/unreads',{refreshToken:false});
                if(!current(context))return false;
                if(!id(snapshot.owner) || !/^[a-f0-9]{32}$/.test(snapshot.snapshot_id) || !['conversations','schedule_runs','unavailable'].every(key=>Number.isSafeInteger(snapshot[key]) && snapshot[key]>=0))throw new Error('未读信息尚未确认，请重新读取。');
                const key='890-skip-clear-all-unreads-confirmation:'+snapshot.owner;
                let skipped=false;try{skipped=storage?.getItem(key)==='true';}catch(_){}
                if(!skipped && !await ask(context))return false;
                if(!current(context))return false;
                if(!skipped && skip.checked)try{storage?.setItem(key,'true');}catch(_){}
                // One explicit operation; transport uncertainty is never automatically replayed.
                const receipt=await context.api.call('/sidebar/unreads/clear',{method:'POST',body:{snapshot_id:snapshot.snapshot_id},refreshToken:false});
                if(!current(context))return false;
                if(receipt.owner!==snapshot.owner || receipt.snapshot_id!==snapshot.snapshot_id || !Array.isArray(receipt.results) || !['cleared','conflicts','failed'].every(key=>Number.isSafeInteger(receipt[key]) && receipt[key]>=0))throw new Error('已读结果尚未确认，请重新读取。');
                await onChange(receipt);
                if(current(context))notify(receipt.conflicts || receipt.failed ? `已清除 ${receipt.cleared} 项未读标记；${receipt.conflicts} 项已有新结果，${receipt.failed} 项未能处理。` : '已清除所有未读标记。');
                return true;
            } catch(error) {
                if(current(context))notify(error?.message || '未读状态未能确认，请重新读取；不会自动重试。');
                return false;
            } finally {pending=false;}
        }
        async function nextAttention() {
            if(navigating || !available())return false;
            navigating=true;const context={...getContext()},currentId=getCurrentId();
            try {
                const response=await context.api.call('/sidebar/attention',{refreshToken:false});
                if(!current(context) || getCurrentId()!==currentId)return false;
                if(!id(response.owner) || !Array.isArray(response.items) || response.items.some(item=>!id(item?.id) || !['waiting','unread'].includes(item.state) || !Number.isFinite(item.updated_at)))throw new Error('待处理聊天尚未确认，请重新读取。');
                const target=next(response.items,currentId);
                if(!target)return false;
                await onOpen(target.id);return true;
            } catch(error){if(current(context))notify(error?.message || '待处理聊天未能读取。');return false;}
            finally {navigating=false;}
        }
        function key(event) {
            if(!available() || !isActive() || event.defaultPrevented || event.repeat || event.isComposing || event.getModifierState?.('AltGraph') || doc.querySelector('dialog[open]'))return;
            const nodes=event.composedPath?.() || [event.target];
            if(nodes.some(node=>node?.isContentEditable || node?.closest?.('input,textarea,select,[contenteditable],.cm-editor,.monaco-editor,.xterm,[role="textbox"]')))return;
            const mac=/Mac|iPhone|iPad/.test(win.navigator?.userAgentData?.platform || win.navigator?.platform || '');
            const primary=mac?event.metaKey && !event.ctrlKey:event.ctrlKey && !event.metaKey;
            if(primary && event.altKey && !event.shiftKey && event.key.toLowerCase()==='a'){event.preventDefault();nextAttention();}
            else if(win.AgentSettings?.desktopShortcuts?.() && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && event.key==='Escape'){event.preventDefault();clearAll();}
        }
        function dispose(){if(disposed)return;disposed=true;finish(false,false);doc.removeEventListener('keydown',key);win.removeEventListener('pagehide',hide);dialog.remove();}
        function hide(event){if(!event.persisted)dispose();}
        cancel.addEventListener('click',()=>finish(false));confirm.addEventListener('click',()=>finish(true));
        dialog.addEventListener('cancel',event=>{event.preventDefault();finish(false);});
        doc.addEventListener('keydown',key);win.addEventListener('pagehide',hide);
        return {clearAll,nextAttention,available,sync,dispose};
    }
    const api={create,next};if(typeof module!=='undefined' && module.exports)module.exports=api;else root.ChatSidebarAttention=api;
})(typeof window!=='undefined'?window:globalThis);
