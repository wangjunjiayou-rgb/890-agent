// LibTV script-preset water preview, from its published WebGL shader.
const vertexShader = `
attribute vec2 position;
void main() { gl_Position = vec4(position, 0.0, 1.0); }
`;
const fragmentShader = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 resolution;
uniform float fusion;
uniform vec2 custom;
uniform vec2 primaryOffset;
uniform vec2 fusionOffset;
uniform vec4 tails[2];
uniform vec4 velocities;
uniform sampler2D primaryImage;
uniform sampler2D fusionImage;
uniform sampler2D nextPrimaryImage;
uniform sampler2D nextFusionImage;
uniform float imageMix;
uniform float time;
uniform vec4 visual;
uniform vec4 motion;
uniform vec4 extras;
uniform vec4 shapeLook;
uniform vec4 opticsLook;
uniform vec4 lightLook;
uniform vec4 glowLook;
uniform vec4 detailLook;
uniform vec4 profileLook;
uniform vec4 haloDetail;

vec3 centerA;
vec3 centerB;
vec2 radius;
vec2 axisA;
vec2 axisB;
vec2 stretch;
float effectScale;
float cohesion = 0.14;

float merge(float a, float b, float k) {
  float h = max(k - abs(a-b), 0.0) / k;
  return min(a,b) - h*h*k*0.25;
}

float droplet(vec3 p, vec3 center, vec4 tail, vec2 axis, float elongation, float r) {
  vec3 local = p-center;
  float along = dot(local.xy,axis);
  float squeeze = sqrt(elongation);
  local.xy = (local.xy-axis*along)*squeeze + axis*along/elongation;
  local.z *= squeeze;
  float body = (length(local)-r)/squeeze;
  // 逐渐缩小的滞后体积，运动时拉出不对称轮廓，停止时收进主体。
  float shoulder = length(p-vec3(tail.xy,center.z))-r*shapeLook.w;
  float tip = length(p-vec3(tail.zw,center.z))-r*detailLook.x;
  return merge(
    merge(body,shoulder,0.11*effectScale*detailLook.z),
    tip,
    0.15*effectScale*detailLook.z
  );
}

vec2 fields(vec3 p) {
  vec2 homeA = mix(vec2(0.0),vec2(-0.94,0.19),fusion);
  vec4 tailA = tails[0]/100.0 + vec4(homeA,homeA);
  float a = 10.0;
  if (radius.x > 0.001) a = droplet(p,centerA,tailA,axisA,stretch.x,radius.x);
  float b = 10.0;
  if (radius.y > 0.001) {
    vec2 homeB = vec2(0.94,-0.23)*fusion;
    vec4 tailB = tails[1]/100.0 + vec4(homeB,homeB);
    b = droplet(p,centerB,tailB,axisB,stretch.y,radius.y);
  }
  return vec2(a,b);
}

float surface(vec3 p) {
  vec2 d = fields(p);
  return merge(d.x,d.y,cohesion);
}

vec3 normalAt(vec3 p) {
  // 归一化坐标中的差分，避免 WebGL1 mediump 在大像素坐标上损失精度。
  const float e = 0.003;
  return normalize(vec3(
    surface(p+vec3(e,0.0,0.0))-surface(p-vec3(e,0.0,0.0)),
    surface(p+vec3(0.0,e,0.0))-surface(p-vec3(0.0,e,0.0)),
    surface(p+vec3(0.0,0.0,e))-surface(p-vec3(0.0,0.0,e))
  ));
}

