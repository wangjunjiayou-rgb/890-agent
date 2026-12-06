const PAGE_SIZE = 24;
const ALI1688_IMAGE_MATCH_SLUG = 'wenmai-sorftime-ali1688-product-search-from-image';
const PROVIDER_ORDER = ['sorftime', 'sellersprite', 'onebound', 'sif', 'keepa'];
const SITE_OPTIONS = ['US', 'GB', 'DE', 'FR', 'JP', 'CA', 'IT', 'ES', 'IN', 'MX', 'AU', 'AE', 'SA', 'BR', 'VN', 'ID', 'SG', 'TH', 'MY', 'TW', 'PH'];
const state = {
    catalog: [], providers: [], selected: '', status: 'available', category: '全部技能', search: '',
    visible: PAGE_SIZE, runId: '', pollTimer: 0, running: false, pickerOpen: false,
    pickerQuery: '', pickerActive: 0, loadObserver: null, uiSkill: '', sitePickerOpen: false,
    siteQuery: '', siteActive: 0, currentRecord: null, runnableVerified: 0, conditionsOpen: false,
};
const $ = id => document.getElementById(id);
const runRequests = new Set(), interruptedRuns = new Set();
let runEpoch = 0;

function escapeHtml(value) { const div = document.createElement('div'); div.textContent = value ?? ''; return div.innerHTML; }
function toast(message) { const el = $('toast'); el.textContent = message; el.hidden = false; clearTimeout(toast.timer); toast.timer = setTimeout(() => el.hidden = true, 3200); }
async function api(url, options = {}) {
    const controller = /^\/api\/cross-border\/runs(?:\/|$)/.test(url) ? new AbortController() : null;
    if(controller) runRequests.add(controller);
    try {
        const response = await fetch(url, { cache:'no-store', ...options, ...(controller ? {signal:controller.signal} : {}) });
        const data = await response.json().catch(() => ({}));
        if(controller?.signal.aborted) throw Object.assign(new Error('已为升级中断'), {name:'AbortError'});
        if(!response.ok) {
            const staleBackend = response.status === 404 && (url === '/api/cross-border/skills' || url === '/api/cross-border/providers');
            const error = new Error(staleBackend ? '更新后服务尚未重启，请关闭后台窗口并重新打开工作台' : (data.detail || '请求失败'));
            error.status = response.status; throw error;
        }
        return data;
    } finally { if(controller) runRequests.delete(controller); }
}
function currentSkill() { return state.catalog.find(item => item.slug === state.selected) || null; }
function validateRunInput(skill, input, parameters = {}) {
    if (skill?.slug === ALI1688_IMAGE_MATCH_SLUG) {
        const isAsin = /(?<![A-Z0-9])B0[A-Z0-9]{8}(?![A-Z0-9])/i.test(input);
        const is1688Link = /https?:\/\/[^\s<>]*1688\.com\/[^\s<>]*\/offer\/\d{8,16}/i.test(input) || /https?:\/\/[^\s<>]*1688\.com\/offer\/\d{8,16}/i.test(input);
        const is1688Id = /^\s*\d{8,16}\s*$/.test(input);
        const isUrl = /https?:\/\/[^\s<>]+/i.test(input);
        if (!isAsin && !is1688Link && !is1688Id && !isUrl) return '请输入 Amazon ASIN、1688 商品 ID、商品链接或公开图片 URL';
        if (isUrl && !isAsin && !is1688Link && !String(parameters.product_name || '').trim()) return '直接使用图片 URL 时必须填写商品名称，系统会用图片和名称双重核验';
        const resultLimit = Number(parameters.limit ?? 20);
        const searchPages = Number(parameters.search_pages ?? 30);
        if (!Number.isInteger(resultLimit) || resultLimit < 1 || resultLimit > 100) return '生成结果数量必须是 1 到 100 的整数';
        if (!Number.isInteger(searchPages) || searchPages < 1 || searchPages > 100) return '检索范围页数必须是 1 到 100 的整数';
        if (parameters.exclude_low_price === '是' && parameters.minimum_price !== undefined && (!Number.isFinite(Number(parameters.minimum_price)) || Number(parameters.minimum_price) < 0)) return '最低价必须是大于或等于 0 的有效金额，或留空';
        return '';
    }
    if (!String(skill?.input || '').includes('商品图片 URL') || /https?:\/\/[^\s<>]+/i.test(input)) return '';
    if (/(?<![A-Z0-9])B0[A-Z0-9]{8}(?![A-Z0-9])/i.test(input)) return `${skill.title}需要公开可访问的商品图片 URL，当前输入是 Amazon ASIN；请改为图片 URL，或选择“Amazon ASIN 商品详情”`;
    return `${skill.title}需要公开可访问的商品图片 URL，当前输入不是图片 URL`;
}
function resizeComposer() {
    const input = $('mainInput');
    input.style.height = 'auto';
    input.style.height = `${Math.min(220, Math.max(86, input.scrollHeight))}px`;
}
function filteredSites() {
    const query = state.siteQuery.trim().toUpperCase();
    return SITE_OPTIONS.filter(site => !query || site.includes(query));
}
function renderSiteOptions() {
    const sites = filteredSites();
    state.siteActive = Math.max(0, Math.min(state.siteActive, Math.max(0, sites.length - 1)));
    $('siteOptions').innerHTML = sites.map((site, index) => {
        const selected = site === $('siteInput').value;
        return `<button id="site-option-${index}" class="site-select-option ${selected ? 'selected' : ''} ${index === state.siteActive ? 'active' : ''}" type="button" role="option" aria-selected="${selected}" data-site-value="${site}"><span>${site}</span><i data-lucide="check"></i></button>`;
    }).join('') || '<div class="site-select-empty">没有匹配站点</div>';
    const active = sites[state.siteActive];
    if (state.sitePickerOpen && active) $('siteToggle').setAttribute('aria-activedescendant', `site-option-${state.siteActive}`);
    else $('siteToggle').removeAttribute('aria-activedescendant');
    window.lucide?.createIcons();
}
function setSitePickerOpen(open) {
    state.sitePickerOpen = open;
    $('siteCombobox').classList.toggle('open', open);
    $('siteMenu').hidden = !open;
    $('siteToggle').setAttribute('aria-expanded', String(open));
    if (open) {
        state.siteQuery = '';
        $('siteSearch').value = '';
        state.siteActive = Math.max(0, SITE_OPTIONS.indexOf($('siteInput').value));
    }
    renderSiteOptions();
    if (open) requestAnimationFrame(() => $('siteSearch').focus({ preventScroll: true }));
}
function setSiteValue(value, close = true) {
    const site = String(value || 'US').toUpperCase();
    const next = SITE_OPTIONS.includes(site) ? site : 'US';
    $('siteInput').value = next;
    $('siteLabel').textContent = next;
    renderSiteOptions();
    if (close) setSitePickerOpen(false);
}
function moveSiteActive(delta) {
    const sites = filteredSites();
    if (!sites.length) return;
    state.siteActive = (state.siteActive + delta + sites.length) % sites.length;
    renderSiteOptions();
    requestAnimationFrame(() => $(`site-option-${state.siteActive}`)?.scrollIntoView({ block: 'nearest' }));
}
function chooseActiveSite() {
    const site = filteredSites()[state.siteActive];
    if (site) { setSiteValue(site); $('siteToggle').focus({ preventScroll: true }); }
}
function skillUiConfig(skill) {
    const config = skill?.ui_fields || {};
    const visible = Array.isArray(config.visible) ? config.visible.filter(name => name !== 'note') : [];
    return {
        visible: new Set(visible),
        defaults: { site: 'US', page: 1, limit: 20, ...(config.defaults || {}) },
        parameters: Array.isArray(config.parameters) ? config.parameters : [],
    };
}
function resolveUiDefault(value) {
    if (value === '$last_saturday') {
        const date = new Date(); const daysSinceSaturday = (date.getDay() - 6 + 7) % 7 || 7;
        date.setDate(date.getDate() - daysSinceSaturday);
        return `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
    }
    if (!['$latest_month', '$latest_month_dash', '$last_month_start', '$last_month_end'].includes(value)) return value;
    const date = new Date(); date.setDate(0);
    const year = date.getFullYear(); const month = String(date.getMonth() + 1).padStart(2, '0');
    if (value === '$last_month_start') return `${year}-${month}-01`;
    if (value === '$last_month_end') return `${year}-${month}-${String(date.getDate()).padStart(2, '0')}`;
    if (value === '$latest_month_dash') return `${year}-${month}`;
    return `${year}${month}`;
}
function normalizeUiFieldValue(field, value) {
    const resolved = resolveUiDefault(value);
    if (field?.name === 'search_time' && /^\d{6}$/.test(String(resolved))) {
        return `${String(resolved).slice(0, 4)}-${String(resolved).slice(4)}`;
    }
    return resolved;
}
function renderDynamicFields(config, resetValues = false) {
    const container = $('dynamicFields');
    container.innerHTML = config.parameters.map(field => {
        const name = escapeHtml(field.name); const label = escapeHtml(field.label || field.name); const initial = normalizeUiFieldValue(field, field.default);
        const help = field.help ? `<small>${escapeHtml(field.help)}</small>` : '';
        const title = field.help ? ` title="${escapeHtml(field.help)}"` : '';
        if (field.type === 'select') return `<label data-dynamic-field="${name}"${title}><span>${label}${field.required ? ' *' : ''}</span><select data-parameter-name="${name}" data-parameter-type="select" ${field.required ? 'required' : ''}>${(field.options || []).map(option => `<option value="${escapeHtml(option)}" ${String(option) === String(initial) ? 'selected' : ''}>${escapeHtml(option)}</option>`).join('')}</select>${help}</label>`;
        const type = field.type === 'number' ? 'number' : 'text'; const display = Array.isArray(initial) ? initial.join(', ') : (initial ?? '');
        const numericBounds = type === 'number' ? ` min="${escapeHtml(field.min ?? '')}" max="${escapeHtml(field.max ?? '')}" step="${escapeHtml(field.step ?? 1)}" inputmode="numeric"` : '';
        return `<label data-dynamic-field="${name}"${title}><span>${label}${field.required ? ' *' : ''}</span><input data-parameter-name="${name}" data-parameter-type="${escapeHtml(field.type || 'text')}" type="${type}"${numericBounds} value="${escapeHtml(display)}" placeholder="${escapeHtml(field.placeholder || '')}" ${field.required ? 'required' : ''}>${help}</label>`;
    }).join('');
    if (resetValues) container.querySelectorAll('[data-parameter-name]').forEach(input => { const field = config.parameters.find(item => item.name === input.dataset.parameterName); const value = normalizeUiFieldValue(field, field?.default); input.value = Array.isArray(value) ? value.join(', ') : (value ?? ''); });
    syncMinimumPriceField();
}
function syncMinimumPriceField() {
    const field = $('dynamicFields').querySelector('[data-dynamic-field="minimum_price"]');
    const enabled = $('dynamicFields').querySelector('[data-parameter-name="exclude_low_price"]')?.value === '是';
    if (field) { field.hidden = !enabled; field.querySelector('input').disabled = !enabled; }
    $('advancedFields').classList.toggle('has-minimum-price', !!field && enabled);
}
function syncSkillFields(skill, resetValues = false) {
    const config = skillUiConfig(skill);
    const inlineConditions = skill?.slug === ALI1688_IMAGE_MATCH_SLUG;
    $('conditionsPopover').classList.toggle('inline-conditions', inlineConditions);
    $('advancedFields').setAttribute('role', inlineConditions ? 'group' : 'dialog');
    $('advancedFields').setAttribute('aria-label', inlineConditions ? '1688 以图搜款参数' : '更多运行条件');
    document.querySelectorAll('[data-ui-field]').forEach(field => {
        field.hidden = !config.visible.has(field.dataset.uiField);
    });
    renderDynamicFields(config, resetValues);
    const hasMore = config.visible.has('page') || config.visible.has('limit') || config.parameters.length > 0;
    $('moreConditionsBtn').hidden = inlineConditions || !hasMore;
    setConditionsOpen(false);
    if (resetValues) {
        setSiteValue(config.defaults.site || 'US');
        $('pageInput').value = Number(config.defaults.page || 1);
        $('limitInput').value = Number(config.defaults.limit || 20);
    }
}
function collectRunParameters(skill) {
    const config = skillUiConfig(skill); const visible = config.visible;
    const parameters = {};
    if (visible.has('site')) parameters.site = $('siteInput').value;
    if (visible.has('page')) parameters.page = Number($('pageInput').value || 1);
    if (visible.has('limit')) parameters.limit = Number($('limitInput').value || 20);
    $('dynamicFields').querySelectorAll('[data-parameter-name]').forEach(input => {
        if (input.disabled) return;
        let value = input.value.trim();
        if (input.dataset.parameterType === 'number') value = value === '' ? '' : Number(value);
        if (input.dataset.parameterType === 'list') value = value.split(/[,，\s]+/).map(item => item.trim()).filter(Boolean);
        if (value !== '') parameters[input.dataset.parameterName] = value;
    });
    return parameters;
}
function missingRequiredParameters(skill) {
    const config = skillUiConfig(skill); const values = collectRunParameters(skill);
    return config.parameters.filter(field => field.required && (values[field.name] === undefined || values[field.name] === '' || (Array.isArray(values[field.name]) && !values[field.name].length)));
}
function restoreRunParameters(skill, parameters = {}) {
    const config = skillUiConfig(skill);
    if (config.visible.has('site')) setSiteValue(parameters.site || config.defaults.site || 'US');
    if (config.visible.has('page')) $('pageInput').value = parameters.page || config.defaults.page || 1;
    if (config.visible.has('limit')) $('limitInput').value = parameters.limit || config.defaults.limit || 20;
    $('dynamicFields').querySelectorAll('[data-parameter-name]').forEach(input => { const field = config.parameters.find(item => item.name === input.dataset.parameterName); const value = normalizeUiFieldValue(field, parameters[input.dataset.parameterName] ?? field?.default); input.value = Array.isArray(value) ? value.join(', ') : (value ?? ''); });
    syncMinimumPriceField();
}

function setConditionsOpen(open, focus = false) {
    if ($('conditionsPopover').classList.contains('inline-conditions')) {
        state.conditionsOpen = false;
        $('advancedFields').hidden = false;
        $('moreConditionsBtn').classList.remove('active');
        $('moreConditionsBtn').setAttribute('aria-expanded', 'false');
        $('conditionsPopover').classList.remove('open');
        return;
    }
    state.conditionsOpen = Boolean(open && !$('moreConditionsBtn').hidden);
    $('advancedFields').hidden = !state.conditionsOpen;
    $('moreConditionsBtn').classList.toggle('active', state.conditionsOpen);
    $('moreConditionsBtn').setAttribute('aria-expanded', String(state.conditionsOpen));
    $('conditionsPopover').classList.toggle('open', state.conditionsOpen);
    if (state.conditionsOpen) {
        setPickerOpen(false);
        setSitePickerOpen(false);
        if (focus) requestAnimationFrame(() => $('advancedFields').querySelector('input:not([hidden]),select:not([hidden])')?.focus({ preventScroll: true }));
    }
}
function providerByName(name) { return state.providers.find(item => item.name.toLowerCase() === String(name).toLowerCase()); }
function providerById(id) { return state.providers.find(item => item.id === id); }
function providerDisplayName(value) {
    if (value && typeof value === 'object') return value.display_name || value.name || value.id || '';
    const name = String(value || '');
    return providerByName(name)?.display_name || name;
}
function orderedProviders() { return PROVIDER_ORDER.map(id => state.providers.find(item => item.id === id)).filter(Boolean); }
function missingProviders(skill) {
    if (!skill?.available) return [];
    if (skill.runtime) return (skill.runtime.missing_providers || []).map(id => providerById(id) || { id, name: id, ready: false });
    return (skill.providers || []).map(name => providerByName(name) || { id: '', name, ready: false }).filter(provider => !provider.ready);
}
function skillRunState(skill) {
    if (!skill || skill.delivery_state === 'pending' || (!skill.delivery_state && !skill.available)) return { key: 'pending', filter: 'pending', label: '待接入', missing: [] };
    const missing = missingProviders(skill);
    if (skill.delivery_state === 'blocked' || missing.length) return { key: 'unconfigured', filter: 'blocked', label: '缺接口', missing };
    const verified = ['available', 'verified'].includes(skill.delivery_state) || (skill.delivery_state == null && (skill.data_verified ?? skill.verified_runnable));
    if (!verified) return { key: 'unverified', filter: 'configured_unverified', label: '已配置待验证', missing: [] };
    return { key: 'runnable', filter: 'available', label: ['partial', 'complete_limited'].includes(skill.latest_quality_status) ? '可用 · 数据待补全' : '已验证可用', missing: [] };
}

function updateCatalogCounts(catalog) {
    for (const [id, key] of Object.entries({availableCount:'available', unverifiedCount:'configured_unverified', blockedCount:'blocked', pendingCount:'pending', totalCount:'total'})) {
        $(id).textContent = catalog[key] ?? state.catalog.filter(item => key === 'total' || skillRunState(item).filter === key).length;
    }
    state.runnableVerified = Number(catalog.available ?? catalog.runnable_verified ?? state.catalog.filter(item => skillRunState(item).filter === 'available').length);
}

async function loadCatalog() {
    const [catalog, providers] = await Promise.all([api('/api/cross-border/skills'), api('/api/cross-border/providers')]);
    state.catalog = catalog.skills; state.providers = providers.providers; updateCatalogCounts(catalog);
    const preferred = state.catalog.find(item => item.slug === ALI1688_IMAGE_MATCH_SLUG && skillRunState(item).filter === 'available') || state.catalog.find(item => skillRunState(item).filter === 'available') || state.catalog.find(item => item.available);
    state.selected = preferred?.slug || '';
    renderSelect(); renderCategories(); renderCards(); syncSelectedSkill(); initLoadObserver();
}

function selectableSkills() {
    const query = state.pickerQuery.trim().toLowerCase();
    return state.catalog.filter(item => item.available && (!query || [item.title, item.description, item.provider, providerDisplayName(item.provider), ...(item.tags || [])].join(' ').toLowerCase().includes(query)));
}

function renderSelect() {
    $('skillSelect').value = currentSkill()?.title || '';
    if (state.pickerOpen) renderSkillOptions();
}

function renderSkillOptions() {
    const skills = selectableSkills();
    state.pickerActive = Math.max(0, Math.min(state.pickerActive, Math.max(0, skills.length - 1)));
    $('skillOptions').innerHTML = skills.map((item, index) => {
        const runState = skillRunState(item);
        const selected = item.slug === state.selected;
        return `<button id="skill-option-${index}" type="button" class="skill-option ${selected ? 'selected' : ''} ${index === state.pickerActive ? 'active' : ''}" data-select-skill="${escapeHtml(item.slug)}" role="option" aria-selected="${selected}">
            <span><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.kind === 'workflow' ? '组合工作流' : providerDisplayName(item.provider))}</small></span>
            <em class="option-status ${runState.key}">${runState.label}</em>
        </button>`;
    }).join('') || '<div class="skill-option-empty">没有找到匹配技能</div>';
    const active = skills[state.pickerActive];
    if (state.pickerOpen && active) $('skillSelect').setAttribute('aria-activedescendant', `skill-option-${state.pickerActive}`);
    else $('skillSelect').removeAttribute('aria-activedescendant');
}

function setPickerOpen(open, options = {}) {
    state.pickerOpen = open;
    if (open && options.showAll) { state.pickerQuery = ''; state.pickerActive = Math.max(0, selectableSkills().findIndex(item => item.slug === state.selected)); }
    $('skillMenu').hidden = !open;
    $('skillCombobox').classList.toggle('open', open);
    $('skillSelect').setAttribute('aria-expanded', String(open));
    $('skillToggleBtn').setAttribute('aria-expanded', String(open));
    if (open) renderSkillOptions();
    if (!open && options.restore !== false) $('skillSelect').value = currentSkill()?.title || '';
}

function updateSearchClear() { $('searchClearBtn').hidden = !$('searchInput').value; }

function movePickerActive(delta) {
    const skills = selectableSkills(); if (!skills.length) return;
    state.pickerActive = (state.pickerActive + delta + skills.length) % skills.length;
    renderSkillOptions();
    requestAnimationFrame(() => $(`skill-option-${state.pickerActive}`)?.scrollIntoView({ block: 'nearest' }));
}

function chooseActivePickerSkill() {
    const skill = selectableSkills()[state.pickerActive];
    if (skill) chooseSkill(skill.slug, false);
}

function renderCategories() {
    const categories = ['全部技能', '选品与开发', '产品视觉', '产品运营', '营销广告', '数据分析', '通用/热点'];
    const counts = {};
    for (const item of state.catalog) {
        if (state.status !== 'all' && state.status !== skillRunState(item).filter) continue;
        for (const name of new Set([item.primary_category, ...(item.secondary_categories || [])])) counts[name] = (counts[name] || 0) + 1;
    }
    const markup = categories.map(name => {
        const count = counts[name];
        return `<button type="button" data-category="${name}" class="${name === state.category ? 'active' : ''}">${name}${name === '全部技能' ? '' : ` ${count ?? 0}`}</button>`;
    }).join('');
    if (state.categoryMarkup !== markup) {
        $('categoryTabs').innerHTML = markup;
        state.categoryMarkup = markup;
    }
}

function filteredSkills() {
    const query = state.search.trim().toLowerCase();
    return state.catalog.filter(item => {
        if (state.status !== 'all' && state.status !== skillRunState(item).filter) return false;
        if (state.category !== '全部技能' && ![item.primary_category, ...(item.secondary_categories || [])].includes(state.category)) return false;
        if (query && ![item.title, item.description, item.provider, providerDisplayName(item.provider), ...item.tags].join(' ').toLowerCase().includes(query)) return false;
        return true;
    });
}

function renderCards(append = false) {
    const all = filteredSkills(); const visible = all.slice(0, state.visible);
    $('catalogNote').textContent = `当前显示 ${visible.length} / ${all.length} 个技能。已验证可用表示已有真实数据结果；待验证技能可运行，运行后自动核验。`;
    $('loadMoreSentinel').hidden = all.length <= state.visible;
    const signature = JSON.stringify(visible.map(item => [item, skillRunState(item)]));
    if (state.cardSignature === signature) return;
    const start = append ? $('skillGrid').querySelectorAll('[data-skill]').length : 0;
    const markup = visible.slice(start).map(item => {
        const runState = skillRunState(item);
        const statusTitle = skillStatusMessage(item);
        return `<article class="skill-card ${runState.key}" data-skill="${escapeHtml(item.slug)}" role="button" tabindex="0">
            <div class="card-top"><span class="skill-icon"><i data-lucide="${item.kind === 'workflow' ? 'workflow' : 'puzzle'}"></i></span><span class="status-pill" title="${escapeHtml(statusTitle)}">${runState.label}</span></div>
            <h3>${escapeHtml(item.title)}</h3><p>${escapeHtml(item.available ? item.description : item.pending_reason)}</p>
            <div class="card-foot"><div class="tag-row">${[item.primary_category, ...item.tags.slice(0, 2)].map(tag => `<span class="tag">${escapeHtml(tag)}</span>`).join('')}</div><span class="card-provider">${escapeHtml(item.kind === 'workflow' ? '组合工作流' : providerDisplayName(item.provider))}</span></div>
        </article>`;
    }).join('') || '<div class="catalog-note">没有找到匹配技能。</div>';
    if(append) $('skillGrid').insertAdjacentHTML('beforeend', markup);
    else $('skillGrid').innerHTML = markup;
    state.cardSignature = signature;
    $('loadMoreSentinel').hidden = all.length <= state.visible;
    window.lucide?.createIcons();
}

function resetCatalogPage() { state.visible = PAGE_SIZE; renderCategories(); renderCards(); }

function initLoadObserver() {
    state.loadObserver?.disconnect();
    state.loadObserver = new IntersectionObserver(entries => {
        if (!entries[0]?.isIntersecting) return;
        const total = filteredSkills().length;
        if (state.visible >= total) return;
        state.visible = Math.min(total, state.visible + PAGE_SIZE);
        renderCards(true);
    }, { rootMargin: '320px 0px', threshold: 0.01 });
    state.loadObserver.observe($('loadMoreSentinel'));
}

function renderProviderBadges(skill) {
    const required = new Set((skill.providers || []).map(name => name.toLowerCase()));
    $('providerBadges').innerHTML = orderedProviders().map(provider => {
        const isRequired = required.has(provider.name.toLowerCase());
        const operation = (skill.runtime?.operations || []).find(item => item.provider === provider.id);
        const usable = isRequired ? Boolean(operation?.configured) : provider.ready;
        const stateClass = usable ? 'ready' : 'missing';
        const relation = isRequired ? '当前技能需要' : '当前技能不需要';
        const transport = operation?.transport || provider.active_transport || '';
        const transportLabel = transport === 'mcp' ? 'MCP' : transport.startsWith?.('api') ? 'API' : '';
        const label = usable ? (transportLabel || '已配置') : '未配置';
        const coverage = operation?.mcp_coverage === false ? '；MCP 未覆盖，将检查 API' : '';
        return `<button type="button" class="provider-badge ${stateClass} ${isRequired ? 'required' : 'optional'}" data-provider="${escapeHtml(provider.id)}" title="${relation}；${usable ? `使用 ${label}` : '点击配置 MCP 或 API'}${coverage}">${escapeHtml(providerDisplayName(provider))} · ${escapeHtml(label)}</button>`;
    }).join('');
}

function updateRunButton(skill) {
    const runState = skillRunState(skill);
    const button = $('runBtn');
    if (state.running) {
        button.disabled = true; button.dataset.action = 'running'; button.title = '正在运行'; button.setAttribute('aria-label', '正在运行');
        button.innerHTML = '<i data-lucide="send"></i>';
    } else {
        button.disabled = ['pending', 'unconfigured'].includes(runState.key); button.dataset.action = 'run'; button.title = button.disabled ? skillStatusMessage(skill) : '开始运行'; button.setAttribute('aria-label', button.title);
        button.innerHTML = '<i data-lucide="send"></i>';
    }
    window.lucide?.createIcons();
}

function skillStatusMessage(skill) {
    const runState = skillRunState(skill);
    const recommendations = (skill?.recommendations || []).map(item => typeof item === 'string' ? item : item.suggestion || item.message || '').filter(Boolean);
    const message = skill?.delivery_message || (runState.key === 'unverified' ? '已配置待验证：可运行，运行后自动核验数据结果。' : runState.key === 'unconfigured' ? `缺少 ${runState.missing.map(providerDisplayName).filter(Boolean).join('、') || '必要'} 接口，请在 API 设置中补充。` : runState.label);
    return [message, ...recommendations].join(' ');
}

function syncSelectedSkill() {
    const skill = currentSkill(); if (!skill) return;
    const skillChanged = state.uiSkill !== skill.slug;
    if (skillChanged && state.uiSkill) {
        state.currentRecord = null; state.runId = '';
        $('resultPanel').hidden = true; $('runStatus').hidden = true;
        $('resultFrame').removeAttribute('src'); $('artifactButtons').innerHTML = '';
    }
    const fieldsSignature = JSON.stringify(skill.ui_fields || {});
    if (skillChanged || state.uiFieldsSignature !== fieldsSignature) {
        syncSkillFields(skill, skillChanged);
        state.uiFieldsSignature = fieldsSignature;
    }
    state.uiSkill = skill.slug;
    $('skillSelect').value = skill.title;
    $('inputHint').textContent = `输入：${skill.input || '链接、ASIN、关键词或商品数据'}`;
    $('deliveryHint').textContent = skillStatusMessage(skill);
    $('deliveryHint').hidden = skillRunState(skill).filter === 'available' && !(skill.recommendations || []).length;
    $('mainInput').placeholder = `${skill.input || '输入链接、ASIN、关键词或商品数据'}；也可以继续说明你关注的重点`;
    resizeComposer();
    renderProviderBadges(skill); updateRunButton(skill);
    if (state.pickerOpen) renderSkillOptions();
}

function chooseSkill(slug, focus = true) {
    const skill = state.catalog.find(item => item.slug === slug); if (!skill) return;
    if (!skill.available) { toast(skill.pending_reason || '该技能暂未接入'); return; }
    state.selected = slug; state.pickerQuery = ''; setPickerOpen(false, { restore: false }); syncSelectedSkill();
    if (focus) { $('runner').scrollIntoView?.({ behavior: 'smooth', block: 'start' }); setTimeout(() => $('mainInput').focus(), 260); }
}

function goSettings() {
    if(window.parent !== window) window.parent.postMessage({ type: 'studio-switch-page', page: 'api-settings', anchor: 'cross-border-api' }, location.origin);
    else window.location.href = '/?page=api-settings&anchor=cross-border-api';
}

const trackedRuns = new Set();
let pollingRuns = false;
let pollFailures = 0;

function interruptCrossBorderRuns() {
    runEpoch++;
    for(const controller of runRequests) controller.abort();
    runRequests.clear();
    for(const id of trackedRuns) interruptedRuns.add(id);
    if(state.running && state.runId) interruptedRuns.add(state.runId);
    trackedRuns.clear();
    clearTimeout(state.pollTimer); state.pollTimer = 0;
    const wasRunning = state.running;
    state.running = false; updateRunButton(currentSkill());
    if(wasRunning) {
        $('runStatus').hidden = false; $('statusTitle').textContent = '已中断';
        $('statusStage').textContent = '已为升级中断，输入、任务编号和已有结果已保留';
    }
}

let providerRefreshPromise = null, providerRefreshTimer = null, providersDirty = false;
function scheduleProviderRefresh() {
    providersDirty = true;
    clearTimeout(providerRefreshTimer);
    if (window.StudioSession?.isActive() === false) return;
    providerRefreshTimer = setTimeout(() => {
        if (window.StudioSession?.isActive() !== false) refreshProviders().catch(error => toast(error.message));
    }, 50);
}

function refreshProviders() {
    if (providerRefreshPromise) return providerRefreshPromise;
    providersDirty = false;
    let failed = false;
    providerRefreshPromise = Promise.all([api('/api/cross-border/skills'), api('/api/cross-border/providers')]).then(([catalog, providers]) => {
        const nextCatalog = catalog.skills || state.catalog, nextProviders = providers.providers || [];
        const changed = JSON.stringify([nextCatalog, nextProviders]) !== JSON.stringify([state.catalog, state.providers]);
        state.catalog = nextCatalog; state.providers = nextProviders;
        updateCatalogCounts(catalog);
        if (changed) { renderCategories(); renderCards(); syncSelectedSkill(); }
    }).catch(error => {
        failed = true; providersDirty = true;
        throw error;
    }).finally(() => {
        providerRefreshPromise = null;
        if (providersDirty && !failed) scheduleProviderRefresh();
    });
    return providerRefreshPromise;
}

async function startRun() {
    if (state.running || window.StudioSession?.isPreparing()) return;
    const skill = currentSkill(); const input = $('mainInput').value.trim(); const missing = missingProviders(skill);
    if (!skill) { toast('请先选择技能'); return; }
    if (['pending', 'unconfigured'].includes(skillRunState(skill).key)) { toast(skillStatusMessage(skill)); return; }
    if (!input) { toast('请输入链接、ASIN、关键词或商品数据'); $('mainInput').focus(); return; }
    const parameters = collectRunParameters(skill);
    const inputError = validateRunInput(skill, input, parameters);
    if (inputError) {
        toast(inputError);
        if (skill.slug === ALI1688_IMAGE_MATCH_SLUG && inputError.includes('商品名称')) {
            setConditionsOpen(true, true);
        } else $('mainInput').focus();
        return;
    }
    const missingParameters = missingRequiredParameters(skill);
    if (missingParameters.length) { toast(`请填写 ${missingParameters.map(field => field.label || field.name).join('、')}`); return; }
    if (missing.length) { toast(`请先配置 ${missing.map(providerDisplayName).filter(Boolean).join('、')} 的 MCP 或 API`); return; }
    setConditionsOpen(false); state.running = true; updateRunButton(skill);
    const epoch = runEpoch;
    try {
        const record = await api('/api/cross-border/runs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ skill_slug: skill.slug, input, parameters }) });
        if(epoch !== runEpoch) { interruptedRuns.add(record.id); return; }
        state.runId = record.id; trackedRuns.add(record.id); showRun(record); pollRun();
        window.StudioSession?.schedule();
    } catch (error) { if(epoch === runEpoch) { state.running = false; updateRunButton(skill); toast(error.message); } }
}

function showRun(record) {
    if(interruptedRuns.has(record.id) && ['queued','running'].includes(record.status)) record = {...record,status:'interrupted',error:'已为升级中断，输入和已有结果已保留'};
    const wasTracked = trackedRuns.has(record.id);
    if(['queued', 'running'].includes(record.status)) trackedRuns.add(record.id);
    else trackedRuns.delete(record.id);
    state.running = trackedRuns.size > 0; updateRunButton(currentSkill());
    if (record.skill_slug && record.skill_slug !== state.selected) return;
    const completedLabel = record.quality_status === 'partial' ? '部分结果' : record.quality_status === 'complete_limited' ? '已完成 · 增强数据未配置' : '运行完成';
    $('runStatus').hidden = false; $('statusTitle').textContent = record.quality_status === 'no_result' ? '无可交付结果' : ({queued:'等待运行',running:'正在运行',completed:completedLabel,failed:'运行失败',cancelled:'已取消',interrupted:'已中断'})[record.status] || record.status;
    $('statusStage').textContent = record.error || record.stage || ''; $('progressBar').style.width = `${record.progress || 0}%`;
    if (record.status === 'completed' || record.quality_status === 'no_result') showResult(record);
    if (wasTracked && !['queued', 'running'].includes(record.status)) scheduleProviderRefresh();
}

function forgetRun(id, message) {
    trackedRuns.delete(id);
    if(state.currentRecord?.id === id) {
        state.currentRecord = null; $('resultPanel').hidden = true;
        $('resultFrame').removeAttribute('src'); $('artifactButtons').innerHTML = '';
    }
    if(state.runId === id) {
        state.runId = ''; $('runStatus').hidden = false;
        $('statusTitle').textContent = '运行记录已不存在';
        $('statusStage').textContent = message; $('progressBar').style.width = '0%';
    } else toast(message);
    state.running = trackedRuns.size > 0; updateRunButton(currentSkill());
    if(!trackedRuns.size) { clearTimeout(state.pollTimer); state.pollTimer = 0; }
    window.StudioSession?.schedule();
}

async function pollRun() {
    clearTimeout(state.pollTimer);
    if(pollingRuns || !trackedRuns.size) return;
    pollingRuns = true;
    try {
        let interrupted = false;
        for(const id of [...trackedRuns]) {
            if(!trackedRuns.has(id)) continue;
            try {
                const record = await api(`/api/cross-border/runs/${id}`);
                if(!trackedRuns.has(id)) continue;
                if(!['queued','running'].includes(record.status)) trackedRuns.delete(id);
                if(state.runId === id) showRun(record);
            } catch(error) {
                if(!trackedRuns.has(id)) continue;
                if(error.status === 404) {
                    forgetRun(id, '这条运行记录已被删除或不再可用，输入和条件已保留。');
                    continue;
                }
                interrupted = true;
                if(state.runId === id) {
                    $('runStatus').hidden = false;
                    $('statusStage').textContent = '连接暂时中断，任务可能仍在执行，正在恢复查询…';
                }
            }
        }
        pollFailures = interrupted ? pollFailures + 1 : 0;
    } finally {
        pollingRuns = false;
        state.running = trackedRuns.size > 0;
        updateRunButton(currentSkill());
        if(trackedRuns.size) state.pollTimer = setTimeout(pollRun, Math.min(15000, 1500 * 2 ** Math.min(pollFailures, 4)));
        window.StudioSession?.schedule();
    }
}

function showResult(record) {
    if (record.skill_slug && record.skill_slug !== state.selected) return;
    const missing = (record.missing_sections || []).filter(Boolean);
    const missingNote = missing.length ? `\n未获取章节：${missing.join('、')}` : '';
    const gaps = (record.enhancement_gaps || []).filter(Boolean).map(item => typeof item === 'string' ? item : `${providerDisplayName(item.provider) || '补充数据'}：${item.reason || '未配置'}${item.suggestion ? `。建议：${item.suggestion}` : ''}`);
    const enhancementNote = gaps.length ? `\n补充建议：${gaps.join('\n')}` : '';
    state.currentRecord = record;
    $('resultPanel').hidden = false; $('resultTitle').textContent = record.skill_title; $('resultSummary').textContent = `${record.quality_status === 'no_result' ? '无可交付结果。' : record.quality_status === 'partial' ? '部分结果。' : ''}${record.summary || record.error || '已完成'}${missingNote}${enhancementNote}`;
    const htmlArtifact = (record.artifacts || []).find(item => item.type === 'html');
    const previewVersion = encodeURIComponent(record.updated_at || record.created_at || Date.now());
    const previewUrl = htmlArtifact ? `/api/cross-border/artifacts/${record.id}/${encodeURIComponent(htmlArtifact.name)}?preview=1&v=${previewVersion}` : '';
    const openReport = htmlArtifact ? `<a href="${escapeHtml(previewUrl)}" target="_blank" rel="noopener noreferrer" data-open-report title="在新窗口打开 HTML 报告"><i data-lucide="external-link"></i><span>新窗口打开</span></a>` : '';
    $('artifactButtons').innerHTML = openReport + (htmlArtifact ? `<button type="button" data-download-report-image><i data-lucide="image"></i><span>图片</span></button>` : '') + (record.artifacts || []).map(item => `<a href="/api/cross-border/artifacts/${record.id}/${encodeURIComponent(item.name)}" download="${escapeHtml(item.name)}" title="下载${escapeHtml(item.label)}"><i data-lucide="download"></i><span>${escapeHtml(item.label)}</span></a>`).join('');
    $('resultFrame').hidden = !htmlArtifact; if (htmlArtifact) $('resultFrame').src = previewUrl; else $('resultFrame').removeAttribute('src');
    window.lucide?.createIcons();
    $('resultPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function styleResultFrame() {
    try {
        const doc = $('resultFrame').contentDocument;
        if (!doc?.head || doc.getElementById('studio-report-scrollbar')) return;
        const style = doc.createElement('style');
        style.id = 'studio-report-scrollbar';
        style.textContent = `html{scrollbar-width:thin;scrollbar-color:#526177 #0c121d}::-webkit-scrollbar{width:10px;height:10px}::-webkit-scrollbar-track{background:#0c121d}::-webkit-scrollbar-thumb{background:#526177;border:2px solid #0c121d;border-radius:999px}::-webkit-scrollbar-thumb:hover{background:#718198}::-webkit-scrollbar-corner{background:#0c121d}`;
        doc.head.appendChild(style);
    } catch (error) {
        console.warn('无法同步报告滚动条样式', error);
    }
}

