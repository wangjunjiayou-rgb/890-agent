export function marketSearchToolbar({element,button},{tabs,label,closeLabel='关闭搜索',actions=[],onInput,onSearch,delay=250,submitOnEnter=false}){
    const bar=element('div','market-search-bar'),tools=element('div','market-search-tools'),field=element('div','market-search-field');
    const input=element('input'),glyph=element('i');
    const find=button('',()=>toggle(true),'search'),close=button('',()=>toggle(false),'x');
    find.setAttribute('aria-label',label);find.title=label;find.setAttribute('aria-expanded','false');
    close.setAttribute('aria-label',closeLabel);close.title=closeLabel;input.type='search';input.placeholder='搜索...';input.setAttribute('aria-label',label);
    tabs.classList.add('market-search-tabs');glyph.dataset.lucide='search';glyph.setAttribute('aria-hidden','true');
    field.inert=true;field.setAttribute('aria-hidden','true');field.append(glyph,input,close);tools.append(tabs,find,...actions);bar.append(tools,field);
    let timer,composing=false;
    function cancelPending(){clearTimeout(timer);}
    function apply(){cancelPending();onSearch(input.value.trim());}
    function schedule(){cancelPending();if(!composing)timer=setTimeout(apply,delay);}
    function toggle(open){
        bar.classList.toggle('searching',open);find.setAttribute('aria-expanded',String(open));
        tools.inert=open;field.inert=!open;tools.setAttribute('aria-hidden',String(open));field.setAttribute('aria-hidden',String(!open));
        if(open){input.focus();return;}
        composing=false;input.value='';apply();find.focus();
    }
    input.oninput=()=>{onInput?.(input.value);schedule();};
    input.addEventListener('compositionstart',()=>{composing=true;cancelPending();});
    input.addEventListener('compositionend',()=>{composing=false;schedule();});
    field.onkeydown=e=>{
        e.stopPropagation();if(e.isComposing || composing)return;
        if(e.key==='Escape'){e.preventDefault();toggle(false);}
        if(e.key==='Enter' && e.target===input){e.preventDefault();if(submitOnEnter)apply();}
    };
    return {bar,input,cancelPending};
}
