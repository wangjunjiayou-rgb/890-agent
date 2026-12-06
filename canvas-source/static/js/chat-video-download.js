(function(root) {
    'use strict';
    const platforms = {'video-download':'auto','wechat-channel-download':'wechat_channel','douyin-video-download':'douyin'};
    function platform(skill) { return platforms[skill?.id] || ''; }
    function selection(skill) { return platform(skill) ? skill : null; }
    function downloadUrl(value) {
        const url = String(value || '');
        return /^\/api\/(?:wechat-channel|douyin-video)\/download\/[a-zA-Z0-9_-]+$/.test(url) ? url : '';
    }
    function render(message, onRefresh) {
        const data = message.video_download || {}, card = document.createElement('section');
        card.className = 'chat-video-download';
        const title = document.createElement('strong');
        title.textContent = data.title || (data.platform === 'douyin' ? '抖音视频' : data.platform === 'wechat_channel' ? '微信视频号视频' : '视频下载');
        const filename = document.createElement('span');filename.className = 'chat-video-filename';filename.textContent = data.filename || '';
        const actions = document.createElement('div');actions.className = 'chat-video-actions';
        const url = message.status === 'completed' && downloadUrl(data.download_url);
        if(url) {
            const link = document.createElement('a');link.href = url;link.download = data.filename || 'video.mp4';
            link.className = 'la-button';link.textContent = '下载视频';actions.appendChild(link);
        }
        if(data.source_text && platform({id:data.skill_id})) {
            const retry = document.createElement('button');retry.type = 'button';retry.className = 'la-button';retry.textContent = '重新获取';
            retry.onclick = async () => {retry.disabled = true;try {await onRefresh(message);} finally {retry.disabled = false;}};
            actions.appendChild(retry);
        }
        card.append(title, filename, actions);
        if(url) {
            const note = document.createElement('small');note.textContent = '下载链接失效时，请重新获取。';card.appendChild(note);
        }
        return card;
    }
    const api = {platform,selection,downloadUrl,render};root.ChatVideoDownload = api;
    if(typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
