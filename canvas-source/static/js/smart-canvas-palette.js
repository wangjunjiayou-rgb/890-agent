import officialPalettes from '../data/smart-canvas-palettes.json' with {type:'json'};

import {createPaletteSampler} from './smart-canvas-palette-sampling.js';
import {hsv,hexAt,openPaletteColorPicker} from './smart-canvas-color-picker.js';

export {officialPalettes};
const libraryKey='smart-canvas-personal-palettes';
const rules={custom:'自定义',adjacent:'临近色',complementary:'互补色',triadic:'三等分'};
const wrap=h=>(h%360+360)%360;
const groupLength=rule=>rule==='complementary'?2:rule==='triadic'?3:1;
const randomHue=()=>Math.floor(Math.random()*360);
function freshColors(rule){
    const base=randomHue(),size=groupLength(rule);
    const count=size===1?5:size;
    return Array.from({length:count},(_,i)=>hexAt(wrap(rule==='custom'?randomHue():base+i*(rule==='adjacent'?15:360/size)),.72,1));
}
function inferRule(colors){
    const hues=colors.map(color=>hsv(color).h);
    if(hues.length<2)return 'custom';
    function matches(step,group){
        return hues.every((h,i)=>i%group===0 || Math.abs(wrap(h-hues[i-1])-step)<=4);
    }
    if(hues.length%2===0 && matches(180,2))return 'complementary';
    if(hues.length%3===0 && matches(120,3))return 'triadic';
    return matches(15,hues.length)?'adjacent':'custom';
}
function gradientCover(colors){
    const output=document.createElement('canvas'),texture=document.createElement('canvas');
    output.width=512;output.height=288;texture.width=340;texture.height=191;
    const paint=texture.getContext('2d'),final=output.getContext('2d');
    const brightness=color=>[.299,.587,.114].reduce((sum,weight,i)=>sum+weight*parseInt(color.slice(1+2*i,3+2*i),16),0);
    paint.fillStyle=colors.reduce((a,b)=>brightness(a)>brightness(b)?a:b);paint.fillRect(0,0,texture.width,texture.height);
    for(const color of colors){
        const x=(.06+.88*Math.random())*texture.width,y=(.06+.88*Math.random())*texture.height,r=(.42+.3*Math.random())*texture.width;
        const gradient=paint.createRadialGradient(x,y,0,x,y,r);gradient.addColorStop(0,color+'e6');gradient.addColorStop(1,color+'00');
        paint.fillStyle=gradient;paint.fillRect(0,0,texture.width,texture.height);
    }
    const blur=output.width*.45*.055,pad=Math.ceil(blur*2+2);
    final.filter='blur('+blur+'px)';final.imageSmoothingQuality='high';
    final.drawImage(texture,-pad,-pad,output.width+pad*2,output.height+pad*2);
    return output.toDataURL('image/webp',.84);
}
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));

