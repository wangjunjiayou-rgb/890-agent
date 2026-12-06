(() => {
    'use strict';
    if(window.parent !== window) return;
    const isWorkbench = Boolean(document.getElementById('frame-canvas'));
    const terminal = new Set(['completed','rolled_back','failed','recovery_failed','cancelled']);
    const stoppable = new Set(['interrupting_tasks','downloading','validating','waiting_for_tasks','waiting_for_save','backing_up']);
    const operationKey = 'studio_update_operation';
    const clientId = () => StudioSession.clientId;
    let operationId = sessionStorage.getItem(operationKey) || '';
    let state = null, polling = false, starting = false, preparing = '', acknowledged = '', disconnectedAt = 0, pollTimer = null;
    let restoringHost = isWorkbench;
    let displayedPhase = '', actionError = '', dismissedOperationId = '', cancelling = null;
    const inertElements = new Map();
    const panel = document.createElement('dialog');
    panel.id = 'workbench-update-progress';
    panel.hidden = true;
    panel.setAttribute('aria-labelledby', 'workbench-update-title');
    panel.setAttribute('aria-describedby', 'workbench-update-status');
    panel.setAttribute('tabindex', '-1');
    panel.innerHTML = '<h2 id="workbench-update-title">软件更新</h2><div class="workbench-update-meter-meta"><p id="workbench-update-status" role="status" aria-live="polite"></p><span class="workbench-update-percent">0%</span></div><div class="workbench-update-meter"><progress max="100" aria-label="升级进度"></progress></div><div class="workbench-update-actions"><button type="button">取消升级</button></div>';
    document.body.append(panel);
    const style = document.createElement('style');
    style.textContent = `
        #workbench-update-progress {
            --update-panel:var(--card-solid,#fff);
            --update-text:var(--text,var(--text-main,#121212));
            --update-line:var(--line,#e5e5e5);
            --update-soft:var(--soft,#f4f4f4);
            --update-strong:var(--strong,#202020);
            --update-strong-text:var(--strong-text,#fff);
            position:fixed; inset:0; margin:auto; box-sizing:border-box;
            width:min(460px,calc(100vw - 32px)); height:fit-content;
            max-height:calc(100dvh - 32px); overflow:auto; padding:22px;
            border:1px solid var(--update-line);
            border-radius:20px; background:var(--update-panel); color:var(--update-text);
            font-family:inherit; box-shadow:0 22px 58px var(--shadow,rgba(0,0,0,.18));
        }
        .theme-dark #workbench-update-progress, .studio-theme-dark #workbench-update-progress {
            --update-panel:var(--card-solid,var(--studio-dark-panel));
            --update-line:var(--line,var(--studio-dark-line));
            --update-soft:var(--soft,var(--studio-dark-input));
            --update-strong:var(--strong,var(--studio-dark-strong));
            --update-strong-text:var(--strong-text,var(--studio-dark-on-strong));
        }
        #workbench-update-progress[hidden] { display:none; }
        #workbench-update-progress::backdrop { background:rgba(0,0,0,.32); backdrop-filter:blur(18px); }
        #workbench-update-progress h2 { margin:0 0 20px; font-size:15px; line-height:1.4; font-weight:800; color:var(--update-text); }
        #workbench-update-progress p { flex:1; min-width:0; margin:0; color:var(--update-text); font-size:12px; line-height:1.6; white-space:pre-wrap; overflow-wrap:anywhere; user-select:text; cursor:text; }
        #workbench-update-progress .workbench-update-meter { margin-top:10px; }
        #workbench-update-progress .workbench-update-meter-meta { display:flex; align-items:baseline; justify-content:space-between; gap:12px; font-size:12px; line-height:1.6; color:var(--update-text); }
        #workbench-update-progress .workbench-update-percent { font-variant-numeric:tabular-nums; }
        #workbench-update-progress progress { display:block; appearance:none; -webkit-appearance:none; width:100%; height:5px; border:0; border-radius:999px; overflow:hidden; background:var(--update-line); }
        #workbench-update-progress progress::-webkit-progress-bar { background:var(--update-line); border-radius:999px; }
        #workbench-update-progress progress::-webkit-progress-value { background:var(--update-text); border-radius:999px; }
        #workbench-update-progress progress::-moz-progress-bar { background:var(--update-text); border-radius:999px; }
        #workbench-update-progress .workbench-update-actions { display:flex; justify-content:flex-end; gap:8px; margin-top:20px; }
        #workbench-update-progress button { box-sizing:border-box; min-width:88px; height:36px; padding:0 14px; display:inline-flex; align-items:center; justify-content:center; text-align:center; border:1px solid var(--update-strong); border-radius:12px; background:var(--update-strong); color:var(--update-strong-text); font:inherit; font-size:12px; line-height:1; font-weight:750; cursor:pointer; }
        #workbench-update-progress button:hover:not(:disabled) { filter:brightness(.96); }
        #workbench-update-progress button:disabled { opacity:.6; cursor:wait; }
        #workbench-update-progress [hidden] { display:none; }
        #workbench-update-progress button:focus-visible { outline:2px solid var(--update-text); outline-offset:3px; }
    `;
    document.head.append(style);
    function closePanel() {
        dismissedOperationId = state?.operation_id || operationId;
        panel.close(); panel.hidden = true;
    }
    panel.addEventListener('cancel', event => {
        event.preventDefault();
        if(terminal.has(state?.phase)) closePanel();
    });
    async function request(url, options) {
        const response = await fetch(url, {cache:'no-store',...options});
        const value = await response.json();
        if(!response.ok) throw new Error(value.detail || value.message || '操作未完成');
        return value;
    }
    function post(url, body) { return request(url, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}); }
    function lockWorkspace(locked) {
        if(locked) {
            for(const element of document.body.children) {
                if(element === panel || ['SCRIPT','STYLE'].includes(element.tagName) || inertElements.has(element)) continue;
                inertElements.set(element, Boolean(element.inert)); element.inert = true;
            }
        } else {
            for(const [element, previous] of inertElements) element.inert = previous;
            inertElements.clear();
        }
    }
    function notifyCancel() { StudioSession.cancelUpdate(); lockWorkspace(false); acknowledged = ''; preparing = ''; }
    async function interruptPages(value) {
        if(value.task_policy !== 'interrupt' || terminal.has(value.phase)) return true;
        lockWorkspace(true);
        try {
            await StudioSession.interruptUpdate(value);
            return true;
        } catch(error) {
            if(operationId === value.operation_id && !terminal.has(state?.phase)) display({...value,message:`已暂停升级：${error.message}。当前工作尚未保存完整。`});
            return false;
        }
    }
    function display(value) {
        if(terminal.has(value.phase) && value.operation_id && value.operation_id === dismissedOperationId) return;
        if(displayedPhase !== value.phase) actionError = '';
        displayedPhase = value.phase;
        const detail = terminal.has(value.phase) ? (value.recovery_error || value.error || '') : '';
        const incompletePackage = value.phase === 'failed' && /^更新源缺少关键文件[：:]/.test(detail);
        const message = incompletePackage ? [
            '更新源的文件不完整，暂时无法升级。当前版本仍可正常使用。',
            value.previous_version ? `当前版本：${value.previous_version}` : '',
            value.target_version ? `更新源版本：${value.target_version}` : '',
            detail,
        ].filter(Boolean).join('\n') : (value.message || '正在准备更新…') + (detail ? `\n${detail}` : '');
        panel.querySelector('p').textContent = message + (actionError ? `\n${actionError}` : '');
        const progress = panel.querySelector('progress');
        const reportedProgress = Number(value.progress || 0);
        progress.value = Number.isFinite(reportedProgress) ? Math.max(0, Math.min(100, reportedProgress)) : 0;
        progress.hidden = terminal.has(value.phase);
        panel.querySelector('.workbench-update-meter').hidden = progress.hidden;
        panel.querySelector('.workbench-update-percent').textContent = `${Math.round(progress.value)}%`;
        panel.querySelector('.workbench-update-percent').hidden = progress.hidden;
        const button = panel.querySelector('button');
        button.hidden = !stoppable.has(value.phase) && !terminal.has(value.phase);
        button.textContent = terminal.has(value.phase) ? '关闭' : '取消升级';
        button.disabled = !terminal.has(value.phase) && cancelling?.operationId === value.operation_id;
        panel.hidden = false;
        if(!panel.open) panel.showModal();
        window.setUpdateButtonState?.(terminal.has(value.phase) ? 'idle' : 'updating');
    }
    async function savePages(value) {
        const key = `${value.operation_id}:${value.save_round}`;
        if(preparing === key || acknowledged === key) return;
        preparing = key;
        lockWorkspace(true);
        try {
            await StudioSession.prepareUpdate(value);
            if(preparing !== key) return;
            await post(`/api/update/operations/${value.operation_id}/ready`, {client_id:clientId(),save_round:value.save_round,ready:true});
            if(preparing === key) acknowledged = key;
        } catch(error) {
            if(preparing !== key) return;
            notifyCancel();
            await post(`/api/update/operations/${value.operation_id}/ready`, {client_id:clientId(),save_round:value.save_round,ready:false,error:error.message}).catch(() => {});
            if(operationId !== value.operation_id || state?.phase !== 'waiting_for_save' || state?.save_round !== value.save_round) return;
            display({...value,message:`已暂停升级：${error.message}。原服务仍可使用，修复后将重新尝试保存。`});
        } finally { if(preparing === key) preparing = ''; }
    }
    async function complete(value) {
        if(value.phase === 'completed' || value.phase === 'rolled_back') {
            const info = await request('/api/app-info');
            if(starting || operationId !== value.operation_id) return;
            if(!info.instance_id || info.instance_id === value.previous_instance_id || info.instance_id !== value.instance_id || info.operation_id !== value.operation_id) return;
            const expectedVersion = value.phase === 'completed' ? value.target_version : value.previous_version;
            const expectedRelease = value.phase === 'completed' ? value.release_id : value.previous_release_id;
            if(info.runtime_version !== expectedVersion || !expectedRelease || info.release_id !== expectedRelease) return;
            const draft = isWorkbench ? await StudioSession.read() : null;
            if(starting || operationId !== value.operation_id) return;
            sessionStorage.setItem('studio_update_notice', value.phase === 'completed' ? '更新完成，已恢复当前工作。' : '新版启动未通过检查，已自动恢复到原版本。');
            if(draft?.activePage) {
                const url = new URL(location.href);
                url.searchParams.set('page', draft.activePage);
                if(draft.activePage === 'canvas' && draft.canvasFrame) url.searchParams.set('canvasFrame', draft.canvasFrame);
                history.replaceState(history.state, '', url);
            }
            operationId = '';
            sessionStorage.removeItem(operationKey);
            clearTimeout(pollTimer);
            location.reload();
        } else {
            notifyCancel();
            sessionStorage.removeItem(operationKey);
            operationId = '';
        }
    }
    async function poll() {
        if(polling) return;
        clearTimeout(pollTimer);
        polling = true;
        let polledOperation = operationId;
        try {
            await StudioSession.ready;
            const requestedOperation = operationId;
            polledOperation = requestedOperation;
            let value = await request('/api/update/status' + (requestedOperation ? `?operation_id=${encodeURIComponent(requestedOperation)}` : ''));
            if(operationId !== requestedOperation) return;
            if(requestedOperation && terminal.has(value.phase)) {
                const latest = await request('/api/update/status');
                if(operationId !== requestedOperation) return;
                if(latest.operation_id && latest.operation_id !== value.operation_id) {
                    notifyCancel();
                    value = latest;
                }
            }
            disconnectedAt = 0;
            if(!value.operation_id) return;
            if(!operationId && terminal.has(value.phase)) return;
            operationId = value.operation_id;
            polledOperation = operationId;
            sessionStorage.setItem(operationKey, operationId);
            state = value; display(value);
            void interruptPages(value);
            if(value.phase === 'waiting_for_tasks' && value.task_policy !== 'interrupt') notifyCancel();
            if(value.phase === 'waiting_for_save' && (value.required_clients || []).includes(clientId())) void savePages(value);
            if(terminal.has(value.phase)) await complete(value);
        } catch(error) {
            if(!starting && operationId && operationId === polledOperation) {
                disconnectedAt ||= Date.now();
                display({phase:'starting',message:Date.now() - disconnectedAt < 120000 ? '服务正在重启，连接恢复后会自动刷新此页…' : '仍未连接到服务。请保留此页，恢复后会继续核验；尚未确认升级成功。'});
            }
        } finally { polling = false; pollTimer = setTimeout(poll, operationId ? 2000 : 15000); }
    }
    panel.querySelector('button').onclick = async () => {
        if(terminal.has(state?.phase)) { closePanel(); return; }
        if(cancelling) return;
        const pendingCancel = {operationId};
        cancelling = pendingCancel;
        panel.querySelector('button').disabled = true;
        const stillCurrent = () => cancelling === pendingCancel && operationId === pendingCancel.operationId && !terminal.has(state?.phase);
        try {
            actionError = '';
            const value = await post(`/api/update/operations/${pendingCancel.operationId}/cancel`, {});
            if(stillCurrent()) {
                state = value; display(state);
                if(terminal.has(value.phase)) await complete(value);
            }
        } catch(error) {
            if(stillCurrent()) { actionError = `取消未完成：${error.message}`; display(state); }
        } finally {
            if(cancelling === pendingCancel) { cancelling = null; panel.querySelector('button').disabled = false; }
        }
    };
    window.StudioUpdater = {
        isRunning: () => starting || !!(operationId && !terminal.has(state?.phase)),
        async start(options = {}) {
            if(this.isRunning()) { if(state) display(state); return; }
            starting = true;
            cancelling = null;
            try {
                await heartbeat();
                state = await post('/api/update/start', {...options,task_policy:'interrupt',client_id:clientId()});
                operationId = state.operation_id;
                sessionStorage.setItem(operationKey, operationId);
                acknowledged = ''; actionError = ''; dismissedOperationId = ''; display(state);
                void interruptPages(state);
                poll();
            } catch(error) { window.showUpdateMessage?.(`升级未开始：${error.message}`); }
            finally { starting = false; }
        },
    };
    async function heartbeat() {
        await StudioSession.ready;
        const chat=isWorkbench && document.getElementById('frame-gpt-chat')?.contentWindow;
        if (chat && await chat.scheduledNotificationHeartbeat?.(clientId()).catch(()=>false)) return;
        await post('/api/workspace/clients', {client_id:clientId()});
    }
    heartbeat().catch(() => {});
    setInterval(() => heartbeat().catch(() => {}), 15000);
    function validCanvasFrame(raw) {
        if(!raw) return '';
        try {
            const url = new URL(raw, location.origin);
            if(url.origin === location.origin && CANVAS_FRAME_ROUTES.includes(url.pathname)) return `${url.pathname}${url.search}${url.hash}`;
        } catch(error) {}
        return '';
    }
    function currentCanvasFrame(frame) {
        try {
            const live = validCanvasFrame(frame?.contentWindow?.location.href);
            if(live) return live;
        } catch(error) {}
        return validCanvasFrame(frame?.getAttribute('src'));
    }
    if(isWorkbench) {
    StudioSession.register({isBusy:() => restoringHost,save:async () => {
        const canvas = document.getElementById('frame-canvas');
        await StudioSession.write({activePage:document.body.dataset.activePage,canvasFrame:currentCanvasFrame(canvas)});
    }});
    const restoreNavigationRevision = document.body.dataset.navigationRevision || '0';
    StudioSession.read().then(async draft => {
        if(!draft) return;
        const savedCanvasFrame = versionedCanvasFrameSrc(validCanvasFrame(draft.canvasFrame));
        if(savedCanvasFrame && (document.body.dataset.navigationRevision || '0') === restoreNavigationRevision) {
            const frame = document.getElementById('frame-canvas');
            if(!frame || frame.dataset.explicitCanvasRoute === '1') return;
            if(!frame.getAttribute('src')) frame.dataset.src = savedCanvasFrame;
            else if(document.body.dataset.activePage === 'canvas') {
                let live = '';
                try { live = frame.contentWindow.location.href; } catch(error) {}
                const current = validCanvasFrame(live === 'about:blank' ? frame.getAttribute('src') : live);
                if(current && current === validCanvasFrame(frame.dataset.src)
                        && new URL(current, location.origin).pathname === '/static/canvas-list.html' && current !== savedCanvasFrame) {
                    frame.dataset.src = savedCanvasFrame;
                    frame.src = savedCanvasFrame;
                }
            }
        }
    }).then(() => { restoringHost = false; }).catch(error => {
        window.showUpdateMessage?.(`当前工作尚未恢复完整：${error.message}。请刷新后再升级。`);
    });
    }
    const notice = sessionStorage.getItem('studio_update_notice');
    if(notice) { sessionStorage.removeItem('studio_update_notice'); window.showUpdateMessage?.(notice); }
    poll();
})();
