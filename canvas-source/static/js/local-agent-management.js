(function(root) {
    'use strict';
    const RUN_STATUS={pending:'等待执行',starting:'正在启动',queued:'等待执行',waiting:'等待当前任务',running:'正在执行',completed:'已完成',failed:'失败',cancelled:'已停止',cancelling:'正在停止',waiting_input:'等待输入',waiting_approval:'等待批准',needs_attention:'需要处理',plan_ready:'计划待执行',missed:'已错过',skipped:'已跳过',interrupted:'已中断'};
    const PLUGIN_STATUS={available:'可用',not_installed:'未安装',installed:'已安装',enabled:'已启用',disabled:'已停用',unavailable:'暂不可用',needs_auth:'需要授权',blocked:'暂不可用',invalid_package:'包校验失败',missing_dependencies:'缺少依赖'};
    function dateLabel(value) {
        if(!value) return '—';
        const date=new Date(value);return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('zh-CN',{hour12:false});
    }
    const weekCodes=['MO','TU','WE','TH','FR','SA','SU'];
    function editableRule(rule={}) {
        if(rule.kind!=='rrule')return rule;
        const raw=(rule.text || '').trim().toUpperCase();
        const once=/^DTSTART:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z\r?\nRRULE:FREQ=DAILY;COUNT=1$/.exec(raw);
        if(once)return {kind:'once',at:once[1]+'-'+once[2]+'-'+once[3]+'T'+once[4]+':'+once[5]+':'+once[6]+'Z'};
        const options={};
        for(const part of raw.replace(/^RRULE:/,'').split(';')){
            const match=/^([A-Z]+)=([A-Z0-9,]+)$/.exec(part);
            if(!match || match[1] in options)return rule;
            options[match[1]]=match[2];
        }
        const {FREQ,INTERVAL='1',BYHOUR,BYMINUTE,BYSECOND='0',BYDAY,BYMONTHDAY}=options;
        if(FREQ==='MINUTELY' && Object.keys(options).every(key=>['FREQ','INTERVAL'].includes(key)) && /^[1-9]\d*$/.test(INTERVAL))return {kind:'interval',minutes:Number(INTERVAL)};
        if(INTERVAL!=='1'||BYSECOND!=='0'||!/^\d{1,2}$/.test(BYHOUR)||+BYHOUR>23||!/^\d{1,2}$/.test(BYMINUTE)||+BYMINUTE>59)return rule;
        if(Object.keys(options).some(key=>!['FREQ','INTERVAL','BYHOUR','BYMINUTE','BYSECOND','BYDAY','BYMONTHDAY'].includes(key)))return rule;
        const time=BYHOUR.padStart(2,'0')+':'+BYMINUTE.padStart(2,'0');
        if(FREQ==='MONTHLY' && !BYDAY && /^([1-9]|[12]\d|3[01])$/.test(BYMONTHDAY))return {kind:'monthly',monthday:+BYMONTHDAY,time};
        if(BYMONTHDAY||!['DAILY','WEEKLY'].includes(FREQ))return rule;
        if(!BYDAY)return FREQ==='DAILY'?{kind:'daily',time}:rule;
        const days=BYDAY.split(',').map(day=>weekCodes.indexOf(day)).sort((a,b)=>a-b);
        if(days.includes(-1))return rule;
        return {kind:days.join(',')==='0,1,2,3,4'?'weekdays':'weekly',time,days};
    }
    function ruleLabel(rule={}) {
        rule=editableRule(rule);
        if(rule.kind==='monthly')return '每月 '+rule.monthday+' 日 '+rule.time;
        const days=['周一','周二','周三','周四','周五','周六','周日'];
        return rule.kind==='rrule' ? '自定义安排' : rule.kind==='once' ? dateLabel(rule.at) : rule.kind==='interval' ? `每 ${rule.minutes} 分钟`
            : `${rule.kind==='weekdays'?'工作日':rule.kind==='weekly'?(rule.days || []).map(day=>days[day]).join('、'):'每天'} ${rule.time || ''}`;
    }
    function create({main,navigation,getApi,getSettings,getConversation,getProjects,getModels,getModelLabel=value=>value,getChats=()=>[],getOwner=()=>null,getProject=()=>getConversation()?.local_project,getSkills=async()=>[],getReasoningModels=()=>({}),onOpenConversation,onTryPlugin,onPluginsChange=()=>{},onSkillsChange=()=>{},onPageChange=()=>{},notify=()=>{},icons=()=>{},confirm=async()=>false}) {
        const doc=main.ownerDocument,make=(tag,cls,text)=>{const node=doc.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node;};
        const icon=name=>{const node=make('i');node.setAttribute('data-lucide',name);return node;};
        const button=(label,name,handler,cls='la-management-button')=>{const node=make('button',cls);node.type='button';if(name)node.append(icon(name));node.append(make('span','',label));node.addEventListener('click',()=>perform(handler,node));return node;};
        const call=(path,options)=>{const api=getApi();if(!api)throw new Error('本地助手正在准备，请稍后重试。');return api.call(path,options);};
        let page='',revision=0,schedules=[],plugins=[],skills=[],device={},editing=false,pollTimer,runsRevision=0,selectedSchedule='',pluginView='plugins',pluginFilter='all',selectedPlugin='';
        let catalogScroll=0;
        let panelOwner,importProject=null,projectSkills=null;
        let showSearch=false,pausedOpen=false,groupFilter='全部任务';
        function nextLabel(item){
            if(!item.enabled||!item.next_run_at)return '';
            const zone=item.timezone || undefined;
            const date=new Date(item.next_run_nominal_at || item.next_run_at);
            const day=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'});
            const today=day.format(new Date()),target=day.format(date);
            const delta=Math.round((Date.parse(target)-Date.parse(today))/86400000);
            const prefix=delta===0?'今天':delta===1?'明天':date.toLocaleDateString('zh-CN',{timeZone:zone,month:'long',day:'numeric'});
            return prefix+' '+date.toLocaleTimeString('zh-CN',{timeZone:zone,hour:'numeric',minute:'2-digit',hourCycle:'h23'})+' · ';
        }
        const viewProject=()=>panelOwner===getOwner()?(importProject || getProject()):null;
        const projectCatalog=root.ChatSkillCatalog?.create({getApi,getContext:()=>({ownerId:getOwner(),project:viewProject(),navigationKey:revision})});
        const ui=(zh,en)=>root.StudioI18n?.lang?.()==='en'?en:zh;
        const manualRunKeys=new Map();
        const panel=make('section','la-management');panel.hidden=true;panel.setAttribute('aria-label','任务与插件管理');main.append(panel);
        const sidebar=make('aside','la-management-sidebar'),sidebarHead=make('div','la-management-sidebar-head'),sidebarTitle=make('h2'),sidebarSearch=make('div'),sidebarBody=make('div','la-management-sidebar-body');
        const back=button('返回聊天','arrow-left',()=>close(),'la-management-button icon-only');back.setAttribute('aria-label','返回聊天');back.title='返回聊天';sidebarHead.append(back,sidebarTitle);sidebar.append(sidebarHead,sidebarSearch,sidebarBody);
        const workspace=make('div','la-management-workspace'),heading=make('div','la-management-head'),title=make('h1'),actions=make('div','la-management-actions');
        const refresh=button('刷新','refresh-cw',()=>load(),'la-management-button icon-only');refresh.setAttribute('aria-label','刷新');refresh.title='刷新';
        const add=button('添加','plus',()=>{pluginFilter='available';selectedPlugin='';search.value='';renderPlugins();});
        add.classList.add('primary');
        const manageSkills=button('管理技能','plus',()=>{
            if(root.parent && root.parent!==root)root.parent.postMessage({type:'studio-switch-page',page:'chat-skills'},root.location.origin);
            else root.location.assign('/?page=chat-skills');
        });
        const skillLocations=button('技能目录','folder',()=>openSkillLocations());
        actions.append(refresh,add);heading.append(title,actions);
        const status=make('p','la-management-status');status.setAttribute('role','status');
        const search=make('input','la-management-search');search.type='search';search.addEventListener('input',()=>{if(page==='schedules')renderSchedules();else if(page==='plugins')renderPlugins();icons();});
        const content=make('div','la-management-content');workspace.append(heading,status,content);panel.append(sidebar,workspace);
        const navButtons={schedules:button('定时任务','clock-3',()=>open('schedules'),'rail-management'),plugins:button('插件','puzzle',()=>open('plugins'),'rail-management')};
        const navMotion=[['schedules','tasks'],['plugins','plugins']].map(([page,icon])=>root.ChatSidebarIconMotion?.attachManagement(navButtons[page],icon));
        navigation.append(navButtons.schedules,navButtons.plugins);
        const editor=make('dialog','la-management-dialog'),editorTitle=make('h2'),form=make('form','la-schedule-form'),formError=make('p','la-management-error');formError.setAttribute('role','alert');
        editorTitle.id='la-schedule-editor-title';editor.setAttribute('aria-labelledby',editorTitle.id);
        const editorHead=make('div','la-management-dialog-head'),editorClose=button('关闭设置','x',()=>{if(!editing)editor.close();},'la-management-button icon-only');editorClose.setAttribute('aria-label','关闭设置');editorHead.append(editorTitle,editorClose);editor.append(editorHead,formError,form);doc.body.append(editor);
        const detail=make('dialog','la-management-dialog'),detailTitle=make('h2'),detailBody=make('div');detailTitle.id='la-schedule-runs-title';detail.setAttribute('aria-labelledby',detailTitle.id);detail.append(detailTitle,detailBody,button('关闭','x',()=>detail.close()));doc.body.append(detail);
        function syncEditorBackdrop(){
            if(root.parent && root.parent!==root)root.parent.postMessage({type:'studio-schedule-dialog'},root.location.origin);
        }
        function showDialog(dialog) {dialog.returnFocus=doc.activeElement;dialog.showModal();if(dialog===editor)syncEditorBackdrop();}
        for(const dialog of [editor,detail])dialog.addEventListener('close',()=>{
            if(dialog.open)return;
            if(dialog===detail)runsRevision++;else syncEditorBackdrop();
            const previous=dialog.returnFocus;
            if(page)(previous?.isConnected && !previous.disabled?previous:navButtons[page])?.focus();
        });
        async function perform(handler,trigger) {
            if(trigger?.disabled)return;
            if(trigger)trigger.disabled=true;
            try{return await handler();}catch(error){status.textContent=error.message || '操作未完成，请重试。';notify(status.textContent);}
            finally{if(trigger)trigger.disabled=false;icons();}
        }
        function close() {revision++;runsRevision++;projectCatalog?.invalidate();importProject=projectSkills=null;page='';panel.hidden=true;main.classList.remove('show-management');doc.body.classList.remove('agent-management-open');clearTimeout(pollTimer);if(editor.open)editor.close();if(detail.open)detail.close();for(const nav of Object.values(navButtons))nav.removeAttribute('aria-current');onPageChange('home');}
        async function open(next,imported) {
            if(imported && (next!=='plugins' || !imported.project?.id || imported.ownerId!==getOwner()))return;
            projectCatalog?.invalidate();panelOwner=getOwner();importProject=imported?.project || null;projectSkills=null;skills=[];
            if(editor.open)editor.close();if(detail.open)detail.close();
            page=next;panel.dataset.page=next;sidebarHead.replaceChildren(back,sidebarTitle);sidebarSearch.hidden=false;showSearch=false;pausedOpen=false;groupFilter='全部任务';content.replaceChildren();sidebarBody.replaceChildren();content.dataset.page='';selectedSchedule='';pluginView=imported?'skills':'plugins';pluginFilter='all';selectedPlugin='';panel.hidden=false;main.classList.add('show-management');doc.body.classList.add('agent-management-open');
            title.textContent=next==='schedules'?'定时任务':'插件';
            heading.hidden=false;
            search.value=imported?.search || '';search.placeholder=next==='schedules'?'搜索定时任务':'搜索插件';search.setAttribute('aria-label',search.placeholder);
            for(const [key,nav] of Object.entries(navButtons)){if(key===next)nav.setAttribute('aria-current','page');else nav.removeAttribute('aria-current');}
            onPageChange(next);
            if(next==='plugins' && !imported){
                plugins=[];renderPluginSidebar();
                const loading=make('div','la-plugin-skeleton');loading.setAttribute('aria-hidden','true');
                for(let row=0;row<4;row++)loading.append(make('span'));
                sidebarBody.append(loading);heading.hidden=true;
            }
            await load();
        }
        async function load(quiet=false) {
            const version=++revision,current=page;if(!current)return;
            if(panelOwner!==getOwner()){close();return;}
            projectCatalog?.invalidate();projectSkills=null;
            clearTimeout(pollTimer);if(!quiet)status.textContent='正在加载…';
            try {
                const api=getApi();if(api && !api.status?.available && api.refresh)await api.refresh();
                if(version!==revision || current!==page || panelOwner!==getOwner())return;
                const result=await call('/'+current);
                if(version!==revision || current!==page || panelOwner!==getOwner())return;
                if(current==='schedules'){const changed=JSON.stringify([schedules,device])!==JSON.stringify([result.schedules || [],result.device || {}]);schedules=result.schedules || [];device=result.device || {};if(changed || content.dataset.page!=='schedules')renderSchedules();}
                else {
                    plugins=result.plugins || [];
                    if(pluginView==='skills'){
                        const project=viewProject();
                        const saved=await getSkills() || [];
                        if(version!==revision || current!==page || panelOwner!==getOwner() || pluginView!=='skills')return;
                        skills=saved;
                        if(project?.id){
                            renderPlugins();icons();
                            let values;
                            try {
                                if(!projectCatalog || getApi()?.status?.capabilities?.skill_catalog!==true)throw new Error(ui('当前服务不支持项目技能目录。','This service does not support the project skill catalog.'));
                                const data=await projectCatalog.listSkills({project},'project');
                                values={items:data.metadataItems.filter(skill=>skill.scope==='repo'),partial:!data.complete};
                            }catch(error){if(error.name==='AbortError')return;values={error:error.message};}
                            if(version!==revision || current!==page || panelOwner!==getOwner() || pluginView!=='skills' || viewProject()?.id!==project.id || viewProject()?.path!==project.path)return;
                            projectSkills={...values,project};
                        }
                    }
                    renderPlugins();onPluginsChange(plugins);
                }
                status.textContent='';icons();
            } catch(error) {if(version===revision){status.textContent=error.message || '加载失败';if(current==='plugins' && heading.hidden && !selectedPlugin){sidebarBody.querySelector('.la-plugin-skeleton')?.remove();heading.hidden=false;actions.replaceChildren(refresh);}throw error;}}
            finally {if(version===revision && current===page && page==='schedules')schedulePoll();}
        }
        function schedulePoll() {
            clearTimeout(pollTimer);if(page!=='schedules')return;
            pollTimer=root.setTimeout(()=>{if(doc.hidden || editor.open || detail.open || editing)schedulePoll();else perform(()=>load(true));},5000);
        }
        function small(text){return make('p','la-management-meta',text);}
        function card(name,description){const node=make('article','la-management-card');node.append(make('h2','',name));if(description)node.append(make('p','la-management-description',description));return node;}
        function localSchedule(item){return item.is_local!==false && (!item.device_id || !device.id || item.device_id===device.id);}
        function sidebarButton(label,name,handler,current=false) {const node=button(label,name,handler,'la-management-side-button');if(current)node.setAttribute('aria-current','page');return node;}
        function compactButton(label,symbol,handler) {
            const control=button(label,symbol,handler,'la-management-button icon-only');
            control.setAttribute('aria-label',label);control.title=label;return control;
        }
        function popup(anchor,entries) {
            const menu=make('div','la-schedule-menu');menu.setAttribute('popover','auto');menu.setAttribute('role','menu');
            for(const [label,symbol,action,disabled] of entries){
                const entry=button(label,symbol,async()=>{menu.hidePopover();await action();});
                entry.disabled=!!disabled;entry.setAttribute('role','menuitem');menu.append(entry);
            }
            doc.body.append(menu);const box=anchor.getBoundingClientRect();
            menu.style.left=Math.max(4,Math.min(root.innerWidth-225,box.right-220))+'px';
            menu.style.top=Math.max(4,Math.min(root.innerHeight-entries.length*34-20,box.bottom+4))+'px';
            menu.addEventListener('toggle',event=>{if(event.newState==='closed')menu.remove();});
            menu.addEventListener('keydown',event=>{
                const buttons=Array.from(menu.querySelectorAll('button:enabled')),i=buttons.indexOf(doc.activeElement);
                if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();buttons[(i+buttons.length+(event.key==='ArrowDown'?1:-1))%buttons.length]?.focus();}
                if(event.key==='Escape')anchor.focus();
            });
            menu.showPopover();menu.querySelector('button:enabled')?.focus();icons();
        }
        async function toggleSchedule(item){
            await call('/schedules/'+encodeURIComponent(item.id),{method:'PATCH',body:{enabled:!item.enabled}});await load();
        }
        function scheduleMenu(item,anchor){
            const path='/schedules/'+encodeURIComponent(item.id),remote=!localSchedule(item);
            popup(anchor,[
                [item.enabled?'暂停':'恢复',item.enabled?'circle-pause':'play',()=>toggleSchedule(item),remote],
                ['立即运行','rotate-cw',async()=>{
                    if(!manualRunKeys.has(item.id))manualRunKeys.set(item.id,root.crypto.randomUUID());
                    await call(path+'/run',{method:'POST',body:{idempotency_key:manualRunKeys.get(item.id)}});
                    manualRunKeys.delete(item.id);await load();
                },remote],
                ['编辑','pencil',()=>editSchedule(item),remote],
                ['分享','link',async()=>{
                    const template={name:item.name,prompt:item.prompt,rule:item.rule,timezone:item.timezone,custom_rule:item.custom_rule===true};
                    const url=new URL('/static/gpt-chat.html',root.location.origin);
                    url.hash='schedule-template='+encodeURIComponent(JSON.stringify(template));
                    await root.navigator.clipboard.writeText(url.href);notify('已复制任务模板链接');
                }],
                ['删除','trash-2',async()=>{
                    if(await confirm({title:'删除定时任务',message:'停止此任务的后续调度，已有运行记录和成果保留。',confirmText:'删除'})){
                        await call(path,{method:'DELETE'});await load();
                    }
                },remote]
            ]);
        }
        function renderSchedules() {
            content.dataset.page='schedules';sidebarTitle.textContent='定时任务';title.textContent='';actions.replaceChildren();sidebarBody.replaceChildren();content.replaceChildren();
            const filter=compactButton('筛选','list-filter',()=>popup(filter,['全部任务','已开启','已暂停'].map(value=>[value,groupFilter===value?'check':'',()=>{groupFilter=value;if(value==='已暂停')pausedOpen=true;renderSchedules();}])));
            const find=compactButton('搜索定时任务','search',()=>{showSearch=!showSearch;if(!showSearch)search.value='';renderSchedules();if(showSearch)search.focus();});
            back.classList.add('la-schedule-back');sidebarHead.replaceChildren(back,sidebarTitle,filter,find);sidebarSearch.hidden=!showSearch;
            if(search.parentElement!==sidebarSearch)sidebarSearch.append(search);
            sidebarBody.append(sidebarButton('新建任务','plus',()=>editSchedule()));
            const filtered=schedules.filter(item=>[item.name,item.prompt].join(' ').toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase()));
            for(const [label,active] of [['已开启',true],['已暂停',false]]){
                if(groupFilter!=='全部任务' && groupFilter!==label)continue;
                const items=filtered.filter(item=>(item.enabled!==false)===active);
                if(active)items.sort((a,b)=>(a.next_run_at || '').localeCompare(b.next_run_at || ''));
                const expand=pausedOpen || !!search.value;
                const header=active?make('h3','la-management-side-label',label):button(label,expand?'chevron-down':'chevron-right',()=>{pausedOpen=!pausedOpen;renderSchedules();},'la-management-side-label la-schedule-collapse');
                if(!active)header.setAttribute('aria-expanded',String(expand));sidebarBody.append(header);
                if(!active && !expand)continue;
                for(const item of items){
                    const wrapper=make('div','la-schedule-list-row'),row=sidebarButton(item.name,'',()=>{selectedSchedule=item.id;renderSchedules();},item.id===selectedSchedule);
                    row.dataset.scheduleId=item.id;row.append(make('span','la-management-side-caption',nextLabel(item)+ruleLabel(item.rule)+(!localSchedule(item)?' · '+(item.device_name || '其他电脑'):'')));
                    const more=compactButton('更多操作','ellipsis',()=>scheduleMenu(item,more));more.setAttribute('aria-haspopup','menu');
                    wrapper.append(row,more);sidebarBody.append(wrapper);
                }
            }
            const item=filtered.find(item=>item.id===selectedSchedule);
            if(item){
                const node=card(item.name,item.prompt);node.dataset.scheduleId=item.id;
                node.append(small(ruleLabel(item.rule)+' · '+(item.timezone || '本地时区')),small('下次运行：'+dateLabel(item.next_run_nominal_at || item.next_run_at)));
                if(item.reason)node.append(small(item.reason));
                if(item.latest_run)node.append(small('最近运行：'+(RUN_STATUS[item.latest_run.status] || item.latest_run.status)+' · '+dateLabel(item.latest_run.started_at || item.latest_run.created_at)));
                node.append(button('运行记录','history',()=>showRuns(item)));content.append(node);
            }else{
                const home=make('div','la-schedule-home'),hero=make('div','la-schedule-hero');
                hero.append(icon('calendar-check'),make('h1','','安排任务'),make('p','la-management-description','Agent 可以帮你处理持续性任务，让你不必亲自动手。'));
                const suggestions=make('div','la-schedule-suggestions');
                for(const [symbol,name,description,kind,day] of [
                    ['🤖','AI 视频生成工具更新监测','Seedance、MiniMax 和豆包视频有重要功能或额度变化时，提醒我哪些更新值得关注','daily'],
                    ['🎨','30秒产品穿越广告进度追踪','每周整理镜头制作进展、待修画面问题及下一步修改优先级','weekly',0],
                    ['🎨','镜头保护膜主图项目追踪','每周汇总各机型主图的修改进度、规格疑点与交付风险','weekly',0],
                    ['📖','寻找周末读物','每周六给我发送一篇值得一读的文章。','weekly',5],
                    ['🏷️','价格提醒','每天查看我关注的商品价格，并在降价时提醒我。','daily'],
                    ['🎉','帮我安排周末','每周四给我推荐本地周末活动。','weekly',3]
                ]){
                    const suggestion=button(name,'',()=>editSchedule(null,{name,prompt:description,rule:{kind,time:'09:00',days:[day]}}),'la-schedule-suggestion');
                    suggestion.dataset.suggestion=name;suggestion.dataset.symbol=symbol;suggestion.append(make('span','la-schedule-suggestion-description',description));suggestions.append(suggestion);
                }
                home.append(hero,suggestions);content.append(home);
            }
            icons();
        }
        async function openTemplate(fragment){
            const value=JSON.parse(decodeURIComponent(fragment.slice('#schedule-template='.length)));
            if(typeof value.prompt!=='string'||!value.prompt.trim()||value.prompt.length>50000||typeof value.name!=='string'||!value.rule || typeof value.rule!=='object')throw new Error('任务模板无效。');
            if(value.timezone)new Intl.DateTimeFormat('zh-CN',{timeZone:value.timezone});
            await open('schedules');await editSchedule(null,{shared:true,name:value.name.slice(0,80),prompt:value.prompt,rule:value.rule,timezone:value.timezone,custom_rule:value.custom_rule===true});
        }
        function field(label,type,value) {const wrapper=make('label','la-management-field'),input=make(type==='textarea'?'textarea':'input');if(type!=='textarea')input.type=type;input.value=value ?? '';wrapper.append(make('span','',label),input);form.append(wrapper);return input;}
        function select(label,options,value) {const wrapper=make('label','la-management-field'),input=make('select');input.setAttribute('aria-label',label);for(const [key,text] of options){const option=make('option','',text);option.value=key;input.append(option);}input.value=value;wrapper.append(make('span','',label),input);form.append(wrapper);return input;}
        async function editSchedule(item=null,preset={}) {
            if(editing)return;editing=true;const currentPage=page;let skills=[];
            try {const [result,catalog]=await Promise.all([call('/plugins'),getSkills()]);plugins=result.plugins || [];skills=catalog || [];}
            finally {editing=false;}
            if(page!==currentPage || page!=='schedules')return;
            form.replaceChildren();formError.textContent='';editorTitle.textContent=item?'编辑任务':'设置定时任务';
            const createKey=item?null:(root.crypto?.randomUUID?.() || Date.now()+'-'+Math.random().toString(36).slice(2));
            const defaults=getSettings() || {},conversation=getConversation(),originalRule=item?.rule || preset.rule || {kind:'daily',time:'09:00'},rule=(item || preset).custom_rule?originalRule:editableRule(originalRule),project=(item?item.project_id:conversation?.local_project?.id) || '';
            const name=field('名称','text',item?.name || preset.name || ''),prompt=field('任务要求','textarea',item?.prompt || preset.prompt || '');prompt.required=true;name.maxLength=80;name.placeholder='根据任务说明自动命名';prompt.rows=4;prompt.placeholder='说明…';prompt.parentElement.classList.add('la-schedule-prompt');
            const mode=select('运行方式',[['independent','每次创建新聊天'],['followup','继续指定聊天']],item?.mode || 'independent');
            const targets=new Map();if(item?.conversation_id)targets.set(item.conversation_id,item.conversation_title || item.name);for(const chat of getChats())if(chat.id && !chat.archived)targets.set(chat.id,chat.title || '未命名聊天');if(conversation?.id)targets.set(conversation.id,conversation.title || '当前聊天');
            const conversationId=select('运行于',[['','选择当前聊天'],...targets],item?.conversation_id || conversation?.id || '');
            const conversationField=conversationId.parentElement;
            const projects=(getProjects() || []).map(p=>[p.id,p.name]);if(project && !projects.some(([id])=>id===project))projects.push([project,'已关联项目（当前不可用）']);
            const projectInput=select('项目',[['','不在项目中工作'],...projects],project),projectField=projectInput.parentElement;
            const executionEnvironment=select('运行环境',[['local','本地'],['worktree','工作树']],item?.execution_environment || 'local');
            const localEnvironment=select('初始化配置',[['','不使用初始化配置']],item?.local_environment?.config_path || '');
            const environmentNote=small('');localEnvironment.parentElement.append(environmentNote);
            let environmentChoices=[],environmentVersion=0,environmentLoading=false;
            async function loadEnvironments(selection=null) {
                const version=++environmentVersion;environmentLoading=true;environmentChoices=[];
                localEnvironment.replaceChildren();const empty=make('option','','不使用初始化配置');empty.value='';localEnvironment.append(empty);
                try {
                    const result=await call('/schedules/environment-options'+(projectInput.value?'?project_id='+encodeURIComponent(projectInput.value):''));
                    if(version!==environmentVersion)return;
                    environmentChoices=result.environments || [];
                    for(const entry of environmentChoices){const option=make('option','',entry.name);option.value=entry.config_path;localEnvironment.append(option);}
                    if(selection){const unchanged=environmentChoices.some(entry=>entry.config_path===selection.config_path && entry.config_revision===selection.config_revision);if(!unchanged){const option=make('option','','原配置已改变，请重新选择');option.value='__stale__';localEnvironment.append(option);}localEnvironment.value=unchanged?selection.config_path:'__stale__';}
                    environmentNote.textContent=result.git?'每次运行使用独立工作树。':'未选择 Git 项目时，在本地运行。';
                } catch(error) {if(version===environmentVersion)formError.textContent=error.message || '初始化配置读取失败。';}
                finally {if(version===environmentVersion){environmentLoading=false;updateFields();}}
            }
            projectInput.addEventListener('change',()=>loadEnvironments());
            const models=[...new Set([item?.model,defaults.model,...(getModels() || [])].filter(Boolean))];
            const providers=[...new Set([item?.provider,defaults.provider].filter(Boolean))];
            const provider=select('模型平台',providers.map(value=>[value,value]),item?.provider || defaults.provider || '');
            const model=select('模型',models.map(value=>[value,getModelLabel(value)]),item?.model || defaults.model || '');
            const effort=select('强度',[],'');
            const effortLabels=root.WorkbenchReasoningPicker?.labels || {};
            const supportedEfforts=()=>getReasoningModels()[model.value]?.options || [];
            function updateEfforts(value='') {
                const supported=supportedEfforts();effort.replaceChildren();
                for(const key of ['',...supported]){const option=make('option','',key?(effortLabels[key] || key):'模型默认');option.value=key;effort.append(option);}
                if(value && !supported.includes(value)){const option=make('option','',value+'（当前模型不支持，请重新选择）');option.value=value;effort.append(option);}
                effort.value=value;
            }
            updateEfforts(item ? item.reasoning_effort || '' : supportedEfforts().includes(defaults.reasoning_effort)?defaults.reasoning_effort:'');model.addEventListener('change',()=>updateEfforts());
            const skillOptions=skills.map(skill=>[skill.id,skill.title || skill.name || skill.id]);
            if(item?.skill_id && !skillOptions.some(([id])=>id===item.skill_id))skillOptions.push([item.skill_id,'已关联技能（当前不可用）']);
            const skill=select('使用技能',[['','不指定技能'],...skillOptions],item?.skill_id || '');
            const access=select('权限',[['configuration','继承配置'],['request_approval','请求批准'],['auto_review','帮我批准'],['full_access','完全访问权限']],item && item.permission_source!=='configuration' ? item.access_mode || 'auto_review' : 'configuration');
            const notificationPolicy=select('通知',[['','默认通知'],['failed_runs_only','仅失败时通知']],item?.notification_policy || '');
            const autoArchive=field('成功后自动归档','checkbox','');autoArchive.checked=item?.auto_archive===true;
            const kind=select('重复',[['once','仅一次'],['interval','固定间隔'],['daily','每天'],['weekdays','工作日'],['weekly','每周'],['monthly','每月'],['rrule','自定义']],rule.kind);
            const rawRule=field('重复规则（RRULE）','textarea',originalRule.text || 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0;BYSECOND=0');rawRule.rows=4;rawRule.maxLength=16000;
            const time=field('时间','time',rule.time || '09:00'),at=field('执行日期与时间（此计算机时区）','datetime-local',rule.at ? new Date(new Date(rule.at).getTime()-new Date(rule.at).getTimezoneOffset()*60000).toISOString().slice(0,16) : '');
            const intervalMinutes=rule.minutes || 60;
            const unit=select('间隔单位',[['1','分钟'],['60','小时'],['1440','天']],intervalMinutes%1440===0?'1440':intervalMinutes%60===0?'60':'1');
            const minutes=field('间隔','number',intervalMinutes/Number(unit.value));minutes.min='1';minutes.step='1';
            const days=make('fieldset','la-management-weekdays');days.append(make('legend','','执行星期'));const checks=[];
            ['周一','周二','周三','周四','周五','周六','周日'].forEach((label,index)=>{const wrap=make('label'),check=make('input');check.type='checkbox';check.checked=(rule.days || [0]).includes(index);checks.push(check);wrap.append(check,make('span','',label));days.append(wrap);});form.append(days);
            const timezone=field('时区','text',item?.timezone || preset.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai');timezone.required=true;
            const installed=plugins.filter(p=>p.installed && p.enabled && p.can_use || (item?.plugin_ids || []).includes(p.id)),pluginChecks=[];
            for(const id of item?.plugin_ids || [])if(!installed.some(plugin=>plugin.id===id))installed.push({id,name:id,can_use:false});
            if(installed.length){const group=make('fieldset','la-management-plugin-choices');group.append(make('legend','','使用插件'));for(const plugin of installed){const wrap=make('label'),check=make('input');check.type='checkbox';check.checked=(item?.plugin_ids || []).includes(plugin.id);pluginChecks.push([plugin.id,check]);wrap.append(check,make('span','',(plugin.name || plugin.id)+(plugin.can_use?'':'（当前不可用）')));group.append(wrap);}form.append(group);}
            const enabled=field('启用任务','checkbox','');enabled.checked=item?.enabled!==false;
            const basic=make('div','la-schedule-basic'),advanced=make('details','la-schedule-advanced'),advancedBody=make('div','la-schedule-advanced-body');advanced.open=false;
            advanced.append(make('summary','','高级'),advancedBody);
            const newChat=field('每次运行时都开启新聊天','checkbox','');
            newChat.checked=!!item && item.mode!=='followup' && !item.reuse_chat;
            const localDevice=field('在此电脑上运行','checkbox','');localDevice.checked=true;localDevice.disabled=true;
            localDevice.title='当前工作台在此设备执行任务';
            const monthday=field('日期','number',rule.monthday || 1);monthday.min='1';monthday.max='31';
            const timeRow=time.parentElement,zoneName=make('span','la-schedule-zone');
            zoneName.textContent=['Asia/Shanghai','Asia/Chongqing'].includes(timezone.value)?'中国时间':timezone.value;
            const timeGroup=make('div','la-schedule-time');timeGroup.append(zoneName,time);
            const clockPicker=compactButton('选择时间','chevron-down',()=>{
                const menu=make('div','la-clock-menu');menu.setAttribute('popover','auto');menu.setAttribute('role','listbox');menu.setAttribute('aria-label','候选时间');
                let focusOption;
                for(let n=0;n<1440;n+=15){
                    const clock=String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
                    const option=button(clock,'',()=>{time.value=clock;refreshSave();menu.hidePopover();clockPicker.focus();});
                    option.setAttribute('role','option');option.setAttribute('aria-selected',String(clock===time.value));menu.append(option);
                    if(!focusOption && clock>=time.value)focusOption=option;
                }
                timeGroup.append(menu);const box=clockPicker.getBoundingClientRect();
                menu.style.left=Math.max(4,box.right-132)+'px';menu.style.top=(root.innerHeight-box.bottom>235?box.bottom+3:Math.max(4,box.top-230))+'px';
                menu.addEventListener('toggle',event=>{if(event.newState==='closed')menu.remove();});
                menu.addEventListener('keydown',event=>{
                    const active=doc.activeElement;
                    if(event.key==='ArrowDown'||event.key==='ArrowUp'){
                        event.preventDefault();(event.key==='ArrowDown'?active.nextElementSibling:active.previousElementSibling)?.focus();
                    }
                });
                menu.showPopover();(focusOption || menu.lastElementChild).focus();
            });
            clockPicker.setAttribute('aria-haspopup','listbox');time.setAttribute('aria-label','时间');timeGroup.append(clockPicker);timeRow.append(timeGroup);
            const ruleRow=make('div','la-schedule-rule-row'),summary=make('span');
            function ruleSummary(){summary.textContent=ruleLabel({kind:'rrule',text:rawRule.value});}
            function customEditor(){
                const dialog=make('dialog','la-management-dialog la-rule-dialog'),draft=make('textarea'),error=small('');
                dialog.setAttribute('aria-label','编辑规则');draft.setAttribute('aria-label','重复规则');draft.value=rawRule.value;draft.maxLength=16000;
                const buttons=make('div','la-schedule-footer la-management-actions');
                buttons.append(button('取消','',()=>dialog.close()),button('保存','',async()=>{
                    try{await call('/schedules/preview-rule',{method:'POST',body:{text:draft.value,timezone:timezone.value}});
                        if(!dialog.open)return;rawRule.value=draft.value.trim();ruleSummary();refreshSave();dialog.close();
                    }catch(e){error.textContent=e.message;}
                },'la-management-button primary'));
                dialog.append(make('h2','','编辑规则'),draft,error,buttons);doc.body.append(dialog);
                dialog.addEventListener('close',()=>dialog.remove());dialog.showModal();draft.focus();
            }
            ruleSummary();ruleRow.append(summary,button('编辑规则','',customEditor));
            const hidden=make('div');hidden.hidden=true;
            const nameField=name.parentElement,promptField=prompt.parentElement;
            nameField.classList.add('la-schedule-name');nameField.hidden=!item && !preset.shared;
            for(const child of Array.from(form.children))hidden.append(child);
            basic.append(kind.parentElement,days,monthday.parentElement,timeRow,at.parentElement,minutes.parentElement,unit.parentElement,ruleRow);
            advancedBody.append(localDevice.parentElement,notificationPolicy.parentElement,newChat.parentElement,autoArchive.parentElement,projectField,conversationField,model.parentElement,effort.parentElement);
            form.append(nameField,promptField,basic,advanced,hidden);
            const modelRow=model.parentElement,effortRow=effort.parentElement,atRow=at.parentElement,minutesRow=minutes.parentElement,unitRow=unit.parentElement;
            function updateFields(){
                const continuing=!newChat.checked;
                mode.value=continuing && conversationId.value?'followup':'independent';
                executionEnvironment.disabled=mode.value==='followup';localEnvironment.disabled=environmentLoading;
                notificationPolicy.children[0].textContent=continuing?'重要更新':'所有运行';
                conversationField.hidden=!continuing || !item?.conversation_id;
                localDevice.parentElement.hidden=!!item?.conversation_id && continuing;
                autoArchive.parentElement.hidden=projectField.hidden=continuing;
                modelRow.hidden=effortRow.hidden=mode.value==='followup';
                timeRow.hidden=['once','interval','rrule'].includes(kind.value);atRow.hidden=kind.value!=='once';
                minutesRow.hidden=unitRow.hidden=kind.value!=='interval';days.hidden=kind.value!=='weekly';monthday.parentElement.hidden=kind.value!=='monthly';
                ruleRow.hidden=kind.value!=='rrule';
            }
            // A task created on the schedules home gets its own chat on its first run.
            if(!item?.conversation_id)conversationId.value='';
            newChat.addEventListener('change',updateFields);conversationId.addEventListener('change',updateFields);kind.addEventListener('change',updateFields);
            updateFields();loadEnvironments(item?.local_environment || null);
            const footer=make('div','la-management-actions la-schedule-footer');
            const cancel=item?button(item.enabled?'暂停':'恢复','',async()=>{await toggleSchedule(item);editor.close();}):button('取消','',()=>editor.close());
            const save=make('button','la-management-button primary',item?'保存':'创建');save.type='submit';footer.append(cancel,save);form.append(footer);
            const scheduleSignature=()=>JSON.stringify([kind.value,time.value,at.value,minutes.value,unit.value,monthday.value,checks.map(check=>check.checked),rawRule.value]);
            const originalSignature=scheduleSignature(),initialNewChat=newChat.checked,initialTarget=conversationId.value,initialModel=model.value,initialEffort=effort.value;
            const formSignature=()=>JSON.stringify([scheduleSignature(),name.value,prompt.value,newChat.checked,conversationId.value,model.value,effort.value,notificationPolicy.value,newChat.checked && autoArchive.checked,newChat.checked && projectInput.value]);
            const initialSignature=formSignature();
            function refreshSave(){save.disabled=!prompt.value.trim() || (!!item && formSignature()===initialSignature);}
            form.oninput=form.onchange=refreshSave;refreshSave();
            form.onsubmit=async event=>{
                event.preventDefault();if(editing)return;
                const nextRule={kind:kind.value};
                try {
                    if(!prompt.value.trim())throw new Error('请填写任务说明。');
                    if(kind.value==='rrule'){nextRule.text=rawRule.value.trim();if(!nextRule.text)throw new Error('请填写重复规则。');}
                    else if(kind.value==='once'){if(!at.value)throw new Error('请选择执行日期与时间。');nextRule.text='DTSTART:'+new Date(at.value).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z')+'\nRRULE:FREQ=DAILY;COUNT=1';}
                    else if(kind.value==='interval'){const count=Number(minutes.value)*Number(unit.value);if(!Number.isSafeInteger(Number(minutes.value))||!Number.isSafeInteger(count)||count<1)throw new Error('间隔必须为正整数。');nextRule.text='FREQ=MINUTELY;INTERVAL='+count;}
                    else {
                        if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(time.value))throw new Error('请填写有效的时间。');
                        const [hour,minute]=time.value.split(':').map(Number);
                        let frequency='FREQ=DAILY';
                        if(kind.value==='monthly'){
                            const day=Number(monthday.value);
                            if(!Number.isInteger(day)||day<1||day>31)throw new Error('请选择每月的日期。');
                            frequency='FREQ=MONTHLY;BYMONTHDAY='+day;
                        }else if(kind.value==='weekly'||kind.value==='weekdays'){
                            const selected=kind.value==='weekly'?weekCodes.filter((_,i)=>checks[i].checked):weekCodes.slice(0,5);
                            if(!selected.length)throw new Error('请至少选择一天。');
                            frequency='FREQ=WEEKLY;BYDAY='+selected.join(',');
                        }
                        nextRule.text=frequency+';BYHOUR='+hour+';BYMINUTE='+minute+';BYSECOND=0';
                    }
                    nextRule.kind='rrule';

                    if(mode.value!=='followup' && (!item || model.value!==initialModel || effort.value!==initialEffort) && effort.value && !supportedEfforts().includes(effort.value))throw new Error('此模型不支持当前思考强度，请重新选择。');
                    editing=true;save.disabled=cancel.disabled=editorClose.disabled=true;formError.textContent='';
                    const body={name:(name.value.trim() || prompt.value.trim().split(/\r?\n/)[0]).slice(0,80),prompt:prompt.value.trim(),mode:mode.value,conversation_id:mode.value==='followup'?conversationId.value:null,project_id:projectInput.value || null,provider:provider.value,model:model.value,reasoning_effort:effort.value || null,access_mode:access.value==='configuration'?'auto_review':access.value,plugin_ids:pluginChecks.filter(([,check])=>check.checked).map(([id])=>id),rule:item && scheduleSignature()===originalSignature?originalRule:nextRule,timezone:timezone.value,enabled:enabled.checked};
                    body.custom_rule=kind.value==='rrule';
                    body.reuse_chat=!newChat.checked && mode.value==='independent';
                    if(!newChat.checked)body.project_id=project || null;
                    body.execution_environment=newChat.checked?executionEnvironment.value:'local';
                    body.local_environment=null;
                    if(item && body.execution_environment===item.execution_environment && body.project_id===(item.project_id || null))body.local_environment=item.local_environment || null;
                    else if(body.execution_environment==='worktree' && localEnvironment.value){
                        if(environmentLoading)throw new Error('初始化配置正在读取，请稍候。');
                        const selected=environmentChoices.find(entry=>entry.config_path===localEnvironment.value);
                        if(!selected)throw new Error('请选择当前可用的初始化配置。');
                        body.local_environment={config_path:selected.config_path,config_revision:selected.config_revision};
                    }
                    body.notification_policy=notificationPolicy.value || null;
                    body.auto_archive=newChat.checked && autoArchive.checked;
                    body.permission_source=mode.value==='followup' || access.value==='configuration'?'configuration':'explicit';
                    if(createKey)body.idempotency_key=createKey;
                    body.skill_id=skill.value || null;
                    form.inert=true;
                    const payload=item?{name:body.name,prompt:body.prompt,rule:body.rule,custom_rule:body.custom_rule,notification_policy:body.notification_policy}:body;
                    if(item && (newChat.checked!==initialNewChat || conversationId.value!==initialTarget))Object.assign(payload,{mode:body.mode,reuse_chat:body.reuse_chat,conversation_id:body.conversation_id,auto_archive:body.auto_archive,execution_environment:body.execution_environment,local_environment:body.local_environment,permission_source:body.permission_source});
                    if(item && body.auto_archive!==(item.auto_archive===true))payload.auto_archive=body.auto_archive;
                    if(item && body.project_id!==(item.project_id || null))Object.assign(payload,{project_id:body.project_id,local_environment:body.local_environment});
                    if(item && model.value!==initialModel)payload.model=model.value;
                    if(item && (model.value!==initialModel || effort.value!==initialEffort))payload.reasoning_effort=body.reasoning_effort;
                    await call('/schedules'+(item?'/'+encodeURIComponent(item.id):''),{method:item?'PATCH':'POST',body:payload});await perform(()=>load());editor.close();
                } catch(error) {formError.textContent=error.message || '保存失败，请重试。';}
                finally {editing=false;form.inert=false;save.disabled=cancel.disabled=editorClose.disabled=false;}
            };
            showDialog(editor);if(item){name.focus();name.select?.();}else prompt.focus();icons();
        }
        editor.addEventListener('cancel',event=>{if(editing)event.preventDefault();});
        async function showRuns(item) {
            const version=++runsRevision;detailTitle.textContent=item.name+' · 运行记录';detailBody.replaceChildren(small('正在加载…'));showDialog(detail);
            let result;
            try {result=await call('/schedules/'+encodeURIComponent(item.id)+'/runs');}
            catch(error){if(version===runsRevision && detail.open){detailBody.replaceChildren(small(error.message || '加载失败，请关闭后重试。'));}return;}
            if(version!==runsRevision || !detail.open)return;
            detailBody.replaceChildren();
            if(!(result.runs || []).length)detailBody.append(small('还没有运行记录。'));
            for(const run of result.runs || []) {
                const row=card(RUN_STATUS[run.status] || run.status,run.error || run.reason);row.append(small((run.source==='manual'?'手动运行':'定时运行')+' · '+dateLabel(run.started_at || run.created_at)));
                if(run.archive?.state==='recovery_required')row.append(small('归档待核实：'+(run.archive.error || '请打开聊天检查原操作。')));
                else if(['chat_archived','done'].includes(run.archive?.state))row.append(small(run.archive.state==='done'?'已自动归档':'聊天已归档，正在等待工作区清理'));
                if(run.unread===true) {const marker=small('未读');marker.dataset.unreadRun=run.id;row.append(marker);}
                if(run.conversation_id)row.append(button('打开聊天','message-square',async()=>{
                    const api=getApi();detail.close();close();await onOpenConversation(run.conversation_id);
                    if(run.unread===true && getApi()===api && getConversation()?.id===run.conversation_id)
                        await api.call('/schedules/runs/read',{method:'POST',body:{id:run.id,read_state_revision:run.read_state_revision},refreshToken:false});
                }));detailBody.append(row);
            }icons();
        }
        function unreadCleared(event) {
            for(const result of event.detail?.results || [])if(result.kind==='schedule_run' && result.state==='cleared')
                for(const marker of detailBody.querySelectorAll('[data-unread-run]'))if(marker.dataset.unreadRun===result.id)marker.remove();
        }
        doc.defaultView?.addEventListener('sidebar-unreads-cleared',unreadCleared);
        async function openSkillLocations() {
            if(getApi()?.status?.capabilities?.skill_locations!==true)return;
            const version=++runsRevision,owner=getOwner();
            const active=()=>page==='plugins' && version===runsRevision && owner===getOwner() && detail.open;
            detailTitle.textContent='技能目录';detailBody.replaceChildren(small('正在读取…'));showDialog(detail);
            function render(value) {
                if(!active())return;
                detailBody.replaceChildren(small('选择已有技能文件夹后，当前工作台账户会记住位置。移除目录不会删除文件。'));
                const labels={user_agents:'个人技能（.agents）',user_legacy:'个人技能（旧目录）',extra:'额外技能',link_target:'允许技能引用的目录'};
                for(const [role,path] of Object.entries(value.managed_roots || {})) {
                    if(!(value.bindings || []).some(item=>item.role===role))detailBody.append(small((labels[role] || role)+'：'+path));
                }
                for(const binding of value.bindings || []) {
                    const row=card(labels[binding.role] || '技能目录',binding.canonical_path);
                    if(!binding.available)row.append(small('目录已移动或授权失效，请重新选择。'));
                    row.append(button('移除目录','minus',async()=>{
                        if(!active())return;
                        try {const next=await call('/skills/locations/'+encodeURIComponent(binding.id),{method:'DELETE',body:{revision:value.revision}});render(next);if(owner===getOwner())await onSkillsChange({owner,refresh:false});}
                        catch(error){if(active())throw error;}
                    }));detailBody.append(row);
                }
                const field=make('label','la-management-field'),select=make('select');
                for(const [role,label] of Object.entries(labels)){const option=make('option','',label);option.value=role;select.append(option);}
                select.value='user_agents';field.append(make('span','','目录用途'),select);detailBody.append(field);
                detailBody.append(button('选择并添加','folder-plus',async()=>{
                    if(!active())return;
                    try {
                        const chosen=await call('/skills/locations/select',{method:'POST',body:{role:select.value}});
                        if(!active() || !chosen.selection_id)return;
                        const next=await call('/skills/locations',{method:'POST',body:{selection_id:chosen.selection_id,revision:value.revision}});render(next);if(owner===getOwner())await onSkillsChange({owner,refresh:false});
                    } catch(error){if(active())throw error;}
                }),button('刷新目录','refresh-cw',async()=>{
                    if(!active())return;
                    try {render(await call('/skills/locations'));if(owner===getOwner())await onSkillsChange({owner,refresh:true});}catch(error){if(active())throw error;}
                }));icons();
            }
            try {render(await call('/skills/locations'));}catch(error){if(active())throw error;}
        }
        const pluginStyle={
            superpowers:['工作流程','list-checks'],browser:['工作流程','globe'],pdf:['文档与数据','file-text'],notebook:['文档与数据','notebook']
        };
        const pluginCategory=plugin=>plugin.category || pluginStyle[plugin.id]?.[0] || '其他插件';
        const pluginIcon=plugin=>pluginStyle[plugin.id]?.[1] || 'puzzle';
        function renderPluginSidebar(){
            sidebarTitle.textContent='自定义';sidebarBody.replaceChildren();
            const showPlugins=()=>{projectCatalog?.invalidate();importProject=projectSkills=null;pluginView='plugins';pluginFilter='all';selectedPlugin='';search.value='';renderPlugins();};
            sidebarBody.append(sidebarButton('插件','puzzle',showPlugins,pluginView==='plugins'&&!selectedPlugin),sidebarButton('技能','box',async()=>{pluginView='skills';selectedPlugin='';search.value='';await load();},pluginView==='skills'),make('h3','la-management-side-label','已安装'));
            const installed=plugins.filter(plugin=>plugin.installed);
            for(const plugin of installed)sidebarBody.append(sidebarButton(plugin.name || plugin.id,pluginIcon(plugin),()=>openPlugin(plugin),pluginView==='plugins'&&selectedPlugin===plugin.id));
        }
        function openPlugin(plugin){
            if(!selectedPlugin)catalogScroll=workspace.scrollTop;
            pluginView='plugins';selectedPlugin=plugin.id;renderPlugins();workspace.scrollTop=0;
            content.querySelector('.la-plugin-detail h2')?.focus();
        }
        function pluginAction(plugin,method,body,suffix=''){
            const owner=panelOwner;
            const active=()=>page==='plugins' && owner===panelOwner && owner===getOwner();
            return async()=>{
                if(!active())return;
                await call('/plugins/'+encodeURIComponent(plugin.id)+suffix,{method,...(body?{body}:{})});
                if(!active())return;
                const restoreFocus=selectedPlugin===plugin.id && doc.activeElement===doc.body;
                await load();
                if(restoreFocus && active() && selectedPlugin===plugin.id && doc.activeElement===doc.body)
                    content.querySelector('.la-plugin-detail .la-management-actions button:enabled')?.focus({preventScroll:true});
            };
        }
        function pluginControls(plugin,detail=false){
            const owner=panelOwner;
            if(!plugin.installed){
                const install=button('安装','plus',pluginAction(plugin,'POST',null,'/install'),detail?'la-management-button primary':'la-management-button icon-only');
                install.setAttribute('aria-label','安装 '+(plugin.name || plugin.id));install.title='安装 '+(plugin.name || plugin.id);install.disabled=plugin.status==='invalid_package';return install;
            }
            const menu=button(detail?'设置':'更多操作',detail?'settings':'ellipsis',()=>{
                if(page!=='plugins' || owner!==panelOwner || owner!==getOwner())return;
                const options=[];
                if(plugin.latest_version && plugin.latest_version!==plugin.version)options.push(['更新','download',pluginAction(plugin,'POST',null,'/install')]);
                options.push([plugin.enabled?'停用':'启用',plugin.enabled?'pause':'play',pluginAction(plugin,'PATCH',{enabled:!plugin.enabled})]);
                if(plugin.can_rollback || plugin.previous_version)options.push(['回滚版本','undo-2',pluginAction(plugin,'POST',null,'/rollback')]);
                const uninstall=pluginAction(plugin,'DELETE');
                options.push(['卸载','trash-2',async()=>{if(await confirm({title:'卸载插件',message:'卸载后新任务将不再使用此插件，已有成果保留。',confirmText:'卸载'}))await uninstall();}]);
                popup(menu,options);
            },detail?'la-management-button':'la-management-button icon-only');
            menu.setAttribute('aria-label',(detail?'设置 ':'更多操作 ')+(plugin.name || plugin.id));menu.setAttribute('aria-haspopup','menu');return menu;
        }
        function renderPluginDetail(plugin){
            const name=plugin.name || plugin.id,crumb=make('nav','la-plugin-crumb');crumb.setAttribute('aria-label','插件导航');
            const back=button('插件','',()=>{selectedPlugin='';renderPlugins();workspace.scrollTop=catalogScroll;const origin=Array.from(content.querySelectorAll('.la-plugin-card-open')).find(item=>item.dataset.pluginId===plugin.id);(origin || search).focus({preventScroll:true});});
            crumb.append(back,icon('chevron-right'),make('span','',name));
            const detail=make('section','la-plugin-detail'),head=make('div','la-plugin-detail-head'),copy=make('div','la-plugin-copy'),nameHeading=make('h2','',name);
            nameHeading.tabIndex=-1;copy.append(nameHeading);if(plugin.description)copy.append(make('p','la-management-description',plugin.description));
            const ops=make('div','la-management-actions');ops.append(pluginControls(plugin,true));
            if(plugin.can_use && onTryPlugin)ops.append(button('立即试用','messages-square',async()=>{
                const id=selectedPlugin,owner=panelOwner;
                if(await onTryPlugin(id,()=>page==='plugins' && selectedPlugin===id && owner===getOwner())){close();doc.getElementById?.('messageInput')?.focus();}
            },'la-management-button primary'));
            head.append(icon(pluginIcon(plugin)),copy,ops);detail.append(head,make('h3','','信息'));
            const info=make('dl','la-plugin-info');
            function field(label,value){if(value)info.append(make('dt','',label),make('dd','',value));}
            field('状态',PLUGIN_STATUS[plugin.status] || (plugin.installed?'已安装':'可安装'));field('类别',pluginCategory(plugin));field('版本',plugin.version);
            if(plugin.latest_version && plugin.latest_version!==plugin.version)field('可用版本',plugin.latest_version);
            field('许可',typeof plugin.license==='string'?plugin.license:plugin.license?.name);
            const lastUse=[...(getConversation()?.messages || [])].reverse().flatMap(message=>message.local_plugins || []).find(item=>item.id===plugin.id && item.version);
            field('当前聊天最近使用版本',lastUse?.version);
            const deps=plugin.dependencies;
            if(deps?.length)field('依赖',Array.isArray(deps)?deps.map(value=>typeof value==='string'?value:(value.name || value.id)+(value.available===false?'（缺失）':'')).join('、'):String(deps));
            const source=typeof plugin.source==='string'?plugin.source:plugin.source?.url;
            if(source && /^https?:\/\//i.test(source)){const url=make('a','la-management-source','查看来源');url.href=source;url.target='_blank';url.rel='noopener noreferrer';const dd=make('dd');dd.append(url);info.append(make('dt','','来源'),dd);}
            detail.append(info);if(plugin.reason || plugin.error)detail.append(small(plugin.reason || plugin.error));content.append(crumb,detail);
        }
        function renderPlugins() {
            content.dataset.page='plugins';content.replaceChildren();renderPluginSidebar();
            if(!plugins.some(plugin=>plugin.installed))sidebarBody.append(small('尚未安装插件'));
            const detailPlugin=pluginView==='plugins' && plugins.find(plugin=>plugin.id===selectedPlugin);
            heading.hidden=!!detailPlugin;
            if(detailPlugin){renderPluginDetail(detailPlugin);return;}
            selectedPlugin='';
            search.placeholder=pluginView==='skills'?'搜索技能':'搜索插件';search.setAttribute('aria-label',search.placeholder);
            title.textContent=pluginView==='skills'?'技能':'插件';add.hidden=pluginView==='skills';manageSkills.hidden=pluginView!=='skills';skillLocations.hidden=pluginView!=='skills' || getApi()?.status?.capabilities?.skill_locations!==true;if(search.parentElement!==actions)actions.replaceChildren(search,refresh,add,manageSkills,skillLocations);
            const grid=make('div','la-plugin-grid');
            if(pluginView==='skills') {
                content.append(small('技能为 Agent 提供可复用的任务说明。在技能管理中添加或编辑，聊天时按需使用。'));
                if(projectSkills && panelOwner===getOwner() && projectSkills.project.id===viewProject()?.id){
                    const {project,items=[],partial,error}=projectSkills;
                    content.append(make('h2','la-management-section-title',ui('项目技能','Project skills')+' · '+(project.name || project.path)));
                    const list=make('div','la-plugin-grid'),term=search.value.trim().toLowerCase();
                    for(const skill of items.filter(item=>[item.name,item.display_name,item.description,item.path].join(' ').toLowerCase().includes(term))){
                        const node=make('article','la-plugin-item'),body=make('div','la-plugin-copy');
                        node.dataset.projectSkill=skill.name;
                        body.append(make('h2','',skill.display_name),make('p','la-management-description',skill.description),small(skill.path));
                        if(!skill.enabled)body.append(small(ui('已停用','Disabled')));
                        node.append(icon('box'),body);list.append(node);
                    }
                    content.append(list);
                    if(error || partial)content.append(small(error || ui('未能读取完整的项目技能目录。','The project skill catalog is incomplete.')));
                    else if(!list.children.length)content.append(small(term?ui('没有匹配的项目技能。','No matching project skills.'):ui('此项目没有技能。','This project has no skills.')));
                }
                const filtered=skills.filter(skill=>[skill.title,skill.name,skill.description,skill.id].join(' ').toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase()));
                if(!filtered.length)content.append(small(search.value?'没有找到匹配的技能。':'还没有保存的对话技能。'));
                else content.append(make('h2','la-management-section-title','已保存'));
                for(const skill of filtered){const node=make('article','la-plugin-item'),body=make('div','la-plugin-copy');node.dataset.skillId=skill.id;body.append(make('h2','',skill.title || skill.name || skill.id),make('p','la-management-description',skill.description || '可在聊天中选择使用'));node.append(icon('box'),body,icon('check'));grid.append(node);}content.append(grid);return;
            }
            content.append(small('选择适合工作的插件。任务使用你选定的插件，安装和更新仅对后续任务生效。'));
            const filters=make('div','la-plugin-filters');filters.setAttribute('aria-label','插件筛选');
            for(const [value,label] of [['all','全部'],['installed','已安装'],['available','可添加']]){const filter=button(label,'',()=>{pluginFilter=value;selectedPlugin='';renderPlugins();},'la-plugin-filter');filter.setAttribute('aria-pressed',String(pluginFilter===value&&!selectedPlugin));filters.append(filter);}content.append(filters);
            const filtered=plugins.filter(item=>(pluginFilter==='all' || (pluginFilter==='installed'?item.installed:!item.installed)) && [item.name,item.description,item.id].join(' ').toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase()));
            if(!filtered.length)content.append(small(search.value?'没有找到匹配的插件。':pluginFilter==='available'?'当前目录中的插件均已安装。':'当前没有插件。'));
            const groups=new Map();
            for(const plugin of filtered){
                const category=pluginCategory(plugin);
                if(!groups.has(category)){
                    const group=make('section','la-plugin-category'),items=make('div','la-plugin-grid');group.append(make('h2','la-management-section-title',category),items);content.append(group);groups.set(category,items);
                }
                const name=plugin.name || plugin.id,node=make('article','la-plugin-item la-plugin-market-item'),open=button('','',()=>openPlugin(plugin),'la-plugin-card-open');
                node.dataset.pluginId=plugin.id;open.dataset.pluginId=plugin.id;open.setAttribute('aria-label',name);open.replaceChildren();
                const copy=make('span','la-plugin-copy');copy.append(make('strong','',name));
                if(plugin.description)copy.append(make('span','la-management-description',plugin.description));
                open.append(icon(pluginIcon(plugin)),copy);node.append(open,pluginControls(plugin));groups.get(category).append(node);
            }
        }
        async function openSchedule(id){
            await open('schedules');
            if(page!=='schedules' || !schedules.some(item=>item.id===id))return;
            selectedSchedule=id;pausedOpen=true;renderSchedules();
        }
        return {open,openTemplate,openSchedule,close,refresh:load,dispose(){close();doc.defaultView?.removeEventListener('sidebar-unreads-cleared',unreadCleared);for(const stop of navMotion)stop?.();panel.remove();editor.remove();detail.remove();for(const nav of Object.values(navButtons))nav.remove();}};
    }
    const exported={create,editableRule,ruleLabel,dateLabel};if(typeof module!=='undefined'&&module.exports)module.exports=exported;root.LocalAgentManagement=exported;
})(typeof window!=='undefined'?window:globalThis);
