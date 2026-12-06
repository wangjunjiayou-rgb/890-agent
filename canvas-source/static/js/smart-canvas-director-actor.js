import * as THREE from '/static/vendor/js/three-0.160.0.module.js';
import {GLTFLoader} from '/static/vendor/js/three-gltf-loader-0.160.0.js';

export const bodyTypes = {
    mannequin: ['标准男性', 1.03], female: ['标准女性', .94], muscular: ['健硕', 1.14], slim: ['纤细', .97],
    teen: ['少年', .86], child: ['儿童', .63], broad: ['宽厚', 1], chibi: ['二头身', .46],
};

// The shared controls describe the procedural mannequin's Euler components.
// The bundled GLBs use their negated components in the authored bone's bind space.
const flex = ['bend','屈伸',0,150,[-1,0,0],'elbow'];
const knee = ['bend','屈伸',0,150,[1,0,0],'knee'];
const trunk = (bend,turn,tilt) => [
    ['bend','前倾',-bend,bend,[1,0,0]], ['turn','旋转',-turn,turn,[0,1,0]], ['tilt','侧倾',-tilt,tilt,[0,0,1]]
];
export const poseJoints = [
    ['body','身体','Root',trunk(90,90,45)], ['torso','躯干','Spine01',trunk(45,45,30)],
    ['head','头部','Head',[
        ['nod','点头',-60,60,[1,0,0]], ['turn','转向',-90,90,[0,1,0],'headTurn'], ['tilt','侧倾',-30,30,[0,0,1]]
    ]],
];
for (const [id,prefix,name,side] of [['l','L','左',1],['r','R','右',-1]]) {
    poseJoints.push(
        [id+'_arm',name+'臂',prefix+'_Upperarm',[
            ['raise','抬起',-90,180,[-1,0,0]], ['straddle','外展',-10,90,[0,0,-side],'pose'], ['turn','旋转',-90,90,[0,side,0]]
        ]],
        [id+'_elbow',name+'肘',prefix+'_Forearm',[flex]],
        [id+'_leg',name+'腿',prefix+'_Thigh',[
            ['raise','抬起',-90,90,[-1,0,0]], ['straddle','外展',-30,60,[0,0,-side]], ['turn','旋转',-45,45,[0,side,0]]
        ]],
        [id+'_knee',name+'膝',prefix+'_Calf',[knee]]
    );
}

export function standingJointAngles(){
    const angles=Object.fromEntries(poseJoints.map(([id,,,controls])=>[id,Object.fromEntries(controls.map(([key])=>[key,0]))]));
    angles.torso.bend=2;angles.head.nod=-10;
    for(const side of ['l','r']){
        Object.assign(angles[side+'_arm'],{raise:-5,straddle:7});
        angles[side+'_elbow'].bend=15;
    }
    return angles;
}

export function disposeActor(model) {
    model.traverse(part => {
        if (part.isSprite) { part.material.map?.dispose(); part.material.dispose(); }
        if (!part.isMesh) return;
        part.skeleton?.dispose();
        part.material.dispose();
    });
}

function actorLabel(name, headY) {
    const canvas = document.createElement('canvas'), context = canvas.getContext('2d');
    const font = 'bold 18px "PingFang SC","Microsoft YaHei",sans-serif';
    context.font = font;
    canvas.width = Math.ceil(context.measureText(name).width + 14.4);
    canvas.height = 27;
    context.fillStyle = 'rgba(0,0,0,.55)';
    context.beginPath(); context.roundRect(0,0,canvas.width,canvas.height,5.4); context.fill();
    context.font = font; context.fillStyle = '#fff'; context.textAlign = 'center'; context.textBaseline = 'middle';
    context.fillText(name,canvas.width/2,canvas.height/2);
    const label = new THREE.Sprite(new THREE.SpriteMaterial({map:new THREE.CanvasTexture(canvas),transparent:true,depthTest:false}));
    label.scale.set(canvas.width/canvas.height*.18,.18,1);
    label.position.y = headY + .14; label.name = name;
    return label;
}

