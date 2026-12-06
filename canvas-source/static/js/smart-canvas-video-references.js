const officialNames=['固定镜头','跟随拍摄','盘旋抬升','盘旋下降','镜头上摇','镜头下摇','镜头左摇','镜头右摇','镜头上升','镜头下降','镜头左移','镜头右移','镜头前推','镜头后移','变焦推进','变焦拉远','柯克变焦','环绕拍摄','滚筒旋转','第一视角','无人机','高空航拍','手持拍摄'];
const movements=officialNames.map((name,i)=>({id:String(i+1),name,prompt:name,image:'/static/images/canvas-directions/movement/'+(i+1)+'.webp'}));
const userKey=()=>localStorage.getItem('gpt_chat_browser_user') || 'local';
function stored(key,initial){
    try{const data=JSON.parse(localStorage.getItem('video-generator.'+userKey()+'.'+key));return Array.isArray(data)?data:initial;}
    catch{return initial;}
}
function store(key,data){localStorage.setItem('video-generator.'+userKey()+'.'+key,JSON.stringify(data));}

export function chooseVideoRole({element:E,button:B,icons,roles,official,existingUrls=[],additionalCount=Infinity,apply}){
    const d=E('dialog','video-motion-library role-reference-library'),head=E('header'),tabs=E('div','video-library-tabs');
    const filters=E('div','role-reference-filters'),panels=E('div','role-reference-panels'),list=E('div','video-motion-grid'),detail=E('section','role-reference-detail'),foot=E('footer');
    const selected=E('div','role-reference-selected'),searchBox=E('div','role-reference-search'),search=E('input'),feedback=E('p','preset-error');
    d.setAttribute('aria-label','角色库');tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','角色库分类');
    selected.setAttribute('role','group');selected.setAttribute('aria-label','已选角色资产');feedback.setAttribute('role','status');feedback.hidden=true;
    search.type='search';search.placeholder='搜索角色';search.setAttribute('aria-label','搜索角色');
    const picked=new Map(),existing=new Set(existingUrls),criteria=new Map();
    const officialNames={'角色立绘':'人物全身图','角色头像':'面部特写','表情参考':'表情九宫格','三视图':'人物看板'};
    const personalNames={'角色头像':'肖像','角色立绘':'全身','表情参考':'表情','三视图':'角色设定'};
    let tab='mine',shown=null,busy=false,limit=30,savedClick,searchTimer,query='';
    function roleParts(role){
        const names=tab==='official'?officialNames:personalNames,order=Object.keys(names),unique=new Map();
        for(const p of role.parts){
            if(!p.url || unique.has(p.url))continue;
            unique.set(p.url,{...p,slot:p.name,name:names[p.name] || p.name,roleName:role.name});
        }
        return [...unique.values()].sort((a,b)=>(order.includes(a.slot)?order.indexOf(a.slot):order.length)-(order.includes(b.slot)?order.indexOf(b.slot):order.length));
    }
    function uniqueParts(groups){return [...new Map([...groups.values()].flat().map(p=>[p.url,p])).values()];}
    function choose(role,parts){
        const next=new Map(picked);if(parts.length)next.set(role,parts);else next.delete(role);
        if(uniqueParts(next).filter(p=>!existing.has(p.url)).length>additionalCount){
            const left=Math.max(0,additionalCount-uniqueParts(picked).filter(p=>!existing.has(p.url)).length);
            feedback.textContent='最多还可选择 '+left+' 张图片，请进入角色资产详情调整选择';feedback.hidden=false;paint();return;
        }
        feedback.hidden=true;
        if(parts.length)picked.set(role,parts);else picked.delete(role);paint();
    }
    function toggleRole(role){
        if(picked.has(role)){choose(role,[]);return;}
        const parts=roleParts(role),turnaround=parts.find(p=>p.slot==='三视图');
        choose(role,turnaround?[turnaround]:parts);
    }
    const confirm=B('添加',async()=>{
        if(busy || !picked.size)return;
        busy=true;paint();
        try{const parts=uniqueParts(picked).filter(p=>!existing.has(p.url));if(parts.length)await apply(parts);d.close();}
        catch(error){feedback.textContent=error?.message || String(error);feedback.hidden=false;}
        finally{busy=false;paint();}
    });
    const cancel=B('取消',()=>{if(picked.size){picked.clear();feedback.hidden=true;paint();}else d.close();});
    const close=B('',()=>{if(shown)showDetail(null);else d.close();},'x');
    const back=B('',()=>showDetail(null),'arrow-left');back.setAttribute('aria-label','返回角色库');
    const searchButton=B('',()=>{searchBox.hidden=false;searchButton.hidden=true;search.focus();},'search');searchButton.setAttribute('aria-label','搜索角色');
    const clear=B('',()=>{if(search.value){search.value='';updateSearch();search.focus();}else{searchBox.hidden=true;searchButton.hidden=false;searchButton.focus();}},'x');
    function paint(){
        const viewing=Boolean(shown);
        confirm.disabled=busy || !picked.size;cancel.disabled=close.disabled=back.disabled=busy;
        close.setAttribute('aria-label',viewing?'关闭角色资产':'关闭角色库');back.hidden=!viewing;
        filters.inert=tabs.inert=list.inert=busy || viewing;detail.inert=selected.inert=busy;
        d.dataset.detail=String(viewing);selected.replaceChildren();
        for(const [role,parts] of picked){
            const whole=parts.length===new Set(role.parts.map(p=>p.url).filter(Boolean)).size;
            for(const part of whole?[{url:role.cover || parts[0].url,name:role.name}]:parts){
                const thumbnail=E('div','role-reference-thumb'),remove=B('×',()=>choose(role,whole?[]:parts.filter(p=>p.url!==part.url)));
                remove.setAttribute('aria-label','取消选择'+part.name);thumbnail.title=role.name+' · '+part.name;
                const img=E('img');img.src=part.url;img.alt=part.name;thumbnail.append(img,remove);selected.append(thumbnail);
            }
        }
        for(const card of list.querySelectorAll('article')){
            const values=picked.get(card.roleRecord) || [],check=card.querySelector('input'),partial=values.length>0 && values.length<card.partCount;
            card.dataset.selected=String(values.length>0);check.checked=values.length>0;check.indeterminate=partial;
            card.firstElementChild.setAttribute('aria-pressed',String(check.checked));
        }
        for(const check of detail.querySelectorAll('input'))check.checked=Boolean(picked.get(shown)?.some(p=>p.url===check.value));
    }
    function showDetail(role){
        const previous=shown;shown=role;detail.replaceChildren();detail.hidden=!role;
        if(role){
            detail.setAttribute('role','region');detail.setAttribute('aria-label',role.name+'角色资产');
            const row=E('div','role-reference-views');
            for(const part of roleParts(role)){
                const label=E('label'),img=E('img'),check=E('input');label.dataset.wide=String(part.slot==='三视图');label.dataset.contain=String(part.slot==='角色立绘');
                img.src=part.url;img.alt=part.name;check.type='checkbox';check.value=part.url;check.setAttribute('aria-label','选择'+part.name);
                check.onchange=()=>{const current=picked.get(role) || [];choose(role,check.checked?[...current,part]:current.filter(p=>p.url!==part.url));};
                label.append(img,check);row.append(label);
            }
            detail.append(row,E('p','',role.name));
        }
        paint();icons();
        if(role)back.focus();else [...list.querySelectorAll('article')].find(card=>card.roleRecord===previous)?.querySelector('.role-reference-preview')?.focus();
    }
    function draw(){
        for(const b of tabs.children)b.setAttribute('aria-selected',String(b.dataset.key===tab));
        list.replaceChildren();const term=query.trim().toLocaleLowerCase();
        const items=(tab==='mine'?roles:official).filter(r=>[r.name,r.look,r.state].some(v=>v?.toLocaleLowerCase().includes(term)) &&
            [...criteria].every(([key,value])=>{const v=r.styling?.[key];return !value || v===value || (value==='儿童' && v==='幼年') || (tab==='mine' && ((value==='欧洲' && v==='欧美') || (value==='未指定' && (!v || v==='中性'))));}));
        for(const role of items.slice(0,limit)){
            const parts=roleParts(role);if(!parts.length)continue;
            const card=E('article'),check=E('input'),view=B('',()=>showDetail(role),'images');
            const pick=B('',event=>{if(event.detail>1)return;savedClick={role,parts:picked.get(role) || []};toggleRole(role);});
            pick.ondblclick=()=>{if(savedClick?.role===role)choose(role,savedClick.parts);showDetail(role);};
            card.roleRecord=role;card.partCount=parts.length;pick.setAttribute('aria-label','选择角色 '+role.name);
            const img=E('img');img.src=role.cover || parts[0].url;img.alt=role.name;img.loading='lazy';
            check.type='checkbox';check.setAttribute('aria-label','选择'+role.name);check.onchange=()=>toggleRole(role);
            view.className='role-reference-preview';view.setAttribute('aria-label','查看'+role.name+'角色资产');view.title='查看角色资产';
            pick.append(img);card.append(pick,check,view,E('strong','',role.name));list.append(card);
        }
        if(!items.length)list.append(E('p','','未找到人物'));
        if(limit<items.length)list.append(B('加载更多',()=>{limit+=30;draw();},null,'role-reference-more'));
        paint();icons();
    }
    function resetList(){limit=30;list.scrollTop=0;draw();}
    function updateSearch(){
        clear.setAttribute('aria-label',search.value?'清空搜索':'收起搜索');clearTimeout(searchTimer);
        searchTimer=setTimeout(()=>{query=search.value;resetList();},300);
    }
    function drawFilters(){
        filters.replaceChildren();
        const options=tab==='mine'?{'性别':['女','男','未指定'],'年龄段':['儿童','少年','青年','中年','老年'],'文化区域':['东亚','欧洲','中东','非洲','其他']}:
            {'性别':['男','女','中性'],'年龄段':['儿童','少年','青年','中年','老年'],'文化区域':['东亚','欧美','中东','非洲','奇幻']};
        for(const [key,values] of Object.entries(options)){
            const box=E('details','studio-filter-menu'),summary=E('summary','',key),choices=E('div');
            box.name='role-reference-filter';choices.setAttribute('role','menu');choices.setAttribute('aria-label',key);box.append(summary,choices);filters.append(box);
            for(const name of ['全部',...values]){
                const item=B(name,()=>{criteria.set(key,name==='全部'?'':name);box.open=false;resetList();for(const e of choices.children)e.setAttribute('aria-checked',String(e===item));});
                item.setAttribute('role','menuitemradio');item.setAttribute('aria-checked',String(name==='全部'));choices.append(item);
            }
        }
        filters.append(searchButton,searchBox);
    }
    for(const [key,name] of [['mine','我的角色库'],['official','官方角色库']]){
        const b=B(name,()=>{tab=key;criteria.clear();drawFilters();resetList();});b.dataset.key=key;b.setAttribute('role','tab');tabs.append(b);
    }
    selected.addEventListener('wheel',e=>{
        if(e.ctrlKey || Math.abs(e.deltaX)>=Math.abs(e.deltaY) || selected.scrollWidth<=selected.clientWidth)return;
        const before=selected.scrollLeft;
        selected.scrollLeft+=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?selected.clientWidth:1);
        if(before!==selected.scrollLeft)e.preventDefault();
    },{passive:false});
    search.oninput=updateSearch;searchBox.hidden=true;clear.setAttribute('aria-label','收起搜索');searchBox.append(search,clear);
    const outside=e=>{const r=d.getBoundingClientRect();return e.target===d && (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom);};
    let pressedOutside=false;
    d.addEventListener('pointerdown',e=>{pressedOutside=outside(e);});
    d.addEventListener('click',e=>{
        if(!busy && pressedOutside && outside(e))d.close();
        for(const menu of filters.querySelectorAll('details[open]'))if(!menu.contains(e.target))menu.open=false;
    },true);
    d.oncancel=e=>{const menu=filters.querySelector('details[open]');if(busy)e.preventDefault();else if(menu){e.preventDefault();menu.open=false;menu.firstElementChild.focus();}};
    panels.append(list,detail);head.append(back,tabs,close);foot.append(selected,cancel,confirm);
    detail.hidden=true;d.append(head,filters,panels,feedback,foot);document.body.append(d);d.onclose=()=>{clearTimeout(searchTimer);d.remove();};
    drawFilters();resetList();d.showModal();
}

