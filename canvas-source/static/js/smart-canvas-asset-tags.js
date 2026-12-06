export function assetTagControls({library,json,request,updated,element,button,suggested=[]}){
    let closePicker;
    function storedNames(){
        const lib=library(),all=new Set(lib?.tags || []);
        for(const cat of lib?.categories || [])for(const item of cat.items || [])for(const tag of item.tags || [])all.add(tag);
        return all;
    }
    const names=()=>[...new Set([...suggested,...storedNames()])];
    async function post(route,data){
        const result=await json('/api/asset-library/tags'+route,request('POST',{library_id:library().id,...data}));
        updated(result.library);return result;
    }
    function entry(host,onDone){
        const input=element('input'),ok=element('button','','确定'),cancel=element('button','','取消');
        input.maxLength=10;input.placeholder='新标签';input.setAttribute('aria-label','新建标签');ok.type=cancel.type='button';
        const line=element('div','asset-tag-create'),error=element('output');line.append(input,ok,cancel,error);host.append(line);input.focus();
        const submit=async()=>{
            const name=input.value.trim();if(!name || ok.disabled)return;
            ok.disabled=cancel.disabled=input.disabled=true;
            try{await post('',{name});await onDone(name);}
            catch(e){error.textContent=e.message;ok.disabled=cancel.disabled=input.disabled=false;input.focus();}
        };
        ok.onclick=submit;cancel.onclick=()=>onDone();
        input.onkeydown=e=>{
            if(e.isComposing)return;
            if(['Enter','Escape'].includes(e.key)){e.preventDefault();e.stopPropagation();if(e.key==='Enter')submit();else onDone();}
        };
    }
    function picker(anchor,initial,apply){
        closePicker?.();
        let values=[...initial],pending=false;
        const rect=anchor.getBoundingClientRect(),pop=element('div','asset-tag-picker'),error=element('output');
        const host=anchor.closest('dialog') || document.body;
        pop.setAttribute('role','dialog');pop.setAttribute('aria-label','设置标签');
        const close=()=>{
            document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',escape,true);pop.remove();
            if(closePicker===close)closePicker=null;
        };
        const outside=e=>{if(!pop.contains(e.target) && !anchor.contains(e.target))close();};
        const escape=e=>{if(e.key==='Escape' && !e.isComposing && e.target.tagName!=='INPUT'){e.preventDefault();e.stopPropagation();close();}};
        closePicker=close;document.addEventListener('pointerdown',outside,true);document.addEventListener('keydown',escape,true);
        const heading=element('header'),list=element('div','asset-tag-options'),newRow=element('div');
        const plus=button('+',()=>{if(newRow.childElementCount)return;entry(newRow,async name=>{
            newRow.replaceChildren();if(name && !values.includes(name))await toggle(name);else paint();
        });});
        plus.setAttribute('aria-label','新建标签');const done=button('×',close);done.setAttribute('aria-label','关闭');
        heading.append(element('strong','','设置标签'),done);
        const subhead=element('header');subhead.append(element('span','','标签'),plus);
        function paint(){
            list.replaceChildren();plus.disabled=pending;
            for(const tag of names()){
                const item=button(tag,()=>toggle(tag));item.setAttribute('role','checkbox');item.setAttribute('aria-label',tag);item.setAttribute('aria-checked',String(values.includes(tag)));
                item.disabled=pending;list.append(item);
            }
            if(!list.childElementCount)list.append(element('small','','暂无标签'));
        }
        async function toggle(tag){
            if(pending)return;
            const before=values;values=before.includes(tag)?before.filter(v=>v!==tag):[...before,tag];
            pending=true;error.textContent='';paint();
            try{await apply(values);}
            catch(e){values=before;error.textContent=e.message;}
            finally{pending=false;paint();}
        }
        pop.append(heading,subhead,newRow,list,error);host.append(pop);paint();
        pop.style.left=Math.max(6,Math.min(rect.left,innerWidth-pop.offsetWidth-6))+'px';
        pop.style.top=Math.max(6,Math.min(rect.bottom+4,innerHeight-pop.offsetHeight-6))+'px';
        done.focus();
    }
    async function assign(items,tags){
        const stored=storedNames(),library_id=library().id;
        for(const name of tags.filter(tag=>suggested.includes(tag) && !stored.has(tag))){
            try{await post('',{name,library_id});}catch(error){if(error.status!==409)throw error;}
        }
        await post('/assign',{ids:items.map(i=>i.id),tags,library_id});
        for(const item of items)item.tags=[...tags];
    }
    function batch(items){
        return new Promise(resolve=>{
            const dialog=element('dialog','asset-tag-batch'),field=element('div','asset-tag-choice'),options=element('div','asset-tag-options');
            const head=element('header'),actions=element('footer'),error=element('output');
            dialog.setAttribute('aria-label','修改标签');options.setAttribute('role','listbox');options.hidden=true;
            let value='';
            const select=button('请选择标签',()=>{options.hidden=!options.hidden;select.setAttribute('aria-expanded',String(!options.hidden));});
            select.setAttribute('aria-label','请选择标签');select.setAttribute('aria-haspopup','listbox');select.setAttribute('aria-expanded','false');
            for(const tag of names()){
                const option=button(tag,()=>{
                    value=tag;select.textContent=tag;save.disabled=false;options.hidden=true;select.setAttribute('aria-expanded','false');
                    for(const row of options.children)row.setAttribute('aria-selected',String(row===option));select.focus();
                });option.setAttribute('role','option');option.setAttribute('aria-label',tag);option.setAttribute('aria-selected','false');options.append(option);
            }
            if(!options.childElementCount)options.append(element('small','','暂无标签'));
            field.append(select,options);
            const x=button('×',()=>dialog.close());x.setAttribute('aria-label','关闭');head.append(element('strong','','修改标签'),x);
            const cancel=button('取消',()=>dialog.close()),save=button('确定',async()=>{
                save.disabled=select.disabled=cancel.disabled=x.disabled=true;options.hidden=true;
                try{await assign(items,[value]);dialog.close('save');}
                catch(e){error.textContent=e.message;save.disabled=select.disabled=cancel.disabled=x.disabled=false;}
            });
            save.disabled=true;dialog.onpointerdown=e=>{if(!field.contains(e.target)){options.hidden=true;select.setAttribute('aria-expanded','false');}};
            dialog.oncancel=e=>{if(select.disabled || !options.hidden){e.preventDefault();options.hidden=true;select.setAttribute('aria-expanded','false');}};
            dialog.onclose=()=>{dialog.remove();resolve(dialog.returnValue==='save');};
            actions.append(cancel,save);dialog.append(head,element('p','','已选择 '+items.length+' 项素材'),field,error,actions);
            document.body.append(dialog);dialog.showModal();
        });
    }
    function filters(host,value,select){
        const row=element('div','asset-tag-filters');row.setAttribute('role','group');row.setAttribute('aria-label','标签筛选');
        for(const tag of ['',...names()]){
            const item=button(tag || '全部',()=>select(tag));item.setAttribute('aria-pressed',String(value===tag));row.append(item);
        }
        const create=button('新建标签',()=>{if(!row.querySelector('input'))entry(row,()=>select(value));});
        row.append(create);host.append(row);
    }
    return {picker,batch,assign,filters,close:()=>closePicker?.()};
}
