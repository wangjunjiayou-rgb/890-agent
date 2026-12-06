(function(root) {
    'use strict';
    const english={
        '复制':'Copy','已复制':'Copied','复制消息':'Copy message','回复操作':'Response actions',
        '已复制消息。':'Message copied.','复制失败，请选择回复文字后复制。':'Could not copy. Select the reply text and copy it.',
        '复制失败，请选择消息文字后复制。':'Could not copy. Select the message text and copy it.',
        '反馈':'Feedback','朗读':'Read aloud','停止朗读':'Stop reading aloud','无法朗读此回复':'Unable to read this response aloud',
        '更多操作':'More actions','回复优秀':'Good response','回复不佳':'Bad response',
        '分支到新聊天':'Branch in new chat','在新聊天中创建分支':'Branch in new chat',
        '发送反馈':'Send feedback','反馈内容':'Feedback','补充说明（可选）':'Additional details (optional)',
        '附加截图（可选）':'Attach screenshots (optional)','取消':'Cancel','提交':'Submit','关闭':'Close',
        '正在提交…':'Submitting…','反馈已发送。':'Feedback sent.','反馈已保存到本机，邮件未发出。':'Feedback saved on this device. Email was not sent.',
        '反馈提交失败。':'Could not submit feedback.','暂时无法确认提交结果。':'Could not confirm whether your feedback was submitted.'
    };
    function text(key) {return root.StudioI18n?.lang?.()==='en' ? english[key] || key : key;}
    function bind(node,key,kind='text') {
        const value=text(key);
        if(kind==='action') {node.dataset.replyI18nAction=key;node.title=value;node.setAttribute('aria-label',value);}
        else if(kind==='aria') {node.dataset.replyI18nAria=key;node.setAttribute('aria-label',value);}
        else if(kind==='placeholder') {node.dataset.replyI18nPlaceholder=key;node.placeholder=value;}
        else {node.dataset.replyI18nText=key;node.textContent=value;}
        return node;
    }
    root.addEventListener?.('studio-lang-change',()=>{
        for(const node of root.document.querySelectorAll('[data-reply-i18n-action]'))bind(node,node.dataset.replyI18nAction,'action');
        for(const node of root.document.querySelectorAll('[data-reply-i18n-aria]'))bind(node,node.dataset.replyI18nAria,'aria');
        for(const node of root.document.querySelectorAll('[data-reply-i18n-text]'))bind(node,node.dataset.replyI18nText);
        for(const node of root.document.querySelectorAll('[data-reply-i18n-placeholder]'))bind(node,node.dataset.replyI18nPlaceholder,'placeholder');
    });
    const paths={
        feedback:'M10 3 6 9v8h8l3-6V9h-6l1-5Zm-7 7v7 M14 20l2-3m3-9h2v7h-2',
        play:'M11 5 6 9H3v6h3l5 4ZM15 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12',
        stop:'M6 6h12v12H6Z',
        more:'M4 12h.1m7.9 0h.1m7.9 0h.1',
        up:'M7 10 12 3c1.5 0 2 1.5 1.5 3L13 9h6c1.2 0 2 1 1.7 2.3l-2 7c-.2 1-1 1.7-2 1.7H7Zm-4 0h4v10H3Z',
        down:'M7 14l5 7c1.5 0 2-1.5 1.5-3l-.5-3h6c1.2 0 2-1 1.7-2.3l-2-7c-.2-1-1-1.7-2-1.7H7ZM3 4h4v10H3Z',
        branch:'M3 12h4c4 0 4-6 8-6h5m-4-4 4 4-4 4M9 14c2 0 3 4 6 4h5m-4-4 4 4-4 4'
    };
    function create({doc,getConversation,canBranch,onBranch,onFeedback,notify}) {
        const win=doc.defaultView, speech=win.speechSynthesis;
        let voice=null,reading=null,menu=null,anchor=null;
        function closeMenu(focus=false) {
            if(!menu)return;
            const previous=anchor;menu.remove();menu=null;anchor=null;
            previous.setAttribute('aria-expanded','false');
            if(focus && previous.isConnected)previous.focus({preventScroll:true});
        }
        function showMenu(trigger,choices) {
            if(anchor===trigger){closeMenu(true);return;}
            closeMenu();anchor=trigger;trigger.setAttribute('aria-expanded','true');
            menu=doc.createElement('div');menu.className='chat-reply-menu';menu.popover='manual';menu.setAttribute('role','menu');
            for(const [label,ariaLabel,icon,activate] of choices) {
                const item=doc.createElement('button');item.type='button';item.setAttribute('role','menuitem');
                if(ariaLabel)bind(item,ariaLabel,'aria');
                item.append(drawIcon(icon),bind(doc.createElement('span'),label));
                item.addEventListener('click',()=>{closeMenu(true);activate();});menu.append(item);
            }
            menu.addEventListener('keydown',event=>{
                const items=[...menu.children],index=items.indexOf(doc.activeElement);
                if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeMenu(true);}
                else if(event.key==='Tab')closeMenu(true);
                else if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){
                    event.preventDefault();items[event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowDown'?1:-1)+items.length)%items.length].focus();
                }
            });
            doc.body.append(menu);menu.showPopover();
            const rect=trigger.getBoundingClientRect(),box=menu.getBoundingClientRect(),zoom=menu.currentCSSZoom || 1;
            menu.style.left=Math.max(4,Math.min(rect.left,win.innerWidth-box.width-4))/zoom+'px';
            const gap=4*zoom;
            menu.style.top=(rect.bottom+gap+box.height<=win.innerHeight?rect.bottom+gap:Math.max(4,rect.top-box.height-gap))/zoom+'px';
            menu.firstElementChild.focus({preventScroll:true});
        }
        doc.addEventListener('pointerdown',event=>{if(menu && !menu.contains(event.target) && !anchor.contains(event.target))closeMenu();},true);
        doc.addEventListener('scroll',event=>{if(menu && !menu.contains(event.target))closeMenu();},true);
        win.addEventListener('resize',()=>closeMenu());
        function drawIcon(kind) {
            const svg=doc.createElementNS('http://www.w3.org/2000/svg','svg'),path=doc.createElementNS(svg.namespaceURI,'path');
            svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');svg.setAttribute('aria-hidden','true');
            if(kind==='more')path.setAttribute('stroke-width','3');
            path.setAttribute('d',paths[kind]);svg.append(path);return svg;
        }
        function iconButton(kind,label,run) {
            const button=doc.createElement('button');button.type='button';button.className='chat-workspace-button chat-workspace-icon-button';
            button.dataset.replyAction=kind;bind(button,label,'action');
            button.append(drawIcon(kind));
            button.addEventListener('click',()=>run(button));
            if(kind!=='play'){
                button.setAttribute('aria-haspopup','menu');button.setAttribute('aria-expanded','false');
                button.addEventListener('keydown',event=>{if(event.key==='ArrowDown'){event.preventDefault();if(anchor!==button)run(button);}});
            }
            return button;
        }
        function refresh() {
            const conversation=getConversation();
            if(reading && reading.conversationId!==conversation?.id)stopReading();
            if(menu && !anchor.isConnected)closeMenu();
            for(const button of doc.querySelectorAll('.chat-workspace-actions [data-reply-action]')){
                const id=button.closest('.chat-workspace-actions').dataset.messageId;
                if(button.dataset.replyAction==='more'){
                    button.hidden=!canBranch(conversation,id,button.dataset.sourceTaskId);
                    if(button.hidden && anchor===button)closeMenu();
                } else if(button.dataset.replyAction==='play'){
                    const active=reading?.messageId===id && reading.conversationId===conversation?.id;
                    button.hidden=!voice && !active;bind(button,active?'停止朗读':'朗读','action');
                    button.setAttribute('aria-pressed',String(active));button.querySelector('path').setAttribute('d',active?paths.stop:paths.play);
                }
            }
        }
        function chooseVoice() {
            const voices=(speech?.getVoices() || []).filter(item=>item.localService);
            const language=(doc.documentElement.lang || win.navigator.language || '').split('-')[0].toLowerCase();
            voice=voices.find(item=>item.lang.toLowerCase().split(/[-_]/)[0]===language) || voices.find(item=>item.default) || voices[0] || null;
            refresh();
        }
        function stopReading() {if(reading){reading=null;speech.cancel();}}
        function read(message,bubble,conversationId) {
            const toggle=reading?.messageId===message.id && reading.conversationId===conversationId;
            stopReading();refresh();
            if(toggle || !voice)return;
            const body=bubble.querySelector('.chat-markdown');
            const content=(root.ChatSelectionCopy?.contents(body)?.plainText || body?.innerText || message.content).trim();
            if(!content)return;
            const chunks=content.match(/[^。！？.!?\n]{1,180}[。！？.!?\n]*|[。！？.!?\n]+/gu) || [content];
            const state={conversationId,messageId:message.id,voice};reading=state;refresh();
            function next(){
                if(reading!==state)return;
                if(!chunks.length){reading=null;refresh();return;}
                const utterance=new win.SpeechSynthesisUtterance(chunks.shift());utterance.voice=state.voice;
                utterance.onend=next;
                utterance.onerror=()=>{if(reading===state){reading=null;refresh();notify(text('无法朗读此回复'));}};
                state.utterance=utterance;speech.speak(utterance);
            }
            next();
        }
        function append(controls,message,bubble,conversationId) {
            controls.dataset.messageId=message.id;
            const current=()=>getConversation()?.id===conversationId && controls.isConnected;
            controls.append(iconButton('feedback','反馈',btn=>{
                if(current())showMenu(btn,[['回复优秀','up'],['回复不佳','down']].map(([rating,icon])=>[rating,null,icon,()=>{if(current())onFeedback({rating,conversationId,messageId:message.id});}]));
            }));
            if(speech && win.SpeechSynthesisUtterance){
                const play=iconButton('play','朗读',()=>{if(current())read(message,bubble,conversationId);});play.hidden=!voice;controls.append(play);
            }
            const taskId=message.fork_origin?.task_id || message.local_agent_task_id || '';
            const allowed=()=>current() && canBranch(getConversation(),message.id,taskId);
            const more=iconButton('more','更多操作',btn=>{
                if(allowed())showMenu(btn,[['分支到新聊天','在新聊天中创建分支','branch',()=>{if(allowed())onBranch(getConversation(),message.id);}]]);
            });more.dataset.sourceTaskId=taskId;more.hidden=!canBranch(getConversation(),message.id,taskId);controls.append(more);
        }
        speech?.addEventListener('voiceschanged',chooseVoice);win.addEventListener('studio-lang-change',chooseVoice);chooseVoice();
        win.addEventListener('pagehide',()=>{closeMenu();stopReading();});
        return {append,refresh};
    }
    root.ChatResponseActions={create,bind,text};
})(typeof window==='undefined'?globalThis:window);
