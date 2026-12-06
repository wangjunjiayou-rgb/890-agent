const titles={grid:'宫格切分',crop:'裁剪'};
const ratios=['自由','原图比例','1:1','4:3','3:4','16:9','9:16'];

function el(tag,text,className){
    const item=document.createElement(tag);
    if(text)item.textContent=text;
    if(className)item.className=className;
    return item;
}
function canvas(width,height){
    const image=document.createElement('canvas');
    image.width=width;image.height=height;return image;
}
function evenly(count){
    return Array.from({length:count+1},(_,i)=>i/count);
}
export function customGridChoice(select){
    const wrap=el('div'),trigger=el('button','自定义'),popup=el('div','','pixel-custom-popup');
    const title=el('div','自定义宫格'),dimensions=el('span'),cells=el('div','','pixel-custom-cells');
    trigger.type='button';trigger.setAttribute('aria-haspopup','true');trigger.setAttribute('aria-expanded','false');
    popup.hidden=true;popup.setAttribute('role','group');popup.setAttribute('aria-label','自定义宫格');title.append(dimensions);popup.append(title,cells);wrap.append(trigger,popup);
    let timer;
    function highlight(rows,cols){dimensions.textContent=rows?cols+'×'+rows:'';for(const cell of cells.children)cell.classList.toggle('highlight',cell.dataset.row<=rows && cell.dataset.col<=cols);}
    function close(){clearTimeout(timer);trigger.setAttribute('aria-expanded','false');popup.hidden=true;highlight(0,0);}
    function open(){clearTimeout(timer);popup.hidden=false;trigger.setAttribute('aria-expanded','true');
        const rect=trigger.getBoundingClientRect();
        popup.style.left=(rect.right+popup.offsetWidth+8<=innerWidth?rect.right+4:Math.max(4,rect.left-popup.offsetWidth-4))+'px';
        popup.style.top=Math.max(4,Math.min(rect.top,innerHeight-popup.offsetHeight-8))+'px';
    }
    for(let row=1;row<=5;row++)for(let col=1;col<=5;col++){
        const cell=el('button');cell.type='button';cell.setAttribute('aria-label',row+' 行 '+col+' 列');cell.dataset.row=row;cell.dataset.col=col;
        cell.onpointerenter=cell.onfocus=()=>highlight(row,col);
        cell.onclick=e=>{e.stopPropagation();close();select({rows:row,cols:col});};cells.append(cell);
    }
    trigger.onpointerenter=trigger.onclick=open;trigger.onkeydown=e=>{if(e.key==='ArrowRight'){e.preventDefault();open();cells.firstChild.focus();}};
    wrap.onpointerleave=()=>{timer=setTimeout(close,120);};popup.onpointerenter=()=>clearTimeout(timer);
    cells.onpointerleave=()=>highlight(0,0);
    wrap.onkeydown=e=>{if(e.key==='Escape' && !popup.hidden){e.stopPropagation();close();trigger.focus();}};
    return wrap;
}
export async function editPixels(source,mode,size,upload,deliver,nodeContentWidth,host){
    if(mode==='mark'){const {markImage}=await import('./smart-canvas-mark.js');return markImage(source,upload,deliver);}
    const image=new Image();image.src=source.url;await image.decode();
    const w=image.naturalWidth,h=image.naturalHeight;
    if(w*h>25000000)throw Error('请选择不超过 2500 万像素的图片');
    const grid=mode==='grid',keys=new AbortController();
    if(!host.article())return;
    const dialog=el('section','','node-grid-editor'+(grid?'':' node-image-crop')),stage=el('div','','pixel-stage');
    dialog.setAttribute('aria-label',titles[mode]);
    const options=el('div','','pixel-options'),footer=el('div','','pixel-footer'),status=el('output'),preview=canvas(1,1);
    preview.setAttribute('aria-label',titles[mode]+'预览');
    function button(parent,label,act){
        const item=el('button',label);item.type='button';item.onclick=act;parent.append(item);return item;
    }
    function field(label,control){
        const wrap=el('label',label);wrap.append(control);options.append(wrap);return control;
    }
    function number(label,min,max,value,onInput){
        const input=el('input');input.type='number';input.min=min;input.max=max;input.value=value;
        input.oninput=()=>{if(input.value && input.validity.valid){onInput(input.valueAsNumber);draw();}};return field(label,input);
    }
    // The crop tool's display frame has an integer height. Round source coordinates only at export.
    let cropW=Math.max(1,nodeContentWidth || 400),cropH=Math.max(1,Math.round(cropW*h/w));
    let busy=false,drag=null,ratio='原图比例',crop=[0,0,cropW,cropH],ratioButton,ratioMenu,returnFocus=false,closeEditor;
    const done=new Promise(resolve=>{closeEditor=resolve;});
    let rows=Math.min(size?.rows||size||2,h),cols=Math.min(size?.cols||size||2,w),xs,ys,selected,resetButton,storyboard;
    let hovered=-1,shiftHeld=false,shiftAnchor=-1;
    function equalize(){xs=evenly(cols);ys=evenly(rows);}
    function resetGrid(){
        equalize();
        shiftAnchor=hovered=-1;
        selected=new Set(Array.from({length:rows*cols},(_,i)=>i));
    }
    resetGrid();
    const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
    function cropRatio(){if(ratio==='原图比例')return w/h;if(ratio==='自由')return 0;const [a,b]=ratio.split(':').map(Number);return a/b;}
    function resetCrop(){
        const ar=cropRatio(),cw=ar?Math.min(cropW,cropH*ar):cropW,ch=ar?cw/ar:cropH;
        crop=[(cropW-cw)/2,(cropH-ch)/2,cw,ch];
    }
    function cropPixels(){
        return crop.map((v,i)=>Math.round(i%2?v/cropH*h:v/cropW*w));
    }
    function cropHandle(x,y){
        const [l,t,cw,ch]=crop,r=l+cw,b=t+ch;
        for(const [side,cx,cy,sx,sy] of [['nw',l-1.5,t-1.5,1,1],['ne',r+1.5,t-1.5,-1,1],['sw',l-1.5,b+1.5,1,-1],['se',r+1.5,b+1.5,-1,-1]]){
            const dx=(x-cx)*sx,dy=(y-cy)*sy;
            if(dx>=0 && dx<=18 && Math.abs(dy)<=6 || dy>=0 && dy<=18 && Math.abs(dx)<=6)return side;
        }
        if(x>=l && x<=r){if(Math.abs(y-t)<=8)return 'n';if(Math.abs(y-b)<=8)return 's';}
        if(y>=t && y<=b){if(Math.abs(x-l)<=8)return 'w';if(Math.abs(x-r)<=8)return 'e';}
        return x>=l && x<=r && y>=t && y<=b?'move':'';
    }
    function cropCursor(x,y){
        const handle=cropHandle(x,y);
        preview.style.cursor=({n:'ns-resize',s:'ns-resize',e:'ew-resize',w:'ew-resize',nw:'nwse-resize',se:'nwse-resize',ne:'nesw-resize',sw:'nesw-resize',move:'move'})[handle] || 'default';
    }
    function dragCrop(x,y){
        const [l,t,cw,ch]=drag.old,[sx,sy]=drag.start,dx=x-sx,dy=y-sy,handle=drag.handle;
        if(handle==='move'){crop=[clamp(l+dx,0,cropW-cw),clamp(t+dy,0,cropH-ch),cw,ch];return;}
        const west=handle.includes('w'),north=handle.includes('n');
        const maxW=west?l+cw:cropW-l,maxH=north?t+ch:cropH-t;
        const minW=Math.min(32,maxW),minH=Math.min(32,maxH);
        const ar=cropRatio();
        if(!ar || handle.length===1){
            const x1=west?l+dx:l,x2=handle.includes('e')?l+cw+dx:l+cw;
            const y1=north?t+dy:t,y2=handle.includes('s')?t+ch+dy:t+ch;
            const rw=clamp(Math.abs(x2-x1),Math.min(32,cropW),cropW),rh=clamp(Math.abs(y2-y1),Math.min(32,cropH),cropH);
            crop=[clamp(Math.min(x1,x2),0,cropW-rw),clamp(Math.min(y1,y2),0,cropH-rh),rw,rh];return;
        }
        const limit=Math.min(maxW,maxH*ar);
        const rw=clamp(cw+(west?-dx:dx),Math.min(limit,Math.max(minW,minH*ar)),limit),rh=rw/ar;
        crop=[west?l+cw-rw:l,north?t+ch-rh:t,rw,rh];
    }
    function cellAt(x,y){
        const col=xs.findIndex(v=>v>x)-1,row=ys.findIndex(v=>v>y)-1;
        return col<0 || row<0?-1:row*cols+col;
    }
    function cellRange(start,end){
        const cells=[];
        if(start<0 || end<0)return cells;
        const r=Math.floor(start/cols),s=Math.floor(end/cols),c=start%cols,d=end%cols;
        for(let y=Math.min(r,s);y<=Math.max(r,s);y++)for(let x=Math.min(c,d);x<=Math.max(c,d);x++)cells.push(y*cols+x);
        return cells;
    }
    function paintGrid(ctx,px){
        const range=new Set(shiftHeld?cellRange(shiftAnchor,hovered):[]);
        function round(x,y,width,height,radius){ctx.beginPath();ctx.roundRect(x,y,width,height,radius*px);}
        for(let r=0;r<rows;r++)for(let c=0;c<cols;c++){
            const i=r*cols+c,x=w*xs[c],y=h*ys[r],cw=w*xs[c+1]-x,ch=h*ys[r+1]-y;
            const active=selected.has(i),over=i===hovered;
            ctx.save();
            round(x,y,cw,ch,8);ctx.clip();
            if(range.has(i)){ctx.fillStyle='#00d6ec33';ctx.fillRect(x,y,cw,ch);}
            if(active){
                ctx.fillStyle=over?'rgb(0 0 0 / 60%)':'rgb(0 0 0 / 50%)';ctx.fillRect(x,y,cw,ch);
                ctx.strokeStyle='white';ctx.lineWidth=6*px;round(x,y,cw,ch,8);ctx.stroke();
            }
            const bx=x+6.5*px,by=y+6.5*px;
            ctx.fillStyle=active?'white':'black';round(bx,by,18*px,18*px,6);ctx.fill();
            ctx.lineWidth=px;ctx.strokeStyle='white';ctx.stroke();
            if(active){
                ctx.strokeStyle='black';ctx.lineWidth=1.6*px;ctx.beginPath();ctx.moveTo(bx+4*px,by+9*px);ctx.lineTo(bx+8*px,by+13*px);ctx.lineTo(bx+14*px,by+5*px);ctx.stroke();
            }
            if(over && !shiftHeld && !drag){
                const text=active?'取消选中':'选择';ctx.font=(11*px)+'px sans-serif';const tw=ctx.measureText(text).width+16*px;
                ctx.fillStyle='#000b';round(x+(cw-tw)/2,y+(ch-24*px)/2,tw,24*px,6);ctx.fill();
                ctx.fillStyle='white';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(text,x+cw/2,y+ch/2);
            }
            ctx.restore();
        }
        ctx.fillStyle='#282828';
        for(const x of xs.slice(1,-1))ctx.fillRect(w*x-1.5*px,0,3*px,h);
        for(const y of ys.slice(1,-1))ctx.fillRect(0,h*y-1.5*px,w,3*px);
    }
    function paintCrop(){
        const dpr=window.devicePixelRatio || 1;
        preview.width=Math.round((cropW+8)*dpr);preview.height=Math.round((cropH+8)*dpr);
        const ctx=preview.getContext('2d');
        ctx.scale(preview.width/(cropW+8),preview.height/(cropH+8));ctx.translate(4,4);
        ctx.drawImage(image,0,0,cropW,cropH);
        const [x,y,cw,ch]=crop;
        ctx.fillStyle='rgb(0 0 0 / 35%)';ctx.beginPath();ctx.rect(0,0,cropW,cropH);ctx.rect(x,y,cw,ch);ctx.fill('evenodd');
        ctx.strokeStyle='rgb(255 255 255 / 95%)';ctx.lineWidth=1.5;ctx.strokeRect(x,y,cw,ch);
        ctx.strokeStyle='rgb(255 255 255 / 55%)';ctx.lineWidth=1;ctx.beginPath();
        for(const f of [1/3,2/3]){ctx.moveTo(x+cw*f,y);ctx.lineTo(x+cw*f,y+ch);ctx.moveTo(x,y+ch*f);ctx.lineTo(x+cw,y+ch*f);}ctx.stroke();
        const arm=Math.max(6,Math.min(18,cw/2-2,ch/2-2)),left=x-1.5,right=x+cw+1.5,top=y-1.5,bottom=y+ch+1.5;
        const mx=x+cw/2,my=y+ch/2,hw=clamp(cw-2*arm-4,12,32)/2,hh=clamp(ch-2*arm-4,12,32)/2;
        ctx.strokeStyle='white';ctx.lineWidth=3;ctx.lineCap='square';ctx.beginPath();
        for(const [cx,cy,fx,fy] of [[left,top,1,1],[right,top,-1,1],[left,bottom,1,-1],[right,bottom,-1,-1]]){
            ctx.moveTo(cx+fx*arm,cy);ctx.lineTo(cx,cy);ctx.lineTo(cx,cy+fy*arm);
        }
        for(const cy of [top,bottom]){ctx.moveTo(mx-hw,cy);ctx.lineTo(mx+hw,cy);}
        for(const cx of [left,right]){ctx.moveTo(cx,my-hh);ctx.lineTo(cx,my+hh);}ctx.stroke();
    }
    function draw(){
        if(mode==='grid'){
            const scale=Math.min(1,1152/w,760/h);
            preview.width=Math.max(1,Math.round(w*scale));preview.height=Math.max(1,Math.round(h*scale));
            const ctx=preview.getContext('2d');ctx.scale(preview.width/w,preview.height/h);ctx.drawImage(image,0,0);
            paintGrid(ctx,w/Math.max(1,preview.clientWidth || preview.width));
            status.textContent=selected.size?'已选择 '+selected.size+' 项':'点击选择切分宫格';
            save.disabled=storyboard.disabled=!selected.size || busy;
            resetButton.hidden=!xs.some((v,i)=>Math.abs(v-i/cols)>=1e-6) && !ys.some((v,i)=>Math.abs(v-i/rows)>=1e-6);
        }
        if(!grid){
            paintCrop();
            const [,,cw,ch]=cropPixels();
            status.removeAttribute('data-error');status.textContent=cw+' × '+ch;
            save.disabled=busy||!cw||!ch;
        }
    }
    const close=button(footer,grid?'×　宫格切分':'×',()=>{if(!busy){returnFocus=true;closeEditor();}});
    close.setAttribute('aria-label',grid?'退出宫格切分':'关闭');close.title=close.getAttribute('aria-label');stage.append(preview);footer.append(status);
    if(mode==='grid'){
        const rowInput=number('行数',1,Math.min(100,h),rows,v=>{if(v*cols<=100){rows=v;resetGrid();}else rowInput.value=rows;});
        const colInput=number('列数',1,Math.min(100,w),cols,v=>{if(v*rows<=100){cols=v;resetGrid();}else colInput.value=cols;});
        options.hidden=Boolean(size);footer.classList.add('pixel-grid-actions');
        const key=e=>{
            if(e.type!=='blur' && e.key!=='Shift')return;
            shiftHeld=e.type==='keydown';if(!shiftHeld)shiftAnchor=-1;draw();
        };
        for(const event of ['keydown','keyup','blur'])window.addEventListener(event,key,{signal:keys.signal});
        stage.classList.add('pixel-grid-stage');
        resetButton=button(stage,'重置均分',()=>{if(!busy){equalize();draw();}});resetButton.className='pixel-grid-reset';
        preview.setAttribute('aria-description','点击切换选中，拖动或按 Shift 选择矩形范围，拖动分割线调整切片边界');
    }else{
        options.hidden=true;footer.classList.add('pixel-crop-actions');status.className='sr-only';
        const picker=el('div','','pixel-crop-picker');footer.append(picker);
        ratioButton=button(picker,ratio,()=>setRatioMenu(ratioMenu.hidden));ratioButton.setAttribute('aria-haspopup','menu');
        ratioMenu=el('div','','pixel-crop-menu');ratioMenu.setAttribute('role','menu');ratioMenu.setAttribute('aria-label','裁剪比例');picker.append(ratioMenu);
        for(const value of ratios){
            const item=button(ratioMenu,value,()=>{setCropRatio(value);if(value!=='自由')resetCrop();setRatioMenu(false);draw();ratioButton.focus({preventScroll:true});});
            item.setAttribute('role','menuitemradio');item.dataset.ratio=value;
        }
        setCropRatio(ratio);setRatioMenu(false);
        resetCrop();
        document.addEventListener('pointerdown',event=>{if(!picker.contains(event.target))setRatioMenu(false);},{capture:true,signal:keys.signal});
    }
    function setCropRatio(value){
        ratio=value;ratioButton.textContent=value;ratioButton.dataset.ratio=value;ratioButton.setAttribute('aria-label','裁剪比例 '+value);
        for(const item of ratioMenu.children)item.setAttribute('aria-checked',String(item.dataset.ratio===value));
    }
    function setRatioMenu(open){
        ratioMenu.hidden=!open;ratioButton.setAttribute('aria-expanded',String(open));
        if(open)ratioMenu.classList.toggle('below',ratioButton.getBoundingClientRect().top<ratioMenu.getBoundingClientRect().height+6);
    }
    function point(e){
        const r=preview.getBoundingClientRect(),x=(e.clientX-r.left)/r.width,y=(e.clientY-r.top)/r.height;
        return grid?[clamp(x,0,1),clamp(y,0,1)]:[(e.clientX-r.left)*((cropW+8)/r.width)-4,(e.clientY-r.top)*((cropH+8)/r.height)-4];
    }
    function gridLine(x,y){
        const width=preview.clientWidth,height=preview.clientHeight;
        const nearest=(lines,value,span)=>lines.findLastIndex((line,i)=>i>0 && i<lines.length-1 && value*span>=line*span-6 && value*span<line*span+6);
        const col=y*height>=1 && (1-y)*height>=1?nearest(xs,x,width):-1;
        const row=x*width>=1 && (1-x)*width>=1?nearest(ys,y,height):-1;
        if(col>0)return {type:'col',index:col};if(row>0)return {type:'row',index:row};return null;
    }
    preview.onpointerdown=e=>{
        if(busy || e.button!==0 || drag || host.panning())return;
        const p=point(e),[x,y]=p;
        drag={id:e.pointerId,start:p};
        if(grid){
            drag.line=gridLine(x,y);
            if(drag.line)preview.setPointerCapture(e.pointerId);
            else{drag.cell=cellAt(x,y);drag.shift=e.shiftKey;drag.base=new Set(selected);draw();}
            return;
        }
        if(mode==='crop'){
            drag.handle=cropHandle(x,y);if(!drag.handle){drag=null;return;}
            preview.setPointerCapture(e.pointerId);drag.old=crop;
        }
    };
    preview.onpointermove=e=>{
        const p=point(e),[x,y]=p;
        if(!drag){
            if(grid){const l=gridLine(x,y),cell=l?-1:cellAt(x,y);preview.style.cursor=l?(l.type==='col'?'col-resize':'row-resize'):'pointer';
                if(hovered!==cell){hovered=cell;draw();}}
            if(!grid)cropCursor(x,y);
            return;
        }
        if(drag.id!==e.pointerId)return;
        if(mode==='grid' && drag.line){
            const col=drag.line.type==='col',lines=col?xs:ys,i=drag.line.index;
            const bounds=preview.getBoundingClientRect(),span=col?bounds.width:bounds.height;
            if(span<=0)return;
            const gap=Math.min(10/span,(lines[i+1]-lines[i-1])/2);
            lines[i]=clamp(col?x:y,lines[i-1]+gap,lines[i+1]-gap);
        }else if(grid){
            const cell=cellAt(x,y);if(cell===hovered)return;
            hovered=cell;
            if(!drag.shift && cell>=0 && drag.cell>=0 && cell!==drag.cell)drag.ranged=true;
            if(drag.ranged && cell>=0)selected=new Set([...drag.base,...cellRange(drag.cell,cell)]);
        }else if(mode==='crop'){
            dragCrop(x,y);
        }
        draw();
    };
    preview.onpointerup=e=>{
        if(!drag || drag.id!==e.pointerId)return;
        if(!grid){
            if(drag.handle.length===1)setCropRatio('自由');
            cropCursor(...point(e));
        }
        if(mode==='grid' && !drag.line){
            const cell=cellAt(...point(e));
            if(!drag.ranged && cell>=0 && cell===drag.cell){
                if(drag.shift){
                    if(shiftAnchor<0){shiftAnchor=cell;selected.add(cell);}
                    else{for(const i of cellRange(shiftAnchor,cell))selected.add(i);shiftAnchor=-1;}
                }else if(selected.has(cell))selected.delete(cell);else selected.add(cell);
            }
        }
        drag=null;draw();
    };
    preview.onlostpointercapture=e=>{if(drag?.id===e.pointerId){drag=null;draw();}};
    preview.onpointercancel=grid?preview.onlostpointercapture:preview.onpointerup;
    preview.onpointerleave=()=>{
        if(grid){hovered=-1;if(drag && !drag.line)drag=null;draw();}
        else if(!drag)preview.style.cursor='default';
    };
    async function storeCanvas(out,title){
        const blob=await new Promise(resolve=>out.toBlob(resolve,'image/png'));
        if(!blob)throw Error('无法保存图片');
        const {url}=await upload(blob,title+'.png');return {url,width:out.width,height:out.height,title};
    }
    async function submit(gridAction){
        if(busy || (grid && !selected.size))return;
        busy=true;close.disabled=true;options.inert=true;
        if(!grid){ratioButton.disabled=true;setRatioMenu(false);status.removeAttribute('data-error');save.textContent='保存中';}
        draw();
        try{
            const outputs=[];
            if(mode==='grid'){
                for(let i=0;i<cols*rows;i++)if(selected.has(i)){
                    const col=i%cols,row=Math.floor(i/cols),x=Math.round(xs[col]*w),y=Math.round(ys[row]*h);
                    const out=canvas(Math.max(1,Math.round(xs[col+1]*w)-x),Math.max(1,Math.round(ys[row+1]*h)-y));
                    out.getContext('2d').drawImage(image,-x,-y);
                    outputs.push({...await storeCanvas(out,'切片 '+(row+1)+'-'+(col+1)),row,col});
                }
            }else if(mode==='crop'){
                const [x,y,cw,ch]=cropPixels(),out=canvas(cw,ch);out.getContext('2d').drawImage(image,x,y,cw,ch,0,0,cw,ch);outputs.push(await storeCanvas(out,'裁剪'));
            }
            await deliver(outputs,grid?{gridAction,rows,cols,adjusted:!resetButton.hidden}:undefined);closeEditor();
        }catch(error){status.textContent=error.message;status.dataset.error='';}finally{
            busy=false;save.disabled=close.disabled=options.inert=false;
            if(grid)storyboard.disabled=false;
            else{ratioButton.disabled=false;save.textContent='确认';}
        }
    }
    if(grid){
        storyboard=button(footer,'创建分镜组',()=>submit('storyboard'));storyboard.title='对选中宫格创建分镜组';
    }
    const save=button(footer,grid?'发送到画布':'确认',()=>submit('canvas'));
    if(grid)save.title='将选中宫格作为普通图片组发送到画布';
    else save.setAttribute('aria-label','确认裁剪');
    dialog.append(stage,options,footer);
    dialog.oncontextmenu=event=>{event.preventDefault();event.stopPropagation();};
    let article,lastScale=0;
    dialog.setAttribute('role','region');
    const closeIfIdle=()=>{if(busy)return false;closeEditor();return true;};
    function sizeCrop(){
        const bounds=stage.getBoundingClientRect(),width=Math.max(1,bounds.width),height=Math.max(1,Math.round(width*h/w));
        if(Math.abs(width-cropW)>.01 || height!==cropH){
            crop=crop.map((v,i)=>i%2?v*height/cropH:v*width/cropW);
            cropW=width;cropH=height;
        }
        dialog.style.height=height*parseFloat(dialog.style.width)/width+'px';
        const pad=4*stage.clientWidth/width;preview.style.setProperty('--crop-pad',pad+'px');
    }
    const session={
        mount(){
            const next=host.article(),frame=next?.querySelector(':scope > .frame');
            if(!frame){if(!busy)closeEditor();return;}
            if(next!==article){
                article?.classList.remove('editing-grid');article=next;article.classList.add('editing-grid');article.append(dialog);
            }
            const width=grid?Math.min(frame.clientWidth,frame.clientHeight*w/h):frame.clientWidth;
            dialog.style.width=width+'px';dialog.style.height=width*h/w+'px';
            dialog.style.left=frame.offsetLeft+frame.offsetWidth/2+'px';dialog.style.top=frame.offsetTop+frame.offsetHeight/2+'px';
            if(!grid)sizeCrop();
            draw();
        },
        viewport(scale){if(scale!==lastScale && dialog.isConnected){lastScale=scale;if(!grid)sizeCrop();draw();}},
        close:closeIfIdle
    };
    window.addEventListener('keydown',event=>{
        if(event.key!=='Escape')return;
        event.preventDefault();event.stopImmediatePropagation();
        if(!grid && !ratioMenu.hidden){setRatioMenu(false);ratioButton.focus({preventScroll:true});return;}
        if(!busy){returnFocus=true;closeIfIdle();}
    },{capture:true,signal:keys.signal});
    try{if(!host.open(session))return;session.mount();close.focus({preventScroll:true});await done;}
    finally{keys.abort();article?.classList.remove('editing-grid');dialog.remove();host.closed(session,returnFocus);}
}
