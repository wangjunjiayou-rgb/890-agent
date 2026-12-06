const $ = id => document.getElementById(id);
const STATUS_META = {
    available: { label: '已接入', className: 'available' },
    coming_soon: { label: '即将上线', className: 'coming-soon' },
};
const state = {
    categories: [],
    skills: [],
    category: '全部技能',
    search: '',
    availability: 'available',
    readiness: {},
    readinessStatus: 'checking',
};
const cardNodes = new Map();
let categorySignature = '', visibleSignature = null;
let catalogLoaded = false, restoringFilters = true, interactionRevision = 0;
let readinessRequest = null, readinessDirty = false, readinessCheckedAt = 0;

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>'"]/g, char => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;',
    })[char]);
}

function statusMeta(status) {
    return STATUS_META[status] || STATUS_META.coming_soon;
}

function updateIcons(root = document) {
    window.lucide?.createIcons({ root });
}

async function loadCatalog() {
    const catalogUrl = '/static/data/skill-market.' + 'json';
    const response = await fetch(catalogUrl, { cache: 'no-store' });
    if (!response.ok) throw new Error('技能目录加载失败');
    const data = await response.json();
    state.categories = Array.isArray(data.categories) ? data.categories : [];
    state.skills = Array.isArray(data.skills) ? data.skills : [];
}

function loadReadiness(force = false) {
    if(readinessRequest) {
        if(force) readinessDirty = true;
        return readinessRequest;
    }
    readinessRequest = (async () => {
        do {
            readinessDirty = false;
            let skills = {}, status = 'unavailable';
            try {
                const response = await fetch('/api/skills/availability', { cache:'no-store' });
                if(response.ok) { skills = (await response.json()).skills || {}; status = 'ready'; }
            } catch(_) {}
            if(readinessDirty) continue;
            state.readiness = skills; state.readinessStatus = status;
            readinessCheckedAt = Date.now();
            if(catalogLoaded) {
                cardNodes.forEach(updateCardReadiness);
                renderCatalogNote(filteredSkills());
            }
        } while(readinessDirty);
    })().finally(() => { readinessRequest = null; });
    return readinessRequest;
}

function searchableText(skill) {
    return [
        skill.title,
        skill.description,
        skill.primary_category,
        ...(skill.secondary_categories || []),
        ...(skill.tags || []),
    ].join(' ').toLowerCase();
}

function filteredSkills() {
    const query = state.search.trim().toLowerCase();
    return state.skills.filter(skill => {
        if(state.availability !== 'all' && skill.status !== state.availability) return false;
        const categories = [skill.primary_category, ...(skill.secondary_categories || [])];
        if (state.category !== '全部技能' && !categories.includes(state.category)) return false;
        return !query || searchableText(skill).includes(query);
    });
}

function renderCategories() {
    const signature = JSON.stringify(state.categories);
    if(signature !== categorySignature) {
        $('categoryTabs').innerHTML = state.categories.map(category => `
            <button type="button" role="tab" aria-selected="false" data-category="${escapeHtml(category)}">${escapeHtml(category)}</button>
        `).join('');
        categorySignature = signature;
    }
    $('categoryTabs').querySelectorAll('[data-category]').forEach(button => {
        const selected = button.dataset.category === state.category;
        button.classList.toggle('active', selected);
        if(button.getAttribute('aria-selected') !== String(selected)) button.setAttribute('aria-selected', String(selected));
    });
}

function skillHref(page, feature) {
    return `/?page=${encodeURIComponent(page)}${feature ? `&feature=${encodeURIComponent(feature)}` : ''}`;
}

function renderCatalogNote(skills) {
    const availableCount = skills.filter(skill => skill.status === 'available').length;
    const status = state.readinessStatus === 'ready' ? '可运行状态按本机服务配置检查。'
        : state.readinessStatus === 'checking' ? '正在检查本机配置，可先选择技能。' : '配置状态暂未获取，进入工具时会再次检查。';
    const note = `找到 ${skills.length} 个技能，其中 ${availableCount} 个已接入。${status}`;
    if($('catalogNote').textContent !== note) $('catalogNote').textContent = note;
}

