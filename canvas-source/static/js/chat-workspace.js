(function(root) {
    'use strict';
    function normalizeBrief(value) {
        return {revision:Number.isInteger(value?.revision) ? value.revision : 0,text:String(value?.text || ''),
            excluded_attachment_urls:[...new Set((value?.excluded_attachment_urls || []).filter(url=>typeof url === 'string' && url))]};
    }
    function collectAttachments(conversation) {
        const result=[], seen=new Set();
        for(const message of conversation?.messages || []) {
            if(message.role !== 'user') continue;
            for(const attachment of message.attachments?.length ? message.attachments : message.skill_context_references || []) {
                if(typeof attachment.url !== 'string' || !attachment.url || seen.has(attachment.url)) continue;
                seen.add(attachment.url);result.push({...attachment,name:attachment.name || attachment.url.split('/').pop() || '附件'});
            }
        }
        return result;
    }
    function sourceMap(message) {
        return new Map((message?.sources || []).filter(source=>typeof source.id === 'string' && source.id).map(source=>[source.id,source]));
    }
    function mapAssistantLinks(content, map) {
        // Link destinations are never inferred from code examples.
        let fence='';
        return String(content || '').split('\n').map(line=>{
            const marker=line.match(/^\s*(```+|~~~+)/);
            if(marker) { if(!fence) fence=marker[1]; else if(marker[1].startsWith(fence)) fence=''; return line; }
            if(fence || /^(?: {4}|\t)/.test(line)) return line;
            return line.replace(/(`+)[^\n]*?\1|\[([^\]\n]+)\]\((<[^>\n]+>|(?:[^()\n]|\([^()\n]*\))+)\)/g,(whole,code,label,destination)=>code ? whole : map(whole,label,destination.trim().replace(/^<(.*)>$/,'$1')));
        }).join('\n');
    }
    function fileReference(href) {
        let path=String(href || '').trim();
        try {path=decodeURIComponent(path);} catch(_) {return null;}
        path=path.replace(/\\/g,'/').replace(/^\/([a-z]:\/)/i,'$1');
        const location=path.match(/(?:#L([1-9]\d*)(?:C([1-9]\d*))?|:([1-9]\d*)(?::([1-9]\d*))?)$/);
        const line=location ? Number(location[1] || location[3]) : null, column=location ? Number(location[2] || location[4] || 1) : null;
        if(location)path=path.slice(0,location.index);
        if(!path || /[\u0000-\u001f?#<>"|]/.test(path) || path.startsWith('//') || /:/.test(path.replace(/^[a-z]:/i,'')) ||
            path.split('/').some(part=>part==='..' || part.toLowerCase()==='.git') || (line!==null && (!Number.isSafeInteger(line) || !Number.isSafeInteger(column)))) return null;
        path=path.replace(/(^|\/)\.\//g,'$1');
        return {href,path,line,column};
    }
    function fileReferences(content) {
        const found=new Map();
        mapAssistantLinks(content,(whole,label,href)=>{const reference=fileReference(href);if(reference)found.set(href,reference);return whole;});
        return [...found.values()];
    }
    function artifactLinks(message, artifacts=message.local_artifacts || [],basePath='') {
        const taskId=message.fork_origin?.task_id || message.local_agent_task_id;
        if(!taskId)return [];
        return fileReferences(message.content).flatMap(reference=>{
            const base=fileReference(encodeURIComponent(basePath))?.path;
            const path=base && !/^(?:[a-z]:\/|\/)/i.test(reference.path) ? base.replace(/\/$/,'')+'/'+reference.path : reference.path;
            const artifact=artifacts.find(item=>{
                const known=fileReference(encodeURIComponent(item.path || ''));
                return item.id && item.can_download!==false && known && (/^[a-z]:\//i.test(known.path) ? known.path.toLowerCase()===path.toLowerCase() : known.path===path);
            });
            return artifact ? [{...reference,kind:'artifact',taskId,artifactId:artifact.id}] : [];
        });
    }
    function renderAssistant(target, message, renderMarkdown, onSource, {fileLinks=[],onFile,onFollowup}={}) {
        target.className='bubble-text chat-markdown';
        if(onFollowup && root.ChatInlineFollowup?.render(target,message.content,(block,text)=>renderAssistant(block,{...message,content:text},renderMarkdown,onSource,{fileLinks,onFile}),onFollowup))return;
        const sources=new Map([...sourceMap(message)].filter(([,source])=>source.included === true)), aliases=new Map();
        const content=mapAssistantLinks(message.content,(whole,label,href)=>{
            if(/^https?:\/\//i.test(href))return `[${label}](${href.replace(/[ ()]/g,value=>({' ':'%20','(':'%28',')':'%29'}[value]))})`;
            if(href.startsWith('source:') && sources.has(href.slice(7)))return `[${label}](${href})`;
            const file=fileLinks.find(item=>item.href===href);
            if(!file)return label;
            const alias='result:'+aliases.size;aliases.set(alias,file);return `[${label}](${alias})`;
        });
        target.className='bubble-text chat-markdown';
        renderMarkdown(target,content,{files:[...[...sources.keys()].map(id=>({path:'source:'+id})),...[...aliases].map(([path,file])=>({path,copyReference:file.href}))],
            onFile:path=>aliases.has(path) ? onFile?.(aliases.get(path)) : onSource?.(path.slice(7))});
    }
    function createStreamPainter({render,isVisible,isAtBottom,follow,schedule=fn=>setTimeout(fn,120),unschedule=clearTimeout}) {
        let timer=null, latest='', pending=false;
        function flush() {
            if(timer !== null) unschedule(timer);timer=null;
            if(!pending) return;pending=false;
            if(!isVisible()) return;
            const shouldFollow=isAtBottom();render(latest);if(shouldFollow) follow();
        }
        return {
            push(value) { latest=value;pending=true;if(timer === null) timer=schedule(flush); },flush,
            cancel() { if(timer !== null) unschedule(timer);timer=null;pending=false; }
        };
    }
    async function responseError(response, fallback) {
        let detail='';try { detail=(await response.json()).detail; } catch(_) {}
        return new Error(typeof detail === 'string' && detail ? detail : fallback);
    }
    function createBriefDraft(conversation, {fetch,headers}) {
        const id=conversation.id;
        let value=normalizeBrief(conversation.brief), baseline=JSON.stringify(value), saving=false, conflict=false, restoredDirty=false;
        const draft={
            get value() { return normalizeBrief(value); },get dirty() { return restoredDirty || JSON.stringify(value) !== baseline; },
            get saving() { return saving; },get conflict() { return conflict; },
            edit(text, excluded) { value={...value,text:String(text),excluded_attachment_urls:[...new Set(excluded)]}; },
            reload(brief) { value=normalizeBrief(brief);baseline=JSON.stringify(value);conflict=false;restoredDirty=false; },
            snapshot() {return {...normalizeBrief(value),dirty:draft.dirty,conflict};},
            restore(snapshot) {value=normalizeBrief(snapshot);baseline=JSON.stringify(value);restoredDirty=snapshot.dirty === true;conflict=snapshot.conflict === true;},
            async save() {
                if(saving) throw new Error('要求正在保存，请稍候。');
                saving=true;const sent=normalizeBrief(value);
                try {
                    const response=await fetch(`/api/conversations/${encodeURIComponent(id)}/brief`,{method:'PUT',headers:{...headers(),'Content-Type':'application/json'},body:JSON.stringify(sent)});
                    if(!response.ok) { conflict=response.status === 409;throw await responseError(response,conflict ? '另一页面已修改当前要求，请检查冲突。' : '要求保存失败，请重试。'); }
                    const data=await response.json(), saved=normalizeBrief(data.conversation.brief);
                    const editedDuringSave=JSON.stringify(value) !== JSON.stringify(sent);
                    value=editedDuringSave ? {...value,revision:saved.revision} : saved;
                    baseline=JSON.stringify(saved);conflict=false;restoredDirty=false;return data.conversation;
                } finally { saving=false; }
            }
        };
        return draft;
    }
    async function fetchSource(conversationId, message, sourceId, {fetch,headers}) {
        if(!conversationId || !sourceMap(message).has(sourceId)) throw new Error('此消息没有该来源记录。');
        const response=await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/sources/${encodeURIComponent(sourceId)}`,{headers:headers()});
        if(!response.ok) throw await responseError(response,'来源读取失败，请重试。');
        const data=await response.json();return data.source;
    }
    async function downloadMessage(conversationId, message, format, {fetch,headers,saveBlob}) {
        let blob;
        if(format === 'md') blob=new Blob([String(message.content || '')],{type:'text/markdown;charset=utf-8'});
        else if(format === 'docx') {
            if(!conversationId || !message.id) throw new Error('回复保存完成后才可下载 Word。');
            const response=await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(message.id)}/export?format=docx`,{headers:headers()});
            if(!response.ok) throw await responseError(response,'Word 下载失败，请重试。');
            blob=await response.blob();
        } else throw new Error('不支持此下载格式。');
        const name=String(message.id || '成稿').replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').slice(0,100);
        saveBlob(blob,`GPT-${name}.${format}`);
    }
    function create({button,getConversation,headers,fetch:request=root.fetch.bind(root),renderMarkdown,onSaved,notify,onChange=()=>{},isBusy=()=>false,isPreparing=()=>false,onSelectionAction,sideChatEnabled=true,getFindFile,getFindDiff,getFindBrowser,resolveFileLinks,waitForFileLinks,onFile,onFollowup,onDecorateUserRow,replyActions}) {
        const doc=button.ownerDocument, drafts=new Map(), editedIds=new Set();
        const replyLabels=sideChatEnabled ? root.ChatResponseActions : null;
        const replyText=key=>replyLabels?.text(key) || key;
        const threadFind=root.ChatThreadFind?.create({document:doc,getConversation,getFileTarget:getFindFile,getDiffTarget:getFindDiff,getBrowserTarget:getFindBrowser});
        let briefId='', briefDraft=null, reloadingDraft=null, sourceRequest=0;
        const make=(tag,className,text)=>{const node=doc.createElement(tag);if(className) node.className=className;if(text !== undefined) node.textContent=text;return node;};
        function action(text, handler) { const node=make('button','chat-workspace-button',text);node.type='button';node.addEventListener('click',handler);return node; }
        const selectionMessages=new WeakMap(), messageRenders=new WeakMap();let selectionMenu=null, selectedPassage=null, selecting=false;
        function hideSelectionMenu() {
            if(selectionMenu) {selectionMenu.hidePopover?.();selectionMenu.hidden=true;}
            selectedPassage=null;
        }
        function selectionSource(node) {
            for(let current=node;current;current=current.parentElement) if(selectionMessages.has(current)) return current;
            return null;
        }
        function readSelection() {
            const selection=doc.getSelection?.(),conversation=getConversation();
            if(!onSelectionAction || !selection || selection.isCollapsed || selection.rangeCount!==1 || conversation?.archived || !conversation?.id) return null;
            const range=selection.getRangeAt(0),target=selectionSource(range.startContainer),text=String(selection).trim();
            if(!target || target.isConnected===false || target!==selectionSource(range.endContainer) || !text) return null;
            const record=selectionMessages.get(target);if(record.conversationId!==conversation.id) return null;
            const rect=range.getBoundingClientRect();if(!rect.width && !rect.height) return null;
            let offsets={};
            if(range.cloneRange) {
                const prefix=range.cloneRange();prefix.selectNodeContents(target);prefix.setEnd(range.startContainer,range.startOffset);
                const leading=String(selection).length-String(selection).trimStart().length;
                const rangeStart=prefix.toString().length,startOffset=rangeStart+leading;
                offsets={startOffset,endOffset:startOffset+text.length,rangeStart,rangeText:range.toString()};
            }
            return {...record,text,target,rect,taskId:target.closest?.('.bubble-row.assistant')?.dataset.localAgentTaskId,...offsets};
        }
        function restoreRenderedSelection(passage,target) {
            if(selectedPassage!==passage || !target.isConnected || getConversation()?.id!==passage.conversationId || getConversation()?.archived)return;
            const walker=doc.createTreeWalker(target,4),range=doc.createRange();
            const end=passage.rangeStart+passage.rangeText.length;
            let offset=0,started=false;
            for(let node=walker.nextNode();node;node=walker.nextNode()){
                const next=offset+node.length;
                if(!started && next>passage.rangeStart){range.setStart(node,passage.rangeStart-offset);started=true;}
                if(started && next>=end){
                    range.setEnd(node,end-offset);
                    if(range.toString()!==passage.rangeText)break;
                    const selection=doc.getSelection();selection.removeAllRanges();selection.addRange(range);
                    const restored=readSelection();
                    if(restored?.text===passage.text){selectedPassage=restored;showSelectionMenu();return;}
                    selection.removeAllRanges();break;
                }
                offset=next;
            }
            hideSelectionMenu();
        }
        function showSelectionMenu() {
            if(selectionMenu?.contains(doc.activeElement)) return;
            const passage=readSelection();if(!passage) {hideSelectionMenu();return;}
            if(!selectionMenu) {
                selectionMenu=make('div','chat-selection-menu');selectionMenu.setAttribute('role','toolbar');selectionMenu.setAttribute('aria-label','选中文字操作');selectionMenu.setAttribute('popover','manual');
                for(const [kind,label] of [['quote','添加到对话'],...(sideChatEnabled?[['side','在侧边聊天中提问']]:[['explain','更多详情']])]) selectionMenu.append(action(label,event=>{
                    const saved=selectedPassage,conversation=getConversation();
                    if(!saved || saved.target.isConnected===false || saved.conversationId!==conversation?.id || conversation.archived) {hideSelectionMenu();return;}
                    if(isPreparing()) {notify('正在保存工作，请稍候再添加引用。');return;}
                    hideSelectionMenu();
                    onSelectionAction({kind,text:saved.text,conversationId:saved.conversationId,messageId:saved.messageId,
                        ...(kind==='side'?{sourceTaskId:saved.taskId,forceNew:Boolean(/Mac|iPhone|iPad|iPod/.test(root.navigator?.platform || '')?event?.metaKey:event?.ctrlKey)}:{}),
                        ...(Number.isInteger(saved.startOffset)?{startOffset:saved.startOffset,endOffset:saved.endOffset}:{}),
                        ...(saved.target.getBoundingClientRect?{anchor:{getBoundingClientRect:()=>saved.rect}}:{})});
                }));
                selectionMenu.addEventListener('mousedown',event=>event.preventDefault());
                selectionMenu.addEventListener('keydown',event=>{
                    const items=[...selectionMenu.children],index=items.indexOf(doc.activeElement);
                    if(event.key==='Escape') {const target=selectedPassage?.target;event.preventDefault();hideSelectionMenu();target?.focus({preventScroll:true});}
                    else if(['ArrowRight','ArrowLeft','Home','End'].includes(event.key)) {event.preventDefault();items[event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowRight'?1:-1)+items.length)%items.length].focus();}
                });
                doc.body.append(selectionMenu);
            }
            selectedPassage=passage;selectionMenu.hidden=false;selectionMenu.showPopover?.();
            const box=selectionMenu.getBoundingClientRect(),view=doc.defaultView || root,width=view.innerWidth || doc.documentElement.clientWidth,height=view.innerHeight || doc.documentElement.clientHeight;
            const above=passage.rect.top-box.height-8;
            const zoom=sideChatEnabled && selectionMenu.currentCSSZoom || 1;
            selectionMenu.style.left=Math.max(8,Math.min(width-box.width-8,(passage.rect.left+passage.rect.right-box.width)/2))/zoom+'px';
            selectionMenu.style.top=Math.max(8,Math.min(height-box.height-8,above>=8?above:passage.rect.bottom+8))/zoom+'px';
        }
        if(onSelectionAction && doc.addEventListener) {
            const insideReplyAction=event=>selectedPassage && event.target?.closest?.('.chat-workspace-actions,.chat-reply-menu');
            doc.addEventListener('mousedown',event=>{if(insideReplyAction(event))event.preventDefault();});
            doc.addEventListener('pointerdown',event=>{if(selectionMenu?.contains(event.target) || insideReplyAction(event)) return;selecting=true;hideSelectionMenu();});
            doc.addEventListener('pointerup',event=>{selecting=false;if(!selectionMenu?.contains(event.target) && !insideReplyAction(event))showSelectionMenu();});
            doc.addEventListener('selectionchange',()=>{if(!selecting && !selectionMenu?.contains(doc.activeElement)) {if(!readSelection()) hideSelectionMenu();}});
            doc.addEventListener('keyup',event=>{if(event.key==='Shift' || (event.shiftKey && event.key.startsWith('Arrow'))) showSelectionMenu();});
            doc.addEventListener('keydown',event=>{
                if(!selectionMenu || selectionMenu.hidden) return;
                if(event.key==='Escape') hideSelectionMenu();
                else if(event.key==='Tab' && !event.shiftKey && !selectionMenu.contains(doc.activeElement)) {event.preventDefault();selectionMenu.children[0].focus();}
            });
            doc.addEventListener('scroll',event=>{if(!selectionMenu?.contains(event.target)) hideSelectionMenu();},true);
            (doc.defaultView || root).addEventListener?.('resize',hideSelectionMenu);
        }
        function dialog(title, name) {
            const node=make('dialog','chat-workspace-dialog');node.id=name;
            const heading=make('h2','',title);heading.id=name+'-title';node.setAttribute('aria-labelledby',heading.id);
            const head=make('div','chat-workspace-head'), close=action('关闭',()=>node.close());head.append(heading,close);
            const body=make('div','chat-workspace-body'), foot=make('div','chat-workspace-foot');node.append(head,body,foot);doc.body.append(node);
            return {node,body,foot,heading};
        }
        const brief=dialog('当前要求与资料','chatBriefDialog');
        const guide=make('p','chat-workspace-hint','仅用于当前对话。写下你的目标、取舍和最终交付要求；只有点击保存才会影响之后的回复，不会自动记录模型建议。');
        const label=make('label','chat-workspace-label','当前要求');label.htmlFor='chatBriefText';
        const editor=make('textarea','chat-workspace-editor');editor.id='chatBriefText';editor.rows=8;editor.placeholder='例如：保留文档中的五项事实；按我的最新取舍重写；区分事实与建议，最后输出完整方案。';
        const attachmentTitle=make('h3','','本轮可用资料'), attachmentGuide=make('p','chat-workspace-hint','取消勾选即可停用该附件；历史消息和原文件不会删除。'), attachments=make('div','chat-workspace-attachments');
        const status=make('p','chat-workspace-status');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
        brief.body.append(guide,label,editor,attachmentTitle,attachmentGuide,attachments,status);
        const reload=action('放弃本地编辑，载入最新要求',async()=>{
            const id=briefId, draft=briefDraft;if(!id || !draft || draft.saving || reloadingDraft === draft) return;
            if(isPreparing()) {status.textContent='正在为升级保存工作，请稍候。';return;}
            const before=JSON.stringify(draft.value);reloadingDraft=draft;
            reload.disabled=true;save.disabled=true;status.textContent='正在读取最新要求…';
            try {
                const response=await request(`/api/conversations/${encodeURIComponent(id)}`,{headers:headers()});
                if(!response.ok) throw await responseError(response,'无法读取最新要求。');
                const data=await response.json();
                if(briefId !== id || briefDraft !== draft) return;
                if(JSON.stringify(draft.value) !== before) {status.textContent='读取期间又有新编辑，已保留本地内容；未覆盖为服务器版本。';return;}
                draft.reload(data.conversation.brief);editedIds.add(id);onSaved?.(data.conversation);onChange();paintBrief(data.conversation);status.textContent='已载入最新要求。';
            } catch(error) { if(briefId === id) status.textContent=error.message; }
            finally { if(reloadingDraft === draft) reloadingDraft=null;if(briefDraft === draft) {reload.disabled=false;save.disabled=draft.saving || !draft.dirty;} }
        });reload.hidden=true;
        const save=action('保存要求',async()=>{
            const id=briefId,draft=briefDraft;if(!draft || draft.saving || reloadingDraft === draft || !draft.dirty) return;
            if(isPreparing()) {status.textContent='正在为升级保存工作，请稍候。';return;}
            if(isBusy()) {status.textContent='当前回复生成中，请等完成后再保存要求。';return;}
            save.disabled=true;status.textContent='正在保存…';
            try {
                const conversation=await draft.save();onSaved?.(conversation);onChange();
                if(briefId !== id || briefDraft !== draft) return;
                status.textContent=draft.dirty ? '已保存；保存期间新增的编辑尚未保存。' : '已保存，将用于之后的回复。';reload.hidden=true;syncConversation();
            } catch(error) {onChange();if(briefId === id && briefDraft === draft) {status.textContent=error.message+(draft.conflict ? ' 本页编辑已保留，可先复制，再载入最新要求后合并。' : '');reload.hidden=!draft.conflict;} }
            finally { if(briefId === id && briefDraft === draft) save.disabled=!draft.dirty; }
        });
        brief.foot.append(reload,save);
        function captureBrief() {
            if(!briefDraft) return;
            const excluded=new Set(briefDraft.value.excluded_attachment_urls);
            for(const input of attachments.querySelectorAll('input')) {if(input.checked) excluded.delete(input.value);else excluded.add(input.value);}
            briefDraft.edit(editor.value,[...excluded]);editedIds.add(briefId);save.disabled=briefDraft.saving || reloadingDraft === briefDraft || !briefDraft.dirty;
            onChange();
            if(!briefDraft.conflict) status.textContent=briefDraft.dirty ? '有未保存的修改。' : '';
        }
        editor.addEventListener('input',captureBrief);
        attachments.addEventListener('change',captureBrief);
        function paintBrief(conversation) {
            const value=briefDraft.value;editor.value=value.text;attachments.replaceChildren();
            const items=collectAttachments(conversation), excluded=new Set(value.excluded_attachment_urls);
            if(!items.length) attachments.append(make('p','chat-workspace-hint','当前对话还没有已发送的附件。'));
            for(const ref of items) {
                const row=make('label','chat-workspace-attachment'), check=make('input');check.type='checkbox';check.value=ref.url;check.checked=!excluded.has(ref.url);
                row.append(check,make('span','',ref.name));attachments.append(row);
            }
            save.disabled=briefDraft.saving || reloadingDraft === briefDraft || !briefDraft.dirty;reload.disabled=reloadingDraft === briefDraft;reload.hidden=!briefDraft.conflict;
            status.textContent=briefDraft.conflict ? '另一页面已修改要求，本页编辑已保留。请先复制本地编辑，再载入最新要求后合并。' : briefDraft.dirty ? '有未保存的修改。' : `已保存的要求版本：${value.revision}`;
        }
        function openBrief() {
            const conversation=getConversation();
            if(!conversation?.id) {notify('请先新建对话，再设置当前要求。');return;}
            briefId=conversation.id;briefDraft=drafts.get(briefId);
            if(!briefDraft || (!briefDraft.dirty && !briefDraft.saving)) {briefDraft=createBriefDraft(conversation,{fetch:request,headers});drafts.set(briefId,briefDraft);}
            paintBrief(conversation);if(!brief.node.open) brief.node.showModal();editor.focus();
        }
        button.addEventListener('click',openBrief);
        const source=dialog('来源原文','chatSourceDialog');
        const sourceNote=make('p','chat-workspace-hint'), sourceText=make('pre','chat-workspace-source-text');source.body.append(sourceNote,sourceText);
        source.node.addEventListener('close',()=>sourceRequest++);
        async function openSource(conversationId,message,id) {
            const record=sourceMap(message).get(id);if(!record) return;
            const sequence=++sourceRequest;source.heading.textContent=record.name || record.label || '来源原文';
            sourceNote.textContent=record.included === true ? '本轮已读取原文。以下为保存的来源内容。' : '本轮仅使用概览或摘要，不能视为已完整读取原文。以下可查看保存的来源内容。';
            sourceText.textContent='正在读取原文…';if(!source.node.open) source.node.showModal();
            try {const data=await fetchSource(conversationId,message,id,{fetch:request,headers});if(sequence === sourceRequest) sourceText.textContent=String(data.text || '（来源没有可显示的文字）');}
            catch(error) {if(sequence === sourceRequest) sourceText.textContent=error.message;}
        }
        function copyAction(label,handler) {
            let resetTimer;
            const setLabel=key=>{
                if(replyLabels)replyLabels.bind(node,key,'action');
                else {node.title=key;node.setAttribute('aria-label',key);}
            };
            const node=action('',async()=>{
                if(node.disabled) return;node.disabled=true;
                try {
                    if(await handler()===true) {
                        node.dataset.copied='true';setLabel('已复制');path.setAttribute('d','m5 12 4 4L19 6');
                        if(sideChatEnabled){clearTimeout(resetTimer);resetTimer=setTimeout(reset,2000);}
                    }
                }
                finally {node.disabled=false;}
            });node.className+=' chat-workspace-icon-button';setLabel(label);
            const svg=doc.createElementNS('http://www.w3.org/2000/svg','svg');
            for(const [key,value] of Object.entries({viewBox:'0 0 24 24',width:'16',height:'16',fill:'none',stroke:'currentColor','stroke-width':'1.6','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true',focusable:'false'})) svg.setAttribute(key,value);
            const path=doc.createElementNS('http://www.w3.org/2000/svg','path');
            const copyPath='M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2ZM4 16H3a2 2 0 0 1-2-2V3a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v1';path.setAttribute('d',copyPath);
            const reset=()=>{delete node.dataset.copied;setLabel(label);path.setAttribute('d',copyPath);};
            if(!sideChatEnabled){node.addEventListener('mouseleave',reset);node.addEventListener('blur',reset);}
            svg.append(path);node.append(svg);return node;
        }
        function appendTime(parent,createdAt) {
            if(!createdAt)return;
            const date=new Date(createdAt);
            if(!Number.isFinite(date.getTime()))return;
            const time=make('time');time.dateTime=date.toISOString();
            if(sideChatEnabled){
                const locale=root.StudioI18n?.lang?.()==='en'?'en-US':'zh-CN';
                const calendarDay=value=>Date.UTC(value.getFullYear(),value.getMonth(),value.getDate());
                const daysAgo=(calendarDay(new Date())-calendarDay(date))/86400000;
                const options={hour:'numeric',minute:'2-digit'};
                if(daysAgo>0 && daysAgo<7)options.weekday='long';
                else if(daysAgo!==0){options.month='short';options.day='numeric';}
                time.textContent=date.toLocaleString(locale,options);
                time.title=date.toLocaleString(locale,{dateStyle:'full',timeStyle:'long'});
            } else {
                time.textContent=date.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',hour12:false});
                time.title=date.toLocaleString();
            }
            parent.append(time);
        }
        async function copyReply(message,bubble) {
            const clipboard=root.navigator.clipboard,text=String(message.content || ''),body=bubble.querySelector?.('.chat-markdown');
            if(sideChatEnabled && body && root.ClipboardItem && clipboard?.write && root.ChatSelectionCopy) {
                const value=root.ChatSelectionCopy.contents(body);
                if(value?.htmlText) {
                    const item=new root.ClipboardItem({'text/plain':new Blob([text],{type:'text/plain'}),'text/html':new Blob([value.htmlText],{type:'text/html'})});
                    try {await clipboard.write([item]);return;} catch (_) {}
                }
            }
            await clipboard.writeText(text);
        }
        function actions(message,bubble,conversationId) {
            const controls=make('div','chat-workspace-actions');controls.setAttribute('role','group');
            if(replyLabels)replyLabels.bind(controls,'回复操作','aria');else controls.setAttribute('aria-label','回复操作');
            controls.setAttribute('data-markdown-copy','exclude');
            controls.append(copyAction('复制',async()=>{try {await copyReply(message,bubble);if(!sideChatEnabled)notify('已复制完整回复。');return true;}catch(_) {notify(replyText('复制失败，请选择回复文字后复制。'));}}));
            if(sideChatEnabled) {
                if(conversationId)replyActions?.append(controls,message,bubble,conversationId);
                appendTime(controls,message.created_at);
            }
            return controls;
        }
        function renderMessage(target,message,conversationId) {
            const ticket={},conversation=getConversation(),links=artifactLinks(message,message.local_artifacts,conversation?.local_project?.path);messageRenders.set(target,ticket);
            const open=link=>{if(getConversation()?.id===conversationId)Promise.resolve().then(()=>onFile?.(link)).catch(error=>notify(error.message));};
            const followup=onFollowup && message.id && message.role==='assistant' && !['pending','failed','interrupted'].includes(message.status) ? value=>{
                const current=getConversation();if(current?.id!==conversationId || current.archived || isPreparing())return;
                onFollowup({...value,conversationId,messageId:message.id});
            } : undefined;
            const paint=files=>{
                const passage=selectedPassage;
                renderAssistant(target,message,renderMarkdown,id=>openSource(conversationId,message,id),{fileLinks:files,onFile:open,onFollowup:followup});
                if(passage?.rangeText && passage.conversationId===conversationId && (passage.target===target ||
                    passage.target.isConnected===false && (passage.messageId ? passage.messageId===message.id : passage.taskId && passage.taskId===message.local_agent_task_id))){
                    queueMicrotask(()=>restoreRenderedSelection(passage,target));
                }
            };
            paint(links);
            if(resolveFileLinks && message.id && message.local_agent_task_id && conversation?.id===conversationId) {
                const references=fileReferences(message.content).filter(ref=>ref.line!==null || !links.some(link=>link.href===ref.href));
                const current=()=>target.isConnected!==false && messageRenders.get(target)===ticket && getConversation()?.id===conversationId;
                if(references.length) {
                    const ready=waitForFileLinks ? Promise.resolve().then(()=>current() && waitForFileLinks()) : Promise.resolve();
                    ready.then(()=>current() ? resolveFileLinks(references,conversation) : []).then(files=>{
                        if(files?.length && current())paint([...files,...links]);
                    }).catch(()=>{});
                }
            }
            if(message.role!=='user' && message.type!=='image' && message.content) {selectionMessages.set(target,{conversationId,messageId:message.id || null});target.tabIndex=-1;}
        }
        function decorateUserRow(row,message) {
            if(message.role !== 'user') return;
            const meta=make('div','chat-user-meta');
            meta.setAttribute('data-markdown-copy','exclude');appendTime(meta,message.created_at);
            if(message.content) meta.append(copyAction('复制消息',async()=>{
                try {await root.navigator.clipboard.writeText(String(message.content));notify(replyText('已复制消息。'));return true;}
                catch(_) {notify(replyText('复制失败，请选择消息文字后复制。'));}
            }));
            onDecorateUserRow?.({row,meta,message,conversationId:getConversation()?.id});
            if(meta.children.length) row.append(meta);
        }
        function decorateMessage(bubble,message,conversationId) {
            if(message.role !== 'assistant' || message.type === 'image' || !message.id || !message.content || ['failed','pending','interrupted'].includes(message.status)) return;
            if(Number.isInteger(message.brief_revision) && message.brief_revision < normalizeBrief(getConversation()?.brief).revision) bubble.append(make('p','chat-workspace-hint','此回复基于旧版要求，可按最新要求重新提问。'));
            const sources=sourceMap(message);
            if(sources.size) {
                const list=make('div','chat-workspace-sources');list.setAttribute('aria-label','此回复的来源');
                for(const [id,record] of sources) list.append(action(`${record.label || '来源'} · ${record.name || id}${record.included === true ? '' : '（仅概览/摘要）'}`,()=>openSource(conversationId,message,id)));
                bubble.append(list);
            }
            bubble.append(actions(message,bubble,conversationId));
        }
        function syncConversation() {
            threadFind?.sync();
            replyActions?.refresh();
            const conversation=getConversation(), value=normalizeBrief(conversation?.brief);
            if(selectedPassage && (selectedPassage.conversationId!==conversation?.id || conversation?.archived || selectedPassage.target.isConnected===false)) hideSelectionMenu();
            button.setAttribute('aria-label',`当前要求，版本 ${value.revision}`);
            button.dataset.active=value.text || value.excluded_attachment_urls.length ? 'true' : 'false';
            if(brief.node.open && briefId !== conversation?.id) brief.node.close();
        }
        function isAtBottom() {const box=doc.getElementById('messages');return !box || box.scrollHeight-box.clientHeight-box.scrollTop < 80;}
        function exportDrafts() {return Object.fromEntries([...drafts].map(([id,draft])=>[id,draft.snapshot()]));}
        function restoreDrafts(values) {
            if(!values || typeof values !== 'object' || Array.isArray(values)) return;
            for(const [id,snapshot] of Object.entries(values)) {
                if(!id || !snapshot || typeof snapshot !== 'object' || editedIds.has(id) || drafts.get(id)?.dirty || drafts.get(id)?.saving) continue;
                const draft=createBriefDraft({id,brief:snapshot},{fetch:request,headers});draft.restore(snapshot);drafts.set(id,draft);
                if(brief.node.open && briefId === id) {briefDraft=draft;paintBrief(getConversation());}
            }
        }
        return {openBrief,openSource,syncConversation,renderMessage,decorateMessage,decorateUserRow,isAtBottom,exportDrafts,restoreDrafts,
            findInConversation:()=>threadFind?.open() || false,closeFind:()=>threadFind?.close(),
            isBusy:()=>Boolean(reloadingDraft) || [...drafts.values()].some(draft=>draft.saving),
            streamPainter(target,isVisible,follow) {return createStreamPainter({render:value=>renderMessage(target,{content:value},getConversation()?.id),isVisible,isAtBottom,follow});}
        };
    }
    const api={normalizeBrief,collectAttachments,fileReference,fileReferences,artifactLinks,renderAssistant,createStreamPainter,createBriefDraft,fetchSource,downloadMessage,create};
    if(typeof module !== 'undefined' && module.exports) module.exports=api;else root.ChatWorkspace=api;
})(typeof window !== 'undefined' ? window : globalThis);
