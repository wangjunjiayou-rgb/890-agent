const API = '/api/ai-singer-b';

const state = {
    health: null,
    projects: [],
    project: null,
    singers: [],
    references: [],
    tasks: [],
    step: 1,
    saveTimer: null,
    singerObjectUrl: '',
    referenceObjectUrl: '',
    avatarObjectUrl: '',
    voiceImportFile: null,
    mediaRuntimeTimer: null,
    mediaRuntimeResolver: null,
    mediaRuntimePromise: null,
    mediaRuntimeInstalling: false,
    initializing:true, working:false, submissions:0, pendingWrites:new Set(), pollTimer:null, pollInFlight:false,
    healthDirty:false, healthPromise:null, renderDirty:false, interruptRequests:new Map(), upgradeInterrupted:false, generationEpoch:0
};

const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>'"]/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[char]));
const finalStatuses = new Set(['completed', 'failed', 'interrupted']);

function icon(name) { return `<i data-lucide="${name}"></i>`; }
function createIcons() { window.lucide?.createIcons(); }

async function api(path, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    if(method === 'POST' && window.StudioSession?.isPreparing()) throw new Error('正在保存并升级，请稍后再提交任务');
    const controller = (method === 'POST' && !['/projects','/media-runtime/install'].includes(path)) || /\/tasks\/|\/cache(?:\?|$)/.test(path) ? new AbortController() : null;
    if(method === 'POST' && controller) state.upgradeInterrupted = false;
    const pending = (async () => {
        const response = await fetch(`${API}${path}`, {cache:'no-store', ...options, ...(controller ? {signal:controller.signal} : {})});
        const data = await response.json().catch(() => ({}));
        if(controller?.signal.aborted) throw Object.assign(new Error('已为升级中断，已有结果已保留'),{name:'AbortError'});
        if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : data.detail?.message || '请求失败');
        return data;
    })();
    if(controller) state.interruptRequests.set(controller,pending);
    if(method !== 'GET') state.pendingWrites.add(pending);
    if(method === 'POST') state.submissions += 1;
    try { return await pending; }
    finally { state.pendingWrites.delete(pending); if(controller) state.interruptRequests.delete(controller); if(method === 'POST') state.submissions -= 1; }
}

function singerTaskRequest() {
    const epoch = state.generationEpoch;
    return async (url,options) => {
        if(epoch !== state.generationEpoch) throw Object.assign(new Error('已为升级中断'),{name:'AbortError'});
        const result = await api(url,options);
        if(epoch !== state.generationEpoch) throw Object.assign(new Error('已为升级中断'),{name:'AbortError'});
        return result;
    };
}

function jsonOptions(method, body) {
    return {method, headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)};
}

let toastTimer = null;
function toast(message) {
    const element = $('toast');
    clearTimeout(toastTimer);
    element.textContent = message;
    element.hidden = false;
    toastTimer = setTimeout(() => { element.hidden = true; }, 3300);
}

function loading(active, text = '正在处理…') {
    state.working = active;
    $('loadingText').textContent = text;
    $('loadingMask').hidden = !active;
    if(!active && !state.initializing) { scheduleSingerPoll(); window.StudioSession?.schedule(); }
}

function openSettings() {
    window.StudioSession?.navigate('api-settings', 'skill-factory-api');
}

function updateServiceStates() {
    const music = $('musicApiState');
    const video = $('avatarApiState');
    const musicReady = Boolean(state.health?.music_configured);
    const videoReady = Boolean(state.health?.avatar_configured);
    music.className = `service-pill ${musicReady ? 'ready' : 'missing'}`;
    music.querySelector('span').textContent = musicReady ? 'Mureka API 已配置' : 'Mureka API 未配置 · 点击设置';
    video.className = `service-pill ${videoReady ? 'ready' : 'missing'}`;
    video.querySelector('span').textContent = videoReady ? '视频 API 已复用' : '视频 API 未配置 · 点击设置';
    document.querySelectorAll('.music-action').forEach(button => {
        button.disabled = !musicReady;
        button.title = musicReady ? (button.dataset.readyTitle || '') : '请先点击上方 Mureka API 状态前往配置';
    });
    $('createVideoBtn').disabled = !videoReady;
}

function setPreview(fileInput, audio, name, key) {
    const file = fileInput.files?.[0];
    if (state[key]) URL.revokeObjectURL(state[key]);
    state[key] = file ? URL.createObjectURL(file) : '';
    name.textContent = file?.name || '尚未选择文件';
    audio.hidden = !file;
    audio.src = state[key];
}

function currentSinger() { return state.singers.find(item => item.id === state.project?.singer_id) || null; }
function currentReference() { return state.references.find(item => item.id === state.project?.reference_id) || null; }
function activeTasks() { return state.tasks.filter(item => !item.dismissed); }
function currentGenerationMode() { return state.project?.generation_mode === 'melody_first' ? 'melody_first' : 'fixed_voice'; }

function trackAudioUrl(task, index, variant = '') {
    const selectedVariant = variant || (task.main_audio_variant === 'reference-length' ? 'reference-length' : 'full');
    return `${API}/tasks/${encodeURIComponent(task.id)}/tracks/${index}/audio?variant=${encodeURIComponent(selectedVariant)}`;
}

function renderGenerationMode() {
    const mode = currentGenerationMode();
    document.querySelectorAll('[data-generation-mode]').forEach(button => {
        const active = button.dataset.generationMode === mode;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
    });
    const fixed = mode === 'fixed_voice';
    $('coverSingerSelect').disabled = !fixed;
    $('coverSingerLabel').textContent = fixed ? '固定音色（女声）' : '固定音色（本模式不使用）';
    $('stylePrompt').disabled = !fixed;
    $('generationModeHint').textContent = fixed
        ? '优先保持木兰固定女声，参考歌曲负责风格和结构；旋律只能尽量贴近。'
        : '使用参考片段提取的旋律控制，不提交木兰 vocal_id，因此音色不会固定为木兰。';
}

function statusLabel(value) {
    return ({
        extracting: '提取人声', cloning: '克隆中', uploading: '上传中', ready: '可使用', failed: '失败',
        preparing: '准备中', submitted: '已提交', pending: '生成中', reviewing: '审核中', completed: '已完成', interrupted:'已中断'
    })[value] || value || '等待中';
}

function statusClass(value) {
    return value === 'ready' || value === 'completed' ? 'ready' : value === 'failed' ? 'failed' : '';
}

