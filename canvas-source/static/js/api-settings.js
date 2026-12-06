const PROVIDER_ID = 'promo890';
const PROVIDER_NAME = 'API 平台';
const BASE_URL = 'https://api.aiuxu.com';
const CHAT_MODELS = ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6-luna'];
const IMAGE_MODELS = ['gpt-image-2.5-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2'];
const VIDEO_MODELS = ['doubao-seedance-2.0', 'doubao-seedance-2.5'];

const statusEl = document.getElementById('status');
const keyInput = document.getElementById('keyInput');
const keyHint = document.getElementById('keyHint');
const saveBtn = document.getElementById('saveBtn');
const clearBtn = document.getElementById('clearBtn');
const crossBorderProvidersEl = document.getElementById('crossBorderProviders');
const crossBorderConfiguredEl = document.getElementById('crossBorderConfigured');
const workbenchModuleStateEl = document.getElementById('workbenchModuleState');
const crossBorderModuleStateEl = document.getElementById('crossBorderModuleState');
const apiModuleButtons = [...document.querySelectorAll('[data-api-module]')];
const apiModulePanels = [...document.querySelectorAll('[data-api-panel]')];
const apiModuleListEl = document.querySelector('.api-module-list');

let provider = null;
let providerSavePending = false;
let crossBorderProviders = [];
const API_MODULE_HASHES = { workbench: '#workbench-api', 'cross-border': '#cross-border-api' };
function apiModuleFromLocation() {
    return Object.keys(API_MODULE_HASHES).find(module => API_MODULE_HASHES[module] === location.hash) || 'workbench';
}
let activeApiModule = apiModuleFromLocation();
const apiModuleStatuses = {
    workbench: { text: '', tone: '' },
    'cross-border': { text: '', tone: '' }
};

function renderActiveStatus() {
    const state = apiModuleStatuses[activeApiModule] || { text: '', tone: '' };
    statusEl.textContent = state.text || '';
    statusEl.classList.toggle('ok', state.tone === 'ok');
    statusEl.classList.toggle('warn', state.tone === 'warn');
}

function setStatus(text, tone = '', module = activeApiModule) {
    apiModuleStatuses[module] = { text: text || '', tone };
    if (module === activeApiModule) renderActiveStatus();
}

function setModuleState(element, text, tone = '') {
    if (!element) return;
    element.textContent = text;
    element.classList.toggle('ready', tone === 'ready');
    element.classList.toggle('missing', tone === 'missing');
    element.classList.toggle('pending', tone === 'pending');
    element.classList.toggle('failed', tone === 'failed');
}

function activateApiModule(module, options = {}) {
    const nextModule = API_MODULE_HASHES[module] ? module : 'workbench';
    activeApiModule = nextModule;
    apiModuleButtons.forEach(button => {
        const selected = button.dataset.apiModule === nextModule;
        button.classList.toggle('active', selected);
        button.setAttribute('aria-selected', String(selected));
        button.tabIndex = selected ? 0 : -1;
    });
    apiModulePanels.forEach(panel => {
        panel.hidden = panel.dataset.apiPanel !== nextModule;
    });
    closeCrossProviderSelects();
    renderActiveStatus();
    if (options.updateHistory) {
        const hash = API_MODULE_HASHES[nextModule];
        if (location.hash !== hash) history.pushState({ apiModule: nextModule }, '', hash);
    }
    if (options.focus) {
        apiModuleButtons.find(button => button.dataset.apiModule === nextModule)?.focus();
    }
}

function syncApiModuleFromLocation() {
    activateApiModule(apiModuleFromLocation());
}

function syncApiModuleOrientation() {
    apiModuleListEl?.setAttribute('aria-orientation', window.matchMedia('(max-width:860px)').matches ? 'horizontal' : 'vertical');
}

function maskText(item) {
    if (!item?.has_key) return '还没有保存 API Key。';
    return `当前 Key 已保存：${item.key_env || 'API/.env'}`;
}

function savedSecretPlaceholder(label, masked) {
    return `保持当前 ${label} ·${masked || '已保存'}`;
}

