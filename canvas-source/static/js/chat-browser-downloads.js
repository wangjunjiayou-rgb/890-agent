(function(root){
    'use strict';

    function mount(container,{api,owner,onBack,autofocus=true}){
        const doc=container.ownerDocument,view=doc.defaultView,identity=owner();
        const groups=new Map(),rows=new Map();
        let disposed=false,request=0,timer,queryTimer,count=100,menu=null,busy=false,readFailed=false;
        const make=(tag,text,cls)=>{const el=doc.createElement(tag);if(text)el.textContent=text;if(cls)el.className=cls;return el;};
        const button=(label,click,cls)=>{const el=make('button',label,cls);el.type='button';el.addEventListener('click',click);return el;};
        const page=make('section','','wb-history wb-downloads');page.setAttribute('aria-label','下载历史');
        const search=make('input');search.type='search';search.placeholder='搜索下载历史';search.setAttribute('aria-label',search.placeholder);search.maxLength=1000;
        const clear=button('清除全部',()=>action('clear'));clear.disabled=true;
        const controls=make('div','','wb-history-tools');controls.append(search,clear);
        const status=make('p','正在加载下载历史…','wb-history-status');status.setAttribute('role','status');
        const feedback=make('p','','wb-download-errors');feedback.hidden=true;feedback.setAttribute('role','status');
        const list=make('div'),more=button('加载更多',()=>{count+=100;void refresh();});more.hidden=true;
        page.append(button('‹ 浏览器',onBack,'wb-history-back'),make('h2','下载历史'),controls,status,feedback,list,more);container.append(page);

        function closeMenu(focus=false){
            if(!menu)return;const old=menu;menu=null;old.panel.remove();old.row.trigger.setAttribute('aria-expanded','false');
            if(focus && old.row.trigger.isConnected)old.row.trigger.focus();
        }
        function outside(event){if(menu && !menu.row.wrap.contains(event.target))closeMenu();}
        function valid(){if(!disposed && owner()!==identity)dispose();return !disposed;}
        function dispose(){
            if(disposed)return;disposed=true;request++;view.clearTimeout(timer);view.clearTimeout(queryTimer);stopWatching?.();
            closeMenu();doc.removeEventListener('pointerdown',outside);view.removeEventListener('storage',valid);
            doc.removeEventListener('visibilitychange',visibility);page.remove();
        }
        function visibility(){if(doc.visibilityState==='hidden')view.clearTimeout(timer);else refresh();}
        function showError(value){feedback.textContent=value;feedback.hidden=!value;}
        function bytes(value){
            const units=['B','KiB','MiB','GiB','TiB'];let i=0;
            while(value>=1024 && i<units.length-1){value/=1024;i++;}
            return value.toLocaleString(undefined,{maximumFractionDigits:i ? 1 : 0})+' '+units[i];
        }
        async function action(name,row){
            if(!valid() || busy)return;
            busy=true;request++;view.clearTimeout(timer);closeMenu(true);readFailed=false;showError('');
            try{
                await api.call('/browser/downloads/action',{method:'POST',body:{action:name,...(row?{id:row.item.id}:{})}});
            }catch(error){if(valid())showError(error.message || '下载操作未完成。');}
            finally{busy=false;if(valid())await refresh();}
        }
        function openMenu(row){
            if(menu?.row===row){closeMenu(true);return;}closeMenu();if(!valid())return;
            const panel=make('div','','wb-history-menu');panel.setAttribute('role','menu');
            const options=[['在文件夹中显示','reveal',row.item.can_reveal],
                ['取消下载','cancel',row.item.can_cancel],['从下载历史中移除','remove',row.item.status!=='progressing']];
            for(const [label,command,enabled] of options){
                if(command==='cancel' && !enabled || command==='remove' && !enabled)continue;
                const option=button(label,()=>action(command,row));option.disabled=!enabled;option.setAttribute('role','menuitem');panel.append(option);
            }
            row.wrap.append(panel);row.trigger.setAttribute('aria-expanded','true');menu={row,panel};
            const items=()=>[...panel.querySelectorAll('button:not(:disabled)')];
            (items()[0] || row.trigger).focus();
            panel.addEventListener('keydown',event=>{
                if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeMenu(true);}
                if(event.key!=='ArrowUp' && event.key!=='ArrowDown')return;
                const choices=items();if(!choices.length)return;
                event.preventDefault();const step=event.key==='ArrowUp'?-1:1;
                choices[(choices.indexOf(doc.activeElement)+step+choices.length)%choices.length].focus();
            });
        }
        function createRow(){
            const row={node:make('div','','wb-history-row'),wrap:make('div','','wb-history-action')};
            row.name=make('strong');row.host=make('span');row.open=button('',()=>action('open',row),'wb-history-page');row.open.append(row.name,row.host);
            row.progress=make('progress','','wb-download-progress');row.progress.setAttribute('aria-label','下载进度');
            row.state=make('span');row.size=make('small');row.time=make('time');
            const details=make('span','','wb-download-state');details.append(row.state,row.size);
            row.trigger=button('⋯',()=>openMenu(row));row.trigger.setAttribute('aria-haspopup','menu');row.trigger.setAttribute('aria-expanded','false');
            row.wrap.append(row.trigger);row.node.append(row.open,row.progress,details,row.time,row.wrap);return row;
        }
        function display(entries,hasMore,canClear){
            const stillVisible=new Set(),usedDays=new Set();let previousGroup=null,previousRow=null;
            for(const item of entries){
                if(stillVisible.has(item.id))continue;stillVisible.add(item.id);
                const date=new Date(item.started_at),day=date.toLocaleDateString();
                let group=groups.get(day);
                if(!group){group=make('details');group.open=usedDays.size===0;group.append(make('summary',day));groups.set(day,group);}
                if(!usedDays.has(day)){
                    const next=previousGroup?previousGroup.nextElementSibling:list.firstElementChild;
                    if(next!==group)list.insertBefore(group,next);
                    usedDays.add(day);previousGroup=group;previousRow=group.firstElementChild;
                }
                let row=rows.get(item.id);
                if(!row){row=createRow();rows.set(item.id,row);}
                const next=previousRow.nextElementSibling;if(next!==row.node)group.insertBefore(row.node,next);previousRow=row.node;
                if(menu?.row===row && (item.status!==row.item.status || item.can_reveal!==row.item.can_reveal || item.can_cancel!==row.item.can_cancel))closeMenu(true);
                row.item=item;row.name.textContent=item.filename;row.open.disabled=!item.can_open;
                row.open.setAttribute('aria-label','打开 '+item.filename);row.trigger.setAttribute('aria-label',item.filename+' 的操作');
                try{row.host.textContent=new URL(item.url).hostname;}catch{row.host.textContent='';}
                row.open.title=item.url || item.filename;row.time.textContent=date.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
                const active=item.status==='progressing',received=Number(item.received_bytes)||0,total=Number(item.total_bytes)||0;
                row.progress.hidden=!active;if(active && total>0){row.progress.max=total;row.progress.value=Math.min(received,total);}else row.progress.removeAttribute('value');
                const states={completed:'已完成',cancelled:'已取消',failed:'下载失败'};
                row.state.textContent=active?(total>0?'下载中 '+Math.floor(Math.min(received,total)*100/total)+'%':'下载中'):
                    item.status==='completed' && ['missing','replaced'].includes(item.file_state)?'文件已移除或替换':states[item.status] || '';
                row.progress.title=received.toLocaleString()+' 字节'+(total>0?' / '+total.toLocaleString()+' 字节':'');
                row.size.hidden=!active;row.size.textContent=active?bytes(received)+(total>0?' / '+bytes(total):''):'';
            }
            for(const [id,row] of rows)if(!stillVisible.has(id)){if(menu?.row===row)closeMenu();row.node.remove();rows.delete(id);}
            for(const [day,group] of groups)if(!usedDays.has(day)){group.remove();groups.delete(day);}
            status.textContent=entries.length?'':search.value.trim()?'未找到匹配的下载':'暂无下载记录';status.hidden=Boolean(entries.length);
            more.hidden=!hasMore;more.disabled=false;clear.disabled=!canClear;
        }
        async function refresh(){
            if(!valid() || busy)return;
            view.clearTimeout(timer);const ticket=++request,entries=[],q=search.value.trim();let cursor=null,hasMore=false,canClear=false;
            try{
                do{
                    const params=cursor?{q,before:cursor}:{q,offset:String(entries.length)};
                    const result=await api.call('/browser/downloads?'+new URLSearchParams(params));
                    if(!valid() || ticket!==request)return;
                    entries.push(...result.entries);cursor=result.next_cursor;
                    hasMore=result.truncated===true && result.entries.length>0;canClear=result.can_clear===true;
                }while(hasMore && entries.length<count);
                if(readFailed){readFailed=false;showError('');}
                display(entries,hasMore,canClear);
            }catch(error){if(valid() && ticket===request){readFailed=true;showError(error.message || '无法加载下载历史。');status.hidden=true;more.disabled=false;}}
            finally{if(valid() && ticket===request && doc.visibilityState!=='hidden')
                timer=view.setTimeout(refresh,entries.some(item=>item.status==='progressing')?750:5000);}
        }
        search.addEventListener('input',()=>{request++;count=100;view.clearTimeout(timer);view.clearTimeout(queryTimer);closeMenu();showError('');queryTimer=view.setTimeout(refresh,200);});
        doc.addEventListener('pointerdown',outside);view.addEventListener('storage',valid);doc.addEventListener('visibilitychange',visibility);
        const stopWatching=view.WorkbenchBrowserClearData?.watch({api,owner,type:'downloads',reload:refresh});
        refresh();if(autofocus)search.focus();return {dispose};
    }
    root.WorkbenchBrowserDownloads={mount};
})(typeof window!=='undefined'?window:globalThis);
