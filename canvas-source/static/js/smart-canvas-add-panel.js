import {resizeHandle,sidebarDragImage} from './smart-canvas-drawer.js';
import {sourceGlyph} from './smart-canvas-feature-browser.js';

export function portMenuPanel(output,enabled,create,{element,button}){
    const panel=element('section','port-menu'),title=output?'引用该节点生成':'添加上下文';
    panel.setAttribute('aria-label',title);panel.append(element('div','link-menu-title',title));
    panel.addEventListener('wheel',event=>event.stopPropagation());
    const entries=[
        ['text','文本','menu-q4-text'],['image','图片','menu-q4-image'],['video','视频','menu-q4-video'],
        ['director','导演台','menu-q4-director','NEW'],['text','逐帧拉片','smart-breakdown','SD 2.5',{resourceType:'breakdown'}],
        ['audio','音频','menu-q4-audio'],['script','脚本','menu-q4-script',output?'':'NEW'],
        ['text','参考节点','link-2','',{resourceType:'reference'}]
    ];
    function row(type,label,glyph,badge,options={}){
        const item=button(label,()=>create(type,options),glyph && (glyph==='link-2'?glyph:sourceGlyph(glyph)),'port-menu-row');
        item.setAttribute('aria-label',label);item.disabled=!enabled(type,options);
        if(badge){
            const tag=element('small',badge==='Beta'?'port-menu-badge beta':'port-menu-badge',badge);
            if(options.resourceType==='breakdown'){
                tag.prepend(sourceGlyph('nt-seed'));tag.title='本地画布使用视频抽帧和视觉模型分析';
            }
            item.append(tag);
        }
        return item;
    }
    for(const [type,label,glyph,badge,options] of entries){
        if(type!=='script' || !output){panel.append(row(type,label,glyph,badge,options));continue;}
        const group=element('div','port-script-group'),sub=element('div','port-script-variants');
        const current=row(type,'脚本',null,'NEW'),legacy=row(type,'脚本（旧版）',null,'Beta',{legacy:true});
        sub.hidden=true;sub.setAttribute('role','group');sub.setAttribute('aria-label','脚本类型');sub.append(current,legacy);
        const trigger=button(label,open,sourceGlyph(glyph),'port-menu-row');trigger.disabled=current.disabled && legacy.disabled;
        trigger.setAttribute('aria-haspopup','true');trigger.setAttribute('aria-expanded','false');trigger.append(sourceGlyph('nt-chevron-right-small'));
        let timer;
        function close(){sub.hidden=true;trigger.setAttribute('aria-expanded','false');}
        function place(){
            if(sub.hidden)return;
            const at=trigger.getBoundingClientRect(),width=sub.offsetWidth,padding=12,gap=6;
            const x=at.right+gap+width<=innerWidth-padding?at.right+gap:at.left-width-gap;
            sub.style.left=Math.max(padding,Math.min(x,innerWidth-width-padding))+'px';
            sub.style.top=Math.max(padding,Math.min(at.top,innerHeight-sub.offsetHeight-padding))+'px';
        }
        function open(){
            clearTimeout(timer);if(trigger.disabled)return;
            sub.hidden=false;trigger.setAttribute('aria-expanded','true');place();
        }
        panel.addEventListener('scroll',place);
        group.onpointerenter=open;group.onpointerleave=()=>{timer=setTimeout(close,120);};
        group.onfocusout=e=>{if(!group.contains(e.relatedTarget))close();};
        trigger.onkeydown=e=>{if(e.key==='ArrowRight'){e.preventDefault();open();sub.querySelector('button:enabled')?.focus();}};
        sub.onkeydown=e=>{if(e.key==='ArrowLeft'){e.preventDefault();close();trigger.focus();}};
        group.append(trigger,sub);panel.append(group);
    }
    return panel;
}