function fixedProvider(apiKey = '') {
    const item = {
        id: PROVIDER_ID,
        name: PROVIDER_NAME,
        base_url: BASE_URL,
        protocol: 'apimart',
        image_request_mode: 'openai',
        image_generation_endpoint: '',
        image_edit_endpoint: '',
        enabled: true,
        primary: true,
        image_models: IMAGE_MODELS,
        chat_models: CHAT_MODELS,
        video_models: VIDEO_MODELS,
        model_protocols: {},
        ms_loras: [],
        ms_defaults_version: 0
    };
    if (apiKey) item.api_key = apiKey;
    return item;
}

function notifyChanged() {
    const message = { type: 'providers-changed', updated_at: Date.now() };
    try { new BroadcastChannel('studio-api').postMessage(message); } catch(e) {}
    try { window.parent?.postMessage(message, '*'); } catch(e) {}
}

async function loadProvider() {
    setModuleState(workbenchModuleStateEl, '读取中', 'pending');
    setStatus('正在读取配置...', '', 'workbench');
    try {
        const list = await readProviderList();
        provider = list.find(item => item.id === PROVIDER_ID) || fixedProvider();
        keyInput.placeholder = provider.has_key
            ? savedSecretPlaceholder('Key', provider.key_preview)
            : '粘贴你的 API Key';
        keyHint.textContent = maskText(provider);
        setModuleState(workbenchModuleStateEl, provider.has_key ? '已配置' : '未配置', provider.has_key ? 'ready' : 'missing');
        setStatus(provider.has_key ? '已配置' : '未配置', provider.has_key ? 'ok' : 'warn', 'workbench');
    } catch (error) {
        keyHint.textContent = '配置读取失败，请确认后端服务已启动。';
        setModuleState(workbenchModuleStateEl, '读取失败', 'failed');
        setStatus('读取失败', 'warn', 'workbench');
    } finally {
        if (window.lucide) window.lucide.createIcons();
    }
}

async function readProviderList() {
    const response = await fetch('/api/providers', { cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !Array.isArray(data.providers) || !data.providers.length) {
        throw new Error('配置读取失败，请稍后重试。');
    }
    return data.providers;
}

const PROVIDER_CONFIG_FIELDS = ['id', 'name', 'base_url', 'protocol', 'image_request_mode',
    'image_generation_endpoint', 'image_edit_endpoint', 'enabled', 'primary', 'image_models',
    'chat_models', 'video_models', 'model_protocols', 'ms_loras', 'ms_defaults_version',
    'rh_apps', 'rh_workflows', 'volcengine_project_name', 'volcengine_region'];

async function saveProviderCredential(providerId, key, clear) {
    // PUT replaces the complete list. Read fresh configuration and change only this key.
    const providers = (await readProviderList()).map(item => Object.fromEntries(
        PROVIDER_CONFIG_FIELDS.filter(field => Object.prototype.hasOwnProperty.call(item, field)).map(field => [field, item[field]])
    ));
    let item = providers.find(entry => entry.id === providerId);
    if (!item) {
        item = fixedProvider();
        if (providers.some(entry => entry.primary)) item.primary = false;
        providers.push(item);
    }
    if (clear) item.clear_key = true;
    else item.api_key = key;
    const response = await fetch('/api/providers', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(providers)
    });
    if (!response.ok) throw new Error('保存失败，请稍后重试。');
}

function setProviderSavePending(pending) {
    providerSavePending = pending;
    [saveBtn, clearBtn].forEach(button => { button.disabled = pending; });
}

async function saveProvider(options = {}) {
    if (providerSavePending) return;
    const key = options.clear ? '' : keyInput.value.trim();
    if (!options.clear && !key) {
        setStatus('请输入 API Key', 'warn', 'workbench');
        keyInput.focus();
        return;
    }
    setProviderSavePending(true);
    setStatus(options.clear ? '正在清空...' : '正在保存...', '', 'workbench');
    try {
        await saveProviderCredential(PROVIDER_ID, key, Boolean(options.clear));
        keyInput.value = '';
        notifyChanged();
        await loadProvider();
        setStatus(options.clear ? '已清空' : '已保存', options.clear ? 'warn' : 'ok', 'workbench');
    } catch (error) {
        setStatus(error.message || '保存失败', 'warn', 'workbench');
    } finally {
        setProviderSavePending(false);
    }
}

