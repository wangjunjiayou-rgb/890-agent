(function(root) {
    'use strict';

    function snapshot(skill) {
        if(!skill || typeof skill.id !== 'string' || !skill.id) return null;
        return {id:skill.id, title:String(skill.title || skill.id), version:String(skill.version || ''),
            input_mode:String(skill.input_mode || 'text'), default_message:String(skill.default_message || ''),
            prompt_guide:String(skill.prompt_guide || ''),material_guide:String(skill.material_guide || ''),
            ...(skill.execution?.type === 'video_download' ? {execution:{type:'video_download',platform:String(skill.execution.platform || '')}} : {})};
    }

    function requestFields(skill) {
        return skill?.id ? {skill_id:skill.id, skill_version:skill.version || ''} : {};
    }

    function composeMessage(text, refs, skill) {
        const message = String(text || '').trim();
        return message || (skill && refs?.length ? String(skill.default_message || '请使用所选技能分析附件。') : '');
    }

    function create({button, onSelect, contextKey, notify, getSelected, anchor=()=>button}) {
        let catalog = null, pending = null, revision = 0, selection = 0;
        let panel = null, search = null, category = null, scope = null, results = null, open = false;
        const labels = {text:'文字', image:'需要图片', text_or_image:'文字或图片', document:'需要文档'};

        async function load() {
            if(catalog) return catalog;
            if(pending) return pending;
            const loadingRevision = revision;
            const task = fetch('/api/chat/skills').then(async response => {
                const data = await response.json();
                if(!response.ok) throw new Error(data.detail || '技能加载失败');
                if(loadingRevision !== revision) return null;
                catalog = data;
                return data;
            });
            pending = task;
            try { return await task || await loadFresh(); }
            finally { if(pending === task) pending = null; }
        }

        function loadFresh() { pending = null; return load(); }

        function invalidate() { catalog = null; revision++; }

        async function select(id, {isCurrent=()=>true} = {}) {
            const key = contextKey(), operation = ++selection;
            try {
                const data = await load();
                if(key !== contextKey() || operation !== selection || !isCurrent()) return false;
                const skill = data.skills?.find(item => item.id === id);
                if(!skill) { notify('这个技能已删除或不可用，请重新选择。'); return false; }
                const response = await fetch('/api/chat/skills/' + encodeURIComponent(id) + (skill.version ? '?version=' + encodeURIComponent(skill.version) : ''),{cache:'no-store'});
                const detail = await response.json();
                if(key !== contextKey() || operation !== selection || !isCurrent()) return false;
                if(!response.ok) { if(response.status === 409) invalidate(); throw new Error(detail.detail || '技能详情加载失败，请重试。'); }
                if(!detail.skill || detail.skill.id !== id) throw new Error('技能详情不完整，请重新选择。');
                onSelect(snapshot(detail.skill));
                close();
                return true;
            } catch(error) { notify(error.message || '技能加载失败，请重试。'); return false; }
        }

        function ensurePanel() {
            if(panel) return;
            panel = document.createElement('section');
            panel.id = 'chatSkillPopover';
            panel.className = 'chat-skill-popover';
            panel.setAttribute('role', 'dialog');
            panel.setAttribute('aria-label', '选择技能');
            panel.innerHTML = '<div class="chat-skill-picker-head"><strong>选择技能</strong><button type="button" aria-label="关闭技能选择">×</button></div>'
                + '<div class="chat-skill-filters"><input class="chat-skill-search" type="search" placeholder="搜索技能" aria-label="搜索技能">'
                + '<select aria-label="技能范围"><option value="all">全部</option><option value="mine">我的</option><option value="favorites">收藏</option></select>'
                + '<select aria-label="技能分类" title="所有分类"><option value="">所有分类</option></select></div>'
                + '<div class="chat-skill-results" aria-live="polite"></div>';
            document.body.appendChild(panel);
            panel.querySelector('button').addEventListener('click', close);
            search = panel.querySelector('input');
            [scope, category] = panel.querySelectorAll('select');
            results = panel.querySelector('.chat-skill-results');
            search.addEventListener('input', render);
            scope.addEventListener('change', render);
            category.addEventListener('change', render);
            panel.addEventListener('keydown', event => {
                if(event.key !== 'Tab') return;
                const controls = [...panel.querySelectorAll('button,input,select')];
                if(event.shiftKey && event.target === controls[0]) { event.preventDefault(); controls.at(-1)?.focus(); }
                if(!event.shiftKey && event.target === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
            });
        }

        function status(message, retry) {
            results.replaceChildren();
            const text = document.createElement('p');
            text.className = 'chat-skill-empty';
            text.textContent = message;
            results.appendChild(text);
            if(retry) {
                const button = document.createElement('button');
                button.type = 'button'; button.className = 'chat-skill-option'; button.textContent = '重新加载';
                button.addEventListener('click', refresh);
                results.appendChild(button);
            }
        }

        function render() {
            if(!catalog || !results) return;
            const previous = category.value;
            category.replaceChildren(new Option(category.options[0].textContent, ''));
            [...new Set((catalog.skills || []).map(skill => skill.category).filter(Boolean))].forEach(value => category.add(new Option(value, value)));
            if([...category.options].some(option => option.value === previous)) category.value = previous;
            category.title = category.value || '所有分类';
            const query = search.value.trim().toLocaleLowerCase();
            const skills = (catalog.skills || []).filter(skill => (!category.value || skill.category === category.value)
                && (scope.value !== 'mine' || skill.source === 'custom') && (scope.value !== 'favorites' || skill.favorite)
                && (!query || `${skill.title} ${skill.description} ${skill.category}`.toLocaleLowerCase().includes(query)));
            results.replaceChildren();
            if(!skills.length) { status('暂无匹配的技能'); return; }
            for(const skill of skills) {
                const option = document.createElement('button');
                option.type = 'button'; option.className = 'chat-skill-option';
                option.setAttribute('aria-pressed', String(getSelected()?.id === skill.id));
                const title = document.createElement('strong'); title.textContent = skill.title;
                const description = document.createElement('span'); description.textContent = skill.description || '';
                const input = document.createElement('small'); input.textContent = labels[skill.input_mode] || '文字';
                option.append(title, description, input);
                option.addEventListener('click', () => select(skill.id));
                results.appendChild(option);
            }
        }

        function position() {
            if(!open || !panel) return;
            const rect = anchor().getBoundingClientRect(), body = document.body.getBoundingClientRect();
            const scale = body.width / document.body.offsetWidth || 1;
            const viewportWidth = innerWidth / scale, viewportHeight = innerHeight / scale;
            const anchorLeft = (rect.left - body.left) / scale, anchorTop = (rect.top - body.top) / scale;
            const anchorBottom = (rect.bottom - body.top) / scale, width = Math.min(380, viewportWidth - 24);
            panel.style.width = `${width}px`;
            category.options[0].textContent = width <= 320 ? '分类' : '所有分类';
            panel.style.left = `${Math.min(Math.max(12, anchorLeft), viewportWidth - width - 12)}px`;
            const above = anchorTop - 20, below = viewportHeight - anchorBottom - 20;
            const placeAbove = above >= below, height = Math.max(160, Math.min(440, placeAbove ? above : below));
            panel.style.maxHeight = `${Math.min(height, viewportHeight - 24)}px`;
            panel.style.top = placeAbove ? 'auto' : `${anchorBottom + 8}px`;
            panel.style.bottom = placeAbove ? `${viewportHeight - anchorTop + 8}px` : 'auto';
        }

        async function refresh() {
            status('正在加载技能…');
            try { await load(); if(open) render(); }
            catch(error) { if(open) status(error.message || '技能加载失败', true); }
        }

        function close() {
            const wasOpen = open;
            open = false;
            panel?.classList.remove('open');
            button.setAttribute('aria-expanded', 'false');
            if(wasOpen) anchor().focus({preventScroll:true});
        }

        async function toggle() {
            if(open) { close(); return; }
            ensurePanel(); open = true;
            panel.classList.add('open'); button.setAttribute('aria-expanded', 'true');
            position(); search.focus({preventScroll:true});
            invalidate();
            await refresh();
        }

        document.addEventListener('click', event => {
            if(open && !panel.contains(event.target) && !button.contains(event.target)) close();
        });
        window.addEventListener('keydown', event => {
            if(open && event.key === 'Escape') { close(); event.preventDefault(); event.stopImmediatePropagation(); }
        }, true);
        window.addEventListener('resize', position);
        window.addEventListener('studio-ui-scale-change', position);
        button.addEventListener('click', toggle);
        if(typeof BroadcastChannel !== 'undefined') {
            const channel = new BroadcastChannel('studio-chat-skills');
            channel.onmessage = event => {
                if(event.data?.type !== 'changed') return;
                invalidate();
                if(open) refresh();
            };
            window.addEventListener('pagehide', () => channel.close(), {once:true});
        }
        return {select, close, invalidate, list:async()=>((await load()).skills || []).map(skill=>({...skill})), isOpen:() => open};
    }

    const api = {snapshot, requestFields, composeMessage, create};
    if(typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.ChatSkillPicker = api;
})(typeof window !== 'undefined' ? window : globalThis);
