(function(root){
    'use strict';
    const MIMES=new Set(['image/png','image/jpeg','image/gif','image/webp','image/bmp','image/tiff','image/x-icon','image/vnd.microsoft.icon','image/avif','image/svg+xml']);
    let librariesPromise;
    function loadLibraries(){
        if(!librariesPromise)librariesPromise=Promise.all([import('/static/vendor/notebook/marked/18.1.0/lib/marked.esm.js'),import('/static/vendor/notebook/dompurify/3.4.16/dist/purify.es.mjs')]).then(([marked,purify])=>({marked,createPurifier:purify.default})).catch(error=>{librariesPromise=null;throw error;});
        return librariesPromise;
    }
    function referenceType(value){
        if(typeof value!=='string' || !value || /[\u0000-\u001f\u007f]/.test(value))return 'blocked';
        if(/^https?:\/\//i.test(value)||value.startsWith('//'))return 'remote';
        if(/^data:/i.test(value))return 'data';
        if(/^file:\/\//i.test(value))return 'local';
        if(/^[a-z]:[\\/]/i.test(value)||! /^[a-z][a-z0-9+.-]*:/i.test(value))return 'local';
        return 'blocked';
    }
    const LONG_EXTENSIONS=new Set('7zipx accdb asarpack asciidoc backup backupdb bundle ccproj cdrdao code-workspace config debugin deploy design docbook dockerfile dockerignore editorconfig eslintignore gitattributes gitignore gitkeep gradle graphqls ignore ipynb keychain keynote licensee lockfile markdown markup matlab mkdocs models module msstyle notebook npmignore output packageinfo parquet pickle plistx policy postcssrc prettierignore projectfile python readme review robots schema search series settingsjson shader sqlite sqlite3 storyboard styles system target terraform update vertex webapp webdoc webpackrc widget workspace xcodeproj yarnlock'.split(' '));
    function localFileLink(value){
        if(typeof value!=='string'||!value.trim()||/[\u0000-\u001f\u007f]/.test(value))return false;
        let text=value.trim();try{text=decodeURI(text.replace(/%25/gi,'%2525'));}catch(_){}
        const located=/^(.*?):(\d+)(?::(\d+))?(?:[-–](\d+)(?::(\d+))?)?$/.exec(text)||/^(.*?)#L(\d+)(?:C(\d+))?(?:-L(\d+)(?:C(\d+))?)?$/.exec(text),path=located?located[1]:text;
        if(/^file:/i.test(path)){try{return new URL(path).protocol==='file:';}catch(_){return false;}}
        if(/^[a-z][a-z0-9+.-]*:\/\//i.test(path)||/^www\./i.test(path)||/^(mailto|tel|data|javascript):/i.test(path))return false;
        const absolute=path.startsWith('/')&&!path.startsWith('//')||/^[a-z]:[\\/]/i.test(path)||/^[\\/]{2}[^\\/]+[\\/][^\\/]+/.test(path);
        if(absolute||located||/[\\/]$/.test(path)&&!path.startsWith('//'))return true;
        if(!/(?:^|[\\/])[^\\/]+\.(?!\d+$)[^\\/.]+$/i.test(path))return false;
        const slash=/[\\/]/.test(path),extension=path.split(/[\\/]/).pop().split('.').pop();
        return !!extension && (slash || !(/[a-z]/.test(extension)&&/[A-Z]/.test(extension.slice(1)))&&(extension.length<=4||LONG_EXTENSIONS.has(extension.toLowerCase())));
    }
    function fileReference(reference,label){
        let href=reference.trim();if(!/^file:/i.test(href))try{href=decodeURI(href.replace(/%25/gi,'%2525'));}catch(_){}
        const located=/^(.*?):(\d+)(?::(\d+))?(?:[-–](\d+)(?::(\d+))?)?$/.exec(href)||/^(.*?)#L(\d+)(?:C(\d+))?(?:-L(\d+)(?:C(\d+))?)?$/.exec(href);
        let path=located?located[1]:href;
        if(/^file:/i.test(path)){try{const url=new URL(path);path=(url.host&&url.host!=='localhost'?'//'+url.host:'')+decodeURIComponent(url.pathname);}catch(_){}}
        else try{const split=path.search(/[?#]/);path=split<0?decodeURIComponent(path):decodeURIComponent(path.slice(0,split))+decodeURI(path.slice(split));}catch(_){}
        if(/^\/[a-z]:[\\/]/i.test(path))path=path.slice(1);
        if(/^[a-z]:[\\/]/i.test(path)||/^[\\/]{2}[^\\/]+[\\/][^\\/]+/.test(path))path=path.replaceAll('/','\\');
        const [line,column,endLine,endColumn]=located?located.slice(2).map(v=>v===undefined?undefined:Number.parseInt(v,10)):[],parts=[];
        if(line!==undefined)parts.push(endLine!==undefined&&endLine!==line?'lines '+line+'-'+endLine:'line '+line);
        else if(endLine!==undefined)parts.push('line '+endLine);
        if(column!==undefined||endColumn!==undefined)parts.push(column!==undefined&&endColumn!==undefined&&column!==endColumn?'columns '+column+'-'+endColumn:'column '+(column??endColumn));
        const suffix=parts.length?' ('+parts.join(', ')+')':'',title=path+suffix,base=path.split(/[\\/]/).pop()??path;
        let text=label.trim();
        if(!text||text===href||text===title)text=base+suffix;
        else if(suffix){
            const ticks=text.match(/^`+/)?.[0],candidates=[text];
            if(ticks&&text.endsWith(ticks)&&text.at(-ticks.length-1)!=='`')candidates.push(text.slice(ticks.length,-ticks.length));
            const normalize=value=>value.replaceAll('\\','/').replace(/\/+$/,'').toLowerCase(),target=normalize(path);
            let matching;
            for(const candidate of candidates){
                if(!localFileLink(candidate))continue;
                const match=/^(.*?):\d+(?::\d+)?(?:[-–]\d+(?::\d+)?)?$/.exec(candidate)||/^(.*?)#L\d+(?:C\d+)?(?:-L\d+(?:C\d+)?)?$/.exec(candidate),candidatePath=match?match[1]:candidate,normalized=normalize(candidatePath);
                if(normalized===target||normalized&&target.endsWith('/'+normalized)||target&&normalized.endsWith('/'+target)){matching=candidatePath;break;}
                const name=normalized.split('/').pop(),targetName=target.split('/').pop();if(name&&name===targetName&&(normalized===name||target===targetName)){matching=candidatePath;break;}
            }
            text=matching!==undefined?matching+suffix:text.endsWith(suffix)?text:text+suffix;
        }
        const copy=path+(line===undefined?'':':'+line)+(column===undefined?'':':'+column)+(endLine===undefined||endLine===line&&endColumn===undefined?'':'-'+endLine+(endColumn===undefined?'':':'+endColumn));
        return {path,text,title,copy};
    }
    function imageData(mime,encoded){
        if(!MIMES.has(mime) || typeof encoded!=='string' || !encoded || encoded.length%4!==0 || /[^A-Za-z0-9+/=]/.test(encoded))throw Error('图片数据无效。');
        const padding=encoded.endsWith('==')?2:encoded.endsWith('=')?1:0,firstPadding=encoded.indexOf('=');
        if(firstPadding!==-1 && firstPadding!==encoded.length-padding)throw Error('图片数据无效。');
        const tail='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.indexOf(encoded[encoded.length-padding-1]);
        if(padding && (tail & (padding===2?15:3))!==0)throw Error('图片数据无效。');
        return {url:'data:'+mime+';base64,'+encoded,size:encoded.length/4*3-padding};
    }
    function create({container,readImage,onLink,onLinkInfo,onLinkAction,onLinkMenu,prepareWebsiteLinks,canOpenLink=()=>true,canLinkActions=()=>false,isCurrent=()=>true,loadLibraries:load=loadLibraries}){
        if(!container)throw Error('Markdown 预览容器缺失。');
        const doc=container.ownerDocument,win=doc.defaultView||root;
        let ticket=0,controller=null,disposed=false,current=null,diagrams=null;
        const make=(tag,text)=>{const node=doc.createElement(tag);if(text!==undefined)node.textContent=text;return node;};
        function clear(){ticket++;controller?.abort();controller=null;current=null;diagrams?.dispose();diagrams=null;container.replaceChildren();}
        function active(stamp,context){return !disposed && stamp===ticket && current===context && !controller.signal.aborted && isCurrent(context)!==false;}
        function blockedImage(image,message){image.removeAttribute('src');const label=make('span',message);label.className='file-markdown-image-status';label.setAttribute('role','status');image.replaceWith(label);}
        async function render(content,context){
            if(disposed)return false;
            clear();
            if(typeof content!=='string' || !context || typeof context.source_revision!=='string' || !context.source_revision)throw Error('Markdown 来源版本缺失。');
            const captured=JSON.parse(JSON.stringify(context)),stamp=ticket;
            current=captured;controller=new win.AbortController();const signal=controller.signal;
            const libraries=await load();if(!active(stamp,captured))return false;
            if(!root.ChatFileMathRenderer || !root.ChatFileMermaidRenderer)throw Error('Markdown 图表组件尚未加载，请刷新后重试。');
            const diagram=root.ChatFileMermaidRenderer.preview(),math=root.ChatFileMathRenderer.preview(libraries.marked,content,[diagram.extension]);
            const purify=libraries.createPurifier(win);
            // Capture references inside DOMPurify's inert document. No untrusted
            // resource URL or CSS is ever attached to the live document.
            purify.addHook('uponSanitizeElement',node=>{
                if(node.tagName==='IMG')node.setAttribute('data-file-image',node.getAttribute('src')||'');
                if(node.tagName==='A')node.setAttribute('data-file-link',node.getAttribute('href')||'');
            });
            purify.addHook('uponSanitizeAttribute',(node,data)=>{
                const key=data.attrName.toLowerCase();
                if(key==='data-file-math'){data.keepAttr=node.tagName==='SPAN' && math.owns(data.attrValue);data.forceKeepAttr=data.keepAttr;}
                else if(key==='data-file-diagram'){data.keepAttr=node.tagName==='DIV' && diagram.owns(data.attrValue);data.forceKeepAttr=data.keepAttr;}
                else if(key==='data-file-image'){data.keepAttr=node.tagName==='IMG';data.forceKeepAttr=data.keepAttr;}
                else if(key==='data-file-link'){data.keepAttr=node.tagName==='A';data.forceKeepAttr=data.keepAttr;}
                else if(!['title','alt','colspan','rowspan','align','dir','lang'].includes(key))data.keepAttr=false;
            });
            const fragment=purify.sanitize(math.html,{
                RETURN_DOM_FRAGMENT:true,ALLOWED_TAGS:['p','br','hr','h1','h2','h3','h4','h5','h6','blockquote','ul','ol','li','pre','code','em','strong','del','s','a','img','table','thead','tbody','tfoot','tr','th','td','div','span','sup','sub','details','summary','kbd','samp','var'],
                ALLOWED_ATTR:['title','alt','colspan','rowspan','align','dir','lang','data-file-image','data-file-link','data-file-math','data-file-diagram'],ALLOW_DATA_ATTR:false,SANITIZE_NAMED_PROPS:true
            });
            if(!active(stamp,captured))return false;
            await math.hydrate(fragment,()=>active(stamp,captured));
            if(!active(stamp,captured))return false;
            diagrams=diagram.hydrate(fragment,()=>active(stamp,captured));await diagrams.ready;
            if(!active(stamp,captured))return false;
            const pending=[];let openingLink=false;
            const links=[...fragment.querySelectorAll('a')];
            const website=prepareWebsiteLinks && links.some(link=>referenceType(link.getAttribute('data-file-link')||'')==='remote') ? await prepareWebsiteLinks() : null;
            if(!active(stamp,captured))return false;
            for(const link of links){
                const reference=link.getAttribute('data-file-link')||'';link.removeAttribute('data-file-link');
                const kind=referenceType(reference);
                if(kind==='remote'&&!localFileLink(reference)){
                    try{
                        const url=new URL(reference.startsWith('//')?'https:'+reference:reference);
                        if(!['http:','https:'].includes(url.protocol)||url.username||url.password)continue;
                        link.href=url.href;link.target='_blank';link.rel='noopener noreferrer';
                        if(website)link.addEventListener('click',event=>{
                            if(!event.isTrusted || event.defaultPrevented || event.button!==0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)return;
                            if(website(url.href,()=>win.open(url.href,'_blank','noopener,noreferrer'),()=>active(stamp,captured)))event.preventDefault();
                        });
                    }catch(_){}continue;
                }
                if(typeof onLink!=='function'||!localFileLink(reference)||!canOpenLink(captured))continue;
                const display=fileReference(reference,link.textContent);
                link.href='#';link.setAttribute('role','button');link.title=display.title;link.setAttribute('data-file-reference','true');link.setAttribute('data-markdown-copy-text',display.copy);
                if(!link.querySelector('img')){
                    const label=make('span',display.text);label.className='file-markdown-reference-label';link.className='file-markdown-reference';
                    const svg=root.ChatFileIcons?.getSvg(display.path,/[\\/]$/.test(display.path)?'directory':'file');link.replaceChildren();
                    if(svg){const icon=make('span');icon.className='file-markdown-reference-icon';icon.setAttribute('aria-hidden','true');icon.innerHTML=svg;link.append(icon);}
                    link.append(label);
                }
                let spaceArmed=false,info=null,infoPromise=null,errorLabel=null;
                const current=()=>active(stamp,captured),options=()=>({context:captured,signal,isCurrent:current});
                const actionsAvailable=()=>canLinkActions(captured) && typeof onLinkInfo==='function' && typeof onLinkAction==='function';
                function showError(error){if(current() && error.name!=='AbortError'){errorLabel?.remove();errorLabel=make('span',error.message||'文件链接暂时无法打开。');errorLabel.className='file-markdown-link-status';errorLabel.setAttribute('role','alert');link.after(errorLabel);}}
                async function getInfo({refresh=false,signal:requestSignal}={}){
                    if(!current() || !actionsAvailable())throw new Error('文件操作当前不可用。');
                    if(!refresh && info)return info;if(!refresh && infoPromise)return infoPromise;
                    const read=new win.AbortController(),abort=()=>read.abort();signal.addEventListener('abort',abort,{once:true});requestSignal?.addEventListener('abort',abort,{once:true});if(requestSignal?.aborted)read.abort();
                    const promise=Promise.resolve().then(()=>onLinkInfo(reference,{...options(),signal:read.signal})).then(value=>{if(current()&&!read.signal.aborted)info=value;return value;}).finally(()=>{signal.removeEventListener('abort',abort);requestSignal?.removeEventListener('abort',abort);if(infoPromise===promise)infoPromise=null;});
                    if(!refresh)infoPromise=promise;return promise;
                }
                const prefetch=()=>{if(actionsAvailable())getInfo().catch(()=>{});};
                const primaryModifier=event=>/Mac|iPhone|iPad/.test(win.navigator?.platform||'')?event.metaKey:event.ctrlKey;
                const actionFor=event=>actionsAvailable()?(event.button===1 || primaryModifier(event)?'external-primary':event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey?'download':null):null;
                const activate=async(event,action=actionFor(event),target=null,menuInfo=null)=>{event.preventDefault();if(openingLink||!current())return;openingLink=true;link.setAttribute('aria-busy','true');errorLabel?.remove();errorLabel=null;
                    try{if(action)await onLinkAction(reference,{...options(),action,target,info:menuInfo||info,getInfo});else await onLink(reference,options());}catch(error){showError(error);}finally{openingLink=false;link.removeAttribute('aria-busy');}};
                const menu=event=>{if(!actionsAvailable() || typeof onLinkMenu!=='function')return;event.preventDefault();event.stopPropagation();if(!current()||openingLink)return;spaceArmed=false;
                    Promise.resolve(onLinkMenu(reference,{...options(),origin:link,point:event.type==='contextmenu'?{x:event.clientX,y:event.clientY}:undefined,getInfo,run:(action,target,value)=>activate({preventDefault(){}},action,target,value)})).catch(showError);};
                link.addEventListener('pointerenter',prefetch);link.addEventListener('focus',prefetch);
                link.addEventListener('pointerdown',event=>{if(event.button===2 || actionFor(event))prefetch();});
                link.addEventListener('click',event=>{if(event.detail>0&&doc.getSelection()?.isCollapsed===false){event.preventDefault();return;}activate(event);});
                link.addEventListener('auxclick',event=>{if(event.button!==1)return;event.preventDefault();if(doc.getSelection()?.isCollapsed===false)return;activate(event);});
                link.addEventListener('contextmenu',menu);
                link.addEventListener('keydown',event=>{if(event.key==='ContextMenu'&&!event.altKey&&!event.ctrlKey&&!event.metaKey || event.key==='F10'&&event.shiftKey&&!event.altKey&&!event.ctrlKey&&!event.metaKey){menu(event);return;}if(event.key==='Enter'){activate(event);return;}if(event.key===' '){event.preventDefault();if(!event.repeat)spaceArmed=true;}});
                link.addEventListener('keyup',event=>{if(event.key!==' ')return;const armed=spaceArmed;spaceArmed=false;event.preventDefault();if(armed)activate(event);});
                link.addEventListener('blur',()=>{spaceArmed=false;});
            }
            for(const image of fragment.querySelectorAll('img')){
                const reference=image.getAttribute('data-file-image')||'';image.removeAttribute('data-file-image');image.referrerPolicy='no-referrer';
                const kind=referenceType(reference);
                if(kind==='remote'){
                    let url;try{url=new URL(reference.startsWith('//')?'https:'+reference:reference);if(!['https:','http:'].includes(url.protocol)||url.username||url.password)throw Error();}catch(_){blockedImage(image,'图片地址无效。');continue;}
                    const box=make('span'),button=make('button','加载图片'),label=make('span',image.alt||url.hostname);box.className='file-markdown-image-consent';button.type='button';button.title=url.href;box.append(label,button);image.replaceWith(box);
                    button.addEventListener('click',()=>{if(!active(stamp,captured))return;button.disabled=true;image.src=url.href;box.replaceChildren(image);},{once:true});
                }else if(kind==='data'){
                    const match=/^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/i.exec(reference);
                    try{if(!match)throw Error();image.src=imageData(match[1].toLowerCase(),match[2]).url;}catch(_){blockedImage(image,'不支持此图片数据。');}
                }else if(kind==='local' && typeof readImage==='function'){
                    image.alt=image.alt||'正在加载本地图片';
                    pending.push(Promise.resolve().then(()=>{if(!active(stamp,captured))return;return readImage(reference,{context:captured,signal});}).then(value=>{
                        if(!active(stamp,captured))return;
                        if(!value || value.reference!==reference || value.source_revision!==captured.source_revision)throw Error('图片来源已变化。');
                        const data=imageData(value.mime_type,value.contents_base64);
                        if(!Number.isSafeInteger(value.size)||value.size<0||value.size!==data.size)throw Error('图片数据长度不匹配。');
                        image.src=data.url;
                    }).catch(error=>{if(active(stamp,captured))blockedImage(image,error.message||'本地图片暂时无法读取。');}));
                }else blockedImage(image,'不支持此图片地址。');
            }
            container.replaceChildren(fragment);await Promise.all(pending);return active(stamp,captured);
        }
        function dispose(){if(disposed)return;disposed=true;clear();}
        return {render,clear,dispose};
    }
    const api={create,localFileLink,fileReference,imageData};if(typeof module!=='undefined'&&module.exports)module.exports=api;root.ChatFileMarkdownViewer=api;
})(typeof window!=='undefined'?window:globalThis);
