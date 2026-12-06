(function(root){
    'use strict';
    // Browsers cap layout dimensions. Logical positions retain every row even
    // when the scrollbar must represent more than this many CSS pixels.
    const MAX_HEIGHT=16000000;
    function create({host,document:doc=root.document,overscan=12}) {
        const win=doc.defaultView || root,container=doc.createElement('div'),layer=doc.createElement('div');
        container.className='pw-virtual-diff';layer.className='pw-virtual-diff-rows';
        Object.assign(container.style,{position:'relative',minWidth:'100%'});
        Object.assign(layer.style,{position:'absolute',left:'0',minWidth:'100%',width:'max-content'});
        container.append(layer);
        const originalTabIndex=host.getAttribute('tabindex');if(host.tabIndex<0)host.tabIndex=0;
        let blocks=[],ends=[],total=0,physical=0,width=0,rows=new Map(),frame=null,disposed=false;
        function retainFocus(node){if(node.contains?.(doc.activeElement))host.focus({preventScroll:true});}
        function viewport(){const style=win.getComputedStyle?.(host),height=host.clientHeight || host.getBoundingClientRect?.().height || 600;return Math.max(1,height-(parseFloat(style?.paddingTop)||0)-(parseFloat(style?.paddingBottom)||0));}
        function scale(){const height=viewport();return total>physical?Math.max(1,(total-height)/Math.max(1,physical-height)):1;}
        function logicalTop(){return Math.max(0,Math.min(total-viewport(),host.scrollTop*scale()));}
        function scrollTo(position){host.scrollTop=Math.max(0,Math.min(Math.max(0,total-viewport()),position))/scale();}
        function locate(position){
            let low=0,high=ends.length;
            while(low<high){const middle=(low+high)>>1;if(ends[middle]<=position)low=middle+1;else high=middle;}
            if(low>=blocks.length)return {block:blocks.length,row:0,top:total};
            const start=low?ends[low-1]:0,item=blocks[low],row=Math.min(item.count-1,Math.floor((position-start)/item.rowHeight));
            return {block:low,row,top:start+row*item.rowHeight};
        }
        function render(){
            if(disposed || container.parentNode!==host)return;
            const top=logicalTop(),height=viewport(),start=locate(Math.max(0,top-overscan*32)),desired=[];
            let y=start.top;
            for(let block=start.block;block<blocks.length && y<top+height+overscan*32;block++){
                const item=blocks[block];
                for(let row=block===start.block?start.row:0;row<item.count && y<top+height+overscan*32;row++){
                    const key=block+':'+row;
                    desired.push({key,block:item,index:row});y+=item.rowHeight;
                }
            }
            layer.style.top=(host.scrollTop+start.top-top)+'px';
            const keep=new Set(desired.map(row=>row.key));
            for(const [key,node] of rows)if(!keep.has(key)){retainFocus(node);node.remove();rows.delete(key);}
            for(let index=0;index<desired.length;index++){
                const item=desired[index];let node=rows.get(item.key);
                if(!node){node=item.block.renderRow(item.index);Object.assign(node.style,{height:item.block.rowHeight+'px',boxSizing:'border-box',flex:'none'});rows.set(item.key,node);}
                if(layer.children[index]!==node)layer.insertBefore(node,layer.children[index] || null);
            }
            width=Math.max(width,layer.scrollWidth || 0);if(width)container.style.minWidth=width+'px';
        }
        function schedule(){if(disposed || frame!==null)return;frame=win.requestAnimationFrame(()=>{frame=null;render();});}
        function wheel(event){
            if(scale()===1 || event.ctrlKey || event.shiftKey || Math.abs(event.deltaX)>Math.abs(event.deltaY))return;
            const current=logicalTop(),delta=event.deltaY*(event.deltaMode===1?19.2:event.deltaMode===2?viewport():1);
            const next=Math.max(0,Math.min(Math.max(0,total-viewport()),current+delta));
            if(next===current)return;event.preventDefault();scrollTo(next);render();
        }
        function keydown(event){
            if(event.target!==host || event.altKey || event.shiftKey)return;
            let next;
            if(event.key==='Home')next=0;
            else if(event.key==='End')next=total;
            else if(!event.ctrlKey && !event.metaKey && event.key==='ArrowDown')next=logicalTop()+19.2;
            else if(!event.ctrlKey && !event.metaKey && event.key==='ArrowUp')next=logicalTop()-19.2;
            else if(!event.ctrlKey && !event.metaKey && event.key==='PageDown')next=logicalTop()+viewport();
            else if(!event.ctrlKey && !event.metaKey && event.key==='PageUp')next=logicalTop()-viewport();
            else return;
            event.preventDefault();scrollTo(next);render();
        }
        host.addEventListener('scroll',schedule,{passive:true});host.addEventListener('wheel',wheel,{passive:false});host.addEventListener('keydown',keydown);
        const observer=win.ResizeObserver?new win.ResizeObserver(schedule):null;observer?.observe(host);
        return {
            setBlocks(next,options={}){
                if(disposed)return;
                const previous=logicalTop();blocks=next.filter(block=>block.count>0);ends=[];total=0;
                for(const block of blocks){total+=block.count*block.rowHeight;ends.push(total);}
                physical=Math.min(total,MAX_HEIGHT);container.style.height=physical+'px';
                retainFocus(layer);rows.clear();layer.replaceChildren();if(container.parentNode!==host)host.replaceChildren(container);
                scrollTo(options.scrollTop ?? previous);render();
            },
            refresh:render,
            revealLine(side,line){
                const key=side==='old'?'oldLine':'newLine';
                const i=blocks.findIndex(block=>block[key]!=null && line>=block[key] && line<block[key]+block.count);
                if(i<0)return false;
                const block=blocks[i],top=(i?ends[i-1]:0)+(line-block[key])*block.rowHeight;
                scrollTo(top-viewport()/2+block.rowHeight/2);render();return true;
            },
            dispose(){
                if(disposed)return;disposed=true;if(frame!==null)win.cancelAnimationFrame(frame);
                host.removeEventListener('scroll',schedule);host.removeEventListener('wheel',wheel);host.removeEventListener('keydown',keydown);observer?.disconnect();
                rows.clear();if(container.parentNode===host)container.remove();
                if(originalTabIndex===null)host.removeAttribute('tabindex');else host.setAttribute('tabindex',originalTabIndex);
            }
        };
    }
    root.ChatDiffVirtualizer={create};
    if(typeof module!=='undefined' && module.exports)module.exports=root.ChatDiffVirtualizer;
})(typeof window!=='undefined'?window:globalThis);
