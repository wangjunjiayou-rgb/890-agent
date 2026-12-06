// Canvas list and free view.
// Self-contained; relies only on global fetch / StudioI18n / lucide.

/* ===== Small helpers (copied from the previous gate file) ===== */
window.CANVAS_LIST_UI_VERSION = '2026.08.10.alert-ui.1';
function refreshIcons(){ if(window.lucide) lucide.createIcons(); }
function tr(key){ return window.StudioI18n ? StudioI18n.t(key) : key; }
function langIsEn(){ return window.StudioI18n?.lang?.() === 'en'; }
function escapeHtml(str){ return String(str == null ? '' : str).replace(/[&<>"']/g, s => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s])); }
function escapeAttr(str){ return escapeHtml(str); }
function L(zh, en){ return langIsEn() ? en : zh; }
function compactLabel(fullZh, compactZh, en){ return window.innerWidth <= 760 ? L(compactZh, en) : L(fullZh, en); }
const CANVAS_LIST_VIEW_KEY = 'canvasListView';
const CANVAS_LIST_CARD_ORDER_KEY = 'canvasListCardOrders';

function normalizeBoardView(value){
    return value === 'free' ? 'free' : (value === 'cards' || value === 'card' ? 'cards' : null);
}
function rememberedBoardView(){
    try { return normalizeBoardView(localStorage.getItem(CANVAS_LIST_VIEW_KEY)) || normalizeBoardView(localStorage.getItem('boardView')); }
    catch(_) { return null; }
}
function rememberedCardOrders(){
    try {
        const value = JSON.parse(localStorage.getItem(CANVAS_LIST_CARD_ORDER_KEY) || '{}');
        return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch(_) { return {}; }
}
function rememberBoardPreferences(){
    try {
        localStorage.setItem(CANVAS_LIST_VIEW_KEY, boardView);
        localStorage.setItem(CANVAS_LIST_CARD_ORDER_KEY, JSON.stringify(cardOrders));
    } catch(_) {}
}

function formatCanvasTime(value){
    if(!value) return '--';
    const raw = Number(value);
    const time = raw < 10000000000 ? raw * 1000 : raw;
    const date = new Date(time);
    if(Number.isNaN(date.getTime())) return '--';
    return date.toLocaleString(langIsEn() ? 'en-US' : 'zh-CN', { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit' });
}

function renderCanvasIcon(icon, size = 16){
    if(!icon || icon === '🧩') return `<i data-lucide="layers" style="width:${size}px;height:${size}px"></i>`;
    if(/[^\x00-\x7F]/.test(icon)) return escapeHtml(icon);
    return `<i data-lucide="${escapeHtml(icon)}" style="width:${size}px;height:${size}px"></i>`;
}

/* ===== DOM refs ===== */
const board = document.getElementById('board');
const boardWorld = document.getElementById('boardWorld');
const boardSelectionBox = document.getElementById('boardSelectionBox');
const boardEmptyHint = document.getElementById('boardEmptyHint');
const trashPanel = document.getElementById('trashPanel');
const trashListEl = document.getElementById('trashList');
const trashCloseBtn = document.getElementById('trashClose');
const newCanvasBtn = document.getElementById('newCanvasBtn');
const boardRefreshBtn = document.getElementById('boardRefresh');
const boardResetViewBtn = document.getElementById('boardResetView');
const emptyCreateCanvasBtn = document.getElementById('emptyCreateCanvasBtn');
const statusEl = document.getElementById('boardStatus');
const canvasCardView = document.getElementById('canvasCardView');
const canvasFreeView = document.getElementById('canvasFreeView');

/* ===== State ===== */
let canvases = [];          // all canvases across projects
let deletedCanvases = [];
let statusTimer = null;
let selectedCanvasIds = new Set();
let canvasOpening = false;
let canvasListReady = false, canvasListRestoreError = null;
let finishCanvasListRestore;
const canvasListRestored = new Promise(resolve => { finishCanvasListRestore = resolve; });
let boardView = rememberedBoardView() || 'free';
let cardOrders = rememberedCardOrders();
let cardDragId = null;
let suppressCardClickUntil = 0;
let boardRenderSignature = '';

// board viewport (mirrors smart-canvas math)
const viewport = { x: 0, y: 0, scale: 1 };
const MIN_SCALE = 0.3, MAX_SCALE = 2;

/* ===== Status toast ===== */
function setStatus(text){
    if(!statusEl) return;
    if(!text){ statusEl.classList.remove('show'); return; }
    statusEl.textContent = text;
    statusEl.classList.add('show');
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => statusEl.classList.remove('show'), 2200);
}

/* ===== Viewport math (mirrors smart-canvas.js) ===== */
function applyViewport(){
    if(boardView === 'cards'){
        boardWorld.style.transform = '';
        return;
    }
    boardWorld.style.transform = `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`;
    board.style.backgroundSize = `${120 * viewport.scale}px ${120 * viewport.scale}px, ${120 * viewport.scale}px ${120 * viewport.scale}px, ${24 * viewport.scale}px ${24 * viewport.scale}px`;
    board.style.backgroundPosition = `${viewport.x}px ${viewport.y}px, ${viewport.x}px ${viewport.y}px, ${viewport.x}px ${viewport.y}px`;
}
function screenToWorld(clientX, clientY){
    const rect = board.getBoundingClientRect();
    return {
        x: (clientX - rect.left - viewport.x) / viewport.scale,
        y: (clientY - rect.top - viewport.y) / viewport.scale
    };
}
function boardCenterWorld(){
    return {
        x: (board.clientWidth / 2 - viewport.x) / viewport.scale,
        y: (board.clientHeight / 2 - viewport.y) / viewport.scale
    };
}
function resetView(){
    if(boardView === 'cards'){
        board.scrollTop = 0;
        applyViewport();
        return;
    }
    const cards = Array.from(boardWorld.querySelectorAll('.ws-card'));
    if(!cards.length){
        viewport.x = 0; viewport.y = 0; viewport.scale = 1; applyViewport();
        return;
    }
    const bounds = cards.reduce((acc, el) => {
        const x = parseFloat(el.style.left) || 0;
        const y = parseFloat(el.style.top) || 0;
        const w = el.offsetWidth || 248;
        const h = el.offsetHeight || 150;
        acc.minX = Math.min(acc.minX, x);
        acc.minY = Math.min(acc.minY, y);
        acc.maxX = Math.max(acc.maxX, x + w);
        acc.maxY = Math.max(acc.maxY, y + h);
        return acc;
    }, { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
    const padding = board.clientWidth < 640 ? 20 : 40;
    const width = Math.max(1, bounds.maxX - bounds.minX);
    const height = Math.max(1, bounds.maxY - bounds.minY);
    const fitScale = Math.min(1, (board.clientWidth - padding * 2) / width, (board.clientHeight - padding * 2) / height);
    viewport.scale = board.clientWidth < 640 ? 1 : Math.min(MAX_SCALE, Math.max(0.9, fitScale));
    const fitsX = width * viewport.scale <= board.clientWidth - padding * 2;
    const fitsY = height * viewport.scale <= board.clientHeight - padding * 2;
    viewport.x = Math.round((fitsX ? (board.clientWidth - width * viewport.scale) / 2 : padding) - bounds.minX * viewport.scale);
    viewport.y = Math.round((fitsY ? Math.max(padding, (board.clientHeight - height * viewport.scale) / 2) : padding) - bounds.minY * viewport.scale);
    applyViewport();
}

/* ===== Board pan & zoom ===== */
let panState = null;
let selectState = null;
function selectionClientRect(){
    if(!selectState) return null;
    return {
        left: Math.min(selectState.startX, selectState.x),
        top: Math.min(selectState.startY, selectState.y),
        right: Math.max(selectState.startX, selectState.x),
        bottom: Math.max(selectState.startY, selectState.y)
    };
}
function rectsOverlap(a, b){
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}
function refreshCanvasSelection(){
    boardWorld.querySelectorAll('.ws-card').forEach(card => {
        card.classList.toggle('selected', selectedCanvasIds.has(card.dataset.canvasId));
    });
}
function updateBoardSelectionBox(e){
    if(!selectState || !boardSelectionBox) return;
    selectState.x = e.clientX;
    selectState.y = e.clientY;
    const rect = selectionClientRect();
    const boardRect = board.getBoundingClientRect();
    boardSelectionBox.style.display = 'block';
    boardSelectionBox.style.left = `${rect.left - boardRect.left}px`;
    boardSelectionBox.style.top = `${rect.top - boardRect.top}px`;
    boardSelectionBox.style.width = `${rect.right - rect.left}px`;
    boardSelectionBox.style.height = `${rect.bottom - rect.top}px`;
    const next = new Set();
    boardWorld.querySelectorAll('.ws-card').forEach(card => {
        if(rectsOverlap(rect, card.getBoundingClientRect())) next.add(card.dataset.canvasId);
    });
    selectedCanvasIds = next;
    refreshCanvasSelection();
}
function startBoardSelection(e){
    if(e.button !== 0) return false;
    if(e.target.closest('.ws-card') || e.target.closest('.ws-create-card') || e.target.closest('.ws-card-pop') || e.target.closest('button,input,textarea,select')) return false;
    e.preventDefault();
    closeCardMenu();
    selectState = { startX:e.clientX, startY:e.clientY, x:e.clientX, y:e.clientY };
    updateBoardSelectionBox(e);
    return true;
}
function moveBoardSelection(e){
    if(!selectState) return false;
    updateBoardSelectionBox(e);
    return true;
}
function endBoardSelection(){
    if(!selectState) return false;
    selectState = null;
    if(boardSelectionBox) boardSelectionBox.style.display = 'none';
    return true;
}
function onBoardPanStart(e){
    if(boardView === 'cards') return;
    if(e.button === 0 && startBoardSelection(e)) return;
    if(e.button !== 1) return;
    if(e.target.closest('.ws-card') || e.target.closest('.ws-create-card') || e.target.closest('.ws-card-pop') || e.target.closest('button,input,textarea,select')) return;
    e.preventDefault();
    closeCardMenu();
    panState = { startX: e.clientX, startY: e.clientY, ox: viewport.x, oy: viewport.y, moved: false };
    board.classList.add('panning');
}
function onBoardPanMove(e){
    if(moveBoardSelection(e)) return;
    if(!panState) return;
    viewport.x = panState.ox + (e.clientX - panState.startX);
    viewport.y = panState.oy + (e.clientY - panState.startY);
    if(Math.abs(e.clientX - panState.startX) > 3 || Math.abs(e.clientY - panState.startY) > 3) panState.moved = true;
    applyViewport();
}
function onBoardPanEnd(){
    if(endBoardSelection()) return;
    if(!panState) return;
    panState = null;
    board.classList.remove('panning');
}
function onBoardWheel(e){
    if(boardView === 'cards') return;
    e.preventDefault();
    const rect = board.getBoundingClientRect();
    const px = e.clientX - rect.left, py = e.clientY - rect.top;
    // world point under cursor before zoom
    const wx = (px - viewport.x) / viewport.scale;
    const wy = (py - viewport.y) / viewport.scale;
    const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
    const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, viewport.scale * factor));
    viewport.scale = next;
    // keep the same world point under the cursor
    viewport.x = px - wx * next;
    viewport.y = py - wy * next;
    applyViewport();
}

/* ===== Data loading ===== */
function visibleCanvases(){
    const order = Array.isArray(cardOrders.all) ? cardOrders.all : Object.values(cardOrders).filter(Array.isArray).flat();
    const positions = new Map(order.map((id, index) => [id, index]));
    return canvases.slice().sort((left, right) =>
        (positions.get(left.id) ?? Infinity) - (positions.get(right.id) ?? Infinity)
        || Number(left.created_at || 0) - Number(right.created_at || 0)
        || String(left.id).localeCompare(String(right.id)));
}
function setBoardView(view){
    if(!canvasListReady || canvasOpening || window.StudioSession?.isPreparing()) return;
    closeCreateCard();
    closeCardMenu();
    boardView = normalizeBoardView(view) || 'free';
    rememberBoardPreferences();
    window.StudioSession?.schedule();
    renderBoard();
    resetView();
}

async function loadAll(){
    try {
        const response = await fetch('/api/canvases');
        if(!response.ok) throw new Error('Canvas list request failed');
        canvases = ((await response.json()).canvases || []).filter(c => c.kind !== 'smart');
        renderBoard();
        resetView();
    } catch(e){
        console.error(e);
        setStatus(L('加载失败','Load failed'));
    }
}

function autoLayoutNulls(items){
    // grid layout for cards with null board position; persist each once.
    const X0 = 40, Y0 = 40, XSTRIDE = 276, YSTRIDE = 176, COLS = 4;
    const positioned = items.filter(c => c.board_x != null && c.board_y != null);
    const nulls = items.filter(c => c.board_x == null || c.board_y == null);
    // start index after existing positioned grid slots to reduce overlap
    let i = positioned.length;
    nulls.forEach(c => {
        const col = i % COLS, rowIdx = Math.floor(i / COLS);
        c.board_x = X0 + col * XSTRIDE;
        c.board_y = Y0 + rowIdx * YSTRIDE;
        i++;
        persistMeta(c.id, { board_x: c.board_x, board_y: c.board_y });
    });
}

function renderBoard(){
    const items = visibleCanvases();
    board.classList.toggle('card-view', boardView === 'cards');
    boardResetViewBtn.hidden = boardView === 'cards';
    canvasCardView.setAttribute('aria-pressed', String(boardView === 'cards'));
    canvasFreeView.setAttribute('aria-pressed', String(boardView === 'free'));
    applyViewport();
    if(boardView === 'free') autoLayoutNulls(items);
    const signature = JSON.stringify([items, boardView, langIsEn()]);
    if(signature === boardRenderSignature) return;
    boardRenderSignature = signature;
    boardWorld.innerHTML = '';
    items.forEach(c => boardWorld.appendChild(buildCard(c)));
    selectedCanvasIds = new Set([...selectedCanvasIds].filter(id => items.some(c => c.id === id)));
    refreshCanvasSelection();
    boardEmptyHint.classList.toggle('hidden', items.length > 0);
    boardEmptyHint.querySelector('.ws-board-empty-text').textContent = L('暂无画布','No canvases yet');
    boardEmptyHint.querySelector('.ws-board-empty-sub').textContent = L('创建第一块画布','Create your first canvas');
    refreshIcons();
}

function buildCard(c){
    const card = document.createElement('div');
    card.className = 'ws-card'
        + (String(c.color || '').trim() ? ' cc-marked' : '');
    card.dataset.canvasId = c.id;
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', c.title || L('未命名画布','Untitled canvas'));
    card.style.left = (c.board_x || 0) + 'px';
    card.style.top = (c.board_y || 0) + 'px';
    // 卡片布局：顶部=类型标签+更多按钮；中部=标题；底部=节点数·时间。已移除图标。
    card.innerHTML = `
        <div class="ws-card-top">
            <span class="ws-card-kind classic">${canvasKindLabel(c.kind)}</span>
            <button class="ws-card-menu" type="button" title="${L('更多','More')}" aria-label="${L('更多','More')}"><i data-lucide="more-horizontal" class="w-4 h-4"></i></button>
        </div>
        <div class="ws-card-title">${escapeHtml(c.title)}</div>
        <div class="ws-card-meta">
            <span class="ws-card-nodes">${(c.node_count != null ? c.node_count : 0)} ${L('节点','nodes')}</span>
            <span class="ws-card-meta-dot"></span>
            <span class="ws-card-time">${formatCanvasTime(c.updated_at || c.created_at)}</span>
        </div>
        <div class="ws-card-delete-confirm">
            <div class="ws-card-delete-title">${L('移入回收站？','Move to trash?')}</div>
            <div class="ws-card-delete-actions">
                <button class="ws-card-delete-yes" type="button">${L('删除','Delete')}</button>
                <button class="ws-card-delete-no" type="button">${L('取消','Cancel')}</button>
            </div>
        </div>`;
    attachCardDrag(card, c);
    attachCardReorder(card, c);
    card.addEventListener('click', event => {
        if(boardView !== 'cards' || Date.now() < suppressCardClickUntil || event.target.closest('button,input')) return;
        if(event.ctrlKey || event.metaKey){
            selectedCanvasIds.has(c.id) ? selectedCanvasIds.delete(c.id) : selectedCanvasIds.add(c.id);
            refreshCanvasSelection();
        } else openCanvas(c);
    });
    card.addEventListener('keydown', event => {
        if(event.target === card && boardView === 'cards' && event.altKey && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)){
            event.preventDefault();
            const ids = visibleCanvases().map(item => item.id), index = ids.indexOf(c.id);
            const backward = ['ArrowLeft','ArrowUp'].includes(event.key);
            if((backward && index > 0) || (!backward && index < ids.length - 1)){
                reorderCanvasCard(c.id, ids[backward ? index - 1 : index + 2] || null);
                boardWorld.querySelector(`[data-canvas-id="${CSS.escape(c.id)}"]`)?.focus();
            }
            return;
        }
        if(event.target !== card || !['Enter', ' '].includes(event.key)) return;
        event.preventDefault();
        openCanvas(c);
    });
    const menuBtn = card.querySelector('.ws-card-menu');
    menuBtn.onmousedown = e => e.stopPropagation();
    menuBtn.onclick = e => { e.stopPropagation(); openCardMenu(c.id, menuBtn); };
    card.querySelector('.ws-card-delete-confirm').onmousedown = e => e.stopPropagation();
    card.querySelector('.ws-card-delete-yes').onclick = e => { e.stopPropagation(); deleteCanvas(c.id); };
    card.querySelector('.ws-card-delete-no').onclick = e => { e.stopPropagation(); card.classList.remove('confirming-delete'); };
    return card;
}

/* ===== Card ordering (independent of free-view coordinates) ===== */
function reorderCanvasCard(id, beforeId){
    if(!canvasListReady || boardView !== 'cards' || canvasOpening || window.StudioSession?.isPreparing()) return;
    const previous = visibleCanvases().map(item => item.id);
    if(!previous.includes(id) || id === beforeId || (beforeId && !previous.includes(beforeId))) return;
    const next = previous.filter(item => item !== id);
    next.splice(beforeId ? next.indexOf(beforeId) : next.length, 0, id);
    if(next.every((item, index) => item === previous[index])) return;
    cardOrders.all = next;
    rememberBoardPreferences();
    window.StudioSession?.schedule();
    renderBoard();
    setStatus(L(`已移到第 ${next.indexOf(id) + 1} 位`, `Moved to position ${next.indexOf(id) + 1}`));
}
function cardDropBefore(event){
    const cards = [...boardWorld.querySelectorAll('.ws-card')].filter(card => card.dataset.canvasId !== cardDragId);
    for(const card of cards){
        const rect = card.getBoundingClientRect();
        if(event.clientY < rect.top || (event.clientY <= rect.bottom && event.clientX < rect.left + rect.width / 2)) return card.dataset.canvasId;
    }
    return null;
}
function finishCardReorder(){
    boardWorld.querySelectorAll('.ws-card').forEach(card => card.classList.remove('dragging','drop-before','drop-after'));
    if(cardDragId) suppressCardClickUntil = Date.now() + 350;
    cardDragId = null;
}
function attachCardReorder(card, canvas){
    card.draggable = boardView === 'cards';
    if(boardView === 'cards') card.title = L('拖动调整顺序；Alt + 方向键也可移动', 'Drag to reorder; Alt + arrow keys also move this card');
    card.addEventListener('mousedown', event => {
        if(boardView === 'cards') card.draggable = !event.target.closest('button,input,textarea');
    });
    card.addEventListener('dragstart', event => {
        if(boardView !== 'cards' || !canvasListReady || canvasOpening || window.StudioSession?.isPreparing()){
            event.preventDefault();
            return;
        }
        closeCreateCard();
        closeCardMenu();
        cardDragId = canvas.id;
        card.classList.add('dragging');
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', canvas.id);
    });
    card.addEventListener('dragend', finishCardReorder);
}
function onCardDragOver(event){
    if(!cardDragId || boardView !== 'cards') return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const beforeId = cardDropBefore(event);
    const cards = [...boardWorld.querySelectorAll('.ws-card')].filter(card => card.dataset.canvasId !== cardDragId);
    cards.forEach((card, index) => {
        card.classList.toggle('drop-before', card.dataset.canvasId === beforeId);
        card.classList.toggle('drop-after', !beforeId && index === cards.length - 1);
    });
}
function onCardDrop(event){
    if(!cardDragId || boardView !== 'cards') return;
    event.preventDefault();
    const id = cardDragId, beforeId = cardDropBefore(event);
    finishCardReorder();
    reorderCanvasCard(id, beforeId);
}

/* ===== Free-view drag vs click ===== */
function attachCardDrag(card, c){
    card.addEventListener('mousedown', e => {
        if(boardView === 'cards') return;
        if(e.button !== 0) return;
        if(e.target.closest('.ws-card-menu')) return;
        if(e.target.closest('.ws-card-delete-confirm')) return;
        if(card.querySelector('.ws-card-title-input')) return; // editing title
        e.stopPropagation();
        closeCardMenu();
        const startWorld = screenToWorld(e.clientX, e.clientY);
        const origX = c.board_x || 0, origY = c.board_y || 0;
        let moved = false;
        const onMove = ev => {
            const w = screenToWorld(ev.clientX, ev.clientY);
            const dx = w.x - startWorld.x, dy = w.y - startWorld.y;
            if(!moved && (Math.abs(dx * viewport.scale) > 5 || Math.abs(dy * viewport.scale) > 5)){
                moved = true; card.classList.add('dragging');
            }
            if(moved){
                c.board_x = origX + dx; c.board_y = origY + dy;
                card.style.left = c.board_x + 'px';
                card.style.top = c.board_y + 'px';
            }
        };
        const onUp = () => {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            card.classList.remove('dragging');
            if(moved){
                persistMeta(c.id, { board_x: Math.round(c.board_x), board_y: Math.round(c.board_y) });
            } else {
                openCanvas(c);
            }
        };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
    });
}

async function openCanvas(c){
    if(!canvasListReady || canvasOpening || window.StudioSession?.isPreparing()) return;
    if(canvasExport) return setStatus(L('请先等待导出完成或取消导出','Wait for the export to finish or cancel it first'));
    canvasOpening = true;
    try {
        await window.StudioSession?.flush();
        const enc = encodeURIComponent(c.id);
        const project = encodeURIComponent(c.project || 'default');
        const page = c.kind === 'smart' ? 'smart-canvas' : 'canvas';
        const route = `/static/${page}.html?id=${enc}&project=${project}`;
        window.location.href = window.frameElement?.ownerDocument.defaultView.versionedCanvasFrameSrc?.(route) || route;
    } catch(error){
        canvasOpening = false;
        setStatus(L('画布列表状态保存失败：','Canvas list could not be saved: ') + error.message);
    }
}

/* ===== Card create flow ===== */
let createCardEl = null;
function canvasKindLabel(kind){
    return kind === 'smart' ? L('智能画布','Smart canvas') : L('普通画布','Classic canvas');
}
function closeCreateCard(){
    createCardEl?.remove();
    createCardEl = null;
    board?.classList.remove('creating-canvas');
}
function openCreateCard(worldPt){
    closeCreateCard();
    closeCardMenu();
    const el = document.createElement('div');
    el.className = 'ws-create-card';
    el.style.left = worldPt.x + 'px';
    el.style.top = worldPt.y + 'px';
    el.innerHTML = `
        <div class="ws-create-title">${L('新建画布','New canvas')}</div>
        <input class="ws-create-input" type="text" maxlength="80" placeholder="${L('画布名称（可留空）','Canvas name (optional)')}">
        <div class="ws-create-actions">
            <button class="ws-create-confirm" type="button">${L('创建','Create')}</button>
            <button class="ws-create-cancel" type="button">${L('取消','Cancel')}</button>
        </div>`;
    boardWorld.appendChild(el);
    createCardEl = el;
    board?.classList.add('creating-canvas');
    el.addEventListener('mousedown', e => e.stopPropagation());
    const input = el.querySelector('input');
    input.focus();
    const confirm = () => createCanvasOnBoard(input.value.trim(), worldPt);
    el.querySelector('.ws-create-confirm').onclick = confirm;
    el.querySelector('.ws-create-cancel').onclick = closeCreateCard;
    input.onkeydown = e => {
        e.stopPropagation();
        if(e.key === 'Enter'){ e.preventDefault(); confirm(); }
        if(e.key === 'Escape'){ e.preventDefault(); closeCreateCard(); }
    };
}

async function createCanvasOnBoard(title, worldPt){
    const base = L('画布','Canvas');
    const name = title || `${base} ${new Date().toLocaleTimeString(langIsEn() ? 'en-US' : 'zh-CN', { hour: '2-digit', minute: '2-digit' })}`;
    closeCreateCard();
    try {
        const res = await fetch('/api/canvases', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: name,
                icon: '🧩',
                kind: 'classic',
                board_x: Math.round(worldPt.x),
                board_y: Math.round(worldPt.y)
            })
        });
        if(!res.ok) throw new Error('create canvas failed');
        const data = await res.json();
        const nc = data.canvas;
        if(nc){
            if(nc.board_x == null) nc.board_x = Math.round(worldPt.x);
            if(nc.board_y == null) nc.board_y = Math.round(worldPt.y);
            canvases.push(nc);
            renderBoard();
        }
    } catch(e){ console.error(e); setStatus(L('创建失败','Create failed')); }
}

/* ===== Card context menu (rename / delete / move) ===== */
function closeCardMenu(){ document.querySelector('.ws-card-pop:not(#boardMenu)')?.remove(); }
function positionAnchoredMenu(pop, anchorBtn, fallbackWidth = 188, fallbackHeight = 120){
    const rect = anchorBtn.getBoundingClientRect();
    const width = pop.offsetWidth || fallbackWidth;
    const height = pop.offsetHeight || fallbackHeight;
    const left = Math.min(rect.left, window.innerWidth - width - 12);
    let top = rect.bottom + 6;
    if(top + height > window.innerHeight - 12) top = rect.top - height - 6;
    pop.style.left = Math.round(Math.max(12, left)) + 'px';
    pop.style.top = Math.round(Math.max(12, top)) + 'px';
}
function openCardMenu(canvasId, anchorBtn){
    closeCardMenu();
    const c = canvases.find(x => x.id === canvasId);
    if(!c) return;
    const pop = document.createElement('div');
    pop.className = 'ws-card-pop';
    pop.innerHTML = `
        <button class="ws-pop-item" data-act="rename"><i data-lucide="pencil" class="w-4 h-4"></i><span>${L('重命名','Rename')}</span></button>
        <button class="ws-pop-item" data-act="export"><i data-lucide="download" class="w-4 h-4"></i><span>${L('导出画布','Export canvas')}</span></button>
        <button class="ws-pop-item" data-act="export-assets"><i data-lucide="archive" class="w-4 h-4"></i><span>${L('导出画布 + 资源','Export with assets')}</span></button>
        <div class="ws-pop-sep"></div>
        <button class="ws-pop-item danger" data-act="delete"><i data-lucide="trash-2" class="w-4 h-4"></i><span>${L('删除','Delete')}</span></button>`;
    document.body.appendChild(pop);
    positionAnchoredMenu(pop, anchorBtn, 188, 120);
    pop.querySelector('[data-act="rename"]').onclick = () => { closeCardMenu(); startCardRename(canvasId); };
    pop.querySelector('[data-act="export"]').onclick = () => { closeCardMenu(); exportCanvas(canvasId); };
    pop.querySelector('[data-act="export-assets"]').onclick = () => { closeCardMenu(); exportCanvasWithResources(canvasId); };
    pop.querySelector('[data-act="delete"]').onclick = () => { closeCardMenu(); showCardDeleteConfirm(canvasId); };
    refreshIcons();
}

function showCardDeleteConfirm(canvasId){
    const card = boardWorld.querySelector(`.ws-card[data-canvas-id="${CSS.escape(canvasId)}"]`);
    if(!card) return;
    boardWorld.querySelectorAll('.ws-card.confirming-delete').forEach(el => {
        if(el !== card) el.classList.remove('confirming-delete');
    });
    card.classList.add('confirming-delete');
}

/* ===== Export canvas (download the full canvas JSON) ===== */
async function exportCanvas(id){
    const c = canvases.find(x => x.id === id);
    setStatus(L('正在导出...','Exporting...'));
    try {
        const res = await fetch(`/api/canvases/${encodeURIComponent(id)}`);
        if(!res.ok) throw new Error('export failed');
        const data = await res.json();
        const cv = data.canvas || data;
        const base = String((c?.title) || cv.title || 'canvas').replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 60) || 'canvas';
        const blob = new Blob([JSON.stringify(cv, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = base + '.json';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        setStatus(L('已导出','Exported'));
    } catch(e){ console.error(e); setStatus(L('导出失败','Export failed')); }
}

/* ===== Export canvas with referenced resources ===== */
let canvasExport = null;

function safeExportBase(name, fallback = 'canvas'){
    return String(name || fallback).replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 60) || fallback;
}

function collectCanvasResourceUrls(value, out = [], seen = new Set()){
    if(value == null) return out;
    if(typeof value === 'string'){
        const text = value.trim();
        if(isCanvasResourceUrl(text) && !seen.has(text)){
            seen.add(text);
            out.push(text);
        }
        return out;
    }
    if(Array.isArray(value)){
        value.forEach(item => collectCanvasResourceUrls(item, out, seen));
        return out;
    }
    if(typeof value === 'object'){
        Object.values(value).forEach(item => collectCanvasResourceUrls(item, out, seen));
    }
    return out;
}

function isCanvasResourceUrl(url){
    return url.startsWith('/assets/') || url.startsWith('/output/') || /^https?:\/\//i.test(url);
}

function exportResourceName(url, index, used){
    let name = '';
    try {
        const parsed = new URL(url, location.origin);
        name = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || '');
    } catch(e) {
        name = String(url || '').split(/[?#]/)[0].split('/').pop() || '';
    }
    name = safeExportBase(name || `resource-${String(index + 1).padStart(3, '0')}`, `resource-${index + 1}`);
    if(!/\.[a-z0-9]{1,8}$/i.test(name)) name += '.bin';
    let finalName = name;
    const dot = finalName.lastIndexOf('.');
    const stem = dot > 0 ? finalName.slice(0, dot) : finalName;
    const ext = dot > 0 ? finalName.slice(dot) : '';
    let suffix = 2;
    while(used.has(finalName)){
        finalName = `${stem}-${suffix}${ext}`;
        suffix++;
    }
    used.add(finalName);
    return finalName;
}

async function canvasExportRequest(path, options){
    const response = await fetch(`/api/storage/exports${path}`, options);
    const payload = await response.json();
    if(!response.ok){
        const error = new Error(payload.detail || L('导出请求失败','Export request failed'));
        error.status = response.status;
        throw error;
    }
    return payload;
}

async function cancelCanvasExport(){
    const task = canvasExport;
    if(!task || task.cancelRequested) return;
    task.cancelRequested = true;
    task.button.disabled = true;
    task.label.textContent = L('正在取消导出…','Cancelling export…');
    if(!task.id) return;
    try {
        await canvasExportRequest(`/${encodeURIComponent(task.id)}/cancel`, {method:'POST'});
    } catch(error){
        task.cancelRequested = false;
        task.button.disabled = false;
        setStatus(L('取消失败，可再次点击取消：','Cancellation failed; try again: ') + error.message);
    }
}

async function exportCanvasWithResources(id){
    if(canvasExport) return setStatus(L('已有导出任务，请等待完成或取消','An export is already running; wait or cancel it'));
    if(window.StudioSession?.isPreparing()) return;
    const c = canvases.find(x => x.id === id);
    const progress = document.createElement('div');
    progress.className = 'ws-status show';
    progress.style.cssText = 'pointer-events:auto;max-width:calc(100% - 24px);display:flex;align-items:center;gap:12px';
    const label = document.createElement('span');
    label.setAttribute('role', 'status');
    label.textContent = L('正在收集资源…','Collecting assets…');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = L('取消导出','Cancel export');
    button.style.cssText = 'color:inherit;background:transparent;border:1px solid currentColor;border-radius:6px;padding:4px 8px;white-space:nowrap;cursor:pointer';
    button.onclick = cancelCanvasExport;
    progress.append(label, button);
    board.appendChild(progress);
    const task = canvasExport = {id:'', cancelRequested:false, label, button};
    try {
        const res = await fetch(`/api/canvases/${encodeURIComponent(id)}`);
        if(!res.ok) throw new Error('export failed');
        const data = await res.json();
        const cv = data.canvas || data;
        const base = safeExportBase((c?.title) || cv.title || 'canvas');
        const urls = collectCanvasResourceUrls(cv);
        if(urls.length > 998) throw new Error(L('资源超过 998 个，请拆分画布后导出','More than 998 assets; split the canvas before exporting'));
        const usedNames = new Set(['canvas.json', 'resources-manifest.json']);
        const items = urls.map((url, index) => ({url, name:exportResourceName(url, index, usedNames)}));
        const manifest = {canvas_id:id, resources:items.map(item => ({url:item.url, file:item.name}))};
        for(const [name, value] of [['canvas.json', cv], ['resources-manifest.json', manifest]]){
            if(task.cancelRequested) return setStatus(L('导出已取消','Export cancelled'));
            const ref = await StudioSession.persistFile(new File([JSON.stringify(value, null, 2)], name, {type:'application/json'}));
            items.push({url:ref.url, name});
        }
        if(task.cancelRequested) return setStatus(L('导出已取消','Export cancelled'));
        let job = await canvasExportRequest('', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({items, filename:`${base}.zip`})});
        task.id = job.id;
        if(task.cancelRequested){ task.cancelRequested = false; await cancelCanvasExport(); }
        let warned = false;
        while(['queued', 'running'].includes(job.status)){
            if(!task.cancelRequested) label.textContent = L(`正在打包 ${job.completed || 0}/${job.total || items.length}`, `Packing ${job.completed || 0}/${job.total || items.length}`);
            await new Promise(resolve => setTimeout(resolve, 1000));
            try {
                job = await canvasExportRequest(`/${encodeURIComponent(task.id)}`);
                warned = false;
            } catch(error){
                if(error.status === 404) throw error;
                if(!warned) setStatus(L('暂时无法查询导出进度，正在重试','Export status unavailable; retrying'));
                warned = true;
            }
        }
        if(task.cancelRequested || job.status === 'cancelled') return setStatus(L('导出已取消','Export cancelled'));
        if(job.status !== 'completed') throw new Error(job.error || L('导出失败','Export failed'));
        const a = document.createElement('a');
        a.href = `/api/storage/exports/${encodeURIComponent(task.id)}/download`;
        a.download = `${base}.zip`;
        document.body.appendChild(a); a.click(); a.remove();
        setStatus(L(`已开始下载 ${urls.length} 个资源`, `Downloading ${urls.length} assets`));
    } catch(e){ console.error(e); setStatus(L('导出失败：','Export failed: ') + e.message); }
    finally { canvasExport = null; progress.remove(); }
}

function startCardRename(canvasId){
    const card = boardWorld.querySelector(`.ws-card[data-canvas-id="${CSS.escape(canvasId)}"]`);
    const c = canvases.find(x => x.id === canvasId);
    if(!card || !c) return;
    const titleEl = card.querySelector('.ws-card-title');
    if(!titleEl || titleEl.querySelector('input')) return;
    const input = document.createElement('input');
    input.type = 'text'; input.maxLength = 80; input.value = c.title || '';
    input.className = 'ws-card-title-input';
    titleEl.innerHTML = ''; titleEl.appendChild(input);
    input.onmousedown = e => e.stopPropagation();
    input.onclick = e => e.stopPropagation();
    input.focus(); input.select();
    let done = false;
    const finish = commit => {
        if(done) return; done = true;
        const v = input.value.trim();
        if(commit && v && v !== c.title) setCanvasTitle(canvasId, v);
        else renderBoard();
    };
    input.onblur = () => finish(true);
    input.onkeydown = e => {
        e.stopPropagation();
        if(e.key === 'Enter'){ e.preventDefault(); finish(true); }
        if(e.key === 'Escape'){ e.preventDefault(); finish(false); }
    };
}

async function setCanvasTitle(id, title){
    const c = canvases.find(x => x.id === id);
    if(c) c.title = title;
    renderBoard();
    await persistMeta(id, { title });
}

async function persistMeta(id, patch){
    try {
        const res = await fetch(`/api/canvases/${encodeURIComponent(id)}/meta`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patch)
        });
        if(!res.ok) throw new Error('meta save failed');
        const data = await res.json();
        if(data.canvas){
            const idx = canvases.findIndex(x => x.id === id);
            if(idx >= 0) canvases[idx] = { ...canvases[idx], ...data.canvas };
        }
    } catch(e){ console.error(e); setStatus(L('保存失败','Save failed')); }
}

