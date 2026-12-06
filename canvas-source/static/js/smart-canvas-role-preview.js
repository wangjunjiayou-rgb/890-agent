// Each control operates inside an ellipse around an anatomical landmark.
// Radii are fractions of the face or shoulder width, independently of the photo's crop.
const effects=new Map();
function control(names,regions,rx,ry,edits){
    for(const name of names.split('|'))effects.set(name,{regions:regions.split(' '),rx,ry,edits});
}
function paired(names,region,rx,ry,edits){
    for(const side of ['左','右']){
        for(const name of names.split('|'))control(name.replace('侧',side),region+side,rx,ry,edits);
    }
}
control('质感磨皮','face',.58,.69,{smooth:.86});
control('皮肤纹理（脸部）','face',.57,.67,{smooth:-.85});
control('皮肤透亮','face',.6,.74,{light:29});
control('皮肤红润','cheek左 cheek右',.28,.28,{red:35,blue:7});
control('皮肤美白','face',.62,.75,{light:38,blue:7});
paired('亮眼（侧）','eye',.16,.10,{light:35});
paired('眼睛大小（侧）','eye',.21,.13,{sx:.44,sy:.5});
paired('眼宽（侧）','eye',.23,.13,{sx:.48});
paired('眼高（侧）','eye',.19,.12,{sy:.6});
paired('眼距（侧）','eye',.24,.15,{out:.25});
paired('眼睑-侧','eye',.18,.10,{sy:.44,dy:-.14});
paired('眼睛倾斜-侧','eye',.21,.14,{tilt:.32});
paired('开眼角-侧','outerEye',.15,.09,{out:.3,dy:-.08});
paired('眼睛上下-侧','eye',.21,.14,{dy:-.34});
paired('眉毛间距（侧）','brow',.22,.10,{out:.28});
paired('眉毛上下（侧）','brow',.22,.12,{dy:-.38});
paired('眉峰（侧）','browPeak',.12,.1,{dy:-.45});
paired('眉毛粗细（侧）','brow',.2,.075,{sy:.52});
paired('眉毛倾斜（侧）','brow',.22,.1,{tilt:.45});
control('眉毛增强','brow左 brow右',.18,.065,{light:-35});
control('山根','bridge',.14,.23,{sx:.3,light:7});
control('鼻梁','bridge',.15,.3,{sx:-.35});
control('鼻尖','nose',.15,.14,{dy:-.3,sy:.15});
control('鼻子长短','nose',.20,.26,{dy:.32});
control('鼻子大小','nose',.24,.22,{sx:.43,sy:.32});
control('鼻翼','nose',.22,.13,{sx:.55});
control('嘴巴上下','mouth',.29,.19,{dy:-.38});
control('丰下唇','lowerLip',.20,.10,{sy:.56,dy:.12});
control('嘴巴宽度','mouth',.28,.16,{sx:.52});
control('丰唇','mouth',.25,.12,{sy:.57});
control('嘴角调整','lipCorner左 lipCorner右',.12,.12,{dy:-.39});
control('嘴巴倾斜','mouth',.27,.15,{tilt:.4});
control('嘴巴大小','mouth',.31,.2,{sx:.4,sy:.4});
control('丰上唇','upperLip',.20,.1,{sy:.54,dy:-.14});
control('唇妆增强','mouth',.22,.08,{red:40,blue:7});
control('额头','forehead',.43,.30,{dy:-.32});
control('V 脸','jaw左 jaw右',.27,.31,{out:-.38,dy:.06});
control('小脸','face',.72,.85,{sx:-.24,sy:-.18});
control('脸部宽度','face',.72,.8,{sx:.32});
control('下巴高度','chin',.40,.29,{dy:.38});
paired('下颌（侧）','jaw',.28,.32,{out:.34});
paired('颧骨（侧）','cheek',.27,.25,{out:.33});
paired('太阳穴（侧）','temple',.24,.27,{out:.34});
control('中庭','nose',.45,.35,{dy:.24});
control('下庭','chin',.44,.34,{dy:.35});
control('人中','upperLip',.24,.16,{dy:.34});
const faceEffects=new Set(effects.keys());
control('丰胸','chest',.55,.42,{sx:.28,sy:.15});
control('AI 增高','upperBody',.93,1.25,{dy:-.14});
control('长腿','knee左 knee右',.49,.89,{dy:.18,sy:.12});
control('直角肩','shoulder左 shoulder右',.37,.37,{dy:-.28,out:.12});
control('小头','head',.7,.86,{sx:-.25,sy:-.2});
control('瘦身','waist',.9,.99,{sx:-.32});
control('瘦肚子','waist',.66,.42,{sx:-.34});
control('瘦手臂','arm左 arm右',.22,.58,{sx:-.4});
control('美臀','hip',.70,.43,{sx:.29,dy:-.1});
control('瘦腿','thigh左 thigh右',.28,.70,{sx:-.4});
control('美腰','waist',.66,.48,{sx:-.45});
control('肩膀宽度','shoulder左 shoulder右',.47,.45,{out:.33});

