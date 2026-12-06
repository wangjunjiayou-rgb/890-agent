(function(root) {
    'use strict';
    const prefix='890-recent-workspace-files-v1:',limit=100;
    const windows=value=>/^[A-Za-z]:[\\/]/.test(value),unc=value=>/^\\\\[^\\]+\\[^\\]+/.test(value)||/^\/\/[^/]+\/[^/]+/.test(value);
    const absolute=value=>typeof value==='string' && (value.startsWith('/')&&!value.startsWith('//') || windows(value) || unc(value));
    const slashes=value=>value.replace(/\\/g,'/');
    function stripDevice(value){return value.replace(/^\\\\\?\\UNC\\/i,'\\\\').replace(/^\\\\\?\\(?=[A-Za-z]:[\\/])/,'');}
    // Installed ZIaK.XH (972499.c4afe1add7.js): path identity, not permission.
    function comparable(value){
        const path=slashes(stripDevice(value)).toLowerCase(),wsl=path.match(/^\/\/(?:wsl\$|wsl\.localhost)\/[^/]+(?:\/(.*))?$/);
        if(wsl)return wsl[1]?'/'+wsl[1]:'/';
        const drive=path.match(/^\/?([a-z]):(?:\/(.*))?$/);
        return drive?'/mnt/'+drive[1]+(drive[2]?'/'+drive[2]:''):path;
    }
    function normalize(value){
        const path=slashes(stripDevice(value)),drive=/^\/[a-z]:\//i.test(path)?path.slice(1):path,wsl=path.match(/^\/\/(?:wsl\$|wsl\.localhost)\/([^/]+)(?:\/(.*))?$/i);
        let result=path;
        if(wsl){const tail='/'+(wsl[2]||'');result=/^\/mnt\/[a-z](?:\/|$)/i.test(tail)?'win32:'+comparable(tail):'wsl:'+wsl[1].toLowerCase()+':'+tail;}
        else if(windows(drive)||unc(drive))result='win32:'+comparable(drive);
        return result==='/'?result:result.replace(/\/+$/,'');
    }
    function valid(value){
        return value && typeof value.hostId==='string' && value.hostId.length>0 && value.hostId.length<=200 &&
            (value.threadId===null || typeof value.threadId==='string' && value.threadId.length<=200) &&
            absolute(value.path) && value.path.length<=8192 && !/[\x00-\x1f\x7f]/.test(value.path) &&
            Number.isSafeInteger(value.updatedAt) && value.updatedAt>=0 && (value.deleted===undefined || typeof value.deleted==='boolean');
    }
    const key=value=>JSON.stringify([value.hostId,value.threadId,normalize(value.path)]);
    const descending=(a,b)=>b.updatedAt-a.updatedAt;
    const inside=(path,rootPath)=>path===rootPath || path.startsWith(rootPath.replace(/\/+$/,'')+'/');
    function create({storage=root.localStorage,now=Date.now,locks=root.navigator?.locks}={}) {
        function storageKey(owner){if(typeof owner!=='string'||!owner||owner.length>200)throw new Error('最近文件的用户身份无效。');return prefix+owner;}
        function read(owner){
            const text=storage?.getItem(storageKey(owner));if(!text)return [];
            if(text.length>1024*1024)throw new Error('最近文件记录过大。');
            const data=JSON.parse(text);
            if(data?.version!==1 || !Array.isArray(data.entries) || data.entries.length>limit || data.entries.some(item=>!valid(item)))throw new Error('最近文件记录无法读取。');
            return data.entries;
        }
        async function update(owner,entries){
            const name=storageKey(owner),write=()=>{
                const records=new Map(read(owner).map(item=>[key(item),item]));
                for(const entry of entries){if(!valid(entry))throw new Error('最近文件记录无效。');const id=key(entry),old=records.get(id);if(!old||entry.updatedAt>=old.updatedAt)records.set(id,{hostId:entry.hostId,threadId:entry.threadId,path:entry.path,updatedAt:entry.updatedAt,...(entry.deleted?{deleted:true}:{})});}
                const values=[...records.values()].sort(descending).slice(0,limit);
                if(!storage)throw new Error('当前页面无法保存最近文件。');
                storage.setItem(name,JSON.stringify({version:1,entries:values}));return values;
            };
            return locks?.request?locks.request(name,write):write();
        }
        function record({owner,hostId='local',threadId=null,path,updatedAt=now()}){return update(owner,[{hostId,threadId,path,updatedAt}]);}
        async function recordFile(context,file,rootPath){
            if(!file || file.kind==='directory' || file.scopeExpired)return false;
            const path=file.target?(file.target_absolute_path || file.displayPath):file.kind==='direct-file'?file.absolute_path:(file.root || rootPath) && slashes(file.root || rootPath).replace(/\/+$/,'')+'/'+file.path;
            if(!absolute(path))return false;
            await record({...context,path});return true;
        }
        function activity({owner,hostId='local',roots}){
            const records=read(owner).filter(item=>item.hostId===hostId),deleted=records.filter(item=>item.deleted),seen=new Set();
            return records.filter(item=>!item.deleted && !deleted.some(old=>normalize(old.path)===normalize(item.path)&&old.updatedAt>=item.updatedAt) && roots.some(value=>inside(normalize(item.path),normalize(value.path))))
                .sort(descending).filter(item=>{const path=normalize(item.path);if(seen.has(path))return false;seen.add(path);return true;});
        }
        function merge({owner,hostId='local',roots,items}){
            const candidates=[];
            for(const entry of activity({owner,hostId,roots})){
                const actual=normalize(entry.path),selected=roots.find(value=>inside(actual,normalize(value.path)));
                if(!selected)continue;
                const relative=actual.slice(normalize(selected.path).replace(/\/+$/,'').length).replace(/^\/+/,''),count=relative.split('/').length;
                if(!relative)continue;
                const path=slashes(stripDevice(entry.path)).replace(/\/+$/,'').split('/').slice(-count).join('/'),segments=path.split('/');
                if(segments.some(part=>!part||part==='.'||part==='..'||part.includes(':')))continue;
                candidates.push({path,kind:'file',label:segments.at(-1),relative_directory:segments.slice(0,-1).join('/'),root:selected.path,...(selected.root_id?{root_id:selected.root_id}:{}),updated_at:entry.updatedAt,opened_at:entry.updatedAt});
            }
            candidates.push(...items);
            const seen=new Set();
            return candidates.sort((a,b)=>(b.updated_at??b.modified_at??0)-(a.updated_at??a.modified_at??0)).filter(item=>{
                const selected=roots.find(value=>value.path===(item.root || roots[0]?.path));if(!selected)return false;
                const path=normalize(selected.path+'/'+item.path);if(seen.has(path))return false;seen.add(path);return true;
            }).slice(0,10);
        }
        return {record,recordFile,update,activity,merge};
    }
    const api={create,normalize};if(typeof module==='object'&&module.exports)module.exports=api;else root.ChatFileRecents=api;
})(typeof window==='object'?window:globalThis);
