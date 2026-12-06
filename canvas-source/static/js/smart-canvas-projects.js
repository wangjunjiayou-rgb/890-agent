(() => {
    'use strict';
    const $ = (id) => document.getElementById(id);
    const query = new URLSearchParams(location.search);
    let folder = query.get('folder') || '',
        tab = query.get('tab') === 'history' ? 'history' : 'projects';
    let folders = [],
        projects = [],
        chats = [],
        trashed = [],
        loadId = 0,
        busy = false,
        menu,
        noticeTimer;
    let searchTerm = '', searchTimer, composing = false;
    const icon = (name) => {
        const el = document.createElement('i');
        el.dataset.lucide = name;
        return el;
    };
    const make = (tag, cls, text) => {
        const el = document.createElement(tag);
        if (cls) el.className = cls;
        if (text) el.textContent = text;
        return el;
    };
    const icons = () => window.lucide?.createIcons();
    const stamp = (n) => (n && n < 1e11 ? n * 1000 : n || 0);
    const date = (n) => {
        if (!n) return '';
        const d = new Date(stamp(n));
        return [
            d.getFullYear(),
            String(d.getMonth() + 1).padStart(2, '0'),
            String(d.getDate()).padStart(2, '0')
        ].join('-');
    };
    const projectsApi = '/api/smart-canvas/projects';
    const pendingCopies = new Map();
    const projectEndpoint = (project) => projectsApi + '/' + encodeURIComponent(project.smart_project_id);
    const foldersApi = '/api/smart-canvas/project-folders';
    function notice(text) {
        $('notice').textContent = text;
        $('notice').hidden = false;
        clearTimeout(noticeTimer);
        noticeTimer = setTimeout(() => {
            $('notice').hidden = true;
        }, 3500);
    }
    async function api(url, method = 'GET', body, headers = {}) {
        const opts = { method, headers: { ...headers } };
        if (body !== undefined) {
            opts.headers['Content-Type'] = 'application/json';
            opts.body = JSON.stringify(body);
        }
        const response = await fetch(url, opts);
        if (!response.ok) {
            const error = await response.json().catch(() => ({}));
            throw Error(
                typeof error.detail === 'string' ? error.detail : '操作失败（' + response.status + '）'
            );
        }
        return response.json();
    }
    function act(fn) {
        return async (event) => {
            if (busy) return;
            busy = true;
            try {
                await fn(event);
            } catch (e) {
                notice(e.message);
            } finally {
                busy = false;
            }
        };
    }
    $('classicCanvas').onclick = () => navigateCanvas('/static/canvas-list.html');
    function navigateCanvas(route) {
        location.assign(
            window.frameElement?.ownerDocument.defaultView.versionedCanvasFrameSrc?.(route) || route
        );
    }
    function openCanvas(canvas, chat) {
        const url = new URL('/static/smart-canvas.html', location.origin);
        url.searchParams.set('id', (!chat && canvas.entry_canvas_id) || canvas.id);
        if (chat) url.searchParams.set('conversation', chat);
        navigateCanvas(url.pathname + url.search);
    }
    function folderPath(id) {
        const path = [],
            seen = new Set();
        while (id && !seen.has(id)) {
            const f = folders.find((item) => item.id === id);
            if (!f) break;
            seen.add(id);
            path.unshift(f);
            id = f.parent;
        }
        return path;
    }
    function select(next, parent = '') {
        tab = next;
        folder = parent;
        clearTimeout(searchTimer);
        composing = false;
        searchTerm = '';
        $('search').value = '';
        $('clearSearch').hidden = true;
        closeMenu();
        const url = new URL(location.href);
        url.searchParams.set('tab', tab);
        if (folder) url.searchParams.set('folder', folder);
        else url.searchParams.delete('folder');
        history.replaceState(null, '', url);
        load();
    }
    async function load() {
        const sequence = ++loadId;
        $('cards').setAttribute('aria-busy', 'true');
        $('empty').hidden = true;
        try {
            if (tab === 'history') {
                const { token } = await api('/api/local-agent/status');
                const result = await api('/api/local-agent/smart-canvases/history', 'GET', undefined, {
                    'X-Local-Agent-Token': token
                });
                if (sequence !== loadId) return;
                chats = result.conversations;
            } else {
                const [list, groups] = await Promise.all([api(projectsApi), api(foldersApi)]);
                if (sequence !== loadId) return;
                projects = list.projects;
                folders = groups.folders;
                if (folder && !folders.some((f) => f.id === folder)) folder = '';
            }
            draw();
        } catch (error) {
            if (sequence !== loadId) return;
            $('cards').replaceChildren();
            $('empty').textContent = error.message;
            $('empty').hidden = false;
            header();
        } finally {
            if (sequence === loadId) $('cards').removeAttribute('aria-busy');
        }
    }
    function edit(title, control, confirm = '确定') {
        const dialog = $('edit');
        dialog.querySelector('h2').textContent = title;
        $('fields').replaceChildren(control);
        $('apply').textContent = confirm;
        control.setAttribute('aria-label', title);
        dialog.returnValue = '';
        dialog.showModal();
        control.focus();
        if (control.select && control.tagName === 'INPUT') control.select();
        return new Promise((resolve) =>
            dialog.addEventListener(
                'close',
                () => resolve(dialog.returnValue === 'apply' ? control.value : null),
                { once: true }
            )
        );
    }
    function nameField(value, maxLength) {
        const input = make('input');
        if (maxLength !== undefined) input.maxLength = maxLength;
        input.value = value;
        input.required = true;
        return input;
    }
    function confirmAction(title, label) {
        const text = make('p', '', label);
        text.value = 'yes';
        return edit(title, text);
    }
    async function newProject() {
        const { canvas } = await api(projectsApi, 'POST', {
            name: '未命名',
            gallery_folder: folder
        });
        openCanvas(canvas);
    }
    async function newFolder() {
        const value = await edit('新建文件夹', nameField('未命名文件夹', 60));
        if (!value?.trim()) return;
        await api(foldersApi, 'POST', { name: value.trim(), parent: folder });
        await load();
    }
    function closeMenu() {
        if (menu) {
            menu.remove();
            menu = null;
            document.querySelector('.more[aria-expanded=true]')?.setAttribute('aria-expanded', 'false');
        }
    }
    function menuAt(button, actions) {
        if (menu && button.getAttribute('aria-expanded') === 'true') {
            closeMenu();
            return;
        }
        closeMenu();
        menu = make('div', 'menu');
        menu.setAttribute('role', 'menu');
        button.setAttribute('aria-expanded', 'true');
        for (const [title, fn, destinations] of actions) {
            const action = typeof title === 'string' ? make('button', '', title) : title;
            action.setAttribute('role', 'menuitem');
            if (destinations) {
                action.className = 'has-submenu';
                action.setAttribute('aria-label', title);
                action.setAttribute('aria-haspopup', 'menu');
                action.setAttribute('aria-expanded', 'false');
                const open = () => {
                    if (menu.querySelector('.submenu')) return;
                    const sub = make('div', 'submenu');
                    sub.setAttribute('role', 'menu');
                    for (const [id, name] of destinations) {
                        const target = make('button', '', name);
                        target.setAttribute('role', 'menuitem');
                        target.onclick = act(async () => {
                            closeMenu();
                            await fn(id);
                        });
                        sub.append(target);
                    }
                    if (!sub.childElementCount) sub.append(make('span', 'no-folders', '暂无文件夹'));
                    menu.append(sub);
                    const box = action.getBoundingClientRect();
                    const main = menu.getBoundingClientRect();
                    const left = main.right + sub.offsetWidth + 4 <= innerWidth
                        ? main.right + 4 : Math.max(4, main.left - sub.offsetWidth - 4);
                    sub.style.left = left + 'px';
                    sub.style.top = Math.max(4, Math.min(innerHeight - sub.offsetHeight - 4, box.top)) + 'px';
                    action.setAttribute('aria-expanded', 'true');
                };
                action.onmouseenter = open;
                action.onclick = () => { open(); menu.querySelector('.submenu button')?.focus(); };
            } else {
                action.onmouseenter = action.onfocus = () => {
                    menu.querySelector('.submenu')?.remove();
                    menu.querySelector('.has-submenu')?.setAttribute('aria-expanded', 'false');
                };
                action.onclick = act(async (event) => {
                    if (action.getAttribute('aria-disabled') === 'true') return;
                    closeMenu();
                    await fn(event);
                });
            }
            menu.append(action);
        }
        menu.onkeydown = event => {
            if (event.altKey || event.ctrlKey || event.metaKey) return;
            const {key, target} = event;
            const layer = target.closest('[role="menu"]');
            const submenu = menu.querySelector('.submenu');
            if (key === 'ArrowRight' && target.matches('.has-submenu')) {
                target.click();
            } else if (submenu && (key === 'Escape' || (key === 'ArrowLeft' && layer === submenu))) {
                submenu.remove();
                const opener = menu.querySelector('.has-submenu');
                opener.setAttribute('aria-expanded', 'false');
                opener.focus();
            } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) {
                const items = [...layer.querySelectorAll(':scope > [role="menuitem"]:not(:disabled)')];
                if (!items.length) return;
                let index = items.indexOf(target);
                if (key === 'Home') index = 0;
                else if (key === 'End') index = items.length - 1;
                else index = (index + (key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
                items[index].focus();
            } else return;
            event.preventDefault();
            event.stopPropagation();
        };
        document.body.append(menu);
        const box = button.getBoundingClientRect();
        menu.style.left =
            Math.max(4, Math.min(innerWidth - menu.offsetWidth - 6, box.right - menu.offsetWidth)) + 'px';
        const top = box.bottom + 6 + menu.offsetHeight <= innerHeight
            ? box.bottom + 6 : box.top - menu.offsetHeight - 6;
        menu.style.top = Math.max(4, top) + 'px';
        menu.firstChild.focus();
    }
    function renderCover(element, uri) {
        element.querySelector('img, video')?.remove();
        if (!uri) return;
        const url = new URL(uri, location.origin);
        if (url.origin === location.origin && url.pathname === '/api/smart-canvas/video-cover') {
            const videoUrl = url.searchParams.get('url');
            if (videoUrl?.startsWith('https://')) {
                const video = make('video');
                video.muted = true;
                video.preload = 'metadata';
                video.playsInline = true;
                video.setAttribute('aria-hidden', 'true');
                video.onerror = () => video.remove();
                const src = new URL(videoUrl);
                src.hash = 't=0.001';
                video.src = src.href;
                element.prepend(video);
                return;
            }
        }
        const img = make('img');
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.referrerPolicy = 'no-referrer';
        img.onerror = () => img.remove();
        img.src = uri.startsWith('https://') || /^\/(static\/|api\/smart-canvas\/(project-covers\/|video-cover\?))/.test(uri)
            ? uri : '/api/media-preview?w=512&url=' + encodeURIComponent(uri);
        element.append(img);
    }
    function uploadCover(endpoint, file, onProgress) {
        const body = new FormData();
        body.append('file', file);
        return new Promise((resolve, reject) => {
            const request = new XMLHttpRequest();
            request.open('POST', endpoint + '/cover');
            request.responseType = 'json';
            request.upload.onprogress = (event) => {
                if (event.lengthComputable) onProgress(Math.min(99, Math.round(100 * event.loaded / event.total)));
            };
            request.onload = () => {
                const result = request.response;
                if (request.status < 200 || request.status >= 300 || !result)
                    reject(Error(result?.detail || '封面上传失败'));
                else resolve(result.project || result.folder);
            };
            request.onerror = () => reject(Error('封面上传失败，请重试'));
            request.send(body);
        });
    }
    function card(item, kind) {
        const wrap = make('article', 'card ' + kind);
        const button = make('button', 'open ' + (kind === 'create' ? 'create' : ''));
        const cover = make('span', 'cover');
        const isFolder = kind === 'folder';
        const name = kind === 'create' ? '新建画布' : item.name || item.title || '未命名';
        cover.append(icon(kind === 'create' ? 'plus' : isFolder ? 'folder' : 'share-2'));
        renderCover(cover, item.cover_url);
        button.append(cover);
        button.title = name;
        button.setAttribute('aria-label', name);
        wrap.append(button);
        if (kind === 'create') {
            button.append(make('span', 'name', name));
            button.onclick = act(newProject);
            return wrap;
        }
        const endpoint = isFolder ? foldersApi + '/' + encodeURIComponent(item.id) : projectEndpoint(item);
        const open = isFolder ? () => select('projects', item.id) : () => openCanvas(item);
        button.onclick = act(open);
        const details = make('div', 'card-details');
        const title = make('button', 'name', name);
        title.title = name;
        const dateValue = isFolder ? item.updated_at : item.created_at;
        details.append(title, make('time', 'date', date(dateValue || item.created_at)));
        const more = make('button', 'more');
        more.append(icon('ellipsis'));
        more.title = '更多操作';
        more.setAttribute('aria-label', name + '的更多操作');
        more.setAttribute('aria-haspopup', 'menu');
        more.setAttribute('aria-expanded', 'false');
        details.append(more);
        wrap.append(details);
        function rename() {
            const input = nameField(name, isFolder ? 60 : undefined);
            if (!isFolder) input.oninput = () => {
                const chars = Array.from(input.value);
                if (chars.length > 20) input.value = chars.slice(0, 20).join('');
            };
            input.className = 'card-rename';
            input.setAttribute('aria-label', isFolder ? '重命名文件夹' : '重命名项目');
            title.replaceWith(input);
            more.hidden = true;
            let finished = false;
            function cancel() {
                finished = true;
                input.replaceWith(title);
                more.hidden = false;
            }
            async function save() {
                if (finished) return;
                const value = input.value.trim();
                // The project card counts code points on input and UTF-16 units on save.
                if (!isFolder && value.length > 20) {
                    notice('名称不能超过 20 个字符');
                    return;
                }
                if (!value || value === name) return cancel();
                finished = true;
                try {
                    await api(endpoint, 'PATCH', {name: value});
                    await load();
                } catch (error) {
                    finished = false;
                    notice(error.message);
                    if (input.isConnected) input.focus();
                }
            }
            input.onblur = save;
            input.onkeydown = (event) => {
                if (event.isComposing || event.keyCode === 229) return;
                if (event.key === 'Enter' || event.key === 'Escape') {
                    event.preventDefault();
                    event.key === 'Enter' ? save() : cancel();
                }
            };
            input.focus();
            input.select();
        }
        title.onclick = rename;
        const picker = make('input');
        picker.type = 'file';
        picker.accept = 'image/*';
        picker.hidden = true;
        picker.setAttribute('aria-label', '选择封面');
        wrap.append(picker);
        let status, statusTimer;
        function showStatus(text, timeout = 0) {
            clearTimeout(statusTimer);
            if (!status) {
                status = make('span', 'cover-status');
                status.setAttribute('role', 'status');
                cover.append(status);
            }
            status.textContent = text;
            if (timeout) statusTimer = setTimeout(() => { status.remove(); status = null; }, timeout);
        }
        picker.onchange = async () => {
            const file = picker.files[0];
            picker.value = '';
            if (!file) return;
            if (!file.type.startsWith('image/')) return showStatus('请选择图片文件', 3000);
            if (file.size > 10 * 1024 * 1024) return showStatus('图片大小不能超过 10MB', 3000);
            more.disabled = title.disabled = button.disabled = true;
            wrap.setAttribute('aria-busy', 'true');
            showStatus('正在上传封面');
            const percent = make('small', '', '0%');
            const progress = make('progress');
            progress.max = 100;
            progress.value = 0;
            status.append(percent, progress);
            try {
                const updated = await uploadCover(endpoint, file, (n) => {
                    percent.textContent = n + '%';
                    progress.value = n;
                });
                Object.assign(item, updated);
                if (wrap.isConnected) {
                    renderCover(cover, updated.cover_url);
                    showStatus('上传成功', 800);
                } else if (tab === 'projects') await load();
            } catch (error) {
                showStatus(error.message, 3000);
            } finally {
                wrap.removeAttribute('aria-busy');
                more.disabled = title.disabled = button.disabled = false;
            }
        };
        const actions = [
            ['打开', open],
            ['重命名', rename],
            [isFolder ? '更换封面' : '修改封面', () => picker.click()]
        ];
        if (!isFolder) {
            const copyButton = pendingCopies.get(endpoint) || make('button', '', '创建副本');
            async function copyProject() {
                if (pendingCopies.has(endpoint)) return;
                pendingCopies.set(endpoint, copyButton);
                copyButton.setAttribute('aria-disabled', 'true');
                copyButton.textContent = '正在创建副本…';
                try {
                    const {project} = await api(endpoint + '/duplicate', 'POST');
                    openCanvas(project);
                } catch (error) {
                    notice(error.message);
                } finally {
                    pendingCopies.delete(endpoint);
                    copyButton.removeAttribute('aria-disabled');
                    copyButton.textContent = '创建副本';
                }
            }
            actions.push([copyButton, () => {
                void copyProject();
            }]);
            const destinations = folders.filter(f => f.id !== item.gallery_folder)
                .map(f => [f.id, folderPath(f.id).map(p => p.name).join(' / ')]);
            if (item.gallery_folder) destinations.unshift(['', '画布项目']);
            actions.push(['移动至文件夹', async (id) => {
                await api(endpoint, 'PATCH', {gallery_folder: id});
                await load();
            }, destinations]);
        }
        actions.push([isFolder ? '删除文件夹' : '删除项目', async (event) => {
            if (isFolder) {
                const field = nameField('', 60);
                field.placeholder = name;
                const text = make('p', 'delete-folder-message', '文件夹及其内容将移入回收站，可在 30 天内恢复。请输入完整的文件夹名称以确认。');
                const result = edit('确认删除「' + name + '」文件夹吗？', field, '删除');
                $('fields').prepend(text);
                $('apply').disabled = true;
                field.oninput = () => { $('apply').disabled = field.value !== name; };
                const value = await result;
                $('apply').disabled = false;
                if (value !== name) return;
            } else if (!await confirmAction('删除项目', '确定要删除该项目吗？')) {
                if (event.detail > 0 && $('edit').returnValue === '' && more.isConnected) {
                    more.focus({preventScroll: true});
                    const nextMore = wrap.nextElementSibling?.querySelector('.more:not(:disabled)');
                    if (nextMore) {
                        const advance = key => {
                            if (key.key !== 'Tab' || key.shiftKey || key.ctrlKey || key.altKey || key.metaKey) return;
                            key.preventDefault();
                            nextMore.focus();
                        };
                        more.addEventListener('keydown', advance);
                        more.addEventListener('blur', () => more.removeEventListener('keydown', advance), {once: true});
                    }
                }
                return;
            }
            await api(endpoint, 'DELETE');
            await load();
        }]);
        more.onclick = () => menuAt(more, actions);
        return wrap;
    }
    let recycleRequest = 0;
    let restoring = false;
    let retention = 30;
    const selectedTrash = new Set();
    const trashKey = (item) => item.trash_kind + '/' + (item.trash_kind === 'project' ? item.smart_project_id : item.id);
    function updateSelection() {
        const count = selectedTrash.size;
        const all = $('recycleAll');
        all.disabled = restoring || !trashed.length;
        all.checked = count > 0 && count === trashed.length;
        all.indeterminate = count > 0 && count < trashed.length;
        $('recycleCount').textContent = '已选择 ' + count + ' 项';
        $('restoreSelection').disabled = restoring || !count;
        $('restoreSelection').textContent = restoring ? '恢复中' : '恢复';
        for (const tile of $('recycleGrid').children) {
            tile.setAttribute('aria-pressed', String(selectedTrash.has(tile.dataset.key)));
            tile.disabled = restoring;
        }
    }
    function drawRecycle() {
        const grid = $('recycleGrid');
        grid.replaceChildren();
        const message = $('recycleMessage');
        message.textContent = trashed.length ? '' : '回收站是空的';
        for (const item of trashed) {
            const key = trashKey(item);
            const folder = item.trash_kind === 'folder';
            const name = item.title || item.name || (folder ? '未命名文件夹' : '未命名');
            const tile = make('button', 'recycle-item' + (folder ? ' folder' : ''));
            tile.dataset.key = key;
            tile.setAttribute('aria-label', name);
            const cover = make('span', 'cover');
            cover.append(icon(folder ? 'folder' : 'share-2'));
            renderCover(cover, item.cover_url);
            const check = make('span', 'recycle-check', '✓');
            check.setAttribute('aria-hidden', 'true');
            cover.append(check);
            tile.append(cover, make('strong', '', name));
            if (item.deleted_at) {
                const days = Math.max(0, Math.min(retention, Math.ceil((stamp(item.deleted_at) - Date.now()) / 86400000) + retention));
                tile.append(make('small', '', date(item.deleted_at).replaceAll('-', '/') + ' · 剩余 ' + days + ' 天'));
            }
            const origin = item.original_path || folderPath(item.gallery_folder).map(f => f.name).join(' / ');
            if (origin) tile.append(make('small', '', '原位置：' + origin));
            tile.onclick = () => {
                if (selectedTrash.has(key)) selectedTrash.delete(key);
                else selectedTrash.add(key);
                updateSelection();
            };
            grid.append(tile);
        }
        icons();
        updateSelection();
    }
    async function loadRecycle() {
        const sequence = ++recycleRequest;
        trashed = [];
        selectedTrash.clear();
        drawRecycle();
        $('recycleMessage').textContent = '加载中…';
        try {
            const result = await api(projectsApi + '/trash');
            if (sequence !== recycleRequest) return;
            retention = result.retention_days || 30;
            $('recycleHint').textContent = '仅显示最近 ' + retention + ' 天内删除的内容';
            trashed = result.projects;
            drawRecycle();
        } catch (error) {
            if (sequence !== recycleRequest) return;
            const retry = make('button', '', '重试');
            retry.onclick = loadRecycle;
            $('recycleMessage').replaceChildren(make('span', '', '回收站加载失败'), retry);
        }
    }
    function openRecycle() {
        closeMenu();
        const modal = $('recycle');
        if (!modal.open) {
            modal.showModal();
            loadRecycle();
        }
        const url = new URL(location.href);
        url.searchParams.set('tab', 'trash');
        history.replaceState(null, '', url);
    }
    $('recycleAll').onchange = () => {
        selectedTrash.clear();
        if ($('recycleAll').checked) for (const item of trashed) selectedTrash.add(trashKey(item));
        updateSelection();
    };
    $('restoreSelection').onclick = async () => {
        if (restoring || !selectedTrash.size) return;
        const sequence = recycleRequest;
        restoring = true;
        updateSelection();
        const requested = trashed.filter(item => selectedTrash.has(trashKey(item)));
        const restored = new Set();
        let destination;
        for (const item of requested) {
            const endpoint = item.trash_kind === 'folder' ? foldersApi + '/' + encodeURIComponent(item.id)
                : item.trash_kind === 'project' ? projectEndpoint(item) : '/api/canvases/' + encodeURIComponent(item.id);
            try {
                const result = await api(endpoint + '/restore', 'POST');
                restored.add(trashKey(item));
                if (requested.length === 1) {
                    destination = result.project?.gallery_folder ?? result.folder?.parent ?? result.canvas?.gallery_folder;
                }
            } catch { /* Keep this entry selected so the user can retry. */ }
        }
        if (restored.size) await load();
        restoring = false;
        trashed = trashed.filter(item => !restored.has(trashKey(item)));
        for (const key of restored) selectedTrash.delete(key);
        if (sequence !== recycleRequest && $('recycle').open) await loadRecycle();
        else drawRecycle();
        const failed = requested.length - restored.size;
        let text = '已恢复 ' + restored.size + ' 项';
        if (!restored.size) text = '恢复失败，请重试';
        else if (failed) text += '，' + failed + ' 项失败';
        else if (requested.length === 1) {
            const item = requested[0];
            if (item.trash_kind === 'canvas') {
                destination = projects.find(p => p.smart_project_id === item.smart_project_id)?.gallery_folder ?? destination;
            }
            const location = destination === '' ? '全部项目' : folders.find(f => f.id === destination)?.name;
            if (location) text = '已恢复到「' + location + '」';
        }
        $('recycleFeedback').textContent = text;
        if (!$('recycle').open) notice(text);
    };
    $('recycleClose').onclick = () => $('recycle').close();
    $('recycle').addEventListener('click', (event) => {
        if (event.target !== $('recycle')) return;
        const box = $('recycle').getBoundingClientRect();
        if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom)
            $('recycle').close();
    });
    $('recycle').addEventListener('close', () => {
        ++recycleRequest;
        $('recycleFeedback').textContent = '';
        const url = new URL(location.href);
        url.searchParams.set('tab', tab);
        history.replaceState(null, '', url);
        $('trash').focus();
    });
    function header() {
        const historyTab = tab === 'history';
        $('projectsTab').setAttribute('aria-pressed', String(!historyTab));
        $('chatsTab').setAttribute('aria-pressed', String(historyTab));
        $('trash').hidden = historyTab;
        $('folder').hidden = tab !== 'projects';
        $('search').placeholder = historyTab ? '搜索对话名称' : '搜索项目';
        $('search').setAttribute('aria-label', $('search').placeholder);
        const crumb = $('crumb');
        crumb.replaceChildren();
        crumb.hidden = !folder || historyTab;
        if (!crumb.hidden) {
            const parent = (name, id) => {
                const b = make('button', '', name);
                b.onclick = () => select('projects', id);
                crumb.append(b);
            };
            parent('画布项目', '');
            for (const f of folderPath(folder)) {
                crumb.append('›');
                parent(f.name, f.id);
            }
        }
    }
    function draw() {
        closeMenu();
        header();
        const term = searchTerm.toLocaleLowerCase(),
            matches = (v) => (v || '').toLocaleLowerCase().includes(term);
        const grid = $('cards');
        grid.replaceChildren();
        const items = document.createDocumentFragment();
        if (tab === 'history') {
            for (const c of chats.filter((c) => matches(c.title))) {
                const row = make('button', 'history');
                row.append(
                    icon('message-square'),
                    make('strong', '', c.title),
                    make('small', '', c.canvas_title),
                    make('time', '', date(c.updated_at))
                );
                row.onclick = () => openCanvas({ id: c.canvas_id }, c.id);
                items.append(row);
            }
        } else {
            if (!term) items.append(card({}, 'create'));
            const children = [
                ...folders
                    .filter((f) => !term && f.parent === folder)
                    .map((f) => ({ item: f, kind: 'folder' })),
                ...projects
                    .filter(
                        (c) => (term || (c.gallery_folder || '') === folder) && matches(c.title)
                    )
                    .map((c) => ({ item: c, kind: 'canvas' }))
            ];
            const orderTime = (item) => stamp(term ? item.created_at || item.updated_at : item.updated_at || item.created_at);
            children.sort((a, b) => orderTime(b.item) - orderTime(a.item));
            for (const { item, kind } of children) items.append(card(item, kind));
        }
        grid.append(items);
        $('empty').hidden = Boolean(grid.children.length);
        $('empty').textContent = term ? (tab === 'history' ? '没有找到对话' : '未找到匹配结果') : '暂无历史对话';
        icons();
    }
    $('cancelAction').onclick = () => $('edit').close('cancel');
    $('projectsTab').onclick = () => select('projects');
    $('chatsTab').onclick = () => select('history');
    $('trash').onclick = openRecycle;
    $('folder').onclick = act(newFolder);
    function queueSearch() {
        clearTimeout(searchTimer);
        $('clearSearch').hidden = !$('search').value;
        if (composing) return;
        searchTimer = setTimeout(() => {
            const value = $('search').value.trim();
            if (value === searchTerm) return;
            searchTerm = value;
            $('search').value = value;
            $('clearSearch').hidden = !value;
            if (folder && tab === 'projects') {
                folder = '';
                const url = new URL(location.href);
                url.searchParams.delete('folder');
                history.replaceState(null, '', url);
            }
            draw();
        }, 300);
    }
    $('search').addEventListener('compositionstart', () => { composing = true; clearTimeout(searchTimer); });
    $('search').addEventListener('compositionend', () => { composing = false; queueSearch(); });
    $('search').oninput = queueSearch;
    $('clearSearch').onclick = () => { $('search').value = ''; composing = false; queueSearch(); };
    const helpMenu = $('projectHelpMenu');
    document.addEventListener('pointerdown', (e) => {
        if (!e.target.closest('.menu,.more')) closeMenu();
        if (helpMenu.matches(':popover-open') && !e.target.closest('#projectHelp,#projectHelpMenu')) helpMenu.hidePopover();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && menu) {
            const trigger = document.querySelector('.more[aria-expanded=true]');
            closeMenu();
            trigger?.focus();
        }
    });
    window.addEventListener('resize', closeMenu);
    window.addEventListener('scroll', closeMenu, { passive: true });
    window.addEventListener('pageshow', (e) => {
        if (e.persisted) load();
    });
    helpMenu.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            e.stopPropagation();
            helpMenu.hidePopover();
            $('projectHelp').focus();
        }
    });
    $('openProjectGuide').onclick = () => {
        helpMenu.hidePopover();
        $('projectHelp').focus();
        $('projectGuide').showModal();
    };
    icons();
    load();
    if (query.get('tab') === 'trash') openRecycle();
})();
