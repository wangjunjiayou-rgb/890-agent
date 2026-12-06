export function legacyRoleText(detail,id,profile,definition,title){
    const edits=detail.legacyRoleText?.[id];
    return {
        name:edits?.name ?? (profile?.character || definition?.name || title || ''),
        description:edits?.description ?? (definition?.description || profile?.description || '')
    };
}

// A legacy row can also contain a typed character without a linked asset.
export function legacyRoleSlots(detail,linked){
    const slots=[...linked];
    detail.legacyUnlinkedRoles?.forEach((text,column)=>{
        if(!text)return;
        if(slots.length<column)slots.length=column;
        slots.splice(column,0,{unlinkedText:text});
    });
    return slots;
}

export function bindLegacyShotReorder(rows,move){
    let source,target;
    function mark(row){
        target?.classList.remove('legacy-drop-row');target=row;
        target?.classList.add('legacy-drop-row');
    }
    function clear(){
        source?.classList.remove('legacy-drag-row');source=null;mark(null);
    }
    rows.ondragstart=event=>{
        const grip=event.target.closest('.legacy-shot-grip');
        if(!grip)return;
        source=grip.closest('tr');source.classList.add('legacy-drag-row');
        event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('application/x-smart-script-row',String(source.sectionRowIndex));
    };
    rows.ondragover=event=>{
        if(!source)return;
        event.preventDefault();event.dataTransfer.dropEffect='move';
        const row=event.target.closest('tr');mark(row===source?null:row);
    };
    rows.ondragleave=event=>{if(!rows.contains(event.relatedTarget))mark(null);};
    rows.ondragend=clear;
    rows.ondrop=event=>{
        if(!source)return;
        event.preventDefault();
        const from=source.sectionRowIndex,to=event.target.closest('tr')?.sectionRowIndex;
        clear();if(to!==undefined && to!==from)move(from,to);
    };
    rows.onkeydown=event=>{
        if(!event.target.matches('.legacy-shot-grip') || !['ArrowUp','ArrowDown'].includes(event.key))return;
        event.preventDefault();event.stopPropagation();
        const from=event.target.closest('tr').sectionRowIndex,to=from+(event.key==='ArrowUp'?-1:1);
        if(!rows.rows[to])return;
        move(from,to);rows.rows[to].querySelector('.legacy-shot-grip').focus();
    };
}

export function legacyTextField(element,label,placeholder,value,onCommit){
    const field=element('span','legacy-text-field',value);
    field.tabIndex=0;field.setAttribute('role','button');field.setAttribute('aria-label',label);
    field.dataset.placeholder=placeholder;field.title=value || placeholder;
    function edit(){
        if(field.querySelector('textarea'))return;
        const editor=element('textarea');editor.value=value;editor.setAttribute('aria-label',label);
        function finish(commit,focus){
            editor.onblur=null;
            if(commit && editor.value!==value){value=editor.value;onCommit(value);}
            field.textContent=value;field.title=value || placeholder;
            field.tabIndex=0;field.setAttribute('role','button');
            if(focus)field.focus();
        }
        editor.onblur=()=>finish(true,false);
        editor.onkeydown=event=>{
            if(event.isComposing || (event.key!=='Escape' && (event.key!=='Enter' || event.shiftKey)))return;
            event.preventDefault();event.stopPropagation();finish(event.key==='Enter',true);
        };
        field.tabIndex=-1;field.removeAttribute('role');
        field.replaceChildren(editor);editor.focus();editor.select();
    }
    field.ondblclick=edit;
    field.onkeydown=event=>{
        if(event.target===field && event.key==='Enter'){event.preventDefault();edit();}
    };
    return field;
}

