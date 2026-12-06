(function(root) {
    'use strict';
    const identity=value=>value?.owner && value.conversationId && value.projectId && value.root ?
        JSON.stringify([value.owner,value.conversationId,value.projectId,value.root]) : null;
    function create({document:doc=root.document,host,getContext,openTerminal,openAssistant,assistantAvailability,storage=root.sessionStorage,notify=()=>{}}) {
        const make=(tag,cls,text)=>{const node=doc.createElement(tag);node.className=cls;if(text!=null)node.textContent=text;return node;};
        const element=make('div','environment-actions'),primary=make('button','ea-run','运行'),toggle=make('button','ea-toggle','⌄'),
            menu=make('div','ea-menu'),message=make('p','ea-message'),items=make('div','ea-items'),select=make('select','ea-environment'),
            inspect=make('button','ea-item','查询原操作结果'),view=make('button','ea-item','打开原操作终端'),reload=make('button','ea-item','重新读取动作');
        for(const button of [primary,toggle,inspect,view,reload])button.type='button';
        primary.setAttribute('aria-label','运行动作');toggle.setAttribute('aria-label','动作');toggle.title='动作';toggle.setAttribute('aria-haspopup','menu');
        menu.setAttribute('role','menu');select.setAttribute('aria-label','环境');message.setAttribute('role','status');menu.hidden=true;
        const add=make('button','ea-item','添加动作'),settings=make('button','ea-item','环境设置'),setup=make('button','ea-item','手动设置项目'),assistant=make('button','ea-item','使用 Codex 设置');add.type=settings.type=setup.type=assistant.type='button';
        menu.append(make('div','ea-heading','动作'),select,items,assistant,setup,add,settings,message,inspect,view,reload);element.append(toggle,primary,menu);host.append(element);
        toggle.replaceChildren(root.ChatEnvironmentIcons.icon(doc,'actions',21));
        let context=null,key=null,catalog=null,record={},loading=false,busy=false,disposed=false,readVersion=0,notice='',editorDialog=null,openingEditor=false,editVersion=0,assistantSupport=null;
        const storageKey=value=>'890-environment-actions:'+identity(value);
        function current(captured){const live=getContext();return !disposed && captured?.available && live?.available && identity(captured)===identity(live) && captured.api===live.api && captured.navigation===live.navigation;}
        function persist(value=record,captured=context){storage.setItem(storageKey(captured),JSON.stringify(value));if(current(captured))record=value;}
        function close(){menu.hidden=true;toggle.setAttribute('aria-expanded','false');}
        function selected(){return catalog?.environments?.find(entry=>entry.configPath===record.selected);}
        function actions(){
            const entry=selected();if(entry?.type!=='success')return [];
            const recent=record.recent?.[entry.configPath] || [];
            return (entry.environment.actions || []).map((action,index)=>({action,index})).sort((a,b)=>{
                const ai=recent.indexOf(a.action.name),bi=recent.indexOf(b.action.name);return (ai<0?Infinity:ai)-(bi<0?Infinity:bi) || a.index-b.index;
            });
        }
        function showError(error){notice=error.message || '动作暂不可用。';message.textContent=notice;notify(notice);}
        function render(){
            element.hidden=!context?.available || !key;
            element.setAttribute('aria-busy',String(loading || busy));
            const list=actions(),pending=record.pending;
            primary.replaceChildren(root.ChatEnvironmentIcons.icon(doc,list[0]?.action.icon || 'tool'));primary.hidden=!list.length;primary.disabled=loading || busy || !!pending || !list.length;
            primary.title=list.length?'运行：'+list[0].action.name:'请先配置环境动作';
            primary.setAttribute('aria-label',primary.title);
            select.disabled=loading || busy || !!pending;select.hidden=(catalog?.environments?.length || 0)<2;
            select.replaceChildren();
            for(const entry of catalog?.environments || []){const option=make('option','',entry.environment?.name || entry.configPath);option.value=entry.configPath;select.append(option);}
            select.value=record.selected || '';items.replaceChildren();
            for(const item of list){const button=make('button','ea-item',item.action.name);button.type='button';button.setAttribute('role','menuitem');button.title=item.action.command || '';button.replaceChildren(root.ChatEnvironmentIcons.icon(doc,item.action.icon || 'tool'),make('span','',item.action.name));button.disabled=busy || !!pending;button.onclick=bindRun(item.index);items.append(button);}
            inspect.hidden=!pending;inspect.disabled=busy;view.hidden=!(pending?.result || record.lastResult)?.session;view.disabled=busy;
            reload.disabled=loading || busy;
            const editable=context?.api?.status?.capabilities?.environment_configs===true;
            add.hidden=!editable || selected()?.type!=='success';settings.hidden=!editable;
            setup.hidden=!editable || context?.api?.status?.capabilities?.environment_setup_run!==true || !catalog || catalog.environments.length!==0;
            assistant.hidden=!editable || !catalog || !openAssistant ||
                (!assistantSupport?.session && (catalog.environments.length!==0 || assistantSupport?.available!==true));
            assistant.textContent=assistantSupport?.session?'项目环境助手':'使用 Codex 设置';
            add.disabled=settings.disabled=setup.disabled=assistant.disabled=loading || busy || openingEditor || !!pending;
            if(notice)message.textContent=notice;
            else if(pending)message.textContent=busy?'正在启动动作…':pending.result?.error || '动作结果尚未确认。可查询原操作结果；不会重新运行动作。';
            else if(loading)message.textContent='正在读取动作…';
            else if(selected()?.type==='error')message.textContent=selected().error?.message || '环境配置无法解析。';
            else message.textContent=list.length?'':catalog?'此环境尚未配置动作。':'动作尚未读取。';
        }
        async function refresh(){
            const captured=context,version=++readVersion;if(!current(captured))return;
            loading=true;notice='';render();
            try{
                const value=await captured.api.call('/conversations/'+encodeURIComponent(captured.conversationId)+'/workspace/environment-actions');
                if(!current(captured) || version!==readVersion)return;
                if(typeof value?.scope_revision!=='string' || typeof value.registry_id!=='string' || !Array.isArray(value.environments))throw Error('动作来源尚未确认。');
                catalog=value;
                try{assistantSupport=assistantAvailability?await assistantAvailability():null;}catch(_){assistantSupport=null;}
                if(!current(captured) || version!==readVersion)return;
                if(!value.environments.some(entry=>entry.configPath===record.selected))record.selected=value.environments[0]?.configPath || '';
                loading=false;render();
            }catch(error){if(current(captured) && version===readVersion){loading=false;catalog=null;render();showError(error);}}
        }
        async function reveal(result,captured=context){
            if(!current(captured))return;
            const session=result?.session;
            if(!session || session.registry_id!==result.registry_id || session.conversation_id!==captured.conversationId || !session.id)throw Error('动作终端身份尚未确认。');
            await openTerminal({tab:'terminal',terminalId:session.id,terminalRegistryId:result.registry_id,generation:result.generation},()=>current(captured));
        }
        async function dispatch(pending,captured){
            if(busy || !current(captured))return;busy=true;notice='';close();render();
            try{
                const result=await captured.api.call('/conversations/'+encodeURIComponent(captured.conversationId)+'/workspace/environment-actions/'+(pending.kind==='setup'?'setup':'run'),{method:'POST',body:{...pending.body}});
                if(result?.operation_id!==pending.body.operation_id || result.registry_id!==pending.body.expected_registry_id || !['running','failed','unknown'].includes(result.state))throw Error('动作回执尚未确认。');
                if(result.session && (!result.session.id || result.session.registry_id!==result.registry_id || result.session.conversation_id!==captured.conversationId))throw Error('动作终端身份尚未确认。');
                if(result.state==='running' && (!result.session || !Number.isInteger(result.generation) || result.generation<1))throw Error('动作终端回执尚未确认。');
                const next={...pending,result};
                const saved={...record,pending:next};
                // Persist the receipt before opening a view: navigation and a failed
                // terminal attachment must never turn this into another Run.
                if(current(captured)){persist(saved,captured);record=saved;}
                else {const previous=JSON.parse(storage.getItem(storageKey(captured)) || '{}');storage.setItem(storageKey(captured),JSON.stringify({...previous,pending:next}));return;}
                if(result.state==='running'){
                    const recent=pending.kind==='setup'?record.recent:{...record.recent,[pending.configPath]:[pending.name,...(record.recent?.[pending.configPath] || []).filter(name=>name!==pending.name)].slice(0,50)};
                    persist({...record,pending:null,recent,lastResult:result},captured);
                }
                if(result.session)await reveal(result,captured);
            }catch(error){if(current(captured)){render();showError(error);}}
            finally{if(current(captured)){busy=false;render();if(record.pending){menu.hidden=false;toggle.setAttribute('aria-expanded','true');}}}
        }
        async function run(index){
            if(busy || loading || record.pending || !current(context))return;
            const entry=selected(),item=actions().find(item=>item.index===index);if(!entry || !item)return;
            const pending={name:item.action.name,configPath:entry.configPath,body:{operation_id:'environment-'+root.crypto.randomUUID(),expected_registry_id:catalog.registry_id,
                scope_revision:catalog.scope_revision,config_path:entry.configPath,config_revision:entry.revision,action_index:index}};
            try{persist({...record,pending});}catch(error){showError(Error('动作尚未运行：无法保存本次操作标识。'));return;}
            await dispatch(pending,context);
        }
        async function runSetup(){
            if(busy || loading || record.pending || !current(context) || context.api.status?.capabilities?.environment_setup_run!==true)return;
            const entry=selected();if(entry?.type!=='success' || !entry.environment.setup?.script?.trim())return;
            const pending={kind:'setup',name:'项目初始化',configPath:entry.configPath,body:{operation_id:'environment-'+root.crypto.randomUUID(),expected_registry_id:catalog.registry_id,
                scope_revision:catalog.scope_revision,config_path:entry.configPath,config_revision:entry.revision}};
            try{persist({...record,pending});}catch(error){throw Error('环境已保存，但无法保存初始化操作标识；脚本尚未运行。');}
            await dispatch(pending,context);
        }
        async function edit(mode='full'){
            const captured=context;if(!current(captured) || busy || openingEditor || record.pending || captured.api.status?.capabilities?.environment_configs!==true || editorDialog?.dialog.open)return;
            if(mode==='setup' && captured.api.status?.capabilities?.environment_setup_run!==true)return;
            const ticket=++editVersion,prefix='/conversations/'+encodeURIComponent(captured.conversationId)+'/workspace/environment-configs';openingEditor=true;close();render();
            try{
                const configs=await captured.api.call(prefix);if(!current(captured) || ticket!==editVersion || editorDialog?.dialog.open)return;
                if(mode==='setup' && configs.environments.length)throw Error('环境已经存在，请重新读取后编辑。');
                const configPath=configs.environments.find(item=>item.configPath===record.selected)?.configPath || configs.environments[0]?.configPath || configs.new_config_path;
                if(!configPath || !configs.scope_revision)throw Error('环境编辑来源尚未确认。');
                editorDialog=root.ChatLocalEnvironmentEditor.create({document:doc,mode,
                    defaultName:captured.root.split(/[\\/]/).filter(Boolean).at(-1) || '本地环境',isCurrent:()=>current(captured),
                    load:()=>captured.api.call(prefix+'/read',{method:'POST',body:{scope_revision:configs.scope_revision,config_path:configPath}}),
                    save:payload=>captured.api.call(prefix+'/save',{method:'POST',body:{scope_revision:configs.scope_revision,config_path:configPath,...payload},refreshToken:false}),
                    onSettings:()=>edit('full'),
                    onSaved:async({result,draft})=>{
                        if(!current(captured))return;persist({...record,selected:configPath});await refresh();
                        if(mode==='setup' && current(captured)){
                            const entry=selected();
                            if(typeof result.raw!=='string' || typeof result.revision!=='string' || entry?.configPath!==configPath || entry?.type!=='success' || entry.revision!==result.revision ||
                                entry.environment.setup?.script!==draft.setupScript.replace(/\r\n?/g,'\n'))throw Error('配置保存后的内容未确认，初始化脚本尚未运行；请重新读取。');
                            await runSetup();
                        }
                        if(mode==='add' && current(captured)){
                            const entry=selected(),normalize=action=>({name:action.name.trim().replace(/\r\n?/g,'\n'),command:action.command.trim().replace(/\r\n?/g,'\n'),icon:action.icon || null,platform:action.platform || null}),
                                expected=draft.actions.filter(action=>action.name.trim() && action.command.trim() && (!action.platform || action.platform==='win32')).map(normalize);
                            if(typeof result.raw!=='string' || typeof result.revision!=='string' || entry?.configPath!==configPath || entry?.type!=='success' || entry.revision!==result.revision ||
                                JSON.stringify(entry.environment.actions.map(normalize))!==JSON.stringify(expected))throw Error('配置在保存后已变化或读取未确认，新增动作尚未运行；请重新读取。');
                            const index=expected.length-1;if(index>=0)await run(index);
                        }
                    }
                });
            }catch(error){if(current(captured) && ticket===editVersion)showError(error);}
            finally{if(ticket===editVersion){openingEditor=false;if(current(captured))render();}}
        }
        function bindRun(index){
            const captured=context,entry=selected(),path=entry?.configPath,revision=entry?.revision,scope=catalog?.scope_revision,registry=catalog?.registry_id;
            return ()=>current(captured) && selected()?.configPath===path && selected()?.revision===revision && catalog?.scope_revision===scope && catalog?.registry_id===registry?run(index):false;
        }
        function commands(){
            if(!current(context) || selected()?.type!=='success')return [];
            return (selected().environment.actions || []).slice(0,9).map((action,index)=>({
                id:'environmentAction'+(index+1),label:'运行：'+action.name,keywords:['environment',action.name],
                description:action.command,disabled:busy || loading || !!record.pending,run:bindRun(index)
            }));
        }
        const shortcut=event=>{
            if(event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.ctrlKey || !event.metaKey || !event.shiftKey || event.key.toLowerCase()!=='d' || !/Mac/i.test(root.navigator?.platform || '') || doc.querySelector?.('dialog[open]'))return;
            const command=commands()[0];if(!command || command.disabled)return;event.preventDefault();event.stopPropagation();command.run();
        };
        doc.addEventListener('keydown',shortcut);
        add.onclick=()=>edit('add');settings.onclick=()=>edit('full');setup.onclick=()=>edit('setup');
        assistant.onclick=()=>{if(current(context) && (assistantSupport?.session || assistantSupport?.available===true) && !assistant.disabled){close();openAssistant();}};
        async function check(){if(record.pending)await dispatch(record.pending,context);}
        primary.onclick=()=>run(actions()[0]?.index);
        toggle.onclick=()=>{menu.hidden=!menu.hidden;toggle.setAttribute('aria-expanded',String(!menu.hidden));if(!menu.hidden && !record.pending)refresh();};
        inspect.onclick=check;view.onclick=()=>reveal(record.pending?.result || record.lastResult).catch(showError);reload.onclick=refresh;
        select.onchange=()=>{if(busy || record.pending)return;try{persist({...record,selected:select.value});render();}catch(error){showError(error);}};
        const outside=event=>{if(!element.contains(event.target))close();};
        const keyboard=event=>{
            if(menu.hidden)return;
            if(event.key==='Escape'){event.preventDefault();close();toggle.focus();}
            else if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){
                const choices=[...items.children,assistant,setup,add,settings,inspect,view,reload].filter(item=>!item.hidden && !item.disabled);
                if(!choices.length)return;event.preventDefault();const at=choices.indexOf(doc.activeElement),next=event.key==='Home'?0:event.key==='End'?choices.length-1:(at+(event.key==='ArrowDown'?1:-1)+choices.length)%choices.length;choices[next].focus();
            }
        };
        doc.addEventListener('pointerdown',outside);element.addEventListener('keydown',keyboard);
        async function sync(){
            const live={...getContext()},next=identity(live);
            if(disposed)return;
            if(next===key && live.api===context?.api && live.navigation===context?.navigation && live.available===context?.available)return;
            readVersion++;editVersion++;openingEditor=false;close();editorDialog?.dispose();editorDialog=null;context=live;key=next;catalog=null;assistantSupport=null;loading=false;busy=false;record={};notice='';
            if(next && live.available){try{const saved=JSON.parse(storage.getItem(storageKey(live)) || '{}');if(saved && typeof saved==='object' && !Array.isArray(saved))record=saved;}catch(_){record={};}}
            render();if(next && live.available)await refresh();
        }
        async function selectAssistantResult(value,captured){
            if(!current(captured))return;
            await refresh();
            if(!current(captured) || catalog?.scope_revision!==value.scopeRevision)return;
            const entry=catalog.environments.find(item=>item.configPath===value.configPath && item.type==='success');
            if(!entry)return;persist({...record,selected:entry.configPath},captured);render();
        }
        render();
        return {element,sync,refresh,run,check,actions,commands,edit,selectAssistantResult,dispose(){disposed=true;readVersion++;editVersion++;editorDialog?.dispose();doc.removeEventListener('keydown',shortcut);doc.removeEventListener('pointerdown',outside);element.removeEventListener('keydown',keyboard);element.remove();}};
    }
    const exported={create};if(typeof module!=='undefined' && module.exports)module.exports=exported;root.ChatEnvironmentActions=exported;
})(typeof window!=='undefined'?window:globalThis);
