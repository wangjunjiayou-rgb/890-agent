(function(root) {
    'use strict';

    let nextId = 0;
    function copyProject(value) {
        if(!value || typeof value.id !== 'string' || !value.id || typeof value.path !== 'string' || !value.path) return null;
        return {id:value.id, name:String(value.name || value.path.split(/[\\/]/).filter(Boolean).pop() || value.id), path:value.path};
    }

    function create({container, api, getConversation, getWsl=()=>null, onWsl=()=>{}, isBusy=()=>false, onSelect=()=>{}, onCatalog=()=>{}, notify=()=>{}}) {
        const doc = container.ownerDocument;
        let project = null, wslTargets = [], disabled = false, revision = 0, context = null, loading = false, pending = false;
        let catalog = [], returnFocus = null, createPaths = [], nameEdited = false, creating = false, setupDialog = null;
        const bindingConversations = new Set();
        const make = (tag, className, text) => {
            const node = doc.createElement(tag);if(className) node.className = className;
            if(text !== undefined) node.textContent = text;return node;
        };
        const button = (text, handler, className='la-button') => {
            const node = make('button', className, text);node.type = 'button';
            node.addEventListener('click', handler);return node;
        };
        const locked = () => disabled || isBusy();
        const label = make('span', 'la-project-label', '选择项目');
        const icon = make('span', 'la-project-icon');icon.setAttribute('aria-hidden', 'true');
        icon.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
        const trigger = button('', open, 'la-button la-project-trigger');
        trigger.append(label);trigger.setAttribute('aria-haspopup', 'dialog');trigger.setAttribute('aria-expanded', 'false');
        const clear = button('', clearSelection, 'la-button la-project-clear');clear.setAttribute('aria-label', '取消选择项目');clear.title = '取消选择项目';
        const selectedIcon = make('span', 'la-project-icon');selectedIcon.innerHTML = icon.innerHTML;selectedIcon.setAttribute('aria-hidden', 'true');
        const removeIcon = make('span', 'la-project-remove-icon', '×');removeIcon.setAttribute('aria-hidden', 'true');clear.append(selectedIcon, removeIcon);
        const locationLabel=make('span','la-run-location-label','此计算机');
        const location=button('',()=>open({locationOnly:true,anchor:location}),'la-button la-run-location');
        location.innerHTML='<svg aria-hidden="true" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="3" y="3" width="14" height="10" rx="1.5"/><path d="m3 13-1.5 2.5c-.3.6.1 1.3.8 1.3h15.4c.7 0 1.1-.7.8-1.3L17 13"/></svg>';
        location.append(locationLabel);location.setAttribute('aria-haspopup','dialog');location.setAttribute('aria-expanded','false');
        const control = make('div', 'la-project-control');control.append(icon, clear, trigger);container.append(location,control);

        const dialog = make('dialog', 'la-dialog la-project-dialog');
        dialog.id = 'la-project-dialog-' + (++nextId);dialog.setAttribute('aria-label', '选择项目');trigger.setAttribute('aria-controls', dialog.id);
        location.setAttribute('aria-controls',dialog.id);
        const body = make('div', 'la-project-body');
        const status = make('p', 'la-hint');status.setAttribute('role', 'status');
        const list = make('div', 'la-project-list');list.setAttribute('aria-label', '已添加的项目');
        const error = make('p', 'la-error');error.setAttribute('role', 'status');error.hidden = true;
        const browse = button('新建项目', () => {if(isCurrent(context) && !loading && !pending) openCreation();}, 'la-button la-project-browse');
        const browseHint = make('p', 'la-project-browse-hint', '选择已有文件夹，或在系统窗口中新建文件夹');
        browseHint.id = dialog.id + '-browse-hint';browseHint.hidden = true;browse.setAttribute('aria-describedby', browseHint.id);browse.title = browseHint.textContent;
        const unassign = button('不在项目中工作', () => operate(current => bind(null, current)), 'la-button la-project-unassign');
        const search = make('input', 'la-project-search');search.type = 'search';search.placeholder = '搜索项目';search.autocomplete = 'off';search.setAttribute('aria-label', '搜索项目');
        const searchRow = make('div', 'la-project-search-row'), searchIcon = make('span', 'la-project-search-icon');searchIcon.setAttribute('aria-hidden', 'true');
        searchIcon.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/></svg>';searchRow.append(searchIcon, search);
        search.addEventListener('input', renderCatalog);
        list.id=dialog.id+'-options';
        let activeOption=null;
        function highlight(row) {
            activeOption?.setAttribute('aria-selected','false');
            activeOption=row || null;
            if(row) {
                row.setAttribute('aria-selected','true');search.setAttribute('aria-activedescendant',row.id);
            } else search.removeAttribute('aria-activedescendant');
        }
        search.addEventListener('keydown', event => {
            if(event.isComposing || event.keyCode===229) return;
            if(context?.locationOnly) {
                if(event.key==='ArrowDown'){event.preventDefault();list.querySelector('button')?.focus();}
                return;
            }
            if(event.key==='Escape'){event.preventDefault();close(true);return;}
            if(!['ArrowDown','ArrowUp','Home','End','Enter'].includes(event.key)) return;
            event.preventDefault();
            if(event.key==='Enter'){if(activeOption && !activeOption.disabled) activeOption.click();return;}
            const rows=[...list.querySelectorAll('button')].filter(row=>!row.disabled);
            if(!rows.length) return;
            const index=rows.indexOf(activeOption);
            const next=event.key==='Home' ? 0 : event.key==='End' ? rows.length-1
                : Math.max(0,Math.min(rows.length-1,index+(event.key==='ArrowDown'?1:-1)));
            highlight(rows[next]);rows[next].scrollIntoView?.({block:'nearest'});
        });
        const footer = make('div', 'la-project-footer');footer.append(browse, unassign, browseHint);
        const worktreeActions=make('div','la-project-worktree-actions');
        footer.append(worktreeActions);
        body.append(searchRow, status, list, footer, error);
        dialog.append(body);doc.body.append(dialog);
        dialog.addEventListener('cancel', event => {event.preventDefault();close(true);});
        dialog.addEventListener('click', event => {if(event.target === dialog) {const bounds=dialog.getBoundingClientRect();if(event.clientX<bounds.left || event.clientX>bounds.right || event.clientY<bounds.top || event.clientY>bounds.bottom) close(true);}});
        const createDialog = make('dialog', 'la-dialog la-project-create-dialog');createDialog.setAttribute('aria-label','创建项目');
        const createForm = make('form', 'la-project-create-form'), createHead = make('div','la-dialog-head');
        const createClose = button('×',()=>{if(!creating) close(true);},'la-button la-project-create-close');createClose.setAttribute('aria-label','关闭');
        createHead.append(make('h2','','创建项目'),createClose);
        const createBody = make('div','la-dialog-body'), nameLabel = make('label','la-project-create-label','项目名称');
        const createName = make('input','la-project-create-name');createName.type='text';createName.placeholder='项目名称';createName.maxLength=80;createName.autocomplete='off';
        createName.id=dialog.id+'-name';nameLabel.htmlFor=createName.id;
        const nameRow=make('div','la-project-create-name-row'),nameIcon=make('span','la-project-icon');nameIcon.innerHTML=icon.innerHTML;nameIcon.setAttribute('aria-hidden','true');nameRow.append(nameIcon,createName);
        createName.addEventListener('input',()=>{nameEdited=true;createError.hidden=true;update();});
        const sourceLabel=make('div','la-project-create-label','源文件夹'),sourceRow=make('div','la-project-create-source');
        const sourceText=make('span','la-project-create-path','在此电脑上添加文件夹');
        const addFolder=button('添加',()=>operate(async current=>{
            createStatus.textContent='请在系统窗口中选择文件夹…';createStatus.hidden=false;
            try {
                const result=await api.call('/select-folder',{method:'POST',body:{}});
                if(!isCurrent(current) || !result.path) return;
                if(!createPaths.includes(result.path))createPaths.push(result.path);
                renderSources();
                if(!nameEdited && createPaths.length===1) createName.value=result.path.split(/[\\/]/).filter(Boolean).pop() || result.path;
            } finally {if(isCurrent(current)) createStatus.hidden=true;}
        }),'la-button la-project-create-add');sourceRow.append(sourceText,addFolder);
        function renderSources(){
            sourceText.replaceChildren();
            if(!createPaths.length)sourceText.textContent='在此电脑上添加文件夹';
            for(const path of createPaths){
                const row=make('span','la-project-source-entry'),label=make('span','',path);
                label.title=path;
                const remove=button('×',()=>{
                    if(pending || creating)return;
                    createPaths=createPaths.filter(item=>item!==path);renderSources();update();addFolder.focus();
                });
                remove.setAttribute('aria-label','移除文件夹 '+path);row.append(label,remove);sourceText.append(row);
            }
        }
        const createStatus=make('p','la-hint');createStatus.setAttribute('role','status');createStatus.hidden=true;
        const createError=make('p','la-error');createError.setAttribute('role','alert');createError.hidden=true;
        createBody.append(nameLabel,nameRow,sourceLabel,sourceRow,createStatus,createError);
        const createFoot=make('div','la-dialog-foot'),createCancel=button('取消',()=>{if(!creating) close(true);});
        const createSubmit=make('button','la-button la-primary la-project-create-submit','创建项目');createSubmit.type='submit';createFoot.append(createCancel,createSubmit);
        createForm.append(createHead,createBody,createFoot);createDialog.append(createForm);doc.body.append(createDialog);
        createDialog.addEventListener('cancel',event=>{event.preventDefault();if(!creating) close(true);});
        createForm.addEventListener('submit',event=>{
            event.preventDefault();
            if(!isCurrent(context) || pending || loading) return;
            const name=createName.value.trim();
            if(!name || name.length>80) {showError(new Error('项目名称应为 1–80 个字符'));createName.focus();return;}
            if(!createPaths.length) {showError(new Error('请添加项目文件夹'));addFolder.focus();return;}
            return operate(async current=>{
                creating=true;update();
                try {await register(createPaths[0],current,name,createPaths.slice(1));}
                finally {if(isCurrent(current)) creating=false;}
            });
        });
        doc.defaultView?.addEventListener('resize', () => {if(dialog.open) position();});
        list.addEventListener('keydown', event => {
            if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
            const items = [...list.querySelectorAll('button')].filter(node => !node.disabled);
            if(!items.length) return;
            event.preventDefault();const index = items.indexOf(doc.activeElement);
            items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length].focus();
        });

        function isCurrent(current) {
            const conversation = getConversation();
            return Boolean(current) && (dialog.open || createDialog.open || current.clearing) && current === context && current.revision === revision && !locked()
                && current.id === (conversation?.id || '') && (current.id || current.conversation === conversation);
        }
        function update() {
            const wsl=getWsl();
            locationLabel.textContent=wsl ? 'WSL · '+wsl.distribution : '此计算机';
            location.setAttribute('aria-label','运行位置：'+locationLabel.textContent);
            location.hidden=Boolean(getConversation()?.id);location.disabled=locked() || pending;
            label.textContent = wsl ? 'WSL · '+wsl.distribution+' · '+wsl.root : project?.name || '选择项目';trigger.title = wsl?.root || project?.path || '选择任务使用的本地文件夹';
            trigger.setAttribute('aria-label', wsl ? label.textContent : project ? '项目：' + project.name : '选择项目');trigger.disabled = locked() || pending || Boolean(getConversation()?.wsl_target);
            clear.hidden = !project && !wsl || Boolean(getConversation()?.wsl_target);icon.hidden = Boolean(project || wsl);clear.disabled = locked() || pending;
            const blocked = locked() || loading || pending;
            const homeProject=doc.querySelector?.('.chat-home-project');
            if(homeProject)homeProject.disabled=trigger.disabled;
            dialog.setAttribute('aria-busy', String(loading || pending));
            browse.disabled = blocked;search.disabled = blocked;
            unassign.hidden = !project;unassign.disabled = blocked || !project;
            for(const row of list.querySelectorAll('button')) row.disabled = blocked || row.ariaDisabled==='true';
            createDialog.setAttribute('aria-busy',String(loading || pending));
            sourceRow.setAttribute('data-empty',String(!createPaths.length));
            createName.disabled=blocked;addFolder.disabled=blocked;createCancel.disabled=creating;createClose.disabled=creating;
            createSubmit.disabled=blocked || !createPaths.length || !createName.value.trim() || createName.value.trim().length>80;
            createSubmit.textContent=creating?'正在创建…':'创建项目';
        }
        function close(restoreFocus) {
            const anchor=context?.anchor;
            search.setAttribute('aria-expanded','false');
            for(const [node,marker] of context?.movedActions || [])marker.replaceWith(node);
            if(anchor)anchor.setAttribute('aria-expanded','false');
            revision++;context = null;loading = false;pending = false;creating=false;
            closeSetup();
            if(dialog.open) dialog.close();if(createDialog.open) createDialog.close();trigger.setAttribute('aria-expanded', 'false');update();
            if(restoreFocus) {
                const target = canFocus(anchor) ? anchor : canFocus(trigger) ? trigger : canFocus(returnFocus) ? returnFocus : doc.getElementById?.('messageInput');
                if(canFocus(target)) target.focus();
            }
        }
        function canFocus(node) {return Boolean(node?.isConnected && !node.disabled && (!node.getClientRects || node.getClientRects().length));}
        function showError(value) {
            const target=createDialog.open?createError:error;
            target.textContent = value?.message || '项目未能保存，请重试。';target.hidden = false;
            notify(target.textContent);
        }
        function openCreation() {
            if(dialog.open) dialog.close();
            createPaths=[];nameEdited=false;createName.value='';renderSources();
            createError.hidden=true;createStatus.hidden=true;createDialog.showModal();trigger.setAttribute('aria-expanded','false');update();createName.focus();
        }
        function closeSetup() {
            if(setupDialog) {setupDialog.close();setupDialog.remove();setupDialog=null;}
        }
        function showSetup(guest, row) {
            const current=context;
            if(!isCurrent(current) || pending || setupDialog) return;
            const panel=setupDialog=make('dialog','la-dialog');
            panel.setAttribute('aria-label','配置 WSL 聊天');
            const head=make('div','la-dialog-head'),title=make('h2','','配置 WSL 聊天');title.tabIndex=-1;head.append(title);
            const instructions=make('div','la-dialog-body');instructions.style.overflowWrap='anywhere';
            const release=make('a','','Codex rust-v0.157.1 官方发布文件');
            release.href='https://github.com/openai/codex/releases/tag/rust-v0.157.1';release.target='_blank';release.rel='noopener noreferrer';
            const binaries=make('p','','2. 打开官方发布页，分别下载 codex-app-server、codex-code-mode-host 和 bwrap 的 x86_64-unknown-linux-musl.tar.gz 归档。解压后将文件放在以下位置，权限设为 0755。');
            const code=text=>{const block=make('pre','',text);block.style.whiteSpace='pre-wrap';block.style.margin='0';return block;};
            const checks=make('details');checks.append(make('summary','','核对解压文件的 SHA-256'),code([
                'codex-app-server  6d2911aaab8962938a3c0bfce8942c24543b6097a7ad927e39e61b8a293489aa',
                'codex-code-mode-host  67b86142bac5cead11b8420cf32d3a2bf88c8868d71733f351ed7c5d95a953e0',
                'bwrap  77360cb751ccedc5971391444ac86a8a33c15b04d6b4a6fe45f5d25496e62c4c'
            ].join('\n')));
            instructions.append(make('p','',guest.distribution+' · '+guest.root),
                make('p','','1. 在此 WSL 2 x86_64 发行版中，以连接时选择的 Linux 普通账户创建 ~/.890-wsl-chat 和其下的 codex-resources 目录，将两个目录的权限设为 0700。'),
                binaries,release,code([guest.runtime_path,'~/.890-wsl-chat/codex-code-mode-host','~/.890-wsl-chat/codex-resources/bwrap'].join('\n')),checks,
                make('p','','3. 在下列 Linux 路径创建权限为 0600 的配置文件，填入你自己的 Responses API 地址和密钥。'),
                code(guest.provider_path),code(JSON.stringify({base_url:'https://your-provider.example/v1',api_key:'REPLACE_IN_GUEST_ONLY',models:['gpt-6-luna']},null,2)),
                make('p','','可选模型为 gpt-6.2-astra、gpt-6.2-sol、gpt-6-luna。只填写你的接口支持的模型。列表中有 gpt-6-luna 时默认使用它，否则使用列表中的第一个可用模型。'));
            const reasoning=make('details');
            reasoning.append(make('summary','','自定义接口的思考强度'),
                make('p','','如果接口提供方公布了模型支持的强度和默认值，可以在配置中添加 reasoning_efforts。工作台会和 Linux 运行程序的模型目录逐项核对。'),
                code(JSON.stringify({reasoning_efforts:{'gpt-6-luna':{options:['low','medium','high'],default:'high'}}},null,2)));
            instructions.append(reasoning);
            const result=make('p','la-hint');result.setAttribute('role','status');instructions.append(result);
            const back=()=>{closeSetup();if(canFocus(row)) row.focus();else search.focus();};
            const retry=button('重新检测',async()=>{
                if(retry.disabled || !isCurrent(current)) return;
                retry.disabled=true;result.textContent='正在检测…';
                try {
                    const data=await api.call('/wsl-chat/targets');
                    if(setupDialog!==panel || !isCurrent(current)) return;
                    wslTargets=data.targets || [];
                    const same=wslTargets.find(item=>item.host_id===guest.host_id && item.root===guest.root);
                    if(!same || same.config_revision!==guest.config_revision || same.connection_epoch!==guest.connection_epoch || same.provider_path!==guest.provider_path) {
                        closeSetup();renderCatalog();search.focus();showError(new Error('WSL 连接已变更，请重新选择项目。'));return;
                    }
                    if(same.available) {closeSetup();renderCatalog(same);notify('已检测到 WSL 本地配置，可以选择该项目。');return;}
                    result.textContent='尚未检测到有效配置。请核对当前 Linux 账户、文件位置、版本、权限及模型后重试。';
                } catch(value) {
                    if(setupDialog===panel && isCurrent(current)) result.textContent=value?.message || '检测失败，请重试。';
                } finally {retry.disabled=false;}
            });
            const foot=make('div','la-dialog-foot'),backButton=button(current.locationOnly?'返回运行位置':'返回项目列表',back);
            foot.append(backButton,retry);panel.append(head,instructions,foot);doc.body.append(panel);
            panel.addEventListener('cancel',event=>{event.preventDefault();back();});
            panel.showModal();title.focus();
        }
        function renderCatalog(focusGuest) {
            list.replaceChildren();
            const query = search.value.trim().toLocaleLowerCase();
            const locations=context?.locationOnly;
            const local=locations && '此计算机'.includes(query);
            if(local){
                const row=button('此计算机',()=>operate(async current=>{
                    if(getWsl())await onWsl(null);
                    if(isCurrent(current))close(true);
                }),'la-button la-project-option');
                row.setAttribute('aria-label','此计算机');row.setAttribute('aria-pressed',String(!getWsl()));list.append(row);
            }
            const visible = locations ? [] : catalog.filter(item => (item.name + ' ' + item.path).toLocaleLowerCase().includes(query));
            for(const item of visible) {
                const row = button('', () => operate(current => bind(item, current)), 'la-button la-project-option');
                row.setAttribute('aria-checked', String(item.id === project?.id));row.value=item.id;row.title = item.path;
                row.setAttribute('aria-label', item.name + '，' + item.path);
                const folder = make('span', 'la-project-icon');folder.innerHTML = icon.innerHTML;folder.setAttribute('aria-hidden', 'true');
                const name = make('span', 'la-project-name', item.name);name.title = item.name;
                const check = make('span', 'la-project-check');check.hidden = item.id !== project?.id;check.setAttribute('aria-hidden', 'true');
                check.innerHTML='<svg viewBox="0 0 16 16" fill="none" stroke="currentColor"><path d="m3 8 3 3 7-7"/></svg>';
                row.append(folder, name, check);list.append(row);
            }
            const guests=wslTargets.filter(item=>(item.name+' '+item.distribution+' '+item.root).toLocaleLowerCase().includes(query));
            for(const guest of guests) {
                const active=getWsl();
                const selected=active && ['host_id','root','config_revision','connection_epoch'].every(key=>active[key]===guest[key]);
                const row=button('WSL · '+guest.distribution+' · '+guest.root,()=>guest.available ? operate(async current=>{
                    if (current.id || !isCurrent(current)) return;
                    if(!selected)await onWsl(guest);if(isCurrent(current)) close(true);
                }) : showSetup(guest,row),'la-button la-project-option');
                if(locations)row.setAttribute('aria-pressed',String(Boolean(selected)));
                else {row.setAttribute('aria-checked',String(Boolean(selected)));row.value=guest.host_id+':'+guest.root;}
                row.title=guest.available ? guest.model+' · 只读，操作需审批' : '查看此 WSL 项目的配置说明';
                if(!guest.available){row.setAttribute('aria-haspopup','dialog');row.textContent+='（尚未配置，查看说明）';}
                if(locations)row.setAttribute('aria-label',row.textContent);
                list.append(row);if(guest===focusGuest) row.focus();
            }
            const hasRows=Boolean(local || visible.length || guests.length);
            status.textContent = hasRows ? '' : locations ? '没有找到运行位置' : query ? '没有找到项目' : '还没有项目';status.hidden=hasRows;update();
            if(!locations) {
                const rows=[...list.querySelectorAll('button')],previous=activeOption?.value;
                rows.forEach((row,index)=>{
                    row.id=list.id+'-'+index;row.setAttribute('role','option');row.setAttribute('aria-selected','false');
                    row.addEventListener('pointermove',()=>{if(!row.disabled)highlight(row);});
                });
                const enabled=rows.filter(row=>!row.disabled);
                highlight(enabled.find(row=>row.value===previous) || enabled[0]);
            }
            if(dialog.open) position();
        }
        function position() {
            const view=doc.defaultView;if(!view || !trigger.getBoundingClientRect) return;
            const anchor=canFocus(context?.anchor) ? context.anchor : trigger;
            let bounds=anchor.getBoundingClientRect();
            const aligned=anchor===trigger && bounds.width>0 && !context?.locationOnly;
            if(!bounds.width || !bounds.height) bounds=doc.getElementById?.('messageInput')?.getBoundingClientRect?.() || bounds;
            const margin=aligned?6:12;
            const availableWidth=view.innerWidth-(aligned?16:24);
            dialog.style.width=aligned?'max-content':Math.min(260,availableWidth)+'px';
            dialog.style.minWidth=aligned?Math.min(260,availableWidth)+'px':'';
            dialog.style.maxWidth=aligned?availableWidth+'px':'';
            dialog.style.maxHeight=aligned?Math.min(350,view.innerHeight-16)+'px':Math.max(120,Math.min(360,view.innerHeight-24))+'px';
            const width=dialog.getBoundingClientRect().width || Math.min(260,availableWidth);
            dialog.style.left=Math.max(margin,Math.min(bounds.left-(aligned?0:32),view.innerWidth-width-margin))+'px';
            const height=dialog.getBoundingClientRect().height;
            const top=anchor!==trigger && bounds.bottom+height+20<=view.innerHeight ? bounds.bottom+8 : bounds.top-height-8;
            dialog.style.top=Math.max(12,Math.min(top,view.innerHeight-height-12))+'px';
        }
        async function open(options={}) {
            if(locked() || pending || getConversation()?.wsl_target || (options.locationOnly && getConversation()?.id)) return;
            returnFocus = doc.activeElement;
            close(false);
            const conversation = getConversation();
            const current = context = {revision:++revision, id:conversation?.id || '', conversation, createOnly:options.createOnly === true,locationOnly:options.locationOnly===true};
            dialog.setAttribute('aria-label',current.locationOnly?'选择运行位置':'选择项目');
            dialog.setAttribute('data-picker',current.locationOnly?'location':'project');
            highlight(null);
            search.type=current.locationOnly?'search':'text';
            search.setAttribute('role',current.locationOnly?'searchbox':'combobox');
            list.setAttribute('role',current.locationOnly?'group':'listbox');
            if(current.locationOnly){search.removeAttribute('aria-expanded');search.removeAttribute('aria-controls');}
            else {search.setAttribute('aria-expanded','true');search.setAttribute('aria-controls',list.id);}
            list.setAttribute('aria-label',current.locationOnly?'可用运行位置':'已添加的项目');
            search.placeholder=current.locationOnly?'搜索运行位置':'搜索项目';search.setAttribute('aria-label',search.placeholder);
            footer.hidden=current.locationOnly;
            if(!current.id && !current.locationOnly && !current.createOnly){
                current.movedActions=[];
                for(const control of container.querySelectorAll('.wt-environment,.wt-trigger')){
                    const node=control.closest('.studio-select') || control;
                    const marker=doc.createComment('worktree control');
                    node.replaceWith(marker);worktreeActions.append(node);current.movedActions.push([node,marker]);
                }
            }
            if(canFocus(options.anchor)){
                current.anchor=options.anchor;
                current.anchor.setAttribute('aria-controls',dialog.id);
                current.anchor.setAttribute('aria-expanded','true');
            }
            wslTargets=[];search.value = '';error.hidden = true;list.replaceChildren();status.hidden = false;status.textContent = current.locationOnly?'正在读取运行位置…':'正在读取项目…';
            loading = true;
            if(current.createOnly) openCreation();
            else {dialog.showModal();trigger.setAttribute('aria-expanded', String(!current.locationOnly));update();position();}
            try {
                if(!current.locationOnly){
                    const result = await api.call('/projects');
                    if(!isCurrent(current)) return;
                    catalog = (result.projects || []).map(copyProject).filter(Boolean);onCatalog(catalog.map(copyProject));
                }
                if(!isCurrent(current)) return;
                loading = false;renderCatalog();(current.createOnly?createName:search).focus();
                if (!current.id && !current.createOnly && api.status?.capabilities?.wsl_chat_targets) {
                    try {
                        const data=await api.call('/wsl-chat/targets');
                        if(isCurrent(current)){wslTargets=data.targets || [];renderCatalog();}
                    } catch(value) {if(isCurrent(current)) showError(value);}
                }
            } catch(value) {
                if(isCurrent(current)) {status.textContent = '项目列表暂时无法读取';showError(value);}
            } finally {if(isCurrent(current)) {loading = false;update();}}
        }
        async function operate(callback) {
            const current = context;
            if(!isCurrent(current) || loading || pending) return;
            pending = true;error.hidden = true;createError.hidden=true;update();
            try {await callback(current);}
            catch(value) {if(isCurrent(current)) {renderCatalog();showError(value);}}
            finally {if(isCurrent(current)) {pending = false;update();}}
        }
        async function register(path, current, name, extraRoots=[]) {
            const result = await api.call('/projects', {method:'POST', body:{path,name,...(extraRoots.length?{workspace_roots:extraRoots}:{})}});
            if(!isCurrent(current)) return;
            const item = copyProject(result.project);
            if(!item) throw new Error('项目数据不完整，请重试。');
            catalog = [...catalog.filter(value => value.id !== item.id), item];onCatalog(catalog.map(copyProject));
            if(!isCurrent(current)) return;
            renderCatalog();
            if(current.createOnly) {close(true);return;}
            await bind(item, current);
        }
        async function bind(value, current) {
            let selected = copyProject(value), conversation = null;
            if(current.id) {
                if(bindingConversations.has(current.id)) throw new Error('这个任务的项目仍在保存，请稍后重试。');
                bindingConversations.add(current.id);
                let result;
                try {result = await api.call('/conversations/' + encodeURIComponent(current.id) + '/project', {method:'PUT', body:{project_id:selected?.id || null}});}
                finally {bindingConversations.delete(current.id);}
                if(!isCurrent(current)) return;
                selected = copyProject(result.project);conversation = result.conversation;
                if((value ? !selected || selected.id !== value.id : result.project !== null) || conversation?.id !== current.id) throw new Error('项目绑定结果不完整，请重新打开当前任务确认。');
            }
            if(!isCurrent(current)) return;
            project = selected;update();
            if(await onSelect(copyProject(selected), conversation) === false) throw new Error('项目尚未保存，请保留当前页面并重试。');
            if(isCurrent(current)) {
                close(true);
                const editor=selected && doc.getElementById?.('messageInput');
                if(canFocus(editor)) editor.focus();
            }
        }
        async function clearSelection() {
            if(getWsl() && !getConversation()?.id && !locked() && !pending){await onWsl(null);update();return;}
            if(!project || locked() || pending) return;
            close(false);const conversation=getConversation();
            const current=context={revision:++revision,id:conversation?.id || '',conversation,clearing:true};
            await operate(current => bind(null,current));
            if(context === current) close(true);
        }
        function setProject(value) {
            // Restores authoritative conversation state; invalidate all previous picker responses.
            close(Boolean(context?.locationOnly && pending && isCurrent(context)));project = copyProject(value);update();
        }
        function setDisabled(value) {disabled = Boolean(value);if(disabled) close(false);update();}
        update();
        return {setProject, getProject:()=>copyProject(project), setDisabled, open};
    }
    function pickWslFolder(api,host,current){
        const dialog=document.createElement('dialog');
        dialog.className='la-dialog';dialog.setAttribute('aria-label','打开 WSL 文件夹');
        const head=document.createElement('div');head.className='la-dialog-head';
        const title=document.createElement('h2');title.textContent='打开 WSL 文件夹';head.append(title);
        const body=document.createElement('div');body.className='la-dialog-body';
        const label=document.createElement('label');label.textContent='WSL · '+host.distribution;
        const folders=document.createElement('select');folders.setAttribute('aria-label','已授权的工作目录');
        const status=document.createElement('p');status.setAttribute('role','status');
        label.append(folders);body.append(label,status);
        const footer=document.createElement('div');footer.className='la-dialog-foot';
        const cancel=document.createElement('button'),open=document.createElement('button');
        cancel.type=open.type='button';cancel.className=open.className='la-button';cancel.textContent='取消';open.textContent='打开';
        footer.append(cancel,open);dialog.append(head,body,footer);document.body.append(dialog);
        const url='/wsl-chat/targets?'+new URLSearchParams({host_id:host.host_id,config_revision:host.config_revision});
        const read=async()=>((await api.call(url)).targets || []).filter(t=>t.host_id===host.host_id &&
            t.config_revision===host.config_revision && (!host.connection_epoch || t.connection_epoch===host.connection_epoch));
        let choices=[],result=null;
        function error(message){status.textContent=message;open.disabled=true;folders.disabled=true;}
        open.disabled=folders.disabled=true;status.textContent='正在读取已授权的工作目录…';
        return new Promise(resolve=>{
            dialog.addEventListener('close',()=>{dialog.remove();resolve(result);},{once:true});
            cancel.onclick=()=>dialog.close();
            open.onclick=async()=>{
                const choice=choices.find(t=>t.root===folders.value);
                if(!current() || !choice){dialog.close();return;}
                open.disabled=folders.disabled=true;
                try{
                    const fresh=await read();
                    if(!dialog.open)return;
                    if(!current()){dialog.close();return;}
                    const verified=fresh.find(t=>t.root===choice.root && t.connection_epoch===choice.connection_epoch && t.available);
                    if(!verified){error('WSL 连接或目录已变化，请取消后重新打开。');return;}
                    result=verified;dialog.close();
                }catch(e){if(dialog.open)error(e.message || '无法验证 WSL 工作目录。');}
            };
            dialog.showModal();cancel.focus();
            read().then(items=>{
                if(!dialog.open)return;
                if(!current()){dialog.close();return;}
                choices=items.filter(t=>t.available);
                if(!choices.length){error('此 WSL 连接没有可用的已授权工作目录。');return;}
                for(const t of choices){
                    const option=document.createElement('option');option.value=option.textContent=t.root;folders.append(option);
                }
                if(choices.some(t=>t.root===host.root))folders.value=host.root;
                folders.disabled=open.disabled=false;status.textContent='';folders.focus();
            }).catch(e=>{if(dialog.open)error(e.message || '无法读取 WSL 工作目录。');});
        });
    }
    const exported = {create,pickWslFolder};
    if(typeof module !== 'undefined' && module.exports) module.exports = exported;
    root.LocalAgentProjects = exported;
})(typeof window !== 'undefined' ? window : globalThis);
