(function(root) {
    'use strict';

    const VIEW_KEY = '890-chat-rail-folders-v1';
    const copyLabel=(zh,en)=>root.StudioI18n?.lang?.()==='en'?en:zh;
    const TASK_STATUS = new Map([
        ['queued',['排队中','clock-3']],['running',['正在运行','loader-circle']],['waiting_input',['等待输入','circle-help']],
        ['plan_ready',['计划待执行','clipboard-list']],['cancelling',['正在停止','loader-circle']],
        ['cancelled',['已停止','circle-pause']],['interrupted',['已中断','circle-pause']],['failed',['执行失败','circle-alert']]
    ]);
    // Installed 26.1103.7773: JnO7 spinner and h818 circle-info-light-16.
    const STATUS_PATHS = {
        working:[
            ['M18 12C18 8.68629 15.3137 6 12 6C8.68629 6 6 8.68629 6 12C6 15.3137 8.68629 18 12 18C15.3137 18 18 15.3137 18 12ZM20 12C20 16.4183 16.4183 20 12 20C7.58172 20 4 16.4183 4 12C4 7.58172 7.58172 4 12 4C16.4183 4 20 7.58172 20 12Z',{opacity:'.3'}],
            ['M12 4C16.4183 4 20 7.58172 20 12C20 16.4183 16.4183 20 12 20C7.58172 20 4 16.4183 4 12H6C6 15.3137 8.68629 18 12 18C15.3137 18 18 15.3137 18 12C18 8.68629 15.3137 6 12 6V4Z',{}]
        ],
        error:[
            ['M8 7.48633C8.28351 7.48633 8.51367 7.71649 8.51367 8V10.667C8.5135 10.9503 8.2834 11.1797 8 11.1797C7.7166 11.1797 7.4865 10.9503 7.48633 10.667V8C7.48633 7.71649 7.71649 7.48633 8 7.48633Z',{}],
            ['M8 4.90137C8.37814 4.9015 8.68544 5.20779 8.68555 5.58594C8.68528 5.96395 8.37804 6.27135 8 6.27148C7.62194 6.27138 7.31569 5.96396 7.31543 5.58594C7.31554 5.20778 7.62184 4.90147 8 4.90137Z',{}],
            ['M8 1.48633C11.5972 1.48633 14.5137 4.40279 14.5137 8C14.5137 11.5972 11.5972 14.5137 8 14.5137C4.40279 14.5137 1.48633 11.5972 1.48633 8C1.48633 4.40279 4.40279 1.48633 8 1.48633ZM8 2.51367C4.9698 2.51367 2.51367 4.9698 2.51367 8C2.51367 11.0302 4.9698 13.4863 8 13.4863C11.0302 13.4863 13.4863 11.0302 13.4863 8C13.4863 4.9698 11.0302 2.51367 8 2.51367Z',{'fill-rule':'evenodd','clip-rule':'evenodd'}]
        ]
    };
    let instance = 0;
    function transcriptPath(path,cwd) {
        const value=path.replaceAll('\\','/');
        if(!cwd)return value;
        const directory=cwd.replaceAll('\\','/').replace(/\/+$/,'');
        const home=/^(?:[a-z]:\/Users|\/Users|\/home)\/[^/]+/i.exec(directory)?.[0];
        for(const [prefix,label] of [[directory,'.'],[home,'~']]) {
            if(!prefix)continue;
            const windows=/^[a-z]:\//i.test(prefix);
            const target=windows?value.toLowerCase():value,base=windows?prefix.toLowerCase():prefix;
            if(target===base)return label;
            if(target.startsWith(base+'/'))return label+value.slice(prefix.length);
        }
        return value;
    }
    function transcriptCode(value) {
        let longest=0;
        for(const match of value.matchAll(/`+/g))longest=Math.max(longest,match[0].length);
        const ticks='`'.repeat(longest+1);
        return ticks+value+ticks;
    }
    function transcriptQuote(value) {
        return value.trim().replace(/\r\n?/g,'\n').split('\n').map(line=>line?'> '+line:'>').join('\n');
    }
    function transcriptLiteral(value) {
        return value.replace(/<\/?details(?=[\s>])[^>]*>/gi,tag=>tag.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;'));
    }
    function userTranscript(message,body,cwd) {
        const paragraphs=body?[body]:[],files=[],images=[],comments=[];
        for(const item of message.annotations || []) {
            if(!item?.text?.trim())continue;
            const note=item.comment?.trim();
            paragraphs.push(transcriptLiteral('Response annotation\n\n'+transcriptQuote(item.text)+(note?'\n\nUser comment: '+note:'')));
        }
        for(const ref of message.local_attachments || []) {
            if(typeof ref?.path==='string' && ref.path)files.push((ref.name || ref.path.split(/[\\/]/).pop())+': '+transcriptCode(transcriptPath(ref.path,cwd)));
        }
        for(const ref of message.attachments || []) {
            if(typeof ref?.url!=='string' || !ref.url)continue;
            const gallery=root.ChatAttachmentGallery,name=gallery.nameOf(ref);
            const location=transcriptCode(/^(?:data|blob):/i.test(ref.url)?name:ref.url);
            if(gallery.isImageRef(ref))images.push(location);
            else files.push(name+': '+location);
        }
        for(const item of message.review_comments || []) {
            const pos=item?.position,text=item?.content?.[0]?.text;
            if(!pos?.path || !text?.trim())continue;
            const range=pos.start_line && pos.start_line!==pos.line?pos.start_line+'-'+pos.line:String(pos.line);
            comments.push(pos.path+(pos.line?' '+transcriptCode(range):'')+': '+text.trim().replace(/\r\n?|\n/g,' '));
        }
        const context=[];
        for(const [label,lines] of [['Attachments:',files],['Images:',images],['Comments:',comments]]) {
            if(lines.length)context.push(label,...lines.map(line=>'- '+line));
        }
        if(context.length)paragraphs.push(transcriptLiteral('User context\n\n'+context.join('\n')));
        return paragraphs.length?transcriptQuote(paragraphs.join('\n\n')):'';
    }
    function conversationMarkdown(conversation,activity={}) {
        const title=String(conversation.title || '').replace(/\s+/g,' ').trim().replaceAll('#','\\#') || 'Conversation';
        const cwd=conversation.wsl_target?.root || conversation.local_workspace?.applied?.cwd || conversation.local_project?.path;
        const blocks=[];
        for(const message of conversation.messages || []) {
            if(!message || !['user','assistant'].includes(message.role) || ['editing','consumed'].includes(message.local_queue_state)
                || message.automation_trigger==='heartbeat' || message.automation?.kind==='heartbeat' && message.automation.decision==='DONT_NOTIFY' && !message.content?.trim())continue;
            const body=typeof message.content==='string'?message.content.replace(/\r\n?/g,'\n').replace(/::git-[a-z-]+\{[^}\n]*\}/g,'')
                .split('\n').map(line=>line.trimEnd()).join('\n').replace(/\n{3,}/g,'\n\n').trim()
                .replace(/\]\((<[^>\n]+>|[^)\s\n]+)([ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?\)/g,(match,target,caption='')=>{
                    const angled=target.startsWith('<') && target.endsWith('>'),path=angled?target.slice(1,-1):target;
                    if(!/^(?:[a-z]:[\\/]|\/(?!\/))/i.test(path))return match;
                    const display=transcriptPath(path,cwd);
                    return display===path?match:']('+(angled || /[\s()]/.test(display)?'<'+display+'>':display)+caption+')';
                }):'';
            if(message.role==='user'){
                const user=userTranscript(message,body,cwd);
                if(user)blocks.push(user);
            }else{
                const previous=message.id && Object.hasOwn(activity,message.id)?activity[message.id]:null;
                const history=Array.isArray(previous)?previous.filter(value=>typeof value==='string' && value.trim()):[];
                const proposal=message.local_agent_reply_phase==='plan' && message.local_agent_status==='plan_ready' && body;
                if(proposal)history.push('Plan\n\n'+transcriptLiteral(body));
                if(history.length){
                    const count=history.length;
                    blocks.push('<details><summary>'+count+' previous '+(count===1?'message':'messages')+'</summary>\n\n'
                        +transcriptQuote(history.join('\n\n'))+'\n</details>');
                }
                if(body && !proposal)blocks.push(body);
                const urls=message.image_urls?.length?message.image_urls:message.image_url?[message.image_url]:[];
                for(const url of urls) {
                    if(typeof url!=='string' || !/^(?:https?:\/\/|\/(?!\/))/i.test(url))continue;
                    const target=url.replace(/[\s()<>]/gu,char=>char==='('? '%28':char===')'?'%29':encodeURIComponent(char));
                    blocks.push('Generated image\n\n![Generated image]('+target+')');
                }
            }
        }
        return blocks.length?['# '+title,...blocks].join('\n\n')+'\n':null;
    }

    function groupsFor(state) {
        const visible = (state.conversations || []).filter(item => !item.archived);
        const projects = new Map((state.projects || []).map(project => [project.id, {project, items:[]}]));
        const pinned = [], recent = [],sidebar=state.sidebar || {};
        const custom=(sidebar.sections || []).map(section=>({section,projects:[],items:[]}));
        for(const item of visible) {
            if(item.pinned) {pinned.push(item);continue;}
            const assigned=custom.find(group=>group.section.id===sidebar.conversation_sections?.[item.id]);
            if(assigned){assigned.items.push(item);continue;}
            const project = item.local_project;
            if(project?.id) {
                if(!projects.has(project.id)) projects.set(project.id, {project, items:[]});
                projects.get(project.id).items.push(item);
            } else recent.push(item);
        }
        const defaults=[],pinnedProjects=[];
        for(const group of projects.values()) {
            const destination=sidebar.project_sections?.[group.project.id];
            if(destination==='pinned'){pinnedProjects.push(group);continue;}
            const assigned=custom.find(item=>item.section.id===destination);
            if(assigned)assigned.projects.push(group);else defaults.push(group);
        }
        const order=state.sidebarOrder;
        if(order) {
            const ranks=new Map((order.conversation_order || []).map((id,index)=>[id,index]));
            const timestamp=value=>typeof value==='number' && Number.isFinite(value)?value:Date.parse(value) || 0;
            const recentFirst=(a,b)=>timestamp(b.updated_at)-timestamp(a.updated_at);
            const sortChats=(items,mode)=>items.sort(mode==='manual' ? (a,b)=>(ranks.get(a.id) ?? Infinity)-(ranks.get(b.id) ?? Infinity) || recentFirst(a,b) : recentFirst);
            sortChats(pinned,order.sorting.pinned);sortChats(recent,order.sorting.chats);
            for(const group of projects.values())sortChats(group.items,order.sorting.chats);
            for(const group of custom)sortChats(group.items,order.sorting.chats);
            const projectRanks=new Map((order.project_order || []).map((id,index)=>[id,index]));
            for(const items of [defaults,pinnedProjects,...custom.map(group=>group.projects)])items.sort((a,b)=>(projectRanks.get(a.project.id) ?? Infinity)-(projectRanks.get(b.project.id) ?? Infinity));
        }
        return {pinned, projects:defaults, recent, pinnedProjects, custom};
    }

    function hasDirectory(item){
        return Boolean(item && (item.local_project?.path || item.wsl_target?.root || item.local_workspace?.applied?.cwd || item.has_bound_workdir
            || item.last_task_id && item.last_task_execution_scope!=='other_device'));
    }
    function directoryCopy({context,read,write,notify}){
        let latest=0;
        return async function copy(target){
            const ticket=++latest,key=context(),current=()=>ticket===latest && key===context();
            try{
                const result=target.id?await read(target.id):{conversation_id:null,cwd:target.cwd};
                if(!current())return;
                if(result?.conversation_id!==(target.id || null) || typeof result.cwd!=='string' || !result.cwd.trim())throw Error();
                await write(result.cwd);
                if(current())notify(copyLabel('已复制工作目录。','Working directory copied.'),'info');
            }catch(_){if(current())notify(copyLabel('无法复制工作目录，请确认聊天的目录与剪贴板权限。','Could not copy the working directory. Check the chat directory and clipboard permissions.'));}
        };
    }

    function create(options) {
        const {list, getState, onOpen, onNew, onAddProject, onLoadMore, search, onWorktrees, canWorktrees,
            onConversationChange, onMarkRead, onProjectChange, onRemoveProject, onMove, onDelete, onSidebarChange, onOrderChange, onCopy, onCopyLink, getOpenTargetContext, getActionContext, onSidebarAction, onProjectAction, onArchiveProjectChats, onPlacement, onMembership,
            getForkContext, getForkCapability, onFork, forkBusy=()=>false,canOpenNewSide,onOpenNewSide,canOpenSavedSides,onOpenSavedSides,
            notify=()=>{}, icons=()=>{}, isActive=()=>true} = options;
        const doc = list.ownerDocument, win = doc.defaultView || root;
        const storage = options.storage || win.localStorage;
        const id = 'chat-rail-' + (++instance);
        const pending = new Set(),openInEligibility=new Map();
        let folds = {}, menu = null, menuAnchor = null, searchRevision = 0, searchTimer, loadingMore = false;
        let results = [], resultIndex = 0, archived = false, restoreFocus = null, searchHasMore = false, searchLoading = false;
        const selector=win.ChatSidebarSelection || root.ChatSidebarSelection;
        let selection={anchorId:null,selectedIds:new Set()},selectionScope=null;
        const actionScope=()=>{const value=getActionContext?.();return selector && onSidebarAction && value?.available===true ? {...value} : null;};
        const projectScope=()=>{const value=getActionContext?.();return onProjectAction && value?.projectAvailable===true ? {...value} : null;};
        const placementScope=()=>{const value=getActionContext?.(),order=getState().sidebarOrder;return onPlacement && value?.placementAvailable===true && options.canMixedOrder?.()===true && order?.container_order && !Array.isArray(order.container_order) ? {...value} : null;};
        const membershipScope=()=>{const value=getActionContext?.();return onMembership && value?.membershipAvailable===true && Number.isSafeInteger(getState().sidebarOrder?.revision)?{...value}:null;};
        const localMember=value=>value && ['kind','projectKind','project_kind','host','host_id','hostId'].every(key=>!value[key] || value[key]==='local');
        function conversationHost() {
            try {
                const host=win.top || win;
                if(host!==win && host.location.origin!==win.location.origin)return null;
                return host.WorkbenchDesktop;
            } catch(_) { return null; }
        }
        function trayEligible(item) {
            return !item.archived && localMember(item) && (!item.local_project || localMember(item.local_project)) && /^[a-f0-9]{32}$/.test(item.id);
        }
        const trayHost=conversationHost();
        let lastTraySnapshot=null;
        let feedbackDialog=null;
        let spinnerCleanup=[];
        function clearSpinners() {for(const cleanup of spinnerCleanup)cleanup();spinnerCleanup=[];}
        function watchSpinner(node) {
            if(!win.IntersectionObserver || !node.getAnimations)return;
            let visible=false,disposed=false;
            const active=()=>!disposed && visible && node.isConnected && !doc.hidden;
            const sync=()=>{if(active())queueMicrotask(()=>{
                if(!active())return;
                const animation=node.getAnimations().find(item=>item.animationName==='chat-rail-status-spin');
                if(animation?.playState==='running')animation.ready.then(()=>{
                    if(active() && !animation.pending && animation.playState==='running')animation.startTime=0;
                },()=>{});
            });};
            const start=event=>{if(event.target===node && event.animationName==='chat-rail-status-spin')sync();};
            const observer=new win.IntersectionObserver(entries=>{visible=entries.some(entry=>entry.target===node && entry.isIntersecting);sync();});
            observer.observe(node);doc.addEventListener('visibilitychange',sync);node.addEventListener('animationstart',start);
            spinnerCleanup.push(()=>{disposed=true;observer.disconnect();doc.removeEventListener('visibilitychange',sync);node.removeEventListener('animationstart',start);});
        }
        function openFeedback(reply) {
            if(feedbackDialog?.open)return;
            const labels=reply && win.ChatResponseActions;
            const setText=(node,key)=>{if(labels)labels.bind(node,key);else node.textContent=key;};
            const dialog=make('dialog','chat-rail-dialog chat-rename-dialog');
            const heading=make('h2','','发送反馈');heading.id=id+'-feedback';
            dialog.setAttribute('aria-labelledby',heading.id);
            const form=make('form'),message=make('textarea','chat-rename-input');
            message.required=true;message.minLength=5;message.rows=4;message.placeholder='描述遇到的问题或你的建议';
            if(reply){const rating=make('p');setText(rating,reply.rating);form.append(rating);message.required=false;message.minLength=0;message.placeholder='补充说明（可选）';}
            message.setAttribute('aria-label','反馈内容');
            const label=make('label'),caption=make('span'),files=make('input');setText(caption,'附加截图（可选）');
            files.type='file';files.accept='image/*';files.multiple=true;label.append(caption,files);
            const status=make('p');status.setAttribute('role','status');status.hidden=true;
            const actions=make('div','chat-rail-dialog-actions');
            const cancel=button('取消','',()=>dialog.close()),submit=make('button','chat-rail-action primary','提交');
            if(labels){
                labels.bind(heading,'发送反馈');labels.bind(message,'反馈内容','aria');labels.bind(message,'补充说明（可选）','placeholder');
                labels.bind(cancel,'取消');labels.bind(submit,'提交');
            }
            submit.type='submit';actions.append(cancel,submit);form.append(message,label,status,actions);dialog.append(heading,form);
            dialog.addEventListener('cancel',event=>{if(cancel.disabled)event.preventDefault();});
            dialog.addEventListener('close',()=>{dialog.remove();feedbackDialog=null;},{once:true});
            form.addEventListener('submit',async event=>{
                event.preventDefault();if(submit.disabled)return;
                const value=message.value.trim();
                if(!reply && Array.from(value).length<5){status.hidden=false;status.textContent='反馈内容至少需要 5 个字。';message.focus();return;}
                const data=new win.FormData();
                data.append('message',reply?[reply.rating,'聊天 '+reply.conversationId+'，回复 '+reply.messageId,value].filter(Boolean).join('\n'):value);
                for(const file of files.files)data.append('screenshots',file);
                submit.disabled=cancel.disabled=message.disabled=files.disabled=true;status.hidden=false;setText(status,'正在提交…');
                try {
                    const response=await win.fetch('/api/feedback/desktop',{method:'POST',body:data});
                    const result=await response.json();
                    if(!response.ok || result.success!==true)throw new Error(typeof result.detail==='string'?result.detail:'反馈提交失败。');
                    setText(status,result.email_sent===true?'反馈已发送。':'反馈已保存到本机，邮件未发出。');
                    submit.remove();setText(cancel,'关闭');
                } catch(error) {
                    setText(status,error.message || '暂时无法确认提交结果。');
                    submit.disabled=message.disabled=files.disabled=false;
                } finally {cancel.disabled=false;}
            });
            feedbackDialog=dialog;doc.body.append(dialog);dialog.showModal();message.focus();
        }
        const sameScope=(a,b)=>!!a && !!b && a.owner===b.owner && a.api===b.api && a.contextKey===b.contextKey;
        function syncSelection() {
            const scope=actionScope();
            if(!sameScope(selectionScope,scope)) {selection={anchorId:null,selectedIds:new Set()};if(selectionScope)closeMenu();selectionScope=scope;}
            return scope;
        }
        function paintSelection() {
            const current=getState().currentId,active=selection.selectedIds.size>1 && selection.selectedIds.has(current);
            for(const row of list.querySelectorAll('.chat-rail-row'))row.setAttribute('data-selected',String(active && selection.selectedIds.has(row.dataset.conversationId)));
        }
        async function actionRequest(scope,ids,action,value,anchor) {
            if(!sameScope(scope,actionScope()))return;
            if(action==='archive' && value && searchDialog.open)closeSearch();
            const focusId=anchor?.closest?.('.chat-rail-row')?.dataset.conversationId;
            const result=await onSidebarAction({conversation_ids:[...ids],action,value},{returnFocus:anchor,isCurrent:()=>sameScope(scope,actionScope())});
            if(anchor && !anchor.isConnected && sameScope(scope,actionScope()) && (!doc.activeElement || doc.activeElement===doc.body))
                [...list.querySelectorAll('.chat-rail-row')].find(row=>row.dataset.conversationId===focusId)?.querySelector('.chat-rail-more')?.focus();
            return result;
        }
        async function projectActionRequest(scope,project,action,value,anchor) {
            if(!sameScope(scope,projectScope()))return false;
            return onProjectAction({project_id:project.id,action,value},{returnFocus:anchor,isCurrent:()=>sameScope(scope,projectScope())});
        }
        function restoreProjectFocus(scope,projectId,anchor) {
            if(anchor && !anchor.isConnected && sameScope(scope,projectScope()) && (!doc.activeElement || doc.activeElement===doc.body))
                [...list.querySelectorAll('.chat-rail-group')].find(group=>group.dataset.groupId==='project:'+projectId)?.querySelector('.chat-rail-more')?.focus();
        }
        try {folds = JSON.parse(storage?.getItem(VIEW_KEY) || '{}');if(!folds || typeof folds !== 'object') folds = {};}
        catch(_) {folds = {};}
        const make = (tag, className, text) => {
            const node = doc.createElement(tag);if(className) node.className = className;
            if(text !== undefined) node.textContent = text;return node;
        };
        const icon = name => {const node = make('i');node.setAttribute('data-lucide', name);node.setAttribute('aria-hidden', 'true');return node;};
        function statusIcon(kind) {
            const svg=doc.createElementNS('http://www.w3.org/2000/svg','svg');
            svg.setAttribute('viewBox',kind==='working'?'0 0 24 24':'0 0 16 16');svg.setAttribute('fill','none');svg.setAttribute('stroke','none');svg.setAttribute('aria-hidden','true');
            for(const [d,attributes] of STATUS_PATHS[kind]) {
                const path=doc.createElementNS('http://www.w3.org/2000/svg','path');path.setAttribute('d',d);path.setAttribute('fill','currentColor');
                for(const [name,value] of Object.entries(attributes))path.setAttribute(name,value);svg.append(path);
            }
            return svg;
        }
        const button = (label, name, handler, className='chat-rail-action') => {
            const node = make('button', className);node.type = 'button';
            if(name) node.append(icon(name));if(label) node.append(make('span', '', label));
            node.addEventListener('click', handler);return node;
        };
        const action = async callback => {try {await callback();} catch(error) {
            const message = error.message || '操作未完成，请重试。';
            if(searchDialog.open) searchStatus.textContent = message;
            notify(message);
        }};
        const saveFolds = () => {try {storage?.setItem(VIEW_KEY, JSON.stringify(folds));} catch(_) {}};
        function sidebarState() {const value=getState().sidebar || {};return {sections:(value.sections || []).map(item=>({...item})),project_sections:{...value.project_sections},conversation_sections:{...value.conversation_sections}};}
        async function changeSection(kind,itemId,destination) {
            const next=sidebarState(),mapping=kind==='project'?next.project_sections:next.conversation_sections;
            if(destination)mapping[itemId]=destination;else delete mapping[itemId];
            await mutate('section:'+kind+':'+itemId,()=>onSidebarChange(next));
        }
        function sectionMenu(kind,itemId,anchor) {
            const state=sidebarState(),mapping=kind==='project'?state.project_sections:state.conversation_sections;
            const entries=state.sections.filter(item=>item.id!==mapping[itemId]).map(item=>({label:item.name,icon:'list',run:()=>changeSection(kind,itemId,item.id)}));
            if(mapping[itemId])entries.push({label:kind==='project'?'移回项目':'移回原位置',icon:'undo-2',run:()=>changeSection(kind,itemId,null)});
            entries.push({label:'新建分组',icon:'plus',run:()=>openRename('新建分组','','section:new',async name=>{
                const next=sidebarState(),id='section-'+(root.crypto?.randomUUID?.() || Date.now().toString(36));next.sections.push({id,name});
                (kind==='project'?next.project_sections:next.conversation_sections)[itemId]=id;await onSidebarChange(next);
            })});showMenu(entries,anchor);
        }
        function closeMenu(focus=false, target=menuAnchor) {
            menu?.cleanup?.();
            menu?.remove();menu = null;
            if(menuAnchor?.getAttribute('aria-haspopup')==='menu')menuAnchor.setAttribute('aria-expanded','false');
            if(focus && target?.isConnected) target.focus();menuAnchor = null;
        }
        const itemKey=item=>JSON.stringify([item.kind,item.id]);
        function mixedOrder(container) {
            if(options.canMixedOrder?.()!==true)return null;
            const items=getState().sidebarOrder?.container_order?.[container];
            if(!Array.isArray(items) || items.some(item=>!item || !['project','conversation'].includes(item.kind) || typeof item.id!=='string' || !item.id))return null;
            return new Set(items.map(itemKey)).size===items.length?items:null;
        }
        function mixedContainer(kind,itemId) {
            const state=getState(),sidebar=state.sidebar || {};
            const item=kind==='conversation'?state.conversations.find(item=>item.id===itemId):null;
            if(kind==='conversation' && (!item || item.archived))return null;
            const destination=kind==='project'?sidebar.project_sections?.[itemId]:item.pinned?'pinned':sidebar.conversation_sections?.[itemId];
            const container=destination==='pinned' && (kind==='project' || item.pinned)?'pinned':(sidebar.sections || []).some(section=>section.id===destination)?'custom:'+destination:null;
            return container && mixedOrder(container)?container:null;
        }
        function orderedEntries(container,projects,chats) {
            const entries=[...projects.map(value=>({kind:'project',id:value.project.id,value})),...chats.map(value=>({kind:'conversation',id:value.id,value}))];
            const order=mixedOrder(container);
            if(!order || container==='pinned' && getState().sidebarOrder.sorting.pinned!=='manual')return entries;
            const rank=new Map(order.map((item,index)=>[itemKey(item),index]));
            return entries.sort((a,b)=>(rank.get(itemKey(a)) ?? Infinity)-(rank.get(itemKey(b)) ?? Infinity));
        }
        const typedNode=node=>node?.dataset?.orderKind?node:node?.parentElement?.dataset?.orderKind?node.parentElement:null;
        const nodeItem=node=>({kind:node.dataset.orderKind,id:node.dataset.orderId});
        const renderedMixed=body=>[...body.children].filter(node=>node.dataset?.orderKind && !node.hidden).map(nodeItem);
        function mixedSnapshot(kind,itemId,node) {
            const container=mixedContainer(kind,itemId),scope=getActionContext?.();
            if(!container || !scope)return null;
            const target=typedNode(node) || [...list.querySelectorAll(kind==='project'?'.chat-rail-group':'.chat-rail-row')].find(node=>node.dataset.orderKind===kind && node.dataset.orderId===itemId);
            const body=target?.parentElement,visible=body && renderedMixed(body),full=mixedOrder(container);
            if(!target?.isConnected || body.dataset.orderContainer!==container || visible.some(item=>!full.some(value=>itemKey(value)===itemKey(item))))return null;
            return {kind,itemId,container,scope:{...scope},node:target,body,visible,revision:getState().sidebarOrder.revision};
        }
        function validMixed(source,node) {
            const target=typedNode(node);
            if(!source || !target || pending.has('order') || !sameScope(source.scope,getActionContext?.()) || !source.node.isConnected || target.parentElement!==source.body
                || source.container!==mixedContainer(source.kind,source.itemId) || source.revision!==getState().sidebarOrder?.revision
                || JSON.stringify(source.visible)!==JSON.stringify(renderedMixed(source.body)))return false;
            for(let parent=target;parent;parent=parent.parentElement)if(parent.hidden)return false;
            return true;
        }
        async function reorderMixed(source,target,after=false) {
            if(!validMixed(source,target))return;
            const anchor=nodeItem(typedNode(target)),selected=new Set((source.ids || [{kind:source.kind,id:source.itemId}]).map(itemKey));
            if(selected.has(itemKey(anchor)))return;
            const visible=source.visible,rest=visible.filter(item=>!selected.has(itemKey(item)));
            const before=after?rest[rest.findIndex(item=>itemKey(item)===itemKey(anchor))+1] ?? null:anchor;
            const index=before===null?rest.length:rest.findIndex(item=>itemKey(item)===itemKey(before));
            if(index<0)return;
            const moved=[...rest.slice(0,index),...visible.filter(item=>selected.has(itemKey(item))),...rest.slice(index)];
            if(JSON.stringify(moved)===JSON.stringify(visible))return;
            const shown=new Set(visible.map(itemKey)),hidden=mixedOrder(source.container).filter(item=>!shown.has(itemKey(item)));
            const next=source.container==='pinned'?[...hidden,...moved]:[...moved,...hidden];
            const patch={revision:source.revision,container_order:{[source.container]:next}};
            const chats=items=>items.filter(item=>item.kind==='conversation').map(item=>item.id);
            if(source.container==='pinned' && JSON.stringify(chats(visible))!==JSON.stringify(chats(moved)))patch.sorting={pinned:'manual'};
            await mutate('order',()=>onOrderChange(patch));
        }
        function orderPeers(kind,itemId) {
            const state=getState(),groups=groupsFor(state),projectGroups=[groups.projects,groups.pinnedProjects,...groups.custom.map(group=>group.projects)];
            const known=new Set(state.sidebarOrder?.[kind==='project'?'project_order':'conversation_order'] || []);
            if(kind==='project')return (projectGroups.find(items=>items.some(item=>item.project.id===itemId))?.map(item=>item.project.id) || []).filter(id=>known.has(id));
            const chatGroups=[groups.pinned,groups.recent,...projectGroups.flat().map(group=>group.items),...groups.custom.map(group=>group.items)];
            return (chatGroups.find(items=>items.some(item=>item.id===itemId))?.map(item=>item.id) || []).filter(id=>known.has(id));
        }
        function canReorder(kind,itemId) {
            const state=getState(),order=state.sidebarOrder;
            if(!onOrderChange || !order || pending.has('order'))return false;
            const container=mixedContainer(kind,itemId);
            if(container)return mixedOrder(container).some(item=>item.kind===kind && item.id===itemId);
            if(kind==='project')return order.project_order.includes(itemId);
            const item=state.conversations.find(item=>item.id===itemId);
            return !!item && !item.archived && order.conversation_order.includes(itemId) && order.sorting[item.pinned?'pinned':'chats']==='manual';
        }
        async function reorder(kind,itemId,targetId,after=false) {
            if(!canReorder(kind,itemId) || itemId===targetId || !orderPeers(kind,itemId).includes(targetId))return;
            const order=getState().sidebarOrder,field=kind==='project'?'project_order':'conversation_order';
            if(!order[field].includes(itemId) || !order[field].includes(targetId))return;
            const peers=new Set(orderPeers(kind,itemId)),moved=order[field].filter(id=>peers.has(id) && id!==itemId);
            moved.splice(moved.indexOf(targetId)+(after?1:0),0,itemId);
            let index=0;const next=order[field].map(id=>peers.has(id)?moved[index++]:id);
            if(next.every((id,index)=>id===order[field][index]))return;
            await mutate('order',()=>onOrderChange({revision:order.revision,[field]:next}));
        }
        function orderMenu(kind,itemId) {
            if(!canReorder(kind,itemId))return [];
            if(mixedContainer(kind,itemId)) {
                const source=mixedSnapshot(kind,itemId);
                if(!source)return [];
                const peers=[...source.body.children].filter(node=>node.dataset?.orderKind && !node.hidden),index=peers.indexOf(source.node);
                return [{label:'上移',icon:'arrow-up',disabled:index<=0,run:()=>reorderMixed(source,peers[index-1])},
                    {label:'下移',icon:'arrow-down',disabled:index<0 || index===peers.length-1,run:()=>reorderMixed(source,peers[index+1],true)}];
            }
            const peers=orderPeers(kind,itemId),index=peers.indexOf(itemId);
            return [{label:'上移',icon:'arrow-up',disabled:index<=0,run:()=>reorder(kind,itemId,peers[index-1])},
                {label:'下移',icon:'arrow-down',disabled:index<0 || index===peers.length-1,run:()=>reorder(kind,itemId,peers[index+1],true)}];
        }
        function sortButton(target,scope) {
            if(!onOrderChange || !getState().sidebarOrder)return;
            const label=scope==='pinned'?'置顶排序':'聊天排序',trigger=button('','list-filter',()=>{
                const order=getState().sidebarOrder;
                showMenu([['updated_at','最近活动'],['manual','手动排序']].map(([value,label])=>({label,icon:order.sorting[scope]===value?'check':'',disabled:pending.has('order'),
                    run:()=>mutate('order',()=>onOrderChange({revision:order.revision,sorting:{[scope]:value}}))})),trigger);
            },'chat-rail-add-project');trigger.setAttribute('aria-label',label);trigger.setAttribute('aria-haspopup','menu');trigger.disabled=pending.has('order');target.append(trigger);
        }
        let dragged=null;
        let membershipHover=null;
        function clearMembershipHover() {membershipHover=null;for(const node of list.querySelectorAll('.chat-rail-membership-target')){node.removeAttribute('data-membership-over');node.removeAttribute('data-membership-blocked');}}
        function clearDrag() {dragged=null;clearMembershipHover();for(const node of list.querySelectorAll('.chat-rail-row'))node.removeAttribute('data-drop-after');for(const node of list.querySelectorAll('.chat-rail-group-head'))node.removeAttribute('data-drop-after');for(const node of list.querySelectorAll('.chat-rail-placement-target')){node.removeAttribute('data-placement-over');if(node.dataset.emptyPinned==='true')node.hidden=true;}}
        function placementContainer(kind,itemId) {
            const state=getState(),sidebar=state.sidebar || {},sections=sidebar.sections || [];
            if(kind==='project') {
                if(!state.projects.some(item=>item.id===itemId))return null;
                const destination=sidebar.project_sections?.[itemId];
                return destination==='pinned'?'pinned':sections.some(item=>item.id===destination)?'custom:'+destination:'projects';
            }
            const item=state.conversations.find(item=>item.id===itemId);
            if(!item || item.archived)return null;
            const destination=sidebar.conversation_sections?.[itemId];
            return item.pinned?'pinned':sections.some(item=>item.id===destination)?'custom:'+destination:item.local_project?.id?'project:'+item.local_project.id:'chats';
        }
        const visibleNode=node=>{for(let parent=node;parent;parent=parent.parentElement)if(parent.hidden)return false;return !!node?.isConnected;};
        function placementSnapshot(kind,itemId,node) {
            const scope=placementScope(),target=typedNode(node),container=placementContainer(kind,itemId);
            if(!scope || !container || !target || !visibleNode(target))return null;
            const body=target.parentElement,visible=renderedMixed(body),selected=new Set(selector?.menuTargets(selection,getState().currentId,itemId) || [itemId]);
            const items=kind==='conversation'?visible.filter(item=>item.kind==='conversation' && selected.has(item.id)):[{kind,id:itemId}];
            if(!items.length || items.some(item=>placementContainer(item.kind,item.id)!==container))return null;
            return {scope,container,items,node:target,body,visible,revision:getState().sidebarOrder.revision};
        }
        function placementCurrent(source) {
            return !!source && sameScope(source.scope,placementScope()) && visibleNode(source.node) && source.node.parentElement===source.body
                && source.revision===getState().sidebarOrder?.revision && JSON.stringify(source.visible)===JSON.stringify(renderedMixed(source.body))
                && source.items.every(item=>placementContainer(item.kind,item.id)===source.container);
        }
        function membershipSnapshot(kind,itemId,node) {
            const scope=membershipScope(),target=typedNode(node),container=placementContainer(kind,itemId);
            if(kind!=='conversation' || !scope || !target || !container || !visibleNode(target))return null;
            const body=target.parentElement,visible=renderedMixed(body),selected=new Set(selector?.menuTargets(selection,getState().currentId,itemId) || [itemId]);
            const items=visible.filter(item=>item.kind==='conversation' && selected.has(item.id));
            if(!items.length || items.some(item=>placementContainer(item.kind,item.id)!==container))return null;
            return {scope,container,items,node:target,body,visible,revision:getState().sidebarOrder.revision};
        }
        function membershipCurrent(source) {
            return !!source && sameScope(source.scope,membershipScope()) && visibleNode(source.node) && source.node.parentElement===source.body
                && source.revision===getState().sidebarOrder?.revision && JSON.stringify(source.visible)===JSON.stringify(renderedMixed(source.body))
                && source.items.every(item=>placementContainer(item.kind,item.id)===source.container);
        }
        function membershipAllowed(source,container) {
            if(!membershipCurrent(source) || source.container===container)return false;
            const chats=source.items.map(item=>getState().conversations.find(value=>value.id===item.id));
            if(chats.some(item=>!localMember(item) || item.archived || item.local_project && !localMember(item.local_project)))return false;
            if(container==='chats')return source.container.startsWith('project:');
            if(!container.startsWith('project:'))return false;
            return localMember(getState().projects?.find(project=>'project:'+project.id===container));
        }
        function membershipIntent(source,node,container,body,after) {
            if(!membershipAllowed(source,container) || !visibleNode(node))return null;
            const visible=body.hidden?[]:renderedMixed(body),anchor=after===undefined?null:nodeItem(typedNode(node));
            if(anchor && !visible.some(item=>itemKey(item)===itemKey(anchor)))return null;
            const next=anchor && after?visible[visible.findIndex(item=>itemKey(item)===itemKey(anchor))+1] || null:anchor;
            const position=anchor?(next?{mode:'before',item:next,before_thread_id:next.kind==='conversation'?next.id:null}:{mode:'end',before_thread_id:null}):{mode:'default',before_thread_id:null};
            return {request:{conversation_ids:source.items.map(item=>item.id),target_project_id:container==='chats'?null:container.slice(8),source:'drag',source_container:source.container,order_revision:source.revision,target_visible_items:visible,position},
                isCurrent:()=>membershipCurrent(source) && visibleNode(node) && membershipAllowed(source,container) && JSON.stringify(visible)===JSON.stringify(body.hidden?[]:renderedMixed(body))};
        }
        function membershipHit(node,event) {
            const group=node.closest?.('.chat-rail-group');if(!group?.dataset.groupId?.startsWith('project:'))return null;
            const head=group.querySelector('.chat-rail-group-head'),body=group.querySelector('.chat-rail-group-items'),target=event.target;
            const rect=group.getBoundingClientRect(),row=target?.closest?.('.chat-rail-row'),inGutter=Number.isFinite(event.clientX) && event.clientX>=rect.left && event.clientX<=rect.left+32;
            if(row && !inGutter)return null;
            const onHead=head.contains(target),pagination=!!target?.closest?.('.chat-rail-show-more'),box=onHead?head.getBoundingClientRect():rect,inset=onHead?7:10;
            if(!inGutter && !pagination && (!Number.isFinite(event.clientY) || event.clientY<box.top+inset || event.clientY>box.top+box.height-inset))return null;
            return {group,body,container:group.dataset.groupId};
        }
        function overMembership(node,event) {
            const hit=membershipHit(node,event);if(!hit || !dragged?.membership)return false;
            const intent=membershipIntent(dragged.membership,hit.group,hit.container,hit.body);clearMembershipHover();
            if(!intent){if(dragged.membership.container===hit.container)return false;hit.group.dataset.membershipBlocked='true';event.stopPropagation();if(event.dataTransfer)event.dataTransfer.dropEffect='none';return true;}
            event.preventDefault();event.stopPropagation();hit.group.dataset.membershipOver='true';membershipHover={...hit,intent};if(event.dataTransfer)event.dataTransfer.dropEffect='move';return true;
        }
        function dropMembership(node,event) {
            const group=node.closest?.('.chat-rail-membership-target');if(group?.dataset.membershipBlocked==='true'){event.stopPropagation();clearDrag();return true;}
            const target=membershipHover;if(!target || !target.group.contains(node))return false;
            const valid=target.intent.isCurrent();event.preventDefault();event.stopPropagation();clearDrag();if(valid)action(()=>onMembership(target.intent.request,{isCurrent:target.intent.isCurrent}));return true;
        }
        function membershipTarget(group) {
            if(!membershipScope())return;group.className+=' chat-rail-membership-target';
            group.addEventListener('dragover',event=>overMembership(group,event));
            group.addEventListener('dragleave',event=>{if(!group.contains(event.relatedTarget))clearMembershipHover();});
            group.addEventListener('drop',event=>dropMembership(group,event));
        }
        function placementAllowed(source,container) {
            if(!placementCurrent(source) || source.container===container)return false;
            if(container==='pinned')return !!mixedOrder('pinned');
            if(container.startsWith('custom:'))return (getState().sidebar?.sections || []).some(item=>'custom:'+item.id===container) && !!mixedOrder(container);
            if(container==='projects')return source.items.every(item=>item.kind==='project') && (source.container==='pinned' || source.container.startsWith('custom:'));
            if(container==='chats')return source.items.every(item=>item.kind==='conversation') && (source.container.startsWith('custom:')
                || source.container==='pinned' && source.items.every(item=>!getState().conversations.find(value=>value.id===item.id)?.local_project?.id));
            return false;
        }
        function placementIntent(source,node,container,body,after) {
            if(!placementAllowed(source,container) || !visibleNode(node))return null;
            const visible=body.hidden?[]:renderedMixed(body),anchor=after===undefined || container==='projects'?null:nodeItem(typedNode(node));
            if(anchor && !visible.some(item=>itemKey(item)===itemKey(anchor)))return null;
            const next=anchor && after?visible[visible.findIndex(item=>itemKey(item)===itemKey(anchor))+1] || null:anchor;
            const chats=visible.filter(item=>item.kind==='conversation'),threadAnchor=source.items[0].kind==='conversation' && anchor?.kind==='conversation'?(after?chats[chats.findIndex(item=>item.id===anchor.id)+1]?.id || null:anchor.id):null;
            const position=anchor?(next?{mode:'before',item:next,before_thread_id:threadAnchor}:{mode:'end',before_thread_id:null}):{mode:'default',before_thread_id:null};
            const request={items:source.items.map(item=>({...item})),source_container:source.container,target_container:container,order_revision:source.revision,target_visible_items:visible,position};
            return {request,isCurrent:()=>placementCurrent(source) && node.isConnected && placementAllowed(source,container)
                && JSON.stringify(visible)===JSON.stringify(body.hidden?[]:renderedMixed(body))};
        }
        function placementTarget(node,container,body) {
            if(!placementScope() && !membershipScope())return;
            node.className+=' chat-rail-placement-target';node.dataset.placementContainer=container;
            const marker=container==='pinned'?make('div','chat-rail-placement-marker'):null;
            if(marker){marker.setAttribute('aria-hidden','true');marker.setAttribute('role','presentation');}
            const background=event=>{for(let target=event.target;target && target!==node;target=target.parentElement)if(target.dataset?.orderKind)return false;return true;};
            node.addEventListener('dragover',event=>{if(!background(event) || !(placementIntent(dragged?.placement,node,container,body) || membershipIntent(dragged?.membership,node,container,body)))return;clearMembershipHover();event.preventDefault();event.stopPropagation();node.dataset.placementOver='true';if(marker)node.append(marker);if(event.dataTransfer)event.dataTransfer.dropEffect='move';});
            node.addEventListener('dragleave',()=>node.removeAttribute('data-placement-over'));
            node.addEventListener('drop',event=>{if(!background(event))return;const placement=placementIntent(dragged?.placement,node,container,body),intent=placement || membershipIntent(dragged?.membership,node,container,body);if(!intent)return;event.preventDefault();event.stopPropagation();clearDrag();action(()=>(placement?onPlacement:onMembership)(intent.request,{isCurrent:intent.isCurrent}));});
        }
        const renderedPeers=node=>[...node.parentElement.children].filter(row=>row.dataset?.conversationId && !row.hidden).map(row=>row.dataset.conversationId);
        function validBatch(source,node) {
            if(!options.canBatchReorder?.() || !sameScope(source.scope,actionScope()) || !source.node.isConnected || source.node.parentElement!==node.parentElement
                || source.revision!==getState().sidebarOrder?.revision || JSON.stringify(renderedPeers(node))!==JSON.stringify(source.visible))return false;
            for(let parent=node;parent;parent=parent.parentElement)if(parent.hidden)return false;
            const peers=orderPeers('conversation',source.itemId);
            return source.ids.every(id=>canReorder('conversation',id) && peers.includes(id));
        }
        async function reorderBatch(source,node,targetId,after) {
            if(!validBatch(source,node))return;
            const selected=new Set(source.ids),visible=source.visible,rest=visible.filter(id=>!selected.has(id));
            const before=after?visible[visible.indexOf(targetId)+1] ?? null:targetId,index=before===null?rest.length:rest.indexOf(before);
            if(index<0)return;
            const moved=[...rest.slice(0,index),...visible.filter(id=>selected.has(id)),...rest.slice(index)];
            if(JSON.stringify(moved)===JSON.stringify(visible))return;
            const slots=new Set(visible);let position=0;
            const next=getState().sidebarOrder.conversation_order.map(id=>slots.has(id)?moved[position++]:id);
            await mutate('order',()=>onOrderChange({revision:source.revision,conversation_order:next}));
        }
        function reorderDrag(node,kind,itemId) {
            if(!canReorder(kind,itemId) && !((placementScope() || kind==='conversation' && membershipScope()) && placementContainer(kind,itemId)))return;
            node.draggable=true;
            node.addEventListener('dragstart',event=>{if(!canReorder(kind,itemId) && !placementScope() && !membershipScope()){event.preventDefault();return;}dragged={kind,itemId};
                const scope=syncSelection();
                const placement=placementSnapshot(kind,itemId,node),membership=membershipSnapshot(kind,itemId,node);dragged.placement=placement;dragged.membership=membership;
                for(const target of list.querySelectorAll('.chat-rail-placement-target'))if(target.dataset.emptyPinned==='true')target.hidden=!placementAllowed(placement,'pinned');
                const mixed=mixedSnapshot(kind,itemId,node);
                if(mixed) {
                    dragged={...mixed,placement,membership};
                    if(kind==='conversation' && scope && options.canBatchReorder?.()) {
                        const targets=new Set(selector.menuTargets(selection,getState().currentId,itemId));
                        const ids=mixed.visible.filter(item=>item.kind==='conversation' && targets.has(item.id));
                        if(ids.length>1)dragged.ids=ids;
                    }
                    event.dataTransfer?.setData('text/plain',itemKey({kind,id:itemId}));if(event.dataTransfer)event.dataTransfer.effectAllowed='move';return;
                }
                if(mixedContainer(kind,itemId) && !placement && !membership){dragged=null;event.preventDefault();return;}
                if(kind==='conversation' && scope && options.canBatchReorder?.()) {
                    const visible=renderedPeers(node),targets=new Set(selector.menuTargets(selection,getState().currentId,itemId)),ids=visible.filter(id=>targets.has(id));
                    if(ids.length>1)dragged={...dragged,scope,ids,visible,node,revision:getState().sidebarOrder.revision};
                }
                event.dataTransfer?.setData('text/plain',itemId);if(event.dataTransfer)event.dataTransfer.effectAllowed='move';});
            node.addEventListener('dragend',clearDrag);
            node.addEventListener('dragover',event=>{
                clearMembershipHover();if(overMembership(node,event))return;
                const target=typedNode(node),container=placementContainer(kind,itemId),intent=container && placementIntent(dragged?.placement,node,container,target.parentElement,event.clientY>node.getBoundingClientRect().top+node.getBoundingClientRect().height/2);
                if(intent){event.preventDefault();event.stopPropagation();node.dataset.dropAfter=String(event.clientY>node.getBoundingClientRect().top+node.getBoundingClientRect().height/2);if(event.dataTransfer)event.dataTransfer.dropEffect='move';return;}
                const member=kind==='conversation' && container && membershipIntent(dragged?.membership,node,container,target.parentElement,event.clientY>node.getBoundingClientRect().top+node.getBoundingClientRect().height/2);
                if(member){event.preventDefault();event.stopPropagation();node.dataset.dropAfter=String(event.clientY>node.getBoundingClientRect().top+node.getBoundingClientRect().height/2);if(event.dataTransfer)event.dataTransfer.dropEffect='move';return;}
                if(dragged?.container) {
                    if(!validMixed(dragged,node) || (dragged.ids || [{kind:dragged.kind,id:dragged.itemId}]).some(item=>item.kind===kind && item.id===itemId))return;
                    event.preventDefault();event.stopPropagation();const rect=node.getBoundingClientRect();node.dataset.dropAfter=String(event.clientY>rect.top+rect.height/2);if(event.dataTransfer)event.dataTransfer.dropEffect='move';return;
                }
                if(!dragged || dragged.kind!==kind || dragged.itemId===itemId || !canReorder(kind,dragged.itemId) || !orderPeers(kind,dragged.itemId).includes(itemId))return;
                if(dragged.ids && !validBatch(dragged,node))return;
                event.preventDefault();const rect=node.getBoundingClientRect();node.dataset.dropAfter=String(event.clientY>rect.top+rect.height/2);if(event.dataTransfer)event.dataTransfer.dropEffect='move';});
            node.addEventListener('dragleave',()=>node.removeAttribute('data-drop-after'));
            node.addEventListener('drop',event=>{if(dropMembership(node,event))return;const source=dragged,after=node.dataset.dropAfter==='true',target=typedNode(node),container=placementContainer(kind,itemId),intent=container && placementIntent(source?.placement,node,container,target.parentElement,after),member=kind==='conversation' && container && membershipIntent(source?.membership,node,container,target.parentElement,after);clearDrag();
                if(intent){event.preventDefault();event.stopPropagation();action(()=>onPlacement(intent.request,{isCurrent:intent.isCurrent}));return;}
                if(member){event.preventDefault();event.stopPropagation();action(()=>onMembership(member.request,{isCurrent:member.isCurrent}));return;}
                if(source?.container){if(validMixed(source,node)){event.preventDefault();event.stopPropagation();action(()=>reorderMixed(source,node,after));}return;}
                if(!source || source.kind!==kind || !canReorder(kind,source.itemId) || !orderPeers(kind,source.itemId).includes(itemId))return;event.preventDefault();event.stopPropagation();
                action(()=>source.ids?reorderBatch(source,node,itemId,after):reorder(kind,source.itemId,itemId,after));});
        }
        async function mutate(key, callback) {
            if(pending.has(key)) return;
            pending.add(key);render();
            try {await callback();}
            finally {pending.delete(key);render();}
        }
        function showMenu(entries, anchor, event) {
            hideHoverCard();closeMenu();menuAnchor = anchor;const capturedScope=actionScope();
            if(anchor.getAttribute('aria-haspopup')==='menu')anchor.setAttribute('aria-expanded','true');
            menu = make('div', 'chat-rail-context');menu.setAttribute('role', 'menu');
            for(const entry of entries) {
                if(!entry) continue;
                if(entry.divider){const line=make('hr','chat-rail-menu-divider');line.setAttribute('role','separator');menu.append(line);continue;}
                if(entry.openIn){workspaceMenu(entry.openIn,menu);continue;}
                if(entry.fork){forkMenu(entry.fork,menu,entry.label);continue;}
                if(entry.children){
                    staticSubmenu(entry.label,entry.icon,entry.children,menu,()=>!capturedScope || sameScope(capturedScope,actionScope()));
                    continue;
                }
                const row = button(entry.label, entry.icon, () => {
                    closeMenu(true);if(capturedScope && !sameScope(capturedScope,actionScope()))return;action(entry.run);
                }, 'chat-rail-menu-item' + (entry.danger ? ' danger' : ''));
                row.setAttribute('role', typeof entry.checked==='boolean'?'menuitemcheckbox':'menuitem');
                if(typeof entry.checked==='boolean')row.setAttribute('aria-checked',String(entry.checked));
                row.disabled = Boolean(entry.disabled);
                if(entry.key){row.dataset.shortcut=entry.key;row.append(make('kbd','',entry.key));}
                menu.append(row);
            }
            const host = searchDialog.open ? searchDialog : doc.body;
            host.append(menu);icons();
            const rect = anchor.getBoundingClientRect(), size = menu.getBoundingClientRect();
            const x = event?.type === 'contextmenu' ? event.clientX : rect.right;
            const y = event?.type === 'contextmenu' ? event.clientY : rect.top;
            const bodyRect = doc.body.getBoundingClientRect();
            const scale = host === doc.body ? bodyRect.width / doc.body.offsetWidth || 1 : 1;
            const left = Math.max(8, Math.min(x, win.innerWidth - size.width - 8));
            const top = Math.max(8, Math.min(y, win.innerHeight - size.height - 8));
            menu.style.left = (left - (host === doc.body ? bodyRect.left : 0)) / scale + 'px';
            menu.style.top = (top - (host === doc.body ? bodyRect.top : 0)) / scale + 'px';
            menu.addEventListener('keydown', event => {
                if(event.key.length===1 && !event.ctrlKey && !event.altKey && !event.metaKey){
                    const shortcut=[...menu.querySelectorAll('[data-shortcut]')].find(node=>node.dataset.shortcut===event.key.toUpperCase());
                    if(shortcut){event.preventDefault();shortcut.click();return;}
                }
                if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
                event.preventDefault();
                const rows = [...menu.querySelectorAll('button')].filter(row => !row.disabled && !row.hidden && !row.closest?.('.chat-rail-open-submenu')), at = rows.indexOf(doc.activeElement);
                rows[event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : (at + (event.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length]?.focus();
            });
            [...menu.querySelectorAll('button')].find(row => !row.disabled && !row.hidden)?.focus();
        }

        function forkMenu(item,parentMenu,label='分叉') {
            const scope={...getForkContext?.()};
            if(!scope?.available || !getForkCapability || !onFork || item.archived)return;
            const current=()=>sameScope(scope,getForkContext?.()) && getForkContext()?.available
                && !(getState().conversations.find(value=>value.id===item.id) || item).archived;
            const trigger=staticSubmenu(label,'git-fork',[{label:'创建聊天分支',icon:'git-fork',disabled:()=>forkBusy(item.id),run:()=>onFork(item)}],parentMenu,current);
            trigger.hidden=true;
            const alive=()=>menu===parentMenu && current();
            getForkCapability(item.id).then(value=>{if(!alive())return;if(!value?.available){trigger.remove();return;}trigger.hidden=false;trigger.disabled=forkBusy(item.id);icons();})
                .catch(()=>{if(alive())trigger.remove();});
        }

        function staticSubmenu(label,iconName,entries,parentMenu,current) {
            const alive=()=>menu===parentMenu && current();
            const trigger=button(label,iconName,()=>openSubmenu(true),'chat-rail-menu-item');
            trigger.setAttribute('role','menuitem');trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');
            const arrow=make('i');arrow.dataset.lucide='chevron-right';trigger.append(arrow);parentMenu.append(trigger);
            let submenu=null,timer;
            const clearTimer=()=>{win.clearTimeout(timer);timer=null;};
            function closeSubmenu(focus=false) {clearTimer();submenu?.remove();submenu=null;trigger.setAttribute('aria-expanded','false');if(focus)trigger.focus();}
            const previous=parentMenu.cleanup;parentMenu.cleanup=()=>{previous?.();closeSubmenu();};
            function openSubmenu(focus=false) {
                clearTimer();if(!alive() || trigger.hidden || trigger.disabled)return;
                if(!submenu) {
                    submenu=make('div','chat-rail-context chat-rail-open-submenu');submenu.setAttribute('role','menu');submenu.setAttribute('aria-label',label);
                    for(const entry of entries){
                        const row=button(entry.label,entry.icon,()=>{
                            if(!alive() || entry.disabled?.())return;
                            closeMenu(true);if(current())action(entry.run);
                        },'chat-rail-menu-item');
                        row.setAttribute('role','menuitem');row.disabled=Boolean(entry.disabled?.());submenu.append(row);
                    }
                    parentMenu.append(submenu);trigger.setAttribute('aria-expanded','true');icons();
                    const rect=trigger.getBoundingClientRect(),bounds=submenu.getBoundingClientRect(),body=doc.body.getBoundingClientRect(),inBody=!searchDialog.open,scale=inBody?body.width/doc.body.offsetWidth || 1:1;
                    const left=rect.right+4+bounds.width<=win.innerWidth-6?rect.right+4:rect.left-bounds.width-4;
                    submenu.style.left=(Math.max(6,Math.min(left,win.innerWidth-bounds.width-6))-(inBody?body.left:0))/scale+'px';
                    submenu.style.top=(Math.max(6,Math.min(rect.top,win.innerHeight-bounds.height-6))-(inBody?body.top:0))/scale+'px';
                    submenu.addEventListener('keydown',event=>{
                        event.stopPropagation();
                        if(event.key==='ArrowLeft'){event.preventDefault();closeSubmenu(true);}
                        else if(event.key==='Escape'){event.preventDefault();closeMenu(true);}
                        else if(event.key==='Tab')closeMenu();
                        else if(['ArrowUp','ArrowDown','Home','End'].includes(event.key)){
                            event.preventDefault();
                            const rows=[...submenu.querySelectorAll('button')].filter(row=>!row.disabled),at=rows.indexOf(doc.activeElement);
                            const next=event.key==='Home'?0:event.key==='End'?rows.length-1:(at+(event.key==='ArrowUp'?-1:1)+rows.length)%rows.length;
                            rows[next]?.focus();
                        }
                    });
                }
                if(focus)[...submenu.querySelectorAll('button')].find(row=>!row.disabled)?.focus();
            }
            trigger.addEventListener('keydown',event=>{if(['ArrowRight','Enter',' '].includes(event.key)){event.preventDefault();event.stopPropagation();openSubmenu(true);}});
            trigger.addEventListener('pointerenter',()=>{clearTimer();timer=win.setTimeout(()=>openSubmenu(),200);});trigger.addEventListener('pointerleave',clearTimer);
            parentMenu.addEventListener('pointermove',event=>{if(submenu && !trigger.contains(event.target) && !submenu.contains(event.target))closeSubmenu();});
            return trigger;
        }

        function workspaceMenu(item,parentMenu) {
            const scope=getOpenTargetContext?.(),sourceProject={...item.local_project},helper=win.ChatOpenTargets || root.ChatOpenTargets;
            let project={...sourceProject};
            if(!scope?.available || !helper || !item.id || !project?.id || !project.path)return;
            const pathKey=value=>{const path=String(value || '').replace(/\\/g,'/').replace(/\/$/,'');return /^(?:[a-z]:|\/\/)/i.test(path)?path.toLowerCase():path;};
            const current=()=>{const next=getOpenTargetContext?.(),state=getState(),selected=state.projects?.find(value=>value.id===sourceProject.id),chat=state.conversations?.find(value=>value.id===item.id) || item;return next?.available && next.api===scope.api && next.owner===scope.owner && next.contextKey===scope.contextKey && selected && pathKey(selected.path)===pathKey(sourceProject.path) && chat.local_project?.id===sourceProject.id && pathKey(chat.local_project.path)===pathKey(sourceProject.path) && chat.managed_worktree_id===item.managed_worktree_id;};
            const alive=()=>menu===parentMenu && current(),controller=new win.AbortController();let key='open-in:'+project.id,eligibilityKey=scope.owner+'\0'+project.id+'\0'+pathKey(project.path);const known=item.managed_worktree_id?null:openInEligibility.get(eligibilityKey);
            const trigger=button('在应用中打开','external-link',()=>openSubmenu(true),'chat-rail-menu-item chat-rail-open-in');trigger.hidden=!(known?.api===scope.api && known.eligible);trigger.disabled=pending.has(key);trigger.setAttribute('role','menuitem');trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');parentMenu.append(trigger);
            let response=null,submenu=null,timer=null,error=null;
            function clearTimer(){if(timer!==null)win.clearTimeout(timer);timer=null;}
            function closeSubmenu(focus=false){clearTimer();submenu?.remove();submenu=null;trigger.setAttribute('aria-expanded','false');if(focus && alive())trigger.focus();}
            const previous=parentMenu.cleanup;parentMenu.cleanup=()=>{previous?.();controller.abort();closeSubmenu();};
            async function choose(target){
                if(!alive() || pending.has(key) || !response?.targets.includes(target))return;
                const expectedRoot=response.root;pending.add(key);closeMenu(true);
                try{const result=await scope.api.call('/projects/'+encodeURIComponent(project.id)+'/workspace/open-in',{method:'POST',refreshToken:false,body:{...helper.selection(target),expected_root:expectedRoot}});
                    if(!current())return;
                    if(result?.project_id!==project.id || pathKey(result.root)!==pathKey(expectedRoot) || result.target_id!==target.id || result.state!==(target.id.startsWith('custom:')?'completed':'requested'))throw new Error('打开结果未确认，请检查目标应用。');
                    notify(result.message || (target.id.startsWith('custom:')?target.label+' 已完成打开请求。':'已请求 '+target.label+' 打开工作目录。'));
                }catch(cause){if(current()){notify([400,403,404,409].includes(cause.status)?cause.message:'打开结果未确认，请检查目标应用。');try{await scope.api.call('/projects/'+encodeURIComponent(project.id)+'/workspace/open-in-targets');}catch(_){}}}
                finally{pending.delete(key);helper.announce(win,scope.owner);}
            }
            function paintSubmenu(){
                if(!submenu || !alive())return;const focused=doc.activeElement,wasInside=submenu.contains(focused);submenu.replaceChildren();const rows=[];
                if(!response || error){const row=button(error?'未能加载应用，重新打开菜单重试':'正在读取可用应用…','',()=>{},'chat-rail-menu-item');row.disabled=true;row.setAttribute('role','menuitem');submenu.append(row);}
                else for(const target of response.targets){const row=button(target.label,'',()=>choose(target),'chat-rail-menu-item');row.setAttribute('role','menuitem');row.disabled=pending.has(key);const image=helper.image(doc,target);if(image)row.prepend(image);submenu.append(row);rows.push(row);}
                const rect=trigger.getBoundingClientRect(),bounds=submenu.getBoundingClientRect(),left=rect.right+4+bounds.width<=win.innerWidth-6?rect.right+4:rect.left-bounds.width-4,bodyRect=doc.body.getBoundingClientRect(),inBody=!searchDialog.open,scale=inBody?bodyRect.width/doc.body.offsetWidth || 1:1;submenu.style.left=(Math.max(6,Math.min(left,win.innerWidth-bounds.width-6))-(inBody?bodyRect.left:0))/scale+'px';submenu.style.top=(Math.max(6,Math.min(rect.top,win.innerHeight-bounds.height-6))-(inBody?bodyRect.top:0))/scale+'px';
                if(wasInside)rows[0]?.focus();
            }
            function openSubmenu(focus=false){clearTimer();if(!alive() || trigger.hidden || trigger.disabled)return;if(!submenu){submenu=make('div','chat-rail-context chat-rail-open-submenu');submenu.setAttribute('role','menu');submenu.setAttribute('aria-label','在应用中打开');trigger.setAttribute('aria-expanded','true');parentMenu.append(submenu);submenu.addEventListener('keydown',event=>{event.stopPropagation();if(event.key==='Escape'){event.preventDefault();closeMenu(true);return;}if(event.key==='ArrowLeft'){event.preventDefault();closeSubmenu(true);return;}if(event.key==='Tab'){closeMenu();return;}const rows=[...submenu.querySelectorAll('button')].filter(row=>!row.disabled),at=rows.indexOf(doc.activeElement),next=event.key==='Home'?0:event.key==='End'?rows.length-1:event.key==='ArrowDown'?(at+1)%rows.length:event.key==='ArrowUp'?(at-1+rows.length)%rows.length:null;if(next!==null){event.preventDefault();rows[next]?.focus();}});paintSubmenu();}if(focus)[...submenu.querySelectorAll('button')].find(row=>!row.disabled)?.focus();}
            trigger.addEventListener('keydown',event=>{if(['ArrowRight','Enter',' '].includes(event.key)){event.preventDefault();event.stopPropagation();openSubmenu(true);}});
            trigger.addEventListener('pointerenter',()=>{clearTimer();timer=win.setTimeout(()=>openSubmenu(),200);});trigger.addEventListener('pointerleave',clearTimer);parentMenu.addEventListener('pointermove',event=>{if(submenu && !trigger.contains(event.target) && !submenu.contains(event.target))closeSubmenu();});
            async function readDirectory(){
                if(item.managed_worktree_id){
                    const value=await scope.api.call('/conversations/'+encodeURIComponent(item.id)+'/worktree-context',{signal:controller.signal});if(!alive())return null;
                    const worktrees=win.ChatWorktrees || root.ChatWorktrees;if(!worktrees)throw new Error('工作树目录尚未确认。');project=worktrees.executionProject(value,item);key='open-in:'+project.id;eligibilityKey=scope.owner+'\0'+project.id+'\0'+pathKey(project.path);
                }
                return scope.api.call('/projects/'+encodeURIComponent(project.id)+'/workspace/open-in-targets',{signal:controller.signal});
            }
            readDirectory().then(value=>{
                if(!alive())return;if(value?.project_id!==project.id || pathKey(value.root)!==pathKey(project.path) || typeof value.eligible!=='boolean')throw new Error('工作目录已变化，请重新打开菜单。');
                response=helper.validate(value);openInEligibility.set(eligibilityKey,{api:scope.api,eligible:value.eligible});if(!value.eligible || !value.targets.length){trigger.remove();closeSubmenu();return;}trigger.hidden=false;paintSubmenu();icons();
            }).catch(cause=>{if(!alive() || cause.name==='AbortError')return;error=cause;if(!trigger.hidden)paintSubmenu();else{trigger.remove();notify(cause.message || '未能加载应用，请重新打开菜单。');}});
        }

        const rename = make('dialog', 'chat-rail-dialog chat-rename-dialog');
        rename.setAttribute('aria-labelledby', id + '-rename');
        const renameTitle = make('h2', '', '重命名');renameTitle.id = id + '-rename';
        const renameHelp = make('p', 'chat-rename-help', '保持简短且易于识别');renameHelp.id = id + '-rename-help';
        const renameForm = make('form');
        const renameInput = make('input', 'chat-rename-input');renameInput.type = 'text';renameInput.maxLength = 80;renameInput.setAttribute('aria-label', '名称');
        const renameError = make('p', 'chat-rail-error');renameError.setAttribute('role', 'alert');renameError.hidden = true;
        const renameActions = make('div', 'chat-rail-dialog-actions');
        const renameCancel = button('取消', '', () => rename.close());
        const renameSave = make('button', 'chat-rail-action primary', '保存');renameSave.type = 'submit';
        renameActions.append(renameCancel, renameSave);renameForm.append(renameInput, renameError, renameActions);rename.append(renameTitle, renameHelp, renameForm);doc.body.append(rename);
        let renameTarget = null, renaming = false;
        function openRename(title, value, key, save, afterSave) {
            const chat = key.startsWith('chat:');
            renameHelp.hidden = !chat;
            renameInput.placeholder = chat ? '添加标题…' : '';
            renameInput.setAttribute('aria-label', chat ? '聊天标题' : '名称');
            if(chat){
                renameInput.removeAttribute('maxlength');
                rename.setAttribute('aria-describedby', renameHelp.id);
            }else{
                renameInput.maxLength = 80;
                rename.removeAttribute('aria-describedby');
            }
            renameTarget = {key, save, afterSave};renameTitle.textContent = title;renameInput.value = value;
            renameError.hidden = true;rename.showModal();renameInput.focus();renameInput.select();
        }
        function renameConversation(item) {
            const chatId = item?.id;
            if(!chatId || !onConversationChange || rename.open || renaming || pending.has('chat:' + chatId)) return false;
            const scope=actionScope();
            closeMenu();openRename('重命名聊天', item.title || '新聊天', 'chat:' + chatId, title=>scope?actionRequest(scope,[chatId],'rename',title):onConversationChange(chatId, {title}));
            return true;
        }
        function runConversationAction(item, actionName) {
            const state=getState(),current=state.currentConversation?.id===state.currentId?state.currentConversation:state.conversations.find(value=>value.id===state.currentId),scope=actionScope();
            if(!isActive() || !scope || !current || current.id!==item?.id || current.archived || !localMember(current)
                || current.local_project && !localMember(current.local_project) || !['archive','pin','read'].includes(actionName)
                || actionName==='read' && (!Number.isSafeInteger(current.read_state_revision) || current.read_state_revision<0)
                || pending.has('chat:'+current.id) || rename.open || renaming)return false;
            const value=actionName==='read'?false:actionName==='archive'?true:!current.pinned,anchor=doc.activeElement;
            closeMenu();
            action(()=>mutate('chat:'+current.id,()=>actionRequest(scope,[current.id],actionName,value,anchor)));
            return true;
        }
        rename.addEventListener('cancel', event => {if(renaming) event.preventDefault();});
        renameForm.addEventListener('submit', async event => {
            event.preventDefault();if(renaming || !renameTarget) return;
            if(renameTarget.key.startsWith('chat:')){
                const target = renameTarget;
                const title = renameInput.value.trim().replace(/\s+/g,' ');
                renameTarget = null;
                rename.close();
                if(!title) return;
                const clipped = title.length > 60 ? title.slice(0,59).replace(/[\uD800-\uDBFF]$/,'').trimEnd() + '…' : title;
                return action(()=>mutate(target.key, ()=>target.save(clipped)));
            }
            const value = renameInput.value.trim();if(!value) {renameInput.focus();return;}
            renaming = true;renameInput.disabled = renameSave.disabled = renameCancel.disabled = true;renameError.hidden = true;
            try {await mutate(renameTarget.key, () => renameTarget.save(value));rename.close();renameTarget.afterSave?.();}
            catch(error) {renameError.textContent = error.message || '名称未能保存，请重试。';renameError.hidden = false;}
            finally {renaming = false;renameInput.disabled = renameSave.disabled = renameCancel.disabled = false;}
        });

        function chatMenu(item, anchor, event, surface='sidebar-more') {
            const busy = pending.has('chat:' + item.id), projects = getState().projects || [];
            if(busy)return;
            const scope=syncSelection(),targets=scope && !searchDialog.open && surface!=='header'?selector.menuTargets(selection,getState().currentId,item.id):[item.id],batch=targets.length>1;
            const selected=targets.map(id=>getState().conversations.find(value=>value.id===id) || (id===item.id?item:null)).filter(Boolean);
            const displayUnread=item.unread===true || item.side_unread===true;
            const read=()=>{
                if(!displayUnread || !onMarkRead || !selected.some(value=>value.side_unread===true))return change({unread:!displayUnread,read_state_revision:item.read_state_revision});
                const roots=selected.filter(value=>value.unread===true);
                return mutate('chat:'+item.id,()=>onMarkRead(selected,()=>!roots.length?Promise.resolve(true):scope?actionRequest(scope,roots.map(value=>value.id),'read',true,anchor):Promise.all(roots.map(value=>onConversationChange(value.id,{unread:false,read_state_revision:value.read_state_revision})))));
            };
            const execute=(action,value)=>actionRequest(scope,targets,action,value,anchor);
            const sectionEntries=()=>{
                const sidebar=sidebarState(),entries=sidebar.sections.filter(group=>!targets.every(id=>sidebar.conversation_sections[id]===group.id)).map(group=>({label:group.name,icon:'list',run:()=>execute('section',group.id)}));
                if(targets.every(id=>sidebar.conversation_sections[id]))entries.push({label:'移回原位置',icon:'undo-2',run:()=>execute('section',null)});
                entries.push({label:'新建分组',icon:'plus',run:()=>openRename('新建分组','','section:new',name=>execute('section',{create_name:name}))});return entries;
            };
            const destinations=projects.filter(project=>selected.every(value=>value.local_project?.id!==project.id));
            const memberScope=membershipScope(),memberRevision=getState().sidebarOrder?.revision,memberIds=selected.map(value=>value.id),memberProjects=selected.map(value=>value.local_project?.id || null);
            const memberCurrent=()=>sameScope(memberScope,membershipScope()) && memberRevision===getState().sidebarOrder?.revision && selected.every((value,index)=>(getState().conversations.find(current=>current.id===value.id) || value).local_project?.id===value.local_project?.id && memberProjects[index]===(value.local_project?.id || null));
            const memberEligible=!!memberScope && selected.length===targets.length && selected.every(value=>localMember(value) && !value.archived && (!value.local_project || localMember(value.local_project)));
            const memberDestinations=memberEligible?destinations.filter(localMember):[];
            const moveMember=projectId=>{
                const captured=projects.find(project=>project.id===projectId),current=()=>{const target=getState().projects?.find(project=>project.id===projectId);return memberCurrent() && (!projectId || localMember(target) && target.path===captured?.path);};
                if(!current())return false;
                const group=[...list.querySelectorAll('.chat-rail-group')].find(node=>node.dataset.groupId===(projectId?'project:'+projectId:'recent')),body=group?.querySelector('.chat-rail-group-items');
                if(searchDialog.open)closeSearch();
                return onMembership({conversation_ids:memberIds,target_project_id:projectId,source:'menu',source_container:null,order_revision:memberRevision,target_visible_items:body && !body.hidden?renderedMixed(body):[],position:{mode:'default',before_thread_id:null}},{returnFocus:anchor,isCurrent:current});
            };
            const change = async patch => {
                if(scope) {
                    if('unread' in patch)return execute('read',!patch.unread);
                    if('pinned' in patch)return execute('pin',patch.pinned);
                    if('archived' in patch)return execute('archive',patch.archived);
                }
                await mutate('chat:' + item.id, () => onConversationChange(item.id, patch));
                if(searchDialog.open) await refreshSearch();
            };
            const desktop=conversationHost();
            const copies=[
                onCopyLink && {label:copyLabel('复制深度链接','Copy deeplink'),icon:'copy',run:()=>onCopyLink(item)},
                onCopy && {label:copyLabel('复制为 Markdown','Copy as Markdown'),icon:'copy',run:()=>onCopy(item,'markdown')},
                onCopy && {label:copyLabel('复制工作目录','Copy working directory'),icon:'copy',disabled:()=>!(options.canCopyDirectory?.(item) ?? item.local_project?.path),run:()=>onCopy(item,'directory')}
            ].filter(Boolean);
            const canOpenWindow=()=>isActive() && localMember(item) && (!item.local_project || localMember(item.local_project)) &&
                /^[a-f0-9]{32}$/.test(item.id) && desktop===conversationHost() &&
                desktop?.conversationWindows===true && typeof desktop.openConversationWindow==='function';
            const entries = [
                !batch && canOpenWindow() && {label:'在新窗口打开',icon:'external-link',run:async()=>{
                    if(!canOpenWindow())return;
                    const result=await desktop.openConversationWindow(item.id);
                    if(result?.opened!==true || result.conversation_id!==item.id)throw new Error('对话窗口未能打开，请重试。');
                }},
                !batch && ['header','context-menu'].includes(surface) && onFork && !item.archived && {fork:item},
                surface==='header' && canOpenNewSide?.(item.id) && {label:'新建侧边聊天',icon:'messages-square',run:()=>canOpenNewSide(item.id) && onOpenNewSide()},
                !batch && onOpenSavedSides && canOpenSavedSides?.(item.id) && {label:'已保存的侧边聊天',icon:'messages-square',run:()=>canOpenSavedSides(item.id) && onOpenSavedSides()},
                !batch && onConversationChange && {label:'重命名', icon:'pencil', disabled:busy, run:()=>renameConversation(item)},
                !batch && (copies.length>1?{label:copyLabel('复制','Copy'),icon:'copy',children:copies}:copies[0]),
                onConversationChange && Number.isSafeInteger(item.read_state_revision) && {label:displayUnread?'标为已读':'标为未读',icon:displayUnread?'mail-open':'mail',disabled:busy,run:read},
                onConversationChange && {label:item.pinned ? '取消置顶' : '置顶', icon:'pin', disabled:busy, run:()=>change({pinned:!item.pinned})},
                (scope || onSidebarChange) && {label:'移动到分组',icon:'list',run:()=>scope?showMenu(sectionEntries(),anchor):sectionMenu('conversation',item.id,anchor)},
                ...(!batch?orderMenu('conversation',item.id):[]),
                memberEligible && memberDestinations.length>0 && {label:'移至项目',icon:'folder-input',run:()=>showMenu(memberDestinations.map(project=>({label:project.name,icon:'folder',run:()=>moveMember(project.id)})),anchor)},
                memberEligible && selected.every(value=>value.local_project) && {label:batch?'从项目中移除':`从“${selected[0].local_project.name}”中移除`,icon:'messages-square',run:()=>moveMember(null)},
                !memberScope && scope && (destinations.length || selected.every(value=>value.local_project)) && {label:'移动到项目',icon:'folder-input',run:()=>showMenu([
                    ...destinations.map(project=>({label:project.name,icon:'folder',run:()=>execute('project',project.id)})),
                    selected.every(value=>value.local_project) && {label:'移出项目',icon:'messages-square',run:()=>execute('project',null)}],anchor)},
                !memberScope && !scope && onMove && (projects.some(project=>project.id !== item.local_project?.id) || item.local_project) && {label:'移动到项目', icon:'folder-input', disabled:busy, run:()=>showMenu([
                    ...projects.filter(project=>project.id !== item.local_project?.id).map(project=>({label:project.name,icon:'folder',run:()=>mutate('chat:' + item.id,()=>onMove(item.id,project.id))})),
                    item.local_project && {label:'移出项目',icon:'messages-square',run:()=>mutate('chat:' + item.id,()=>onMove(item.id,null))}
                ], anchor)},
                !batch && getOpenTargetContext && item.id && item.local_project?.path && {openIn:item},
                onConversationChange && {label:item.archived ? '恢复聊天' : '归档', icon:item.archived ? 'archive-restore' : 'archive', disabled:busy, run:()=>change({archived:!item.archived})},
                (batch ? options.onBatchDelete && scope?.deleteAvailable && selected.length===targets.length && selected.every(value=>localMember(value) && (!value.local_project || localMember(value.local_project))) : onDelete) && {label:'删除',icon:'trash-2',danger:true,disabled:busy,run:()=>{
                    if(searchDialog.open) closeSearch();
                    return mutate('chat:' + item.id,()=>batch ? options.onBatchDelete(selected.map(({id,title})=>({id,title})),{
                        anchor,isCurrent:()=>sameScope(scope,actionScope()) && actionScope()?.deleteAvailable===true
                    }) : onDelete(item.id));
                }}
            ].filter(Boolean);
            if(surface==='context-menu' && !batch){
                const byLabel=label=>entries.find(entry=>entry.label===label);
                const named=(entry,label,key)=>entry && {...entry,label,key};
                const projectItems=memberEligible?memberDestinations.map(project=>({label:project.name,icon:'folder',run:()=>moveMember(project.id)})):[];
                if(memberEligible && item.local_project)projectItems.push({label:'移出项目',icon:'folder-minus',run:()=>moveMember(null)});
                const projectMenu=projectItems.length?{label:'项目',icon:'folder-input',children:projectItems}:named(byLabel('移动到项目'),'项目');
                const section=scope?{label:'分区',icon:'list',children:sectionEntries()}:named(byLabel('移动到分组'),'分区');
                const fork=entries.find(entry=>entry.fork);
                let openWindow=named(byLabel('在新窗口打开'),'在新窗口中打开','W');
                if(!openWindow && !desktop && /^[a-f0-9]{32}$/.test(item.id))openWindow={label:'在新标签页中打开',key:'W',icon:'external-link',run:()=>win.open('/?conversation='+encodeURIComponent(item.id),'_blank','noopener')};
                const groups=[
                    [named(byLabel('重命名'),'重命名','R'),named(byLabel(item.pinned?'取消置顶':'置顶'),item.pinned?'取消置顶':'置顶','P'),named(byLabel(displayUnread?'标为已读':'标为未读'),displayUnread?'标记为已读':'标记为未读','U'),projectMenu,section],
                    [fork && {...fork,label:'创建聊天分支'},byLabel('已保存的侧边聊天')],
                    [byLabel('复制') || (copies.length===1 && copies[0]),entries.find(entry=>entry.openIn)],
                    [openWindow,...orderMenu('conversation',item.id)],
                    [named(byLabel(item.archived?'恢复聊天':'归档'),item.archived?'恢复聊天':'归档','A'),named(byLabel('删除'),'永久删除')]
                ].map(group=>group.filter(Boolean)).filter(group=>group.length);
                showMenu(groups.flatMap((group,index)=>index?[{divider:true},...group]:group),anchor,event);
            }else if(entries.length)showMenu(entries,anchor,event);
        }
        function projectMenu(project, anchor, event, rowContext=false) {
            const busy = pending.has('project:' + project.id);
            if(busy)return;
            const scope=projectScope();
            showMenu([
                onSidebarChange && {label:sidebarState().project_sections[project.id]==='pinned'?'取消置顶':'置顶',icon:'pin',key:'P',run:()=>changeSection('project',project.id,sidebarState().project_sections[project.id]==='pinned'?null:'pinned')},
                !rowContext && onWorktrees && canWorktrees?.() && {label:'Worktrees',icon:'git-branch',disabled:busy,run:()=>onWorktrees(project)},
                (scope || onProjectChange) && {label:'编辑',icon:'settings',key:'E',disabled:busy,run:()=>{
                    if(scope && !sameScope(scope,projectScope()))return;
                    openRename('重命名项目', project.name, 'project:' + project.id, name=>name===project.name?true:scope?projectActionRequest(scope,project,'rename',name,anchor):onProjectChange(project.id,{name}),()=>restoreProjectFocus(scope,project.id,anchor));
                }},
                onSidebarChange && {label:'分区',icon:'list',run:()=>sectionMenu('project',project.id,anchor)},
                getOpenTargetContext?.()?.available && localMember(project) && {label:'在资源管理器中打开',key:'O',icon:'folder-open',run:()=>getOpenTargetContext().api.call('/projects/'+encodeURIComponent(project.id)+'/workspace/show-folder',{method:'POST',body:{expected_root:project.path}})},
                onArchiveProjectChats && scope && {label:'归档聊天',key:'A',icon:'archive',run:()=>onArchiveProjectChats(project,scope,anchor)},
                ...(rowContext?[]:orderMenu('project',project.id)),
                (scope || onRemoveProject) && {label:'移除项目',icon:'folder-minus',disabled:busy,run:()=>scope?projectActionRequest(scope,project,'remove',null,anchor):mutate('project:' + project.id,()=>onRemoveProject(project.id))}
            ], anchor, event);
        }
        function context(node, trigger, callback, returnFocus=trigger) {
            const open=event=>{
                event.preventDefault();callback(trigger,event);
                if(menu)menu.contextReturnFocus=returnFocus;
            };
            node.addEventListener('contextmenu',open);
            node.addEventListener('keydown', event => {
                if(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))open(event);
            });
        }
        let hoverCard=null,hoverTimer;
        function hideHoverCard() {
            win.clearTimeout(hoverTimer);hoverCard?.remove();hoverCard=null;
        }
        function showHoverCard(row,item) {
            hideHoverCard();
            hoverTimer=win.setTimeout(()=>{
                if(menu || !row.isConnected)return;
                const card=make('aside','chat-rail-hover-card');
                card.setAttribute('role','tooltip');
                const top=make('div','chat-rail-hover-head');
                const device=icon('monitor');
                device.setAttribute('aria-label',item.last_task_execution_scope==='other_device'?'其他设备':'此计算机');
                top.append(make('strong','',item.title || '新聊天'),device);
                const age=Math.max(0,(Date.now()-Number(item.updated_at))/1000);
                if(Number.isFinite(age) && item.updated_at)top.append(make('small','',age<60?'刚刚':age<3600?Math.floor(age/60)+' 分钟前':age<86400?Math.floor(age/3600)+' 小时前':Math.floor(age/86400)+' 天前'));
                card.append(top);
                function detail(symbol,value){const line=make('div','chat-rail-hover-detail');line.append(icon(symbol),make('span','',value));card.append(line);}
                if(item.local_project?.name)detail('folder',item.local_project.name);
                const plans=item.sidebar_schedules || [],plan=plans[0];
                if(plan){
                    const date=new Date(plan.next_run_at);
                    if(Number.isFinite(+date)){
                        const zone={timeZone:plan.timezone},day=value=>value.toLocaleDateString('zh-CN',zone);
                        const now=new Date(),tomorrow=new Date(now.getTime()+86400000);
                        const label=day(date)===day(now)?'今天':day(date)===day(tomorrow)?'明天':date.toLocaleDateString('zh-CN',{...zone,month:'short',day:'numeric'});
                        detail('clock','下次运行：'+label+' '+date.toLocaleTimeString('zh-CN',{...zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'})+(plans.length>1?' · 共 '+plans.length+' 个安排':''));
                    }
                }
                doc.body.append(card);hoverCard=card;icons();
                const pos=row.getBoundingClientRect(),box=card.getBoundingClientRect(),body=doc.body.getBoundingClientRect(),scale=body.width/doc.body.offsetWidth || 1;
                card.style.left=(Math.max(6,Math.min(pos.right+4,win.innerWidth-box.width-6))-body.left)/scale+'px';
                card.style.top=(Math.max(6,Math.min(pos.top,win.innerHeight-box.height-6))-body.top)/scale+'px';
            },360);
        }
        // Opening a recent chat can move it to the top while the shortcut is held.
        let cycle = null;
        function resetCycle() {cycle = null;}
        function releaseCycle(event) {
            if(!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey)resetCycle();
        }
        function cycleSidebar(offset) {
            if(menu || !list.isConnected || list.closest('[inert]'))return false;
            const visible = new Map();
            let activeId;
            for(const button of list.querySelectorAll('.chat-rail-chat')) {
                if(button.disabled || !button.getClientRects().length || win.getComputedStyle(button).visibility !== 'visible')continue;
                const chatId = button.parentElement.dataset.conversationId;
                visible.set(chatId, button);
                if(button.getAttribute('aria-current') === 'page')activeId = chatId;
            }
            if(!cycle || cycle.ids.length !== visible.size || !cycle.ids.every(id=>visible.has(id))) {
                cycle = {ids:[...visible.keys()], current:activeId};
            }
            const index = cycle.ids.indexOf(cycle.current);
            const nextId = cycle.ids[index < 0 ? (offset > 0 ? 0 : cycle.ids.length - 1) : index + offset];
            const target = visible.get(nextId);
            if(!target)return false;
            cycle.current = nextId;
            target.scrollIntoView({block:'nearest',inline:'nearest'});
            target.click();
            return true;
        }
        function appendChat(item, target, currentId) {
            const row = make('div', 'chat-rail-row' + (item.id === currentId ? ' active' : ''));row.dataset.conversationId = item.id;
            row.dataset.orderKind='conversation';row.dataset.orderId=item.id;
            reorderDrag(row,'conversation',item.id);
            const main = button(item.title || '新聊天', '', event=>{
                if(syncSelection()) {
                    const orderedIds=[...target.children].filter(node=>node.dataset?.conversationId && !node.hidden).map(node=>node.dataset.conversationId);
                    selection=selector.select(selection,{currentId:getState().currentId,orderedIds,targetId:item.id,extendSelection:event.shiftKey});paintSelection();
                    if(selection.preventNavigation){event.preventDefault();event.stopPropagation();return;}
                }
                return action(()=>onOpen(item.id));
            }, 'chat-rail-chat');
            const title = main.firstElementChild;
            title?.addEventListener('dblclick', event=>{
                if(!event.defaultPrevented && !event.shiftKey && !event.ctrlKey && !event.metaKey &&
                        item.id === getState().currentId && selection.selectedIds.size <= 1) renameConversation(item);
            });
            let description = item.title || '新聊天';if(item.id === currentId) main.setAttribute('aria-current', 'page');
            const foreign=item.last_task_execution_scope==='other_device';
            const terminal=['completed','cancelled','interrupted','failed','plan_ready'];
            const projected=foreign ? item.last_task_display_status || (terminal.includes(item.last_task_status)?item.last_task_status:'sync_pending') : item.last_task_status;
            const displayStatus=foreign && !terminal.includes(projected) ? 'sync_pending' : projected;
            const reason=!foreign && ['input','approval'].includes(item.sidebar_attention_reason)?item.sidebar_attention_reason:null;
            const hideInput=reason==='input' && item.id===currentId;
            const status=hideInput && displayStatus==='waiting_input'?null:displayStatus==='sync_pending'?['状态待同步','monitor']:TASK_STATUS.get(displayStatus);
            const unread=item.unread===true && Number.isSafeInteger(item.read_state_revision) && item.read_state_revision>=0 || item.side_unread===true;
            const sideWorking=item.side_active===true;
            const kind=reason && !hideInput?reason:sideWorking?'working':status?displayStatus==='failed'?'error':!foreign && ['running','cancelling'].includes(displayStatus)?'working':'legacy':unread?'unread':null;
            if(kind) {
                const label=kind==='input'?'需要输入':kind==='approval'?'需要批准':kind==='unread'?'未读':sideWorking?'旁聊正在进行':status[0];
                const indicator=make('span','chat-rail-task-status'+(kind==='input'||kind==='approval'?' is-pill':kind==='working'?' is-spinning':''));
                indicator.dataset.status=kind==='unread'?'unread':sideWorking && kind==='working'?'running':displayStatus || reason;indicator.dataset.indicator=kind;
                indicator.setAttribute('role',kind==='working'?'status':'img');indicator.title=label;indicator.setAttribute('aria-label',label);
                if(kind==='unread') {const dot=make('span','chat-rail-unread');dot.setAttribute('aria-hidden','true');indicator.append(dot);}
                else if(kind==='working') {const spin=make('span','chat-rail-status-spin');spin.append(statusIcon(kind));indicator.append(spin);watchSpinner(spin);}
                else if(kind==='error')indicator.append(statusIcon(kind));
                else if(kind==='input'||kind==='approval')indicator.textContent=label;
                else indicator.append(icon(status[1]));
                main.append(indicator);description+=' · '+label;
            }
            if(unread && kind!=='unread')description+=' · 未读';
            if(!kind && item.sidebar_schedules?.length){const clock=make('span','chat-rail-task-status');clock.append(icon('clock'));clock.setAttribute('aria-label','定时聊天');main.append(clock);description+=' · 定时聊天';}
            main.title=description;main.setAttribute('aria-label',description);
            row.addEventListener('mouseenter',()=>showHoverCard(row,item));
            row.addEventListener('mouseleave',hideHoverCard);
            main.addEventListener('focus',()=>showHoverCard(row,item));
            main.addEventListener('blur',hideHoverCard);
            row.append(main);
            if(onConversationChange || onMove || onMembership || onDelete || onCopyLink) {
                const more = button('', 'ellipsis', event => {event.stopPropagation();chatMenu(item,more,event);}, 'chat-rail-more');
                more.setAttribute('aria-label', '聊天选项：' + (item.title || '新聊天'));more.setAttribute('aria-haspopup','menu');row.append(more);context(row, more, (anchor,event)=>chatMenu(item,anchor,event,'context-menu'),main);
            }
            if(!item.archived && onConversationChange && localMember(item) && (!item.local_project || localMember(item.local_project))){
                const controls=make('div','chat-rail-row-actions');
                for(const [kind,label,value,patch] of [['pin',item.pinned?'取消置顶':'置顶聊天',!item.pinned,'pinned'],['archive','归档聊天',true,'archived']]){
                    const trigger=button('',kind,event=>{
                        event.stopPropagation();
                        const scope=actionScope();
                        return action(()=>mutate('chat:'+item.id,()=>scope?actionRequest(scope,[item.id],kind,value,trigger):onConversationChange(item.id,{[patch]:value})));
                    },'chat-rail-more');
                    trigger.title=label;trigger.setAttribute('aria-label',label);controls.append(trigger);
                }
                row.append(controls);
            }
            if(pending.has('chat:' + item.id)) row.setAttribute('aria-busy','true');target.append(row);
        }
        function section(key, name, items, project, state, target=list) {
            const group = make('section','chat-rail-group');group.dataset.groupId = key;
            if(project){group.dataset.orderKind='project';group.dataset.orderId=project.id;}
            const head = make('div','chat-rail-group-head');
            const collapsed = Boolean(folds[key]?.collapsed);
            const toggle = button(name, project ? 'folder' : '', () => {
                folds[key] = {...folds[key], collapsed:!collapsed};saveFolds();render();
                [...list.querySelectorAll('.chat-rail-group')].find(node=>node.dataset.groupId===key)?.querySelector('.chat-rail-group-toggle')?.focus();
            }, 'chat-rail-group-toggle');
            toggle.setAttribute('aria-expanded', String(!collapsed));toggle.append(icon(collapsed ? 'chevron-right' : 'chevron-down'));
            if(project) toggle.title = project.path;
            head.append(toggle);
            if(key==='recent' || key==='pinned')sortButton(head,key==='pinned'?'pinned':'chats');
            if(project) {
                reorderDrag(head,'project',project.id);
                if(pending.has('project:' + project.id))head.setAttribute('aria-busy','true');
                const more = button('', 'ellipsis', event=>{event.stopPropagation();projectMenu(project,more,event);}, 'chat-rail-more');more.setAttribute('aria-label','项目选项：' + name);more.setAttribute('aria-haspopup','menu');
                const start=button('','square-pen',event=>{event.stopPropagation();return action(()=>onNew(project));},'chat-rail-more chat-rail-project-new');
                start.title='新聊天';start.setAttribute('aria-label','在'+name+'中新建聊天');start.disabled=Boolean(state.creating);
                if(state.draftProjectId===project.id)head.dataset.selected='true';
                head.append(more,start);context(head, more, (anchor,event)=>projectMenu(project,anchor,event,true),toggle);
            }
            const body = make('div','chat-rail-group-items');body.hidden = collapsed;
            if(project)membershipTarget(group);else placementTarget(group,key==='recent'?'chats':key,body);
            if(key==='pinned' && mixedOrder('pinned')){body.dataset.orderContainer='pinned';items=orderedEntries('pinned',[],items).map(entry=>entry.value);}
            const expanded = folds[key]?.expanded || items.findIndex(item=>item.id === state.currentId) >= 5;
            (expanded ? items : items.slice(0,5)).forEach(item=>appendChat(item,body,state.currentId));
            if(project && !items.length)body.append(make('div','chat-rail-empty','暂无聊天'));
            if(items.length > 5) body.append(button(expanded ? '收起' : '展开显示', '', ()=>{
                folds[key] = {...folds[key], expanded:!expanded};saveFolds();render();
            },'chat-rail-show-more'));
            if(key === 'recent' && state.hasMore && onLoadMore) {
                const more = button(loadingMore ? '正在加载…' : '加载更多聊天','',()=>action(async()=>{
                    if(loadingMore) return;
                    folds[key] = {...folds[key], expanded:true};saveFolds();
                    loadingMore = true;render();
                    try {await onLoadMore();}
                    finally {loadingMore = false;render();}
                }),'chat-rail-show-more');
                more.disabled = loadingMore;body.append(more);
            }
            group.append(head, body);target.append(group);
        }
        function collection(id,name,projects,chats,state,custom=false) {
            const group=make('section','chat-rail-collection'),head=make('div','chat-rail-section-head'),body=make('div');group.dataset.sectionId=id;
            const collapsed=Boolean(folds['section:'+id]?.collapsed),toggle=button(name,'',()=>{
                folds['section:'+id]={collapsed:!collapsed};saveFolds();render();
                [...list.querySelectorAll('.chat-rail-collection')].find(node=>node.dataset.sectionId===id)?.querySelector('.chat-rail-collection-toggle')?.focus();
            },'chat-rail-collection-toggle');
            toggle.setAttribute('aria-expanded',String(!collapsed));toggle.append(icon(collapsed?'chevron-right':'chevron-down'));head.append(toggle);body.hidden=collapsed;
            if(id==='pinned')sortButton(head,'pinned');
            if(custom && onSidebarChange){const more=button('','ellipsis',()=>showMenu([
                {label:'重命名分组',icon:'pencil',run:()=>openRename('重命名分组',name,'section:'+id,async value=>{const next=sidebarState();next.sections.find(item=>item.id===id).name=value;await onSidebarChange(next);})},
                {label:'上移',icon:'arrow-up',disabled:sidebarState().sections[0]?.id===id,run:async()=>{const next=sidebarState(),index=next.sections.findIndex(item=>item.id===id);if(index>0){[next.sections[index-1],next.sections[index]]=[next.sections[index],next.sections[index-1]];await onSidebarChange(next);render();}}},
                {label:'下移',icon:'arrow-down',disabled:sidebarState().sections.at(-1)?.id===id,run:async()=>{const next=sidebarState(),index=next.sections.findIndex(item=>item.id===id);if(index>=0&&index<next.sections.length-1){[next.sections[index+1],next.sections[index]]=[next.sections[index],next.sections[index+1]];await onSidebarChange(next);render();}}},
                {label:'移除分组',icon:'x',run:async()=>{const next=sidebarState();next.sections=next.sections.filter(item=>item.id!==id);for(const map of [next.project_sections,next.conversation_sections])for(const key of Object.keys(map))if(map[key]===id)delete map[key];await onSidebarChange(next);render();}}
            ],more),'chat-rail-more');more.setAttribute('aria-label','分组选项：'+name);head.append(more);}
            const container=custom?'custom:'+id:id;
            placementTarget(group,container,body);
            if(mixedOrder(container))body.dataset.orderContainer=container;
            for(const entry of orderedEntries(container,projects,chats)) {
                if(entry.kind==='project'){const item=entry.value;section('project:'+item.project.id,item.project.name,item.items,item.project,state,body);}
                else appendChat(entry.value,body,state.currentId);
            }
            group.append(head,body);list.append(group);
        }
        function render() {
            hideHoverCard();
            syncSelection();
            clearDrag();
            clearSpinners();
            const state = getState(), scrollTop = list.scrollTop;
            const groups = groupsFor(state);list.replaceChildren();
            if(trayHost?.updateTrayConversations) {
                const timestamp=value=>typeof value==='number'?value:Date.parse(value) || 0;
                const recent=(state.conversations || []).filter(item=>!item.pinned).sort((a,b)=>timestamp(b.updated_at)-timestamp(a.updated_at));
                const rows=[...groups.pinned,...recent]
                    .filter(trayEligible).slice(0,1000).map(item=>({id:item.id,title:String(item.title || '新聊天'),project:String(item.local_project?.name || ''),
                        pinned:!!item.pinned,unread:!!item.unread,running:item.last_task_execution_scope!=='other_device' && ['running','cancelling'].includes(item.last_task_status)}));
                const encoded=JSON.stringify(rows);
                if(lastTraySnapshot!==encoded){trayHost.updateTrayConversations(rows);lastTraySnapshot=encoded;}
            }
            if(groups.pinnedProjects.length)collection('pinned','置顶',groups.pinnedProjects,groups.pinned,state);
            else if(groups.pinned.length) section('pinned','置顶',groups.pinned,null,state);
            else if(placementScope()) {
                const empty=make('div','chat-rail-empty-drop');empty.hidden=true;empty.dataset.emptyPinned='true';empty.setAttribute('aria-label','置顶');placementTarget(empty,'pinned',empty);list.append(empty);
            }
            for(const group of groups.custom)collection(group.section.id,group.section.name,group.projects,group.items,state,true);
            if(groups.projects.length || onAddProject) {
                const heading = make('div','chat-rail-section-head');const collapsed=Boolean(folds.projects?.collapsed);
                const toggle=button('项目','',()=>{folds.projects={collapsed:!collapsed};saveFolds();render();list.querySelector('.chat-rail-projects-toggle')?.focus();},'chat-rail-collection-toggle chat-rail-projects-toggle');
                toggle.setAttribute('aria-expanded',String(!collapsed));toggle.append(icon(collapsed?'chevron-right':'chevron-down'));heading.append(toggle);
                placementTarget(heading,'projects',list);
                if(onAddProject) {const add = button('', 'folder-plus', ()=>action(onAddProject),'chat-rail-add-project');add.setAttribute('aria-label','添加项目');heading.append(add);}
                if(onSidebarChange){const add=button('','list-plus',()=>openRename('新建分组','','section:new',async name=>{const next=sidebarState();next.sections.push({id:'section-'+(root.crypto?.randomUUID?.() || Date.now().toString(36)),name});await onSidebarChange(next);}),'chat-rail-add-project');add.setAttribute('aria-label','新建分组');heading.append(add);}
                list.append(heading);
                if(!collapsed)groups.projects.forEach(group=>section('project:' + group.project.id,group.project.name,group.items,group.project,state));
            }
            section('recent','最近',groups.recent,null,state);
            paintSelection();icons();list.scrollTop = scrollTop;
        }

        const searchDialog = make('dialog','chat-search-dialog');searchDialog.setAttribute('aria-label','搜索聊天');
        const searchHead = make('div','chat-search-head');searchHead.append(icon('search'));
        const searchInput = make('input','chat-search-input');searchInput.type = 'search';searchInput.placeholder = '搜索聊天';searchInput.autocomplete = 'off';searchInput.setAttribute('aria-label','搜索聊天');searchInput.setAttribute('role','combobox');searchInput.setAttribute('aria-expanded','true');searchInput.setAttribute('aria-controls',id + '-results');searchInput.setAttribute('aria-autocomplete','list');
        searchHead.append(searchInput, button('', 'x', ()=>closeSearch(), 'chat-search-close'));searchHead.lastChild?.setAttribute('aria-label','关闭搜索');
        const searchStatus = make('p','chat-search-status');searchStatus.setAttribute('role','status');
        const resultList = make('div','chat-search-results');resultList.id = id + '-results';resultList.setAttribute('role','listbox');
        const searchMore = button('加载更多聊天','',()=>refreshSearch(true),'chat-rail-show-more');searchMore.hidden=true;
        const quickActions = make('div','chat-search-quick-actions');
        const newChat = button('新聊天','square-pen',()=>{closeSearch();action(()=>onNew(null));});
        quickActions.append(make('span','chat-search-section-label','快捷操作'),newChat);
        if(onAddProject) quickActions.append(button('打开文件夹','folder-open',()=>{closeSearch();action(onAddProject);}));
        if(onConversationChange) quickActions.append(button('查看已归档聊天','archive',()=>openSearch({archived:!archived}),'chat-search-archive-toggle'));
        searchDialog.append(searchHead, searchStatus, resultList, searchMore, quickActions);doc.body.append(searchDialog);
        function closeSearch() {
            searchRevision++;clearTimeout(searchTimer);closeMenu();searchDialog.close();
            if(restoreFocus?.isConnected) restoreFocus.focus();restoreFocus = null;
        }
        function highlight(index) {
            resultIndex = Math.max(0, Math.min(index, results.length - 1));
            [...resultList.children].forEach((row, n)=>row.setAttribute('aria-selected',String(n === resultIndex)));
            const row = resultList.children[resultIndex];
            if(row) {searchInput.setAttribute('aria-activedescendant',row.id);row.scrollIntoView({block:'nearest'});}
            else searchInput.removeAttribute('aria-activedescendant');
        }
        async function selectResult(index) {
            const item = results[index];if(!item) return;
            closeSearch();await action(()=>item.match_message_id ? onOpen(item.id,item.match_message_id) : onOpen(item.id));
        }
        function renderSearch() {
            resultList.replaceChildren();
            results.forEach((item,n)=>{
                const row = make('div','chat-search-result');row.id = id + '-result-' + n;row.setAttribute('role','option');row.tabIndex = -1;
                const main = button('', '', ()=>selectResult(n),'chat-search-result-main');main.tabIndex = -1;
                const copy=make('span','chat-search-copy'), heading=make('span','chat-search-result-heading');
                heading.append(make('span','chat-search-title',item.title || '新聊天'),make('span','chat-search-project',item.local_project?.name || ''));copy.append(heading);
                if(item.match_snippet) copy.append(make('span','chat-search-snippet',item.match_snippet));
                main.append(copy);
                if(n < 9) main.append(make('kbd','','Alt+' + (n + 1)));row.append(main);
                if(onConversationChange) {
                    const more = button('', 'ellipsis',event=>{event.stopPropagation();chatMenu(item,more,event);},'chat-search-result-more');
                    more.setAttribute('aria-label','聊天选项：' + (item.title || '新聊天'));more.setAttribute('aria-haspopup','menu');
                    row.append(more);context(row,more,(anchor,event)=>chatMenu(item,anchor,event,'context-menu'));
                }
                row.addEventListener('mousemove',()=>highlight(n));resultList.append(row);
            });
            searchStatus.textContent = results.length ? (archived ? '已归档聊天' : '聊天') : '没有找到聊天';
            const toggle = quickActions.querySelector('.chat-search-archive-toggle');
            if(toggle) toggle.querySelector('span').textContent = archived ? '返回最近聊天' : '查看已归档聊天';
            searchMore.hidden=!searchHasMore;searchMore.disabled=searchLoading;
            highlight(resultIndex);icons();
        }
        async function refreshSearch(append=false) {
            if(append && (searchLoading || !searchHasMore)) return;
            const revision = ++searchRevision, query = searchInput.value.trim();
            searchLoading=true;searchMore.disabled=true;
            searchStatus.textContent = '正在搜索…';
            try {
                const value = search ? await search(query,{archived,offset:append ? results.length : 0,limit:40}) : (getState().conversations || []).filter(item=>Boolean(item.archived)===archived && String(item.title || '').toLocaleLowerCase().includes(query.toLocaleLowerCase()));
                if(revision !== searchRevision || !searchDialog.open) return;
                const page = Array.isArray(value) ? value : value?.conversations || [];
                results = append ? [...new Map([...results,...page].map(item=>[item.id,item])).values()] : page;
                searchHasMore=value?.has_more === true;searchLoading=false;if(!append) resultIndex=0;renderSearch();
            } catch(error) {
                if(revision !== searchRevision || !searchDialog.open) return;
                searchLoading=false;searchMore.disabled=false;
                if(!append) {results=[];searchHasMore=false;searchMore.hidden=true;resultList.replaceChildren();highlight(0);}
                searchStatus.textContent = error.message || '搜索失败，请重试。';
            }
        }
        async function openSearch({archived:showArchived}={}) {
            if(!isActive()) return;
            const nextArchived=showArchived===undefined ? searchDialog.open && archived : Boolean(showArchived);
            if(searchDialog.open && nextArchived===archived) {searchInput.focus();return;}
            closeMenu();clearTimeout(searchTimer);
            if(!searchDialog.open) restoreFocus = doc.activeElement;
            archived = nextArchived;searchInput.value = '';searchInput.placeholder = archived ? '搜索已归档聊天' : '搜索聊天';
            results=[];searchHasMore=false;searchLoading=false;resultIndex=0;renderSearch();
            if(!searchDialog.open) searchDialog.showModal();searchInput.focus();await refreshSearch();
        }
        searchInput.addEventListener('input',()=>{
            clearTimeout(searchTimer);searchRevision++;results=[];searchHasMore=false;searchLoading=false;searchMore.hidden=true;resultList.replaceChildren();highlight(0);
            searchStatus.textContent='正在搜索…';searchTimer = setTimeout(refreshSearch,150);
        });
        searchInput.addEventListener('keydown',event=>{
            if(event.defaultPrevented || event.isComposing || event.keyCode===229)return;
            if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeSearch();}
            else if(event.key === 'ArrowDown' || event.key === 'ArrowUp') {event.preventDefault();highlight(resultIndex + (event.key === 'ArrowUp' ? -1 : 1));}
            else if(event.key === 'Enter') {event.preventDefault();selectResult(resultIndex);}
            else if(event.altKey && /^[1-9]$/.test(event.key)) {event.preventDefault();selectResult(Number(event.key)-1);}
        });
        searchDialog.addEventListener('cancel',event=>{event.preventDefault();closeSearch();});
        searchDialog.addEventListener('click',event=>{if(event.target===searchDialog) closeSearch();});
        function outside(event) {resetCycle();if(menu && !menu.contains(event.target) && !menuAnchor?.contains(event.target)) closeMenu();}
        function keyboard(event) {
            if(!isActive() || event.defaultPrevented || event.isComposing || event.keyCode===229)return;
            const matches=win.AgentSettings?.matchesShortcut;
            const searchKey=matches?matches('search',event):!event.repeat && !event.altKey && !event.shiftKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase()==='k';
            if(searchKey && !event.target?.closest?.('dialog[open]')){event.preventDefault();openSearch();}
            else if(event.key === 'Escape' && menu) {event.preventDefault();event.stopPropagation();closeMenu(true,menu.contextReturnFocus || menuAnchor);}
        }
        doc.addEventListener('pointerdown',outside);doc.addEventListener('keydown',keyboard);
        doc.addEventListener('keyup',releaseCycle);win.addEventListener?.('blur',resetCycle);
        const unsubscribeOpenTargets=(win.ChatOpenTargets || root.ChatOpenTargets)?.subscribe(win,()=>getOpenTargetContext?.()?.owner,()=>closeMenu());win.addEventListener?.('pagehide',closeMenu);
        options.searchTrigger?.addEventListener('click',openSearch);
        const newHandler = ()=>action(()=>onNew(null));options.newTrigger?.addEventListener('click',newHandler);
        const stopTray=trayHost?.onTrayAction?.(id=>{
            if(id==='feedback'){options.activateChatPage?.();openFeedback();return;}
            if(id!==null && !(getState().conversations || []).some(item=>item.id===id && trayEligible(item)))return;
            options.activateChatPage?.();
            action(()=>id===null?onNew(null):onOpen(id));
        });
        return {render,cycleSidebar,openSearch,openFeedback,closeMenu,openHeaderMenu:showMenu,renameConversation,runConversationAction,openConversationMenu:(item,anchor)=>chatMenu(item,anchor,null,'header'),destroy:()=>{
            hideHoverCard();
            clearSpinners();
            clearTimeout(searchTimer);searchRevision++;closeMenu();stopTray?.();unsubscribeOpenTargets?.();win.removeEventListener?.('pagehide',closeMenu);searchDialog.remove();rename.remove();feedbackDialog?.remove();
            doc.removeEventListener('pointerdown',outside);doc.removeEventListener('keydown',keyboard);
            doc.removeEventListener('keyup',releaseCycle);win.removeEventListener?.('blur',resetCycle);
            options.searchTrigger?.removeEventListener('click',openSearch);options.newTrigger?.removeEventListener('click',newHandler);
        }};
    }

    const exported = {create,groupsFor,conversationMarkdown,hasDirectory,directoryCopy};
    if(typeof module !== 'undefined' && module.exports) module.exports = exported;
    root.ChatTaskRail = exported;
})(typeof window !== 'undefined' ? window : globalThis);
