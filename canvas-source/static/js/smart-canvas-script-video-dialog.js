import {defaultImageModel,defaultVideoModel,defaultVideoResolution,image26Ratios,imageModels,imageReferenceLimit,ratios,videoDurationLimits,videoImageReferenceLimit,videoModels,videoRatios,videoResolutions} from './smart-canvas-model.js';

function element(tag,className,text){
    const node=document.createElement(tag);
    if(className)node.className=className;
    if(text!==undefined)node.textContent=text;
    return node;
}
function choices(select,values,current,label,decorate){
    if(values.length!==select.options.length || values.some((value,i)=>value!==select.options[i].value)){
        select.replaceChildren(...values.map(value=>{
            const option=new Option(label(value),value);
            if(decorate)decorate(option,value);
            return option;
        }));
    }
    select.value=current;
}
const ratioIcons={'auto':[11,11],'1:1':[11,11],'16:9':[14,8],'9:16':[8,14],'4:3':[12,9],'3:4':[9,12],'21:9':[14,6],'9:21':[6,14],'3:2':[12,8],'2:3':[8,12],'5:4':[12,10],'4:5':[10,12],'2:1':[14,7],'1:2':[7,14]};
function ratioIcon(node,value){
    const [width,height]=ratioIcons[value] || [12,9];
    node.style.setProperty('--sv-icon-width',width+'px');node.style.setProperty('--sv-icon-height',height+'px');
}
function modelIcon(id){return '/static/media/model-brands/'+(id==='magi-2'?'sandai.png':'jimeng.png');}

function batchDialog(kind,title,summaryText){
    const dialog=element('dialog','script-batch-dialog script-'+kind+'-dialog'),head=element('header'),body=element('div','sv-body');
    dialog.setAttribute('aria-label',title);
    const close=element('button','sv-close','×');close.type='button';close.setAttribute('aria-label','关闭');
    head.append(element('strong','',title),close);
    const summary=element('p','sv-summary',summaryText);
    const list=element('div','sv-rows'),foot=element('footer'),options=element('div','sv-options');
    const all=element('input'),count=element('span'),allLabel=element('label','sv-all'),none=element('small','','请先选择镜头');
    all.type='checkbox';all.setAttribute('aria-label','全选镜头');allLabel.append(all,count);options.append(allLabel,none);
    const select=(name,icon)=>{
        const box=element('label','sv-chip'),input=element('select');box.dataset.setting=name;input.setAttribute('aria-label',name);
        if(icon)box.append(icon);box.append(input);options.append(box);return input;
    };
    const logo=element('img','sv-model-icon');logo.alt='';
    const aspectIcon=element('span','sv-ratio-icon'),sizeIcon=element('span','sv-size-icon');
    const modelSelect=select(kind==='video'?'视频模型':'图片模型',logo),ratioSelect=select('比例',aspectIcon),resolutionSelect=select('清晰度',sizeIcon);
    const submitBox=element('div','sv-submit-box'),submit=element('button','sv-submit'),tip=element('span','sv-tip');
    submit.type='button';tip.setAttribute('role','tooltip');tip.id='script-video-tip-'+crypto.randomUUID();
    submit.setAttribute('aria-describedby',tip.id);submitBox.append(submit,tip);foot.append(options,submitBox);
    const error=element('p','sv-error');error.setAttribute('role','alert');error.hidden=true;
    body.append(summary,list,error,foot);
    dialog.append(head,body);
    close.onclick=()=>dialog.close();dialog.oncancel=e=>e.preventDefault();dialog.onclose=()=>dialog.remove();
    function selection(length,total){
        all.checked=total>0 && length===total;all.indeterminate=length>0 && length<total;
        count.textContent='已选 '+length+'/'+total;none.hidden=length>0;
    }
    function show(refresh){
        document.body.append(dialog);refresh();dialog.showModal();return dialog;
    }
    submitBox.setAttribute('aria-describedby',tip.id);
    return {dialog,close,body,list,all,modelSelect,ratioSelect,resolutionSelect,logo,aspectIcon,submitBox,submit,tip,error,selection,show};
}

