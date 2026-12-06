(function(root) {
    'use strict';
    const blocks=new Set(['P','DIV','PRE','LI','UL','OL','BLOCKQUOTE','H1','H2','H3','H4','H5','H6','TR','TD','TH']);
    const ignored=new Set(['SCRIPT','STYLE','BUTTON','INPUT','TEXTAREA','SELECT']);
    function textIndex(element) {
        let text='';const segments=[];
        function visit(node) {
            if(node.nodeType===3) {const value=node.nodeValue || '';if(value) {segments.push({node,start:text.length,end:text.length+value.length});text+=value;}return;}
            if(node.hidden || node.getAttribute?.('aria-hidden')==='true' || ignored.has(node.tagName))return;
            const block=blocks.has(node.tagName);
            if(node.tagName==='BR' || block && text && !text.endsWith('\n'))text+='\n';
            for(const child of node.childNodes || [])visit(child);
            if(block && text && !text.endsWith('\n'))text+='\n';
        }
        visit(element);return {text,segments};
    }
    function literalPattern(query) {return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'giu');}
    function collectMatches(elements,query,doc,limit) {
        const matches=[];
        let total=0;
        query=(query || '').trim();
        if(!query)return {matches,total};
        const pattern=literalPattern(query);
        for(const element of elements) {
            if(element.closest?.('[hidden]'))continue;
            const {text,segments}=textIndex(element);pattern.lastIndex=0;
            for(const match of text.matchAll(pattern)) {
                total++;
                if(matches.length>=limit)continue;
                const end=match.index+match[0].length,startNode=segments.find(item=>item.start<=match.index && item.end>match.index),endNode=segments.find(item=>item.start<end && item.end>=end);
                if(!startNode || !endNode)continue;
                const range=doc.createRange();range.setStart(startNode.node,match.index-startNode.start);range.setEnd(endNode.node,end-endNode.start);matches.push({range,element});
            }
        }
        return {matches,total};
    }
    function findRanges(elements,query,doc) {return collectMatches(elements,query,doc,Infinity).matches;}
    function create({document:doc=root.document,getConversation,getContainer=()=>doc.getElementById('messages'),getFileTarget=()=>null,getDiffTarget=()=>null,getBrowserTarget=()=>null}) {
        const view=doc.defaultView || root,make=(tag,cls,text)=>{const node=doc.createElement(tag);node.className=cls;if(text!==undefined)node.textContent=text;return node;};
        const local=(zh,en)=>view.StudioI18n?.lang?.()==='en'?en:zh;
        const bar=make('div','chat-thread-find');bar.hidden=true;bar.setAttribute('role','search');
        const controls=make('div','chat-thread-find-controls'),results=make('div','chat-thread-find-results');
        const lens=make('span','chat-thread-find-lens');lens.setAttribute('aria-hidden','true');
        const artwork=view.ChatDesktopIcons?.markup('search');
        if(artwork)lens.insertAdjacentHTML('afterbegin',artwork);
        const input=make('input','chat-thread-find-input');input.type='text';input.autocomplete='off';input.spellcheck=false;
        const status=make('span','chat-thread-find-count');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
        const labels=[];
        function button(name,zh,en,handler) {
            const node=make('button','chat-thread-find-'+name);node.type='button';node.addEventListener('click',handler);
            labels.push({node,zh,en});return node;
        }
        const previous=button('previous','上一个结果','Previous result',()=>move(-1)),next=button('next','下一个结果','Next result',()=>move(1)),dismiss=button('close','关闭查找','Close find',()=>close());
        const scopes=make('div','chat-thread-find-scopes'),chatScope=button('scope','搜索聊天','Search chat',()=>choose('conversation')),fileScope=button('scope','在文件中搜索','Search file',()=>choose('file'));
        const diffScope=button('scope','搜索差异','Search diffs',()=>choose('diff'));
        const browserScope=button('scope','搜索浏览器页面','Search browser page',()=>choose('browser'));
        for(const [node,name] of [[chatScope,'message-square'],[diffScope,'git-compare-arrows'],[fileScope,'file-text'],[browserScope,'globe']]){
            const icon=make('i','');icon.setAttribute('data-lucide',name);icon.setAttribute('aria-hidden','true');node.append(icon);
        }
        scopes.hidden=true;scopes.append(chatScope,diffScope,fileScope,browserScope);
        controls.append(lens,input,scopes,dismiss);results.append(previous,next,status);bar.append(controls,results);doc.body.append(bar);
        view.lucide?.createIcons?.({root:scopes});
        let matches=[],total=0,index=-1,conversationId=getConversation()?.id,returnFocus=null,timer=null,observer=null,disposed=false;
        let domain='conversation',fileView=null,fileDoc=null,fileDecoration=null,fileEffect=null;
        let diffTarget=null,diffQuery=null,diffState=null,diffRows=null,diffSplit=false,diffNavigation=null;
        let browserTarget=null,browserTimer=null,browserCheck=0,browserSearch=null,parkedSearch=null;
        const searching=Symbol('searching');
        const highlightNames=['chat-thread-find-matches','chat-thread-find-current'];
        function syncLanguage() {
            bar.setAttribute('aria-label',local('在聊天中查找','Find in chat'));
            for(const {node,zh,en} of labels){node.title=local(zh,en);node.setAttribute('aria-label',node.title);}
            refresh();
        }
        function countLabel(active,count,capped=false) {
            if(!count)return local('0 个结果','0 results');
            const short=active+' / '+count+(capped?'+':'');
            return local(capped?short+' 个结果':active+' 个结果，共 '+count+' 个结果',short+' results');
        }
        function clearHighlights() {for(const name of highlightNames)view.CSS?.highlights?.delete(name);}
        function paint() {
            clearHighlights();
            if(fileView){
                const lib=view.WorkspaceLibraries;
                if(!fileEffect){
                    fileEffect=lib.StateEffect.define();
                    fileDecoration=lib.StateField.define({
                        create:()=>lib.Decoration.none,
                        update(value,tr){return tr.effects.find(effect=>effect.is(fileEffect))?.value ?? value.map(tr.changes);},
                        provide:field=>lib.EditorView.decorations.from(field)
                    });
                }
                const effects=[];
                if(fileView.state.field(fileDecoration,false)===undefined)effects.push(lib.StateEffect.appendConfig.of([fileDecoration,lib.EditorView.updateListener.of(change=>{
                    if(change.docChanged && fileView===change.view)schedule();
                })]));
                const marks=matches.map(({from,to},i)=>lib.Decoration.mark({class:i===index?'chat-find-file-current':'chat-find-file-match'}).range(from,to));
                effects.push(fileEffect.of(lib.Decoration.set(marks)));fileView.dispatch({effects});
            }else if(view.CSS?.highlights && view.Highlight && matches.length) {
                const all=new view.Highlight();let active;
                for(const [i,match] of matches.entries()){
                    const range=diffTarget?diffTarget.range(match)?.range:match.range;
                    if(range){all.add(range);if(i===index)active=range;}
                }
                view.CSS.highlights.set(highlightNames[0],all);
                if(active){const current=new view.Highlight(active);current.priority=1;view.CSS.highlights.set(highlightNames[1],current);}
            }
            results.hidden=!input.value.trim();
            if(results.hidden)status.textContent='';
            else if((domain==='browser'?browserSearch?.message:diffState)===searching)status.textContent=local('搜索中…','Searching…');
            else if(domain==='browser')status.textContent=browserSearch?.message || countLabel(browserSearch?.active,browserSearch?.total);
            else if(diffState)status.textContent=diffState;
            else status.textContent=countLabel(index+1,total,total>matches.length);
            previous.disabled=next.disabled=domain==='browser'?!browserSearch?.total:!matches.length;
        }
        function endBrowserSearch(search,focusPage=false){
            if(search?.document)search.target.find('close',search.document,undefined,focusPage).catch(()=>{});
        }
        function acceptBrowserResult(search,result){
            if(search!==browserSearch || bar.hidden)return false;
            if(result.state!=='ready' || search.document && result.document_id!==search.document){
                close(false);return false;
            }
            search.document=result.document_id;return true;
        }
        async function searchBrowser(command){
            const search=browserSearch;
            if(!search || !search.document)return;
            const query=input.value,ticket=++search.request;
            if(command==='query'){search.query=query;search.message=query?searching:'';search.total=0;paint();}
            try {
                const result=await search.target.find(command,search.document,command==='query'?query:undefined);
                if(search!==browserSearch || search.request!==ticket || !acceptBrowserResult(search,result))return;
                search.message='';search.active=result.active;search.total=result.total;paint();
            } catch(error){if(search===browserSearch && search.request===ticket){search.message=error.message;search.total=0;paint();}}
        }
        async function probeBrowser(search){
            if(search.probing)return;
            search.probing=true;
            const ticket=search.request;
            try {
                const result=await search.target.find('probe',search.document);
                if(!acceptBrowserResult(search,result))return;
                if(search.query!==input.value)await searchBrowser('query');
                else if(search.request===ticket){search.active=result.active;search.total=result.total;search.message='';paint();}
            } catch(error){if(search===browserSearch){search.message=error.message;paint();}}
            finally{search.probing=false;}
        }
        async function discoverBrowser(){
            const check=++browserCheck,target=getBrowserTarget();
            if(!target || disposed || bar.hidden)return;
            try {
                let available=await target.available();
                if(check!==browserCheck || bar.hidden || target!==getBrowserTarget())return;
                if(available && !browserSearch){
                    const page=await target.find('probe');available=page.state==='ready';
                    if(check!==browserCheck || bar.hidden || target!==getBrowserTarget())return;
                    if(parkedSearch && parkedSearch.document!==page.document_id){endBrowserSearch(parkedSearch);parkedSearch=null;}
                }
                if(check!==browserCheck || bar.hidden || target!==getBrowserTarget())return;
                if(domain==='browser' && !available){close(false);return;}
                if(browserTarget!==(available?target:null)){browserTarget=available?target:null;refresh();}
                if(browserSearch)await probeBrowser(browserSearch);
            } catch(error){
                if(check===browserCheck && browserSearch){browserSearch.message=error.message;paint();}
            } finally{
                if(check===browserCheck && !bar.hidden)browserTimer=view.setTimeout(discoverBrowser,1500);
            }
        }
        function reveal() {
            if(diffTarget && matches[index]){
                const target=diffTarget,match=matches[index],navigation=diffNavigation;
                if(!navigation)return;
                const current=()=>diffNavigation===navigation && diffTarget===target && matches[index]===match && !bar.hidden;
                target.reveal(match,current).then(()=>{if(current())paint();}).catch(error=>{if(current()){diffState=error.message;paint();}});return;
            }
            if(fileView && matches[index]){
                fileView.dispatch({effects:view.WorkspaceLibraries.EditorView.scrollIntoView(matches[index].from,{y:'center'})});return;
            }
            const match=matches[index],container=getContainer();if(!match || !container)return;
            for(let node=match.element.parentElement;node && node!==container;node=node.parentElement)if(node.tagName==='DETAILS')node.open=true;
            const rect=match.range.getBoundingClientRect(),box=container.getBoundingClientRect();
            if(rect.height || rect.width)container.scrollBy({top:rect.top-box.top-box.height/2+rect.height/2,behavior:'instant'});
        }
        function refresh(scroll=false) {
            if(bar.hidden || disposed)return;
            if(getConversation()?.id!==conversationId) {sync();return;}
            const target=getFileTarget(),diff=getDiffTarget();
            scopes.hidden=!target && !diff && !browserTarget;fileScope.hidden=!target;diffScope.hidden=!diff;browserScope.hidden=!browserTarget;fileScope.title=target?.title || fileScope.getAttribute('aria-label');
            if(domain==='file' && !target || domain==='diff' && !diff)domain='conversation';
            const inFile=domain==='file',nextView=inFile?target.view:null;
            const inDiff=domain==='diff';
            chatScope.setAttribute('aria-pressed',String(domain==='conversation'));fileScope.setAttribute('aria-pressed',String(inFile));diffScope.setAttribute('aria-pressed',String(inDiff));
            const inBrowser=domain==='browser';browserScope.setAttribute('aria-pressed',String(inBrowser));
            input.placeholder=inFile?local('在文件中查找…','Find in file…'):inDiff?local('搜索差异…','Search diff…'):inBrowser?local('在页面中查找…','Find in page…'):local('搜索聊天…','Search chat…');
            input.setAttribute('aria-label',inFile?local('在文件中查找','Find in file'):inDiff?local('在差异中查找','Find in diff'):inBrowser?local('在页面中查找','Find in page'):local('在聊天中查找','Find in chat'));
            if(fileView!==nextView){clearFile();fileView=nextView;index=0;}
            if(inBrowser && browserTarget){
                diffTarget=null;diffState=null;diffQuery=null;matches=[];total=0;index=-1;
                if(!browserSearch){
                    browserSearch=parkedSearch || {target:browserTarget,document:'',query:null,active:0,total:0,message:searching,request:0};
                    parkedSearch=null;
                    probeBrowser(browserSearch);
                }else if(browserSearch.document && input.value!==browserSearch.query)searchBrowser('query');
                paint();return;
            }
            if(browserSearch){endBrowserSearch(browserSearch);browserSearch=null;}
            if(inDiff){
                if(scroll)diffNavigation={};
                const query=input.value.trim();
                const rows=diff.patch.querySelector('.pw-virtual-diff'),split=diff.patch.classList.contains('is-split');
                const layoutChanged=rows!==diffRows || split!==diffSplit;diffRows=rows;diffSplit=split;
                if(diffTarget?.source===diff.source && diffQuery===query){paint();if(layoutChanged)reveal();return;}
                diffTarget=diff;diffQuery=query;diffState=query?searching:null;matches=[];total=0;index=-1;paint();
                if(!query)return;
                const current=()=>!bar.hidden && diffTarget===diff && getDiffTarget()?.source===diff.source;
                const pattern=literalPattern(query);
                diff.search(pattern,current).then(result=>{
                    if(!current())return;
                    ({matches,total}=result);diffState=null;index=matches.length?0:-1;paint();if(scroll)reveal();
                }).catch(error=>{if(current()){diffState=error.message;paint();}});
                return;
            }
            diffTarget=null;diffQuery=null;diffState=null;
            if(fileView){
                matches=[];total=0;
                fileDoc=fileView.state.doc;
                const query=input.value.trim();
                if(query){
                    const pattern=literalPattern(query);
                    for(const match of fileDoc.toString().matchAll(pattern)){
                        total++;
                        if(matches.length<250)matches.push({from:match.index,to:match.index+match[0].length});
                    }
                }
            }else{
                const elements=getContainer()?.querySelectorAll('.bubble-text, .la-recovered-text, .la-commentary, .la-timeline-plan') || [];
                ({matches,total}=collectMatches(elements,input.value,doc,250));
            }
            index=matches.length?Math.max(0,Math.min(index,matches.length-1)):-1;paint();if(scroll)reveal();
        }
        function clearFile() {
            if(fileView?.dom.isConnected && fileDecoration && fileView.state.field(fileDecoration,false)!==undefined){
                fileView.dispatch({effects:fileEffect.of(view.WorkspaceLibraries.Decoration.none)});
            }
            fileView=null;fileDoc=null;
        }
        function choose(value,cycle=false){
            if(cycle && domain==='browser' && value!==domain){parkedSearch=browserSearch;browserSearch=null;}
            domain=value;index=0;refresh(true);input.focus();if(cycle)input.select();
        }
        function schedule() {if(timer!==null)view.clearTimeout(timer);timer=view.setTimeout(()=>{timer=null;refresh();},120);}
        function diffLayoutChanged(event){
            if(event.target===diffTarget?.patch && matches[index]){
                diffRows=event.target.querySelector('.pw-virtual-diff');
                reveal();
            }
        }
        function reviewFileClicked(event){
            if(!event.isTrusted || !diffTarget || !input.value)return;
            const button=event.target.closest?.('.pw-git-row > button:first-of-type');
            if(button?.closest('.pw-git-list')?.parentElement===diffTarget.patch.parentElement)diffNavigation=null;
        }
        function move(delta) {
            if(domain==='browser'){if(browserSearch?.total)searchBrowser(delta<0?'previous':'next');return;}
            if(fileView && (getFileTarget()?.view!==fileView || fileView.state.doc!==fileDoc)){refresh(true);return;}
            if(!matches.length)return;
            if(diffTarget)diffNavigation={};
            index=(index+delta+matches.length)%matches.length;paint();reveal();
        }
        function close(focus=true) {
            const editor=fileView;
            const focusPage=focus && domain==='browser' && Boolean(browserSearch?.document);
            input.value='';
            diffTarget=null;diffQuery=null;diffState=null;
            endBrowserSearch(browserSearch,focusPage);endBrowserSearch(parkedSearch);
            browserSearch=parkedSearch=browserTarget=null;browserCheck++;
            if(browserTimer!==null)view.clearTimeout(browserTimer);browserTimer=null;
            bar.hidden=true;observer?.disconnect();observer=null;if(timer!==null)view.clearTimeout(timer);timer=null;matches=[];index=-1;clearHighlights();clearFile();domain='conversation';
            if(focus && editor?.dom.isConnected)editor.focus();
            else if(focus && !focusPage && returnFocus?.isConnected!==false)returnFocus?.focus?.({preventScroll:true});
            returnFocus=null;
        }
        function sync() {
            const nextId=getConversation()?.id;
            if(nextId!==conversationId) {close(false);input.value='';conversationId=nextId;}
            else if(!bar.hidden)schedule();
        }
        function open(fileTarget) {
            if(disposed)return false;sync();const container=getContainer();if(!container || !getConversation()?.id || !container.getClientRects().length)return false;
            if(fileTarget)domain='file';
            const active=doc.activeElement;
            let selected;
            if(fileTarget){
                const {from,to}=fileTarget.view.state.selection.main;selected=fileTarget.view.state.sliceDoc(from,to);
            }else if(active!==input) {
                if(active?.tagName==='INPUT' || active?.tagName==='TEXTAREA') {
                    if(active.type!=='password' && active.selectionStart!=null && active.selectionEnd!=null)
                        selected=active.value.slice(active.selectionStart,active.selectionEnd);
                }else selected=view.getSelection?.()?.toString();
            }
            const trimmed=selected?.trim();
            const seed=trimmed && /[\r\n]/.test(trimmed)?'':trimmed;
            const changeQuery=Boolean(trimmed) && seed!==input.value;
            if(changeQuery) {input.value=seed;index=0;}
            if(bar.hidden) {
                returnFocus=doc.activeElement;bar.hidden=false;
                discoverBrowser();
                if(view.MutationObserver) {
                    observer=new view.MutationObserver(schedule);observer.observe(container,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['hidden']});
                    const panel=doc.querySelector?.('.project-workspace');
                    if(panel){
                        observer.observe(panel,{subtree:true,attributes:true,attributeFilter:['hidden','aria-selected','aria-labelledby']});
                        for(const patch of panel.querySelectorAll('.pw-diff'))observer.observe(patch,{subtree:true,childList:true});
                    }
                }
            }
            refresh(changeQuery);input.focus();input.select();return true;
        }
        function isFindKey(event){
            const matches=view.AgentSettings?.matchesShortcut;
            return matches?matches('find',event):!event.repeat && event.keyCode!==229 && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase()==='f';
        }
        function findFromFile(event){
            if(event.defaultPrevented || event.isComposing || event.keyCode===229 || !event.target?.closest?.('#pw-file-editor') || !isFindKey(event))return;
            const target=getFileTarget();
            if(target?.view.dom.contains(event.target) && open(target)){event.preventDefault();event.stopPropagation();}
        }
        function keyboard(event) {
            if(event.defaultPrevented)return;
            if(event.isComposing || event.keyCode===229) {
                if(event.target===input && (event.key==='Enter' || event.key==='Escape'))event.stopPropagation();
                return;
            }
            if(isFindKey(event)) {
                if(event.target===input && !bar.hidden && !scopes.hidden){
                    const available=['conversation',...(getDiffTarget()?['diff']:[]),...(getFileTarget()?['file']:[]),...(browserTarget?['browser']:[])];
                    choose(available[(available.indexOf(domain)+1)%available.length],true);event.preventDefault();event.stopPropagation();return;
                }
                if(event.target?.closest?.('dialog[open], .pw-editor, .xterm'))return;
                const diff=getDiffTarget();
                if(diff?.patch.contains(event.target))domain='diff';
                if(open()) {event.preventDefault();event.stopPropagation();}return;
            }
            if(bar.hidden)return;
            if(event.key==='Escape') {event.preventDefault();event.stopPropagation();close();}
            else if(event.key==='F3' || domain==='browser' && (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase()==='g' || event.target===input && ['Enter','ArrowUp','ArrowDown'].includes(event.key)) {
                event.preventDefault();event.stopPropagation();move(event.shiftKey || event.key==='ArrowUp'?-1:1);
            }
        }
        function pagehide(event) {if(!event.persisted)dispose();}
        function dispose() {if(disposed)return;close(false);disposed=true;doc.removeEventListener('keydown',findFromFile,true);doc.removeEventListener('keydown',keyboard);doc.removeEventListener('workbench-diff-layout',diffLayoutChanged);doc.removeEventListener('click',reviewFileClicked,true);view.removeEventListener?.('pagehide',pagehide);view.removeEventListener?.('studio-lang-change',syncLanguage);bar.remove();}
        syncLanguage();view.addEventListener?.('studio-lang-change',syncLanguage);
        input.addEventListener('focus',()=>{if(domain==='browser')input.select();});
        input.addEventListener('input',()=>{index=0;refresh(true);});doc.addEventListener('keydown',findFromFile,true);doc.addEventListener('keydown',keyboard);doc.addEventListener('workbench-diff-layout',diffLayoutChanged);doc.addEventListener('click',reviewFileClicked,true);view.addEventListener?.('pagehide',pagehide);
        return {open,close,sync,dispose};
    }
    const api={create,textIndex,findRanges};if(typeof module!=='undefined' && module.exports)module.exports=api;else root.ChatThreadFind=api;
})(typeof window!=='undefined'?window:globalThis);
