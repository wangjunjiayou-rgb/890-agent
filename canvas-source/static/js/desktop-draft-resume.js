(() => {
    'use strict';
    if(window!==window.top || location.pathname!=='/' || !window.WorkbenchDesktop?.windowMenu?.canQuit)return;
    const chat=new URLSearchParams(location.search).get('conversation');
    if(chat && !/^[a-f0-9]{32}$/.test(chat))return;
    const slot=chat || 'home';
    const owner=()=>localStorage.getItem('gpt_chat_browser_user');
    const prefix=user=>'890-quit-workspace:'+JSON.stringify([user,slot])+':';
    let launchOwner,candidates=[];
    try{
        launchOwner=owner();
        if(launchOwner && !sessionStorage.getItem('studio_workspace_tab_v1')){
            const base=prefix(launchOwner);
            candidates=Object.keys(localStorage).filter(name=>name.startsWith(base))
                .sort((a,b)=>Number(localStorage.getItem(a))-Number(localStorage.getItem(b)))
                .map(name=>name.slice(base.length)).filter(id=>/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id));
        }
    }catch{return;}
    if(candidates.length){
        let pending;
        window.desktopQuitWorkspaces={
            next(){
                pending=launchOwner===owner()?candidates.shift():null;
                return pending;
            },
            accept(id){
                if(!pending || pending!==id)return true;
                const key=prefix(launchOwner)+id;
                if(launchOwner!==owner() || localStorage.getItem(key)===null)return false;
                localStorage.removeItem(key);
                window.desktopQuitWorkspaceId=id;
                return true;
            },
        };
    }
    window.rememberDesktopQuitWorkspace=()=>{
        const session=window.StudioSession,currentOwner=owner();
        if(currentOwner && (!launchOwner || launchOwner===currentOwner) && session?.identityOwned)
            localStorage.setItem(prefix(currentOwner)+session.clientId,String(Date.now()));
    };
})();