export function videoReferenceBar({element,button,icons,mediaPicker,closeMediaPicker,actions,preset}){
    const defaults=['mark','role'],saved=stored('reference-bar',defaults);
    const bar=element('span','video-reference-bar'),popup=element('div','media-picker-popup video-reference-options');
    popup.setAttribute('aria-label','更多参考工具');
    const more=mediaPicker('更多','ellipsis',popup,'menu');more.firstElementChild.lastElementChild.remove();
    function draw(){
        const pinned=saved.filter(key=>actions.some(item=>item.id===key)).slice(0,2);
        const make=action=>{
            const b=button(action.name,()=>{closeMediaPicker();return action.run();},action.icon);
            b.dataset.videoReference=action.id;
            b.disabled=Boolean(action.reason);if(action.reason)b.title=action.reason;return b;
        };
        const entries=actions.filter(a=>pinned.includes(a.id)).map(make);
        bar.replaceChildren(...entries,preset,more);popup.replaceChildren();
        for(const a of actions){
            const row=element('div','video-reference-option'),isPinned=pinned.includes(a.id);
            const prefix=isPinned?'从参考栏取消固定':'固定到参考栏';
            const pin=button('',()=>{
                const active=saved.filter(key=>actions.some(item=>item.id===key)).slice(0,2);
                const next=active.includes(a.id)?active.filter(key=>key!==a.id):[...active,a.id];
                store('reference-bar',next);saved.splice(0,saved.length,...next);
                // Keep the open menu in the top layer and update the chips in place.
                for(const chip of [...bar.children])if(chip!==preset && chip!==more)chip.remove();
                for(const item of actions.filter(item=>next.includes(item.id)))bar.insertBefore(make(item),preset);
                updatePins(next);icons();
            },'pin','video-reference-pin');
            pin.dataset.key=a.id;pin.setAttribute('aria-label',prefix+' '+a.name);
            row.append(make(a),pin);popup.append(row);
        }
        updatePins(pinned);icons();
    }
    function updatePins(pinned){
        for(const pin of popup.querySelectorAll('.video-reference-pin')){
            const a=actions.find(action=>action.id===pin.dataset.key),active=pinned.includes(a.id);
            pin.setAttribute('aria-pressed',String(active));pin.disabled=!active && pinned.length>=2;
            pin.setAttribute('aria-label',(active?'从参考栏取消固定 ':'固定到参考栏 ')+a.name);
            pin.title=pin.disabled?'最多固定 2 个工具':pin.getAttribute('aria-label');
        }
    }
    bar.refreshAvailability=()=>{
        for(const b of bar.querySelectorAll('[data-video-reference]')){
            const reason=actions.find(action=>action.id===b.dataset.videoReference).reason;
            b.disabled=Boolean(reason);b.title=reason || '';
        }
    };
    popup.addEventListener('beforetoggle',bar.refreshAvailability);draw();return bar;
}

