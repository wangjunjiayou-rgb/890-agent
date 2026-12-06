'use strict';

const $ = id => document.getElementById(id);
const INPUT_MODES = {text:'文字', image:'图片', text_or_image:'文字或图片', document:'文档'};
const state = {skills:[], categories:[], configured:false, scope:'all', category:'', search:'', editingId:null, editorDraft:null, detailId:null};
let loading = false, mutating = false, restoring = true, interactionRevision = 0, pendingFavorites = 0;
let loadSequence = 0, dirty = false, noticeTimer, restoreDone = Promise.resolve();
let detailSequence = 0, detailSkill = null, detailTrigger = null, mediaIndex = 0, detailMedia = [], uploadCount = 0;
const content = window.ChatSkillContent;
const preview = content.previewController();
const visibilityObserver = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
    entries.forEach(entry => { if(!entry.isIntersecting && preview.isWithin(entry.target)) preview.stop(); });
}) : null;
const detailVisibilityObserver = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
    entries.forEach(entry => {if(!entry.isIntersecting) entry.target.pause();});
}) : null;
const changes = typeof BroadcastChannel === 'function' ? new BroadcastChannel('studio-chat-skills') : null;

function element(tag, className, text) {
    const node = document.createElement(tag);
    if(className) node.className = className;
    if(text !== undefined) node.textContent = text;
    return node;
}

function icon(name) {
    const node = element('i'); node.setAttribute('data-lucide', name); node.setAttribute('aria-hidden', 'true'); return node;
}

function refreshIcons(root = document) { window.lucide?.createIcons({root}); }
function changed() { loadSequence++; loading = false; dirty = false; changes?.postMessage({type:'changed'}); window.StudioSession?.schedule(); }
function touched() { interactionRevision++; if(!restoring) window.StudioSession?.schedule(); }

function showNotice(message) {
    clearTimeout(noticeTimer); $('notice').textContent = message; $('notice').hidden = false;
    noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 4200);
}

async function api(path = '', options = {}) {
    const response = await fetch('/api/chat/skills' + path, {cache:'no-store', ...options,
        headers:options.body ? {'Content-Type':'application/json'} : undefined});
    let data = {};
    try { data = await response.json(); } catch(_) {}
    if(!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : '操作未完成，请稍后重试。');
    return data;
}

function filteredSkills() {
    const query = state.search.trim().toLowerCase();
    return state.skills.filter(skill => (state.scope !== 'mine' || skill.source === 'custom')
        && (state.scope !== 'favorites' || skill.favorite)
        && (!state.category || skill.category === state.category)
        && (!query || [skill.title, skill.description, skill.category].join(' ').toLowerCase().includes(query)));
}

function actionButton(label, action, skillId, className = 'button') {
    const button = element('button', className, label); button.type = 'button';
    button.dataset.action = action; button.dataset.skillId = skillId; return button;
}

function buildCard(skill) {
    const card = element('article', 'skill-card');
    const top = element('div', 'card-cover');
    const cover = coverImage(skill.cover_url,skill.title); cover.loading = 'lazy'; top.append(cover);
    const favorite = actionButton('', 'favorite', skill.id, 'icon-button favorite-button');
    favorite.setAttribute('aria-label', `${skill.favorite ? '取消收藏' : '收藏'}：${skill.title}`);
    favorite.setAttribute('aria-pressed', String(Boolean(skill.favorite))); favorite.append(icon('star')); top.append(favorite);
    if(content.mediaUrl(skill.preview_video_url)) {
        const marker = element('span','preview-marker','视频预览'); marker.prepend?.(icon('play')); top.append(marker);
        card.addEventListener('pointerenter',event => {
            if(event.pointerType === 'touch' || (window.StudioAppearance?.isMotionReduced?.() ?? window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)) return;
            preview.play(element('video'),skill.preview_video_url,top);
        });
        card.addEventListener('pointerleave',() => {if(preview.isWithin(top)) preview.stop();});
        visibilityObserver?.observe(top);
    }
    const title = element('h2', '', skill.title), description = element('p', 'card-description', skill.description);
    title.title = skill.title;
    const meta = element('div', 'card-meta',`${skill.category} · ${INPUT_MODES[skill.input_mode] || '文字'}`);
    const titleRow = element('div','card-title-row'), descriptionShell = element('div','card-description-shell');
    const detail = actionButton('详情', 'detail', skill.id, 'detail-button'); detail.setAttribute('aria-label', `查看详情：${skill.title}`); detail.append(icon('chevron-right'));
    const use = actionButton('使用', 'use', skill.id, 'button primary card-use'); use.setAttribute('aria-label', `使用：${skill.title}`);
    titleRow.append(title,use); descriptionShell.append(description,detail); card.append(top,titleRow,meta,descriptionShell); return card;
}

