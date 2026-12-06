(function(root) {
    'use strict';
    function parse(source) {
        const parts=[];let text='',fence='';
        for(const line of String(source || '').split(/(?<=\n)/)) {
            const body=line.replace(/\r?\n$/,''),marker=body.match(/^ {0,3}(`{3,}|~{3,})/);
            if(marker) {if(!fence)fence=marker[1];else if(marker[1][0]===fence[0] && marker[1].length>=fence.length && /^\s*$/.test(body.slice(marker[0].length)))fence='';text+=line;continue;}
            const match=!fence && body.match(/^ {0,3}(?:[-*+] )?:codex-followup\[([^\]\r\n]{1,240})\]\{prompt=("(?:[^"\\\r\n]|\\.)*")\}$/);
            let prompt=null;
            if(match)try {const value=JSON.parse(match[2]);if(value.trim() && value.length<=16000)prompt=value.trim();}catch(_) {}
            if(prompt!==null && match[1].trim()) {
                if(text)parts.push({text});text='';parts.push({label:match[1].trim(),prompt});
            } else text+=line;
        }
        if(text)parts.push({text});return parts;
    }
    function render(target,source,renderText,onFollowup) {
        const parts=parse(source);if(!parts.some(part=>part.prompt!==undefined))return false;
        const doc=target.ownerDocument;target.replaceChildren();
        for(const part of parts) {
            if(part.text!==undefined) {const block=doc.createElement('div');renderText(block,part.text);target.append(...Array.from(block.childNodes || block.children));continue;}
            const button=doc.createElement('button');button.type='button';button.className='chat-inline-followup';button.textContent=part.label;
            button.addEventListener('click',()=>onFollowup({label:part.label,prompt:part.prompt}));target.append(button);
        }
        return true;
    }
    const api={parse,render};if(typeof module!=='undefined' && module.exports)module.exports=api;root.ChatInlineFollowup=api;
})(typeof window!=='undefined'?window:globalThis);