export function chooseVideoMotion({element:E,button:B,icons,select}){
    const d=E('dialog','video-motion-library'),head=E('header'),tabs=E('div','video-library-tabs'),list=E('div','video-motion-grid');
    d.setAttribute('aria-label','运镜');
    const search=E('input');search.type='search';search.placeholder='搜索运镜名称';search.setAttribute('aria-label',search.placeholder);
    const close=B('',()=>d.close(),'x');close.setAttribute('aria-label','关闭运镜');
    let tab='official',custom=stored('motions',[]),favorites=stored('motion-favorites',[]);
    for(const [id,label] of [['official','运镜广场'],['favorite','我的收藏'],['custom','我的运镜']]){
        const b=B(label,()=>{tab=id;draw();});b.dataset.id=id;tabs.append(b);
    }
    function edit(item){
        const form=E('dialog','video-motion-editor'),name=E('input'),prompt=E('textarea'),title=item?'编辑运镜':'新建运镜';
        form.setAttribute('aria-label',title);name.value=item?.name || '';name.maxLength=60;prompt.value=item?.prompt || '';prompt.maxLength=500;
        const fields=[[name,'运镜名称'],[prompt,'运镜提示词']].map(([input,label])=>{const row=E('label','',label);row.append(input);return row;});
        const save=B('确定',()=>{
            const value=name.value.trim(),instruction=prompt.value.trim();if(!value || !instruction)return;
            if(/[【】\n]/.test(value))throw Error('运镜名称不能包含【】或换行');
            if([...movements,...custom].some(m=>m.name===value && m.id!==item?.id))throw Error('已存在同名运镜');
            const updated={id:item?.id || crypto.randomUUID(),name:value,prompt:instruction};
            custom=item?custom.map(c=>c.id===item.id?updated:c):[updated,...custom];store('motions',custom);form.close();draw();
        });
        const validate=()=>save.disabled=!name.value.trim() || !prompt.value.trim();name.oninput=prompt.oninput=validate;validate();
        form.append(E('strong','',title),...fields,B('取消',()=>form.close()),save);d.append(form);form.onclose=()=>form.remove();form.showModal();name.focus();
    }
    function draw(){
        for(const b of tabs.children)b.setAttribute('aria-selected',String(b.dataset.id===tab));
        const all=[...movements,...custom],rows=tab==='official'?movements:tab==='custom'?custom:all.filter(v=>favorites.includes(v.id));
        list.replaceChildren();if(tab==='custom')list.append(B('新建运镜',()=>edit(),'plus','add-video-motion'));
        for(const item of rows.filter(c=>c.name.includes(search.value.trim()))){
            const card=E('article'),pick=B('',async()=>{await select(item);d.close();});pick.setAttribute('aria-label',item.name);
            if(item.image){const image=E('img');image.loading='lazy';image.src=item.image;image.alt='';pick.append(image);}
            else pick.append(E('span','motion-description',item.prompt));
            pick.append(E('strong','',item.name));card.append(pick);
            const saved=favorites.includes(item.id),fav=B('',()=>{favorites=saved?favorites.filter(v=>v!==item.id):[...favorites,item.id];store('motion-favorites',favorites);draw();},'star','motion-favorite');
            fav.setAttribute('aria-label',(saved?'取消收藏 ':'收藏 ')+item.name);fav.setAttribute('aria-pressed',String(saved));card.append(fav);
            if(tab==='custom'){
                const change=B('',()=>edit(item),'pencil','motion-edit');change.setAttribute('aria-label','编辑 '+item.name);
                const del=B('',()=>{if(!confirm('删除运镜「'+item.name+'」？'))return;custom=custom.filter(c=>c.id!==item.id);store('motions',custom);draw();},'trash-2','motion-delete');
                del.setAttribute('aria-label','删除 '+item.name);card.append(change,del);
            }
            list.append(card);
        }
        if(!list.childElementCount)list.append(E('p','',tab==='favorite'?'暂无收藏':'没有匹配的运镜'));icons();
    }
    head.append(tabs,search,close);d.append(head,list);d.onclose=()=>d.remove();search.oninput=draw;document.body.append(d);draw();d.showModal();
}
