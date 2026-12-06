(function(root){
    'use strict';
    const setting='browser-bookmarks-bar-visibility',signal='890-browser-bookmarks-changed';
    const modes=[['new-tab','仅在新标签页显示'],['always','始终显示'],['never','始终隐藏']];
    function ui(doc){
        const el=(tag,text,cls)=>{const n=doc.createElement(tag);if(text)n.textContent=text;if(cls)n.className=cls;return n;};
        const button=(name,fn)=>{const n=el('button',name);n.type='button';n.addEventListener('click',fn);return n;};
        return {el,button};
    }
    function menuKeys(menu,close,back,openChild){
        menu.tabIndex=-1;
        menu.addEventListener('keydown',event=>{
            const items=[...menu.querySelectorAll('[role="menuitem"]')],current=menu.ownerDocument.activeElement;
            if(event.key==='Tab'){close();return;}
            if(event.key==='Escape'||(event.key==='ArrowLeft'&&back)){
                event.preventDefault();event.stopPropagation();(back||close)();return;
            }
            if(event.key==='ArrowRight' && openChild && current?.getAttribute('aria-haspopup')==='menu'){
                event.preventDefault();openChild(current);return;
            }
            if(!items.length || !['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
            event.preventDefault();
            const index=items.indexOf(current);
            const next=event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowDown'?1:-1)+items.length)%items.length;
            items[next].focus();
        });
    }
    function library(doc,api,owner,active,draw,warn){
        const view=doc.defaultView,identity=owner();
        let entries=[],seq=0,disposed=false;
        const valid=()=>!disposed && active() && identity===owner();
        async function read(){
            if(!valid())return;
            const ticket=++seq;
            try{const result=await api.call('/browser/bookmarks');if(valid() && ticket===seq){entries=result.entries;draw();}}
            catch(e){if(valid() && ticket===seq)warn(e.message);}
        }
        async function write(data){
            if(!valid())throw Error('工作台用户已变化，请重新打开书签。');
            ++seq;
            const result=await api.call('/browser/bookmarks',{method:'POST',body:data});
            if(!valid())return;
            ++seq;entries=result.entries;draw();
            try{view.localStorage.setItem(signal,view.crypto.randomUUID());}catch{}
            view.dispatchEvent(new view.Event(signal));
        }
        const storage=e=>{if(e.key===signal)read();};
        view.addEventListener('storage',storage);view.addEventListener(signal,read);
        return {read,write,valid,get entries(){return entries;},dispose(){disposed=true;seq++;view.removeEventListener('storage',storage);view.removeEventListener(signal,read);}};
    }
    function folderPath(entries,node){
        const parts=[],seen=new Set();
        while(node && !seen.has(node.id)){
            seen.add(node.id);if(node.kind==='folder')parts.unshift(node.title);
            node=entries.find(item=>item.id===node.parent_id);
        }
        return parts.join(' / ');
    }
    function editor(doc,store,action,entry,onClose){
        const {el,button}=ui(doc),pane=el('dialog','','wb-bookmark-editor'),heading=el('h3'),error=el('p');
        const folder=action==='new-folder'||entry.kind==='folder',removing=action==='remove-folder';
        heading.textContent=removing?'移除文件夹':action==='new-folder'?'新建文件夹':folder?'重命名文件夹':'书签';
        pane.setAttribute('aria-label',heading.textContent);error.setAttribute('role','status');pane.append(heading);
        const name=el('input'),select=el('select'),actions=el('div','','wb-bookmark-actions');
        name.type='text';name.maxLength=1024;name.value=entry.title || '';
        function field(label,node){const r=el('label',label);node.setAttribute('aria-label',label);r.append(node);pane.append(r);}
        if(removing)pane.append(el('p','其中的书签和子文件夹将移到上一级。'));
        else{
            field(folder?'文件夹名称':'名称',name);
            if(!folder){
                pane.append(el('small',entry.url));const initial=el('option','全部书签');initial.value='';select.append(initial);
                for(const f of store.entries.filter(n=>n.kind==='folder')){
                    const option=el('option',folderPath(store.entries,f));option.value=f.id;select.append(option);
                }
                select.value=entry.parent_id || '';field('文件夹',select);
            }
        }
        let busy=false;
        const close=()=>{if(pane.open)pane.close();};
        async function submit(remove){
            if(busy || !store.valid())return;
            const title=name.value.trim();
            if(!removing && !remove && !title){error.textContent='请输入名称。';name.focus();return;}
            busy=true;for(const n of actions.children)n.disabled=true;
            const op=remove?'remove':action;
            const data={action:op,...(entry.id?{id:entry.id}:{}),...(['remove','remove-folder'].includes(op)?{}:{title}),
                ...(['save','update'].includes(op)?{parent_id:select.value||null}:{}),...(op==='save'?{url:entry.url}:{})};
            try{await store.write(data);close();}
            catch(e){error.textContent=e.message;}
            finally{busy=false;for(const n of actions.children)n.disabled=false;}
        }
        if(action==='update')actions.append(button('移除书签',()=>submit(true)));
        actions.append(button('取消',close),button(removing?'移除文件夹':'保存',()=>submit(false)));pane.append(error,actions);
        name.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();submit(false);}});
        pane.addEventListener('close',()=>{pane.remove();onClose?.();},{once:true});doc.body.append(pane);pane.showModal();
        if(!removing){name.focus();name.select();}return close;
    }
    function manager(container,{api,owner,onBack,open,viewport,general,autofocus=true}){
        const doc=container.ownerDocument,{el,button}=ui(doc),section=el('section','','wb-bookmarks'),status=el('p');
        section.setAttribute('aria-label','书签管理');status.setAttribute('role','status');
        const search=el('input'),rows=el('div','','wb-bookmark-rows'),crumb=el('div','','wb-bookmark-path');
        search.type='search';search.placeholder='搜索书签';search.setAttribute('aria-label','搜索书签');
        let folder=null,ed=null,closeViewer=null,opening=false,menu=null,disposed=false;
        const store=library(doc,api,owner,()=>!disposed,draw,t=>status.textContent=t);
        function edit(action,entry){ed?.();ed=editor(doc,store,action,entry,()=>{ed=null;});}
        function hideMenu(){menu?.parentElement?.querySelector('[aria-haspopup="menu"]')?.setAttribute('aria-expanded','false');menu?.remove();menu=null;}
        function outside(e){if(menu&&!menu.parentNode?.contains(e.target))hideMenu();}
        function list(id){folder=id;search.value='';draw();crumb.lastElementChild?.focus();}
        async function visit(entry,newTab=false){
            if(opening || !store.valid())return;
            opening=true;status.textContent='';
            try{
                if(general?.())closeViewer=await root.WorkbenchBrowserHistory.openPage({doc,api,viewport,owner,current:store.valid,entry,bookmark:true,newTab,closed:()=>{closeViewer=null;search.focus();}});
                else await open(entry,newTab);
            }catch(e){if(store.valid())status.textContent=e.message;}
            finally{opening=false;}
        }
        function options(trigger,entry){
            hideMenu();menu=el('div','','wb-bookmark-menu');menu.setAttribute('role','menu');
            const ops=entry.kind==='page'?[['打开网页',()=>visit(entry)],['在新标签页打开',()=>visit(entry,true)],['编辑书签',()=>edit('update',entry)],['移除书签',()=>store.write({action:'remove',id:entry.id})]]:
                [['打开文件夹',()=>list(entry.id)],['重命名文件夹',()=>edit('rename-folder',entry)],['移除文件夹',()=>edit('remove-folder',entry)]];
            const close=()=>{hideMenu();trigger.focus();};
            for(const [label,fn] of ops){const item=button(label,async()=>{close();try{await fn();}catch(e){status.textContent=e.message;}});item.setAttribute('role','menuitem');menu.append(item);}
            trigger.parentNode.append(menu);trigger.setAttribute('aria-expanded','true');menuKeys(menu,close);menu.firstChild.focus();
        }
        function draw(){
            hideMenu();rows.replaceChildren();crumb.replaceChildren();
            const entries=store.entries,selected=entries.find(n=>n.id===folder&&n.kind==='folder');
            if(!selected)folder=null;
            crumb.append(button('全部书签',()=>list(null)));
            const parents=[];let node=selected;
            while(node&&!parents.some(p=>p.id===node.id)){parents.unshift(node);node=entries.find(n=>n.id===node.parent_id);}
            for(const p of parents)crumb.append(' / ',button(p.title,()=>list(p.id)));
            const q=search.value.trim().toLocaleLowerCase();
            const matches=entries.filter(n=>q?(n.title+' '+(n.url||'')+' '+folderPath(entries,n)).toLocaleLowerCase().includes(q):n.parent_id===folder);
            for(const n of matches){
                const row=el('div','','wb-bookmark-row'),label=button(n.title,()=>n.kind==='folder'?list(n.id):visit(n));label.title=n.url||folderPath(entries,n);
                label.setAttribute('aria-label',(n.kind==='folder'?'打开文件夹 ':'打开书签 ')+n.title);row.append(label);
                if(n.url)row.append(el('small',q && n.parent_id?folderPath(entries,n)+' · '+n.url:n.url));
                const wrap=el('span','','wb-bookmark-more'),trigger=button('⋯',()=>options(trigger,n));
                trigger.setAttribute('aria-label',n.title+' 的操作');trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');wrap.append(trigger);row.append(wrap);rows.append(row);
            }
            status.textContent=matches.length?'':q?'没有匹配的书签':'此处暂无书签';
        }
        section.append(button('返回浏览器',onBack),el('h2','书签'),search,button('新建文件夹',()=>edit('new-folder',{})),crumb,status,rows);container.append(section);
        search.addEventListener('input',draw);doc.addEventListener('pointerdown',outside);store.read();if(autofocus)search.focus();
        return {dispose(){disposed=true;store.dispose();ed?.();closeViewer?.();hideMenu();doc.removeEventListener('pointerdown',outside);section.remove();}};
    }
    function toolbar({nav,more,menu,api,owner,enabled,page,manage,visit,notify}){
        const doc=nav.ownerDocument,view=doc.defaultView,{el,button}=ui(doc);
        const star=button('☆',bookmark),bar=el('nav','','wb-bookmark-bar'),items=el('div','','wb-bookmark-bar-items');
        const overflow=button('更多书签',()=>popup(overflow,extra));overflow.setAttribute('aria-haspopup','menu');overflow.setAttribute('aria-expanded','false');
        bar.setAttribute('aria-label','书签栏');bar.append(items,overflow);nav.after(bar);nav.insertBefore(star,more);
        star.className='la-browser-nav-button wb-bookmark-star';
        const managerEntry=button('管理书签',()=>{menu.hidden=true;manage();});managerEntry.setAttribute('role','menuitem');menu.append(managerEntry);
        const picker=el('select');picker.setAttribute('aria-label','书签栏显示方式');
        for(const [value,label] of modes){const option=el('option',label);option.value=value;picker.append(option);}
        menu.append(picker);picker.addEventListener('change',()=>{if(!view.AgentSettings?.set({[setting]:picker.value}))sync(true);});
        let store=null,identity='',stamp='',extra=[],ed=null,fly=null,flyAnchor=null,activeLast=false;
        function closeMenu(){flyAnchor?.setAttribute('aria-expanded','false');flyAnchor=null;fly?.remove();fly=null;}
        function choose(n,anchor){if(n.kind==='folder')popup(anchor,store.entries.filter(c=>c.parent_id===n.id));else{closeMenu();visit(n).catch(e=>notify(e.message));}}
        function popup(anchor,list,parents=[],selected=null){
            closeMenu();flyAnchor=anchor;anchor.setAttribute('aria-expanded','true');fly=el('div','','wb-bookmark-menu wb-bookmark-bar-menu');fly.setAttribute('role','menu');
            const close=()=>{closeMenu();anchor.focus();},previous=parents.at(-1);
            const back=previous?()=>popup(anchor,previous.list,parents.slice(0,-1),previous.id):null;
            for(const n of list){
                const b=button(n.title,()=>{if(n.kind==='folder')popup(anchor,store.entries.filter(c=>c.parent_id===n.id),[...parents,{list,id:n.id}]);else{close();visit(n).catch(e=>notify(e.message));}});
                b.setAttribute('role','menuitem');b.dataset.node=n.id;if(n.kind==='folder')b.setAttribute('aria-haspopup','menu');fly.append(b);
            }
            if(!list.length)fly.append(el('small','此处暂无书签'));
            bar.append(fly);const b=anchor.getBoundingClientRect(),r=bar.getBoundingClientRect();fly.style.left=Math.max(0,Math.min(b.left-r.left,r.width-fly.offsetWidth))+'px';
            menuKeys(fly,close,back,item=>item.click());
            ([...fly.querySelectorAll('[role="menuitem"]')].find(item=>item.dataset.node===selected)||fly.querySelector('[role="menuitem"]')||fly).focus({preventScroll:true});
        }
        function outside(e){if(fly&&!bar.contains(e.target))closeMenu();}
        function fit(){
            if(bar.hidden)return;
            const children=[...items.children];for(const b of children)b.hidden=false;
            overflow.hidden=true;extra=[];
            if(children.reduce((w,b)=>w+b.offsetWidth+4,0)<=bar.clientWidth)return;
            overflow.hidden=false;const limit=bar.clientWidth-overflow.offsetWidth-8;let used=0;
            for(const b of children){used+=b.offsetWidth+4;if(used>limit){b.hidden=true;extra.push(store.entries.find(n=>n.id===b.dataset.node));}}
        }
        function draw(){
            if(!store || !enabled())return;
            const data=page(),saved=store.entries.find(n=>n.kind==='page'&&n.url===data.url);
            const label=saved?'编辑书签':'将此网页加入书签';star.textContent=saved?'★':'☆';star.title=label;star.setAttribute('aria-label',label);star.setAttribute('aria-pressed',String(Boolean(saved)));
            star.disabled=!/^https?:\/\//i.test(data.url);closeMenu();items.replaceChildren();
            for(const n of store.entries.filter(e=>e.parent_id===null)){const b=button(n.title,()=>choose(n,b));b.title=n.url||n.title;b.dataset.node=n.id;if(n.kind==='folder'){b.setAttribute('aria-haspopup','menu');b.setAttribute('aria-expanded','false');}items.append(b);}
            fit();
        }
        function bookmark(){
            if(!store?.valid() || star.disabled)return;
            const target=page(),saved=store.entries.find(n=>n.kind==='page'&&n.url===target.url);
            ed?.();ed=editor(doc,store,saved?'update':'save',saved||{title:target.title||target.url,url:target.url},()=>{ed=null;});
        }
        function sync(force=false){
            const on=enabled(),who=owner();
            star.hidden=managerEntry.hidden=picker.hidden=!on;
            if(!on){activeLast=false;bar.hidden=true;stamp='';closeMenu();return;}
            if(!store || who!==identity){
                ed?.();store?.dispose();identity=who;store=library(doc,api,owner,enabled,draw,notify);activeLast=false;force=true;
            }
            if(!activeLast)store.read();activeLast=true;
            const data=page(),mode=view.AgentSettings?.get?.()[setting]||'new-tab';
            picker.value=mode;bar.hidden=mode==='never'||mode==='new-tab' && !['','about:blank','chrome://newtab/','edge://newtab/'].includes(data.url);
            const next=data.url+'\n'+mode;if(force || next!==stamp){stamp=next;draw();}
        }
        const resize=new view.ResizeObserver(fit);resize.observe(bar);doc.addEventListener('pointerdown',outside);
        const rerender=()=>sync(true);view.addEventListener('agent-settings-change',rerender);
        return {sync,destroy(){resize.disconnect();doc.removeEventListener('pointerdown',outside);view.removeEventListener('agent-settings-change',rerender);ed?.();store?.dispose();star.remove();bar.remove();picker.remove();managerEntry.remove();}};
    }
    root.WorkbenchBrowserBookmarks={setting,modes,manager,toolbar};
})(typeof window!=='undefined'?window:globalThis);
