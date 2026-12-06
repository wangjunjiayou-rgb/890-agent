import {sourceGlyph} from './smart-canvas-feature-browser.js';
import {previewImages} from './smart-canvas-image-preview.js';
import {paintText} from './smart-canvas-text.js';

export function createCanvasSkillPicker({trigger,input,isComposing,contextKey,agentCall,json,element,button,icons,notify,onSelect}){
    const api={status:{capabilities:{skill_catalog:true}},call:path=>agentCall(path)};
    const catalog=window.ChatSkillCatalog.create({getApi:()=>api,getContext:()=>({ownerId:'canvas',conversationId:contextKey(),navigationKey:contextKey()})});
    const savedKey='canvas-agent-favorite-skills';
    const communityFavoritesKey=savedKey+':community';
    function communityFavorites(){
        try{
            const saved=JSON.parse(localStorage.getItem(communityFavoritesKey) || '[]');
            return Array.isArray(saved)?saved.filter(skill=>skill?.id && skill.community):[];
        }catch{return [];}
    }
    let dialog=null,quick=null;
    function close(){quick?.close();dialog?.close();}
    async function list(){
        const embedded=Boolean(window.frameElement?.hasAttribute('data-890-canvas'));
        const [local,native]=await Promise.allSettled([json('/api/chat/skills?canvas=true'),embedded?Promise.resolve({items:[]}):catalog.listSkills({cache:'display'})]),rows=[];
        if(local.status==='fulfilled')rows.push(...local.value.skills.map(skill=>({...skill,mine:skill.source==='custom'})));
        if(native.status==='fulfilled')rows.push(...native.value.items.map(skill=>({...skill,title:skill.display_name,mine:skill.scope==='user'})));
        const missingProject=local.status==='fulfilled' && native.status==='rejected' && native.reason?.message==='无项目聊天的技能目录上下文尚未接入。';
        return {rows,error:(missingProject?[local]:[local,native]).filter(v=>v.status==='rejected').map(v=>v.reason?.message || '技能目录加载失败').join('。')};
    }
    async function load(skill){
        if(skill.path)return skill;
        return (await json('/api/chat/skills/'+encodeURIComponent(skill.id)+(skill.version?'?version='+encodeURIComponent(skill.version):''))).skill;
    }
    const reference=skill=>skill.path?{name:skill.name,path:skill.path,title:skill.title}:window.ChatSkillPicker.snapshot(skill);
    const wrapper=element('div','agent-prompt-wrapper'),placeholder=element('div','agent-skill-placeholder');
    const slash=button('/',()=>{if(!trigger.disabled && !dialog && !input.value)openQuick(0,slash);});
    slash.setAttribute('aria-label','选择技能');slash.setAttribute('aria-haspopup','listbox');slash.setAttribute('aria-expanded','false');
    slash.onmousedown=e=>e.preventDefault();
    placeholder.append('描述想法、上传参考图或输入',slash,'调用技能，让 Agent 帮你开始画布创作');
    input.before(wrapper);wrapper.append(input,placeholder);
    trigger.onclick=e=>open(false,undefined,undefined,e.detail>0);
    function inlineSlash(){
        const selection=window.getSelection();
        if(!selection.isCollapsed || !input.contains(selection.focusNode))return null;
        let node=selection.focusNode,offset=selection.focusOffset;
        if(node.nodeType!==Node.TEXT_NODE){node=node.childNodes[offset-1];offset=node?.length;}
        if(node?.nodeType!==Node.TEXT_NODE || node.parentElement.closest('[contenteditable=false]'))return null;
        const text=node.data.slice(0,offset),slash=text.lastIndexOf('/');
        if(slash<0 || text.slice(slash).includes('\n'))return null;
        return {start:input.selectionStart-text.length+slash,query:text.slice(slash+1)};
    }
    input.addEventListener('input',e=>{
        if(e.isComposing || isComposing())return;
        if(quick){quick.draw();return;}
        if(!trigger.disabled && !dialog && e.data?.includes('/')){
            const match=inlineSlash();if(match)openQuick(match.start);
        }
    });
    input.addEventListener('compositionend',()=>{if(quick)requestAnimationFrame(()=>quick?.draw());});
    function openQuick(start,anchor){
        quick?.close();
        const chat=contextKey(),panel=element('div','agent-skill-quick'),head=element('div'),body=element('div','agent-quick-body'),listbox=element('div');
        let matches=[],index=0,query,submitting=false,preview,previewRow,hoverTimer,searchTimer,catalogRequest,revision=0;
        const search=anchor?element('input'):null;
        if(search){search.type='search';search.placeholder='搜索技能';search.setAttribute('aria-label','搜索技能');anchor.setAttribute('aria-expanded','true');}
        panel.popover='manual';listbox.setAttribute('role','listbox');listbox.setAttribute('aria-label','技能');
        function full(skill){const end=input.selectionStart;dismiss();open(!anchor,anchor?undefined:{start:start+1,end},skill);}
        const all=button('查看全部',()=>full(),'chevron-right');
        head.append(search || element('strong','','技能'),all);body.append(listbox);panel.append(head,body);document.body.append(panel);panel.showPopover();
        const alive=()=>quick?.panel===panel && contextKey()===chat;
        function hidePreview(){clearTimeout(hoverTimer);preview?.remove();preview=null;previewRow=null;}
        function dismiss(){clearTimeout(searchTimer);hidePreview();panel.remove();anchor?.setAttribute('aria-expanded','false');document.removeEventListener('pointerdown',outside,true);document.removeEventListener('scroll',onScroll,true);input.removeEventListener('keydown',keyboard);document.removeEventListener('selectionchange',checkCaret);window.removeEventListener('resize',place);if(quick?.panel===panel)quick=null;}
        function checkCaret(){if(!isComposing() && document.activeElement===input && alive())draw();}
        function outside(e){if(!panel.contains(e.target) && (anchor || !input.contains(e.target)))dismiss();}
        function showPreview(skill,row){
            if(previewRow===row)return;
            hidePreview();preview=element('aside','agent-quick-preview');preview.setAttribute('aria-label',skill.title);
            previewRow=row;
            if(skill.cover_url){const img=element('img');img.src=skill.cover_url;img.alt='';preview.append(img);}
            else{const glyph=element('div','agent-quick-preview-cover'),icon=element('i');icon.dataset.lucide='boxes';glyph.append(icon);preview.append(glyph);}
            preview.append(element('p','',skill.description || ''),button('查看详情',()=>full(skill)));panel.append(preview);icons();
            const box=panel.getBoundingClientRect(),item=row.getBoundingClientRect();
            preview.style.left=(box.right+202<=innerWidth-8?box.right+2:Math.max(8,box.left-202))+'px';
            preview.style.top=Math.max(8,Math.min(item.top-87,innerHeight-preview.offsetHeight-8))+'px';
        }
        panel.onmouseleave=()=>{hoverTimer=setTimeout(hidePreview,120);};
        panel.onmouseenter=()=>clearTimeout(hoverTimer);head.onmouseenter=hidePreview;
        function updateFades(){
            body.toggleAttribute('data-fade-top',listbox.scrollTop>1);
            body.toggleAttribute('data-fade-bottom',listbox.scrollHeight-listbox.clientHeight-listbox.scrollTop>1);
        }
        function onScroll(e){if(panel.contains(e.target)){hidePreview();updateFades();}else place();}
        function place(){
            const sel=window.getSelection(),r=sel?.rangeCount && input.contains(sel.anchorNode)?sel.getRangeAt(0).getBoundingClientRect():null;
            const rect=anchor?.getBoundingClientRect() || (r?.height?r:input.getBoundingClientRect()),height=panel.offsetHeight;
            const below=innerHeight-rect.bottom-12,above=rect.top-12,down=below>=Math.min(height,160) || below>=above;
            const maxHeight=Math.max(44,Math.min(320,down?below:above));panel.style.maxHeight=maxHeight+'px';
            panel.style.left=Math.max(8,Math.min(rect.left,innerWidth-panel.offsetWidth-8))+'px';
            panel.style.top=(down?rect.bottom+4:Math.max(8,rect.top-Math.min(height,maxHeight)-4))+'px';
            updateFades();
        }
        async function choose(skill){
            if(submitting || !skill || !alive())return;
            const original=input.value,end=input.selectionStart,chosenRevision=revision;submitting=true;
            try{
                const item=reference(await load(skill));if(!alive() || chosenRevision!==revision || original!==input.value || !anchor && end!==input.selectionStart)return;
                const caret=onSelect(item,start,end);dismiss();input.focus();input.setSelectionRange(caret,caret);
            }catch(e){if(alive())notify(e.message);}
            finally{submitting=false;}
        }
        function highlight(scroll=true){
            const options=listbox.querySelectorAll('[role=option]');
            options.forEach((row,i)=>row.setAttribute('aria-selected',String(i===index)));
            if(scroll)options[index]?.scrollIntoView({block:'nearest'});
        }
        function draw(){
            if(!alive())return;
            const match=anchor?null:inlineSlash();
            if(!anchor && !match){dismiss();return;}
            if(match)start=match.start;
            const next=anchor?search.value:match.query;
            if(next===query)return;
            query=next;const current=++revision;
            clearTimeout(searchTimer);hidePreview();index=0;matches=[];
            const status=element('div','agent-quick-status','加载中…');status.setAttribute('role','status');
            listbox.replaceChildren(status);listbox.scrollTop=0;place();
            searchTimer=setTimeout(async()=>{
                const result=await (catalogRequest ||= list());
                if(!alive() || revision!==current)return;
                if(result.error)catalogRequest=null;
                renderResults(result,next.toLocaleLowerCase());
            },200);
        }
        function renderResults({rows,error},query){
            matches=rows.filter(skill=>(skill.title+' '+(skill.description || '')+' '+(skill.name || '')).toLocaleLowerCase().includes(query));
            if(!query)matches=[...matches.filter(skill=>skill.mine),...matches.filter(skill=>!skill.mine)];
            listbox.replaceChildren();
            matches.forEach((skill,i)=>{
                if(!query && !i && skill.mine)listbox.append(element('small','agent-quick-group','我的'));
                if(!query && i && !skill.mine && matches[i-1].mine)listbox.append(element('hr'));
                const row=button('',()=>choose(skill),'boxes'),label=element('span');
                row.setAttribute('role','option');row.setAttribute('aria-label',skill.title);row.onmousedown=e=>e.preventDefault();
                const title=skill.title,lower=title.toLocaleLowerCase();let from=0;
                for(let at=query?lower.indexOf(query):-1;at!==-1;at=lower.indexOf(query,from)){
                    label.append(title.slice(from,at),element('mark','',title.slice(at,at+query.length)));from=at+query.length;
                }
                label.append(title.slice(from));row.append(label);
                row.onmousemove=()=>{if(index!==i){index=i;highlight(false);}showPreview(skill,row);};listbox.append(row);
            });
            if(!matches.length){
                const status=element('div','agent-quick-status',error?'加载失败，请重新搜索':'无搜索结果');
                if(error)status.setAttribute('role','alert');
                listbox.append(status);
            }
            highlight(false);icons();place();
        }
        function keyboard(e){
            if(e.isComposing || e.keyCode===229 || isComposing() || !['Escape','ArrowDown','ArrowUp','Enter'].includes(e.key))return;
            e.preventDefault();e.stopPropagation();
            if(e.key==='Escape'){dismiss();input.focus();return;}if(!matches.length)return;
            if(e.key==='Enter'){choose(matches[index]);return;}
            index=(index+(e.key==='ArrowDown'?1:-1)+matches.length)%matches.length;highlight();
        }
        quick={panel,close:dismiss,draw};document.addEventListener('pointerdown',outside,true);document.addEventListener('scroll',onScroll,true);input.addEventListener('keydown',keyboard);if(!anchor)document.addEventListener('selectionchange',checkCaret);window.addEventListener('resize',place);
        panel.onkeydown=e=>{if(!(e.target instanceof HTMLButtonElement) || e.key==='Escape')keyboard(e);};
        if(search){search.oninput=e=>{if(!e.isComposing)draw();};search.addEventListener('compositionend',draw);search.focus();}
        draw();
    }
    async function open(fromSlash,range,initialDetail,pointerOpen=false){
        quick?.close();
        if(dialog){close();return;}
        const start=range?.start ?? input.selectionStart,end=range?.end ?? start,draft=input.value;
        let caret,closedWithPointer=false,escapeFocus,backdrop,releaseCases,caseZoom;
        const chat=contextKey(),view=element('dialog','canvas-agent-skills'),head=element('header'),nav=element('nav'),search=element('input');
        const cards=element('div','agent-skill-grid'),notice=element('p'),details=element('section','agent-skill-detail');
        const pageEnd=element('div','agent-skill-page-end');
        const pageObserver=new IntersectionObserver(entries=>{
            if(entries.some(entry=>entry.isIntersecting) && active() && scope===community && !opened && hasMore && !notice.textContent)browseCommunity(remotePage+1);
        },{root:cards,rootMargin:'300px'});
        const categories=element('div','agent-skill-categories');
        categories.hidden=true;categories.setAttribute('role','group');categories.setAttribute('aria-label','技能分类');
        const community='LibTV 社区',searches={};let scope='技能',rows=[],favorites,opened,opener,submitting=false;
        let savedCommunity=communityFavorites();
        let remoteRows=[],remotePage=0,hasMore=false,serial=0,searchTimer,composingSearch=false,localNotice='',categoryRequest,categoryId,recommended;
        const personalSearch=()=>scope==='收藏' || scope==='我的';
        const remoteUrl=(skill,suffix='')=>'/api/canvas/community-skills/'+encodeURIComponent(skill.id)+suffix+'?'+new URLSearchParams({version:skill.version,snapshot:skill.snapshot});
        try{favorites=new Set(JSON.parse(localStorage.getItem(savedKey) || '[]'));}catch{favorites=new Set();}
        dialog=view;view.setAttribute('aria-label','Skill');search.type='search';search.placeholder='搜索技能...';search.setAttribute('aria-label','搜索技能');
        const searchBox=element('div','agent-skill-search');
        const searchButton=button('',()=>{if(!personalSearch())search.focus();else if(!composingSearch)updateSearch();},'search');searchButton.setAttribute('aria-label','搜索');
        const clearSearch=button('',()=>{search.value='';updateSearch();search.focus();},'x','agent-skill-search-clear');
        clearSearch.setAttribute('aria-label','清空搜索');clearSearch.hidden=true;
        searchBox.append(searchButton,search,clearSearch);
        const dismiss=button('',e=>{closedWithPointer=pointerOpen && e.detail>0;close();},'x');dismiss.setAttribute('aria-label','关闭技能选择');
        for(const label of ['技能','收藏','我的',community])nav.append(button(label,()=>{
            if(scope===label && personalSearch())return;
            clearTimeout(searchTimer);composingSearch=false;serial++;scope=label;search.value=searches[scope] || '';cards.scrollTop=0;
            searchBox.classList.toggle('personal',personalSearch());
            clearSearch.hidden=!search.value;
            if(scope===community)browseCommunity(1);else{notice.textContent=localNotice;draw();}
        }));
        head.append(nav,searchBox,dismiss);view.append(head,categories,notice,cards,details);details.hidden=true;document.body.append(view);
        view.onclick=e=>{
            if(e.target!==view)return;
            const bounds=view.getBoundingClientRect();
            if(e.clientX<bounds.left || e.clientX>bounds.right || e.clientY<bounds.top || e.clientY>bounds.bottom)close();
        };
        view.onclose=()=>{
            releaseCases?.();
            clearTimeout(searchTimer);serial++;pageObserver.disconnect();
            document.removeEventListener('keydown',pointerDialogKey,true);
            view.remove();backdrop?.remove();dialog=null;trigger.setAttribute('aria-expanded','false');
            if(contextKey()!==chat || !trigger.getClientRects().length)return;
            if(caret===undefined && !fromSlash){
                if(closedWithPointer)trigger.blur();else (escapeFocus || trigger).focus({preventScroll:true});
                return;
            }
            input.focus({preventScroll:true});
            if(caret!==undefined)input.setSelectionRange(caret,caret);
            else if(input.value===draft)input.setSelectionRange(end,end);
        };
        // A pointer opening keeps the toolbar's native tab order; keyboard opening enters the dialog.
        function pointerDialogKey(e){
            if(e.isComposing || e.keyCode===229 || caseZoom?.open)return;
            if(e.key==='Escape'){
                if(view.contains(document.activeElement))closedWithPointer=true;
                else escapeFocus=document.activeElement;
                e.preventDefault();e.stopPropagation();close();return;
            }
            if(!view.contains(e.target) && e.key!=='Tab'){
                if(!e.ctrlKey && !e.metaKey && !e.altKey && (e.key==='Enter' || e.key===' '))e.preventDefault();
                e.stopPropagation();
            }
        }
        if(pointerOpen){
            backdrop=element('div','agent-skill-backdrop');backdrop.popover='manual';
            backdrop.onclick=e=>{if(e.target===backdrop){closedWithPointer=e.detail>0;close();}};
            view.setAttribute('aria-modal','true');view.open=true;backdrop.append(view);document.body.append(backdrop);
            backdrop.showPopover();trigger.focus({preventScroll:true});
            view.addEventListener('keydown',e=>e.stopPropagation());
            document.addEventListener('keydown',pointerDialogKey,true);
        }else{view.showModal();search.focus();}
        trigger.setAttribute('aria-expanded','true');notice.textContent='正在加载技能…';
        const active=()=>dialog===view && view.open && contextKey()===chat;
        async function pick(skill,loaded){
            if(!active() || submitting)return;
            const currentScope=scope;
            submitting=true;
            try{
                const data=skill.community?(await json(remoteUrl(skill),{method:'POST'})).skill:loaded || await load(skill);
                if(!active() || scope!==currentScope || (opened && skill!==opened))return;
                if(input.value!==draft){close();return;}
                const item=reference(data);
                caret=onSelect(item,fromSlash?start-1:start,end);close();
            }catch(error){
                if(active()){if(opened)details.append(element('p','',error.message));else notice.textContent=error.message;}
            }finally{submitting=false;}
        }
        function back(){
            details.querySelector('.agent-skill-action-hint:popover-open')?.hidePopover();
            releaseCases?.();
            opened=null;details.hidden=true;nav.hidden=searchBox.hidden=notice.hidden=cards.hidden=false;
            categories.hidden=scope!==community || !categories.childElementCount;
            (opener?.isConnected?opener:nav.querySelector('[aria-pressed=true]'))?.focus({preventScroll:true});
        }
        function showCases(cases){
            if(!cases?.length)return;
            const section=element('section','agent-skill-cases'),stage=element('div','agent-skill-case-stage');
            section.setAttribute('aria-label','创作案例');section.append(stage);details.append(section);
            const pager=element('div','agent-skill-case-pager'),counter=element('span');
            const prev=button('',()=>show(index-1),'chevron-left'),next=button('',()=>show(index+1),'chevron-right');
            prev.setAttribute('aria-label','上一个案例');next.setAttribute('aria-label','下一个案例');
            counter.setAttribute('aria-live','polite');pager.append(prev,counter,next);if(cases.length>1)section.append(pager);
            let index=0,request,transition;
            function stop(){
                request?.abort();transition?.finish();
                for(const media of stage.querySelectorAll('video,audio')){media.pause();media.removeAttribute('src');media.load();}
            }
            releaseCases=()=>{releaseCases=null;stop();caseZoom?.close();section.remove();};
            function show(at,animate=true){
                if(at<0 || at>=cases.length)return;
                stop();
                const old=stage.firstElementChild,dir=at>=index?1:-1,item=cases[at],pane=element('div','agent-skill-case-item');
                index=at;pane.dataset.type=item.type;request=new AbortController();
                const signal=request.signal;
                const name='创作案例 '+(at+1);
                if(item.type==='image'){
                    const image=element('img'),zoom=button('',()=>{
                        const images=cases.filter(c=>c.type==='image'),urls=images.map(c=>c.url);
                        const overlay=caseZoom=previewImages({urls,index:images.indexOf(item),title:'创作案例'},{element});
                        overlay.addEventListener('close',()=>{
                            const src=overlay.querySelector('.canvas-image-preview-content img')?.getAttribute('src');
                            caseZoom=null;const selected=cases.findIndex(c=>c.url===src);
                            if(selected>=0 && selected!==index && section.isConnected){
                                show(selected,false);stage.querySelector('button')?.focus({preventScroll:true});
                            }
                        },{once:true});
                    });
                    zoom.setAttribute('aria-label','查看原图');image.alt=name;image.src=item.url;zoom.append(image);pane.append(zoom);
                }else if(item.type==='video' || item.type==='audio'){
                    const media=element(item.type);media.controls=true;media.preload='metadata';media.playsInline=true;
                    const fallback=element('a','agent-skill-case-original',item.type==='video'?'当前浏览器无法显示画面，打开视频原文件':'打开音频原文件');
                    fallback.href=item.url;fallback.target='_blank';fallback.rel='noopener noreferrer';fallback.hidden=true;
                    media.onloadedmetadata=()=>{fallback.hidden=item.type!=='video' || media.videoWidth>0;};
                    media.onerror=()=>{if(!signal.aborted)fallback.hidden=false;};
                    media.setAttribute('aria-label',name);media.src=item.url;pane.append(media,fallback);
                }else if(item.type==='pdf'){
                    const frame=element('object'),link=element('a','','打开公开 PDF');
                    frame.type='application/pdf';frame.data=item.url;frame.setAttribute('aria-label',name);
                    link.href=item.url;link.target='_blank';link.rel='noopener noreferrer';frame.append(link);pane.append(frame);
                }else{
                    const text=element('div','agent-skill-case-text','加载中…');pane.append(text);
                    fetch(item.url,{signal,credentials:'omit'}).then(r=>{
                        if(!r.ok)throw Error();return r.text();
                    }).then(value=>{
                        if(signal.aborted)return;
                        if(item.type==='md')paintText({type:'text',prompt:value},text);else text.textContent=value;
                    }).catch(()=>{if(!signal.aborted)text.textContent='文本内容加载失败';});
                }
                counter.textContent=(index+1)+'/'+cases.length;
                prev.disabled=index===0;next.disabled=index===cases.length-1;
                stage.replaceChildren(pane);icons();
                if(old && animate && !matchMedia('(prefers-reduced-motion: reduce)').matches){
                    prev.disabled=next.disabled=true;
                    stage.prepend(old);old.inert=true;
                    old.animate([{transform:'translateX(0)'},{transform:'translateX('+(-dir*100)+'%)'}],{duration:360,easing:'ease-out',fill:'forwards'});
                    const move=transition=pane.animate([{transform:'translateX('+(dir*100)+'%)'},{transform:'translateX(0)'}],{duration:360,easing:'ease-out'});
                    move.finished.then(()=>{old.remove();if(transition===move){transition=null;prev.disabled=index===0;next.disabled=index===cases.length-1;}});
                }
            }
            show(0,false);
        }
        async function inspect(skill,trigger){
            releaseCases?.();
            opened=skill;opener=trigger;nav.hidden=searchBox.hidden=categories.hidden=notice.hidden=cards.hidden=true;details.hidden=false;
            const breadcrumb=element('nav','agent-skill-breadcrumb'),toList=button('技能',back);
            breadcrumb.setAttribute('aria-label','技能导航');toList.setAttribute('aria-label','返回技能列表');
            const chevron=element('i');chevron.dataset.lucide='chevron-right';
            breadcrumb.append(toList,chevron,element('span','',skill.title));
            details.replaceChildren(breadcrumb,element('p','','加载中…'));icons();toList.focus();
            try{
                if(skill.community){
                    const data=await json(remoteUrl(skill));if(!active() || opened!==skill)return;
                    const info=data.skill,heading=element('div','agent-skill-detail-heading'),about=element('div','agent-skill-detail-about');
                    const meta=element('div','agent-skill-detail-meta'),buttons=element('div','agent-skill-detail-buttons');
                    if(info.avatar){const avatar=element('img');avatar.alt='';avatar.src=info.avatar;meta.append(avatar);}
                    const count=value=>value>=10000?(value/10000).toFixed(1)+'w':value>=1000?(value/1000).toFixed(1)+'k':String(value);
                    const labels=[info.author,info.category];
                    if(info.usage_count!=null)labels.push(count(info.usage_count)+'人使用');
                    if(info.like_count!=null)labels.push(count(info.like_count)+'人收藏');
                    meta.append(element('span','',labels.filter(Boolean).join(' · ')));about.append(element('h2','',info.title),meta);
                    if(info.shareable){
                        const share=button('',async()=>{
                            await navigator.clipboard.writeText('https://www.liblib.tv/skill/share?uuid='+encodeURIComponent(skill.id));notify('链接已复制');
                        },sourceGlyph('icon-share'));share.setAttribute('aria-label','分享');detailHint(share,'分享');buttons.append(share);
                    }
                    buttons.append(communityStar(skill,true));
                    if(data.instructions && !data.reason)buttons.append(button('添加技能',()=>pick(skill),null,'agent-skill-detail-add'));
                    heading.append(about,buttons);
                    details.replaceChildren(breadcrumb,heading);icons();showCases(info.cases);
                    if(info.description || info.scenario || info.input_type || info.output_content){
                        const intro=element('dl','agent-skill-intro');
                        for(const [label,value] of [['介绍',info.description],['使用场景',info.scenario],['如何使用',info.input_type],['输出内容',info.output_content]]){
                            if(value)intro.append(element('dt','',label),element('dd','',value));
                        }
                        details.append(element('h3','','简介'),intro);
                    }
                    if(data.reason)details.append(element('p','',data.reason));
                    if(!data.instructions)return;
                    const files=[{path:'SKILL.md',content:data.instructions},...data.reference_files];
                    for(const file of files){
                        const section=element('details');section.append(element('summary','',file.path),element('p','',file.content));details.append(section);
                    }
                    const download=element('a','','下载公开文件');download.href=remoteUrl(skill,'/files');download.download=skill.title+'-'+skill.version+'.zip';details.append(download);
                    return;
                }
                const data=await load(skill);if(!active() || opened!==skill)return;
                const about=element('p','',data.description || skill.description || '');
                const use=button('添加',()=>pick(skill,data),null,'agent-skill-detail-add');
                details.replaceChildren(breadcrumb,element('h2','',skill.title),about,use);
                const instructions=data.prompt_guide || data.material_guide;
                if(typeof instructions==='string' && instructions.trim())details.insertBefore(element('p','',instructions),use);
            }catch(error){
                if(active() && opened===skill)details.replaceChildren(breadcrumb,element('p','',error.message),button('重试',()=>inspect(skill,trigger)));
            }
        }
        function detailHint(control,label){
            const tip=element('span','image-element-edit-hint agent-skill-action-hint',label);
            tip.id='agent-skill-hint-'+label;tip.popover='manual';tip.setAttribute('role','tooltip');
            control.append(tip);
            control.onpointerenter=e=>{
                if(e.pointerType==='touch')return;
                tip.showPopover({source:control});control.setAttribute('aria-describedby',tip.id);
            };
            control.onpointerleave=()=>{tip.hidePopover();control.removeAttribute('aria-describedby');};
            return tip;
        }
        function communityStar(skill,detail=false){
            const star=button('',()=>{
                const saved=communityFavorites();
                savedCommunity=saved.some(entry=>entry.id===skill.id)?saved.filter(entry=>entry.id!==skill.id):[skill,...saved];
                localStorage.setItem(communityFavoritesKey,JSON.stringify(savedCommunity));setStar();
                if(detail || scope==='收藏')draw();
                if(detail)opener=[...cards.querySelectorAll('.agent-skill-face')].find(face=>face.dataset.communityId===skill.id);
            },null,detail?'agent-skill-detail-star':'agent-skill-star');
            const tip=detail?detailHint(star,'收藏'):null;
            function setStar(){
                const checked=savedCommunity.some(entry=>entry.id===skill.id);
                const glyph=sourceGlyph(checked?'icon-star-filled':'icon-star'),old=star.querySelector('svg');
                if(old)old.replaceWith(glyph);else star.prepend(glyph);
                star.setAttribute('aria-pressed',String(checked));star.setAttribute('aria-label',(checked?'取消收藏 ':'收藏 ')+skill.title);
                if(tip)tip.textContent=checked?'已收藏':'收藏';else star.title=checked?'已收藏':'收藏';
            }
            setStar();return star;
        }
        function loadCategories(){
            if(!categoryRequest)categoryRequest=json('/api/canvas/community-skills/categories').then(data=>{
                if(!active())return;
                for(const category of data.categories){
                    const id=String(category.id);
                    const choice=button(category.label,()=>{
                        if(categoryId===id)return;
                        categoryId=id;cards.scrollTop=0;clearTimeout(searchTimer);browseCommunity(1);
                    });
                    choice.dataset.id=id;categories.append(choice);
                    if(category.code==='skill_recommendations')recommended=choice;
                }
                categoryId=categories.firstElementChild?.dataset.id;
            }).catch(error=>{categoryRequest=null;throw error;});
            return categoryRequest;
        }
        async function browseCommunity(page){
            const request=++serial;
            if(page===1){remoteRows=[];remotePage=0;}
            const prior=remoteRows.length;
            hasMore=false;pageObserver.disconnect();
            if(page===1){notice.textContent='正在加载社区技能…';draw();}
            else{notice.textContent='';pageEnd.replaceChildren();}
            try{
                await loadCategories();
                if(!active() || request!==serial)return;
                const params=new URLSearchParams({query:search.value.trim(),page});
                if(categoryId && !(params.get('query') && categoryId===recommended?.dataset.id))params.set('tag_id',categoryId);
                if(page===1)draw();
                const data=await json('/api/canvas/community-skills?'+params);
                if(!active() || request!==serial)return;
                const seen=new Set(remoteRows.map(skill=>skill.id));
                for(const skill of data.skills){
                    if(seen.has(skill.id))continue;
                    seen.add(skill.id);remoteRows.push({...skill,community:true});
                }
                remotePage=page;hasMore=data.has_more;notice.textContent='';draw(prior);
            }catch(error){
                if(active() && request===serial){notice.textContent=error.message;hasMore=true;draw(prior);}
            }
        }
        function draw(prior=0){
            for(const el of nav.children)el.setAttribute('aria-pressed',String(el.textContent===scope));
            categories.hidden=Boolean(opened) || scope!==community || !categories.childElementCount;
            if(recommended)recommended.textContent=search.value.trim()?'全部':'推荐';
            for(const choice of categories.children)choice.setAttribute('aria-pressed',String(choice.dataset.id===categoryId));
            pageObserver.disconnect();pageEnd.remove();pageEnd.replaceChildren();
            if(!prior)cards.replaceChildren();
            const query=(searches[scope] || '').trim().toLocaleLowerCase();
            for(const skill of scope===community?remoteRows.slice(prior):scope==='收藏'?[...savedCommunity,...rows]:rows){
                const favorite=skill.community?savedCommunity.some(entry=>entry.id===skill.id):skill.path?favorites.has(skill.path):skill.favorite;
                if(scope==='收藏' && !favorite || scope==='我的' && !skill.mine)continue;
                if(scope!==community && query && !(skill.title+' '+skill.description+' '+(skill.name || '')).toLocaleLowerCase().includes(query))continue;
                const card=element('article'),face=button('',()=>inspect(skill,face),null,'agent-skill-face');
                if(skill.community)face.dataset.communityId=skill.id;
                face.setAttribute('aria-label','查看技能 '+skill.title);
                const cover=element('span','agent-skill-cover');
                if(skill.cover_url){const img=element('img');img.src=skill.cover_url;img.alt='';cover.append(img);}
                else{const glyph=element('i');glyph.dataset.lucide='boxes';cover.append(glyph);}
                const text=element('span','agent-skill-caption');text.append(element('strong','',skill.title),element('small','',skill.description));
                face.append(cover,text);
                card.append(face);cards.append(card);
                if(skill.community)card.append(communityStar(skill));
                if(skill.community && (!skill.public || skill.result_type!==1))continue;
                const add=button('添加',()=>pick(skill),null,'agent-skill-add');add.setAttribute('aria-label',skill.title+'，添加技能');
                card.append(add);
                if(skill.community)continue;
                const star=button('',async()=>{
                    if(skill.path){
                        if(favorites.has(skill.path))favorites.delete(skill.path);else favorites.add(skill.path);
                        localStorage.setItem(savedKey,JSON.stringify([...favorites]));
                    }else{
                        const result=await json('/api/chat/skills/'+encodeURIComponent(skill.id)+'/favorite',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({favorite:!skill.favorite})});
                        skill.favorite=result.favorite;
                    }
                    if(active())draw();
                },'star');
                star.setAttribute('aria-label',(favorite?'取消收藏 ':'收藏 ')+skill.title);star.setAttribute('aria-pressed',String(!!favorite));
                star.className='agent-skill-star';if(scope!=='我的')card.append(star);
            }
            if(!cards.childElementCount && !notice.textContent){
                const empty=element('p','agent-skill-empty',query?'没有找到相关 Skill':'暂无匹配的技能');
                empty.setAttribute('role','status');cards.append(empty);
            }
            if(scope===community && hasMore){
                cards.append(pageEnd);
                if(notice.textContent)pageEnd.append(button('重试',()=>browseCommunity(remotePage+1)));
                else pageObserver.observe(pageEnd);
            }else if(scope===community && remoteRows.length && !notice.textContent){
                pageEnd.textContent='没有更多了';cards.append(pageEnd);
            }
            icons();
        }
        function updateSearch(){
            clearTimeout(searchTimer);
            const value=personalSearch()?search.value.trim():search.value;
            if(value!==(searches[scope] || ''))search.value=value;
            clearSearch.hidden=!search.value;searches[scope]=value;cards.scrollTop=0;
            if(scope===community){serial++;hasMore=false;pageObserver.disconnect();searchTimer=setTimeout(()=>browseCommunity(1),220);}
            else draw();
        }
        function queueSearch(e){
            clearSearch.hidden=!search.value;
            if(!personalSearch()){updateSearch();return;}
            if(composingSearch || e.isComposing)return;
            clearTimeout(searchTimer);
            if(search.value.trim())searchTimer=setTimeout(updateSearch,300);else updateSearch();
        }
        search.oninput=queueSearch;
        search.addEventListener('compositionstart',()=>{if(personalSearch()){composingSearch=true;clearTimeout(searchTimer);}});
        search.addEventListener('compositionend',e=>{if(personalSearch()){composingSearch=false;queueSearch(e);}});
        search.onkeydown=e=>{if(personalSearch() && e.key==='Enter' && !composingSearch && !e.isComposing && e.keyCode!==229)updateSearch();};
        const result=await list();
        if(!active())return;
        rows=result.rows;localNotice=result.error;if(scope!==community){notice.textContent=localNotice;draw();}
        if(initialDetail)inspect(initialDetail,[...cards.querySelectorAll('.agent-skill-face')].find(face=>face.getAttribute('aria-label')==='查看技能 '+initialDetail.title) || search);
    }
    return {close};
}
