import config from '../data/smart-canvas-script-preset.json' with {type:'json'};
import {genreGlass} from './smart-canvas-script-glass.js';

const styles=new URL('../css/smart-canvas-script-preset.css',import.meta.url);
styles.search=new URL(import.meta.url).search;
const defaultPrompt='基于我的设定，帮我写个剧本';
function el(tag,cls,text){
    const out=document.createElement(tag);
    if(cls)out.className=cls;
    if(text!==undefined)out.textContent=text;
    return out;
}
function btn(name,run,cls){
    const out=el('button',cls,name);out.type='button';out.onclick=run;return out;
}
function cover(item){
    const img=el('img');img.src=item.coverUrl;img.alt='';img.draggable=false;return img;
}
function icon(name){
    const i=el('i');i.setAttribute('data-lucide',name);i.setAttribute('aria-hidden','true');return i;
}
const fieldIcons={audience:'users',characters:'contact-round',era:'landmark',highlights:'sparkles',visualStyle:'image',episodes:'clapperboard'};

function genreFloat(preview,dialog,initial,glass){
    const reduced=matchMedia('(prefers-reduced-motion: reduce)'),phases=[[.35,1.1],[.55,1.3]];
    let targets=initial,levels=[...initial],speeds=[0,0,0],frame=0,last=0,held=false;
    function draw(time,rest=false){
        preview.style.setProperty('--sp-pairing',String(levels[0]));
        const offsets=[],tails=[],velocity=[];
        for(const [i,[xPhase,yPhase]] of phases.entries()){
            const prefix=i?'--sp-secondary-':'--sp-primary-',amplitude=(1-levels[i+1])*(i?levels[0]:1);
            const x=rest?0:2*Math.sin(time*2*Math.PI/7+xPhase)*amplitude,y=rest?0:2.5*Math.sin(time*2*Math.PI/9+yPhase)*amplitude;
            preview.style.setProperty(prefix+'free',String(targets[i+1]?levels[i+1]:0));
            preview.style.setProperty(prefix+'x',x+'px');preview.style.setProperty(prefix+'y',y+'px');
            if(glass){
                const ax=i?1.9:.2,ay=i?2.7:1.4,tx=time*2*Math.PI/4.8,ty=time*2*Math.PI/6.1;
                const scale=rest?0:amplitude,dx=8*Math.sin(tx+ax)*scale,dy=8*Math.cos(ty+ay)*scale;
                offsets.push(x,y);tails.push(x+dx,y+dy,x+13*Math.sin(tx*.72+ax+1.1)*scale,y+13*Math.cos(ty*.84+ay+.7)*scale);
                velocity.push(5*dx,5*dy);
            }
        }
        glass?.draw(time,levels,offsets,tails,velocity);
    }
    function tick(now){
        frame=0;
        if(document.hidden||held||reduced.matches||!dialog.open)return;
        const changing=levels.some((v,i)=>Math.abs(targets[i]-v)+Math.abs(speeds[i])>.002);
        if(changing || !last || now-last>=1000/24-1){
            const dt=last?Math.min(1/30,Math.max(1/240,(now-last)/1000)):1/60;last=now;
            levels=levels.map((v,i)=>{
                speeds[i]+=((targets[i]-v)*110-21*speeds[i])*dt;
                const next=Math.min(1,Math.max(0,v+speeds[i]*dt));
                if(Math.abs(targets[i]-next)+Math.abs(speeds[i])>.002)return next;
                speeds[i]=0;return targets[i];
            });
            draw(now/1000);
        }
        frame=requestAnimationFrame(tick);
    }
    function stop(){cancelAnimationFrame(frame);frame=0;last=0;}
    function resume(){if(!frame&&!held&&!reduced.matches&&!document.hidden)frame=requestAnimationFrame(tick);}
    function release(){held=false;resume();}
    function reset(){stop();levels=[...targets];speeds.fill(0);draw(0,true);}
    function visibility(){held=false;stop();if(!document.hidden&&reduced.matches)reset();else resume();}
    function preference(){if(reduced.matches){held=false;reset();}else resume();}
    const events=new AbortController(),options={signal:events.signal};
    preview.addEventListener('pointerdown',()=>{held=true;stop();},options);
    preview.addEventListener('pointercancel',release,options);
    window.addEventListener('pointerup',release,options);window.addEventListener('blur',release,options);
    document.addEventListener('visibilitychange',visibility,options);reduced.addEventListener('change',preference,options);
    dialog.addEventListener('close',()=>{events.abort();stop();},{once:true});
    draw(0,true);preference();
    return next=>{if(next.every((v,i)=>v===targets[i]))return;targets=next;if(reduced.matches||document.hidden)reset();else resume();};
}