saveBtn.addEventListener('click', () => saveProvider());
clearBtn.addEventListener('click', () => saveProvider({ clear: true }));
apiModuleButtons.forEach(button => {
    button.addEventListener('click', () => activateApiModule(button.dataset.apiModule, { updateHistory: true }));
    button.addEventListener('keydown', event => {
        if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const currentIndex = apiModuleButtons.indexOf(button);
        const nextIndex = event.key === 'Home'
            ? 0
            : event.key === 'End'
                ? apiModuleButtons.length - 1
                : (currentIndex + (event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : -1) + apiModuleButtons.length) % apiModuleButtons.length;
        activateApiModule(apiModuleButtons[nextIndex].dataset.apiModule, { updateHistory: true, focus: true });
    });
});
window.addEventListener('popstate', syncApiModuleFromLocation);
window.addEventListener('hashchange', syncApiModuleFromLocation);
window.addEventListener('resize', syncApiModuleOrientation, { passive: true });
window.addEventListener('message', event => {
    if (event.origin === location.origin && event.source === window.parent && event.data?.type === 'studio-theme' && window.StudioTheme) {
        window.StudioTheme.set(event.data.theme);
    }
});

syncApiModuleOrientation();
activateApiModule(activeApiModule);

function escapeHtml(value) {
    const div = document.createElement('div');
    div.textContent = value ?? '';
    return div.innerHTML;
}

async function crossBorderApi(url, options = {}) {
    const response = await fetch(url, { cache: 'no-store', ...options });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail || '请求失败');
    return data;
}

function crossProviderState(item) {
    if (!item.ready) return { key: '', label: '未配置' };
    if (item.active_transport === 'mcp') {
        return item.mcp_ready
            ? { key: 'ready', label: `MCP · ${item.mcp_covered_count ?? 0}/${item.mcp_candidate_count ?? 0} 技能` }
            : { key: 'pending', label: 'MCP · 待检查' };
    }
    return { key: 'ready', label: item.active_transport === 'api' ? 'API · 已配置' : '已配置' };
}

function renderCrossProviderField(field, wide) {
    const classes = `cross-provider-field ${wide || field.id === 'base_url' || field.id === 'mcp_url' ? 'wide' : ''}`;
    const options = field.options || [];
    const selected = options.find(option => option.value === field.value) || options[0] || { value: '', label: '' };
    const placeholder = field.secret && field.configured
        ? savedSecretPlaceholder(field.label, field.masked)
        : `填写 ${field.label}`;
    const control = field.type === 'select'
        ? `<div class="cross-workbench-select" data-cross-select>
            <input data-cross-field="${escapeHtml(field.id)}" type="hidden" value="${escapeHtml(selected.value)}">
            <button class="cross-workbench-select-trigger" type="button" data-cross-select-toggle aria-haspopup="listbox" aria-expanded="false">
                <span data-cross-select-label>${escapeHtml(selected.label)}</span><i data-lucide="chevron-down"></i>
            </button>
            <div class="cross-workbench-select-menu" role="listbox" hidden>
                ${options.map(option => `<button class="cross-workbench-select-option ${option.value === selected.value ? 'selected' : ''}" type="button" role="option" aria-selected="${option.value === selected.value}" data-cross-select-option="${escapeHtml(option.value)}"><span>${escapeHtml(option.label)}</span><i data-lucide="check"></i></button>`).join('')}
            </div>
        </div>`
        : `<input data-cross-field="${escapeHtml(field.id)}" aria-label="${escapeHtml(field.label)}" type="${field.secret ? 'password' : 'text'}" autocomplete="off" value="${field.secret ? '' : escapeHtml(field.value)}" placeholder="${escapeHtml(placeholder)}">`;
    const hint = field.secret
        ? `<div class="cross-provider-field-hint ${field.configured ? 'configured' : ''}">${field.configured ? `当前凭证已保存：${escapeHtml(field.env || '服务端环境变量')}` : '尚未保存凭证'}</div>`
        : '';
    return `<div class="${classes}"><div class="label-line"><span>${escapeHtml(field.label)}</span>${field.secret && field.configured ? '<span class="cross-provider-saved-badge">已保存</span>' : ''}</div><div class="field-frame">${control}</div>${hint}</div>`;
}

