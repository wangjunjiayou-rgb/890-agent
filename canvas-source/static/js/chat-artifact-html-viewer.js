(function(root) {
    'use strict';
    let nextId=0;
    const FIND_ICONS={
        search:'M6.99658 2.47168C9.49567 2.47168 11.522 4.49798 11.522 6.99707C11.522 8.0627 11.1521 9.04119 10.5356 9.81445L13.02 12.2988C13.225 12.5038 13.225 12.836 13.02 13.041C12.815 13.246 12.4829 13.246 12.2778 13.041L9.7915 10.5547C9.02184 11.1602 8.05175 11.5225 6.99658 11.5225C4.49749 11.5225 2.47119 9.49616 2.47119 6.99707C2.47119 4.49798 4.49749 2.47168 6.99658 2.47168ZM6.99658 3.52246C5.07739 3.52246 3.52197 5.07788 3.52197 6.99707C3.52197 8.91626 5.07739 10.4717 6.99658 10.4717C8.91577 10.4717 10.4712 8.91626 10.4712 6.99707C10.4712 5.07788 8.91577 3.52246 6.99658 3.52246Z',
        arrow:'M7.45819 2.4721C7.77271 2.21556 8.22656 2.2158 8.5412 2.4721L8.60663 2.53069L13.0373 6.96233C13.2423 7.16736 13.2423 7.49949 13.0373 7.70452C12.8322 7.90905 12.5 7.90938 12.2951 7.70452L8.52557 3.93401V13.3334C8.5254 13.6232 8.29002 13.8578 8.00018 13.8578C7.71034 13.8578 7.47497 13.6232 7.47479 13.3334V3.93206L3.70429 7.70452C3.49929 7.90915 3.16702 7.90927 2.9621 7.70452C2.75738 7.49959 2.75747 7.16732 2.9621 6.96233L7.39276 2.53069L7.45819 2.4721Z',
        close:'M10.962 4.29539C11.1669 4.09057 11.4992 4.09076 11.7042 4.29539C11.9092 4.50039 11.9091 4.83255 11.7042 5.03758L8.74229 7.99949L11.7052 10.9624C11.9097 11.1673 11.9097 11.4996 11.7052 11.7046C11.5003 11.9095 11.168 11.9093 10.963 11.7046L8.0001 8.74168L5.03721 11.7046C4.83216 11.9093 4.49994 11.9095 4.29502 11.7046C4.09047 11.4996 4.09045 11.1673 4.29502 10.9624L7.25791 7.99949L4.296 5.03758C4.09101 4.83255 4.09099 4.5004 4.296 4.29539C4.50105 4.09079 4.8333 4.09054 5.03819 4.29539L8.0001 7.2573L10.962 4.29539Z'
    };
    function format(artifact) {return /\.html?$/i.test(String(artifact?.path || artifact?.name || ''))?'html':'';}
    function sameSource(left,right) {
        if(!left || !right || left.kind!==right.kind)return false;
        if(left.kind==='direct-file')return ['scope_id','scope_epoch','render_id'].every(key=>typeof left[key]==='string' && left[key]===right[key]) && ['client_id','page_id','view_id'].every(key=>typeof left.client_scope?.[key]==='string' && left.client_scope[key]===right.client_scope?.[key]);
        if(left.kind==='selected-folder')return ['scope_id','scope_epoch','path'].every(key=>typeof left[key]==='string' && left[key]===right[key]) && ['client_id','page_id','view_id'].every(key=>typeof left.client_scope?.[key]==='string' && left.client_scope[key]===right.client_scope?.[key]);
        const keys=left.kind==='artifact'?['task_id','artifact_id']:['project_id','path'];
        return keys.every(key=>typeof left[key]==='string' && left[key]===right[key]) && (left.project_id===undefined || left.project_id===right.project_id);
    }
    function localUrl(value,role) {
        const url=new URL(value);
        const local=new RegExp('^[a-f0-9]{48}\\.'+role+'\\.890-preview\\.localhost$').test(url.hostname);
        if(!['http:','https:'].includes(url.protocol) || !local || url.username || url.password)throw new Error('预览会话地址无效。');
        return url;
    }
    function validateSession(value,source,scope,appOrigin) {
        if(!value || typeof value.id!=='string' || !value.id || typeof value.generation!=='string' || !value.generation || !sameSource(source,value.source) || (value.conversation_id || '')!==(scope.conversationId || ''))throw new Error('预览会话身份不匹配，请重新打开。');
        if(!['open','revoked','expired','failed'].includes(value.state) || !Number.isFinite(value.expires_at) || value.expires_at<=0)throw new Error('预览会话状态无效。');
        const entry=localUrl(value.entry_url,'shell'),origin=localUrl(value.origin,'shell'),documentOrigin=localUrl(value.document_origin,'doc');
        if(entry.origin!==origin.origin || value.origin!==origin.origin || value.document_origin!==documentOrigin.origin || origin.origin===documentOrigin.origin || [origin.origin,documentOrigin.origin].includes(appOrigin))throw new Error('预览页面未使用独立资源来源。');
        return value;
    }
    function create({document:doc=root.document,container=null,getScope=()=>({}),createSession,reloadSession,prepareSession,discardSource,followLink,onDisableRich,readSession,revokeSession,resolveAddress,download,openExternal,notify=()=>{}}) {
        const make=(tag,cls,text)=>{const node=doc.createElement(tag);node.className=cls;if(text!==undefined)node.textContent=text;return node;};
        const action=(label,run)=>{const node=make('button','artifact-html-action',label);node.type='button';node.addEventListener('click',run);return node;};
        const findIcon=name=>{const svg=doc.createElementNS('http://www.w3.org/2000/svg','svg'),path=doc.createElementNS('http://www.w3.org/2000/svg','path');svg.setAttribute('viewBox','0 0 16 16');svg.setAttribute('width','16');svg.setAttribute('height','16');svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false');path.setAttribute('d',FIND_ICONS[name]);path.setAttribute('fill','currentColor');if(name==='search'){path.setAttribute('fill-rule','evenodd');path.setAttribute('clip-rule','evenodd');}svg.append(path);return svg;};
        const panel=make('aside','artifact-html-panel');panel.hidden=true;panel.setAttribute('role','region');
        const heading=make('h2','artifact-html-title');heading.id='artifact-html-title-'+(++nextId);panel.setAttribute('aria-labelledby',heading.id);
        const head=make('header','artifact-html-head'),meta=make('div','artifact-html-meta'),path=make('div','artifact-html-path');meta.append(heading,path);
        const controls=make('div','artifact-html-controls'),refresh=action('重新加载',()=>{if(refresh.disabled)return;if(nativePage && nativeState?.ready){cancelAddress();closeMenu(false);return session?.source?.kind==='direct-file'?load(true):nativePage.reload();}return load(true);}),save=action('下载原文件',()=>operate(save,download)),external=action('',()=>openOutside());
        external.className+=' artifact-html-external';external.setAttribute('aria-label','在浏览器中打开');external.title='在浏览器中打开';
        const externalIcon=doc.createElementNS('http://www.w3.org/2000/svg','svg'),externalArrow=doc.createElementNS('http://www.w3.org/2000/svg','path');
        externalIcon.setAttribute('viewBox','0 0 16 16');externalIcon.setAttribute('width','16');externalIcon.setAttribute('height','16');externalIcon.setAttribute('aria-hidden','true');externalIcon.setAttribute('focusable','false');
        externalArrow.setAttribute('d','M11.949 3.47949C12.0997 3.46465 12.2553 3.51279 12.3709 3.62793C12.4863 3.74328 12.5338 3.89898 12.5193 4.0498C12.5206 4.06633 12.5251 4.08275 12.5252 4.09961V10.667C12.525 10.9565 12.2902 11.191 12.0007 11.1914C11.7109 11.1914 11.4755 10.9568 11.4754 10.667V5.2666L4.37184 12.376C4.16684 12.5807 3.83365 12.5808 3.62867 12.376C3.42385 12.1711 3.42396 11.8388 3.62867 11.6338L10.7332 4.52539H5.33375C5.0438 4.52539 4.80836 4.28995 4.80836 4C4.80836 3.71005 5.0438 3.47461 5.33375 3.47461H11.9002C11.9167 3.47462 11.9328 3.47822 11.949 3.47949Z');externalArrow.setAttribute('fill','currentColor');externalIcon.append(externalArrow);external.append(externalIcon);
        const sourceButton=action('停用富预览',async()=>{const ticket=epoch,source=current?.source;if(!active||!valid(ticket)||typeof onDisableRich!=='function')return;try{if(await onDisableRich(source,{isCurrent:()=>active&&valid(ticket)}) && active && valid(ticket))await close({restoreFocus:false,reason:'source-view'});}catch(error){if(valid(ticket))notify(error.message || '无法打开源码。');}});
        const closeButton=action('×',()=>close());closeButton.className+=' artifact-html-close';closeButton.setAttribute('aria-label','关闭 HTML 预览');closeButton.title='关闭 HTML 预览';closeButton.hidden=Boolean(container);
        const addressGroup=make('div','artifact-html-address'),addressInput=make('input','artifact-html-address-input');addressGroup.hidden=true;addressInput.type='text';addressInput.autocomplete='off';addressInput.spellcheck=false;addressInput.setAttribute('dir','ltr');addressInput.setAttribute('aria-label','来源地址');addressGroup.append(addressInput);
        save.hidden=typeof download!=='function';external.hidden=typeof openExternal!=='function';controls.append(refresh,sourceButton,save,external,closeButton);head.append(meta,addressGroup,controls);
        const status=make('p','artifact-html-status');status.setAttribute('role','status');
        const retry=action('重试',()=>retryMode==='read'?check():load(Boolean(session),true)),body=make('div','artifact-html-content');retry.hidden=true;
        const externalStatus=make('p','artifact-html-status artifact-html-external-status'),externalRetry=action('重试打开请求',()=>openOutside(true));externalStatus.hidden=true;externalRetry.hidden=true;
        externalStatus.id=heading.id+'-external-status';externalStatus.setAttribute('role','status');external.setAttribute('aria-describedby',externalStatus.id);
        const addressStatus=make('p','artifact-html-status artifact-html-address-status');addressStatus.hidden=true;addressStatus.setAttribute('role','alert');
        panel.append(head,status,retry,addressStatus,externalStatus,externalRetry,body);(container || doc.querySelector('.chat-shell') || doc.body).append(panel);
        const win=doc.defaultView || root;
        let current=null,session=null,reloading=null,attempt=null,externalAttempt=null,externalOutcome=null,frame=null,controller=null,previousFocus=null,epoch=0,disposed=false,loading=false,checking=false,timer=null,expiryTimer=null,retryMode='load';
        let active=true,checkSequence=0,readController=null;
        let following=null,nativePage=null,nativeState=null,nativeError=null,nativeControls=null,zoomMenu=null,zoomBanner=null,zoomTimer=null,zoomHover=false,zoomExpired=false,zoomLabels=[],zoomResets=[],outsideDocuments=[];
        let findBox=null,findInput=null,findResults=null,findPrevious=null,findNext=null;
        let addressUrl='',addressMap=null,addressEditing=false,addressDraft='',addressBase='',addressSequence=0,addressController=null,addressBusy=false,addressRightClick=false;
        const revoked=new Set();
        function scope() {const value=getScope() || {};return {conversationId:value.conversationId || '',projectId:value.projectId || '',contextKey:value.contextKey};}
        function sameScope(value) {const now=scope();return now.conversationId===value.conversationId && now.projectId===value.projectId && now.contextKey===value.contextKey;}
        function currentScope() {return current && sameScope(current.scope) && (!current.isCurrent || current.isCurrent());}
        function valid(ticket) {return !disposed && !panel.hidden && ticket===epoch && currentScope();}
        function stale(ticket) {if(ticket===epoch && current && !currentScope())close({restoreFocus:false,reason:'scope-change'});return !valid(ticket);}
        function addressEnabled(){return typeof resolveAddress==='function' && session?.state==='open' && session.capabilities?.address_bar===true;}
        function nativeAddress(){return nativePage && nativeState?.ready===true && typeof nativeState.url==='string'?nativeState.url:'';}
        function canEditAddress(){return addressEnabled() && nativeState?.ready===true && nativeState.capabilities?.navigate===true && Boolean(addressMap) && !externalAttempt;}
        function defaultBrowser(){try{const host=win.top || win.parent || win;return host.location.origin===win.location.origin && host.WorkbenchDesktop?.kind==='electron' && host.WorkbenchDesktop.version===1 && host.WorkbenchDesktop.isDefaultBrowser===true;}catch(_){return false;}}
        function abortAddress(){addressSequence++;addressController?.abort();addressController=null;addressBusy=false;}
        function cancelAddress(){abortAddress();addressEditing=false;addressDraft='';addressBase='';addressStatus.hidden=true;paintAddress();}
        function clearAddress(){cancelAddress();addressUrl='';addressMap=null;paintAddress();}
        function paintAddress() {
            const enabled=addressEnabled();addressGroup.hidden=!enabled;meta.hidden=enabled;
            if(enabled){if(external.parentElement!==addressGroup)addressGroup.append(external);}else if(external.parentElement!==controls)controls.append(external);
            addressInput.readOnly=!canEditAddress();addressInput.setAttribute('aria-readonly',String(addressInput.readOnly));addressInput.setAttribute('aria-label',nativePage?'页面地址':'来源地址');addressInput.setAttribute('aria-busy',String(addressBusy));addressGroup.setAttribute('data-editing',String(addressEditing));
            addressInput.value=addressEditing?addressDraft:addressMap?.display_text || '';
            addressInput.placeholder=addressBusy?'正在读取页面地址…':nativePage?'页面地址不可用':'来源地址';addressInput.title=addressMap?.display_url || '';
        }
        function addressFailure(error){addressStatus.textContent=error.message || '无法解析此页面地址。';addressStatus.hidden=false;}
        function checkAddress(value,identity,requestId,currentUrl) {
            if(!value || value.id!==identity.id || value.generation!==identity.generation || value.request_id!==requestId || !sameSource(identity.source,value.source) || value.current_url!==currentUrl || typeof value.display_text!=='string' || !value.display_text || typeof value.target_id!=='string' || !value.target_id || !Number.isFinite(value.expires_at) || value.expires_at<=Date.now())throw new Error('页面地址回执身份不匹配，请重试。');
            const target=localUrl(value.navigation_url,'doc'),display=new URL(value.display_url);
            if(target.origin!==identity.document_origin || display.protocol!=='file:' || display.username || display.password || value.capabilities?.navigate!==true)throw new Error('页面地址不属于此预览。');
            return value;
        }
        async function resolveTarget(address) {
            if(!addressEnabled() || !currentScope() || !addressUrl)return null;
            abortAddress();const sequence=addressSequence,ticket=epoch,identity=session,currentUrl=addressUrl,requestId=root.crypto.randomUUID();addressController=new AbortController();addressBusy=true;addressStatus.hidden=true;paint();
            try {
                const value=await resolveAddress(identity,{signal:addressController.signal,requestId,currentUrl,address});
                if(stale(ticket) || sequence!==addressSequence || session?.id!==identity.id || session?.generation!==identity.generation || addressUrl!==currentUrl)return null;
                return checkAddress(value,identity,requestId,currentUrl);
            }catch(error){if(valid(ticket) && sequence===addressSequence)addressFailure(error);return null;}
            finally{if(valid(ticket) && sequence===addressSequence){addressBusy=false;addressController=null;paint();}}
        }
        async function syncAddress(force=false) {
            if(!addressEnabled()){if(addressUrl || addressEditing)clearAddress();paintAddress();return;}
            const next=nativePage?nativeAddress():session.document_url || '';
            if(!force && next===addressUrl){paintAddress();return;}
            clearAddress();addressUrl=next;paintAddress();if(!next)return;
            const value=await resolveTarget(next);if(!value)return;addressMap=value;paint();
        }
        function editAddress(select=true) {
            if(!canEditAddress()){if(addressEnabled() && !addressBusy && !addressMap)syncAddress(true);return;}
            if(!addressEditing){addressEditing=true;addressDraft=addressMap.display_url;addressBase=addressUrl;addressStatus.hidden=true;paintAddress();}
            if(select){addressInput.select();addressInput.scrollLeft=0;}
        }
        async function submitAddress() {
            if(!addressEditing || !canEditAddress() || addressBusy || !addressDraft.trim())return false;
            const ticket=epoch,base=addressUrl,draft=addressDraft,page=nativePage;
            const value=await resolveTarget(draft.trim());if(!value || !valid(ticket) || page!==nativePage || !addressEditing || addressDraft!==draft || addressBase!==base)return false;
            cancelAddress();paint();
            const ok=value.navigation_url===base?page.reload():await page.navigateTo(value.navigation_url);
            if(valid(ticket) && page===nativePage){if(!ok)addressFailure(new Error('页面导航未完成，请重试。'));else page.focus();}return ok;
        }
        addressInput.addEventListener('pointerdown',event=>{addressRightClick=event.button===2;});
        addressInput.addEventListener('focus',()=>{editAddress(!addressRightClick);addressRightClick=false;});
        addressInput.addEventListener('click',()=>{if(!addressEditing)editAddress();});
        addressInput.addEventListener('contextmenu',()=>editAddress(false));
        addressInput.addEventListener('input',()=>{if(!canEditAddress())return;const value=addressInput.value;if(!addressEditing){addressEditing=true;addressBase=addressUrl;}abortAddress();addressDraft=value;addressStatus.hidden=true;paint();});
        addressInput.addEventListener('blur',event=>{if(addressEditing && event.relatedTarget!==external)cancelAddress();});
        addressInput.addEventListener('keydown',event=>{
            if(event.isComposing || event.keyCode===229)return;
            if(event.key==='Escape' && addressEditing){event.preventDefault();event.stopPropagation();cancelAddress();nativePage?.focus();}
            else if(event.key==='Enter' && addressEditing){event.preventDefault();event.stopPropagation();return submitAddress();}
        });
        for(const type of ['pointerdown','mousedown'])external.addEventListener(type,event=>{event.preventDefault();event.stopPropagation();});
        function clearTimer() {if(timer!==null)win.clearTimeout(timer);if(expiryTimer!==null)win.clearTimeout(expiryTimer);timer=null;expiryTimer=null;}
        function clearZoom() {if(zoomTimer!==null)win.clearTimeout(zoomTimer);zoomTimer=null;zoomHover=false;zoomExpired=false;if(zoomBanner)zoomBanner.hidden=true;}
        function detach() {clearAddress();nativePage?.dispose();nativePage=null;nativeState=null;nativeError=null;clearZoom();for(const target of outsideDocuments)target.removeEventListener('pointerdown',outsideMenu);outsideDocuments=[];nativeControls?.remove();nativeControls=null;zoomMenu=null;zoomBanner=null;findBox=null;findInput=null;findResults=null;findPrevious=null;findNext=null;zoomLabels=[];zoomResets=[];if(frame){frame.onload=null;frame.onerror=null;frame.removeAttribute('src');frame.remove();frame=null;}body.replaceChildren();}
        function message(text,error=false) {status.hidden=false;status.textContent=text;status.setAttribute('role',error?'alert':'status');}
        function paint() {
            sourceButton.hidden=typeof onDisableRich!=='function' || !['direct-file','selected-folder','project'].includes(current?.source?.kind);sourceButton.disabled=loading || !currentScope();
            refresh.disabled=loading || Boolean(attempt) || Boolean(externalAttempt) || addressBusy || !current || (session?.state==='open' && (typeof reloadSession!=='function' || session.capabilities?.reload!==true));
            save.disabled=!current;external.hidden=typeof openExternal!=='function' || session?.capabilities?.external_open!==true || defaultBrowser();external.disabled=loading || Boolean(externalAttempt) || addressBusy || session?.state!=='open' || Boolean(nativePage && addressEnabled() && !addressMap);
            external.setAttribute('aria-busy',String(externalAttempt?.state==='pending'));
            externalRetry.hidden=!externalAttempt || externalAttempt.state==='pending' && !externalAttempt.retrying;externalRetry.disabled=externalAttempt?.state==='pending';
            retry.disabled=loading || Boolean(externalAttempt) && retryMode==='load';
            externalStatus.hidden=!externalOutcome;externalStatus.textContent=externalOutcome?.message || '';externalStatus.setAttribute('role',externalOutcome && ['failed','unknown'].includes(externalOutcome.state)?'alert':'status');
            panel.setAttribute('aria-busy',String(loading));
            paintNative();paintAddress();
        }
        function paintNative() {
            if(!nativeControls)return;const available=nativeState?.ready===true;
            nativeControls.hidden=!available;nativeControls.back.disabled=!available || !nativeState.canGoBack;nativeControls.forward.disabled=!available || !nativeState.canGoForward;
            nativeControls.menu.disabled=!available;
            if(!available){closeMenu(false);clearZoom();}
            for(const label of zoomLabels)label.textContent=Math.round(nativeState?.zoomPercent || 100)+'%';
            for(const button of zoomResets)button.disabled=!available || nativeState.zoomPercent===100;
            nativeControls.find.hidden=nativeState?.capabilities?.find!==true;nativeControls.find.disabled=!available;
            nativeControls.print.hidden=nativeState?.capabilities?.print!==true;nativeControls.print.disabled=!available || nativeState.printing===true;nativeControls.print.setAttribute('aria-busy',String(nativeState?.printing===true));
            paintFind();
            refresh.setAttribute('aria-busy',String(Boolean(nativeState?.loading)));
        }
        function paintFind() {
            if(!findBox)return;const state=nativeState?.find;
            findBox.hidden=nativeState?.ready!==true || nativeState?.capabilities?.find!==true || !state?.open;
            if(findBox.hidden){findInput.value='';return;}
            if(findInput.value!==state.query)findInput.value=state.query;
            const hasQuery=Boolean(state.query.trim());
            findBox.setAttribute('aria-busy',String(state.pending));findResults.parentElement.hidden=!hasQuery && !state.error;findResults.parentElement.setAttribute('data-query-empty',String(!hasQuery));findPrevious.parentElement.hidden=!hasQuery;
            findResults.textContent=state.error || (state.matches>0?state.activeMatchOrdinal+' / '+state.matches+' 个结果':'0 个结果');
            findResults.setAttribute('role',state.error?'alert':'status');findPrevious.disabled=findNext.disabled=state.matches===0;
        }
        function openFind() {
            if(!currentScope() || !nativePage?.openFind || !nativePage.openFind())return false;
            closeMenu(false);nativeState=nativePage.snapshot();paintFind();findInput.focus();findInput.select();return true;
        }
        function closeFind() {
            if(!currentScope()){syncScope();return false;}
            return nativePage?.closeFind?.(true) || false;
        }
        function findMove(forward){if(!currentScope() || !nativePage)return false;return nativePage.moveFind?.(forward) || false;}
        function pageCommand(command) {if(command==='find-open')return openFind();if(command==='find-next')return findMove(true);if(command==='find-previous')return findMove(false);return zoom(command);}
        function zoom(command) {
            if(!currentScope() || !nativePage || nativeState?.ready!==true)return false;
            const percent=command==='reset-zoom'?100:root.ChatArtifactNativePage.stepZoom(nativeState.zoomPercent,command==='zoom-in'?1:-1);
            if(!nativePage.setZoom(percent))return false;
            nativeState=nativePage.snapshot();paintNative();showZoom();return true;
        }
        function showZoom() {
            if(!zoomBanner)return;zoomBanner.hidden=false;zoomExpired=false;if(zoomTimer!==null)win.clearTimeout(zoomTimer);
            zoomTimer=win.setTimeout(()=>{zoomTimer=null;zoomExpired=true;if(!zoomHover)zoomBanner.hidden=true;},2000);
        }
        function closeMenu(restore=true) {if(!zoomMenu || zoomMenu.hidden)return;zoomMenu.hidden=true;nativeControls?.menu.setAttribute('aria-expanded','false');if(restore)nativeControls?.menu.focus();}
        function outsideMenu(event) {if(zoomMenu && !zoomMenu.hidden && !zoomMenu.contains(event.target) && event.target!==nativeControls?.menu)closeMenu(false);}
        function nativeKeyboard(event) {
            if(event.defaultPrevented || event.isComposing)return;
            if(event.key==='Escape' && zoomMenu && !zoomMenu.hidden){event.preventDefault();event.stopPropagation();closeMenu();return;}
            if(event.key==='Escape' && findBox && !findBox.hidden){event.preventDefault();event.stopPropagation();closeFind();return;}
            const mac=/Mac/.test(win.navigator?.platform || ''),modifier=mac?event.metaKey && !event.ctrlKey:event.ctrlKey && !event.metaKey;
            const findCommand=!event.altKey && ((modifier && event.key.toLowerCase()==='f' && !event.shiftKey)?'find-open':(modifier && event.key.toLowerCase()==='g' && (!event.shiftKey || mac))?(event.shiftKey?'find-previous':'find-next'):!mac && event.key==='F3' && event.shiftKey && !event.ctrlKey && !event.metaKey?'find-previous':null);
            if(findCommand && pageCommand(findCommand)){event.preventDefault();event.stopPropagation();return;}
            if(!event.ctrlKey && !event.metaKey || event.altKey)return;
            const command=event.key==='+' || event.key==='=' && (event.shiftKey || !mac && modifier)?'zoom-in':event.key==='-'?'zoom-out':event.key==='0'?'reset-zoom':null;
            if(command && zoom(command)){event.preventDefault();event.stopPropagation();}
        }
        function addNativeControls(page) {
            nativeControls=make('div','artifact-html-native-controls');nativeControls.hidden=true;
            const back=action('‹',()=>page.navigate('back')),forward=action('›',()=>page.navigate('forward')),menu=action('⋯',()=>{if(!nativeState?.ready)return;zoomMenu.hidden=!zoomMenu.hidden;menu.setAttribute('aria-expanded',String(!zoomMenu.hidden));if(!zoomMenu.hidden)[...zoomMenu.querySelectorAll('button')].find(button=>!button.hidden && !button.disabled)?.focus();});
            back.setAttribute('aria-label','后退');back.title='后退';forward.setAttribute('aria-label','前进');forward.title='前进';menu.setAttribute('aria-label','页面选项');menu.title='页面选项';menu.setAttribute('aria-haspopup','menu');menu.setAttribute('aria-expanded','false');
            nativeControls.append(back,forward,menu);Object.assign(nativeControls,{back,forward,menu});controls.prepend(nativeControls);
            zoomMenu=make('div','artifact-html-zoom-menu');zoomMenu.hidden=true;zoomMenu.setAttribute('role','menu');zoomMenu.setAttribute('aria-label','页面选项');
            zoomBanner=make('div','artifact-html-zoom-banner');zoomBanner.hidden=true;zoomBanner.setAttribute('aria-label','页面缩放');
            const findItem=action('在页面中查找',openFind),printItem=action('打印…',()=>{if(!currentScope() || nativeState?.capabilities?.print!==true || nativeState?.printing)return;closeMenu(false);page.focus();return page.print();});
            for(const item of [findItem,printItem]){item.className+=' artifact-html-page-menu-item';item.setAttribute('role','menuitem');}
            nativeControls.find=findItem;nativeControls.print=printItem;zoomMenu.append(findItem,printItem);
            function zoomRow(parent,banner) {
                const label=make('span','artifact-html-zoom-label',banner?'':'缩放'),percent=make('span','artifact-html-zoom-percent','100%');
                const minus=action('−',event=>{event.preventDefault();event.stopPropagation();zoom('zoom-out');}),plus=action('+',event=>{event.preventDefault();event.stopPropagation();zoom('zoom-in');}),reset=action(banner?'重置':'↺',event=>{event.preventDefault();event.stopPropagation();zoom('reset-zoom');});
                minus.setAttribute('aria-label','缩小页面');plus.setAttribute('aria-label','放大页面');reset.setAttribute('aria-label','重置页面缩放');minus.title='缩小页面';plus.title='放大页面';reset.title='重置页面缩放';
                const group=make('div','artifact-html-zoom-step');group.append(minus,percent,plus);parent.append(label,group,reset);zoomLabels.push(percent);zoomResets.push(reset);
            }
            const row=make('div','artifact-html-zoom-row');zoomRow(row,false);zoomMenu.append(row);zoomRow(zoomBanner,true);
            findBox=make('section','artifact-html-find');findBox.hidden=true;findBox.setAttribute('role','search');findBox.setAttribute('aria-label','在页面中查找');
            const inputRow=make('div','artifact-html-find-input-row');findInput=make('input','artifact-html-find-input');findInput.type='text';findInput.placeholder='在页面中查找…';findInput.setAttribute('aria-label','在页面中查找');findInput.autocomplete='off';findInput.spellcheck=false;
            const findClose=action('',closeFind);findClose.className+=' artifact-html-find-close';findClose.setAttribute('aria-label','关闭页面查找');findClose.title='关闭页面查找';findClose.append(findIcon('close'));const divider=make('span','artifact-html-find-divider');divider.setAttribute('aria-hidden','true');inputRow.append(findIcon('search'),findInput,divider,findClose);
            const resultRow=make('div','artifact-html-find-results-row'),arrows=make('div','artifact-html-find-arrows');findResults=make('span','artifact-html-find-results');findResults.setAttribute('aria-live','polite');findPrevious=action('',()=>findMove(false));findNext=action('',()=>findMove(true));findPrevious.setAttribute('aria-label','上一个匹配');findNext.setAttribute('aria-label','下一个匹配');findPrevious.title='上一个匹配';findNext.title='下一个匹配';findPrevious.append(findIcon('arrow'));findNext.append(findIcon('arrow'));findNext.className+=' artifact-html-find-next';arrows.append(findPrevious,findNext);resultRow.append(arrows,findResults);findBox.append(inputRow,resultRow);
            findInput.addEventListener('focus',()=>findInput.select());
            findInput.addEventListener('input',()=>{if(currentScope())page.setFindQuery(findInput.value);});
            findBox.addEventListener('keydown',event=>{nativeKeyboard(event);if(event.defaultPrevented || event.isComposing)return;if(event.target===findInput && event.key==='Enter'){event.preventDefault();event.stopPropagation();findMove(!event.shiftKey);}});
            page.overlay.append(zoomMenu,zoomBanner,findBox);
            zoomBanner.addEventListener('mouseenter',()=>{zoomHover=true;});zoomBanner.addEventListener('mouseleave',()=>{zoomHover=false;if(zoomExpired)zoomBanner.hidden=true;});
            zoomMenu.addEventListener('keydown',event=>{nativeKeyboard(event);if(event.defaultPrevented)return;const buttons=[...zoomMenu.querySelectorAll('button')].filter(button=>!button.disabled && !button.hidden),index=buttons.indexOf(zoomMenu.ownerDocument.activeElement);let next;
                if(['ArrowRight','ArrowDown'].includes(event.key))next=(index+1)%buttons.length;else if(['ArrowLeft','ArrowUp'].includes(event.key))next=(index-1+buttons.length)%buttons.length;else if(event.key==='Home')next=0;else if(event.key==='End')next=buttons.length-1;else if(event.key==='Tab'){closeMenu(false);return;}
                if(next!==undefined){event.preventDefault();buttons[next]?.focus();}
            });
            zoomBanner.addEventListener('keydown',nativeKeyboard);menu.addEventListener('keydown',event=>{if(event.key==='ArrowDown'){event.preventDefault();if(zoomMenu.hidden)menu.click();}});
            outsideDocuments=[...new Set([doc,page.overlay.ownerDocument])];for(const target of outsideDocuments)target.addEventListener('pointerdown',outsideMenu);
        }
        function attachPage(value,ticket) {
            const adapter=root.ChatArtifactNativePage;let page;
            page=adapter?.create({document:doc,container:body,session:value,isCurrent:()=>valid(ticket),onState:state=>{if(valid(ticket) && nativePage===page){const prior=nativeState;nativeState=state;syncAddress();paint();if(state.printError && state.printError!==prior?.printError)notify(state.printError);}},onError:error=>{if(valid(ticket)){nativeError=error.message || '原生页面未就绪，请重新加载。';message(nativeError,true);retryMode='load';retry.hidden=false;}},onCommand:command=>{if(valid(ticket) && nativePage===page)pageCommand(command);},onFocus:()=>{if(valid(ticket) && nativePage===page)closeMenu(false);},onFollowLink:href=>{if(valid(ticket) && nativePage===page && session?.id===value.id && session.generation===value.generation)follow(session,href,ticket);}});
            if(page){nativePage=page;nativeState=page.snapshot();addNativeControls(page);paintNative();return;}
            frame=make('iframe','artifact-html-frame');frame.title=heading.textContent;frame.referrerPolicy='no-referrer';
            frame.setAttribute('sandbox','allow-scripts allow-same-origin');
            const ownFrame=frame;frame.onload=()=>{if(valid(ticket) && ownFrame===frame)check();};
            frame.onerror=()=>{if(valid(ticket) && ownFrame===frame){message('浏览器未能打开预览页面，请重试。',true);retryMode='load';retry.hidden=false;}};
            frame.src=value.entry_url;body.append(frame);
        }
        async function follow(value,href,ticket){
            if(!active||!valid(ticket)||session!==value||value.state!=='open'||value.source?.kind!=='direct-file'||typeof followLink!=='function'||!Object.hasOwn(value.render_links||{},href)||following)return false;
            const link=value.render_links[href];if(!/\.html?$/i.test(link.absolutePath||link.relativePath||''))return false;
            const pending={value,href,controller:new AbortController()};following=pending;
            const followingCurrent=()=>following===pending&&!pending.controller.signal.aborted&&valid(ticket)&&session?.id===value.id&&session.generation===value.generation&&session.state==='open';
            try{const opened=await followLink(value.source,value,{href,signal:pending.controller.signal,isCurrent:followingCurrent});if(followingCurrent()&&opened){await close({restoreFocus:false,reason:'follow-link'});return true;}return false;}
            catch(error){if(valid(ticket))notify(error.message||'链接文件暂时无法打开。');return false;}
            finally{if(following===pending)following=null;}
        }
        function linkMessage(event){const value=session;if(!frame||event.source!==frame.contentWindow||event.origin!==value?.origin||event.data?.type!=='890-html-link'||event.data.session_id!==value.id||event.data.generation!==value.generation)return;follow(value,event.data.href,epoch);}
        function retire(value,reason) {
            if(!value?.id || !value.generation)return Promise.resolve();const key=value.id+':'+value.generation;
            if(revoked.has(key))return Promise.resolve();revoked.add(key);
            return Promise.resolve().then(()=>revokeSession?.(value,{reason})).catch(()=>{revoked.delete(key);notify('预览已关闭，但会话撤销未获确认；服务端将按有效期回收。');});
        }
        function schedule(ticket) {
            clearTimer();if(!active || !valid(ticket) || session?.state!=='open')return;
            const identity=session;expiryTimer=win.setTimeout(()=>{expiryTimer=null;if(valid(ticket) && session===identity){applyState({...identity,state:'expired'},ticket);retire(identity,'expired');}},Math.max(0,Math.min(2147483647,identity.expires_at-Date.now())));
            if(typeof readSession==='function')timer=win.setTimeout(()=>{timer=null;check();},30000);
        }
        function applyState(value,ticket) {
            if(!valid(ticket))return false;
            session=value;retry.hidden=true;
            if(value.state!=='open') {detach();clearTimer();message(({revoked:'预览会话已关闭。',expired:'预览会话已过期，请重新加载。',failed:'预览资源读取失败，请重试。'})[value.state],true);retryMode='load';retry.hidden=false;}
            else {
                const resource=value.resource_scope?.kind==='project'?' 资源范围：此项目。':value.resource_scope?.kind==='single-file'?' 资源范围：仅此成果文件。':'';
                message(nativeError || (current.dirty?'HTML 预览会话已建立，使用磁盘内容；未保存的编辑保持不变。':'HTML 预览会话已建立。')+resource,Boolean(nativeError));if(nativeError){retryMode='load';retry.hidden=false;}schedule(ticket);
            }
            syncAddress();paint();return true;
        }
        function invalidSession(error,ticket) {
            if(!valid(ticket))return;const old=session;detach();clearTimer();session={...old,state:'failed'};retire(old,'invalid-session');
            message(error.message || '预览会话已不可用，请重新加载。',true);retryMode='load';retry.hidden=false;paint();
        }
        async function check() {
            if(!currentScope()){await close({restoreFocus:false,reason:'scope-change'});return false;}
            if(!active || !session || session.state!=='open' || checking || loading || typeof readSession!=='function')return false;
            checking=true;const ticket=epoch,identity=session,read=++checkSequence;readController?.abort();readController=new AbortController();
            try {
                const value=await readSession(identity,{signal:readController.signal});if(read!==checkSequence || !active || stale(ticket))return false;
                try {
                    validateSession(value,current.source,current.scope,win.location?.origin);
                    if(value.id!==identity.id || value.generation!==identity.generation)throw new Error('预览会话版本已变化，请重新打开。');
                } catch(error){invalidSession(error,ticket);return false;}
                return applyState(value,ticket);
            } catch(error) {if(read===checkSequence && active && valid(ticket)){if([403,404,410].includes(error.status))invalidSession(error,ticket);else {message(error.message || '无法核对预览会话，请重试。',true);retryMode='read';retry.hidden=false;}}return false;}
            finally {if(ticket===epoch && read===checkSequence)checking=false;}
        }
        async function load(reload=false,retryRequest=false) {
            if(!currentScope() || disposed){await close({restoreFocus:false,reason:'scope-change'});return false;}
            if(loading || externalAttempt || attempt && !retryRequest)return false;
            const old=session;reloading=old;session=null;controller?.abort();clearTimer();detach();controller=new AbortController();
            const operation=retryRequest && attempt ? attempt : {requestId:root.crypto.randomUUID(),base:reload && old?.state==='open' && old.capabilities?.reload===true && typeof reloadSession==='function'?old:null};attempt=operation;
            const ticket=++epoch,signal=controller.signal,requestId=operation.requestId;loading=true;checking=false;externalOutcome=null;retry.hidden=true;message(operation.base?'正在重新加载 HTML…':'正在建立 HTML 预览…');paint();
            try {
                if(!operation.source)operation.source=prepareSession?await prepareSession(current.source,{signal,requestId,scope:current.scope,previousLinks:operation.base?.render_links}):current.source;
                if(stale(ticket)){await discardSource?.(operation.source);return false;}
                const value=operation.base
                    ?await reloadSession(operation.base,{signal,requestId,source:operation.source})
                    :await createSession(operation.source,{signal,requestId,scope:current.scope});
                if(stale(ticket)){await retire(value,'late-response');return false;}
                attempt=null;
                try {validateSession(value,operation.source,current.scope,win.location?.origin);}catch(error){await retire(value,'invalid-session');throw error;}
                current.source=operation.source;
                session=value;
                if(value.state==='open') {
                    attachPage(value,ticket);
                }
                applyState(value,ticket);return value.state==='open';
            } catch(error) {if(valid(ticket)){message(error.message || 'HTML 预览未打开，请重试。',true);retryMode='load';retry.hidden=false;}return false;}
            finally {if(old)retire(old,'reload');if(ticket===epoch){reloading=null;loading=false;paint();}}
        }
        async function begin(source,label,displayPath,options={}) {
            if(disposed || typeof createSession!=='function' || typeof revokeSession!=='function' || options.isCurrent?.()===false)return false;
            const origin=panel.hidden?doc.activeElement:previousFocus;close({restoreFocus:false,reason:'replace'});
            active=true;previousFocus=origin;current={source,scope:scope(),isCurrent:options.isCurrent,onClose:options.onClose,dirty:options.dirty===true};
            heading.textContent=label;heading.title=label;path.textContent=displayPath;path.title=displayPath;
            panel.hidden=false;if(!container)doc.body.classList.add('artifact-html-open');(container?refresh:closeButton).focus();return load();
        }
        function open(taskId,artifact) {
            if(!format(artifact) || !taskId || !artifact?.id || !scope().conversationId)return Promise.resolve(false);
            return begin({kind:'artifact',task_id:taskId,artifact_id:artifact.id},artifact.name || String(artifact.path).split(/[\\/]/).pop(),artifact.path || '成果 HTML');
        }
        function openProject(project,path,options={}) {
            if(!project?.id || project.id!==scope().projectId || !format({path}) || typeof path!=='string' || /[\\:\0]/.test(path) || path.split('/').some(part=>!part || part==='.' || part==='..'))return Promise.resolve(false);
            return begin({kind:'project',project_id:project.id,path,...(options.root_id?{root_id:options.root_id,expected_roots_revision:options.roots_revision,expected_root:options.root}:{})},path.split('/').pop(),path,options);
        }
        function openSelectedFolder(path,options={}) {
            if(!format({path}) || typeof path!=='string' || /[\\:\0]/.test(path) || path.split('/').some(part=>!part || part==='.' || part==='..') || options.kind!=='selected-folder')return Promise.resolve(false);
            const source={kind:'selected-folder',scope_id:options.scope_id,scope_epoch:options.scope_epoch,client_scope:options.client_scope,path};
            root.chatSelectedFolders.fromSource(source);return begin(source,path.split('/').pop(),path,options);
        }
        function openDirectFile(options={}){
            if(options.kind!=='direct-file'||!format({path:options.name}))return Promise.resolve(false);
            const source={kind:'direct-file',scope_id:options.scope_id,scope_epoch:options.scope_epoch,client_scope:options.client_scope};
            root.chatSelectedFolders.fromSource(source);return begin(source,options.name,options.absolute_path,options);
        }
        async function operate(button,callback) {
            if(!currentScope() || !callback){syncScope();return;}
            if(button.disabled)return;
            const ticket=epoch,source=current.source,active=session;button.disabled=true;
            try {await callback(source,active);}catch(error){if(valid(ticket))notify(error.message || '操作未完成，请重试。');}
            finally {if(valid(ticket)){button.disabled=false;paint();}}
        }
        async function openOutside(retryRequest=false) {
            if(!currentScope() || disposed){syncScope();return false;}
            if(typeof openExternal!=='function' || loading || addressBusy || externalAttempt?.state==='pending' || !retryRequest && defaultBrowser())return false;
            if(retryRequest ? externalAttempt?.state!=='unknown' : externalAttempt || session?.state!=='open' || session.capabilities?.external_open!==true)return false;
            let target=null;
            if(!retryRequest && nativePage && addressEnabled()) {
                if(!addressMap || !nativeAddress())return false;
                target=await resolveTarget(addressEditing?addressInput.value.trim() || addressMap.display_url:addressUrl);
                if(!target || !currentScope())return false;
                if(target.capabilities?.external_open!==true){addressFailure(new Error('无法在默认应用中打开此文件。'));return false;}
            }
            const operation=retryRequest?externalAttempt:{requestId:root.crypto.randomUUID(),source:current.source,session,...(target?{targetId:target.target_id,displayUrl:target.display_url}:{})};
            const ticket=epoch;operation.state='pending';operation.retrying=retryRequest;externalAttempt=operation;externalOutcome={state:'pending',message:retryRequest?'正在重试原打开请求…':'正在请求默认应用打开原 HTML 文件…'};paint();
            try {
                const value=await openExternal(operation.source,operation.session,{signal:controller.signal,requestId:operation.requestId,...(operation.targetId?{targetId:operation.targetId}:{})});
                if(stale(ticket))return false;
                if(!value || value.session_id!==operation.session.id || value.generation!==operation.session.generation || value.request_id!==operation.requestId || value.operation!=='open-external' || operation.targetId && (value.target_id!==operation.targetId || value.display_url!==operation.displayUrl) || !['accepted','failed','unknown'].includes(value.state))throw new Error('打开请求的回执身份不匹配，尚不能确认结果。');
                externalOutcome={state:value.state,message:value.state==='accepted'?(operation.targetId?'已请求在系统默认应用中打开此文件。':'已请求在系统默认应用中打开原 HTML。'):value.state==='failed'?(value.message || '系统未接受打开请求，请重试。'):'无法确认系统是否已接受打开请求，请先检查外部应用；重试不会重复派发已记录的请求。'};
                if(value.state==='unknown')operation.state='unknown';else externalAttempt=null;
                return value.state==='accepted';
            } catch(error) {
                if(stale(ticket))return false;
                const rejected=!retryRequest && Number.isInteger(error.status) && error.status>=400 && error.status<500;
                externalOutcome={state:rejected?'failed':'unknown',message:rejected?(error.message || '打开请求未被接受。'):(error.message || '打开请求的结果尚未确认。')+' 重试可能首次执行尚未收到的请求；已处理的同一请求不会重复打开。'};
                if(rejected)externalAttempt=null;else operation.state='unknown';return false;
            } finally {if(valid(ticket))paint();}
        }
        function close({restoreFocus=true,reason='close'}={}) {
            const owned=currentScope(),onClose=current?.onClose,old=session,oldReload=reloading,prepared=attempt?.source;epoch++;checkSequence++;readController?.abort();readController=null;following?.controller.abort();following=null;controller?.abort();controller=null;clearTimer();detach();session=null;reloading=null;attempt=null;externalAttempt=null;externalOutcome=null;current=null;loading=false;checking=false;
            panel.hidden=true;if(!container)doc.body.classList.remove('artifact-html-open');retry.hidden=true;status.textContent='';onClose?.({reason});
            if(restoreFocus && owned && previousFocus?.isConnected && !previousFocus.hidden)previousFocus.focus();previousFocus=null;paint();return Promise.all([retire(old,reason),retire(oldReload,reason),discardSource?.(prepared)]);
        }
        function setActive(value) {
            const next=value!==false;if(next===active)return Boolean(current);active=next;panel.inert=!active;
            if(!active){checkSequence++;readController?.abort();readController=null;checking=false;following?.controller.abort();following=null;clearTimer();cancelAddress();closeMenu(false);nativePage?.setActive?.(false);if(loading)close({restoreFocus:false,reason:'inactive-loading'});}
            else if(current){nativePage?.setActive?.(true);if(session?.state==='open')check();}
            return Boolean(current);
        }
        function syncScope() {if(current && !currentScope())return close({restoreFocus:false,reason:'scope-change'});return Promise.resolve();}
        function keyboard(event) {
            if(!active || panel.hidden || doc.querySelector('dialog[open]'))return;
            if(nativePage && (panel.contains(event.target) || panel.contains(doc.activeElement)))nativeKeyboard(event);
            if(!container && event.key==='Escape' && !event.defaultPrevented){event.preventDefault();event.stopPropagation();close();}
        }
        function pagehide(event) {if(event.persisted)close({restoreFocus:false,reason:'pagehide'});else dispose();}
        function dispose() {if(disposed)return;disposed=true;close({restoreFocus:false,reason:'dispose'});doc.removeEventListener('keydown',keyboard);win.removeEventListener?.('pagehide',pagehide);win.removeEventListener?.('message',linkMessage);panel.remove();}
        doc.addEventListener('keydown',keyboard);win.addEventListener?.('pagehide',pagehide);win.addEventListener?.('message',linkMessage);
        async function invalidateProject(projectId){if(current?.source.kind==='project' && current.source.project_id===projectId){await close({restoreFocus:false,reason:'workspace-restored'});return true;}return false;}
        return {open,openProject,openSelectedFolder,openDirectFile,close,setActive,syncScope,invalidateProject,dispose};
    }
    const api={create,format};if(typeof module!=='undefined'&&module.exports)module.exports=api;root.ChatArtifactHtmlViewer=api;
})(typeof window!=='undefined'?window:globalThis);
