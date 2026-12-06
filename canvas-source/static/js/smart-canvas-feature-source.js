import {readCanvasCollection} from './smart-canvas-assets-panel.js';
import {libraryDateLabel,libraryVideoDurations,libraryViewControls} from './smart-canvas-library-view.js';

const labels={image:'图片',video:'视频',audio:'音频'};
const tabs={history:'生成历史',saved:'我保存的',uploaded:'我上传的'};
const collectionCache=new Map();

function videoSourceLayout({dialog,head,title,navigation,grid,message,footer,element,button,reload,isHistory}){
    dialog.classList.add('video-source-library');
    const rail=element('aside'),bar=element('div','video-source-bar'),count=element('span','video-source-count');
    const content=element('div','video-source-content'),picked=element('div','video-source-picked');
    const view=libraryViewControls({element,button,widths:[248,182,144,128,108],
        onDensity:px=>grid.style.setProperty('--source-card',px+'px'),onOrder:reload,onRating:reload,isRatingVisible:isHistory});
    rail.append(title,navigation);bar.append(count,view.control);content.append(grid,message);
    footer.prepend(picked);dialog.append(rail,head,bar,content,footer);
    const groups=new Map(),observers=libraryVideoDurations(content,'video-source-duration');
    dialog.addEventListener('close',()=>observers.disconnect(),{once:true});
    function clear(){
        observers.disconnect();groups.clear();picked.replaceChildren();count.textContent='视频 0';view.close();content.scrollTop=0;
    }
    function add(item,card){
        const label=libraryDateLabel(item.time || item.created_at);
        let group=groups.get(label);
        if(!group){
            group=element('div','video-source-cards');const section=element('section');
            section.append(element('h4','',label),group);grid.append(section);groups.set(label,group);
        }
        card.dataset.url=item.url;group.append(card);observers.observe(card);
    }
    function select(card){
        picked.replaceChildren();
        if(!card)return;
        const remove=button('',()=>card.click(),'x');remove.setAttribute('aria-label','取消 '+card.getAttribute('aria-label'));
        const preview=card.querySelector('img,video');
        if(preview)picked.append(preview.cloneNode());picked.append(remove);
    }
    return {clear,add,select,count:n=>{count.textContent='视频 '+n;},get ascending(){return view.ascending;},get rating(){return view.rating;}};
}

