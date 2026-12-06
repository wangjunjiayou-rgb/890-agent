(function(root) {
    'use strict';
    const MAX_ITEMS=20,MAX_TEXT=12000,MAX_COMMENT=4000,MAX_TOTAL=60000;
    function snapshot(items) {
        return (Array.isArray(items)?items:[]).filter(item=>item && typeof item.text==='string' && item.text.trim()).slice(0,MAX_ITEMS).map(item=>({
            id:String(item.id || ''),text:item.text.slice(0,MAX_TEXT),comment:String(item.comment || '').slice(0,MAX_COMMENT),source:{...(item.source || {})}
        }));
    }
    // Keep annotations added or edited while a message submission is in flight.
    function remaining(items,sent) {
        return snapshot(items).filter(item=>!snapshot(sent).some(old=>old.id===item.id && JSON.stringify(old)===JSON.stringify(item)));
    }
    function create({strip,input,getConversation,onChange=()=>{},notify=()=>{},draftKey,storage}) {
        const doc=strip.ownerDocument;let items=[],popup=null;
        const prefix='890-chat-annotations-pending:';let warnedStorage=false;
        function cacheKey(conversationId){const scope=draftKey?.(conversationId);return scope?prefix+scope:'';}
        function cacheStore(){return storage || doc.defaultView?.sessionStorage;}
        function cached(conversationId){
            try{const key=cacheKey(conversationId),raw=key && cacheStore()?.getItem(key);if(!raw)return null;
                const value=JSON.parse(raw);return value?.version===1 && Array.isArray(value.annotations)?snapshot(value.annotations):null;
            }catch(_){return null;}
        }
        function cache(value=items,conversationId){
            try{const key=cacheKey(conversationId);if(key)cacheStore()?.setItem(key,JSON.stringify({version:1,annotations:snapshot(value)}));}
            catch(_){if(!warnedStorage){warnedStorage=true;notify('当前标签页暂时无法保存注释草稿，请等待页面保存后再刷新。');}}
        }
        function changed(){cache();onChange();}
        const make=(tag,cls,text)=>{const node=doc.createElement(tag);node.className=cls || '';if(text!==undefined)node.textContent=text;return node;};
        function button(label,handler,cls='chat-annotation-button') {const node=make('button',cls,label);node.type='button';node.addEventListener('click',handler);return node;}
        function icon() {
            const svg=doc.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.6');svg.setAttribute('aria-hidden','true');
            const path=doc.createElementNS(svg.namespaceURI,'path');path.setAttribute('d','M5 4h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-7l-4 3v-3H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm2 5h10M7 13h7');svg.append(path);return svg;
        }
        function close() {if(popup){popup.hidePopover?.();popup.remove();popup=null;}}
        function position(anchor) {
            if(!popup)return;
            const rect=anchor?.getBoundingClientRect?.() || strip.getBoundingClientRect(),box=popup.getBoundingClientRect(),view=doc.defaultView;
            popup.style.left=Math.max(8,Math.min(view.innerWidth-box.width-8,rect.left))+'px';
            popup.style.top=Math.max(8,Math.min(view.innerHeight-box.height-8,rect.top-box.height-8>=8?rect.top-box.height-8:rect.bottom+8))+'px';
        }
        function open(values,anchor,editable=false,focusId='') {
            close();popup=make('div','chat-annotation-popover');popup.setAttribute('popover','auto');popup.setAttribute('role','dialog');popup.setAttribute('aria-label','注释');
            const heading=make('div','chat-annotation-heading');heading.append(make('strong','',values.length+' 条注释'),button('关闭',close));popup.append(heading);
            let focusTarget;
            values.forEach((item,index)=>{
                const section=make('section','chat-annotation-item');section.append(make('span','chat-annotation-number',String(index+1)),make('blockquote','',item.text));
                if(item.source.coordinate_space==='file-text'){
                    const s=item.source,location=make('small','chat-annotation-page',s.path.split(/[\\/]/).pop()+' · '+s.start_line+':'+s.start_column+'–'+s.end_line+':'+s.end_column);
                    location.title=s.path;section.append(location);
                }
                if(['browser-text','browser-element','browser-region'].includes(item.source.coordinate_space)){
                    const page=make('small','chat-annotation-page',item.source.title || item.source.url);
                    page.title=item.source.url;section.append(page);
                    if(item.source.bounds){
                        const b=item.source.bounds, label=item.source.coordinate_space==='browser-element'?'网页元素 '+item.source.tag:'网页区域';
                        section.append(make('small','chat-annotation-page',label+' · ('+b.x+', '+b.y+') · '+b.width+' × '+b.height));
                        if(item.source.image && root.localAgentBrowser?.preview){
                            const img=make('img','chat-annotation-image');img.alt='网页选区截图';img.style.cssText='display:block;max-width:100%;max-height:180px;object-fit:contain;margin:6px 0';
                            section.append(img);
                            root.localAgentBrowser.preview(item.source).then(src=>{
                                if(src && img.isConnected)img.src=src;
                            }).catch(()=>{if(img.isConnected)img.replaceWith(make('small','chat-annotation-page','选区截图暂时无法读取。'));});
                        }
                        if(item.source.conversation_id===getConversation()?.id && root.localAgentBrowser?.locate)
                            section.append(button('定位到网页',()=>root.localAgentBrowser.locate(item.source)));
                    }
                }
                if(editable) {
                    const comment=make('textarea','chat-annotation-comment');comment.rows=2;comment.placeholder='添加可选评论…';comment.setAttribute('aria-label','注释 '+(index+1)+' 的评论');comment.maxLength=MAX_COMMENT;comment.value=item.comment;
                    comment.addEventListener('input',()=>{const current=items.find(value=>value.id===item.id);if(current){
                        if(items.reduce((total,value)=>total+value.text.length+(value.id===item.id?comment.value:value.comment).length,0)>MAX_TOTAL){comment.value=current.comment;notify('注释文字合计不能超过 '+MAX_TOTAL+' 字。');return;}
                        current.comment=comment.value;changed();}});
                    section.append(comment,button('移除',()=>{items=items.filter(value=>value.id!==item.id);paint();changed();if(items.length)open(items,strip,true);else{close();input.focus();}}));
                    if(!focusTarget || item.id===focusId)focusTarget=comment;
                } else if(item.comment) section.append(make('p','chat-annotation-comment-text',item.comment));
                if(item.source?.message_id && item.source.conversation_id===getConversation()?.id) section.append(button('查看原文',()=>{
                    const row=[...doc.querySelectorAll('.bubble-row[data-message-id]')].find(node=>node.dataset.messageId===item.source.message_id);
                    if(row){close();row.scrollIntoView({block:'center',behavior:'smooth'});}else notify('这段原文暂未显示，注释内容已保留。');
                }));
                popup.append(section);
            });
            popup.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();close();if(typeof anchor?.focus==='function')anchor.focus();else input.focus();}});
            doc.body.append(popup);popup.showPopover?.();position(anchor);if(editable)focusTarget?.focus();
        }
        function badge(values,editable) {
            const chip=button('',()=>open(editable?items:values,chip,editable),'chat-annotation-chip');chip.append(icon(),make('span','',values.length+' 条注释'));chip.setAttribute('aria-haspopup','dialog');return chip;
        }
        function paint(){strip.replaceChildren();strip.hidden=!items.length;if(items.length)strip.append(badge(items,true));}
        function add(passage,{showEditor=true}={}) {
            if(!String(passage.text || '').trim())return false;
            if(passage.text.length>MAX_TEXT){notify('选中文字过长，请分段添加注释。');return false;}
            const web=['browser-text','browser-element','browser-region'].includes(passage.source?.coordinate_space)?passage.source:null;
            const file=passage.source?.coordinate_space==='file-text'?passage.source:null;
            if(file && file.conversation_id!==(getConversation()?.id || ''))return false;
            if(web && (!web.conversation_id || web.conversation_id!==getConversation()?.id))return false;
            const existing=items.find(item=>item.text===passage.text && (file
                ?item.source.coordinate_space==='file-text' && ['path','start_line','start_column','end_line','end_column'].every(key=>item.source[key]===file[key])
                :web
                ?item.source.coordinate_space===web.coordinate_space && item.source.url===web.url && item.source.anchor===web.anchor
                :item.source.message_id===(passage.messageId || '') && item.source.start_offset===passage.startOffset));
            if(!existing && items.length>=MAX_ITEMS){notify('每条消息最多添加 '+MAX_ITEMS+' 条注释。');return false;}
            if(!existing && items.reduce((total,item)=>total+item.text.length+item.comment.length,passage.text.length)>MAX_TOTAL){notify('注释文字合计不能超过 '+MAX_TOTAL+' 字。');return false;}
            const item=existing || {id:root.crypto?.randomUUID?.() || Date.now()+'-'+Math.random().toString(36).slice(2),text:passage.text,comment:'',source:(web || file)?{...(web || file)}:{
                conversation_id:passage.conversationId,message_id:passage.messageId || '',coordinate_space:'rendered-text',
                ...(Number.isInteger(passage.startOffset)?{start_offset:passage.startOffset,end_offset:passage.endOffset}:{})}};
            if(!existing)items.push(item);paint();changed();
            if(showEditor)open(items,passage.anchor || strip,true,item.id);
            return true;
        }
        doc.defaultView?.addEventListener('resize',close);
        return {add,get:()=>snapshot(items),
            reviewBrowserPick(id){if(items.length)open(items,strip,true,items.find(item=>item.source.pick_id===id)?.id);},
            discardBrowserPicks(ids){items=items.filter(item=>!ids.has(item.source.pick_id));changed();close();paint();},
            set(value){items=snapshot(value);cache();close();paint();},clear(){items=[];cache();close();paint();},
            restore(value){items=cached() ?? snapshot(value);close();paint();},
            acknowledgeDrafts(composers){
                for(const [conversationId,draft] of Object.entries(composers || {}))try{
                    const pending=cached(conversationId);
                    if(pending && JSON.stringify(pending)===JSON.stringify(snapshot(draft.annotations || [])))cacheStore()?.removeItem(cacheKey(conversationId));
                }catch(_){}
            },
            consumeDraft(conversationId,sent,fallback=[]){cache(remaining(cached(conversationId) ?? fallback,sent),conversationId);},
            consume(sent){items=remaining(items,sent);cache();close();paint();},close,
            history(row,value){const values=snapshot(value);if(values.length){const holder=make('div','chat-message-annotations');holder.append(badge(values,false));row.append(holder);}}};
    }
    const api={snapshot,remaining,create};if(typeof module!=='undefined' && module.exports)module.exports=api;root.ChatAnnotations=api;
})(typeof window==='undefined'?globalThis:window);
