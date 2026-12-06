import {captureNodes,pasteNodes} from './smart-canvas-groups.js';
import {dimensions} from './smart-canvas-model.js';
import {canvasGroupFrames,groupFrame,shotCell,storeFrame} from './smart-canvas-group-frames.js';
import {customGridChoice} from './smart-canvas-pixel-tools.js';

export function pendingScriptGenerator(node){
    return node.type===node.sliceGroup?.storyboardGroupType && (!node.url || !node.job && node.receipt?.status==='failed');
}

export function scriptGenerationGroupTools(bar,items,{element,button,icon,menu,hideMenu,checkpoint,changed,render,running,run,ungroup,download}){
    const group=items[0].sliceGroup,colors=['#7A7A7A','#E74C3C','#F28A2E','#F4B740','#2ECC71','#08B6DD','#3B82F6','#8B5CF6','#F63B97','#E6E6E6'];
    const layouts={grid:['宫格排列','layout-grid'],horizontal:['水平排列','columns-3'],vertical:['垂直排列','rows-3']};
    const layout=Object.hasOwn(layouts,group.layout)?group.layout:'grid';
    function dropdown(label,glyph,build){
        const trigger=button('',()=>{
            if(trigger.getAttribute('aria-expanded')==='true'){hideMenu();return;}
            const rect=trigger.getBoundingClientRect();menu(rect.left,rect.bottom+4,[build()],trigger);
        },glyph);
        trigger.setAttribute('aria-label',label);trigger.title=label;
        trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');bar.append(trigger);return trigger;
    }
    const swatch=element('span','video-group-swatch');swatch.style.backgroundColor=group.color || colors[0];
    dropdown('颜色',swatch,()=>{
        const panel=element('div','video-group-colors');
        for(const color of colors){
            const choice=button('',()=>{
                hideMenu();checkpoint(false,true);
                const next=group.color===color?null:color;
                for(const n of items)n.sliceGroup.color=next;
                changed();render();
            });
            choice.style.setProperty('--swatch',color);choice.setAttribute('aria-label',color);
            choice.setAttribute('aria-pressed',String(group.color===color));panel.append(choice);
        }
        return panel;
    });
    const layoutButton=dropdown(layouts[layout][0],layouts[layout][1],()=>{
        const panel=element('div','shot-grid-menu');panel.setAttribute('role','menu');
        for(const [mode,[label,glyph]] of Object.entries(layouts)){
            const choice=button(label,()=>{
                hideMenu();checkpoint(false,true);
                const frame=groupFrame(items,dimensions),sizes=items.map(dimensions),gap=36,top=66;
                const cols=mode==='horizontal'?items.length:mode==='vertical'?1:Math.min(5,Math.ceil(Math.sqrt(items.length)));
                const grid=mode==='grid',w=Math.max(...sizes.map(s=>s[0])),h=Math.max(...sizes.map(s=>s[1]));
                let left=gap,y=top;
                items.forEach((n,i)=>{
                    n.x=frame.left+(grid?gap+i%cols*(w+gap):left);
                    n.y=frame.top+(grid?top+Math.floor(i/cols)*(h+gap):y);
                    if(mode==='horizontal')left+=sizes[i][0]+gap;
                    if(mode==='vertical')y+=sizes[i][1]+gap;
                    n.sliceGroup.layout=mode;
                });
                frame.width=mode==='horizontal'?left:gap+cols*(w+gap);
                frame.height=mode==='vertical'?y:top+Math.ceil(items.length/cols)*(h+gap);
                storeFrame(frame,items);changed();render();
            },glyph);
            choice.setAttribute('role','menuitemradio');choice.setAttribute('aria-checked',String(mode===layout));panel.append(choice);
        }
        return panel;
    });
    layoutButton.append(icon('chevron-down'));bar.append(element('i','selection-divider'));
    if(running){
        bar.append(button('停止 ('+running.finished+'/'+running.total+')',()=>{
            confirmGroupStop(running.total-running.finished,()=>{running.stop=true;},{element,button});
        },'square','group-stop-button'));
    }else{
        const start=button('整组执行',()=>{
            const total=items.filter(pendingScriptGenerator).length,label=group.storyboardGroupType==='image'?'分镜图':'视频';
            confirmGroupRun(total,label,run,{element,button});
        },'play');
        const hint=element('span','shot-number-hint video-group-run-hint','请点击下方的生成器，检查提示词和参考图连接无问题后，点击整组执行开始批量生成');
        hint.setAttribute('role','tooltip');start.setAttribute('aria-label','整组执行');start.setAttribute('aria-description',hint.textContent);start.append(hint);
        if(!items.some(n=>n.url)){const hand=icon('pointer');hand.className='video-group-run-cue';hand.setAttribute('aria-hidden','true');start.append(hand);}
        bar.append(start);
    }
    bar.append(button('解组',ungroup,'ungroup'),element('i','selection-divider'));
    const save=button('',download,'download');save.setAttribute('aria-label','批量下载');save.disabled=!items.some(n=>n.url);
    save.title=save.disabled?'当前选区无可下载的资源':'批量下载';bar.append(save);
}

