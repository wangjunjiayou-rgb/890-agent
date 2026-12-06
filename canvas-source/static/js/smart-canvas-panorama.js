import * as THREE from '/static/vendor/js/three-0.160.0.module.js';

export async function openPanorama(url,host,repair,saveFrames,allowOrdinaryImage=false){
    if(host.querySelector('.panorama-dialog'))return;
    const image=new Image();
    image.src=url;
    await image.decode();
    const panoramaRatio=Math.abs(image.naturalWidth/image.naturalHeight-2)<=.03;
    if(!panoramaRatio && !allowOrdinaryImage)
        throw Error('这张结果与 2:1 全景比例不符，请核对生成规格。');
    if(!host.isConnected || host.querySelector('.panorama-dialog'))return;

    const root=document.createElement('section');
    host.style.setProperty('--panorama-width',Math.round(host.clientHeight*16/9)+'px');
    root.className='panorama-dialog';root.setAttribute('role','dialog');root.setAttribute('aria-label','全景预览');
    const bar=document.createElement('div');bar.className='image-result-tools panorama-tools';
    bar.setAttribute('role','toolbar');bar.setAttribute('aria-label','全景工具');
    const stage=document.createElement('div');stage.className='panorama-stage';
    const status=document.createElement('small');status.className='panorama-status';status.setAttribute('role','status');
    const overlay=document.createElement('dialog');overlay.className='panorama-overlay';overlay.setAttribute('aria-label','全景预览');
    const heading=document.createElement('header'),headingText=document.createElement('strong');
    headingText.textContent='720°全景图';heading.append(headingText);
    const fullTools=document.createElement('div');fullTools.className='panorama-full-tools';
    fullTools.setAttribute('role','toolbar');fullTools.setAttribute('aria-label','全屏预览工具');
    const help=document.createElement('div');help.className='panorama-help';help.hidden=true;
    const orientation=document.createElement('div');orientation.className='panorama-orientation';
    const readout=document.createElement('small');readout.className='panorama-readout';
    const axis=document.createElementNS('http://www.w3.org/2000/svg','svg');axis.classList.add('panorama-axis');
    axis.setAttribute('viewBox','0 0 90 90');axis.setAttribute('role','img');axis.setAttribute('aria-label','XYZ 空间方向');
    const axes=['X','Y','Z'].map((label,i)=>{
        const group=document.createElementNS(axis.namespaceURI,'g'),line=document.createElementNS(axis.namespaceURI,'line');
        const text=document.createElementNS(axis.namespaceURI,'text');
        line.setAttribute('x1','45');line.setAttribute('y1','45');text.textContent=label;
        group.style.color=['#f57679','#86cf85','#77a7f0'][i];group.append(line,text);axis.append(group);
        return {group,line,text};
    });
    const controller=new AbortController();
    let renderer;
    try{renderer=new THREE.WebGLRenderer({antialias:true});}
    catch{throw Error('全景预览需要 WebGL。请启用浏览器硬件加速后再试。');}
    const texture=new THREE.Texture(image);
    texture.colorSpace=THREE.SRGBColorSpace;texture.wrapS=THREE.RepeatWrapping;texture.needsUpdate=true;
    const sphere=new THREE.SphereGeometry(1,72,48);sphere.scale(-1,1,1);
    const material=new THREE.MeshBasicMaterial({map:texture}),scene=new THREE.Scene();
    scene.add(new THREE.Mesh(sphere,material));
    const baseFov=60,camera=new THREE.PerspectiveCamera(baseFov,1,.01,4),canvas=renderer.domElement;
    canvas.tabIndex=0;canvas.setAttribute('aria-label','全景视角');
    stage.append(canvas);
    const badge=host.querySelector('.image-result-badge');
    if(badge)stage.append(badge.cloneNode(true));
    let yaw=180,pitch=0,drag=null,busy=false,captureController=null;
    const cameraKeys=new Set();
    let cameraFrame=null,lastFrameTime=0;
    let dragYaw=0,dragPitch=0;
    function angle(camera,azimuth,elevation){
        const h=THREE.MathUtils.degToRad(azimuth),v=THREE.MathUtils.degToRad(elevation);
        camera.lookAt(Math.cos(v)*Math.cos(h),Math.sin(v),Math.cos(v)*Math.sin(h));camera.updateProjectionMatrix();
    }
    function draw(){
        pitch=Math.max(-89.9,Math.min(89.9,pitch));
        angle(camera,yaw,pitch);renderer.render(scene,camera);
        const view=camera.quaternion.clone().invert();
        for(let i=0;i<3;i++){
            const v=new THREE.Vector3().setComponent(i,1).applyQuaternion(view),item=axes[i];
            item.line.setAttribute('x2',45+v.x*27);item.line.setAttribute('y2',45-v.y*27);
            item.text.setAttribute('x',45+v.x*35);item.text.setAttribute('y',45-v.y*35);
            item.group.style.opacity=v.z<-.7?'.6':'1';
        }
        readout.textContent='横 '+Math.round(((270-yaw)%360+360)%360)+'° · 纵 '+Math.round(-pitch)+'°\n视野 '+Math.round(camera.fov)+'° ×'+(baseFov/camera.fov).toFixed(2);
    }
    const resize=new ResizeObserver(()=>{
        const w=stage.clientWidth,h=stage.clientHeight;
        if(!w || !h)return;
        renderer.setSize(w,h,false);camera.aspect=w/h;draw();
    });
    const detached=new MutationObserver(()=>{if(!host.isConnected)close();});
    function stopCamera(clearDamping=true){
        cameraKeys.clear();
        if(clearDamping){dragYaw=0;dragPitch=0;}
        if(cameraFrame!==null)cancelAnimationFrame(cameraFrame);
        cameraFrame=null;
    }
    function close(){
        if(controller.signal.aborted)return;
        stopCamera();controller.abort();resize.disconnect();detached.disconnect();
        sphere.dispose();material.dispose();texture.dispose();renderer.dispose();renderer.forceContextLoss();
        overlay.remove();root.remove();host.style.removeProperty('--panorama-width');
    }
    function expand(){
        if(overlay.open || busy)return;
        document.body.append(overlay);overlay.append(heading,stage,fullTools,orientation,help,status);
        root.removeAttribute('role');overlay.showModal();reset();canvas.focus({preventScroll:true});
    }
    function collapse(){
        if(!overlay.open)return;
        captureController?.abort();
        help.hidden=true;shortcutButton.setAttribute('aria-expanded','false');
        root.append(stage,orientation,status);overlay.close();overlay.remove();root.setAttribute('role','dialog');reset();
        canvas.focus({preventScroll:true});
    }
    function control(label,glyph,action,iconOnly=false,container=bar){
        const button=document.createElement('button');button.type='button';button.title=label;
        button.setAttribute('aria-label',label);
        const icon=document.createElement('i');icon.dataset.lucide=glyph;button.append(icon);
        if(!iconOnly)button.append(document.createTextNode(label));
        button.onclick=async()=>{
            try{await action(button);}
            catch(error){if(!controller.signal.aborted)status.textContent=error.message || '操作失败，请重试';}
        };
        container.append(button);return button;
    }
    async function capture(count){
        if(busy)return;
        busy=true;bar.setAttribute('aria-busy','true');fullTools.setAttribute('aria-busy','true');
        captureController=new AbortController();
        const signal=AbortSignal.any([controller.signal,captureController.signal]);
        const current=count===1,cols=count===4?2:4;
        const {width,height}=canvas;
        const target=new THREE.WebGLRenderTarget(width,height,{colorSpace:THREE.SRGBColorSpace});
        const shot=camera.clone();
        if(!current)shot.fov=THREE.MathUtils.clamp(shot.fov,28,95);
        const encoder=document.createElement('canvas');encoder.width=width;encoder.height=height;
        const ctx=encoder.getContext('2d'),pixels=new Uint8Array(width*height*4),raster=ctx.createImageData(width,height);
        const frames=[];
        try{
            for(let i=0;i<count;i++){
                if(signal.aborted)return;
                const degrees=i*360/count;
                angle(shot,current?yaw:180-degrees,current?pitch:0);
                renderer.setRenderTarget(target);
                try{
                    renderer.render(scene,shot);
                    renderer.readRenderTargetPixels(target,0,0,width,height,pixels);
                }finally{renderer.setRenderTarget(null);}
                const stride=width*4;
                for(let y=0;y<height;y++)raster.data.set(pixels.subarray((height-y-1)*stride,(height-y)*stride),y*stride);
                ctx.putImageData(raster,0,0);
                const blob=await new Promise(resolve=>encoder.toBlob(resolve,'image/png'));
                if(!blob)throw Error('无法保存当前全景视角');
                const direction=count===4?['前方','左侧','后方','右侧'][i]:'逆时针'+degrees+'°';
                frames.push({blob,title:current?'全景截图':'全景截图-'+direction,width,height,col:i%cols,row:Math.floor(i/cols)});
            }
            if(signal.aborted)return;
            await saveFrames(frames,signal);if(!signal.aborted)close();
        }finally{
            target.dispose();busy=false;captureController=null;bar.removeAttribute('aria-busy');fullTools.removeAttribute('aria-busy');
            if(!controller.signal.aborted)draw();
        }
    }
    control('退出全景预览','log-out',close,true);
    control('当前视角截图','camera',()=>capture(1),true);
    control('4大视角截图','grid-2x2',()=>capture(4),true);
    control('12大视角截图','grid-3x3',()=>capture(12),true);
    const reset=(keepDamping=false)=>{
        stopCamera(!keepDamping);drag=null;yaw=180;pitch=0;camera.fov=baseFov;
        if(keepDamping && (dragYaw || dragPitch)){applyDrag();scheduleCamera();}
        draw();
    };
    const guides=()=>{const show=stage.classList.toggle('panorama-grid');for(const b of [guide,fullGuide])b.setAttribute('aria-pressed',String(show));};
    control('重置视角','rotate-ccw',()=>reset(true),true);
    const guide=control('构图参考线','grid-3x3',guides,true);
    control('全屏预览','maximize-2',expand,true);
    const seam=control('局部重绘接缝','wand-sparkles',async b=>{
        if(busy)return;b.disabled=true;
        try{await repair();close();}finally{b.disabled=false;}
    },true);
    if(!panoramaRatio){seam.disabled=true;seam.title='接缝修复需要 2:1 全景图';}
    control('关闭','x',collapse,true,heading);
    const shortcutButton=control('快捷键','keyboard',b=>{help.hidden=!help.hidden;b.setAttribute('aria-expanded',String(!help.hidden));},true,fullTools);
    shortcutButton.setAttribute('aria-expanded','false');
    const helpTop=document.createElement('div'),helpTitle=document.createElement('strong');
    helpTitle.textContent='快捷键';helpTop.append(helpTitle);
    control('关闭快捷键','x',()=>{help.hidden=true;shortcutButton.setAttribute('aria-expanded','false');shortcutButton.focus();},true,helpTop);
    help.append(helpTop);
    for(const [key,label] of [['Q','镜头推进'],['E','镜头拉远'],['W','镜头上摇'],['A','镜头左摇'],['S','镜头下摇'],['D','镜头右摇']]){
        const row=document.createElement('div'),kbd=document.createElement('kbd');kbd.textContent=key;row.append(label,kbd);help.append(row);
    }
    control('截屏','camera',()=>capture(1),true,fullTools);
    control('4张','grid-2x2',()=>capture(4),true,fullTools);
    control('12张','grid-3x3',()=>capture(12),true,fullTools);
    control('重置','rotate-ccw',()=>reset(true),true,fullTools);
    const fullGuide=control('参考线','grid-3x3',guides,true,fullTools);
    for(const b of [guide,fullGuide])b.setAttribute('aria-pressed','false');
    overlay.addEventListener('cancel',e=>{e.preventDefault();collapse();});
    orientation.append(axis,readout);
    overlay.append(heading,fullTools,help);root.append(bar,stage,orientation,status,overlay);host.append(root);window.lucide?.createIcons();
    renderer.setPixelRatio(Math.min(devicePixelRatio,2));resize.observe(stage);
    detached.observe(host.parentElement,{childList:true});
    for(const event of ['pointerdown','pointerup','click','dblclick','wheel','keydown'])root.addEventListener(event,e=>e.stopPropagation());
    canvas.focus({preventScroll:true});
    canvas.onpointerdown=e=>{
        if(e.button || drag)return;
        canvas.setPointerCapture(e.pointerId);drag={id:e.pointerId,x:e.clientX,y:e.clientY};
    };
    canvas.onpointermove=e=>{
        if(drag?.id!==e.pointerId)return;
        const scale=126/Math.max(canvas.clientHeight,1);
        dragYaw+=(drag.x-e.clientX)*scale;dragPitch+=(e.clientY-drag.y)*scale;
        drag.x=e.clientX;drag.y=e.clientY;
        applyDrag();draw();scheduleCamera();
    };
    canvas.onlostpointercapture=()=>{drag=null;};
    canvas.addEventListener('wheel',e=>{
        e.preventDefault();e.stopPropagation();
        const delta=Math.abs(e.deltaY)>=Math.abs(e.deltaX)?e.deltaY:e.deltaX;
        let scale=(e.ctrlKey || e.metaKey) ? 0.36 : 0.045;
        if(e.deltaMode===WheelEvent.DOM_DELTA_LINE)scale=16*0.12;
        else if(e.deltaMode===WheelEvent.DOM_DELTA_PAGE)scale=800*0.12;
        camera.fov=THREE.MathUtils.clamp(camera.fov+delta*scale,28,95);draw();
    },{passive:false});
    function applyDrag(){
        const dx=dragYaw*.08,dy=dragPitch*.08;
        yaw+=dx;pitch+=dy;
        dragYaw*=.92;dragPitch*=.92;
        return dx*dx+dy*dy>THREE.MathUtils.radToDeg(.001)**2;
    }
    function scheduleCamera(){
        if(cameraFrame!==null)return;
        lastFrameTime=performance.now();cameraFrame=requestAnimationFrame(advanceCamera);
    }
    function advanceCamera(time){
        cameraFrame=null;
        const seconds=THREE.MathUtils.clamp((time-lastFrameTime)/1000,0,.05);
        lastFrameTime=time;
        yaw+=126*seconds*(cameraKeys.has('KeyA')-cameraKeys.has('KeyD'));
        if(cameraKeys.size){
            const pitchLimit=90-THREE.MathUtils.radToDeg(.02);
            pitch=THREE.MathUtils.clamp(pitch+99*seconds*(cameraKeys.has('KeyS')-cameraKeys.has('KeyW')),-pitchLimit,pitchLimit);
        }
        camera.fov=THREE.MathUtils.clamp(camera.fov+34*seconds*(cameraKeys.has('KeyE')-cameraKeys.has('KeyQ')),28,95);
        const rotating=applyDrag();draw();
        if(cameraKeys.size || rotating)cameraFrame=requestAnimationFrame(advanceCamera);
    }
    const cameraCodes=new Set(['KeyW','KeyA','KeyS','KeyD','KeyQ','KeyE']);
    const keyOptions={capture:true,signal:controller.signal};
    window.addEventListener('keydown',e=>{
        if(!overlay.open || e.target.closest?.('input,textarea,[contenteditable=true]'))return;
        if(e.code==='Escape'){
            e.preventDefault();e.stopPropagation();
            if(!help.hidden){help.hidden=true;shortcutButton.setAttribute('aria-expanded','false');shortcutButton.focus();}
            else collapse();
        }else if(!busy && cameraCodes.has(e.code)){
            e.preventDefault();e.stopPropagation();cameraKeys.add(e.code);
            scheduleCamera();
        }
    },keyOptions);
    window.addEventListener('keyup',e=>{
        if(!overlay.open || !cameraCodes.has(e.code))return;
        e.preventDefault();e.stopPropagation();cameraKeys.delete(e.code);
    },keyOptions);
    window.addEventListener('blur',()=>stopCamera(),{signal:controller.signal});
}