function safeDownloadName(value) {
    return String(value || '跨境报告').replace(/[\\/:*?"<>|]+/g, '-').trim() || '跨境报告';
}

function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('报告图片读取失败'));
        reader.readAsDataURL(blob);
    });
}

async function inlineReportImages(sourceRoot, clonedRoot) {
    const sourceImages = [...sourceRoot.querySelectorAll('img')];
    const clonedImages = [...clonedRoot.querySelectorAll('img')];
    const dataUrlBySource = new Map();
    await Promise.all(sourceImages.map(async (sourceImage, index) => {
        const clonedImage = clonedImages[index];
        if (!clonedImage) return;
        const source = sourceImage.currentSrc || sourceImage.src || sourceImage.getAttribute('src') || '';
        if (!source) throw new Error(`第 ${index + 1} 张报告图片没有有效地址`);
        let dataUrlPromise = dataUrlBySource.get(source);
        if (!dataUrlPromise) {
            dataUrlPromise = (async () => {
                if (source.startsWith('data:')) return source;
                const response = await fetch(`/api/cross-border/image-proxy?url=${encodeURIComponent(source)}`, { cache: 'force-cache' });
                if (!response.ok) throw new Error(`图片读取失败（${response.status}）`);
                return blobToDataUrl(await response.blob());
            })();
            dataUrlBySource.set(source, dataUrlPromise);
        }
        clonedImage.setAttribute('src', await dataUrlPromise);
        clonedImage.removeAttribute('srcset');
        clonedImage.removeAttribute('crossorigin');
        clonedImage.setAttribute('loading', 'eager');
    }));
}

