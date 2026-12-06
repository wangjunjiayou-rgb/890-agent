(function(root){
    'use strict';
    function choices(history,context){
        const models=context.models.filter(row=>row.visibility==='list'),recent=[];
        const defaults=models.filter(row=>row.id!==context.selection.model).slice(0,3)
            .map(row=>({model:row.id,reasoning_effort:row.default_reasoning_effort}));
        for(const choice of [...history,context.selection,...defaults]){
            const row=models.find(row=>row.id===choice?.model);
            if(!row || choice.reasoning_effort!==null && !row.reasoning_efforts.includes(choice.reasoning_effort))continue;
            if(!recent.some(item=>item.model===row.id && item.reasoning_effort===choice.reasoning_effort)){
                recent.push({model:row.id,reasoning_effort:choice.reasoning_effort,label:row.label});
                if(recent.length===3)break;
            }
        }
        return recent;
    }
    function create({input,anchor,context,load,apply,notify}){
        const doc=input.ownerDocument,win=doc.defaultView;
        const make=(tag,css,text)=>{const el=doc.createElement(tag);if(css)el.className=css;if(text)el.textContent=text;return el;};
        const panel=make('section','chat-command-menu chat-recent-models'),filter=make('input'),list=make('div');
        panel.hidden=true;panel.setAttribute('aria-label','最近使用的模型');
        filter.type='search';filter.placeholder='搜索模型';filter.setAttribute('role','combobox');filter.setAttribute('aria-label','搜索模型');
        list.id='chat-recent-model-list';list.setAttribute('role','listbox');list.setAttribute('aria-label','选择模型');
        filter.setAttribute('aria-controls',list.id);filter.setAttribute('aria-expanded','false');filter.setAttribute('aria-autocomplete','list');
        panel.append(filter,list);doc.body.append(panel);
        let active=null,history=null,error='',items=[],index=0;
        function close(restore=false){
            active=null;panel.hidden=true;filter.setAttribute('aria-expanded','false');filter.removeAttribute('aria-activedescendant');
            if(restore)input.focus({preventScroll:true});
        }
        function current(){return active && context()?.key===active.key;}
        function position(){if(active)root.ChatCommandMenu.positionPanel(panel,anchor());}
        function mark(scroll=false){
            items.forEach(({button},i)=>{button.classList.toggle('is-active',i===index);button.setAttribute('aria-selected',String(i===index));});
            if(items[index]){
                filter.setAttribute('aria-activedescendant',items[index].button.id);
                if(scroll)items[index].button.scrollIntoView({block:'nearest'});
            }else filter.removeAttribute('aria-activedescendant');
        }
        function select(i){
            const item=items[i];if(!item || !current()){close(true);return;}
            const key=active.key;close(true);
            Promise.resolve(apply(item.choice,key,item.match)).catch(err=>notify(err.message || '模型切换失败，请重试。'));
        }
        function render(){
            const state=context();if(!active || state?.key!==active.key){close();return;}
            list.replaceChildren();items=[];index=0;
            const q=filter.value.trim().toLowerCase(),matches=row=>(row.label+' '+row.model).toLowerCase().includes(q);
            function section(title,rows,match=false){
                if(!rows.length)return;
                list.append(make('div','chat-command-group',title));
                rows.forEach(choice=>{
                    const i=items.length,button=make('button','chat-command-option');
                    button.type='button';button.tabIndex=-1;button.id=list.id+'-'+i;button.setAttribute('role','option');
                    if(!match)button.append(make('kbd','chat-command-icon',String(i+1)));
                    button.append(make('span','chat-command-label',choice.label),
                        make('span','chat-command-description',root.WorkbenchReasoningPicker.labels[choice.reasoning_effort] || ''));
                    button.addEventListener('pointerdown',event=>event.preventDefault());
                    button.addEventListener('pointermove',event=>{if(event.movementX || event.movementY){index=i;mark();}});
                    button.addEventListener('click',()=>select(i));items.push({choice,button,match});list.append(button);
                });
            }
            if(history)section('最近使用的模型',choices(history,state).filter(matches));
            if(q)section('匹配的模型',state.models.filter(row=>row.visibility==='list').map(row=>({model:row.id,label:row.label,
                reasoning_effort:row.reasoning_efforts.includes(state.selection.reasoning_effort)?state.selection.reasoning_effort:row.default_reasoning_effort})).filter(matches),true);
            if(!history || !items.length)list.append(make('p','chat-command-status',error || (!history?'正在读取最近使用的模型…':'没有匹配的模型')));
            mark();position();
        }
        function open(){
            const state=context();if(!state)return false;
            if(current()){filter.focus();return true;}
            const session=active={key:state.key};history=null;error='';filter.value='';panel.hidden=false;
            filter.setAttribute('aria-expanded','true');render();filter.focus();
            Promise.resolve().then(load).then(rows=>{
                if(session!==active)return;
                if(!Array.isArray(rows))throw new Error('最近使用的模型读取失败。');
                history=rows;render();
            }).catch(err=>{if(active===session){error=err.message || '最近使用的模型读取失败。';render();}});
            return true;
        }
        filter.addEventListener('input',render);
        filter.addEventListener('keydown',event=>{
            if(event.isComposing || event.keyCode===229)return;
            if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close(true);return;}
            if(event.key==='Tab'){close(true);return;}
            if(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !items.length)return;
            if(event.key==='ArrowDown' || event.key==='ArrowUp'){
                event.preventDefault();index=(index+(event.key==='ArrowDown'?1:-1)+items.length)%items.length;mark(true);
            }else if(event.key==='Enter'){event.preventDefault();select(index);}
            else if(!filter.value && /^[1-3]$/.test(event.key) && items[Number(event.key)-1]){event.preventDefault();select(Number(event.key)-1);}
        });
        doc.addEventListener('pointerdown',event=>{if(active && !panel.contains(event.target))close();});
        doc.addEventListener('focusin',event=>{if(active && !panel.contains(event.target))close();});
        win.addEventListener('resize',position);win.addEventListener('studio-ui-scale-change',position);
        return {open,close,sync:()=>{if(active && !current())close();}};
    }
    const api={choices,create};if(typeof module==='object' && module.exports)module.exports=api;else root.ChatRecentModels=api;
})(typeof window==='undefined'?globalThis:window);
