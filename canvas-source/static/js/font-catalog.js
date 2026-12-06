(function(root){
    'use strict';
    const compare=new Intl.Collator(undefined,{numeric:true,sensitivity:'base'}).compare;
    let active=null,codeRequest=null,permission=null,cached=null;
    const pitchByName=new Map();

    async function fixedPitch(font){
        // In an sfnt font, the post table stores the face's own isFixedPitch flag.
        // Only read its directory and flag, including for large CJK fonts.
        try{
            const blob=await font.blob();
            const view=async(start,end)=>new DataView(await blob.slice(start,end).arrayBuffer());
            const header=await view(0,12),signature=header.getUint32(0);
            if(![0x00010000,0x4f54544f,0x74727565,0x74797031].includes(signature))return false;
            const count=header.getUint16(4),directory=await view(12,12+count*16);
            for(let i=0;i<count;i++){
                const pos=i*16;
                if(directory.getUint32(pos)!==0x706f7374)continue;
                const offset=directory.getUint32(pos+8),length=directory.getUint32(pos+12);
                if(length<16 || offset+16>blob.size)return false;
                return (await view(offset+12,offset+16)).getUint32(0)!==0;
            }
        }catch(_){}
        return false;
    }

    function defaultRank(face){
        if(face.fullName.toLowerCase()===face.family.toLowerCase())return 0;
        if(/^(regular|normal|roman|常规|標準|标准)$/i.test(face.styleName))return 1;
        return /^(book|medium)$/i.test(face.styleName)?2:3;
    }

    async function load(){
        if(permission?.state==='granted' && cached)return cached;
        if(typeof root.queryLocalFonts!=='function')return null;
        let fonts;
        try{fonts=await root.queryLocalFonts();}catch(_){pitchByName.clear();return null;}
        const families=new Map(),inputs=new Map();
        for(const font of fonts){
            const {family,fullName,postscriptName,style}=font;
            if(!family || !fullName || !postscriptName || inputs.has(postscriptName))continue;
            inputs.set(postscriptName,font);
            const key=family.toLowerCase();
            if(!families.has(key))families.set(key,{family,faces:[]});
            families.get(key).faces.push({family,fullName,postscriptName,styleName:style || 'Regular',
                isMonospaced:pitchByName.get(postscriptName)??null});
        }
        const groups=[...families.values()].sort((a,b)=>compare(a.family,b.family));
        for(const group of groups){
            const counts=new Map();
            for(const face of group.faces)counts.set(face.styleName,(counts.get(face.styleName)||0)+1);
            for(const face of group.faces){
                if(counts.get(face.styleName)>1 && face.fullName.startsWith(group.family+' ')){
                    face.styleName=face.fullName.slice(group.family.length+1).trim() || face.styleName;
                }
            }
            group.faces.sort((a,b)=>defaultRank(a)-defaultRank(b) || compare(a.styleName,b.styleName) || compare(a.postscriptName,b.postscriptName));
        }
        const result=groups.length?{groups,inputs}:null;
        if(!permission && root.navigator?.permissions){
            try{
                permission=await root.navigator.permissions.query({name:'local-fonts'});
                permission.addEventListener('change',()=>{
                    if(permission.state!=='granted'){cached=null;pitchByName.clear();}
                });
            }catch(_){permission=null;}
        }
        if(permission?.state==='granted')cached=result;
        return result;
    }

    async function classify(inventory){
        if(!inventory)return null;
        const {groups,inputs}=inventory,queue=groups.slice();
        if(inventory.classified)return groups;
        const ctx=root.document?.createElement('canvas').getContext('2d');
        function proportional(family){
            if(!ctx)return false;
            const name='"'+family.replace(/["\\]/g,'\\$&')+'"';
            ctx.font='32px '+name+',serif';
            const narrow=ctx.measureText('i').width,wide=ctx.measureText('W').width;
            if(Math.abs(wide-narrow)<0.01)return false;
            ctx.font='32px '+name+',monospace';
            // A changing width means a missing glyph fell through to the fallback.
            return narrow===ctx.measureText('i').width && wide===ctx.measureText('W').width;
        }
        // A proportional default already rules out the family. Confirm the
        // remaining candidates from their real faces, without reading every font.
        async function worker(){
            for(let group=queue.pop();group;group=queue.pop()){
                if(group.faces.some(face=>face.isMonospaced===false) || proportional(group.family))continue;
                for(const face of group.faces){
                    if(!pitchByName.has(face.postscriptName))pitchByName.set(face.postscriptName,await fixedPitch(inputs.get(face.postscriptName)));
                    face.isMonospaced=pitchByName.get(face.postscriptName);
                    if(!face.isMonospaced)break;
                }
            }
        }
        await Promise.all(Array.from({length:Math.min(4,queue.length)},worker));
        if(permission?.state==='denied')return null;
        inventory.classified=true;
        return groups;
    }

    function read(role){
        if(role==='code' && codeRequest)return codeRequest;
        if(!active)active=load().finally(()=>{active=null;});
        if(role!=='code')return active.then(data=>data?.groups??null);
        codeRequest=active.then(classify).finally(()=>{codeRequest=null;});
        return codeRequest;
    }
    async function getFontFamilies(role='ui'){
        const desktop=root.WorkbenchDesktop;
        if(!desktop?.beginFontRead)return read(role);
        const id=await desktop.beginFontRead();
        if(!id)return null;
        try{return await read(role);}finally{desktop.endFontRead(id);}
    }
    function forRole(families,role){
        if(!families)return [];
        return role==='code'?families.filter(group=>group.faces.every(face=>face.isMonospaced)):families;
    }
    root.StudioFontCatalog={getFontFamilies,forRole};
})(typeof window==='object'?window:globalThis);