function closeCrossProviderSelects(except = null) {
    crossBorderProvidersEl?.querySelectorAll('[data-cross-select]').forEach(select => {
        if (select === except) return;
        select.classList.remove('open');
        select.querySelector('[data-cross-select-toggle]')?.setAttribute('aria-expanded', 'false');
        const menu = select.querySelector('.cross-workbench-select-menu');
        if (menu) menu.hidden = true;
    });
}

function setCrossProviderSelectOpen(select, open) {
    closeCrossProviderSelects(open ? select : null);
    select.classList.toggle('open', open);
    select.querySelector('[data-cross-select-toggle]')?.setAttribute('aria-expanded', String(open));
    const menu = select.querySelector('.cross-workbench-select-menu');
    if (menu) menu.hidden = !open;
}

function chooseCrossProviderSelectOption(select, option, focus = true) {
    const input = select.querySelector('[data-cross-field]');
    const label = select.querySelector('[data-cross-select-label]');
    if (input) input.value = option.dataset.crossSelectOption || '';
    if (label) label.textContent = option.querySelector('span')?.textContent || '';
    select.querySelectorAll('[data-cross-select-option]').forEach(item => {
        const selected = item === option;
        item.classList.toggle('selected', selected);
        item.setAttribute('aria-selected', String(selected));
    });
    setCrossProviderSelectOpen(select, false);
    if (focus) select.querySelector('[data-cross-select-toggle]')?.focus();
    if (focus) window.StudioSession?.schedule();
}

function renderCrossProviderFields(item) {
    const groups = [];
    (item.fields || []).forEach(field => {
        const name = field.group || '通用';
        let group = groups.find(entry => entry.name === name);
        if (!group) { group = { name, fields: [] }; groups.push(group); }
        group.fields.push(field);
    });
    const meta = {
        '通用': { label: '接入方式', icon: 'sliders-horizontal' },
        'MCP': { label: 'MCP 配置', icon: 'plug-zap' },
        'API': { label: 'API 配置', icon: 'key-round' }
    };
    return groups.map(group => {
        const groupMeta = meta[group.name] || { label: group.name, icon: 'settings-2' };
        return `<div class="cross-provider-group"><div class="cross-provider-group-title"><i data-lucide="${groupMeta.icon}"></i><span>${escapeHtml(groupMeta.label)}</span></div><div class="cross-provider-fields">${group.fields.map(field => renderCrossProviderField(field, group.fields.length === 1)).join('')}</div></div>`;
    }).join('');
}

function renderCrossBorderProviders() {
    if (!crossBorderProvidersEl) return;
    const configuredCount = crossBorderProviders.filter(item => item.ready).length;
    crossBorderConfiguredEl.textContent = `${configuredCount} / ${crossBorderProviders.length} 已配置`;
    setModuleState(crossBorderModuleStateEl, `已配置 ${configuredCount}/${crossBorderProviders.length}`, configuredCount ? 'ready' : 'missing');
    crossBorderProvidersEl.innerHTML = crossBorderProviders.map(item => { const state = crossProviderState(item); return `<article class="cross-provider-card" data-cross-provider="${escapeHtml(item.id)}">
        <div class="cross-provider-head"><div class="cross-provider-name"><span class="cross-provider-name-mark"><i data-lucide="database"></i></span>${escapeHtml(item.display_name || item.name)}</div><span class="cross-provider-state ${state.key}">${escapeHtml(state.label)}</span></div>
        <div class="cross-provider-note">${escapeHtml(item.note)}${item.mcp_error && item.api_configured ? ` MCP 检查失败时将使用 API。` : ''}</div>
        ${renderCrossProviderFields(item)}
        <div class="cross-provider-actions"><div class="cross-provider-actions-left"><a class="cross-provider-doc" href="${escapeHtml(item.docs)}" target="_blank" rel="noreferrer"><i data-lucide="external-link"></i><span>官方文档</span></a></div><div class="cross-provider-actions-right"><button class="cross-mini-btn" type="button" data-cross-test><i data-lucide="plug-zap"></i><span>连接检查</span></button><button class="cross-mini-btn danger" type="button" data-cross-clear><i data-lucide="trash-2"></i><span>清空</span></button><button class="cross-mini-btn save" type="button" data-cross-save><i data-lucide="save"></i><span>保存</span></button></div></div>
    </article>`; }).join('');
    window.lucide?.createIcons();
}