export function legacyScriptCsv(node,graph){
    if(!node.shots?.length)return '';
    const assets=new Map(graph.nodes.map(asset=>[asset.id,asset]));
    const definitions=new Map((node.scriptAssets || []).map(asset=>[asset.id,asset]));
    const linkedIds=new Set(graph.connections.filter(edge=>edge.to===node.id).map(edge=>edge.from));
    const linked=graph.nodes.filter(asset=>linkedIds.has(asset.id) && asset.url && ['image','director'].includes(asset.type) && asset.scriptBatchOwner!==node.id);
    const rows=node.shots.map((description,i)=>{
        const detail=node.shotFields?.[i] || {};
        const refs=detail.assetRefs ?? linked.map(asset=>({id:asset.id,role:'角色'}));
        const roles=refs.filter(ref=>ref.role==='角色').map(ref=>{
            const asset=assets.get(ref.id),definition=definitions.get(ref.id),profile=ref.roleAsset || asset?.roleAsset;
            const url=asset?.url && (asset.userUpload?.url===asset.url && asset.userUpload.sourceUrl || asset.url);
            const text=legacyRoleText(detail,ref.id,profile,definition,asset?.title);
            return [text.name,text.description,url?new URL(url,document.baseURI).href:''];
        });
        return {description,detail,roles:legacyRoleSlots(detail,roles).map(role=>role?.unlinkedText
            ?[role.unlinkedText.name,role.unlinkedText.description,'']:role)};
    });
    const count=rows.reduce((max,row)=>Math.max(max,row.roles.length),0);
    const roleHeaders=Array.from({length:count},(_,i)=>['角色'+(i+1),'角色描述'+(i+1),'角色图'+(i+1)]).flat();
    const records=[['镜号','时长','画面描述',...roleHeaders,'视频参考图','景别','表情','道具','光影氛围','音效','对白','分镜提示词','视频提示词']];
    rows.forEach(({description,detail,roles},i)=>{
        const columns=Array.from({length:count},(_,j)=>roles[j] || ['','','']).flat();
        records.push([i+1,detail.duration || 5,description,...columns,detail.videoReference?.referenceFrameImage,
            detail.size,detail.emotion,detail.props,detail.lighting,detail.sound,detail.dialogue,detail.finalPrompt,detail.motionPrompt]);
    });
    const cell=value=>{
        const text=String(value ?? '');
        return /[,"\r\n]/.test(text)?'"'+text.replaceAll('"','""')+'"':text;
    };
    return '\uFEFF'+records.map(record=>record.map(cell).join(',')).join('\n');
}

export function downloadLegacyScript(node,graph){
    const csv=legacyScriptCsv(node,graph);
    if(!csv)return;
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8;'}));
    link.download=((node.title || '脚本').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').trim() || 'file')+'.csv';
    try{link.click();}finally{URL.revokeObjectURL(link.href);}
}

export function legacyShotControls(node,columns,table,element,button,save){
    const controls=element('section','legacy-shot-controls'),bar=element('div'),panel=element('div','legacy-shot-panel');
    const state=node.legacyView || (node.legacyView={view:'table',hidden:[],filters:[]});
    const select=(label,items)=>{
        const input=element('select');input.setAttribute('aria-label',label);
        for(const [value,name] of items){const option=element('option','',name);option.value=value;input.append(option);}
        return input;
    };
    const view=select('脚本视图',[['table','脚本视图'],['creative','创意视图']]);view.value=state.view;
    function matches(value,{op,text}){
        if(op==='包含')return value.toLowerCase().includes(text.toLowerCase());
        if(op==='等于')return value===text;
        if(!value.trim() || !text.trim() || !Number.isFinite(Number(value)) || !Number.isFinite(Number(text)))return false;
        return op==='大于'?Number(value)>Number(text):Number(value)<Number(text);
    }
    function apply(){
        table.classList.toggle('legacy-creative',state.view==='creative');
        for(const row of table.rows){
            for(const cell of row.cells){
                const label=columns[cell.cellIndex];cell.dataset.field=label;cell.hidden=state.hidden.includes(label);
            }
            if(row.parentElement.tagName==='TBODY'){
                row.hidden=state.filters.some(filter=>{
                    const cell=row.cells[columns.indexOf(filter.field)];
                    return cell && !matches(cell.dataset.filterValue ?? cell.querySelector('input,textarea')?.value ?? cell.textContent,filter);
                });
            }
        }
    }
    const update=()=>{apply();save();};
    view.onchange=()=>{state.view=view.value;update();};
    let open='';
    const fieldBtn=button('字段',()=>toggle('fields')),filterBtn=button('筛选',()=>toggle('filters'));
    function render(){
        fieldBtn.setAttribute('aria-expanded',String(open==='fields'));filterBtn.setAttribute('aria-expanded',String(open==='filters'));
        panel.replaceChildren();panel.hidden=!open;
        if(open==='fields'){
            const fields=columns.slice(1,-1);
            const setAll=hidden=>{state.hidden=hidden;update();render();};
            panel.append(element('strong','','字段可见性'),button('全部显示',()=>setAll([])),button('全部隐藏',()=>setAll([...fields])));
            for(const field of fields){
                const label=element('label'),check=element('input');check.type='checkbox';check.checked=!state.hidden.includes(field);
                check.onchange=()=>{state.hidden=state.hidden.filter(v=>v!==field);if(!check.checked)state.hidden.push(field);update();};
                label.append(check,document.createTextNode(field));panel.append(label);
            }
        }else if(open==='filters'){
            const field=select('筛选字段',columns.slice(0,-1).map(v=>[v,v])),op=select('筛选条件',['包含','等于','大于','小于'].map(v=>[v,v]));
            const value=element('input');value.setAttribute('aria-label','筛选值');value.placeholder='输入筛选值...';
            const add=()=>{const text=value.value.trim();if(text){state.filters.push({field:field.value,op:op.value,text});update();render();}};
            const submit=button('添加',add);submit.disabled=true;value.oninput=()=>{submit.disabled=!value.value.trim();};
            value.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();add();}};
            panel.append(element('strong','','筛选条件'));
            for(const [index,filter] of state.filters.entries())panel.append(button(filter.field+' '+filter.op+' '+filter.text+' ×',()=>{
                state.filters.splice(index,1);update();render();
            }));
            panel.append(field,op,value,submit,button('清除全部',()=>{state.filters=[];update();render();}));
        }
    }
    function toggle(value){open=open===value?'':value;render();}
    bar.append(view,fieldBtn,filterBtn);controls.append(bar,panel);render();return {controls,apply};
}
