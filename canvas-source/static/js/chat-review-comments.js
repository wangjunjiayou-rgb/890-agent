(function(root) {
    'use strict';
    const LIMITS={items:20,id:200,text:16000,path:4096,hunk:262144,total:1048576};
    const CODEX_MARK="<svg viewBox=\"0 0 16 16\" aria-hidden=\"true\"><path d=\"M10.9554 9.31991C11.2453 9.31991 11.4808 9.55536 11.4808 9.84531C11.4808 10.1353 11.2453 10.3707 10.9554 10.3707H8.73956C8.44962 10.3707 8.21417 10.1353 8.21417 9.84531C8.21417 9.55536 8.44962 9.31991 8.73956 9.31991H10.9554Z\" fill=\"currentColor\"/> <path d=\"M5.14484 5.6998C5.39336 5.55074 5.7163 5.63111 5.86554 5.87949L6.87042 7.55527C7.0333 7.82699 7.03337 8.16639 6.87042 8.43808L5.86554 10.1139C5.7164 10.3623 5.39338 10.4424 5.14484 10.2935C4.89664 10.1443 4.81628 9.82227 4.96515 9.57382L5.91046 7.99667L4.96515 6.4205C4.81603 6.17197 4.89643 5.84905 5.14484 5.6998Z\" fill=\"currentColor\"/> <path fill-rule=\"evenodd\" clip-rule=\"evenodd\" d=\"M6.06378 0.774993C7.40975 0.414384 8.60156 0.804206 9.51789 1.64999C10.7843 1.38594 12.3056 1.72772 13.2884 2.71054C14.2628 3.68515 14.6132 5.04469 14.347 6.29745C15.2044 7.24928 15.5805 8.60258 15.2239 9.93417C14.8669 11.266 13.8636 12.2497 12.6448 12.6451C12.2492 13.8632 11.2664 14.8664 9.93488 15.2232C8.6034 15.5797 7.24984 15.2037 6.29816 14.3463C5.04554 14.6123 3.68575 14.2621 2.71124 13.2877C1.73657 12.313 1.38422 10.952 1.6507 9.69882C0.794318 8.74694 0.419332 7.39376 0.775698 6.06308C1.13238 4.73217 2.13401 3.74724 3.35187 3.35116C3.74771 2.13325 4.73292 1.13189 6.06378 0.774993ZM8.97882 2.59042C8.26406 1.83448 7.37093 1.51164 6.33625 1.78866C5.28371 2.07089 4.52386 2.90423 4.28742 3.89706L4.21222 4.21152L3.89874 4.28671C2.90601 4.52312 2.07261 5.28194 1.79035 6.33456C1.50844 7.38739 1.84951 8.46254 2.59113 9.16366L2.82648 9.38534L2.73371 9.69491C2.44223 10.6728 2.68305 11.7738 3.45343 12.5445C4.22406 13.3152 5.32572 13.556 6.30402 13.2643L6.61359 13.1715L6.83527 13.4068C7.53647 14.1488 8.61067 14.4904 9.66339 14.2086C10.7159 13.9265 11.4747 13.0934 11.7112 12.1002L11.7855 11.7857L12.0999 11.7105C13.0933 11.4743 13.927 10.7155 14.2093 9.66269C14.4913 8.60983 14.1495 7.53587 13.4075 6.83456L13.1722 6.61288L13.265 6.30331C13.5569 5.32495 13.3159 4.2235 12.5452 3.45273C11.7836 2.69141 10.5018 2.4369 9.51007 2.733L9.2005 2.82577L8.97882 2.59042Z\" fill=\"currentColor\"/></svg>";
    const MODES=['uncommitted','staged','unstaged','branch','commit','last-turn'];
    const bytes=value=>new TextEncoder().encode(value).length;
    const positive=value=>Number.isSafeInteger(value)&&value>0;
    const side=value=>value==='left'||value==='right';
    const wellFormed=value=>!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value);
    function fields(value,allowed) {if(!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).some(key=>!allowed.includes(key)))throw new Error('代码评论格式无效。');}
    function text(value,max,label,blank=false) {if(typeof value!=='string' || value.length>max || !wellFormed(value) || !blank && !value.trim())throw new Error(label+'格式或长度无效。');return value;}
    function relativePath(value) {
        text(value,LIMITS.path,'评论文件路径');
        if(/^[\\/]|[<>:"|?*\x00-\x1f\x7f]/.test(value))throw new Error('评论文件路径必须位于项目中。');
        const parts=value.replace(/\\/g,'/').split('/');
        if(parts.some(part=>!part || part==='.' || part==='..' || part.toLowerCase()==='.git' || /[ .]$/.test(part) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)))throw new Error('评论文件路径无效。');
        return parts.join('/');
    }
    function snapshot(values) {
        if(values==null)return [];
        if(!Array.isArray(values) || values.length>LIMITS.items)throw new Error('每条消息最多添加 20 条代码评论。');
        const ids=new Set(),result=values.map(value=>{
            fields(value,['id','type','content','position','localDiffHunk','localWorkspaceRoot','source']);
            const id=text(value.id,LIMITS.id,'评论标识');if(ids.has(id) || value.type!=='comment')throw new Error('代码评论标识重复或类型无效。');ids.add(id);
            if(!Array.isArray(value.content) || value.content.length!==1)throw new Error('代码评论应包含一段文字。');
            fields(value.content[0],['content_type','text']);if(value.content[0].content_type!=='text')throw new Error('代码评论应为文字。');
            const body=text(value.content[0].text,LIMITS.text,'评论正文'),p=value.position,s=value.source;
            fields(p,['path','side','line','start_line','start_side']);fields(s,['project_id','conversation_id','mode','view_revision','file_revision']);
            if(!side(p.side) || !positive(p.line) || p.start_line!==undefined && !positive(p.start_line) || p.start_side!==undefined && (!side(p.start_side) || p.start_line===undefined) || (p.start_side??p.side)===p.side && p.start_line>p.line)throw new Error('代码评论行范围无效。');
            if(!MODES.includes(s.mode))throw new Error('代码评论来源无效。');
            const item={id,type:'comment',content:[{content_type:'text',text:body}],position:{path:relativePath(p.path),side:p.side,line:p.line,...(p.start_line===undefined?{}:{start_line:p.start_line}),...(p.start_side===undefined?{}:{start_side:p.start_side})}};
            if(value.localDiffHunk!==undefined){if(typeof value.localDiffHunk!=='string' || !wellFormed(value.localDiffHunk) || bytes(value.localDiffHunk)>LIMITS.hunk)throw new Error('所选差异格式无效或超过 256 KiB，请缩小评论范围。');item.localDiffHunk=value.localDiffHunk;}
            if(value.localWorkspaceRoot!==undefined)item.localWorkspaceRoot=text(value.localWorkspaceRoot,LIMITS.path,'评论项目路径');
            item.source={project_id:text(s.project_id,LIMITS.id,'评论项目标识'),conversation_id:text(s.conversation_id,LIMITS.id,'评论会话标识',true),mode:s.mode};
            for(const name of ['view_revision','file_revision'])if(s[name]!==undefined)item.source[name]=text(s[name],LIMITS.id,'评论差异版本');
            return item;
        });
        if(bytes(JSON.stringify(result))>LIMITS.total)throw new Error('代码评论合计超过 1 MiB，请减少评论内容。');
        return result;
    }
    function remaining(items,sent) {const before=new Map(snapshot(sent).map(item=>[item.id,JSON.stringify(item)]));return snapshot(items).filter(item=>before.get(item.id)!==JSON.stringify(item));}
    function normalizeSelection(value) {
        if(!value || !side(value.side) || !side(value.endSide??value.side) || !positive(value.start) || !positive(value.end))return null;
        const endSide=value.endSide??value.side;
        return endSide===value.side?{side:value.side,start:Math.min(value.start,value.end),end:Math.max(value.start,value.end)}:{side:value.side,start:value.start,end:value.end,endSide};
    }
    function selectionPosition(path,value) {
        const range=normalizeSelection(value);if(!range)return null;
        return {path,side:range.endSide??range.side,line:range.end,...(range.start!==range.end || range.endSide?{start_line:range.start}:{}),...(range.endSide?{start_side:range.side}:{})};
    }
    function selectionContains(rows,selection,which,line) {
        const range=normalizeSelection(selection);if(!range)return false;
        if(!range.endSide)return which===range.side && line>=range.start && line<=range.end;
        function rank(side,line){let position=0,oldEnd=0,newEnd=0;
            for(const hunk of patchHunks(rows)){
                const before=hunk[side==='left'?'oldStart':'newStart']-(hunk[side==='left'?'oldCount':'newCount']?1:0),end=side==='left'?oldEnd:newEnd;
                if(line<=before)return position+line-end;
                position+=Math.max(0,before-end);
                for(const row of hunk.rows.slice(1)){position++;if(row[side==='left'?'oldLine':'newLine']===line)return position;}
                oldEnd=hunk.oldStart+Math.max(hunk.oldCount-1,0);newEnd=hunk.newStart+Math.max(hunk.newCount-1,0);
            }
            return position+line-(side==='left'?oldEnd:newEnd);
        }
        const start=rank(range.side,range.start),end=rank(range.endSide,range.end),value=rank(which,line);return value>=Math.min(start,end)&&value<=Math.max(start,end);
    }
    function patchHunks(rows) {
        const hunks=[];let current;
        for(const row of rows || []){
            if(row.type==='hunk'){
                const match=/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(row.text);if(!match)continue;
                current={oldStart:Number(match[1]),oldCount:Number(match[2]??1),newStart:Number(match[3]),newCount:Number(match[4]??1),rows:[row]};hunks.push(current);
            }else if(current && ['context','added','removed'].includes(row.type))current.rows.push(row);
        }
        return hunks;
    }
    function extractLocalDiffHunk({rows,fullModel},selection) {
        const range=normalizeSelection(selection);if(!range)return undefined;
        const hunks=patchHunks(rows),locate=(which,line)=>{
            let offset=0;
            for(const [index,hunk] of hunks.entries()){
                const start=which==='right'?hunk.newStart:hunk.oldStart,count=which==='right'?hunk.newCount:hunk.oldCount,before=start-(count?1:0);
                if(line<=before)return {section:index*2,line:line+offset};
                if(line<=before+count)return {section:index*2+1,line:0};
                if(which==='left')offset=hunk.newStart+Math.max(hunk.newCount-1,0)-hunk.oldStart-Math.max(hunk.oldCount-1,0);
            }
            return {section:hunks.length*2,line:line+offset};
        };
        const [first,last]=[locate(range.side,range.start),locate(range.endSide??range.side,range.end)].sort((a,b)=>a.section-b.section||a.line-b.line),parts=[];
        for(let section=first.section;section<=last.section;section++){
            const index=Math.floor(section/2),hunk=hunks[index];
            if(section%2){parts.push(hunk.rows.map(row=>row.text).join('\n'));continue;}
            if(!fullModel)continue;
            const previous=hunks[index-1],newBefore=previous?previous.newStart+Math.max(previous.newCount-1,0):0,oldBefore=previous?previous.oldStart+Math.max(previous.oldCount-1,0):0,newStop=hunk?hunk.newStart-(hunk.newCount?1:0):fullModel.new.length;
            const from=section===first.section?Math.max(newBefore,first.line-4):newBefore,to=section===last.section?Math.min(newStop,last.line+3):newStop,count=to-from;
            if(count<=0)continue;const oldStart=from+oldBefore-newBefore;
            const lines=[`@@ -${oldStart+1},${count} +${from+1},${count} @@`];
            for(let at=from;at<to;at++){
                let line=fullModel.new[at];if(typeof line!=='string' || line!==fullModel.old[oldStart+at-from])throw new Error('评论上下文与已核对的完整差异不一致。');
                if(line.endsWith('\r') && (at<fullModel.new.length-1 || fullModel.endsWithNewline))line=line.slice(0,-1);lines.push(' '+line);
            }
            parts.push(lines.join('\n'));
        }
        return parts.length?parts.join('\n'):undefined;
    }
    function projectFile(file,project) {
        const value=String(file).replace(/\\/g,'/'),normalized=String(project?.path || '').replace(/\\/g,'/'),base=normalized==='/'?'/':normalized.replace(/\/+$/,'');
        let path=value;
        if(/^(?:[a-z]:\/|\/)/i.test(value)){
            const windows=/^[a-z]:/i.test(base),a=windows?value.toLowerCase():value,b=windows?base.toLowerCase():base,prefix=b==='/'?'/':b+'/';
            if(!base || !a.startsWith(prefix))return null;path=value.slice(prefix.length);
        }
        try{return relativePath(path.replace(/^(?:\.\/)+/,''));}catch(_){return null;}
    }
    function splitDiffFiles(diff) {
        function path(value){
            if(value==='/dev/null')return null;
            if(value.startsWith('"')){
                if(!value.endsWith('"'))return null;
                const output=[];
                for(let index=1;index<value.length-1;index++){
                    let char=value[index];if(char==='\\'){const escaped=value[++index],octal=/^[0-7]{1,3}/.exec(value.slice(index));if(octal){output.push(parseInt(octal[0],8));index+=octal[0].length-1;continue;}const escapes={n:'\n',r:'\r',t:'\t',b:'\b',f:'\f',v:'\v',a:'\x07','"':'"','\\':'\\'};if(!Object.hasOwn(escapes,escaped))return null;char=escapes[escaped];}else if(char.charCodeAt(0)>=0xD800&&char.charCodeAt(0)<=0xDBFF)char+=value[++index];output.push(...new TextEncoder().encode(char));
                }
                try{value=new TextDecoder('utf-8',{fatal:true}).decode(new Uint8Array(output));}catch(_){return null;}
            }
            if(!/^[ab]\//.test(value))return null;try{return relativePath(value.slice(2));}catch(_){return null;}
        }
        const text=String(diff||''),starts=[...text.matchAll(/^diff --git /gm)].map(match=>match.index);if(!starts.length)return [];
        const result=[];
        for(const [index,start] of starts.entries()){
            const value=text.slice(start,starts[index+1]??text.length),header=value.split(/^@@/m)[0],old=/^--- (.+)\r?$/m.exec(header),next=/^\+\+\+ (.+)\r?$/m.exec(header),file=next&&next[1].replace(/\r$/,'')!=='/dev/null'?path(next[1].replace(/\r$/,'')):old?path(old[1].replace(/\r$/,'')):null;
            result.push({path:file,diff:value,commentable:Boolean(file)});
        }
        const counts=new Map();for(const file of result)if(file.path)counts.set(file.path,(counts.get(file.path)||0)+1);for(const file of result)if(counts.get(file.path)>1)file.commentable=false;
        return result;
    }
    function directiveAttributes(body) {
        const values={};let rest=body;
        while(rest.trim()){
            const match=/^\s*([A-Za-z_][\w-]*)\s*=\s*("(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?)(?=\s|$)/.exec(rest);if(!match || Object.hasOwn(values,match[1]))return null;
            try{values[match[1]]=JSON.parse(match[2]);}catch(_){return null;}rest=rest.slice(match[0].length);
        }
        return values;
    }
    function parseModelComments(messages,{project,conversationId}={}) {
        if(!project?.id || !project.path)return [];
        const result=[],seen=new Set();
        for(const message of messages || []){
            if(message.role!=='assistant' || (message.local_agent_task_id || message.local_agent_status?message.local_agent_status!=='completed':message.status!=='completed') || message.phase==='commentary')continue;
            let fence='';
            for(const line of String(message.content || '').split('\n')){
                const marker=/^ {0,3}(`{3,}|~{3,})/.exec(line);if(marker){if(!fence)fence=marker[1];else if(marker[1][0]===fence[0] && marker[1].length>=fence.length && !line.slice(marker[0].length).trim())fence='';continue;}
                const match=!fence && /^ {0,3}::code-comment\{(.*)\}\s*$/.exec(line);if(!match)continue;
                const attrs=directiveAttributes(match[1]);if(!attrs || !['title','body','file'].every(key=>typeof attrs[key]==='string' && attrs[key].trim()))continue;
                for(const key of ['start','end','priority']){const raw=attrs[key],value=typeof raw==='number'?raw:typeof raw==='string'&&raw.trim()?Number(raw):NaN;if(Number.isFinite(value)&&Number.isSafeInteger(Math.trunc(value)))attrs[key]=Math.trunc(value);else delete attrs[key];}
                const path=projectFile(attrs.file,project);if(!path)continue;
                const start=Math.max(1,attrs.start??1),end=Math.max(start,attrs.end??start),title=attrs.title.trim(),body=(attrs.priority!==undefined&&!/^(?:<sub>\s*)*\[(p\d)\](?:\s*<\/sub>)*\s*(.*)$/i.test(title)?'[P'+attrs.priority+'] ':'')+title+'\n\n'+attrs.body.trim(),position={path,side:'right',line:end,...(start===end?{}:{start_line:start})};
                const identity=JSON.stringify([project.path,position,body]);if(seen.has(identity))continue;seen.add(identity);
                result.push({id:'model:'+identity,type:'comment',content:[{content_type:'text',text:body}],position,localWorkspaceRoot:project.path,source:{project_id:project.id,conversation_id:conversationId??''},model:true,message_id:message.id??null});
            }
        }
        return result;
    }
    function location(item) {const p=item.position,start=p.start_line??p.line,startSide=p.start_side??p.side;return (startSide==='left'?'L':'R')+start+(start!==p.line || startSide!==p.side?'–'+(p.side==='left'?'L':'R')+p.line:'');}
    function dom(doc) {
        const make=(tag,cls,label)=>{const node=doc.createElement(tag);node.className=cls || '';if(label!==undefined)node.textContent=label;return node;};
        const button=(label,fn,cls='review-comment-button')=>{const node=make('button',cls,label);node.type='button';node.addEventListener('click',fn);return node;};
        return {make,button};
    }
    function create({strip,input,getConversation=()=>null,onChange=()=>{},notify=()=>{},draftKey,storage}) {
        const doc=strip.ownerDocument,{make,button}=dom(doc),prefix='890-review-comments-pending:';let items=[],popup=null,warned=false,disposed=false;
        function key(id){const scope=draftKey?.(id);return scope?prefix+scope:null;}
        function cacheStore(){return storage || doc.defaultView?.sessionStorage;}
        function cached(id){try{const raw=key(id)&&cacheStore()?.getItem(key(id));if(!raw)return null;const value=JSON.parse(raw);return value.version===1?snapshot(value.review_comments):null;}catch(_){return null;}}
        function cache(value=items,id){try{const name=key(id);if(name)cacheStore()?.setItem(name,JSON.stringify({version:1,review_comments:snapshot(value)}));}catch(_){if(!warned){warned=true;notify('当前标签页无法保存代码评论保护草稿，请等待页面保存后再刷新。');}}}
        function changed(){cache();onChange();}
        function close(){if(popup){popup.hidePopover?.();popup.remove();popup=null;}}
        function open(values,anchor,editable){
            close();const openingConversation=getConversation()?.id,openingKey=key(),current=()=>!disposed && openingConversation===getConversation()?.id && openingKey===key();
            popup=make('div','review-comment-popover');popup.setAttribute('popover','auto');popup.setAttribute('role','dialog');popup.setAttribute('aria-label','代码评论');
            const heading=make('div','review-comment-popover-heading');heading.append(make('strong','',values.length+' 条代码评论'),button('关闭',()=>{close();anchor.focus?.();}));popup.append(heading);
            for(const item of values){const section=make('section','review-comment-attachment');section.append(make('div','review-comment-location',item.position.path+' · '+location(item)));
                if(editable){const editor=make('textarea','review-comment-editor');editor.value=item.content[0].text;editor.rows=3;editor.maxLength=LIMITS.text;editor.setAttribute('aria-label','编辑 '+item.position.path+' '+location(item)+' 的代码评论');
                    editor.addEventListener('input',()=>{if(!current())return;try{const next=items.map(value=>value.id===item.id?{...value,content:[{content_type:'text',text:editor.value}]}:value);items=snapshot(next);changed();}catch(error){notify(error.message);}});
                    section.append(editor,button('移除',()=>{if(!current())return;items=items.filter(value=>value.id!==item.id);changed();paint();if(items.length)open(items,strip,true);else{close();input.focus();}}));
                }else section.append(make('p','review-comment-body',item.content[0].text));
                if(item.localDiffHunk){const details=make('details','review-comment-context'),summary=make('summary','','差异上下文'),pre=make('pre','',item.localDiffHunk);details.append(summary,pre);section.append(details);}popup.append(section);
            }
            popup.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();close();if(current())anchor.focus?.();}});doc.body.append(popup);popup.showPopover?.();const rect=anchor.getBoundingClientRect(),view=doc.defaultView,box=popup.getBoundingClientRect();popup.style.left=Math.max(8,Math.min(view.innerWidth-box.width-8,rect.left))+'px';popup.style.top=Math.max(8,Math.min(view.innerHeight-box.height-8,rect.top-box.height-8))+'px';
        }
        function badge(values,editable){const chip=button(values.length+' 条代码评论',()=>open(editable?items:values,chip,editable),'review-comment-chip');chip.setAttribute('aria-haspopup','dialog');return chip;}
        function paint(){strip.replaceChildren();strip.hidden=!items.length;if(items.length)strip.append(badge(items,true));}
        doc.defaultView?.addEventListener('resize',close);
        return {get:()=>snapshot(items),set(value){const next=snapshot(value);items=next;cache();close();paint();},restore(value){items=cached()??snapshot(value);close();paint();},clear(){items=[];cache();close();paint();},consume(sent){items=remaining(items,sent);cache();close();paint();},
            setDraft(conversationId,value){cache(snapshot(value),conversationId);},consumeDraft(conversationId,sent,fallback=[]){cache(remaining(cached(conversationId)??fallback,sent),conversationId);},
            acknowledgeDrafts(composers){for(const [conversationId,draft] of Object.entries(composers || {}))try{const pending=cached(conversationId);if(pending && JSON.stringify(pending)===JSON.stringify(snapshot(draft.review_comments || [])))cacheStore()?.removeItem(key(conversationId));}catch(_){}},
            history(row,value){const values=snapshot(value);if(values.length){const holder=make('div','review-comment-history');holder.append(badge(values,false));row.append(holder);}},close,
            dispose(){disposed=true;close();doc.defaultView?.removeEventListener('resize',close);}};
    }
    function createDiff({document:doc=root.document,getReviewComments,onReviewCommentsChange,focusComposer=()=>{},getModelComments=()=>[],onDismissModelComment,reviewSuggestions,onRender=()=>{},notify=()=>{},newId=()=>root.crypto.randomUUID()}) {
        const {make,button}=dom(doc);let view=null,identity='',selection=null,disposed=false,generation=0,dismissDialog=null;const drafts=new Map(),collapsed=new Set(),editors=new Set(),submissionEditors=new Map();
        const viewKey=value=>JSON.stringify([value?.contextKey,value?.project?.id,value?.project?.path,value?.conversationId,value?.mode,value?.path,value?.view_revision,value?.file_revision]);
        const current=(value,version)=>!disposed && viewKey(value)===identity && generation===version;
        const changed=()=>{if(!disposed)onRender();};
        const context=value=>({project:value.project,conversationId:value.conversationId});
        const userItems=()=>view?getReviewComments(context(view)) || []:[];
        function visible(item){return item.source?.project_id===view.project.id && item.source?.conversation_id===(view.conversationId??'') && item.position.path===view.path && (!item.localWorkspaceRoot || item.localWorkspaceRoot===view.project.path) && (item.model || item.source.mode===view.mode && (!item.source.file_revision || item.source.file_revision===view.file_revision));}
        function validPoint(which,line){return positive(line) && (view.fullModel?line<=(which==='left'?view.fullModel.old.length:view.fullModel.new.length):view.rows.some(row=>row[which==='left'?'oldLine':'newLine']===line));}
        function select(value){if(value===null){selection=null;changed();return true;}const range=normalizeSelection(value);if(!view || !range || !validPoint(range.side,range.start) || !validPoint(range.endSide??range.side,range.end))return false;if(JSON.stringify(selection)!==JSON.stringify(range)){selection=range;changed();}return true;}
        function addDraft(value=selection){if(!select(value))return null;const position=selectionPosition(view.path,selection),anchor=position.side+':'+position.line;
            const existing=[...drafts.values()].find(item=>item.anchor===anchor);if(existing)return existing.id;
            if(userItems().some(item=>visible(item)&&item.position.side===position.side&&item.position.line===position.line))return null;
            let hunk;try{hunk=extractLocalDiffHunk(view,selection);}catch(error){notify(error.message);return null;}
            if(hunk!==undefined && bytes(hunk)>LIMITS.hunk){notify('所选差异超过 256 KiB，请缩小评论范围。');return null;}
            const id=newId();drafts.set(id,{id,anchor,text:'',position,localDiffHunk:hunk,original:null,pending:false,focus:true});changed();return id;
        }
        function edit(item){if(!view || !visible(item) || item.model)return false;drafts.set(item.id,{id:item.id,anchor:item.position.side+':'+item.position.line,text:item.content[0].text,position:{...item.position},localDiffHunk:item.localDiffHunk,original:item,pending:false,focus:true});changed();return true;}
        function cancel(id){const item=drafts.get(id);if(item?.pending)return false;drafts.delete(id);selection=null;changed();return true;}
        async function commit(id,remove=false){
            const draft=drafts.get(id);if(!view || !draft || draft.pending || !remove&&!draft.text.trim())return false;
            const text=submissionEditors.get(id)?.getSubmissionText?.()??draft.text;if(!remove&&!text.trim())return false;
            const captured=view,version=generation,previous=draft.original;let updated=null,next;
            try{
                if(!remove)updated=snapshot([previous?{...previous,content:[{content_type:'text',text}]}:{id:draft.id,type:'comment',content:[{content_type:'text',text}],position:draft.position,...(draft.localDiffHunk===undefined?{}:{localDiffHunk:draft.localDiffHunk}),localWorkspaceRoot:captured.project.path,source:{project_id:captured.project.id,conversation_id:captured.conversationId??'',mode:captured.mode,...(captured.view_revision?{view_revision:captured.view_revision}:{}),...(captured.file_revision?{file_revision:captured.file_revision}:{})}}])[0];
                const items=userItems(),found=items.find(item=>item.id===id);if(previous && JSON.stringify(found)!==JSON.stringify(previous))throw new Error('这条评论已在别处修改，请重新打开。');
                next=snapshot(remove?items.filter(item=>item.id!==id):previous?items.map(item=>item.id===id?updated:item):[...items,updated]);
                draft.pending=true;changed();const accepted=await onReviewCommentsChange(next,{...context(captured),contextKey:captured.contextKey,previous,updated,isCurrent:()=>current(captured,version)});
                if(!current(captured,version))return false;
                if(accepted===false)return false;drafts.delete(id);selection=null;changed();focusComposer();return true;
            }catch(error){if(current(captured,version))notify(error.message);return false;}
            finally{if(current(captured,version)&&drafts.get(id)===draft){draft.pending=false;changed();}}
        }
        function annotations(){if(!view)return [];const result=[];for(const item of [...userItems(),...getModelComments(context(view))])if(visible(item)&&!drafts.has(item.id)&&validPoint(item.position.side,item.position.line))result.push({id:item.id,side:item.position.side,line:item.position.line,item,collapsed:collapsed.has(item.id)});for(const draft of drafts.values())result.push({id:draft.id,side:draft.position.side,line:draft.position.line,draft});return result;}
        function closeDismiss(focus=false){if(!dismissDialog)return;const previous=dismissDialog;dismissDialog=null;previous.node.close();previous.node.remove();if(focus && previous.isCurrent())previous.origin?.focus();}
        function confirmDismiss(item,origin){
            if(!view || !onDismissModelComment || dismissDialog)return;const captured=view,version=generation,isCurrent=()=>current(captured,version),node=make('dialog','review-comment-dismiss-dialog'),heading=make('h3','','隐藏这条审阅评论？'),description=make('p','','评论会从差异中隐藏，但仍保留在任务回复中。'),footer=make('div','review-comment-dismiss-footer'),cancel=button('取消',()=>closeDismiss(true)),confirm=button('隐藏',async()=>{
                if(!isCurrent())return;closeDismiss();try{const accepted=await onDismissModelComment(item,{...context(captured),isCurrent});if(isCurrent() && accepted!==false)changed();}catch(error){if(isCurrent())notify(error.message);}
            },'review-comment-button review-comment-hide');
            cancel.className+=' is-secondary';heading.id='review-comment-dismiss-heading';description.id='review-comment-dismiss-description';node.setAttribute('aria-labelledby',heading.id);node.setAttribute('aria-describedby',description.id);footer.append(cancel,confirm);node.append(heading,description,footer);
            node.addEventListener('cancel',event=>{event.preventDefault();closeDismiss(true);});node.addEventListener('pointerdown',event=>{if(event.target!==node || event.button!==0 || event.ctrlKey)return;const rect=node.getBoundingClientRect();if(event.clientX<rect.left || event.clientX>rect.right || event.clientY<rect.top || event.clientY>rect.bottom)closeDismiss(true);});dismissDialog={node,origin,isCurrent};doc.body.append(node);node.showModal();cancel.focus();
        }
        function iconButton(label,path,handler){const node=button('',handler,'review-comment-button review-comment-icon');node.setAttribute('aria-label',label);node.title=label;node.innerHTML='<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="'+path+'" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';return node;}
        function renderAnnotation(annotation){
            const captured=view,version=generation,{draft,item}=annotation,wrapper=make('div','review-comment-annotation'),node=make('div','review-comment-card'),header=make('div','review-comment-header'),author=make('span','review-comment-identity'),avatar=make('span','review-comment-avatar',item?.model?'':'你'),label=make('span','review-comment-author',item?.model?'Codex':'你'),accessory=make('div','review-comment-accessory');avatar.setAttribute('aria-hidden','true');if(item?.model)avatar.innerHTML=CODEX_MARK;author.append(avatar,label);wrapper.dataset.reviewEditing=draft?'true':'false';accessory.append(make('span','review-comment-location',(item?.model?'评论 ':'本地评论 ')+location(draft || item)));header.append(author,accessory);node.append(header);wrapper.append(node);
            const footer=make('div','review-comment-footer');
            const enhanced=root.ChatReviewSuggestions?.createEditor && reviewSuggestions && reviewSuggestions.enabled?.()!==false;
            function richEditor(value,disabled,onChange,onSubmit,onCancel,readOnly=false){
                const ownerId=reviewSuggestions.getOwnerId?.();
                const editor=root.ChatReviewSuggestions.createEditor({document:doc,value,maxLength:LIMITS.text,disabled,readOnly,notify,hydrateSkillMetadata:true,
                    getContext:()=>({...context(captured),ownerId,contextKey:captured.contextKey,viewKey:viewKey(captured),cardId:annotation.id}),isCurrent:()=>current(captured,version)&&ownerId===reviewSuggestions.getOwnerId?.(),
                    searchFiles:reviewSuggestions.searchFiles,listSkills:reviewSuggestions.listSkills,onChange,onSubmit,onCancel,onCompositionEnd:()=>{if(current(captured,version))changed();}});
                editors.add(editor);wrapper.reviewEditor=editor;wrapper.reviewDispose=()=>{editor.destroy();editors.delete(editor);if(submissionEditors.get(annotation.id)===editor)submissionEditors.delete(annotation.id);};return editor;
            }
            if(draft){const save=button(draft.original?'保存':'评论',()=>commit(draft.id),'review-comment-button is-primary');save.disabled=draft.pending||!draft.text.trim();
                const rich=enhanced?richEditor(draft.text,draft.pending,value=>{if(!current(captured,version)||draft.pending)return;draft.text=value;save.disabled=!value.trim();},()=>commit(draft.id),()=>cancel(draft.id)):null;
                if(rich)submissionEditors.set(draft.id,rich);
                const editor=rich?.element || make('textarea','review-comment-editor');if(!rich){editor.rows=1;editor.maxLength=LIMITS.text;editor.value=draft.text;editor.placeholder='添加评论…';editor.setAttribute('aria-label','代码评论');editor.disabled=draft.pending;}
                const fit=()=>{if(editor.scrollHeight>0){editor.style.height='auto';editor.style.height=Math.max(22.75,editor.scrollHeight)+'px';}};
                if(!rich){editor.addEventListener('input',()=>{if(!current(captured,version) || draft.pending)return;draft.text=editor.value;save.disabled=!draft.text.trim();fit();});editor.addEventListener('keydown',event=>{if(event.key==='Escape' && !event.isComposing){event.preventDefault();cancel(draft.id);}});}node.append(editor);const discard=button('取消',()=>cancel(draft.id));discard.disabled=draft.pending;footer.append(discard,save);if(!rich)Promise.resolve().then(()=>{if(current(captured,version)&&editor.isConnected)fit();});
                if(draft.original){const remove=button('删除',()=>commit(draft.id,true),'review-comment-button review-comment-erase');remove.disabled=draft.pending;footer.prepend?.(remove);if(!footer.prepend)footer.append(remove);}
                if(draft.focus && !draft.pending)Promise.resolve().then(()=>{if(current(captured,version) && editor.isConnected){draft.focus=false;rich?rich.focus():editor.focus();}});
            }else if(item.model){
                const dismiss=iconButton('隐藏审阅评论','M4 4l8 8M12 4l-8 8',()=>{if(current(captured,version))confirmDismiss(item,dismiss);});dismiss.disabled=!onDismissModelComment;
                const fold=iconButton(collapsed.has(item.id)?'展开评论':'收起评论',collapsed.has(item.id)?'m4 6 4 4 4-4':'m4 10 4-4 4 4',()=>{if(!current(captured,version))return;collapsed.has(item.id)?collapsed.delete(item.id):collapsed.add(item.id);changed();});fold.dataset.reviewAction='toggle';fold.setAttribute('aria-expanded',String(!collapsed.has(item.id)));accessory.append(dismiss,fold);if(!collapsed.has(item.id))node.append(make('p','review-comment-body',item.content[0].text));
            }else{
                const rich=enhanced?richEditor(item.content[0].text,false,undefined,undefined,undefined,true):null,editor=rich?.element || make('textarea','review-comment-editor');if(!rich){editor.rows=1;editor.value=item.content[0].text;editor.setAttribute('aria-label','代码评论');}editor.addEventListener('focus',()=>{if(current(captured,version))edit(item);});node.append(editor);footer.append(button('删除',()=>{if(current(captured,version)&&edit(item))commit(item.id,true);}));if(!rich)Promise.resolve().then(()=>{if(current(captured,version)&&editor.isConnected&&editor.scrollHeight>0)editor.style.height=Math.max(22.75,editor.scrollHeight)+'px';});
            }
            if(!item?.model)node.append(footer);return wrapper;
        }
        function closeEditors(){for(const editor of editors)editor.destroy();editors.clear();submissionEditors.clear();}
        return {setView(value,{render=true}={}){const next=viewKey(value);if(next!==identity){closeDismiss();closeEditors();identity=next;generation++;drafts.clear();collapsed.clear();selection=null;}view=value;if(render)changed();},select,addDraft,edit,cancel,commit,annotations,renderAnnotation,
            setDraftText(id,value){const draft=drafts.get(id);if(!draft || draft.pending)return false;draft.text=String(value);return true;},get selection(){return selection?{...selection}:null;},dispose(){closeDismiss();closeEditors();disposed=true;generation++;drafts.clear();selection=null;view=null;}};
    }
    const api={LIMITS,snapshot,remaining,normalizeSelection,selectionPosition,selectionContains,extractLocalDiffHunk,splitDiffFiles,parseModelComments,create,createDiff};
    if(typeof module!=='undefined'&&module.exports)module.exports=api;root.ChatReviewComments=api;
})(typeof window==='undefined'?globalThis:window);
