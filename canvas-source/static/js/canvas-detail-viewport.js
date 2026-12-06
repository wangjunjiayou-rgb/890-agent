// Keep the complete canvas model; only the nearby, readable node bodies need DOM.
const canvasDetailRoots = new Map();
const canvasDetailScrolls = new Map();
const canvasDetailPlayback = new Map();
const canvasDetailDirty = new Set();
let canvasDetailCanvasId = null;
let canvasDetailFrame = 0;
let canvasBuildingNodeDetails = 0;
let canvasDetailFocusId = '';
const CANVAS_DETAIL_LIMIT = 48;
const CANVAS_DETAIL_COMPACT_SCALE = .34;
const CANVAS_DETAIL_EXPAND_SCALE = .38;
let canvasDetailZoomReadable = null;
const canvasDetailMedia = new Set();
const canvasDetailPresentations = new WeakMap();
const canvasDetailMediaLoads = new Map();
let canvasDetailMediaFrame = 0;
const CANVAS_PERFORMANCE_MODE_KEY = 'canvas_performance_mode_v1';
let canvasPerformanceMode = readCanvasPerformanceMode();
let canvasPerformanceModeInitialized = false;

function readCanvasPerformanceMode(){
    try { return localStorage.getItem(CANVAS_PERFORMANCE_MODE_KEY) === '1'; }
    catch(_){ return false; }
}
function syncCanvasPerformanceModeButton(){
    const button = document.getElementById('canvasPerformanceToggle');
    if(!button) return;
    button.setAttribute('aria-pressed', String(canvasPerformanceMode));
    setWorkbenchTooltip(button, canvasPerformanceMode
        ? '缩小时简化节点，减少大画布卡顿。'
        : '视野内完整显示节点，大画布可能更慢。');
}
function setCanvasPerformanceMode(enabled, persist=true){
    const changed = canvasPerformanceMode !== enabled;
    canvasPerformanceMode = enabled;
    if(persist){
        try { localStorage.setItem(CANVAS_PERFORMANCE_MODE_KEY, enabled ? '1' : '0'); }
        catch(_){} // A blocked browser store must not prevent this page from switching.
    }
    syncCanvasPerformanceModeButton();
    if(changed){
        canvasDetailZoomReadable = null;
        if(typeof syncGroupMediaLayoutsForViewport === 'function') syncGroupMediaLayoutsForViewport();
        scheduleCanvasDetailVisibility();
    }
}
function toggleCanvasPerformanceMode(){ setCanvasPerformanceMode(!canvasPerformanceMode); }
function initCanvasPerformanceMode(){
    syncCanvasPerformanceModeButton();
    if(canvasPerformanceModeInitialized) return;
    canvasPerformanceModeInitialized = true;
    window.addEventListener('storage', event => {
        if(event.key !== null && event.key !== CANVAS_PERFORMANCE_MODE_KEY) return;
        try { if(event.storageArea && event.storageArea !== localStorage) return; }
        catch(_){ return; }
        setCanvasPerformanceMode(event.newValue === '1', false);
    });
}

