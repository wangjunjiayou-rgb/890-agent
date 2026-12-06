import * as THREE from '../vendor/js/three-0.160.0.module.js';
import {GLTFLoader} from '../vendor/js/three-gltf-loader-0.160.0.js';

const modelUrl='/static/assets/smart-canvas/character-studio/midwam-human.glb';
const vertexShader=`
varying vec2 surfaceUv;
varying vec3 viewNormal;
varying vec3 viewPosition;
varying float bodyHeight;
uniform vec2 boundsY;
void main(){
    surfaceUv=uv;
    viewNormal=normalMatrix*normal;
    vec4 eye=modelViewMatrix*vec4(position,1.);
    viewPosition=-eye.xyz;
    bodyHeight=(position.y-boundsY.x)/(boundsY.y-boundsY.x);
    gl_Position=projectionMatrix*eye;
}`;
const fragmentShader=`
varying vec2 surfaceUv;
varying vec3 viewNormal;
varying vec3 viewPosition;
varying float bodyHeight;
uniform vec2 mouse;
uniform vec4 card;
uniform vec2 bufferSize;
uniform float hover;
uniform float scan;
void main(){
    vec2 coord=surfaceUv*48.;
    vec2 distanceToLine=abs(fract(coord-.5)-.5)/max(fwidth(coord),vec2(.0001));
    vec2 edge=1.-smoothstep(vec2(.05),vec2(1.05),distanceToLine);
    float grid=max(edge.x,edge.y);
    float facing=clamp(abs(dot(normalize(viewNormal),normalize(viewPosition))),0.,1.);
    float rim=1.-facing;
    float ink=grid*.03*(.72+grid*.42+pow(rim,1.05)*.83)+sqrt(rim)*.11;
    vec2 cardPoint=(gl_FragCoord.xy/bufferSize-card.xy)/card.zw;
    vec2 offset=cardPoint-vec2(.5+.5*mouse.x,.5-.5*mouse.y);
    offset.x*=card.z*bufferSize.x/(card.w*bufferSize.y);
    float light=1.+hover*(facing*.06+(1.-smoothstep(.04,.22,length(offset)))*.1);
    float color=(.107023+ink)*light;
    if(scan>=0.){
        float band=1.-smoothstep(.04,.255,abs(bodyHeight-scan));
        color+=band*(.18+.40*rim);
    }
    gl_FragColor=vec4(vec3(color),1.);
}`;

