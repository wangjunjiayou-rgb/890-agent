// Drafts and visibility for the retained image work pages.
window.StudioLegacyImageSession = function(options) {
    const session = window.StudioSession;
    let ready = false, working = 0, restoreFailure = null, resultPending = false;
    let files = {}, pollTimer = null, polling = false;
    let interrupted = false, taskEpoch = 0;
    const taskRequests = new Set();
    const uploads = new Set(), uploadSlots = new Map(), previewUrls = new Map(), deferredCards = new Map();
    const isActive = () => session.isActive();
    const isBusy = () => !ready || Boolean(restoreFailure) || uploads.size > 0 || (!interrupted && (working > 0 || Boolean(options.pending?.())));
    const interruptionError = () => Object.assign(new Error('已为升级中断，输入和已有结果已保留'),{name:'AbortError'});
    async function taskFetch(input, init={}, epoch=taskEpoch) {
        if(epoch !== taskEpoch || interrupted || session.isPreparing()) throw interruptionError();
        const controller = new AbortController();
        taskRequests.add(controller);
        try {
            const response = await fetch(input, {...init,signal:controller.signal});
            if(epoch !== taskEpoch || controller.signal.aborted) throw interruptionError();
            for(const method of ['json','text','blob','arrayBuffer']) if(typeof response[method] === 'function') {
                const read = response[method].bind(response);
                response[method] = async () => {
                    try {
                        const value = await read();
                        if(epoch !== taskEpoch || controller.signal.aborted) throw interruptionError();
                        return value;
                    } finally { taskRequests.delete(controller); }
                };
            }
            return response;
        } catch(error) { taskRequests.delete(controller); throw error; }
    }
    function interrupt() {
        clearTimeout(pollTimer); pollTimer = null;
        if(!working && !options.pending?.()) return;
        interrupted = true; taskEpoch++; working = 0;
        for(const controller of taskRequests) controller.abort();
        taskRequests.clear();
        options.interrupt?.();
        showResult();
    }
    function preview(index) {
        const file = files[index];
        if(!file) return '';
        const old = previewUrls.get(index);
        if(old?.file === file) return old.url;
        if(old) URL.revokeObjectURL(old.url);
        const url = URL.createObjectURL(file);
        previewUrls.set(index, {file, url});
        return url;
    }
    function schedulePoll(immediate = false) {
        clearTimeout(pollTimer); pollTimer = null;
        if(interrupted || session.isPreparing() || !options.poll || (!isActive() && !working) || polling) return;
        pollTimer = setTimeout(async () => {
            pollTimer = null; polling = true;
            try { await options.poll(); } catch(error) { console.warn('Status query failed', error.message); }
            finally { polling = false; schedulePoll(); }
        }, immediate ? 0 : 10000);
    }
    function wrapTask(name) {
        const original = window[name];
        window[name] = async function(...args) {
            if(!ready || restoreFailure || working || uploads.size || session.isPreparing()) return;
            interrupted = false;
            const epoch = taskEpoch;
            working++; schedulePoll();
            try { return await original.apply(this, args); }
            finally { if(epoch === taskEpoch) working--; session.schedule(); schedulePoll(); }
        };
    }
    (options.tasks || []).forEach(wrapTask);
    (options.controls || []).forEach(name => {
        const original = window[name];
        window[name] = function(...args) { const result = original.apply(this, args); session.schedule(); return result; };
    });
    if(options.upload) {
        const original = window[options.upload];
        window[options.upload] = function(file, index = 1, ...args) {
            if(!file || !ready || working || session.isPreparing()) return Promise.resolve();
            files[index] = file;
            const pending = (uploadSlots.get(index) || Promise.resolve()).catch(() => {}).then(() => original.call(this, file, index, ...args));
            uploadSlots.set(index, pending);
            uploads.add(pending);
            return pending.finally(() => {
                uploads.delete(pending);
                if(uploadSlots.get(index) === pending) uploadSlots.delete(index);
                session.schedule();
            });
        };
    }
    if(options.clear) {
        const original = window[options.clear];
        window[options.clear] = function(index, ...args) {
            if(working || uploads.size || session.isPreparing()) return;
            delete files[index];
            const old = previewUrls.get(index);
            if(old) { URL.revokeObjectURL(old.url); previewUrls.delete(index); }
            original.call(this, index, ...args); session.schedule();
        };
    }
    const renderCard = window.renderImageCard;
    window.renderImageCard = function(data, isNew = false) {
        options.card?.(data, isNew);
        if(!isActive()) {
            deferredCards.set(String(data.timestamp || data.images?.[0]), [data, isNew]);
            return;
        }
        return renderCard(data, isNew);
    };
    const loadHistory = window.loadHistory;
    let deferredHistory = false;
    window.loadHistory = function(...args) {
        if(!isActive()) { if(args[0] !== 1) deferredHistory = true; return Promise.resolve(); }
        return loadHistory.apply(this, args);
    };
    let iconsPending = false;
    const createIcons = window.lucide?.createIcons;
    if(createIcons) window.lucide.createIcons = function(...args) {
        if(!isActive()) { iconsPending = true; return; }
        return createIcons.apply(this, args);
    };
    function showResult() {
        if(!isActive()) { resultPending = true; return; }
        resultPending = false; options.renderResult?.();
    }
    function visibility() {
        schedulePoll(true);
        if(isActive()) {
            if(resultPending) showResult();
            for(const values of deferredCards.values()) renderCard(...values);
            deferredCards.clear();
            if(deferredHistory) { deferredHistory = false; void loadHistory(); }
            if(iconsPending) { iconsPending = false; createIcons.call(window.lucide); }
        }
        options.visibility?.(isActive());
    }
    let finishRestore;
    const restored = new Promise(resolve => { finishRestore = resolve; });
    session.register({isBusy, interrupt, save:async () => {
        await restored;
        if(restoreFailure) throw restoreFailure;
        await Promise.allSettled([...uploads]);
        const snapshot = {...files};
        const state = JSON.parse(JSON.stringify(options.capture()));
        const fields = await session.captureForm();
        const refs = {};
        for(const [index, file] of Object.entries(snapshot)) refs[index] = await session.persistFile(file);
        await session.write({version:1, fields, files:refs, state, scroll:window.scrollY,status:interrupted ? 'interrupted' : ''});
    }});
    const initialLoad = window.onload;
    window.onload = async function(event) {
        try {
            await initialLoad?.call(this, event);
            const draft = await session.read();
            if(draft?.version === 1) {
                interrupted = draft.status === 'interrupted';
                await session.restoreForm(draft.fields);
                for(const [index, ref] of Object.entries(draft.files || {})) files[index] = await session.restoreFile(ref);
                await options.restore(draft.state || {}, files);
                window.scrollTo(0, draft.scroll || 0);
            }
            ready = true;
            visibility();
            Promise.resolve(interrupted ? undefined : options.resume?.()).catch(error => {
                window.dispatchEvent(new CustomEvent('studio-draft-error', {detail:error.message}));
            });
        } catch(error) {
            restoreFailure = error;
            window.dispatchEvent(new CustomEvent('studio-draft-error', {detail:error.message}));
        } finally { finishRestore(); }
    };
    window.addEventListener('studio-page-visibility', visibility);
    return {isBusy, isActive, isInterrupted:()=>interrupted, fetch:taskFetch,
        bindRequest:()=>{const epoch=taskEpoch;return (input,init)=>taskFetch(input,init,epoch);},
        preview, showResult, schedule:() => session.schedule(),
        dataUrl:file => new Promise((resolve, reject) => {
            const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(file);
        })};
};