export function personalPalettes() {
    try {
        const list=JSON.parse(localStorage.getItem(libraryKey) || '[]');
        return Array.isArray(list)?list.filter(card=>typeof card?.name==='string' && Array.isArray(card.colors) && card.colors.length && card.colors.every(color=>/^#[\da-f]{6}$/i.test(color))).map(card=>({...card,id:card.id || 'legacy-palette:'+card.name})):[];
    }catch{return [];}
}
export function paletteByName(name,colors,id) {
    if(!name)return;
    const personal=personalPalettes(),snapshot=Array.isArray(colors) && colors.length?colors.join().toUpperCase():null;
    if(id){
        const original=personal.find(card=>card.id===id);
        if(original && (!snapshot || original.colors.join().toUpperCase()===snapshot))return original;
        if(snapshot)return {name,colors,snapshot:true};
    }
    const aliases={'暖沙褐调':'暖沙褐调色调','黑白光影':'黑白光影色调'};
    const matches=[...officialPalettes.filter(card=>card.name===(aliases[name] || name)),...personal.filter(card=>card.name===name)];
    if(!snapshot)return matches[0];
    return matches.find(card=>card.colors.join().toUpperCase()===snapshot) || {name,colors,snapshot:true};
}
function updatePersonalPalette(id,change){
    const cards=personalPalettes(),index=cards.findIndex(card=>card.id===id);
    if(index<0)throw Error('色板已被删除，请重新选择');
    if(change)cards[index]={...cards[index],...change};else cards.splice(index,1);
    localStorage.setItem(libraryKey,JSON.stringify(cards));
}
export function openPaletteAction({card,rename,element,button,onSaved}){
    const dialog=element('dialog','palette-action-dialog'),actions=element('div','palette-action-buttons'),error=element('output','preset-error');
    dialog.setAttribute('aria-label',rename?'重命名配色':'删除配色');error.setAttribute('aria-live','polite');
    const input=element('input'),confirm=button(rename?'保存':'确认删除',submit);
    if(rename){
        const head=element('div','palette-action-heading'),close=button('×',()=>dialog.close());close.setAttribute('aria-label','关闭重命名配色');
        head.append(element('strong','','重命名配色'),close);dialog.append(head);input.setAttribute('aria-label','配色名称');input.maxLength=100;input.value=card.name;
        input.oninput=()=>{const name=input.value.trim();confirm.disabled=!name || name===card.name;};input.oninput();
        input.onkeydown=e=>{if(e.key==='Enter' && !e.isComposing && !confirm.disabled){e.preventDefault();submit();}};dialog.append(input);
    }else{
        dialog.append(element('p','','确认删除「'+card.name+'」？删除后不可恢复。'));confirm.classList.add('palette-confirm-delete');
    }
    function submit(){
        try{updatePersonalPalette(card.id,rename?{name:input.value.trim()}:null);onSaved();dialog.close();}
        catch(err){error.textContent=err.message || '保存失败';}
    }
    actions.append(button('取消',()=>dialog.close()),confirm);dialog.append(error,actions);document.body.append(dialog);
    dialog.addEventListener('click',e=>{if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom)dialog.close();}});
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});dialog.showModal();if(rename){input.focus();input.select();}
}
export function openPaletteEditor({element,button,icons,pickImage,uploadImage,editing,forking,onSaved}) {
    const original=editing || forking,initialName=original?.name || '',editorTitle=editing?'编辑配色':'创建配色';
    const dialog=element('dialog','palette-editor'),name=element('input'),workspace=element('div','palette-editor-layout');
    dialog.setAttribute('aria-label',editorTitle);name.value=initialName;
    name.placeholder='新色板';name.maxLength=100;name.setAttribute('aria-label','配色名称');
    const cancel=()=>dialog.close(),head=element('div','palette-editor-heading'),close=button('',cancel,'x');
    close.setAttribute('aria-label','关闭'+editorTitle);const reset=button('全部重置',resetColors,'rotate-ccw','palette-reset');head.append(name,reset,close);
    const left=element('div','palette-left'),tabs=element('div','palette-mode'),stage=element('div','palette-stage');
    const right=element('div','palette-right'),count=element('span'),swatches=element('div','palette-swatches'),swatchHead=element('div','palette-swatches-heading');
    swatchHead.append(element('strong','','色板'),count);right.append(swatchHead,swatches);
    const error=element('output','palette-error'),actions=element('div','guide-actions'),save=button('保存色板',commit,null,'preset-confirm');
    error.setAttribute('aria-live','polite');actions.append(error,button('取消',cancel),save);
    left.append(tabs,stage);workspace.append(left,right);dialog.append(head,workspace,actions);
    const modes=new Map(),input=element('input');input.type='file';input.accept='image/*';input.hidden=true;
    const initialSource=original?.sourceImageUrl || (editing?.mode!=='custom' && editing?.image);
    let initialColors=original?.colors.map(color=>color.toUpperCase()) || freshColors('custom'),initialImage=[];
    const state={custom:initialColors.slice(),image:[]};
    let mode=initialSource?'image':'custom',rule=original?inferRule(initialColors):'custom',active=0,picker=null,pickPixel=null,bitmap=null,sampler=null,points=[],fileVersion=0;
    let imageSource=null,saving=false;
    const values=()=>state[mode];
    let board,marks,positioned,stageRules;

    function resetColors(){
        picker?.close();state.custom=initialColors.slice();state.image=initialImage.slice();points=sampler?.anchors(state.image) || [];
        active=0;rule=inferRule(initialColors);name.value=initialName;error.textContent='';refresh();
    }
    name.oninput=updateReset;
    name.onblur=()=>{name.value=name.value.trim();updateReset();};
    function updateReset(){
        reset.hidden=name.value.trim()===initialName && state.custom.join()===initialColors.join() && state.image.join()===initialImage.join();
    }
    function setColor(index,color){
        if(mode==='image'){values()[index]=color;points=sampler.anchors(values(),points);return;}
        const size=groupLength(rule),start=rule==='adjacent'?0:Math.floor(index/size)*size;
        const old=hsv(state.custom[index]),next=hsv(color),delta=next.s&&next.v?next.h-old.h:0;
        const end=rule==='adjacent'?state.custom.length:start+size;
        for(let i=start;i<end;i++)state.custom[i]=i===index?color:hexAt(wrap(hsv(state.custom[i]).h+delta),next.s,next.v);
    }
    function addAt(hue){
        const colors=state.custom,size=groupLength(rule),hues=colors.map(c=>hsv(c).h);
        if(colors.length+size>12)return;
        let base=rule==='adjacent'?wrap(hues.at(-1)+15):hue;
        for(let attempt=0;attempt<24;attempt++){
            const next=Array.from({length:size},(_,i)=>wrap(base+i*(360/size)));
            if(next.every(h=>hues.every(used=>Math.min(wrap(h-used),wrap(used-h))>4))){
                active=colors.length;colors.push(...next.map(h=>hexAt(h,.72,1)));refresh();return;
            }
            if(rule==='adjacent')return;
            base=wrap(base+15);
        }
    }
    function makePrimary(index){
        const size=groupLength(rule),start=Math.floor(index/size)*size;
        const group=state.custom.splice(start,size),offset=index-start;
        state.custom.unshift(...group.slice(offset),...group.slice(0,offset));active=0;refresh();
    }
    function attachPointer(){
        let drag;
        const coords=e=>{
            const r=board.getBoundingClientRect(),x=clamp((e.clientX-r.left)/r.width,0,1),y=clamp((e.clientY-r.top)/r.height,0,1);
            return {x,y,h:wrap(Math.atan2(x-.5,.5-y)*180/Math.PI),s:clamp(2*Math.hypot(x-.5,y-.5),0,1)};
        };
        board.onpointerdown=e=>{
            if(e.button!==0)return;
            const pos=coords(e),mark=e.target.closest('[data-color-index]');
            if(pickPixel){
                const pixel=sampler.pick(pos.x,pos.y);
                if(!pixel)return;
                const apply=pickPixel;pickPixel=null;apply(pixel.color);
                points[active]=pixel;
                refresh();return;
            }
            picker?.close();
            if(!mark && mode==='custom'){addAt(pos.h);return;}
            if(!mark)return;
            if(mark)active=Number(mark.dataset.colorIndex);
            drag={id:e.pointerId,x:e.clientX,y:e.clientY,moved:false};board.setPointerCapture(e.pointerId);e.preventDefault();
            if(mode==='image')refresh();
        };
        board.onpointermove=e=>{
            if(drag?.id!==e.pointerId)return;
            if(!drag.moved && Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<(mode==='image'?2:4))return;
            drag.moved=true;const pos=coords(e);
            if(mode==='image'){const pixel=sampler.pick(pos.x,pos.y,true);if(pixel){points[active]=pixel;state.image[active]=pixel.color;}}
            else setColor(active,hexAt(pos.h,pos.s,hsv(values()[active]).v));
            refresh();
        };
        board.onpointerup=()=>{if(drag && !drag.moved && mode==='custom')makePrimary(active);drag=null;};
        board.onlostpointercapture=board.onpointercancel=()=>{drag=null;};
    }
    function loadFile(file,savedColors) {
        if(!file)return;
        const sequence=++fileVersion,isFile=typeof file!=='string',url=isFile?URL.createObjectURL(file):file,img=new Image();
        img.crossOrigin='anonymous';
        img.onload=()=>{
            if(isFile)URL.revokeObjectURL(url);if(!dialog.open || sequence!==fileVersion)return;
            picker?.close();active=0;error.textContent='';
            try{
                const next=createPaletteSampler(img),colors=savedColors || next.colors();
                if(!colors.length)throw Error('提色失败，请换一张图片');
                sampler=next;bitmap=img;imageSource=file;initialImage=colors;state.image=colors.slice();points=sampler.anchors(colors);
            }catch(errorReading){
                sampler=null;bitmap=null;initialImage=[];state.image=[];points=[];
                error.textContent=errorReading.message || '提色失败，请换一张图片';
            }
            drawStage();refresh();
        };
        img.onerror=()=>{if(isFile)URL.revokeObjectURL(url);if(sequence===fileVersion)error.textContent='这张图片未能读取，请重新选择。';};img.src=url;
    }
    input.onchange=()=>{loadFile(input.files[0]);input.value='';};dialog.append(input);
    for(const [id,title] of [['image','从图片创建'],['custom','自定义色板']]){
        const tab=button(title,()=>{mode=id;active=0;picker?.close();error.textContent='';drawStage();refresh();},id==='image'?'image-plus':'palette');
        modes.set(id,tab);tabs.append(tab);
    }
    function drawStage() {
        stage.replaceChildren();stageRules=null;marks=null;board=null;
        if(mode==='image' && !bitmap){
            stage.append(button('上传图片',uploadMenu,'upload','palette-upload'));icons();return;
        }
        positioned=element('div','palette-positioner');
        board=element('div',mode==='image'?'palette-sample-image':'palette-wheel');marks=element('div','palette-marks');
        if(mode==='image'){
            board.style.setProperty('--image-ratio',String(bitmap.naturalWidth/bitmap.naturalHeight));board.append(bitmap);
        }
        board.append(marks);positioned.append(board);stage.append(positioned);attachPointer();
        if(mode==='custom'){
            stageRules=element('div','palette-rules');stageRules.setAttribute('aria-label','色板配色规则');
            for(const [id,label] of Object.entries(rules)){
                const b=button('',()=>{
                    if(rule===id)return;
                    rule=id;active=0;picker?.close();initialColors=freshColors(id);state.custom=initialColors.slice();
                    refresh();
                });
                const art=element('img');art.src='/static/images/canvas-directions/palette-rule-'+id+'.png';art.alt='';
                b.append(art,element('span','',label));b.dataset.rule=id;b.title=label;b.setAttribute('aria-label',label);stageRules.append(b);
            }
            stage.append(stageRules);
        }else stage.append(button('重新上传',uploadMenu,'rotate-cw','palette-replace'));
        icons();
    }
    function uploadMenu(e){
        const menu=element('div','palette-source-menu');menu.setAttribute('role','menu');menu.setAttribute('aria-label','上传来源');
        menu.setAttribute('popover','auto');
        const items=[['本地上传',()=>input.click()],['资产库上传',()=>pickImage(loadFile)]];
        for(const [title,action] of items){
            const item=button(title,()=>{menu.hidePopover();action();});item.setAttribute('role','menuitem');menu.append(item);
        }
        dialog.append(menu);menu.showPopover();
        const rect=(e.target.closest('button') || e.target).getBoundingClientRect();
        menu.style.left=clamp(e.detail?e.clientX:rect.left,4,innerWidth-menu.offsetWidth-4)+'px';
        menu.style.top=clamp(e.detail?e.clientY:rect.bottom,4,innerHeight-menu.offsetHeight-4)+'px';
        menu.addEventListener('toggle',event=>{if(event.newState==='closed')menu.remove();});
    }
    function openPicker(index){
        picker?.close();
        let editing=index;
        const isAdd=index===null;
        const currentAnchor=()=>swatches.querySelector(editing===null?'.palette-add':'.palette-cell:nth-child('+(editing+1)+') .palette-swatch');
        picker=openPaletteColorPicker({anchor:currentAnchor,value:isAdd?'#FFFFFF':values()[index],
            onPickFromImage:mode==='image'?apply=>{pickPixel=apply;}:undefined,
            onChange:color=>{
                if(editing===null){
                    editing=values().length;values().push(color);if(mode==='image')points=sampler.anchors(values(),points);
                }else setColor(editing,color);
                active=editing;refresh();
            },onClose:()=>{picker=null;pickPixel=null;}});
    }
    function sortTile(tile,index){
        let timer,grab;
        function end(){clearTimeout(timer);grab=null;for(const el of swatches.querySelectorAll('.drop-target'))el.classList.remove('drop-target');}
        tile.onpointerdown=e=>{
            if(e.button!==0)return;
            end();grab={id:e.pointerId,held:false,target:index};tile.setPointerCapture(e.pointerId);
            timer=setTimeout(()=>{if(grab){grab.held=true;picker?.close();}},400);
        };
        tile.onpointermove=e=>{
            if(!grab?.held)return;
            let distance=Infinity;
            const tiles=[...swatches.querySelectorAll('.palette-swatch')];
            tiles.forEach((t,i)=>{const r=t.getBoundingClientRect(),d=Math.hypot(e.clientX-r.x-r.width/2,e.clientY-r.y-r.height/2);if(d<distance){distance=d;grab.target=i;}});
            tiles.forEach((t,i)=>t.classList.toggle('drop-target',i===grab.target));
        };
        tile.onpointerup=e=>{
            if(grab?.id!==e.pointerId)return;
            const {held,target}=grab;end();
            if(!held){active=index;refresh();openPicker(index);return;}
            if(index===target)return;
            for(const list of mode==='image'?[values(),points]:[values()])list.splice(target,0,list.splice(index,1)[0]);
            if(mode==='custom')rule=inferRule(values());
            active=Math.min(active,values().length-1);refresh();
        };
        tile.onpointercancel=tile.onlostpointercapture=end;
    }
    function refresh() {
        for(const [id,tab] of modes)tab.setAttribute('aria-pressed',String(id===mode));
        const colors=values();updateReset();
        count.textContent=colors.length+'/12';save.disabled=saving || !colors.length;
        if(stageRules)for(const b of stageRules.children)b.setAttribute('aria-pressed',String(b.dataset.rule===rule));
        marks?.replaceChildren();
        const cells=[...swatches.querySelectorAll('.palette-cell')],addButton=swatches.querySelector('.palette-add');
        for(const cell of cells.slice(colors.length))cell.remove();
        colors.forEach((color,i)=>{
            let cell=cells[i];
            if(!cell){
                cell=element('div','palette-cell');
                const tile=button('',e=>{if(!e.detail){active=i;refresh();openPicker(i);}});sortTile(tile,i);tile.className='palette-swatch';
                if(i===0)tile.append(element('span','','主色'));tile.append(element('small'));cell.append(tile);
                const copy=button('',async()=>{
                    try{await navigator.clipboard.writeText(values()[i]);error.textContent='已复制色值';}
                    catch{error.textContent='复制失败';}
                },'copy','palette-copy');copy.setAttribute('aria-label','复制色值');cell.append(copy);
                swatches.insertBefore(cell,addButton);
            }
            const tile=cell.querySelector('.palette-swatch');tile.style.background=color;
            tile.querySelector('small').textContent=color;
            const [r,g,b]=color.slice(1).match(/../g).map(channel=>parseInt(channel,16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
            tile.style.color=.2126*r+.7152*g+.0722*b>.22?'#161616':'#fff';
            cell.querySelector('.palette-copy').style.color=tile.style.color;
            tile.setAttribute('aria-label','色块 '+(i+1)+' '+color);tile.setAttribute('aria-pressed',String(i===active));
            const remove=cell.querySelector('.palette-remove');
            if(colors.length>1 && !remove){
                const del=button('',()=>{const list=values();list.splice(i,1);if(mode==='image')points.splice(i,1);active=Math.min(active,list.length-1);if(mode==='custom')rule=inferRule(list);picker?.close();refresh();},'x','palette-remove');
                del.setAttribute('aria-label','移除颜色 '+(i+1));cell.insertBefore(del,cell.querySelector('.palette-copy'));
            }else if(colors.length===1)remove?.remove();
            if(!marks || (mode==='image' && !points[i]))return;
            const marker=element('button','palette-marker');marker.type='button';marker.dataset.colorIndex=i;
            marker.setAttribute('aria-label','取色点 '+(i+1));marker.setAttribute('aria-pressed',String(i===active));
            marker.style.backgroundColor=color;
            const {h,s}=hsv(color),radians=h*Math.PI/180;
            const pos=mode==='image'?points[i]:{x:.5+.5*s*Math.sin(radians),y:.5-.5*s*Math.cos(radians)};
            marker.style.left=100*pos.x+'%';marker.style.top=100*pos.y+'%';
            marker.onclick=e=>{if(!e.detail){if(mode==='custom')makePrimary(i);else{active=i;refresh();openPicker(i);}}};marks.append(marker);
        });
        const step=mode==='custom'?groupLength(rule):1;
        const canAdd=(mode==='custom' || bitmap) && colors.length+step<=12;
        if(canAdd && !addButton){
            const add=button('',()=>{
                if(mode==='custom' && rule!=='custom')addAt(wrap(hsv(values().at(-1)).h+15));
                else openPicker(null);
            },'plus','palette-add');add.setAttribute('aria-label','添加颜色');swatches.append(add);
        }else if(!canAdd)addButton?.remove();
        right.hidden=mode==='image' && !bitmap;icons();
    }
    async function commit() {
        const colors=values().slice();
        if(saving || !colors.length)return;
        const names=new Set([...officialPalettes,...personalPalettes()].filter(card=>!editing || card.id!==editing.id).map(card=>card.name));
        let title=name.value.trim();
        if(!title){title='新色板';for(let i=2;names.has(title);i++)title='新色板 '+i;}
        if(title!==initialName && names.has(title)){error.textContent='已有同名色板，请更换名称';name.focus();return;}
        const card={id:editing?.id || crypto.randomUUID(),name:title,mode,colors,image:undefined,sourceImageUrl:undefined};
        saving=true;save.disabled=true;save.textContent='保存中…';
        try{
            if(mode==='image'){
                const thumb=element('canvas'),scale=Math.min(1,240/Math.max(bitmap.naturalWidth,bitmap.naturalHeight));
                thumb.width=Math.max(1,Math.round(bitmap.naturalWidth*scale));thumb.height=Math.max(1,Math.round(bitmap.naturalHeight*scale));
                thumb.getContext('2d').drawImage(bitmap,0,0,thumb.width,thumb.height);card.image=thumb.toDataURL('image/webp',.72);
                if(editing?.image===imageSource && !editing.sourceImageUrl)card.image=editing.image;
                else card.sourceImageUrl=typeof imageSource==='string'?imageSource:await uploadImage(imageSource);
                if(!dialog.open)return;
            }else card.image=gradientCover(colors);
            if(editing)updatePersonalPalette(editing.id,card);else localStorage.setItem(libraryKey,JSON.stringify([...personalPalettes(),card]));
            onSaved(card);dialog.close();
        }catch(err){error.textContent=err.name==='QuotaExceededError'?'个人色板保存失败，请检查浏览器存储空间':err.message || '保存失败';}
        finally{saving=false;save.disabled=!values().length;save.textContent='保存色板';}
    }
    document.body.append(dialog);dialog.addEventListener('close',()=>{picker?.close();dialog.remove();},{once:true});
    dialog.showModal();drawStage();refresh();name.focus();if(initialSource)loadFile(initialSource,initialColors);
}
