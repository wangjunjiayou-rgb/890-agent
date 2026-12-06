import {roleMakeupCatalog} from './smart-canvas-role-makeup-catalog.js';
import {characterPresets} from './smart-canvas-role-presets.js';

const styleKey=group=>'妆造·'+group.key;
const imageUrl=id=>'/static/images/canvas-character-studio/makeup/'+id+'.jpg';

function readChoice(group,style){
    let choice;
    try{choice=JSON.parse(style[styleKey(group)] || 'null');}catch{return;}
    if(!choice && group.key==='eyebrow'){
        const old=characterPresets['眉毛'].find(item=>item.image===style['素材·眉毛'] || item.name===style['眉毛']);
        const material=old && group.materials.find(([,label])=>group.name+' '+label===old.name);
        if(material)choice={id:material[0]};
    }
    const material=choice && group.materials.find(([id])=>id===choice.id);
    if(!material)return;
    const color=Object.hasOwn(group.colors,choice.color)?choice.color:Object.keys(group.colors)[0];
    const alpha=Number.isFinite(choice.alpha)?Math.max(0,Math.min(100,Math.round(choice.alpha))):group.alpha;
    return {id:material[0],label:material[1],color,alpha};
}

function writeChoice(style,group,choice){
    if(group.key==='eyebrow'){delete style['眉毛'];delete style['素材·眉毛'];}
    if(choice)style[styleKey(group)]=JSON.stringify({id:choice.id,color:choice.color,alpha:choice.alpha});
    else delete style[styleKey(group)];
}

export function selectedRoleMakeup(style){
    return roleMakeupCatalog.flatMap(group=>{
        const choice=readChoice(group,style);
        if(!choice)return [];
        const rgb=group.colors[choice.color].split(';').slice(0,3).map(n=>Number(n).toString(16).padStart(2,'0')).join('');
        return [{...choice,group:group.name,image:imageUrl(choice.id),colorHex:Object.keys(group.colors).length>1?'#'+rgb:''}];
    });
}

// When the existing role already uses many references, pack selected makeup samples
// into one sheet in catalogue order so every choice fits in the image model request.
export async function makeupReferences(ui,choices,remaining,job){
    const active=choices.filter(c=>c.alpha>0);
    if(active.length<=remaining)return active.map(c=>({name:c.group+' '+c.label,url:c.image}));
    if(remaining<1)throw Error('当前角色参考图已达到 16 张，请减少一张参考图后再添加妆容素材');
    const key=JSON.stringify(active.map(c=>[c.id,c.color]));
    if(job.makeupSheet?.key===key)return [job.makeupSheet.reference];
    const columns=Math.min(4,active.length),canvas=document.createElement('canvas');
    canvas.width=columns*112;canvas.height=Math.ceil(active.length/columns)*132;
    const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
    for(const [i,c] of active.entries()){
        const img=new Image();img.src=c.image;await img.decode();
        const x=(i%columns)*112+6,y=Math.floor(i/columns)*132+4;
        ctx.drawImage(img,x,y,100,100);ctx.fillStyle='#151515';ctx.font='12px sans-serif';ctx.fillText(c.group+' '+c.label,x,y+117,100);
        if(c.colorHex){ctx.fillStyle=c.colorHex;ctx.fillRect(x,y+121,100,3);}
    }
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    const reference={name:'妆容素材参考表',url:(await ui.upload(blob,'妆容素材参考表.png')).url};
    job.makeupSheet={key,reference};
    return [reference];
}

export function studioMakeup({E,B,icons,style,selectedGroup,onGroup,commit,previewHint}){
    const root=E('div','studio-makeup'),heading=E('h4','studio-retouch-caption','妆容素材');
    heading.append(previewHint());root.append(heading);
    const tabs=E('div','studio-makeup-tabs'),panel=E('div','studio-makeup-materials'),settings=E('div','studio-makeup-settings');
    tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','妆容分类');panel.setAttribute('role','tabpanel');root.append(tabs,panel,settings);
    let group=roleMakeupCatalog.find(g=>g.key===selectedGroup) || roleMakeupCatalog[0];
    for(const g of roleMakeupCatalog){
        const tab=B(g.name,()=>{group=g;onGroup(g.key);paint();});
        tab.setAttribute('role','tab');tab.dataset.group=g.key;tabs.append(tab);
    }
    function choose(value){
        writeChoice(style,group,value);commit();paint();
    }
    function paint(){
        const current=readChoice(group,style),defaultColor=Object.keys(group.colors)[0];
        for(const tab of tabs.children)tab.setAttribute('aria-selected',String(tab.dataset.group===group.key));
        panel.replaceChildren();panel.setAttribute('aria-label',group.name);settings.replaceChildren();
        for(const [id,label] of [[null,'无'],...group.materials]){
            const card=B('',()=>{
                const previous=readChoice(group,style);
                choose(id?{id,color:previous?.color || defaultColor,alpha:previous?.alpha ?? group.alpha}:null);
                panel.querySelector('[aria-pressed=true]')?.focus({preventScroll:true});
            });
            card.setAttribute('aria-label',id?group.name+' '+label:label);card.setAttribute('aria-pressed',String((current?.id ?? null)===id));
            const thumb=E('span','studio-eye-light-thumb');
            if(id){const image=E('img');image.alt='';image.src=imageUrl(id);image.loading='lazy';image.draggable=false;thumb.append(image);}
            else{const glyph=E('i');glyph.dataset.lucide='brush';thumb.append(glyph);}
            card.append(thumb,E('span','',label));panel.append(card);
        }
        icons();
        if(!current)return;
        const colors=Object.entries(group.colors);
        if(colors.length>1){
            const swatches=E('div','studio-makeup-colors');swatches.setAttribute('role','group');swatches.setAttribute('aria-label','颜色');
            settings.append(E('div','','颜色'),swatches);
            for(const [code,rgba] of colors){
                const color=B('',()=>{
                    choose({...readChoice(group,style),color:code});
                    settings.querySelector('.studio-makeup-colors [aria-pressed=true]')?.focus({preventScroll:true});
                });
                const [r,g,b,a]=rgba.split(';').map(Number);
                color.style.backgroundColor='rgba('+[r,g,b,a/255].join(',')+')';
                color.setAttribute('aria-label','颜色 '+code);color.setAttribute('aria-pressed',String(current.color===code));swatches.append(color);
            }
        }
        const row=E('label','studio-control studio-retouch'),track=E('span','studio-retouch-track');
        const output=E('output'),input=E('input'),dot=E('span','studio-retouch-dot');dot.setAttribute('aria-hidden','true');
        input.type='range';input.min=0;input.max=100;input.value=current.alpha;input.setAttribute('aria-label','妆容强度');
        function display(){output.value=input.value;track.style.setProperty('--fraction',input.value/100);track.style.setProperty('--fill',input.value+'%');}
        display();input.oninput=()=>{writeChoice(style,group,{...current,alpha:Number(input.value)});display();};
        input.onchange=commit;
        input.onpointerdown=()=>row.classList.add('dragging');input.onpointerup=input.onpointercancel=input.onblur=()=>row.classList.remove('dragging');
        track.append(input,dot);row.append(E('span','studio-retouch-caption','妆容强度'),output,track);settings.append(row);
    }
    paint();
    return root;
}
