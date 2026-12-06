(function(root){
    'use strict';
    function create(doc, actions){
        const panel=doc.getElementById('chatInfoPanel'), toggle=doc.getElementById('chatInfoToggle');
        const wide=root.matchMedia('(min-width:1700px)');
        let preferred=null, current='', expanded=new Set(), signature='', pending=false, allSources=null, activeMenu=null;
        function control(label, click){
            const button=doc.createElement('button');button.type='button';button.textContent=label;button.title=label;
            button.addEventListener('click',event=>Promise.resolve(click(event)).catch(error=>actions.notify(error.message)));return button;
        }
        function closeMenu(focus=false){
            if(!activeMenu)return;
            const {trigger,menu}=activeMenu;activeMenu=null;menu.remove();trigger.setAttribute('aria-expanded','false');
            if(focus && trigger.isConnected)trigger.focus();
        }
        function choose(trigger,entries){
            if(activeMenu?.trigger===trigger){closeMenu(true);return;}
            closeMenu();const menu=doc.createElement('div');menu.className='chat-info-menu';menu.setAttribute('role','menu');
            for(const [label,run] of entries){
                const item=control(label,()=>{closeMenu();return run();});item.setAttribute('role','menuitem');menu.append(item);
            }
            const bounds=trigger.getBoundingClientRect();doc.body.append(menu);
            const box=menu.getBoundingClientRect();menu.style.left=Math.max(4,Math.min(root.innerWidth-box.width-4,bounds.right-box.width))+'px';
            menu.style.top=(bounds.bottom+box.height+4<=root.innerHeight?bounds.bottom+4:Math.max(4,bounds.top-box.height-4))+'px';
            activeMenu={trigger,menu};trigger.setAttribute('aria-expanded','true');menu.firstElementChild?.focus();
        }
        doc.addEventListener('pointerdown',event=>{if(activeMenu && !activeMenu.menu.contains(event.target) && !activeMenu.trigger.contains(event.target))closeMenu();});
        doc.addEventListener('keydown',event=>{
            if(!activeMenu)return;
            if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeMenu(true);}
            else if(event.key==='Tab')closeMenu();
            else if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){
                const buttons=Array.from(activeMenu.menu.children),index=buttons.indexOf(doc.activeElement);
                event.preventDefault();buttons[event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length]?.focus();
            }
        });
        function row(item,detail=false){
            const button=control(item.label,item.open);button.disabled=Boolean(item.disabled);button.className='chat-info-row';
            if(item.thumb){const image=doc.createElement('img');image.src=item.thumb;image.alt='';button.replaceChildren(image);}
            else button.replaceChildren();
            const label=doc.createElement('span');label.textContent=item.label;button.append(label);
            if(item.menu){button.setAttribute('aria-haspopup','menu');button.setAttribute('aria-expanded','false');}
            if(item.note){
                button.title=item.label+' · '+item.note;
                if(detail){const note=doc.createElement('small');note.textContent=item.note;button.append(note);}
            }
            return button;
        }
        function group(label,items,add){
            const section=doc.createElement('section'),head=doc.createElement('h2');head.textContent=label;head.setAttribute('aria-label',label);section.append(head);
            if(add){const button=control('＋',event=>choose(event.currentTarget,add()));button.setAttribute('aria-label','添加'+label);button.setAttribute('aria-haspopup','menu');button.setAttribute('aria-expanded','false');head.append(button);}
            for(const item of expanded.has(label)?items:items.slice(0,3))section.append(row(item));
            if(label==='来源' && items.some(item=>!item.menu)){
                const more=control('查看全部',()=>{
                    if(!allSources?.isConnected){allSources=doc.createElement('section');allSources.className='chat-info-sources-list';}
                    actions.showSources(allSources);paintSources(items);allSources.focus();
                });more.className='chat-info-all';section.append(more);
            }else if(items.length>3)section.append(control(expanded.has(label)?'收起':'查看全部',()=>{
                if(expanded.has(label))expanded.delete(label);else expanded.add(label);signature='';refresh();
            }));
            panel.append(section);
        }
        function paintSources(items){
            if(!allSources?.isConnected)return;
            allSources.tabIndex=-1;allSources.setAttribute('aria-label','来源');allSources.replaceChildren();
            const heading=doc.createElement('h2');heading.textContent='来源';allSources.append(heading);
            for(const item of items)allSources.append(row(item,true));
        }
        function render(){
            pending=false;
            const chat=actions.getChat(),id=chat?.id || '';
            if(current!==id){current=id;signature='';expanded.clear();allSources=null;closeMenu();}
            toggle.hidden=!id;panel.hidden=!id || !(preferred ?? wide.matches);
            toggle.setAttribute('aria-expanded',String(!panel.hidden));
            if(!id || panel.hidden && !allSources?.isConnected){closeMenu();return;}
            const tasks=actions.tasks(),outputs=new Map(),sources=new Map(),schedules=new Map();
            for(const plan of actions.schedules?.(id) || []){
                const time=new Date(plan.next_run_at).toLocaleString('zh-CN',{timeZone:plan.timezone,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
                schedules.set(plan.id,plan.name+'  下次运行 '+time);
            }
            const addArtifact=(taskId,file,inherited=false)=>{
                if(!taskId || !file.id)return;
                outputs.set(taskId+':'+file.id,{label:file.name || file.path,disabled:inherited || file.can_download===false,open:()=>actions.artifact(taskId,file.id)});
            };
            for(const msg of chat.messages || []){
                if(msg.role==='assistant'){
                    for(const file of msg.local_artifacts || [])addArtifact(msg.local_agent_task_id || msg.fork_origin?.task_id,file,Boolean(msg.fork_origin && !msg.local_agent_task_id));
                    for(const url of Array.isArray(msg.image_urls) && msg.image_urls.length?msg.image_urls:msg.image_url?[msg.image_url]:[])outputs.set(url,{thumb:url,label:'生成的图像',open:()=>actions.image(url)});
                }
                for(const ref of msg.attachments?.length?msg.attachments:msg.skill_context_references || []){
                    if(!ref.url)continue;
                    sources.set(ref.url,{label:ref.name || root.ChatAttachmentGallery.nameOf(ref),thumb:root.ChatAttachmentGallery.isImageRef(ref)?ref.url:null,note:'已附加到聊天',open:()=>actions.attachment(ref)});
                }
                for(const ref of msg.local_attachments || []){
                    if(ref.path)sources.set(ref.path,{label:ref.name || ref.path,note:ref.path,open:()=>actions.localFile(ref,msg)});
                }
                for(const source of msg.sources || []){
                    if(source.id)sources.set('source:'+source.id,{label:source.name || source.label || source.id,note:source.included===true?'已读取原文':'仅使用概览或摘要',open:()=>actions.source(msg,source.id)});
                }
            }
            for(const snapshot of tasks){
                for(const file of snapshot.artifacts || [])addArtifact(snapshot.task.id,file);
                for(const call of snapshot.activity || []){
                    const detail=call.detail;if(call.status!=='completed' || !detail || !call.id)continue;
                    const key=snapshot.task.id+':'+call.id,open=()=>actions.activity(snapshot.task.id,call.id);
                    if(detail.type==='webSearch')sources.set(key,{label:'网页搜索',note:Number.isSafeInteger(detail.source_count)?detail.source_count+' 个网页来源':call.summary,open});
                    if(detail.type==='mcpToolCall' && detail.server && detail.tool)sources.set(key,{label:detail.server+' / '+detail.tool,note:'聊天中使用的工具',open});
                    for(const action of detail.command_actions || []){
                        if(action.type==='read' && action.path)sources.set(key+':'+action.path,{label:action.name || action.path,note:'聊天中读取的文件',open});
                    }
                    for(const change of detail.changes || []){
                        if(change.path)sources.set(key+':'+change.path,{label:change.move_path || change.path,note:'聊天中的文件变更',open});
                    }
                }
                const {automation}=snapshot;
                if(automation?.schedule_id)schedules.set(automation.schedule_id,(automation.name || '定时任务')+'  '+root.LocalAgentManagement.ruleLabel(automation.rule || {}));
            }
            for(const anchor of doc.querySelectorAll('#messages .bubble.assistant a[href]')){
                if(/^https?:$/.test(anchor.protocol) && anchor.origin!==location.origin && !outputs.has(anchor.href)){
                    outputs.set(anchor.href,{label:anchor.textContent.trim() || anchor.host,note:anchor.host,open:()=>anchor.click()});
                }
            }
            const children=root.chatSubagents?.summary,childSummary=children && !children.hidden?children.textContent:'';
            const showEmptySources=!chat.local_project && !chat.managed_worktree_id;
            const sig=JSON.stringify([id,showEmptySources,childSummary,[...schedules],[...outputs],[...sources]]);
            if(sig===signature)return;
            signature=sig;closeMenu();panel.replaceChildren();
            if(schedules.size)group('定时任务',Array.from(schedules,([scheduleId,label])=>({label,open:()=>actions.schedule(scheduleId)})));
            group('输出内容',outputs.size?[...outputs.values()]:[{label:'创建输出内容',menu:true,open:event=>choose(event.currentTarget,actions.createItems())}],actions.createItems);
            if(childSummary)group('子智能体',[{label:childSummary,open:()=>root.chatSubagents.open()}]);
            if(sources.size || showEmptySources)group('来源',sources.size?[...sources.values()]:[{label:'附加文件或连接应用',menu:true,open:event=>choose(event.currentTarget,actions.sourceItems())}],actions.sourceItems);
            paintSources([...sources.values()]);
        }
        function refresh(){if(!pending){pending=true;root.requestAnimationFrame(render);}}
        toggle.addEventListener('click',()=>{preferred=panel.hidden;render();});
        const children=root.chatSubagents?.summary;
        if(children)new MutationObserver(refresh).observe(children,{attributes:true,attributeFilter:['hidden'],childList:true,subtree:true,characterData:true});
        wide.addEventListener('change',refresh);
        return {refresh};
    }
    root.ChatInfoPanel={create};
})(window);
