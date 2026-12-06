(function(root){
    'use strict';
    const categories=['project_codex','repo_agents','user_legacy','user_agents','system','admin','plugins','extra'];
    const pathKey=value=>String(value||'').replace(/\\/g,'/').replace(/\/+$/,'').toLowerCase();
    const absolutePath=path=>typeof path==='string'&&(/^[a-z]:[/\\]/i.test(path)||/^[\\/]{2}[^\\/]+[\\/][^\\/]+(?:[\\/]|$)/.test(path))&&!/[\x00-\x1f\x7f]/.test(path)&&!path.split(/[\\/]/).some(part=>part==='.'||part==='..');
    const signature=value=>JSON.stringify([value?.ownerId,value?.conversationId||'',value?.navigationKey,value?.project?.id||null,value?.project?.path||null]);
    const aborted=()=>Object.assign(new Error('技能目录上下文已变化。'),{name:'AbortError'});
    const invalid=()=>new Error('技能目录来源或完整性无法核对。');
    const acronyms=new Set(['GH','IA','MCP','API','CI','CLI','LLM','PDF','PR','RCS','UI','URL','SQL','TW','GPU','CPU']);
    const products=new Map([['openai','OpenAI'],['openaideveloperdocs','OpenAI Developer Docs'],['openapi','OpenAPI'],['github','GitHub'],['imessage','iMessage'],['pagerduty','PagerDuty'],['datadog','DataDog'],['sharepoint','SharePoint'],['sqlite','SQLite'],['fastapi','FastAPI']]);
    const titleName=name=>name.split(':').map(part=>part.replace(/[_-]+/g,' ').split(/\s+/).filter(Boolean).map((word,index)=>{
        const upper=word.toUpperCase(),lower=word.toLowerCase();if(acronyms.has(upper))return upper;
        if(lower.endsWith('s')&&acronyms.has(upper.slice(0,-1)))return upper.slice(0,-1)+'s';
        return products.get(lower)??(index>0&&['and','or','to','up','with'].includes(lower)?lower:lower.slice(0,1).toUpperCase()+lower.slice(1));
    }).join(' ')).join(': ');
    function projectItem(value){
        if(!value||typeof value.name!=='string'||!value.name||typeof value.path!=='string'||!value.path||/[\x00-\x1f\x7f]/.test(value.path)||typeof value.description!=='string'||typeof value.enabled!=='boolean')throw invalid();
        return {...value,kind:'skill',display_name:value.interface?.displayName?.trim()||titleName(value.name),
            description:value.interface?.shortDescription?.trim()?value.interface.shortDescription:value.short_description??value.shortDescription??value.description};
    }
    function create({getApi,getContext}){
        const flights=new Map(),discoveries=new Map(),fiveMinutes=300000;let generation=0,destroyed=false;
        function retain(key,entry){
            clearTimeout(entry.timer);entry.timer=setTimeout(()=>{if(discoveries.get(key)===entry)discoveries.delete(key);},fiveMinutes);entry.timer.unref?.();
        }
        function invalidate(){
            generation++;for(const entry of discoveries.values())clearTimeout(entry.timer);discoveries.clear();
            for(const flight of flights.values())flight.controller.abort();flights.clear();
        }
        function read(api,url,key,signal){
            if(signal?.aborted)return Promise.reject(aborted());
            let flight=flights.get(key);
            if(!flight||flight.api!==api){
                flight={api,controller:new AbortController(),callers:0,settled:false};flights.set(key,flight);
                try{flight.promise=Promise.resolve(api.call(url,{signal:flight.controller.signal}));}catch(error){flight.promise=Promise.reject(error);}
                const done=()=>{flight.settled=true;if(flights.get(key)===flight)flights.delete(key);};flight.promise.then(done,done);
            }
            flight.callers++;
            return new Promise((resolve,reject)=>{
                let active=true;const finish=(callback,value)=>{if(!active)return;active=false;signal?.removeEventListener('abort',cancel);flight.callers--;
                    if(!flight.callers&&!flight.settled){flight.controller.abort();if(flights.get(key)===flight)flights.delete(key);}callback(value);};
                const cancel=()=>finish(reject,aborted());signal?.addEventListener('abort',cancel,{once:true});
                flight.promise.then(value=>finish(resolve,value),error=>finish(reject,error));
            });
        }
        async function listSkills({project,context,signal,cache}={},view='conversation'){
            const current=getContext(view),captured={...current,project:current?.project?{...current.project}:null},api=getApi(),key=signature(captured),epoch=generation;
            let entry,version;
            const check=()=>{if(destroyed||epoch!==generation||signal?.aborted||getApi()!==api||signature(getContext(view))!==key||entry&&entry.version!==version)throw aborted();};
            check();if(!captured.ownerId||!api||!['conversation','project'].includes(view))throw invalid();
            if(context&&(context.ownerId&&context.ownerId!==captured.ownerId||(context.conversationId||'')!==(captured.conversationId||'')||(context.navigationKey??context.contextKey)!==captured.navigationKey))throw aborted();
            if((project?.id||null)!==(captured.project?.id||null)||pathKey(project?.path)!==pathKey(captured.project?.path))throw aborted();
            const requestContext=context?JSON.parse(JSON.stringify(context)):null;
            const cacheKey=JSON.stringify([key,view,api.status?.capabilities?.skill_catalog===true]);
            entry=discoveries.get(cacheKey);
            if(!entry||entry.api!==api){if(entry)clearTimeout(entry.timer);entry={api,version:0,value:null};discoveries.set(cacheKey,entry);}
            retain(cacheKey,entry);version=entry.version;
            const flightKey=kind=>JSON.stringify([cacheKey,epoch,version,kind]);
            if(cache==='display'&&entry.value&&Date.now()-entry.readAt<fiveMinutes){check();return {...JSON.parse(entry.value),context:requestContext,cached:true};}
            let kind='display';
            if(cache!=='display'){
                if(!flights.has(flightKey('fresh'))){entry.version++;entry.value=null;version=entry.version;}
                kind='fresh';
            }else if(flights.has(flightKey('fresh')))kind='fresh';
            const remember=value=>{check();entry.value=JSON.stringify({...value,context:null});entry.readAt=Date.now();retain(cacheKey,entry);return value;};
            if(api.status?.capabilities?.skill_catalog!==true){
                if(!project?.id||!project.path)throw new Error('当前服务尚不支持此聊天的技能目录。');
                const url='/projects/'+encodeURIComponent(project.id)+'/workspace/skills',legacy=await read(api,url,flightKey(kind),signal);check();
                if(legacy?.project_id!==project.id||pathKey(legacy.root)!==pathKey(project.path)||!Array.isArray(legacy.items))throw invalid();
                return remember({kind:'skill-catalog',context:requestContext,source:'legacy',catalog:null,legacy,items:legacy.items.filter(item=>item.enabled!==false),metadataItems:legacy.skill_metadata?.items??legacy.items,
                    complete:false,authoritative:false,status:'partial',coverage:legacy.coverage??[],metadataComplete:legacy.skill_metadata?.scan_complete===true});
            }
            const query=new URLSearchParams();
            if(view==='conversation'){if(!captured.conversationId)throw invalid();query.set('conversation_id',captured.conversationId);}
            // A chat's accepted workspace can differ from its public pending project selection.
            if(view==='project'){if(!project?.id)throw invalid();query.set('project_id',project.id);}
            const url='/skills/catalog?'+query,catalog=await read(api,url,flightKey(kind),signal);check();
            const scope=catalog?.scope,ready=catalog?.status==='ready';
            if(catalog?.schema_version!==1||!['ready','partial'].includes(catalog.status)||catalog.complete!==ready||catalog.authoritative!==ready||!scope||!/^[a-f0-9]{64}$/.test(scope.owner_scope)||scope.view!==view||
                (view==='conversation'?scope.conversation_id!==captured.conversationId:scope.conversation_id!==null)||scope.project_id!==null&&(typeof scope.project_id!=='string'||!scope.project_id)||!Array.isArray(scope.cwds)||scope.cwds.length!==1||!absolutePath(scope.cwds[0])||
                view==='project'&&(scope.project_id!==project.id||pathKey(scope.cwds[0])!==pathKey(project.path))||
                !Array.isArray(catalog.data)||catalog.data.length>1||ready&&catalog.data.length!==1||catalog.data.some(row=>!row||row.cwd!==scope.cwds[0]||!Array.isArray(row.skills)||!Array.isArray(row.errors))||!Array.isArray(catalog.errors)||!Array.isArray(catalog.coverage)||catalog.coverage.length!==8)throw invalid();
            if(new Set(catalog.coverage.map(row=>row.category)).size!==8||catalog.coverage.some(row=>row.cwd!==scope.cwds[0]||!categories.includes(row.category)||!['covered','absent','excluded','blocked'].includes(row.status))||ready&&(catalog.errors.some(error=>error.affects_completeness)||catalog.data[0].errors.length||catalog.coverage.some(row=>row.status==='blocked')))throw invalid();
            const access=catalog.reference_access;
            if(access?.schema_version!==1||access.catalog_revision!==catalog.catalog_revision||!Array.isArray(access.entries)||!Array.isArray(access.absence_roots)||!ready&&access.absence_roots.length||access.absence_roots.some(path=>!absolutePath(path)))throw invalid();
            const permissions=new Map();
            for(const entry of access.entries){if(!entry||typeof entry.path!=='string'||permissions.has(entry.path)||!['referenceable','metadata_only'].includes(entry.state)||(entry.state==='referenceable'?entry.reason_code!==null:!['embedded_not_materialized','plugin_admission_unproven','not_captured'].includes(entry.reason_code)))throw invalid();permissions.set(entry.path,entry);}
            const metadataItems=[],seen=new Map(),paths=new Set();
            for(const raw of catalog.data[0]?.skills||[]){const item=projectItem(raw),id=pathKey(item.path),permission=permissions.get(item.path);if(!permission)throw invalid();paths.add(item.path);item.referenceable=permission.state==='referenceable';item.referenceReason=permission.reason_code;if(seen.has(id)){if(JSON.stringify(seen.get(id))!==JSON.stringify(item))throw invalid();continue;}seen.set(id,item);metadataItems.push(item);}
            if(paths.size!==permissions.size)throw invalid();
            return remember({kind:'skill-catalog',context:requestContext,source:'native',catalog,reference_access:access,items:metadataItems.filter(item=>item.enabled&&item.referenceable),metadataItems,
                complete:catalog.complete,authoritative:catalog.authoritative,status:catalog.status,coverage:catalog.coverage,metadataComplete:catalog.complete});
        }
        return {listSkills,invalidate,destroy(){destroyed=true;invalidate();}};
    }
    const exported={create};if(typeof module!=='undefined'&&module.exports)module.exports=exported;else root.ChatSkillCatalog=exported;
})(typeof window==='undefined'?globalThis:window);
