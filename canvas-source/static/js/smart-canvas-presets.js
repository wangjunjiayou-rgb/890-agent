import {marketSearchToolbar} from './smart-canvas-market-toolbar.js';
import {sourceGlyph} from './smart-canvas-feature-browser.js';

// Built-ins also work on a new installation with no saved prompt libraries.
const builtins = [
    ['AI漫剧通用负面提示词','负面提示词：低分辨率，模糊，画质低劣，人体结构畸形，手指残缺多余，五官扭曲，面部漂移换脸，水印，文字，logo，二维码，过曝，噪点，色情擦边，流血力，灵异虚影，明星肖像，塑料建模脸','角色'],
    ['白模素材参考提示词','Low Poly 三维白模场景视频/图像的画面仅作为机位角度、构图、空间布局，以及环境元素之间相对位置/比例关系的参考——不作为角色身体比例的参考依据。角色按与视频生成风格适配的人体比例重建后，需要在环境中重新调整其大小与位置，使人物与环境的比例关系符合物理常识（例如相对于门、家具、其他角色、载具的合理身高），同时画面人物的四肢细节，人与人、人与物、物与物之间的交互逻辑要符合真实物理逻辑，保证场景和动作的真实连贯。','构图'],
    ['AI生图降噪去脏','整体画面必须干净，显示真实自然的光影效果和纹理细节。不要细碎噪点，不要胶片颗粒、不要高频纹理，不要脏污颗粒，不要密集小装饰，无噪点、颗粒、伪影、高频细节、脏纹理、过度锐化、斑驳、混乱细节。无画面质感，无可见笔触，无碎片化细节。','画质'],
    ['影调参考','完全仅参考【参考图】的调色、配色与光影色彩风格，绝对禁止参考【参考图】中的任何人物、场景、构图与物体，只提取其色彩氛围。全片贯穿与【参考图】一致的影调。','光影'],
    ['真实物理运动','人物动作符合重力和惯性，节奏为正常实时速度，不要慢动作；头发、衣摆、布料随动作和风自然摆动；肢体之间、人与物之间不穿模，接触关系真实。','运动'],
    ['深度视频参考','以@视频1作为深度视频参考，保留主体站位、空间层次、遮挡关系、动作节奏、镜头构图与运镜。角色外观、服装、道具和场景按对应参考图或文字设定重新生成，主体逐一对应，原有环境结构与装饰按目标场景改写。参考图只定义外观与视觉风格，不覆盖深度视频的动作和构图。深度图的明暗仅表示远近关系，不作为最终画面的色彩或光照。全片保持角色身份、道具归属、材质与光照连贯，动作自然，不随意增减主体。','运动'],
    ['角色换装','将图1中人物的服装替换为图2中的服装。完整还原图2服装的款式、颜色、材质、图案、logo位置和细节，不要自行添加或删减元素。图1人物的脸、发型、身材、姿势、表情，以及背景、光线、构图全部保持不变。衣服根据图1人物的姿势自然穿着，褶皱和光影匹配图1的光源，真实自然，无拼贴感。','角色'],
    ['产品/商品精准还原','严格还原【参考图】中产品的外形轮廓、比例、颜色、材质质感、logo 与包装文字，不得变形、不得增减或篡改文字和图案，产品始终清晰完整地出现在画面中。','产品'],
    ['背景配乐（纯音乐）','纯音乐，无人声、无歌词。结构完整，有前奏、主体和结尾，结尾自然收束，不突然截断。旋律与节奏清晰稳定，乐器层次分明，情绪与画面内容一致。混音干净均衡，没有失真和底噪；作为画面与对白的背景，音量和编曲密度适中，不抢人声。','音乐'],
    ['多角色特征不串','画面中的每个角色都是独立的个体，外貌严格对应提示词中的各自描述：脸型、五官、肤色、年龄感、身高和体型各不相同，不撞脸；发型、发色、服装款式与颜色、图案和配饰各自归属正确的角色，不互相交换或混合；角色数量与描述完全一致，不融合成一个人，也不复制出多余的人；每个角色的站位、朝向、动作和表情对应各自的描述，互动时动作的发出者和接受者不颠倒；在不同镜头和角度下，每个角色的外貌、服装和配饰始终保持不变，一眼就能认出是谁。','角色'],
    ['真实皮肤（去 AI 感）','皮肤保留自然毛孔、细纹与轻微不均匀的肤色，光线柔和真实；不要磨皮，不要塑料感、蜡像感，不要大面积油光高光，五官不要过度完美对称，色彩不要过饱和。','角色'],
    ['空间透视正确','画面透视统一、空间关系合理：所有物体遵循同一套视角和消失点，近大远小比例正确，前景、中景、远景层次清晰；物体之间的相对位置、大小比例和遮挡关系符合真实世界常识；结构完整连贯，不出现错位、扭曲、悬浮、断裂或现实中不可能存在的空间结构。','构图'],
    ['画幅推进','将画面镜头向前推近，收紧构图，从当前画幅推进到特写景别。主体的外形、结构、比例、颜色、材质、图案和文字完全不变；拍摄角度、光线方向、色温、色调和整体摄影风格与原图一致。推近后要重新呈现更高清的细节：主体表面的纹理、材质质感、细小结构、边缘和高光反射都清晰真实；不是简单的裁剪放大，不要出现模糊、像素化、涂抹感或过度平滑；背景随景别变近而自然虚化，保持原背景的颜色和元素，景深合理。构图完整，主体的关键部位不被画面边缘切断；画质、清晰度、颗粒感统一。','构图'],
    ['手部与肢体正常','每只手五根手指，指节比例自然，手势符合解剖结构；肢体数量正确，关节弯曲方向合理；人物与物体接触处（握持、倚靠）自然贴合，无穿模、无融合。','角色'],
    ['画面文字准确','画面中只出现引号内指定的文字"XXX"，字形清晰、笔画完整、无错字乱码，排版端正；除此之外不出现任何其他文字、字母或水印。','画质'],
    ['局部修改保持不变','只修改提示词指定的区域或对象，画面其余部分（人物身份、构图、背景、光影、色调）与原图保持完全一致；修改处与周围的光影和透视自然融合。','画质'],
    ['角色设定提取','根据输入的角色图片或文字描述，提取一份可重复使用的角色外貌设定，用于在后续的图像和视频中保持同一角色。按顺序描述：性别与年龄感、脸型与五官、肤色与面部标记（痣、雀斑、疤痕）、发型与发色、体型与身高比例、服装（款式、颜色、材质、图案）、配饰、画风。只写看得见的客观特征，用具体的形状、颜色、位置描述，不用「好看」「帅气」等主观词；看不清的部分直接省略，不要猜测；不描述姿势、表情、背景和光线。输出为一段连续的文字，可直接粘贴进提示词。','角色'],
    ['光影逻辑统一','画面中只有统一且明确的光源方向，人物、物体与环境的受光面、背光面和投影方向一致，阴影的长度、软硬与光源强度匹配，反光和高光位置合理，不出现多个互相矛盾的光源或没有来由的亮斑','光影'],
];

