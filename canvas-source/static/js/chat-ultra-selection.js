(function(root,factory){
    if(typeof module==='object' && module.exports)module.exports=factory();
    else root.ChatUltraSelection=factory();
})(typeof globalThis==='object'?globalThis:this,function(){
    'use strict';
    function needsConfirmation(context,value){
        const permission=context?.permission;
        return value==='ultra' && context.effort!=='ultra' && permission?.access_mode==='full_access'
            && (permission.permission_profile_id===null || typeof permission.permission_profile_id==='string' && permission.permission_profile_id.startsWith(':'));
    }
    function create({document:doc,getContext,setFallback,notify=()=>{}}){
        const make=(tag,className,text)=>{const node=doc.createElement(tag);node.className=className;if(text!==undefined)node.textContent=text;return node;};
        const dialog=make('dialog','la-dialog la-ultra-confirm'),head=make('div','la-dialog-head'),body=make('div','la-dialog-body'),foot=make('div','la-dialog-foot');
        const title=make('h2','','要以完全访问权限使用 Ultra 吗？'),description=make('p');
        title.id='la-ultra-confirm-title';dialog.setAttribute('aria-labelledby',title.id);
        const close=make('button','la-button','×'),full=make('button','la-button la-danger','使用完全访问权限'),restricted=make('button','la-button la-primary','继续');
        close.type=full.type=restricted.type='button';close.setAttribute('aria-label','关闭');
        head.append(title,close);body.append(description);foot.append(full,restricted);dialog.append(head,body,foot);doc.body.append(dialog);
        let pending=null;
        const key=context=>JSON.stringify(context);
        function finish(accepted){
            const current=pending;pending=null;dialog.close();
            current?.resolve(accepted);
            if(current?.focus?.isConnected!==false)current?.focus?.focus?.();
        }
        function confirm(fallback){
            if(!pending || key(getContext(pending.target))!==pending.key){finish(false);return;}
            if(fallback && (pending.context.permission.fallback_mode===null || setFallback(pending.context.permission.fallback_mode)!==true)){finish(false);return;}
            finish(true);
        }
        close.addEventListener('click',()=>finish(false));
        full.addEventListener('click',()=>confirm(false));
        restricted.addEventListener('click',()=>confirm(true));
        dialog.addEventListener('click',event=>event.stopPropagation());
        dialog.addEventListener('keydown',event=>{if(event.key==='Escape')event.stopPropagation();});
        dialog.addEventListener('cancel',event=>{event.preventDefault();finish(false);});
        dialog.addEventListener('close',()=>{if(pending)finish(false);});
        function select(value,model,{switchModel=false}={}){
            const target=switchModel?model:undefined,context=getContext(target);
            if(!context || context.model!==model || context.available!==true || value!==null && !context.supported.includes(value))return false;
            if(value==='ultra' && context.effort!=='ultra' && (!context.permission || !Object.hasOwn(context.permission,'permission_profile_id'))){
                notify('权限上下文尚未确认，请重新读取后选择 Ultra。');return false;
            }
            if(!needsConfirmation(context,value))return true;
            if(pending)return false;
            restricted.disabled=context.permission.fallback_mode===null;
            description.textContent='同时启用 Ultra 和完全访问权限后，890 Agent 可进行更深入的推理，并在不询问的情况下运行命令、访问互联网和编辑电脑上的文件。'+
                (restricted.disabled?'当前没有可用的更受限权限模式。':'你可以切换到更受限的权限模式，或使用完全访问权限。');
            return new Promise(resolve=>{pending={context,target,key:key(context),resolve,focus:doc.activeElement};dialog.showModal();(restricted.disabled?close:restricted).focus();});
        }
        return {select,cancel:()=>finish(false)};
    }
    return {create,needsConfirmation};
});
