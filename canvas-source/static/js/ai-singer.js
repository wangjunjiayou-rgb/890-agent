(() => {
    const $ = id => document.getElementById(id);
    const els = {
        backToSkillMarket: $('backToSkillMarket'), projectSelect: $('projectSelect'), newProjectBtn: $('newProjectBtn'), projectTitle: $('projectTitle'), saveState: $('saveState'),
        workbenchApiState: $('workbenchApiState'), avatarApiState: $('avatarApiState'), stepRail: $('stepRail'), previousStepBtn: $('previousStepBtn'), nextStepBtn: $('nextStepBtn'),
        singerFile: $('singerFile'), singerFileName: $('singerFileName'), singerAudioPreview: $('singerAudioPreview'), singerName: $('singerName'), vocalStart: $('vocalStart'), vocalEnd: $('vocalEnd'), isolateVoice: $('isolateVoice'), voiceAuthorized: $('voiceAuthorized'), createSingerBtn: $('createSingerBtn'), singerLibrary: $('singerLibrary'),
        lyricsPrompt: $('lyricsPrompt'), lyricsModel: $('lyricsModel'), generateLyricsBtn: $('generateLyricsBtn'), projectLyrics: $('projectLyrics'), referenceFile: $('referenceFile'), referenceFileName: $('referenceFileName'), referenceAudioPreview: $('referenceAudioPreview'), referenceName: $('referenceName'), importReferenceBtn: $('importReferenceBtn'), referenceLibrary: $('referenceLibrary'),
        coverSingerSelect: $('coverSingerSelect'), coverReferenceSelect: $('coverReferenceSelect'), coverLyrics: $('coverLyrics'), audioWeightSlider: $('audioWeightSlider'), audioWeight: $('audioWeight'), creativitySlider: $('creativitySlider'), creativity: $('creativity'), styleWeightSlider: $('styleWeightSlider'), styleWeight: $('styleWeight'), coverSummary: $('coverSummary'), createCoverBtn: $('createCoverBtn'), performanceResults: $('performanceResults'),
        videoAudioSelect: $('videoAudioSelect'), videoAudioPreview: $('videoAudioPreview'), clipStart: $('clipStart'), clipEnd: $('clipEnd'), clipHint: $('clipHint'), avatarImage: $('avatarImage'), avatarFileName: $('avatarFileName'), avatarPreview: $('avatarPreview'), imageAuthorized: $('imageAuthorized'), createVideoBtn: $('createVideoBtn'), videoResults: $('videoResults'),
        projectProgress: $('projectProgress'), projectProgressBar: $('projectProgressBar'), projectSummary: $('projectSummary'), taskCount: $('taskCount'), taskList: $('taskList'), toast: $('toast'), loadingMask: $('loadingMask'), loadingText: $('loadingText')
    };

    const state = {
        projects: [], project: null, singers: [], references: [], tasks: [], health: {}, step: 1,
        singerFile: null, referenceFile: null, avatarFile: null, singerObjectUrl: '', referenceObjectUrl: '', advancing: new Set(), coverSubmitting: false, savingTimer: 0, pollTimer: 0,
        initializing:true, working:false, submissions:0, pendingWrites:new Set(), liveEnrollments:new Set(), pollInFlight:false, healthDirty:false, healthPromise:null, renderDirty:false,
        interruptRequests:new Map(), upgradeInterrupted:false, generationEpoch:0
    };
    const labels = { submitted: '已提交', pending: '生成中', completed: '已完成', failed: '失败', interrupted:'已中断', preparing: '准备中', ready: '可使用', draft: '待创建', creating: '创建中', importing: '导入中' };
    const escapeHtml = value => String(value ?? '').replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]));
    const statusLabel = value => labels[value] || value || '等待中';
    function friendlyError(value) {
        let text = String(value || '').trim();
        let code = '';
        try {
            const parsed = JSON.parse(text);
            code = String(parsed.code || parsed.error_code || parsed.type || '');
            text = String(parsed.message || parsed.detail || parsed.error || text);
        } catch (_) {
            const codeMatch = text.match(/["'](?:code|error_code|type)["']\s*:\s*["']([^"']+)["']/i);
            const messageMatch = text.match(/["'](?:message|detail|error)["']\s*:\s*["']([^"']+)["']/i);
            code = codeMatch?.[1] || '';
            text = messageMatch?.[1] || text;
        }
        const lowered = `${code} ${text}`.toLowerCase();
        if (/public figures?|minors?|audio copyright|content policy|copyright protected|copyrighted audio/.test(lowered)) return '素材可能涉及公众人物、未成年人或受版权保护录音，请使用原创或已获授权素材。';
        if (/provider account is temporarily restricted/.test(lowered)) return '音乐服务提供方账号暂时受限，请稍后重试；若持续出现，请联系智能体工作台 API 服务商。';
        if (/vox[_ -]?audio[_ -]?id/.test(lowered) && /invalid|not found|expired|missing/.test(lowered)) return '人声编号无效或已失效，请重新提取人声并建立歌手档案。';
        if (/persona/.test(lowered) && /invalid|not found|expired|missing/.test(lowered)) return '固定歌手音色无效或已失效，请重新建立歌手档案。';
        if (/voices_sound_different/.test(lowered)) return '检测到音频中的人声前后不一致，请使用同一个人连续录制的 20–30 秒单人演唱。';
        if (/invalid.*audio|audio.*invalid|unsupported.*audio|decode.*audio/.test(lowered)) return '音频无法识别，请确认文件完整且格式受支持后重新上传。';
        if (/[\u4e00-\u9fff]/.test(text)) return text.replace(/APIMart|Suno/gi, '音乐服务');
        const safeCode = code.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 48);
        return safeCode ? `音乐服务请求失败（错误码：${safeCode}）` : '音乐服务请求失败';
    }

    async function api(url, options = {}) {
        const method = (options.method || 'GET').toUpperCase();
        if(method === 'POST' && window.StudioSession?.isPreparing()) throw new Error('正在保存并升级，请稍后再提交任务');
        const controller = (method === 'POST' && !url.endsWith('/projects')) || /\/tasks\/|\/cache(?:\?|$)/.test(url) ? new AbortController() : null;
        if(method === 'POST' && controller) state.upgradeInterrupted = false;
        const pending = (async () => {
            const response = await fetch(url, {...options,...(controller ? {signal:controller.signal} : {})});
            let data = {};
            try { data = await response.json(); } catch (_) {}
            if(controller?.signal.aborted) throw Object.assign(new Error('已为升级中断，已有结果已保留'),{name:'AbortError'});
            if (!response.ok) throw new Error(data.detail || data.message || `请求失败（${response.status}）`);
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
        return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
    }

    function toast(message) {
        els.toast.textContent = message;
        els.toast.hidden = false;
        clearTimeout(toast.timer);
        toast.timer = setTimeout(() => { els.toast.hidden = true; }, 4200);
    }

    function loading(show, text = '正在处理…') {
        state.working = show;
        els.loadingText.textContent = text;
        els.loadingMask.hidden = !show;
        if(!show && !state.initializing) { schedulePoll(); window.StudioSession?.schedule(); }
    }

    function setSaveState(saving = false) {
        els.saveState.classList.toggle('saving', saving);
        els.saveState.querySelector('span').textContent = saving ? '保存中' : '已保存';
        window.lucide?.createIcons();
    }

    function openApiSettings(anchor) {
        window.StudioSession?.navigate('api-settings', anchor);
    }

    async function openSkillMarket() {
        if(window.parent !== window) {
            window.StudioSession?.navigate('skill-market');
            window.StudioSession?.flush().catch(error => toast(error.message));
            return;
        }
        if(window.parent === window && singerBusy()) return toast('请先等待当前任务完成');
        try { await window.StudioSession?.flush(); window.StudioSession?.navigate('skill-market'); }
        catch(error) { toast(error.message); }
    }

    async function uploadFile(file, kind = 'audio') {
        const form = new FormData();
        form.append('file', file);
        form.append('kind', kind);
        return api('/api/ai-singer/uploads', { method: 'POST', body: form });
    }

    function setUploadPreview(file, audio, stateKey) {
        const oldUrl = state[stateKey];
        if (oldUrl) URL.revokeObjectURL(oldUrl);
        state[stateKey] = '';
        audio.pause();
        audio.removeAttribute('src');
        audio.hidden = true;
        if (!file) return;
        const url = URL.createObjectURL(file);
        state[stateKey] = url;
        audio.src = url;
        audio.hidden = false;
        audio.load();
    }

    function clampWeight(value, fallback) {
        const number = Number(value);
        return Number.isFinite(number) ? Math.min(1, Math.max(0, number)) : fallback;
    }

    function bindWeightControl(slider, numberInput, fallback) {
        const syncFromSlider = () => { numberInput.value = clampWeight(slider.value, fallback).toFixed(2); };
        const syncFromNumber = () => {
            const value = clampWeight(numberInput.value, fallback);
            numberInput.value = value.toFixed(2);
            slider.value = String(value);
        };
        slider.addEventListener('input', syncFromSlider);
        numberInput.addEventListener('change', syncFromNumber);
        numberInput.addEventListener('blur', syncFromNumber);
    }

    async function saveProject(changes, quiet = false) {
        if (!state.project) return;
        if (!quiet) setSaveState(true);
        try {
            const { project } = await api(`/api/ai-singer/projects/${state.project.id}`, jsonOptions('PUT', changes));
            state.project = project;
            const index = state.projects.findIndex(item => item.id === project.id);
            if (index >= 0) state.projects[index] = project;
            render(false);
            if (!quiet) setSaveState(false);
        } catch(error) {
            els.saveState.classList.remove('saving');
            els.saveState.querySelector('span').textContent = '保存失败';
            throw error;
        }
    }

    function currentSinger() { return state.singers.find(item => item.id === state.project?.singer_id); }
    function currentReference() { return state.references.find(item => item.id === state.project?.reference_id); }
    function projectTasks(operation = '') { return state.tasks.filter(item => item.project_id === state.project?.id && (!operation || item.operation === operation)); }
    function completedPerformanceTracks() {
        return projectTasks('cover').filter(task => task.status === 'completed').flatMap(task => (task.tracks || []).filter(track => track.audio_url).map((track, index) => ({ ...track, task, index })));
    }

    const generatedAudioUrl = (taskId, trackIndex) => `/api/ai-singer/tasks/${encodeURIComponent(taskId)}/tracks/${trackIndex}/audio`;

    function setAudioSource(audio, source) {
        const next = source || '';
        if (audio.dataset.audioSource === next) return;
        audio.pause();
        audio.dataset.audioSource = next;
        if (next) audio.src = next; else audio.removeAttribute('src');
        audio.load();
    }

    function audioErrorMarkup() {
        return '<div class="audio-error" hidden><span>音频加载失败，请重试</span><button type="button" data-reload-audio>重新加载</button></div>';
    }

    function htmlNode(markup) {
        const template = document.createElement('template');
        template.innerHTML = markup.trim();
        return template.content.firstElementChild;
    }

    function syncKeyedCards(container, entries, keyOf, createCard, updateCard) {
        Array.from(container.children).filter(node => !node.dataset.renderKey).forEach(node => node.remove());
        const existing = new Map(Array.from(container.children).filter(node => node.dataset.renderKey).map(node => [node.dataset.renderKey, node]));
        const ordered = [];
        entries.forEach(entry => {
            const key = keyOf(entry);
            const node = existing.get(key) || createCard(entry);
            node.dataset.renderKey = key;
            updateCard(node, entry);
            existing.delete(key);
            ordered.push(node);
        });
        existing.forEach(node => node.remove());
        ordered.forEach((node, index) => {
            const current = container.children[index];
            if (current !== node) container.insertBefore(node, current || null);
        });
    }

    function canEnterStep(step, notify = false) {
        let message = '';
        if (step >= 2 && currentSinger()?.status !== 'ready') message = '请先选择或创建一个可使用的固定歌手';
        else if (step >= 3 && currentReference()?.status !== 'ready') message = '请先导入并选择一首参考歌曲';
        else if (step >= 4 && !completedPerformanceTracks().length) message = '请先生成至少一个演唱版本';
        if (message && notify) toast(message);
        return !message;
    }

    function setStep(step, save = true) {
        step = Math.max(1, Math.min(4, Number(step) || 1));
        if (!canEnterStep(step, true)) return;
        state.step = step;
        if (save && state.project?.current_step !== step) saveProject({ current_step: step }, true).catch(error => toast(error.message));
        renderStep();
    }

    function renderStep() {
        document.querySelectorAll('[data-step-panel]').forEach(panel => panel.classList.toggle('active', Number(panel.dataset.stepPanel) === state.step));
        els.stepRail.querySelectorAll('[data-step]').forEach(button => {
            const step = Number(button.dataset.step);
            button.classList.toggle('active', step === state.step);
            button.classList.toggle('complete', canEnterStep(step + 1));
        });
        els.previousStepBtn.style.visibility = state.step === 1 ? 'hidden' : 'visible';
        els.nextStepBtn.style.visibility = state.step === 4 ? 'hidden' : 'visible';
        window.lucide?.createIcons();
    }

    function renderProjects() {
        els.projectSelect.innerHTML = state.projects.map(item => `<option value="${escapeHtml(item.id)}" ${item.id === state.project?.id ? 'selected' : ''}>${escapeHtml(item.title)}</option>`).join('');
        els.projectTitle.value = state.project?.title || '';
    }

    function renderHealth() {
        const set = (el, ready, readyText, missingText) => {
            el.classList.toggle('ready', ready); el.classList.toggle('missing', !ready);
            el.querySelector('span').textContent = ready ? readyText : missingText;
        };
        set(els.workbenchApiState, state.health.workbench_api_configured, '音乐 API 已配置', '音乐 API 未配置');
        set(els.avatarApiState, state.health.avatar_configured, '视频 API 已配置', '视频 API 未配置');
        for(const button of [els.createSingerBtn, els.importReferenceBtn, els.generateLyricsBtn]) button.disabled = !state.health.workbench_api_configured;
        els.createVideoBtn.disabled = !state.health.avatar_configured;
    }

    function renderSingerLibrary() {
        if (!state.singers.length) {
            els.singerLibrary.innerHTML = '<div class="resource-empty">还没有歌手档案<br>在左侧上传授权声音参考后创建</div>';
            return;
        }
        syncKeyedCards(els.singerLibrary, state.singers, item => `singer:${item.id}`, item => htmlNode(`<div class="resource-item" data-singer-id="${escapeHtml(item.id)}">
            <span class="resource-mark"><i data-lucide="mic-vocal"></i></span><span class="resource-copy"><strong></strong><span></span></span>
            <span class="resource-status"></span><button type="button" title="选择歌手" data-select-singer><i data-lucide="arrow-right"></i></button><button class="delete-singer" type="button" title="删除歌手" data-delete-singer="${escapeHtml(item.id)}"><i data-lucide="trash-2"></i></button>
            <audio class="resource-audio" controls preload="metadata" aria-label="" data-resource-audio data-studio-audio></audio>${audioErrorMarkup()}
        </div>`), (node, item) => {
            node.classList.toggle('selected', item.id === state.project?.singer_id);
            node.querySelector('.resource-copy strong').textContent = item.name;
            node.querySelector('.resource-copy span').textContent = item.error ? friendlyError(item.error) : item.status === 'ready' ? '固定歌手已就绪' : `正在${item.enrollment_stage || '准备建档'}`;
            const status = node.querySelector('.resource-status');
            status.textContent = statusLabel(item.status); status.className = `resource-status ${item.status === 'ready' ? 'ready' : item.status === 'failed' ? 'failed' : ''}`;
            const audio = node.querySelector('audio'); audio.setAttribute('aria-label', `试听歌手 ${item.name}`); setAudioSource(audio, item.source_url);
        });
    }

    function renderReferenceLibrary() {
        if (!state.references.length) {
            els.referenceLibrary.innerHTML = '<div class="resource-empty">还没有参考歌曲<br>上传后会保存到资源库</div>';
            return;
        }
        syncKeyedCards(els.referenceLibrary, state.references, item => `reference:${item.id}`, item => htmlNode(`<div class="resource-item" data-reference-id="${escapeHtml(item.id)}">
            <span class="resource-mark"><i data-lucide="music"></i></span><span class="resource-copy"><strong></strong><span></span></span>
            <span class="resource-status"></span><button type="button" title="选择参考歌曲" data-select-reference><i data-lucide="arrow-right"></i></button>
            <audio class="resource-audio" controls preload="metadata" aria-label="" data-resource-audio data-studio-audio></audio>${audioErrorMarkup()}
        </div>`), (node, item) => {
            node.classList.toggle('selected', item.id === state.project?.reference_id);
            node.querySelector('.resource-copy strong').textContent = item.name;
            node.querySelector('.resource-copy span').textContent = item.error ? friendlyError(item.error) : item.status === 'ready' ? '参考歌曲已就绪' : '正在导入音乐服务';
            const status = node.querySelector('.resource-status');
            status.textContent = statusLabel(item.status); status.className = `resource-status ${item.status === 'ready' ? 'ready' : item.status === 'failed' ? 'failed' : ''}`;
            const audio = node.querySelector('audio'); audio.setAttribute('aria-label', `试听歌曲 ${item.name}`); setAudioSource(audio, item.source_url);
        });
    }

    function renderCoverControls() {
        const readySingers = state.singers.filter(item => item.status === 'ready');
        const readyReferences = state.references.filter(item => item.status === 'ready');
        els.coverSingerSelect.innerHTML = `<option value="">选择固定歌手</option>${readySingers.map(item => `<option value="${escapeHtml(item.id)}" ${item.id === state.project?.singer_id ? 'selected' : ''}>${escapeHtml(item.name)}</option>`).join('')}`;
        els.coverReferenceSelect.innerHTML = `<option value="">选择参考歌曲</option>${readyReferences.map(item => `<option value="${escapeHtml(item.id)}" ${item.id === state.project?.reference_id ? 'selected' : ''}>${escapeHtml(item.name)}</option>`).join('')}`;
        const singer = state.singers.find(item => item.id === els.coverSingerSelect.value);
        const reference = state.references.find(item => item.id === els.coverReferenceSelect.value);
        els.coverSummary.textContent = singer && reference ? `${singer.name} · ${reference.name}` : '请选择歌手和参考歌曲';
        const canSubmit = Boolean(state.health.workbench_api_configured && singer?.persona_id && reference?.task_id) && !state.coverSubmitting;
        els.createCoverBtn.disabled = !canSubmit;
        els.createCoverBtn.setAttribute('aria-busy', state.coverSubmitting ? 'true' : 'false');
        els.createCoverBtn.querySelector('span').textContent = state.coverSubmitting ? '正在提交…' : '生成演唱';
        if (document.activeElement !== els.coverLyrics) els.coverLyrics.value = state.project?.lyrics || '';
        if (document.activeElement !== els.projectLyrics) els.projectLyrics.value = state.project?.lyrics || '';
    }

    function renderPerformanceResults() {
        const tasks = projectTasks('cover');
        if (!tasks.length) { els.performanceResults.innerHTML = '<div class="resource-empty">还没有演唱版本<br>确认歌手、歌曲和歌词后开始生成</div>'; return; }
        const cards = [];
        tasks.forEach(task => {
            if (task.status !== 'completed' || !(task.tracks || []).length) {
                cards.push({ kind: 'task', task });
                return;
            }
            task.tracks.forEach((track, index) => cards.push({ kind: 'track', task, track, index }));
        });
        syncKeyedCards(els.performanceResults, cards, item => item.kind === 'track' ? `track:${item.task.id}:${item.index}` : `task:${item.task.id}`, item => item.kind === 'track'
            ? htmlNode(`<article class="result-card"><header><strong></strong><span></span></header><audio controls preload="metadata" data-generated-audio data-studio-audio></audio>${audioErrorMarkup()}<footer><button type="button" data-select-track="${escapeHtml(item.task.id)}:${item.index}"></button></footer></article>`)
            : htmlNode('<article class="result-card"><header><strong></strong><span></span></header><div class="task-progress"><span></span></div></article>'), (node, item) => {
            if (item.kind === 'task') {
                node.querySelector('strong').textContent = item.task.label;
                node.querySelector('header span').textContent = `${statusLabel(item.task.status)} ${item.task.progress || 0}%`;
                const oldError = node.querySelector('.task-error'); const oldProgress = node.querySelector('.task-progress');
                if (item.task.error) {
                    if (!oldError) { oldProgress?.remove(); node.insertAdjacentHTML('beforeend', '<div class="task-error"></div>'); }
                    node.querySelector('.task-error').textContent = friendlyError(item.task.error);
                } else {
                    oldError?.remove();
                    if (!oldProgress) node.insertAdjacentHTML('beforeend', '<div class="task-progress"><span></span></div>');
                    node.querySelector('.task-progress span').style.width = `${item.task.progress || 0}%`;
                }
                return;
            }
            const selectedId = `${item.task.id}:${item.index}`; const selected = state.project?.selected_performance_task_id === selectedId;
            node.classList.toggle('selected', selected);
            node.querySelector('strong').textContent = item.track.title || `${item.task.label} ${item.index + 1}`;
            node.querySelector('header span').textContent = item.track.duration ? `${item.track.duration} 秒` : '已完成';
            const audio = node.querySelector('audio'); audio.setAttribute('aria-label', `试听演唱版本 ${item.index + 1}`); setAudioSource(audio, generatedAudioUrl(item.task.id, item.index));
            const button = node.querySelector('[data-select-track]'); button.dataset.selectTrack = selectedId; button.textContent = selected ? '正式版本' : '选为正式版本';
        });
    }

    function renderVideoControls() {
        const tracks = completedPerformanceTracks();
        const selected = tracks.find(item => `${item.task.id}:${item.index}` === state.project?.selected_performance_task_id) || tracks[0];
        els.videoAudioSelect.innerHTML = tracks.length ? tracks.map(item => `<option value="${escapeHtml(item.task.id)}:${item.index}" ${item === selected ? 'selected' : ''}>${escapeHtml(item.title || `${item.task.label} ${item.index + 1}`)}</option>`).join('') : '<option value="">暂无可用演唱版本</option>';
        setAudioSource(els.videoAudioPreview, selected ? generatedAudioUrl(selected.task.id, selected.index) : '');
        updateClipHint();
    }

    function renderVideoResults() {
        const tasks = projectTasks('avatar');
        if (!tasks.length) { els.videoResults.innerHTML = '<div class="resource-empty">还没有视频结果<br>选择人物图片和演唱音频后开始制作</div>'; return; }
        syncKeyedCards(els.videoResults, tasks, task => `avatar:${task.id}:${task.status === 'completed' && (task.local_video_url || task.video_url) ? 'result' : 'task'}`, task => task.status === 'completed' && (task.local_video_url || task.video_url)
            ? htmlNode(`<article class="result-card"><header><strong></strong><span></span></header><video controls preload="metadata"></video><footer><a href="/api/ai-singer/artifacts/${escapeHtml(task.id)}" target="_blank" rel="noreferrer">下载成片</a></footer></article>`)
            : htmlNode('<article class="result-card"><header><strong></strong><span></span></header><div class="task-progress"><span></span></div></article>'), (node, task) => {
            node.classList.toggle('selected', state.project?.selected_avatar_task_id === task.id);
            node.querySelector('strong').textContent = task.label;
            node.querySelector('header span').textContent = `${statusLabel(task.status)} ${task.progress || 0}%`;
            const video = node.querySelector('video');
            if (video) { setAudioSource(video, task.local_video_url || task.video_url); return; }
            const oldError = node.querySelector('.task-error'); const oldProgress = node.querySelector('.task-progress');
            if (task.error) {
                if (!oldError) { oldProgress?.remove(); node.insertAdjacentHTML('beforeend', '<div class="task-error"></div>'); }
                node.querySelector('.task-error').textContent = friendlyError(task.error);
            } else {
                oldError?.remove();
                if (!oldProgress) node.insertAdjacentHTML('beforeend', '<div class="task-progress"><span></span></div>');
                node.querySelector('.task-progress span').style.width = `${task.progress || 0}%`;
            }
        });
    }

    function renderContext() {
        const singer = currentSinger(); const reference = currentReference(); const tracks = completedPerformanceTracks(); const videos = projectTasks('avatar').filter(item => item.status === 'completed');
        let completed = 0;
        if (singer?.status === 'ready') completed = 1;
        if (reference?.status === 'ready') completed = 2;
        if (tracks.length) completed = 3;
        if (videos.length) completed = 4;
        const progress = Math.max(25, completed * 25);
        els.projectProgress.textContent = `${progress}%`; els.projectProgressBar.style.width = `${progress}%`;
        els.projectSummary.innerHTML = [
            ['mic-vocal', '固定歌手', singer?.name || '未选择'], ['music', '参考歌曲', reference?.name || '未选择'], ['notebook-pen', '歌词', state.project?.lyrics ? '已准备' : '未准备'], ['clapperboard', '最终产物', videos.length ? `${videos.length} 个视频` : tracks.length ? `${tracks.length} 个演唱版本` : '未生成']
        ].map(([icon, title, value]) => `<div class="summary-row"><i data-lucide="${icon}"></i><div><strong>${escapeHtml(title)}</strong><span>${escapeHtml(value)}</span></div></div>`).join('');
        const tasks = state.tasks.filter(item => !item.dismissed && item.project_id === state.project?.id && (state.step === 1 ? ['upload', 'vox', 'personaSource', 'persona'].includes(item.operation) : state.step === 2 ? ['lyrics', 'upload'].includes(item.operation) : state.step === 3 ? item.operation === 'cover' : item.operation === 'avatar'));
        els.taskCount.textContent = `${tasks.length} 个`;
        els.taskList.innerHTML = tasks.length ? tasks.map(task => `<article class="task-card"><header><span><i data-lucide="${task.kind === 'avatar' ? 'video' : 'audio-lines'}"></i></span><div><strong>${escapeHtml(task.label)}</strong><small>${escapeHtml(statusLabel(task.status))} · ${task.progress || 0}%</small></div>${['completed', 'failed'].includes(task.status) ? `<button class="task-dismiss" type="button" title="从任务历史移除" aria-label="从任务历史移除" data-dismiss-task="${escapeHtml(task.id)}"><i data-lucide="trash-2"></i></button>` : ''}</header><div class="task-progress"><span style="width:${task.progress || 0}%"></span></div>${task.error ? `<div class="task-error">${escapeHtml(friendlyError(task.error))}</div><button class="task-retry" type="button" data-retry-task="${escapeHtml(task.id)}"><i data-lucide="rotate-ccw"></i><span>重试任务</span></button>` : ''}</article>`).join('') : '<div class="task-empty">当前步骤还没有任务<br>提交后可在这里查看状态</div>';
    }

    function render(full = true) {
        if(window.StudioSession && !StudioSession.isActive()) { state.renderDirty = true; return; }
        state.renderDirty = false;
        if (!state.project) return;
        if (full) renderProjects();
        renderHealth(); renderSingerLibrary(); renderReferenceLibrary(); renderCoverControls(); renderPerformanceResults(); renderVideoControls(); renderVideoResults(); renderContext(); renderStep();
        els.taskList.querySelectorAll('[data-retry-task]').forEach(retry => {
            retry.querySelector('span').textContent = '重新提交（可能计费）';
            const query = document.createElement('button'); query.type = 'button'; query.className = 'task-retry'; query.textContent = '查询状态';
            query.addEventListener('click', async () => {
                query.disabled = true;
                try { await querySingerTask(retry.dataset.retryTask); }
                catch(error) { toast(error.message); }
                finally { query.disabled = false; }
            });
            retry.before(query);
        });
        if(state.step === 1) for(const singer of state.singers.filter(item => item.status === 'creating' && !state.liveEnrollments.has(item.id))) {
            const task = state.tasks.find(item => item.id === singer.enrollment_task_id && item.status === 'completed');
            if(!task) continue;
            const button = document.createElement('button'); button.type = 'button'; button.className = 'task-retry';
            button.textContent = `继续建档 · ${singer.name}（可能计费）`;
            button.addEventListener('click', async () => {
                if(!window.confirm('继续建档将提交后续步骤，可能计费。确定继续吗？')) return;
                state.liveEnrollments.add(singer.id); await advanceSinger(singer, task); schedulePoll();
            });
            els.taskList.appendChild(button);
        }
        window.lucide?.createIcons();
    }

    async function createProject() {
        if(state.project && !state.initializing) { try { await saveSingerDraft(); } catch(error) { return toast(error.message); } }
        loading(true, '正在创建作品…');
        try {
            const { project } = await api('/api/ai-singer/projects', jsonOptions('POST', { title: `AI歌手作品 ${state.projects.length + 1}` }));
            state.projects.unshift(project); state.project = project; state.tasks = []; state.step = 1; render();
        } catch (error) { toast(error.message); } finally { loading(false); }
    }

    async function loadProject(projectId) {
        if(state.project && state.project.id !== projectId && !state.initializing) await saveSingerDraft();
        const [{ project }, taskData] = await Promise.all([api(`/api/ai-singer/projects/${projectId}`), api(`/api/ai-singer/tasks?project_id=${encodeURIComponent(projectId)}`)]);
        state.project = project; state.tasks = taskData.tasks || []; state.step = project.current_step || 1;
        if (!canEnterStep(state.step)) state.step = currentSinger()?.status === 'ready' ? currentReference()?.status === 'ready' ? completedPerformanceTracks().length ? 4 : 3 : 2 : 1;
        render();
    }

    async function initialize() {
        loading(true, '正在恢复作品…');
        try {
            const [health, projectData, singerData, referenceData] = await Promise.all([api('/api/ai-singer/health'), api('/api/ai-singer/projects'), api('/api/ai-singer/singers'), api('/api/ai-singer/references')]);
            state.health = health; state.projects = projectData.projects || []; state.singers = singerData.singers || []; state.references = referenceData.references || [];
            const draft = await window.StudioSession?.read().catch(error => { toast(`草稿恢复失败：${error.message}`); return null; });
            if (!state.projects.length) await createProject(); else await loadProject(state.projects.find(item => item.id === draft?.projectId)?.id || state.projects[0].id);
            if(draft?.projectId === state.project?.id) await restoreSingerDraft(draft);
            schedulePoll();
        } catch (error) { state.health = {}; renderHealth(); toast(error.message); } finally { state.initializing = false; loading(false); }
    }

    async function createSinger() {
        const taskApi = singerTaskRequest();
        if (!state.singerFile) return toast('请先选择声音参考文件');
        if (!els.voiceAuthorized.checked) return toast('请先确认声音授权');
        loading(true, '正在创建歌手档案…');
        try {
            const uploaded = await uploadFile(state.singerFile, 'audio');
            const { singer } = await taskApi('/api/ai-singer/singers', jsonOptions('POST', { name: els.singerName.value.trim() || state.singerFile.name.replace(/\.[^.]+$/, ''), source_url: uploaded.url, source_filename: uploaded.filename, authorized: true, vocal_start_s: Number(els.vocalStart.value), vocal_end_s: Number(els.vocalEnd.value), isolate_voice: true }));
            state.liveEnrollments.add(singer.id);
            const { task } = await taskApi('/api/ai-singer/performances', jsonOptions('POST', { project_id: state.project.id, operation: 'upload', label: `导入声音 · ${singer.name}`, singer_id: singer.id, payload: { audioFilePath: uploaded.url } }));
            const { singer: updated } = await taskApi(`/api/ai-singer/singers/${singer.id}`, jsonOptions('PUT', { status: 'creating', enrollment_stage: 'importing', enrollment_task_id: task.id, source_task_id: task.id }));
            state.singers.unshift(updated); state.tasks.unshift(task); await saveProject({ singer_id: singer.id, current_step: 1 }, true); render(); toast('歌手档案已开始创建');
        } catch (error) { toast(error.message); } finally { loading(false); }
    }

    async function importReference() {
        const taskApi = singerTaskRequest();
        if (!state.referenceFile) return toast('请先选择参考歌曲');
        loading(true, '正在导入参考歌曲…');
        try {
            const uploaded = await uploadFile(state.referenceFile, 'audio');
            const { reference } = await taskApi('/api/ai-singer/references', jsonOptions('POST', { name: els.referenceName.value.trim() || state.referenceFile.name.replace(/\.[^.]+$/, ''), source_url: uploaded.url, source_filename: uploaded.filename }));
            const { task } = await taskApi('/api/ai-singer/performances', jsonOptions('POST', { project_id: state.project.id, operation: 'upload', label: `导入歌曲 · ${reference.name}`, reference_id: reference.id, payload: { audioFilePath: uploaded.url } }));
            const { reference: updated } = await taskApi(`/api/ai-singer/references/${reference.id}`, jsonOptions('PUT', { status: 'importing', task_id: task.id }));
            state.references.unshift(updated); state.tasks.unshift(task); await saveProject({ reference_id: reference.id }, true); render(); toast('参考歌曲已开始导入');
        } catch (error) { toast(error.message); } finally { loading(false); }
    }

    async function deleteSinger(singerId) {
        const singer = state.singers.find(item => item.id === singerId);
        if (!singer || !window.confirm(`确定删除歌手「${singer.name}」？`)) return;
        loading(true, '正在删除歌手…');
        try {
            await api(`/api/ai-singer/singers/${encodeURIComponent(singerId)}`, { method: 'DELETE' });
            state.singers = state.singers.filter(item => item.id !== singerId);
            state.tasks = state.tasks.filter(task => task.singer_id !== singerId || task.operation === 'cover');
            if (state.project?.singer_id === singerId) {
                state.project = { ...state.project, singer_id: '' };
                const index = state.projects.findIndex(item => item.id === state.project.id);
                if (index >= 0) state.projects[index] = state.project;
            }
            render(); toast(`已删除歌手「${singer.name}」`);
        } catch (error) { toast(error.message); } finally { loading(false); }
    }

    async function generateLyrics() {
        const taskApi = singerTaskRequest();
        const prompt = els.lyricsPrompt.value.trim(); if (!prompt) return toast('请输入歌词创作主题');
        loading(true, '正在提交歌词任务…');
        try { const { task } = await taskApi('/api/ai-singer/lyrics', jsonOptions('POST', { project_id: state.project.id, prompt, lyrics_model: els.lyricsModel.value })); state.tasks.unshift(task); render(); toast('歌词任务已提交'); }
        catch (error) { toast(error.message); } finally { loading(false); }
    }

    async function createCover() {
        const taskApi = singerTaskRequest();
        const singer = state.singers.find(item => item.id === els.coverSingerSelect.value); const reference = state.references.find(item => item.id === els.coverReferenceSelect.value);
        if (!singer?.persona_id) return toast('请选择已就绪的固定歌手'); if (!reference?.task_id) return toast('请选择已就绪的参考歌曲');
        const sourceTask = state.tasks.find(item => item.id === reference.task_id); if (!sourceTask?.upstream_task_id) return toast('参考歌曲还没有可用的上游任务');
        if (state.coverSubmitting) return;
        state.coverSubmitting = true; renderCoverControls();
        loading(true, '正在提交演唱任务…');
        try {
            const { task } = await taskApi('/api/ai-singer/performances', jsonOptions('POST', { project_id: state.project.id, operation: 'cover', label: `${singer.name} · ${reference.name}`, singer_id: singer.id, reference_id: reference.id, payload: { task_id: sourceTask.upstream_task_id, audio_index: 1, persona_id: singer.persona_id, prompt: els.coverLyrics.value.trim(), title: state.project.title, audio_weight: clampWeight(els.audioWeight.value, 0.85), weirdness_constraint: clampWeight(els.creativity.value, 0.15), style_weight: clampWeight(els.styleWeight.value, 0.5), custom: true, version: 'v5.5' } }));
            state.tasks.unshift(task); await saveProject({ singer_id: singer.id, reference_id: reference.id, lyrics: els.coverLyrics.value.trim(), current_step: 3 }, true); render(); toast('演唱任务已提交');
        } catch (error) { toast(error.message); } finally { state.coverSubmitting = false; renderCoverControls(); loading(false); }
    }

    function selectedVideoTrack() {
        const value = els.videoAudioSelect.value; const tracks = completedPerformanceTracks(); return tracks.find(item => `${item.task.id}:${item.index}` === value);
    }

    async function createVideo() {
        const taskApi = singerTaskRequest();
        const track = selectedVideoTrack(); if (!track?.audio_url) return toast('请选择已完成的演唱版本'); if (!state.avatarFile) return toast('请选择人物图片'); if (!els.imageAuthorized.checked) return toast('请先确认人物图片使用权');
        const start = Number(els.clipStart.value || 0), end = Number(els.clipEnd.value || 0); if (end <= start || end - start > 34) return toast('请选择 1–34 秒的有效片段');
        loading(true, '正在准备人物演唱视频…');
        try {
            const form = new FormData(); form.append('project_id', state.project.id); form.append('label', `${state.project.title} · 人物演唱视频`); form.append('audio_url', track.audio_url); form.append('clip_start_s', String(start)); form.append('clip_end_s', String(end)); form.append('image', state.avatarFile);
            const { task } = await taskApi('/api/ai-singer/avatar-tasks', { method: 'POST', body: form }); state.tasks.unshift(task); await saveProject({ selected_performance_task_id: `${track.task.id}:${track.index}`, selected_avatar_task_id: task.id, current_step: 4, status: 'rendering' }, true); render(); toast('人物演唱视频任务已提交');
        } catch (error) { toast(error.message); } finally { loading(false); }
    }

    async function querySingerTask(taskId) {
        const {task} = await api(`/api/ai-singer/tasks/${encodeURIComponent(taskId)}`);
        const index = state.tasks.findIndex(item => item.id === task.id);
        if(index >= 0) state.tasks[index] = task;
        render(false);
    }

    async function retryTask(taskId) {
        const taskApi = singerTaskRequest();
        if(!window.confirm('重新提交会创建新的任务，可能再次计费。确定继续吗？')) return;
        loading(true, '正在重新提交任务…');
        try {
            const { task } = await taskApi(`/api/ai-singer/tasks/${encodeURIComponent(taskId)}/retry`, { method: 'POST' });
            state.tasks.unshift(task);
            if (task.singer_id) {
                state.liveEnrollments.add(task.singer_id);
                const singer = state.singers.find(item => item.id === task.singer_id);
                if (singer) Object.assign(singer, { status: 'creating', enrollment_task_id: task.id, error: '' });
            }
            if (task.reference_id) {
                const reference = state.references.find(item => item.id === task.reference_id);
                if (reference) Object.assign(reference, { status: 'importing', task_id: task.id, error: '' });
            }
            render(); toast('任务已重新提交');
        } catch (error) { toast(error.message); } finally { loading(false); }
    }

    async function dismissTask(taskId) {
        const task = state.tasks.find(item => item.id === taskId);
        if (!task || !window.confirm(`确定从右侧任务历史移除“${task.label || '此任务'}”吗？\n\n素材和生成结果会继续保留。`)) return;
        try {
            const { task: dismissed } = await api(`/api/ai-singer/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' });
            Object.assign(task, dismissed);
            render(false);
            toast('任务已从历史记录移除');
        } catch (error) { toast(error.message); }
    }

    async function advanceSinger(singer, task) {
        if(state.upgradeInterrupted || window.StudioSession?.isPreparing()) return;
        if (!singer || singer.status !== 'creating' || task.status !== 'completed' || state.advancing.has(singer.id) || !state.liveEnrollments.has(singer.id)) return;
        const taskApi = singerTaskRequest();
        state.advancing.add(singer.id);
        try {
            let nextOperation = '', payload = {}, stage = '', singerPatch = {};
            if (singer.enrollment_stage === 'importing') {
                nextOperation = 'vox'; stage = 'extracting'; payload = { task_id: task.upstream_task_id, audio_index: 1, vocal_start_s: singer.vocal_start_s, vocal_end_s: singer.vocal_end_s };
            } else if (singer.enrollment_stage === 'extracting') {
                const voxAudioId = task.vox_audio_id || task.tracks?.[0]?.music_id || '';
                if (!voxAudioId) throw new Error('主唱提取已完成，但没有返回可用人声编号');
                nextOperation = 'personaSource'; stage = 'generating'; payload = {}; singerPatch.vox_audio_id = voxAudioId;
            }
            else if (singer.enrollment_stage === 'generating') {
                nextOperation = 'persona'; stage = 'persona'; payload = { task_id: task.upstream_task_id, audio_index: 1, name: singer.name, styles: 'pop' };
            } else if (singer.enrollment_stage === 'persona') {
                const personaId = task.persona_id || task.tracks?.[0]?.music_id || '';
                if (!personaId) throw new Error('固定歌手任务已完成，但没有返回可用音色编号');
                const { singer: updated } = await taskApi(`/api/ai-singer/singers/${singer.id}`, jsonOptions('PUT', { status: 'ready', enrollment_stage: 'ready', persona_id: personaId, error: '' }));
                state.liveEnrollments.delete(singer.id);
                replaceSinger(updated); render(); toast(`${updated.name} 已可以使用`); return;
            }
            if (!nextOperation) return;
            const { task: nextTask } = await taskApi('/api/ai-singer/performances', jsonOptions('POST', { project_id: state.project.id, operation: nextOperation, label: `${singer.name} · ${stage}`, singer_id: singer.id, payload }));
            const { singer: updated } = await taskApi(`/api/ai-singer/singers/${singer.id}`, jsonOptions('PUT', { ...singerPatch, enrollment_stage: stage, enrollment_task_id: nextTask.id, error: '' }));
            replaceSinger(updated); state.tasks.unshift(nextTask); render();
        } catch (error) {
            if(error.name === 'AbortError' || state.upgradeInterrupted) return;
            const { singer: updated } = await taskApi(`/api/ai-singer/singers/${singer.id}`, jsonOptions('PUT', { status: 'failed', error: error.message })).catch(() => ({ singer })); replaceSinger(updated); render(); toast(error.message);
            state.liveEnrollments.delete(singer.id);
        } finally { state.advancing.delete(singer.id); }
    }

    function replaceSinger(item) { const index = state.singers.findIndex(entry => entry.id === item.id); if (index >= 0) state.singers[index] = item; else state.singers.unshift(item); }
    function replaceReference(item) { const index = state.references.findIndex(entry => entry.id === item.id); if (index >= 0) state.references[index] = item; else state.references.unshift(item); }

    async function handleCompletedTask(task) {
        if (task.operation === 'lyrics' && task.lyrics && state.project.lyrics !== task.lyrics) await saveProject({ lyrics: task.lyrics }, true);
        if (task.operation === 'upload' && task.reference_id) {
            const reference = state.references.find(item => item.id === task.reference_id);
            if (reference && reference.status !== 'ready') { const { reference: updated } = await api(`/api/ai-singer/references/${reference.id}`, jsonOptions('PUT', { status: 'ready', task_id: task.id, error: '' })); replaceReference(updated); }
        }
        if (task.singer_id) await advanceSinger(state.singers.find(item => item.id === task.singer_id), task);
        if (task.operation === 'cover' && task.tracks?.length && !state.project.selected_performance_task_id) await saveProject({ selected_performance_task_id: `${task.id}:0` }, true);
        if (task.operation === 'avatar' && (state.project.selected_avatar_task_id !== task.id || state.project.status !== 'completed')) await saveProject({ selected_avatar_task_id: task.id, status: 'completed' }, true);
    }

    async function handleFailedTask(task) {
        if (task.reference_id) {
            const reference = state.references.find(item => item.id === task.reference_id);
            if (reference && reference.task_id === task.id && reference.status !== 'failed') { const { reference: updated } = await api(`/api/ai-singer/references/${reference.id}`, jsonOptions('PUT', { status: 'failed', error: task.error || '导入失败' })); replaceReference(updated); }
        }
        if (task.singer_id) {
            const singer = state.singers.find(item => item.id === task.singer_id);
            if (singer && singer.enrollment_task_id === task.id && singer.status !== 'failed') { const { singer: updated } = await api(`/api/ai-singer/singers/${singer.id}`, jsonOptions('PUT', { status: 'failed', error: task.error || '歌手建档失败' })); replaceSinger(updated); }
        }
    }

    async function pollTasks() {
        if(state.upgradeInterrupted || state.pollInFlight || !state.project || (!singerPageActive() && !hasPendingSingerTasks())) return;
        if(!hasPendingSingerTasks() && !state.tasks.some(item => item.status === 'completed' && state.liveEnrollments.has(item.singer_id))) { schedulePoll(); return; }
        state.pollInFlight = true;
        try {
        for (const task of state.tasks.filter(item => item.status === 'completed' && state.liveEnrollments.has(item.singer_id))) {
            const singer = task.singer_id ? state.singers.find(item => item.id === task.singer_id) : null;
            const needsRecovery = singer?.status === 'creating' && singer.enrollment_task_id === task.id;
            if (needsRecovery) await handleCompletedTask(task);
        }
        const active = state.tasks.filter(item => !['completed', 'failed', 'cancelled', 'canceled', 'interrupted'].includes(item.status));
        for (const existing of active) {
            if(state.upgradeInterrupted) break;
            try {
                const { task } = await api(`/api/ai-singer/tasks/${existing.id}`); const index = state.tasks.findIndex(item => item.id === task.id); if (index >= 0) state.tasks[index] = task;
                if (task.status === 'completed') await handleCompletedTask(task); else if (task.status === 'failed') await handleFailedTask(task);
            } catch (error) { console.warn('AI singer task refresh failed', error); }
        }
        render(false);
        } finally { state.pollInFlight = false; schedulePoll(); }
    }

    function schedulePoll() {
        clearTimeout(state.pollTimer);
        state.pollTimer = null;
        if(!state.upgradeInterrupted && (singerPageActive() || hasPendingSingerTasks())) state.pollTimer = setTimeout(() => pollTasks().catch(error => toast(error.message)), 5000);
    }

    function singerPageActive() { return window.StudioSession ? StudioSession.isActive() : !document.hidden; }
    function hasPendingSingerTasks() {
        return state.tasks.some(item => !['completed', 'failed', 'cancelled', 'canceled', 'interrupted'].includes(item.status)) || state.advancing.size > 0;
    }
    function singerBusy() { return state.initializing || state.pendingWrites.size > 0 || (!state.upgradeInterrupted && (state.working || state.pollInFlight || state.submissions > 0 || hasPendingSingerTasks())); }

    function interruptSingerTasks() {
        state.generationEpoch++;
        state.upgradeInterrupted = true;
        clearTimeout(state.pollTimer); state.pollTimer = null;
        for(const [controller,pending] of state.interruptRequests) { controller.abort(); state.pendingWrites.delete(pending); }
        state.interruptRequests.clear(); state.liveEnrollments.clear(); state.advancing.clear();
        for(const task of state.tasks) if(!['completed','failed','cancelled','canceled','interrupted'].includes(task.status)) {
            task.status = 'interrupted'; task.error = '已为升级中断，任务编号和已有素材已保留';
        }
        if(!state.initializing) loading(false);
        render(false);
    }

    async function refreshSingerHealth() {
        if(state.healthPromise) return state.healthPromise;
        state.healthPromise = api('/api/ai-singer/health').then(health => { state.health = health; state.healthDirty = false; })
            .catch(error => { state.health = {}; throw error; }).finally(() => { state.healthPromise = null; if(singerPageActive()) { renderHealth(); renderCoverControls(); } });
        return state.healthPromise;
    }

    async function saveSingerDraft() {
        if(state.initializing || !window.StudioSession) return;
        const form = await StudioSession.captureForm();
        for(const key of ['savingTimer', 'lyricsTimer', 'coverLyricsTimer']) { clearTimeout(state[key]); state[key] = 0; }
        await Promise.all([...state.pendingWrites]);
        const changes = {title:form.projectTitle?.value || '', lyrics:form.coverLyrics?.value || '', current_step:state.step};
        if(state.project && Object.keys(changes).some(key => state.project[key] !== changes[key])) await saveProject(changes, true);
        await StudioSession.write({projectId:state.project?.id, step:state.step, form});
    }

    async function restoreSingerDraft(draft) {
        await StudioSession.restoreForm(draft.form);
        state.step = Math.max(1, Math.min(4, Number(draft.step) || state.step)); renderStep();
        for(const [input, fileKey, audio, name, urlKey] of [
            ['singerFile', 'singerFile', 'singerAudioPreview', 'singerFileName', 'singerObjectUrl'],
            ['referenceFile', 'referenceFile', 'referenceAudioPreview', 'referenceFileName', 'referenceObjectUrl']
        ]) {
            state[fileKey] = els[input].files?.[0] || null;
            els[name].textContent = state[fileKey]?.name || '尚未选择文件';
            setUploadPreview(state[fileKey], els[audio], urlKey);
        }
        state.avatarFile = els.avatarImage.files?.[0] || null;
        if(state.avatarFile) { els.avatarPreview.src = URL.createObjectURL(state.avatarFile); els.avatarPreview.hidden = false; els.avatarFileName.textContent = state.avatarFile.name; }
        updateClipHint();
    }

    function singerVisibilityChanged() {
        schedulePoll();
        if(singerPageActive()) {
            if(state.renderDirty) render();
            if(state.healthDirty) refreshSingerHealth().catch(error => toast(error.message));
            pollTasks().catch(error => toast(error.message));
        }
    }
    function singerConfigChanged() { state.healthDirty = true; if(singerPageActive()) refreshSingerHealth().catch(error => toast(error.message)); }
    window.addEventListener('studio-page-visibility', singerVisibilityChanged);
    window.addEventListener('message', event => { if(event.origin === location.origin && event.source === window.parent && event.data?.type === 'providers-changed') singerConfigChanged(); });
    try { const channel = new BroadcastChannel('studio-api'); channel.onmessage = event => { if(event.data?.type === 'providers-changed') singerConfigChanged(); }; } catch(_) {}
    window.addEventListener('studio-draft-error', event => toast(event.detail));
    window.StudioSession?.register({interrupt:interruptSingerTasks,isBusy:singerBusy, save:saveSingerDraft});

    function updateClipHint() {
        const start = Number(els.clipStart.value || 0), end = Number(els.clipEnd.value || 0), duration = Math.max(0, end - start);
        els.clipHint.textContent = `当前片段 ${duration.toFixed(1).replace('.0', '')} 秒，单次最长 34 秒。`;
        els.clipHint.style.color = duration > 34 || duration < 1 ? 'var(--red)' : '';
    }

    els.backToSkillMarket.addEventListener('click', openSkillMarket);
    els.newProjectBtn.addEventListener('click', createProject);
    els.projectSelect.addEventListener('change', () => loadProject(els.projectSelect.value).catch(error => toast(error.message)));
    els.projectTitle.addEventListener('input', () => { setSaveState(true); clearTimeout(state.savingTimer); state.savingTimer = setTimeout(() => saveProject({ title: els.projectTitle.value }).catch(error => toast(error.message)), 600); });
    els.stepRail.addEventListener('click', event => { const button = event.target.closest('[data-step]'); if (button) setStep(button.dataset.step); });
    els.previousStepBtn.addEventListener('click', () => setStep(state.step - 1)); els.nextStepBtn.addEventListener('click', () => setStep(state.step + 1));
    els.workbenchApiState.addEventListener('click', () => openApiSettings('workbench-api')); els.avatarApiState.addEventListener('click', () => openApiSettings('skill-factory-api'));
    els.singerFile.addEventListener('change', () => { state.singerFile = els.singerFile.files[0] || null; els.singerFileName.textContent = state.singerFile?.name || '尚未选择文件'; setUploadPreview(state.singerFile, els.singerAudioPreview, 'singerObjectUrl'); if (state.singerFile && !els.singerName.value) els.singerName.value = state.singerFile.name.replace(/\.[^.]+$/, ''); });
    els.referenceFile.addEventListener('change', () => { state.referenceFile = els.referenceFile.files[0] || null; els.referenceFileName.textContent = state.referenceFile?.name || '尚未选择文件'; setUploadPreview(state.referenceFile, els.referenceAudioPreview, 'referenceObjectUrl'); if (state.referenceFile && !els.referenceName.value) els.referenceName.value = state.referenceFile.name.replace(/\.[^.]+$/, ''); });
    els.singerAudioPreview.addEventListener('error', () => { if (state.singerFile) toast('声音参考加载失败，请检查音频文件'); });
    els.referenceAudioPreview.addEventListener('error', () => { if (state.referenceFile) toast('参考歌曲加载失败，请检查音频文件'); });
    els.avatarImage.addEventListener('change', () => { state.avatarFile = els.avatarImage.files[0] || null; els.avatarFileName.textContent = state.avatarFile?.name || '尚未选择文件'; if (els.avatarPreview.src.startsWith('blob:')) URL.revokeObjectURL(els.avatarPreview.src); if (state.avatarFile) { els.avatarPreview.src = URL.createObjectURL(state.avatarFile); els.avatarPreview.hidden = false; } else { els.avatarPreview.hidden = true; } });
    els.createSingerBtn.addEventListener('click', createSinger); els.importReferenceBtn.addEventListener('click', importReference); els.generateLyricsBtn.addEventListener('click', generateLyrics); els.createCoverBtn.addEventListener('click', createCover); els.createVideoBtn.addEventListener('click', createVideo);
    els.singerLibrary.addEventListener('click', event => { if (event.target.closest('audio')) { event.stopPropagation(); return; } const deleteButton = event.target.closest('[data-delete-singer]'); if (deleteButton) { event.stopPropagation(); deleteSinger(deleteButton.dataset.deleteSinger); return; } const item = event.target.closest('[data-singer-id]'); if (item) saveProject({ singer_id: item.dataset.singerId }).catch(error => toast(error.message)); });
    els.referenceLibrary.addEventListener('click', event => { if (event.target.closest('audio')) { event.stopPropagation(); return; } const item = event.target.closest('[data-reference-id]'); if (item) saveProject({ reference_id: item.dataset.referenceId }).catch(error => toast(error.message)); });
    els.coverSingerSelect.addEventListener('change', () => { saveProject({ singer_id: els.coverSingerSelect.value }, true).catch(error => toast(error.message)); renderCoverControls(); });
    els.coverReferenceSelect.addEventListener('change', () => { saveProject({ reference_id: els.coverReferenceSelect.value }, true).catch(error => toast(error.message)); renderCoverControls(); });
    els.projectLyrics.addEventListener('input', () => { els.coverLyrics.value = els.projectLyrics.value; clearTimeout(state.lyricsTimer); state.lyricsTimer = setTimeout(() => saveProject({ lyrics: els.projectLyrics.value }, true).catch(error => toast(error.message)), 650); });
    els.coverLyrics.addEventListener('input', () => { els.projectLyrics.value = els.coverLyrics.value; clearTimeout(state.coverLyricsTimer); state.coverLyricsTimer = setTimeout(() => saveProject({ lyrics: els.coverLyrics.value }, true).catch(error => toast(error.message)), 650); });
    els.performanceResults.addEventListener('click', event => { const button = event.target.closest('[data-select-track]'); if (button) saveProject({ selected_performance_task_id: button.dataset.selectTrack }).catch(error => toast(error.message)); });
    els.videoAudioSelect.addEventListener('change', () => { const track = selectedVideoTrack(); setAudioSource(els.videoAudioPreview, track ? generatedAudioUrl(track.task.id, track.index) : ''); if (track) saveProject({ selected_performance_task_id: els.videoAudioSelect.value }, true).catch(error => toast(error.message)); });
    els.clipStart.addEventListener('input', updateClipHint); els.clipEnd.addEventListener('input', updateClipHint);
    els.taskList.addEventListener('click', event => { const dismissButton = event.target.closest('[data-dismiss-task]'); if (dismissButton) { dismissTask(dismissButton.dataset.dismissTask); return; } const retryButton = event.target.closest('[data-retry-task]'); if (retryButton) retryTask(retryButton.dataset.retryTask); });
    bindWeightControl(els.audioWeightSlider, els.audioWeight, 0.85);
    bindWeightControl(els.creativitySlider, els.creativity, 0.15);
    bindWeightControl(els.styleWeightSlider, els.styleWeight, 0.5);
    document.addEventListener('play', event => { if (event.target instanceof HTMLAudioElement) document.querySelectorAll('audio').forEach(audio => { if (audio !== event.target) audio.pause(); }); }, true);
    document.addEventListener('error', event => {
        if (!(event.target instanceof HTMLAudioElement) || !event.target.matches('[data-studio-audio]')) return;
        const error = event.target.parentElement?.querySelector('.audio-error');
        if (error) error.hidden = false;
        toast('音频加载失败，请重试');
    }, true);
    document.addEventListener('loadedmetadata', event => {
        if (!(event.target instanceof HTMLAudioElement) || !event.target.matches('[data-studio-audio]')) return;
        const error = event.target.parentElement?.querySelector('.audio-error');
        if (error) error.hidden = true;
    }, true);
    document.addEventListener('click', event => {
        const button = event.target.closest('[data-reload-audio]');
        if (!button) return;
        const audio = button.parentElement?.parentElement?.querySelector('audio[data-studio-audio]');
        if (!audio) return;
        button.parentElement.hidden = true;
        audio.load();
        audio.play().catch(() => { button.parentElement.hidden = false; });
    });
    window.addEventListener('beforeunload', () => { clearInterval(state.pollTimer); if (state.singerObjectUrl) URL.revokeObjectURL(state.singerObjectUrl); if (state.referenceObjectUrl) URL.revokeObjectURL(state.referenceObjectUrl); });

    window.lucide?.createIcons();
    initialize();
})();