function switchStep(step, save = true) {
    state.step = Math.max(1, Math.min(4, Number(step) || 1));
    document.querySelectorAll('[data-step]').forEach(button => button.classList.toggle('active', Number(button.dataset.step) === state.step));
    document.querySelectorAll('[data-step-panel]').forEach(panel => panel.classList.toggle('active', Number(panel.dataset.stepPanel) === state.step));
    $('previousStepBtn').style.visibility = state.step === 1 ? 'hidden' : 'visible';
    $('nextStepBtn').style.visibility = state.step === 4 ? 'hidden' : 'visible';
    if (save && state.project) saveProject({current_step: state.step});
    renderContext();
}

function renderProjects() {
    $('projectSelect').innerHTML = state.projects.map(item => `<option value="${esc(item.id)}">${esc(item.title)}</option>`).join('');
    if (state.project) {
        $('projectSelect').value = state.project.id;
        $('projectTitle').value = state.project.title || '';
        $('projectLyrics').value = state.project.lyrics || '';
        $('coverLyrics').value = state.project.lyrics || '';
        $('murekaModel').value = state.project.model || 'mureka-9';
        $('stylePrompt').value = state.project.style_prompt || '';
        renderGenerationMode();
    }
}

function renderSingers() {
    const selectedId = state.project?.singer_id || '';
    $('singerLibrary').innerHTML = state.singers.length ? state.singers.map(item => `
        <article class="resource-item ${item.id === selectedId ? 'selected' : ''}" data-select-singer="${esc(item.id)}">
            <span class="resource-mark">${icon('mic-vocal')}</span>
            <span class="resource-copy"><strong>${esc(item.name)}</strong><span>${item.vocal_id ? `vocal_id · ${esc(item.vocal_id)}${item.record_source === 'imported' ? ' · 团队导入' : ''}` : statusLabel(item.status)}</span></span>
            <span class="resource-status ${statusClass(item.status)}">${statusLabel(item.status)}</span>
            <button class="export-singer" type="button" data-export-singer="${esc(item.id)}" title="${item.status === 'ready' && item.vocal_id ? '导出团队音色包' : '只有可使用的固定音色才能导出'}" ${item.status === 'ready' && item.vocal_id ? '' : 'disabled'}>${icon('file-down')}<span>导出</span></button>
            <button class="delete-singer" type="button" data-delete-singer="${esc(item.id)}" title="删除本地歌手记录">${icon('trash-2')}</button>
            ${item.error ? `<span class="resource-error">${esc(item.error)}</span>` : ''}
        </article>`).join('') : '<div class="resource-empty">还没有 B 版固定音色<br>上传授权人声后创建</div>';
    const ready = state.singers.filter(item => item.status === 'ready' && item.vocal_id);
    $('coverSingerSelect').innerHTML = '<option value="">请选择固定音色</option>' + ready.map(item => `<option value="${esc(item.id)}">${esc(item.name)}</option>`).join('');
    $('coverSingerSelect').value = ready.some(item => item.id === selectedId) ? selectedId : '';
    createIcons();
}

function renderReferences() {
    const selectedId = state.project?.reference_id || '';
    $('referenceLibrary').innerHTML = state.references.length ? state.references.map(item => `
        <article class="resource-item ${item.id === selectedId ? 'selected' : ''}" data-select-reference="${esc(item.id)}">
            <span class="resource-mark">${icon('music-2')}</span>
            <span class="resource-copy"><strong>${esc(item.name)}</strong><span>${Number(item.clip_start_s || 0).toFixed(1)}–${Number(item.clip_end_s || 30).toFixed(1)} 秒${item.reference_id ? ` · reference_id ${esc(item.reference_id)}` : ''}</span></span>
            <span class="resource-status ${statusClass(item.status)}">${statusLabel(item.status)}</span>
            <button class="delete-singer" type="button" data-delete-reference="${esc(item.id)}" title="删除参考歌曲记录">${icon('trash-2')}</button>
            ${item.error ? `<span class="resource-error">${esc(item.error)}</span>` : ''}
        </article>`).join('') : '<div class="resource-empty">还没有 B 版参考歌曲<br>选择授权的 30 秒片段后上传</div>';
    const ready = state.references.filter(item => item.status === 'ready' && item.reference_id);
    $('coverReferenceSelect').innerHTML = '<option value="">请选择参考歌曲</option>' + ready.map(item => `<option value="${esc(item.id)}">${esc(item.name)}</option>`).join('');
    $('coverReferenceSelect').value = ready.some(item => item.id === selectedId) ? selectedId : '';
    createIcons();
}

function songTasks() { return activeTasks().filter(item => item.operation === 'song_generate'); }
function avatarTasks() { return activeTasks().filter(item => item.kind === 'avatar'); }

function renderPerformances() {
    const tasks = songTasks();
    $('performanceResults').innerHTML = tasks.length ? tasks.map(task => {
        const tracks = Array.isArray(task.tracks) ? task.tracks : [];
        const review = task.status === 'reviewing' ? `<span class="review-message">${esc(task.review_message || '审核中')}</span>` : '';
        const audio = task.status === 'completed' && tracks.length ? tracks.map((track, index) => {
            const hasReferenceVersion = task.main_audio_variant === 'reference-length' && Number(task.target_duration_ms || 0) > 0;
            const duration = hasReferenceVersion ? `${(Number(task.target_duration_ms) / 1000).toFixed(0)} 秒主版本` : '完整生成结果';
            const mode = task.generation_mode === 'melody_first' ? '旋律优先 · 音色不固定' : task.generation_mode === 'fixed_voice' ? '固定音色 · 女声倾向' : '历史任务';
            return `<div>
                <div class="audio-version-head"><strong>${esc(track.title || task.label)}</strong>${hasReferenceVersion ? '<span class="audio-version-badge">与参考等长</span>' : ''}</div>
                <span class="result-meta">${duration} · ${mode}</span>
                <audio controls preload="metadata" src="${trackAudioUrl(task, index)}"></audio>
                <div class="inline-actions"><button type="button" data-select-track="${esc(task.id)}:${index}">用于视频</button><a class="download-link" href="${trackAudioUrl(task, index)}" download>${hasReferenceVersion ? '下载主版本' : '下载'}</a></div>
                ${hasReferenceVersion ? `<details class="full-version"><summary>播放或下载完整版</summary><audio controls preload="none" src="${trackAudioUrl(task, index, 'full')}"></audio><div class="inline-actions"><span class="model-note">供应商原始长度</span><a class="download-link" href="${trackAudioUrl(task, index, 'full')}" download>下载完整版</a></div></details>` : ''}
            </div>`;
        }).join('') : '';
        return `<article class="result-card"><header><div><strong>${esc(task.label)}</strong><span>${esc(task.model || 'mureka-9')} · ${statusLabel(task.status)}</span></div></header>${review}${audio}${task.failed_reason || task.error ? `<span class="task-error">${esc(task.failed_reason || task.error)}</span>` : ''}<footer>${!finalStatuses.has(task.status) ? `<button type="button" data-refresh-task="${esc(task.id)}">重新查询</button>` : ''}${task.status === 'failed' ? `<button type="button" data-retry-task="${esc(task.id)}">手动重试</button>` : ''}</footer></article>`;
    }).join('') : '<div class="resource-empty">还没有演唱任务<br>确认音色、参考歌曲和歌词后生成</div>';
    renderVideoAudioOptions();
    createIcons();
}