vec3 photograph(sampler2D photo, vec3 p, vec3 center, float r, vec3 normal) {
  vec2 local = (p.xy-center.xy)/max(r,0.001);
  float radial = clamp(length(local),0.0,1.0);
  local *= mix(1.0, extras.y, radial);
  float lensAmt = clamp(visual.z,0.0,1.0);
  // 球面透镜：中心放大、边缘随球冠弯曲。旧实现把 lens 乘在 refract.xy 上，
  // 而默认 IOR=1 时 refract 几乎不偏折 → ray.xy≈0 → 封面发平。
  float sphere = sqrt(max(1.0 - radial*radial, 0.001));
  float dome = mix(1.0, 1.0/max(sphere,0.2), lensAmt*1.15);
  float zoom = mix(0.50, 0.36, lensAmt);
  vec2 lensed = local * zoom * dome;
  vec3 refracted = refract(vec3(0.0,0.0,-1.0),normal,opticsLook.x);
  // IOR≈1 时改用法线视差，Bend/Lens 才能做出玻璃体积感。
  float useRefract = smoothstep(0.0,0.08,abs(opticsLook.x-1.0));
  vec2 bend = mix(-normal.xy*(0.55+lensAmt*0.4), refracted.xy*(0.45+lensAmt), useRefract);
  bend *= opticsLook.y * (1.1+lensAmt*0.7);
  vec2 mapped = clamp(lensed + bend + 0.5, 0.005, 0.995);
  vec3 sharp = texture2D(photo,mapped).rgb;
  // 只在内缘采样翻转后的底图，并扩大采样半径形成柔软色带。
  vec2 edgeSource = extras.z > 0.5 ? vec2(mapped.x, 1.0-mapped.y) : mapped;
  float blurRadius = 0.008 + visual.w*0.45;
  vec2 tap = vec2(blurRadius);
  vec3 bleed = (
    texture2D(photo,edgeSource).rgb*0.36
    + texture2D(photo,clamp(edgeSource+tap,0.005,0.995)).rgb*0.16
    + texture2D(photo,clamp(edgeSource-tap,0.005,0.995)).rgb*0.16
    + texture2D(photo,clamp(edgeSource+vec2(tap.x,-tap.y),0.005,0.995)).rgb*0.16
    + texture2D(photo,clamp(edgeSource+vec2(-tap.x,tap.y),0.005,0.995)).rgb*0.16
  );
  float edgeBand = 0.035 + visual.w*1.65;
  float rimMix = smoothstep(1.0-edgeBand,0.985,radial)*clamp(visual.w*10.0,0.0,1.0);
  return mix(sharp, bleed, rimMix*0.86);
}

vec3 coverWash(sampler2D photo) {
  vec2 mid = vec2(0.5);
  vec2 tap = vec2(haloDetail.z);
  return (
    texture2D(photo,mid).rgb*0.36
    + texture2D(photo,clamp(mid+tap,0.005,0.995)).rgb*0.16
    + texture2D(photo,clamp(mid-tap,0.005,0.995)).rgb*0.16
    + texture2D(photo,clamp(mid+vec2(tap.x,-tap.y),0.005,0.995)).rgb*0.16
    + texture2D(photo,clamp(mid+vec2(-tap.x,tap.y),0.005,0.995)).rgb*0.16
  );
}

vec4 discTap(sampler2D photo, vec3 center, float r, vec2 p) {
  vec2 local = (p-center.xy)/max(r,0.001);
  float mask = 1.0-smoothstep(0.0,haloDetail.y,length(local));
  vec2 mapped = local*0.46*haloDetail.x+0.5;
  vec2 source = extras.z > 0.5 ? vec2(mapped.x,1.0-mapped.y) : mapped;
  vec3 rgb = texture2D(photo,clamp(source,0.005,0.995)).rgb;
  return vec4(rgb*mask, mask);
}

vec3 haloTint(sampler2D photo, vec3 center, float r, vec2 p) {
  float haloR = r*glowLook.y;
  vec2 outer = vec2(glowLook.z);
  vec2 inner = outer*0.62;
  vec4 acc =
    discTap(photo,center,haloR,p)*0.10
    + discTap(photo,center,haloR,p+vec2(inner.x,0.0))*0.08
    + discTap(photo,center,haloR,p-vec2(inner.x,0.0))*0.08
    + discTap(photo,center,haloR,p+vec2(0.0,inner.y))*0.08
    + discTap(photo,center,haloR,p-vec2(0.0,inner.y))*0.08
    + discTap(photo,center,haloR,p+inner)*0.075
    + discTap(photo,center,haloR,p-inner)*0.075
    + discTap(photo,center,haloR,p+vec2(inner.x,-inner.y))*0.075
    + discTap(photo,center,haloR,p+vec2(-inner.x,inner.y))*0.075
    + discTap(photo,center,haloR,p+vec2(outer.x,0.0))*0.07
    + discTap(photo,center,haloR,p-vec2(outer.x,0.0))*0.07
    + discTap(photo,center,haloR,p+vec2(0.0,outer.y))*0.07
    + discTap(photo,center,haloR,p-vec2(0.0,outer.y))*0.07;
  vec3 wash = coverWash(photo)*acc.a;
  return mix(acc.rgb, wash, glowLook.w);
}

