(function(root){
    'use strict';
    const endpoint='/browser/clear-data';
    const ranges={lastHour:'过去 1 小时',lastDay:'过去 24 小时',lastWeek:'过去 7 天',lastMonth:'过去 4 周',allTime:'全部时间'};
    const labels={history:'浏览历史记录',siteData:'Cookie 和站点数据',cache:'缓存的图片和文件',downloads:'下载历史记录',formData:'自动填充表单数据',siteSettings:'站点设置'};
    const subscribers=new Set();

    function summary(key,item){
        if(!item?.supported)return item?.reason || '此时间范围暂不支持';
        if(key==='history' && Number.isSafeInteger(item.count)){
            if(!item.count)return '未访问任何网站';
            return item.firstSite?'来自 '+item.firstSite+(item.count>1?' + '+(item.count-1)+' 个网站':''):item.count+' 个网站';
        }
        if(key==='downloads' && Number.isSafeInteger(item.count))return item.count?item.count+' 次下载':'无下载记录';
        return item.detail || '';
    }

    // Mounted history panels in different browser profiles share the server's owner revision.
    function watch({api,owner,type,reload}){
        if(api.status?.capabilities?.browser_clear_data!==true)return ()=>{};
        const identity=owner(),abort=new root.AbortController();
        let revision=null,loaded=0,retry;
        async function apply(response){
            if(abort.signal.aborted || owner()!==identity || !Number.isSafeInteger(response?.revision))return;
            revision=Math.max(revision??0,response.revision);
            const next=type==='downloads'?(response.downloadsRevision??response.revision):response.revision;
            if(next>loaded){loaded=next;await reload();}
        }
        const observer={identity,apply};
        subscribers.add(observer);
        async function follow(){
            try{
                while(!abort.signal.aborted && owner()===identity){
                    const suffix=revision===null?'':'?after='+revision;
                    const response=await api.call(endpoint+'/version'+suffix,{signal:abort.signal});
                    if(!Number.isSafeInteger(response?.revision))return;
                    await apply(response);
                }
            }catch{
                if(!abort.signal.aborted && owner()===identity)retry=root.setTimeout(follow,2500);
            }
        }
        void follow();
        return ()=>{abort.abort();root.clearTimeout(retry);subscribers.delete(observer);};
    }

    function open({api,owner,trigger}){
        const doc=trigger.ownerDocument,identity=owner(),parent=trigger.closest('dialog');
        if(!identity || !trigger.isConnected || doc.querySelector('dialog.wb-clear-data[open]'))return;
        const el=(tag,text)=>{const node=doc.createElement(tag);if(text)node.textContent=text;return node;};
        const button=(text,click)=>{const node=el('button',text);node.type='button';node.addEventListener('click',click);return node;};
        const dialog=el('dialog'),title=el('h2','清除浏览数据'),period=el('div'),types=el('div'),actions=el('div'),status=el('p');
        const scope=el('p');scope.className='wb-clear-scope';scope.hidden=true;
        dialog.className='wb-clear-data';dialog.setAttribute('aria-label',title.textContent);
        period.className='wb-clear-period';period.setAttribute('role','group');period.setAttribute('aria-label','时间范围');
        status.setAttribute('role','status');actions.className='wb-clear-actions';
        let timeRange='lastHour',busy=false,ready=false,sequence=0;
        const choices={},preferred=new Set(['history','siteData','cache','downloads']);
        const cancel=button('取消',()=>{if(!busy)dialog.close();});
        const confirm=button('删除数据',submit);actions.append(cancel,confirm);
        for(const [key,label] of Object.entries(ranges)){
            const control=button(label,()=>{if(!busy && key!==timeRange){timeRange=key;void load();}});
            control.dataset.range=key;period.append(control);
        }
        for(const [key,label] of Object.entries(labels)){
            const row=el('label'),copy=el('span'),name=el('span',label),hint=el('small'),input=el('input');
            input.type='checkbox';input.setAttribute('aria-label',label);row.append(input,copy);copy.append(name,hint);types.append(row);
            choices[key]={input,hint,supported:false};
            input.addEventListener('change',()=>{if(input.checked)preferred.add(key);else preferred.delete(key);paint();});
        }
        function current(){return dialog.open && owner()===identity && trigger.isConnected;}
        function paint(){
            for(const control of period.children){
                control.setAttribute('aria-pressed',String(control.dataset.range===timeRange));control.disabled=busy;
            }
            for(const [key,entry] of Object.entries(choices)){
                entry.input.checked=entry.supported && preferred.has(key);
                entry.input.disabled=busy || !ready || !entry.supported;
            }
            cancel.disabled=busy;
            confirm.disabled=busy || !ready || !Object.values(choices).some(entry=>entry.input.checked);
        }
        function onStorage(){if(owner()!==identity)dialog.close();}
        function parentClosed(){dialog.close();}
        function message(text){status.textContent=text;status.hidden=!text;}
        async function load(){
            const ticket=++sequence;
            ready=false;scope.hidden=true;
            for(const entry of Object.values(choices)){entry.supported=false;entry.hint.textContent='';}
            paint();message('正在读取浏览数据…');
            try{
                const response=await api.call(endpoint+'?timeRange='+timeRange);
                if(!current() || ticket!==sequence)return;
                for(const [key,entry] of Object.entries(choices)){
                    const item=response.types?.[key];
                    entry.supported=item?.supported===true;
                    entry.hint.textContent=summary(key,item);
                }
                const local=[['history','浏览历史'],['downloads','下载历史']].filter(([key])=>response.types?.[key]?.scope==='workbench');
                scope.textContent=(local.length?local.map(([,label])=>label).join('和')+'的清除范围为工作台记录。':'')+'下载文件和聊天附件会保留。';
                scope.hidden=false;
                ready=true;paint();message('');
            }catch(error){
                if(!current() || ticket!==sequence)return;
                message(error.message || '无法读取浏览数据。');status.append(button('重试',load));
            }
        }
        async function submit(){
            if(!current() || busy || !ready || confirm.disabled)return;
            const dataTypes=Object.keys(choices).filter(key=>choices[key].input.checked);
            busy=true;paint();message('正在清除浏览数据…');
            try{
                const response=await api.call(endpoint,{method:'POST',body:{timeRange,dataTypes}});
                if(!current())return;
                await Promise.all([...subscribers].filter(s=>s.identity===identity).map(s=>s.apply(response)));
                if(current())dialog.close();
            }catch(error){if(current())message(error.message || '无法清除浏览数据。');}
            finally{busy=false;if(current())paint();}
        }
        dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
        dialog.addEventListener('close',()=>{
            sequence++;root.removeEventListener('storage',onStorage);parent?.removeEventListener('close',parentClosed);
            dialog.remove();if(trigger.isConnected && owner()===identity)trigger.focus();
        },{once:true});
        parent?.addEventListener('close',parentClosed);root.addEventListener('storage',onStorage);
        dialog.append(title,period,types,scope,status,actions);doc.body.append(dialog);dialog.showModal();
        period.firstElementChild.focus();void load();
    }
    root.WorkbenchBrowserClearData={open,watch};
})(typeof window!=='undefined'?window:globalThis);