/* ===== Delete canvas (soft -> trash, with confirm) ===== */
async function deleteCanvas(id){
    const c = canvases.find(x => x.id === id);
    if(!c) return;
    try {
        const res = await fetch(`/api/canvases/${encodeURIComponent(id)}`, { method: 'DELETE' });
        if(!res.ok) throw new Error('delete failed');
        canvases = canvases.filter(x => x.id !== id);
        renderBoard();
        setStatus(L('已移入回收站','Moved to trash'));
    } catch(e){ console.error(e); setStatus(L('删除失败','Delete failed')); }
}

/* ===== Trash / recycle bin ===== */
async function openTrashView(){
    trashPanel.classList.add('active');
    closeCardMenu(); closeCreateCard();
    await loadTrash();
}
function closeTrashView(){
    trashPanel.classList.remove('active');
}
async function loadTrash(){
    try {
        const res = await fetch('/api/canvases/trash');
        if(!res.ok) throw new Error('trash load failed');
        const data = await res.json();
        deletedCanvases = (data.canvases || []).filter(c => c.kind !== 'smart');
        renderTrash();
    } catch(e){ console.error(e); setStatus(L('加载回收站失败','Load trash failed')); }
}
function renderTrash(){
    trashListEl.innerHTML = '';
    if(!deletedCanvases.length){
        const empty = document.createElement('div');
        empty.className = 'ws-trash-empty';
        empty.textContent = L('回收站为空','Trash is empty');
        trashListEl.appendChild(empty);
        return;
    }
    deletedCanvases.forEach(c => {
        const card = document.createElement('div');
        card.className = 'ws-trash-card';
        card.dataset.canvasId = c.id;
        card.innerHTML = `
            <div class="ws-card-top">
                <span class="ws-card-icon">${renderCanvasIcon(c.icon, 17)}</span>
                <span class="ws-card-kind classic">${canvasKindLabel(c.kind)}</span>
            </div>
            <div class="ws-card-title">${escapeHtml(c.title)}</div>
            <div class="ws-card-meta"><span class="ws-card-time">${formatCanvasTime(c.deleted_at)}</span></div>
            <div class="ws-card-actions">
                <button class="ws-trash-act restore" type="button"><i data-lucide="rotate-ccw" class="w-3.5 h-3.5"></i><span>${L('恢复','Restore')}</span></button>
                <button class="ws-trash-act purge" type="button"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i><span>${L('彻底删除','Delete')}</span></button>
            </div>
            <div class="ws-trash-confirm">
                <div class="ws-trash-confirm-title">${L('彻底删除画布及未共用的本地素材？不可恢复','Permanently delete this canvas and its unshared local media?')}</div>
                <div class="ws-trash-confirm-actions">
                    <button class="ws-trash-confirm-yes" type="button">${L('删除','Delete')}</button>
                    <button class="ws-trash-confirm-no" type="button">${L('取消','Cancel')}</button>
                </div>
            </div>`;
        card.querySelector('.ws-trash-act.restore').onclick = () => restoreCanvas(c.id);
        card.querySelector('.ws-trash-act.purge').onclick = () => card.classList.add('confirming');
        card.querySelector('.ws-trash-confirm-yes').onclick = () => purgeCanvas(c.id);
        card.querySelector('.ws-trash-confirm-no').onclick = () => card.classList.remove('confirming');
        trashListEl.appendChild(card);
    });
    refreshIcons();
}
async function restoreCanvas(id){
    try {
        const res = await fetch(`/api/canvases/${encodeURIComponent(id)}/restore`, { method: 'POST' });
        if(!res.ok) throw new Error('restore failed');
        deletedCanvases = deletedCanvases.filter(c => c.id !== id);
        await loadAll();           // restored canvas returns to its stored project
        renderTrash();
        setStatus(L('已恢复','Restored'));
    } catch(e){ console.error(e); setStatus(L('恢复失败','Restore failed')); }
}
async function purgeCanvas(id){
    try {
        const res = await fetch(`/api/canvases/${encodeURIComponent(id)}/purge`, { method: 'DELETE' });
        if(!res.ok) throw new Error('purge failed');
        deletedCanvases = deletedCanvases.filter(c => c.id !== id);
        renderTrash();
        setStatus(L('已彻底删除','Deleted'));
    } catch(e){ console.error(e); setStatus(L('删除失败','Delete failed')); }
}

