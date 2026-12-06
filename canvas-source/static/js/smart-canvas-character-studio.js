import {imageRoles,libraryRoles,presetRoles} from './smart-canvas-cast.js';
import {characterPresets,faceRetouch} from './smart-canvas-role-presets.js';
import {makeupReferences,selectedRoleMakeup,studioMakeup} from './smart-canvas-role-makeup.js';
import {rolePreview,roleSliderValues,supportsRolePreview} from './smart-canvas-role-preview.js';
import {roleCarousel} from './smart-canvas-role-carousel.js';
import {roleGrid,roleGridSelection} from './smart-canvas-role-grid.js';
import {roleFilter,roleViewMenu} from './smart-canvas-role-view.js';
import {voiceChoices,voiceSampleUrl,refreshVoices,studioVoicePanel} from './smart-canvas-voices.js';
import {openRoleCreationMenu} from './smart-canvas-role-import.js';
import {roleGenerator} from './smart-canvas-role-generator.js';
import {featureBaseKey,featureLayer,featureOrigin,featurePicker,featureSetting,readFeatures,renderFeatureParts,writeFeatures} from './smart-canvas-role-features.js';

const filters={'性别':['男','女','中性'],'年龄段':['儿童','少年','青年','中年','老年'],'文化区域':['东亚','欧美','中东','非洲','奇幻']};
const positiveAdjustments=new Set([...faceRetouch['皮肤'],'祛黑眼圈','亮眼（左）','亮眼（右）','眉毛增强','祛唇纹','唇妆增强','脸部轮廓流畅','小脸',
    'AI 增高','驼背','长腿','直角肩','小头','瘦肚子','瘦腿','瘦脖子-左','瘦脖子-右','美腰','天鹅颈-左','天鹅颈-右','全身美型']);
const eyeLightLimits=Object.fromEntries(['程度','缩放','旋转','水平位置','垂直位置','水平翻转'].flatMap(kind=>
    ['左','右'].map(side=>['眼神光'+kind+'（'+side+'）',kind==='旋转'?99:kind==='水平翻转'?1:100])));
function eyeLightMaterial(style){
    const ref=style['素材·眼神光'];
    return characterPresets['眼神光'].find(item=>ref?item.image===ref:item.name===style['眼神光']);
}
function eyeLightValue(style,key){
    const defaultIntensity=key.startsWith('眼神光程度') && style['眼神光程度（左）']==null && style['眼神光程度（右）']==null;
    return Math.min(eyeLightLimits[key],Math.max(0,Number(style[key] ?? (defaultIntensity?50:0)) || 0));
}
function initializeEyeLight(style){
    if(style['眼神光程度（左）']==null && style['眼神光程度（右）']==null){
        style['眼神光程度（左）']='50';style['眼神光程度（右）']='50';
    }
}
function eyeLightDescription(style,material){
    const eyes=['左','右'].map(side=>{
        const value=kind=>eyeLightValue(style,'眼神光'+kind+'（'+side+'）');
        const amount=value('程度');
        if(!amount)return side+'眼不添加眼神光';
        const settings=['程度 '+amount+'/100'];
        if(value('缩放'))settings.push('缩放刻度 '+value('缩放')+'/100');
        if(value('旋转'))settings.push('旋转刻度 '+value('旋转')+'/99');
        if(value('水平位置'))settings.push('沿水平方向向右调位，位置刻度 '+value('水平位置')+'/100');
        if(value('垂直位置'))settings.push('沿垂直方向向下调位，位置刻度 '+value('垂直位置')+'/100');
        if(value('水平翻转'))settings.push('将反光图案水平翻转');
        return side+'眼：'+settings.join('，');
    });
    return '参考眼神光素材「'+material.name+'」调整双眼反光。'+eyes.join('；');
}
function clampLegacyAdjustments(style){
    for(const key of positiveAdjustments)if(Number(style[key])<0)style[key]='0';
    if(eyeLightMaterial(style))initializeEyeLight(style);
}
const controls={
    '脸部精修':{...faceRetouch,'皮肤':[...faceRetouch['皮肤'],'祛斑祛痘']},
    '脸部 & 身体特征':{'纹身 & 疤痕':['特征样式','特征描述'],'基本特征':['性别','年龄段','文化区域','物种','气质']},
    '身材塑形':{'体格':['丰胸','AI 增高','驼背','长腿','直角肩','小头','瘦身','瘦肚子','瘦手臂','美臀','瘦腿','瘦脖子-左','瘦脖子-右','美腰','天鹅颈-左','天鹅颈-右','肩膀宽度','全身美型']},
    '服装造型':{'造型':['发型分类','发型','发色','妆容分类','妆容','口红'],'服装':['服装分类','服装风格','上装','下装','配饰'],'AI 生成':['造型描述','造型参考图']},
    '音色音调':{'音色库':['音色','语速','音调描述']}
};
const categories={'发型分类':['现代','古风','民国','仙侠','科幻','民族','儿童'],'妆容分类':['现代','欧美时尚','国潮','特效','儿童'],'服装分类':['现代','古风','仙侠','民国','科幻','礼服','民族']};

export async function generateRoleImage(ui,references,prompt,job,ratio='1:1',model='gpt-image-2.5-flare'){
    if(!job.taskId){
        const reference_images=await Promise.all(references.map(async p=>({name:p.name,kind:'image',role:'reference_image',url:await ui.localAsset(p)})));
        const response=await ui.json('/api/canvas-image-tasks',ui.request('POST',{client_request_id:job.requestId,provider_id:'promo890',model,size:ratio,aspect_ratio:ratio,resolution:'2K',n:1,prompt,reference_images}));
        job.taskId=response.task_id;job.onSubmitted?.();
    }
    for(;;){
        const task=await ui.json('/api/canvas-image-tasks/'+encodeURIComponent(job.taskId));
        if(task.status==='succeeded'){
            const url=task.result?.images?.[0];if(!url)throw Error('未收到角色设定图');
            return url;
        }
        if(['failed','cancelled','interrupted','submission_unknown'].includes(task.status)){
            const error=Object.assign(Error(task.error || '生成角色资产失败'),{taskId:job.taskId});
            if(task.status!=='submission_unknown'){job.fingerprint='';job.taskId='';job.requestId=crypto.randomUUID();}
            throw error;
        }
        await new Promise(resolve=>setTimeout(resolve,1800));
    }
}

