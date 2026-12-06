import * as THREE from '/static/vendor/js/three-0.160.0.module.js';
import {GLTFLoader} from '/static/vendor/js/three-gltf-loader-0.160.0.js';
import {gaussianScene,prepareProp,propFileTypes} from './smart-canvas-model-import.js';

export const propShapes={box:'立方体',sphere:'球体',cylinder:'圆柱体',torus:'环状体',cone:'圆锥',pyramid:'棱锥',empty:'空对象'};

export function shapeObject(shape){
    const geometry={
        box:()=>new THREE.BoxGeometry(.8,.8,.8).translate(0,.4,0),legacyBox:()=>new THREE.BoxGeometry(1,.8,.8),
        sphere:()=>new THREE.SphereGeometry(.45,32,18).translate(0,.45,0),
        cylinder:()=>new THREE.CylinderGeometry(.42,.42,.9,32).translate(0,.45,0),
        torus:()=>new THREE.TorusGeometry(.34,.12,20,48).translate(0,.46,0),
        cone:()=>new THREE.ConeGeometry(.45,.9,32).translate(0,.45,0),pyramid:()=>new THREE.ConeGeometry(.48,.9,4).rotateY(Math.PI/4).translate(0,.45,0)
    }[shape];
    return geometry?new THREE.Mesh(geometry(),new THREE.MeshStandardMaterial({color:0xd7e7ff})):new THREE.Group();
}

const modelsPath='/api/canvas-director-models';

export function propFields(host,item,draw,changed){
    for(const [section,keys] of [['位置',['x','y','z']],['旋转',['rotationX','rotation','rotationZ']],['缩放',['scaleX','scaleY','scaleZ']]]){
        if(item.shape==='empty' && section!=='位置')continue;
        const label=document.createElement('div'),axes=document.createElement('div');label.textContent=section;axes.className='director-prop-axes';host.append(label,axes);
        keys.forEach((key,index)=>{
            const input=document.createElement('input'),axis='XYZ'[index],factor=section==='缩放';
            input.type='number';input.step=section==='旋转'?'1':'.01';if(factor)input.min='.01';
            input.value=factor?item.scaleAxes?.[index] ?? 1:item[key] ?? 0;input.dataset.axis=key;input.setAttribute('aria-label',section+' '+axis);
            input.onchange=()=>{
                if(input.value==='' || !input.validity.valid)return;
                if(factor){item.scaleAxes??=[1,1,1];item.scaleAxes[index]=Number(input.value);}else item[key]=Number(input.value);
                draw();changed();
            };axes.append(input);
        });
    }
    if(item.shape==='empty')return;
    const label=document.createElement('label'),scale=document.createElement('input');label.textContent='统一缩放';scale.type='range';
    Object.assign(scale,item.modelUrl && !item.shape?{min:'.1',max:'10',step:'.05'}:{min:'.05',max:'5',step:'.01'});
    scale.value=item.scale ?? 1;label.append(scale);host.append(label);
    scale.oninput=()=>{item.scale=Number(scale.value);draw();changed();};
}

export function disposeProp(object){
    const disposed=new Set();
    const clouds=[];
    object.traverse(part=>{if(part.userData.disposeCloud)clouds.push(part);});
    for(const cloud of clouds){cloud.removeFromParent();cloud.userData.disposeCloud();}
    function release(item){if(item && !disposed.has(item)){disposed.add(item);item.dispose?.();}}
    object.traverse(part=>{
        release(part.geometry);release(part.skeleton);
        for(const material of [].concat(part.material || [])){
            for(const value of Object.values(material))if(value?.isTexture && !disposed.has(value)){
                value.source?.data?.close?.();release(value);
            }
            release(material);
        }
    });
}

