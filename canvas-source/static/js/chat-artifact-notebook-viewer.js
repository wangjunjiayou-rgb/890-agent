(function(root) {
    'use strict';
    const MAX_BYTES=40*1024*1024,MAX_IMAGE_PIXELS=16*1024*1024;
    const HTML_CSP="default-src 'none'; base-uri 'none'; connect-src 'none'; font-src data:; form-action 'none'; frame-src 'none'; img-src data: blob:; media-src data: blob:; object-src 'none'; script-src 'none'; style-src 'unsafe-inline'";
    const NAMESPACES=['codex','codexNotebook','codex_notebook','codex-app'];let nextId=0,libraryPromise=null;
    const object=value=>value!==null && typeof value==='object' && !Array.isArray(value);
    const source=value=>typeof value==='string'?value:Array.isArray(value)&&value.every(item=>typeof item==='string')?value.join(''):null;
    const string=(value,key)=>typeof value?.[key]==='string'?value[key]:null;
    const metadata=value=>object(value)?[...NAMESPACES.map(key=>value[key]).filter(object),value]:[];
    function field(value,keys){for(const record of metadata(value))for(const key of keys){const text=source(record[key]);if(text?.trim())return text;}return null;}
    function summary(value,index){for(const record of metadata(value)){const item=Array.isArray(record.outputSummaries)&&record.outputSummaries[index],text=object(item)?source(item.summaryMarkdown):null;if(text?.trim())return text;}return null;}
    function output(value,index,description) {
        if(value.output_type==='stream'){const text=source(value.text);return text===null?null:{type:'stream',name:string(value,'name')??'stdout',text,summary:description};}
        if(value.output_type==='error')return {type:'error',name:string(value,'ename')??'Error',value:string(value,'evalue')??'',traceback:source(value.traceback)??'',summary:description};
        if(!['display_data','execute_result'].includes(value.output_type)||!object(value.data))return null;
        const data=value.data;
        for(const mime of ['image/png','image/jpeg','image/svg+xml']){const text=source(data[mime]);if(text!==null)return {type:'image',mime,text:mime==='image/svg+xml'?text:text.replace(/\s/g,''),number:index+1};}
        for(const [mime,type] of [['text/html','html'],['text/markdown','markdown']]){const text=source(data[mime]);if(text?.trim())return {type,text};}
        const text=source(data['text/plain']);if(text!==null)return {type:'text',text,summary:description};
        const value_=data['application/json']??data['application/vnd.vega.v5+json'];return value_==null?null:{type:'json',text:JSON.stringify(value_,null,2),summary:description};
    }
    function parse(value) {
        const invalid=()=>{throw new Error('Notebook 格式无效：需要包含有效 cells 数组的 JSON 文件。');};
        if(!object(value)||!Array.isArray(value.cells)||value.metadata!==undefined&&!object(value.metadata))invalid();
        return {title:string(value.metadata,'title'),cells:value.cells.map((cell,index)=>{
            if(!object(cell)||typeof cell.cell_type!=='string'||cell.id!==undefined&&typeof cell.id!=='string'||cell.metadata!==undefined&&!object(cell.metadata)||cell.source!==undefined&&source(cell.source)===null||cell.execution_count!==undefined&&cell.execution_count!==null&&!Number.isInteger(cell.execution_count)||cell.outputs!==undefined&&(!Array.isArray(cell.outputs)||!cell.outputs.every(object)))invalid();
            const type=['code','markdown','raw'].includes(cell.cell_type)?cell.cell_type:'raw';
            return {type,id:cell.id??null,number:index+1,title:field(cell.metadata,['title','cellTitle','cell_title']),source:source(cell.source)??'',
                ...(type==='code'?{description:field(cell.metadata,['codeDescriptionMarkdown','code_description_markdown','descriptionMarkdown','description_markdown','description']),count:cell.execution_count??null,
                    outputs:(cell.outputs??[]).map((item,index)=>output(item,index,summary(cell.metadata,index))).filter(item=>item!==null)}:{})};
        })};
    }
    function format(artifact){const path=String(artifact?.path||''),name=String(artifact?.name||''),extension=value=>/\.[^./\\]+$/.exec(value)?.[0].toLowerCase();const actual=extension(path),label=extension(name);return (actual?actual==='.ipynb':label?label==='.ipynb':artifact?.mime_type==='application/x-ipynb+json')?'ipynb':'';}
    async function readBytes(response,signal) {
        const large=()=>new Error('Notebook 超过 40 MiB，请下载后查看。');
        if(response.ok===false){await response.body?.cancel?.();throw new Error('Notebook 读取失败，请重试。');}
        if(Number(response.headers?.get('Content-Length'))>MAX_BYTES){await response.body?.cancel?.();throw large();}
        if(!response.body?.getReader)throw new Error('当前浏览器无法读取 Notebook，请下载后查看。');
        const reader=response.body.getReader(),chunks=[];let size=0;
        const check=()=>{if(signal?.aborted)throw new DOMException('预览已取消','AbortError');},abort=()=>{reader.cancel().catch(()=>{});};signal?.addEventListener('abort',abort,{once:true});
        try {check();while(true){const {done,value}=await reader.read();check();if(done)break;size+=value.byteLength;if(size>MAX_BYTES){await reader.cancel();throw large();}chunks.push(value);}}
        finally{signal?.removeEventListener('abort',abort);if(signal?.aborted)await reader.cancel().catch(()=>{});reader.releaseLock();}
        const bytes=new Uint8Array(size);let at=0;for(const part of chunks){bytes.set(part,at);at+=part.byteLength;}return bytes;
    }
    function safeLink(value){try{const url=new URL(value);return ['http:','https:','mailto:'].includes(url.protocol)&&!url.username&&!url.password?url.href:null;}catch(_){return null;}}
    function htmlDocument(text,theme='light'){return '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+HTML_CSP+'"><meta name="color-scheme" content="'+(theme==='dark'?'dark':'light')+'"><base target="_blank"><style>html,body{margin:0;background:transparent;color:CanvasText;font:13px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}body{padding:12px}img,svg,canvas,video{max-width:100%;height:auto}table{border-collapse:collapse}th,td{border:1px solid color-mix(in srgb,CanvasText 18%,transparent);padding:4px 6px}</style></head><body>'+text+'</body></html>';}
    function title(cell){const plain=text=>String(text).replace(/<[^>]*>/g,'').replace(/[#*_`~]/g,'').trim(),short=text=>text.length<=80?text:text.slice(0,77).trimEnd()+'…';
        if(cell.title?.trim())return cell.title.trim();if(cell.type==='markdown'){const heading=cell.source.split(/\r?\n/).map(line=>line.trim()).find(line=>/^#{1,6}\s/.test(line));if(heading)return short(plain(heading));}
        if(cell.type==='code'&&cell.description?.trim())return short(plain(cell.description));return ({code:'代码',markdown:'Markdown',raw:'原始文本'}[cell.type])+'单元格 '+cell.number;
    }
    function imageUrl(mime,text){return mime==='image/svg+xml'?'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(text):'data:'+mime+';base64,'+text;}
    function imageDimensions(mime,text){
        if(mime==='image/svg+xml')return null;
        let bytes;try{const raw=atob(text.slice(0,262144));bytes=Uint8Array.from(raw,char=>char.charCodeAt(0));}catch(_){throw new Error('图片输出数据无效。');}
        if(mime==='image/png'&&bytes.length>=24&&bytes[0]===137&&bytes[1]===80&&bytes[2]===78&&bytes[3]===71){const view=new DataView(bytes.buffer);return [view.getUint32(16),view.getUint32(20)];}
        if(mime==='image/jpeg'&&bytes[0]===255&&bytes[1]===216){let at=2;while(at+8<bytes.length){if(bytes[at++]!==255)break;let marker=bytes[at++];while(marker===255)marker=bytes[at++];if(marker===217||marker===218)break;const length=(bytes[at]<<8)|bytes[at+1];if(length<2)break;if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker))return [(bytes[at+5]<<8)|bytes[at+6],(bytes[at+3]<<8)|bytes[at+4]];at+=length;}}
        return null;
    }
    function loadLibraries(){if(!libraryPromise)libraryPromise=Promise.all([import('/static/vendor/notebook/marked/18.1.0/lib/marked.esm.js'),import('/static/vendor/notebook/dompurify/3.4.16/dist/purify.es.mjs')]).then(([marked,purify])=>({marked:marked.marked,createPurifier:purify.default})).catch(error=>{libraryPromise=null;throw error;});return libraryPromise;}
    function permittedImage(value){const match=/^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=\s]*)$/i.exec(value);if(!match)return false;try{const dimensions=imageDimensions(match[1].toLowerCase(),match[2].replace(/\s/g,''));return !dimensions||dimensions.every(value=>value>0)&&dimensions[0]*dimensions[1]<=MAX_IMAGE_PIXELS;}catch(_){return false;}}
    function syntaxTheme(lib){if(!lib?.HighlightStyle||!lib?.syntaxHighlighting||!lib?.tags)return [];const tags=lib.tags,color=name=>'var(--notebook-syntax-'+name+')';return lib.syntaxHighlighting(lib.HighlightStyle.define([
        {tag:tags.comment,color:color('comment'),fontStyle:'italic'},
        {tag:[tags.keyword,tags.operator],color:color('keyword')},
        {tag:[tags.number,tags.bool,tags.null,tags.standard(tags.variableName)],color:color('literal')},
        {tag:[tags.string,tags.regexp],color:color('string')},
        {tag:[tags.variableName,tags.typeName,tags.className],color:color('variable')},
        {tag:[tags.propertyName,tags.attributeName],color:color('attribute')},
        {tag:[tags.tagName,tags.labelName,tags.namespace],color:color('name')},
        {tag:tags.invalid,color:color('error')}
    ]));}
    function create({document:doc=root.document,loadResponse,download,openFolder,notify=()=>{},loadNotebookLibraries=loadLibraries}={}) {
        const make=(tag,cls,text)=>{const node=doc.createElement(tag);node.className=cls||'';if(text!==undefined)node.textContent=text;return node;};
        const action=(label,run,cls='artifact-notebook-action')=>{const node=make('button',cls,label);node.type='button';node.addEventListener('click',run);return node;};
        function icon(node,label,name){node.textContent='';node.title=label;node.setAttribute('aria-label',label);const ns='http://www.w3.org/2000/svg',svg=doc.createElementNS?doc.createElementNS(ns,'svg'):make('svg'),path=doc.createElementNS?doc.createElementNS(ns,'path'):make('path');svg.setAttribute('viewBox','0 0 20 20');svg.setAttribute('aria-hidden','true');svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.5');path.setAttribute('d',{download:'M10 2v10m-4-4 4 4 4-4M3 12v4h14v-4',close:'m5 5 10 10M15 5 5 15',copy:'M7 7h10v10H7zM3 12V3h9',run:'m7 4 9 6-9 6z'}[name]);path.setAttribute('stroke-linecap','round');path.setAttribute('stroke-linejoin','round');svg.append(path);node.append(svg,make('span','artifact-notebook-sr-only',label));}
        const panel=make('aside','artifact-notebook-panel');panel.hidden=true;panel.setAttribute('role','region');const heading=make('h2','artifact-notebook-title');heading.id='artifact-notebook-title-'+(++nextId);panel.setAttribute('aria-labelledby',heading.id);
        const titleButton=action('',()=>toggleMenu()),titleText=make('span','artifact-notebook-title-text');titleButton.className+=' artifact-notebook-title-button';titleButton.append(titleText);titleButton.setAttribute('aria-haspopup','menu');titleButton.setAttribute('aria-expanded','false');heading.append(titleButton);
        const controls=make('div','artifact-notebook-controls'),save=action('',()=>operate(save,download)),closeButton=action('',close);icon(save,'下载','download');icon(closeButton,'关闭 Notebook 预览','close');save.hidden=!download;save.className+=' is-icon';closeButton.className+=' is-icon';controls.append(save,closeButton);
        const head=make('header','artifact-notebook-head');head.append(heading,controls);const status=make('p','artifact-notebook-status'),retry=action('重试',()=>current&&open(current.taskId,current.artifact));status.setAttribute('role','status');retry.hidden=true;
        const scroll=make('div','artifact-notebook-scroll'),cellsHost=make('div','artifact-notebook-cells');scroll.tabIndex=0;scroll.setAttribute('aria-label','Notebook 单元格，只读');scroll.append(cellsHost);panel.append(head,status,retry,scroll);
        const menu=make('div','artifact-notebook-menu'),submenu=make('div','artifact-notebook-menu artifact-notebook-submenu'),openIn=action('打开方式',()=>showSubmenu(true)),folder=action('打开文件夹',()=>{closeMenu(true);void operate(folder,openFolder);});
        menu.hidden=submenu.hidden=true;menu.setAttribute('role','menu');menu.setAttribute('aria-label','文件操作');submenu.setAttribute('role','menu');submenu.setAttribute('aria-label','打开方式');openIn.setAttribute('role','menuitem');openIn.setAttribute('aria-haspopup','menu');openIn.setAttribute('aria-expanded','false');folder.setAttribute('role','menuitem');openIn.className+=' artifact-notebook-submenu-trigger';openIn.hidden=!openFolder;menu.append(openIn);submenu.append(folder);doc.body.append(menu,submenu);(doc.querySelector('.chat-shell')||doc.body).append(panel);
        let disposed=false,current=null,controller=null,revision=0,previousFocus=null,observer=null,hoverTimer=0,batchTimer=0,markup=null,codeHighlight=null;let records=[];const editors=new Set(),frames=new Map(),win=doc.defaultView||root;
        function currentTheme(){const explicit=doc.documentElement?.style?.colorScheme;if(explicit==='light'||explicit==='dark')return explicit;return win.StudioTheme?.get?.()==='dark'?'dark':'light';}
        function syncTheme(){const theme=currentTheme();panel.dataset.theme=theme;for(const [frame,text] of frames)if(frame.isConnected&&frame.dataset.theme!==theme){frame.dataset.theme=theme;frame.srcdoc=htmlDocument(text,theme);}}
        const active=stamp=>!disposed&&!panel.hidden&&revision===stamp;
        const rtl=()=>doc.documentElement?.dir==='rtl'||root.getComputedStyle?.(openIn).direction==='rtl';
        function position(node,anchor,side=false){const rect=anchor.getBoundingClientRect(),box=node.getBoundingClientRect(),win=doc.defaultView||root,width=win.innerWidth||1280,height=win.innerHeight||720,right=rect.right??rect.left+rect.width;let left=side?(rtl()?rect.left-box.width-4:right+4):rect.left;if(side&&left+box.width>width-6)left=rect.left-box.width-4;if(side&&left<6)left=right+4;node.style.left=Math.max(6,Math.min(width-box.width-6,left))+'px';node.style.top=Math.max(6,Math.min(height-box.height-6,side?rect.top:rect.bottom+4))+'px';}
        function closeSubmenu(focus=false){clearTimeout(hoverTimer);hoverTimer=0;submenu.hidden=true;openIn.setAttribute('aria-expanded','false');if(focus)openIn.focus({preventScroll:true});}
        function closeMenu(focus=false){closeSubmenu();menu.hidden=true;titleButton.setAttribute('aria-expanded','false');if(focus)titleButton.focus({preventScroll:true});}
        function toggleMenu(){if(!menu.hidden){closeMenu();return;}menu.hidden=false;titleButton.setAttribute('aria-expanded','true');position(menu,titleButton);if(!openIn.hidden)openIn.focus();}
        function showSubmenu(focus=false){clearTimeout(hoverTimer);hoverTimer=0;if(menu.hidden||openIn.hidden||openIn.disabled)return;submenu.hidden=false;openIn.setAttribute('aria-expanded','true');position(submenu,openIn,true);if(focus&&!folder.disabled)folder.focus();}
        function menuKey(event){if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeMenu(true);}else if(event.key===(rtl()?'ArrowRight':'ArrowLeft')&&submenu.contains(doc.activeElement)){event.preventDefault();event.stopPropagation();closeSubmenu(true);}else if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){event.preventDefault();(!submenu.hidden?folder:openIn).focus();}else if(event.key==='Tab')closeMenu();}
        titleButton.addEventListener('keydown',event=>{if(event.key==='ArrowDown'){event.preventDefault();if(menu.hidden)toggleMenu();else openIn.focus();}});menu.addEventListener('keydown',menuKey);submenu.addEventListener('keydown',menuKey);
        openIn.addEventListener('mouseenter',()=>{clearTimeout(hoverTimer);hoverTimer=setTimeout(()=>showSubmenu(),200);});openIn.addEventListener('mouseleave',()=>{clearTimeout(hoverTimer);hoverTimer=0;});openIn.addEventListener('keydown',event=>{if([rtl()?'ArrowLeft':'ArrowRight','Enter',' '].includes(event.key)){event.preventDefault();event.stopPropagation();showSubmenu(true);}});
        function outside(event){if(!menu.contains(event.target)&&!submenu.contains(event.target)&&!titleButton.contains(event.target))closeMenu();}
        function resize(){if(!menu.hidden)position(menu,titleButton);if(!submenu.hidden)position(submenu,openIn,true);}
        async function operate(button,callback){if(!current||!callback||button.disabled)return;const captured=current,stamp=revision;button.disabled=true;try{await callback(captured.taskId,captured.artifact);}catch(_){if(active(stamp))notify('操作未完成，请重试。');}finally{if(active(stamp))button.disabled=false;}}
        function empty(text){return make('p','artifact-notebook-empty',text);}
        function embeddedImage(output_){const box=make('div','artifact-notebook-image');try{const dimensions=imageDimensions(output_.mime,output_.text);if(dimensions&&(!dimensions.every(value=>Number.isFinite(value)&&value>0)||dimensions[0]*dimensions[1]>MAX_IMAGE_PIXELS))throw new Error('图片输出超过本地 16 Mi 像素预览范围，请下载查看。');
                const image=make('img');image.alt='Notebook 输出 '+output_.number;image.loading='lazy';image.decoding='async';image.referrerPolicy='no-referrer';image.addEventListener('error',()=>{if(box.isConnected)box.replaceChildren(empty('图片输出无法显示，请查看原始文件。'));});image.src=imageUrl(output_.mime,output_.text);box.append(image);
            }catch(error){box.append(empty(error.message));}return box;}
        function sanitizer(libraries){
            const purify=libraries.createPurifier(doc.defaultView||root);let inOutput=false;
            purify.addHook('uponSanitizeAttribute',(node,data)=>{const key=data.attrName.toLowerCase(),value=data.attrValue,tag=node.tagName?.toLowerCase();
                if(['srcset','ping','action','formaction','background','srcdoc','autofocus'].includes(key)){data.keepAttr=false;return;}
                if(key==='href'||key==='xlink:href'){data.keepAttr=value.startsWith('#')||(!inOutput&&tag==='a'&&Boolean(safeLink(value)));}
                if(key==='src'||key==='poster'){data.keepAttr=permittedImage(value)||(inOutput&&/^(?:audio|video|source)$/.test(tag)&&/^data:(?:audio\/(?:mpeg|wav|ogg)|video\/(?:mp4|webm));base64,[A-Za-z0-9+/=\s]*$/i.test(value));}
                if(key==='style'&&!inOutput)data.keepAttr=false;
            });
            return (text,output_=false)=>{inOutput=output_;const fragment=purify.sanitize(text,{RETURN_DOM_FRAGMENT:true,USE_PROFILES:{html:true,svg:output_,svgFilters:output_},
                    ADD_TAGS:output_?['style']:[],ADD_ATTR:['target'],FORBID_TAGS:['script','meta','base','iframe','object','embed','link','form','input','button','textarea','select','animate','set','animateMotion','animateTransform','foreignObject',...(!output_?['style']:[])],FORBID_ATTR:['srcset','ping','autofocus'],SANITIZE_NAMED_PROPS:true});
                for(const link of fragment.querySelectorAll('a')){if(output_)link.removeAttribute('href');link.setAttribute('target','_blank');link.setAttribute('rel','noopener noreferrer nofollow');}
                if(output_){const container=make('div');container.append(fragment);return container.innerHTML;}return fragment;};
        }
        function markdown(text){const node=make('div','artifact-notebook-markdown chat-markdown');node.append(markup.sanitize(markup.marked.parse(text,{async:false,gfm:true})));return node;}
        function code(text,language,record,copy=true){const box=make('div','artifact-notebook-code'),bar=make('div','artifact-notebook-code-head',language==='python'?'Python':language==='json'?'JSON':'Raw'),pre=make('pre','artifact-notebook-code-text',text);box.append(bar,pre);
            if(copy){const copyButton=action('',async()=>{try{await (doc.defaultView?.navigator||root.navigator).clipboard.writeText(text);if(box.isConnected)notify('已复制代码。');}catch(_){if(box.isConnected)notify('复制未完成，请选择文字后复制。');}},'artifact-notebook-copy');icon(copyButton,'复制代码','copy');bar.append(copyButton);}
            const lib=root.WorkspaceLibraries;if(lib?.EditorState&&lib?.EditorView&&lib[language]){Promise.resolve().then(()=>{if(!record.active||!box.isConnected)return;try{codeHighlight??=syntaxTheme(lib);const editor=new lib.EditorView({parent:box,state:lib.EditorState.create({doc:text,extensions:[lib.basicSetup,lib[language](),codeHighlight,lib.EditorState.readOnly.of(true),lib.EditorView.editable.of(false),lib.EditorView.lineWrapping,lib.EditorView.theme({'&':{backgroundColor:'transparent',color:'var(--chat-text)'},'.cm-gutters':{display:'none'},'.cm-scroller':{fontFamily:'ui-monospace,Consolas,monospace',fontSize:'var(--font-code-size,12px)'},'.cm-content':{padding:'10px 12px'},'.cm-activeLine':{backgroundColor:'transparent'}})]})});pre.remove();record.editors.add(editor);editors.add(editor);}catch(_){/* Selectable original text remains if highlighting is unavailable. */}});}return box;}
        function disclosure(label,content,record,key,cls=''){const details=make('details','artifact-notebook-disclosure '+cls),heading=make('summary','',label);details.open=record.disclosures.get(key)===true;details.append(heading,content);details.addEventListener('toggle',()=>record.disclosures.set(key,details.open));return details;}
        function raw(text){return make('pre','artifact-notebook-raw',text);}
        function renderOutput(value,record,index){
            if(value.type==='image')return embeddedImage(value);
            if(value.type==='html'){const box=make('div','artifact-notebook-output-html'),frame=make('iframe','artifact-notebook-html'),html=markup.sanitize(value.text,true);frame.setAttribute('sandbox','');frame.title='Notebook HTML 输出';frame.referrerPolicy='no-referrer';frame.dataset.theme=currentTheme();frame.srcdoc=htmlDocument(html,frame.dataset.theme);frames.set(frame,html);box.append(frame,disclosure('原始输出',raw(value.text),record,'output-'+index));return box;}
            if(value.type==='markdown'){const box=make('div','artifact-notebook-output is-markdown');box.append(markdown(value.text));return box;}
            const box=make('div','artifact-notebook-output'+(value.type==='error'?' is-error':value.summary?' has-summary':''));if(value.type==='error'){const label=value.name+(value.value?': '+value.value:''),text=(value.name+': '+value.value).trim()+(value.traceback.trim()?'\n'+value.traceback:'');box.append(value.summary?markdown(value.summary):make('p','artifact-notebook-error-title',label));if(text.trim())box.append(disclosure('原始输出',raw(text),record,'output-'+index));return box;}
            if(value.summary)box.append(markdown(value.summary),disclosure('原始输出',raw(value.text),record,'output-'+index));else box.append(value.type==='json'?code(value.text,'json',record,false):raw(value.text));return box;
        }
        function mount(record){if(record.active||!record.shell.open)return;record.active=true;record.body.style.minHeight='';const cell=record.cell,body=make('div','artifact-notebook-cell-source');
            if(cell.type==='markdown')body.append(cell.source.trim()?markdown(cell.source):empty('空 Markdown 单元格'));
            else if(cell.type==='raw')body.append(cell.source.trim()?code(cell.source,'text',record):empty('空原始文本单元格'));
            else {if(cell.description?.trim())body.append(markdown(cell.description));if(cell.source.trim()){const source_=code(cell.source,'python',record);body.append(cell.description?.trim()?disclosure('代码',source_,record,'code','is-code'):source_);}else body.append(empty('空代码单元格'));}
            record.body.append(body);if(cell.outputs?.length){const outputs=make('div','artifact-notebook-outputs');for(const [index,value] of cell.outputs.entries())outputs.append(renderOutput(value,record,index));record.body.append(outputs);}}
        function unmount(record,keepHeight=true){if(!record.active)return;if(keepHeight&&(record.body.contains(doc.activeElement)||doc.getSelection?.()?.containsNode?.(record.body,true)))return;const height=record.body.getBoundingClientRect().height;record.active=false;for(const editor of record.editors){editor.destroy();editors.delete(editor);}record.editors.clear();for(const frame of record.body.querySelectorAll('iframe')){frames.delete(frame);frame.removeAttribute?.('srcdoc');}record.body.replaceChildren();record.body.style.minHeight=keepHeight&&record.shell.open?height+'px':'';}
        function addCell(cell,total,stamp){const shell=make('details','artifact-notebook-cell'),heading=make('summary','artifact-notebook-cell-heading'),label=make('div','artifact-notebook-cell-label'),name=make('span','artifact-notebook-cell-title',title(cell)),position_=make('span','artifact-notebook-cell-position','单元格 '+cell.number+' / '+total),right=make('div','artifact-notebook-cell-count');shell.open=true;shell.dataset.cell=String(cell.number);name.title=name.textContent;label.append(make('span','artifact-notebook-cell-chevron'),name,position_);
            if(cell.type==='code'){if(cell.count!==null)right.append(make('span','','运行 '+cell.count));const disabled=make('span','artifact-notebook-run');icon(disabled,'只读预览中不能运行单元格','run');disabled.setAttribute('aria-hidden','true');right.append(disabled);}heading.append(label,right);const body=make('div','artifact-notebook-cell-body');body.style.minHeight='160px';shell.append(heading,body);const record={cell,shell,body,active:false,editors:new Set(),disclosures:new Map()};records.push(record);shell.addEventListener('toggle',()=>{if(!active(stamp))return;if(shell.open)mount(record);else unmount(record,false);});cellsHost.append(shell);if(observer)observer.observe(shell);else mount(record);return record;}
        function release(){clearTimeout(batchTimer);batchTimer=0;closeMenu();observer?.disconnect();observer=null;for(const record of records)unmount(record,false);records=[];for(const editor of editors)editor.destroy();editors.clear();cellsHost.replaceChildren();}
        async function open(taskId,artifact){if(disposed||!format(artifact))return false;controller?.abort();release();controller=new AbortController();const stamp=++revision,signal=controller.signal;if(panel.hidden)previousFocus=doc.activeElement;current={taskId,artifact};titleText.textContent=artifact.name||String(artifact.path||'').split(/[\\/]/).pop()||'Notebook';titleButton.title=artifact.path||titleText.textContent;titleButton.setAttribute('aria-label','文件操作：'+titleText.textContent);save.disabled=false;folder.disabled=artifact.can_open_folder===false;status.hidden=false;status.setAttribute('role','status');status.textContent='正在读取 Notebook…';retry.hidden=true;panel.hidden=false;syncTheme();doc.body.classList.add('artifact-notebook-open');scroll.scrollTop=0;closeButton.focus();
            try{if(Number(artifact.size)>MAX_BYTES)throw new Error('Notebook 超过 40 MiB，请下载后查看。');const response=await loadResponse(taskId,artifact,{signal});if(!active(stamp)){await response.body?.cancel?.();return false;}const bytes=await readBytes(response,signal);if(!active(stamp))return false;
                let notebook;try{notebook=parse(JSON.parse(new TextDecoder().decode(bytes)));}catch(_){throw new Error('Notebook 格式无效：需要包含有效 cells 数组的 JSON 文件。');}if(!active(stamp))return false;
                if(!notebook.cells.length){status.textContent='此 Notebook 不包含单元格。';return true;}const libraries=await loadNotebookLibraries();if(!active(stamp))return false;markup={marked:libraries.marked,sanitize:sanitizer(libraries)};status.hidden=true;
                const Observer=doc.defaultView?.IntersectionObserver||root.IntersectionObserver;if(Observer)observer=new Observer(entries=>{if(!active(stamp))return;for(const entry of entries){const record=records[Number(entry.target.dataset.cell)-1];if(record)(entry.isIntersecting?mount:unmount)(record);}},{root:scroll,rootMargin:'600px'});
                let index=0;function batch(){batchTimer=0;if(!active(stamp))return;const stop=Math.min(index+100,notebook.cells.length);while(index<stop)addCell(notebook.cells[index++],notebook.cells.length,stamp);if(index<notebook.cells.length)batchTimer=setTimeout(batch,0);}batch();if(records[0])mount(records[0]);return true;
            }catch(error){if(active(stamp)){release();status.hidden=false;status.setAttribute('role','alert');status.textContent=/^(Notebook |当前浏览器)/.test(error?.message||'')?error.message:'Notebook 加载失败，请重试或下载后查看。';retry.hidden=false;}return false;}}
        function close(){revision++;controller?.abort();controller=null;release();panel.hidden=true;doc.body.classList.remove('artifact-notebook-open');current=null;if(previousFocus?.isConnected)previousFocus.focus();previousFocus=null;}
        function keydown(event){if(event.key!=='Escape'||panel.hidden||event.defaultPrevented||doc.querySelector('dialog[open]'))return;event.preventDefault();event.stopPropagation();if(!menu.hidden)closeMenu(true);else close();}
        doc.addEventListener('pointerdown',outside);doc.addEventListener('keydown',keydown);root.addEventListener?.('resize',resize);win.addEventListener?.('studio-theme-change',syncTheme);
        return {open,close,dispose(){disposed=true;close();doc.removeEventListener('pointerdown',outside);doc.removeEventListener('keydown',keydown);root.removeEventListener?.('resize',resize);win.removeEventListener?.('studio-theme-change',syncTheme);menu.remove();submenu.remove();panel.remove();}};
    }
    const api={create,format,parse,readBytes,htmlDocument,safeLink,title,imageDimensions,permittedImage,syntaxTheme,MAX_BYTES,MAX_IMAGE_PIXELS,HTML_CSP};if(typeof module!=='undefined'&&module.exports)module.exports=api;root.ChatArtifactNotebookViewer=api;
})(typeof window!=='undefined'?window:globalThis);
