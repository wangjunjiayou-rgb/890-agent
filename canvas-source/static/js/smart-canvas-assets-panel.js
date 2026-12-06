import {drawerPinButton,resizeHandle} from './smart-canvas-drawer.js';
import {folderArtwork,folderIconMenu} from './smart-canvas-folder-icons.js';
import {assetTagControls} from './smart-canvas-asset-tags.js';
import {assetDetailFrame,uploadBrowser,uploadHiddenPath} from './smart-canvas-uploads.js';
import {libraryDateLabel,libraryVideoDurations,libraryViewControls} from './smart-canvas-library-view.js';
const mediaTypes={image:'图片',video:'视频',audio:'音频'};
const savedTypes={...mediaTypes,text:'文本'};
const savedSelectionLimit=300;

export async function readSavedAssetText(item){
    if(typeof item.text==='string')return item.text;
    if(!item.url?.startsWith('/assets/library/'))throw Error('找不到文本资产文件');
    const response=await fetch(item.url);if(!response.ok)throw Error('文本资产读取失败');
    return new TextDecoder('utf-8',{ignoreBOM:true}).decode(await response.arrayBuffer());
}

function canvasMedia(canvas){
    const items=[];
    for(const n of canvas.nodes || []){
        const kind=n.type==='edit'?'video':n.type;
        if(!Object.hasOwn(mediaTypes,kind))continue;
        const history=(n.type==='video'?n.videoHistory:n.imageHistory) || [];
        const versions=new Map(history.filter(v=>v.generated).map(v=>[v.url,v]));
        const batches=new Map(history.filter(v=>v.generated && v.batch && v.settings?.params).map(v=>[v.batch,v.settings.params]));
        const add=(url,tab,name,time)=>{
            if(!url)return;
            const item={url,tab,name:name || n.title,kind,time:time || n.created_at || canvas.updated_at || 0,rating:n.outputRatings?.[url] || 0,
                ...(n.pixelSize?.url===url?{pixelSize:n.pixelSize}:{})};
            if(tab==='history'){
                const entry=versions.get(url),params=entry?.settings?.params || batches.get(entry?.batch);
                const receipt=completed && (!entry || entry.batch===n.receipt.request || entry.batch===n.receipt.task_id)
                    && (url===n.url || n.outputs?.includes(url))?n.receipt:null;
                Object.assign(item,{sourceCanvasId:canvas.id,sourceNodeId:n.id,generated:Boolean(entry || receipt?.task_id),params:params || null,model:params?.model || receipt?.model,
                    generatedAt:entry?.time || receipt?.time,creatorName:entry?.creatorName || receipt?.creatorName});
                if(item.generatedAt)item.time=item.generatedAt;
            }
            items.push(item);
        };
        if(n.userUpload?.url)add(n.userUpload.url,'uploaded',n.userUpload.name);
        const completed=n.receipt?.task_id && !n.error && (!n.receipt.status || ['succeeded','completed'].includes(n.receipt.status));
        const processed=!n.receipt && !n.job && !n.error && n.outputs?.includes(n.url) && n.url!==n.userUpload?.url;
        if(completed || processed)for(const url of n.outputs?.length?n.outputs:[n.url])add(url,'history');
        for(const item of history)if(item.generated)add(item.url,'history',n.title,item.time);
        if(n.timelineExport?.url && (n.type==='edit' || n.type==='audio'))add(n.timelineExport.url,'history');
    }
    return items;
}

function smartProjectKey(canvas){
    return canvas.smart_project_id || (canvas.project && canvas.project!=='default'?'workspace-'+canvas.project:canvas.id);
}
export async function readCanvasCollection(current,scope,tab,json,cache,active=()=>true){
    const project=smartProjectKey(current),workspace=current.project || 'default';
    const hiddenPath=tab==='uploaded'?uploadHiddenPath(project,scope,workspace):'/api/smart-canvas/asset-history/hidden/'+tab;
    const [index,uploads,hidden]=await Promise.all([json('/api/canvas-assets'),tab==='uploaded'?json('/api/local-assets'):null,json(hiddenPath)]);
    const canvases=(index.canvases || []).filter(c=>scope==='all' || c.kind==='smart' && smartProjectKey(c)===project);
    const ids=new Set(canvases.map(c=>c.id));ids.add(current.id);
    const urls=new Set((index.items || []).filter(a=>ids.has(a.canvas_id)).map(a=>a.url));
    for(const n of current.nodes || [])if(n.url)urls.add(n.url);
    const work=canvases.filter(c=>c.id!==current.id && c.kind==='smart' && c.asset_count>0);
    const found=canvasMedia(current);let next=0;
    async function read(){
        while(active() && next<work.length){
            const c=work[next++];let entry=cache.get(c.id);
            if(!entry || entry.time!==c.updated_at){
                let reply;
                try{reply=await json('/api/canvases/'+encodeURIComponent(c.id));}
                catch(error){if(error.status===404)continue;throw error;}
                entry={time:c.updated_at,items:canvasMedia(reply.canvas)};cache.set(c.id,entry);
            }
            found.push(...entry.items);
        }
    }
    await Promise.all(Array.from({length:Math.min(4,work.length)},read));
    const records=uploads?.items || [];
    const origins=new Map(records.map(i=>[i.url,i]));
    for(const item of found)urls.add(item.url);
    function belongs(item){
        if(item.smart_project_id)return item.smart_project_id===project;
        if(item.canvas_project && item.canvas_project!==workspace)return false;
        if(item.canvas_project && workspace!=='default' && project==='workspace-'+workspace)return true;
        return urls.has(item.url);
    }
    const globalUploads=records.filter(i=>scope==='all' || belongs(i)).map(i=>({...i,time:i.created_at<1e12?i.created_at*1000:i.created_at}));
    const projectItems=scope==='all'?found:found.filter(i=>i.tab!=='uploaded' || !origins.has(i.url) || belongs(origins.get(i.url)));
    return {projectItems,globalUploads,hiddenUrls:new Set(hidden.urls)};
}

