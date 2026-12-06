(function(root,factory){
    'use strict';
    if(typeof module==='object' && module.exports)module.exports=factory();
    else root.ChatLocalEnvironments=factory();
})(typeof window!=='undefined'?window:globalThis,function(){
    'use strict';
    const active=new Set(['pending','running']);
    const labels={pending:'等待运行',running:'正在运行',succeeded:'已完成',failed:'执行失败',cancelled:'已取消',unknown:'执行结果待确认'};
    const validRevision=value=>typeof value==='string' && /^sha256:[a-f0-9]{64}$/.test(value);
    function nodes(doc){
        const make=(tag,cls,text)=>{const e=doc.createElement(tag);e.className=cls;if(text!==undefined)e.textContent=text;return e;};
        const button=(text,run)=>{const e=make('button','wt-button',text);e.type='button';e.addEventListener('click',run);return e;};
        return {make,button};
    }
    function chooser({document:doc,host=globalThis,getContext,isCurrent=()=>true,onChange=()=>{}}){
        const {make,button}=nodes(doc),element=make('div','le-chooser'),select=make('select','wt-input'),
            message=make('p','wt-status'),editor=make('details','le-editor'),summary=make('summary','','编辑环境'),
            raw=make('textarea','wt-input le-raw'),path=make('p','wt-description'),save=button('保存',()=>saveConfig()),
            create=button('新建环境',()=>newConfig()),edit=button('编辑环境',()=>openFields(false)),reload=button('重新读取',()=>load(project));
        select.setAttribute('aria-label','本地环境');raw.setAttribute('aria-label','环境 TOML 配置');
        message.setAttribute('role','status');editor.append(summary,path,raw,save,create);
        element.append(select,edit,editor,reload,message);
        let project=null,context=null,ticket=0,writing=false,loading=false,confirmed=false,externalBusy=false,disposed=false,entries=[],documentValue=null,newPath=null,fieldEditor=null;
        const capture=()=>({...getContext()});
        const current=c=>{const n=capture();return !disposed && isCurrent() && c && n && c.owner===n.owner && c.api===n.api && c.projectId===n.projectId && c.contextKey===n.contextKey;};
        const enabled=()=>capture()?.api?.status?.capabilities?.local_environments===true;
        const typed=()=>Boolean(host.ChatLocalEnvironmentEditor && host.ChatEnvironmentIcons);
        function update(){edit.hidden=!typed();editor.hidden=typed();edit.disabled=loading||writing||externalBusy||!documentValue;create.hidden=false;if(typed() && create.parentNode!==element)element.append(create);element.hidden=!enabled()||!isCurrent();select.disabled=loading||writing||externalBusy;save.disabled=loading||writing||externalBusy||!documentValue;create.disabled=loading||writing||externalBusy;raw.disabled=save.disabled;reload.disabled=loading||writing||externalBusy;onChange();}
        function selection(){
            if(!enabled())return undefined;
            if(loading || writing || !confirmed || !current(context) || !project)throw new Error('环境列表尚未确认，请重新读取。');
            if(!select.value)return null;
            const entry=entries.find(e=>e.configPath===select.value);
            if(entry?.type!=='success' || !validRevision(entry.revision))throw new Error('所选环境配置无效，请修正后再创建。');
            return {config_path:entry.configPath,config_revision:entry.revision};
        }
        async function readSelected(){
            const c=context,id=++ticket;documentValue=null;raw.value='';path.textContent='';message.textContent='';update();
            if(!select.value || !current(c))return;
            try{
                const value=await c.api.call('/projects/'+encodeURIComponent(project.id)+'/local-environments/read',{method:'POST',body:{config_path:select.value,project_revision:project.revision}});
                if(id!==ticket || !current(c))return;
                if(value.config_path!==select.value || typeof value.raw!=='string' || !validRevision(value.revision))throw new Error('环境读取结果无法确认。');
                documentValue=value;raw.value=value.raw;path.textContent=value.config_path;
                if(value.environment?.type==='error')message.textContent=value.environment.error?.message || '环境配置无法解析。';
            }catch(error){if(id===ticket && current(c))message.textContent=error.message;}
            finally{if(id===ticket && current(c))update();}
        }
        select.addEventListener('change',()=>{readSelected();onChange();});
        async function load(next,selected){
            project=next;context=capture();const c=context,id=++ticket;entries=[];documentValue=null;select.replaceChildren();loading=true;confirmed=false;message.textContent='正在读取本地环境…';update();
            if(!enabled() || !project){loading=false;message.textContent='';update();return;}
            try{
                const value=await c.api.call('/projects/'+encodeURIComponent(project.id)+'/local-environments');
                if(id!==ticket || !current(c))return;
                if(value.project_id!==project.id || !Number.isSafeInteger(value.project_revision) || project.revision!==undefined && value.project_revision!==project.revision || !Array.isArray(value.environments))throw new Error('项目版本已改变，请刷新工作树列表。');
                project={...project,revision:value.project_revision};confirmed=true;newPath=value.new_config_path;
                entries=value.environments;
                const none=make('option','','无环境');none.value='';select.append(none);
                for(const entry of entries){
                    const option=make('option','',(entry.environment?.name || entry.configPath)+(entry.inherited?'（继承）':'')+(entry.type==='error'?'（配置错误）':''));
                    option.value=entry.configPath;select.append(option);
                }
                select.value=entries.some(e=>e.configPath===selected)?selected:'';
                message.textContent='';
            }catch(error){if(id===ticket && current(c))message.textContent=error.message;}
            finally{if(id===ticket && current(c)){loading=false;update();}}
            if(id===ticket && current(c) && select.value)await readSelected();
        }
        function openFields(creating){
            if(writing || externalBusy || !confirmed || !current(context) || !typed() || fieldEditor?.dialog.open)return;
            const c=context,p={...project},configPath=creating?newPath:select.value;if(!configPath)return;
            fieldEditor=host.ChatLocalEnvironmentEditor.create({document:doc,defaultName:p.name || '本地环境',
                isCurrent:()=>current(c),load:()=>c.api.call('/projects/'+encodeURIComponent(p.id)+'/local-environments/read',{method:'POST',body:{config_path:configPath,project_revision:p.revision}}),
                save:payload=>c.api.call('/projects/'+encodeURIComponent(p.id)+'/local-environments/save',{method:'POST',body:{project_revision:p.revision,config_path:configPath,...payload},refreshToken:false}),
                onSaved:async()=>{if(current(c))await load(p,configPath);}
            });
        }
        function newConfig(){if(typed())return openFields(true);if(writing || externalBusy || !confirmed || !current(context) || typeof newPath!=='string')return;documentValue={config_path:newPath,revision:null};path.textContent=newPath;raw.value='version = 1\nname = "新环境"\n\n[setup]\nscript = ""\n';editor.open=true;update();}
        async function saveConfig(){
            if(!documentValue || writing || externalBusy || !current(context))return;
            const c=context,id=++ticket,previous=documentValue;writing=true;update();
            try{
                const value=await c.api.call('/projects/'+encodeURIComponent(project.id)+'/local-environments/save',{method:'POST',body:{project_revision:project.revision,config_path:previous.config_path,expected_revision:previous.revision,raw:raw.value},refreshToken:false});
                if(id!==ticket || !current(c))return;
                if(value.type==='conflict')throw new Error('配置已在其他位置修改。当前编辑内容已保留，请重新读取后合并。');
                if(value.type!=='success' || typeof value.config_path!=='string')throw new Error('保存结果待确认，请重新读取。');
                writing=false;await load(project,value.config_path);editor.open=true;
            }catch(error){if(id===ticket && current(c))message.textContent=error.message;}
            finally{writing=false;if(current(c))update();}
        }
        update();
        return {element,load,selection,setBusy(value){if(externalBusy===Boolean(value))return;externalBusy=Boolean(value);update();},ready:()=>!enabled() || !loading && !writing && confirmed && current(context) && Boolean(project) && (!select.value || entries.some(e=>e.configPath===select.value && e.type==='success' && validRevision(e.revision))),dispose(){disposed=true;ticket++;fieldEditor?.dispose();}};
    }
    function operation({document:doc,host=globalThis,getContext,operationId,isCurrent=()=>true,onChange=()=>{}}){
        const {make,button}=nodes(doc),element=make('section','le-operation'),title=make('p','wt-status'),
            log=make('pre','le-log'),controls=make('div','wt-actions'),message=make('p','wt-status');
        element.append(title,log,controls,message);element.hidden=true;log.setAttribute('aria-label','环境执行日志');
        let disposed=false,timer=null,inflight=false,writing=false,mutation=0,childId=null,offset=0,text='',value=null;
        const context={...getContext()},current=()=>{const c=getContext();return !disposed && isCurrent() && c.owner===context.owner && c.api===context.api && c.projectId===context.projectId && c.contextKey===context.contextKey;};
        const url='/worktree-operations/'+encodeURIComponent(operationId)+'/environment';
        function stop(){if(timer!==null){host.clearTimeout(timer);timer=null;}}
        function render(){
            const e=value?.environment;element.hidden=!e && !value?.error;controls.replaceChildren();
            title.textContent=e?({setup:'初始化',cleanup:'清理',action:'动作'}[e.stage] || '环境')+' · '+(e.continued?'已继续，初始化未成功':labels[e.state] || '状态待确认')+(e.exit_code===null || e.exit_code===undefined?'':'（退出码 '+e.exit_code+'）'):value?.error || '';
            log.textContent=text;log.hidden=!text;
            for(const action of value?.allowed_actions || []){
                const b=button({cancel:'取消',retry:'重试',continue:'继续使用工作树',check:'查询原操作'}[action] || action,()=>control(action));
                b.disabled=writing;controls.append(b);
            }
            element.setAttribute('aria-busy',String(active.has(e?.state) || writing));
        }
        async function refresh(){
            if(!current() || inflight)return;stop();inflight=true;const token=mutation;let resetLog=false;
            try{
                const next=await context.api.call(url+'?offset='+offset);
                if(!current() || token!==mutation)return;
                if(next.operation_id!==operationId || !Array.isArray(next.allowed_actions) || !Number.isSafeInteger(next.next_offset) || typeof next.log!=='string')throw new Error('环境操作结果无法确认。');
                if(childId && next.environment?.operation_id!==childId){offset=0;text='';value=next;childId=next.environment?.operation_id || null;resetLog=true;}
                else{value=next;childId=next.environment?.operation_id || null;text=(text+next.log).slice(-1048576);offset=next.next_offset;}
                message.textContent='';render();onChange(next);
            }catch(error){if(current() && token===mutation && error.status!==404){message.textContent=error.message;message.hidden=false;}}
            finally{inflight=false;if(current() && (resetLog || value?.has_more || !(['ready','archived','create_failed'].includes(value?.parent_state) && !active.has(value?.environment?.state))))timer=host.setTimeout(refresh,resetLog || value?.has_more?50:active.has(value?.environment?.state) || !value?.environment?750:3000);}
        }
        async function control(action){
            if(!current() || writing || !value?.allowed_actions?.includes(action))return;
            writing=true;mutation++;render();
            try{await context.api.call(url+'/'+action,{method:'POST',body:{},refreshToken:false});}
            catch(error){if(current())message.textContent=error.message || '操作结果待确认，请查询原操作。';}
            finally{mutation++;writing=false;if(current()){render();refresh();}}
        }
        return {element,refresh,control,dispose(){disposed=true;mutation++;stop();},get:()=>value};
    }
    return {chooser,operation,validRevision};
});
