(function(root){
    'use strict';
    const STORAGE_KEY = 'canvas_text_edit_drafts_v1';
    const BUSY = new Set(['recognizing', 'submitting', 'running', 'saving']);
    const clamp = (n, min, max) => Math.max(min, Math.min(max, Number(n)));
    const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

    function normalizedBox(box){
        if(!Array.isArray(box) || box.length !== 4 || !box.every(v => Number.isFinite(Number(v)))) throw new Error('文字范围无效，请重新识别');
        const x = clamp(box[0], 0, 1), y = clamp(box[1], 0, 1);
        const w = clamp(box[2], 0, 1 - x), h = clamp(box[3], 0, 1 - y);
        if(w <= 0 || h <= 0) throw new Error('文字范围不能为空');
        return [x, y, w, h];
    }
    function changedRegions(state){
        return (state.regions || []).filter(region => region.value !== region.text);
    }
    function canApply(state){
        return state.status === 'editing' && changedRegions(state).length > 0;
    }
    function buttonStatus(state){
        if(state.status === 'recognizing') return '识别中，请稍候';
        if(state.status === 'submitting') return '正在提交，请勿重复操作…';
        if(state.status === 'running') return '文字编辑中';
        if(state.status === 'saving') return '正在保存新图片…';
        return '';
    }
    function pixelBox(box, width, height){
        const [x, y, w, h] = normalizedBox(box);
        const left = Math.floor(x * width), top = Math.floor(y * height);
        return [left, top, Math.min(width, Math.ceil((x + w) * width)) - left, Math.min(height, Math.ceil((y + h) * height)) - top];
    }
    function copyRegionPixels(original, edited, width, height, boxes){
        if(original.length !== width * height * 4 || edited.length !== original.length) throw new Error('图片像素尺寸不一致');
        const output = new Uint8ClampedArray(original);
        for(const box of boxes){
            const [x, y, w, h] = pixelBox(box, width, height);
            for(let row = y; row < y + h; row++){
                const start = (row * width + x) * 4;
                output.set(edited.subarray(start, start + w * 4), start);
            }
        }
        return output;
    }
    function assertGeometry(width, height, editedWidth, editedHeight){
        if(!width || !height || !editedWidth || !editedHeight) throw new Error('无法读取图片尺寸');
        if(Math.abs((editedWidth / editedHeight) / (width / height) - 1) > 0.005){
            throw Object.assign(new Error('生成图的比例与原图不一致，已停止回贴，原图未改动。请返回修改后重新生成。'), {geometryMismatch:true});
        }
    }
    function assertEditableDimensions(width, height){
        if(!width || !height || width * height > 16777216) throw new Error('暂支持 1600 万像素以内的图片，请先缩小图片');
        if(width / height > 3 || width / height < 1 / 3) throw new Error('暂支持宽高比 1:3 至 3:1，请先裁剪图片');
    }
    function editPrompt(state){
        const changes = state.changePlan;
        if(!changes?.length) throw new Error('文字排版准备失败，请重新打开编辑文字后重试');
        return [
            'Edit the supplied original image. Only replace or remove the exact text listed below. All boxes use normalized [left, top, width, height] coordinates.',
            'Preserve the full image framing, image dimensions, camera, objects, packaging, logos, background, all other text and layout. Do not crop, reframe, zoom, translate or redesign the image.',
            'Match the original font style, weight, color, lighting, perspective and texture. An empty replacement means erase that text and reconstruct only its background.',
            'original_bounds locates the old text to erase. layout_bounds is the allowed text area, which can be wider or taller than the original. Render EVERY replacement character fully inside layout_bounds. Never crop, omit, abbreviate or duplicate characters. Longer text may expand into this free area; use suggested_font_scale only as an initial estimate, and reduce size or wrap if necessary to fit completely. Preserve explicit replacement line breaks and original alignment.',
            'edit_bounds is the final compositing boundary including background margins. Keep all new glyphs and their antialiasing inside it. Do not stretch the background or alter other text, objects or logos.',
            `Original dimensions: ${state.width} x ${state.height}.`,
            ...changes.map((r, i) => `Change ${i + 1}: ${JSON.stringify({original_text:r.originalText, replacement_text:r.replacementText, original_bounds:r.originalBox, layout_bounds:r.layoutBox, edit_bounds:r.editBox, original_line_count:r.originalLineCount, suggested_font_scale:r.suggestedFontScale})}`)
        ].join('\n');
    }
    function readImage(url){
        return new Promise((resolve, reject) => {
            const image = new Image();
            image.crossOrigin = 'anonymous';
            image.onload = () => resolve(image);
            image.onerror = () => reject(new Error('无法读取图片，请检查图片链接后重试'));
            image.src = url;
        });
    }
    async function composite(originalUrl, editedUrl, state){
        const [original, edited] = await Promise.all([readImage(originalUrl), readImage(editedUrl)]);
        if(original.naturalWidth !== state.width || original.naturalHeight !== state.height) throw new Error('原图尺寸已变化，请关闭后重新识别');
        assertGeometry(state.width, state.height, edited.naturalWidth, edited.naturalHeight);
        const surface = document.createElement('canvas');
        surface.width = state.width; surface.height = state.height;
        const context = surface.getContext('2d', {willReadFrequently:true});
        context.drawImage(original, 0, 0);
        const source = context.getImageData(0, 0, state.width, state.height);
        context.clearRect(0, 0, state.width, state.height);
        context.drawImage(edited, 0, 0, state.width, state.height);
        const replacement = context.getImageData(0, 0, state.width, state.height);
        // A restored paid task without a plan keeps the exact legacy edit area it submitted.
        const boxes = state.changePlan ? state.changePlan.map(r => r.editBox) : changedRegions(state).map(r => r.box);
        source.data.set(copyRegionPixels(source.data, replacement.data, state.width, state.height, boxes));
        context.putImageData(source, 0, 0);
        return new Promise((resolve, reject) => surface.toBlob(blob => blob ? resolve(blob) : reject(new Error('无法生成本地预览')), 'image/png'));
    }

    function createExtractionIndicator(){
        const element = document.createElement('div');
        element.className = 'canvas-text-extraction';
        element.setAttribute('role', 'status');
        element.innerHTML = '<span class="canvas-text-extraction-sweep"></span><span class="canvas-text-extraction-label"><i></i>提取文字</span>';
        return element;
    }

    function storedDrafts(){
        const drafts = {};
        for(const name of ['localStorage','sessionStorage']){
            try {
                const value = JSON.parse(root[name]?.getItem(STORAGE_KEY) || '{}');
                if(!value || typeof value !== 'object' || Array.isArray(value)) continue;
                for(const [key, draft] of Object.entries(value)){
                    if(draft && (!drafts[key] || Number(draft.updatedAt || 0) >= Number(drafts[key].updatedAt || 0))) drafts[key] = draft;
                }
            } catch(_) {}
        }
        return drafts;
    }
    function storeDrafts(drafts){
        for(const name of ['sessionStorage','localStorage']){
            // Recognition-only drafts stay in this tab; submitted work survives a new page session.
            const entries = name === 'localStorage' ? Object.entries(drafts).filter(([,draft]) => draft.requestId || draft.taskId) : Object.entries(drafts);
            try { root[name]?.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries))); } catch(_) {}
        }
    }

    class Editor {
        constructor(adapter){
            this.adapter = adapter;
            this.drafts = new Map();
            this.active = null;
            this.panel = null;
            this.imageOverlay = null;
            this.overlay = null;
            this.extraction = null;
            this.frame = null;
            this.keydown = event => {
                if(event.key === 'Escape' && this.active){ event.preventDefault(); event.stopImmediatePropagation(); this.close(); }
            };
            document.addEventListener('keydown', this.keydown, true);
        }
        loadDraft(key){
            return storedDrafts()[key] || null;
        }
        persist(state){
            try {
                const all = storedDrafts();
                all[state.key] = {key:state.key, width:state.width, height:state.height, regions:state.regions, status:state.status, taskId:state.taskId, requestId:state.requestId, generatedUrl:state.generatedUrl, changePlan:state.changePlan, saveRecord:state.saveRecord, error:state.error, updatedAt:Date.now()};
                let draftCount = 0;
                const entries = Object.entries(all).sort((a,b) => b[1].updatedAt - a[1].updatedAt).filter(([,draft]) => draft.requestId || draft.taskId || draftCount++ < 30);
                storeDrafts(Object.fromEntries(entries));
            } catch(_) { /* A full browser store must not discard the current in-memory draft. */ }
        }
        forget(state){
            this.drafts.delete(state.key);
            if(state.previewUrl) URL.revokeObjectURL(state.previewUrl);
            const all = storedDrafts(); delete all[state.key]; storeDrafts(all);
        }
        async resume(resolveSource){
            const pending = [];
            for(const [key, saved] of Object.entries({...storedDrafts(), ...Object.fromEntries(this.drafts)})){
                if(!(saved?.requestId || saved?.taskId) || saved.saved) continue;
                const source = resolveSource(key);
                if(!source || !this.adapter.isCurrent(source)) continue;
                const state = this.drafts.get(key) || {...saved, key, regions:saved.regions || [], focusId:''};
                state.source = source;
                state.saveRecord ||= {};
                state.saveRecord.taskId ||= state.requestId || state.taskId;
                state.saveRecord.nodeId ||= `img_text_${state.requestId || state.taskId}`;
                this.drafts.set(key, state);
                if(state.polling || state.preparing || state.saving || state.status === 'failed'){ this.refresh(state); continue; }
                state.status = state.generatedUrl || state.saveRecord.file ? 'ready' : 'running';
                state.error = ''; this.persist(state); this.refresh(state);
                pending.push(state.saveRecord.file || state.blob ? this.save(state) : state.generatedUrl ? this.preparePreview(state) : this.poll(state));
            }
            await Promise.allSettled(pending);
        }
        async open(source){
            if(this.active?.key === source.key) return;
            this.close();
            let state = this.drafts.get(source.key);
            if(!state){
                const saved = this.loadDraft(source.key);
                state = {...saved, key:source.key, regions:saved?.regions || [], status:saved?.status || 'recognizing', source, focusId:'', error:saved?.error || ''};
                if(['submitting','running'].includes(state.status)) state.status = 'recoverable';
                if(state.status === 'saving') state.status = 'save_failed';
                this.drafts.set(state.key, state);
            }
            state.source = source;
            this.active = state;
            this.adapter.opened?.(source);
            this.mount();
            if(state.status === 'recognizing' && !state.work) await this.recognize(state);
            else if(['ready','preview','save_failed'].includes(state.status)) await (state.blob || state.saveRecord?.file ? this.save(state) : this.preparePreview(state));
            else if(state.status === 'recoverable' && (state.taskId || state.requestId)) void this.poll(state);
        }
        close(){
            const state = this.active;
            if(state){
                this.adapter.closed?.(state.source);
                // Cancel discards edits but retains the original recognition for this unchanged source.
                if(state.saved) { /* The saved result is already on the canvas. */ }
                else if(state.status === 'editing' && !state.requestId && !state.error){
                    if(this.current(state) && /^\/assets\/(?:input\/ai_ref_[0-9a-f]{12}|output\/online_[0-9a-f]{16})\.[a-z0-9]+$/i.test(state.source.url)){
                        state.regions = state.regions.map(region => ({...region, value:region.text, box:[...(region.originalBox || region.box)]}));
                        state.focusId = '';
                        this.persist(state);
                    } else this.forget(state);
                }
                else if(state.status !== 'recognizing') this.persist(state);
            }
            this.active = null;
            this.panel?.remove(); this.imageOverlay?.remove(); this.overlay?.remove(); this.extraction?.remove();
            this.panel = this.imageOverlay = this.overlay = this.extraction = null;
            cancelAnimationFrame(this.frame);
        }
        current(state){ return this.adapter.isCurrent(state.source); }
        refresh(state){
            this.adapter.stageChanged?.(state);
            if(this.active === state) this.render();
        }
        mount(){
            this.panel = document.createElement('section');
            this.panel.className = 'canvas-text-editor';
            this.panel.setAttribute('role', 'dialog');
            this.panel.setAttribute('aria-label', '编辑文字');
            this.panel.addEventListener('pointerdown', event => event.stopPropagation());
            this.panel.addEventListener('wheel', event => event.stopPropagation());
            this.panel.addEventListener('keydown', event => event.stopPropagation());
            document.body.appendChild(this.panel);
            this.imageOverlay = document.createElement('div');
            this.imageOverlay.className = 'canvas-text-source-clip';
            document.body.appendChild(this.imageOverlay);
            this.overlay = document.createElement('div');
            this.overlay.className = 'canvas-text-region-overlay';
            this.imageOverlay.appendChild(this.overlay);
            this.extraction = createExtractionIndicator();
            this.imageOverlay.appendChild(this.extraction);
            this.render();
            this.position(true);
            const tick = () => {
                if(!this.active) return;
                if(!this.current(this.active)){ this.close(); return; }
                this.position(); this.frame = requestAnimationFrame(tick);
            };
            this.frame = requestAnimationFrame(tick);
        }
        render(){
            const state = this.active;
            if(!state || !this.panel) return;
            const scrollTop = this.panel.querySelector('.canvas-text-scroll')?.scrollTop || 0;
            this.panel.hidden = BUSY.has(state.status) || state.status === 'completed';
            let content;
            if(!state.regions.length) content = `<div class="canvas-text-empty">${state.error ? '识别未完成，请重试。' : '未识别到可编辑文字，请选择文字清晰的图片。'}</div>`;
            else content = `<div class="canvas-text-fields">${state.regions.map((r, index) => `<div class="canvas-text-row ${r.id === state.focusId ? 'active' : ''}" data-region="${escape(r.id)}"><textarea aria-label="文字 ${index + 1}" rows="${Math.min(4, Math.max(1, r.value.split('\n').length))}" ${state.status !== 'editing' ? 'disabled' : ''}>${escape(r.value)}</textarea><small class="canvas-text-remove-hint" ${r.value === '' && r.text !== '' ? '' : 'hidden'}>将删除这段文字并补全背景</small></div>`).join('')}</div>`;
            const action = state.status === 'save_failed' || state.status === 'ready' ? '重试保存' : state.status === 'recoverable' ? '查询任务状态' : state.status === 'failed' ? '返回修改' : !state.regions.length && state.error ? '重新识别' : '立即使用';
            this.panel.innerHTML = `<header><h2>编辑文字</h2><button type="button" class="canvas-text-close" aria-label="关闭文字编辑">×</button></header><div class="canvas-text-scroll">${content}</div><p class="canvas-text-status" aria-live="polite">${escape(buttonStatus(state))}</p><p class="canvas-text-error" role="alert" ${state.error ? '' : 'hidden'}>${escape(state.error)}</p><footer><button type="button" data-cancel>取消</button><button type="button" data-apply>${action}</button></footer>`;
            this.panel.querySelector('.canvas-text-close').onclick = () => this.close();
            this.panel.querySelector('[data-cancel]').onclick = () => this.close();
            this.panel.querySelector('[data-apply]').onclick = () => this.apply();
            this.panel.querySelectorAll('[data-region]').forEach(row => {
                const region = state.regions.find(r => r.id === row.dataset.region);
                const field = row.querySelector('textarea');
                field.onfocus = () => this.focusRegion(region.id);
                field.oninput = () => {
                    region.value = field.value;
                    field.rows = Math.min(4, Math.max(1, field.value.split('\n').length));
                    row.querySelector('.canvas-text-remove-hint').hidden = region.value !== '' || region.text === '';
                    state.error = ''; this.panel.querySelector('.canvas-text-error').hidden = true;
                    this.updateButton(); this.persist(state);
                };
            });
            this.panel.querySelector('.canvas-text-scroll').scrollTop = scrollTop;
            this.updateButton(); this.position();
        }
        updateButton(){
            const state = this.active, button = this.panel?.querySelector('[data-apply]');
            if(!state || !button) return;
            button.disabled = ['recoverable','failed','save_failed','ready'].includes(state.status) ? false : !state.regions.length && state.error ? false : !canApply(state);
            const status = this.panel.querySelector('.canvas-text-status');
            if(status) status.textContent = buttonStatus(state);
        }
        focusRegion(id){
            const state = this.active; state.focusId = id;
            this.panel.querySelectorAll('[data-region]').forEach(row => row.classList.toggle('active', row.dataset.region === id));
            this.position();
        }
        position(initial=false){
            const state = this.active;
            if(!state || !this.panel) return;
            const rect = this.adapter.getRect(state.source);
            if(!rect) return;
            const clip = rect.clip || rect;
            if(this.imageOverlay) Object.assign(this.imageOverlay.style, {left:`${clip.left}px`, top:`${clip.top}px`, width:`${clip.width}px`, height:`${clip.height}px`, borderRadius:clip.borderRadius || '0px'});
            const width = Math.min(240, window.innerWidth - 24);
            if(initial && !this.panel.hidden && rect.right + width + 20 > window.innerWidth){
                this.adapter.makeRoom?.(state.source, width + 20);
                return this.position();
            }
            const height = Math.min(354, window.innerHeight - 24);
            this.panel.style.width = `${width}px`;
            this.panel.style.left = `${clamp(rect.right + 8, 12, window.innerWidth - width - 12)}px`;
            this.panel.style.top = `${clamp(rect.top, 12, Math.max(12, window.innerHeight - height - 12))}px`;
            this.panel.style.maxHeight = `${height}px`;
            const region = state.regions.find(r => r.id === state.focusId);
            const showBox = region && state.status === 'editing';
            this.overlay.hidden = !showBox;
            if(showBox){
                const [x,y,w,h] = region.originalBox || region.box;
                Object.assign(this.overlay.style, {left:`${rect.left - clip.left + x * rect.width}px`, top:`${rect.top - clip.top + y * rect.height}px`, width:`${w * rect.width}px`, height:`${h * rect.height}px`});
            }
            this.extraction.hidden = state.status !== 'recognizing';
            if(!this.extraction.hidden) Object.assign(this.extraction.style, {left:`${rect.left - clip.left}px`, top:`${rect.top - clip.top}px`, width:`${rect.width}px`, height:`${rect.height}px`});
        }
        async recognize(state){
            if(state.work) return;
            state.status = 'recognizing'; state.error = ''; state.work = true; this.refresh(state);
            try {
                const original = await readImage(this.adapter.imageUrl(state.source.url));
                if(!this.current(state)) return;
                // Browser image dimensions include EXIF orientation, as does local compositing.
                assertEditableDimensions(original.naturalWidth, original.naturalHeight);
                const result = await this.adapter.recognize(state.source);
                if(!this.current(state)) return;
                state.width = Number(result.width); state.height = Number(result.height);
                assertEditableDimensions(state.width, state.height);
                state.regions = (result.regions || []).map((r, index) => ({id:String(r.id || `text-${index}`), text:String(r.text), value:String(r.text), box:normalizedBox(r.box), originalBox:normalizedBox(r.box), confidence:r.confidence}));
                state.status = 'editing';
            } catch(error){ state.error = error.message || '识别失败，请重试'; state.status = 'editing'; }
            finally { state.work = false; this.persist(state); this.refresh(state); if(this.active === state) this.position(true); }
        }
        clearGeneration(state){
            if(state.requestId) this.adapter.stageChanged?.({...state, status:'editing'});
            state.taskId = ''; state.requestId = ''; state.generatedUrl = ''; state.blob = null; state.saveRecord = null; state.changePlan = null;
            if(state.previewUrl) URL.revokeObjectURL(state.previewUrl);
            state.previewUrl = '';
        }
        async apply(){
            const state = this.active;
            if(!state || !this.current(state) || BUSY.has(state.status)) return;
            if(['ready','preview','save_failed'].includes(state.status)) return state.blob || state.saveRecord?.file ? this.save(state) : this.preparePreview(state);
            if(state.status === 'recoverable') return this.poll(state);
            if(state.status === 'failed'){ state.status = 'editing'; state.error = ''; this.clearGeneration(state); this.refresh(state); this.persist(state); return; }
            if(!state.regions.length && state.error) return this.recognize(state);
            if(!canApply(state)) return;
            try {
                if(!root.CanvasTextLayout) throw new Error('文字排版组件尚未加载，请刷新后重试');
                state.changePlan = root.CanvasTextLayout.planChanges(state);
                if(!state.changePlan.length) return;
            } catch(error){ state.error = error.message || '文字排版准备失败'; this.refresh(state); return; }
            state.status = 'submitting'; state.error = ''; state.requestId = crypto.randomUUID();
            state.saveRecord = {nodeId:`img_text_${state.requestId}`,taskId:state.requestId}; this.persist(state); this.refresh(state);
            try {
                const task = await this.adapter.submit(state.source, {prompt:editPrompt(state), width:state.width, height:state.height, clientRequestId:state.requestId});
                if(!task.task_id && !task.id) throw new Error('未收到任务编号，请查询任务状态');
                state.taskId = task.task_id || task.id; state.status = 'running'; this.persist(state);
                this.refresh(state);
                await this.poll(state);
            } catch(error){
                state.status = error.definitive ? 'editing' : 'recoverable';
                if(error.definitive) state.requestId = '';
                state.error = `${error.message || '连接中断'}${error.definitive ? '' : '。请查询原任务状态，不会重复生成。'}`;
                this.persist(state); this.refresh(state);
            }
        }
        async poll(state){
            if(state.polling) return;
            state.polling = true; state.status = 'running'; state.error = ''; this.refresh(state);
            const started = Date.now();
            try {
                while(this.current(state)){
                    const task = await this.adapter.query(state.taskId, state.requestId);
                    state.taskId = task.task_id || task.id || state.taskId; this.persist(state);
                    if(!this.current(state)){ state.status = 'recoverable'; return; }
                    if(task.status === 'succeeded'){
                        const output = task.result?.images?.[0];
                        state.generatedUrl = typeof output === 'string' ? output : output?.url;
                        if(!state.generatedUrl) throw new Error('任务完成但未返回图片，请查询原任务');
                        await this.preparePreview(state); return;
                    }
                    if(['failed','interrupted'].includes(task.status)){
                        state.status = 'failed'; state.error = task.error || '生成未完成，输入内容已保留。'; return;
                    }
                    if(task.status === 'submission_unknown'){
                        state.status = 'recoverable'; state.error = task.error || '无法确认云端是否已受理，请先核对原任务，不要重复生成。'; return;
                    }
                    if(Date.now() - started > 1200000) throw new Error('任务等待较久，可稍后查询同一任务');
                    await new Promise(resolve => setTimeout(resolve, 1800));
                }
                state.status = 'recoverable';
            } catch(error){ state.status = 'recoverable'; state.error = error.message || '查询失败，请稍后查询原任务'; }
            finally { state.polling = false; if(!state.saved) this.persist(state); this.refresh(state); }
        }
        async preparePreview(state){
            if(state.preparing || state.saving || state.saved) return;
            if(!this.current(state)) return;
            if(state.saveRecord?.file){ state.status = 'ready'; return this.save(state); }
            state.preparing = true;
            state.status = 'saving'; state.error = ''; this.refresh(state);
            try {
                const blob = await composite(this.adapter.imageUrl(state.source.url), this.adapter.imageUrl(state.generatedUrl), state);
                if(state.previewUrl) URL.revokeObjectURL(state.previewUrl);
                state.blob = blob; state.previewUrl = URL.createObjectURL(blob); state.status = 'ready'; state.error = '';
                await this.save(state);
            } catch(error){
                // A completed cloud generation must remain recoverable when only local preview loading failed.
                state.status = error.geometryMismatch ? 'failed' : 'recoverable';
                state.error = `${error.message || '本地预览加载失败，原图未改动'}${error.geometryMismatch ? '' : '。查询任务状态可重新加载已有结果，不会再次生成。'}`;
            }
            finally { state.preparing = false; }
            if(!state.saved) this.persist(state); this.refresh(state);
        }
        async save(state){
            if(state.saving || state.saved) return;
            if(!this.current(state)){
                state.status = 'save_failed'; state.error = '画布或来源图片已切换，生成结果已保留。回到原图后可重试保存，不会重新生成。';
                this.persist(state); this.refresh(state); return;
            }
            if(!state.blob && !state.saveRecord?.file) return;
            state.saving = true;
            state.status = 'saving'; state.error = ''; state.saveRecord ||= {};
            state.saveRecord.taskId ||= state.requestId || state.taskId;
            state.saveRecord.nodeId ||= `img_text_${state.requestId || state.taskId}`;
            this.persist(state); this.refresh(state);
            try {
                await this.adapter.save(state.source, state.blob, state.width, state.height, state.saveRecord, () => this.persist(state));
                state.status = 'completed'; state.saved = true; this.refresh(state); this.forget(state);
                // Keep only the unchanged source's recognition baseline, never its paid task.
                if(this.current(state) && /^\/assets\/(?:input\/ai_ref_[0-9a-f]{12}|output\/online_[0-9a-f]{16})\.[a-z0-9]+$/i.test(state.source.url)){
                    const baseline = {key:state.key, source:state.source, width:state.width, height:state.height, status:'editing', error:'', focusId:'', regions:state.regions.map(region => ({id:region.id, text:region.text, value:region.text, box:[...(region.originalBox || region.box)], originalBox:[...(region.originalBox || region.box)], confidence:region.confidence}))};
                    this.drafts.set(state.key, baseline); this.persist(baseline);
                }
                if(this.active === state) this.close();
            } catch(error){ state.status = 'save_failed'; state.error = error.message || '保存失败，生成结果和输入已保留'; this.persist(state); this.refresh(state); }
            finally { state.saving = false; }
        }
    }
    const api = {Editor, createExtractionIndicator, normalizedBox, changedRegions, canApply, pixelBox, copyRegionPixels, assertGeometry, editPrompt};
    if(typeof module !== 'undefined' && module.exports) module.exports = api;
    root.CanvasTextEditor = api;
})(typeof window !== 'undefined' ? window : globalThis);