vec3 studioReflection(vec3 direction, vec3 coverTint) {
  float ang = lightLook.x;
  float c = cos(ang);
  float s = sin(ang);
  vec2 xy = vec2(direction.x*c-direction.y*s, direction.x*s+direction.y*c);
  vec3 ray = vec3(xy.x,-xy.y,direction.z);
  float softness = profileLook.x;
  // 软高光停在球冠内侧，不要贴死外轮廓。
  vec2 stripC = vec2(-0.52,0.18);
  vec2 stripS = vec2(0.11,0.82)*softness;
  vec2 strip = (ray.xy-stripC)/stripS;
  strip.y *= strip.y;
  float lightA = exp(-dot(strip,strip));
  vec2 topC = vec2(0.12,0.78);
  vec2 topS = vec2(0.55,0.14)*softness;
  vec2 top = (ray.xy-topC)/topS;
  top.x *= top.x;
  float lightB = exp(-dot(top,top));
  // 对角补光（约 4 点钟），形成体积感。
  vec2 sideC = vec2(0.69,-0.52);
  vec2 sideS = vec2(0.20,0.30)*softness;
  vec2 side = (ray.xy-sideC)/sideS;
  float lightC = exp(-dot(side,side));
  float wash = 0.5+0.5*sin(ray.x*3.4+ray.y*2.6+ray.z*2.0);
  float toneLuma = max(dot(coverTint,vec3(0.30,0.59,0.11)),0.08);
  vec3 tone = clamp(coverTint/toneLuma,vec3(0.45),vec3(1.75));
  // 略偏冷白的玻璃高光。
  vec3 key = mix(vec3(0.92,0.96,1.0),tone,0.40);
  vec3 fill = mix(vec3(0.90,0.94,1.0),tone,0.28);
  vec3 rim = mix(vec3(0.82,0.88,0.96),tone,0.50);
  // 环境底色适中：太高 light=1 外圈发黑，太低会扁、不像 blob。
  return tone*0.045*(0.5+wash*0.5)
    +key*lightA*1.6
    +fill*lightB*1.15
    +rim*lightC*1.35;
}

