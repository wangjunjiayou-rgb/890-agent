const $ = id => document.getElementById(id);
let downloadBusy = false;
let lastDownload = null;
let downloadRequest = null;
let downloadInterrupted = false;

function interruptDownload() {
    if(!downloadRequest) return;
    downloadInterrupted = true;
    downloadRequest.abort(); downloadRequest = null;
    downloadBusy = false; setLoading(false);
    showStatus('已为升级中断解析，输入和已有结果已保留。', 'error');
}

function updateIcons() {
    window.lucide?.createIcons();
}

function showStatus(message, kind = '') {
    const status = $('status');
    status.textContent = message;
    status.className = `status ${kind}`.trim();
    status.hidden = !message;
}

function errorMessage(payload, fallback) {
    const detail = payload?.detail;
    if (typeof detail === 'string' && detail.trim()) return detail;
    if (detail && typeof detail === 'object') return String(detail.message || fallback);
    return fallback;
}

function setLoading(loading) {
    const button = $('downloadBtn');
    button.disabled = loading;
    button.classList.toggle('loading', loading);
    button.innerHTML = loading
        ? '<i data-lucide="loader-circle"></i><span>正在解析</span>'
        : '<i data-lucide="download"></i><span>下载</span>';
    updateIcons();
}

function openSkillMarket() {
    if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'studio-switch-page', page: 'skill-market' }, location.origin);
        return;
    }
    window.location.assign('/?page=skill-market');
}

function startDownload(data) {
    if (!data?.download_url) throw new Error('解析结果缺少下载地址，请重新解析。');
    const link = document.createElement('a');
    link.href = data.download_url;
    link.download = data.filename || `${data.platform_label || '视频'}.mp4`;
    link.hidden = true;
    document.body.appendChild(link);
    link.click();
    link.remove();
}

function successMessage(data) {
    const platform = data?.platform_label || '视频';
    if (data?.platform === 'douyin' && data?.watermark_status !== 'none') {
        return `${platform}视频已开始下载。解析源未确认无水印，成品可能带水印。`;
    }
    return `${platform}视频已开始下载，请在浏览器中选择保存位置。`;
}

async function downloadVideo(event) {
    event.preventDefault();
    if(downloadBusy || window.StudioSession?.isPreparing()) return;
    const text = String($('shareText').value || '').trim();
    if(lastDownload && text === lastDownload.source_text) { startDownload(lastDownload); return; }
    if (!text) {
        showStatus('请先粘贴微信视频号或抖音分享文案/链接。', 'error');
        $('shareText').focus();
        return;
    }

    setLoading(true);
    downloadBusy = true;
    downloadInterrupted = false;
    const controller = downloadRequest = new AbortController();
    showStatus('正在自动识别平台并解析视频，免费解析源繁忙时会自动切换，请稍候……');
    try {
        const response = await fetch('/api/video-downloader/parse', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text }),
            signal:controller.signal,
        });
        const payload = await response.json().catch(() => ({}));
        if(downloadRequest !== controller || controller.signal.aborted) return;
        if (!response.ok) throw new Error(errorMessage(payload, '解析失败，请稍后重试。'));
        const data = payload.data || {};
        lastDownload = {...data,source_text:text};
        startDownload(data);
        showStatus(successMessage(data), 'success');
    } catch (error) {
        if(downloadRequest !== controller || controller.signal.aborted) return;
        showStatus(error.message || '解析失败，请稍后重试。', 'error');
    } finally {
        if(downloadRequest === controller) { downloadRequest = null; downloadBusy = false; setLoading(false); }
        window.StudioSession?.schedule();
    }
}

document.addEventListener('DOMContentLoaded', async () => {
    $('backToSkillMarket').addEventListener('click', openSkillMarket);
    $('downloadForm').addEventListener('submit', downloadVideo);
    updateIcons();
    const draft = await window.StudioSession?.read().catch(() => null);
    if(draft) {
        $('shareText').value = draft.text || '';
        lastDownload = draft.result || null;
        downloadInterrupted = draft.status === 'interrupted';
        if(downloadInterrupted) showStatus('上次解析已为升级中断，输入和已有结果已保留。', 'error');
        else if(lastDownload) showStatus('上次解析结果已保留，可继续下载。', 'success');
    }
    window.StudioSession?.register({interrupt:interruptDownload,isBusy:()=>downloadBusy,save:()=>StudioSession.write({text:$('shareText').value,result:lastDownload,status:downloadInterrupted ? 'interrupted' : ''})});
}, { once: true });
