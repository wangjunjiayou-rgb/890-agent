(function(root) {
    'use strict';
    const EVENT='workbench-open-targets-change';
    const icons={vscode:'vscode.png',vscodeInsiders:'vscode-insiders.png',visualStudio:'vscode.png',cursor:'cursor.png',sublimeText:'sublime-text.png',zed:'zed.png',antigravity:'antigravity.png',githubDesktop:'vscode.png',systemDefault:'file-explorer.png',fileManager:'file-explorer.png',terminal:'microsoft-terminal.png',gitBash:'vscode.png',cmder:'cmder.png',wsl:'terminal.png',androidStudio:'android-studio.png',intellij:'intellij.png',rider:'rider.png',pycharm:'pycharm.png',webstorm:'webstorm.svg',phpstorm:'phpstorm.png'};
    function iconData(value) {
        if(typeof value!=='string' || value.length>87406 || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value))return null;
        try {
            const bytes=root.atob(value.slice(22)),number=i=>(bytes.charCodeAt(i)*16777216+bytes.charCodeAt(i+1)*65536+bytes.charCodeAt(i+2)*256+bytes.charCodeAt(i+3));
            if(root.btoa(bytes)!==value.slice(22) || bytes.length>65536 || bytes.slice(0,8)!=='\x89PNG\r\n\x1a\n' || number(8)!==13 || bytes.slice(12,16)!=='IHDR' || number(16)<1 || number(16)>256 || number(20)<1 || number(20)>256 || bytes.charCodeAt(24)!==8 || bytes.charCodeAt(25)!==6 || bytes.charCodeAt(26)!==0 || bytes.charCodeAt(27)!==0 || bytes.charCodeAt(28)!==0)return null;
            let offset=8,idat=false;while(offset+12<=bytes.length){const length=number(offset),kind=bytes.slice(offset+4,offset+8);if(length>65536 || offset+length+12>bytes.length || !['IHDR','IDAT','IEND'].includes(kind) || kind==='IHDR' && offset!==8)return null;if(kind==='IDAT')idat=true;if(kind==='IEND')return length===0 && offset+12===bytes.length && idat?value:null;offset+=length+12;}
        }catch(_){}return null;
    }
    const customId=id=>typeof id==='string' && /^custom:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id);
    function selection(target){
        if(typeof target?.id!=='string' || !target.id)throw new Error('打开目标无效，请重新读取应用列表。');
        if(!target.id.startsWith('custom:'))return {target_id:target.id};
        if(!customId(target.id) || typeof target.target_revision!=='string' || !/^[a-f0-9]{64}$/.test(target.target_revision))throw new Error('自定义应用配置已变化，请重新读取应用列表。');
        return {target_id:target.id,target_revision:target.target_revision};
    }
    function image(document,target,className='open-target-icon') {
        const fallback=(Object.hasOwn(icons,target?.id)?icons[target.id]:null) || (customId(target?.id)?'vscode.png':null);if(!fallback)return null;
        const node=document.createElement('img'),url='/static/images/open-targets/'+fallback,data=iconData(target.icon_data);node.className=className;node.alt='';node.draggable=false;node.setAttribute('aria-hidden','true');
        node.onerror=()=>{node.onerror=null;node.onload=null;node.src=url;};node.onload=()=>{if(node.naturalWidth>256 || node.naturalHeight>256)node.onerror?.();};node.src=data || url;return node;
    }
    function primary(value){return value.targets.find(target=>target.id===value.preferred_target) || value.targets[0] || null;}
    function validate(value) {
        if(!value || !Array.isArray(value.targets) || value.targets.some(target=>!target || typeof target.id!=='string' || !target.id || typeof target.label!=='string' || !target.label) || !Number.isSafeInteger(value.revision) || value.revision<0)throw new Error('默认应用列表未能确认，请重新打开设置。');
        for(const target of value.targets)selection(target);return value;
    }
    function announce(win,owner) {
        const visited=new Set();function send(view){try{if(visited.has(view) || view.location.origin!==win.location.origin)return;visited.add(view);view.dispatchEvent(new view.CustomEvent(EVENT,{detail:{owner}}));for(let i=0;i<view.frames.length;i++)send(view.frames[i]);}catch(_){}}
        try{send(win.top || win);}catch(_){send(win);}
    }
    function subscribe(win,getOwner,callback) {const changed=event=>{if(event.detail?.owner===getOwner())callback();};win.addEventListener(EVENT,changed);return ()=>win.removeEventListener(EVENT,changed);}
    function createPreference({document:doc=root.document,getContext,isCurrent=()=>true,notify=()=>{}}) {
        const win=doc.defaultView || root,ui=(zh,en)=>win.StudioI18n?.lang?.()==='en'?en:zh,wrap=doc.createElement('div'),trigger=doc.createElement('button');wrap.className='agent-open-target';trigger.className='agent-settings-button';trigger.type='button';trigger.setAttribute('aria-label',ui('默认文件打开应用','Default open target'));trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');wrap.append(trigger);
        let stopped=false,sequence=0,result=null,menu=null,saving=false,controller=null,captured=null,invalidatedWhileSaving=false,broadcasting=false;
        const current=()=>!stopped && isCurrent() && captured && getContext()?.owner===captured.owner && getContext()?.api===captured.api;
        const close=(focus=false)=>{if(menu?.hidePopover)try{menu.hidePopover();}catch(_){}menu?.remove();menu=null;trigger.setAttribute('aria-expanded','false');if(focus && current())trigger.focus();};
        function paint(){trigger.replaceChildren();const chosen=result && primary(result),text=doc.createElement('span');text.textContent=chosen?.label || ui('未找到可用应用','No targets found');if(chosen){const icon=image(doc,chosen);if(icon)trigger.append(icon);}trigger.append(text);trigger.disabled=saving || !chosen;}
        async function load(){close();controller?.abort();controller=new win.AbortController();const ticket=++sequence;captured=getContext();result=null;paint();if(!captured?.api || !current())return;try{const data=validate(await captured.api.call('/open-targets',{signal:controller.signal}));if(ticket===sequence && current()){result=data;paint();}}catch(error){if(ticket===sequence && current() && error.name!=='AbortError')notify(error.message,true);}}
        async function choose(target){
            if(saving || !current() || !result?.targets.includes(target))return;
            const ticket=sequence,scope=captured;saving=true;close(true);paint();
            try{const data=validate(await scope.api.call('/open-target-preference',{method:'PUT',refreshToken:false,body:selection(target)}));if(ticket===sequence && current()){result=data;notify(ui('已保存','Saved'));}}
            catch(error){if(ticket===sequence && current()){result=null;notify(error.message || ui('保存结果未确认，正在重新读取默认应用。','Couldn’t confirm the change. Reloading the default app.'),true);try{const data=validate(await scope.api.call('/open-targets'));if(ticket===sequence && current())result=data;}catch(_){}}}
            finally{broadcasting=true;announce(win,scope.owner);broadcasting=false;saving=false;if(ticket===sequence && current()){if(invalidatedWhileSaving){invalidatedWhileSaving=false;await load();}else paint();}}
        }
        function open(){if(trigger.disabled || !current())return;if(menu){close();return;}menu=doc.createElement('div');menu.className='agent-open-target-menu';menu.setAttribute('role','menu');menu.setAttribute('aria-label',ui('默认文件打开应用','Default open target'));const selected=primary(result),rows=[];for(const target of result.targets){const row=doc.createElement('button');row.type='button';row.className='agent-open-target-option';row.setAttribute('role','menuitemradio');row.setAttribute('aria-checked',String(target===selected));const icon=image(doc,target),text=doc.createElement('span');text.textContent=target.label;if(icon)row.append(icon);row.append(text);row.addEventListener('click',()=>choose(target));menu.append(row);rows.push(row);}menu.setAttribute('popover','manual');wrap.append(menu);if(menu.showPopover)menu.showPopover();positionMenu();trigger.setAttribute('aria-expanded','true');menu.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close(true);return;}if(event.key==='Tab'){close();return;}const at=rows.indexOf(doc.activeElement),next=event.key==='Home'?0:event.key==='End'?rows.length-1:event.key==='ArrowDown'?(at+1)%rows.length:event.key==='ArrowUp'?(at-1+rows.length)%rows.length:null;if(next!==null){event.preventDefault();rows[next].focus();}});rows[result.targets.indexOf(selected)]?.focus();}
        function positionMenu(){if(!menu)return;const rect=trigger.getBoundingClientRect(),bounds=menu.getBoundingClientRect();menu.style.left=Math.max(8,Math.min(rect.right-bounds.width,win.innerWidth-bounds.width-8))+'px';menu.style.top=Math.max(8,rect.bottom+bounds.height+4<=win.innerHeight-8?rect.bottom+4:rect.top-bounds.height-4)+'px';}
        win.addEventListener('resize',positionMenu);doc.addEventListener('scroll',positionMenu,true);
        trigger.addEventListener('click',open);trigger.addEventListener('keydown',event=>{if(event.key==='ArrowDown'){event.preventDefault();open();}});const outside=event=>{if(menu && !wrap.contains(event.target))close();};doc.addEventListener('pointerdown',outside);
        const unsubscribe=subscribe(win,()=>getContext()?.owner,()=>{if(!current() || broadcasting)return;if(saving)invalidatedWhileSaving=true;else load();});
        function dispose(){if(stopped)return;stopped=true;sequence++;controller?.abort();close();unsubscribe();doc.removeEventListener('pointerdown',outside);win.removeEventListener('resize',positionMenu);doc.removeEventListener('scroll',positionMenu,true);}
        return {element:wrap,load,dispose};
    }
    const api={icons,customId,selection,iconData,image,primary,validate,announce,subscribe,createPreference};if(typeof module==='object' && module.exports)module.exports=api;else root.ChatOpenTargets=api;
})(typeof window!=='undefined'?window:globalThis);
