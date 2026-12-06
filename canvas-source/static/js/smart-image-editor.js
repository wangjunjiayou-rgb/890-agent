(function () {
    'use strict';

    const FEATURES = [
        { id:'cutout', label:'抠图', navLabel:'批量抠图', icon:'scissors', title:'智能抠图', description:'自动识别人物、商品等主体，快速移除背景并输出透明图片。', caseTitle:'让主体与背景干净分离', caseDescription:'自动识别人像、商品等主体，快速移除背景并生成透明图片，支持多张图片批量处理。', resultLabel:'抠图结果', action:'开始抠图', batchAction:'批量抠图', batch:true, controls:[
            { key:'subject', label:'识别主体', type:'buttons', default:'auto', options:[['auto','自动'],['person','人物'],['object','物体'],['stamp','印章']] }
        ]},
        { id:'watermark', label:'去水印', navLabel:'批量去水印', icon:'eraser', title:'去水印', description:'自动识别并移除图片水印，尽量保持原图纹理和画面自然。', caseTitle:'一键清除画面水印', caseDescription:'自动识别图片中的水印、文字、Logo和印章，移除后智能补全缺失区域，使画面保持干净自然。', resultLabel:'去水印结果', action:'去除水印', batchAction:'批量去水印', batch:true, controls:[] },
        { id:'erase', label:'图片消除', navLabel:'图片消除', icon:'brush', title:'图片消除', description:'上传图片后直接涂抹不需要的物体，AI 会自动移除并补全背景。', caseTitle:'涂抹即可移除多余内容', caseDescription:'涂抹不需要的物体、瑕疵或杂物，系统会识别选区并补全周围纹理，获得自然修复结果。', resultLabel:'消除结果', action:'开始消除', batchAction:'开始消除', batch:false, controls:[] },
        { id:'upscale', label:'AI高清', navLabel:'批量AI高清', icon:'sparkles', title:'AI高清', description:'提升模糊、压缩图片的清晰度，可保持原尺寸或放大至 2 倍、4 倍。', caseTitle:'让模糊图片恢复清晰', caseDescription:'自动修复模糊图片，增强细节、清晰度和分辨率，适合商品图、人像照片和设计素材。', resultLabel:'AI高清结果', action:'开始AI高清', batchAction:'批量AI高清', batch:true, controls:[
            { key:'scale_factor', label:'放大倍数', type:'buttons', default:'2', options:[['1','原图清晰'],['2','2倍放大'],['4','4倍放大']] }
        ]},
        { id:'retouch', label:'产品精修', navLabel:'产品精修', icon:'scan', title:'产品精修', description:'上传产品图片后即可一键精修，系统会自动识别商品主体并提升材质和细节。', caseTitle:'提升商品材质与细节', caseDescription:'针对商品主体优化材质、线条和细节表现，适合饰品、箱包、透明或金属类商品图片。', resultLabel:'精修结果', action:'开始精修', batchAction:'开始精修', batch:false, controls:[] },
        { id:'outpaint', label:'智能扩图', navLabel:'智能扩图', icon:'expand', title:'智能扩图', description:'拖动图片四边或四角调整扩展范围，AI 会智能补全新增区域。', caseTitle:'自然扩展画面边界', caseDescription:'根据原图内容生成扩展区域，补全背景和场景细节，让画面比例调整后依然自然连贯。', resultLabel:'扩图结果', action:'开始扩图', batchAction:'开始扩图', batch:false, controls:[] },
        { id:'compress', label:'图片压缩', navLabel:'批量压缩', icon:'archive', title:'图片压缩', description:'在尽量保持清晰度的同时缩小图片体积，便于上传、分享和存储。', caseTitle:'减小体积，尽量保持清晰', caseDescription:'按质量、目标大小或尺寸压缩图片，在尽量保持清晰度的同时减少文件体积。', resultLabel:'压缩结果', action:'开始压缩', batchAction:'批量压缩', batch:true, controls:[
            { key:'quality', label:'图片质量', type:'buttons', default:'85', options:[['70','较小体积'],['85','均衡'],['95','高质量']] }
        ]},
        { id:'crop', label:'智能切边', navLabel:'批量切边', icon:'crop', title:'智能切边', description:'自动检测文档或商品边缘，完成透视校正、切边和画面增强。', caseTitle:'自动校正并裁切边缘', caseDescription:'智能判断图像边缘，自动裁切主体或文档区域，并完成方向校正和画面增强。', resultLabel:'切边结果', action:'开始切边', batchAction:'批量切边', batch:true, controls:[
            { key:'type', label:'处理方式', type:'buttons', default:'2', options:[['0','文档校正'],['1','文档增强'],['2','校正并增强'],['3','商品校正'],['4','商品去背']] }
        ]},
        { id:'idphoto', label:'证件照', navLabel:'批量证件照', icon:'badge', title:'证件照', description:'智能识别人像并生成标准证件照，可选择常用尺寸和背景颜色。', caseTitle:'快速生成标准证件照', caseDescription:'自动识别人像并生成标准证件照，可选择常用尺寸和背景颜色，适合批量制作。', resultLabel:'证件照结果', action:'生成证件照', batchAction:'批量生成证件照', batch:true, controls:[
            { key:'size', label:'照片尺寸', type:'buttons', default:'one-inch', options:[['one-inch','一寸'],['two-inch','二寸'],['small-two-inch','小二寸']] },
            { key:'background', label:'背景', type:'buttons', default:'white', options:[['white','白色'],['blue','蓝色'],['red','红色']] }
        ]},
        { id:'ocr', label:'OCR', navLabel:'批量OCR', icon:'file-text', title:'OCR 文字识别', description:'识别图片中的中英文和数字，结果可直接编辑、复制或下载。', caseTitle:'提取并编辑图片文字', caseDescription:'识别图片中的中英文和数字，提取结果可直接编辑、复制或下载。', resultLabel:'OCR 结果', action:'开始识别', batchAction:'批量识别', batch:true, controls:[] }
    ];
    const FEATURE_MAP = Object.fromEntries(FEATURES.map(item => [item.id, item]));
    const FEATURE_DEMOS = {
        cutout: {
            before:'https://img.alicdn.com/imgextra/i3/1879869629/O1CN01URL2cFJhjtG10wRc_!!1879869629.jpg',
            after:'https://img.alicdn.com/imgextra/i4/1879869629/O1CN01c1dJFCWsYUH10wRc_!!1879869629.jpg'
        },
        watermark: {
            before:'https://img.alicdn.com/imgextra/i2/1879869629/O1CN01YbKxIQzUM5I10wRc_!!1879869629.jpg',
            after:'https://img.alicdn.com/imgextra/i3/1879869629/O1CN017VzHeOZlIxD10wRc_!!1879869629.jpg'
        },
        erase: {
            before:'https://img.alicdn.com/imgextra/i2/1879869629/O1CN01luBzBxiFKWL10wRc_!!1879869629.jpg',
            after:'https://img.alicdn.com/imgextra/i4/1879869629/O1CN01s5ITsdAPWPH10wRc_!!1879869629.jpg'
        },
        upscale: {
            before:'https://img.alicdn.com/imgextra/i2/1879869629/O1CN01mI50h5hOm9C10wRc_!!1879869629.jpg',
            after:'https://img.alicdn.com/imgextra/i2/1879869629/O1CN0181qHzG49NPB10wRc_!!1879869629.jpg'
        },
        retouch: {
            before:'https://img.alicdn.com/imgextra/i2/1879869629/O1CN010owgCB5ehZG10wRc_!!1879869629.jpg',
            after:'https://img.alicdn.com/imgextra/i2/1879869629/O1CN01GDwWad6BoiL10wRc_!!1879869629.jpg'
        },
        outpaint: {
            before:'https://img.alicdn.com/imgextra/i3/1879869629/O1CN01zapyx7YqiRJ10wRc_!!1879869629.jpg',
            after:'https://img.alicdn.com/imgextra/i2/1879869629/O1CN01P8A3UoCtR6B10wRc_!!1879869629.jpg'
        },
        compress: {
            before:'https://img.alicdn.com/imgextra/i1/1879869629/O1CN01TvZAk5OV73B10wRc_!!1879869629.jpg',
            after:'https://img.alicdn.com/imgextra/i2/1879869629/O1CN01tHg3h1OxPOH10wRc_!!1879869629.jpg'
        },
        crop: {
            before:'https://img.alicdn.com/imgextra/i1/1879869629/O1CN01LiDBGrqDXgJ10wRc_!!1879869629.jpg',
            after:'https://img.alicdn.com/imgextra/i2/1879869629/O1CN01wCi7W3HErWJ10wRc_!!1879869629.jpg'
        },
        idphoto: {
            before:'https://img.alicdn.com/imgextra/i4/1879869629/O1CN0145j1ZYDxvRI10wRc_!!1879869629.jpg',
            after:'https://img.alicdn.com/imgextra/i3/1879869629/O1CN01fciqeHrKczB10wRc_!!1879869629.jpg'
        },
        ocr: {
            before:'https://img.alicdn.com/imgextra/i2/1879869629/O1CN01A37rQlbvPPF10wRc_!!1879869629.png',
            after:'https://img.alicdn.com/imgextra/i1/1879869629/O1CN012PhQpHjauQD10wRc_!!1879869629.png'
        }
    };
    const ACTIVE_FEATURE_KEY = 'smart_image_editor_active_feature';
    const optionState = Object.fromEntries(FEATURES.map(feature => [
        feature.id,
        Object.fromEntries(feature.controls.map(control => [control.key, control.default ?? '']))
    ]));

    const fileInput = document.getElementById('fileInput');
    const uploadBox = document.getElementById('uploadBox');
    const featureTabs = document.getElementById('featureTabs');
    const editorFeatureTabs = document.getElementById('editorFeatureTabs');
    const featureTitle = document.getElementById('featureTitle');
    const featureDescription = document.getElementById('featureDescription');
    const featureModeBadge = document.getElementById('featureModeBadge');
    const uploadMain = document.getElementById('uploadMain');
    const uploadSub = document.getElementById('uploadSub');
    const effectCompare = document.getElementById('effectCompare');
    const demoCompareViewport = document.getElementById('demoCompareViewport');
    const demoBeforeLayer = document.getElementById('demoBeforeLayer');
    const demoCompareHandle = document.getElementById('demoCompareHandle');
    const effectBeforeImage = document.getElementById('effectBeforeImage');
    const effectAfterImage = document.getElementById('effectAfterImage');
    const demoTitle = document.getElementById('demoTitle');
    const demoDescription = document.getElementById('demoDescription');
    const toastBox = document.getElementById('toast');
    const mainImage = document.getElementById('mainImage');
    const imageStage = document.querySelector('.image-stage');
    const historyPanel = document.querySelector('.history-panel');
    const imageShell = document.querySelector('.image-shell');
    const compareToggle = document.getElementById('compareToggle');
    const compareLayer = document.getElementById('compareLayer');
    const compareImage = document.getElementById('compareImage');
    const compareHandle = document.getElementById('compareHandle');
    const zoomControl = document.getElementById('zoomControl');
    const zoomButton = document.getElementById('zoomButton');
    const zoomLabel = document.getElementById('zoomLabel');
    const zoomOptions = Array.from(document.querySelectorAll('.zoom-option'));
    const historyList = document.getElementById('historyList');
    const processBtn = document.getElementById('processBtn');
    const processBar = document.getElementById('processBar');
    const modeToolsBar = document.getElementById('modeToolsBar');
    const optionControls = document.getElementById('optionControls');
    const exportBtn = document.getElementById('exportBtn');
    const historyFeatureLabel = document.getElementById('historyFeatureLabel');
    const historyToolbar = document.getElementById('historyToolbar');
    const pendingHistoryCount = document.getElementById('pendingHistoryCount');
    const resultHistoryCount = document.getElementById('resultHistoryCount');
    const historyTabs = Array.from(document.querySelectorAll('[data-history-tab]'));
    const loaderBar = document.getElementById('loaderBar');
    const loaderText = document.getElementById('loaderText');
    const loaderTitle = document.querySelector('.loader-title');
    const editOverlay = document.getElementById('editOverlay');
    const eraseBrushCursor = document.getElementById('eraseBrushCursor');
    const outpaintFrame = document.getElementById('outpaintFrame');
    const ocrResultPanel = document.getElementById('ocrResultPanel');
    const ocrResultText = document.getElementById('ocrResultText');
    const ocrResultEmpty = document.getElementById('ocrResultEmpty');
    const ocrCopyBtn = document.getElementById('ocrCopyBtn');
    const ocrDownloadBtn = document.getElementById('ocrDownloadBtn');
    const ocrResultBack = document.getElementById('ocrResultBack');
    const historyDrawerButton = document.getElementById('historyDrawerButton');
    const historyDrawerClose = document.getElementById('historyDrawerClose');
    const historyDrawerBackdrop = document.getElementById('historyDrawerBackdrop');

    function isValidFeature(featureId) {
        return typeof featureId === 'string' && Object.prototype.hasOwnProperty.call(FEATURE_MAP, featureId);
    }

    function initialActiveFeature() {
        const entryUrl = new URL(window.location.href);
        const entryFeature = entryUrl.searchParams.get('feature');
        if(entryUrl.searchParams.has('feature')) {
            entryUrl.searchParams.delete('feature');
            try { window.history.replaceState(window.history.state, '', entryUrl); } catch(error) {}
        }
        if(isValidFeature(entryFeature)) {
            try { localStorage.setItem(ACTIVE_FEATURE_KEY, entryFeature); } catch(error) {}
            return entryFeature;
        }
        try {
            const saved = localStorage.getItem(ACTIVE_FEATURE_KEY) || '';
            if(isValidFeature(saved)) return saved;
        } catch(error) {}
        return 'cutout';
    }

    let activeFeature = initialActiveFeature();
    let imageUrl = '';
    let progressValue = 0;
    let historyItems = [];
    let processingTargets = [];
    let processingController = null;
    let processingBatch = null;
    let toastTimer = null;
    let zoomValue = 1;
    let compareOn = false;
    let comparePosition = 50;
    let compareDrag = false;
    let demoComparePosition = 50;
    let demoCompareDrag = false;
    let eraseTool = 'paint';
    let brushSize = 36;
    let eraseBrushCursorPoint = null;
    let eraseDrawing = false;
    let eraseLastPoint = null;
    let eraseUndo = [];
    let eraseRedo = [];
    let overlaySourceKey = '';
    let outpaintState = {top:0, bottom:0, left:0, right:0};
    let outpaintDrag = null;
    let historyTab = 'original';
    let ocrDetailItemId = '';
    const zoomSteps = [0.5, 0.75, 1, 1.25, 1.5, 2];
    let draftReady = false;
    const draftBlobRefs = new Map();
    let draftMaskRevision = 0;
    let savedDraftMaskRevision = -1;
    let draftMaskRef = null;
    let imageExport = null;

    function imageEditorBusy() {
        return !draftReady || Boolean(processingController) || Boolean(imageExport) || document.body.classList.contains('is-processing');
    }

    function interruptImageProcessing() {
        const batch = processingBatch;
        if(!batch) return;
        batch.controller.abort();
        batch.targets.forEach(source => {
            if(['waiting','processing'].includes(source.status)) {
                source.status = 'interrupted'; source.error = '已为升级中断，已有结果已保留';
            }
        });
        finishProcessing(batch.completed, batch.id, [], true);
    }

    async function persistImageUrl(url, name) {
        if(!url || !url.startsWith('blob:')) return url || '';
        if(!draftBlobRefs.has(url)) {
            const pending = fetch(url).then(async response => {
                if(!response.ok) throw new Error('图片结果暂时无法保存');
                const blob = await response.blob();
                return StudioSession.persistFile(new File([blob], name || 'image.png', {type:blob.type || 'image/png'}));
            }).catch(error => { draftBlobRefs.delete(url); throw error; });
            draftBlobRefs.set(url, pending);
        }
        return (await draftBlobRefs.get(url)).url;
    }

    async function saveImageDraft() {
        if(!draftReady) return;
        const snapshot = historyItems.map(item => ({...item}));
        const options = JSON.parse(JSON.stringify(optionState));
        const mode = {activeFeature, historyTab, zoomValue, outpaintState:{...outpaintState}, eraseTool, brushSize};
        const maskRevision = draftMaskRevision;
        let mask = activeFeature === 'erase' ? draftMaskRef : null;
        if(activeFeature === 'erase' && maskRevision !== savedDraftMaskRevision) {
            mask = null;
            if(editCanvasHasPixels()) {
                const blob = await new Promise(resolve => editOverlay.toBlob(resolve, 'image/png'));
                if(blob) mask = await StudioSession.persistFile(new File([blob], 'edit-mask.png', {type:'image/png'}));
            }
            if(maskRevision === draftMaskRevision) { draftMaskRef = mask; savedDraftMaskRevision = maskRevision; }
        }
        const items = [];
        for(const item of snapshot) {
            const record = {...item, file:undefined, objectUrl:false, originalObjectUrl:''};
            if(item.file) record.fileRef = await StudioSession.persistFile(item.file);
            if(item.url?.startsWith('blob:') && record.fileRef) draftBlobRefs.set(item.url, Promise.resolve(record.fileRef));
            for(const key of ['url', 'previewUrl', 'downloadUrl', 'originalUrl']) record[key] = await persistImageUrl(item[key], item.name);
            if(record.status === 'processing') { record.status = 'waiting'; record.error = '处理尚未完成，请确认结果后再决定是否重新处理'; }
            items.push(record);
        }
        await StudioSession.write({version:1, items, options, ...mode, mask});
    }

    async function restoreImageDraft() {
        if(!window.StudioSession) { draftReady = true; return; }
        try {
            const draft = await StudioSession.read();
            if(!draft || draft.version !== 1) return;
            const restored = [];
            for(const item of draft.items || []) {
                const record = {...item, objectUrl:false, originalObjectUrl:''};
                if(item.fileRef) record.file = await StudioSession.restoreFile(item.fileRef);
                restored.push(record);
            }
            historyItems = restored;
            for(const feature of FEATURES) Object.assign(optionState[feature.id], draft.options?.[feature.id] || {});
            renderOptionControls();
            document.body.classList.toggle('has-image', historyItems.length > 0);
            document.body.classList.toggle('is-done', historyItems.some(item => item.kind === 'result-image'));
            setHistoryTab(draft.historyTab === 'result' ? 'result' : 'original');
            const activeIndex = historyItems.findIndex(item => item.active);
            if(historyItems.length) setActiveHistory(activeIndex >= 0 ? activeIndex : 0);
            // The current URL/parent navigation wins over a previous draft's tool.
            if(draft.activeFeature === activeFeature) {
                outpaintState = {...outpaintState, ...draft.outpaintState};
                eraseTool = draft.eraseTool === 'eraser' ? 'eraser' : 'paint';
                brushSize = Math.max(1, Number(draft.brushSize) || 36);
                if(draft.mask && activeFeature === 'erase') {
                    const mask = new Image(); mask.src = draft.mask.url;
                    await mask.decode();
                    if(!mainImage.complete) await new Promise(resolve => {
                        mainImage.addEventListener('load', resolve, {once:true});
                        mainImage.addEventListener('error', resolve, {once:true});
                    });
                    syncModeOverlays();
                    editOverlay.getContext('2d').drawImage(mask, 0, 0, editOverlay.width, editOverlay.height);
                    draftMaskRef = draft.mask; savedDraftMaskRevision = draftMaskRevision;
                }
            }
            zoomValue = zoomSteps.includes(draft.zoomValue) ? draft.zoomValue : 1;
            applyViewportTransform(); updateZoomDisplay(zoomValue); updateOutpaintVisual();
        } catch(error) { showToast(`图片草稿恢复失败：${error.message}`); }
        finally { draftReady = true; }
    }

    function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, char => ({
            '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
        }[char]));
    }

    function currentFeature() {
        return FEATURE_MAP[activeFeature];
    }

    function activeHistoryItem() {
        return historyItems.find(item => item.active) || null;
    }

    function comparisonPair(item = activeHistoryItem()) {
        if(!item || item.kind !== 'result-image') return null;
        const before = String(item.originalUrl || '').trim();
        const after = String(item.previewUrl || item.url || '').trim();
        if(!before || !after) return null;
        return {before, after};
    }

    function setComparePosition(value) {
        comparePosition = Math.max(0, Math.min(100, Number(value) || 0));
        imageShell.style.setProperty('--compare-pos', `${comparePosition}%`);
        syncCompareGeometry();
    }

    function syncCompareGeometry() {
        if(!mainImage.clientWidth || !mainImage.clientHeight) return;
        const left = mainImage.offsetLeft + mainImage.clientLeft;
        const top = mainImage.offsetTop + mainImage.clientTop;
        const width = mainImage.clientWidth;
        const height = mainImage.clientHeight;
        Object.assign(compareLayer.style, {
            left:`${left}px`, top:`${top}px`, width:`${width}px`, height:`${height}px`,
            clipPath:`inset(0 ${100 - comparePosition}% 0 0)`
        });
        Object.assign(compareImage.style, {width:`${width}px`, height:`${height}px`});
        Object.assign(compareHandle.style, {
            left:`${left + width * comparePosition / 100}px`, top:`${top}px`, height:`${height}px`
        });
    }

    function setComparePositionFromClient(clientX) {
        const rect = mainImage.getBoundingClientRect();
        if(!rect.width) return;
        setComparePosition(((clientX - rect.left) / rect.width) * 100);
    }

    function refreshComparison(reset = false) {
        const pair = comparisonPair();
        if(reset) {
            compareOn = false;
            setComparePosition(50);
        }
        if(!pair) compareOn = false;
        document.body.classList.toggle('has-comparison', Boolean(pair));
        document.body.classList.toggle('compare-on', Boolean(pair && compareOn));
        compareToggle.checked = Boolean(pair && compareOn);
        compareToggle.disabled = !pair;
        if(pair) {
            if(compareImage.getAttribute('src') !== pair.before) compareImage.src = pair.before;
        } else {
            compareImage.removeAttribute('src');
        }
    }

    function toggleComparison(force) {
        if(!comparisonPair()) return;
        compareOn = typeof force === 'boolean' ? force : !compareOn;
        refreshComparison(false);
    }

    function updateModeClasses() {
        document.body.classList.toggle('erase-mode', activeFeature === 'erase');
        document.body.classList.toggle('outpaint-mode', activeFeature === 'outpaint');
        document.body.classList.toggle('ocr-mode', activeFeature === 'ocr');
        if(activeFeature !== 'erase') hideEraseBrushCursor();
        syncToastPosition();
    }

    function resetModeState() {
        hideEraseBrushCursor();
        eraseUndo = [];
        eraseRedo = [];
        overlaySourceKey = '';
        outpaintState = {top:0, bottom:0, left:0, right:0};
        clearEraseCanvas(false);
        renderOcrResult(null);
    }

    function syncToastPosition() {
        let left = 0;
        let right = window.innerWidth;
        if(document.body.classList.contains('has-image')) {
            const stageRect = imageStage.getBoundingClientRect();
            if(stageRect.width > 0) {
                left = Math.max(0, stageRect.left);
                right = Math.min(window.innerWidth, stageRect.right);
                const panelRect = historyPanel.getBoundingClientRect();
                const panelOverlaysStage = panelRect.width > 0
                    && panelRect.left < right
                    && panelRect.right > left;
                if(panelOverlaysStage && panelRect.left > left) right = Math.min(right, panelRect.left);
            }
        }
        toastBox.style.left = `${left + (right - left) / 2}px`;
    }

    function showToast(message) {
        syncToastPosition();
        toastBox.textContent = message;
        toastBox.classList.add('show');
        requestAnimationFrame(syncToastPosition);
        if(toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(() => toastBox.classList.remove('show'), 2600);
    }

    function setDemoComparePosition(value) {
        demoComparePosition = Math.max(0, Math.min(100, Number(value) || 0));
        demoCompareViewport.style.setProperty('--demo-pos', `${demoComparePosition}%`);
        demoCompareHandle.setAttribute('aria-valuenow', String(Math.round(demoComparePosition)));
    }

    function setDemoCompareFromClient(clientX) {
        const rect = demoCompareViewport.getBoundingClientRect();
        if(!rect.width) return;
        setDemoComparePosition(((clientX - rect.left) / rect.width) * 100);
    }

    function setHistoryDrawer(open) {
        document.body.classList.toggle('history-drawer-open', Boolean(open));
        historyDrawerButton.setAttribute('aria-expanded', open ? 'true' : 'false');
    }

    function renderFeatureTabs() {
        const html = FEATURES.map(feature => `
            <button class="${feature.id === activeFeature ? 'active' : ''}" type="button" data-feature="${feature.id}" ${feature.id === activeFeature ? 'aria-current="page"' : ''}>
                <i data-lucide="${feature.icon}"></i><span>${feature.navLabel || feature.label}</span>
            </button>
        `).join('');
        featureTabs.innerHTML = html;
        editorFeatureTabs.innerHTML = html;
        if(window.lucide) lucide.createIcons();
    }

    function renderLandingCopy() {
        const feature = currentFeature();
        featureTitle.textContent = feature.navLabel || feature.title || feature.label;
        featureDescription.textContent = feature.description;
        demoTitle.textContent = feature.caseTitle;
        demoDescription.textContent = feature.caseDescription;
        featureModeBadge.innerHTML = feature.batch
            ? '<i data-lucide="layers-3"></i> 支持批量处理'
            : '<i data-lucide="image"></i> 单张精细处理';
        uploadMain.textContent = feature.batch ? '上传一张或多张图片' : '上传一张图片';
        uploadSub.textContent = feature.batch
            ? '拖拽图片到这里，或点击下方按钮多选上传'
            : '拖拽图片到这里，或点击下方按钮上传';
        effectCompare.setAttribute('aria-label', `${feature.label}效果对比`);
        renderLandingDemo();
        if(window.lucide) lucide.createIcons();
    }

    function renderLandingDemo() {
        const demo = FEATURE_DEMOS[activeFeature];
        if(effectBeforeImage) {
            if(demo?.before) effectBeforeImage.src = demo.before;
            else effectBeforeImage.removeAttribute('src');
        }
        if(effectAfterImage) {
            if(demo?.after) effectAfterImage.src = demo.after;
            else effectAfterImage.removeAttribute('src');
        }
        setDemoComparePosition(50);
    }

    function renderOptionControls() {
        const feature = currentFeature();
        const state = optionState[activeFeature];
        historyFeatureLabel.textContent = `${feature.navLabel || feature.title || feature.label} · 处理与结果`;
        let modeControls = '';
        if(activeFeature === 'erase') {
            const eraseModeLabel = eraseTool === 'eraser' ? '橡皮擦' : '涂抹';
            modeControls = `
                <button class="tool-btn erase-tool-btn ${eraseTool === 'paint' ? 'active' : ''}" type="button" data-erase-tool="paint" aria-pressed="${eraseTool === 'paint'}"><i data-lucide="brush"></i><span>涂抹</span></button>
                <button class="tool-btn erase-tool-btn ${eraseTool === 'eraser' ? 'active' : ''}" type="button" data-erase-tool="eraser" aria-pressed="${eraseTool === 'eraser'}"><i data-lucide="eraser"></i><span>橡皮擦</span></button>
                <label class="erase-brush-control"><span class="erase-brush-label" data-erase-brush-label>${eraseModeLabel}</span><input class="brush-size" type="range" min="6" max="160" value="${brushSize}" style="--brush-progress:${(brushSize - 6) / 154 * 100}%" data-brush-size aria-label="${eraseModeLabel}大小"></label>
                <button class="tool-btn" type="button" data-erase-action="undo" data-workbench-tooltip="撤销"><i data-lucide="undo-2"></i></button>
                <button class="tool-btn" type="button" data-erase-action="redo" data-workbench-tooltip="重做"><i data-lucide="redo-2"></i></button>
                <button class="tool-btn" type="button" data-erase-action="clear"><i data-lucide="trash-2"></i><span>清空</span></button>`;
        } else if(activeFeature === 'outpaint') {
            modeControls = `<span id="outpaintSizeLabel" class="outpaint-size"></span>`;
        }
        const genericControls = feature.controls.map(control => {
            if(control.type === 'buttons') {
                return `<div class="option-group" data-control="${control.key}">
                    <span class="option-label">${control.label}</span>
                    ${control.options.map(([value, label]) => `<button class="option-btn ${String(state[control.key]) === String(value) ? 'active' : ''}" type="button" data-option-key="${control.key}" data-option-value="${value}">${label}</button>`).join('')}
                </div>`;
            }
            if(control.type === 'text') {
                return `<label class="option-group"><span class="option-label">${control.label}</span><input class="option-input" data-option-input="${control.key}" value="${escapeHtml(state[control.key])}" placeholder="${escapeHtml(control.placeholder || '')}"></label>`;
            }
            if(control.type === 'toggle') {
                return `<label class="toggle-option"><input type="checkbox" data-option-toggle="${control.key}" ${state[control.key] ? 'checked' : ''}><span>${control.label}</span></label>`;
            }
            return '';
        }).join('');
        optionControls.innerHTML = modeControls + genericControls;
        modeToolsBar.hidden = !optionControls.children.length;
        processBar.classList.toggle('no-options', !optionControls.children.length);

        optionControls.querySelectorAll('[data-option-key]').forEach(button => {
            button.addEventListener('click', () => {
                optionState[activeFeature][button.dataset.optionKey] = button.dataset.optionValue;
                renderOptionControls();
            });
        });
        optionControls.querySelectorAll('[data-option-input]').forEach(input => {
            input.addEventListener('input', () => {
                optionState[activeFeature][input.dataset.optionInput] = input.value;
            });
        });
        optionControls.querySelectorAll('[data-option-toggle]').forEach(input => {
            input.addEventListener('change', () => {
                optionState[activeFeature][input.dataset.optionToggle] = input.checked;
            });
        });
        optionControls.querySelectorAll('[data-erase-tool]').forEach(button => {
            button.addEventListener('click', () => {
                eraseTool = button.dataset.eraseTool;
                syncEraseToolControls();
                syncEraseBrushCursor();
            });
        });
        optionControls.querySelector('[data-brush-size]')?.addEventListener('input', event => {
            brushSize = Number(event.currentTarget.value || 36);
            event.currentTarget.style.setProperty('--brush-progress', `${(brushSize - 6) / 154 * 100}%`);
            syncEraseBrushCursor();
        });
        optionControls.querySelectorAll('[data-erase-action]').forEach(button => {
            button.addEventListener('click', () => runEraseAction(button.dataset.eraseAction));
        });
        updateOutpaintVisual();
        if(window.lucide) lucide.createIcons();
    }

    function syncEraseToolControls() {
        if(activeFeature !== 'erase') return;
        const modeLabel = eraseTool === 'eraser' ? '橡皮擦' : '涂抹';
        optionControls.querySelectorAll('[data-erase-tool]').forEach(button => {
            const active = button.dataset.eraseTool === eraseTool;
            button.classList.toggle('active', active);
            button.setAttribute('aria-pressed', String(active));
        });
        const label = optionControls.querySelector('[data-erase-brush-label]');
        const input = optionControls.querySelector('[data-brush-size]');
        if(label) label.textContent = modeLabel;
        if(input) input.setAttribute('aria-label', `${modeLabel}大小`);
    }

    function switchFeature(featureId) {
        if(!isValidFeature(featureId) || featureId === activeFeature) return;
        if(document.body.classList.contains('is-processing')) {
            showToast('请先等待当前处理完成');
            return;
        }
        activeFeature = featureId;
        if(draftReady) window.StudioSession?.schedule();
        try { localStorage.setItem(ACTIVE_FEATURE_KEY, featureId); } catch(error) {}
        resetModeState();
        document.body.classList.remove('is-done');
        refreshComparison(true);
        historyItems.filter(item => item.kind === 'original').forEach(item => {
            item.status = 'waiting';
            item.error = '';
        });
        if(!currentFeature().batch) {
            historyItems.filter(item => item.kind === 'original').forEach(item => item.selected = false);
            if(historyItems.length) showToast('该功能仅支持单张处理，将处理当前图片');
        }
        renderFeatureTabs();
        renderLandingCopy();
        renderOptionControls();
        renderHistory();
        updateModeClasses();
        requestAnimationFrame(syncModeOverlays);
    }

    function applyViewportTransform() {
        const transform = `scale(${zoomValue})`;
        imageShell.style.transform = transform;
    }

    function getZoomLabel(value) {
        if(value === 'fit') return '适应窗口';
        return `${Math.round((Number(value) || 1) * 100)}%`;
    }

    function updateZoomDisplay(value) {
        const displayValue = String(value);
        zoomLabel.textContent = getZoomLabel(displayValue);
        zoomOptions.forEach(option => {
            const active = option.dataset.zoom === displayValue;
            option.classList.toggle('active', active);
            option.setAttribute('aria-selected', active ? 'true' : 'false');
        });
    }

    function closeZoomMenu() {
        zoomControl.classList.remove('open');
        zoomButton.setAttribute('aria-expanded', 'false');
    }

    function setZoom(value) {
        if(value === 'fit') {
            zoomValue = 1;
            updateZoomDisplay('fit');
        } else {
            zoomValue = Math.max(0.5, Math.min(2, Number(value) || 1));
            const matched = zoomSteps.find(item => Math.abs(item - zoomValue) < 0.001);
            updateZoomDisplay(matched || zoomValue);
        }
        applyViewportTransform();
        syncEraseBrushCursor();
    }

    function zoomByWheel(direction) {
        const currentIndex = zoomSteps.reduce((best, value, index) => (
            Math.abs(value - zoomValue) < Math.abs(zoomSteps[best] - zoomValue) ? index : best
        ), 0);
        const nextIndex = Math.max(0, Math.min(zoomSteps.length - 1, currentIndex + direction));
        setZoom(zoomSteps[nextIndex]);
    }

    function resetViewport() {
        zoomValue = 1;
        updateZoomDisplay(1);
        applyViewportTransform();
    }

    function syncModeOverlays() {
        if(!mainImage.naturalWidth || !mainImage.clientWidth) return;
        const width = mainImage.clientWidth;
        const height = mainImage.clientHeight;
        syncCompareGeometry();
        const left = mainImage.offsetLeft;
        const top = mainImage.offsetTop;
        if(editOverlay.width !== mainImage.naturalWidth || editOverlay.height !== mainImage.naturalHeight) {
            editOverlay.width = mainImage.naturalWidth;
            editOverlay.height = mainImage.naturalHeight;
            eraseUndo = [];
            eraseRedo = [];
        }
        Object.assign(editOverlay.style, {left:`${left}px`, top:`${top}px`, width:`${width}px`, height:`${height}px`});
        updateOutpaintVisual();
        syncEraseBrushCursor();
    }

    function hideEraseBrushCursor() {
        eraseBrushCursorPoint = null;
        eraseBrushCursor.classList.remove('visible');
    }

    function syncEraseBrushCursor(event = null) {
        if(activeFeature !== 'erase' || !mainImage.naturalWidth || !editOverlay.clientWidth || document.body.classList.contains('is-processing')) {
            eraseBrushCursor.classList.remove('visible');
            return;
        }
        if(event?.pointerType === 'touch') {
            hideEraseBrushCursor();
            return;
        }
        if(event && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
            const rect = editOverlay.getBoundingClientRect();
            if(event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
                eraseBrushCursor.classList.remove('visible');
                return;
            }
            eraseBrushCursorPoint = {
                x:(event.clientX - rect.left) * editOverlay.clientWidth / Math.max(1, rect.width),
                y:(event.clientY - rect.top) * editOverlay.clientHeight / Math.max(1, rect.height)
            };
        }
        if(!eraseBrushCursorPoint) {
            eraseBrushCursor.classList.remove('visible');
            return;
        }
        Object.assign(eraseBrushCursor.style, {
            left:`${editOverlay.offsetLeft + eraseBrushCursorPoint.x}px`,
            top:`${editOverlay.offsetTop + eraseBrushCursorPoint.y}px`,
            width:`${brushSize}px`,
            height:`${brushSize}px`
        });
        eraseBrushCursor.classList.toggle('paint-tool', eraseTool === 'paint');
        eraseBrushCursor.classList.toggle('eraser-tool', eraseTool === 'eraser');
        eraseBrushCursor.classList.add('visible');
    }

    function clearEraseCanvas(record = true) {
        draftMaskRevision += 1;
        if(!editOverlay.width || !editOverlay.height) return;
        if(record && editCanvasHasPixels()) pushEraseUndo();
        editOverlay.getContext('2d').clearRect(0, 0, editOverlay.width, editOverlay.height);
        if(record) eraseRedo = [];
    }

    function editCanvasHasPixels() {
        if(!editOverlay.width || !editOverlay.height) return false;
        const pixels = editOverlay.getContext('2d').getImageData(0, 0, editOverlay.width, editOverlay.height).data;
        for(let index = 3; index < pixels.length; index += 4) if(pixels[index] > 8) return true;
        return false;
    }

    function pushEraseUndo() {
        if(!editOverlay.width || !editOverlay.height) return;
        eraseUndo.push(editOverlay.getContext('2d').getImageData(0, 0, editOverlay.width, editOverlay.height));
        if(eraseUndo.length > 20) eraseUndo.shift();
    }

    function runEraseAction(action) {
        draftMaskRevision += 1;
        const ctx = editOverlay.getContext('2d');
        if(action === 'clear') {
            clearEraseCanvas(true);
        } else if(action === 'undo' && eraseUndo.length) {
            eraseRedo.push(ctx.getImageData(0, 0, editOverlay.width, editOverlay.height));
            ctx.putImageData(eraseUndo.pop(), 0, 0);
        } else if(action === 'redo' && eraseRedo.length) {
            eraseUndo.push(ctx.getImageData(0, 0, editOverlay.width, editOverlay.height));
            ctx.putImageData(eraseRedo.pop(), 0, 0);
        }
    }

    function erasePoint(event) {
        const rect = editOverlay.getBoundingClientRect();
        return {
            x:(event.clientX - rect.left) * editOverlay.width / Math.max(1, rect.width),
            y:(event.clientY - rect.top) * editOverlay.height / Math.max(1, rect.height)
        };
    }

    function drawEraseStroke(from, to) {
        draftMaskRevision += 1;
        const ctx = editOverlay.getContext('2d');
        ctx.save();
        ctx.globalCompositeOperation = eraseTool === 'eraser' ? 'destination-out' : 'source-over';
        ctx.strokeStyle = 'rgba(168,85,247,.62)';
        ctx.lineWidth = brushSize * editOverlay.width / Math.max(1, editOverlay.clientWidth);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(to.x, to.y);
        ctx.stroke();
        ctx.restore();
    }

    async function eraseMaskBlob() {
        if(!editCanvasHasPixels()) return null;
        const source = editOverlay.getContext('2d').getImageData(0, 0, editOverlay.width, editOverlay.height);
        const mask = document.createElement('canvas');
        mask.width = editOverlay.width;
        mask.height = editOverlay.height;
        const ctx = mask.getContext('2d');
        const output = ctx.createImageData(mask.width, mask.height);
        let marked = 0;
        for(let index = 0; index < source.data.length; index += 4) {
            const value = source.data[index + 3] > 8 ? 255 : 0;
            if(value) marked += 1;
            output.data[index] = value;
            output.data[index + 1] = value;
            output.data[index + 2] = value;
            output.data[index + 3] = 255;
        }
        if(marked > mask.width * mask.height * .5) throw new Error('消除区域不能超过图片面积的 50%');
        ctx.putImageData(output, 0, 0);
        return new Promise(resolve => mask.toBlob(resolve, 'image/png'));
    }

    function updateOutpaintVisual() {
        if(!mainImage.naturalWidth || !mainImage.clientWidth) return;
        const width = mainImage.clientWidth;
        const height = mainImage.clientHeight;
        const left = mainImage.offsetLeft - outpaintState.left * width;
        const top = mainImage.offsetTop - outpaintState.top * height;
        Object.assign(outpaintFrame.style, {
            left:`${left}px`, top:`${top}px`,
            width:`${width * (1 + outpaintState.left + outpaintState.right)}px`,
            height:`${height * (1 + outpaintState.top + outpaintState.bottom)}px`
        });
        const label = document.getElementById('outpaintSizeLabel');
        if(label) {
            const targetWidth = Math.round(mainImage.naturalWidth * (1 + outpaintState.left + outpaintState.right));
            const targetHeight = Math.round(mainImage.naturalHeight * (1 + outpaintState.top + outpaintState.bottom));
            label.textContent = `${targetWidth} × ${targetHeight}px`;
        }
    }

    function applyOutpaintDrag(event) {
        if(!outpaintDrag || !mainImage.clientWidth) return;
        const dx = (event.clientX - outpaintDrag.x) / Math.max(.01, zoomValue);
        const dy = (event.clientY - outpaintDrag.y) / Math.max(.01, zoomValue);
        const next = {...outpaintDrag.start};
        const handle = outpaintDrag.handle;
        if(handle.includes('w')) next.left = outpaintDrag.start.left - dx / mainImage.clientWidth;
        if(handle.includes('e')) next.right = outpaintDrag.start.right + dx / mainImage.clientWidth;
        if(handle.includes('n')) next.top = outpaintDrag.start.top - dy / mainImage.clientHeight;
        if(handle.includes('s')) next.bottom = outpaintDrag.start.bottom + dy / mainImage.clientHeight;
        Object.keys(next).forEach(key => { next[key] = Math.max(0, Math.min(1, next[key])); });
        outpaintState = next;
        updateOutpaintVisual();
    }

    function renderOcrResult(item) {
        const isTextResult = item?.kind === 'result-text';
        const text = isTextResult ? String(item.text || '') : '';
        ocrDetailItemId = isTextResult ? item.id : '';
        historyPanel.classList.toggle('ocr-detail-open', isTextResult);
        ocrResultPanel.hidden = !isTextResult;
        historyList.hidden = isTextResult;
        historyToolbar.hidden = isTextResult;
        ocrResultEmpty.hidden = !isTextResult || Boolean(text);
        ocrResultText.value = text;
        ocrResultText.dataset.itemId = isTextResult ? item.id : '';
        ocrCopyBtn.disabled = !text;
        ocrDownloadBtn.disabled = !isTextResult;
    }

    function setHistoryTab(tab, {keepOcrDetail = false} = {}) {
        historyTab = tab === 'result' ? 'result' : 'original';
        if(!keepOcrDetail) renderOcrResult(null);
        historyPanel.dataset.activeTab = historyTab;
        historyTabs.forEach(button => {
            const active = button.dataset.historyTab === historyTab;
            button.classList.toggle('active', active);
            button.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        renderHistory();
    }

    function setActiveHistory(index) {
        const item = historyItems[index];
        if(!item) return;
        historyItems.forEach(entry => entry.active = false);
        item.active = true;
        if(item.kind === 'result-text') {
            historyTab = 'result';
            historyPanel.dataset.activeTab = historyTab;
            historyTabs.forEach(button => {
                const active = button.dataset.historyTab === historyTab;
                button.classList.toggle('active', active);
                button.setAttribute('aria-selected', active ? 'true' : 'false');
            });
            const source = historyItems.find(entry => entry.url === item.originalUrl) || historyItems.find(entry => entry.kind !== 'result-text');
            const previewUrl = source?.previewUrl || source?.url || item.originalUrl || '';
            imageUrl = previewUrl;
            mainImage.src = previewUrl;
            mainImage.classList.remove('result');
            renderOcrResult(item);
            renderHistory();
            refreshComparison(true);
            requestAnimationFrame(syncModeOverlays);
            return;
        }
        const previewUrl = item.previewUrl || item.url || item.originalUrl;
        imageUrl = previewUrl;
        mainImage.src = previewUrl;
        mainImage.classList.toggle('result', item.kind === 'result-image');
        renderOcrResult(null);
        renderHistory();
        if(overlaySourceKey !== item.url) resetModeState();
        overlaySourceKey = item.url || previewUrl;
        refreshComparison(true);
        requestAnimationFrame(syncModeOverlays);
    }

    function addFiles(fileList) {
        if(!draftReady) return showToast('正在恢复图片草稿，请稍后');
        window.StudioSession?.schedule();
        let files = Array.from(fileList || []).filter(item => item.type && item.type.startsWith('image/'));
        if(!files.length) {
            showToast('请选择图片文件');
            return;
        }
        if(!currentFeature().batch && files.length > 1) {
            files = files.slice(0, 1);
            showToast('当前功能仅支持单张处理，已保留第一张图片');
        }
        const wasEmpty = historyItems.length === 0;
        document.body.classList.add('has-image');
        document.body.classList.remove('is-processing', 'is-done');
        refreshComparison(true);
        if(wasEmpty) resetViewport();
        const nextItems = files.map(file => ({
            id:`source-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            kind:'original', type:'原图', name:file.name || '图片',
            url:URL.createObjectURL(file), previewUrl:'', originalUrl:'',
            active:false, selected:true, status:'waiting', error:'', file, objectUrl:true
        }));
        historyItems.push(...nextItems);
        setHistoryTab('original');
        if(wasEmpty) setActiveHistory(0);
        else {
            showToast(`已添加 ${nextItems.length} 张图片`);
        }
        updateExportButton();
        setProgress(0);
        updateProcessButton(false);
    }

    function historyStatusLabel(item) {
        return {waiting:'等待', processing:'处理中', success:'已完成', failed:'失败'}[item.status] || '等待';
    }

    function historyCardHtml(item, index, result = false) {
        const feature = item.feature ? FEATURE_MAP[item.feature] : null;
        const tooltip = escapeHtml(item.error || item.name || item.type);
        const featureLabel = escapeHtml(feature?.navLabel || feature?.label || item.type || '生成结果');
        return `
            <article class="history-card ${item.active ? 'active' : ''} ${item.selected ? 'selected' : ''} ${item.kind === 'result-image' ? 'result' : ''}" data-index="${index}" role="button" tabindex="0" aria-label="预览${tooltip}" data-workbench-tooltip="${tooltip}">
                <input class="history-check" type="checkbox" data-check-index="${index}" ${item.selected ? 'checked' : ''} aria-label="${result ? '选择生成结果' : '选择待处理图片'}">
                <button class="history-delete" type="button" data-delete-index="${index}" aria-label="删除图片"><i data-lucide="trash-2"></i></button>
                ${result ? `<button class="history-download" type="button" data-download-index="${index}" aria-label="下载这个结果"><i data-lucide="download"></i></button>` : ''}
                ${item.kind === 'result-text'
                    ? `<div class="history-text-preview">${escapeHtml(item.text || '').replace(/\n/g, '<br>')}</div>`
                    : `<img src="${escapeHtml(item.previewUrl || item.url || item.originalUrl)}" alt="">`}
                ${result ? `<span class="history-feature-tag">${featureLabel}</span>` : `<span class="history-status ${escapeHtml(item.status || 'waiting')}">${historyStatusLabel(item)}</span>`}
            </article>`;
    }

    function historyGroupItems(group) {
        return historyItems.filter(item => group === 'result' ? item.kind.startsWith('result-') : item.kind === 'original');
    }

    function historyToolbarHtml(group, items) {
        const selectedCount = items.filter(item => item.selected).length;
        return `
            <label class="history-toolbar-select"><input type="checkbox" data-select-group="${group}" ${items.length && selectedCount === items.length ? 'checked' : ''} ${items.length ? '' : 'disabled'}><span>全选</span></label>
            <span class="history-toolbar-meta">已选 ${selectedCount}/${items.length}</span>
            <div class="history-toolbar-actions">
                ${group === 'original' ? '<button class="history-add" type="button" data-add-images><i data-lucide="image-plus"></i><span>添加图片</span></button>' : ''}
                <button type="button" data-delete-group="${group}" ${selectedCount ? '' : 'disabled'}><i data-lucide="trash-2"></i><span>删除</span></button>
            </div>`;
    }

    function renderHistory() {
        if(window.StudioSession && !StudioSession.isActive()) return;
        const originals = historyItems.filter(item => item.kind === 'original');
        const results = historyItems.filter(item => item.kind.startsWith('result-'));
        results.forEach(item => {
            if(item.resultSelectionVersion === 1) return;
            item.selected = true;
            item.resultSelectionVersion = 1;
        });
        pendingHistoryCount.textContent = String(originals.length);
        resultHistoryCount.textContent = String(results.length);
        historyPanel.dataset.activeTab = historyTab;
        historyTabs.forEach(button => {
            const active = button.dataset.historyTab === historyTab;
            button.classList.toggle('active', active);
            button.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        const visibleItems = historyTab === 'result' ? [...results].reverse() : originals;
        const visibleCards = visibleItems.map(item => historyCardHtml(item, historyItems.indexOf(item), historyTab === 'result')).join('');
        historyToolbar.innerHTML = historyToolbarHtml(historyTab, historyTab === 'result' ? results : originals);
        historyList.innerHTML = visibleCards
            ? `<div class="history-grid">${visibleCards}</div>`
            : `<div class="history-empty"><i data-lucide="${historyTab === 'result' ? 'sparkles' : 'images'}"></i><span>${historyTab === 'result' ? '处理完成后，结果会显示在这里' : '暂无待处理图片，可继续添加图片'}</span></div>`;
        const inOcrDetail = Boolean(ocrDetailItemId);
        historyList.hidden = inOcrDetail;
        historyToolbar.hidden = inOcrDetail;
        historyList.querySelectorAll('[data-index]').forEach(card => {
            card.addEventListener('click', () => setActiveHistory(Number(card.dataset.index)));
            card.addEventListener('keydown', event => {
                if(event.target !== card || (event.key !== 'Enter' && event.key !== ' ')) return;
                event.preventDefault();
                setActiveHistory(Number(card.dataset.index));
            });
        });
        historyList.querySelectorAll('[data-check-index]').forEach(check => {
            check.addEventListener('click', event => event.stopPropagation());
            check.addEventListener('change', event => {
                historyItems[Number(event.currentTarget.dataset.checkIndex)].selected = event.currentTarget.checked;
                renderHistory();
            });
        });
        historyToolbar.querySelectorAll('[data-select-group]').forEach(check => {
            const items = historyGroupItems(check.dataset.selectGroup);
            const selectedCount = items.filter(item => item.selected).length;
            check.indeterminate = selectedCount > 0 && selectedCount < items.length;
            check.addEventListener('change', event => {
                historyGroupItems(event.currentTarget.dataset.selectGroup).forEach(item => {
                    item.selected = event.currentTarget.checked;
                });
                renderHistory();
            });
        });
        historyToolbar.querySelectorAll('[data-delete-group]').forEach(button => {
            button.addEventListener('click', () => deleteSelectedHistory(button.dataset.deleteGroup));
        });
        historyToolbar.querySelector('[data-add-images]')?.addEventListener('click', () => fileInput.click());
        historyList.querySelectorAll('[data-delete-index]').forEach(button => {
            const remove = event => {
                event.preventDefault();
                event.stopPropagation();
                deleteHistoryItem(Number(button.dataset.deleteIndex));
            };
            button.addEventListener('click', remove);
        });
        historyList.querySelectorAll('[data-download-index]').forEach(button => {
            const download = event => {
                event.preventDefault();
                event.stopPropagation();
                downloadSingleHistoryItem(historyItems[Number(button.dataset.downloadIndex)], Number(button.dataset.downloadIndex));
            };
            button.addEventListener('click', download);
        });
        if(!document.body.classList.contains('is-processing')) updateProcessButton(false);
        updateExportButton();
        if(window.lucide) lucide.createIcons();
    }

    function deleteHistoryItems(indices) {
        if(draftReady) window.StudioSession?.schedule();
        const indexSet = new Set(indices.filter(index => index >= 0 && index < historyItems.length));
        if(!indexSet.size) return;
        const removed = historyItems.filter((item, index) => indexSet.has(index));
        const remaining = historyItems.filter((item, index) => !indexSet.has(index));
        const remainingUrls = new Set(remaining.flatMap(item => [item.url, item.previewUrl, item.originalUrl, item.downloadUrl]).filter(Boolean));
        const ownedUrls = new Set(removed.flatMap(item => [item.objectUrl ? item.url : '', item.originalObjectUrl || '']).filter(Boolean));
        ownedUrls.forEach(url => {
            if(!remainingUrls.has(url)) URL.revokeObjectURL(url);
        });
        const wasActive = removed.some(item => item.active);
        const fallbackIndex = Math.min(...indexSet);
        if(removed.some(item => item.id === ocrDetailItemId)) renderOcrResult(null);
        historyItems = remaining;
        const removedSet = new Set(removed);
        processingTargets = processingTargets.filter(item => !removedSet.has(item));
        if(!historyItems.length) {
            document.body.classList.remove('has-image', 'is-processing', 'is-done');
            updateExportButton();
            imageUrl = '';
            mainImage.removeAttribute('src');
            refreshComparison(true);
            resetViewport();
            renderHistory();
            return;
        }
        document.body.classList.toggle('is-done', historyItems.some(item => item.kind === 'result-image'));
        if(wasActive || !historyItems.some(item => item.active)) setActiveHistory(Math.min(fallbackIndex, historyItems.length - 1));
        else {
            refreshComparison(false);
            renderHistory();
        }
    }

    function deleteHistoryItem(index) {
        deleteHistoryItems([index]);
    }

    function deleteSelectedHistory(group) {
        const indices = historyItems.reduce((found, item, index) => {
            const matches = group === 'result' ? item.kind.startsWith('result-') : item.kind === 'original';
            if(matches && item.selected) found.push(index);
            return found;
        }, []);
        if(!indices.length) {
            showToast('请先选择要删除的图片');
            return;
        }
        deleteHistoryItems(indices);
    }

    function setProgress(value, label = '') {
        progressValue = Math.max(0, Math.min(100, value));
        loaderBar.style.setProperty('--progress', `${progressValue}%`);
        loaderText.textContent = label || `正在处理...${progressValue}%`;
    }

    function getProcessingTargets() {
        const originals = historyItems.filter(item => item.kind === 'original');
        const selectedImages = originals.filter(item => item.selected);
        if(selectedImages.length) return currentFeature().batch ? selectedImages : selectedImages.slice(0, 1);
        const activeImage = originals.find(item => item.active);
        if(activeImage) return [activeImage];
        const waiting = originals.filter(item => item.status !== 'success');
        return currentFeature().batch ? waiting : waiting.slice(0, 1);
    }

    function shouldShowBatchProcess() {
        if(!currentFeature().batch) return false;
        const selectedImages = historyItems.filter(item => item.kind === 'original' && item.selected);
        if(selectedImages.length) return selectedImages.length > 1;
        return historyItems.filter(item => item.kind === 'original' && item.status !== 'success').length > 1;
    }

    function updateProcessButton(processing) {
        if(processing) {
            processBtn.classList.add('stop');
            processBtn.innerHTML = '<i data-lucide="pause-circle"></i><span>中止</span>';
        } else {
            const feature = currentFeature();
            const label = shouldShowBatchProcess() ? feature.batchAction : feature.action;
            processBtn.classList.remove('stop');
            processBtn.innerHTML = `<i data-lucide="sparkles"></i><span>${label}</span>`;
        }
        if(window.lucide) lucide.createIcons();
    }

    async function sourceFileFor(item) {
        if(item.file) return item.file;
        const response = await fetch(item.downloadUrl || item.url || item.previewUrl);
        if(!response.ok) throw new Error('无法读取当前图片');
        const blob = await response.blob();
        return new File([blob], item.name || 'image.png', {type:blob.type || 'image/png'});
    }

    async function runFeatureTask(item, index, total, signal) {
        const formData = new FormData();
        formData.append('image_file', await sourceFileFor(item));
        const options = {...optionState[activeFeature]};
        if(activeFeature === 'erase') {
            const mask = await eraseMaskBlob();
            if(!mask) throw new Error('请先涂抹需要消除的区域');
            formData.append('mask_file', mask, 'erase-mask.png');
        }
        if(activeFeature === 'outpaint') Object.assign(options, outpaintState);
        formData.append('options_json', JSON.stringify(options));
        const statusLabels = {
            erase:'正在消除涂抹区域',
            retouch:'正在识别商品主体并精修',
            outpaint:'正在扩展画面',
            ocr:'正在识别图片中的文字'
        };
        setProgress(Math.round((index / total) * 100), `${statusLabels[activeFeature] || '正在处理'} ${index + 1}/${total}...`);
        const response = await fetch(`/api/smart-image-editor/${activeFeature}`, {
            method:'POST', body:formData, signal
        });
        let payload = {};
        try { payload = await response.json(); } catch(error) {}
        if(!response.ok || !payload.ok) throw new Error(payload.detail || '图片处理失败');
        if(activeFeature === 'ocr') {
            return [{kind:'text', text:String(payload.text || ''), model:payload.model || 'deepseek-ocr', provider:payload.provider || 'apimart'}];
        }
        return payload.files || [];
    }

    async function startProcessing() {
        if(!draftReady || window.StudioSession?.isPreparing()) return showToast('正在恢复或保存当前工作，请稍后');
        if(document.body.classList.contains('is-processing')) {
            stopProcessing();
            return;
        }
        processingTargets = getProcessingTargets();
        if(!processingTargets.length) {
            showToast('请先上传图片');
            return;
        }
        if(activeFeature === 'erase' && !editCanvasHasPixels()) {
            showToast('请先涂抹需要消除的区域');
            return;
        }
        if(activeFeature === 'outpaint' && !Object.values(outpaintState).some(value => value > 0)) {
            showToast('请先向外拖动扩图边框');
            return;
        }
        setHistoryTab('original');
        document.body.classList.add('is-processing');
        loaderTitle.textContent = `${currentFeature().label}处理中`;
        hideEraseBrushCursor();
        document.body.classList.remove('is-done');
        refreshComparison(true);
        mainImage.classList.remove('result');
        updateExportButton();
        setProgress(0, `正在处理 1/${processingTargets.length}...`);
        updateProcessButton(true);
        const controller = processingController = new AbortController();
        const completed = [];
        const failures = [];
        const batchId = `batch-${Date.now()}`;
        const batch = processingBatch = {controller, completed, id:batchId, targets:processingTargets};
        processingTargets.forEach(source => {
            source.status = 'waiting';
            source.error = '';
        });
        renderHistory();
        try {
            for(let index = 0; index < processingTargets.length; index += 1) {
                if(processingBatch !== batch || controller.signal.aborted) return;
                const source = processingTargets[index];
                source.status = 'processing';
                renderHistory();
                try {
                    const files = await runFeatureTask(source, index, processingTargets.length, controller.signal);
                    if(processingBatch !== batch || controller.signal.aborted) return;
                    files.forEach(result => completed.push({source, result}));
                    source.status = 'success';
                } catch(error) {
                    if(processingBatch !== batch || controller.signal.aborted) return;
                    if(error.name === 'AbortError') throw error;
                    source.status = 'failed';
                    source.error = error.message || '图片处理失败';
                    failures.push({source, error});
                }
                setProgress(Math.round(((index + 1) / processingTargets.length) * 100), `已完成 ${index + 1}/${processingTargets.length}`);
                renderHistory();
            }
            finishProcessing(completed, batchId, failures);
        } catch(error) {
            if(processingBatch !== batch) return;
            if(error.name !== 'AbortError') showToast(error.message || '图片处理失败');
            stopProcessing(false);
        }
    }

    function stopProcessing(abort = true) {
        if(abort && processingController) processingController.abort();
        processingController = null;
        processingBatch = null;
        processingTargets.forEach(source => {
            if(source.status === 'processing') source.status = 'waiting';
        });
        processingTargets = [];
        document.body.classList.remove('is-processing');
        updateExportButton();
        updateProcessButton(false);
        renderHistory();
    }

    function finishProcessing(completed, batchId, failures = [], interrupted = false) {
        processingController = null;
        processingBatch = null;
        if(!interrupted) setProgress(100);
        document.body.classList.remove('is-processing');
        if(completed.some(item => item.result.kind === 'image')) document.body.classList.add('is-done');
        historyItems.forEach(item => item.active = false);
        const createdAt = Date.now();
        completed.forEach(({source, result}) => {
            const isText = result.kind === 'text';
            const isImage = result.kind === 'image';
            historyItems.push({
                id:`result-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                kind:isText ? 'result-text' : (isImage ? 'result-image' : 'result-file'),
                type:currentFeature().resultLabel,
                name:result.name || `${source.name || '图片'}-${currentFeature().label}`,
                url:isImage ? result.url : (source.previewUrl || source.url),
                previewUrl:isImage ? result.url : (source.previewUrl || source.url),
                downloadUrl:isText ? '' : result.url,
                originalUrl:source.originalUrl || source.url,
                text:isText ? result.text : '',
                model:isText ? result.model : '',
                provider:isText ? result.provider : '',
                active:false, selected:true, resultSelectionVersion:1, file:null, feature:activeFeature,
                batchId, createdAt, sourceId:source.id || '',
                originalObjectUrl:source.objectUrl ? (source.originalUrl || source.url || '') : ''
            });
            source.selected = false;
        });
        processingTargets = [];
        if(completed.length) {
            setHistoryTab('result');
            setActiveHistory(historyItems.length - 1);
        }
        else renderHistory();
        updateExportButton();
        updateProcessButton(false);
        if(interrupted) showToast('已为升级中断，已完成的图片和文字结果已保留');
        else if(failures.length && !completed.length) showToast(failures[0].error.message || '处理失败');
        else if(failures.length) showToast(`已完成 ${completed.length} 个结果，失败 ${failures.length} 张`);
        else showToast(`已完成 ${completed.length} 个结果`);
        window.StudioSession?.schedule();
    }

    function downloadTextResult(item, index = 0) {
        const blob = new Blob([String(item.text || '')], {type:'text/plain;charset=utf-8'});
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        const base = String(item.name || `OCR-${index + 1}`).replace(/\.[^.]+$/, '');
        anchor.href = url;
        anchor.download = `${base}.txt`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 0);
    }

    function downloadSingleHistoryItem(item, index = 0) {
        if(!item) return;
        if(item.kind === 'result-text') {
            downloadTextResult(item, index);
            return;
        }
        const anchor = document.createElement('a');
        anchor.href = item.downloadUrl || item.url;
        anchor.download = item.name || `${currentFeature().label}-${index + 1}`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
    }

    function updateExportButton() {
        const label = exportBtn.querySelector('span');
        if(imageExport) {
            exportBtn.disabled = imageExport.cancelRequested;
            label.textContent = imageExport.cancelRequested ? '正在取消导出…'
                : `${imageExport.id ? '正在打包' : '正在准备'} ${imageExport.completed || 0}/${imageExport.total} · 点击取消`;
        } else {
            exportBtn.disabled = Boolean(processingController) || document.body.classList.contains('is-processing')
                || !historyItems.some(item => item.kind.startsWith('result-') && item.selected);
            label.textContent = '下载已选结果 ZIP';
        }
    }

    async function imageExportRequest(path, options) {
        const response = await fetch(`/api/storage/exports${path}`, options);
        const payload = await response.json();
        if(!response.ok) {
            const error = new Error(payload.detail || '导出请求失败');
            error.status = response.status;
            throw error;
        }
        return payload;
    }

    async function cancelImageExport() {
        const task = imageExport;
        if(!task || task.cancelRequested) return;
        task.cancelRequested = true;
        updateExportButton();
        if(!task.id) return;
        try {
            await imageExportRequest(`/${encodeURIComponent(task.id)}/cancel`, {method:'POST'});
        } catch(error) {
            task.cancelRequested = false;
            updateExportButton();
            showToast(`取消失败：${error.message}，可再次点击取消`);
        }
    }

    async function downloadSelectedResults() {
        if(imageExport) return cancelImageExport();
        if(window.StudioSession?.isPreparing() || processingController) return;
        const targets = historyItems.filter(item => item.kind.startsWith('result-') && item.selected);
        if(!targets.length) {
            showToast('请先选择要下载的生成结果');
            return;
        }
        if(targets.length > 1000) {
            showToast('每次最多导出 1000 个结果，请分批选择');
            return;
        }
        const task = imageExport = {id:'', completed:0, total:targets.length, cancelRequested:false};
        updateExportButton();
        try {
            const items = [];
            for(const item of targets) {
                if(task.cancelRequested) return showToast('导出已取消');
                let name = item.name || 'result.png';
                let url;
                if(item.kind === 'result-text') {
                    name = `${String(item.name || 'OCR').replace(/\.[^.]+$/, '')}.txt`;
                    url = (await StudioSession.persistFile(new File([String(item.text || '')], name, {type:'text/plain;charset=utf-8'}))).url;
                } else {
                    url = await persistImageUrl(item.downloadUrl || item.url, name);
                }
                if(!url) throw new Error('所选结果缺少文件，请重新选择');
                items.push({url, name});
                task.completed = items.length;
                updateExportButton();
            }
            if(task.cancelRequested) return showToast('导出已取消');
            const filename = `图片工具-${new Date().toISOString().slice(0, 10)}.zip`;
            let job = await imageExportRequest('', {
                method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({filename, items})
            });
            task.id = job.id;
            if(task.cancelRequested) {
                task.cancelRequested = false;
                await cancelImageExport();
            }
            let warned = false;
            while(['queued', 'running'].includes(job.status)) {
                task.completed = job.completed || 0;
                updateExportButton();
                await new Promise(resolve => setTimeout(resolve, 1000));
                try {
                    job = await imageExportRequest(`/${encodeURIComponent(task.id)}`);
                    warned = false;
                } catch(error) {
                    if(error.status === 404) throw error;
                    if(!warned) showToast('暂时无法查询导出进度，正在重试；仍可点击取消');
                    warned = true;
                }
            }
            if(task.cancelRequested || job.status === 'cancelled') return showToast('导出已取消');
            if(job.status !== 'completed') throw new Error(job.error || '批量导出失败');
            const anchor = document.createElement('a');
            anchor.href = `/api/storage/exports/${encodeURIComponent(task.id)}/download`;
            anchor.download = filename;
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            showToast('压缩包已准备好，已开始下载');
        } catch(error) {
            showToast(error.message || '批量下载失败');
        } finally {
            imageExport = null;
            updateExportButton();
        }
    }

    function bindDrop(zone) {
        if(!zone) return;
        zone.addEventListener('dragover', event => {
            if(!Array.from(event.dataTransfer?.types || []).includes('Files')) return;
            event.preventDefault();
            event.stopPropagation();
            zone.classList.add('dragover');
        });
        zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
        zone.addEventListener('drop', event => {
            if(!Array.from(event.dataTransfer?.types || []).includes('Files')) return;
            event.preventDefault();
            event.stopPropagation();
            zone.classList.remove('dragover');
            const files = Array.from(event.dataTransfer?.files || []).filter(file => file?.type?.startsWith('image/'));
            if(files.length) addFiles(files);
        });
    }

    demoCompareHandle.addEventListener('pointerdown', event => {
        event.preventDefault();
        demoCompareDrag = true;
        demoCompareHandle.setPointerCapture?.(event.pointerId);
        setDemoCompareFromClient(event.clientX);
    });
    demoCompareHandle.addEventListener('pointermove', event => {
        if(!demoCompareDrag) return;
        event.preventDefault();
        setDemoCompareFromClient(event.clientX);
    });
    const stopDemoCompareDrag = event => {
        demoCompareDrag = false;
        try { demoCompareHandle.releasePointerCapture?.(event.pointerId); } catch(error) {}
    };
    demoCompareHandle.addEventListener('pointerup', stopDemoCompareDrag);
    demoCompareHandle.addEventListener('pointercancel', stopDemoCompareDrag);
    demoCompareViewport.addEventListener('pointerdown', event => {
        if(event.target.closest('#demoCompareHandle')) return;
        setDemoCompareFromClient(event.clientX);
    });
    demoCompareHandle.addEventListener('keydown', event => {
        if(!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        if(event.key === 'Home') setDemoComparePosition(0);
        else if(event.key === 'End') setDemoComparePosition(100);
        else setDemoComparePosition(demoComparePosition + (event.key === 'ArrowRight' ? 5 : -5));
    });

    historyDrawerButton.addEventListener('click', () => setHistoryDrawer(true));
    historyDrawerClose.addEventListener('click', () => setHistoryDrawer(false));
    historyDrawerBackdrop.addEventListener('click', () => setHistoryDrawer(false));
    historyTabs.forEach(button => {
        button.addEventListener('click', () => setHistoryTab(button.dataset.historyTab));
    });
    ocrResultBack.addEventListener('click', () => {
        renderOcrResult(null);
        renderHistory();
    });

    fileInput.addEventListener('change', event => {
        addFiles(event.target.files);
        fileInput.value = '';
    });
    [featureTabs, editorFeatureTabs].forEach(container => {
        container.addEventListener('click', event => {
            const button = event.target.closest('[data-feature]');
            if(button) switchFeature(button.dataset.feature);
        });
    });
    zoomButton.addEventListener('click', event => {
        event.stopPropagation();
        const isOpen = zoomControl.classList.toggle('open');
        zoomButton.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    });
    zoomOptions.forEach(option => {
        option.addEventListener('click', event => {
            event.stopPropagation();
            setZoom(option.dataset.zoom);
            closeZoomMenu();
        });
    });
    document.addEventListener('click', event => {
        if(!zoomControl.contains(event.target)) closeZoomMenu();
    });
    document.addEventListener('keydown', event => {
        if(event.key === 'Escape') {
            closeZoomMenu();
            setHistoryDrawer(false);
        }
    });
    imageStage.addEventListener('wheel', event => {
        if(!imageUrl || event.target.closest('.zoom-control')) return;
        event.preventDefault();
        zoomByWheel(event.deltaY > 0 ? -1 : 1);
    }, {passive:false});
    mainImage.addEventListener('load', () => requestAnimationFrame(syncModeOverlays));
    compareImage.addEventListener('load', () => requestAnimationFrame(syncModeOverlays));
    [mainImage, compareImage].forEach(image => image.addEventListener('dragstart', event => event.preventDefault()));
    imageShell.addEventListener('dblclick', event => {
        if(document.body.classList.contains('is-processing') || !comparisonPair()) return;
        if(event.target.closest('.compare-handle')) return;
        event.preventDefault();
        toggleComparison();
    });
    compareToggle.addEventListener('change', event => toggleComparison(event.currentTarget.checked));
    compareHandle.addEventListener('pointerdown', event => {
        if(!compareOn || !comparisonPair()) return;
        event.preventDefault();
        event.stopPropagation();
        compareDrag = true;
        compareHandle.setPointerCapture?.(event.pointerId);
        setComparePositionFromClient(event.clientX);
    });
    compareHandle.addEventListener('pointermove', event => {
        if(!compareDrag) return;
        event.preventDefault();
        event.stopPropagation();
        setComparePositionFromClient(event.clientX);
    });
    const stopCompareDrag = event => {
        compareDrag = false;
        compareHandle.releasePointerCapture?.(event.pointerId);
    };
    compareHandle.addEventListener('pointerup', stopCompareDrag);
    compareHandle.addEventListener('pointercancel', stopCompareDrag);
    window.addEventListener('resize', () => requestAnimationFrame(() => {
        syncModeOverlays();
        syncToastPosition();
        if(window.innerWidth > 1180) setHistoryDrawer(false);
    }));
    editOverlay.addEventListener('pointerdown', event => {
        if(activeFeature !== 'erase' || document.body.classList.contains('is-processing')) return;
        event.preventDefault();
        event.stopPropagation();
        syncEraseBrushCursor(event);
        pushEraseUndo();
        eraseRedo = [];
        eraseDrawing = true;
        eraseLastPoint = erasePoint(event);
        drawEraseStroke(eraseLastPoint, eraseLastPoint);
        editOverlay.setPointerCapture(event.pointerId);
    });
    editOverlay.addEventListener('pointermove', event => {
        syncEraseBrushCursor(event);
        if(!eraseDrawing) return;
        event.preventDefault();
        const point = erasePoint(event);
        drawEraseStroke(eraseLastPoint, point);
        eraseLastPoint = point;
    });
    const stopEraseDrawing = event => {
        eraseDrawing = false;
        eraseLastPoint = null;
        try { editOverlay.releasePointerCapture(event.pointerId); } catch(error) {}
        window.StudioSession?.schedule();
    };
    editOverlay.addEventListener('pointerenter', syncEraseBrushCursor);
    editOverlay.addEventListener('pointerleave', hideEraseBrushCursor);
    editOverlay.addEventListener('pointerup', stopEraseDrawing);
    editOverlay.addEventListener('pointercancel', event => {
        stopEraseDrawing(event);
        hideEraseBrushCursor();
    });
    outpaintFrame.querySelectorAll('[data-handle]').forEach(handle => {
        handle.addEventListener('pointerdown', event => {
            if(activeFeature !== 'outpaint' || document.body.classList.contains('is-processing')) return;
            event.preventDefault();
            event.stopPropagation();
            outpaintDrag = {handle:handle.dataset.handle, x:event.clientX, y:event.clientY, start:{...outpaintState}};
        });
    });
    window.addEventListener('pointermove', applyOutpaintDrag);
    window.addEventListener('pointerup', () => { outpaintDrag = null; });
    processBtn.addEventListener('click', startProcessing);
    exportBtn.addEventListener('click', downloadSelectedResults);
    ocrResultText.addEventListener('input', () => {
        const item = historyItems.find(entry => entry.id === ocrResultText.dataset.itemId);
        if(item) item.text = ocrResultText.value;
    });
    ocrCopyBtn.addEventListener('click', async () => {
        if(!ocrResultText.value) return;
        try {
            await navigator.clipboard.writeText(ocrResultText.value);
            showToast('识别文字已复制');
        } catch(error) {
            ocrResultText.select();
            document.execCommand('copy');
            showToast('识别文字已复制');
        }
    });
    ocrDownloadBtn.addEventListener('click', () => {
        const item = historyItems.find(entry => entry.id === ocrResultText.dataset.itemId);
        if(item) downloadTextResult(item, 0);
    });
    bindDrop(uploadBox);
    bindDrop(imageStage);
    document.getElementById('backToSkillMarket').addEventListener('click', async () => {
        if(window.parent !== window) {
            window.StudioSession?.navigate('skill-market');
            window.StudioSession?.flush().catch(error => showToast(error.message));
            return;
        }
        if(window.parent === window && imageEditorBusy()) return showToast('请先等待当前处理完成');
        try { await window.StudioSession?.flush(); window.StudioSession?.navigate('skill-market'); }
        catch(error) { showToast(error.message); }
    });
    window.addEventListener('message', event => {
        if(event.origin !== location.origin || event.source !== window.parent) return;
        const data = event.data || {};
        if(data.type === 'studio-image-editor-open' && event.origin === location.origin && window.parent !== window && event.source === window.parent && isValidFeature(data.feature)) {
            switchFeature(data.feature);
        }
        if(data.type === 'theme-changed' || data.type === 'studio-theme') {
            document.documentElement.classList.toggle('theme-dark', data.theme === 'dark');
            document.body.classList.toggle('theme-dark', data.theme === 'dark');
        }
    });

    renderFeatureTabs();
    renderLandingCopy();
    renderOptionControls();
    setHistoryDrawer(false);
    renderHistory();
    updateModeClasses();
    resetViewport();
    if(window.lucide) lucide.createIcons();
    window.StudioSession?.register({interrupt:interruptImageProcessing,isBusy:imageEditorBusy, save:saveImageDraft});
    document.addEventListener('click', () => { if(draftReady) window.StudioSession?.schedule(); });
    window.addEventListener('studio-draft-error', event => showToast(event.detail));
    window.addEventListener('studio-page-visibility', () => { if(StudioSession.isActive()) { renderHistory(); syncModeOverlays(); } });
    restoreImageDraft().finally(() => {
        if(window.parent !== window) window.parent.postMessage({ type:'studio-image-editor-ready' }, location.origin);
    });
}());

