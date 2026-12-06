(function(root,factory){
    'use strict';
    if(typeof module==='object' && module.exports)module.exports=factory;
    else {
        root.StudioSelect=factory(root);
        if(document.currentScript?.hasAttribute('data-auto-enhance')) {
            const start=()=>root.StudioSelect.observe(document);
            if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start,{once:true});else start();
        }
    }
})(typeof window!=='undefined'?window:globalThis,function(root){
    'use strict';
    const doc=root.document,instances=new WeakMap();let current=null,nextId=0;
    const make=(tag,className)=>{const node=doc.createElement(tag);node.className=className;return node;};
    function eligible(select){return select?.tagName==='SELECT' && !select.multiple && select.size<=1 && !select.hasAttribute('data-native-select') && !select.classList?.contains?.('workbench-select-native') && !select.closest?.('.workbench-select-shell');}
    function enhance(select){
        if(instances.has(select))return instances.get(select);
        if(!eligible(select))return null;
        const element=make('span','studio-select'),trigger=make('button','studio-select-trigger'),label=make('span','studio-select-label'),arrow=make('span','studio-select-arrow'),menu=make('div','studio-select-menu');
        const original={tabindex:select.getAttribute('tabindex'),aria:select.getAttribute('aria-hidden'),focus:select.focus,title:select.getAttribute('title')};
        const layout=select.isConnected?root.getComputedStyle?.(select):null;
        const descriptors=new Map();let opened=false,highlight=-1,options=[],rows=[],destroyed=false;
        trigger.type='button';trigger.setAttribute('role','combobox');trigger.setAttribute('aria-haspopup','listbox');trigger.setAttribute('aria-expanded','false');
        menu.id='studio-select-list-'+(++nextId);menu.setAttribute('role','listbox');menu.setAttribute('popover','manual');menu.hidden=true;trigger.setAttribute('aria-controls',menu.id);
        arrow.setAttribute('aria-hidden','true');arrow.innerHTML='<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="m4 6 4 4 4-4"/></svg>';
        if(layout){
            for(const property of ['flexGrow','flexShrink','flexBasis','alignSelf','order','gridColumn','gridRow','marginTop','marginBottom','marginLeft','marginRight'])if(layout[property])element.style[property]=layout[property];
            const available=select.parentElement?.clientWidth || 0,width=Number.parseFloat(layout.width);
            if(select.style.width)element.style.width=select.style.width;
            else if(available && width>=available-24)element.style.width='100%';
            else if(layout.width && layout.width!=='auto')element.style.width=layout.width;
            if(layout.minWidth && layout.minWidth!=='auto')element.style.minWidth=layout.minWidth;
            if(layout.maxWidth && layout.maxWidth!=='none')element.style.maxWidth=layout.maxWidth;
        }
        trigger.append(label,arrow);select.parentNode?.insertBefore(element,select);element.append(select,trigger,menu);
        select.classList.add('studio-select-native');select.setAttribute('tabindex','-1');select.setAttribute('aria-hidden','true');
        function labelText(node){if(node.tagName==='SELECT' || String(node.className || '').split(/\s+/).includes('studio-select'))return '';if(node.nodeType===3 || !node.childNodes)return node.textContent || '';return [...node.childNodes].map(labelText).join(' ');}
        function title(){return select.getAttribute('aria-label') || original.title || select.getAttribute('data-workbench-tooltip') || [...(select.labels || [])].map(labelText).join(' ').trim() || '选择选项';}
        function enabled(index){return options[index] && !options[index].disabled && !options[index].hidden && !options[index].parentElement?.disabled && !options[index].parentElement?.hidden;}
        function mark(index){highlight=index;rows.forEach((row,i)=>row.classList.toggle('is-active',i===index));if(rows[index]){trigger.setAttribute('aria-activedescendant',rows[index].id);rows[index].scrollIntoView?.({block:'nearest'});}else trigger.removeAttribute('aria-activedescendant');}
        function place(){
            if(!opened)return;const rect=trigger.getBoundingClientRect(),zoom=Number.parseFloat(root.getComputedStyle?.(element).zoom)||1;
            const width=Math.min(Math.max(rect.width,200),root.innerWidth-16),height=Math.min(menu.scrollHeight*zoom,320*zoom,root.innerHeight-16);
            const below=root.innerHeight-rect.bottom-8,above=rect.top-8,top=below>=Math.min(height,180) || below>=above?rect.bottom+5:Math.max(8,rect.top-height-5);
            menu.style.width=width/zoom+'px';menu.style.left=Math.max(8,Math.min(rect.left,root.innerWidth-width-8))/zoom+'px';menu.style.top=top/zoom+'px';menu.style.maxHeight=Math.max(60,(top>rect.top?root.innerHeight-top-8:above)/zoom)+'px';
        }
        function close(focus=false){if(!opened)return;opened=false;try{menu.hidePopover?.();}catch(_){}menu.hidden=true;trigger.setAttribute('aria-expanded','false');trigger.removeAttribute('aria-activedescendant');if(current===api)current=null;if(focus && !trigger.disabled)trigger.focus();}
        function refresh(){
            if(destroyed)return;options=[...select.options];label.textContent=options[select.selectedIndex]?.textContent || '请选择';trigger.disabled=select.disabled;trigger.setAttribute('aria-label',title());
            if(select.getAttribute('aria-describedby'))trigger.setAttribute('aria-describedby',select.getAttribute('aria-describedby'));else trigger.removeAttribute('aria-describedby');
            if(select.getAttribute('aria-labelledby')){trigger.setAttribute('aria-labelledby',select.getAttribute('aria-labelledby'));trigger.removeAttribute('aria-label');}else trigger.removeAttribute('aria-labelledby');
            element.hidden=select.hidden || select.style.display==='none' || root.getComputedStyle?.(select).display==='none';trigger.setAttribute('aria-required',String(!!select.required));trigger.setAttribute('aria-invalid',String(select.validity?.valid===false));
            if(!eligible(select)){destroy();return;}if(trigger.disabled || element.hidden)close();
            if(opened){renderOptions();place();}
        }
        function renderOptions(){
            menu.replaceChildren();rows=[];let previousGroup=null;
            options.forEach((option,index)=>{
                const group=option.parentElement?.tagName==='OPTGROUP'?option.parentElement:null;
                if(group && group!==previousGroup){const heading=make('div','studio-select-group');heading.textContent=group.label;menu.append(heading);}previousGroup=group;
                const row=make('div','studio-select-option'),text=make('span','studio-select-option-text'),check=make('span','studio-select-check');row.id=menu.id+'-'+index;row.setAttribute('role','option');row.setAttribute('aria-selected',String(index===select.selectedIndex));row.setAttribute('aria-disabled',String(!enabled(index)));
                row.hidden=option.hidden || !!group?.hidden;text.textContent=option.textContent;check.setAttribute('aria-hidden','true');check.innerHTML='<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="m3 8 3 3 7-7"/></svg>';row.append(text,check);
                row.addEventListener('pointermove',()=>{if(enabled(index))mark(index);});row.addEventListener('click',()=>commit(index));menu.append(row);rows.push(row);
            });mark(enabled(highlight)?highlight:enabled(select.selectedIndex)?select.selectedIndex:options.findIndex((_,i)=>enabled(i)));
        }
        function open(){if(trigger.disabled || element.hidden || destroyed)return;if(current && current!==api)current.close();refresh();opened=true;current=api;highlight=select.selectedIndex;renderOptions();menu.hidden=false;trigger.setAttribute('aria-expanded','true');try{menu.showPopover?.();}catch(_){}place();trigger.focus();}
        function commit(index){
            if(!enabled(index) || select.disabled)return;
            const changed=select.selectedIndex!==index;select.selectedIndex=index;close(true);refresh();
            if(changed){select.dispatchEvent(new root.Event('input',{bubbles:true}));select.dispatchEvent(new root.Event('change',{bubbles:true}));}
            else select.dispatchEvent(new root.Event('studio-select-reselect',{bubbles:true}));
        }
        function step(direction){const valid=options.map((_,index)=>index).filter(enabled);if(!valid.length)return;const position=valid.indexOf(highlight);mark(valid[Math.max(0,Math.min(valid.length-1,position+direction))]);}
        trigger.addEventListener('click',()=>opened?close():open());
        trigger.addEventListener('keydown',event=>{
            if(event.key==='Escape' && opened){event.preventDefault();event.stopPropagation();close(true);return;}
            if(event.key==='Tab'){close();return;}
            if(!['ArrowDown','ArrowUp','Home','End','Enter',' '].includes(event.key))return;
            event.preventDefault();if(!opened){open();if(event.key==='Home')mark(options.findIndex((_,i)=>enabled(i)));else if(event.key==='End')mark(options.findLastIndex((_,i)=>enabled(i)));return;}
            if(event.key==='Enter' || event.key===' ')commit(highlight);else if(event.key==='Home')mark(options.findIndex((_,i)=>enabled(i)));else if(event.key==='End')mark(options.findLastIndex((_,i)=>enabled(i)));else step(event.key==='ArrowDown'?1:-1);
        });
        menu.addEventListener('pointerdown',event=>event.preventDefault());
        const outside=event=>{if(opened && !element.contains(event.target))close();};
        const change=()=>refresh(),form=select.form,reset=()=>Promise.resolve().then(refresh),invalid=event=>{event.preventDefault();refresh();trigger.focus();open();};
        doc.addEventListener('pointerdown',outside);select.addEventListener('change',change);select.addEventListener('invalid',invalid);form?.addEventListener('reset',reset);root.addEventListener?.('resize',place);doc.addEventListener('scroll',place,true);
        const observer=root.MutationObserver?new root.MutationObserver(refresh):null;observer?.observe(select,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['disabled','selected','label','value','hidden','style','class','aria-label','aria-describedby','aria-labelledby','multiple','size','required','data-native-select']});
        for(const name of ['value','selectedIndex','disabled']){
            let prototype=select,descriptor;while(prototype && !descriptor){descriptor=Object.getOwnPropertyDescriptor(prototype,name);prototype=Object.getPrototypeOf(prototype);}
            if(!descriptor?.get || !descriptor?.set || Object.getOwnPropertyDescriptor(select,name)?.configurable===false)continue;
            descriptors.set(name,Object.getOwnPropertyDescriptor(select,name));Object.defineProperty(select,name,{configurable:true,get(){return descriptor.get.call(this);},set(value){descriptor.set.call(this,value);refresh();}});
        }
        select.focus=()=>trigger.focus();
        function destroy(){if(destroyed)return;close();destroyed=true;observer?.disconnect();doc.removeEventListener('pointerdown',outside);select.removeEventListener('change',change);select.removeEventListener('invalid',invalid);form?.removeEventListener('reset',reset);root.removeEventListener?.('resize',place);doc.removeEventListener('scroll',place,true);for(const [name,descriptor]of descriptors){if(descriptor)Object.defineProperty(select,name,descriptor);else delete select[name];}select.focus=original.focus;select.classList.remove('studio-select-native');for(const [name,value]of [['tabindex',original.tabindex],['aria-hidden',original.aria]]){if(value===null)select.removeAttribute(name);else select.setAttribute(name,value);}element.parentNode?.insertBefore(select,element);element.remove();instances.delete(select);}
        const api={element,trigger,refresh,open,close,destroy};instances.set(select,api);refresh();return api;
    }
    function enhanceAll(scope=doc){const found=[...(scope.tagName==='SELECT'?[scope]:[]),...scope.querySelectorAll('select')];return found.map(enhance).filter(Boolean);}
    function observe(scope=doc){enhanceAll(scope);if(!root.MutationObserver)return()=>{};const observer=new root.MutationObserver(records=>{for(const record of records){for(const node of record.addedNodes || [])if(node.nodeType===1)enhanceAll(node);for(const node of record.removedNodes || [])if(node.nodeType===1 && !node.isConnected){for(const select of [...(node.tagName==='SELECT'?[node]:[]),...node.querySelectorAll('select')])instances.get(select)?.destroy();}}});observer.observe(scope,{childList:true,subtree:true});return()=>observer.disconnect();}
    return {enhance,enhanceAll,observe};
});