function cardReadiness(skill) {
    const readiness = skill.status === 'available' ? state.readiness[skill.entry_page] : null;
    const meta = readiness ? {className:readiness.ready ? 'available' : 'coming-soon',label:readiness.ready ? '可运行' : '未配置'} : statusMeta(skill.status);
    const hint = readiness && !readiness.ready ? `使用前需配置 ${readiness.requirement || '相关服务'}。` : '';
    return {meta, hint, signature:JSON.stringify([meta.className, meta.label, hint])};
}

function updateCardReadiness(card) {
    const next = cardReadiness(card.skill);
    if(next.signature === card.readinessSignature) return;
    const pill = card.element.querySelector('.status-pill');
    pill.className = `status-pill ${next.meta.className}`; pill.textContent = next.meta.label;
    const requirement = card.element.querySelector('.skill-requirement');
    requirement.hidden = !next.hint; requirement.querySelector('span').textContent = next.hint;
    card.readinessSignature = next.signature;
}

function renderCatalog() {
    const skills = filteredSkills();
    renderCatalogNote(skills);
    $('availabilityTabs').querySelectorAll('[data-status]').forEach(button => {
        const selected = button.dataset.status === state.availability;
        button.classList.toggle('active', selected);
        button.setAttribute('aria-selected', String(selected));
    });
    $('emptyState').querySelector('h3').textContent = state.search ? '没有找到匹配技能' : '当前分类暂无匹配技能';
    $('emptyState').querySelector('p').textContent = state.availability === 'available' ? '换个分类，或切换“规划中”查看尚未接入的技能。' : '换个关键词或分类试试。';
    $('searchClearBtn').hidden = !state.search;
    $('skillGrid').hidden = skills.length === 0;
    $('emptyState').hidden = skills.length !== 0;
    const created = document.createDocumentFragment();
    const nodes = skills.map(skill => {
        const existing = cardNodes.get(skill.slug);
        if(existing) return existing.element;
        const {meta, hint, signature} = cardReadiness(skill);
        const tags = [skill.primary_category, ...(skill.tags || [])].slice(0, 3);
        const available = skill.status === 'available' && Boolean(skill.entry_page);
        const tagName = available ? 'a' : 'article';
        const attributes = available
            ? `href="${escapeHtml(skillHref(skill.entry_page, skill.entry_feature))}" target="_top" data-entry-page="${escapeHtml(skill.entry_page)}"${skill.entry_feature ? ` data-entry-feature="${escapeHtml(skill.entry_feature)}"` : ''} aria-label="开始使用${escapeHtml(skill.title)}"`
            : '';
        const action = available
            ? '<span class="enter-btn"><span>开始使用</span><i data-lucide="arrow-right"></i></span>'
            : '';
        const template = document.createElement('template');
        template.innerHTML = `<${tagName} class="skill-card ${available ? 'is-available' : 'is-coming-soon'}" data-skill="${escapeHtml(skill.slug)}" ${attributes}>
            <div class="card-top">
                <span class="skill-icon" aria-hidden="true"><i data-lucide="${escapeHtml(skill.icon)}"></i></span>
                <span class="status-pill ${meta.className}">${meta.label}</span>
            </div>
            <h3>${escapeHtml(skill.title)}</h3>
            <p>${escapeHtml(skill.description)}<span class="skill-requirement"${hint ? '' : ' hidden'}><br><span>${escapeHtml(hint)}</span></span></p>
            <div class="card-foot">
                <div class="tag-row">${tags.map(tag => `<span class="tag">${escapeHtml(tag)}</span>`).join('')}</div>
                ${action}
            </div>
        </${tagName}>`;
        const element = template.content.firstElementChild;
        cardNodes.set(skill.slug, {element, skill, readinessSignature:signature});
        created.append(element);
        return element;
    });
    if(created.childElementCount) updateIcons(created);
    const signature = JSON.stringify(skills.map(skill => skill.slug));
    if(signature !== visibleSignature) { $('skillGrid').replaceChildren(...nodes); visibleSignature = signature; }
    renderCategories();
    if(!restoringFilters) window.StudioSession?.schedule();
}

function navigateToSkill(page, feature) {
    if (!page) return;
    if (window.parent && window.parent !== window) {
        const message = { type: 'studio-switch-page', page };
        if (feature) message.feature = feature;
        window.parent.postMessage(message, location.origin);
        return;
    }
    window.location.assign(skillHref(page, feature));
}

function resetFilters() {
    interactionRevision++;
    state.category = '全部技能';
    state.search = '';
    state.availability = 'available';
    $('searchInput').value = '';
    renderCatalog();
}