export function promptCards(libraries,templates=[]) {
    const items = new Map();
    const oldDefaults=new Map(templates.map(template=>[template.id,template]));
    function add(id, name, text, group, category) {
        if (name && text) items.set(id, {id, name, text, group, category});
    }
    for (const [name,text,category] of builtins) add('builtin:'+name, name, text, 'official', category);
    for (const lib of libraries) {
        for (const item of lib.items || []) {
            const category = (lib.categories || []).find(cat=>cat.id===item.category)?.name || item.category;
            const old=lib.id==='system' && oldDefaults.get(item.id);
            if(old && old.name===item.name && old.positive===item.positive && (old.negative || '')===(item.negative || ''))continue;
            const text = [item.positive, item.negative && '负面提示词：'+item.negative].filter(Boolean).join('\n\n');
            add(lib.id+':'+item.id, item.name, text, 'mine', category);
        }
    }
    return [...items.values()];
}

export const threeViews = {
    name:'角色三视图',
    instruction:'在一张横向设定图上，从左到右并列呈现同一角色的正面、侧面和背面全身像。三幅使用统一的比例、服装、身高、光线和纯色背景。'
};

function personalPrefix(owner){return 'smart-canvas-prompt-copy.'+encodeURIComponent(owner || 'local')+'.';}
function storePersonalPrompt(prefix,item,id='copy:'+crypto.randomUUID(),createdAt=Date.now()){
    const record={id,name:item.name,text:item.text,category:item.category || '',group:'mine',createdAt};
    localStorage.setItem(prefix+id,JSON.stringify(record));return record;
}
export function promptPresetHash(text){
    let value=0x811c9dc5;
    for(let i=0;i<text.length;i++)value=Math.imul(value^text.charCodeAt(i),0x1000193);
    return text.length.toString(36)+'-'+(value>>>0).toString(36);
}
export function textPresetButton(node,text,{button,changed,notify}){
    const name=Array.from((node.title || '').trim()).slice(0,20).join('').trimEnd(),owner=localStorage.getItem('gpt_chat_browser_user'),prefix=personalPrefix(owner);
    const hash=promptPresetHash(text);
    const result=button('保存为预设提示词',()=>{
        if(owner!==localStorage.getItem('gpt_chat_browser_user'))throw Error('当前用户已切换，请重新选择节点');
        const record=storePersonalPrompt(prefix,{name,text});
        node.promptPresetBaseline={hash,id:record.id};result.disabled=true;result.title='提示词已保存';changed();notify('已保存至「我的提示词」');
    },'bookmark-plus');
    const previous=node.promptPresetBaseline;
    const saved=previous?.hash===hash && (!previous.id || Boolean(localStorage.getItem(prefix+previous.id))),tooLong=Array.from(text).length>5000;
    result.disabled=!name || !text || tooLong || saved;
    if(tooLong || saved)result.title=tooLong?'文本内容超过5000字，不支持保存为预设':'提示词已保存';
    return result;
}

