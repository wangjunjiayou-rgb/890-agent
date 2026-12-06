export function elementSuggestions(reply,distinguishRegions=false){
    const text=reply.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi,'');
    let values;
    try{values=JSON.parse(text)?.suggestions;}catch{
        if(text && !/[\n{}\[\]]/.test(text))values=[{label:text}];
    }
    if(!Array.isArray(values))return [];
    const seen=new Set(),result=[];
    for(const item of values){
        const label=typeof item?.label==='string'?item.label.trim():'';
        if(!label || label==='无' || label.length>48)continue;
        const b=item.bbox,valid=b && [b.x,b.y,b.width,b.height].every(Number.isFinite) &&
            b.x>=0 && b.y>=0 && b.width>0 && b.height>0 && b.x+b.width<=1.001 && b.y+b.height<=1.001;
        const key=distinguishRegions&&valid?JSON.stringify([label,b.x,b.y,b.width,b.height]):label;
        if(seen.has(key))continue;
        seen.add(key);result.push(valid?{label,bbox:{x:b.x,y:b.y,width:b.width,height:b.height}}:{label});
    }
    return result;
}

function markChevron(){
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg'),path=document.createElementNS(svg.namespaceURI,'path');
    svg.setAttribute('viewBox','0 0 16 16');svg.setAttribute('class','element-mark-chevron');svg.setAttribute('aria-hidden','true');
    path.setAttribute('d','M6.2.12a.4.4 0 0 1 .56 0l.43.42a.4.4 0 0 1 0 .57L4.15 4.15a.7.7 0 0 1-1 0L.13 1.1a.4.4 0 0 1 0-.57L.54.12a.4.4 0 0 1 .57 0l2.54 2.54z');
    path.setAttribute('transform','translate(4.345 5.825)');path.setAttribute('fill','currentColor');svg.append(path);return svg;
}

export function showElementMarks({media,frame,marks,pending,button,element,icons,choose,remove}){
    if(!marks.length && !pending)return;
    function draw(){
        if(!media.isConnected || !media.naturalWidth)return;
        const k=Math.min(media.clientWidth/media.naturalWidth,media.clientHeight/media.naturalHeight);
        const w=media.naturalWidth*k,h=media.naturalHeight*k;
        const layer=element('div','element-mark-layer'),bubbles=[];
        Object.assign(layer.style,{left:(media.offsetLeft+(media.clientWidth-w)/2)+'px',top:(media.offsetTop+(media.clientHeight-h)/2)+'px',width:w+'px',height:h+'px'});
        for(const mark of marks){
            const options=mark.suggestions || [];
            const selected=options[mark.selectedSuggestionIndex]?.label===mark.label?mark.selectedSuggestionIndex:options.findIndex(option=>option.label===mark.label);
            const b=options[selected]?.bbox;
            if(b){
                const box=element('span','element-mark-box');
                Object.assign(box.style,{left:b.x*100+'%',top:b.y*100+'%',width:b.width*100+'%',height:b.height*100+'%'});layer.append(box);
            }
            const pin=element('div','image-marker'),row=element('div','element-mark-row');
            function setOpen(open){list.hidden=!open;label.setAttribute('aria-expanded',String(open));pin.classList.toggle('open',open);}
            const label=button(mark.label,()=>{if(options.length>1)setOpen(list.hidden);},'sparkles','element-mark-label');
            const list=element('div','element-mark-options');list.hidden=true;list.dataset.above=String(mark.y>60);
            if(options.length>1){
                label.setAttribute('aria-label',mark.label);label.setAttribute('aria-expanded','false');
                label.append(markChevron());
                for(const [index,option] of options.entries()){
                    const item=button(option.label,()=>{setOpen(false);choose(mark,option.label,index);});item.setAttribute('aria-pressed',String(selected===index));list.append(item);
                }
                pin.addEventListener('focusout',e=>{if(!pin.contains(e.relatedTarget))setTimeout(()=>setOpen(false),150);});
            }
            const del=button('',()=>remove(mark),'x','element-mark-delete');del.setAttribute('aria-label','删除标记 '+mark.label);
            del.onmousedown=e=>e.preventDefault();
            row.append(label,del,list);pin.append(row);layer.append(pin);bubbles.push({el:pin,point:mark,above:true});
        }
        if(pending){
            const status=element('span','element-mark-analyzing');status.setAttribute('role','status');
            status.append(element('span','element-mark-analyzing-label','分析中'));layer.append(status);bubbles.push({el:status,point:pending,above:false});
        }
        frame.append(layer);icons();
        for(const {el,point,above} of bubbles){
            el.style.left=point.x+'%';el.style.top=point.y+'%';
            const x=layer.clientWidth*point.x/100,y=layer.clientHeight*point.y/100;
            const left=Math.max(0,Math.min(x-el.offsetWidth/2,layer.clientWidth-el.offsetWidth));
            const top=Math.max(0,Math.min(above?y-el.offsetHeight-8:y-el.offsetHeight/2,layer.clientHeight-el.offsetHeight));
            el.style.transform='translate('+(left-x)+'px,'+(top-y)+'px)';
        }
    }
    if(media.complete && media.naturalWidth)requestAnimationFrame(draw);else media.addEventListener('load',draw,{once:true});
}