async function reportFrameToPng() {
    const frame = $('resultFrame');
    const doc = frame.contentDocument;
    if (!doc?.documentElement || !doc.body) throw new Error('报告仍在加载，请稍后再试');
    styleResultFrame();
    await doc.fonts?.ready;
    const root = doc.documentElement;
    const width = Math.ceil(Math.max(root.scrollWidth, doc.body.scrollWidth, frame.clientWidth));
    const height = Math.ceil(Math.max(root.scrollHeight, doc.body.scrollHeight, frame.clientHeight));
    if (!width || !height) throw new Error('没有可导出的报告内容');

    const clone = root.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
    clone.style.width = `${width}px`;
    clone.style.minHeight = `${height}px`;
    try {
        await inlineReportImages(root, clone);
    } catch (error) {
        throw new Error(`报告图片未能完整载入：${error.message || '请稍后重试'}`);
    }
    const serialized = new XMLSerializer().serializeToString(clone);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><foreignObject width="100%" height="100%">${serialized}</foreignObject></svg>`;
    const sourceUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    const image = await new Promise((resolve, reject) => {
        const node = new Image();
        node.onload = () => resolve(node);
        node.onerror = () => reject(new Error('报告图片渲染失败'));
        node.src = sourceUrl;
    });
    const maxDimension = 16384;
    const maxArea = 100000000;
    const scale = Math.min(2, maxDimension / width, maxDimension / height, Math.sqrt(maxArea / (width * height)));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(width * scale));
    canvas.height = Math.max(1, Math.floor(height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('浏览器无法创建图片画布');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('报告图片生成失败')), 'image/png'));
}

async function downloadReportImage(button) {
    if (button.disabled) return;
    button.disabled = true;
    button.dataset.exportStatus = 'working';
    delete button.dataset.exportBytes;
    delete button.dataset.exportError;
    button.querySelector('span').textContent = '生成中…';
    try {
        const blob = await reportFrameToPng();
        button.dataset.exportBytes = String(blob.size);
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${safeDownloadName(state.currentRecord?.skill_title)}.png`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        button.dataset.exportStatus = 'downloaded';
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
        button.dataset.exportStatus = 'failed';
        button.dataset.exportError = error.message || '图片导出失败';
        toast(error.message || '图片导出失败');
    } finally {
        button.disabled = false;
        button.querySelector('span').textContent = '图片';
    }
}