function renderVideoAudioOptions() {
    const options = [];
    songTasks().filter(task => task.status === 'completed').forEach(task => {
        (task.tracks || []).forEach((track, index) => {
            const suffix = task.main_audio_variant === 'reference-length' ? ` · ${Math.round(Number(task.target_duration_ms || 0) / 1000)} 秒主版本` : '';
            options.push({value: `${task.id}:${index}`, label: `${track.title || task.label}${suffix}`});
        });
    });
    const select = $('videoAudioSelect');
    const previous = select.value;
    select.innerHTML = '<option value="">请选择演唱版本</option>' + options.map(item => `<option value="${esc(item.value)}">${esc(item.label)}</option>`).join('');
    if (options.some(item => item.value === previous)) select.value = previous;
    updateVideoPreview();
}

function renderVideos() {
    const tasks = avatarTasks();
    $('videoResults').innerHTML = tasks.length ? tasks.map(task => {
        const source = task.local_video_url || task.video_url || '';
        return `<article class="result-card"><header><div><strong>${esc(task.label)}</strong><span>${statusLabel(task.status)}</span></div></header>${source ? `<video controls preload="metadata" src="${esc(source)}"></video><footer><a class="download-link" href="${API}/artifacts/${esc(task.id)}" download>下载成片</a></footer>` : ''}${task.error ? `<span class="task-error">${esc(task.error)}</span>` : ''}${!finalStatuses.has(task.status) ? `<footer><button type="button" data-refresh-task="${esc(task.id)}">查询进度</button></footer>` : ''}</article>`;
    }).join('') : '<div class="resource-empty">还没有 B 版人物演唱视频</div>';
    createIcons();
}

function taskStatusText(task) {
    if (task.status === 'reviewing') return task.review_message || '审核中';
    return statusLabel(task.status);
}

function renderTasks() {
    const operationsByStep = {1: ['vocal_clone'], 2: ['lyrics', 'reference_upload'], 3: ['song_generate'], 4: ['avatar']};
    const tasks = activeTasks().filter(item => operationsByStep[state.step].includes(item.operation));
    $('taskCount').textContent = `${tasks.length} 个`;
    $('taskList').innerHTML = tasks.length ? tasks.map(task => `
        <article class="task-card"><header><span>${icon(task.kind === 'avatar' ? 'video' : 'audio-waveform')}</span><div><strong>${esc(task.label)}</strong><small>${esc(taskStatusText(task))} · ${Number(task.progress || 0)}%</small></div>${finalStatuses.has(task.status) ? `<button class="task-dismiss" type="button" data-dismiss-task="${esc(task.id)}" title="从任务区移除">${icon('x')}</button>` : ''}</header><div class="task-progress"><span style="width:${Math.max(0, Math.min(100, Number(task.progress || 0)))}%"></span></div>${task.failed_reason || task.error ? `<div class="task-error">${esc(task.failed_reason || task.error)}</div>` : ''}</article>`).join('') : '<div class="task-empty">当前步骤还没有任务<br>提交后可在这里查看状态</div>';
    createIcons();
}

function renderContext() {
    const singer = currentSinger();
    const reference = currentReference();
    const completedSong = songTasks().some(task => task.status === 'completed');
    const completedVideo = avatarTasks().some(task => task.status === 'completed');
    const progress = completedVideo ? 100 : completedSong ? 75 : reference && singer ? 50 : singer ? 25 : 0;
    $('projectProgress').textContent = `${Math.max(progress, state.step * 25 - 25)}%`;
    $('projectProgressBar').style.width = `${Math.max(progress, state.step * 25 - 25)}%`;
    $('projectSummary').innerHTML = `
        <div class="summary-row">${icon('mic-vocal')}<div><strong>固定音色</strong><span>${esc(singer?.name || '未选择')}</span></div></div>
        <div class="summary-row">${icon('music-2')}<div><strong>参考歌曲</strong><span>${esc(reference?.name || '未选择')}</span></div></div>
        <div class="summary-row">${icon('notebook-pen')}<div><strong>歌词</strong><span>${state.project?.lyrics ? '已准备' : '未准备'}</span></div></div>
        <div class="summary-row">${icon('clapperboard')}<div><strong>最终产物</strong><span>${completedVideo ? 'B 版成片已完成' : completedSong ? '演唱已完成' : '未生成'}</span></div></div>`;
    renderTasks();
    createIcons();
}

function renderSummary() {
    const singer = state.singers.find(item => item.id === $('coverSingerSelect').value);
    const reference = state.references.find(item => item.id === $('coverReferenceSelect').value);
    const mode = currentGenerationMode();
    if (mode === 'melody_first') {
        $('coverSummary').textContent = reference ? `旋律优先 + ${reference.name} · 女声倾向 · 30 秒主版本` : '请选择参考歌曲 · 音色不固定';
    } else {
        $('coverSummary').textContent = singer && reference ? `${singer.name}女声 + ${reference.name} · 30 秒主版本 · 1 首` : '请选择音色和参考歌曲 · 1 首';
    }
}

function renderAll() {
    if(!singerPageActive()) { state.renderDirty = true; return; }
    state.renderDirty = false;
    renderProjects();
    renderSingers();
    renderReferences();
    renderPerformances();
    renderVideos();
    renderContext();
    renderSummary();
}