function coverImage(url,title) {
    const image = element('img'); image.src = content.mediaUrl(url) || content.FALLBACK_COVER; image.alt = title || ''; image.decoding = 'async';
    image.addEventListener('error',() => { if(image.getAttribute('src') !== content.FALLBACK_COVER) image.src = content.FALLBACK_COVER; },{once:true});
    return image;
}

function render() {
    const focused = document.activeElement?.dataset;
    const focusedAction = focused?.action, focusedSkill = focused?.skillId;
    $('scopeTabs').querySelectorAll('[data-scope]').forEach(button => {
        const selected = state.scope === button.dataset.scope;
        button.classList.toggle('active', selected); button.setAttribute('aria-pressed', String(selected));
    });
    $('categoryTabs').replaceChildren(...['', ...state.categories].map(category => {
        const button = element('button', state.category === category ? 'active' : '', category || '全部分类');
        button.type = 'button'; button.dataset.category = category; button.setAttribute('aria-pressed', String(state.category === category)); return button;
    }));
    $('categoryOptions').replaceChildren(...state.categories.map(category => { const option = element('option'); option.value = category; return option; }));
    const skills = filteredSkills();
    preview.stop(); visibilityObserver?.disconnect(); $('skillGrid').replaceChildren(...skills.map(buildCard));
    $('emptyState').hidden = skills.length !== 0;
    $('configurationNote').hidden = state.configured;
    $('catalogStatus').textContent = `共 ${skills.length} 个技能 · 在 GPT 对话中运行`;
    $('catalogStatus').classList.toggle('has-message',false);
    refreshIcons($('skillGrid'));
    if(focusedAction && focusedSkill) {
        const nextFocus = [...$('skillGrid').querySelectorAll('[data-action]')].find(button => button.dataset.action === focusedAction && button.dataset.skillId === focusedSkill);
        (nextFocus || $('scopeTabs').querySelector('[aria-pressed="true"]'))?.focus();
    }
}

async function loadSkills() {
    const sequence = ++loadSequence; loading = true;
    $('retryLoadBtn').hidden = true;
    try {
        const data = await api();
        if(sequence !== loadSequence) return;
        state.skills = Array.isArray(data.skills) ? data.skills : [];
        state.categories = [...new Set((Array.isArray(data.categories) ? data.categories : state.skills.map(skill => skill.category)).filter(Boolean))];
        state.configured = Boolean(data.configured); dirty = false;
        if(!state.categories.includes(state.category)) state.category = '';
        render();
        return true;
    } catch(error) {
        if(sequence !== loadSequence) return;
        $('catalogStatus').textContent = error.message; $('retryLoadBtn').hidden = false;
        $('catalogStatus').classList.toggle('has-message',true);
        return false;
    } finally { if(sequence === loadSequence) loading = false; }
}

function useSkill(skill) {
    preview.stop();
    window.parent.postMessage({type:'studio-switch-page', page:'gpt-chat', skill_id:skill.id}, location.origin);
    if($('detailDialog').open) $('detailDialog').close();
}

