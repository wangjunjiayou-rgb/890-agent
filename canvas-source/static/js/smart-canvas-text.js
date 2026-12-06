import {Marked} from '../vendor/notebook/marked/18.1.0/lib/marked.esm.js';
import purify from '../vendor/notebook/dompurify/3.4.16/dist/purify.es.mjs';

const formats=['bold','italic'];
const tableClick=new WeakMap(),tableReaders=new WeakMap();
export const textBackgrounds=['','#F53F3F','#FF981E','#FFC600','#1ED869','#00DBCD','#00B0FF','#904BFF','#E500FF','#696969'];
export const paragraphTypes={paragraph:'正文',heading1:'标题',heading2:'小标题',heading3:'副标题',orderedList:'有序列表',bulletList:'无序列表'};

function escapeText(text){
    return text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
}
const markdown=new Marked({
    // Text nodes link explicit Markdown links; a bare URL remains part of the paragraph.
    tokenizer:{url(){return undefined;}},
    renderer:{
        html({raw}){return escapeText(raw);},
        image(){return '';},
        link(token){return purify.isValidAttribute('a','href',token.href)?false:escapeText(token.raw);}
    }
});

export function textPresetContent(text){
    const inline=tokens=>tokens.map(t=>t.type==='br'?'\n':t.tokens?inline(t.tokens):t.text || '').join('');
    const lines=[];
    function blocks(tokens,depth=0,prefix=''){
        for(const t of tokens){
            if(t.type==='list'){
                t.items.forEach((item,i)=>blocks(item.tokens,depth+1,'  '.repeat(depth)+(t.ordered?(Number(t.start)+i)+'. ':'- ')));
            }else if(t.type==='blockquote')blocks(t.tokens,depth,prefix);
            else if(t.type==='table')for(const cell of [t.header,...t.rows].flat())lines.push(inline(cell.tokens));
            else if(t.type!=='space' && t.type!=='hr'){
                lines.push(prefix+(t.tokens?inline(t.tokens):t.text || ''));prefix='';
            }
        }
    }
    blocks(markdown.lexer((text || '').replace(/\r\n?/g,'\n')));
    return lines.join('\n').replace(/\n{3,}/g,'\n\n').trim();
}

function paintMarkdown(text,body){
    const tokens=markdown.lexer(text);
    if(tokens.every(t=>t.type==='space'||t.type==='paragraph'&&t.tokens.every(i=>i.type==='text'||i.type==='html')))return false;
    const content=purify.sanitize(markdown.parser(tokens),{RETURN_DOM_FRAGMENT:true,
        ALLOWED_TAGS:['p','br','h1','h2','h3','h4','h5','h6','blockquote','ul','ol','li','strong','em','del','hr','a','code','pre','table','thead','tbody','tr','th','td'],
        ALLOWED_ATTR:['href','title','start','class']});
    for(const link of content.querySelectorAll('a[href]')){
        link.target='_blank';link.rel='noopener noreferrer nofollow';
        link.addEventListener('pointerdown',event=>event.stopPropagation());
    }
    for(const table of content.querySelectorAll('table')){
        const wrap=document.createElement('div');wrap.className='text-table-wrapper';table.replaceWith(wrap);wrap.append(table);
    }
    // The fenced-code renderer appends one formatting newline after the source.
    for(const code of content.querySelectorAll('pre>code'))code.textContent=code.textContent.replace(/\n$/,'');
    body.classList.add('text-markdown');body.append(content);return true;
}

// Chromium formats across a Unicode line separator, while LF and BR split formatBlock at the caret.
const softBreak='\u2028';
function paragraphText(node){
    const text=node.prompt || '';
    if(!node.textSoftBreaks?.length)return text;
    const soft=new Set(node.textSoftBreaks);
    return text.replace(/\n/g,(value,index)=>soft.has(index)?softBreak:value);
}

