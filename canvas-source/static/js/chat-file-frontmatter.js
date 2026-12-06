(function(root){
  'use strict';

  // A deliberately limited metadata format. Values stay strings; never serialize
  // this display projection back into the source document.
  const delimiter=text=>/^-{3,}$/.test(text.trim());
  const blockScalar=text=>/^[>|][+-]?$/.test(text);
  const nestedItem=text=>text.startsWith('-')||/:\s/.test(text);
  function quoted(text,start=0){
    const quote=text[start];let value='',index=start+1;
    while(index<text.length){
      const char=text[index++];
      if(quote==='"'&&char==='\\'){
        if(index===text.length)return null;
        const escaped=text[index++];value+=({n:'\n',r:'\r',t:'\t'})[escaped]??escaped;
      }else if(quote==="'"&&char==="'"&&text[index]==="'"){value+="'";index++;}
      else if(char===quote)return {value,next:index};
      else value+=char;
    }
    return null;
  }
  function scalar(text){
    if(text.startsWith('[')||text.startsWith('{')||blockScalar(text))return null;
    if(text.startsWith('"')||text.startsWith("'")){
      const result=quoted(text);return result&&!text.slice(result.next).trim()?result.value:null;
    }
    return text;
  }
  function inlineList(text){
    const items=[];let index=1;
    const whitespace=()=>{while(index<text.length&&/\s/.test(text[index]))index++;};
    while(index<text.length){
      whitespace();
      if(text[index]===']')return text.slice(index+1).trim()?null:items;
      if(text[index]==='['||text[index]==='{')return null;
      let value;
      if(text[index]==='"'||text[index]==="'"){
        const result=quoted(text,index);if(!result)return null;
        value=result.value;index=result.next;
      }else{
        const start=index;while(index<text.length&&text[index]!==','&&text[index]!==']')index++;
        value=text.slice(start,index).trim();if(!value||nestedItem(value))return null;
      }
      items.push(value);whitespace();
      if(text[index]===','){index++;continue;}
      if(text[index]===']')return text.slice(index+1).trim()?null:items;
      return null;
    }
    return null;
  }
  function entriesFromLines(lines){
    const entries=[];let hasKey=false;
    for(let index=0;index<lines.length;index++){
      const line=lines[index],trimmed=line.trim(),colon=line.indexOf(':'),key=line.slice(0,colon).trim();
      if(!trimmed||trimmed.startsWith('#')||/^[ \t]/.test(line)||colon<=0||!key||key.startsWith('-'))continue;
      hasKey=true;const text=line.slice(colon+1).trim();
      if(!text){
        const values=[];let next=index+1,hasItems=false;
        for(;next<lines.length;next++){
          const item=/^[ \t]*-[ \t]*(.*)$/.exec(lines[next]);if(!item)break;
          hasItems=true;const raw=item[1].trim();
          const value=/^["']/.test(raw)||!nestedItem(raw)?scalar(raw):null;
          if(value!==null)values.push(value);
        }
        if(hasItems){if(values.length)entries.push({key,value:values});index=next-1;continue;}
        if(/^[ \t]/.test(lines[index+1]??'')&&(lines[index+1]??'').trim())continue;
        entries.push({key,value:''});continue;
      }
      const value=text.startsWith('[')?inlineList(text):scalar(text);
      if(value!==null&&(!Array.isArray(value)||value.length))entries.push({key,value});
    }
    return hasKey?entries:null;
  }
  function prefix(rows){
    const iterator=rows[Symbol.iterator](),first=iterator.next();
    if(first.done||!delimiter(first.value.text))return null;
    const lines=[];
    for(let next=iterator.next();!next.done;next=iterator.next()){
      const row=next.value;
      if(delimiter(row.text)){
        const entries=entriesFromLines(lines.join('\n').replace(/\r/g,'\n').split('\n'));
        return entries===null?null:{entries,to:row.to,after:row.after};
      }
      lines.push(row.text);
    }
    return null;
  }
  function* textLines(text){
    for(let from=0;from<text.length;){
      const newline=text.indexOf('\n',from),end=newline<0?text.length:newline;
      const to=end>from&&text[end-1]==='\r'?end-1:end;
      const after=newline<0?end:newline+1;yield {text:text.slice(from,to),to,after};from=after;
    }
  }
  function parse(text){
    const result=prefix(textLines(text));return result?{body:text.slice(result.after),entries:result.entries}:null;
  }
  function create(lib){
    const {StateField,EditorView,Decoration,syntaxTree}=lib;
    function read(state){
      const doc=state.doc;
      function* lines(){for(let number=1;number<=doc.lines;number++){const line=doc.line(number);yield {text:line.text,to:line.to,after:Math.min(doc.length,line.to+1)};}}
      const result=prefix(lines());
      return {entries:result?.entries??null,ranges:result?Decoration.set([Decoration.replace({block:true}).range(0,result.to)]):Decoration.none};
    }
    function needsRead(value,transaction){
      if(!transaction.docChanged)return false;
      let end=value.ranges.iter().to;
      if(!value.ranges.size){
        const first=Math.min(transaction.startState.doc.length,transaction.startState.doc.line(1).to+1);
        const node=syntaxTree(transaction.startState).resolveInner(first,1);
        end=node.name==='Document'?first:node.to+1;
      }
      if(transaction.changes.touchesRange(0,end))return true;
      if(value.ranges.size)return false;
      let retry=false;
      transaction.changes.iterChanges((_from,_to,from,to,inserted)=>{
        if(retry)return;
        retry=/---|:/.test(inserted.toString())||delimiter(transaction.state.doc.lineAt(from).text)||delimiter(transaction.state.doc.lineAt(to).text);
      });
      return retry;
    }
    const field=StateField.define({
      create:read,
      update(value,transaction){return needsRead(value,transaction)?read(transaction.state):transaction.docChanged?{entries:value.entries,ranges:value.ranges.map(transaction.changes)}:value;},
      provide:field=>[
        EditorView.decorations.compute([field,'selection'],state=>{
          const ranges=state.field(field).ranges,main=state.selection.main;
          return main.empty||main.from>=ranges.iter().to?ranges:Decoration.none;
        }),
        EditorView.atomicRanges.of(view=>view.state.field(field).ranges)
      ]
    });
    return Object.freeze({extension:field,metadata:state=>state.field(field,false)?.entries??null});
  }
  function createCard(doc=root.document){
    const make=(tag,text)=>{const node=doc.createElement(tag);if(text!==undefined)node.textContent=text;return node;};
    const element=make('section'),panel=make('div'),title=make('div','元数据'),list=make('dl'),toggle=make('button'),label=make('span');
    const arrow=doc.createElementNS('http://www.w3.org/2000/svg','svg'),path=doc.createElementNS('http://www.w3.org/2000/svg','path');
    arrow.setAttribute('width','20');arrow.setAttribute('height','21');arrow.setAttribute('viewBox','0 0 20 21');arrow.setAttribute('fill','none');arrow.setAttribute('aria-hidden','true');
    path.setAttribute('d','M15.2793 7.71101C15.539 7.45131 15.961 7.45131 16.2207 7.71101C16.4804 7.97071 16.4804 8.39272 16.2207 8.65242L10.4707 14.4024C10.211 14.6621 9.78902 14.6621 9.52932 14.4024L3.77932 8.65242L3.69436 8.54792C3.52385 8.28979 3.55205 7.93828 3.77932 7.71101C4.00659 7.48374 4.3581 7.45554 4.61623 7.62605L4.72073 7.71101L10 12.9903L15.2793 7.71101Z');path.setAttribute('fill','currentColor');path.setAttribute('stroke','currentColor');path.setAttribute('stroke-width','0.6');arrow.append(path);
    element.className='file-frontmatter';element.hidden=true;panel.className='file-frontmatter-card';
    Object.assign(element.style,{maxHeight:'320px',flexShrink:'0',overflowY:'auto',padding:'12px 16px 0'});
    Object.assign(panel.style,{marginBottom:'12px',border:'1px solid color-mix(in srgb,var(--color-border,var(--chat-line)) 60%,transparent)',borderRadius:'var(--radius-md,10px)',background:'color-mix(in srgb,var(--color-text,var(--chat-text)) 5%,transparent)',padding:'8px 12px',fontSize:'var(--text-xs,12px)',lineHeight:'16px',fontFamily:'var(--studio-font,system-ui)',color:'var(--color-text,var(--chat-text))'});
    Object.assign(title.style,{marginBottom:'8px',fontWeight:'500',color:'var(--color-text-secondary,var(--chat-muted))'});
    Object.assign(list.style,{display:'grid',gridTemplateColumns:'minmax(0,8rem) minmax(0,1fr)',gap:'6px 12px',margin:'0'});
    Object.assign(toggle.style,{display:'inline-flex',alignItems:'center',gap:'4px',marginTop:'6px',padding:'0',border:'0',background:'none',font:'inherit',color:'var(--color-text-secondary,var(--chat-muted))',cursor:'pointer'});
    Object.assign(arrow.style,{width:'14px',height:'14px',transition:'transform 150ms'});
    toggle.type='button';toggle.append(label,arrow);panel.append(title,list,toggle);element.append(panel);let entries=null,expanded=false;
    function render(){
      element.hidden=!entries?.length;list.replaceChildren();
      for(const entry of (expanded?entries:entries?.slice(0,8))??[]){
        const key=make('dt',entry.key),value=make('dd');key.title=entry.key;
        const mono='var(--studio-code-font,var(--font-code-family,monospace))';
        Object.assign(key.style,{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',fontFamily:mono,color:'var(--color-text-secondary,var(--chat-muted))'});
        Object.assign(value.style,{margin:'0',minWidth:'0'});
        if(Array.isArray(entry.value)){
          const items=make('span');Object.assign(items.style,{display:'flex',minWidth:'0',flexWrap:'wrap',gap:'4px'});value.append(items);
          for(const text of entry.value){const chip=make('span',text||'""');Object.assign(chip.style,{maxWidth:'100%',fontFamily:mono,overflowWrap:'break-word',borderRadius:'var(--radius-sm,7.5px)',background:'color-mix(in srgb,var(--color-text,var(--chat-text)) 10%,transparent)',padding:'2px 6px'});items.append(chip);}
        }else{const scalar=make('span',entry.value||'""');Object.assign(scalar.style,{fontFamily:mono,overflowWrap:'break-word'});value.append(scalar);}
        list.append(key,value);
      }
      toggle.hidden=!entries||entries.length<=8;toggle.style.display=toggle.hidden?'none':'inline-flex';label.textContent=expanded?'收起':'展开';toggle.setAttribute('aria-expanded',String(expanded));arrow.style.transform=expanded?'rotate(180deg)':'rotate(0deg)';
    }
    toggle.addEventListener('click',()=>{expanded=!expanded;render();});
    toggle.addEventListener('mouseenter',()=>{toggle.style.color='var(--color-text,var(--chat-text))';});
    toggle.addEventListener('mouseleave',()=>{toggle.style.color='var(--color-text-secondary,var(--chat-muted))';});
    return Object.freeze({element,update(value){if(value===entries)return;entries=value;if(!entries?.length)expanded=false;render();}});
  }
  const api=Object.freeze({parse,create,createCard});
  if(typeof module==='object'&&module.exports)module.exports=api;else root.ChatFileFrontmatter=api;
})(typeof window==='undefined'?globalThis:window);
