(() => {
    'use strict';
    if(window.StudioSession) return;
    const key = 'studio_workspace_tab_v1';
    const saved = window.desktopQuitWorkspaces;
    const nextId = () => saved?.next() || crypto.randomUUID();
    let clientId = sessionStorage.getItem(key) || nextId(), identityOwned = false;
    sessionStorage.setItem(key, clientId);
    const identityReady = window.parent !== window && window.parent.StudioSession
        ? window.parent.StudioSession.ready.then(() => { clientId = window.parent.StudioSession.clientId; identityOwned = window.parent.StudioSession.identityOwned === true; })
        : new Promise(resolve => {
            if(!window.navigator?.locks) { resolve(); return; }
            const claim = () => window.navigator.locks.request(`studio-workspace-tab:${clientId}`, {ifAvailable:true}, lock => {
                if(!lock || saved?.accept(clientId) === false) { clientId = nextId(); sessionStorage.setItem(key, clientId); return claim(); }
                identityOwned = true; resolve();
                return new Promise(() => {});
            });
            claim().catch(() => resolve());
        });
    const embed = new URLSearchParams(location.search).get('embed') || '';
    const pageId = (location.pathname.split('/').pop().replace(/\.html$/, '') || 'workbench') + (embed ? '-' + embed.replace(/[^a-zA-Z0-9_-]/g, '') : '');
    const endpoint = () => `/api/workspace/drafts/${encodeURIComponent(clientId)}/${encodeURIComponent(pageId)}`;
    let adapter = {save: async () => write({generic:true,fields:await captureForm(),scroll:window.scrollY})};
    let customAdapter = false;
    let active = !window.frameElement || window.frameElement.classList.contains('active');
    let saveTimer = null;
    let saving = Promise.resolve();
    let confirmedWritesAvailable = false, pendingConfirmedWrite = null;
    let confirmedWrites = Promise.resolve();
    let preparing = false;
    let preparationKey = '', preparation = null;
    let interruptionKey = '', interruption = null;
    let previousInert = null;
    let finishRestore;
    let restoreError = null;
    const initialRestore = new Promise(resolve => { finishRestore = resolve; });
    const persistedFiles = new WeakMap();

    function persistFile(file) {
        if(!file) return Promise.resolve(null);
        if(!persistedFiles.has(file)) {
            const form = new FormData(); form.append('file', file);
            const pending = fetch('/api/workspace/files', {method:'POST',body:form}).then(async response => {
                const data = await response.json();
                if(!response.ok) throw new Error(data.detail || '附件保存失败');
                return {...data,last_modified:file.lastModified};
            }).catch(error => { persistedFiles.delete(file); throw error; });
            persistedFiles.set(file, pending);
        }
        return persistedFiles.get(file);
    }
    async function restoreFile(ref) {
        if(!ref?.url) return null;
        const response = await fetch(ref.url);
        if(!response.ok) throw new Error(`附件缺失：${ref.name || '文件'}`);
        const file = new File([await response.blob()], ref.name || 'file', {type:ref.mime,lastModified:ref.last_modified});
        persistedFiles.set(file, Promise.resolve(ref));
        return file;
    }
    async function captureForm() {
        const fields = {};
        for(const element of document.querySelectorAll('input[id],textarea[id],select[id]')) {
            if(['button','submit','hidden','password'].includes(element.type)) continue;
            if(element.type === 'file') fields[element.id] = {files:await Promise.all([...element.files].map(persistFile))};
            else fields[element.id] = {value:element.value,checked:element.checked};
        }
        return fields;
    }
    async function restoreForm(fields) {
        for(const [id, value] of Object.entries(fields || {})) {
            const element = document.getElementById(id);
            if(!element) continue;
            if(value.files) {
                const transfer = new DataTransfer();
                for(const ref of value.files) transfer.items.add(await restoreFile(ref));
                element.files = transfer.files;
            } else {
                element.value = value.value ?? '';
                if(value.checked !== undefined) element.checked = value.checked;
            }
        }
    }

    async function readDraft() {
        await identityReady;
        const response = await fetch(endpoint());
        if(!response.ok) throw new Error('无法恢复当前工作');
        const value = await response.json();
        confirmedWritesAvailable = value.write_protocol === 1 && Number.isSafeInteger(value.revision) && value.revision >= 0;
        return value;
    }
    async function read() { return (await readDraft()).state; }
    async function write(state) {
        await identityReady;
        const response = await fetch(endpoint(), {method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({state})});
        if(!response.ok) throw new Error((await response.json()).detail || '保存当前工作失败');
        return response.json();
    }
    function serializeConfirmedWrite(work) {
        const pending = confirmedWrites.catch(() => {}).then(work);
        confirmedWrites = pending; return pending;
    }
    async function finishConfirmedWrite() {
        const pending = pendingConfirmedWrite;
        if(!pending) return;
        const response = await fetch(pending.endpoint, {method:'PUT', headers:{'Content-Type':'application/json'}, body:pending.body});
        if(!response.ok) {
            if(response.status === 400 || response.status === 413) pendingConfirmedWrite = null;
            throw new Error((await response.json()).detail || '工作区保存尚未确认，请重试。');
        }
        const receipt = await response.json();
        if(receipt.write_protocol !== 1 || receipt.write_id !== pending.id || receipt.revision !== pending.revision + 1)
            throw new Error('工作区保存回执无法核对，原操作已保留。');
        pending.publish?.();
        pendingConfirmedWrite = null;
        return receipt;
    }
    function reconcileWrite() { return serializeConfirmedWrite(finishConfirmedWrite); }
    function writeConfirmed(state, publish) {
        const value = JSON.parse(JSON.stringify(state));
        return updateConfirmed(() => value, publish);
    }
    function updateConfirmed(transform, publish) {
        return serializeConfirmedWrite(async () => {
            await identityReady;
            if(!identityOwned) throw new Error('页面保存身份尚未确认，请刷新后重试。');
            await finishConfirmedWrite();
            const current = await readDraft();
            if(!confirmedWritesAvailable) throw new Error('当前服务尚不支持工作区确认保存，请加载新版本服务后重试。');
            const value = transform(JSON.parse(JSON.stringify(current.state)));
            if(value === undefined) return null;
            if(value?.then) throw new Error('确认保存必须在同一读取版本中完成。');
            const id = crypto.randomUUID();
            pendingConfirmedWrite = {id,revision:current.revision,endpoint:endpoint(),publish,
                body:JSON.stringify({state:value,expected_revision:current.revision,write_id:id})};
            return finishConfirmedWrite();
        });
    }
    function workspaceFrames() {
        return [...document.querySelectorAll('iframe[src]')].filter(frame => {
            try {
                const url = new URL(frame.getAttribute('src'), location.href);
                return url.origin === location.origin && /^\/static\/[^?#]+\.html$/.test(url.pathname);
            } catch { return false; }
        });
    }
    function flush(options = {}) {
        clearTimeout(saveTimer);
        saving = saving.catch(() => {}).then(async () => {
            if(!customAdapter) { await initialRestore; if(restoreError) throw restoreError; }
            options.ensureCurrent?.();
            await adapter.save?.();
            for(const frame of options.children === false ? [] : workspaceFrames()) {
                if(frame.contentWindow?.StudioSession) await frame.contentWindow.StudioSession.flush();
            }
        });
        return saving;
    }
    function setPreparing(value) {
        preparing = value;
        if(window.parent === window || !document.body) return;
        if(value && previousInert === null) { previousInert = Boolean(document.body.inert); document.body.inert = true; }
        if(!value && previousInert !== null) { document.body.inert = previousInert; previousInert = null; }
    }
    function cancelUpdate() {
        preparationKey = ''; preparation = null; setPreparing(false);
        interruptionKey = ''; interruption = null;
        workspaceFrames().forEach(frame => frame.contentWindow?.postMessage({type:'studio-update-cancelled'}, location.origin));
    }
    function prepareChild(frame, value, interrupt = false) {
        return new Promise((resolve, reject) => {
            const finish = error => { clearTimeout(timer); window.removeEventListener('message', receive); error ? reject(error) : resolve(); };
            const receive = event => {
                const data = event.data || {};
                if(event.origin !== location.origin || event.source !== frame.contentWindow || data.type !== (interrupt ? 'studio-update-interrupted' : 'studio-update-ready')
                    || data.operation_id !== value.operation_id || data.save_round !== value.save_round) return;
                finish(data.ok ? null : new Error(data.error || '页面保存失败'));
            };
            const timer = setTimeout(() => finish(new Error(`${frame.title || '工作页面'}尚未完成保存`)), 30000);
            window.addEventListener('message', receive);
            frame.contentWindow?.postMessage({type:interrupt ? 'studio-interrupt-update' : 'studio-prepare-update',operation_id:value.operation_id,save_round:value.save_round,task_policy:value.task_policy}, location.origin);
        });
    }
    function interruptUpdate(value) {
        const key = value.operation_id;
        if(!key) return Promise.reject(new Error('缺少升级操作编号'));
        if(interruptionKey === key && interruption) return interruption;
        interruptionKey = key; setPreparing(true);
        interruption = (async () => {
            await Promise.all([adapter.interrupt?.(value), ...workspaceFrames().map(frame => prepareChild(frame, value, true))]);
            if(interruptionKey !== key) throw new Error('升级中断请求已变化');
        })().catch(error => {
            if(interruptionKey === key) interruption = null;
            throw error;
        });
        return interruption;
    }
    function prepareUpdate(value) {
        const key = `${value.operation_id}:${value.save_round}`;
        if(preparationKey === key && preparation) return preparation;
        preparationKey = key; setPreparing(true);
        preparation = (async () => {
            const ensureCurrent = () => { if(preparationKey !== key) throw new Error('保存请求已变化，请重新保存'); };
            if(value.task_policy === 'interrupt') await interruptUpdate(value);
            ensureCurrent();
            if(await adapter.isBusy?.()) throw new Error('请等待当前任务完成');
            ensureCurrent();
            await Promise.all(workspaceFrames().map(frame => prepareChild(frame, value)));
            ensureCurrent();
            await flush({children:false,ensureCurrent});
            ensureCurrent();
            if(await adapter.isBusy?.()) throw new Error('请等待当前任务完成');
            ensureCurrent();
        })().catch(error => {
            if(preparationKey === key) cancelUpdate();
            throw error;
        });
        return preparation;
    }
    function schedule() {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => flush().catch(error => {
            window.dispatchEvent(new CustomEvent('studio-draft-error', {detail:error.message}));
        }), 700);
    }
    function navigate(page, anchor) {
        if(window.parent !== window) window.parent.postMessage({type:'studio-switch-page',page,anchor}, location.origin);
        else location.assign(`/?page=${encodeURIComponent(page)}${anchor ? '&anchor=' + encodeURIComponent(anchor) : ''}`);
    }
    window.StudioSession = {
        get clientId() { return clientId; }, get identityOwned() { return identityOwned; }, get confirmedWritesAvailable() { return confirmedWritesAvailable; }, pageId, ready:identityReady,
        read, write, writeConfirmed, updateConfirmed, reconcileWrite, flush, schedule, navigate, persistFile, restoreFile, captureForm, restoreForm, prepareUpdate, interruptUpdate, cancelUpdate,
        isActive: () => active && !document.hidden,
        isPreparing: () => preparing,
        register(options) { customAdapter = true; adapter = {...adapter, ...options}; },
    };
    window.addEventListener('message', async event => {
        if(event.origin !== location.origin || event.source !== window.parent || window.parent === window) return;
        const data = event.data || {};
        if(data.type === 'studio-page-visibility') {
            const changed = active !== Boolean(data.active);
            active = Boolean(data.active);
            if(changed) window.dispatchEvent(new CustomEvent('studio-page-visibility', {detail:{active}}));
        }
        if(data.type === 'studio-interrupt-update') {
            try {
                await interruptUpdate(data);
                window.parent.postMessage({type:'studio-update-interrupted',operation_id:data.operation_id,save_round:data.save_round,ok:true}, location.origin);
            } catch(error) {
                window.parent.postMessage({type:'studio-update-interrupted',operation_id:data.operation_id,save_round:data.save_round,ok:false,error:error.message}, location.origin);
            }
        }
        if(data.type === 'studio-prepare-update') {
            try {
                await prepareUpdate(data);
                window.parent.postMessage({type:'studio-update-ready',operation_id:data.operation_id,save_round:data.save_round,ok:true}, location.origin);
            } catch(error) {
                window.parent.postMessage({type:'studio-update-ready',operation_id:data.operation_id,save_round:data.save_round,ok:false,error:error.message}, location.origin);
            }
        }
        if(data.type === 'studio-update-cancelled') cancelUpdate();
    });
    document.addEventListener('input', schedule);
    document.addEventListener('change', schedule);
    async function restoreInitialDraft() {
        try {
            const draft = await read();
            if(!customAdapter && draft?.generic) {
                await restoreForm(draft.fields);
                window.scrollTo(0, draft.scroll || 0);
            }
        } catch(error) { restoreError = error; window.dispatchEvent(new CustomEvent('studio-draft-error', {detail:error.message})); }
        finally { finishRestore(); }
    }
    if(document.readyState === 'complete') void restoreInitialDraft();
    else window.addEventListener('load', restoreInitialDraft, {once:true});
    document.addEventListener('visibilitychange', () => {
        if(document.hidden) flush().catch(() => {});
        window.dispatchEvent(new CustomEvent('studio-page-visibility', {detail:{active:active && !document.hidden}}));
    });
})();
