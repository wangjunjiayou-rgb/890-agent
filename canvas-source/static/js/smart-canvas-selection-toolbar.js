const layouts=[['grid','宫格排列','grid-2x2'],['horizontal','水平排列','columns-3'],['vertical','垂直排列','rows-3']];
let currentSelection='',currentLayout='grid';
const downloads=new Map();

export function selectedAssets(items){
    return items.flatMap(n=>{
        if(n.type==='text' && n.prompt?.trim())return [{kind:'text',text:n.prompt,name:n.title}];
        if(!n.url)return [];
        const kind=({director:'image',edit:'video'})[n.type] || n.type;
        return ['image','video','audio'].includes(kind)?[{kind,name:n.title,url:n.url}]:[];
    });
}

export function arrangedSelection(items,mode,dimensions){
    const ordered=[...items].sort((a,b)=>(a.title || '').localeCompare(b.title || '',undefined,{numeric:true}));
    const sizes=ordered.map(dimensions),width=Math.max(...sizes.map(s=>s[0])),height=Math.max(...sizes.map(s=>s[1]));
    const left=Math.min(...items.map(n=>n.x)),top=Math.min(...items.map(n=>n.y)),cols=Math.ceil(Math.sqrt(items.length));
    let x=left,y=top;
    return ordered.map((n,i)=>{
        if(mode==='grid')return {n,x:left+(i%cols)*(width+100),y:top+Math.floor(i/cols)*(height+100)};
        const pos={n,x,y};
        if(mode==='horizontal')x+=sizes[i][0]+100;else y+=sizes[i][1]+100;
        return pos;
    });
}

export function ordinarySelectionTools(bar,items,{button,element,icon,menu,hideMenu,arrange,group,save,duplicate,chat,json,refresh}){
    const key=JSON.stringify(items.map(n=>n.id).sort()),assets=selectedAssets(items);
    if(currentSelection!==key){currentSelection=key;currentLayout='grid';}
    bar.classList.add('ordinary-selection-tools');bar.setAttribute('role','toolbar');bar.setAttribute('aria-label','多选节点操作');
    function dropdown(label,glyph,options,iconOnly=false){
        const trigger=button(iconOnly?'':label,()=>{
            if(trigger.getAttribute('aria-expanded')==='true'){hideMenu();return;}
            const rect=trigger.getBoundingClientRect(),list=element('div','selection-choices');
            list.setAttribute('role','menu');list.setAttribute('aria-label',label);
            for(const entry of options){
                const row=button(entry.label,()=>{hideMenu();entry.run();},entry.icon);
                row.setAttribute('role',entry.checked===undefined?'menuitem':'menuitemradio');
                if(entry.checked!==undefined)row.setAttribute('aria-checked',String(entry.checked));
                if(entry.reason){row.disabled=true;row.title=entry.reason;}
                list.append(row);
            }
            menu(rect.left,rect.bottom+4,[list],trigger);
        },glyph);
        trigger.append(icon('chevron-down'));trigger.setAttribute('aria-label',label==='打组'?'打组菜单':label);trigger.title=label;
        trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');return trigger;
    }
    const layout=layouts.find(([v])=>v===currentLayout);
    bar.append(dropdown(layout[1],layout[2],layouts.map(([value,label,icon])=>({label,icon,checked:value===currentLayout,run:()=>{currentLayout=value;arrange(value);}})),true),element('i','selection-divider'));
    const saveButton=button('保存到资产',()=>save(assets),'folder-plus');saveButton.disabled=!assets.length;
    const copy=button('创建副本',duplicate,'copy');copy.title='复制全部，包括连线';
    const invalid=items.length>25 || items.some(n=>n.type!=='image' || n.sliceGroup);
    bar.append(saveButton,copy,element('i','selection-divider'),dropdown('打组','group',[
        {label:'打组',icon:'group',run:()=>group(false)},
        {label:'合并分镜组',icon:'gallery-horizontal-end',reason:invalid?'分镜组仅支持未成组的图片节点，且组内节点数量不可超过25个':'',run:()=>group(true)}
    ]));
    const progress=downloads.get(key);
    const download=button('',async()=>{
        if(progress){progress.cancelled=true;if(progress.id)await json('/api/storage/exports/'+progress.id+'/cancel',{method:'POST'});return;}
        if(downloads.has(key) || !assets.length)return;
        const task={};downloads.set(key,task);refresh();
        try{
            const filename='画布素材.zip';
            let job=await json('/api/storage/exports',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({items:assets,filename})});
            task.id=job.id;const base='/api/storage/exports/'+encodeURIComponent(job.id);
            if(task.cancelled){await json(base+'/cancel',{method:'POST'});return;}
            while(['queued','running'].includes(job.status) && !task.cancelled){
                await new Promise(resolve=>setTimeout(resolve,180));job=await json(base);
            }
            if(task.cancelled || job.status==='cancelled')return;
            if(job.status!=='completed')throw Error(job.error || '导出失败');
            const a=element('a');a.href=base+'/download';a.download=filename;document.body.append(a);a.click();a.remove();
        }finally{downloads.delete(key);refresh();}
    },progress?'square':'download');
    download.disabled=!assets.length;download.setAttribute('aria-label',progress?'停止批量下载':'批量下载');
    download.title=progress?'停止批量下载':assets.length?'批量下载':'当前选区无可下载的资源';
    bar.append(download,element('i','selection-divider'),button('添加到Chat',()=>chat(false),'message-square-plus'),button('创建为Skill',()=>chat(true),'sparkles'));
}