async function generateParts(ui,parts,name,settings,state,job){
    const marks=readFeatures(settings);
    const eyeLight=eyeLightMaterial(settings);
    const makeup=selectedRoleMakeup(settings),hasBrow=makeup.some(item=>item.group==='眉毛');
    const visual=Object.entries(settings).filter(([k,v])=>v && v!=='0' && !featureSetting(k) && !Object.hasOwn(eyeLightLimits,k) && !(eyeLight && k==='眼神光') && !(hasBrow && k==='眉毛') && !k.startsWith('妆造·') && !k.startsWith('素材·') && !k.endsWith('分类') && !['造型参考图','角色名称','音色','语速','音调描述'].includes(k)).map(([k,v])=>{
        if(k==='祛斑祛痘')return '淡化脸上的斑点和痘痘，保留正常肤质与面部特征';
        if(!/^-?\d+$/.test(v))return k+' '+v;
        const amount=Math.abs(Number(v));return (amount<30?'轻微':amount<70?'适度':'明显')+(Number(v)<0?'减弱':'增强')+k;
    });
    if(eyeLight)visual.push(eyeLightDescription(settings,eyeLight));
    if(marks.length)visual.push('按角色参考图保留纹身、痣和疤痕的形状与位置：'+marks.map(m=>m.view+'图的'+m.name+'（从左 '+Math.round(m.x)+'%，从上 '+Math.round(m.y)+'%）').join('、'));
    const marked=marks.length?await renderFeatureParts(ui,parts,marks,imageRoles,job.featureCache??=new Map()):parts;
    const references=[...marked,...Object.entries(settings).filter(([k,v])=>(k.startsWith('素材·') || k==='造型参考图') && !(marks.length && k==='素材·特征样式') && !(hasBrow && k==='素材·眉毛') && v.startsWith('/')).map(([key,url])=>({name:key.replace('素材·',''),url}))];
    if(eyeLight && !settings['素材·眼神光'])references.push({name:'眼神光',url:eyeLight.image});
    if(!parts.length)references.push(...marks.map(({name,url})=>({name,url})));
    if(makeup.length){
        const refs=await makeupReferences(ui,makeup,16-references.length,job);
        let next=references.length+1;
        const sheet=refs[0]?.name==='妆容素材参考表';
        for(const item of makeup){
            if(!item.alpha){visual.push(item.group+'不施用妆效');continue;}
            const source=sheet?'末张妆容素材参考表中对应部位':'第'+next+++'张参考图';
            visual.push('按照'+source+'的'+item.group+'「'+item.label+'」调整这一部位'+(item.colorHex?'，色值 '+item.colorHex:'')+'，妆容强度 '+item.alpha+'/100');
        }
        references.push(...refs);
    }
    const prompt='绘制角色设定表「'+name+'」。'+[state,...visual].filter(Boolean).join('，')+
        '。正方形画布等分为四张独立的人物插画，每格仅出现人物和干净背景。左上人物头像，右上完整全身立绘，左下同一角色的四种面部表情，右下同一角色正面、侧面和背面的三视图。保持服饰、发型和身份一致。画面中禁止出现文字、数字、滑杆、图例、边框或界面控件。';
    const fingerprint=JSON.stringify([prompt,references]);
    if(job.fingerprint!==fingerprint){Object.assign(job,{fingerprint,requestId:crypto.randomUUID(),taskId:'',output:null});}
    if(job.output)return job.output;
    const image=new Image();image.src=await generateRoleImage(ui,references,prompt,job);await image.decode();
    job.output=await Promise.all(imageRoles.map(async (part,i)=>{
        const canvas=document.createElement('canvas');canvas.width=Math.floor(image.naturalWidth/2);canvas.height=Math.floor(image.naturalHeight/2);
        canvas.getContext('2d').drawImage(image,(i%2)*canvas.width,Math.floor(i/2)*canvas.height,canvas.width,canvas.height,0,0,canvas.width,canvas.height);
        const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
        return {name:part,url:(await ui.upload(blob,name+'-'+part+'.png')).url};
    }));return job.output;
}