function canvasDetailIsCompact(el){ return el?.classList.contains('canvas-node-compact'); }
function canvasDetailPinned(el){
    if(!el) return false;
    const id = el.dataset.id;
    const active = document.activeElement;
    if(el.contains(active) && active?.classList?.contains('port')) return true;
    if((typeof canvasPortGesture !== 'undefined' && canvasPortGesture?.originId === id)
        || (typeof tempLink !== 'undefined' && tempLink?.from === id)
        || (typeof linkCreateState !== 'undefined' && linkCreateState?.originId === id)
        || el.classList.contains('port-hover')) return true;
    if(canvasDetailIsCompact(el)) return false;
    if(el.dataset.canvasComposing === '1' || el.dataset.canvasCompositionCommit === '1') return true;
    if(el.contains(active) && active?.matches?.('input,textarea,select,[contenteditable="true"]')) return true;
    if(typeof workbenchSelectNative !== 'undefined' && workbenchSelectNative && el.contains(workbenchSelectNative)) return true;
    if(el.querySelector('.prompt-mention-picker.open,.loop-number-popover.open,.param-popover.open')) return true;
    return [...el.querySelectorAll('video,audio')].some(media => !media.paused && !media.ended);
}
function canvasDetailRememberScroll(el){
    if(canvasDetailIsCompact(el)) return;
    const controls = [...el.querySelectorAll('.node-body,.llm-chat-log,.input-list,.video-img-list')];
    canvasDetailScrolls.set(el.dataset.id, controls.map(control => [control.scrollLeft, control.scrollTop]));
    el.querySelectorAll('video[data-url],audio[data-url]').forEach(media => {
        canvasDetailPlayback.set(canvasDetailPlaybackKey(media), captureMediaPlaybackState(media));
    });
}
function canvasDetailPlaybackKey(media){
    return `${media.closest('.node')?.dataset.id}:${media.closest('[data-display-order]')?.dataset.displayOrder || 0}:${media.dataset.url}`;
}
function restoreCanvasDetailPlayback(media){
    restoreMediaPlaybackState(media, canvasDetailPlayback.get(canvasDetailPlaybackKey(media)));
}
function canvasDetailRestoreScroll(el){
    const values = canvasDetailScrolls.get(el.dataset.id);
    if(!values) return;
    el.querySelectorAll('.node-body,.llm-chat-log,.input-list,.video-img-list').forEach((control, index) => {
        if(values[index]) [control.scrollLeft, control.scrollTop] = values[index];
    });
    el.querySelectorAll('video[data-url],audio[data-url]').forEach(restoreCanvasDetailPlayback);
}
function canvasDetailStatus(node){
    return ({queued:'排队中', running:'运行中', done:'完成', failed:'失败'})[node.runStatus] || '';
}
function canvasCompactNodeTitle(node){
    return node.title || ({image:'上传图片',prompt:'文案',generator:'图片生成',video:'视频生成',output:'输出',loop:'循环',group:'分组',llm:'文案生成',msgen:'图片生成',rh:'RunningHub',comfy:'ComfyUI',ltxDirector:'视频编辑'})[node.type] || node.type;
}
function focusCanvasDetailNode(node){
    if(!node) return;
    canvasDetailFocusId = node.id;
    if(zoomPreviewState) exitZoomPreviewToNode(node.id);
    else {
        const bounds = board.getBoundingClientRect();
        const rect = estimatedNodeRect(node);
        viewport.scale = Math.max(1, Math.min(1.15, (bounds.width - 64) / Math.max(1, rect.w)));
        viewport.x = bounds.width / 2 - (rect.x + rect.w / 2) * viewport.scale;
        viewport.y = bounds.height / 2 - (rect.y + Math.min(rect.h, bounds.height / viewport.scale) / 2) * viewport.scale;
        applyViewport();
        scheduleViewportSave();
    }
    selected.clear();
    selected.add(node.id);
    refreshSelectionVisuals();
    scheduleCanvasDetailVisibility();
}
function renderCanvasCompactNode(node){
    const el = document.createElement('div');
    const size = canvasNodeDisplaySize(node) || defaultNodeSize(node.type);
    const filledImage = node.type === 'image' && node.url && mediaKindForRef(node) === 'image';
    el.className = `node workbench-node ${node.type}-node canvas-node-compact sized ${filledImage ? 'has-image' : ''} ${canvasNodeHasOutsideHeader(node) ? 'has-outside-module-head' : ''} ${selected.has(node.id) ? 'selected' : ''}`;
    el.dataset.id = node.id;
    el.tabIndex = 0;
    el.setAttribute('aria-label', filledImage
        ? `${canvasMediaDisplayName(node.name || outputImageName(node.url) || 'image')}，${imageNodeResolutionLabel(node)}`
        : `${canvasCompactNodeTitle(node)}，双击或按 Enter 展开`);
    el.style.left = `${node.x}px`;
    el.style.top = `${node.y}px`;
    el.style.width = `${size.w}px`;
    el.style.height = `${size.h}px`;
    const images = node.type === 'group' ? groupImageItems(node) : (node.images || []);
    const first = node.type === 'image' ? node.url : outputUrlValue(images[0]);
    const videoPreview = first && mediaKindForRef(node.type === 'image' ? node : images[0]) === 'video';
    const preview = first ? `<img${filledImage ? ' class="node-img"' : ''} decoding="async" data-preview-src="${escapeAttr(canvasMediaPreviewUrl(first, 128))}" data-original-src="${escapeAttr(first)}" data-url="${escapeAttr(first)}"${videoPreview ? ' data-preview-kind="video"' : ''} draggable="false">` : '';
    // Keep filled images visually identical while retaining lightweight, lazy media at low zoom.
    el.innerHTML = (filledImage
        ? `<div class="node-body"><div class="image-wrap has-outside-image-name image-preview-wrap">${preview}<span class="image-node-meta-row">${imageNodeNameBadgeHtml(node, {outside:true})}${imageNodeResolutionBadgeHtml(node)}</span></div></div>`
        : `${canvasNodeHasOutsideHeader(node) ? canvasNodeHeaderHtml(node, `<span class="canvas-compact-status">${canvasDetailStatus(node)}</span>`) : `<div class="node-head"><span class="node-title">${escapeHtml(canvasCompactNodeTitle(node))}</span><span class="canvas-compact-status">${canvasDetailStatus(node)}</span></div>`}<div class="canvas-compact-body">${preview}<span class="canvas-compact-summary">${images.length ? `${images.length} 张结果` : '双击展开'}</span></div>`
    ) + '<div class="port in"></div><div class="port out"></div>';
    el.onclick = e => {
        e.stopPropagation();
        if(e.target.closest('.port,button')) return;
        if(e.ctrlKey || e.metaKey) selected.has(node.id) ? selected.delete(node.id) : selected.add(node.id);
        else if(!selected.has(node.id)){ selected.clear(); selected.add(node.id); }
        refreshSelectionVisuals();
    };
    el.onmousedown = e => { if(e.button === 0 && !e.target.closest('.port,button')) startNodeDrag(e, node); };
    el.ondblclick = e => { if(e.target.closest('button')) return; e.preventDefault(); e.stopPropagation(); focusCanvasDetailNode(node); };
    el.onkeydown = e => {
        if(e.key !== 'Enter' || e.target.closest?.('button')) return;
        e.preventDefault(); e.stopPropagation(); focusCanvasDetailNode(node);
    };
    bindCanvasNodePorts(el, node);
    refreshIcons(el);
    return el;
}
function renderCanvasDetailedNode(node){
    canvasBuildingNodeDetails++;
    try { return renderNode(node); }
    finally { canvasBuildingNodeDetails--; }
}
function resetCanvasDetailState(){
    if(canvasDetailCanvasId === canvas?.id) return;
    if(typeof cancelCanvasPortGesture === 'function') cancelCanvasPortGesture();
    if(typeof closeLinkCreateMenu === 'function') closeLinkCreateMenu();
    for(const el of [...nodesEl.children]){ releaseCanvasDetailMedia(el); el.remove(); }
    canvasDetailCanvasId = canvas?.id;
    canvasDetailRoots.clear();
    canvasDetailDirty.clear();
    canvasDetailScrolls.clear();
    canvasDetailPlayback.clear();
    canvasDetailFocusId = '';
    canvasDetailZoomReadable = null;
}
function reconcileCanvasDetailShells(nodeIds=null){
    resetCanvasDetailState();
    const dirtyIds = nodeIds === null ? null : new Set(nodeIds);
    const nodeById = new Map(nodes.map(node => [node.id, node]));
    const hidden = groupedCanvasChildIds(nodeById);
    for(const el of [...nodesEl.children]){
        const node = nodeById.get(el.dataset.id);
        if(!isCanvasNodeVisible(node, hidden)){
            releaseCanvasDetailMedia(el);
            el.remove();
            canvasDetailRoots.delete(el.dataset.id);
            canvasDetailDirty.delete(el.dataset.id);
            canvasDetailScrolls.delete(el.dataset.id);
            canvasDetailPlayback.delete(el.dataset.id);
            if(canvasDetailFocusId === el.dataset.id) canvasDetailFocusId = '';
        }
    }
    const fragment = document.createDocumentFragment();
    for(const node of nodes){
        if(!isCanvasNodeVisible(node, hidden)) continue;
        let el = canvasDetailRoots.get(node.id);
        if(!el?.isConnected){
            el = renderCanvasCompactNode(node);
            fragment.appendChild(el);
            canvasDetailRoots.set(node.id, el);
        } else {
            el.style.left = `${node.x}px`;
            el.style.top = `${node.y}px`;
            el.classList.toggle('selected', selected.has(node.id));
            if(!dirtyIds || dirtyIds.has(node.id)) canvasDetailDirty.add(node.id);
        }
    }
    nodesEl.appendChild(fragment);
    registerCanvasDetailMedia(nodesEl);
    scheduleCanvasDetailVisibility();
}
function canvasDetailCandidates(model, roots, view, scale, pinned){
    // One zoom decision for every node width; the gap prevents boundary flicker.
    if(scale <= CANVAS_DETAIL_COMPACT_SCALE) canvasDetailZoomReadable = false;
    else if(scale >= CANVAS_DETAIL_EXPAND_SCALE || canvasDetailZoomReadable === null) canvasDetailZoomReadable = true;
    const expanded = pad => ({x:view.x - pad / scale,y:view.y - pad / scale,w:view.w + pad * 2 / scale,h:view.h + pad * 2 / scale});
    const enter = expanded(240), retain = expanded(480);
    return model.map(node => {
        const el = roots.get(node.id);
        if(!el) return null;
        const full = !canvasDetailIsCompact(el);
        const rect = estimatedNodeRect(node);
        const visible = rectsIntersect(view, rect);
        const focused = node.id === canvasDetailFocusId && visible;
        const eligible = (!canvasPerformanceMode || focused || canvasDetailZoomReadable) && rectsIntersect(full ? retain : enter, rect);
        if(!eligible && !pinned.has(node.id)) return null;
        const distance = Math.hypot(rect.x + rect.w / 2 - view.x - view.w / 2, rect.y + rect.h / 2 - view.y - view.h / 2);
        return {node, visible, score:(focused ? -1e12 : 0) + (visible ? 0 : 1e9) + distance};
    }).filter(Boolean).sort((a,b) => a.score - b.score);
}
function scheduleCanvasDetailVisibility(){
    if(canvasDetailFrame) return;
    canvasDetailFrame = requestAnimationFrame(updateCanvasDetailVisibility);
}
function showNewCanvasGroup(group, previews){
    const candidate = canvasDetailCandidates(nodes, canvasDetailRoots, currentWorldViewRect(), Math.max(.01, viewport.scale || 1), new Set())
        .find(item => item.node.id === group.id && item.visible);
    if(!candidate) return;
    canvasDetailFocusId = group.id;
    updateCanvasDetailVisibility({priorityId:group.id, previews});
}
function captureCanvasDetailPreviews(root, previews=new Map()){
    root?.querySelectorAll('img[data-canvas-media-active]').forEach(img => {
        const shown = canvasDetailPresentations.get(img);
        if(shown?.lastSrc) previews.set(img.dataset.originalSrc, {src:shown.lastSrc,loaded:shown.lastKey});
    });
    return previews;
}
function restoreCanvasDetailPreviews(root, previews){
    root.querySelectorAll('img[data-canvas-media-active]').forEach(img => {
        const preview = previews.get(img.dataset.originalSrc);
        if(!preview) return;
        img.dataset.canvasMediaActive = '1';
        img.dataset.canvasMediaRequest = preview.loaded;
        const shown = canvasDetailPresentations.get(img);
        shown.lastSrc = preview.src;
        shown.lastKey = preview.loaded;
        presentCanvasDetailImage(img, preview.src, preview.loaded);
    });
}
function updateCanvasDetailVisibility({priorityId='', previews=new Map()}={}){
    cancelAnimationFrame(canvasDetailFrame);
    canvasDetailFrame = 0;
    if(!canvas || !nodesEl || document.hidden || (typeof canvasPageActive !== 'undefined' && !canvasPageActive)) return;
    const pinned = new Set();
    for(const [id,el] of canvasDetailRoots) if(canvasDetailPinned(el)) pinned.add(id);
    const scale = Math.max(.01, viewport.scale || 1);
    const wanted = new Set(pinned);
    let count = 0;
    for(const candidate of canvasDetailCandidates(nodes, canvasDetailRoots, currentWorldViewRect(), scale, pinned)){
        if(pinned.has(candidate.node.id)) continue;
        if((!canvasPerformanceMode && candidate.visible) || count < CANVAS_DETAIL_LIMIT){
            wanted.add(candidate.node.id);
            count++;
        }
    }
    const pending = [];
    const nodeById = new Map(nodes.map(node => [node.id,node]));
    for(const [id,el] of canvasDetailRoots){
        const node = nodeById.get(id);
        if(!node || !el.isConnected) continue;
        const full = !canvasDetailIsCompact(el);
        const dirty = canvasDetailDirty.has(id);
        if(pinned.has(id)) continue;
        // Keep the pointer's target stable until its final position is committed.
        if(dragNode?.node?.id === id || dragNode?.children?.some(child => child.node.id === id) || resizeNode?.node?.id === id) continue;
        if(full !== wanted.has(id) || dirty) pending.push({node,el,full:wanted.has(id)});
    }
    // Release old details before admitting newcomers so no frame exceeds the budget.
    pending.sort((a,b) => Number(a.full) - Number(b.full) || Number(b.node.id === priorityId) - Number(a.node.id === priorityId));
    // Read scroll positions before replacing any DOM to avoid a layout flush per node.
    pending.forEach(item => canvasDetailRememberScroll(item.el));
    const start = performance.now();
    const changed = [];
    let processed = 0;
    let priorityPending = pending.some(item => item.full && item.node.id === priorityId);
    for(const item of pending){
        // Cheap compaction can finish together; expensive detail creation still yields early.
        if(!priorityPending && ((item.full && processed >= 12) || (processed && performance.now() - start >= (item.full ? 4 : 8)))) break;
        if(!item.full && item.node.type === 'ltxDirector') destroyLTXEditor(item.node);
        const fresh = item.full ? renderCanvasDetailedNode(item.node) : renderCanvasCompactNode(item.node);
        const retained = captureCanvasDetailPreviews(item.el, item.node.id === priorityId ? new Map(previews) : new Map());
        releaseCanvasDetailMedia(item.el);
        item.el.replaceWith(fresh);
        canvasDetailRoots.set(item.node.id, fresh);
        canvasDetailDirty.delete(item.node.id);
        if(item.full){
            canvasDetailRestoreScroll(fresh);
            refreshIcons(fresh);
            measureCanvasOriginalMediaNodes(fresh);
            changed.push(item.node.id);
        }
        bindCanvasPreviewImageFallbacks(fresh);
        registerCanvasDetailMedia(fresh);
        restoreCanvasDetailPreviews(fresh, retained);
        if(item.node.id === priorityId) priorityPending = false;
        processed++;
    }
    if(changed.length){
        refreshGeometryAfterLayout(changed);
        syncSharedNodeToolbar(true);
    }
    scheduleCanvasDetailMedia();
    if(processed < pending.length) scheduleCanvasDetailVisibility();
}
function canvasDetailNodeUpdated(node){
    canvasDetailDirty.add(node.id);
    let el = canvasDetailRoots.get(node.id);
    if(!el?.isConnected && isCanvasNodeVisible(node)){
        el = renderCanvasCompactNode(node);
        nodesEl.appendChild(el);
        canvasDetailRoots.set(node.id,el);
        registerCanvasDetailMedia(el);
    }
    const status = el?.querySelector('.canvas-compact-status');
    if(status && status.textContent !== canvasDetailStatus(node)) status.textContent = canvasDetailStatus(node);
    scheduleCanvasDetailVisibility();
}

