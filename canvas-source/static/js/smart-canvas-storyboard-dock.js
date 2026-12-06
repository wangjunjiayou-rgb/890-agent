export function storyboardAgentDock({view,content,canvasId,pane,openAgent,closeAgent,element,button,icon,menu,positionMenu,hideMenu,notify}){
    const parent=pane.parentElement,next=pane.nextElementSibling;
    const key='smart-canvas.storyboard.',hiddenKey=key+'hide-assets.'+canvasId;
    let side=localStorage.getItem(key+'agent-side')==='left'?'left':'right',collapsed=localStorage.getItem(hiddenKey)==='1';
    let preferred=Number(localStorage.getItem(key+'agent-width')) || 0,empty=false,wasOpen=false,revealTimer;
    const divider=element('div','storyboard-agent-divider');
    divider.setAttribute('role','separator');divider.setAttribute('aria-label','调整故事板对话宽度');divider.setAttribute('aria-orientation','vertical');divider.tabIndex=0;
    const layout=button('',toggleMenu,'panels-top-left','storyboard-agent-layout');layout.title='布局';layout.setAttribute('aria-label','布局');layout.setAttribute('aria-haspopup','menu');
    pane.querySelector('.agent-head').append(layout);view.append(divider);
    function display(animate=false){
        const full=collapsed || empty;
        if(animate && view.classList.contains('agent-full')!==full){
            clearTimeout(revealTimer);view.dataset.reveal=full?'grow':'shrink';
            revealTimer=setTimeout(()=>{delete view.dataset.reveal;},470);
        }
        view.dataset.agentSide=side;view.classList.toggle('agent-full',full);
        content.inert=full;divider.hidden=full;
        if(preferred)view.style.setProperty('--story-agent-preferred',preferred+'px');
        else view.style.removeProperty('--story-agent-preferred');
    }
    function showMenu(){
        const list=element('div','storyboard-layout-menu');list.setAttribute('role','menu');
        if(!collapsed && !empty){
            list.append(element('span','storyboard-menu-label','对话位置'));
            for(const [value,name] of [['left','左侧'],['right','右侧']]){
                const row=button(name,()=>{side=value;localStorage.setItem(key+'agent-side',value);display();hideMenu();layout.focus();},value==='left'?'panel-left':'panel-right');
                row.setAttribute('role','menuitemradio');row.setAttribute('aria-checked',String(side===value));
                if(side===value)row.append(icon('check'));list.append(row);
            }
            list.append(element('hr'));
        }
        const toggle=button('显示项目素材',()=>{
            collapsed=!collapsed;
            if(collapsed)localStorage.setItem(hiddenKey,'1');else localStorage.removeItem(hiddenKey);
            display(true);showMenu();document.querySelector('.storyboard-layout-menu [role=menuitemcheckbox]')?.focus();
        });
        toggle.setAttribute('role','menuitemcheckbox');toggle.setAttribute('aria-checked',String(!collapsed));toggle.append(element('i','storyboard-layout-switch'));list.append(toggle);
        const r=layout.getBoundingClientRect();menu(r.right-180,r.bottom+4,[list],layout);
    }
    function toggleMenu(){if(layout.getAttribute('aria-expanded')==='true')hideMenu();else showMenu();}
    new ResizeObserver(()=>{
        if(view.hidden || layout.getAttribute('aria-expanded')!=='true')return;
        const rect=layout.getBoundingClientRect();positionMenu(rect.right-180,rect.bottom+4);
    }).observe(pane);
    function setWidth(width){
        const minContent=Number.parseInt(getComputedStyle(view).getPropertyValue('--story-content-min'),10);
        preferred=Math.min(Math.max(320,view.clientWidth-minContent),Math.max(320,Math.round(width)));
        localStorage.setItem(key+'agent-width',String(preferred));display();
    }
    divider.onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();divider.setPointerCapture(e.pointerId);};
    divider.onpointermove=e=>{
        if(!divider.hasPointerCapture(e.pointerId))return;
        const rect=view.getBoundingClientRect();setWidth(side==='left'?e.clientX-rect.left:rect.right-e.clientX);
    };
    divider.onkeydown=e=>{
        if(!['ArrowLeft','ArrowRight'].includes(e.key))return;
        e.preventDefault();setWidth(pane.offsetWidth+((e.key==='ArrowRight')===(side==='left')?24:-24));
    };
    return {
        enter(trigger,previouslyOpen){
            wasOpen=previouslyOpen ?? !pane.hidden;view.append(pane);display();
            if(pane.hidden)openAgent(trigger).catch(notify);
            return wasOpen;
        },
        leave(){
            clearTimeout(revealTimer);delete view.dataset.reveal;
            parent.insertBefore(pane,next);
            if(!wasOpen)closeAgent();
        },
        sync(columns,hasDetail,hasContent){
            empty=!hasContent;
            view.style.setProperty('--story-content-default',(hasDetail?808:columns>1?728:360)+'px');
            view.style.setProperty('--story-content-min',(hasDetail?632:columns>1?456:224)+'px');
            display();
        }
    };
}
