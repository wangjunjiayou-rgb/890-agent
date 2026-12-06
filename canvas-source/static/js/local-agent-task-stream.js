(function(root) {
    'use strict';
    const active = value => value?.task?.execution_scope !== 'other_device' && (value?.busy === true ||
        ['queued','running','waiting_input','cancelling'].includes(value?.task?.status));

    function attach(client, {locks=root.navigator?.locks}={}) {
        const streams = new Map(), retryAfter = new Map();
        async function reserveConnection() {
            // Share the HTTP/1 connection budget across every open workbench tab.
            for(let slot=0;slot<3;slot++) {
                let ready;
                const acquired=new Promise(resolve=>{ready=resolve;});
                Promise.resolve().then(()=>locks.request('890-local-agent-stream-'+slot,{ifAvailable:true},lock=>{
                    if(!lock){ready(null);return;}
                    return new Promise(release=>ready(release));
                })).catch(()=>ready(null));
                const release=await acquired;
                if(release)return release;
            }
            return null;
        }
        async function withinDeadline(promise) {
            let timer;
            try {
                return await Promise.race([promise,new Promise((_,reject)=>{
                    timer=setTimeout(()=>reject(new Error('任务推送暂时没有响应')),5000);
                })]);
            } finally {clearTimeout(timer);}
        }
        function closeTaskStream(id) {
            const stream = streams.get(id);
            streams.delete(id);retryAfter.delete(id);
            if(stream) {stream.controller.abort();stream.reader?.cancel().catch(()=>{});stream.release?.();}
        }
        async function nextSnapshot(id, sequence=0) {
            const path = '/tasks/' + encodeURIComponent(id);
            // Leave connections available for stop, approval and queued tasks.
            if(!client.status?.capabilities?.task_stream || !locks?.request || (retryAfter.get(id) || 0)>Date.now() ||
                (!streams.has(id) && streams.size>=3)) {
                await new Promise(resolve=>setTimeout(resolve,1000));
                return client.call(path+'?after_sequence='+encodeURIComponent(sequence));
            }
            let stream = streams.get(id);
            try {
                if(!stream) {
                    stream = {controller:new AbortController(),reader:null,decoder:new TextDecoder(),buffer:''};
                    streams.set(id,stream);
                    stream.release=await reserveConnection();
                    if(stream.controller.signal.aborted){stream.release?.();throw new Error('任务更新已关闭');}
                    if(!stream.release)throw new Error('其它页面正在接收任务更新');
                    const response = await withinDeadline(client.call(path+'/events?after_sequence='+encodeURIComponent(sequence),
                        {raw:true,signal:stream.controller.signal}));
                    if(stream.controller.signal.aborted) throw new Error('任务更新已关闭');
                    if(!response.headers?.get('content-type')?.includes('text/event-stream') || !response.body?.getReader)
                        throw new Error('任务推送暂不可用');
                    stream.reader=response.body.getReader();
                }
                while(true) {
                    const boundary = stream.buffer.indexOf('\n\n');
                    if(boundary>=0) {
                        const frame=stream.buffer.slice(0,boundary);stream.buffer=stream.buffer.slice(boundary+2);
                        const lines=frame.split('\n'), event=lines.find(line=>line.startsWith('event:'))?.slice(6).trim();
                        if(event==='error') throw new Error('任务推送连接已断开');
                        if(event!=='snapshot') continue;
                        const data=lines.filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n');
                        const snapshot=JSON.parse(data);
                        if(snapshot?.task?.id!==id) throw new Error('任务状态不匹配');
                        if(!active(snapshot)) closeTaskStream(id);
                        return snapshot;
                    }
                    const chunk=await withinDeadline(stream.reader.read());
                    if(stream.controller.signal.aborted) throw new Error('任务更新已关闭');
                    if(chunk.done) throw new Error('任务推送连接已结束');
                    stream.buffer=(stream.buffer+stream.decoder.decode(chunk.value,{stream:true})).replace(/\r\n/g,'\n');
                }
            } catch(error) {
                if(stream?.controller.signal.aborted && streams.get(id)!==stream) throw error;
                closeTaskStream(id);
                retryAfter.set(id,Date.now()+15000);
                // Read the same durable task, never repeat the submission.
                return client.call(path+'?after_sequence='+encodeURIComponent(sequence));
            }
        }
        client.nextSnapshot=nextSnapshot;
        client.closeTaskStream=closeTaskStream;
        client.closeTaskStreams=()=>{for(const id of streams.keys())closeTaskStream(id);retryAfter.clear();};
        return client;
    }
    root.LocalAgentTaskStream={attach};
    if(typeof module!=='undefined' && module.exports)module.exports={attach};
})(typeof window!=='undefined'?window:globalThis);