export function actorLibrary() {
    const templates = new Map();
    async function load(bodyType) {
        if (!templates.has(bodyType)) {
            const promise = new GLTFLoader().loadAsync('/static/assets/smart-canvas/director/' + bodyType + '.glb')
                .then(gltf => gltf.scene).catch(error => { templates.delete(bodyType); throw error; });
            templates.set(bodyType, promise);
        }
        const template = await templates.get(bodyType), model = template.clone(true);
        const originals = [], copies = [];
        template.traverse(part => originals.push(part)); model.traverse(part => copies.push(part));
        const cloned = new Map(originals.map((part,i) => [part,copies[i]]));
        for (const part of originals) if (part.isMesh) {
            const copy = cloned.get(part);
            copy.material = part.material.clone();
            if (part.isSkinnedMesh) {
                const skeleton = part.skeleton.clone();
                skeleton.bones = part.skeleton.bones.map(bone => cloned.get(bone));
                copy.bind(skeleton,part.bindMatrix);
            }
        }
        return prepareActor(model, bodyType);
    }
    function close() {
        for (const promise of templates.values()) promise.then(template => template.traverse(part => {
            if (!part.isMesh) return;
            part.geometry.dispose(); part.skeleton?.dispose(); part.material.map?.source.data?.close?.();
            part.material.map?.dispose(); part.material.dispose();
        })).catch(()=>{});
        templates.clear();
    }
    return {load, close};
}

// Ordinary imported characters use the director's humanoid aliases, when present in their skin.
const importedBoneNames = {
    body:['hips','pelvis','hip','root'],torso:['upperchest','chest','spine2','spine1','spine'],head:['head']
};
for (const [side,short] of [['left','l'],['right','r']]) {
    const aliases=(...parts)=>parts.flatMap(part=>[side+part,short+part,part+short]);
    importedBoneNames[short+'_arm']=aliases('upperarm','arm');
    importedBoneNames[short+'_elbow']=aliases('forearm','lowerarm');
    importedBoneNames[short+'_leg']=aliases('upleg','upperleg','thigh');
    importedBoneNames[short+'_knee']=aliases('leg','lowerleg','calf');
}

export function prepareUploadedActor(model) {
    return prepareActor(model,'mannequin',true);
}

