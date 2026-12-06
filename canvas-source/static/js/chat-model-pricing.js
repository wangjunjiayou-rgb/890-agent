(function(root,factory){
    'use strict';
    if(typeof module==='object' && module.exports)module.exports=factory();
    else root.ChatModelPricing=factory();
})(typeof window!=='undefined'?window:globalThis,function(){
    'use strict';
    const multipliers=new Map([
        ['gpt-6.2-astra','64x'],
        ['gpt-6.2-sol','16x'],
        ['gpt-6-luna','0.8x'],
    ]);
    function fixedMultiplier(model){return multipliers.get(String(model).trim().toLowerCase());}
    let snapshot=null,pending=null,loadedAt=0;
    try{
        const saved=JSON.parse(sessionStorage.getItem('890-model-pricing'));
        if(saved?.models)snapshot={...saved,stale:true};
    }catch(_){}
    function describe(model,data=snapshot){
        const multiplier=fixedMultiplier(model);
        if(multiplier)return {label:multiplier,title:'固定倍率 '+multiplier};
        const row=data?.models?.[model],value=row?.input_credits_per_million;
        if(typeof value!=='number' || !Number.isFinite(value) || value<0)return {label:'暂无报价',title:'暂未获取到 APIMart 输入费率'};
        const label=(value>0 && value<0.0001?'<0.0001':String(Number(value.toFixed(4))))+'x';
        const notes=['APIMart 公开基础输入价：'+value+' Credits / 百万 tokens','输出另行计费，实际扣费以平台账单为准'];
        if(row.tiered)notes.push(row.base_tier_up_to_input_tokens?'基础档适用于输入不超过 '+row.base_tier_up_to_input_tokens+' tokens；超过后按阶梯价计费':'存在阶梯价格');
        if(row.time_based)notes.push('存在分时价格，此处显示基础时段费率');
        if(data?.stale)notes.push('价格更新暂不可用，显示上次获取的价格');
        if(data?.fetched_at)notes.push('查询时间：'+data.fetched_at);
        return {label,title:notes.join('；')};
    }
    function load(models){
        if(models && models.every(fixedMultiplier))return Promise.resolve(null);
        if(pending)return pending;
        if(snapshot && Date.now()-loadedAt<60000)return Promise.resolve(snapshot);
        pending=fetch('/api/chat-model-pricing',{cache:'no-store'}).then(response=>{
            if(!response.ok)throw new Error('pricing unavailable');
            return response.json();
        }).then(data=>{
            if(!data || typeof data.models!=='object' || data.models===null || Array.isArray(data.models))throw new Error('invalid pricing');
            snapshot=data;loadedAt=Date.now();
            try{sessionStorage.setItem('890-model-pricing',JSON.stringify(data));}catch(_){}
            return snapshot;
        }).catch(()=>{if(snapshot)snapshot={...snapshot,stale:true};return snapshot;}).finally(()=>{pending=null;});
        return pending;
    }
    return {describe,load};
});
