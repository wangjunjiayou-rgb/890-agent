(function(root){
    'use strict';
    function create({key,view,update,files,sides,mainTitle,notify}){
        const doc=root.document,body=doc.body,button=doc.getElementById('floatingChatOptions');
        const header=doc.getElementById('floatingChatHeader');
        const make=(tag,cls)=>Object.assign(doc.createElement(tag),{className:cls});
        const strip=make('nav','workspace-chat-tabs'),menu=make('div','workspace-chat-options');
        strip.setAttribute('role','tablist');strip.setAttribute('aria-label','工作区内容标签');
        menu.setAttribute('role','menu');menu.setAttribute('aria-label','聊天选项');
        menu.id='workspaceChatOptions';button.setAttribute('aria-controls',menu.id);
        strip.hidden=menu.hidden=true;body.append(strip,menu);
        let previousOwner=null,signature='',scheduled=false,awaitingSide=false,observedFileTabs=null,seenChild=null,selectionVersion=0;
        const browser=()=>doc.querySelector('.la-browser-dialog[open]:not(:modal)');
        function entries(){
            const list=[{id:'chat',title:mainTitle()},...files()];
            if(browser())list.push({id:'browser',title:'浏览器',close:()=>root.localAgentBrowser?.close()});
            return [...list,...sides()];
        }
        function put(changes){const state=view();if(state)update(state.full,state.panels || [],changes);}
        function closeMenu(focus=false){
            if(menu.hidden)return;menu.hidden=true;button.setAttribute('aria-expanded','false');
            if(focus && button.getClientRects().length)button.focus({preventScroll:true});
        }
        function focusPane(id){
            requestAnimationFrame(()=>{
                if(view()?.active_chat_tab!==id)return;
                if(id==='chat')doc.getElementById('messageInput')?.focus({preventScroll:true});
                else if(id.startsWith('side:')){
                    const side=sides().find(entry=>entry.id===id)?.side;
                    if(side)doc.querySelector('.chat-side-thread[data-side="'+side+'"] textarea')?.focus({preventScroll:true});
                }
            });
        }
        function openPrimary(){
            if(root.chatSideThread?.isOpen())root.chatSideThread.close();
            put({primary_tab:true,active_chat_tab:'chat',minimized:false,transcript:false});focusPane('chat');
        }
        async function select(id,focusContent=true){
            const entry=entries().find(item=>item.id===id),owner=key(),version=++selectionVersion;if(!entry)return;
            if(!id.startsWith('side:') && root.chatSideThread?.isOpen())root.chatSideThread.close();
            const activated=await entry.activate?.();
            if(activated===false || version!==selectionVersion || owner!==key() || !view()?.primary_tab)return;
            put({active_chat_tab:id});
            if(focusContent)focusPane(id);
        }
        async function remove(id){
            const list=entries(),entry=list.find(item=>item.id===id),owner=key();
            if(!entry || !view()?.primary_tab)return;
            if(id==='chat'){
                const next=list.find(item=>!item.id.startsWith('side:') && item.id!=='chat');
                if(next && view().active_chat_tab==='chat')await next.activate?.();
                if(owner!==key())return;
                put({primary_tab:false,active_chat_tab:null,minimized:false,transcript:false});
                const current=()=>key()===owner && view()?.full===true && !view().primary_tab;
                root.chatClosedWorkspaceTabs?.remember({current,restore(){if(!current())return false;openPrimary();return true;}});
                return;
            }
            // Side-chat dismissal uses the pane's own confirmation and parent validation.
            if(id.startsWith('side:') && !entry.selected)await select(id,false);
            if(owner!==key() || !view()?.primary_tab)return;
            const result=await entry.close?.();
            if(owner!==key() || result===false || entries().some(item=>item.id===id))return;
            if(view()?.active_chat_tab===id)await select('chat');
            sync();
        }
        function run(action){Promise.resolve().then(action).catch(error=>notify(error?.message || '无法打开内容标签。'));}
        function render(){
            scheduled=false;
            if(key()!==previousOwner){previousOwner=key();signature='';awaitingSide=false;seenChild=null;closeMenu();}
            const state=view(),shown=state?.full && state.primary_tab===true && !body.dataset.wbSurface;
            strip.hidden=!shown;
            if(!shown){
                signature='';awaitingSide=false;seenChild=null;delete body.dataset.chatContentActive;delete body.dataset.chatContentSide;
                if(!header.getClientRects().length)closeMenu();return;
            }
            const list=entries(),current=list.find(item=>item.id===state.active_chat_tab);
            if(awaitingSide){
                const child=list.find(item=>item.side && item.selected);
                if(child){awaitingSide=false;if(state.active_chat_tab!==child.id){put({active_chat_tab:child.id});return;}}
            }
            if(seenChild && seenChild===state.active_chat_tab && !current){seenChild=null;put({active_chat_tab:'chat'});return;}
            if(current?.side && !current.selected){
                const selected=list.find(item=>item.side===current.side && item.selected);
                if(selected){put({active_chat_tab:selected.id});return;}
            }
            if(current?.side)seenChild=current.id;
            const active=current || list.find(item=>item.selected && !item.side) || list.find(item=>item.id==='browser') || list[0];
            body.classList.toggle('chat-content-full',active.id!=='chat');
            body.dataset.chatContentActive=active.side?'side':active.id.startsWith('file:')?'file':active.id;
            if(active.side)body.dataset.chatContentSide=active.side;else delete body.dataset.chatContentSide;
            if(active.id==='chat' || active.side)closeMenu();
            const next=JSON.stringify([list.map(item=>[item.id,item.title]),active.id]);
            if(signature===next)return;
            const focused=strip.contains(doc.activeElement)?doc.activeElement.dataset.tab:null;
            signature=next;strip.replaceChildren();
            for(const item of list){
                const group=make('div','workspace-chat-tab'),tab=make('button','workspace-chat-tab-name'),close=make('button','workspace-chat-tab-close');
                tab.type=close.type='button';tab.dataset.tab=item.id;tab.textContent=tab.title=item.title;
                tab.setAttribute('role','tab');tab.setAttribute('aria-selected',String(item.id===active.id));tab.tabIndex=item.id===active.id?0:-1;
                close.textContent='×';close.setAttribute('aria-label','关闭'+item.title);close.tabIndex=-1;
                tab.onclick=()=>run(()=>select(item.id));close.onclick=()=>run(()=>remove(item.id));
                group.append(tab,close);strip.append(group);
            }
            if(focused)[...strip.querySelectorAll('[role=tab]')].find(el=>el.dataset.tab===focused)?.focus({preventScroll:true});
        }
        const fileChanges=new MutationObserver(()=>sync());
        function sync(){
            const fileTabs=doc.querySelector('.pw-file-tabs');
            if(fileTabs!==observedFileTabs){
                fileChanges.disconnect();observedFileTabs=fileTabs;
                if(fileTabs)fileChanges.observe(fileTabs,{childList:true});
            }
            if(!scheduled){scheduled=true;requestAnimationFrame(render);}
        }
        function sideOpened(){if(view()?.full && view().primary_tab){awaitingSide=true;sync();}}
        strip.addEventListener('keydown',event=>{
            const tabs=[...strip.querySelectorAll('[role=tab]')],index=tabs.indexOf(event.target);if(index<0)return;
            if(event.key==='Delete'){event.preventDefault();run(()=>remove(tabs[index].dataset.tab));return;}
            const target={ArrowLeft:(index+tabs.length-1)%tabs.length,ArrowRight:(index+1)%tabs.length,Home:0,End:tabs.length-1}[event.key];
            if(target===undefined)return;event.preventDefault();tabs[target].focus();run(()=>select(tabs[target].dataset.tab,false));
        });
        function showMenu(x,y){
            const state=view(),owner=key();if(!state?.full || !header.getClientRects().length)return;
            const working=body.classList.contains('project-workspace-open') || !!browser();
            const hasContent=!!(files().length || browser()),items=[];
            if(working){
                items.push(['在完整视图中打开',openPrimary]);
                for(const [side,label] of [['left','移至左侧窗格'],['right','移至右侧窗格']]){
                    items.push([label,()=>update(false,state.panels || [],{dock_side:side,minimized:false,primary_tab:false,active_chat_tab:null}),!hasContent]);
                }
            }
            items.push(['最小化编辑器',()=>{if(!view()?.minimized)doc.getElementById('floatingChatMinimize').click();}]);
            menu.replaceChildren();
            for(const [label,action,disabled] of items){
                const option=make('button','workspace-chat-option');option.type='button';option.setAttribute('role','menuitem');
                option.tabIndex=-1;option.textContent=label;option.disabled=!!disabled;
                option.onclick=()=>{closeMenu(true);if(owner===key())action();};menu.append(option);
            }
            menu.hidden=false;button.setAttribute('aria-expanded','true');
            const rect=button.getBoundingClientRect(),width=menu.offsetWidth,height=menu.offsetHeight;
            menu.style.left=Math.max(4,Math.min(x ?? rect.left,doc.documentElement.clientWidth-width-4))+'px';
            menu.style.top=Math.max(4,Math.min(y ?? (rect.bottom+height+4<=innerHeight?rect.bottom+4:rect.top-height-4),innerHeight-height-4))+'px';
            menu.querySelector('button:not(:disabled)')?.focus({preventScroll:true});
        }
        button.onclick=()=>menu.hidden?showMenu():closeMenu(true);
        button.onkeydown=event=>{if(event.key==='ArrowDown'){event.preventDefault();showMenu();}};
        header.addEventListener('contextmenu',event=>{event.preventDefault();showMenu(event.clientX,event.clientY);});
        menu.onkeydown=event=>{
            if(event.key==='Escape' || event.key==='Tab'){if(event.key==='Escape')event.preventDefault();closeMenu(true);return;}
            const enabled=[...menu.querySelectorAll('button:not(:disabled)')],index=enabled.indexOf(doc.activeElement);
            const next={ArrowUp:(index+enabled.length-1)%enabled.length,ArrowDown:(index+1)%enabled.length,Home:0,End:enabled.length-1}[event.key];
            if(next!==undefined){event.preventDefault();enabled[next].focus();}
        };
        doc.addEventListener('pointerdown',event=>{if(!menu.hidden && !menu.contains(event.target) && !button.contains(event.target))closeMenu();},true);
        root.addEventListener('resize',()=>{closeMenu();sync();});
        function openSurface(kind){
            const owner=key();
            requestAnimationFrame(()=>{
                if(owner!==key() || !view()?.full || !view().primary_tab)return;
                const entry=kind==='browser'?(browser() && {id:'browser'}):files().find(item=>item.selected);
                if(entry && view().active_chat_tab!==entry.id)put({active_chat_tab:entry.id});
            });
        }
        return {sync,sideOpened,openSurface};
    }
    root.ChatContentTabs={create};
})(window);