export function openScriptVideoDialog({rows,onConfirm,initialModel=defaultVideoModel,initialRatio='auto',assetsReady=true}){
    const {dialog,close,body,list,all,modelSelect,ratioSelect,resolutionSelect,logo,aspectIcon,submitBox,submit,tip,error,selection,show}
        =batchDialog('video','批量生视频','会优先使用已生成的角色、场景和道具参考图，让视频更贴合分镜内容');
    const banner=element('p','sv-warning');body.prepend(banner);
    list.before(element('p','sv-note','音频已默认开启，品质跟随视频品质。每镜时长为本次生成临时值，不写回脚本表格。'));

    let model=initialModel,ratio=videoRatios.includes(initialRatio)?initialRatio:'auto',resolution=defaultVideoResolution(model),busy=false;
    const entries=rows.map((row,index)=>{
        const box=element('div','sv-row'),line=element('div','sv-row-line'),check=element('input'),number=row.number??index+1;
        check.type='checkbox';check.checked=true;check.setAttribute('aria-label','选择镜头 '+number);
        const prompt=row.motionPrompt?.trim() || row.description?.trim() || '';
        const expand=element('button','sv-row-toggle'),name=element('span','sv-row-name','镜头 '+number),preview=element('span','sv-preview',prompt.length>60?prompt.slice(0,60)+'...':prompt);
        preview.title=prompt;
        expand.type='button';expand.setAttribute('aria-label','镜头 '+number+' 提示词');expand.setAttribute('aria-expanded','false');expand.append(name,preview);
        const detail=element('textarea','sv-prompt');detail.readOnly=true;detail.rows=4;detail.value=prompt;
        detail.hidden=true;detail.setAttribute('aria-label','镜头 '+number+' 视频运动提示词');
        expand.onclick=()=>{detail.hidden=!detail.hidden;preview.hidden=!detail.hidden;expand.setAttribute('aria-expanded',String(!detail.hidden));};
        const duration=element('input','sv-duration');duration.type='number';duration.step='1';duration.value=String(row.duration??5);
        duration.setAttribute('aria-label','镜头 '+number+' 时长');
        const warning=element('span','sv-row-warning','!'),seconds=element('label','sv-seconds');seconds.append(duration,element('span','','s'));
        line.append(check,expand,seconds,warning);box.append(line,detail);list.append(box);
        const refCount=new Set((row.refs || []).filter(ref=>ref.url).map(ref=>ref.id || ref.url)).size;
        return {row,number,prompt,check,duration,warning,refCount};
    });

    function refresh(){
        const selected=entries.filter(entry=>entry.check.checked),maxRefs=Math.max(0,...selected.map(entry=>entry.refCount));
        const supported=Object.keys(videoModels).filter(id=>maxRefs<=videoImageReferenceLimit({model:id}));
        if(!supported.includes(model))setModel(supported.includes(initialModel)?initialModel:supported[0] || '');
        const ratios=videoRatios.filter(value=>model!=='magi-2' || value!=='auto'),sizes=videoResolutions(model);
        if(!ratios.includes(ratio))ratio='16:9';
        if(!sizes.includes(resolution))resolution=defaultVideoResolution(model);
        choices(modelSelect,supported,model,id=>videoModels[id],(option,id)=>option.style.setProperty('--sv-brand','url("'+modelIcon(id)+'")'));
        choices(ratioSelect,ratios,ratio,id=>id==='auto'?'Auto':id,ratioIcon);
        choices(resolutionSelect,sizes,resolution,id=>id.toUpperCase());
        ratioIcon(aspectIcon,ratio);
        logo.hidden=!model;
        if(model)logo.src=modelIcon(model);
        const {min,max}=videoDurationLimits(model || defaultVideoModel);
        for(const entry of entries){
            const input=entry.duration;
            input.min=String(min);input.max=String(max);
            const value=input.valueAsNumber,invalid=!Number.isInteger(value) || value<min || value>max;
            input.setAttribute('aria-invalid',String(invalid));
            entry.warning.hidden=!invalid;entry.warning.title='当前模型支持 '+min+'–'+max+' 秒，请调整后再生成';
            entry.warning.setAttribute('aria-label',entry.warning.title);
            entry.check.disabled=input.disabled=busy;
        }
        const badDuration=selected.find(entry=>entry.duration.getAttribute('aria-invalid')==='true');
        const missing=selected.filter(entry=>!entry.refCount).map(entry=>entry.number);
        let reason='';
        if(!selected.length)reason='请先选择镜头';
        else if(!supported.length)reason='当前暂无可用的视频模型，批量生视频暂不可用';
        else if(badDuration)reason='镜头 '+badDuration.number+'：'+badDuration.warning.title;
        else if(missing.length)reason='镜头 '+missing.join('、')+' 缺少已生成的角色、场景或道具参考图，脚本批量生视频仅支持全能参考模式，请先生成资产图后再创建视频生成器组';
        else if(!assetsReady)reason='请先生成所有资产图后再创建视频生成器组';
        else if(selected.some(entry=>!entry.prompt))reason='请先合成提示词后再创建视频生成器组';
        banner.hidden=Boolean(supported.length);banner.textContent=banner.hidden?'':'当前暂无可用的视频模型，批量生视频暂不可用';
        selection(selected.length,entries.length);
        tip.textContent=reason || '创建视频生成器组后，可在画布中整组执行批量生视频';
        submit.disabled=busy || Boolean(reason);submit.setAttribute('aria-busy',String(busy));submitBox.tabIndex=submit.disabled && !busy?0:-1;
        submit.textContent=busy?'创建中':'确认并创建视频生成器组 ('+selected.length+')';
        close.disabled=all.disabled=busy;modelSelect.disabled=ratioSelect.disabled=resolutionSelect.disabled=busy || !model;
    }
    function setModel(next){
        model=next;resolution=defaultVideoResolution(model);
    }
    for(const {check,duration} of entries){check.onchange=refresh;duration.oninput=refresh;}
    all.onchange=()=>{for(const entry of entries)entry.check.checked=all.checked;refresh();};
    modelSelect.onchange=()=>{setModel(modelSelect.value);refresh();};
    ratioSelect.onchange=()=>{ratio=ratioSelect.value;refresh();};
    resolutionSelect.onchange=()=>{resolution=resolutionSelect.value;refresh();};
    submit.onclick=async()=>{
        if(submit.disabled)return;
        const shots=entries.filter(entry=>entry.check.checked).map(({row,duration})=>({id:row.id,duration:duration.valueAsNumber}));
        busy=true;error.hidden=true;refresh();
        try{
            if(await onConfirm({model,ratio,resolution,generateAudio:true,shots})!==false && dialog.open)dialog.close();
        }catch(e){error.textContent=e.message || String(e);error.hidden=false;}
        finally{busy=false;if(dialog.open)refresh();}
    };
    return show(refresh);
}