export function shotGridControls(bar,group,count,{element,button,icon,ratioIcon,menu,hideMenu,setRatio,setGrid}){
    function picker(label,text,glyph,options,center=false){
        const trigger=button(text,()=>{
            if(trigger.getAttribute('aria-expanded')==='true'){hideMenu();return;}
            const rect=trigger.getBoundingClientRect(),list=element('div','shot-grid-menu');
            list.setAttribute('role','menu');list.setAttribute('aria-label',label);
            list.append(...options());menu(rect.left,rect.bottom+8,[list],trigger,8);
            const panel=list.parentElement,w=panel.offsetWidth,h=panel.offsetHeight;
            const below=innerHeight-rect.bottom-16,above=rect.top-16;
            panel.style.left=Math.max(8,Math.min(center?rect.left+(rect.width-w)/2:rect.left,innerWidth-w-8))+'px';
            panel.style.top=Math.max(8,below>=h || below>=above?Math.min(rect.bottom+8,innerHeight-h-8):rect.top-h-8)+'px';
        },glyph);
        trigger.setAttribute('aria-label',label);trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');
        trigger.append(icon('chevron-down'));bar.append(trigger);return trigger;
    }
    function option(text,active,apply,glyph){
        const item=button(text,()=>{hideMenu();apply();},glyph);
        item.setAttribute('role','menuitemradio');item.setAttribute('aria-checked',String(active));
        if(active)item.append(icon('check'));
        return item;
    }
    const ratio=group.ratio || '16:9',cols=group.cols || 1,rows=group.rows || Math.ceil(count/cols);
    picker('分镜比例',ratio,ratioIcon(ratio,20),()=>['21:9','16:9','4:3','1:1','3:4','9:16'].map(value=>
        option(value,value===ratio,()=>setRatio(value),ratioIcon(value,18))));
    const grid=picker('分镜宫格列数','宫格 '+cols+'×'+rows,'grid-2x2',()=>{
        const custom=customGridChoice(({cols,rows})=>{hideMenu();setGrid(cols,rows);});
        custom.firstElementChild.setAttribute('role','menuitem');custom.firstElementChild.append(icon('chevron-right'));
        return [...[2,3,4,5].map(side=>option(side+'×'+side,side===cols && side===rows,()=>setGrid(side,side))),custom];
    },true);
    grid.title='修改分镜中宫格的数量';
}

