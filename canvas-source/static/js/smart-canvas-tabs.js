import {watermarkSettings} from './smart-canvas-image-download.js';

function tabIcon(name){
    const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),use=document.createElementNS(ns,'use');
    svg.setAttribute('width','16');svg.setAttribute('height','16');svg.setAttribute('aria-hidden','true');
    use.setAttribute('href','/static/media/canvas-sidebar.svg?v=2026.09.29.1796156147#tab-'+name);svg.append(use);return svg;
}

export function confirmCanvasAction(kind,title,message,returnTo,action='确定',perform){
    const dialog=document.getElementById('canvasDeleteDialog');
    if(dialog.open)return false;
    dialog.dataset.kind=kind;
    dialog.classList.toggle('canvas-delete-warning',['canvas','conversation','layers'].includes(kind));
    document.getElementById('canvasDeleteHeading').textContent=title;
    const description=document.getElementById('canvasDeleteMessage'),form=dialog.querySelector('form');
    description.textContent=message;
    form.querySelector('[value="cancel"]').textContent=kind==='layers'?'继续编辑':'取消';
    form.querySelector('[value="confirm"]').textContent=action;
    dialog.returnValue='';
    return new Promise((resolve,reject)=>{
        const events=new AbortController(),options={signal:events.signal};
        description.addEventListener('dblclick',()=>{
            const range=document.createRange();range.selectNodeContents(description);
            const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
        },options);
        if(perform)form.addEventListener('submit',async e=>{
            if(e.submitter?.value!=='confirm')return;
            e.preventDefault();
            if(dialog.hasAttribute('aria-busy'))return;
            dialog.setAttribute('aria-busy','true');
            for(const b of form.elements)b.disabled=true;
            try{await perform();}catch(error){reject(error);}
            finally{if(!events.signal.aborted && dialog.open)dialog.close('confirm');}
        },options);
        dialog.addEventListener('close',()=>{
            events.abort();
            if(perform){dialog.removeAttribute('aria-busy');for(const b of form.elements)b.disabled=false;}
            const confirmed=dialog.returnValue==='confirm';
            if(!confirmed && returnTo?.isConnected)returnTo.focus({preventScroll:true});
            resolve(confirmed);
        },{once:true});
        dialog.showModal();
    });
}
export {confirmCanvasAction as confirmCanvasDelete};