async function openHistory() { $('historyDrawer').hidden = false; await loadHistory(); }
async function loadHistory() {
    const data = await api('/api/cross-border/history');
    $('historyList').innerHTML = data.runs.map(run => `<div class="history-item"><div class="history-title"><span>${escapeHtml(run.skill_title)}</span><span>${escapeHtml(run.quality_status === 'no_result' ? '无可交付结果' : run.quality_status === 'partial' ? '部分结果' : ({completed:'完成',failed:'失败',cancelled:'取消',running:'运行中',queued:'等待'})[run.status] || run.status)}</span></div><div class="history-meta">${escapeHtml(run.created_at)} · ${escapeHtml(run.input)}</div><div class="history-actions"><button type="button" data-open-run="${run.id}">继续查看</button><button type="button" data-rerun="${run.id}">重新运行</button><button type="button" data-delete-run="${run.id}">删除</button></div></div>`).join('') || '<div class="catalog-note">还没有运行记录。</div>';
}
async function openHistoricalRun(id, { restoreOnly = false } = {}) {
    state.runId = id; trackedRuns.add(id); state.running = true; updateRunButton(currentSkill());
    $('historyDrawer').hidden = true;
    try {
        const run = await api(`/api/cross-border/runs/${id}`);
        if(!trackedRuns.has(id)) return;
        if (state.runId === id && run.skill_slug && run.skill_slug !== state.selected) {
            if (restoreOnly) {
                state.runId = '';
                if (!['queued', 'running'].includes(run.status)) trackedRuns.delete(id);
                return;
            }
            chooseSkill(run.skill_slug, false);
            state.runId = id;
        }
        if(state.runId === id) showRun(run);
        else if(!['queued','running'].includes(run.status)) trackedRuns.delete(id);
    } catch(error) {
        if(!trackedRuns.has(id)) return;
        if(error.status === 404) forgetRun(id, '这条运行记录已被删除或不再可用，输入和条件已保留。');
        else {
            $('runStatus').hidden = false;
            $('statusStage').textContent = '连接暂时中断，正在恢复查询，任务不会重新提交…';
        }
    } finally {
        state.running = trackedRuns.size > 0; updateRunButton(currentSkill());
        if(trackedRuns.size) pollRun();
        window.StudioSession?.schedule();
    }
}
async function rerun(id) { const epoch = runEpoch; const run = await api(`/api/cross-border/runs/${id}`); if(epoch !== runEpoch) return; chooseSkill(run.skill_slug, false); $('mainInput').value = run.input; resizeComposer(); restoreRunParameters(currentSkill(), run.parameters || {}); $('historyDrawer').hidden = true; startRun(); }
function confirmRunDeletion(skillTitle) {
    const dialog = $('deleteRunDialog');
    const cancelButton = $('deleteRunCancelBtn');
    const confirmButton = $('deleteRunConfirmBtn');
    $('deleteRunDialogSkill').textContent = skillTitle || '当前运行记录';
    if (dialog.open) dialog.close();
    dialog.showModal();
    requestAnimationFrame(() => cancelButton.focus({ preventScroll: true }));
    return new Promise(resolve => {
        let settled = false;
        const finish = result => {
            if (settled) return;
            settled = true;
            cancelButton.onclick = null;
            confirmButton.onclick = null;
            dialog.onclick = null;
            dialog.oncancel = null;
            dialog.onkeydown = null;
            if (dialog.open) dialog.close();
            resolve(result);
        };
        cancelButton.onclick = () => finish(false);
        confirmButton.onclick = () => finish(true);
        dialog.onclick = event => { if (event.target === dialog) finish(false); };
        dialog.oncancel = event => { event.preventDefault(); finish(false); };
        dialog.onkeydown = event => { if (event.key === 'Escape') { event.preventDefault(); finish(false); } };
    });
}
async function deleteRun(id, skillTitle) {
    if (!await confirmRunDeletion(skillTitle)) return;
    try {
        await api(`/api/cross-border/history/${id}`, { method: 'DELETE' }).catch(error => { if(error.status !== 404) throw error; });
        forgetRun(id, '运行记录已删除，输入和条件已保留。');
        await loadHistory();
    } catch(error) {
        toast(error.message || '删除失败');
    }
}

