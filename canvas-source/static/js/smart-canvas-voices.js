import {toolDialog,acceptTool} from './smart-canvas-model-tools.js';
import {chooseAudioPreview} from './smart-canvas-music-style.js';
import {mediaInstallControl} from './smart-canvas-timeline.js';

const standard={alloy:'Alloy',nova:'Nova',onyx:'Onyx'};
let catalog={available:false,voices:[]};
export const voiceChoices=()=>({...standard,...Object.fromEntries(catalog.voices.map(v=>[v.id,v.name]))});
export const voiceSampleUrl=id=>Object.hasOwn(standard,id)?'/static/audio/smart-canvas/'+id+'.mp3':catalog.voices.find(v=>v.id===id)?.sample;
export const canSetSpeechOutput=()=>Boolean(catalog.speech_effects);
async function api(path,options){
    const reply=await fetch(path,options),body=await reply.json();
    if(!reply.ok)throw Error(typeof body.detail==='string'?body.detail:'音色请求失败');
    return body;
}
export async function refreshVoices(){catalog=await api('/api/canvas-voices');}
export function narrationEffectHint(node){
    if((!node.audioMode || node.audioMode==='speech') && (node.speechFormat || node.speechSampleRate) && !canSetSpeechOutput())
        return '请在音色设置中安装媒体组件，以使用所选采样率和输出格式';
    return (!node.audioMode || node.audioMode==='speech') && (node.speechPitch || (node.speechVolume ?? 1)!==1) && !catalog.speech_effects
        ?'请在音色设置中安装媒体组件（FFmpeg）或恢复默认，再试听或生成配音':'';
}

let narrationSample;
function stopNarration(){
    const current=narrationSample;if(!current)return;
    narrationSample=null;current.audio.pause();current.update();
}
export function narrationVoiceControls(node,save,E,B){
    const voice=node.voice || 'alloy',pick=B(voiceChoices()[voice] || '音色已移除',async()=>{
        stopNarration();await refreshVoices();
        const items=[...Object.entries(standard).map(([id,name])=>({id,name,url:voiceSampleUrl(id),tab:'library'})),
            ...catalog.voices.map(v=>({id:v.id,name:v.name,url:v.sample,tab:'my'}))];
        const dialog=chooseAudioPreview([voice],ids=>{const id=ids[0] || 'alloy';if(id!==voice)save(id);},E,B,{kind:'voice',items});
        dialog.addEventListener('close',()=>{
            if(!pick.isConnected && document.activeElement===document.body){
                document.querySelector('[data-narration-voice-node="'+CSS.escape(node.id)+'"]')?.focus({preventScroll:true});
            }
        },{once:true});
    },'mic');
    pick.dataset.narrationVoiceNode=node.id;
    pick.setAttribute('aria-label','选择音色');pick.setAttribute('aria-haspopup','dialog');pick.title=voiceChoices()[voice] || '音色已移除';
    const play=B('试听',async()=>{
        if(narrationSample?.node===node && !narrationSample.audio.paused){stopNarration();return;}
        stopNarration();const reason=narrationEffectHint(node);if(reason)throw Error(reason);
        const url=voiceSampleUrl(voice);if(!url)throw Error('本机找不到这个音色的试听');
        const pitch=node.speechPitch || 0,volume=node.speechVolume ?? 1;
        const src=pitch || volume!==1?'/api/canvas-voices/'+encodeURIComponent(voice)+'/preview?'+new URLSearchParams({pitch,volume}):url;
        const audio=new Audio(src),current={node,audio,update};narrationSample=current;audio.playbackRate=node.speechSpeed || 1;
        audio.onended=()=>{if(narrationSample===current)stopNarration();};
        try{await audio.play();if(narrationSample===current)update();}
        catch{if(narrationSample!==current)return;stopNarration();throw Error('试听暂不可用，请重试');}
    },'play');
    function update(){
        const active=narrationSample?.node===node && !narrationSample.audio.paused,label=active?'暂停试听':'试听';
        const glyph=E('i');glyph.dataset.lucide=active?'pause':'play';play.replaceChildren(glyph,document.createTextNode(label));
        play.setAttribute('aria-pressed',String(Boolean(active)));if(play.isConnected)window.lucide?.createIcons({root:play});
    }
    if(narrationSample?.node===node)narrationSample.update=update;
    update();return [pick,play];
}

