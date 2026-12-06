import {makeNode,referenceEdge} from './smart-canvas-model.js';
import {analyzeRhythm} from './smart-canvas-beats.js';

export const editTemplates={
    explainerVideo:{name:'讲解视频',slots:[['audio','参考音频',['audio'],1,1],['text','文字稿',['text','script'],0,10]],
        result:'创建讲解脚本、旁白、画面和剪辑草稿。参考音频供 Agent 核对音色，配音使用节点中选择的声音。'},
    batchAd:{name:'批量广告',slots:[['product','产品图',['image'],1,10],['reference','参考视频',['video','edit'],1,1]],
        result:'每张产品图生成一份独立广告草稿，共用所选参考视频。可分别生成并在时间线上查看。'},
    smartMixCut:{name:'素材混剪',slots:[['video','视频素材',['video','edit'],5,30]],
        result:'按选择顺序编排已有视频，从首段音轨检测节拍并设置切点。检测不到节拍时按目标时长分配。'},
    presenter:{name:'口播编排',slots:[['text','口播稿',['text','script'],1,1],['video','画面素材',['video','edit'],0,30]],
        result:'891 口播流程。用已有稿件建立配音草稿，并接入所选画面；缺少画面时建立待生成的视频节点。'}
};

function content(n){
    return n.type==='script' && n.shots?.length?n.shots.join('\n'):n.prompt || '';
}
function available(n,types,host){
    return n.id!==host?.id && types.includes(n.type) && (['text','script'].includes(n.type)?content(n).trim():n.url);
}
export function checkTemplate(graph,host,form){
    const spec=editTemplates[form.mode],selected={};
    if(!spec)throw Error('请选择剪辑模板');
    if(!form.prompt.trim())throw Error('请填写创作要求');
    if(!Number.isInteger(form.duration) || form.duration<0 || form.duration>300)throw Error('目标时长须为 0–300 秒');
    if(form.mode==='batchAd' && form.duration && (form.duration<4 || form.duration>30))throw Error('单条广告视频支持 4–30 秒，自动时长请填 0');
    for(const [key,label,types,min,max] of spec.slots){
        const ids=form.slots[key] || [];
        if(ids.length<min || ids.length>max)throw Error(label+'需选择 '+(min===max?min:min+'–'+max)+' 项');
        selected[key]=ids.map(id=>graph.nodes.find(n=>n.id===id));
        if(new Set(ids).size!==ids.length || selected[key].some(n=>!n || !available(n,types,host)))throw Error(label+'已变化，请重新选择');
    }
    return selected;
}

function videoDuration(src){
    return new Promise((resolve,reject)=>{
        const player=document.createElement('video'),timer=setTimeout(()=>finish(false),10000);
        function finish(ok){
            clearTimeout(timer);const seconds=player.duration;
            player.onloadedmetadata=player.onerror=null;player.removeAttribute('src');player.load();
            if(ok && Number.isFinite(seconds) && seconds>=.08)resolve(seconds);else reject(Error('无法读取视频时长：'+src.title));
        }
        player.preload='metadata';player.onloadedmetadata=()=>finish(true);player.onerror=()=>finish(false);player.src=src.url;
    });
}