async function saveProject(updates, quiet = true) {
    if (!state.project) return;
    $('saveState').querySelector('span').textContent = '保存中';
    try {
        const data = await api(`/projects/${state.project.id}`, jsonOptions('PUT', updates));
        state.project = data.project;
        const index = state.projects.findIndex(item => item.id === state.project.id);
        if (index >= 0) state.projects[index] = state.project;
        $('saveState').querySelector('span').textContent = '已保存';
        if (!quiet) renderAll();
        return true;
    } catch (error) {
        $('saveState').querySelector('span').textContent = '保存失败';
        if (!quiet) toast(error.message);
        return false;
    }
}

function scheduleProjectSave() {
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => saveProject({
        title: $('projectTitle').value,
        lyrics: $('projectLyrics').value,
        model: $('murekaModel').value,
        generation_mode: currentGenerationMode(),
        style_prompt: $('stylePrompt').value,
    }), 500);
}

async function loadTasks() {
    if (!state.project) return;
    state.tasks = (await api(`/tasks?project_id=${encodeURIComponent(state.project.id)}`)).tasks || [];
}

async function refreshResources() {
    const [singers, references] = await Promise.all([api('/singers'), api('/references')]);
    state.singers = singers.singers || [];
    state.references = references.references || [];
}

async function selectProject(id) {
    if(state.project && state.project.id !== id && !state.initializing) await saveSingerDraft();
    const data = await api(`/projects/${encodeURIComponent(id)}`);
    state.project = data.project;
    await loadTasks();
    state.step = Number(state.project.current_step || 1);
    renderAll();
    switchStep(state.step, false);
}

async function newProject() {
    if(state.project && !state.initializing) await saveSingerDraft();
    const data = await api('/projects', jsonOptions('POST', {title: `AI歌手工坊 B 作品 ${state.projects.length + 1}`}));
    state.projects.unshift(data.project);
    await selectProject(data.project.id);
}

async function refreshTask(id) {
    try {
        const data = await api(`/tasks/${encodeURIComponent(id)}`);
        const index = state.tasks.findIndex(item => item.id === data.task.id);
        const changed = index < 0 || JSON.stringify(state.tasks[index]) !== JSON.stringify(data.task);
        if (index >= 0) state.tasks[index] = data.task; else state.tasks.unshift(data.task);
        if(changed) {
            if(singerPageActive()) { renderPerformances(); renderVideos(); renderContext(); }
            else state.renderDirty = true;
        }
    } catch (error) { toast(error.message); }
}

function updateVideoPreview() {
    const value = $('videoAudioSelect').value;
    const [taskId, trackIndex] = value.split(':');
    const task = state.tasks.find(item => item.id === taskId);
    $('videoAudioPreview').src = task ? trackAudioUrl(task, Number(trackIndex || 0)) : '';
}

function updateClipHint() {
    const start = Math.max(0, Number($('clipStart').value || 0));
    let end = Math.max(start + 1, Number($('clipEnd').value || 34));
    if (end - start > 34) end = start + 34;
    $('clipEnd').value = end;
    $('clipHint').textContent = `当前片段 ${(end - start).toFixed(1)} 秒，单次最长 34 秒。`;
}

function safeFileName(value) {
    return String(value || 'mureka-voice').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').slice(0, 60) || 'mureka-voice';
}

function exportSinger(singerId) {
    const singer = state.singers.find(item => item.id === singerId);
    if (!singer || singer.status !== 'ready' || !singer.vocal_id) return toast('只有可使用的固定音色才能导出');
    toast('音色包可调用该固定音色，请仅发送给已获声音授权的团队成员');
    const link = document.createElement('a');
    link.href = `${API}/singers/${encodeURIComponent(singerId)}/export`;
    link.download = `${safeFileName(singer.name)}.890voice`;
    document.body.appendChild(link);
    link.click();
    link.remove();
}

function resetVoiceImport() {
    state.voiceImportFile = null;
    $('singerImportFile').value = '';
    $('voiceImportAuthorized').checked = false;
    $('voiceImportName').textContent = '—';
    $('voiceImportProvider').textContent = 'Mureka';
    $('voiceImportTime').textContent = '—';
    $('voiceImportConfirmBtn').disabled = false;
}

function closeVoiceImport() {
    if ($('voiceImportDialog').open) $('voiceImportDialog').close();
    resetVoiceImport();
}

async function prepareVoiceImport(file) {
    if (!file) return;
    if (!String(file.name || '').toLowerCase().endsWith('.890voice')) return toast('请选择 .890voice 音色包');
    if (file.size > 64 * 1024) return toast('音色包不能超过 64KB');
    try {
        const data = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
        if (data?.schema !== '890.mureka-voice' || Number(data?.version) !== 1 || String(data?.provider || '').toLowerCase() !== 'mureka') throw new Error('音色包格式或版本不受支持');
        if (!String(data?.name || '').trim() || !String(data?.vocal_id || '').trim()) throw new Error('音色包缺少名称或 Vocal ID');
        state.voiceImportFile = file;
        $('voiceImportName').textContent = String(data.name).trim();
        $('voiceImportProvider').textContent = 'Mureka';
        const exportedAt = new Date(data.exported_at || '');
        $('voiceImportTime').textContent = Number.isNaN(exportedAt.getTime()) ? '无法识别' : exportedAt.toLocaleString('zh-CN', {hour12: false});
        $('voiceImportAuthorized').checked = false;
        if (!$('voiceImportDialog').open) $('voiceImportDialog').showModal();
        createIcons();
    } catch (error) {
        resetVoiceImport();
        toast(error.message || '音色包无法读取');
    }
}

function updateMediaRuntimeDialog(status) {
    const progress = Math.max(0, Math.min(100, Number(status?.progress || 0)));
    $('mediaRuntimeSize').textContent = `${Number(status?.download_mb || 67.5).toFixed(1)}MB`;
    $('mediaRuntimeProgressWrap').hidden = !state.mediaRuntimeInstalling && status?.install_state !== 'failed';
    $('mediaRuntimeProgress').value = progress;
    $('mediaRuntimePercent').textContent = `${progress}%`;
    $('mediaRuntimeMessage').textContent = status?.message || '正在准备下载';
    const failed = status?.install_state === 'failed';
    $('mediaRuntimeError').hidden = !failed;
    $('mediaRuntimeError').textContent = failed ? (status.message || '媒体组件安装失败，请重试') : '';
    $('mediaRuntimeInstallBtn').disabled = state.mediaRuntimeInstalling || status?.platform_supported === false;
    $('mediaRuntimeCancelBtn').disabled = state.mediaRuntimeInstalling;
    $('mediaRuntimeCloseBtn').disabled = state.mediaRuntimeInstalling;
    $('mediaRuntimeInstallBtn').querySelector('span').textContent = failed ? '重新下载' : '下载并继续';
}

