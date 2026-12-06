window.ChatInactiveArchive = {
    create({owner, currentOwner, api, onArchived}) {
        const key = 'chat-inactive-archive-revision:' + owner;
        const listeners = new Set();
        let controller = new AbortController(), checking = false, retired = false, timer;
        const current = () => !retired && !controller.signal.aborted && currentOwner() === owner;
        function client() {
            if (!current()) throw new Error('聊天账户已切换。');
            const client = api();
            if (!client?.status?.capabilities?.inactive_archive) throw new Error('当前服务不支持自动归档。');
            return client;
        }
        async function read() {
            const value = await client().call('/inactive-archive', {signal:controller.signal});
            if (!current()) throw new Error('聊天账户已切换。');
            return value;
        }
        async function save(days, revision) {
            const value = await client().call('/inactive-archive', {method:'PUT', refreshToken:false,
                body:{days,revision}, signal:controller.signal});
            if (!current()) throw new Error('聊天账户已切换。');
            localStorage.setItem(key, String(value.revision));
            listeners.forEach(fn => fn());
            return value;
        }
        async function check() {
            if (checking || !current() || !api()?.status?.capabilities?.inactive_archive) return;
            checking = true;
            try {
                const result = await client().call('/inactive-archive/check',
                    {method:'POST',refreshToken:false,signal:controller.signal});
                if (current() && result.archived) onArchived();
            } catch (_) {
                // An interrupted check can resume on a later scheduled pass.
            } finally { checking = false; }
        }
        function stop() { clearInterval(timer); controller.abort(); }
        function start() {
            if (retired || currentOwner() !== owner) return;
            if (controller.signal.aborted) controller = new AbortController();
            clearInterval(timer);
            timer = setInterval(check, 60000);
        }
        function storage(event) {
            if (event.key === null || event.key === 'gpt_chat_browser_user' && event.newValue !== owner || currentOwner() !== owner) {
                retired = true;
                stop();
                listeners.forEach(fn => fn());
                return;
            }
            if (event.key === key) listeners.forEach(fn => fn());
        }
        window.addEventListener('storage', storage);
        window.addEventListener('pagehide', stop);
        window.addEventListener('pageshow', start);
        start();
        return {read, save, current, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }};
    }
};