export function openScriptImageDialog({rows,onConfirm,onEscape}){
    const {dialog,list,all,modelSelect,ratioSelect,resolutionSelect,logo,aspectIcon,submitBox,submit,tip,error,selection,show}
        =batchDialog('image','分镜批量生图','会优先使用已生成的角色、场景和道具参考图，让画面更贴合分镜内容');
    ratioSelect.parentElement.before(resolutionSelect.parentElement);
    dialog.oncancel=event=>{event.preventDefault();dialog.close();onEscape?.();};
    function outside(event){
        if(event.target!==dialog)return false;
        const box=dialog.getBoundingClientRect();
        return event.clientX<box.left || event.clientX>box.right || event.clientY<box.top || event.clientY>box.bottom;
    }
    let pressedOutside=false;
    dialog.onpointerdown=event=>{pressedOutside=outside(event);};
    dialog.onclick=event=>{if(pressedOutside && outside(event))dialog.close();pressedOutside=false;};
    logo.src='/static/media/model-brands/openai.svg';
    const entries=rows.map(row=>{
        const line=element('div','si-row'),label=element('label'),check=element('input');
        check.type='checkbox';check.checked=true;check.setAttribute('aria-label','选择镜头 '+row.number);
        label.append(check,element('span','','镜头'+row.number));
        const preview=element('span','si-preview',row.imagePrompt || row.description || '（空）');preview.title=preview.textContent;
        const detail=element('button','si-detail','详情');detail.type='button';detail.setAttribute('aria-label','镜头 '+row.number+' 详情');
        detail.setAttribute('aria-expanded','false');
        detail.onclick=()=>{
            const expanded=line.classList.toggle('expanded');
            detail.setAttribute('aria-expanded',String(expanded));detail.textContent=expanded?'收起':'详情';
            if(expanded)preview.removeAttribute('title');else preview.title=preview.textContent;
        };
        line.append(label,preview,detail);list.append(line);check.onchange=refresh;
        return {row,check};
    });
    choices(resolutionSelect,['1K','2K','4K'],'1K',id=>id);
    function refresh(){
        const selected=entries.filter(entry=>entry.check.checked);
        const supported=selected.every(({row})=>row.refs.length<=imageReferenceLimit)?Object.keys(imageModels):[];
        choices(modelSelect,supported,modelSelect.value || defaultImageModel,id=>imageModels[id],option=>option.style.setProperty('--sv-brand','url("'+logo.src+'")'));
        const image26=modelSelect.value.startsWith('gpt-image-2.6-'),available=image26?image26Ratios:ratios.filter(r=>r!=='auto');
        choices(ratioSelect,available,available.includes(ratioSelect.value)?ratioSelect.value:'16:9',id=>id==='auto'?'Auto':id,ratioIcon);
        const reason=!selected.length?'请先选择镜头':!supported.length?'每个镜头最多支持 '+imageReferenceLimit+' 张参考图':
            selected.some(({row})=>!row.imagePrompt?.trim())?'请先合成提示词后再创建分镜图生成器组':'';
        selection(selected.length,entries.length);
        modelSelect.disabled=ratioSelect.disabled=!supported.length;
        resolutionSelect.disabled=!supported.length || (image26 && ratioSelect.value==='auto');
        resolutionSelect.title=image26 && ratioSelect.value==='auto'?'比例为 Auto 时由模型自动决定尺寸':'';
        logo.hidden=!supported.length;ratioIcon(aspectIcon,ratioSelect.value);
        tip.textContent=reason || '创建分镜图生成器组后，可在画布中整组执行批量生图';
        submit.disabled=Boolean(reason);submitBox.tabIndex=reason?0:-1;submit.textContent='确认并创建生成器组 ('+selected.length+')';
    }
    all.onchange=()=>{for(const entry of entries)entry.check.checked=all.checked;refresh();};
    modelSelect.onchange=()=>{ratioSelect.value='16:9';resolutionSelect.value='1K';refresh();};
    ratioSelect.onchange=refresh;
    submit.onclick=()=>{
        if(submit.disabled)return;
        const shots=entries.filter(entry=>entry.check.checked).map(({row})=>({id:row.id}));
        try{onConfirm({model:modelSelect.value,ratio:ratioSelect.value,resolution:resolutionSelect.value,shots});dialog.close();}
        catch(e){error.textContent=e.message || String(e);error.hidden=false;}
    };
    return show(refresh);
}
