(function(root) {
    'use strict';
    const FALLBACK_COVER = '/static/images/skill-cover-fallback.webp';
    function mediaUrl(value) {
        const url = String(value || '').trim();
        if(/^https:\/\//i.test(url) && !/[\u0000-\u0020<>"\\]/.test(url)) return url;
        if(/^\/(?:static|assets|files|api\/ai\/files)\//.test(url) && !/[\u0000-\u0020<>"\\]/.test(url)) return url;
        return '';
    }
    function externalUrl(value) { return /^https?:\/\/[^\s<>"\\]+$/i.test(String(value || '')) ? value : ''; }
    function packageBytes(instructions, files) {
        return new TextEncoder().encode([instructions || '', ...(files || []).map(file => file.content || '')].join('')).length;
    }
    function examples(skill) {
        const result = [{type:'image',url:mediaUrl(skill.cover_url) || FALLBACK_COVER}];
        if(mediaUrl(skill.preview_video_url)) result.push({type:'video',url:mediaUrl(skill.preview_video_url),poster:mediaUrl(skill.cover_url)});
        for(const item of skill.examples || []) {
            const url = mediaUrl(item.url);
            if(url && ['image','video'].includes(item.type) && !result.some(existing => existing.url === url)) result.push({...item,url,poster:mediaUrl(item.poster)});
        }
        return result;
    }
    // Build Markdown as DOM nodes. Raw HTML is always text, never executable markup.
    function renderMarkdown(target, source, {onFile, files = [], path = 'SKILL.md'} = {}) {
        const doc = target.ownerDocument || document;
        const make = (tag, text) => { const node = doc.createElement(tag); if(text !== undefined) node.textContent = text; return node; };
        function inline(node, text) {
            const pattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|\[[^\]\n]+\]\([^\s)]+\))/g;
            let start = 0;
            for(const match of text.matchAll(pattern)) {
                if(match.index > start) node.append(make('span',text.slice(start,match.index)));
                const value = match[0]; let child;
                if(value.startsWith('`')) child = make('code',value.slice(1,-1));
                else if(value.startsWith('**') || value.startsWith('__')) child = make('strong',value.slice(2,-2));
                else if(value.startsWith('*')) child = make('em',value.slice(1,-1));
                else {
                    const link = value.match(/^\[([^\]]+)\]\(([^)]+)\)$/), href = link[2];
                    const segments = (path.split('/').slice(0,-1).join('/') + '/' + href).split('/'), parts = [];
                    for(const part of segments) { if(part === '..') parts.pop(); else if(part && part !== '.') parts.push(part); }
                    const file = files.find(item => item.path === href || item.path === parts.join('/'));
                    child = make(file || externalUrl(href) ? 'a' : 'span',link[1]);
                    if(file && onFile) {
                        child.href = '#';
                        if(typeof file.copyReference==='string' && root.ChatFileMarkdownViewer?.fileReference) {
                            const display=root.ChatFileMarkdownViewer.fileReference(file.copyReference,link[1]);
                            child.textContent=display.text;child.title=display.title;
                            child.setAttribute('data-file-reference','true');child.setAttribute('data-markdown-copy-text',display.copy);
                            child.setAttribute('data-prompt-link-href',file.copyReference);child.setAttribute('data-prompt-link-label',display.text);
                        }
                        child.addEventListener('click',event => {event.preventDefault(); onFile(file.path);});
                    }
                    else if(externalUrl(href)) { child.href = href; child.target = '_blank'; child.rel = 'noopener noreferrer'; }
                }
                node.append(child); start = match.index + value.length;
            }
            if(start < text.length) node.append(make('span',text.slice(start)));
        }
        const lines = String(source || '').replace(/\r\n?/g,'\n').split('\n'), nodes = [];
        const structural = line => /^(?:#{1,6}\s|\s*[-*+]\s|\s*\d+[.)]\s|>|```|~~~|\s*(?:---+|\*\*\*+)\s*$)/.test(line);
        for(let i = 0; i < lines.length;) {
            const line = lines[i]; if(!line.trim()) { i++; continue; }
            const fence = line.match(/^\s*(```+|~~~+)(.*)$/);
            if(fence) { const body = []; i++; while(i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]); if(i < lines.length) i++; const pre = make('pre'); pre.append(make('code',body.join('\n'))); nodes.push(pre); continue; }
            if(/^\s*(?:---+|\*\*\*+)\s*$/.test(line)) { nodes.push(make('hr')); i++; continue; }
            const heading = line.match(/^(#{1,6})\s+(.+)$/);
            if(heading) { const node = make('h' + heading[1].length); inline(node,heading[2]); nodes.push(node); i++; continue; }
            if(line.includes('|') && /^\s*\|?\s*:?-+:?\s*\|/.test(lines[i+1] || '')) {
                const wrap = make('div'); wrap.className = 'table-scroll'; const table = make('table');
                const cells = value => value.trim().replace(/^\|/,'').replace(/\|$/,'').split('|');
                const row = (value, tag) => { const tr = make('tr'); for(const text of cells(value)) { const cell = make(tag); inline(cell,text.trim()); tr.append(cell); } return tr; };
                const head = make('thead'); head.append(row(line,'th')); table.append(head); i += 2;
                const body = make('tbody'); while(i < lines.length && lines[i].includes('|') && lines[i].trim()) body.append(row(lines[i++],'td')); table.append(body); wrap.append(table); nodes.push(wrap); continue;
            }
            if(/^>/.test(line)) { const quote = make('blockquote'), body = []; while(i < lines.length && /^>/.test(lines[i])) body.push(lines[i++].replace(/^>\s?/,'')); renderMarkdown(quote,body.join('\n'),{onFile,files,path}); nodes.push(quote); continue; }
            const list = line.match(/^\s*(?:([-*+])|(\d+)[.)])\s+(.+)$/);
            if(list) { const ordered = Boolean(list[2]), node = make(ordered ? 'ol' : 'ul'); if(ordered) node.start = Number(list[2]); while(i < lines.length) { const item = lines[i].match(/^\s*(?:([-*+])|(\d+)[.)])\s+(.+)$/); if(!item || Boolean(item[2]) !== ordered) break; const li = make('li'); inline(li,item[3]); node.append(li); i++; } nodes.push(node); continue; }
            const paragraph = [line]; i++; while(i < lines.length && lines[i].trim() && !structural(lines[i]) && !(lines[i].includes('|') && /^\s*\|?\s*:?-+:?\s*\|/.test(lines[i+1] || ''))) paragraph.push(lines[i++]); const node = make('p'); inline(node,paragraph.join('\n')); nodes.push(node);
        }
        target.replaceChildren(...nodes);
    }
    function previewController() {
        let active = null;
        function stop() {
            if(!active) return;
            active.pause(); active.removeAttribute('src'); active.load(); active.remove(); active = null;
        }
        function play(video, url, host) {
            stop(); const safe = mediaUrl(url); if(!safe) return;
            active = video; video.muted = true; video.loop = true; video.playsInline = true; video.preload = 'none';
            video.src = safe; host.append(video);
            video.addEventListener('error',() => { if(active === video) stop(); },{once:true});
            const task = video.play(); task?.catch(() => {if(active === video) stop();});
        }
        return {play,stop,isWithin:host => Boolean(active && host.contains(active))};
    }
    const api = {FALLBACK_COVER,mediaUrl,externalUrl,packageBytes,examples,renderMarkdown,previewController};
    if(typeof module !== 'undefined' && module.exports) module.exports = api; else root.ChatSkillContent = api;
})(typeof window !== 'undefined' ? window : globalThis);