function finishMediaRuntime(result) {
    clearTimeout(state.mediaRuntimeTimer);
    state.mediaRuntimeTimer = null;
    state.mediaRuntimeInstalling = false;
    if ($('mediaRuntimeDialog').open) $('mediaRuntimeDialog').close();
    const resolve = state.mediaRuntimeResolver;
    state.mediaRuntimeResolver = null;
    state.mediaRuntimePromise = null;
    if (resolve) resolve(result);
}

async function pollMediaRuntime() {
    try {
        const status = await api('/media-runtime');
        if(singerPageActive()) updateMediaRuntimeDialog(status);
        if (status.ready) return finishMediaRuntime(true);
        if (status.install_state === 'failed') {
            state.mediaRuntimeInstalling = false;
            updateMediaRuntimeDialog(status);
            return;
        }
        state.mediaRuntimeTimer = setTimeout(pollMediaRuntime, 500);
    } catch (error) {
        state.mediaRuntimeInstalling = false;
        updateMediaRuntimeDialog({install_state: 'failed', message: error.message});
    }
}

async function ensureMediaRuntime() {
    const epoch = state.generationEpoch;
    if (state.mediaRuntimePromise) return state.mediaRuntimePromise;
    const status = await api('/media-runtime');
    if(epoch !== state.generationEpoch) return false;
    if (status.ready) return true;
    updateMediaRuntimeDialog(status);
    if (!status.platform_supported) {
        updateMediaRuntimeDialog({...status, install_state: 'failed', message: '当前系统不支持自动安装，请手动安装 FFmpeg 与 FFprobe'});
    }
    if (!$('mediaRuntimeDialog').open) $('mediaRuntimeDialog').showModal();
    createIcons();
    state.mediaRuntimePromise = new Promise(resolve => { state.mediaRuntimeResolver = resolve; });
    return state.mediaRuntimePromise;
}

