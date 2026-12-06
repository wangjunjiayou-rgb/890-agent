(function(root,factory){
    'use strict';
    if(typeof module==='object' && module.exports)module.exports=factory();
    else root.AgentConfiguration=factory();
})(typeof window!=='undefined'?window:globalThis,function(){
    'use strict';
    const fields=[
        {key:'approval_policy',label:'批准策略',description:'选择智能体何时请求批准',options:[['on-request','按请求','请求提升权限时询问'],['never','从不请求审批','被阻止的操作将失败，而不请求批准']],legacy:{'on-failure':'失败时',untrusted:'不可信'}},
        {key:'sandbox_mode',label:'沙盒设置',description:'选择智能体运行命令时的权限范围',options:[['read-only','只读','可以读取文件，但不能编辑'],['workspace-write','工作空间写入','可以编辑文件，但仅限此工作空间'],['danger-full-access','完整访问权限','可以编辑此工作空间以外的文件']]},
        {key:'sandbox_workspace_write.network_access',label:'允许网络访问',description:'当沙盒设为工作空间写入时允许网络访问',options:[[false,'关闭'],[true,'开启']],switch:true},
        {key:'web_search',label:'网页搜索',description:'选择智能体访问网络的方式',options:[['disabled','禁用','不允许网页搜索'],['cached','缓存','使用 OpenAI 维护的搜索索引'],['indexed','索引','允许访问已索引的外部网页'],['live','实时','允许不受限制地访问当前网页']]},
        {key:'model_verbosity',label:'输出详细程度',description:'选择智能体回复包含细节的详细程度',options:[[null,'模型默认'],['low','低','保持回复简洁'],['medium','中','兼顾细节与简洁'],['high','高','在回复中包含更多细节']]},
        {key:'model_reasoning_summary',label:'推理摘要',description:'选择智能体总结其推理的方式',options:[['auto','自动','让模型选择摘要详细程度'],['concise','简洁','显示简要推理摘要'],['detailed','详细','显示更详细的推理摘要'],['none','无','不显示推理摘要']]}
    ];
    const policyFields={
        approval_policy:{key:'allowedApprovalPolicies',restricted:'批准策略受此次安装的限制。'},
        sandbox_mode:{key:'allowedSandboxModes',restricted:'沙盒模式受此次安装的限制。'},
        web_search:{key:'allowedWebSearchModes',restricted:'此安装限制了网页搜索'}
    };
    const policyFailure=value=>value?.requirements_status?.state==='unavailable'?(value.requirements_status.message || '无法读取安装策略，请重新读取。'):'';
    const EVENT='agent-configuration-change';
    function announce(host,owner,projectId){
        const windows=new Set([host]);
        try{if(host.parent && host.parent!==host && host.parent.location.origin===host.location.origin)windows.add(host.parent);}catch(_){}
        for(const parent of [...windows])try{const child=parent.document?.getElementById('frame-gpt-chat')?.contentWindow;if(child?.location.origin===parent.location.origin)windows.add(child);}catch(_){}
        for(const target of windows)try{target.dispatchEvent(new target.CustomEvent(EVENT,{detail:{owner,projectId:projectId || null}}));}catch(_){}
    }
    function validate(value,projectId,model,requirementsRequired=false){
        if(!value || value.project_id!==(projectId || null) || !Array.isArray(value.scopes) || !value.effective || !value.supported || !value.origins)throw new Error('配置来源未能确认，请重新读取。');
        if(model && value.model!==model)throw new Error('配置模型来源未能确认，请重新读取。');
        if(requirementsRequired || Object.hasOwn(value,'requirements_status')){
            const status=value.requirements_status;
            if(!status || !['ready','unavailable'].includes(status.state) || status.source!=='native-installation-policy' || (status.state==='ready'?(typeof status.revision!=='string' || !/^[a-f0-9]{64}$/.test(status.revision)):status.revision!==null) || (status.message!==undefined && typeof status.message!=='string') || (status.unsupported_fields!==undefined && (!Array.isArray(status.unsupported_fields) || status.unsupported_fields.some(item=>typeof item!=='string'))) || !Object.hasOwn(value,'requirements'))throw new Error('安装策略读取结果未能确认，请重新读取。');
        }
        if(value.requirements!=null){
            if(typeof value.requirements!=='object' || Array.isArray(value.requirements))throw new Error('安装策略格式未能确认，请重新读取。');
            for(const [key,policy] of Object.entries(policyFields)){
                const list=value.requirements[policy.key],field=fields.find(item=>item.key===key);
                const valid=item=>typeof item==='string'?field.options.some(option=>option[0]===item) || key==='approval_policy' && item==='untrusted':key==='approval_policy' && item && Object.keys(item).length===1 && item.granular && ['sandbox_approval','rules','mcp_elicitations'].every(name=>typeof item.granular[name]==='boolean') && Object.entries(item.granular).every(([name,flag])=>['sandbox_approval','rules','mcp_elicitations','skill_approval','request_permissions'].includes(name) && typeof flag==='boolean');
                if(list!=null && (!Array.isArray(list) || list.some(item=>!valid(item))))throw new Error('安装策略选项未能确认，请重新读取。');
            }
            const reviewers=value.requirements.allowedApprovalsReviewers;
            if(reviewers!=null && (!Array.isArray(reviewers) || reviewers.some(item=>!['user','auto_review'].includes(item))))throw new Error('安装策略选项未能确认，请重新读取。');
        }
        if(value.reviewer!=null){
            const reviewer=value.reviewer,valid=item=>['user','auto_review'].includes(item),adjustment=reviewer.adjustment;
            if(!valid(reviewer.value) || reviewer.configured_value!==null && !valid(reviewer.configured_value) || !reviewer.origin || typeof reviewer.origin.scope_id!=='string' || reviewer.origin.version!==null && typeof reviewer.origin.version!=='string' || adjustment!==null && (!adjustment || !valid(adjustment.requested) || !valid(adjustment.effective) || adjustment.requested!==reviewer.configured_value || adjustment.effective!==reviewer.value || adjustment.requested===adjustment.effective || adjustment.reason!=='installation_requirement' || typeof adjustment.requirements_revision!=='string' || !/^[a-f0-9]{64}$/.test(adjustment.requirements_revision) || typeof adjustment.message!=='string'))throw new Error('审批审核者配置结果未能确认，请重新读取。');
        }
        if(Object.hasOwn(value,'adjustments')){
            if(!Array.isArray(value.adjustments))throw new Error('配置调整结果未能确认，请重新读取。');
            const adjusted=new Set();
            for(const item of value.adjustments){
                const field=fields.find(field=>field.key===item?.key),valid=entry=>item?.key==='approvals_reviewer'?['user','auto_review'].includes(entry):field?.options.some(option=>Object.is(option[0],entry)) || typeof entry==='string' && Object.hasOwn(field?.legacy || {},entry);
                if(!item || !['approval_policy','approvals_reviewer','sandbox_mode','web_search'].includes(item.key) || adjusted.has(item.key) || !valid(item.requested) || !valid(item.effective) || Object.is(item.requested,item.effective) || !Object.is(item.effective,item.key==='approvals_reviewer'?value.reviewer?.value:value.effective[item.key]) || !item.origin || typeof item.origin.scope_id!=='string' || item.origin.version!==null && typeof item.origin.version!=='string' || item.reason!=='installation_requirement' || typeof item.requirements_revision!=='string' || !/^[a-f0-9]{64}$/.test(item.requirements_revision) || typeof item.message!=='string')throw new Error('配置调整结果未能确认，请重新读取。');
                adjusted.add(item.key);
            }
        }
        const seen=new Set();
        for(const scope of value.scopes){
            if(!scope || typeof scope.id!=='string' || seen.has(scope.id) || !['user','project','managed'].includes(scope.kind) || typeof scope.label!=='string' || typeof scope.version!=='string' || typeof scope.writable!=='boolean' || (scope.openable!==undefined && typeof scope.openable!=='boolean') || !scope.values || (scope.file_path!==null && typeof scope.file_path!=='string'))throw new Error('配置范围未能确认，请重新读取。');
            seen.add(scope.id);
        }
        if(!seen.has(value.selected_scope_id))throw new Error('配置范围不可用。');
        for(const field of fields){
            const valid=item=>field.options.some(option=>Object.is(option[0],item)) || typeof item==='string' && Object.hasOwn(field.legacy || {},item);
            if(!Object.hasOwn(value.effective,field.key) || !valid(value.effective[field.key]) || !Array.isArray(value.supported[field.key]) || value.supported[field.key].some(item=>!valid(item)))throw new Error('配置值未能确认，请重新读取。');
            for(const scope of value.scopes)if(Object.hasOwn(scope.values,field.key) && !valid(scope.values[field.key]))throw new Error('配置层包含无法识别的值。');
        }
        return value;
    }
    function create({document:doc,host=globalThis,getContext,isCurrent=()=>true,notify=()=>{},onSaved=()=>{}}){
        const make=(tag,className,text)=>{const node=doc.createElement(tag);node.className=className;if(text!==undefined)node.textContent=text;return node;};
        const button=(text,className,fn)=>{const node=make('button',className,text);node.type='button';if(fn)node.addEventListener('click',fn);return node;};
        const element=make('section','agent-configuration-layers agent-settings-group'),heading=make('h2','','配置'),description=make('p','agent-configuration-intro','配置新聊天的权限、网页访问和智能体回复');
        const header=make('div','agent-configuration-header'),scopeTrigger=button('正在加载...','agent-configuration-select'),open=button('打开 config.toml','agent-configuration-open');
        const arrow=make('span','agent-configuration-arrow');arrow.setAttribute('aria-hidden','true');arrow.innerHTML='<svg viewBox="0 0 20 20" fill="none"><path d="M14.3349 13.3301V6.60645L5.47065 15.4707C5.21095 15.7304 4.78895 15.7304 4.52925 15.4707C4.26955 15.211 4.26955 14.789 4.52925 14.5293L13.3935 5.66504H6.66011C6.29284 5.66504 5.99507 5.36727 5.99507 5C5.99507 4.63273 6.29284 4.33496 6.66011 4.33496H14.9999L15.1337 4.34863C15.4369 4.41057 15.665 4.67857 15.665 5V13.3301C15.6649 13.6973 15.3672 13.9951 14.9999 13.9951C14.6327 13.9951 14.335 13.6973 14.3349 13.3301Z" fill="currentColor"/></svg>';open.append(arrow);
        scopeTrigger.setAttribute('aria-label','配置范围');scopeTrigger.setAttribute('aria-haspopup','menu');scopeTrigger.setAttribute('aria-expanded','false');header.append(scopeTrigger,open);
        const warning=make('p','agent-configuration-warning'),status=make('p','agent-configuration-status'),retry=button('重新读取','agent-configuration-open',()=>load());
        const reviewerNotice=make('p','agent-configuration-status agent-configuration-reviewer-notice agent-configuration-adjustments-notice');reviewerNotice.setAttribute('role','status');reviewerNotice.hidden=true;
        status.setAttribute('role','status');warning.setAttribute('role','status');retry.hidden=true;
        const rows=make('div','agent-configuration-rows'),menu=make('div','agent-configuration-menu');menu.setAttribute('role','menu');menu.setAttribute('popover','manual');menu.hidden=true;
        element.append(heading,description,header,warning,rows,status,reviewerNotice,retry,menu);
        let stopped=false,generation=0,captured=null,data=null,selected=null,readController=null,loading=false,opening=false,readError=false,repairMetadata=false,needsRefresh=false,emitting=false,writeTail=Promise.resolve(),menuTrigger=null,menuScope=null,focusVersion=0;
        const pending=new Set(),errors=new Map(),controls=new Map();
        const identity=value=>JSON.stringify([value?.owner,value?.projectId || null,value?.contextKey || '',value?.model || '']);
        const current=(context=captured)=>!stopped && isCurrent() && context && context.available===true && getContext()?.available===true && context.api===getContext()?.api && identity(context)===identity(getContext());
        const pendingCurrent=()=>[...pending].some(key=>key.startsWith(generation+':'));
        const fieldKey=(key,id=selected)=>generation+':'+id+':'+key;
        const scope=()=>data?.scopes.find(item=>item.id===selected);
        const canOpen=()=>!loading && repairMetadata && !!scope()?.file_path && scope().openable!==false && (!readError || scope().openable===true);
        const valueFor=key=>Object.hasOwn(scope()?.values || {},key)?scope().values[key]:data?.effective[key];
        const labelFor=(field,value)=>field.options.find(option=>Object.is(option[0],value))?.[1] || field.legacy?.[value] || '正在加载...';
        const policyOptions=field=>{const list=data?.requirements?.[policyFields[field.key]?.key];return field.options.filter(option=>list==null || field.key==='web_search' && option[0]==='disabled' || list.includes(option[0]));};
        const allowed=field=>policyOptions(field).filter(option=>data?.supported[field.key]?.some(value=>Object.is(value,option[0])));
        const requirementsRequired=context=>context?.api?.status?.capabilities?.configuration_requirements===true;
        function lockFor(field){
            const active=scope();if(!active)return '配置范围不可用。';
            if(active.kind==='managed' || !active.writable)return '无法在此处编辑该配置源。';
            if(!policyOptions(field).length)return policyFields[field.key].restricted;
            if(!allowed(field).length)return data.unsupported_reasons?.[field.key] || '此设置没有当前模型与安装策略共同支持的选项。';
            return '';
        }
        function closeMenu(focus=false){
            const origin=menuTrigger;menuTrigger=null;menuScope=null;try{menu.hidePopover?.();}catch(_){}menu.hidden=true;origin?.setAttribute('aria-expanded','false');if(focus && origin?.isConnected!==false && !origin.disabled)origin?.focus();
        }
        function placeMenu(){
            if(!menuTrigger || menu.hidden)return;const rect=menuTrigger.getBoundingClientRect(),width=Math.min(menu.dataset.kind==='scope'?240:360,(host.innerWidth || 1024)-16),height=Math.min(menu.scrollHeight || 320,320,(host.innerHeight || 768)-16),left=menu.dataset.kind==='scope'?rect.left:rect.right-width;
            menu.style.width=width+'px';menu.style.left=Math.max(8,Math.min(left,(host.innerWidth || 1024)-width-8))+'px';menu.style.top=Math.max(8,Math.min(rect.bottom+4,(host.innerHeight || 768)-height-8))+'px';
        }
        function showMenu(trigger,options,kind){
            if(trigger.disabled || !current())return;if(menuTrigger===trigger){closeMenu();return;}closeMenu();menu.replaceChildren();menuTrigger=trigger;menuScope=selected;menu.dataset.kind=kind;
            for(const option of options){
                if(option.group){const group=make('div','agent-configuration-menu-group',option.group);menu.append(group);continue;}
                if(option.separator){const line=make('div','agent-configuration-menu-separator');line.setAttribute('role','separator');menu.append(line);continue;}
                const item=button('','agent-configuration-option');item.setAttribute('role','menuitemradio');item.setAttribute('aria-checked',String(option.checked));item.append(make('span','agent-configuration-option-title',option.label));
                if(option.description)item.append(make('span','agent-configuration-option-description',option.description));
                if(option.title)item.title=option.title;item.addEventListener('click',()=>{if(!current() || trigger.disabled || menuScope!==selected)return;closeMenu(true);option.select();});menu.append(item);
            }
            menu.hidden=false;trigger.setAttribute('aria-expanded','true');try{menu.showPopover?.();}catch(_){}placeMenu();menu.querySelector('[aria-checked="true"]')?.focus();if(!menu.contains(doc.activeElement))menu.querySelector('button')?.focus();
        }
        for(const field of fields){
            const row=make('div','agent-settings-row agent-configuration-row'),copy=make('div','agent-settings-copy'),title=make('div','agent-settings-row-title',field.label),explanation=make('p','',field.description),detail=make('div','agent-configuration-field-status'),lock=make('div','agent-configuration-lock'),lockIcon=make('span','agent-configuration-lock-icon'),lockText=make('span',''),error=make('div','agent-configuration-field-error'),info=make('div','agent-configuration-field-info');
            lockIcon.setAttribute('aria-hidden','false');lockIcon.innerHTML="<svg viewBox=\"0 0 18 18\" fill=\"none\"><rect x=\"3.19995\" y=\"6.20001\" width=\"11.6\" height=\"8.8\" rx=\"2.25\" stroke=\"currentColor\" stroke-width=\"1.33\"/><path d=\"M5.30005 6.29999V5.99999C5.30005 3.95653 6.9566 2.29999 9.00005 2.29999C11.0435 2.29999 12.7 3.95653 12.7 5.99999V6.29999\" stroke=\"currentColor\" stroke-width=\"1.33\" stroke-linejoin=\"round\"/><path d=\"M8.5 10.5H9.5\" stroke=\"currentColor\" stroke-width=\"1.33\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/></svg>";lock.append(lockIcon,lockText);detail.append(lock,error,info);
            row.dataset.key=field.key;row.dataset.search=field.label+' '+field.description+' '+field.key;detail.setAttribute('role','status');copy.append(title,explanation,detail);
            const control=button('',field.switch?'agent-settings-switch':'agent-configuration-select');control.setAttribute('aria-label',field.label);
            if(field.switch){control.setAttribute('role','switch');control.addEventListener('click',()=>save(field,!valueFor(field.key)));}
            else{control.setAttribute('aria-haspopup','menu');control.setAttribute('aria-expanded','false');control.addEventListener('click',()=>showMenu(control,allowed(field).map(option=>({label:option[1],description:option[2],checked:Object.is(valueFor(field.key),option[0]),select:()=>save(field,option[0])})),'field'));}
            row.append(copy,control);rows.append(row);controls.set(field.key,{row,detail,lock,lockText,error,info,control});
        }
        function paint(){
            const active=scope();scopeTrigger.textContent=active?.label || '正在加载...';scopeTrigger.disabled=loading || !data;scopeTrigger.title=active?.file_path || '';
            const unsupported=data?.requirements_status?.unsupported_fields || [];
            open.disabled=opening || !canOpen();warning.textContent=[...new Set([active?.disabled_reason,...(Array.isArray(data?.warnings)?data.warnings:[]),unsupported.length?'当前安装策略包含尚未适配的执行限制：'+unsupported.join('、')+'。':null].filter(message=>message && !status.textContent.includes(message)))].join('\n');warning.hidden=!warning.textContent;retry.hidden=!readError;
            const adjustments=data?.adjustments ?? (data?.reviewer?.adjustment?[{...data.reviewer.adjustment,key:'approvals_reviewer',origin:data.reviewer.origin}]:[]);
            reviewerNotice.textContent=adjustments.map(item=>{
                const label=item.key==='approvals_reviewer'?'审批审核者':fields.find(field=>field.key===item.key).label;
                return label+'配置为 '+item.requested+'；受安装策略限制，新聊天实际采用 '+item.effective+'。配置文件中的值保持不变。';
            }).join('\n');
            reviewerNotice.hidden=loading || readError || !adjustments.length;
            for(const field of fields){
                const {row,detail,lock,lockText,error,info,control}=controls.get(field.key),key=fieldKey(field.key),reason=data?lockFor(field):'',waiting=pending.has(key);
                row.hidden=field.switch && valueFor('sandbox_mode')!=='workspace-write';control.disabled=loading || readError || !data || !!active?.disabled_reason || waiting || !!reason;
                if(field.switch)control.setAttribute('aria-checked',String(valueFor(field.key)===true));else control.textContent=labelFor(field,valueFor(field.key));
                lockText.textContent=reason;lock.hidden=!reason;error.textContent=errors.get(key) || '';error.hidden=!error.textContent;info.textContent=waiting?'正在保存…':data?.unsupported_reasons?.[field.key] || '';info.hidden=!info.textContent;detail.hidden=lock.hidden && error.hidden && info.hidden;
            }
            if(menuTrigger?.disabled || menuScope!==selected)closeMenu();
        }
        scopeTrigger.addEventListener('click',()=>{
            const options=[],projects=data?.scopes.filter(item=>item.kind==='project') || [],global=data?.scopes.filter(item=>item.kind!=='project') || [];
            for(const [label,items] of [['项目配置',projects],['全局配置',global]]){if(!items.length)continue;if(options.length)options.push({separator:true});options.push({group:label});for(const item of items)options.push({label:item.label,title:item.file_path,checked:item.id===selected,select:()=>{selected=item.id;errors.clear();status.textContent='';paint();}});}
            showMenu(scopeTrigger,options,'scope');
        });
        async function load({preserveErrors=false}={}){
            if(pendingCurrent() && current()){needsRefresh=true;return;}
            const context={...getContext()},sameContext=captured?.api===context.api && identity(captured)===identity(context);
            if(!sameContext){data=null;selected=null;repairMetadata=false;errors.clear();writeTail=Promise.resolve();needsRefresh=false;}
            readController?.abort();readController=new host.AbortController();const previous=generation,ticket=++generation;if(sameContext)for(const [key,value] of [...errors]){errors.delete(key);if(key.startsWith(previous+':'))errors.set(ticket+key.slice(String(previous).length),value);}captured=context;loading=true;readError=false;closeMenu();paint();status.textContent='正在读取配置…';
            if(!current(context)){loading=false;status.textContent='本地配置当前不可用。';paint();return;}
            const parts=[];if(context.projectId)parts.push('project_id='+encodeURIComponent(context.projectId));if(context.model)parts.push('model='+encodeURIComponent(context.model));const query=parts.length?'?'+parts.join('&'):'';
            let received=false;
            try{const result=await context.api.call('/configuration'+query,{signal:readController.signal});received=true;const response=validate(result,context.projectId,context.model,requirementsRequired(context));
                if(ticket!==generation || !current(context))return;data=response;repairMetadata=true;selected=data.scopes.some(item=>item.id===selected)?selected:data.selected_scope_id;readError=!!policyFailure(data);status.textContent=policyFailure(data);if(!readError && !preserveErrors)errors.clear();
            }catch(error){if(ticket!==generation || !current(context) || error.name==='AbortError')return;readError=true;if(received || Number.isInteger(error.status) && error.status<500)repairMetadata=false;status.textContent=error.message || '未能读取配置。';}
            finally{if(ticket===generation && current(context)){loading=false;paint();}}
        }
        function save(field,value){
            const active=scope(),context=captured,ticket=generation,key=fieldKey(field.key);
            if(!current(context) || !active || controls.get(field.key).control.disabled || !allowed(field).some(option=>Object.is(option[0],value)))return Promise.resolve(false);
            const scopeId=active.id,control=controls.get(field.key).control,focusLease=doc.activeElement===control?focusVersion:null;pending.add(key);errors.delete(key);paint();
            const operation=writeTail.catch(()=>{}).then(async()=>{
                if(ticket!==generation || !current(context) || selected!==scopeId || readError || loading)return false;
                const latest=data.scopes.find(item=>item.id===scopeId);if(!latest || latest.disabled_reason || lockFor(field) || !allowed(field).some(option=>Object.is(option[0],value)))return false;
                try{const result=await context.api.call('/configuration/value',{method:'PUT',refreshToken:false,body:{...(context.projectId?{project_id:context.projectId}:{}),...(context.model?{model:context.model}:{}),scope_id:scopeId,version:latest.version,key:field.key,value}});
                    if(ticket!==generation || !current(context))return false;
                    if(result?.saved!==true || result.scope_id!==scopeId || typeof result.version!=='string' || !['ok','okOverridden'].includes(result.status))throw new Error('保存结果未确认，请重新读取配置。');
                    if(result.configuration){try{data=validate(result.configuration,context.projectId,context.model,requirementsRequired(context));repairMetadata=true;readError=!!policyFailure(data);}catch(_){readError=true;repairMetadata=false;}}
                    else{readError=true;repairMetadata=false;}
                    if(readError)status.textContent='设置已保存，但未能刷新配置。'+(result.refresh_error || policyFailure(data) || '请重新读取。');
                    if(!readError && selected===scopeId)status.textContent=result.status==='okOverridden'?'设置已保存，实际值由优先级更高的配置决定。':'设置已保存。';
                    try{onSaved({owner:context.owner,projectId:context.projectId || null,scopeId,version:result.version});}catch(_){}
                    emitting=true;try{announce(host,context.owner,context.projectId);}finally{emitting=false;}return true;
                }catch(error){if(ticket===generation && current(context)){errors.set(key,error.message || '无法更新此设置。请检查 config.toml 是否有错误，然后重试');if(![400,403,404,409].includes(error.status)){readError=true;repairMetadata=false;status.textContent='保存结果未确认，请重新读取配置。';}if([401,403,404,409].includes(error.status))repairMetadata=false;if(error.status===409){readError=true;needsRefresh=true;}}return false;}
            }).finally(()=>{pending.delete(key);if(ticket===generation && current(context)){paint();if(focusLease!==null && focusLease===focusVersion && selected===scopeId && !control.disabled && control.isConnected!==false && (!doc.activeElement || doc.activeElement===doc.body || doc.activeElement===control))control.focus();if(!pendingCurrent() && needsRefresh){needsRefresh=false;load({preserveErrors:true});}}});writeTail=operation;return operation;
        }
        open.addEventListener('click',async()=>{
            const context=captured,active=scope(),ticket=generation;if(open.disabled || !current(context) || !active)return;const selectedId=active.id,version=active.version,expectedPath=active.file_path;opening=true;paint();status.textContent='正在打开配置文件…';
            try{const targets=host.ChatOpenTargets.validate(await context.api.call('/open-targets'));
                if(ticket!==generation || !current(context) || selected!==selectedId || !canOpen() || scope()?.version!==version)return;const target=host.ChatOpenTargets.primary(targets);if(!target)throw new Error('未找到可用的打开应用。');
                const result=await context.api.call('/configuration/open',{method:'POST',refreshToken:false,body:{...(context.projectId?{project_id:context.projectId}:{}),scope_id:selectedId,version,...host.ChatOpenTargets.selection(target)}});
                if(ticket!==generation || !current(context) || selected!==selectedId)return;
                if(result?.config_path!==expectedPath || result.target_id!==target.id || result.state!==(target.id.startsWith('custom:')?'completed':'requested'))throw new Error('打开结果未确认，请检查目标应用。');status.textContent=result.message || '已请求打开 config.toml。';
            }catch(error){if(ticket===generation && current(context) && selected===selectedId){status.textContent=[400,403,404,409].includes(error.status)?error.message:'打开结果未确认，请检查目标应用。';notify(status.textContent,true);}}
            finally{opening=false;if(ticket===generation && current(context))paint();}
        });
        const outside=event=>{if(menuTrigger && !menu.contains(event.target) && !menuTrigger.contains(event.target))closeMenu();};
        const keyboard=event=>{
            if(event.isComposing)return;
            if(event.key==='Escape' && menuTrigger){event.preventDefault();event.stopPropagation();closeMenu(true);return;}
            if(event.key==='Tab'){closeMenu();return;}
            if(!menuTrigger){if(['ArrowDown','ArrowUp'].includes(event.key) && event.target?.getAttribute?.('aria-haspopup')==='menu'){event.preventDefault();event.target.click();}return;}
            if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;event.preventDefault();const items=[...menu.querySelectorAll('button')],index=items.indexOf(doc.activeElement);let next=event.key==='Home'?0:event.key==='End'?items.length-1:index+(event.key==='ArrowDown'?1:-1);items[(next+items.length)%items.length]?.focus();
        };
        const changed=event=>{if(emitting || event.detail?.owner!==captured?.owner || !current())return;if(pendingCurrent())needsRefresh=true;else load();};
        const focusMoved=()=>{focusVersion++;};
        doc.addEventListener('pointerdown',outside);doc.addEventListener('pointerdown',focusMoved,true);doc.addEventListener('focusin',focusMoved,true);doc.addEventListener('keydown',focusMoved,true);element.addEventListener('keydown',keyboard);host.addEventListener?.('resize',placeMenu);doc.addEventListener('scroll',placeMenu,true);host.addEventListener?.(EVENT,changed);
        function dispose(){if(stopped)return;stopped=true;generation++;readController?.abort();closeMenu();doc.removeEventListener('pointerdown',outside);doc.removeEventListener('pointerdown',focusMoved,true);doc.removeEventListener('focusin',focusMoved,true);doc.removeEventListener('keydown',focusMoved,true);host.removeEventListener?.('resize',placeMenu);doc.removeEventListener('scroll',placeMenu,true);host.removeEventListener?.(EVENT,changed);}
        paint();return {element,load,dispose};
    }
    function readChatContext(api,{provider,projectId,conversationId}={}){
        const query=new URLSearchParams();if(provider)query.set('provider',provider);if(projectId)query.set('project_id',projectId);if(conversationId)query.set('conversation_id',conversationId);
        return api.call('/configuration/chat-context?'+query);
    }
    async function saveChatDefaults(api,context,selection){
        if(context?.kind!=='new' || context.user_scope?.id!=='user' || context.user_scope.writable!==true)throw new Error('当前默认配置无法写入，聊天选择已保留。');
        const result=await api.call('/configuration/chat-defaults',{method:'PUT',refreshToken:false,body:{scope_id:'user',version:context.user_scope.version,
            ...(context.project_id?{project_id:context.project_id}:{}),model:selection.model,model_reasoning_effort:selection.reasoning_effort}});
        if(result?.saved!==true || result.scope_id!=='user' || typeof result.version!=='string' || !['ok','okOverridden'].includes(result.status))throw new Error('默认设置保存结果未确认，请重新读取。');
        return result;
    }
    return {create,validate,fields,announce,EVENT,readChatContext,saveChatDefaults};
});