/* ===== Event bindings ===== */
board.addEventListener('mousedown', onBoardPanStart);
document.addEventListener('mousemove', onBoardPanMove);
document.addEventListener('mouseup', onBoardPanEnd);
board.addEventListener('wheel', onBoardWheel, { passive: false });
function onBoardDoubleClick(event){
    if(!canvasListReady || canvasOpening || window.StudioSession?.isPreparing()) return;
    if(event.target.closest('.ws-card,.ws-create-card,button,input,textarea,select')) return;
    openCreateCard(boardView === 'cards' ? boardCenterWorld() : screenToWorld(event.clientX, event.clientY));
}
board.addEventListener('dblclick', onBoardDoubleClick);
board.addEventListener('dragover', onCardDragOver);
board.addEventListener('drop', onCardDrop);

newCanvasBtn.addEventListener('click', () => openCreateCard(boardCenterWorld()));
emptyCreateCanvasBtn?.addEventListener('mousedown', e => e.stopPropagation());
emptyCreateCanvasBtn?.addEventListener('click', e => {
    e.stopPropagation();
    openCreateCard(boardCenterWorld());
});
boardRefreshBtn.addEventListener('click', loadAll);
boardResetViewBtn.addEventListener('click', resetView);
canvasCardView.addEventListener('click', () => setBoardView('cards'));
canvasFreeView.addEventListener('click', () => setBoardView('free'));