async function showDetail(skill) {
    const sequence = ++detailSequence;
    preview.stop(); detailSkill = null;
    if(!$('detailDialog').open) detailTrigger = document.activeElement;
    state.detailId = skill.id;
    $('detailTitle').textContent = skill.title; $('detailDescription').textContent = skill.description;
    $('detailMeta').textContent = `作者  ${skill.author || (skill.source === 'custom' ? '我' : '890 工作台')}　 ·　需要${INPUT_MODES[skill.input_mode] || '文字'}`;
    $('detailTags').replaceChildren(...[skill.category,...(skill.tags || [])].filter((tag,index,all) => tag && all.indexOf(tag) === index).map(tag => element('span','',tag)));
    $('detailSource').replaceChildren(); $('detailInstructions').replaceChildren(); $('detailFileTree').replaceChildren();
    $('detailStatus').textContent = '正在加载完整技能…'; $('detailFilesSection').hidden = true; $('retryDetailBtn').hidden = true;
    updateDetailFavorite(skill);
    $('editSkillBtn').textContent = skill.source === 'custom' ? '编辑技能' : '创建副本';
    $('editSkillBtn').disabled = true;
    $('deleteSkillBtn').hidden = skill.source !== 'custom';
    detailMedia = content.examples(skill); mediaIndex = 0; renderDetailMedia();
    if(!$('detailDialog').open) $('detailDialog').showModal();
    try {
        const result = await api('/' + encodeURIComponent(skill.id) + (skill.version ? '?version=' + encodeURIComponent(skill.version) : ''));
        if(sequence !== detailSequence || !$('detailDialog').open) return;
        detailSkill = result.skill; $('detailStatus').textContent = ''; $('detailFilesSection').hidden = false; $('editSkillBtn').disabled = false;
        detailMedia = content.examples(detailSkill); renderDetailMedia();
        const sourceLink = content.externalUrl(detailSkill.source_url);
        if(sourceLink) { const link = element('a','','查看原始来源'); link.href = sourceLink; link.target = '_blank'; link.rel = 'noopener noreferrer'; $('detailSource').append(link); }
        if(detailSkill.source_note) $('detailSource').append(element('span','',(sourceLink ? ' · ' : '') + detailSkill.source_note));
        buildFileTree(); selectFile('SKILL.md');
    } catch(error) {
        if(sequence !== detailSequence || !$('detailDialog').open) return;
        $('detailStatus').textContent = error.message; $('retryDetailBtn').hidden = false;
    }
}

function updateDetailFavorite(skill) {
    $('detailFavoriteBtn').setAttribute('aria-pressed',String(Boolean(skill.favorite)));
    $('detailFavoriteBtn').setAttribute('aria-label',`${skill.favorite ? '取消收藏' : '收藏'}：${skill.title}`);
    $('detailFavoriteBtn').replaceChildren(icon('star'),element('span','',skill.favorite ? '已收藏' : '收藏')); refreshIcons($('detailFavoriteBtn'));
}

function renderDetailMedia() {
    detailVisibilityObserver?.disconnect();
    $('detailMedia').querySelectorAll('video').forEach(video => {video.pause(); video.removeAttribute('src'); video.load();});
    const item = detailMedia[mediaIndex] || detailMedia[0];
    if(!item) return;
    if(item.type === 'video') {
        const video = element('video'); video.controls = true; video.playsInline = true; video.preload = 'none'; video.src = item.url;
        video.poster = item.poster || content.mediaUrl(detailSkill?.cover_url) || content.FALLBACK_COVER;
        video.addEventListener('error',() => { $('detailMedia').replaceChildren(coverImage(video.poster,'视频暂时无法播放')); showNotice('视频暂时无法播放，仍可使用文字技能。'); },{once:true});
        $('detailMedia').replaceChildren(video);
        detailVisibilityObserver?.observe(video);
    } else $('detailMedia').replaceChildren(coverImage(item.url,$('detailTitle').textContent));
    $('detailMediaNav').hidden = detailMedia.length < 2; $('detailMediaCount').textContent = `${mediaIndex + 1} / ${detailMedia.length}`;
}