export async function openCharacterStudio(ui,entry,library){
    const {element:E,button:B,icons,add,json,request}=ui;
    const dialog=E('dialog','role-studio');dialog.setAttribute('aria-label','角色造型室');
    let livePreview,voicePanelState,leaveEditor,flushDraft,clearGenerator;
    const flush=()=>flushDraft?.();
    window.addEventListener('pagehide',flush);
    (library?.container || document.body).append(dialog);dialog.onclose=()=>{flush();window.removeEventListener('pagehide',flush);clearGenerator?.();voicePanelState?.playing?.pause();livePreview?.close();dialog.remove();library?.onReturn(tab,dialog.returnValue);};dialog.showModal();
    const official=presetRoles.filter(r=>r.author==='LibTV 官方角色库');
    const viewKey='smart-canvas.role-view.'+(localStorage.getItem('gpt_chat_browser_user') || 'local');
    let tab=library?.source || 'mine',grid=Boolean(library) && localStorage.getItem(viewKey)!=='carousel',gridScrollTop=0,order='desc',chosen='',libraryId='',mine=[],busy=false,term='',activeFilters={},multi=false;const selection=new Set();
    const addedGroupIds=[];
    const err=E('p','studio-message');err.setAttribute('role','status');
    const requestExit=()=>{
        if(busy)return;
        if(leaveEditor){leaveEditor();return;}
        dialog.close('dismiss');entry?.onDismissCreate?.();
    };
    const close=B('',requestExit,'x');close.title='关闭';close.setAttribute('aria-label',library?'关闭':'关闭角色造型室');
    dialog.addEventListener('cancel',e=>{if(e.target===dialog){e.preventDefault();requestExit();}});
    async function load(){const {library}=await json('/api/asset-library');libraryId=library.active_library_id || library.libraries[0]?.id;mine=libraryRoles(library);}
    function picker(label,options,value,change){
        const select=E('select');select.setAttribute('aria-label',label);select.append(new Option(label,''));
        for(const option of options)select.append(new Option(option,option));select.value=value || '';select.onchange=()=>change(select.value);return select;
    }
    function assets(role){
        if(library){library.detail(role);return;}
        const preview=E('dialog','studio-assets'),head=E('header'),x=B('关闭',()=>preview.close(),'x');
        preview.setAttribute('aria-label','角色资产');head.append(E('strong','',role.name+' · 角色资产'),x);preview.append(head);
        for(const part of role.parts){const fig=E('figure'),img=E('img');img.src=part.url;img.alt=part.name;fig.append(img,E('figcaption','',part.name));preview.append(fig);}
        dialog.append(preview);preview.onclose=()=>preview.remove();preview.showModal();icons();
    }
    async function addRoles(roles){if(busy)return;busy=true;try{await add(roles);dialog.close();}catch(e){err.textContent=e.message;}finally{busy=false;}}
    function roleMenu(trigger,choices,centered=false){
        const old=dialog.querySelector('.studio-new-menu');if(old){old.dismiss();return;}
        const menu=E('div','studio-new-menu');menu.setAttribute('role','menu');
        const hide=()=>{dialog.removeEventListener('pointerdown',outside,true);trigger.setAttribute('aria-expanded','false');menu.remove();};menu.dismiss=hide;
        function outside(event){
            if(trigger.contains(event.target)){event.preventDefault();return;}
            if(!menu.contains(event.target))hide();
        }
        dialog.addEventListener('pointerdown',outside,true);
        for(const [title,action,disabled] of choices){
            const b=B(title,()=>{hide();return action();});b.disabled=Boolean(disabled);b.setAttribute('role','menuitem');menu.append(b);
        }
        dialog.append(menu);trigger.setAttribute('aria-expanded','true');const box=trigger.getBoundingClientRect(),rect=dialog.getBoundingClientRect();
        const scale=rect.width/dialog.offsetWidth;
        if(centered)menu.classList.add('studio-save-menu');
        const left=(box.left-rect.left)/scale+(centered?(box.width/scale-menu.offsetWidth)/2:0);
        menu.style.left=Math.max(8,Math.min(left,dialog.offsetWidth-menu.offsetWidth-12))+'px';menu.style.bottom=Math.max(16,(rect.bottom-box.top)/scale+4)+'px';menu.querySelector('button:enabled')?.focus();
        menu.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();hide();trigger.focus();}};
        if(!centered)menu.onfocusout=e=>{if(!menu.contains(e.relatedTarget))hide();};
    }
    function gallery(){
        flush();flushDraft=leaveEditor=null;clearGenerator?.();clearGenerator=null;
        voicePanelState?.playing?.pause();
        livePreview?.close();livePreview=null;
        const header=E('header'),sub=E('div','studio-filter'),body=E('div','studio-gallery'),foot=E('footer');
        const toTab=(key,label)=>{const b=B(label,()=>{if(busy)return;tab=key;chosen='';if(grid)gridScrollTop=0;gallery();});b.setAttribute('aria-pressed',String(tab===key));return b;};
        if(!library)header.append(E('h2','','角色造型室'));
        header.append(toTab('mine',library?'我的角色':'我的角色库'),toTab('official',library?'官方角色':'官方角色库'));
        if(library){
            const controls=E('div','studio-library-controls'),collapse=B('',()=>{if(!busy)dialog.close('collapse');},'minimize-2'),dismiss=B('',requestExit,'x');
            collapse.title='收起';collapse.setAttribute('aria-label','收起素材广场');
            dismiss.title='关闭';dismiss.setAttribute('aria-label','关闭素材广场');
            controls.append(collapse,dismiss);header.append(controls);
        }else header.append(close);
        for(const [key,values] of Object.entries(filters)){
            const picked=activeFilters[key] ||= new Set();
            sub.append(roleFilter(ui,key,values,picked,Boolean(library),paint));
        }
        let viewMenu;
        dialog.onpointerdown=e=>{if(!e.target.closest('details'))sub.querySelectorAll('details[open]').forEach(box=>box.open=false);viewMenu?.dismiss(e.target);};
        let filteredTerm=term;
        const search=E('input');search.type=library?'text':'search';search.placeholder='搜索角色名称或描述';search.setAttribute('aria-label',search.placeholder);search.value=term;
        const multiple=B('多选',()=>{multi=!multi;grid=multi || grid;selection.clear();gallery();});
        function changeView(value){
            if(busy)return;
            if(grid)gridScrollTop=body.scrollTop;
            if(!value){multi=false;selection.clear();}
            grid=value;if(library)localStorage.setItem(viewKey,grid?'grid':'carousel');gallery();
            if(grid)dialog.querySelector('.studio-gallery').scrollTop=gridScrollTop;
        }
        if(library){
            let composing=false,filterTimer;
            const searchBox=E('div','studio-role-search'),find=B('',()=>{setOpen(true);search.focus();},'search');
            const clear=B('',()=>{search.value='';scheduleSearch();search.focus();},'x');
            function setOpen(open){
                searchBox.classList.toggle('open',open);find.setAttribute('aria-expanded',String(open));
                find.setAttribute('aria-hidden',String(open));find.tabIndex=open?-1:0;
            }
            function scheduleSearch(){
                term=search.value;clear.hidden=!term;clearTimeout(filterTimer);
                filterTimer=setTimeout(()=>{if(body.isConnected){filteredTerm=term;paint();}},300);
            }
            find.setAttribute('aria-label',search.placeholder);setOpen(Boolean(term));
            clear.setAttribute('aria-label','清除搜索');clear.hidden=!term;clear.onmousedown=e=>e.preventDefault();
            search.oninput=()=>{if(!composing)scheduleSearch();};
            search.addEventListener('compositionstart',()=>{composing=true;});
            search.addEventListener('compositionend',()=>{composing=false;scheduleSearch();});
            search.onblur=e=>{composing=false;if(!term&&!searchBox.contains(e.relatedTarget))setOpen(false);};
            search.onkeydown=e=>{
                if(composing||e.isComposing||e.keyCode===229)e.stopPropagation();
            };
            searchBox.append(find,search,clear);
            viewMenu=roleViewMenu(ui,{grid,order,changeView,changeOrder:value=>{order=value;gallery();}});
            sub.append(searchBox,viewMenu.root);
        }else{
            search.oninput=()=>{filteredTerm=term=search.value;paint();};
            sub.append(search,multiple);multiple.setAttribute('aria-pressed',String(multi));
            for(const [value,name,glyph] of [[false,'画廊视图','gallery-horizontal-end'],[true,'宫格视图','grid-2x2']]){
                const b=B('',()=>changeView(value),glyph);b.setAttribute('aria-label',name);b.setAttribute('aria-pressed',String(grid===value));sub.append(b);
            }
        }
        const rows=()=>{
            const filtered=(tab==='official'?official:mine).filter(r=>Object.entries(activeFilters).every(([k,v])=>!v.size || v.has(r.styling?.[k]) || (k==='年龄段' && v.has('儿童') && r.styling?.[k]==='幼年')) && [r.name,r.look,r.state,r.description].join(' ').toLowerCase().includes(filteredTerm.trim().toLowerCase()));
            if(library)filtered.sort((a,b)=>(a.createdAtMs-b.createdAtMs)*(order==='asc'?1:-1));
            return filtered;
        };
        function create(css){
            const b=B('创建新角色',()=>openRoleCreationMenu(ui,b,generator,async id=>{
                await load();chosen=id;activeFilters={};term='';multi=false;selection.clear();tabToMine();
            }),'plus',css);
            b.setAttribute('aria-haspopup','menu');return b;
        }
        if(library)sub.append(create('studio-role-create'));
        function quickAction(r,compact=false){
            const ages=B(compact?'':'生成其他年龄版本',()=>roleMenu(ages,['幼年','少年','青年','中年','老年'].map(age=>[age,()=>editor({...r,libraryId:'',styling:{...r.styling,'年龄段':age}},r.name+' · '+age)])),compact?'ellipsis':null);
            ages.setAttribute('aria-label','生成其他年龄版本');ages.setAttribute('aria-haspopup','menu');return ages;
        }
        let firstCarousel=true;
        function paint(){
            const list=rows(),canCreate=tab==='mine' && !term.trim() && !Object.values(activeFilters).some(v=>v.size);
            if(!list.some(r=>r.id===chosen))chosen=canCreate && !grid?'':list[0]?.id || '';const role=list.find(r=>r.id===chosen);
            body.replaceChildren();foot.replaceChildren();body.classList.toggle('grid',grid);
            const footer=r=>{
                foot.replaceChildren();if(!library)foot.append(create());
                if(!r)return;
                const toAdd=multi?list.filter(item=>selection.has(item.id)):[r],insert=B('添加到画布',()=>addRoles(toAdd),'plus',library?'studio-role-insert':'primary');
                insert.disabled=!toAdd.length;foot.append(insert);if(!multi)foot.append(B('编辑角色',()=>editor(r),'pencil',library?'primary':''));
            };
            if(!grid && (canCreate || list.length)){
                const createSlot=library?css=>B('创建新角色',generator,'plus',css):create;
                body.append(roleCarousel(ui,list,chosen,{create:canCreate?createSlot:null,inspect:assets,enter:firstCarousel,quickAction:r=>quickAction(r,true),onSelect:r=>{chosen=r?.id || '';footer(r);}}));
                firstCarousel=false;
                icons();return;
            }
            if(!list.length){if(canCreate)body.append(create('studio-create'));else body.append(E('p','','没有匹配的角色'));}
            if(!grid){footer(role);icons();return;}
            const available=[...mine,...official];
            const toggle=r=>{
                if(busy)return;chosen=r.id;
                if(!multi)addedGroupIds.length=0;
                if(selection.has(r.id))selection.delete(r.id);else selection.add(r.id);
                multi=Boolean(selection.size);refresh();
            };
            const cancel=()=>{if(busy)return;multi=false;selection.clear();refresh();};
            const insert=async roles=>{
                if(busy || !roles.length)return;
                busy=true;refresh();err.textContent='';err.removeAttribute('title');
                try{
                    for(const role of roles){
                        if(!dialog.open || ui.canEdit?.()===false)return;
                        try{
                            addedGroupIds.push(...await add([role],null,true));selection.delete(role.id);refresh();
                        }catch(error){err.title=error.message;}
                    }
                    if(selection.size)err.textContent=selection.size+' 个角色添加失败，请重试';
                    else{dialog.close();ui.focusRoles(addedGroupIds);}
                }finally{busy=false;if(dialog.open)refresh();}
            };
            const remove=roles=>{
                const confirm=E('dialog','role-import-confirm'),actions=E('footer'),message=E('output');
                const back=B('取消',()=>confirm.close()),del=B('删除',async()=>{
                    if(busy)return;busy=true;del.disabled=back.disabled=true;
                    try{
                        for(const r of roles.filter(item=>selection.has(item.id))){await json('/api/asset-library/categories/'+encodeURIComponent(r.id)+'?library_id='+encodeURIComponent(r.libraryId),request('DELETE'));selection.delete(r.id);}
                        confirm.close();
                    }catch(e){message.textContent=e.message;}finally{busy=false;del.disabled=back.disabled=false;await load();multi=Boolean(selection.size);paint();}
                });
                confirm.setAttribute('aria-label','删除角色');actions.append(back,del);confirm.append(E('strong','','删除角色'),E('p','','确定删除已选的 '+roles.length+' 个角色吗？'),message,actions);
                confirm.oncancel=e=>{if(busy)e.preventDefault();};confirm.onclose=()=>confirm.remove();dialog.append(confirm);confirm.showModal();back.focus();
            };
            const cards=roleGrid(ui,list,{selection,isMulti:()=>multi,toggle,inspect:assets,edit:editor,quickAction:r=>quickAction(r,true)});
            const refresh=()=>{
                multiple.setAttribute('aria-pressed',String(multi));cards.refreshSelection();foot.replaceChildren();
                if(multi)foot.append(roleGridSelection(ui,[...selection].map(id=>available.find(r=>r.id===id)).filter(Boolean),{cancel,toggle,insert,remove,busy}));
                else if(tab==='mine' && !library)foot.append(create());
                icons();
            };
            if(list.length)body.append(cards);refresh();
        }
        err.textContent='';dialog.replaceChildren(header,sub,body,err,foot);if(library)dialog.prepend(library.categories);paint();
    }
    function generator(){
        const job={};
        const back=entry?.onBack?()=>{dialog.close('back');entry.onBack();}:entry?null:gallery;
        clearGenerator=roleGenerator(ui,dialog,close,back,async(description,photo,status)=>{
            busy=true;
            try{
                if(photo?.file && !photo.url){status.textContent='正在上传参考图…';photo.url=(await ui.upload(photo.file,photo.name)).url;}
                status.textContent='正在创建角色…';
                const title=description.trim().slice(0,18);
                const style=photo?{'造型参考图':photo.url}:{};
                const items=await generateParts(ui,[],title,style,description,job);
                await load();const names=new Set(mine.map(r=>r.name));let name=title;
                for(let i=2;names.has(name);i++)name=title+' ('+i+')';
                const {category}=await json('/api/asset-library/roles',request('POST',{library_id:libraryId,name,description,styling:style,items}));
                await load();busy=false;editor(mine.find(r=>r.id===category.id),undefined,true);
            }finally{busy=false;}
        });
    }
    function editor(input,initialName,justCreated=false){
        clearGenerator?.();clearGenerator=null;
        const existing=Boolean(input?.libraryId),style={...input?.styling},parts=(input?.parts || []).map(p=>({...p,url:style[featureBaseKey(p.name)] || p.url})),job={featureCache:new Map()};
        const savedFeatures=JSON.stringify(readFeatures(style));
        let selectedFeature=style['当前贴图'] || readFeatures(style).at(-1)?.id || '',generatedFeatures='',editFeatureBase=false;
        const header=E('header'),name=E('input'),main=E('div','studio-workspace'),nav=E('nav'),panel=E('section','studio-fields'),preview=E('div','studio-edit-preview'),foot=E('footer');
        const previewTip=E('span','studio-preview-tooltip','该调整不支持预览，需要生成后生效');
        previewTip.id='studio-preview-tip-'+crypto.randomUUID();previewTip.popover='manual';previewTip.setAttribute('role','tooltip');
        let hintAnchor;
        function closeHint(){
            hintAnchor=null;window.removeEventListener('resize',positionHint);
            if(previewTip.matches(':popover-open'))previewTip.hidePopover();
        }
        function positionHint(){
            if(!hintAnchor || !previewTip.matches(':popover-open'))return;
            const r=hintAnchor.getBoundingClientRect(),bounds=panel.getBoundingClientRect(),box=previewTip.getBoundingClientRect();
            if(r.bottom<=bounds.top || r.top>=bounds.bottom){closeHint();return;}
            const center=r.left+r.width/2,left=Math.max(8,Math.min(center-box.width/2,innerWidth-box.width-8));
            const gap=15; // Tooltip offset (12 px) plus half the 6 px arrow.
            const below=r.top<box.height+gap;
            previewTip.dataset.side=below?'bottom':'top';
            previewTip.style.left=left+'px';previewTip.style.top=(below?r.bottom+gap:r.top-box.height-gap)+'px';
            previewTip.style.setProperty('--arrow-x',Math.max(6,Math.min(center-left,box.width-6))+'px');
        }
        panel.addEventListener('scroll',positionHint);
        previewTip.addEventListener('toggle',()=>{if(!previewTip.matches(':popover-open'))closeHint();});
        const initialStyle=roleSliderValues(style),previewBase={...input?.previewBase};
        for(const part of imageRoles.slice(0,2))previewBase[part]??=initialStyle;
        livePreview=rolePreview();
        const editingVoice=entry?.section==='voice';
        let tab=editingVoice?'音色音调':Object.keys(controls)[0],section='',makeupGroup='eyebrow',voice=input?.voice || '',changedParts=false,view='半身',generated=null,generatedStyle={},confirm,compareButton;
        voicePanelState={tab:voice && !['nova','alloy','onyx'].includes(voice)?'我的音色':'音色库'};
        name.placeholder='角色名称';name.setAttribute('aria-label',name.placeholder);name.maxLength=50;name.value=initialName || (input?input.name+(existing?'':' - 副本'):'');
        header.append(B('返回',async()=>{if(!busy){if(entry)requestExit();else if(!renamePending || await renamePending)gallery();}},'arrow-left'),name,close);
        const state=E('textarea');state.placeholder='角色描述';state.value=input?.description ?? input?.state ?? '';
        const enabled=E('input');enabled.type='checkbox';enabled.checked=!editingVoice;
        const genLabel=E('label');genLabel.append(enabled,document.createTextNode('保存时生成角色资产'));
        const snapshot=(title=name.value)=>JSON.stringify({style,voice,name:title,state:state.value});
        let original=JSON.stringify([snapshot(),parts,previewBase]);
        const draftKey=input?.id && [viewKey,'draft',input.libraryId || 'official',input.id,initialName || ''].join('.');
        clampLegacyAdjustments(style);
        let initial=snapshot();
        let history=[initial],cursor=0,confirmed=initial,timer,dirty=false;
        const portraitPart=p=>p.name===imageRoles[0] || p.name===imageRoles[1];
        const keepOnImageUndo=new Set(['角色名称',...controls['脸部 & 身体特征']['基本特征'],...controls['音色音调']['音色库']]);
        function imageVersion(){
            const images=generated || parts;
            const url=(images.find(p=>p.name===imageRoles[0]) || images.find(p=>p.name===imageRoles[1]))?.url || '';
            const visual=Object.fromEntries(Object.entries(style).filter(([key])=>!keepOnImageUndo.has(key)));
            return structuredClone({url,visual,parts:parts.filter(portraitPart),previewBase,changedParts,generated,generatedStyle,generatedFeatures,confirmed});
        }
        let imageHistory=[imageVersion()],imageCursor=0;
        function recordImage(){
            const next=imageVersion();
            if(next.url===imageHistory[imageCursor].url)return;
            imageHistory.splice(imageCursor+1,Infinity,next);
            if(imageHistory.length>50)imageHistory.splice(1,1);
            imageCursor=imageHistory.length-1;
        }
        const applySnapshot=value=>{const prev=JSON.parse(value);Object.keys(style).forEach(k=>delete style[k]);Object.assign(style,prev.style);clampLegacyAdjustments(style);voice=prev.voice;name.value=prev.name;state.value=prev.state;};
        try{
            const draft=draftKey && JSON.parse(localStorage.getItem(draftKey));
            if(draft?.original===original){
                history=draft.history;cursor=draft.cursor;applySnapshot(history[cursor]);
                selectedFeature=style['当前贴图'] || readFeatures(style).at(-1)?.id || '';
                parts.splice(0,parts.length,...draft.parts);Object.assign(previewBase,draft.previewBase);
                ({changedParts,generated,generatedStyle,confirmed}=draft);generatedFeatures=draft.generatedFeatures || '';dirty=true;
                if(draft.imageHistory?.[draft.imageCursor]){
                    imageHistory=draft.imageHistory;imageCursor=draft.imageCursor;
                }else recordImage();
            }
        }catch{}
        function clearDraft(){clearTimeout(timer);dirty=false;try{if(draftKey)localStorage.removeItem(draftKey);}catch{}}
        flushDraft=()=>{
            clearTimeout(timer);if(!dirty || !draftKey)return;
            const value=snapshot(),pending=history[cursor]!==value;
            try{localStorage.setItem(draftKey,JSON.stringify({original,history:pending?[...history.slice(0,cursor+1),value]:history,cursor:pending?cursor+1:cursor,parts,previewBase,changedParts,generated,generatedStyle,generatedFeatures,confirmed,imageHistory,imageCursor}));}catch{}
        };
        function scheduleDraft(){
            clearTimeout(timer);dirty=changedParts || Boolean(generated) || snapshot()!==initial || imageHistory.length>1;
            if(dirty)timer=setTimeout(flushDraft,350);else clearDraft();
        }
        const liveName=existing && !justCreated && !initialName;
        let renamePending,pendingTitle='',failedName,renamed=false,checkingExit=false;
        function withName(value,title){
            const row=JSON.parse(value);row.name=title;row.style['角色名称']=title;return JSON.stringify(row);
        }
        async function commitName(){
            const title=name.value.trim();
            while(renamePending)if(!await renamePending)return false;
            if(!name.isConnected)return false;
            if(!title || title===input.name){if(name.value.trim()===title)name.value=input.name;scheduleDraft();return true;}
            failedName=undefined;pendingTitle=title;
            renamePending=(async()=>{
                try{
                    const styling={...input.styling,'角色名称':title};
                    const payload={library_id:input.libraryId,expected_version:input.revision ?? 0,styling};
                    const {category}=await json('/api/asset-library/roles/'+encodeURIComponent(input.id),request('PATCH',payload));
                    Object.assign(input,{name:title,styling,revision:category.role_revision});
                    if(!name.isConnected)return true;
                    if(name.value.trim()===title)name.value=title;
                    style['角色名称']=title;
                    const base=JSON.parse(original);base[0]=withName(base[0],title);original=JSON.stringify(base);
                    initial=withName(initial,title);confirmed=withName(confirmed,title);history=history.map(row=>withName(row,title));
                    renamed=true;err.textContent='';scheduleDraft();refreshHistory();return true;
                }catch(e){failedName=title;if(name.isConnected)err.textContent=e.message;return false;}
                finally{renamePending=null;pendingTitle='';}
            })();
            return renamePending;
        }
        leaveEditor=async()=>{
            if(checkingExit || dialog.querySelector('.studio-leave[open]'))return;
            const exit=()=>{if(library?.fromShelfEditor)dialog.close('dismiss');else dialog.close();entry?.onBack?.();if(renamed)entry?.onRenamed?.();};
            const title=name.value.trim();
            if(failedName!==title && (liveName || (justCreated && title && snapshot(input.name)===initial && !changedParts && !generated))){
                checkingExit=true;
                try{if(!await commitName() || !name.isConnected || (title && title!==name.value.trim()))return;}finally{checkingExit=false;}
            }
            if(library && !library.fromShelfEditor && liveName && failedName!==title){gallery();return;}
            if(!dirty){exit();return;}
            const ask=E('dialog','role-import-confirm studio-leave'),actions=E('footer'),label='放弃未保存的修改？';
            ask.setAttribute('role','alertdialog');ask.setAttribute('aria-label',label);
            const cancel=B('取消',()=>ask.close()),discard=B('放弃并关闭',()=>{clearDraft();ask.close();exit();},null,'primary');
            actions.append(cancel,discard);ask.append(E('strong','',label),E('p','','当前角色还有未保存修改，关闭后仍会保留本地草稿。'),actions);
            ask.onkeydown=e=>{
                if(e.key!=='Tab')return;
                if(e.shiftKey?document.activeElement===cancel:document.activeElement===discard){
                    e.preventDefault();(e.shiftKey?discard:cancel).focus();
                }
            };
            ask.onclose=()=>ask.remove();dialog.append(ask);ask.showModal();cancel.focus();
        };
        const visiblePart=items=>items.find(p=>p.name===(view==='半身'?imageRoles[0]:imageRoles[1])) || items[0];
        const usesImageHistory=()=>tab==='脸部精修' || tab==='身材塑形';
        function refreshHistory(){
            const source=visiblePart(parts),base=generated?generatedStyle:previewBase[source?.name] || {},values=roleSliderValues(style);
            const differs=key=>(values[key] || 0)!==(base[key] || 0);
            if(confirm){
                const pendingRetouch=(tab==='脸部精修' || tab==='身材塑形') && Object.values(controls[tab]).flat().some(differs);
                confirm.disabled=busy || !name.value.trim() || (snapshot()===confirmed && !changedParts && !pendingRetouch);
            }
            undo.disabled=usesImageHistory()?imageCursor===0:cursor===0;
            redo.disabled=usesImageHistory()?imageCursor===imageHistory.length-1:cursor===history.length-1;
            if(compareButton){
                compareButton.disabled=!source || (!generated && !readFeatures(style).length && !Object.keys({...base,...values}).some(differs));
            }
        }
        function checkpoint(){
            const next=snapshot();
            if(history[cursor]!==next){history.splice(cursor+1,Infinity,next);cursor++;}
            scheduleDraft();refreshHistory();
        }
        function restore(offset){
            if(usesImageHistory()){
                const frame=structuredClone(imageHistory[imageCursor+=offset]);
                for(const key of Object.keys(style))if(!keepOnImageUndo.has(key))delete style[key];
                Object.assign(style,frame.visual);
                const auxiliary=parts.filter(p=>!portraitPart(p));
                parts.splice(0,parts.length,...frame.parts,...auxiliary);
                for(const key of Object.keys(previewBase))delete previewBase[key];
                Object.assign(previewBase,frame.previewBase);
                ({changedParts,generated,generatedStyle,generatedFeatures,confirmed}=frame);
                if(auxiliary.some(p=>!input?.parts?.some(saved=>saved.name===p.name && saved.url===p.url)))changedParts=true;
                editFeatureBase=false;
            }else applySnapshot(history[cursor+=offset]);
            selectedFeature=style['当前贴图'] || readFeatures(style).at(-1)?.id || '';scheduleDraft();drawPreview();fields();
        }
        const undo=B('撤销',()=>restore(-1),'undo-2'),redo=B('恢复',()=>restore(1),'redo-2');
        panel.addEventListener('change',checkpoint);panel.addEventListener('input',refreshHistory);
        if(liveName){
            let cancelName=false;
            name.onblur=()=>{if(!cancelName)commitName();cancelName=false;};
            name.onkeydown=e=>{
                if(e.isComposing || e.keyCode===229 || !['Enter','Escape'].includes(e.key))return;
                e.preventDefault();e.stopPropagation();
                if(e.key==='Escape'){name.value=pendingTitle || input.name;cancelName=true;scheduleDraft();}
                name.blur();
            };
        }else name.addEventListener('change',checkpoint);
        name.addEventListener('input',refreshHistory);
        for(const node of [panel,name])node.addEventListener('input',scheduleDraft);
        function drawPreview(compare=false){
            const features=readFeatures(style),editing=tab==='脸部 & 身体特征',showGenerated=generated && !compare && !(editing && editFeatureBase) && (!generatedFeatures || generatedFeatures===JSON.stringify(features));
            const inView=features.filter(m=>m.view===view);
            if(!inView.some(m=>m.id===selectedFeature))selectedFeature=inView.at(-1)?.id || '';
            const showSaved=!compare && !editing && !generated && !changedParts && features.length && input?.parts?.some(p=>style[featureBaseKey(p.name)]) && savedFeatures===JSON.stringify(features);
            const displayed=showGenerated?generated:showSaved?input.parts:parts;
            preview.replaceChildren();
            const views=E('div','studio-preview-views');
            for(const key of ['半身','全身']){
                const b=B(key,()=>{view=key;drawPreview();refreshHistory();});b.setAttribute('aria-pressed',String(view===key));views.append(b);
            }
            preview.append(views);
            const img=E('img'),source=visiblePart(displayed);
            if(source){
                img.src=source.url;img.alt=source.name;
                const picture=E('div','studio-live-portrait'),canvas=E('canvas');canvas.hidden=true;canvas.setAttribute('aria-hidden','true');
                picture.append(img,canvas);
                const base=showGenerated?generatedStyle:previewBase[source.name] || {};
                livePreview.show(canvas,img,view,compare?base:style,base);
                if((editing || features.length && !showGenerated && !showSaved) && !compare){
                    const stage=E('div','studio-mark-stage');stage.append(picture);preview.append(stage);
                    const select=id=>{
                        selectedFeature=id;style['当前贴图']=id;scheduleDraft();const url=features.find(m=>m.id===id)?.url;
                        for(const b of panel.querySelectorAll('[data-feature-url]'))b.setAttribute('aria-pressed',String(b.dataset.featureUrl===url));
                    };
                    picture.append(featureLayer({items:inView,portrait:img,selected:selectedFeature,editable:editing,baked:Boolean(showGenerated),editBase:()=>{editFeatureBase=true;drawPreview();},select,
                        commit:()=>{writeFeatures(style,features);checkpoint();},
                        remove:id=>{
                            const index=inView.findIndex(m=>m.id===id);
                            selectedFeature=(inView[index+1] || inView[index-1])?.id || '';
                            if(selectedFeature)style['当前贴图']=selectedFeature;else delete style['当前贴图'];
                            writeFeatures(style,features.filter(m=>m.id!==id));checkpoint();drawPreview();fields();
                        }}));
                }else preview.append(picture);
            }
            for(const label of imageRoles){
                const row=E('label','studio-upload',label),file=E('input');file.type='file';file.accept='image/*';file.setAttribute('aria-label','上传'+label);
                const current=parts.find(p=>p.name===label),shown=displayed.find(p=>p.name===label);if(shown){const thumb=E('img');thumb.src=shown.url;thumb.alt=label;row.prepend(thumb);}
                file.onchange=async()=>{const f=file.files[0];if(!f)return;file.disabled=true;try{const a=await ui.upload(f,f.name);if(!file.isConnected)return;if(current)current.url=a.url;else parts.push({name:label,url:a.url});if(imageRoles.slice(0,2).includes(label))previewBase[label]={};generated=null;changedParts=true;recordImage();scheduleDraft();drawPreview();refreshHistory();}catch(e){err.textContent=e.message;}finally{file.disabled=false;}};
                row.append(file);preview.append(row);
            }
        }
        function fields(){
            closeHint();
            voicePanelState.playing?.pause();
            nav.replaceChildren();panel.replaceChildren();confirm=null;
            for(const title of Object.keys(controls)){const b=B(title,()=>{tab=title;section='';view=['脸部精修','脸部 & 身体特征'].includes(tab)?'半身':'全身';drawPreview();fields();});b.setAttribute('aria-pressed',String(title===tab));nav.append(b);}
            const sections=controls[tab];if(!Object.hasOwn(sections,section))section=Object.keys(sections)[0];const switches=E('div','studio-section-tabs');
            if(Object.keys(sections).length>1){for(const key of Object.keys(sections)){const b=B(key,()=>{section=key;fields();});b.setAttribute('aria-pressed',String(section===key));switches.append(b);}panel.append(switches);}
            const isMakeup=tab==='脸部精修' && section==='妆造';
            if(isMakeup)panel.append(studioMakeup({E,B,icons,style,selectedGroup:makeupGroup,onGroup:key=>{makeupGroup=key;},commit:checkpoint,previewHint}));
            const fieldKeys=isMakeup?[]:sections[section].flatMap(key=>key==='眼神光' && eyeLightMaterial(style)?[key,...Object.keys(eyeLightLimits)]:[key]);
            for(const key of fieldKeys){
                if(key==='眼神光'){
                    const selected=eyeLightMaterial(style);
                    const title=E('legend','studio-retouch-caption',key);title.append(previewHint());
                    const group=E('fieldset','studio-eye-light');group.append(title);
                    for(const option of [null,...characterPresets[key]]){
                        const label=option?.name || '无';
                        const card=B('',()=>{
                            if(option){
                                style[key]=option.name;style['素材·眼神光']=option.image;
                                initializeEyeLight(style);
                            }else{
                                delete style[key];delete style['素材·眼神光'];
                                for(const property of Object.keys(eyeLightLimits))delete style[property];
                            }
                            checkpoint();fields();
                            panel.querySelector('.studio-eye-light button[aria-pressed=true]')?.focus({preventScroll:true});
                        });
                        const thumb=E('span','studio-eye-light-thumb');
                        if(option){
                            const img=E('img');img.src=option.image;img.alt='';img.loading='lazy';img.draggable=false;thumb.append(img);
                        }else{const glyph=E('i');glyph.dataset.lucide='eye';thumb.append(glyph);}
                        card.setAttribute('aria-label',label);card.setAttribute('aria-pressed',String((selected || null)===option));
                        card.append(thumb,E('span','',label));group.append(card);
                    }
                    panel.append(group);continue;
                }
                if(key==='特征样式'){
                    const features=readFeatures(style);
                    panel.append(featurePicker({ui,presetsKey:viewKey+'.feature-images',items:features,selectedUrl:features.find(m=>m.id===selectedFeature)?.url,
                        onAdd:({name,url})=>{
                            const mark={id:crypto.randomUUID(),name,url,view,...featureOrigin(preview.querySelector('.studio-live-portrait>img')),scale:name==='痣'?.5:2.2,rotation:0};
                            selectedFeature=mark.id;style['当前贴图']=mark.id;writeFeatures(style,[...readFeatures(style),mark]);checkpoint();drawPreview();fields();
                        },onError:message=>{err.textContent=message;}}));continue;
                }
                if(key==='特征描述' && style['特征样式']!=='自定义')continue;
                const kind={'发型':'发型','妆容':'妆容','服装风格':'服装'}[key];
                const catalog=kind?characterPresets[kind+'-'+(style[kind+'分类'] || '现代')]:characterPresets[key];
                const options=catalog || (categories[key] || []).map(name=>({name}));
                if(options.length){
                    const group=E('fieldset','studio-preset-options');group.append(E('legend','',key));
                    for(const option of options){const ref='素材·'+key;
                        const selected=option.image?style[ref]===option.image:(style[key] || (categories[key]?'现代':''))===option.name;
                        const b=B(option.name,()=>{
                        if(selected && !categories[key]){delete style[key];delete style[ref];}
                        else{style[key]=option.name;if(option.image)style[ref]=option.image;else delete style[ref];}
                        checkpoint();fields();});
                        if(option.image){const thumb=E('img');thumb.alt='';thumb.src=option.image;thumb.loading='lazy';b.prepend(thumb);b.classList.add('studio-swatch');}
                        b.setAttribute('aria-pressed',String(selected));group.append(b);}
                    panel.append(group);continue;
                }
                if(key==='造型参考图'){
                    const row=E('label','studio-upload','上传造型参考图'),file=E('input');file.type='file';file.accept='image/*';file.setAttribute('aria-label','上传造型参考图');
                    if(style[key]){const thumb=E('img');thumb.alt='造型参考图';thumb.src=style[key];row.prepend(thumb);}
                    file.onchange=async()=>{if(!file.files.length)return;try{const a=await ui.upload(file.files[0],file.files[0].name);style[key]=a.url;checkpoint();fields();}catch(e){err.textContent=e.message;}};
                    row.append(file);panel.append(row);if(style[key])panel.append(B('移除参考图',()=>{delete style[key];checkpoint();fields();}));continue;
                }
                const row=E('label','studio-control',key);let control;
                if(key==='音色'){
                    control=E('select');control.setAttribute('aria-label',key);control.add(new Option(key,''));
                    for(const [id,title] of Object.entries(voiceChoices()))control.add(new Option(title,id));
                    control.value=voice;control.onchange=()=>{voice=control.value;checkpoint();fields();};
                }
                else if(key==='语速'){control=picker(key,['0.5','0.75','1','1.25','1.5','2'],style[key] || '1',v=>{
                    style[key]=v || '1';const sample=panel.querySelector('audio');if(sample)sample.playbackRate=Number(style[key]);
                });}
                else if(filters[key])control=picker(key,key==='年龄段' && style[key]==='幼年'?['幼年',...filters[key]]:filters[key],style[key],v=>{style[key]=v;});
                else if(key==='发色' || key==='口红'){
                    control=E('input');control.type='color';control.value=/^#[0-9a-f]{6}$/i.test(style[key] || '')?style[key]:key==='发色'?'#25201c':'#b86c71';
                    control.oninput=()=>{style[key]=control.value;};
                }
                else if(['脸部精修','身材塑形'].includes(tab)){
                    row.classList.add('studio-retouch');
                    const caption=E('span','studio-retouch-caption',key);row.replaceChildren(caption);
                    if(!supportsRolePreview(key))caption.append(previewHint());
                    control=E('input');control.setAttribute('aria-label',key);
                    const eyeLimit=eyeLightLimits[key];
                    if(key==='祛斑祛痘' || eyeLimit===1){
                        control.type='checkbox';control.setAttribute('role','switch');control.checked=Number(style[key])>0;
                        control.oninput=()=>{style[key]=control.checked?String(eyeLimit || 100):'0';};row.append(control);
                    }else{
                        control.type='range';control.min=(eyeLimit || positiveAdjustments.has(key))?0:-100;control.max=eyeLimit || 100;
                        control.value=eyeLimit?eyeLightValue(style,key):Number(style[key] || 0);
                        const output=E('output'),track=E('span','studio-retouch-track'),dot=E('span','studio-retouch-dot');
                        dot.setAttribute('aria-hidden','true');track.append(control,dot);row.append(output,track);
                        const sync=()=>{const fraction=(+control.value-control.min)/(control.max-control.min);
                            output.value=control.value;track.style.setProperty('--fraction',fraction);track.style.setProperty('--fill',fraction*100+'%');};
                        sync();control.oninput=()=>{style[key]=control.value;sync();if(!eyeLimit)livePreview.update();};
                        control.onpointerdown=()=>row.classList.add('dragging');
                        control.onpointerup=control.onpointercancel=control.onblur=()=>row.classList.remove('dragging');
                    }
                    panel.append(row);continue;
                }else{control=E('input');control.value=style[key] || '';control.maxLength=130;control.oninput=()=>{style[key]=control.value.trim();};}
                control.setAttribute('aria-label',key);row.append(control);panel.append(row);
            }
            if(tab==='脸部 & 身体特征' && section==='基本特征')panel.append(state);
            if(tab==='音色音调'){
                const select=({id})=>{voice=id;checkpoint();fields();};
                const description=[style['音调描述'],style['性别'],style['年龄段'],state.value].filter(Boolean).join('，') || '自然清晰的中文旁白';
                panel.prepend(studioVoicePanel({E,B,icons,voice,state:voicePanelState,onSelect:select,defaults:{name:name.value.trim()+'的音色',description}}));
                if(voiceSampleUrl(voice)){
                    const sample=E('audio');sample.controls=true;sample.preload='metadata';sample.src=voiceSampleUrl(voice);
                    sample.playbackRate=Number(style['语速']) || 1;sample.setAttribute('aria-label','试听角色音色');panel.append(sample);
                }
            }
            if(tab!=='音色音调'){
                confirm=B('确认生成',async()=>{
                    if(busy)return;
                    if(!name.value.trim()){name.focus();err.textContent='请输入角色名称';return;}
                    busy=true;const buttons=[...dialog.querySelectorAll('button,input,select,textarea')];buttons.forEach(b=>b.disabled=true);
                    try{err.textContent='正在生成角色预览…';generated=await generateParts(ui,parts,name.value.trim(),style,state.value.trim(),job);generatedFeatures=JSON.stringify(readFeatures(style));editFeatureBase=false;generatedStyle=roleSliderValues(style);confirmed=snapshot();recordImage();scheduleDraft();drawPreview();fields();err.textContent='';}
                    catch(e){err.textContent=e.message;}finally{busy=false;buttons.forEach(b=>b.disabled=false);refreshHistory();}
                });
                panel.append(confirm);
            }
            nav.append(undo,redo);
            compareButton=B('按住对比',()=>{});
            compareButton.onpointerdown=e=>{compareButton.setPointerCapture(e.pointerId);drawPreview(true);};
            compareButton.onpointerup=compareButton.onpointercancel=()=>drawPreview();
            compareButton.onkeydown=e=>{if(e.key===' ' || e.key==='Enter'){e.preventDefault();if(!e.repeat)drawPreview(true);}};
            compareButton.onkeyup=e=>{if(e.key===' ' || e.key==='Enter')drawPreview();};
            nav.append(compareButton);
            refreshHistory();icons();
        }
        function previewHint(){
            const hint=E('span','studio-preview-help','i');
            hint.setAttribute('role','img');hint.tabIndex=0;hint.setAttribute('aria-label',previewTip.textContent);hint.setAttribute('aria-describedby',previewTip.id);
            function show(){
                hintAnchor=hint;previewTip.showPopover({source:hint});positionHint();window.addEventListener('resize',positionHint);
            }
            hint.onpointerenter=e=>{if(e.pointerType==='mouse')show();};
            hint.onpointerleave=()=>{if(hintAnchor===hint && !hint.matches(':focus-visible'))closeHint();};
            hint.onpointerdown=e=>{if(e.pointerType==='touch'){e.preventDefault();closeHint();}};
            hint.onfocus=()=>{if(hint.matches(':focus-visible'))show();};
            hint.onblur=()=>{if(hintAnchor===hint)closeHint();};
            hint.onclick=e=>e.preventDefault();return hint;
        }
        async function save(toCanvas,replace){
            if(busy)return;if(!name.value.trim()){name.focus();err.textContent='请输入角色名称';return;}
            if(!parts.length && !generated && !enabled.checked){err.textContent='请上传角色资产或勾选生成角色资产';return;}
            const controls=[...dialog.querySelectorAll('button:enabled,input:enabled,select:enabled,textarea:enabled')];
            busy=true;controls.forEach(el=>el.disabled=true);
            try{
                while(liveName && renamePending)if(!await renamePending && replace)return;
                const title=name.value.trim();
                if(!replace || enabled.checked)await load();
                if(replace && enabled.checked){
                    const latest=mine.find(role=>role.id===input.id && role.libraryId===input.libraryId);
                    if(!latest)throw Error('角色造型不存在');
                    if(latest.revision!==(input.revision ?? 0))throw Error('角色已在其他位置更新');
                }
                err.textContent=enabled.checked?'正在生成角色资产…':'正在保存…';
                const marks=readFeatures(style),featureState=JSON.stringify(marks);
                const keepGenerated=generated && (!generatedFeatures || generatedFeatures===featureState);
                let items=enabled.checked?await generateParts(ui,parts,title,style,state.value.trim(),job):keepGenerated?generated:null;
                const baked=enabled.checked?roleSliderValues(style):keepGenerated?generatedStyle:null;
                const styling={...style,'角色名称':title};
                if(!items && (!replace || changedParts || featureState!==savedFeatures)){
                    const reuseSaved=!changedParts && featureState===savedFeatures && input?.parts?.some(p=>style[featureBaseKey(p.name)]);
                    const marked=reuseSaved?input.parts:await renderFeatureParts(ui,parts,marks,imageRoles,job.featureCache);
                    items=await Promise.all(marked.map(async p=>({name:p.name,url:await ui.localAsset(p)})));
                }
                if(items)for(const part of parts){
                    const affected=marks.some(m=>(parts.find(p=>p.name===imageRoles[m.view==='半身'?0:1]) || parts[0])===part);
                    const key=featureBaseKey(part.name);if(affected)styling[key]=part.url;else delete styling[key];
                }
                const payload={name:title,library_id:input?.libraryId || libraryId,look:input?.look || '基础造型',state:input?.state,description:state.value.trim(),voice,styling,
                    ...(replace?{expected_version:input.revision ?? 0}:{}),
                    preview_base:baked?Object.fromEntries(imageRoles.slice(0,2).map(part=>[part,baked])):previewBase,...(items?{items}:{})};
                const {category}=await json('/api/asset-library/roles'+(replace?'/'+encodeURIComponent(input.id):''),request(replace?'PATCH':'POST',payload));
                clearDraft();
                const saved=libraryRoles({libraries:[{id:payload.library_id,categories:[category]}]})[0];
                chosen=saved.id;
                const index=mine.findIndex(role=>role.id===chosen && role.libraryId===saved.libraryId);
                if(index<0)mine.push(saved);else mine[index]=saved;
                function showSaved(retry=false){
                    activeFilters={};term='';selection.clear();addedGroupIds.length=0;multi=retry&&grid;
                    if(multi)selection.add(saved.id);
                    tabToMine();
                }
                if(toCanvas){
                    try{await add([saved]);}
                    catch(error){
                        const message='角色已保存，添加到画布失败：'+error.message;
                        if(entry){dialog.close();await entry.onSaved(saved,false,message);}
                        else{showSaved(true);err.textContent=message;}
                        return;
                    }
                }
                if(entry || toCanvas)dialog.close();else showSaved();
                if(entry)await entry.onSaved(saved,toCanvas);
            }catch(e){
                err.textContent=e.message;
                if(replace && e.message==='角色已在其他位置更新'){
                    const recover=B('加载最新版',()=>{
                        const ask=E('dialog','role-import-confirm studio-leave'),actions=E('footer');
                        ask.setAttribute('role','alertdialog');ask.setAttribute('aria-label','加载最新版');
                        actions.append(B('另存为新角色',()=>{ask.close();return save(toCanvas,false);}),
                            B('加载最新版',async()=>{
                                try{
                                    await load();
                                    const latest=mine.find(role=>role.id===input.id && role.libraryId===input.libraryId);
                                    if(!latest)throw Error('角色造型不存在');
                                    ask.close();clearDraft();voicePanelState?.playing?.pause();livePreview?.close();editor(latest);
                                }catch(error){ask.close();err.textContent=error.message;}
                            },null,'primary'));
                        ask.append(E('strong','','加载最新版'),E('p','','加载最新版会丢弃当前未保存草稿，是否继续？'),actions);
                        ask.onclose=()=>ask.remove();dialog.append(ask);ask.showModal();
                    });
                    err.append(' ',recover);
                }
            }
            finally{busy=false;controls.forEach(el=>el.disabled=false);}
        }
        main.append(nav,preview,panel,previewTip);foot.append(genLabel);
        for(const [label,toCanvas] of [['保存',false],['保存并添加到画布',true]]){
            const directCopy=entry?.officialPencil && !toCanvas;
            const control=B(label,()=>{
                if(justCreated)return save(toCanvas,true);
                if(directCopy)return save(false,false);
                const choices=[];
                if(input?.id && !initialName)choices.push(['更新当前角色',()=>save(toCanvas,true),!existing]);
                choices.push(['保存为新角色',()=>save(toCanvas,false)]);
                roleMenu(control,choices,true);
            },null,toCanvas?'primary':'');
            if(!justCreated && !directCopy){control.setAttribute('aria-haspopup','menu');control.setAttribute('aria-expanded','false');}
            foot.append(control);
        }
        err.textContent='';dialog.replaceChildren(header,main,err,foot);drawPreview();fields();
    }
    function tabToMine(){tab='mine';gallery();}
    try{await Promise.all([load(),refreshVoices().catch(()=>{})]);}catch(e){gallery();err.textContent=e.message;return;}
    if(entry){if(entry.role)editor(entry.role);else generator();}else gallery();
}
