(() => {
    'use strict';
    const native = window.WorkbenchDesktop?.windowMenu;
    if (!native || window !== window.top) return;

    const frame = document.getElementById('frame-gpt-chat');
    const bar = document.createElement('header');
    bar.id = 'workbenchWindowBar';
    const menubar = document.createElement('div');
    menubar.setAttribute('role','menubar');

    const popup = document.createElement('div');
    popup.id = 'workbenchWindowSubmenu';
    popup.setAttribute('role','menu');
    popup.hidden = true;
    const chat = () => document.body.dataset.activePage === 'gpt-chat' && frame?.contentWindow;
    const settings = () => document.querySelector('.agent-settings-dialog[open]');
    const chatReady = () => !!chat() && !settings() && !frame.contentDocument?.querySelector('dialog:modal, #chatDialogModal.open, #imagePreviewModal.open');
    const zh = () => window.StudioI18n?.lang?.() !== 'en';
    menubar.setAttribute('aria-label',zh()?'应用程序菜单':'Application menu');
    let closeAttempt = 0, saveForClose = false;
    window.cancelPreparedWorkbenchQuit = () => { closeAttempt++; saveForClose = false; };
    window.addEventListener('pagehide',() => {
        if (saveForClose) window.rememberDesktopQuitWorkspace?.();
        saveForClose = false;
    });
    if (native.canQuit) window.prepareWorkbenchQuit = async () => {
        const attempt = ++closeAttempt;
        saveForClose = false;
        let comments = false;
        async function prepare(win) {
            if (win.prepareChatForDesktopQuit) {
                if (await win.prepareChatForDesktopQuit()) comments = true;
            }
            for (const child of win.document.querySelectorAll('iframe[src]')) {
                const url = new URL(child.getAttribute('src'),win.location.href);
                if (url.origin === location.origin && /^\/static\/[^/?#]+\.html$/.test(url.pathname) && child.contentDocument) {
                    await prepare(child.contentWindow);
                }
            }
        }
        await prepare(window);
        await window.StudioSession.flush();
        if (attempt === closeAttempt) saveForClose = true;
        return {comments,english:!zh()};
    };
    let opener = null, previous = null, altPending = false;

    function button(label) {
        const item = document.createElement('button');
        item.type = 'button'; item.textContent = label; return item;
    }
    function toolbarAction(cn,en,path,action) {
        const item = button('');
        item.dataset.zh=cn; item.dataset.en=en;
        item.setAttribute('aria-label',zh()?cn:en); item.title = item.getAttribute('aria-label');
        item.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="'+path+'"/></svg>';
        item.addEventListener('click',action);
        bar.append(item); return item;
    }
    const back = toolbarAction('后退','Back','M16 10H4m6-6-6 6 6 6',() => chat()?.chatNavigation?.back());
    const forward = toolbarAction('前进','Forward','M4 10h12m-6-6 6 6-6 6',() => chat()?.chatNavigation?.forward());
    const sidebar = toolbarAction('切换侧边栏','Toggle sidebar','M4 3h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm4 0v14',() => chat()?.toggleSidebarFromShortcut());
    const runChat = name => () => chat()?.[name]?.();
    const folderReady = () => chatReady() && chat().canOpenProjectFolder?.() === true;
    function openFolder() {
        if (folderReady()) return chat().openProjectFolder(() => native.run('open-folder'));
    }
    document.addEventListener('workbench-open-project-folder', () => {
        closeMenu(true);
        openFolder();
    });
    const toggleTabs = () => { if (chatReady()) chat().workbenchTabs?.toggle(); };
    document.addEventListener('workbench-toggle-tabs', toggleTabs);
    const menus = [
        ['文件','File',[
            ['新建窗口','New window','new-window'],['新聊天','New chat',runChat('newChatFromShortcut'),chatReady],
            ['新建项目…','New project…',() => chat().localAgentChat.openProject({createOnly:true}),() => chatReady() && !!chat().localAgentChat?.available],
            ...(native.canOpenFolder ? [['打开文件夹…','Open Folder…','open-folder',folderReady]] : []),null,
            ['关闭窗口','Close window','close-window'],
            ...(native.canQuit ? [null,['退出 890 工作台','Quit 890 Workbench','quit']] : [])
        ]],
        ['编辑','Edit',[
            ['撤销','Undo','undo'],['重做','Redo','redo'],null,['剪切','Cut','cut'],['复制','Copy','copy'],
            ['粘贴','Paste','paste'],['删除','Delete','delete'],null,['全选','Select all','select-all'],null,
            ['设置…','Settings…',() => window.AgentSettings.open()]
        ]],
        ['视图','View',[
            ['快捷操作','Command menu',runChat('openActionPaletteFromShortcut'),chatReady],
            ['搜索聊天','Search chats',runChat('openSearchFromShortcut'),chatReady],
            ['搜索文件','Search files',runChat('openFileSearchFromShortcut'),() => chatReady() && !!chat().fileSearchContext?.()],
            ['显示或隐藏侧边栏','Toggle sidebar',runChat('toggleSidebarFromShortcut'),chatReady],
            ['显示标签页','Show tabs',toggleTabs,chatReady],
            ['显示或隐藏文件树','Toggle file tree',runChat('toggleFileTreePanelFromShortcut'),() => chatReady() && !!chat().fileTreeTarget?.()],
            ['显示或隐藏终端','Toggle terminal',() => chat().toggleChatTerminalFromShortcut('toggleTerminal'),() => chatReady() && !!chat().chatTerminalAvailable?.()],null,
            ['重新加载窗口','Reload window','reload'],['放大','Zoom in','zoom-in'],['缩小','Zoom out','zoom-out'],
            ['实际大小','Actual size','reset-zoom'],['切换全屏','Toggle full screen','fullscreen']
        ]],
        ['帮助','Help',[
            ['键盘快捷键','Keyboard shortcuts',() => window.AgentSettings.open('shortcuts')],
            ['检查更新…','Check for updates…',() => window.checkForUpdates(true)],
            ...(native.canFeedback ? [['发送反馈','Send feedback','feedback',() => !settings()]] : []),
            ...(native.canTaskManager ? [['任务管理器','Task manager','task-manager']] : [])
        ]]
    ];
    const groups = menus.map(([cn,en,items]) => {
        const trigger = button(zh()?cn:en);
        trigger.setAttribute('role','menuitem'); trigger.setAttribute('aria-haspopup','menu');
        trigger.setAttribute('aria-expanded','false'); trigger.setAttribute('aria-controls',popup.id);
        trigger.tabIndex = -1;
        trigger.addEventListener('pointerenter',() => { if (opener && opener !== trigger) openMenu(trigger); });
        trigger.addEventListener('click',() => { if (opener === trigger) closeMenu(true); else openMenu(trigger); });
        menubar.append(trigger); return {trigger,items};
    });
    groups[0].trigger.tabIndex = 0;
    bar.append(menubar,popup);

    function saveFocus() {
        if (previous?.isConnected) return;
        let active = document.activeElement;
        while (active?.tagName === 'IFRAME') {
            const child = active.contentDocument?.activeElement;
            if (!child) break;
            active = child;
        }
        if (active && !bar.contains(active)) previous = active;
    }
    function closeMenu(restore) {
        opener?.setAttribute('aria-expanded','false'); opener = null; popup.hidden = true;
        if (restore && previous?.isConnected) previous.focus({preventScroll:true});
        previous = null;
    }
    const enabledItems = () => [...popup.querySelectorAll('button:enabled')];
    function openMenu(trigger,focusFirst=false) {
        saveFocus(); opener?.setAttribute('aria-expanded','false'); opener = trigger;
        trigger.setAttribute('aria-expanded','true');
        popup.replaceChildren(); popup.setAttribute('aria-label',trigger.textContent);
        for (const row of groups.find(group => group.trigger === trigger).items) {
            if (!row) {
                const line = document.createElement('div'); line.setAttribute('role','separator'); popup.append(line); continue;
            }
            const [cn,en,action,available] = row;
            const item = button(zh()?cn:en);
            item.setAttribute('role','menuitem'); item.tabIndex = -1;
            item.disabled = !!available && !available();
            if (typeof action === 'string') item.dataset.windowCommand = action;
            item.addEventListener('click',event => {
                if (!event.isTrusted || item.disabled) return;
                closeMenu(true);
                if (typeof action === 'function') action();
                else if (action === 'open-folder') openFolder();
                else native.run(action).catch(error => window.showUpdateMessage?.(error.message));
            });
            popup.append(item);
        }
        popup.hidden = false;
        const rect = trigger.getBoundingClientRect();
        popup.style.left = Math.max(4,Math.min(rect.left,innerWidth-popup.offsetWidth-4))+'px';
        popup.style.top = Math.round(rect.bottom)+'px';
        if (focusFirst) enabledItems()[0]?.focus();
    }
    function activate() {
        if (opener || bar.contains(document.activeElement)) { closeMenu(true); return; }
        saveFocus(); groups[0].trigger.focus();
    }
    function keydown(event) {
        if (event.isComposing || event.defaultPrevented) return;
        const modal = event.target?.ownerDocument?.querySelector('dialog:modal');
        if (modal && !modal.contains(bar)) return;
        if (event.key === 'Alt') {
            if (!event.repeat) altPending = !event.shiftKey && !event.ctrlKey && !event.metaKey;
            return;
        }
        altPending = false;
        if (!event.repeat && !event.ctrlKey && !event.shiftKey && !event.metaKey &&
            (event.altKey || (!opener && menubar.contains(document.activeElement)))) {
            const index = ['f','e','v','h'].indexOf(event.key.toLowerCase());
            if (index >= 0) {
                event.preventDefault(); event.stopPropagation();
                openMenu(groups[index].trigger,true); return;
            }
        }
        if (event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return;
        if (event.key === 'F10') { event.preventDefault(); if (!event.repeat) activate(); return; }
        const active = document.activeElement, group = opener || groups.find(g => g.trigger === active)?.trigger;
        if (!group) return;
        if (event.key === 'Escape') {
            event.preventDefault(); event.stopPropagation(); closeMenu(true); return;
        }
        const dir = ['ArrowLeft','ArrowUp'].includes(event.key) ? -1 : 1;
        if (['ArrowLeft','ArrowRight'].includes(event.key)) {
            event.preventDefault();
            const i = groups.findIndex(g => g.trigger === group);
            const next = groups[(i+dir+groups.length)%groups.length].trigger;
            if (opener) openMenu(next,true); else next.focus();
        } else if (['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
            event.preventDefault();
            if (!opener) { openMenu(group,true); if (dir<0) enabledItems().at(-1)?.focus(); return; }
            const items = enabledItems(), i = items.indexOf(active);
            const ix = event.key==='Home'?0:event.key==='End'?items.length-1:i<0?(dir<0?items.length-1:0):(i+dir+items.length)%items.length;
            items[ix]?.focus();
        } else if (event.key === 'Tab') closeMenu(false);
        else if (['Enter',' '].includes(event.key) && !opener) {
            event.preventDefault(); openMenu(group,true);
        }
    }
    const attached = new WeakSet();
    function listen(doc) {
        if (!doc || attached.has(doc)) return;
        attached.add(doc);
        doc.addEventListener('keydown',keydown,true);
        doc.addEventListener('keyup',event => {
            if (event.key === 'Alt' && altPending) { altPending = false; event.preventDefault(); activate(); }
        },true);
        doc.addEventListener('pointerdown',event => {
            altPending = false;
            if (menubar.contains(event.target)) { saveFocus(); event.preventDefault(); }
            else if (!bar.contains(event.target)) closeMenu(false);
        },true);
    }
    function sync() {
        const dialog = settings(), destination = dialog || document.body;
        if (bar.parentNode !== destination) { closeMenu(false); destination.prepend(bar); }
        back.hidden = forward.hidden = !!dialog;
        back.disabled = !(chatReady() && chat()?.chatNavigation?.canBack());
        forward.disabled = !(chatReady() && chat()?.chatNavigation?.canForward());
        sidebar.hidden = !!dialog; sidebar.disabled = !chatReady();
        const oldHistory = frame?.contentDocument?.querySelector('.rail-history-navigation');
        if (oldHistory && oldHistory.style.display!=='none') oldHistory.style.display='none';
    }
    let historyObserver;
    function trackChat() {
        historyObserver?.disconnect();
        const doc = frame?.contentDocument;
        if (doc) {
            listen(doc);
            historyObserver = new MutationObserver(sync);
            for (const item of doc.querySelectorAll('#chat-history-back,#chat-history-forward')) historyObserver.observe(item,{attributes:true,attributeFilter:['disabled']});
        }
        sync();
    }
    document.documentElement.classList.add('has-window-menu');
    listen(document); trackChat();
    frame?.addEventListener('load',trackChat);
    window.addEventListener('message',event => {
        if (event.source===frame?.contentWindow && event.origin===location.origin && event.data?.type==='studio-chat-ready') trackChat();
    });
    window.addEventListener('blur',() => { altPending = false; closeMenu(false); });
    window.addEventListener('studio-lang-change',() => {
        menubar.setAttribute('aria-label',zh()?'应用程序菜单':'Application menu');
        closeMenu(false);
        groups.forEach(({trigger},i) => { trigger.textContent=menus[i][zh()?0:1]; });
        for (const item of [back,forward,sidebar]) {
            item.title=item.dataset[zh()?'zh':'en']; item.setAttribute('aria-label',item.title);
        }
    });
    new MutationObserver(sync).observe(document.body,{attributes:true,attributeFilter:['open','data-active-page'],subtree:true});
})();