const boardMenu = document.getElementById('boardMenu');
const openBoardTrash = document.getElementById('openBoardTrash');
board.addEventListener('contextmenu', e => {
    if(e.target.closest('.ws-card,.ws-create-card,button')) return;
    e.preventDefault();
    closeCardMenu();
    openBoardTrash.textContent = L('回收站','Trash');
    boardMenu.showPopover();
    const bounds = boardMenu.getBoundingClientRect();
    boardMenu.style.left = Math.max(0, Math.min(e.clientX, innerWidth - bounds.width)) + 'px';
    boardMenu.style.top = Math.max(0, Math.min(e.clientY, innerHeight - bounds.height)) + 'px';
    openBoardTrash.focus();
});
openBoardTrash.addEventListener('click', () => {
    boardMenu.hidePopover();
    openTrashView();
    trashCloseBtn.focus();
});
trashCloseBtn.addEventListener('click', closeTrashView);

// close card menu when clicking outside
document.addEventListener('mousedown', e => {
    if(!e.target.closest('.ws-card-pop') && !e.target.closest('.ws-card-menu')){
        closeCardMenu();
    }
    if(document.querySelector('.ws-card.confirming-delete') && !e.target.closest('.ws-card.confirming-delete')){
        boardWorld.querySelectorAll('.ws-card.confirming-delete').forEach(el => el.classList.remove('confirming-delete'));
    }
});