$('backToSkillMarket').addEventListener('click', async () => {
    if(window.parent !== window) {
        window.StudioSession?.navigate('skill-market');
        window.StudioSession?.flush().catch(error => toast(error.message));
        return;
    }
    if(window.parent === window && singerBusy()) return toast('请先等待当前任务完成');
    try { await window.StudioSession?.flush(); window.StudioSession?.navigate('skill-market'); }
    catch(error) { toast(error.message); }
});
$('musicApiState').addEventListener('click', openSettings);
$('avatarApiState').addEventListener('click', openSettings);
$('newProjectBtn').addEventListener('click', () => newProject().catch(error => toast(error.message)));
$('projectSelect').addEventListener('change', event => selectProject(event.target.value).catch(error => toast(error.message)));
$('projectTitle').addEventListener('input', scheduleProjectSave);
$('projectLyrics').addEventListener('input', () => { $('coverLyrics').value = $('projectLyrics').value; scheduleProjectSave(); });
$('coverLyrics').addEventListener('input', () => { $('projectLyrics').value = $('coverLyrics').value; scheduleProjectSave(); });
$('stylePrompt').addEventListener('input', scheduleProjectSave);
$('murekaModel').addEventListener('change', () => { scheduleProjectSave(); renderSummary(); });
$('coverSingerSelect').addEventListener('change', event => { saveProject({singer_id: event.target.value}); renderSummary(); });
$('coverReferenceSelect').addEventListener('change', event => { saveProject({reference_id: event.target.value}); renderSummary(); });
$('videoAudioSelect').addEventListener('change', updateVideoPreview);
$('clipStart').addEventListener('input', updateClipHint);
$('clipEnd').addEventListener('input', updateClipHint);
$('referenceStart').addEventListener('input', () => $('referenceEndHint').textContent = `结束时间：${(Number($('referenceStart').value || 0) + 30).toFixed(1)} 秒（固定 30 秒）`);
$('singerFile').addEventListener('change', () => setPreview($('singerFile'), $('singerAudioPreview'), $('singerFileName'), 'singerObjectUrl'));
$('referenceFile').addEventListener('change', () => setPreview($('referenceFile'), $('referenceAudioPreview'), $('referenceFileName'), 'referenceObjectUrl'));
document.querySelectorAll('[data-generation-mode]').forEach(button => button.addEventListener('click', async () => {
    const mode = button.dataset.generationMode;
    if (!state.project || mode === currentGenerationMode()) return;
    state.project.generation_mode = mode;
    renderGenerationMode();
    renderSummary();
    try { await saveProject({generation_mode: mode, style_prompt: $('stylePrompt').value}); }
    catch (error) { toast(error.message); }
}));
$('avatarImage').addEventListener('change', () => {
    const file = $('avatarImage').files?.[0];
    if (state.avatarObjectUrl) URL.revokeObjectURL(state.avatarObjectUrl);
    state.avatarObjectUrl = file ? URL.createObjectURL(file) : '';
    $('avatarFileName').textContent = file?.name || '尚未选择文件';
    $('avatarPreview').hidden = !file;
    $('avatarPreview').src = state.avatarObjectUrl;
});
$('importSingerBtn').addEventListener('click', () => $('singerImportFile').click());
$('singerImportFile').addEventListener('change', () => prepareVoiceImport($('singerImportFile').files?.[0]));
for (const eventName of ['dragenter', 'dragover']) {
    $('singerLibraryCard').addEventListener(eventName, event => {
        if (!event.dataTransfer?.types?.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        $('singerLibraryCard').classList.add('drag-active');
    });
}
for (const eventName of ['dragleave', 'drop']) {
    $('singerLibraryCard').addEventListener(eventName, event => {
        if (eventName === 'drop') event.preventDefault();
        $('singerLibraryCard').classList.remove('drag-active');
        if (eventName === 'drop') prepareVoiceImport(event.dataTransfer?.files?.[0]);
    });
}
$('voiceImportCloseBtn').addEventListener('click', closeVoiceImport);
$('voiceImportCancelBtn').addEventListener('click', closeVoiceImport);
$('voiceImportDialog').addEventListener('cancel', event => { event.preventDefault(); closeVoiceImport(); });
$('voiceImportConfirmBtn').addEventListener('click', async () => {
    const taskApi = singerTaskRequest();
    if (!state.voiceImportFile) return toast('请先选择 .890voice 音色包');
    if (!$('voiceImportAuthorized').checked) return toast('请先确认团队拥有该声音及音色的使用授权');
    const form = new FormData();
    form.append('file', state.voiceImportFile, state.voiceImportFile.name);
    form.append('authorized', 'true');
    $('voiceImportConfirmBtn').disabled = true;
    try {
        const data = await taskApi('/singers/import', {method: 'POST', body: form});
        await refreshResources();
        await saveProject({singer_id: data.singer.id}, false);
        closeVoiceImport();
        if (data.existing) toast('该固定音色已经导入，已为你选中');
        else if (data.needs_api_key) toast('音色已导入；生成前请配置创建该音色时使用的同一 Mureka 账号');
        else toast('团队固定音色导入成功');
    } catch (error) {
        $('voiceImportConfirmBtn').disabled = false;
        toast(error.message);
    }
});
$('mediaRuntimeCloseBtn').addEventListener('click', () => { if (!state.mediaRuntimeInstalling) finishMediaRuntime(false); });
$('mediaRuntimeCancelBtn').addEventListener('click', () => { if (!state.mediaRuntimeInstalling) finishMediaRuntime(false); });
$('mediaRuntimeDialog').addEventListener('cancel', event => {
    event.preventDefault();
    if (!state.mediaRuntimeInstalling) finishMediaRuntime(false);
});
$('mediaRuntimeInstallBtn').addEventListener('click', async () => {
    if (state.mediaRuntimeInstalling) return;
    state.mediaRuntimeInstalling = true;
    updateMediaRuntimeDialog({install_state: 'queued', progress: 1, message: '正在准备下载'});
    try {
        const status = await api('/media-runtime/install', {method: 'POST'});
        updateMediaRuntimeDialog(status);
        if (status.ready) return finishMediaRuntime(true);
        clearTimeout(state.mediaRuntimeTimer);
        state.mediaRuntimeTimer = setTimeout(pollMediaRuntime, 250);
    } catch (error) {
        state.mediaRuntimeInstalling = false;
        updateMediaRuntimeDialog({install_state: 'failed', message: error.message});
    }
});

document.querySelectorAll('[data-step]').forEach(button => button.addEventListener('click', () => switchStep(button.dataset.step)));
$('previousStepBtn').addEventListener('click', () => switchStep(state.step - 1));
$('nextStepBtn').addEventListener('click', () => switchStep(state.step + 1));

$('singerLibrary').addEventListener('click', async event => {
    const exportButton = event.target.closest('[data-export-singer]');
    if (exportButton) {
        event.stopPropagation();
        if (!exportButton.disabled) exportSinger(exportButton.dataset.exportSinger);
        return;
    }
    const deleteButton = event.target.closest('[data-delete-singer]');
    if (deleteButton) {
        event.stopPropagation();
        if (!confirm('删除这个 B 版歌手的本地记录？Mureka 远端音色不会被删除。')) return;
        try { await api(`/singers/${deleteButton.dataset.deleteSinger}`, {method: 'DELETE'}); await refreshResources(); state.project = (await api(`/projects/${state.project.id}`)).project; renderAll(); } catch (error) { toast(error.message); }
        return;
    }
    const card = event.target.closest('[data-select-singer]');
    if (!card) return;
    const singer = state.singers.find(item => item.id === card.dataset.selectSinger);
    if (singer?.status !== 'ready') return toast('该音色尚不可使用');
    await saveProject({singer_id: singer.id}, false);
});

$('referenceLibrary').addEventListener('click', async event => {
    const deleteButton = event.target.closest('[data-delete-reference]');
    if (deleteButton) {
        event.stopPropagation();
        if (!confirm('删除这条 B 版参考歌曲记录？')) return;
        try { await api(`/references/${deleteButton.dataset.deleteReference}`, {method: 'DELETE'}); await refreshResources(); state.project = (await api(`/projects/${state.project.id}`)).project; renderAll(); } catch (error) { toast(error.message); }
        return;
    }
    const card = event.target.closest('[data-select-reference]');
    if (!card) return;
    const reference = state.references.find(item => item.id === card.dataset.selectReference);
    if (reference?.status !== 'ready') return toast('该参考歌曲尚不可使用');
    await saveProject({reference_id: reference.id}, false);
});

$('createSingerBtn').addEventListener('click', async () => {
    const taskApi = singerTaskRequest();
    const file = $('singerFile').files?.[0];
    if (!file) return toast('请先选择声音参考');
    if (!$('voiceAuthorized').checked) return toast('请先确认声音授权');
    try {
        if (!await ensureMediaRuntime()) return;
    } catch (error) { return toast(error.message); }
    const form = new FormData();
    form.append('file', file); form.append('name', $('singerName').value || file.name.replace(/\.[^.]+$/, ''));
    form.append('authorized', 'true'); form.append('vocal_start_s', $('vocalStart').value || '0'); form.append('vocal_end_s', $('vocalEnd').value || '20'); form.append('isolate_voice', String($('isolateVoice').checked));
    loading(true, $('isolateVoice').checked ? '正在提取人声并克隆固定音色…' : '正在克隆固定音色…');
    try {
        const data = await taskApi('/singers', {method: 'POST', body: form});
        await refreshResources(); await loadTasks();
        await saveProject({singer_id: data.singer.id}, false);
        toast('Mureka 固定音色创建成功');
    } catch (error) { await refreshResources(); await loadTasks(); renderAll(); toast(error.message); }
    finally { loading(false); }
});

$('importReferenceBtn').addEventListener('click', async () => {
    const taskApi = singerTaskRequest();
    const file = $('referenceFile').files?.[0];
    if (!file) return toast('请先选择参考歌曲');
    if (!$('referenceAuthorized').checked) return toast('请先确认参考歌曲授权');
    const form = new FormData();
    form.append('file', file); form.append('name', $('referenceName').value || file.name.replace(/\.[^.]+$/, ''));
    form.append('authorized', 'true'); form.append('clip_start_s', $('referenceStart').value || '0');
    loading(true, '正在截取 30 秒并上传 Mureka…');
    try {
        const data = await taskApi('/references', {method: 'POST', body: form});
        await refreshResources(); await loadTasks();
        await saveProject({reference_id: data.reference.id}, false);
        toast('参考歌曲上传成功');
    } catch (error) { await refreshResources(); await loadTasks(); renderAll(); toast(error.message); }
    finally { loading(false); }
});

$('generateLyricsBtn').addEventListener('click', async () => {
    const taskApi = singerTaskRequest();
    const prompt = $('lyricsPrompt').value.trim();
    if (!prompt) return toast('请先填写歌词主题');
    loading(true, '正在通过 Mureka 生成歌词…');
    try {
        const data = await taskApi('/lyrics', jsonOptions('POST', {project_id: state.project.id, prompt}));
        $('projectLyrics').value = data.task.lyrics || '';
        $('coverLyrics').value = data.task.lyrics || '';
        state.tasks.unshift(data.task);
        await saveProject({lyrics: data.task.lyrics || ''}, false);
    } catch (error) { await loadTasks(); renderContext(); toast(error.message); }
    finally { loading(false); }
});

$('recognizeReferenceLyricsBtn').addEventListener('click', async () => {
    const taskApi = singerTaskRequest();
    const button = $('recognizeReferenceLyricsBtn');
    const reference = state.references.find(item => item.id === $('coverReferenceSelect').value);
    if (!reference || reference.status !== 'ready') return toast('请先选择可使用的参考歌曲');
    button.disabled = true;
    loading(true, '正在识别参考歌曲歌词…');
    try {
        const data = await taskApi(`/references/${encodeURIComponent(reference.id)}/recognize-lyrics`, {method: 'POST'});
        const lyrics = String(data.lyrics || '').trim();
        if (!lyrics) throw new Error('没有识别出歌词');
        $('projectLyrics').value = lyrics;
        $('coverLyrics').value = lyrics;
        await saveProject({lyrics}, false);
        toast('参考歌曲歌词已识别，请确认或修改后再生成');
    } catch (error) { toast(error.message); }
    finally { button.disabled = !state.health?.music_configured; loading(false); }
});

$('createCoverBtn').addEventListener('click', async () => {
    const taskApi = singerTaskRequest();
    const mode = currentGenerationMode();
    const singerId = $('coverSingerSelect').value;
    const referenceId = $('coverReferenceSelect').value;
    const lyrics = $('coverLyrics').value.trim();
    if (!referenceId) return toast('请选择可使用的参考歌曲');
    if (mode === 'fixed_voice' && !singerId) return toast('请选择可使用的固定音色');
    if (!lyrics) return toast('请填写演唱歌词');
    try {
        if (!await ensureMediaRuntime()) return;
    } catch (error) { return toast(error.message); }
    loading(true, '正在提交 1 首 Mureka 演唱任务…');
    try {
        const data = await taskApi('/performances', jsonOptions('POST', {
            project_id: state.project.id,
            singer_id: mode === 'fixed_voice' ? singerId : '',
            reference_id: referenceId,
            lyrics,
            model: $('murekaModel').value,
            generation_mode: mode,
            style_prompt: $('stylePrompt').value.trim(),
            label: mode === 'fixed_voice' ? 'Mureka 固定音色演唱' : 'Mureka 旋律优先演唱',
        }));
        state.tasks.unshift(data.task);
        state.project = (await taskApi(`/projects/${state.project.id}`)).project;
        renderAll();
        toast(data.task.status === 'reviewing' ? '任务正在审核中' : '演唱任务已提交；完成后自动生成与参考等长的主版本');
    } catch (error) { await loadTasks(); renderAll(); toast(error.message); }
    finally { loading(false); }
});

$('performanceResults').addEventListener('click', async event => {
    const taskApi = singerTaskRequest();
    const refresh = event.target.closest('[data-refresh-task]');
    if (refresh) return refreshTask(refresh.dataset.refreshTask);
    const retry = event.target.closest('[data-retry-task]');
    if (retry) {
        if (!confirm('手动重试会重新提交一个可能计费的 Mureka 任务，继续吗？')) return;
        loading(true, '正在手动重新提交 Mureka 任务…');
        try { const data = await taskApi(`/tasks/${retry.dataset.retryTask}/retry`, {method: 'POST'}); state.tasks.unshift(data.task); renderAll(); } catch (error) { toast(error.message); } finally { loading(false); }
        return;
    }
    const select = event.target.closest('[data-select-track]');
    if (select) { $('videoAudioSelect').value = select.dataset.selectTrack; updateVideoPreview(); switchStep(4); }
});

$('videoResults').addEventListener('click', event => {
    const refresh = event.target.closest('[data-refresh-task]');
    if (refresh) refreshTask(refresh.dataset.refreshTask);
});

$('taskList').addEventListener('click', async event => {
    const button = event.target.closest('[data-dismiss-task]');
    if (!button) return;
    try { const data = await api(`/tasks/${button.dataset.dismissTask}`, {method: 'DELETE'}); const index = state.tasks.findIndex(item => item.id === data.task.id); if (index >= 0) state.tasks[index] = data.task; renderAll(); } catch (error) { toast(error.message); }
});

$('createVideoBtn').addEventListener('click', async () => {
    const taskApi = singerTaskRequest();
    const selected = $('videoAudioSelect').value;
    const image = $('avatarImage').files?.[0];
    if (!selected) return toast('请选择已完成的演唱音轨');
    if (!image) return toast('请选择人物图片');
    if (!$('imageAuthorized').checked) return toast('请先确认人物图片和形象授权');
    const [taskId, trackIndex] = selected.split(':');
    loading(true, '正在缓存音轨并提交人物视频…');
    try {
        const cached = await taskApi(`/tasks/${taskId}/tracks/${trackIndex}/cache`);
        const form = new FormData();
        form.append('project_id', state.project.id); form.append('label', 'Mureka 人物演唱视频'); form.append('audio_url', cached.url);
        form.append('clip_start_s', $('clipStart').value || '0'); form.append('clip_end_s', $('clipEnd').value || '34'); form.append('image', image);
        const data = await taskApi('/avatar-tasks', {method: 'POST', body: form});
        state.tasks.unshift(data.task);
        await saveProject({selected_avatar_task_id: data.task.id, status: 'rendering'});
        renderAll(); toast('人物视频任务已提交');
    } catch (error) { await loadTasks(); renderAll(); toast(error.message); }
    finally { loading(false); }
});

async function poll() {
    if(state.upgradeInterrupted || state.pollInFlight || !state.project || (!singerPageActive() && !pendingSingerTasks().length)) return;
    state.pollInFlight = true;
    try { for(const task of pendingSingerTasks()) { if(state.upgradeInterrupted) break; await refreshTask(task.id); } }
    finally { state.pollInFlight = false; scheduleSingerPoll(); }
}

function singerPageActive() { return window.StudioSession ? StudioSession.isActive() : !document.hidden; }
function pendingSingerTasks() { return activeTasks().filter(item => !finalStatuses.has(item.status) && !['cancelled', 'canceled'].includes(item.status)); }
function singerBusy() { return state.initializing || state.pendingWrites.size > 0 || state.mediaRuntimeInstalling || Boolean(state.mediaRuntimePromise) || (!state.upgradeInterrupted && (state.working || state.pollInFlight || state.submissions > 0 || pendingSingerTasks().length > 0)); }
function scheduleSingerPoll() {
    clearTimeout(state.pollTimer); state.pollTimer = null;
    if(!state.upgradeInterrupted && (singerPageActive() || pendingSingerTasks().length)) state.pollTimer = setTimeout(() => poll().catch(error => toast(error.message)), 8000);
}

function interruptSingerTasks() {
    state.generationEpoch++;
    state.upgradeInterrupted = true;
    clearTimeout(state.pollTimer); state.pollTimer = null;
    for(const [controller,pending] of state.interruptRequests) { controller.abort(); state.pendingWrites.delete(pending); }
    state.interruptRequests.clear();
    for(const task of state.tasks) if(!finalStatuses.has(task.status) && !['cancelled','canceled'].includes(task.status)) {
        task.status = 'interrupted'; task.error = '已为升级中断，任务编号和已有素材已保留';
    }
    if(state.mediaRuntimePromise && !state.mediaRuntimeInstalling) finishMediaRuntime(false);
    if(!state.initializing) loading(false);
    renderAll();
}

async function refreshSingerHealth() {
    if(state.healthPromise) return state.healthPromise;
    state.healthPromise = api('/health').then(health => { state.health = health; state.healthDirty = false; })
        .catch(error => { state.health = null; throw error; }).finally(() => { state.healthPromise = null; if(singerPageActive()) updateServiceStates(); });
    return state.healthPromise;
}

async function saveSingerDraft() {
    if(state.initializing || !window.StudioSession) return;
    const form = await StudioSession.captureForm();
    const voiceImportFile = state.voiceImportFile ? await StudioSession.persistFile(state.voiceImportFile) : null;
    clearTimeout(state.saveTimer); state.saveTimer = null;
    await Promise.all([...state.pendingWrites]);
    const updates = {title:form.projectTitle?.value || '', lyrics:form.projectLyrics?.value || '', model:form.murekaModel?.value || 'mureka-9', generation_mode:currentGenerationMode(), style_prompt:form.stylePrompt?.value || '', current_step:state.step};
    if(state.project && Object.keys(updates).some(key => state.project[key] !== updates[key])) {
        if(await saveProject(updates) === false) throw new Error('作品保存失败，请重试后再升级');
    }
    await StudioSession.write({projectId:state.project?.id, step:state.step, form, voiceImportFile});
}

async function restoreSingerDraft(draft) {
    await StudioSession.restoreForm(draft.form);
    switchStep(draft.step || state.step, false);
    setPreview($('singerFile'), $('singerAudioPreview'), $('singerFileName'), 'singerObjectUrl');
    setPreview($('referenceFile'), $('referenceAudioPreview'), $('referenceFileName'), 'referenceObjectUrl');
    const avatar = $('avatarImage').files?.[0];
    if(avatar) { state.avatarObjectUrl = URL.createObjectURL(avatar); $('avatarPreview').src = state.avatarObjectUrl; $('avatarPreview').hidden = false; $('avatarFileName').textContent = avatar.name; }
    if(draft.voiceImportFile) {
        await prepareVoiceImport(await StudioSession.restoreFile(draft.voiceImportFile));
        $('voiceImportAuthorized').checked = Boolean(draft.form?.voiceImportAuthorized?.checked);
    }
    updateClipHint(); updateVideoPreview();
}

function singerVisibilityChanged() {
    scheduleSingerPoll();
    if(singerPageActive()) {
        if(state.renderDirty) { state.renderDirty = false; renderPerformances(); renderVideos(); renderContext(); }
        if(state.healthDirty) refreshSingerHealth().catch(error => toast(error.message));
        poll().catch(error => toast(error.message));
    }
}
function singerConfigChanged() { state.healthDirty = true; if(singerPageActive()) refreshSingerHealth().catch(error => toast(error.message)); }
window.addEventListener('studio-page-visibility', singerVisibilityChanged);
window.addEventListener('message', event => { if(event.origin === location.origin && event.source === window.parent && event.data?.type === 'providers-changed') singerConfigChanged(); });
try { const channel = new BroadcastChannel('studio-api'); channel.onmessage = event => { if(event.data?.type === 'providers-changed') singerConfigChanged(); }; } catch(_) {}
window.addEventListener('studio-draft-error', event => toast(event.detail));
window.StudioSession?.register({interrupt:interruptSingerTasks,isBusy:singerBusy, save:saveSingerDraft});

async function init() {
    createIcons(); updateClipHint();
    try {
        const [health, projects, singers, references] = await Promise.all([api('/health'), api('/projects'), api('/singers'), api('/references')]);
        state.health = health; state.projects = projects.projects || []; state.singers = singers.singers || []; state.references = references.references || [];
        updateServiceStates();
        const draft = await window.StudioSession?.read().catch(error => { toast(`草稿恢复失败：${error.message}`); return null; });
        if (!state.projects.length) await newProject(); else await selectProject(state.projects.find(item => item.id === draft?.projectId)?.id || state.projects[0].id);
        if(draft?.projectId === state.project?.id) await restoreSingerDraft(draft);
    } catch (error) {
        updateServiceStates(); toast(`B 版初始化失败：${error.message}`);
    } finally { state.initializing = false; scheduleSingerPoll(); }
}

window.addEventListener('beforeunload', () => {
    clearTimeout(state.mediaRuntimeTimer);
    clearTimeout(state.pollTimer);
    for (const key of ['singerObjectUrl', 'referenceObjectUrl', 'avatarObjectUrl']) if (state[key]) URL.revokeObjectURL(state[key]);
});

init();