export const supportsRolePreview=key=>effects.has(key);

export function roleSliderValues(style){
    return Object.fromEntries([...effects.keys()].filter(key=>Number(style[key])).map(key=>[key,Number(style[key])]));
}

const midpoint=(a,b,t=.5)=>[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];

function regions(w,h,view,{face,body}){
    const absolute=points=>points?.map(p=>[p[0]*w,p[1]*h,p[2]]);
    const f=absolute(face),p=absolute(body);
    const half=view==='半身';
    const nose=f?.[1] || p?.[0] || [w*.5,h*(half ? .42 : .14)];
    const fw=Math.max(8,f?Math.hypot(f[234][0]-f[454][0],f[234][1]-f[454][1]):
        p?Math.hypot(p[7][0]-p[8][0],p[7][1]-p[8][1])*1.17:w*(half ? .41 : .17));
    const rel=(x,y)=>[nose[0]+x*fw,nose[1]+y*fw];
    const centers={face:[...(f?midpoint(f[10],f[152]):rel(0,0)),fw]};
    function place(name,point,scale=fw){centers[name]=[point[0],point[1],scale];}
    const point=(name,index,x,y)=>place(name,f?.[index] || rel(x,y));
    point('forehead',10,0,-.45);point('nose',1,0,0);point('bridge',168,0,-.15);point('chin',152,0,.49);
    point('upperLip',0,0,.17);point('lowerLip',17,0,.24);place('mouth',f?midpoint(f[13],f[14]):rel(0,.21));
    for(const [side,d,eyeInner,eyeOuter,brow,peak,cheek,jaw,temple,corner] of [
        ['左',-1,133,33,105,70,123,172,127,61],['右',1,362,263,334,300,352,397,356,291]]){
        const eye=f?midpoint(f[eyeInner],f[eyeOuter]):rel(d*.22,-.19);
        place('eye'+side,eye);point('outerEye'+side,eyeOuter,d*.32,-.19);
        point('brow'+side,brow,d*.22,-.30);
        point('browPeak'+side,peak,d*.29,-.33);point('cheek'+side,cheek,d*.33,.06);
        point('jaw'+side,jaw,d*.35,.30);point('temple'+side,temple,d*.43,-.22);point('lipCorner'+side,corner,d*.17,.21);
    }
    const sw=p && p[11][2]>.45 && p[12][2]>.45?Math.max(fw,Math.hypot(p[11][0]-p[12][0],p[11][1]-p[12][1])):fw*2.35;
    const joint=(i,d,y)=>p && p[i][2]>.4?p[i]:[nose[0]+d*sw,nose[1]+sw*y];
    const shoulders=[joint(12,-.5,.65),joint(11,.5,.65)],hips=[joint(24,-.34,1.9),joint(23,.34,1.9)];
    const shoulder=midpoint(...shoulders),hip=midpoint(...hips);
    place('chest',midpoint(shoulder,hip,.3),sw);place('upperBody',midpoint(shoulder,hip,.20),sw);
    place('waist',midpoint(shoulder,hip,.72),sw);place('hip',hip,sw);
    place('head',centers.face,fw);
    for(const [n,side,d] of [[0,'左',-1],[1,'右',1]]){
        const knee=joint(n?25:26,d*.26,3),elbow=joint(n?13:14,d*.57,1.35);
        place('shoulder'+side,shoulders[n],sw);place('arm'+side,midpoint(shoulders[n],elbow,.6),sw);
        place('knee'+side,knee,sw);place('thigh'+side,midpoint(hips[n],knee),sw);
    }
    return centers;
}

