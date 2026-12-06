(function(root) {
    'use strict';
    const storageKey='890-project-editor-drafts';
    function create({document:doc=root.document,storage=root.sessionStorage,notify=()=>{},contextKey=()=>null}={}) {
        const win=doc.defaultView || root;
        const make=(tag,cls,text)=>{const element=doc.createElement(tag);element.className=cls;if(text!==undefined)element.textContent=text;return element;};
        const dialog=make('dialog','chat-file-draft-recovery');dialog.setAttribute('aria-label','旧版文件草稿');
        const head=make('header','cfdr-head'),title=make('h2','','旧版文件草稿'),dismiss=make('button','cfdr-button','关闭');dismiss.type='button';
        const body=make('div','cfdr-body'),note=make('p','cfdr-note','这些旧草稿未记录账号和项目目录。请先查看或导出，再选择正确的目标文件恢复；原始草稿会保留。');
        const summary=make('p','cfdr-note'),list=make('div','cfdr-list'),preview=make('section','cfdr-preview'),label=make('h3','cfdr-label'),text=make('pre','cfdr-text');
        const copy=make('button','cfdr-button','复制内容');copy.type='button';preview.append(label,text,copy);preview.hidden=true;
        const foot=make('footer','cfdr-foot'),status=make('p','cfdr-status'),download=make('button','cfdr-button','导出完整备份');download.type='button';status.setAttribute('role','status');
        head.append(title,dismiss);body.append(note,summary,list,preview);foot.append(status,download);dialog.append(head,body,foot);doc.body.append(dialog);
        let raw=null,scope=null,selected=null,serial=0,session=0,busy=false,destroyed=false;
        function available(){if(destroyed)return false;try{return storage.getItem(storageKey)!==null;}catch(_){return false;}}
        function controls(){copy.disabled=busy || !selected;download.disabled=busy;}
        function close(){serial++;session++;busy=false;selected=null;raw=null;scope=null;text.textContent='';label.textContent='';list.replaceChildren();preview.hidden=true;status.textContent='';controls();if(dialog.open)dialog.close();}
        function current(ticket=serial){
            if(destroyed || ticket!==serial || !dialog.open)return false;
            try {if(contextKey()===scope && storage.getItem(storageKey)===raw)return true;}catch(_) {}
            close();return false;
        }
        function sync(){if(dialog.open)current();return available();}
        function select(entry,opening){
            if(opening!==session || !current())return;serial++;busy=false;selected=entry;label.textContent='记录标识（未核实）：'+entry.key;text.textContent=entry.content;preview.hidden=false;status.textContent='';controls();
        }
        function open(){
            if(destroyed)return false;
            close();let value;
            try {value=storage.getItem(storageKey);}catch(_){notify('无法读取旧版文件草稿，请保留此页面后重试。');return false;}
            if(value===null)return false;
            raw=value;scope=contextKey();let entries=[],invalid=false;
            try {
                const parsed=JSON.parse(raw);if(!Array.isArray(parsed))throw new Error();
                entries=parsed.flatMap(item=>Array.isArray(item) && typeof item[0]==='string' && item[1] && typeof item[1].content==='string'?[{key:item[0],content:item[1].content}]:[]);
                invalid=entries.length!==parsed.length;
            } catch(_) {invalid=true;}
            summary.textContent=invalid?'部分记录或格式无法读取，仍可导出完整备份。':entries.length?'选择一条记录后查看内容。':'没有可查看的记录，仍可导出完整备份。';
            const opening=session;for(const entry of entries){const button=make('button','cfdr-button cfdr-entry','查看 · '+entry.key);button.type='button';button.onclick=()=>select(entry,opening);list.append(button);}
            controls();dialog.showModal();return true;
        }
        async function copyContent(){
            if(!current() || busy || !selected)return false;
            const ticket=++serial,value=selected.content;busy=true;controls();status.textContent='正在复制…';
            try {
                if(!win.navigator?.clipboard?.writeText)throw new Error('当前浏览器不支持复制，请导出备份。');
                await win.navigator.clipboard.writeText(value);
                if(!current(ticket))return false;status.textContent='内容已复制；请选择正确的目标文件后粘贴。';return true;
            } catch(error){if(current(ticket))status.textContent='复制未完成：'+(error.message || String(error));return false;}
            finally {if(ticket===serial){busy=false;controls();}}
        }
        function exportRaw(){
            if(!current() || busy)return false;
            const ticket=++serial,value=raw;busy=true;controls();status.textContent='正在导出备份…';
            try {
                const url=win.URL.createObjectURL(new win.Blob([value],{type:'application/json;charset=utf-8'})),link=make('a','');
                try {link.href=url;link.download='890-legacy-file-drafts.json';doc.body.append(link);link.click();}
                catch(error){win.URL.revokeObjectURL(url);throw error;}
                finally {link.remove();}
                win.setTimeout(()=>win.URL.revokeObjectURL(url),60000);
                if(!current(ticket))return false;status.textContent='已开始下载备份；原始草稿仍保留。';
                return true;
            } catch(error){if(current(ticket))status.textContent='导出未完成：'+(error.message || String(error));return false;}
            finally {if(ticket===serial){busy=false;controls();}}
        }
        dismiss.onclick=close;copy.onclick=copyContent;download.onclick=exportRaw;
        dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
        function destroy(){if(destroyed)return;close();dialog.remove();destroyed=true;}
        return {available,open,close,sync,destroy};
    }
    const exported={create};if(typeof module!=='undefined' && module.exports)module.exports=exported;root.ChatFileDraftRecovery=exported;
})(typeof window!=='undefined'?window:globalThis);
