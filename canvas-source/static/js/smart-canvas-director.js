import * as THREE from '/static/vendor/js/three-0.160.0.module.js';
import {TransformControls} from '/static/vendor/js/three-transform-controls-0.160.0.js';
import {bodyTypes,disposeActor,actorLibrary,poseJoints,standingJointAngles,prepareUploadedActor} from './smart-canvas-director-actor.js?v=864bcfc0a471';
import {shotOrientation,anglesOf,cameraControlValues,cameraControlAngle,mountCameraTimeline} from './smart-canvas-director-track.js?v=479a4775cc84';
import {propShapes,shapeObject,disposeProp,loadModel,modelPicker,crowdPicker,objectMenu,propFields} from './smart-canvas-director-props.js?v=7e50478feba9';
import {cameraShots} from './smart-canvas-director-shots.js?v=e47a91fce203';
import {directorToolbar} from './smart-canvas-director-toolbar.js?v=2b2a54c4df2f';
// Eye position, look-at point and vertical FOV measured on the reference stage.
const cameraPresets={
    '正面中景':[0,1.5,4,0,1.2,0,50], '正面特写':[0,1.7,2,0,1.6,0,35], '正面全景':[0,2.5,8,0,1,0,60],
    '侧面跟拍':[4,1.5,0,0,1.2,0,50], '侧面近景':[2.5,1.5,0,0,1.5,0,40], '背面中景':[0,1.5,-4,0,1.2,0,50],
    '俯拍全景':[0,8,3,0,0,0,55], '45° 俯拍':[0,5,5,0,1,0,50], '低角度仰拍':[0,.3,3,0,1.8,0,45],
    '低角度广角':[0,.5,5,0,1,0,70], '过肩镜头':[-.5,1.7,2.5,.5,1.6,0,50], '过肩镜头（右）':[.5,1.7,2.5,-.5,1.6,0,50],
    '鸟瞰':[0,12,.5,0,0,0,60], '荷兰角':[1,1.5,3.5,0,1.2,0,50]
};
const actorColors=['#4f8ef7','#f75353','#34c759','#ff9f0a','#af52de','#ff2d55','#5ac8fa','#ffd60a'];
function defaultScene(){
    return {actors:[{x:-.85,z:0,rotation:10},{x:.9,z:.25,rotation:-20}],prop:{x:0,z:-1.65},light:2.3,
        cameras:[{x:0,y:2.2,z:10,lookAt:{x:0,y:1.2,z:0},fov:50,zoom:1}],camera:0};
}
export async function director(node,saveKeyframe,changed,sendShots){
    const data=node.scene ||= defaultScene();
    data.props ||= [];
    data.actors.forEach((a,i)=>a.id ||= 'actor-'+i);
    data.cameras.forEach((c,i)=>c.id ||= 'camera-'+i);
    const actorName=i=>'角色'+(i<26?String.fromCharCode(65+i):String(i+1));
    data.actors.forEach((a,i)=>a.name ||= actorName(i));
    data.cameras.forEach((c,i)=>c.name ||= i===0?'主机位':'机位 '+(i+1));
    changed();
    const dialog=document.createElement('dialog');dialog.className='director-dialog';
    dialog.innerHTML='<aside class="director-tree"><form method="dialog"><button aria-label="关闭">×</button><strong>3D导演台</strong></form><h3>场景</h3><input type="search" aria-label="搜索场景对象" placeholder="请输入搜索内容"><div class="director-objects" role="group" aria-label="编辑对象"></div></aside><main class="director-viewport"><div class="director-views" role="group" aria-label="视角"><button>导演视角</button><button>机位视角</button></div><div class="stage3d"></div></main><aside class="director-properties"><h3>属性</h3><div class="scene-fields"></div></aside>';
    document.body.append(dialog);dialog.showModal();
    // The reference camera clips in world units; this stage renders in logical scene units.
    const sceneScale=data.environment?.sceneScale>0?data.environment.sceneScale:3;
    const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(38,16/9,.1/sceneScale,2000/sceneScale);
    let renderer;
    try{renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});}
    catch(error){dialog.remove();throw Error('无法创建 3D 视图，请检查浏览器的 WebGL 支持');}
    dialog.querySelector('.stage3d').append(renderer.domElement);
    renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFSoftShadowMap;
    const env=data.environment ||= {};
    scene.background=new THREE.Color(env.skyColor || '#060608');
    const stage=dialog.querySelector('.stage3d'),loading=document.createElement('small');loading.className='director-loading';
    loading.setAttribute('role','status');loading.hidden=true;stage.after(loading);stage.setAttribute('aria-busy','false');
    const light=new THREE.DirectionalLight(0xffffff,1.2);light.position.set(5,10,5);light.castShadow=true;
    light.shadow.mapSize.set(1024,1024);light.shadow.camera.near=.5;light.shadow.camera.far=50;
    const rim=new THREE.DirectionalLight(0xf5f7ff,.75);rim.position.set(-5,3,-5);
    scene.add(light,rim,new THREE.AmbientLight(0xffffff,1.05),new THREE.HemisphereLight(0xffffff,0x2c3140,.85));
    function mesh(geometry,color){return new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({color}));}
    const floor=new THREE.Mesh(new THREE.PlaneGeometry(40,40),new THREE.MeshStandardMaterial({color:0x0d1829,roughness:.9,transparent:true}));
    floor.rotation.x=-Math.PI/2;floor.receiveShadow=true;scene.add(floor);
    const grid=new THREE.GridHelper(20,20,0x3b7a9e,0x1e4d6a);grid.material.transparent=true;grid.material.opacity=.8;
    const guides=new THREE.Group();guides.add(grid);scene.add(guides);
    for(const [dx,dz,color] of [[30,0,0xcc2233],[0,30,0x2255cc]]){
        const geometry=new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-dx,0,-dz),new THREE.Vector3(dx,0,dz)]);
        guides.add(new THREE.Line(geometry,new THREE.LineBasicMaterial({color,transparent:true,opacity:.5})));
    }
    const prop=mesh(new THREE.BoxGeometry(1,.8,.8),0xe0dedc);scene.add(prop);
    const actors=new Map(),rigs=new Map(),props=new Map(),library=actorLibrary();
    function bodyOf(state){return Object.hasOwn(bodyTypes,state.bodyType)?state.bodyType:'mannequin';}
    function releaseBody(model){if(model.userData.importedJoints)disposeProp(model);else disposeActor(model);}
    let refreshImportedFields=()=>{};
    async function setBody(id,type,uploaded=false){
        const actor=actors.get(id),request=Symbol();actor.userData.request=request;
        let model;
        try{model=uploaded?await loadModel(type,renderer,camera,prepareUploadedActor):await library.load(type);}
        catch(error){
            if(!uploaded)throw error;
            if(actors.get(id)===actor && actor.userData.request===request){actor.userData.loadError='角色模型无法读取';actor.userData.bodyType=type;refreshImportedFields(id);}
            return false;
        }
        if(!dialog.open || actors.get(id)!==actor || actor.userData.request!==request){releaseBody(model);return false;}
        const previous=actor.children[0];
        if(previous){actor.remove(previous);releaseBody(previous);}
        actor.add(model);actor.userData.bodyType=type;delete actor.userData.loadError;if(uploaded)refreshImportedFields(id);return true;
    }
    let cameraView=false,timelineOpen=false,timeline,playing=false,pending=0,updateActions=()=>{};
    function loadStatus(){
        stage.setAttribute('aria-busy',String(pending>0));loading.textContent=pending?'正在加载场景模型…':Array.from(props.values()).some(v=>v.userData.loadError)?'有道具模型无法读取':'';
        loading.hidden=!loading.textContent;updateActions();
    }
    let selected=data.actors[0]?.id || data.cameras[0].id,selectedGroup;
    const selectedIds=new Set([selected]);
    const selectedActors=()=>data.actors.filter(a=>selectedIds.has(a.id));
    const multiActorEdit=()=>selectedIds.size>1 && data.actors.some(a=>a.id===selected) && selectedActors().length>1;
    function syncScene(){
        const loads=[];
        for(const [id,group] of actors)if(!data.actors.some(a=>a.id===id)){
            group.removeFromParent();if(group.children[0])releaseBody(group.children[0]);actors.delete(id);
        }
        for(const a of data.actors){
            if(!actors.has(a.id)){const group=new THREE.Group();actors.set(a.id,group);scene.add(group);}
            const group=actors.get(a.id),type=a.modelUrl || bodyOf(a);
            if(group.userData.bodyType!==type && group.userData.loading!==type){
                group.userData.loading=type;
                loads.push(setBody(a.id,type,Boolean(a.modelUrl)).finally(()=>{if(group.userData.loading===type)delete group.userData.loading;}));
            }
        }
        for(const [id,{rig}] of rigs)if(!data.cameras.some(c=>c.id===id)){
            scene.remove(rig);disposeProp(rig);rigs.delete(id);
        }
        for(const c of data.cameras)if(!rigs.has(c.id)){
            const rig=new THREE.PerspectiveCamera(),body=new THREE.Group();
            body.rotation.y=Math.PI;body.scale.setScalar(.6);rig.add(body);
            for(const [size,position,color] of [
                [[.3,.22,.17],[-.02,0,-.195],0xff9f0a],[[.1,.27,.17],[.19,-.015,-.195],0xd98500],
                [[.12,.055,.11],[-.055,.135,-.195],0xff9f0a],[[.05,.038,.013],[-.055,.146,-.287],0x282828],
                [[.165,.12,.004],[-.02,-.02,-.284],0x16181b]
            ]){
                const part=mesh(new THREE.BoxGeometry(...size),color);part.position.fromArray(position);body.add(part);
            }
            const lens=mesh(new THREE.CylinderGeometry(.055,.071,.12,24),0x21252b);lens.rotation.x=Math.PI/2;lens.position.set(0,-.01,-.06);body.add(lens);
            const guide=new THREE.LineSegments(new THREE.BufferGeometry(),new THREE.LineBasicMaterial({color:0x7ddcff,opacity:.36,transparent:true,depthWrite:false}));
            body.add(guide);rigs.set(c.id,{rig,body,guide});scene.add(rig);
        }
        for(const [id,object] of props)if(!data.props.some(s=>s.id===id)){
            object.removeFromParent();disposeProp(object);props.delete(id);
        }
        for(const s of data.props)if(!props.has(s.id)){
            const object=shapeObject(s.shape);props.set(s.id,object);scene.add(object);
            if(s.shape==='model')loads.push(loadModel(s.modelUrl,renderer,camera).then(model=>{
                if(dialog.open && props.get(s.id)===object)object.add(model);else disposeProp(model);
            }).catch(()=>{object.userData.loadError='道具模型无法读取';}));
        }
        for(const a of data.actors){
            const group=actors.get(a.id),parent=props.get(a.groupId) || scene;
            if(group.parent!==parent)parent.add(group);
        }
        if(!loads.length){loadStatus();return Promise.resolve();}
        pending++;loadStatus();return Promise.all(loads).finally(()=>{pending--;loadStatus();});
    }
    const proxy=new THREE.Object3D();scene.add(proxy);
    const gizmo=new TransformControls(camera,renderer.domElement);gizmo.setSize(.75);scene.add(gizmo);
    const radians=THREE.MathUtils.degToRad,degrees=THREE.MathUtils.radToDeg;
    const cameraAt=i=>i===data.camera && (timelineOpen || cameraView) && data.motionPreset==='keyframes' && timeline?.current() || data.cameras[i];
    function targetPosition(id){
        const children=props.has(id)?data.actors.filter(actor=>actor.groupId===id && actors.has(actor.id)):[];
        if(children.length){
            const center=new THREE.Vector3(),point=new THREE.Vector3();
            for(const actor of children)center.add(actors.get(actor.id).getWorldPosition(point));
            return center.divideScalar(children.length);
        }
        return (actors.get(id) || props.get(id)).getWorldPosition(new THREE.Vector3());
    }
    function trackedCamera(i,frame=cameraAt(i)){
        const base=data.cameras[i],subject=actors.get(base.followTargetId) || props.get(base.followTargetId);
        frame??=base;
        if(!subject)return frame;
        const origin=targetPosition(base.followTargetId),delta=base.followOffset || (base.followViewMode==='firstPerson'?{x:0,y:actors.has(base.followTargetId)?1.2:0,z:0}:null);
        const result={...frame};
        const keyed=frame!==base && data.animation?.cameraTracks?.find(t=>t.targetId===base.id)?.keyframes?.some(k=>k.position);
        const offset=keyed?frame:delta;
        if(offset){
            result.x=origin.x+offset.x;result.y=origin.y+offset.y;result.z=origin.z+offset.z;
            if(frame!==base){
                const aim=cameraControlValues(frame);
                result.lookAt={x:aim.lookX,y:aim.lookY,z:aim.lookZ};
            }
        }
        if(base.followViewMode==='firstPerson' && actors.has(base.followTargetId)){
            const forward=new THREE.Vector3(0,0,10).applyQuaternion(subject.getWorldQuaternion(new THREE.Quaternion()));
            result.lookAt={x:result.x+forward.x,y:result.y+forward.y,z:result.z+forward.z};
            delete result.quaternion;result.rotationZ=0;
        }
        return result;
    }
    const cameraIndex=()=>data.cameras.findIndex(c=>c.id===selected);
    const chosen=()=>cameraIndex()>=0?cameraAt(cameraIndex()):selected==='prop'?data.prop:data.actors.find(a=>a.id===selected) || data.props.find(s=>s.id===selected);
    const objectState=id=>id==='prop'?data.prop:data.actors.find(a=>a.id===id) || data.props.find(p=>p.id===id) || data.cameras.find(c=>c.id===id);
    const groupState=item=>item?.groupId && data.props.find(p=>p.id===item.groupId);
    const locked=item=>Boolean(item?.locked || groupState(item)?.locked);
    const up=new THREE.Vector3(0,1,0);
    function place(object,state){
        object.position.set(state.x,state.y ?? (state===data.prop ? .4 : 0),state.z);
        object.rotation.set(radians(state.rotationX || 0),radians(state.rotation || 0),radians(state.rotationZ || 0));
        const s=state.scale || 1;
        object.scale.set((state.scaleAxes?.[0] ?? 1)*s,(state.scaleAxes?.[1] ?? 1)*s,(state.scaleAxes?.[2] ?? 1)*s);
    }
    function groupMembers(){
        if(selectedIds.size<2)return null;
        const members=[];
        for(const id of selectedIds){
            const state=objectState(id),rig=rigs.get(id)?.rig,mesh=actors.get(id) || props.get(id) || rig || (id==='prop'?prop:null);
            if(!mesh || !state || locked(state) || state.hidden || groupState(state)?.hidden || state.shape==='crowd' ||
                (state.followTargetId && !rig) || state.motionPath)return null;
            members.push({state,mesh});
        }
        return members;
    }
    let groupDrag=null;
    function centerGroup(members){
        const bounds=new THREE.Box3(),part=new THREE.Box3(),point=new THREE.Vector3();
        if(proxy.parent!==scene)scene.add(proxy);
        for(const {mesh} of members){
            mesh.updateWorldMatrix(true,true);part.setFromObject(mesh);
            if(part.isEmpty())bounds.expandByPoint(mesh.getWorldPosition(point));else bounds.union(part);
        }
        bounds.getCenter(proxy.position);
        proxy.quaternion.identity();proxy.scale.set(1,1,1);
    }
    gizmo.addEventListener('mouseDown',()=>{
        const members=groupMembers();if(!members)return;
        groupDrag={mode:gizmo.mode,pivot:proxy.position.clone(),members:members.map(({state,mesh})=>({
            state,mesh,position:mesh.position.clone(),quaternion:mesh.quaternion.clone(),
            worldPosition:mesh.getWorldPosition(new THREE.Vector3()),worldRotation:mesh.getWorldQuaternion(new THREE.Quaternion()),
            parentRotation:mesh.parent.getWorldQuaternion(new THREE.Quaternion()).invert()
        }))};
    });
    function previewGroup(){
        const {mode,pivot,members}=groupDrag;
        const offset=proxy.position.clone().sub(pivot);
        for(const {mesh,worldPosition,worldRotation,parentRotation} of members){
            mesh.position.copy(worldPosition);
            if(mode==='translate')mesh.position.add(offset);
            if(mode==='rotate'){
                mesh.position.sub(pivot).applyQuaternion(proxy.quaternion).add(pivot);
                mesh.quaternion.copy(worldRotation).premultiply(proxy.quaternion).premultiply(parentRotation);
            }
            if(mode==='scale')mesh.position.set(pivot.x+(worldPosition.x-pivot.x)*proxy.scale.x,worldPosition.y,pivot.z+(worldPosition.z-pivot.z)*proxy.scale.z);
            mesh.parent.worldToLocal(mesh.position);
        }
    }
    gizmo.addEventListener('objectChange',()=>{
        if(groupDrag){draw();return;}
        if(selectedIds.size!==1)return;
        const state=chosen();if(!state)return;
        const index=cameraIndex(),base=index>=0?data.cameras[index]:null,target=base && (actors.get(base.followTargetId) || props.get(base.followTargetId));
        if(target && gizmo.mode==='translate' && state===base){
            const offset=proxy.position.clone().sub(targetPosition(base.followTargetId));
            base.followOffset={x:offset.x,y:offset.y,z:offset.z};
        }else if(!target || gizmo.mode==='translate')Object.assign(state,{x:proxy.position.x,y:proxy.position.y,z:proxy.position.z});
        if(cameraIndex()>=0 && gizmo.mode==='rotate'){
            delete state.lookAt;Object.assign(state,anglesOf(proxy.quaternion),{targetDistance:10});
        }else if(cameraIndex()<0){
            Object.assign(state,{rotationX:degrees(proxy.rotation.x),rotation:degrees(proxy.rotation.y),rotationZ:degrees(proxy.rotation.z)});
            const s=state.scale || 1;state.scaleAxes=proxy.scale.toArray().map(v=>Math.max(.05,v/s));
        }
        const display=cameraIndex()>=0?cameraControlValues(state):{...state,scaleX:state.scaleAxes?.[0],scaleY:state.scaleAxes?.[1],scaleZ:state.scaleAxes?.[2]};
        for(const input of dialog.querySelectorAll('[data-axis]'))if(display[input.dataset.axis]!=null)input.value=+display[input.dataset.axis].toFixed(2);
        draw();
    });
    gizmo.addEventListener('mouseUp',()=>{
        if(!groupDrag){if(selectedIds.size===1)changed();return;}
        const {mode,members}=groupDrag;groupDrag=null;
        if(!members.some(({mesh,position,quaternion})=>mesh.position.distanceToSquared(position)>1e-12 || mesh.quaternion.angleTo(quaternion)>1e-6))return;
        timeline.recordScene();
        let editedFrame=false;
        for(const {mesh,state} of members){
            Object.assign(state,{x:+mesh.position.x.toFixed(3),y:+mesh.position.y.toFixed(3),z:+mesh.position.z.toFixed(3)});
            if(mesh.isCamera){
                delete state.lookAt;delete state.quaternion;
                Object.assign(state,anglesOf(mesh.quaternion),{targetDistance:10});
                const target=actors.get(state.followTargetId) || props.get(state.followTargetId);
                if(target){
                    const delta=mesh.position.clone().sub(targetPosition(state.followTargetId));
                    state.followOffset={x:+delta.x.toFixed(3),y:+delta.y.toFixed(3),z:+delta.z.toFixed(3)};
                }
                if(timelineOpen){
                    const aim=new THREE.Vector3(0,0,-10).applyQuaternion(mesh.quaternion).add(mesh.position);
                    if(timeline.commitCameraDrag(state,mode,aim))editedFrame=true;
                }
            }else if(mode==='rotate' && state.shape!=='empty')Object.assign(state,{rotationX:+degrees(mesh.rotation.x).toFixed(1),rotation:+degrees(mesh.rotation.y).toFixed(1),rotationZ:+degrees(mesh.rotation.z).toFixed(1)});
        }
        const current=chosen();
        for(const input of dialog.querySelectorAll('[data-axis]'))if(Number.isFinite(current?.[input.dataset.axis]))input.value=+current[input.dataset.axis].toFixed(2);
        if(editedFrame)timeline.refresh();
        changed();
    });
    gizmo.addEventListener('dragging-changed',e=>{if(!e.value && selectedIds.size>1)draw();});
    function cancelGroupDrag(){
        if(!groupDrag)return;
        groupDrag=null;gizmo.pointerUp({button:0});draw();
    }
    renderer.domElement.addEventListener('pointercancel',cancelGroupDrag);
    renderer.domElement.addEventListener('lostpointercapture',cancelGroupDrag);
    dialog.addEventListener('keydown',e=>{
        if(e.key==='Escape' && groupDrag){e.preventDefault();e.stopImmediatePropagation();cancelGroupDrag();}
    },true);
    gizmo.addEventListener('axis-changed',()=>renderer.render(scene,camera));
    const orbitTarget=new THREE.Vector3(0,1.2,0),orbitView=new THREE.Spherical().setFromCartesianCoords(0,1,10),eye=new THREE.Vector3();
    let cloudFrame=0;
    function renderClouds(){
        cloudFrame=0;
        if(!dialog.open || !data.props.some(prop=>prop.pointCloud && !prop.hidden))return;
        if(!playing)renderer.render(scene,camera);
        cloudFrame=requestAnimationFrame(renderClouds);
    }
    function cameraIndicator(pair,fov,name){
        if(pair.fov!==fov){
            const k=THREE.MathUtils.clamp(fov/90,.35,1),tip=new THREE.Vector3(0,-.01,.005),points=[];
            const corners=[[-1,1],[1,1],[1,-1],[-1,-1]].map(([x,y])=>new THREE.Vector3(x*1.05*k,y*.68*k,4.5*k));
            corners.forEach((corner,i)=>points.push(tip,corner,corner,corners[(i+1)%4]));points.push(tip,new THREE.Vector3(0,0,4.5*k));
            pair.guide.geometry.dispose();pair.guide.geometry=new THREE.BufferGeometry().setFromPoints(points);pair.fov=fov;
        }
        if(pair.name===name)return;
        if(pair.label){pair.label.removeFromParent();disposeProp(pair.label);pair.label=null;}
        pair.name=name;if(!name)return;
        const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d'),font='bold 14px "Microsoft YaHei",sans-serif';
        ctx.font=font;canvas.width=Math.ceil(ctx.measureText(name).width+11.2);canvas.height=21;
        ctx.fillStyle='rgba(0,0,0,.55)';ctx.beginPath();ctx.roundRect(0,0,canvas.width,canvas.height,4);ctx.fill();
        ctx.font=font;ctx.fillStyle='#add8ff';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(name,canvas.width/2,canvas.height/2);
        const label=new THREE.Sprite(new THREE.SpriteMaterial({map:new THREE.CanvasTexture(canvas),transparent:true,depthTest:false}));
        label.position.y=.48;label.scale.set(canvas.width/canvas.height*.14,.14,1);pair.body.add(label);pair.label=label;
    }
    function draw(view,cleanFrame=false){
        if(!cloudFrame && data.props.some(prop=>prop.pointCloud && !prop.hidden))cloudFrame=requestAnimationFrame(renderClouds);
        for(const a of data.actors){const group=actors.get(a.id);if(group){place(group,a);group.visible=!a.hidden;group.children[0]?.userData.applyPose(a,data.showLabels ?? env.showLabels ?? true);}}
        prop.visible=Boolean(data.prop && !data.prop.hidden);if(data.prop)place(prop,data.prop);
        for(const s of data.props){const object=props.get(s.id);if(object){place(object,s);object.visible=!s.hidden;object.material?.color.set(s.color || '#d7e7ff');}}
        // Retain the saved intensity slider, whose original neutral position was 2.3.
        light.intensity=(data.light ?? 2.3)*1.2/2.3;
        scene.background.set(env.skyColor || '#060608');floor.material.opacity=env.groundOpacity ?? .4;
        floor.visible=env.groundVisible!==false && floor.material.opacity>.01;
        floor.position.y=guides.position.y=env.groundHeight ?? 0;guides.visible=env.groundVisible!==false && !cleanFrame;
        const editing=!view && !cameraView;
        data.cameras.forEach((state,i)=>{
            const pair=rigs.get(state.id);if(!pair)return;const {rig}=pair;
            const p=trackedCamera(i,timelineOpen?timeline?.cameraFrame(state):state);rig.position.set(p.x,p.y,p.z);rig.quaternion.copy(shotOrientation(p));
            cameraIndicator(pair,p.fov ?? 38,(data.showLabels ?? env.showLabels ?? true)?state.name:'');
            rig.updateMatrixWorld();rig.visible=editing && !state.hidden;
        });
        if(groupDrag)previewGroup();
        const item=objectState(selected);
        const members=groupDrag?.members || groupMembers();
        gizmo.enabled=editing && (Boolean(members) || selectedIds.size===1 && Boolean(item) && !locked(item) && !item.hidden && !groupState(item)?.hidden);gizmo.visible=gizmo.enabled;
        gizmo.showY=!(members && gizmo.mode==='scale');
        if(gizmo.enabled && !gizmo.dragging && members)centerGroup(members);
        else if(gizmo.enabled && !gizmo.dragging){
            const parent=actors.get(selected)?.parent || scene;if(proxy.parent!==parent)parent.add(proxy);
            place(proxy,chosen());
            if(cameraIndex()>=0){const view=trackedCamera(cameraIndex());proxy.position.set(view.x,view.y,view.z);proxy.quaternion.copy(shotOrientation(view));}
        }
        eye.setFromSpherical(orbitView).add(orbitTarget);
        const c=view || (cameraView?trackedCamera(data.camera):{x:eye.x,y:eye.y,z:eye.z,lookAt:orbitTarget,fov:50});
        camera.fov=c.fov ?? 38;camera.zoom=c.zoom ?? 1;camera.updateProjectionMatrix();
        camera.position.set(c.x,c.y,c.z);camera.quaternion.copy(shotOrientation(c));renderer.render(scene,camera);
    }
    const views=Array.from(dialog.querySelectorAll('.director-views button'));
    function selectView(shot){cameraView=shot;views.forEach((b,i)=>b.setAttribute('aria-pressed',String(i===Number(shot))));draw();}
    views[0].onclick=()=>selectView(false);views[1].onclick=()=>selectView(true);
    const surface=renderer.domElement;let dragging;
    surface.onpointerdown=e=>{if(cameraView || gizmo.dragging || e.button!==0)return;dragging=[e.clientX,e.clientY];surface.setPointerCapture(e.pointerId);};
    surface.onpointermove=e=>{if(!dragging)return;orbitView.theta-=(e.clientX-dragging[0])*.008;orbitView.phi=THREE.MathUtils.clamp(orbitView.phi-(e.clientY-dragging[1])*.006,.12,Math.PI*.49);dragging=[e.clientX,e.clientY];draw();};
    surface.onlostpointercapture=()=>{dragging=null;};
    surface.onwheel=e=>{if(cameraView)return;e.preventDefault();orbitView.radius=THREE.MathUtils.clamp(orbitView.radius*Math.exp(e.deltaY*.001),2,20);draw();};
    const fields=dialog.querySelector('.scene-fields');
    function controls(){
        fields.replaceChildren();
        const tree=dialog.querySelector('.director-objects'),search=dialog.querySelector('input[type=search]');
        const sliders=document.createElement('div');fields.append(sliders);
        const shots=cameraShots(fields.parentElement,()=>data.cameras,changed,sendShots,()=>timeline?.recordScene());
        const tracks=document.createElement('div');tracks.className='director-camera-tracks';tracks.setAttribute('role','group');tracks.setAttribute('aria-label','机位轨道');
        tracks.hidden=true;
        const toolbar=directorToolbar(stage,mode=>{cancelGroupDrag();gizmo.setMode(mode);refreshModes();draw();},()=>takeShot(false),open=>{
            timelineOpen=open;tracks.hidden=!open;dialog.querySelector('.director-keyframes').hidden=!open;draw();
        });
        function refreshModes(){
            const item=objectState(selected);
            const allowed=groupMembers()?['translate','rotate','scale']:!item || selectedIds.size!==1 || locked(item)?[]:item.shape==='empty'?['translate']:cameraIndex()>=0?['translate','rotate']:['translate','rotate','scale'];
            toolbar.select(gizmo.mode,allowed);
        }
        function entry(parent,id,title,click){
            const b=document.createElement('button');b.textContent=title;b.dataset.objectId=id;b.onclick=click;parent.append(b);return b;
        }
        const collapsedGroups=new Set();
        const noMatch=document.createElement('p');noMatch.textContent='没有匹配的场景对象';noMatch.setAttribute('role','status');tree.after(noMatch);
        function filterTree(){
            const query=search.value.trim().toLowerCase();
            const matches=row=>row.dataset.label.toLowerCase().includes(query);
            const matchingGroups=new Set();
            if(query)for(const row of tree.children)if(row.dataset.groupId && matches(row))matchingGroups.add(row.dataset.groupId);
            for(const row of tree.children){
                const group=row.dataset.crowdId;
                row.hidden=query?!matches(row) && !matchingGroups.has(group):collapsedGroups.has(row.dataset.groupId);
                if(group){
                    const toggle=row.firstElementChild,open=Boolean(query)||!collapsedGroups.has(group);
                    toggle.textContent=open?'▾':'▸';toggle.setAttribute('aria-expanded',String(open));toggle.setAttribute('aria-label',open?'收起分组':'展开分组');
                }
            }
            noMatch.hidden=!query || Boolean(tree.querySelector('.director-tree-row:not([hidden])'));
        }
        function rename(id,value){
            const item=objectState(id),name=value.trim();
            if(!name || !item || name===(item.name || '道具'))return;
            timeline.recordScene();item.name=name;
            for(const button of dialog.querySelectorAll('[data-object-id]')){
                if(button.dataset.objectId!==id)continue;
                button.textContent=name;
                const row=button.closest('.director-tree-row');if(row)row.dataset.label=name;
            }
            if(selected===id){
                dialog.querySelector('.director-properties h3').textContent=name+' · 属性';
                const field=sliders.querySelector('[data-object-name]');if(field)field.value=name;
            }
            filterTree();timeline.refresh();changed();
        }
        function rebuild(){
            tree.replaceChildren();tracks.replaceChildren();
            const items=[...data.actors.filter(a=>!a.groupId),...(data.prop?[{id:'prop',name:data.prop.name || '道具'}]:[])];
            for(const item of data.props){items.push(item);if(item.shape==='crowd')items.push(...data.actors.filter(a=>a.groupId===item.id));}
            for(const item of [...items,...data.cameras,{id:'light',name:'灯光'},{id:'environment',name:'环境'}]){
                const row=document.createElement('div');row.className='director-tree-row';row.dataset.label=item.name;tree.append(row);
                if(item.groupId){row.dataset.groupId=item.groupId;row.classList.add('director-crowd-member');}
                if(item.shape==='crowd'){
                    row.dataset.crowdId=item.id;
                    const toggle=document.createElement('button');row.append(toggle);
                    toggle.onclick=()=>{if(collapsedGroups.has(item.id))collapsedGroups.delete(item.id);else collapsedGroups.add(item.id);filterTree();};
                    row.onkeydown=e=>{
                        const open=toggle.getAttribute('aria-expanded')==='true';
                        if((open && e.key==='ArrowLeft')||(!open && e.key==='ArrowRight')){e.preventDefault();toggle.click();}
                    };
                }
                const target=objectState(item.id);
                const select=e=>{
                    if(item.shape==='crowd'){
                        const members=data.actors.filter(actor=>actor.groupId===item.id);
                        if(members.length){
                            selectedIds.clear();for(const member of members)selectedIds.add(member.id);
                            selectedGroup=item.id;choose(members.at(-1).id,true);return;
                        }
                    }
                    selectedGroup=null;
                    if(!target || item.shape==='crowd' || !(e.ctrlKey||e.metaKey||e.shiftKey)){choose(item.id);return;}
                    for(const id of selectedIds)if(!objectState(id) || objectState(id).shape==='crowd')selectedIds.delete(id);
                    if(!selectedIds.delete(item.id)){selectedIds.add(item.id);choose(item.id,true);return;}
                    choose(selectedIds.has(selected)?selected:[...selectedIds].at(-1),true);
                };
                const nameButton=entry(row,item.id,item.name,select);
                nameButton.onkeydown=e=>{if(e.key==='Enter' || e.key===' '){e.preventDefault();select(e);}};
                if(target && item.shape!=='crowd')nameButton.ondblclick=()=>{
                    const input=document.createElement('input');input.type='text';input.className='director-object-rename';input.setAttribute('aria-label','对象名称');input.value=nameButton.textContent;
                    nameButton.hidden=true;nameButton.after(input);
                    const finish=commit=>{
                        input.onblur=null;input.remove();nameButton.hidden=false;
                        if(commit)rename(item.id,input.value);
                    };
                    input.onblur=()=>finish(true);
                    input.onkeydown=e=>{
                        if(e.isComposing || e.keyCode===229 || !['Enter','Escape'].includes(e.key))return;
                        e.preventDefault();e.stopPropagation();finish(e.key==='Enter');
                    };
                    input.focus();
                };
                if(target && target.shape!=='empty'){
                    for(const [key,label,icon] of [['hidden',target.hidden?'显示':'隐藏',target.hidden?'eye-off':'eye'],['locked',target.locked?'解锁':'锁定',target.locked?'lock':'lock-open']]){
                        const toggle=document.createElement('button'),glyph=document.createElement('i');glyph.dataset.lucide=icon;toggle.append(glyph);
                        toggle.className='director-tree-action';toggle.setAttribute('aria-label',label);toggle.title=label;toggle.setAttribute('aria-pressed',String(Boolean(target[key])));
                        toggle.disabled=key==='locked' && Boolean(groupState(target)?.locked);toggle.onclick=()=>toggleFlag(target,key);row.append(toggle);
                    }
                }
            }
            for(const cam of data.cameras)entry(tracks,cam.id,cam.name,()=>{choose(cam.id);selectView(true);});
            filterTree();window.lucide?.createIcons({root:tree});
        }
        const tools=document.createElement('div');tools.className='director-object-tools';tree.before(tools);
        function menu(label,items,use){
            const block=document.createElement('details'),summary=document.createElement('summary'),list=document.createElement('div');
            summary.textContent=label;block.append(summary,list);tools.append(block);
            block.ontoggle=()=>{if(block.open)for(const other of tools.querySelectorAll('details[open]'))if(other!==block)other.open=false;};
            for(const [key,name] of items){const b=document.createElement('button');b.textContent=name;b.onclick=()=>{block.open=false;use(key);};list.append(b);}
        }
        function sceneChanged(id,keepSelection=false){
            selected=id;playing=false;
            syncScene().then(()=>{if(dialog.open)draw();}).catch(()=>{dialog.querySelector('.director-properties h3').textContent='场景模型加载失败';});
            rebuild();timeline?.refresh();choose(id,keepSelection);changed();
        }
        function newActor(type){
            let i=0;while(data.actors.some(a=>a.name===actorName(i)))i++;
            return {id:'actor-'+crypto.randomUUID(),name:actorName(i),bodyType:type,jointAngles:standingJointAngles(),color:actorColors[i%actorColors.length],x:(i%3-1)*1.1,z:Math.floor(i/3)*1.2,rotation:0};
        }
        menu('添加角色',[['upload','本地上传'],...Object.entries(bodyTypes).map(([key,[name]])=>[key,name])],type=>{
            if(type==='upload'){chooseActorFile();return;}
            timeline.recordScene();const actor=newActor(type);
            data.actors.push(actor);selectView(false);sceneChanged(actor.id);
        });
        crowdPicker(tools,(rows,columns,spacing)=>{
            timeline.recordScene();
            const group={id:'crowd-'+crypto.randomUUID(),name:'群众 ('+rows+'x'+columns+')',shape:'crowd',x:0,y:0,z:0,rows,columns,spacing};
            data.props.push(group);
            const shot=camera.position;
            for(let r=0;r<rows;r++)for(let c=0;c<columns;c++){
                const actor=newActor('mannequin');
                const x=(c-(columns-1)/2)*spacing,z=(r-(rows-1)/2)*spacing;
                Object.assign(actor,{groupId:group.id,x,z,rotation:degrees(Math.atan2(shot.x-x,shot.z-z))});data.actors.push(actor);
            }
            sceneChanged(group.id);
        });
        menu('几何模型',Object.entries(propShapes),shape=>{
            timeline.recordScene();const title=propShapes[shape];let count=1;
            while(data.props.some(item=>item.name===title+count || item.name===title+' '+count))count++;
            const object={id:'prop-'+crypto.randomUUID(),name:title+count,shape,x:0,y:shape==='empty'?1.2:0,z:0};
            data.props.push(object);sceneChanged(object.id);
        });
        const chooseActorFile=modelPicker(tools,renderer,camera,(asset,model)=>{
            if(!dialog.open){disposeProp(model);return;}
            timeline.recordScene();
            const object={id:'prop-'+crypto.randomUUID(),name:asset.name.replace(/\.(glb|ksplat)$/i,''),shape:'model',modelUrl:asset.url,x:0,y:0,z:0};
            if(asset.name.toLowerCase().endsWith('.ksplat'))object.pointCloud=true;
            data.props.push(object);props.set(object.id,model);scene.add(model);sceneChanged(object.id);
        },(asset,model,sourceName)=>{
            if(!dialog.open){disposeProp(model);return;}
            timeline.recordScene();
            const actor=Object.assign(newActor('mannequin'),{modelUrl:asset.url,modelName:sourceName,modelFormat:'glb',x:0,y:0,z:0});
            const group=new THREE.Group();group.add(model);group.userData.bodyType=asset.url;actors.set(actor.id,group);scene.add(group);
            data.actors.push(actor);selectView(false);sceneChanged(actor.id);
        },prepareUploadedActor);
        menu('添加机位',['当前视角',...Object.keys(cameraPresets)].map(v=>[v,v]),key=>{
            const pose=cameraPresets[key];let c;
            if(pose){
                const [x,y,z,tx,ty,tz,fov]=pose,position=new THREE.Vector3(x,y,z),target=new THREE.Vector3(tx,ty,tz);
                const orientation=new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(position,target,up));
                c={x,y,z,...anglesOf(orientation),lookAt:{x:tx,y:ty,z:tz},targetDistance:position.distanceTo(target),fov,zoom:1};
            }else{
                const {x,y,z}=camera.position;
                c={x,y,z,...anglesOf(camera.quaternion),fov:camera.fov,zoom:camera.zoom};
            }
            timeline.recordScene();let number=2;while(data.cameras.some(item=>item.name==='机位 '+number))number++;
            Object.assign(c,{id:'camera-'+crypto.randomUUID(),name:'机位 '+number});data.cameras.push(c);data.camera=data.cameras.length-1;sceneChanged(c.id);
        });
        const remove=document.createElement('button');remove.textContent='删除选中对象';tools.append(remove);
        const protectedCamera=()=>data.cameras.find(c=>c.id==='director-main-camera') || data.cameras[0];
        const canRemove=id=>Boolean(objectState(id)) && !locked(objectState(id)) && id!==protectedCamera().id;
        function removeObjects(ids){
            const removedIds=new Set(ids.filter(canRemove));
            if(!removedIds.size)return;
            timeline.recordScene();
            for(const a of data.actors)if(removedIds.has(a.groupId))removedIds.add(a.id);
            const active=data.cameras[data.camera].id;
            data.cameras.forEach((cam,i)=>{
                if(!removedIds.has(cam.followTargetId))return;
                const {x,y,z}=trackedCamera(i);Object.assign(cam,{x,y,z});
                delete cam.followTargetId;delete cam.followViewMode;delete cam.followOffset;
            });
            if(removedIds.has('prop'))data.prop=null;
            data.props=data.props.filter(p=>!removedIds.has(p.id));data.actors=data.actors.filter(a=>!removedIds.has(a.id));
            data.cameras=data.cameras.filter(c=>!removedIds.has(c.id));data.camera=Math.max(0,data.cameras.findIndex(c=>c.id===active));
            if(data.animation?.cameraTracks)data.animation.cameraTracks=data.animation.cameraTracks.filter(t=>!removedIds.has(t.targetId));
            for(const id of removedIds)selectedIds.delete(id);
            selectedGroup=null;
            sceneChanged(selectedIds.has(selected)?selected:[...selectedIds].at(-1),true);
        }
        remove.onclick=()=>removeObjects(selectedGroup && [...selectedIds].every(canRemove)?[selectedGroup]:[...selectedIds]);
        function toggleFlag(item,key){timeline.recordScene();item[key]=!item[key];sceneChanged(selected,true);}
        objectMenu(tree,dialog,id=>{
            const item=objectState(id);if(!item)return [];
            let ids=[...selectedIds].filter(id=>objectState(id) && objectState(id).shape!=='crowd');
            if(!ids.length || item.shape==='crowd' || ids.length===1 && ids[0]===id){choose(id);ids=[id];}
            else if(!ids.includes(id))ids.push(id);
            function duplicate(id){
                const item=objectState(id);
                const actor=data.actors.includes(item),cam=data.cameras.includes(item),legacy=id==='prop';
                const list=actor?data.actors:cam?data.cameras:data.props;
                const copy=structuredClone(item),prefix=actor?'actor':cam?'camera':item.shape==='crowd'?'crowd':'prop';
                copy.id=prefix+'-'+crypto.randomUUID();copy.name=(item.name || '道具')+' 副本';copy.locked=false;
                if(legacy){copy.shape='legacyBox';copy.y??=.4;copy.color='#e0dedc';}
                list.push(copy);
                if(item.shape==='crowd')for(const child of data.actors.filter(a=>a.groupId===id)){
                    const next=newActor(bodyOf(child));data.actors.push({...structuredClone(child),id:next.id,name:next.name,groupId:copy.id});
                }
                if(cam){
                    const track=data.animation?.cameraTracks.find(t=>t.targetId===id);
                    if(track)data.animation.cameraTracks.push({...structuredClone(track),targetId:copy.id});
                }
                return copy.id;
            }
            const flags=ids.map(objectState).filter(item=>item.shape!=='empty'),copyIds=ids.filter(id=>objectState(id).shape!=='empty');
            function setFlag(key,value){timeline.recordScene();for(const target of flags)if(key!=='locked' || !groupState(target)?.locked)target[key]=value;sceneChanged(selected,true);}
            const hide=flags.every(target=>!target.hidden),lock=!flags.every(target=>target.locked);
            return [...(flags.length?[[hide?'隐藏':'显示',()=>setFlag('hidden',hide)],[lock?'锁定':'解锁',()=>setFlag('locked',lock),flags.every(target=>groupState(target)?.locked)]]:[]),
                ...(copyIds.length?[['创建副本',()=>{timeline.recordScene();const copies=copyIds.map(duplicate);sceneChanged(copies.at(-1));}]]:[]),
                ['删除',()=>removeObjects(ids),!ids.some(canRemove)]];
        });
        dialog.addEventListener('keydown',e=>{
            if(!['Delete','Backspace'].includes(e.key) || e.target.closest('input,textarea,select,[contenteditable=true]'))return;
            e.preventDefault();e.stopPropagation();remove.click();
        });
        search.oninput=filterTree;
        rebuild();
        dialog.querySelector('.director-viewport').append(tracks);
        function range(label,obj,key,min,max,step,initial=obj[key],update=value=>{obj[key]=value;},container=sliders){
            const wrap=document.createElement('label');wrap.textContent=label;
            const input=document.createElement('input');input.type='range';Object.assign(input,{min,max,step,value:initial});
            input.dataset.axis=key;
            input.oninput=()=>{update(Number(input.value));draw();changed();};wrap.append(input);container.append(wrap);return input;
        }
        function cameraVector(title,keys,step,update,read=()=>cameraControlValues(chosen()),beforeEdit){
            const label=document.createElement('strong'),row=document.createElement('div');label.textContent=title;
            row.className='director-vector-inputs';sliders.append(label,row);
            for(const [i,key] of keys.entries()){
                const axis='XYZ'[i],box=document.createElement('span'),handle=document.createElement('button'),input=document.createElement('input');
                handle.type='button';handle.textContent=axis;handle.setAttribute('aria-label','拖动'+title+' '+axis);
                input.type='number';input.step='any';input.dataset.axis=key;input.setAttribute('aria-label',title+' '+axis);
                input.value=+read()[key].toFixed(2);
                const set=value=>{if(Number.isFinite(value)){update(key,value);input.value=+read()[key].toFixed(2);syncCameraFields();changed();}};
                input.onchange=()=>{if(Number.isFinite(input.valueAsNumber)){beforeEdit?.();set(input.valueAsNumber);}};
                handle.onpointerdown=e=>{
                    if(e.button!==0)return;e.preventDefault();handle.setPointerCapture(e.pointerId);
                    const start=e.clientX,original=input.valueAsNumber;let editing=false;
                    handle.onpointermove=m=>{if(m.pointerId!==e.pointerId || !editing && m.clientX===start)return;if(!editing){beforeEdit?.();editing=true;}set(+(original+(m.clientX-start)*step*(m.shiftKey?10:m.altKey?.1:1)).toFixed(2));};
                    handle.onlostpointercapture=()=>{handle.onpointermove=null;};
                };
                box.append(handle,input);row.append(box);
            }
        }
        function choose(id,keepSelection=false){
            cancelGroupDrag();
            if(!keepSelection){selectedGroup=null;selectedIds.clear();if(id)selectedIds.add(id);}
            else if(selectedGroup && !objectState(selectedGroup))selectedGroup=null;
            selected=id;sliders.replaceChildren();const actor=data.actors.find(a=>a.id===id),itemProp=data.props.find(s=>s.id===id),index=cameraIndex(),isCamera=index>=0,isProp=id==='prop' || Boolean(itemProp);
            shots.select(isCamera?data.cameras[index]:null);
            const title=objectState(id)?.name || (isProp?'道具':id==='environment'?'环境':'灯光');
            remove.disabled=![...selectedIds].some(canRemove);
            for(const b of tree.querySelectorAll('[data-object-id]'))b.setAttribute('aria-pressed',String(selectedIds.has(b.dataset.objectId) || b.dataset.objectId===selectedGroup));
            if(!id){dialog.querySelector('.director-properties h3').textContent='属性';gizmo.detach();refreshModes();draw();return;}
            dialog.querySelector('.director-properties h3').textContent=title+' · 属性';
            if(isCamera && !keepSelection && data.camera!==index){data.camera=index;timeline?.refresh();changed();}
            if(id!=='light' && id!=='environment'){
                gizmo.attach(proxy);if(selectedIds.size===1 && (isCamera && gizmo.mode==='scale' || itemProp?.shape==='empty'))gizmo.setMode('translate');
            }else gizmo.detach();
            refreshModes();
            draw();
            if(multiActorEdit()){
                const members=selectedActors(),hint=document.createElement('small');hint.textContent='已选中 '+members.length+' 个角色';sliders.append(hint);
                const adjust=(key,value)=>{
                    const difference=value-(actor[key] ?? 0);
                    for(const member of members)if(!locked(member))member[key]=(member[key] ?? 0)+difference;
                };
                if(!members.some(locked) && members.every(member=>member.groupId===actor.groupId)){
                    const read=()=>({x:0,y:0,z:0,rotationX:0,rotation:0,rotationZ:0,...actor});
                    cameraVector('位置',['x','y','z'],.1,adjust,read,()=>timeline.recordScene());
                    cameraVector('旋转',['rotationX','rotation','rotationZ'],1,adjust,read,()=>timeline.recordScene());
                }
                return;
            }
            if(id==='light'){range('灯光强度',data,'light',0,6,.1,data.light ?? 2.3);return;}
            if(id==='environment'){
                const sky=document.createElement('label'),color=document.createElement('input');sky.textContent='天空颜色';color.type='color';color.value=env.skyColor || '#060608';
                color.oninput=()=>{env.skyColor=color.value;draw();changed();};sky.append(color);sliders.append(sky);
                for(const [text,checked,set] of [
                    ['角色名称',data.showLabels ?? env.showLabels ?? true,v=>{data.showLabels=v;}],
                    ['地面',env.groundVisible!==false,v=>{env.groundVisible=v;}]
                ]){
                    const row=document.createElement('label'),toggle=document.createElement('input');row.textContent=text;toggle.type='checkbox';toggle.checked=checked;
                    toggle.onchange=()=>{set(toggle.checked);choose(id);changed();};row.append(toggle);sliders.append(row);
                }
                if(env.groundVisible!==false){
                    range('地面不透明度',env,'groundOpacity',0,1,.05,env.groundOpacity ?? .4);
                    range('地面高度',env,'groundHeight',-2,2,.05,env.groundHeight ?? 0);
                }
                return;
            }
            for(const b of tracks.children)b.setAttribute('aria-pressed',String(b.dataset.objectId===data.cameras[data.camera].id));
            const obj=chosen();
            if(itemProp && props.get(id)?.userData.loadError){const error=document.createElement('small');error.textContent=props.get(id).userData.loadError;sliders.append(error);}
            if(actor || isCamera || isProp){
                const label=document.createElement('label'),name=document.createElement('input');label.textContent='名称';name.value=title;label.append(name);sliders.append(label);
                name.dataset.objectName='';name.onchange=()=>{rename(id,name.value);name.value=objectState(id)?.name || title;};
            }
            if(actor && !actor.modelUrl){
                const bodyLabel=document.createElement('label'),body=document.createElement('select');bodyLabel.textContent='体型';body.setAttribute('aria-label','体型');
                for(const [type,[text]] of Object.entries(bodyTypes))body.add(new Option(text,type));
                body.value=bodyOf(obj);bodyLabel.append(body);sliders.append(bodyLabel);
                body.onchange=async()=>{
                    const type=body.value;body.disabled=true;
                    try{if(await setBody(id,type)){obj.bodyType=type;changed();draw();}}
                    catch(error){body.value=bodyOf(obj);body.setCustomValidity('人体模型加载失败');body.reportValidity();}
                    finally{body.disabled=false;}
                };
            }
            const set=(key,value)=>{chosen()[key]=value;};
            if(itemProp && Object.hasOwn(propShapes,itemProp.shape) && itemProp.shape!=='empty'){
                const label=document.createElement('label'),color=document.createElement('input');label.textContent='颜色';color.type='color';color.value=itemProp.color || '#d7e7ff';label.append(color);sliders.append(label);
                color.oninput=()=>{itemProp.color=color.value;draw();changed();};
            }
            if(itemProp && itemProp.shape!=='crowd'){propFields(sliders,obj,draw,changed);return;}
            if(isCamera){
                const base=data.cameras[index],choices=[...data.actors,...data.props.filter(p=>p.shape==='empty' || p.shape==='crowd')];
                const target=actors.get(base.followTargetId) || props.get(base.followTargetId);
                const offset=()=>base.followOffset || new THREE.Vector3(base.x,base.y,base.z).sub(targetPosition(base.followTargetId));
                if(target)cameraVector('跟随偏移',['x','y','z'],.1,(key,value)=>{const {x,y,z}=offset();base.followOffset={x,y,z,[key]:value};},offset,()=>timeline.recordScene());
                else cameraVector('位置',['x','y','z'],.1,set);
                function picker(label,options,value,change){
                    const row=document.createElement('label'),select=document.createElement('select');row.textContent=label;select.setAttribute('aria-label',label);
                    for(const [id,text] of options)select.add(new Option(text,id));select.value=value;
                    select.onchange=()=>{timeline.recordScene();change(select.value);timeline.refresh();choose(base.id);changed();};row.append(select);sliders.append(row);
                }
                function follow(id,mode){
                    const old=trackedCamera(index),subject=actors.get(id) || props.get(id);
                    Object.assign(base,{x:old.x,y:old.y,z:old.z});
                    if(!subject){delete base.followTargetId;delete base.followViewMode;delete base.followOffset;return;}
                    const track=data.animation?.cameraTracks?.find(item=>item.targetId===base.id);
                    if(track && base.followTargetId!==id){
                        // The target now drives position. Keep independently keyed aim and lens settings.
                        track.keyframes=track.keyframes.filter(key=>{
                            if(!key.position)return true;
                            delete key.position;
                            return ['lookAt','quaternion','roll','fov','zoom'].some(name=>key[name]!=null);
                        });
                        if(track.speedCurveSegments)track.speedCurveSegments=track.speedCurveSegments.filter(segment=>segment.propertyKey!=='position');
                    }
                    const origin=targetPosition(id);
                    base.followTargetId=id;base.followViewMode=mode;
                    base.followOffset=mode==='firstPerson'?{x:0,y:actors.has(id)?1.2:0,z:0}:{x:old.x-origin.x,y:old.y-origin.y,z:old.z-origin.z};
                }
                picker('跟随目标',[['','不跟随'],...choices.map(c=>[c.id,c.name])],target?base.followTargetId:'',id=>follow(id,base.followViewMode || 'thirdPerson'));
                if(target)picker('跟随视角',[['thirdPerson','第三人称'],['firstPerson','第一人称']],base.followViewMode || 'thirdPerson',mode=>follow(base.followTargetId,mode));
            }
            else if(actor?.modelUrl){propFields(sliders,obj,draw,changed);}
            else{range('左右',obj,'x',-7,7,.05,obj.x,v=>set('x',v));range('前后',obj,'z',-7,9,.05,obj.z,v=>set('z',v));}
            if(actor){
                const group=actors.get(id);
                const joints=actor.modelUrl?poseJoints.filter(([key])=>group?.children[0]?.userData.importedJoints?.includes(key)):poseJoints;
                if(!joints.length){
                    const note=document.createElement('small');note.textContent=group?.userData.loadError || (group?.children.length?'模型没有可手调的标准关节':'正在读取角色模型…');sliders.append(note);draw();return;
                }
                if(!actor.modelUrl){range('朝向',obj,'rotation',-180,180,1);obj.scale??=1;range('统一缩放',obj,'scale',.6,1.6,.05);}
                for(const [label,key,min,max] of [['抬臂','pose',0,110],['转头','headTurn',-80,80],['屈肘','elbow',0,135],['屈膝','knee',0,110]]){
                    if(!joints.some(([, , , params])=>params.some(([, , , , , legacy])=>legacy===key)))continue;
                    range(label,obj,key,min,max,1,obj[key] ?? 0,value=>{
                        obj[key]=value;
                        for(const [id,,,params] of poseJoints)for(const [jointKey,,,,,legacy] of params){
                            if(legacy===key && obj.jointAngles?.[id])delete obj.jointAngles[id][jointKey];
                        }
                        showJoint();
                    });
                }
                const jointName=document.createElement('label'),joint=document.createElement('select'),axes=document.createElement('div');
                jointName.textContent='关节姿态';joint.setAttribute('aria-label','关节姿态');jointName.append(joint);sliders.append(jointName,axes);
                for(const [id,label] of joints)joint.add(new Option(label,id));
                function showJoint(){
                    const [id,name,,params]=poseJoints.find(([id])=>id===joint.value);
                    axes.replaceChildren();
                    for(const [key,label,min,max,,legacy] of params){
                        const initial=obj.jointAngles?.[id]?.[key] ?? obj[legacy] ?? 0;
                        const row=document.createElement('div');row.className='director-joint-angle';axes.append(row);
                        let dragging=false,recordedDrag=false;
                        const slider=range(name+label,obj,key,min,max,1,initial,v=>{
                            if(!dragging || !recordedDrag)timeline.recordScene();
                            recordedDrag=dragging;
                            obj.jointAngles??={};obj.jointAngles[id]??={};obj.jointAngles[id][key]=v;
                        },row);
                        slider.onpointerdown=e=>{
                            if(!e.isPrimary || e.button!==0)return;
                            dragging=true;recordedDrag=false;slider.setPointerCapture(e.pointerId);
                        };
                        slider.onpointerup=slider.onpointercancel=slider.onlostpointercapture=slider.onblur=()=>{dragging=false;};
                        const field=document.createElement('input');field.type='text';field.inputMode='decimal';
                        field.setAttribute('aria-label',name+label+'角度');field.value=slider.value;row.append(field);
                        slider.addEventListener('input',()=>{field.value=slider.value;});
                        field.onblur=()=>{
                            const text=field.value.trim(),value=Number(text);
                            if(text && Number.isFinite(value) && value>=min && value<=max && Math.round(value)!==Number(slider.value)){
                                slider.value=String(Math.round(value));slider.dispatchEvent(new Event('input',{bubbles:true}));
                            }
                            field.value=slider.value;
                        };
                        field.onkeydown=e=>{
                            if(!e.isComposing && (e.key==='Enter' || e.key==='Escape')){e.preventDefault();e.stopPropagation();field.blur();}
                        };
                    }
                }
                joint.onchange=showJoint;showJoint();
                if(actor.modelUrl){draw();return;}
                const label=document.createElement('label'),color=document.createElement('input');label.textContent='颜色';color.type='color';color.value=obj.color || '#4f8ef7';label.append(color);sliders.append(label);
                color.oninput=()=>{obj.color=color.value;draw();changed();};
            }
            if(!isCamera){obj.y??=isProp?.4:0;range('高度',obj,'y',-3,Math.max(7,obj.y),.05,obj.y,v=>set('y',v));}
            if(isCamera){
                cameraVector('旋转',['rotationX','rotation','rotationZ'],1,(key,value)=>{
                    const cam=cameraAt(index),angles=anglesOf(shotOrientation(cam));
                    delete cam.lookAt;Object.assign(cam,angles,{[key]:cameraControlAngle(key,value),targetDistance:10});
                });
                cameraVector('注视点',['lookX','lookY','lookZ'],.1,(key,value)=>{
                    const cam=cameraAt(index),v=cameraControlValues(cam);
                    cam.lookAt={x:v.lookX,y:v.lookY,z:v.lookZ,[key.slice(-1).toLowerCase()]:value};
                });
                const fov=range('视场角',obj,'fov',Math.min(15,obj.fov ?? 50),Math.max(90,obj.fov ?? 50),1,obj.fov ?? 38,v=>{
                    if(!timeline?.editFov(v))set('fov',v);
                });
                fov.onchange=()=>timeline?.finishFov();
                const fovToggle=document.createElement('button'),fovRow=document.createElement('div'),fovLabel=fov.parentElement;
                fovRow.className='director-fov-field';fovLabel.before(fovRow);fovRow.append(fovLabel,fovToggle);
                fovToggle.type='button';fovToggle.dataset.fovToggle='';fovToggle.onclick=()=>timeline?.toggleFov();timeline?.refreshTime();
                range('变焦',obj,'zoom',.25,4,.05,obj.zoom ?? 1,v=>set('zoom',v));
                sliders.append(shots.current);
            }
            draw();
        }
        refreshImportedFields=id=>{if(dialog.open && selected===id)choose(id,true);};
        choose(selected);selectView(cameraView);
        const capture=document.createElement('button');capture.textContent='输出当前机位关键帧';
        const {photo,error:shotError}=toolbar;
        let savingStill=false;
        async function takeShot(send){
            if(savingStill || pending)return;
            savingStill=true;shotError.hidden=true;shotError.textContent='';updateActions();
            try{
                const index=data.camera,source=data.cameras[index],viewAspect=camera.aspect;
                let draft;
                if(!send && !cameraView){
                    const {x,y,z}=camera.position;
                    let number=data.cameras.length+1;
                    while(data.cameras.some(cam=>cam.name==='机位 '+number))number++;
                    draft={id:'camera-'+crypto.randomUUID(),name:'机位 '+number,x,y,z,
                        lookAt:{x:orbitTarget.x,y:orbitTarget.y,z:orbitTarget.z},fov:camera.fov,zoom:camera.zoom};
                    if(source.aspectRatio!=null)draft.aspectRatio=source.aspectRatio;
                }
                const ratioValue=source.aspectRatio ?? data.aspectRatio ?? node.ratio ?? 16/9;
                const [w,h=1]=String(ratioValue).split(':').map(Number);
                const requested=w/h,aspect=requested>=1/1280 && requested<=2560?requested:16/9;
                const image=document.createElement('canvas');
                image.width=Math.max(1,Math.round(1280*Math.min(aspect,2)));image.height=Math.max(1,Math.round(image.width/aspect));
                const size=renderer.getSize(new THREE.Vector2()),density=renderer.getPixelRatio();
                try{
                    camera.aspect=aspect;renderer.setDrawingBufferSize(image.width,image.height,1);
                    draw(draft || trackedCamera(index),true);image.getContext('2d').drawImage(renderer.domElement,0,0);
                }finally{
                    camera.aspect=viewAspect;renderer.setDrawingBufferSize(size.x,size.y,density);draw();
                }
                const blob=await new Promise(resolve=>image.toBlob(resolve,'image/jpeg',.92));
                if(!blob)throw Error('无法读取机位图');
                const cam=draft || source;
                await saveKeyframe(blob,draft?data.cameras.length+1:index+1,cam.id,cam.name,send,draft);
                if(!dialog.open)return;
                if(draft){sceneChanged(cam.id);selectView(true);}
                shots.refresh();
                if(send)capture.textContent='已输出 · 继续取景';
            }catch(error){shotError.textContent=error.message || '截图失败';shotError.hidden=false;}
            finally{savingStill=false;updateActions();}
        }
        capture.onclick=()=>takeShot(true);fields.append(capture);
        const preset=document.createElement('select');preset.setAttribute('aria-label','预设运镜');
        preset.add(new Option('机位间过渡','linear'));preset.add(new Option('环绕','orbit'));preset.add(new Option('机位关键帧','keyframes'));preset.value=data.motionPreset || 'linear';
        const label=document.createElement('label');label.textContent='运动轨迹 · 预设运镜';label.append(preset);fields.append(label);
        preset.onchange=()=>{data.motionPreset=preset.value;timeline.refresh();changed();};
        const play=document.createElement('button');play.textContent='播放';fields.append(play);
        updateActions=()=>{
            capture.disabled=photo.disabled=Boolean(pending || savingStill);
            toolbar.setSaving(savingStill);
            play.disabled=Boolean(pending) || preset.value==='keyframes' && !timeline?.frames().length || preset.value==='linear' && data.cameras.length<2;
        };
        function updateLensFields(){
            if(cameraIndex()>=0){
                const current=trackedCamera(cameraIndex()),state={...cameraControlValues(current),...data.cameras[cameraIndex()].followOffset,fov:current.fov ?? 38,zoom:current.zoom ?? 1};
                for(const input of sliders.querySelectorAll('[data-axis]'))if(state[input.dataset.axis]!=null)input.value=+state[input.dataset.axis].toFixed(2);
            }
        }
        function syncCameraFields(){
            preset.value=data.motionPreset || 'linear';updateLensFields();
            for(const b of tracks.children)b.setAttribute('aria-pressed',String(b.dataset.objectId===data.cameras[data.camera].id));
            updateActions();
            draw();
        }
        timeline=mountCameraTimeline(dialog.querySelector('.director-viewport'),data,{
            changed,viewForKeyframe:()=>trackedCamera(data.camera),onRefresh:syncCameraFields,
            sceneSelection:()=>({ids:[...selectedIds],primary:selected,group:selectedGroup}),
            onSceneRestored:selection=>{
                selectedIds.clear();for(const id of selection.ids)selectedIds.add(id);
                selectedGroup=selection.group;
                sceneChanged(selection.primary,true);
            },onSeek:()=>{
                if(selected!==data.cameras[data.camera].id)choose(data.cameras[data.camera].id);
                syncCameraFields();selectView(true);
            }
        });
        dialog.querySelector('.director-keyframes').hidden=true;
        timeline.refresh();
        function animate(){
            const keyed=preset.value==='keyframes',orbit=preset.value==='orbit',duration=keyed?timeline.duration()*1000:orbit?5000:3000;
            const from={...trackedCamera(orbit?data.camera:0)},to=data.cameras[1]?trackedCamera(1):from;
            const first=shotOrientation(from),last=shotOrientation(to),rotation=new THREE.Quaternion();
            const start=performance.now();let previousTick=start,playhead=keyed?timeline.playhead():0;playing=true;
            return new Promise(resolve=>{function step(now){
                if(!dialog.open || !playing){resolve();return;}
                const t=Math.min(1,(now-start)/duration);
                if(keyed){
                    playhead=Math.min(duration/1000,playhead+Math.max(0,Math.min(.05,(now-previousTick)/1000)));previousTick=now;
                    draw(trackedCamera(data.camera,timeline.preview(playhead)));updateLensFields();
                }else if(orbit){
                    const angle=t*2*Math.PI;
                    rotation.setFromAxisAngle(up,angle).multiply(first);
                    draw({...from,x:from.x*Math.cos(angle)+from.z*Math.sin(angle),z:from.z*Math.cos(angle)-from.x*Math.sin(angle),quaternion:rotation});
                }else{
                    rotation.slerpQuaternions(first,last,t);
                    draw({x:from.x+(to.x-from.x)*t,y:from.y+(to.y-from.y)*t,z:from.z+(to.z-from.z)*t,quaternion:rotation,
                        fov:THREE.MathUtils.lerp(from.fov ?? 38,to.fov ?? 38,t),zoom:THREE.MathUtils.lerp(from.zoom ?? 1,to.zoom ?? 1,t)});
                }
                if(keyed?playhead<duration/1000:t<1)requestAnimationFrame(step);else resolve();
            }requestAnimationFrame(step);});
        }
        play.onclick=async()=>{
            if(playing){play.disabled=true;playing=false;return;}
            play.textContent='停止播放';
            try{await animate();}finally{playing=false;play.disabled=false;play.textContent='播放';if(dialog.open){if(preset.value==='keyframes')timeline.savePlayhead();draw();}}
        };
    }
    function resizeView(){
        const width=Math.max(1,stage.clientWidth),height=Math.max(1,stage.clientHeight);
        camera.aspect=width/height;
        renderer.setDrawingBufferSize(width,height,Math.min(window.devicePixelRatio || 1,2));
        draw();
    }
    const resizeObserver=new ResizeObserver(()=>{if(dialog.open)resizeView();});
    dialog.addEventListener('close',()=>{
        resizeObserver.disconnect();
        cancelAnimationFrame(cloudFrame);
        gizmo.detach();gizmo.dispose();scene.remove(gizmo);
        for(const actor of actors.values()){const model=actor.children[0];if(model){actor.remove(model);releaseBody(model);}}
        for(const object of props.values()){object.removeFromParent();disposeProp(object);}
        for(const {rig} of rigs.values()){rig.removeFromParent();disposeProp(rig);}
        library.close();
        light.dispose();
        scene.traverse(obj=>{obj.geometry?.dispose();if(Array.isArray(obj.material))obj.material.forEach(v=>v.dispose());else obj.material?.dispose();});
        renderer.dispose();dialog.remove();
    },{once:true});
    try{await syncScene();}
    catch(error){if(dialog.open)dialog.close();throw Error('无法加载导演台人体模型');}
    if(dialog.open){controls();resizeView();resizeObserver.observe(stage);}
}
