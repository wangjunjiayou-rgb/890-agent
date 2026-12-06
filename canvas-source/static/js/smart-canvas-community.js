// Public LibTV discovery calls. Personal favorites and history belong to the active workbench user.
const api='https://api2.liblib.art/api/www/';
const stylePages=new Map();
let styleFilters,styleTags,styleModelList=[];
function savedKey(group){return 'smart-canvas.community.'+(localStorage.getItem('gpt_chat_browser_user') || 'local')+'.'+group;}
export function savedStyles(group){
    try{const rows=JSON.parse(localStorage.getItem(savedKey(group)));return Array.isArray(rows)?rows:[];}catch{return [];}
}
function remember(group,card,remove=false){
    const rows=savedStyles(group).filter(item=>item.id!==card.id);
    if(!remove)rows.unshift(card);
    localStorage.setItem(savedKey(group),JSON.stringify(group==='recent'?rows.slice(0,80):rows));
}
export function recordStyle(card,localImage){
    if(localImage && card.id.startsWith('lib:')){
        card={...card,localImage};
        const mine=savedStyles('mine'),index=mine.findIndex(row=>row.id===card.id);
        if(index!==-1){mine[index]=card;localStorage.setItem(savedKey('mine'),JSON.stringify(mine));}
    }
    remember('recent',card);
}
export function favoriteStyle(card,enabled){remember('mine',card,!enabled);}
async function query(path,payload,signal){
    let response;
    try{response=await fetch(api+path,{method:'POST',headers:{'Content-Type':'application/json'},credentials:'omit',body:JSON.stringify(payload),signal});}
    catch(error){if(signal.aborted)throw error;throw Error('无法连接风格广场，请检查网络后重试');}
    if([401,403].includes(response.status))throw Error('当前无权访问该风格目录');
    if(!response.ok)throw Error('风格列表加载失败，请重试');
    const body=await response.json();
    if(body.code!==0 || !body.data)throw Error(body.msg || '风格列表加载失败，请重试');
    return body.data;
}
async function officialStyleFilters(signal){
    if(styleFilters)return styleFilters;
    try{
        const response=await fetch(api+'landing-activities/getById?id=243',{credentials:'omit',signal:AbortSignal.any([signal,AbortSignal.timeout(5000)])});
        if(response.ok){
            const body=await response.json();
            const rows=JSON.parse(body.data.linkUrl).styleModelList;
            const types=new Set(),models=new Set();
            for(const row of rows){
                if(!Number.isInteger(row.baseType))continue;
                types.add(row.baseType);
                if(row.styleType==='template')models.add(21);
                if(row.styleType==='lora')models.add(5);
            }
            if(types.size && models.size){
                styleModelList=rows.filter(row=>row.modelKey && row.modelName);
                return styleFilters={types:[...types],models:[...models]};
            }
        }
    }catch(error){if(signal.aborted)throw error;}
    // LibTV's built-in style catalog uses General image Pro and Qwen Image when the config is unavailable.
    return {types:[40,37],models:[21,5]};
}
function normalize(row){
    const images=Array.isArray(row.images)?row.images:[];
    const remote=url=>typeof url==='string' && /^https:\/\//i.test(url);
    const video=url=>/\.(?:mp4|webm|mov|m4v)(?:[?#]|$)/i.test(url);
    const picture=url=>remote(url) && !video(url);
    const previewImage=images.map(item=>item?.imageUrl).find(picture);
    const webp=[row.webpUrl,...images.map(item=>item?.webpUrl)].find(picture);
    const cover=[row.imageUrl,...images.map(item=>item?.imageUrl)].find(remote);
    const image=(picture(cover)?cover:undefined) || webp || previewImage;
    const previewVideo=[row,...images].flatMap(item=>[item?.videoUrl,video(item?.imageUrl)?item.imageUrl:null]).find(remote);
    const animatedCover=!previewVideo && (webp || (/\.(?:gif|webp)(?:[?#]|$)/i.test(cover)?cover:undefined));
    const name=row.name || row.modelName;
    if(!row.uuid || !name || !image || !/^https:\/\//i.test(image))return null;
    const preview=new URL(animatedCover || image);
    if(!animatedCover && preview.hostname==='liblibai-online.liblib.cloud' && !preview.search)preview.searchParams.set('x-oss-process','image/resize,w_400,m_lfit/format,webp');
    const models=new Map();
    for(const type of [].concat(row.baseType || [])){
        const model=styleModelList.find(item=>item.baseType===type);
        if(model && !models.has(model.modelKey))models.set(model.modelKey,{modelKey:model.modelKey,modelName:model.modelName,icon:model.icon});
    }
    const createdAt=typeof row.createTime==='number'?row.createTime:Date.parse(row.createTime);
    return {id:'lib:'+row.uuid,name,image,thumb:preview.href,author:row.nickname || '',
        authorAvatar:row.avatar,createdAt:Number.isFinite(createdAt)?createdAt:undefined,description:row.description,
        useCount:Number.isFinite(row.runCount)?row.runCount:0,commercial:row.privilege?.includes('1') || false,
        previewImage,previewVideo,animatedCover,
        srefCode:typeof row.srefCode==='string'?row.srefCode:'',models:[...models.values()],
        width:Number(row.width)||0,height:Number(row.height)||0,version:row.versionUuid || '',model:row.modelTypeName || ''};
}

function styleModelBadge(card,element,button,copyCode){
    if(!card.models?.length)return null;
    const models=card.models,group=element('div','community-models');
    const multiple=models.length>1,first=models[0];
    const chip=button('',()=>{
        if(multiple)chip.focus();
        else if(card.srefCode)return copyCode(card.srefCode);
    },multiple?'ellipsis':null,'community-model-chip');
    group.append(chip);
    if(multiple){
        chip.setAttribute('aria-label','全部适配模型');
        const menu=element('div','community-model-menu');menu.setAttribute('role','list');
        menu.append(element('small','','全部适配模型'));
        for(const model of models){
            const entry=element('div');entry.setAttribute('role','listitem');
            if(model.icon){const img=element('img');img.alt='';img.src=model.icon;entry.append(img);}
            entry.append(document.createTextNode(model.modelName));menu.append(entry);
        }
        group.append(menu);
    }else{
        if(first.icon){const img=element('img');img.alt='';img.src=first.icon;chip.append(img);}
        chip.append(element('span','community-model-name',first.modelName));
        chip.dataset.hint=card.srefCode?'复制 sref：'+card.srefCode:first.modelName;
        chip.setAttribute('aria-label',chip.dataset.hint);
    }
    return group;
}

function styleCardCaption(card,element){
    const caption=element('div','community-card-caption'),title=element('div','community-card-title'),byline=element('div','community-byline');
    const name=element('strong','preset-caption',card.name);name.dataset.hint=card.name;title.append(name);
    if(card.commercial){
        const license=element('span','community-commercial'),icon=element('i');icon.dataset.lucide='check';
        license.append(icon,document.createTextNode('商用'));title.append(license);
    }
    const author=element('span','community-author');
    if(card.authorAvatar){const avatar=element('img');avatar.alt='';avatar.src=card.authorAvatar;avatar.loading='lazy';author.append(avatar);}
    else author.append(element('i','community-avatar'));
    author.append(element('span','',card.author || ''));byline.append(author);
    if(Number.isFinite(card.useCount)){
        const count=card.srefCode?card.useCount*(card.useCount<=50?10:5):card.useCount;
        const uses=element('span','community-use-count'),icon=element('i');icon.dataset.lucide='mouse-pointer-2';
        uses.append(icon,document.createTextNode(count>10000?(count/10000).toFixed(1)+'w':String(count)));byline.append(uses);
    }
    caption.append(title,byline);return caption;
}

function styleCategoryRow(element,button,choose){
    const row=element('div','community-categories'),list=element('div','community-category-list');
    list.setAttribute('role','group');list.setAttribute('aria-label','标签筛选');
    function arrow(direction,name,icon){
        const control=button('',()=>list.scrollBy({left:direction*list.clientWidth*.75,behavior:'smooth'}),icon);
        control.setAttribute('aria-label',name);control.hidden=true;return control;
    }
    const previous=arrow(-1,'向左滚动标签','chevron-left'),next=arrow(1,'向右滚动标签','chevron-right');
    function arrows(){previous.hidden=list.scrollLeft<1;next.hidden=list.scrollLeft+list.clientWidth>=list.scrollWidth-1;}
    function select(active){for(const item of list.children)item.setAttribute('aria-pressed',String(item===active));}
    function add(name,ids){
        const item=button(name,()=>{if(item.getAttribute('aria-pressed')!=='true'){select(item);choose(ids);}});
        item.setAttribute('aria-pressed',String(!ids.length));list.append(item);arrows();
    }
    add('推荐',[]);row.append(list,previous,next);list.onscroll=arrows;
    const observer=new ResizeObserver(arrows);observer.observe(list);
    return {row,add,reset:()=>{select(list.firstElementChild);list.scrollLeft=0;},dispose:()=>observer.disconnect()};
}

export function communityView({element,button,icons,dialog,apply,modality='image',initialTab='plaza',standalone=false,privateCards=[],replacing}){
    const view=element('div','community-view'),tools=element('div','community-tools'),filters=element('div','community-filters');
    const grid=element('div','community-grid'),status=element('div','community-status');
    const scroll=standalone && modality==='image'?element('div','community-scroll'):null;
    const movies=new Map(),inView=new WeakSet(),mountedRows=new Map();
    const imageKey=card=>JSON.stringify([card.id,card.version || '',card.image]);
    const storedImages=new Map([...savedStyles('mine'),...savedStyles('recent')].filter(card=>card.localImage).map(card=>[imageKey(card),card.localImage]));
    function withStoredImage(card){
        const localImage=storedImages.get(imageKey(card));
        return localImage && !card.localImage?{...card,localImage}:card;
    }
    function showImage(img,card,preferred){
        const sources=[...new Set([preferred===card.image?card.localImage:null,preferred,card.localImage,card.image].filter(Boolean))];
        function next(){img.src=sources.shift();if(!sources.length)img.removeEventListener('error',next);}
        img.addEventListener('error',next);next();
    }
    let renderedColumns=0,renderedTotal=0;
    const nearby=scroll && new IntersectionObserver(entries=>{
        for(const {target:pick,isIntersecting} of entries){
            const item=movies.get(pick);
            if(isIntersecting && item)mountVideo(pick,item,false);
        }
    },{rootMargin:'600px',threshold:.1});
    const visible=scroll && new IntersectionObserver(entries=>{
        for(const {target:video,isIntersecting} of entries){
            if(!video.isConnected)continue;
            if(isIntersecting){inView.add(video);if(video.hasAttribute('src'))video.play().catch(()=>{});}
            else{inView.delete(video);video.pause();}
        }
    });
    function unmountVideo(item){
        const video=item.video;if(!video)return;
        visible.unobserve(video);inView.delete(video);video.onerror=video.oncanplay=null;
        video.pause();video.removeAttribute('src');video.load();video.remove();item.video=null;
    }
    function mountVideo(pick,item,eager){
        nearby.unobserve(pick);
        if(item.video || item.failed)return;
        const video=item.video=element('video');
        video.muted=true;video.loop=true;video.playsInline=true;video.disablePictureInPicture=true;
        video.preload=eager?'auto':'metadata';video.poster=pick.querySelector('img').src;video.setAttribute('aria-hidden','true');
        video.oncanplay=()=>{if(inView.has(video))video.play().catch(()=>{});};
        video.onerror=()=>{item.failed=true;unmountVideo(item);};
        video.src=item.url;pick.append(video);visible.observe(video);
    }
    function releaseGrid(){
        nearby?.disconnect();visible?.disconnect();
        for(const item of movies.values())unmountVideo(item);
        movies.clear();
    }
    function clearGrid(){
        releaseGrid();mountedRows.clear();renderedColumns=renderedTotal=0;
        grid.replaceChildren();grid.style.height='';
    }
    let tab=initialTab,items=[],page=0,more=false,category=[],keyword='',requestId='',pending,busy=false;
    let session=crypto.randomUUID();
    const controller=new AbortController(),signal=controller.signal;
    let searchTimer,copyTimer,officialFilters,loading=false,failed=false,pageFrame;
    const categoryRow=standalone?styleCategoryRow(element,button,ids=>{category=ids;load();}):null;
    function dispose(){releaseGrid();clearTimeout(searchTimer);clearTimeout(copyTimer);cancelAnimationFrame(pageFrame);resize?.disconnect();categoryRow?.dispose();controller.abort();pending?.abort();}
    dialog.addEventListener('close',dispose,{once:true});
    async function copyCode(code){
        let message;
        try{await navigator.clipboard.writeText(code);message='已复制 sref：'+code;}
        catch{message='复制失败，请检查剪贴板权限';}
        if(signal.aborted)return;
        let notice=view.querySelector('.community-copy-notice');
        if(!notice){notice=element('div','viewport-toast community-copy-notice');notice.setAttribute('role','status');view.append(notice);}
        notice.textContent=message;clearTimeout(copyTimer);copyTimer=setTimeout(()=>notice.remove(),2500);
    }
    const search=element('input');search.type='search';search.placeholder='搜索风格';search.setAttribute('aria-label','搜索风格');
    const commercial=element('input');commercial.type='checkbox';
    const license=element('label');license.append(commercial,document.createTextNode('仅看可商用'));
    const submitSearch=()=>{clearTimeout(searchTimer);keyword=search.value.trim();load();};
    const compactSearch=()=>standalone && tab==='plaza';
    const field=standalone?element('div','community-keyword'):null;
    const searchBtn=button('',()=>{if(compactSearch()){displaySearch(true);search.focus();}else submitSearch();},'search');
    searchBtn.setAttribute('aria-label','搜索风格');
    const clear=button('',()=>{
        if(search.value){search.value='';submitSearch();search.focus();}
        else{displaySearch(false);searchBtn.focus();}
    },'x');
    clear.setAttribute('aria-label','清空关键词');
    function displaySearch(open){
        field?.toggleAttribute('data-compact',compactSearch());
        search.hidden=compactSearch() && !open;
        clear.hidden=!compactSearch() || !open;
        searchBtn.hidden=compactSearch() && open;
        if(compactSearch())searchBtn.setAttribute('aria-expanded',String(open));
        else searchBtn.removeAttribute('aria-expanded');
    }
    const filter=button('',()=>{filters.hidden=!filters.hidden;filter.setAttribute('aria-expanded',String(!filters.hidden));},'sliders-horizontal');
    filter.setAttribute('aria-label','筛选风格');filter.setAttribute('aria-expanded','false');filters.hidden=true;
    const categories=element('select');categories.setAttribute('aria-label','风格分类');categories.append(new Option('推荐',''));
    filters.append(categories);categories.onchange=()=>{category=categories.value.split(',').filter(Boolean).map(Number);load();};
    commercial.onchange=()=>load();
    search.onkeydown=e=>{
        if(e.isComposing)return;
        if(e.key==='Enter'){e.preventDefault();submitSearch();}
        if(e.key==='Escape' && compactSearch()){e.preventDefault();e.stopPropagation();dialog.close();}
    };
    search.oninput=e=>{
        clearTimeout(searchTimer);
        if(e.isComposing)return;
        if(compactSearch())searchTimer=setTimeout(submitSearch,250);
        else if(!search.value && keyword)submitSearch();
    };
    search.addEventListener('compositionend',()=>{if(compactSearch()){clearTimeout(searchTimer);searchTimer=setTimeout(submitSearch,250);}});
    if(standalone){
        field.append(search,clear,searchBtn);
        field.addEventListener('focusout',e=>{
            if(e.target!==searchBtn && compactSearch() && !search.value && !field.contains(e.relatedTarget))displaySearch(false);
        });
        tools.append(categoryRow.row,license,field);
    }else tools.append(license,search,searchBtn,filter);
    displaySearch(false);
    const controls=element('div','preset-tabs');
    const tabs=[['mine','我的风格库'],['plaza','官方风格库'],['recent','最近使用']];
    function changeTab(next){
        if(busy)return;
        clearTimeout(searchTimer);tab=next;search.value=keyword='';displaySearch(false);categories.value='';category=[];categoryRow?.reset();filters.hidden=true;filter.setAttribute('aria-expanded','false');
        for(const t of controls.children)t.setAttribute('aria-pressed',String(t.dataset.tab===tab));
        load();
    }
    if(standalone){
        const heading=element('div','preset-library-head');
        for(const [id,title] of tabs){const b=button(title,()=>changeTab(id));b.dataset.tab=id;b.setAttribute('aria-pressed',String(id===tab));controls.append(b);}
        const close=button('',()=>dialog.close(),'x');close.setAttribute('aria-label','关闭风格库');heading.append(controls,close);view.append(heading);
    }
    view.append(tools,filters);
    const resize=scroll?new ResizeObserver(schedulePageCheck):null;
    if(scroll){
        scroll.append(grid,status);view.append(scroll);
        scroll.onscroll=schedulePageCheck;resize.observe(scroll);
        grid.addEventListener('load',schedulePageCheck,true);grid.addEventListener('error',schedulePageCheck,true);
        const tip=element('span','community-card-hint');
        tip.id='style-hint-'+crypto.randomUUID();tip.popover='manual';tip.setAttribute('role','tooltip');view.append(tip);
        let anchor,delay;
        function hideHint(){
            clearTimeout(delay);anchor?.removeAttribute('aria-describedby');anchor=null;
            if(tip.matches(':popover-open'))tip.hidePopover();
        }
        function showHint(e){
            const target=e.target.closest('[data-hint]');
            if(target===anchor)return;
            hideHint();if(!target)return;
            anchor=target;delay=setTimeout(()=>{
                if(!target.isConnected || !dialog.open)return;
                tip.textContent=target.dataset.hint;
                target.setAttribute('aria-describedby',tip.id);tip.showPopover({source:target});
            },300);
        }
        grid.addEventListener('pointerover',showHint);
        grid.addEventListener('pointerleave',hideHint);grid.addEventListener('pointerdown',hideHint);
        grid.addEventListener('focusin',e=>{if(e.target.matches(':focus-visible'))showHint(e);});
        grid.addEventListener('focusout',hideHint);scroll.addEventListener('scroll',hideHint);
        signal.addEventListener('abort',hideHint,{once:true});
    }else view.append(grid,status);
    function schedulePageCheck(){
        if(!scroll || pageFrame || signal.aborted)return;
        pageFrame=requestAnimationFrame(()=>{
            pageFrame=0;
            if(!dialog.open || !scroll.clientHeight || !items.length)return;
            const metrics=updateRows();if(!metrics)return;
            const {rowHeight,capacity}=metrics;
            if(tab!=='plaza' || !more || loading || failed)return;
            const nearEnd=scroll.scrollHeight-scroll.clientHeight-scroll.scrollTop<=2*rowHeight;
            if(nearEnd){load(true);return;}
            if(items.length>=2*capacity)return;
            const firstScreen=[...grid.querySelectorAll('article')].filter(card=>Number(card.getAttribute('aria-posinset'))<=capacity);
            if(firstScreen.length===Math.min(capacity,items.length) && firstScreen.every(card=>card.querySelector('img')?.complete))load(true);
        });
    }
    function updateRows(){
        const style=getComputedStyle(grid),tracks=style.gridTemplateColumns.split(' '),width=parseFloat(tracks[0]);
        if(!width)return;
        const columns=tracks.length,gap=parseFloat(style.rowGap);
        const measured=renderedColumns===columns && grid.querySelector('article')?.getBoundingClientRect().height;
        const rowHeight=measured?measured+gap:Math.round(width*238/178+60+gap);
        const height=scroll.clientHeight,capacity=Math.ceil(height/rowHeight)*columns;
        const overscan=Math.max(2,Math.ceil(1.5*height/rowHeight)),count=Math.ceil(items.length/columns);
        const top=Math.min(count-1,Math.floor(scroll.scrollTop/rowHeight));
        const first=Math.max(0,top-overscan),last=Math.min(count-1,Math.ceil((scroll.scrollTop+height)/rowHeight)-1+overscan);
        const focused=document.activeElement,card=focused?.closest('.preset-card');
        const index=card && grid.contains(card)?Number(card.getAttribute('aria-posinset'))-1:-1;
        const control=index>=0?[...card.querySelectorAll('button')].indexOf(focused):-1;
        grid.style.height=count*rowHeight+'px';
        for(const [i,row] of mountedRows){
            if(renderedColumns===columns && i>=first && i<=last)continue;
            for(const pick of row.querySelectorAll('.preset-card-main')){
                const item=movies.get(pick);if(!item)continue;
                nearby.unobserve(pick);unmountVideo(item);movies.delete(pick);
            }
            row.remove();mountedRows.delete(i);
        }
        const resized=renderedColumns!==columns;
        renderedColumns=columns;
        let next=null,added=false;
        for(let i=last;i>=first;i--){
            let row=mountedRows.get(i);
            if(!row){
                row=element('div','community-card-row');mountedRows.set(i,row);
                grid.insertBefore(row,next);
            }
            row.style.top=i*rowHeight+'px';next=row;
            const from=i*columns+row.childElementCount,end=Math.min(items.length,(i+1)*columns);
            if(from<end){appendCards(row,from,end,capacity);added=true;}
        }
        if(renderedTotal!==items.length){
            for(const el of grid.querySelectorAll('article'))el.setAttribute('aria-setsize',String(items.length));
            renderedTotal=items.length;
        }
        if(added)icons();
        if(control>=0 && !focused.isConnected){
            const same=grid.querySelector('article[aria-posinset="'+(index+1)+'"]');
            const nearest=Math.min(items.length-1,top*columns+index%columns);
            const match=same || grid.querySelector('article[aria-posinset="'+(nearest+1)+'"]');
            (match?.querySelectorAll('button')[control] || match?.querySelector('button'))?.focus({preventScroll:true});
        }
        if(resized || !measured)schedulePageCheck();
        return {rowHeight,capacity};
    }
    async function select(card){
        if(busy)return;
        busy=true;view.inert=true;status.textContent='正在添加…';
        try{const url=await apply(card,signal);if(!signal.aborted){try{recordStyle(card,url);}catch{}dialog.close();}}
        catch(error){status.textContent=error.message;}
        finally{busy=false;view.inert=false;}
    }
    function detail(card){
        if(scroll)return showNodeDetail(card);
        const d=element('dialog','preset-detail community-detail');d.setAttribute('aria-label',card.name);
        const top=element('div','preset-library-head'),close=button('',()=>d.close(),'x');close.setAttribute('aria-label','关闭详情');
        const img=element('img');img.src=card.localImage || card.image;img.alt=card.name;
        top.append(element('strong','',card.name),close);d.append(top,img,element('small','',card.author || ''),button(scroll?'添加':'添加到画布',()=>{d.close();select(card);},null,'preset-confirm'));
        document.body.append(d);d.onclose=()=>d.remove();d.showModal();icons();
    }
    function showNodeDetail(card){
        const opener=document.activeElement,initialName=card.name;
        const d=element('dialog','preset-detail community-detail community-node-detail cast-preview effect-detail');
        d.setAttribute('closedby','any');
        const art=element('div','effect-detail-art'),side=element('div','effect-detail-side'),head=element('header'),title=element('strong');
        const close=button('',()=>d.close(),'x');close.setAttribute('aria-label','关闭');head.append(title,close);
        const body=element('div','community-detail-body'),description=element('p','community-detail-description'),info=element('dl');
        const author=element('dd','effect-creator'),created=element('dd'),uses=element('dd'),models=element('dd');
        for(const [label,field] of [['创作者',author],['创建于',created],['应用次数',uses],['适配模型',models]])info.append(element('dt','',label),field);
        body.append(description,info);
        const actions=element('footer'),apply=button('添加',()=>{d.close();select(card);},null,'preset-confirm');
        const star=button('',()=>{
            try{
                const enable=star.getAttribute('aria-pressed')!=='true';
                favoriteStyle(card,enable);
                if(tab==='mine')load();
                else{
                    const entry=grid.querySelector('article[aria-posinset="'+(index()+1)+'"] .community-star');
                    if(entry)showFavorite(entry,card,enable);
                }
                syncControls();
            }catch(error){status.textContent=error.message;}
        },'star');
        actions.append(star,apply);side.append(head,body,actions);
        const previous=button('',()=>step(-1),'chevron-left','preset-detail-step previous'),next=button('',()=>step(1),'chevron-right','preset-detail-step next');
        previous.setAttribute('aria-label','上一个');next.setAttribute('aria-label','下一个');
        const index=()=>items.findIndex(row=>row.id===card.id && (row.version||'')===(card.version||''));
        function syncControls(){
            const pos=index(),fav=savedStyles('mine').some(row=>row.id===card.id),focused=document.activeElement;
            star.hidden=!card.id.startsWith('lib:');star.setAttribute('aria-label',fav?'取消收藏':'收藏');star.setAttribute('aria-pressed',String(fav));
            previous.hidden=next.hidden=items.length<2;
            previous.disabled=pos<=0;next.disabled=pos<0 || pos>=items.length-1;
            if(d.open && [previous,next].includes(focused) && focused.disabled)close.focus({preventScroll:true});
        }
        function step(delta){const pos=index(),row=pos>=0 && items[pos+delta];if(row){card=withStoredImage(row);show();}}
        function show(){
            title.textContent=title.title=card.name;d.setAttribute('aria-label',card.name);
            const cover=card.localImage || card.image,video=card.previewVideo || (/\.(mp4|webm|mov|m4v)(?:[?#]|$)/i.test(card.image)?card.image:'');
            const animated=card.animatedCover || (/\.(gif|webp)(?:[?#]|$)/i.test(card.image)?card.image:'');
            const media=element(video?'video':'img'),poster=video===cover?card.previewImage:cover;
            if(video){media.autoplay=media.muted=media.loop=media.playsInline=true;media.preload='metadata';if(poster)media.poster=poster;media.src=video;}
            else{media.alt=card.name;showImage(media,card,animated || card.previewImage || cover);}
            art.style.setProperty('--effect-cover',poster?'url('+JSON.stringify(poster)+')':'none');art.replaceChildren(media);
            description.textContent=card.description || '';description.hidden=!card.description;
            const avatar=element(card.authorAvatar?'img':'span','community-detail-avatar');if(card.authorAvatar){avatar.src=card.authorAvatar;avatar.alt='';}
            author.replaceChildren(avatar,element('span','',card.author || '—'));
            const date=card.createdAt?new Date(card.createdAt):null,pad=n=>String(n).padStart(2,'0');
            created.textContent=date && Number.isFinite(date.getTime())?`${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`:'—';
            uses.textContent=Number.isFinite(card.useCount)?card.useCount.toLocaleString('en-US'):'—';models.replaceChildren();
            for(const model of card.models || []){
                const row=element('div'),icon=element(model.icon?'img':'i');if(model.icon){icon.src=model.icon;icon.alt='';}else icon.setAttribute('data-lucide','image');
                row.append(icon,element('span','',model.modelName));models.append(row);
            }
            if(!models.childElementCount)models.textContent='—';body.scrollTop=0;syncControls();icons();
        }
        d.onkeydown=e=>{
            if(e.defaultPrevented||e.isComposing||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||e.target.closest('input,textarea,select,video,audio,[contenteditable=true],[role=slider],[role=menu],[role=listbox]'))return;
            const delta=e.key==='ArrowLeft'?-1:e.key==='ArrowRight'?1:0,pos=index();
            if(delta && pos>=0 && items[pos+delta]){e.preventDefault();e.stopPropagation();step(delta);}
        };
        const dismiss=()=>{if(d.open)d.close();};dialog.addEventListener('close',dismiss,{once:true});
        d.append(previous,next,art,side);document.body.append(d);show();d.showModal();
        d.onclose=()=>{
            dialog.removeEventListener('close',dismiss);d.remove();
            if(dialog.open && !opener.isConnected){
                const entry=[...grid.querySelectorAll('.preset-card-main')].find(b=>b.getAttribute('aria-label')==='选择风格：'+initialName);
                (entry?.closest('article')?.querySelector('[aria-label="详情"],.preset-quick') || controls.querySelector('[aria-pressed=true]'))?.focus({preventScroll:true});
            }
        };
    }
    function showSpinner(firstPage){
        if(firstPage)clearGrid();
        status.removeAttribute('role');
        scroll.classList.toggle('community-initial-loading',firstPage);
        if(status.firstElementChild?.classList.contains('community-spinner'))return;
        const spinner=element('span','community-spinner');
        spinner.setAttribute('role','status');spinner.setAttribute('aria-label','加载中...');
        status.replaceChildren(spinner);
    }
    function showFavorite(star,card,on){
        const hint=on?'取消收藏':'收藏';if(scroll)star.dataset.hint=hint;else star.title=hint;
        star.setAttribute('aria-label',hint+'：'+card.name);
        star.setAttribute('aria-pressed',String(on));
    }
    function appendCards(parent,start,end,capacity){
        const favs=new Set(savedStyles('mine').map(item=>item.id));
        for(let index=start;index<end;index++){
            const card=withStoredImage(items[index]);
            const article=element('article','preset-card'),cover=element('div','preset-cover'),pick=button('',()=>select(card),null,'preset-card-main');
            if(scroll){article.setAttribute('aria-posinset',String(index+1));article.setAttribute('aria-setsize',String(items.length));}
            pick.setAttribute('aria-label','选择风格：'+card.name);const img=element('img');img.alt=card.name;img.loading='lazy';
            showImage(img,card,card.animatedCover || card.localImage || card.thumb || card.image);
            pick.append(img);cover.append(pick);
            if(scroll && card.previewVideo){
                const item={url:card.previewVideo};movies.set(pick,item);
                if(index<capacity)mountVideo(pick,item,true);else nearby.observe(pick);
            }
            const currentId=replacing?.styleSource?.id;
            if(replacing && (currentId?card.id.replace(/^lib:/,'')===currentId:card.image===replacing.url)){
                pick.setAttribute('aria-current','true');
                const active=element('span','community-current','当前使用');
                if(scroll){const check=element('i');check.dataset.lucide='circle-check';active.prepend(check);}
                cover.append(active);
            }
            if(card.id.startsWith('lib:')){
                const star=button('',()=>{
                    try{
                        const enable=star.getAttribute('aria-pressed')!=='true';
                        favoriteStyle(card,enable);
                        if(tab==='mine' && !enable)load();else showFavorite(star,card,enable);
                    }catch(error){status.textContent=error.message;}
                },'star','community-star');
                showFavorite(star,card,favs.has(card.id));cover.append(star);
            }
            if(scroll){
                const badge=styleModelBadge(card,element,button,copyCode);if(badge)cover.append(badge);
                const eye=button('',()=>detail(card),'maximize','community-card-detail');
                eye.setAttribute('aria-label','详情');eye.dataset.hint='详情';cover.append(eye);
                const caption=styleCardCaption(card,element);caption.onclick=()=>pick.click();
                article.onclick=e=>{if(e.target===article)pick.click();};
                article.append(cover,caption);
            }else{
                cover.append(button('查看风格',()=>detail(card),null,'preset-quick'));
                article.append(cover,element('strong','preset-caption',card.name),element('small','preset-caption',card.author || ''));
            }
            parent.append(article);
        }
    }
    function render(start=0){
        scroll?.classList.remove('community-initial-loading');
        if(start===0)clearGrid();
        if(scroll){if(items.length)schedulePageCheck();}
        else appendCards(grid,start,items.length,0);
        status.replaceChildren();status.removeAttribute('role');
        if(!items.length)status.textContent=keyword?'没有匹配项':tab==='recent'?'暂无使用记录':tab==='mine'?'暂无收藏':'暂无风格';
        if(scroll && more)showSpinner(false);
        else if(more)status.append(button('加载更多',()=>load(true)));
        else if(scroll && items.length && tab==='plaza')status.textContent='没有更多了';
        if(!scroll)icons();
    }
    async function load(append=false,retry=false){
        if(append && loading)return;
        pending?.abort();const current=new AbortController();pending=current;
        loading=tab==='plaza';failed=false;
        license.hidden=filter.hidden=tab!=='plaza';
        if(categoryRow)categoryRow.row.hidden=tab!=='plaza';
        if(!append){
            requestId=crypto.randomUUID();
            if(!retry){items=[];page=0;more=false;if(scroll)scroll.scrollTop=0;}
        }
        if(tab!=='plaza'){
            const rows=tab==='mine'?[...privateCards,...savedStyles('mine')]:savedStyles('recent').filter(x=>!x.id.startsWith('film:')).map(x=>x.id.startsWith('asset:')?privateCards.find(p=>p.id===x.id):x).filter(Boolean);
            items=rows.filter(card=>card.name.toLowerCase().includes(keyword.toLowerCase()));render();return;
        }
        try{
            const video=modality==='video',path=keyword?'model/search':video?'model/video/stream':'model/feed/stream';
            if(scroll && !styleFilters && !officialFilters)showSpinner(true);
            const modelFilters=standalone && !video?await (officialFilters??=officialStyleFilters(signal)):{types:[],models:video?[19,20,5]:[21,5]};
            if(current.signal.aborted)return;
            const key=standalone && !video?JSON.stringify([path,keyword,category,commercial.checked,modelFilters]):null;
            const cached=key && stylePages.get(key);
            if(!append && !retry && cached){
                ({items,page,more,requestId,session}=cached);render();return;
            }
            if(scroll)showSpinner(!items.length);
            else{
                if(!append)clearGrid();
                status.textContent='正在加载…';status.setAttribute('role','status');
            }
            const payload={page:append?page+1:1,pageSize:40,cid:session,requestId,...modelFilters};
            if(keyword)Object.assign(payload,{keyword,scene:'ImgGenerator'});
            else Object.assign(payload,{platform:'libtv',sort:0,isTemplate:'true'});
            if(category.length && !(standalone && keyword))payload.tagIds=category;
            if(commercial.checked)payload.modelLicense=['1'];
            const data=await query(path,payload,current.signal);
            if(current.signal.aborted)return;
            const rows=data.data || data.list || [],next=append?items.slice():[],seen=new Set(next.map(card=>card.id));
            for(const raw of rows){
                const card=normalize(raw);
                if(!card || seen.has(card.id))continue;
                seen.add(card.id);next.push(card);
            }
            const start=items.length;
            items=next;page=payload.page;more=(data.hasMore ?? rows.length>=40) && (!append || next.length>start);
            if(key)stylePages.set(key,{items,page,more,requestId,session});
            render(append?start:0);
        }catch(error){
            if(current.signal.aborted)return;
            failed=true;
            if(!items.length)clearGrid();
            scroll?.classList.remove('community-initial-loading');
            status.setAttribute('role','alert');
            status.replaceChildren(document.createTextNode(error.message+' '),button('重试',()=>standalone?load(false,true):load(append)));
        }finally{if(current===pending)loading=false;}
    }
    const tagList=standalone && styleTags?Promise.resolve(styleTags):query('public/tag/v3',{categoryCode:'model'},signal);
    tagList.then(rows=>{
        if(signal.aborted)return;
        if(standalone)styleTags=rows;
        for(const row of rows)if(row.name && row.ids?.length){
            if(categoryRow)categoryRow.add(row.name,row.ids.map(Number));
            else categories.append(new Option(row.name,row.ids.join(',')));
        }
    }).catch(()=>{});
    load();return {view,dispose};
}
