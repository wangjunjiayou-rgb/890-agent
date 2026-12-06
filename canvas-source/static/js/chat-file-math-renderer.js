(function(root){
  'use strict';
  const base='/static/vendor/katex/0.16.45/dist/';
  let loaded=null;
  const fields=new WeakMap();
  function load(){
    if(!loaded){
      const style=root.document.createElement('link');style.rel='stylesheet';style.href=base+'katex.min.css';
      const css=new Promise((resolve,reject)=>{style.onload=resolve;style.onerror=()=>reject(new Error('数学样式暂不可用。'));});
      root.document.head.append(style);
      loaded=Promise.all([import(base+'katex.mjs'),css]).then(([module])=>module.default).catch(error=>{style.remove();loaded=null;throw error;});
    }
    return loaded;
  }
  function html(katex,text,display){return katex.renderToString(text,{displayMode:display,strict:'ignore',throwOnError:false,trust:false});}
  function extensions(lib){
    if(fields.has(lib))return fields.get(lib);
    if(!lib.StateEffect || !root.ChatFileMarkdownMath)throw new Error('数学编辑组件尚未加载，请刷新后重试。');
    const {StateEffect,StateField,EditorView,Decoration,WidgetType,syntaxTree}=lib;
    const focus=StateEffect.define();
    class MathWidget extends WidgetType{
      constructor(text,display,raw,end){super();this.text=text;this.display=display;this.raw=raw;this.end=end;this.nodes=new WeakMap();}
      eq(other){return this.text===other.text&&this.display===other.display&&this.raw===other.raw&&this.end===other.end;}
      toDOM(view){
        const node=view.dom.ownerDocument.createElement(this.display?'div':'span'),lifetime={active:true};this.nodes.set(node,lifetime);
        node.textContent=this.raw;node.dataset.mathSource=this.text;node.className='wb-file-math';if(this.display)node.style.overflowX='auto';
        node.addEventListener('mousedown',event=>{event.preventDefault();view.dispatch({selection:{anchor:view.posAtDOM(node)+this.end}});view.focus();});
        load().then(katex=>{if(!lifetime.active||!node.isConnected||!view.dom.isConnected)return;node.innerHTML=html(katex,this.text,this.display);view.requestMeasure();}).catch(()=>{});
        return node;
      }
      destroy(node){const lifetime=this.nodes.get(node);if(lifetime)lifetime.active=false;}
    }
    function build(state){
      const ranges=[];
      syntaxTree(state).iterate({enter(node){
        const name=node.name,display=name!=='MathInline';
        if(name!=='MathBlock'&&name!=='MathInline'&&!(name==='FencedCode'&&state.doc.sliceString(node.node.getChild('CodeInfo')?.from??0,node.node.getChild('CodeInfo')?.to??0).split(/\s/,1)[0]==='math'))return;
        const raw=state.doc.sliceString(node.from,node.to);let text,end;
        if(display){
          const children=node.node.getChildren(name==='MathBlock'?'MathContent':'CodeText');if(!children.length)return false;
          text=children.map(child=>state.doc.sliceString(child.from,child.to)).join(name==='MathBlock'?'\n':'');end=children[children.length-1].to-node.from;
        }else{const token=root.ChatFileMarkdownMath.inline(raw);text=token?.text??'';end=raw.length-(/^\$+/.exec(raw)?.[0].length??2);}
        if(text.trim())ranges.push(Decoration.replace({block:display,widget:new MathWidget(text,display,raw,end)}).range(node.from,node.to));
        return false;
      }});
      return Decoration.set(ranges,true);
    }
    const field=StateField.define({
      create(state){const all=build(state);return{focused:false,all,decorations:all};},
      update(value,tr){
        const focused=tr.effects.find(effect=>effect.is(focus))?.value??value.focused;
        const all=tr.docChanged||syntaxTree(tr.startState)!==syntaxTree(tr.state)?build(tr.state):value.all;
        if(all===value.all&&!tr.selection&&focused===value.focused)return value;
        let decorations=all;
        if(focused)for(const range of tr.state.selection.ranges)decorations=decorations.update({filterFrom:range.from,filterTo:range.to,filter:(from,to)=>range.empty?range.from<from||range.from>to:range.from>=to||range.to<=from});
        return{focused,all,decorations};
      },provide:field=>EditorView.decorations.from(field,value=>value.decorations)
    });
    const result=[field,EditorView.focusChangeEffect.of((_view,value)=>focus.of(value))];fields.set(lib,result);return result;
  }
  function preview(marked,content,extraExtensions=[]){
    const tokens=new Map(),prefix=root.crypto.randomUUID();
    const parser=new marked.Marked(root.ChatFileMarkdownMath.marked(),{extensions:[{name:'math',renderer(token){
      const id=prefix+':'+tokens.size;tokens.set(id,token);return '<span data-file-math="'+id+'"></span>';
    }},...extraExtensions]});
    const value=parser.parse(content,{async:false,gfm:true});
    return{html:value,owns:id=>tokens.has(id),async hydrate(fragment,isCurrent){
      const nodes=[...fragment.querySelectorAll('[data-file-math]')];if(!nodes.length)return;
      let katex;try{katex=await load();}catch(_){}
      if(isCurrent()!==true)return;
      for(const node of nodes){const token=tokens.get(node.getAttribute('data-file-math'));node.removeAttribute('data-file-math');if(!token)continue;
        const output=node.ownerDocument.createElement(token.display?'div':'span');output.className='wb-file-math';output.dataset.mathSource=token.text;
        if(token.display)output.style.overflowX='auto';
        if(katex)output.innerHTML=html(katex,token.text,token.display);else output.textContent=token.raw;
        node.replaceWith(output);
      }
    }};
  }
  root.ChatFileMathRenderer=Object.freeze({extensions,preview});
})(typeof window==='undefined'?globalThis:window);