export function paintText(node,body){
    body.replaceChildren();body.classList.remove('text-markdown');body.onpointerdown=null;
    const text=paragraphText(node),marks=node.textFormat || [];
    body.style.fontWeight=node.bold?'bold':'';
    body.style.fontStyle=node.italic?'italic':'';
    if(node.type==='text' && !marks.length && !node.textBlocks?.length && text && paintMarkdown(node.prompt,body)){
        body.onpointerdown=event=>{
            const cell=event.target.closest('td,th');
            if(!cell){tableClick.delete(node);return;}
            // The canvas replaces the reading DOM when a double click enters the writer.
            const range=document.caretRangeFromPoint?.(event.clientX,event.clientY);
            let offset=0;
            if(range && cell.contains(range.startContainer)){range.setStart(cell,0);offset=range.toString().length;}
            tableClick.set(node,{table:[...body.querySelectorAll('table')].indexOf(cell.closest('table')),
                row:cell.parentElement.rowIndex,col:cell.cellIndex,offset,scrollTop:body.scrollTop});
        };
        return;
    }
    if(!marks.length && !node.textBlocks?.length && !text.split('\n').includes('---')){body.textContent=text;return;}
    let offset=0,ordered=0;
    for(const [line,value] of text.split('\n').entries()){
        const block=document.createElement('div'),type=node.textBlocks?.[line] || 'paragraph';
        block.className='text-paragraph '+(Object.hasOwn(paragraphTypes,type)?type:'paragraph');
        ordered=type==='orderedList'?ordered+1:0;
        if(ordered)block.dataset.number=String(ordered);
        if(value==='---')block.append(document.createElement('hr'));
        else{
            const end=offset+value.length,points=[...new Set([offset,end,...marks.flatMap(r=>[r.start,r.end]).filter(p=>p>offset && p<end)])].sort((a,b)=>a-b);
            for(let i=0;i+1<points.length;i++){
                const at=points[i],span=document.createElement('span');
                const [bold,italic]=formats.map(key=>Boolean(node[key])!==marks.some(r=>r.key===key && at>=r.start && at<r.end));
                span.style.fontWeight=bold?'bold':type.startsWith('heading')?'inherit':'normal';span.style.fontStyle=italic?'italic':'normal';
                span.textContent=text.slice(at,points[i+1]);block.append(span);
            }
            if(!value)block.append(document.createElement('br'));
        }
        body.append(block);offset+=value.length+1;
    }
}

const blockTags={P:'paragraph',DIV:'paragraph',H1:'heading1',H2:'heading2',H3:'heading3',LI:'bulletList'};

// Convert editable or pasted markup to the same plain text, paragraph and mark records as older canvases.
export function readRichText(root){
    if(tableReaders.has(root))return {prompt:tableReaders.get(root)(),textSoftBreaks:undefined};
    const lines=[];let line;
    function ensure(type){if(!line){line={type,runs:[]};lines.push(line);}return line;}
    function walk(el,bold=false,italic=false,type='paragraph'){
        if(el.nodeType===3){
            if(!el.data.trim() && /[\r\n]/.test(el.data) && (blockTags[el.previousElementSibling?.tagName] || blockTags[el.nextElementSibling?.tagName] || !el.parentElement))return;
            if(el.data)ensure(type).runs.push({text:el.data.replace(/\r\n?|\n/g,softBreak),bold,italic});
            return;
        }
        const tag=el.nodeName;
        if(['SCRIPT','STYLE','TEMPLATE','IFRAME','OBJECT','IMG','VIDEO','AUDIO','INPUT'].includes(tag))return;
        if(tag==='HR'){line=null;ensure('paragraph').runs.push({text:'---'});line=null;return;}
        if(tag==='BR'){
            ensure(type);
            if(el.nextSibling)line.runs.push({text:softBreak,bold,italic});
            return;
        }
        let block=blockTags[tag];
        if(tag==='LI')block=el.parentElement?.tagName==='OL'?'orderedList':'bulletList';
        if((tag==='P'||tag==='DIV') && el.parentElement?.tagName==='LI')block=type;
        if(block)line=null;
        const weight=el.style?.fontWeight,slant=el.style?.fontStyle;
        const strong=weight?weight==='bold'||Number(weight)>=600:bold||tag==='B'||tag==='STRONG';
        const em=slant?['italic','oblique'].includes(slant):italic||tag==='I'||tag==='EM';
        const before=lines.length;
        for(const child of el.childNodes)walk(child,strong,em,block||type);
        if(block){if(before===lines.length)ensure(block);line=null;}
    }
    for(const child of root.childNodes)walk(child);
    let offset=0;const textFormat=[],lastMarks={},blocks=lines.map(row=>row.type),softBreaks=[];
    const prompt=lines.map(row=>{const value=row.runs.map(run=>{
        for(const key of formats){
            if(!run[key])continue;
            if(lastMarks[key]?.end===offset)lastMarks[key].end+=run.text.length;
            else{textFormat.push(lastMarks[key]={key,start:offset,end:offset+run.text.length});}
        }
        const text=run.text.replaceAll(softBreak,(_,index)=>{softBreaks.push(offset+index);return '\n';});
        offset+=text.length;return text;
    }).join('');offset++;return value;}).join('\n');
    return {prompt,bold:false,italic:false,textFormat,textBlocks:blocks.some(type=>type!=='paragraph')?blocks:[],textSoftBreaks:softBreaks.length?softBreaks:undefined};
}

