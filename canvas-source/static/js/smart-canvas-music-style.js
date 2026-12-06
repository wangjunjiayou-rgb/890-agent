const styles=[
    ['Gospel','厚实合唱与呼应式演唱，适合庆典、励志与情感升华。','gospel'],
    ['House','稳定四拍与循环律动持续推进，适合夜店、时装秀与城市夜景。','house'],
    ['J-POP','旋律丰富、情绪起伏鲜明，适合青春、动画与日系画面。','jpop'],
    ['K-POP','融合多种曲风，节奏鲜明、舞台感强，适合潮流与群舞。','kpop'],
    ['LO-FI','柔和节拍融入复古噪点，适合学习、独处与日常记录。','lofi'],
    ['R&B','细腻人声搭配松弛律动，适合情感、时尚与夜景。','rnb'],
    ['拉丁','鲜明节奏与舞蹈律动，适合度假、派对与节庆。','latin'],
    ['摇滚','电吉他与强劲鼓点驱动，适合运动、竞技与热血画面。','rock'],
    ['民谣','原声乐器与叙事歌词传递温度，适合旅行、乡土与成长故事。','folk'],
    ['氛围音乐','缓慢铺展的音色营造空间感，适合冥想、专注与自然空镜。','ambient'],
    ['流行音乐','旋律抓耳、节奏明快，适合短视频、品牌与综艺。','pop'],
    ['爵士','即兴旋律与丰富和声交织，适合酒廊、夜晚与都市情调。','jazz'],
    ['电子舞曲','合成器旋律与有力的节拍，适合舞台和派对。','edm']
];

const waveformCache=new Map(),decodeSlots=[Promise.resolve(),Promise.resolve()];
let nextDecodeSlot=0;

function musicStylePeaks(samples){
    const windowSize=Math.max(1,Math.floor(samples.length/512)),peaks=[];
    for(let start=0;start<samples.length;start+=windowSize){
        let peak=0;
        const end=Math.min(start+windowSize,samples.length);
        for(let i=start;i<end;i++)peak=Math.max(peak,Math.abs(samples[i]));
        peaks.push(Math.round(peak*10000)/10000);
    }
    return Array.from({length:48},(_,index)=>{
        const first=Math.floor(index*peaks.length/48),end=Math.max(first+1,Math.floor((index+1)*peaks.length/48));
        return Math.max(0,...peaks.slice(first,end));
    });
}

function waveform(url,musicStyle){
    const key=musicStyle?'music:'+url:url;
    if(!waveformCache.has(key)){
        const slot=nextDecodeSlot++%decodeSlots.length;
        const peaks=decodeSlots[slot].then(()=>fetch(url)).then(async response=>{
            if(!response.ok)throw Error('试听文件不可用');
            const audio=await new OfflineAudioContext(1,1,musicStyle?8000:11025).decodeAudioData(await response.arrayBuffer());
            const samples=audio.getChannelData(0),values=[];
            if(musicStyle){
                const peaks=musicStylePeaks(samples),max=Math.max(.01,...peaks);
                return peaks.map(v=>v/max);
            }
            for(let bar=0;bar<80;bar++){
                const start=Math.floor(bar*samples.length/80),end=Math.floor((bar+1)*samples.length/80);
                let sum=0;
                for(let i=start;i<end;i++)sum+=samples[i]**2;
                values.push(Math.sqrt(sum/Math.max(1,end-start)));
            }
            const max=Math.max(...values,.001);
            return values.map(v=>v/max);
        }).catch(()=>{waveformCache.delete(key);return [];});
        decodeSlots[slot]=peaks.then(()=>{});waveformCache.set(key,peaks);
    }
    return waveformCache.get(key);
}

