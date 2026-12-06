(function(root, factory){
    const api = factory();
    if(typeof module === 'object' && module.exports) module.exports = api;
    else root.CanvasImageAdjustPixels = api;
})(typeof self !== 'undefined' ? self : globalThis, function(){
    'use strict';
    const controls = [
        ['light','光线','light'],['exposure','曝光','light'],['contrast','对比度','light'],
        ['highlights','高光','light'],['shadows','阴影','light'],['whites','白色','light'],['blacks','黑色','light'],
        ['vibrance','自然饱和度','color'],['saturation','饱和度','color'],['temperature','色温','color'],['tint','色调','color'],
        ['sharpen','锐化','detail',0],['clarity','清晰度','detail',0],['grain','颗粒','detail',0],
        ['vignette','晕影','effects'],['softness','柔光','effects',0],['glow','辉光','effects',0]
    ].map(([key,label,group,min=-100]) => ({key,label,group,min,max:100}));
    const clamp = (x,a=0,b=1) => Math.max(a,Math.min(b,x));
    function normalize(values={}){
        return Object.fromEntries(controls.map(c => [c.key,clamp(Number(values[c.key]) || 0,c.min,c.max)]));
    }
    function changed(values){ const p = normalize(values); return controls.some(c => p[c.key] !== 0); }
    function validate(data,width,height){
        if(!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || data?.length !== width * height * 4){
            throw new Error('图片像素尺寸无效');
        }
    }
    function linear(v){ return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055,2.4); }
    function srgb(v){ v = clamp(v); return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v,1 / 2.4) - 0.055; }
    function smooth(v,a,b){ const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); }
    function luminance(r,g,b){ return 0.2126 * r + 0.7152 * g + 0.0722 * b; }
    // Separable alpha-weighted blur avoids dark fringes from transparent RGB pixels.
    function blur(data,width,height,radius){
        const temp = new Uint8ClampedArray(data.length), out = new Uint8ClampedArray(data.length);
        function pass(input,output,horizontal){
            const lines = horizontal ? height : width, length = horizontal ? width : height;
            const at = (line,pos) => (horizontal ? line * width + pos : pos * width + line) * 4;
            for(let line=0;line<lines;line++){
                let red=0,green=0,blue=0,alpha=0,count=0;
                const add = (pos,sign) => {
                    const i=at(line,pos), a=input[i+3]; red+=input[i]*a*sign; green+=input[i+1]*a*sign;
                    blue+=input[i+2]*a*sign; alpha+=a*sign; count+=sign;
                };
                for(let pos=0;pos<=Math.min(radius,length-1);pos++) add(pos,1);
                for(let pos=0;pos<length;pos++){
                    const i=at(line,pos); output[i]=alpha ? red/alpha : 0; output[i+1]=alpha ? green/alpha : 0;
                    output[i+2]=alpha ? blue/alpha : 0; output[i+3]=alpha/count;
                    if(pos-radius >= 0) add(pos-radius,-1);
                    if(pos+radius+1 < length) add(pos+radius+1,1);
                }
            }
        }
        pass(data,temp,true); pass(temp,out,false); return out;
    }
    function process(data,width,height,values={}){
        validate(data,width,height);
        const p=normalize(values), out=new Uint8ClampedArray(data);
        if(!changed(p)) return out;
        const exposure=Math.pow(2,p.exposure/25), contrast=Math.pow(2,p.contrast/100);
        const exposureLut=Float64Array.from({length:256},(_,value) => srgb(linear(value/255)*exposure));
        for(let i=0;i<out.length;i+=4){
            if(!data[i+3]) continue;
            let r=exposureLut[data[i]], g=exposureLut[data[i+1]], b=exposureLut[data[i+2]];
            const l=luminance(r,g,b), low=1-smooth(l,0.05,0.65), high=smooth(l,0.35,0.95);
            const tone=p.light/100*0.25 + p.shadows/100*low*0.25 + p.highlights/100*high*0.25
                + p.whites/100*smooth(l,0.65,1)*0.22 + p.blacks/100*(1-smooth(l,0,0.3))*0.22;
            r=(r-0.5)*contrast+0.5+tone; g=(g-0.5)*contrast+0.5+tone; b=(b-0.5)*contrast+0.5+tone;
            r+=p.temperature/100*0.12+p.tint/100*0.035;
            g-=p.tint/100*0.07; b-=p.temperature/100*0.12-p.tint/100*0.035;
            const gray=luminance(r,g,b), spread=Math.max(r,g,b)-Math.min(r,g,b);
            const saturation=Math.max(0,1+p.saturation/100+p.vibrance/100*(1-clamp(spread)));
            out[i]=clamp(gray+(r-gray)*saturation)*255; out[i+1]=clamp(gray+(g-gray)*saturation)*255;
            out[i+2]=clamp(gray+(b-gray)*saturation)*255;
        }
        const scale=Math.max(width,height)/1280;
        function unsharp(amount,radius){
            if(!amount) return;
            const blurred=blur(out,width,height,Math.max(1,Math.round(radius*scale)));
            for(let i=0;i<out.length;i+=4){
                if(!out[i+3]) continue;
                for(let c=0;c<3;c++) out[i+c]+=amount*(out[i+c]-blurred[i+c]);
            }
        }
        unsharp(p.sharpen/100*1.8,1); unsharp(p.clarity/100*0.8,10);
        if(p.softness || p.glow){
            const blurred=blur(out,width,height,Math.max(1,Math.round(12*scale)));
            for(let i=0;i<out.length;i+=4){
                if(!out[i+3]) continue;
                const highlight=smooth(luminance(blurred[i]/255,blurred[i+1]/255,blurred[i+2]/255),0.35,0.9);
                for(let c=0;c<3;c++){
                    const base=out[i+c]/255, haze=blurred[i+c]/255;
                    const soft=base+(haze-base)*p.softness/100*0.6;
                    out[i+c]=clamp(soft+(1-soft)*haze*highlight*p.glow/100*0.6)*255;
                }
            }
        }
        if(p.grain || p.vignette){
            for(let y=0;y<height;y++) for(let x=0;x<width;x++){
                const i=(y*width+x)*4; if(!out[i+3]) continue;
                const distance=Math.hypot((x+0.5-width/2)/(width/2),(y+0.5-height/2)/(height/2));
                const shade=p.vignette/100*smooth(distance,0.2,1.4)*0.8;
                let hash=Math.imul(x+1,374761393)^Math.imul(y+1,668265263);
                hash=Math.imul(hash^(hash>>>13),1274126177);
                const noise=((hash>>>0)/4294967295-0.5)*p.grain/100*36;
                for(let c=0;c<3;c++) out[i+c]=(shade>=0 ? out[i+c]*(1-shade) : out[i+c]+(255-out[i+c])*-shade)+noise;
            }
        }
        return out;
    }
    function automatic(data,width,height){
        validate(data,width,height);
        const histogram=new Float64Array(256), peaks=new Float64Array(256); let count=0, saturation=0;
        for(let i=0;i<data.length;i+=4){
            if(!data[i+3]) continue;
            const weight=data[i+3]/255, max=Math.max(data[i],data[i+1],data[i+2]), min=Math.min(data[i],data[i+1],data[i+2]);
            histogram[Math.round(luminance(data[i],data[i+1],data[i+2]))]+=weight;
            peaks[max]+=weight; saturation+=weight*(max ? (max-min)/max : 0); count+=weight;
        }
        if(!count) return normalize();
        const percentile=(fraction,bins=histogram) => {
            let total=0; for(let i=0;i<256;i++){ total+=bins[i]; if(total>=count*fraction) return i; } return 255;
        };
        const mid=percentile(0.5), low=percentile(0.05), high=percentile(0.95);
        // Flat fills, white backgrounds and high-key artwork are not exposure errors.
        if(high-low<24) return normalize();
        // JPEG/PNG highlights cannot be recovered by making white pixels gray.
        // Lift only clearly dark images, at most half a stop, within channel headroom.
        const headroom=Math.max(0,25*Math.log2(linear(0.98)/Math.max(0.015,linear(percentile(0.99,peaks)/255))));
        const exposure=mid<100 && high<225
            ? Math.floor(Math.min(12,headroom,Math.max(0,25*Math.log2(linear(100/255)/Math.max(0.015,linear(mid/255)))*0.5))) : 0;
        const parameters=normalize({exposure,
            shadows:mid<110 && low<40 && high>150 ? Math.round(6*(1-low/40)) : 0,
            contrast:low>15 && high<235 ? Math.round(6*clamp((150-(high-low))/100)) : 0,
            vibrance:Math.round(4*clamp(1-saturation/count))});
        // A small detail lift complements otherwise nearly neutral automatic edits.
        if(parameters.exposure<=3 && parameters.shadows<=2 && parameters.contrast<=2) parameters.sharpen=35;
        return parameters;
    }
    return {controls,normalize,changed,process,automatic};
});
