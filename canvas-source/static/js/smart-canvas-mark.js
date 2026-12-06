import './canvas-annotate.js';

const colors=['#ffcc00','#ff7a00','#ff2d55','#ff0000','#8e5cff','#3a86ff','#ffffff'];
const glyph=name=>`<svg width="16" height="16" aria-hidden="true"><use href="/static/images/smart-mark-tools.svg#${name}"/></svg>`;
const divider='<i class="canvas-annotate-divider"></i>';

function toolbar(){
    const tools=[['brush','画笔'],['rect','矩形'],['text','文字']];
    const button=(attribute,label,content)=>`<button type="button" ${attribute} title="${label}" aria-label="${label}">${content}</button>`;
    return [
        button('data-annotate-exit','关闭标注','<i data-lucide="x"></i><span>标注</span>'),divider,
        ...tools.map(([name,label])=>button(`data-annotate-tool="${name}"`,label,glyph(name))),divider,
        `<div class="canvas-annotate-colors">${button('data-annotate-palette aria-expanded="false"','颜色','<i class="canvas-annotate-color-dot"></i>')}
        <div class="canvas-annotate-palette" hidden>${colors.map(color=>button(`data-annotate-color="${color}"`,color,`<i class="canvas-annotate-color-dot" style="background:${color}"></i>`)).join('')}</div></div>`,
        `<label class="smart-mark-width" title="线宽">${glyph('width')}<input aria-label="线宽" type="range" min="1" max="40" step="1" value="4"></label>`,divider,
        button('data-annotate-undo','撤销','<i data-lucide="undo-2"></i>'),button('data-annotate-redo','重做','<i data-lucide="redo-2"></i>'),
        button('data-annotate-save','保存标注','保存'),'<p class="canvas-annotate-error" role="status" hidden></p>'
    ].join('');
}

function frame(source){
    const images=document.querySelectorAll(`.node.selected[data-id="${CSS.escape(source.id)}"] .frame img`);
    return Array.from(images).find(img=>img.getAttribute('src')===source.url);
}
function imageBounds(source){
    const img=frame(source);
    if(!img?.naturalWidth||!img.clientWidth)return null;
    const rect=img.getBoundingClientRect(),zoom=rect.width/img.clientWidth;
    const layoutWidth=Math.min(img.clientWidth,img.clientHeight*img.naturalWidth/img.naturalHeight);
    const layoutHeight=Math.max(1,Math.round(layoutWidth*img.naturalHeight/img.naturalWidth));
    const width=layoutWidth*zoom,height=layoutHeight*zoom;
    const inkScale=(img.naturalWidth/layoutWidth+img.naturalHeight/layoutHeight)/2;
    return {left:rect.left+(rect.width-width)/2,top:rect.top+(rect.height-height)/2,width,height,zoom,inkScale};
}

let editor;
export async function markImage(source,upload,deliver){
    editor??=new globalThis.CanvasAnnotate.Editor({
        smartCanvas:true,toolbar,getRect:imageBounds,
        isCurrent:src=>frame(src)?.getAttribute('src')===src.url,
        opened(){window.lucide?.createIcons({root:editor.panel});},
        closed:src=>src.finished(),
        error:message=>{throw Error(message);},
        upload:(blob,name)=>editor.active.source.upload(blob,name),
        save:(src,file,width,height)=>src.deliver([{url:file.url,width,height,title:'标注'}]),
        positionToolbar(panel,rect){
            const zoom=Math.min(rect.zoom,(window.innerWidth-16)/panel.offsetWidth),w=panel.offsetWidth*zoom,h=panel.offsetHeight*zoom;
            panel.style.transform=`scale(${zoom})`;
            panel.style.left=Math.max(8,Math.min(rect.left+(rect.width-w)/2,window.innerWidth-w-8))+'px';
            panel.style.top=Math.max(8,rect.top-h-8*zoom)+'px';
            const palette=panel.querySelector('.canvas-annotate-palette');
            if(!palette.hidden)palette.classList.toggle('below',panel.getBoundingClientRect().top<palette.offsetHeight*zoom+8);
        }
    });
    let finished;
    const closed=new Promise(resolve=>{finished=resolve;});
    const src={id:source.id,key:source.id,name:source.title,url:source.url,upload,deliver,finished};
    await editor.open(src);
    if(editor.active?.source===src)await closed;
}