// Offsets into the original row keep its indentation, alignment and optional outer pipes intact.
function rowSlots(line){
    const slots=[];
    let start=0;
    for(const match of line.matchAll(/\\[\s\S]|\|/g)){
        if(match[0]!=='|')continue;
        slots.push([start,match.index]);start=match.index+1;
    }
    slots.push([start,line.length]);
    if(slots.length>1 && !line.slice(...slots[0]).trim())slots.shift();
    const last=slots.at(-1),tail=last && last[0]>0 && !line.slice(...last).trim()?line.slice(last[0]-1):'';
    if(tail)slots.pop();
    const ranges=slots.map(([left,right])=>{
        const raw=line.slice(left,right),from=left+raw.length-raw.trimStart().length;
        return [from,Math.max(from,left+raw.trimEnd().length)];
    });
    return {ranges,tail};
}

function cellMarkdown(cell){
    function inline(el){
        if(el.nodeType===3)return el.data.replace(/([\\|`*_\[\]~])/g,'\\$1').replace(/\u00a0/g,' ');
        const content=[...el.childNodes].map(inline).join('');
        switch(el.nodeName){
            case 'STRONG':case 'B':return '**'+content+'**';
            case 'EM':case 'I':return '*'+content+'*';
            case 'DEL':case 'S':return '~~'+content+'~~';
            case 'A':return el.hasAttribute('href')?'['+content+']('+el.getAttribute('href').replace(/[\\()|]/g,'\\$&')+(el.title?' "'+el.title.replace(/["\\|]/g,'\\$&')+'"':'')+')':content;
            case 'CODE':{
                const text=el.textContent,marker='`'.repeat(1+Math.max(0,...[...text.matchAll(/`+/g)].map(m=>m[0].length)));
                const pad=/^`|`$/.test(text)||/^ .* $/.test(text)&&text.trim()?' ':'';
                return marker+pad+text.replaceAll('|','\\|')+pad+marker;
            }
            default:return content;
        }
    }
    return inline(cell);
}

function startTableWriter(input,node,click){
    const source=node.prompt,lines=source.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g),rows=[];
    const preview=document.createElement('div');
    if(!paintMarkdown(source,preview))return false;
    const tables=[...preview.querySelectorAll('table')];
    let lineIndex=0,tableIndex=0;
    for(const token of markdown.lexer(source)){
        if(token.type==='table'){
            const table=tables[tableIndex++];
            for(const [r,row] of [...table.rows].entries()){
                const index=lineIndex+r+(r?1:0),line=lines[index].replace(/[\r\n]+$/,''),{ranges,tail}=rowSlots(line);
                const cells=[...row.cells].map((el,col)=>{
                    el.contentEditable='true';
                    const raw=ranges[col]?line.slice(...ranges[col]):'',initial=cellMarkdown(el);
                    // References, entities or unsupported inline syntax may have no reversible rendered form.
                    // When focused, such a cell edits its own original slice and keeps every untouched token.
                    if(raw!==initial)el.addEventListener('focus',()=>{
                        el.textContent=raw;el.dataset.cellSource='true';
                    },{once:true});
                    return {el,initial,raw};
                });
                rows.push({index,line,ranges,tail,cells});
            }
        }else if(token.type==='blockquote'||token.type==='list'){
            // Nested tables have quote/list prefixes on each source line; keep the raw writer for these documents.
            if(markdown.parser([token]).includes('<table>'))return false;
        }
        lineIndex+=token.raw.split('\n').length-1;
    }
    const cell=tables[click.table]?.rows[click.row]?.cells[click.col];
    if(cell?.contentEditable!=='true')return false;
    input.contentEditable='false';input.tabIndex=-1;input.classList.add('text-markdown','text-table-writer');
    input.replaceChildren(...preview.childNodes);
    tableReaders.set(input,()=>{
        const output=lines.slice();
        for(const {index,line,ranges,tail,cells} of rows){
            let result=line,extra=[];
            for(let i=cells.length-1;i>=0;i--){
                const {el,initial,raw}=cells[i],sourceMode=el.dataset.cellSource==='true';
                const now=sourceMode?el.textContent.replace(/\\[\s\S]|\|/g,ch=>ch==='|'?'\\|':ch):cellMarkdown(el);
                if(now===(sourceMode?raw:initial))continue;
                if(i>=ranges.length){extra[i-ranges.length]=now;continue;}
                const [from,to]=ranges[i];result=result.slice(0,from)+now+result.slice(to);
            }
            if(extra.length){
                result=result.slice(0,result.length-tail.length)+Array.from(extra,v=>'| '+(v||'')+' ').join('')+tail;
            }
            output[index]=result+lines[index].slice(line.length);
        }
        return output.join('');
    });
    input.addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.isComposing)event.preventDefault();});
    input.addEventListener('beforeinput',event=>{if(['insertParagraph','insertLineBreak'].includes(event.inputType))event.preventDefault();});
    requestAnimationFrame(()=>{
        if(!input.isConnected||!input.contains(document.activeElement))return;
        input.scrollTop=click.scrollTop;cell.focus({preventScroll:true});
        const nodes=document.createTreeWalker(cell,NodeFilter.SHOW_TEXT);let at=click.offset,text;
        while(text=nodes.nextNode()){if(at<=text.length){getSelection().collapse(text,at);return;}at-=text.length;}
        getSelection().collapse(cell,cell.childNodes.length);
    });
    return true;
}

