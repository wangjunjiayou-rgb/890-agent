(function(root){
    'use strict';
    const endpoint='/mcp/viewers/preferences';
    const hasChoices=prefs=>!!prefs && (Object.keys(prefs.extensions).length>0 || Object.keys(prefs.origins).length>0);
    function matchesOrigin(pattern,origin){
        if(!root.URLPattern)return false;
        try{
            const p=new root.URLPattern(pattern);
            return new root.URLPattern({protocol:p.protocol,hostname:p.hostname,port:p.port}).test(origin);
        }catch(_){return false;}
    }
    function mount(section,{context,ui,isCurrent,onPreferences}){
        const doc=section.ownerDocument;
        const body=doc.createElement('div');section.append(body);
        let scope='',sequence=0,prefs=null,configRevision='',servers=[],viewers=[],loading=false,failed=false,saveError='',saving=false;
        function element(tag,cls,text){
            const node=doc.createElement(tag);
            if(cls)node.className=cls;
            if(text)node.textContent=text;
            return node;
        }
        function still(ticket){return ticket===sequence && isCurrent() && context()?.key===scope;}
        function action(text,click){
            const b=element('button','agent-settings-button',text);b.type='button';b.addEventListener('click',click);return b;
        }
        function group(name,description){
            const box=element('div','agent-settings-card');
            body.append(element('h3','',name),element('p','agent-settings-note',description),box);return box;
        }
        function choice(box,key,options,value,kind){
            const row=element('div','agent-settings-row'),label=element('span','agent-settings-row-title',key);
            const select=element('select','agent-settings-select');
            select.setAttribute('aria-label',key);select.dataset.viewerKey=key;
            const encoded=JSON.stringify(value);
            function option(text,val){
                const node=element('option','',text);node.value=JSON.stringify(val);select.append(node);return node;
            }
            if(!options.some(o=>JSON.stringify(o.value)===encoded)){
                const missing=option(kind==='origin'?ui('不可用','Unavailable'):ui('未设置','Not set'),value);
                missing.disabled=true;
            }
            for(const o of options)option(o.title,o.value);
            select.value=encoded;select.disabled=loading || saving || !options.length;
            select.addEventListener('change',()=>save(kind,key,JSON.parse(select.value)));
            const controls=element('div','agent-settings-inline-actions');
            controls.append(select);
            if(kind==='origin'){
                const remove=action(ui('移除','Remove'),()=>save(kind,key,null));remove.disabled=saving;
                remove.setAttribute('aria-label',ui('移除 '+key+' 的 URL 查看器','Remove URL viewer for '+key));controls.append(remove);
            }
            row.append(label,controls);box.append(row);
            root.StudioSelect?.enhance(select)?.refresh();
        }
        function paint(){
            const focus=doc.activeElement,focused=body.contains(focus)?focus.closest('.agent-settings-row')?.querySelector('select')?.dataset.viewerKey:null;
            for(const sel of body.querySelectorAll('select'))root.StudioSelect?.enhance(sel)?.destroy();
            body.replaceChildren();
            if(prefs){
                const ext=Object.keys(prefs.extensions).sort((a,b)=>a.localeCompare(b));
                if(ext.length){
                    const g=group(ui('文件','Files'),ui('选择用于打开特定扩展名文件的插件。','Choose a plugin to open files with a particular extension.'));
                    for(const key of ext){
                        const options=viewers.filter(v=>v.extensions.some(suffix=>key.endsWith(suffix))).map(v=>({title:v.title,value:[v.server_id,v.tool_name]}));
                        options.sort((a,b)=>a.title.localeCompare(b.title));options.unshift({title:ui('内置','Built-in'),value:'default'});
                        choice(g,key,options,prefs.extensions[key],'extension');
                    }
                }
                const origins=Object.keys(prefs.origins).sort();
                if(origins.length){
                    const g=group(ui('网址','URLs'),ui('选择用于打开特定来源链接的插件。','Choose a plugin to open links from a particular origin.'));
                    for(const key of origins){
                        const options=servers.filter(s=>viewers.some(v=>v.server_id===s.id && v.patterns.some(p=>matchesOrigin(p,key))))
                            .map(s=>({title:s.name,value:s.id})).sort((a,b)=>a.title.localeCompare(b.title));
                        choice(g,key,options,prefs.origins[key],'origin');
                    }
                }
            }
            if(loading || failed || saveError){
                const text=saveError==='conflict'?ui('偏好已在其他窗口更改，请重试并重新选择。','Preferences changed in another window. Retry and select again.'):
                    saveError?ui('无法保存查看器偏好。','Couldn’t save viewer preferences.'):
                    failed?ui('无法加载查看器。','Couldn’t load viewers.'):ui('正在加载查看器…','Loading viewers…');
                const note=element('p','agent-settings-note',text);note.setAttribute('role','status');body.append(note);
                if(!loading)body.append(action(ui('重试','Retry'),load));
            }
            if(focused){const sel=[...body.querySelectorAll('select')].find(node=>node.dataset.viewerKey===focused);if(sel)root.StudioSelect?.enhance(sel)?.trigger?.focus();}
        }
        async function save(kind,key,value){
            const ctx=context();
            if(!ctx || ctx.key!==scope || !isCurrent() || !prefs || saving)return;
            const ticket=sequence;saving=true;saveError='';paint();
            try{
                const data={revision:prefs.revision,kind,key,value};
                if(value!==null && value!=='default')data.config_revision=configRevision;
                const fresh=await ctx.api.call(endpoint,{method:'POST',body:data,refreshToken:false});
                if(!still(ticket))return;
                prefs=fresh;onPreferences(fresh,ctx);
            }catch(error){if(still(ticket))saveError=error.status===409?'conflict':'failed';}
            finally{if(still(ticket)){saving=false;paint();}}
        }
        async function load(){
            const ctx=context(),ticket=++sequence;
            const changed=scope!==ctx?.key;scope=ctx?.key;
            if(changed){prefs=null;viewers=[];servers=[];}
            loading=true;failed=false;saveError='';saving=false;paint();
            if(!ctx){loading=false;paint();return;}
            try{
                const fresh=await ctx.api.call(endpoint);if(!still(ticket))return;
                prefs=fresh;onPreferences(fresh,ctx);
                if(!still(ticket) || !hasChoices(fresh))return;
                const config=await ctx.api.call('/mcp/settings');if(!still(ticket))return;
                configRevision=config.revision;
                servers=config.servers.filter(s=>s.enabled===true);viewers=[];
                const resolved=await Promise.allSettled(servers.map(s=>ctx.api.call('/mcp/settings/'+encodeURIComponent(s.id)+'/viewers',
                    {method:'POST',body:{revision:config.revision,scope:ctx.scope},refreshToken:false})));
                if(!still(ticket))return;
                failed=resolved.some(r=>r.status==='rejected');
                viewers=resolved.flatMap(r=>r.status==='fulfilled'?r.value.viewers:[]);
            }catch(_){if(still(ticket))failed=true;}
            finally{if(still(ticket)){loading=false;paint();}}
        }
        section.refreshSettingsLanguage=paint;
        section.refreshViewerContext=()=>{if(context()?.key!==scope)load();};
        load();
    }
    root.AgentViewerSettings={mount,hasChoices,endpoint,matchesOrigin};
})(window);