const storeName='tools';
async function toolStore(mode,action){
    const db=await new Promise((resolve,reject)=>{
        const open=indexedDB.open('smart-canvas-toolbox',1);
        open.onupgradeneeded=()=>open.result.createObjectStore(storeName,{keyPath:'id'}).createIndex('owner','owner');
        open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error);
    });
    try{
        return await new Promise((resolve,reject)=>{
            const tx=db.transaction(storeName,mode),op=action(tx.objectStore(storeName));
            tx.oncomplete=()=>resolve(op.result);tx.onabort=()=>reject(tx.error || op.error);
        });
    }finally{db.close();}
}
const owner=()=>localStorage.getItem('gpt_chat_browser_user') || 'local';
const readTools=scope=>toolStore('readonly',store=>store.index('owner').getAll(scope));
function guardToolOwner(scope,close,signal){
    const check=()=>{if(owner()===scope)return true;close();return false;};
    window.addEventListener('storage',check,{signal});return check;
}
function guardDialog(box,scope){
    const controller=new AbortController();
    box.addEventListener('close',()=>controller.abort(),{once:true});
    return guardToolOwner(scope,()=>box.close(),controller.signal);
}
async function changeTool(scope,id,change){
    const previous=await toolStore('readwrite',store=>{
        const read=store.get(id);
        read.onsuccess=()=>{if(read.result?.owner===scope && owner()===scope)change(store,read.result);};
        return read;
    });
    if(previous?.owner!==scope || owner()!==scope)throw Error('预设已变化，请重新打开工具箱');
}

