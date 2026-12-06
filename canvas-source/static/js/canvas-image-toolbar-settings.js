(function(){
    const KEY = 'canvas.imageToolbar.v1';
    let modal = null;
    let draft = null;
    let tools = [];
    let onSave = null;
    let returnFocus = null;
    let textIcon = '';
    let drag = null;
    let scrollDrag = null;
    let dragFrame = null;
    let resizeObserver = null;
    const escape = value => String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
    function defaults(actions){
        return {pinned:actions.filter(action => !['preview','ocr'].includes(action.key)).map(action => action.key), showLabels:true};
    }
    function normalize(value, actions){
        const valid = new Set(actions.map(action => action.key));
        return value && Array.isArray(value.pinned)
            ? {pinned:[...new Set(value.pinned.filter(key => valid.has(key)))], showLabels:value.showLabels !== false}
            : defaults(actions);
    }
    function get(actions){
        try { return normalize(JSON.parse(localStorage.getItem(KEY) || 'null'), actions); }
        catch(_) { return defaults(actions); }
    }
    function icon(tool){
        return tool.key === 'editText' && textIcon ? textIcon : `<i data-lucide="${escape(tool.icon)}"></i>`;
    }
    function stopDragFrame(){
        if(dragFrame !== null) cancelAnimationFrame(dragFrame);
        dragFrame = null;
    }
    function syncScrollbar(){
        if(!modal) return;
        const preview = modal.querySelector('.image-toolbar-custom-preview');
        const bar = modal.querySelector('[data-toolbar-scrollbar]');
        const max = Math.max(0, preview.scrollWidth - preview.clientWidth);
        bar.hidden = max <= 1;
        bar.setAttribute('aria-valuemax', String(Math.round(max)));
        bar.setAttribute('aria-valuenow', String(Math.round(preview.scrollLeft)));
        if(bar.hidden) return;
        const width = bar.clientWidth;
        const thumbWidth = Math.max(28, width * preview.clientWidth / preview.scrollWidth);
        const thumb = bar.querySelector('[data-toolbar-scroll-thumb]');
        thumb.style.width = `${thumbWidth}px`;
        thumb.style.transform = `translateX(${(width - thumbWidth) * preview.scrollLeft / max}px)`;
    }
    function reveal(key){
        const preview = modal.querySelector('.image-toolbar-custom-preview');
        const item = preview.querySelector(`[data-toolbar-item="${key}"]`);
        if(!item) return;
        const bounds = item.getBoundingClientRect(), rect = preview.getBoundingClientRect();
        if(bounds.right > rect.right - 16) preview.scrollLeft += bounds.right - rect.right + 16;
        else if(bounds.left < rect.left + 16) preview.scrollLeft += bounds.left - rect.left - 16;
        syncScrollbar();
    }
    function close(){
        if(!modal) return;
        stopDragFrame();
        resizeObserver?.disconnect();
        resizeObserver = null;
        modal.remove();
        modal = null;
        draft = null;
        drag = null;
        scrollDrag = null;
        document.removeEventListener('keydown', onKey, true);
        if(returnFocus?.isConnected) returnFocus.focus({preventScroll:true});
    }
    function move(key, index){
        const current = draft.pinned.indexOf(key);
        if(current < 0) return;
        index = Math.max(0, Math.min(index, draft.pinned.length - 1));
        if(current === index) return;
        draft.pinned.splice(current, 1);
        draft.pinned.splice(Math.max(0, Math.min(index, draft.pinned.length)), 0, key);
        render();
    }
    function onKey(event){
        if(!modal || event.isComposing) return;
        event.stopPropagation();
        if(event.key === 'Escape'){ event.preventDefault(); close(); return; }
        if(event.key === 'Tab'){
            const controls = [...modal.querySelectorAll('button:not(:disabled), input, [role="scrollbar"]:not([hidden])')];
            const first = controls[0], last = controls.at(-1);
            if(event.shiftKey && document.activeElement === first){event.preventDefault();last?.focus();}
            else if(!event.shiftKey && document.activeElement === last){event.preventDefault();first?.focus();}
        }
        if(event.target.closest?.('[data-toolbar-scrollbar]') && ['ArrowLeft','ArrowRight','PageUp','PageDown','Home','End'].includes(event.key)){
            event.preventDefault();
            const preview = modal.querySelector('.image-toolbar-custom-preview');
            const max = Math.max(0, preview.scrollWidth - preview.clientWidth);
            const step = event.key.startsWith('Page') ? preview.clientWidth : 40;
            preview.scrollLeft = event.key === 'Home' ? 0 : event.key === 'End' ? max : Math.max(0, Math.min(max, preview.scrollLeft + (['ArrowLeft','PageUp'].includes(event.key) ? -step : step)));
            syncScrollbar();
            return;
        }
        const grip = event.target.closest?.('[data-toolbar-grip]');
        if(grip && ['ArrowLeft','ArrowRight'].includes(event.key)){
            event.preventDefault();
            const key = grip.dataset.toolbarGrip;
            move(key, draft.pinned.indexOf(key) + (event.key === 'ArrowLeft' ? -1 : 1));
            modal.querySelector(`[data-toolbar-grip="${key}"]`)?.focus({preventScroll:true});
            reveal(key);
        }
    }
    function render(){
        if(!modal) return;
        const preview = modal.querySelector('.image-toolbar-custom-preview');
        const scroll = preview.scrollLeft;
        preview.classList.toggle('without-labels', !draft.showLabels);
        preview.innerHTML = `<div class="image-toolbar-custom-preview-row">${draft.pinned.map(key => {
            const tool = tools.find(item => item.key === key);
            return `<span class="image-toolbar-custom-item${drag?.moving && drag.key === key ? ' dragging' : ''}" data-toolbar-item="${escape(key)}"><button type="button" class="image-toolbar-preview-tool" data-toolbar-grip="${escape(key)}" aria-label="拖动排序${escape(tool.label)}，或按左右方向键">${icon(tool)}<span class="image-toolbar-preview-label">${escape(tool.label)}</span></button><button type="button" class="image-toolbar-remove" data-toolbar-remove="${escape(key)}" aria-label="从工具栏移除${escape(tool.label)}"><i data-lucide="circle-x"></i></button></span>`;
        }).join('')}<span class="image-toolbar-preview-fixed" title="更多工具"><i data-lucide="ellipsis"></i></span><span class="image-toolbar-preview-fixed" title="下载"><i data-lucide="download"></i></span></div>`;
        preview.scrollLeft = scroll;
        modal.querySelector('.image-toolbar-custom-tools').innerHTML = tools.map(tool => `<button type="button" data-toolbar-pin="${escape(tool.key)}" aria-pressed="${draft.pinned.includes(tool.key)}">${icon(tool)}<span>${escape(tool.label)}</span><i class="image-toolbar-pin" data-lucide="pin"></i></button>`).join('');
        modal.querySelector('[data-toolbar-labels]').checked = draft.showLabels;
        window.lucide?.createIcons({root:modal});
        syncScrollbar();
    }
    function updateDrag(){
        if(!drag?.moving || !modal) return;
        const preview = modal.querySelector('.image-toolbar-custom-preview');
        const rect = preview.getBoundingClientRect();
        if(drag.pointerY < rect.top || drag.pointerY > rect.bottom)return;
        const direction = drag.pointerX < rect.left + 24 ? -1 : drag.pointerX > rect.right - 24 ? 1 : 0;
        const previousScroll = preview.scrollLeft;
        preview.scrollLeft = Math.max(0, Math.min(preview.scrollWidth - preview.clientWidth, previousScroll + direction * 18));
        const others = [...preview.querySelectorAll('[data-toolbar-item]')].filter(item => item.dataset.toolbarItem !== drag.key);
        const index = others.findIndex(item => {
            const bounds = item.getBoundingClientRect();
            return drag.pointerX < bounds.left + bounds.width / 2;
        });
        move(drag.key, index < 0 ? others.length : index);
        modal.querySelector(`[data-toolbar-item="${drag.key}"]`)?.classList.add('dragging');
        syncScrollbar();
        if(direction && preview.scrollLeft !== previousScroll && dragFrame === null){
            dragFrame = requestAnimationFrame(() => {dragFrame = null; updateDrag();});
        }
    }
    function open(actions, save, editIcon=''){
        close();
        tools = actions;
        draft = get(actions);
        onSave = save;
        textIcon = editIcon;
        returnFocus = document.activeElement;
        modal = document.createElement('div');
        modal.className = 'image-toolbar-custom-backdrop';
        modal.innerHTML = `<section class="image-toolbar-custom-dialog" role="dialog" aria-modal="true" aria-labelledby="imageToolbarCustomTitle" aria-describedby="imageToolbarCustomDescription"><header><div><h2 id="imageToolbarCustomTitle">自定义工具栏</h2><p id="imageToolbarCustomDescription">选择你想在编辑栏中使用的工具</p></div><button type="button" data-toolbar-reset aria-label="重置工具栏" title="重置"><i data-lucide="rotate-ccw"></i></button><button type="button" data-toolbar-close aria-label="关闭自定义工具栏"><i data-lucide="x"></i></button></header><div class="image-toolbar-custom-body"><div class="image-toolbar-custom-preview-shell"><div id="imageToolbarCustomPreview" class="image-toolbar-custom-preview" aria-label="工具栏预览"></div><div data-toolbar-scrollbar class="image-toolbar-custom-scrollbar" role="scrollbar" tabindex="0" aria-label="横向滚动工具栏预览" aria-controls="imageToolbarCustomPreview" aria-orientation="horizontal" aria-valuemin="0"><span data-toolbar-scroll-thumb></span></div></div><div class="image-toolbar-custom-tools" aria-label="可固定工具"></div><p class="image-toolbar-custom-error" role="alert"></p></div><footer><label class="image-toolbar-custom-labels"><input type="checkbox" data-toolbar-labels role="switch"><span>显示工具名称</span></label><button type="button" data-toolbar-close>取消</button><button type="button" class="primary" data-toolbar-save>保存</button></footer></section>`;
        document.body.appendChild(modal);
        modal.addEventListener('pointerdown', event => {
            event.stopPropagation();
            if(event.target === modal){close();return;}
            const bar = event.target.closest('[data-toolbar-scrollbar]');
            if(bar && event.button === 0){
                event.preventDefault();
                const preview = modal.querySelector('.image-toolbar-custom-preview');
                const rect = bar.getBoundingClientRect(), thumb = bar.querySelector('[data-toolbar-scroll-thumb]').getBoundingClientRect();
                const max = Math.max(0, preview.scrollWidth - preview.clientWidth);
                const travel = rect.width - thumb.width;
                if(travel <= 0 || !max) return;
                if(!event.target.closest('[data-toolbar-scroll-thumb]')) preview.scrollLeft = Math.max(0, Math.min(max, (event.clientX - rect.left - thumb.width / 2) * max / travel));
                scrollDrag = {id:event.pointerId, x:event.clientX, scroll:preview.scrollLeft, ratio:max / travel};
                bar.focus({preventScroll:true});
                modal.setPointerCapture(event.pointerId);
                syncScrollbar();
                return;
            }
            const item = event.target.closest('[data-toolbar-item]');
            if(!item || event.button !== 0 || event.target.closest('[data-toolbar-remove]'))return;
            event.preventDefault();
            drag = {key:item.dataset.toolbarItem, id:event.pointerId, x:event.clientX, y:event.clientY, moving:false, order:[...draft.pinned]};
            item.querySelector('[data-toolbar-grip]')?.focus({preventScroll:true});
            modal.setPointerCapture(event.pointerId);
        });
        modal.addEventListener('mousedown', event => event.stopPropagation());
        modal.addEventListener('wheel', event => event.stopPropagation(), {passive:true});
        modal.addEventListener('click', event => {
            event.stopPropagation();
            const button = event.target.closest('button');
            if(!button) return;
            if(button.hasAttribute('data-toolbar-close')){close();return;}
            if(button.hasAttribute('data-toolbar-save')){
                try {localStorage.setItem(KEY, JSON.stringify(draft));}
                catch(_) {modal.querySelector('.image-toolbar-custom-error').textContent = '无法保存设置，请检查浏览器存储后重试。';return;}
                const callback = onSave;
                close();
                callback?.();
                return;
            }
            let added = '';
            if(button.hasAttribute('data-toolbar-reset')) draft = defaults(tools);
            else {
                const key = button.dataset.toolbarRemove || button.dataset.toolbarPin;
                if(!key) return;
                if(!draft.pinned.includes(key)) added = key;
                draft.pinned = draft.pinned.includes(key) ? draft.pinned.filter(value => value !== key) : [...draft.pinned, key];
            }
            render();
            if(added) reveal(added);
        });
        modal.addEventListener('change', event => {
            if(!event.target.matches('[data-toolbar-labels]'))return;
            draft.showLabels = event.target.checked;
            render();
        });
        modal.addEventListener('pointermove', event => {
            if(scrollDrag?.id === event.pointerId){
                event.preventDefault();
                event.stopPropagation();
                const preview = modal.querySelector('.image-toolbar-custom-preview');
                preview.scrollLeft = Math.max(0, Math.min(preview.scrollWidth - preview.clientWidth, scrollDrag.scroll + (event.clientX - scrollDrag.x) * scrollDrag.ratio));
                syncScrollbar();
                return;
            }
            if(!drag || drag.id !== event.pointerId)return;
            event.preventDefault();
            event.stopPropagation();
            if(!drag.moving && Math.hypot(event.clientX-drag.x,event.clientY-drag.y) < 5)return;
            drag.moving = true;
            drag.pointerX = event.clientX;
            drag.pointerY = event.clientY;
            updateDrag();
        });
        const finishDrag = event => {
            if(scrollDrag?.id === event.pointerId){
                scrollDrag = null;
                if(modal.hasPointerCapture(event.pointerId))modal.releasePointerCapture(event.pointerId);
                return;
            }
            if(!drag || drag.id !== event.pointerId)return;
            stopDragFrame();
            const previous = drag;
            drag = null;
            const rect = modal.querySelector('.image-toolbar-custom-preview').getBoundingClientRect();
            if(event.type !== 'pointerup' || event.clientY < rect.top || event.clientY > rect.bottom) draft.pinned = previous.order;
            if(modal.hasPointerCapture(previous.id))modal.releasePointerCapture(previous.id);
            if(previous.moving)render();
        };
        modal.addEventListener('pointerup', finishDrag);
        modal.addEventListener('pointercancel', finishDrag);
        modal.addEventListener('lostpointercapture', finishDrag);
        const preview = modal.querySelector('.image-toolbar-custom-preview');
        preview.addEventListener('scroll', syncScrollbar, {passive:true});
        if(window.ResizeObserver){
            resizeObserver = new window.ResizeObserver(syncScrollbar);
            resizeObserver.observe(preview);
        }
        document.addEventListener('keydown', onKey, true);
        render();
        modal.querySelector('[data-toolbar-close]').focus();
    }
    window.CanvasImageToolbarSettings = {get, open};
})();