function bindEvents() {
    $('availabilityTabs').addEventListener('click', event => {
        const button = event.target.closest('[data-status]');
        if(!button) return;
        interactionRevision++;
        state.availability = button.dataset.status;
        renderCatalog();
    });
    $('searchInput').addEventListener('input', event => {
        interactionRevision++;
        state.search = event.target.value;
        renderCatalog();
    });
    $('searchClearBtn').addEventListener('click', () => {
        interactionRevision++;
        state.search = '';
        $('searchInput').value = '';
        $('searchInput').focus();
        renderCatalog();
    });
    $('categoryTabs').addEventListener('click', event => {
        const button = event.target.closest('[data-category]');
        if (!button) return;
        interactionRevision++;
        state.category = button.dataset.category;
        renderCatalog();
    });
    $('skillGrid').addEventListener('click', event => {
        const card = event.target.closest('[data-entry-page]');
        if (!card) return;
        interactionRevision++;
        event.preventDefault();
        navigateToSkill(card.dataset.entryPage, card.dataset.entryFeature);
    });
    $('skillGrid').addEventListener('keydown', event => {
        if (event.key !== ' ') return;
        const card = event.target.closest('[data-entry-page]');
        if (!card) return;
        interactionRevision++;
        event.preventDefault();
        navigateToSkill(card.dataset.entryPage, card.dataset.entryFeature);
    });
    $('resetFiltersBtn').addEventListener('click', resetFilters);
}

async function init() {
    let finishRestore, restoredScrollTop = null;
    const restoreDone = new Promise(resolve => { finishRestore = resolve; });
    bindEvents();
    updateIcons();
    const draftRequest = window.StudioSession ? StudioSession.read().catch(error => { console.warn('技能筛选恢复失败', error); return null; }) : Promise.resolve(null);
    if(window.StudioSession) {
        StudioSession.register({isBusy:()=>restoringFilters || !catalogLoaded,save:async()=>{
            await restoreDone;
            if(!catalogLoaded) throw new Error('技能目录尚未加载，暂未保存筛选');
            const scrollTop = restoredScrollTop !== null && interactionRevision === 0 ? restoredScrollTop : window.scrollY;
            return StudioSession.write({category:state.category,search:state.search,availability:state.availability,scrollTop});
        }});
        window.addEventListener('scroll', ()=>{ interactionRevision++; StudioSession.schedule(); }, {passive:true});
    }
    void loadReadiness();
    try {
        await loadCatalog();
        catalogLoaded = true;
        renderCatalog();
        const draft = await draftRequest;
        if(draft && interactionRevision === 0) {
            state.category = state.categories.includes(draft.category) ? draft.category : '全部技能';
            state.search = draft.search || '';
            state.availability = ['available','coming_soon','all'].includes(draft.availability) ? draft.availability : 'available';
            $('searchInput').value = state.search;
            renderCatalog();
            restoredScrollTop = draft.scrollTop || 0;
            requestAnimationFrame(()=>{ if(interactionRevision === 0) window.scrollTo(0, restoredScrollTop); restoredScrollTop = null; });
        }
        const match = location.hash.match(/^#skill=(.+)$/);
        if (match) {
            const skill = state.skills.find(item => item.slug === decodeURIComponent(match[1]));
            history.replaceState(null, '', `${location.pathname}${location.search}`);
            if (skill?.status === 'available' && skill.entry_page) navigateToSkill(skill.entry_page, skill.entry_feature);
        }
    } catch (error) {
        $('catalogNote').textContent = error.message || '技能目录加载失败';
        $('skillGrid').hidden = true;
        $('emptyState').hidden = false;
        $('emptyState').querySelector('h3').textContent = '技能目录暂时无法加载';
        $('emptyState').querySelector('p').textContent = '请刷新页面后重试。';
        $('resetFiltersBtn').hidden = true;
        updateIcons();
    } finally {
        restoringFilters = false;
        finishRestore();
        window.StudioSession?.schedule();
    }
}

document.addEventListener('DOMContentLoaded', init, { once: true });
window.addEventListener('message', event => {
    if(event.origin !== location.origin || event.source !== window.parent || event.data?.type !== 'providers-changed') return;
    void loadReadiness(true);
});
window.addEventListener('studio-page-visibility', event => {
    if(event.detail?.active && Date.now() - readinessCheckedAt >= 30000) void loadReadiness();
});