async function parseModel(bytes,format,renderer,camera,prepareActor){
    const manager=new THREE.LoadingManager().setURLModifier(url=>{
        if(!url.startsWith('blob:') && !url.startsWith('data:'))throw Error('请选择包含全部贴图与缓冲区的 GLB');
        return url;
    });
    const cloud=format==='ksplat';
    if(cloud && prepareActor)throw Error('请选择人物网格模型');
    const {scene,bounds:cloudBounds}=cloud?await gaussianScene(bytes,renderer,camera):await new GLTFLoader(manager).parseAsync(bytes,'');
    if(prepareActor){
        try{return prepareActor(scene);}catch(error){disposeProp(scene);throw error;}
    }
    const bounds=cloudBounds || new THREE.Box3().setFromObject(scene),size=bounds.getSize(new THREE.Vector3());
    const span=Math.max(size.x,size.y,size.z);
    if(!Number.isFinite(span) || (!cloud && span<=0)){disposeProp(scene);throw Error('模型中没有可展示的几何体');}
    const center=bounds.getCenter(new THREE.Vector3()),wrapper=new THREE.Group();wrapper.add(scene);
    wrapper.scale.setScalar(span>0?1.5/span:1);wrapper.position.set(-center.x,-bounds.min.y,-center.z).multiplyScalar(wrapper.scale.x);
    const root=new THREE.Group();root.add(wrapper);return root;
}

export function objectMenu(tree,dialog,actions){
    const menu=document.createElement('div');menu.className='director-object-menu';menu.setAttribute('role','menu');menu.hidden=true;dialog.append(menu);
    function hide(){menu.hidden=true;}
    function focusSelection(){tree.querySelector('[data-object-id][aria-pressed=true]')?.focus({preventScroll:true});}
    tree.addEventListener('contextmenu',event=>{
        const row=event.target.closest('[data-object-id]');if(!row)return;
        event.preventDefault();event.stopPropagation();const entries=actions(row.dataset.objectId);hide();
        if(!entries.length)return;
        menu.replaceChildren();
        for(const [name,run,disabled] of entries){
            const button=document.createElement('button');button.textContent=name;button.disabled=Boolean(disabled);button.setAttribute('role','menuitem');
            button.onclick=()=>{hide();run();focusSelection();};menu.append(button);
        }
        menu.hidden=false;menu.style.left=Math.max(4,Math.min(event.clientX,innerWidth-menu.offsetWidth-4))+'px';
        menu.style.top=Math.max(4,Math.min(event.clientY,innerHeight-menu.offsetHeight-4))+'px';
        menu.querySelector('button:not(:disabled)')?.focus({preventScroll:true});
    });
    dialog.addEventListener('pointerdown',event=>{if(!menu.contains(event.target))hide();},true);
    dialog.addEventListener('keydown',event=>{
        if(menu.hidden || event.key!=='Escape')return;event.preventDefault();event.stopPropagation();hide();focusSelection();
    },true);
    dialog.addEventListener('cancel',event=>{if(!menu.hidden){event.preventDefault();hide();}});
}

export async function loadModel(url,renderer,camera,prepareActor){
    if(!/^\/api\/canvas-director-models\/[a-f0-9]{64}\/content$/.test(url))throw Error('无效的道具地址');
    const response=await fetch(url);if(!response.ok)throw Error('读取道具失败');
    return parseModel(await response.arrayBuffer(),response.headers.get('X-Model-Format'),renderer,camera,prepareActor);
}

