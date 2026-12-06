(function(root){
  'use strict';
  function localReference(value){
    if(typeof value!=='string'||!value||value.startsWith('\\')||/[\uD800-\uDFFF]/u.test(value))return null;
    let reference=value.trim();
    const location=/^(.*?):\d+(?::\d+)?(?:[-–]\d+(?::\d+)?)?$/.exec(reference)||/^(.*?)#L\d+(?:C\d+)?(?:-L\d+(?:C\d+)?)?$/.exec(reference);
    if(location)reference=location[1];reference=reference.split(/[?#]/,1)[0];
    if(reference.startsWith('sandbox:')){const path=reference.slice(8);if(!/^(?:[a-z]:[\\/]|\/|file:)/i.test(path))return null;reference=path;}
    if(!reference||/^(?:https?:|data:|www\.|\/\/)/i.test(reference))return null;
    if(/^[a-z][a-z0-9+.-]*:/i.test(reference)&&! /^(?:[a-z]:[\\/]|file:)/i.test(reference))return null;
    let path=reference;
    try{if(/^file:/i.test(reference)){const url=new URL(reference);if(url.hostname&&url.hostname!=='localhost')return null;path=decodeURIComponent(url.pathname);}else path=decodeURIComponent(reference);}catch(_){return null;}
    return !path||/^[\\/]{2}/.test(path)||/[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(path)?null:reference;
  }
  function create({lib,marked,source,readImage,isCurrent,validateImage,document:doc=root.document}){
    if(source?.host_id!=='local'||typeof source.revision!=='string'||typeof readImage!=='function'||typeof isCurrent!=='function'||typeof validateImage!=='function')throw Error('图片来源不可用。');
    const {ViewPlugin,Decoration,WidgetType,syntaxTree,searchPanelOpen}=lib,decode=root.ChatFileEntities.createDecoder(doc),references=new WeakMap(),cache=new Map(),domCleanup=new WeakMap();let disposed=false;
    const current=()=>!disposed&&isCurrent(source)===true;
    function release(record,listener){
      record.listeners.delete(listener);
      if(!record.listeners.size){if(record.status==='pending')record.controller.abort();if(cache.get(record.reference)===record)cache.delete(record.reference);}
    }
    function subscribe(reference,listener){
      if(!current())return ()=>{};
      let record=cache.get(reference);
      if(!record){
        record={reference,status:'pending',controller:new AbortController(),listeners:new Set()};cache.set(reference,record);
        Promise.resolve().then(()=>{if(!current()||record.controller.signal.aborted)throw new DOMException('图片读取已取消。','AbortError');return readImage(reference,{source,signal:record.controller.signal});}).then(value=>{
          if(!current()||record.controller.signal.aborted||cache.get(reference)!==record)return;
          if(value?.reference!==reference||value.source_revision!==source.revision||!Number.isInteger(value.size)||value.size<0)throw Error('图片响应来源不匹配。');
          const data=validateImage(value.mime_type,value.contents_base64);
          if(data.size!==value.size||!data.url.startsWith('data:'+value.mime_type+';base64,')||!value.mime_type.startsWith('image/'))throw Error('图片数据无效。');
          record.status='loaded';record.url=data.url;for(const notify of record.listeners)notify(record);
        }).catch(error=>{
          if(!current()||record.controller.signal.aborted||cache.get(reference)!==record)return;
          record.status='failed';for(const notify of record.listeners)notify(record);
        });
      }
      record.listeners.add(listener);if(record.status!=='pending')listener(record);
      return ()=>release(record,listener);
    }
    class ImageWidget extends WidgetType {
      constructor(info){super();this.info=info;}
      eq(other){return other instanceof ImageWidget&&other.info.reference===this.info.reference&&other.info.alt===this.info.alt&&other.info.title===this.info.title;}
      ignoreEvent(){return false;}
      toDOM(view){
        const owner=view.dom.ownerDocument,element=owner.createElement('span'),image=owner.createElement('img'),status=owner.createElement('span');element.className='wb-md-image';image.alt=this.info.alt;if(this.info.title!==undefined)image.title=this.info.title;image.style.maxWidth='100%';status.textContent='加载图片…';status.setAttribute('role','status');element.append(image,status);let live=true;
        image.onload=()=>{if(live&&current()){status.hidden=true;view.requestMeasure();}};
        image.onerror=()=>{if(live&&current()){status.hidden=false;status.textContent='图片暂不可用。';view.requestMeasure();}};
        const unsubscribe=subscribe(this.info.reference,record=>{if(!live||!current())return;if(record.status==='loaded')image.src=record.url;else{status.textContent='图片暂不可用。';view.requestMeasure();}});
        domCleanup.set(element,()=>{live=false;unsubscribe();image.onload=image.onerror=null;image.removeAttribute('src');});return element;
      }
      destroy(element){domCleanup.get(element)?.();domCleanup.delete(element);}
    }
    function parse(raw,state,tree,node){
      if(raw.includes('\n'))return null;
      const lexer=new marked.Lexer();
      if(!node.getChild('URL')){
        let links=references.get(tree);
        if(!links){let prefix=state.doc.sliceString(0,131072);if(prefix.length<state.doc.length)prefix=prefix.slice(0,prefix.lastIndexOf('\n')+1);try{lexer.blockTokens(prefix);}catch(_){}links=lexer.tokens.links;references.set(tree,links);}
        lexer.tokens.links=links;
      }
      const token=lexer.inlineTokens(raw)[0];if(token?.type!=='image'||typeof token.href!=='string')return null;
      const reference=localReference(decode(token.href)),alt=decode(token.tokens?new marked.Parser().parseInline(token.tokens,new marked.TextRenderer()):raw),title=typeof token.title==='string'?decode(token.title):undefined;
      return !reference||alt===raw||/[\t\n\v\f\r\u0085\u2028\u2029]/.test(alt)?null:{reference,alt,title};
    }
    function eligible(view,node){
      const {selection,doc}=view.state;
      for(let parent=node.parent;parent;parent=parent.parent){
        if(parent.name==='Image'||parent.name==='Link'&&(!parent.getChild('URL')||parent.getChild('LinkTitle')))return false;
        if(view.hasFocus&&['Emphasis','StrongEmphasis','Strikethrough','Link'].includes(parent.name)&&selection.ranges.some(range=>range.from<parent.to&&range.to>parent.from))return false;
        const mark=parent.getChild('HeaderMark');if(view.hasFocus&&mark&&selection.ranges.some(range=>range.empty?range.from>=mark.from&&range.from<=mark.to+(doc.sliceString(mark.to,mark.to+1)===' '?1:0):range.from<mark.to&&range.to>mark.from))return false;
      }
      return !(view.hasFocus||searchPanelOpen(view.state))||!selection.ranges.some(range=>range.empty?view.hasFocus&&range.from>=node.from&&range.from<=node.to:range.from<node.to&&range.to>node.from);
    }
    function decorate(view){
      if(!current())return Decoration.none;
      const tree=syntaxTree(view.state),html=root.ChatFileEntities.createHtmlContext(text=>marked.Lexer.lexInline(text)),ranges=[];let scannedTo=0,lastHtmlEnd=0;
      function consume(node){if(node.to>lastHtmlEnd){html.consume(view.state.doc.sliceString(node.from,node.to));lastHtmlEnd=node.to;}}
      for(const visible of view.visibleRanges){
        tree.iterate({from:scannedTo,to:visible.from,enter(node){if(node.to<=visible.from&&(node.name==='HTMLTag'||node.name==='HTMLBlock'))consume(node);}});
        tree.iterate({from:visible.from,to:visible.to,enter(node){
          if(node.name==='MathBlock'||node.name==='MathInline')return false;
          const info=node.name==='FencedCode'?node.node.getChild('CodeInfo'):null;if(info&&view.state.doc.sliceString(info.from,info.to).split(/\s+/,1)[0]==='math')return false;
          if(node.name==='HTMLTag'||node.name==='HTMLBlock'){consume(node);return;}
          if(node.name!=='Image'||html.open||!eligible(view,node.node))return;
          const image=parse(view.state.doc.sliceString(node.from,node.to),view.state,tree,node.node);if(image){ranges.push(Decoration.replace({widget:new ImageWidget(image)}).range(node.from,node.to));return false;}
        }});scannedTo=visible.to;
      }
      return Decoration.set(ranges,true);
    }
    const extension=ViewPlugin.fromClass(class{
      constructor(view){this.decorations=decorate(view);}
      update(update){if(update.docChanged||update.focusChanged||update.selectionSet||update.viewportChanged||searchPanelOpen(update.startState)!==searchPanelOpen(update.state)||syntaxTree(update.startState)!==syntaxTree(update.state))this.decorations=decorate(update.view);}
    },{decorations:value=>value.decorations});
    function dispose(){if(disposed)return;disposed=true;for(const item of cache.values()){item.controller.abort();item.listeners.clear();}cache.clear();}
    return Object.freeze({extension,dispose});
  }
  const api=Object.freeze({localReference,create});if(typeof module==='object'&&module.exports)module.exports=api;root.ChatFileMarkdownImages=api;
})(typeof window==='undefined'?globalThis:window);
