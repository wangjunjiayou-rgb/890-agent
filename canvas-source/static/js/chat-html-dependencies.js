(function (root) {
    'use strict';
    const BLOCKED = 'about:blank#local-resource-unavailable';
    const MIME = {'.css':'text/css','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json',
        '.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.svg':'image/svg+xml',
        '.webp':'image/webp','.ico':'image/x-icon','.avif':'image/avif','.woff':'font/woff','.woff2':'font/woff2',
        '.ttf':'font/ttf','.otf':'font/otf','.mp3':'audio/mpeg','.wav':'audio/wav','.mp4':'video/mp4','.webm':'video/webm'};

    function pathUrl(path) {
        if (typeof path !== 'string' || !path || path.includes('\0')) throw new Error('预览文件路径无效。');
        const windows = /^[A-Za-z]:[\\/]/.test(path);
        if (!windows && (!path.startsWith('/') || path.startsWith('//'))) throw new Error('预览需要本机绝对路径。');
        const parts = (windows ? path.replace(/\\/g, '/') : path).split('/');
        return new URL('file:///' + parts.filter((part, index) => windows || index > 0).map((part, index) => windows && index === 0 ? part : encodeURIComponent(part)).join('/'));
    }
    function decodedPath(url, windows) {
        const path = decodeURIComponent(url.pathname);
        return windows ? path.slice(1).replace(/\//g, '\\') : path;
    }
    function applyEdits(text, edits) {
        edits.sort((a, b) => b.from - a.from);
        for (const edit of edits) text = text.slice(0, edit.from) + edit.text + text.slice(edit.to);
        return text;
    }
    function jsString(text) {
        if (!/^['"]/.test(text) || text.at(-1) !== text[0]) return null;
        let result = '';
        for (let i = 1; i < text.length - 1; i++) {
            if (text[i] !== '\\') { result += text[i]; continue; }
            const next = text[++i];
            if (next === '\n' || next === '\u2028' || next === '\u2029') continue;
            if (next === '\r') { if (text[i + 1] === '\n') i++; continue; }
            if (next === 'u' || next === 'x') {
                let digits;
                if (next === 'u' && text[i + 1] === '{') {
                    const end = text.indexOf('}', i + 2); if (end < 0) return null;
                    digits = text.slice(i + 2, end); i = end;
                } else { const size = next === 'x' ? 2 : 4; digits = text.slice(i + 1, i + 1 + size); i += size; }
                if (!/^[0-9a-f]+$/i.test(digits) || parseInt(digits, 16) > 0x10ffff) return null;
                result += String.fromCodePoint(parseInt(digits, 16));
            } else result += ({n:'\n',r:'\r',t:'\t',b:'\b',f:'\f',v:'\v','0':'\0'})[next] ?? next;
        }
        return result;
    }
    function cssString(text) {
        const value = text.trim().replace(/^(['"])([\s\S]*)\1$/, '$2');
        return value.replace(/\\([0-9a-f]{1,6})\s?|\\(?:\r\n|[\n\r\f])|\\(.)/gi,
            (_, hex, char) => hex ? String.fromCodePoint(Math.min(parseInt(hex, 16) || 0xfffd, 0x10ffff)) : char || '');
    }
    function dataUrl(bytes, type) {
        let value = '';
        for (let i = 0; i < bytes.length; i += 8192) value += String.fromCharCode(...bytes.subarray(i, i + 8192));
        return 'data:' + type + ';base64,' + root.btoa(value);
    }
    function* elements(container) {
        const pending=Array.from(container.children).reverse();
        while(pending.length) {
            const element=pending.pop();yield element;
            const children=element.localName==='template' ? element.content.children : element.children;
            for(let index=children.length-1;index>=0;index--)pending.push(children[index]);
        }
    }

    async function compile(options) {
        const {contents, entryPath, resourceRoot, readResource, signal, previousLinks = {}} = options;
        if (typeof contents !== 'string' || typeof readResource !== 'function') throw new Error('预览内容或资源读取器无效。');
        const libraries = root.WorkspaceLibraries;
        if (!libraries?.html || !libraries.css || !libraries.javascript || !root.DOMParser) throw new Error('预览解析器尚未就绪。');
        const cssParser = libraries.css().language.parser, jsParser = libraries.javascript().language.parser;
        const entry = pathUrl(entryPath), baseRoot = pathUrl(resourceRoot), windows = /^[A-Za-z]:[\\/]/.test(resourceRoot);
        const rootPath = decodeURIComponent(baseRoot.pathname).replace(/\/$/, '');
        const normalize = value => windows ? value.toLowerCase() : value;
        const check = () => { if (signal?.aborted) throw signal.reason || new DOMException('Aborted', 'AbortError'); };
        function local(url) {
            if (url.host !== entry.host || /%2f|%5c/i.test(url.pathname)) return null;
            let path; try { path = decodeURIComponent(url.pathname); } catch (_) { return null; }
            if (path.includes('\0') || (normalize(path) !== normalize(rootPath) && !normalize(path).startsWith(normalize(rootPath) + '/'))) return null;
            return {kind:'local',url,relativePath:path.slice(rootPath.length).replace(/^\//,''),absolutePath:decodedPath(url,windows)};
        }
        if (!local(entry)) throw new Error('预览入口不在资源目录内。');
        function resolve(value, base) {
            const text = value.trim();
            if (!text || text.startsWith('#')) return {kind:'external',href:value};
            let url; try { url = new URL(text, base || undefined); } catch (_) { return null; }
            if (url.protocol !== 'file:') return ['http:','https:','data:','blob:'].includes(url.protocol) ? {kind:'external',href:url.href} : null;
            if (!base || /^[\\/]/.test(text) || /^[a-z][a-z\d+.-]*:/i.test(text)) return null;
            return local(url);
        }
        check();
        const document = new root.DOMParser().parseFromString(contents, 'text/html');
        const htmlElements=Array.from(elements(document));
        let base = entry;
        const baseElement = htmlElements.find(element=>element.localName==='base'&&element.hasAttribute('href'));
        if (baseElement) { const target = resolve(baseElement.getAttribute('href'), base); base = target?.kind === 'local' ? target.url : target?.kind === 'external' ? new URL(target.href || entry.href,entry) : null; }
        htmlElements.filter(element=>element.localName==='base').forEach(node => node.remove());
        const memo = new Map(), links = {}, linked = new Map();
        let resourceCount = 0, resourceBytes = 0;
        async function resource(value, from, type, ancestors = new Set()) {
            check();
            const target = resolve(value, from);
            if (!target || target.kind !== 'local') return target?.href ?? BLOCKED;
            const key = type + ':' + target.url.pathname;
            if (ancestors.has(key) || ancestors.size >= 8) return BLOCKED;
            if (!memo.has(key)) {
                if (resourceCount >= 64) return BLOCKED;
                resourceCount++;
                const next = new Set(ancestors); next.add(key);
                memo.set(key, (async () => {
                    try {
                        let bytes = await readResource(target.relativePath, {signal}); check();
                        if (bytes instanceof ArrayBuffer) bytes = new Uint8Array(bytes);
                        if (!(bytes instanceof Uint8Array)) throw new Error('资源读取器必须返回字节。');
                        resourceBytes += bytes.byteLength;
                        if (bytes.byteLength > 5 * 1024 * 1024 || resourceBytes > 10 * 1024 * 1024) return BLOCKED;
                        if (type === 'css' || type === 'javascript') {
                            const text = new TextDecoder().decode(bytes);
                            const rewritten = await (type === 'css' ? css(text,target.url,next) : javascript(text,target.url,next));
                            return dataUrl(new TextEncoder().encode(rewritten),type === 'css' ? 'text/css' : 'text/javascript');
                        }
                        const ext = target.relativePath.match(/\.[^.\/]+$/)?.[0].toLowerCase();
                        return dataUrl(bytes,MIME[ext] || 'application/octet-stream');
                    } catch (error) { check(); return BLOCKED; }
                })());
            }
            const result = await memo.get(key); return result === BLOCKED ? result : result + target.url.hash;
        }
        async function css(text, from, ancestors) {
            const pending = [];
            cssParser.parse(text).iterate({enter(node) {
                if (node.name === 'CallLiteral') {
                    const syntax = node.node, tag = syntax.getChild('CallTag');
                    if (tag && text.slice(tag.from,tag.to).toLowerCase() === 'url') {
                        const left=syntax.getChild('('),right=syntax.getChild(')');
                        if (left && right) pending.push({from:node.from,to:node.to,value:cssString(text.slice(left.to,right.from)),type:syntax.parent?.name === 'ImportStatement' ? 'css':'binary',call:true});
                        return false;
                    }
                }
                if (node.name === 'StringLiteral' && node.node.parent?.name === 'ImportStatement') pending.push({from:node.from,to:node.to,value:cssString(text.slice(node.from,node.to)),type:'css'});
            }});
            const edits=[];
            for (const item of pending) { const url=await resource(item.value,from,item.type,ancestors); edits.push({...item,text:item.call ? 'url('+JSON.stringify(url)+')':JSON.stringify(url)}); }
            return applyEdits(text,edits);
        }
        async function javascript(text, from, ancestors) {
            const pending=[];
            jsParser.parse(text).iterate({enter(node) {
                if (node.name !== 'String' || !['ImportDeclaration','ExportDeclaration','DynamicImport'].includes(node.node.parent?.name)) return;
                const value=jsString(text.slice(node.from,node.to));
                if (value && /^(?:\.{1,2}\/|\/|[a-z][a-z\d+.-]*:)/i.test(value)) pending.push({from:node.from,to:node.to,value});
            }});
            const edits=[];
            for (const item of pending) edits.push({...item,text:JSON.stringify(await resource(item.value,from,'javascript',ancestors))});
            return applyEdits(text,edits);
        }
        async function srcset(text) {
            const items=[];let index=0;
            while(index<text.length) {
                while(/[\s,]/.test(text.charAt(index))) index++;
                const start=index;while(index<text.length&&!/\s/.test(text[index])) index++;
                const word=text.slice(start,index);if(!word)break;
                let descriptor='';
                if(!word.endsWith(',')){const begin=index;while(index<text.length&&text[index]!==',')index++;descriptor=text.slice(begin,index).trim();}
                items.push((await resource(word.replace(/,+$/,''),base,'binary'))+(descriptor?' '+descriptor:''));
            }
            return items.join(', ');
        }
        for (const element of htmlElements) {
            check();const tag=element.localName;
            for (const attribute of Array.from(element.attributes)) {
                const name=attribute.name,value=attribute.value;let replacement;
                if(name==='style') replacement=(await css('x{'+value+'}',base,new Set())).slice(2,-1);
                else if(name==='href'&&(tag==='a'||tag==='area')) {
                    const target=resolve(value,base);
                    if(target?.kind==='local') {
                        const descriptor={relativePath:target.relativePath,absolutePath:target.absolutePath,search:target.url.search,hash:target.url.hash};
                        const key=JSON.stringify(descriptor);
                        let href=linked.get(key);
                        if(!href) {
                            href=Object.keys(previousLinks).find(id=>/^https:\/\/890-preview-link\.invalid\/[a-zA-Z0-9_-]+$/.test(id)&&JSON.stringify(previousLinks[id])===key) || 'https://890-preview-link.invalid/'+root.crypto.randomUUID();
                            linked.set(key,href);links[href]=descriptor;
                        }
                        replacement=href;
                    } else replacement=target?.href ?? BLOCKED;
                } else if(name==='srcset'&&['img','source'].includes(tag)) replacement=await srcset(value);
                else {
                    let type=null;
                    if(name==='href'&&tag==='link') {
                        const rel=(element.getAttribute('rel')||'').toLowerCase().split(/\s+/),as=(element.getAttribute('as')||'').toLowerCase();
                        if(rel.includes('stylesheet'))type='css';
                        else if(rel.some(x=>['icon','apple-touch-icon'].includes(x)))type='binary';
                        else if(rel.some(x=>['preload','modulepreload'].includes(x)))type=rel.includes('modulepreload')||as==='script'?'javascript':as==='style'?'css':'binary';
                    } else if(name==='src'&&tag==='script')type='javascript';
                    else if(name==='src'&&['img','source','audio','video','track','input'].includes(tag)||name==='poster'&&tag==='video'||['href','xlink:href'].includes(name)&&tag==='image')type='binary';
                    if(type)replacement=await resource(value,base,type);
                }
                if(replacement!==undefined)element.setAttribute(name,replacement);
            }
            if(tag==='style')element.textContent=await css(element.textContent,base,new Set());
            if(tag==='script'&&!element.hasAttribute('src'))element.textContent=await javascript(element.textContent,base,new Set());
        }
        check();
        const doctype=document.doctype ? new root.XMLSerializer().serializeToString(document.doctype)+'\n' : '';
        const output=doctype+document.documentElement.outerHTML;
        if(output.length>5000000)throw new Error('HTML 预览内容超过大小限制。');
        return {contents:output,links,resourceCount,resourceBytes};
    }
    root.ChatHtmlDependencies=Object.freeze({compile});
})(typeof window==='object'?window:globalThis);
