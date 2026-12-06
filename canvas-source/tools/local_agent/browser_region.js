(action, id, channel, credential, batch, isolated=false) => {
    /* Called with a fixed operation and a validated per-pick identifier by the browser panel. */
    const key = Symbol.for('890.web-annotation.' + channel);
    const starting=action==='start' || action==='batch';
    if (!document[key] && starting){
        const picks=new Map();
        let presentation=null;
        Object.defineProperty(document,key,{value:(proof,op,handle,callback)=>{
            if(proof!==credential)return;
            if(op==='batch') {
                if(callback)presentation={id:handle,visible:presentation?.visible ?? true};
                return presentation?.id===handle?presentation:null;
            }
            if(op==='add'){
                if(picks.size>=21)picks.values().next().value('cancel');
                picks.set(handle,callback);
            }else if(op==='drop')picks.delete(handle);
            else return picks.get(handle);
        }});
    }
    const registry=document[key], current=registry?.(credential,'get',id);
    if (!starting) return current?.(action) || {state:'stale'};
    if (current || !['http:','https:'].includes(location.protocol) || document.visibilityState !== 'visible' || !document.body) return {state:'stale'};
    const presentation=batch && registry(credential,'batch',batch.id,batch.id===id);
    if(action==='batch' && !presentation)return {state:'stale'};
    const startUrl = location.href;
    const host = document.createElement('div');
    host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;cursor:crosshair!important;pointer-events:auto!important;touch-action:none!important;';
    const shadow = host.attachShadow({mode:'closed'});
    const mark = document.createElement('div'), hint = document.createElement('div');
    mark.style.cssText = 'position:fixed;pointer-events:none;box-sizing:border-box;border:2px solid #3585ff;background:#3585ff28;display:none;';
    hint.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);padding:7px 12px;border-radius:7px;color:#fff;background:#242628;font:13px system-ui;pointer-events:none;white-space:nowrap;';
    hint.textContent = '点击元素或拖动框选 · Esc 取消';
    shadow.append(mark,hint);document.documentElement.append(host);
    const events = new AbortController(), options = {capture:true,signal:events.signal}, navigation=new AbortController();
    const blocked = 'form,input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox],iframe,frame,object,embed';
    let start=null, selected=null, target=null, targetBox=null, state='waiting', lifetime, focus='', toolbar=null, pins=null;
    function cleanup(){events.abort();host.remove();clearTimeout(lifetime);}
    function forget(){releaseCapture();cleanup();navigation.abort();selected=null;target=null;state='stale';registry(credential,'drop',id);}
    function finish(next){cleanup();state=next;lifetime=setTimeout(forget,next==='picked'?600000:5000);}
    function box(x,y,w,h){return {x,y,width:w,height:h};}
    function markerRect(){
        if(!selected || location.href!==startUrl || (target && !target.isConnected))return null;
        const b=selected.bounds;
        return target?target.getBoundingClientRect():box(b.x-scrollX,b.y-scrollY,b.width,b.height);
    }
    if(presentation){
        hint.textContent='点击元素或拖动框选 · 按住空格浏览';
        toolbar=document.createElement('div');toolbar.setAttribute('role','toolbar');toolbar.setAttribute('aria-label','网页批注');
        toolbar.style.cssText='position:fixed;left:50%;bottom:18px;transform:translateX(-50%);display:flex;align-items:center;gap:2px;max-width:95vw;flex-wrap:wrap;padding:4px;border-radius:12px;background:#242424;color:#fff;box-shadow:0 2px 12px #0005;cursor:default;font:13px system-ui;';
        pins=document.createElement('div');pins.hidden=!presentation.visible;
        shadow.append(pins,toolbar);
        function control(parent,label,handler,tag=''){
            const button=document.createElement('button');button.type='button';button.textContent=tag||label;
            button.setAttribute('aria-label',label);button.title=label;
            button.style.cssText='border:0;border-radius:8px;padding:7px 9px;color:#fff;background:#393939;cursor:pointer;font:inherit;';
            button.addEventListener('click',event=>{if(event.isTrusted && state==='waiting'){event.stopPropagation();handler();}},options);
            parent.append(button);return button;
        }
        const markers=[];
        for(const marker of batch.markers){
            const pick=registry(credential,'get',marker.id);
            if(!pick?.('rect'))continue;
            const button=control(pins,'查看第 '+marker.number+' 条网页批注',()=>{focus=marker.id;finish('review');},String(marker.number));
            button.style.cssText+='position:fixed;min-width:24px;min-height:24px;padding:2px 5px;border-radius:12px;background:#2166c2;border:1px solid white;font:600 13px system-ui;';
            markers.push({pick,button});
        }
        function position(){
            for(const {pick,button} of markers){
                const r=pick('rect');
                button.hidden=!r || r.x+r.width<=0 || r.y+r.height<=0 || r.x>=innerWidth || r.y>=innerHeight;
                if(!button.hidden){
                    button.style.left=Math.max(0,Math.min(r.x-9,innerWidth-28))+'px';
                    button.style.top=Math.max(0,Math.min(r.y-9,innerHeight-28))+'px';
                }
            }
        }
        position();window.addEventListener('scroll',position,options);window.addEventListener('resize',position,options);
        const toggle=control(toolbar,'标点',()=>{
            presentation.visible=!presentation.visible;pins.hidden=!presentation.visible;updateToggle();
        });
        function updateToggle(){
            const label=presentation.visible?'隐藏标点':'显示标点';
            toggle.textContent=label;toggle.title=label;toggle.setAttribute('aria-label',label);
            toggle.setAttribute('aria-pressed',String(presentation.visible));
        }
        updateToggle();
        if(isolated){
            const label={queue:'将草稿和批注加入队列',steer:'将草稿和批注补充到当前任务'}[batch.send_mode] || '发送当前草稿和批注';
            const send=control(toolbar,label,()=>finish('send'));
            send.disabled=!markers.length || !['send','queue','steer'].includes(batch.send_mode);
            if(send.disabled)send.style.opacity='0.45';
        }
        control(toolbar,'返回聊天查看批注',()=>finish('review'),'查看批注（'+markers.length+'）');
        control(toolbar,'丢弃本轮新增批注',()=>finish('discard'),'丢弃本轮');
        control(toolbar,'退出批注并保留草稿',()=>finish('cancelled'),'退出');
        const browse=active=>{
            host.style.setProperty('pointer-events',active?'none':'auto','important');
            hint.hidden=active;toolbar.style.display=active?'none':'flex';pins.hidden=active || !presentation.visible;
        };
        window.addEventListener('keydown',e=>{
            if(e.isTrusted && e.code==='Space' && !e.repeat && !e.target?.closest?.('input,textarea,[contenteditable=true]')){
                e.preventDefault();e.stopImmediatePropagation();start=null;display(null);browse(true);
            }
        },options);
        window.addEventListener('keyup',e=>{if(e.isTrusted && e.code==='Space')browse(false);},options);
        window.addEventListener('blur',()=>browse(false),options);
    }
    const overControl=e=>Boolean(toolbar && shadow.elementFromPoint(e.clientX,e.clientY)?.closest('button,[role=toolbar]'));
    function display(rect){
        mark.style.display=rect?'block':'none';
        if(rect)Object.assign(mark.style,{left:rect.x+'px',top:rect.y+'px',width:rect.width+'px',height:rect.height+'px'});
    }
    const at=(x,y)=>document.elementsFromPoint(x,y).find(el=>el!==host && el!==document.documentElement && el!==document.body);
    const rectangle=(a,b)=>box(Math.min(a.x,b.x),Math.min(a.y,b.y),Math.abs(a.x-b.x),Math.abs(a.y-b.y));
    const intersects=(a,b)=>b.width>0 && b.height>0 && a.x<b.right && a.x+a.width>b.left && a.y<b.bottom && a.y+a.height>b.top;
    const sameBox=(a,b)=>a && b && ['x','y','width','height'].every(k=>Math.abs(a[k]-b[k])<0.01);
    function pageBox(el){
        const r=el.getBoundingClientRect();return box(r.x+scrollX,r.y+scrollY,r.width,r.height);
    }
    function visibleElementBounds(el){
        if(!el.isConnected || !el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return null;
        const r=el.getBoundingClientRect();
        let left=Math.max(0,r.left),top=Math.max(0,r.top),right=Math.min(innerWidth,r.right),bottom=Math.min(innerHeight,r.bottom);
        for(let p=el.parentElement;p;p=p.parentElement){
            const style=getComputedStyle(p),clip=p.getBoundingClientRect();
            if(style.overflowX!=='visible'){left=Math.max(left,clip.left+p.clientLeft);right=Math.min(right,clip.left+p.clientLeft+p.clientWidth);}
            if(style.overflowY!=='visible'){top=Math.max(top,clip.top+p.clientTop);bottom=Math.min(bottom,clip.top+p.clientTop+p.clientHeight);}
        }
        left=Math.ceil(left+scrollX);top=Math.ceil(top+scrollY);right=Math.floor(right+scrollX);bottom=Math.floor(bottom+scrollY);
        return right>left && bottom>top?box(left,top,right-left,bottom-top):null;
    }
    function selection(e){
        const end={x:Math.max(0,Math.min(innerWidth,e.clientX)),y:Math.max(0,Math.min(innerHeight,e.clientY))};
        const drag=start && Math.hypot(start.x-end.x,start.y-end.y)>=6;
        const el=drag?null:at(end.x,end.y);
        let rect=drag?rectangle(start,end):el?.getBoundingClientRect();
        if(!rect)return null;
        const x=Math.max(0,rect.x),y=Math.max(0,rect.y);
        rect=box(x,y,Math.min(innerWidth,rect.x+rect.width)-x,Math.min(innerHeight,rect.y+rect.height)-y);
        return {drag,el,rect};
    }
    host.addEventListener('pointerdown',e=>{
        if(!e.isTrusted || !e.isPrimary || e.button!==0 || overControl(e))return;
        e.preventDefault();e.stopImmediatePropagation();start={x:e.clientX,y:e.clientY};host.setPointerCapture(e.pointerId);
    },options);
    host.addEventListener('pointermove',e=>{
        if(e.isTrusted && e.isPrimary)display(overControl(e)?null:selection(e)?.rect);
    },options);
    host.addEventListener('pointerup',e=>{
        if(!e.isTrusted || !e.isPrimary || !start)return;
        if(overControl(e)){start=null;display(null);return;}
        e.preventDefault();e.stopImmediatePropagation();
        const pick=selection(e);start=null;
        if(!pick || location.href!==startUrl)return finish('stale');
        const {drag,el,rect}=pick;
        if(rect.width<1 || rect.height<1)return;
        if(el?.closest(blocked) || el?.querySelector(blocked) || el?.shadowRoot || el?.localName.includes('-') ||
            [...document.querySelectorAll('*')].some(node=>node!==host && (node.matches(blocked) || node.shadowRoot || node.localName.includes('-')) && intersects(rect,node.getBoundingClientRect()))) {
            finish('protected');return;
        }
        const bounds=box(Math.round(rect.x+scrollX),Math.round(rect.y+scrollY),Math.max(1,Math.round(rect.width)),Math.max(1,Math.round(rect.height)));
        const kind=drag?'browser-region':'browser-element';
        const tag=el?.localName || '';
        const words=el && typeof el.innerText==='string'?el.innerText.trim().replace(/\s+/g,' ').slice(0,450):'';
        selected={kind,bounds,tag,text:words || (drag?'网页区域':'网页元素 '+tag)+'（'+bounds.width+' × '+bounds.height+'）',
            url:location.origin+location.pathname,title:document.title.slice(0,160)};
        if(el){targetBox=pageBox(el);selected.capture_bounds=visibleElementBounds(el);}
        target=el;finish('picked');
    },options);
    host.addEventListener('pointercancel',()=>finish('cancelled'),options);
    window.addEventListener('keydown',e=>{if(e.isTrusted && e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();finish('cancelled');}},options);
    window.addEventListener('pagehide',forget,{once:true,signal:navigation.signal});
    window.addEventListener('popstate',forget,{once:true,signal:navigation.signal});
    window.addEventListener('hashchange',forget,{once:true,signal:navigation.signal});
    document.addEventListener('visibilitychange',()=>{if(document.hidden && capture)capture.changed=true;},{signal:navigation.signal});
    document.addEventListener('visibilitychange',()=>{if(document.hidden)finish('stale');},options);
    function locate(){
        if(!selected || (target && !target.isConnected))return {state:'stale'};
        if (target)target.scrollIntoView({block:'center',inline:'center'});
        else scrollTo({left:Math.max(0,selected.bounds.x-innerWidth/3),top:Math.max(0,selected.bounds.y-innerHeight/3),behavior:'instant'});
        const r=target?target.getBoundingClientRect():box(selected.bounds.x-scrollX,selected.bounds.y-scrollY,selected.bounds.width,selected.bounds.height);
        const highlight=document.createElement('div');
        highlight.style.cssText='position:fixed;z-index:2147483647;border:3px solid #3585ff;background:#3585ff25;box-sizing:border-box;pointer-events:none;';
        Object.assign(highlight.style,{left:r.x+'px',top:r.y+'px',width:r.width+'px',height:r.height+'px'});
        document.documentElement.append(highlight);setTimeout(()=>highlight.remove(),1400);return {state:'located'};
    }
    let capture=null;
    function releaseCapture(){
        if(!capture)return;
        capture.watch.disconnect();cancelAnimationFrame(capture.frame);
        capture.marker.remove();capture.mask.remove();capture=null;
    }
    function validCrop(){
        if(!selected || location.href!==startUrl || document.hidden)return false;
        const b=target?selected.capture_bounds:selected.bounds;
        if(!b || (target && (!sameBox(targetBox,pageBox(target)) || !sameBox(b,visibleElementBounds(target)) ||
            target.closest(blocked) || target.querySelector(blocked))))return false;
        const rect=box(b.x-scrollX,b.y-scrollY,b.width,b.height);
        if(rect.x<0 || rect.y<0 || rect.x+rect.width>innerWidth || rect.y+rect.height>innerHeight)return false;
        const unsafe=[...document.querySelectorAll('*')].some(node=>{
            if(node===host || node===capture?.marker || node===capture?.mask)return false;
            const protectedNode=node.matches(blocked) || node.shadowRoot || node.localName.includes('-');
            if(!protectedNode && (!target || target.contains(node) || node.contains(target)))return false;
            const r=node.getBoundingClientRect();
            if(!intersects(rect,r))return false;
            if(protectedNode)return true;
            // A foreground sibling can paint inside the element without receiving pointer events.
            return node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
        });
        if(unsafe)return false;
        if(capture){
            const live=capture.marker.getBoundingClientRect();
            if(!capture.marker.isConnected || !capture.mask.isConnected ||
                !['x','y','width','height'].every(k=>Math.abs(live[k]-rect[k])<0.01))return false;
        }
        return true;
    }
    function beginCapture(){
        releaseCapture();
        if(!validCrop())return {state:'protected'};
        const b=target?selected.capture_bounds:selected.bounds,marker=document.createElement('span'),mask=document.createElement('style');
        marker.id='wb-crop-'+id;
        if(document.getElementById(marker.id))return {state:'stale'};
        marker.setAttribute('aria-hidden','true');
        marker.style.cssText='all:initial!important;position:fixed!important;display:block!important;background:transparent!important;pointer-events:none!important;z-index:2147483647!important;';
        for(const [k,v] of Object.entries({left:b.x-scrollX,top:b.y-scrollY,width:b.width,height:b.height}))
            marker.style.setProperty(k,v+'px','important');
        mask.textContent=blocked+'{visibility:hidden!important}#'+marker.id+'::before,#'+marker.id+'::after{content:none!important}';
        document.documentElement.append(mask,marker);
        const guard=()=>{if(capture && !validCrop())capture.changed=true;};
        const watch=new MutationObserver(guard);
        capture={marker,mask,watch,changed:false,frame:0};
        watch.observe(document.documentElement,{childList:true,subtree:true,attributes:true});
        function tick(){if(!capture)return;guard();capture.frame=requestAnimationFrame(tick);}
        tick();
        if(capture.changed){releaseCapture();return {state:'protected'};}
        return {state:'capturing'};
    }
    registry(credential,'add',id,command=>{
        if(command==='release'){const valid=capture && !capture.changed && validCrop();releaseCapture();return {state:valid?'captured':'stale'};}
        if(command==='capture')return beginCapture();
        if(command==='cancel'){releaseCapture();forget();return {state:'cancelled'};}
        if(command==='rect')return document.hidden?null:markerRect();
        if(location.href!==startUrl || document.visibilityState!=='visible' || (state==='waiting' && !host.isConnected)){forget();return {state:'stale'};}
        if(command==='locate')return locate();
        if(state==='review')return {state,focus};
        return state==='picked'?{state,selected}:{state};
    });
    lifetime=setTimeout(()=>finish('cancelled'),90000);
    return {state:'waiting'};
}
