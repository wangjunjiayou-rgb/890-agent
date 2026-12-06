(function (root) {
    'use strict';
    const maxContext = 131072, maxSelection = 32768, maxBytes = 10 * 1024 * 1024;

    function requestText(text, from, to, instruction) {
        const selected = text.slice(from, to);
        if (!instruction.trim() || !selected.trim() || selected.length > maxSelection) throw Error('请选择 1 到 32768 个字符并填写编辑说明。');
        const start = Math.trunc(Math.max(0, Math.min(from - (maxContext - selected.length) / 2, text.length - maxContext)));
        return {instruction: instruction.trim(), selected_text: selected, document_context: text.slice(start, start + maxContext), selection_offset: from - start};
    }

    function reviewText(text, from, to, raw, lineBreak) {
        if (typeof raw !== 'string' || raw.length > maxSelection) throw Error('模型返回的替换内容无效或过长。');
        const replacement = raw.replace(/\r\n?|\n/g, '\n'), selected = text.slice(from, to);
        if (replacement === selected) throw Error('模型没有修改所选内容。');
        const after = text.slice(0, from) + replacement + text.slice(to);
        if (new Blob([lineBreak === '\n' ? after : after.replaceAll('\n', lineBreak)]).size > maxBytes) throw Error('更改后的文件超过 10 MiB。');
        const inline = selected.length + raw.length <= 4000 && [selected, replacement].every(s => s.split('\n', 41).length <= 40);
        return {replacement, inline};
    }

    function mount({host, getContext, generate, onQuote, notify}) {
        const doc = host.ownerDocument;
        const listeners = new AbortController();
        let active = null;
        function element(tag, cls, text) {
            const node = doc.createElement(tag);
            if (cls) node.className = cls;
            if (text !== undefined) node.textContent = text;
            return node;
        }
        function button(label, action, cls) {
            const btn = element('button', cls, label);
            btn.type = 'button';
            btn.onclick = action;
            return btn;
        }
        function current(s) {
            const c = getContext(), range = s.view.state.selection.main;
            return active === s && c?.view === s.view && c.record === s.record && c.provider === s.provider && c.model === s.model &&
                c.canQuote === s.canQuote && c.canEdit === s.canEdit && c.conversationId === s.conversationId && c.path === s.path &&
                s.view.state.doc === s.doc && range.from === s.from && range.to === s.to;
        }
        function decorate(s, extension) {
            if (s.view.dom.isConnected && s.compartment.get(s.view.state) !== undefined)
                s.view.dispatch({effects: s.compartment.reconfigure(extension)});
        }
        function mark(s, css, widget) {
            const lib = root.WorkspaceLibraries;
            const ranges = [lib.Decoration.mark({class: css}).range(s.from, s.to)];
            if (widget) {
                const end = s.doc.lineAt(Math.max(s.from, s.to - 1)).to;
                ranges.push(lib.Decoration.widget({widget, side: 1, block: true}).range(end));
            }
            decorate(s, lib.EditorView.decorations.of(lib.Decoration.set(ranges, true)));
        }
        function suspend() {
            const s = active;
            if (!s) return;
            active = null;
            s.controller?.abort();
            s.bar?.remove();
            s.review?.remove();
            if (s.decorated) decorate(s, []);
        }
        function place(s) {
            if (!s.bar?.isConnected) return;
            const bounds = host.getBoundingClientRect(), visible = s.view.scrollDOM.getBoundingClientRect();
            const top = Math.max(bounds.top, visible.top, 0), bottom = Math.min(bounds.bottom, visible.bottom, doc.documentElement.clientHeight);
            const range = s.view.state.selection.main;
            const inView = box => box && box.bottom > top && box.top < bottom;
            let anchor = s.view.coordsAtPos(range.head);
            if (!inView(anchor)) anchor = s.view.coordsAtPos(range.anchor);
            if (!inView(anchor) && bottom - top > 2) {
                const y = range.head === range.from ? top + 1 : bottom - 1;
                const position = s.view.posAtCoords({x:bounds.left + bounds.width / 2, y}, false);
                anchor = Number.isInteger(position) && position >= s.from && position <= s.to ? s.view.coordsAtPos(position) : null;
            }
            s.bar.hidden = !inView(anchor);
            if (s.bar.hidden) return;
            const frame = host.getBoundingClientRect(), width = s.bar.offsetWidth;
            const left = Math.max(4, Math.min(anchor.left - frame.left, frame.width - width - 4));
            const above = anchor.top - frame.top - s.bar.offsetHeight - 5;
            s.bar.style.left = left + 'px';
            s.bar.style.top = Math.max(3, above >= 3 ? above : anchor.bottom - frame.top + 5) + 'px';
        }
        function bar(s, mode) {
            s.bar?.remove();
            s.mode = mode;
            s.bar = element('div', 'pw-selection-bar');
            s.bar.dataset.textFileEditorSelectionToolbar = '';
            s.bar.setAttribute('role', 'toolbar');
            s.bar.setAttribute('aria-label', '所选内容操作');
            host.append(s.bar);
        }
        function actions(s, focus) {
            bar(s, 'actions');
            if (s.canQuote) s.bar.append(button('添加到对话', event => {
                if (!current(s)) { suspend(); return; }
                const start = s.doc.lineAt(s.from), end = s.doc.lineAt(s.to);
                onQuote({anchor:event.currentTarget, text:s.doc.sliceString(s.from, s.to), source:{
                    coordinate_space:'file-text', conversation_id:s.conversationId, path:s.path,
                    start_line:start.number, start_column:s.from-start.from+1, end_line:end.number, end_column:s.to-end.from+1
                }});
            }));
            if (s.canEdit !== false) s.bar.append(button('编辑', () => { if (current(s)) instruction(s); else suspend(); }));
            place(s);
            if (focus) s.bar.firstElementChild?.focus();
        }
        function instruction(s) {
            bar(s, 'instruction');
            const form = element('form', 'pw-selection-instruction'), input = element('input');
            input.setAttribute('aria-label', '编辑说明');
            input.placeholder = '描述编辑内容…';
            input.value = s.instruction || '';
            const submit = element('button', '', '↑');
            submit.type = 'submit';
            submit.setAttribute('aria-label', '提交编辑说明');
            submit.disabled = !input.value.trim();
            input.oninput = () => { s.instruction = input.value; submit.disabled = !s.instruction.trim(); };
            form.onsubmit = e => { e.preventDefault(); if (input.value.trim()) propose(s, input.value); };
            form.append(input, submit);
            s.bar.append(form);
            place(s);
            input.focus();
        }
        function resetReview(s) {
            s.review?.remove();
            s.review = null;
            if (s.decorated) decorate(s, []);
            s.decorated = false;
        }
        async function propose(s, description) {
            if (!current(s)) { suspend(); return; }
            if (s.mode !== 'instruction') return;
            s.instruction = description;
            const controller = s.controller = new AbortController();
            try {
                const text = s.doc.toString(), payload = requestText(text, s.from, s.to, description);
                bar(s, 'pending');
                s.bar.setAttribute('aria-busy', 'true');
                s.bar.append(element('span', '', '编辑处理中…'), button('取消', () => { if (active === s) { suspend(); s.view.focus(); } }));
                place(s);
                s.decorated = true;
                mark(s, 'cm-selection-edit-pending');
                const result = await generate({provider:s.provider, model:s.model, file_path:s.path, ...payload}, controller.signal);
                if (controller.signal.aborted || !current(s)) return;
                const change = reviewText(text, s.from, s.to, result?.replacement_text, s.view.state.lineBreak);
                showReview(s, change);
            } catch (error) {
                if (controller.signal.aborted || !current(s)) return;
                resetReview(s);
                notify?.('无法编辑所选内容：' + error.message);
                actions(s, true);
            } finally {
                if (s.controller === controller) s.controller = null;
                if (active === s && !current(s)) suspend();
            }
        }
        function showReview(s, {replacement, inline}) {
            s.bar.remove();
            s.bar = null;
            s.mode = 'review';
            const review = s.review = element('section', 'pw-selection-review ' + (inline ? 'is-inline' : 'is-full'));
            review.dataset.selectionReview = inline ? 'inline' : 'full';
            review.setAttribute('aria-label', '预览对所选内容的更改');
            const controls = element('div', 'pw-selection-controls');
            controls.append(button('编辑', () => {
                if (!current(s)) { suspend(); return; }
                resetReview(s); instruction(s);
            }), button('拒绝', () => {
                if (!current(s)) { suspend(); return; }
                resetReview(s); actions(s, true);
            }), button('接受', () => {
                if (!current(s)) { suspend(); return; }
                const view = s.view, insert = view.state.toText(replacement.replaceAll('\n', view.state.lineBreak));
                suspend();
                view.dispatch({changes: {from:s.from, to:s.to, insert}, selection:{anchor:s.from + insert.length}, userEvent:'input.selection-edit'});
                view.focus();
            }, 'pw-selection-accept'));
            const body = element('div', 'pw-selection-changes');
            const lineFrom = inline ? s.from : s.doc.lineAt(s.from).from;
            const lineTo = inline ? s.to : s.doc.lineAt(s.to).to;
            const removed = element('pre', 'pw-selection-removed', s.doc.sliceString(lineFrom, lineTo));
            removed.setAttribute('aria-label', '原内容');
            if (!inline && lineFrom) body.append(element('pre', '', s.doc.sliceString(0, lineFrom - 1)));
            body.append(removed);
            const addedLines = s.doc.sliceString(lineFrom, s.from) + replacement + s.doc.sliceString(s.to, lineTo);
            if (addedLines) {
                const added = element('pre', 'pw-selection-added', addedLines);
                added.setAttribute('aria-label', '替换为');
                body.append(added);
            }
            if (!inline && lineTo < s.doc.length) body.append(element('pre', '', s.doc.sliceString(lineTo + 1)));
            review.append(body, controls);
            if (inline) {
                const widget = new class extends root.WorkspaceLibraries.WidgetType {
                    toDOM() { return review; }
                }();
                mark(s, 'cm-selection-edit-review', widget);
            } else {
                host.append(review);
                mark(s, 'cm-selection-edit-review');
                body.scrollTop = Math.max(0, removed.offsetTop - body.offsetTop - 40);
            }
        }
        function sync(view) {
            if (listeners.signal.aborted || !view?.dom.isConnected) return;
            const c = getContext(), range = view.state.selection.main;
            if (active && !current(active)) suspend();
            if (active) { place(active); return; }
            if (!c || c.view !== view || range.empty || view.state.selection.ranges.length !== 1 || !view.hasFocus) return;
            const s = active = {...c, doc:view.state.doc, from:range.from, to:range.to};
            actions(s, false);
        }
        function update(event) {
            if (event.docChanged || event.selectionSet || event.focusChanged || event.geometryChanged || event.viewportChanged) {
                const view = event.view;
                queueMicrotask(() => { if (view.dom.isConnected) sync(view); });
            }
        }
        host.addEventListener('scroll', () => { if (active) place(active); }, {capture:true, signal:listeners.signal});
        doc.addEventListener('pointerdown', e => {
            if (active && !host.contains(e.target)) suspend();
        }, {capture:true, signal:listeners.signal});
        host.addEventListener('keydown', e => {
            const s = active;
            if (e.key !== 'Escape' || !s) return;
            e.preventDefault(); e.stopPropagation();
            if (s.mode === 'instruction' && current(s)) { actions(s, true); return; }
            suspend(); s.view.focus();
        }, {capture:true, signal:listeners.signal});
        return {update, refresh:sync, suspend, dispose() { listeners.abort(); suspend(); }};
    }
    const api = {mount, requestText, reviewText};
    root.ChatFileSelectionEdit = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window === 'undefined' ? globalThis : window);

