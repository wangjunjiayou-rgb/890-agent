(function(root) {
    'use strict';
    const MAX_BYTES=1024*1024, MAX_LINES=10000;
    let nextId=0;
    function format(artifact) {
        const extension=String(artifact?.name || artifact?.path || '').match(/\.(csv|md|markdown|txt|json)$/i)?.[1]?.toLowerCase();
        return extension || ({'text/plain':'txt','text/csv':'csv','text/markdown':'md','application/json':'json'}[artifact?.mime_type] || '');
    }
    async function readText(response,signal) {
        const tooLarge=()=>new Error('文件超过 1 MB，请下载后查看。');
        if(Number(response.headers?.get('Content-Length'))>MAX_BYTES) {
            await response.body?.cancel?.();throw tooLarge();
        }
        if(!response.body?.getReader) throw new Error('当前浏览器无法预览此文件，请下载后查看。');
        const reader=response.body.getReader(),chunks=[];
        let size=0;
        const abort=()=>{reader.cancel().catch(()=>{});};
        const check=()=>{if(signal?.aborted) throw new DOMException('预览已取消','AbortError');};
        signal?.addEventListener('abort',abort,{once:true});
        try {
            check();
            while(true) {
                const {done,value}=await reader.read();check();if(done) break;
                size+=value.byteLength;if(size>MAX_BYTES) {await reader.cancel();throw tooLarge();}
                chunks.push(value);
            }
        } finally {signal?.removeEventListener('abort',abort);if(signal?.aborted)await reader.cancel().catch(()=>{});reader.releaseLock();}
        const bytes=new Uint8Array(size);let offset=0;
        for(const chunk of chunks) {bytes.set(chunk,offset);offset+=chunk.byteLength;}
        const encoding=bytes[0]===255&&bytes[1]===254?'utf-16le':bytes[0]===254&&bytes[1]===255?'utf-16be':'utf-8';
        let text;
        try {text=new TextDecoder(encoding,{fatal:true}).decode(bytes).replace(/\r\n?/g,'\n');}
        catch(_) {throw new Error('文件编码无法预览，请下载后查看。');}
        if(text.includes('\0')) throw new Error('文件包含非文本内容，请下载后查看。');
        if(text.split('\n').length>MAX_LINES) throw new Error('文件超过 10000 行，请下载后查看。');
        return text;
    }
    function create({document:doc=root.document,loadResponse,renderMarkdown,download,openFolder,notify=()=>{},container,onClose}) {
        const make=(tag,className,text)=>{const node=doc.createElement(tag);node.className=className;if(text!==undefined)node.textContent=text;return node;};
        const action=(text,run)=>{const node=make('button','chat-workspace-button artifact-text-action',text);node.type='button';node.addEventListener('click',run);return node;};
        const panel=make('aside','artifact-text-panel');panel.hidden=true;panel.setAttribute('role','region');
        const heading=make('h2','artifact-text-title');heading.id='artifact-text-title-'+(++nextId);panel.setAttribute('aria-labelledby',heading.id);
        const head=make('header','artifact-text-head'),meta=make('div','artifact-text-meta'),path=make('div','artifact-text-path');
        meta.append(heading,path);
        const toggle=action('查看源代码',()=>{sourceView=!sourceView;paint();});toggle.hidden=true;
        const save=action('下载',()=>operate(save,download)),folder=action('打开文件夹',()=>operate(folder,openFolder));
        save.hidden=!download;folder.hidden=!openFolder;
        const closeButton=action('×',()=>onClose?onClose():close());closeButton.className+=' artifact-text-close';closeButton.setAttribute('aria-label','关闭文件预览');closeButton.title='关闭文件预览（Esc）';
        const controls=make('div','artifact-text-controls');controls.append(toggle,save,folder,closeButton);head.append(meta,controls);
        const status=make('p','artifact-text-status'),retry=action('重试',()=>current&&open(current.taskId,current.artifact));status.setAttribute('role','status');retry.hidden=true;
        const content=make('div','artifact-text-content');content.tabIndex=0;content.setAttribute('aria-label','文件内容，只读');
        const source=make('div','artifact-text-source'),numbers=make('pre','artifact-text-numbers'),code=make('pre','artifact-text-code'),rendered=make('article','chat-markdown artifact-text-rendered');
        const frame=make('div','artifact-text-body'),mark=make('div','artifact-text-current-line');
        mark.hidden=true;mark.setAttribute('aria-hidden','true');
        numbers.setAttribute('aria-hidden','true');source.append(mark,numbers,code);content.append(source,rendered);frame.append(content);panel.append(head,status,retry,frame);
        (container || doc.querySelector('.chat-shell') || doc.body).append(panel);
        let current=null,previousFocus=null,controller=null,revision=0,disposed=false,text='',sourceView=false,loaded=false;
        const markdown=()=>['md','markdown'].includes(format(current?.artifact)) && typeof renderMarkdown==='function';
        const linePicker=root.ChatFileGoToLine?.mountPicker({host:frame,keyboardOwner:panel,
            visibleView:()=>!panel.hidden && !source.hidden && loaded ? current : null,
            begin(file){
                const scroll=content.scrollTop,previous=mark.hidden?null:Number(mark.dataset.line);
                function highlight(number){
                    mark.hidden=number===null;if(mark.hidden)return;
                    const height=parseFloat(doc.defaultView.getComputedStyle(code).lineHeight);
                    mark.dataset.line=String(number);mark.style.top=(code.offsetTop+(number-1)*height)+'px';mark.style.height=height+'px';
                }
                return {lines:text.split('\n').length,current:()=>file===current,focus:()=>content.focus({preventScroll:true}),
                    jump(number){highlight(number);content.scrollTop+=mark.getBoundingClientRect().top-content.getBoundingClientRect().top+(mark.offsetHeight-content.clientHeight)/2;},
                    restore(){highlight(previous);content.scrollTop=scroll;}};
            }});
        function paint() {
            linePicker?.suspend();mark.hidden=true;
            toggle.hidden=!loaded || !text || !markdown();toggle.textContent=sourceView?'预览':'查看源代码';toggle.setAttribute('aria-pressed',String(sourceView));
            source.hidden=!loaded || !text || (markdown()&&!sourceView);rendered.hidden=!loaded || !text || !markdown() || sourceView;
            if(!source.hidden) {code.textContent=text;numbers.textContent=Array.from({length:text.split('\n').length},(_,index)=>index+1).join('\n');}
            if(!rendered.hidden) renderMarkdown(rendered,text);
        }
        async function operate(button,callback) {
            if(!current || !callback) return;const {taskId,artifact}=current;button.disabled=true;
            try {await callback(taskId,artifact);} catch(error) {notify(error.message || '操作未完成，请重试。');}
            finally {button.disabled=false;}
        }
        async function open(taskId,artifact) {
            if(disposed || !format(artifact)) return false;
            controller?.abort();controller=new AbortController();const request=++revision,signal=controller.signal;
            const valid=()=>!disposed && !panel.hidden && request===revision;
            if(panel.hidden) previousFocus=doc.activeElement;
            current={taskId,artifact};text='';loaded=false;sourceView=false;
            code.textContent=numbers.textContent='';rendered.replaceChildren();content.scrollTop=0;content.scrollLeft=0;
            heading.textContent=artifact.name || String(artifact.path || '').split(/[\\/]/).pop() || '成果文件';heading.title=heading.textContent;
            path.textContent=artifact.path || '只读预览';path.title=artifact.path || '';
            status.hidden=false;status.setAttribute('role','status');status.textContent='正在读取文件…';retry.hidden=true;
            panel.hidden=false;if(!container)doc.body.classList.add('artifact-text-open');paint();closeButton.focus();
            try {
                if(Number(artifact.size)>MAX_BYTES) throw new Error('文件超过 1 MB，请下载后查看。');
                const response=await loadResponse(taskId,artifact,{signal});
                if(!valid()) {await response.body?.cancel?.();return false;}
                const value=await readText(response,signal);if(!valid())return false;
                text=value;loaded=true;status.hidden=Boolean(text);status.textContent=text?'':'文件为空。';paint();return true;
            } catch(error) {
                if(valid()) {status.hidden=false;status.setAttribute('role','alert');status.textContent=error.message || '文件加载失败，请重试。';retry.hidden=false;}
                return false;
            }
        }
        function close() {
            linePicker?.suspend();mark.hidden=true;
            revision++;controller?.abort();controller=null;panel.hidden=true;if(!container)doc.body.classList.remove('artifact-text-open');
            current=null;text='';loaded=false;code.textContent=numbers.textContent='';rendered.replaceChildren();
            if(!container && previousFocus?.isConnected)previousFocus.focus();previousFocus=null;
        }
        function keyboard(event) {
            if(container && !panel.getClientRects().length)return;
            if(event.key==='Escape' && !panel.hidden && !event.defaultPrevented && !doc.querySelector('dialog[open]')) {event.preventDefault();event.stopPropagation();if(onClose)onClose();else close();}
        }
        doc.addEventListener('keydown',keyboard);
        return {open,close,fileLanguageActions:()=>panel.hidden?null:(linePicker?.actions() || []),dispose:()=>{disposed=true;close();doc.removeEventListener('keydown',keyboard);panel.remove();}};
    }
    const api={create,format,readText,MAX_BYTES,MAX_LINES};
    if(typeof module!=='undefined'&&module.exports)module.exports=api;
    root.ChatArtifactTextViewer=api;
})(typeof window!=='undefined'?window:globalThis);