function bindSidebarDrag(item,type,preview,dragNode){
    item.draggable=true;
    item.ondragstart=event=>{
        if(!dragNode(type)){event.preventDefault();return;}
        event.stopPropagation();
        const transfer=event.dataTransfer;
        transfer.effectAllowed='copyMove';
        transfer.setData('application/x-smart-canvas-node',type);
        sidebarDragImage(event,preview.querySelector('.node-create-icon svg'));
    };
    item.ondragend=()=>dragNode('');
}
export function addNodePanel(items,{element,button,search,legacy,resources,dragNode}){
    const panel=element('section','node-create-browser'),head=element('div','node-create-head'),rows=element('div','node-create-rows');
    panel.setAttribute('aria-label','添加节点');
    panel.classList.toggle('at-pointer',Boolean(resources));
    head.append(element('strong','','添加节点'));
    if(resources){
        const find=button('',search,sourceGlyph('menu-q4-search-small'));find.setAttribute('aria-label','搜索画布节点');find.title='搜索画布节点';head.append(find);
    }
    const scripts=element('div','node-create-scripts');scripts.setAttribute('role','group');scripts.setAttribute('aria-label','脚本类型');scripts.hidden=true;
    for(const [type,item] of items){
        let row=item;
        if(type==='script'){
            row=button('脚本',()=>openScripts(),'scroll-text');row.setAttribute('aria-haspopup','true');row.setAttribute('aria-expanded','false');
            row.append(sourceGlyph('nt-chevron-right-small'));item.setAttribute('aria-label','脚本');
            item.firstElementChild.remove();
            item.append(element('small','node-create-new','NEW'));
            const old=button('脚本（旧版）',legacy);old.setAttribute('aria-label','脚本（旧版）');
            old.append(element('small','node-create-beta','Beta'));
            if(!resources){
                bindSidebarDrag(item,'script',row,dragNode);
                bindSidebarDrag(old,'script-legacy',row,dragNode);
            }
            scripts.append(item,old);
            let leaveTimer;
            function openScripts(){
                clearTimeout(leaveTimer);
                scripts.hidden=false;row.setAttribute('aria-expanded','true');
                const bounds=panel.getBoundingClientRect(),anchor=row.getBoundingClientRect();
                const gap=6,margin=12,w=scripts.offsetWidth,h=scripts.offsetHeight;
                const toRight=innerWidth-margin-anchor.right-gap,toLeft=anchor.left-gap-margin;
                const x=toRight>=w||toRight>=toLeft?anchor.right+gap:anchor.left-gap-w;
                scripts.style.left=Math.max(margin,Math.min(x,innerWidth-margin-w))-bounds.left+'px';
                scripts.style.top=Math.max(margin,Math.min(anchor.top,innerHeight-margin-h))-bounds.top+'px';
            }
            row.onpointerenter=openScripts;
            row.onkeydown=e=>{
                if(e.key==='ArrowRight'){e.preventDefault();openScripts();item.focus();}
            };
            scripts.onkeydown=e=>{
                if(e.key==='ArrowLeft'){e.preventDefault();closeScripts();row.focus();}
            };
            function closeScripts(){clearTimeout(leaveTimer);scripts.hidden=true;row.setAttribute('aria-expanded','false');}
            const leave=()=>{clearTimeout(leaveTimer);leaveTimer=setTimeout(closeScripts,120);};
            row.onpointerleave=leave;scripts.onpointerenter=()=>clearTimeout(leaveTimer);scripts.onpointerleave=leave;
            panel.onfocusout=e=>{if(!panel.contains(e.relatedTarget))closeScripts();};
            rows.onscroll=closeScripts;
        }else if(!resources)bindSidebarDrag(row,type,row,dragNode);
        const tile=element('span','node-create-icon');
        row.firstChild.replaceWith(sourceGlyph('menu-q4-'+type));
        tile.append(row.firstChild);row.prepend(tile);row.classList.add('node-create-row');
        if(type==='director'){
            row.setAttribute('aria-label','导演台');row.append(element('small','node-create-new','NEW'));
        }
        rows.append(row);
    }
    if(resources){
        rows.append(element('hr'),element('strong','node-create-section','添加资源'),
            button('上传',resources.upload,sourceGlyph('menu-q4-upload'),'node-create-row'),
            button('从生成历史选择',resources.history,sourceGlyph('menu-q4-history'),'node-create-row'));
    }
    panel.append(head,rows,scripts);
    if(!resources)panel.append(resizeHandle(panel,'smart-canvas:add-panel-width'));
    return panel;
}
