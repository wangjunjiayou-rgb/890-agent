(function(){
    const WIDTH_KEY = 'canvas_chat_width_v1';
    const DEFAULT_WIDTH = 420;
    const MIN_WIDTH = 420;
    const MAX_WIDTH = 760;
    const MAX_MARGIN = 12;
    const MIN_BOARD_WIDTH = 320;

    const $ = id => document.getElementById(id);
    let els = null;
    let resizing = false;
    let pendingWidth = null;
    let lastAppliedWidth = null;
    let resizeFrame = 0;
    let workspaceWidth = null;
    let lastAppliedWorkspaceWidth = null;
    let workspaceOverlay = false;
    let preferredWidth = null;

    function viewportWidth(){
        const width = Number(window.innerWidth || 0);
        return width > 0 ? width : Math.max(0, Number(window.visualViewport?.width || 0));
    }

    function availablePanelWidth(){
        const available = workspaceWidth > 0 ? workspaceWidth : viewportWidth();
        return Math.max(0, Math.min(MAX_WIDTH, available - (workspaceOverlay ? MAX_MARGIN : MIN_BOARD_WIDTH)));
    }

    function clampWidth(value){
        const max = availablePanelWidth();
        if(max < MIN_WIDTH) return max;
        const numeric = Number(value);
        return Math.max(MIN_WIDTH, Math.min(max, Number.isFinite(numeric) ? numeric : DEFAULT_WIDTH));
    }

    function savedWidth(){
        if(preferredWidth !== null) return preferredWidth;
        let value = null;
        try { value = localStorage.getItem(WIDTH_KEY); }
        catch(e) {}
        const numeric = value === null || String(value).trim() === '' ? NaN : Number(value);
        preferredWidth = Number.isFinite(numeric) && numeric > 0 ? Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, numeric)) : DEFAULT_WIDTH;
        return preferredWidth;
    }

    function saveWidth(width){
        preferredWidth = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(width)));
        try { localStorage.setItem(WIDTH_KEY, String(preferredWidth)); }
        catch(e) {}
    }

    function applyWidth(width = savedWidth()){
        const available = workspaceWidth || viewportWidth();
        if(available !== lastAppliedWorkspaceWidth){
            lastAppliedWorkspaceWidth = available;
            els?.panel?.style.setProperty('--canvas-workspace-width', `${available}px`);
        }
        const nextWidth = clampWidth(width);
        if(nextWidth === lastAppliedWidth) return;
        lastAppliedWidth = nextWidth;
        els?.panel?.style.setProperty('--canvas-chat-width', `${nextWidth}px`);
    }

    function layout({availableWidth=viewportWidth(), overlay=viewportWidth() <= 800}={}){
        workspaceWidth = Number(availableWidth) > 0 ? Number(availableWidth) : viewportWidth();
        workspaceOverlay = Boolean(overlay);
        if(!els?.panel?.classList.contains('open')) return 0;
        applyWidth(resizing && pendingWidth !== null ? pendingWidth : savedWidth());
        return workspaceOverlay ? 0 : lastAppliedWidth;
    }

    function requestLayout(){
        if(typeof scheduleCanvasWorkspaceLayout === 'function') scheduleCanvasWorkspaceLayout();
        else layout();
    }

    function getState(){
        return {open:Boolean(els?.panel?.classList.contains('open')), maximized:Boolean(els?.panel?.classList.contains('maximized')), preferredWidth:savedWidth()};
    }

    function scheduleResizeWidth(width){
        pendingWidth = clampWidth(width);
        if(resizeFrame) return;
        resizeFrame = requestAnimationFrame(() => {
            resizeFrame = 0;
            if(pendingWidth === null) return;
            applyWidth(pendingWidth);
            requestLayout();
        });
    }

    function ensureFrameLoaded(){
        if(!els?.frame || els.frame.getAttribute('src')) return;
        const src = els.frame.dataset.src || '/static/gpt-chat.html?embed=canvas-panel';
        els.frame.setAttribute('src', src);
    }

    function postThemeToFrame(){
        if(!els?.frame?.contentWindow) return;
        let theme = 'light';
        try { theme = localStorage.getItem('studio_theme') || localStorage.getItem('canvas_theme') || 'light'; }
        catch(e) {}
        els.frame.contentWindow.postMessage({ type:'studio-theme', theme }, '*');
    }

    function postLanguageToFrame(){
        if(!els?.frame?.contentWindow || !window.StudioI18n) return;
        try {
            els.frame.contentWindow.postMessage({ type:'studio-lang', lang:StudioI18n.lang() }, location.origin);
        } catch(e) {}
    }

    function postPanelState(){
        els?.frame?.contentWindow?.postMessage({
            type:'gpt-chat-panel-state',
            maximized:els.panel.classList.contains('maximized'),
        }, location.origin);
    }

    function setMaximized(value){
        if(!els?.panel || !els.panel.classList.contains('open')) return;
        stopResize();
        els.panel.classList.toggle('maximized', Boolean(value));
        postPanelState();
    }

    function toggleMaximized(){
        setMaximized(!els?.panel?.classList.contains('maximized'));
    }

    function escapePanel(){
        if(els?.panel?.classList.contains('maximized')) setMaximized(false);
        else closePanel();
    }

    function openPanel(){
        if(!els?.panel) return;
        ensureFrameLoaded();
        els.panel.classList.add('open');
        els.panel.setAttribute('aria-hidden', 'false');
        els.toggle?.setAttribute('aria-expanded', 'true');
        els.toggle?.setAttribute('aria-label', '关闭 Agent');
        document.querySelector('.shell')?.classList.add('canvas-chat-open');
        if(typeof requestCanvasWorkspacePanel === 'function') requestCanvasWorkspacePanel('chat');
        else {
            if(viewportWidth() <= 800 && typeof toggleCanvasAssetLibrary === 'function') toggleCanvasAssetLibrary(false);
            requestLayout();
        }
        postPanelState();
        window.setTimeout(() => {
            if(!els.panel.classList.contains('open')) return;
            postThemeToFrame();
            postLanguageToFrame();
            els.frame?.focus();
        }, 80);
    }

    function closePanel({restoreFocus=true, layout:shouldLayout=true}={}){
        if(!els?.panel) return;
        els.panel.classList.remove('open', 'resizing', 'maximized');
        els.panel.setAttribute('aria-hidden', 'true');
        els.toggle?.setAttribute('aria-expanded', 'false');
        els.toggle?.setAttribute('aria-label', '打开 Agent');
        document.querySelector('.shell')?.classList.remove('canvas-chat-open');
        document.body.classList.remove('canvas-chat-resizing');
        resizing = false;
        pendingWidth = null;
        if(resizeFrame) {
            cancelAnimationFrame(resizeFrame);
            resizeFrame = 0;
        }
        postPanelState();
        if(shouldLayout) requestLayout();
        if(restoreFocus) els.toggle?.focus({preventScroll:true});
    }

    function togglePanel(){
        if(els?.panel?.classList.contains('open')) closePanel();
        else openPanel();
    }

    function startResize(event){
        if(!els?.panel || els.panel.classList.contains('maximized')) return;
        resizing = true;
        pendingWidth = lastAppliedWidth || savedWidth();
        els.panel.classList.add('resizing');
        document.body.classList.add('canvas-chat-resizing');
        try { event.currentTarget?.setPointerCapture?.(event.pointerId); }
        catch(e) {}
        event.preventDefault();
    }

    function moveResize(event){
        if(!resizing || !els?.panel) return;
        const width = viewportWidth() - event.clientX;
        scheduleResizeWidth(width);
        event.preventDefault();
    }

    function stopResize(event){
        if(!resizing) return;
        resizing = false;
        if(resizeFrame) {
            cancelAnimationFrame(resizeFrame);
            resizeFrame = 0;
        }
        if(pendingWidth !== null) applyWidth(pendingWidth);
        saveWidth(lastAppliedWidth || savedWidth());
        pendingWidth = null;
        try { els?.resizer?.releasePointerCapture?.(event?.pointerId); }
        catch(e) {}
        els?.panel?.classList.remove('resizing');
        document.body.classList.remove('canvas-chat-resizing');
        requestLayout();
    }

    function bind(){
        els = {
            toggle:$('canvasChatToggle'),
            panel:$('canvasChatPanel'),
            resizer:$('canvasChatResizer'),
            frame:$('canvasChatFrame'),
        };
        if(!els.toggle || !els.panel || !els.frame) return;

        els.toggle.addEventListener('click', togglePanel);
        els.resizer?.addEventListener('pointerdown', startResize);
        window.addEventListener('pointermove', moveResize);
        window.addEventListener('pointerup', stopResize);
        window.addEventListener('resize', () => {
            if(!els.panel.classList.contains('open')) return;
            requestLayout();
        });
        window.addEventListener('canvas-workspace-resize', event => {
            // The board already excludes this panel. Never use its width to size the panel again.
            const width = Number(event.detail?.availableWidth);
            if(width > 0) layout({availableWidth:width, overlay:event.detail.overlay});
        });
        els.frame.addEventListener('load', () => {
            postThemeToFrame();
            postLanguageToFrame();
            postPanelState();
        });
        window.addEventListener('message', event => {
            if(event.origin !== location.origin || event.source !== els.frame.contentWindow) return;
            if(event.data?.type === 'gpt-chat-close') closePanel();
            if(event.data?.type === 'gpt-chat-toggle-maximize') toggleMaximized();
            if(event.data?.type === 'gpt-chat-escape') escapePanel();
        });
        window.addEventListener('studio-theme-change', postThemeToFrame);
        window.addEventListener('studio-lang-change', postLanguageToFrame);
        document.addEventListener('keydown', event => {
            if(event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
            if((event.ctrlKey || event.metaKey) && event.key === ']') {
                event.preventDefault();
                togglePanel();
            }
            if(event.key === 'Escape' && els.panel.classList.contains('open')) {
                if((typeof canvasPortGesture !== 'undefined' && canvasPortGesture)
                    || (typeof linkCreateState !== 'undefined' && linkCreateState)
                    || document.querySelector('.create-menu.open, .canvas-dock-menu.open, .output-lightbox.open, [class*="-modal"].open')
                    || event.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
                event.preventDefault();
                event.stopPropagation();
                escapePanel();
            }
        });
    }

    if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
    else bind();

    window.CanvasChatHost = { open:openPanel, close:closePanel, toggle:togglePanel, toggleMaximized, layout, getState };
})();