// MediaPipe face contours. Brightening skin should leave the eyes, brows and lips alone.
const skinContours=[
    [10,338,297,332,284,251,389,356,454,323,361,288,397,365,379,378,400,377,152,148,176,149,150,136,172,58,132,93,234,127,162,21,54,103,67,109],
    [33,7,163,144,145,153,154,155,133,173,157,158,159,160,161,246],
    [263,249,390,373,374,380,381,382,362,398,384,385,386,387,388,466],
    [70,63,105,66,107,55,65,52,53,46], [336,296,334,293,300,276,283,282,295,285],
    [61,40,37,0,267,270,291,321,314,17,84,91]
];
const whiteningRates=[.18,.19,.22];
function enlargeEye(photo,left,value,dx,dy){
    const {w,h}=photo,face=photo.landmarks.face;
    const point=id=>[face[id][0]*w,face[id][1]*h];
    const [outerX,outerY]=point(33),[farX,farY]=point(263);
    const eyeSpan=Math.hypot(farX-outerX,farY-outerY)||1,ux=(farX-outerX)/eyeSpan,uy=(farY-outerY)/eyeSpan;
    const [lx,ly]=point(234),[rx,ry]=point(454),[tx,ty]=point(10),[bx,by]=point(152);
    const width=Math.max(10,Math.abs((rx-lx)*ux+(ry-ly)*uy)),height=Math.max(10,Math.abs(-(bx-tx)*uy+(by-ty)*ux));
    const [x1,y1]=point(left?33:362),[x2,y2]=point(left?133:263);
    const cx=(x1+x2)/2,cy=(y1+y2)/2;
    const a=Math.max(.18*width,.85*Math.abs((x1-x2)*ux+(y1-y2)*uy)),b=.15*height;
    const bound=Math.ceil(Math.max(a,b))+1;
    for(let y=Math.max(0,Math.floor(cy-bound));y<Math.min(h,cy+bound);y++){
        for(let x=Math.max(0,Math.floor(cx-bound));x<Math.min(w,cx+bound);x++){
            const px=x+.5-cx,py=y+.5-cy,u=(px*ux+py*uy)/a,v=(-px*uy+py*ux)/b;
            const radius=u*u+v*v;
            if(radius>=1)continue;
            // The reference scales vertices forward; invert that scale for pixel sampling.
            let scale=1;
            for(let i=0;i<3;i++)scale=1+.135*value*Math.max(0,1-radius/(scale*scale))**2;
            dx[y*w+x]+=px*(1-1/scale);dy[y*w+x]+=py*(1-1/scale);
        }
    }
}
// Face landmarks stop short of the hairline on exposed foreheads. Extend only through
// face skin connected to this subject, above the brows and between their cheekbones.
function includeForeheadSkin(photo,hairNeighbors){
    const {w,h,landmarks:{face},occluders,skinMask}=photo;
    const point=i=>[face[i][0]*w,face[i][1]*h];
    const [cx,cy]=point(10),[ex,ey]=point(33),[fx,fy]=point(263);
    const span=Math.hypot(fx-ex,fy-ey);
    if(!span)return;
    const ux=(fx-ex)/span,uy=(fy-ey)/span;
    const across=([x,y])=>(x-cx)*ux+(y-cy)*uy;
    const down=([x,y])=>(y-cy)*ux-(x-cx)*uy;
    const left=across(point(234)),right=across(point(454));
    const top=-down(point(1)),bottom=Math.min(down(point(105)),down(point(334)))/2;
    const pixels=w*h,allowed=new Uint8Array(pixels),queue=new Uint32Array(pixels);
    let end=0;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const a=(x+.5-cx)*ux+(y+.5-cy)*uy,b=(y+.5-cy)*ux-(x+.5-cx)*uy;
        if(a<left||a>right||b<top||b>bottom)continue;
        const p=Math.floor(y*occluders.h/h)*occluders.w+Math.floor(x*occluders.w/w);
        if(occluders.labels[p]!==3||hairNeighbors[p])continue;
        const i=y*w+x;
        if(skinMask[i*4+3]>=128){allowed[i]=2;queue[end++]=i;}else allowed[i]=1;
    }
    function visit(i){
        if(allowed[i]===1){allowed[i]=2;queue[end++]=i;}
    }
    for(let n=0;n<end;n++){
        const i=queue[n],x=i%w;
        if(x>0)visit(i-1);
        if(x<w-1)visit(i+1);
        visit(i-w);visit(i+w);
    }
    for(let n=0;n<end;n++){
        const i=queue[n],x=i%w;
        // Feather the semantic boundary inward so hair and glasses keep their original color.
        const neighbors=Number(x>0&&allowed[i-1]===2)+Number(x<w-1&&allowed[i+1]===2)+Number(allowed[i-w]===2)+Number(allowed[i+w]===2);
        skinMask[i*4+3]=Math.max(skinMask[i*4+3],255*(neighbors+1)/5);
    }
}