const canvasDetailMediaFailures = new Set();
function setCanvasDetailPresentation(img, state){
    const shown = canvasDetailPresentations.get(img);
    if(!shown) return;
    img.dataset.canvasMediaState = state;
    shown.placeholder.hidden = state === 'ready' || state === 'inactive';
    shown.placeholder.textContent = state === 'loading' && !shown.lastSrc ? (langIsEn() ? 'Loading image' : '图片加载中') : '';
    shown.placeholder.style.backgroundImage = state !== 'ready' && shown.lastSrc ? `url(${JSON.stringify(shown.lastSrc)})` : '';
    img.parentElement?.setAttribute('aria-busy', state === 'loading' && !shown.lastSrc ? 'true' : 'false');
}
function presentCanvasDetailImage(img, request, key){
    const shown = canvasDetailPresentations.get(img);
    shown.commit = {request,key};
    delete img.dataset.canvasMediaLoadedSrc;
    setCanvasDetailPresentation(img, 'loading');
    img.src = request;
    decodeCanvasDetailImage(img);
}
function decodeCanvasDetailImage(img){
    const shown = canvasDetailPresentations.get(img);
    const commit = shown?.commit;
    if(!commit || commit.decoding || !img.complete || !img.naturalWidth || img.getAttribute('src') !== commit.request) return;
    commit.decoding = true;
    const current = () => shown.commit === commit && img.isConnected && img.dataset.canvasMediaActive === '1'
        && img.getAttribute('src') === commit.request;
    const reveal = () => {
        if(!current()) return;
        shown.lastSrc = commit.request;
        shown.lastKey = commit.key;
        shown.commit = null;
        img.dataset.canvasMediaLoadedSrc = commit.key;
        delete img.dataset.canvasMediaRetryCount;
        setCanvasDetailPresentation(img, 'ready');
    };
    if(typeof img.decode === 'function') img.decode().then(reveal, () => { if(current()) retryCanvasDetailDecode(img); });
    else reveal();
}
function retryCanvasDetailDecode(img){
    const attempts = Number(img.dataset.canvasMediaRetryCount || 0);
    const shown = canvasDetailPresentations.get(img);
    shown.commit = null;
    if(attempts >= 4){ failCanvasDetailImage(img); return; }
    unsubscribeCanvasDetailImage(img);
    setCanvasDetailPresentation(img, 'loading');
    img.removeAttribute('src');
    delete img.dataset.canvasMediaLoadedSrc;
    img.dataset.canvasMediaRetryCount = String(attempts + 1);
    scheduleCanvasDetailMedia();
}
function canvasDetailPreviewTier(pixels){
    return [128,256,512,768,1024,1536,2048].find(tier => pixels <= tier) || 2048;
}
function releaseCanvasDetailMediaLoader(loader){
    loader.onload = loader.onerror = loader.onloadeddata = null;
    loader.removeAttribute('src');
    if(loader.tagName === 'VIDEO'){
        loader.pause();
        loader.load();
    }
}
function cancelCanvasDetailMediaJob(src, job){
    if(canvasDetailMediaLoads.get(src) !== job) return;
    canvasDetailMediaLoads.delete(src);
    job.settled = true;
    clearTimeout(job.timeout);
    if(job.loader){
        releaseCanvasDetailMediaLoader(job.loader);
        job.loader = null;
    }
    scheduleCanvasDetailMedia();
}
function unsubscribeCanvasDetailImage(img){
    for(const [src,job] of canvasDetailMediaLoads){
        if(job.images.delete(img) && !job.images.size) cancelCanvasDetailMediaJob(src,job);
    }
}
function deactivateCanvasDetailImage(img){
    unsubscribeCanvasDetailImage(img);
    img.dataset.canvasMediaActive = '0';
    const shown = canvasDetailPresentations.get(img);
    if(shown){ shown.commit = null; shown.lastSrc = ''; shown.lastKey = ''; }
    setCanvasDetailPresentation(img, 'inactive');
    img.dispatchEvent(new Event('canvas-media-deactivate'));
    img.removeAttribute('src');
    img.removeAttribute('srcset');
    delete img.dataset.canvasMediaLoadedSrc;
}
function releaseCanvasDetailMedia(root){
    root.querySelectorAll('img[data-canvas-media-active]').forEach(img => {
        deactivateCanvasDetailImage(img);
        canvasDetailMedia.delete(img);
    });
}
function registerCanvasDetailMedia(root){
    root.querySelectorAll('img[data-preview-src],img[data-group-lazy-src]').forEach(img => {
        if(canvasDetailMedia.has(img)) return;
        if(img.dataset.groupLazySrc){
            img.dataset.previewSrc = img.dataset.groupLazySrc;
            img.removeAttribute('data-group-lazy-src');
        }
        if(!img.dataset.originalSrc) img.dataset.originalSrc = canvasOriginalMediaUrl(img.dataset.previewSrc);
        canvasDetailMedia.add(img);
        if(!canvasDetailPresentations.has(img)){
            const placeholder = document.createElement('span');
            placeholder.className = 'canvas-preview-placeholder';
            placeholder.setAttribute('aria-hidden', 'true');
            img.parentElement.dataset.canvasPreviewSurface = '1';
            img.parentElement.appendChild(placeholder);
            canvasDetailPresentations.set(img, {placeholder,lastSrc:'',lastKey:'',commit:null});
            img.addEventListener('load', () => decodeCanvasDetailImage(img));
        }
        deactivateCanvasDetailImage(img);
    });
    bindCanvasPreviewImageFallbacks(root);
    scheduleCanvasDetailMedia();
}
function scheduleCanvasDetailMedia(){
    if(canvasDetailMediaFrame) return;
    canvasDetailMediaFrame = requestAnimationFrame(updateCanvasDetailMedia);
}
function canvasDetailImageVisible(img, boardRect, rectCache){
    let rect = img.getBoundingClientRect();
    if(!rect.width || !rect.height){
        const frame = img.closest?.('.smart-group-media-thumb');
        if(frame) rect = frame.getBoundingClientRect();
    }
    if(!rect.width || !rect.height || rect.right < boardRect.left - 96 || rect.left > boardRect.right + 96 || rect.bottom < boardRect.top - 96 || rect.top > boardRect.bottom + 96) return null;
    for(let parent = img.parentElement; parent && parent !== nodesEl; parent = parent.parentElement){
        let clip = rectCache.get(parent);
        if(clip === undefined){
            const style = getComputedStyle(parent);
            clip = /auto|scroll|hidden|clip/.test(`${style.overflowX} ${style.overflowY}`) ? parent.getBoundingClientRect() : null;
            rectCache.set(parent, clip);
        }
        if(clip && (rect.right <= clip.left || rect.left >= clip.right || rect.bottom <= clip.top || rect.top >= clip.bottom)) return null;
    }
    return rect;
}
function canvasDetailMediaSubscriber(img, src){
    return img.isConnected && img.dataset.canvasMediaActive === '1' && img.dataset.canvasMediaRequest === src;
}
function failCanvasDetailImage(img){
    canvasDetailMediaFailures.add(img.dataset.originalSrc || canvasOriginalMediaUrl(img.dataset.previewSrc));
    img.dataset.previewFailed = '1';
    canvasDetailPresentations.get(img).commit = null;
    setCanvasDetailPresentation(img, 'retry');
    img.removeAttribute('src');
    img.dispatchEvent(new Event('canvas-preview-failed'));
}
function handleCanvasDetailPreviewError(img){
    if(!canvasDetailMedia.has(img)) return false;
    // An abandoned src can report its error after the replacement has loaded.
    if(img.isConnected && img.dataset.canvasMediaActive === '1' && img.getAttribute('src')
        && img.complete && !img.naturalWidth){
        retryCanvasDetailDecode(img);
    }
    return true;
}
function retryCanvasDetailImage(img){
    if(!canvasDetailMedia.has(img) || !img.isConnected || document.hidden || !board
        || !canvasDetailImageVisible(img,board.getBoundingClientRect(),new Map())) return false;
    const original = img.dataset.originalSrc || canvasOriginalMediaUrl(img.dataset.previewSrc);
    canvasDetailMediaFailures.delete(original);
    for(const media of canvasDetailMedia){
        if((media.dataset.originalSrc || canvasOriginalMediaUrl(media.dataset.previewSrc)) !== original) continue;
        deactivateCanvasDetailImage(media);
        delete media.dataset.previewFailed;
        delete media.dataset.canvasMediaRetryCount;
    }
    scheduleCanvasDetailMedia();
    return true;
}
function restoreCanvasPreviewAfterOriginal(url){
    const original = canvasOriginalMediaUrl(url);
    for(const img of canvasDetailMedia){
        if(img.dataset.originalSrc === original && img.dataset.previewFailed === '1' && retryCanvasDetailImage(img)) break;
    }
    scheduleCanvasDetailMedia();
}
function startCanvasDetailMediaJob(src,job){
    if(canvasDetailMediaLoads.get(src) !== job || job.settled) return;
    for(const img of job.images) if(!canvasDetailMediaSubscriber(img,src)) job.images.delete(img);
    if(!job.images.size){ cancelCanvasDetailMediaJob(src,job); return; }
    // Only local media has a server thumbnail. Decode remote video into a real
    // poster within the same four visible request slots, never as an IMG source.
    const videoPreview = !src.startsWith('/api/media-preview?') && [...job.images].some(img => img.dataset.previewKind === 'video');
    const loader = videoPreview ? document.createElement('video') : new Image();
    let request = job.attempt ? canvasCacheBustedUrl(src) : src;
    job.loader = loader;
    const finish = failed => {
        if(job.settled || canvasDetailMediaLoads.get(src) !== job || job.loader !== loader) return;
        clearTimeout(job.timeout);
        releaseCanvasDetailMediaLoader(loader);
        job.loader = null;
        for(const img of job.images) if(!canvasDetailMediaSubscriber(img,src)) job.images.delete(img);
        if(failed && job.images.size && job.attempt < 4){
            job.attempt++;
            job.timeout = setTimeout(() => startCanvasDetailMediaJob(src,job),450 * job.attempt);
            return;
        }
        job.settled = true;
        canvasDetailMediaLoads.delete(src);
        for(const img of job.images){
            if(failed && img.complete && img.naturalWidth > 0 && img.getAttribute('src')){
                // A failed resolution change must not discard a usable preview.
                img.dataset.canvasMediaFailedRequest = src;
            } else if(failed) failCanvasDetailImage(img);
            else {
                delete img.dataset.previewFailed;
                delete img.dataset.canvasMediaFailedRequest;
                img.dataset.canvasMediaRetryCount = String(job.attempt);
                presentCanvasDetailImage(img, request, src);
            }
        }
        scheduleCanvasDetailMedia();
    };
    if(videoPreview){
        loader.muted = true;
        loader.playsInline = true;
        loader.preload = 'auto';
        loader.onloadeddata = () => {
            if(job.settled || canvasDetailMediaLoads.get(src) !== job || job.loader !== loader) return;
            try {
                if(!loader.videoWidth || !loader.videoHeight) throw new Error('Video frame unavailable');
                const poster = document.createElement('canvas');
                const scale = Math.min(1, 768 / Math.max(loader.videoWidth, loader.videoHeight));
                poster.width = Math.max(1, Math.round(loader.videoWidth * scale));
                poster.height = Math.max(1, Math.round(loader.videoHeight * scale));
                poster.getContext('2d').drawImage(loader, 0, 0, poster.width, poster.height);
                request = poster.toDataURL('image/jpeg', 0.82);
                finish(false);
            } catch(e) { finish(true); }
        };
    } else {
        loader.onload = () => {
            if(typeof loader.decode === 'function') loader.decode().then(() => finish(false), () => finish(true));
            else finish(false);
        };
    }
    loader.onerror = () => finish(true);
    job.timeout = setTimeout(() => finish(true),15000);
    loader.src = request;
}
function updateCanvasDetailMedia(){
    canvasDetailMediaFrame = 0;
    if(!board) return;
    const boardRect = board.getBoundingClientRect();
    const rectCache = new Map();
    const starts = new Map();
    for(const img of canvasDetailMedia){
        if(!img.isConnected){ deactivateCanvasDetailImage(img); canvasDetailMedia.delete(img); continue; }
        const rect = document.hidden || (typeof canvasPageActive !== 'undefined' && !canvasPageActive) ? null : canvasDetailImageVisible(img, boardRect, rectCache);
        if(!rect){
            if(img.dataset.canvasMediaActive !== '0') deactivateCanvasDetailImage(img);
            continue;
        }
        if(img.dataset.canvasMediaState === 'inactive') setCanvasDetailPresentation(img, 'loading');
        const original = img.dataset.originalSrc || canvasOriginalMediaUrl(img.dataset.previewSrc);
        const tier = canvasDetailPreviewTier(Math.max(rect.width,rect.height) * Math.min(2, window.devicePixelRatio || 1));
        const src = canvasMediaPreviewUrl(original, tier);
        if(img.dataset.previewFailed === '1' || canvasDetailMediaFailures.has(original)){
            if(img.dataset.canvasMediaActive !== '1'){
                img.dataset.canvasMediaActive = '1';
                failCanvasDetailImage(img);
            }
            continue;
        }
        if(img.dataset.canvasMediaFailedRequest === src && img.getAttribute('src')) continue;
        if(img.getAttribute('src') && (img.dataset.canvasMediaLoadedSrc === src || canvasDetailPresentations.get(img)?.commit?.key === src)){
            if(img.dataset.canvasMediaRequest !== src) unsubscribeCanvasDetailImage(img);
            img.dataset.canvasMediaRequest = src;
            continue;
        }
        if(img.dataset.canvasMediaActive === '1' && img.dataset.canvasMediaRequest === src
            && canvasDetailMediaLoads.get(src)?.images.has(img)) continue;
        if(img.dataset.canvasMediaRequest !== src && img.dataset.canvasMediaActive === '1') unsubscribeCanvasDetailImage(img);
        if(!starts.has(src)) starts.set(src, []);
        starts.get(src).push(img);
    }
    for(const [src,images] of starts){
        let job = canvasDetailMediaLoads.get(src);
        if(!job){
            if(canvasDetailMediaLoads.size >= 4) continue;
            job = {loader:null,images:new Set(),attempt:Math.max(...images.map(img => Number(img.dataset.canvasMediaRetryCount || 0))),settled:false,timeout:null};
            canvasDetailMediaLoads.set(src,job);
        }
        for(const img of images){
            job.images.add(img);
            img.dataset.canvasMediaActive = '1';
            img.dataset.canvasMediaRequest = src;
            img.dataset.previewSrc = src;
        }
        if(!job.loader && job.timeout === null) startCanvasDetailMediaJob(src,job);
    }
}
document.addEventListener('scroll', e => {
    if(e.target?.closest?.('#nodes,.node')) scheduleCanvasDetailMedia();
}, true);
document.addEventListener('focusout', () => requestAnimationFrame(scheduleCanvasDetailVisibility));
for(const type of ['pause','ended']) document.addEventListener(type, e => {
    if(e.target?.matches?.('video,audio') && e.target.closest?.('.node')) scheduleCanvasDetailVisibility();
}, true);
document.addEventListener('compositionstart', e => {
    const el = e.target.closest?.('.node');
    if(el) el.dataset.canvasComposing = '1';
}, true);
document.addEventListener('compositionend', e => {
    const el = e.target.closest?.('.node');
    if(!el) return;
    el.dataset.canvasComposing = '0';
    el.dataset.canvasCompositionCommit = '1';
    // Rich text commits in its own RAF. Preserve the original DOM through it.
    requestAnimationFrame(() => requestAnimationFrame(() => {
        el.dataset.canvasCompositionCommit = '0';
        scheduleCanvasDetailVisibility();
    }));
}, true);
document.addEventListener('visibilitychange', () => {
    scheduleCanvasDetailVisibility();
    scheduleCanvasDetailMedia();
});
