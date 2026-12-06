(function(){
    const KEY = 'studio_theme';
    const LEGACY_KEY = 'canvas_theme';
    const APPEARANCE_KEY = 'studio_appearance';
    const SCALE_KEY = 'studio_ui_scale_mode';
    const SCALE_OPTIONS = ['auto', '60', '65', '70', '75', '80', '85', '90', '95', '100', '115', '125', '140'];
    const TOOLTIP_ATTR = 'data-workbench-tooltip';
    const TOOLTIP_ID = 'studio-workbench-tooltip';
    let tooltipEl = null;
    let tooltipTarget = null;
    let tooltipTimer = null;
    let tooltipObserver = null;
    let tooltipPointer = null;
    let tooltipMode = null;
    let tooltipFrame = null;
    let tooltipInputMode = 'pointer';
    let railPress = null;
    let dangerObserver = null;
    const sharedStyleQuery = new URL(document.currentScript?.src || location.href, location.href).search;
    let numberObserver = null;

    function ensureThemePaletteStyle(){
        if(document.getElementById('studio-theme-palette')) return;
        const style=document.createElement('style');style.id='studio-theme-palette';
        style.textContent=`
            :root {
                --studio-light-bg:#fff; --studio-light-sidebar:#f9f9f9;
                --studio-light-panel:#fff; --studio-light-input:#f9f9f9; --studio-light-hover:color-mix(in oklab,#1a1c1f 5%,transparent); --studio-light-composer:#fff;
                --studio-light-line:color-mix(in oklab,#1a1c1f 8%,transparent); --studio-light-line-strong:color-mix(in oklab,#1a1c1f 16%,transparent);
                --studio-light-text:#1a1c1f; --studio-light-muted:color-mix(in oklab,#1a1c1f 70%,transparent); --studio-light-faint:color-mix(in oklab,#1a1c1f 50%,transparent);
                --studio-light-strong:#1a1c1f; --studio-light-strong-hover:#383838; --studio-light-on-strong:#fff;
                --studio-menu-item-radius:8px; --studio-menu-item-height:32px;
                --studio-menu-description-size:12px; --studio-icon-size:18px; --studio-icon-stroke:1.65;
            }
            html.studio-theme-dark,html.theme-dark,body.studio-theme-dark,body.theme-dark {
                --studio-dark-bg:#181818; --studio-dark-sidebar:#000;
                --studio-dark-panel:#282828; --studio-dark-input:#212121; --studio-dark-hover:color-mix(in oklab,#fff 8%,transparent); --studio-dark-composer:#282828;
                --studio-dark-line:color-mix(in oklab,#dfdfdf 8%,transparent); --studio-dark-line-strong:color-mix(in oklab,#dfdfdf 16%,transparent);
                --studio-dark-text:#dfdfdf; --studio-dark-muted:color-mix(in oklab,#fff 70%,transparent); --studio-dark-faint:color-mix(in oklab,#fff 50%,transparent);
                --studio-dark-strong:#ededed; --studio-dark-strong-hover:#fff; --studio-dark-on-strong:#171717;
            }
            html[data-studio-font] body,
            html[data-studio-font] body :where(div,span,dialog,p,label,button,input,textarea,select,option,h1,h2,h3,h4,h5,h6,a,li,td,th,summary,small,strong,em):not(:where(pre *,code *,kbd *,samp *,.cm-editor,.cm-editor *,.xterm,.xterm *,.monaco-editor,.monaco-editor *,[class*="codicon"],svg *)) { font-family:var(--studio-font)!important; }
            html[data-studio-font] body :is(button,input,textarea,select,[tabindex]):focus-visible { outline-color:var(--studio-accent); }
            html[data-studio-content-font] body .bubble :where(.chat-markdown,.chat-markdown *):not(:where(pre,pre *,code,code *,kbd,kbd *,svg,svg *)) { font-family:var(--studio-content-font)!important; }
            html[data-studio-code-font] body :is(.bubble pre,.bubble code,.bubble pre *,.bubble code *,.la-step-output,.la-tool-json,.la-turn-diff pre,.la-turn-diff pre *,.pw-diff,.pw-diff *,.cm-scroller,.cm-content,.cm-gutters):not(.wb-md-rich-editor *) { font-family:var(--studio-code-font)!important; }
            :where(button:enabled,summary,[role="button"]:not([aria-disabled="true"]),[role="menuitem"]:not([aria-disabled="true"]),a[href],input[type="checkbox"]:enabled,input[type="radio"]:enabled) { cursor:var(--cursor-interaction,pointer); }
            html[data-studio-reduced-motion="true"],html[data-studio-reduced-motion="true"] *,
            html[data-studio-reduced-motion="true"] *::before,html[data-studio-reduced-motion="true"] *::after {
                animation-duration:.01ms!important; animation-iteration-count:1!important;
                transition-duration:.01ms!important; scroll-behavior:auto!important;
            }
            ::selection { background:color-mix(in srgb,var(--studio-accent,#3b82f6) 25%,transparent); }
        `;
        document.head.appendChild(style);
    }

    function ensureSharedScrollbarStyle(){
        if(document.getElementById('studio-workbench-scrollbars')) return;
        const link = document.createElement('link');
        link.id = 'studio-workbench-scrollbars';
        link.rel = 'stylesheet';
        link.href = '/static/css/workbench-scrollbars.css' + sharedStyleQuery;
        document.head.appendChild(link);
    }

    function ensureToolFoundationStyle(){
        const page=location.pathname.split('/').pop().replace(/\.html$/,'');
        if(!['online','zimage','klein','enhance','angle','smart-image-editor','ai-singer','ai-singer-b','douyin-video-downloader','wechat-channel-downloader','video-downloader','cross-border','skill-market','chat-skills','asset-manager','api-settings','comfyui-settings'].includes(page)) return;
        document.documentElement.dataset.studioTools=page;
        if(document.getElementById('studio-workbench-foundation')) return;
        const link=document.createElement('link');link.id='studio-workbench-foundation';link.rel='stylesheet';
        link.href='/static/css/workbench-foundation.css'+sharedStyleQuery;
        document.head.appendChild(link);
    }

    function ensureNumberStyle(){
        if(document.getElementById('studio-workbench-number-style')) return;
        const style = document.createElement('style');
        style.id = 'studio-workbench-number-style';
        style.textContent = `
            :root { --studio-number-text:var(--studio-light-muted); --studio-number-hover:var(--studio-light-hover); --studio-number-focus:var(--studio-light-text); }
            html.studio-theme-dark, html.theme-dark { --studio-number-text:var(--studio-dark-muted); --studio-number-hover:var(--studio-dark-hover); --studio-number-focus:var(--studio-dark-text); }
            .workbench-number-control { position:relative; display:inline-grid; width:100%; min-width:0; max-width:100%; vertical-align:middle; }
            html body input.workbench-number-input { box-sizing:border-box; min-width:0; max-width:100%; padding-right:29px !important; appearance:textfield; -moz-appearance:textfield; }
            input.workbench-number-input::-webkit-inner-spin-button,
            input.workbench-number-input::-webkit-outer-spin-button { -webkit-appearance:none; margin:0; }
            html body .workbench-number-buttons { position:absolute; top:3px; bottom:3px; right:8px; display:grid; grid-template-rows:1fr 1fr; width:18px; min-width:0; gap:1px; }
            html body .workbench-number-control .workbench-number-step {
                appearance:none; display:flex; align-items:center; justify-content:center;
                width:18px; min-width:0; max-width:18px; height:auto; min-height:0; max-height:none;
                padding:0; margin:0; border:0; border-radius:4px; line-height:1;
                background:transparent; color:var(--studio-number-text); box-shadow:none; cursor:var(--cursor-interaction,pointer);
            }
            html body .workbench-number-control .workbench-number-step::before { content:''; display:block; width:5px; height:5px; border:solid currentColor; border-width:1.5px 1.5px 0 0; transform:translateY(1px) rotate(-45deg); }
            html body .workbench-number-control .workbench-number-step[data-number-direction="down"]::before { transform:translateY(-1px) rotate(135deg); }
            html body .workbench-number-control .workbench-number-step:hover:not(:disabled) { background:var(--studio-number-hover); }
            html body .workbench-number-control .workbench-number-step:focus-visible { outline:1px solid var(--studio-number-focus); outline-offset:1px; }
            html body .workbench-number-control .workbench-number-step:disabled { opacity:.3; cursor:default; }
            .workbench-number-control:has(>input[hidden]),
            .workbench-number-control:has(>input.size-custom) { display:none; }
            .size-field.custom .workbench-number-control:has(>input.size-custom),
            .size-pair .workbench-number-control:has(>input.size-custom) { display:inline-grid; }
            .image-edit-tools .workbench-number-control { width:64px; flex:0 0 64px; }
        `;
        document.head.appendChild(style);
    }

    function syncNumberButtons(input){
        const wrapper = input.closest('.workbench-number-control');
        if(!wrapper) return;
        const disabled = input.type !== 'number' || input.matches(':disabled') || input.readOnly || input.step === 'any';
        wrapper.querySelectorAll('.workbench-number-step').forEach(button => { button.disabled = disabled; });
    }

    function enhanceNumberInput(input){
        if(!(input instanceof HTMLInputElement)) return;
        if(input.type !== 'number') { syncNumberButtons(input); return; }
        if(input.matches('.loop-number-input,[data-loop-number-input],.pr-settings-input,.pr-strength-input,[class*="spin-button"]')) return;
        if(location.pathname.endsWith('/zimage.html') && input.matches('#width,#height')) return;
        if(input.closest('.workbench-number-control')) { syncNumberButtons(input); return; }
        if(!input.parentNode) return;
        const wrapper = document.createElement('span');
        wrapper.className = 'workbench-number-control';
        const buttons = document.createElement('span');
        buttons.className = 'workbench-number-buttons';
        ['up', 'down'].forEach(direction => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'workbench-number-step';
            button.dataset.numberDirection = direction;
            button.tabIndex = -1;
            button.setAttribute('aria-label', direction === 'up' ? '增加 / Increase' : '减少 / Decrease');
            buttons.appendChild(button);
        });
        input.parentNode.insertBefore(wrapper, input);
        wrapper.appendChild(input);
        wrapper.appendChild(buttons);
        input.classList.add('workbench-number-input');
        syncNumberButtons(input);
    }

    function refreshNumberControls(root=document){
        ensureNumberStyle();
        if(root instanceof HTMLInputElement) enhanceNumberInput(root);
        root?.querySelectorAll?.('input[type="number"]').forEach(enhanceNumberInput);
    }

    function handleNumberButton(event){
        const button = event.target?.closest?.('.workbench-number-step');
        if(!button) return;
        const input = button.closest('.workbench-number-control')?.querySelector('input');
        if(!input) return;
        event.preventDefault();
        event.stopPropagation();
        syncNumberButtons(input);
        if(button.disabled) return;
        if(event.type === 'pointerdown') input.focus({preventScroll:true});
        if(event.type !== 'click') return;
        const before = input.value;
        try {
            if(button.dataset.numberDirection === 'up') input.stepUp();
            else input.stepDown();
        } catch(error) {
            if(error.name === 'InvalidStateError') return;
            throw error;
        }
        if(input.value === before) return;
        input.dispatchEvent(new Event('input', {bubbles:true}));
        input.dispatchEvent(new Event('change', {bubbles:true}));
    }

    function bindNumberControls(){
        if(numberObserver) return;
        refreshNumberControls(document);
        ['pointerdown', 'mousedown', 'click', 'dblclick'].forEach(type => document.addEventListener(type, handleNumberButton, true));
        numberObserver = new MutationObserver(records => {
            records.forEach(record => {
                if(record.type === 'attributes') {
                    if(record.target instanceof HTMLInputElement) enhanceNumberInput(record.target);
                    else if(record.target.tagName === 'FIELDSET') record.target.querySelectorAll('input[type="number"]').forEach(syncNumberButtons);
                    return;
                }
                record.addedNodes?.forEach(node => {
                    if(node instanceof Element) refreshNumberControls(node);
                });
            });
        });
        numberObserver.observe(document.documentElement, {subtree:true, childList:true, attributes:true, attributeFilter:['disabled', 'readonly', 'step', 'type']});
    }

    function ensureTooltipStyle(){
        if(document.getElementById('studio-workbench-tooltip-style')) return;
        const style = document.createElement('style');
        style.id = 'studio-workbench-tooltip-style';
        style.textContent = `
            .studio-workbench-tooltip {
                --studio-tooltip-bg:#202020;
                --studio-tooltip-text:#fff;
                --studio-tooltip-line:rgba(255,255,255,.16);
                --studio-tooltip-shadow:rgba(0,0,0,.28);
                position:fixed;
                z-index:2147483000;
                left:0;
                top:0;
                max-width:min(280px, calc(100vw - 16px));
                padding:6px 9px;
                border:1px solid var(--studio-tooltip-line);
                border-radius:9px;
                background:var(--studio-tooltip-bg);
                color:var(--studio-tooltip-text);
                box-shadow:0 12px 28px var(--studio-tooltip-shadow);
                font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
                font-size:11px;
                font-weight:500;
                line-height:1.3;
                letter-spacing:0;
                white-space:normal;
                overflow-wrap:anywhere;
                pointer-events:none;
                opacity:0;
                visibility:hidden;
                transform:translateY(2px);
                transition:opacity .14s ease, transform .14s ease, visibility .14s ease;
            }
            .studio-workbench-tooltip.is-visible {
                opacity:1;
                visibility:visible;
                transform:translateY(0);
            }
            .studio-workbench-tooltip[data-chat-header] {
                inset:auto; margin:0; padding:5px 12px; border:1px solid color-mix(in oklab,currentColor 5%,transparent);
                border-radius:16px; background:#1a1c1f; color:#fff; box-shadow:0 8px 18px #0f172a33;
                font-family:var(--studio-font,Inter,"Segoe UI",sans-serif); font-size:13px; font-weight:430; line-height:18px;
                letter-spacing:-.15px; text-align:center; user-select:none; transform:none; transition:none;
                pointer-events:auto; zoom:var(--studio-ui-scale,1);
            }
            html:is(.studio-theme-dark,.theme-dark) .studio-workbench-tooltip[data-chat-header] {background:#181818; color:#dfdfdf;}
            html.studio-theme-dark .studio-workbench-tooltip,
            html.theme-dark .studio-workbench-tooltip {
                --studio-tooltip-bg:var(--studio-dark-strong);
                --studio-tooltip-text:var(--studio-dark-on-strong);
                --studio-tooltip-line:rgba(23,23,23,.18);
                --studio-tooltip-shadow:rgba(0,0,0,.34);
            }
        `;
        document.head.appendChild(style);
    }

    function ensureDangerStyle(){
        if(document.getElementById('studio-workbench-danger-style')) return;
        const style = document.createElement('style');
        style.id = 'studio-workbench-danger-style';
        style.textContent = `
            :root {
                --studio-danger-control-bg:rgba(255,255,255,.92);
                --studio-danger-control-text:var(--studio-light-faint);
                --studio-danger-control-line:var(--studio-light-line);
                --studio-danger-control-shadow:rgba(0,0,0,.12);
                --studio-danger-control-hover-bg:#fee2e2;
                --studio-danger-control-hover-text:#dc2626;
                --studio-danger-control-hover-line:#fecaca;
                --studio-danger-control-focus:rgba(220,38,38,.3);
                --studio-danger-control-confirm-bg:rgba(220,38,38,.1);
            }
            html.studio-theme-dark,
            html.theme-dark {
                --studio-danger-control-bg:rgba(26,26,26,.86);
                --studio-danger-control-text:var(--studio-dark-muted);
                --studio-danger-control-line:rgba(170,170,170,.28);
                --studio-danger-control-shadow:rgba(0,0,0,.3);
                --studio-danger-control-hover-bg:rgba(248,113,113,.22);
                --studio-danger-control-hover-text:#fecaca;
                --studio-danger-control-hover-line:rgba(248,113,113,.36);
                --studio-danger-control-focus:rgba(248,113,113,.32);
                --studio-danger-control-confirm-bg:rgba(248,113,113,.16);
            }
            html body .workbench-danger-control.workbench-danger-control.workbench-danger-control {
                color:var(--studio-danger-control-text);
                border-color:var(--studio-danger-control-line);
                background:var(--studio-danger-control-bg);
                box-shadow:none;
                transition:opacity .14s ease, color .14s ease, border-color .14s ease, background .14s ease, box-shadow .14s ease, transform .14s ease;
            }
            html body .workbench-danger-control.workbench-danger-control.workbench-danger-control:hover {
                color:var(--studio-danger-control-hover-text);
                border-color:var(--studio-danger-control-hover-line);
                background:var(--studio-danger-control-hover-bg);
                transform:translateY(-1px);
            }
            html body .workbench-danger-control.workbench-danger-control.workbench-danger-control:active {
                transform:translateY(0) scale(.98);
            }
            html body .workbench-danger-control.workbench-danger-control.workbench-danger-control:focus-visible {
                outline:0;
                border-color:var(--studio-danger-control-hover-line);
                box-shadow:0 0 0 3px var(--studio-danger-control-focus), 0 8px 18px var(--studio-danger-control-shadow);
            }
            html body .workbench-danger-control.workbench-danger-control.workbench-danger-control:disabled,
            html body .workbench-danger-control.workbench-danger-control.workbench-danger-control[aria-disabled="true"] {
                opacity:.45;
                cursor:not-allowed;
                pointer-events:none;
                transform:none;
                color:var(--studio-danger-control-text);
                border-color:var(--studio-danger-control-line);
                background:var(--studio-danger-control-bg);
                box-shadow:none;
            }
            html body .workbench-danger-control.workbench-danger-control.workbench-danger-icon {
                width:26px;
                min-width:26px;
                height:26px;
                min-height:26px;
                flex:0 0 26px;
                padding:0;
                border-width:1px;
                border-style:solid;
                border-radius:10px;
                display:inline-flex;
                align-items:center;
                justify-content:center;
                gap:0;
                line-height:1;
                box-shadow:0 8px 18px var(--studio-danger-control-shadow);
                backdrop-filter:blur(10px);
                -webkit-backdrop-filter:blur(10px);
            }
            html body .workbench-danger-control.workbench-danger-control.workbench-danger-icon svg,
            html body .workbench-danger-control.workbench-danger-control.workbench-danger-icon i {
                width:14px;
                height:14px;
                min-width:14px;
                min-height:14px;
                stroke-width:2.4;
            }
            html body .workbench-danger-control.workbench-danger-control.workbench-danger-text {
                border-width:1px;
                border-style:solid;
            }
            html body .workbench-danger-control.workbench-danger-control.workbench-danger-confirm,
            html body .workbench-danger-control.workbench-danger-control.detail-confirm {
                color:var(--studio-danger-control-hover-text);
                border-color:var(--studio-danger-control-hover-line);
                background:var(--studio-danger-control-confirm-bg);
            }
        `;
        document.head.appendChild(style);
    }

    function dangerControlText(button){
        return String(button?.textContent || '').replace(/\s+/g, ' ').trim();
    }

    function isDangerControl(button){
        if(!(button instanceof HTMLButtonElement)) return false;
        if(button.matches('.link-delete,.ws-trash-entry,[class*="delete-no"],[data-workbench-nondestructive]')) return false;
        if(button.querySelector('[data-lucide="trash-2"]')) return true;
        if(/^(?:取消|cancel)$/i.test(dangerControlText(button))) return false;
        const signature = [
            button.id,
            button.className,
            button.getAttribute('data-act'),
            button.getAttribute('onclick'),
            ...Array.from(button.attributes || [], attr => attr.name.startsWith('data-') ? `${attr.name}=${attr.value}` : '')
        ].join(' ');
        return /(?:delete|remove|purge|danger|clear[-_]?clipboard)/i.test(signature);
    }

    function enhanceDangerControl(button){
        if(!isDangerControl(button)) return;
        button.classList.add('workbench-danger-control');
        button.classList.toggle('workbench-danger-icon', !dangerControlText(button));
        button.classList.toggle('workbench-danger-text', Boolean(dangerControlText(button)));
        button.classList.toggle('workbench-danger-confirm', button.matches('.dialog-danger,.chat-dialog-confirm,.detail-confirm,[class*="delete-yes"],[class*="confirm-yes"]'));
    }

    function refreshDangerControls(root=document){
        ensureDangerStyle();
        if(root instanceof HTMLButtonElement) enhanceDangerControl(root);
        root?.querySelectorAll?.('button').forEach(enhanceDangerControl);
    }

    function bindDangerControls(){
        if(document.documentElement.dataset.workbenchDangerBound === '1') return;
        document.documentElement.dataset.workbenchDangerBound = '1';
        refreshDangerControls(document);
        dangerObserver = new MutationObserver(records => {
            records.forEach(record => record.addedNodes?.forEach(node => {
                if(node instanceof Element) refreshDangerControls(node);
            }));
        });
        dangerObserver.observe(document.documentElement || document, {subtree:true, childList:true});
    }

    function ensureTooltip(){
        if(tooltipEl?.isConnected) return tooltipEl;
        ensureTooltipStyle();
        tooltipEl = document.createElement('div');
        tooltipEl.id = TOOLTIP_ID;
        tooltipEl.className = 'studio-workbench-tooltip';
        tooltipEl.setAttribute('role', 'tooltip');
        tooltipEl.setAttribute('aria-hidden', 'true');
        document.documentElement.appendChild(tooltipEl);
        return tooltipEl;
    }

    function tooltipText(target){
        if(target?.classList?.contains('chat-rail-chat'))return '';
        if((target?.id === 'canvasCreateToggle' || target?.id === 'chatThreadOptionsButton') && target.getAttribute('aria-expanded') === 'true') return '';
        return String(target?.getAttribute?.(TOOLTIP_ATTR) || '').trim();
    }

    function railTooltip(target){
        return target?.matches('#chatActivityRail > [data-rail-tooltip]');
    }

    function dismissAnchoredTooltipOnEscape(event){
        if(event.key!=='Escape' || (!railTooltip(tooltipTarget) && tooltipTarget?.id!=='chatThreadOptionsButton')) return;
        event.preventDefault();event.stopPropagation();hideTooltip();
    }

    function setTooltip(target, text){
        if(!(target instanceof Element) || target.tagName === 'IFRAME') return;
        const value = String(text || '').trim();
        if(value) target.setAttribute(TOOLTIP_ATTR, value);
        else target.removeAttribute(TOOLTIP_ATTR);
        target.removeAttribute('title');
        if(!value && tooltipTarget === target) hideTooltip();
        else if(value && tooltipTarget===target && (target.id==='update-now-btn' || target.hasAttribute('data-reply-i18n-action'))){
            tooltipEl.textContent=value;positionTooltip(target);
        }
    }

    function upgradeTooltipElement(target){
        if(!(target instanceof Element) || target.tagName === 'IFRAME') return;
        const title = String(target.getAttribute('title') || '').trim();
        if(title) setTooltip(target, title);
        else if(target.hasAttribute('title')) target.removeAttribute('title');
    }

    function refreshTooltips(root=document){
        if(root instanceof Element) upgradeTooltipElement(root);
        root?.querySelectorAll?.('[title]').forEach(upgradeTooltipElement);
    }

    function hideTooltip(){
        clearTimeout(tooltipTimer);
        tooltipTimer = null;
        if(tooltipFrame !== null) cancelAnimationFrame(tooltipFrame);
        tooltipFrame = null;
        if(tooltipEl?.hasAttribute('popover')){
            const ids=(tooltipTarget?.getAttribute('aria-describedby') || '').split(/\s+/).filter(id=>id && id!==TOOLTIP_ID);
            if(ids.length) tooltipTarget.setAttribute('aria-describedby', ids.join(' '));
            else tooltipTarget?.removeAttribute('aria-describedby');
            if(tooltipEl.matches(':popover-open')) tooltipEl.hidePopover();
            tooltipEl.removeAttribute('popover');
            delete tooltipEl.dataset.placement;
            delete tooltipEl.dataset.chatHeader;
            if(tooltipEl.parentElement!==document.documentElement) document.documentElement.append(tooltipEl);
        }
        tooltipTarget = null;
        tooltipMode = null;
        if(!tooltipEl) return;
        tooltipEl.classList.remove('is-visible');
        tooltipEl.setAttribute('aria-hidden', 'true');
    }

    function positionTooltip(target, mode=tooltipMode){
        const tooltip = ensureTooltip();
        if(target.id==='chatThreadOptionsButton'){
            const anchor=target.getBoundingClientRect(),tip=tooltip.getBoundingClientRect();
            const scale=tooltip.currentCSSZoom || 1,gap=4*scale,edge=4*scale;
            const above=anchor.top-gap-tip.height>=edge;
            const left=anchor.left+(anchor.width-tip.width)/2;
            const top=above?anchor.top-gap-tip.height:anchor.bottom+gap;
            tooltip.dataset.placement=above?'top-center':'bottom-center';
            tooltip.style.left=Math.max(edge,Math.min(left,window.innerWidth-tip.width-edge))/scale+'px';
            tooltip.style.top=Math.max(edge,Math.min(top,window.innerHeight-tip.height-edge))/scale+'px';
            return;
        }
        if(railTooltip(target)){
            const box=target.getBoundingClientRect(),tip=tooltip.getBoundingClientRect();
            const scale=tooltip.currentCSSZoom || 1;
            const left=Math.min(box.right+2*scale,window.innerWidth-tip.width-8);
            const top=Math.min(box.top+(box.height-tip.height)/2,window.innerHeight-tip.height-8);
            tooltip.style.left=Math.max(8,left)/scale+'px';
            tooltip.style.top=Math.max(8,top)/scale+'px';
            return;
        }
        const width = tooltip.offsetWidth;
        const height = tooltip.offsetHeight;
        const offsetX = 14;
        const offsetY = 18;
        const edge = 8;
        const rect = target.getBoundingClientRect();
        if(target.closest('#canvasViewControls, #quickToolbar')){
            const left = Math.max(edge, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - edge));
            const top = Math.max(edge, rect.top - height - 10);
            tooltip.dataset.placement = 'top-center';
            tooltip.style.left = `${Math.round(left)}px`;
            tooltip.style.top = `${Math.round(top)}px`;
            return;
        }
        const pointerMode = mode === 'pointer' && tooltipPointer;
        const anchorX = pointerMode ? tooltipPointer.x : rect.right;
        const anchorY = pointerMode ? tooltipPointer.y : rect.bottom;
        let horizontal = 'right';
        let vertical = 'bottom';
        let left = anchorX + offsetX;
        let top = anchorY + offsetY;
        if(left + width > window.innerWidth - edge){
            left = anchorX - width - offsetX;
            horizontal = 'left';
        }
        if(top + height > window.innerHeight - edge){
            top = anchorY - height - offsetY;
            vertical = 'top';
        }
        left = Math.max(edge, Math.min(left, window.innerWidth - width - edge));
        top = Math.max(edge, Math.min(top, window.innerHeight - height - edge));
        tooltip.dataset.placement = `${vertical}-${horizontal}`;
        tooltip.style.left = `${Math.round(left)}px`;
        tooltip.style.top = `${Math.round(top)}px`;
    }

    function showTooltip(target, mode=tooltipMode || 'keyboard'){
        if(!target?.isConnected || !tooltipText(target)) return;
        const tooltip = ensureTooltip();
        if(tooltip.hasAttribute('popover')) hideTooltip();
        if(railTooltip(target)){
            if(target.closest('[inert]') || !target.getClientRects().length) return;
            const host=target.closest('dialog[open]') || document.documentElement;
            if(tooltip.parentElement!==host) host.append(tooltip);
            // Pointer hover leaves keyboard focus in the chat iframe.
            document.getElementById('frame-gpt-chat')?.contentWindow?.addEventListener('keydown',dismissAnchoredTooltipOnEscape,true);
            tooltip.dataset.placement='right-center';
            tooltip.setAttribute('popover','manual');
            tooltip.showPopover();
            const description=target.getAttribute('aria-describedby');
            target.setAttribute('aria-describedby',[description,TOOLTIP_ID].filter(Boolean).join(' '));
            mode='rail';
        }else if(target.id==='chatThreadOptionsButton'){
            if(!target.getClientRects().length) return;
            tooltip.dataset.chatHeader='';
            tooltip.setAttribute('popover','manual');
            tooltip.showPopover();
            mode='header';
        }
        tooltipTarget = target;
        tooltipMode = mode;
        tooltip.textContent = tooltipText(target);
        tooltip.classList.remove('is-visible');
        tooltip.setAttribute('aria-hidden', 'false');
        positionTooltip(target, mode);
        requestAnimationFrame(() => {
            if(tooltipTarget === target && target.isConnected) tooltip.classList.add('is-visible');
        });
    }

    function scheduleTooltip(target, delay=320, mode='keyboard'){
        clearTimeout(tooltipTimer);
        if(!target || !tooltipText(target)) return;
        tooltipMode = mode;
        if(target.id==='chatThreadOptionsButton' && mode==='keyboard'){showTooltip(target,mode);return;}
        const hoverDelay=target.id==='chatThreadOptionsButton'?250:railTooltip(target)?150:delay;
        tooltipTimer = setTimeout(() => showTooltip(target, mode), hoverDelay);
    }

    function moveTooltipWithPointer(){
        if(tooltipFrame !== null || tooltipMode !== 'pointer' || !tooltipTarget) return;
        tooltipFrame = requestAnimationFrame(() => {
            tooltipFrame = null;
            if(tooltipMode === 'pointer' && tooltipTarget?.isConnected && tooltipEl?.classList.contains('is-visible')){
                positionTooltip(tooltipTarget, 'pointer');
            }
        });
    }

    function tooltipTargetFromEvent(event){
        return event.target instanceof Element ? event.target.closest(`[${TOOLTIP_ATTR}]`) : null;
    }

    function bindTooltips(){
        if(document.documentElement.dataset.workbenchTooltipBound === '1') return;
        document.documentElement.dataset.workbenchTooltipBound = '1';
        ensureTooltip();
        refreshTooltips(document);
        document.addEventListener('pointerover', event => {
            if(event.pointerType === 'touch') return;
            const target = tooltipTargetFromEvent(event);
            if(!target || target.contains(event.relatedTarget)) return;
            if(target===railPress?.target) return;
            tooltipInputMode = 'pointer';
            tooltipPointer = {x:event.clientX, y:event.clientY};
            scheduleTooltip(target, 320, 'pointer');
        });
        document.addEventListener('pointermove', event => {
            if(event.pointerType === 'touch') return;
            if(railPress && !railPress.target.contains(event.target)) railPress=null;
            tooltipPointer = {x:event.clientX, y:event.clientY};
            moveTooltipWithPointer();
        }, {passive:true});
        document.addEventListener('pointerout', event => {
            if(tooltipTarget?.id==='chatThreadOptionsButton' && (event.target===tooltipEl || tooltipTarget.contains(event.target))){
                if(!tooltipTarget.contains(event.relatedTarget)){
                    clearTimeout(tooltipTimer);
                    tooltipTimer=setTimeout(()=>{
                        if(!tooltipEl.matches(':hover') && !tooltipTarget?.matches(':hover,:focus-visible')) hideTooltip();
                    },150);
                }
                return;
            }
            const target = tooltipTargetFromEvent(event);
            if(!target || target.contains(event.relatedTarget)) return;
            // Reparenting the rail on page navigation can emit a stationary pointerout/over pair.
            if(target===railPress?.target && (event.clientX!==railPress.x || event.clientY!==railPress.y)) railPress=null;
            hideTooltip();
        });
        document.addEventListener('focusin', event => {
            if(tooltipInputMode === 'keyboard') scheduleTooltip(tooltipTargetFromEvent(event), 120, 'keyboard');
        });
        document.addEventListener('focusout', hideTooltip);
        document.addEventListener('pointerdown', event => {
            tooltipInputMode = 'pointer';
            const target=tooltipTargetFromEvent(event);
            railPress=railTooltip(target)?{target,x:event.clientX,y:event.clientY}:null;
            hideTooltip();
        }, true);
        document.addEventListener('click', event => {
            const target=tooltipTargetFromEvent(event);
            if(railTooltip(target) || target?.id==='chatThreadOptionsButton') hideTooltip();
        }, true);
        document.addEventListener('keydown', event => {
            if(event.key === 'Tab'){tooltipInputMode = 'keyboard';railPress=null;}
            dismissAnchoredTooltipOnEscape(event);
            if(event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') hideTooltip();
        }, true);
        document.addEventListener('wheel', hideTooltip, {capture:true, passive:true});
        document.addEventListener('scroll', hideTooltip, {capture:true, passive:true});
        window.addEventListener('resize', hideTooltip, {passive:true});
        window.addEventListener('blur', hideTooltip);
        window.addEventListener('pagehide', hideTooltip);
        document.addEventListener('visibilitychange', () => { if(document.hidden) hideTooltip(); });
        tooltipObserver = new MutationObserver(records => {
            records.forEach(record => {
                if(record.type === 'attributes') upgradeTooltipElement(record.target);
                record.addedNodes?.forEach(node => {
                    if(node instanceof Element) refreshTooltips(node);
                });
            });
        });
        tooltipObserver.observe(document.documentElement || document, {subtree:true, childList:true, attributes:true, attributeFilter:['title']});
    }

    const systemTheme = window.matchMedia?.('(prefers-color-scheme: dark)');
    const systemMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const appearanceFonts = {
        system:'-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei UI","Microsoft YaHei",sans-serif',
        sans:'Inter,"Segoe UI","Microsoft YaHei UI",sans-serif',
        mono:'var(--oai-font-mono,"Cascadia Code",Consolas,"Microsoft YaHei UI",monospace)'
    };
    const appearanceDefaults = {
        light:{background:'#ffffff',foreground:'#1a1c1f',contrast:45,semanticColors:{diffAdded:'#00a240',diffRemoved:'#ba2623',skill:'#924ff7'}},
        dark:{background:'#181818',foreground:'#ffffff',contrast:60,semanticColors:{diffAdded:'#40c977',diffRemoved:'#fa423e',skill:'#ad7bf9'}}
    };
    const advancedDefaults={sansFontSize:14,codeFontSize:12,reducedMotion:'system',diffMarkerStyle:'color',usePointerCursors:false};
    const semanticKeys=['diffAdded','diffRemoved','skill'];
    function savedThemeId(id,mode){
        const menu=window.StudioThemePresets?.[mode];
        return typeof id==='string' && /^[a-z][a-z0-9-]{0,39}$/.test(id) && (!menu || Object.hasOwn(menu,id))?id:'codex';
    }
    function semanticPalette(input){
        return Object.fromEntries(semanticKeys.map(key=>[key,validAppearanceColor(input?.[key])]));
    }
    const namedAccents = {
        blue:{25:'#f6fafe',50:'#e8f3fe',400:'#3a83f7',500:'#2c67c5',700:'#173e76',900:'#0c274a'},
        green:{25:'#effaf3',50:'#def3e5',400:'#53b559',500:'#48a04c',700:'#2c6732',900:'#14361a'},
        yellow:{25:'#fefbee',50:'#fdf6dc',400:'#f6c543',500:'#d9a337',700:'#95611f',900:'#51300c'},
        pink:{25:'#fef8fb',50:'#fdedf4',400:'#f077af',500:'#cf6194',700:'#873e60',900:'#462132'},
        orange:{25:'#fdf5f1',50:'#fbe8db',400:'#ee7c37',500:'#d25e28',700:'#87401d',900:'#45240d'},
        purple:{25:'#f8f5fd',50:'#ede5fc',300:'#a67df2',400:'#8952ee',500:'#7849d1',700:'#4e2f88',900:'#291947'}
    };
    function validAccentPreset(name){return name==='default' || name==='black' || Object.hasOwn(namedAccents,name);}
    const fontRoles=['ui','content','code'];
    const loadedLocalFaces=new Map();
    function validFontStack(value){
        if(typeof value!=='string' || !value.trim() || value.length>512 || /[\x00-\x1f\x7f;{}()<>]/.test(value))return null;
        if(window.CSS?.supports && !window.CSS.supports('font-family',value))return null;
        return value.trim();
    }
    function firstFontFamily(stack){
        const first=stack?.match(/^\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^,]+))/);
        return (first?.[1] ?? first?.[2] ?? first?.[3] ?? '').replace(/\\(.)/g,'$1').trim();
    }
    function selectedFontFace(stack,face){
        if(!stack || !face || !['family','fullName','postscriptName'].every(key=>typeof face[key]==='string' && face[key] && face[key].length<=256 && !/[\x00-\x1f\x7f]/.test(face[key])))return null;
        return firstFontFamily(stack).toLowerCase()===face.family.toLowerCase()?{family:face.family,fullName:face.fullName,postscriptName:face.postscriptName}:null;
    }
    function cleanFonts(raw){
        const fonts={};
        for(const role of fontRoles){
            fonts[role]=validFontStack(raw?.[role]);
            fonts[role+'Face']=selectedFontFace(fonts[role],raw?.[role+'Face']);
        }
        return fonts;
    }
    function quoteFont(name){return '"'+name.replaceAll('\\','\\\\').replaceAll('"','\\"')+'"';}
    function cssFont(fonts,role){
        const face=fonts[role+'Face'];
        if(!face)return fonts[role];
        return quoteFont('Codex selected '+face.postscriptName)+', '+fonts[role];
    }
    function loadLocalFace(face){
        if(!face || !window.FontFace || !document.fonts || loadedLocalFaces.has(face.postscriptName))return;
        const alias='Codex selected '+face.postscriptName,source='local('+quoteFont(face.postscriptName)+'), local('+quoteFont(face.fullName)+')';
        try{
            const ready=new window.FontFace(alias,source).load().then(font=>document.fonts.add(font)).catch(()=>loadedLocalFaces.delete(face.postscriptName));
            loadedLocalFaces.set(face.postscriptName,ready);
        }catch(_){}
    }
    function presetColor(name){
        if(name==='default')return '#339cff';
        if(name==='black')return namedAccents.blue[400];
        return namedAccents[name][name==='purple'?300:400];
    }
    function customAccent(colors,preset){return colors.accentSource==='chatgpt' && (preset!=='default' || colors.accent===presetColor('default'))?null:colors.accent;}
    function storedAppearance(){
        let stored={};
        try { stored=JSON.parse(localStorage.getItem(APPEARANCE_KEY) || '{}') || {}; } catch(_) {}
        const legacy=localStorage.getItem(KEY) || localStorage.getItem(LEGACY_KEY);
        return {
            mode:['system','light','dark'].includes(stored.mode) ? stored.mode : (legacy==='dark' ? 'dark' : legacy==='light' ? 'light' : 'system'),
            accentPreset:validAccentPreset(stored.accentPreset) ? stored.accentPreset : 'default',
            sansFontSize:validFontSize(stored.sansFontSize,11,16) ? stored.sansFontSize : 14,
            codeFontSize:validFontSize(stored.codeFontSize,8,24) ? stored.codeFontSize : 12,
            usePointerCursors:stored.usePointerCursors===true,
            diffMarkerStyle:stored.diffMarkerStyle==='symbols'?'symbols':'color',
            reducedMotion:['on','off'].includes(stored.reducedMotion) ? stored.reducedMotion : 'system',
            colors:Object.fromEntries(['light','dark'].map(theme=>[theme,{
                // Previous versions stored one font and accent for both variants.
                accent:validAppearanceColor(stored.colors?.[theme]?.accent ?? stored.accent),
                accentSource:['chatgpt','unspecified'].includes(stored.colors?.[theme]?.accentSource)?stored.colors[theme].accentSource:null,
                font:Object.hasOwn(appearanceFonts,stored.colors?.[theme]?.font) ? stored.colors[theme].font :
                    Object.hasOwn(appearanceFonts,stored.font) ? stored.font : 'system',
                fonts:cleanFonts(stored.colors?.[theme]?.fonts),
                codeThemeId:savedThemeId(stored.colors?.[theme]?.codeThemeId,theme),
                semanticColors:semanticPalette(stored.colors?.[theme]?.semanticColors),
                opaqueWindows:stored.colors?.[theme]?.opaqueWindows===true,
                contrast:validContrast(stored.colors?.[theme]?.contrast) ? stored.colors[theme].contrast : appearanceDefaults[theme].contrast,
                background:validAppearanceColor(stored.colors?.[theme]?.background),
                foreground:validAppearanceColor(stored.colors?.[theme]?.foreground)
            }]))
        };
    }
    function validFontSize(value,min,max){
        return Number.isFinite(value) && value>=min && value<=max;
    }
    function validContrast(value){return Number.isInteger(value) && value>=0 && value<=100;}
    function validAppearanceColor(value){
        if(typeof value!=='string' || !/^#[\da-f]{6}$/i.test(value)) return null;
        return value.toLowerCase();
    }
    function resolvedAppearanceTheme(value){
        return value.mode==='system' ? (systemTheme?.matches ? 'dark' : 'light') : value.mode;
    }
    function currentTheme(){ return resolvedAppearanceTheme(storedAppearance()); }
    function prefersReducedMotion(stored){
        return stored.reducedMotion==='system' ? Boolean(systemMotion?.matches) : stored.reducedMotion==='on';
    }
    function appearanceSnapshot(variant){
        const stored=storedAppearance(),resolvedTheme=resolvedAppearanceTheme(stored);
        const theme=variant==='light'||variant==='dark' ? variant : resolvedTheme,colors=stored.colors[theme];
        const preset=stored.accentPreset,custom=customAccent(colors,preset);
        const accentColor=custom || presetColor(preset),swatchColor=custom || namedAccents[preset]?.[400] || (theme==='light'?'#000000':'#ffffff');
        return {mode:stored.mode,resolvedTheme,accent:custom || (preset==='default'?'default':accentColor),
            accentOption:custom && colors.accentSource!=='chatgpt'?'custom':preset,accentColor,swatchColor,font:colors.font,fonts:colors.fonts,
            codeFontFamily:cssFont(colors.fonts,'code') || 'Consolas,monospace',contrast:colors.contrast,codeThemeId:colors.codeThemeId,opaqueWindows:colors.opaqueWindows,
            reducedMotion:stored.reducedMotion,codeFontSize:stored.codeFontSize,sansFontSize:stored.sansFontSize,usePointerCursors:stored.usePointerCursors,diffMarkerStyle:stored.diffMarkerStyle,
            background:stored.colors[theme].background || appearanceDefaults[theme].background,
            foreground:stored.colors[theme].foreground || appearanceDefaults[theme].foreground};
    }
    function blendColor(first,second,amount){
        amount=Math.max(0,Math.min(1,amount));
        const parts=color=>[1,3,5].map(index=>parseInt(color.slice(index,index+2),16));
        const a=parts(first),b=parts(second);
        return '#'+a.map((value,index)=>Math.round(value+(b[index]-value)*amount).toString(16).padStart(2,'0')).join('');
    }
    function colorWithAlpha(color,opacity){
        const rgb=[1,3,5].map(index=>parseInt(color.slice(index,index+2),16));
        const alpha=Number(Math.max(0,Math.min(1,opacity)).toFixed(3));
        return 'rgba('+rgb.join(', ')+', '+alpha+')';
    }
    function luminance(color){
        const values=[1,3,5].map(index=>parseInt(color.slice(index,index+2),16)/255).map(value=>value<=.04045?value/12.92:((value+.055)/1.055)**2.4);
        return values[0]*.2126+values[1]*.7152+values[2]*.0722;
    }
    function accentForeground(color){
        return luminance(color) > .179 ? '#171717' : '#ffffff';
    }
    function chatRailFocus(preset,custom,dark,background){
        if(custom){
            const surface=luminance(background)+.05;
            const contrast=color=>{const ink=luminance(color)+.05;return Math.max(surface,ink)/Math.min(surface,ink);};
            if(contrast(custom)>=3)return custom;
            const target=surface>.229?'#000000':'#ffffff';
            return [.25,.4,.55,.65,.75,1].map(weight=>blendColor(custom,target,weight)).find(color=>contrast(color)>=4.5) || target;
        }
        if(preset==='default')return dark?'#0285ff':'#0169cc';
        if(preset==='black')return dark?'#ffffff':'#000000';
        if(dark || preset==='blue')return presetColor(preset);
        return namedAccents[preset][preset==='purple'?500:700];
    }
    function applyAppearance(){
        const stored=storedAppearance(),theme=resolvedAppearanceTheme(stored);
        const colors=stored.colors[theme],background=colors.background || appearanceDefaults[theme].background,foreground=colors.foreground || appearanceDefaults[theme].foreground;
        const dark=theme==='dark',base=appearanceDefaults[theme],difference=colors.contrast-base.contrast;
        const linear=colors.contrast/100+difference*.7/60;
        const contrast=difference<=0?linear:base.contrast/100+2*(linear-base.contrast/100);
        const overrides={
            line:colorWithAlpha(foreground,.06+.04*contrast),
            'line-strong':colorWithAlpha(foreground,dark?.12+.06*contrast:.09+.06*contrast),
            muted:colorWithAlpha(foreground,.65+.1*contrast),
            faint:colorWithAlpha(foreground,dark?.42+.13*contrast:.45+.1*contrast)
        };
        if(colors.background)overrides.bg=background;
        if(background!==base.background || foreground!==base.foreground || difference!==0){
            overrides.sidebar=blendColor(background,dark?'#000000':foreground,dark?.16+.0015*difference:.04+.0012*difference);
            overrides.panel=blendColor(background,dark?foreground:'#ffffff',dark?.03+.03*contrast:.18+.008*contrast);
            overrides.input=blendColor(background,dark?foreground:'#ffffff',dark?.06+.05*contrast:.09+.04*contrast);
            overrides.composer=blendColor(background,dark?foreground:'#ffffff',dark?.08+.08*contrast:.16+.12*contrast);
            overrides.hover=colorWithAlpha(foreground,dark?.06+.03*contrast:.04+.03*contrast);
            overrides.text=foreground;
        }else if(dark && (colors.font!=='system' || (customAccent(colors,stored.accentPreset) || presetColor(stored.accentPreset))!=='#339cff')){
            overrides.text=foreground;
        }
        // A body also declares theme tokens on legacy pages, so set the same overrides
        // on both roots. No media, canvas drawing color, or semantic status is changed.
        [document.documentElement,document.body].filter(Boolean).forEach(root=>{
            for(const mode of ['light','dark']) for(const token of ['bg','sidebar','panel','input','composer','hover','line','line-strong','text','muted','faint','strong','strong-hover','on-strong']) {
                const name='--studio-'+mode+'-'+token;
                if(mode===theme && Object.hasOwn(overrides,token)) root.style.setProperty(name,overrides[token]);
                else root.style.removeProperty(name);
            }
        });
        document.documentElement.dataset.studioFont=colors.font;
        document.documentElement.dataset.studioReducedMotion=String(prefersReducedMotion(stored));
        document.documentElement.dataset.diffMarkerStyle=stored.diffMarkerStyle;
        const fonts=colors.fonts;
        for(const role of fontRoles)loadLocalFace(fonts[role+'Face']);
        document.documentElement.style.setProperty('--studio-font',cssFont(fonts,'ui') || appearanceFonts[colors.font]);
        for(const [role,attribute] of [['content','studioContentFont'],['code','studioCodeFont']]){
            const value=cssFont(fonts,role),name='--studio-'+role+'-font';
            if(value){document.documentElement.dataset[attribute]='';document.documentElement.style.setProperty(name,value);}
            else{delete document.documentElement.dataset[attribute];document.documentElement.style.removeProperty(name);}
        }
        document.documentElement.style.setProperty('--font-code-size',stored.codeFontSize+'px');
        const uiStyle=document.documentElement.style;
        if(background!==base.background)uiStyle.setProperty('--studio-mica-tint',background);
        else uiStyle.removeProperty('--studio-mica-tint');
        const presetSyntax=window.StudioThemePresets?.[theme]?.[colors.codeThemeId]?.syntax || {};
        for(const key of ['comment','keyword','literal','string','variable','attribute','name','error']){
            if(window.StudioThemePresets)uiStyle.setProperty('--studio-syntax-'+key,presetSyntax[key] || foreground);
        }
        for(const key of semanticKeys)uiStyle.setProperty('--studio-semantic-'+key,colors.semanticColors[key] || base.semanticColors[key]);
        uiStyle.setProperty('--font-ui-size',stored.sansFontSize+'px');
        uiStyle.setProperty('--cursor-interaction',stored.usePointerCursors?'pointer':'default');
        for(const [name,base] of Object.entries({'xs':12,'sm':13,'base':14,'lg':16,'heading-sm':18,'heading-md':20,'heading-lg':24,'xl':28,'2xl':36,'3xl':48,'4xl':72})){
            uiStyle.setProperty('--text-'+name,Math.round(base*stored.sansFontSize/14)+'px');
        }
        const preset=stored.accentPreset,custom=customAccent(colors,preset),accent=custom || presetColor(preset);
        document.documentElement.style.setProperty('--studio-accent',accent);
        document.documentElement.style.setProperty('--studio-accent-text',accentForeground(accent));
        uiStyle.setProperty('--studio-chat-rail-focus',chatRailFocus(preset,custom,dark,background));
        if(custom){
            const selection=blendColor(dark?'#000000':background,custom,dark?.22+.12*contrast:.13+.05*contrast);
            uiStyle.setProperty('--studio-chat-custom-selection',selection);
        }else uiStyle.removeProperty('--studio-chat-custom-selection');
        uiStyle.setProperty('--studio-switch-foreground',foreground);
        uiStyle.setProperty('--studio-switch-checked',custom || preset!=='default' ? accent : '#0285ff');
        uiStyle.setProperty('--studio-switch-thumb-checked',custom || preset!=='default' ? accentForeground(accent) : '#ffffff');
        const shades=namedAccents[preset];
        const controlColors=custom || preset==='default' ? {} :
            preset==='black' ? {submit:dark?'#ffffff':'#000000',onSubmit:dark?'#000000':'#ffffff',
                bubble:dark?'rgb(50 50 50 / 85%)':'#000000',onBubble:'#ffffff'} :
            {submit:shades[dark && preset!=='pink'?500:400],onSubmit:'#ffffff',
                bubble:shades[dark?700:50],onBubble:shades[dark?25:900]};
        for(const key of ['submit','onSubmit','bubble','onBubble']){
            const token='--studio-chat-'+key;
            if(controlColors[key])uiStyle.setProperty(token,controlColors[key]);else uiStyle.removeProperty(token);
        }
        applyTheme(theme);
        window.dispatchEvent(new CustomEvent('studio-appearance-change',{detail:appearanceSnapshot()}));
    }
    function broadcastAppearance(includeParent=false){
        document.querySelectorAll('iframe').forEach(frame=>frame.contentWindow?.postMessage({type:'studio-appearance'},location.origin));
        if(includeParent && window.parent!==window) window.parent.postMessage({type:'studio-appearance'},location.origin);
    }
    function setAppearance(partial={},variant){
        const stored=storedAppearance();
        if(['system','light','dark'].includes(partial.mode)) stored.mode=partial.mode;
        const theme=resolvedAppearanceTheme(stored);
        const target=variant==='light'||variant==='dark' ? variant : theme,colors=stored.colors[target];
        if(Object.hasOwn(partial,'codeThemeId')){
            const menu=window.StudioThemePresets?.[target];
            if(!menu || !Object.hasOwn(menu,partial.codeThemeId))throw new Error('当前明暗模式没有这个主题。');
            const seed=menu[partial.codeThemeId];
            colors.codeThemeId=partial.codeThemeId;
            colors.semanticColors=semanticPalette(seed.semanticColors);
            if(typeof seed.opaqueWindows==='boolean')colors.opaqueWindows=seed.opaqueWindows;
            partial={accent:seed.accent,background:seed.surface,foreground:seed.ink,fonts:seed.fonts,
                ...(validContrast(seed.contrast)?{contrast:seed.contrast}:{}),...partial};
        }
        if(partial.accent==='default' || validAccentPreset(partial.accentPreset)){
            stored.accentPreset=partial.accent==='default'?'default':partial.accentPreset;
            colors.accent=null;colors.accentSource=null;
        }else if(validAppearanceColor(partial.accent)){colors.accent=validAppearanceColor(partial.accent);colors.accentSource=null;}
        if(Object.hasOwn(appearanceFonts,partial.font)){
            colors.font=partial.font;colors.fonts.ui=null;colors.fonts.uiFace=null;
        }
        for(const role of fontRoles){
            if(!partial.fonts || !Object.hasOwn(partial.fonts,role))continue;
            const value=partial.fonts[role],stack=validFontStack(value);
            if(value!==null && stack===null)continue;
            colors.fonts[role]=stack;
            colors.fonts[role+'Face']=selectedFontFace(stack,partial.fonts[role+'Face']);
            if(role==='ui')colors.font='system';
        }
        if(validContrast(partial.contrast))colors.contrast=partial.contrast;
        if(typeof partial.opaqueWindows==='boolean')colors.opaqueWindows=partial.opaqueWindows;
        if(validFontSize(partial.codeFontSize,8,24))stored.codeFontSize=partial.codeFontSize;
        if(validFontSize(partial.sansFontSize,11,16))stored.sansFontSize=partial.sansFontSize;
        if(typeof partial.usePointerCursors==='boolean')stored.usePointerCursors=partial.usePointerCursors;
        if(['color','symbols'].includes(partial.diffMarkerStyle))stored.diffMarkerStyle=partial.diffMarkerStyle;
        if(['system','on','off'].includes(partial.reducedMotion))stored.reducedMotion=partial.reducedMotion;
        for(const key of ['background','foreground']) if(Object.hasOwn(partial,key) && (partial[key]===null || validAppearanceColor(partial[key]))) colors[key]=validAppearanceColor(partial[key]);
        return saveAppearance(stored);
    }
    function saveAppearance(stored){
        const theme=resolvedAppearanceTheme(stored);
        localStorage.setItem(APPEARANCE_KEY,JSON.stringify(stored));
        // Keep pre-bootstrap scripts and old pages on the resolved color scheme.
        localStorage.setItem(KEY,theme);localStorage.setItem(LEGACY_KEY,theme);
        applyAppearance();broadcastAppearance(true);
        return appearanceSnapshot();
    }
    function hasAdvancedChanges(stored=storedAppearance()){
        return Object.entries(advancedDefaults).some(([key,value])=>stored[key]!==value) ||
            Object.entries(stored.colors).some(([mode,{contrast,fonts,opaqueWindows}])=>
                contrast!==appearanceDefaults[mode].contrast || fonts.code || fonts.content || fonts.uiFace ||
                (window.WorkbenchDesktop?.isSystemBackdropSupported===true && opaqueWindows));
    }
    function resetAdvancedAppearance(){
        const stored=storedAppearance();
        if(!hasAdvancedChanges(stored))return;
        Object.assign(stored,advancedDefaults);
        for(const [mode,palette] of Object.entries(stored.colors)){
            palette.contrast=appearanceDefaults[mode].contrast;
            palette.fonts=cleanFonts({ui:palette.fonts.ui});
            if(window.WorkbenchDesktop?.isSystemBackdropSupported===true)palette.opaqueWindows=false;
        }
        saveAppearance(stored);
    }
    const sharePrefix='codex-theme-v1:';
    function exportThemeString(variant){
        if(!Object.hasOwn(appearanceDefaults,variant))throw new Error('请选择浅色或深色主题。');
        const stored=storedAppearance(),palette=stored.colors[variant],base=appearanceDefaults[variant],family=palette.fonts;
        const fonts={code:family.code,ui:family.ui};
        if(!fonts.ui && palette.font!=='system')fonts.ui=palette.font==='mono'?'"Cascadia Code",Consolas,"Microsoft YaHei UI",monospace':appearanceFonts.sans;
        if(family.content)fonts.content=family.content;
        for(const role of fontRoles)if(family[role+'Face'])fonts[role+'Face']=family[role+'Face'];
        const theme={accent:customAccent(palette,stored.accentPreset) || presetColor(stored.accentPreset),
            accentSource:palette.accentSource==='unspecified'?undefined:palette.accentSource || (palette.accent?'custom':'chatgpt'),contrast:palette.contrast,fonts,
            ink:palette.foreground || base.foreground,opaqueWindows:palette.opaqueWindows,
            semanticColors:Object.fromEntries(semanticKeys.map(key=>[key,palette.semanticColors[key] || base.semanticColors[key]])),
            surface:palette.background || base.background};
        return sharePrefix+JSON.stringify({codeThemeId:palette.codeThemeId,theme,variant});
    }
    function parseThemeString(input,variant){
        const invalid=()=>new Error('主题分享字符串无效，或与当前明暗模式不匹配。');
        const text=typeof input==='string'?input.trim():'',menu=window.StudioThemePresets?.[variant];
        if(!text.startsWith(sharePrefix) || !Object.hasOwn(appearanceDefaults,variant) || !menu)throw invalid();
        const payload=text.slice(sharePrefix.length);
        const result=JSON.parse(payload.startsWith('{')?payload:decodeURIComponent(payload));
        const theme=result?.theme,fonts=theme?.fonts;
        if(result?.variant!==variant || typeof result.codeThemeId!=='string' || !Object.hasOwn(menu,result.codeThemeId) ||
            !theme || !validContrast(theme.contrast) || typeof theme.opaqueWindows!=='boolean' ||
            ![undefined,'custom','chatgpt'].includes(theme.accentSource) || !fonts ||
            ![theme.accent,theme.ink,theme.surface,...semanticKeys.map(key=>theme.semanticColors?.[key])].every(validAppearanceColor))throw invalid();
        for(const role of fontRoles){
            const stack=fonts[role],face=fonts[role+'Face'];
            if(stack!==null && !(role==='content' && stack===undefined) && (typeof stack!=='string' || (stack.trim() && !validFontStack(stack))))throw invalid();
            if(face!==undefined && (!face || !['family','postscriptName','fullName'].every(key=>typeof face[key]==='string')))throw invalid();
        }
        const base=appearanceDefaults[variant],defaultAccent=theme.contrast===base.contrast && theme.ink===base.foreground &&
            theme.surface===base.background && theme.accent===presetColor('default');
        const source=theme.accentSource ?? (defaultAccent?'chatgpt':'unspecified');
        return {codeThemeId:result.codeThemeId,background:validAppearanceColor(theme.surface),foreground:validAppearanceColor(theme.ink),
            accent:validAppearanceColor(theme.accent),accentSource:source==='custom'?null:source,
            contrast:theme.contrast,opaqueWindows:theme.opaqueWindows,semanticColors:semanticPalette(theme.semanticColors),font:'system',fonts:cleanFonts(fonts)};
    }
    function importThemeString(input,variant){
        const palette=parseThemeString(input,variant),stored=storedAppearance();
        stored.colors[variant]=palette;
        return saveAppearance(stored);
    }
    function canImportThemeString(input,variant){try{parseThemeString(input,variant);return true;}catch(_){return false;}}
    function resetAppearance(){
        localStorage.removeItem(APPEARANCE_KEY);
        localStorage.removeItem(KEY);localStorage.removeItem(LEGACY_KEY);
        return setAppearance({mode:'system',accent:'default',font:'system'});
    }

    let appliedTheme = '';
    function applyTheme(theme){
        const next = theme === 'dark' ? 'dark' : 'light';
        const dark = next === 'dark';
        document.documentElement.style.colorScheme = next;
        document.documentElement.classList.toggle('studio-theme-dark', dark);
        document.documentElement.classList.toggle('theme-dark', dark);
        if(document.body){
            document.body.classList.toggle('studio-theme-dark', dark);
            document.body.classList.toggle('theme-dark', dark);
        }
        if(appliedTheme !== next){
            appliedTheme = next;
            window.dispatchEvent(new CustomEvent('studio-theme-change', { detail: { theme: next } }));
        }
    }

    function ensureScaleStyle(){
        if(document.getElementById('studio-scale-style')) return;
        const style = document.createElement('style');
        style.id = 'studio-scale-style';
        style.textContent = `
            html.studio-scale-managed {
                --studio-ui-scale: 1;
            }
            html.studio-ui-scaled,
            html.studio-ui-scaled body {
                overscroll-behavior-x: none;
            }
            html.studio-ui-scaled {
                overflow-x: hidden !important;
            }
            html.studio-ui-scaled::-webkit-scrollbar:horizontal,
            html.studio-ui-scaled body::-webkit-scrollbar:horizontal {
                height: 0 !important;
            }
            html.studio-ui-scaled body:not(.studio-scale-host) {
                width: calc(100% / var(--studio-ui-scale)) !important;
                min-height: calc(100vh / var(--studio-ui-scale)) !important;
                transform: scale(var(--studio-ui-scale));
                transform-origin: 0 0;
            }
            html.studio-ui-scaled body.studio-scale-viewport:not(.studio-scale-host) {
                height: calc(100vh / var(--studio-ui-scale)) !important;
            }
            html.studio-ui-scaled body:not(.studio-scale-host) > .app-shell,
            html.studio-ui-scaled body:not(.studio-scale-host) > .shell,
            html.studio-ui-scaled body:not(.studio-scale-host) > .asset-page {
                width: 100% !important;
            }
            html.studio-ui-scaled body:not(.studio-scale-host) > .app-shell,
            html.studio-ui-scaled body:not(.studio-scale-host) > .shell {
                height: calc(100vh / var(--studio-ui-scale)) !important;
            }
            html.studio-ui-scaled body:not(.studio-scale-host) > .asset-page {
                min-height: calc(100vh / var(--studio-ui-scale)) !important;
            }
        `;
        document.head.appendChild(style);
    }

    function isFramed(){
        try {
            return window.self !== window.top;
        } catch(e) {
            return true;
        }
    }

    function normalizeScaleMode(mode){
        return SCALE_OPTIONS.includes(mode) ? mode : 'auto';
    }

    function currentScaleMode(){
        try {
            return normalizeScaleMode(localStorage.getItem(SCALE_KEY) || 'auto');
        } catch(e) {
            return 'auto';
        }
    }

    function autoScale(){
        const dpr = Math.max(1, Number(window.devicePixelRatio || 1));
        const viewportWidth = Math.max(320, Number(window.innerWidth || 0));
        // 窄屏由页面响应式布局处理，不把整套控件和文字缩到 68%。
        if(viewportWidth < 1500) return 1;
        const viewportHeight = Math.max(320, Number(window.innerHeight || 0));
        const screenLong = Math.max(window.screen?.width || 0, window.screen?.height || 0);
        const viewportLong = Math.max(viewportWidth, viewportHeight);
        const longEdge = Math.max(screenLong, viewportLong);
        if(dpr >= 1.35) return 1;
        if(longEdge >= 3600) return 1.22;
        if(longEdge >= 3000) return 1.16;
        if(longEdge >= 2500 && dpr <= 1.15) return 1.1;
        return 1;
    }

    function scaleForMode(mode){
        const next = normalizeScaleMode(mode);
        if(next === 'auto' && Number.isFinite(externalScaleValue)) return externalScaleValue;
        if(next === 'auto') return autoScale();
        return Math.max(0.58, Math.min(1.4, Number(next) / 100));
    }

    let externalScaleValue = null;
    function normalizeExternalScale(value){
        const next = Number(value);
        return Number.isFinite(next) ? Math.max(0.58, Math.min(1.4, next)) : null;
    }

    function appliedScale(){
        const cssValue = Number(getComputedStyle(document.documentElement).getPropertyValue('--studio-ui-scale'));
        return Number.isFinite(cssValue) && cssValue > 0 ? cssValue : scaleForMode(currentScaleMode());
    }

    function updateScaleBodyClasses(){
        if(!document.body) return;
        const hasFrameHost = !!document.querySelector('.app-shell iframe, iframe.active');
        document.body.classList.toggle('studio-scale-host', hasFrameHost && !isFramed());
        const computed = window.getComputedStyle(document.body);
        const viewportLocked = computed.overflow === 'hidden' || computed.overflowY === 'hidden' || !!document.querySelector('.app-shell, .shell');
        document.body.classList.toggle('studio-scale-viewport', viewportLocked);
    }

    function scaleOptedOut(){
        return document.documentElement.dataset.studioScale === 'off';
    }

    function contentFitOptedOut(){
        return document.documentElement.dataset.studioFitScale === 'off';
    }

    let horizontalScrollLockPending = false;
    function lockScaledHorizontalScroll(){
        if(horizontalScrollLockPending || !document.documentElement.classList.contains('studio-ui-scaled')) return;
        if(Math.abs(window.scrollX || 0) < 1) return;
        horizontalScrollLockPending = true;
        requestAnimationFrame(() => {
            horizontalScrollLockPending = false;
            if(document.documentElement.classList.contains('studio-ui-scaled') && Math.abs(window.scrollX || 0) >= 1) {
                window.scrollTo(0, window.scrollY || 0);
            }
        });
    }

    let contentFitTimer = null;
    function scheduleContentFit(mode){
        clearTimeout(contentFitTimer);
        if(mode !== 'auto' || window.innerWidth < 1500 || scaleOptedOut() || contentFitOptedOut() || Number.isFinite(externalScaleValue)) return;
        contentFitTimer = setTimeout(() => {
            const root = document.documentElement;
            if(!root.classList.contains('studio-ui-scaled')) return;
            const current = Number(getComputedStyle(root).getPropertyValue('--studio-ui-scale')) || 1;
            const viewportWidth = Math.max(320, Number(window.innerWidth || 0));
            const contentWidth = Math.max(
                viewportWidth,
                root.scrollWidth || 0,
                document.body?.scrollWidth || 0,
                document.body?.offsetWidth || 0
            );
            const fitted = Math.max(0.58, Math.min(current, viewportWidth / contentWidth));
            if(fitted < current - 0.006) {
                root.style.setProperty('--studio-ui-scale', fitted.toFixed(3));
                lockScaledHorizontalScroll();
            }
        }, 80);
    }

    let appliedScaleSignature = '';
    function applyScale(mode){
        ensureScaleStyle();
        const next = normalizeScaleMode(mode);
        const optedOut = scaleOptedOut();
        const value = scaleForMode(next);
        const scaled = !optedOut && Math.abs(value - 1) > 0.01;
        document.documentElement.classList.add('studio-scale-managed');
        document.documentElement.classList.toggle('studio-ui-scaled', scaled);
        document.documentElement.style.setProperty('--studio-ui-scale', value.toFixed(3));
        updateScaleBodyClasses();
        lockScaledHorizontalScroll();
        scheduleContentFit(next);
        const signature = `${next}:${value}`;
        if(signature !== appliedScaleSignature){
            appliedScaleSignature = signature;
            window.dispatchEvent(new CustomEvent('studio-ui-scale-change', { detail: { mode: next, scale: value } }));
        }
    }

    function broadcastScale(mode){
        const scale = appliedScale();
        document.querySelectorAll('iframe').forEach(frame => {
            try {
                frame.contentWindow?.postMessage({ type: 'studio-ui-scale', mode, scale }, '*');
            } catch(e) {}
        });
    }

    function setScaleMode(mode, shouldBroadcast = true){
        const next = normalizeScaleMode(mode);
        try {
            localStorage.setItem(SCALE_KEY, next);
        } catch(e) {}
        applyScale(next);
        if(shouldBroadcast) broadcastScale(next);
    }

    let resizeTimer = null;
    let autoScalePausedUntil = 0;
    function pauseAutoScale(duration = 650){
        autoScalePausedUntil = Math.max(autoScalePausedUntil, Date.now() + Math.max(0, Number(duration) || 0));
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(scheduleAutoScaleRefresh, Math.max(0, autoScalePausedUntil - Date.now()) + 40);
    }

    function scheduleAutoScaleRefresh(){
        clearTimeout(resizeTimer);
        const wait = autoScalePausedUntil - Date.now();
        if(wait > 0) {
            resizeTimer = setTimeout(scheduleAutoScaleRefresh, wait + 40);
            return;
        }
        resizeTimer = setTimeout(() => {
            if(currentScaleMode() === 'auto') {
                applyScale('auto');
                broadcastScale('auto');
            }
        }, 160);
    }

    window.StudioTheme = {
        key: KEY,
        get: currentTheme,
        apply: applyTheme,
        set(theme){
            return setAppearance({mode:theme==='dark'?'dark':'light'});
        }
    };
    window.StudioAppearance = {get:appearanceSnapshot,set:setAppearance,reset:resetAppearance,resetAdvanced:resetAdvancedAppearance,hasAdvancedChanges,firstFontFamily,validFontStack,quoteFont,exportThemeString,canImportThemeString,importThemeString,
        isMotionReduced:()=>document.documentElement.dataset.studioReducedMotion==='true'};

    window.StudioScale = {
        key: SCALE_KEY,
        options: SCALE_OPTIONS.slice(),
        getMode: currentScaleMode,
        getScale: () => scaleForMode(currentScaleMode()),
        apply: applyScale,
        set: setScaleMode
    };

    window.StudioTooltip = {
        set:setTooltip,
        refresh:refreshTooltips,
        hide:hideTooltip
    };

    window.StudioDanger = {
        refresh:refreshDangerControls
    };

    window.StudioNumber = {
        refresh:refreshNumberControls
    };

    ensureThemePaletteStyle();
    ensureToolFoundationStyle();
    applyAppearance();
    applyScale(currentScaleMode());

    document.addEventListener('DOMContentLoaded', () => {
        applyAppearance();
        applyScale(currentScaleMode());
        bindTooltips();
        bindDangerControls();
        bindNumberControls();
        ensureSharedScrollbarStyle();
    });
    if(document.readyState !== 'loading') {
        bindNumberControls();
        ensureSharedScrollbarStyle();
    }
    window.addEventListener('message', event => {
        if(event.origin !== location.origin) return;
        if(event.data?.type === 'studio-appearance') { applyAppearance();broadcastAppearance();return; }
        if(event.source !== window.parent) return;
        if(event.data?.type === 'studio-theme') applyTheme(event.data.theme);
        if(event.data?.type === 'studio-ui-scale') {
            const incomingScale = normalizeExternalScale(event.data.scale);
            if(incomingScale !== null) externalScaleValue = incomingScale;
            setScaleMode(event.data.mode, false);
        }
        if(event.data?.type === 'studio-ui-scale-pause') pauseAutoScale(event.data.duration);
    });
    window.addEventListener('storage', event => {
        if(event.key === KEY || event.key === LEGACY_KEY || event.key === APPEARANCE_KEY || event.key === null) applyAppearance();
        if(event.key === SCALE_KEY) applyScale(currentScaleMode());
    });
    systemMotion?.addEventListener?.('change',()=>{
        if(storedAppearance().reducedMotion==='system')applyAppearance();
    });
    systemTheme?.addEventListener?.('change',()=>{
        if(storedAppearance().mode!=='system') return;
        const theme=currentTheme();localStorage.setItem(KEY,theme);localStorage.setItem(LEGACY_KEY,theme);
        applyAppearance();broadcastAppearance();
    });
    window.addEventListener('resize', scheduleAutoScaleRefresh);
    window.addEventListener('scroll', lockScaledHorizontalScroll, { passive: true });
})();
