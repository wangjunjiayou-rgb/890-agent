(function(root){
    'use strict';
    const commands=[
        ['git.commit','提交或推送','commit','push'],
        ['git.createPullRequest','创建 PR','pull request'],
        ['git.createDraftPullRequest','创建草稿 PR','draft pull request']
    ];
    function create({context,verify,request,ready,open,changed}){
        let state=null;
        const current=record=>record && state===record && record.target.key===context()?.key && ready(record.target);
        async function prepare(){
            state?.controller.abort();state=null;
            const target=context();if(!target || !ready(target))return;
            const record=state={target,controller:new AbortController(),enabled:new Set(),newBranch:''};
            const read=path=>request(target,path,record.controller.signal);
            try{
                if(!await verify() || !current(record))return;
                const git=await read('/git/status');
                if(!current(record) || !git.repository || !git.revision)return;
                record.revision=git.revision;
                const dirty=git.entries.some(file=>target.includeUnstaged?file.index_status!=='!':![' ','?','!'].includes(file.index_status));
                if(dirty){record.enabled.add('git.commit');changed();}
                const push=target.push?await read('/git/push-status'):null;
                if(!current(record))return;
                if(push?.available){record.enabled.add('git.commit');changed();}
                if(!target.pullRequest || !push?.head)return;
                if(!push.branch){
                    if(!dirty || !target.newBranch)return;
                    record.newBranch=target.newBranch;
                }else if(!push.remote)return;
                const pr=await read('/git/pr-status'+(record.newBranch?'?new_branch='+encodeURIComponent(record.newBranch):''));
                if(!current(record) || !pr.available || pr.has_open_pr || !pr.base || pr.head===pr.base)return;
                record.enabled.add('git.createPullRequest');
                if(pr.provider!=='gitlab-form')record.enabled.add('git.createDraftPullRequest');
                changed();
            }catch(_){/* Each command stays hidden until its prerequisites are confirmed. */}
        }
        function actions(){
            const record=state;
            if(!current(record))return [];
            return commands.filter(([id])=>record.enabled.has(id)).map(([id,label,...keywords])=>({
                id,label,keywords:['git',...keywords],run:async()=>{
                    if(!current(record) || record.opening)return;
                    record.opening=true;record.controller.abort();
                    try{
                        if(await verify() && current(record))await open(record.target,id,record.newBranch,()=>current(record),record.revision);
                    }finally{record.opening=false;}
                }
            }));
        }
        return {prepare,actions};
    }
    const api={create};root.ChatGitCommands=api;
    if(typeof module!=='undefined' && module.exports)module.exports=api;
})(typeof window==='undefined'?globalThis:window);