$('skillSelect').addEventListener('focus', () => { $('skillSelect').select(); setPickerOpen(true, { showAll: true }); });
$('skillSelect').addEventListener('input', event => { state.pickerQuery = event.target.value; state.pickerActive = 0; setPickerOpen(true); });
$('skillSelect').addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); if (!state.pickerOpen) setPickerOpen(true, { showAll: true }); else movePickerActive(event.key === 'ArrowDown' ? 1 : -1); }
    else if (event.key === 'Enter' && state.pickerOpen) { event.preventDefault(); chooseActivePickerSkill(); }
    else if (event.key === 'Escape') { event.preventDefault(); setPickerOpen(false); }
});
$('skillToggleBtn').addEventListener('click', event => { event.preventDefault(); if (state.pickerOpen) setPickerOpen(false); else { setPickerOpen(true, { showAll: true }); $('skillSelect').focus({ preventScroll: true }); } });
$('skillOptions').addEventListener('mouseover', event => { const option = event.target.closest('[data-select-skill]'); if (!option) return; const skills = selectableSkills(); const index = skills.findIndex(item => item.slug === option.dataset.selectSkill); if (index < 0 || index === state.pickerActive) return; state.pickerActive = index; $('skillOptions').querySelectorAll('.skill-option').forEach(item => item.classList.toggle('active', item === option)); $('skillSelect').setAttribute('aria-activedescendant', option.id); });
$('skillOptions').addEventListener('click', event => { const option = event.target.closest('[data-select-skill]'); if (option) chooseSkill(option.dataset.selectSkill, false); });
document.addEventListener('pointerdown', event => {
    if (state.pickerOpen && !$('skillCombobox').contains(event.target)) setPickerOpen(false);
    if (state.sitePickerOpen && !$('siteCombobox').contains(event.target)) setSitePickerOpen(false);
    if (state.conditionsOpen && !$('conditionsPopover').contains(event.target)) setConditionsOpen(false);
});
document.addEventListener('keydown', event => { if (event.key === 'Escape' && state.conditionsOpen) { event.preventDefault(); setConditionsOpen(false); $('moreConditionsBtn').focus({ preventScroll: true }); } });

