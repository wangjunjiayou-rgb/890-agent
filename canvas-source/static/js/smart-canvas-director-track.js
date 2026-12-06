import * as THREE from '/static/vendor/js/three-0.160.0.module.js';
import {curveAt,easedFraction,editCameraCurve} from './smart-canvas-director-curve.js';

const focus=new THREE.Vector3(0,1,0),up=new THREE.Vector3(0,1,0);
const {degToRad,radToDeg,lerp}=THREE.MathUtils;

export function shotOrientation(camera){
    if(camera.quaternion)return camera.quaternion;
    if(camera.lookAt){
        const p=new THREE.Vector3(camera.x,camera.y,camera.z);
        const q=new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(p,camera.lookAt,up));
        if(camera.rotationZ)q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,0,1),degToRad(camera.rotationZ)));
        return q;
    }
    if(camera.rotationX!=null){
        const euler=new THREE.Euler(degToRad(camera.rotationX),degToRad(camera.rotation || 0),degToRad(camera.rotationZ || 0),'YXZ');
        return new THREE.Quaternion().setFromEuler(euler);
    }
    const position=new THREE.Vector3(camera.x,camera.y,camera.z);
    return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(position,focus,up));
}
export function anglesOf(quaternion){
    const angles=new THREE.Euler().setFromQuaternion(quaternion,'YXZ');
    return {rotationX:radToDeg(angles.x),rotation:radToDeg(angles.y),rotationZ:radToDeg(angles.z)};
}
// Scene controls measure yaw from +Z and pitch downwards. Three's camera looks down -Z.
export function cameraControlAngle(key,value){
    if(key==='rotationX')return -value;
    if(key==='rotation')return THREE.MathUtils.euclideanModulo(value,360)-180;
    return value;
}
export function cameraControlValues(camera){
    const a=anglesOf(shotOrientation(camera));
    const yaw=cameraControlAngle('rotation',a.rotation);
    const point=camera.lookAt || captureFrame(0,camera).lookAt;
    return {...camera,rotationX:-a.rotationX,rotation:Math.abs(yaw+180)<1e-8?180:yaw,rotationZ:a.rotationZ,
        lookX:point.x,lookY:point.y,lookZ:point.z};
}
function captureFrame(time,camera){
    const position=new THREE.Vector3(camera.x,camera.y,camera.z);
    const direction=shotOrientation(camera);
    const distance=camera.targetDistance ?? Math.max(.1,position.distanceTo(focus));
    const target=camera.lookAt || new THREE.Vector3(0,0,-distance).applyQuaternion(direction).add(position);
    return {time,position:{x:position.x,y:position.y,z:position.z},lookAt:{x:target.x,y:target.y,z:target.z},
        roll:anglesOf(direction).rotationZ,fov:camera.fov ?? 38,zoom:camera.zoom ?? 1};
}
function sampleOrbit(keys,index,t){
    const center=keys[0].lookAt;
    if(keys.length<4 || !center)return null;
    const angles=[],radii=[];
    for(const {position,lookAt} of keys){
        if(!lookAt || Math.abs(lookAt.x-center.x)>.001 || Math.abs(lookAt.y-center.y)>.001 || Math.abs(lookAt.z-center.z)>.001)return null;
        const dx=position.x-center.x,dz=position.z-center.z,radius=Math.hypot(dx,dz);
        if(radius<=.03)return null;
        let angle=Math.atan2(dz,dx);
        if(angles.length){
            const previous=angles.at(-1);
            while(angle-previous>Math.PI)angle-=2*Math.PI;
            while(angle-previous<=-Math.PI)angle+=2*Math.PI;
        }
        angles.push(angle);radii.push(radius);
    }
    const travel=Math.abs(angles.at(-1)-angles[0]);
    if(travel<.45*Math.PI || travel>2.1*Math.PI)return null;
    const angle=lerp(angles[index-1],angles[index],t),radius=lerp(radii[index-1],radii[index],t);
    return new THREE.Vector3(center.x+Math.cos(angle)*radius,lerp(keys[index-1].position.y,keys[index].position.y,t),center.z+Math.sin(angle)*radius);
}
export function sampleCamera(frames,time,base,track){
    if(!frames.length)return null;
    const fallback=base?captureFrame(time,base):frames[0];
    function sample(key){
        const keys=frames.filter(frame=>frame[key]!=null).sort((a,b)=>a.time-b.time);
        if(!keys.length)return fallback[key];
        if(keys.length===1 || time<=keys[0].time)return keys[0][key];
        if(time>=keys.at(-1).time)return keys.at(-1)[key];
        let at=time;
        if(track?.speedCurve && !track.speedCurveSegments?.length && keys.length>1){
            const first=keys[0].time,last=keys.at(-1).time;
            if(last>first && time>first && time<last)at=first+(last-first)*easedFraction((time-first)/(last-first),track.speedCurve);
        }
        const right=keys.findIndex(frame=>frame.time>=at),index=right<0?keys.length-1:Math.max(1,right);
        const end=keys[index],start=keys[index-1];
        const curve=track?.speedCurveSegments?.length?curveAt(track,key,start.time,end.time):null;
        const t=easedFraction((at-start.time)/Math.max(.000001,end.time-start.time),curve);
        if(key==='position' || key==='lookAt'){
            if(track?.interpolation!=='catmullRom' || keys.length<3)return new THREE.Vector3().lerpVectors(start[key],end[key],t);
            if(key==='position'){
                const orbit=sampleOrbit(keys,index,t);
                if(orbit)return orbit;
            }
            const path=new THREE.CatmullRomCurve3(keys.map(frame=>new THREE.Vector3().copy(frame[key])));
            return path.getPoint(THREE.MathUtils.clamp((index-1+t)/(keys.length-1),0,1));
        }
        if(key==='roll')return start.roll+t*(THREE.MathUtils.euclideanModulo(end.roll-start.roll+180,360)-180);
        return lerp(start[key],end[key],t);
    }
    const p=sample('position'),target=sample('lookAt');
    if(!p || !target)return null;
    const position=new THREE.Vector3(p.x,p.y,p.z);
    const direction=new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(position,target,up));
    const angles=anglesOf(direction);
    return {x:position.x,y:position.y,z:position.z,...angles,rotationZ:sample('roll') ?? 0,
        targetDistance:position.distanceTo(target),fov:sample('fov') ?? 50,zoom:sample('zoom') ?? 1};
}