export function modelPicker(tools,renderer,camera,onAdd,onActor,prepareActor){
    const section=document.createElement('details'),summary=document.createElement('summary'),list=document.createElement('div');
    const upload=document.createElement('button'),input=document.createElement('input'),status=document.createElement('small');
    summary.textContent='我的道具';section.append(summary,list);tools.append(upload,input,section,status);
    input.type='file';input.multiple=true;input.accept=propFileTypes+',.bin,.mtl,.jpg,.jpeg,.png,.webp';input.hidden=true;upload.textContent='本地上传';upload.title='导入模型或高斯点云，可同时选择材质和贴图';
    status.setAttribute('role','status');upload.onclick=()=>input.click();
    async function refresh(){
        list.replaceChildren();const response=await fetch(modelsPath);
        if(!response.ok)throw Error('读取我的道具失败');
        for(const asset of (await response.json()).models){
            const b=document.createElement('button');b.textContent=asset.name;b.onclick=async()=>{
                b.disabled=true;status.textContent='正在载入道具…';
                try{const object=await loadModel(asset.url,renderer,camera);onAdd(asset,object);status.textContent='';section.open=false;}
                catch(error){status.textContent=error.message;}finally{b.disabled=false;}
            };list.append(b);
        }
        if(!list.children.length)list.textContent='暂无道具';
    }
    section.ontoggle=()=>{if(section.open)refresh().catch(error=>{status.textContent=error.message;});};
    const actorInput=document.createElement('input');
    actorInput.type='file';actorInput.hidden=true;actorInput.multiple=true;actorInput.accept='.glb,.gltf,.obj,.fbx,.stl,.dae,.bin,.mtl,.jpg,.jpeg,.png,.webp';tools.append(actorInput);
    async function uploadFiles(picker,isActor){
        const files=Array.from(picker.files);picker.value='';if(!files.length || upload.disabled)return;
        upload.disabled=true;status.textContent=isActor?'正在导入角色…':'正在导入道具…';let object;
        try{
            const source=isActor && files.find(f=>/\.(glb|gltf|obj|fbx|stl|dae)$/i.test(f.name));
            if(isActor && !source)throw Error('请选择 GLB、GLTF、OBJ、FBX、STL 或 DAE 人物模型');
            const file=await prepareProp(files),cloud=file.name.toLowerCase().endsWith('.ksplat');
            if(!cloud)object=await parseModel(await file.arrayBuffer(),'glb',renderer,camera,isActor?prepareActor:null);
            const body=new FormData();body.append('file',file);
            const response=await fetch(modelsPath,{method:'POST',body});
            if(!response.ok)throw Error((await response.json()).detail || '道具导入失败');
            const asset=await response.json();
            if(cloud)object=await loadModel(asset.url,renderer,camera);
            if(isActor)onActor(asset,object,source.name);else onAdd(asset,object);
            object=null;status.textContent='';if(section.open)await refresh();
        }catch(error){if(object)disposeProp(object);status.textContent=error.message;}finally{upload.disabled=false;}
    }
    input.onchange=()=>uploadFiles(input,false);
    actorInput.onchange=()=>uploadFiles(actorInput,true);
    return ()=>{if(!upload.disabled)actorInput.click();};
}

export function crowdPicker(parent,onAdd){
    const button=document.createElement('button');button.textContent='群众 (3x3)';parent.append(button);
    button.onclick=()=>{
        const dialog=document.createElement('dialog');dialog.className='director-crowd-dialog';
        const form=document.createElement('form'),title=document.createElement('h3');title.textContent='添加群众阵列';form.append(title);
        const values=[];
        for(const [label,min,max,step,value] of [['行数',1,10,1,3],['列数',1,10,1,3],['间距',.1,10,.1,1.2]]){
            const wrap=document.createElement('label'),input=document.createElement('input');wrap.textContent=label;
            input.type='number';Object.assign(input,{min,max,step,value,required:true});wrap.append(input);form.append(wrap);values.push(input);
        }
        const cancel=document.createElement('button'),add=document.createElement('button');cancel.textContent='取消';cancel.type='button';
        cancel.onclick=()=>dialog.close();add.textContent='添加';form.append(cancel,add);dialog.append(form);parent.closest('dialog').append(dialog);
        form.onsubmit=e=>{e.preventDefault();dialog.close();onAdd(...values.map(input=>Number(input.value)));};
        dialog.addEventListener('close',()=>dialog.remove(),{once:true});dialog.showModal();
    };
}
