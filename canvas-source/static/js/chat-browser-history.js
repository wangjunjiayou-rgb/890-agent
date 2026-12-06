(function(root) {
    'use strict';

    async function openPage({doc,api,viewport,owner,current,entry,bookmark=false,newTab=false,closed}){
        const identity=owner();
        if(!viewport || api.status?.capabilities?.browser_history_view!==true)throw Error('当前服务无法打开工作台浏览器。');
        const call=data=>api.call('/browser/history/view',{method:'POST',body:data});
        const action=bookmark?(newTab?'open-bookmark-tab':'open-bookmark'):'open';
        const {id}=await call({action,entry_id:entry.id});
        const retire=()=>{if(identity===owner())call({action:'close',id}).catch(()=>{});};
        if(!current()){retire();return;}
        const pane=doc.createElement('dialog'),body=doc.createElement('div'),status=doc.createElement('p');pane.className='wb-history-view';
        pane.setAttribute('aria-label','工作台浏览器');status.setAttribute('role','status');
        const back=doc.createElement('button');back.type='button';back.textContent=bookmark?'返回书签':'返回浏览历史';back.addEventListener('click',()=>pane.close());
        pane.append(back,body,status);doc.body.append(pane);pane.showModal();
        const snapshot={session_id:id,revision:0,status:'user_control',operation_running:false};
        const screen=viewport.create({body,current:()=>pane.open && current(),snapshot:()=>snapshot,
            notify:text=>{status.textContent=text;},request:async input=>{
                const reply=await call({action:'viewport',id,viewport:input});
                if(reply?.state==='closed' && pane.open)pane.close();
                return reply;
            }});
        const win=doc.defaultView;
        if(api.status?.capabilities?.browser_viewport_screenshot===true && typeof win.ClipboardItem==='function' && typeof win.navigator.clipboard?.write==='function'){
            const capture=doc.createElement('button');capture.type='button';capture.textContent='截取网页画面';
            capture.addEventListener('click',async()=>{
                try {
                    await screen.copyScreenshot();
                    if(pane.open && current())status.textContent='截图已复制到剪贴板。';
                } catch(error) {
                    if(pane.open && current())status.textContent=error.message || '截图失败，请重试。';
                }
            });
            back.after(capture);
        }
        body.querySelector('img').alt='工作台浏览器的网页画面';
        let finished=false;
        const close=()=>{if(finished)return;finished=true;screen.destroy();pane.remove();retire();closed?.();};
        pane.addEventListener('close',close,{once:true});screen.sync();return close;
    }

    function mount(container,{api,owner,revisit,onBack,useGeneral,originalMissing,viewport,autofocus=true}) {
        const doc=container.ownerDocument, view=doc.defaultView, identity=owner();
        let disposed=false, sequence=0, timer, mutating=false, entries=[], truncated=false, cursor=null, openMenu=null;
        const selected=new Set(), opened=new Map();
        const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
        const dateLabel=new Intl.DateTimeFormat(doc.documentElement.lang || undefined,{year:'numeric',month:'short',day:'numeric',timeZone:zone});
        const make=(tag,text,css)=>{const node=doc.createElement(tag);if(text)node.textContent=text;if(css)node.className=css;return node;};
        const button=(text,run,css)=>{const node=make('button',text,css);node.type='button';node.addEventListener('click',run);return node;};
        const page=make('section','','wb-history');page.setAttribute('aria-label','浏览历史');
        const back=button('‹ 浏览器',onBack,'wb-history-back');
        const search=make('input');search.type='search';search.placeholder='搜索浏览历史';search.setAttribute('aria-label',search.placeholder);
        const filter=make('select');filter.setAttribute('aria-label','筛选历史来源');
        for(const [value,label] of [['all','全部'],['agent','Agent'],['other','其他']]){
            const choice=make('option',label);choice.value=value;filter.append(choice);
        }
        const removeSelected=button('移除选定项',()=>remove([...selected]));removeSelected.hidden=true;
        const tools=make('div','','wb-history-tools');tools.append(search,filter,removeSelected);
        if(api.status?.capabilities?.browser_clear_data===true){
            const clear=button('清除浏览数据',()=>view.WorkbenchBrowserClearData.open({api,owner,trigger:clear}));
            tools.append(clear);
        }
        const status=make('p','','wb-history-status');status.setAttribute('role','status');
        const rows=make('div'),more=button('加载更多',()=>load(true));more.hidden=true;
        page.append(back,make('h2','浏览历史'),tools,status,rows,more);container.append(page);

        function closeMenu(restore=false) {
            if(!openMenu)return;
            const {menu,trigger}=openMenu;openMenu=null;menu.remove();trigger.setAttribute('aria-expanded','false');
            if(restore)trigger.focus();
        }
        function outside(event) {
            if(openMenu && !openMenu.menu.contains(event.target) && !openMenu.trigger.contains(event.target))closeMenu();
        }
        let opening=false, closeViewer=null;
        function dispose() {
            if(disposed)return;
            disposed=true;sequence++;view.clearTimeout(timer);closeMenu();closeViewer?.();stopWatching?.();
            doc.removeEventListener('pointerdown',outside);view.removeEventListener('storage',checkOwner);view.removeEventListener('pagehide',dispose);page.remove();
        }
        function checkOwner(){if(identity!==owner())dispose();return !disposed;}
        function syncSelection(){
            removeSelected.hidden=!selected.size;removeSelected.disabled=mutating;
            for(const control of rows.querySelectorAll('input,button'))control.disabled=mutating;
            for(const link of rows.querySelectorAll('a')){
                link.setAttribute('aria-disabled',String(mutating));
                if(mutating)link.tabIndex=-1;else link.removeAttribute('tabindex');
            }
        }
        function message(text){status.textContent=text;status.hidden=!text;}
        async function openGeneral(entry){
            closeViewer=await openPage({doc,api,viewport,owner,current:checkOwner,entry,closed:()=>{closeViewer=null;if(!disposed)search.focus();}});
        }
        async function visit(entry) {
            closeMenu();if(!checkOwner() || mutating || opening || closeViewer)return;
            opening=true;
            try{
                if(useGeneral?.())await openGeneral(entry);
                else{
                    try{await revisit(entry.url,entry.private_destination?entry.id:undefined);}
                    catch(error){
                        if(!originalMissing || !checkOwner() || !await originalMissing())throw error;
                        if(checkOwner())await openGeneral(entry);
                    }
                }
            }
            catch(error){if(checkOwner())message(error.message || '无法打开网页');}
            finally{opening=false;}
        }
        async function remove(ids) {
            closeMenu();if(!checkOwner() || mutating || !ids.length)return;
            mutating=true;sequence++;syncSelection();
            try{
                await api.call('/browser/history/delete',{method:'POST',body:{ids,timezone:zone}});
                if(!checkOwner())return;
                selected.clear();await load(false);
            }catch(error){if(checkOwner())message(error.message || '无法移除所选历史记录');}
            finally{mutating=false;syncSelection();}
        }
        function actions(trigger,entry) {
            if(openMenu?.trigger===trigger){closeMenu(true);return;}closeMenu();if(!checkOwner())return;
            const menu=make('div','','wb-history-menu');menu.setAttribute('role','menu');
            for(const [name,run] of [['打开网页',()=>visit(entry)],['从历史记录中移除',()=>remove([entry.id])]]){
                const item=button(name,run);item.setAttribute('role','menuitem');menu.append(item);
            }
            trigger.parentElement.append(menu);trigger.setAttribute('aria-expanded','true');openMenu={menu,trigger};
            menu.firstElementChild.focus();
            menu.addEventListener('keydown',event=>{
                if(event.key==='Escape'){event.stopPropagation();event.preventDefault();closeMenu(true);}
                if(event.key==='ArrowDown' || event.key==='ArrowUp'){event.preventDefault();(doc.activeElement===menu.firstElementChild?menu.lastElementChild:menu.firstElementChild).focus();}
            });
        }
        function draw() {
            closeMenu();rows.replaceChildren();let day='',group;
            const groupKey=item=>JSON.stringify([item.local_date,item.url,item.title]);
            const totals=new Map(),positions=new Map();
            for(const item of entries){const key=groupKey(item);totals.set(key,(totals.get(key) || 0)+1);}
            for(const item of entries){
                let url;try{url=new URL(item.url);}catch{continue;}
                if(!['http:','https:'].includes(url.protocol) || url.username || url.password)continue;
                if(item.local_date!==day){
                    day=item.local_date;const date=day,section=make('section');
                    const content=make('div');content.id='wb-history-day-'+item.visited_at;
                    const heading=button(dateLabel.format(new Date(item.visited_at)),()=>{
                        content.hidden=!content.hidden;heading.setAttribute('aria-expanded',String(!content.hidden));opened.set(date,!content.hidden);
                    },'wb-history-date');
                    content.hidden=opened.has(day)?!opened.get(day):Boolean(rows.children.length);
                    heading.setAttribute('aria-expanded',String(!content.hidden));heading.setAttribute('aria-controls',content.id);
                    const h=make('h3');h.append(heading);section.append(h,content);rows.append(section);group=content;
                }
                const row=make('div','','wb-history-row'),key=groupKey(item),position=(positions.get(key) || 0)+1;
                positions.set(key,position);
                const title=(item.title || url.hostname)+(totals.get(key)>1?'（地址 '+position+' / '+totals.get(key)+'）':'');
                const check=make('input');check.type='checkbox';check.checked=selected.has(item.id);check.setAttribute('aria-label','选择 '+title);
                check.addEventListener('change',()=>{if(check.checked)selected.add(item.id);else selected.delete(item.id);syncSelection();});
                const icon=make('span','','wb-history-icon');icon.setAttribute('aria-hidden','true');
                if(typeof item.favicon_data_url==='string' && item.favicon_data_url.length<=32768 &&
                    /^data:image\/(?:png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon);base64,[a-z0-9+/]+=*$/i.test(item.favicon_data_url)){
                    const image=make('img');image.alt='';image.addEventListener('error',()=>image.remove(),{once:true});
                    image.src=item.favicon_data_url;icon.append(image);
                }
                const link=make('a','','wb-history-page');link.href=url.href;link.setAttribute('aria-label','打开 '+title);link.title=item.url;
                link.addEventListener('click',event=>{event.preventDefault();void visit(item);});
                link.addEventListener('auxclick',event=>{if(event.button===1){event.preventDefault();void visit(item);}});
                link.append(make('strong',title),make('span',url.hostname));
                if(item.source==='agent')link.append(make('small','Agent'));
                const time=make('time',new Date(item.visited_at).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}));
                const wrap=make('div','','wb-history-action');
                const trigger=button('⋯',()=>actions(trigger,item));trigger.setAttribute('aria-label',title+' 的操作');
                trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');wrap.append(trigger);
                row.append(check,icon,link,time,wrap);group.append(row);
            }
            syncSelection();more.hidden=!truncated;more.disabled=false;
            message(entries.length?'':search.value.trim()?'未找到匹配的网页':filter.value==='all'?'暂无浏览历史':'暂无此来源的访问记录');
        }
        async function load(append) {
            if(!checkOwner())return;
            view.clearTimeout(timer);const ticket=++sequence;
            if(!append){entries=[];cursor=null;selected.clear();closeMenu();rows.replaceChildren();more.hidden=true;syncSelection();}
            else more.disabled=true;
            const query=new URLSearchParams({q:search.value.trim(),source:filter.value,timezone:zone});
            if(append && cursor)query.set('before',cursor);
            else query.set('offset',String(entries.length));
            try {
                const result=await api.call('/browser/history?'+query);
                if(!checkOwner() || ticket!==sequence)return;
                entries.push(...result.entries);truncated=result.truncated===true;cursor=result.next_cursor || null;draw();
            }catch(error){
                if(!checkOwner() || ticket!==sequence)return;
                message(error.message || '无法加载浏览历史');status.append(button('重试',()=>load(append)));more.disabled=false;
            }
        }
        search.addEventListener('input',()=>{sequence++;more.disabled=true;view.clearTimeout(timer);timer=view.setTimeout(()=>load(false),200);});
        filter.addEventListener('change',()=>load(false));
        doc.addEventListener('pointerdown',outside);view.addEventListener('storage',checkOwner);view.addEventListener('pagehide',dispose);
        const stopWatching=view.WorkbenchBrowserClearData?.watch({api,owner,type:'history',reload:()=>load(false)});
        message('正在加载浏览历史…');load(false);if(autofocus)search.focus();
        return {dispose};
    }
    root.WorkbenchBrowserHistory={mount,openPage};
})(typeof window!=='undefined'?window:globalThis);
