// Results belong to the source prompt. A second click opens the finished draft.
const drafts=new WeakMap();

export function videoPromptOptimizer(n,{button,element,ask,apply,notify,icons,input,references}){
    const trigger=button('',activate,'wand-sparkles','optimize-prompt');
    trigger.dataset.optimizeNode=n.id;
    trigger.title='提示词优化';trigger.setAttribute('aria-label',trigger.title);
    function paint(){
        const draft=drafts.get(n),valid=draft?.source===(n.prompt || '');
        const controls=new Set([trigger,...document.querySelectorAll('[data-optimize-node="'+CSS.escape(n.id)+'"]')]);
        for(const control of controls){
            control.disabled=Boolean(n.job || valid && draft.busy);
            control.setAttribute('aria-busy',String(Boolean(valid && draft.busy)));
            control.classList.toggle('has-result',Boolean(valid && draft.unread));
        }
    }
    async function generate(draft){
        draft.busy=true;paint();
        try{
            const result=await ask({message:draft.source,system_prompt:'优化用户的视频生成提示词。忠实保留原意、数量、时长、镜头顺序、指定对白和屏幕文字。原样保留每个 {{Node ID}}、@素材名、@标记及【运镜：名称】。让动作与运镜更明确。仅返回原语言的优化提示词。'});
            if(!result)throw Error('未获取到优化后的提示词');
            if(drafts.get(n)!==draft || n.prompt!==draft.source)return false;
            const tokens=text=>text.match(/\{\{Node [^\s{}]+\}\}|@(?:标记|图片|视频|音频)\s*\d+|【运镜：[^】\n]+】/g) || [];
            if(JSON.stringify(tokens(result))!==JSON.stringify(tokens(draft.source)) ||
                references.some(ref=>draft.source.split('@'+ref.title).length!==result.split('@'+ref.title).length))
                throw Error('优化结果改变了素材引用，请重新生成');
            draft.text=result;return true;
        }finally{draft.busy=false;paint();}
    }
    async function activate(){
        const source=n.prompt || '';if(!source.trim()){notify('提示词为空，请输入内容后点击');return;}
        let draft=drafts.get(n);
        if(draft?.source===source){
            if(draft.busy)return;
            if(draft.text){draft.unread=false;paint();openResult(draft);return;}
        }
        draft={source,text:'',unread:false,busy:false};drafts.set(n,draft);
        if(await generate(draft)){draft.unread=true;paint();notify('提示词已经生成，可以再次点击提示词优化按钮查看');}
    }
    function openResult(draft){
        const dialog=element('dialog','video-optimized-result'),head=element('header'),foot=element('footer'),body=element('div','optimized-text');
        dialog.setAttribute('aria-label','优化后的提示词');body.setAttribute('role','status');
        const readable=()=>draft.text.replace(/\{\{Node ([^\s{}]+)\}\}/g,(_,id)=>'@'+(references.find(ref=>ref.id===id)?.title || '已移除素材'));
        const copy=button('',async()=>{await navigator.clipboard.writeText(readable());notify('已复制');},'copy');
        copy.title='复制优化后的提示词';copy.setAttribute('aria-label',copy.title);
        const close=button('',()=>dialog.close(),'x');close.title='关闭';close.setAttribute('aria-label','关闭');
        const again=button('重新生成',async()=>{
            if(draft.busy)return;
            const run=generate(draft);refresh();
            try{await run;}finally{refresh();}
        },'rotate-ccw');
        const fill=button('填充到输入框内',()=>{
            if(n.prompt!==draft.source)throw Error('提示词已变更，请重新优化');
            apply(draft.text);drafts.delete(n);paint();dialog.close();
        });
        fill.title='填充即覆盖原输入框内容';
        function refresh(){
            body.textContent=draft.busy?'提示词生成中……':readable();
            fill.disabled=copy.disabled=draft.busy || !draft.text;again.disabled=draft.busy;
        }
        head.append(element('h2','','优化后的提示词'),copy,close);foot.append(again,fill);
        dialog.append(head,body,foot);document.body.append(dialog);refresh();icons();dialog.showModal();
        dialog.addEventListener('close',()=>dialog.remove(),{once:true});
        dialog.addEventListener('click',e=>{if(e.target===dialog){
            const r=dialog.getBoundingClientRect();
            if(e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom)dialog.close();
        }});
    }
    input.addEventListener('input',paint);paint();return trigger;
}