$('siteToggle').addEventListener('click', () => setSitePickerOpen(!state.sitePickerOpen));
$('siteToggle').addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (!state.sitePickerOpen) setSitePickerOpen(true);
        else moveSiteActive(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (state.sitePickerOpen) chooseActiveSite(); else setSitePickerOpen(true);
    } else if (event.key === 'Escape') {
        event.preventDefault(); setSitePickerOpen(false);
    }
});
$('siteSearch').addEventListener('input', event => { state.siteQuery = event.target.value; state.siteActive = 0; renderSiteOptions(); });
$('siteSearch').addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); moveSiteActive(event.key === 'ArrowDown' ? 1 : -1); }
    else if (event.key === 'Enter') { event.preventDefault(); chooseActiveSite(); }
    else if (event.key === 'Escape') { event.preventDefault(); setSitePickerOpen(false); $('siteToggle').focus({ preventScroll: true }); }
});
$('siteOptions').addEventListener('mouseover', event => {
    const option = event.target.closest('[data-site-value]'); if (!option) return;
    const index = filteredSites().indexOf(option.dataset.siteValue); if (index < 0 || index === state.siteActive) return;
    state.siteActive = index; renderSiteOptions();
});
$('siteOptions').addEventListener('click', event => {
    const option = event.target.closest('[data-site-value]');
    if (option) { setSiteValue(option.dataset.siteValue); $('siteToggle').focus({ preventScroll: true }); }
});

