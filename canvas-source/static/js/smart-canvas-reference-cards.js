let focusHintsShown=0;

export function openReferenceMediaPreview(anchor,source,kind,fitImage){
    const preview=document.createElement('div');preview.className='reference-card-preview';
    preview.popover='manual';preview.setAttribute('role','tooltip');anchor.append(preview);preview.showPopover({source:anchor});
    const media=document.createElement(kind==='video'?'video':'img');
    if(kind==='video'){media.muted=true;media.loop=true;media.autoplay=true;media.playsInline=true;}
    else{
        media.alt=source.title || '素材';
        function size(width,height){
            const ratio=fitImage && width>0 && height>0?width/height:1;
            const w=Math.max(1,Math.round(160*Math.min(1,ratio))),h=Math.max(1,Math.round(160/Math.max(1,ratio)));
            media.style.width=w+'px';media.style.aspectRatio=w+' / '+h;
        }
        const thumb=anchor.querySelector('img'),known=source.pixelSize?.url===source.url?source.pixelSize:null;
        size(known?.width || thumb?.naturalWidth,known?.height || thumb?.naturalHeight);
        media.onload=()=>{size(media.naturalWidth,media.naturalHeight);media.classList.add('loaded');};
    }
    media.src=source.url;preview.append(media);return preview;
}

export function referenceCard({source,kind,badge,element,icon,button,remove,mention,locate}){
    const card=element('div','reference-card'),name=source.title || '素材';
    const visual=kind==='image' || kind==='video';
    card.tabIndex=0;card.setAttribute('role','group');card.setAttribute('aria-label',name);
    card.dataset.reference=badge;
    const face=element('div','reference-card-face');face.dataset.kind=kind;card.append(face);
    let playback,playButton,preview,hint,previewTimer,hintTimer;
    if(visual && source.url){
        const thumb=element(kind==='image'?'img':'video','preset-reference-thumb');
        if(kind==='image'){thumb.alt='';thumb.draggable=false;}
        else{thumb.muted=true;thumb.playsInline=true;thumb.preload='metadata';playback=thumb;}
        thumb.src=source.url;face.append(thumb);
        if(kind==='video')face.append(element('span','reference-card-video-mark','▶'));
    }else face.append(icon(({image:'image',video:'video',audio:'audio-lines',text:'file-text'})[kind] || 'file'));
    if(kind==='audio' && source.url){
        playback=element('audio');playback.preload='metadata';playback.src=source.url;
        playButton=button('',async()=>{
            if(!playback.paused){stopAudio();return;}
            try{await playback.play();}catch{stopAudio();}
            playButton.setAttribute('aria-pressed',String(!playback.paused));
        },null,'reference-card-play');
        playButton.setAttribute('aria-label','试听 '+name);playButton.setAttribute('aria-pressed','false');
        playback.onended=stopAudio;card.append(playback,playButton);
    }
    function stopAudio(){
        if(!playButton)return;
        playback.pause();if(playback.currentTime)playback.currentTime=0;
        playButton.setAttribute('aria-pressed','false');
    }
    if(playback){
        const duration=element('span','reference-card-duration');card.append(duration);
        const showDuration=()=>{
            const value=Number.isFinite(playback.duration)?playback.duration:source.duration;
            if(Number.isFinite(value) && value>0)duration.textContent=(Math.ceil(value*10)/10).toFixed(1)+'s';
        };
        playback.onloadedmetadata=showDuration;showDuration();
    }
    function popover(className){
        const box=element('div',className);box.popover='manual';box.setAttribute('role','tooltip');
        card.append(box);box.showPopover({source:card});return box;
    }
    function openPreview(){
        if(!card.isConnected || preview)return;
        if(visual && source.url){
            preview=openReferenceMediaPreview(card,source,kind,true);
        }else if(kind==='text'){
            const excerpt=(source.prompt || '').split(/\r?\n/).filter(line=>line.trim()).join('\n').slice(0,200);
            if(excerpt){preview=popover('reference-card-preview text');preview.textContent=excerpt;}
        }
    }
    function show(){
        clearTimeout(previewTimer);clearTimeout(hintTimer);
        previewTimer=setTimeout(openPreview,200);
        if(locate && !hint && focusHintsShown<5)hintTimer=setTimeout(()=>{
            if(!card.isConnected || focusHintsShown>=5)return;
            hint=popover('reference-card-hint');hint.textContent='双击可聚焦至节点';focusHintsShown++;
        },1000);
    }
    function hide(){
        clearTimeout(previewTimer);clearTimeout(hintTimer);stopAudio();
        preview?.querySelector('video')?.pause();preview?.remove();hint?.remove();preview=null;hint=null;
    }
    card.onmouseenter=show;card.onmouseleave=hide;
    card.onfocusin=show;card.onfocusout=e=>{if(!card.contains(e.relatedTarget))hide();};
    card.addEventListener('dragstart',hide);
    card.ondblclick=e=>{
        e.stopPropagation();
        if(locate && !e.target.closest('button')){e.preventDefault();hide();locate();}
    };
    card.onkeydown=e=>{
        if(e.target===card && locate && e.key==='Enter'){e.preventDefault();e.stopPropagation();hide();locate();}
    };
    if(mention){
        const at=button('@',mention,null,'reference-card-mention');at.setAttribute('aria-label','@ '+name);
        at.onmousedown=e=>{e.preventDefault();e.stopPropagation();};card.append(at);
    }
    const clear=button('×',()=>{hide();remove();},null,'reference-card-remove');
    clear.setAttribute('aria-label','移除引用 · '+name);card.append(clear);
    return card;
}
