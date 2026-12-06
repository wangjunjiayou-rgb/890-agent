(function(root) {
    'use strict';
    const KEY='890-agent-settings';
    const effortLabels={none:'无',minimal:'最低',low:'轻度',medium:'中度',high:'重度',xhigh:'极高',max:'最高',ultra:'Ultra',persistent:'持续'};
    const defaultEfforts=['low','medium','high','xhigh','ultra','persistent'];
    function normalizeEfforts(values){
        return Array.isArray(values)?Object.keys(effortLabels).filter(level=>values.includes(level)):[...defaultEfforts];
    }
    const defaults={review_delivery:'inline',git_commit_instructions:'',git_pr_instructions:'',git_pr_draft:false,git_branch_prefix:'codex/',followup_behavior:'steer',send_shortcut:'enter',default_model:'',default_reasoning_effort:'',default_access_mode:'full_access',default_workdir:'',default_file_opening:'workspace',default_terminal_location:'bottom',terminal_shell:'powershell',browser_show_full_url:false,local_thread_store_compression:false,custom_instructions:'',notifications:'background',permission_notifications:true,question_notifications:true,chat_font_size:14};
    const choices={review_delivery:['inline','detached'],followup_behavior:['steer','queue'],send_shortcut:['enter','multiline-mod-enter','mod-enter'],default_access_mode:['auto_review','request_approval','full_access'],default_file_opening:['workspace','system'],default_terminal_location:['bottom','right'],terminal_shell:['powershell','pwsh','cmd','git-bash'],default_reasoning_effort:['','none','minimal','low','medium','high','xhigh','max','ultra'],notifications:['off','background','always'],chat_font_size:[14,15,16,18,20]};
    defaults.dictation_sounds=true;
    defaults['browser-bookmarks-bar-visibility']='new-tab';
    choices['browser-bookmarks-bar-visibility']=['new-tab','always','never'];
    defaults['browser-annotation-screenshots-mode']='always';
    choices['browser-annotation-screenshots-mode']=['always','necessary'];
    defaults.confirm_before_close='keyboardOnly';
    defaults.default_workspace_full_view=false;
    defaults.show_bottom_panel_launcher=true;
    defaults.show_context_window_usage=true;
    choices.confirm_before_close=['never','keyboardOnly','always'];
    const shortcuts={
        settings:{field:'shortcut_settings',label:'打开设置',binding:'mod+,'},
        personalization:{field:'shortcut_personalization',label:'打开个性化设置',binding:'mod+shift+i',desktopBinding:''},
        keyboardShortcuts:{field:'shortcut_keyboard_shortcuts',label:'打开键盘快捷键',binding:'mod+/'},
        palette:{field:'shortcut_palette',label:'快捷操作面板',binding:'mod+shift+p'},
        search:{field:'shortcut_search',label:'搜索聊天',binding:'mod+k',desktopBinding:''},
        searchFiles:{field:'shortcut_search_files',label:'搜索文件',binding:'',desktopBinding:'mod+p'},
        toggleBottomPanel:{field:'shortcut_bottom_panel',label:'显示/隐藏底部面板',binding:'',desktopBinding:'mod+j'},
        toggleTerminal:{field:'shortcut_terminal',label:'打开终端',en:'Open terminal',alias:'显示/隐藏终端',binding:'mod+`',desktopBinding:'mod+`'},
        toggleFileTreePanel:{field:'shortcut_file_tree_panel',label:'显示/隐藏导航面板',binding:'mod+shift+e'},
        dictation:{field:'shortcut_composer_dictation',label:'语音听写',binding:'',desktopBinding:'mod+shift+d'},
        goToLine:{field:'shortcut_go_to_line',label:'转到文件行',binding:'',desktopBinding:'mod+l'},
        copyConversationPath:{field:'shortcut_copy_conversation_path',label:'复制对话路径',binding:'',desktopBinding:'mod+alt+shift+c'},
        copyWorkingDirectory:{field:'shortcut_copy_working_directory',label:'复制工作目录',binding:'',desktopBinding:'mod+shift+c'},
        openSideChat:{field:'shortcut_open_side_chat',label:'打开侧边聊天',binding:'',desktopBinding:'mod+alt+s'},
        openReviewTab:{field:'shortcut_open_review_tab',label:'打开“变更”选项卡',binding:'',desktopBinding:'mod+shift+g'},
        focusMainChat:{field:'shortcut_focus_main_chat',label:'聚焦主聊天输入框',binding:'shift+escape',desktopBinding:'alt+l',desktopMacBinding:''},
        find:{field:'shortcut_find',label:'在当前聊天中查找',binding:'mod+f'},
        newChat:{field:'shortcut_new_chat',label:'新聊天',binding:'mod+shift+o'},
        newProjectlessChat:{field:'shortcut_new_projectless_chat',label:'新建独立聊天',binding:'',desktopBinding:'mod+alt+o'},
        renameChat:{field:'shortcut_rename_chat',label:'重命名聊天',binding:'',desktopBinding:'mod+alt+r'},
        archiveChat:{field:'shortcut_archive_chat',label:'归档聊天',binding:'',desktopBinding:'mod+shift+a'},
        markUnread:{field:'shortcut_mark_unread',label:'标为未读',binding:'',desktopBinding:'mod+shift+u'},
        togglePin:{field:'shortcut_toggle_pin',label:'置顶/取消置顶聊天',binding:'',desktopBinding:'mod+alt+p'},
        toggleSidebar:{field:'shortcut_toggle_sidebar',label:'显示/隐藏侧边栏',binding:'mod+shift+s'},
        model:{field:'shortcut_model',label:'选择模型和思考强度',binding:'mod+shift+m'},
        recentModels:{field:'shortcut_recent_models',label:'最近使用的模型',binding:'alt+m'},
        project:{field:'shortcut_project',label:'选择项目',binding:'mod+alt+shift+o'},
        effortIncrease:{field:'shortcut_effort_increase',label:'提高思考强度',binding:''},
        effortDecrease:{field:'shortcut_effort_decrease',label:'降低思考强度',binding:''},
        effortCycle:{field:'shortcut_effort_cycle',label:'循环切换思考强度',binding:''},
        togglePlanMode:{field:'shortcut_toggle_plan_mode',label:'切换规划模式',binding:''},
        addFiles:{field:'shortcut_add_files',label:'添加文件',binding:'mod+u',desktopBinding:''},
        clearPrompt:{field:'shortcut_clear_prompt',label:'清除提示',binding:''}
    };
    for(const {field} of Object.values(shortcuts))defaults[field]='';
    const reservedShortcuts=new Set(['mod+a','mod+c','mod+f','mod+k','mod+s','mod+v','mod+x','mod+y','mod+z','mod+n','mod+o','mod+p','mod+r','mod+t','mod+w','mod+l','mod+shift+k','mod+shift+s','mod+shift+y','mod+shift+z','mod+shift+n','mod+shift+t','mod+shift+w','mod+shift+i','mod+shift+j','mod+shift+c']);
    for(const binding of ['f3','shift+f3','alt+left','alt+right','alt+space','mod+space','shift+space','mod+=','mod+plus','mod+shift+plus','mod+-','mod+0'])reservedShortcuts.add(binding);
    const arrowNames={ArrowLeft:'left',ArrowRight:'right',ArrowUp:'up',ArrowDown:'down'};
    const editingKeys={home:'Home',end:'End',pageup:'PageUp',pagedown:'PageDown',insert:'Insert',delete:'Delete',backspace:'Backspace',enter:'⏎',tab:'Tab'};
    const codeSymbols={Backquote:'`',Minus:'-',Equal:'=',BracketLeft:'[',BracketRight:']',Backslash:'\\',Semicolon:';',Quote:"'",Comma:',',Period:'.',Slash:'/',Space:' ',NumpadMultiply:'*',NumpadAdd:'+',NumpadSubtract:'-',NumpadDecimal:'.',NumpadDivide:'/'};
    let keyboardLayout;
    const singleStrokeActions=new Set(['palette','searchFiles','renameChat','copyWorkingDirectory','copyConversationPath']);
    const guardedFocus='input,textarea,select,button,a[href],[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="menu"],[role="listbox"],[role="tree"],[role="tablist"],[role="grid"],.xterm';
    const sequenceEvents=new WeakMap();
    const sequenceTimeout=1000;
    function validStroke(value){
        const parts=typeof value==='string' && /^(?:(mod)\+)?(?:(alt)\+)?(?:(shift)\+)?([^+]+)$/u.exec(value);
        if(!parts)return false;
        const key=parts[4];
        if(Object.hasOwn(editingKeys,key) || /^(?:left|right|up|down|space|plus|f(?:[1-9]|1\d|2[0-4]))$/.test(key) || /^[\p{P}\p{S}]$/u.test(key))return true;
        return value==='shift+escape' || /^[\p{L}\p{N}]$/u.test(key) && key===key.toLowerCase();
    }
    const desktopAliases={toggleSidebar:'mod+b',newChat:'mod+n',palette:'mod+k'};
    function desktopShortcuts(){
        try{return (root.top || root).WorkbenchDesktop?.conversationWindows===true;}catch(_){return false;}
    }
    function shortcutAvailable(action){
        return desktopShortcuts() || !['openReviewTab','openSideChat','toggleBottomPanel','copyWorkingDirectory','copyConversationPath'].includes(action);
    }
    function defaultShortcut(item){
        let binding=item.binding;
        if(desktopShortcuts()){
            const mac=item.desktopMacBinding!==undefined && /mac|iPhone|iPad/i.test(root.navigator?.userAgentData?.platform || root.navigator?.platform || '');
            binding=mac?item.desktopMacBinding:item.desktopBinding??binding;
        }
        return binding;
    }
    function shortcutList(value){return Array.isArray(value)?value:value?[value]:[];}
    function defaultBindings(action){
        return [defaultShortcut(shortcuts[action]),desktopShortcuts() && desktopAliases[action]].filter(Boolean);
    }
    function shortcutBindings(action,settings){
        const item=shortcuts[action],configured=settings?.[item.field];
        if(configured)return shortcutList(configured).filter(key=>typeof key==='string' && !sendKeyConflict(key,settings));
        return defaultBindings(action).filter(key=>!Object.values(shortcuts).some(other=>
            other!==item && shortcutList(settings?.[other.field]).includes(key)));
    }
    function sendKeyConflict(binding,settings){
        const first=binding.split(' ')[0];
        if(first==='mod+enter' || first==='enter' && settings?.send_shortcut!=='mod-enter')return '此快捷键已用于发送消息，请换一组按键。';
        return first==='enter' && desktopShortcuts()?'此快捷键已用于批准操作，请换一组按键。':'';
    }
    function keyError(action,binding){
        const strokes=typeof binding==='string'?binding.split(' '):[];
        if(!strokes.length || strokes.length>2 || !strokes.every(validStroke) ||
            strokes.length===2 && (singleStrokeActions.has(action) || strokes[0].includes('+')))return '请选择一个有效按键或组合。';
        if(strokes.length===2 && reservedShortcuts.has(strokes[0]))return '此首键已用于其他操作，请换一组按键。';
        if(desktopShortcuts() && binding==='shift+escape')return '此快捷键已用于清除所有未读标记，请换一组按键。';
        if(binding!==shortcuts[action].binding && binding!==shortcuts[action].desktopBinding && binding!==desktopAliases[action] && reservedShortcuts.has(binding))return '此快捷键已用于其他操作，请换一组按键。';
        return '';
    }
    function shortcutOwner(action,binding,settings){
        return Object.keys(shortcuts).find(id=>id!==action && shortcutBindings(id,settings).includes(binding));
    }
    function prefixError(action,key,settings,previous){
        for(const id of Object.keys(shortcuts)){
            for(const bound of shortcutBindings(id,settings)){
                if(id===action && bound===previous)continue;
                if(bound.startsWith(key+' ') || key.startsWith(bound+' '))return '此首键与“'+shortcuts[id].label+'”的快捷键冲突。';
            }
        }
        return '';
    }
    function shortcutError(action,binding,settings){
        if(!shortcuts[action])return '不支持此快捷操作。';
        for(const key of binding===''?defaultBindings(action):[binding]){
            const owner=shortcutOwner(action,key,settings);
            if(owner)return '此快捷键已用于'+shortcuts[owner].label+'，请换一组按键。';
            const error=keyError(action,key) || sendKeyConflict(key,settings);if(error)return error;
            const prefix=prefixError(action,key,settings);if(prefix)return prefix;
        }
        return '';
    }
    function shortcutFromEvent(event) {
        if(event.isComposing || event.keyCode===229 || event.repeat || event.ctrlKey && event.metaKey || event.getModifierState?.('AltGraph') || ['Dead','Process','Unidentified','AltGraph'].includes(event.key))return '';
        const code=event.code || '',logical=String(event.key || ''),base=keyboardLayout?.get(code) || (/^Key[A-Z]$|^Digit[0-9]$/.test(code)?code.slice(-1).toLowerCase():codeSymbols[code]);
        if(event.ctrlKey && event.altKey && !event.shiftKey && base && [...logical].length===1 && logical.toLowerCase()!==base.toLowerCase())return '';
        const resolved=event.altKey && base?base:event.shiftKey && (event.ctrlKey || event.metaKey) && /^Digit[0-9]$/.test(code)?code.slice(-1):logical;
        const key=arrowNames[resolved] || (resolved===' '?'space':resolved==='+'?'plus':resolved.toLowerCase());
        const binding=(event.ctrlKey || event.metaKey?'mod+':'')+(event.altKey?'alt+':'')+(event.shiftKey?'shift+':'')+key;
        return validStroke(binding)?binding:'';
    }
    function matchesShortcut(action,event,settings) {
        const item=shortcuts[action];
        if(!item || event.defaultPrevented || !shortcutAvailable(action))return false;
        const pressed=sequenceEvents.get(event) || shortcutFromEvent(event);
        if(!pressed || !shortcutBindings(action,settings).includes(pressed))return false;
        if(['toggleTerminal','openReviewTab'].includes(action) && pressed===item.desktopBinding && !event.ctrlKey && (Array.isArray(settings?.[item.field]) || !settings?.[item.field]))return false;
        if((Object.hasOwn(editingKeys,(event.key || '').toLowerCase()) || Object.hasOwn(arrowNames,event.key) || !event.ctrlKey && !event.metaKey && !event.altKey && [...(event.key || '')].length===1) &&
            event.target?.closest?.(guardedFocus))return false;
        return true;
    }
    const keyLabels={...editingKeys,mod:'Ctrl / ⌘',alt:'Alt',shift:'Shift',escape:'Esc',left:'←',right:'→',up:'↑',down:'↓',space:'Space',plus:'+'};
    function shortcutLabel(binding) {return binding?binding.split(' ').map(stroke=>stroke.split('+').map(part=>keyLabels[part] || part.toUpperCase()).join(' + ')).join(' '):'未设置';}
    function bindingLabel(action,key,settings){
        const item=shortcuts[action];
        if((desktopShortcuts() || action==='toggleTerminal') && key===item.desktopBinding && (!settings[item.field] || Array.isArray(settings[item.field]))){
            if(action==='toggleTerminal')return 'Ctrl + `';
            if(action==='openReviewTab')return 'Ctrl + Shift + G';
        }
        return shortcutLabel(key);
    }
    function editShortcut(action,mode,previous,key,settings,confirmedOwner){
        const field=shortcuts[action].field,bindings=shortcutBindings(action,settings);
        if(mode==='reset'){
            const error=shortcutError(action,'',{...settings,[field]:''});
            return error?{error}:{patch:{[field]:''}};
        }
        if(previous && !bindings.includes(previous) || mode==='set' && bindings.length)return {error:'快捷键已在另一个窗口中更改。'};
        if(mode==='remove')return {patch:{[field]:bindings.filter(value=>value!==previous)}};
        const error=keyError(action,key) || sendKeyConflict(key,settings);
        if(error)return {error};
        if(bindings.includes(key) && !(mode==='replace' && previous===key))return {error:'此操作已绑定该快捷键。'};
        const prefix=prefixError(action,key,settings,mode==='replace'?previous:null);
        if(prefix)return {error:prefix};
        const owner=shortcutOwner(action,key,settings);
        if(owner && owner!==confirmedOwner)return {owner};
        const next=mode==='replace'?bindings.map(value=>value===previous?key:value):[...bindings,key];
        const patch={[field]:next};
        if(owner)patch[shortcuts[owner].field]=shortcutBindings(owner,settings).filter(value=>value!==key);
        return {patch};
    }
    defaults.notification_sound='default';
    defaults.enabled_reasoning_efforts=defaultEfforts;
    function normalizeSound(value) {
        if(['default','classic','none'].includes(value))return value;
        if(typeof value?.name==='string' && value.name.length>0 && value.name.length<=255 &&
            /^890-custom-[a-f0-9]{64}\.wav$/.test(value.fileName))return {fileName:value.fileName,name:value.name};
        return 'default';
    }
    async function decodeNotificationSound(bytes) {
        const context=new root.OfflineAudioContext({numberOfChannels:2,length:1,sampleRate:48000});
        const audio=await context.decodeAudioData(new Uint8Array(bytes).buffer),channels=audio.numberOfChannels;
        if(![1,2].includes(channels) || !audio.length || audio.duration>=30)throw Error('请选择短于 30 秒的单声道或双声道声音。');
        const samples=new Uint8Array(audio.length*channels*2),pcm=new DataView(samples.buffer);
        for(let channel=0;channel<channels;channel++){
            const source=audio.getChannelData(channel);
            for(let i=0;i<source.length;i++){
                const value=Math.max(-1,Math.min(1,source[i]));
                pcm.setInt16((i*channels+channel)*2,value*(value<0?32768:32767),true);
            }
        }
        return {channels,samples};
    }
    function shouldSendOnEnter(mode,event,text) {
        if(event.altKey || event.shiftKey)return false;
        if(event.ctrlKey || event.metaKey)return true;
        return mode!=='mod-enter' && (mode!=='multiline-mod-enter' || !/[\r\n]/.test(text));
    }
    function normalize(value) {
        const result={...defaults};
        for(const [name,fallback] of Object.entries(defaults)) {
            const next=value?.[name];
            if(name==='enabled_reasoning_efforts')result[name]=normalizeEfforts(next ?? value?.['enabled-reasoning-efforts']);
            else if(name==='notification_sound')result[name]=normalizeSound(next);
            else if(typeof fallback==='boolean')result[name]=typeof next==='boolean'?next:fallback;
            else if(choices[name]) result[name]=choices[name].includes(next)?next:fallback;
            else if(typeof next==='string') result[name]=name==='git_branch_prefix'?next:next.slice(0,['custom_instructions','git_commit_instructions','git_pr_instructions'].includes(name)?8000:name==='default_workdir'?4096:128);
        }
        const counts=new Map();
        for(const [action,{field}] of Object.entries(shortcuts)){
            const raw=value?.[field];
            if(Array.isArray(raw))result[field]=[...new Set(raw.filter(key=>!keyError(action,key)))];
            else if(result[field] && keyError(action,result[field]))result[field]='';
            for(const key of shortcutList(result[field]))counts.set(key,(counts.get(key)||0)+1);
        }
        const prefixes=new Set();
        for(const key of counts.keys())if(key.includes(' '))prefixes.add(key.split(' ')[0]);
        const unique=key=>counts.get(key)===1 && !prefixes.has(key) && !(key.includes(' ') && counts.has(key.split(' ')[0]));
        for(const {field} of Object.values(shortcuts)){
            const bound=result[field];
            if(Array.isArray(bound))result[field]=bound.filter(unique);
            else if(bound && !unique(bound))result[field]='';
        }
        return result;
    }
    function createStore(host) {
        const listeners=new Set();
        // Older open workbenches rewrite their known fields when saving an unrelated setting.
        const localFields=['enabled_reasoning_efforts','default_workspace_full_view','show_bottom_panel_launcher','show_context_window_usage'];
        const fieldKey=field=>KEY+':'+field;
        function read(key){
            try{return JSON.parse(host.localStorage.getItem(key));}catch(_){return null;}
        }
        const legacy=read(KEY);
        for(const field of localFields){
            const previous=legacy?.[field] ?? (field==='enabled_reasoning_efforts'?legacy?.['enabled-reasoning-efforts']:undefined);
            if((field==='enabled_reasoning_efforts'?Array.isArray(previous):typeof previous==='boolean') && read(fieldKey(field))===null){
                try{host.localStorage.setItem(fieldKey(field),JSON.stringify(previous));}catch(_){}
            }
        }
        function get(){
            const values={...read(KEY)};
            for(const field of localFields){
                const stored=read(fieldKey(field));if(stored!==null)values[field]=stored;
            }
            return normalize(values);
        }
        const emit=()=>{const settings=get();for(const listener of listeners)listener(settings);host.dispatchEvent?.(new host.CustomEvent('agent-settings-change',{detail:{settings}}));};
        function set(patch){
            const settings=normalize({...get(),...patch}),writes=[],applied=[];
            for(const field of localFields){
                if(Object.hasOwn(patch,field))writes.push([fieldKey(field),settings[field]]);
            }
            if(Object.keys(patch).some(field=>!localFields.includes(field)))writes.push([KEY,settings]);
            try{
                for(const [key,value] of writes){
                    const old=host.localStorage.getItem(key);
                    host.localStorage.setItem(key,JSON.stringify(value));applied.push([key,old]);
                }
            }catch(error){
                for(const [key,old] of applied){if(old===null)host.localStorage.removeItem(key);else host.localStorage.setItem(key,old);}
                throw error;
            }
            emit();return settings;
        }
        host.addEventListener?.('storage',event=>{if(event.key===KEY || event.key===null || localFields.some(field=>fieldKey(field)===event.key))emit();});
        return {get,set,subscribe(listener){listeners.add(listener);return ()=>listeners.delete(listener);}};
    }
    function ensureChatReady(host,timeout=15000) {
        const frame=host.document.getElementById('frame-gpt-chat');if(!frame)return Promise.reject(new Error('聊天入口暂时不可用。'));
        const ready=()=>{try{const chat=frame.contentWindow;return chat?.location.origin===host.location.origin && chat.getAgentSettingsContext && chat.localAgentChat?.api && (frame.dataset.chatReady==='1' || chat.localAgentChat.available)?chat:null;}catch(_){return null;}};
        const existing=ready();if(existing){delete frame.dataset.settingsLoadFailed;return Promise.resolve(existing);}
        // A reloading iframe keeps the previous document's dataset until the new document reports ready.
        delete frame.dataset.chatReady;
        return new Promise((resolve,reject)=>{
            const cleanup=()=>{host.clearTimeout(timer);host.removeEventListener('message',message);frame.removeEventListener('load',loaded);frame.removeEventListener('error',failed);};
            const loaded=()=>{const chat=ready();if(chat){delete frame.dataset.settingsLoadFailed;cleanup();resolve(chat);}};
            const failed=()=>{frame.dataset.settingsLoadFailed='1';cleanup();reject(new Error('聊天服务未加载成功，请关闭设置后重试。'));};
            const message=event=>{if(event.origin===host.location.origin && event.source===frame.contentWindow && event.data?.type==='studio-chat-ready'){frame.dataset.chatReady='1';loaded();}};
            const timer=host.setTimeout(()=>{frame.dataset.settingsLoadFailed='1';cleanup();reject(new Error('聊天服务连接超时，请关闭设置后重试。'));},timeout);
            host.addEventListener('message',message);frame.addEventListener('load',loaded);frame.addEventListener('error',failed);
            if(!frame.getAttribute('src') || frame.dataset.settingsLoadFailed==='1'){delete frame.dataset.settingsLoadFailed;frame.src=frame.dataset.src;}
            loaded();
        });
    }
    function createConfiguration({document:doc,host=root,getContext,isCurrent=()=>true,notify=()=>{}}) {
        const make=(tag,className,text)=>{const node=doc.createElement(tag);node.className=className;if(text!==undefined)node.textContent=text;return node;};
        const element=make('div','agent-configuration'),header=make('div','agent-configuration-header'),title=make('h2','','配置'),open=make('button','agent-configuration-open','打开 config.toml');
        open.type='button';open.disabled=true;open.setAttribute('aria-label','打开 config.toml');
        const arrow=make('span','agent-configuration-arrow');arrow.setAttribute('aria-hidden','true');arrow.innerHTML='<svg viewBox="0 0 20 20" fill="none"><path d="M14.3349 13.3301V6.60645L5.47065 15.4707C5.21095 15.7304 4.78895 15.7304 4.52925 15.4707C4.26955 15.211 4.26955 14.789 4.52925 14.5293L13.3935 5.66504H6.66011C6.29284 5.66504 5.99507 5.36727 5.99507 5C5.99507 4.63273 6.29284 4.33496 6.66011 4.33496H14.9999L15.1337 4.34863C15.4369 4.41057 15.665 4.67857 15.665 5V13.3301C15.6649 13.6973 15.3672 13.9951 14.9999 13.9951C14.6327 13.9951 14.335 13.6973 14.3349 13.3301Z" fill="currentColor"/></svg>';open.append(arrow);header.append(title,open);
        const group=make('section','agent-settings-group'),row=make('div','agent-settings-row'),copy=make('div','agent-settings-copy'),path=make('p','agent-configuration-path'),status=make('p','agent-configuration-status','正在读取用户配置…');status.setAttribute('role','status');
        row.dataset.search='配置 configuration config.toml 用户配置文件';copy.append(make('div','agent-settings-row-title','用户配置文件'),path,status);row.append(copy);group.append(row);element.append(header,group);
        let stopped=false,sequence=0,controller=null,captured=null,config=null,targets=null,opening=false;
        const current=()=>!stopped && isCurrent() && captured && getContext()?.api===captured.api && getContext()?.owner===captured.owner && getContext()?.available===true;
        const helper=()=>host.ChatOpenTargets;
        function paint(){open.disabled=opening || !config || !targets || !helper()?.primary(targets);}
        async function load(){
            controller?.abort();controller=new host.AbortController();const ticket=++sequence;captured=getContext();config=null;targets=null;paint();path.textContent='';status.textContent='正在读取用户配置…';if(!current())return;
            try{const [value,apps]=await Promise.all([captured.api.call('/custom-file-handlers/config',{signal:controller.signal}),captured.api.call('/open-targets',{signal:controller.signal})]);
                if(ticket!==sequence || !current())return;
                if(typeof value?.config_path!=='string' || !value.config_path || typeof value.exists!=='boolean' || typeof value.revision!=='string')throw new Error('用户配置文件来源未能确认。');
                targets=helper().validate(apps);config=value;path.textContent=value.config_path;path.title=value.config_path;
                const warnings=Array.isArray(value.warnings)?value.warnings.filter(item=>typeof item==='string'):[];status.textContent=warnings.length?warnings.join('\n'):(value.exists?'已读取用户配置。':'配置文件尚未创建，打开时创建。');paint();
            }catch(error){if(ticket===sequence && current() && error.name!=='AbortError'){status.textContent=error.message || '未能读取用户配置。';notify(status.textContent,true);}}
        }
        open.addEventListener('click',async()=>{
            if(open.disabled || !current())return;const scope=captured,ticket=sequence,target=helper().primary(targets),expectedPath=config.config_path;opening=true;paint();status.textContent='正在打开配置文件…';
            try{const result=await scope.api.call('/custom-file-handlers/config/open',{method:'POST',refreshToken:false,body:helper().selection(target)});
                if(ticket!==sequence || !current())return;
                if(result?.config_path!==expectedPath || result.target_id!==target.id || result.state!==(target.id.startsWith('custom:')?'completed':'requested'))throw new Error('打开结果未确认，请检查目标应用。');
                status.textContent=result.message || '已请求打开 config.toml。';
            }catch(error){if(ticket===sequence && current()){status.textContent=[400,403,404,409].includes(error.status)?error.message:'打开结果未确认，请检查目标应用。';notify(status.textContent,true);}}
            finally{opening=false;if(ticket===sequence && current())paint();helper()?.announce(host,scope.owner);}
        });
        function dispose(){stopped=true;sequence++;controller?.abort();}
        return {element,load,dispose};
    }
    function createWorktreeSettings({document:doc,host=root,getContext,isCurrent=()=>true,notify=()=>{}}) {
        const make=(tag,className,text)=>{const node=doc.createElement(tag);node.className=className;if(text!==undefined)node.textContent=text;return node;};
        const button=(label,action,className='agent-settings-button')=>{const node=make('button',className,label);node.type='button';node.addEventListener('click',action);return node;};
        const element=make('div','agent-worktree-settings'),card=make('section','agent-settings-card'),status=make('p','agent-settings-status','正在读取工作树设置…'),effective=make('p','agent-worktree-effective');status.setAttribute('role','status');
        function row(title,description,control){const node=make('div','agent-settings-row'),copy=make('div','agent-settings-copy');copy.append(make('div','agent-settings-row-title',title),make('p','',description));node.append(copy,control);card.append(node);return copy;}
        const path=make('input','agent-worktree-root');path.type='text';path.setAttribute('aria-label','工作树根目录');path.placeholder='使用默认位置';
        row('工作树根目录','新工作树的保存目录。留空使用默认位置；更改后仅影响以后创建的工作树。',path);
        const upstream=button('',()=>change('upstream_refresh_mode',draft.upstream_refresh_mode==='never'?'best-effort':'never'),'agent-settings-switch');upstream.setAttribute('role','switch');upstream.setAttribute('aria-label','创建工作树前获取上游更新');
        row('创建工作树前获取上游更新','在创建新工作树前尝试获取上游更新；无法获取时使用已有 Git 状态。',upstream);
        const automatic=button('',()=>{if(!current() || automatic.disabled)return;if(draft.auto_cleanup_enabled){confirmation.hidden=false;confirm.focus();}else return change('auto_cleanup_enabled',true);},'agent-settings-switch');automatic.setAttribute('role','switch');automatic.setAttribute('aria-label','自动清理旧工作树');
        row('自动清理旧工作树','自动归档较旧的工作树并保留可恢复快照，避免长期占用磁盘空间。',automatic);
        const keep=make('input','agent-worktree-keep');keep.type='number';keep.min='1';keep.step='1';keep.inputMode='numeric';keep.setAttribute('aria-label','自动清理保留数量');
        const keepCopy=row('自动清理保留数量','',keep),keepDescription=keepCopy.children[1];
        const confirmation=make('div','agent-settings-confirm');confirmation.hidden=true;confirmation.setAttribute('role','group');confirmation.setAttribute('aria-label','确认关闭自动清理');confirmation.append(make('p','','关闭后需自行管理旧工作树和磁盘空间。已开始的归档会继续完成。是否关闭自动清理？'));
        const confirmationActions=make('div','agent-settings-inline-actions'),cancel=button('取消',()=>{confirmation.hidden=true;automatic.focus();}),confirm=button('关闭自动清理',()=>{if(!current() || confirm.disabled)return;confirmation.hidden=true;return change('auto_cleanup_enabled',false);});confirmationActions.append(cancel,confirm);confirmation.append(confirmationActions);
        const actions=make('div','agent-settings-inline-actions'),reload=button('重新读取',()=>load()),saveButton=button('保存更改',()=>save()),retry=button('重试原保存',()=>save(true));actions.append(reload,saveButton,retry);element.append(card,confirmation,effective,status,actions);
        let stopped=false,sequence=0,controller=null,captured=null,value=null,draft=null,pending=null,loading=false,saving=false,needsRead=false,storageError=false;const dirty=new Set();
        const enabled=c=>c?.available===true && typeof c.owner==='string' && c.owner.length>0 && c.api?.status?.capabilities?.managed_worktree_settings===true;
        const current=()=>!stopped && isCurrent() && captured && getContext()?.api===captured.api && getContext()?.owner===captured.owner && enabled(getContext());
        const storageKey=scope=>'890-worktree-settings-pending:'+encodeURIComponent(scope.owner);
        function validValues(v){return v && typeof v.worktree_root==='string' && typeof v.auto_cleanup_enabled==='boolean' && Number.isSafeInteger(v.keep_count) && v.keep_count>=1 && ['never','best-effort'].includes(v.upstream_refresh_mode) && Object.keys(v).length===4;}
        function validate(v){if(!v || !Number.isSafeInteger(v.revision) || v.revision<0 || !validValues(v.values) || typeof v.effective_root!=='string' || !v.effective_root || !['idle','queued','running','needs_attention'].includes(v.cleanup?.state) || typeof v.cleanup.pending!=='boolean' || !(v.cleanup.error===null || typeof v.cleanup.error==='string'))throw new Error('工作树设置来源未能确认。');return v;}
        function readPending(scope){const raw=host.sessionStorage.getItem(storageKey(scope));if(!raw)return null;const body=JSON.parse(raw);if(!body || Object.keys(body).length!==3 || !Number.isSafeInteger(body.revision) || body.revision<0 || !/^[A-Za-z0-9_-]{8,100}$/.test(body.operation_id) || !validValues(body.values))throw new Error('原保存记录无效，无法安全重试。');return body;}
        const values=()=>({worktree_root:draft.worktree_root.trim(),auto_cleanup_enabled:draft.auto_cleanup_enabled,keep_count:Number(draft.keep_count),upstream_refresh_mode:draft.upstream_refresh_mode});
        function message(text,error=false){status.textContent=text;status.classList.toggle('is-error',error);if(error)notify(text,true);}
        function paint(){
            const blocked=!current() || !value || loading || saving || !!pending || storageError;
            for(const node of [path,upstream,automatic,confirm])node.disabled=blocked;
            keep.disabled=blocked || !draft?.auto_cleanup_enabled;reload.disabled=!current() || loading || saving;saveButton.disabled=blocked || needsRead || !dirty.size;saveButton.hidden=!dirty.size || !!pending;retry.hidden=!pending;retry.disabled=!current() || loading || saving || storageError;
            if(draft){path.value=draft.worktree_root;keep.value=String(draft.keep_count);upstream.setAttribute('aria-checked',String(draft.upstream_refresh_mode==='best-effort'));automatic.setAttribute('aria-checked',String(draft.auto_cleanup_enabled));keepDescription.textContent=draft.auto_cleanup_enabled?'保留指定数量后，较旧且未受保护的工作树会自动归档，可从快照恢复。':'自动清理已关闭，保留数量仍会保存；重新开启时继续使用此值。';}
            effective.textContent=value?'当前新建目录：'+value.effective_root:'';
        }
        async function load(){
            if(saving)return;controller?.abort();controller=new host.AbortController();const ticket=++sequence,previous=captured;captured=getContext();loading=true;needsRead=false;confirmation.hidden=true;
            if(previous?.owner!==captured?.owner || previous?.api!==captured?.api){value=null;draft=null;pending=null;dirty.clear();}
            paint();if(!current()){loading=false;return;}
            message('正在读取工作树设置…');
            try{try{pending=readPending(captured);storageError=false;}catch(error){storageError=true;throw error;}const result=validate(await captured.api.call('/worktree-settings',{signal:controller.signal}));if(ticket!==sequence || !current())return;
                const kept=draft;value=result;draft={...result.values};for(const name of dirty)draft[name]=kept[name];if(pending){draft={...pending.values};for(const name of Object.keys(pending.values))dirty.add(name);}
                message(pending?'上次保存结果未确认，请重试原保存以核对结果。':dirty.size?'已读取最新设置，原输入已保留。确认后保存更改。':result.cleanup.error || ({idle:'已读取工作树设置。',queued:'自动清理已排队。',running:'自动清理正在进行。',needs_attention:'自动清理需要处理，请查看工作树列表。'}[result.cleanup.state]));
            }catch(error){if(ticket===sequence && current() && error.name!=='AbortError'){needsRead=true;message(error.message || '未能读取工作树设置。',true);}}
            finally{if(ticket===sequence && current()){loading=false;paint();}}
        }
        async function save(replay=false){
            if(!current() || loading || saving || storageError || !value || (pending && !replay) || (!pending && (needsRead || !dirty.size)))return;
            let body=pending;const scope=captured,ticket=sequence;
            try{if(!body){const next=values();if(!validValues(next))throw new Error('保留数量必须是大于或等于 1 的整数。');if(Object.keys(next).every(name=>next[name]===value.values[name])){draft={...next};dirty.clear();paint();return;}body={revision:value.revision,operation_id:host.crypto.randomUUID(),values:next};host.sessionStorage.setItem(storageKey(scope),JSON.stringify(body));pending=body;}}
            catch(error){message(error.message || '无法保存恢复记录，请检查浏览器存储权限。',true);paint();return;}
            saving=true;confirmation.hidden=true;message('正在保存工作树设置…');paint();
            try{const result=validate(await scope.api.call('/worktree-settings',{method:'POST',refreshToken:false,body}));if(result.revision!==body.revision+1 || Object.keys(body.values).some(name=>result.values[name]!==body.values[name]))throw new Error('保存回执与提交内容不一致，请核对原保存结果。');
                if(host.sessionStorage.getItem(storageKey(scope))===JSON.stringify(body))host.sessionStorage.removeItem(storageKey(scope));
                if(ticket!==sequence || !current())return;pending=null;dirty.clear();needsRead=false;
                if(replay){value=null;draft=null;saving=false;await load();return;}
                value=result;draft={...result.values};message('已保存工作树设置。'+(result.cleanup.error?' '+result.cleanup.error:''));
            }catch(error){if(ticket!==sequence || !current())return;
                if([400,403,404,409].includes(error.status)){host.sessionStorage.removeItem(storageKey(scope));pending=null;needsRead=error.status===409;message((error.message || '保存未被接受。')+(needsRead?' 请重新读取，原输入已保留。':''),true);}
                else message('保存结果未确认，原操作已保留；请重试原保存。',true);
            }finally{saving=false;if(ticket===sequence && current())paint();}
        }
        function change(name,next){if(!current() || loading || saving || pending || storageError || !value)return;draft[name]=next;dirty.add(name);paint();return save();}
        for(const [node,name] of [[path,'worktree_root'],[keep,'keep_count']]){node.addEventListener('input',()=>{if(node.disabled || !current())return;draft[name]=node.value;dirty.add(name);saveButton.hidden=false;saveButton.disabled=needsRead;});node.addEventListener('blur',()=>save());}
        path.addEventListener('keydown',event=>{if((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase()==='s'){event.preventDefault();return save();}});
        keep.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();return save();}});
        function dispose(){stopped=true;sequence++;controller?.abort();}
        paint();return {element,load,dispose};
    }
    function createMemorySettings({document:doc,host=root,getContext,isCurrent=()=>true,notify=()=>{}}) {
        const make=(tag,className,text)=>{const node=doc.createElement(tag);node.className=className;if(text!==undefined)node.textContent=text;return node;};
        const button=(label,action,className='agent-settings-button')=>{const node=make('button',className,label);node.type='button';node.addEventListener('click',action);return node;};
        const labels=[];
        function label(node,pair,attribute){
            const update=()=>{if(attribute)node.setAttribute(attribute,ui(...pair));else node.textContent=ui(...pair);};
            labels.push(update);update();return node;
        }
        const element=make('section','agent-memory-settings agent-settings-group'),card=make('div','agent-settings-card'),status=make('p','agent-settings-status');status.setAttribute('role','status');
        element.append(label(make('h3',''),['记忆','Codex memory']),card);
        function row(title,description,control){
            const node=make('div','agent-settings-row'),copy=make('div','agent-settings-copy');
            copy.append(label(make('div','agent-settings-row-title'),title),label(make('p',''),description));
            node.append(copy,control);node.dataset.search=[...title,...description].join(' ');card.append(node);
        }
        const enabled=button('',()=>change({enabled:!value.enabled}),'agent-settings-switch'),enableLabel=['启用记忆','Enable Codex memories'];
        enabled.setAttribute('role','switch');label(enabled,enableLabel,'aria-label');
        row(enableLabel,['在此电脑上从你的聊天中生成记忆，用于后续聊天。','Create memories from chats on this computer and use them to personalize future chats here.'],enabled);
        const external=button('',()=>change({disable_on_external_context:!value.disable_on_external_context}),'agent-settings-switch');
        const externalLabel=['允许从使用工具的聊天中生成记忆','Allow memories from tool-assisted chats'];
        external.setAttribute('role','switch');label(external,externalLabel,'aria-label');
        row(externalLabel,['从使用了 MCP 工具或网页搜索的聊天中生成记忆。','Generate memories from chats that used MCP tools or web search.'],external);
        const reset=label(button('',()=>{if(!current() || reset.disabled)return;confirmation.hidden=false;confirm.focus();}),['清空记忆','Delete']);
        row(['清空记忆','Delete Codex memories'],['删除已生成的记忆；聊天记录和文件会保留。','Delete generated memories on this computer. Your chats and files are kept.'],reset);
        const confirmation=make('div','agent-settings-confirm');confirmation.hidden=true;confirmation.setAttribute('role','group');
        label(confirmation,['确认清空记忆','Delete all Codex memories?'],'aria-label');
        confirmation.append(label(make('p',''),['确定清空此电脑上你的全部记忆？正在生成记忆的任务会先停止，清空后无法恢复。','Delete all memories on this computer? Active memory tasks will stop first. This cannot be undone.']));
        const actions=make('div','agent-settings-inline-actions'),cancel=label(button('',()=>{confirmation.hidden=true;reset.focus();}),['取消','Cancel']),confirm=label(button('',()=>change({},true)),['确认清空','Delete']);actions.append(cancel,confirm);confirmation.append(actions);
        const reload=label(button('',()=>load()),['重新读取','Retry']);element.append(confirmation,status,reload);
        let captured=null,value=null,loading=false,saving=false,stopped=false,sequence=0,controller=null,needsRead=false;
        const supported=c=>c?.available===true && typeof c.owner==='string' && !!c.owner && c.api?.status?.capabilities?.owner_memory===true;
        const current=()=>!stopped && isCurrent() && captured && supported(getContext()) && getContext().owner===captured.owner && getContext().api===captured.api;
        const unverified=['记忆设置来源未能确认。','Unable to verify the memory settings.'];
        let statusLabel=['正在读取记忆设置…','Loading memory settings…'];
        function validate(v){if(!v || Object.keys(v).length!==3 || typeof v.enabled!=='boolean' || typeof v.disable_on_external_context!=='boolean' || !/^[a-f0-9]{64}$/.test(v.revision))throw new Error(unverified[0]);return v;}
        function message(pair,error=false){
            const previous=status.textContent,wasError=status.classList.contains('is-error');
            statusLabel=pair;status.textContent=ui(...pair);status.classList.toggle('is-error',error);
            if(error)notify(status.textContent,true);else if(wasError)notify('',false,previous);
        }
        function refreshLanguage(){const previous=status.textContent;labels.forEach(update=>update());status.textContent=ui(...statusLabel);if(status.classList.contains('is-error'))notify(status.textContent,true,previous);}
        function paint(){
            const blocked=!current() || !value || loading || saving || needsRead;
            for(const node of [enabled,reset,confirm])node.disabled=blocked;
            external.disabled=blocked || !value.enabled;cancel.disabled=saving;reload.disabled=!current() || loading || saving;
            enabled.setAttribute('aria-checked',String(value?.enabled===true));external.setAttribute('aria-checked',String(value?.disable_on_external_context===false));
        }
        async function load(){
            if(saving)return;controller?.abort();controller=new host.AbortController();captured=getContext();const ticket=++sequence;value=null;needsRead=false;loading=true;confirmation.hidden=true;paint();
            if(!current()){loading=false;message(['当前服务尚不支持记忆，请在更新完成后重试。','Codex memory isn’t available on this computer.']);return;}
            message(['正在读取记忆设置…','Loading memory settings…']);
            try{const result=validate(await captured.api.call('/memory',{signal:controller.signal}));if(ticket!==sequence || !current())return;value=result;message(['已读取此电脑上你的记忆设置。','Memory settings loaded.']);}
            catch(error){if(ticket===sequence && current() && error.name!=='AbortError'){needsRead=true;message(error.message===unverified[0]?unverified:[error.message || '未能读取记忆设置。','Unable to load Codex memory settings.'],true);}}
            finally{if(ticket===sequence && current()){loading=false;paint();}}
        }
        async function change(patch,resetting=false){
            if(!current() || !value || loading || saving || needsRead || (resetting && confirmation.hidden))return;
            const scope=captured,ticket=sequence,body={...value,...patch,...(resetting?{confirm:true}:{})};saving=true;confirmation.hidden=true;paint();message(resetting?['正在停止记忆任务并清空记忆…','Stopping memory tasks and deleting memories…']:['正在保存记忆设置…','Saving memory settings…']);
            try{const result=validate(await scope.api.call(resetting?'/memory/reset':'/memory',{method:'POST',refreshToken:false,body}));if(ticket!==sequence || !current())return;
                if(result.enabled!==body.enabled || result.disable_on_external_context!==body.disable_on_external_context || result.revision===body.revision)throw new Error('记忆操作结果未确认。');value=result;message(resetting?['记忆已清空。','Codex memories deleted.']:['记忆设置已保存。','Memory settings saved.']);}
            catch(error){if(ticket===sequence && current()){
                needsRead=true;
                const uncertain=['操作结果未确认，请重新读取设置；不会自动重试清空。','The result could not be confirmed. Reload the settings. Memory deletion will not be retried automatically.'];
                const conflict=error.message?.includes('记忆任务尚未退出')?'Active memory tasks are still running. Deletion was stopped and memory is temporarily disabled. Retry later.':'Memory settings changed. Reload them and try again.';
                message(error.status===409?[error.message||'请重新读取记忆设置。',conflict]:uncertain,true);
            }}
            finally{saving=false;if(ticket===sequence && current()){paint();if(resetting)reset.focus();}}
        }
        function dispose(){stopped=true;sequence++;controller?.abort();}
        paint();refreshLanguage();return {element,load,dispose,refreshLanguage};
    }
    function archiveIndex(items,Fuse,untitled='无标题聊天'){
        const date=value=>Number.isFinite(value)&&Number.isFinite(new Date(value).getTime())?value:0;
        const rows=items.filter(item=>item.archived&&item.id).map(item=>{
            const project=item.local_project,title=item.title?.trim()||item.last_message?.trim()||untitled,label=project?.name||'';
            const created=date(item.created_at),updated=date(item.updated_at);
            return {id:item.id,title,generatedTitle:!item.title?.trim()&&!item.last_message?.trim(),project:project?.id||'',label,updated:updated||created,created:created||updated,snapshot:item.archive_snapshot,
                searchValues:[title,label,project?.path?.split(/[\\/]/).filter(Boolean).pop()||''].map(value=>value.normalize('NFC'))};
        });
        const finder=new Fuse(rows,{keys:['searchValues'],ignoreLocation:true,threshold:.4});
        function groups(query,sort,project){
            const term=query.trim().normalize('NFC'),grouped=new Map();
            for(const item of term?finder.search(term).map(hit=>hit.item):rows){
                if(project!==null&&project!==item.project)continue;
                if(!grouped.has(item.project))grouped.set(item.project,{id:item.project,label:item.label,items:[]});
                grouped.get(item.project).items.push(item);
            }
            const alphabetical=sort==='alphabetical';
            for(const group of grouped.values())group.items.sort((a,b)=>alphabetical?a.title.localeCompare(b.title)||b.updated-a.updated:b[sort]-a[sort]||a.title.localeCompare(b.title));
            return [...grouped.values()].sort((a,b)=>(alphabetical?0:b.items[0][sort]-a.items[0][sort])||a.label.localeCompare(b.label)||a.id.localeCompare(b.id));
        }
        return {rows,groups};
    }
    if(typeof module==='object' && module.exports) {module.exports={KEY,defaults,normalize,createStore,ensureChatReady,createConfiguration,createWorktreeSettings,createMemorySettings,archiveIndex,shortcuts,shortcutError,shortcutFromEvent,matchesShortcut,shortcutLabel,shouldSendOnEnter};return;}
    const keyboard=root.navigator?.keyboard;
    if(keyboard?.getLayoutMap){
        let layoutRevision=0;
        const updateLayout=async()=>{const revision=++layoutRevision;try{const map=await keyboard.getLayoutMap();if(revision===layoutRevision)keyboardLayout=map;}catch{if(revision===layoutRevision)keyboardLayout=undefined;}};
        updateLayout();keyboard.addEventListener?.('layoutchange',updateLayout);
    }
    function taskNotificationHost(){
        try{const host=root.top || root,bridge=host.WorkbenchDesktop;
            return host.location.origin===root.location.origin && bridge?.kind==='electron' && typeof bridge.showTaskNotification==='function' ? bridge : null;
        }catch(_){return null;}
    }
    const store=createStore(root);root.AgentSettings={...store,taskNotificationHost,desktopShortcuts,shouldSendOnEnter:(event,text)=>shouldSendOnEnter(store.get().send_shortcut,event,text),defaultTerminalLocation(){
        const settings=store.get();
        return settings.show_bottom_panel_launcher?settings.default_terminal_location:'right';
    },matchesShortcut:(action,event)=>matchesShortcut(action,event,store.get()),shortcutLabel(action){
        const settings=store.get(),bindings=shortcutBindings(action,settings);
        return bindings.map(key=>bindingLabel(action,key,settings)).join(' / ') || '未设置';
    }};
    function ui(chinese,english){return root.StudioI18n?.lang?.()==='en'?english:chinese;}
    const submitModifier=/mac|iPhone|iPad/i.test(root.navigator?.userAgentData?.platform || root.navigator?.platform || '')?'⌘':'Ctrl';
    function sendShortcutOptions() {
        return [['enter',ui('按 Enter 键','Enter')],
            ['multiline-mod-enter',ui('按 '+submitModifier+' + Enter 发送多行提示词',submitModifier+' + Enter for multiline prompts')],
            ['mod-enter',ui('始终按 '+submitModifier+' + Enter','Always '+submitModifier+' + Enter')]];
    }
    function mount() {
        const avatar=document.getElementById('agentProfileButton');if(!avatar)return;
        const desktopClose=typeof root.WorkbenchDesktop?.setWindowClosePreference==='function';
        if(desktopClose){
            const sync=settings=>root.WorkbenchDesktop.setWindowClosePreference(settings.confirm_before_close);
            sync(store.get());store.subscribe(sync);
            root.AgentSettings.confirmWindowClose=()=>new Promise(resolve=>{
                const prompt=document.createElement('dialog');prompt.className='agent-window-close';
                prompt.setAttribute('aria-labelledby','agent-window-close-title');
                const title=document.createElement('h2');title.id='agent-window-close-title';title.textContent=ui('确定要关闭窗口吗？','Close this window?');
                const label=document.createElement('label'),skip=document.createElement('input');
                skip.type='checkbox';label.append(skip,ui('不再询问','Don’t ask again'));
                const error=document.createElement('p');error.hidden=true;error.setAttribute('role','alert');
                const actions=document.createElement('div'),cancel=document.createElement('button'),confirm=document.createElement('button');
                cancel.type=confirm.type='button';cancel.textContent=ui('取消','Cancel');confirm.textContent=ui('关闭窗口','Close window');
                cancel.onclick=()=>prompt.close();
                confirm.onclick=()=>{
                    try{if(skip.checked)store.set({confirm_before_close:'never'});}
                    catch(_){error.textContent=ui('关闭偏好未能保存，请重试。','Couldn’t save the close preference. Try again.');error.hidden=false;return;}
                    prompt.close('confirmed');
                };
                prompt.addEventListener('close',()=>{const accepted=prompt.returnValue==='confirmed';prompt.remove();resolve(accepted);},{once:true});
                actions.append(cancel,confirm);prompt.append(title,label,error,actions);document.body.append(prompt);prompt.showModal();cancel.focus();
            });
        }
        const make=(tag,className,text)=>{const node=document.createElement(tag);if(className)node.className=className;if(text!==undefined)node.textContent=text;return node;};
        const button=(label,callback,className='agent-settings-button')=>{const node=make('button',className,label);node.type='button';node.addEventListener('click',callback);return node;};
        const icon=path=>{const node=make('span','agent-settings-icon');node.setAttribute('aria-hidden','true');node.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">'+path+'</svg>';return node;};
        const icons={general:'<circle cx="12" cy="12" r="3"/><path d="m9 3-1 3-3 1-2 3 2 3v4l4 1 2 3 3-2h4l1-4 2-3-2-3V5l-4-1-3-2z"/>',appearance:'<circle cx="12" cy="12" r="9"/><path d="M12 3v18"/>',notifications:'<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>',personalization:'<path d="m4 20 4-1L20 7a3 3 0 0 0-4-4L4 15zM14 5l5 5"/>',shortcuts:'<rect x="2" y="5" width="20" height="14" rx="3"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M10 13h.01M14 13h.01M18 13h.01M8 16h8"/>',archives:'<rect x="3" y="3" width="18" height="5" rx="1"/><path d="M5 8v12h14V8M10 12h4"/>','hooks-settings':'<path d="M12 3v11a5 5 0 1 1-10 0v-2l3 2m7-11 4 3-4 3"/>',plugins:'<path d="M9 3v4a3 3 0 1 0 6 0V3h6v6h-4a3 3 0 1 0 0 6h4v6h-6v-4a3 3 0 1 0-6 0v4H3v-6h4a3 3 0 1 0 0-6H3V3z"/>',browser:'<rect x="2.5" y="4" width="19" height="16" rx="4"/><path d="M6 7.5h.1m3 0h.1"/>'};
        icons.import='<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>';
        icons.voice='<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3"/>';
        icons.connections='<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a18 18 0 0 0 0 18 18 18 0 0 0 0-18"/>';
        icons.storage='<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>';
        icons.git='<circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M6 9v6M18 9a9 9 0 0 1-9 9"/>';
        icons.api='<circle cx="8" cy="15" r="5"/><path d="m12 11 8-8m-4 4 3 3m-6 0 3 3"/>';
        icons.data='<path d="M5 3h14l3 12v5H2v-5zM2 15h20M6 18h.01M10 18h.01"/>';
        icons.viewers='<path d="M5 3h9l5 5v13H5z"/><path d="M14 3v6h5"/>';icons.mcp=icons.plugins;icons.configuration=icons.general;icons.worktrees='<path d="M3 12h7l8-8M12 4h6v6m-6 2 6 6m-6 0h6v-6"/>';
        const sections=[['general','常规','General'],['notifications','通知','Notifications'],['import','导入','Import'],['appearance','外观','Appearance'],['archives','已归档聊天','Archived chats'],['voice','语音','Voice'],['storage','存储','Storage'],['configuration','配置','Configuration'],['personalization','个性化','Personalization'],['shortcuts','键盘快捷键','Keyboard shortcuts'],['data','数据管理','Data controls'],['plugins','插件','Plugins'],['viewers','Viewers','Viewers'],['browser','浏览器','Browser'],['api','API 设置','API settings'],['mcp','MCP 连接','MCP connections'],['hooks-settings','钩子','Hooks'],['connections','连接','Connections'],['git','Git','Git'],['worktrees','Worktrees','Worktrees']];
        avatar.addEventListener('click',()=>open());
        const dialog=make('dialog','agent-settings-dialog');dialog.setAttribute('data-settings-dialog','');dialog.setAttribute('closedby','any');
        const shell=make('div','agent-settings-shell'),nav=make('nav','agent-settings-nav'),content=make('main','agent-settings-content');
        const navTitle=make('h1'),search=make('input','agent-settings-search');search.type='search';
        const searchBox=make('div','agent-settings-search-box');searchBox.append(icon('<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/>'),search);
        const clearSearch=button('×',()=>{search.value='';updateSearch();search.focus();},'agent-settings-search-clear');
        clearSearch.hidden=true;searchBox.append(clearSearch);
        const searchResults=make('div','agent-settings-search-results');
        const groupLabels=[];
        function navGroup(zh,en){const node=make('p','agent-settings-nav-heading');groupLabels.push([node,zh,en]);return node;}
        const navList=make('div','agent-settings-nav-list');
        navList.append(searchResults,navGroup('个人','Personal'));
        nav.append(navTitle,searchBox,navList);
        const navButtons=new Map(),previousPages=[];let selected='general',terminalInfo=null,terminalLoading=null,returnFocus=null,openTargetPreference=null,configurationEntry=null,hooksEntry=null,worktreesEntry=null,memoryEntry=null,gitInstructionsSave=null,settingsRender=0;
        let appearanceView=null,refreshAppearance=null,refreshTerminalShell=null,refreshShortcuts=null,browserHistory=null;
        let followupControl=null,refreshEfforts=null,compressionControl=null,bottomPanelControl=null,contextUsageControl=null;
        let terminalLocationControl=null,launcherVisible=store.get().show_bottom_panel_launcher;
        store.subscribe(settings=>{
            const visibilityChanged=launcherVisible!==settings.show_bottom_panel_launcher;
            launcherVisible=settings.show_bottom_panel_launcher;
            if(dialog.open && visibilityChanged && selected==='general'){
                const focusLauncher=document.activeElement===bottomPanelControl;
                render();
                if(focusLauncher)bottomPanelControl?.focus();
            }
            if(dialog.open && visibilityChanged && selected!=='general')updateSearch();
            if(dialog.open)refreshEfforts?.();
            if(dialog.open)refreshShortcuts?.(settings);
            if(dialog.open && compressionControl?.isConnected)compressionControl.setAttribute('aria-checked',String(settings.local_thread_store_compression));
            if(dialog.open && bottomPanelControl?.isConnected)bottomPanelControl.setAttribute('aria-checked',String(settings.show_bottom_panel_launcher));
            if(dialog.open && contextUsageControl?.isConnected)contextUsageControl.setAttribute('aria-checked',String(settings.show_context_window_usage));
            if(dialog.open && terminalLocationControl?.isConnected){
                for(const item of terminalLocationControl.children)item.setAttribute('aria-pressed',String(item.value===settings.default_terminal_location));
            }
            if(dialog.open && followupControl?.isConnected && followupControl.value!==settings.followup_behavior)followupControl.value=settings.followup_behavior;
        });
        root.addEventListener('studio-appearance-change',()=>{if(dialog.open)refreshAppearance?.();});
        const navLabels=new Map();
        for(const [id] of sections){
            if(id==='plugins')navList.append(navGroup('集成','Integrations'));
            if(id==='hooks-settings')navList.append(navGroup('编码','Coding'));
            const item=button('',()=>{previousPages.length=0;selected=id;search.value='';render();},'agent-settings-nav-item');
            const label=make('span');item.append(icon(icons[id]),label);navLabels.set(id,label);navButtons.set(id,item);navList.append(item);
        }
        const pages=make('div','agent-settings-pages'),apiPanel=make('section','agent-settings-section agent-settings-api');
        const apiTitle=make('h2');apiPanel.hidden=true;apiPanel.append(apiTitle);
        function navigationText(){
            navTitle.textContent=ui('设置','Settings');
            avatar.title=navTitle.textContent;avatar.setAttribute('aria-label',avatar.title);
            dialog.setAttribute('aria-label',navTitle.textContent);
            search.placeholder=ui('搜索','Search');search.setAttribute('aria-label',ui('搜索设置','Search settings'));
            clearSearch.setAttribute('aria-label',ui('清除设置搜索','Clear settings search'));
            nav.setAttribute('aria-label',ui('设置分类','Settings categories'));
            for(const [node,zh,en] of groupLabels)node.textContent=ui(zh,en);
            for(const [id,zh,en] of sections)navLabels.get(id).textContent=ui(zh,en);
            apiTitle.textContent=navLabels.get('api').textContent;
        }
        let apiFrame=null,pendingApiModule='';
        content.append(pages,apiPanel);
        const status=make('p','agent-settings-status');status.setAttribute('role','status');status.hidden=true;
        content.append(status);shell.append(nav,content);dialog.append(shell);document.body.append(dialog);
        dialog.addEventListener('close',()=>{browserHistory?.dispose();browserHistory=null;memoryEntry?.dispose();memoryEntry=null;gitInstructionsSave?.();gitInstructionsSave=null;worktreesEntry?.dispose();worktreesEntry=null;openTargetPreference?.dispose();openTargetPreference=null;configurationEntry?.dispose();configurationEntry=null;hooksEntry?.dispose();hooksEntry=null;settingsRender++;syncApiVisibility();for(const node of content.querySelectorAll('select'))root.StudioSelect?.enhance(node)?.close();(returnFocus?.isConnected?returnFocus:avatar).focus();});
        const chat=()=>{const frame=document.getElementById('frame-gpt-chat');try{return frame?.contentWindow?.location.origin===location.origin?frame.contentWindow:null;}catch(_){return null;}};
        let chatLoading=null;const readyChat=()=>chatLoading || (chatLoading=ensureChatReady(root).finally(()=>{chatLoading=null;}));
        const context=()=>chat()?.getAgentSettingsContext?.() || {models:[],reasoningModels:{}};
        const layeredConfiguration=()=>context().configurationLayersAvailable===true && typeof root.AgentConfiguration?.create==='function';
        let viewerVisibilityKey='',viewerVisible=false,viewerVisibilityGeneration=0;
        function viewerContext(){
            const c=context(),api=chat()?.localAgentChat?.api;
            if(!root.AgentViewerSettings || !c.ownerId || c.viewerLocalHost!==true || api?.status?.capabilities?.mcp_viewers!==true)return null;
            const scope={conversation_id:c.conversationId || null,project_id:c.configurationProjectId || null};
            return {key:JSON.stringify([c.ownerId,scope.conversation_id,scope.project_id,c.configurationContextKey]),owner:c.ownerId,scope,api};
        }
        function viewerAvailability(prefs,ctx){
            if(viewerContext()?.key!==ctx.key)return;
            viewerVisibilityGeneration++;
            const was=viewerVisible;viewerVisible=root.AgentViewerSettings.hasChoices(prefs);
            if(dialog.open && was!==viewerVisible){
                if(selected==='viewers' && viewerVisible && !pages.querySelector('[data-viewer-preferences]'))render();
                else updateSearch();
            }
        }
        async function refreshViewerAvailability(force=false){
            const ctx=viewerContext(),key=ctx?.key || '';
            if(!force && key===viewerVisibilityKey)return;
            const ticket=++viewerVisibilityGeneration;
            if(key!==viewerVisibilityKey){viewerVisibilityKey=key;viewerVisible=false;updateSearch();}
            if(!ctx)return;
            try{
                const prefs=await ctx.api.call(root.AgentViewerSettings.endpoint);
                if(ticket===viewerVisibilityGeneration)viewerAvailability(prefs,ctx);
            }catch(_){/* Keep the last known visibility for this context. */}
        }
        function supportsSection(id){
            if(id==='viewers')return viewerVisible && viewerContext()?.key===viewerVisibilityKey;
            if(id==='import')return !!root.AgentProjectImport && chat()?.localAgentChat?.api?.status?.capabilities?.project_agent_import===true;
            if(id==='hooks-settings')return !!root.AgentHooks && chat()?.localAgentChat?.api?.status?.capabilities?.configuration_hooks===true;
            if(id==='voice')return chat()?.chatComposerDictation?.soundsAvailable===true;
            if(id==='worktrees')return context().managedWorktreesAvailable===true;
            if(id==='connections')return chat()?.chatRemoteFiles?.available?.()===true;
            if(id==='configuration')return layeredConfiguration() || context().customFileHandlersAvailable===true;
            return true;
        }
        // Only search descriptions of settings. Mounting panels to search them also
        // starts their data loaders and can dispose an editor with an unsaved draft.
        function searchCatalog(){
            const ctx=context(),caps=chat()?.localAgentChat?.api?.status?.capabilities || {};
            const hasOpener=ctx.openTargetPreferencesAvailable && root.ChatOpenTargets;
            return {
                general:[
                    ['批准策略','Approval policy','',layeredConfiguration()],['沙盒设置','Sandbox settings','',layeredConfiguration()],
                    ['新聊天默认权限','Default permissions for new chats','完全访问 full access',!layeredConfiguration()],
                    ['无项目任务文件夹','Folder for standalone chats','项目外聊天文件夹 work directory'],
                    ['默认文件打开应用','Default open target','默认应用 default app',!!hasOpener],
                    ['默认文件打开位置','Default file opening location','默认应用 default app',!hasOpener],
                    ['集成终端 Shell','Integrated terminal shell','PowerShell'],
                    ['语言','Language','应用界面语言 Language for the app UI',!!root.StudioI18n?.setPreference],
                    ['关闭窗口前确认','Confirm before closing window','关闭快捷键 Alt+F4',desktopClose],
                    ['默认使用完整视图','Open in full view by default'],
                    ['登录时启动','Launch at login','启动应用 startup apps',!!(root.WorkbenchDesktop?.getStartupStatus && root.WorkbenchDesktop?.openStartupSettings)],
                    ['底部面板','Bottom panel'],['默认终端位置','Default terminal location','底部 右侧 bottom right',launcherVisible],
                    ['自动归档不活跃的聊天','Auto-archive inactive chats'],['压缩本地保存的聊天历史记录','Compress local chat history'],
                    ['打开源许可证','Open source licenses','开源许可证 第三方声明 third-party notices'],
                    ['可用推理强度','Available reasoning efforts','',!!ctx.capturedConfigurationAvailable || Object.values(ctx.reasoningModels || {}).some(r=>r?.options?.length)],
                    ['显示上下文使用情况','Show context window usage','上下文用量 输入框 context usage'],
                    ['运行中发送消息','Follow-up behavior','补充当前任务 排队 steer queue'],['发送快捷键','Send shortcut','Enter 换行'],
                    ['新聊天默认模型','Default model for new chats','',!ctx.capturedConfigurationAvailable],['默认思考强度','Default reasoning effort','',!ctx.capturedConfigurationAvailable]
                ],
                import:[['从其他 AI 应用导入','Import from other AI apps','Claude Code Cursor 项目说明 技能 命令 project instructions skills commands AGENTS.md'],
                    ['导入聊天记录','Import chat sessions','Claude Code Cursor 会话 对话 conversations'+(caps.chat_import_cowork===true?' Claude Cowork':''),caps.chat_import===true],['导入历史','Import history'],
                    ['保持导入同步','Keep imports in sync','自动同步 sync automatic',caps.chat_import_sync===true],
                    ['要同步的内容','Content to sync','自定义类别 Customize categories',caps.chat_import_sync===true]],
                notifications:[['轮次完成通知','Turn completion notifications'],['启用权限通知','Enable permission notifications'],['启用问题通知','Enable question notifications'],
                    ['通知提示音','Notification sound','通知声音',!!root.WorkbenchDesktop?.chooseNotificationSound]],
                appearance:[['模式','Mode','明暗 light dark system theme'],['主题','Theme'],['强调色','Accent','Accent color'],['字体','Font'],['界面字号','UI font size'],
                    ['代码字体大小','Code font size'],['聊天字号','Chat font size'],['减少动态效果','Reduce motion'],['对比度','Contrast'],
                    ['差异标记','Diff markers','Diff indicators'],['使用指针光标','Use pointer cursors'],['界面缩放','Interface zoom'],
                    ['分别设置浅色和深色模式','Separate light and dark modes','Separate light and dark mode settings']],
                voice:[['听写提示音','Dictation sounds']],personalization:[['自定义指令','Custom instructions'],
                    ['启用记忆','Enable Codex memories','记忆 memory',caps.owner_memory===true],['允许从使用工具的聊天中生成记忆','Allow memories from tool-assisted chats','MCP 网页搜索 web search',caps.owner_memory===true],['清空记忆','Delete Codex memories','clear memory',caps.owner_memory===true]],
                shortcuts:Object.entries(shortcuts).filter(([action])=>shortcutAvailable(action)).map(([action,item])=>[item.label,item.en || item.label,[action,item.alias].filter(Boolean).join(' ')]),
                archives:[['已归档聊天','Archived chats','搜索已归档的聊天 取消归档 search archived chats restore unarchive chats']],
                storage:[['管理工作树','Manage worktrees','工作副本 cleanup working copies',ctx.managedWorktreesAvailable===true],['已归档的聊天','Archived chats','恢复或删除 restore or delete individual archived chats'],['素材与缓存','Media and cache','本机素材 缓存 回收站 trash']],
                browser:[['显示完整网址','Show full URLs','地址栏 address bar'],['批注截图','Annotation screenshots'],
                    ['书签','Bookmarks','',!!(caps.browser_bookmarks && root.WorkbenchBrowserBookmarks),'browser-bookmarks'],
                    ['书签栏','Bookmarks bar','',!!(caps.browser_bookmarks && root.WorkbenchBrowserBookmarks)],
                    ['浏览历史','Browsing history','browser history',caps.browser_history===true,'browser-history'],
                    ['下载历史','Download history','downloads',caps.browser_downloads===true,'browser-downloads'],
                    ['浏览数据','Browsing data','清除浏览数据 clear browsing data',caps.browser_clear_data===true]],
                data:[['存储管理','Storage management','素材 缓存 回收站 media cache trash']],
                api:[['API 设置','API settings','API key 密钥 跨境数据源 workbench providers']],
                viewers:[['文件','Files','查看器 扩展名 插件 viewer extension file handlers'],['网址','URLs','站点来源 links origin']],
                plugins:[['插件','Plugins','管理已安装的插件 installed plugins']],
                mcp:[['MCP 连接','MCP connections','添加服务器 测试工具 server tool connections']],
                configuration:[['配置','Configuration','config.toml'],...[
                    ['批准策略','Approval policy'],['沙盒设置','Sandbox settings'],['允许网络访问','Allow network access'],
                    ['网页搜索','Web search'],['输出详细程度','Model verbosity'],['推理摘要','Reasoning summary']
                ].filter(()=>layeredConfiguration())],
                'hooks-settings':[['钩子','Hooks','hook 生命周期 lifecycle 信任 配置 插件']],
                connections:[['SSH 文件主机','SSH file hosts','远程文件 remote files']],
                git:[['分支前缀','Branch prefix'],['审查位置','Review location'],['默认创建草稿 PR','Create draft PRs by default'],['提交指令','Commit instructions'],['Pull Request 指令','Pull request instructions']],
                worktrees:[['工作树根目录','Worktree root'],['自动清理保留数量','Number of worktrees to keep'],['自动清理旧工作树','Automatically clean up old worktrees'],['创建工作树前获取上游更新','Fetch upstream before creating a worktree']].filter(()=>caps.managed_worktree_settings===true)
            };
        }
        function updateSearch(){
            const query=search.value.trim().toLocaleLowerCase(),terms=query.split(/\s+/);
            const focused=searchResults.contains?.(document.activeElement)?document.activeElement.dataset.searchSection:null;
            clearSearch.hidden=!search.value;searchResults.hidden=!query;searchResults.replaceChildren();
            for(const [node] of groupLabels)node.hidden=!!query;
            for(const [id,item] of navButtons)item.hidden=!!query || !supportsSection(id);
            if(!query)return;
            const catalog=searchCatalog(),found=[];
            for(const [id,zh,en] of sections){
                if(!supportsSection(id))continue;
                const panel=ui(zh,en),panelTerms=zh+' '+en;
                let best;
                for(const [cn,eng,hints='',visible=true,route] of [[zh,en],...(catalog[id] || [])]){
                    if(!visible)continue;
                    const label=ui(cn,eng),name=label.toLocaleLowerCase(),titles=(cn+' '+eng).toLocaleLowerCase();
                    const words=(titles+' '+hints+' '+panelTerms).toLocaleLowerCase();
                    if(!terms.every(term=>words.includes(term)))continue;
                    const score=name===query?0:name.startsWith(query)?1:name.endsWith(query)?2:titles.includes(query)?3:4;
                    if(!best || score<best.score)best={id,label,panel,cn,eng,score,route};
                }
                if(!best && terms.length===1){
                    const name=panel.toLocaleLowerCase();
                    let position=0;
                    for(const letter of name){if(letter===query[position])position++;}
                    if(position===query.length)best={id,label:panel,panel,cn:zh,eng:en,score:5};
                }
                if(best)found.push(best);
            }
            for(const hit of found.sort((a,b)=>a.score-b.score)){
                const item=button('',()=>selectResult(hit),'agent-settings-nav-item agent-settings-search-result');
                item.dataset.searchSection=hit.id;if(hit.route)item.dataset.searchRoute=hit.route;
                if(hit.id===selected || hit.route && hit.route===selected)item.setAttribute('aria-current','page');
                const copy=make('span','agent-settings-result-label',hit.label);
                if(hit.label!==hit.panel){
                    copy.append(make('small','',hit.panel));
                    item.setAttribute('aria-label',hit.label+ui('，',', ')+hit.panel);
                }
                item.append(icon(icons[hit.id]),copy);searchResults.append(item);
                if(focused===hit.id)item.focus({preventScroll:true});
            }
            if(!found.length)searchResults.append(make('p','agent-settings-empty',ui('未找到结果','No results found')));
        }
        function selectResult(hit){
            previousPages.length=0;
            const destination=hit.route || hit.id;
            if(hit.route?.startsWith('browser-'))previousPages.push({section:'browser',key:hit.route,query:search.value,top:0,fromSearch:true});
            if(destination!==selected){selected=destination;notice('');render();}
            if(hit.id==='import'){
                // The import panel sets its visible headings when its sources mount.
                const ticket=settingsRender;
                queueMicrotask(()=>{if(dialog.open && settingsRender===ticket)focusSearchResult(hit);});
            }else focusSearchResult(hit);
        }
        function focusSearchResult(hit){
            const heading=selected==='api'?apiTitle:pages.querySelector('h2');
            const title=hit.label!==hit.panel && Array.from(pages.querySelectorAll('.agent-settings-row-title')).find(node=>[hit.cn,hit.eng].includes(node.textContent));
            const importHeading=hit.id==='import' && Array.from(pages.querySelectorAll('h3')).find(node=>node.textContent===hit.label && !node.closest('[hidden]'));
            const themeRow=hit.id==='appearance' && hit.eng==='Theme' && pages.querySelector('[data-appearance-theme="'+root.StudioAppearance.get().resolvedTheme+'"]');
            const target=themeRow || (title && title.closest('.agent-settings-row')) || importHeading || heading || (hit.route?.startsWith('browser-') && pages.querySelector('section'));
            if(target){
                for(let details=target.closest('details');details;details=details.parentElement.closest('details'))details.open=true;
                target.tabIndex=-1;target.focus({preventScroll:true});target.scrollIntoView({block:'nearest'});
            }
        }
        function notice(text,error=false){status.textContent=text;status.hidden=!text;status.classList.toggle('is-error',error);}
        function save(patch,announce=true){try{store.set(patch);notice(announce?ui('已保存','Saved'):'');return true;}catch(_){notice(ui('设置未能保存，请检查浏览器的本地存储权限后重试。','Couldn’t save settings. Check your browser’s local storage permissions and try again.'),true);return false;}}
        function pageLink(label,target,key){
            const control=button(label,()=>{
                previousPages.push({section:selected,query:search.value,top:content.scrollTop,key});
                selected=target;if(!target.startsWith('browser-'))search.value='';notice('');render();
                const heading=pages.querySelector('h2') || pages.querySelector('section');
                if(heading){heading.tabIndex=-1;heading.focus({preventScroll:true});}
            });
            control.dataset.settingsLink=key;
            return control;
        }
        function goBack(){
            const previous=previousPages.pop();
            if(!previous){dialog.close();return;}
            selected=previous.section;if(selected!=='browser')search.value=previous.query;notice('');render();content.scrollTop=previous.top;
            const trigger=previous.fromSearch && search.value.trim()
                ?searchResults.querySelector('[data-search-route="'+previous.key+'"]')
                :pages.querySelector('[data-settings-link="'+previous.key+'"]');
            (trigger||search).focus({preventScroll:true});
        }
        function backToBrowser(){
            if(!previousPages.length)previousPages.push({section:'browser',key:selected,top:0});
            goBack();
        }
        function openSourceLicenses(section){
            const ticket=settingsRender;
            const back=button('',goBack),title=make('h2'),subtitle=make('p','agent-settings-note');
            const status=make('p','agent-settings-note'),message=make('span'),retry=button('',load);
            const states={loading:['正在加载…','Loading…'],empty:['找不到第三方声明。','No third-party notices were found.'],failed:['无法读取第三方声明。','Couldn’t load third-party notices.']};
            let state='loading';
            section.refreshSettingsLanguage=()=>{
                back.textContent=ui('返回','Back');title.textContent=ui('打开源许可证','Open source licenses');
                subtitle.textContent=ui('本应用所含依赖项的第三方声明','Third-party notices for dependencies included in this app');
                message.textContent=ui(...states[state]);retry.textContent=ui('重试','Retry');retry.hidden=state!=='failed';
            };
            status.setAttribute('role','status');
            status.append(message,retry);section.append(back,title,subtitle,status);
            async function load(){
                state='loading';section.refreshSettingsLanguage();
                try{
                    const response=await root.fetch('/static/data/open-source-notices.txt',{cache:'no-cache'});
                    if(!response.ok && response.status!==404)throw Error('read');
                    const text=response.ok?await response.text():'';
                    if(ticket!==settingsRender)return;
                    if(!text.trim()){state='empty';section.refreshSettingsLanguage();return;}
                    const body=make('pre','agent-settings-license-text',text);status.replaceWith(body);
                }catch(_){
                    if(ticket!==settingsRender)return;
                    state='failed';section.refreshSettingsLanguage();
                }
            }
            load();
        }
        function row(group,title,description,control){const node=make('div','agent-settings-row'),copy=make('div','agent-settings-copy');copy.append(make('div','agent-settings-row-title',title));if(description)copy.append(make('p','',description));node.append(copy);if(control)node.append(control);node.dataset.search=(title+' '+description+' '+(control?.textContent || '')).toLocaleLowerCase();group.append(node);return node;}
        function group(section,title){const wrap=make('section','agent-settings-group');if(title)wrap.append(make('h3','',title));const card=make('div','agent-settings-card');wrap.append(card);section.append(wrap);return card;}
        function select(label,value,options,change){const node=make('select','agent-settings-select');node.setAttribute('aria-label',label);for(const [id,text,disabled]of options){const item=make('option','',text);item.value=String(id);item.disabled=!!disabled;node.append(item);}node.value=String(value);node.addEventListener('change',()=>change(node.value,node));const control=root.StudioSelect?.enhance(node);if(!control)return node;for(const name of ['value','disabled'])Object.defineProperty(control.element,name,{get:()=>node[name],set:value=>{node[name]=value;control.refresh();}});control.element.focus=()=>control.trigger.focus();return control.element;}
        const preference=(name,label,options,change)=>select(label,store.get()[name],options,(value,node)=>{if(change)change(value,node);else if(!save({[name]:name==='chat_font_size'?Number(value):value}))node.value=String(store.get()[name]);});
        async function route(section,options,stillCurrent){try{const frame=await readyChat();if(stillCurrent && !stillCurrent())return;if(!frame?.openAgentSettingsPanel)throw new Error('聊天正在加载，请稍后重试。');root.switchUI?.(document.querySelector('.nav-item[onclick*="gpt-chat"]'),'gpt-chat');const opened=await frame.openAgentSettingsPanel(section,options);if(options && opened===false)return;dialog.close();frame.focus();}catch(error){notice(error.message || '暂时无法打开，请重试。',true);}}
        const effortNames={none:'None',minimal:'Minimal',low:'Light',medium:'Medium',high:'High',xhigh:'Extra High',max:'Max',ultra:'Ultra',persistent:'Persistent'};
        function effortName(level){return ui(effortLabels[level] || level,effortNames[level] || level);}
        function reasoningVisibility(groupNode){
            const host=make('div','agent-effort-control'),menu=make('div','agent-effort-menu');
            const trigger=button('',()=>{},'agent-settings-button');
            menu.id='agent-effort-options';menu.popover='auto';menu.setAttribute('role','menu');
            trigger.setAttribute('aria-label',ui('可用推理强度','Available reasoning efforts'));trigger.setAttribute('aria-haspopup','menu');
            trigger.setAttribute('aria-expanded','false');trigger.setAttribute('popovertarget',menu.id);
            host.append(trigger,menu);
            const line=row(groupNode,ui('可用推理强度','Available reasoning efforts'),ui('选择在模型菜单中显示的推理强度。','Choose which reasoning efforts appear in the model menu.'),host);
            let catalog=[];
            const available=()=>{
                const records=Object.values(context().reasoningModels || {});
                return Object.keys(effortLabels).filter(level=>records.some(info=>info?.options?.includes(level)) ||
                    catalog.some(model=>model.visibility==='list' && model.reasoning_efforts.includes(level)));
            };
            let saving=false,loadingCatalog=Boolean(context().capturedConfigurationAvailable);
            function paint(){
                if(!line.isConnected)return;
                const levels=available(),enabled=store.get().enabled_reasoning_efforts;
                line.hidden=!levels.length;trigger.disabled=saving || loadingCatalog;const count=levels.filter(x=>enabled.includes(x)).length;trigger.textContent=ui('已选 '+count+' 项',count+' selected');
                if(!menu.matches(':popover-open'))return;
                menu.querySelectorAll('[data-effort]').forEach(item=>{
                    item.setAttribute('aria-checked',String(enabled.includes(item.dataset.effort)));
                    item.disabled=saving || item.dataset.effort==='persistent';
                });
            }
            async function apply(level){
                if(saving || level==='persistent')return;
                const frame=chat(),original=context(),enable=level?!store.get().enabled_reasoning_efforts.includes(level):false;
                const valid=()=>frame && frame===chat() && original.ownerId===context().ownerId;
                const update=async()=>{
                    if(!valid())return;
                    let current=store.get();
                    if(level && (!available().includes(level) || current.enabled_reasoning_efforts.includes(level)===enable))return;
                    let legacy={};
                    if(!enable && ['max','ultra'].includes(level)){
                        if(original.capturedConfigurationAvailable)await frame.resetHiddenDefaultEffort(level);
                        else if(current.default_reasoning_effort===level){
                            const fallback=context().reasoningModels?.[current.default_model]?.default;
                            if(fallback)legacy={default_reasoning_effort:fallback};
                        }
                    }
                    if(!valid())return;
                    current=store.get();
                    const next=level?(enable?[...current.enabled_reasoning_efforts,level]:current.enabled_reasoning_efforts.filter(x=>x!==level)):defaultEfforts;
                    store.set({...legacy,enabled_reasoning_efforts:next});notice(ui('已保存','Saved'));
                };
                saving=true;paint();
                try{if(root.navigator.locks)await root.navigator.locks.request(KEY+'-reasoning-efforts',update);else await update();}
                catch(error){notice(error.message || ui('推理强度设置未能保存。','Couldn’t save reasoning effort preferences.'),true);}
                finally{saving=false;paint();}
            }
            function item(label,level){
                const control=button(label,()=>{menu.hidePopover();apply(level);},'agent-effort-option');
                control.setAttribute('role',level?'menuitemcheckbox':'menuitem');
                if(level){
                    control.dataset.effort=level;control.disabled=saving || level==='persistent';
                    control.setAttribute('aria-checked',String(store.get().enabled_reasoning_efforts.includes(level)));
                }
                menu.append(control);
            }
            menu.addEventListener('beforetoggle',event=>{
                if(event.newState!=='open')return;
                menu.replaceChildren();item(ui('默认','Default'),null);available().forEach(level=>item(effortName(level),level));
                const bounds=trigger.getBoundingClientRect();menu.style.right=Math.max(8,root.innerWidth-bounds.right)+'px';
                if(root.innerHeight-bounds.bottom>=Math.min(310,available().length*34+45)){
                    menu.style.top=(bounds.bottom+4)+'px';menu.style.bottom='auto';
                }else{menu.style.bottom=(root.innerHeight-bounds.top+4)+'px';menu.style.top='auto';}
            });
            menu.addEventListener('toggle',event=>{const open=event.newState==='open';trigger.setAttribute('aria-expanded',String(open));paint();if(open)menu.querySelector('button')?.focus();});
            menu.addEventListener('keydown',event=>{
                if(event.key==='Escape'){
                    event.preventDefault();event.stopPropagation();menu.hidePopover();trigger.focus();return;
                }
                if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
                event.preventDefault();const buttons=Array.from(menu.querySelectorAll('button:enabled')),i=buttons.indexOf(document.activeElement);
                buttons[event.key==='Home'?0:event.key==='End'?buttons.length-1:(i+buttons.length+(event.key==='ArrowUp'?-1:1))%buttons.length]?.focus();
            });
            refreshEfforts=paint;line.hidden=!available().length;
            Promise.resolve().then(async()=>{
                paint();
                try{
                    const frame=await readyChat(),owner=frame.getAgentSettingsContext().ownerId;
                    if(!line.isConnected || !frame.getAgentSettingsContext().capturedConfigurationAvailable)return;
                    const result=await frame.readReasoningDefaults();
                    if(line.isConnected && frame===chat() && owner===context().ownerId){catalog=result?.models || [];paint();}
                }catch(_){}
                finally{loadingCatalog=false;paint();}
            });
        }
        let unsubscribeArchive;
        dialog.addEventListener('close',()=>{unsubscribeArchive?.();unsubscribeArchive=null;});
        function inactiveArchive(group){
            const label=ui('自动归档不活跃的聊天','Auto-archive inactive chats');
            let client, revision, loading=0, saving=false;
            const description=ui('将一段时间未活动的本地聊天归档','Archive local chats after a period of inactivity');
            const options=[[0,ui('永不','Never')],...[1,7,14,30,90].map(days=>[days,ui(days+' 天',days+(days===1?' day':' days'))])];
            const control=select(label,0,options,async days=>{
                if(!client?.current() || control.disabled)return;
                saving=true;control.disabled=true;
                try{await client.save(Number(days),revision);}
                catch(error){if(line.isConnected)notice(error.message,true);}
                finally{saving=false;await refresh();}
            });
            control.disabled=true;
            const line=row(group,label,description,control);
            async function refresh(){
                const sequence=++loading;
                if(!line.isConnected || saving)return;
                try{
                    const result=await client.read();
                    if(sequence!==loading || !line.isConnected)return;
                    control.value=result.days;revision=result.revision;control.disabled=!result.available;
                    line.querySelector('p').textContent=result.available?description:ui('当前系统无法读取本机空闲时间。','System idle time is unavailable.');
                }catch(error){if(sequence===loading && line.isConnected){control.disabled=true;line.querySelector('p').textContent=error.message;}}
            }
            Promise.resolve().then(async()=>{
                try{
                    const frame=await readyChat();
                    if(!line.isConnected)return;
                    client=frame.chatInactiveArchive;
                    if(!client){line.querySelector('p').textContent=ui('当前服务不支持自动归档。','This service doesn’t support automatic archiving.');return;}
                    const unsubscribe=client.subscribe(refresh);
                    root.addEventListener('focus',refresh);
                    unsubscribeArchive=()=>{unsubscribe();root.removeEventListener('focus',refresh);};
                    await refresh();
                }catch(error){if(line.isConnected)line.querySelector('p').textContent=error.message;}
            });
        }
        let languageControl=null,refreshLanguage=null;
        function languageRow(groupNode){
            const i18n=root.StudioI18n;
            if(!i18n?.preference || !i18n.setPreference)return;
            const label=ui('语言','Language'),host=make('div','agent-open-target studio-select');
            const trigger=button('',event=>{event.preventDefault();show();},'studio-select-trigger'),currentLabel=make('span','studio-select-label'),arrow=icon('<path d="m6 9 6 6 6-6"/>');
            arrow.className='studio-select-arrow';trigger.append(currentLabel,arrow);
            const popup=make('div','agent-open-target-menu'),input=make('input','agent-settings-search'),list=make('div');
            const choices=[['en','English','英语 English'],['zh','简体中文','简体中文 Chinese Simplified Chinese 中文']];
            popup.id='agent-language-popup';popup.popover='auto';list.id='agent-language-options';
            list.setAttribute('role','listbox');list.setAttribute('aria-label',label);
            trigger.setAttribute('aria-label',label);trigger.setAttribute('aria-haspopup','dialog');trigger.setAttribute('aria-controls',popup.id);trigger.setAttribute('popovertarget',popup.id);
            trigger.setAttribute('aria-expanded','false');popup.setAttribute('role','dialog');popup.setAttribute('aria-label',label);
            input.type='search';input.setAttribute('role','combobox');input.setAttribute('aria-autocomplete','list');
            input.setAttribute('aria-controls',list.id);input.setAttribute('aria-expanded','true');
            input.placeholder=ui('搜索语言','Search languages');input.setAttribute('aria-label',input.placeholder);
            popup.append(input,list);host.append(trigger,popup);languageControl=host;
            const autoLabel=ui('自动检测','Auto detect');
            const choicesWithAuto=[['auto',autoLabel,''],...choices];
            let filtered=[],highlight=0;
            function refresh(){
                const current=i18n.preference();
                currentLabel.textContent=choicesWithAuto.find(([id])=>id===current)?.[1] || autoLabel;
                for(const item of list.children)item.setAttribute('aria-selected',String(item.dataset.value===current));
            }
            function mark(index){
                highlight=index;
                Array.from(list.children).forEach((node,i)=>node.classList.toggle('is-active',i===index));
                input.setAttribute('aria-activedescendant',list.children[index].id);
            }
            function filter(){
                const query=input.value.trim().toLocaleLowerCase();
                filtered=choicesWithAuto.filter(([id,name,aliases])=>id==='auto' || (name+' '+aliases).toLocaleLowerCase().includes(query));
                list.replaceChildren();
                for(const [id,name] of filtered){
                    const item=button('',()=>choose(id),'agent-open-target-option studio-select-option');
                    const check=icon('<path d="m4 12 5 5 11-11"/>');check.className='studio-select-check';
                    item.append(make('span','studio-select-option-text',name),check);
                    item.id='agent-language-option-'+id;item.dataset.value=id;item.tabIndex=-1;
                    item.setAttribute('role','option');item.setAttribute('aria-selected',String(id===i18n.preference()));list.append(item);
                }
                const selected=filtered.findIndex(([id])=>id===i18n.preference());
                mark(query && filtered.length>1?1:Math.max(0,selected));
            }
            function place(){
                const rect=trigger.getBoundingClientRect(),bounds=popup.getBoundingClientRect();
                popup.style.left=Math.max(8,Math.min(rect.right-bounds.width,root.innerWidth-bounds.width-8))+'px';
                popup.style.top=Math.max(8,rect.bottom+bounds.height+4<=root.innerHeight-8?rect.bottom+4:rect.top-bounds.height-4)+'px';
            }
            function show(){
                if(popup.matches(':popover-open')){popup.hidePopover();return;}
                input.value='';filter();popup.showPopover();place();input.focus();
            }
            function choose(id){
                popup.hidePopover();trigger.focus({preventScroll:true});
                try{i18n.setPreference(id);refreshLanguage?.();}
                catch(error){notice(error.message || ui('未能保存界面语言。','Couldn’t save the language preference.'),true);}
            }
            trigger.addEventListener('keydown',event=>{if(event.key==='ArrowDown'){event.preventDefault();show();}});
            popup.addEventListener('toggle',event=>trigger.setAttribute('aria-expanded',String(event.newState==='open')));
            input.addEventListener('input',()=>{filter();place();});
            input.addEventListener('keydown',event=>{
                if(event.isComposing || event.keyCode===229)return;
                if(event.key==='Escape'){event.preventDefault();event.stopPropagation();popup.hidePopover();trigger.focus();return;}
                if(event.key==='Tab'){popup.hidePopover();trigger.focus();return;}
                if(event.key==='Enter'){event.preventDefault();choose(filtered[highlight][0]);return;}
                const next=event.key==='ArrowDown'?(highlight+1)%filtered.length:event.key==='ArrowUp'?(highlight+filtered.length-1)%filtered.length:null;
                if(next!==null){event.preventDefault();mark(next);}
            });
            row(groupNode,label,ui('应用界面语言','Language for the app UI'),host);
            refreshLanguage=refresh;refresh();
        }

        function general(section){
            const permissions=group(section,ui('权限','Permissions'));permissions.dataset.generalPermissions='';
            if(layeredConfiguration()){
                for(const [key,label,description] of [['approval_policy',ui('批准策略','Approval policy'),ui('选择智能体何时请求批准。','Choose when the agent asks for approval.')],['sandbox_mode',ui('沙盒设置','Sandbox settings'),ui('工作空间写入允许修改工作空间内的文件。完整访问权限允许修改工作空间以外的文件，可用范围由安装策略决定。','Workspace write allows changes to files in the workspace. Full access allows changes outside the workspace. Availability depends on installation policy.')]]){
                    const show=button(ui('查看配置','View configuration'),()=>{selected='configuration';search.value='';render();const field=pages.querySelector('[data-key="'+key+'"]');if(field){field.tabIndex=-1;field.focus();}});
                    show.setAttribute('aria-label',ui('查看'+label+'配置','View configuration for '+label));row(permissions,label,description,show);
                }
            }else{
            row(permissions,ui('新聊天默认权限','Default permissions for new chats'),ui('仅用于新聊天，已有任务继续使用原来的权限。','Existing tasks keep their current permissions.'),preference('default_access_mode',ui('新聊天默认权限','Default permissions for new chats'),[['auto_review',ui('帮我批准','Approve for me')],['request_approval',ui('请求批准','Request approval')],['full_access',ui('完全访问权限','Full access')]],(value,node)=>{
                if(value!=='full_access'){save({default_access_mode:value});return;}
                node.value=store.get().default_access_mode;
                const confirm=make('div','agent-settings-confirm');confirm.setAttribute('role','group');confirm.setAttribute('aria-label',ui('确认完全访问权限','Confirm full access'));confirm.append(make('p','',ui('完全访问可读取和修改当前账户可访问的文件、运行命令及访问网络，不会逐项请求批准。是否将它设为新聊天默认权限？','Full access can read and modify files available to your account, run commands, and access the network without asking for each action. Use it by default for new chats?')));
                const actions=make('div','agent-settings-inline-actions');actions.append(button(ui('取消','Cancel'),()=>{confirm.remove();node.focus();}),button(ui('确认完全访问','Confirm full access'),()=>{if(save({default_access_mode:'full_access'})){node.value='full_access';confirm.remove();node.focus();}}));confirm.append(actions);permissions.querySelector('.agent-settings-confirm')?.remove();permissions.append(confirm);
            }));
            }
            const ordinary=group(section,ui('常规','General')),path=make('div','agent-settings-path-control'),value=make('span','agent-settings-path',store.get().default_workdir || ui('使用工作台默认位置','Use the default workbench location'));value.title=store.get().default_workdir;
            const choose=button(ui('更改','Change'),async()=>{choose.disabled=true;notice(ui('请在系统窗口中选择文件夹…','Choose a folder in the system dialog…'));try{const api=(await readyChat()).localAgentChat.api;const result=await api.call('/select-folder',{method:'POST',body:{path:store.get().default_workdir}});if(result.path && save({default_workdir:result.path})){value.textContent=result.path;value.title=result.path;}else notice('');}catch(error){notice(error.message,true);}finally{choose.disabled=false;}});
            path.append(value,choose,button(ui('重置','Reset'),()=>{if(save({default_workdir:''})){value.textContent=ui('使用工作台默认位置','Use the default workbench location');value.title='';}}));row(ordinary,ui('无项目任务文件夹','Folder for standalone chats'),ui('没有绑定项目的新聊天在这里保存工作文件。','New chats outside a project save their working files here.'),path);
            if(context().openTargetPreferencesAvailable && root.ChatOpenTargets){
                const ticket=settingsRender;openTargetPreference=root.ChatOpenTargets.createPreference({document,getContext:()=>({api:chat()?.localAgentChat?.api,owner:context().ownerId}),isCurrent:()=>dialog.open && ticket===settingsRender && context().openTargetPreferencesAvailable,notify:notice});
                row(ordinary,ui('默认文件打开应用','Default open target'),ui('文件和文件夹默认使用的应用。','Where files and folders open by default'),openTargetPreference.element);const control=openTargetPreference;Promise.resolve().then(()=>{if(ticket===settingsRender)control.load();});
            }else row(ordinary,ui('默认文件打开位置','Default file opening location'),ui('选择项目文件时使用的打开方式。','Choose how project files open.'),preference('default_file_opening',ui('默认文件打开位置','Default file opening location'),[['workspace',ui('工作台','Workbench')],['system',ui('默认应用','Default app')]]));
            const shell=preference('terminal_shell',ui('集成终端 Shell','Integrated terminal shell'),[]);
            const shellRow=row(ordinary,ui('集成终端 Shell','Integrated terminal shell'),ui('仅用于新建的终端，不影响已经打开的终端。','Choose which shell opens in new integrated terminals.'),shell);
            const shellSelect=shellRow.querySelector('select');
            refreshTerminalShell=()=>{
                const value=store.get().terminal_shell,shells=terminalInfo?.shells || [];
                const options=shells.map(item=>[item.id,item.label,false]);
                if(!options.some(([id])=>id===value))options.unshift([value,terminalInfo?ui('当前选择不可用','Current selection unavailable'):ui('正在检测…','Detecting…'),true]);
                const existing=[...shellSelect.options];
                if(existing.length!==options.length || options.some(([id,text,disabled],i)=>existing[i].value!==id || existing[i].textContent!==text || existing[i].disabled!==disabled)){
                    shellSelect.replaceChildren(...options.map(([id,text,disabled])=>{const option=make('option','',text);option.value=id;option.disabled=disabled;return option;}));
                }
                if(shellSelect.value!==value)shellSelect.value=value;
                const disabled=!terminalInfo?.available || !shells.length;if(shell.disabled!==disabled)shell.disabled=disabled;
                shellRow.querySelector('p').textContent=terminalInfo?.reason || ui('仅用于新建的终端，不影响已经打开的终端。','Choose which shell opens in new integrated terminals.');
                shellRow.dataset.search=shellRow.textContent.toLocaleLowerCase();
            };
            refreshTerminalShell();
            languageRow(ordinary);
            if(desktopClose)row(ordinary,ui('关闭窗口前确认','Confirm before closing window'),ui('选择“始终”时，Alt+F4 和窗口关闭按钮也会询问。','Always also asks before closing with Alt+F4 or the window close button.'),preference('confirm_before_close',ui('关闭窗口前确认','Confirm before closing window'),[['never',ui('从不','Never')],['keyboardOnly',ui('仅关闭快捷键','Close shortcut only')],['always',ui('始终','Always')]]));
            const full=button('',()=>{
                const enabled=!store.get().default_workspace_full_view;
                if(save({default_workspace_full_view:enabled}))full.setAttribute('aria-checked',String(enabled));
            },'agent-settings-switch');
            full.setAttribute('role','switch');full.setAttribute('aria-label',ui('默认使用完整视图','Open in full view by default'));
            full.setAttribute('aria-checked',String(store.get().default_workspace_full_view));
            row(ordinary,ui('默认使用完整视图','Open in full view by default'),ui('在新聊天中以完整视图打开内容标签页','Open content tabs in full view in new chats'),full);
            const startup=root.WorkbenchDesktop;
            if(typeof startup?.getStartupStatus==='function' && typeof startup.openStartupSettings==='function'){
                const open=button(ui('打开“启动应用”','Open Startup Apps'),async()=>{
                    open.disabled=true;
                    try{if(!await startup.openStartupSettings())throw Error();}
                    catch{if(dialog.open && item.isConnected)notice(ui('无法打开“启动应用”。','Couldn’t open Startup Apps.'),true);}
                    finally{open.disabled=false;}
                });
                const item=row(ordinary,ui('登录时启动','Launch at login'),ui('正在检查启动状态…','Checking startup status…'),open);
                const description=item.querySelector('p');
                let sequence=0;
                refreshStartupStatus=async()=>{
                    const id=++sequence;
                    let enabled;
                    try{enabled=await startup.getStartupStatus();}catch{}
                    if(id===sequence && item.isConnected)description.textContent=enabled===true?ui('开启','On'):enabled===false?ui('关闭','Off'):ui('启动状态不可用','Startup status unavailable');
                };
                Promise.resolve().then(refreshStartupStatus);
            }
            bottomPanelControl=button('',()=>save({show_bottom_panel_launcher:!store.get().show_bottom_panel_launcher}),'agent-settings-switch');
            bottomPanelControl.setAttribute('role','switch');bottomPanelControl.setAttribute('aria-label',ui('底部面板','Bottom panel'));
            bottomPanelControl.setAttribute('aria-checked',String(store.get().show_bottom_panel_launcher));
            row(ordinary,ui('底部面板','Bottom panel'),ui('在应用标题栏中显示底部面板控件','Show the bottom panel control in the app header'),bottomPanelControl);
            if(store.get().show_bottom_panel_launcher){
                terminalLocationControl=make('div','agent-settings-terminal-location');
                terminalLocationControl.setAttribute('role','group');terminalLocationControl.setAttribute('aria-label',ui('默认终端位置','Default terminal location'));
                for(const [value,label] of [['bottom',ui('底部','Bottom')],['right',ui('右侧','Right')]]){
                    const item=button(label,()=>save({default_terminal_location:value}));item.value=value;
                    item.setAttribute('aria-pressed',String(store.get().default_terminal_location===value));
                    terminalLocationControl.append(item);
                }
                row(ordinary,ui('默认终端位置','Default terminal location'),ui('选择终端快捷键和环境操作在何处打开终端标签页','Choose where the terminal shortcut and environment actions open terminal tabs'),terminalLocationControl);
            }
            inactiveArchive(ordinary);
            const compressionLabel=ui('压缩本地保存的聊天历史记录','Compress local chat history');
            compressionControl=button('',()=>save({local_thread_store_compression:!store.get().local_thread_store_compression}),'agent-settings-switch');
            compressionControl.setAttribute('role','switch');
            compressionControl.setAttribute('aria-label',compressionLabel);
            compressionControl.setAttribute('aria-checked',String(store.get().local_thread_store_compression));
            row(ordinary,compressionLabel,ui('新聊天的本地引擎会压缩至少 7 天未更新的引擎记录，恢复聊天时自动解压，以节省磁盘空间。','For new chats, the local engine compresses records after 7 days of inactivity and unpacks them when you resume a chat.'),compressionControl);
            row(ordinary,ui('打开源许可证','Open source licenses'),ui('捆绑依赖项的第三方声明','Third-party notices for bundled dependencies'),pageLink(ui('查看','View'),'open-source-licenses','general-licenses'));
            const messages=group(section,ui('聊天','Chat'));
            reasoningVisibility(messages);
            contextUsageControl=button('',()=>save({show_context_window_usage:!store.get().show_context_window_usage}),'agent-settings-switch');
            contextUsageControl.setAttribute('role','switch');
            contextUsageControl.setAttribute('aria-label',ui('在输入框中显示上下文使用情况','Show context window usage in the composer'));
            contextUsageControl.setAttribute('aria-checked',String(store.get().show_context_window_usage));
            row(messages,ui('显示上下文使用情况','Show context window usage'),ui('查看当前聊天距离上下文上限还有多少空间。','See how much room is left in the current chat’s context window.'),contextUsageControl);
            followupControl=preference('followup_behavior',ui('运行中发送消息','Follow-up behavior'),[['steer',ui('补充当前任务','Steer the current task')],['queue',ui('完成后执行','Queue until the task finishes')]]);
            row(messages,ui('运行中发送消息','Follow-up behavior'),ui('选择补充当前任务，或等待当前任务结束后再执行。','Choose whether to steer the current task or queue a follow-up until it finishes.'),followupControl);
            row(messages,ui('发送快捷键','Send shortcut'),ui('选择按 Enter 时是发送提示词还是换行。Shift + Enter 始终换行。','Choose whether Enter sends a prompt or inserts a new line. Shift + Enter always inserts a new line.'),preference('send_shortcut',ui('发送快捷键','Send shortcut'),sendShortcutOptions()));
            if(!context().capturedConfigurationAvailable){
            const models=context().models || [],modelOptions=[['',ui('保持当前选择','Keep current selection')],...models.map(model=>[model.id,model.label || model.id])];
            if(store.get().default_model && !models.some(model=>model.id===store.get().default_model))modelOptions.push([store.get().default_model,store.get().default_model+ui('（当前不可用）',' (currently unavailable)'),true]);
            row(ordinary,ui('新聊天默认模型','Default model for new chats'),ui('只影响新聊天；API 仍使用现有 API 设置。','Applies to new chats. The API continues to use your existing API settings.'),preference('default_model',ui('新聊天默认模型','Default model for new chats'),modelOptions,value=>{if(save({default_model:value,default_reasoning_effort:''}))render();}));
            const reason=context().reasoningModels?.[store.get().default_model]?.options || [],names={none:'无',minimal:'最低',low:'轻度',medium:'中度',high:'高',xhigh:'极高',max:'最高',ultra:'Ultra'};
            const effort=preference('default_reasoning_effort',ui('默认思考强度','Default reasoning effort'),[['',ui('模型默认','Model default')],...reason.map(value=>[value,ui(names[value] || value,effortNames[value] || value)])]);effort.disabled=!reason.length;
            row(ordinary,ui('默认思考强度','Default reasoning effort'),ui('选定默认模型后，可选择它支持的思考强度。','Choose a default model to see its supported reasoning efforts.'),effort);
            }
        }
        function appearance(section){
            const current=root.StudioAppearance.get(),card=group(section,ui('视觉风格','Visual style')),modes=make('div','agent-settings-modes');modes.setAttribute('role','group');modes.setAttribute('aria-label',ui('界面模式','Appearance mode'));
            let separate=appearanceView?.separate===true,writing=false,lastPalette='',advancedReset;
            const fontCatalogs={},fontRequests={};
            const syncPreferences=[];
            const updateAdvancedReset=()=>{if(advancedReset)advancedReset.hidden=!separate && !root.StudioAppearance.hasAdvancedChanges?.();};
            const apply=(patch,variant)=>{writing=true;try{root.StudioAppearance.set(patch,variant);updateAdvancedReset();notice(ui('已保存','Saved'));return true;}catch(error){notice(error.message || ui('外观未能保存，请重试。','Couldn’t save appearance settings. Try again.'),true);return false;}finally{writing=false;}};
            for(const [id,label]of [['system',ui('跟随系统','System')],['light',ui('浅色','Light')],['dark',ui('深色','Dark')]]){
                const control=button('',()=>{if(apply({mode:id}))showPalettes();},'agent-settings-mode');control.setAttribute('aria-label',label);control.setAttribute('aria-pressed',String(current.mode===id));control.dataset.mode=id;
                const preview=make('span','agent-settings-mode-preview');preview.setAttribute('aria-hidden','true');preview.append(make('span','agent-settings-preview-nav'),make('span','agent-settings-preview-main'));control.append(preview,make('span','agent-settings-mode-label',label));modes.append(control);
            }
            row(card,ui('模式','Mode'),'',modes);
            const palettes=make('div'),contrastGroups=make('div');section.append(palettes);
            function paletteState(){
                const {mode,resolvedTheme}=root.StudioAppearance.get();
                return JSON.stringify([mode,resolvedTheme,separate,...(separate?['light','dark']:[resolvedTheme]).map(variant=>{
                    const {background,foreground,font,fonts,accentOption,accentColor,contrast,codeThemeId,opaqueWindows}=root.StudioAppearance.get(variant);
                    return [background,foreground,font,fonts,accentOption,accentColor,contrast,codeThemeId,opaqueWindows];
                })]);
            }
            function colorControl(label,value,commit){
                const control=make('div','agent-settings-color-control'),hex=make('input','agent-settings-color-hex'),picker=make('input','agent-settings-color-picker');
                hex.type='text';hex.spellcheck=false;hex.value=value.toUpperCase();hex.setAttribute('aria-label',label+ui('颜色值',' color value'));
                picker.type='color';picker.value=value;picker.setAttribute('aria-label',label+ui('颜色',' color'));
                function update(next){
                    if(commit(next)){value=next;picker.value=next;lastPalette=paletteState();}
                    hex.value=value.toUpperCase();
                }
                hex.addEventListener('input',()=>{
                    const digits=hex.value.toUpperCase().replace(/[^0-9A-F]/g,'').slice(0,6);
                    hex.value='#'+digits;if(digits.length===6)update(hex.value.toLowerCase());
                });
                hex.addEventListener('blur',()=>{hex.value=value.toUpperCase();});
                picker.addEventListener('input',()=>update(picker.value));
                control.append(picker,hex);return control;
            }
            function fontPicker(palette,variant,role,label,style=false){
                const fonts=palette.fonts || {},value=fonts[role],face=fonts[role+'Face'];
                let listed=false;
                const savedFamily=value?root.StudioAppearance.firstFontFamily(value):'';
                const catalogKey=role==='code'?'code':'all';
                const familyList=()=>root.StudioFontCatalog?.forRole(fontCatalogs[catalogKey] || [],role) || [];
                const selectedFamily=()=>familyList().find(item=>item.family.toLowerCase()===savedFamily.toLowerCase());
                const current=()=>style?(face?.postscriptName || selectedFamily()?.faces[0]?.postscriptName || ''):
                    (value?'family:'+savedFamily:role==='ui'?palette.font || 'system':'system');
                const options=()=>{
                    const family=selectedFamily();
                    const waiting=listed && !(catalogKey in fontCatalogs);
                    if(style)return family?.faces.map(item=>[item.postscriptName,item.styleName]) || [[current(),face?.fullName || ui('常规','Regular')],...(waiting?[['loading',ui('正在读取本机字体…','Loading local fonts…'),true]]:[])];
                    const choices=[['system',role==='content'?ui('与界面字体相同','Same as UI font'):ui('系统','System')]];
                    if(role==='ui' && (!fontCatalogs[catalogKey]?.length || palette.font!=='system'))choices.push(['sans',ui('无衬线','Sans serif')],['mono',ui('等宽','Monospace')]);
                    if(value && (!listed || !family))choices.push(['family:'+savedFamily,savedFamily]);
                    if(listed)for(const item of familyList())choices.push(['family:'+item.family,item.family]);
                    if(waiting)choices.push(['loading',ui('正在读取本机字体…','Loading local fonts…'),true]);
                    else if(!fontCatalogs[catalogKey]?.length)choices.push(['custom',ui('使用自定义字体值','Use custom font value')]);
                    return choices;
                };
                const wrap=make('div','agent-settings-font-control');
                const saveFont=(stack,selected=null)=>{
                    if(stack && !root.StudioAppearance.validFontStack(stack)){
                        notice(ui('请输入有效的字体名称或逗号分隔的字体列表。','Enter a valid font name or a comma-separated list of fonts.'),true);return;
                    }
                    if(apply({fonts:{[role]:stack,[role+'Face']:selected}},variant))showPalettes(label);
                };
                const control=select(label,current(),options(),key=>{
                    if(key==='custom'){
                        node.value=current();root.StudioSelect?.enhance(node)?.refresh();
                        input.hidden=false;confirm.hidden=false;input.value=value || '';input.focus();return;
                    }
                    if(key==='system'){saveFont(null);return;}
                    if(role==='ui' && !style && (key==='mono'||key==='sans')){if(apply({font:key},variant))showPalettes(label);return;}
                    const family=style?selectedFamily():familyList().find(item=>'family:'+item.family===key);
                    if(!family)return;
                    const selected=style?family.faces.find(item=>item.postscriptName===key):family.faces[0];
                    if(selected)saveFont(root.StudioAppearance.quoteFont(family.family),selected===family.faces[0]?null:selected);
                });
                const node=control.querySelector?.('select') || control;
                const input=make('input','agent-settings-font-value'),confirm=button(ui('应用','Apply'),()=>saveFont(input.value.trim() || null));
                input.type='text';input.spellcheck=false;input.maxLength=512;input.setAttribute('aria-label',label+ui('自定义值',' custom value'));
                input.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();saveFont(input.value.trim() || null);}
                    if(e.key==='Escape'){e.stopPropagation();input.hidden=confirm.hidden=true;control.focus();}});
                input.hidden=confirm.hidden=true;wrap.append(control,input,confirm);
                const refresh=()=>{
                    const selected=current();
                    node.replaceChildren(...options().map(([id,text,disabled])=>{const option=make('option','',text);option.value=id;option.selected=id===selected;option.disabled=!!disabled;return option;}));
                    const disabled=style && (!savedFamily || (catalogKey in fontCatalogs && !selectedFamily()));
                    if(node.disabled!==disabled)node.disabled=disabled;
                };
                node.disabled=style && (!savedFamily || (catalogKey in fontCatalogs && !selectedFamily()));
                root.StudioSelect?.enhance(node)?.refresh();
                async function load(event){
                    if(listed || (event.type==='keydown' && !['Enter',' ','ArrowDown','ArrowUp','Home','End'].includes(event.key)))return;
                    listed=true;refresh();
                    if(catalogKey in fontCatalogs || fontRequests[catalogKey])return;
                    fontRequests[catalogKey]=true;
                    try{fontCatalogs[catalogKey]=await root.StudioFontCatalog?.getFontFamilies?.(role) || null;}
                    catch(_){fontCatalogs[catalogKey]=null;}
                    delete fontRequests[catalogKey];
                    if(section.isConnected)for(const update of fontControls)update();
                }
                control.addEventListener('click',load,true);control.addEventListener('keydown',load,true);
                fontControls.push(refresh);
                return wrap;
            }
            const fontControls=[];
            function themePicker(palette,variant,label){
                const presets=root.StudioThemePresets?.[variant];
                if(!presets?.codex)return make('span','agent-settings-theme-name','Codex');
                const id=Object.hasOwn(presets,palette.codeThemeId)?palette.codeThemeId:'codex';
                const name=key=>key==='codex'?'ChatGPT':presets[key].label;
                const widget=make('div','agent-settings-theme-picker');widget.dataset.focusLabel=label;
                const trigger=button('',()=>popup.matches(':popover-open')?close(false):open(),'agent-settings-theme-trigger');
                trigger.setAttribute('aria-label',label);trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');
                function glyph(colors){
                    const node=make('span','agent-settings-theme-glyph','Aa');
                    node.setAttribute('aria-hidden','true');
                    node.style.backgroundColor=colors.surface;node.style.color=colors.accent;
                    node.style.borderColor='color-mix(in srgb,'+colors.ink+' 16%,'+colors.surface+')';
                    return node;
                }
                const current={accent:'var(--preview-accent)',ink:'var(--preview-ink)',surface:'var(--preview-surface)'};
                trigger.append(glyph(current),make('span','',name(id)));
                const popup=make('div','agent-settings-theme-menu');popup.setAttribute('popover','auto');
                const main=make('div','agent-settings-theme-plate'),sub=make('div','agent-settings-theme-plate agent-settings-theme-sub');
                for(const panel of [main,sub])panel.setAttribute('role','menu');
                main.setAttribute('aria-label',label);sub.setAttribute('aria-label',ui('Codex 主题','Codex themes'));sub.hidden=true;
                const narrow=()=>root.matchMedia('(max-width:767px)').matches;
                function choice(key){
                    const item=button('',()=>{
                        close(true);
                        if(key!==id && apply({codeThemeId:key},variant))showPalettes(label);
                    },'agent-settings-theme-item');
                    item.tabIndex=-1;item.setAttribute('role','menuitemradio');item.setAttribute('aria-checked',String(key===id));
                    item.append(glyph(presets[key]),make('span','',name(key)));
                    if(key===id){const mark=make('span','agent-settings-theme-mark','✓');mark.setAttribute('aria-hidden','true');item.append(mark);}
                    return item;
                }
                const base=choice('codex'),branch=button('',()=>enter(true),'agent-settings-theme-item');
                branch.tabIndex=-1;branch.setAttribute('role','menuitem');branch.setAttribute('aria-haspopup','menu');branch.setAttribute('aria-expanded','false');
                const arrow=make('span','agent-settings-theme-mark','›');arrow.setAttribute('aria-hidden','true');
                branch.append(glyph({...current,accent:'var(--settings-muted)'}),make('span','',ui('Codex 主题','Codex themes')),arrow);
                const back=button(ui('‹  返回','‹  Back'),()=>leave(true),'agent-settings-theme-item agent-settings-theme-back');
                back.tabIndex=-1;back.setAttribute('role','menuitem');back.setAttribute('aria-label',ui('返回','Back'));
                main.append(base,branch);sub.append(back,...Object.keys(presets).filter(key=>key!=='codex').map(choice));
                popup.append(main,sub);widget.append(trigger,popup);
                function position(){
                    const rect=trigger.getBoundingClientRect(),width=popup.offsetWidth;
                    popup.style.left=Math.max(8,Math.min(rect.right-width,root.innerWidth-width-8))+'px';
                    const height=popup.offsetHeight,below=rect.bottom+4;
                    popup.style.top=Math.max(8,Math.min(below+height<=root.innerHeight-8?below:rect.top-height-4,root.innerHeight-height-8))+'px';
                    if(!sub.hidden && !narrow()){
                        const row=branch.getBoundingClientRect(),sw=sub.offsetWidth;
                        sub.style.left=Math.max(8,row.right+sw+4<=root.innerWidth-8?row.right+4:row.left-sw-4)+'px';
                        sub.style.top=Math.max(8,Math.min(row.top-5,root.innerHeight-sub.offsetHeight-8))+'px';
                    }
                }
                function enter(focus){
                    sub.hidden=false;branch.setAttribute('aria-expanded','true');main.hidden=narrow();position();
                    if(focus)(sub.querySelector('[aria-checked="true"]') || sub.querySelector('[role="menuitemradio"]'))?.focus();
                }
                function leave(focus){
                    sub.hidden=true;main.hidden=false;branch.setAttribute('aria-expanded','false');position();
                    if(focus)branch.focus();
                }
                function open(){
                    main.hidden=false;sub.hidden=true;branch.setAttribute('aria-expanded','false');popup.showPopover();
                    trigger.setAttribute('aria-expanded','true');position();base.focus();
                }
                function close(focus){popup.hidePopover();if(focus)trigger.focus();}
                popup.addEventListener('beforetoggle',event=>{if(event.newState==='closed')trigger.setAttribute('aria-expanded','false');});
                branch.addEventListener('pointerenter',e=>{if(e.pointerType==='mouse'&&!narrow())enter(false);});
                base.addEventListener('pointerenter',()=>{if(!sub.hidden)leave(false);});
                trigger.addEventListener('keydown',e=>{
                    if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();open();if(e.key==='ArrowUp')branch.focus();}
                });
                popup.addEventListener('keydown',e=>{
                    const panel=e.target.closest('[role="menu"]');if(!panel)return;
                    const items=[...panel.querySelectorAll('button')].filter(node=>node.getClientRects().length);
                    const index=items.indexOf(document.activeElement);
                    let next;
                    if(e.key==='ArrowDown')next=items[(index+1)%items.length];
                    else if(e.key==='ArrowUp')next=items[(index-1+items.length)%items.length];
                    else if(e.key==='Home')next=items[0];
                    else if(e.key==='End')next=items.at(-1);
                    else if(e.key==='ArrowRight'&&e.target===branch)enter(true);
                    else if((e.key==='Escape'||e.key==='ArrowLeft')&&!sub.hidden)leave(true);
                    else if(e.key==='Escape')close(true);
                    else if(e.key==='Tab'){close(true);return;}
                    else if(e.key.length===1&&e.key!==' '&&!e.ctrlKey&&!e.metaKey&&!e.altKey){
                        next=[...items.slice(index+1),...items.slice(0,index+1)].find(node=>node.textContent.replace(/^Aa/,'').trim().toLowerCase().startsWith(e.key.toLowerCase()));
                    }else return;
                    e.preventDefault();e.stopPropagation();next?.focus();
                });
                return widget;
            }
            function showPalettes(focusLabel){
                focusLabel=focusLabel || document.activeElement?.closest?.('.agent-settings-theme-picker')?.dataset.focusLabel;
                const active=root.StudioAppearance.get();
                for(const mode of modes.children)mode.setAttribute('aria-pressed',String(mode.dataset.mode===active.mode));
                for(const area of [palettes,contrastGroups])for(const node of area.querySelectorAll('select'))root.StudioSelect?.enhance(node)?.destroy();
                fontControls.length=0;
                palettes.replaceChildren();contrastGroups.replaceChildren();
                for(const variant of (separate?['light','dark']:[active.resolvedTheme])){
                    const palette=root.StudioAppearance.get(variant),prefix=separate?(variant==='light'?ui('浅色','Light '):ui('深色','Dark ')):'';
                    const qualified=label=>prefix?(prefix+(label.startsWith('UI ')?label:label.charAt(0).toLowerCase()+label.slice(1))):label;
                    const colors=group(palettes,''),themeLabel=qualified(ui('主题','Theme')),themeTools=make('div','agent-settings-theme-tools');
                    function updatePreview(){
                        const current=root.StudioAppearance.get(variant);
                        themeTools.style.setProperty('--preview-accent',current.accentColor);
                        themeTools.style.setProperty('--preview-ink',current.foreground);
                        themeTools.style.setProperty('--preview-surface',current.background);
                    }
                    updatePreview();
                    themeTools.append(themePicker(palette,variant,themeLabel));
                    const share=root.StudioThemeShareControls?.create({variant,document,appearance:root.StudioAppearance,ui,notify:notice,onApplied:()=>showPalettes()});
                    if(share)themeTools.prepend(share);
                    row(colors,themeLabel,'',themeTools).dataset.appearanceTheme=variant;
                    const accents=[['default',ui('默认','Default')],['blue',ui('蓝色','Blue')],['green',ui('绿色','Green')],['yellow',ui('黄色','Yellow')],['pink',ui('粉色','Pink')],['orange',ui('橙色','Orange')],['purple',ui('紫色','Purple')],['black',variant==='light'?ui('黑色','Black'):ui('白色','White')],['custom',ui('自定义','Custom')]];
                    const accent=make('div','agent-settings-accent-control'),swatch=make('span','agent-settings-color-dot');
                    swatch.style.background=palette.swatchColor;
                    swatch.setAttribute('aria-hidden','true');
                    const label=qualified(ui('强调色','Accent'));
                    accent.append(swatch,select(label,palette.accentOption,accents,value=>{
                        if(apply(value==='custom'?{accent:palette.accentColor}:{accentPreset:value},variant))showPalettes(label);
                    }));
                    if(palette.accentOption==='custom')accent.append(colorControl(qualified(ui('自定义强调色','Custom accent')),palette.accentColor,value=>{
                        if(!apply({accent:value},variant))return false;
                        swatch.style.background=value;updatePreview();updateTrack();return true;
                    }));
                    row(colors,ui('强调色','Accent'),'',accent);
                    for(const [key,name]of [['background',ui('背景','Background')],['foreground',ui('前景','Foreground')]]){
                        row(colors,name,'',colorControl(qualified(name),palette[key],value=>{
                            if(!apply({[key]:value},variant))return false;
                            updatePreview();
                            if(key==='background')updateTrack();
                            return true;
                        }));
                    }
                    row(colors,ui('字体','Font'),'',fontPicker(palette,variant,'ui',qualified(ui('字体','Font'))));
                    const contrastCard=group(contrastGroups,prefix?qualified(ui('主题','Theme')):''),control=make('div','agent-settings-contrast');
                    row(contrastCard,ui('界面字体样式','UI font style'),'',fontPicker(palette,variant,'ui',qualified(ui('界面字体样式','UI font style')),true));
                    for(const [role,name] of [['content',ui('内容字体','Content font')],['code',ui('代码字体','Code font')]]){
                        const pair=make('div','agent-settings-font-pair');
                        pair.append(fontPicker(palette,variant,role,qualified(name)),fontPicker(palette,variant,role,qualified(name)+ui('样式',' style'),true));
                        row(contrastCard,name,'',pair);
                    }
                    if(root.WorkbenchDesktop?.isSystemBackdropSupported===true){
                        const label=qualified(ui('半透明侧边栏','Translucent sidebar'));
                        const toggle=button('',()=>{
                            const opaque=!root.StudioAppearance.get(variant).opaqueWindows;
                            if(apply({opaqueWindows:opaque},variant))toggle.setAttribute('aria-checked',String(!opaque));
                        },'agent-settings-switch');
                        toggle.setAttribute('role','switch');toggle.setAttribute('aria-label',label);
                        toggle.setAttribute('aria-checked',String(!palette.opaqueWindows));row(contrastCard,label,'',toggle);
                    }
                    const slider=make('input'),number=make('span','',String(palette.contrast));
                    slider.type='range';slider.min='0';slider.max='100';slider.step='1';slider.value=String(palette.contrast);
                    slider.setAttribute('aria-label',qualified(ui('对比度','Contrast')));number.setAttribute('aria-hidden','true');
                    function updateTrack(){
                        const {accentColor,background}=root.StudioAppearance.get(variant);
                        slider.style.background='linear-gradient(90deg,color-mix(in srgb,'+accentColor+' 35%,'+background+'),'+accentColor+' 32%)';
                    }
                    updateTrack();
                    slider.addEventListener('input',()=>{
                        if(!apply({contrast:slider.valueAsNumber},variant))slider.value=String(root.StudioAppearance.get(variant).contrast);
                        number.textContent=slider.value;lastPalette=paletteState();
                    });
                    control.append(slider,number);row(contrastCard,ui('对比度','Contrast'),'',control);
                }
                lastPalette=paletteState();
                if(focusLabel)section.querySelector('[role="combobox"][aria-label="'+focusLabel+'"],.agent-settings-theme-trigger[aria-label="'+focusLabel+'"]')?.focus();
            }
            showPalettes();
            refreshAppearance=()=>{
                if(writing || !section.isConnected)return;
                if(lastPalette!==paletteState())showPalettes();
                const saved=root.StudioAppearance.get();for(const sync of syncPreferences)sync(saved);
                updateAdvancedReset();
            };
            const advancedWrap=make('div','agent-settings-advanced-wrap'),advanced=make('details','agent-settings-advanced'),summary=make('summary','',ui('高级','Advanced'));
            advancedReset=button(ui('重置为默认设置','Reset to default'),()=>{
                try{
                    root.StudioAppearance.resetAdvanced();
                    separate=false;separateSwitch.setAttribute('aria-checked','false');
                    showPalettes();updateAdvancedReset();summary.focus();notice(ui('高级外观设置已重置。','Advanced appearance settings reset.'));
                }catch(error){notice(error.message || ui('高级外观设置未能重置，请重试。','Some appearance settings could not be reset. Try again.'),true);}
            },'agent-settings-advanced-reset');
            advanced.append(summary);advancedWrap.append(advanced,advancedReset);section.append(advancedWrap);
            advanced.open=appearanceView?.expanded===true;
            updateAdvancedReset();const controls=group(advanced,'');
            function fontSizeRow(key,label,description,min,max,initial){
                const control=make('div','agent-settings-font-size'),input=make('input');
                input.type='number';input.min=String(min);input.max=String(max);input.step='1';
                let lastSaved=current[key] ?? initial;
                input.value=String(lastSaved);input.setAttribute('aria-label',label);
                syncPreferences.push(saved=>{if(lastSaved!==saved[key]){lastSaved=saved[key];input.value=String(lastSaved);}});
                const commit=()=>{
                    const value=input.valueAsNumber,saved=root.StudioAppearance.get()[key] ?? initial;
                    if(value!==saved && value>=min && value<=max)apply({[key]:value});
                    lastSaved=root.StudioAppearance.get()[key] ?? initial;input.value=String(lastSaved);
                };
                input.addEventListener('change',commit);
                input.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();commit();}});
                control.append(input,make('span','','px'));
                root.StudioNumber?.refresh(control);
                for(const step of control.querySelectorAll('[data-number-direction]')){
                    step.setAttribute('aria-label',step.dataset.numberDirection==='up'?ui('增加','Increase'):ui('减少','Decrease'));
                }
                row(controls,label,description,control);
            }
            fontSizeRow('sansFontSize',ui('界面字号','UI font size'),ui('调整工作台的基础字号','Adjust the base size used for the workbench'),11,16,14);
            fontSizeRow('codeFontSize',ui('代码字体大小','Code font size'),ui('调整聊天和差异视图中代码使用的基础字号','Adjust the base size used for code across chats and diffs'),8,24,12);
            const separateLabel=ui('分别设置浅色和深色模式','Separate light and dark modes'),separateSwitch=button('',()=>{
                separate=!separate;separateSwitch.setAttribute('aria-checked',String(separate));showPalettes();updateAdvancedReset();
            },'agent-settings-switch');
            separateSwitch.setAttribute('role','switch');separateSwitch.setAttribute('aria-label',separateLabel);
            separateSwitch.setAttribute('aria-checked',String(separate));row(controls,separateLabel,ui('分别选择各自的主题、颜色和字体','Choose a theme, colors, and font for each'),separateSwitch);
            advanced.append(contrastGroups);
            const markers=make('div','agent-settings-diff-markers');markers.setAttribute('role','group');markers.setAttribute('aria-label',ui('差异标记','Diff markers'));
            for(const [value,label,accessible]of [['color',ui('颜色','Color'),ui('颜色差异标记','Color diff markers')],['symbols','+/-',ui('加号/减号差异标记','Plus / minus diff markers')]]){
                const choice=button(label,()=>{
                    if(apply({diffMarkerStyle:value}))for(const item of markers.children)item.setAttribute('aria-pressed',String(item===choice));
                });
                choice.setAttribute('aria-label',accessible);choice.setAttribute('aria-pressed',String((current.diffMarkerStyle || 'color')===value));markers.append(choice);
                syncPreferences.push(saved=>choice.setAttribute('aria-pressed',String(saved.diffMarkerStyle===value)));
            }
            row(controls,ui('差异标记','Diff markers'),ui('使用颜色或 +/− 标记显示更改','Show changes using colors or +/− markers'),markers);
            const motion=select(ui('减少动态效果','Reduce motion'),current.reducedMotion || 'system',[['system',ui('系统','System')],['on',ui('开启','On')],['off',ui('关闭','Off')]],(value,node)=>{if(!apply({reducedMotion:value}))node.value=root.StudioAppearance.get().reducedMotion;});
            row(controls,ui('减少动态效果','Reduce motion'),ui('减少动画效果或匹配系统设置。','Reduce animations or match your system'),motion);
            syncPreferences.push(saved=>{if(motion.value!==saved.reducedMotion)motion.value=saved.reducedMotion;});
            const pointer=button('',()=>{
                if(apply({usePointerCursors:!root.StudioAppearance.get().usePointerCursors})){
                    pointer.setAttribute('aria-checked',String(root.StudioAppearance.get().usePointerCursors));
                }
            },'agent-settings-switch');
            pointer.setAttribute('role','switch');pointer.setAttribute('aria-label',ui('使用指针光标','Use pointer cursors'));
            pointer.setAttribute('aria-checked',String(current.usePointerCursors===true));
            syncPreferences.push(saved=>pointer.setAttribute('aria-checked',String(saved.usePointerCursors===true)));
            row(controls,ui('使用指针光标','Use pointer cursors'),ui('悬停交互元素时切换为指针光标','Change the cursor to a pointer when hovering over interactive elements'),pointer);
            row(controls,ui('界面缩放','Interface zoom'),ui('调整整个工作台的显示比例。','Adjust the zoom level of the entire workbench.'),select(ui('界面缩放','Interface zoom'),root.StudioScale?.getMode() || 'auto',(root.StudioScale?.options || ['auto','100']).map(value=>[value,value==='auto'?ui('自动','Automatic'):value+'%']),value=>{root.StudioScale.set(value);notice(ui('已保存','Saved'));}));
            row(controls,ui('聊天字号','Chat font size'),ui('调整聊天内容和输入框文字大小。','Adjust the text size for chat messages and the composer.'),preference('chat_font_size',ui('聊天字号','Chat font size'),choices.chat_font_size.map(size=>[size,size+' px'])));
            const reset=make('div','agent-settings-appearance-reset');reset.append(button(ui('重置为默认值','Reset to defaults'),()=>{try{root.StudioAppearance.reset();root.StudioScale?.set('auto');store.set({chat_font_size:14});render();notice(ui('外观已重置，其他设置保持不变。','Appearance settings reset.'));}catch(error){notice(error.message || ui('外观重置失败，请重试。','Couldn’t reset appearance settings. Try again.'),true);}}));section.append(reset);
            section.refreshSettingsLanguage=()=>{
                const top=content.scrollTop;
                const focusable='button,summary,input,select,[role="combobox"]';
                const focusIndex=[...section.querySelectorAll(focusable)].indexOf(document.activeElement);
                const edits=[...section.querySelectorAll('.agent-settings-font-value,.agent-settings-color-hex,input[type="number"]')].map(node=>[node.value,node.hidden]);
                appearanceView={expanded:advanced.open,separate};
                try{render();}finally{appearanceView=null;}
                const fresh=pages.querySelector('.agent-settings-section');
                [...fresh.querySelectorAll('.agent-settings-font-value,.agent-settings-color-hex,input[type="number"]')].forEach((node,index)=>{
                    const edit=edits[index];if(!edit)return;
                    node.value=edit[0];
                    if(node.classList.contains('agent-settings-font-value')){
                        node.hidden=edit[1];node.nextElementSibling.hidden=edit[1];
                    }
                });
                fresh.querySelectorAll(focusable)[focusIndex]?.focus({preventScroll:true});
                content.scrollTop=top;
            };
        }
        function voice(section){
            const toggle=button('',()=>{
                const value=!store.get().dictation_sounds;
                if(save({dictation_sounds:value}))toggle.setAttribute('aria-checked',String(value));
            },'agent-settings-switch');
            toggle.setAttribute('role','switch');
            toggle.setAttribute('aria-checked',String(store.get().dictation_sounds));
            const card=group(section,'听写'),line=row(card,'听写提示音','在听写开始和结束时播放提示音',toggle);
            section.refreshSettingsLanguage=()=>{
                card.parentElement.querySelector('h3').textContent=ui('听写','Dictation');
                line.querySelector('.agent-settings-row-title').textContent=ui('听写提示音','Dictation sounds');
                line.querySelector('p').textContent=ui('在听写开始和结束时播放提示音','Play sounds when dictation starts and stops');
                toggle.setAttribute('aria-label',ui('开启或关闭听写提示音','Toggle dictation sounds'));
            };
            section.refreshSettingsLanguage();
        }
        let soundRevision=0,refreshNotificationPermission=null,refreshStartupStatus=null;
        root.addEventListener('focus',()=>{if(dialog.open){refreshNotificationPermission?.();refreshStartupStatus?.();}});
        function notificationSound(host,locked,currentView,addRow,localizeSelect) {
            let busy=false;
            const title=['通知提示音','Notification sound'];
            const current=store.get().notification_sound,options=[['default','默认','Default'],['classic','经典','Classic'],['none','无','None']];
            if(typeof current==='object')options.push(['selected',current.name,current.name]);
            options.push(['choose','选择自定义提示音…','Choose custom sound…']);
            async function choose(value){
                if(locked())return;
                const revision=++soundRevision;
                let viewAfterSave;
                try{
                    let sound=value==='selected'?current:value;
                    if(value==='choose'){
                        control.value=typeof current==='string'?current:'selected';busy=true;control.disabled=true;
                        const picked=await host.chooseNotificationSound();
                        if(!picked || !currentView() || revision!==soundRevision)return;
                        const {channels,samples}=await decodeNotificationSound(picked.bytes);
                        if(!currentView() || revision!==soundRevision)return;
                        sound=await host.saveNotificationSound(picked.token,channels,samples);
                        if(!sound || !currentView() || revision!==soundRevision)return;
                    }
                    if(locked())return;
                    if(sound!==current){
                        if(!save({notification_sound:sound}))return;
                        render();
                    }
                    viewAfterSave=settingsRender;
                    if(!await host.previewNotificationSound(sound) && dialog.open && viewAfterSave===settingsRender && revision===soundRevision)notice(ui('无法试听提示音','Couldn’t play the sound preview'),true);
                }catch(_){
                    if(revision!==soundRevision)return;
                    if(viewAfterSave===settingsRender && dialog.open)notice(ui('无法试听提示音','Couldn’t play the sound preview'),true);
                    else if(currentView())notice(ui('无法导入此提示音。请选择时长不超过 30 秒且大小不超过 10 MB 的 MP3、WAV、FLAC 或 Ogg 文件','Couldn’t import this sound. Choose an MP3, WAV, FLAC, or Ogg file under 30 seconds and 10 MB'),true);
                }
                finally{busy=false;control.disabled=locked();}
            }
            const control=select(ui(...title),typeof current==='string'?current:'selected',options.map(([id,zh,en])=>[id,ui(zh,en)]),choose);
            control.addEventListener('studio-select-reselect',()=>choose(control.value));
            localizeSelect(control,title,options);
            addRow(title,['任务完成、请求权限和提问时的提示音','Sound for task completion, permission requests, and questions'],control);
            return ()=>{control.disabled=busy || locked();};
        }
        function notifications(section){
            const card=group(section,'任务提醒'), native=taskNotificationHost(), api=root.Notification, supported=!!native || typeof api==='function';
            const desktop=root.WorkbenchDesktop?.kind==='electron' && typeof root.WorkbenchDesktop.getNotificationPermission==='function' ? root.WorkbenchDesktop : null;
            const ticket=settingsRender,currentView=()=>dialog.open && section.isConnected && settingsRender===ticket;
            const translations=[];
            function localize(update){translations.push(update);update();}
            section.refreshSettingsLanguage=()=>translations.forEach(update=>update());
            localize(()=>{card.parentElement.querySelector('h3').textContent=ui('任务提醒','Task alerts');});
            function addRow(title,description,control){
                const line=row(card,ui(...title),ui(...description),control);
                localize(()=>{
                    line.querySelector('.agent-settings-row-title').textContent=ui(...title);
                    line.querySelector('p').textContent=ui(...description);
                    if(control?.getAttribute('role')==='switch')control.setAttribute('aria-label',ui(...title));
                });
                return line;
            }
            function localizeSelect(control,title,options){
                const element=control.tagName.toLowerCase()==='select'?control:control.querySelector('select');
                localize(()=>{
                    element.setAttribute('aria-label',ui(...title));
                    for(const option of element.options){
                        const label=options.find(([id])=>id===option.value);
                        if(label)option.textContent=ui(label[1],label[2]);
                    }
                    root.StudioSelect?.enhance(element)?.refresh();
                });
            }
            let permission=desktop?'loading':'unknown',sequence=0,asking=false;
            const locked=()=>asking || permission==='loading' || permission==='disabled';
            const granted=()=>!!native || supported && api.permission==='granted';
            async function ask(){
                if(native)return true;
                if(asking)return false;
                asking=true;paint();
                try{
                    if(supported && api.permission==='default')await api.requestPermission();
                    if(currentView() && !granted())notice(ui('请在网站权限中允许通知。','Allow notifications in this site’s permissions.'),true);
                    return granted();
                }catch(error){
                    if(currentView())notice(error.message || ui('此浏览器暂不支持通知。','Notifications are unavailable in this browser.'),true);
                    return false;
                }finally{asking=false;if(currentView())paint();}
            }
            async function change(key,value){
                if(locked())return;
                const allowed=value==='off' || value===false || granted() || await ask();
                if(!currentView())return;
                if(allowed)save({[key]:value});
                paint();
            }
            const modeTitle=['轮次完成通知','Turn completion notifications'];
            const modes=[['off','从不','Never'],['background','仅在未聚焦时','Only when unfocused'],['always','始终','Always']];
            const node=preference('notifications',ui(...modeTitle),modes.map(([id,zh,en])=>[id,ui(zh,en)]),value=>change('notifications',value));
            localizeSelect(node,modeTitle,modes);
            const switches=new Map(),first=addRow(modeTitle,['选择工作台完成任务后提醒你的时机。','Choose when the workbench alerts you that a task has finished.'],node);
            for(const [key,label,description] of [
                ['permission_notifications',['启用权限通知','Enable permission notifications'],['当对话串需要你批准时显示提醒','Show alerts when a thread needs your approval']],
                ['question_notifications',['启用问题通知','Enable question notifications'],['当对话串中有人提问时显示提醒','Show alerts when a thread asks a question']]
            ]){
                const toggle=button('',()=>change(key,!store.get()[key]),'agent-settings-switch');
                toggle.setAttribute('role','switch');switches.set(key,toggle);addRow(label,description,toggle);
            }
            const updateSound=native?.chooseNotificationSound?notificationSound(native,locked,currentView,addRow,localizeSelect):null;
            let browserPermission=null;
            function paint(){
                const saved=store.get(),disabled=!supported || locked();
                node.disabled=disabled;if(node.value!==saved.notifications)node.value=saved.notifications;
                for(const [key,toggle] of switches){toggle.disabled=disabled;toggle.setAttribute('aria-checked',String(saved[key]));}
                updateSound?.();browserPermission?.();
            }
            paint();
            if(desktop){
                const settings=button('',async()=>{
                    settings.disabled=true;
                    try{if(!await desktop.openNotificationSettings())throw Error();}
                    catch{if(currentView())notice(ui('无法打开 Windows 设置','Couldn’t open Windows Settings'),true);}
                    finally{settings.disabled=false;if(dialog.open && settingsRender===ticket)refresh();}
                });
                localize(()=>{settings.textContent=ui('打开 Windows 设置','Open Windows Settings');});
                const warning=addRow(['通知已关闭','Notifications are turned off'],['在 Windows 设置中开启通知，即可使用下方选项','Turn on notifications in Windows Settings to use the options below'],settings);warning.remove();
                async function refresh(){
                    if(!dialog.open || !section.isConnected || settingsRender!==ticket)return;
                    const read=++sequence;
                    let status;
                    try{status=await desktop.getNotificationPermission();}catch{}
                    if(read!==sequence || !dialog.open || !section.isConnected || settingsRender!==ticket)return;
                    permission=status==='disabled'?'disabled':status==='enabled'?'enabled':'unknown';
                    const restoreFocus=permission!=='disabled' && document.activeElement===settings;
                    if(permission==='disabled')card.insertBefore(warning,first);
                    else warning.remove();
                    paint();
                    if(restoreFocus)node.focus();
                }
                refreshNotificationPermission=refresh;Promise.resolve().then(refresh);
            }else if(!native){
                const allow=button('',ask),line=row(card,'浏览器通知权限',' ',allow);
                browserPermission=()=>{
                    const labels={granted:['已允许','Allowed'],denied:['已阻止，可在浏览器的网站权限中修改。','Blocked. You can change this in the site permissions.'],default:['需要你的允许。','Permission is required.']};
                    line.querySelector('.agent-settings-row-title').textContent=ui('浏览器通知权限','Browser notification permission');
                    line.querySelector('p').textContent=ui(...(supported?(labels[api.permission] || ['未知','Unknown']):['不可用','Unavailable']));
                    allow.hidden=!supported || api.permission!=='default';allow.disabled=asking;allow.textContent=ui('允许通知','Allow notifications');
                };
                localize(browserPermission);refreshNotificationPermission=browserPermission;
            }
        }
        function personalization(section){
            const current=()=>({api:chat()?.localAgentChat?.api,owner:context().ownerId,available:chat()?.localAgentChat?.available===true});
            const ticket=settingsRender,initial=current();
            const mountMemory=()=>{
                if(memoryEntry || ticket!==settingsRender || current().api?.status?.capabilities?.owner_memory!==true)return;
                memoryEntry=createMemorySettings({document,host:root,getContext:current,isCurrent:()=>dialog.open && ticket===settingsRender,notify:(message,error,previous)=>{if(previous===undefined || status.textContent===previous)notice(message,error);}});
                section.insertBefore(memoryEntry.element,section.children[1] || null);
                const control=memoryEntry;Promise.resolve().then(()=>{if(ticket===settingsRender)control.load();});
            };
            mountMemory();
            if(!memoryEntry)readyChat().then(frame=>{
                if(dialog.open && ticket===settingsRender && section.isConnected && chat()===frame &&
                   (!initial.owner || current().owner===initial.owner))mountMemory();
            }).catch(()=>{});
            const card=group(section,ui('自定义指令','Custom instructions')),line=row(card,'',' '),text=make('textarea','agent-settings-instructions');
            const heading=section.children[section.children.length-1].querySelector('h3');
            text.rows=7;text.maxLength=8000;text.value=store.get().custom_instructions;
            const actions=make('div','agent-settings-inline-actions'),saveButton=button('',saveInstructions);
            const cancelButton=button('',()=>{
                text.value=store.get().custom_instructions;refreshActions();notice('');text.focus();
            });
            function refreshActions(){
                const dirty=text.value!==store.get().custom_instructions;
                cancelButton.hidden=!dirty;saveButton.disabled=!dirty;
            }
            function saveInstructions(){
                if(!saveButton.disabled && save({custom_instructions:text.value}))refreshActions();
            }
            text.addEventListener('input',refreshActions);
            text.addEventListener('keydown',event=>{
                if(event.key==='Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing && event.keyCode!==229){
                    event.preventDefault();event.stopPropagation();saveInstructions();
                }
            });
            actions.append(cancelButton,saveButton);card.append(text,actions);refreshActions();
            section.refreshSettingsLanguage=()=>{
                const title=ui('自定义指令','Custom instructions');
                heading.textContent=title;line.querySelector('.agent-settings-row-title').textContent=title;
                line.querySelector('p').textContent=ui('希望 890 Agent 了解哪些偏好？作为后续请求中的用户偏好使用，不会改变任务权限。','What should 890 Agent know about your preferences? These instructions apply to future requests and do not change task permissions.');
                line.dataset.search=title.toLocaleLowerCase();text.setAttribute('aria-label',title);
                text.placeholder=ui('例如：优先使用中文回答，交付前核对文件是否可以打开。','For example, reply in Chinese and check that delivered files open.');
                cancelButton.textContent=ui('取消','Cancel');saveButton.textContent=ui('保存指令','Save');
                if(['已保存','Saved'].includes(status.textContent))notice(ui('已保存','Saved'));
                const failure=['设置未能保存，请检查浏览器的本地存储权限后重试。','Couldn’t save settings. Check your browser’s local storage permissions and try again.'];
                if(failure.includes(status.textContent))notice(ui(...failure),true);
                memoryEntry?.refreshLanguage();
            };
            section.refreshSettingsLanguage();
        }
        function shortcutSettings(section){
            const editable=group(section,'可自定义快捷键');
            const refreshers=[];
            refreshShortcuts=settings=>refreshers.forEach(refresh=>refresh(settings));
            for(const [action,item] of Object.entries(shortcuts)){
                if(!shortcutAvailable(action))continue;
                const controls=make('div','agent-settings-shortcut-list');
                row(editable,ui(item.label,item.en || item.label),'',controls);
                controls.dataset.shortcutAction=action;
                let capture=null,pendingOwner=null,lastView='';
                function iconButton(label,path,click){
                    const node=button('',click,'agent-settings-shortcut-icon');
                    node.setAttribute('aria-label',label);node.title=label;node.append(icon(path));return node;
                }
                function focusKey(key){
                    const candidates=[...controls.querySelectorAll('[data-shortcut-edit]')];
                    (candidates.find(node=>node.dataset.shortcutEdit===key)||candidates[0])?.focus();
                }
                function finish(key,focus=true){
                    root.clearTimeout(capture?.timer);
                    capture=null;pendingOwner=null;paint(store.get(),true);
                    if(focus)focusKey(key);
                }
                function apply(mode,previous,key,owner){
                    const session=capture,confirmation=pendingOwner;
                    const update=()=>{
                        if(!dialog.open || !controls.isConnected || session!==capture || confirmation!==pendingOwner)return;
                        commit(mode,previous,key,owner);
                    };
                    if(root.navigator?.locks)return root.navigator.locks.request(KEY+'-shortcuts',update).catch(()=>notice('快捷键写入失败，请重试。',true));
                    update();
                }
                function commit(mode,previous,key,owner){
                    const result=editShortcut(action,mode,previous,key,store.get(),owner);
                    if(result.error){notice(result.error,true);return;}
                    if(result.owner){
                        pendingOwner=result.owner;
                        const question=make('div','agent-settings-confirm');
                        question.setAttribute('role','alertdialog');question.setAttribute('aria-label','重新分配快捷键');
                        question.append(make('p','','将 '+shortcutLabel(key)+' 从“'+shortcuts[result.owner].label+'”移至“'+item.label+'”？'));
                        const cancel=button('取消',()=>finish(previous)),confirm=button('重新分配',()=>apply(mode,previous,key,result.owner));
                        question.append(cancel,confirm);controls.replaceChildren(question);cancel.focus();return;
                    }
                    if(save(result.patch,false)){finish(key||previous);notice('已保存');}
                }
                function start(mode,previous){
                    notice('');capture={mode,previous};pendingOwner=null;paint(store.get(),true);
                    controls.querySelector('input').focus();
                }
                function captureRow(){
                    const line=make('div','agent-settings-shortcut-control');
                    const input=make('input','agent-settings-shortcut-input');input.readOnly=true;input.placeholder='按下快捷键';
                    input.setAttribute('aria-label','录制'+item.label+'快捷键');
                    const current=capture;
                    const clearFirst=()=>{
                        root.clearTimeout(current.timer);current.first='';input.value='';
                    };
                    input.addEventListener('compositionstart',clearFirst);
                    input.addEventListener('keydown',event=>{
                        event.preventDefault();event.stopPropagation();
                        if(event.isComposing || event.keyCode===229 || ['Dead','Process'].includes(event.key)){clearFirst();return;}
                        if(event.repeat || ['Control','Shift','Alt','Meta','AltGraph'].includes(event.key))return;
                        if(event.key==='Escape'&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey){finish(current.previous);return;}
                        const key=shortcutFromEvent(event);
                        if(!key){clearFirst();notice(keyError(action,null),true);return;}
                        if(current.first){
                            const sequence=current.first+' '+key;clearFirst();apply(current.mode,current.previous,sequence);
                        }else if(key.includes('+') || singleStrokeActions.has(action) || reservedShortcuts.has(key)){
                            apply(current.mode,current.previous,key);
                        }else{
                            current.first=key;input.value=shortcutLabel(key)+' …';
                            current.timer=root.setTimeout(()=>{
                                if(capture!==current || !dialog.open || !input.isConnected || document.activeElement!==input)return;
                                clearFirst();apply(current.mode,current.previous,key);
                            },sequenceTimeout);
                        }
                    });
                    input.addEventListener('blur',()=>{if(capture===current&&!pendingOwner&&input.isConnected)finish(current.previous,false);});
                    const cancel=button('取消',()=>finish(current.previous));cancel.addEventListener('mousedown',e=>e.preventDefault());
                    line.append(input,cancel);return line;
                }
                function paint(settings,force=false){
                    const bindings=shortcutBindings(action,settings),custom=Boolean(settings[item.field]);
                    const signature=JSON.stringify([bindings,custom]);
                    if(!force && (capture||lastView===signature))return;
                    lastView=signature;controls.replaceChildren();
                    const shown=bindings.length?bindings:[null];
                    const defaults=defaultBindings(action);
                    const resetIndex=Math.max(0,shown.findIndex((key,index)=>key!==defaults[index]));
                    shown.forEach((key,index)=>{
                        if(capture && capture.mode!=='append' && capture.previous===key){controls.append(captureRow());return;}
                        const line=make('div','agent-settings-shortcut-control');
                        const label=make('kbd','',key?bindingLabel(action,key,settings):'未设置');
                        const name=(key?'修改':'设置')+item.label+'快捷键',add='追加'+item.label+'快捷键';
                        const edit=iconButton(name,icons.personalization,event=>start(key?(event.shiftKey?'append':'replace'):'set',key));
                        edit.dataset.shortcutEdit=key||'';
                        if(key){
                            edit.title=name+'（Shift + 点击追加）';
                            edit.addEventListener('mousemove',event=>edit.setAttribute('aria-label',event.shiftKey?add:name));
                            edit.addEventListener('mouseleave',()=>edit.setAttribute('aria-label',name));
                            edit.addEventListener('keydown',event=>{
                                if(event.shiftKey&&!event.ctrlKey&&!event.altKey&&!event.metaKey&&['Enter',' '].includes(event.key)){
                                    event.preventDefault();event.stopPropagation();if(!event.repeat)start('append',key);
                                }
                            });
                        }
                        line.append(label,edit);
                        if(key)line.append(iconButton('移除 '+bindingLabel(action,key,settings),'<path d="m6 6 12 12M18 6 6 18"/>',()=>apply('remove',key,null)));
                        if(custom && index===resetIndex)line.append(iconButton('还原'+item.label+'快捷键','<path d="M3 10a8 8 0 1 1 1 7M3 4v6h6"/>',()=>apply('reset',null,null)));
                        controls.append(line);
                    });
                    if(capture?.mode==='append')controls.append(captureRow());
                }
                refreshers.push(paint);paint(store.get());
            }
            row(editable,'按键范围','按下单键后等一秒即可保存。支持连续按键的操作可在一秒内按第二键，例如 G K。F3 和 Shift + F3 用于查找。');
            const sendLabel=sendShortcutOptions().find(([id])=>id===store.get().send_shortcut)[1];
            const card=group(section,'常用快捷键');for(const [title,key]of [['下一处 / 上一处匹配','Enter / Shift + Enter'],['输入技能与操作','/'],['输入换行','Shift + Enter'],['发送消息',sendLabel],['关闭弹窗','Esc']])row(card,title,'',make('kbd','',key));
        }
        function integrationAvailability(item,control,key,description,unavailable){
            const update=()=>{control.disabled=!context()[key];item.querySelector('p').textContent=control.disabled?unavailable:description;item.dataset.search=item.textContent.toLocaleLowerCase();};
            update();if(control.disabled)readyChat().then(()=>{if(dialog.open && item.isConnected)update();}).catch(()=>{});
        }
        function archives(section){
            const copies=new Map();
            function localized(node,update){
                copies.set(node,update);update();
                return node;
            }
            function caption(node,zh,en){
                return localized(node,()=>{node.textContent=ui(zh,en);});
            }
            function archivedIndex(){return archiveIndex(items,Fuse,ui('无标题聊天','Untitled chat'));}
            function countChats(value){return ui(value+' 个聊天',value+(value===1?' chat':' chats'));}
            const ticket=settingsRender,bar=make('div','agent-archives-tools'),input=make('input','agent-settings-search'),list=make('div','agent-archives-list');
            const feedback=make('div','agent-archives-feedback');feedback.setAttribute('role','status');
            const removeAll=caption(button('',()=>askDelete(index.rows,()=>ui('所有已归档的聊天','all archived chats'),removeAll)),'删除所有已归档的聊天','Delete all archived chats');
            const state=caption(make('p','agent-settings-empty'),'正在加载已归档的聊天…','Loading archived chats…');state.setAttribute('role','status');
            input.type='search';localized(input,()=>{input.placeholder=ui('搜索已归档的聊天','Search archived chats');input.setAttribute('aria-label',input.placeholder);});
            bar.hidden=true;section.append(bar,feedback,state,list);
            let frame,owner,items=[],index,Fuse,busy=null,project=null,sort='updated';
            const attached=()=>dialog.open&&ticket===settingsRender&&section.isConnected;
            const current=()=>attached()&&chat()===frame&&context().ownerId===owner;
            function setLocale(){
                for(const [node,update] of copies){if(node.isConnected)update();else copies.delete(node);}
                if(index?.rows.some(row=>row.generatedTitle)){
                    index=archivedIndex();if(input.value.trim() && !busy)renderList();
                }
            }
            section.refreshSettingsLanguage=setLocale;
            function displayDate(value){return new Intl.DateTimeFormat(ui('zh-CN','en'),{year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}).format(value);}
            function renderList(){
                bar.hidden=!items.length;
                removeAll.hidden=project!==null||Boolean(input.value.trim());
                removeAll.disabled=Boolean(busy);
                list.replaceChildren();for(const node of copies.keys())if(!node.isConnected)copies.delete(node);const groups=index.groups(input.value,sort,project);
                state.hidden=groups.length>0;
                caption(state,groups.length?'':items.length?'未找到匹配的归档聊天':'暂无已归档的聊天',groups.length?'':items.length?'No matching archived chats':'No archived chats');
                for(const value of groups){
                    const card=group(list,project===null?value.label||ui('无项目','No project'):'');
                    if(project===null){
                        const heading=card.previousElementSibling;
                        if(!value.label){const label=make('span');caption(label,'无项目','No project');heading.replaceChildren(label);}
                        const count=make('span','agent-archives-count');localized(count,()=>{count.textContent=countChats(value.items.length);});heading.append(count);
                        if(value.id&&value.label){
                            const menu=make('details','agent-archive-project-menu'),trigger=make('summary','','⋯');
                            localized(trigger,()=>trigger.setAttribute('aria-label',ui(value.label+'的项目操作','Project actions for '+value.label)));
                            const action=caption(button('',()=>{menu.open=false;askDelete(value.items,()=>value.label,trigger);}),'删除项目中所有已归档的聊天','Delete all in project');
                            action.disabled=Boolean(busy);menu.append(trigger,action);heading.append(menu);
                        }
                    }
                    for(const item of value.items){
                        const control=caption(button('',()=>restore(item,control)),'取消归档','Unarchive');control.dataset.archiveId=item.id;control.disabled=Boolean(busy);
                        const title=()=>item.generatedTitle?ui('无标题聊天','Untitled chat'):item.title;
                        const actions=make('div','agent-archive-actions'),remove=button('',()=>askDelete([item],title,remove));
                        localized(remove,()=>{remove.setAttribute('aria-label',ui('删除 '+title(),'Delete archived chat '+title()));remove.title=ui('删除聊天','Delete chat');});remove.disabled=Boolean(busy);
                        remove.append(icon('<path d="M3 6h18m-13 0V4h8v2M5 6l1 14h12l1-14M10 10v6m4-6v6"/>'));
                        actions.append(control,remove);const line=row(card,title(),item.updated?displayDate(item.updated):'',actions);
                        if(item.generatedTitle)caption(line.querySelector('.agent-settings-row-title'),'无标题聊天','Untitled chat');
                        if(item.updated){const date=line.querySelector('p');localized(date,()=>{date.textContent=displayDate(item.updated);});}
                    }
                }
            }
            async function askDelete(rows,label,trigger){
                if(!current()||busy||!rows.length)return;
                busy='deleting';
                const prompt=make('dialog','agent-archive-confirm'),title=make('h3'),
                      details=make('p'),actions=make('div','agent-settings-inline-actions');
                localized(title,()=>{title.textContent=ui('删除'+label()+'？','Delete '+label()+'?');prompt.setAttribute('aria-label',title.textContent);});
                localized(details,()=>{details.textContent=ui('正在核对 '+countChats(rows.length)+'…','Checking '+countChats(rows.length)+'…');});
                const cancel=caption(button('',close),'取消','Cancel'),confirm=caption(button('',submit),'永久删除','Delete permanently');
                const available=()=>current()&&prompt.open,plans=[],removed=new Set(),errors=[];
                let sending=false;
                confirm.disabled=true;actions.append(cancel,confirm);prompt.append(title,details,actions);section.append(prompt);
                prompt.addEventListener('cancel',event=>{if(sending)event.preventDefault();});
                function release(){
                    if(!prompt.isConnected)return;
                    prompt.remove();busy=null;
                    if(current()){
                        removeAll.disabled=false;
                        for(const control of list.querySelectorAll('button'))control.disabled=false;
                        if(trigger.isConnected)trigger.focus();
                    }
                }
                function close(){prompt.close();release();}
                prompt.addEventListener('close',release,{once:true});
                prompt.showModal();cancel.focus();
                try{
                    for(const item of rows){
                        if(!available())return;
                        const plan=await frame.chatArchiveSettings.prepareDeletion(item.id,item.snapshot);
                        if(!available())return;
                        if(plan.deleted)throw Error(ui('聊天已删除，请重新打开列表。','This chat was deleted. Reopen the list.'));
                        plans.push({item,plan});
                    }
                    const impacts=plans.filter(x=>x.plan.attachments).map(({item,plan})=>({item,view:plan.view()}));
                    localized(details,()=>{details.textContent=ui('将永久删除 '+countChats(plans.length)+'，此操作无法撤销。','This will permanently delete '+countChats(plans.length)+'. You can’t undo this.')+impacts.map(({item,view})=>'\n'+item.title+ui('：',': ')+view.message).join('');});
                    confirm.disabled=false;
                    if(plans.length===1&&impacts.length){copies.delete(confirm);confirm.textContent=impacts[0].view.confirmText;}
                }catch(error){if(available()){copies.delete(details);details.textContent=error.message||ui('无法核对删除范围。','Couldn’t check which chats would be deleted.');}}
                async function submit(){
                    if(!available()||sending||confirm.disabled)return;
                    sending=true;cancel.disabled=confirm.disabled=true;
                    try{
                        for(const {item,plan} of plans){
                            if(!available()||removed.has(item.id))continue;
                            try{
                                const outcome=await plan.confirm(available);
                                if(!available()||outcome.close)return;
                                if(outcome.deleted){removed.add(item.id);continue;}
                                if(plans.length===1&&outcome.view){
                                    copies.delete(details);copies.delete(confirm);details.textContent=outcome.view.message;confirm.textContent=outcome.view.confirmText;
                                    confirm.disabled=false;return;
                                }
                                errors.push(item.title+ui('：请重新核对删除结果。',': Check the deletion result.'));
                            }catch(error){errors.push(item.title+ui('：',': ')+(error.message||ui('删除结果待核对。','The deletion result needs to be checked.')));}
                        }
                        if(removed.size)await frame.chatArchiveSettings.removed([...removed]);
                        if(!available())return;
                        localized(feedback,()=>{feedback.textContent=ui('已删除 '+countChats(removed.size)+'。','Deleted '+countChats(removed.size)+'. ')+errors.join(' ');});
                        close();await load();
                    }catch(error){if(available()){copies.delete(details);details.textContent=error.message||ui('删除结果待核对。','The deletion result needs to be checked.');}}
                    finally{sending=false;cancel.disabled=false;}
                }
            }
            async function restore(item,control){
                if(!current()||busy)return;
                busy=item.id;const controls=[...list.querySelectorAll('button')],position=controls.indexOf(control);
                for(const node of controls)node.disabled=true;
                caption(feedback,'正在取消聊天归档…','Unarchiving chat…');
                try{
                    const saved=await frame.chatArchiveSettings.restore(item.id);
                    if(!current())return;
                    if(saved?.id!==item.id||saved.archived!==false)throw Error(ui('无法取消归档聊天','Couldn’t unarchive chat'));
                    items=items.filter(row=>row.id!==item.id);index=archivedIndex();
                    const view=button('',async()=>{
                        if(!current())return;view.disabled=true;notice('');
                        try{await frame.chatArchiveSettings.view(item.id);if(current()){dialog.close();frame.focus();}}
                        catch(error){if(current()){notice(error.message,true);view.disabled=false;}}
                    });
                    copies.delete(feedback);feedback.replaceChildren(caption(make('span'),'聊天已取消归档','Unarchived chat'),caption(view,'查看','View'));
                }catch(error){if(current()){copies.delete(feedback);feedback.textContent=error.message||ui('无法取消归档聊天','Couldn’t unarchive chat');}}
                finally{
                    busy=null;
                    if(current()){
                        const restoreFocus=document.activeElement===control||document.activeElement===document.body;
                        renderList();
                        if(restoreFocus){const next=[...list.querySelectorAll('button')];(next[Math.min(position,next.length-1)]||feedback.querySelector('button')||input).focus();}
                    }
                }
            }
            async function load(){
                try{
                    frame=await readyChat();if(!attached())return;
                    if(!frame?.chatArchiveSettings)throw Error(ui('请刷新工作台后再打开已归档聊天。','Reload the workbench and reopen archived chats.'));
                    owner=context().ownerId;
                    const [library,records]=await Promise.all([import('/static/vendor/fuse/7.5.0/fuse.basic.min.mjs?v=8d0ff71fbe94'),frame.chatArchiveSettings.list()]);
                    if(!current())return;
                    Fuse=library.default;items=records.filter(item=>item.archived&&item.id);index=archivedIndex();
                    const projects=[...new Map(index.rows.map(item=>[item.project,item.label])).entries()].sort((a,b)=>a[1].localeCompare(b[1]));
                    function filterSelect(labels,value,options,change){
                        const control=select(ui(...labels),value,options.map(([id,zh,en])=>[id,ui(zh,en)]),change);
                        const native=control.tagName==='SELECT'?control:control.querySelector('select');
                        localized(native,()=>{
                            native.setAttribute('aria-label',ui(...labels));
                            options.forEach(([,zh,en],i)=>{native.options[i].textContent=ui(zh,en);});
                            root.StudioSelect?.enhance(native)?.refresh();
                        });
                        return control;
                    }
                    const chooseProject=filterSelect(['按项目筛选已归档的聊天','Filter archived chats by project'],project===null?'all':'project:'+project,
                        [['all','所有项目','All projects'],...projects.map(([id,label])=>['project:'+id,label||'无项目',label||'No project'])],value=>{project=value==='all'?null:value.slice(8);renderList();});
                    const ordering=filterSelect(['排序方式','Sort by'],sort,[['updated','更新时间','Updated'],['created','创建时间','Created'],['alphabetical','按字母顺序','Alphabetical']],value=>{sort=value;renderList();});
                    bar.replaceChildren(input,chooseProject,ordering,removeAll);renderList();
                }catch(error){if(attached()){copies.delete(state);state.hidden=false;state.replaceChildren(make('span','',error.message||ui('无法加载已归档的聊天','Couldn’t load archived chats')),caption(button('',load),'重试','Retry'));}}
            }
            input.addEventListener('input',()=>{if(index)renderList();});void Promise.resolve().then(load);
        }
        function integrations(section,id){
            const labels={plugins:['插件','管理已经安装的插件及其启用状态。','管理插件'],browser:['浏览器','在当前聊天中打开浏览器，查看页面、截图和下载记录。','打开浏览器']};
            const [title,description,label]=labels[id],card=group(section,'');
            const control=button(label,()=>route(id)),item=row(card,title,description,control);
            if(id==='browser'){
                integrationAvailability(item,control,'browserAvailable',description,'先开始一个聊天，再打开该聊天的浏览器。');
                const toggle=button('',()=>{
                    const enabled=!store.get().browser_show_full_url;
                    if(save({browser_show_full_url:enabled}))toggle.setAttribute('aria-checked',String(enabled));
                },'agent-settings-switch');
                toggle.setAttribute('role','switch');toggle.setAttribute('aria-label','显示完整网址');
                toggle.setAttribute('aria-checked',String(store.get().browser_show_full_url));
                row(card,'显示完整网址','在地址栏中显示路径、查询参数和片段。',toggle);
                row(card,'批注截图','选择何时为网页批注附上所选内容的截图。',preference('browser-annotation-screenshots-mode','批注截图',[['always','始终附上'],['necessary','仅拖选区域时附上']]));
                if(chat()?.localAgentChat?.api?.status?.capabilities?.browser_bookmarks===true && root.WorkbenchBrowserBookmarks){
                    row(card,'书签','查看和管理已保存的网页和文件夹。',pageLink('管理书签','browser-bookmarks','browser-bookmarks'));
                    row(card,'书签栏','',preference(root.WorkbenchBrowserBookmarks.setting,'书签栏显示方式',root.WorkbenchBrowserBookmarks.modes));
                }
                if(chat()?.localAgentChat?.api?.status?.capabilities?.browser_history===true)
                    row(card,'浏览历史','搜索、重访或移除浏览过的网页。',pageLink('管理浏览历史','browser-history','browser-history'));
                if(chat()?.localAgentChat?.api?.status?.capabilities?.browser_downloads===true)
                    row(card,'下载历史','查看和管理浏览器下载的文件。',pageLink('管理下载历史','browser-downloads','browser-downloads'));
                const browserApi=chat()?.localAgentChat?.api;
                if(browserApi?.status?.capabilities?.browser_clear_data===true){
                    const clear=button('清除浏览数据',()=>root.WorkbenchBrowserClearData.open({api:browserApi,owner:()=>context().ownerId,trigger:clear}));
                    row(card,'浏览数据','选择要从内置浏览器中清除的数据和时间范围。',clear);
                }
            }
        }
        let storageLoading=null;
        function loadStoragePanel(){
            if(root.StoragePanel)return Promise.resolve(root.StoragePanel);
            if(storageLoading)return storageLoading;
            const host=make('dialog','storage-manager-root storage-manager-dialog agent-settings-storage');
            host.id='storageManagerRoot';host.setAttribute('aria-label','存储管理');document.body.append(host);
            const style=make('link'),script=make('script'),icons=make('script');
            style.rel='stylesheet';style.href='/static/css/storage-panel.css?v=2026.09.29.1795445521';
            script.src='/static/js/storage-panel.js?v=2026.09.29.1795445524';
            icons.src='/static/vendor/js/lucide.js?v=2026.09.29.1795445525';
            function load(node){return new Promise((resolve,reject)=>{
                node.onload=resolve;node.onerror=()=>reject(new Error('存储管理未加载成功，请稍后重试。'));document.head.append(node);
            });}
            storageLoading=Promise.all([load(style),root.lucide || load(icons).catch(()=>{})]).then(()=>load(script)).then(()=>{
                if(!root.StoragePanel)throw new Error('存储管理组件不可用，请刷新后重试。');return root.StoragePanel;
            }).catch(error=>{host.remove();style.remove();script.remove();icons.remove();storageLoading=null;throw error;});
            return storageLoading;
        }
        function connections(section){
            const card=group(section,'');
            const manage=button('管理 SSH 主机',()=>{
                const frame=chat(),hosts=frame?.chatRemoteFiles,origin=context(),ticket=settingsRender;
                if(!hosts?.available()){notice('当前聊天无法管理远程文件主机。',true);return;}
                const restore=error=>{
                    const now=context();
                    if(dialog.open || settingsRender!==ticket+1 || chat()!==frame || now.ownerId!==origin.ownerId || now.configurationContextKey!==origin.configurationContextKey)return;
                    dialog.showModal();render();
                    pages.querySelector('[data-settings-link="manage-ssh"]')?.focus();
                    if(error)notice(error,true);
                };
                dialog.addEventListener('close',async()=>{
                    try{
                        root.switchUI?.(document.querySelector('.nav-item[onclick*="gpt-chat"]'),'gpt-chat');
                        if(!await hosts.open({manageHosts:true,onReturn:restore}))restore('当前聊天无法管理远程文件主机。');
                    }catch(error){restore(error.message||'暂时无法打开远程文件主机管理。');}
                },{once:true});
                dialog.close();
            });
            manage.dataset.settingsLink='manage-ssh';
            row(card,'SSH 文件主机','添加或管理用于浏览远程文件的 SSH 主机。',manage);
        }
        function storage(section){
            const card=group(section,''),updates=[];
            function link(title,description,label,target,key){
                const control=pageLink('',target,key),line=row(card,ui(...title),ui(...description),control);
                const update=()=>{
                    line.querySelector('.agent-settings-row-title').textContent=ui(...title);
                    line.querySelector('p').textContent=ui(...description);
                    control.textContent=ui(...label);line.dataset.search=line.textContent.toLocaleLowerCase();
                };
                updates.push(update);update();
            }
            section.refreshSettingsLanguage=()=>updates.forEach(update=>update());
            if(context().managedWorktreesAvailable===true){
                link(['管理工作树','Manage worktrees'],['查看工作副本和清理设置。','Review working copies and cleanup settings.'],['管理工作树','Manage worktrees'],'worktrees','storage-worktrees');
            }
            link(['已归档的聊天','Archived chats'],['恢复或删除单个已归档的聊天。','Restore or delete individual archived chats.'],['管理已归档的聊天','Manage archived chats'],'archives','storage-archives');
            link(['素材与缓存','Media and cache'],['查看本机素材、缓存和回收站。','View local media, cache, and trash.'],['查看数据管理','View data controls'],'data','storage-data');
        }
        function data(section){const card=group(section,'本机存储');const control=button('打开存储管理',async()=>{
            control.disabled=true;notice('正在打开存储管理…');
            try {
                const panel=await loadStoragePanel();
                if(!dialog.open || !control.isConnected)return;
                control.disabled=false;control.focus();notice('');await panel.open();
            } catch(error){notice(error.message || '存储管理暂时无法打开，请重试。',true);}finally{control.disabled=false;}
        });row(card,'存储管理','查看素材和缓存占用、缺失素材及回收站。打开此页面不会删除文件。',control);
        }
        function api(section){const card=group(section,'');row(card,'API 设置','工作台与跨境数据源的 API、MCP 和凭证设置。',button('配置 API',()=>open('api')));}
        function mcp(section){const card=group(section,''),control=button('管理 MCP 连接',()=>route('mcp')),description='添加服务器，管理启用状态并测试工具连接。';const item=row(card,'MCP 连接',description,control);integrationAvailability(item,control,'mcpSettingsAvailable',description,'当前服务尚不支持 MCP 设置，请在服务更新后重试。');}
        function syncApiVisibility(){apiFrame?.contentWindow?.postMessage?.({type:'studio-page-visibility',active:dialog.open && !apiPanel.hidden},location.origin);}
        function showApi(){
            if(apiFrame)return;
            apiFrame=make('iframe','agent-settings-api-frame');apiFrame.title='API 设置';apiFrame.id='agent-settings-api-frame';
            apiFrame.addEventListener('load',()=>{apiFrame.contentDocument?.addEventListener('keydown',focusSettingsSearch);syncApiVisibility();if(pendingApiModule){apiFrame.contentWindow?.activateApiModule?.(pendingApiModule);pendingApiModule='';}});
            apiFrame.src='/static/api-settings.html?embed=agent-settings';apiPanel.append(apiFrame);
        }
        function hooksSettings(section){
            hooksEntry=root.AgentHooks.mount(section,{ui,context:()=>{
                const current=context();
                return {api:chat()?.localAgentChat?.api,owner:current.ownerId,project:current.configurationProjectId || null};
            }});
        }
        function configuration(section){
            const ticket=settingsRender;configurationEntry=layeredConfiguration() ? root.AgentConfiguration.create({document,host:root,getContext:()=>({api:chat()?.localAgentChat?.api,owner:context().ownerId,available:context().configurationLayersAvailable===true && chat()?.localAgentChat?.available===true,projectId:context().configurationProjectId,model:context().configurationModel,contextKey:context().configurationContextKey}),isCurrent:()=>dialog.open && ticket===settingsRender,notify:notice}) : createConfiguration({document,host:root,getContext:()=>({api:chat()?.localAgentChat?.api,owner:context().ownerId,available:context().customFileHandlersAvailable===true}),isCurrent:()=>dialog.open && ticket===settingsRender,notify:notice});section.replaceChildren(configurationEntry.element);const control=configurationEntry;Promise.resolve().then(()=>{if(ticket===settingsRender)control.load();});
        }
        function worktrees(section){
            const ticket=settingsRender,options={document,host:root,getContext:()=>({...chat()?.getWorktreeContext?.(),projectId:null,conversationId:null}),isCurrent:()=>dialog.open && ticket===settingsRender,notify:notice};
            const manager=root.ChatWorktrees.create({...options,onOpen:(id)=>{dialog.close();return chat()?.openWorktreeConversation?.(id);}}),settings=options.getContext()?.api?.status?.capabilities?.managed_worktree_settings===true?createWorktreeSettings(options):null;
            worktreesEntry={dispose(){settings?.dispose();manager.dispose();}};section.replaceChildren(make('h2','','Worktrees'),...(settings?[settings.element]:[]),manager.element);Promise.resolve().then(()=>{if(ticket===settingsRender){settings?.load();manager.load();}});
        }
        function git(section){
            row(group(section,'代码审查'),'审查位置','选择在当前聊天或一个新聊天中查看审查结果。',preference('review_delivery','审查位置',[['inline','当前聊天'],['detached','新聊天']]));
            const prefix=make('input','agent-git-branch-prefix');prefix.type='text';prefix.value=store.get().git_branch_prefix;prefix.placeholder='codex/';prefix.setAttribute('aria-label','分支前缀');
            const savePrefix=()=>{if(prefix.value!==store.get().git_branch_prefix)save({git_branch_prefix:prefix.value});};
            prefix.addEventListener('blur',savePrefix);prefix.addEventListener('keydown',event=>{if((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase()==='s'){event.preventDefault();savePrefix();}});
            row(group(section,''),'分支前缀','创建新分支时使用的名称前缀。',prefix);
            function instructionRow(key,className,title,description,placeholder){
                const input=make('textarea',className),saved=make('span','agent-git-instruction-saved');
                let savedValue=store.get()[key],timer;
                input.rows=6;input.maxLength=8000;input.value=savedValue;input.placeholder=placeholder;
                input.setAttribute('aria-label',title);saved.setAttribute('aria-live','polite');
                const saveButton=button('保存',persist);saveButton.hidden=true;
                const actions=make('div'),field=row(section,title,description,actions);
                actions.append(saveButton,saved);field.classList.add('agent-git-instruction');field.append(input);
                function persist(){
                    if(input.value===savedValue)return;
                    clearTimeout(timer);
                    if(!save({[key]:input.value},false))return;
                    savedValue=input.value;
                    if(document.activeElement===saveButton)input.focus();
                    saveButton.hidden=true;saved.replaceChildren(icon('<path d="m5 12 4 4L19 6"/>'),'已保存');
                    timer=setTimeout(()=>{saved.textContent='';},3000);
                }
                input.addEventListener('input',()=>{
                    clearTimeout(timer);saved.textContent='';
                    saveButton.hidden=input.value===savedValue;
                    if(!saveButton.hidden)timer=setTimeout(persist,3000);
                });
                input.addEventListener('blur',event=>{if(event.relatedTarget!==saveButton)persist();});
                input.addEventListener('keydown',event=>{
                    if((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase()==='s'){event.preventDefault();persist();}
                });
                return ()=>{persist();clearTimeout(timer);};
            }
            const prDraft=make('input','agent-git-pr-draft');prDraft.type='checkbox';prDraft.checked=store.get().git_pr_draft;prDraft.setAttribute('aria-label','默认创建草稿 PR');prDraft.addEventListener('change',()=>{if(!save({git_pr_draft:prDraft.checked}))prDraft.checked=store.get().git_pr_draft;});
            row(group(section,''),'默认创建草稿 PR','创建时仍可更改；GitLab 浏览器表单由你在网站确认。',prDraft);
            const flushCommit=instructionRow('git_commit_instructions','agent-git-commit-instructions','提交指令','将添加到提交信息生成提示中','添加提交信息指引…');
            const flushPr=instructionRow('git_pr_instructions','agent-git-pr-instructions','Pull Request 指令','将添加到 PR 标题/描述生成提示中','添加 Pull Request 指引…');
            gitInstructionsSave=()=>{flushCommit();flushPr();};
        }
        function viewerSettings(section){
            section.dataset.viewerPreferences='';
            const ticket=settingsRender;
            root.AgentViewerSettings.mount(section,{context:viewerContext,ui,onPreferences:viewerAvailability,
                isCurrent:()=>dialog.open && settingsRender===ticket && section.isConnected});
        }
        function projectImport(section){
            const ticket=settingsRender;
            root.AgentProjectImport.mount(section,{getApi:()=>chat()?.localAgentChat?.api,owner:()=>context().ownerId,
                projectId:()=>context().configurationProjectId,ui,isCurrent:()=>dialog.open && settingsRender===ticket && section.isConnected,openSkills:(options,current)=>route('skills',options,current),
                openChat:(id,current)=>route('imported-chat',{ownerId:context().ownerId,conversationId:id,isCurrent:current},current)});
        }
        const builders={viewers:viewerSettings,import:projectImport,'hooks-settings':hooksSettings,git,worktrees,storage,connections,configuration,general,appearance,notifications,voice,personalization,shortcuts:shortcutSettings,data,api,mcp,archives,plugins:node=>integrations(node,'plugins'),browser:node=>integrations(node,'browser')};
        function render(){
            unsubscribeArchive?.();unsubscribeArchive=null;
            refreshShortcuts=null;
            browserHistory?.dispose();browserHistory=null;
            refreshTerminalShell=null;
            refreshNotificationPermission=null;
            refreshStartupStatus=null;
            memoryEntry?.dispose();memoryEntry=null;
            refreshAppearance=null;
            gitInstructionsSave?.();gitInstructionsSave=null;
            worktreesEntry?.dispose();worktreesEntry=null;
            openTargetPreference?.dispose();openTargetPreference=null;configurationEntry?.dispose();configurationEntry=null;hooksEntry?.dispose();hooksEntry=null;settingsRender++;
            if(selected==='voice' && !supportsSection('voice'))selected='general';
            for(const node of pages.querySelectorAll('select'))root.StudioSelect?.enhance(node)?.destroy();
            pages.replaceChildren();content.scrollTop=0;
            const apiActive=selected==='api';apiPanel.hidden=!apiActive;pages.hidden=apiActive;content.classList.toggle('is-api',apiActive);if(apiActive)showApi();syncApiVisibility();
            updateSearch();
            for(const [id,zh,en] of sections){
                const label=ui(zh,en),downloadPage=selected==='browser-downloads';
                const historyPage=id==='browser' && (selected==='browser-history' || selected==='browser-bookmarks' || downloadPage);
                const licensePage=id==='general' && selected==='open-source-licenses';
                const supported=supportsSection(id),active=supported && (id===selected || historyPage || licensePage);
                navButtons.get(id).setAttribute('aria-current',active?'page':'false');
                if(id===selected && !supported)pages.append(make('p','agent-settings-empty',ui('此设置在当前环境中不可用。','This setting is unavailable in the current environment.')));
                if(!active || apiActive)continue;
                const section=make('section','agent-settings-section');
                if(licensePage){openSourceLicenses(section);pages.append(section);continue;}
                if(historyPage){
                    pages.append(section);const ticket=settingsRender,openingOwner=context().ownerId,openingChat=context().conversationId;
                    readyChat().then(frame=>{
                        if(ticket!==settingsRender || !dialog.open || openingOwner && openingOwner!==context().ownerId)return;
                        if(selected==='browser-bookmarks'){
                            if(!root.WorkbenchBrowserBookmarks || frame.localAgentChat?.api?.status?.capabilities?.browser_bookmarks!==true){section.textContent='书签暂不可用';return;}
                            browserHistory=root.WorkbenchBrowserBookmarks.manager(section,{api:frame.localAgentChat.api,owner:()=>context().ownerId,onBack:backToBrowser,autofocus:document.activeElement===section,
                                viewport:frame.WorkbenchBrowserViewport,general:()=>!openingChat || !context().conversationId,open:async(entry,newTab)=>{
                                    if(openingChat!==context().conversationId)throw Error('当前聊天已变化，请重新打开书签。');
                                    await frame.localAgentBrowser.openBookmark(entry,newTab);
                                    if(ticket===settingsRender){dialog.close();root.switchUI?.(document.querySelector('.nav-item[onclick*="gpt-chat"]'),'gpt-chat');frame.focus();}
                                }});
                            return;
                        }
                        const controller=downloadPage?root.WorkbenchBrowserDownloads:root.WorkbenchBrowserHistory;
                        if(!controller || frame.localAgentChat?.api?.status?.capabilities?.[downloadPage?'browser_downloads':'browser_history']!==true){section.textContent=downloadPage?'下载历史暂不可用':'浏览历史暂不可用';return;}
                        browserHistory=controller.mount(section,{
                            api:frame.localAgentChat.api,owner:()=>context().ownerId,onBack:backToBrowser,autofocus:document.activeElement===section,
                            useGeneral:()=>!openingChat || !context().conversationId,viewport:frame.WorkbenchBrowserViewport,
                            originalMissing:async()=>{
                                try{await frame.localAgentChat.api.call('/browser?conversation_id='+encodeURIComponent(openingChat));}
                                catch(error){if(error.status===404)return true;throw error;}
                                return false;
                            },
                            revisit:async (url,historyId)=>{
                                if(openingChat && openingChat!==context().conversationId)throw new Error('当前聊天已变化，请重新打开浏览历史。');
                                if(!frame.localAgentBrowser)throw new Error('当前聊天尚未就绪，请稍后重试。');
                                await frame.localAgentBrowser.revisit(url,historyId);
                                if(ticket===settingsRender){dialog.close();root.switchUI?.(document.querySelector('.nav-item[onclick*="gpt-chat"]'),'gpt-chat');frame.focus();}
                            }
                        });
                    }).catch(error=>{if(ticket===settingsRender)section.textContent=error.message || '无法加载浏览历史';});
                    continue;
                }
                section.append(make('h2','',label));builders[id](section);
                if(id==='voice')section.dataset.voiceSettings='';
                pages.append(section);
            }
        }
        root.addEventListener('message',event=>{
            if(!dialog.open || event.origin!==root.location.origin || event.source!==chat())return;
            if(event.data?.type==='studio-chat-ready'){
                if(selected==='hooks-settings' && !hooksEntry && supportsSection(selected))render();
                else updateSearch();
                return;
            }
            if(event.data?.type!=='agent-dictation-availability')return;
            const available=chat()?.chatComposerDictation?.soundsAvailable===true;
            if(selected==='voice' && !available){selected='general';render();return;}
            updateSearch();
        });
        search.addEventListener('input',updateSearch);
        function focusSettingsSearch(event){
            if(!dialog.open || event.defaultPrevented || event.isComposing || event.keyCode===229)return;
            if((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase()==='f'){
                event.preventDefault();search.focus();search.select();
            }
        }
        document.addEventListener('keydown',focusSettingsSearch);
        nav.addEventListener('keydown',event=>{
            if(event.defaultPrevented || event.isComposing || event.keyCode===229)return;
            if(event.key==='Escape' && search.value){
                event.preventDefault();event.stopPropagation();search.value='';updateSearch();search.focus();return;
            }
            if(event.key!=='ArrowDown' && event.key!=='ArrowUp')return;
            const buttons=search.value.trim()?Array.from(searchResults.querySelectorAll('button')):Array.from(navButtons.values()).filter(item=>!item.hidden);
            if(!buttons.length)return;
            const at=buttons.indexOf(event.target),step=event.key==='ArrowDown'?1:-1;
            if(!search.value.trim()){
                if(at<0)return;
                event.preventDefault();
                const next=buttons[at+step];
                if(next){next.focus();next.click();}
                return;
            }
            const next=at<0?(step===1?0:buttons.length-1):(at+step+buttons.length)%buttons.length;
            event.preventDefault();
            buttons[next].focus();
        });
        function open(section){previousPages.length=0;if(!section && selected==='open-source-licenses')selected='general';if(!dialog.open){const active=document.activeElement;returnFocus=active===document.getElementById('frame-gpt-chat')?active?.contentDocument?.activeElement||active:active;}if(section==='open-source-licenses')previousPages.push({section:'general',query:'',top:0,key:'general-licenses'});if(section==='open-source-licenses' || section==='browser-history' || section==='browser-downloads' || section==='browser-bookmarks' || sections.some(([id])=>id===section))selected=section;search.value='';notice('');render();if(!dialog.open)dialog.showModal();refreshViewerAvailability(true);syncApiVisibility();const start=selected.startsWith('browser-')?pages.querySelector('section'):null;if(start){start.tabIndex=-1;start.focus({preventScroll:true});}else search.focus();if(!terminalLoading){terminalLoading=(async()=>{try{const api=(await readyChat()).localAgentChat.api;terminalInfo=await api.call('/terminal-shells');}catch(error){terminalInfo={shells:[],available:false,reason:error.message || ui('暂时无法检测终端。','Couldn’t detect terminal shells.')};}finally{terminalLoading=null;if(dialog.open){refreshTerminalShell?.();updateSearch();}}})();}}
        navigationText();
        root.addEventListener('studio-lang-change',()=>{
            navigationText();
            if(!dialog.open)return;
            if(selected==='general'){
                const top=content.scrollTop,languageFocused=languageControl?.contains(document.activeElement);
                render();content.scrollTop=top;
                if(languageFocused)languageControl?.querySelector('button')?.focus({preventScroll:true});
            }else{
                updateSearch();
                pages.querySelector('.agent-settings-section')?.refreshSettingsLanguage?.();
                const heading=!['open-source-licenses','browser-history','browser-bookmarks','browser-downloads','api'].includes(selected) && pages.querySelector('h2');
                if(heading && navLabels.has(selected))heading.textContent=navLabels.get(selected).textContent;
            }
        });
        root.addEventListener('message',event=>{
            if(!dialog.open || event.origin!==root.location.origin || event.source!==chat() ||
                !['studio-chat-ready','studio-chat-activity'].includes(event.data?.type))return;
            refreshViewerAvailability();updateSearch();pages.querySelector('.agent-settings-section')?.refreshImportContext?.();pages.querySelector('.agent-settings-section')?.refreshViewerContext?.();
        });
        root.addEventListener('studio-language-preference-change',()=>refreshLanguage?.());
        root.AgentSettings.open=open;
        root.AgentSettings.close=()=>dialog.close();
        root.AgentSettings.openApi=(module='workbench')=>{
            pendingApiModule=module==='cross-border'?'cross-border':'workbench';open('api');
            if(apiFrame.contentWindow?.activateApiModule){apiFrame.contentWindow.activateApiModule(pendingApiModule);pendingApiModule='';}
        };
    }
    const composerCommands={toggleBottomPanel:'toggleChatTerminalFromShortcut',toggleTerminal:'toggleChatTerminalFromShortcut',openSideChat:'openSideChatFromShortcut',copyConversationPath:'copyWorkingDirectoryFromShortcut',copyWorkingDirectory:'copyWorkingDirectoryFromShortcut',openReviewTab:'openChatReviewFromShortcut',focusMainChat:'focusMainChatFromShortcut',palette:'openActionPaletteFromShortcut',search:'openSearchFromShortcut',searchFiles:'openFileSearchFromShortcut',newChat:'newChatFromShortcut',newProjectlessChat:'newProjectlessChatFromShortcut',renameChat:'runConversationShortcut',archiveChat:'runConversationShortcut',markUnread:'runConversationShortcut',togglePin:'runConversationShortcut',toggleSidebar:'toggleSidebarFromShortcut',model:'openModelPickerFromShortcut',recentModels:'openRecentModelsFromShortcut',project:'openProjectPickerFromShortcut',
        effortIncrease:'adjustReasoningFromShortcut',effortDecrease:'adjustReasoningFromShortcut',effortCycle:'adjustReasoningFromShortcut',
        togglePlanMode:'runDraftShortcut',addFiles:'runDraftShortcut',clearPrompt:'runDraftShortcut',toggleFileTreePanel:'toggleFileTreePanelFromShortcut'};
    let shortcutsInUse,sequenceStarts=new Map(),activeKeys=new Set(),pendingSequence;
    function indexSequences(settings){
        shortcutsInUse=settings;sequenceStarts.clear();activeKeys.clear();pendingSequence=null;
        for(const action of Object.keys(shortcuts)){
            if(!shortcutAvailable(action))continue;
            for(const key of shortcutBindings(action,settings)){
                activeKeys.add(key);
                if(!key.includes(' '))continue;
                const [first,second]=key.split(' ');
                if(!sequenceStarts.has(first))sequenceStarts.set(first,new Set());
                sequenceStarts.get(first).add(second);
            }
        }
    }
    indexSequences(store.get());store.subscribe(indexSequences);
    const clearSequence=()=>{pendingSequence=null;};
    root.addEventListener?.('blur',clearSequence);
    document.addEventListener('focusin',clearSequence);
    document.addEventListener('visibilitychange',clearSequence);
    document.addEventListener('compositionstart',clearSequence);
    document.addEventListener('keydown',event=>{
        if(!sequenceStarts.size)return;
        if(event.defaultPrevented || event.isComposing || event.keyCode===229 || event.target?.closest?.(guardedFocus)){
            clearSequence();return;
        }
        if(event.repeat || ['Control','Shift','Alt','Meta','AltGraph'].includes(event.key))return;
        const key=shortcutFromEvent(event),now=performance.now();
        if(pendingSequence && now<pendingSequence.deadline && sequenceStarts.get(pendingSequence.first)?.has(key)){
            sequenceEvents.set(event,pendingSequence.first+' '+key);clearSequence();return;
        }
        clearSequence();
        if(sequenceStarts.has(key)){
            pendingSequence={first:key,deadline:now+sequenceTimeout};
            event.preventDefault();
        }
    },true);
    document.addEventListener('keydown',event=>{
        if(event.defaultPrevented || !activeKeys.has(sequenceEvents.get(event) || shortcutFromEvent(event)))return;
        const settings=shortcutsInUse,action=Object.keys(composerCommands).find(id=>matchesShortcut(id,event,settings));
        if(action){
            const modal=document.querySelector(action==='toggleFileTreePanel'?'dialog[open]:not(.chat-remote-files), #studio-message:not([hidden])':'dialog[open], #studio-message:not([hidden])');
            if(modal || ['copyConversationPath','copyWorkingDirectory'].includes(action) && event.target?.closest?.('.xterm') || !['searchFiles','focusMainChat','toggleFileTreePanel','openReviewTab','copyWorkingDirectory','copyConversationPath','openSideChat','toggleBottomPanel','toggleTerminal'].includes(action) && event.target?.closest?.('.pw-editor, .xterm'))return;
            const chat=root.openModelPickerFromShortcut?root:document.querySelector('#frame-gpt-chat.active')?.contentWindow;
            if(chat?.[composerCommands[action]]?.(action))event.preventDefault();
            return;
        }
        const settingsPages={settings:undefined,personalization:'personalization',keyboardShortcuts:'shortcuts'};
        const settingsAction=Object.keys(settingsPages).find(id=>matchesShortcut(id,event,settings));
        if(!settingsAction)return;
        const modal=document.querySelector?.('dialog[open]');if(modal && !modal.hasAttribute?.('data-settings-dialog') && modal.getAttribute('aria-label')!=='设置')return;
        const open=root.AgentSettings.open || (()=>{try{if(root.parent!==root && root.parent.location.origin===location.origin)return root.parent.AgentSettings?.open;}catch(_){}return null;})();
        if(open){event.preventDefault();open(settingsPages[settingsAction]);}
    });
    if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount);else mount();
})(typeof window!=='undefined'?window:globalThis);
