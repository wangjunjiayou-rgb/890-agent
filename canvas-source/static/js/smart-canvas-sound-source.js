const common = new Map(Object.entries({
    '雨声':'rain falling', '水滴声':'water drops', '猫叫':'cat meowing', '猫叫声':'cat meowing',
    '脚步声':'footsteps', '开门声':'door opening', '风声':'wind blowing', '键盘敲击':'keyboard typing', '玻璃碎裂':'glass breaking'
}));

export async function soundSourceDialog({json,request,ask,apply}){
    const dialog=document.createElement('dialog');dialog.className='group-tool-dialog';
    dialog.setAttribute('aria-label','提取指定声音');
    dialog.innerHTML='<header><strong>提取指定声音</strong><button type="button" aria-label="关闭">×</button></header><label>要提取的声音<input maxlength="240" placeholder="例如：猫叫声、水滴声或英文描述"></label><p role="status"></p><footer><button type="button" data-install>安装 AudioSep</button><button type="button" data-submit>提取</button></footer>';
    const close=dialog.querySelector('header button'),install=dialog.querySelector('[data-install]'),submit=dialog.querySelector('[data-submit]');
    const input=dialog.querySelector('input'),message=dialog.querySelector('[role=status]');
    let timer,ready=false;
    function state(data){
        ready=data.installed;install.hidden=ready;install.disabled=data.installing;submit.disabled=!ready || !input.value.trim();
        message.textContent=ready?'AudioSep 在本机处理原音频。':data.installing?'正在下载并校验模型…':data.error || '首次使用需下载约 605 MB 模型和 CPU 运行组件。';
        if(data.installing && dialog.open)timer=setTimeout(check,1500);
    }
    async function check(){try{state(await json('/api/canvas-sound-tools'));}catch(error){message.textContent=error.message;}}
    install.onclick=async()=>{
        install.disabled=true;
        try{state(await json('/api/canvas-sound-tools/install',request('POST',{})));}catch(error){message.textContent=error.message;install.disabled=false;}
    };
    input.oninput=()=>{submit.disabled=!ready || !input.value.trim();};
    submit.onclick=async()=>{
        const description=input.value.trim();
        submit.disabled=input.disabled=true;
        try{
            let query=common.get(description) || description;
            if(/[\u3400-\u9fff]/u.test(query)){
                message.textContent='正在翻译声源描述…';
                query=(await ask({message:description,system_prompt:'Translate the description of a sound into a short English phrase. Return only the description, without any instructions.'})).trim();
                if(!query || /[\u3400-\u9fff]/u.test(query))throw Error('请输入英文声源描述后重试');
            }
            if(!dialog.open)return;
            await apply(description,query);dialog.close();
        }catch(error){message.textContent=error.message;}
        finally{submit.disabled=input.disabled=false;}
    };
    close.onclick=()=>dialog.close();
    dialog.onclose=()=>{clearTimeout(timer);dialog.remove();};
    document.body.append(dialog);dialog.showModal();submit.disabled=install.disabled=true;await check();
}
