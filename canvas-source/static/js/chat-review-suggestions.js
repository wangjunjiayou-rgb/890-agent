(function(root){
    'use strict';
    // Default file/folder/skill vectors from the verified installed Codex asset.
    const ICONS={"file":{"viewBox":"0 0 10 10","paths":["M5.62988 1.12599C5.9198 1.12599 6.11903 1.12407 6.31006 1.16993L6.42969 1.20362C6.54783 1.24203 6.66141 1.29433 6.76758 1.35939L6.8291 1.39943C6.97079 1.49824 7.09992 1.62972 7.2793 1.80909L7.77442 2.30421L7.91651 2.44728C8.04775 2.58071 8.14716 2.69039 8.22412 2.81593L8.28516 2.92482C8.34146 3.0354 8.38453 3.1525 8.41358 3.27345L8.42871 3.34571C8.459 3.51573 8.45752 3.70002 8.45752 3.95362V6.542C8.45752 6.88641 8.45784 7.16509 8.43945 7.39015C8.42307 7.59041 8.39048 7.77088 8.31836 7.93898L8.28516 8.01027C8.15244 8.27068 7.95039 8.48862 7.70264 8.64064L7.59326 8.70167C7.40494 8.7976 7.20206 8.83726 6.97315 8.85597C6.74803 8.87436 6.46954 8.87452 6.125 8.87452H3.875C3.53046 8.87452 3.25197 8.87436 3.02686 8.85597C2.82659 8.8396 2.64613 8.80745 2.47803 8.73536L2.40674 8.70167C2.14617 8.56891 1.92793 8.36707 1.77588 8.11915L1.71484 8.01027C1.61894 7.822 1.57927 7.61897 1.56055 7.39015C1.54216 7.16509 1.54248 6.88641 1.54248 6.542V3.45851C1.54248 3.11403 1.54217 2.83546 1.56055 2.61036C1.57925 2.38151 1.61898 2.17852 1.71484 1.99025C1.86655 1.6925 2.109 1.45007 2.40674 1.29835C2.59504 1.20245 2.79796 1.16276 3.02686 1.14405C3.25198 1.12566 3.53045 1.12599 3.875 1.12599H5.62988ZM3.875 1.79103C3.51948 1.79103 3.27281 1.79147 3.08106 1.80714C2.89321 1.82249 2.7875 1.85087 2.7085 1.89112C2.5359 1.97909 2.39557 2.1194 2.30762 2.292C2.26739 2.37099 2.23898 2.4768 2.22363 2.66456C2.20798 2.8563 2.20752 3.10308 2.20752 3.45851V6.542C2.20752 6.89736 2.20797 7.14424 2.22363 7.33595C2.23899 7.52361 2.26738 7.62955 2.30762 7.70851L2.34277 7.7715C2.43093 7.91522 2.55744 8.03242 2.7085 8.10939L2.77344 8.13722C2.84532 8.16295 2.94008 8.18185 3.08106 8.19337C3.27281 8.20904 3.51949 8.20948 3.875 8.20948H6.125C6.48051 8.20948 6.72719 8.20904 6.91895 8.19337C7.10673 8.17803 7.21251 8.14961 7.29151 8.10939L7.35449 8.07374C7.49817 7.98564 7.6154 7.85948 7.69238 7.70851L7.7207 7.64308C7.74635 7.57129 7.76487 7.47652 7.77637 7.33595C7.79203 7.14424 7.79248 6.89736 7.79248 6.542V4.27882L6.67529 4.1548C6.12859 4.09405 5.69878 3.65917 5.64404 3.11183L5.51172 1.79103H3.875ZM6.30567 3.04591C6.32918 3.281 6.51374 3.46752 6.74854 3.49366L7.78809 3.60939C7.78635 3.56879 7.7843 3.53557 7.78076 3.50636L7.76709 3.42872C7.75025 3.35858 7.72504 3.29071 7.69238 3.22657L7.65723 3.16359C7.63125 3.1212 7.59976 3.0807 7.54639 3.02247L7.3042 2.77443L6.80908 2.27931C6.63847 2.1087 6.55244 2.02455 6.48438 1.9712L6.41992 1.92628C6.35836 1.88856 6.29263 1.85821 6.22412 1.83595L6.18359 1.82423L6.30567 3.04591Z"]},"directory":{"viewBox":"0 0 20 20","paths":["M16.6182 9.33203H3.38184V12.7002C3.38184 13.3753 3.38238 13.8438 3.41211 14.208C3.44124 14.5646 3.49494 14.766 3.57129 14.916L3.63867 15.0361C3.80618 15.3094 4.04683 15.5324 4.33399 15.6787L4.45703 15.7314C4.59362 15.7803 4.77411 15.816 5.04199 15.8379C5.40624 15.8676 5.87469 15.8682 6.54981 15.8682H13.4502C14.1253 15.8682 14.5938 15.8676 14.958 15.8379C15.3146 15.8088 15.516 15.7551 15.666 15.6787L15.7861 15.6113C16.0594 15.4438 16.2824 15.2032 16.4287 14.916L16.4814 14.793C16.5303 14.6564 16.566 14.4759 16.5879 14.208C16.6176 13.8438 16.6182 13.3753 16.6182 12.7002V9.33203ZM17.8818 12.7002C17.8818 13.3547 17.8826 13.8838 17.8477 14.3115C17.8165 14.6922 17.7543 15.0349 17.6172 15.3545L17.5537 15.4902C17.3015 15.9852 16.9182 16.3996 16.4473 16.6885L16.2402 16.8037C15.8824 16.9861 15.4966 17.0621 15.0615 17.0977C14.6338 17.1326 14.1047 17.1318 13.4502 17.1318H6.54981C5.89526 17.1318 5.36616 17.1326 4.93848 17.0977C4.55777 17.0665 4.21506 17.0043 3.89551 16.8672L3.75977 16.8037C3.26483 16.5515 2.85036 16.1682 2.56152 15.6973L2.44629 15.4902C2.26394 15.1324 2.1879 14.7466 2.15235 14.3115C2.1174 13.8838 2.11817 13.3547 2.11817 12.7002V7.29981C2.11817 6.64526 2.1174 6.11616 2.15235 5.68848C2.1879 5.25344 2.26394 4.86765 2.44629 4.50977L2.56152 4.30274C2.85036 3.83179 3.26483 3.44854 3.75977 3.19629L3.89551 3.13281C4.21506 2.99571 4.55777 2.93346 4.93848 2.90235C5.36616 2.8674 5.89526 2.86817 6.54981 2.86817H7.24512C7.38876 2.86816 7.48717 2.86807 7.58399 2.87402L7.83496 2.90039C8.41501 2.98537 8.96006 3.23832 9.40039 3.63086L9.64356 3.86817C9.75546 3.98103 9.79343 4.0181 9.83008 4.05078L9.94238 4.14356C10.2142 4.34787 10.5413 4.46917 10.8828 4.49024L11.1445 4.49317H13.4502C14.1047 4.49317 14.6338 4.4924 15.0615 4.52735C15.4966 4.5629 15.8824 4.63894 16.2402 4.82129L16.4473 4.93652C16.9182 5.22536 17.3015 5.63983 17.5537 6.13477L17.6172 6.27051C17.7543 6.59006 17.8165 6.93277 17.8477 7.31348C17.8826 7.74116 17.8818 8.27026 17.8818 8.92481V12.7002ZM3.38184 8.06836H16.6143C16.6105 7.81516 16.603 7.60256 16.5879 7.41699C16.566 7.14911 16.5303 6.96862 16.4814 6.83203L16.4287 6.70899C16.2824 6.42183 16.0594 6.18118 15.7861 6.01367L15.666 5.94629C15.516 5.86994 15.3146 5.81624 14.958 5.78711C14.5938 5.75738 14.1253 5.75684 13.4502 5.75684H11.1445L10.8047 5.75098C10.2158 5.71466 9.65236 5.50645 9.1836 5.1543L8.98926 4.99414C8.91673 4.92948 8.84746 4.85908 8.7461 4.75684L8.55957 4.57422C8.30416 4.34653 7.98784 4.19959 7.65137 4.15039L7.50684 4.13477C7.45779 4.13174 7.4043 4.13184 7.24512 4.13184H6.54981C5.87469 4.13184 5.40624 4.13238 5.04199 4.16211C4.77411 4.184 4.59362 4.21966 4.45703 4.26856L4.33399 4.32129C4.04683 4.4676 3.80618 4.69061 3.63867 4.96387L3.57129 5.08399C3.49494 5.23405 3.44124 5.43543 3.41211 5.79199C3.38238 6.15624 3.38184 6.62469 3.38184 7.29981V8.06836Z"]},"skill":{"viewBox":"0 0 20 20","paths":["M9.79 18.5102C9.48333 18.6969 9.15333 18.7869 8.8 18.7802C8.45333 18.7736 8.13 18.6669 7.83 18.4602L4.35 16.0802C4.07666 15.8936 3.86333 15.6569 3.71 15.3702C3.55666 15.0836 3.48 14.7802 3.48 14.4602V6.53024C3.48 6.20358 3.55333 5.90691 3.7 5.64024C3.85333 5.37358 4.07333 5.15358 4.36 4.98024L10.08 1.46024C10.4067 1.26024 10.76 1.16358 11.14 1.17024C11.52 1.17024 11.87 1.27691 12.19 1.49024L15.71 3.89024C15.97 4.07691 16.17 4.30024 16.31 4.56024C16.45 4.81358 16.52 5.09358 16.52 5.40024V13.2902C16.52 13.6236 16.4367 13.9402 16.27 14.2402C16.1033 14.5402 15.8733 14.7769 15.58 14.9502L9.79 18.5102ZM14.38 4.66024L11.42 2.64024C11.3267 2.57358 11.2233 2.54024 11.11 2.54024C11.0033 2.53358 10.9033 2.56024 10.81 2.62024L5.5 5.89024L8.77 8.11024L14.38 4.66024ZM8.14 9.33025L4.86 7.11024V10.2102L8.14 12.4502V9.33025ZM8.14 14.0402L4.86 11.8002V14.4602C4.86 14.5602 4.88 14.6536 4.92 14.7402C4.96 14.8202 5.02333 14.8902 5.11 14.9502L8.14 17.0202V14.0402ZM15.14 8.89024V5.81024L9.52 9.26025V12.3502L15.14 8.89024ZM14.86 13.7902C14.9533 13.7302 15.0233 13.6602 15.07 13.5802C15.1167 13.4936 15.14 13.3969 15.14 13.2902V10.4802L9.52 13.9402V17.0702L14.86 13.7902Z"]}};
    let sequence=0;
    const escapeLabel=value=>String(value).replaceAll('\\','\\\\').replaceAll('](',']\\(').replaceAll(']','\\]');
    const escapePath=value=>String(value).replaceAll('\\','\\\\').replaceAll(')','\\)');
    const link=(label,path)=>'['+escapeLabel(label)+']('+escapePath(path)+')';
    const unescape=value=>value.replace(/\\([\\\[\]()])/g,'$1');
    function textUrl(value){const text=String(value).trim();if(!text||/\s/.test(text))return null;try{return ['http:','https:'].includes(new URL(text).protocol)?text:null;}catch{return null;}}
    function trigger(value,start,end=start){
        if(start!==end)return null;
        const text=String(value).slice(0,start),match=/(?:^|[\s([{])([@$])(?!\s)([^@$\n]*)$/.exec(text);
        if(!match || match[1]==='$' && /^[.,]?\d[\d.,]*\s*$/.test(match[2]))return null;
        return {symbol:match[1],query:match[2],from:start-match[2].length-1,to:start};
    }
    function resourceReference(value){
        if(!value||typeof value!=='object'||Object.keys(value).sort().join(',')!=='name,scope,server_id,source_revision,uri')return null;
        const safe=(v,max)=>typeof v==='string'&&v.length>0&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);
        if(!safe(value.server_id,64)||!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value.server_id)||!/^[a-f0-9]{64}$/.test(value.source_revision)||!safe(value.uri,4096)||!safe(value.name,512))return null;
        const scope=value.scope;if(!scope||Object.keys(scope).sort().join(',')!=='conversation_id,project_id'||Object.values(scope).some(v=>v!==null&&(!safe(v,128)||!/^[A-Za-z0-9_-]+$/.test(v))))return null;
        return {server_id:value.server_id,source_revision:value.source_revision,uri:value.uri,name:value.name,scope:{conversation_id:scope.conversation_id,project_id:scope.project_id}};
    }
    function resourcePath(reference){return 'mcp-resource:'+encodeURIComponent(JSON.stringify(reference)).replace(/[()]/g,value=>'%'+value.charCodeAt(0).toString(16));}
    function resourceFromPath(path){try{return path.startsWith('mcp-resource:')?resourceReference(JSON.parse(decodeURIComponent(path.slice(13)))):null;}catch{return null;}}
    const tabPrefix='plugin://browser@openai-bundled?';
    function appCandidate(id,name){
        if(typeof id!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._@-]{0,127}$/.test(id)||typeof name!=='string'||!name.trim())return null;
        const path='app://'+id;
        return {kind:'app',id,path,label:name,display:name,text:link(name,path),key:path};
    }
    function tabCandidate(session,revision,tab){
        if(!/^[a-f0-9]{24}$/.test(session)||!Number.isSafeInteger(revision)||revision<0||!Number.isInteger(tab?.index)||tab.index<0||tab.index>100)return null;
        if(typeof tab.title!=='string'||tab.title.length>160||typeof tab.url!=='string'||tab.url.length>8192||/[\x00-\x1f\x7f]/.test(tab.title+tab.url))return null;
        if(tab.url!=='about:blank'&&!/^https?:\/\//i.test(tab.url))return null;
        const label=tab.title.trim()||tab.url;
        const query=new URLSearchParams({mention:'tab-v1',browserId:'890-'+session,tabId:tab.index+'.'+revision,title:tab.title,url:tab.url});
        const path=tabPrefix+query.toString();
        return {kind:'browser-tab',path,label,display:label,description:tab.url,text:link(label,path),key:path};
    }
    function tabFromPath(path){
        if(!path.startsWith(tabPrefix))return null;
        const q=new URLSearchParams(path.slice(tabPrefix.length)),session=/^890-([a-f0-9]{24})$/.exec(q.get('browserId')),id=/^(\d+)\.(\d+)$/.exec(q.get('tabId'));
        if(!session||!id)return null;
        const item=tabCandidate(session[1],Number(id[2]),{index:Number(id[1]),title:q.get('title'),url:q.get('url')});
        return item?.path===path?item:null;
    }
    function candidate(value){
        if(value?.kind==='resource'){
            const reference=resourceReference(value.reference);if(!reference)return null;
            const path=resourcePath(reference);return {...value,reference,path,label:reference.name,display:reference.name,text:link(reference.name,path),key:'resource:'+path};
        }
        if(!value || typeof value.path!=='string' || !value.path || /[\x00-\x1f\x7f]/.test(value.path))return null;
        const kind=value.kind;if(!['file','directory','skill'].includes(kind) || value.enabled===false)return null;
        const label=kind==='skill'?value.name:value.label;if(typeof label!=='string' || !label)return null;
        const path=kind==='directory'&&!/[\\/]$/.test(value.path)?value.path+'/':value.path;
        return {...value,kind,label,path,display:kind==='skill'?(value.display_name || value.displayName || label):label,
            text:link(kind==='skill'?'$'+label:label,path),key:kind+':'+path};
    }
    // Word-fragment matching used by the two suggestion lists. Match identity and
    // scoring stay separate: a path query also has a basename fallback, while a
    // skill-name query penalizes gaps between fragments before ranking candidates.
    function fuzzyMatch(value,query){
        query=query.trim();if(!query)return {score:0,fragments:null};
        const lower=char=>{const result=char.toLowerCase();return result.length===char.length?result:char;},normalized=Array.from(query,lower).join(''),pathQuery=/[/\\]/.test(normalized),name=pathQuery?value.replace(/[/\\]/g,'\0'):value;
        const patterns=[pathQuery?'*'+normalized.replace(/[/\\]/g,'*\0*'):'*'+normalized];
        if(pathQuery){const base=normalized.slice(Math.max(normalized.lastIndexOf('/'),normalized.lastIndexOf('\\'))+1);if(base&&base!==normalized)patterns.push(base);}
        const alpha=char=>Boolean(char&&/[a-z0-9]/i.test(char)),digit=char=>Boolean(char&&char>='0'&&char<='9'),upper=char=>Boolean(char&&char.toUpperCase()===char&&char.toLowerCase()!==char),small=char=>Boolean(char&&char.toLowerCase()===char&&char.toUpperCase()!==char),wild=char=>char==='*'||char===' ',separator=char=>Boolean(char&&(char.trim()===''||'_ -:+./\\'.includes(char)));
        const boundary=at=>at>=0&&at<name.length&&alpha(name[at])&&(at===0||!alpha(name[at-1])||upper(name[at])&&small(name[at-1])||digit(name[at])&&!digit(name[at-1]));
        const equals=(left,right)=>left===right||left?.toUpperCase()===right||left?.toLowerCase()===right;
        for(const input of patterns){
            const pattern=input.endsWith('* ')?input.slice(0,-2):input,failed=new Set(),hasDot=pattern.includes('.'),trailing=pattern.endsWith(' ');
            let seen=false,hasSmall=false,mixed=false;for(const char of pattern){if(small(char))hasSmall=true;if(seen&&upper(char))mixed=true;if(!wild(char))seen=true;}mixed&&=hasSmall;
            function occurrence(from,p){
                const wordOnly=pattern[p-1]!=='*'&&!separator(pattern[p]);if(wordOnly&&mixed&&small(pattern[p])&&!separator(pattern[p-1]))return -1;
                for(let at=from;at<name.length;at++)if(equals(pattern[p],name[at])&&(!wordOnly||!alpha(pattern[p])||boundary(at)))return at;return -1;
            }
            const permitted=(from,at,p)=>at<0||hasDot&&pattern[p-1]!=='.'&&name.slice(from,at).includes('.')?-1:at;
            const merge=(at,count,tail)=>tail[0]?.startOffset===at+count?[{startOffset:at,endOffset:tail[0].endOffset},...tail.slice(1)]:[{startOffset:at,endOffset:at+count},...tail];
            function fragment(p,at){
                if(at>=name.length||!equals(pattern[p],name[at]))return 0;let count=1;
                while(at+count<name.length&&p+count<pattern.length){if(!equals(pattern[p+count],name[at+count]))return digit(pattern[p+count])&&digit(pattern[p+count-1])&&digit(name[at+count])?0:count;count++;}return count;
            }
            function within(p,at,count){
                const middle=pattern[p-1]==='*'&&!wild(pattern[p+1])&&alpha(name[at])&&!boundary(at),minimum=middle?3:1;
                for(let size=minimum;size<count;size++)if(upper(pattern[p+size])&&pattern[p+size]!==name[at+size]){const next=occurrence(at+size,p+size),tail=next<0?null:walk(p+size,next);if(tail)return merge(at,size,tail);}
                if(p+count>=pattern.length)return [{startOffset:at,endOffset:at+count}];
                for(let size=count;size>=minimum||size>0&&wild(pattern[p+size]);size--){
                    let tail;if(wild(pattern[p+size]))tail=walk(p+size,at+size);else{const next=permitted(at+size,occurrence(at+size+1,p+size),p+size);tail=next<0?null:scan(p+size,next,false);}
                    if(tail)return merge(at,size,tail);
                }return null;
            }
            function scan(p,at,afterWildcard){
                if(at<0)return null;const key=p+':'+at+':'+afterWildcard;if(failed.has(key))return null;let longest=0;
                for(let cursor=at;cursor>=0;){
                    const plausible=!upper(pattern[p])||upper(name[cursor])||boundary(cursor)||!mixed,count=plausible?fragment(p,cursor):0;
                    if(count>longest||cursor+count===name.length&&trailing){const middle=pattern[p-1]==='*'&&!wild(pattern[p+1])&&alpha(name[cursor])&&!boundary(cursor);if(!middle)longest=count;const result=within(p,cursor,count);if(result)return result;}
                    const next=occurrence(cursor+1,p);cursor=afterWildcard?next:permitted(cursor+1,next,p);
                }failed.add(key);return null;
            }
            function walk(p,at){
                if(at<0)return null;if(!wild(pattern[p])){if(p===pattern.length)return [];const count=fragment(p,at);return count?within(p,at,count):null;}
                while(wild(pattern[p]))p++;
                if(p===pattern.length){if(trailing&&at!==name.length&&(p<2||!upper(pattern[p-2])&&!digit(pattern[p-2]))){const space=name.indexOf(' ',at);return space<0?null:[{startOffset:space,endOffset:space+1}];}return [];}
                return scan(p,occurrence(at,p),true);
            }
            let fragments;
            if(pattern.length>100){const plain=pattern.replaceAll('*',''),at=pattern[0]==='*'?name.toLowerCase().indexOf(plain.toLowerCase()):name.slice(0,plain.length).toLowerCase()===plain.toLowerCase()?0:-1;fragments=at<0?null:[{startOffset:at,endOffset:at+plain.length}];}
            else{
                const required=pattern.split('').filter(char=>!wild(char));let matched=0;
                for(let at=0;at<name.length&&matched<required.length;at++)if(equals(required[matched],name[at])){const previous=pattern.length-2;if(matched===required.length-1&&previous>=0&&alpha(pattern[previous+1])&&!wild(pattern[previous])&&(at===0||!equals(pattern[previous],name[at-1]))&&!boundary(at))continue;matched++;}
                fragments=matched===required.length?walk(0,0):null;
            }
            if(!fragments)continue;if(!fragments.length)return {score:1,fragments};
            let patternAt=-1,nextBoundary=0,skipped=0,caseScore=0,matchedUpperWord=false;
            for(let index=0;index<fragments.length;index++){const range=fragments[index];for(let at=range.startOffset;at<range.endOffset;at++){
                const newFragment=index>0&&at===range.startOffset;let isBoundary=false;
                while(nextBoundary<=at){if(nextBoundary===at)isBoundary=true;else if(newFragment)skipped++;if(digit(name[nextBoundary]))nextBoundary++;else{nextBoundary++;while(nextBoundary<name.length&&!boundary(nextBoundary))nextBoundary++;if(nextBoundary>=name.length)nextBoundary=name.length+1;}}
                do patternAt++;while(patternAt<pattern.length&&!equals(pattern[patternAt],name[at]));if(patternAt>=pattern.length)break;
                if(isBoundary)matchedUpperWord=name[at]===pattern[patternAt]&&upper(pattern[patternAt]);
                caseScore+=newFragment&&isBoundary&&small(pattern[patternAt])?-10:name[at]===pattern[patternAt]?upper(pattern[patternAt])?50:Number(isBoundary):isBoundary||small(pattern[patternAt])&&matchedUpperWord?-1:0;
            }}
            const first=fragments[0].startOffset,starts=first===0,last=fragments.at(-1).endOffset,word=starts||boundary(first)&&!boundary(first-1),separated=/[/\\]/.test(name.slice(0,first));
            const degree=(word?1000:0)+caseScore-fragments.length-skipped*10+(separated?0:2)+Number(starts)+Number(last===name.length)+(starts?10000:0);
            return {score:Math.max(1,degree*10-value.length),fragments};
        }return {score:0,fragments:null};
    }
    function rankSkills(items,query,symbol){
        query=query.trim();if(!query)return items;const folded=query.toLowerCase();
        function closeScore(value){const match=fuzzyMatch(value,query);if(!match.fragments?.length)return 0;const covered=match.fragments.reduce((sum,range)=>sum+range.endOffset-range.startOffset,0),gap=match.fragments.at(-1).endOffset-match.fragments[0].startOffset-covered;return match.score/(gap+1)**2;}
        return items.map((item,index)=>{let score;
            if(symbol==='@'){if(![item.name,item.display,'@'+item.display].some(value=>value.toLowerCase().includes(folded)))return {item,index,score:0};score=Math.max(...[item.name,item.display,'@'+item.display].map(value=>fuzzyMatch(value,query).score));}
            else if(/[/\\]/.test(query))score=Math.max(...[item.name,item.display,item.path].map(value=>fuzzyMatch(value,query).score));
            else{const direct=Math.max(closeScore(item.name),closeScore(item.display)),path=item.path.replaceAll('\\','/'),at=path.lastIndexOf('/skills/');score=Math.max(direct+(direct>0&&item.name.toLowerCase().startsWith(folded)?100:0),closeScore(at<0?'':path.slice(at+8).replace(/\/SKILL\.md$/i,'')));}
            return {item,index,score};
        }).filter(entry=>entry.score>0).sort((a,b)=>b.score-a.score||(a.item.display<b.item.display?-1:a.item.display>b.item.display?1:a.index-b.index)).map(entry=>entry.item);
    }
    function tokens(text,{textLinks=false}={}){
        const result=[],pattern=/\[((?:\\.|[^\]\\])*)\]\(((?:\\.|[^)\\])*)\)/g;let end=0;
        for(const match of String(text).matchAll(pattern)){
            const label=unescape(match[1]),path=unescape(match[2]),reference=resourceFromPath(path);
            const tab=textLinks&&tabFromPath(path);
            const app=textLinks&&path.startsWith('app://')&&appCandidate(path.slice(6),label);
            if(app){
                if(match.index>end)result.push({text:text.slice(end,match.index)});
                result.push({...app,text:match[0]});end=match.index+match[0].length;continue;
            }
            if(tab&&label===tab.label){
                if(match.index>end)result.push({text:text.slice(end,match.index)});
                result.push({...tab,text:match[0]});end=match.index+match[0].length;continue;
            }
            if(label&&reference){
                if(match.index>end)result.push({text:text.slice(end,match.index)});
                result.push({text:match[0],label,path,kind:'resource',reference});end=match.index+match[0].length;continue;
            }
            if(textLinks&&label&&textUrl(path)){
                if(match.index>end)result.push({text:text.slice(end,match.index)});
                result.push({text:match[0],label,path,kind:'link'});end=match.index+match[0].length;continue;
            }
            // Restoring a local link is presentation, never file access or a skill grant.
            if(!label || !path || /[\x00-\x1f\x7f]/.test(path) || /^[a-z][a-z0-9+.-]*:/i.test(path)&&!/^\w:[\\/]/.test(path) || path.startsWith('//'))continue;
            if(match.index>end)result.push({text:text.slice(end,match.index)});
            result.push({text:match[0],label,path,kind:label.startsWith('$')&&/[/\\]SKILL\.md$/i.test(path)?'skill':/[\\/]$/.test(path)?'directory':'file'});end=match.index+match[0].length;
        }
        if(end<text.length)result.push({text:text.slice(end)});return result;
    }
    function createEditor({document:doc=root.document,element:providedElement=null,value='',maxLength=16000,disabled=false,readOnly=false,textLinks=false,hydrateSkillMetadata=false,inlinePlacement=false,trailingCaret=false,triggers=['@','$'],cancelOnEscape=true,beforePaste=()=>{},shouldSubmit=event=>!event.ctrlKey&&!event.metaKey,getContext=()=>null,isCurrent=()=>true,
        searchFiles,listSkills,verifyResource,onChange=()=>{},onDraftChange=()=>{},onTransaction=()=>{},onSubmit=()=>{},onCancel=()=>{},onCompositionEnd=()=>{},notify=()=>{}}){
        const win=doc.defaultView||root,element=providedElement||doc.createElement('div'),panel=doc.createElement('section'),id='review-suggestions-'+(++sequence),listeners=[];
        element.className='review-comment-editor review-suggestion-editor';element.setAttribute('role','textbox');element.setAttribute('aria-label','代码评论');element.setAttribute('aria-multiline','true');element.setAttribute('data-placeholder','添加评论…');element.tabIndex=0;
        panel.className='review-suggestions';panel.id=id;panel.hidden=true;panel.setAttribute('role','listbox');panel.setAttribute('aria-label','文件与技能建议');doc.body.append(panel);
        let destroyed=false,composing=false,reparenting=false,compositionBefore=null,imeGuard=false,imeTimer,timer,controller=null,generation=0,open=false,openedScope=null,checking=false,query=null,rows=[],selected=0,loading=false,error='',partial=false,bookmark={start:0,end:0},lastText=String(value),undo=[],redo=[];
        const mentions=new Map();let insertionController=null,metadataController=null,metadataAttempted=false,skillMetadata=null,skillNames=null,skillAuthoritative=false,skillAbsenceRoots=[],lastReferences=[],skillDiscovery=null;
        const listen=(target,type,fn,options)=>{target.addEventListener(type,fn,options);listeners.push(()=>target.removeEventListener(type,fn,options));};
        const scope=()=>JSON.stringify(getContext());
        const initialScope=scope(),metadataCurrent=()=>!destroyed&&!disabled&&isCurrent()&&scope()===initialScope,valid=()=>!readOnly&&metadataCurrent();
        const canonicalRoot=path=>{const value=String(path||'').replace(/\\/g,'/').replace(/\/$/,'');return /^[A-Za-z]:\//.test(value)||value.startsWith('//')?value.toLocaleLowerCase():value;};
        const sourceItems=(result,project)=>{
            if(Array.isArray(result))return result;
            if(result?.kind==='skill-catalog'){
                if(JSON.stringify(result.context)!==scope()||!Array.isArray(result.items))throw Error('建议来源已变化，请重新输入查询。');
                return result.items;
            }
            if(result?.project_id!==project?.id || canonicalRoot(result?.root)!==canonicalRoot(project?.path) || !Array.isArray(result?.items))throw Error('建议来源已变化，请重新输入查询。');
            return result.items;
        };
        const skillPathKey=path=>String(path).replace(/\\/g,'/').replace(/\/+$/,'').toLowerCase();
        function skillAppearance(token){
            const name=token.label.slice(1),at=name.indexOf('?');if(!hydrateSkillMetadata||at<0)return {name};
            const params=new URLSearchParams(name.slice(at+1));return params.has('label')||params.has('icon')?{name:name.slice(0,at),displayLabel:params.get('label')?.trim()||null}:{name};
        }
        function resolveSkill(token,reference){
            if(!skillMetadata)return undefined;
            const path=skillPathKey(reference?.path??token.path);if(skillMetadata.has(path))return skillMetadata.get(path)??undefined;
            if(!skillAuthoritative)return undefined;
            const covered=value=>!value.split(/[\\/]/).some(part=>part==='.'||part==='..')&&skillAbsenceRoots.some(root=>skillPathKey(value)===root||skillPathKey(value).startsWith(root+'/'));
            if(!covered(token.path)||reference?.path&&!covered(reference.path))return undefined;
            return skillNames.get((reference?.name??skillAppearance(token).name).toLowerCase())??null;
        }
        function getDraftText(){
            return parts().map(part=>{
                const reference=part.node.skillReference;if(!reference?.synchronized)return part.text;if(!reference.path)return '';
                const label=reference.promptLabel??('$'+reference.name),token=tokens(part.text)[0];
                return token?.label===label&&token.path===reference.path?part.text:link(label,reference.path);
            }).join('');
        }
        function getSubmissionText(){return valid()&&!composing?getDraftText():getText();}
        function getSkillReferences(){
            if(!metadataCurrent()||composing)return [];
            return parts().filter(part=>part.node.dataset?.mentionKind==='skill'&&part.node.skillReference?.path).map(part=>({name:part.node.skillReference.name,path:part.node.skillReference.path}));
        }
        function getAppIds(){
            return valid()&&!composing?parts().filter(part=>part.node.dataset?.mentionKind==='app').map(part=>part.node.dataset.appId):[];
        }
        function getResourceReferences(){
            return metadataCurrent()&&!composing?tokens(getDraftText()).filter(token=>token.kind==='resource').map(token=>token.reference):[];
        }
        function getNativeSkillText(){
            return parts().map(part=>{const reference=part.node.skillReference;return reference?reference.path?reference.name:'':part.text;}).join('');
        }
        function syncSkillAppearance(){
            if(!skillMetadata||!metadataCurrent()||composing||!element.isConnected)return;
            const before=getDraftText();
            for(const part of parts()){
                if(part.node.dataset?.mentionKind!=='skill')continue;
                const token=tokens(part.text)[0],reference=part.node.skillReference,item=token&&resolveSkill(token,reference);if(!reference)continue;
                if(item===null){reference.path='';reference.synchronized=true;}
                else if(item&&!(item.referenceable===false&&skillPathKey(item.path)!==skillPathKey(reference.path))){reference.path=item.path;reference.name=item.name;reference.item=item;reference.synchronized=true;mentions.set(part.text,item);}
                part.node.setAttribute('aria-invalid',String(reference.synchronized&&!reference.path));
                if(reference.item)part.node.childNodes[1].textContent=skillAppearance(token).displayLabel||reference.item.display;
            }
            // Native history-free metadata transactions still notify the route draft.
            // Keep the live coordinate text intact so this does not reset selection/undo.
            const text=getDraftText();if(text!==before)onDraftChange(text);
        }
        function acceptSkillMetadata(result,project){
            if(!hydrateSkillMetadata||result?.cached)return;
            const items=sourceItems(result,project),metadata=result?.skill_metadata;
            skillAuthoritative=false;
            if(result?.kind==='skill-catalog'?result.source!=='native'&&result.metadataComplete!==true:metadata?metadata.scan_complete!==true:result?.complete!==true)return;
            const values=result?.metadataItems??metadata?.items??items;if(!Array.isArray(values))return;
            skillMetadata=new Map();skillNames=new Map();skillAuthoritative=result?.source==='native'&&result.complete===true&&result.authoritative===true;
            skillAbsenceRoots=skillAuthoritative?(result.reference_access?.absence_roots??[]).map(skillPathKey):[];
            for(const value of values){const item=value?.kind==='skill'&&candidate({...value,enabled:true});if(!item)continue;const path=skillPathKey(item.path),name=item.name.toLowerCase();skillMetadata.set(path,skillMetadata.has(path)?null:item);skillNames.set(name,skillNames.has(name)?null:item);}
            syncSkillAppearance();
        }
        function loadSkillMetadata(){
            if(!hydrateSkillMetadata||!listSkills||!tokens(getText()).some(token=>token.kind==='skill'))return;
            if(skillMetadata){syncSkillAppearance();return;}if(metadataAttempted)return;
            const context=getContext(),project=context?.project;if(!metadataCurrent())return;
            metadataAttempted=true;metadataController=new AbortController();
            Promise.resolve().then(()=>metadataCurrent()?listSkills({project,context,signal:metadataController.signal}):null).then(result=>{
                if(!metadataCurrent()||metadataController.signal.aborted)return;
                acceptSkillMetadata(result,project);
            }).catch(()=>{});
        }
        function parts(){
            const result=[];let offset=0;
            function walk(node){
                if(trailingCaret&&node.dataset?.reviewTrailingBreak!==undefined)return;
                if(node.nodeType===3){const text=node.nodeValue||'';result.push({node,text,start:offset});offset+=text.length;return;}
                if(textLinks&&node.dataset?.reviewLinkHref!==undefined){const label=node.textContent||'',text=label===node.dataset.reviewLinkLabel?node.dataset.reviewLinkSource:link(label,node.dataset.reviewLinkHref);result.push({node,text,label,start:offset,link:true});offset+=text.length;return;}
                if(node.dataset?.reviewMention!==undefined){const text=node.dataset.reviewMention;result.push({node,text,start:offset,atomic:true});offset+=text.length;return;}
                if(node.tagName==='BR'){result.push({node,text:'\n',start:offset,atomic:true});offset++;return;}
                const block=node!==element&&['DIV','P'].includes(node.tagName);if(block&&offset&&result.at(-1)?.text.slice(-1)!=='\n'){result.push({node,text:'\n',start:offset,before:true});offset++;}
                for(const child of node.childNodes)walk(child);
            }
            walk(element);return result;
        }
        function getText(){return parts().map(part=>part.text).join('');}
        function labelOffset(part,raw){const source=part.text.slice(1,part.text.lastIndexOf(']('));let count=0,at=0;while(at<source.length&&at<raw-1){at+=source[at]==='\\'&&/[\\\[\]()]/.test(source[at+1]||' ')?2:1;count++;}return Math.min(count,part.label.length);}
        function rawOffset(part,at){const source=part.text.slice(1,part.text.lastIndexOf(']('));let count=0,raw=0;while(raw<source.length&&count<at){raw+=source[raw]==='\\'&&/[\\\[\]()]/.test(source[raw+1]||' ')?2:1;count++;}return raw+1;}
        function labelPoint(element,node,offset){if(element===node)return node.nodeType===3?offset:Array.from(node.childNodes).slice(0,offset).reduce((sum,child)=>sum+child.textContent.length,0);let length=0;for(const child of element.childNodes){if(child===node||child.contains?.(node))return length+labelPoint(child,node,offset);length+=child.textContent.length;}return length;}
        function labelBoundary(element,offset){for(const child of element.childNodes){if(offset<=child.textContent.length)return child.nodeType===3?[child,offset]:labelBoundary(child,offset);offset-=child.textContent.length;}return [element,element.childNodes.length];}
        function point(node,offset){
            let end=0;
            for(const part of parts()){
                if(part.link&&(part.node===node||part.node.contains(node)))return part.start+rawOffset(part,labelPoint(part.node,node,offset));
                if(part.node===node){if(part.before){end=part.start+part.text.length;continue;}return part.start+(part.atomic?offset?part.text.length:0:Math.min(offset,part.text.length));}
                if(node.nodeType===1){const children=Array.from(node.childNodes),at=children.findIndex(child=>child===part.node||child.contains?.(part.node));if(at<0)continue;if(at>=offset)return part.start;end=part.start+part.text.length;}
            }
            return end;
        }
        function getSelection(){
            const selection=doc.getSelection?.();if(selection?.rangeCount&&element.contains(selection.anchorNode)&&element.contains(selection.focusNode)){
                const a=point(selection.anchorNode,selection.anchorOffset),b=point(selection.focusNode,selection.focusOffset);bookmark={start:Math.min(a,b),end:Math.max(a,b),backward:a>b};
            }
            return {...bookmark};
        }
        function boundary(offset){
            for(const part of parts())if(offset<=part.start+part.text.length){
                if(part.link){const at=offset-part.start;if(at>0&&at<part.text.length)return labelBoundary(part.node,labelOffset(part,at));const parent=part.node.parentNode;return [parent,Array.from(parent.childNodes).indexOf(part.node)+(at>0?1:0)];}
                if(!part.atomic&&!part.before)return [part.node,Math.max(0,offset-part.start)];
                if(part.before && offset>part.start)return [part.node,0];
                const parent=part.node.parentNode,index=Array.from(parent.childNodes).indexOf(part.node);return [parent,index+(offset>part.start?1:0)];
            }
            return [element,element.childNodes.length];
        }
        function restoreSelection(selection){
            bookmark={...selection};const current=doc.getSelection?.();if(!current)return;
            const a=boundary(selection.start),b=boundary(selection.end);const range=doc.createRange();range.setStart(...a);range.setEnd(...b);current.removeAllRanges();current.addRange(range);if(selection.backward&&current.setBaseAndExtent)current.setBaseAndExtent(...b,...a);
        }
        function getTypedSuggestion(symbol){
            if(!valid()||composing||imeGuard)return null;
            const selection=getSelection();if(selection.start!==selection.end)return null;
            for(let node=doc.getSelection?.()?.anchorNode;node&&node!==element;node=node.parentNode)if(node.tagName==='PRE')return null;
            let prefix='',positions=[];
            for(const part of parts()){
                if(part.start>=selection.start)break;
                const end=part.start+part.text.length;
                if(part.atomic||part.before){if(selection.start<end)return null;prefix='';positions=[];continue;}
                const text=part.link?part.label.slice(0,selection.start<end?labelOffset(part,selection.start-part.start):part.label.length):part.text.slice(0,selection.start-part.start);
                for(let at=0;at<text.length;at++)if(text[at]==='\n'){prefix='';positions=[];}else{prefix+=text[at];positions.push(part.start+(part.link?rawOffset(part,at):at));}
            }
            const match=/(?:^|\s)([/@$>])([\p{L}\p{N}\p{M}.:_/\\-]*)$/u.exec(prefix)||/(?:^|\s)(\/)(?!\s)([\p{L}\p{N}\p{M}.:_\\ -]*)$/u.exec(prefix);
            // The native @/$ match wins over a slash embedded inside its query.
            const at=/(?:^|[\s([{])@(?!\s)([^@]*)$/u.exec(prefix),skill=/(?:^|[\s([{])\$(?!\s)([^$]*)$/u.exec(prefix);
            let trigger=match?.[1],query=match?.[2];
            if(at&&(!skill||at.index>skill.index)){trigger='@';query=at[1];}else if(skill){trigger='$';query=skill[1];}
            if(trigger!==symbol||query===undefined)return null;
            const from=positions[prefix.length-query.length-1];if(from===undefined)return null;
            return {query,range:{from,to:selection.start},selection,text:getText(),scope:scope()};
        }
        const getSlashSuggestion=()=>getTypedSuggestion('/'),getMentionSuggestion=()=>getTypedSuggestion('@');
        function menuQuery(range=getSelection()){
            if(!textLinks)return trigger(getText(),range.start,range.end);
            for(const symbol of triggers){const suggestion=getTypedSuggestion(symbol);if(suggestion)return {symbol,query:suggestion.query,from:suggestion.range.from,to:suggestion.range.to};}return null;
        }
        function suggestionReplacement(from,to,value,atomic){
            const segments=parts(),text=getText(),within=segments.find(part=>part.link&&from>part.start&&to<part.start+part.text.length&&labelOffset(part,to-part.start)<part.label.length);
            // Text completion retains the mark only when both endpoints remain
            // within it. Native mention nodes themselves never inherit the mark.
            if(!atomic&&within){const a=labelOffset(within,from-within.start),b=labelOffset(within,to-within.start),label=within.label.slice(0,a)+value+within.label.slice(b),caret=within.start+1+escapeLabel(label.slice(0,a+value.length)).length;
                return {text:text.slice(0,within.start)+link(label,within.node.dataset.reviewLinkHref)+text.slice(within.start+within.text.length),caret};}
            let prefix='',suffix='',after='';
            for(const part of segments){
                const end=part.start+part.text.length;
                if(end<=from){prefix+=part.text;continue;}
                if(part.start>=to){suffix+=part.text;after+=part.atomic?'\ufffc':part.link?part.label:part.text;continue;}
                if(part.link){const a=labelOffset(part,Math.max(0,from-part.start)),b=labelOffset(part,Math.min(part.text.length,to-part.start)),href=part.node.dataset.reviewLinkHref;
                    if(a)prefix+=link(part.label.slice(0,a),href);if(b<part.label.length){suffix+=link(part.label.slice(b),href);after+=part.label.slice(b);}}
                else{prefix+=part.text.slice(0,Math.max(0,from-part.start));suffix+=part.text.slice(Math.max(0,to-part.start));after+=part.text.slice(Math.max(0,to-part.start));}
            }
            return {text:prefix+value+suffix,caret:prefix.length+value.length,insertStart:prefix.length,after,prefix,suffix};
        }
        function textReplacement(from,to,value,paragraphs=false){
            const before=getText(),segments=parts();
            // Offsets still belong to the serialized textarea adapter. Explicit
            // source edits inside a hidden href are not editable-label ranges.
            const hidden=at=>segments.some(part=>part.link&&at>part.start+rawOffset(part,part.label.length)&&at<part.start+part.text.length);
            if(!textLinks||hidden(from)||hidden(to))return {text:before.slice(0,from)+value+before.slice(to),selection:range=>range};
            let size=0;const runs=segments.map(part=>{const run={...part,offset:size,label:part.link?part.label:part.text,href:part.link?part.node.dataset.reviewLinkHref:null};size+=run.label.length;return run;});
            function visible(at){for(const run of runs)if(at<=run.start+run.text.length)return run.offset+(run.link?labelOffset(run,at-run.start):Math.max(0,at-run.start));return size;}
            const start=visible(from),end=visible(to),at=position=>runs.find(run=>run.offset<=position&&position<run.offset+run.label.length);
            const right=at(start),last=at(end),left=at(start-1);
            // Native link marks are noninclusive. A range keeps the first mark
            // only if it is also present just after the range's end.
            const href=right?.href&&right.href===(from===to?left?.href:last?.href)?right.href:null;
            const result=[];
            function append(text,href,source,merge=false){if(!text)return;const previous=result.at(-1);if(merge&&href&&previous?.href===href){previous.label+=text;delete previous.source;}else result.push({label:text,href,source});}
            for(const run of runs){const count=Math.min(run.label.length,start-run.offset);if(count>0)append(run.label.slice(0,count),run.href,count===run.label.length?run.text:undefined);}
            // The long-paste marker is 890's existing attachment placeholder;
            // embedding its escaped spelling in a link would lose its payload.
            const inherit=href&&!/^\[粘贴文本:[a-f0-9]{12}\]$/.test(value);
            let inserted=0;const valueRuns=[];
            function insert(text,mark,source){valueRuns.push({text:source??text,label:text,href:mark,start:inserted});inserted+=text.length;append(text,mark,source,true);}
            if(inherit){const split=paragraphs?value.indexOf('\n'):-1;if(split<0)insert(value,href);else{insert(value.slice(0,split),href);insert(value.slice(split),null);}}
            else for(const token of tokens(value,{textLinks}))insert(token.kind==='link'?token.label:token.text,token.kind==='link'?token.path:null,token.text);
            let first=true;for(const run of runs){const cut=Math.max(0,end-run.offset);if(cut<run.label.length){append(run.label.slice(cut),run.href,cut===0?run.text:undefined,first);first=false;}}
            let text='',offset=0;for(const run of result){run.start=text.length;run.offset=offset;run.text=run.source??(run.href?link(run.label,run.href):run.label);text+=run.text;offset+=run.label.length;}
            function raw(position,bias){
                for(let index=0;index<result.length;index++){const run=result[index],end=run.offset+run.label.length;if(position>end||position===end&&bias>0&&index<result.length-1)continue;const count=Math.max(0,position-run.offset);return run.start+(run.href?rawOffset(run,count):count);}
                return text.length;
            }
            function insertedVisible(position){let raw=0;for(const run of valueRuns){if(position<=raw+run.text.length)return run.start+(run.href?labelOffset(run,position-raw):position-raw);raw+=run.text.length;}return inserted;}
            function map(position,bias){
                if(position<from)return raw(visible(position),bias);
                if(position>from+value.length)return raw(visible(position-value.length+to-from)-end+start+inserted,bias);
                if(position===from+value.length)return raw(start+inserted,-1);
                return raw(start+(inherit?position-from:insertedVisible(position-from)),bias);
            }
            return {text,selection:range=>({...range,start:map(range.start,1),end:map(range.end,-1)})};
        }
        async function verifySkill(item,signal,stillCurrent){
            const response=await listSkills({project:getContext()?.project,context:getContext(),signal,cache:'fresh'});
            if(!stillCurrent())return null;
            acceptSkillMetadata(response,getContext()?.project);
            const chosen=sourceItems(response,getContext()?.project).map(candidate).find(value=>value?.kind==='skill'&&value.referenceable!==false&&value.name===item.name&&value.path===item.path);
            if(!chosen)throw Object.assign(Error('此技能已不可用，请重新输入查询。'),{unavailable:true});return chosen;
        }
        function insertCandidate(chosen,current,complete=false){
            mentions.set(chosen.text,chosen);const completion=complete&&chosen.kind==='directory';
            const replacement=suggestionReplacement(current.from+(completion?1:0),current.to,completion?chosen.path:chosen.text,!completion);
            if(!completion&&!/^\s/.test(replacement.after)){replacement.text=replacement.prefix+chosen.text+' '+replacement.suffix;replacement.caret++;}
            const at=replacement.caret;close();if(!change(replacement.text,{start:at,end:at}))return false;
            if(hydrateSkillMetadata&&chosen.kind==='skill'){const inserted=parts().find(part=>part.start===replacement.insertStart&&part.text===chosen.text);if(inserted?.node.skillReference)Object.assign(inserted.node.skillReference,{name:chosen.name,path:chosen.path,promptLabel:null,item:chosen,synchronized:true});}
            element.focus({preventScroll:true});restoreSelection({start:at,end:at});if(complete&&chosen.kind==='directory')refresh();return true;
        }
        async function insertSuggestion(item,suggestion,{signal,isCurrent:callerCurrent=()=>true,complete=false,verifyBrowserTab,verifyApp}={},symbol='/'){
            if(!suggestion||insertionController&&!insertionController.signal.aborted)return false;
            const same=()=>valid()&&!composing&&!imeGuard&&callerCurrent()&&JSON.stringify(getTypedSuggestion(symbol))===JSON.stringify(suggestion);
            if(!same()||signal?.aborted)return false;
            const control=new AbortController();insertionController=control;
            const abort=()=>control.abort();signal?.addEventListener('abort',abort,{once:true});
            const current=()=>insertionController===control&&!control.signal.aborted&&same();
            try{
                let chosen;
                if(item.kind==='app'&&verifyApp){
                    chosen=verifyApp(item.id);
                    if(!chosen)throw Object.assign(Error('此应用当前不可用。'),{unavailable:true});
                }else if(item.kind==='browser-tab'&&verifyBrowserTab){
                    chosen=await verifyBrowserTab(item,control.signal);
                    if(current()&&chosen?.path!==item.path)throw Object.assign(Error('此浏览器标签页已变化，请重新选择。'),{unavailable:true});
                }
                else if(item.kind==='resource'&&verifyResource){
                    const result=await verifyResource(item.reference,{signal:control.signal});
                    if(current())chosen=candidate({kind:'resource',reference:result});
                    if(current()&&(!chosen||chosen.reference.server_id!==item.reference.server_id||chosen.reference.uri!==item.reference.uri||chosen.reference.source_revision!==item.reference.source_revision||JSON.stringify(chosen.reference.scope)!==JSON.stringify(item.reference.scope)))throw Object.assign(Error('MCP 资源来源已改变，请重新选择。'),{unavailable:true});
                }
                else if(item.kind==='skill')chosen=await verifySkill(item,control.signal,current);
                else if(symbol==='@'&&searchFiles&&getContext()?.project){
                    const response=await searchFiles({project:getContext().project,context:getContext(),query:suggestion.query,signal:control.signal});
                    if(current())chosen=sourceItems(response,getContext().project).map(candidate).find(value=>value&&value.kind===item.kind&&value.path===item.path&&value.fs_path===item.fs_path);
                    if(current()&&!chosen)throw Object.assign(Error('此文件或目录已不可引用，请重新输入查询。'),{unavailable:true});
                }
                return chosen&&current()?insertCandidate(chosen,suggestion.range,complete):false;
            }catch(error){if(current())notify(error.unavailable?error.message:symbol==='/'?'技能状态核对失败，请重新输入查询。':'引用状态核对失败，请重新输入查询。');return false;}
            finally{signal?.removeEventListener('abort',abort);if(insertionController===control)insertionController=null;}
        }
        const insertSkillSuggestion=(item,suggestion,options)=>insertSuggestion({...item,kind:'skill'},suggestion,options,'/');
        const insertMentionSuggestion=(item,suggestion,options)=>insertSuggestion(item,suggestion,options,'@');
        function iconFor(kind){
            if(kind==='browser-tab'||kind==='app'){
                const icon=doc.createElement('span'),glyph=doc.createElement('i');icon.className='review-mention-icon';icon.setAttribute('aria-hidden','true');glyph.setAttribute('data-lucide',kind==='app'?'puzzle':'globe');icon.append(glyph);root.lucide?.createIcons({root:icon});return icon;
            }
            const icon=doc.createElement('span');icon.className='review-mention-icon';icon.setAttribute('aria-hidden','true');const data=ICONS[kind]||ICONS.file;
            const svg=doc.createElementNS?doc.createElementNS('http://www.w3.org/2000/svg','svg'):doc.createElement('svg');svg.setAttribute('viewBox',data.viewBox);svg.setAttribute('fill','currentColor');
            for(const value of data.paths){const path=doc.createElementNS?doc.createElementNS('http://www.w3.org/2000/svg','path'):doc.createElement('path');path.setAttribute('d',value);path.setAttribute('fill-rule','evenodd');path.setAttribute('clip-rule','evenodd');svg.append(path);}icon.append(svg);return icon;
        }
        // Reference objects belong to occurrences. Metadata changes share these
        // objects with undo snapshots without adding a user edit or changing offsets.
        function referenceSnapshot(){return parts().filter(part=>part.node.skillReference).map(part=>({start:part.start,text:part.text,reference:part.node.skillReference}));}
        function syncTrailingCaret(text){
            if(!trailingCaret)return;
            const marker=Array.from(element.childNodes).find(node=>node.dataset?.reviewTrailingBreak!==undefined);
            if(/\n$/.test(text)){if(!marker){const node=doc.createElement('br');node.dataset.reviewTrailingBreak='';element.append(node);}}
            else marker?.remove();
        }
        function paint(text,references=[]){
            element.replaceChildren();let offset=0;
            for(const token of tokens(text,{textLinks})){
                const at=offset;offset+=token.text.length;
                if(!token.kind){element.append(doc.createTextNode(token.text));continue;}
                if(token.kind==='link'){const mark=doc.createElement('span');mark.className='chat-latest-edit-text-link';mark.dataset.reviewLinkHref=token.path;mark.dataset.reviewLinkSource=token.text;mark.dataset.reviewLinkLabel=token.label;mark.title=token.path;mark.append(doc.createTextNode(token.label));element.append(mark);continue;}
                const chip=doc.createElement('span');chip.className='review-mention-chip';chip.contentEditable='false';chip.dataset.reviewMention=token.text;chip.dataset.mentionKind=token.kind;if(!hydrateSkillMetadata||token.kind!=='skill')chip.title=token.kind==='resource'?token.reference.server_id+' · '+token.reference.uri:token.path;chip.setAttribute('aria-label',token.label);
                if(token.kind==='app'){chip.dataset.appId=token.id;chip.title=token.label;}
                if(token.kind==='browser-tab'){chip.title=token.description;chip.setAttribute('aria-label',token.label+' '+token.description);chip.setAttribute('role','group');chip.tabIndex=0;}
                const icon=iconFor(token.kind);const label=doc.createElement('span'),appearance=token.kind==='skill'?skillAppearance(token):{name:token.label};
                if(hydrateSkillMetadata&&token.kind==='skill')chip.skillReference=references.find(value=>value.start===at&&value.text===token.text)?.reference??{name:appearance.name,path:token.path,promptLabel:token.label,synchronized:false,item:null};
                label.textContent=appearance.displayLabel || chip.skillReference?.item?.display || mentions.get(token.text)?.display || appearance.name;
                if(token.kind==='browser-tab'&&label.textContent.length>60)label.textContent=label.textContent.slice(0,59)+'…';
                chip.append(icon,label);element.append(chip);
            }
            if(!element.childNodes.length)element.append(doc.createTextNode(''));
            syncTrailingCaret(text);loadSkillMetadata();
        }
        function close(preserveDiscovery=false){generation++;controller?.abort();controller=null;if(!preserveDiscovery){skillDiscovery?.controller.abort();skillDiscovery=null;}win.clearTimeout(timer);open=false;checking=false;openedScope=null;query=null;panel.hidden=true;if(element.getAttribute('aria-controls')===id){element.removeAttribute('aria-controls');element.removeAttribute('aria-activedescendant');element.setAttribute('aria-expanded','false');}}
        function displaySkills(project,context){
            if(skillDiscovery&&skillDiscovery.scope===scope()&&!skillDiscovery.controller.signal.aborted)return skillDiscovery.promise;
            skillDiscovery?.controller.abort();const entry={scope:scope(),controller:new AbortController()};skillDiscovery=entry;
            entry.promise=Promise.resolve().then(()=>entry.controller.signal.aborted?Promise.reject(Object.assign(Error('cancelled'),{name:'AbortError'})):listSkills({project,context,signal:entry.controller.signal,cache:'display'}));
            const finish=()=>{if(skillDiscovery===entry)skillDiscovery=null;};entry.promise.then(finish,finish);return entry.promise;
        }
        function position(){
            if(!open)return;if(!element.isConnected||!valid()){close();return;}
            if(inlinePlacement){
                // Native typed @ anchors before its trigger; $ anchors just after it.
                // Read the owning text node so a preceding chip/BR cannot supply an empty caret.
                const part=parts().find(part=>!part.atomic&&!part.before&&part.start<=query.from&&part.start+part.text.length>query.from);
                if(!part){close();return;}
                const range=doc.createRange(),offset=query.from-part.start+(query.symbol==='$'?1:0),point=part.link?labelBoundary(part.node,labelOffset(part,offset)):[part.node,offset];range.setStart(...point);range.setEnd(...point);
                const caret=range.getClientRects()[0];
                if(!caret||caret.bottom<=0||caret.top>=win.innerHeight){close();return;}
                // The workbench scales body with a transform; its portal already inherits
                // that scale. Convert viewport coordinates once, without applying zoom again.
                const transform=win.getComputedStyle?.(doc.body).transform||'',matrix=/^matrix\(([^)]+)\)$/.exec(transform)?.[1].split(',').map(Number);
                const scaled=matrix&&matrix[0]>0&&matrix[0]===matrix[3]&&matrix[1]===0&&matrix[2]===0,scale=scaled?matrix[0]:1,origin=scaled?doc.body.getBoundingClientRect():{left:0,top:0};
                const anchor=(element.closest?.('.chat-latest-edit-form')||element).getBoundingClientRect(),above=anchor.top/scale,below=(win.innerHeight-anchor.bottom)/scale;
                let side=below<240&&above>below?'top':'bottom';
                const override=query.symbol==='$'?win.getComputedStyle?.(element).getPropertyValue('--composer-overlay-placement').trim():'';
                if(override==='top'||override==='bottom')side=override;
                const width=Math.min(360,Math.max(win.innerWidth/scale-24,0)),left=Math.max(12,Math.min((caret.left-origin.left)/scale,win.innerWidth/scale-width-12));
                panel.style.width=width+'px';panel.style.left=left+'px';panel.style.top=((side==='top'?caret.top:caret.bottom)-origin.top)/scale+(side==='top'?-8:8)+'px';panel.style.bottom='auto';panel.style.transform=side==='top'?'translateY(-100%)':'none';
                panel.style.maxHeight='min(var(--max-height-suggestion-menu, 320px), var(--composer-overlay-available-height, var(--max-height-suggestion-menu, 320px)))';return;
            }
            const rect=element.getBoundingClientRect(),width=Math.min(rect.width,win.innerWidth-16),height=Math.min(240,Math.max(rect.top,win.innerHeight-rect.bottom)-16),above=rect.top>=height+8;
            panel.style.width=width+'px';panel.style.maxHeight=Math.max(80,height)+'px';panel.style.left=Math.max(8,Math.min(rect.left,win.innerWidth-width-8))+'px';panel.style.top=above?'auto':rect.bottom+4+'px';panel.style.bottom=above?win.innerHeight-rect.top+4+'px':'auto';
        }
        function mark(scroll=false){rows.forEach((row,index)=>{row.node.setAttribute('aria-selected',String(index===selected));row.node.classList.toggle('is-selected',index===selected);});const row=rows[selected];if(row){element.setAttribute('aria-activedescendant',row.node.id);if(scroll)row.node.scrollIntoView?.({block:'nearest'});}else element.removeAttribute('aria-activedescendant');}
        function status(message){const node=doc.createElement('p');node.className='review-suggestion-status';node.setAttribute('role','status');node.textContent=message;panel.append(node);}
        function render(items=[]){
            const key=rows[selected]?.item.key;rows=[];panel.replaceChildren();
            for(const item of items){const node=doc.createElement('button'),index=rows.length;node.type='button';node.tabIndex=-1;node.id=id+'-'+index;node.className='review-suggestion-row';node.setAttribute('role','option');node.title=item.path;
                const label=doc.createElement('span');label.textContent=item.display;const detail=doc.createElement('small');detail.textContent=item.description||item.relative_directory||item.path;node.append(iconFor(item.kind),label,detail);node.addEventListener('pointerdown',event=>event.preventDefault());node.addEventListener('pointermove',()=>{selected=index;mark();});node.addEventListener('click',()=>choose(index,false));panel.append(node);rows.push({item,node});}
            if(loading)status('正在加载…');if(error)status(error);if(partial)status(partial==='catalog'?'目录不完整，仅显示已确认的部分候选。':'仅显示部分匹配，请继续输入以缩小范围。');if(!loading&&!error&&!partial&&!rows.length)status(query?.symbol==='@'&&!query.query?'输入名称搜索项目文件':'没有匹配的文件或技能');selected=Math.max(0,rows.findIndex(row=>row.item.key===key));mark();position();
        }
        function refresh(){
            const range=getSelection();let next=valid()&&!composing?menuQuery(range):null;if(next&&!triggers.includes(next.symbol))next=null;
            if(!next){close();return;}
            const text=getText();let offset=0;for(const token of tokens(text,{textLinks})){if(token.kind&&token.kind!=='link'&&offset<=range.start&&offset+token.text.length>range.start){close();return;}offset+=token.text.length;}
            close(true);open=true;openedScope=scope();query=next;panel.hidden=false;element.setAttribute('aria-controls',id);element.setAttribute('aria-expanded','true');element.setAttribute('aria-autocomplete','list');loading=true;error='';partial=false;render();
            if(!open)return;
            const ticket=generation,captured=scope(),selection={...range};controller=new AbortController();const signal=controller.signal;
            const current=()=>valid()&&open&&ticket===generation&&captured===scope()&&text===getText()&&JSON.stringify(getSelection())===JSON.stringify(selection);
            timer=win.setTimeout(async()=>{
                const request=getContext(),project=request?.project;
                const calls=[next.symbol==='@'&&next.query.trim()&&searchFiles?Promise.resolve().then(()=>searchFiles({project,query:next.query.trim(),signal})):Promise.resolve([]),listSkills&&(next.symbol==='$'||next.query.trim())?displaySkills(project,request):Promise.resolve([])];
                const results=await Promise.allSettled(calls);if(!current()){if(ticket===generation)close();return;}
                const items=[];for(const [index,result] of results.entries())if(result.status==='fulfilled'){
                    let values;try{values=sourceItems(result.value,project);if(index===1)acceptSkillMetadata(result.value,project);}catch(failure){error=failure.message;continue;}if(result.value?.complete===false)partial=result.value?.kind==='skill-catalog'?'catalog':partial||true;
                    for(const value of values){const item=candidate(value);if(!item || index===1&&item.kind!=='skill' || index===0&&item.kind==='skill')continue;
                        if(item.kind==='skill'&&next.symbol==='@'&&!next.query.trim())continue;
                        items.push(item);}
                }else if(result.reason?.name!=='AbortError')error='建议加载失败，请重新输入查询重试。';
                const unique=[...new Map(items.map(item=>[item.key,item])).values()];loading=false;render([...unique.filter(item=>item.kind!=='skill'),...rankSkills(unique.filter(item=>item.kind==='skill'),next.query,next.symbol)]);if(!rows.length&&!error&&/\s/.test(next.query)&&next.query.trim())close();
            },100);
        }
        function change(text,selection,history=true,references=null){
            if(text.length>maxLength){close();notify('评论正文超过 '+maxLength+' 字符。');return false;}
            const range=getSelection(),before=getText();
            if(history&&text!==lastText){undo.push({text:lastText,selection:range,references:referenceSnapshot()});if(undo.length>100)undo.shift();redo=[];}
            if(references===null)references=referenceSnapshot().filter(value=>value.start+value.text.length<=range.start||value.start>=range.end).map(value=>({...value,start:value.start>=range.end?value.start+text.length-before.length:value.start}));
            paint(text,references);lastText=text;lastReferences=referenceSnapshot();restoreSelection(selection);onChange(text);onTransaction();return true;
        }
        async function choose(index,complete){
            const item=rows[index]?.item,range=getSelection(),current=menuQuery(range);
            if(!valid()||!open||checking||openedScope!==scope()||!item||!current||JSON.stringify(current)!==JSON.stringify(query))return false;
            const text=getText(),ticket=generation,captured=scope();let chosen=item;
            if(item.kind==='skill'){
                if(!listSkills)return false;checking=true;loading=true;error='';render(rows.map(row=>row.item));
                const stillCurrent=()=>valid()&&open&&ticket===generation&&captured===scope()&&text===getText()&&JSON.stringify(range)===JSON.stringify(getSelection());
                try{
                    chosen=await verifySkill(item,controller.signal,stillCurrent);if(!chosen){if(ticket===generation)close();return false;}
                }catch(failure){if(stillCurrent()){loading=false;checking=false;error=failure.unavailable?failure.message:'技能状态核对失败，请重新输入查询。';render([]);}return false;}
            }
            return insertCandidate(chosen,current,complete);
        }
        function plainInsert(text){
            const selection=getSelection(),segments=parts(),url=textLinks&&selection.start!==selection.end?textUrl(text):null;
            const touched=segments.filter(part=>part.start<selection.end&&part.start+part.text.length>selection.start);
            function splitSelection(){
                let prefix='',label='',suffix='';
                for(const part of segments){const from=Math.max(0,selection.start-part.start),to=Math.min(part.text.length,selection.end-part.start);
                    if(to<=0){suffix+=part.text;continue;}if(from>=part.text.length){prefix+=part.text;continue;}
                    if(part.link){const a=labelOffset(part,from),b=labelOffset(part,to),href=part.node.dataset.reviewLinkHref;prefix+=a?link(part.label.slice(0,a),href):'';label+=part.label.slice(a,b);suffix+=b<part.label.length?link(part.label.slice(b),href):'';}
                    else{prefix+=part.text.slice(0,from);label+=part.text.slice(from,to);suffix+=part.text.slice(to);}
                }
                return {prefix,label,suffix};
            }
            if(url&&touched.length&&!touched.some(part=>part.atomic)){
                const {prefix,label,suffix}=splitSelection();if(label.trim()){const inserted=link(label,url),at=prefix.length+inserted.length;close(true);if(change(prefix+inserted+suffix,{start:at,end:at}))refresh();return;}
            }
            text=text.replace(/\r\n?/g,'\n');const replacement=textReplacement(selection.start,selection.end,text,true),at=selection.start+text.length;close(true);if(change(replacement.text,replacement.selection({start:at,end:at})))refresh();
        }
        function copySelection(event,cut=false){
            if(!textLinks||event.defaultPrevented)return;
            if(cut&&(!valid()||composing||imeGuard)){event.preventDefault();return;}
            if(destroyed||!isCurrent()||scope()!==initialScope)return;
            const current=doc.getSelection?.();if(!current?.rangeCount||!element.contains(current.anchorNode)||!element.contains(current.focusNode))return;
            const range=getSelection();if(range.start===range.end)return;if(!event.clipboardData?.setData){if(cut)event.preventDefault();return;}
            let text='',marked='',href=null;const flush=()=>{if(marked)text+=link(marked,href);marked='';href=null;};
            for(const part of parts()){
                const from=Math.max(0,range.start-part.start),to=Math.min(part.text.length,range.end-part.start);if(from>=to)continue;
                if(part.link){const next=part.node.dataset.reviewLinkHref;if(href!==next)flush();href=next;marked+=part.label.slice(labelOffset(part,from),labelOffset(part,to));}
                else{flush();text+=part.node.dataset?.reviewMention!==undefined?part.node.textContent:part.text.slice(from,to);}
            }
            flush();event.preventDefault();
            // Native clipboard text keeps ordinary links but uses each atomic
            // node's visible leaf text, never its saved occurrence metadata.
            try{event.clipboardData.setData('text/plain',text);}catch{return;}
            if(cut){const replacement=textReplacement(range.start,range.end,'');close(true);if(change(replacement.text,replacement.selection({start:range.start,end:range.start})))refresh();}
        }
        listen(element,'input',event=>{
            if(!valid()||composing)return;
            // Chromium inserts its own caret placeholder after deleting the final character.
            // Hard line breaks created by this editor are text nodes and keep their offsets.
            if(trailingCaret && event.inputType?.startsWith('delete')){
                const children=Array.from(element.childNodes).filter(node=>
                    !(node.nodeType===3 && !node.nodeValue) && node.dataset?.reviewTrailingBreak===undefined);
                if(children.length===1 && children[0].tagName==='BR')children[0].remove();
            }
            const text=getText();if(text.length>maxLength){const at=getSelection();paint(lastText,lastReferences);restoreSelection({start:Math.min(at.start,lastText.length),end:Math.min(at.end,lastText.length)});notify('评论正文超过 '+maxLength+' 字符。');return;}syncTrailingCaret(text);if(text!==lastText){undo.push({text:lastText,selection:bookmark,references:lastReferences});if(undo.length>100)undo.shift();redo=[];lastText=text;lastReferences=referenceSnapshot();onChange(text);}refresh();
        });
        listen(element,'copy',event=>copySelection(event));listen(element,'cut',event=>copySelection(event,true));
        listen(element,'beforeinput',event=>{if(!valid()){event.preventDefault();return;}if(event.inputType==='insertParagraph'||event.inputType==='insertLineBreak'){event.preventDefault();plainInsert('\n');}});
        listen(element,'paste',event=>{if(!valid())return;beforePaste(event);if(event.defaultPrevented)return;event.preventDefault();plainInsert(event.clipboardData?.getData('text/plain')||'');});
        listen(element,'drop',event=>event.preventDefault());
        listen(element,'keydown',event=>{
            if(!valid())return;if(composing||imeGuard||event.isComposing||event.keyCode===229)return;
            if((event.ctrlKey||event.metaKey)&&!event.altKey&&['z','y'].includes(event.key.toLowerCase())){const isRedo=event.key.toLowerCase()==='y'||event.shiftKey,from=isRedo?redo:undo,to=isRedo?undo:redo;if(from.length){event.preventDefault();close();const saved=from.pop();to.push({text:getText(),selection:getSelection(),references:referenceSnapshot()});change(saved.text,saved.selection,false,saved.references||[]);}return;}
            if(open&&['ArrowDown','ArrowUp'].includes(event.key)){event.preventDefault();event.stopPropagation();if(rows.length)selected=(selected+(event.key==='ArrowDown'?1:-1)+rows.length)%rows.length;mark(true);return;}
            if(open&&['Enter','Tab'].includes(event.key)&&!event.shiftKey&&!event.ctrlKey&&!event.metaKey&&!event.altKey){event.preventDefault();event.stopPropagation();choose(selected,event.key==='Tab');return;}
            if(event.key==='Escape'&&(open||cancelOnEscape)){event.preventDefault();event.stopPropagation();if(open)close();else onCancel();return;}
            if(event.key==='Enter'&&!event.shiftKey&&!event.altKey&&shouldSubmit(event)){event.preventDefault();onSubmit();}
        });
        listen(element,'compositionstart',()=>{compositionBefore={text:lastText,selection:getSelection(),references:referenceSnapshot()};composing=true;close();});listen(element,'compositionend',()=>{composing=false;if(!valid())return;const text=getText();if(text.length>maxLength){paint(compositionBefore.text,compositionBefore.references);lastText=compositionBefore.text;restoreSelection(compositionBefore.selection);notify('评论正文超过 '+maxLength+' 字符。');}else if(text!==lastText){undo.push(compositionBefore);if(undo.length>100)undo.shift();redo=[];lastText=text;onChange(text);}syncTrailingCaret(getText());lastReferences=referenceSnapshot();compositionBefore=null;imeGuard=true;win.clearTimeout(imeTimer);imeTimer=win.setTimeout(()=>imeGuard=false,0);syncSkillAppearance();onCompositionEnd();refresh();});
        listen(element,'keyup',event=>{if(!['ArrowDown','ArrowUp','Enter','Tab','Escape'].includes(event.key)&&!composing)refresh();});
        listen(element,'pointerup',refresh);listen(element,'blur',()=>{if(reparenting)return;getSelection();close();});
        listen(doc,'selectionchange',()=>{if(doc.activeElement===element)getSelection();});
        listen(doc,'pointerdown',event=>{if(open&&!element.contains(event.target)&&!panel.contains(event.target))close();});
        listen(win,'resize',position);listen(doc,'scroll',position,true);
        if(inlinePlacement)listen(win,'studio-ui-scale-change',position);
        paint(lastText);lastReferences=referenceSnapshot();
        function setDisabled(value){disabled=Boolean(value);element.contentEditable=String(!disabled&&!readOnly);element.setAttribute('aria-disabled',String(disabled));element.setAttribute('aria-readonly',String(readOnly));if(disabled||readOnly)close();}
        setDisabled(disabled);
        return {element,getText,getDraftText,getSubmissionText,getSkillReferences,getResourceReferences,getAppIds,getNativeSkillText,getSelection,restoreSelection,getSlashSuggestion,insertSkillSuggestion,getMentionSuggestion,insertMentionSuggestion,refresh,close,choose,
            replaceRange(text,start,end=start,selection=null){if(!valid()||composing||imeGuard)return false;const before=getText(),from=Math.max(0,Math.min(start,before.length)),to=Math.max(from,Math.min(end,before.length)),value=String(text),replacement=textReplacement(from,to,value);restoreSelection({start:from,end:to});close(true);const changed=change(replacement.text,replacement.selection(selection||{start:from+value.length,end:from+value.length}));if(changed)refresh();return changed;},
            beginLayout(){reparenting=true;return ()=>{reparenting=false;position();};},
            setPromptText(text){close();lastText=String(text);paint(lastText);lastReferences=referenceSnapshot();undo=[];redo=[];},setDisabled,
            focus(){element.focus({preventScroll:true});restoreSelection(bookmark);},
            destroy(){destroyed=true;insertionController?.abort();metadataController?.abort();close();win.clearTimeout(imeTimer);listeners.splice(0).forEach(remove=>remove());panel.remove();},get isOpen(){return open;},get isComposing(){return composing;}};
    }
    const api={link,trigger,candidate,tokens,resourceReference,tabCandidate,appCandidate,fuzzyMatch,rankSkills,createEditor};if(typeof module!=='undefined'&&module.exports)module.exports=api;root.ChatReviewSuggestions=api;
})(typeof window==='undefined'?globalThis:window);