export async function buildEditDraft(graph,host,form,point){
    const selected=checkTemplate(graph,host,form),spec=editTemplates[form.mode];
    const nodes=[],connections=[],clips=[];
    const maxX=Math.max(point.x,...graph.nodes.map(n=>n.x || 0));
    const baseX=host?maxX+800:point.x;
    function node(type,title,column,row,fields={}){
        const n=Object.assign(makeNode(type,baseX+column*920,point.y+row*600,title),fields);
        while([...graph.nodes,...nodes].some(other=>Math.abs(n.x-other.x)<650 && Math.abs(n.y-other.y)<500))n.y+=600;
        nodes.push(n);return n;
    }
    function edge(from,to){
        connections.push(referenceEdge({nodes:[...graph.nodes,...nodes],connections:[...graph.connections,...connections]},from,to));
    }
    const target=node('edit',spec.name+' · 剪辑草稿',2,0,{prompt:form.prompt,ratio:form.ratio,editTemplate:structuredClone(form),clips});
    function track(source,end=0){
        edge(source,target);clips.push({source:source.id,start:0,end,speed:1,volume:1});
    }
    const video=(title,row,seconds=form.duration || 4)=>node('video',title,1,row,{prompt:form.prompt,model:'doubao-seedance-2.5',ratio:form.ratio,
        duration:Math.max(4,Math.min(30,seconds)),resolution:form.resolution || '720p',imageRefMode:'references',generateAudio:false});
    let note='';
    if(form.mode==='batchAd'){
        selected.product.forEach((source,i)=>{
            const ad=video('广告 '+(i+1)+' · '+source.title,i);
            edge(source,ad);edge(selected.reference[0],ad);track(ad,form.duration || 0);
        });
    }else if(form.mode==='smartMixCut'){
        const lengths=await Promise.all(selected.video.map(videoDuration));
        const wanted=form.duration || lengths.reduce((a,b)=>a+b,0);
        let rhythm;
        try{rhythm=await analyzeRhythm(selected.video[0].url,0,Math.min(60,lengths[0]));}catch{ /* Silent sources also support ordered cuts. */ }
        let elapsed=0;
        selected.video.forEach((source,i)=>{
            const avg=(wanted-elapsed)/(lengths.length-i);
            let step=avg;
            if(rhythm && i<lengths.length-1){
                const ideal=elapsed+avg,beat=60/rhythm.bpm,final=rhythm.points.at(-1);
                const candidates=rhythm.points.filter(p=>p>elapsed+.04 && p<=elapsed+lengths[i]);
                if(ideal>final)candidates.push(final+beat*Math.max(1,Math.round((ideal-final)/beat)));
                if(candidates.length)step=candidates.reduce((best,p)=>Math.abs(p-ideal)<Math.abs(best-ideal)?p:best)-elapsed;
            }
            const seconds=Math.max(.04,Math.floor(Math.min(lengths[i],step)*25)/25);
            track(source,seconds);elapsed+=seconds;
        });
        note=rhythm?'已按首段音轨 '+rhythm.bpm+' BPM 编排':'首段未检测到稳定节拍，已按素材顺序和目标时长编排';
    }else{
        let script,txt=selected.text.map(content).join('\n');
        if(form.mode==='explainerVideo'){
            script=node('script','讲解脚本',0,0,{prompt:form.prompt});
            edge(selected.audio[0],script);selected.text.forEach(t=>edge(t,script));
        }else script=selected.text[0];
        const narration=script.type==='text'?script:node('text','旁白定稿',0,1,{textMode:'write',prompt:txt});
        if(narration!==script)edge(script,narration);
        const voice=node('audio','旁白配音',1,1,{audioMode:'speech'});edge(narration,voice);
        if(form.mode==='explainerVideo' && !txt)note='请先撰写旁白，并在旁白配音节点填写定稿';
        if(selected.video?.length){
            const lengths=await Promise.all(selected.video.map(videoDuration));
            let remaining=form.duration || lengths.reduce((a,b)=>a+b,0);
            selected.video.forEach((s,i)=>{
                const seconds=Math.max(.04,Math.floor(Math.min(lengths[i],remaining/(lengths.length-i))*25)/25);
                track(s,seconds);remaining=Math.max(0,remaining-seconds);
            });
        }else{
            const duration=form.duration || 4,count=Math.ceil(duration/30);
            for(let i=0;i<count;i++){
                const seconds=Math.round((i+1)*duration/count)-Math.round(i*duration/count);
                const picture=video('画面草稿 '+(i+1),i,seconds);edge(script,picture);track(picture,seconds);
            }
        }
        track(voice);
    }
    if(note)target.editTemplateNote=note;
    return {nodes,connections,target,note};
}

export function templateAgentGuide(node){
    const name=editTemplates[node.editTemplate.mode].name;
    return '请继续编排「'+name+'」剪辑节点 '+node.id+' 的草稿。先读取该节点、已选素材和连线，按创作要求“'+node.editTemplate.prompt+
        '”核对分镜、旁白文案和时间线，仅补齐草稿，暂不提交媒体生成或导出。';
}