function captureCrossProviderChanges(excludeId, includeSecrets = false) {
    const changes = {};
    for (const card of document.querySelectorAll('[data-cross-provider]')) {
        if (card.dataset.crossProvider === excludeId) continue;
        const provider = crossBorderProviders.find(item => item.id === card.dataset.crossProvider);
        const values = {};
        for (const input of card.querySelectorAll('[data-cross-field]')) {
            const original = provider?.fields?.find(field => field.id === input.dataset.crossField);
            if (!original) continue;
            if (original.secret ? includeSecrets && input.value : input.value !== String(original.value ?? '')) values[input.dataset.crossField] = input.value;
        }
        if (Object.keys(values).length) changes[card.dataset.crossProvider] = values;
    }
    return changes;
}

function restoreCrossProviderChanges(changes, includeSecrets = false) {
    for (const card of document.querySelectorAll('[data-cross-provider]')) {
        const values = changes?.[card.dataset.crossProvider] || {};
        for (const input of card.querySelectorAll('[data-cross-field]')) {
            if ((!includeSecrets && input.type === 'password') || !Object.hasOwn(values, input.dataset.crossField)) continue;
            const select = input.closest('[data-cross-select]');
            if (select) {
                const option = [...select.querySelectorAll('[data-cross-select-option]')].find(item => item.dataset.crossSelectOption === values[input.dataset.crossField]);
                if (option) chooseCrossProviderSelectOption(select, option, false);
            } else input.value = values[input.dataset.crossField];
        }
    }
}

async function loadCrossBorderProviders(savedProviderId) {
    if (!crossBorderProvidersEl) return;
    setModuleState(crossBorderModuleStateEl, '读取中', 'pending');
    setStatus('正在读取配置...', '', 'cross-border');
    try {
        const data = await crossBorderApi('/api/cross-border/providers');
        const pendingChanges = captureCrossProviderChanges(savedProviderId, true);
        crossBorderProviders = data.providers || [];
        renderCrossBorderProviders();
        restoreCrossProviderChanges(pendingChanges, true);
        setStatus('配置已载入', 'ok', 'cross-border');
    } catch (error) {
        crossBorderProvidersEl.innerHTML = `<div class="hint">跨境 API 配置读取失败：${escapeHtml(error.message)}</div>`;
        setModuleState(crossBorderModuleStateEl, '读取失败', 'failed');
        setStatus('读取失败', 'warn', 'cross-border');
    }
}

async function saveCrossBorderProvider(card, clear = false) {
    const id = card.dataset.crossProvider;
    const values = {};
    card.querySelectorAll('[data-cross-field]').forEach(input => { if (input.value.trim()) values[input.dataset.crossField] = input.value.trim(); });
    const current = crossBorderProviders.find(item => item.id === id);
    if (!clear && !Object.keys(values).length) { setStatus('请填写要保存的凭证', 'warn', 'cross-border'); return; }
    const clearFields = clear ? (current?.fields || []).map(field => field.id) : [];
    try {
        setStatus(clear ? '正在清空...' : '正在保存...', '', 'cross-border');
        await crossBorderApi('/api/cross-border/providers', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: id, values, clear_fields: clearFields }) });
        await loadCrossBorderProviders(id);
        notifyChanged();
        setStatus(clear ? '已清空' : '已保存', clear ? 'warn' : 'ok', 'cross-border');
    } catch (error) { setStatus(error.message, 'warn', 'cross-border'); }
}

