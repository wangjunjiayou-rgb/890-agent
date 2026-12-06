const compass=[['front','前方'],['front-right','右前方'],['right','右侧'],['back-right','右后方'],['back','后方'],['back-left','左后方'],['left','左侧'],['front-left','左前方']];
function vector(azimuth,elevation){
    const a=azimuth*Math.PI/180,e=elevation*Math.PI/180;
    return [Math.sin(a)*Math.cos(e),Math.sin(e),Math.cos(a)*Math.cos(e)];
}
export const lightDirections=new Map();
for(const [prefix,name,elevation] of [['','',0],['high-','上方',35],['low-','下方',-35]]){
    compass.forEach(([id,label],i)=>lightDirections.set(prefix+id,{label:label+name,v:vector(i*45,elevation)}));
}
lightDirections.set('top',{label:'顶部',v:[0,1,0]});lightDirections.set('bottom',{label:'底部',v:[0,-1,0]});
export const rearLight=id=>id.includes('back');
const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
const bound=(x,min,max)=>Math.max(min,Math.min(max,x));

// Project the light rig and the source photo in the same coordinate space.
export function lightScene(canvas,image,state,onMove){
    const ctx=canvas.getContext('2d'),size=200,cx=size/2,cy=size/2,r=78;
    const density=Math.min(3,devicePixelRatio || 1);canvas.width=canvas.height=Math.round(size*density);
    let drag=null;
    function basis(){
        const a=state.front?0:Math.atan2(11,10),e=state.front?0:Math.atan2(8,Math.hypot(11,10));
        return [[Math.cos(a),0,-Math.sin(a)],[-Math.sin(e)*Math.sin(a),Math.cos(e),-Math.sin(e)*Math.cos(a)],[Math.cos(e)*Math.sin(a),Math.sin(e),Math.cos(e)*Math.cos(a)]];
    }
    function project(v){
        const [right,up,eye]=basis();return {x:cx+r*dot(right,v),y:cy-r*dot(up,v),depth:dot(eye,v)};
    }
    function closest(v,rim){
        let best,score=-Infinity;
        for(const [id,d] of lightDirections){const value=dot(v,d.v);if((!rim || rearLight(id)) && value>score){score=value;best=id;}}
        return best;
    }
    function lightFor(key){
        return drag?.key===key?drag.current:lightDirections.get(state[key]).v;
    }
    function beam(v,rim){
        const p=project(v),color=rim?'#b4d6ff':state.color;
        const dx=p.x-cx,dy=p.y-cy,length=Math.hypot(dx,dy)||1,w=15;
        const gradient=ctx.createLinearGradient(p.x,p.y,cx+.01,cy+.01);
        gradient.addColorStop(0,color+'a0');gradient.addColorStop(1,color+'08');
        ctx.fillStyle=gradient;ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(cx+dy/length*w,cy-dx/length*w);ctx.lineTo(cx-dy/length*w,cy+dx/length*w);ctx.closePath();ctx.fill();
        ctx.beginPath();ctx.arc(p.x,p.y,5,0,2*Math.PI);ctx.fillStyle=color;ctx.fill();ctx.strokeStyle='#fff';ctx.stroke();
    }
    function draw(){
        ctx.setTransform(density,0,0,density,0,0);ctx.clearRect(0,0,size,size);ctx.fillStyle='#191919';ctx.fillRect(0,0,size,size);
        function arc(values){
            ctx.beginPath();values.forEach((v,i)=>{const p=project(v);i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y);});ctx.stroke();
        }
        ctx.lineWidth=.65;ctx.strokeStyle='#393939';
        for(const e of [-35,0,35])arc(Array.from({length:73},(_,i)=>vector(i*5,e)));
        for(const a of [0,45,90,135])arc(Array.from({length:73},(_,i)=>vector(a,i*5)));
        for(const {v} of lightDirections.values()){
            const p=project(v);ctx.beginPath();ctx.arc(p.x,p.y,p.depth>=0?2:1.3,0,2*Math.PI);ctx.fillStyle=p.depth>=0?'#828282':'#484848';ctx.fill();
        }
        const lighting=lightFor('direction'),rim=lightFor('rimDirection');
        if(project(lighting).depth<0)beam(lighting,false);if(state.rim && project(rim).depth<0)beam(rim,true);
        const aspect=image.naturalWidth/image.naturalHeight,w=Math.min(93,93*aspect),h=w/aspect;
        const [right,up]=basis();
        ctx.save();ctx.transform(right[0],-up[0],-right[1],up[1],cx,cy);
        ctx.beginPath();ctx.rect(-w/2,-h/2,w,h);ctx.clip();ctx.drawImage(image,-w/2,-h/2,w,h);
        if(state.touched.direction || state.touched.brightness || state.touched.color || state.rim){
            const gx=lighting[0]*w*.72,gy=-lighting[1]*h*.72;
            const gradient=ctx.createRadialGradient(gx,gy,0,gx,gy,Math.max(w,h)*1.15);
            const intensity=state.brightness/100;
            ctx.fillStyle='rgba(0,0,0,'+(.20+.42*(1-intensity)+.18*Math.max(0,-lighting[2]))+')';ctx.fillRect(-w/2,-h/2,w,h);
            gradient.addColorStop(0,state.color+Math.round(60+intensity*145).toString(16).padStart(2,'0'));gradient.addColorStop(1,state.color+'00');
            ctx.globalCompositeOperation='screen';ctx.fillStyle=gradient;ctx.fillRect(-w/2,-h/2,w,h);
        }
        ctx.restore();
        if(project(lighting).depth>=0)beam(lighting,false);if(state.rim && project(rim).depth>=0)beam(rim,true);
    }
    function point(e){const box=canvas.getBoundingClientRect();return [(e.clientX-box.left)*size/box.width,(e.clientY-box.top)*size/box.height];}
    function sphere(x,y){
        let u=(x-cx)/r,v=(cy-y)/r;const length=Math.hypot(u,v);
        if(length>1){u/=length;v/=length;}
        const z=Math.sqrt(Math.max(0,1-u*u-v*v)),[right,up,eye]=basis();
        return right.map((c,i)=>u*c+v*up[i]+z*eye[i]);
    }
    canvas.onpointerdown=e=>{
        if(e.button!==0)return;
        const [x,y]=point(e),rim=project(lightFor('rimDirection')),key=state.rim && Math.hypot(x-rim.x,y-rim.y)<12?'rimDirection':'direction';
        if(Math.hypot(x-cx,y-cy)>r+11)return;
        const start=sphere(x,y),current=lightFor(key);drag={key,start,current,initial:current};canvas.setPointerCapture(e.pointerId);
    };
    canvas.onpointermove=e=>{
        if(!drag)return;
        const v=sphere(...point(e)),az=x=>Math.atan2(x[0],x[2]),el=x=>Math.asin(bound(x[1],-1,1)),deg=180/Math.PI;
        drag.current=vector((az(drag.initial)+az(v)-az(drag.start))*deg,bound((el(drag.initial)+el(v)-el(drag.start))*deg,-90,90));draw();
    };
    canvas.onpointerup=e=>{
        if(!drag)return;
        const {key,current}=drag;drag=null;canvas.releasePointerCapture(e.pointerId);onMove(key,closest(current,key==='rimDirection'));
    };
    canvas.onpointercancel=()=>{drag=null;draw();};
    return draw;
}
