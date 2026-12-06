(function(root){
    'use strict';
    const sources={
        user:['用户配置','User config'],project:['项目配置','Project config'],
        plugin:['已启用的插件','Enabled plugins'],admin:['受管理配置','Managed config']
    };
    function mount(section,{context,ui}){
        const doc=section.ownerDocument,host=doc.defaultView;
        const element=(tag,text,cls)=>{const node=doc.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node;};
        const button=(text,fn)=>{const node=element('button',text,'agent-settings-action');node.type='button';node.addEventListener('click',fn);return node;};
        const note=element('p','','agent-settings-note'),reload=button('',read),status=element('p','','agent-settings-note'),list=element('div');
        status.setAttribute('role','status');section.append(note,reload,status,list);
        let stopped=false,request=0,scope=null,data=null,controller=null,review=null,action='',feedback=null;
        const same=()=>{const now=context();return !stopped && scope && now.owner===scope.owner && now.project===scope.project && now.api===scope.api;};
        const message=(zh,en)=>[zh,en];
        function closeReview(){if(review){review.close();review.remove();review=null;}}
        function reviewRows(rows){
            if(!same() || action || !data)return;
            const dialog=element('dialog'),heading=element('h3',ui('审阅钩子','Review hooks'));
            dialog.setAttribute('aria-label',heading.textContent);
            dialog.append(heading,element('p',ui('钩子可在沙盒外运行。请核对即将信任的定义。','Hooks can run outside the sandbox. Review the definitions you are about to trust.')));
            for(const row of rows)dialog.append(description(row));
            const cancel=button(ui('取消','Cancel'),()=>dialog.close());
            dialog.append(cancel,button(ui('信任','Trust'),()=>{
                dialog.close();void write(rows.map(row=>({key:row.key,trustedHash:row.currentHash})));
            }));
            dialog.addEventListener('close',()=>{if(review===dialog)review=null;dialog.remove();},{once:true});
            review=dialog;section.append(dialog);dialog.showModal();cancel.focus();
        }
        function description(row){
            const box=element('div'),raw=element('pre');
            raw.style.whiteSpace='pre-wrap';raw.style.overflowWrap='anywhere';
            raw.textContent=[row.command || [row.server,row.tool].filter(Boolean).join(' / '),row.sourcePath].filter(Boolean).join('\n');
            box.append(element('strong',row.statusMessage || row.eventName),raw);
            if(row.handlerType==='command' && typeof row.async==='boolean')box.append(element('p',row.async?ui('异步命令','Asynchronous command'):ui('同步命令','Synchronous command')));
            if(row.matcher)box.append(element('p',ui('匹配规则','Matcher')+' · '+row.matcher));
            if(row.timeoutSec!=null)box.append(element('p',ui('超时','Timeout')+' · '+row.timeoutSec+' s'));
            return box;
        }
        function paint(){
            note.textContent=ui('通过配置和已启用的插件管理生命周期钩子。','Manage lifecycle hooks from your configuration and enabled plugins.');
            reload.textContent=ui('重新加载钩子','Reload hooks');reload.disabled=!!action;
            status.textContent=feedback?ui(...feedback):'';
            list.replaceChildren();
            if(!data || !same())return;
            for(const warning of data.warnings)list.append(element('p',warning,'agent-settings-note'));
            if(!data.hooks.length){list.append(element('p',ui('未找到钩子','No hooks found'),'agent-settings-empty'));return;}
            for(const [key,names] of Object.entries(sources)){
                const rows=data.hooks.filter(row=>(row.isManaged?'admin':row.source)===key);if(!rows.length)continue;
                const group=element('section'),head=element('h3',ui(...names));group.append(head);
                const pending=rows.filter(row=>!row.isManaged && ['modified','untrusted'].includes(row.trustStatus));
                if(pending.length>1){const all=button(ui('全部信任','Trust all'),()=>reviewRows(pending));all.disabled=!!action;group.append(all);}
                for(const row of rows){
                    const line=element('div',undefined,'agent-settings-row'),copy=element('div',undefined,'agent-settings-copy');
                    const title=row.statusMessage || row.eventName, trusted=row.trustStatus==='trusted', enabled=row.isManaged || trusted && row.enabled;
                    const state=row.isManaged?ui('受管理 · 始终启用','Managed · Always on'):row.trustStatus==='modified'?ui('定义已更改 · 需要审阅','Definition changed · Review required'):!trusted?ui('尚未信任','Not trusted'):enabled?ui('已启用','Enabled'):ui('已停用','Disabled');
                    copy.append(element('div',title,'agent-settings-row-title'),element('p',row.eventName+' · '+state));
                    if(!data.ordinary_mcp || row.handlerType!=='mcpTool')copy.append(element('p',ui('当前普通聊天无法执行此定义。','Ordinary chats currently cannot run this definition.'),'agent-settings-note'));
                    const details=element('details');details.append(element('summary',ui('查看定义和来源','View definition and source')),description(row));copy.append(details);line.append(copy);
                    if(!row.isManaged && !trusted){const trust=button(ui('审阅','Review'),()=>reviewRows([row]));trust.disabled=!!action;line.append(trust);}
                    const toggle=button('',()=>{if(same() && data && !action)void write([{key:row.key,enabled:!row.enabled}]);});
                    toggle.className='agent-settings-switch';toggle.setAttribute('role','switch');toggle.setAttribute('aria-label',title);
                    toggle.setAttribute('aria-checked',String(enabled));toggle.disabled=!!action || row.isManaged || !trusted;
                    line.append(toggle);group.append(line);
                }
                list.append(group);
            }
        }
        async function read(){
            if(stopped || action==='write')return;
            controller?.abort();controller=new host.AbortController();const ticket=++request;
            scope=context();data=null;closeReview();action='read';feedback=message('正在读取钩子…','Loading hooks…');paint();
            try{
                if(!scope.api || !scope.owner)throw Error(ui('聊天尚未就绪','Chat is still loading'));
                const result=await scope.api.call('/configuration/hooks'+(scope.project?'?project_id='+encodeURIComponent(scope.project):''),{signal:controller.signal});
                if(ticket!==request || !same())return;
                if(result.project_id!==scope.project || !Array.isArray(result.hooks) || !Array.isArray(result.warnings))throw Error(ui('钩子列表无效。','Invalid hooks response.'));
                data=result;feedback=null;
            }catch(error){if(ticket===request && !stopped && error.name!=='AbortError')feedback=[error.message,error.message];}
            finally{if(ticket===request && !stopped){action='';paint();if(!same())syncContext();}}
        }
        async function write(edits){
            if(!same() || action || !data)return;
            const ticket=++request;action='write';feedback=message('正在保存…','Saving…');paint();
            try{
                const result=await scope.api.call('/configuration/hooks',{method:'PUT',refreshToken:false,body:{inspection_id:data.inspection_id,revision:data.revision,edits}});
                if(ticket!==request || !same())return;
                if(!result.saved)throw Error(ui('未能确认保存结果。','Could not confirm the save.'));
                if(result.status==='savedNeedsReload'){data=null;feedback=message('配置已保存，请重新加载以确认有效状态。','Configuration saved. Reload to confirm the effective state.');}
                else if((result.status==='ok' || result.status==='okOverridden') && result.project_id===scope.project && Array.isArray(result.hooks)){
                    data=result;feedback=result.status==='okOverridden'?message('已保存，其他配置层覆盖了部分更改。','Saved. Another configuration layer overrides some changes.'):message('已保存','Saved');
                }else throw Error(ui('未能确认有效状态，请重新加载。','Reload to confirm the effective state.'));
                host.AgentConfiguration?.announce?.(host,scope.owner,scope.project);
            }catch(error){if(ticket===request && same()){data=null;feedback=[error.message,error.message];}}
            finally{if(ticket===request && !stopped){action='';paint();if(!same())syncContext();}}
        }
        function syncContext(){
            if(!scope || stopped || same())return;
            closeReview();list.replaceChildren();
            if(action!=='write')void read();
        }
        const frame=doc.getElementById('frame-gpt-chat');
        function chatMessage(event){if(event.source===frame?.contentWindow && event.origin===host.location.origin)syncContext();}
        frame?.addEventListener('load',syncContext);
        host.addEventListener('message',chatMessage);host.addEventListener('storage',syncContext);host.addEventListener('focus',syncContext);
        section.addEventListener('focusin',syncContext);
        section.refreshSettingsLanguage=paint;void read();
        return {dispose(){
            stopped=true;request++;controller?.abort();closeReview();
            frame?.removeEventListener('load',syncContext);
            host.removeEventListener('message',chatMessage);host.removeEventListener('storage',syncContext);host.removeEventListener('focus',syncContext);
            section.removeEventListener('focusin',syncContext);
        }};
    }
    root.AgentHooks={mount};
})(typeof window!=='undefined'?window:globalThis);