export function projectCanvases({graph,currentGraph,flush,json,request,menu,hideMenu,closeDrawers,element,button,icons,notify}){
    const byId=id=>document.getElementById(id);
    const confirmDelete=(kind,message,returnTo)=>confirmCanvasAction(kind,kind==='canvas'?'删除画布':'删除项目',message,returnTo);
    const tabs=byId('canvasTabs'),active=byId('activeCanvasTab'),picker=byId('listProjectCanvases'),create=byId('createProjectCanvas');
    let switching=false;
    const projectsApi='/api/smart-canvas/projects',projectMenu=byId('projectMenu'),space=byId('spaceName'),share=byId('canvasShare');
    let project;
    const viewport=byId('canvasTabViewport'),[scrollLeft,scrollRight]=viewport.querySelectorAll('.canvas-tab-scroll');
    active.firstElementChild.replaceWith(tabIcon('canvas'));
    for(const [control,name] of [[scrollLeft,'scroll-left'],[scrollRight,'scroll-right'],[create,'add-canvas'],[picker,'all-canvases']])control.replaceChildren(tabIcon(name));
    let lastTarget,lastWidth;
    function measureTabs(){
        const availableWidth=viewport.clientWidth-parseFloat(getComputedStyle(viewport).paddingLeft);
        const overflow=tabs.scrollWidth>availableWidth+1;
        scrollLeft.hidden=scrollRight.hidden=!overflow || viewport.clientWidth<116;
        const target=tabs.querySelector('.editing') || active.parentElement;
        if(target && tabs.contains(target) && (target!==lastTarget || tabs.clientWidth!==lastWidth)){
            tabs.scrollLeft+=target.getBoundingClientRect().left-tabs.getBoundingClientRect().left;
        }
        lastTarget=target;lastWidth=tabs.clientWidth;
        scrollLeft.disabled=tabs.scrollLeft<=1;
        scrollRight.disabled=tabs.scrollWidth-tabs.clientWidth-tabs.scrollLeft<=1;
        viewport.classList.toggle('fade-left',overflow && !scrollLeft.disabled);
        viewport.classList.toggle('fade-right',overflow && !scrollRight.disabled);
        const inactive=tabs.querySelector('.canvas-tab-row:not(.current,.editing)');
        viewport.classList.toggle('compressed',!!inactive && inactive.offsetWidth<139);
    }
    for(const [control,direction] of [[scrollLeft,-1],[scrollRight,1]]){
        control.onclick=()=>tabs.scrollBy({left:direction*Math.max(28,Math.round(tabs.clientWidth*.75)),
            behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
    }
    tabs.addEventListener('scroll',measureTabs,{passive:true});
    const tabSize=new ResizeObserver(measureTabs);tabSize.observe(viewport);tabSize.observe(tabs);
    tabs.onkeydown=e=>{
        if(e.target.getAttribute('role')!=='tab' || !['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
        e.preventDefault();e.stopPropagation();
        const list=[...tabs.querySelectorAll('[role=tab]')],index=list.indexOf(e.target);
        let next=(index+(e.key==='ArrowLeft'?-1:1)+list.length)%list.length;
        if(e.key==='Home')next=0;
        if(e.key==='End')next=list.length-1;
        list[next].focus();list[next].scrollIntoView({block:'nearest',inline:'nearest'});
    };
    const renames=new Map();
    async function saveBeforeLeaving(){
        await Promise.all([...renames.values()].map(change=>change.done));
        await flush();
    }
    async function leave(url,topLevel=false){
        await saveBeforeLeaving();
        (topLevel?window.top:window).location.assign(url);
    }
    function openMenu(trigger,rows,side=false){
        if(trigger.getAttribute('aria-expanded')==='true'){hideMenu();return;}
        const r=trigger.getBoundingClientRect();
        menu(side?r.right+12:r.left,side?r.bottom-rows.length*32-16:r.bottom+4,rows,trigger);
    }
    const action=(name,run)=>button(name,()=>{hideMenu();return run();});
    const setSpace=name=>{space.value=space.defaultValue=name;space.disabled=false;};
    const projectUrl=()=>projectsApi+'/'+encodeURIComponent(project.smart_project_id);
    space.onfocus=()=>space.select();
    space.onkeydown=e=>{
        if(e.isComposing || e.keyCode===229)return;
        if(e.key==='Escape'){e.preventDefault();e.stopPropagation();space.value=space.defaultValue;space.blur();}
        else if(e.key==='Enter'){e.preventDefault();space.blur();}
    };
    space.onblur=async()=>{
        const name=space.value.trim(),original=space.defaultValue;
        if(!name || name===original){space.value=original;return;}
        space.disabled=true;
        try{const data=await json(projectUrl(),request('PATCH',{name}));project=data.project;setSpace(project.title);}
        catch(error){setSpace(original);notify(error);}
    };
    async function openCanvasWindow(resolveId){
        const other=window.open('about:blank','_blank');
        if(!other)throw Error('请允许浏览器打开新窗口');
        other.opener=null;
        try{
            await saveBeforeLeaving();
            if(other.closed)return;
            const id=await resolveId();
            if(!other.closed)other.location.replace(canvasUrl(id));
        }catch(error){other.close();throw error;}
    }
    projectMenu.onclick=()=>{
        if(projectMenu.getAttribute('aria-expanded')==='true'){hideMenu();return;}
        const list=element('div','canvas-project-menu'),divider=element('div','project-menu-divider');
        divider.setAttribute('role','separator');
        const del=action('删除项目',async()=>{
            if(!await confirmDelete('project','将项目「'+project.title+'」及其中的画布移入回收站？移入后可在回收站恢复。',projectMenu))return;
            await saveBeforeLeaving();await json(projectUrl(),{method:'DELETE'});
            location.assign('/static/smart-canvas-projects.html');
        });
        del.classList.add('danger');del.disabled=!project;
        list.append(action('回到主页',()=>leave('/',true)),action('全部项目',()=>leave('/static/smart-canvas-projects.html')),divider,
            action('创建新项目',()=>openCanvasWindow(async()=>{
                const {canvas}=await json(projectsApi,request('POST',{name:'未命名'}));return canvas.id;
            })),del);
        openMenu(projectMenu,[list]);
    };
    const account=byId('canvasAccount');
    account.onclick=()=>openMenu(account,[action('AI 水印设置',()=>watermarkSettings({element,button}))]);
    share.onclick=async()=>{
        try{
            await flush();
            const address=new URL('/static/smart-canvas.html',location.origin);
            address.searchParams.set('id',graph.id);
            await navigator.clipboard.writeText(address.href);notify('已复制本机画布链接');
        }catch(error){notify(error);}
    };
    share.disabled=false;
    const tutorial=byId('canvasTutorial');
    tutorial.onclick=()=>openMenu(tutorial,[
        action('使用教程',()=>window.open('https://liblibai.feishu.cn/wiki/Loxfw6XHziYRk0kKzdjcFfp9nhb','_blank','noopener,noreferrer')),
        action('LibTV学院',()=>window.open('https://www.liblib.tv/academy','_blank','noopener,noreferrer'))
    ],true);
    const shortcuts=byId('canvasShortcuts'),guide=element('div','canvas-shortcuts');
    guide.id='canvasShortcutPanel';guide.setAttribute('popover','manual');guide.setAttribute('role','dialog');guide.setAttribute('aria-label','快捷键');
    shortcuts.setAttribute('popovertarget',guide.id);
    shortcuts.removeAttribute('title');shortcuts.setAttribute('aria-expanded','false');shortcuts.setAttribute('aria-pressed','false');
    const tip=element('span','shortcut-tooltip','快捷键');tip.hidden=true;tip.setAttribute('role','tooltip');shortcuts.append(tip);
    const hideTip=()=>{tip.hidden=true;};
    shortcuts.onpointerenter=()=>{tip.hidden=guide.matches(':popover-open');};
    shortcuts.onfocus=()=>{tip.hidden=!shortcuts.matches(':focus-visible') || guide.matches(':popover-open');};
    shortcuts.onpointerdown=shortcuts.onpointerleave=shortcuts.onblur=hideTip;
    window.addEventListener('blur',hideTip);
    window.addEventListener('keydown',e=>{if(e.key==='Escape')hideTip();});
    const sidebar=byId('list').closest('nav');
    sidebar.addEventListener('click',event=>{
        if(event.target.closest('button:enabled') && guide.matches(':popover-open'))guide.hidePopover();
    },true);
    guide.addEventListener('beforetoggle',e=>{
        if(e.newState==='open'){
            hideTip();closeDrawers();
        }else{
            guide.scrollTo(0,0);
        }
    });
    const closeIcon=element('img');closeIcon.src='/static/images/canvas-shortcuts/shortcutClose_v2.svg';closeIcon.alt='';
    const dismiss=button('',()=>guide.hidePopover(),closeIcon,'shortcut-close');dismiss.setAttribute('aria-label','关闭快捷键面板');
    const columns=element('div','shortcut-columns');
    const mod=/Mac|iPhone|iPad/.test(navigator.platform)?'⌘':'Ctrl';
    const alt=mod==='⌘'?'Option':'Alt';
    const groupMod=mod==='Ctrl'?'Ctrl/Alt':'⌘';
    const macKeys={Shift:'⇧',Option:'⌥'};
    const keyIcons={'+':['Plus','加号键'],'−':['Minus','减号键'],'⌘':['Command','Command 键']};
    if(mod==='⌘')keyIcons.Del=['Delete','Delete 退格键'];
    const gestures={Pinch:'双指捏合缩放',ZoomMouse:'滚动鼠标滚轮',SpaceMouse:'按住鼠标拖动',PanTouch:'双指滑动',PanMouse:'按住中键拖动'};
    for(const [title,rows] of [
        ['创作',[['成组',groupMod,'G'],['合并分镜组',mod,alt,'G'],['解组',groupMod,'Shift','G'],['连线',mod,'L'],['复制节点和连线',mod,'D'],['生成',mod,'Enter'],['新建节点','Tab'],['节点复制',alt,'拖动节点'],['创建副本',mod,alt,'拖动']]],
        ['缩放',[['放大',mod,'+'],['缩小',mod,'−','/',mod,'Shift','_'],['适应画布',mod,'0'],['触控板','Pinch'],['鼠标',mod,'ZoomMouse']]],
        ['移动画布',[['键盘','Space','SpaceMouse'],['触控板','PanTouch'],['鼠标','PanMouse'],['移动','V'],['抓手工具','H'],['整理画布',alt,'Shift','F']]],
        ['其他',[['撤销',mod,'Z'],['重做',mod,'Shift','Z'],['画布节点搜索',mod,'F'],['删除','Del']]]
    ]){
        const section=element('section'),list=element('dl');
        for(const [label,...keys] of rows){
            const row=element('div'),binding=element('dd'),drag=keys.at(-1).startsWith('拖动');
            for(const [index,key] of keys.entries()){
                if(key==='/'){
                    const or=element('span','shortcut-key-separator','/');
                    or.style.paddingInline='4px';binding.append(or);continue;
                }
                if(index && keys[index-1]!=='/' && !drag && !gestures[key] && mod==='Ctrl'){
                    binding.append(element('span','shortcut-key-separator','+'));
                }
                if(key.startsWith('拖动')){
                    binding.append(element('span','','+'+key));
                }else if(keyIcons[key]){
                    const cap=element('kbd','shortcut-icon-key'),img=element('img');
                    const [icon,label]=keyIcons[key];
                    img.src='/static/images/canvas-shortcuts/shortcut'+icon+'.svg';img.alt=label;
                    cap.append(img);binding.append(cap);
                }else if(gestures[key]){
                    const img=element('img',key==='SpaceMouse' || key==='ZoomMouse'?'shortcut-mouse':'');img.src='/static/images/canvas-shortcuts/shortcut'+key+'_v2.svg';img.alt=gestures[key];binding.append(img);
                }else{
                    binding.append(element('kbd','',mod==='⌘' && !drag?(macKeys[key] || key):key));
                }
            }
            row.append(element('dt','',label),binding);list.append(row);
        }
        section.append(element('h3','',title),list);columns.append(section);
    }
    guide.append(dismiss,columns);document.body.append(guide);icons();
    guide.addEventListener('toggle',()=>{const open=String(guide.matches(':popover-open'));shortcuts.setAttribute('aria-expanded',open);shortcuts.setAttribute('aria-pressed',open);});
    // Editor tab switches navigate to another document. Carry the visible order once;
    // reopening the project or refreshing it uses the saved, newest-first list.
    const tabOrderKey='smart-canvas:next-tab-order';
    let navigationOrder,navigationAgentOpen,restoreTabFocus;
    try{
        const transfer=JSON.parse(sessionStorage.getItem(tabOrderKey)||'null');
        sessionStorage.removeItem(tabOrderKey);
        if(transfer?.target===graph.id && performance.getEntriesByType('navigation')[0]?.type==='navigate'){
            navigationOrder=transfer.ids;
            navigationAgentOpen=transfer.agentOpen;
            restoreTabFocus=transfer.focusTab;
        }
    }catch{}
    let loadingTabs;
    function load(){
        if(!loadingTabs)loadingTabs=readTabs().finally(()=>{loadingTabs=undefined;});
        return loadingTabs;
    }
    async function readTabs(){
        const detail=await json(projectsApi+'/by-canvas/'+encodeURIComponent(graph.id));
        project=detail.project;
        const removeProject=byId('menu').querySelector('.canvas-project-menu .danger');
        if(removeProject)removeProject.disabled=!project;
        if(document.activeElement!==space)setSpace(project.title);
        if(Array.isArray(navigationOrder)){
            const order=new Map(navigationOrder.map((id,index)=>[id,index]));
            return detail.canvases.sort((a,b)=>(order.get(a.id)??order.size)-(order.get(b.id)??order.size));
        }
        return detail.canvases;
    }
    const canvasUrl=id=>'/static/smart-canvas.html?id='+encodeURIComponent(id);
    const canvasApi=id=>'/api/canvases/'+encodeURIComponent(id);
    function goToTab(id){
        const ids=rows.map(row=>row.id);
        if(!ids.includes(id))ids.push(id);
        const focusTab=document.activeElement?.matches('#canvasTabs [role="tab"]') && document.activeElement.parentElement.dataset.canvasRow===id;
        try{sessionStorage.setItem(tabOrderKey,JSON.stringify({target:id,ids,agentOpen:!byId('agent').hidden,focusTab}));}catch{}
        location.assign(canvasUrl(id));
    }
    async function switchTo(id){
        if(switching)return;
        switching=true;
        try{
            await saveBeforeLeaving();
            goToTab(id);
        }catch(error){switching=false;throw error;}
    }
    let rows=[],activateTimer,copying=false;
    const nameTip=element('span','canvas-tab-tooltip');nameTip.popover='manual';nameTip.id='canvasTabTooltip';
    nameTip.setAttribute('role','tooltip');
    let nameTimer,nameOwner,nameAnchor;
    function hideNameTip(){
        clearTimeout(nameTimer);
        nameOwner?.removeAttribute('aria-describedby');nameOwner=null;nameAnchor=null;
        if(nameTip.matches(':popover-open'))nameTip.hidePopover();
        nameTip.remove();
    }
    function placeNameTip(){
        if(!nameTip.matches(':popover-open'))return;
        const r=nameAnchor.getBoundingClientRect();
        nameTip.style.left=Math.max(0,Math.min(innerWidth-nameTip.offsetWidth,r.left+(r.width-nameTip.offsetWidth)/2))+'px';
        nameTip.style.top=(r.bottom+6+nameTip.offsetHeight<=innerHeight?r.bottom+6:r.top-6-nameTip.offsetHeight)+'px';
    }
    function bindNameTip(target,label,control,container){
        target.onmouseenter=()=>{
            hideNameTip();
            if(label===document.activeElement || label.scrollWidth<=label.clientWidth+1)return;
            nameTimer=setTimeout(()=>{
                if(!target.isConnected || !target.matches(':hover') || target.closest('.canvas-tab-row')?.matches('.editing,:has([aria-expanded=true])'))return;
                nameOwner=control;nameAnchor=target;nameTip.textContent=label===space?space.defaultValue:label.textContent;
                container.append(nameTip);control.setAttribute('aria-describedby',nameTip.id);nameTip.showPopover();
                placeNameTip();
            },300);
        };
        target.onmouseleave=hideNameTip;
    }
    window.addEventListener('resize',placeNameTip);
    document.addEventListener('scroll',placeNameTip,true);
    bindNameTip(space,space,space,space.parentElement);
    const moreMenu=element('div','canvas-tab-actions');
    moreMenu.popover='auto';moreMenu.tabIndex=-1;moreMenu.setAttribute('role','menu');document.body.append(moreMenu);
    let moreTrigger;
    function placeActions(){
        if(!moreMenu.matches(':popover-open'))return;
        if(!moreTrigger?.isConnected){moreMenu.hidePopover();return;}
        const anchor=moreTrigger.getBoundingClientRect(),inList=byId('menu').contains(moreTrigger);
        let left=anchor.left,top=anchor.bottom+4;
        if(inList){
            left=anchor.right+15;top=anchor.top-6;
            if(left+moreMenu.offsetWidth>innerWidth-4)left=anchor.left-moreMenu.offsetWidth-15;
        }
        moreMenu.style.left=Math.max(4,Math.min(left,innerWidth-moreMenu.offsetWidth-4))+'px';
        moreMenu.style.top=Math.max(4,Math.min(top,innerHeight-moreMenu.offsetHeight-4))+'px';
    }
    window.addEventListener('resize',placeActions);
    document.addEventListener('scroll',placeActions,true);
    moreMenu.addEventListener('toggle',()=>{
        if(!moreMenu.matches(':popover-open'))moreTrigger?.setAttribute('aria-expanded','false');
    });
    moreMenu.onkeydown=e=>{
        if(!['Escape','Tab','Home','End','ArrowUp','ArrowDown'].includes(e.key))return;
        e.preventDefault();e.stopPropagation();
        if(e.key==='Escape'){
            moreMenu.hidePopover();moreTrigger?.focus({preventScroll:true});
            return;
        }
        if(e.key==='Tab')return;
        const items=[...moreMenu.querySelectorAll('button:enabled')],current=items.indexOf(document.activeElement);
        let next=0;
        if(e.key==='End')next=items.length-1;
        if(e.key==='ArrowUp')next=current<=0?items.length-1:current-1;
        if(e.key==='ArrowDown')next=current+1===items.length?0:current+1;
        items[next]?.focus({preventScroll:true});
    };
    function editName(row,name,submit,done){
        if(row.querySelector('input'))return;
        clearTimeout(activateTimer);
        hideNameTip();
        const input=element('input');input.maxLength=120;input.value=name;input.setAttribute('aria-label','画布名称');
        let finished=false;
        async function finish(commit){
            if(finished)return;finished=true;
            const value=input.value.trim();input.readOnly=true;
            try{if(commit && value)await submit(value);}catch(error){notify(error);}
            finally{row.classList.remove('editing');input.remove();done?.();measureTabs();}
        }
        input.onblur=()=>finish(true);
        input.onkeydown=e=>{
            e.stopPropagation();if(e.isComposing)return;
            if(e.key==='Enter'||e.key==='Escape'){e.preventDefault();finish(e.key==='Enter');}
        };
        row.classList.add('editing');row.append(input);input.focus({preventScroll:tabs.contains(row)});input.select();measureTabs();
    }
    function rename(c,row,inList){
        if(renames.has(c.id))return;
        if(inList){
            hideMenu();
            row=tabs.querySelector('[data-canvas-row="'+CSS.escape(c.id)+'"]');
            if(!row)return;
        }
        editName(row,c.title,title=>{
            if(title===c.title)return;
            const change={title};renames.set(c.id,change);
            const updateLabel=()=>{
                const pending=renames.has(c.id),name=pending?title:c.title;
                for(const item of document.querySelectorAll('[data-canvas-row]')){
                    if(item.dataset.canvasRow!==c.id)continue;
                    const tab=item.querySelector('.canvas-tab-name');tab.setAttribute('aria-busy',String(pending));
                    tab.setAttribute('aria-label','切换到画布 '+name);tab.lastElementChild.textContent=name;
                }
                if(moreTrigger?.closest('[data-canvas-row]')?.dataset.canvasRow===c.id && moreMenu.matches(':popover-open'))moreMenu.querySelector('[data-rename]').disabled=pending;
            };
            updateLabel();
            change.done=(async()=>{
                try{
                    if(c.id===graph.id)await flush();
                    await json(canvasApi(c.id)+'/meta?update_revision=true',request('POST',{title}));
                    c.title=title;
                    const item=rows.find(row=>row.id===c.id);if(item)item.title=title;
                    if(c.id===graph.id)currentGraph().title=title;
                }catch(error){notify(error);}
                finally{renames.delete(c.id);updateLabel();}
            })();
        });
    }
    async function copy(c){
        if(copying||switching)return;copying=true;
        try{
            await saveBeforeLeaving();
            const {canvas}=await json(canvasApi(c.id)+'/duplicate',{method:'POST'});
            await switchTo(canvas.id);
        }finally{copying=false;}
    }
    async function remove(c){
        if(!await confirmDelete('canvas','确定要删除画布「'+c.title+'」吗？删除后可在回收站恢复。',tabs.querySelector('[data-canvas-row="'+CSS.escape(c.id)+'"] .canvas-tab-name')))return;
        await saveBeforeLeaving();
        const index=rows.findIndex(row=>row.id===c.id),next=rows[index+1] || rows[index-1];
        const query=new URLSearchParams({keep_project_canvas:'true'});
        if(next && c.id===graph.id)query.set('preferred_next_canvas_id',next.id);
        const {next_canvas_id}=await json(canvasApi(c.id)+'?'+query,{method:'DELETE'});
        if(c.id===graph.id){
            if(next_canvas_id)goToTab(next_canvas_id);else location.assign('/static/smart-canvas-projects.html');
            return;
        }
        hideMenu();paint(await load());
    }
    function showActions(c,row,trigger,inList){
        if(!inList)clearTimeout(activateTimer);
        hideNameTip();
        if(trigger===moreTrigger && moreMenu.matches(':popover-open')){moreMenu.hidePopover();return;}
        moreTrigger?.setAttribute('aria-expanded','false');moreTrigger=trigger;
        (inList?byId('menu'):document.body).append(moreMenu);
        const action=(label,run)=>{
            const item=button(label,()=>{moreMenu.hidePopover();return run();});
            item.tabIndex=-1;item.setAttribute('role','menuitem');return item;
        };
        const del=action('删除画布',()=>remove(c));del.classList.add('danger');del.disabled=rows.length<=1;
        if(del.disabled)del.title='工作区至少保留一张画布';
        const clone=action('复制画布',()=>copy(c));clone.disabled=rows.length>=200 || copying;
        if(rows.length>=200)clone.title='工作区最多可创建 200 张画布';
        const openWindow=action('在新窗口打开',()=>openCanvasWindow(()=>c.id));
        openWindow.disabled=c.id===graph.id;
        const edit=action('重命名画布',()=>rename(c,row,inList));edit.dataset.rename='';edit.disabled=renames.has(c.id);
        moreMenu.replaceChildren(openWindow,edit,clone,del);
        trigger.setAttribute('aria-expanded','true');moreMenu.showPopover();
        placeActions();
        moreMenu.focus({preventScroll:true});
    }
    function entry(c,inList=false){
        const isActive=c.id===graph.id,row=element('div','canvas-tab-row'),name=renames.get(c.id)?.title ?? c.title;
        row.dataset.canvasRow=c.id;row.classList.toggle('current',isActive);
        const tab=isActive && !inList?active:element('button');
        if(tab===active){
            tab.lastElementChild.textContent=name;
        }else{
            tab.append(tabIcon('canvas'),element('span','',name));
        }
        tab.classList.add('canvas-tab-name');tab.setAttribute('aria-label','切换到画布 '+name);tab.setAttribute('aria-busy',String(renames.has(c.id)));
        if(isActive)tab.setAttribute('aria-current','true');
        if(!inList){tab.setAttribute('role','tab');tab.setAttribute('aria-selected',String(isActive));tab.tabIndex=isActive?0:-1;}
        tab.onclick=e=>{
            e.stopPropagation();clearTimeout(activateTimer);
            if(isActive){
                if(inList){hideMenu();lastTarget=undefined;measureTabs();picker.focus({preventScroll:true});}
                return;
            }
            if(!e.detail && !inList)switchTo(c.id).catch(notify);
            else if(e.detail<=1)activateTimer=setTimeout(()=>switchTo(c.id).catch(notify),280);
        };
        tab.ondblclick=e=>{e.preventDefault();e.stopPropagation();rename(c,row,inList);};
        const more=button('',()=>showActions(c,row,more,inList),tabIcon('more-small'),'canvas-tab-more');
        more.setAttribute('aria-label','更多操作');more.setAttribute('aria-haspopup','menu');more.setAttribute('aria-expanded','false');
        row.append(tab,more);
        const label=tab.lastElementChild;bindNameTip(inList?label:row,label,tab,row);return row;
    }
    function paint(items){
        rows=items.some(c=>c.id===graph.id)?items:[...items,currentGraph()];
        create.disabled=rows.length>=200;create.title=create.disabled?'工作区最多可创建 200 张画布':'新建画布';
        tabs.replaceChildren(...rows.map(c=>entry(c)));measureTabs();icons();
    }
    async function startCreate(){
        if(create.disabled || tabs.querySelector('input'))return;
        create.disabled=true;
        try{
            hideMenu();
            const items=await load();paint(items);
            if(create.disabled)return;
            const index=1+items.reduce((max,c)=>Math.max(max,Number(/^画布\s*(\d+)$/.exec(c.title.trim())?.[1])||0),0);
            const row=element('div','canvas-tab-row');tabs.append(row);
            editName(row,'画布 '+index,async title=>{
                await flush();
                const {canvas}=await json('/api/canvases?from_tabs=true',request('POST',{title,kind:'smart',icon:'🧩',parent_canvas_id:graph.id}));
                await switchTo(canvas.id);
            },()=>row.remove());
        }finally{create.disabled=rows.length>=200;}
    }
    async function showList(trigger){
        if(trigger.getAttribute('aria-expanded')==='true'){hideMenu();return;}
        const items=await load();
        if(items.length!==rows.length || items.some((c,i)=>c.id!==rows[i].id || c.title!==rows[i].title))paint(items);
        const list=element('div','canvas-tab-options'),head=element('div','canvas-tab-heading','全部画布');
        list.append(...items.map(c=>entry(c,true)));
        const popup=element('div','canvas-tab-picker');popup.setAttribute('role','dialog');popup.setAttribute('aria-label','全部画布');
        popup.append(head,list);
        popup.onkeydown=e=>{
            if(e.target.matches('input'))return;
            if(e.key==='Escape'){e.preventDefault();e.stopPropagation();hideMenu();trigger.focus();return;}
            if(e.key!=='Tab')return;
            const buttons=[...popup.querySelectorAll('button:enabled')];
            const next=e.shiftKey?buttons.at(-1):buttons[0],edge=e.shiftKey?buttons[0]:buttons.at(-1);
            if(document.activeElement===edge){e.preventDefault();next?.focus();}
        };
        const box=trigger.getBoundingClientRect();menu(box.right-Math.min(220,innerWidth-12),box.bottom+6,[popup],trigger);
        list.querySelector('button')?.focus({preventScroll:true});
    }
    picker.onclick=()=>showList(picker).catch(notify);
    create.onclick=()=>startCreate().catch(notify);
    async function loadInitialTabs(){
        const status=element('span','canvas-tab-status','正在加载画布…');
        status.setAttribute('role','status');tabs.replaceChildren(status);
        let items;
        try{items=await load();}
        catch{
            tabs.replaceChildren(button('画布列表加载失败，重试',loadInitialTabs,null,'canvas-tab-status'));
            return;
        }
        paint(items);
        if(restoreTabFocus && document.activeElement===document.body)active.focus({preventScroll:true});
    }
    loadInitialTabs().catch(notify);
    return navigationAgentOpen;
}
