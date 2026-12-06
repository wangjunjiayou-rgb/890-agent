(function(root) {
    'use strict';
    const COPY='data-markdown-copy-text', PROMPT_LABEL='data-prompt-link-label', PROMPT_HREF='data-prompt-link-href', PROMPT='['+PROMPT_LABEL+']['+PROMPT_HREF+']', EDITABLE='[contenteditable="true"], [contenteditable="plaintext-only"]';
    const attributes={A:['href','title'],BLOCKQUOTE:['cite'],CODE:['data-language'],IMG:['src','srcset','sizes','alt','title','width','height'],LI:['value'],OL:['start'],Q:['cite'],TD:['colspan','rowspan'],TH:['colspan','rowspan'],TIME:['datetime']};
    const blocks=new Set(['BLOCKQUOTE','DIV','H1','H2','H3','H4','H5','H6','LI','P','PRE']);
    const element=node=>node?.nodeType===1?node:node?.parentElement;
    function clean(node,doc) {
        if(node.nodeType===3)return doc.createTextNode(node.textContent || '');
        if(node.nodeType!==1)return null;
        if(node.classList.contains('sr-only') || node.getAttribute('aria-hidden')==='true' || node.getAttribute('data-markdown-copy')==='exclude' || node.tagName==='IMG' && node.getAttribute('alt')==='')return null;
        if(node.getAttribute('data-markdown-copy')==='contents') {
            const contents=doc.createDocumentFragment();
            for(const child of node.childNodes){const copied=clean(child,doc);if(copied)contents.append(copied);}
            return contents;
        }
        const href=node.getAttribute(PROMPT_HREF),label=node.getAttribute(PROMPT_LABEL);
        if(href && label!==null) {
            const output=doc.createElement('span');
            output.textContent='['+label.replaceAll('\\','\\\\').replaceAll('[','\\[').replaceAll('](',']\\(').replaceAll(']','\\]')+']('+href.replaceAll('\\','\\\\').replaceAll(')','\\)')+')';
            output.setAttribute(PROMPT_LABEL,label);output.setAttribute(PROMPT_HREF,href);return output;
        }
        if(node.matches('button, [data-file-reference]')) {
            if(!node.querySelector(PROMPT))return doc.createTextNode(node.getAttribute(COPY) ?? node.textContent ?? '');
            const contents=doc.createDocumentFragment();
            for(const child of node.childNodes){const copied=clean(child,doc);if(copied)contents.append(copied);}
            return contents;
        }
        if(node.namespaceURI!=='http://www.w3.org/1999/xhtml')return doc.createTextNode(node.textContent || '');
        const output=doc.createElement(node.localName);
        for(const name of attributes[node.tagName] || [])if(node.hasAttribute(name))output.setAttribute(name,node.getAttribute(name));
        for(const child of node.childNodes){const copied=clean(child,doc);if(copied)output.append(copied);}
        return output;
    }
    function plainText(fragment,trim=true) {
        let output='',keepStart=null,keepEnd=0,nextRowOffset=null;
        const append=(text,keep=false)=>{if(keep && text.length){keepStart??=output.length;keepEnd=output.length+text.length;}output+=text;};
        const children=node=>{for(const child of node.childNodes)walk(child);};
        const inner=node=>plainText(node);
        const row=node=>[...node.children].filter(child=>child.matches('td, th')).map(inner).join('\t');
        function list(node,indent='') {
            let number=node.tagName==='OL'?node.start:1,result='';
            for(const item of node.children){
                if(item.tagName!=='LI')continue;
                if(node.tagName==='OL' && item.hasAttribute('value'))number=item.value;
                const prefix=node.tagName==='OL'?(number++)+'. ':'- ',continuation=indent+' '.repeat(prefix.length);
                let text='',started=false;
                const flush=()=>{const lines=text.trim();text='';if(lines)for(const line of lines.split('\n')){result+=(started?continuation:indent+prefix)+line+'\n';started=true;}};
                for(const child of item.childNodes){
                    if(child.nodeType===1 && child.matches('ol, ul')){flush();if(!started){result+=indent+prefix.trimEnd()+'\n';started=true;}result+=list(child,continuation);}
                    else {const part=fragment.ownerDocument.createDocumentFragment();part.append(child.cloneNode(true));text+=plainText(part,false);}
                }
                flush();if(!started)result+=indent+prefix.trimEnd()+'\n';
            }
            return result;
        }
        function walk(node) {
            if(node.nodeType===3){append(node.textContent || '');return;}
            if(node.nodeType!==1)return;
            if(node.tagName==='TABLE'){append([...node.querySelectorAll('tr')].map(row).join('\n'),true);return;}
            if(node.tagName==='TR'){if(nextRowOffset===output.length){keepStart??=output.length-1;keepEnd=output.length;}append(row(node),true);append('\n');nextRowOffset=output.length;return;}
            if(node.matches('td, th')){append(inner(node));append('\t',Boolean(node.nextElementSibling?.matches('td, th')));return;}
            if(node.tagName==='BR'){append('\n');return;}
            if(node.matches('ol, ul')){append(list(node));return;}
            if(node.tagName==='P' && node.previousElementSibling?.tagName==='P' && node.previousElementSibling.textContent.trim() && node.textContent.trim() && node.parentElement?.tagName!=='LI')append('\n');
            children(node);if(blocks.has(node.tagName))append('\n');
        }
        children(fragment);
        return !trim?output:keepStart===null?output.trim():output.slice(0,keepStart).trimStart()+output.slice(keepStart,keepEnd)+output.slice(keepEnd).trimEnd();
    }
    function payload(container,selection=container?.ownerDocument.getSelection()) {
        if(!container || !selection || selection.isCollapsed || !selection.rangeCount)return null;
        const range=selection.getRangeAt(0).cloneRange(),doc=container.ownerDocument;
        if(!container.contains(range.startContainer))return null;
        const startEditable=element(range.startContainer)?.closest(EDITABLE);
        if(container.contains(range.endContainer) && startEditable && startEditable===element(range.endContainer)?.closest(EDITABLE))return null;
        const startPrompt=element(range.startContainer)?.closest(PROMPT);if(startPrompt)range.setStartBefore(startPrompt);
        const endPrompt=element(range.endContainer)?.closest(PROMPT);if(endPrompt)range.setEndAfter(endPrompt);
        const clone=range.cloneContents(),original=doc.createNodeIterator(range.commonAncestorContainer,4,{acceptNode:node=>range.intersectsNode(node)?1:2}),copied=doc.createNodeIterator(clone,4),newlines=[];
        for(let text=copied.nextNode();text;text=copied.nextNode()){
            const source=original.nextNode()?.parentElement;
            if(source && text.nodeValue.includes('\n') && !source.closest('pre') && ['pre','pre-wrap','pre-line','break-spaces'].includes(doc.defaultView.getComputedStyle(source).whiteSpace))newlines.push(text);
        }
        for(const text of newlines){const parts=doc.createDocumentFragment();text.nodeValue.split('\n').forEach((line,index)=>{if(index)parts.append(doc.createElement('br'));parts.append(line);});text.replaceWith(parts);}
        const anchor=element(range.commonAncestorContainer)?.closest('a[href]:not([data-file-reference])');
        if(anchor && container.contains(anchor)){const wrapper=anchor.cloneNode(false);wrapper.append(...clone.childNodes);clone.append(wrapper);}
        const normalized=doc.createDocumentFragment();
        for(const node of clone.childNodes){const next=clean(node,doc);if(next)normalized.append(next);}
        const plain=plainText(normalized);if(!plain)return null;
        const html=doc.createElement('div');html.append(normalized);
        return {plainText:plain,htmlText:html.innerHTML};
    }
    function contents(container) {
        if(!container)return null;
        const range=container.ownerDocument.createRange();range.selectNodeContents(container);
        return payload(container,{rangeCount:1,isCollapsed:range.collapsed,getRangeAt:()=>range});
    }
    function install({container,isCurrent=()=>true}) {
        const doc=container?.ownerDocument;
        if(!doc)return {dispose(){}};
        const copy=event=>{
            if(event.defaultPrevented || !event.clipboardData || !container.isConnected || !isCurrent())return;
            const value=payload(container);if(!value)return;
            event.clipboardData.setData('text/html',value.htmlText);event.clipboardData.setData('text/plain',value.plainText);event.preventDefault();
        };
        doc.addEventListener('copy',copy,true);
        return {dispose(){doc.removeEventListener('copy',copy,true);}};
    }
    const api={payload,contents,install};if(typeof module!=='undefined' && module.exports)module.exports=api;root.ChatSelectionCopy=api;
})(typeof window!=='undefined'?window:globalThis);
