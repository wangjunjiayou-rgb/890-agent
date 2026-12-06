import {batchState,recognizeAssets,storyboardDraftPrompt} from './smart-canvas-script-batch.js';
import {bindLegacyShotReorder,legacyTextField,legacyRoleSlots,legacyRoleText,legacyShotControls} from './smart-canvas-script-legacy.js';
import {confirmCanvasDelete as confirmCanvasAction} from './smart-canvas-tabs.js';
const commonFields=[['size','景别'],['lighting','光影氛围'],['dialogue','对白·旁白'],['sound','音效'],['camera','运镜']];

function composeShotPrompts(shot){
    const clean=value=>String(value??'').trim().replace(/\s+/g,' ');
    const sentence=value=>/[。！？.!?]$/.test(value)?value:value+'。';
    const field=(name,text)=>text?name+'：'+sentence(text):'';
    const labels=role=>shot.assets.filter(a=>a.role===role).map(a=>'@'+clean(a.title)).join('，');
    const fields=shot.fields,seconds=shot.duration+' 秒',size=clean(fields['景别']),dialogue=clean(fields['对白·旁白']);
    const common=[field('画面内容',clean(shot.description)),field('角色',labels('角色')),field('场景',labels('场景')),field('道具',labels('道具'))];
    const lighting=field('光影氛围',clean(fields['光影氛围'])),camera=field('运镜',clean(fields['运镜']));
    const audio=[dialogue?'对白与旁白：\n- '+sentence(dialogue):'',field('声音',clean(fields['音效']))];
    return {
        image:[field('镜头规格',[size,seconds].filter(Boolean).join('，')),...common,lighting,camera,...audio].filter(Boolean).join('\n\n'),
        motion:[field('时序规格',seconds),...common,camera,...audio,field('景别',size),lighting].filter(Boolean).join('\n\n')
    };
}

export function scriptReferenceSources(script,graph){
    const linked=new Set(graph.connections.filter(e=>e.to===script.id).map(e=>e.from));
    return graph.nodes.filter(n=>n.url && ['image','director'].includes(n.type))
        .map(({id,title,url,roleAsset,scriptBatchOwner})=>({id,title:roleAsset?[roleAsset.character,roleAsset.look,roleAsset.use].filter(Boolean).join(' · '):title,url,roleAsset,linked:linked.has(id) && scriptBatchOwner!==script.id}));
}

export function scriptBatchSetup(script,graph){
    const sources=scriptReferenceSources(script,graph),byId=new Map(sources.map(s=>[s.id,s]));
    const definitions=new Map((script.scriptAssets || []).map(a=>[a.id,a])),required=new Set(definitions.keys());
    const inherited=sources.filter(s=>s.linked).map(s=>({id:s.id,role:'角色'}));
    let promptsReady=true;
    const rows=(script.shots || []).map((description,i)=>{
        const detail=script.shotFields?.[i] || {},refs=[],seen=new Set();
        for(const ref of detail.assetRefs ?? inherited){
            if(seen.has(ref.id))continue;
            seen.add(ref.id);required.add(ref.id);
            const source=byId.get(ref.id);
            if(source)refs.push({id:ref.id,url:source.url,title:definitions.get(ref.id)?.name || source.title,role:ref.role || '角色'});
        }
        if(!detail.finalPrompt?.trim() || !detail.motionPrompt?.trim())promptsReady=false;
        return {id:detail.shotId || 'row-'+i,number:i+1,description,imagePrompt:detail.finalPrompt || '',motionPrompt:detail.motionPrompt || '',duration:Number(detail.duration) || 5,refs};
    });
    const missing=[];
    if(!rows.length || rows.some(row=>!row.description?.trim()))missing.push('「确认镜头」— 至少 1 条镜头有画面内容');
    if(!required.size || [...required].some(id=>!byId.has(id)))missing.push('「准备资产」— 为角色 / 场景 / 道具准备形象图');
    if(!rows.length || !promptsReady)missing.push('「合成提示词」— 每镜生成分镜与视频运动提示词');
    if(!rows.length)missing.push('至少保留 1 个镜头');
    return {rows,reason:missing.length?'开始批量生成前，请先完成：\n'+missing.map((s,i)=>(i+1)+'. '+s).join('\n'):''};
}

