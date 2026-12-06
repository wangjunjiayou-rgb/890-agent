function hex(rgb) {
    return '#'+rgb.map(value=>Math.round(value).toString(16).padStart(2,'0')).join('').toUpperCase();
}

function rankedColors(data,count) {
    const bins=new Map();
    for(let i=0;i<data.length;i+=4){
        if(data[i+3]<128)continue;
        const key=(data[i]>>4)*256+(data[i+1]>>4)*16+(data[i+2]>>4);
        let bin=bins.get(key);
        if(!bin){bin={rgb:[0,0,0],count:0};bins.set(key,bin);}
        bin.count++;
        for(let k=0;k<3;k++)bin.rgb[k]+=data[i+k];
    }
    const chosen=[],deferred=[];
    for(const bin of [...bins.values()].sort((a,b)=>b.count-a.count)){
        const rgb=bin.rgb.map(sum=>sum/bin.count);
        if(chosen.length<count && chosen.every(other=>other.reduce((delta,v,k)=>delta+Math.abs(v-rgb[k]),0)>=96))chosen.push(rgb);
        else deferred.push(rgb);
    }
    return chosen.concat(deferred.slice(0,Math.max(0,count-chosen.length))).map(hex);
}

export function createPaletteSampler(image) {
    const width=image.naturalWidth || image.width,height=image.naturalHeight || image.height;
    if(!width || !height)throw Error('图片无法读取取色点，请重新上传');
    const scale=Math.min(1,96/Math.max(width,height)),canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
    const ctx=canvas.getContext('2d');
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    const {data}=ctx.getImageData(0,0,canvas.width,canvas.height);
    const pixel=document.createElement('canvas');pixel.width=pixel.height=1;
    const reader=pixel.getContext('2d',{willReadFrequently:true});
    function anchor(color) {
        if(!/^#[a-f\d]{6}$/i.test(color))return null;
        const rgb=[1,3,5].map(start=>parseInt(color.slice(start,start+2),16));
        let nearest=-1,minDistance=Infinity;
        for(let i=0;i<data.length;i+=4){
            if(data[i+3]<128)continue;
            const distance=(rgb[0]-data[i])**2+(rgb[1]-data[i+1])**2+(rgb[2]-data[i+2])**2;
            if(distance<minDistance){minDistance=distance;nearest=i/4;}
            if(distance===0)break;
        }
        if(nearest<0)return null;
        return {color,x:(nearest%canvas.width+.5)/canvas.width,y:(Math.floor(nearest/canvas.width)+.5)/canvas.height};
    }
    return {
        colors(count=5){return rankedColors(data,count);},
        anchors(colors,previous=[]){return colors.map((color,i)=>previous[i]?.color===color?previous[i]:anchor(color));},
        pick(x,y,clampOutside=false){
            if(!Number.isFinite(x) || !Number.isFinite(y) || (!clampOutside && (x<0 || x>1 || y<0 || y>1)))return null;
            x=Math.max(0,Math.min(1,x));y=Math.max(0,Math.min(1,y));
            const px=Math.min(width-1,Math.floor(x*width)),py=Math.min(height-1,Math.floor(y*height));
            reader.clearRect(0,0,1,1);reader.drawImage(image,px,py,1,1,0,0,1,1);
            const color=reader.getImageData(0,0,1,1).data;
            return color[3]<128?null:{x,y,color:hex([color[0],color[1],color[2]])};
        }
    };
}
