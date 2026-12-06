const types=['text','audio','image','video'];
const defaultColumns=[['text','audio'],['image','video']];
const weights={text:1.4,audio:.6,image:1.2,video:1};
const storageKey='smart-canvas.storyboard.layout',dragType='application/x-smart-canvas-storyboard-section';

function columnsWithAllTypes(columns,present){
    const seen=new Set(),valid=[];
    for(const column of columns){
        if(!Array.isArray(column))continue;
        const keys=column.filter(key=>{
            if(!types.includes(key) || seen.has(key))return false;
            seen.add(key);return true;
        });
        if(keys.length)valid.push(keys);
    }
    if(!valid.length)return [types.slice()];
    valid.at(-1).push(...types.filter(key=>!seen.has(key)));
    const result=[];
    for(const col of valid){
        if(!result.length || col.some(key=>present.has(key)))result.push(col);
        else result.at(-1).push(...col);
    }
    if(result.length>1 && !result[0].some(key=>present.has(key))){
        const hidden=result.shift();result[0].push(...hidden);
    }
    return result.length>2?[result[0],result.slice(1).flat()]:result;
}

export function storyboardLayout(element,draw){
    let saved;
    try{saved=JSON.parse(localStorage.getItem(storageKey)||'{}');}catch{saved={};}
    const layout={
        browse:columnsWithAllTypes(Array.isArray(saved?.browse)?saved.browse:defaultColumns,new Set(types)),
        detail:columnsWithAllTypes([Array.isArray(saved?.detail)?saved.detail:types],new Set(types))[0],
        heights:Object.fromEntries(types.filter(key=>Number.isFinite(saved?.heights?.[key]) && saved.heights[key]>0).map(key=>[key,saved.heights[key]])),
        split:saved?.split>0 && saved.split<1?saved.split:null
    };
    function persist(){try{localStorage.setItem(storageKey,JSON.stringify(layout));}catch{}}
    function render(library,sections,detail){
        if(!sections.size)return;
        const grid=element('div','storyboard-section-grid'),cols=(detail?[layout.detail]:layout.browse)
            .map((keys,index)=>({index,keys:keys.filter(key=>sections.has(key))})).filter(col=>col.keys.length);
        grid.classList.toggle('multiple',sections.size>1);
        library.append(grid);
        let dragged,target;
        const marker=element('div','storyboard-drop-marker');marker.hidden=true;
        function clearDrag(){
            dragged=null;target=null;marker.hidden=true;grid.classList.remove('dragging');
            for(const el of grid.querySelectorAll('.moving,.over'))el.classList.remove('moving','over');
            for(const zone of grid.querySelectorAll('[data-storyboard-newcol]'))zone.remove();
        }
        function addSeparator(column,before,after){
            const bar=element('div','storyboard-row-divider'),first=sections.get(before),last=sections.get(after);
            column.append(bar);
            if(first.dataset.collapsed || last.dataset.collapsed)return;
            bar.setAttribute('role','separator');bar.setAttribute('aria-label','调整分区高度');bar.setAttribute('aria-orientation','horizontal');
            bar.onpointerdown=e=>{
                if(e.button!==0)return;e.preventDefault();bar.setPointerCapture(e.pointerId);
                const start=e.clientY,firstH=first.offsetHeight,total=firstH+last.offsetHeight;
                if(!total)return;
                const sum=(layout.heights[before]||weights[before])+(layout.heights[after]||weights[after]);
                bar.onpointermove=move=>{
                    const h=Math.max(120,Math.min(Math.max(120,total-120),firstH+move.clientY-start));
                    first.style.flexGrow=sum*h/total;last.style.flexGrow=sum*(total-h)/total;
                };
                bar.onlostpointercapture=()=>{
                    bar.onpointermove=null;bar.onlostpointercapture=null;
                    layout.heights[before]=Number(first.style.flexGrow);layout.heights[after]=Number(last.style.flexGrow);persist();
                };
            };
            bar.ondblclick=()=>{delete layout.heights[before];delete layout.heights[after];persist();draw();};
        }
        for(const {index,keys} of cols){
            const column=element('div','storyboard-section-column');column.dataset.storyboardCol=index;grid.append(column);
            for(const [i,key] of keys.entries()){
                const section=sections.get(key),header=section.querySelector('header');section.dataset.storyboardModule=key;
                section.style.flexGrow=layout.heights[key]||weights[key];
                if(i)addSeparator(column,keys[i-1],key);
                column.append(section);
                if(sections.size===1)continue;
                header.draggable=true;header.title='拖拽调整模块位置';
                header.ondragstart=e=>{
                    if(e.target.closest('button')){e.preventDefault();return;}
                    dragged=key;e.dataTransfer.setData(dragType,key);e.dataTransfer.effectAllowed='move';
                    requestAnimationFrame(()=>{
                        if(dragged!==key)return;
                        section.classList.add('moving');grid.classList.add('dragging');
                        if(detail || cols.length!==1)return;
                        for(const side of ['start','end']){
                            const zone=element('div','storyboard-new-column','拖至此处新建一列');zone.dataset.storyboardNewcol=side;grid.append(zone);
                        }
                    });
                };
                header.ondragend=clearDrag;
            }
        }
        if(cols.length===2){
            grid.classList.add('two-cols');
            const splitter=element('div','storyboard-col-divider');splitter.setAttribute('role','separator');splitter.setAttribute('aria-label','调整分区列宽');splitter.setAttribute('aria-orientation','vertical');grid.append(splitter);
            const setWidth=ratio=>grid.style.setProperty('--storyboard-left',ratio?'calc('+ratio*100+'% - '+ratio*8+'px)':
                cols[0].keys.every(k=>k==='text'||k==='audio')?'320px':cols[1].keys.every(k=>k==='text'||k==='audio')?'calc(100% - 328px)':'calc(50% - 4px)');
            setWidth(layout.split);
            splitter.onpointerdown=e=>{
                if(e.button!==0)return;e.preventDefault();splitter.setPointerCapture(e.pointerId);
                const start=e.clientX,left=grid.querySelector('.storyboard-section-column').offsetWidth,width=grid.clientWidth-8;
                splitter.onpointermove=move=>{
                    if(width<448)return;
                    layout.split=Math.max(224,Math.min(width-224,left+move.clientX-start))/width;setWidth(layout.split);
                };
                splitter.onlostpointercapture=()=>{splitter.onpointermove=null;splitter.onlostpointercapture=null;persist();};
            };
            splitter.ondblclick=()=>{layout.split=null;setWidth(null);persist();};
        }
        grid.append(marker);
        grid.ondragover=e=>{
            if(!dragged || !e.dataTransfer.types.includes(dragType))return;
            e.preventDefault();e.dataTransfer.dropEffect='move';
            const zone=e.target.closest('[data-storyboard-newcol]'),col=e.target.closest('[data-storyboard-col]');
            for(const item of grid.querySelectorAll('.over'))item.classList.remove('over');
            if(zone){target={side:zone.dataset.storyboardNewcol};zone.classList.add('over');marker.hidden=true;return;}
            if(!col){target=null;marker.hidden=true;return;}
            const others=[...col.querySelectorAll('[data-storyboard-module]')].filter(s=>s.dataset.storyboardModule!==dragged);
            const next=others.find(s=>{const r=s.getBoundingClientRect();return e.clientY<r.top+r.height/2;});
            target={column:Number(col.dataset.storyboardCol),before:next?.dataset.storyboardModule};
            const r=col.getBoundingClientRect(),area=grid.getBoundingClientRect();
            marker.style.cssText='left:'+(r.left-area.left+12)+'px;width:'+Math.max(0,r.width-24)+'px;top:'+((next?.getBoundingClientRect().top??others.at(-1)?.getBoundingClientRect().bottom??r.top)-area.top)+'px';marker.hidden=false;
        };
        grid.ondrop=e=>{
            if(!dragged || !e.dataTransfer.types.includes(dragType))return;
            e.preventDefault();if(!target){clearDrag();return;}
            const next=(detail?[layout.detail]:layout.browse).map(col=>col.filter(key=>key!==dragged));
            if(target.side==='start')next.unshift([dragged]);
            else if(target.side==='end')next.push([dragged]);
            else{
                const col=next[target.column],i=col.indexOf(target.before);
                col.splice(i<0?col.length:i,0,dragged);
            }
            if(detail)layout.detail=next[0];else layout.browse=columnsWithAllTypes(next,sections);
            clearDrag();persist();draw();
        };
    }
    return render;
}