function whiteningMask(photo){
    const face=photo.landmarks?.face;
    if(!face)return null;
    if(photo.skinMask)return photo.skinMask;
    const canvas=document.createElement('canvas');canvas.width=photo.w;canvas.height=photo.h;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    const width=Math.hypot((face[234][0]-face[454][0])*photo.w,(face[234][1]-face[454][1])*photo.h);
    ctx.filter='blur('+Math.max(.5,width*.009)+'px)';
    ctx.beginPath();
    for(const contour of skinContours){
        for(const [i,index] of contour.entries()){
            const [x,y]=face[index];
            if(i===0)ctx.moveTo(x*photo.w,y*photo.h);else ctx.lineTo(x*photo.w,y*photo.h);
        }
        ctx.closePath();
    }
    ctx.fill('evenodd');
    photo.skinMask=ctx.getImageData(0,0,photo.w,photo.h).data;
    const mask=photo.occluders;
    if(mask){
        let skinArea=0,coveredArea=0;
        const covered=[];
        // One cell in the segmenter's 256 × 256 input distinguishes the hair interior
        // from mixed hairline pixels, even when hair covers very little of the face.
        const hairNeighbors=new Uint8Array(mask.labels.length),rx=Math.max(1,Math.round(mask.w/256)),ry=Math.max(1,Math.round(mask.h/256));
        for(let y=0;y<mask.h;y++)for(let x=0;x<mask.w;x++){
            const p=y*mask.w+x;
            if(mask.labels[p]!==1&&mask.labels[p]!==3)continue;
            hairNeighbors[p]=Number(mask.labels[y*mask.w+Math.max(0,x-rx)]===1)+Number(mask.labels[y*mask.w+Math.min(mask.w-1,x+rx)]===1)
                +Number(mask.labels[Math.max(0,y-ry)*mask.w+x]===1)+Number(mask.labels[Math.min(mask.h-1,y+ry)*mask.w+x]===1);
        }
        for(let y=0;y<photo.h;y++)for(let x=0;x<photo.w;x++){
            const at=4*(y*photo.w+x)+3,alpha=photo.skinMask[at];
            if(!alpha)continue;
            skinArea+=alpha;
            const p=Math.floor(y*mask.h/photo.h)*mask.w+Math.floor(x*mask.w/photo.w),category=mask.labels[p];
            if(category===1||category===4||category===5){covered.push(at);coveredArea+=alpha;}
            if(category===1&&hairNeighbors[p]===4)photo.skinMask[at]=0;
        }
        // A narrow disagreement along the hairline is common even on a clear face.
        // Feather in the exclusion as the overlap grows beyond that contour uncertainty.
        const strength=Math.min(1,Math.max(0,(coveredArea/Math.max(1,skinArea)-.08)/.04));
        if(strength)for(const at of covered)photo.skinMask[at]*=1-strength;
        includeForeheadSkin(photo,hairNeighbors);
    }
    return photo.skinMask;
}