document.addEventListener('keydown', e => {
    if(e.key !== 'Escape') return;
    closeCardMenu();
    closeCreateCard();
    boardWorld.querySelectorAll('.ws-card.confirming-delete').forEach(el => el.classList.remove('confirming-delete'));
    if(trashPanel.classList.contains('active')) closeTrashView();
});

// language switch from parent (index.html) via postMessage
window.addEventListener('message', event => {
    if(event.origin !== location.origin || event.source !== window.parent) return;
    if(event.data?.type === 'studio-lang'){
        if(event.data.lang && window.StudioI18n) StudioI18n.sync();
    }
});
window.addEventListener('studio-lang-change', () => {
    canvasCardView.querySelector('span').textContent = L('卡片','Cards');
    canvasFreeView.querySelector('span').textContent = L('自由视图','Free view');
    renderBoard();
    if(trashPanel.classList.contains('active')) renderTrash();
});

/* ===== Boot ===== */
function canvasListBusy(){
    return !canvasListReady || Boolean(canvasListRestoreError) || Boolean(canvasExport) || canvasOpening || Boolean(cardDragId);
}
async function saveCanvasListDraft(){
    await canvasListRestored;
    if(canvasListRestoreError) throw canvasListRestoreError;
    const preferences = {boardView,cardOrders:JSON.parse(JSON.stringify(cardOrders))};
    await StudioSession.write({...preferences,fields:await StudioSession.captureForm()});
}
async function initializeCanvasList(){
    const workspace = document.getElementById('workspace');
    const previouslyInert = Boolean(workspace.inert);
    workspace.inert = true;
    try {
        const draft = await window.StudioSession?.read();
        if(draft) {
            await StudioSession.restoreForm(draft.fields);
            boardView = rememberedBoardView() || normalizeBoardView(draft.boardView || draft.view || draft.fields?.boardView?.value) || 'free';
            cardOrders = {...(draft.cardOrders || {}),...cardOrders};
        }
        rememberBoardPreferences();
        await loadAll();
        canvasListReady = true;
    } catch(error){
        canvasListRestoreError = error;
        setStatus(L('画布列表状态恢复失败，请刷新后重试：','Canvas list could not be restored; refresh to retry: ') + error.message);
    } finally {
        workspace.inert = previouslyInert || !canvasListReady;
        finishCanvasListRestore();
    }
}
window.StudioSession?.register({isBusy:canvasListBusy,save:saveCanvasListDraft});
window.StudioI18n?.apply?.();
applyViewport();
void initializeCanvasList();
refreshIcons();
