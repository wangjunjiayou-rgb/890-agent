// Trusted proxy on an isolated origin. Application HTML never enters the host DOM.
(function() {
    'use strict';
    const expected = document.querySelector('meta[name="mcp-app-parent-origin"]')?.content;
    let parentOrigin;
    try {
        const address = new URL(expected);
        if (!['http:', 'https:'].includes(address.protocol) || address.origin !== expected ||
            address.username || address.password || address.origin === location.origin || window.parent === window) return;
        if (document.referrer && new URL(document.referrer).origin !== expected) return;
        parentOrigin = address.origin;
    } catch (_) { return; }
    const inner = document.createElement('iframe');
    inner.title = 'MCP application content';
    // Do not grant same-origin: the app cannot edit the proxy or its CSP boundary.
    inner.setAttribute('sandbox', 'allow-scripts allow-forms');
    inner.setAttribute('allow', "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; display-capture 'none'; fullscreen 'none'");
    inner.referrerPolicy = 'no-referrer';
    document.body.append(inner);
    let loaded = false;
    const valid = value => value && typeof value === 'object' && !Array.isArray(value) && value.jsonrpc === '2.0';
    function message(event) {
        if (!valid(event.data)) return;
        if (event.source === window.parent && event.origin === parentOrigin) {
            if (event.data.method === 'ui/notifications/sandbox-resource-ready') {
                if (loaded || typeof event.data.params?.html !== 'string' ||
                    new TextEncoder().encode(event.data.params.html).byteLength > 20000000) return;
                loaded = true;
                inner.srcdoc = event.data.params.html;
            } else if (loaded && inner.contentWindow) {
                inner.contentWindow.postMessage(event.data, '*');
            }
        } else if (loaded && event.source === inner.contentWindow && event.origin === 'null') {
            // The view cannot impersonate the trusted proxy's lifecycle notification.
            if (event.data.method === 'ui/notifications/sandbox-proxy-ready' ||
                event.data.method === 'ui/notifications/sandbox-resource-ready') return;
            window.parent.postMessage(event.data, parentOrigin);
        }
    }
    window.addEventListener('message', message);
    window.addEventListener('pagehide', () => window.removeEventListener('message', message), {once:true});
    window.parent.postMessage({jsonrpc:'2.0', method:'ui/notifications/sandbox-proxy-ready', params:{}}, parentOrigin);
})();