export function openScriptPreset({value,prompt,onConfirm,uploadImage}={}){
    if(!document.querySelector('link[data-script-preset]')){
        const link=el('link');link.rel='stylesheet';link.href=styles;link.dataset.scriptPreset='';document.head.append(link);
    }
    const dialog=el('dialog','sc-script-preset');
    dialog.setAttribute('aria-label','剧本设定器');
    const wrap=el('div','sp-wrap'),hotPanel=el('div','sp-hot-panel'),hot=el('section','sp-hot'),main=el('section','sp-main'),body=el('div','sp-body');
    const genreRow=el('div','sp-genres'),preview=el('div','sp-preview'),fields=el('div','sp-fields'),foot=el('footer','sp-footer');
    const picks={},custom=structuredClone(value?.customInputs||{}),genres=config.genres;
    let primary=value?.genreKey||genres[0].key,secondary=value?.fusionGenreKey||'',primaryText=value?.genreCustomName||'',secondaryText=value?.fusionGenreCustomName||'';
    let episodes=value?value.episodes:config.episodes.default,structure=value?.structure?.key||'',message=prompt,uploading=false,active='',pop,anchor;
    for(const f of config.fields)picks[f.fieldKey]=(value?.fields?.find(row=>row.fieldKey===f.fieldKey)?.options||[]).map(o=>o.key);
    const genre=key=>genres.find(g=>g.key===key),fieldOptions=f=>picks[f.fieldKey].map(k=>f.options.find(o=>o.key===k)).filter(Boolean);
    const floatTargets=()=>[Number(Boolean(secondary)),Number(Boolean(genre(primary)?.freeInput)),Number(Boolean(genre(secondary)?.freeInput))];
    const glass=genreGlass(preview,dialog,genres),setFloat=genreFloat(preview,dialog,floatTargets(),glass);
    const redrawIcons=()=>globalThis.lucide?.createIcons?.({root:dialog});
    const status=el('div','sp-note');status.setAttribute('role','status');
    function closePopup(focus=false){
        pop?.remove();pop=null;active='';
        if(anchor){anchor.setAttribute('aria-expanded','false');if(focus)anchor.focus();}anchor=null;
    }
    const hiddenFrame={opacity:0,transform:'translateY(12px) scale(0.97)'},shownFrame={opacity:1,transform:'none'};
    const motionOptions={duration:220,easing:'cubic-bezier(0.2, 0, 0, 1)'};
    const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
    let motion,closing=false;
    function close(){
        if(closing)return;
        if(uploading){status.textContent='参考图上传中，请稍候';return;}
        closing=true;closePopup();
        const style=getComputedStyle(wrap),from={opacity:style.opacity,transform:style.transform};
        motion?.cancel();
        if(!reducedMotion.matches){
            motion=wrap.animate([from,hiddenFrame],motionOptions);
            motion.onfinish=()=>dialog.remove();
        }
        dialog.close();dialog.inert=true;
    }
    dialog.addEventListener('close',()=>{window.removeEventListener('resize',position);if(!closing||motion?.playState!=='running')dialog.remove();},{once:true});
    dialog.addEventListener('keydown',e=>{
        if(e.key==='Escape' && pop && !e.isComposing){e.preventDefault();e.stopPropagation();closePopup(true);}
    });
    dialog.addEventListener('cancel',e=>{e.preventDefault();if(pop)closePopup(true);else close();});
    dialog.addEventListener('pointerdown',e=>{
        if(e.target===dialog){close();return;}
        if(pop&&!pop.contains(e.target)&&!anchor?.contains(e.target))closePopup();
    });
    function position(){
        if(!anchor||!pop)return;
        const a=anchor.getBoundingClientRect(),p=pop.getBoundingClientRect();
        pop.style.left=Math.max(8,Math.min(innerWidth-p.width-8,a.left+a.width/2-p.width/2))+'px';
        pop.style.top=Math.max(8,a.top-p.height>=8?a.top-p.height-8:Math.min(innerHeight-p.height-8,a.bottom+8))+'px';
    }
    window.addEventListener('resize',position);
    body.addEventListener('scroll',position);
    function openPopup(key,button,render){
        const same=active===key;closePopup();if(same)return;
        anchor=button;active=key;pop=el('section','sp-popup');pop.setAttribute('aria-label',button.getAttribute('aria-label'));
        button.setAttribute('aria-expanded','true');dialog.append(pop);render();position();
    }
    const wheels=[];
    function wheel(secondaryWheel){
        const hold=el('div','sp-wheel'+(secondaryWheel?' mirrored':'')),list=el('div','sp-wheel-list');
        hold.setAttribute('aria-label',secondaryWheel?'融合题材':'主题材');hold.tabIndex=0;
        const pointer=el('span','sp-cursor',secondaryWheel?'▶':'◀');pointer.setAttribute('aria-hidden','true');hold.append(list,pointer);
        const current=()=>secondaryWheel?secondary:primary,other=()=>secondaryWheel?primary:secondary;
        const rowHeight=48,cycle=rowHeight*genres.length;
        const wrap=(v,n)=>((v%n)+n)%n,around=v=>wrap(v+cycle/2,cycle)-cycle/2;
        const index=()=>Math.max(0,genres.findIndex(g=>g.key===current()));
        let lastKey=current(),offset=-index()*rowHeight,start=null,dragged=false,dragMoved=false,lastDelta=0,timer,frame;
        const rows=genres.map((g,i)=>{
            const entry=btn('',()=>{if(dragged){dragged=false;return;}activate(i);},'sp-genre-option');entry.setAttribute('aria-label',g.name);
            const circle=el('span','sp-genre-thumb');if(g.coverUrl)circle.append(cover(g));else circle.textContent='✎';
            entry.append(circle,el('span','',g.name));list.append(entry);return entry;
        });
        function positionRows(){
            rows.forEach((row,i)=>{row.style.transform='translate3d(0,'+(around(i*rowHeight+offset)-rowHeight/2)+'px,0)';});
        }
        function stop(){clearTimeout(timer);cancelAnimationFrame(frame);}
        function animate(target,complete){
            stop();const from=offset,delta=around(target-from),duration=Math.min(280,100+1.15*Math.abs(delta)),began=performance.now();
            function finish(){offset=target;positionRows();complete?.();}
            if(Math.abs(delta)<.5){finish();return;}
            function tick(time){
                const t=Math.min(1,(time-began)/duration);
                if(t>=1){finish();return;}
                offset=from+delta*(1-(1-t)**3);positionRows();frame=requestAnimationFrame(tick);
            }
            frame=requestAnimationFrame(tick);
        }
        function paint(){
            hold.hidden=secondaryWheel&&!secondary;
            if(current()!==lastKey){lastKey=current();animate(-index()*rowHeight);}
            rows.forEach((row,i)=>{
                const g=genres[i];row.disabled=g.key===other();row.setAttribute('aria-pressed',String(g.key===current()));
                row.tabIndex=g.key===current()?0:-1;
            });
            positionRows();
        }
        function choose(i){
            const g=genres[wrap(i,genres.length)];if(g.key===other()||g.key===current())return;
            lastKey=g.key;
            if(secondaryWheel)secondary=g.key;else primary=g.key;
            drawGenres();
        }
        function activate(i){stop();choose(i);animate(-rowHeight*i);}
        function step(direction){
            let next=index()+direction;if(genres[wrap(next,genres.length)].key===other())next+=direction;
            activate(wrap(next,genres.length));
        }
        function move(delta){
            lastDelta=delta;offset+=delta;positionRows();choose(Math.round(-offset/rowHeight));
        }
        function snap(){
            let nearest=wrap(Math.round(-offset/rowHeight),genres.length);
            if(genres[nearest].key===other())nearest=wrap(nearest+1,genres.length);
            animate(-rowHeight*nearest,()=>choose(nearest));
        }
        hold.onwheel=e=>{e.preventDefault();stop();move(-Math.max(-80,Math.min(80,e.deltaY)));timer=setTimeout(snap,80);};
        hold.onpointerdown=e=>{if(e.button===0){stop();start=e.clientY;lastDelta=0;dragged=dragMoved=false;}};
        hold.onpointermove=e=>{
            if(start===null)return;const dy=e.clientY-start;if(!dragMoved&&Math.abs(dy)<5)return;
            dragMoved=true;hold.setPointerCapture(e.pointerId);start=e.clientY;move(dy);
        };
        hold.onpointerup=hold.onpointercancel=e=>{
            if(start===null)return;
            start=null;dragged=dragMoved;
            if(hold.hasPointerCapture(e.pointerId))hold.releasePointerCapture(e.pointerId);
            if(dragMoved){if(Math.abs(lastDelta)>2)animate(offset+6*lastDelta,snap);else snap();}
        };
        hold.onkeydown=e=>{if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();step(e.key==='ArrowDown'?1:-1);rows[index()].focus();}};
        dialog.addEventListener('close',stop,{once:true});
        wheels.push(paint);return hold;
    }
    function drawGenres(){
        const previousEditor=preview.querySelector('textarea');
        wheels.forEach(p=>p());preview.replaceChildren();preview.classList.toggle('paired',Boolean(secondary));setFloat(floatTargets());
        if(glass){preview.append(glass.canvas);glass.update(genre(primary),genre(secondary));}
        for(const [key,second] of [[primary,false],[secondary,true]]){
            if(!key)continue;const g=genre(key);if(!g)continue;
            const orb=el('div','sp-orb'+(second?' secondary':''));
            if(g.coverUrl)orb.append(cover(g));
            if(g.freeInput){
                const label=second?'自定义融合题材':'自定义主题材';
                const input=previousEditor?.getAttribute('aria-label')===label?previousEditor:el('textarea');
                orb.classList.add('custom');input.setAttribute('aria-label',label);
                input.placeholder='输入其他题材类型...';input.maxLength=20;input.value=second?secondaryText:primaryText;
                input.oninput=()=>{if(second)secondaryText=input.value;else primaryText=input.value;};
                input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();input.blur();}};
                orb.append(input);
                if(input!==previousEditor)queueMicrotask(()=>{if(input.isConnected)input.focus({preventScroll:true});});
            }
            else orb.append(el('span','',g.name));
            preview.append(orb);
        }
        const fusion=btn(secondary?'×':'＋ 融合题材',()=>{secondary=secondary?'':genres.find(g=>g.key!==primary).key;drawGenres();},'sp-fusion');
        fusion.setAttribute('aria-label',secondary?'移除融合题材':'融合题材');preview.append(fusion);
    }
    function makeField(label,fieldKey,getText,show){
        const control=btn('',()=>openPopup(fieldKey,control,show),'sp-field');control.setAttribute('aria-label',label);control.setAttribute('aria-expanded','false');
        const glyph=el('span','sp-icon');glyph.append(icon(fieldIcons[fieldKey]));
        const payload=el('span','sp-field-label'),caption=el('small','',label),text=el('span');payload.append(caption,text);control.append(glyph,payload);
        fields.append(control);
        return ()=>{text.textContent=getText()||'自动';control.title=text.textContent;control.classList.toggle('filled',text.textContent!=='自动');};
    }
    const refresh=[];
    function renderField(f){
        const key=f.fieldKey,visual=f.variant==='image',heading=el('header','',f.name),limit=el('small','',f.maxSelect===1?'单选':'至多 '+f.maxSelect+' 项');
        heading.append(limit);pop.append(heading);pop.classList.toggle('visual',visual);
        let search;
        if(visual){search=el('input','sp-search');search.type='search';search.placeholder='搜索'+f.name+'...';pop.append(search);}
        const choices=el('div','sp-options'+(visual?' sp-visual-options':'')),entry=el('div','sp-custom');pop.append(choices,entry);
        function draw(){
            const selected=picks[key],query=search?.value.trim().toLowerCase()||'';
            choices.replaceChildren();
            const shown=f.options.filter(o=>o.freeInput||o.name.toLowerCase().includes(query));
            for(const o of shown){
                const pressed=selected.includes(o.key),opt=btn('',()=>{
                    picks[key]=pressed?selected.filter(v=>v!==o.key):f.maxSelect===1?[o.key]:[...selected,o.key];
                    draw();refresh.forEach(fn=>fn());[...choices.children].find(button=>button.getAttribute('aria-label')===o.name)?.focus({preventScroll:true});
                },'sp-option');
                opt.setAttribute('aria-label',o.name);opt.setAttribute('aria-pressed',String(pressed));opt.title=o.name;
                opt.disabled=!pressed&&f.maxSelect>1&&selected.length>=f.maxSelect;
                if(visual){const frame=el('span','sp-option-cover');if(o.coverUrl)frame.append(cover(o));else frame.textContent='✎';opt.append(frame);}
                opt.append(el('span','',o.name));choices.append(opt);
            }
            if(visual&&query&&shown.every(o=>o.freeInput))choices.append(el('small','sp-empty','没有匹配的选项'));
            entry.replaceChildren();
            if(!selected.some(k=>f.options.find(o=>o.key===k)?.freeInput)){position();return;}
            const data=custom[key]??={};const file=el('input');file.type='file';file.accept='image/*';file.hidden=true;
            const pick=btn('',()=>file.click(),'sp-upload');pick.setAttribute('aria-label','上传风格参考图');
            if(data.imageUrl)pick.append(cover({coverUrl:data.imageUrl}));else pick.textContent=uploading?'上传中':'＋';
            const note=el('textarea');note.placeholder='请输入你的想法...';note.setAttribute('aria-label','自定义画风');note.value=data.text||'';
            note.oninput=()=>{data.text=note.value;refresh.forEach(fn=>fn());};
            file.onchange=async()=>{
                const f=file.files[0];if(!f)return;
                if(!f.type.startsWith('image/')){status.textContent='只能上传图片文件';return;}
                if(f.size>20*1024*1024){status.textContent=f.name+' 超过 20 MB';return;}
                if(!uploadImage){status.textContent='未接入图片上传';return;}
                uploading=true;status.textContent='图片上传中';draw();
                try{const out=await uploadImage(f);const url=typeof out==='string'?out:out?.url;if(!url)throw Error('图片上传失败');data.imageUrl=url;status.textContent='';}
                catch(error){status.textContent=error.message||'图片上传失败';}
                finally{uploading=false;if(pop&&active===key)draw();}
            };
            entry.append(pick,file,note);
            if(data.imageUrl){const remove=btn('×',()=>{delete data.imageUrl;draw();},'sp-remove-image');remove.setAttribute('aria-label','移除参考图');entry.append(remove);}position();
        }
        if(search)search.oninput=draw;draw();
    }
    for(const f of config.fields){
        refresh.push(makeField(f.name,f.fieldKey,()=>fieldOptions(f).map(o=>o.freeInput&&custom[f.fieldKey]?.text?.trim()||o.name).join('、'),()=>renderField(f)));
    }
    function renderEpisodes(){
        const c=config.episodes;pop.classList.add('episode');
        pop.append(el('header','',c.name));const line=el('div','sp-range'),slider=el('input'),read=el('output');
        slider.type='range';slider.min=c.min;slider.max=c.max;slider.step=c.step;slider.value=episodes??c.min;slider.setAttribute('aria-label',c.name);
        read.textContent=slider.value+' 集';slider.oninput=()=>{episodes=Number(slider.value);read.textContent=episodes+' 集';refresh.forEach(fn=>fn());};
        line.append(slider,read);pop.append(line,el('header','',config.structure.name));
        const opts=el('div','sp-structures');for(const s of config.structure.options){
            const opt=btn(s.name,()=>{structure=structure===s.key?'':s.key;for(const [i,button] of [...opts.children].entries())button.setAttribute('aria-pressed',String(config.structure.options[i].key===structure));refresh.forEach(fn=>fn());},'sp-option');
            opt.setAttribute('aria-pressed',String(s.key===structure));opts.append(opt);
        }pop.append(opts);
    }
    refresh.push(makeField(config.structure.name,'episodes',()=>[episodes==null?'自动':episodes+' 集',config.structure.options.find(s=>s.key===structure)?.name].filter(Boolean).join(' · '),renderEpisodes));
    function confirm(){
        if(closing)return;
        if(uploading){status.textContent='参考图上传中，请稍候';return;}
        const g=genre(primary),s=genre(secondary),name=g.freeInput&&primaryText.trim()||g.name;
        const out={genreKey:g.key,genreName:name,fields:config.fields.map(f=>({fieldKey:f.fieldKey,fieldName:f.name,options:fieldOptions(f).map(({key,name})=>({key,name}))})),episodes,
            structure:config.structure.options.find(s=>s.key===structure)||null};
        if(g.freeInput&&primaryText.trim())out.genreCustomName=primaryText.trim();
        if(s){out.fusionGenreKey=s.key;out.fusionGenreName=s.freeInput&&secondaryText.trim()||s.name;if(s.freeInput&&secondaryText.trim())out.fusionGenreCustomName=secondaryText.trim();}
        for(const f of config.fields){
            if(!fieldOptions(f).some(o=>o.freeInput))continue;const stored=custom[f.fieldKey],text=stored?.text?.trim(),imageUrl=stored?.imageUrl;
            if(text||imageUrl)(out.customInputs??={})[f.fieldKey]={...(text?{text}:{}),...(imageUrl?{imageUrl}:{})};
        }
        close();onConfirm?.({value:out,prompt:message||defaultPrompt});
    }
    hot.setAttribute('aria-label','爆款预设');hot.append(el('h2','',`爆款预设 Top ${config.hotPresets.length}`));const hotList=el('div','sp-hot-list');hot.append(hotList);
    config.hotPresets.forEach((item,i)=>{
        const button=btn('',()=>{
            primary=item.genreKey;secondary=item.fusionGenreKey||'';primaryText=secondaryText='';episodes=item.episodes??null;structure=item.structure||'';message=item.prompt;
            for(const f of config.fields){picks[f.fieldKey]=[...(item.fields[f.fieldKey]||[])].slice(0,f.maxSelect);delete custom[f.fieldKey];}
            closePopup();drawGenres();refresh.forEach(fn=>fn());
        },'sp-hot-item');button.setAttribute('aria-label',item.name);
        if(i<3&&genre(item.genreKey)?.coverUrl)button.append(cover(genre(item.genreKey)));
        button.append(el('span','sp-rank',i+1),el('span','',item.name));hotList.append(button);
    });
    const head=el('header','sp-heading'),x=btn('×',close,'sp-close');x.setAttribute('aria-label','关闭');head.append(el('h2','','剧本设定器'),x);
    genreRow.append(wheel(false),preview,wheel(true));drawGenres();refresh.forEach(fn=>fn());
    body.append(genreRow,fields);const toggle=el('label','sp-show-hot'),check=el('input');check.type='checkbox';check.checked=true;
    hotPanel.append(hot);
    check.onchange=()=>{hotPanel.inert=!check.checked;hotPanel.setAttribute('aria-hidden',String(!check.checked));};
    toggle.append(check,el('span','','展示爆款预设'));
    foot.append(toggle,status,btn('取消',close),btn('确认',confirm,'sp-confirm'));main.append(head,body,foot);wrap.append(hotPanel,main);dialog.append(wrap);
    document.body.append(dialog);dialog.showModal();redrawIcons();x.focus();
    if(!reducedMotion.matches)motion=wrap.animate([hiddenFrame,shownFrame],motionOptions);
    return dialog;
}
