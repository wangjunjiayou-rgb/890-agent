(function(root) {
    'use strict';
    // Seconds, frequency, peak amplitude, and decay time of each chime partial.
    const patterns={
        start:{length:.4851, notes:[[0,659.3,.281,.032],[0,659.3,.005,.10],[0,659.3,.016,.009],[0,455,.060,.018],[0,1318.6,.007,.021]]},
        stop:{length:.3564, notes:[[0,880,.270,.028],[0,880,.005,.09],[0,880,.020,.009],[0,609,.050,.014],[0,1760,.006,.018]]},
        error:{length:.5866, notes:[[0,293.7,.093,.080],[0,349.2,.086,.078],[0,208,.021,.034],[.12,415.3,.248,.072],[.12,293.7,.108,.082],[.12,482,.025,.025]]}
    };
    function samples(kind,rate) {
        const pattern=patterns[kind], data=new Float32Array(Math.ceil(rate*pattern.length));
        for(const [offset,frequency,amplitude,decay] of pattern.notes){
            const first=Math.round(rate*offset);
            for(let i=first;i<data.length;i++){
                const t=(i-first)/rate;
                data[i]+=amplitude*(1-Math.exp(-t/.0008))*Math.exp(-t/decay)*Math.sin(2*Math.PI*frequency*t);
            }
        }
        return data;
    }
    function supported(){return Boolean(root.AudioContext?.prototype.createBufferSource);}
    function create(enabled) {
        let context=null, current=null, releaseTimer=null;
        const cached=new Map();
        function idle(){
            clearTimeout(releaseTimer);
            releaseTimer=setTimeout(()=>{if(!current&&context?.state==='running')context.suspend().catch(()=>{});},800);
        }
        function stop(){current?.();}
        function warm(){
            if(!supported()||!enabled())return;
            try{context ||= new root.AudioContext();void context.resume().catch(()=>{});idle();}catch(_){}
        }
        async function play(kind) {
            stop();
            if(!enabled()||!context)return;
            clearTimeout(releaseTimer);
            const ctx=context;
            await new Promise(resolve=>{
                let node,timeout,done=false;
                function finish(){
                    if(done)return;done=true;clearTimeout(timeout);
                    if(node){node.onended=null;try{node.stop();}catch(_){}node.disconnect();}
                    if(current===finish)current=null;
                    idle();resolve();
                }
                current=finish;
                timeout=setTimeout(finish,1000);
                ctx.resume().then(()=>{
                    if(done||!enabled()){finish();return;}
                    let buffer=cached.get(kind);
                    if(!buffer){const data=samples(kind,24000);buffer=ctx.createBuffer(1,data.length,24000);buffer.copyToChannel(data,0);cached.set(kind,buffer);}
                    node=ctx.createBufferSource();node.buffer=buffer;node.connect(ctx.destination);node.onended=finish;node.start();
                }).catch(finish);
            });
        }
        function dispose(){stop();clearTimeout(releaseTimer);if(context){void context.close().catch(()=>{});context=null;}cached.clear();}
        return {warm,play,stop,dispose};
    }
    const api={create,supported,samples};
    root.ChatDictationCues=api;
    if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof window==='undefined'?globalThis:window);

