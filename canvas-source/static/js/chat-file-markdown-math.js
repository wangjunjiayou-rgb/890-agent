(function(root){
  'use strict';
  function blockEnd(opening,line){
    if(opening===null){
      const match=/^ {0,3}(\\\[|\${2,})(.*)$/.exec(line);if(!match)return null;
      return match[2].includes(match[1]==='\\['?']':'$')?null:match[1]==='\\['?'\\]':match[1];
    }
    const closing=/^ {0,3}(\\\]|\${2,})[ \t]*$/.exec(line)?.[1];
    return closing&&(opening==='\\]'?closing===opening:closing.startsWith('$')&&closing.length>=opening.length)?null:opening;
  }
  function inlineLength(text){
    const opening=/^(?:\\\(|\\\[|\${2,})/.exec(text)?.[0];if(!opening)return 0;
    const closing=opening==='\\('?'\\)':opening==='\\['?'\\]':opening;let end=-1;
    if(opening.startsWith('$')){for(const match of text.matchAll(/\$+/g))if(match.index>0&&match[0].length===opening.length){end=match.index;break;}}
    else end=text.indexOf(closing,opening.length);
    return end<0?0:end+closing.length;
  }
  function syntax(){return {
    defineNodes:[{name:'MathBlock',block:true},'MathInline','MathContent'],
    parseBlock:[{name:'MathBlock',before:'FencedCode',parse(context,line){
      if(line.indent>=line.baseIndent+4)return false;
      const ending=blockEnd(null,line.text.slice(line.pos));if(ending===null)return false;
      const from=context.lineStart+line.pos,indent=line.baseIndent,children=[];
      while(context.nextLine()&&(!line.text.trim()||line.baseIndent>=indent)){
        if(blockEnd(ending,line.text.slice(line.basePos))===null){context.nextLine();break;}
        children.push(context.elt('MathContent',context.lineStart+line.basePos,context.lineStart+line.text.length));
      }
      context.addElement(context.elt('MathBlock',from,context.prevLineEnd(),children));return true;
    },endLeaf:(_context,line)=>line.indent<line.baseIndent+4&&blockEnd(null,line.text.slice(line.pos))!==null}],
    parseInline:[{name:'MathInline',before:'Escape',parse(context,character,position){
      if(character!==36&&character!==92)return -1;
      if(character===36&&context.char(position-1)===36){let escaped=false;for(let at=position-2;context.char(at)===92;at--)escaped=!escaped;if(!escaped)return -1;}
      const length=inlineLength(context.slice(position,context.end));return length?context.addElement(context.elt('MathInline',position,position+length)):-1;
    }}]
  };}
  function inline(text){const length=inlineLength(text);if(!length)return undefined;const opening=/^(?:\\\(|\\\[|\${2,})/.exec(text)[0];return{type:'math',raw:text.slice(0,length),text:text.slice(opening.length,length-opening.length).trim(),display:false};}
  function blockStart(text){for(const match of text.matchAll(/\n( {0,3}(?:\\\[|\${2,})[^\n]*)/g))if(blockEnd(null,match[1])!==null)return match.index+1;}
  function marked(){return{
    tokenizer:{lheading(text){const match=this.rules.block.lheading.exec(text);return(!match||blockStart(match[0])!==undefined)&&undefined;}},
    extensions:[{name:'math',level:'block',start:blockStart,tokenizer(text){
      const fence=this.lexer.options.tokenizer?.fences(text);if(fence?.lang?.split(/\s/,1)[0]==='math')return{type:'math',raw:fence.raw,text:fence.text,display:true};
      const first=text.split('\n',1)[0],ending=blockEnd(null,first);if(ending===null)return undefined;
      let contentEnd=text.length,end=text.length;for(const match of text.matchAll(/\n([^\n]*)/g))if(blockEnd(ending,match[1])===null){contentEnd=match.index;end=match.index+match[0].length;break;}
      const indentation=first.length-first.trimStart().length,value=text.slice(first.length+1,contentEnd);
      return{type:'math',raw:text.slice(0,end),text:indentation?value.replace(new RegExp('^ {0,'+indentation+'}','gm'),''):value,display:true};
    }},{name:'math',level:'inline',start(text){const at=text.search(/\\(?:\(|\[)|\${2,}/);return at<0?undefined:at;},tokenizer(text,tokens){const previous=tokens.at(-1);if(!(text.startsWith('$')&&previous?.raw.endsWith('$'))||previous.type==='escape')return inline(text);}}]
  };}
  const api=Object.freeze({syntax,inline,marked});if(typeof module==='object'&&module.exports)module.exports=api;root.ChatFileMarkdownMath=api;
})(typeof window==='undefined'?globalThis:window);
