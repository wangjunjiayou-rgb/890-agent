(function(){
    'use strict';

    const PROVIDER = 'promo890';
    const MODEL = 'gpt-5.6-luna';
    const MODEL_LABEL = 'GPT-5.6 Luna';
    const USER_KEY = 'gpt_chat_browser_user';
    const LAST_CONVERSATION_KEY = 'gpt_chat_last_conversation_v1';
    const WIDTH_KEY = 'canvas_chat_width_v1';
    const MAX_ATTACHMENTS = 20;
    const MAX_FILE_BYTES = 50 * 1024 * 1024;
    const MIN_WIDTH = 320;
    const MAX_WIDTH = 760;
    const DEFAULT_WIDTH = 420;

    const $ = id => document.getElementById(id);
    const els = {};
    let userId = '';
    let conversations = [];
    let currentConversation = null;
    let pendingAttachments = [];
    let initialized = false;
    let streaming = false;
    let uploading = false;
    let preferredWidth = DEFAULT_WIDTH;
    let resizeFrame = 0;
    let pendingResizeWidth = 0;

    function makeId(){
        if(window.crypto?.randomUUID) return window.crypto.randomUUID().replaceAll('-', '');
        return `browser_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    }

    function getUserId(){
        let value = localStorage.getItem(USER_KEY) || '';
        if(!value){
            value = makeId();
            localStorage.setItem(USER_KEY, value);
        }
        return value;
    }

    function requestHeaders(json = false){
        const headers = {'X-User-ID': userId};
        if(json) headers['Content-Type'] = 'application/json';
        return headers;
    }

    async function parseResponse(response){
        let data = null;
        try { data = await response.json(); } catch(_error) { data = null; }
        if(!response.ok) throw new Error(data?.detail || data?.message || `请求失败（${response.status}）`);
        return data || {};
    }

    function refreshIcons(){
        window.lucide?.createIcons?.();
    }

    function setStatus(message = '', isError = false){
        els.status.textContent = message;
        els.status.classList.toggle('error', Boolean(isError));
    }

    function escapeTime(value){
        const stamp = Number(value || 0);
        if(!stamp) return '';
        const date = new Date(stamp);
        if(Number.isNaN(date.getTime())) return '';
        return date.toLocaleString('zh-CN', {month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit'});
    }

    function isImageAttachment(item){
        return item?.kind === 'image' || String(item?.mime || '').startsWith('image/');
    }

    function attachmentName(item){
        return String(item?.name || item?.url || '附件').trim() || '附件';
    }

    function appendIcon(parent, name){
        const icon = document.createElement('i');
        icon.setAttribute('data-lucide', name);
        parent.appendChild(icon);
        return icon;
    }

    function appendAttachmentPreview(parent, item, compact = false){
        const chip = document.createElement('div');
        chip.className = compact ? 'canvas-chat-pending-preview' : (isImageAttachment(item) ? 'canvas-chat-bubble-image' : 'canvas-chat-file-chip');
        if(isImageAttachment(item)){
            const image = document.createElement('img');
            image.src = item.url;
            image.alt = attachmentName(item);
            image.loading = 'lazy';
            if(!compact) image.className = 'canvas-chat-bubble-thumb';
            chip.appendChild(image);
        }else{
            appendIcon(chip, 'file-text');
            const label = document.createElement('span');
            label.textContent = attachmentName(item);
            chip.appendChild(label);
        }
        parent.appendChild(chip);
        return chip;
    }

    function scrollToBottom(){
        requestAnimationFrame(() => { els.messages.scrollTop = els.messages.scrollHeight; });
    }

    function renderEmpty(){
        els.messages.replaceChildren();
        const empty = document.createElement('div');
        empty.className = 'canvas-chat-empty';
        appendIcon(empty, 'message-square');
        const title = document.createElement('strong');
        title.textContent = '开始新对话';
        const hint = document.createElement('span');
        hint.textContent = `固定使用 ${MODEL_LABEL}，可发送文字、图片和文档附件。`;
        empty.append(title, hint);
        els.messages.appendChild(empty);
        refreshIcons();
    }

    function appendMessage(message, options = {}){
        const role = message?.role === 'user' ? 'user' : 'assistant';
        const row = document.createElement('div');
        row.className = `canvas-chat-message-row ${role}`;
        const bubble = document.createElement('div');
        bubble.className = `canvas-chat-bubble${options.error ? ' error' : ''}${options.streaming ? ' streaming' : ''}`;
        const content = document.createElement('div');
        content.className = 'canvas-chat-message-text';
        content.textContent = String(message?.content || '');
        bubble.appendChild(content);

        const attachments = Array.isArray(message?.attachments) ? message.attachments : [];
        const legacyImages = [];
        if(message?.image_url) legacyImages.push({url:message.image_url, kind:'image', name:'生成图片'});
        if(Array.isArray(message?.image_urls)) message.image_urls.forEach(url => legacyImages.push({url, kind:'image', name:'生成图片'}));
        if(attachments.length || legacyImages.length){
            const list = document.createElement('div');
            list.className = 'canvas-chat-bubble-attachments';
            [...attachments, ...legacyImages].forEach(item => appendAttachmentPreview(list, item));
            bubble.appendChild(list);
        }
        row.appendChild(bubble);
        els.messages.appendChild(row);
        refreshIcons();
        scrollToBottom();
        return {row, bubble, content};
    }

    function renderMessages(){
        els.title.textContent = currentConversation?.title || '新对话';
        const messages = Array.isArray(currentConversation?.messages) ? currentConversation.messages : [];
        if(!messages.length){
            renderEmpty();
            return;
        }
        els.messages.replaceChildren();
        messages.filter(message => message?.role !== 'system').forEach(message => appendMessage(message));
        scrollToBottom();
    }

    function rememberConversation(id){
        if(id) localStorage.setItem(LAST_CONVERSATION_KEY, id);
        else localStorage.removeItem(LAST_CONVERSATION_KEY);
    }

    async function loadConversation(id){
        if(streaming || !id) return;
        const data = await fetch(`/api/conversations/${encodeURIComponent(id)}`, {headers:requestHeaders()}).then(parseResponse);
        currentConversation = data.conversation || null;
        rememberConversation(currentConversation?.id || '');
        renderMessages();
        setHistoryOpen(false);
    }

    async function deleteConversation(id){
        if(streaming || !id) return;
        await fetch(`/api/conversations/${encodeURIComponent(id)}`, {method:'DELETE', headers:requestHeaders()}).then(parseResponse);
        if(currentConversation?.id === id){
            currentConversation = null;
            rememberConversation('');
            renderMessages();
        }
        await loadConversations();
    }

    function renderHistory(){
        els.historyList.replaceChildren();
        if(!conversations.length){
            const empty = document.createElement('div');
            empty.className = 'canvas-chat-history-empty';
            empty.textContent = '暂无历史对话';
            els.historyList.appendChild(empty);
            return;
        }
        conversations.forEach(item => {
            const row = document.createElement('div');
            row.className = `canvas-chat-thread${item.id === currentConversation?.id ? ' active' : ''}`;
            const open = document.createElement('button');
            open.type = 'button';
            open.className = 'canvas-chat-thread-main';
            open.disabled = streaming;
            const title = document.createElement('strong');
            title.className = 'canvas-chat-thread-title';
            title.textContent = item.title || '新对话';
            const preview = document.createElement('span');
            preview.className = 'canvas-chat-thread-preview';
            preview.textContent = item.last_message || escapeTime(item.updated_at) || '暂无消息';
            open.append(title, preview);
            open.addEventListener('click', () => loadConversation(item.id).catch(error => setStatus(error.message, true)));
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'canvas-chat-thread-delete';
            remove.title = '删除对话';
            remove.setAttribute('aria-label', '删除对话');
            remove.disabled = streaming;
            appendIcon(remove, 'trash-2');
            remove.addEventListener('click', event => {
                event.stopPropagation();
                deleteConversation(item.id).catch(error => setStatus(error.message, true));
            });
            row.append(open, remove);
            els.historyList.appendChild(row);
        });
        refreshIcons();
    }

    async function loadConversations(){
        const data = await fetch('/api/conversations', {headers:requestHeaders()}).then(parseResponse);
        conversations = Array.isArray(data.conversations) ? data.conversations : [];
        renderHistory();
        return conversations;
    }

    async function createConversation(){
        if(streaming) return;
        const data = await fetch('/api/conversations', {
            method:'POST',
            headers:requestHeaders(true),
            body:JSON.stringify({title:'新对话'}),
        }).then(parseResponse);
        currentConversation = data.conversation || null;
        rememberConversation(currentConversation?.id || '');
        renderMessages();
        setHistoryOpen(false);
        setStatus('');
        await loadConversations();
        els.input.focus();
    }

    function setHistoryOpen(open){
        const next = Boolean(open) && !streaming;
        els.history.classList.toggle('open', next);
        els.history.setAttribute('aria-hidden', String(!next));
        els.historyToggle.setAttribute('aria-expanded', String(next));
        if(next) loadConversations().catch(error => setStatus(error.message, true));
    }

    function renderPendingAttachments(){
        els.attachmentStrip.replaceChildren();
        els.attachmentStrip.classList.toggle('has-items', pendingAttachments.length > 0);
        pendingAttachments.forEach((item, index) => {
            const chip = document.createElement('div');
            chip.className = `canvas-chat-pending-attachment ${isImageAttachment(item) ? 'is-image' : 'is-file'}`;
            appendAttachmentPreview(chip, item, true);
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'canvas-chat-pending-remove';
            remove.title = '移除附件';
            remove.setAttribute('aria-label', `移除 ${attachmentName(item)}`);
            remove.disabled = streaming || uploading;
            appendIcon(remove, 'x');
            remove.addEventListener('click', () => {
                pendingAttachments.splice(index, 1);
                renderPendingAttachments();
                if(pendingAttachments.length) setStatus(`已添加 ${pendingAttachments.length} 个附件`);
                else setStatus('');
            });
            chip.appendChild(remove);
            els.attachmentStrip.appendChild(chip);
        });
        refreshIcons();
    }

    function setBusy(){
        const busy = streaming || uploading;
        els.send.disabled = busy;
        els.attach.disabled = busy || pendingAttachments.length >= MAX_ATTACHMENTS;
        els.fileInput.disabled = busy || pendingAttachments.length >= MAX_ATTACHMENTS;
        els.newButton.disabled = streaming;
        els.historyToggle.disabled = streaming;
        renderPendingAttachments();
        renderHistory();
    }

    async function uploadFiles(fileList){
        if(streaming || uploading) return;
        const available = MAX_ATTACHMENTS - pendingAttachments.length;
        if(available <= 0){
            setStatus(`最多添加 ${MAX_ATTACHMENTS} 个附件`, true);
            return;
        }
        const selected = [...fileList].slice(0, available);
        const oversized = selected.find(file => file.size > MAX_FILE_BYTES);
        if(oversized){
            setStatus(`${oversized.name} 超过 50MB`, true);
            return;
        }
        if(!selected.length) return;
        uploading = true;
        setBusy();
        setStatus('正在上传附件…');
        try{
            const form = new FormData();
            selected.forEach(file => form.append('files', file));
            const data = await fetch('/api/ai/upload', {method:'POST', body:form}).then(parseResponse);
            pendingAttachments.push(...(data.files || []).slice(0, available));
            if(pendingAttachments.length) setStatus(`已添加 ${pendingAttachments.length} 个附件`);
            else setStatus('');
        }catch(error){
            setStatus(error.message || '附件上传失败', true);
        }finally{
            uploading = false;
            els.fileInput.value = '';
            setBusy();
        }
    }

    function hasUploadFiles(items){
        return [...(items || [])].some(item => item.kind === 'file');
    }

    function bindComposerDrop(){
        const composer = els.input.closest('.canvas-chat-composer');
        if(!composer) return;
        composer.addEventListener('dragover', event => {
            if(streaming || uploading || !hasUploadFiles(event.dataTransfer?.items)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
            composer.classList.add('drag-over');
        });
        composer.addEventListener('dragleave', event => {
            if(!composer.contains(event.relatedTarget)) composer.classList.remove('drag-over');
        });
        composer.addEventListener('drop', event => {
            if(streaming || uploading || !hasUploadFiles(event.dataTransfer?.items)) return;
            event.preventDefault();
            composer.classList.remove('drag-over');
            uploadFiles(event.dataTransfer?.files);
        });
    }

    function handlePasteUpload(event){
        if(streaming || uploading) return;
        const files = [...(event.clipboardData?.items || [])]
            .filter(item => item.kind === 'file')
            .map(item => item.getAsFile())
            .filter(Boolean);
        if(files.length) uploadFiles(files);
    }

    function autoGrow(){
        els.input.style.height = 'auto';
        els.input.style.height = `${Math.min(180, Math.max(72, els.input.scrollHeight))}px`;
    }

    function consumeSseBlock(block, onEvent){
        const data = block.split(/\r?\n/)
            .filter(line => line.startsWith('data:'))
            .map(line => line.slice(5).trimStart())
            .join('\n');
        if(!data || data === '[DONE]') return;
        try { onEvent(JSON.parse(data)); } catch(_error) { /* Ignore malformed upstream chunks. */ }
    }

    async function sendMessage(){
        const message = els.input.value.trim();
        if(!message || streaming || uploading) return;

        const attachments = pendingAttachments.map(item => ({...item}));
        pendingAttachments = [];
        els.input.value = '';
        autoGrow();
        renderPendingAttachments();
        setStatus(`${MODEL_LABEL} 正在回复…`);

        const localUserMessage = {role:'user', content:message, attachments};
        if(!currentConversation) currentConversation = {id:'', title:'新对话', messages:[]};
        currentConversation.messages = Array.isArray(currentConversation.messages) ? currentConversation.messages : [];
        currentConversation.messages.push(localUserMessage);
        if(currentConversation.messages.length === 1) currentConversation.title = message.slice(0, 28) || '新对话';
        renderMessages();
        const assistant = appendMessage({role:'assistant', content:''}, {streaming:true});

        streaming = true;
        setBusy();
        let fullText = '';
        let completed = false;
        try{
            const response = await fetch('/api/chat/stream', {
                method:'POST',
                headers:requestHeaders(true),
                body:JSON.stringify({
                    conversation_id:currentConversation.id || '',
                    message,
                    system_prompt:'',
                    provider:PROVIDER,
                    model:MODEL,
                    mode:'chat',
                    reference_images:attachments,
                }),
            });
            if(!response.ok){
                const data = await parseResponse(response);
                throw new Error(data?.detail || '发送失败');
            }
            if(!response.body) throw new Error('浏览器不支持流式响应');

            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            const handleEvent = event => {
                if(event.type === 'meta' && event.conversation){
                    currentConversation.id = event.conversation.id || currentConversation.id;
                    currentConversation.title = event.conversation.title || currentConversation.title;
                    rememberConversation(currentConversation.id);
                    els.title.textContent = currentConversation.title || '新对话';
                }else if(event.type === 'delta'){
                    fullText += String(event.delta || '');
                    assistant.content.textContent = fullText;
                    scrollToBottom();
                }else if(event.type === 'error'){
                    throw new Error(event.detail || '对话请求失败');
                }else if(event.type === 'done'){
                    completed = true;
                    currentConversation = event.conversation || currentConversation;
                    rememberConversation(currentConversation?.id || '');
                }
            };

            while(true){
                const {value, done} = await reader.read();
                buffer += decoder.decode(value || new Uint8Array(), {stream:!done});
                const blocks = buffer.split(/\r?\n\r?\n/);
                buffer = blocks.pop() || '';
                blocks.forEach(block => consumeSseBlock(block, handleEvent));
                if(done) break;
            }
            if(buffer.trim()) consumeSseBlock(buffer, handleEvent);
            if(!completed && !fullText) throw new Error('接口返回了空回复');
            assistant.bubble.classList.remove('streaming');
            if(completed) renderMessages();
            setStatus('');
            loadConversations().catch(() => {});
        }catch(error){
            assistant.bubble.classList.remove('streaming');
            assistant.bubble.classList.add('error');
            assistant.content.textContent = fullText || `发送失败：${error.message || '未知错误'}`;
            setStatus(error.message || '发送失败', true);
        }finally{
            streaming = false;
            setBusy();
            scrollToBottom();
            els.input.focus();
        }
    }

    function getViewportWidth(){
        const visualWidth = Number(window.visualViewport?.width || 0);
        return Math.max(0, visualWidth || Number(window.innerWidth || 0));
    }

    function availablePanelWidth(){
        return Math.max(0, Math.min(MAX_WIDTH, getViewportWidth() - 12));
    }

    function appliedPanelWidth(value){
        const max = availablePanelWidth();
        if(max < MIN_WIDTH) return max;
        return Math.min(max, Math.max(MIN_WIDTH, value));
    }

    function applyWidth(value = preferredWidth){
        const width = appliedPanelWidth(value);
        els.panel.style.setProperty('--canvas-chat-width', `${width}px`);
        return width;
    }

    function queueWidth(width){
        pendingResizeWidth = width;
        if(resizeFrame) return;
        resizeFrame = requestAnimationFrame(() => {
            resizeFrame = 0;
            applyWidth(pendingResizeWidth);
        });
    }

    function cleanupResizeState(){
        if(resizeFrame){
            cancelAnimationFrame(resizeFrame);
            resizeFrame = 0;
        }
        els.panel.classList.remove('resizing');
        document.body.classList.remove('canvas-chat-resizing');
    }

    function startResize(event){
        if(event.button !== 0) return;
        event.preventDefault();
        els.panel.classList.add('resizing');
        document.body.classList.add('canvas-chat-resizing');
        els.resizer.setPointerCapture?.(event.pointerId);
        const move = moveEvent => {
            preferredWidth = appliedPanelWidth(getViewportWidth() - moveEvent.clientX);
            queueWidth(preferredWidth);
        };
        const finish = () => {
            cleanupResizeState();
            applyWidth(preferredWidth);
            localStorage.setItem(WIDTH_KEY, String(preferredWidth));
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', finish);
            window.removeEventListener('pointercancel', finish);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', finish);
        window.addEventListener('pointercancel', finish);
    }

    async function initializeData(){
        if(initialized) return;
        initialized = true;
        renderEmpty();
        try{
            await loadConversations();
            const remembered = localStorage.getItem(LAST_CONVERSATION_KEY) || '';
            if(remembered && conversations.some(item => item.id === remembered)) await loadConversation(remembered);
        }catch(error){
            setStatus(error.message || '加载历史失败', true);
        }
    }

    function openPanel(){
        els.panel.classList.add('open');
        els.panel.setAttribute('aria-hidden', 'false');
        els.toggle.setAttribute('aria-expanded', 'true');
        document.querySelector('.shell')?.classList.add('canvas-chat-open');
        applyWidth();
        initializeData().finally(() => els.input.focus());
    }

    function closePanel(){
        els.panel.classList.remove('open');
        els.panel.setAttribute('aria-hidden', 'true');
        els.toggle.setAttribute('aria-expanded', 'false');
        document.querySelector('.shell')?.classList.remove('canvas-chat-open');
        cleanupResizeState();
        setHistoryOpen(false);
    }

    function togglePanel(){
        if(els.panel.classList.contains('open')) closePanel();
        else openPanel();
    }

    function handleGlobalShortcut(event){
        if(!event.ctrlKey || event.altKey || event.metaKey) return;
        if(event.key !== ']' && event.code !== 'BracketRight') return;
        event.preventDefault();
        event.stopPropagation();
        togglePanel();
    }

    function bind(){
        Object.assign(els, {
            toggle:$('canvasChatToggle'), panel:$('canvasChatPanel'), resizer:$('canvasChatResizer'),
            title:$('canvasChatTitle'), newButton:$('canvasChatNew'), historyToggle:$('canvasChatHistoryToggle'),
            close:$('canvasChatClose'), history:$('canvasChatHistory'), historyClose:$('canvasChatHistoryClose'),
            historyList:$('canvasChatHistoryList'), messages:$('canvasChatMessages'),
            attachmentStrip:$('canvasChatAttachmentStrip'), input:$('canvasChatInput'), fileInput:$('canvasChatFileInput'),
            attach:$('canvasChatAttach'), status:$('canvasChatStatus'), send:$('canvasChatSend'),
        });
        if(Object.values(els).some(element => !element)) return;

        userId = getUserId();
        const storedWidth = Number(localStorage.getItem(WIDTH_KEY));
        preferredWidth = Number.isFinite(storedWidth) && storedWidth > 0 ? storedWidth : DEFAULT_WIDTH;
        applyWidth();
        closePanel();
        renderEmpty();

        els.toggle.addEventListener('click', openPanel);
        els.close.addEventListener('click', closePanel);
        els.newButton.addEventListener('click', () => createConversation().catch(error => setStatus(error.message, true)));
        els.historyToggle.addEventListener('click', () => setHistoryOpen(!els.history.classList.contains('open')));
        els.historyClose.addEventListener('click', () => setHistoryOpen(false));
        els.attach.addEventListener('click', () => els.fileInput.click());
        els.fileInput.addEventListener('change', () => uploadFiles(els.fileInput.files));
        els.send.addEventListener('click', sendMessage);
        els.input.addEventListener('input', autoGrow);
        els.input.addEventListener('keydown', event => {
            if(event.key === 'Enter' && !event.shiftKey && !event.isComposing){
                event.preventDefault();
                sendMessage();
            }
        });
        bindComposerDrop();
        els.resizer.addEventListener('pointerdown', startResize);
        window.addEventListener('paste', handlePasteUpload);
        window.addEventListener('keydown', handleGlobalShortcut, true);
        window.addEventListener('resize', () => applyWidth());
        refreshIcons();
    }

    if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind, {once:true});
    else bind();
})();
