(function(root){
  'use strict';

  function createDecoder(doc=root.document){
    const template=doc.createElement('template');
    return function decode(text){
      return text.replace(/&(#(?:\d+|[xX][\da-fA-F]+)|[a-zA-Z][a-zA-Z0-9]+);/g,(raw,body)=>{
        if(body[0]==='#'){
          const hexadecimal=body[1]?.toLowerCase()==='x';
          const value=Number.parseInt(body.slice(hexadecimal?2:1),hexadecimal?16:10);
          if(!Number.isFinite(value))return raw;
          try{return String.fromCodePoint(value);}catch{return raw;}
        }
        // Only the matched ASCII entity name enters this inert attribute. This
        // context preserves unknown legacy-name prefixes instead of decoding part.
        template.innerHTML='<span data-value="'+raw+'"></span>';
        return template.content.firstElementChild.getAttribute('data-value');
      });
    };
  }

  function create({WidgetType},doc=root.document){
    const decode=createDecoder(doc);
    class EntityWidget extends WidgetType {
      constructor(text){super();this.text=text;}
      eq(other){return other instanceof EntityWidget&&other.text===this.text;}
      toDOM(view){const span=(view?.dom.ownerDocument??doc).createElement('span');span.textContent=this.text;return span;}
      ignoreEvent(){return false;}
    }
    return Object.freeze({decode,widget(raw){
      const text=decode(raw);
      return text===raw||/[\t\n\v\f\r\u0085\u2028\u2029]/.test(text)?null:new EntityWidget(text);
    }});
  }

  function createHtmlContext(lexInline){
    const stack=[],counts=new Map();
    const voidTags=new Set('area base basefont bgsound br col embed hr img image input keygen link meta param source track wbr'.split(' '));
    const rawTags='iframe noembed noframes noscript plaintext script style textarea title xmp'.split(' ');
    const closesParagraph=new Set('address article aside blockquote center dd details dialog dir div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li listing main menu nav ol p plaintext pre search section summary table ul xmp'.split(' '));
    const headings='h1 h2 h3 h4 h5 h6'.split(' '),ruby='dd dt li optgroup option p rb rp rt rtc'.split(' ');
    const implied={button:['button'],dd:['dd','dt'],dt:['dd','dt'],li:['li'],optgroup:['option','optgroup'],option:['option'],rb:ruby,rp:ruby.slice(0,-1),rt:ruby.slice(0,-1),rtc:ruby,select:['select'],tbody:['thead','tbody'],td:['td','th'],thead:['tbody','tfoot'],tfoot:['thead','tbody'],th:['td','th'],tr:['tr']};
    for(const heading of headings)implied[heading]=headings;
    function consume(raw){
      for(const token of lexInline(raw)){
        if(token.type!=='html')continue;
        const spelling=/^<\/?([a-z][a-z\d:-]*)(?=[\s/>])/i.exec(token.raw)?.[1];if(!spelling)continue;
        const name=spelling.toLowerCase(),closing=token.raw.startsWith('</'),rawTag=rawTags.find(tag=>counts.has(tag));
        if(rawTag==='plaintext'||rawTag&&(!closing||name!==rawTag)||!closing&&name==='form'&&counts.has('form'))continue;
        const inSelect=counts.has('select');let cut=closing?stack.lastIndexOf(name):-1;
        function closeFrom(tag){const index=stack.lastIndexOf(tag);if(index>=0)cut=cut<0?index:Math.min(cut,index);}
        if(!closing){
          let peers=Object.hasOwn(implied,name)?implied[name]:[];
          if(name==='optgroup'&&!inSelect)peers=['option'];
          if(['rb','rp','rt','rtc'].includes(name)&&!counts.has('ruby'))peers=[];
          for(const peer of peers)closeFrom(peer);
          if(closesParagraph.has(name))closeFrom('p');
          if(inSelect&&['input','keygen','textarea'].includes(name))closeFrom('select');
        }
        if(cut>=0)for(const tag of stack.splice(cut)){const count=counts.get(tag)-1;if(count)counts.set(tag,count);else counts.delete(tag);}
        if(!closing&&!(name==='select'&&inSelect)&&!token.raw.endsWith('/>')&&!voidTags.has(name)){stack.push(name);counts.set(name,(counts.get(name)??0)+1);}
      }
    }
    return Object.freeze({consume,get open(){return stack.length>0;},snapshot:()=>stack.slice()});
  }

  function extensions({lib,lexInline,document:doc=root.document}){
    const {ViewPlugin,Decoration,syntaxTree}=lib,entities=create(lib,doc);
    function eligible(view,node){
      const {selection,doc}=view.state;
      for(let parent=node.parent;parent;parent=parent.parent){
        if(parent.name==='Image'||parent.name==='Link'&&(!parent.getChild('URL')||parent.getChild('LinkTitle')))return false;
        if(view.hasFocus&&['Emphasis','StrongEmphasis','Strikethrough','Link'].includes(parent.name)&&selection.ranges.some(range=>range.from<parent.to&&range.to>parent.from))return false;
        const mark=parent.getChild('HeaderMark');
        if(view.hasFocus&&mark&&selection.ranges.some(range=>range.empty?range.from>=mark.from&&range.from<=mark.to+(doc.sliceString(mark.to,mark.to+1)===' '?1:0):range.from<mark.to&&range.to>mark.from))return false;
      }
      return !view.hasFocus||!selection.ranges.some(range=>range.empty?range.from>=node.from&&range.from<=node.to:range.from<node.to&&range.to>node.from);
    }
    function decorate(view){
      const tree=syntaxTree(view.state),html=createHtmlContext(lexInline),ranges=[];let scannedTo=0,lastHtmlEnd=0;
      function consume(node){if(node.to>lastHtmlEnd){html.consume(view.state.doc.sliceString(node.from,node.to));lastHtmlEnd=node.to;}}
      for(const visible of view.visibleRanges){
        tree.iterate({from:scannedTo,to:visible.from,enter(node){if(node.to<=visible.from&&(node.name==='HTMLTag'||node.name==='HTMLBlock'))consume(node);}});
        tree.iterate({from:visible.from,to:visible.to,enter(node){
          if(node.name==='MathBlock'||node.name==='MathInline')return false;
          const info=node.name==='FencedCode'?node.node.getChild('CodeInfo'):null;
          if(info&&view.state.doc.sliceString(info.from,info.to).split(/\s+/,1)[0]==='math')return false;
          if(node.name==='HTMLTag'||node.name==='HTMLBlock'){consume(node);return;}
          if(node.name!=='Entity'||html.open||!eligible(view,node.node))return;
          const raw=view.state.doc.sliceString(node.from,node.to);if(raw.includes('\n'))return;
          const widget=entities.widget(raw);if(widget){ranges.push(Decoration.replace({widget}).range(node.from,node.to));return false;}
        }});
        scannedTo=visible.to;
      }
      return Decoration.set(ranges,true);
    }
    return [ViewPlugin.fromClass(class {
      constructor(view){this.decorations=decorate(view);}
      update(update){if(update.docChanged||update.focusChanged||update.selectionSet||update.viewportChanged||syntaxTree(update.startState)!==syntaxTree(update.state))this.decorations=decorate(update.view);}
    },{decorations:value=>value.decorations})];
  }

  const api=Object.freeze({createDecoder,create,createHtmlContext,extensions});
  if(typeof module==='object'&&module.exports)module.exports=api;else root.ChatFileEntities=api;
})(typeof window==='undefined'?globalThis:window);
