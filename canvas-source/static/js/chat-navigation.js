(function(root) {
    'use strict';
    const validId=value=>typeof value==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
    const stateKey='chatNavigation';
    function readRoute(href) {
        const url=new URL(href),value=url.searchParams.get('conversation');
        return {present:value!==null,id:validId(value)?value:''};
    }
    function appLink(href,id) {
        if(!validId(id))return '';
        const url=new URL('/',href);url.searchParams.set('page','gpt-chat');url.searchParams.set('conversation',id);return url.href;
    }
    function create({window:win=root,routeWindow=win,getCurrentId,getRecent=()=>[],cycleSidebar=()=>false,onOpen,onHome,
        notify=()=>{},isActive=()=>true,onChange=()=>{}}) {
        const doc=win.document,initialRoute=readRoute(routeWindow.location.href);
        const session=(win.crypto || root.crypto).randomUUID();
        let entries=[],index=-1,pending=null,revision=0,disposed=false,travelling=null,initialTaken=false;
        const chatHistoryKeys=[];
        const current=()=>validId(getCurrentId())?getCurrentId():'';
        function changed() {onChange({canBack:index>0,canForward:index>=0 && index<entries.length-1});}
        function write(id,replace) {
            const url=new URL(routeWindow.location.href);
            if(id)url.searchParams.set('conversation',id);else url.searchParams.delete('conversation');
            const state={...routeWindow.history.state,[stateKey]:{session,index}};
            routeWindow.history[replace?'replaceState':'pushState'](state,'',url.href);
            chatHistoryKeys[index]=routeWindow.navigation?.currentEntry?.key;
        }
        function commit(id=current(),{replace=false}={}) {
            if(disposed || id!=='' && !validId(id))return false;
            if(pending && pending.id===id) {entries[index]=id;write(id,true);changed();return true;}
            pending=null;revision++;
            if(index<0) {index=0;entries=[id];replace=true;}
            else if(entries[index]===id)replace=true;
            else if(replace)entries[index]=id;
            else {entries=entries.slice(0,index+1);entries.push(id);index++;}
            write(id,replace);changed();return true;
        }
        async function pop(event) {
            if(disposed)return;
            const position=event.state?.[stateKey];
            if(position?.session!==session || !Number.isInteger(position.index) || position.index<0 || position.index>=entries.length)return;
            // A workspace switch can create a history entry for the same chat.
            if(travelling===null && !pending && index===position.index && entries[index]===current())return;
            const superseded=travelling!==null && travelling!==revision;
            travelling=null;index=position.index;
            if(superseded) {entries[index]=current();write(current(),true);changed();return;}
            const id=entries[index],request=++revision;pending={id,request};changed();
            try {
                await (id?onOpen(id):onHome());
                if(request!==revision || disposed)return;
                if(current()!==id)throw new Error('目标聊天未能打开。');
            } catch(_) {
                if(request!==revision || disposed)return;
                entries[index]=current();write(current(),true);notify('目标聊天未能打开，已保留当前聊天。');
            } finally {if(pending?.request===request)pending=null;changed();}
        }
        function travel(offset) {
            if(disposed || travelling!==null || index<0 || index+offset<0 || index+offset>=entries.length)return false;
            travelling=revision;
            // Workspace and iframe navigation can sit between two chat entries.
            const navigation=routeWindow.navigation, key=chatHistoryKeys[index+offset];
            if(key && navigation.entries().some(entry=>entry.key===key)){
                navigation.traverseTo(key).finished.catch(()=>{travelling=null;});
            } else routeWindow.history.go(offset);
            return true;
        }
        function recent() {
            return [...new Map(getRecent().filter(item=>item && !item.archived && validId(item.id)).map(item=>[item.id,item])).values()];
        }
        async function openRecent(position) {
            const target=recent()[position];if(!target || disposed)return false;
            try {await onOpen(target.id);return current()===target.id;}
            catch(_) {notify('聊天未能打开，请稍后重试。');return false;}
        }
        function adjacent(offset) {
            const items=recent(),at=items.findIndex(item=>item.id===current());
            return openRecent(at<0 ? (offset>0?0:items.length-1) : at+offset);
        }
        async function copyLink(id=current()) {
            const link=appLink(routeWindow.location.href,id);if(!link)return false;
            const english=win.StudioI18n?.lang?.()==='en';
            try {await win.navigator.clipboard.writeText(link);notify(english?'Chat link copied.':'已复制聊天应用链接。','info');return true;}
            catch(_) {notify(english?'Could not copy the link. Check your browser clipboard permissions.':'链接未能复制，请检查浏览器剪贴板权限。');return false;}
        }
        function keyboard(event) {
            if(disposed || !isActive() || event.defaultPrevented || event.isComposing || event.keyCode===229 || event.getModifierState?.('AltGraph') || doc.querySelector('dialog[open]'))return;
            const nodes=event.composedPath?.() || [event.target];
            const editing=nodes.some(node=>node?.isContentEditable || node?.closest?.('input,textarea,select,[contenteditable],.cm-editor,.monaco-editor,.xterm,[role="textbox"]'));
            const mac=/Mac|iPhone|iPad/.test(win.navigator.userAgentData?.platform || win.navigator.platform || '');
            const primary=mac?event.metaKey && !event.ctrlKey:event.ctrlKey && !event.metaKey;
            if(!primary || event.shiftKey)return;
            if(event.altKey && ['[',']','ArrowLeft','ArrowRight'].includes(event.key)){
                const inComposer=nodes.some(node=>node?.closest?.('#messageInput'));
                if((!editing || inComposer) && cycleSidebar(event.key==='[' || event.key==='ArrowLeft'?-1:1))event.preventDefault();
                return;
            }
            if(editing || event.repeat)return;
            let handled=false;
            if(event.altKey && /^[1-6]$/.test(event.key)) {
                const position=Number(event.key)-1;if(recent()[position]) {openRecent(position);handled=true;}
            } else if(!mac && !event.altKey && ['[',']'].includes(event.key))handled=travel(event.key==='['?-1:1);
            if(handled)event.preventDefault();
        }
        routeWindow.addEventListener('popstate',pop);doc.addEventListener('keydown',keyboard);
        return {initialRoute,takeInitialRoute:()=>{if(initialTaken)return null;initialTaken=true;return {...initialRoute};},commit,back:()=>travel(-1),forward:()=>travel(1),recent,openRecent,
            previousRecent:()=>adjacent(-1),nextRecent:()=>adjacent(1),copyLink,
            canBack:()=>index>0,canForward:()=>index>=0 && index<entries.length-1,
            dispose:()=>{disposed=true;revision++;pending=null;routeWindow.removeEventListener('popstate',pop);doc.removeEventListener('keydown',keyboard);}};
    }
    const api={create,readRoute,appLink};
    if(typeof module!=='undefined' && module.exports)module.exports=api;else root.ChatNavigation=api;
})(typeof window!=='undefined'?window:globalThis);
