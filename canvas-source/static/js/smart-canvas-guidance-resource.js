export const guidanceLabels={style:'风格',palette:'配色',composition:'构图',rhythm:'节奏'};
export const guidanceIcons={style:'palette',palette:'swatch-book',composition:'scan',rhythm:'gauge'};

export function guidanceDirection(node,graph){
    const direction={...node.direction};
    for(const edge of graph.connections){
        if(edge.to!==node.id || edge.role!=='guidance')continue;
        const item=graph.nodes.find(n=>n.id===edge.from)?.guidance;
        if(!item || !guidanceLabels[item.kind] || item.kind==='rhythm' && node.type!=='video')continue;
        direction[item.kind]=item.name;
        if(item.kind==='palette'){
            direction.paletteColors=item.colors;
            if(item.paletteId)direction.paletteId=item.paletteId;else delete direction.paletteId;
        }
    }
    return direction;
}

export function addGuidanceCard(graph,key,card,center,makeNode){
    let x=center.x-200,y=center.y-112.5;
    for(let i=0;i<20 && graph.nodes.some(n=>!n.sliceGroup && Math.abs(n.x-x)<8 && Math.abs(n.y-y)<8);i++){
        x+=32;y+=32;
    }
    const n=makeNode('text',x,y,'素材-'+guidanceLabels[key]+'-'+card.name);
    n.resourceType='guidance';n.textMode='write';
    const cover=card.coverUrl || card.image;
    n.guidance={kind:key,name:card.name,cover,preview:key==='rhythm'?cover:card.motion,colors:card.colors};
    if(key==='palette' && card.id)n.guidance.paletteId=card.id;
    graph.nodes.push(n);return n;
}

export function renderGuidanceCard(frame,item,element){
    frame.classList.add('guidance-resource');
    if(item.cover || item.preview){
        const image=element('img');image.src=item.preview || item.cover;image.alt=item.name;image.draggable=false;frame.append(image);
    }
    if(item.colors?.length){
        const palette=element('div','guidance-swatches');palette.setAttribute('aria-label','配色色板');
        for(const color of item.colors){const swatch=element('span');swatch.style.backgroundColor=color;palette.append(swatch);}
        frame.append(palette);
    }
}
