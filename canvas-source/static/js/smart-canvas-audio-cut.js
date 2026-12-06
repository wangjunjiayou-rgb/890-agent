import {rhythmPoints} from './smart-canvas-beats.js';
import {trimAudioFrames} from './smart-canvas-storyboard-audio.js';

// User-entered times are in seconds on the source recording.
export function customAudioRanges(instruction,start,end){
    const text=instruction.trim().replaceAll('，',',').replace(/[。！]$/,'');
    if(!Number.isFinite(end) || end<=start)throw Error('请先载入要切分的音频');
    const times='(?:\\d+(?:\\.\\d+)?)',unit='(?:秒|s)?';
    const pair=new RegExp('(?:第)?('+times+')\\s*'+unit+'\\s*(?:到|至|[-~～—–－])\\s*(?:第)?('+times+')\\s*'+unit,'gi');
    const pairs=[...text.matchAll(pair)].map(m=>[Number(m[1]),Number(m[2])]);
    const remove=/删除|去掉|去除|移除|剪掉/.test(text),keep=/截取|保留|提取|选取|^(?:分别)?取/.test(text);
    if(pairs.length){
        const rest=text.replace(pair,'').replace(/分别|截取|保留|提取|选取|取|删除|去掉|去除|移除|剪掉|和|以及|与|两段|片段|这一段|这段|的|、|,|\s/g,'');
        if(rest || (remove && keep))throw Error('请使用同一种操作，例如「保留 0–2 秒和 4–6 秒」');
        if(pairs.some(([a,b])=>a<start || b>end || a>=b))throw Error('选段时间超出当前素材范围');
        if(!remove)return pairs;
        const ranges=[];let cursor=start;
        for(const [a,b] of pairs.sort((x,y)=>x[0]-y[0])){
            if(a>cursor)ranges.push([cursor,a]);
            cursor=Math.max(cursor,b);
        }
        if(cursor<end)ranges.push([cursor,end]);
        if(!ranges.length)throw Error('删除后将没有可播放的片段');
        return ranges;
    }
    const pointText=text.replace(/在|第|分别|处(?=\s*切)|切开|切分|分段|切一刀|秒|s/gi,'').trim();
    const tokens=pointText.split(/\s*(?:和|与|、|,|以及)\s*/);
    if(!tokens.length || !tokens.every(t=>/^\d+(?:\.\d+)?$/.test(t)))throw Error('请填写时间范围或切点，例如「第 5 秒和第 12 秒切开」');
    const cuts=[...new Set(tokens.map(Number))].sort((a,b)=>a-b);
    if(cuts.some(p=>p<=start || p>=end))throw Error('切点需要位于当前片段内部');
    return [start,...cuts].map((a,i)=>[a,cuts[i] ?? end]);
}

// Snap a phrase boundary to the strongest timing evidence in the gap between
// two phrases. With contiguous speech the spoken boundary takes priority.
export function phraseBeatCuts(segments,points,start,end){
    return segments.slice(1).map((segment,i)=>{
        const previous=segments[i],gapStart=Math.min(previous.end,segment.start);
        const low=Math.max(gapStart,segment.start-.45,start+.061);
        const high=Math.min(segment.start,end-.061);
        const beats=points.filter(p=>p>=low && p<=high);
        return beats.length?beats.at(-1):segment.start;
    });
}

export async function readAudioPhrases(url,signal,allowEmpty=false){
    const response=await fetch('/api/canvas-audio-phrases',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({source:url}),signal});
    const data=await response.json();
    if(!response.ok){
        const reason=data.error_diagnostic || data.detail || '语句识别失败';
        if(allowEmpty && response.status===422 && reason.includes('未识别到可切分的歌词或对白'))return [];
        throw Error(data.detail || '语句识别失败');
    }
    return data.segments || [];
}

export async function prepareAudioSplit(url,mode,description,signal){
    const response=await fetch(url,{signal});
    if(!response.ok)throw Error('无法读取来源音频');
    const limit=(mode==='smart'?25:50)*1024*1024;
    if(Number(response.headers.get('content-length'))>limit)throw Error('来源文件超过切分大小上限');
    const bytes=await response.arrayBuffer();
    if(bytes.byteLength>limit)throw Error('来源文件超过切分大小上限');
    const context=new AudioContext();let buffer;
    try{buffer=await context.decodeAudioData(bytes);}finally{await context.close();}
    signal.throwIfAborted();
    let ranges;
    if(mode==='custom')ranges=customAudioRanges(description,0,buffer.duration).map(([start,end])=>({start,end}));
    else{
        const phrases=(await readAudioPhrases(url,signal,true)).filter(s=>s.start<buffer.duration && s.end>0);
        let beats=[];
        try{beats=rhythmPoints(buffer.getChannelData(0),buffer.sampleRate).points;}
        catch(error){if(!phrases.length || !error.message.includes('未检测到稳定节拍'))throw error;}
        const cuts=phrases.length?phraseBeatCuts(phrases,beats,0,buffer.duration):beats.filter((_,i)=>(i+1)%4===0);
        const starts=[{start:0,text:phrases[0]?.text}];
        for(const [i,point] of cuts.entries())if(point>starts.at(-1).start+.06 && point<buffer.duration-.06)
            starts.push({start:point,text:phrases[i+1]?.text});
        if(!phrases.length && starts.length===1)throw Error('当前音频没有可用切点，可使用自定义切分');
        ranges=starts.map((part,i)=>({...part,end:starts[i+1]?.start ?? buffer.duration}));
    }
    if(ranges.length>60)throw Error('一次最多切分 60 段，请缩短来源音频或使用自定义切分');
    if(ranges.some(({start,end})=>(end-start)*buffer.sampleRate*buffer.numberOfChannels*2+44>50*1024*1024))
        throw Error('单段 WAV 超过 50 MB，请缩短片段后再试');
    const ends=new Set(ranges.map(part=>part.end));
    return {ranges,media:({start,end})=>{
        // Adjacent clips share one exclusive boundary. Independent excerpts still include their first partial frame.
        const first=ends.has(start)?Math.ceil(start*buffer.sampleRate):Math.floor(start*buffer.sampleRate);
        const last=Math.min(buffer.length,Math.ceil(end*buffer.sampleRate));
        if(first>=last)throw Error('两个切点之间不足一个音频采样，请调整时间');
        return trimAudioFrames(buffer,first,last).blob;
    }};
}