void main() {
  vec2 pixel = gl_FragCoord.xy/resolution*vec2(582.0,428.0);
  pixel.y = 428.0-pixel.y;
  pixel -= 72.0;
  vec2 screen = (pixel-vec2(219.0,142.0))/100.0;
  vec2 homeA = mix(vec2(0.0),vec2(-0.94,0.19),fusion);
  centerA = vec3(homeA+primaryOffset/100.0,0.0);
  centerB = vec3(vec2(0.94,-0.23)*fusion+fusionOffset/100.0,0.0);
  vec2 speed = vec2(length(velocities.xy),length(velocities.zw));
  axisA = speed.x > 0.1 ? velocities.xy/speed.x : vec2(1.0,0.0);
  axisB = speed.y > 0.1 ? velocities.zw/speed.y : vec2(1.0,0.0);
  radius = vec2(0.983333,0.983333*fusion)*(1.0-custom);
  effectScale = 0.983333/0.48;
  cohesion = shapeLook.x;
  stretch = 1.0 + min(speed/100.0/effectScale*shapeLook.y,vec2(shapeLook.z));

  float t = time * motion.y * 6.2832;
  float freq = 6.0 + motion.z * 28.0;
  float wobble = motion.x * sin(screen.x*freq + t) * sin(screen.y*freq*0.82 + t*0.91);
  wobble += motion.w * 0.018 * sin(dot(screen,vec2(17.0,13.0)) + t*1.7);
  vec2 d0 = fields(vec3(screen,0.0)) + wobble;
  float outline = merge(d0.x,d0.y,cohesion);
  float aa = 0.8*5.82/resolution.x;
  float alpha = 1.0-smoothstep(-aa,aa,outline);
  float glowWidth = glowLook.x;
  float bodyA = 1.0-smoothstep(-aa,aa,d0.x);
  float bodyB = 1.0-smoothstep(-aa,aa,d0.y);
  float glowA = exp(-max(d0.x,0.0)/glowWidth) * (1.0-bodyA) * visual.x * (1.0-custom.x);
  float glowB = exp(-max(d0.y,0.0)/glowWidth) * (1.0-bodyB) * visual.x * fusion * (1.0-custom.y);
  vec2 drop = vec2(0.035, 0.13);
  vec2 shadowField = fields(vec3(screen-drop,0.0)) + wobble;
  float shadeA = exp(-pow(max(shadowField.x,0.0)/0.3,2.0)) * extras.x * (1.0-bodyA) * 0.55;
  float shadeB = exp(-pow(max(shadowField.y,0.0)/0.3,2.0)) * extras.x * fusion * (1.0-bodyB) * 0.55;
  if (alpha < 0.001 && glowA+glowB < 0.01 && shadeA+shadeB < 0.01) { gl_FragColor=vec4(0.0); return; }
  vec3 tintA = mix(haloTint(primaryImage,centerA,max(radius.x,0.001),screen),haloTint(nextPrimaryImage,centerA,max(radius.x,0.001),screen),imageMix);
  vec3 tintB = mix(haloTint(fusionImage,centerB,max(radius.y,0.001),screen),haloTint(nextFusionImage,centerB,max(radius.y,0.001),screen),imageMix);
  vec4 outC = vec4(vec3(0.03,0.04,0.07)*(shadeA+shadeB), shadeA+shadeB);
  outC.rgb += tintA * glowA;
  outC.a = max(outC.a, glowA*dot(tintA,vec3(0.30,0.59,0.11))*detailLook.y);
  outC.rgb += tintB * glowB;
  outC.a = max(outC.a, glowB*dot(tintB,vec3(0.30,0.59,0.11))*detailLook.y);
  if (alpha < 0.001) { gl_FragColor=outC; return; }
  vec3 hit = vec3(screen,1.8);
  for (int i=0; i<16; i++) {
    float distance = surface(hit);
    if (distance < 0.002 || hit.z < 0.0) break;
    hit.z -= distance*0.9;
  }
  hit.z = max(hit.z,0.0);
  vec3 normal = normalAt(hit);
  vec2 d = fields(hit);
  float blend = smoothstep(-cohesion,cohesion,d.y-d.x);
  vec3 a = mix(photograph(primaryImage,hit,centerA,max(radius.x,0.001),normal),
    photograph(nextPrimaryImage,hit,centerA,max(radius.x,0.001),normal),imageMix);
  vec3 b = mix(photograph(fusionImage,hit,centerB,max(radius.y,0.001),normal),
    photograph(nextFusionImage,hit,centerB,max(radius.y,0.001),normal),imageMix);
  vec3 photo = mix(b,a,blend);
  float contact = (1.0-smoothstep(0.0,0.11,abs(d.x-d.y)))*fusion*(1.0-custom.x)*(1.0-custom.y);
  photo = mix(photo, (a+b)*0.5, contact*0.28);
  vec3 centerUv = vec3(0.5);
  vec3 primaryTone = mix(
    texture2D(primaryImage,centerUv.xy).rgb,
    texture2D(nextPrimaryImage,centerUv.xy).rgb,
    imageMix
  );
  vec3 fusionTone = mix(
    texture2D(fusionImage,centerUv.xy).rgb,
    texture2D(nextFusionImage,centerUv.xy).rgb,
    imageMix
  );
  vec3 coverTone = mix(fusionTone,primaryTone,blend);
  float fresnel = 0.025+0.975*pow(1.0-clamp(normal.z,0.0,1.0),opticsLook.z);
  vec3 bounce = reflect(vec3(0.0,0.0,-1.0),normal);
  vec3 reflected = studioReflection(bounce,coverTone);
  // 玻璃厚度感：边缘略压暗，但别压成死黑。
  vec3 color = photo*(0.84+0.16*normal.z);
  float reflectW = (0.10+visual.y)*fresnel + visual.y*0.22;
  // mix 回玻璃 blob；用底色托住暗环境，避免 light→1 轮廓发黑。
  vec3 reflectedSafe = max(reflected, color*0.55);
  color = mix(color, reflectedSafe, clamp(reflectW,0.0,0.9));
  color += reflected*(0.08+fresnel*0.08+visual.y*0.18);
  float toneLuma = max(dot(coverTone,vec3(0.30,0.59,0.11)),0.08);
  vec3 tone = clamp(coverTone/toneLuma,vec3(0.45),vec3(1.75));
  vec3 causticDir = normalize(vec3(0.5,0.72,0.23));
  float caustic = pow(max(dot(normal,causticDir),0.0),lightLook.z);
  vec3 causticTint = mix(vec3(1.0),tone,0.72);
  color += causticTint*caustic*(0.22+visual.y*lightLook.y);
  vec3 contactTint = mix(vec3(1.0),tone,0.58);
  color += contactTint*contact*0.16;
  // 外轮廓细亮 rim：钉在 silhouette，与内侧软高光分离。
  float rim = exp(-abs(outline)*180.0/effectScale);
  vec3 rimTint = mix(vec3(0.88,0.94,1.0),tone,0.32);
  color += rimTint*rim*(opticsLook.w*1.4 + visual.y*0.1);
  outC.rgb = outC.rgb * (1.0-alpha) + color * alpha;
  outC.a = outC.a * (1.0-alpha) + alpha;
  gl_FragColor = outC;
}
`;

const settings={
    visual:[1.73,.15,.02,.11],motion:[0,0,0,0],extras:[0,1.03,1,0],
    shapeLook:[.15,.15,.8,.3],opticsLook:[1,.15,1,.17],lightLook:[-.15,.6,11.5,0],
    glowLook:[.42,1.13,.22,1],detailLook:[.1,1.1,.3,0],profileLook:[2,0,0,0],haloDetail:[.5,1.12,.4,0]
};
const gradients=[['#7dd3fc','#6366f1'],['#f9a8d4','#a855f7'],['#fcd34d','#f97316'],
    ['#86efac','#0ea5e9'],['#c4b5fd','#ec4899'],['#94a3b8','#475569']];

async function squareCover(genre,index){
    const square=document.createElement('canvas');square.width=square.height=512;
    const ctx=square.getContext('2d');
    if(genre.coverUrl){
        const img=new Image();img.src=genre.coverUrl;await img.decode();
        const side=Math.min(img.naturalWidth,img.naturalHeight);
        ctx.drawImage(img,(img.naturalWidth-side)/2,(img.naturalHeight-side)/2,side,side,0,0,512,512);
    }else{
        const fill=ctx.createLinearGradient(0,0,512,512);
        gradients[index%gradients.length].forEach((color,i)=>fill.addColorStop(i,color));
        ctx.fillStyle=fill;ctx.fillRect(0,0,512,512);
    }
    return square;
}

export function genreGlass(preview,dialog,genres){
    const canvas=document.createElement('canvas');canvas.className='sp-glass';canvas.setAttribute('aria-hidden','true');
    const gl=canvas.getContext('webgl',{alpha:true,antialias:false,depth:false,stencil:false,powerPreference:'low-power'});
    if(!gl)return null;
    const program=gl.createProgram(),buffer=gl.createBuffer(),shaders=[],textures=[],locations={};
    const reduced=matchMedia('(prefers-reduced-motion: reduce)');
    let disposed=false,loaded=false,version=0,start=null,pending,textureFrame=0,pose;
    const covers=new Map();
    function fallback(){loaded=false;delete preview.dataset.glass;}
    function dispose(){
        disposed=true;version++;cancelAnimationFrame(textureFrame);fallback();covers.clear();
        textures.forEach(t=>gl.deleteTexture(t));shaders.forEach(s=>gl.deleteShader(s));
        gl.deleteBuffer(buffer);gl.deleteProgram(program);
        gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
    try{
        for(const [type,source] of [[gl.VERTEX_SHADER,vertexShader],[gl.FRAGMENT_SHADER,fragmentShader]]){
            const shader=gl.createShader(type);shaders.push(shader);
            gl.shaderSource(shader,source);gl.compileShader(shader);
            if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error('shader');
            gl.attachShader(program,shader);
        }
        gl.linkProgram(program);
        if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error('program');
        gl.useProgram(program);gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
        gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,-1,1,1,-1,1,1]),gl.STATIC_DRAW);
        const position=gl.getAttribLocation(program,'position');gl.enableVertexAttribArray(position);
        gl.vertexAttribPointer(position,2,gl.FLOAT,false,0,0);
        for(const key of ['resolution','fusion','custom','imageMix','primaryOffset','fusionOffset','tails','velocities','time',...Object.keys(settings)])
            locations[key]=gl.getUniformLocation(program,key);
        Object.entries(settings).forEach(([key,v])=>gl.uniform4fv(locations[key],v));
        for(const [i,name] of ['primaryImage','fusionImage','nextPrimaryImage','nextFusionImage'].entries()){
            const texture=gl.createTexture();textures.push(texture);gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,texture);
            gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
            gl.uniform1i(gl.getUniformLocation(program,name),i);
        }
    }catch{dispose();return null;}
    function upload(pair,base){
        for(const [i,img] of pair.entries()){
            gl.activeTexture(gl.TEXTURE0+base+i);gl.bindTexture(gl.TEXTURE_2D,textures[base+i]);
            gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,img);
        }
    }
    function render(){
        if(disposed||!loaded||!pose||document.hidden||gl.isContextLost())return;
        const now=performance.now(),dpr=Math.min(devicePixelRatio||1,2);
        const w=Math.round(582*dpr),h=Math.round(428*dpr);
        if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;gl.viewport(0,0,w,h);}
        let mix=start===null?0:Math.min(1,(now-start)/280);
        if(start!==null&&(mix===1||reduced.matches)){
            for(let i=0;i<2;i++)[textures[i],textures[i+2]]=[textures[i+2],textures[i]];
            textures.forEach((t,i)=>{gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,t);});
            start=null;mix=0;
            if(pending){upload(pending,2);pending=null;start=now;}
        }
        const {levels,offsets,tails,velocity,time}=pose;
        gl.uniform2f(locations.resolution,w,h);gl.uniform1f(locations.fusion,levels[0]);gl.uniform2f(locations.custom,levels[1],levels[2]);
        gl.uniform2f(locations.primaryOffset,offsets[0],offsets[1]);gl.uniform2f(locations.fusionOffset,offsets[2],offsets[3]);
        gl.uniform4fv(locations.tails,tails);gl.uniform4fv(locations.velocities,velocity);
        gl.uniform1f(locations.time,time);gl.uniform1f(locations.imageMix,mix*mix*(3-2*mix));
        gl.drawArrays(gl.TRIANGLES,0,6);preview.dataset.glass='ready';
        if(start!==null&&!textureFrame)textureFrame=requestAnimationFrame(()=>{textureFrame=0;render();});
    }
    async function update(primary,secondary){
        const current=++version;
        pending=null;
        try{
            const pair=await Promise.all([primary,secondary||primary].map(g=>{
                if(!covers.has(g.key)){
                    const cover=squareCover(g,genres.indexOf(g)).catch(error=>{if(covers.get(g.key)===cover)covers.delete(g.key);throw error;});
                    covers.set(g.key,cover);
                    if(covers.size>6)covers.delete(covers.keys().next().value);
                }
                return covers.get(g.key);
            }));
            if(disposed||version!==current||gl.isContextLost())return;
            if(!loaded||reduced.matches){pending=null;start=null;upload(pair,0);upload(pair,2);loaded=true;}
            else if(start===null){upload(pair,2);start=performance.now();}
            else pending=pair;
            render();
        }catch{if(version===current&&!disposed)fallback();}
    }
    canvas.addEventListener('webglcontextlost',fallback);
    dialog.addEventListener('close',dispose,{once:true});
    return {canvas,update,draw(time,levels,offsets,tails,velocity){pose={time,levels,offsets,tails,velocity};render();}};
}