function render(photo,ctx,style,base,view){
    const {w,h,source,blur,result,maps}=photo;
    const centers=regions(w,h,view,photo.landmarks || {});
    const [dx,dy,red,green,blue,smooth]=maps;
    for(const map of maps)map.fill(0);
    let active=false;
    const whitening=((Number(style['皮肤美白']) || 0)-(Number(base['皮肤美白']) || 0))/100;
    const awaitingOccluders=photo.skinRequested&&photo.occluders===undefined;
    const skin=whitening && !awaitingOccluders && whiteningMask(photo);
    for(const [key,{regions:targets,rx,ry,edits}] of effects){
        const value=((Number(style[key]) || 0)-(Number(base[key]) || 0))/100;
        if(!value || (faceEffects.has(key) && !photo.landmarks?.face))continue;
        active=true;
        if(key==='皮肤美白' && (awaitingOccluders || skin))continue;
        if(photo.landmarks?.face && (key==='眼睛大小（左）' || key==='眼睛大小（右）')){
            enlargeEye(photo,key==='眼睛大小（左）',value,dx,dy);continue;
        }
        for(const target of targets){
            const [cx,cy,scale]=centers[target],a=rx*scale,b=ry*scale;
            const left=Math.max(0,Math.floor(cx-a)),right=Math.min(w,Math.ceil(cx+a));
            const top=Math.max(0,Math.floor(cy-b)),bottom=Math.min(h,Math.ceil(cy+b));
            const side=target.endsWith('左')?-1:1;
            const moveX=side*(edits.out || 0),moveY=edits.dy || 0,tilt=side*(edits.tilt || 0);
            const light=edits.light || 0;
            for(let y=top;y<bottom;y++){
                const v=(y-cy)/b;
                for(let x=left;x<right;x++){
                    const u=(x-cx)/a,edge=1-u*u-v*v;
                    if(edge<=0)continue;
                    const k=value*edge*edge,i=y*w+x;
                    dx[i]+=k*a*(moveX+u*(edits.sx || 0));dy[i]+=k*b*(moveY+v*(edits.sy || 0)+u*tilt);
                    red[i]+=k*(light+(edits.red || 0));green[i]+=k*light;blue[i]+=k*(light+(edits.blue || 0));smooth[i]+=k*(edits.smooth || 0);
                }
            }
        }
    }
    if(!active){ctx.putImageData(source,0,0);return;}
    const raw=source.data,low=blur.data,out=result.data;
    for(let i=0;i<w*h;i++){
        const at=4*i;
        if(!(dx[i] || dy[i] || red[i] || green[i] || blue[i] || smooth[i] || skin && skin[at+3])){
            out[at]=raw[at];out[at+1]=raw[at+1];out[at+2]=raw[at+2];out[at+3]=raw[at+3];continue;
        }
        const x=Math.max(0,Math.min(w-1,i%w-dx[i])),y=Math.max(0,Math.min(h-1,Math.floor(i/w)-dy[i]));
        const x0=Math.floor(x),x1=Math.min(w-1,x0+1),y0=Math.floor(y),y1=Math.min(h-1,y0+1),tx=x-x0,ty=y-y0;
        const ul=4*(y0*w+x0),ur=4*(y0*w+x1),ll=4*(y1*w+x0),lr=4*(y1*w+x1);
        for(let c=0;c<4;c++){
            const val=(raw[ul+c]*(1-tx)+raw[ur+c]*tx)*(1-ty)+(raw[ll+c]*(1-tx)+raw[lr+c]*tx)*ty;
            const color=c===0?red[i]:c===1?green[i]:blue[i];
            if(c===3){out[at+c]=val;continue;}
            const adjusted=val+color+(low[ul+c]-raw[ul+c])*Math.min(1,smooth[i]);
            const whiteningMix=skin?whitening*skin[ul+3]/255*whiteningRates[c]:0;
            out[at+c]=adjusted+(255-adjusted)*whiteningMix;
        }
    }
    ctx.putImageData(result,0,0);
}