export async function drawAudioWaveform(wave,bars,url,element,musicStyle=false){
    const peaks=await waveform(url,musicStyle);
    if(!wave.isConnected || !peaks.length)return;
    const count=musicStyle?peaks.length:Math.min(80,Math.max(12,Math.floor(wave.clientWidth/4)));
    const progress=musicStyle?wave.querySelector('input').valueAsNumber:0;
    for(let i=0;i<count;i++){
        const bar=element('b');
        bar.style.height=Math.max(2,24*peaks[Math.floor(i*peaks.length/count)])+'px';
        if(i/count<progress)bar.classList.add('played');
        bars.append(bar);
    }
}

export function chooseMusicStyle(initial,save,element,button){
    const items=styles.map(([name,description,slug])=>({id:name,name,description,url:'/static/audio/smart-canvas/styles/'+slug+'.mp3'}));
    return chooseAudioPreview(initial,save,element,button,{kind:'style',items});
}

export function chooseAudioPreview(initial,save,element,button,{kind,items}){
    const voice=kind==='voice',noun=voice?'音色':'风格',title=voice?'音色':'音乐风格',limit=voice?1:5;
    const dialog=element('dialog','music-style-dialog'),head=element('header'),controls=element('div','music-style-controls');
    const searchBox=element('label','music-style-search'),search=element('input'),views=element('div','music-style-views');
    const body=element('div','music-style-body'),foot=element('footer'),hint=element('small'),count=element('span');
    const missingVoice=voice&&initial?.some(id=>!items.some(item=>item.id===id));
    const chosen=new Set(missingVoice?[]:initial),sample=element('audio');
    let view='card',tab='library',page=0,focused='',current='',playing=false,failed=false,progress=0,pendingSeek=null,sequence=0,composing=false;
    const glyph=name=>{const i=element('i');i.dataset.lucide=name;return i;};
    const icons=()=>window.lucide?.createIcons({root:dialog});
    function action(label,icon,fn,cls){
        const control=button('',fn,null,cls);control.setAttribute('aria-label',label);control.title=label;
        control.append(glyph(icon));return control;
    }
    dialog.setAttribute('aria-label',title);dialog.dataset.kind=kind;sample.preload='none';
    head.append(element('h2','',title),action('关闭'+title+'选择','x',()=>dialog.close(),'music-style-close'));
    if(voice)search.setAttribute('role','searchbox');
    else search.type='search';
    search.placeholder='搜索';search.setAttribute('aria-label','搜索'+noun);
    searchBox.append(glyph('search'),search);views.setAttribute('role','group');views.setAttribute('aria-label','展示形式');
    for(const [name,label,icon] of [['record','唱片视图','gallery-horizontal-end'],['card','卡片视图','list']]){
        const toggle=action(label,icon,()=>{if(view!==name){view=name;draw();}},'music-view-toggle');
        toggle.dataset.view=name;views.append(toggle);
    }
    const pages=element('nav','music-style-pages');pages.setAttribute('aria-label',noun+'分页');
    const confirm=button('确认',()=>{save([...chosen]);dialog.close();});
    const tabs=element('div','music-style-tabs');
    if(voice){
        tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','音色来源');
        for(const [key,label] of [['library','音色库'],['my','我的音色']]){
            const toggle=button(label,()=>{tab=key;page=0;draw();});toggle.dataset.tab=key;toggle.setAttribute('role','tab');tabs.append(toggle);
        }
        controls.append(tabs);
    }
    controls.append(searchBox,views);foot.append(hint,count,confirm);
    function selection(){
        for(const c of body.querySelectorAll('[data-choice]')){
            const selected=chosen.has(c.dataset.choice);
            c.setAttribute('aria-pressed',String(selected));
            c.setAttribute('aria-disabled',String(!voice && !selected && chosen.size>=limit));
        }
        confirm.disabled=chosen.size>limit||(missingVoice&&!chosen.size);count.textContent='已选 '+chosen.size+' 个';
        hint.textContent=failed?'试听暂不可用，请重试':voice?'请选择一个音色':chosen.size>limit?'最多可选择 5 个风格，请取消多余选择':chosen.size===limit?'最多可选择 5 个风格，取消已选后可再选':'最多可选择 5 个风格';
        if(!voice)hint.append(' · 本地器乐试听样例');
        hint.classList.toggle('music-limit',!failed && !voice && chosen.size>=limit);
    }
    function choose(row){
        if(chosen.has(row.id))chosen.delete(row.id);
        else if(voice){chosen.clear();chosen.add(row.id);}
        else if(chosen.size<limit)chosen.add(row.id);
        if(view==='record'){focused=row.id;draw('choice');}
        else{focused=row.id;selection();}
    }
    function choice(row,cls){
        const b=button('',()=>choose(row),null,cls);b.setAttribute('aria-label','选择 '+row.name);
        b.dataset.choice=row.id;return b;
    }
    function updateMedia(){
        for(const b of body.querySelectorAll('[data-play]')){
            const active=playing && b.dataset.play===current;
            b.dataset.playing=String(active);b.title=(active?'暂停 ':'播放 ')+b.dataset.name;b.setAttribute('aria-label',b.title);
        }
        for(const wave of body.querySelectorAll('.music-style-wave')){
            const p=wave.dataset.slug===current?progress:0,slider=wave.querySelector('input');
            if(slider)slider.value=String(p);
            const bars=wave.firstElementChild.children;
            for(let i=0;i<bars.length;i++)bars[i].classList.toggle('played',i/bars.length<p);
        }
        const disc=body.querySelector('.music-style-disc');
        if(disc)disc.classList.toggle('spinning',playing && focused===current);
        selection();
    }
    function selectSource(row){
        if(current===row.id && !sample.error)return;
        sample.pause();current=row.id;playing=false;progress=0;pendingSeek=null;
        sample.src=row.url;sample.load();
    }
    async function togglePlay(row){
        if(!row?.url)return;
        focused=row.id;failed=false;const token=++sequence;
        if(current===row.id && !sample.paused){sample.pause();playing=false;updateMedia();return;}
        if(!voice){
            for(const media of document.querySelectorAll('video,audio')){
                if(media!==sample && !media.paused && !(media.muted && media.loop) && !media.closest('[data-media-view-switch-exempt]'))media.pause();
            }
        }
        selectSource(row);if(sample.ended)sample.currentTime=0;
        try{await sample.play();if(sequence===token)playing=true;}
        catch{if(sequence===token){failed=true;playing=false;}}
        if(sequence===token)updateMedia();
    }
    function seek(row,fraction){
        if(current!==row.id || sample.error){sequence++;sample.preload='metadata';selectSource(row);}
        focused=row.id;failed=false;pendingSeek=progress=fraction;
        applySeek();updateMedia();
    }
    function applySeek(){
        if(pendingSeek!==null && Number.isFinite(sample.duration) && sample.duration>0){
            sample.currentTime=pendingSeek*sample.duration;pendingSeek=null;
        }
    }
    function player(row){
        const area=element('div','music-style-player'),play=button('',()=>togglePlay(row),null,'music-style-play');
        play.dataset.play=row.id;play.dataset.name=row.name;play.disabled=!row.url;play.append(glyph('play'),glyph('pause'));
        const wave=element('div','music-style-wave'),bars=element('div','music-style-bars'),slider=element('input');
        slider.type='range';slider.min='0';slider.max='1';slider.step='.001';slider.dataset.slug=row.id;
        slider.setAttribute('aria-label',row.name+' 试听进度');slider.oninput=()=>seek(row,Number(slider.value));
        slider.onkeydown=e=>{if(e.key!=='Escape')e.stopPropagation();};
        wave.dataset.slug=row.id;
        wave.append(bars);
        if(!voice){slider.disabled=!row.url;wave.append(slider);}
        area.append(play,wave);
        if(row.url)drawAudioWaveform(wave,bars,row.url,element,!voice);
        return area;
    }
    function avatar(row){
        const cover=element('span','music-style-avatar');cover.setAttribute('aria-hidden','true');
        if(row.avatar){
            const image=element('img');image.alt='';image.loading='lazy';image.draggable=false;image.src=row.avatar;
            image.onerror=()=>image.remove();cover.append(image);
        }
        return cover;
    }
    function card(row){
        const c=element('div','music-style-card'),select=choice(row,'music-style-select');
        const text=element('span','music-style-text'),description=element('small','',row.description || '');
        if(row.description){description.dataset.description=row.description;description.tabIndex=0;}text.append(element('strong','',row.name),description);
        select.append(avatar(row),text,glyph('check'));c.append(select,player(row));return c;
    }
    function record(rows,row,restore,previousScroll){
        const index=rows.indexOf(row),wrap=element('div','music-style-record'),detail=element('div','music-record-detail');
        const disc=element('div','music-style-disc'),name=element('strong','',row.name);
        if(row.description){name.dataset.description=row.description;name.tabIndex=0;}
        disc.append(avatar(row));
        const preview=player(row),label=element('div','music-record-label');label.append(preview.firstElementChild,name);detail.append(disc,label,preview);
        const list=element('div','music-record-list'),nav=element('div','music-record-nav');
        list.setAttribute('aria-label',noun+'名称列表');
        let target;
        for(const item of rows){
            const b=choice(item,'music-record-row');b.append(glyph('check'),avatar(item),element('span','',item.name));
            if(item===row){target=b;b.classList.add('current');}list.append(b);
        }
        for(const [direction,label,icon] of [[-1,'上一个'+noun,'chevron-up'],[1,'下一个'+noun,'chevron-down']]){
            const step=action(label,icon,()=>{focused=rows[index+direction].id;draw(label);},'music-record-step');
            step.disabled=!rows[index+direction];nav.append(step);
        }
        const side=element('div','music-record-side');side.append(list,nav);wrap.append(detail,side);body.append(wrap);
        function curve(){
            const mid=list.scrollTop+list.clientHeight/2;
            for(const rowButton of list.children){
                const offset=Math.min(3,Math.abs((rowButton.offsetTop+rowButton.offsetHeight/2-mid)/52));
                const q=offset**2;
                rowButton.style.paddingLeft=(27-71/15*q+19/24*q*q-7/120*q*q*q)+'px';
            }
            list.style.setProperty('--top-fade',Math.max(0,1-list.scrollTop/52));
            list.style.setProperty('--bottom-fade',Math.max(0,1-(list.scrollHeight-list.clientHeight-list.scrollTop)/52));
        }
        list.addEventListener('scroll',curve,{passive:true});curve();
        if(target){
            const end=Math.max(0,Math.min(list.scrollHeight-list.clientHeight,target.offsetTop-(list.clientHeight-target.offsetHeight)/2));
            if(!restore || matchMedia('(prefers-reduced-motion: reduce)').matches)list.scrollTop=end;
            else{
                list.scrollTop=previousScroll;
                const start=performance.now();
                function advance(now){
                    if(!list.isConnected)return;
                    const fraction=Math.min(1,(now-start)/240);
                    list.scrollTop=previousScroll+(end-previousScroll)*(1-(1-fraction)**3);
                    if(fraction<1)requestAnimationFrame(advance);
                }
                requestAnimationFrame(advance);
            }
        }
        if(restore==='choice')target?.focus({preventScroll:true});
        else if(restore)nav.querySelector('[aria-label="'+restore+'"]:enabled')?.focus({preventScroll:true});
    }
    function filtered(){const q=search.value.trim().toLowerCase();return items.filter(row=>(!voice || (row.tab || 'library')===tab) && [row.name,row.description,row.id].join(' ').toLowerCase().includes(q));}
    function draw(restore){
        hideTip();
        const matches=composing?[]:filtered(),totalPages=Math.ceil(matches.length/12);
        page=Math.min(page,Math.max(0,totalPages-1));
        const rows=matches.slice(page*12,(page+1)*12),row=rows.find(item=>item.id===focused) || rows[0];
        pages.hidden=totalPages<2;pages.replaceChildren();body.classList.toggle('paged',totalPages>1);
        if(totalPages>1){
            for(let i=0;i<totalPages;i++){
                const jump=button(String(i+1),()=>{page=i;draw();pages.querySelector('[aria-current]')?.focus();});
                jump.setAttribute('aria-label','第 '+(i+1)+' 页');if(i===page)jump.setAttribute('aria-current','page');pages.append(jump);
            }
        }
        if(row)focused=row.id;
        for(const b of tabs.children)b.setAttribute('aria-selected',String(b.dataset.tab===tab));
        for(const b of views.children)b.setAttribute('aria-pressed',String(view===b.dataset.view));
        const previousScroll=body.querySelector('.music-record-list')?.scrollTop || 0;
        body.replaceChildren();body.scrollTop=0;
        if(voice)body.setAttribute('aria-busy',String(composing));
        if(composing){
            const status=element('p','music-style-empty','加载中…');
            status.setAttribute('role','status');body.append(status);
        }
        else if(!row)body.append(element('p','music-style-empty',search.value.trim()?'未找到匹配结果':(voice && tab==='my'?'暂无我的音色':'暂无'+noun)));
        else if(view==='record')record(rows,row,restore,previousScroll);
        else{const grid=element('div','music-style-grid');grid.append(...rows.map(card));body.append(grid);}
        updateMedia();icons();
    }
    sample.onended=()=>{playing=false;updateMedia();};sample.onloadedmetadata=applySeek;
    sample.onerror=()=>{if(sample.error){sequence++;sample.pause();playing=false;pendingSeek=null;failed=true;updateMedia();}};
    sample.ontimeupdate=()=>{if(pendingSeek===null && sample.duration>0){progress=sample.currentTime/sample.duration;updateMedia();}};
    dialog.onkeydown=e=>{
        if(e.code!=='Space' || e.repeat || e.target.closest('button,input'))return;
        e.preventDefault();e.stopPropagation();togglePlay(items.find(row=>row.id===(playing?current:focused)));
    };
    search.oninput=()=>{if(!composing){page=0;draw();}};dialog.tabIndex=-1;
    if(voice){
        search.addEventListener('compositionstart',()=>{composing=true;draw();});
        search.addEventListener('compositionend',()=>{composing=false;page=0;draw();});
    }
    const tip=element('div','music-style-tooltip');tip.popover='manual';tip.setAttribute('role','tooltip');
    tip.id='audio-description-'+crypto.randomUUID();
    let hintTarget=null;
    function hideTip(){
        hintTarget?.removeAttribute('aria-describedby');hintTarget=null;
        if(tip.matches(':popover-open'))tip.hidePopover();
    }
    function showTip(e){
        const target=e.target.closest('[data-description]');
        if(!target || target===hintTarget)return;
        hideTip();hintTarget=target;tip.textContent=target.dataset.description;target.setAttribute('aria-describedby',tip.id);
        tip.showPopover();const rect=target.getBoundingClientRect(),width=tip.offsetWidth,height=tip.offsetHeight;
        tip.style.left=Math.max(6,Math.min(innerWidth-width-6,rect.left+(rect.width-width)/2))+'px';
        tip.style.top=(rect.top>height+8?rect.top-height-6:rect.bottom+6)+'px';
    }
    for(const event of ['pointerover','focusin'])body.addEventListener(event,showTip);
    for(const event of ['pointerout','focusout'])body.addEventListener(event,e=>{if(e.target===hintTarget)hideTip();});
    for(const event of ['scroll','pointerdown'])body.addEventListener(event,hideTip,true);
    dialog.append(head,controls,body,pages,foot,sample,tip);document.body.append(dialog);
    dialog.onclose=()=>{sequence++;sample.onended=sample.ontimeupdate=sample.onloadedmetadata=sample.onerror=null;sample.pause();sample.removeAttribute('src');sample.load();dialog.remove();};
    dialog.showModal();draw();search.focus();
    return dialog;
}
