(() => {
    'use strict';
    const host = document.getElementById('storageManagerRoot');
    const categories = {input:'参考与附件',uploads:'上传素材',output:'生成结果',library:'收藏',exports:'画布导出',reports:'跨境报告',previews:'预览缓存',attachments:'文档缓存',local_agent_artifacts:'智能助手成果'};
    const state = {view:'maintenance',q:'',items:[],total:0,hasMore:false,loading:false,loaded:false,selected:'',scroll:0};
    let controller = null, sequence = 0, searchTimer = null, pollTimer = null, restoreCount = 0, activating = null;
    const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
    const size = value => { const n = Number(value) || 0; return n >= 1073741824 ? `${(n/1073741824).toFixed(2)} GB` : n >= 1048576 ? `${(n/1048576).toFixed(1)} MB` : `${Math.ceil(n/1024)} KB`; };
    const icons = () => window.lucide?.createIcons?.({root:host});
    function notice(message, error=false) {
        const target = host.querySelector('[data-storage-notice]');
        if(target) {target.textContent = message; target.setAttribute('role',error ? 'alert' : 'status');}
    }
    async function api(path, options={}) {
        const response = await fetch('/api/storage/' + path, options);
        const value = await response.json();
        if(!response.ok) throw new Error(typeof value.detail === 'string' ? value.detail : '操作失败，请重试');
        return value;
    }
    const post = (path, payload={}) => api(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
    function confirmAction(title, message, permanent=false) {
        return new Promise(resolve => {
            const dialog = document.createElement('dialog');
            dialog.className = 'storage-dialog';
            dialog.innerHTML = `<h3>${esc(title)}</h3><p>${esc(message)}</p>${permanent ? '<label>输入“清空”确认<input autocomplete="off" aria-label="输入清空确认"></label>' : ''}<div class="storage-actions"><button class="asset-btn" data-cancel>取消</button><button class="asset-btn danger" data-confirm ${permanent ? 'disabled' : ''}>${permanent ? '彻底清空' : '确认'}</button></div>`;
            document.body.append(dialog);
            const finish = ok => {dialog.close();dialog.remove();resolve(ok);};
            dialog.querySelector('[data-cancel]').onclick = () => finish(false);
            dialog.querySelector('[data-confirm]').onclick = () => finish(true);
            dialog.querySelector('input')?.addEventListener('input',event => {dialog.querySelector('[data-confirm]').disabled=event.target.value !== '清空';});
            dialog.addEventListener('cancel',event => {event.preventDefault();finish(false);});
            dialog.showModal();
        });
    }
    function initialize() {
        if(host.dataset.ready) return;
        host.dataset.ready = '1';
        host.innerHTML = `<div class="storage-summary"><div><h2>存储管理</h2><p data-storage-usage>正在读取占用情况…</p></div><div class="storage-actions"><button class="asset-btn" data-storage-action="refresh"><i data-lucide="refresh-cw"></i>刷新</button><button class="asset-btn" data-storage-action="close" aria-label="关闭存储管理"><i data-lucide="x"></i>关闭</button></div></div>
            <div class="storage-toolbar"><div class="storage-switch"><button data-storage-view="maintenance">存储维护</button><button data-storage-view="missing">缺失素材</button><button data-storage-view="trash">回收站</button></div><input type="search" data-storage-search aria-label="搜索缺失或回收文件" placeholder="搜索文件名" hidden></div>
            <p class="storage-note" data-storage-notice role="status" aria-live="polite"></p><div class="storage-actions" data-storage-trash-actions hidden><button class="asset-btn danger" data-storage-action="empty-trash">清空回收站</button></div><div class="storage-file-grid" data-storage-grid></div><button class="asset-btn storage-more" data-storage-action="more" hidden>加载更多</button><section class="storage-detail" data-storage-detail hidden aria-live="polite"></section>
            <section class="storage-advanced" data-storage-maintenance><h3>缓存与目录</h3><p>预览和文档解析缓存可随时清理，下次使用时自动重建。原始图片、音轨、生成结果和收藏由你决定何时删除。</p><p>手动删除文件后，历史作品中的引用会显示为缺失，可在“缺失素材”中重新关联。下次上传、生成或导出会自动创建需要的目录。</p><div class="storage-actions"><button class="asset-btn" data-storage-action="clear-cache">清理可再生缓存</button></div><details><summary>旧版目录整理</summary><p>仅在升级后仍有旧目录素材时使用，原作品链接保持有效。</p><button class="asset-btn" data-storage-action="migration">整理旧版素材目录</button></details></section><p class="storage-job" data-storage-job></p>`;
        host.addEventListener('click', event => handleClick(event).catch(error => notice(error.message,true)));
        host.querySelector('[data-storage-search]').addEventListener('input',event => {
            state.q = event.target.value; clearTimeout(searchTimer);
            searchTimer = setTimeout(()=>refresh(true),250); window.StudioSession?.schedule();
        });
        host.addEventListener('close',()=>{controller?.abort();clearTimeout(searchTimer);clearTimeout(pollTimer);state.loading=false;window.StudioSession?.schedule();});
        host.addEventListener('scroll',()=>{state.scroll=host.scrollTop;window.StudioSession?.schedule();},{passive:true});
        updateControls(); icons();
    }
    function updateControls() {
        host.querySelectorAll('[data-storage-view]').forEach(button=>button.classList.toggle('active',button.dataset.storageView===state.view));
        const maintenance=state.view==='maintenance';
        const search=host.querySelector('[data-storage-search]');
        search.value=state.q;search.hidden=maintenance;
        host.querySelector('[data-storage-grid]').hidden=maintenance;
        host.querySelector('[data-storage-maintenance]').hidden=!maintenance;
        host.querySelector('[data-storage-trash-actions]').hidden=state.view !== 'trash';
    }
    function card(item) {
        const trash = state.view === 'trash', missing=state.view === 'missing';
        const icon = item.kind==='video' ? 'video' : item.kind==='audio' ? 'music' : item.kind==='image' ? 'image' : 'file-text';
        return `<article class="storage-file-card" data-storage-id="${esc(item.id)}"><div class="storage-file-body"><p class="storage-file-title" title="${esc(item.name)}"><i data-lucide="${missing ? 'file-warning' : icon}"></i>${esc(item.name)}</p><p class="storage-file-meta">${missing ? `${item.references?.length || 0} 处引用 · 文件缺失` : `${esc(categories[item.category] || '回收站')} · ${size(item.bytes)}`}</p><div class="storage-file-buttons"><button class="asset-btn" data-storage-item="${esc(item.id)}">${missing ? '定位引用' : '查看详情'}</button>${trash ? `<button class="asset-btn" data-storage-restore="${esc(item.id)}">恢复</button>` : `<button class="asset-btn" data-storage-relink="${esc(item.id)}">重新关联</button>`}</div></div></article>`;
    }
    async function refresh(force=false, append=false) {
        initialize();
        if(state.loaded && !force && !append) return;
        if(append && state.loading) return;
        controller?.abort();controller=new AbortController();
        const signal=controller.signal, round=++sequence, offset=append ? state.items.length : 0;
        state.loading=true; updateControls();
        host.querySelector('[data-storage-action="more"]').disabled=true;
        host.querySelector('[data-storage-action="more"]').hidden=true;
        host.querySelector('[data-storage-detail]').hidden=true;
        if(state.view==='maintenance') {
            state.items=[];state.hasMore=false;state.loaded=true;notice('');
            await updateUsage();state.loading=false;return;
        }
        notice(append ? '正在加载更多…' : '正在读取素材…');
        try {
            const params=new URLSearchParams({offset:String(offset),limit:'60',q:state.q});
            let result;
            if(state.view==='trash') {
                const all=await api('trash',{signal});
                const filtered=(all.items||[]).filter(item=>!state.q || item.name.toLowerCase().includes(state.q.toLowerCase()));
                result={items:filtered.slice(offset,offset+60),total:filtered.length,has_more:offset+60<filtered.length};
            } else {
                result=await api(`missing?${params}`,{signal});
            }
            if(round!==sequence) return;
            const incoming=result.items||[];
            state.items=append ? [...state.items,...incoming] : incoming;
            state.total=result.total||0;state.hasMore=Boolean(result.has_more);state.loaded=true;
            const grid=host.querySelector('[data-storage-grid]');
            if(append) grid.insertAdjacentHTML('beforeend',incoming.map(card).join(''));
            else {
                grid.innerHTML=incoming.map(card).join('');
                if(!incoming.length) {
                    const filtered=Boolean(state.q);
                    grid.innerHTML=`<div class="storage-empty"><strong>${filtered ? '没有匹配的素材' : state.view==='trash' ? '回收站是空的' : '引用的素材都在'}</strong><p>${filtered ? '试试其他关键词，或清除筛选查看所有内容。' : state.view==='missing' ? '删除文件后，可在这里找到受影响的作品并重新关联。' : '在工作台移入回收站的文件会显示在这里。'}</p>${filtered ? '<button class="asset-btn" data-storage-action="reset">清除筛选</button>' : ''}</div>`;
                }
                host.querySelector('[data-storage-detail]').hidden=true;
            }
            const more=host.querySelector('[data-storage-action="more"]');
            more.hidden=!state.hasMore;more.disabled=false;more.textContent=`已显示 ${state.items.length} / ${state.total}，加载更多`;
            notice(`找到 ${state.total} 个${state.view==='missing' ? '缺失素材' : state.view==='trash' ? '回收文件' : '素材'}。`);
            icons();
            if(!append) await updateUsage();
        } catch(error) {if(error.name!=='AbortError' && round===sequence) notice(error.message,true);}
        finally {if(round===sequence) state.loading=false;}
    }
    async function updateUsage() {
        try {
            const usage=await api('usage');
            host.querySelector('[data-storage-usage]').innerHTML=`素材占用 <strong>${size(usage.bytes)}</strong>　回收站 ${size(usage.trash_bytes)}　磁盘剩余 ${size(usage.free_bytes)}`;
        } catch(error) {notice(error.message,true);}
    }
    async function showDetails(item) {
        state.selected=item.id;
        const panel=host.querySelector('[data-storage-detail]');panel.hidden=false;
        panel.innerHTML=`<h3>${esc(item.name)}</h3><p>正在查找引用…</p>`;
        const refs=state.view==='trash' ? item.references||[] : item.references || (await api('refs?url='+encodeURIComponent(item.url))).references || [];
        if(state.selected!==item.id) return;
        const links=refs.map(ref=>`<li>${esc(({canvas:'画布',chat:'对话',history:'历史记录',singer:'歌手工坊 A','singer-b':'歌手工坊 B',library:'收藏',draft:'未发送草稿',report:'跨境报告'})[ref.kind]||'作品')} · ${esc(ref.label)}${ref.kind==='canvas' ? ` <a href="/static/canvas.html?id=${encodeURIComponent(ref.id)}" target="_blank" rel="noopener">打开画布</a>` : ''}</li>`).join('');
        panel.innerHTML=`<h3>${esc(item.name)}</h3><p><code>${esc(item.url||item.source||item.relative_path||'')}</code></p><p>${refs.length ? `被 ${refs.length} 处内容引用。移除某处记录时，其他作品仍可使用该文件。` : '当前未发现作品引用。'}</p>${links ? `<ul>${links}</ul>` : ''}`;
        panel.scrollIntoView({block:'nearest',behavior:'smooth'});window.StudioSession?.schedule();
    }
    async function relink(item) {
        const input=document.createElement('input');input.type='file';
        input.onchange=async()=>{
            const file=input.files?.[0];if(!file) return;
            try {
                notice('正在保存替代素材…');
                const saved=await window.StudioSession.persistFile(file);
                await post('relink',{url:item.url,replacement_url:saved.url});
                await refresh(true);notice('已重新关联，原作品链接继续有效。');
            } catch(error){notice(error.message,true);}
        };
        input.click();
    }
    async function handleClick(event) {
        const target=event.target.closest('button');if(!target) return;
        if(target.dataset.storageView) {state.view=target.dataset.storageView;state.loaded=false;state.q='';await refresh(true);window.StudioSession?.schedule();return;}
        const id=target.dataset.storageItem||target.dataset.storageRestore||target.dataset.storageRelink;
        const item=state.items.find(value=>value.id===id);
        if(target.dataset.storageItem&&item) {await showDetails(item);return;}
        if(target.dataset.storageRestore&&item){await post('trash/restore',{id:item.id});await refresh(true);notice('已恢复素材。');return;}
        if(target.dataset.storageRelink&&item){await relink(item);return;}
        const action=target.dataset.storageAction;
        if(action==='more'){await refresh(false,true);return;}
        if(action==='refresh'){await refresh(true);return;}
        if(action==='reset'){state.q='';await refresh(true);return;}
        if(action==='close'){host.close();return;}
        if(action==='clear-cache'){
            if(!await confirmAction('清理可再生缓存','只清理预览、文档解析和已结束的导出缓存。原始图片、音轨、生成结果与收藏保留。'))return;
            const result=await post('cache/clear');await refresh(true);notice(`已释放 ${size(result.removed_bytes)} 缓存空间。`);return;
        }
        if(action==='empty-trash'){
            const all=await api('trash');if(!all.items?.length){notice('回收站已经是空的。');return;}
            if(!await confirmAction('彻底清空回收站',`将永久删除回收站中的 ${all.items.length} 个文件，之后无法恢复。`,true))return;
            await post('trash/purge',{ids:all.items.map(value=>value.id)});await refresh(true);return;
        }
        if(action==='migration'){
            const check=await api('preflight');
            if(!check.files){notice('旧版素材目录已经整理完毕。');return;}
            if(check.active_tasks?.length){notice('请等待当前任务完成后整理。',true);return;}
            if(!check.has_space){notice('剩余磁盘空间不足，现有素材保持原状。',true);return;}
            if(!await confirmAction('整理旧版素材',`将 ${check.files} 个文件（${size(check.bytes)}）统一放入用户数据目录。完成校验后清理旧副本，作品链接保持有效。`))return;
            await post('migrate');pollMigration();return;
        }
    }
    async function pollMigration() {
        clearTimeout(pollTimer);
        try {
            const result=await api('status');
            const line=host.querySelector('[data-storage-job]');host.querySelector('details').open=true;
            line.textContent=result.phase==='completed' ? '素材整理完成，原链接保持有效。' : result.error || `正在整理 ${result.migrated_files||0} / ${result.total_files||0}`;
            if(['failed','cancelled','completed','interrupted'].includes(result.phase)){await refresh(true);return;}
            pollTimer=setTimeout(pollMigration,1000);
        } catch(error){notice(error.message,true);}
    }
    window.StoragePanel={
        open(){
            initialize();
            if(!host.open)host.showModal();
            if(activating) return activating;
            const scroll = state.scroll;
            activating = (async()=>{
                await refresh(true);
                while(state.items.length < restoreCount && state.hasMore) await refresh(false,true);
                restoreCount = 0;
                if(scroll) host.scrollTop = scroll;
            })().finally(()=>{activating=null;});
            return activating;
        },
        refresh(force=true){return refresh(force);},
        snapshot(){return {view:state.view,q:state.q,scroll:host.scrollTop,selected:state.selected,count:state.items.length};},
        restore(value){
            if(!value)return;
            for(const key of ['q','selected']) if(typeof value[key]==='string')state[key]=value[key];
            state.view=['missing','trash'].includes(value.view)?value.view:'maintenance';
            if(state.view==='maintenance')state.q='';
            state.scroll=Math.max(0,Number(value.scroll)||0);restoreCount=Math.min(5000,Number(value.count)||0);state.loaded=false;
        },
        isBusy(){return false;}
    };
    async function loadDirectoryLocation(){
        const location=document.getElementById('assetDataLocation');
        const path=document.getElementById('assetDataPath');
        const copy=document.getElementById('assetDataPathCopy');
        if(!location||!path||!copy)return;
        try {
            const status=await api('status');
            if(!status.root)return;
            path.textContent=status.root;path.title=status.root;location.hidden=false;
            copy.addEventListener('click',async()=>{
                const message=document.getElementById('assetStatus');
                try {await navigator.clipboard.writeText(status.root);if(message)message.textContent='已复制用户数据文件夹路径';}
                catch(_){if(message)message.textContent='未能复制，可选中目录路径手动复制';}
            });
        } catch(_) {}
    }
    loadDirectoryLocation();
})();
