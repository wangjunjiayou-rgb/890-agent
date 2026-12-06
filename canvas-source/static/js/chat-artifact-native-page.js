(function(root) {
    'use strict';
    const ZOOM_STEPS=[25,33,50,67,75,80,90,100,110,125,150,175,200,250,300,400,500];
    function stepZoom(value,direction) {return direction>0?(ZOOM_STEPS.find(item=>item>value) || 500):([...ZOOM_STEPS].reverse().find(item=>item<value) || 25);}
    function hostFor(doc) {
        try {
            const win=doc.defaultView,host=win.top || win.parent || win;
            if(host.location.origin!==win.location.origin || host.WorkbenchDesktop?.kind!=='electron' || host.WorkbenchDesktop.version!==1)return null;
            return host;
        } catch(_){return null;}
    }
    function documentUrl(session) {
        if(!session || session.state!=='open' || !session.id || !session.generation || !session.document_url)return null;
        try {
            const url=new URL(session.document_url),origin=new URL(session.document_origin);
            const shell=new URL(session.origin);
            if(!/^[a-f0-9]{48}$/.test(session.generation) || url.hostname!==session.generation+'.doc.890-preview.localhost' || url.protocol!=='http:' || !url.port || url.port==='890' || url.port!==shell.port || shell.hostname!==session.generation+'.shell.890-preview.localhost' || url.username || url.password || url.origin!==origin.origin || session.document_origin!==origin.origin || url.search || url.hash || !url.pathname || url.pathname==='/')return null;
            return url.href;
        }catch(_){return null;}
    }
    function create({document:doc=root.document,container,session,isCurrent=()=>true,onState=()=>{},onError=()=>{},onCommand=()=>{},onFocus=()=>{},onFollowLink=()=>{}}) {
        const host=hostFor(doc),url=documentUrl(session);if(!host || !url)return null;
        if(session.source?.kind==='direct-file' && (typeof host.WorkbenchDesktop.registerPreviewLinks!=='function' || typeof host.WorkbenchDesktop.onPreviewLink!=='function'))return null;
        const topDoc=host.document,view=topDoc.createElement('webview');
        // Electron registers this element only in the main frame. Never adopt it into the chat iframe.
        if(['getZoomFactor','setZoomFactor','getWebContentsId','canGoBack','canGoForward','goBack','goForward','reload','getTitle','getURL'].some(name=>typeof view[name]!=='function'))return null;
        const layer=topDoc.createElement('div'),overlay=topDoc.createElement('div');
        layer.className='artifact-native-layer';overlay.className='artifact-native-overlay';
        Object.assign(layer.style,{position:'fixed',overflow:'hidden',zIndex:'761',display:'none'});
        Object.assign(view.style,{position:'absolute',width:'100%',height:'100%'});
        Object.assign(overlay.style,{position:'absolute',inset:'0',pointerEvents:'none'});
        layer.append(view,overlay);topDoc.body.append(layer);
        let active=true,stopped=false,settled=false,guestId=null,readyState=false,unsubscribe=null,unsubscribeLink=null,frameId=null,findSequence=0,pendingFind=null,pageSequence=0;
        const capabilities={find:typeof view.findInPage==='function' && typeof view.stopFindInPage==='function',print:typeof view.print==='function',navigate:typeof view.loadURL==='function'};
        const emptyFind=()=>({open:false,query:'',matches:0,activeMatchOrdinal:0,pending:false,error:null});
        let state={ready:false,loading:true,zoomPercent:100,canGoBack:false,canGoForward:false,title:'',url,guestId:null,capabilities,find:emptyFind(),printing:false,printError:null};
        let resolveReady;const ready=new Promise(resolve=>{resolveReady=resolve;});
        const listeners=[],windows=[],observed=[];
        function alive(){return !stopped && isCurrent() && container.isConnected;}
        function listen(target,type,fn,options){target.addEventListener(type,fn,options);listeners.push(()=>target.removeEventListener(type,fn,options));}
        function snapshot(){return {...state,ready:readyState && !stopped,capabilities:{...capabilities},find:{...state.find}};}
        function publish(){if(active && alive())onState(snapshot());}
        function finish(value){if(!settled){settled=true;resolveReady(value);}}
        function update() {
            if(!alive()){dispose();return false;}
            if(!readyState)return false;
            try {
                const factor=view.getZoomFactor();if(!Number.isFinite(factor) || factor<=0)throw new Error('页面缩放状态不可用。');
                const currentUrl=view.getURL();if(state.url!==currentUrl)resetPageActions();
                state={...state,ready:true,zoomPercent:Math.round(factor*10000)/100,canGoBack:view.canGoBack(),canGoForward:view.canGoForward(),title:view.getTitle(),url:currentUrl,guestId};publish();return true;
            }catch(error){fail(error);return false;}
        }
        function fail(error) {
            if(!alive())return;resetPageActions();readyState=false;state={...state,ready:false,loading:false};publish();onError(error);dispose();
        }
        function position() {
            frameId=null;if(!alive()){dispose();return;}if(!active){layer.style.display='none';return;}
            const rect=container.getBoundingClientRect();let x=rect.left,y=rect.top,width=rect.width,height=rect.height;
            let clip={left:0,top:0,right:doc.defaultView.innerWidth,bottom:doc.defaultView.innerHeight},win=doc.defaultView;
            let visible=!doc.hidden && width>0 && height>0 && container.getClientRects().length>0;
            while(win!==host) {
                const frame=win.frameElement;if(!frame || !frame.isConnected){dispose();return;}
                const r=frame.getBoundingClientRect(),scaleX=r.width/frame.offsetWidth || 1,scaleY=r.height/frame.offsetHeight || 1;
                x=r.left+(frame.clientLeft+x)*scaleX;y=r.top+(frame.clientTop+y)*scaleY;width*=scaleX;height*=scaleY;
                clip={left:r.left+(frame.clientLeft+clip.left)*scaleX,top:r.top+(frame.clientTop+clip.top)*scaleY,right:r.left+(frame.clientLeft+clip.right)*scaleX,bottom:r.top+(frame.clientTop+clip.bottom)*scaleY};
                win=win.parent;clip.left=Math.max(0,clip.left);clip.top=Math.max(0,clip.top);clip.right=Math.min(win.innerWidth,clip.right);clip.bottom=Math.min(win.innerHeight,clip.bottom);
                visible=visible && frame.getClientRects().length>0 && !win.document.hidden;
            }
            const left=Math.max(x,clip.left),top=Math.max(y,clip.top),right=Math.min(x+width,clip.right),bottom=Math.min(y+height,clip.bottom);
            const pageVisible=visible;
            // A child-frame modal cannot paint over a top-frame guest. Suspend the guest surface while an app popup owns that space.
            for(const window of windows)for(const popup of window.document.querySelectorAll('dialog[open],[role="dialog"],[role="menu"],[popover]'))if(!overlay.contains(popup) && !popup.hidden && popup.getClientRects().length>0)visible=false;
            layer.style.display=visible && right>left && bottom>top?'block':'none';
            if(!pageVisible && state.find.open)closeFind(false);
            Object.assign(layer.style,{left:left+'px',top:top+'px',width:Math.max(0,right-left)+'px',height:Math.max(0,bottom-top)+'px'});
            Object.assign(view.style,{left:x-left+'px',top:y-top+'px',width:width+'px',height:height+'px'});
            const computed=doc.defaultView.getComputedStyle?.(container);
            if(computed){for(const name of ['--chat-text','--chat-muted','--chat-faint','--chat-panel','--chat-line','--chat-soft','--chat-focus-ring','--chat-shadow','--artifact-html-find-surface'])layer.style.setProperty(name,computed.getPropertyValue(name));layer.style.fontFamily=computed.fontFamily;layer.style.fontSize=computed.fontSize;}
        }
        function queuePosition(){if(frameId===null && !stopped)frameId=host.requestAnimationFrame(position);}
        const resize=host.ResizeObserver?new host.ResizeObserver(queuePosition):null;
        const mutations=host.MutationObserver?new host.MutationObserver(records=>{if(records.some(record=>!layer.contains(record.target)))queuePosition();}):null;
        let win=doc.defaultView;
        while(true){windows.push(win);listen(win,'resize',queuePosition);listen(win,'scroll',queuePosition,true);listen(win,'pagehide',()=>dispose());listen(win.document,'visibilitychange',queuePosition);listen(win.document,'toggle',queuePosition,true);if(win===host)break;const frame=win.frameElement;if(!frame)break;observed.push(frame);win=win.parent;}
        observed.push(container);for(const node of observed)resize?.observe(node);
        for(const window of windows){mutations?.observe(window.document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['class','style','hidden','open','popover','aria-expanded']});if(window.document.documentElement)mutations?.observe(window.document.documentElement,{attributes:true});}
        // Only the known app stylesheet is copied; no authored resources or HTML enter the app document.
        let sheet=null;
        if(topDoc!==doc){const source=doc.querySelector('link[href*="/static/css/chat-artifact-html-viewer.css"]');if(source){const href=new URL(source.href,doc.defaultView.location.href);if(href.origin===host.location.origin){sheet=topDoc.createElement('link');sheet.rel='stylesheet';sheet.href=href.href;topDoc.head.append(sheet);}}}
        listen(view,'dom-ready',()=>{if(!alive())return;try{guestId=view.getWebContentsId();if(!Number.isInteger(guestId) || guestId<=0)throw new Error('原生页面身份无效。');readyState=true;if(update()){host.clearTimeout(timeout);finish(true);if(session.source?.kind==='direct-file' && typeof host.WorkbenchDesktop.registerPreviewLinks==='function')host.WorkbenchDesktop.registerPreviewLinks({guestId,session_id:session.id,generation:session.generation,hrefs:Object.keys(session.render_links || {})}).then(ok=>{if(!ok && alive())onError(new Error('原生 HTML 链接注册失败。'));}).catch(error=>{if(alive())onError(error);});}}catch(error){fail(error);}});
        listen(view,'did-start-loading',()=>{if(alive()){resetPageActions();state.loading=true;publish();}});
        listen(view,'did-stop-loading',()=>{if(alive()){state.loading=false;update();}});
        for(const type of ['did-navigate','did-navigate-in-page','page-title-updated'])listen(view,type,()=>update());
        listen(view,'did-fail-load',event=>{if(event.isMainFrame!==false && event.errorCode!==-3)fail(new Error(event.errorDescription || '原生页面加载失败。'));});
        listen(view,'render-process-gone',()=>fail(new Error('原生页面进程已退出，请重新加载。')));
        listen(view,'focus',()=>{if(active && alive() && readyState)onFocus();});
        listen(view,'found-in-page',event=>{
            const result=event.result,request=pendingFind;
            if(!alive() || !readyState || !state.find.open || !request || request.sequence!==findSequence || result?.requestId!==request.id || !Number.isSafeInteger(result.matches) || result.matches<0 || !Number.isSafeInteger(result.activeMatchOrdinal) || result.activeMatchOrdinal<0)return;
            state.find={...state.find,matches:result.matches,activeMatchOrdinal:result.activeMatchOrdinal,pending:result.finalUpdate!==true,error:null};
            if(result.finalUpdate===true)pendingFind=null;publish();
        });
        if(typeof host.WorkbenchDesktop.onPageCommand==='function')unsubscribe=host.WorkbenchDesktop.onPageCommand(event=>{if(alive() && readyState && layer.style.display!=='none' && event?.guestId===guestId && ['zoom-in','zoom-out','reset-zoom','find-open','find-next','find-previous'].includes(event.command))onCommand(event.command);});
        if(typeof host.WorkbenchDesktop.onPreviewLink==='function')unsubscribeLink=host.WorkbenchDesktop.onPreviewLink(event=>{if(alive() && readyState && layer.style.display!=='none' && event?.guestId===guestId && event.session_id===session.id && event.generation===session.generation && Object.hasOwn(session.render_links || {},event.href))onFollowLink(event.href);});
        const timeout=host.setTimeout(()=>fail(new Error('原生页面未就绪，请重新加载。')),15000);
        view.setAttribute('src',url);position();
        function setZoom(percent) {
            if(!alive() || !readyState || !Number.isFinite(percent))return false;
            try{view.setZoomFactor(Math.max(25,Math.min(500,percent))/100);return update();}catch(error){onError(error);return false;}
        }
        function navigate(direction) {
            if(!alive() || !readyState)return false;
            try{if(direction==='back' && view.canGoBack()){resetPageActions();view.goBack();}else if(direction==='forward' && view.canGoForward()){resetPageActions();view.goForward();}else return false;update();return true;}catch(error){onError(error);return false;}
        }
        function reload(){if(!alive() || !readyState)return false;try{resetPageActions();view.reload();return true;}catch(error){onError(error);return false;}}
        async function navigateTo(value) {
            if(!alive() || !readyState || !capabilities.navigate)return false;
            try {
                const target=new URL(value);
                if(target.origin!==session.document_origin || target.protocol!=='http:' || target.username || target.password)return false;
                resetPageActions();await view.loadURL(target.href);return alive();
            }catch(_){return false;}
        }
        function focus(){if(active && alive() && readyState)view.focus();}
        function openFind(){if(!alive() || !readyState || !capabilities.find)return false;state.find={...state.find,open:true};publish();return true;}
        function stopFind(){pendingFind=null;findSequence++;if(readyState && capabilities.find)try{view.stopFindInPage('clearSelection');}catch(_){} }
        function closeFind(restoreFocus=true){const wasOpen=state.find.open;stopFind();state.find=emptyFind();if(wasOpen)publish();if(wasOpen && restoreFocus)focus();return wasOpen;}
        function resetPageActions(){pageSequence++;closeFind(false);state.printing=false;state.printError=null;}
        function search(query,options) {
            if(!alive() || !readyState || !capabilities.find || !state.find.open || typeof query!=='string')return false;
            if(!options && query===state.find.query)return true;
            const sequence=++findSequence;pendingFind=null;state.find={...state.find,query,...(options?{}:{matches:0,activeMatchOrdinal:0}),pending:query!=='',error:null};
            try {
                if(query===''){view.stopFindInPage('clearSelection');publish();return true;}
                // Electron's webview method is synchronous; the integer identifies later found-in-page events.
                const id=options?view.findInPage(query,options):view.findInPage(query);
                if(!Number.isSafeInteger(id) || id<=0)throw new Error('无法在此页面中查找。');
                pendingFind={id,sequence};publish();return true;
            }catch(_){state.find={...state.find,pending:false,error:'无法在此页面中查找。'};publish();return false;}
        }
        function setFindQuery(query){return search(query);}
        function moveFind(forward=true){if(!state.find.open || !state.find.query)return false;return search(state.find.query,{findNext:false,forward:forward!==false});}
        async function print() {
            if(!alive() || !readyState || !capabilities.print || state.printing)return false;
            const sequence=pageSequence;state.printing=true;state.printError=null;publish();
            try{await view.print();return alive() && readyState && sequence===pageSequence;}
            catch(_){if(alive() && sequence===pageSequence)state.printError='无法提交页面打印请求。';return false;}
            finally{if(alive() && sequence===pageSequence){state.printing=false;publish();}}
        }
        function setActive(value){active=value!==false;if(!active){layer.style.display='none';closeFind(false);}else{queuePosition();update();}}
        function dispose(){if(stopped)return;stopFind();pageSequence++;stopped=true;readyState=false;host.clearTimeout(timeout);if(frameId!==null)host.cancelAnimationFrame(frameId);resize?.disconnect();mutations?.disconnect();for(const remove of listeners)remove();unsubscribe?.();unsubscribeLink?.();view.remove();layer.remove();sheet?.remove();finish(false);}
        return {ready,overlay,snapshot,setActive,setZoom,navigate,navigateTo,reload,focus,openFind,setFindQuery,moveFind,closeFind,print,dispose};
    }
    const api={create,hostFor,documentUrl,stepZoom,ZOOM_STEPS};if(typeof module!=='undefined'&&module.exports)module.exports=api;root.ChatArtifactNativePage=api;
})(typeof window!=='undefined'?window:globalThis);