export function narrationSettings(node,save,E,B,onMediaReady){
    const popup=E('div','media-picker-popup narration-settings'),head=E('header'),refresh=[],effectInputs=[];
    popup.setAttribute('aria-label','音色设置');head.append(E('strong','','音色设置'),B('恢复默认',()=>{
        const values={speechSpeed:1,speechPitch:0,speechVolume:1};
        if((node.speechSpeed ?? 1)!==1 || node.speechPitch || (node.speechVolume ?? 1)!==1)save(values);
        stopNarration();refresh.forEach(draw=>draw());
    }));popup.append(head);
    for(const [key,name,normal,min,max,step] of [['speechSpeed','语速',1,.5,2,.01],['speechPitch','声调',0,-12,12,1],['speechVolume','音量',1,.5,2,.1]]){
        const row=E('div','narration-setting'),range=E('input'),number=E('input'),current=()=>node[key]??normal;
        const draw=()=>{range.value=number.value=String(current());};refresh.push(draw);
        row.append(E('span','',name),range,number);popup.append(row);
        range.type='range';number.type='number';
        for(const input of [range,number]){
            input.min=String(Math.min(min,current()));input.max=String(Math.max(max,current()));input.step=String(step);
            input.disabled=key!=='speechSpeed' && !catalog.speech_effects;
            if(key!=='speechSpeed')effectInputs.push(input);
        }
        range.setAttribute('aria-label',name);number.setAttribute('aria-label',name+'数值');draw();
        function commit(value){
            const clamped=Math.min(Number(range.max),Math.max(Number(range.min),value));
            const next=Number((Math.round(clamped/step)*step).toFixed(2));
            if(Number.isFinite(next) && next!==current()){save({[key]:next});stopNarration();}
            draw();
        }
        range.oninput=()=>{number.value=range.value;};range.onchange=()=>commit(range.valueAsNumber);
        number.onchange=()=>commit(number.valueAsNumber);
        number.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();number.blur();}};
    }
    if(!catalog.speech_effects){
        const hint=E('small','','声调和音量需要本机可用的 FFmpeg');
        popup.append(hint);
        const check=mediaInstallControl(popup,popup,{label:'安装媒体组件',description:'安装后可调节配音声调和音量',onReady:async()=>{
            try{await refreshVoices();}catch{return;}
            if(!catalog.speech_effects)return;
            hint.remove();
            for(const input of effectInputs)input.disabled=false;
            onMediaReady?.();
        }});
        popup.addEventListener('toggle',event=>{if(event.newState==='open' && hint.isConnected)check();});
    }
    return popup;
}

export function studioVoicePanel({E,B,icons,state,voice,onSelect,defaults}){
    const root=E('div','studio-voice-panel'),tabs=E('div','studio-section-tabs'),content=E('div');
    const repaint=()=>{
        content.replaceChildren();tabs.replaceChildren();
        for(const tab of ['音色库','我的音色','AI 生成']){
            const trigger=B(tab,()=>{state.playing?.pause();state.tab=tab;state.query='';state.filter='';repaint();});
            trigger.setAttribute('aria-pressed',String(state.tab===tab));tabs.append(trigger);
        }
        const mine=state.tab==='我的音色',ai=state.tab==='AI 生成';
        const items=mine||ai?catalog.voices.filter(v=>!ai || v.mode==='design'):Object.entries(standard).map(([id,name])=>({id,name}));
        const list=E('ul','studio-voice-list');list.setAttribute('aria-label',ai?'生成历史':state.tab);
        function syncPlayback(){
            for(const button of list.querySelectorAll('[data-preview-voice]')){
                const playing=state.playing?.dataset.voice===button.dataset.previewVoice && !state.playing.paused;
                const label=(playing?'暂停 ':'播放 ')+button.previousElementSibling.textContent;
                if(button.getAttribute('aria-label')===label)continue;
                button.setAttribute('aria-label',label);button.title=label;
                const glyph=E('i');glyph.dataset.lucide=playing?'pause':'play';button.replaceChildren(glyph);
            }
            icons();
        }
        const draw=()=>{
            list.replaceChildren();
            for(const v of items.filter(v=>v.name.toLowerCase().includes((state.query||'').toLowerCase())&&(!state.filter||v.mode===state.filter))){
                const row=E('li'),choose=B(v.name,()=>onSelect(v)),play=B('',async()=>{
                    const current=state.playing;
                    if(current?.dataset.voice===v.id && !current.paused){current.pause();return;}
                    current?.pause();const sample=new Audio(voiceSampleUrl(v.id));state.playing=sample;sample.dataset.voice=v.id;
                    sample.onplay=sample.onpause=sample.onended=syncPlayback;
                    try{await sample.play();}catch{if(state.playing===sample){syncPlayback();play.title='音频暂时无法播放';}}
                });
                choose.setAttribute('aria-pressed',String(v.id===voice));play.dataset.previewVoice=v.id;
                row.append(choose,play);list.append(row);
            }
            if(!list.children.length)list.append(E('li','preset-empty',ai?'暂无历史记录':'暂无音色数据'));
            syncPlayback();
        };
        if(ai){
            const desc=E('textarea');desc.setAttribute('aria-label','AI 音色描述');desc.placeholder='默认基于当前人设生成，可以补充输入音色特征…';
            desc.value=state.desc||'';desc.oninput=()=>state.desc=desc.value;
            content.append(desc,B('生成音色',()=>createVoice('design',onSelect,{...defaults,description:desc.value.trim()||defaults.description})),E('h3','','生成历史'));
        }else{
            const actions=E('div','studio-voice-actions'),q=E('input');q.type='search';q.placeholder='搜索音色';q.setAttribute('aria-label',q.placeholder);
            q.hidden=!state.search;q.value=state.query||'';q.oninput=()=>{state.query=q.value;draw();};
            const search=B('搜索',()=>{state.search=!state.search;q.hidden=!state.search;if(state.search)q.focus();else{q.value='';state.query='';draw();}},'search');actions.append(search);
            if(mine){
                const select=E('select');select.setAttribute('aria-label','筛选音色');select.add(new Option('全部来源',''));select.add(new Option('AI 生成','design'));
                if(items.some(v=>v.mode==='clone'))select.add(new Option('本机克隆','clone'));
                select.value=state.filter||'';select.onchange=()=>{state.filter=select.value;draw();};actions.append(select);
                if(catalog.available)actions.append(B('本机声音克隆',()=>createVoice('clone',onSelect)));
            }
            content.append(actions,q);
        }
        content.append(list);draw();
    };
    root.append(tabs,content);repaint();return root;
}