export function rolePreview(){
    // Keep only the current portrait and full-body raster while this editor is open.
    const photos=new Map();
    let worker,active,frame,closed=false;
    function update(){
        if(frame || !active)return;
        frame=requestAnimationFrame(()=>{
            frame=0;
            if(!active?.photo || !active.canvas.isConnected)return;
            const {photo,canvas,style,base,view}=active;
            if(canvas.width!==photo.w || canvas.height!==photo.h){canvas.width=photo.w;canvas.height=photo.h;}
            const whitening=Number(style['皮肤美白']||0)!==Number(base['皮肤美白']||0);
            if(whitening&&photo.landmarks?.face&&worker&&!photo.skinRequested){
                photo.skinRequested=true;
                const id=photo.landmarks.id;
                createImageBitmap(photo.source).then(image=>{
                    if(closed){image.close();return;}
                    worker.postMessage({id,image,skinOnly:true,eyes:[photo.landmarks.face[468],photo.landmarks.face[473]]},[image]);
                }).catch(()=>{photo.occluders=null;update();});
            }
            render(photo,canvas.getContext('2d'),style,base,view);
            canvas.hidden=false;
        });
    }
    async function prepare(img){
        await img.decode();
        const scale=Math.min(1,640/Math.max(img.naturalWidth,img.naturalHeight));
        const w=Math.max(1,Math.round(img.naturalWidth*scale)),h=Math.max(1,Math.round(img.naturalHeight*scale));
        const buffer=document.createElement('canvas');buffer.width=w;buffer.height=h;
        const ctx=buffer.getContext('2d',{willReadFrequently:true});
        ctx.drawImage(img,0,0,w,h);const source=ctx.getImageData(0,0,w,h);
        ctx.clearRect(0,0,w,h);ctx.filter='blur('+Math.max(1,Math.round(Math.min(w,h)/180))+'px)';ctx.drawImage(img,0,0,w,h);
        const photo={w,h,source,blur:ctx.getImageData(0,0,w,h),result:ctx.createImageData(w,h),maps:Array.from({length:6},()=>new Float32Array(w*h))};
        if(!closed && typeof Worker!=='undefined'){
            if(!worker){
                worker=new Worker(import.meta.resolve('./smart-canvas-role-landmarks.js'));
                worker.onmessage=({data})=>{photos.get(data.id)?.then(p=>{
                    if('occluders' in data){p.occluders=data.occluders;p.skinMask=null;}
                    else p.landmarks=data;
                    update();
                });};
            }
            createImageBitmap(img,{resizeWidth:w,resizeHeight:h}).then(image=>{
                if(closed){image.close();return;}
                worker.postMessage({id:img.src,image},[image]);
            }).catch(()=>{});
        }
        return photo;
    }
    return {
        show(canvas,img,view,style,base){
            const entry={canvas,view,style,base};active=entry;
            if(!photos.has(img.src)){
                if(photos.size>=2)photos.delete(photos.keys().next().value);
                photos.set(img.src,prepare(img));
            }
            photos.get(img.src).then(photo=>{if(active===entry){entry.photo=photo;update();}}).catch(()=>{photos.delete(img.src);});
        },
        update,
        close(){closed=true;active=null;cancelAnimationFrame(frame);worker?.terminate();photos.clear();}
    };
}
