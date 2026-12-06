(function(root){
    'use strict';
    function render(target,message,renderImage){
        const blocks=message?.imported_content;
        if(!Array.isArray(blocks)||!blocks.length||message.role!=='user')return false;
        if(!blocks.every(block=>block?.type==='text'&&typeof block.text==='string'||
            block?.type==='image'&&message.role==='user'&&block.ref?.kind==='image'&&
            /^\/assets\/input\/agent_attachments\/cowork\/[a-f0-9]{64}\/[a-f0-9]{64}\.(png|jpg|gif|webp|bmp|avif)$/.test(block.ref.url)))return false;
        const document=target.ownerDocument,images=blocks.filter(block=>block.type==='image').map(block=>block.ref);
        target.replaceChildren();target.classList.add('chat-imported-content');let imageIndex=0;
        for(const block of blocks){
            const node=document.createElement('div');node.dataset.importedBlock=block.type;
            if(block.type==='text')node.textContent=block.text;
            else {node.className='thumbs';node.appendChild(renderImage(block.ref,images,imageIndex++));}
            target.appendChild(node);
        }
        return true;
    }
    root.ChatImportedContent={render};
    if(typeof module==='object'&&module.exports)module.exports=root.ChatImportedContent;
})(typeof window==='object'?window:globalThis);
