class DictationSamples extends AudioWorkletProcessor {
    constructor() {
        super();
        this.buffer=new Int16Array(2048);
        this.used=0;
        this.port.onmessage=()=>{this.flush();this.port.postMessage(null);};
    }
    flush() {
        if(!this.used)return;
        const bytes=this.buffer.slice(0,this.used);
        this.port.postMessage(bytes,[bytes.buffer]);this.used=0;
    }
    process(inputs) {
        const samples=inputs[0]?.[0];
        if(samples)for(const sample of samples){
            this.buffer[this.used++]=Math.round(Math.max(-1,Math.min(1,sample))*(sample<0?32768:32767));
            if(this.used===this.buffer.length)this.flush();
        }
        return true;
    }
}
registerProcessor('composer-dictation-samples',DictationSamples);
