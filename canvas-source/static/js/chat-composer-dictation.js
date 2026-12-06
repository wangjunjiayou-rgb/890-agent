(function(root){
    'use strict';
    const rate=16000,maxSamples=rate*300;
    function wav(parts,count){
        const buffer=new ArrayBuffer(44),view=new DataView(buffer);
        const tag=(offset,value)=>{for(let i=0;i<value.length;i++)view.setUint8(offset+i,value.charCodeAt(i));};
        tag(0,'RIFF');view.setUint32(4,36+count*2,true);tag(8,'WAVE');tag(12,'fmt ');
        view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);
        view.setUint32(24,rate,true);view.setUint32(28,rate*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);
        tag(36,'data');view.setUint32(40,count*2,true);return new Blob([buffer,...parts],{type:'audio/wav'});
    }
    function chooseLanguage(languages,preferences){
        const locales=languages.map(tag=>new Intl.Locale(tag));
        for(const preference of preferences.filter(Boolean)){
            const preferred=new Intl.Locale(preference);
            const exact=locales.find(locale=>locale.baseName===preferred.baseName);
            if(exact)return exact.baseName;
            const compatible=locales.find(locale=>locale.language===preferred.language&&locale.maximize().script===preferred.maximize().script);
            if(compatible)return compatible.baseName;
        }
        return languages[0]||'';
    }
    function create({toolbar,input,identity,getApi,canEdit,canSend,send,notify,worklet}){
        const status=toolbar.querySelector('[role=status]'),cancel=toolbar.querySelector('.dictation-cancel');
        const button=toolbar.querySelector('.dictation-action'),submit=toolbar.querySelector('.dictation-send');
        const canvas=toolbar.querySelector('canvas');
        const stages={starting:'正在打开麦克风',recording:'正在听写',finishing:'正在结束录音',transcribing:'正在转写',retry:'转写失败'};
        const buttons={starting:'取消听写',recording:'停止并插入文字',finishing:'正在结束录音',transcribing:'正在转写',retry:'重试转写'};
        let language='',active=null;
        const cues=root.ChatDictationCues?.create(()=>root.AgentSettings?.get().dictation_sounds!==false);
        const soundsAvailable=()=>Boolean(language&&root.ChatDictationCues?.supported());
        function current(s){return s===active && s.owner===identity() && canEdit();}
        function render(){
            const phase=active?.phase;
            toolbar.hidden=!language;
            const listening=['recording','finishing','transcribing'].includes(phase);
            toolbar.toggleAttribute('data-listening',listening);
            toolbar.dataset.state=phase||'idle';status.textContent=phase==='transcribing'&&active.send?'正在转写并发送':stages[phase]||'';
            canvas.hidden=phase!=='recording';
            cancel.hidden=!phase||phase==='starting';cancel.setAttribute('aria-label',phase==='transcribing'?'取消转写':'取消听写');
            cancel.title=cancel.getAttribute('aria-label');
            submit.hidden=!listening;submit.disabled=!listening||Boolean(active.send)||!canSend();
            submit.setAttribute('aria-busy',String(Boolean(active?.send)));
            button.disabled=phase==='finishing'||phase==='transcribing';
            const label=buttons[phase]||'语音听写';button.setAttribute('aria-label',label);button.title=label;
        }
        function waveform(s,samples){
            if(!samples.length||canvas.hidden)return;
            const width=Math.round(canvas.clientWidth*root.devicePixelRatio),height=Math.round(canvas.clientHeight*root.devicePixelRatio);
            if(!width||!height)return;
            if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
            const bars=Math.max(1,Math.floor(canvas.clientWidth/4));
            // Each bar represents about 32 ms of captured sound, in recording order.
            for(let off=0;off<samples.length;off+=512){
                const end=Math.min(off+512,samples.length);let power=0;
                for(let i=off;i<end;i++)power+=(samples[i]/32768)**2;
                s.levels.push(Math.min(1,Math.sqrt(power/(end-off))*4));
            }
            if(s.levels.length>bars)s.levels.splice(0,s.levels.length-bars);
            const ctx=canvas.getContext('2d'),step=width/bars;
            ctx.clearRect(0,0,width,height);ctx.fillStyle=root.getComputedStyle(canvas).color;
            for(let i=0;i<bars;i++){
                const amplitude=s.levels[i-(bars-s.levels.length)]||0;
                const h=Math.max(root.devicePixelRatio*2,amplitude*height);
                ctx.fillRect(i*step,(height-h)/2,step/2,h);
            }
        }
        function release(s){
            clearTimeout(s.limit);s.stream?.getTracks().forEach(t=>t.stop());s.stream=null;
            s.node?.disconnect();s.source?.disconnect();
            const context=s.context;s.context=null;if(context&&context.state!=='closed')void context.close().catch(()=>{});
            s.flushed?.();s.flushed=null;
        }
        function dismiss(){
            const s=active;if(!s)return;active=null;if(s.phase==='starting'||s.phase==='recording')cues?.stop();
            clearInterval(s.watch);s.abort?.abort();release(s);s.parts=[];s.blob=null;render();
        }
        function cancelRecording(){
            const recording=active?.phase==='recording';dismiss();
            if(recording)void cues?.play('stop');
        }
        async function transcribe(s){
            if(!current(s)){dismiss();return;}
            s.phase='transcribing';s.abort=new AbortController();render();
            try{
                const result=await getApi().call('/dictation/transcribe?language='+encodeURIComponent(s.language),
                    {method:'POST',body:s.blob,signal:s.abort.signal});
                if(!current(s))return;
                const transcript=String(result.text||'').trim();
                if(!transcript){dismiss();void cues?.play('error');notify('未听到可识别的语音，请重新听写。');return;}
                const unchanged=input.value===s.value,start=unchanged?s.start:input.selectionStart,end=unchanged?s.end:input.selectionEnd;
                const submitAfter=s.send&&unchanged&&canSend();
                input.setRangeText(transcript,start,end,'end');
                dismiss();input.focus({preventScroll:true});
                if(submitAfter)await send();
            }catch(error){
                if(!current(s)||s.abort.signal.aborted)return;
                void cues?.play('error');s.send=false;s.phase='retry';render();notify(error.message||'语音转写失败，可以重试。');
            }
        }
        async function stop(s){
            if(!current(s)||s.phase!=='recording')return;
            s.phase='finishing';render();clearTimeout(s.limit);
            s.source.disconnect();void cues?.play('stop');
            await new Promise(resolve=>{s.flushed=resolve;s.node.port.postMessage('flush');s.limit=setTimeout(resolve,500);});
            if(!current(s))return;
            release(s);
            if(!s.count){dismiss();void cues?.play('error');notify('未听到可识别的语音，请重新听写。');return;}
            s.blob=wav(s.parts,s.count);s.parts=[];await transcribe(s);
        }
        async function start(){
            if(!language||active||!canEdit())return;
            const s=active={owner:identity(),phase:'starting',language,value:input.value,start:input.selectionStart,end:input.selectionEnd,parts:[],count:0,levels:[],send:false};
            cues?.warm();render();s.watch=setInterval(()=>{if(active===s&&!current(s))dismiss();},200);
            try{
                const context=s.context=new root.AudioContext({sampleRate:rate});
                await context.resume();if(!current(s))return;
                const stream=await root.navigator.mediaDevices.getUserMedia({audio:{channelCount:1},video:false});
                if(!current(s)){stream.getTracks().forEach(t=>t.stop());return;}
                s.stream=stream;await context.audioWorklet.addModule(worklet);if(!current(s))return;
                s.source=context.createMediaStreamSource(stream);
                s.node=new root.AudioWorkletNode(context,'composer-dictation-samples',{channelCount:1,channelCountMode:'explicit'});
                s.node.port.onmessage=({data})=>{
                    if(!current(s))return;
                    if(data===null){s.flushed?.();return;}
                    const take=Math.min(data.length,maxSamples-s.count);
                    if(take){s.parts.push(take===data.length?data:data.slice(0,take));s.count+=take;waveform(s,data);}
                    if(s.count>=maxSamples)void stop(s);
                };
                s.phase='recording';render();s.limit=setTimeout(()=>void stop(s),300000);
                stream.getAudioTracks()[0].onended=()=>{if(s.phase==='recording')void stop(s);};
                // Connect the microphone only after the opening chime has finished.
                await cues?.play('start');
                if(!current(s)||s.phase!=='recording')return;
                s.source.connect(s.node);s.node.connect(context.destination); // The processor outputs silence.
            }catch(error){
                if(active!==s)return;dismiss();void cues?.play('error');
                notify(error.name==='NotAllowedError'?'麦克风访问未获允许。':error.name==='NotFoundError'?'未找到可用麦克风。':'无法开始听写，请检查麦克风后重试。');
            }
        }
        function toggle(){
            if(!active){void start();return;}
            if(active.phase==='starting')dismiss();
            else if(active.phase==='recording')void stop(active);
            else if(active.phase==='retry')void transcribe(active);
        }
        function handleSubmit(){
            const s=active;
            if(!s||s.phase==='retry')return false;
            if(current(s)&&s.phase!=='starting'&&!s.send&&canSend()){
                s.send=true;render();
                if(s.phase==='recording')void stop(s);
            }
            return true;
        }
        button.onclick=toggle;cancel.onclick=cancelRecording;submit.onclick=handleSubmit;
        root.document.addEventListener('keydown',event=>{
            if(!language||event.isComposing||event.repeat||event.defaultPrevented)return;
            if(active&&event.key==='Escape'){event.preventDefault();event.stopPropagation();cancelRecording();return;}
            if(!canEdit()||event.target.closest?.('dialog,[role=dialog],.xterm,[data-codex-terminal]'))return;
            const otherEditor=event.target.closest?.("input,textarea,[contenteditable]:not([contenteditable=false])");
            if(otherEditor&&!input.contains(otherEditor)&&!toolbar.contains(otherEditor))return;
            if(root.AgentSettings?.matchesShortcut('dictation',event)){event.preventDefault();event.stopPropagation();toggle();}
        },true);
        root.addEventListener('pagehide',()=>{dismiss();cues?.dispose();});
        root.document.addEventListener('visibilitychange',()=>{if(root.document.hidden)dismiss();});
        return {dismiss,handleSubmit,refresh:render,get soundsAvailable(){return soundsAvailable();},configure(languages){
            const before=soundsAvailable();
            const preferences=[root.document.documentElement.lang,...(root.navigator.languages||[]),root.navigator.language];
            language=root.isSecureContext&&root.navigator.mediaDevices?.getUserMedia&&root.AudioContext&&root.AudioWorkletNode
                ? chooseLanguage(languages,preferences):'';
            if(!language)dismiss();render();if(before!==soundsAvailable())root.parent.postMessage({type:'agent-dictation-availability'},root.location.origin);
        }};
    }
    root.ChatComposerDictation={create,chooseLanguage};
})(window);