export function showEditTemplates(host,mode,runtime){
    const {element,button}=runtime;
    const panel=element('dialog','image-tool-dialog edit-template-dialog'),head=element('div','tool-controls');
    panel.setAttribute('aria-label','智能剪辑模板');const title=element('strong','','智能剪辑模板');
    head.append(title,button('关闭',()=>panel.close()));const tabs=element('div','tool-controls'),fields=element('div'),footer=element('div','tool-controls'),status=element('output');
    const saved=host?.editTemplateSetup || host?.editTemplate;
    let form,previewed=false,busy=false;
    function choose(key){
        form=saved?.mode===key?structuredClone(saved):{mode:key,slots:{},prompt:'',ratio:'16:9',resolution:'720p',duration:30};
        draw();
    }
    function invalidate(){previewed=false;apply.disabled=true;status.textContent='';}
    function draw(){
        invalidate();fields.replaceChildren();tabs.replaceChildren();
        for(const [key,spec] of Object.entries(editTemplates)){
            const t=button(spec.name,()=>choose(key));t.setAttribute('aria-pressed',String(form.mode===key));tabs.append(t);
        }
        const spec=editTemplates[form.mode];
        for(const [key,label,types,min,max] of spec.slots){
            const group=element('fieldset'),legend=element('legend'),checks=element('div','edit-template-choices');group.append(legend,checks);
            const picks=form.slots[key] ||= [];
            const count=()=>{legend.textContent=label+' · '+picks.length+' / '+(min===max?min:min+'–'+max);};count();
            const options=runtime.graph().nodes.filter(n=>available(n,types,host));
            for(const src of options){
                const row=element('label'),check=element('input');check.type='checkbox';check.checked=picks.includes(src.id);
                check.onchange=()=>{if(check.checked)picks.push(src.id);else picks.splice(picks.indexOf(src.id),1);count();invalidate();};
                row.append(check,document.createTextNode(src.title || src.id));checks.append(row);
            }
            if(!options.length)checks.append(element('small','','画布中暂无可用'+label));fields.append(group);
        }
        const desc=element('textarea');desc.setAttribute('aria-label','创作要求');desc.placeholder='填写创作要求';desc.value=form.prompt;desc.oninput=()=>{form.prompt=desc.value;invalidate();};fields.append(desc);
        const params=element('div','tool-controls'),ratio=element('select');ratio.setAttribute('aria-label','比例');
        for(const r of ['16:9','9:16','1:1','4:3','3:4'])ratio.append(new Option(r,r));ratio.value=form.ratio;
        ratio.onchange=()=>{form.ratio=ratio.value;invalidate();};params.append(ratio);
        if(['explainerVideo','batchAd','presenter'].includes(form.mode)){
            const quality=element('select');quality.setAttribute('aria-label','新建视频节点的分辨率');
            for(const r of ['480p','720p','1080p'])quality.append(new Option(r.toUpperCase(),r));
            quality.value=form.resolution || '720p';quality.onchange=()=>{form.resolution=quality.value;invalidate();};params.append(quality);
        }
        const duration=element('input'),label=element('label','',form.mode==='batchAd'?'单条广告时长（秒） ':'目标时长（秒） ');duration.type='number';duration.min=0;duration.max=form.mode==='batchAd'?30:300;duration.value=form.duration;
        duration.oninput=()=>{form.duration=duration.valueAsNumber;invalidate();};label.append(duration);params.append(label);fields.append(params);
    }
    const preview=button('预览草稿',()=>{try{checkTemplate(runtime.graph(),host,form);status.textContent=editTemplates[form.mode].result;previewed=true;apply.disabled=false;}catch(e){status.textContent=e.message;}});
    const apply=button('添加到画布',async()=>{if(!previewed || busy)return;busy=true;apply.disabled=true;panel.inert=true;
        try{const g=runtime.graph(),draft=await buildEditDraft(g,host,form,runtime.point());if(g!==runtime.graph())throw Error('画布已更新，请重新预览');
            checkTemplate(g,host,form);runtime.commit(host,form,draft);panel.close();
        }catch(e){status.textContent=e.message;}finally{busy=false;panel.inert=false;apply.disabled=!previewed;}});
    footer.append(preview,apply);panel.append(head,tabs,fields,status,footer);document.body.append(panel);panel.onclose=()=>panel.remove();
    choose(mode || saved?.mode || 'explainerVideo');panel.showModal();
}
