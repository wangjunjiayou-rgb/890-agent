// Detect repeating percussive onsets in the selected source interval, using 10 ms energy windows.
export function rhythmPoints(samples,rate,start=0,end=samples.length/rate){
    const step=Math.max(1,Math.round(rate*.01)),first=Math.floor(start*rate),last=Math.min(samples.length,Math.ceil(end*rate));
    const attack=[],peaks=[];let lastEnergy=0,low=0;
    const alpha=1-Math.exp(-2*Math.PI*180/rate);
    for(let i=first;i<last;i+=step){
        let power=0;
        for(let j=i;j<Math.min(i+step,last);j++){const s=samples[j];low+=alpha*(s-low);power+=s*s+2*low*low;}
        const energy=Math.sqrt(power/step);attack.push(Math.max(0,energy-lastEnergy));lastEnergy=energy;
    }
    let max=0;for(const a of attack)max=Math.max(max,a);
    for(let i=1;i+1<attack.length;i++){
        if(attack[i]<Math.max(.001,max*.035) || attack[i]<attack[i-1] || attack[i]<attack[i+1])continue;
        const left=Math.max(0,i-15),right=Math.min(attack.length,i+16);
        let mean=0;for(let j=left;j<right;j++)mean+=attack[j];
        if(attack[i]<1.8*mean/(right-left))continue;
        const previous=peaks.at(-1);
        if(previous!==undefined && i-previous<14){if(attack[i]>attack[previous])peaks[peaks.length-1]=i;}
        else peaks.push(i);
    }
    const histogram=new Float64Array(111);
    for(let i=0;i<peaks.length;i++){
        for(let j=i+1;j<peaks.length && peaks[j]-peaks[i]<=110;j++){
            const lag=peaks[j]-peaks[i];if(lag<30)continue;
            const weight=Math.sqrt(attack[peaks[i]]*attack[peaks[j]])/(j-i);
            for(let k=Math.max(30,lag-3);k<=Math.min(110,lag+3);k++)histogram[k]+=weight*(4-Math.abs(k-lag));
        }
    }
    let lag=30;for(let k=31;k<=110;k++)if(histogram[k]>histogram[lag])lag=k;
    const beats=peaks.filter((p,i)=>peaks.slice(Math.max(0,i-5),i+6).some(q=>Math.abs(Math.abs(q-p)-lag)<=Math.max(3,lag*.1)));
    if(beats.length<4 || beats.length<peaks.length*.4 || !histogram[lag])throw Error('未检测到稳定节拍，可使用播放头手动切分');
    return {bpm:Math.round(60*rate/(lag*step)),points:beats.map(i=>start+i*step/rate)};
}

export async function analyzeRhythm(url,start,end,signal){
    const response=await fetch(url,{signal});if(!response.ok)throw Error('无法读取音频');
    if(Number(response.headers.get('content-length'))>64*1024*1024)throw Error('节拍分析支持 64 MB 以内的音频');
    const bytes=await response.arrayBuffer();
    if(bytes.byteLength>64*1024*1024)throw Error('节拍分析支持 64 MB 以内的音频');
    const context=new OfflineAudioContext(1,1,11025),audio=await context.decodeAudioData(bytes);
    return rhythmPoints(audio.getChannelData(0),audio.sampleRate,start,end || audio.duration);
}