function skillFiles() { return detailSkill ? [{path:'SKILL.md',content:detailSkill.instructions || ''},...(detailSkill.reference_files || [])] : []; }
function selectFile(path) {
    const files = skillFiles(), file = files.find(item => item.path === path); if(!file) return;
    $('detailFileName').textContent = file.path;
    content.renderMarkdown($('detailInstructions'),file.content,{onFile:selectFile,files,path});
    $('detailFileTree').querySelectorAll('[data-file]').forEach(button => button.setAttribute('aria-current',String(button.dataset.file === path)));
    $('detailInstructions').parentElement.scrollTop = 0;
}
function buildFileTree() {
    const tree = $('detailFileTree'), folders = new Map(); tree.replaceChildren(element('p','tree-heading','目录'));
    const files = skillFiles();
    for(const file of [...files].sort((a,b) => (a.path === 'SKILL.md' ? 1 : b.path === 'SKILL.md' ? -1 : a.path.localeCompare(b.path)))) {
        const parts = file.path.split('/'); let parent = tree, prefix = '';
        for(const part of parts.slice(0,-1)) {
            prefix += part + '/';
            if(!folders.has(prefix)) { const folder = element('details'), summary = element('summary'), arrow = icon('chevron-right'); arrow.className = 'tree-chevron'; summary.append(arrow,icon('folder'),element('span','',part)); const children = element('div','tree-children'); folder.append(summary,children); parent.append(folder); folders.set(prefix,children); }
            parent = folders.get(prefix);
        }
        const button = element('button'); button.type = 'button'; button.dataset.file = file.path; button.title = file.path; button.append(icon('file-text'),element('span','',parts.at(-1))); button.addEventListener('click',() => selectFile(file.path)); parent.append(button);
    }
    refreshIcons(tree);
}

function editorValues() {
    return {title:$('skillTitle').value, description:$('skillDescription').value, category:$('skillCategory').value,
        input_mode:$('skillInputMode').value, instructions:$('skillInstructions').value,
        cover_url:$('skillCoverUrl').value, preview_video_url:$('skillPreviewUrl').value,
        author:$('skillAuthor').value, tags:$('skillTags').value.split(/[,，]/).map(tag => tag.trim()).filter(Boolean),
        source_url:$('skillSourceUrl').value,source_note:$('skillSourceNote').value,
        prompt_guide:$('skillPromptGuide').value,material_guide:$('skillMaterialGuide').value,
        examples:[...$('exampleEditor').children].map(row => ({type:row.querySelector('[data-field="type"]').value,url:row.querySelector('[data-field="url"]').value,poster:row.querySelector('[data-field="poster"]').value})),
        reference_files:[...$('referenceEditor').children].map(row => ({path:row.querySelector('[data-field="path"]').value,content:row.querySelector('[data-field="content"]').value}))};
}

function fillEditor(values = {}) {
    for(const [key, id] of Object.entries({title:'skillTitle',description:'skillDescription',category:'skillCategory',input_mode:'skillInputMode',instructions:'skillInstructions',cover_url:'skillCoverUrl',preview_video_url:'skillPreviewUrl',author:'skillAuthor',source_url:'skillSourceUrl',source_note:'skillSourceNote',prompt_guide:'skillPromptGuide',material_guide:'skillMaterialGuide'})) {
        $(id).value = values[key] || (key === 'input_mode' ? 'text' : '');
    }
    $('skillTags').value = (values.tags || []).join('，');
    $('exampleEditor').replaceChildren(); (values.examples || []).forEach(value => addExample(value));
    $('referenceEditor').replaceChildren(); (values.reference_files || []).forEach(value => addReference(value));
}

