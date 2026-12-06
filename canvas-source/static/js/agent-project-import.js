(function(root){
    'use strict';

    function mount(section,{getApi,owner,projectId,ui,isCurrent,openSkills,openChat}){
        const doc=section.ownerDocument;
        const element=(tag,cls='')=>{const n=doc.createElement(tag);n.className=cls;return n;};
        const button=(action,run)=>{const n=element('button','agent-settings-button');n.type='button';n.dataset.importAction=action;n.addEventListener('click',run);return n;};
        const option=(id,label)=>{const n=element('option');n.value=id;n.textContent=label;return n;};
        const field=(parent,control)=>{
            const row=element('div','agent-settings-row'),label=element('span','agent-settings-row-title');
            row.append(label,control);parent.append(row);return label;
        };
        const card=element('div','agent-settings-card');
        const project=element('select','agent-settings-select'),provider=element('select','agent-settings-select');
        const projectLabel=field(card,project),providerLabel=field(card,provider);
        provider.append(option('claude-code','Claude Code'),option('claude-cowork','Claude Cowork'),option('cursor','Cursor'));
        const title=element('h3'),status=element('p','agent-settings-note'),list=element('div'),actions=element('div','agent-settings-inline-actions');
        const unavailable=element('p','agent-settings-note'),historyTitle=element('h3'),historyList=element('div');
        status.setAttribute('role','status');
        section.append(card,title,status,unavailable,list,actions,historyTitle,historyList);
        let projects=[],items=[],history=[],availability={},selected=new Set(),phase='projects',message=null,unconfirmed=null,generation=0;
        let openingOwner=owner(),openingProject=projectId();
        function connected(){
            return isCurrent() && openingOwner===owner() && openingProject===projectId();
        }
        function supported(item){return ['AGENTS_MD','SKILLS','COMMANDS'].includes(item.kind);}
        function describe(item){
            const copy=element('div','agent-settings-copy'),path=element('span','agent-settings-row-title'),kind=element('p');
            if(item.target_root)path.textContent=item.target_root+'\\AGENTS.md';
            else path.textContent=item.kind==='AGENTS_MD'?(item.relative_dir==='.'?'AGENTS.md':item.relative_dir+'/AGENTS.md'):item.relative_dir;
            const labels={AGENTS_MD:ui('项目说明','Project instructions'),SKILLS:ui('技能','Skill'),COMMANDS:ui('项目命令 → 技能','Project command → skill')};
            kind.textContent=labels[item.kind];
            copy.append(path,kind);return copy;
        }
        function current(ticket){return generation===ticket && connected();}
        const route=()=>'/projects/'+encodeURIComponent(project.value)+'/agent-import/'+provider.value;
        const retry=button('retry',()=>{if(phase==='project-error' || phase==='no-projects')loadProjects();else inspect();});
        const review=button('review',()=>{if(selected.size && connected()){phase='confirm';paint();cancel.focus();}});
        const cancel=button('cancel',()=>{phase='ready';paint();review.focus();});
        const confirm=button('confirm',commit);
        actions.append(retry,review,cancel,confirm);

        function paint(){
            const savedFocus=doc.activeElement;
            const focusedItem=list.contains(savedFocus)?savedFocus.dataset.importItem:null;
            projectLabel.textContent=ui('项目','Project');providerLabel.textContent=ui('来源','Source');
            project.setAttribute('aria-label',projectLabel.textContent);provider.setAttribute('aria-label',providerLabel.textContent);
            const placeholder=project.options[0];if(placeholder)placeholder.textContent=ui('选择项目','Select a project');
            title.textContent=ui('从其他 AI 应用导入','Import from other AI apps');
            retry.textContent=['project-error','read-error'].includes(phase)?ui('重试','Retry'):ui('再次检查','Check again');
            review.textContent=ui('导入','Import');cancel.textContent=ui('取消','Cancel');confirm.textContent=ui('确认导入','Confirm import');
            project.disabled=phase==='projects' || !projects.length;
            provider.disabled=!project.value;
            root.StudioSelect?.enhance(project)?.refresh();root.StudioSelect?.enhance(provider)?.refresh();
            retry.hidden=!['ready','read-error','project-error','no-projects'].includes(phase);
            review.hidden=phase!=='ready' || !items.length;review.disabled=!selected.size;
            cancel.hidden=confirm.hidden=phase!=='confirm';
            const messages={
                projects:ui('正在读取项目…','Loading projects…'),
                'project-error':ui('无法读取项目列表。','Couldn’t load the project list.'),
                'no-projects':ui('请先在工作台侧栏添加项目，再回来检查。','Add a project in the workbench sidebar, then check again.'),
                choose:ui('选择项目后检查可导入的内容。','Select a project to check for items to import.'),
                loading:ui('正在检查可导入的内容…','Checking for items to import…'),
                'read-error':ui('无法读取可导入的内容和导入历史。','Couldn’t load available items and import history.'),
                confirm:ui('确认将所选内容导入此项目中的下列位置。','Confirm that you want to import the selected items to the following locations in this project.'),
                writing:ui('正在导入…','Importing…'),
                ready:items.length?ui('选择要导入的项目说明、技能或命令。','Select the project instructions, skills or commands to import.'):ui('未找到可导入的内容。','No importable items found.'),
            };
            status.textContent=(message?ui(...message)+' ':'')+messages[phase];
            const warnings=[];
            if(availability.source)warnings.push(ui('无法读取技能源目录。','The source skills folder could not be read.'));
            if(availability.commands)warnings.push(ui('无法读取项目命令目录。','The project commands folder could not be read.'));
            if(availability.target)warnings.push(ui('无法使用项目中的 .agents/skills 目标目录。','The project’s .agents/skills destination folder is unavailable.'));
            if(availability.count)warnings.push(ui('有 '+availability.count+' 项无法读取。',availability.count+(availability.count===1?' item could':' items could')+' not be read.'));
            unavailable.textContent=warnings.join(' ');
            unavailable.hidden=!warnings.length || !['ready','confirm','writing'].includes(phase);
            list.replaceChildren();
            for(const item of items){
                if((phase==='confirm' || phase==='writing') && !selected.has(item.id))continue;
                const line=element('label','agent-settings-row');line.append(describe(item));
                if(phase==='ready'){
                    const checkbox=element('input');checkbox.type='checkbox';checkbox.checked=selected.has(item.id);
                    checkbox.dataset.importItem=item.id;
                    checkbox.addEventListener('change',()=>{
                        if(!connected())return;
                        if(checkbox.checked)selected.add(item.id);else selected.delete(item.id);
                        review.disabled=!selected.size;
                    });
                    line.append(checkbox);
                }
                list.append(line);
            }
            if(focusedItem){
                const restored=[...list.querySelectorAll('input')].find(input=>input.dataset.importItem===focusedItem);
                restored?.focus({preventScroll:true});
            }
            historyTitle.hidden=historyList.hidden=!['ready','confirm','writing'].includes(phase);
            historyTitle.textContent=ui('导入历史','Import history');
            historyList.replaceChildren();
            if(!history.length){historyList.textContent=ui('未记录结果','No results recorded');return;}
            const format=new Intl.DateTimeFormat(ui('zh-CN','en'),{dateStyle:'medium',timeStyle:'short'});
            for(const entry of history){
                const line=element('div','agent-settings-row'),time=element('time');
                time.dateTime=new Date(entry.completed_at_ms).toISOString();
                time.textContent=format.format(entry.completed_at_ms);line.append(describe(entry),time);historyList.append(line);
                if(openSkills && (entry.kind==='SKILLS' || entry.kind==='COMMANDS')){
                    const selectedProject=projects.find(item=>item.id===project.value),ticket=generation;
                    if(!selectedProject)continue;
                    const name=entry.relative_dir.split('/').pop();
                    const open=button('open-skills',()=>{if(current(ticket))openSkills({ownerId:openingOwner,project:selectedProject,search:name},()=>current(ticket));});
                    open.textContent=ui('在技能中打开','Open in Skills');
                    open.setAttribute('aria-label',ui('在技能中打开 '+name,'Open '+name+' in Skills'));
                    line.append(open);
                }
            }
        }

        async function loadProjects(){
            const ticket=++generation;phase='projects';items=[];history=[];selected.clear();message=null;unconfirmed=null;paint();
            try{
                const data=await getApi().call('/projects');
                if(!current(ticket))return;
                projects=data.projects;
                project.replaceChildren(option('',''),...projects.map(p=>{
                    const node=option(p.id,p.name || p.path);node.title=p.path || '';return node;
                }));
                if(projects.some(p=>p.id===openingProject))project.value=openingProject;
                if(project.value){await inspect();return;}
                phase=projects.length?'choose':'no-projects';
            }catch(_){if(!current(ticket))return;phase='project-error';}
            paint();
        }
        async function inspect(feedback=null){
            const ticket=++generation;items=[];history=[];selected.clear();message=feedback;
            if(unconfirmed && unconfirmed.route!==route())unconfirmed=null;
            if(!project.value){phase='choose';paint();return;}
            if(!connected())return;
            phase='loading';paint();
            try{
                const data=await getApi().call(route());
                if(!current(ticket))return;
                items=data.items.filter(supported);history=data.history.filter(supported);
                availability={source:data.unavailable_source===true,commands:data.unavailable_command_source===true,target:data.unavailable_target===true,
                    count:Number.isInteger(data.unavailable_count) && data.unavailable_count>0?data.unavailable_count:0};
                phase='ready';
                if(unconfirmed){
                    const recorded=new Set(history.map(entry=>entry.id));
                    const count=unconfirmed.ids.filter(id=>recorded.has(id)).length,total=unconfirmed.ids.length;
                    message=[unconfirmed.reason[0]+' 导入历史已记录所选 '+total+' 项中的 '+count+' 项。',
                        unconfirmed.reason[1]+' Import history confirms '+count+' of '+total+' selected items.'];
                    unconfirmed=null;
                }
            }catch(_){if(!current(ticket))return;phase='read-error';}
            paint();
        }
        async function commit(){
            if(phase!=='confirm' || !selected.size || !connected())return;
            const ticket=++generation,ids=[...selected],destination=route();phase='writing';message=null;paint();
            let feedback;
            try{
                const data=await getApi().call(destination,{method:'POST',body:{item_ids:ids},refreshToken:false});
                if(!current(ticket))return;
                feedback=[ '已导入 '+data.imported.length+' 项，跳过 '+data.skipped.length+' 项。',
                           'Imported '+data.imported.length+'. Skipped '+data.skipped.length+'.' ];
                if(data.imported.length+data.skipped.length<ids.length)unconfirmed={ids,route:destination,reason:feedback};
            }catch(error){
                if(!current(ticket))return;
                feedback=error.status===409?
                    ['来源或目标已更改。请检查剩余内容。','The source or destination changed. Review the remaining items.']:
                    ['未收到完整的导入结果。','The import request did not return a complete result.'];
                unconfirmed={ids,route:destination,reason:feedback};
            }
            await inspect(feedback);
        }
        project.addEventListener('change',()=>inspect());
        provider.addEventListener('change',()=>inspect());
        const sync=mountImportSync(section,{getApi,owner,ui,isCurrent});
        const chats=mountChatHistory(section,{getApi,owner,ui,isCurrent,openChat});
        const chatSources=mountChatSources(section,{getApi,owner,projectId,ui,isCurrent,refreshHistory:()=>{chats.load();sync.load();}});
        section.refreshSettingsLanguage=()=>{paint();chats.paint();chatSources.paint();sync.paint();};
        section.refreshImportContext=()=>{
            if(openingOwner===owner() && openingProject===projectId())return;
            openingOwner=owner();openingProject=projectId();projects=[];project.replaceChildren();loadProjects();chats.load();chatSources.load();sync.refreshContext();
        };
        loadProjects();
    }

    function mountImportSync(section,{getApi,owner,ui,isCurrent}){
        const doc=section.ownerDocument,group=doc.createElement('section');
        group.hidden=true;group.dataset.importSync='';section.append(group);
        const node=(tag,cls='')=>{const n=doc.createElement(tag);n.className=cls;return n;};
        const button=(id,run,cls='agent-settings-button')=>{const n=node('button',cls);n.type='button';n.dataset.importSync=id;n.addEventListener('click',run);return n;};
        const endpoint='/agent-import/chats/sync';
        const kinds=['SESSIONS','AGENTS_MD','CONFIG','SKILLS','PLUGINS','MCP_SERVER_CONFIG','SUBAGENTS','HOOKS','COMMANDS','MEMORY'];
        const card=node('div','agent-settings-card'),enabledRow=node('div','agent-settings-row'),enabledCopy=node('div','agent-settings-copy');
        const enabledTitle=node('span','agent-settings-row-title'),description=node('p');enabledCopy.append(enabledTitle,description);
        const toggle=button('enabled',()=>save({enabled:!value.enabled}),'agent-settings-switch');toggle.setAttribute('role','switch');
        enabledRow.append(enabledCopy,toggle);
        const contentRow=node('div','agent-settings-row'),contentCopy=node('div','agent-settings-copy'),contentTitle=node('span','agent-settings-row-title'),summary=node('p');
        const customize=button('customize',open);contentCopy.append(contentTitle,summary);contentRow.append(contentCopy,customize);card.append(enabledRow,contentRow);
        const status=node('p','agent-settings-note'),error=node('p','agent-settings-note'),retry=button('retry',()=>load());
        status.setAttribute('role','status');error.setAttribute('role','alert');
        const dialog=node('dialog','agent-window-close'),heading=node('h3'),scope=node('p','agent-settings-note'),choices=node('div');
        dialog.setAttribute('aria-label','');
        const chatRow=node('label','agent-settings-row'),chatLabel=node('span','agent-settings-row-title'),chat=node('input');chat.type='checkbox';chat.dataset.importSync='sessions';chatRow.append(chatLabel,chat);choices.append(chatRow);
        const allRow=node('div','agent-settings-row'),allCopy=node('div','agent-settings-copy'),allTitle=node('span','agent-settings-row-title'),allNote=node('p');allCopy.append(allTitle,allNote);
        const all=button('all',()=>{draft=draft==='all'?expanded(draft):'all';saveError='';paint();},'agent-settings-switch');all.setAttribute('role','switch');allRow.append(allCopy,all);
        const limitation=node('p','agent-settings-note'),retained=node('p','agent-settings-note'),validation=node('p','agent-settings-note'),dialogError=node('p','agent-settings-note');
        validation.setAttribute('role','alert');dialogError.setAttribute('role','alert');
        const actions=node('div','agent-settings-inline-actions'),cancel=button('cancel',close),apply=button('save',()=>save({item_types:draft}));actions.append(cancel,apply);
        dialog.append(heading,scope,choices,allRow,limitation,retained,validation,dialogError,actions);group.append(card,status,error,retry,dialog);
        let value=null,draft=null,origin=owner(),generation=0,loading=false,saving=false,loadError=false,saveError='';
        const supported=()=>getApi()?.status?.capabilities?.chat_import_sync===true;
        const connected=()=>isCurrent() && origin===owner() && supported();
        const current=ticket=>ticket===generation && connected();
        const hasChats=()=>value?.supported_types?.includes('SESSIONS')===true;
        const writable=()=>value?.writable===true;
        function original(){
            const flags=(value?.sources || []).flatMap(source=>{
                const selected=source.selection?.SESSIONS;
                return typeof selected==='boolean'?[selected]:selected && typeof selected==='object'?Object.values(selected).filter(v=>typeof v==='boolean'):[];
            });
            return flags.some(Boolean)?flags.every(Boolean)?true:'mixed':false;
        }
        function selected(preference){
            if(preference==null)return original();
            if(preference==='all')return true;
            const choice=preference?.SESSIONS;
            return choice==='original'?original():choice===true;
        }
        function expanded(preference){
            return preference && typeof preference==='object'?{...preference}:
                Object.fromEntries(kinds.map(kind=>[kind,preference==='all'?true:'original']));
        }
        function selectionSummary(){
            if(value?.item_types==='all')return ui('所有受支持的类别，包括以后支持的类别','All supported categories, including future ones');
            return hasChats() && selected(value?.item_types)!==false?ui('仅聊天','Chats only'):ui('未选择可同步的内容','No supported content selected');
        }
        function paint(){
            group.hidden=!supported();if(group.hidden){if(dialog.open)dialog.close();return;}
            enabledTitle.textContent=ui('保持导入同步','Keep imports in sync');toggle.setAttribute('aria-label',enabledTitle.textContent);
            toggle.setAttribute('aria-checked',String(value?.enabled===true));toggle.disabled=loading || saving || !writable();
            description.textContent=ui('目前仅同步聊天记录。自动检查已连接来源的更新，并在导入历史中显示结果。','Currently syncs chat sessions only. Automatically check connected sources for updates and show results in import history.');
            contentTitle.textContent=ui('要同步的内容','Content to sync');customize.textContent=ui('自定义','Customize');
            const connectedSources=!!value?.sources?.length;
            customize.disabled=loading || saving || !writable() || !connectedSources || !hasChats();
            summary.textContent=connectedSources?selectionSummary():ui('首次导入后可用','Available after your first import');
            const messages={failed:ui('无法保存同步偏好，请重试。','Couldn’t save sync preferences. Try again.'),
                conflict:ui('同步设置已在其他窗口更改。请检查选择后重试。','Sync settings changed in another window. Review your choices and try again.')};
            status.textContent=loading?ui('正在读取同步设置…','Loading sync settings…'):
                saving?ui('正在保存…','Saving…'):
                value && !writable()?ui('同步设置为只读。','Sync settings are read-only.'):
                value?.enabled===false?ui('同步已暂停，内容选择已保留。','Sync paused. Your content selections are saved.'):
                value?.enabled && !connectedSources?ui('首次导入连接来源后才会开始同步。','Sync will start after your first import connects a source.'):
                value?.phase==='preview'?ui('正在检查已连接来源…','Checking connected sources…'):
                value?.phase==='submitted'?ui('同步导入已提交，可在导入历史查看结果。','Sync import submitted. View its results in import history.'):'';
            error.textContent=loadError?ui('无法读取同步设置。','Couldn’t load sync settings.'):!dialog.open && saveError?messages[saveError]:'';
            error.hidden=!error.textContent;retry.textContent=ui('重试','Retry');retry.hidden=!loadError;retry.disabled=loading || saving;
            heading.textContent=contentTitle.textContent;dialog.setAttribute('aria-label',heading.textContent);
            scope.textContent=ui('适用于所有已连接的来源和项目。','Applies to all connected sources and projects.');
            chatLabel.textContent=ui('聊天记录','Chat sessions');chatRow.hidden=!hasChats();
            const checked=selected(draft);chat.checked=checked===true;chat.indeterminate=checked==='mixed';chat.disabled=saving || !writable();
            allTitle.textContent=ui('同步所有受支持类别','Sync all supported categories');all.setAttribute('aria-label',allTitle.textContent);
            all.setAttribute('aria-checked',String(draft==='all'));all.disabled=saving || !writable() || !hasChats();
            allNote.textContent=ui('包括以后支持的类别。','Include categories supported in the future.');
            limitation.textContent=ui('目前仅支持聊天同步；项目说明、技能、命令及其他类别暂不可同步。','Only chat sync is currently supported. Project instructions, skills, commands and other categories are unavailable.');
            retained.textContent=ui('更改仅影响后续同步，已导入的内容会保留。','Changes apply to future syncs. Content already imported is kept.');
            const any=hasChats() && checked!==false;
            validation.hidden=any;validation.textContent=ui('至少选择一个类别。要停止同步，请关闭“保持导入同步”。','Select at least one category. To stop syncing, turn off “Keep imports in sync”.');
            dialogError.textContent=saveError?messages[saveError]:'';dialogError.hidden=!saveError;
            cancel.textContent=ui('取消','Cancel');cancel.disabled=saving;
            apply.textContent=ui('保存','Save');apply.disabled=saving || !writable() || !any;
        }
        function open(){
            if(!connected() || customize.disabled)return;
            draft=value.item_types && typeof value.item_types==='object'?{...value.item_types}:value.item_types;
            saveError='';paint();dialog.showModal();chat.focus();
        }
        function close(){
            if(saving)return;
            dialog.close();saveError='';paint();if(connected())customize.focus({preventScroll:true});
        }
        dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
        dialog.addEventListener('click',event=>{if(event.target===dialog)close();});
        chat.addEventListener('change',()=>{
            if(!connected() || saving || !writable())return;
            draft={...expanded(draft),SESSIONS:chat.checked};saveError='';paint();
        });
        async function save(change){
            if(!connected() || !value || saving || loading || !writable())return;
            if(Object.hasOwn(change,'item_types') && (!hasChats() || selected(change.item_types)===false))return;
            const ticket=generation;saving=true;saveError='';paint();
            try{
                const saved=await getApi().call(endpoint,{method:'POST',body:{expected_revision:value.revision,...change},refreshToken:false});
                if(!current(ticket))return;
                value=saved;
                if(Object.hasOwn(change,'item_types') && dialog.open){dialog.close();customize.focus({preventScroll:true});}
            }catch(error){
                if(!current(ticket))return;
                saveError=error.status===409?'conflict':'failed';
                if(error.status===409 || error.status===403){
                    try{const latest=await getApi().call(endpoint);if(current(ticket))value=latest;}catch(_){}
                }
            }finally{if(current(ticket)){saving=false;paint();}}
        }
        async function load(){
            if(saving && origin===owner())return;
            const ticket=++generation,changed=origin!==owner();origin=owner();
            if(changed){value=null;draft=null;saving=false;if(dialog.open)dialog.close();}
            loading=true;loadError=false;saveError='';paint();
            if(!connected()){loading=false;return;}
            try{const data=await getApi().call(endpoint);if(current(ticket))value=data;}
            catch(_){if(current(ticket))loadError=true;}
            finally{if(current(ticket)){loading=false;paint();}}
        }
        queueMicrotask(load);
        return {load,paint,refreshContext:()=>{if(origin!==owner())load();}};
    }

    function mountChatSources(section,{getApi,owner,projectId,ui,isCurrent,refreshHistory}){
        const doc=section.ownerDocument,group=doc.createElement('section');
        group.hidden=true;section.append(group);
        const node=(tag,cls='')=>{const n=doc.createElement(tag);n.className=cls;return n;};
        const button=(id,run)=>{const n=node('button','agent-settings-button');n.type='button';n.dataset.chatImport=id;n.addEventListener('click',run);return n;};
        const heading=node('h3'),sourceList=node('div'),sourceStatus=node('p','agent-settings-note');
        const reload=button('sources-retry',load),panel=node('div','agent-settings-card'),panelHeading=node('h3');
        const targetRow=node('label','agent-settings-row'),targetLabel=node('span','agent-settings-row-title'),target=node('select','agent-settings-select');
        const status=node('p','agent-settings-note'),warning=node('p','agent-settings-note');
        status.setAttribute('role','status');status.tabIndex=-1;sourceStatus.setAttribute('role','status');
        const choice=node('label','agent-settings-row'),choiceLabel=node('span','agent-settings-row-title'),checkbox=node('input');checkbox.type='checkbox';
        const projectChoice=node('label','agent-settings-row'),projectChoiceLabel=node('span','agent-settings-row-title'),addProjects=node('input');
        addProjects.type='checkbox';addProjects.dataset.chatImport='add-projects';projectChoice.append(projectChoiceLabel,addProjects);
        const newRoots=node('ul','agent-settings-note');
        checkbox.dataset.chatImport='sessions';choice.append(choiceLabel,checkbox);targetRow.append(targetLabel,target);
        const actions=node('div','agent-settings-inline-actions');
        const inspect=button('check',()=>detect()),review=button('review',()=>{if(phase==='ready' && selected && chosenItems().length && connected()){phase='confirm';paint();back.focus();}});
        const confirm=button('confirm',()=>submit(false)),reconcileButton=button('reconcile',reconcile),retry=button('retry-request',()=>submit(true));
        const back=button('back',()=>{if(phase==='confirm'){phase='ready';paint();review.focus();}else close();});
        const background=button('background',close);
        actions.append(inspect,review,confirm,reconcileButton,retry,back,background);
        panel.append(panelHeading,targetRow,status,warning,projectChoice,newRoots,choice,actions);group.append(heading,sourceStatus,sourceList,reload,panel);
        let providers=[],projects=[],active=null,offer=null,pending=null,selected=true,phase='loading-sources',generation=0;
        let origin=owner(),context=projectId(),sourceError=false,checking=false,retryAllowed=false;
        const supported=()=>getApi()?.status?.capabilities?.chat_import===true;
        const connected=()=>isCurrent() && origin===owner() && context===projectId() && supported();
        const current=ticket=>ticket===generation && connected();
        const route=action=>'/agent-import/chats/'+encodeURIComponent(active)+'/'+action;
        const chosenItems=()=>addProjects.checked && offer?.new_project_items?.length?
            [...offer.items,...offer.new_project_items]:(offer?.items || []);
        function paint(){
            group.hidden=!supported();if(group.hidden)return;
            heading.textContent=ui('导入聊天记录','Import chat sessions');
            sourceStatus.textContent=sourceError?ui('无法检查聊天来源。','Couldn’t check chat sources.'):
                phase==='loading-sources'?ui('正在检查聊天来源…','Checking chat sources…'):
                !providers.length?ui('未发现支持的聊天来源。','No supported chat sources found.'):'';
            reload.textContent=ui('重新检查来源','Check sources again');reload.hidden=phase==='loading-sources';
            reload.disabled=!!pending || phase==='submitting';
            sourceList.replaceChildren();
            for(const provider of providers){
                const row=node('div','agent-settings-row'),label=node('span','agent-settings-row-title'),open=button('source',()=>openSource(provider.id));
                const name=chatSourceNames[provider.id];
                label.textContent=name;open.textContent=ui('导入','Import');open.dataset.chatSource=provider.id;
                open.setAttribute('aria-label',ui('从 '+name+' 导入聊天','Import chats from '+name));
                open.disabled=phase==='submitting' || (pending && phase==='unknown' && provider.id!==pending.provider);
                row.append(label,open);sourceList.append(row);
            }
            panel.hidden=!active;if(!active)return;
            panelHeading.textContent=ui('从 '+chatSourceNames[active]+' 导入','Import from '+chatSourceNames[active]);
            targetRow.hidden=active==='claude-cowork';
            targetLabel.textContent=ui('导入到','Import into');target.setAttribute('aria-label',targetLabel.textContent);
            if(target.options[0])target.options[0].textContent=ui('项目外','Outside a project');
            target.disabled=['submitting','accepted','unknown'].includes(phase);
            root.StudioSelect?.enhance(target)?.refresh();
            const count=chosenItems().length, groups=offer?.new_projects || [];
            projectChoice.hidden=!groups.length || !['ready','confirm'].includes(phase);
            projectChoiceLabel.textContent=ui('添加以下项目 ('+groups.length+')','Add these projects ('+groups.length+')');
            addProjects.disabled=phase!=='ready';newRoots.hidden=projectChoice.hidden;
            newRoots.replaceChildren(...groups.map(group=>{const li=node('li');li.textContent=group.path;return li;}));
            const messages={detecting:ui('正在检查聊天记录…','Checking chat sessions…'),
                ready:count?ui('选择要导入的聊天记录。','Select the chat sessions to import.'):groups.length?
                    ui('添加来源项目即可导入其中的聊天。','Add the source projects to import their chats.'):ui('未找到可导入的聊天记录。','No importable chat sessions found.'),
                confirm:ui('确认导入这组聊天记录。','Confirm importing this group of chat sessions.'),
                submitting:ui('正在提交导入…','Submitting import…'),
                accepted:ui('导入请求已记录，可在下方历史查看结果。','The import request is recorded. View its results in the history below.'),
                unknown:ui('尚未确认导入请求的状态，请先核对导入历史。','The import request status is unconfirmed. Check import history before proceeding.'),
                'detect-error':ui('无法检查聊天记录。请重试。','Couldn’t check chat sessions. Please retry.'),
                changed:ui('来源或项目已变化，请重新检查。','The source or project changed. Check again.')};
            status.textContent=checking?ui('正在核对导入历史…','Checking import history…'):messages[phase] || '';
            if(phase==='ready' && offer?.pending_count>0){
                const pendingNote=ui('有 '+offer.pending_count+' 项已提交，请在下方导入历史中查看状态。',
                    'Check the import history below for previously submitted chats ('+offer.pending_count+').');
                status.textContent=count?status.textContent+' '+pendingNote:pendingNote;
            }
            const unavailable=offer?.unavailable_count || 0;
            warning.hidden=!unavailable;warning.textContent=ui('有 '+unavailable+' 项无法读取。',unavailable+' items could not be read.');
            if(offer?.unregistered_project_chats){
                const note=ui('有 '+offer.unregistered_project_chats+' 条聊天的项目尚未匹配。可在侧栏添加来源文件夹，再回到这里检查。',
                    offer.unregistered_project_chats+' chats have no matching project. Add the source folder in the sidebar and check again.');
                warning.textContent=unavailable?warning.textContent+' '+note:note;warning.hidden=false;
            }
            choice.hidden=!count || !['ready','confirm'].includes(phase);choiceLabel.textContent=ui('聊天记录 ('+count+')','Chat sessions ('+count+')');
            checkbox.checked=selected;checkbox.disabled=phase!=='ready';
            inspect.textContent=ui('再次检查','Check again');inspect.hidden=!['ready','detect-error','changed'].includes(phase);
            review.textContent=ui('导入','Import');review.hidden=phase!=='ready' || !count;review.disabled=!selected;
            confirm.textContent=ui('确认导入','Confirm import');confirm.hidden=phase!=='confirm';
            reconcileButton.textContent=ui('核对状态','Check status');reconcileButton.hidden=phase!=='unknown';reconcileButton.disabled=checking;
            retry.textContent=ui('重试原请求','Retry original request');retry.hidden=phase!=='unknown' || !retryAllowed;retry.disabled=checking;
            back.textContent=phase==='confirm'?ui('返回','Back'):ui('取消','Cancel');back.hidden=['submitting','accepted','unknown'].includes(phase);
            background.textContent=ui('继续后台','Continue in background');background.hidden=!['accepted','unknown'].includes(phase);
        }
        function close(){
            const previous=active;++generation;active=null;checking=false;
            if(phase!=='unknown'){pending=null;offer=null;phase='sources';}
            paint();sourceList.querySelector('[data-chat-source="'+previous+'"]')?.focus();refreshHistory();
        }
        function openSource(provider){
            if(!connected() || phase==='submitting')return;
            if(pending && phase==='unknown'){active=pending.provider;paint();reconcile();return;}
            active=provider;pending=null;target.value=provider!=='claude-cowork' && projects.some(p=>p.id===context)?context:'';detect(true);
        }
        async function load(){
            const ticket=++generation;origin=owner();context=projectId();providers=[];projects=[];active=offer=pending=null;
            phase='loading-sources';sourceError=false;checking=false;retryAllowed=false;paint();
            if(!connected())return;
            try{
                const [sources,choices]=await Promise.all([getApi().call('/agent-import/chats/sources'),getApi().call('/projects')]);
                if(!current(ticket))return;
                providers=sources.providers.filter(p=>Object.hasOwn(chatSourceNames,p.id));projects=choices.projects;
                target.replaceChildren(...[{id:'',name:''},...projects].map(p=>{const option=node('option');option.value=p.id;option.textContent=p.name || p.path || '';return option;}));
            }catch(_){if(!current(ticket))return;sourceError=true;}
            phase='sources';paint();
        }
        async function detect(focus=false){
            if(!connected() || !active)return;
            const ticket=++generation;offer=null;pending=null;selected=true;addProjects.checked=false;phase='detecting';paint();
            try{
                const data=await getApi().call(route('detect'),{method:'POST',body:{project_id:target.value || null},refreshToken:false});
                if(!current(ticket))return;
                offer={grant_id:data.grant_id,items:data.items.map(({source_id,revision})=>({source_id,revision})),
                    new_projects:data.new_projects || [],new_project_items:data.new_project_items || [],
                    unregistered_project_chats:data.unregistered_project_chats,
                    unavailable_count:data.unavailable_count,pending_count:data.pending_count};phase='ready';
            }catch(_){if(!current(ticket))return;phase='detect-error';}
            paint();if(focus)(offer?.items.length?checkbox:offer?.new_projects.length?addProjects:status).focus();
        }
        async function submit(replay){
            if(!connected() || (replay?phase!=='unknown' || !retryAllowed || checking:phase!=='confirm' || !selected || !chosenItems().length))return;
            if(!replay)pending={provider:active,body:{request_id:root.crypto.randomUUID().replace(/-/g,''),grant_id:offer.grant_id,
                items:chosenItems(),project_id:target.value || null,...(addProjects.checked && offer.new_projects.length?{accept_new_projects:true}:{})}};
            const ticket=++generation;phase='submitting';retryAllowed=false;paint();
            try{
                const data=await getApi().call(route('start'),{method:'POST',body:pending.body,refreshToken:false});
                if(!current(ticket))return;
                if(data.request_id!==pending.body.request_id)throw new Error('Unexpected import request');
                phase='accepted';paint();refreshHistory();background.focus();
            }catch(error){
                if(!current(ticket))return;
                if(error.status===409){pending=offer=null;phase='changed';paint();return;}
                phase='unknown';paint();await reconcile();
            }
        }
        async function reconcile(){
            if(!connected() || !pending || phase!=='unknown' || checking)return;
            const ticket=++generation;checking=true;retryAllowed=false;paint();
            try{
                const data=await getApi().call('/agent-import/chats/history');
                if(!current(ticket))return;
                if(data.batches.some(batch=>batch.request_id===pending.body.request_id)){phase='accepted';refreshHistory();}
                else retryAllowed=true;
            }catch(_){if(!current(ticket))return;}
            checking=false;paint();
        }
        checkbox.addEventListener('change',()=>{if(connected() && phase==='ready'){selected=checkbox.checked;review.disabled=!selected;}});
        addProjects.addEventListener('change',()=>{if(connected() && phase==='ready')paint();});
        target.addEventListener('change',()=>detect());
        queueMicrotask(load);
        return {load,paint};
    }

    const chatSourceNames={'claude-code':'Claude Code','claude-cowork':'Claude Cowork',cursor:'Cursor'};

    function mountChatHistory(section,{getApi,owner,ui,isCurrent,openChat}){
        const doc=section.ownerDocument,group=doc.createElement('section');
        group.hidden=true;section.append(group);
        let generation=0,batches=[],more=false,error=false,timer,shownOwner=owner();
        const node=(tag,text)=>{const n=doc.createElement(tag);n.textContent=text;return n;};
        const button=(text,click)=>{const n=node('button',text);n.type='button';n.className='agent-settings-button';n.addEventListener('click',click);return n;};
        function paint(){
            const expanded=new Set([...group.querySelectorAll('details[open]')].map(n=>n.dataset.batch));
            group.replaceChildren();group.hidden=!batches.length && !error;
            if(group.hidden)return;
            group.append(node('h3',ui('聊天导入历史','Chat import history')));
            if(error){
                group.append(node('p',ui('无法读取聊天导入历史。','Couldn’t load chat import history.')),
                    button(ui('重试','Retry'),load));
            }
            const latest=Math.max(0,...batches.map(b=>b.completed_at || 0));
            const labels={running:ui('正在导入','Importing'),published:ui('已导入','Imported'),failed:ui('失败','Failed'),
                skipped:ui('无需更新','Up to date'),needs_review:ui('待核对','Needs review')};
            const reasons={
                preparation_failed:ui('未能准备此聊天的导入环境。','Couldn’t prepare this chat for import.'),
                source_changed:ui('来源聊天在确认后发生变化。请重新检查并选择后导入。','The source chat changed after confirmation. Check and select it again before importing.'),
                native_request_rejected:ui('导入引擎拒绝了此请求。','The import engine rejected this request.'),
                source_session_unavailable:ui('导入引擎未找到所选来源聊天。','The import engine could not find the selected source chat.'),
                session_preparation_failed:ui('导入引擎未能准备所选来源聊天。','The import engine could not prepare the selected source chat.'),
                session_configuration_failed:ui('导入引擎未能加载此聊天的配置。','The import engine could not load this chat’s configuration.'),
                native_thread_creation_failed:ui('导入引擎未能创建聊天。','The import engine could not create the chat.'),
                native_history_append_failed:ui('导入引擎未能追加聊天记录。','The import engine could not append the chat history.'),
                native_metadata_update_failed:ui('导入引擎未能更新聊天信息。','The import engine could not update the chat information.'),
                native_history_save_failed:ui('导入引擎未能保存聊天记录。','The import engine could not save the chat history.'),
                native_history_close_failed:ui('导入引擎未能正常关闭此聊天的写入。','The import engine could not finish closing this chat’s writer.'),
                native_outcome_unconfirmed:ui('导入进程已结束，但尚未确认完成结果。未再次提交此请求。','The import process ended, but its completion is unconfirmed. This request has not been resubmitted.'),
                prior_import_unresolved:ui('此来源已有待核对的导入，因此本次未再次提交。','This source has an unresolved import, so it was not submitted again.'),
                native_deferred:ui('导入引擎未应用此次更新；已有聊天记录保留。','The import engine did not apply this update; existing chat history is preserved.'),
                publication_unavailable:ui('已有原生导入结果，但暂未完成保存到工作台。','A native import result exists, but it has not been saved to the workbench.'),
                source_history_changed:ui('来源聊天记录已变化，暂未合入工作台聊天。','The source history changed and has not been merged into the workbench chat.'),
                destination_deleted:ui('目标聊天已删除，未重新创建。','The destination chat was deleted and has not been recreated.'),
                destination_missing:ui('未找到原目标聊天，暂未保存导入结果。','The original destination chat was not found; the import result has not been saved.'),
                destination_exists:ui('目标位置已有其他聊天，未覆盖。','Another chat already occupies the destination and has not been overwritten.'),
                destination_binding_changed:ui('目标聊天的项目或导入绑定已变化，暂未合入。','The destination chat’s project or import binding changed; the result has not been merged.'),
                destination_binding_missing:ui('目标聊天缺少原导入绑定，暂未合入。','The destination chat is missing its original import binding; the result has not been merged.'),
                destination_changed:ui('目标聊天已变化，暂未应用此次导入。','The destination chat changed; this import has not been applied.'),
                destination_configuration_changed:ui('目标聊天的配置已变化，暂未应用此次导入。','The destination chat’s configuration changed; this import has not been applied.'),
                destination_write_unconfirmed:ui('尚未确认导入结果已保存到目标聊天。','Saving the import result to the destination chat is unconfirmed.'),
                import_failed:ui('导入失败，未提供可显示的具体原因。','The import failed without a displayable specific reason.'),
                import_needs_review:ui('此导入需要核对，尚无可显示的具体原因。','This import needs review without a displayable specific reason.')
            };
            const visible=batches.filter(b=>more || b.counts.running || latest-(b.completed_at || 0)<=60000);
            const format=new Intl.DateTimeFormat(ui('zh-CN','en'),{dateStyle:'medium',timeStyle:'short'});
            for(const batch of visible){
                const details=doc.createElement('details'),summary=doc.createElement('summary');
                details.dataset.batch=batch.request_id;details.open=expanded.has(batch.request_id);
                const counts=Object.entries(labels).filter(([key])=>batch.counts[key]).map(([key,label])=>label+' '+batch.counts[key]);
                const name=Object.hasOwn(chatSourceNames,batch.provider)?chatSourceNames[batch.provider]:ui('未知来源','Unknown source');
                summary.textContent=[name,format.format(batch.completed_at || batch.started_at),...counts].join(' · ');
                details.append(summary);
                for(const item of batch.items){
                    const row=node('div',item.title || labels[item.state]);row.className='agent-settings-row';
                    if(item.state==='published' && item.available===false)row.textContent=ui('聊天已移除','Chat removed');
                    if(['failed','needs_review'].includes(item.state)){
                        const reason=node('p',reasons[item.reason] || reasons[item.state==='failed'?'import_failed':'import_needs_review']);
                        reason.className='agent-settings-note';row.append(reason);
                    }
                    if(item.conversation_id){
                        const origin=owner();
                        row.append(button(ui('打开聊天','Open chat'),()=>openChat(item.conversation_id,()=>isCurrent() && origin===owner())));
                    }
                    details.append(row);
                }
                group.append(details);
            }
            if(visible.length<batches.length)group.append(button(ui('查看更多','View more'),()=>{more=true;paint();}));
        }
        async function load(){
            clearTimeout(timer);
            const ticket=++generation,origin=owner();
            if(origin!==shownOwner){batches=[];error=false;more=false;shownOwner=origin;paint();}
            if(!isCurrent() || getApi()?.status?.capabilities?.chat_import_history!==true)return;
            try{
                const data=await getApi().call('/agent-import/chats/history');
                if(ticket!==generation || origin!==owner() || !isCurrent())return;
                if(error || JSON.stringify(batches)!==JSON.stringify(data.batches)){batches=data.batches;error=false;paint();}
                if(batches.some(b=>b.counts.running))timer=setTimeout(load,1500);
            }catch(_){if(ticket===generation && origin===owner() && isCurrent()){error=true;paint();}}
        }
        queueMicrotask(load);
        return {load,paint};
    }
    root.AgentProjectImport={mount};
})(window);