export function bindAssetsPanel({trigger,graph,json,request,insert,addToAgent,pickingReference,flush,element,button,icons,notify,isPinned,setPinned,measurePinnedDrawer,closeNodeList,referenceDialog,agentPicker=false,acceptKind,referenceLimits,connectedUrls,setHistoryRating}){
    let panel,tab=agentPicker?'saved':'history',scope='project',kind='',folder='',activeLibrary='',query='',revision=0,busy=false;
    const insertLabel=agentPicker?'添加':'添加到画布';
    let projectItems=[],globalUploads=[],catalog,status='',rows,results,folders,search,searchBox,searchToggle,searchClear,searchTimer,actions,tools,saveDialogOpen=false;
    const cache=new Map(),tabs={history:'生成历史',saved:'我保存的',uploaded:'我上传的'};
    if(referenceDialog){
        const apply=insert;
        insert=(items,collection,point,groupName,detailCurrent)=>{
            const started=revision;
            return apply(items,collection,()=>referenceDialog.open && revision===started && tab===collection && (!detailCurrent || detailCurrent()));
        };
    }
    let tagFilter='',uploadScope=agentPicker?'project':'all';
    const selected=new Map(),selectedFolders=new Set(),cardItems=new WeakMap();let selecting=false,batch,hiddenUrls=new Set(),cardMenu,draggedAsset;
    const selectedKind=(kind,choice=selected)=>[...choice.values()].filter(item=>item.kind===kind && !connectedUrls.has(item.url)).length;
    const available=(item,choice=selected)=>choice.has(itemKey(item)) || connectedUrls.has(item.url) || (agentPicker && item.kind==='text') || selectedKind(item.kind,choice)<referenceLimits[item.kind];
    const dragType='application/x-smart-canvas-personal-asset';
    function resetSelection(){selected.clear();selectedFolders.clear();selecting=false;}
    trigger?.setAttribute('aria-expanded','false');trigger?.setAttribute('aria-controls','smartAssetPanel');
    function close(){
        if(!panel)return;
        clearTimeout(searchTimer);searchTimer=null;
        if(panel.dataset.pinned==='true')measurePinnedDrawer(null);
        revision++;draggedAsset=null;tagTools.close();dismissCardMenu();resetSelection();panel.remove();panel=null;trigger?.setAttribute('aria-expanded','false');
        if(referenceDialog?.open)referenceDialog.close();
    }
    const libraries=()=>catalog?.libraries || [];
    const library=()=>libraries().find(l=>l.id===activeLibrary) || libraries().find(l=>l.id===catalog.active_library_id) || libraries()[0];
    const tagTools=assetTagControls({library,json,request,element,button,updated:value=>{catalog=value;},
        suggested:agentPicker?['角色','场景','物品','风格','音效']:[]});
    const uploaded=uploadBrowser({element,button,json,notify,add:addUploads,save:saveItems,remove:removeUploads});
    const historyView=referenceDialog && libraryViewControls({element,button,widths:[248,182,144,128,108],
        onDensity:px=>rows.style.setProperty('--history-card',px+'px'),onOrder:()=>draw(),onRating:()=>draw()});
    const uploadView=agentPicker && libraryViewControls({element,button,widths:[248,182,148,128,108],
        onDensity:px=>rows.style.setProperty('--uploaded-card',px+'px'),onOrder:()=>draw()});
    const historyDurations=referenceDialog && libraryVideoDurations(referenceDialog,'reference-history-duration');
    async function addUploads(items,detailCurrent){await insert(items,'uploaded',undefined,undefined,detailCurrent);if(!referenceDialog && !isPinned())close();}
    async function removeUploads(items){
        if(!confirm('从当前范围移除选中的 '+items.length+' 条上传记录？已添加到画布的素材仍可使用。'))return false;
        const canvas=graph(),path=uploadHiddenPath(smartProjectKey(canvas),uploadScope,canvas.project || 'default');
        const result=await json(path,request('POST',items.map(i=>i.url)));
        if(panel && tab==='uploaded' && path===uploadHiddenPath(smartProjectKey(graph()),uploadScope,graph().project || 'default')){
            hiddenUrls=new Set(result.urls);resetSelection();controls();draw();
        }return true;
    }
    async function removeHistoryItem(item){
        if(!confirm('从生成历史移除这条记录？已添加到画布的素材仍可使用。'))return false;
        const result=await json('/api/smart-canvas/asset-history/hidden/history',request('POST',[item.url]));
        if(panel && tab==='history'){hiddenUrls=new Set(result.urls);controls();draw();}
        return true;
    }
    function uploadedItems(){
        const byUrl=new Map(globalUploads.map(i=>[i.url,i]));
        for(const item of projectItems)if(item.tab==='uploaded' && !byUrl.has(item.url))byUrl.set(item.url,item);
        return [...byUrl.values()].filter(i=>!hiddenUrls.has(i.url));
    }
    const categories=()=>library()?.categories.filter(c=>c.type==='image') || [];
    function folderPath(id,byId){
        const path=[],visited=new Set();
        while(id && !visited.has(id)){
            const cat=byId?byId.get(id):categories().find(c=>c.id===id);if(!cat)break;
            visited.add(id);path.unshift(cat);id=cat.parent_id;
        }return path;
    }
    const folderLabel=cat=>folderPath(cat.id).map(c=>c.name).join(' / ');
    const underSelection=id=>folderPath(id).some(c=>selectedFolders.has(c.id));
    function enterFolder(id,keep=savedSidebar() && selecting){
        folder=id;resetSearch();tagFilter='';if(!keep)resetSelection();controls();draw();rows.scrollTop=0;
    }
    async function transferSaved(items,target){
        const id=library().id,ids=items.filter(item=>item.categoryId!==target.id).map(item=>item.id);
        const result=await json('/api/asset-library/items/move',request('POST',{library_id:id,target_library_id:id,target_category_id:target.id,ids}));
        catalog=result.library;
        if(result.moved!==ids.length)throw Error('部分资产已不存在，请重新选择');
    }
    async function moveSaved(item,target){
        if(busy || item.categoryId===target.id)return;busy=true;
        try{
            await transferSaved([item],target);
        }finally{busy=false;if(panel)draw();}
    }
    function folderCard(category,subtree){
        const card=button(category.name,()=>enterFolder(category.id));card.prepend(folderArtwork(category.folder_icon));
        card.className='smart-folder-card';card.setAttribute('aria-label','打开文件夹 · '+category.name);card.title=folderLabel(category);
        const valid=e=>!busy && draggedAsset && draggedAsset.lib===library().id && draggedAsset.item.categoryId!==category.id && e.dataTransfer.types.includes(dragType);
        card.ondragover=e=>{if(valid(e)){e.preventDefault();e.stopPropagation();e.dataTransfer.dropEffect='move';card.classList.add('drop-target');}};
        card.ondragleave=e=>{if(!card.contains(e.relatedTarget))card.classList.remove('drop-target');};
        card.ondrop=e=>{
            card.classList.remove('drop-target');
            if(!valid(e) || e.dataTransfer.getData(dragType)!==draggedAsset.item.id)return;
            e.preventDefault();e.stopPropagation();const {item}=draggedAsset;draggedAsset=null;moveSaved(item,category).catch(notify);
        };
        const tile=element('div','smart-saved-tile smart-folder-tile');
        if(savedSidebar()){
            const contents=subtree.flatMap(c=>(c.items || []).filter(item=>item.id).map(item=>({...item,categoryId:c.id})));
            const check=element('input','saved-asset-check saved-folder-check');
            check.type='checkbox';check.setAttribute('aria-label','选择文件夹 '+category.name);check.id='saved-folder-check-'+category.id;
            const picked=contents.filter(item=>selected.has(item.id)).length;
            check.checked=selectedFolders.has(category.id) || picked>0 && picked===contents.length;
            check.indeterminate=!check.checked && picked>0;
            check.disabled=busy;
            check.onchange=()=>{
                if(busy)return;
                if(selectedFolders.has(category.id)){
                    for(const item of contents)selected.delete(item.id);
                    for(const ancestor of folderPath(category.id))selectedFolders.delete(ancestor.id);
                    for(const child of subtree)selectedFolders.delete(child.id);
                }else{
                    selectedFolders.add(category.id);
                    if(!contents.every(item=>addSelection(selected,item)))limitNotice();
                }
                selecting=selected.size+selectedFolders.size>0;draw();
                document.getElementById(check.id)?.focus({preventScroll:true});
            };
            tile.append(card,check);
            if(selecting)return tile;
        }
        const more=button('',()=>openFolderMenu(more,category),'ellipsis','smart-saved-more');
        more.title='更多';more.setAttribute('aria-label','更多 · '+category.name);more.setAttribute('aria-haspopup','menu');more.setAttribute('aria-expanded','false');
        if(!tile.contains(card))tile.append(card);
        tile.append(more);return tile;
    }
    function openFolderMenu(anchor,category){
        const wasOpen=cardMenu?.anchor===anchor;dismissCardMenu();if(wasOpen)return;
        const lib=library().id,menu=element('div','smart-saved-menu smart-folder-menu');
        cardMenu=menu;menu.anchor=anchor;anchor.dataset.pinned='true';menu.setAttribute('role','menu');
        anchor.setAttribute('aria-expanded','true');
        folderIconMenu(menu,{element,button,icons,current:category.folder_icon,notify,save:async icon=>{
            const result=await json('/api/asset-library/categories/'+encodeURIComponent(category.id)+'/icon',request('PATCH',{library_id:lib,icon}));
            catalog=result.library;
            if(cardMenu===menu)dismissCardMenu();
            if(panel)draw();
        }});
        const items=category.items || [],nested=categories().some(c=>c.parent_id===category.id);
        const add=button(insertLabel,()=>{
            dismissCardMenu();
            if(!items.length){notify('文件夹内没有可添加的素材');return;}
            return addSaved(items,undefined,category.name);
        });
        add.setAttribute('role','menuitem');menu.prepend(add);
        const create=button('新建子文件夹',()=>{dismissCardMenu();newFolder(null,category.id);});
        create.disabled=Boolean(category.parent_id);
        const move=button('移动到',()=>{
            const destinations=[{id:'',name:'个人资产库'},...categories().filter(c=>!c.parent_id && c.id!==category.id)];
            menu.replaceChildren();
            for(const destination of destinations){
                const option=button(destination.name,async()=>{
                    const result=await json('/api/asset-library/categories/'+encodeURIComponent(category.id)+'/parent',request('PATCH',{library_id:lib,parent_id:destination.id}));
                    catalog=result.library;enterFolder(destination.id);
                });
                option.setAttribute('role','menuitem');option.disabled=destination.id===(category.parent_id || '') || Boolean(destination.id && nested);
                menu.append(option);
            }
            menu.querySelector('button:not(:disabled)')?.focus();
        });
        const download=button('下载',()=>{dismissCardMenu();return downloadArchive(items,category.name+'.zip');});
        const card=anchor.parentElement.querySelector('.smart-folder-card');
        const rename=button('重命名',()=>{dismissCardMenu();renameSaved(card,category,true);});
        const remove=button('删除',async()=>{
            dismissCardMenu();
            if(!confirm('从个人资产库删除文件夹「'+category.name+'」及其中的资产？'))return;
            await flush();
            const result=await json('/api/asset-library/categories/'+encodeURIComponent(category.id)+'?library_id='+encodeURIComponent(lib),{method:'DELETE'});
            catalog=result.library;enterFolder(category.parent_id || '');
        },null,'asset-remove');
        remove.disabled=nested;if(nested)remove.title='请先移出或删除子文件夹';
        for(const action of [create,move,download,rename,remove]){action.setAttribute('role','menuitem');menu.append(action);}
        (referenceDialog || document.body).append(menu);const r=anchor.getBoundingClientRect(),box=menu.getBoundingClientRect();
        menu.style.left=Math.max(6,Math.min(innerWidth-box.width-6,r.right-box.width))+'px';
        menu.style.top=Math.max(6,Math.min(innerHeight-box.height-6,r.bottom+4))+'px';
        add.focus();
    }
    function savedItems(){
        const cats=categories().filter(c=>query || tagFilter || (!folder && !agentPicker) || c.id===folder);
        return cats.flatMap(c=>(c.items || []).map(item=>({...item,categoryId:c.id,kind:item.kind || 'image',time:item.created_at || 0})));
    }
    const itemKey=item=>tab==='saved' && item.id?item.id:item.url;
    const savedSidebar=()=>tab==='saved' && !referenceDialog && !pickingReference?.();
    function unselectItem(key,item){
        if(!selected.delete(key))return false;
        if(savedSidebar())for(const parent of folderPath(item.categoryId))selectedFolders.delete(parent.id);
        return true;
    }
    function addSelection(choice,item){
        const key=itemKey(item);
        if(savedSidebar() && !choice.has(key) && choice.size>=savedSelectionLimit)return false;
        choice.set(key,item);return true;
    }
    const limitNotice=()=>notify('最多选择 '+savedSelectionLimit+' 项资产');
    function draw(){
        if(!panel)return;
        historyDurations?.disconnect();
        dismissCardMenu();
        if(tab==='saved' && searchTimer){
            const loading=element('div','smart-saved-search-loading');
            loading.setAttribute('role','status');loading.setAttribute('aria-label','正在搜索资产');
            rows.replaceChildren(loading);results.replaceChildren();return;
        }
        const items=tab==='saved'?savedItems().filter(i=>!tagFilter || i.tags?.includes(tagFilter)):tab==='uploaded'?uploadedItems():projectItems.filter(i=>i.tab==='history');
        const rating=tab==='history' && historyView?.rating;
        const seen=new Set(),shown=items.filter(i=>i.url && (tab==='saved' || !hiddenUrls.has(i.url)) && Object.hasOwn(tab==='saved'?savedTypes:mediaTypes,i.kind) && (!acceptKind || acceptKind(i.kind)) && (!rating || rating===i.rating) && (!kind || i.kind===kind) && (!query || (i.name || '').toLowerCase().includes(query.toLowerCase())))
            .sort((a,b)=>(b.time || 0)-(a.time || 0)).filter(i=>!seen.has(itemKey(i)) && seen.add(itemKey(i)));
        if((tab==='uploaded' && (agentPicker?uploadView.ascending:uploaded.ascending)) || (tab==='history' && historyView?.ascending))shown.reverse();
        rows.replaceChildren();
        const visible=savedSidebar() && selecting?new Set(categories().flatMap(c=>(c.items || []).map(itemKey))):new Set(shown.map(itemKey));
        for(const url of selected.keys())if(!visible.has(url))selected.delete(url);
        if(savedSidebar())for(const id of selectedFolders)if(!categories().some(c=>c.id===id))selectedFolders.delete(id);
        drawBatch(shown);
        const visibleFolders=tab==='saved' && (!selecting || savedSidebar() || agentPicker) && !query && !tagFilter?categories().filter(c=>(c.parent_id || '')===folder):[];
        const subtrees=new Map(visibleFolders.map(cat=>[cat.id,[]]));
        if(savedSidebar() && subtrees.size){
            const all=categories(),byId=new Map(all.map(cat=>[cat.id,cat]));
            for(const cat of all){
                const owner=folderPath(cat.id,byId).find(parent=>subtrees.has(parent.id));
                if(owner)subtrees.get(owner.id).push(cat);
            }
        }
        for(const cat of visibleFolders)rows.append(folderCard(cat,subtrees.get(cat.id)));
        const byDate=new Map();
        if(referenceDialog && tab==='history')for(const item of shown){
            const date=libraryDateLabel(item.time || item.created_at);
            if(!byDate.has(date))byDate.set(date,[]);byDate.get(date).push(item);
        }
        let previousDate;
        for(const item of shown){
            if(referenceDialog && tab==='history'){
                const date=libraryDateLabel(item.time || item.created_at);
                if(previousDate!==date){
                    const heading=element('h4','reference-library-date',date),group=byDate.get(date),check=element('input');
                    check.type='checkbox';check.setAttribute('aria-label','选择 '+date+' 的素材');
                    const count=group.filter(i=>selected.has(i.url)).length;
                    check.checked=count===group.length;check.indeterminate=count>0 && !check.checked;
                    check.onchange=()=>{
                        for(const i of group){
                            if(!check.checked)selected.delete(i.url);else if(available(i))selected.set(i.url,i);
                        }
                        selecting=selected.size>0;draw();
                    };
                    heading.append(check);rows.append(heading);previousDate=date;
                }
            }
            const local=/^\/(assets|output)\//.test(item.url),picture=item.kind==='image' || item.kind==='video' && local;
            const key=itemKey(item);
            const card=button('',()=>{
                if(!selecting && pickingReference?.())return tab==='saved'?addSaved([item]):insert(item,tab);
                if(!selecting && referenceDialog && tab==='history')return uploaded.preview(item,shown,{
                    add:(items,guard)=>insert(items,'history',undefined,undefined,guard),remove:removeHistoryItem,
                    rate:setHistoryRating,insertLabel,refresh:()=>{if(panel){controls();draw();}}
                });
                if(!selecting)return tab==='saved'?previewSaved(item,shown):tab==='uploaded'?uploaded.preview(item,shown):insert(item,tab);
                if(busy)return;
                if(!unselectItem(key,item) && !addSelection(selected,item))limitNotice();
                draw();
            },picture || item.kind==='text' || (referenceDialog && tab==='history' && item.kind==='video')?null:item.kind==='video'?'video':'audio-lines');
            card.className='smart-asset-card';card.title=(pickingReference?.()?'选择 ':tab==='history' && !referenceDialog?'添加到画布 · ':'预览 · ')+(item.name || mediaTypes[item.kind]);
            cardItems.set(card,item);
            if(selecting){card.title='选择 · '+(item.name || mediaTypes[item.kind]);card.setAttribute('aria-pressed',String(selected.has(key)));}
            if(referenceDialog && tab==='history' && item.kind==='video'){
                const video=element('video');video.muted=true;video.playsInline=true;video.loop=true;video.preload='none';
                if(local)video.poster='/api/media-preview?w=256&url='+encodeURIComponent(item.url);
                card.dataset.url=item.url;card.append(video);historyDurations.observe(card);
                card.onpointerenter=()=>{video.play().catch(()=>{});};
                card.onpointerleave=()=>{video.pause();if(video.readyState)video.currentTime=0;};
            }else if(picture){
                const img=element('img');img.alt='';img.loading='lazy';img.decoding='async';if(tab==='saved')img.draggable=false;
                img.src=local?'/api/media-preview?w=256&url='+encodeURIComponent(item.url):item.url;card.append(img);
            }
            if(item.kind==='text'){const preview=element('span','smart-saved-text-excerpt',item.excerpt || '文本');preview.setAttribute('aria-hidden','true');card.append(preview);}
            card.append(element('span','smart-asset-name',item.name || mediaTypes[item.kind]));
            if(tab==='saved' && item.id && (!selecting || !referenceDialog && !pickingReference?.())){
                card.draggable=true;
                card.ondragstart=e=>{
                    if(busy || card.disabled){e.preventDefault();return;}
                    draggedAsset={lib:library().id,canvas:graph().id,item};
                    e.dataTransfer.effectAllowed=selecting?'copy':'copyMove';e.dataTransfer.setData(dragType,item.id);
                };
                card.ondragend=()=>{draggedAsset=null;rows.querySelectorAll('.drop-target').forEach(el=>el.classList.remove('drop-target'));};
            }
            if(tab==='saved' && (item.id || agentPicker) && (!selecting || savedSidebar() || agentPicker)){
                const tile=element('div','smart-saved-tile');tile.append(card);
                if(savedSidebar() || agentPicker){
                    const check=element('input','saved-asset-check');check.type='checkbox';check.checked=selected.has(key);check.disabled=busy;
                    check.id=(agentPicker?'agent-':'')+'saved-asset-check-'+key;check.setAttribute('aria-label','选择 '+item.name);
                    if(agentPicker){check.disabled=busy || !available(item);if(selecting)card.disabled=check.disabled;}
                    check.onchange=()=>{
                        const focused=document.activeElement===check;
                        if(busy){check.checked=selected.has(key);return;}
                        if(!check.checked)unselectItem(key,item);else if(!addSelection(selected,item))limitNotice();
                        selecting=selected.size+selectedFolders.size>0;draw();if(focused)document.getElementById(check.id)?.focus({preventScroll:true});
                    };
                    tile.append(check);
                }
                if(!selecting && item.id){
                    const more=button('',()=>openCardMenu(more,card,item),'ellipsis','smart-saved-more');
                    more.title='更多';more.setAttribute('aria-label','更多 · '+item.name);more.setAttribute('aria-haspopup','menu');more.setAttribute('aria-expanded','false');tile.append(more);
                }
                rows.append(tile);
            }else if(referenceDialog && tab==='history'){
                const tile=element('div','reference-history-tile'),buttons=element('div','reference-history-actions');
                if(item.generated)card.append(element('small','reference-history-generated','AI生成'));
                const check=element('input','reference-history-check');check.type='checkbox';check.checked=selected.has(key);
                check.disabled=!available(item);
                if(selecting && check.disabled)card.disabled=true;
                check.setAttribute('aria-label','选择 '+(item.name || mediaTypes[item.kind]));
                check.onchange=()=>{if(check.checked)selected.set(key,item);else selected.delete(key);selecting=selected.size>0;draw();};
                tile.append(card,check);
                if(!selecting){
                    for(const [name,glyph,apply] of [[insertLabel,'plus',()=>insert(item,'history')],['下载','download',()=>uploaded.download(item)],['删除','trash-2',()=>removeHistoryItem(item)]]){
                        const action=button('',apply,glyph);action.disabled=name===insertLabel && check.disabled;action.title=name;action.setAttribute('aria-label',name+' · '+item.name);buttons.append(action);
                    }
                    tile.append(buttons);
                }
                rows.append(tile);
            }else if(tab==='uploaded' && !selecting){
                const tile=element('div','uploaded-tile'),buttons=element('div','uploaded-tile-actions');
                const apply=button('',()=>addUploads([item]),'plus'),download=button('',()=>uploaded.download(item),'download');
                for(const [b,name] of [[apply,'添加到画布'],[download,'下载']]){b.setAttribute('aria-label',name+' · '+item.name);b.title=name;buttons.append(b);}
                if(agentPicker){
                    const remove=button('',()=>removeUploads([item]),'trash-2');remove.title='删除';remove.setAttribute('aria-label','删除 · '+item.name);buttons.append(remove);
                }
                tile.append(card,buttons);rows.append(tile);
            }else rows.append(card);
        }
        const empty={history:agentPicker?'暂无历史记录':'暂无生成记录',uploaded:'暂无上传的资源',saved:'暂无已保存的资产'};
        results.textContent=status || (!shown.length && !visibleFolders.length?(query?'暂无匹配资产':empty[tab]):'');
        if(tab==='saved' && query && !status && !shown.length){
            results.replaceChildren(element('strong','','没有匹配的资产'),element('span','','未找到匹配的资源，请尝试其他搜索词'),
                button('清空关键词',()=>{search.value='';searchInput();}));
        }
        icons();
    }
    async function addSaved(items,point,groupName,current){
        const canvasId=graph().id,started=revision;
        const resolved=await Promise.all(items.map(async item=>item.kind==='text'?{...item,text:await readSavedAssetText(item)}:item));
        if(graph()?.id===canvasId && (!referenceDialog || referenceDialog.open && revision===started && tab==='saved') && (!current || current()))await insert(resolved,'saved',point,groupName,current);
    }
    function canDrop(data){
        return draggedAsset && graph()?.id===draggedAsset.canvas && data.types.includes(dragType);
    }
    function drop(data,point){
        if(!canDrop(data) || data.getData(dragType)!==draggedAsset.item.id)return;
        const {item}=draggedAsset;draggedAsset=null;
        return addSaved([item],point);
    }
    function previewSaved(item,items){
        const tags=button('',()=>editTags(tags,frame.current(),paintTags));
        function paintTags(){tags.textContent=frame.current().tags?.join('、') || '设置标签';tags.setAttribute('aria-label','设置标签');}
        const frame=assetDetailFrame({element,button,item,items,label:'资产预览',stageClass:'smart-asset-stage',dialogClass:'smart-asset-detail',async render(asset,body,info){
            tagTools.close();paintTags();add.disabled=false;
            const media=element(asset.kind==='text'?'pre':asset.kind==='image'?'img':asset.kind);
            body.replaceChildren(media);info.replaceChildren(element('span','',savedTypes[asset.kind]),tags);
            if(agentPicker){
                const fields=element('dl'),stamp=asset.created_at || asset.time,date=stamp && new Date(stamp<1e12?stamp*1000:stamp);
                for(const [label,value] of [['创作者',asset.creatorName || '—'],['创建于',date && Number.isFinite(date.getTime())?date.toLocaleString('zh-CN',{hour12:false}):'—']]){
                    const row=element('div');row.append(element('dt','',label),element('dd','',value));fields.append(row);
                }
                info.prepend(fields);
            }
            if(asset.kind==='text'){
                media.textContent='读取中…';try{media.textContent=await readSavedAssetText(asset);}catch(error){media.textContent=error.message;}
            }else{
                if(asset.kind==='image')media.alt=asset.name;else{media.controls=true;media.preload='metadata';}
                if(asset.kind==='video'){media.autoplay=true;media.loop=true;media.muted=true;media.playsInline=true;}
                media.src=asset.url;
            }
        }});
        const add=button(insertLabel,async()=>{
            if(add.disabled)return;
            const current=frame.guard();add.disabled=true;
            try{await addSaved([frame.current()],undefined,undefined,current);if(current())frame.close();}
            finally{if(current())add.disabled=false;}
        });
        const remove=button('删除',async()=>{const current=frame.guard();if(await removeSaved(frame.current()) && current())frame.close();},'trash-2','asset-remove');
        frame.footer.append(add,remove,button('下载',()=>uploaded.download(frame.current()),'download'));
        frame.dialog.addEventListener('close',()=>tagTools.close(),{once:true});frame.open();
    }
    function editTags(anchor,item,after){
        tagTools.picker(anchor,item.tags || [],async values=>{
            await tagTools.assign([item],values);after?.();if(panel){controls();draw();}
        });
    }
    function dismissCardMenu(){
        if(!cardMenu)return;cardMenu.anchor.setAttribute('aria-expanded','false');delete cardMenu.anchor.dataset.pinned;cardMenu.remove();cardMenu=null;
    }
    async function removeSaved(item){
        const id=library().id;
        if(!confirm('从个人资产库删除「'+item.name+'」？'))return false;
        await flush();
        const result=await json('/api/asset-library/items/delete',request('POST',{library_id:id,ids:[item.id]}));
        catalog=result.library;if(panel)draw();return true;
    }
    function openCardMenu(anchor,card,item){
        const wasOpen=cardMenu?.anchor===anchor;dismissCardMenu();if(wasOpen)return;
        const menu=element('div','smart-saved-menu');cardMenu=menu;menu.anchor=anchor;anchor.dataset.pinned='true';menu.setAttribute('role','menu');anchor.setAttribute('aria-expanded','true');
        const add=button(insertLabel,()=>{dismissCardMenu();return addSaved([item]);});
        const move=button('移动到',()=>{
            menu.replaceChildren();
            for(const cat of categories()){
                const entry=button(folderLabel(cat),()=>moveSaved(item,cat));entry.setAttribute('role','menuitem');entry.disabled=cat.id===item.categoryId;menu.append(entry);
            }
            menu.querySelector('button:not(:disabled)')?.focus();place();
        });move.disabled=categories().every(cat=>cat.id===item.categoryId);
        const rename=button('重命名',()=>{dismissCardMenu();renameSaved(card,item);});
        const tags=button('设置标签',()=>{dismissCardMenu();editTags(anchor,item);});
        const download=button('下载',()=>{dismissCardMenu();return uploaded.download(item);});
        const remove=button('删除',()=>{dismissCardMenu();return removeSaved(item);},null,'asset-remove');
        for(const entry of [add,move,tags,download,rename,remove]){entry.setAttribute('role','menuitem');menu.append(entry);}
        function place(){
            const r=anchor.getBoundingClientRect(),box=menu.getBoundingClientRect();
            menu.style.left=Math.max(6,Math.min(innerWidth-box.width-6,r.right-box.width))+'px';
            menu.style.top=(r.bottom+4+box.height<innerHeight?r.bottom+4:Math.max(6,r.top-box.height-4))+'px';
        }
        (referenceDialog || document.body).append(menu);place();add.focus();
    }
    function renameSaved(card,item,isFolder=false){
        const tile=card.parentElement,field=element('input','smart-saved-rename');field.maxLength=20;field.value=item.name;field.setAttribute('aria-label',isFolder?'重命名文件夹':'重命名资产');tile.append(field);card.disabled=true;
        tile.querySelector('.smart-saved-more').hidden=true;let finished=false;
        const finish=async save=>{
            if(finished)return;
            const name=field.value.trim();if(save && !name){notify('请输入名称');field.focus();return;}
            finished=true;
            if(save && name!==item.name){
                field.disabled=true;
                try{const result=await json('/api/asset-library/'+(isFolder?'categories/':'items/')+encodeURIComponent(item.id),request('PATCH',{name,library_id:library().id}));catalog=result.library;}
                catch(error){finished=false;field.disabled=false;notify(error);field.focus();return;}
            }
            draw();
        };
        field.onblur=()=>finish(true);
        field.onkeydown=e=>{
            if(!e.isComposing && ['Enter','Escape'].includes(e.key)){e.preventDefault();e.stopPropagation();finish(e.key==='Enter');}
        };field.focus();field.select();
    }
    async function downloadArchive(items,filename){
        if(!items.length){notify('没有可下载的素材');return;}
        if(items.length>1000)throw Error('每次最多下载 1000 项');
        const entries=items.map(({url,name,kind})=>({url,name:kind==='text' && name && !/\.txt$/i.test(name)?name+'.txt':name}));
        const response=await fetch('/api/canvas-assets/download',request('POST',{items:entries,filename}));
        if(!response.ok)throw Error('素材下载失败（'+response.status+'）');
        const url=URL.createObjectURL(await response.blob()),a=element('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
    }
    function drawBatch(shown){
        if(cardMenu?.classList.contains('saved-destination-menu'))dismissCardMenu();
        batch.replaceChildren();const items=[...selected.values()],folderIds=[...selectedFolders],count=items.length+folderIds.length;
        const historyFooter=referenceDialog && tab==='history',agentSaved=agentPicker && tab==='saved';
        if((historyFooter || savedSidebar() || agentPicker) && !count){selecting=false;return;}
        if(historyFooter || agentSaved){
            const strip=element('div','reference-selected-history');
            for(const item of items){
                const chip=button('',()=>{selected.delete(itemKey(item));draw();});
                chip.setAttribute('aria-label','取消 '+(item.name || mediaTypes[item.kind]));
                if(item.kind==='image' || item.kind==='video' && /^\/(assets|output)\//.test(item.url)){
                    const img=element('img');img.alt='';img.src=item.url.startsWith('/assets/') || item.url.startsWith('/output/')?'/api/media-preview?w=96&url='+encodeURIComponent(item.url):item.url;chip.append(img);
                }else chip.textContent=mediaTypes[item.kind];
                strip.append(chip);
            }
            batch.append(strip);
            if(historyFooter){
                const tally=Object.entries(referenceLimits).map(([kind,max])=>mediaTypes[kind]+' '+selectedKind(kind)+'/'+max).join(' · ');
                batch.append(element('span','reference-counts',tally));
            }
        }
        const personal=savedSidebar();
        const toggle=button(personal?'':historyFooter || agentSaved?'取消':selecting?'完成选择':'多选',()=>{if(selecting)resetSelection();else selecting=true;draw();},personal?'x':null);
        if(personal){toggle.setAttribute('aria-label','取消');toggle.title='退出批量操作';toggle.className='saved-batch-exit';}
        toggle.disabled=busy;batch.append(toggle);
        if(!selecting)return;
        const countText='已选 '+count+' 项';
        if(personal){
            const all=shown.length>0 && shown.every(item=>selected.has(itemKey(item)));
            const choose=button(countText,()=>{
                if(all)resetSelection();else if(!shown.every(item=>addSelection(selected,item)))limitNotice();
                draw();
                batch.querySelector('.saved-select-all')?.focus({preventScroll:true});
            },all?'check':'minus','saved-select-all');
            choose.setAttribute('role','checkbox');choose.setAttribute('aria-checked',all?'true':'mixed');
            choose.setAttribute('aria-label','全选资产');choose.title='全选资产';choose.disabled=busy || !shown.length;batch.append(choose);
        }else if(!agentSaved)batch.append(element('span',historyFooter?'reference-selected-count':'',countText));
        function action(label,run,glyph){
            const b=button(glyph?'':label,async()=>{
                if(busy || !count)return;busy=true;drawBatch(shown);
                try{await run();}catch(e){notify(e);}finally{busy=false;if(panel)draw();}
            },glyph);
            if(glyph){b.title=label;b.setAttribute('aria-label',label);b.className='saved-batch-action';}
            b.disabled=busy || !count;batch.append(b);return b;
        }
        if(historyFooter){action('添加',()=>insert(items,'history'));return;}
        const grouped=folderIds.length===1 && items.length && items.every(i=>underSelection(i.categoryId));
        const addToCanvas=async()=>{if(tab==='saved')await addSaved(items,undefined,grouped?categories().find(f=>f.id===folderIds[0])?.name:undefined);else if(tab==='uploaded')await addUploads(items);else await insert(items,tab);resetSelection();};
        function hoverMenu(label,glyph,options,closeDelay){
            const where=element('div','saved-asset-destination'),list=element('div','saved-destination-menu');
            const enabled=()=>options.filter(option=>!option.disabled);
            const anchor=button('',e=>{show(true);if(!e.detail)enabled()[0]?.focus();},glyph);
            if(glyph==='square-plus'){const chevron=element('i');chevron.dataset.lucide='chevron-down';anchor.append(chevron);}
            anchor.title=label;anchor.setAttribute('aria-label',label);anchor.setAttribute('aria-haspopup','menu');anchor.setAttribute('aria-expanded','false');
            anchor.disabled=busy || !count;list.setAttribute('role','menu');list.anchor=anchor;
            for(const option of options){option.setAttribute('role','menuitem');list.append(option);}
            let timer;
            function show(open){
                clearTimeout(timer);if(anchor.disabled || !anchor.isConnected)return;
                if(open && cardMenu!==list){
                    dismissCardMenu();cardMenu=list;where.append(list);anchor.setAttribute('aria-expanded','true');
                }else if(!open && cardMenu===list)dismissCardMenu();
            }
            where.onpointerenter=()=>{clearTimeout(timer);timer=setTimeout(()=>show(true),100);};
            where.onpointerleave=()=>{clearTimeout(timer);timer=setTimeout(()=>show(false),closeDelay);};
            where.onfocusout=e=>{if(!where.contains(e.relatedTarget))show(false);};
            where.onkeydown=e=>{
                if(e.key==='Escape' && cardMenu===list){e.stopPropagation();e.preventDefault();show(false);anchor.focus();return;}
                if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;
                e.preventDefault();show(true);
                const choices=enabled(),i=choices.indexOf(document.activeElement);
                const index=e.key==='Home'?0:e.key==='End'?choices.length-1:e.key==='ArrowDown'?(i+1)%choices.length:i<=0?choices.length-1:i-1;
                choices[index]?.focus();
            };
            where.append(anchor);batch.append(where);
        }
        if(personal && addToAgent){
            const canvas=action('添加到画布',async()=>{await addToCanvas();if(!isPinned())close();});
            const agent=action('添加到Agent',async()=>{await addToAgent(items);close();});
            if(!items.length){canvas.disabled=true;agent.disabled=true;}
            hoverMenu('添加到','square-plus',[canvas,agent],120);
        }else if(!agentSaved)action(insertLabel,addToCanvas);
        if(personal || agentSaved){
            const folders=categories(),targets=folderIds.length?[{id:'',name:'个人资产库'},...folders]:folders;
            const roots=folderIds.filter(id=>!underSelection(folders.find(c=>c.id===id)?.parent_id));
            const loose=items.filter(item=>!underSelection(item.categoryId));
            const destinations=targets.map(cat=>{
                const option=action(cat.id?folderLabel(cat):cat.name,async()=>{
                    const view=revision,from=folder;
                    if(!folderIds.length)await transferSaved(items,cat);
                    else{
                        const payload={library_id:library().id,folder_ids:folderIds,ids:items.map(i=>i.id),target_category_id:cat.id};
                        const result=await json('/api/asset-library/selection/move',request('POST',payload));
                        catalog=result.library;
                    }
                    if(panel && view===revision && from===folder)enterFolder(cat.id,false);
                });
                const same=roots.every(id=>(folders.find(c=>c.id===id)?.parent_id || '')===cat.id) && loose.every(item=>item.categoryId===cat.id);
                option.disabled=busy || underSelection(cat.id) || (!cat.id && loose.length>0) || same;return option;
            });
            hoverMenu('移动到','folder-input',destinations,200);
        }
        const download=action(agentSaved?'下载到本地':personal?'下载':'打包下载',()=>downloadArchive(items,'画布素材.zip'),personal || agentSaved?'download':null);
        if(personal && !items.length)download.disabled=true;
        if(tab==='saved'){
            if(!agentSaved){
                const tags=action('修改标签',async()=>{if(await tagTools.batch(items))resetSelection();},personal?'tags':null);
                if(!items.length)tags.disabled=true;
            }
            const remove=action(personal || agentSaved?'删除':'删除选中资产',async()=>{
                if(!confirm('从个人资产库删除选中的 '+count+' 项？'))return;
                await flush();
                const result=await json('/api/asset-library/items/delete',request('POST',{library_id:library().id,ids:items.map(i=>i.id)}));
                catalog=result.library;resetSelection();
            },personal || agentSaved?'trash-2':null);
            if(folderIds.length){remove.disabled=true;remove.title='请在文件夹菜单中管理删除';}
            if(agentSaved){batch.insertBefore(remove,batch.querySelector('.saved-asset-destination'));batch.insertBefore(download,batch.querySelector('.saved-asset-destination'));action('添加',addToCanvas);}
        }else{
            action('移除记录',async()=>{
                if(tab==='uploaded')return removeUploads(items);
                const collection=tab;
                if(!confirm('从'+tabs[collection]+'移除选中的 '+count+' 条记录？已添加到画布的素材仍可使用。'))return;
                const result=await json('/api/smart-canvas/asset-history/hidden/'+collection,request('POST',items.map(i=>i.url)));
                if(tab===collection){hiddenUrls=new Set(result.urls);resetSelection();}
            });
            action(tab==='uploaded'?'保存到资产':'保存到个人库',async()=>{if(await saveItems(items))resetSelection();});
        }
    }
    async function saveItems(items){
        if(saveDialogOpen || !items.length)return false;
        if(items.length>200)throw Error('每次最多保存 200 项');
        if(items.some(i=>i.kind==='text' && !i.text?.trim()))throw Error('文本资产需要正文');
        saveDialogOpen=true;
        try{return await editSaveDraft(items);}
        finally{saveDialogOpen=false;}
    }
    async function editSaveDraft(items){
        const data=await json('/api/asset-library');catalog=data.library;
        const libId=library()?.id;if(!libId)throw Error('未找到个人资产库');
        const dialog=element('dialog','smart-save-assets'),draft=items.map(i=>({...(i.kind==='text'?{kind:'text',text:i.text}:{url:i.url}),name:(i.name || savedTypes[i.kind] || '未命名').slice(0,50)}));
        const title=element('strong','','保存资产'),grid=element('div','smart-save-previews'),form=element('div','smart-save-fields'),footer=element('footer');
        const select=element('select'),output=element('output'),single=items.length===1;
        dialog.setAttribute('aria-label',title.textContent);select.setAttribute('aria-label','保存到文件夹');output.setAttribute('aria-live','polite');
        const cancel=button('取消',()=>dialog.close()),save=button('保存',commit);let waiting=false,partial='';
        function enable(){
            save.disabled=waiting || !select.value || !draft.every(i=>i.name.trim());
            cancel.disabled=waiting;select.disabled=waiting;create.disabled=waiting;setTags.disabled=waiting;
            for(const edit of dialog.querySelectorAll('.smart-save-tile input,.smart-save-name,.smart-save-fields input,.smart-save-fields form button'))edit.disabled=waiting;
        }
        for(const [i,item] of items.entries()){
            const tile=element('div','smart-save-tile'),local=/^\/(assets|output)\//.test(item.url);
            if(item.kind==='text'){
                tile.append(element('pre','smart-save-text',item.text));
            }else if(item.kind==='image' || item.kind==='video' && local){
                const img=element('img');img.alt='';img.loading='lazy';img.src=local?'/api/media-preview?w=384&url='+encodeURIComponent(item.url):item.url;tile.append(img);
            }else{tile.append(element('span','smart-save-preview-kind',mediaTypes[item.kind] || '素材'));}
            grid.append(tile);
            const field=element('input');field.maxLength=50;field.setAttribute('aria-label','资产名称');field.value=draft[i].name;
            if(single){
                const label=element('label','','资产名称'),limit=element('small','',field.value.length+' / 50');label.append(field,limit);form.append(label);
                field.oninput=()=>{draft[i].name=field.value;limit.textContent=field.value.length+' / 50';enable();};
            }else{
                const name=button(draft[i].name,()=>{name.hidden=true;field.hidden=false;field.value=draft[i].name;field.focus();field.select();});
                name.className='smart-save-name';name.title='重命名';name.setAttribute('aria-label',draft[i].name);field.hidden=true;
                function finish(apply){
                    if(field.hidden)return;
                    if(apply && field.value.trim())draft[i].name=field.value.trim();
                    name.textContent=draft[i].name;name.setAttribute('aria-label',draft[i].name);field.hidden=true;name.hidden=false;
                }
                field.onblur=()=>finish(true);
                field.onkeydown=e=>{if(['Enter','Escape'].includes(e.key)){e.preventDefault();e.stopPropagation();finish(e.key==='Enter');name.focus();}};
                tile.append(name,field);
            }
        }
        if(single)grid.classList.add('single');
        const destination=element('label','','保存位置');destination.append(select);form.append(destination);
        let saveTags=[];
        const setTags=button('请选择标签',()=>tagTools.picker(setTags,saveTags,values=>{
            saveTags=values;setTags.textContent=values.join('、') || '请选择标签';
        }));
        setTags.setAttribute('aria-label','设置标签');
        const tagLabel=element('label','','设置标签');tagLabel.append(setTags);form.append(tagLabel);
        const create=button('新建文件夹',()=>{newFolderForm.hidden=false;folderName.focus();});
        const newFolderForm=element('form'),folderName=element('input'),createFolder=element('button','','创建');
        folderName.required=true;folderName.maxLength=50;folderName.placeholder='文件夹名称';folderName.setAttribute('aria-label','文件夹名称');
        createFolder.type='submit';newFolderForm.hidden=true;
        newFolderForm.append(folderName,createFolder,button('取消新建',()=>{newFolderForm.hidden=true;folderName.value='';create.focus();}));
        newFolderForm.onsubmit=async e=>{
            e.preventDefault();const name=folderName.value.trim();if(!name || waiting)return;
            waiting=true;enable();createFolder.disabled=true;
            try{
                const result=await json('/api/asset-library/categories',request('POST',{library_id:libId,name,type:'image'}));
                catalog=result.library;select.add(new Option(result.category.name,result.category.id));select.value=result.category.id;
                newFolderForm.hidden=true;folderName.value='';output.textContent='';
            }catch(error){output.textContent=error.message;}
            finally{waiting=false;createFolder.disabled=false;enable();}
        };
        async function commit(){
            if(save.disabled || waiting)return;waiting=true;enable();output.textContent='';
            const entries=draft.map(i=>({...i,name:i.name.trim(),...(saveTags.length?{tags:saveTags}:{})}));
            try{
                const result=await json('/api/asset-library/items/batch',request('POST',{source:'smart_canvas',library_id:libId,category_id:select.value,items:entries}));
                catalog=result.library;
                if(result.items.length!==entries.length)partial='已保存 '+result.items.length+' / '+entries.length+' 项';
                else notify('资产保存成功');
                dialog.close('save');
            }catch(error){output.textContent=error.message;}
            finally{waiting=false;enable();}
        }
        dialog.oncancel=e=>{if(waiting)e.preventDefault();};
        dialog.onkeydown=e=>{
            if(e.key==='Enter' && !e.isComposing && !e.shiftKey && !e.target.closest('button,form,select')){
                e.preventDefault();commit();
            }
        };
        for(const c of categories())select.add(new Option(folderLabel(c),c.id));
        if(folder && [...select.options].some(o=>o.value===folder))select.value=folder;
        select.onchange=enable;form.append(create,newFolderForm,output);footer.append(cancel,save);dialog.append(title,grid,form,footer);enable();
        document.body.append(dialog);dialog.showModal();
        try{await new Promise(resolve=>dialog.addEventListener('close',resolve,{once:true}));}
        finally{tagTools.close();dialog.remove();if(panel && tab==='saved'){controls();draw();}}
        if(partial)throw Error(partial);
        return dialog.returnValue==='save';
    }
    function controls(){
        for(const t of panel.querySelectorAll('[role=tab]')){
            const active=t.dataset.collection===tab;
            t.setAttribute('aria-selected',String(active));
            if(!referenceDialog)t.tabIndex=active?0:-1;
        }
        tools.replaceChildren();actions.replaceChildren();folders.replaceChildren();
        panel.dataset.collection=tab;
        if(!searchTimer && document.activeElement!==search)search.value=query;
        searchBox.classList.toggle('saved-search',tab==='saved');
        searchToggle.hidden=tab!=='saved';searchClear.hidden=tab!=='saved';
        search.tabIndex=tab!=='saved' || searchBox.dataset.open==='true'?0:-1;
        if(!referenceDialog){
            search.type=tab==='saved'?'text':'search';
            search.disabled=tab==='saved' && search.tabIndex<0;
        }
        panel.classList.toggle('uploaded-page',tab==='uploaded');
        panel.classList.toggle('uploaded-expanded',tab==='uploaded' && uploaded.expanded);
        panel.style.setProperty('--uploaded-card',uploaded.width+'px');
        if(tab!=='saved'){
            const scopeRow=element('div','smart-assets-scopes');tools.append(scopeRow);
            for(const [key,label] of [['project','本项目'],['all','全部项目']]){
                const current=tab==='uploaded'?uploadScope:scope;
                const b=button(label,()=>{if(current===key)return;if(tab==='uploaded')uploadScope=key;else scope=key;refresh();});b.setAttribute('aria-pressed',String(current===key));scopeRow.append(b);
            }
            if(tab==='uploaded'){
                const counts={'':0};for(const i of uploadedItems()){counts['']++;counts[i.kind]=(counts[i.kind] || 0)+1;}
                uploaded.controls({host:tools,scope:uploadScope,kind,counts,viewControl:uploadView?.control,view:()=>{controls();draw();},setKind:value=>{kind=value;resetSelection();controls();draw();},
                    upload:()=>{const id=graph().id;uploaded.pick(id,value=>{
                        if(!panel || tab!=='uploaded' || uploadScope!=='project' || graph().id!==id)return;
                        if(value===null){controls();return;}if(typeof value==='string')kind=value;return refresh();
                    });}});
                icons();return;
            }
        }else{
            folders.append(element('strong','','个人资产'));
            if(libraries().length>1){
                const select=element('select');select.setAttribute('aria-label','个人资产库');
                for(const lib of libraries())select.add(new Option(lib.name,lib.id));select.value=library().id;
                select.onchange=()=>{activeLibrary=select.value;folder='';tagFilter='';controls();draw();};folders.append(select);
            }
            const currentFolder=categories().find(c=>c.id===folder);
            if(agentPicker){
                if(currentFolder){
                    folders.firstElementChild.remove();
                    folders.prepend(button('个人资产库',()=>enterFolder('')));
                    for(const parent of folderPath(folder))folders.append(element('span','','/'),parent.id===folder?element('strong','',parent.name):button(parent.name,()=>enterFolder(parent.id)));
                }
            }else{
                const list=element('select');list.setAttribute('aria-label','资产文件夹');list.add(new Option('全部文件夹',''));
                for(const cat of categories())list.add(new Option(folderLabel(cat),cat.id));list.value=folder;list.onchange=()=>enterFolder(list.value);folders.append(list);
                if(currentFolder){
                    const back=button('',()=>enterFolder(currentFolder.parent_id || ''),'arrow-left');back.title='返回上一级';back.setAttribute('aria-label',back.title);folders.prepend(back);
                    const edit=button('',()=>newFolder(currentFolder),'pencil');edit.title='重命名文件夹';edit.setAttribute('aria-label',edit.title);folders.append(edit);
                }
            }
            const menu=element('div','smart-asset-menu');menu.hidden=true;menu.setAttribute('role','group');menu.setAttribute('aria-label','新建资产选项');
            const toggle=button(agentPicker?'新建':'新建资产',()=>{menu.hidden=!menu.hidden;toggle.setAttribute('aria-expanded',String(!menu.hidden));},'plus');
            toggle.setAttribute('aria-expanded','false');toggle.disabled=busy || !library();
            function dismiss(){menu.hidden=true;toggle.setAttribute('aria-expanded','false');}
            const create=button('新建文件夹',()=>{dismiss();newFolder();},'folder-plus');
            if(currentFolder?.parent_id){create.disabled=true;create.title='二级文件夹内不可再创建文件夹';}
            const add=button('上传资产',()=>{dismiss();chooseFile();},'upload');add.disabled=!categories().length;
            if(!add.disabled)add.title='上传到 '+(categories().find(c=>c.id===folder) || categories()[0]).name;
            menu.append(create,add);actions.append(toggle,menu);
            if(agentPicker){
                if(library())tagTools.filters(tools,tagFilter,value=>{tagFilter=value;if(value)folder='';resetSelection();controls();draw();});
                icons();return;
            }
        }
        const types=element('div','smart-assets-types');tools.append(types);
        for(const [key,label] of [['','全部'],...Object.entries(tab==='saved'?savedTypes:mediaTypes)]){
            if(key && acceptKind && !acceptKind(key))continue;
            const b=button(label,()=>{kind=key;controls();draw();});b.setAttribute('aria-pressed',String(kind===key));types.append(b);
            if(referenceDialog && tab==='history'){
                const matching=projectItems.filter(i=>i.tab===tab && (!key || i.kind===key) && acceptKind(i.kind) && !hiddenUrls.has(i.url));
                b.append(element('span','reference-library-count',String(new Set(matching.map(i=>i.url)).size)));
            }
        }
        if(referenceDialog && tab==='history')types.append(historyView.control);
        if(tab==='saved' && library())tagTools.filters(tools,tagFilter,value=>{tagFilter=value;if(value)folder='';resetSelection();controls();draw();});
        icons();
    }
    function enableBoxSelection(grid){
        let drag,swallowClick=false;
        grid.onpointerdown=e=>{
            swallowClick=false;
            if((!selecting && !savedSidebar()) || busy || e.button!==0 || e.pointerType!=='mouse' || e.target.closest('.smart-asset-card[draggable=true],.saved-asset-check,.smart-saved-more,.smart-folder-card'))return;
            const add=e.shiftKey || e.ctrlKey || e.metaKey;
            drag={id:e.pointerId,x:e.clientX,y:e.clientY,add,base:add?new Map(selected):new Map()};
        };
        grid.onpointermove=e=>{
            if(!drag || drag.id!==e.pointerId)return;
            if(!(e.buttons & 1)){end(false);return;}
            if(!drag.box){
                if(Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<5)return;
                drag.box=element('div','smart-asset-marquee');grid.append(drag.box);grid.setPointerCapture(e.pointerId);
            }
            const bounds=grid.getBoundingClientRect();
            const x=Math.max(bounds.left,Math.min(bounds.right,e.clientX)),y=Math.max(bounds.top,Math.min(bounds.bottom,e.clientY));
            const left=Math.min(x,drag.x),right=Math.max(x,drag.x),top=Math.min(y,drag.y),bottom=Math.max(y,drag.y);
            Object.assign(drag.box.style,{left:left+'px',top:top+'px',width:right-left+'px',height:bottom-top+'px'});
            drag.next=new Map(drag.base);drag.limited=false;
            for(const card of grid.querySelectorAll('.smart-asset-card')){
                const item=cardItems.get(card),r=card.getBoundingClientRect();
                const key=itemKey(item);
                if(r.right>=left && r.left<=right && r.bottom>=top && r.top<=bottom &&
                    (!referenceDialog || tab!=='history' || available(item,drag.next)) && !addSelection(drag.next,item))drag.limited=true;
                card.setAttribute('aria-pressed',String(drag.next.has(key)));
            }
        };
        function end(apply){
            if(!drag)return;
            if(drag.box){
                if(apply){if(!drag.add)selectedFolders.clear();selected.clear();for(const [url,item] of drag.next)selected.set(url,item);if(savedSidebar())selecting=selected.size+selectedFolders.size>0;}
                if(apply && drag.limited)limitNotice();
                drag.box.remove();swallowClick=apply;draw();
            }
            drag=null;
        }
        grid.onpointerup=()=>end(true);
        grid.onpointercancel=()=>end(false);
        grid.addEventListener('click',e=>{if(swallowClick){swallowClick=false;e.stopPropagation();}},true);
        grid.ondragstart=e=>{if(selecting && !e.target.closest('.smart-asset-card[draggable=true]'))e.preventDefault();};
    }
    function newFolder(category=null,parentId=folder){
        if(actions.querySelector('form'))return;
        const form=element('form'),name=element('input');name.required=true;name.maxLength=category?20:120;name.placeholder='文件夹名称';name.setAttribute('aria-label',name.placeholder);
        name.value=category?.name || '';
        const submit=element('button','',category?'保存':'创建');submit.type='submit';form.append(name,submit,button('取消',()=>form.remove()));
        form.onkeydown=e=>{if(e.key==='Escape' && !e.isComposing){e.preventDefault();e.stopPropagation();form.remove();}};
        form.onsubmit=async e=>{
            e.preventDefault();if(!name.value.trim() || busy)return;
            busy=true;submit.disabled=true;const id=library().id;
            try{
                const reply=category?await json('/api/asset-library/categories/'+encodeURIComponent(category.id),request('PATCH',{library_id:id,name:name.value.trim()})):
                    await json('/api/asset-library/categories',request('POST',{library_id:id,name:name.value.trim(),type:'image',...(parentId?{parent_id:parentId}:{})}));
                catalog=reply.library;activeLibrary=id;folder=reply.category.id;form.remove();
            }catch(err){notify(err);}
            finally{busy=false;submit.disabled=false;if(panel && !form.isConnected){controls();draw();}}
        };actions.append(form);name.focus();if(category)name.select();
    }
    function chooseFile(){
        const category=categories().find(c=>c.id===folder) || categories()[0],id=library()?.id;
        if(!category || busy)return;
        const input=element('input');input.type='file';input.accept='image/*,video/*,audio/*';
        input.onchange=async()=>{
            const file=input.files[0];if(!file || busy)return;busy=true;if(panel)controls();
            try{
                const form=new FormData();form.append('files',file,file.name);
                const {files}=await json('/api/local-assets/upload',{method:'POST',body:form}),uploaded=files?.[0];
                if(!uploaded?.url)throw Error('上传未返回可保存的媒体');
                const reply=await json('/api/asset-library/items',request('POST',{library_id:id,category_id:category.id,name:file.name,url:uploaded.url}));
                catalog=reply.library;activeLibrary=id;folder=category.id;resetSearch();kind='';
            }catch(err){notify(err);}finally{busy=false;if(panel){controls();draw();}}
        };input.click();
    }
    async function refresh(){
        const run=++revision;resetSelection();status='加载中…';projectItems=[];globalUploads=[];controls();draw();
        try{
            if(tab==='saved'){
                const result=await json('/api/asset-library');if(run!==revision)return;catalog=result.library;
                if(!categories().some(c=>c.id===folder))folder='';
            }else{
                const collection=await readCanvasCollection(graph(),tab==='uploaded'?uploadScope:scope,tab,json,cache,()=>run===revision);
                if(run!==revision)return;
                ({projectItems,globalUploads,hiddenUrls}=collection);
            }
            status='';controls();draw();
        }catch(err){if(run===revision){status=err.message || '资产加载失败';draw();}}
    }
    function showSearch(open,animate=false){
        searchBox.dataset.open=String(open);searchBox.dataset.motion=String(animate);
        searchToggle.setAttribute('aria-expanded',String(open));searchToggle.setAttribute('aria-hidden',String(open));searchToggle.tabIndex=open?-1:0;
        search.tabIndex=searchClear.tabIndex=open?0:-1;
        if(!referenceDialog){
            search.disabled=tab==='saved' && !open;
            searchClear.disabled=!open;
        }
        if(open)search.focus({preventScroll:true});
    }
    function closeSidebarSearch(){
        search.value='';searchInput();showSearch(false);searchToggle.focus({preventScroll:true});
    }
    function resetSearch(){
        clearTimeout(searchTimer);searchTimer=null;query='';search.value='';showSearch(false);
    }
    function searchInput(){
        const next=search.value.trim();
        if(tab!=='saved'){query=next;draw();return;}
        clearTimeout(searchTimer);searchTimer=null;
        if(next && next!==query){
            searchTimer=setTimeout(()=>{searchTimer=null;query=next;draw();},300);
        }else query=next;
        draw();
    }
    function open(){
        if(panel || !graph())return;
        closeNodeList?.();
        panel=element('section','smart-assets-panel');if(agentPicker)referenceDialog.classList.add('agent-asset-picker');if(!referenceDialog)panel.id='smartAssetPanel';panel.setAttribute('aria-label','资产库');
        panel.addEventListener('pointerdown',e=>{
            if(!e.target.closest('.smart-assets-actions')){const menu=actions?.querySelector('.smart-asset-menu');if(menu){menu.hidden=true;actions.querySelector('[aria-expanded]').setAttribute('aria-expanded','false');}}
        });
        const head=element('div','smart-assets-head'),tablist=element('div','smart-assets-tabs');tablist.setAttribute('role','tablist');tablist.setAttribute('aria-label','资产库');
        if(referenceDialog){
            head.append(element('span','reference-library-title','资产库'));
            tablist.setAttribute('aria-orientation','vertical');
        }
        for(const [key,label] of Object.entries(tabs)){
            const b=button(label,()=>{
                if(tab===key)return;
                tab=key;kind='';resetSearch();folder='';tagFilter='';rows.scrollTop=0;refresh();
            },referenceDialog?{history:'history',saved:'folder-heart',uploaded:'upload'}[key]:null);
            if(!referenceDialog)b.replaceChildren(element('span','',label));
            b.dataset.collection=key;b.setAttribute('role','tab');tablist.append(b);
        }
        if(referenceDialog)head.append(tablist);
        else{
            head.append(element('span','asset-sidebar-title','资产库'),drawerPinButton(panel,button,isPinned(),on=>{setPinned(on);measurePinnedDrawer(on?panel:null);}));
            tablist.onkeydown=e=>{
                const tabs=Array.from(tablist.children),index=tabs.indexOf(e.target);
                if(index<0)return;
                const next={ArrowRight:(index+1)%tabs.length,ArrowLeft:(index+tabs.length-1)%tabs.length,Home:0,End:tabs.length-1}[e.key];
                if(next===undefined)return;
                e.preventDefault();e.stopPropagation();tabs[next].focus();tabs[next].click();
            };
        }
        searchBox=element('div','asset-search-box');search=element('input');search.type='search';search.placeholder='搜索资产';search.setAttribute('aria-label','搜索资产');search.oninput=searchInput;
        searchToggle=button('',e=>showSearch(true,e.detail>0),'search','saved-search-toggle');searchToggle.setAttribute('aria-label',referenceDialog?'搜索':'搜索资产');
        searchClear=button('',e=>{
            if(search.value){search.value='';searchInput();search.focus();}
            else{showSearch(false,e.detail>0);searchToggle.focus();}
        },'x','saved-search-clear');searchClear.setAttribute('aria-label',referenceDialog?'清空关键词':'关闭搜索');
        searchBox.append(searchToggle,search,searchClear);showSearch(false);if(tab==='saved' && query)showSearch(true);
        if(!referenceDialog)searchBox.addEventListener('keydown',e=>{
            if(tab!=='saved' || e.key!=='Escape')return;
            e.stopPropagation();
            if(e.isComposing || e.keyCode===229)return;
            if(searchBox.dataset.open==='true'){e.preventDefault();closeSidebarSearch();}
        });
        searchBox.onmousedown=e=>{if(tab==='saved' && searchBox.dataset.open==='true' && e.target!==search)e.preventDefault();};
        tools=element('div','smart-assets-filters');actions=element('div','smart-assets-actions');folders=element('div','smart-assets-folders');
        results=element('output');results.setAttribute('aria-live','polite');rows=element('div','smart-assets-results');enableBoxSelection(rows);
        batch=element('div','smart-assets-batch');
        const searchHeader=element('div','asset-search-header');searchHeader.append(folders,searchBox);
        panel.append(head);if(!referenceDialog)panel.append(tablist);
        panel.append(searchHeader,tools,actions,batch,results,rows);
        if(referenceDialog){
            const dismiss=button('',()=>referenceDialog.close(),'x','reference-library-close');
            dismiss.setAttribute('aria-label','关闭资产库');panel.append(dismiss);referenceDialog.append(panel);
        }else{
            panel.append(resizeHandle(panel,'smart-canvas:assets-panel-width'));document.body.append(panel);trigger.setAttribute('aria-expanded','true');
        }
        if(isPinned())measurePinnedDrawer(panel);
        refresh();
    }
    if(referenceDialog){
        const outside=e=>{
            if(cardMenu && !cardMenu.contains(e.target) && !cardMenu.anchor.contains(e.target))dismissCardMenu();
            if(panel && tab==='saved' && searchBox.dataset.open==='true' && !search.value.trim() && !searchBox.contains(e.target))showSearch(false);
        };
        referenceDialog.addEventListener('pointerdown',outside);
        referenceDialog.addEventListener('close',()=>{historyDurations.disconnect();close();},{once:true});
        open();return;
    }
    trigger.onclick=()=>{if(!panel)open();};
    document.addEventListener('keydown',e=>{
        if(!panel || e.key!=='Escape' || document.querySelector('dialog:modal'))return;
        if(cardMenu){cardMenu.anchor.focus();dismissCardMenu();return;}
        const toggle=actions.querySelector('[aria-expanded=true]');
        if(toggle){toggle.click();toggle.focus();}else if(!isPinned()){close();trigger.focus();}
    });
    document.addEventListener('pointerdown',e=>{
        if(panel && tab==='saved' && searchBox.dataset.open==='true' && !search.value.trim() && !searchBox.contains(e.target))showSearch(false);
        if(cardMenu && !cardMenu.contains(e.target) && !cardMenu.anchor.contains(e.target))dismissCardMenu();
        if(panel && e.target.closest('nav button,.canvas-navigation button') && !trigger.contains(e.target))close();
    });
    return {open,close,saveItems,canDrop,drop};
}