function field(tag, key, value, placeholder) { const node = element(tag); node.dataset.field = key; node.value = value || ''; node.placeholder = placeholder; node.setAttribute('aria-label',placeholder); if(tag === 'input') node.type = 'text'; return node; }
function removeRowButton(row,label) { const button = element('button','icon-button'); button.type = 'button'; button.setAttribute('aria-label',label); button.append(icon('x')); button.addEventListener('click',() => { row.remove(); state.editorDraft = editorValues(); touched(); }); return button; }
function addExample(value = {}) {
    const row = element('div','repeated-row'), head = element('div','repeated-row-head'), type = field('select','type','','案例类型');
    for(const [key,label] of [['image','图片'],['video','视频']]) { const option = element('option','',label); option.value = key; type.append(option); }
    type.value = value.type || 'image';
    const url = field('input','url',value.url,'案例地址'), poster = field('input','poster',value.poster,'视频封面地址（可选）');
    head.append(type,url,removeRowButton(row,'移除案例')); row.append(head,poster); $('exampleEditor').append(row); refreshIcons(row);
}
function addReference(value = {}) {
    const row = element('div','repeated-row'), head = element('div','repeated-row-head'), path = field('input','path',value.path || 'references/','参考文件路径');
    const body = field('textarea','content',value.content,'参考文件内容'); body.rows = 6; body.maxLength = 128000;
    head.append(path,removeRowButton(row,'移除参考文件')); row.append(head,body); $('referenceEditor').append(row); refreshIcons(row);
}