export function showPresetLibrary({cards,apply,element,button,icons,gallery,changeSize,notify,dropTarget,canDrag,worldPoint}){
    const currentOwner=()=>localStorage.getItem('gpt_chat_browser_user');
    const owner=currentOwner(),scope=encodeURIComponent(owner || 'local'),copyPrefix=personalPrefix(owner);
    const tabKey='smart-canvas-prompt-tab.'+scope;
    const recentKey = 'smart-canvas-recent-prompt'+(owner?'.'+owner:'');
    function readRecent(){
        try {const ids=JSON.parse(localStorage.getItem(recentKey) || '[]');return Array.isArray(ids)?ids:[];}
        catch{return [];}
    }
    let recent=readRecent();
    let group=localStorage.getItem(tabKey);if(!['mine','official','recent'].includes(group))group='official';
    let busy=false,shown=[],detail=null,menu=null;
    const cardsById=new Map(cards.map(card=>[card.id,card]));
    for(const storageKey of Object.keys(localStorage).filter(key=>key.startsWith(copyPrefix))){
        try{const item=JSON.parse(localStorage.getItem(storageKey));if(item?.group==='mine' && storageKey===copyPrefix+item.id && item.name && item.text)cardsById.set(item.id,item);}catch{}
    }
    const selection = new Set();
    const dialog = element('dialog','preset-library prompt-preset-library'+(gallery?' preset-gallery':''));
    const compact=()=>Boolean(gallery && !dialog.classList.contains('expanded'));
    const activeGroup=()=>compact() && group==='recent'?'official':group;
    dialog.setAttribute('aria-label','素材广场');
    const top = element('div','preset-library-head'), error=element('p','preset-error');
    error.hidden=true;error.setAttribute('role','alert');
    const tabs = element('div','preset-tabs');
    const tabNames = ['我的提示词','官方提示词','最近使用'];
    function switchGroup(id){
        if(id===group){refresh();return;}
        group=id;localStorage.setItem(tabKey,id);selection.clear();refresh();results.scrollTop=0;
        if(!compact())search.focus();
    }
    const tabButtons = ['mine','official','recent'].map((id,index)=>{
        const tab = button(tabNames[index],()=>switchGroup(id));
        tabs.append(tab);
        return tab;
    });
    function glyphButton(label, action, glyph, cls) {
        const b = button('',action,glyph,cls);
        b.title = label; b.setAttribute('aria-label',label);
        return b;
    }
    const collapse=glyphButton('收起素材广场',()=>changeSize(false),'minimize-2');
    top.append(tabs,collapse,glyphButton('关闭素材广场',()=>dialog.close(),'x'));
    const filters = element('div','preset-filters'), search = element('input'),searchField=element('div','preset-search-field');
    search.type='text';search.setAttribute('role','searchbox');search.placeholder='搜索提示词预设...';search.setAttribute('aria-label','搜索提示词预设');
    const searchIcon=glyphButton('搜索提示词',()=>search.focus(),'search');
    const clearSearch=glyphButton('清空搜索',()=>{search.value='';scheduleFilter();search.focus();},'x');
    clearSearch.hidden=true;searchField.append(searchIcon,search,clearSearch);filters.append(searchField);
    let narrow,narrowQuery='',fullQuery='',filterTimer,composing=false;
    const narrowTabs=[];
    if(gallery){
        const choices=element('div','preset-market-tabs');
        for(const [key,label] of [['mine','我的'],['official','官方提示词']]){
            const tab=button(label,()=>switchGroup(key));choices.append(tab);narrowTabs.push(tab);
        }
        const narrowExpand=button('展开',()=>changeSize(true),'maximize-2','market-expand');narrowExpand.setAttribute('aria-label','展开窗口');
        narrow=marketSearchToolbar({element,button},{tabs:choices,label:'搜索提示词',closeLabel:'关闭提示词搜索',actions:[narrowExpand],delay:300,
            onInput(){selection.clear();updateSelection();},onSearch(value){narrowQuery=value;selection.clear();refresh();results.scrollTop=0;}});
    }
    const results=element('div','preset-grid');
    const densityKey='smart-canvas-prompt-columns.'+scope;
    const savedColumns=Number(localStorage.getItem(densityKey));
    const density=element('input');
    density.type='range';density.min='0';density.max='4';
    density.value=Number.isInteger(savedColumns) && savedColumns>=3 && savedColumns<=7 ? savedColumns-3 : 3;
    density.setAttribute('aria-label','视图密度');
    const layout=element('button','preset-density-trigger');
    layout.type='button';layout.setAttribute('aria-label','视图管理');layout.setAttribute('aria-expanded','false');
    layout.append(sourceGlyph('library-q4-adjust'));
    const densityMenu=element('div','preset-density'),row=element('div'),sparse=sourceGlyph('library-q4-layout'),dense=sourceGlyph('library-q4-grid');
    densityMenu.setAttribute('role','dialog');densityMenu.setAttribute('aria-label','视图管理');
    row.append(sparse,density,dense);densityMenu.append(element('span','','视图密度'),row);
    densityMenu.popover='auto';layout.popoverTargetElement=densityMenu;
    densityMenu.addEventListener('beforetoggle',e=>layout.setAttribute('aria-expanded',String(e.newState==='open')));
    filters.append(layout,densityMenu);
    function sizeGrid(){
        const columns=density.valueAsNumber+3;
        results.style.setProperty('--preset-columns',columns);
        density.setAttribute('aria-valuetext',columns+'列');
        return columns;
    }
    density.oninput=()=>localStorage.setItem(densityKey,sizeGrid());
    sizeGrid();
    const footer=element('div','preset-selection'),count=element('span');
    const all=element('input');all.type='checkbox';all.setAttribute('aria-label','全选提示词');
    all.onchange=()=>{if(all.checked){for(const card of shown)selection.add(card.id);}else selection.clear();updateSelection();};
    const clear=button('取消',()=>{selection.clear();updateSelection();});clear.setAttribute('aria-label','取消选择提示词');
    const confirm=button('添加到画布',()=>use([...selection]),null,'preset-confirm');
    const trash=glyphButton('删除已选提示词',()=>remove([...selection].map(id=>cardsById.get(id))),'trash-2');
    footer.append(all,count,clear,trash,confirm);
    function guard(){if(currentOwner()===owner)return true;detail?.close();dialog.close();return false;}
    async function use(ids,dropPosition) {
        if(!ids.length || busy || !guard())return;
        busy=true;error.hidden=true;dialog.setAttribute('aria-busy','true');
        const enabled=Array.from(dialog.querySelectorAll('button:enabled, input:enabled, select:enabled'));
        enabled.forEach(control=>control.disabled=true);
        try {
            await apply(ids.map(id=>cardsById.get(id)),dropPosition);
            if(!guard())return;
            recent=[...new Set([...ids].reverse().concat(readRecent()))].slice(0,80);
            try { localStorage.setItem(recentKey,JSON.stringify(recent)); } catch { /* Canvas edits still apply when storage is full. */ }
            if(!dropPosition){detail?.close();dialog.close();}
        } catch(cause) {
            error.textContent=cause.message || '添加失败，请重试';error.hidden=false;
            if(detail)say(error.textContent);
        } finally {busy=false;dialog.removeAttribute('aria-busy');enabled.forEach(control=>control.disabled=false);}
    }
    function updateSelection() {
        for(const b of results.querySelectorAll('button[data-preset-id]'))b.setAttribute('aria-pressed',String(selection.has(b.dataset.presetId)));
        all.checked=shown.length>0 && shown.every(card=>selection.has(card.id));all.indeterminate=selection.size>0 && !all.checked;
        count.textContent='已选 '+selection.size+' 项';footer.hidden=!selection.size;
        trash.hidden=!selection.size || ![...selection].every(id=>id.startsWith('copy:'));
    }
    function say(message){if(notify)notify(message);else{error.textContent=message;error.hidden=false;}}
    function writeCopy(item,update=false){
        if(!guard())return;
        const id=update?item.id:'copy:'+crypto.randomUUID();
        const record=storePersonalPrompt(copyPrefix,item,id,update?cardsById.get(id)?.createdAt:Date.now());cardsById.set(id,record);
        return record;
    }
    function edit(item){
        const own=item?.id.startsWith('copy:'),original=own?localStorage.getItem(copyPrefix+item.id):null,view=element('dialog','preset-detail preset-write');
        detail?.close();
        view.setAttribute('aria-label',item?'编辑提示词预设':'创建提示词预设');
        const form=element('form'),title=element('input'),content=element('textarea');
        title.value=item?.name || '';title.maxLength=40;title.placeholder='提示词预设名称';title.setAttribute('aria-label',title.placeholder);
        content.value=item?.text || '';content.placeholder='请输入提示词内容';content.setAttribute('aria-label','提示词内容');
        const initialTitle=title.value,initialContent=content.value;
        const changed=()=>title.value!==initialTitle || content.value!==initialContent;
        function requestClose(){
            if(!changed()){view.close();return;}
            const confirm=element('dialog','preset-detail preset-discard');
            const heading='您有未保存的更改，确定要退出吗？',message=element('p','','退出后将不保存当前内容');
            message.id='preset-discard-'+crypto.randomUUID();confirm.setAttribute('aria-label',heading);confirm.setAttribute('aria-describedby',message.id);
            const actions=element('div','preset-discard-actions');
            actions.append(button('取消',()=>confirm.close()),button('退出',()=>{confirm.close();view.close();},null,'preset-confirm'));
            confirm.append(element('strong','',heading),message,actions);confirm.onclose=()=>confirm.remove();view.append(confirm);confirm.showModal();
        }
        const save=element('button','preset-confirm',item?.group==='official'?'保存为我的':'保存');save.type='submit';
        function validate(){
            const name=title.value.trim(),text=content.value.trim(),longName=Array.from(name).length>20,longText=Array.from(text).length>5000;
            title.setAttribute('aria-invalid',String(longName));content.setAttribute('aria-invalid',String(longText));
            save.disabled=!name || !text || longName || longText || Boolean(item && !changed());
        }
        form.oninput=validate;validate();
        form.onsubmit=event=>{
            event.preventDefault();validate();if(save.disabled || !view.open)return;
            if(!guard()){view.close();return;}
            if(own && (!original || localStorage.getItem(copyPrefix+item.id)!==original)){say('预设已在其他窗口修改，请重新打开');return;}
            try{
                const record=writeCopy({id:item?.id,name:title.value.trim(),text:content.value.trim(),category:item?.category},own);
                if(!record)return;view.close();if(!item)switchGroup('mine');else refresh();say('预设提示词已保存');
            }catch(error){say(error.message || '预设提示词保存失败');}
        };
        view.addEventListener('cancel',event=>{if(event.target===view){event.preventDefault();requestClose();}});
        const header=element('div','preset-write-head'),field=element('div','preset-write-name'),body=element('div','preset-write-body'),actions=element('div','preset-write-actions');
        field.append(title);header.append(field,glyphButton('关闭',requestClose,'x'));body.append(content);actions.append(button('取消',requestClose),save);
        form.append(header,body,actions);view.append(form);
        dialog.append(view);view.onclose=()=>view.remove();view.showModal();icons();title.focus();
    }
    const create=button('创建提示词预设',()=>edit(null),'plus');filters.append(create);
    function remove(items){
        const view=element('dialog','preset-detail preset-discard'),heading='删除预设提示词';
        const target=items.length===1?'「'+items[0].name+'」':'已选的 '+items.length+' 个预设提示词';
        const message=element('p','',`确定删除${target}吗？删除后无法恢复。`),actions=element('div','preset-discard-actions');
        message.id='preset-remove-'+crypto.randomUUID();view.setAttribute('aria-label',heading);view.setAttribute('aria-describedby',message.id);
        actions.append(button('取消',()=>view.close()),button('删除',()=>{
            if(guard()){
                for(const item of items){localStorage.removeItem(copyPrefix+item.id);cardsById.delete(item.id);selection.delete(item.id);}
                detail?.close();refresh();say(items.length===1?'已删除':`已删除 ${items.length} 个预设提示词`);
            }
            view.close();
        },null,'preset-remove-confirm'));
        view.append(element('strong','',heading),message,actions);dialog.append(view);view.onclose=()=>view.remove();view.showModal();
    }
    function more(item,inDetail=false){
        const trigger=glyphButton('更多操作',()=>{
            if(menu?.matches(':popover-open')){const same=menu.parentNode===trigger.parentNode;menu.hidePopover();if(same)return;}
            const popup=element('div','preset-card-menu');popup.popover='auto';popup.setAttribute('role','menu');
            function action(label,fn){const entry=button(label,()=>{popup.hidePopover();return fn();});entry.setAttribute('role','menuitem');popup.append(entry);}
            action('复制',async()=>{
                try{await navigator.clipboard.writeText(item.text);say('提示词已复制');}
                catch{say('复制失败，请重试');}
            });
            if(item.group==='official' || item.id.startsWith('copy:'))action('编辑',()=>edit(item));
            if(!inDetail)action('查看',()=>preview(item));
            action(item.group==='official'?'保存为我的':'创建副本',()=>{
                if(!writeCopy(item))return;detail?.close();
                if(item.group==='official'){refresh();say('已保存至我的提示词');}else{switchGroup('mine');say('已创建副本');}
            });
            if(!inDetail)action('添加到画布',()=>use([item.id]));
            if(item.id.startsWith('copy:')){popup.append(element('hr'));action('删除',()=>remove([item]));}
            trigger.after(popup);menu=popup;popup.showPopover({source:trigger});trigger.setAttribute('aria-expanded','true');
            popup.ontoggle=e=>{if(e.newState==='closed'){popup.remove();trigger.setAttribute('aria-expanded','false');if(menu===popup)menu=null;}};
            popup.onkeydown=e=>{const items=[...popup.querySelectorAll('[role=menuitem]')],i=items.indexOf(document.activeElement);
                if(['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();items[(i+items.length+(e.key==='ArrowDown'?1:-1))%items.length].focus();}};
            popup.firstElementChild.focus();
        },'ellipsis','preset-more');trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');return trigger;
    }
    function preview(item) {
        const view=element('dialog','preset-detail prompt-preset-view');detail=view;
        const heading=element('div','preset-preview-head'),title=element('strong'),tools=element('div','preset-preview-tools');
        const scroll=element('div','preset-preview-scroll'),body=element('p'),actions=element('div','preset-preview-actions');
        const nav=(label,glyph,step,cls)=>glyphButton(label,()=>{
            const adjacent=shown[shown.findIndex(c=>c.id===item.id)+step];if(adjacent)draw(adjacent);else say(step<0?'已经是第一个了':'已经是最后一个了');
        },glyph,'preset-detail-step '+cls);
        view.tabIndex=-1;view.setAttribute('closedby','any');
        view.oncancel=e=>{if(busy)e.preventDefault();};
        function closePreview(event){
            view.close();
            if(event.detail>0 && dialog.contains(document.activeElement))document.activeElement.blur();
        }
        heading.append(title,tools);scroll.append(body);actions.append(button('添加到画布',()=>use([item.id]),null,'preset-confirm'));
        view.append(nav('上一个','chevron-left',-1,'previous'),nav('下一个','chevron-right',1,'next'),heading,scroll,actions);
        function draw(card){
            item=card;view.setAttribute('aria-label',item.name);title.textContent=title.title=item.name;body.textContent=item.text;
            tools.replaceChildren(more(item,true),glyphButton('关闭预览',closePreview,'x'));icons();
        }
        draw(item);dialog.append(view);view.addEventListener('close',()=>{view.remove();if(detail===view)detail=null;},{once:true});view.showModal();view.focus({preventScroll:true});
    }
    const dropType='application/x-smart-canvas-prompt-preset';
    const dragEvents=new AbortController();
    let dragging,dragPreview;
    function endDrag(){dragging=null;delete dialog.dataset.dragging;}
    function acceptsDrop(event){
        return dragging && dialog.open && currentOwner()===owner && canDrag() && event.dataTransfer.types.includes(dropType) &&
            !event.target.closest('.popover,[role="menu"],dialog,#canvasOutliers,#emptyViewportHint');
    }
    function refresh() {
        const view=activeGroup();
        tabButtons.forEach((tab,i)=>tab.setAttribute('aria-pressed',String(['mine','official','recent'][i]===view)));
        narrowTabs.forEach((tab,i)=>tab.setAttribute('aria-pressed',String(['mine','official'][i]===view)));
        const needle=(compact()?narrowQuery:fullQuery).trim().toLocaleLowerCase();
        create.hidden=view!=='mine';
        const items=view==='recent'?recent.map(id=>cardsById.get(id)).filter(Boolean):[...cardsById.values()].filter(item=>item.group===view);
        if(view==='mine')items.sort((a,b)=>(b.createdAt || 0)-(a.createdAt || 0));
        shown=items.filter(item=>(item.name+' '+item.text).toLocaleLowerCase().includes(needle));
        if(view==='recent')shown=shown.slice(0,3);
        results.replaceChildren();
        if(compact() && view==='mine' && !needle){
            const tile=button('',()=>edit(null),null,'preset-create-tile'),cover=element('span','preset-create-cover');
            const glyph=element('i');glyph.dataset.lucide='plus';cover.append(glyph);
            tile.append(cover,element('span','','创建提示词预设'));results.append(tile);
        }
        for(const item of shown){
            const article=element('article','preset-card'),cover=element('div','preset-cover');
            const choose=button('',()=>{
                if(selection.has(item.id))selection.delete(item.id);else selection.add(item.id);
                updateSelection();
            },null,'preset-card-main');
            choose.setAttribute('aria-label','选择提示词：'+item.name);
            choose.dataset.presetId=item.id;choose.append(element('span','preset-copy',item.text));
            cover.append(choose);
            const eye=glyphButton('查看提示词：'+item.name,()=>preview(item),'eye','preset-eye');
            const add=button('添加到画布',()=>use([item.id]),null,'preset-quick');
            add.setAttribute('aria-label','添加到画布：'+item.name);cover.append(eye,add);
            const caption=element('div','preset-caption prompt-preset-caption');caption.append(element('span','',item.name),more(item));
            article.append(cover,caption);results.append(article);
            if(compact() && dropTarget && canDrag()){
                article.draggable=true;
                article.ondragstart=event=>{
                    if(busy || !canDrag() || !guard()){event.preventDefault();return;}
                    dragging=item.id;dialog.dataset.dragging='true';event.stopPropagation();
                    event.dataTransfer.effectAllowed='copyMove';event.dataTransfer.setData(dropType,item.id);
                    if(dragPreview.complete && dragPreview.naturalWidth){
                        const rect=cover.getBoundingClientRect(),offset=n=>Math.max(0,Math.min(48,n));
                        event.dataTransfer.setDragImage(dragPreview,offset(event.clientX-rect.left),offset(event.clientY-rect.top));
                    }
                };
                article.ondragend=event=>{
                    endDrag();
                    if(dialog.dataset.pinned!=='true' && !dialog.contains(document.elementFromPoint(event.clientX,event.clientY)))dialog.close();
                };
            }
        }
        if(!results.children.length){
            const empty=element('div','preset-empty'),inbox=sourceGlyph('inbox-empty');
            const label=needle?'没有找到匹配的提示词预设':view==='recent'?'暂无最近使用的提示词预设':view==='mine'?'暂无我的提示词预设':'暂无官方提示词预设';
            empty.append(inbox,element('p','',label));
            if(needle)empty.append(element('small','','换个关键词或筛选条件试试'));
            if(!needle && view==='mine' && !compact())empty.append(button('创建提示词预设',()=>edit(null),'plus'));
            results.append(empty);
        }
        updateSelection();icons();
    }
    function scheduleFilter(){
        clearSearch.hidden=!search.value;clearTimeout(filterTimer);
        if(composing || fullQuery===search.value)return;
        filterTimer=setTimeout(()=>{fullQuery=search.value;selection.clear();refresh();results.scrollTop=0;},300);
    }
    search.oninput=scheduleFilter;
    search.addEventListener('compositionstart',()=>{composing=true;clearTimeout(filterTimer);});
    search.addEventListener('compositionend',()=>{composing=false;scheduleFilter();});
    if(gallery) {
        dialog.classList.toggle('expanded',gallery.expanded);
        top.hidden=filters.hidden=compact();narrow.bar.hidden=!compact();
        dialog.append(narrow.bar);
    }
    if(compact() && dropTarget){
        dragPreview=new Image(48,48);dragPreview.src='/static/images/canvas-directions/preset-text-edit.svg';
        dropTarget.addEventListener('dragover',event=>{if(acceptsDrop(event)){event.preventDefault();event.dataTransfer.dropEffect='copy';}},{signal:dragEvents.signal});
        dropTarget.addEventListener('drop',event=>{
            if(!acceptsDrop(event) || event.dataTransfer.getData(dropType)!==dragging)return;
            event.preventDefault();const ids=selection.has(dragging) && selection.size>1?[...selection]:[dragging];
            endDrag();use(ids,worldPoint(event.clientX,event.clientY));
        },{signal:dragEvents.signal});
    }
    dialog.append(top,filters,results,error,footer);document.body.append(dialog);
    dialog.onclick=e=>{if(e.target===dialog && !busy){const r=dialog.getBoundingClientRect();if(e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom)dialog.close();}};
    dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
    const ownerCheck=()=>guard();window.addEventListener('storage',ownerCheck);
    dialog.addEventListener('close',e=>{if(e.target===dialog){dragEvents.abort();endDrag();clearTimeout(filterTimer);narrow?.cancelPending();window.removeEventListener('storage',ownerCheck);dialog.remove();}});
    refresh();
    if(compact())dialog.show();else dialog.showModal();
    if(!compact())search.focus();
    return dialog;
}