function openBox(title,{element,button}){
    const dialog=element('dialog','group-tool-dialog'),head=element('header');
    dialog.setAttribute('aria-label',title);head.append(element('h2','',title),button('关闭',()=>dialog.close(),'x'));
    dialog.append(head);document.body.append(dialog);dialog.onclose=()=>dialog.remove();dialog.showModal();return dialog;
}
export function confirmGroup(title,message,action,apply,ui){
    const dialog=openBox(title,ui),footer=ui.element('footer'),cancel=ui.button('取消',()=>dialog.close());
    footer.append(cancel,ui.button(action,()=>{dialog.close();return apply();}));dialog.append(ui.element('p','',message),footer);cancel.focus();return dialog;
}
export function confirmGroupRun(total,target,run,{element,button}){
    const message=element('div','group-run-message');
    message.append(element('span','','即将对组内 '+total+' 个'+target+'批量生成，是否继续？'),
        element('span','','仅生成节点会被执行，特殊节点需手动执行。'));
    showExecutionDialog('整组执行',message,'开始执行',run,'group-pipeline-confirm',{element,button});
}
export function confirmGroupStop(remaining,stop,{element,button}){
    const message=element('p','group-stop-message','还有 '+remaining+' 个节点未完成。停止后将不再提交后续节点。\n已提交的云端任务可能继续运行并计费。');
    showExecutionDialog('停止批量任务？',message,'停止',stop,'group-stop-confirm',{element,button});
}
function showExecutionDialog(title,message,action,apply,kind,{element,button}){
    const dialog=element('dialog','canvas-compact-confirm '+kind);
    dialog.setAttribute('aria-label',title);
    const footer=element('footer');
    footer.append(button('取消',()=>dialog.close()),button(action,()=>{dialog.close();return apply();}));
    dialog.append(element('h3','',title),message,footer);
    dialog.onclose=()=>dialog.remove();document.body.append(dialog);dialog.showModal();
}
export async function saveGroupTool(graph,items,ui){
    const {element,button,notify}=ui,scope=owner(),records=await readTools(scope);
    if(owner()!==scope)return;
    const box=openBox('添加到工具箱',ui),current=guardDialog(box,scope),life=new AbortController();
    box.classList.add('tool-save-dialog');box.addEventListener('close',()=>life.abort(),{once:true});
    const form=element('form'),fields=element('div','tool-create-fields'),choices=element('div','tool-update-grid'),name=element('input'),description=element('textarea');
    const tabs=element('nav'),create=button('添加到我的预设',()=>setMode(false)),update=button('更新已有预设',()=>setMode(true));
    tabs.append(create,update);name.placeholder='请输入预设名称';name.maxLength=50;name.value='我的预设';
    const initialCover=items.find(n=>n.type==='image' && n.url)?.url || '',preview=element('img'),file=element('input');
    const linked=items[0]?.sliceGroup?.workflowUuid;
    let cover=initialCover,tags=[],updating=false,selected=records.find(r=>r.id===linked)?.id || '',busy=false,loadingCover=false;
    file.type='file';file.accept='image/*';file.hidden=true;preview.alt='预设封面';
    const coverRow=element('div','tool-cover'),coverMenu=element('div','tool-cover-menu');
    const pick=button('修改封面',()=>toggleCoverMenu(coverMenu.hidden),'upload');
    function toggleCoverMenu(open){coverMenu.hidden=!open;pick.setAttribute('aria-expanded',String(open));}
    coverMenu.append(button('本地上传',()=>{toggleCoverMenu(false);file.click();}),button('历史素材',async()=>{
        toggleCoverMenu(false);const item=await ui.pickCover(life.signal);if(item && box.open && current()){cover=item.url;showCover();}
    }));
    toggleCoverMenu(false);coverRow.append(preview,pick,file,coverMenu);
    box.addEventListener('pointerdown',e=>{if(!coverRow.contains(e.target))toggleCoverMenu(false);});
    box.addEventListener('keydown',e=>{if(e.key==='Escape'&&!coverMenu.hidden){e.preventDefault();e.stopPropagation();toggleCoverMenu(false);pick.focus();}});
    file.onchange=async()=>{const chosen=file.files[0];file.value='';if(!chosen || loadingCover)return;
        loadingCover=true;sync();
        try{const image=await createImageBitmap(chosen),scale=Math.min(1,420/Math.max(image.width,image.height));
            const canvas=element('canvas');canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
            canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);image.close();cover=canvas.toDataURL('image/webp',.86);showCover();
        }catch(error){if(box.open)notify(error);}finally{loadingCover=false;sync();}
    };
    function showCover(){preview.hidden=!cover;if(cover)preview.src=cover;else preview.removeAttribute('src');}
    const tagList=element('div','tool-tags'),tagName=element('input'),tagCount=element('small');
    tagName.placeholder='输入标签';tagName.setAttribute('aria-label','新标签');
    tagName.hidden=true;
    const addTag=button('添加标签',()=>{addTag.hidden=true;tagName.hidden=false;tagName.focus();});
    const plus=element('span','','+');plus.setAttribute('aria-hidden','true');addTag.prepend(plus);
    tagList.append(tagName,addTag);
    function updateTagCount(){tagCount.textContent=tags.length+'/5';addTag.hidden=!tagName.hidden || tags.length>=5;}
    function finishTag(){
        if(tagName.hidden)return;
        const tag=tagName.value.trim();
        if(tag && !tags.includes(tag) && tags.length<5){
            tags.push(tag);
            const chip=element('span','tool-tag',tag),remove=button('×',()=>{
                tags=tags.filter(value=>value!==tag);chip.remove();updateTagCount();
            });
            remove.setAttribute('aria-label','删除标签 '+tag);chip.append(remove);tagList.insertBefore(chip,tagName);
        }
        tagName.value='';tagName.hidden=true;updateTagCount();
    }
    tagName.onblur=finishTag;
    tagName.onkeydown=e=>{if(e.key==='Enter' && !e.isComposing && e.keyCode!==229){e.preventDefault();finishTag();if(!addTag.hidden)addTag.focus();}};
    description.placeholder='请输入备注';
    function label(text,field){
        const l=element(field.matches('input,textarea')?'label':'div','tool-field');
        l.append(element('span','',text),field);return l;
    }
    const footer=element('footer'),save=element('button','apply','保存预设');save.type='submit';
    const cancel=button('取消',()=>box.close());
    function sync(){
        create.disabled=update.disabled=pick.disabled=busy || loadingCover;
        save.disabled=busy || loadingCover || (updating?!selected:!name.value.trim());
    }
    function setMode(active){
        if(busy)return;
        updating=active;fields.hidden=active;choices.hidden=!active;cancel.hidden=active;toggleCoverMenu(false);
        create.setAttribute('aria-pressed',String(!active));update.setAttribute('aria-pressed',String(active));
        save.textContent=active?'确认':'保存预设';sync();
    }
    for(const record of records){
        const pick=button('',()=>{
            selected=record.id;for(const option of choices.children)option.setAttribute('aria-pressed',String(option===pick));sync();
        });
        pick.setAttribute('aria-label',record.name);pick.setAttribute('aria-pressed',String(selected===record.id));
        const cover=element(record.cover?'img':'span','tool-update-cover');
        if(record.cover){cover.src=record.cover;cover.alt='';}
        pick.append(cover,element('span','',record.name));choices.append(pick);
    }
    if(!records.length)choices.append(element('p','studio-message','暂无可更新的个人预设'));
    const tagField=label('标签',tagList);tagField.firstElementChild.append(tagCount);
    name.oninput=sync;fields.append(label('封面',coverRow),label('名称',name),tagField,label('备注',description));
    footer.append(cancel,save);form.append(tabs,fields,choices,footer);box.append(form);showCover();updateTagCount();setMode(false);
    form.onsubmit=async event=>{
        event.preventDefault();if(save.disabled || !current())return;
        busy=true;sync();
        try{
            const source=captureNodes(graph,items.map(n=>n.id)),scratch={nodes:[],connections:[]};
            if(source.nodes.length!==items.length || source.groups.length!==1)throw Error('节点组已变化，请重新选择');
            const normalized=pasteNodes(scratch,source,-Math.min(...items.map(n=>n.x)),-Math.min(...items.map(n=>n.y)));
            const clip=captureNodes(scratch,normalized.map(n=>n.id));
            const id=updating?selected:crypto.randomUUID();
            if(updating)await changeTool(scope,id,(store,record)=>store.put({...record,clip}));
            else await toolStore('readwrite',store=>store.add({id,owner:scope,name:name.value.trim(),description:description.value.trim(),tags,cover,clip}));
            if(current()){ui.linkPreset?.(id);box.close();notify(updating?'预设已更新':'已添加到我的预设');}
        }catch(error){notify(error);busy=false;sync();}
    };
    name.focus();name.select();
}
export async function openGroupTools(ui,insert){
    const {element,button,icons}=ui,scope=owner(),box=element('dialog','toolbox-gallery'),head=element('header'),list=element('div','toolbox-presets');
    const message=element('p','studio-message','正在读取工具箱…');message.setAttribute('role','status');
    const close=button('',()=>box.close(),'x');close.setAttribute('aria-label','关闭工具箱');
    head.append(element('h2','','工具箱'),close);box.setAttribute('aria-label','工具箱');box.append(head,message,list);
    document.body.append(box);box.onclose=()=>box.remove();box.showModal();icons();
    const current=guardDialog(box,scope);
    let importing=false,menu=null;
    function closeMenu(){if(menu){menu.trigger.setAttribute('aria-expanded','false');menu.panel.remove();menu=null;}}
    box.addEventListener('pointerdown',e=>{if(menu&&!menu.panel.contains(e.target)&&!menu.trigger.contains(e.target))closeMenu();});
    box.addEventListener('keydown',e=>{if(e.key==='Escape'&&menu){e.preventDefault();e.stopPropagation();menu.trigger.focus();closeMenu();}});
    try{
        const [official,personal]=await Promise.all([ui.json('/static/data/smart-canvas-toolbox.json'),readTools(scope)]);
        if(!box.open || !current())return;
        message.textContent='';
        for(const record of [...official,...personal]){
            const card=button('',async()=>{
                if(importing || !current())return;
                importing=true;message.textContent='';card.setAttribute('aria-busy','true');
                const covers=list.querySelectorAll('.toolbox-preset');for(const cover of covers)cover.disabled=true;
                try{await insert(record,()=>box.open && current());box.close();}
                catch(error){message.textContent=error.message;}
                finally{importing=false;card.removeAttribute('aria-busy');for(const cover of covers)cover.disabled=false;}
            },'box','toolbox-preset');
            card.setAttribute('aria-label','使用工具箱：'+record.name);
            if(record.description)card.title=record.description;
            const cover=element(record.cover?'img':'span',record.cover?'':'no-cover');if(record.cover){cover.src=record.cover;cover.alt=record.name;cover.loading='lazy';}
            const article=element('article','toolbox-card'),caption=element('div','toolbox-caption'),name=element('span','',record.name);
            name.title=record.name;card.append(cover);caption.append(name);article.append(card,caption);list.append(article);
            if(record.owner===scope){
                const more=button('',()=>{
                    if(!current())return;
                    const same=menu?.trigger===more;closeMenu();if(same)return;
                    const panel=element('div','toolbox-card-menu');panel.setAttribute('role','menu');
                    const remove=button('删除',()=>{
                        closeMenu();if(!current())return;
                        const confirm=confirmGroup('删除','确认删除吗，删除后将不可恢复','删除',async()=>{
                            if(!current())return;
                            await changeTool(scope,record.id,store=>store.delete(record.id));article.remove();
                        },ui);
                        guardDialog(confirm,scope);
                    });
                    remove.setAttribute('role','menuitem');panel.append(remove);caption.append(panel);
                    if(panel.getBoundingClientRect().bottom>list.getBoundingClientRect().bottom)panel.classList.add('above');
                    menu={trigger:more,panel};more.setAttribute('aria-expanded','true');remove.focus();
                },'ellipsis','toolbox-more');
                more.setAttribute('aria-label','更多操作：'+record.name);more.setAttribute('aria-haspopup','menu');
                more.setAttribute('aria-expanded','false');caption.append(more);
            }
        }
    }catch(error){message.textContent=error.message;}
    icons();
}
export function toolboxPlacement(graph,clip){
    function positions(nodes,emptyGroups){
        const frames=canvasGroupFrames(nodes,emptyGroups,dimensions),byId=new Map(frames.map(f=>[f.id,f]));
        const items=nodes.map(n=>({left:n.x,top:n.y,width:dimensions(n)[0],parentId:n.sliceGroup?.id}));
        return [...frames,...items].map(item=>{
            const parent=byId.get(item.parentId);
            return {x:item.left-(parent?.left || 0),y:item.top-(parent?.top || 0),width:item.width,root:!parent};
        });
    }
    // LibTV measures child positions relative to their frame when locating the next preset.
    const existing=positions(graph.nodes,graph.settings?.emptyShotGroups);
    const roots=positions(clip.nodes,clip.emptyGroups).filter(n=>n.root);
    const xs=roots.map(n=>n.x),ys=roots.map(n=>n.y);
    let dx=(existing.length?Math.max(...existing.map(n=>n.x+n.width))+100:0)-Math.min(...xs);
    let dy=(existing.length?Math.min(...existing.map(n=>n.y)):0)-Math.min(...ys);
    if(roots.some(n=>n.x+dx===0 && n.y+dy===0)){dx+=2;dy+=2;}
    return {dx,dy,cx:dx+(Math.min(...xs)+Math.max(...xs))/2+175,cy:dy+(Math.min(...ys)+Math.max(...ys))/2+175};
}
export function shotsInNearestSlots(items,cols,frame){
    const sizes=items.map(dimensions),count=items.length;
    const grid={left:frame.left+4,top:frame.top+4,cols,compactGrid:true,width:Math.max(...sizes.map(s=>s[0])),height:Math.max(...sizes.map(s=>s[1]))};
    const slots=items.map((_,index)=>shotCell(grid,index));
    const costs=items.map(n=>slots.map(slot=>(n.x-slot.x)**2+(n.y-slot.y)**2));
    // Minimum-cost assignment. Slot 0 is the temporary start of each augmenting path.
    const rowPotential=Array(count+1).fill(0),slotPotential=Array(count+1).fill(0);
    const matchedRow=Array(count+1).fill(0),previousSlot=Array(count+1).fill(0);
    for(let row=1;row<=count;row++){
        matchedRow[0]=row;
        const distance=Array(count+1).fill(Infinity),visited=Array(count+1).fill(false);
        let slot=0;
        do{
            visited[slot]=true;
            const current=matchedRow[slot];let step=Infinity,next=0;
            for(let candidate=1;candidate<=count;candidate++){
                if(visited[candidate])continue;
                const cost=costs[current-1][candidate-1]-rowPotential[current]-slotPotential[candidate];
                if(cost<distance[candidate]){distance[candidate]=cost;previousSlot[candidate]=slot;}
                if(distance[candidate]<step){step=distance[candidate];next=candidate;}
            }
            for(let i=0;i<=count;i++){
                if(visited[i]){rowPotential[matchedRow[i]]+=step;slotPotential[i]-=step;}
                else distance[i]-=step;
            }
            slot=next;
        }while(matchedRow[slot]);
        while(slot){
            const previous=previousSlot[slot];
            matchedRow[slot]=matchedRow[previous];slot=previous;
        }
    }
    return matchedRow.slice(1).map(row=>items[row-1]);
}