export function mountRoleModel(stage,dialog){
    const canvas=stage.querySelector('canvas'),controller=new AbortController(),camera=new THREE.PerspectiveCamera(20,1,.1,200),scene=new THREE.Scene();
    const pointer=new THREE.Vector3(),target=new THREE.Vector3(),size=new THREE.Vector3(),dimensions=new THREE.Vector2();
    const reduced=matchMedia('(prefers-reduced-motion: reduce)');
    const uniforms={boundsY:{value:new THREE.Vector2()},mouse:{value:new THREE.Vector2()},card:{value:new THREE.Vector4()},
        bufferSize:{value:new THREE.Vector2()},hover:{value:0},scan:{value:-1}};
    let renderer,geometry,material,frame=0,distance=1,loading=false,start=0,closed=false;
    function schedule(){if(renderer && !frame && !closed && !document.hidden)frame=requestAnimationFrame(paint);}
    function paint(now){
        frame=0;pointer.lerp(target,.14);if(Math.max(Math.abs(pointer.x-target.x),Math.abs(pointer.y-target.y),Math.abs(pointer.z-target.z))<.002)pointer.copy(target);
        const yaw=.1*pointer.x,pitch=.06*pointer.y;
        camera.position.set(-Math.cos(yaw)*Math.cos(pitch)*distance,Math.sin(pitch)*distance+.0245*pointer.y,-Math.sin(yaw)*Math.cos(pitch)*distance+.035*pointer.x);
        camera.lookAt(0,0,0);uniforms.mouse.value.set(pointer.x,pointer.y);uniforms.hover.value=pointer.z;
        uniforms.scan.value=loading?(reduced.matches ? .5 : ((now-start)*.0018%2.65)/2.5):-1;
        renderer.render(scene,camera);canvas.dataset.ready='true';
        if(!pointer.equals(target) || (loading && !reduced.matches))schedule();
    }
    function resize(){
        if(!renderer)return;
        const w=canvas.clientWidth,h=canvas.clientHeight,rect=stage.getBoundingClientRect(),surface=canvas.getBoundingClientRect();
        if(!w || !h || !rect.height || !surface.width || !surface.height)return;
        renderer.setPixelRatio(Math.min(devicePixelRatio || 1,matchMedia('(pointer:coarse)').matches?1:1.5));renderer.setSize(w,h,false);
        renderer.getDrawingBufferSize(dimensions);uniforms.bufferSize.value.copy(dimensions);
        uniforms.card.value.set((rect.left-surface.left)/surface.width,(surface.bottom-rect.bottom)/surface.height,rect.width/surface.width,rect.height/surface.height);
        camera.aspect=w/h;const tan=Math.tan(THREE.MathUtils.degToRad(camera.fov/2));
        distance=Math.max(.5*size.y/tan,.5*size.z/(tan*camera.aspect))*1.13*h/stage.clientHeight;
        camera.near=Math.max(.01,distance/100);camera.far=10*distance;camera.updateProjectionMatrix();schedule();
    }
    function leave(){target.set(0,0,0);schedule();}
    function move(e){
        if(reduced.matches)return;
        const rect=stage.getBoundingClientRect(),x=(e.clientX-rect.left)/rect.width*2-1,y=(e.clientY-rect.top)/rect.height*2-1;
        if(Math.abs(x)>1 || Math.abs(y)>1){leave();return;}
        target.set(Math.abs(x)<.04?0:x,Math.abs(y)<.04?0:y,1);schedule();
    }
    function setLoading(value){loading=Boolean(value);start=performance.now();schedule();}
    const observer=new ResizeObserver(resize);observer.observe(stage);
    dialog.addEventListener('pointermove',move);dialog.addEventListener('pointerleave',leave);
    document.addEventListener('visibilitychange',schedule);reduced.addEventListener('change',leave);
    function dispose(){
        if(closed)return;closed=true;controller.abort();cancelAnimationFrame(frame);observer.disconnect();
        dialog.removeEventListener('pointermove',move);dialog.removeEventListener('pointerleave',leave);
        document.removeEventListener('visibilitychange',schedule);reduced.removeEventListener('change',leave);
        geometry?.dispose();material?.dispose();renderer?.dispose();renderer?.forceContextLoss();
    }
    async function load(){
        const response=await fetch(modelUrl,{signal:controller.signal});if(!response.ok)throw Error('角色模型未加载');
        const parsed=await new GLTFLoader().parseAsync(await response.arrayBuffer(),'');
        const mesh=parsed.scene.getObjectByProperty('isMesh',true);geometry=mesh.geometry;mesh.material.dispose();
        if(closed){geometry.dispose();return;}
        geometry.center();geometry.rotateY(-Math.PI/2);geometry.computeBoundingBox();
        geometry.boundingBox.getSize(size);uniforms.boundsY.value.set(geometry.boundingBox.min.y,geometry.boundingBox.max.y);
        material=new THREE.ShaderMaterial({uniforms,vertexShader,fragmentShader,toneMapped:false,extensions:{derivatives:true}});
        scene.add(new THREE.Mesh(geometry,material));renderer=new THREE.WebGLRenderer({canvas,alpha:true,antialias:true,premultipliedAlpha:false});
        renderer.setClearColor(0,0);resize();
    }
    load().catch(()=>{if(!closed){canvas.dataset.ready='unavailable';dispose();}});
    return {dispose,setLoading};
}