async function testCrossBorderProvider(card) {
    try {
        setStatus('正在检查配置...', '', 'cross-border');
        const data = await crossBorderApi(`/api/cross-border/providers/${card.dataset.crossProvider}/test`, { method: 'POST' });
        await loadCrossBorderProviders();
        notifyChanged();
        setStatus(data.message || '配置检查通过', data.warning ? 'warn' : 'ok', 'cross-border');
    } catch (error) { setStatus(error.message, 'warn', 'cross-border'); }
}

crossBorderProvidersEl?.addEventListener('click', event => {
    const select = event.target.closest('[data-cross-select]');
    const option = event.target.closest('[data-cross-select-option]');
    if (select && option) { chooseCrossProviderSelectOption(select, option); return; }
    if (select && event.target.closest('[data-cross-select-toggle]')) {
        setCrossProviderSelectOpen(select, !select.classList.contains('open'));
        return;
    }
    const card = event.target.closest('[data-cross-provider]');
    if (!card) return;
    if (event.target.closest('[data-cross-save]')) saveCrossBorderProvider(card);
    if (event.target.closest('[data-cross-clear]')) saveCrossBorderProvider(card, true);
    if (event.target.closest('[data-cross-test]')) testCrossBorderProvider(card);
});

crossBorderProvidersEl?.addEventListener('keydown', event => {
    const select = event.target.closest('[data-cross-select]');
    if (!select) return;
    const options = [...select.querySelectorAll('[data-cross-select-option]')];
    if (event.target.matches('[data-cross-select-toggle]')) {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setCrossProviderSelectOpen(select, true);
            const selectedIndex = Math.max(0, options.findIndex(option => option.classList.contains('selected')));
            options[event.key === 'ArrowDown' ? selectedIndex : Math.max(0, selectedIndex - 1)]?.focus();
        } else if (event.key === 'Escape' && select.classList.contains('open')) {
            event.preventDefault();
            setCrossProviderSelectOpen(select, false);
        }
        return;
    }
    const index = options.indexOf(event.target.closest('[data-cross-select-option]'));
    if (index < 0) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        options[(index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length]?.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        options[event.key === 'Home' ? 0 : options.length - 1]?.focus();
    } else if (event.key === 'Escape') {
        event.preventDefault();
        setCrossProviderSelectOpen(select, false);
        select.querySelector('[data-cross-select-toggle]')?.focus();
    }
});

document.addEventListener('pointerdown', event => {
    if (!event.target.closest('[data-cross-select]')) closeCrossProviderSelects();
});


const settingsDraftReady = Promise.all([loadProvider(), loadCrossBorderProviders()]).then(async () => {
    const draft = await window.StudioSession?.read();
    if (!draft) return;
    restoreCrossProviderChanges(draft.crossFields);
    if (!location.hash && draft.activeModule) activateApiModule(draft.activeModule);
    window.scrollTo(0, draft.scroll || 0);
});
settingsDraftReady.catch(error => setStatus(error.message || '设置草稿恢复失败', 'warn'));
window.StudioSession?.register({save:async () => {
    await settingsDraftReady;
    if([...document.querySelectorAll('input[type="password"]')].some(input => input.value.trim())) throw new Error('设置中还有未保存的密钥，请先保存设置，再继续升级');
    const crossFields = captureCrossProviderChanges();
    await StudioSession.write({crossFields,activeModule:activeApiModule,scroll:window.scrollY});
}});

// Escape still closes the containing settings dialog when focus is inside this frame.
document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (new URLSearchParams(location.search).get('embed') !== 'agent-settings') return;
    try { if (window.parent.location.origin === location.origin) window.parent.AgentSettings?.close?.(); } catch (_) {}
});