export function arrangeShotGroup(items,cols,ratio,rows=Math.ceil(items.length/cols),origin){
    const sorted=[...items].sort((a,b)=>(a.sliceGroup.order??Infinity)-(b.sliceGroup.order??Infinity) ||
        (a.title || '').localeCompare(b.title || '', 'zh-CN',{numeric:true}));
    const compactGrid=items[0].sliceGroup.compactGrid;
    const left=origin?origin.left+4:Math.min(...items.map(n=>n.x)),top=origin?origin.top+4:Math.min(...items.map(n=>n.y));
    sorted.forEach((n,i)=>{
        n.sliceGroup={...n.sliceGroup,kind:'storyboard',cols,rows,compactGrid,order:i};
        if(ratio){n.ratio=ratio;n.sliceGroup.ratio=ratio;}
    });
    const sizes=sorted.map(dimensions),grid={left,top,cols,compactGrid,width:Math.max(...sizes.map(s=>s[0])),height:Math.max(...sizes.map(s=>s[1]))};
    sorted.forEach((n,i)=>Object.assign(n,shotCell(grid,i)));
}

export async function stitchShots(items,longSide){
    const sorted=[...items].sort((a,b)=>a.sliceGroup.order-b.sliceGroup.order),group=sorted[0].sliceGroup;
    if(!sorted.some(n=>n.url))throw Error('分镜组中没有可拼接的图片');
    const cols=group.cols,rows=Math.max(group.rows || 0,Math.ceil(sorted.length/cols));
    const [rw,rh]=(group.ratio || '16:9').split(':').map(Number),scale=longSide/Math.max(cols*rw,rows*rh);
    const canvas=document.createElement('canvas');canvas.width=Math.round(cols*rw*scale);canvas.height=Math.round(rows*rh*scale);
    const ctx=canvas.getContext('2d'),w=canvas.width/cols,h=canvas.height/rows;
    ctx.fillStyle='#171717';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.imageSmoothingQuality='high';
    for(let i=0;i<cols*rows;i++){
        const x=i%cols*w,y=Math.floor(i/cols)*h,url=sorted[i]?.url;
        if(url){
            const image=new Image();image.crossOrigin='anonymous';image.src=url;await image.decode();
            const zoom=Math.max(w/image.width,h/image.height),sw=w/zoom,sh=h/zoom;
            ctx.drawImage(image,(image.width-sw)/2,(image.height-sh)/2,sw,sh,x,y,w,h);
        }
        if(group.showNumbers){
            const size=Math.round(Math.min(w,h)*.075),margin=Math.max(4,Math.round(size*.5)),text=String(i+1).padStart(2,'0');
            ctx.font='600 '+size+'px system-ui';ctx.textBaseline='bottom';ctx.lineWidth=Math.max(1,size*.12);
            ctx.strokeStyle='#333';ctx.strokeText(text,x+margin,y+h-margin);ctx.fillStyle='white';ctx.fillText(text,x+margin,y+h-margin);
        }
    }
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    if(!blob)throw Error('分镜拼图导出失败');return {blob,width:canvas.width,height:canvas.height};
}
