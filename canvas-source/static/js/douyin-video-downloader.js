const $ = id => document.getElementById(id);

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
    link.download = data.filename || '抖音视频.mp4';
    link.hidden = true;
    document.body.appendChild(link);
    link.click();
    link.remove();
}

function successMessage(data) {
    if (data?.watermark_status === 'none') {
        return '视频已开始下载，请在浏览器中选择保存位置。';
    }
    return '视频已开始下载。解析源未确认无水印，成品可能带水印。';
}

async function downloadVideo(event) {
    event.preventDefault();
    const text = String($('shareText').value || '').trim();
    if (!text) {
        showStatus('请先粘贴抖音分享口令或视频链接。', 'error');
        $('shareText').focus();
        return;
    }

    setLoading(true);
    showStatus('正在解析视频，免费解析源繁忙时会自动切换，请稍候……');
    try {
        const response = await fetch('/api/douyin-video/parse', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text }),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(errorMessage(payload, '解析失败，请稍后重试。'));
        const data = payload.data || {};
        startDownload(data);
        showStatus(successMessage(data), 'success');
    } catch (error) {
        showStatus(error.message || '解析失败，请稍后重试。', 'error');
    } finally {
        setLoading(false);
    }
}

document.addEventListener('DOMContentLoaded', () => {
    $('backToSkillMarket').addEventListener('click', openSkillMarket);
    $('downloadForm').addEventListener('submit', downloadVideo);
    updateIcons();
}, { once: true });
