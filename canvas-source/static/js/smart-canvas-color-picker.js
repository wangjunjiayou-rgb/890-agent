export function hsv(hex){
    const [r,g,b]=hex.slice(1).match(/../g).map(channel=>parseInt(channel,16)/255);
    const v=Math.max(r,g,b),d=v-Math.min(r,g,b);
    const sector=!d?0:v===r?(g-b)/d:v===g?(b-r)/d+2:(r-g)/d+4;
    return {h:(sector*60+360)%360,s:v?d/v:0,v};
}

export function hexAt(h,s,v){
    const k=n=>(n+h/60)%6;
    const component=n=>Math.round(255*v*(1-s*Math.max(0,Math.min(k(n),4-k(n),1)))).toString(16).padStart(2,'0');
    return ('#'+component(5)+component(3)+component(1)).toUpperCase();
}

export function openPaletteColorPicker({anchor,value,onChange,onPickFromImage,onClose}){
    const target=()=>typeof anchor==='function'?anchor():anchor;
    const initial=target(),dialog=initial.closest('dialog');
    let rect=initial.getBoundingClientRect(),color=value.toUpperCase(),picking=false,edited=false;
    const events=new AbortController(),panel=document.createElement('div');
    panel.className='palette-color-picker';panel.setAttribute('role','dialog');panel.setAttribute('aria-label','取色器');
    panel.setAttribute('popover','manual');
    function child(tag,cls,parent){
        const el=document.createElement(tag);if(cls)el.className=cls;parent.append(el);return el;
    }
    const sv=child('div','picker-sv',panel),point=child('span','picker-point',sv);
    const hue=child('div','picker-hue',panel),thumb=child('span','picker-point',hue);
    const row=child('div','picker-footer',panel);
    if(onPickFromImage || window.EyeDropper){
        const pick=child('button','picker-sample',row);pick.type='button';pick.title='吸管取色';pick.setAttribute('aria-label',pick.title);
        const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
        svg.setAttribute('viewBox','0 0 18 18');svg.setAttribute('aria-hidden','true');
        path.setAttribute('d','M13.14 8.89a.5.5 0 0 0 0-.69l-.63-.63L14 6.08a1.5 1.5 0 1 0-2.13-2.12l-1.48 1.48-.63-.63a.5.5 0 0 0-.69 0l-.46.46a.5.5 0 0 0 0 .7L12 9.35c.19.2.5.2.69 0zm-9.62 4.39v1.15h1.16l5.4-5.4-1.16-1.15zm9.95-3.13c-.63.63-1.65.63-2.28 0l-.32-.32-5.56 5.56q-.17.16-.4.16H2.96A.56.56 0 0 1 2.4 15v-1.95q0-.22.16-.4l5.56-5.56-.32-.32a1.6 1.6 0 0 1 0-2.28L8.27 4a1.6 1.6 0 0 1 2.1-.15l.69-.7a2.63 2.63 0 0 1 3.73 3.72l-.7.7c.47.63.42 1.53-.15 2.1z');
        path.setAttribute('fill','currentColor');path.setAttribute('fill-opacity','.9');svg.append(path);pick.append(svg);
        pick.onclick=async()=>{
            if(picking)return;
            picking=true;
            if(onPickFromImage){onPickFromImage(hex=>{picking=false;if(panel.isConnected)apply(hex);});return;}
            try{const {sRGBHex}=await new window.EyeDropper().open({signal:events.signal});if(panel.isConnected)apply(sRGBHex);}
            catch{/* Native sampling can be cancelled or unavailable in this browser context. */}
            finally{picking=false;}
        };
    }
    const field=child('label','picker-hex',row);child('span','',field).textContent='#';
    const input=child('input','',field);input.type='text';input.maxLength=7;input.setAttribute('aria-label','色值');
    input.spellcheck=false;input.autocomplete='off';
    function paint(){
        const {h,s,v}=hsv(color);
        sv.style.background='linear-gradient(to bottom, transparent, black), linear-gradient(to right, white, hsl('+h+',100%,50%))';
        point.style.left=(s*100)+'%';point.style.top=((1-v)*100)+'%';thumb.style.left=(h/360*100)+'%';
    }
    function setValue(hex){
        color=hex.toUpperCase();paint();
        if(document.activeElement!==input)input.value=color.slice(1);
    }
    function apply(hex){
        edited=false;setValue(hex);input.value=color.slice(1);onChange(color);position();
    }
    function commitText(){
        if(!edited){input.value=color.slice(1);return;}
        edited=false;
        const match=input.value.trim().match(/^#?([a-f\d]{6})$/i);
        if(match)apply('#'+match[1]);else input.value=color.slice(1);
    }
    input.oninput=()=>{edited=true;};
    input.onblur=commitText;
    input.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();commitText();}};
    function position(){
        if(!panel.isConnected)return;
        const tile=target();if(tile?.isConnected)rect=tile.getBoundingClientRect();
        const width=panel.offsetWidth,height=panel.offsetHeight;
        const left=Math.max(4,Math.min(rect.left,innerWidth-width-4));
        const below=rect.bottom+8,above=rect.top-height-8;
        const top=below+height>innerHeight-4 && (above>=4 || rect.top>innerHeight-rect.bottom)?above:below;
        panel.style.left=left+'px';panel.style.top=Math.max(4,Math.min(top,innerHeight-height-4))+'px';
    }
    function drag(area,sample){
        const clamp=n=>Math.max(0,Math.min(1,n));
        function update(e){
            const r=area.getBoundingClientRect();sample(clamp((e.clientX-r.left)/r.width),clamp((e.clientY-r.top)/r.height),hsv(color));
        }
        area.onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();area.setPointerCapture(e.pointerId);update(e);};
        area.onpointermove=e=>{if(area.hasPointerCapture(e.pointerId))update(e);};
    }
    drag(sv,(x,y,current)=>apply(hexAt(current.h,x,1-y)));
    drag(hue,(x,y,{s,v})=>apply(hexAt(360*x,s<.01?1:s,v)));
    (dialog || document.body).append(panel);panel.showPopover?.();setValue(color);position();
    const resize=new ResizeObserver(position);resize.observe(initial);if(dialog)resize.observe(dialog);
    const listen={capture:true,signal:events.signal};
    window.addEventListener('resize',position,listen);window.addEventListener('scroll',position,listen);
    document.addEventListener('pointerdown',e=>{
        if(!picking && !panel.contains(e.target) && !target()?.contains(e.target))close();
    },listen);
    document.addEventListener('keydown',e=>{
        if(e.key==='Escape' && !picking){e.preventDefault();e.stopImmediatePropagation();close();target()?.focus?.({preventScroll:true});}
    },listen);
    dialog?.addEventListener('close',close,{once:true,signal:events.signal});
    function close(){
        if(events.signal.aborted)return;
        if(document.activeElement===input)input.blur();
        events.abort();resize.disconnect();panel.remove();onClose?.();
    }
    return {close,setValue,finishImagePicking(){picking=false;}};
}