export async function createVoice(mode,onSave,defaults={}){
    const clone=mode==='clone';
    const {d,closed,status}=toolDialog(clone?'本机声音克隆':'AI 音色生成',`<section>
        <label>音色名称<input data-name maxlength="60" required></label>
        <label data-desc>音色描述<textarea maxlength="500" rows="2" placeholder="例如，温和的成年女声，音调略低，像在读睡前故事"></textarea></label>
        <label data-file>参考人声<input type="file" accept=".mp3,.wav,.flac,.ogg,.m4a"></label>
        <label><span data-text-label></span><textarea data-text rows="2" maxlength="500"></textarea></label>
        <button data-install hidden>安装本地音色模型</button>
        </section><footer><button data-ok>生成并保存音色</button></footer>`);
    const get=s=>d.querySelector(s),ok=get('[data-ok]'),install=get('[data-install]');
    get('[data-file]').hidden=!clone;get('[data-desc]').hidden=clone;
    get('[data-name]').value=defaults.name||'';get('[data-desc] textarea').value=defaults.description||'';
    get('[data-text-label]').textContent=clone?'参考音频中的台词':'试听台词';
    if(!clone)get('[data-text]').value='你好，这是我的声音。让我们一起开始今天的故事。';
    async function ready(){
        ok.disabled=true;
        try{await refreshVoices();ok.disabled=!catalog.available;install.hidden=clone || catalog.available;
            status.textContent=catalog.available?'':clone?'本机音色模型不可用。':'本地模型约 7 GB，另需安装语音运行库。';}
        catch(e){status.textContent=e.message;}
    }
    install.onclick=async()=>{
        install.disabled=true;status.textContent='正在安装语音运行库和模型…';
        try{await api('/api/canvas-voices/install',{method:'POST'});await ready();}catch(e){status.textContent=e.message;}
        finally{install.disabled=false;}
    };
    let previous='',id='',uploaded;
    ok.onclick=()=>acceptTool(d,async()=>{
        const name=get('[data-name]').value.trim(),text=get('[data-text]').value.trim(),description=get('[data-desc] textarea').value.trim();
        if(!name || text.length<2 || (!clone&&!description))throw Error('请补全音色名称、台词和描述');
        let source='';
        if(clone){
            const file=get('[data-file] input').files[0];if(!file)throw Error('请选择参考人声');
            if(uploaded?.file!==file){
                const form=new FormData();form.append('files',file,file.name);
                uploaded={file,url:(await api('/api/ai/upload',{method:'POST',body:form})).files[0].url};
            }
            source=uploaded.url;
        }
        const data={name,text,description,source,mode},fingerprint=JSON.stringify(data);
        if(previous!==fingerprint){previous=fingerprint;id=crypto.randomUUID();}
        status.textContent='正在合成试听…';
        const item=await api('/api/canvas-voices',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...data,client_request_id:id})});
        await refreshVoices();onSave(item);
    });
    ready();return closed;
}
