(function(root) {
    'use strict';
    const STATUS = {not_started:'尚未打开',ready:'可继续自动操作',running:'正在操作网页',
        user_control:'由你操作',needs_review:'需要核对结果',interrupted:'连接已中断',closed:'已关闭',transferred:'已转移到目标聊天'};
    let nextId = 0;

    function addressURL(input){
        const text=input.trim();
        if(!text || text.length>8192 || /[\u0000-\u001f]/.test(text))return null;
        if(/^about:blank$/i.test(text))return 'about:blank';
        let address=text;
        if(!/^https?:\/\//i.test(text)){
            const host=text.split(/[/?#]/,1)[0];
            const local=/^(?:localhost|[^\s/:@]+\.localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?$/i.test(host);
            if(/^[a-z][a-z\d+.-]*:/i.test(text) && !/^[^:/?#\s]+:\d+(?:[/#?]|$)/.test(text))return null;
            if(!/\s/.test(text) && !host.includes('@') && (local || /^(?:\[[\da-f:]+\]|[^:]+:\d+|[^:]+\.[^:]+)$/i.test(host))){
                address=(local?'http://':'https://')+text;
            }else return 'https://www.google.com/search?'+new URLSearchParams({q:text});
        }
        try {const url=new URL(address);return ['http:','https:'].includes(url.protocol) && !url.username && !url.password?url.href:null;}
        catch{return null;}
    }

    function displayedAddress(value,full){
        if(!value || value==='about:blank')return '';
        if(full)return value;
        try{
            const url=new URL(value);
            if(!['http:','https:'].includes(url.protocol))return value;
            if(['localhost','127.0.0.1','0.0.0.0','[::1]'].includes(url.hostname) || url.hostname.endsWith('.localhost')){
                return url.host+(url.pathname==='/' && !url.search && !url.hash?'':url.pathname+url.search+url.hash);
            }
            return url.protocol==='https:'?url.host.replace(/^www\./i,''):'http://'+url.host;
        }catch{return value;}
    }

    function create({button, contentView, hasFileTabs=()=>false, api, getConversation, annotateSelection, annotations, prepareAnnotationSend, notify=()=>{}, pollMs=2000,
        getOwner=()=>root.getWorktreeContext?.().owner,
        openConversation=async id=>{
            if(typeof root.openConversation!=='function')throw new Error('当前页面无法打开目标聊天。');
            await root.openConversation(id,true);
            if(getConversation()?.id!==id)throw new Error('目标聊天尚未打开，请核对访问权限后重试。');
        }}) {
        const doc=button.ownerDocument, view=doc.defaultView || root;
        let conversationId='', owner, epoch=0, reading=0, timer=null, snapshot=null, pending=false, errorSource='', destroyed=false;
        let picking=null, pickTimer=null, findSession=null;
        let navigation=null,editPage=null,navRequest=0,navigating=false;
        const make=(tag,cls,text)=>{const node=doc.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node;};
        const act=(label,callback,cls='la-button')=>{const node=make('button',cls,label);node.type='button';node.addEventListener('click',callback);return node;};
        const dialog=make('dialog','la-dialog la-browser-dialog');
        const title=make('h2','','聊天浏览器');title.id='la-browser-title-'+(++nextId);dialog.id=title.id+'-dialog';
        dialog.setAttribute('aria-labelledby',title.id);button.setAttribute('aria-haspopup','dialog');button.setAttribute('aria-controls',dialog.id);button.setAttribute('aria-expanded','false');
        const head=make('div','la-dialog-head');head.append(title);if(contentView)head.append(contentView.control(doc,'la-button'));head.append(act('关闭面板',()=>close(true),'la-button la-browser-dismiss'));
        const body=make('div','la-browser-body'), status=make('strong','la-browser-status','正在读取状态…');status.setAttribute('role','status');
        const description=make('p','la-browser-description'), isolation=make('p','la-browser-isolation');
        const tabs=make('ul','la-browser-tabs');tabs.setAttribute('aria-label','浏览器标签页');
        const empty=make('p','la-hint','尚无标签页。');
        const review=make('label','la-browser-review'), acknowledgment=make('input');acknowledgment.type='checkbox';
        review.append(acknowledgment,make('span','','我已核对网页上的实际结果，允许继续；不要重复上一次提交。'));review.hidden=true;
        acknowledgment.addEventListener('change',renderActions);
        const error=make('p','la-error');error.setAttribute('role','status');error.hidden=true;
        const nav=make('div','la-browser-navigation');nav.setAttribute('role','toolbar');nav.setAttribute('aria-label','网页导航');nav.hidden=true;
        function navButton(label,icon,handler){
            const node=act(label,handler,'la-browser-nav-button');node.title=label;node.setAttribute('aria-label',label);
            const glyph=make('i');glyph.setAttribute('data-lucide',icon);glyph.setAttribute('aria-hidden','true');node.replaceChildren(glyph);return node;
        }
        const back=navButton('返回','arrow-left',()=>navigate('back')),forward=navButton('前进','arrow-right',()=>navigate('forward'));
        const reload=navButton('重新加载页面','rotate-cw',()=>navigate('reload')),stop=navButton('停止加载','x',()=>navigate('stop'));
        const address=make('input','la-browser-address');address.type='text';address.placeholder='搜索或输入网址';address.setAttribute('aria-label',address.placeholder);
        address.spellcheck=false;address.autocomplete='off';address.inputMode='url';
        nav.append(back,forward,reload,stop,address);
        const more=make('div','la-browser-more'),menu=make('div','la-browser-more-menu');
        const moreButton=navButton('更多','ellipsis',()=>{menu.hidden=!menu.hidden;moreButton.setAttribute('aria-expanded',String(!menu.hidden));if(!menu.hidden)menuChoices().at(0)?.focus();});
        const historyButton=act('历史记录',()=>openHistory(false)),downloadButton=act('下载',()=>openHistory(true));
        historyButton.setAttribute('role','menuitem');downloadButton.setAttribute('role','menuitem');
        const shotButton=navButton('截取网页画面','scan',copyScreenshot), shotItem=act('截取网页画面',copyScreenshot);
        shotItem.setAttribute('role','menuitem');shotButton.hidden=shotItem.hidden=true;
        function menuChoices(){return Array.from(menu.children).filter(item=>item.type==='button' && !item.hidden && !item.disabled);}
        const activeDownloads=act('',()=>openHistory(true),'la-browser-download-progress');activeDownloads.hidden=true;
        activeDownloads.setAttribute('aria-label','查看当前聊天下载状态');
        moreButton.setAttribute('aria-haspopup','menu');moreButton.setAttribute('aria-expanded','false');
        menu.setAttribute('role','menu');menu.hidden=true;menu.append(historyButton,downloadButton,shotItem);more.append(moreButton,menu);nav.append(shotButton,more);
        head.append(activeDownloads);
        let historyDialog=null;
        function hideMore(){menu.hidden=true;moreButton.setAttribute('aria-expanded','false');}
        more.addEventListener('keydown',event=>{
            if(menu.hidden)return;
            if(event.key==='Escape'){event.preventDefault();event.stopPropagation();hideMore();moreButton.focus();}
            if(event.target?.tagName!=='SELECT' && (event.key==='ArrowDown' || event.key==='ArrowUp')){
                event.preventDefault();const choices=menuChoices(),offset=event.key==='ArrowDown'?1:-1;
                choices[(choices.indexOf(doc.activeElement)+choices.length+offset)%choices.length]?.focus();
            }
        });
        more.addEventListener('focusout',event=>{if(!more.contains(event.relatedTarget))hideMore();});
        async function copyScreenshot(){
            if(!menu.hidden){hideMore();moreButton.focus();}
            const stamp=epoch,id=conversationId;
            try{
                await viewport.copyScreenshot();
                if(current(stamp,id))notify('截图已复制到剪贴板。');
            }catch(error){if(current(stamp,id))showError(error,'screenshot');}
        }
        function openHistory(downloads){
            hideMore();
            let settings=view.AgentSettings?.open;
            if(!settings){
                try{if(view.parent!==view && view.parent.location.origin===view.location.origin)settings=view.parent.AgentSettings?.open;}catch{}
            }
            if(settings){settings(downloads?'browser-downloads':'browser-history');return;}
            const controller=downloads?view.WorkbenchBrowserDownloads:view.WorkbenchBrowserHistory;
            if(historyDialog?.open || !controller)return;
            const pane=make('dialog','wb-history-dialog');historyDialog=pane;pane.setAttribute('aria-label',downloads?'下载历史':'浏览历史');
            doc.body.append(pane);pane.showModal();
            const history=controller.mount(pane,{api,owner:getOwner,onBack:()=>pane.close(),revisit:async (url,historyId)=>{
                await revisit(url,historyId);pane.close();
            }});
            pane.addEventListener('close',()=>{history.dispose();pane.remove();historyDialog=null;moreButton.focus();},{once:true});
        }
        address.addEventListener('focus',()=>{editPage=navigation;if(editPage)address.value=displayedAddress(editPage.url,true);address.select();});
        address.addEventListener('input',()=>{if(!editPage)editPage=navigation;});
        address.addEventListener('blur',()=>{editPage=null;syncNavigation();});
        address.addEventListener('keydown',event=>{
            if(event.isComposing || event.keyCode===229){if(['Enter','Escape'].includes(event.key))event.stopPropagation();return;}
            if(event.key==='Escape'){event.preventDefault();event.stopPropagation();editPage=null;syncNavigation();address.blur();return;}
            if(!['Enter','Return'].includes(event.key))return;
            event.preventDefault();event.stopPropagation();
            if(!address.value.trim())return;
            const url=addressURL(address.value),page=editPage || navigation;
            if(!url){showError(new Error('请输入有效的网址或搜索词。'),'navigation');return;}
            if(page)navigate(url===page.url?'reload':'navigate',page,url);
        });
        const controls=make('div','la-browser-actions');
        const openBrowser=act('打开浏览器',()=>control('open'),'la-button la-primary');
        const takeover=act('我来操作',()=>control('takeover'));
        const annotate=act('批注所选文字',()=>control('annotate-selection'));
        const pick=act('选取网页元素或区域',()=>beginPick());
        const batchPick=act('连续批注网页',()=>beginPick({id:'',added:new Set()}));
        const cancelPick=act('取消网页选取',()=>endPick(true));cancelPick.hidden=true;
        const resume=act('允许助手继续',()=>control('resume'),'la-button la-primary');
        const closeBrowser=act('关闭浏览器',()=>control('close'));
        const targetChat=act('打开目标聊天',navigateTarget,'la-button la-primary');targetChat.hidden=true;
        controls.append(openBrowser,takeover,annotate,pick,batchPick,cancelPick,resume,closeBrowser,targetChat);
        const foot=make('div','la-browser-foot'), refreshButton=act('刷新状态',()=>refresh(true));
        foot.append(make('span','','浏览器与当前聊天关联'),refreshButton);
        body.append(nav,status,description,isolation,tabs,empty,review,error,controls);dialog.append(head,body,foot);doc.body.append(dialog);
        view.lucide?.createIcons?.({root:nav});
        const surfaceVisible=()=>!doc.body.dataset?.wbSurface || doc.body.dataset.wbSurface==='web';
        let workspaceBound=false;
        const workspaceTarget=()=>workspaceBound && doc.body.dataset?.wbSurface==='web' ? {workspace_tab:true} : {};
        const viewport = root.WorkbenchBrowserViewport?.create({body,
            current:()=>current() && !pending && surfaceVisible() && api.status?.capabilities?.browser_viewport===true,snapshot:()=>snapshot,notify,
            request:async viewport=>{
                const id=conversationId, stamp=epoch, revision=snapshot.revision;
                const sequence=navRequest, page=navigation;
                const result=await api.call('/browser/control',{method:'POST',body:{conversation_id:id,
                    action:'viewport',expected_revision:revision,viewport,...workspaceTarget()}});
                if(viewport.command==='screenshot' && (sequence!==navRequest || navigating ||
                    page?.page_id!==navigation?.page_id || page?.entry_id!==navigation?.entry_id))return {state:'changed'};
                if(current(stamp,id) && result.conversation_id===id && result.session_id===snapshot?.session_id &&
                    revision===result.revision && revision===snapshot?.revision)return result.viewport;
                return {state:'changed'};
            }});
        dialog.addEventListener('cancel',event=>{event.preventDefault();close(true);});
        dialog.addEventListener('keydown',event=>{
            if(event.defaultPrevented || event.isComposing || event.keyCode===229 || nav.hidden || !current())return;
            if((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase()==='l'){
                event.preventDefault();address.focus();address.select();return;
            }
            if(!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)return;
            const command=event.key==='ArrowLeft' && !back.disabled?'back':event.key==='ArrowRight' && !forward.disabled?'forward':null;
            if(command){event.preventDefault();navigate(command);}
        });
        dialog.addEventListener('close',()=>{if(conversationId)close(false);});
        button.addEventListener('click',open);
        view.addEventListener?.('agent-settings-change',syncNavigation);

        const bookmarks=view.WorkbenchBrowserBookmarks?.toolbar({nav,more,menu,api,owner:getOwner,
            enabled:()=>current() && !nav.hidden && api.status?.capabilities?.browser_bookmarks===true,
            page:()=>({url:navigation?.url || '',title:navigation?.title || navigation?.url || ''}),notify,
            manage:()=>{
                hideMore();let settings=view.AgentSettings?.open;
                if(!settings){try{if(view.parent.location.origin===view.location.origin)settings=view.parent.AgentSettings?.open;}catch{}}
                if(settings)settings('browser-bookmarks');
                else{
                    const pane=make('dialog','wb-history-dialog');pane.setAttribute('aria-label','书签');doc.body.append(pane);pane.showModal();
                    const manager=view.WorkbenchBrowserBookmarks.manager(pane,{api,owner:getOwner,onBack:()=>pane.close(),open:async(entry,newTab)=>{await openBookmark(entry,newTab);pane.close();}});
                    pane.addEventListener('close',()=>{manager.dispose();pane.remove();},{once:true});
                }
            },visit:entry=>openBookmark(entry,false)});
        function current(stamp=epoch,id=conversationId) {
            return !destroyed && dialog.open && stamp===epoch && owner===getOwner() && id===conversationId && id===(getConversation()?.id || '');
        }
        function stopPoll() {if(timer!==null)view.clearTimeout(timer);timer=null;}
        function schedule() {stopPoll();if(current() && surfaceVisible())timer=view.setTimeout(()=>{timer=null;refresh();},navigation?.loading?Math.min(250,pollMs):pollMs);}
        function message(value) {return root.WorkbenchErrors?.message(value,'浏览器操作未完成，请重试。') || value?.message || '浏览器操作未完成，请重试。';}
        function showError(value,source) {error.textContent=message(value);error.hidden=false;errorSource=source;}
        function close(restoreFocus) {
            if(historyDialog?.open)historyDialog.close();hideMore();
            viewport?.stop();
            endPick(true);
            editPage=null;navRequest++;navigating=false;setNavigation(null);
            stopPoll();epoch++;reading++;conversationId='';workspaceBound=false;snapshot=null;pending=false;acknowledgment.checked=false;
            if(dialog.open)dialog.close();button.setAttribute('aria-expanded','false');sync();
            if(restoreFocus){contentView?.close(true);if(!button.disabled && button.isConnected)button.focus();}
        }
        function sync() {
            const id=getConversation()?.id || '';
            button.disabled=!id;button.title=id?'浏览器：查看标签页与接管操作':'发送消息后可打开聊天浏览器';
            if(dialog.open && (id!==conversationId || owner!==getOwner()))close(false);
        }
        async function open() {
            sync();if(button.disabled || destroyed)return;
            if(dialog.open)return;
            conversationId=getConversation().id;owner=getOwner();epoch++;snapshot=null;pending=false;errorSource='';error.hidden=true;acknowledgment.checked=false;
            contentView?.open('browser',!hasFileTabs());
            render();if((doc.body.dataset?.wbSurface==='web' || view.matchMedia?.('(min-width: 900px)').matches) && typeof dialog.show==='function')dialog.show();
            else dialog.showModal();
            button.setAttribute('aria-expanded','true');refreshButton.focus();await refresh();
        }
        function accept(value) {
            if(!value || value.conversation_id!==conversationId || !Number.isSafeInteger(value.revision) || value.revision<0)throw new Error('浏览器状态不完整，请刷新后重试。');
            if(value.status==='transferred' && (typeof value.target_conversation_id!=='string'
                || !/^[A-Za-z0-9_-]{1,200}$/.test(value.target_conversation_id) || value.target_conversation_id===conversationId
                || typeof value.operation_id!=='string' || !/^[A-Za-z0-9_-]{8,100}$/.test(value.operation_id))) {
                snapshot=null;render();throw new Error('浏览器交接状态不完整，请刷新后重试。');
            }
            if(snapshot?.status==='transferred' && value.status!=='transferred')return;
            // Retirement belongs to the owner mapping, not the old browser's revision clock.
            if(snapshot && value.status!=='transferred' && value.revision<snapshot.revision)return;
            if(!snapshot || value.revision!==snapshot.revision || value.session_id!==snapshot.session_id)acknowledgment.checked=false;
            if(value.session_id!==snapshot?.session_id || ['closed','transferred','not_started'].includes(value.status))workspaceBound=false;
            snapshot=value;render();
        }
        function renderActions() {
            const state=snapshot?.status, transferred=state==='transferred',available=snapshot?.available===true && !transferred, running=snapshot?.operation_running===true;
            const stopped=!snapshot || ['not_started','closed'].includes(state);
            const reopen=['interrupted','needs_review'].includes(state) || (state==='user_control' && snapshot?.outcome_unknown===true);
            const mayResume=['user_control','needs_review','interrupted'].includes(state);
            openBrowser.textContent=reopen?'重新打开浏览器':'打开浏览器';
            openBrowser.hidden=transferred || !stopped && !reopen;openBrowser.disabled=pending || !available || running;
            takeover.hidden=transferred || stopped || state==='user_control';takeover.disabled=pending || !available;
            annotate.hidden=state!=='user_control' || !annotateSelection;annotate.disabled=pending || !available || running;
            pick.hidden=annotate.hidden || Boolean(picking);pick.disabled=annotate.disabled;
            batchPick.hidden=pick.hidden || !annotations;batchPick.disabled=pick.disabled;
            cancelPick.hidden=!picking;
            resume.hidden=!mayResume;resume.disabled=pending || !available || running || (snapshot?.outcome_unknown===true && !acknowledgment.checked);
            closeBrowser.hidden=transferred || stopped;closeBrowser.disabled=pending || !available || running;
            targetChat.hidden=!transferred;targetChat.disabled=pending || !transferred;
            refreshButton.disabled=pending;acknowledgment.disabled=pending || running;
            dialog.setAttribute('aria-busy',String(pending || !snapshot));
            syncNavigation();
        }
        function mayNavigate(){
            return api.status?.capabilities?.browser_navigation===true && snapshot?.available===true &&
                ['ready','user_control'].includes(snapshot.status) && !snapshot.operation_running && !snapshot.outcome_unknown;
        }
        function syncNavigation(){
            nav.hidden=!navigation || !mayNavigate();
            const disabled=nav.hidden || pending || navigating;
            bookmarks?.sync();
            historyButton.hidden=api.status?.capabilities?.browser_history!==true;
            downloadButton.hidden=api.status?.capabilities?.browser_downloads!==true;
            const canCapture=api.status?.capabilities?.browser_viewport_screenshot===true &&
                typeof view.ClipboardItem==='function' && typeof view.navigator?.clipboard?.write==='function' && Boolean(viewport);
            shotItem.hidden=!canCapture;shotButton.hidden=!canCapture || Boolean(picking);
            shotButton.disabled=disabled;
            shotItem.disabled=nav.hidden || navigating || (pending && !picking);
            more.hidden=historyButton.hidden && downloadButton.hidden && shotItem.hidden && !menuChoices().length;
            const downloads=snapshot?.downloads_active;
            activeDownloads.hidden=downloadButton.hidden || !(downloads?.count>0);
            if(!activeDownloads.hidden){
                const progress=downloads.total_bytes>0?Math.min(100,Math.floor(downloads.received_bytes*100/downloads.total_bytes))+'%':'';
                activeDownloads.textContent=downloads.count>1?downloads.count+' 项下载 '+progress:'下载中 '+progress;
            }
            back.disabled=disabled || !navigation?.can_back;forward.disabled=disabled || !navigation?.can_forward;
            reload.hidden=Boolean(navigation?.loading);stop.hidden=!reload.hidden;
            reload.disabled=stop.disabled=disabled;address.disabled=disabled;
            if(!editPage)address.value=displayedAddress(navigation?.url,Boolean(root.AgentSettings?.get?.().browser_show_full_url || navigation?.certificate_error));
        }
        function setNavigation(value){
            const before=navigation;
            navigation=value && ['ready','dispatched'].includes(value.state) && typeof value.page_id==='string' && Number.isSafeInteger(value.entry_id)?value:null;
            syncNavigation();
            if(before?.page_id!==navigation?.page_id || before?.entry_id!==navigation?.entry_id || before?.loading!==navigation?.loading || before?.url!==navigation?.url){
                if(view.CustomEvent)dialog.dispatchEvent(new view.CustomEvent('workbench-browser-navigation',{bubbles:true,detail:{
                    conversation_id:conversationId,page_id:navigation?.page_id || null,entry_id:navigation?.entry_id ?? null,loading:Boolean(navigation?.loading)}}));
            }
        }
        async function readNavigation(stamp,id,ticket){
            if(!mayNavigate()){setNavigation(null);return;}
            const sequence=navRequest;
            const value=await api.call('/browser/control',{method:'POST',body:{conversation_id:id,action:'navigation',...workspaceTarget(),navigation:{command:'status'}}});
            if(!current(stamp,id) || reading!==ticket || sequence!==navRequest || navigating || value.conversation_id!==id)return;
            if(snapshot && value.session_id===snapshot.session_id && value.revision>snapshot.revision)accept(value);
            setNavigation(value.navigation);
            if(value.navigation?.error==='navigation_failed' && errorSource!=='navigation')showError(new Error('网页未能加载，请核对网址后重试。'),'navigation');
        }
        async function navigate(command,page=navigation,url){
            if(!current() || !page || navigating || pending || !mayNavigate())return;
            const stamp=epoch,id=conversationId,sequence=++navRequest;
            reading++;stopPoll();navigating=true;editPage=null;error.hidden=true;errorSource='';
            if(doc.activeElement===address)address.blur();
            syncNavigation();
            try{
                const response=await api.call('/browser/control',{method:'POST',body:{conversation_id:id,action:'navigation',expected_revision:snapshot.revision,...workspaceTarget(),
                    navigation:{command,page_id:page.page_id,entry_id:page.entry_id,...(command==='navigate'?{url}:command==='history'?{history_id:url}:{})}}});
                if(!current(stamp,id) || sequence!==navRequest || response.conversation_id!==id)return;
                const value=response.navigation;setNavigation(value);
                if(command==='history' && value?.state==='unavailable')showError(new Error('此历史记录已移除或详细地址暂不可用，请刷新历史。'),'navigation');
                if(value?.state==='changed')showError(new Error('当前网页已变化，已更新地址栏。'),'navigation');
                else if(value?.state==='invalid')showError(new Error('请输入有效的网址或搜索词。'),'navigation');
                else if(value?.state==='unknown')showError(new Error('暂时无法确认导航结果，请先查看当前网页。'),'navigation');
                return value?.state==='dispatched';
            }catch(value){if(current(stamp,id) && sequence===navRequest)showError(value,'navigation');}
            finally{if(current(stamp,id) && sequence===navRequest){navigating=false;syncNavigation();await refresh();}}
        }
        async function workspaceTab(action,target) {
            const id=getConversation()?.id,user=getOwner();
            if(!id)throw Error('请先打开聊天。');
            if(!dialog.open)await open();
            if(action==='new' && current() && ['not_started','closed','interrupted'].includes(snapshot?.status))await control('open');
            if(!current() || id!==conversationId || user!==getOwner() || !mayNavigate())throw Error('当前聊天浏览器暂不可导航。');
            if(pending || navigating)return false;
            const stamp=epoch;
            pending=true;reading++;navRequest++;editPage=null;setNavigation(null);stopPoll();viewport?.stop();renderActions();
            try {
                const result=await api.call('/browser/workspace-tab',{method:'POST',body:{conversation_id:id,revision:snapshot.revision,action,target}});
                if(!current(stamp,id) || user!==getOwner())return false;
                accept(result);workspaceBound=true;return true;
            } finally {
                if(current(stamp,id)){pending=false;renderActions();await refresh();}
            }
        }
        async function openBookmark(entry,newTab=false){
            if(!newTab)return revisit(entry.url);
            const id=getConversation()?.id,user=getOwner();
            if(!id)throw Error('请先打开聊天。');
            if(!dialog.open)await open();
            if(current() && id===conversationId && user===getOwner() && ['not_started','closed','interrupted'].includes(snapshot?.status))await control('open');
            if(!current() || id!==conversationId || user!==getOwner() || !mayNavigate())throw Error('聊天浏览器已变化，请重新打开书签。');
            const result=await api.call('/browser/bookmarks/open-tab',{method:'POST',body:{id:entry.id,conversation_id:id,revision:snapshot.revision}});
            if(current() && id===conversationId && user===getOwner()){
                accept(result);workspaceBound=false;
                const selected=result.tabs?.find(tab=>tab.current);
                if(selected && doc.body.dataset?.wbSurface==='web'){
                    await workspaceTab('select',{session_id:result.session_id,index:selected.index,url:selected.url,title:selected.title});
                }else await refresh();
            }
        }
        async function revisit(url,historyId) {
            const id=getConversation()?.id,user=getOwner();
            if(!id)throw new Error('请先打开一个聊天，再重访网页。');
            if(!dialog.open)await open();
            if(!current() || id!==conversationId || user!==getOwner())throw new Error('聊天已变化，请重新选择网页。');
            if(['not_started','closed','interrupted'].includes(snapshot?.status))await control('open');
            if(!current() || id!==conversationId || user!==getOwner() || !navigation)throw new Error('当前聊天的浏览器尚未就绪。');
            if(!await navigate(historyId?'history':url===navigation.url?'reload':'navigate',navigation,historyId || url))throw new Error(error.textContent || '当前网页已变化，请重试。');
        }
        function render() {
            viewport?.sync();
            root.workbenchTabs?.browserChanged(snapshot);
            status.textContent=snapshot ? (STATUS[snapshot.status] || '状态待确认') : '正在读取状态…';
            status.dataset.status=snapshot?.status || 'loading';
            const unknown=snapshot?.outcome_unknown===true;
            description.textContent=!snapshot ? '正在连接当前聊天的浏览器。' : snapshot.status==='transferred' ? '浏览器已随聊天交接，请在目标聊天中继续查看标签页和操作。此处不会重新创建浏览器。' : snapshot.available!==true ? snapshot.reason || '本机浏览器暂不可用。' :
                unknown ? '上一次网页操作的结果尚未确认。请先重新打开或接管浏览器，核对网站上的实际结果，再决定是否允许助手继续。' :
                snapshot.operation_running ? '当前有一项网页操作正在进行。点击“我来操作”可阻止后续自动操作，已提交的操作可能仍会完成。' :
                snapshot.status==='user_control' ? '可以在浏览器窗口中登录或操作。完成后点击“允许助手继续”。如果任务已经停止，还需在任务卡中继续任务。' :
                snapshot.status==='interrupted' ? '浏览器连接已中断。继续后由助手重新连接，不会自动重发上一次操作。' :
                ['not_started','closed'].includes(snapshot.status) ? '打开独立浏览器后，可以在聊天中让助手读取网页或操作网站。' : '助手可使用此浏览器执行当前聊天中的网页任务。';
            isolation.textContent=snapshot?.isolated_profile===true ? '使用独立浏览器配置，与日常浏览器的标签页和登录状态分开。' : '';
            isolation.hidden=!isolation.textContent;
            tabs.replaceChildren();
            for(const tab of snapshot?.tabs || []) {
                const row=make('li','la-browser-tab'),line=make('div','la-browser-tab-head');
                line.append(make('strong','',String(tab.title || '未命名标签页')));
                if(tab.current)line.append(make('span','la-browser-tab-current','当前'));
                const url=make('span','la-browser-url',String(tab.url || '空白页面'));url.title=String(tab.url || '');row.append(line,url);tabs.append(row);
            }
            empty.hidden=tabs.children.length>0;tabs.hidden=!tabs.children.length;review.hidden=!unknown;
            if(!unknown)acknowledgment.checked=false;
            renderActions();
        }
        async function refresh(manual=false) {
            if(!current() || pending || navigating)return;
            const stamp=epoch,id=conversationId,ticket=++reading;stopPoll();
            if(manual){error.hidden=true;errorSource='';}
            try {
                const value=await api.call('/browser?conversation_id='+encodeURIComponent(id));
                if(!current(stamp,id) || ticket!==reading)return;
                accept(value);if(errorSource==='read'){error.hidden=true;errorSource='';}
                await readNavigation(stamp,id,ticket);
            } catch(value) {
                if(current(stamp,id) && ticket===reading){showError(value,'read');if(!snapshot)status.textContent='状态暂时无法读取';dialog.setAttribute('aria-busy','false');}
            } finally {if(current(stamp,id) && ticket===reading)schedule();}
        }
        async function control(action) {
            const actionButton={open:openBrowser,takeover,resume,close:closeBrowser,'annotate-selection':annotate}[action];
            if(!current() || !snapshot || pending || actionButton.disabled || actionButton.hidden)return;
            const stamp=epoch,id=conversationId,revision=snapshot.revision;
            pending=true;reading++;stopPoll();error.hidden=true;errorSource='';renderActions();
            try {
                const value=await api.call('/browser/control',{method:'POST',body:{conversation_id:id,action,expected_revision:revision,
                    ...(action==='resume' && snapshot.outcome_unknown===true ? {acknowledge_unknown:acknowledgment.checked} : {})}});
                if(!current(stamp,id))return;
                accept(value);
                if(action==='annotate-selection'){
                    const selection=value.selection;
                    if(selection?.source?.coordinate_space!=='browser-text' || selection.source.conversation_id!==id || typeof selection.text!=='string')throw new Error('未能取得当前聊天浏览器的选区。');
                    close(false);annotateSelection(selection);
                }
            } catch(value) {if(current(stamp,id)){showError(value,'control');notify(error.textContent);}}
            finally {if(current(stamp,id)){pending=false;renderActions();await refresh();}}
        }
        function webPickRequest(op,action){
            const markers=action==='pick-batch'?annotations.get().flatMap(({source},index)=>
                source.conversation_id===op.id && source.pick_id?[{id:source.pick_id,number:index+1}]:[]):[];
            return api.call('/browser/control',{method:'POST',body:{conversation_id:op.id,action,annotation_id:op.key,
                ...(action==='pick-start' || action==='pick-batch'?{annotation_screenshots_mode:op.screenshotsMode}:{}),
                ...(action==='pick-batch'?{annotation_batch:{id:op.batch.id,markers,send_mode:op.submission?.mode || 'disabled'}}:{}),
                ...(action==='pick-cancel'?{}:{expected_revision:op.revision})}});
        }
        function cancelRemote(op){
            if(op.owner===getOwner())webPickRequest(op,'pick-cancel').catch(()=>{});
        }
        function endPick(cancel){
            if(pickTimer!==null)view.clearTimeout(pickTimer);
            pickTimer=null;
            if(!picking)return;
            const op=picking;picking=null;pending=false;
            if(cancel)cancelRemote(op);
            if(current()){render();schedule();}
        }
        async function pollPick(op,action){
            try{
                const response=await webPickRequest(op,action);
                const opening=action==='pick-start' || action==='pick-batch';
                if(picking!==op || !current(op.epoch,op.id)){if(opening)cancelRemote(op);return;}
                if(response.pick_state==='waiting'){
                    if(opening){op.revision=response.revision;accept(response);}
                    description.textContent=op.batch?'在网页中连续批注，点击标点或“查看批注”返回聊天。':'请在已接管的浏览器中点击元素或拖动框选，按 Esc 可取消。';
                    pickTimer=view.setTimeout(()=>pollPick(op,'pick-read'),400);return;
                }
                endPick(false);
                if(response.pick_state==='cancelled'){if(op.batch)close(false);return;}
                if(op.batch && response.pick_state==='review'){
                    close(false);annotations.reviewBrowserPick(response.focus);return;
                }
                if(op.batch && response.pick_state==='send'){
                    close(false);
                    if(op.submission?.current())await op.submission.send();
                    else notify('草稿或任务状态已变化，请在聊天中核对后发送。');
                    return;
                }
                if(op.batch && response.pick_state==='discard'){
                    annotations.discardBrowserPicks(op.batch.added);close(false);return;
                }
                if(op.batch && response.pick_state==='protected'){
                    notify('该选区包含表单或嵌入页面，请另选位置。');beginPick(op.batch);return;
                }
                if(response.pick_state==='protected')throw new Error('表单和嵌入页面不能加入网页批注，请选择其他区域。');
                const selection=response.selection;
                if(response.pick_state!=='picked' || selection?.source?.conversation_id!==op.id ||
                    !['browser-element','browser-region'].includes(selection?.source?.coordinate_space) || selection.source.pick_id!==op.key)
                    throw new Error('网页或标签页已变化，请重新选取。');
                if(op.batch){
                    if(annotateSelection(selection,{showEditor:false})){
                        op.batch.added.add(op.key);beginPick(op.batch);
                    }else{close(false);annotations.reviewBrowserPick();}
                }else{close(false);annotateSelection(selection);}
            }catch(value){
                if(current(op.epoch,op.id) && (!picking || picking===op)){
                    if(picking===op)endPick(true);
                    showError(value,'control');notify(error.textContent);
                }
            }
        }
        function beginPick(batch=null){
            if(!current() || pending || !snapshot || pick.disabled || pick.hidden)return;
            const op={key:view.crypto.randomUUID().replace(/-/g,''),id:conversationId,owner,revision:snapshot.revision,epoch,batch};
            op.screenshotsMode=root.AgentSettings?.get?.()['browser-annotation-screenshots-mode']==='necessary'?'necessary':'always';
            if(batch)op.submission=prepareAnnotationSend?.(conversationId);
            if(batch && !batch.id)batch.id=op.key;
            picking=op;pending=true;reading++;stopPoll();error.hidden=true;renderActions();
            pollPick(op,batch?'pick-batch':'pick-start');
        }
        async function locate(source){
            const id=getConversation()?.id, user=getOwner();
            if(!id || id!==source.conversation_id)return;
            try{
                const result=await api.call('/browser/control',{method:'POST',body:{action:'pick-locate',conversation_id:id,annotation_id:source.pick_id}});
                if(id===getConversation()?.id && user===getOwner())notify(result.pick_state==='located'?'已在浏览器中标出原位置。':'原网页已变化，请重新选取。');
            }catch(value){if(id===getConversation()?.id && user===getOwner())notify(message(value));}
        }
        async function preview(source){
            const id=getConversation()?.id,user=getOwner();
            if(!id || id!==source.conversation_id || !/^[a-f0-9]{64}$/.test(source.image?.sha256 || ''))return null;
            const data=await api.call('/browser/annotation-image?'+new URLSearchParams({conversation_id:id,image_id:source.image.sha256}));
            return id===getConversation()?.id && user===getOwner() && typeof data.url==='string' &&
                data.url.startsWith('data:image/png;base64,')?data.url:null;
        }
        async function navigateTarget() {
            if(!current() || pending || snapshot?.status!=='transferred' || targetChat.disabled)return;
            const stamp=epoch,id=conversationId,target=snapshot.target_conversation_id;
            pending=true;stopPoll();error.hidden=true;errorSource='';renderActions();
            try {
                await openConversation(target);
                if(stamp===epoch && id===conversationId && owner===getOwner())close(false);
            } catch(value) {if(current(stamp,id)){showError(value,'navigate');notify(error.textContent);}}
            finally {if(current(stamp,id)){pending=false;renderActions();schedule();}}
        }
        function findTarget(){
            const id=getConversation()?.id,user=getOwner();
            if(!id || destroyed)return null;
            if(findSession?.id===id && findSession.user===user)return findSession;
            let revision=null,queue=Promise.resolve();
            const valid=()=>!destroyed && user===getOwner() && id===getConversation()?.id;
            findSession={id,user,async available(){
                const result=await api.call('/browser?conversation_id='+encodeURIComponent(id));
                if(!valid() || result.conversation_id!==id || !Number.isSafeInteger(result.revision))return false;
                revision=result.revision;
                return result.available===true && ['ready','user_control'].includes(result.status) && result.operation_running===false && Boolean(result.session_id);
            },find(command,documentId,query,focusPage=false){
                const run=async()=>{
                    if(user!==getOwner() || command!=='close' && !valid())return {state:'unavailable'};
                    const find={command};
                    if(documentId)find.document_id=documentId;
                    if(query!==undefined)find.query=query;
                    if(focusPage)find.focus_page=true;
                    const value=await api.call('/browser/control',{method:'POST',body:{conversation_id:id,action:'find',expected_revision:revision,find}});
                    if(value.conversation_id!==id || !value.find || !valid())return {state:'unavailable'};
                    if(Number.isSafeInteger(value.revision))revision=value.revision;
                    return value.find;
                };
                const result=queue.then(run);queue=result.catch(()=>{});return result;
            }};
            return findSession;
        }
        sync();
        return {sync,open,locate,preview,findTarget,revisit,openBookmark,workspaceTab,
            syncSurface(){viewport?.sync();schedule();},close:()=>close(true),destroy(){if(destroyed)return;close(false);destroyed=true;bookmarks?.destroy();viewport?.destroy();view.removeEventListener?.('agent-settings-change',syncNavigation);button.removeEventListener('click',open);dialog.remove();}};
    }
    const exported={create,addressURL};if(typeof module!=='undefined' && module.exports)module.exports=exported;root.LocalAgentBrowser=exported;
})(typeof window!=='undefined'?window:globalThis);
