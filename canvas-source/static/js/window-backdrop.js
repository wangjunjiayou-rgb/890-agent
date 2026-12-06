(function () {
    'use strict';
    const target = document.documentElement;
    if (window.parent !== window) {
        try {
            const parent = window.parent;
            if (parent.document.getElementById('frame-gpt-chat')?.contentWindow !== window) return;
            const sync = () => {
                if (parent.document.documentElement.dataset.studioWindowMaterial === 'mica') {
                    target.dataset.studioWindowMaterial = 'mica';
                } else {
                    delete target.dataset.studioWindowMaterial;
                }
            };
            sync();
            window.addEventListener('message', event => {
                if (event.source === parent && event.origin === location.origin && event.data?.type === 'studio-window-material') sync();
            });
            window.addEventListener('pageshow', sync);
        } catch (_) { /* An external embedding page has no workbench window material. */ }
        return;
    }
    const desktop = window.WorkbenchDesktop;
    if (typeof desktop?.setWindowBackdrop !== 'function') return;
    let requested = null;
    async function sync() {
        const {resolvedTheme:variant, opaqueWindows} = window.StudioAppearance.get();
        if (requested?.variant === variant && requested.opaqueWindows === opaqueWindows) return;
        const request = {variant, opaqueWindows};
        requested = request;
        let material;
        let failed = false;
        try {
            material = await desktop.setWindowBackdrop(request);
        } catch (_) {
            failed = true;
        }
        if (requested !== request) return;
        if (failed) requested = null;
        if (desktop.isSystemBackdropSupported === true && material === 'mica') target.dataset.studioWindowMaterial = 'mica';
        else delete target.dataset.studioWindowMaterial;
        document.getElementById('frame-gpt-chat')?.contentWindow?.postMessage({type:'studio-window-material'}, location.origin);
    }
    window.addEventListener('studio-appearance-change', sync);
    sync();
})();