export function pickFeatureSource(kind,{graph,json,element,button,icons,initialTab='history',videoLibrary=false,applyUploadOnClick=false,onEscape,signal}){
    let tab=initialTab,scope='project',revision=0,confirmed;
    const selection=new Map();
    const dialog=element('dialog','feature-source-dialog');
    dialog.setAttribute('aria-label','资产库');
    const head=element('header'),title=element('strong','','资产库'),scopes=element('div','feature-source-scopes');
    const close=button('',()=>dialog.close(),'x');
    close.setAttribute('aria-label','关闭资产库');
    head.append(title,scopes,close);
    const navigation=element('div','feature-source-tabs'),grid=element('div','feature-source-grid');
    navigation.setAttribute('role','tablist');
    const message=element('output'),footer=element('footer');
    message.setAttribute('aria-live','polite');
    const confirm=button('确认选择',()=>{
        confirmed=selection.values().next().value;dialog.close('confirm');
    });
    footer.append(button('取消',()=>dialog.close()),confirm);
    for(const [value,label] of Object.entries(tabs)){
        const glyph=videoLibrary?{history:'history',saved:'folder',uploaded:'upload'}[value]:null;
        const b=button(label,()=>{if(tab!==value){tab=value;load();}},glyph);
        b.dataset.tab=value;b.setAttribute('role','tab');navigation.append(b);
    }
    for(const [value,label] of [['project','本项目'],['all','全部项目']]){
        const b=button(label,()=>{if(scope!==value){scope=value;load();}});
        b.dataset.scope=value;scopes.append(b);
    }
    const layout=videoLibrary?videoSourceLayout({dialog,head,title,navigation,grid,message,footer,element,button,reload:()=>load(),isHistory:()=>tab==='history'}):null;
    async function load(){
        const run=++revision;
        grid.replaceChildren();layout?.clear();selection.clear();confirm.disabled=true;message.textContent='加载中…';
        for(const b of navigation.children)b.setAttribute('aria-selected',String(b.dataset.tab===tab));
        for(const b of scopes.children)b.setAttribute('aria-pressed',String(b.dataset.scope===scope));
        scopes.hidden=tab==='saved';
        const active=()=>run===revision && dialog.open;
        try{
            let items;
            if(tab==='saved'){
                const {library}=await json('/api/asset-library');
                items=(library?.libraries || []).flatMap(l=>(l.categories || []).filter(c=>c.type==='image').flatMap(c=>c.items || []));
            }else{
                const data=await readCanvasCollection(graph(),scope,tab,json,collectionCache,active);
                items=data.projectItems.filter(item=>item.tab===tab).concat(data.globalUploads).filter(item=>!data.hiddenUrls.has(item.url));
            }
            if(!active())return;
            const seen=new Set();
            const timestamp=i=>{const t=i.time || i.created_at || 0;return t<1e12?t*1000:t;};
            for(const item of items.sort((a,b)=>(timestamp(b)-timestamp(a))*(layout?.ascending?-1:1))){
                const itemKind=item.kind || 'image';
                if(layout?.rating && tab==='history' && layout.rating!==item.rating)continue;
                if(!Object.hasOwn(labels,itemKind) || (kind && itemKind!==kind) || !item.url || seen.has(item.url))continue;
                seen.add(item.url);
                const card=button('',()=>{
                    revision++;
                    if(applyUploadOnClick && tab==='uploaded'){confirmed={...item,kind:itemKind,tab};dialog.close('confirm');return;}
                    const wasSelected=selection.has(item.url);
                    grid.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed','false');selection.clear();
                    if(!wasSelected)selection.set(item.url,{...item,kind:itemKind,tab});
                    card.setAttribute('aria-pressed',String(selection.has(item.url)));confirm.disabled=!selection.size;
                    if(layout){layout.select(selection.size?card:null);icons();}
                });
                const name=item.name || labels[itemKind] || '文本';
                card.setAttribute('aria-label',name);card.setAttribute('aria-pressed','false');
                if(itemKind==='image' || itemKind==='video' && /^\/(?:assets|output)\//.test(item.url)){
                    const img=element('img');img.alt='';img.loading='lazy';
                    img.src=/^\/(?:assets|output)\//.test(item.url)?'/api/media-preview?w=256&url='+encodeURIComponent(item.url):item.url;
                    card.append(img);
                }else if(layout){
                    const preview=element('video');preview.muted=true;preview.playsInline=true;preview.preload='none';card.append(preview);
                }else{
                    const glyph=element('i');glyph.dataset.lucide=itemKind==='text'?'file-text':itemKind==='audio'?'audio-lines':'film';card.append(glyph);
                }
                if(layout){card.title=name;layout.add(item,card);}
                else{card.append(element('span','',name));grid.append(card);}
            }
            layout?.count(seen.size);
            message.textContent=seen.size?'':layout && tab==='history'?'暂无历史记录':'暂无可选'+(labels[kind] || '素材');icons();
        }catch(error){if(active())message.textContent=error.message || '素材加载失败';}
    }
    if(!layout)dialog.append(head,navigation,grid,message,footer);
    document.body.append(dialog);
    if(videoLibrary)dialog.addEventListener('cancel',()=>onEscape?.());
    dialog.addEventListener('click',e=>{
        if(e.target!==dialog)return;
        const bounds=dialog.getBoundingClientRect();
        if(e.clientX<bounds.left || e.clientX>bounds.right || e.clientY<bounds.top || e.clientY>bounds.bottom)dialog.close();
    });
    const abort=()=>dialog.close();
    const result=new Promise(resolve=>dialog.addEventListener('close',()=>{
        signal?.removeEventListener('abort',abort);
        revision++;dialog.remove();resolve(dialog.returnValue==='confirm'?confirmed:null);
    },{once:true}));
    dialog.showModal();signal?.addEventListener('abort',abort,{once:true});
    if(signal?.aborted)abort();else load();icons();return result;
}