function richFragment(node){
    const fragment=document.createDocumentFragment(),preview=document.createElement('div');
    const lines=paragraphText(node).split('\n');
    // Force individual paragraphs even for unformatted text so that selection and Enter have block semantics.
    paintText({...node,textBlocks:lines.map((_,i)=>node.textBlocks?.[i]||'paragraph')},preview);
    let list=null;
    for(const [i,row] of Array.from(preview.children).entries()){
        const type=node.textBlocks?.[i],block=document.createElement(({heading1:'h1',heading2:'h2',heading3:'h3',orderedList:'li',bulletList:'li'})[type]||'p');
        if(lines[i]==='---'){fragment.append(document.createElement('hr'));list=null;continue;}
        if(block.tagName==='LI'){
            const tag=type==='orderedList'?'OL':'UL';if(list?.tagName!==tag){list=document.createElement(tag);fragment.append(list);}list.append(block);
        }else{list=null;fragment.append(block);}
        for(const child of row.children){
            if(child.tagName==='BR'){block.append(document.createElement('br'));continue;}
            let text=document.createTextNode(child.textContent);
            for(const [enabled,tag] of [[child.style.fontWeight==='bold','strong'],[child.style.fontStyle==='italic','em']]){
                if(enabled){const mark=document.createElement(tag);mark.append(text);text=mark;}
            }
            block.append(text);
        }
    }
    return fragment;
}