function prepareActor(model, bodyType, uploaded=false) {
    model.rotation.y = -Math.PI / 2;
    model.updateMatrixWorld(true);
    const height = uploaded ? 1.75 : 1.75 * bodyTypes[bodyType][1];
    const skin = uploaded ? null : model.getObjectByProperty('isSkinnedMesh', true);
    if(skin)skin.geometry.computeBoundingBox();
    const bounds = skin ? skin.geometry.boundingBox.clone().applyMatrix4(skin.matrixWorld) : new THREE.Box3().setFromObject(model);
    const size=bounds.getSize(new THREE.Vector3()),span=size.y || Math.max(size.x,size.z);
    if(!Number.isFinite(span) || span<=0)throw Error('模型中没有可展示的几何体');
    model.scale.multiplyScalar(height / span);
    model.updateMatrixWorld(true);
    if(skin)bounds.copy(skin.geometry.boundingBox).applyMatrix4(skin.matrixWorld);else bounds.setFromObject(model);
    const center = bounds.getCenter(new THREE.Vector3());
    model.position.set(-center.x, -bounds.min.y, -center.z);
    model.updateMatrixWorld(true);

    const materials = new Set();
    const restRotations = new Map();
    const bones=[];
    if(uploaded){
        const bound=new Set();
        model.traverse(part=>part.skeleton?.bones.forEach(b=>{
            for(let joint=b;joint && !bound.has(joint);joint=joint.parent)bound.add(joint);
        }));
        model.traverse(part=>{
            if(!bound.has(part))return;
            const sourceName=part.userData.colladaJointName;
            const name=typeof sourceName==='string'?sourceName:part.isBone?part.name:'';
            if(name)bones.push([part,name.toLowerCase().replace(/[^a-z0-9]/g,'')]);
        });
    }
    function bindJoint([id,,name,controls],procedural){
        let boneName=name;
        if(procedural){
            if(id==='body')boneName='Hip';
            else if(id==='head')boneName='NeckTwist01';
            else if(name.startsWith('L_'))boneName='R_'+name.slice(2);
            else if(name.startsWith('R_'))boneName='L_'+name.slice(2);
        }
        const aliases=importedBoneNames[id];
        const match=uploaded && (bones.find(([,s])=>aliases.includes(s)) || bones.find(([,s])=>aliases.some(a=>s.includes(a))));
        const bone=uploaded?match?.[0]:model.getObjectByName(boneName);
        if(!bone)return null;
        if(!restRotations.has(bone))restRotations.set(bone,bone.quaternion.clone());
        const inverse=procedural && bone.getWorldQuaternion(new THREE.Quaternion()).invert();
        const axes = controls.map(([key,,,,direction,legacy])=>({
            key, legacy, axis: procedural?new THREE.Vector3(...direction).applyQuaternion(inverse):new THREE.Vector3(...direction).negate()
        }));
        // The form lists X/Y/Z (trunk and head) or X/Z/Y (limbs). Their anatomical
        // rotations compose in YXZ or ZXY respectively, independently of slider order.
        const rotationAxes = axes.length===3 ? [axes[1],axes[0],axes[2]] : axes;
        return {id,bone,axes:rotationAxes};
    }
    const glbJoints=poseJoints.map(j=>bindJoint(j,false)).filter(Boolean);
    const proceduralJoints=uploaded?[]:poseJoints.map(j=>bindJoint(j,true));
    const meshes = [];
    model.traverse(part => { if (part.isMesh) { materials.add(part.material); meshes.push(part); } });
    const delta = new THREE.Quaternion();
    const figure = new THREE.Group();
    if(uploaded)figure.userData.importedJoints=glbJoints.map(j=>j.id);
    figure.add(model);
    const bindY = model.position.y, groundTransform = new THREE.Matrix4(), inverse = new THREE.Matrix4(), projected = new THREE.Box3();
    let label, lastPose, groundOffset = 0;
    figure.userData.applyPose = (state, showLabels) => {
        const pose = JSON.stringify([state.useMannequin,state.jointAngles,state.pose,state.elbow,state.knee,state.headTurn]);
        const changed = pose !== lastPose;
        if (changed) {
            for(const [bone,rotation] of restRotations)bone.quaternion.copy(rotation);
            for (const {id,bone,axes} of state.useMannequin?proceduralJoints:glbJoints) {
                for (const {key,legacy,axis} of axes) {
                    const angle = Number(state.jointAngles?.[id]?.[key] ?? state[legacy] ?? 0);
                    if (Number.isFinite(angle) && angle) bone.quaternion.multiply(delta.setFromAxisAngle(axis, THREE.MathUtils.degToRad(angle)));
                }
            }
            lastPose = pose;
        }
        figure.updateWorldMatrix(true,false);
        if (!state.useMannequin && (changed || !groundTransform.equals(figure.matrixWorld))) {
            model.position.y = bindY;
            model.updateMatrixWorld(true);
            groundTransform.copy(figure.matrixWorld); inverse.copy(groundTransform).invert();
            let minimum = Infinity;
            for (const part of meshes) {
                if (part.isSkinnedMesh) {
                    if (changed) part.computeBoundingBox();
                    projected.copy(part.boundingBox);
                } else {
                    if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
                    projected.copy(part.geometry.boundingBox);
                }
                // Match the stage's world-aligned box even when the figure is tipped.
                projected.applyMatrix4(part.matrixWorld).applyMatrix4(inverse);
                minimum = Math.min(minimum,projected.min.y);
            }
            groundOffset = Math.abs(minimum) < .0005 * bodyTypes[bodyType][1] ? 0 : -minimum;
            model.position.y = bindY + groundOffset;
        } else if (changed && state.useMannequin) {
            model.position.y = bindY; groundOffset = 0;
        }
        if(!uploaded)for (const material of materials) material.color.set(state.color || '#4f8ef7');
        if (showLabels && state.name && label?.name !== state.name) {
            if (label) { figure.remove(label); label.material.map.dispose(); label.material.dispose(); }
            label = actorLabel(state.name,height);
            figure.add(label);
        }
        if (label) { label.position.y = height + .14 + groundOffset; label.visible = Boolean(showLabels && state.name); }
    };
    return figure;
}