export function editScriptNodeTitle(label,name,rename){
    if(label.querySelector('input'))return;
    const text=label.lastChild,input=document.createElement('input');
    input.value=name;input.maxLength=120;input.setAttribute('aria-label','重命名脚本节点');
    input.onpointerdown=e=>e.stopPropagation();
    input.onkeydown=e=>{
        e.stopPropagation();
        if(e.isComposing)return;
        if(e.key==='Escape')input.value=name;
        if(e.key==='Escape' || e.key==='Enter'){e.preventDefault();input.blur();}
    };
    input.onblur=()=>{
        const value=input.value.trim();
        input.replaceWith(text);
        if(value && value!==name)rename(value);
    };
    text.replaceWith(input);input.focus();input.select();
}

export function editScriptShots(node,{element,button,changed,makeDraft,makeSpeech,availableAssets,sourceVideo,uploadAsset,synthesize,ask,runBatch,getNode}){
    const dialog=element('dialog','shots-dialog script-shots'),head=element('form'),scroll=element('div','shot-table-scroll'),table=element('table'),header=element('thead'),rows=element('tbody');
    const close=element('button','','关闭');
    head.method='dialog';head.append(element('strong','','确认镜头'),close);
    dialog.addEventListener('cancel',event=>{if(close.disabled)event.preventDefault();});
    const legacy=node.scriptVersion==='legacy',fields=legacy?[...commonFields,['emotion','表情'],['props','道具']]:commonFields;
    const columns=[],labels=element('tr');
    header.append(labels);table.append(header,rows);scroll.append(table);
    const shots=node.shots || (node.prompt || '').split('\n').map(v=>v.trim()).filter(Boolean);
    if(!node.shots && !shots.length)shots.push('');
    const details=shots.map((_,i)=>({shotId:crypto.randomUUID(),...node.shotFields?.[i]}));
    const save=()=>{node.shots=shots;node.shotFields=details;changed();};
    function moveShot(from,to){
        const [shot]=shots.splice(from,1),[detail]=details.splice(from,1);
        shots.splice(to,0,shot);details.splice(to,0,detail);save();refresh();
    }
    if(legacy)bindLegacyShotReorder(rows,moveShot);
    const legacyTools=legacy?legacyShotControls(node,columns,table,element,button,save):null;
    if(legacy)table.addEventListener('change',()=>legacyTools.apply());
    const combined=i=>[shots[i],...fields.filter(([key])=>details[i][key]).map(([key,label])=>label+'：'+details[i][key])].filter(Boolean).join('\n');
    const tabs=element('div','script-stage-tabs'),body=element('section','script-stage-body'),footer=element('div','script-stage-footer');
    let stage=0,shotIndex=0,busy=false,refreshBatchVideo,refreshAssetCount;
    const selection=new Set(),roles=['角色','场景','道具'];
    function progress(id,prefix=''){
        const item=element('small','script-batch-progress',prefix+batchState(getNode(id)));
        item.dataset.draft=id;item.dataset.prefix=prefix;return item;
    }
    function sourceList(){
        const sources=availableAssets();
        for(const a of node.scriptAssets || []){
            if(a.enabled && !sources.some(s=>s.id===a.id))sources.push({id:a.id,title:a.name,url:'',linked:false});
        }
        return sources;
    }
    function refs(i,includePending=false){
        const sources=sourceList();
        const stored=details[i].assetRefs ?? sources.filter(asset=>asset.linked).map(asset=>({id:asset.id,role:'角色'}));
        return stored.flatMap(ref=>{const source=sources.find(asset=>asset.id===ref.id);return source && (source.url || includePending)?[{...source,roleAsset:ref.roleAsset || source.roleAsset,role:ref.role}]:[];});
    }
    function draft(i,prompt){save();makeDraft(i,prompt,refs(i).map(v=>v.id));dialog.close();}
    function refresh(){
        rows.replaceChildren();
        const sources=legacy?sourceList():[],byId=new Map(sources.map(source=>[source.id,source]));
        const inherited=sources.filter(source=>source.linked).map(source=>({id:source.id,role:'角色'}));
        const cast=legacy?details.map(detail=>legacyRoleSlots(detail,(detail.assetRefs ?? inherited)
            .filter(ref=>ref.role==='角色').map(ref=>({...byId.get(ref.id),...ref})))):[];
        const roleCount=legacy?cast.reduce((max,row)=>Math.max(max,row.length),1):0;
        const actorLabels=Array.from({length:roleCount},(_,i)=>['角色'+(i+1),'角色描述'+(i+1),'角色图'+(i+1)]).flat();
        columns.splice(0,columns.length,'镜号','时长','画面描述',...actorLabels,...(legacy && sourceVideo?['视频参考图']:[]),
            ...fields.map(([,name])=>name),'最终提示词',...(legacy?['视频提示词']:[]),'操作');
        labels.replaceChildren(...columns.map(name=>element('th','',name)));
        const total=details.reduce((sum,d)=>sum+(Number(d.duration)||5),0);
        let elapsed=0;
        shots.forEach((shot,i)=>{
            const row=element('tr','shot-row'),detail=details[i],final=element('input');
            function cell(child){const td=element('td');td.append(child);row.append(td);}
            function sync(){final.placeholder=combined(i) || '待生成提示词';save();}
            const number=element('span',legacy?'legacy-shot-number':'',String(i+1));
            if(legacy){
                const grip=element('span','legacy-shot-grip');
                grip.draggable=true;grip.tabIndex=0;grip.title='拖拽以重排镜头';grip.setAttribute('role','button');
                grip.setAttribute('aria-label','镜头 '+(i+1)+' 重新排序');grip.setAttribute('aria-keyshortcuts','ArrowUp ArrowDown');
                number.prepend(grip);
            }
            cell(number);
            const seconds=element('input');seconds.type='number';seconds.min='0.1';seconds.step='0.1';
            seconds.setAttribute('aria-label','镜头 '+(i+1)+' 时长');seconds.value=detail.duration || 5;
            seconds.onchange=()=>{detail.duration=Number(seconds.value)>0?Number(seconds.value):5;seconds.value=detail.duration;save();if(legacy && sourceVideo)refresh();};cell(seconds);
            const shotLabel='镜头 '+(i+1);
            if(legacy){
                cell(legacyTextField(element,shotLabel,'画面描述',shot,value=>{shots[i]=value;sync();legacyTools.apply();}));
            }else{
                const editor=element('textarea');editor.value=shot;editor.setAttribute('aria-label',shotLabel);
                editor.oninput=()=>{shots[i]=editor.value;sync();};cell(editor);
            }
            for(let column=0;column<roleCount;column++){
                const ref=cast[i][column],id=ref?.id,definition=id?node.scriptAssets?.find(a=>a.id===id):null;
                const text=id?legacyRoleText(detail,id,ref.roleAsset,definition,ref.title):ref?.unlinkedText || {};
                for(const [key,label] of [['name','角色名'],['description','角色描述']]){
                    cell(legacyTextField(element,'镜头 '+(i+1)+' 角色'+(column+1)+' '+label,label,text[key] ?? '',value=>{
                        if(id)detail.legacyRoleText={...detail.legacyRoleText,[id]:{...detail.legacyRoleText?.[id],[key]:value}};
                        else{
                            const unlinked=detail.legacyUnlinkedRoles ??= [];
                            const update={...unlinked[column],[key]:value};
                            unlinked[column]=update.name || update.description?update:null;
                            if(!unlinked[column]){save();refresh();return;}
                        }
                        save();legacyTools.apply();
                    }));
                }
                const role=element('span','legacy-shot-role');
                if(ref?.url){const portrait=element('img');portrait.alt='';portrait.src=ref.url;role.append(portrait);}
                cell(role);
            }
            if(legacy && sourceVideo){
                const preview=element('video','legacy-shot-reference');
                const fraction=(elapsed+(Number(detail.duration)||5)/2)/total;
                elapsed+=Number(detail.duration)||5;
                preview.muted=true;preview.playsInline=true;preview.preload='metadata';
                preview.setAttribute('aria-label','镜头 '+(i+1)+' 原片参考图');
                preview.title='按镜头时长定位原片参考画面';
                preview.onloadedmetadata=()=>{if(Number.isFinite(preview.duration))preview.currentTime=preview.duration*fraction;};
                preview.src=sourceVideo.url;cell(preview);
            }
            for(const [key,label] of fields){
                const field=element('input');field.value=detail[key] || '';field.placeholder='+';
                field.setAttribute('aria-label','镜头 '+(i+1)+' '+label);field.oninput=()=>{detail[key]=field.value;sync();};cell(field);
            }
            final.setAttribute('aria-label','镜头 '+(i+1)+' 最终提示词');final.value=detail.finalPrompt || '';final.placeholder=combined(i) || '待生成提示词';
            final.oninput=()=>{detail.finalPrompt=final.value;save();};cell(final);
            if(legacy){
                const motion=element('input');motion.setAttribute('aria-label','镜头 '+(i+1)+' 视频提示词');motion.value=detail.motionPrompt || '';
                motion.oninput=()=>{detail.motionPrompt=motion.value;save();};cell(motion);
            }
            const actions=element('div','shot-actions');
            const up=button('上移',()=>moveShot(i,i-1));up.disabled=!i;
            actions.append(up,button('移除',()=>{shots.splice(i,1);details.splice(i,1);save();refresh();}),button('建图片草稿',()=>{
                const prompt=final.value.trim() || combined(i).trim();if(!prompt)throw Error('请先填写镜头内容');
                draft(i,prompt);
            }));cell(actions);rows.append(row);
        });
        legacyTools?.apply();
    }
    function prepare(){
        if(!shots.length){body.append(element('p','','暂无镜头'));return;}
        shotIndex=Math.min(shotIndex,shots.length-1);
        const chooseShot=element('select');chooseShot.setAttribute('aria-label','准备资产的镜头');
        shots.forEach((_,i)=>{const opt=element('option','','镜头 '+(i+1));opt.value=i;chooseShot.append(opt);});
        chooseShot.value=shotIndex;
        body.append(chooseShot);
        const pending=new Map(refs(shotIndex,true).map(v=>[v.id,v.role])),sources=sourceList(),grid=element('div','script-asset-groups');
        const pool=new Map([...roles,'画布素材'].map(name=>{
            const group=element('section'),cards=element('div','script-assets');
            group.append(element('h4','',name),cards);grid.append(group);return [name,cards];
        }));
        if(!sources.length)pool.get('画布素材').append(element('p','','暂无资产'));
        const voiceRow=element('div','script-shot-voice'),speaker=element('select');speaker.setAttribute('aria-label','本镜对白角色');
        const speech=button('建对白音频草稿',()=>{
            confirm();const asset=sources.find(s=>s.id===speaker.value),line=(details[shotIndex].dialogue || '').trim();
            if(!line){status.textContent='请先在镜头表填写本镜的对白';return;}
            if(asset?.roleAsset?.voice){makeSpeech(shotIndex,line,asset);dialog.close();}
        });
        function updateSpeakers(){
            const previous=speaker.value || details[shotIndex].speaker,seen=new Set();speaker.replaceChildren();
            for(const a of sources)if(pending.get(a.id)==='角色' && a.roleAsset?.voice){
                const role=a.roleAsset,key=[role.characterId,role.look,role.voice].join('|');if(seen.has(key))continue;seen.add(key);
                const opt=element('option','',[role.character,role.look,role.state,role.voice].filter(Boolean).join(' · '));opt.value=a.id;speaker.append(opt);
            }
            if([...speaker.options].some(o=>o.value===previous))speaker.value=previous;
            voiceRow.hidden=!speaker.options.length;
        }
        voiceRow.append(speaker,speech);updateSpeakers();
        for(const asset of sources){
            const card=element('div','script-asset'),label=element('label'),check=element('input'),image=element('img'),role=element('select');
            check.type='checkbox';check.checked=pending.has(asset.id);check.setAttribute('aria-label','引用 '+asset.title);
            label.append(check);if(asset.url){image.src=asset.url;image.alt='';label.append(image);}label.append(element('span','',asset.title));role.setAttribute('aria-label',asset.title+' 资产类型');
            roles.forEach(name=>role.append(element('option','',name)));role.value=pending.get(asset.id) || roles[0];role.disabled=!check.checked;
            function place(){pool.get(pending.get(asset.id) || '画布素材').append(card);}
            check.onchange=()=>{role.disabled=!check.checked;if(check.checked)pending.set(asset.id,role.value);else pending.delete(asset.id);place();updateSpeakers();};
            role.onchange=()=>{pending.set(asset.id,role.value);place();updateSpeakers();};card.append(label,role);place();
        }
        function confirm(){
            details[shotIndex].assetRefs=[...pending].map(([id,role])=>{const profile=sources.find(a=>a.id===id)?.roleAsset;return {id,role,...(profile && role==='角色'?{roleAsset:{...profile}}:{})};});
            if(speaker.value)details[shotIndex].speaker=speaker.value;else delete details[shotIndex].speaker;
            save();
        }
        const upload=element('input');upload.type='file';upload.accept='image/*';upload.hidden=true;
        upload.onchange=async()=>{
            const file=upload.files[0],target=details[shotIndex];if(!file)return;
            try{
                if(!file.type.startsWith('image/'))throw Error('请选择图片');
                confirm();
                const previous=new Map(details.map((v,i)=>[v,refs(i).map(({id,role})=>({id,role}))]));
                const asset=await uploadAsset(file);
                if(node.shotFields!==details)return;
                details.forEach(v=>{if(previous.has(v))v.assetRefs??=previous.get(v);});
                if(details.includes(target)){target.assetRefs.push({id:asset.id,role:roles[0]});save();}
                if(dialog.open && stage===1)show(1);
            }catch(error){status.textContent=error.message;}
        };
        chooseShot.onchange=()=>{confirm();shotIndex=Number(chooseShot.value);show(1);};
        const assetControls=element('section','script-batch-assets');body.append(grid,voiceRow,upload,assetControls);
        assetControls.append(button('识别角色、场景和道具',async()=>{
            confirm();const inputs=()=>shots.map((_,i)=>({id:details[i].shotId,description:combined(i)})),before=JSON.stringify(inputs());
            if(!shots.some(s=>s.trim()))throw Error('请先填写镜头内容');
            await operation('正在识别资产…',async()=>{
                const previous=node.scriptAssets || [],assets=await recognizeAssets(inputs(),previous,ask);
                if(!dialog.open)return '';
                if(node.shotFields!==details || before!==JSON.stringify(inputs()))throw Error('镜头已变更，请重新识别');
                details.forEach((d,i)=>{
                    const assigned=refs(i,true).map(({id,role})=>({id,role})).filter(r=>!previous.some(a=>a.id===r.id));
                    for(const a of assets)if(a.enabled && a.shots.includes(d.shotId) &&
                        (!previous.some(old=>old.id===a.id && old.shots.includes(d.shotId)) || !d.assetRefs || d.assetRefs.some(r=>r.id===a.id)))
                        assigned.push({id:a.id,role:a.role});
                    d.assetRefs=assigned;
                });
                node.scriptAssets=assets;save();show(1);return '已识别 '+assets.length+' 项资产';
            });
        }));
        const definitions=node.scriptAssets || [];
        if(!legacy && definitions.length){
            const count=element('small');
            refreshAssetCount=()=>{
                const ready=definitions.filter(asset=>getNode(asset.id)?.url).length;
                const label=ready+'/'+definitions.length+' 已生成'+(ready<definitions.length?'、还差 '+(definitions.length-ready)+' 个':'');
                if(count.textContent!==label)count.textContent=label;
            };
            refreshAssetCount();assetControls.prepend(count);
        }
        for(const a of definitions){
            const missingProp=!legacy && a.role==='道具' && !getNode(a.id)?.url;
            const line=element(missingProp?'div':'label','script-batch-definition'),check=element('input'),desc=element('textarea');
            check.type='checkbox';check.checked=a.enabled;check.setAttribute('aria-label','生成设定图 '+a.name);
            check.onchange=()=>{confirm();a.enabled=check.checked;details.forEach(d=>{
                if(!a.shots.includes(d.shotId))return;
                d.assetRefs=(d.assetRefs || []).filter(r=>r.id!==a.id);
                if(a.enabled)d.assetRefs.push({id:a.id,role:a.role});
            });save();show(1);};
            desc.value=a.description;desc.setAttribute('aria-label',a.name+' 设定图描述');desc.oninput=()=>{a.description=desc.value;save();};
            const numbers=details.flatMap((d,i)=>a.shots.includes(d.shotId)?[i+1]:[]);
            const label=element(missingProp?'label':'span','',a.role+' · '+a.name+'（镜头 '+numbers.join('、')+'）');
            if(missingProp){check.id='script-asset-'+a.id;label.htmlFor=check.id;}
            line.append(check,label,desc,progress(a.id));assetControls.append(line);
            if(missingProp){
                const holder=element('details','script-asset-menu'),toggle=element('summary','','⋯'),menu=element('div');
                toggle.setAttribute('role','button');toggle.setAttribute('aria-label',a.name+' 更多操作');toggle.setAttribute('aria-haspopup','menu');
                menu.setAttribute('role','menu');
                holder.onfocusout=e=>{if(!holder.contains(e.relatedTarget))holder.open=false;};
                holder.onkeydown=e=>{if(e.key==='Escape' && holder.open){e.preventDefault();e.stopPropagation();holder.open=false;toggle.focus();}};
                const remove=button('删除',async()=>{
                    holder.open=false;
                    if(!await confirmCanvasAction('asset','删除资产','仅删除资产「'+a.name+'」，保留分镜中的文字。',toggle,'删除'))return;
                    confirm();
                    node.scriptAssets=node.scriptAssets.filter(asset=>asset.id!==a.id);
                    for(const detail of details)if(detail.assetRefs)detail.assetRefs=detail.assetRefs.filter(ref=>ref.id!==a.id);
                    save();show(1);
                });
                remove.setAttribute('role','menuitem');menu.append(remove);holder.append(toggle,menu);line.append(holder);
            }
        }
        if(definitions.length){
            const spec=()=>definitions.filter(a=>a.enabled && a.shots.some(id=>details.some(d=>d.shotId===id))).map(a=>({
                id:a.id,title:a.role+' · '+a.name,prompt:a.description,kind:'asset',type:'image',inputs:[]}));
            batchButtons(assetControls,spec,'设定图',confirm);
        }
        footer.append(button('上传资产图',()=>upload.click()),button('确定引用',()=>{confirm();status.textContent='已保存镜头 '+(shotIndex+1)+' 的资产';}),
            button('→ 下一步：合成提示词',()=>{confirm();show(2);}));
    }
    const status=element('p','script-stage-status');status.setAttribute('role','status');
    async function operation(message,run){
        if(busy)return;
        busy=true;body.inert=true;tabs.inert=true;footer.inert=true;status.textContent=message;
        try{status.textContent=await run();}catch(error){status.textContent=error.message;}
        finally{busy=false;body.inert=false;tabs.inert=false;footer.inert=false;}
    }
    function batchButtons(parent,specs,label,commit=save,canSubmit){
        for(const [action,caption] of [['draft','批量建'+label+'草稿'],['submit','生成所选'+label],['retry','仅重试失败'+label]]){
            const btn=button(caption,async()=>{
                commit();const items=action==='submit' && canSubmit?specs().filter(canSubmit):specs();
                if(!items.length){status.textContent='请先选择要处理的项目';return;}
                const billable=items.filter(item=>action==='retry'?batchState(getNode(item.id))==='失败':['草稿','待建草稿'].includes(batchState(getNode(item.id))));
                if(action!=='draft' && billable.length && !window.confirm('提交 '+billable.length+' 项'+label+'生成任务？'))return;
                await operation('正在处理…',async()=>{const result=await runBatch(items,action,()=>dialog.open);if(dialog.open)show(stage);return result;});
            });
            if(action==='submit' && canSubmit){
                refreshBatchVideo=()=>{
                    const selected=specs(),ready=selected.filter(canSubmit).length;
                    btn.disabled=!ready;
                    btn.title=!ready?'请选择已有分镜图和运动提示词的镜头':ready<selected.length?'已选镜头中有 '+ready+' 个可生成视频':'';
                };
                refreshBatchVideo();
            }
            parent.append(btn);
        }
    }
    let mode=!legacy && node.batchPromptComposeMode==='concat'?'自动拼接':'智能合成';
    function compose(){
        const track=(i,key,label)=>{const input=element('textarea');input.setAttribute('aria-label','镜头 '+(i+1)+' '+label);input.value=details[i][key] || '';
            input.oninput=()=>{details[i][key]=input.value;save();refreshBatchVideo?.();};return input;};
        const all=element('input'),allLabel=element('label'),list=element('div','script-compose-list');
        all.type='checkbox';all.checked=!!shots.length && selection.size===shots.length;all.indeterminate=!!selection.size&&!all.checked;
        all.onchange=()=>{selection.clear();if(all.checked)shots.forEach((_,i)=>selection.add(i));show(2);};allLabel.append(all,document.createTextNode('全选镜头'));
        const headings=element('div','script-compose-row');for(const title of ['镜头','分镜图片提示词','视频运动提示词','操作'])headings.append(element('strong','',title));
        body.append(allLabel);if(!legacy)body.append(element('small','','已选'+selection.size+'/'+shots.length));
        body.append(headings,list);
        shots.forEach((shot,i)=>{
            const row=element('div','script-compose-row'),pick=element('input'),label=element('label');pick.type='checkbox';pick.checked=selection.has(i);
            pick.setAttribute('aria-label','选择镜头 '+(i+1));pick.onchange=()=>{if(pick.checked)selection.add(i);else selection.delete(i);show(2);};
            label.append(pick,element('span','','镜头 '+(i+1)+' · '+(shot||'待填写')));row.append(label,track(i,'finalPrompt','分镜图片提示词'),track(i,'motionPrompt','视频运动提示词'));
            const use=button('建图片草稿',()=>{if(!details[i].finalPrompt?.trim())throw Error('请先合成图片提示词');draft(i,details[i].finalPrompt);});
            const actions=element('div');actions.append(use,progress(details[i].imageDraftId || details[i].shotId+'-image','分镜图 · '),progress(details[i].videoDraftId || details[i].shotId+'-video','视频 · '));
            row.append(actions);list.append(row);
        });
        const picker=element('select');picker.setAttribute('aria-label','生成方式');['自动拼接','智能合成'].forEach(v=>picker.append(element('option','',v)));
        picker.value=mode;picker.onchange=()=>{
            mode=picker.value;
            if(!legacy){node.batchPromptComposeMode=mode==='自动拼接'?'concat':'smart';save();}
        };footer.append(picker);
        const submit=button('确认合成',async()=>{
            if(busy)return;
            const indices=[...selection].sort((a,b)=>a-b);
            if(indices.some(i=>!shots[i].trim())){status.textContent='请先填写选中镜头的画面描述';return;}
            const counts=indices.map(i=>[details[i].finalPrompt,details[i].motionPrompt].filter(v=>v?.trim()).length).filter(Boolean);
            if(counts.length){
                const message='将替换 '+counts.length+' 个镜头中的 '+counts.reduce((a,b)=>a+b,0)+' 条已有提示词内容。';
                const overwrite=legacy?window.confirm('已存在提示词，是否覆盖？'):await confirmCanvasAction('replace','替换已有提示词内容？',message,submit);
                if(!overwrite || !dialog.open)return;
            }
            function inputs(){return indices.map(i=>({number:i+1,description:shots[i],duration:details[i].duration||5,
                fields:Object.fromEntries(fields.filter(([k])=>details[i][k]).map(([k,label])=>[label,details[i][k]])),
                assets:refs(i,!legacy && mode==='自动拼接').map(({id,title,role,url})=>({title:(legacy && role==='角色'?details[i].legacyRoleText?.[id]?.name:undefined) ?? title,role,url}))}));}
            const values=inputs(),before=JSON.stringify(values);busy=true;body.inert=true;tabs.inert=true;footer.inert=true;status.textContent='合成中…';
            if(!legacy){close.hidden=close.disabled=true;submit.disabled=true;submit.textContent='合成中...';}
            try{
                const results=mode==='智能合成'?await synthesize(values):values.map(v=>{
                    if(!legacy)return composeShotPrompts(v);
                    const title=v.assets.map(a=>a.role+'：'+a.title);
                    const image=[...title,'画面：'+v.description,...['景别','光影氛围','表情','道具'].filter(k=>v.fields[k]).map(k=>k+'：'+v.fields[k])].join('\n');
                    const motion=[...title,'画面：'+v.description,'时长：'+v.duration+'秒',...['景别','运镜','对白·旁白','音效','光影氛围','表情','道具'].filter(k=>v.fields[k]).map(k=>k+'：'+v.fields[k])].join('\n');
                    return {image,motion};
                });
                if(!dialog.open)return;
                if(JSON.stringify(inputs())!==before)throw Error('镜头或资产已变更，请重新合成');
                results.forEach(({image,motion},j)=>{const target=details[indices[j]];target.finalPrompt=image;target.motionPrompt=motion;});save();show(2);
                status.textContent='已合成 '+indices.length+' 个镜头';
            }catch(error){status.textContent=error.message;}finally{
                busy=false;body.inert=false;tabs.inert=false;footer.inert=false;
                if(!legacy){close.hidden=close.disabled=false;submit.disabled=!selection.size;submit.textContent='确认合成';}
            }
        });
        submit.disabled=!selection.size;footer.append(submit);
        const production=element('div','script-batch-actions');body.append(production);
        for(const [kind,label] of [['image','分镜图'],['video','视频']]){
            const items=()=>[...selection].sort((a,b)=>a-b).map(i=>{
                const d=details[i],imageId=d.imageDraftId || d.shotId+'-image',video=kind==='video',assets=video?[]:refs(i,true);
                const text=(video?d.motionPrompt:d.finalPrompt) || '';
                return {id:video?(d.videoDraftId || d.shotId+'-video'):imageId,title:'镜头 '+(i+1)+(video?' · 视频':' · 分镜图'),kind,type:kind,
                    prompt:video || legacy?text:storyboardDraftPrompt(text,assets),duration:Number(d.duration || 5),
                    inputs:video?[[imageId,'first_frame']]:[[node.id,'shot'],...assets.map(a=>[a.id,'reference_image'])]};
            });
            const canSubmit=kind==='video' && !legacy?spec=>Boolean(spec.prompt.trim() && getNode(spec.inputs[0][0])?.url):null;
            batchButtons(production,items,label,save,canSubmit);
        }
    }
    function show(next){
        if(next===2 && stage!==2){selection.clear();details.forEach((d,i)=>{if(!d.finalPrompt?.trim() || !d.motionPrompt?.trim())selection.add(i);});}
        stage=next;refreshBatchVideo=null;refreshAssetCount=null;tabs.replaceChildren();body.replaceChildren();footer.replaceChildren();status.textContent='';
        ['确认镜头','准备资产','合成提示词'].forEach((name,i)=>{const tab=button(name,()=>show(i));tab.setAttribute('aria-current',String(i===stage));tabs.append(tab);});
        head.firstChild.textContent=['确认镜头','准备资产','合成最终提示词'][stage];
        if(stage===0){refresh();if(legacyTools)body.append(legacyTools.controls);body.append(scroll);footer.append(button('添加镜头',()=>{shots.push('');details.push({shotId:crypto.randomUUID()});save();refresh();}),
            button('→ 下一步：准备资产',()=>show(1)));}
        if(stage===1)prepare();
        if(stage===2)compose();
    }
    dialog.append(head,tabs,body,status,footer);document.body.append(dialog);show(0);dialog.showModal();
    const refreshStatus=setInterval(()=>{
        refreshBatchVideo?.();refreshAssetCount?.();
        for(const item of body.querySelectorAll('[data-draft]')){
            const text=item.dataset.prefix+batchState(getNode(item.dataset.draft));if(item.textContent!==text)item.textContent=text;
        }
    },1000);
    dialog.onclose=()=>{clearInterval(refreshStatus);dialog.remove();};
    return dialog;
}