async function uploadMedia(files, destination) {
    if(!files?.length || mutating || uploadCount) return;
    if([...files].some(file => !/^image\/|^video\//.test(file.type) || file.size > 50 * 1024 * 1024)) { showNotice('请选择不超过 50 MB 的图片或视频。'); return; }
    uploadCount++; $('saveSkillBtn').disabled = true; showNotice('正在上传素材…');
    try {
        const body = new FormData(); for(const file of files) body.append('files',file);
        const response = await fetch('/api/ai/upload',{method:'POST',body}), result = await response.json();
        if(!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : '素材上传失败');
        const uploaded = (result.files || []).filter(item => content.mediaUrl(item.url));
        if(!uploaded.length) throw new Error('上传未返回可用素材，请重试。');
        if(destination === 'examples') uploaded.forEach(item => addExample({type:item.kind === 'video' || /^video\//.test(item.mime || '') ? 'video' : 'image',url:item.url}));
        else $(destination === 'cover' ? 'skillCoverUrl' : 'skillPreviewUrl').value = uploaded[0].url;
        state.editorDraft = editorValues(); touched(); showNotice('素材已添加。');
    } catch(error) { showNotice(error.message); }
    finally { uploadCount--; $('saveSkillBtn').disabled = mutating; }
}
async function importReferences(files) {
    if(!files?.length || mutating || uploadCount) return;
    uploadCount++; $('saveSkillBtn').disabled = true;
    try {
        const imported = [];
        for(const file of files) {
            if(!/\.(md|txt|ya?ml)$/i.test(file.name) || file.size > 1024 * 1024) throw new Error('请选择 Markdown、TXT 或 YAML 文本文件，每个文件不超过 1 MiB。');
            imported.push({path:'references/' + file.name,content:await file.text()});
        }
        const current = editorValues();
        if(content.packageBytes(current.instructions,[...current.reference_files,...imported]) > 1024 * 1024) throw new Error('技能文字包超过 1 MiB，请精简内容后再导入。');
        imported.forEach(addReference); state.editorDraft = editorValues(); touched();
    } catch(error) { showNotice(error.message); }
    finally { uploadCount--; $('saveSkillBtn').disabled = mutating; }
}

function openEditor(skill) {
    if(mutating) return;
    if($('detailDialog').open) $('detailDialog').close();
    if(skill) {
        state.editingId = skill.source === 'custom' ? skill.id : null;
        state.editorDraft = {...skill,title:skill.source === 'custom' ? skill.title : `${skill.title.slice(0,55)} 副本`};
    } else if(!state.editorDraft) { state.editingId = null; }
    fillEditor(state.editorDraft || {});
    $('editorTitle').textContent = state.editingId ? '编辑技能' : '创建技能';
    $('editorError').hidden = true; $('editorDialog').showModal(); $('skillTitle').focus(); touched();
}

function closeDialog(id) {
    if((mutating || uploadCount) && ['editorDialog','deleteDialog'].includes(id)) return;
    $(id).close();
}

function setMutation(value) {
    mutating = value;
    for(const id of ['editorDialog', 'deleteDialog']) $(id).querySelectorAll('button,input,textarea,select').forEach(control => { control.disabled = value; });
}

function replaceSkill(skill) {
    const index = state.skills.findIndex(item => item.id === skill.id);
    if(index < 0) state.skills.push(skill); else state.skills[index] = skill;
    state.categories = [...new Set(state.skills.map(item => item.category).filter(Boolean))];
}

async function saveSkill(event) {
    event.preventDefault();
    if(mutating || uploadCount) return;
    state.editorDraft = editorValues();
    const values = Object.fromEntries(Object.entries(state.editorDraft).map(([key, value]) => [key, typeof value === 'string' && key !== 'instructions' ? value.trim() : value]));
    if(['title','description','category','instructions'].some(key => !values[key])) {
        $('editorError').textContent = '请填写名称、简介、分类和技能指令。'; $('editorError').hidden = false; return;
    }
    if(content.packageBytes(values.instructions,values.reference_files) > 1024 * 1024) { $('editorError').textContent = '技能文字包超过 1 MiB，请精简内容后再保存。'; $('editorError').hidden = false; return; }
    setMutation(true); $('editorError').hidden = true;
    try {
        const result = await api(state.editingId ? '/' + encodeURIComponent(state.editingId) : '', {method:state.editingId ? 'PUT' : 'POST', body:JSON.stringify(values)});
        replaceSkill(result.skill); state.editorDraft = null; state.editingId = null;
        $('editorDialog').close(); fillEditor(); state.scope = 'mine'; state.category = ''; state.search = ''; $('searchInput').value = '';
        render(); changed(); showNotice('技能已保存，可以在 GPT 中使用。');
    } catch(error) { $('editorError').textContent = error.message; $('editorError').hidden = false; }
    finally { setMutation(false); touched(); }
}

async function toggleFavorite(skill, button) {
    if(button.disabled) return;
    button.disabled = true; pendingFavorites++;
    try {
        const result = await api('/' + encodeURIComponent(skill.id) + '/favorite', {method:'PUT',body:JSON.stringify({favorite:!skill.favorite})});
        const current = state.skills.find(item => item.id === skill.id);
        skill.favorite = Boolean(result.favorite);
        if(current) current.favorite = skill.favorite;
        render(); if(current && state.detailId === current.id) updateDetailFavorite(current); changed();
    } catch(error) { showNotice(error.message); }
    finally { button.disabled = false; pendingFavorites--; }
}

function confirmDelete() {
    const skill = state.skills.find(item => item.id === state.detailId);
    if(!skill || skill.source !== 'custom') return;
    $('deleteDescription').textContent = `删除“${skill.title}”后将无法再次选择，历史对话仍会保留。`;
    $('deleteError').hidden = true; $('deleteDialog').showModal();
}

async function deleteSkill() {
    const skill = state.skills.find(item => item.id === state.detailId);
    if(!skill || skill.source !== 'custom' || mutating) return;
    setMutation(true);
    try {
        await api('/' + encodeURIComponent(skill.id), {method:'DELETE'});
        state.skills = state.skills.filter(item => item.id !== skill.id);
        state.categories = [...new Set(state.skills.map(item => item.category).filter(Boolean))];
        if(!state.categories.includes(state.category)) state.category = '';
        if(state.editingId === skill.id) { state.editorDraft = null; state.editingId = null; }
        $('deleteDialog').close(); $('detailDialog').close(); state.detailId = null;
        render(); changed(); showNotice('技能已删除。');
    } catch(error) { $('deleteError').textContent = error.message; $('deleteError').hidden = false; }
    finally { setMutation(false); }
}

function resetFilters() {
    state.scope = 'all'; state.category = ''; state.search = ''; $('searchInput').value = ''; touched(); render();
}

function captureDraft() {
    return {scope:state.scope, category:state.category, search:state.search, editingId:state.editingId,
        editorDraft:$('editorDialog').open ? editorValues() : state.editorDraft, editorOpen:$('editorDialog').open, scrollTop:window.scrollY};
}

function bindEvents() {
    $('scopeTabs').addEventListener('click', event => { const button = event.target.closest('[data-scope]'); if(button) { state.scope = button.dataset.scope; touched(); render(); } });
    $('categoryTabs').addEventListener('click', event => { const button = event.target.closest('[data-category]'); if(button) { state.category = button.dataset.category; touched(); render(); } });
    $('searchInput').addEventListener('input', event => { state.search = event.target.value; touched(); render(); });
    $('createSkillBtn').addEventListener('click', () => openEditor());
    $('resetFiltersBtn').addEventListener('click', resetFilters);
    $('retryLoadBtn').addEventListener('click', loadSkills);
    $('skillGrid').addEventListener('click', event => {
        const button = event.target.closest('[data-action]'); if(!button) return;
        const skill = state.skills.find(item => item.id === button.dataset.skillId); if(!skill) return;
        if(button.dataset.action === 'use') useSkill(skill);
        if(button.dataset.action === 'detail') showDetail(skill);
        if(button.dataset.action === 'favorite') void toggleFavorite(skill, button);
    });
    document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => closeDialog(button.dataset.close)));
    $('skillForm').addEventListener('submit', saveSkill);
    $('skillForm').addEventListener('input', () => { state.editorDraft = editorValues(); touched(); });
    $('skillForm').addEventListener('change', () => { state.editorDraft = editorValues(); touched(); });
    $('editorDialog').addEventListener('close', () => { if(!mutating) state.editorDraft = editorValues(); touched(); });
    for(const id of ['editorDialog', 'deleteDialog']) $(id).addEventListener('cancel', event => { if(mutating || uploadCount) event.preventDefault(); });
    $('detailDialog').addEventListener('close',() => {
        detailSequence++;
        detailVisibilityObserver?.disconnect();
        $('detailMedia').querySelectorAll('video').forEach(video => {video.pause(); video.removeAttribute('src'); video.load();});
        if(!$('editorDialog').open) {
            const currentTrigger = detailTrigger?.isConnected ? detailTrigger : [...$('skillGrid').querySelectorAll('[data-action]')].find(button => button.dataset.action === 'detail' && button.dataset.skillId === (detailTrigger?.dataset?.skillId || state.detailId));
            (currentTrigger || $('scopeTabs').querySelector('[aria-pressed="true"]'))?.focus?.({preventScroll:true});
        }
    });
    $('detailDialog').addEventListener('click',event => { if(event.target === $('detailDialog')) { const rect = $('detailDialog').getBoundingClientRect(); if(event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeDialog('detailDialog'); } });
    $('retryDetailBtn').addEventListener('click',async () => { const id = state.detailId; if(await loadSkills()) { const skill = state.skills.find(item => item.id === id); if(skill) void showDetail(skill); else $('detailStatus').textContent = '这个技能已删除或不可用。'; } });
    $('previousMediaBtn').addEventListener('click',() => {mediaIndex = (mediaIndex - 1 + detailMedia.length) % detailMedia.length; renderDetailMedia();});
    $('nextMediaBtn').addEventListener('click',() => {mediaIndex = (mediaIndex + 1) % detailMedia.length; renderDetailMedia();});
    $('detailFavoriteBtn').addEventListener('click',event => {const skill = state.skills.find(item => item.id === state.detailId); if(skill) void toggleFavorite(skill,event.currentTarget);});
    $('editSkillBtn').addEventListener('click', () => { if(detailSkill) openEditor(detailSkill); });
    $('useDetailBtn').addEventListener('click', () => { const skill = state.skills.find(item => item.id === state.detailId); if(skill) useSkill(skill); });
    $('deleteSkillBtn').addEventListener('click', confirmDelete);
    $('confirmDeleteBtn').addEventListener('click', deleteSkill);
    $('addExampleBtn').addEventListener('click',() => {addExample(); state.editorDraft = editorValues(); touched();});
    $('addReferenceBtn').addEventListener('click',() => {addReference(); state.editorDraft = editorValues(); touched();});
    for(const [button,input,destination] of [['uploadCoverBtn','coverUploadInput','cover'],['uploadPreviewBtn','previewUploadInput','preview'],['uploadExamplesBtn','examplesUploadInput','examples']]) {
        $(button).addEventListener('click',() => $(input).click());
        $(input).addEventListener('change',event => { void uploadMedia(event.target.files,destination); event.target.value = ''; });
    }
    $('importReferencesBtn').addEventListener('click',() => $('referencesUploadInput').click());
    $('referencesUploadInput').addEventListener('change',event => {void importReferences(event.target.files); event.target.value = '';});
    window.addEventListener('scroll', touched, {passive:true});
    window.addEventListener('studio-page-visibility', event => { if(event.detail?.active && dirty) void loadSkills(); if(!event.detail?.active) { preview.stop(); $('detailMedia').querySelectorAll('video').forEach(video => video.pause()); } });
    document.addEventListener('visibilitychange',() => {if(document.hidden) {preview.stop(); $('detailMedia').querySelectorAll('video').forEach(video => video.pause());}});
    window.addEventListener('studio-appearance-change',()=>{if(window.StudioAppearance?.isMotionReduced?.())preview.stop();});
    window.addEventListener('message', event => {
        if(event.origin !== location.origin || event.source !== window.parent || event.data?.type !== 'providers-changed') return;
        if(window.StudioSession?.isActive() !== false) void loadSkills(); else dirty = true;
    });
    if(changes) changes.onmessage = event => {
        if(event.data?.type !== 'changed') return;
        if(window.StudioSession?.isActive() !== false) void loadSkills(); else dirty = true;
    };
    window.addEventListener('pagehide', () => {preview.stop(); visibilityObserver?.disconnect(); detailVisibilityObserver?.disconnect(); $('detailMedia').querySelectorAll('video').forEach(video => video.pause()); changes?.close();}, {once:true});
}

async function init() {
    bindEvents(); refreshIcons();
    let resolveRestore;
    restoreDone = new Promise(resolve => { resolveRestore = resolve; });
    window.StudioSession?.register({isBusy:() => mutating || restoring || pendingFavorites > 0 || uploadCount > 0,
        save:async () => { await restoreDone; return window.StudioSession.write(captureDraft()); }});
    const draftRequest = window.StudioSession ? window.StudioSession.read().catch(() => null) : Promise.resolve(null);
    try {
        const loaded = await loadSkills();
        const draft = await draftRequest;
        if(draft && interactionRevision === 0) {
            state.scope = ['all','mine','favorites'].includes(draft.scope) ? draft.scope : 'all';
            state.category = state.categories.includes(draft.category) ? draft.category : '';
            state.search = typeof draft.search === 'string' ? draft.search : ''; $('searchInput').value = state.search;
            state.editingId = draft.editingId || null; state.editorDraft = draft.editorDraft || null;
            if(state.editingId && !state.skills.some(skill => skill.id === state.editingId && skill.source === 'custom')) state.editingId = null;
            if(loaded) render();
            if(draft.editorOpen && state.editorDraft) openEditor();
            requestAnimationFrame(() => window.scrollTo(0, Number(draft.scrollTop) || 0));
        }
    } finally { restoring = false; resolveRestore(); }
}

document.addEventListener('DOMContentLoaded', init, {once:true});
