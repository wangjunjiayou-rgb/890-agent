import catalog from '../data/smart-canvas-camera.json' with {type:'json'};

const fields=[['body','相机','camera'],['lens','镜头','circle-dot'],['focal','焦距','scan'],['aperture','光圈','aperture']];
const local='/static/images/canvas-directions/camera/';
const normalize=name=>(name || '').replace(/^ƒ(?=\d)/,'ƒ/');
const option=(field,name)=>catalog[field].find(item=>item.name===normalize(name));
export function cameraLabel(value={}){
    return fields.map(([field])=>normalize(value[field])).filter(Boolean).join(' · ');
}
export function cameraPrompt(value){
    return fields.map(([field])=>option(field,value[field])?.prompt?.replace(/^[,\s]+/,'')).filter(Boolean).join(', ');
}
export function cameraSummary(value,{element,icon}){
    const summary=document.createDocumentFragment();
    for(const [key,label,glyph] of fields){
        const row=element('div');row.setAttribute('aria-label',label);
        row.append(icon(glyph),element('span','',normalize(value[key]) || 'Auto'));summary.append(row);
    }
    return summary;
}
function previewSource(value){
    const key=fields.map(([field])=>{
        const def=catalog[field].find(x=>x.default),chosen=option(field,value[field]) || def;
        return chosen.key.toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_|_$/g,'');
    }).join('_');
    return local+key+'.webp';
}

export function openCamera({initial,save,element,button,icons}){
    const saved=Object.fromEntries(fields.filter(([field])=>initial?.[field]).map(([field])=>[field,normalize(initial[field])]));
    let value={...saved};
    const dialog=element('dialog','guide-dialog guide-camera-dialog'),head=element('div','guide-heading');
    dialog.setAttribute('aria-label','选择相机');
    const reset=button('全部重置',()=>{value={};render();},'rotate-ccw');
    const close=button('',()=>dialog.close(),'x');close.setAttribute('aria-label','关闭相机');
    head.append(element('strong','','相机设置'),reset,close);
    const stage=element('div','guide-camera-stage'),screen=element('div','guide-camera-preview');
    const photo=element('img'),hud=element('div','guide-camera-hud'),error=element('span','guide-camera-error','此组合预览暂不可用');
    const loading=element('span','camera-preview-loading'),spinner=element('i');spinner.dataset.lucide='loader-circle';loading.append(spinner);
    const ready=()=>{loading.hidden=true;screen.setAttribute('aria-busy','false');};
    photo.alt='拍摄预览';photo.draggable=false;photo.onload=ready;photo.onerror=()=>{ready();photo.hidden=true;error.hidden=false;};error.hidden=true;
    screen.append(photo,loading,hud,error);stage.append(screen);
    const choices=element('div','guide-camera-wheels'),views=[];
    for(const [field,caption,glyph] of fields){
        const options=[{name:'Auto'},...catalog[field]];
        if(value[field] && !option(field,value[field]))options.push({name:value[field]});
        const row=element('div','guide-camera-wheel'),window=element('div','guide-camera-window'),stack=element('div','camera-options');
        const index=()=>options.findIndex(item=>item.name===(value[field] || 'Auto'));
        function select(at){
            if(at<0 || at>=options.length)return;
            if(at)value[field]=options[at].name;else delete value[field];
            render();
        }
        const prev=button('',()=>select(index()-1),'chevron-up'),next=button('',()=>select(index()+1),'chevron-down');
        prev.setAttribute('aria-label','上一项'+caption);next.setAttribute('aria-label','下一项'+caption);
        for(const arrow of [prev,next])arrow.onpointerdown=e=>{e.preventDefault();e.stopPropagation();};
        for(const [at,item] of options.entries()){
            const focal=field==='focal' && /^\d+mm$/.test(item.key || '');
            const pick=button('',()=>select(at),item.image || focal?null:glyph);
            if(focal){
                const svg=document.createElementNS('http://www.w3.org/2000/svg','svg'),use=document.createElementNS(svg.namespaceURI,'use');
                use.setAttribute('href',local+'focal-lengths.svg#mm-'+item.key.slice(0,-2));svg.setAttribute('viewBox','0 0 60 40');
                svg.setAttribute('aria-hidden','true');svg.classList.add('camera-focal-glyph');svg.append(use);pick.append(svg);
            }else if(item.image){const image=element('img');image.alt='';image.draggable=false;image.src=item.image;pick.append(image);}
            pick.setAttribute('aria-label',item.name);pick.append(element('span','',focal?'mm':item.name));stack.append(pick);
        }
        let nextScroll=0;
        window.addEventListener('wheel',e=>{
            e.preventDefault();e.stopPropagation();
            const now=performance.now();
            if(Math.abs(e.deltaY)<15 || now<nextScroll)return;
            nextScroll=now+350;select(index()+Math.sign(e.deltaY));
        },{passive:false});
        window.append(stack);row.append(prev,window,next,element('span','guide-camera-caption',caption));choices.append(row);
        views.push(()=>{const at=index();stack.style.setProperty('--index',at);
            prev.setAttribute('aria-disabled',String(at===0));next.setAttribute('aria-disabled',String(at===options.length-1));
            window.dataset.cameraParameterSelected=String(at>0);
            [...stack.children].forEach((b,i)=>b.setAttribute('aria-pressed',String(i===at)));});
    }
    function render(){
        views.forEach(update=>update());reset.hidden=!cameraLabel(value);
        hud.replaceChildren(...['16:9',value.focal || 'Auto',value.aperture || 'Auto','ISO Auto','WB 5600K','BAT 100%'].map(text=>element('span','',text)));
        const src=previewSource(value);
        if(photo.getAttribute('src')!==src){photo.hidden=false;error.hidden=true;loading.hidden=false;screen.setAttribute('aria-busy','true');photo.src=src;}
    }
    const actions=element('div','guide-actions');
    actions.append(button('确认',()=>{
        if(fields.some(([field])=>value[field]!==saved[field]))save(value);
        dialog.close();
    },null,'preset-confirm'));
    dialog.append(head,stage,choices,actions);document.body.append(dialog);render();
    function outside(e){
        const bounds=dialog.getBoundingClientRect();
        return e.target===dialog && (e.clientX<bounds.left || e.clientX>bounds.right || e.clientY<bounds.top || e.clientY>bounds.bottom);
    }
    let pressedOutside=false;
    dialog.addEventListener('pointerdown',e=>{pressedOutside=outside(e);});
    dialog.addEventListener('click',e=>{if(pressedOutside && outside(e))dialog.close();});
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});dialog.showModal();icons();return dialog;
}
