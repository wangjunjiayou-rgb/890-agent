'use strict';
window.ChatFloatingGeometry = {
    create({owner, dock, minimize}) {
        const shell = document.querySelector('.chat-shell');
        const pane = shell.querySelector('.chat-main');
        const header = document.getElementById('floatingChatHeader');
        const grips = document.getElementById('floatingChatResize');
        const wide = matchMedia('(min-width:900px)');
        const key = '890-floating-chat-layout:' + owner;
        const positions = ['left', 'center', 'right'];
        const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
        const handles = {};
        let chat, state, gesture, metrics, scheduled, observedRail;
        function preference() {
            try { return JSON.parse(localStorage.getItem(key)) || {}; }
            catch { return {}; }
        }
        let saved = preference();
        function persist(change) {
            saved = {...preference(), ...change};
            localStorage.setItem(key, JSON.stringify(saved));
        }
        function position() {
            return state?.minimized || !positions.includes(saved.position) ? 'right' : saved.position;
        }
        function enabled() {
            return state?.full && wide.matches && header.getClientRects().length > 0;
        }
        function bounds() {
            const rect = shell.getBoundingClientRect();
            const rail = shell.querySelector(':scope > .chat-rail');
            const left = Math.max(rect.left, rail?.getBoundingClientRect().right || 0);
            const scale = rect.width / (shell.offsetWidth || rect.width) || 1;
            const width = (rect.right-left)/scale, height = rect.height/scale;
            const maxWidth = Math.max(1, width-20), maxHeight = Math.max(1, height-32);
            return {left, right:rect.right, top:rect.top, bottom:rect.bottom, scale, width, height,
                minWidth:Math.min(372,maxWidth), maxWidth, minHeight:Math.min(400,maxHeight), maxHeight};
        }
        function measures(area) {
            return {width:clamp(Number.isFinite(saved.width)?saved.width:572,area.minWidth,area.maxWidth),
                height:clamp(Number.isFinite(saved.height)?saved.height:640,area.minHeight,area.maxHeight)};
        }
        function paint() {
            scheduled = 0;
            const side=state?.dock_side;
            document.body.dataset.chatDock = state && !state.full && ['left','right'].includes(side) ? side : '';
            if (!enabled()) { grips.hidden=true; return; }
            const rail=shell.querySelector(':scope > .chat-rail');
            if(rail!==observedRail){
                if(observedRail)resize.unobserve(observedRail);
                if(rail)resize.observe(rail);
                observedRail=rail;
            }
            const area=bounds(), size=gesture?.size || measures(area);
            const pos=position(), mini=state.minimized===true, expanded=state.transcript===true && !mini;
            pane.dataset.floatPosition=pos;
            pane.style.setProperty('--float-width',size.width+'px');
            pane.style.setProperty('--float-height',size.height+'px');
            pane.style.setProperty('--float-available',area.width+'px');
            grips.hidden=mini;
            for (const [edge,handle] of Object.entries(handles)) {
                const vertical=edge==='top';
                handle.hidden=mini || (edge.includes('top') && !expanded) ||
                    (pos==='left' && edge.includes('left')) || (pos==='right' && edge.includes('right'));
                if(handle.getAttribute('role')==='separator'){
                    handle.setAttribute('aria-valuemin',Math.round(vertical?area.minHeight:area.minWidth));
                    handle.setAttribute('aria-valuemax',Math.round(vertical?area.maxHeight:area.maxWidth));
                    handle.setAttribute('aria-valuenow',Math.round(vertical?size.height:size.width));
                }
            }
            metrics=area;
        }
        function queuePaint() {
            if (!scheduled) scheduled=requestAnimationFrame(paint);
        }
        function end() {
            const g=gesture;
            if (!g) return;
            gesture=null;
            delete document.body.dataset.floatDrop;
            pane.style.removeProperty('translate');
            pane.classList.remove('floating-chat-moving');
            if(g.capture.hasPointerCapture(g.id))g.capture.releasePointerCapture(g.id);
            paint();
        }
        function begin(event, edge) {
            if (!enabled() || gesture || event.button!==0 || event.ctrlKey || !event.isPrimary) return;
            if (!edge && event.target.closest('button,a,input,textarea,select,label,[contenteditable],[role=button]')) return;
            const capture=event.currentTarget, area=bounds(), rect=pane.getBoundingClientRect();
            event.preventDefault();
            capture.setPointerCapture(event.pointerId);
            gesture={edge,capture,id:event.pointerId,startX:event.clientX,startY:event.clientY,area,
                rect,initial:measures(area),position:position(),moved:false,edgeDrop:null};
        }
        function move(event) {
            const g=gesture;
            if (!g || event.pointerId!==g.id) return;
            const {area,rect,edge}=g;
            const dx=(event.clientX-g.startX)/area.scale, dy=(event.clientY-g.startY)/area.scale;
            if (!g.moved && Math.hypot(dx,dy)<3) return;
            g.moved=true;
            event.preventDefault();
            if (edge) {
                const horizontal=edge.includes('left')?-1:edge.includes('right')?1:0;
                g.size={
                    width:clamp(g.initial.width+dx*horizontal*(g.position==='center'?2:1),area.minWidth,area.maxWidth),
                    height:clamp(g.initial.height-(edge.includes('top')?dy:0),area.minHeight,area.maxHeight)
                };
                paint();
                return;
            }
            pane.classList.add('floating-chat-moving');
            const x=clamp(dx,(area.left-rect.left)/area.scale,(area.right-rect.right)/area.scale);
            const y=clamp(dy,(area.top-rect.top)/area.scale,(area.bottom-rect.bottom)/area.scale);
            pane.style.translate=x+'px '+y+'px';
            const left=rect.left+x*area.scale, width=rect.width;
            const anchors=[area.left+10*area.scale, (area.left+area.right-width)/2, area.right-width-10*area.scale];
            g.anchor=positions[anchors.indexOf(anchors.reduce((a,b)=>Math.abs(b-left)<Math.abs(a-left)?b:a))];
            const nearBubble=(area.right-event.clientX)/area.scale<=52 && (area.bottom-event.clientY)/area.scale<=52;
            const inside=event.clientY>=area.top && event.clientY<=area.bottom;
            g.edgeDrop=inside && !nearBubble ? (event.clientX<=area.left+24*area.scale?'left':
                event.clientX>=area.right-24*area.scale?'right':null) : null;
            document.body.dataset.floatDrop=g.edgeDrop || '';
            g.minimize=!state.minimized && g.anchor==='right' && dy>0 && dy>=Math.abs(dx) &&
                (rect.bottom-area.bottom)/area.scale+dy >= rect.width/area.scale/2;
        }
        function saveSize(g) {
            if(!g.moved || !g.edge || !g.size)return;
            const change={};
            if(g.edge.includes('left') || g.edge.includes('right'))change.width=g.size.width;
            if(g.edge.includes('top'))change.height=g.size.height;
            persist(change);
        }
        function finish(event) {
            if (!gesture || event.pointerId!==gesture.id) return;
            move(event);
            const g=gesture;
            saveSize(g);
            end();
            if(!g.moved || g.edge)return;
            if(g.edgeDrop){dock(g.edgeDrop);return;}
            if(g.minimize){minimize();return;}
            if(!state.minimized){persist({position:g.anchor});paint();}
        }
        function resizeKey(event,edge) {
            if(!enabled())return;
            const area=bounds(), size=measures(area), vert=edge==='top';
            const field=vert?'height':'width', min=vert?area.minHeight:area.minWidth, max=vert?area.maxHeight:area.maxWidth;
            const step=!vert && position()==='center'?20:10;
            const grow={top:'ArrowUp',left:'ArrowLeft',right:'ArrowRight'}[edge];
            const shrink={top:'ArrowDown',left:'ArrowRight',right:'ArrowLeft'}[edge];
            const targets={Home:min,End:max,[grow]:size[field]+step,[shrink]:size[field]-step};
            if(!(event.key in targets))return;
            event.preventDefault();event.stopPropagation();
            persist({[field]:clamp(targets[event.key],min,max)});paint();
        }
        for(const edge of ['left','right','top','top-left','top-right']){
            const handle=document.createElement('div');
            handles[edge]=handle;
            handle.dataset.floatGrip=edge;
            handle.addEventListener('pointerdown',event=>begin(event,edge));
            if(edge.includes('-')) { handle.setAttribute('aria-hidden','true'); }
            else {
                handle.tabIndex=0;handle.setAttribute('role','separator');
                handle.setAttribute('aria-label',edge==='top'?'调整聊天窗口高度':'调整聊天窗口宽度');
                handle.setAttribute('aria-orientation',edge==='top'?'horizontal':'vertical');
                handle.addEventListener('keydown',e=>resizeKey(e,edge));
                handle.addEventListener('dblclick',e=>{e.preventDefault();persist(edge==='top'?{height:640}:{width:560});paint();});
            }
            grips.append(handle);
        }
        header.addEventListener('pointerdown',event=>begin(event,null));
        window.addEventListener('pointermove',move);
        window.addEventListener('pointerup',finish);
        window.addEventListener('pointercancel',event=>{
            if(event.pointerId!==gesture?.id)return;
            saveSize(gesture);end();
        },true);
        window.addEventListener('lostpointercapture',event=>{
            if(event.pointerId!==gesture?.id)return;
            if(gesture.edge && !gesture.edge.includes('-'))saveSize(gesture);
            end();
        },true);
        window.addEventListener('keydown',e=>{if(gesture && !gesture.edge && e.key==='Escape'){e.preventDefault();e.stopPropagation();end();}},true);
        window.addEventListener('blur',end);
        window.addEventListener('storage',e=>{if(e.key===key || e.key===null){saved=preference();queuePaint();}});
        const resize=new ResizeObserver(()=>{if(gesture && metrics && bounds().width!==metrics.width)end();queuePaint();});
        resize.observe(shell);
        const resizeLayout=()=>{end();queuePaint();};
        window.addEventListener('resize',resizeLayout);
        window.addEventListener('studio-ui-scale-change',resizeLayout);
        return {sync(id,view){
            if(gesture && (chat!==id || view?.full!==state?.full || view?.minimized!==state?.minimized))end();
            chat=id;state=view;queuePaint();
        }};
    }
};
