(function(root) {
    'use strict';
    function create({host,context,draftKey,policy,attach,changed,pendingChanged,notify,document:doc=root.document}) {
        let revision=0,active=null,pendingKey=null,confirmed=false;
        const identity=()=>JSON.stringify([context(),draftKey()]);
        function current(key) {return identity()===key;}
        function state() {
            return active && current(active.key) ? {visible:true,enabled:!pendingKey && Boolean(active.target),iconSmallDataURL:active.target?.iconSmallDataURL,
                label:active.target ? '附加 '+active.target.name : '附加应用快照'} : {visible:false,enabled:false,label:'附加应用快照'};
        }
        async function prepare() {
            const bridge=host(),scope=context(),sequence=++revision,key=identity();
            active=null;changed();
            if(!scope || !bridge || pendingKey)return;
            try {
                if(!(await policy(scope)) || sequence!==revision || !current(key))return;
                active={key,target:null};changed();
                const result=await bridge.getAppshotTarget(scope);
                if(sequence!==revision || !current(key))return;
                active.target=result?.name && result?.token ? result : null;changed();
            } catch(_) {if(sequence===revision){active=null;changed();}}
        }
        function accepted() {
            try{return confirmed || root.localStorage.getItem('chat.appshot-intro.accepted')==='1';}catch(_){return confirmed;}
        }
        const dialog=doc.createElement('dialog');dialog.className='chat-appshot-intro';dialog.dataset.appshotFirstUse='';
        const title=doc.createElement('h3');title.id='chat-appshot-intro-title';title.textContent='启用应用快照';
        dialog.setAttribute('aria-labelledby',title.id);
        const desc=doc.createElement('p');desc.textContent='应用快照会把选中窗口的图片和可读取的界面文字添加到消息草稿中。你可以在发送前预览或移除。';
        const cancel=doc.createElement('button');cancel.type='button';cancel.textContent='取消';cancel.autofocus=true;
        const confirm=doc.createElement('button');confirm.type='button';confirm.dataset.appshotConfirm='';confirm.textContent='启用应用快照';
        const actions=doc.createElement('div');actions.append(cancel,confirm);dialog.append(title,desc,actions);doc.body.append(dialog);
        cancel.onclick=()=>dialog.close();
        confirm.onclick=()=>{
            dialog.close();
            if(!state().enabled)return;
            confirmed=true;try{root.localStorage.setItem('chat.appshot-intro.accepted','1');}catch(_){}
            capture();
        };
        async function capture() {
            if(!state().enabled)return;
            const {key,target}=active,bridge=host();
            if(!bridge)return;
            pendingKey=key;active=null;++revision;
            try {
                const pending=bridge.captureAppshot(target.token);
                changed();pendingChanged();
                const shot=await pending;
                if(!shot || !current(key))return;
                const bytes=shot.bytes;
                if(!ArrayBuffer.isView(bytes) || bytes.BYTES_PER_ELEMENT!==1 || !bytes.byteLength ||
                    typeof shot.imageName!=='string' || !/^[^\\/]+\.png$/i.test(shot.imageName))throw new Error();
                const metadata={appName:shot.name,windowTitle:shot.windowTitle,imageName:shot.imageName,
                    ...(shot.accessibilityText?{accessibilityText:shot.accessibilityText}:{})};
                await attach(new File([bytes],shot.imageName,{type:'image/png'}),metadata,()=>current(key));
            } catch(_) {if(current(key))notify('无法附加应用快照，请重新选择窗口。');}
            finally {pendingKey=null;changed();pendingChanged();}
        }
        function invoke() {
            if(!state().enabled)return;
            if(accepted())return capture();
            if(!dialog.open)dialog.showModal();
        }
        return {prepare,state,invoke,get pending(){return Boolean(pendingKey && current(pendingKey));}};
    }
    const api={create};root.ChatComposerAppshot=api;
    if(typeof module!=='undefined' && module.exports)module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
