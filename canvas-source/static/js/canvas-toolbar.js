(function(){
    const $ = id => document.getElementById(id);
    let activeMenu = null;
    let activeTrigger = null;
    let shownZoom = '';
    let shownMode = '';
    let openedByHover = false;
    let hoverCloseTimer = null;

    function cancelHoverClose(){
        clearTimeout(hoverCloseTimer);
        hoverCloseTimer = null;
    }

    function scheduleHoverClose(event){
        if(!openedByHover) return;
        if(activeMenu?.contains(event.relatedTarget) || activeTrigger?.contains(event.relatedTarget)) return;
        cancelHoverClose();
        hoverCloseTimer = setTimeout(() => {
            hoverCloseTimer = null;
            if(openedByHover) closeMenu();
        }, 180);
    }

    function closeMenu(restoreFocus=false){
        cancelHoverClose();
        openedByHover = false;
        const trigger = activeTrigger;
        if(activeMenu?.id === 'createMenu') closeCreateMenu();
        else activeMenu?.classList.remove('open');
        trigger?.setAttribute('aria-expanded', 'false');
        activeMenu = null;
        activeTrigger = null;
        if(restoreFocus) trigger?.focus({preventScroll:true});
    }

    function positionMenu(){
        if(!activeMenu || !activeTrigger) return;
        if(activeMenu.id === 'createMenu'){
            const rect = activeTrigger.getBoundingClientRect();
            // Reset the previous workspace limits before measuring after a resize.
            activeMenu.style.maxWidth = '';
            activeMenu.style.maxHeight = '';
            positionCanvasContextMenu(activeMenu, rect.left + rect.width / 2 - activeMenu.offsetWidth / 2,
                rect.top - activeMenu.offsetHeight - 8);
            return;
        }
        const rect = activeTrigger.getBoundingClientRect();
        const width = activeMenu.offsetWidth;
        const height = activeMenu.offsetHeight;
        const left = Math.max(10, Math.min(window.innerWidth - width - 10, rect.left + rect.width / 2 - width / 2));
        const top = Math.max(58, rect.top - height - 10);
        activeMenu.style.left = `${left}px`;
        activeMenu.style.top = `${top}px`;
    }

    function menuItems(){
        return activeMenu ? [...activeMenu.querySelectorAll('button:not(:disabled)')] : [];
    }

    function adoptContextMenu(){
        if(activeMenu) return;
        const menu = $('createMenu');
        if(menu?.classList.contains('open')) activeMenu = menu;
    }

    function openMenu(trigger, keyboard=false, hover=false){
        const menu = $(trigger.dataset.canvasMenu);
        if(!menu) return;
        if(activeMenu === menu && menu.classList.contains('open')) {
            cancelHoverClose();
            if(hover) return;
            if(openedByHover){
                openedByHover = false;
                if(keyboard) menuItems()[0]?.focus({preventScroll:true});
            } else closeMenu(true);
            return;
        }
        closeMenu();
        if(menu.id === 'createMenu') {
            const rect = $('board').getBoundingClientRect();
            openCreateMenu(rect.left + rect.width / 2, rect.top + rect.height / 2);
        } else {
            closeCreateMenu();
            menu.classList.add('open');
        }
        activeMenu = menu;
        activeTrigger = trigger;
        openedByHover = hover;
        trigger.setAttribute('aria-expanded', 'true');
        window.StudioTooltip?.hide();
        positionMenu();
        if(keyboard) menuItems()[0]?.focus({preventScroll:true});
    }

    function updateZoom(scale){
        const value = Number(scale);
        if(!Number.isFinite(value) || value <= 0) return;
        const label = `${Math.round(value * 100)}%`;
        if(label === shownZoom) return;
        shownZoom = label;
        const output = $('canvasZoomPercent');
        if(output) output.textContent = label;
    }

    function updateMode(mode){
        const select = mode === 'select';
        $('canvasPanModeBtn')?.setAttribute('aria-checked', String(!select));
        $('canvasSelectModeBtn')?.setAttribute('aria-checked', String(select));
        if(shownMode === mode) return;
        shownMode = mode;
        const button = $('canvasPointerToggle');
        if(!button) return;
        const label = select ? '框选模式 (V)' : '平移模式 (H)';
        button.setAttribute('aria-label', label);
        if(window.StudioTooltip?.set) window.StudioTooltip.set(button, label);
        else button.setAttribute('title', label);
        button.innerHTML = `<i data-lucide="${select ? 'mouse-pointer-2' : 'hand'}"></i>`;
        window.lucide?.createIcons({root:button});
    }

    function bind(){
        document.querySelectorAll('[data-canvas-menu]').forEach(trigger => {
            if(trigger.id === 'canvasCreateToggle'){
                trigger.addEventListener('pointerenter', event => {
                    if(event.pointerType === 'touch' || event.buttons) return;
                    cancelHoverClose();
                    openMenu(trigger, false, true);
                });
                trigger.addEventListener('pointerleave', scheduleHoverClose);
            }
            trigger.addEventListener('click', event => {
                event.stopPropagation();
                openMenu(trigger, event.detail === 0);
            });
            trigger.addEventListener('keydown', event => {
                if(!['ArrowDown','ArrowUp'].includes(event.key)) return;
                event.preventDefault(); event.stopPropagation();
                openedByHover = false;
                cancelHoverClose();
                if(activeTrigger !== trigger) openMenu(trigger, true);
                const items = menuItems();
                (event.key === 'ArrowUp' ? items.at(-1) : items[0])?.focus({preventScroll:true});
            });
        });
        document.querySelectorAll('.canvas-dock-menu').forEach(menu => {
            if(menu.id === 'createMenu'){
                menu.addEventListener('pointerenter', cancelHoverClose);
                menu.addEventListener('pointerleave', scheduleHoverClose);
                menu.addEventListener('focusin', () => { openedByHover = false; cancelHoverClose(); });
            }
            menu.querySelectorAll('button').forEach(button => {
                button.setAttribute('type', 'button');
                if(!button.getAttribute('role')) button.setAttribute('role', 'menuitem');
            });
            menu.addEventListener('click', event => {
                if(event.target.closest('button:not(:disabled)')) {
                    const restoreFocus = event.detail === 0 && menu.contains(document.activeElement)
                        && !document.querySelector('[class*="-modal"].open, .output-lightbox.open');
                    closeMenu(restoreFocus);
                }
                event.stopPropagation();
            });
        });
        document.querySelectorAll('.canvas-dock,.canvas-dock-menu').forEach(surface => {
            surface.addEventListener('mousedown', event => event.stopPropagation());
            surface.addEventListener('pointerdown', event => event.stopPropagation());
            surface.addEventListener('wheel', event => event.stopPropagation(), {passive:true});
            surface.addEventListener('keydown', event => {
                if((event.key === 'Enter' || event.key === ' ') && !event.ctrlKey && !event.metaKey) event.stopPropagation();
            });
        });
        $('quickToolbar')?.querySelector('.toolbar-toggle')?.addEventListener('click', () => closeMenu());
        document.addEventListener('pointerdown', event => {
            adoptContextMenu();
            if(activeMenu && !activeMenu.contains(event.target) && !activeTrigger?.contains(event.target)) closeMenu();
        }, true);
        document.addEventListener('keydown', event => {
            adoptContextMenu();
            if(!activeMenu || !activeMenu.classList.contains('open') || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
            if(event.key === 'Tab') { closeMenu(true); return; }
            if(event.key === 'Escape') {
                event.preventDefault(); event.stopPropagation(); closeMenu(true); return;
            }
            const items = menuItems();
            const index = items.indexOf(document.activeElement);
            if(index < 0) return;
            if(!['ArrowDown','ArrowUp','Home','End','Enter',' '].includes(event.key)) { event.stopPropagation(); return; }
            event.preventDefault(); event.stopPropagation();
            if(event.key === 'Enter' || event.key === ' ') { items[index].click(); return; }
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
                : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
            items[next]?.focus({preventScroll:true});
        }, true);
        window.addEventListener('resize', positionMenu);
        window.addEventListener('canvas-workspace-resize', () => closeMenu());
        window.addEventListener('blur', () => { if(openedByHover) closeMenu(); });
        document.addEventListener('visibilitychange', () => { if(document.hidden && openedByHover) closeMenu(); });
        updateZoom(typeof viewport !== 'undefined' ? viewport.scale : 1);
        updateMode(typeof canvasInteractionMode !== 'undefined' ? canvasInteractionMode : 'pan');
    }

    window.CanvasToolbar = {updateZoom, updateMode, close:closeMenu, zoomTo100(){
        const scale = typeof viewport !== 'undefined' ? Number(viewport.scale) : 1;
        if(Number.isFinite(scale) && scale > 0) zoomCanvasBy(1 / scale);
    }};
    if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
    else bind();
})();