export function mountCameraTimeline(host,data,{changed,onSeek,onRefresh,onSceneRestored,sceneSelection,viewForKeyframe}){
    const panel=document.createElement('section');
    panel.className='director-keyframes';panel.setAttribute('aria-label','动画时间轴');
    panel.innerHTML='<div class="director-keyframe-tools"><strong>动画时间轴</strong><output></output><button type="button" data-add>添加关键帧</button><button type="button" data-del>删除关键帧</button><button type="button" data-undo>撤销</button><button type="button" data-redo>恢复</button></div><div class="director-ruler"><input type="range" min="0" step=".001" aria-label="动画播放头"><div class="director-markers"></div></div>';
    host.append(panel);
    const [add,del,undo,redo]=panel.querySelectorAll('button');
    const slider=panel.querySelector('input'),timeLabel=panel.querySelector('output'),markers=panel.querySelector('.director-markers');
    const seconds=document.createElement('input');seconds.type='text';seconds.inputMode='decimal';seconds.className='director-time-field';seconds.setAttribute('aria-label','播放头位置');timeLabel.before(seconds);
    let cancelledTime=false;
    seconds.onblur=()=>{const v=Number(seconds.value.trim());if(!cancelledTime && Number.isFinite(v))seek(Math.min(duration(),Math.max(0,Math.round(v*1000)/1000)),true);cancelledTime=false;seconds.value=time.toFixed(2);};
    seconds.onkeydown=e=>{if(e.key==='Escape'){e.stopPropagation();cancelledTime=true;seconds.blur();}else if(e.key==='Enter'){e.preventDefault();seconds.blur();}};
    const properties=document.createElement('details');properties.className='director-curve-tracks';
    properties.innerHTML='<summary>机位属性</summary><div></div>';panel.append(properties);
    const past=[],future=[];
    let time=data.animation?.playhead ?? 0,draft=null;
    const duration=()=>data.animation?.duration ?? 10;
    const cameraId=()=>data.cameras[data.camera].id;
    const track=()=>data.animation?.cameraTracks?.find(t=>t.targetId===cameraId());
    const frames=()=>track()?.keyframes ?? [];
    const atPlayhead=()=>frames().findIndex(frame=>Math.abs(frame.time-time)<.0005);
    properties.open=frames().some(f=>f.fov!=null) && frames().every(f=>!f.position && !f.lookAt);
    const ordered=key=>frames().filter(f=>!key || f[key]!=null).sort((a,b)=>a.time-b.time).filter((f,i,items)=>!i || Math.abs(f.time-items[i-1].time)>.05);
    const nearby=key=>ordered(key).find(f=>Math.abs(f.time-time)<=.05);
    const neighbors=(key,direction)=>direction<0?ordered(key).findLast(f=>f.time<time-.05):ordered(key).find(f=>f.time>time+.05);
    function navigation(key,label){
        const row=document.createElement('div');row.className='director-key-navigation';row.dataset.property=key;row.setAttribute('role','group');row.setAttribute('aria-label',label+'关键帧');
        for(const [direction,name,glyph] of [[-1,'上一关键帧','‹'],[0,'当前帧无关键帧','◇'],[1,'下一关键帧','›']]){
            const b=document.createElement('button');b.type='button';b.textContent=glyph;b.setAttribute('aria-label',name);b.title=name;
            b.onclick=()=>{if(direction){const f=neighbors(key,direction);if(f)seek(f.time,true);}else toggle(key);};row.append(b);
        }
        return row;
    }
    const mainNavigation=navigation('','主机位');panel.insertBefore(mainNavigation,properties);
    const snapshot=objects=>({animation:structuredClone(data.animation),mode:data.motionPreset,camera:cameraId(),
        ...(objects?{selection:sceneSelection(),objects:structuredClone({actors:data.actors,cameras:data.cameras,prop:data.prop,props:data.props})}:{})});
    function displayTime(){
        slider.max=duration();slider.value=time;
        if(document.activeElement!==seconds)seconds.value=time.toFixed(2);
        timeLabel.textContent='/ '+duration().toFixed(2)+' s';
        const index=atPlayhead();del.disabled=index<0;
        add.textContent=index<0?'添加关键帧':'更新关键帧';
        for(const [i,marker] of [...markers.children].entries())marker.setAttribute('aria-pressed',String(i===index));
        for(const row of panel.querySelectorAll('.director-key-navigation')){
            const key=row.dataset.property,[prev,here,next]=row.children;
            prev.disabled=!neighbors(key,-1);next.disabled=!neighbors(key,1);
            updateToggle(here,Boolean(nearby(key)));
        }
        const inspector=host.closest('dialog').querySelector('[data-fov-toggle]');
        if(inspector)updateToggle(inspector,Boolean(nearby('fov')));
    }
    function updateToggle(button,active){
        const label=active?'当前帧有关键帧':'当前帧无关键帧';
        button.textContent=active?'◆':'◇';button.title=label;button.setAttribute('aria-label',label);button.setAttribute('aria-pressed',String(active));
    }
    function refresh(){
        draft=data.motionPreset==='keyframes'?sampleCamera(frames(),time,data.cameras[data.camera],track()):null;
        markers.replaceChildren();
        for(const frame of frames()){
            const mark=document.createElement('button');mark.type='button';
            mark.setAttribute('aria-label','跳到 '+frame.time.toFixed(3)+' 秒关键帧');
            mark.title=frame.time.toFixed(3)+' s';mark.style.left=frame.time/duration()*100+'%';
            mark.onclick=()=>seek(frame.time,true);markers.append(mark);
        }
        const rows=properties.querySelector('div');rows.replaceChildren();
        for(const [key,label] of [['position','位置'],['lookAt','注视点'],['fov','视场角']]){
            const keys=frames().filter(f=>f[key]!=null).sort((a,b)=>a.time-b.time);
            if(keys.length<(key==='fov'?1:2))continue;
            const row=document.createElement('div'),name=document.createElement('span');name.textContent=key==='fov'?'视角':label;row.append(name);rows.append(row);
            const rail=document.createElement('div');rail.className='director-curve-rail';row.append(rail);
            if(key==='fov'){row.className='director-fov-row';row.insertBefore(navigation(key,'视角'),rail);}
            for(let i=1;i<keys.length;i++){
                const start=keys[i-1].time,end=keys[i].time;if(end<=start)continue;
                const open=document.createElement('button');open.type='button';open.textContent='∿';
                open.setAttribute('aria-label','编辑属性曲线 · '+label+' '+start+'–'+end+' 秒');
                open.title='编辑属性曲线';open.style.left=100*(start+end)/2/duration()+'%';rail.append(open);
                open.onclick=()=>{
                    const current=track();editCameraCurve(open,curveAt(current,key,start,end),curve=>{
                        record();const others=(current.speedCurveSegments || []).filter(s=>!(s.propertyKey===key && Math.abs(s.start-start)<.0005 && Math.abs(s.end-end)<.0005));
                        delete current.speedCurve;current.speedCurveSegments=[...others,{propertyKey:key,start,end,curve}];
                        preview(time);undo.disabled=false;redo.disabled=true;onRefresh();changed();
                    });
                };
            }
        }
        properties.hidden=!rows.childElementCount;
        mainNavigation.setAttribute('aria-label',(data.cameras[data.camera].name || '主机位')+'关键帧');
        undo.disabled=!past.length;redo.disabled=!future.length;
        displayTime();onRefresh();
    }
    function preview(value){
        time=value;draft=sampleCamera(frames(),time,data.cameras[data.camera],track());displayTime();return draft;
    }
    function seek(value,save){
        if(frames().length)data.motionPreset='keyframes';
        preview(value);onSeek();
        if(save && data.animation){data.animation.playhead=time;changed();}
    }
    function record(objects=false){
        past.push(snapshot(objects));if(past.length>100)past.shift();future.length=0;
        undo.disabled=false;redo.disabled=true;
    }
    function cameraFrame(cam){
        const t=data.animation?.cameraTracks?.find(t=>t.targetId===cam.id);
        return data.motionPreset==='keyframes' && t?.keyframes?.length?sampleCamera(t.keyframes,time,cam,t):cam;
    }
    function commitCameraDrag(cam,mode,aim){
        const property=mode==='translate'?'position':mode==='rotate'?'lookAt':null;
        const track=data.animation?.cameraTracks?.find(t=>t.targetId===cam.id);
        if(panel.hidden || !property || !track?.keyframes?.some(f=>f[property]!=null))return false;
        const frame=track.keyframes.find(f=>Math.abs(f.time-time)<=.05) || {};
        track.keyframes=track.keyframes.filter(f=>Math.abs(f.time-time)>.05);
        track.keyframes.push(frame);
        frame.time=time;
        const point=property==='lookAt'?aim:(cam.followOffset && cam.followTargetId?cam.followOffset:cam);
        frame[property]={x:+point.x.toFixed(3),y:+point.y.toFixed(3),z:+point.z.toFixed(3)};
        track.keyframes.sort((a,b)=>a.time-b.time);
        data.animation.playhead=time;data.motionPreset='keyframes';return true;
    }
    function ensureTrack(){
        data.animation??={duration:duration(),cameraTracks:[]};data.animation.cameraTracks??=[];
        let current=track();
        if(!current){current={targetId:cameraId(),interpolation:'linear',keyframes:[]};data.animation.cameraTracks.push(current);}
        return current;
    }
    function toggle(key){
        const hit=nearby(key);record();
        const current=ensureTrack(),items=current.keyframes;
        if(hit){
            time=hit.time;
            if(key)delete hit[key];
            if(!key || !['position','lookAt','quaternion','roll','fov','zoom'].some(k=>hit[k]!=null))items.splice(items.indexOf(hit),1);
        }else{
            const values=captureFrame(time,viewForKeyframe?.() ?? draft ?? data.cameras[data.camera]);
            if(data.cameras[data.camera].followTargetId)delete values.position;
            const existing=nearby('');
            const frame=existing || {time};
            if(key)frame[key]=values[key];else Object.assign(frame,values);
            if(!existing){items.push(frame);items.sort((a,b)=>a.time-b.time);}
            if(key==='fov')properties.open=true;
        }
        data.motionPreset='keyframes';data.animation.playhead=time;refresh();changed();
    }
    let editingFov=false;
    function editFov(value){
        const frame=nearby('fov');if(!frame)return false;
        if(!editingFov)record();editingFov=true;frame.fov=value;draft=sampleCamera(frames(),time,data.cameras[data.camera],track());return true;
    }
    add.onclick=()=>{
        const frame=captureFrame(time,viewForKeyframe?.() ?? draft ?? data.cameras[data.camera]);
        if(data.cameras[data.camera].followTargetId)delete frame.position;
        record();
        const current=ensureTrack();
        const index=atPlayhead();
        if(index>=0)current.keyframes[index]=frame;
        else {current.keyframes.push(frame);current.keyframes.sort((a,b)=>a.time-b.time);}
        data.motionPreset='keyframes';data.animation.playhead=time;refresh();changed();
    };
    del.onclick=()=>{
        const index=atPlayhead();if(index<0)return;
        record();frames().splice(index,1);refresh();changed();
    };
    function restore(from,to){
        if(!from.length)return;
        const state=from.pop();to.push(snapshot(Boolean(state.objects)));
        if(state.objects)Object.assign(data,state.objects);
        data.animation=state.animation;data.motionPreset=state.mode;data.camera=Math.max(0,data.cameras.findIndex(c=>c.id===state.camera));
        time=data.animation?.playhead ?? 0;
        if(state.objects)onSceneRestored(state.selection);else{refresh();onSeek();}
        changed();
    }
    undo.onclick=()=>restore(past,future);redo.onclick=()=>restore(future,past);
    host.closest('dialog').addEventListener('keydown',e=>{
        if(!(e.ctrlKey || e.metaKey) || !['z','y'].includes(e.key.toLowerCase()) || e.target.closest('.director-curve-editor') || e.target.matches('input[type=text],textarea'))return;
        e.preventDefault();e.stopPropagation();
        const action=e.shiftKey || e.key.toLowerCase()==='y'?redo:undo;
        if(!action.disabled)action.click();
    });
    slider.oninput=()=>seek(Number(slider.value),false);
    slider.onchange=()=>{if(data.animation){data.animation.playhead=time;changed();}};
    refresh();
    return {refresh,preview,duration,current:()=>draft,frames,cameraFrame,commitCameraDrag,recordScene:()=>record(true),toggleFov:()=>toggle('fov'),
        editFov,finishFov:()=>{editingFov=false;},refreshTime:displayTime,playhead:()=>time,
        savePlayhead:()=>{if(data.animation && data.animation.playhead!==time){data.animation.playhead=time;changed();}}};
}