$('runBtn').addEventListener('click', startRun);
$('mainInput').addEventListener('input', resizeComposer);
$('dynamicFields').addEventListener('change', syncMinimumPriceField);
$('mainInput').addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); startRun(); }
});
$('moreConditionsBtn').addEventListener('click', () => setConditionsOpen(!state.conditionsOpen, !state.conditionsOpen));
$('historyBtn').addEventListener('click', openHistory);
$('resultFrame').addEventListener('load', styleResultFrame);
$('artifactButtons').addEventListener('click', event => { const button = event.target.closest('[data-download-report-image]'); if (button) downloadReportImage(button); });
$('availabilityTabs').addEventListener('click', event => { const button = event.target.closest('[data-status]'); if (!button) return; state.status = button.dataset.status; document.querySelectorAll('#availabilityTabs button').forEach(item => item.classList.toggle('active', item === button)); resetCatalogPage(); });
$('categoryTabs').addEventListener('click', event => { const button = event.target.closest('[data-category]'); if (!button) return; state.category = button.dataset.category; document.querySelectorAll('#categoryTabs button').forEach(item => item.classList.toggle('active', item === button)); resetCatalogPage(); });
$('searchInput').addEventListener('input', event => { state.search = event.target.value; updateSearchClear(); resetCatalogPage(); });
$('searchClearBtn').addEventListener('click', event => { event.preventDefault(); $('searchInput').value = ''; state.search = ''; updateSearchClear(); resetCatalogPage(); $('searchInput').focus(); });
$('skillGrid').addEventListener('click', event => { const card = event.target.closest('[data-skill]'); if (card) chooseSkill(card.dataset.skill); });
$('skillGrid').addEventListener('keydown', event => { const card = event.target.closest('[data-skill]'); if (card && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); chooseSkill(card.dataset.skill); } });
$('providerBadges').addEventListener('click', event => { if (event.target.closest('.missing')) goSettings(); });
$('historyDrawer').addEventListener('click', event => { if (event.target.closest('[data-close-drawer]')) $('historyDrawer').hidden = true; const open = event.target.closest('[data-open-run]'); const rerunButton = event.target.closest('[data-rerun]'); const remove = event.target.closest('[data-delete-run]'); if (open) openHistoricalRun(open.dataset.openRun); if (rerunButton) rerun(rerunButton.dataset.rerun); if (remove) deleteRun(remove.dataset.deleteRun, remove.closest('.history-item')?.querySelector('.history-title span')?.textContent || ''); });
window.addEventListener('message', event => {
    if(event.origin !== location.origin || event.source !== window.parent) return;
    if(event.data?.type === 'providers-changed') scheduleProviderRefresh();
});
try { const providerChannel = new BroadcastChannel('studio-api'); providerChannel.onmessage = event => { if (event.data?.type === 'providers-changed') scheduleProviderRefresh(); }; } catch(e) {}
window.addEventListener('studio-page-visibility', event => {
    if (event.detail?.active && providersDirty) scheduleProviderRefresh();
});

