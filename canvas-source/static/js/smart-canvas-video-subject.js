export function elementReplacementForm(graph,element,button,pickNode,onChange){
    const form=element('div','video-subject-fields');
    form.addEventListener('input',onChange);
    function field(label,control){
        const row=element('label','',label);row.append(control);form.append(row);return control;
    }
    const subject=field('原片中的元素',element('input'));
    subject.placeholder='描述外观和画面位置';subject.maxLength=300;
    const change=field('替换为',element('textarea'));change.rows=2;change.maxLength=1600;
    const section=element('div','replacement-material'),header=element('div','replacement-material-head','替换素材');
    const count=element('span'),empty=button('上传你的人物、产品或衣服进行替换',event=>{
        menu.showPopover({source:empty});
        const box=empty.getBoundingClientRect(),x=event.detail?event.clientX:box.left,y=event.detail?event.clientY:box.bottom;
        menu.style.left=Math.max(4,Math.min(x,innerWidth-menu.offsetWidth-4))+'px';
        menu.style.top=Math.max(4,Math.min(y,innerHeight-menu.offsetHeight-4))+'px';
    },'image-plus','replacement-material-empty');
    empty.setAttribute('aria-haspopup','true');empty.append(element('small','','不超过 1 张图片'));
    const menu=element('div','replacement-material-menu'),file=element('input');
    menu.popover='auto';menu.setAttribute('aria-label','选择替换素材');
    file.type='file';file.accept='image/*';file.hidden=true;file.setAttribute('aria-label','上传图片');
    const preview=element('div','replacement-material-preview'),image=element('img'),card=element('div','replacement-material-card');
    let localFile,selectedNode,localUrl='',selectedUrl='';
    const clear=()=>{
        if(localUrl)URL.revokeObjectURL(localUrl);
        localUrl='';selectedUrl='';localFile=null;selectedNode=null;file.value='';
        image.removeAttribute('src');card.hidden=true;empty.hidden=false;count.textContent='';
        onChange();
    };
    function show(url,name){
        selectedUrl=url;image.src=url;preview.title='图片1 · '+name;
        card.hidden=false;empty.hidden=true;count.textContent='1/1';
        onChange();
    }
    const remove=button('',()=>{clear();empty.focus();},'x');remove.setAttribute('aria-label','删除素材');
    preview.tabIndex=-1;preview.append(image,remove);card.append(preview);card.hidden=true;image.alt='';image.draggable=false;
    menu.append(button('上传图片',()=>{menu.hidePopover();file.click();},'image-up'),
        button('从画布选择',()=>{menu.hidePopover();pickNode(node=>{
            if(node){clear();selectedNode=node;show(node.url,node.title || '图片');}
            (node?preview:empty).focus({preventScroll:true});
        });},'mouse-pointer-2'));
    file.onchange=()=>{
        const next=file.files[0];if(!next)return;clear();
        localFile=next;localUrl=URL.createObjectURL(next);show(localUrl,next.name);
    };
    header.append(count);section.append(header,empty,card,menu,file);form.append(section);
    function validationMessage(){
        if(!subject.value.trim())return '请描述原片中要编辑的对象';
        if(selectedNode && (!graph.nodes.includes(selectedNode) || selectedNode.url!==selectedUrl))return '参考图已变化，请重新选择';
        if(!change.value.trim() && !selectedUrl)return '请填写替换为或选择一张参考图';
        return '';
    }
    return {form,dispose:clear,validationMessage,async read(){
        const problem=validationMessage();if(problem)throw Error(problem);
        const target=subject.value.trim(),wanted=change.value.trim();
        if(localFile){try{await image.decode();}catch{throw Error('无法读取参考图，请重新选择图片');}}
        const instruction='将它替换为'+(selectedUrl?'@图片1 中的对象':'')+(wanted?(selectedUrl?'，':'')+wanted:'');
        return {reference:selectedNode,referenceUrl:selectedUrl,file:localFile,width:image.naturalWidth,height:image.naturalHeight,
            prompt:'编辑 @视频1 中的「'+target+'」。'+instruction+'。在整个片段中跟随该对象，保持其余画面、镜头运动、时长与原声。'};
    }};
}
