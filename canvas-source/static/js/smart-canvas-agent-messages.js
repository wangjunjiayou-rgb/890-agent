export function canvasAgentMessages({log,jump,title,element,button,copyText,notify}){
    let conversation='',following=true,readingTop=0,turnCopy;
    function updateJump(){
        const hidden=following || !log.clientHeight;
        jump.setAttribute('aria-hidden',String(hidden));
        jump.tabIndex=hidden?-1:0;
    }
    function follow(){
        if(log.clientHeight)log.scrollTop=following?log.scrollHeight:readingTop;
        updateJump();
    }
    log.addEventListener('scroll',()=>{
        if(!log.clientHeight)return;
        readingTop=log.scrollTop;
        following=log.scrollHeight-log.clientHeight-readingTop<=30;
        updateJump();
    });
    new ResizeObserver(follow).observe(log);
    jump.onclick=()=>{following=true;follow();log.focus({preventScroll:true});};

    function append(text,role){
        const row=element('p',role==='user'?'request-line':'',text);
        if(role==='user'){
            turnCopy=null;
            if(!log.querySelector('.request-line'))title.textContent=text;
        }
        log.append(row);
        if(role==='assistant' && text.trim()){
            if(!turnCopy){
                const parts=[];
                const action=button('',async()=>{
                    try{await copyText(parts.join('\n\n'));notify('已复制');}
                    catch{notify('复制失败，请选中文字复制');}
                },'copy','agent-copy-answer');
                action.title='复制';action.setAttribute('aria-label','复制');
                turnCopy={parts,action};
            }
            turnCopy.parts.push(text.trim());log.append(turnCopy.action);
        }
        return row;
    }
    function history(id,messages){
        if(log.clientHeight)readingTop=log.scrollTop;
        if(id!==conversation)following=true;
        conversation=id;turnCopy=null;log.replaceChildren();title.textContent='新对话';
        for(const message of messages){
            const text=message.text || message.content;
            if(typeof text==='string' && text){
                const pending=message.status && message.status!=='completed';
                append(text,pending && message.role==='assistant'?'status':message.role);
            }
        }
        follow();
    }
    function line(text,role){const row=append(text,role);follow();return row;}
    return {line,history};
}