window.lucide?.createIcons(); updateSearchClear(); setSiteValue('US', false); resizeComposer();
loadCatalog().then(async () => {
    if(!window.StudioSession) return;
    try {
        const draft = await StudioSession.read();
        if(draft) {
            state.search = draft.search || ''; $('searchInput').value = state.search;
            state.category = ['选品与开发', '产品视觉', '产品运营', '营销广告', '数据分析', '通用/热点'].includes(draft.category) ? draft.category : '全部技能';
            state.status = draft.status || 'available';
            document.querySelectorAll('#availabilityTabs [data-status]').forEach(button => button.classList.toggle('active',button.dataset.status === state.status));
            document.querySelectorAll('#categoryTabs [data-category]').forEach(button => button.classList.toggle('active',button.dataset.category === state.category));
            resetCatalogPage(); updateSearchClear();
            if(draft.selected) chooseSkill(draft.selected, false);
            $('mainInput').value = draft.input || '';
            restoreRunParameters(currentSkill(), draft.parameters || {});
            for(const id of draft.interruptedRuns || []) interruptedRuns.add(id);
            for(const id of draft.trackedRuns || []) if(!interruptedRuns.has(id)) trackedRuns.add(id);
            state.running = trackedRuns.size > 0;
            if(draft.resultId && draft.resultId !== draft.runId) {
                const result = await api(`/api/cross-border/runs/${draft.resultId}`);
                if(result.status === 'completed') showResult(result);
            }
            if(draft.runId && interruptedRuns.has(draft.runId)) {
                state.runId = draft.runId;
                showRun({id:draft.runId,status:'interrupted',error:'已为升级中断，输入、任务编号和已有结果已保留'});
            } else if(draft.runId) await openHistoricalRun(draft.runId, { restoreOnly: true });
            if(trackedRuns.size) pollRun();
            resizeComposer();
        }
    } catch(error) { toast(`草稿恢复失败：${error.message}`); }
    StudioSession.register({
        interrupt:interruptCrossBorderRuns,
        isBusy:()=>state.running,
        save:()=>StudioSession.write({input:$('mainInput').value, selected:state.selected,search:state.search,category:state.category,status:state.status,
            parameters:currentSkill() ? collectRunParameters(currentSkill()) : {},
            runId:state.runId, resultId:state.currentRecord?.id || '',trackedRuns:[...trackedRuns],interruptedRuns:[...interruptedRuns]}),
    });
    StudioSession.schedule();
}).catch(error => toast(error.message));
