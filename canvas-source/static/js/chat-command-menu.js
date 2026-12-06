(function(root) {
    'use strict';

    let nextId = 0;

    // A command occupies the first token only; keep the rest of the draft verbatim.
    function parse(value, start, end=start) {
        const text = String(value || '');
        if(start !== end || start < 1 || text[0] !== '/') return null;
        const match = /^\/([^\s/]*)/u.exec(text);
        if(!match || start > match[0].length || text[match[0].length] === '/') return null;
        const tokenEnd = match[0].length;
        const bodyStart = tokenEnd + (/\s/u.test(text[tokenEnd] || '') ? 1 : 0);
        return {query:match[1], tokenEnd, body:text.slice(bodyStart)};
    }

    function positionPanel(panel,element) {
        if(!element) return;
        const doc=element.ownerDocument,win=doc.defaultView || root;
        const rect=element.getBoundingClientRect(),body=doc.body.getBoundingClientRect();
        const scale=body.width/doc.body.offsetWidth || 1;
        const width=win.innerWidth/scale,height=win.innerHeight/scale;
        const left=(rect.left-body.left)/scale,top=(rect.top-body.top)/scale,bottom=(rect.bottom-body.top)/scale;
        const panelWidth=Math.max(0,Math.min(rect.width/scale,width-24)),above=top-20,below=height-bottom-20;
        panel.style.width=panelWidth+'px';
        panel.style.left=Math.max(12,Math.min(left,width-panelWidth-12))+'px';
        panel.style.maxHeight=Math.max(0,Math.min(380,above>=below?above:below))+'px';
        panel.style.top=above>=below?'auto':(bottom+8)+'px';
        panel.style.bottom=above>=below?(height-top+8)+'px':'auto';
    }

    function create({input, anchor=()=>input, getCommands=()=>[], getSkills=async()=>[],
        onCommand, onSkill, contextKey=()=>null, enabled=()=>true, onChange=()=>{},
        onOpen=()=>{}, notify=()=>{}, getNativeSuggestion=()=>null, getNativeSkills=null, onNativeSkill}) {
        const doc = input.ownerDocument, win = doc.defaultView || root;
        const panel = doc.createElement('section'), id = `chatCommandMenu-${++nextId}`;
        panel.id = id; panel.className = 'chat-command-menu'; panel.hidden = true;
        panel.setAttribute('role', 'listbox'); panel.setAttribute('aria-label', '技能与快捷操作');
        doc.body.appendChild(panel);
        const previousAria = new Map(['aria-controls','aria-expanded','aria-activedescendant','aria-autocomplete'].map(key=>[key,input.getAttribute(key)]));
        input.setAttribute('aria-controls', id); input.setAttribute('aria-expanded', 'false');
        input.setAttribute('aria-autocomplete', 'list');
        let open = false, destroyed = false, composing = false, imeGuard = false, imeTimer = null;
        let skills = [], rows = [], selected = 0, loading = false, loadError = false, busy = false;
        let loadVersion = 0, operation = 0, openContext, renderedQuery = null, submenu = null;
        let nativeSkills=[], nativeLoading=false, nativeError=false, nativePartial=false, nativeScope=null, nativeLoad=null, nativeSelection=null, nativeQuery=null;
        const listeners = [];

        function listen(target, name, handler, options) {
            target.addEventListener(name, handler, options);
            listeners.push(()=>target.removeEventListener(name, handler, options));
        }
        function current() {
            const legacy=parse(input.value,input.selectionStart,input.selectionEnd), native=getNativeSkills?getNativeSuggestion():null;
            return legacy||native ? {...legacy,query:native?.query??legacy.query,body:legacy?.body??'',legacy:!!legacy,native} : null;
        }
        const titleOf=item=>String(item.label||item.title||item.id);
        const compare=(a,b)=>a<b?-1:a>b?1:0;
        function nativeItems(response) {
            if(response?.kind!=='skill-catalog'||!Array.isArray(response.items))throw Error('invalid catalog');
            const seen=new Set();
            return response.items.map(root.ChatReviewSuggestions.candidate).filter(item=>{
                if(item?.kind!=='skill'||item.referenceable===false||seen.has(item.path))return false;seen.add(item.path);return true;
            }).sort((a,b)=>compare(a.name.toLowerCase(),b.name.toLowerCase())).map(item=>({...item,id:'skill:'+item.path,label:item.display}));
        }
        function nativeMatches(items,query) {
            return items.map(item=>({item,score:query.trim()?Math.max(...[titleOf(item),item.id,...(item.searchAliases||[])].map(value=>root.ChatReviewSuggestions.fuzzyMatch(value,query).score)):1}))
                .filter(value=>value.score>0).sort((a,b)=>b.score-a.score||compare(titleOf(a.item),titleOf(b.item))).map(value=>value.item);
        }
        function close() {
            open = false; panel.hidden = true; loadVersion++; operation++; submenu = null;
            nativeLoad?.abort();nativeLoad=null;nativeSelection?.abort();nativeSelection=null;busy=false;panel.removeAttribute('aria-busy');
            if(input.getAttribute('aria-controls') === id) {
                input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant');
            }
        }
        function position() {
            if(open)positionPanel(panel,typeof anchor==='function'?anchor():anchor);
        }
        function markSelected(scroll=false) {
            rows.forEach((row, index)=>{
                const active = index === selected;
                row.element.classList.toggle('is-active', active);
                row.element.setAttribute('aria-selected', String(active));
            });
            if(rows[selected]) {
                input.setAttribute('aria-activedescendant', rows[selected].element.id);
                if(scroll) rows[selected].element.scrollIntoView?.({block:'nearest'});
            } else input.removeAttribute('aria-activedescendant');
        }
        function status(text) {
            const element = doc.createElement('p'); element.className = 'chat-command-status';
            element.textContent = text; element.setAttribute('role', 'status'); panel.appendChild(element);
        }
        const available = (items,parsed)=>(items || []).filter(item=>item && !item.disabled && (!item.requiresEmptyComposer || !parsed.body.trim()));
        function back() { operation++; submenu=null; selected=0; renderedQuery=null; render(); }
        function render() {
            const parsed = current();
            if(!open || !parsed) return;
            const query = parsed.query.toLocaleLowerCase();
            const old = rows[selected];
            const selectedKey = old && query === renderedQuery ? `${old.kind}:${old.item.id}` : '';
            renderedQuery = query;
            rows = []; panel.replaceChildren();
            const commands = parsed.legacy?available(getCommands(),parsed):[];
            let parent=submenu && commands.find(item=>item.id===submenu.id && Array.isArray(item.children));
            if(submenu && (!parent || submenu.value!==input.value)) {submenu=null;parent=null;}
            if(parent) {
                const button=doc.createElement('button');button.type='button';button.className='chat-command-option chat-command-back';
                button.setAttribute('aria-label','返回快捷操作');
                const icon=doc.createElement('i');icon.className='chat-command-icon';icon.setAttribute('data-lucide','arrow-left');icon.setAttribute('aria-hidden','true');
                const label=doc.createElement('span');label.textContent=String(parent.label || parent.id);button.append(icon,label);
                button.addEventListener('pointerdown',event=>event.preventDefault());button.addEventListener('click',()=>{if(panel.contains(button))back();});panel.appendChild(button);
            }
            const isPlugin = item=>typeof item?.id === 'string' && item.id.startsWith('plugin:');
            const groups=parent ? [['command',parent.label,available(parent.children,parsed)]] : [['command','快捷操作',commands.filter(item=>!isPlugin(item))],
                ['command','插件',commands.filter(isPlugin)],['skill',getNativeSkills?'执行配方':'技能',parsed.legacy?skills:[]],
                ...(getNativeSkills?[['native-skill','技能',parsed.native?nativeSkills:[]]]:[])];
            if(getNativeSkills&&!parent)groups.sort((a,b)=>compare(a[1],b[1]));
            for(const [kind, title, items] of groups) {
                let matches = kind==='native-skill'?nativeMatches(items,parsed.query):items.filter(item=>item && typeof item.id === 'string' && item.id && !item.disabled
                    && (parent || `${item.label || item.title || item.id} ${item.id} ${item.description || ''} ${item.category || ''} ${(item.keywords || []).join(' ')}`.toLocaleLowerCase().includes(query)));
                if(getNativeSkills&&kind!=='native-skill')matches.sort((a,b)=>compare(titleOf(a),titleOf(b)));
                if(kind === 'command' && query) matches.sort((a,b)=>Number(b.id.toLocaleLowerCase() === query)-Number(a.id.toLocaleLowerCase() === query));
                if(!matches.length) continue;
                const heading = doc.createElement('div'); heading.className = 'chat-command-group';
                heading.textContent = title; heading.setAttribute('role','presentation'); panel.appendChild(heading);
                for(const item of matches) {
                    const index = rows.length, element = doc.createElement('button');
                    element.type = 'button'; element.tabIndex = -1; element.className = 'chat-command-option';
                    if(kind === 'skill' || kind==='native-skill' || item.id.startsWith('plugin:')) element.className += ' chat-command-catalog-option';
                    element.id = `${id}-option-${index}`; element.setAttribute('role','option');
                    const icon = doc.createElement('i'); icon.className = 'chat-command-icon';
                    icon.setAttribute('data-lucide',kind === 'skill' || kind==='native-skill' ? 'box' : item.id.startsWith('plugin:') ? 'puzzle' : item.icon || ({new:'square-pen',model:'cpu',reasoning:'brain',rename:'pencil',plan:'list-checks',project:'folder',files:'paperclip'}[item.id] || 'command'));
                    icon.setAttribute('aria-hidden','true'); icon.setAttribute('focusable','false');
                    const label = doc.createElement('span'); label.className = 'chat-command-label';
                    label.textContent = String(item.label || item.title || item.id);
                    const description = doc.createElement('span'); description.className = 'chat-command-description';
                    description.textContent = String(item.description || '');
                    element.append(icon,label,description);
                    if(item.children?.length) {
                        element.setAttribute('aria-haspopup','listbox');
                        const arrow=doc.createElement('i');arrow.className='chat-command-chevron';arrow.setAttribute('data-lucide','chevron-right');arrow.setAttribute('aria-hidden','true');element.appendChild(arrow);
                    }
                    panel.appendChild(element); rows.push({kind,item,element});
                    element.addEventListener('pointerdown',event=>event.preventDefault());
                    element.addEventListener('pointermove',event=>{
                        if(rows[index]?.element!==element || !event.movementX && !event.movementY) return;
                        selected=index; markSelected();
                    });
                    element.addEventListener('click',()=>choose(index,element));
                }
            }
            root.lucide?.createIcons({root:panel});
            const retained = rows.findIndex(row=>`${row.kind}:${row.item.id}` === selectedKey);
            selected = retained < 0 ? 0 : retained;
            markSelected();
            if(nativeLoading&&!parent)status('正在加载本地技能…');
            else if(nativeError&&!parent)status('本地技能加载失败，请重新输入 / 重试。');
            else if(nativePartial&&!parent)status('技能目录尚不完整，仅显示已确认可引用的技能。');
            if(loading && !parent) status(getNativeSkills?'正在加载执行配方…':'正在加载技能…');
            else if(loadError && !parent) status(getNativeSkills?'执行配方加载失败，请重新输入 / 重试。':'技能加载失败，请重新输入 / 重试。');
            else if(!rows.length&&!nativeLoading&&!nativeError&&!nativePartial) status('没有匹配的技能或快捷操作');
            position();
        }
        async function loadSkills() {
            const version = ++loadVersion, key = openContext;
            if(getNativeSkills)loadNativeSkills(version,key);
            loading = true; loadError = false; render();
            try {
                const result = await getSkills();
                if(destroyed || !open || version !== loadVersion || key !== contextKey()) return;
                skills = Array.isArray(result) ? result : [];
            } catch(_) {
                if(destroyed || !open || version !== loadVersion || key !== contextKey()) return;
                skills = []; loadError = true;
            }
            if(destroyed || !open || version !== loadVersion || key !== contextKey()) return;
            loading = false; render();
        }
        async function loadNativeSkills(version,key) {
            nativeLoad?.abort();const control=new AbortController();nativeLoad=control;
            nativeScope=current()?.native?.scope??null;const captured=nativeScope;
            nativeQuery=current()?.query;nativeLoading=true;nativeError=false;
            if(captured===null){nativeLoading=false;return;}
            const valid=()=>!destroyed&&open&&!control.signal.aborted&&version===loadVersion&&key===contextKey()&&current()?.native?.scope===captured;
            try{const result=await getNativeSkills({signal:control.signal});if(!valid())return;
                nativeSkills=nativeItems(result);nativePartial=result.complete!==true||result.authoritative!==true;
            }catch(_){if(!valid())return;nativeSkills=[];nativeError=true;}
            if(!valid())return;nativeLoading=false;render();
        }
        function refresh({reloadSkills=false}={}) {
            if(destroyed) return;
            if(!enabled() || composing || imeGuard || !current()) { close(); return; }
            if(open && (openContext !== contextKey() || (current()?.native?.scope??null)!==nativeScope)) close();
            if(!open) {
                onOpen(); openContext = contextKey(); open = true; skills = []; nativeSkills=[]; nativePartial=false; nativeScope=current()?.native?.scope??null; rows = []; selected = 0; renderedQuery = null;
                panel.hidden = false; input.setAttribute('aria-controls',id); input.setAttribute('aria-autocomplete','list'); input.setAttribute('aria-expanded','true');
                loadSkills();
            } else if(reloadSkills) loadSkills();
            else if(getNativeSkills&&current()?.query!==nativeQuery){if(!nativeLoading)loadNativeSkills(loadVersion,openContext);nativeQuery=current()?.query;}
            render();
        }
        async function choose(index,element) {
            const row = rows[index], parsed = current();
            if(busy || composing || imeGuard || !open || !row || !parsed || !enabled()) return;
            if(element && row.element!==element)return;
            if(openContext!==contextKey() || (parsed.native?.scope??null)!==nativeScope) {close();return;}
            if(row.kind === 'command') {
                const commands=available(getCommands(),parsed),parent=submenu && commands.find(item=>item.id===submenu.id);
                const items=submenu ? available(parent?.children,parsed) : commands;
                if(submenu && submenu.value!==input.value || !items.some(item=>item.id===row.item.id)) {render();return;}
                if(row.item.children?.length) {submenu={id:row.item.id,value:input.value};selected=0;renderedQuery=null;render();return;}
            }
            const key = contextKey(), ticket = ++operation, native=parsed.native;
            if(row.kind==='native-skill'&&!native)return;
            const control=row.kind==='native-skill'?new AbortController():null;if(control)nativeSelection=control;
            let expected = input.value, start = input.selectionStart, end = input.selectionEnd, consumed = false;
            const isCurrent = ()=>!destroyed && !composing && !imeGuard && enabled() && ticket === operation && key === contextKey()
                && (!control || !control.signal.aborted && JSON.stringify(current()?.native)===JSON.stringify(native))
                && input.value === expected && input.selectionStart === start && input.selectionEnd === end;
            const consume = ()=>{
                if(consumed) return true;
                if(!isCurrent()) return false;
                consumed = true; expected = parsed.body; start = end = 0;
                input.value = expected; input.setSelectionRange(start,end); close();
                input.dispatchEvent(new win.Event('input',{bubbles:true})); onChange();
                return true;
            };
            busy = ticket; panel.setAttribute('aria-busy','true');
            try {
                if(row.kind==='native-skill') {
                    const accepted=await onNativeSkill?.(row.item,{suggestion:native,isCurrent,signal:control.signal});
                    if(accepted&&ticket===operation)close();return;
                }
                const callback = row.kind === 'skill' ? onSkill : onCommand;
                const accepted = callback ? await callback(row.item,{isCurrent,consume,query:parsed.query,body:parsed.body}) : false;
                if(accepted !== false && isCurrent()) {
                    consume();
                    if(row.item.focusInput !== false) input.focus({preventScroll:true});
                }
            } catch(_) { if(isCurrent()) notify('操作未完成，请重试。'); }
            finally {
                if(nativeSelection===control)nativeSelection=null;
                if(busy===ticket){busy=false;panel.removeAttribute('aria-busy');}
                if(open && ticket===operation && key===openContext) { if(!isCurrent()) close(); else render(); }
            }
        }
        function keydown(event) {
            if(composing || imeGuard || event.isComposing || event.keyCode === 229) {
                if(event.key === 'Enter' || event.keyCode === 229) event.stopImmediatePropagation();
                return;
            }
            if(!open) return;
            if(!enabled() || !current() || openContext !== contextKey()) { close(); return; }
            if(event.key === 'Escape') {
                if(submenu) {event.preventDefault();event.stopImmediatePropagation();back();return;}
                event.preventDefault(); event.stopImmediatePropagation(); operation++; close(); return;
            }
            if(event.key==='ArrowLeft' && submenu) {event.preventDefault();event.stopImmediatePropagation();back();return;}
            if(event.key==='ArrowRight' && rows[selected]?.item.children?.length) {event.preventDefault();event.stopImmediatePropagation();choose(selected);return;}
            if(event.key === 'Tab') {
                if(!event.shiftKey&&getNativeSkills&&rows[selected]){event.preventDefault();event.stopImmediatePropagation();choose(selected);return;}
                close(); return;
            }
            if(event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault(); event.stopImmediatePropagation();
                if(rows.length) selected = (selected + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
                markSelected(true); return;
            }
            if(event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault(); event.stopImmediatePropagation(); choose(selected);
            }
        }
        listen(input,'keydown',keydown,true);
        listen(input,'input',()=>refresh());
        if(getNativeSkills)listen(input,'chat-composer-change',()=>refresh());
        listen(input,'click',()=>refresh());
        listen(input,'keyup',event=>{ if(open && !['ArrowUp','ArrowDown','Enter','Escape'].includes(event.key)) refresh(); });
        listen(input,'compositionstart',()=>{ composing=true; operation++; close(); });
        listen(input,'compositionend',()=>{
            composing=false; imeGuard=true;
            win.clearTimeout(imeTimer); imeTimer=win.setTimeout(()=>{imeGuard=false;refresh();},0);
        });
        listen(doc,'pointerdown',event=>{ if(open && event.target !== input && !panel.contains(event.target)) close(); });
        listen(doc,'selectionchange',()=>{ if(open && !current()) close(); });
        listen(input,'blur',()=>{if(getNativeSkills)close();});
        listen(win,'resize',position);
        listen(win,'studio-ui-scale-change',position);
        return {refresh, close, isOpen:()=>open, destroy:()=>{
            if(destroyed) return;
            destroyed=true; operation++; close(); win.clearTimeout(imeTimer);
            listeners.splice(0).forEach(remove=>remove()); panel.remove();
            if(input.getAttribute('aria-controls') === id) for(const [key,value] of previousAria) {
                if(value === null) input.removeAttribute(key); else input.setAttribute(key,value);
            }
        }};
    }

    const api = {parse,create,positionPanel};
    if(typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.ChatCommandMenu = api;
})(typeof window !== 'undefined' ? window : globalThis);