export function createTextWriter(node,placeholder){
    const input=document.createElement('div');input.className='text-writer';input.contentEditable='true';input.setAttribute('role','textbox');input.setAttribute('aria-multiline','true');
    input.dataset.placeholder=placeholder;
    const click=tableClick.get(node);
    if(!click||!node.prompt||node.textFormat?.length||node.textBlocks?.length||!startTableWriter(input,node,click))input.append(richFragment(node));
    input.addEventListener('input',()=>input.querySelector(':scope > br[data-paste-boundary]')?.remove());
    function writeClipboard(event){
        const selection=input.ownerDocument.getSelection(),plain=selection.toString();
        if(!event.clipboardData || !plain.includes(softBreak))return;
        const html=document.createElement('div');html.append(selection.getRangeAt(0).cloneContents());
        const walker=document.createTreeWalker(html,NodeFilter.SHOW_TEXT),softNodes=[];
        while(walker.nextNode())if(walker.currentNode.data.includes(softBreak))softNodes.push(walker.currentNode);
        for(const text of softNodes){
            const parts=text.data.split(softBreak),fragment=document.createDocumentFragment();
            parts.forEach((part,i)=>{if(i)fragment.append(document.createElement('br'));fragment.append(part);});text.replaceWith(fragment);
        }
        event.preventDefault();event.clipboardData.setData('text/plain',plain.replaceAll(softBreak,'\n'));event.clipboardData.setData('text/html',html.innerHTML);
        if(event.type==='cut')document.execCommand('delete');
    }
    input.addEventListener('copy',writeClipboard);input.addEventListener('cut',writeClipboard);
    input.addEventListener('beforeinput',event=>{
        if(event.inputType==='insertLineBreak' && !tableReaders.has(input) && event.cancelable){
            event.preventDefault();document.execCommand('insertText',false,softBreak);
        }
    });
    input.addEventListener('paste',event=>{
        if(tableReaders.has(input)){
            event.preventDefault();
            const html=event.clipboardData?.getData('text/html');
            if(html){
                const template=document.createElement('template');template.innerHTML=html;
                const safe=document.createElement('div');
                safe.append(richFragment({...readRichText(template.content),textBlocks:[]}));
                const inline=document.createElement('div');
                for(const row of safe.children){if(inline.hasChildNodes())inline.append(' ');inline.append(...row.childNodes);}
                if(inline.textContent){
                    const raw=document.activeElement?.dataset.cellSource==='true';
                    document.execCommand(raw?'insertText':'insertHTML',false,raw?cellMarkdown(inline):inline.innerHTML);return;
                }
            }
            const plain=event.clipboardData?.getData('text/plain') || '';
            if(plain)document.execCommand('insertText',false,plain.replace(/[\r\n]+/g,' '));
            return;
        }
        const html=event.clipboardData?.getData('text/html');
        if(!html){
            const plain=event.clipboardData?.getData('text/plain');
            if(plain && /[\r\n]/.test(plain)){
                event.preventDefault();document.execCommand('insertText',false,plain.replace(/\r\n?|\n/g,softBreak));
            }
            return;
        }
        event.preventDefault();
        // Parse inertly, then insert only the text, marks and supported block types.
        const template=document.createElement('template');template.innerHTML=html;
        const parsed=readRichText(template.content);if(!parsed.prompt){const plain=event.clipboardData.getData('text/plain');if(plain)document.execCommand('insertText',false,plain);return;}
        const safe=document.createElement('div');safe.append(richFragment(parsed));
        if(safe.children.length===1&&safe.firstElementChild.tagName==='P')safe.replaceChildren(...safe.firstElementChild.childNodes);
        // A whole-document replacement starting in a heading otherwise nests later paragraphs inside that heading in Chromium.
        const selection=input.ownerDocument.getSelection();
        if(safe.children.length>1 && input.firstElementChild?.matches('h1,h2,h3') && selection.rangeCount && !selection.isCollapsed && selection.getRangeAt(0).toString()===input.textContent){
            const start=document.createElement('br');start.dataset.pasteBoundary='';input.prepend(start);selection.selectAllChildren(input);
        }
        document.execCommand('insertHTML',false,safe.innerHTML);
    });
    return input;
}

export function writerParagraph(input){
    const selection=input.ownerDocument.getSelection(),anchor=selection.anchorNode;
    const el=anchor?.nodeType===1?anchor:anchor?.parentElement;
    if(!el||!input.contains(el))return 'paragraph';
    const block=el.closest('h1,h2,h3,li');return block?.tagName==='LI'?(block.parentElement.tagName==='OL'?'orderedList':'bulletList'):blockTags[block?.tagName]||'paragraph';
}
