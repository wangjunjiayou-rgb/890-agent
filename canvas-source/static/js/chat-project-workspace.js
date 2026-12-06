(function(root) {
    'use strict';
    /*! jsdiff 9.0.0, BSD-3-Clause.
     * BSD 3-Clause License
     * 
     * Copyright (c) 2009-2015, Kevin Decker <kpdecker@gmail.com>
     * All rights reserved.
     * 
     * Redistribution and use in source and binary forms, with or without
     * modification, are permitted provided that the following conditions are met:
     * 
     * 1. Redistributions of source code must retain the above copyright notice, this
     *    list of conditions and the following disclaimer.
     * 
     * 2. Redistributions in binary form must reproduce the above copyright notice,
     *    this list of conditions and the following disclaimer in the documentation
     *    and/or other materials provided with the distribution.
     * 
     * 3. Neither the name of the copyright holder nor the names of its
     *    contributors may be used to endorse or promote products derived from
     *    this software without specific prior written permission.
     * 
     * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
     * AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
     * IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
     * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
     * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
     * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
     * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
     * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
     * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
     * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
     * 
     */
    var fileConflictEngine=(()=>{var E=Object.defineProperty;var M=Object.getOwnPropertyDescriptor;var D=Object.getOwnPropertyNames;var _=Object.prototype.hasOwnProperty;var A=(n,e)=>{for(var i in e)E(n,i,{get:e[i],enumerable:!0})},R=(n,e,i,t)=>{if(e&&typeof e=="object"||typeof e=="function")for(let l of D(e))!_.call(n,l)&&l!==i&&E(n,l,{get:()=>e[l],enumerable:!(t=M(e,l))||t.enumerable});return n};var O=n=>R(E({},"__esModule",{value:!0}),n);var U={};A(U,{createTwoFilesPatch:()=>H,diffLines:()=>F});var N=class{diff(e,i,t={}){let l;typeof t=="function"?(l=t,t={}):"callback"in t&&(l=t.callback);let f=this.castInput(e,t),r=this.castInput(i,t),u=this.removeEmpty(this.tokenize(f,t)),o=this.removeEmpty(this.tokenize(r,t));return this.diffWithOptionsObj(u,o,t,l)}diffWithOptionsObj(e,i,t,l){var f;let r=d=>{if(d=this.postProcess(d,t),l){setTimeout(function(){l(d)},0);return}else return d},u=i.length,o=e.length,m=1,s=u+o;t.maxEditLength!=null&&(s=Math.min(s,t.maxEditLength));let a=(f=t.timeout)!==null&&f!==void 0?f:1/0,p=Date.now()+a,h=[{oldPos:-1,lastComponent:void 0}],x=this.extractCommon(h[0],i,e,0,t);if(h[0].oldPos+1>=o&&x+1>=u)return r(this.buildValues(h[0].lastComponent,i,e));let v=-1/0,C=1/0,L=()=>{for(let d=Math.max(v,-m);d<=Math.min(C,m);d+=2){let c,w=h[d-1],g=h[d+1];w&&(h[d-1]=void 0);let b=!1;if(g){let T=g.oldPos-d;b=g&&0<=T&&T<u}let k=w&&w.oldPos+1<o;if(!b&&!k){h[d]=void 0;continue}if(!k||b&&w.oldPos<g.oldPos?c=this.addToPath(g,!0,!1,0,t):c=this.addToPath(w,!1,!0,1,t),x=this.extractCommon(c,i,e,d,t),c.oldPos+1>=o&&x+1>=u)return r(this.buildValues(c.lastComponent,i,e))||!0;h[d]=c,c.oldPos+1>=o&&(C=Math.min(C,d-1)),x+1>=u&&(v=Math.max(v,d+1))}m++};if(l)(function d(){setTimeout(function(){if(m>s||Date.now()>p)return l(void 0);L()||d()},0)})();else for(;m<=s&&Date.now()<=p;){let d=L();if(d)return d}}addToPath(e,i,t,l,f){let r=e.lastComponent;return r&&!f.oneChangePerToken&&r.added===i&&r.removed===t?{oldPos:e.oldPos+l,lastComponent:{count:r.count+1,added:i,removed:t,previousComponent:r.previousComponent}}:{oldPos:e.oldPos+l,lastComponent:{count:1,added:i,removed:t,previousComponent:r}}}extractCommon(e,i,t,l,f){let r=i.length,u=t.length,o=e.oldPos,m=o-l,s=0;for(;m+1<r&&o+1<u&&this.equals(t[o+1],i[m+1],f);)m++,o++,s++,f.oneChangePerToken&&(e.lastComponent={count:1,previousComponent:e.lastComponent,added:!1,removed:!1});return s&&!f.oneChangePerToken&&(e.lastComponent={count:s,previousComponent:e.lastComponent,added:!1,removed:!1}),e.oldPos=o,m}equals(e,i,t){return t.comparator?t.comparator(e,i):e===i||!!t.ignoreCase&&e.toLowerCase()===i.toLowerCase()}removeEmpty(e){let i=[];for(let t=0;t<e.length;t++)e[t]&&i.push(e[t]);return i}castInput(e,i){return e}tokenize(e,i){return Array.from(e)}join(e){return e.join("")}postProcess(e,i){return e}get useLongestToken(){return!1}buildValues(e,i,t){let l=[],f;for(;e;)l.push(e),f=e.previousComponent,delete e.previousComponent,e=f;l.reverse();let r=l.length,u=0,o=0,m=0;for(;u<r;u++){let s=l[u];if(s.removed)s.value=this.join(t.slice(m,m+s.count)),m+=s.count;else{if(!s.added&&this.useLongestToken){let a=i.slice(o,o+s.count);a=a.map(function(p,h){let x=t[m+h];return x.length>p.length?x:p}),s.value=this.join(a)}else s.value=this.join(i.slice(o,o+s.count));o+=s.count,s.added||(m+=s.count)}}return l}};var y=class extends N{constructor(){super(...arguments),this.tokenize=z}equals(e,i,t){return t.ignoreWhitespace?((!t.newlineIsToken||!e.includes(`
`))&&(e=e.trim()),(!t.newlineIsToken||!i.includes(`
`))&&(i=i.trim())):t.ignoreNewlineAtEof&&!t.newlineIsToken&&(e.endsWith(`
`)&&(e=e.slice(0,-1)),i.endsWith(`
`)&&(i=i.slice(0,-1))),super.equals(e,i,t)}},W=new y;function F(n,e,i){return W.diff(n,e,i)}function z(n,e){e.stripTrailingCr&&(n=n.replace(/\r\n/g,`
`));let i=[],t=n.split(/(\n|\r\n)/);t[t.length-1]||t.pop();for(let l=0;l<t.length;l++){let f=t[l];l%2&&!e.newlineIsToken?i[i.length-1]+=f:i.push(f)}return i}function q(n){for(let e=0;e<n.length;e++)if(n[e]<" "||n[e]>"~"||n[e]==='"'||n[e]==="\\")return!0;return!1}function P(n){if(!q(n))return n;let e='"',i=new TextEncoder().encode(n),t=0;for(;t<i.length;){let l=i[t];l===7?e+="\\a":l===8?e+="\\b":l===9?e+="\\t":l===10?e+="\\n":l===11?e+="\\v":l===12?e+="\\f":l===13?e+="\\r":l===34?e+='\\"':l===92?e+="\\\\":l>=32&&l<=126?e+=String.fromCharCode(l):e+="\\"+l.toString(8).padStart(3,"0"),t++}return e+='"',e}var S={includeIndex:!0,includeUnderline:!0,includeFileHeaders:!0};function j(n,e,i,t,l,f,r){let u;r?typeof r=="function"?u={callback:r}:u=r:u={},typeof u.context>"u"&&(u.context=4);let o=u.context;if(u.newlineIsToken)throw new Error("newlineIsToken may not be used with patch-generation functions, only with diffing functions");if(u.callback){let{callback:s}=u;F(i,t,Object.assign(Object.assign({},u),{callback:a=>{let p=m(a);s(p)}}))}else return m(F(i,t,u));function m(s){if(!s)return;s.push({value:"",lines:[]});function a(d){return d.map(function(c){return" "+c})}let p=[],h=0,x=0,v=[],C=1,L=1;for(let d=0;d<s.length;d++){let c=s[d],w=c.lines||G(c.value);if(c.lines=w,c.added||c.removed){if(!h){let g=s[d-1];h=C,x=L,g&&(v=o>0?a(g.lines.slice(-o)):[],h-=v.length,x-=v.length)}for(let g of w)v.push((c.added?"+":"-")+g);c.added?L+=w.length:C+=w.length}else{if(h)if(w.length<=o*2&&d<s.length-2)for(let g of a(w))v.push(g);else{let g=Math.min(w.length,o);for(let k of a(w.slice(0,g)))v.push(k);let b={oldStart:h,oldLines:C-h+g,newStart:x,newLines:L-x+g,lines:v};p.push(b),h=0,x=0,v=[]}C+=w.length,L+=w.length}}for(let d of p)for(let c=0;c<d.lines.length;c++)d.lines[c].endsWith(`
`)?d.lines[c]=d.lines[c].slice(0,-1):(d.lines.splice(c+1,0,"\\ No newline at end of file"),c++);return{oldFileName:n,newFileName:e,oldHeader:l,newHeader:f,hunks:p}}}function I(n,e){var i,t,l,f,r,u;if(e||(e=S),Array.isArray(n)){if(n.length>1&&!e.includeFileHeaders&&!n.every(s=>s.isGit))throw new Error("Cannot omit file headers on a multi-file patch. (The result would be unparseable; how would a tool trying to apply the patch know which changes are to which file?)");return n.map(s=>I(s,e)).join(`
`)}let o=[];if(n.isGit){if(e=S,!n.oldFileName)throw new Error("oldFileName must be specified for Git patches");if(!n.newFileName)throw new Error("newFileName must be specified for Git patches");let s=n.oldFileName,a=n.newFileName;n.isCreate&&s==="/dev/null"?s=a.replace(/^b\//,"a/"):n.isDelete&&a==="/dev/null"&&(a=s.replace(/^a\//,"b/")),o.push("diff --git "+P(s)+" "+P(a)),n.isDelete&&o.push("deleted file mode "+((i=n.oldMode)!==null&&i!==void 0?i:"100644")),n.isCreate&&o.push("new file mode "+((t=n.newMode)!==null&&t!==void 0?t:"100644")),n.oldMode&&n.newMode&&!n.isDelete&&!n.isCreate&&(o.push("old mode "+n.oldMode),o.push("new mode "+n.newMode)),n.isRename&&(o.push("rename from "+P(((l=n.oldFileName)!==null&&l!==void 0?l:"").replace(/^a\//,""))),o.push("rename to "+P(((f=n.newFileName)!==null&&f!==void 0?f:"").replace(/^b\//,"")))),n.isCopy&&(o.push("copy from "+P(((r=n.oldFileName)!==null&&r!==void 0?r:"").replace(/^a\//,""))),o.push("copy to "+P(((u=n.newFileName)!==null&&u!==void 0?u:"").replace(/^b\//,""))))}else e.includeIndex&&n.oldFileName==n.newFileName&&n.oldFileName!==void 0&&o.push("Index: "+n.oldFileName),e.includeUnderline&&o.push("===================================================================");let m=n.hunks.length>0;e.includeFileHeaders&&n.oldFileName!==void 0&&n.newFileName!==void 0&&(!n.isGit||m)&&(o.push("--- "+P(n.oldFileName)+(n.oldHeader?"	"+n.oldHeader:"")),o.push("+++ "+P(n.newFileName)+(n.newHeader?"	"+n.newHeader:"")));for(let s=0;s<n.hunks.length;s++){let a=n.hunks[s],p=a.oldLines===0?a.oldStart-1:a.oldStart,h=a.newLines===0?a.newStart-1:a.newStart;o.push("@@ -"+p+","+a.oldLines+" +"+h+","+a.newLines+" @@");for(let x of a.lines)o.push(x)}return o.join(`
`)+`
`}function H(n,e,i,t,l,f,r){if(typeof r=="function"&&(r={callback:r}),r?.callback){let{callback:u}=r;j(n,e,i,t,l,f,Object.assign(Object.assign({},r),{callback:o=>{u(o?I(o,r.headerOptions):void 0)}}))}else{let u=j(n,e,i,t,l,f,r);return u?I(u,r?.headerOptions):void 0}}function G(n){let e=n.endsWith(`
`),i=n.split(`
`).map(t=>t+`
`);return e?i.pop():i.push(i.pop().slice(0,-1)),i}return O(U);})();

    const languages = {js:'javascript',mjs:'javascript',cjs:'javascript',ts:'javascript',tsx:'javascript',jsx:'javascript',py:'python',json:'json',html:'html',htm:'html',css:'css'};
    function localPreviewUrl(value) {
        const url = new URL(value);
        if(!['http:','https:'].includes(url.protocol) || !['localhost','127.0.0.1','[::1]'].includes(url.hostname) || url.username || url.password)
            throw new Error('请输入本机预览地址，例如 http://127.0.0.1:3000。');
        return url.href;
    }
    function terminalReport(data) {return /^(?:\x1b\[(?:[?>][0-9;]*c|[0-9]+;[0-9]+R|[0-9]+n))+$/.test(data);}
    function createRevertConfirmation({document:doc=root.document,storage=root.localStorage}) {
        const preference='890-skip-revert-confirmation';let pending=null;
        function close(confirmed=false,focus=true){const current=pending;if(!current)return;pending=null;const accepted=confirmed && current.isCurrent();if(accepted && current.checkbox.checked)try{storage?.setItem(preference,'true');}catch(_){}
            current.dialog.close();current.dialog.remove();if(focus && current.isCurrent())current.origin?.focus();current.resolve(accepted);}
        return {close:()=>close(false,false),get isOpen(){return Boolean(pending);},confirm({summary,isCurrent=()=>true,origin=doc.activeElement}){
            if(pending || !isCurrent())return Promise.resolve(false);try{if(storage?.getItem(preference)==='true')return Promise.resolve(true);}catch(_){}
            return new Promise(resolve=>{const make=(tag,cls,text)=>{const node=doc.createElement(tag);node.className=cls;if(text!==undefined)node.textContent=text;return node;},dialog=make('dialog','pw-revert-dialog'),header=make('div','pw-revert-header'),heading=make('h3','','撤销更改？'),description=make('p','pw-revert-description','此操作会移除这些更改。'),details=make('p','pw-revert-summary',summary || ''),choice=make('div','pw-revert-choice'),label=make('label','pw-revert-skip'),checkbox=make('input',''),actions=make('div','pw-revert-footer'),cancel=make('button','pw-action pw-revert-cancel','取消'),confirm=make('button','pw-action pw-revert-confirm','确认'),dismiss=make('button','pw-action pw-revert-close');
                heading.id='pw-revert-heading';description.id='pw-revert-description';dialog.setAttribute('aria-labelledby',heading.id);dialog.setAttribute('aria-describedby',description.id);checkbox.type='checkbox';cancel.type=confirm.type=dismiss.type='button';dismiss.setAttribute('aria-label','关闭');dismiss.innerHTML='<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';label.append(checkbox,doc.createTextNode('不再询问'));header.append(heading,description,details);choice.append(label);actions.append(cancel,confirm);dialog.append(header,choice,actions,dismiss);pending={dialog,checkbox,isCurrent,origin,resolve};cancel.onclick=dismiss.onclick=()=>close();confirm.onclick=()=>close(true);dialog.addEventListener('cancel',event=>{event.preventDefault();close();});dialog.addEventListener('pointerdown',event=>{if(event.target!==dialog || event.button!==0 || event.ctrlKey)return;const rect=dialog.getBoundingClientRect();if(event.clientX<rect.left || event.clientX>rect.right || event.clientY<rect.top || event.clientY>rect.bottom)close();});doc.body.append(dialog);dialog.showModal();confirm.focus();
            });
        }};
    }
    function createHunkActions({api,storage=root.sessionStorage,newKey=()=>root.crypto.randomUUID(),onChange=()=>{},revert=false,indexActions=false}) {
        const scoped=revert||indexActions,endpoint=indexActions?'index-actions':revert?'revert':'hunks',storageKey='890-project-'+(indexActions?'index':revert?'revert':'hunk')+'-actions',pending=new Map(),requests=new Set(),discovering=new Map();
        try {for(const record of JSON.parse(storage.getItem(storageKey) || '[]'))if(record?.project?.id && typeof record.project.path==='string' && (record.token===null || typeof record.token==='string') && typeof record.key==='string')pending.set(record.key,{...record,phase:'unknown',message:'上次操作结果尚未核实。'});}catch(_){}
        const records=project=>[...pending.values()].filter(record=>record.project.id===project?.id && record.project.path===project?.path),state=project=>records(project)[0] || null;
        const persist=()=>storage.setItem(storageKey,JSON.stringify([...pending.values()]));
        const changed=()=>{try{onChange();}catch(_){}};
        function accept(record,result){
            const receipt=result?.receipt;if(!receipt || receipt.idempotency_key!==record.key || receipt.project_id!==record.project.id || !(revert?['completed','partial_success','failed','unknown','abandoned']:['completed','failed','unknown','abandoned']).includes(receipt.state))return null;
            if(receipt.path && receipt.path!==record.path || receipt.operation && receipt.operation!==record.operation)return null;
            const notApplied=scoped && receipt.not_applied===true && receipt.state==='failed' && receipt.outcome==='failed' && receipt.scope==null && receipt.mode==null && receipt.path==null && (!receipt.files || receipt.files.length===0);
            if(indexActions ? receipt.kind!=='index-actions' || !notApplied && receipt.operation!==record.operation : receipt.kind==='index-actions')return null;
            if(indexActions && !notApplied && (receipt.scope!==record.scope || receipt.mode!==record.mode))return null;
            if(revert && (receipt.operation!=='revert' || !notApplied && (receipt.scope!==record.scope || receipt.mode!==record.mode)))return null;
            record.receipt=receipt;record.message=receipt.message || '操作结果尚未核实。';record.phase='unknown';
            if(receipt.state!=='unknown')pending.delete(record.key);
            try{persist();}catch(_){}changed();return receipt;
        }
        function call(record,path,options){return api.call('/projects/'+encodeURIComponent(record.project.id)+'/workspace/git/'+endpoint+path,options);}
        async function discover(project){
            if(discovering.has(project.id))return discovering.get(project.id);
            const reading=(async()=>{const result=await api.call('/projects/'+encodeURIComponent(project.id)+'/workspace/git/'+endpoint+'/pending');for(const receipt of result.receipts || [])if(receipt.project_id===project.id && typeof receipt.idempotency_key==='string' && receipt.state==='unknown' && (scoped?(indexActions?receipt.kind==='index-actions' && receipt.operation===(receipt.mode==='staged'?'unstage':'stage'):receipt.kind!=='index-actions' && receipt.operation==='revert') && ['file','hunk','section'].includes(receipt.scope) && ['staged','unstaged'].includes(receipt.mode):receipt.kind!=='index-actions' && ['stage','unstage'].includes(receipt.operation) && typeof receipt.path==='string') && !pending.has(receipt.idempotency_key))pending.set(receipt.idempotency_key,{project:{id:project.id,path:project.path},path:receipt.path || (receipt.scope==='section'?(receipt.mode==='staged'?'全部已暂存更改':'全部未暂存更改'):receipt.files?.[0]?.path || ''),operation:receipt.operation,...(scoped?{scope:receipt.scope,mode:receipt.mode}:{}),key:receipt.idempotency_key,token:null,phase:'unknown',message:receipt.message || '此项目有尚未核实的 Git 操作。',receipt});try{persist();}catch(_){}return null;})();
            discovering.set(project.id,reading);changed();try{return await reading;}finally{discovering.delete(project.id);changed();}
        }
        async function lookup(record){return accept(record,await call(record,'/receipts/'+encodeURIComponent(record.key)));}
        async function execute(record,operation){
            if(requests.has(record.key))return null;requests.add(record.key);record.phase=operation==='apply'?'sending':'checking';changed();
            try {
                const result=operation==='read'?await lookup(record):accept(record,await call(record,'/'+operation,{method:'POST',body:{...(record.token?{token:record.token}:{}),idempotency_key:record.key,...(revert && operation==='apply'?{confirmed:true}:{})}}));
                if(result)return result;record.message='没有找到可确认的操作结果，请核对状态。';return null;
            }catch(error){
                if(operation!=='read')try{const receipt=await lookup(record);if(receipt){if(receipt.state==='unknown')record.message=error.message || record.message;return receipt;}}catch(_){}
                if(operation==='apply' && [400,404,409].includes(error.status))return accept(record,{receipt:{idempotency_key:record.key,project_id:record.project.id,path:record.path,operation:record.operation,...(scoped?{scope:record.scope,mode:record.mode,...(indexActions?{kind:'index-actions'}:{})}:{}),state:'failed',message:error.message}});
                record.message=error.message || '无法确认操作结果，请核对状态。';return null;
            }finally{
                requests.delete(record.key);if(pending.get(record.key)===record){record.phase='unknown';try{persist();}catch(_){}}changed();
            }
        }
        return {state,count:project=>records(project).length,busy:project=>Boolean(discovering.has(project?.id) || state(project) && requests.has(state(project).key)),
            async apply(project,hunk){
                if(state(project) || discovering.has(project.id))return null;
                const record={project:{id:project.id,path:project.path},path:hunk.path,operation:hunk.operation,...(scoped?{scope:hunk.scope,mode:hunk.mode}:{}),token:hunk.token,key:newKey(),phase:'sending',message:revert?'正在撤销更改…':'正在应用此处更改…'};pending.set(record.key,record);
                try{persist();}catch(error){pending.delete(record.key);throw new Error('无法保存操作核对信息，尚未应用更改。');}
                return execute(record,'apply');
            },
            async reconcile(project){const record=state(project);if(!record)return discover(project);const receipt=await execute(record,'read');if(!state(project))await discover(project);return receipt;},
            check:project=>{const record=state(project);return record?execute(record,'check'):Promise.resolve(null);},
            abandon:project=>{const record=state(project);return record?.receipt?.state==='unknown'?execute(record,'abandon'):Promise.resolve(null);}};
    }
    function createRevertActions(options){return createHunkActions({...options,revert:true});}
    function createIndexActions(options){return createHunkActions({...options,indexActions:true});}
    function fileConflictReview(baseContent,content,diskContent) {
        return content===baseContent?{oldContent:content,newContent:diskContent}:{oldContent:diskContent,newContent:content};
    }
    function fileConflictDiff(oldContent,newContent) {
        if([oldContent,newContent].some(value=>value.length>262144 || value.split('\n',5001).length>5000))return null;
        if(oldContent===newContent)return '';
        return fileConflictEngine.createTwoFilesPatch('file','file',oldContent,newContent);
    }
    function fileConflictRows(oldContent,newContent) {
        const rows=[];let oldLine=1,newLine=1;
        for(const change of fileConflictEngine.diffLines(oldContent,newContent)) {
            const type=change.added?'added':change.removed?'removed':'context',mark=change.added?'+':change.removed?'-':' ';
            for(const raw of (change.value.match(/[^\n]*(?:\n|$)/g)||[]).filter(Boolean)) {
                const newline=raw.endsWith('\r\n')?'\r\n':raw.endsWith('\n')?'\n':'',text=newline?raw.slice(0,-newline.length):raw;
                rows.push({text:mark+text,newline,type,oldLine:change.added?null:oldLine++,newLine:change.removed?null:newLine++});
                if(!newline)rows.push({text:'\\ No newline at end of file',newline:'\n',type:'meta',oldLine:null,newLine:null});
            }
        }
        return rows;
    }
    function parseUnifiedDiff(value) {
        let oldLine=0,newLine=0,oldLeft=0,newLeft=0;
        const rows=(String(value).match(/[^\n]*(?:\n|$)/g) || []).filter(Boolean).map(raw=>{
            const newline=raw.endsWith('\r\n')?'\r\n':raw.endsWith('\n')?'\n':'',text=newline?raw.slice(0,-newline.length):raw,hunk=/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
            const row={text,newline,type:'meta',oldLine:null,newLine:null};
            if(hunk) {oldLine=Number(hunk[1]);newLine=Number(hunk[3]);oldLeft=Number(hunk[2] ?? 1);newLeft=Number(hunk[4] ?? 1);row.type='hunk';}
            else if(text[0]==='+' && newLeft>0) {row.type='added';row.newLine=newLine++;newLeft--;}
            else if(text[0]==='-' && oldLeft>0) {row.type='removed';row.oldLine=oldLine++;oldLeft--;}
            else if(text[0]===' ' && oldLeft>0 && newLeft>0) {row.type='context';row.oldLine=oldLine++;row.newLine=newLine++;oldLeft--;newLeft--;}
            else if(!text.startsWith('\\ No newline')) {oldLeft=0;newLeft=0;}
            return row;
        });
        for(let index=1;index<rows.length;index++)if(rows[index].text==='\\ No newline at end of file' && rows[index-1].newline==='\r\n'){rows[index-1].text+='\r';rows[index-1].newline='\n';}
        return rows;
    }
    function annotateHunkActions(rows) {
        let header=null,index=-1,anchor=null,added=null,removed=null;
        const endGroup=()=>{if(added || removed)anchor=added || removed;added=removed=null;};
        const endHunk=()=>{endGroup();if(anchor)anchor.hunkAction={header,index};anchor=null;};
        for(const row of rows){
            if(row.type==='hunk'){endHunk();header=row;index++;}
            else if(row.type==='added')added=row;
            else if(row.type==='removed')removed=row;
            else if(row.text!=='\\ No newline at end of file')endGroup();
        }
        endHunk();return rows;
    }
    function appendHunkControl(node,line,control) {
        if(!line?.hunkAction)return;
        const action=control?.(line.hunkAction.header,line.hunkAction.index);
        if(action){node.className+=' pw-hunk-anchor';node.append(action);}
    }
    function fullContextModel(value,sides) {
        const invalid=()=>{throw new Error('完整内容与所显示的差异不一致，无法展开；请刷新后重试。');};
        function lines(side){
            if(side?.complete!==true || typeof side.text!=='string' || !Number.isSafeInteger(side.line_count) || typeof side.ends_with_newline!=='boolean')return invalid();
            const raw=side.text?side.text.split('\n'):[],ends=side.text.endsWith('\n');if(ends)raw.pop();
            if(raw.length!==side.line_count || ends!==side.ends_with_newline)return invalid();
            return raw;
        }
        const old=lines(sides.old),next=lines(sides.new),rows=parseUnifiedDiff(value),hunks=[],gaps=[];let oldEnd=0,newEnd=0;
        const newline=(side,index)=>index<side.length-1 || (side===old?sides.old:sides.new).ends_with_newline;
        if(rows.filter(row=>row.text.startsWith('diff --git ')).length>1)return invalid();
        const indices=rows.flatMap((row,index)=>row.type==='hunk'?[index]:[]);if(!indices.length)return invalid();
        function gap(index,before,oldStop,newStop){
            const length=oldStop-oldEnd;if(length<0 || newStop-newEnd!==length)return invalid();
            for(let offset=0;offset<length;offset++)if(old[oldEnd+offset]!==next[newEnd+offset] || newline(old,oldEnd+offset)!==newline(next,newEnd+offset))return invalid();
            if(length)gaps.push({id:index,before,oldStart:oldEnd,newStart:newEnd,length,first:index===0,last:index===indices.length});
        }
        for(const [index,start] of indices.entries()){
            const header=rows[start],match=/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(header.text),oldCount=Number(match[2]??1),newCount=Number(match[4]??1),oldStart=Number(match[1])-(oldCount?1:0),newStart=Number(match[3])-(newCount?1:0),stop=indices[index+1]??rows.length;
            if(oldStart<0 || newStart<0 || oldStart+oldCount>old.length || newStart+newCount>next.length)return invalid();gap(index,start,oldStart,newStart);
            let usedOld=0,usedNew=0,previous=null;const eof=new Set();header.hunkIndex=index;
            for(let position=start+1;position<stop;position++){
                const row=rows[position];
                if(row.text==='\\ No newline at end of file'){
                    if(!previous || eof.has(previous))return invalid();eof.add(previous);
                    for(const [side,number] of [[old,previous.oldLine],[next,previous.newLine]])if(number!==null && (number!==side.length || newline(side,number-1)))return invalid();
                    continue;
                }
                if(!['context','added','removed'].includes(row.type) || !row.newline)return invalid();
                const content=row.text.slice(1)+(row.newline==='\r\n'?'\r':'');
                if(row.oldLine!==null){if(row.oldLine!==oldStart+(++usedOld) || content!==old[row.oldLine-1])return invalid();}
                if(row.newLine!==null){if(row.newLine!==newStart+(++usedNew) || content!==next[row.newLine-1])return invalid();}
                previous=row;
            }
            if(usedOld!==oldCount || usedNew!==newCount)return invalid();
            for(let position=start+1;position<stop;position++){const row=rows[position];for(const [side,number] of [[old,row.oldLine],[next,row.newLine]])if(number!==null && number===side.length && !newline(side,number-1) && !eof.has(row))return invalid();}
            oldEnd=oldStart+oldCount;newEnd=newStart+newCount;hunks.push({index,header:header.text});
        }
        gap(indices.length,rows.length,old.length,next.length);annotateHunkActions(rows);return {rows,gaps,old,new:next,hunks,endsWithNewline:sides.old.ends_with_newline};
    }
    function fullContextSegments(model,expanded) {
        const result=[],gaps=new Map(model.gaps.map(gap=>[gap.before,gap]));let start=0;
        function gapRows(gap){
            const state=expanded.get(gap.id) || {},fromStart=Math.min(gap.length,state.fromStart || 0),fromEnd=Math.min(gap.length-fromStart,state.fromEnd || 0);
            const append=(from,to)=>{if(to<=from)return;const noNewline=gap.oldStart+to===model.old.length && !model.endsWithNewline,count=to-from;
                const rowAt=index=>{const position=gap.oldStart+from+index,text=model.old[position],eof=position===model.old.length-1 && !model.endsWithNewline;return {text:' '+(!eof && text.endsWith('\r')?text.slice(0,-1):text),newline:'\n',type:'context',oldLine:position+1,newLine:gap.newStart+from+index+1,expanded:true,...(eof?{noNewline:'\\ No newline at end of file'}:{})};};
                if(count>(noNewline?1:0))result.push({type:'context',count:count-(noNewline?1:0),rowAt});
                if(noNewline)result.push({type:'context',count:1,rowAt:()=>rowAt(count-1),noNewline:true});};
            append(0,fromStart);if(fromStart+fromEnd<gap.length)result.push({type:'gap',gap:{...gap,remaining:gap.length-fromStart-fromEnd}});append(gap.length-fromEnd,gap.length);
        }
        for(let index=0;index<=model.rows.length;index++){const gap=gaps.get(index);if(gap){if(index>start)result.push({type:'patch',rows:model.rows.slice(start,index)});gapRows(gap);start=index;}}
        if(start<model.rows.length)result.push({type:'patch',rows:model.rows.slice(start)});return result;
    }
    function appendDiffText(node,line,doc,split=false){
        if(!line)return;
        if(line.oldLine!=null)node.dataset.findOld=String(line.oldLine);
        if(line.newLine!=null)node.dataset.findNew=String(line.newLine);
        if(line.type==='added' || line.type==='removed'){
            const mark=doc.createElement('span');mark.className='pw-diff-mark';mark.dataset.symbol=line.text[0];
            if(!split)mark.append(doc.createTextNode(line.text[0]));
            node.append(mark,doc.createTextNode(line.text.slice(1)));
        }else node.append(doc.createTextNode(split?line.text.slice(1):line.text));
        if(!split && line.type==='context')node.dataset.findPrefix='1';
    }
    function fullContextBlocks(model,expanded,split,doc,hunkControl,gapControl,review,codeFontSize=12) {
        const lineHeight=codeFontSize*16/10;
        const digits=Math.max(4,String(Math.max(model.old.length,model.new.length)).length);
        function number(value,side){const node=doc.createElement('span');node.className='pw-diff-number';node.style.width=digits+'ch';node.setAttribute('aria-hidden','true');node.dataset.line=value??'';if(value!=null)review?.gutter(node,side,value);return node;}
        function marker(line){const node=doc.createElement('span');node.className='pw-no-newline';node.textContent=line.noNewline;return node;}
        function unified(line){const node=doc.createElement('div');node.className='pw-diff-line is-'+line.type;node.append(number(line.oldLine,'left'),number(line.newLine,'right'));appendDiffText(node,line,doc);if(line.noNewline)node.append(marker(line));appendHunkControl(node,line,hunkControl);return node;}
        function pair(left,right){const node=doc.createElement('div');node.className='pw-split-row';for(const [line,side] of [[left,'old'],[right,'new']]){const cell=doc.createElement('span');cell.className='pw-split-cell'+(line?' is-'+line.type:' is-empty');cell.style.height=(left?.noNewline || right?.noNewline?2*lineHeight:lineHeight)+'px';cell.style.boxSizing='border-box';cell.append(number(line?.[side+'Line'],side==='old'?'left':'right'));appendDiffText(cell,line,doc,true);if(line?.noNewline)cell.append(marker(line));appendHunkControl(cell,line,hunkControl);node.append(cell);}return node;}
        function meta(line){const node=doc.createElement('div');node.className='pw-split-meta is-'+line.type;node.textContent=line.text;return node;}
        const blocks=[];
        for(const segment of fullContextSegments(model,expanded)){
            if(segment.type==='gap'){blocks.push({count:1,rowHeight:32,renderRow:()=>gapControl(segment.gap)});continue;}
            if(segment.type==='context'){
                const first=segment.rowAt(0),offsets=review?[...new Set(review.points.flatMap(item=>{const start=item.side==='left'?first.oldLine:first.newLine,offset=item.line-start;return offset>=0&&offset<segment.count?[offset]:[]}))].sort((a,b)=>a-b):[];let start=0;
                for(const stop of new Set([...offsets,segment.count-1])){if(stop>=start){const from=start;blocks.push({oldLine:first.oldLine+from,newLine:first.newLine+from,count:stop-start+1,rowHeight:segment.noNewline?2*lineHeight:lineHeight,renderRow:index=>{const row=segment.rowAt(from+index);return split?pair(row,row):unified(row);}});start=stop+1;}if(offsets.includes(stop)){const row=segment.rowAt(stop);blocks.push(...review.blocks(row,row));}}
                continue;
            }
            const rows=[];for(const source of segment.rows){const line={...source};if(line.text==='\\ No newline at end of file' && ['context','removed','added'].includes(rows.at(-1)?.type))rows.at(-1).noNewline=line.text;else rows.push(line);}
            for(let index=0;index<rows.length;){const line=rows[index];if(split && ['removed','added'].includes(line.type)){const left=[],right=[];while(index<rows.length && ['removed','added'].includes(rows[index].type)){const row=rows[index++];(row.type==='removed'?left:right).push(row);}for(let offset=0;offset<Math.max(left.length,right.length);offset++){const a=left[offset],b=right[offset];blocks.push({oldLine:a?.oldLine,newLine:b?.newLine,count:1,rowHeight:a?.noNewline || b?.noNewline?2*lineHeight:lineHeight,renderRow:()=>pair(a,b)});blocks.push(...(review?.blocks(a,b)||[]));}}
                else{blocks.push({oldLine:line.oldLine,newLine:line.newLine,count:1,rowHeight:line.type==='hunk'?Math.max(32,lineHeight):line.noNewline?2*lineHeight:lineHeight,renderRow:()=>split?line.type==='context'?pair(line,line):meta(line):unified(line)});blocks.push(...(review?.blocks(line,line)||[]));index++;}}
        }
        return blocks;
    }
    function renderUnifiedDiff(target,value,doc,hunkControl,review,expandedRows) {
        target.replaceChildren();
        if(!value) {target.textContent='没有文本差异。';return;}
        for(const line of annotateHunkActions(expandedRows ?? parseUnifiedDiff(value))) {
            const row=doc.createElement('span');row.className='pw-diff-line is-'+line.type;
            for(const [side,number] of [['left',line.oldLine],['right',line.newLine]]) {const cell=doc.createElement('span');cell.className='pw-diff-number';cell.setAttribute('aria-hidden','true');cell.dataset.line=number ?? '';if(number!=null)review?.gutter(cell,side,number);row.append(cell);}
            if(expandedRows){const content=doc.createElement('span');content.className='pw-diff-text';appendDiffText(content,line,doc,line.type==='context');row.append(content);}else appendDiffText(row,line,doc);appendHunkControl(row,line,hunkControl);target.append(row);if(line.newline)target.append(doc.createTextNode(line.newline));
            for(const block of review?.blocks(line,line)||[])target.append(block.renderRow(0));
        }
    }
    function renderSplitDiff(target,value,doc,hunkControl,review) {
        target.replaceChildren();const lines=[];
        for(const line of annotateHunkActions(parseUnifiedDiff(value))) {
            if(line.text==='\\ No newline at end of file' && ['context','removed','added'].includes(lines.at(-1)?.type))lines.at(-1).noNewline=line.text;
            else lines.push(line);
        }
        function row(left,right) {
            const node=doc.createElement('div');node.className='pw-split-row';
            for(const [line,side] of [[left,'old'],[right,'new']]) {
                const cell=doc.createElement('span');cell.className='pw-split-cell'+(line?' is-'+line.type:' is-empty');
                const number=doc.createElement('span');number.className='pw-diff-number';number.setAttribute('aria-hidden','true');number.dataset.line=line?.[side+'Line'] ?? '';
                if(line?.[side+'Line']!=null)review?.gutter(number,side==='old'?'left':'right',line[side+'Line']);
                cell.append(number);appendDiffText(cell,line,doc,true);
                if(line?.noNewline){const marker=doc.createElement('span');marker.className='pw-no-newline';marker.textContent=line.noNewline;cell.append(marker);}
                appendHunkControl(cell,line,hunkControl);
                node.append(cell);
            }
            target.append(node);
            for(const block of review?.blocks(left,right)||[])target.append(block.renderRow(0));
        }
        for(let index=0;index<lines.length;) {
            const line=lines[index];
            if(line.type==='context'){row(line,line);index++;}
            else if(line.type==='removed' || line.type==='added') {
                const left=[],right=[];
                while(index<lines.length && ['removed','added'].includes(lines[index].type)){const item=lines[index++];(item.type==='removed'?left:right).push(item);}
                for(let offset=0;offset<Math.max(left.length,right.length);offset++)row(left[offset],right[offset]);
            } else {const node=doc.createElement('div');node.className='pw-split-meta is-'+line.type;node.textContent=line.text;target.append(node);index++;}
        }
        if(!value)target.textContent='没有文本差异。';
    }
    function createChangesView({host,api,getProject,getConversation=()=>null,getOwner=()=>null,contextKey=()=>null,isVisible=()=>true,getLastTurnDiff,getReviewComments,onReviewCommentsChange,focusComposer,getModelReviewComments,onDismissModelReviewComment,reviewSuggestions,onStage=()=>{},onMode=()=>{},onHunk,onRevert,onIndex,isWriteLocked=()=>false,notify,document:doc=root.document}) {
        const make=(tag,cls,text)=>{const node=doc.createElement(tag);node.className=cls || '';if(text!==undefined)node.textContent=text;return node;};
        const button=(label,fn)=>{const node=make('button','pw-action',label);node.type='button';node.onclick=()=>Promise.resolve(fn()).catch(report);return node;};
        const actionPaths={
            stage:'M9.33496 16.5V10.665H3.5C3.13273 10.665 2.83496 10.3673 2.83496 10C2.83496 9.63273 3.13273 9.33496 3.5 9.33496H9.33496V3.5C9.33496 3.13273 9.63273 2.83496 10 2.83496C10.3673 2.83496 10.665 3.13273 10.665 3.5V9.33496H16.5L16.6338 9.34863C16.9369 9.41057 17.165 9.67857 17.165 10C17.165 10.3214 16.9369 10.5894 16.6338 10.6514L16.5 10.665H10.665V16.5C10.665 16.8673 10.3673 17.165 10 17.165C9.63273 17.165 9.33496 16.8673 9.33496 16.5Z',
            unstage:'M3.5 10.0002C3.5 9.63297 3.79777 9.33521 4.16504 9.33521H15.835C16.2022 9.33521 16.5 9.63297 16.5 10.0002C16.5 10.3675 16.2022 10.6652 15.835 10.6652H4.16504C3.79777 10.6652 3.5 10.3675 3.5 10.0002Z',
            revert:'M15.998 10.833C15.9978 8.439 14.0571 6.49805 11.663 6.49805H4.9355L7.13374 8.69629L7.2187 8.80078C7.38911 9.05884 7.36084 9.40947 7.13374 9.63672C6.90652 9.86394 6.55592 9.89207 6.2978 9.72168L6.19331 9.63672L2.85932 6.30371C2.5999 6.04411 2.60001 5.62295 2.85932 5.36328L6.19331 2.0293C6.45298 1.76998 6.87414 1.76987 7.13374 2.0293C7.39344 2.289 7.39344 2.711 7.13374 2.9707L4.93647 5.16797H11.663C14.7916 5.16797 17.3279 7.70446 17.3281 10.833C17.3281 13.9617 14.7917 16.498 11.663 16.498H8.33003C7.96276 16.498 7.66499 16.2003 7.66499 15.833C7.66516 15.4659 7.96287 15.168 8.33003 15.168H11.663C14.0572 15.168 15.998 13.2272 15.998 10.833Z'};
        function actionIcon(action){const icon=make('span','pw-git-action-icon');icon.setAttribute('aria-hidden','true');icon.innerHTML='<svg viewBox="0 0 20 20" fill="currentColor"><path d="'+actionPaths[action]+'"/></svg>';return icon;}
        function iconButton(label,action,fn){const node=button('',fn);node.className+=' pw-git-icon-action';node.setAttribute('aria-label',label);node.title=label;node.append(actionIcon(action));return node;}
        function sectionLabel(node,label,action){node.className='pw-action pw-git-section-action';node.replaceChildren(actionIcon(action),make('span','',label));}
        const toolbar=make('div','pw-toolbar pw-changes-toolbar'),mode=button('',()=>openMenu('source')),base=button('',()=>openMenu('branch')),commitSelect={value:''},layout=make('select','pw-change-select');
        const labels={'last-turn':'最近回合',branch:'此分支',uncommitted:'未提交',unstaged:'未暂存',staged:'已暂存',commit:'提交'};
        mode.className+=' pw-source-trigger';base.className+=' pw-source-trigger';mode.setAttribute('aria-label','更改来源');base.setAttribute('aria-label','比较基准分支');layout.setAttribute('aria-label','差异布局');
        for(const trigger of [mode,base]){trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');trigger.onkeydown=event=>{if(event.key==='ArrowDown'){event.preventDefault();openMenu(trigger===mode?'source':'branch');}};}
        for(const [value,label] of [['auto','自动布局'],['unified','统一视图'],['split','并排视图']]){const option=make('option','',label);option.value=value;layout.append(option);}
        mode.value='uncommitted';layout.value='auto';
        const expand=button('展开更多上下文',()=>loadDetail(selectedPath,detail?.context===20?100:20)),moreFiles=button('加载更多更改（尚未全部显示）',loadMoreFiles);moreFiles.hidden=true;
        const note=make('p','pw-hint pw-changes-note'),list=make('div','pw-git-list'),fileTitle=make('p','pw-diff-title'),patch=make('div','pw-diff');patch.tabIndex=0;patch.setAttribute('aria-label','文件差异');note.setAttribute('role','status');
        const branchRange=make('span','pw-branch-range'),currentBranch=make('span'),commitSubject=make('span','pw-selected-commit');branchRange.append(currentBranch,make('span','','→'),base);
        toolbar.append(mode,branchRange,commitSubject,layout,expand);host.append(toolbar,note,list,moreFiles,fileTitle,patch);
        const revertSection=button('',()=>requestRevert('section'));sectionLabel(revertSection,'撤销全部','revert');revertSection.hidden=true;revertSection.disabled=true;revertSection.title='撤销此项目全部未暂存更改';toolbar.append(revertSection);
        const indexSection=button('',()=>requestIndex('section'));indexSection.hidden=true;indexSection.disabled=true;toolbar.append(indexSection);
        let detailPending=false,summaryError=false,pinnedReviewTarget=null;
        let generation=0,detailRead=0,scope='',status=null,listing=null,detail=null,selectedPath=null,commits=[],selectedCommit=null,historyHead=null,nextOffset=null,historyRead=0,nextFileOffset=null,filesLoading=null,containerWidth=0,writeButtons=[];
        let turnFindFiles=[],findRows=new Map();
        let fullModel=null,fullRead=0,fullPending=false,fullError='',fullRetry=false,detailNote='',fullObserver=null,virtualizer=null;const expandedGaps=new Map();
        let reviewViewKey='',reviewFrame=null,reviewDragging=null;const reviewCards=new Map();
        const reviewController=root.ChatReviewComments?.createDiff && getReviewComments && onReviewCommentsChange?root.ChatReviewComments.createDiff({document:doc,getReviewComments,onReviewCommentsChange,focusComposer,getModelComments:getModelReviewComments,onDismissModelComment:onDismissModelReviewComment,reviewSuggestions,onRender:()=>draw(),notify}):null;
        let menu=null,menuContext=null,menuKind='',menuItems=[],submenu=null,submenuItems=[],commitEntry=null,menuRead=0,branches=[],branchCurrent='',historyLoading=false,historyError='',historyLoaded=false,branchLoading=false,branchError='',branchQuery='',branchSearch=null,branchList=null,typeAhead='',typeAheadAt=0,hoverTimer=null;
        const reviewScopes=new Map();
        const identity=()=>JSON.stringify([getOwner(),getConversation()?.id || null,getProject()?.id,getProject()?.path]);
        function context(){const project={...getProject()},navigation=contextKey(),ticket=generation,sameScope=()=>navigation===contextKey() && project.id===getProject()?.id && project.path===getProject()?.path && isVisible();return {project,sameScope,valid:()=>ticket===generation && sameScope()};}
        function request(path,ctx){return api.call('/projects/'+encodeURIComponent(ctx.project.id)+'/workspace'+path);}
        function report(error){note.textContent=error.message || String(error);notify?.(note.textContent);}
        function resetReview(){reviewController?.setView(null,{render:false});reviewViewKey='';reviewDragging=null;for(const card of reviewCards.values()){card.observer?.disconnect();card.node.reviewDispose?.();}reviewCards.clear();}
        function resetFull(){fullRead++;fullPending=false;fullModel=null;fullError='';fullRetry=false;detailNote='';expandedGaps.clear();fullObserver?.disconnect();fullObserver=null;virtualizer?.dispose();virtualizer=null;resetReview();patch.classList.toggle('is-virtual',false);patch.scrollTop=0;}
        function invalidate(){closeMenu(false);detailPending=false;summaryError=false;generation++;detailRead++;historyRead++;turnFindFiles=[];findRows.clear();resetFull();}
        function prepare(){invalidate();listing=null;detail=null;selectedPath=null;writeButtons=[];nextFileOffset=null;moreFiles.hidden=true;list.replaceChildren();fileTitle.textContent='';draw();patch.replaceChildren();note.textContent='读取更改…';}
        function query(){const values=new URLSearchParams({mode:mode.value});if(mode.value==='branch')values.set('base_branch',base.value);if(mode.value==='commit')values.set('commit',commitSelect.value);return values;}
        function isSplit(){if(layout.value!=='auto')return layout.value==='split';if(containerWidth<800)return false;if(Number.isSafeInteger(detail?.additions) && Number.isSafeInteger(detail?.deletions))return detail.additions>0 && detail.deletions>0;const rows=parseUnifiedDiff(detail?.diff || '');return rows.some(row=>row.type==='added') && rows.some(row=>row.type==='removed');}
        function canRevert(){return Boolean(onRevert && api.status?.capabilities?.workspace_git_revert && ['staged','unstaged'].includes(mode.value) && !detailPending && detail?.kind!=='unmerged');}
        async function requestRevert(scope,index){
            if(!onRevert || !api.status?.capabilities?.workspace_git_revert || isWriteLocked() || !listing || !(scope==='section'?mode.value==='unstaged' && filesLoading!==generation && !summaryError:canRevert() && detail?.revision))return;
            const ctx=context(),snapshot=detail,files=listing,source=mode.value,path=selectedPath,valid=()=>ctx.valid() && mode.value===source && listing===files && (scope==='section'?filesLoading!==generation && !summaryError:detail===snapshot && selectedPath===path && !detailPending),body={scope,mode:source,revision:listing.revision,...(scope==='section'?{}:{path,file_revision:detail.revision,context:detail.context || 3}),...(scope==='hunk'?{hunk_id:'hunk-'+index}:{})};
            const restoreFocus=()=>{if(!valid())return;if(scope==='section')revertSection.focus();else if(scope==='file')fileTitle.querySelector?.('[data-revert-file]')?.focus();else (patch.querySelector?.('[data-revert-hunk="'+index+'"]') || patch).focus();};
            try{await onRevert(body,ctx.project,{isCurrent:valid,restoreFocus});}catch(error){if(valid())report(error);}
        }
        function modernIndex(){return Boolean(onIndex && api.status?.capabilities?.workspace_git_index_actions);}
        function indexOperation(){return mode.value==='unstaged'?'stage':mode.value==='staged'?'unstage':null;}
        function canIndex(){return Boolean(modernIndex() && indexOperation() && !detailPending && detail?.revision && detail.kind!=='unmerged');}
        async function requestIndex(scope,index){
            if(!modernIndex() || !indexOperation() || isWriteLocked() || !listing || (scope==='section'?(filesLoading===generation || summaryError):!canIndex()))return;
            const ctx=context(),snapshot=detail,files=listing,source=mode.value,path=selectedPath,valid=()=>ctx.valid() && mode.value===source && listing===files && (scope==='section'?filesLoading!==generation && !summaryError:detail===snapshot && selectedPath===path && !detailPending),body={scope,mode:source,revision:listing.revision,...(scope==='section'?{}:{path,file_revision:detail.revision,context:detail.context || 3}),...(scope==='hunk'?{hunk_id:'hunk-'+index}:{})};
            const restoreFocus=()=>{if(!valid())return;if(scope==='section')indexSection.focus();else if(scope==='file')fileTitle.querySelector?.('[data-index-file]')?.focus();else (patch.querySelector?.('[data-index-hunk="'+index+'"]') || patch).focus();};
            try{await onIndex(body,ctx.project,{isCurrent:valid,restoreFocus});}catch(error){if(valid())report(error);}
        }
        function fullNote(){note.textContent=[detailNote,fullPending?'正在读取同一版本的完整上下文…':fullError].filter(Boolean).join(' ');if(fullError && fullRetry){const retry=button('重试读取上下文',readFullContext);note.append(retry);}}
        function gapControl(gap){
            const node=make('div','pw-diff-gap'),ctx=context(),snapshot=detail;node.dataset.gapId=String(gap.id);node.setAttribute('role','group');node.setAttribute('aria-label',gap.remaining+' 行未修改内容');
            function action(label,direction,text){const control=make('button','pw-gap-action',text);control.type='button';control.setAttribute('aria-label',label);control.title=label+'；按住 Shift 点击可展开此段全部内容';control.onclick=event=>{if(!ctx.valid() || detail!==snapshot || !fullModel)return;const state=expandedGaps.get(gap.id) || {fromStart:0,fromEnd:0},count=event?.shiftKey?Infinity:20;
                    if(event?.shiftKey || direction==='both'){if(!gap.first)state.fromStart+=count;if(!gap.last)state.fromEnd+=count;}else if(direction==='up')state.fromStart+=count;else state.fromEnd+=count;
                    expandedGaps.set(gap.id,state);draw();(patch.querySelector?.('[data-gap-id="'+gap.id+'"] button') || patch).focus();};node.append(control);}
            if(gap.length>20 && !gap.first)action('从前一处更改向下展开 20 行','up','↑');
            action('展开未修改内容','both',gap.remaining+' 行未修改内容');
            if(gap.length>20 && !gap.last)action('从后一处更改向上展开 20 行','down','↓');
            return node;
        }
        async function readFullContext(){
            if(fullPending || fullModel || !detail?.can_expand_full_context || !api.status?.capabilities?.workspace_git_full_context || mode.value==='last-turn')return;
            const ctx=context(),snapshot=detail,ticket=++fullRead,values=query();values.set('path',selectedPath);values.set('revision',snapshot.view_revision);values.set('file_revision',snapshot.revision);fullPending=true;fullError='';fullRetry=true;fullNote();
            try{const result=await request('/git/context?'+values,ctx);if(!ctx.valid() || ticket!==fullRead || detail!==snapshot)return;
                fullRetry=false;
                if(result.revision!==snapshot.revision || result.view_revision!==snapshot.view_revision || result.path!==selectedPath || result.mode!==mode.value)throw new Error('完整上下文版本已变化，请刷新后重新查看。');
                if(!result.available)throw new Error(result.reason || '此文件没有可验证的完整上下文。');
                if(snapshot.worktree_crlf_normalized && result.new?.source==='worktree' && typeof result.new.text==='string'){
                    result.new={...result.new,text:result.new.text.replace(/\r\n/g,'\n')};
                }
                fullModel=fullContextModel(snapshot.diff,result);draw();
                patch.dispatchEvent?.(new CustomEvent('workbench-diff-layout',{bubbles:true}));
            }catch(error){if(ctx.valid() && ticket===fullRead && detail===snapshot)fullError=error.message || '无法读取完整上下文。';}
            finally{if(ctx.valid() && ticket===fullRead && detail===snapshot){fullPending=false;fullNote();}}
        }
        function observeFullContext(){
            if(!api.status?.capabilities?.workspace_git_full_context || !detail?.can_expand_full_context)return;
            if(!root.ChatDiffVirtualizer?.create){fullError='完整上下文组件不可用，请重新加载页面。';fullNote();return;}
            const ctx=context(),snapshot=detail,win=doc.defaultView || root;
            if(win.IntersectionObserver){const observer=new win.IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting)){observer.disconnect();if(fullObserver===observer)fullObserver=null;if(ctx.valid() && detail===snapshot)readFullContext();}},{root:null});fullObserver=observer;observer.observe(patch);}else readFullContext();
        }
        function reviewRenderer(split){
            if(!reviewController || !api.status?.capabilities?.review_comments || detailPending || !detail?.diff || !selectedPath || detail.binary || detail.commentable===false){resetReview();return null;}
            const ctx=context(),view={project:ctx.project,conversationId:getConversation()?.id??'',contextKey:contextKey(),mode:mode.value,path:selectedPath,view_revision:detail.view_revision,file_revision:detail.revision,rows:fullModel?.rows || parseUnifiedDiff(detail.diff),fullModel},key=JSON.stringify([view.contextKey,view.project.id,view.project.path,view.conversationId,view.mode,view.path,view.view_revision,view.file_revision]);
            if(key!==reviewViewKey){resetReview();reviewViewKey=key;}reviewController.setView(view,{render:false});
            const points=reviewController.annotations(),live=new Set(points.map(item=>item.id));for(const [id,card] of reviewCards)if(!live.has(id)){card.observer?.disconnect();card.node.reviewDispose?.();reviewCards.delete(id);}
            const valid=()=>ctx.valid() && reviewViewKey===key;
            function cardHasRichEditor(){return Boolean(root.ChatReviewSuggestions?.createEditor && reviewSuggestions && reviewSuggestions.enabled?.()!==false);}
            function cardFor(annotation){const signature=JSON.stringify([annotation.item,annotation.collapsed,annotation.draft && {text:cardHasRichEditor(annotation.id)?undefined:annotation.draft.text,pending:annotation.draft.pending,original:annotation.draft.original}]);let card=reviewCards.get(annotation.id);
                if(!card || card.signature!==signature){card?.observer?.disconnect();card?.node.reviewDispose?.();const node=reviewController.renderAnnotation(annotation);node.dataset.reviewCard=annotation.id;card={signature,node,height:card?.height || 170};reviewCards.set(annotation.id,card);
                    const win=doc.defaultView || root;if(win.ResizeObserver){const observed=card,observer=new win.ResizeObserver(entries=>{if(!valid() || reviewCards.get(annotation.id)!==observed)return;const height=entries[0]?.borderBoxSize?.[0]?.blockSize ?? node.getBoundingClientRect().height;if(height>0 && Math.abs(height-observed.height)>.5){observed.height=height;if(reviewFrame===null)reviewFrame=(win.requestAnimationFrame || (fn=>root.setTimeout(fn,0)))(()=>{reviewFrame=null;if(valid())draw();});}});card.observer=observer;observer.observe(node);}
                }
                if(annotation.draft && card.node.reviewEditor && !card.node.reviewEditor.isComposing && card.node.reviewEditor.getText()!==annotation.draft.text)card.node.reviewEditor.setPromptText(annotation.draft.text);
                return card;
            }
            const selected=(side,line)=>root.ChatReviewComments.selectionContains(view.rows,reviewController.selection,side,line);
            return {points,gutter(node,side,line){node.removeAttribute?.('aria-hidden');node.className+=' pw-review-number';node.dataset.reviewSide=side;node.dataset.reviewLine=String(line);if(selected(side,line))node.className+=' is-review-selected';const action=make('button','pw-review-add','+');action.type='button';action.title='添加代码评论';action.setAttribute('aria-label','在 '+(side==='left'?'L':'R')+line+' 添加代码评论');action.onclick=event=>{event?.preventDefault?.();event?.stopPropagation?.();if(!valid())return;reviewController.addDraft(selected(side,line)?reviewController.selection:{side,start:line,end:line});};action.addEventListener('pointerdown',event=>event.stopPropagation());node.append(action);},
                blocks(left,right){const found=points.filter(item=>item.side==='left'?left?.oldLine===item.line:right?.newLine===item.line);if(!found.length)return [];const cards=found.map(annotation=>({annotation,card:cardFor(annotation)})),height=split?Math.max(...['left','right'].map(side=>cards.filter(item=>item.annotation.side===side).reduce((sum,item)=>sum+item.card.height,0))):cards.reduce((sum,item)=>sum+item.card.height,0);
                    return [{count:1,rowHeight:height,renderRow(){const row=make('div','pw-review-row'+(split?' is-split':''));if(split){for(const side of ['left','right']){const column=make('div','pw-review-column');for(const item of cards)if(item.annotation.side===side)column.append(item.card.node);row.append(column);}}else for(const item of cards)row.append(item.card.node);return row;}}];}}
        }
        function reviewPoint(event){const node=event.target?.closest?.('[data-review-line]');return node && patch.contains(node)?{side:node.dataset.reviewSide,line:Number(node.dataset.reviewLine)}:null;}
        patch.addEventListener('pointerdown',event=>{if(event.button!==0 || event.target?.closest?.('.pw-review-add'))return;const point=reviewPoint(event);if(!point || !reviewController)return;event.preventDefault();const previous=reviewController.selection;if(!event.shiftKey && previous?.side===point.side && !previous.endSide && previous.start===point.line && previous.end===point.line){reviewController.select(null);reviewDragging=null;return;}reviewDragging=event.shiftKey&&previous?{side:previous.side,line:previous.start}:point;reviewController.select({side:reviewDragging.side,start:reviewDragging.line,end:point.line,...(reviewDragging.side===point.side?{}:{endSide:point.side})});});
        patch.addEventListener('pointermove',event=>{if(!reviewDragging || !(event.buttons&1))return;const point=reviewPoint(event);if(point)reviewController.select({side:reviewDragging.side,start:reviewDragging.line,end:point.line,...(reviewDragging.side===point.side?{}:{endSide:point.side})});});
        doc.addEventListener('pointerup',()=>{reviewDragging=null;});
        function draw(){
            const activeCard=doc.activeElement?.closest?.('[data-review-card]')?.dataset.reviewCard;if(activeCard && reviewCards.get(activeCard)?.node.reviewEditor?.isComposing)return;
            const split=isSplit();patch.classList.toggle('is-split',split);
            const focused=doc.activeElement,focusCard=focused?.closest?.('[data-review-card]')?.dataset.reviewCard,focusAction=focused?.dataset.reviewAction,focusKey=reviewViewKey,focusRange=focusCard?(reviewCards.get(focusCard)?.node.reviewEditor?.getSelection() || {start:focused.selectionStart,end:focused.selectionEnd,direction:focused.selectionDirection}):null,review=reviewRenderer(split);
            const ctx=context(),snapshot=detail,path=selectedPath,expected=mode.value==='unstaged'?'stage':mode.value==='staged'?'unstage':null,enabled=Boolean(onHunk && expected && api.status?.capabilities?.workspace_git_hunks && detail?.hunk_actions?.available && detail.hunk_actions.operation===expected);
            const hunkVisible=detail && !['added','new','deleted'].includes(detail.kind) && !detail.untracked;
            const control=hunkVisible && (enabled || canRevert() || canIndex())?(line,index)=>{const hunk=snapshot.hunks?.[index],wrapper=make('span','pw-diff-actions');
                if(canRevert() && !isWriteLocked()){const action=iconButton('撤销第 '+(index+1)+' 处更改','revert',()=>ctx.valid() && detail===snapshot && requestRevert('hunk',index));action.className+=' pw-revert-hunk';action.dataset.revertHunk=String(index);action.title='撤销此处更改';wrapper.append(action);}
                if(canIndex() && !isWriteLocked()){const action=iconButton((expected==='stage'?'暂存':'取消暂存')+'第 '+(index+1)+' 处更改',expected,()=>ctx.valid() && detail===snapshot && requestIndex('hunk',index));action.className+=' pw-index-hunk';action.dataset.indexHunk=String(index);action.title=expected==='stage'?'仅暂存此处已显示的更改':'仅取消暂存此处已显示的更改';wrapper.append(action);}
                if(!modernIndex() && enabled && !isWriteLocked() && hunk?.token && hunk.header===line.text){const node=iconButton((expected==='stage'?'暂存':'取消暂存')+'第 '+(index+1)+' 处更改',expected,async()=>{if(!ctx.valid() || detail!==snapshot || selectedPath!==path || isWriteLocked())return;try{await onHunk({token:hunk.token,path,operation:expected},ctx.project);}catch(error){if(ctx.sameScope())report(error);}});node.className+=' pw-hunk-action';node.title=expected==='stage'?'仅暂存此处已显示的更改':'仅取消暂存此处已显示的更改';wrapper.append(node);}
                return wrapper.children.length?wrapper:null;}:null;
            const finishLayout=focusCard && focusKey===reviewViewKey?reviewCards.get(focusCard)?.node.reviewEditor?.beginLayout():null;
            try{if(fullModel && root.ChatDiffVirtualizer?.create){patch.classList.toggle('is-virtual',true);virtualizer ||= root.ChatDiffVirtualizer.create({host:patch,document:doc,overscan:12});virtualizer.setBlocks(fullContextBlocks(fullModel,expandedGaps,split,doc,control,gapControl,review,codeFontSize));}
            else (split?renderSplitDiff:renderUnifiedDiff)(patch,detail?.diff || '',doc,control,review);
            if(focusCard && focusKey===reviewViewKey){const card=reviewCards.get(focusCard)?.node,target=focusAction==='toggle'?card?.querySelector?.('[data-review-action="toggle"]'):card?.dataset.reviewEditing==='true'?(card.reviewEditor?.element || card.querySelector?.('textarea')):null;if(target?.isConnected && !target.disabled){target.focus({preventScroll:true});if(focusRange.start!=null){if(card.reviewEditor)card.reviewEditor.restoreSelection(focusRange);else target.setSelectionRange?.(focusRange.start,focusRange.end,focusRange.direction);}}}}finally{finishLayout?.();}
            if(!detail || !detail.diff && (mode.value==='last-turn' || detail.binary || detail.reason_code || detail.empty_file))patch.replaceChildren();
            expand.disabled=!detail?.can_expand_context || detail.context>=100;expand.title=mode.value==='last-turn'?'回合记录没有可验证的历史全文，不能使用当前文件补齐。':detail?.truncated?'差异已截断，请缩小比较范围。':'按同一文件版本读取更多真实上下文（最多 100 行）。';
            expand.hidden=Boolean(api.status?.capabilities?.workspace_git_full_context && mode.value!=='last-turn');
            revertSection.hidden=!onRevert || !api.status?.capabilities?.workspace_git_revert || mode.value!=='unstaged' || !listing?.files?.length;revertSection.disabled=isWriteLocked() || filesLoading===generation || summaryError || revertSection.hidden;
            indexSection.hidden=!modernIndex() || !indexOperation() || !listing?.files?.length;indexSection.disabled=isWriteLocked() || filesLoading===generation || summaryError || indexSection.hidden;sectionLabel(indexSection,mode.value==='staged'?'取消暂存全部':'暂存全部',mode.value==='staged'?'unstage':'stage');
            if(mode.value!=='last-turn' && selectedPath){fileTitle.replaceChildren(make('span','',selectedPath));if(onRevert && api.status?.capabilities?.workspace_git_revert && ['staged','unstaged'].includes(mode.value) && detail?.kind!=='unmerged' && detail?.revision){const action=iconButton('撤销文件','revert',()=>requestRevert('file'));action.dataset.revertFile='';action.disabled=isWriteLocked() || !canRevert();fileTitle.append(action);}if(modernIndex() && indexOperation() && detail?.kind!=='unmerged'){const action=iconButton(indexOperation()==='stage'?'暂存文件':'取消暂存文件',indexOperation(),()=>requestIndex('file'));action.dataset.indexFile='';action.disabled=isWriteLocked() || !canIndex();fileTitle.append(action);}}
        }
        function refreshWrites(){for(const button of writeButtons)button.disabled=isWriteLocked();draw();}
        function commitDescription(item){return [item.message || item.subject,item.id,item.author,item.committed_at || item.date].filter(Boolean).join('\n');}
        function relativeCommitDate(item){const time=Date.parse(item.committed_at || item.date);if(!Number.isFinite(time))return '';const seconds=(time-Date.now())/1000,absolute=Math.abs(seconds),[unit,divisor]=absolute<60?['second',1]:absolute<3600?['minute',60]:absolute<86400?['hour',3600]:absolute<2592000?['day',86400]:absolute<31536000?['month',2592000]:['year',31536000];return new Intl.RelativeTimeFormat(doc.documentElement?.lang || 'zh-CN',{numeric:'auto'}).format(Math.round(seconds/divisor),unit);}
        function modeControls(){mode.textContent=labels[mode.value]+' ▾';branchRange.hidden=mode.value!=='branch';currentBranch.textContent=branchCurrent || status?.branch || 'HEAD';currentBranch.title=currentBranch.textContent;base.textContent=(base.value || '选择基准分支')+' ▾';base.title=base.value;commitSubject.hidden=mode.value!=='commit' || !selectedCommit;commitSubject.textContent=selectedCommit?.subject || '';commitSubject.title=selectedCommit?commitDescription(selectedCommit):'';onMode(mode.value);}
        function closeSubmenu(focus=false){if(!submenu)return;historyRead++;historyLoading=false;submenu.remove();submenu=null;submenuItems=[];commitEntry?.setAttribute('aria-expanded','false');if(focus)commitEntry?.focus();}
        function clearHover(){root.clearTimeout?.(hoverTimer);hoverTimer=null;}
        function closeMenu(focus=true){if(!menu)return;clearHover();const origin=menuKind==='branch'?base:mode,ctx=menuContext;menuRead++;historyRead++;historyLoading=false;branchLoading=false;closeSubmenu();try{menu.hidePopover?.();}catch(_){}menu.remove();menu=null;menuContext=null;menuItems=[];origin.setAttribute('aria-expanded','false');if(focus && ctx?.sameScope())origin.focus();}
        function positionMenu(node,origin,side=false){const rect=origin.getBoundingClientRect(),bounds=node.getBoundingClientRect(),win=doc.defaultView || root,width=win.innerWidth || root.innerWidth || 1280,height=win.innerHeight || root.innerHeight || 720;let left=side?(doc.documentElement?.dir==='rtl'?rect.left-bounds.width-4:rect.right+4):rect.left;if(side && left+bounds.width>width-6)left=rect.left-bounds.width-4;if(side && left<6)left=rect.right+4;node.style.left=Math.max(6,Math.min(left,width-bounds.width-6))+'px';node.style.top=Math.max(6,Math.min(side?rect.top:rect.bottom+4,height-bounds.height-6))+'px';}
        function menuItem(label,fn,items,selected=false){const item=button(label,fn);item.className='pw-source-item';item.setAttribute('role','menuitem');item.tabIndex=-1;item.setAttribute('aria-current',selected?'true':'false');items.push(item);return item;}
        function menuMessage(target,text){const message=make('p','pw-source-message',text);message.setAttribute('role','status');target.append(message);}
        function focusItems(items,last=false){(last?items.at(-1):items[0])?.focus();}
        function menuKey(event){
            if(!menu)return;const inSub=Boolean(submenu?.contains(doc.activeElement)),items=(inSub?submenuItems:menuItems).filter(item=>!item.disabled),index=items.indexOf(doc.activeElement),input=doc.activeElement?.tagName==='INPUT' || doc.activeElement?.tag==='input';
            if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeMenu();return;}
            if(event.key===(doc.documentElement?.dir==='rtl'?'ArrowRight':'ArrowLeft') && inSub){event.preventDefault();event.stopPropagation();closeSubmenu(true);return;}
            if(menuKind==='branch' && !input && index===0 && (event.key==='ArrowUp' || event.key==='Tab' && event.shiftKey)){event.preventDefault();branchSearch.focus();return;}
            if(menuKind==='branch' && input && event.key==='Enter'){event.preventDefault();const query=branchQuery.trim().toLocaleLowerCase(),choices=items.filter(item=>typeof item.dataset.branch==='string');if(query)(choices.find(item=>item.dataset.branch.toLocaleLowerCase()===query) || choices.find(item=>item.dataset.branch!==base.value))?.click();return;}
            if(event.key==='Tab'){closeMenu(false);return;}
            if(event.key===(doc.documentElement?.dir==='rtl'?'ArrowLeft':'ArrowRight') && doc.activeElement===commitEntry && commitEntry.getAttribute('aria-disabled')!=='true'){event.preventDefault();openCommits(true);return;}
            if(['ArrowDown','ArrowUp','Home','End'].includes(event.key) && (!input || ['ArrowDown','ArrowUp'].includes(event.key))){event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?items.length-1:event.key==='ArrowDown'?(index+1)%items.length:(index<0?items.length-1:(index-1+items.length)%items.length);if(!inSub && items[next]!==commitEntry)closeSubmenu();items[next]?.focus();return;}
            if(!input && ['Enter',' '].includes(event.key)){event.preventDefault();doc.activeElement?.click();return;}
            if(!input && event.key.length===1 && !event.ctrlKey && !event.metaKey && !event.altKey){const now=Date.now();typeAhead=now-typeAheadAt<700?typeAhead+event.key:event.key;typeAheadAt=now;const order=[...items.slice(index+1),...items.slice(0,index+1)];order.find(item=>item.textContent.toLocaleLowerCase().startsWith(typeAhead.toLocaleLowerCase()))?.focus();}
        }
        function openMenu(kind,last=false){
            if(menu && menuKind===kind){closeMenu();return;}closeMenu(false);if(!isVisible())return;menuContext=context();menuKind=kind;menu=make('div','pw-source-menu'+(kind==='branch'?' pw-base-menu':''));menu.setAttribute('role','menu');menu.setAttribute('aria-label',kind==='source'?'更改来源菜单':'比较基准分支菜单');menu.setAttribute('popover','auto');menu.tabIndex=-1;menu.addEventListener('keydown',menuKey);const opened=menu;menu.addEventListener('toggle',event=>{if(event.newState==='closed' && menu===opened)closeMenu(false);});
            (doc.body || host).append(menu);menu.showPopover?.();const origin=kind==='branch'?base:mode;origin.setAttribute('aria-expanded','true');
            if(kind==='source'){
                const groups=[getLastTurnDiff?['last-turn']:[],['branch','uncommitted','unstaged','staged'],['commit']].filter(group=>group.length);
                for(const [index,group] of groups.entries()){if(index){const separator=make('div','pw-source-separator');separator.setAttribute('role','separator');menu.append(separator);}for(const value of group){const unavailable=value!=='last-turn' && !status?.repository,item=menuItem(value==='commit'?'提交':labels[value],()=>unavailable?undefined:value==='commit'?openCommits(true):selectMode(value),menuItems,mode.value===value);item.dataset.source=value;item.setAttribute('aria-disabled',unavailable?'true':'false');if(unavailable)item.title=status?.reason || '此项目尚未使用 Git。';item.onpointerenter=()=>{clearHover();if(value==='commit' && !unavailable)hoverTimer=root.setTimeout?.(()=>openCommits(false),200);else closeSubmenu();};item.onpointerleave=clearHover;if(value==='commit'){commitEntry=item;item.setAttribute('aria-haspopup','menu');item.setAttribute('aria-expanded','false');item.append(make('span','pw-source-chevron','›'));}menu.append(item);}}
                focusItems(menuItems.filter(item=>!item.disabled),last);
            }else{branchQuery='';branchSearch=make('input','pw-source-search');branchSearch.setAttribute('aria-label','查找基准分支');branchSearch.placeholder='查找分支';branchSearch.oninput=()=>{branchQuery=branchSearch.value;renderBranches();};branchList=make('div');menu.append(branchSearch,branchList);branchSearch.focus();loadBranchMenu();}
            positionMenu(menu,origin);
        }
        function selectMode(value){if(!menuContext?.valid())return;closeMenu();pinnedReviewTarget=null;mode.value=value;return load();}
        async function openCommits(focus){
            if(!menu || menuKind!=='source' || !menuContext?.valid())return;if(submenu){if(focus)(submenuItems[0] || submenu).focus();return;}
            submenu=make('div','pw-source-menu pw-source-submenu');submenu.setAttribute('role','menu');submenu.setAttribute('aria-label','提交列表');submenu.tabIndex=-1;menu.append(submenu);commitEntry.setAttribute('aria-expanded','true');renderCommits(focus);positionMenu(submenu,commitEntry,true);
            if(!historyLoaded || historyError)await readCommitMenu(false,focus);
        }
        function renderCommits(focus=false){
            if(!submenu)return;const old=doc.activeElement,key=old?.dataset?.commit,hadFocus=submenu.contains(old);submenu.replaceChildren();submenuItems=[];
            if(historyLoading && !commits.length)menuMessage(submenu,'正在加载提交…');
            else if(historyError){menuMessage(submenu,historyError);submenu.append(menuItem('重试',()=>readCommitMenu(false,true),submenuItems));}
            else if(!commits.length)menuMessage(submenu,'此分支没有提交。');
            else{const scroll=make('div','pw-source-scroll');for(const item of commits){const action=menuItem('',()=>{if(!menuContext?.valid())return;commitSelect.value=item.id;selectedCommit=item;return selectMode('commit');},submenuItems,mode.value==='commit' && commitSelect.value===item.id),relative=relativeCommitDate(item);action.className+=' pw-source-commit';action.dataset.commit=item.id;action.title=commitDescription(item);action.setAttribute('aria-label',[item.subject,relative,item.short_id || item.id.slice(0,7),item.author].filter(Boolean).join(' · '));action.append(make('span','pw-source-subject',item.subject || '（无提交说明）'),make('span','pw-source-meta',relative));scroll.append(action);}submenu.append(scroll);if(nextOffset!==null){const more=menuItem(historyLoading?'正在加载…':'加载更多提交',()=>readCommitMenu(true,true),submenuItems);more.disabled=historyLoading;submenu.append(more);}}
            if(focus || hadFocus)((key && submenuItems.find(item=>item.dataset.commit===key)) || submenuItems.find(item=>!item.disabled) || submenu).focus();positionMenu(submenu,commitEntry,true);
        }
        async function readCommitMenu(append,focus=false){if(historyLoading || !menuContext?.valid())return;const ctx=menuContext,opened=menu,child=submenu;historyLoading=true;historyError='';renderCommits(focus);try{await loadCommitOptions(append,ctx);}catch(error){if(ctx.valid() && menu===opened && submenu===child){historyError=error.message || '无法加载提交';if(append){commits=[];historyLoaded=false;}}}finally{if(ctx.valid() && menu===opened && submenu===child){historyLoading=false;renderCommits(focus);}}}
        function renderBranches(){
            if(!menu || menuKind!=='branch')return;const active=doc.activeElement,inList=branchList.contains(active);branchList.replaceChildren();menuItems=[];
            if(branchLoading)menuMessage(branchList,'正在加载分支…');else if(branchError){menuMessage(branchList,branchError);branchList.append(menuItem('重试',loadBranchMenu,menuItems));}else{const items=branches.filter(item=>item.name.toLocaleLowerCase().includes(branchQuery.trim().toLocaleLowerCase()));if(!items.length)menuMessage(branchList,branchQuery?'没有匹配的本地分支。':'没有可比较的本地分支。');const scroll=make('div','pw-source-scroll');for(const item of items){const action=menuItem(item.name,()=>{if(!menuContext?.valid())return;closeMenu();pinnedReviewTarget=null;base.value=item.name;return load();},menuItems,item.name===base.value);action.title=item.name;action.dataset.branch=item.name;scroll.append(action);}branchList.append(scroll);}if(inList)(menuItems.find(item=>!item.disabled) || branchSearch).focus();positionMenu(menu,base);
        }
        async function loadBranchMenu(){if(!menuContext?.valid())return;const ctx=menuContext,ticket=++menuRead,opened=menu;branchLoading=true;branchError='';renderBranches();try{const result=await request('/git/branches',ctx);if(!ctx.valid() || menu!==opened || ticket!==menuRead)return;branches=result.branches || [];branchCurrent=result.current || '';modeControls();}catch(error){if(ctx.valid() && menu===opened && ticket===menuRead)branchError=error.message || '无法加载分支';}finally{if(ctx.valid() && menu===opened && ticket===menuRead){branchLoading=false;renderBranches();}}}
        doc.addEventListener?.('pointerdown',event=>{if(menu && !menu.contains(event.target) && event.target!==mode && event.target!==base)closeMenu(false);});
        (doc.defaultView || root).addEventListener?.('resize',()=>closeMenu(false));
        async function loadCommitOptions(append=false,ctx=context()) {
            const ticket=++historyRead,offset=append?nextOffset:0;if(offset===null)return;
            try {
                const result=await request('/git/history?limit=30&offset='+offset,ctx);if(!ctx.valid() || ticket!==historyRead)return;
                if(append && historyHead!==result.head)throw new Error('提交历史已变化，请刷新后重新选择。');
                commits=append?[...commits,...result.commits.filter(item=>!commits.some(old=>old.id===item.id))]:result.commits;historyHead=result.head;nextOffset=result.next_offset ?? null;historyLoaded=true;
            } catch(error){if(ctx.valid() && ticket===historyRead)throw error;}
        }
        function appendFiles(entries,ctx) {
            for(const entry of entries) {
                const row=make('div','pw-git-row');row.dataset.path=entry.path;
                const kind=entry.untracked?'未跟踪':({added:'新增',modified:'修改',deleted:'删除',renamed:'重命名',copied:'复制',unmerged:'冲突',type_changed:'类型更改'})[entry.kind] || '更改';
                row.append(make('span','pw-git-state',kind),button(entry.original_path?entry.original_path+' → '+entry.path:entry.path,()=>ctx.valid()&&loadDetail(entry.path)));
                if(Number.isSafeInteger(entry.additions) && Number.isSafeInteger(entry.deletions))row.append(make('span','pw-change-count','+'+entry.additions+' −'+entry.deletions));
                const working=status.entries?.find(item=>item.path===entry.path) || (entry.untracked?{index_status:'?',worktree_status:'?'}:null),local=['uncommitted','staged','unstaged'].includes(mode.value);
                const mutate=operation=>async()=>{if(ctx.valid())try{await onStage(operation,entry.path);}catch(error){if(ctx.sameScope())report(error);}};
                if(!modernIndex() && local && working) {
                    const add=(label,operation)=>{const action=button(label,mutate(operation));action.disabled=isWriteLocked();writeButtons.push(action);row.append(action);};
                    if(mode.value!=='unstaged' && ![' ','?'].includes(working.index_status))add('取消暂存','unstage');
                    if(mode.value!=='staged' && working.worktree_status!==' ')add('暂存','stage');
                }
                list.append(row);
            }
        }
        async function loadMoreFiles() {
            if(filesLoading===generation || nextFileOffset===null || !listing)return;
            const ctx=context(),token=generation,values=query();values.set('offset',String(nextFileOffset));values.set('revision',listing.revision);filesLoading=token;moreFiles.disabled=true;draw();
            try {
                const result=await request('/git/changes?'+values,ctx);if(!ctx.valid())return;
                if(result.revision!==listing.revision)throw new Error('更改列表已变化，请刷新后重新查看。');
                const fresh=(result.files || []).filter(entry=>!listing.files.some(old=>old.path===entry.path));listing.files.push(...fresh);summaryError=false;appendFiles(fresh,ctx);nextFileOffset=result.next_offset ?? null;moreFiles.hidden=nextFileOffset===null;
            } catch(error){if(ctx.valid()){summaryError=true;report(error);}}
            finally{if(filesLoading===token)filesLoading=null;if(ctx.valid()){moreFiles.disabled=false;draw();}}
        }
        async function loadDetail(path,contextLines=3) {
            if(!listing || mode.value==='last-turn' || !listing.files.some(item=>item.path===path))return;
            const ctx=context(),ticket=++detailRead,values=query(),previous=selectedPath===path?detail:null;selectedPath=path;values.set('path',path);values.set('context',String(contextLines));values.set('revision',listing.revision);
            if(contextLines>3 && previous?.revision)values.set('file_revision',previous.revision);
            resetFull();detailPending=true;if(!previous)detail=null;draw();note.textContent='读取差异…';expand.disabled=true;
            for(const row of list.children)row.classList.toggle('is-selected',row.dataset.path===path);
            try {
                const result=await request('/git/diff?'+values,ctx);if(!ctx.valid() || ticket!==detailRead)return;
                if(result.view_revision!==listing.revision)throw new Error('更改状态已变化，请刷新后重新查看。');
                detail=result;detailPending=false;draw();
                note.textContent=result.message || result.reason || (result.binary?'二进制文件无法显示文本差异。':result.truncated?'差异较大，仅显示服务器返回的部分内容。':result.untracked?'新文件，尚未跟踪。':contextLines>3?'已展开真实上下文：'+contextLines+' 行。':'');
                if(!modernIndex() && api.status?.capabilities?.workspace_git_hunks && ['staged','unstaged'].includes(mode.value) && result.hunk_actions?.available===false && result.hunk_actions.reason)note.textContent+=(note.textContent?' ':'')+result.hunk_actions.reason;
                detailNote=note.textContent;observeFullContext();
            } catch(error){if(ctx.valid() && ticket===detailRead){detail=null;detailPending=false;draw();report(error);}}
        }
        async function load() {
            invalidate();const ctx=context(),oldPath=selectedPath;listing=null;detail=null;nextFileOffset=null;moreFiles.hidden=true;writeButtons=[];draw();list.replaceChildren();fileTitle.textContent='';note.textContent='读取更改…';modeControls();
            try {
                if(mode.value==='last-turn') {
                    const result=await getLastTurnDiff(ctx.project);if(!ctx.valid())return;
                    selectedPath=null;detail=result?{...result,context:0,can_expand_context:false,commentable:false}:null;
                    if(result?.diff && api.status?.capabilities?.review_comments && root.ChatReviewComments?.splitDiffFiles){
                        const files=root.ChatReviewComments.splitDiffFiles(result.diff),record=[result.task_id,result.turn_id,result.updated_sequence??result.sequence].join(':'),identified=result.task_id && result.turn_id && (result.updated_sequence??result.sequence)!=null && record.length<=200;
                        turnFindFiles=files;
                        const select=(file,index)=>{if(!ctx.valid())return;resetFull();selectedPath=file.path;detail={...result,diff:file.diff,context:0,can_expand_context:false,commentable:Boolean(identified && file.commentable),view_revision:record,revision:record};for(const row of list.children)row.classList.toggle('is-selected',row.dataset.turnFile===String(index));draw();fileTitle.textContent=file.path || '回合文件变更记录（路径不可验证）';};
                        for(const [index,file] of files.entries()){const row=make('div','pw-git-row'),choose=button(file.path || '路径不可验证的变更 '+(index+1),()=>select(file,index));row.dataset.turnFile=String(index);row.append(choose);list.append(row);}
                        if(files.length)select(files[0],0);
                    }
                    draw();if(!selectedPath)fileTitle.textContent=result?'回合文件变更记录':'';
                    if(!result){note.textContent='当前聊天与项目没有可用的回合差异。';return;}
                    const issues=(result.issues || []).map(item=>item.message).filter(Boolean).join(' '),origin=result.source==='native-file-change'?'此记录来自回合内的文件变更事件。':'此差异来自回合记录。';
                    note.textContent=(result.diff===null?'此回合差异暂不可用。':result.diff===''?'此回合没有净文件变化。':origin+(result.complete===false?' 当前仅显示部分记录，不能代表整个回合的净变化。':result.truncated===true?' 回合差异已截断。':result.truncated===null || result.complete===null?' 旧回合记录完整性未知。':''))+(issues?' '+issues:'')+' 没有可验证的历史全文，不能展开上下文。';return;
                }
                if(!status?.repository){note.textContent=status?.reason || '此项目尚未使用 Git。';return;}
                if(mode.value==='branch' && pinnedReviewTarget){
                    base.value=pinnedReviewTarget.baseBranch;branches=[{name:base.value}];modeControls();
                }else if(mode.value==='branch') {
                    const result=await request('/git/branches',ctx);if(!ctx.valid())return;
                    branches=result.branches || [];branchCurrent=result.current || '';base.value=branches.some(item=>item.name===base.value)?base.value:branchCurrent || branches[0]?.name || '';modeControls();
                    if(!base.value){note.textContent='此仓库没有可比较的本地分支。';return;}
                }
                if(mode.value==='commit' && !commitSelect.value){note.textContent='请从来源菜单选择要比较的提交。';return;}
                const result=await request('/git/changes?'+query(),ctx);if(!ctx.valid())return;listing=result;
                appendFiles(result.files || [],ctx);nextFileOffset=result.next_offset ?? null;moreFiles.hidden=nextFileOffset===null;moreFiles.disabled=false;
                if(!result.files?.length){note.textContent='此比较范围没有更改。';return;}
                if(result.truncated)note.textContent='文件列表过大，仅显示部分更改。';
                await loadDetail(result.files.some(item=>item.path===oldPath)?oldPath:result.files[0].path);
            } catch(error){if(ctx.valid())report(error);}
        }
        layout.onchange=draw;
        function findTarget(){
            if(!isVisible() || host.hidden || !(listing?.files?.length || turnFindFiles.length))return null;
            const ctx=context(),source=listing || turnFindFiles,revision=listing?.revision;
            const valid=()=>ctx.valid() && source===(listing || turnFindFiles);
            async function search(pattern,current){
                const matches=[];let total=0;
                function collect(text,path,side,line){
                    for(const hit of text.matchAll(pattern)){
                        total++;
                        if(matches.length<250)matches.push({path,side,line,from:hit.index,to:hit.index+hit[0].length});
                    }
                }
                let entries=[...(source.files || source)],offset=listing?nextFileOffset:null;
                while(valid() && current()){
                    for(const entry of entries){
                        if(!current() || !valid())return {matches:[],total:0};
                        const path=entry.path;
                        if(!path)continue;
                        collect(entry.original_path?entry.original_path+' -> '+path:path,path,null,null);
                        let rows=findRows.get(path);
                        if(!rows){
                            if(typeof entry.diff==='string' || path===selectedPath && detail && !detailPending){
                                rows=parseUnifiedDiff(entry.diff ?? detail.diff ?? '');
                            }else{
                                const values=query();values.set('revision',revision);values.set('path',path);values.set('context','3');
                                const result=await request('/git/diff?'+values,ctx);
                                if(!valid() || !current())return {matches:[],total:0};
                                if(result.view_revision!==revision)throw new Error('更改状态已变化，请刷新后重新查看。');
                                rows=parseUnifiedDiff(result.diff || '');
                            }
                            findRows.set(path,rows);
                        }
                        for(const row of rows){
                            const side=row.type==='removed'?'old':'new',line=side==='old'?row.oldLine:row.newLine;
                            if(line!=null)collect(row.text.slice(1),path,side,line);
                        }
                    }
                    if(offset==null)break;
                    const values=query();values.set('revision',revision);values.set('offset',String(offset));
                    const result=await request('/git/changes?'+values,ctx);
                    if(!valid() || !current())return {matches:[],total:0};
                    if(result.revision!==revision || result.next_offset!=null && result.next_offset<=offset)throw new Error('更改列表已变化，请刷新后重新查看。');
                    entries=result.files;offset=result.next_offset;
                }
                return {matches,total};
            }
            function range(match){
                if(!valid() || match.side && match.path!==selectedPath)return null;
                let element,prefix=0;
                if(!match.side){
                    const row=Array.from(list.children).find(item=>item.dataset.path===match.path || turnFindFiles[item.dataset.turnFile]?.path===match.path);
                    element=row?.querySelector('button');if(!element)return null;
                }else{
                    const key=match.side==='old'?'data-find-old':'data-find-new',side=match.side==='old'?1:2;
                    const selector='['+key+'="'+match.line+'"]';
                    element=patch.querySelector('.pw-diff-line'+selector+',.pw-split-cell:nth-child('+side+')'+selector);
                    if(!element)return null;prefix=Number(element.dataset.findPrefix || 0);
                }
                const text=Array.from(element.childNodes).find(node=>node.nodeType===3);
                if(!text)return null;
                let from=match.from+prefix,to=match.to+prefix;
                if(!match.side){
                    const boundary=text.nodeValue.indexOf(' → ');
                    if(boundary>=0){if(from>boundary+2)from--;if(to>boundary+2)to--;}
                }
                if(to>text.length || from>=to)return null;
                const result=doc.createRange();result.setStart(text,from);result.setEnd(text,to);
                return {range:result,element};
            }
            async function reveal(match,current){
                if(!valid() || !current())return;
                while(listing && !listing.files.some(entry=>entry.path===match.path) && nextFileOffset!=null){
                    const offset=nextFileOffset;await loadMoreFiles();
                    if(!valid() || !current() || nextFileOffset===offset)return;
                }
                if(selectedPath!==match.path){
                    if(listing)await loadDetail(match.path);
                    else list.children[turnFindFiles.findIndex(entry=>entry.path===match.path)]?.querySelector('button')?.click();
                }
                if(!valid() || !current() || selectedPath!==match.path)return;
                if(match.side && virtualizer?.revealLine(match.side,match.line))return;
                range(match)?.element.scrollIntoView({block:'center',inline:'nearest'});
            }
            return {source,patch,search,range,reveal};
        }
        const win=doc.defaultView || root;
        let codeFontSize=win.StudioAppearance?.get().codeFontSize ?? 12;
        win.addEventListener?.('studio-appearance-change',event=>{
            if(event.detail.codeFontSize!==codeFontSize){
                codeFontSize=event.detail.codeFontSize;
                if(fullModel)draw();
            }
        });
        if(win.ResizeObserver){const resize=new win.ResizeObserver(entries=>{containerWidth=entries[0]?.borderBoxSize?.[0]?.inlineSize ?? entries[0]?.contentRect.width ?? 0;if(layout.value==='auto' && isSplit()!==patch.classList.contains('is-split'))draw();});resize.observe(patch);}
        modeControls();draw();
        return {async refresh(value){status=value;commits=[];historyLoaded=false;historyHead=null;nextOffset=null;historyError='';const next=identity();if(next!==scope){
                if(scope)reviewScopes.set(scope,{mode:mode.value,base:base.value,commit:commitSelect.value,selectedCommit,selectedPath,pinnedReviewTarget});
                const previous=reviewScopes.get(next);scope=next;pinnedReviewTarget=previous?.pinnedReviewTarget || null;
                mode.value=previous?.mode || 'uncommitted';base.value=previous?.base || '';commitSelect.value=previous?.commit || '';
                selectedCommit=previous?.selectedCommit || null;selectedPath=previous?.selectedPath || null;branches=[];branchCurrent='';
            }return load();},async selectReview(target){if(!['uncommitted','branch'].includes(target?.mode) || target.mode==='branch' && !target.baseBranch)throw new Error('无效的审查比较范围。');pinnedReviewTarget={...target};mode.value=target.mode;base.value=target.baseBranch || '';layout.value='split';return load();},findTarget,invalidate,prepare,host,toolbar,refreshWrites,hasReviewEdits:()=>reviewController?.annotations().some(({draft})=>draft && (draft.original ? draft.text!==draft.original.content[0].text : !!draft.text.trim())),refreshReviewComments:()=>{if(isVisible())draw();}};
    }
    function relativeFilePath(reference,project) {
        const base=String(project?.path || '').replace(/\\/g,'/').replace(/\/$/,''),path=reference.path;
        if(!project?.id || !base || !path || path.startsWith('//') || path.split('/').some(part=>part==='..' || part.toLowerCase()==='.git'))return null;
        let relative=path;
        if(/^(?:[a-z]:\/|\/)/i.test(path)) {
            const prefix=base+'/',windows=/^[a-z]:/i.test(base);
            if(!(windows ? path.toLowerCase().startsWith(prefix.toLowerCase()) : path.startsWith(prefix)))return null;
            relative=path.slice(prefix.length);
        }
        return relative && !/[:\u0000-\u001f]/.test(relative) ? relative : null;
    }
    async function resolveFileLinks(references,project,api) {
        const groups=new Map(),resolved=[];
        for(const reference of references) {
            const path=relativeFilePath(reference,project);if(!path)continue;
            const parent=path.split('/').slice(0,-1).join('/');
            if(!groups.has(parent))groups.set(parent,[]);groups.get(parent).push({...reference,path});
        }
        await Promise.all([...groups].map(async([parent,references])=>{
            let offset=0,pending=references;
            try {do {
                const page=await api.call('/projects/'+encodeURIComponent(project.id)+'/workspace/tree?path='+encodeURIComponent(parent)+'&offset='+offset);
                pending=pending.filter(reference=>{
                    const entry=(page.entries || []).find(entry=>entry.kind==='file' && (/^[a-z]:/i.test(project.path) ? entry.path.toLowerCase()===reference.path.toLowerCase() : entry.path===reference.path));
                    if(entry)resolved.push({...reference,path:entry.path,kind:'project',projectId:project.id});return !entry;
                });
                if(!page.has_more || !Number.isInteger(page.next_offset) || page.next_offset<=offset)break;
                offset=page.next_offset;
            } while(pending.length);} catch(_) { /* Unknown files remain plain text; the editor rechecks on open. */ }
        }));
        return resolved;
    }
    function projectFilePath(project,path) {
        if(!project?.id || typeof path!=='string' || !path || /[\\:\u0000-\u001f]/.test(path) || path.split('/').some(part=>!part || part==='.' || part==='..' || part.toLowerCase()==='.git'))throw new Error('文件路径无效，请刷新项目文件列表。');
        const base=String(project.path || '').replace(/\\/g,'/');
        if(!/^(?:[a-z]:\/|\/)/i.test(base) || /[\u0000-\u001f]/.test(base))throw new Error('项目路径不可用，请重新选择项目。');
        const result=base.replace(/\/$/,'')+'/'+path;return String(project.path).includes('\\')?result.replace(/\//g,'\\'):result;
    }
    function create({button, contentView, getProject, getConversation, getTerminalHost=()=>getConversation()?.wsl_target, getGenerationContext=()=>null, api, notify, contextKey=()=>null, openTargetOwner=()=>'', commitState, onStateChange=()=>{}, onActionsChange=()=>{}, closedTabs=null, inheritForkTerminals, canAddReference=()=>false, onReference, onFileQuote, canPreviewHtml=()=>false, onPreviewHtml, onClosePreviewHtml, onSetPreviewHtmlActive, onReselectDirect, richView=null, getRichContext=()=>null, renderMarkdown=null, getLastTurnDiff, getReviewComments, onReviewCommentsChange, focusComposer, getModelReviewComments, onDismissModelReviewComment, reviewSuggestions, document:doc=root.document}) {
        const scopedViews=typeof getConversation==='function';getConversation=getConversation || (()=>null);
        const fileRecents=root.ChatFileRecents?.create();
        function rememberRecentFile(value,context,rootPath){fileRecents?.recordFile(context,value,rootPath).catch(error=>{if(context.owner===openTargetOwner())notify?.('文件已打开或保存，最近记录未保存：'+error.message);});}
        const make=(tag,cls,text)=>{const n=doc.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
        const act=(label,fn)=>{const b=make('button','pw-action',label);b.type='button';b.onclick=()=>Promise.resolve().then(async()=>{if(touchView())try{return await fn();}finally{viewChanged();}}).catch(report);return b;};
        const panel=make('aside','project-workspace');panel.hidden=true;panel.setAttribute('aria-label','项目工作区');
        const head=make('header','pw-head'), title=make('strong','pw-title','工作区'), tabs=make('div','pw-tabs');tabs.setAttribute('role','tablist');
        const content=make('div','pw-content'), status=make('p','pw-status');status.setAttribute('role','status');
        const close=make('button','pw-action','关闭');close.type='button';
        function closeWorkspace(restoreFocus=true){
            if(restoreFocus && !touchView())return;closeViewerTabs();sourceViewer?.clear();richOperation++;remember();if(bottom.hidden)cancelTerminalActivation();revertConfirmation.close();closeCommitDialog(false);closeGitPanel(false);closeGitMenu();invalidateFileActions();changesView.invalidate();fileRead++;treeRead++;gitRead++;diffRead++;clearHtmlPreviews();clearMarkdownPreview();selectionEdit?.suspend();goToLine?.suspend();panel.hidden=true;clearInlineImages();metadataCard?.update(null);fileLanguage?.suspend();doc.body.classList.remove('project-workspace-open');
            clearProjectImage();
            if(restoreFocus){contentView?.close(false);button.focus();if(boundView?.needsApply){const changed=boundView.snapshot.open;boundView.snapshot={...boundView.snapshot,open:false};boundView.needsRestore=false;if(changed)onStateChange();}else viewChanged();}
        }
        close.onclick=()=>{const files=openFiles,owner=openTargetOwner(),navigation=contextKey(),stamp=epoch,current=()=>files===openFiles&&owner===openTargetOwner()&&navigation===contextKey()&&stamp===epoch;return filesBusy()?prepareFiles().then(()=>{if(current())closeWorkspace();}).catch(error=>{if(current())report(error);}):closeWorkspace();};
        close.setAttribute('aria-label','关闭工作区');head.append(title);if(contentView)head.append(contentView.control(doc,'pw-action'));head.append(close);panel.append(head,tabs,status,content);doc.querySelector('.chat-shell').append(panel);
        const sections={}, tabButtons={};
        let fileLanguage=null;
        let project=null, epoch=0, workspaceNavigation=null, currentTab='files', file=null, editor=null, fileRead=0, fileReadTarget=null, savePending=null, treeRead=0, gitRead=0, diffRead=0, treePath='', gitStatus=null;
        let saving=false, gitWriting=false, terminal=null, terminalId=null, sequence=0, polling=false, fit=null, terminalStarting=false, terminalReplaying=false, terminalRunning=false, terminalSessions=[];
        let terminalGuestBound=false,terminalRegistryId=null,terminalScope=null,terminalState=null,terminalStatusRevision=0,terminalActivationFrame=null,terminalClaim=null;
        const terminalActivations=new Set();
        let branchData=null,branchRead=0,historyRead=0,branchWriting='',branchProjectId=null,historyHead=null,historyOffset=null;
        const hunkWorking=new Set(),hunkActions=createHunkActions({api,onChange:()=>{updateBranchControls();renderHunkPending();}});
        const indexWorking=new Set(),indexOutcomes=new Map(),indexActions=createIndexActions({api,onChange:()=>{updateBranchControls();renderIndexPending();}});
        const revertWorking=new Set(),revertOutcomes=new Map(),revertPreparation=new Map(),revertActions=createRevertActions({api,onChange:()=>{updateBranchControls();renderRevertPending();}}),revertConfirmation=createRevertConfirmation({document:doc});
        function hunkLocked(selected=project){return Boolean(hunkActions.state(selected) || hunkActions.busy(selected) || hunkWorking.has(selected?.id) || revertActions.state(selected) || revertActions.busy(selected) || revertWorking.has(selected?.id) || indexActions.state(selected) || indexActions.busy(selected) || indexWorking.has(selected?.id));}
        let fileMenu=null,menuOrigin=null,menuOperation=0,fileMenuSequence=0;const fileTransfers=new Set(),fileOpenRequests=new Set(),fileTargetReads=new Map();
        const views=new Map(),draftScopes=new Map();let drafts=new Map(),openFiles=new Map(),activeFiles=new Map(),boundView=null,fileTabSequence=0,fileTabsSignature='';const draftKey='890-project-editor-drafts',scopedDraftKey='890-project-editor-drafts-by-workspace';
        const handoffDrafts=new Map(),fileWriteBlocks=new Map();let saveChain=Promise.resolve(),autosaveSequence=0;
        const forkViews=new Map(),preparedForkViews=new Map(),workspaceRevisions=new Map(),applyingViews=new Set(),consumingViews=new Map(),syncingViews=new Map();let stateWrites=Promise.resolve();
        try {
            if(!scopedViews)for(const [key,value] of JSON.parse(root.sessionStorage.getItem(draftKey)||'[]'))drafts.set(key,value);
            else {const saved=JSON.parse(root.sessionStorage.getItem(scopedDraftKey)||'null');if(saved?.version===1)for(const entry of saved.scopes || [])if(draftScopeKey(entry) && Array.isArray(entry.files))draftScopes.set(draftScopeKey(entry),{identity:{owner:entry.owner,projectId:entry.projectId,root:entry.root,...(entry.filesOnly?{filesOnly:true,kind:entry.kind,conversationId:entry.conversationId}:{})},drafts:new Map(entry.files.filter(([key,value])=>typeof key==='string' && (key.startsWith(entry.projectId+':') || key.startsWith('selected-folder:') || key.startsWith('direct-file:')) && typeof value?.content==='string' && typeof value?.revision==='string'))});for(const item of saved?.handoffs || [])if(typeof item.operationId==='string' && handoffIdentity(item.sourceIdentity,item.destinationIdentity))handoffDrafts.set(item.sourceIdentity.owner+'\n'+item.operationId,item);}
        } catch(_) {}
        try{for(const [key,value] of JSON.parse(root.sessionStorage.getItem('890-local-file-unresolved-writes') || '[]'))if(typeof key==='string'&&value?.unknown===true)fileWriteBlocks.set(key,{...value,receipt:undefined,rejection:undefined});}catch(_){}
        function report(error) {status.textContent=error.message || String(error);notify?.(status.textContent);}
        function base(p=project) {if(!p?.id)throw new Error('请先选择项目。');return '/projects/'+encodeURIComponent(p.id)+'/workspace';}
        function request(path,options,p=project) {return api.call(base(p)+path,options);}
        const viewerTabs=new Map();let viewerTabId=0,viewerIntent=0;
        function viewerContext(){
            const selected=getProject(),conversation=getConversation();
            if(!selected?.id || project?.id!==selected.id || panel.hidden || getTerminalHost() || conversation?.ssh_target || !openTargetOwner())return null;
            return {scope:{project_id:selected.id,conversation_id:conversation?.id || null},owner:openTargetOwner(),host:'local',navigation:contextKey()};
        }
        const pluginViewers=root.WorkspacePluginViewers?.create({api,getContext:viewerContext,document:doc,show:showPluginViewer});
        function removeViewerTab(id){
            const row=viewerTabs.get(id);if(!row)return;
            viewerTabs.delete(id);row.widget.dispose();sections[id].remove();tabButtons[id].remove();delete sections[id];delete tabButtons[id];
        }
        function closeViewerTabs(){
            viewerIntent++;pluginViewers?.cancel();
            if(viewerTabs.has(currentTab))currentTab='files';
            for(const id of [...viewerTabs.keys()])removeViewerTab(id);
        }
        function showPluginViewer(spec){
            if(!spec.current())return;
            const key=JSON.stringify([spec.context.scope,spec.target,spec.viewer.server_id,spec.viewer.tool_name,spec.viewer.source_revision]);
            const prior=[...viewerTabs.values()].find(row=>row.key===key);
            if(prior){showTab(prior.id);tabButtons[prior.id].focus();return;}
            const id='viewer-'+(++viewerTabId),tab=act(spec.label,()=>showTab(id)),section=make('section','pw-section pw-viewer');
            tab.classList.add('pw-viewer-tab');
            tab.setAttribute('role','tab');tab.id='pw-tab-'+id;tab.setAttribute('aria-controls','pw-section-'+id);tab.title=spec.viewer.title;
            section.id='pw-section-'+id;section.setAttribute('role','tabpanel');section.setAttribute('aria-labelledby',tab.id);
            const toolbar=make('div','pw-toolbar'),exit=act('关闭查看器',async()=>{await showTab('files');removeViewerTab(id);tabButtons.files.focus();});
            if(spec.options){
                const choose=make('select','pw-action');choose.setAttribute('aria-label','文件查看器');
                const option=(label,value)=>{const node=make('option','',label);node.value=value;choose.append(node);};
                let choices=spec.options;
                function renderChoices(changed=false){
                    choose.replaceChildren();
                    if(changed){option('查看器选项已更新，请重新选择','changed');choose.firstChild.disabled=true;}
                    option('内置查看器','');
                    for(const [index,row] of choices.entries()){
                        option(row.viewer.title || row.viewer.tool_name,String(index));
                        if(!changed && row.viewer.server_id===spec.viewer.server_id && row.viewer.tool_name===spec.viewer.tool_name)choose.value=String(index);
                    }
                    if(changed)choose.value='changed';
                }
                renderChoices();let activeChoice=choose.value;
                choose.onchange=async()=>{
                    if(!spec.current())return;choose.disabled=true;
                    try{
                        const result=await spec.choose(choose.value===''?null:choices[Number(choose.value)]);
                        if(result && spec.current()){
                            choices=result.options;renderChoices(true);activeChoice=choose.value;notify?.(result.message);
                        }else if(currentTab!==id)removeViewerTab(id);
                    }catch(error){choose.value=activeChoice;report(error);}finally{choose.disabled=false;}
                };
                toolbar.append(choose);
            }else{const builtin=act('使用内置浏览器',()=>{if(spec.current())return spec.builtin();});toolbar.append(builtin);}
            toolbar.append(exit);
            const widget=root.WorkbenchMcpAppHost.create({descriptor:{title:spec.viewer.title,server_id:spec.viewer.server_id},api,document:doc,viewerRequest:spec.request,
                isCurrent:spec.current,isVisible:()=>currentTab===id,isSameOwner:()=>spec.context.owner===openTargetOwner()});
            viewerTabs.set(id,{id,key,widget});sections[id]=section;tabButtons[id]=tab;tabs.append(tab);section.append(toolbar,widget.element);content.append(section);
            showTab(id);tab.focus();
        }
        async function openTreeFile(path,scope){
            const serial=++viewerIntent,owner=openTargetOwner(),navigation=contextKey(),selected=project,ticket=fileRead;
            const owned=()=>openTargetOwner()===owner && contextKey()===navigation && project===selected && !panel.hidden;
            const valid=()=>owned() && serial===viewerIntent && fileRead===ticket && currentTab==='files';
            const builtin=async()=>{if(owned()){await showTab('files',{restoreFile:false});return openFile(path,false,scope);}};
            if(pluginViewers && api.status?.capabilities?.mcp_viewers===true && viewerContext() && !temporaryFile(scope) && !scope.target) {
                const key=fileKey({path,...scope},selected);
                if(!drafts.has(key) && !drafts.has(selected.id+':'+path) && !(dirtyKey()===key && editor && text()!==file.content)){
                    const target={type:'file',path,expected_root:scope.root || selected.path,...selector(scope)};
                    try{if(await pluginViewers.file(target,{valid,builtin}))return true;}
                    catch(error){if(!valid())return false;notify?.('无法查询插件查看器，使用内置方式：'+error.message);}
                }
            }
            return valid() && openFile(path,false,scope);
        }
        let treeScope=null;
        const picked=value=>value?.kind==='selected-folder' || value?.file_scope_kind==='selected-folder';
        const directFile=value=>value?.kind==='direct-file' || value?.file_scope_kind==='direct-file';
        const temporaryFile=value=>picked(value)||directFile(value);
        const folders=()=>root.chatSelectedFolders;
        const projectKey=value=>value?.id || null;
        function fileRequest(path,options,selected,scope){if(directFile(scope)){
            const [route,query='']=path.split('?'),params=new URLSearchParams(query),payload={...options?.body};
            if(route.startsWith('/language/')){if(Object.hasOwn(payload,'path')&&payload.path!==scope.name)throw new Error('精确文件语言来源已变化。');delete payload.path;return folders().directLanguageRequest(fileScope(scope),payload.target&&!route.includes('/target/')?route.replace('/language/','/language/target/'):route,{...options,body:payload});}
            if(route==='/git/blame'||route==='/git/blame/events'){if(payload.path!==scope.name||scope.target)throw new Error('精确文件 Git 来源已变化。');delete payload.path;return folders().directBlameRequest(fileScope(scope),route.slice(4),{...options,body:payload});}
            if(params.has('path')&&params.get('path')!==scope.name || Object.hasOwn(payload,'path')&&payload.path!==scope.name)throw new Error('精确文件身份已变化。');
            if([...params.keys()].some(key=>key!=='path') || Object.hasOwn(payload,'target') || Object.hasOwn(payload,'root_id'))throw new Error('精确文件操作无效。');
            delete payload.path;if(Object.hasOwn(payload,'expected_root')){if(payload.expected_root!==undefined)throw new Error('精确文件不接受目录范围。');delete payload.expected_root;}
            return folders().directFileRequest(fileScope(scope),route,{...options,...(options?.body?{body:payload}:{})});
        }if(!picked(scope))return request(path,options,selected);if(options?.body?.target && path.startsWith('/language/'))return folders().targetRequest(scope,path.includes('/target/')?path:path.replace('/language/','/language/target/'),options);return folders().request(scope,path,options);}
        function updateFileAuthority(){reselect.hidden=!temporaryFile(file);reselect.textContent=directFile(file)?'重新打开原路径':'重新选择原文件夹';openExternal.disabled=!file || temporaryFile(file)&&!folders()?.live(file);}
        async function reselectFile(){
            if(directFile(file)){remember();if(file.target)throw new Error('语言目标授权已失效时，请重新打开原路径并重新跳转；原目标草稿仍保留。');return onReselectDirect?.(file.absolute_path);}
            if(!picked(file))return;
            if(file.target)throw new Error('语言目标授权已失效时，请重新选择原文件夹并重新跳转；原目标草稿仍保留。');
            remember();const original=file,key=dirtyKey(),navigation=contextKey(),owner=openTargetOwner(),draft=drafts.get(key),entry=openFiles.get(key);
            const scope=await folders().pick({initial:original.root});if(!scope)return;folders().retain(scope,'recovery');
            try{
                if(navigation!==contextKey()||owner!==openTargetOwner()||file!==original)return;
                if(scope.root_id!==original.root_id||scope.root!==original.root)throw new Error('所选目录不是原文件夹，草稿已保留，请重新选择。');
                const nextKey=fileKey({path:original.path,...scope});
                if(draft)drafts.set(nextKey,{...draft,...fileScope(scope),path:original.path});
                if(entry){if(entry.editor===editor)clearEditor(false);else destroyFileEditor(entry);openFiles.set(nextKey,{...entry,key:nextKey,file:{...entry.file,...scope},stale:true});fileLanguage?.syncDocuments();}
                if(await openFile(original.path,true,{...scope,reload:true})){
                    if(nextKey!==key){drafts.delete(key);openFiles.delete(key);}folders().release(original,'tab:'+key);persistDrafts();renderFileTabs();
                    await loadTree(original.path.split('/').slice(0,-1).join('/'),0,undefined,scope);
                }
            }finally{folders().release(scope,'recovery');}
        }
        const modernFiles=()=>api.status?.capabilities?.project_file_multiroot===true;
        function fileKey(value,p=project){if(directFile(value))return 'direct-file:'+JSON.stringify([value.absolute_path,value.target || null]);if(picked(value))return 'selected-folder:'+JSON.stringify([value.root_id,value.path,value.target || null]);return p.id+':'+(value.root_id || value.target?JSON.stringify([value.root_id || null,value.path,...(value.target?[value.target]:[])]):value.path);}
        function fileScope(value){if(directFile(value))return {...root.ChatSelectedFolders.scope({...value,kind:'direct-file'}),...(value.target?{target:value.target,target_absolute_path:value.target_absolute_path}:{})};if(picked(value))return {...root.ChatSelectedFolders.scope({...value,kind:'selected-folder'}),...(value?.target?{target:value.target}:{})};return {...(value?.root_id?{root_id:value.root_id,root:value.root,roots_revision:value.roots_revision,primary:value.primary===true,root_label:value.root_label}:{}),...(value?.target?{target:value.target}:{})};}
        function selector(value){if(temporaryFile(value))return {};return value?.root_id?{root_id:value.root_id,expected_roots_revision:value.expected_roots_revision || value.roots_revision,expected_root:value.expectedRoot || value.root}:{};}
        function queryScope(value){const fields=selector(value);return Object.keys(fields).length?'&'+new URLSearchParams(fields).toString():'';}
        function scopedResult(value,scope){if(temporaryFile(scope))return folders().verify(value,scope);if(scope?.root_id && (value.root_id!==scope.root_id || value.root!==scope.root || value.roots_revision!==scope.roots_revision))throw new Error('文件目录范围已变化，请重新打开；草稿已保留。');return scope?.root_id?{...value,...fileScope(scope)}:value;}
        async function resolveFileScope(selected,value={},guard){
            if(temporaryFile(value)){if(!folders()?.live(value))throw new Error('所选文件夹授权已失效，草稿已保留，请重新选择同一文件夹。');return fileScope(value);}
            if(!modernFiles()){if(value.root_id)throw new Error('此服务暂不支持已保存的多目录范围，草稿已保留。');return {};}
            const navigation=contextKey(),owner=openTargetOwner(),result=await request('/roots',guard?.signal?{signal:guard.signal}:undefined,selected);
            if(owner!==openTargetOwner() || navigation!==contextKey() || guard?.isCurrent && !guard.isCurrent())throw new Error('文件工作区已改变。');
            if(result?.host_id!=='local' || result.project_id!==selected.id || !result.roots_revision || !Array.isArray(result.roots) || result.roots.filter(item=>item.primary).length!==1 || !result.roots.some(item=>item.primary && item.path===selected.path))throw new Error('项目目录范围无效，请重新打开。');
            const expected=value.reload?null:value.expected_roots_revision || value.roots_revision,chosen=value.root_id?result.roots.find(item=>item.root_id===value.root_id):result.roots.find(item=>item.primary);
            if(!chosen || expected && expected!==result.roots_revision || value.root && value.root!==chosen.path || value.expectedRoot && value.expectedRoot!==chosen.path)throw new Error('文件目录范围已变化，请重新打开；草稿已保留。');
            return {root_id:chosen.root_id,root:chosen.path,roots_revision:result.roots_revision,primary:chosen.primary===true,root_label:chosen.label};
        }
        function dirtyKey() {return file && (project || temporaryFile(file)) ? fileKey(file) : null;}
        function hasProjectDrafts() {return Boolean(project && [...drafts.keys()].some(key=>key.startsWith(project.id+':')));}
        function branchLocked() {return branchWriting==='switch' && branchProjectId===project?.id;}
        function text() {return editor?.state.sliceDoc() || '';}
        function remember(captureScroll=true,serialize=true) {
            if(!file || !editor)return;
            const value=text(), key=dirtyKey();
            const held=drafts.get(key);if(openFiles.get(key)?.discarded || value===file.content && !file.diskReadFailed && !held?.unresolved)drafts.delete(key);else drafts.set(key,{content:value,savedContent:file.content,revision:file.revision,...(held?.unresolved?{unresolved:true}:{}),...fileScope(file),...(file.root_id || directFile(file)?{path:file.path}:{}),...(file.scopeUnverified?{scopeUnverified:true}:{})});
            save.disabled=!!file.readOnly || saving || hunkLocked() || value===file.content;save.textContent=value===file.content?'已保存':'保存';
            fileName.textContent=(file.displayPath || file.path)+(file.readOnly?'（只读）':'')+(value===file.content?'':' •');
            readOnlyNotice.hidden=!file.readOnly;readOnlyNotice.textContent=file.readOnly?(file.readOnlyReason==='size'?'大文件已以只读模式打开。':'文件已以只读模式打开。'):'';
            const entry=openFiles.get(key);if(entry) {entry.file=file;entry.state=editor.state;if(captureScroll && !panel.hidden && !editorHost.hidden && currentTab==='files'){editor.lineBlockAtHeight(0);entry.scrollSnapshot=editor.scrollSnapshot();}}
            activeFiles.set(projectKey(project),key);renderFileTabs();updateFileAuthority();updateBranchControls();
            if(serialize)persistDrafts();paintMetadata();paintAutosave();syncInlineImages();
        }
        function persistDrafts() {try {root.sessionStorage.setItem('890-local-file-unresolved-writes',JSON.stringify([...fileWriteBlocks]));if(scopedViews)root.sessionStorage.setItem(scopedDraftKey,JSON.stringify({version:1,scopes:[...draftScopes.values()].filter(scope=>scope.drafts.size).map(scope=>({...scope.identity,files:[...scope.drafts]})),handoffs:[...handoffDrafts.values()]}));else root.sessionStorage.setItem(draftKey,JSON.stringify([...drafts]));if(status.textContent==='草稿空间不足，请保存文件后再关闭页面。')status.textContent='';}catch(_){status.textContent='草稿空间不足，请保存文件后再关闭页面。';}}
        function revealActiveFileTab() {
            if(panel.hidden || currentTab!=='files' || fileTabs.hidden || !fileTabs.clientWidth)return;
            const active=fileTabs.querySelector('[aria-selected="true"]')?.parentElement;if(!active)return;
            const strip=fileTabs.getBoundingClientRect(),bounds=active.getBoundingClientRect(),left=strip.left+fileTabs.clientLeft,right=left+fileTabs.clientWidth;
            if(bounds.left<left)fileTabs.scrollLeft+=bounds.left-left;
            else if(bounds.right>right)fileTabs.scrollLeft+=Math.min(bounds.right-right,bounds.left-left);
        }
        let openingStripTab=null;
        function selectStripTab(entry){
            const selection={key:entry.key,promise:openFile(entry.file.path,true,fileScope(entry.file))};
            openingStripTab=selection;
            return selection.promise.finally(()=>{if(openingStripTab===selection)openingStripTab=null;});
        }
        function fullChatTabs() {
            if(panel.hidden || scopedViews && (!boundView || identityKey(boundView.identity)!==identityKey(viewIdentity())))return [];
            const entries=[...openFiles.values()].filter(entry=>entry.projectId===projectKey(project));
            return entries.map(entry=>({id:'file:'+entry.key,title:entry.file.path.split('/').pop(),
                selected:entry.key===dirtyKey(),activate:()=>selectStripTab(entry),close:()=>closeFile(entry.key)}));
        }
        function renderFileTabs() {
            const entries=[...openFiles.values()].filter(entry=>entry.projectId===projectKey(project)),selected=dirtyKey();
            const signature=JSON.stringify(entries.map(entry=>[entry.key,entry.key===selected,drafts.has(entry.key)]));if(signature===fileTabsSignature)return;fileTabsSignature=signature;fileTabs.replaceChildren();
            for(const entry of entries) {
                const path=entry.file.path,dirty=drafts.has(entry.key),row=make('div','pw-file-tab'),tab=act(path.split('/').pop()+(dirty?' •':''),()=>selectStripTab(entry));
                tab.id=entry.tabId;tab.dataset.path=path;tab.dataset.fileKey=entry.key;tab.setAttribute('role','tab');tab.setAttribute('aria-selected',String(entry.key===selected));tab.setAttribute('aria-controls','pw-file-editor');tab.title=(directFile(entry.file)?entry.file.absolute_path:(entry.file.root?entry.file.root+'/':'')+(entry.file.displayPath || path))+(dirty?'（未保存）':'');tab.tabIndex=entry.key===selected?0:-1;
                const remove=act('×',()=>closeFile(entry.key));remove.setAttribute('aria-label','关闭 '+path+(dirty?'（草稿保留）':''));remove.title=dirty?'关闭标签，保留未保存草稿':'关闭标签';row.append(tab,remove);fileTabs.append(row);
                if(entry.key===selected)editorHost.setAttribute('aria-labelledby',entry.tabId);
            }
            fileTabs.hidden=!entries.length;revealActiveFileTab();
        }
        let projectImage=null;
        function clearProjectImage(){
            if(!projectImage)return;
            projectImage.controller.abort();projectImage.viewer.dispose();projectImage.card.remove();projectImage=null;
        }
        function showProjectImage(path,mime,selected,scope,key,location){
            const prior=openFiles.get(key),owner=openTargetOwner(),navigation=contextKey(),stamp=epoch;
            contentView?.open('file',openFiles.size===0,Boolean(prior)||location.restoring===true);
            leaveFileEditor();
            clearEditor(false);
            const controller=new root.AbortController();
            const current=()=>!controller.signal.aborted && owner===openTargetOwner() && stamp===epoch && navigation===contextKey() && getProject()?.id===selected.id && getProject()?.path===selected.path;
            const viewer=root.ChatArtifactViewer.create({document:doc,notify,loadBlob:async()=>{
                if(!current())throw new Error('文件工作区已改变。');
                const query=scope.root_id?queryScope(scope):'&expected_root='+encodeURIComponent(selected.path);
                const response=await fileRequest('/download?path='+encodeURIComponent(path)+query,{raw:true,signal:controller.signal},selected,scope);
                try{verifyDownloadScope(response,scope);}catch(error){await response.body?.cancel();throw error;}
                const blob=await response.blob();
                if(!current())throw new Error('文件工作区已改变。');
                return blob.slice(0,blob.size,mime);
            }});
            file={...scope,path,imageMime:mime,readOnly:true};
            const entry={key,projectId:selected.id,tabId:prior?.tabId || 'pw-file-tab-'+(++fileTabSequence),file};
            openFiles.set(key,entry);activeFiles.set(selected.id,key);
            const card=viewer.renderSingle(selected.id,{id:key,path,name:path.split('/').pop(),mime_type:mime});
            card.classList.add('pw-project-image');editorHost.append(card);projectImage={controller,viewer,card};
            fileName.textContent=path;status.textContent='';save.hidden=true;
            updateFileAuthority();renderFileTabs();revealActiveFileTab();
            if(location.focus!==false)card.querySelector('button')?.focus();
            if(location.recordRecent!==false && location.focus!==false && !location.afterBranchSwitch)
                rememberRecentFile(file,{owner,threadId:getConversation()?.id || null,hostId:'local'},selected.path);
            return true;
        }
        const mountedEditors=new Set();
        function destroyFileEditor(entry){
            if(!entry)return;mountedEditors.delete(entry);entry.editor?.destroy();entry.editor=null;entry.editorHost?.remove();entry.editorHost=null;entry.languageIdentity=null;
        }
        function leaveFileEditor(){
            clearProjectImage();
            selectionEdit?.suspend();goToLine?.suspend();fileLanguage?.suspend();const previous=[...mountedEditors].find(entry=>entry.editor===editor);
            if(previous&&root.ChatFileLanguage?.retainLanguageDocument(fileLanguageEntryContext(previous))){previous.editorHost.hidden=true;previous.editorHost.inert=true;}
            else if(previous)destroyFileEditor(previous);else editor?.destroy();
            editor=null;fileLanguage?.syncDocuments();
        }
        function clearEditor(all=true) {clearProjectImage();sourceViewer?.clear();selectionEdit?.suspend();clearInlineImages();metadataCard?.update(null);richOperation++;markdownPreviewKey=null;activateHtmlPreview(null);clearMarkdownPreview();richSubscription?.();richSubscription=null;richContextKey=null;markdownHost.hidden=true;editorHost.hidden=false;fileRenderLocation={};fileLanguage?.suspend();if(all){fileLanguage?.detach();for(const entry of [...mountedEditors])destroyFileEditor(entry);}else {const entry=[...mountedEditors].find(entry=>entry.editor===editor);if(entry)destroyFileEditor(entry);}editor=null;file=null;fileLanguage?.syncDocuments();fileName.textContent='选择文件';readOnlyNotice.hidden=true;readOnlyNotice.textContent='';save.disabled=true;openExternal.disabled=true;richModeButton.hidden=true;richPreviewButton.hidden=true;compareFile.hidden=discardFile.hidden=queryFileOutcome.hidden=true;}
        function cachedFile(key) {
            const own=openFiles.get(key);if(own && !own.stale)return own;
            if(scopedViews && boundView)for(const view of views.values()){const entry=view.files.get(key);if(entry && !entry.stale && draftScopeKey(view.identity)===draftScopeKey(boundView.identity))return entry;}
            return own;
        }
        async function closeFile(key) {
            if(branchLocked())return;
            const entry=openFiles.get(key);if(!entry || entry.projectId!==projectKey(project))return;
            const files=openFiles,owner=openTargetOwner(),navigation=contextKey(),stamp=epoch;
            if(!entry.discarded)await prepareEntry(entry);
            if(files!==openFiles||files.get(key)!==entry||owner!==openTargetOwner()||navigation!==contextKey()||stamp!==epoch)return;
            const selected=dirtyKey()===key;remember();entry.autosave?.flushDraft();entry.autosave?.invalidate();const entries=[...openFiles.values()].filter(item=>item.projectId===projectKey(project)),index=entries.indexOf(entry);openFiles.delete(key);if(!selected)destroyFileEditor(entry);discardHtmlPreview(key);if(temporaryFile(entry.file))folders()?.release(entry.file,'tab:'+key);
            if(!entry.discarded && closedTabs)rememberClosedFile(entry.file,key,index);
            if(selected) {fileRead++;clearEditor(false);const next=entries[index+1] || entries[index-1];activeFiles.delete(projectKey(project));if(next)await openFile(next.file.path,true,{...fileScope(next.file),recordRecent:false});}
            fileLanguage?.syncDocuments();renderFileTabs();if(drafts.has(key))status.textContent='标签已关闭，未保存草稿已保留；重新打开文件可继续编辑。';
        }
        function rememberClosedFile(file,key,index) {
            const files=openFiles,owner=openTargetOwner(),navigation=contextKey(),identity=identityKey(viewIdentity()),path=file.path,location=fileScope(file);
            const current=()=>openFiles===files && owner===openTargetOwner() && navigation===contextKey() && identity===identityKey(viewIdentity()) && !branchLocked() && (!temporaryFile(location)||folders()?.live(location)) && !doc.querySelector('dialog.chat-remote-files[open]');
            closedTabs.remember({current,async restore(){
                if(!current() || !await open({...location,path,isCurrent:current,recordRecent:false}) || !current())return false;
                const restored=files.get(key);if(!restored)return false;
                const rows=[...files].filter(([id])=>id!==key);rows.splice(Math.min(index,rows.length),0,[key,restored]);
                files.clear();for(const [id,row] of rows)files.set(id,row);
                renderFileTabs();viewChanged();return true;
            }});
        }
        function showTab(name,{focus=true,restoring=false,restoreFile=true,launchTerminal=false,terminalId:preferredTerminalId,terminalRegistryId:preferredRegistry,generation}={}) {
            if(name!=='files')contentView?.open(viewerTabs.has(name)?'file':name,openFiles.size===0,restoring);
            if(name==='terminal' && !bottom.hidden)setBottom(false);
            if(name!=='terminal' && bottom.hidden)cancelTerminalActivation();
            if(name!==currentTab){remember();revertConfirmation.close();}
            if(name!=='files'){sourceViewer?.clear();selectionEdit?.suspend();goToLine?.suspend();clearInlineImages();activateHtmlPreview(null);invalidateFileActions();fileLanguage?.suspend();clearMarkdownPreview();}
            if(name!=='files')clearProjectImage();
            if(name!=='git'){closeGitMenu();closeGitPanel(false);}
            if(name!==currentTab)status.textContent='';
            currentTab=name;
            for(const [id,node] of Object.entries(sections)) {node.hidden=id!==name && !(id==='terminal' && !bottom.hidden);tabButtons[id].setAttribute('aria-selected',String(id===name));}
            for(const row of viewerTabs.values())row.widget.sync();
            if(name==='terminal' && getTerminalHost() && !guestTerminal()){
                terminalHost.textContent='请先在所选 WSL 项目中发起聊天，再打开终端。';createTerminal.disabled=true;return;
            }
            if(!project && name!=='files' && !(name==='terminal' && guestTerminal())){status.textContent='当前聊天未关联项目。';return;}
            if(name==='git')return loadGit();
            if(name==='terminal')return openTerminalView(preferredTerminalId,{focus,expectedRegistry:preferredRegistry,generation,launch:launchTerminal});
            if(name==='files' && !file && restoreFile) {const entry=openFiles.get(activeFiles.get(projectKey(project)));if(entry)return openFile(entry.file.path,true,{...fileScope(entry.file),focus});}
            if(name==='files' && file?.imageMime && restoreFile && !projectImage)return openFile(file.path,true,{...fileScope(file),focus,restoring:true});
            editor?.requestMeasure();if(name==='files' && editor){if(!openFiles.get(dirtyKey())?.sourcePreview)fileLanguage?.attach(editor);revealActiveFileTab();paintRichFile();}
        }
        for(const [id,label] of [['files','文件'],['git','更改'],['terminal','终端'],['preview','预览']]) {
            const tab=act(label,()=>showTab(id));tab.setAttribute('role','tab');tab.id='pw-tab-'+id;
            const section=make('section','pw-section pw-'+id);section.hidden=id!=='files';section.setAttribute('role','tabpanel');section.setAttribute('aria-labelledby',tab.id);
            section.id='pw-section-'+id;tab.setAttribute('aria-controls',section.id);tab.setAttribute('aria-selected',String(id==='files'));
            sections[id]=section;tabButtons[id]=tab;tabs.append(tab);content.append(section);
        }
        tabs.addEventListener('keydown',event=>{
            const items=Object.values(tabButtons).filter(item=>!item.disabled), index=items.indexOf(doc.activeElement);
            if(index<0 || !['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
            event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowLeft'?-1:1)+items.length)%items.length;
            items[next].focus();items[next].click();
        });
        const fileTools=make('div','pw-toolbar'), location=make('span','pw-location'), tree=make('div','pw-tree');tree.setAttribute('aria-label','项目文件');
        function focusTreeItem(item,focus=true){
            const previous=tree.querySelector('[role="treeitem"][tabindex="0"]');
            if(previous && previous!==item)previous.tabIndex=-1;
            item.tabIndex=0;
            if(focus)item.focus();
        }
        tree.addEventListener('focusin',event=>{
            const item=event.target.closest?.('[role="treeitem"]');
            if(item)focusTreeItem(item,false);
        });
        tree.addEventListener('keydown',event=>{
            const item=event.target.closest?.('[role="treeitem"]');
            if(!item || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)return;
            const items=Array.from(tree.querySelectorAll('[role="treeitem"]'));
            const index=items.indexOf(item),branch=item.getAttribute('aria-expanded');
            let next;
            switch(event.key){
                case 'ArrowDown':next=items[index+1];break;
                case 'ArrowUp':next=items[index-1];break;
                case 'Home':next=items[0];break;
                case 'End':next=items.at(-1);break;
                case 'ArrowRight':
                    if(branch==='false')item.querySelector('.pw-tree-toggle').click();
                    else if(branch==='true')next=item.querySelector('[role="group"] [role="treeitem"]');
                    break;
                case 'ArrowLeft':
                    if(branch==='true')item.querySelector('.pw-tree-toggle').click();
                    else next=item.parentElement.closest('[role="treeitem"]');
                    break;
                case 'Enter':case ' ':
                    if(event.target!==item)return;
                    item.querySelector('.pw-file').click();break;
                default:return;
            }
            event.preventDefault();event.stopPropagation();
            if(next)focusTreeItem(next);
        });
        const up=act('上一级',()=>loadTree(treePath.split('/').slice(0,-1).join('/'))), reloadTree=act('刷新',()=>loadTree(treePath,0,undefined,treeScope?.root_id?{...treeScope,reload:true}:undefined));
        fileTools.append(up,location,reloadTree);const explorer=make('div','pw-explorer');explorer.append(fileTools,tree);
        const editorBox=make('div','pw-editor-box'), editorTools=make('div','pw-toolbar'), fileName=make('span','pw-location','选择文件'), editorHost=make('div','pw-editor');
        const readOnlyNotice=make('p','pw-hint pw-file-readonly');readOnlyNotice.hidden=true;readOnlyNotice.setAttribute('role','status');readOnlyNotice.style.cssText='flex-shrink:0;margin:12px 16px 0;padding:8px 12px;border:1px solid var(--chat-line);border-radius:8px;font-size:14px;line-height:20px;color:var(--chat-muted)';
        const fileTabs=make('div','pw-file-tabs');fileTabs.setAttribute('role','tablist');fileTabs.setAttribute('aria-label','已打开文件');fileTabs.hidden=true;
        editorHost.id='pw-file-editor';editorHost.setAttribute('role','tabpanel');
        fileTabs.addEventListener('keydown',event=>{
            const items=[...fileTabs.querySelectorAll('[role="tab"]')],index=items.indexOf(doc.activeElement);if(index<0 || !['ArrowLeft','ArrowRight','Home','End','Delete'].includes(event.key))return;
            event.preventDefault();event.stopPropagation();
            if(event.key==='Delete') {const entry=[...openFiles.values()].find(item=>item.tabId===items[index].id);if(entry)closeFile(entry.key).then(()=>fileTabs.querySelector('[aria-selected="true"]')?.focus()).catch(report);return;}
            const next=event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowLeft'?-1:1)+items.length)%items.length,entry=openFiles.get(items[next].dataset.fileKey);
            if(entry)selectStripTab(entry).then(selected=>{if(selected&&dirtyKey()===entry.key)[...fileTabs.querySelectorAll('[role="tab"]')].find(item=>item.dataset.fileKey===entry.key)?.focus();}).catch(report);
        });
        const fileTabAction=root.ChatActionPalette?.bindFileTabs?.({panel:sections.files,tabs:fileTabs,
            entries:()=>[...openFiles.values()].filter(entry=>entry.projectId===projectKey(project)),active:()=>openingStripTab?.key||dirtyKey(),
            awaitSelection:async()=>{const selection=openingStripTab;return !selection||await selection.promise&&!openingStripTab&&dirtyKey()===selection.key;},
            available:()=>!panel.hidden&&currentTab==='files'&&!branchLocked()&&!doc.querySelector('dialog.chat-remote-files[open]'),
            scope:()=>{const files=openFiles,stamp=epoch,id=contextKey();return ()=>files===openFiles&&stamp===epoch&&id===contextKey();},
            close:entry=>closeFile(entry.key),activate:async(entry,valid)=>{
                if(dirtyKey()!==entry.key)await openFile(entry.file.path,true,{...fileScope(entry.file),recordRecent:false,isCurrent:valid});
                if(valid()&&dirtyKey()===entry.key)fileTabs.querySelector('[aria-selected="true"]')?.focus();
            },notify:report});
        const save=act('保存',saveFile), reload=act('重新读取',()=>file&&openFile(file.path,true,{...fileScope(file),reload:true}));save.disabled=true;
        const queryFileOutcome=act('查询保存结果',queryFileWrite);queryFileOutcome.hidden=true;
        const compareFile=act('核对磁盘内容',()=>file&&showConflict(file,project,epoch,true));compareFile.hidden=true;const discardFile=act('放弃草稿并关闭',discardCurrentFile);discardFile.hidden=true;
        const richModeButton=act('查看源码',()=>file&&setRichFile(file,fileActionContext(file),!richEnabled())),richPreviewButton=act('预览',toggleMarkdownPreview);richModeButton.hidden=true;richPreviewButton.hidden=true;
        const reselect=act('重新选择原文件夹',reselectFile);reselect.hidden=true;
        const openExternal=act('在默认应用中打开',()=>file&&openDefault(file.path));openExternal.disabled=true;
        const markdownHost=make('div','pw-editor chat-markdown pw-file-rich');markdownHost.hidden=true;markdownHost.tabIndex=0;markdownHost.setAttribute('role','document');markdownHost.setAttribute('aria-label','Markdown 富预览');markdownHost.style.padding='16px';markdownHost.style.overflow='auto';let fileRenderLocation={},richSubscription=null,richContextKey=null;
        const metadataCard=root.ChatFileFrontmatter?.createCard(doc);
        const sourceHost=make('section','pw-source-preview');sourceHost.hidden=true;sourceHost.setAttribute('aria-label','文件源码预览');
        const sourceViewer=root.ChatFileSourceViewer?.create({document:doc,host:sourceHost,notify:report,edit:()=>{
            const entry=openFiles.get(dirtyKey());if(!entry)return;
            entry.sourcePreview=false;paintRichFile();fileLanguage?.attach(editor);editor?.focus();
        }});
        const htmlHost=make('div','pw-file-html');htmlHost.hidden=true;htmlHost.id='pw-file-html';htmlHost.setAttribute('role','tabpanel');const htmlPreviews=new Map();let activeHtmlPreview=null;
        editorTools.append(fileName,reselect,openExternal,richModeButton,richPreviewButton,reload,save,queryFileOutcome,compareFile,discardFile);editorBox.append(fileTabs,editorTools,readOnlyNotice,...(metadataCard?[metadataCard.element]:[]),editorHost,markdownHost,htmlHost,sourceHost);sections.files.append(explorer,editorBox);
        function fileLanguageEntryContext(entry){
            const source=entry?.file,view=entry?.editor,identity=entry?.languageIdentity,owner=openTargetOwner();
            const documentOpen=Boolean(owner&&source&&view&&identity&&identity.owner===owner&&identity.files===openFiles&&openFiles.get(entry.key)===entry&&identity.navigation===contextKey()&&identity.epoch===epoch&&!entry.stale&&!branchLocked()&&!source.scopeExpired&&!source.scopeUnverified&&source.scope_current!==false&&(!scopedViews||identityKey(boundView?.identity)===identityKey(viewIdentity()))&&(!temporaryFile(source)||folders()?.live(source)));
            if(!documentOpen||entry.sourcePreview)return {active:false,documentOpen:false,owner};
            const cursor=view.state.selection.main.head,line=view.state.doc.lineAt(cursor),active=view===editor&&!panel.hidden&&currentTab==='files';
            return {active,documentOpen,owner,scope:JSON.stringify([owner,identity.project?.id||null,identity.project?.path||null,identity.navigation,source.root_id||null,source.roots_revision||null,source.scope_id||null,source.scope_epoch||null]),project:identity.project,...fileScope(source),path:source.path,displayPath:source.displayPath,target:source.target,contents:view.state.sliceDoc(),savedContent:source.content,revision:source.revision,
                blameAvailable:!source.target,position:{line:line.number-1,character:cursor-line.from},editable:!source.target&&!source.readOnly&&!saving&&!hunkLocked()};
        }
        function fileLanguageContext() {return fileLanguageEntryContext(openFiles.get(dirtyKey()));}
        function fileLanguageContexts(){return [...mountedEditors].map(fileLanguageEntryContext).filter(context=>context.documentOpen);}
        function fileLanguageContextCurrent(context){return fileLanguageContexts().some(current=>root.ChatFileLanguage.documentKey(current)===root.ChatFileLanguage.documentKey(context));}
        function selectionEditContext() {
            if(panel.hidden || currentTab!=='files' || editorHost.hidden || !editor)return null;
            const entry=openFiles.get(dirtyKey()),record=entry?.autosaveRecord,source=entry?.file,selection=getGenerationContext();
            if(!source || source.target || source.scopeExpired || source.scopeUnverified || source.scope_current===false || source.diskReadFailed || entry.stale || temporaryFile(source)&&!folders()?.live(source))return null;
            const identity=entry.languageIdentity;
            const canQuote=Boolean(onFileQuote && canAddReference() && !branchLocked() && entry.editor===editor && identity &&
                identity.navigation===contextKey() && identity.owner===openTargetOwner() && identity.epoch===epoch && identity.files===openFiles &&
                identity.project?.id && identity.project.id===getProject()?.id && identity.project.path===getProject()?.path);
            const canEdit=Boolean(api.status?.capabilities?.editor_selection_edit===true && !editor.state.readOnly && !source.readOnly && record?.current() && !record.diskChanged &&
                !hunkLocked() && !branchLocked() && !gitWriting && !fileWriteBlocks.has(record.writeKey) && !['stale','unknown','conflict','error'].includes(entry.autosave.state().phase) && selection?.provider && selection.model);
            if(!canQuote && !canEdit)return null;
            const path=source.absolute_path || (source.root || project?.path || '').replace(/[\\/]$/,'')+'/'+source.path;
            return {view:editor,record,compartment:entry.selectionEditCompartment,path,provider:selection?.provider,model:selection?.model,canQuote,canEdit,conversationId:getConversation()?.id || ''};
        }
        const selectionEdit=root.ChatFileSelectionEdit?.mount({host:editorHost,getContext:selectionEditContext,onQuote:onFileQuote,notify,
            generate:(body,signal)=>api.call('/editor/selection-edit',{method:'POST',body,signal,refreshToken:false})});
        const goToLine=root.ChatFileGoToLine?.mount({host:editorHost,getView:()=>!panel.hidden && currentTab==='files' && !editorHost.hidden ? editor : null});
        fileLanguage=root.ChatFileLanguage?.mount({host:editorHost,getContext:fileLanguageContext,getDocumentContexts:fileLanguageContexts,document:doc,notify,onActionsChange,
            request:async(path,body,context,options={})=>{if(!fileLanguageContextCurrent(context))throw new Error('文件工作区已改变。');const result=await fileRequest(path,{...options,method:'POST',body:{...body,...(body.target?{}:selector(context))}},context.project,context);return options.raw?result:scopedResult(result,context);},
            openLocation:async(target,context)=>{
                if(fileLanguageContext().scope!==context.scope)return false;
                await openFile(target.path,true,{...fileScope(target),line:target.range.start.line+1,column:target.range.start.character+1,externalTarget:target.target});
                return fileLanguageContext().scope===context.scope && file?.path===target.path;}});
        function closeFileMenu(restoreFocus=false) {
            const origin=menuOrigin,focus=fileMenu?.restoreFocus || origin;fileMenu?.cleanup?.();fileMenu?.remove();fileMenu=null;menuOrigin=null;
            origin?.setAttribute('aria-expanded','false');
            if(restoreFocus && focus?.isConnected && !panel.hidden)focus.focus();
        }
        function invalidateFileActions() {menuOperation++;closeFileMenu();for(const controller of fileTransfers)controller.abort();for(const read of fileTargetReads.values())read.controller.abort();fileTargetReads.clear();}
        function invalidateOpenTargetMenus() {closeFileMenu();for(const read of fileTargetReads.values())read.controller.abort();fileTargetReads.clear();}
        function nativeFileMenu(origin,point,rich=false) {
            try {
                const host=root.top || root.parent || root,bridge=host.WorkbenchDesktop;
                if(host.location.origin!==root.location.origin || bridge?.kind!=='electron' || bridge.version!==1 || (rich && bridge.richFileMenu!==true) || typeof bridge.showFileMenu!=='function' || typeof bridge.cancelFileMenu!=='function' || typeof root.crypto?.randomUUID!=='function')return null;
                const rect=origin.getBoundingClientRect();let x=point?.x ?? rect.left,y=point?.y ?? rect.bottom,win=root;
                while(win!==host){const frame=win.frameElement,bounds=frame.getBoundingClientRect(),sx=bounds.width/frame.offsetWidth,sy=bounds.height/frame.offsetHeight;x=bounds.left+(frame.clientLeft+x)*sx;y=bounds.top+(frame.clientTop+y)*sy;win=win.parent;}
                return Number.isFinite(x)&&Number.isFinite(y)?{bridge,x,y}:null;
            }catch(_){return null;}
        }
        function openTargetIcon(node,id,data) {
            if(root.ChatOpenTargets){const image=root.ChatOpenTargets.image(doc,{id,icon_data:data},'pw-open-icon');if(image)node.prepend(image);return;}
            const icons={vscode:'vscode.png',vscodeInsiders:'vscode-insiders.png',visualStudio:'vscode.png',cursor:'cursor.png',sublimeText:'sublime-text.png',zed:'zed.png',antigravity:'antigravity.png',githubDesktop:'vscode.png',systemDefault:'file-explorer.png',fileManager:'file-explorer.png',terminal:'microsoft-terminal.png',gitBash:'vscode.png',cmder:'cmder.png',wsl:'terminal.png',androidStudio:'android-studio.png',intellij:'intellij.png',rider:'rider.png',pycharm:'pycharm.png',webstorm:'webstorm.svg',phpstorm:'phpstorm.png'};
            const fallback=(Object.hasOwn(icons,id)?icons[id]:null) || (/^custom:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)?'vscode.png':null);if(!fallback)return;
            const image=make('img','pw-open-icon');image.src='/static/images/open-targets/'+fallback;image.alt='';image.setAttribute('aria-hidden','true');image.draggable=false;node.prepend(image);
        }
        function activateHtmlPreview(record) {
            activeHtmlPreview=record;for(const item of htmlPreviews.values()){item.container.hidden=item!==record;onSetPreviewHtmlActive?.(item.container,item===record);}
            htmlHost.hidden=!record;if(record){editorHost.hidden=true;markdownHost.hidden=true;}else editorHost.hidden=false;
            const tab=fileTabs.querySelector('[aria-selected="true"]');if(tab){tab.setAttribute('aria-controls',record?'pw-file-html':'pw-file-editor');if(record)htmlHost.setAttribute('aria-labelledby',tab.id);}
        }
        function discardHtmlPreview(key) {const record=htmlPreviews.get(key);if(!record)return;htmlPreviews.delete(key);if(activeHtmlPreview===record)activateHtmlPreview(null);onClosePreviewHtml?.(record.container);record.container.remove();}
        function clearHtmlPreviews() {for(const key of [...htmlPreviews.keys()])discardHtmlPreview(key);}
        function richEligible(value,location={}) {return Boolean(richView && root.ChatFileRichView?.eligible(value,location));}
        function richEnabled(value=file,location=fileRenderLocation) {return richEligible(value,location) && richView.enabled(getRichContext());}
        function editableMarkdown(value=file) {return Boolean(value && /\.(md|markdown)$/i.test(value.path) && root.ChatFileMarkdownEditor && root.WorkspaceLibraries?.markdown);}
        let richOperation=0,markdownPreviewKey=null;
        async function prepareRichSource() {
            if(!file || !editor || panel.hidden || currentTab!=='files')return null;
            remember(false);
            const owner=openTargetOwner(),navigation=contextKey(),stamp=epoch,key=dirtyKey(),files=openFiles,entry=files.get(key),view=editor,content=text(),scope=JSON.stringify(fileScope(file)),readTarget=fileReadTarget;
            const sourceCurrent=()=>!panel.hidden && currentTab==='files' && owner===openTargetOwner() && navigation===contextKey() && stamp===epoch && files===openFiles && files.get(key)===entry && key===dirtyKey() && editor===view && text()===content && JSON.stringify(fileScope(file))===scope;
            const current=()=>sourceCurrent() && fileReadTarget===readTarget;
            await prepareEntry(entry);
            if(!current())return null;
            const accepted=file;
            if(!current() || content!==file.content || file.scope_current===false || file.scopeExpired || file.scopeUnverified)return null;
            const revision=file.revision;
            return {context:file.target?null:markdownContext(),isCurrent:()=>current() && file===accepted && file.revision===revision,sourceCurrent:()=>sourceCurrent() && file===accepted && file.revision===revision};
        }
        async function toggleMarkdownPreview() {
            if(!editableMarkdown() || file.target)return false;
            if(markdownPreviewKey===dirtyKey()){richOperation++;markdownPreviewKey=null;paintRichFile();editor?.focus();return true;}
            const ticket=++richOperation,prepared=await prepareRichSource();
            if(!prepared || ticket!==richOperation || !prepared.isCurrent())return false;
            markdownPreviewKey=dirtyKey();paintRichFile();markdownHost.focus();return true;
        }
        async function prepareWebsiteLinks(){
            if(!pluginViewers || !viewerContext() || temporaryFile(file) || file?.target)return null;
            try{
                const route=await pluginViewers.links();
                return route && ((href,builtin,valid)=>route(href,()=>openBuiltinWebsite(href,builtin),valid));
            }
            catch(error){notify?.('无法读取插件查看器，使用内置浏览器：'+error.message);return null;}
        }
        function openBuiltinWebsite(href,builtin){
            if(root.parent?.WorkbenchDesktop && root.localAgentBrowser?.revisit && getConversation()?.id)
                return root.localAgentBrowser.revisit(href).catch(report);
            return builtin();
        }
        async function openRichMarkdownLink(reference) {
            if(/^https?:/i.test(reference)){
                const url=new URL(reference);if(url.username || url.password)return;
                const builtin=()=>root.open(url.href,'_blank','noopener,noreferrer');
                if(api.status?.capabilities?.mcp_viewers!==true)return builtin();
                const source=file,owner=openTargetOwner(),navigation=contextKey();
                const valid=()=>file===source && owner===openTargetOwner() && navigation===contextKey() && !panel.hidden;
                const route=await prepareWebsiteLinks();
                if(valid() && !route?.(url.href,builtin,valid))builtin();
                return;
            }
            if(/^(?:mailto|xmpp):/i.test(reference))throw new Error('此链接协议暂不支持。');
            if(file?.target)throw new Error('此语言目标暂不支持文件链接；请从原文件入口打开。');
            const ticket=++richOperation,prepared=await prepareRichSource();
            if(!prepared || ticket!==richOperation || !prepared.isCurrent())return false;
            const current=()=>ticket===richOperation && prepared.isCurrent();
            return openMarkdownLink(reference,{context:prepared.context,signal:new root.AbortController().signal,isCurrent:current,sourceCurrent:()=>ticket===richOperation && prepared.sourceCurrent()});
        }

        let markdownSignature=null;
        const markdownRenderer=root.ChatFileMarkdownViewer?.create({container:markdownHost,prepareWebsiteLinks,
            isCurrent:context=>!panel.hidden && currentTab==='files' && file && context.owner===openTargetOwner() && context.navigation===contextKey() && context.epoch===epoch && context.read===fileRead && context.key===dirtyKey() && context.source_revision===file.revision && richEnabled(),
            canOpenLink:()=>api.status?.capabilities?.markdown_file_links===true && typeof folders()?.markdownLink==='function',
            onLink:openMarkdownLink,
            canLinkActions:()=>api.status?.capabilities?.markdown_file_link_actions===true && typeof folders()?.markdownFileRequest==='function',
            onLinkInfo:(reference,options)=>markdownFileRequest('info',reference,options),onLinkAction:runMarkdownFileAction,onLinkMenu:showMarkdownFileMenu,
            readImage:(reference,{context,signal})=>api.call('/file-markdown/image',{method:'POST',signal,body:{conversation_id:context.conversation_id,source:context.source,reference,revision:context.source_revision}})});
        async function openMarkdownLink(reference,{context,signal,isCurrent,sourceCurrent}){
            if(!isCurrent())return false;
            const selected=getProject(),scope={owner:context.owner,navigation:context.navigation,projectId:selected?.id || null,root:selected?.path || null,conversationId:context.conversation_id || null};
            const current=()=>!panel.hidden && scope.owner===openTargetOwner() && scope.navigation===contextKey() && scope.projectId===(getProject()?.id || null) && scope.root===(getProject()?.path || null) && scope.conversationId===(getConversation()?.id || null);
            const manager=folders(),result=await manager.markdownLink({conversation_id:context.conversation_id,source:context.source,reference,revision:context.source_revision,browser_preview:htmlPreviewAvailable('link.html')},{signal,isCurrent});
            if(result.state!=='preview'){
                if(!isCurrent()||!current())return result;
                if(result.state==='failed')throw new Error(result.message || '外部程序已启动，但未能完成打开；请先核对程序状态。');
                notify?.(result.scope_current?'已请求打开文件。':'已请求打开文件；原文件范围已变化。');return result;
            }
            const selection=result.selection,handoff='markdown-link:'+root.crypto.randomUUID(),temporary=temporaryFile(selection);
            if(temporary)manager.retain(selection,handoff);
            try{
                if(!isCurrent()||!current())return false;
                if(selection.kind==='project')Object.assign(scope,{multiRoot:true,roots_revision:selection.roots_revision,roots:[{root_id:selection.root_id,path:selection.root}]});
                // Opening the destination legitimately clears the source renderer.
                // Keep owner/chat navigation guards, not its retired render signal.
                const opened=await openDirectSelection({scope,selection,isCurrent:current,sourceCurrent,richPreview:false});
                if(!opened.opened||!current())return false;
                return previewHtml(getProject(),directFile(selection)?selection.name:selection.path,{...fileScope(selection),keepWorkspace:true});
            }finally{if(temporary)manager.release(selection,handoff);}
        }
        function markdownFileRequest(operation,reference,options,extra={}) {
            const {context,signal,isCurrent}=options;
            return folders().markdownFileRequest(operation,{conversation_id:context.conversation_id,source:context.source,reference,revision:context.source_revision,...extra},{signal,isCurrent});
        }
        async function runMarkdownFileAction(reference,options) {
            const {isCurrent,signal,action,target}=options;if(!isCurrent())return false;
            const cached=options.info,info=cached || await options.getInfo();if(!isCurrent())return false;
            const capability={download:'download','external-primary':'external_primary','open-with':'open_with',reveal:'reveal','copy-path':'copy_path','copy-contents':'copy_contents'}[action];
            if(action==='download' && !info.capabilities.download)return openMarkdownLink(reference,options);
            if(!capability || !info.capabilities[capability])return false;
            if(action==='download')return saveDiskCopy({name:info.name},{isCurrent,signal,forceDownload:!cached,download:requestSignal=>markdownFileRequest('download',reference,{...options,signal:requestSignal},{target_stamp:info.target_stamp})});
            let selected={};if(action==='open-with'){
                const actual=info.targets.find(item=>item.id===target?.id);if(!actual)throw new Error('打开方式已经变化，请重新打开菜单。');
                selected=root.ChatOpenTargets?.selection(actual);if(!selected)throw new Error('打开方式组件不可用。');
            }
            const result=await markdownFileRequest('action',reference,options,{action,target_stamp:info.target_stamp,...selected});
            if(!isCurrent())return result;
            if(action==='copy-path' || action==='copy-contents'){
                if(!root.navigator.clipboard?.writeText)throw new Error('当前浏览器不支持写入剪贴板。');
                await root.navigator.clipboard.writeText(result.text);
                if(isCurrent())status.textContent=action==='copy-path'?'已复制文件路径。':'已复制文件内容。';return result;
            }
            if(result.state==='failed')throw new Error(result.message || '外部程序已启动，但未能完成操作；请先检查程序状态。');
            status.textContent=(result.message || '已请求打开文件。')+(result.scope_current?'':'原文件范围随后已变化。');return result;
        }
        async function showMarkdownFileMenu(reference,options) {
            closeFileMenu();if(!options.isCurrent())return;
            const {origin,point,signal}=options,menu=make('div','pw-file-menu'),controller=new root.AbortController(),ticket=++fileMenuSequence;
            fileMenu=menu;menuOrigin=origin;menu.setAttribute('role','menu');menu.setAttribute('aria-label','文件引用操作');menu.tabIndex=-1;origin.setAttribute('aria-haspopup','menu');origin.setAttribute('aria-expanded','true');
            const alive=()=>fileMenu===menu && ticket===fileMenuSequence && options.isCurrent(),abort=()=>{if(fileMenu===menu)closeFileMenu();};
            let nativeRequest=null,submenu=null,trigger=null,hoverTimer=null;
            const bridgeMenu=nativeFileMenu(origin,point,true),native=bridgeMenu?.bridge.markdownFileMenu===true?bridgeMenu:null;
            menu.cleanup=()=>{controller.abort();signal.removeEventListener('abort',abort);root.clearTimeout(hoverTimer);if(nativeRequest){try{native.bridge.cancelFileMenu(nativeRequest);}catch(_){}nativeRequest=null;}};
            signal.addEventListener('abort',abort,{once:true});if(signal.aborted){abort();return;}
            const items=[],nativeItems=[],nativeActions=new Map();
            function position(){if(native)return;const rect=origin.getBoundingClientRect(),body=doc.body.getBoundingClientRect(),scale=body.width/(doc.body.offsetWidth || body.width) || 1,bounds=menu.getBoundingClientRect();menu.style.left=(Math.max(6,Math.min(point?.x ?? rect.right,root.innerWidth-bounds.width-6))-body.left)/scale+'px';menu.style.top=(Math.max(6,Math.min(point?.y ?? rect.bottom,root.innerHeight-bounds.height-6))-body.top)/scale+'px';}
            function choose(action,target,info){if(!alive())return;closeFileMenu(true);return options.run(action,target,info);}
            function item(id,label,action,target,info){const node=make('button','pw-action',label);node.type='button';node.tabIndex=-1;node.setAttribute('role','menuitem');node.onclick=()=>choose(action,target,info);menu.append(node);items.push(node);nativeItems.push({id,label,enabled:true});nativeActions.set(id,node.onclick);return node;}
            function closeSubmenu(focus=false){root.clearTimeout(hoverTimer);submenu?.remove();submenu=null;trigger?.setAttribute('aria-expanded','false');if(focus)trigger?.focus();}
            function keyNavigation(event,choices){let next;const index=choices.indexOf(doc.activeElement);if(event.key==='Home')next=0;else if(event.key==='End')next=choices.length-1;else if(event.key==='ArrowDown')next=(index+1)%choices.length;else if(event.key==='ArrowUp')next=(index-1+choices.length)%choices.length;if(next!==undefined){event.preventDefault();choices[next]?.focus();}}
            menu.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeFileMenu(true);return;}if(event.key==='Tab'){closeFileMenu();return;}if(!submenu?.contains(event.target))keyNavigation(event,items);});
            const loading=make('p','pw-file-menu-note','正在读取文件操作…');loading.setAttribute('role','status');menu.append(loading);
            if(!native){doc.body.append(menu);position();menu.focus();}
            try{
                const info=await options.getInfo({refresh:true,signal:controller.signal});if(!alive())return;
                loading.remove();const caps=info.capabilities,targets=info.targets,preferred=targets.find(target=>target.id===info.preferred_target)||targets[0];
                const html=info.kind==='file' && /\.html?$/i.test(info.resolved_path);
                if(html && htmlPreviewAvailable('link.html'))item('preview-html','在浏览器中查看',null,null,info);
                else if(caps.open_with && preferred){const primary=item('open-primary','在 '+preferred.label+' 中打开','open-with',preferred,info);openTargetIcon(primary,preferred.id,preferred.icon_data);nativeItems.at(-1).icon_id=preferred.id;}
                if(caps.open_with && targets.length){
                    trigger=make('button','pw-action pw-open-trigger','打开方式');trigger.type='button';trigger.tabIndex=-1;trigger.setAttribute('role','menuitem');trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');items.push(trigger);menu.append(trigger);
                    const openSubmenu=(focus=false)=>{if(!alive())return;root.clearTimeout(hoverTimer);if(!submenu){submenu=make('div','pw-file-menu pw-open-submenu');submenu.setAttribute('role','menu');submenu.setAttribute('aria-label','打开方式');trigger.setAttribute('aria-expanded','true');const choices=targets.map(target=>{const node=make('button','pw-action',target.label);node.type='button';node.tabIndex=-1;node.setAttribute('role','menuitem');openTargetIcon(node,target.id,target.icon_data);node.onclick=()=>choose('open-with',target,info);submenu.append(node);return node;});submenu.addEventListener('keydown',event=>{event.stopPropagation();if(event.key==='Escape'){event.preventDefault();closeFileMenu(true);}else if(event.key==='ArrowLeft'){event.preventDefault();closeSubmenu(true);}else if(event.key==='Tab')closeFileMenu();else keyNavigation(event,choices);});menu.append(submenu);const rect=trigger.getBoundingClientRect(),bounds=submenu.getBoundingClientRect(),parent=menu.getBoundingClientRect();submenu.style.left=(rect.right+bounds.width>root.innerWidth-6?-bounds.width:parent.width)+'px';submenu.style.top=(rect.top-parent.top)+'px';}if(focus)submenu.children[0]?.focus();};
                    trigger.onclick=()=>openSubmenu(true);trigger.addEventListener('keydown',event=>{if(['ArrowRight','Enter',' '].includes(event.key)){event.preventDefault();event.stopPropagation();openSubmenu(true);}});trigger.addEventListener('pointerenter',()=>{root.clearTimeout(hoverTimer);hoverTimer=root.setTimeout(()=>openSubmenu(),200);});trigger.addEventListener('pointerleave',()=>root.clearTimeout(hoverTimer));menu.addEventListener('pointermove',event=>{if(submenu&&!trigger.contains(event.target)&&!submenu.contains(event.target))closeSubmenu();});
                    nativeItems.push({id:'open-with',label:'打开方式',enabled:true,items:targets.map(target=>{const id='open-target:'+target.id;nativeActions.set(id,()=>choose('open-with',target,info));return {id,label:target.label,icon_id:target.id,enabled:true,...(root.ChatOpenTargets?.iconData(target.icon_data)?{icon_data:target.icon_data}:{})};})});
                }
                if(caps.download)item('save-as',typeof root.showSaveFilePicker==='function'?'另存副本…':'下载副本','download',null,info);
                if(caps.copy_path)item('copy-path','复制路径','copy-path',null,info);
                if(caps.copy_contents)item('copy-contents','复制文件内容','copy-contents',null,info);
                if(caps.reveal)item('reveal','在文件资源管理器中显示','reveal',null,info);
                if(!items.length){menu.append(make('p','pw-file-menu-note','当前没有可用的文件操作。'));position();return;}
                if(native){nativeRequest=root.crypto.randomUUID();const requestId=nativeRequest;const result=await native.bridge.showFileMenu({request_id:requestId,items:nativeItems,x:native.x,y:native.y});if(!alive())return;nativeRequest=null;if(result?.request_id!==requestId || result.action_id!==null&&!nativeActions.has(result.action_id))throw new Error('文件菜单返回的操作无效。');if(result.action_id)return nativeActions.get(result.action_id)();closeFileMenu(true);}
                else{position();items[0]?.focus();}
            }catch(error){if(alive()){closeFileMenu(true);if(error.name!=='AbortError')throw error;}}
        }
        function clearMarkdownPreview(){markdownSignature=null;markdownRenderer?.clear();}
        function markdownContext(){
            let source;
            if(temporaryFile(file)){
                const auth=folders().authorization(file);
                source={kind:directFile(file)?'direct-file':'selected-folder',scope_id:file.scope_id,scope_epoch:auth.scope_epoch,client_scope:auth.client_scope,...(picked(file)?{path:file.path}:{})};
            }else source={kind:'project',project_id:project.id,path:file.path,...(file.root_id?selector(file):{expected_root:project.path})};
            return {source,source_revision:file.revision,owner:openTargetOwner(),hostId:'local',conversation_id:getConversation()?.id || '',navigation:contextKey(),epoch,read:fileRead,key:dirtyKey()};
        }
        let inlineImages=null;
        function clearInlineImages() {
            const previous=inlineImages;inlineImages=null;if(!previous)return;
            previous.handle.dispose();
            if(editor===previous.view)editor.dispatch({effects:previous.compartment.reconfigure([])});
        }
        function syncInlineImages() {
            const allowed=(!scopedViews || boundView && identityKey(boundView.identity)===identityKey(viewIdentity())) && editor && file && editableMarkdown() && !file.target && richEnabled() && !editorHost.hidden && !panel.hidden && currentTab==='files' && markdownPreviewKey!==dirtyKey() && !file.scopeExpired && !file.scopeUnverified && file.scope_current!==false && api.status?.capabilities?.markdown_file_images===true;
            if(!allowed){clearInlineImages();return;}
            let context;try{context=JSON.parse(JSON.stringify(markdownContext()));}catch(_){clearInlineImages();return;}
            const signature=JSON.stringify(context),view=editor,original=file,entry=openFiles.get(dirtyKey());
            if(inlineImages?.view===view && inlineImages.file===original && inlineImages.signature===signature)return;
            clearInlineImages();
            const source=Object.freeze({host_id:'local',revision:context.source_revision}),selected=getProject(),projectId=selected?.id || null,projectRoot=selected?.path || null;
            const lifetime={view,file:original,signature,compartment:entry.imageCompartment,handle:null};
            const current=()=>{
                if(inlineImages!==lifetime || scopedViews && identityKey(boundView?.identity)!==identityKey(viewIdentity()) || openFiles.get(context.key)!==entry || editor!==view || file!==original || panel.hidden || currentTab!=='files' || editorHost.hidden || !richEnabled() || markdownPreviewKey===dirtyKey() || context.owner!==openTargetOwner() || context.navigation!==contextKey() || context.epoch!==epoch || context.key!==dirtyKey() || context.conversation_id!==(getConversation()?.id || '') || projectId!==(getProject()?.id || null) || projectRoot!==(getProject()?.path || null) || temporaryFile(file)&&!folders()?.live(file))return false;
                try{return JSON.stringify(markdownContext())===signature;}catch(_){return false;}
            };
            lifetime.handle=root.ChatFileMarkdownEditor.images({lib:root.WorkspaceLibraries,source,document:doc,isCurrent:current,validateImage:root.ChatFileMarkdownViewer.imageData,
                readImage:(reference,{signal})=>api.call('/file-markdown/image',{method:'POST',signal,body:{conversation_id:context.conversation_id,source:context.source,reference,revision:context.source_revision}})});
            inlineImages=lifetime;view.dispatch({effects:entry.imageCompartment.reconfigure(lifetime.handle.extension)});
        }
        function paintMetadata() {metadataCard?.update(editor && !editorHost.hidden && !panel.hidden && currentTab==='files' && richEnabled() && editableMarkdown()?root.ChatFileMarkdownEditor.metadata?.(root.WorkspaceLibraries,editor.state):null);}
        function paintRichFile() {
            if(file?.imageMime)return;
            if(richView && file){const context=getRichContext(),key=JSON.stringify(context);if(key!==richContextKey){richSubscription?.();richContextKey=key;richSubscription=richView.subscribe(context,paintRichFile);}}
            const markdown=editableMarkdown(),entry=openFiles.get(dirtyKey()),rich=markdown && richEnabled();
            const preview=Boolean(sourceViewer&&entry?.sourcePreview&&file&&!panel.hidden&&currentTab==='files');
            save.hidden=preview;
            if(preview){
                const source=file,selected=project,scope=fileScope(source),owner=openTargetOwner(),navigation=contextKey(),stamp=epoch;
                const valid=()=>openFiles.get(dirtyKey())===entry&&entry.sourcePreview&&file===source&&!panel.hidden&&currentTab==='files'&&stamp===epoch&&owner===openTargetOwner()&&navigation===contextKey()&&!entry.stale&&!source.scopeExpired&&!source.scopeUnverified&&(!temporaryFile(source)||folders()?.live(source));
                editorHost.hidden=true;markdownHost.hidden=true;richModeButton.hidden=true;richPreviewButton.hidden=true;
                paintMetadata();selectionEdit?.suspend();
                sourceViewer.show({key:entry.key,owner,content:source.content,revision:source.revision,valid,blame:async signal=>{
                    if(!valid())throw new Error('文件来源已改变。');
                    const result=scopedResult(await fileRequest('/git/blame',{method:'POST',signal,body:{path:source.path,revision:source.revision,...selector(scope)}},selected,scope),scope);
                    if(!valid()||(!directFile(scope)&&result.path!==source.path))throw new Error('文件来源已改变。');
                    return result;
                }});
                return;
            }
            sourceViewer?.clear();
            if(markdown && editor && entry?.richCompartment && entry.rich!==rich){entry.rich=rich;editor.dispatch({effects:entry.richCompartment.reconfigure(rich?root.ChatFileMarkdownEditor.extensions({lib:root.WorkspaceLibraries,onLink:reference=>openRichMarkdownLink(reference).catch(report)}):[])});}
            richModeButton.hidden=!markdown;richModeButton.textContent=rich?'查看源码':'查看富文本';
            richPreviewButton.hidden=!markdown || !rich || !!file.target;richPreviewButton.textContent=markdownPreviewKey===dirtyKey()?'返回编辑':'预览';
            const show=Boolean(file && /\.(md|markdown)$/i.test(file.path) && renderMarkdown && richEnabled() && (!markdown || markdownPreviewKey===dirtyKey()));
            if(file && !richEnabled())discardHtmlPreview(dirtyKey());
            markdownHost.hidden=!show;editorHost.hidden=show || Boolean(activeHtmlPreview);if(editorHost.hidden)selectionEdit?.suspend();paintMetadata();syncInlineImages();
            if(show){
                if(markdownRenderer && api.status?.capabilities?.markdown_file_images===true && !file.target){
                    try{const context=markdownContext(),content=text(),signature=JSON.stringify([context,content]);
                        if(signature!==markdownSignature){markdownSignature=signature;markdownRenderer.render(content,context).catch(error=>{if(markdownSignature===signature){markdownHost.textContent=error.message || 'Markdown 预览暂时不可用。';}});}
                    }catch(error){clearMarkdownPreview();markdownHost.textContent=error.message || '文档来源已改变，请重新打开。';}
                }else{clearMarkdownPreview();markdownHost.replaceChildren();renderMarkdown(markdownHost,text());}
            }else clearMarkdownPreview();
        }
        function focusRichFile(){if(file && htmlPreviewAvailable(file.path) && richEnabled())return;if(markdownHost.hidden)editor?.focus();else markdownHost.focus();}
        async function presentRichFile(location={}) {
            paintRichFile();if(!file || location.focus===false || location.richPreview===false || !richEnabled(file,location))return;
            if(htmlPreviewAvailable(file.path))await previewHtml(project,file.path,{...fileScope(file),keepWorkspace:true});
        }
        async function setRichFile(entry,context,value) {
            if(!context.isCurrent())return false;
            const ticket=++richOperation;
            if(fileKey(entry,context.selected)!==dirtyKey() && !await openFile(entry.path,true,{...context.scope,richPreview:false}))return false;
            if(!context.isCurrent() || ticket!==richOperation)return false;
            if(editableMarkdown()){const prepared=await prepareRichSource();if(!prepared || !prepared.isCurrent() || !context.isCurrent() || ticket!==richOperation)return false;}
            markdownPreviewKey=null;fileRenderLocation={};richView.set(getRichContext(),value);
            fileRenderLocation={};if(value)await presentRichFile();else{paintRichFile();editor?.focus();}return true;
        }
        async function showRichSource(source,{isCurrent=()=>true}={}) {
            if(!richView || !isCurrent())return false;
            const entry=[...openFiles.values()].find(item=>{const value=item.file;if(source.kind==='direct-file')return directFile(value)&&value.scope_id===source.scope_id&&value.scope_epoch===source.scope_epoch;if(source.kind==='selected-folder')return picked(value)&&value.scope_id===source.scope_id&&value.scope_epoch===source.scope_epoch&&value.path===source.path;return source.kind==='project'&&!temporaryFile(value)&&!value.target&&item.projectId===source.project_id&&value.path===source.path&&(source.root_id?value.root_id===source.root_id&&value.roots_revision===source.expected_roots_revision:!value.root_id || value.primary===true);});
            if(!entry)return false;
            richView.set(getRichContext(),false);
            return open({...fileScope(entry.file),path:entry.file.path,richPreview:false,isCurrent});
        }
        function htmlPreviewAvailable(path) {return /\.html?$/i.test(path) && typeof onPreviewHtml==='function' && canPreviewHtml();}
        async function previewHtml(selected,path,scope={}) {
            if(scope.target || !htmlPreviewAvailable(path))return false;
            const navigation=contextKey(),owner=openTargetOwner(),captured={...selected},current=()=>navigation===contextKey() && owner===openTargetOwner() && getProject()?.id===captured.id && getProject()?.path===captured.path;
            if(!current())return false;
            const key=fileKey({path,...scope},captured);
            if(key!==dirtyKey() && !await openFile(path,true,{...fileScope(scope),richPreview:false,isCurrent:current}))return false;
            if(!current() || key!==dirtyKey() || panel.hidden || currentTab!=='files')return false;
            const entry=openFiles.get(key),signature=JSON.stringify([fileScope(entry.file),entry.file.path,entry.file.revision]);
            let record=htmlPreviews.get(key);if(record && record.signature!==signature){discardHtmlPreview(key);record=null;}
            if(!record){record={container:make('div','pw-file-html-page'),entry,signature,opened:false,generation:0};record.container.hidden=true;htmlHost.append(record.container);htmlPreviews.set(key,record);}
            const retained=onSetPreviewHtmlActive?.(record.container,true)===true;activateHtmlPreview(record);if(retained)return record.opened;
            const generation=++record.generation,isCurrent=()=>current() && htmlPreviews.get(key)===record && openFiles.get(key)===entry && record.generation===generation;
            const recentContext={owner,threadId:getConversation()?.id || null,hostId:'local'};
            const result=await onPreviewHtml(captured,path,{...fileScope(scope),...(temporaryFile(scope)?{...folders().authorization(scope)}:{}),container:record.container,isCurrent,onClose:()=>{if(isCurrent()){record.opened=false;if(activeHtmlPreview===record)activateHtmlPreview(null);}},dirty:drafts.has(key)});
            if(isCurrent()){record.opened=result===true;if(result===true)rememberRecentFile({...scope,path},recentContext,captured.path);}
            return result===true && isCurrent();
        }
        function fileActionContext(entry,sourceProject=project) {
            const selected={...sourceProject},stamp=epoch,navigation=contextKey(),operation=menuOperation,path=entry.path,owner=openTargetOwner();
            const scope=fileScope(entry),absolute=directFile(scope)?scope.absolute_path:picked(scope)?scope.root.replace(/[\\/]$/,'')+'/'+path:projectFilePath({...selected,path:scope.root || selected.path},path);
            const isCurrent=()=>stamp===epoch && navigation===contextKey() && operation===menuOperation && owner===openTargetOwner() && !panel.hidden && currentTab==='files' && getProject()?.id===selected.id && getProject()?.path===selected.path;
            return {selected,path,absolute,isCurrent,scope};
        }
        function verifyDownloadScope(response,scope) {
            if(scope?.root_id && (response.headers?.get('X-Workspace-Root-Id')!==scope.root_id || (picked(scope)?response.headers?.get('X-File-Scope-Id')!==scope.scope_id || response.headers?.get('X-File-Scope-Epoch')!==scope.scope_epoch:response.headers?.get('X-Workspace-Roots-Revision')!==scope.roots_revision) || decodeURIComponent(response.headers?.get('X-Workspace-Root') || '')!==scope.root))throw new Error('下载目录范围已变化，请重新打开。');
            if(directFile(scope) && (response.headers?.get('X-File-Scope-Id')!==scope.scope_id || response.headers?.get('X-File-Scope-Epoch')!==scope.scope_epoch))throw new Error('下载文件范围已变化，请重新打开。');
        }
        async function saveDiskCopy(entry,context) {
            const {selected,path,isCurrent}=context;if(!isCurrent())return;
            const controller=new root.AbortController(),abort=()=>controller.abort();fileTransfers.add(controller);context.signal?.addEventListener('abort',abort,{once:true});if(context.signal?.aborted)abort();let writable;
            try {
                // Invoke the picker before the first await, while the menu click still owns user activation.
                const handle=!context.forceDownload && typeof root.showSaveFilePicker==='function'?await root.showSaveFilePicker({suggestedName:entry.name}):null;
                if(!isCurrent())return;
                status.textContent='读取磁盘副本…';
                const response=await (context.download?context.download(controller.signal):fileRequest('/download?path='+encodeURIComponent(path)+queryScope(context.scope),{raw:true,signal:controller.signal},selected,context.scope));
                verifyDownloadScope(response,context.scope);
                const blob=await response.blob();if(!isCurrent())return;
                if(handle) {
                    writable=await handle.createWritable();if(!isCurrent()){await writable.abort();writable=null;return;}
                    await writable.write(blob);if(!isCurrent()){await writable.abort();writable=null;return;}
                    await writable.close();writable=null;if(isCurrent())status.textContent='磁盘副本已保存；未保存的编辑草稿保持不变。';
                } else {
                    const url=root.URL.createObjectURL(blob),link=make('a');link.href=url;link.download=entry.name;doc.body.append(link);link.click();link.remove();root.setTimeout(()=>root.URL.revokeObjectURL(url),60000);
                    status.textContent='已开始下载磁盘副本；未保存的编辑草稿保持不变。';
                }
            } catch(error) {
                if(writable)try{await writable.abort();}catch(_){}
                if(isCurrent() && error.name!=='AbortError')report(error);
                else if(isCurrent())status.textContent='已取消另存副本。';
            } finally {context.signal?.removeEventListener('abort',abort);fileTransfers.delete(controller);}
        }
        function showFileMenu(entry,origin,point,sourceProject=project) {
            closeFileMenu();const directory=entry.kind==='directory';if(!directory && entry.kind!=='file' || branchLocked())return;
            let context;try{context=fileActionContext(entry,sourceProject);}catch(error){report(error);return;}
            if(!context.isCurrent())return;
            const rich=!directory && richEligible(entry,fileKey(entry,context.selected)===dirtyKey()?fileRenderLocation:{});
            const modern=api.status?.capabilities?.workspace_open_with===true,native=modern?nativeFileMenu(origin,point,rich):null;
            const menu=make('div','pw-file-menu'),menuTicket=++fileMenuSequence;fileMenu=menu;menuOrigin=origin;menu.setAttribute('role','menu');menu.setAttribute('aria-label',entry.name+(directory?' 文件夹操作':' 文件操作'));origin.setAttribute('aria-expanded','true');
            const items=[],nativeItems=[],nativeActions=new Map();let nativeRequest=null;
            if(native)menu.restoreFocus=doc.activeElement;
            function item(id,label,action,enabled=true,reason='') {
                const node=make('button','pw-action',label);node.type='button';node.setAttribute('role','menuitem');node.tabIndex=-1;node.disabled=!enabled;node.title=reason;
                node.onclick=()=>{if(node.disabled || !context.isCurrent())return;closeFileMenu(true);try{return Promise.resolve(action()).catch(error=>{if(context.isCurrent())report(error);});}catch(error){if(context.isCurrent())report(error);}};
                nativeItems.push({id,label,enabled});nativeActions.set(id,node.onclick);menu.append(node);if(enabled)items.push(node);return node;
            }
            if(modern) {
                const slot=make('div','pw-open-targets'),placeholder=make('button','pw-action','打开…'),controller=new root.AbortController();placeholder.type='button';placeholder.disabled=true;placeholder.setAttribute('role','menuitem');placeholder.title='正在读取可用应用…';slot.append(placeholder);menu.append(slot);
                let submenu=null,trigger=null,hoverTimer=null;const alive=()=>fileMenu===menu && context.isCurrent() && api.status?.capabilities?.workspace_open_with===true;
                const clearHover=()=>{if(hoverTimer!==null)root.clearTimeout(hoverTimer);hoverTimer=null;};
                function closeSubmenu(restore=false){clearHover();submenu?.remove();submenu=null;trigger?.setAttribute('aria-expanded','false');if(restore && alive())trigger?.focus();}
                menu.cleanup=()=>{if(!native)controller.abort();closeSubmenu();};
                nativeItems.push({id:'loading',label:'打开…',enabled:false},{type:'separator'});
                function positionSubmenu(){if(!submenu || !trigger)return;const rect=trigger.getBoundingClientRect(),bounds=submenu.getBoundingClientRect(),body=doc.body.getBoundingClientRect(),scale=body.width/(doc.body.offsetWidth || body.width)||1;const left=rect.right+4+bounds.width<=root.innerWidth-6?rect.right+4:rect.left-bounds.width-4;submenu.style.left=(Math.max(6,Math.min(left,root.innerWidth-bounds.width-6))-body.left)/scale+'px';submenu.style.top=(Math.max(6,Math.min(rect.top,root.innerHeight-bounds.height-6))-body.top)/scale+'px';}
                const requestKey=JSON.stringify([context.selected.id,context.selected.path,context.scope.root_id,context.scope.roots_revision,context.scope.scope_id,context.scope.scope_epoch,entry.path,entry.kind]);
                let directoryRevision=null;
                const targetQuery='/open-targets?path='+encodeURIComponent(entry.path)+(directory?'&entry_kind=directory':'')+queryScope(context.scope);
                async function choose(target,expectedRoot){
                    if(!alive() || fileOpenRequests.has(requestKey))return;fileOpenRequests.add(requestKey);closeFileMenu(true);status.textContent='正在请求 '+target.label+' 打开…';
                    const recentContext={owner:openTargetOwner(),threadId:getConversation()?.id || null,hostId:'local'};
                    try{const result=await fileRequest('/open-with',{method:'POST',refreshToken:false,body:{path:entry.path,...(directory?{entry_kind:'directory',entry_revision:directoryRevision}:{}),...(root.ChatOpenTargets?.selection(target) || {target_id:target.id}),expected_root:expectedRoot,...selector(context.scope)}},context.selected,context.scope);
                        if(!context.isCurrent() || menuTicket!==fileMenuSequence)return;
                        if(!temporaryFile(context.scope)&&result?.project_id!==context.selected.id || !directFile(context.scope)&&result.path!==entry.path || directory && result.entry_kind!=='directory' || result.target_id!==target.id || result.state!==(target.id.startsWith('custom:')?'completed':'requested'))throw new Error('打开结果未确认，请检查目标应用。');
                        if(context.scope.root_id || directFile(context.scope)){scopedResult(result,context.scope);if(result.applied!==true)throw new Error('打开结果未确认，请检查目标应用。');}
                        if(!directory)rememberRecentFile({...entry,...context.scope,path:entry.path},recentContext,context.selected.path);
                        status.textContent=(result.message || (target.id.startsWith('custom:')?target.label+' 已完成打开请求。':'已请求 '+target.label+' 打开文件。'))+(result.scope_current===false?'目录范围随后已变化，请重新打开。':'');
                    }catch(error){if(error.status===409)fileTargetReads.delete(requestKey);if(context.isCurrent() && menuTicket===fileMenuSequence)report([400,403,404,409].includes(error.status)?error:new Error('打开结果未确认，请检查目标应用。'));}
                    finally{fileOpenRequests.delete(requestKey);}
                }
                function openSubmenu(targets,expectedRoot,focus=false){
                    clearHover();if(!alive() || trigger.disabled)return;
                    if(!submenu){submenu=make('div','pw-file-menu pw-open-submenu');submenu.setAttribute('role','menu');submenu.setAttribute('aria-label','打开方式');trigger.setAttribute('aria-expanded','true');
                        const choices=targets.map(target=>{const node=make('button','pw-action',target.label);node.type='button';node.tabIndex=-1;node.setAttribute('role','menuitem');openTargetIcon(node,target.id,target.icon_data);node.onclick=()=>choose(target,expectedRoot);submenu.append(node);return node;});
                        submenu.addEventListener('keydown',event=>{event.stopPropagation();if(event.key==='Escape'){event.preventDefault();closeFileMenu(true);return;}if(event.key==='ArrowLeft'){event.preventDefault();closeSubmenu(true);return;}if(event.key==='Tab'){closeFileMenu();return;}let next;const index=choices.indexOf(doc.activeElement);if(event.key==='Home')next=0;else if(event.key==='End')next=choices.length-1;else if(event.key==='ArrowDown')next=(index+1)%choices.length;else if(event.key==='ArrowUp')next=(index-1+choices.length)%choices.length;if(next!==undefined){event.preventDefault();choices[next]?.focus();}});
                        menu.append(submenu);positionSubmenu();
                    }
                    if(focus)submenu.children[0]?.focus();
                }
                menu.addEventListener('pointermove',event=>{if(submenu && !trigger.contains(event.target) && !submenu.contains(event.target))closeSubmenu();});
                function validate(result){
                    const pathKey=value=>{const path=String(value || '').replace(/\\/g,'/').replace(/\/$/,'');return /^(?:[a-z]:|\/\/)/i.test(path)?path.toLowerCase():path;};
                    if(!temporaryFile(context.scope)&&result?.project_id!==context.selected.id || !directFile(context.scope)&&(result.path!==entry.path || pathKey(result.root)!==pathKey(context.scope.root || context.selected.path)) || directory && (result.entry_kind!=='directory' || !/^[a-f0-9]+-[a-f0-9]+$/.test(result.entry_revision)) || !Array.isArray(result.targets) || result.targets.some(target=>!target || typeof target.id!=='string' || !target.id || typeof target.label!=='string' || !target.label))throw new Error('打开方式来源已变化，请重新打开文件菜单。');
                    scopedResult(result,context.scope);
                    for(const target of result.targets)if(target.id.startsWith('custom:')){if(!root.ChatOpenTargets)throw new Error('自定义应用组件未加载，请刷新页面。');root.ChatOpenTargets.selection(target);}
                    return result;
                }
                function renderTargets(result){
                    if(!alive())return;directoryRevision=directory?result.entry_revision:null;const targets=result.targets,preferred=targets.find(target=>target.id===result.preferred_target) || targets[0];slot.replaceChildren();nativeItems.splice(0,2);if(!targets.length){slot.remove();return;}
                    const primary=make('button','pw-action','在 '+preferred.label+' 中打开');primary.type='button';primary.tabIndex=-1;primary.setAttribute('role','menuitem');primary.disabled=fileOpenRequests.has(requestKey);primary.onclick=()=>choose(preferred,result.root);
                    openTargetIcon(primary,preferred.id,preferred.icon_data);
                    trigger=make('button','pw-action pw-open-trigger','打开方式');trigger.type='button';trigger.tabIndex=-1;trigger.setAttribute('role','menuitem');trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');trigger.disabled=primary.disabled;trigger.onclick=()=>openSubmenu(targets,result.root,true);
                    trigger.addEventListener('keydown',event=>{if(['ArrowRight','Enter',' '].includes(event.key)){event.preventDefault();event.stopPropagation();openSubmenu(targets,result.root,true);}});
                    trigger.addEventListener('pointerenter',()=>{clearHover();hoverTimer=root.setTimeout(()=>openSubmenu(targets,result.root),200);});trigger.addEventListener('pointerleave',clearHover);
                    slot.append(primary,trigger);if(!primary.disabled)items.unshift(primary,trigger);
                    const choices=targets.map(target=>{const id='open-target:'+target.id;nativeActions.set(id,()=>choose(target,result.root));return {id,label:target.label,icon_id:target.id,...(root.ChatOpenTargets?.iconData(target.icon_data)?{icon_data:target.icon_data}:{}),enabled:!primary.disabled};});
                    nativeActions.set('open-primary',primary.onclick);nativeItems.unshift({id:'open-primary',label:primary.textContent,icon_id:preferred.id,...(root.ChatOpenTargets?.iconData(preferred.icon_data)?{icon_data:preferred.icon_data}:{}),enabled:!primary.disabled},{id:'open-with',label:'打开方式',enabled:!primary.disabled,items:choices},{type:'separator'});
                }
                function failed(error){if(alive()){slot.remove();nativeItems.splice(0,2);if(error.name!=='AbortError')report(error);}}
                if(native){
                    let read=fileTargetReads.get(requestKey);
                    if(read && !read.isCurrent())read=null;
                    if(read?.result)renderTargets(read.result);else if(read?.error)failed(read.error);
                    // A native popup is a fixed snapshot. Refresh on reopening for the next popup,
                    // including edits saved in an external application without a preference event.
                    if(!read || read.settled){
                        read={controller,isCurrent:context.isCurrent,result:read?.result || null,error:null,settled:false};fileTargetReads.set(requestKey,read);
                        fileRequest(targetQuery,{signal:controller.signal},context.selected,context.scope).then(validate).then(result=>{if(read.isCurrent())read.result=result;}).catch(error=>{if(read.isCurrent()){read.result=null;read.error=error;if(alive() && error.name!=='AbortError')report(error);}}).finally(()=>{read.settled=true;});
                    }
                }else fileRequest(targetQuery,{signal:controller.signal},context.selected,context.scope).then(validate).then(renderTargets).catch(failed);
            }
            const dirty=!directory && drafts.has(fileKey(entry,context.selected)),picker=typeof root.showSaveFilePicker==='function';
            const saveCopy=()=>item('save-as',picker?'另存副本…':'下载副本',()=>saveDiskCopy(entry,context),api.status?.capabilities?.workspace_file_download===true,'保存磁盘中的文件副本，不包含未保存的编辑。');
            if(modern && !directory)saveCopy();
            item('copy-path','复制路径',async()=>{if(!root.navigator.clipboard?.writeText)throw new Error('当前浏览器不支持复制路径。');await root.navigator.clipboard.writeText(context.absolute);if(context.isCurrent())status.textContent=directory?'已复制文件夹路径。':'已复制文件路径。';});
            if(!directory)item('add-to-chat','添加到聊天',async()=>{
                if(!canAddReference())throw new Error('当前无法添加引用，请完成正在提交的操作或移除多余附件。');
                const reference=temporaryFile(context.scope)?(await fileRequest('/reference',{method:'POST',body:{path:entry.path}},context.selected,context.scope)).reference:await root.ChatMentionPicker.resolveReference(context.selected,entry,api,context.isCurrent);
                if(!reference || !context.isCurrent())return;
                if(!canAddReference())throw new Error('当前无法添加引用，请完成正在提交的操作或移除多余附件。');
                const added=await onReference(reference,{isCurrent:context.isCurrent});if(added!==false && context.isCurrent())status.textContent='已添加到聊天。';
            },Boolean(onReference && root.ChatMentionPicker?.resolveReference && canAddReference()),'将文件作为引用添加到当前聊天，不会发送消息。');
            if(rich)item('toggle-rich-view',richView.enabled(getRichContext())?'停用富预览':'启用富预览',()=>setRichFile(entry,context,!richView.enabled(getRichContext())));
            if(!directory && !entry.target && htmlPreviewAvailable(entry.path))item('preview-html','预览 HTML',()=>previewHtml(context.selected,entry.path,context.scope),true,'预览磁盘中的 HTML；未保存的编辑保持不变。');
            const documentFile=/\.(txt|md|markdown|csv|tsv|json|log|pdf|rtf|doc|docx|odt|ppt|pptx|odp|xls|xlsx|ods|png|jpg|jpeg|gif|webp|bmp|tif|tiff|svg|mp3|wav|flac|m4a|ogg|mp4|mov|webm|avi|zip|7z|rar)$/i.test(entry.path);
            if(!modern && !directory)item('open-default','在默认应用中打开',async()=>{await fileRequest('/open',{method:'POST',body:{path:entry.path,...selector(context.scope)}},context.selected,context.scope);if(context.isCurrent())status.textContent='已请求默认应用打开 '+entry.path+'。';},documentFile,documentFile?'使用系统默认应用打开磁盘文件。':'程序和脚本文件不能从此处运行。');
            if(!modern && !directory)saveCopy();
            if(dirty)menu.append(make('p','pw-file-menu-note',api.status?.capabilities?.workspace_open_with===true?'此文件有未保存的编辑。打开和副本使用磁盘内容，草稿保持不变。':'此文件有未保存的编辑。副本使用磁盘内容，草稿保持不变。'));
            menu.addEventListener('keydown',event=>{
                if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeFileMenu(true);return;}
                if(event.key==='Tab'){closeFileMenu(true);return;}
                if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
                event.preventDefault();const index=items.indexOf(doc.activeElement),next=event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowUp'?-1:1)+items.length)%items.length;items[next]?.focus();
            });
            if(native){
                const cleanup=menu.cleanup;nativeRequest=root.crypto.randomUUID();const requestId=nativeRequest;
                menu.cleanup=()=>{cleanup?.();if(nativeRequest){try{native.bridge.cancelFileMenu(nativeRequest);}catch(_){}nativeRequest=null;}};
                Promise.resolve().then(()=>{if(fileMenu!==menu || !context.isCurrent())return null;return native.bridge.showFileMenu({request_id:requestId,items:nativeItems,x:native.x,y:native.y});}).then(result=>{
                    if(fileMenu!==menu || !context.isCurrent() || api.status?.capabilities?.workspace_open_with!==true)return;
                    nativeRequest=null;
                    if(result?.request_id!==requestId || (result.action_id!==null && !nativeActions.has(result.action_id)))throw new Error('文件菜单返回的操作无效。');
                    const action=result.action_id && nativeActions.get(result.action_id);if(action)return action();closeFileMenu(true);
                }).catch(error=>{if(fileMenu===menu && context.isCurrent()){closeFileMenu(true);report(error);}});return;
            }
            doc.body.append(menu);const rect=origin.getBoundingClientRect(),body=doc.body.getBoundingClientRect(),scale=body.width/(doc.body.offsetWidth || body.width) || 1;
            const bounds=menu.getBoundingClientRect(),x=Math.max(6,Math.min(point?.x ?? rect.right,root.innerWidth-bounds.width-6)),y=Math.max(6,Math.min(point?.y ?? rect.bottom,root.innerHeight-bounds.height-6));
            menu.style.left=(x-body.left)/scale+'px';menu.style.top=(y-body.top)/scale+'px';items[0]?.focus();
        }
        doc.addEventListener('pointerdown',event=>{if(fileMenu && !fileMenu.contains(event.target) && !menuOrigin?.contains(event.target))closeFileMenu();});
        doc.addEventListener('scroll',event=>{if(fileMenu && !fileMenu.contains(event.target))closeFileMenu();},true);
        root.addEventListener('resize',()=>closeFileMenu());
        const unsubscribeOpenTargets=root.ChatOpenTargets?.subscribe(root,openTargetOwner,invalidateOpenTargetMenus);root.addEventListener('pagehide',()=>{invalidateFileActions();unsubscribeOpenTargets?.();});
        function appendTreeEntries(group,result,scope,selected,current,expanded,readPage){
            const pending=group.querySelector(':scope > .pw-more');
            pending?.remove();
            for(const raw of result.entries){
                const entry={...fileScope(scope),...raw,...(picked(scope)?{file_scope_kind:'selected-folder'}:{})};
                const directory=entry.kind==='directory', item=make('div','pw-tree-item'),wrapper=make('div','pw-file-row');
                item.setAttribute('role','treeitem');item.setAttribute('aria-label',entry.name);item.dataset.path=entry.path;item.tabIndex=-1;
                const row=act(entry.name,()=>directory?loadTree(entry.path,0,undefined,scope):openTreeFile(entry.path,scope));row.classList.add('pw-file');row.tabIndex=-1;row.title=entry.path;
                const icon=make('i');icon.setAttribute('data-lucide',directory?'folder':'file');icon.setAttribute('aria-hidden','true');row.prepend(icon);
                if(directory){
                    item.setAttribute('aria-expanded','false');
                    let children=null;
                    const toggle=act('',async()=>{
                        if(!item.isConnected || !current())return;
                        focusTreeItem(item);
                        if(children){children.remove();children=null;item.setAttribute('aria-expanded','false');return;}
                        await expand();
                    });
                    toggle.classList.add('pw-tree-toggle');toggle.tabIndex=-1;toggle.setAttribute('aria-label','展开或折叠 '+entry.name);
                    const chevron=make('i');chevron.setAttribute('data-lucide','chevron-right');chevron.setAttribute('aria-hidden','true');toggle.append(chevron);wrapper.append(toggle);
                    async function expand(){
                        const target=make('div','pw-tree-group');children=target;target.setAttribute('role','group');target.setAttribute('aria-busy','true');
                        item.append(target);item.setAttribute('aria-expanded','true');
                        try{
                            const data=await readPage(entry.path,0);
                            if(target.isConnected && current())appendTreeEntries(target,data,scope,selected,current,expanded,readPage);
                        }catch(error){
                            if(target.isConnected && current()){target.remove();children=null;item.setAttribute('aria-expanded','false');report(error);}
                        }finally{target.removeAttribute('aria-busy');}
                    }
                    if(expanded.has(entry.path))expand();
                }
                const more=make('button','pw-action pw-file-more','⋯');more.type='button';more.tabIndex=-1;
                more.setAttribute('aria-label',entry.name+' 更多操作');more.setAttribute('aria-haspopup','menu');more.setAttribute('aria-expanded','false');
                more.onclick=()=>showFileMenu(entry,more,undefined,selected);
                wrapper.oncontextmenu=event=>{event.preventDefault();showFileMenu(entry,more,{x:event.clientX,y:event.clientY},selected);};
                item.addEventListener('keydown',event=>{
                    if(event.target.closest('[role="treeitem"]')!==item)return;
                    if(event.key==='ContextMenu' || event.shiftKey && event.key==='F10'){event.preventDefault();event.stopPropagation();showFileMenu(entry,more,undefined,selected);}
                });
                wrapper.append(row,more);item.prepend(wrapper);group.append(item);
            }
            if(result.has_more){
                const more=act('加载更多',async()=>{
                    if(more.disabled || !current())return;
                    more.disabled=true;
                    try{
                        const data=await readPage(result.path,result.next_offset);
                        if(more.isConnected && current())appendTreeEntries(group,data,scope,selected,current,expanded,readPage);
                    }catch(error){
                        if(more.isConnected && current())report(error);
                    }finally{more.disabled=false;}
                });more.classList.add('pw-more');group.append(more);
            }
            if(!result.entries.length && !pending)group.append(make('p','pw-hint','文件夹为空。'));
            root.lucide?.createIcons();
        }
        async function loadTree(path='',offset=0,expectedRoot,guard) {
            if(guard?.isCurrent && !guard.isCurrent() || guard?.sourceCurrent && !guard.sourceCurrent())return false;
            closeFileMenu();
            const stamp=epoch, ticket=++treeRead, selected=project,navigation=contextKey(),identity=scopedViews?identityKey(viewIdentity()):null,owner=openTargetOwner();status.textContent='读取文件…';
            const sourceStale=()=>{if(!guard?.sourceCurrent || guard.sourceCurrent())return false;if(stamp===epoch && ticket===treeRead && navigation===contextKey() && owner===openTargetOwner() && !panel.hidden && (!scopedViews || identity===identityKey(viewIdentity())) && status.textContent==='读取文件…')status.textContent='来源已变化，已取消跳转。';return true;};
            const scope=await resolveFileScope(selected,guard?.root_id?guard:guard?.path?{expectedRoot}:treeScope || {expectedRoot},guard);
            if(sourceStale() || guard?.isCurrent && !guard.isCurrent())return false;
            let rootPath=expectedRoot;
            const readPage=async(directory,start,options)=>scopedResult(await fileRequest('/tree?path='+encodeURIComponent(directory)+'&offset='+start+(scope.root_id?queryScope(scope):rootPath?'&expected_root='+encodeURIComponent(rootPath):''),options,selected,scope),scope);
            const result=await readPage(path,offset,guard?.signal?{signal:guard.signal}:undefined);
            if(sourceStale() || stamp!==epoch || ticket!==treeRead || navigation!==contextKey() || scopedViews && identity!==identityKey(viewIdentity()) || guard?.isCurrent && !guard.isCurrent())return false;
            if(expectedRoot && result.root!==expectedRoot)throw new Error('项目目录已变化，请重新搜索文件。');
            rootPath=result.root;
            if(picked(treeScope)&&treeScope.scope_id!==scope.scope_id)folders()?.release(treeScope,'tree');if(picked(scope))folders().retain(scope,'tree');treeScope=scope;treePath=result.path;reloadTree.disabled=false;location.textContent=(scope.root_label?scope.root_label+' / ':'')+(result.path || (picked(scope)?scope.root:selected?.name));up.disabled=!result.path;
            const key=JSON.stringify([owner,selected?.id,scope.root_id,scope.scope_id,result.root,result.path]);
            const expanded=tree.dataset.directory===key?new Set(Array.from(tree.querySelectorAll('[role="treeitem"][aria-expanded="true"]'),item=>item.dataset.path)):new Set();
            if(!offset)tree.replaceChildren();
            tree.dataset.directory=key;tree.setAttribute('role','tree');
            const current=()=>!panel.hidden && tree.dataset.directory===key && stamp===epoch && navigation===contextKey() && owner===openTargetOwner() && (!scopedViews || identity===identityKey(viewIdentity()));
            appendTreeEntries(tree,result,scope,selected,current,expanded,readPage);
            if(!tree.querySelector('[role="treeitem"][tabindex="0"]')){
                const first=tree.querySelector('[role="treeitem"]');if(first)focusTreeItem(first,false);
            }
            status.textContent='';return true;
        }
        async function openDefault(path,scope=fileScope(file)) {
            remember();const stamp=epoch, selected=project, original=file, target=original?.path===path && original?.root_id===scope.root_id?original.target:null;status.textContent='正在打开默认应用…';
            const recentContext={owner:openTargetOwner(),threadId:getConversation()?.id || null,hostId:'local'};
            const bound=target?scope:modernFiles() || temporaryFile(scope)?await resolveFileScope(selected,scope):{};
            const result=await fileRequest(target?'/language/target/open':'/open',{method:'POST',refreshToken:false,body:target?{target}:{path,...selector(bound)}},selected,bound);
            if(bound.root_id || directFile(bound)){scopedResult(result,bound);if(!directFile(bound)&&result.path!==path || result.applied!==true || !['requested','completed'].includes(result.state))throw new Error('打开结果未确认，请检查目标应用。');}
            if(target && (result?.target!==target || result.path!==path || result.state!=='requested'))throw new Error('打开结果未确认，请检查目标应用。');
            rememberRecentFile(target?original:{...bound,path},recentContext,selected?.path);
            if(stamp===epoch && (!target || file===original))status.textContent='已请求默认应用打开 '+(original?.path===path && original.displayPath || path)+'。'+(result.scope_current===false?'目录范围随后已变化，请重新打开。':'');
        }
        async function openFile(path,forceWorkspace=false,location={}) {
            if(location.isCurrent && !location.isCurrent() || location.sourceCurrent && !location.sourceCurrent())return false;
            if(branchLocked() && !location.afterBranchSwitch)throw new Error('正在切换分支，请稍后打开文件。');
            // Source files stay editable even when documents open in their default application.
            // The server independently validates this document-only opening boundary.
            const isDocument=/\.(txt|md|markdown|csv|tsv|json|log|pdf|rtf|doc|docx|odt|ppt|pptx|odp|xls|xlsx|ods|png|jpg|jpeg|gif|webp|bmp|tif|tiff|svg|mp3|wav|flac|m4a|ogg|mp4|mov|webm|avi|zip|7z|rar)$/i.test(path);
            if(api.status?.capabilities?.workspace_open_preferences!==true && !forceWorkspace && isDocument && root.AgentSettings?.get().default_file_opening==='system')return openDefault(path,location);
            remember();activateHtmlPreview(null);const stamp=epoch,ticket=++fileRead,selected=project,navigation=contextKey(),identity=scopedViews?identityKey(boundView?.identity):null,owner=openTargetOwner();status.textContent='打开文件…';
            const sourceStale=()=>{if(!location.sourceCurrent || location.sourceCurrent())return false;if(stamp===epoch && ticket===fileRead && navigation===contextKey() && owner===openTargetOwner() && !panel.hidden && (!scopedViews || identity===identityKey(viewIdentity())) && status.textContent==='打开文件…')status.textContent='来源已变化，已取消跳转。';return true;};
            if(location.expectedRoot && !location.root_id && selected.path!==location.expectedRoot)return false;
            const expired=temporaryFile(location)&&!folders()?.live(location);
            const scope={...(expired?fileScope(location):await resolveFileScope(selected,location,location)),...(location.externalTarget || location.target?{target:location.externalTarget || location.target}:{})};
            if(sourceStale() || stamp!==epoch || ticket!==fileRead || navigation!==contextKey() || location.isCurrent && !location.isCurrent())return false;
            if(!expired && !temporaryFile(scope) && !scope.target && /\.(docx|xlsx|pptx)$/i.test(path) && root.workbenchTabs?.projectOffice && selected?.id){
                status.textContent='';return root.workbenchTabs.projectOffice(selected,path,scope);
            }
            const key=fileKey({path,...scope},selected);fileReadTarget={files:openFiles,key};
            if(savePending?.files===openFiles && savePending.project===selected && savePending.key===key){
                await savePending.done;
                if(sourceStale() || stamp!==epoch || ticket!==fileRead || navigation!==contextKey() || scopedViews && (panel.hidden || identity!==identityKey(viewIdentity())) || location.isCurrent && !location.isCurrent())return false;
            }
            let known=cachedFile(key);const cached=!location.reload && !scope.target && !known?.stale && (!temporaryFile(scope) || known?.file.scope_id===scope.scope_id && known?.file.scope_epoch===scope.scope_epoch) && (!scope.root_id || known?.file.roots_revision===scope.roots_revision) && known;
            const imageExt=path.match(/\.(png|apng|jpe?g|webp|gif|bmp|avif|ico)$/i)?.[1].toLowerCase();
            if(imageExt && root.ChatArtifactViewer && api.status?.capabilities?.workspace_file_download===true && selected?.id && !temporaryFile(scope) && !scope.target && !drafts.has(key) && !drafts.has(selected.id+':'+path)){
                const mime='image/'+({jpg:'jpeg',apng:'png',ico:'x-icon'}[imageExt] || imageExt);
                return showProjectImage(path,mime,selected,scope,key,location);
            }
            const externalToken=scope.target;
            let loaded;
            try{loaded=expired?{...scope,path,content:known?.file?.content || '',revision:drafts.get(key)?.revision || known?.file?.revision || '',scopeExpired:true}:cached && !location.expectedRoot ? cached.file : externalToken ? await fileRequest('/language/target/read',{method:'POST',body:{target:externalToken}},selected,scope) : await fileRequest('/file?path='+encodeURIComponent(path)+(scope.root_id?queryScope(scope):location.expectedRoot?'&expected_root='+encodeURIComponent(location.expectedRoot):''),location.signal?{signal:location.signal}:undefined,selected,scope);}
            catch(error){
                if(sourceStale() || stamp!==epoch || ticket!==fileRead || navigation!==contextKey() || owner!==openTargetOwner() || scopedViews && (panel.hidden || identity!==identityKey(viewIdentity())) || location.isCurrent && !location.isCurrent())return false;
                const retained=drafts.get(key) || scope.primary&&!scope.target&&drafts.get(selected?.id+':'+path);
                if(error?.name==='AbortError' || location.signal?.aborted)throw error;
                if(!retained || typeof retained.content!=='string' || typeof retained.revision!=='string'){
                    status.textContent=error.message || String(error);throw error;
                }
                loaded={...known?.file,...scope,path,content:typeof retained.savedContent==='string'?retained.savedContent:known?.file?.content??'',revision:retained.revision,diskReadFailed:true,scopeUnverified:true};
            }
            let result=scopedResult(loaded,scope);
            if(externalToken && (result.target!==externalToken || result.path!==path))throw new Error('定义目标身份已改变，请重新跳转。');
            if(location.expectedRoot && (result.root!==location.expectedRoot || result.path!==path))throw new Error('文件搜索范围已变化，请重新打开。');
            const recoveryDraft=drafts.get(key) || scope.primary&&!scope.target&&drafts.get(selected?.id+':'+path);
            if(recoveryDraft && !cached){
                const bytes=value=>new TextEncoder().encode(value).byteLength,markdown=/\.(md|markdown)$/i.test(path),size=bytes(recoveryDraft.content);
                if(!markdown && (size>20*1024*1024 || typeof recoveryDraft.savedContent==='string'&&bytes(recoveryDraft.savedContent)>20*1024*1024))throw new Error('文件过大，无法恢复编辑器；原草稿仍然保留。');
                const large=(markdown&&!result.diskReadFailed&&recoveryDraft.content===result.content?result.size??size:size)>10*1024*1024,permission=result.readOnly&&result.readOnlyReason!=='size';
                result={...result,readOnly:!!permission||large,readOnlyReason:permission?result.readOnlyReason:large?'size':null};
            }
            if(editableMarkdown(result))await root.ChatFileMarkdownEditor.prepare?.();
            let cachedState=cached && cached.file.revision===result.revision && cached.file.readOnly===result.readOnly ? cached.state : null;
            if(sourceStale() || stamp!==epoch || ticket!==fileRead || navigation!==contextKey() || scopedViews && (panel.hidden || identity!==identityKey(viewIdentity())) || location.isCurrent && !location.isCurrent())return false;
            const legacyKey=selected?.id+':'+path,legacy=scope.primary && !scope.target && !drafts.has(key) && drafts.get(legacyKey);
            const wasOpen=openFiles.has(key) || scope.primary && !scope.target && openFiles.has(legacyKey);
            if(legacy){drafts.set(key,{...legacy,...fileScope(scope),path,scopeUnverified:true});drafts.delete(legacyKey);}
            if(scope.primary && !scope.target && openFiles.has(legacyKey)){const prior=openFiles.get(legacyKey);openFiles.delete(legacyKey);prior.key=key;known=prior;}
            clearInlineImages();leaveFileEditor();editorHost.hidden=false;file=result;fileRenderLocation={line:location.line,endLine:location.endLine,column:location.column};const draft=drafts.get(dirtyKey()), lib=root.WorkspaceLibraries;
            if(draft?.scopeUnverified)file={...file,scopeUnverified:true};
            const lineSeparator=(result.diskReadFailed?draft?.content:result.content)?.match(/\r\n|\r|\n/)?.[0] || '\n';
            const content=draft ? draft.content.replace(/\r\n|\r|\n/g,lineSeparator) : result.content;
            if(!cachedState && !location.reload && known?.state && known.file.revision===result.revision && known.file.readOnly===result.readOnly && known.state.sliceDoc()===content)cachedState=known.state;
            const kind=languages[path.split('.').pop().toLowerCase()], language=editableMarkdown(result)?lib.markdown({base:lib.markdownLanguage,completeHTMLTags:false,extensions:root.ChatFileMarkdownMath.syntax()}):kind?lib[kind](kind==='javascript'?{typescript:/\.tsx?$/.test(path),jsx:/\.[jt]sx$/.test(path)}:undefined):[];
            const retainedEditor=!location.reload&&!known?.stale&&known?.editor&&known.file.revision===result.revision&&known.file.readOnly===result.readOnly&&known.editor.state.sliceDoc()===content&&JSON.stringify(fileScope(known.file))===JSON.stringify(fileScope(result))?known.editor:null;
            contentView?.open('file',openFiles.size===0,wasOpen || location.restoring===true);
            const entry=known || {key,projectId:projectKey(selected),tabId:'pw-file-tab-'+(++fileTabSequence)};if(temporaryFile(entry.file)&&entry.file.scope_id!==scope.scope_id)folders()?.release(entry.file,'tab:'+key);entry.file=draft?.scopeUnverified?{...result,scopeUnverified:true}:result;entry.stale=false;openFiles.set(key,entry);if(temporaryFile(scope)&&!expired)folders().retain(scope,'tab:'+key);
            if(!sourceViewer||result.target||draft||result.diskReadFailed||expired||location.line||location.column||location.endLine)entry.sourcePreview=false;
            else if(entry.sourcePreview===undefined)entry.sourcePreview=root.ChatFileSourceViewer.applies(path);
            if(!entry.richCompartment){entry.richCompartment=new lib.Compartment();entry.rich=false;}
            if(!entry.imageCompartment)entry.imageCompartment=new lib.Compartment();
            if(!entry.selectionEditCompartment)entry.selectionEditCompartment=new lib.Compartment();
            if(!entry.readOnlyCompartment)entry.readOnlyCompartment=new lib.Compartment();
            const readOnlyExtension=[lib.EditorState.readOnly.of(!!result.readOnly),lib.EditorView.editable.of(!result.readOnly)];
            if(cachedState)cachedState=cachedState.update({effects:[entry.imageCompartment.reconfigure([]),entry.selectionEditCompartment.reconfigure([]),entry.readOnlyCompartment.reconfigure(readOnlyExtension)]}).state;
            if(!cachedState)entry.rich=false;
            if(!retainedEditor)destroyFileEditor(entry);
            entry.languageIdentity={owner,navigation,epoch:stamp,files:openFiles,project:selected?{...selected}:null};
            if(!entry.editorHost){entry.editorHost=make('div','pw-file-editor-view');entry.editorHost.setAttribute('style','height:100%');editorHost.append(entry.editorHost);}
            entry.editorHost.hidden=false;entry.editorHost.inert=false;mountedEditors.add(entry);
            editor=entry.editor=retainedEditor || new lib.EditorView({parent:entry.editorHost,scrollTo:cached?.scrollSnapshot,state:cachedState || lib.EditorState.create({doc:content,extensions:[lib.basicSetup,language,entry.richCompartment.of([]),entry.imageCompartment.of([]),entry.selectionEditCompartment.of([]),entry.readOnlyCompartment.of(readOnlyExtension),root.ChatArtifactNotebookViewer?.syntaxTheme?.(lib) || [],lib.EditorState.lineSeparator.of(lineSeparator),
                lib.EditorView.theme({'&':{height:'100%',backgroundColor:'var(--chat-panel)',color:'var(--chat-text)'},'.cm-scroller':{overflow:'auto',fontFamily:'Consolas,monospace'},'.cm-gutters':{backgroundColor:'var(--chat-panel)',color:'var(--chat-muted)',borderRight:'1px solid var(--chat-line)'},'.cm-cursor':{borderLeftColor:'var(--chat-text)'},'.cm-activeLine,.cm-activeLineGutter':{backgroundColor:'var(--chat-soft)'}}),
                lib.keymap.of([{key:'Mod-s',run:()=>{if(entry.editor===editor)saveFile().catch(report);return true;}}]),
                lib.EditorView.updateListener.of(update=>{entry.state=update.state;if(update.docChanged){if(entry.editor===editor)remember(false,false);entry.autosave?.edit(update.state.sliceDoc());}if(entry.editor===editor){fileLanguage?.update(update);selectionEdit?.update(update);}else fileLanguage?.syncDocuments();})]})});
            if(draft && draft.revision!==result.revision) {file={...file,content:draft.savedContent??result.content,revision:draft.revision,diskChanged:true};entry.file=file;status.textContent='文件已在别处修改。草稿已保留，保存前请先核对磁盘内容。';}
            else status.textContent=expired?(directFile(scope)?'文件授权已失效，草稿已保留；请重新打开原路径后继续。':'文件夹授权已失效，草稿已保留；请选择原文件夹后继续。'):draft?.scopeUnverified?'旧草稿已保留；保存前需要核对当前主目录文件。':draft && text()!==result.content?'已恢复未保存草稿。':'';
            openExternal.disabled=false;bindAutosave(entry,selected,scope,draft);remember(false);revealActiveFileTab();
            if(Number.isSafeInteger(location.line) && location.line>0) {
                const line=editor.state.doc.line(Math.min(location.line,editor.state.doc.lines)),column=Number.isSafeInteger(location.column) && location.column>0 ? location.column : 1;
                const anchor=Math.min(line.to,line.from+column-1);
                editor.dispatch({selection:{anchor},effects:lib.EditorView.scrollIntoView(anchor,{y:'center'})});
            }
            paintRichFile();if(location.focus!==false){if(entry.sourcePreview)sourceHost.querySelector('summary')?.focus();else if(markdownHost.hidden)editor.focus();else markdownHost.focus();}
            if(!result.diskReadFailed&&!entry.sourcePreview)fileLanguage?.attach(editor);
            if(!expired && !result.diskReadFailed && location.recordRecent!==false && location.focus!==false && !location.afterBranchSwitch)rememberRecentFile(result,{owner:openTargetOwner(),threadId:getConversation()?.id || null,hostId:'local'},selected?.path);
            if(api.status?.capabilities?.project_file_quick_open===true && !directFile(scope) && !result.target && (selected?.path || picked(scope)) && !expired && !result.diskReadFailed && location.recordRecent!==false && location.focus!==false && !location.afterBranchSwitch){
                fileRequest('/quick-open/recent',{method:'POST',body:{path:result.path,...(scope.root_id?selector(scope):{expected_root:selected.path})}},selected,scope).catch(error=>{
                    if(stamp===epoch && ticket===fileRead && navigation===contextKey() && (!scopedViews || identity===identityKey(viewIdentity())))notify?.('文件已打开，最近记录未保存：'+error.message);
                });
            }
            await presentRichFile(location);return true;
        }
        function writeIdentity(value,selected,owner=openTargetOwner()) {
            const path=value.target_absolute_path || value.absolute_path || (value.root || selected?.path || '')+'/'+value.path;
            return JSON.stringify([owner,path.replace(/\\/g,'/').replace(/\/+/g,'/').toLowerCase()]);
        }
        function persistWriteBlock(record,unknown,details=null) {
            if(unknown)fileWriteBlocks.set(record.writeKey,{...details,unknown:true});
            else fileWriteBlocks.delete(record.writeKey);
            if(unknown){const raw=JSON.stringify([...fileWriteBlocks]);try{root.sessionStorage.setItem('890-local-file-unresolved-writes',raw);if(root.sessionStorage.getItem('890-local-file-unresolved-writes')!==raw)throw new Error('写入标记未保存');}catch(error){fileWriteBlocks.delete(record.writeKey);throw new Error('无法保存写入状态，未发送文件保存请求。');}}
            persistDrafts();
        }
        function paintAutosave() {
            const entry=openFiles.get(dirtyKey()),state=entry?.autosave?.state();if(!entry||!state)return;
            const held=fileWriteBlocks.get(entry.autosaveRecord.writeKey),blocked=!!held&&!state.saving;
            const stopped=blocked||['unknown','conflict','stale','error'].includes(state.phase);
            save.disabled=!!file.readOnly||state.saving||stopped||hunkLocked()||!state.dirty;
            save.textContent=blocked?(held.rejection?'保存未被接收':'保存结果未知'):state.saving?'保存中…':state.dirty?'保存':'已保存';
            queryFileOutcome.hidden=!blocked||![2,3].includes(held?.version);queryFileOutcome.disabled=entry.writeQuery===entry.autosaveRecord;
            compareFile.hidden=discardFile.hidden=!stopped;compareFile.disabled=discardFile.disabled=state.saving||entry.writeQuery===entry.autosaveRecord;
            if(blocked)status.textContent=held.receipt?.settled?(held.receipt.state==='saved'?'之前提交的版本已确认保存。当前草稿已保留，请核对磁盘后继续。':'之前的保存已结束，但结果未确认。请核对磁盘并选择要保留的内容。'):'先前保存结果未知，旧写入仍可能完成。草稿已保留，自动保存已暂停。';
            else if(stopped){
                if(state.lastResult?.applied===true&&entry.file.scope_current===false)status.textContent=state.dirty?'之前提交的版本已保存，但目录范围已变化；后续草稿已保留，请重新确认文件范围。':'文件已保存，但目录范围已变化，请重新确认文件范围。';
                else if(entry.file.scopeExpired)status.textContent=directFile(entry.file)?'文件授权已失效，草稿已保留；请重新打开原路径后继续。':'文件夹授权已失效，草稿已保留；请选择原文件夹后继续。';
                else if(entry.file.diskReadFailed)status.textContent='未能读取磁盘文件，已恢复本地草稿。保存前请核对当前磁盘内容。';
                else if(entry.file.scopeUnverified)status.textContent='旧草稿已保留；保存前需要核对当前主目录文件。';
                else if(entry.file.readOnly&&state.dirty)status.textContent='文件现为只读，未保存草稿已保留。';
                else if(entry.autosaveRecord.diskChanged)status.textContent='文件已在别处修改。草稿已保留，保存前请先核对磁盘内容。';
                else status.textContent=state.error || '文件授权或内容已变化，草稿已保留，自动保存已暂停。';
            }
            if(blocked&&held.rejection)status.textContent='此次保存请求未被接受，草稿已保留。请核对磁盘内容，再选择如何继续。';
        }
        function bindAutosave(entry,selected,scope,draft) {
            if(!root.ChatLocalFileAutosave)throw new Error('文件自动保存组件未加载。');
            const files=openFiles,draftStore=drafts,owner=openTargetOwner(),navigation=contextKey(),stamp=epoch,key=entry.key,signature=JSON.stringify(fileScope(entry.file)),readRevision=draft?.revision || entry.file.revision,viewKey=scopedViews?identityKey(boundView?.identity):null;
            if(!entry.file.diskReadFailed && !entry.file.diskChanged && entry.autosaveRecord?.current() && entry.autosaveRecord.signature===signature && entry.autosave.state().revision===readRevision && entry.autosave.state().readOnly===!!entry.file.readOnly && !['stale','unknown','conflict','error'].includes(entry.autosave.state().phase)){entry.discarded=false;entry.autosave.edit(text());return;}
            entry.autosave?.flushDraft();entry.autosave?.invalidate();
            const record={entry,files,draftStore,selected,owner,navigation,stamp,key,signature,diskChanged:!!entry.file.diskChanged||!!draft&&draft.revision!==entry.file.revision,writeKey:writeIdentity(entry.file,selected,owner),recentContext:{owner,threadId:getConversation()?.id || null,hostId:'local'},saved:null};
            record.current=()=>entry.autosaveRecord===record&&getProject()?.id===selected?.id&&getProject()?.path===selected?.path&&(!scopedViews||identityKey(viewIdentity())===viewKey)&&owner===openTargetOwner()&&navigation===contextKey()&&stamp===epoch&&files===openFiles&&files.get(key)===entry&&!entry.stale&&JSON.stringify(fileScope(entry.file))===signature;
            entry.autosaveRecord=record;entry.discarded=false;
            const read={...entry.file,revision:draft?.revision || entry.file.revision};
            const publish=state=>{
                if(!record.current())return;
                const original=entry.file;
                if(record.saved && state.revision===record.saved.revision){entry.file=record.saved;record.saved=null;if(file===original)file=entry.file;}
                const unresolved=state.unresolved||fileWriteBlocks.has(record.writeKey);
                if(state.dirty||unresolved)draftStore.set(key,{content:state.content,savedContent:state.baseContent,revision:state.revision,...fileScope(entry.file),path:entry.file.path,...(unresolved?{unresolved:true}:{}),...(entry.file.scopeUnverified?{scopeUnverified:true}:{})});else draftStore.delete(key);
                if(file===entry.file){if(editor)entry.state=editor.state;remember(false,false);}else renderFileTabs();fileLanguage?.syncDocuments();
            };
            entry.autosave=root.ChatLocalFileAutosave.create({authorityKey:JSON.stringify([owner,navigation,stamp,++autosaveSequence,signature]),read,initialContent:entry.file.readOnly?text():undefined,kind:/\.(md|markdown)$/i.test(entry.file.path)?'markdown':'text',requiresApplied:Boolean(scope.root_id||directFile(scope)),isCurrent:record.current,onChange:publish,onDraft:value=>{if(value===null&&!fileWriteBlocks.has(record.writeKey))draftStore.delete(key);persistDrafts();},sendSave:request=>sendFileSave(record,request),timers:{set:(fn,ms)=>root.setTimeout(fn,ms),clear:id=>root.clearTimeout(id)}});
            entry.autosave.edit(text());
            if(fileWriteBlocks.has(record.writeKey)||entry.file.scopeExpired||entry.file.scopeUnverified||record.diskChanged){entry.autosave.pause();if(!entry.file.diskReadFailed)entry.autosave.invalidate();}
        }
        async function sendFileSave(record,submitted) {
            const run=async()=>{
                const {entry,files,key,selected}=record,original=entry.file;
                if(!record.current()||temporaryFile(original)&&!folders()?.live(original)||original.scope_current===false||original.scopeExpired||original.scopeUnverified||hunkLocked(selected)||branchLocked()||gitWriting||fileWriteBlocks.has(record.writeKey))return {applied:false,scope_current:false,message:'文件授权或工作区已变化，未发送保存请求。'};
                // Only validation before dispatch is known not to have written. Transport failures after this point remain unknown.
                try{if(!original.target)await resolveFileScope(selected,original,{isCurrent:record.current});}catch(error){return {applied:false,scope_current:false,message:error.message};}
                if(!record.current())return {applied:false,scope_current:false,message:'保存前工作区已改变。'};
                if(fileReadTarget?.files===files&&fileReadTarget.key===key)fileRead++;
                let finished;const operation=savePending={files,project:selected,key,result:null,done:new Promise(resolve=>{finished=resolve;})};
                saving=true;updateBranchControls();
                try{
                    let details;try{details=await prepareWriteReceipt(record,submitted,original);if(!record.current())return {applied:false,scope_current:false,message:'保存前工作区已改变。'};persistWriteBlock(record,true,details);}catch(error){return {applied:false,message:error.message};}
                    let result;try{result=await fileRequest(original.target?'/language/target/save':'/file',{method:original.target?'POST':'PUT',...(details?{refreshToken:false}:{}),body:{...(original.target?{target:original.target}:{path:original.path,...selector(original)}),content:submitted.content,revision:submitted.revision,...(details?{write_request:details.write_request}:{})}},selected,original);}catch(error){
                        if(details&&error.status===503&&error.write_receipt){const rejection=checkedRejection(error.write_receipt,details),held=fileWriteBlocks.get(record.writeKey);if(held?.write_request?.id===details.write_request.id)Object.defineProperty(held,'rejection',{value:rejection,enumerable:false});}
                        throw error;
                    }
                    if(details){const receipt=checkedWriteReceipt(result?.write_receipt,details);if(receipt.state!=='saved'||receipt.result_revision!==result.revision||receipt.scope_current!==result.scope_current)throw new Error('保存结果尚未确认，请查询原保存操作。');}
                    scopedResult(result,original);
                    if((original.root_id||directFile(original))&&(result.applied!==true||typeof result.scope_current!=='boolean')||result.path!==original.path||original.target&&result.target!==original.target||result.content!==submitted.content||typeof result.revision!=='string'||!result.revision)throw new Error('保存结果未确认，草稿已保留。');
                    Object.assign(result,fileScope(original));persistWriteBlock(record,false);rememberRecentFile(result,record.recentContext,selected?.path);
                    if(record.current())record.saved=result;operation.result=result;return result;
                }finally{saving=false;if(savePending===operation)savePending=null;finished();if(record.current()){updateBranchControls();fileLanguage?.refreshBlame();}}
            };
            const pending=saveChain.then(run);saveChain=pending.catch(()=>{});return pending;
        }
        async function prepareEntry(entry) {
            if(!entry?.autosave||entry.discarded)return true;
            if(fileWriteBlocks.has(entry.autosaveRecord.writeKey)&&!entry.autosave.state().saving)throw new Error('先前保存结果未知；请保留草稿，或明确放弃草稿并关闭。');
            if(!await entry.autosave.prepare())throw new Error(entry.autosave.state().error || '文件尚未保存；请核对授权或明确放弃草稿。');
            return true;
        }
        async function prepareFiles() {
            remember();const files=openFiles,owner=openTargetOwner(),navigation=contextKey();
            for(const entry of files.values())await prepareEntry(entry);
            if(files!==openFiles||owner!==openTargetOwner()||navigation!==contextKey())throw new Error('文件工作区已改变，草稿已保留。');
            persistDrafts();return true;
        }
        function filesBusy(){return [...openFiles.values()].some(entry=>!entry.discarded&&entry.autosave&&(!entry.autosave.canLeave()||fileWriteBlocks.has(entry.autosaveRecord.writeKey)));}
        function retireAutosaves(){for(const entry of openFiles.values()){entry.autosave?.flushDraft();if(entry.autosave?.state().saving)entry.stale=true;entry.autosave?.invalidate();}persistDrafts();}
        async function discardCurrentFile(){
            const entry=openFiles.get(dirtyKey());if(!entry||entry.autosave?.state().saving)return;
            if(!root.confirm('放弃此文件草稿并关闭？先前保存若结果未知，仍可能稍后写入；此操作不会撤销它。'))return;
            entry.autosave?.discard();entry.discarded=true;drafts.delete(entry.key);persistDrafts();await closeFile(entry.key);
        }
        async function saveFile() {
            remember(false,false);const entry=openFiles.get(dirtyKey());if(!entry?.autosave)return;
            if(fileWriteBlocks.has(entry.autosaveRecord.writeKey)&&!entry.autosave.state().saving)throw new Error('先前保存结果未知，不能再次发送写入。');
            const saved=await entry.autosave.save(),state=entry.autosave.state();
            if(!saved&&!(state.lastResult?.applied===true&&entry.file.scope_current===false))throw new Error(state.error || '文件尚未保存，草稿已保留。');
            paintAutosave();return entry.file;
        }
        function writeEpochParts(value){const match=typeof value==='string'&&/^([a-f0-9]{32}):([1-9][0-9]*)$/.exec(value);if(!match)return null;const ordinal=Number(match[2]);return Number.isSafeInteger(ordinal)?{nonce:match[1],ordinal}:null;}
        function writeRoute(original,selected){
            const action=original.target?'/language/target/save':'/file';
            const path=directFile(original)?'/file-scopes/files/'+encodeURIComponent(original.scope_id)+action:picked(original)?original.target?'/file-scopes/language/target/save':'/file-scopes/'+encodeURIComponent(original.scope_id)+'/workspace/file':'/projects/'+encodeURIComponent(selected.id)+'/workspace'+action;
            return [original.target?'POST':'PUT','/api/local-agent'+path];
        }
        function validWriteRuntime(value){return typeof value==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(value);}
        function checkedEpochStatus(value,held,status=null){
            const old=writeEpochParts(held.write_request.epoch),next=writeEpochParts(value?.current_write_epoch);
            if(value?.proof_kind==='prior_runtime_drain'){
                const live=writeEpochParts(status?.local_file_write_epoch);
                if(!old||!next||!live||old.nonce===next.nonce||live.nonce!==next.nonce||live.ordinal<next.ordinal||value.write_epoch!==held.write_request.epoch||value.state!=='drained'||value.settled!==true||!validWriteRuntime(held.write_runtime_instance)||value.previous_runtime_instance!==held.write_runtime_instance||!validWriteRuntime(value.current_runtime_instance)||value.current_runtime_instance===held.write_runtime_instance||status?.capabilities?.local_file_write_restart_proofs!==true||status.local_file_write_runtime_instance!==value.current_runtime_instance||Object.keys(value).sort().join(',')!=='current_runtime_instance,current_write_epoch,previous_runtime_instance,proof_kind,settled,state,write_epoch')throw new Error('之前保存是否结束仍未确认，草稿已保留。');
                return Object.freeze({state:'drained',settled:true,applied:null});
            }
            if(!old||!next||old.nonce!==next.nonce||old.ordinal>=next.ordinal||value?.write_epoch!==held.write_request.epoch||value.state!=='drained'||value.settled!==true||Object.keys(value).sort().join(',')!=='current_write_epoch,settled,state,write_epoch')throw new Error('之前保存是否结束仍未确认，草稿已保留。');
            return Object.freeze({state:'drained',settled:true,applied:null});
        }
        function checkedRejection(value,held){
            const keys=['request_id','write_epoch','client_scope','request_route','source_revision','submitted_content_sha256','accepted','settled','applied','state','reason'];
            if(value?.request_id!==held.write_request.id||value?.write_epoch!==held.write_request.epoch||value?.source_revision!==held.source_revision||value?.submitted_content_sha256!==held.submitted_content_sha256||value?.accepted!==false||value?.settled!==true||value?.applied!==false||value?.state!=='not_accepted'||!['receipt_limit','service_closing','epoch_closed'].includes(value.reason)||!Array.isArray(value.request_route)||value.request_route.length!==2||value.request_route.some((part,i)=>part!==held.request_route?.[i])||!value.client_scope||Object.keys(value.client_scope).length!==3||['client_id','page_id','view_id'].some(key=>value.client_scope[key]!==held.write_request.client_scope[key])||Object.keys(value).length!==keys.length||Object.keys(value).some(key=>!keys.includes(key)))throw new Error('保存拒绝回执不匹配，草稿仍然保留。');
            return Object.freeze({...value});
        }
        async function prepareWriteReceipt(record,submitted,original) {
            if(api.status?.capabilities?.local_file_write_outcomes!==true)return null;
            const status=await api.refresh(),writeEpoch=status?.local_file_write_epoch;
            if(status?.capabilities?.local_file_write_outcomes!==true||!writeEpochParts(writeEpoch)||status.local_file_write_admission!=='open')throw new Error('保存状态服务尚未就绪，未发送保存请求。');
            const runtime=status.capabilities.local_file_write_restart_proofs===true?status.local_file_write_runtime_instance:null;
            if(status.capabilities.local_file_write_restart_proofs===true&&!validWriteRuntime(runtime))throw new Error('保存服务身份尚未就绪，未发送保存请求。');
            let client;
            if(temporaryFile(original))client=folders().authorization(original).client_scope;
            else {
                const session=root.StudioSession;await session?.ready;
                if(!session?.identityOwned||!session.clientId||!session.pageId)throw new Error('文件视图身份尚未就绪，未发送保存请求。');
                client=record.writeClient ||= {client_id:session.clientId,page_id:session.pageId,view_id:root.crypto.randomUUID()};
            }
            if(!client||Object.keys(client).length!==3||['client_id','page_id','view_id'].some(key=>typeof client[key]!=='string'||!/^[A-Za-z0-9_.-]{1,100}$/.test(client[key])))throw new Error('文件视图身份无效，未发送保存请求。');
            const bytes=new TextEncoder().encode(submitted.content),hash=[...new Uint8Array(await root.crypto.subtle.digest('SHA-256',bytes))].map(value=>value.toString(16).padStart(2,'0')).join('');
            return {version:3,owner:record.owner,...(runtime?{write_runtime_instance:runtime}:{}),request_route:writeRoute(original,record.selected),write_request:{id:root.crypto.randomUUID(),epoch:writeEpoch,client_scope:{...client}},source_revision:submitted.revision,submitted_content_sha256:hash};
        }
        function checkedWriteReceipt(value,held) {
            const pending=value?.state==='pending',saved=value?.state==='saved',unknown=value?.state==='unknown';
            if(!held?.write_request||value?.request_id!==held.write_request.id||value?.write_epoch!==held.write_request.epoch||value?.accepted!==true||value.source_revision!==held.source_revision||value.submitted_content_sha256!==held.submitted_content_sha256||!(pending||saved||unknown)||value.settled!==(saved||unknown)||value.applied!==(saved?true:null)||saved&&(typeof value.result_revision!=='string'||!value.result_revision||typeof value.scope_current!=='boolean'))throw new Error('保存结果回执不匹配，草稿仍然保留。');
            const keys=['request_id','write_epoch','accepted','settled','applied','state','source_revision','submitted_content_sha256',...(saved?['result_revision','scope_current']:[])];
            if(Object.keys(value).length!==keys.length||Object.keys(value).some(key=>!keys.includes(key)))throw new Error('保存结果回执无效，草稿仍然保留。');
            return Object.freeze({...value});
        }
        async function queryFileWrite() {
            const entry=openFiles.get(dirtyKey()),record=entry?.autosaveRecord,held=record&&fileWriteBlocks.get(record.writeKey);
            if(!record||entry.writeQuery===record||![2,3].includes(held?.version)||held.owner!==openTargetOwner()||!held.write_request)return;
            const files=openFiles,owner=openTargetOwner(),navigation=contextKey(),stamp=epoch;
            const current=()=>files===openFiles&&files.get(entry.key)===entry&&entry.autosaveRecord===record&&fileWriteBlocks.get(record.writeKey)===held&&owner===openTargetOwner()&&navigation===contextKey()&&stamp===epoch;
            entry.writeQuery=record;paintAutosave();
            try {
                await api.refresh();
                if(!current())return;
                const query=new URLSearchParams({write_epoch:held.write_request.epoch,request_id:held.write_request.id,...held.write_request.client_scope});
                const result=await api.call('/file-writes/outcome?'+query,{refreshToken:false});
                if(!current())return;
                const status=result?.write_receipt===null&&result.epoch_status?.proof_kind==='prior_runtime_drain'?await api.refresh():null;
                if(!current())return;const receipt=result?.write_receipt===null?checkedEpochStatus(result.epoch_status,held,status):checkedWriteReceipt(result?.write_receipt,held);
                Object.defineProperty(held,'receipt',{value:receipt,writable:true,configurable:true,enumerable:false});
            }catch(error){if(current())notify?.('保存结果仍未确认，草稿已保留。'+(error?.message || ''));}
            finally{if(entry.writeQuery===record)entry.writeQuery=null;if(current())paintAutosave();}
        }
        async function showConflict(original,selected,stamp,verifyScope=false) {
            const path=original.path,key=fileKey(original,selected),owner=openTargetOwner(),navigation=contextKey(),held=fileWriteBlocks.get(writeIdentity(original,selected));
            const writable=()=>!held||held.receipt?.settled===true||held.rejection?.state==='not_accepted';
            const files=openFiles,entry=files.get(key),record=entry?.autosaveRecord;
            const current=()=>dialog.open&&files===openFiles&&files.get(key)===entry&&entry?.autosaveRecord===record&&stamp===epoch&&owner===openTargetOwner()&&navigation===contextKey()&&file===original&&fileWriteBlocks.get(writeIdentity(original,selected))===held;
            const dialog=make('dialog','pw-conflict');dialog.setAttribute('aria-label','文件保存冲突');
            const note=make('p','',''),local=text();dialog.append(make('h3','','核对文件内容'),note);
            const latest=make('pre','pw-diff','正在读取…');dialog.append(latest);const actions=make('div','pw-toolbar');actions.append(act('保留草稿并关闭',()=>{dialog.close();dialog.remove();}));dialog.append(actions);doc.body.append(dialog);dialog.showModal();dialog.addEventListener('close',()=>dialog.remove());
            try{
                if(!writable()){
                    note.textContent='正在核对之前的保存结果…';
                    await queryFileWrite();
                    if(!current())return;
                }
                note.textContent=writable()?'草稿仍然保留。请查看磁盘上的最新内容，再决定如何继续。':'之前的保存尚未确认结束，此处仅供比较，不能重新写入。';
                const value=await (original.target?fileRequest('/language/target/read',{method:'POST',body:{target:original.target}},selected,original):fileRequest('/file?path='+encodeURIComponent(path)+queryScope(original),undefined,selected,original));
                if(!current())return;scopedResult(value,original);if(value.path!==original.path||original.target&&value.target!==original.target)throw new Error('文件身份已变化。');
                if(text()!==local){latest.textContent='草稿内容已变化，请关闭后重新核对。';return;}
                const review=fileConflictReview(entry.autosave?.state().baseContent??original.content,local,value.content),preview=fileConflictDiff(review.oldContent,review.newContent);
                latest.setAttribute('aria-label','文件更改，左列原行号，右列新行号');latest.tabIndex=-1;
                if(preview===null)latest.textContent='更改内容过大，无法预览差异。';else {
                    renderUnifiedDiff(latest,preview,doc,null,null,fileConflictRows(review.oldContent,review.newContent));
                    let wrapped=false;try{wrapped=root.localStorage?.getItem('wrapCodeDiff.2')==='true';}catch(_){}
                    const wrap=act('',()=>{wrapped=!wrapped;try{root.localStorage?.setItem('wrapCodeDiff.2',String(wrapped));}catch(_){}refreshWrap();});
                    wrap.classList.add('pw-conflict-wrap');
                    const refreshWrap=()=>{latest.classList.toggle('is-wrapped',wrapped);const label=wrapped?'关闭自动换行':'启用自动换行';wrap.innerHTML=wrapped?"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 16 16\" width=\"16\" height=\"16\" aria-hidden=\"true\"><path d=\"M12.6665 2.14111C12.9565 2.14111 13.1919 2.37655 13.1919 2.6665V13.3335C13.1917 13.6233 12.9563 13.8579 12.6665 13.8579C12.3767 13.8579 12.1413 13.6233 12.1411 13.3335V2.6665C12.1411 2.37655 12.3766 2.14111 12.6665 2.14111Z\" fill=\"currentColor\"/> <path d=\"M7.1665 4.80811C8.10467 4.80811 8.90555 5.09138 9.47803 5.61182C10.0534 6.13492 10.3578 6.86284 10.3579 7.6665C10.3579 8.60869 10.0708 9.36291 9.45752 9.86475C8.93889 10.2891 8.25432 10.4769 7.49561 10.5171L7.1665 10.5249H4.43506L5.37158 11.4624C5.57632 11.6674 5.5763 11.9996 5.37158 12.2046C5.16663 12.4095 4.83444 12.4094 4.62939 12.2046L2.92529 10.5015C2.64875 10.2249 2.64891 9.77615 2.92529 9.49951L4.62939 7.79541C4.8344 7.59085 5.16668 7.59068 5.37158 7.79541C5.57627 8.00032 5.57613 8.33261 5.37158 8.5376L4.43506 9.4751H7.1665L7.44678 9.46826C8.07224 9.43437 8.50902 9.28417 8.79248 9.05225C9.09578 8.80408 9.30811 8.39088 9.30811 7.6665C9.30803 7.13714 9.11307 6.69828 8.77197 6.38818C8.42778 6.07532 7.89496 5.85889 7.1665 5.85889H3.1665C2.87655 5.85889 2.64111 5.62345 2.64111 5.3335C2.64111 5.04355 2.87655 4.80811 3.1665 4.80811H7.1665Z\" fill=\"currentColor\"/></svg>":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 16 16\" width=\"16\" height=\"16\" aria-hidden=\"true\"><path d=\"M8 10.4746C8.28995 10.4746 8.52539 10.7101 8.52539 11V14C8.52539 14.2899 8.28995 14.5254 8 14.5254C7.71005 14.5254 7.47461 14.2899 7.47461 14V11C7.47461 10.7101 7.71005 10.4746 8 10.4746Z\" fill=\"currentColor\"/> <path d=\"M10.3389 4.96191C10.5438 4.7572 10.8761 4.75717 11.0811 4.96191L13.665 7.5459C13.9155 7.7964 13.9154 8.20252 13.665 8.45312L11.0811 11.0371C10.876 11.2421 10.5439 11.2421 10.3389 11.0371C10.1342 10.8321 10.134 10.4998 10.3389 10.2949L12.1074 8.52539H2.66699C2.37704 8.52539 2.1416 8.28995 2.1416 8C2.1416 7.71005 2.37704 7.47461 2.66699 7.47461H12.1094L10.3389 5.7041C10.134 5.49906 10.1339 5.16687 10.3389 4.96191Z\" fill=\"currentColor\"/> <path d=\"M8 1.47461C8.28995 1.47461 8.52539 1.71005 8.52539 2V5C8.52539 5.28995 8.28995 5.52539 8 5.52539C7.71005 5.52539 7.47461 5.28995 7.47461 5V2C7.47461 1.71005 7.71005 1.47461 8 1.47461Z\" fill=\"currentColor\"/></svg>";wrap.title=label;wrap.setAttribute('aria-label',label);wrap.setAttribute('aria-pressed',String(wrapped));};
                    refreshWrap();actions.append(wrap);
                }
                if(!writable())return;
                const apply=async action=>{
                    if(!current()||temporaryFile(original)&&!folders()?.live(original))return;
                    if(text()!==local){latest.textContent='草稿内容已变化，请关闭后重新核对。';return;}
                    const chosen=action==='reject'?review.oldContent:review.newContent,useDisk=chosen===value.content;
                    if(!useDisk&&!verifyScope)return;
                    const entry=openFiles.get(key);if(!entry)return;
                    if(held)persistWriteBlock(entry.autosaveRecord,false);
                    if(useDisk){drafts.delete(key);persistDrafts();dialog.close();dialog.remove();clearEditor(false);await openFile(path,true,{...fileScope(original),reload:true});if(action==='edit'&&files===openFiles&&stamp===epoch&&owner===openTargetOwner()&&navigation===contextKey()&&file?.path===path)editor?.focus();return;}
                    const content=text(),permission=value.readOnly&&value.readOnlyReason!=='size';file={...original,...value,readOnly:!!permission||!!original.readOnly,readOnlyReason:permission?value.readOnlyReason:original.readOnlyReason,scopeUnverified:false,diskReadFailed:false,diskChanged:false};entry.file=file;entry.stale=false;
                    const lib=root.WorkspaceLibraries;editor.dispatch({effects:entry.readOnlyCompartment.reconfigure([lib.EditorState.readOnly.of(!!file.readOnly),lib.EditorView.editable.of(!file.readOnly)])});
                    drafts.set(key,{content,revision:value.revision,...fileScope(file),path:file.path});
                    bindAutosave(entry,selected,fileScope(file),drafts.get(key));remember(false);dialog.close();dialog.remove();if(action==='edit')editor?.focus();
                };
                const edit=act('编辑',()=>apply('edit')),reject=act('拒绝',()=>apply('reject')),accept=act('接受',()=>apply('accept'));
                edit.disabled=(review.newContent===local?!!original.readOnly:!!value.readOnly)||!verifyScope;reject.disabled=review.oldContent!==value.content&&!verifyScope;accept.disabled=review.newContent!==value.content&&!verifyScope;
                reject.classList.add('pw-conflict-reject');accept.classList.add('pw-conflict-accept');actions.append(edit,reject,accept);
                latest.addEventListener('dblclick',()=>{if(!edit.disabled)apply('edit');});latest.addEventListener('pointerdown',()=>latest.focus({preventScroll:true}));
            }catch(error){if(current())latest.textContent=error.message;}
        }
        const gitToolbar=make('div','pw-toolbar'), gitBranch=make('span','pw-location'), gitList=make('div','pw-git-list'), diff=make('pre','pw-diff');diff.tabIndex=0;let legacyGitWrites=[];
        diff.setAttribute('aria-label','文件差异，左列原行号，右列新行号');
        const commitDrafts=new Map();let commitContext=null,commitGeneration=null,commitDraftVersion=0;
        const commitPreference='890-git-include-unstaged-changes',commitSelection=make('label','pw-commit-selection'),commitInclude=make('input','pw-commit-include-unstaged');commitInclude.type='checkbox';commitInclude.checked=true;
        try{commitInclude.checked=root.localStorage?.getItem(commitPreference)!=='false';}catch(_){}
        commitSelection.append(commitInclude,make('span','','包含未暂存的更改'));
        commitInclude.addEventListener('change',()=>{if(commitInclude.disabled)return;cancelCommitGeneration();try{root.localStorage?.setItem(commitPreference,String(commitInclude.checked));}catch(_){}updateBranchControls();});
        const commitMessage=make('textarea','pw-commit-message');commitMessage.rows=3;commitMessage.placeholder='提交说明';commitMessage.setAttribute('aria-label','提交说明');
        const commit=act('提交…',openCommitDialog);commit.setAttribute('aria-haspopup','dialog');
        const commitDialog=make('dialog','pw-commit-dialog'),commitHeading=make('h3','','创建本地提交'),commitNote=make('p','pw-hint'),commitError=make('p','pw-commit-error');commitHeading.id='pw-commit-heading';commitDialog.setAttribute('aria-labelledby',commitHeading.id);commitError.setAttribute('role','status');
        const commitActions=make('div','pw-toolbar'),commitCancel=act('取消',()=>closeCommitDialog(true)),commitConfirm=act('提交暂存的更改',submitCommit),commitPush=act('提交并推送',()=>startPush(true));commitPush.className+=' pw-commit-push';const commitGenerate=act('生成提交说明',generateCommitMessage),commitStop=act('停止生成',()=>cancelCommitGeneration());commitGenerate.className+=' pw-commit-generate';commitGenerate.title='使用当前模型的默认思考强度';commitStop.className+=' pw-commit-stop';commitActions.append(commitGenerate,commitStop,commitCancel,commitConfirm,commitPush);commitDialog.append(commitHeading,commitNote,commitMessage,commitSelection,commitError,commitActions);doc.body.append(commitDialog);
        const commitNewBranch=make('input','pw-commit-new-branch');commitNewBranch.setAttribute('aria-label','提交时新建分支');commitNewBranch.placeholder='新分支（可选，留空使用当前分支）';commitDialog.insertBefore(commitNewBranch,commitMessage);
        let commitBranchPreview=null,commitBranchRead=0;
        commitNewBranch.addEventListener('input',()=>{commitBranchRead++;commitBranchPreview=null;commitDraftVersion++;cancelCommitGeneration();updateBranchControls();});
        commitNewBranch.addEventListener('change',()=>refreshCommitBranch());
        async function refreshCommitBranch(){const context=commitContext,name=commitNewBranch.value.trim(),ticket=++commitBranchRead;commitBranchPreview=null;updateBranchControls();if(!name || !currentCommit(context))return;try{const result=await request('/git/push-status?new_branch='+encodeURIComponent(name),{refreshToken:false},context.project);if(ticket!==commitBranchRead || !currentCommit(context) || context!==commitContext || name!==commitNewBranch.value.trim())return;commitBranchPreview={name,...result};commitError.textContent='将从当前 HEAD 创建新分支，保留已有文件更改。';}catch(error){if(ticket===commitBranchRead && currentCommit(context))commitError.textContent=error.message;}finally{updateBranchControls();}}
        commitMessage.addEventListener('input',()=>{commitDraftVersion++;rememberCommitDraft();updateBranchControls();});
        commitDialog.addEventListener('cancel',event=>{event.preventDefault();closeCommitDialog(true);});
        commitDialog.addEventListener('click',event=>{if(event.target!==commitDialog)return;const rect=commitDialog.getBoundingClientRect();if(event.clientX<rect.left || event.clientX>rect.right || event.clientY<rect.top || event.clientY>rect.bottom)closeCommitDialog(true);});
        function commitDraftKey(selected=project){const path=String(selected?.path || selected?.id || '').replace(/\\/g,'/').replace(/\/$/,'');return /^(?:[a-z]:|\/\/)/i.test(path)?path.toLowerCase():path;}
        function rememberCommitDraft(){if(project)commitDrafts.set(commitDraftKey(),commitMessage.value);}
        function restoreCommitDraft(){commitMessage.value=commitDrafts.get(commitDraftKey()) || '';}
        function currentCommit(context){return context && context.navigation===contextKey() && context.project.id===getProject()?.id && context.project.path===getProject()?.path;}
        function closeCommitDialog(focus){closePrDialog(false);if(pushActive?.context===commitContext && pushActive?.result?.state==='running')stopPush();cancelCommitGeneration();if(!commitDialog.open)return;const previous=commitContext;rememberCommitDraft();commitContext=null;commitDialog.close();if(focus && currentCommit(previous) && !panel.hidden)commit.focus();}
        function canIncludeCommit(){return api.status?.capabilities?.workspace_git_commit_include_unstaged===true;}
        function commitEntries(include=canIncludeCommit() && commitInclude.checked){return (gitStatus?.entries || []).filter(entry=>include?entry.index_status!=='!':![' ','?','!'].includes(entry.index_status));}
        function openCommitDialog(){
            if(commit.disabled || !gitStatus?.revision || !project || panel.hidden)return;
            commitContext={project:{...project},owner:openTargetOwner(),navigation:contextKey(),revision:gitStatus.revision,key:commitDraftKey()};commitError.textContent='';
            try{commitInclude.checked=root.localStorage?.getItem(commitPreference)!=='false';}catch(_){}
            commitNewBranch.value='';commitBranchPreview=null;commitBranchRead++;updateBranchControls();commitDialog.showModal();commitMessage.focus();
        }
        function cancelCommitGeneration(){const active=commitGeneration;commitGeneration=null;active?.controller.abort();if(active && commitContext===active.context)commitError.textContent='已停止生成，草稿已保留。';updateBranchControls();}
        async function generateCommitMessage(){
            updateBranchControls();const context=commitContext,selection=getGenerationContext();if(commitGenerate.disabled || !currentCommit(context) || context.owner!==openTargetOwner() || !selection)return;
            const active={context,selection:JSON.stringify(selection),version:commitDraftVersion,controller:new root.AbortController()};commitGeneration=active;
            const current=()=>commitGeneration===active && commitContext===context && currentCommit(context) && context.owner===openTargetOwner() && commitDialog.open && JSON.stringify(getGenerationContext())===active.selection;
            commitError.textContent='正在生成提交说明…';updateBranchControls();
            try{const result=await request('/git/commit-message',{method:'POST',refreshToken:false,signal:active.controller.signal,body:{...selection,revision:context.revision,include_unstaged:canIncludeCommit() && commitInclude.checked,instructions:root.AgentSettings?.get().git_commit_instructions || '',draft:commitMessage.value}},context.project);
                if(!current())return;
                if(result?.revision!==context.revision || result.model!==selection.model || typeof result.message!=='string' || !result.message.trim() || result.message.length>4000)throw new Error('提交说明结果未能确认，草稿已保留。');
                if(commitDraftVersion===active.version){commitMessage.value=result.message.trim();rememberCommitDraft();commitError.textContent='提交说明已生成，可修改后提交。';return true;}
                else commitError.textContent='已保留你手动修改的草稿，生成结果未覆盖。';
            }catch(error){if(current() && error.name!=='AbortError')commitError.textContent=error.message || '生成失败，草稿已保留。';}
            finally{if(commitGeneration===active){if(!current() && commitContext===context && currentCommit(context) && context.owner===openTargetOwner())commitError.textContent='生成期间模型选择已改变，草稿已保留。';commitGeneration=null;updateBranchControls();}}
        }
        async function prepareCommitMessage(context){
            if(commitMessage.value.trim())return true;
            const selection=JSON.stringify(getGenerationContext());
            return await generateCommitMessage()===true && commitContext===context && currentCommit(context) && context.owner===openTargetOwner() && JSON.stringify(getGenerationContext())===selection && Boolean(commitMessage.value.trim());
        }
        async function submitCommit(){
            const context=commitContext;if(!currentCommit(context))return;updateBranchControls();if(commitConfirm.disabled)return;
            if(commitNewBranch.value.trim())return startPush(true,false);
            if(!await prepareCommitMessage(context))return;updateBranchControls();if(commitConfirm.disabled || !currentCommit(context))return;
            rememberCommitDraft();const value=commitMessage.value;commitError.textContent='';
            try {if(await gitMutation('/git/commit',{message:value.trim(),...(canIncludeCommit()?{include_unstaged:commitInclude.checked}:{})},true,{...context,value}) && commitContext===context)closeCommitDialog(true);}
            catch(error){if(currentCommit(context)){if(commitContext===context)commitError.textContent=error.message;else report(error);}}
        }
        const branchPanel=make('details','pw-git-branches'),branchSummary=make('summary','','本地分支'),branchTools=make('div','pw-toolbar'),branchSelect=make('select','pw-branch-select');branchSelect.setAttribute('aria-label','本地分支');
        const switchBranch=act('切换分支',()=>runBranchAction('switch',branchSelect.value)),branchName=make('input','pw-branch-name');branchName.placeholder='新分支名称';branchName.setAttribute('aria-label','新分支名称');
        const createBranch=act('创建分支',()=>runBranchAction('branches',branchName.value.trim())),branchNote=make('p','pw-hint');
        const createCheckout=act('创建并切换',startCheckout);createCheckout.className+=' pw-create-checkout';
        async function startCheckout(){if(createCheckout.disabled)return;const name=branchName.value.trim(),selected={...project},navigation=contextKey();branchWriting='checking';updateBranchControls();let preview;try{preview=await request('/git/push-status?new_branch='+encodeURIComponent(name),{refreshToken:false},selected);}finally{branchWriting='';updateBranchControls();}if(navigation!==contextKey() || selected.id!==project?.id || selected.path!==project?.path || branchName.value.trim()!==name)return;return startPush(false,false,{name,...preview});}
        let branchDraft=null,branchDraftScope=null;
        function updateBranchSuggestion(){
            const scope=JSON.stringify([project?.id,project?.path,contextKey(),getConversation()?.id]);if(scope!==branchDraftScope){branchDraftScope=scope;branchDraft=null;}
            if(branchDraft!==null){branchName.value=branchDraft;return;}
            const prefix=(root.AgentSettings?.get().git_branch_prefix ?? 'codex/').trim(),title=getConversation()?.title || '';
            branchName.value=prefix+title.trim().toLowerCase().split(/\s+/).slice(0,5).map(word=>word.replace(/[^a-z0-9]/g,'')).filter(Boolean).join('-');
        }
        branchSelect.addEventListener('change',updateBranchControls);branchName.addEventListener('input',()=>{branchDraft=branchName.value;updateBranchControls();});root.addEventListener('agent-settings-change',updateBranchControls);branchTools.append(branchSelect,switchBranch,branchName,createBranch,createCheckout);branchPanel.append(branchSummary,branchTools,branchNote);
        const history=make('details','pw-git-history'),historyList=make('ol','pw-commit-list'),historyStatus=make('p','pw-hint'),historyMore=act('加载更多提交',()=>loadHistory(true));historyMore.hidden=true;
        const historySummary=make('summary','','提交历史');history.append(historySummary,historyStatus,historyList,historyMore);history.addEventListener('toggle',()=>{if(history.open && !gitPanelContext)loadHistory().catch(error=>historyStatus.textContent=error.message);});
        let pushStatus=null,pushRead=0,pushActive=null;const pushRecords=new Map(),pushStorageKey='890-project-push-actions';
        try{for(const saved of JSON.parse(root.sessionStorage.getItem(pushStorageKey) || '[]'))if(typeof saved?.owner==='string' && typeof saved.id==='string' && /^[A-Za-z0-9_-]{16,80}$/.test(saved.id) && typeof saved.project?.id==='string' && typeof saved.project.path==='string' && typeof saved.commit==='boolean'){
            const key=JSON.stringify([saved.owner,saved.project.id,saved.project.path]),record={...saved,key,result:{...saved.result,state:'unknown',commit_state:saved.result?.commit_state==='completed'?'completed':saved.commit?'unknown':'not_applicable',message:'上次操作结果尚未确认，请核对原操作回执，不要重复提交。'}};pushRecords.set(key,record);
            if(saved.owner===openTargetOwner() && saved.commit && typeof saved.draftKey==='string' && typeof saved.draft==='string')commitDrafts.set(saved.draftKey,saved.draft);
        }}catch(_){}
        const pushButton=act('推送',()=>startPush(false)),pushStop=act('停止推送',stopPush),pushCheck=act('核对操作回执',checkPush),pushAbandon=act('停止核对，按当前状态继续',abandonPush);pushAbandon.className+=' pw-push-abandon';pushAbandon.title='仅停止核对，不撤销或重做任何提交和推送。';pushButton.className+=' pw-git-push';pushStop.className+=' pw-push-stop';pushCheck.className+=' pw-push-check';
        const pushNotice=make('div','pw-hint pw-push-notice');pushNotice.setAttribute('role','status');sections.git.append(pushNotice);
        const gitActions=make('div','pw-git-actions'),gitMenuButton=act('⋯',showGitMenu);gitMenuButton.setAttribute('aria-label','Git 操作');gitMenuButton.setAttribute('aria-haspopup','menu');gitMenuButton.setAttribute('aria-expanded','false');
        const prButton=act('创建 PR…',openPrDialog);prButton.className+=' pw-git-pr';prButton.disabled=true;prButton.setAttribute('aria-haspopup','dialog');
        gitActions.append(act('刷新',loadGit),commit,pushButton,pushStop,pushCheck,pushAbandon,prButton,gitMenuButton);gitToolbar.append(gitBranch,gitActions);
        const prRecords=new Map(),prStorage='890-project-pr-actions';let prContext=null,prStatus=null,prActive=null;
        try{for(const saved of JSON.parse(root.sessionStorage.getItem(prStorage)||'[]'))if(typeof saved?.owner==='string' && typeof saved.project?.id==='string' && typeof saved.project?.path==='string'){
            const key=JSON.stringify([saved.owner,saved.project.id,saved.project.path]);prRecords.set(key,{...saved,key,version:0,...(['running','unknown'].includes(saved.result?.state)?{result:{...saved.result,state:'unknown',recoverable:false,message:'上次 PR 操作结果未确认，请核对原回执，不要重新创建。'}}:{})});
        }}catch(_){}
        const prDialog=make('dialog','pw-pr-dialog'),prHeading=make('h3','','创建 PR'),prInfo=make('p','pw-hint'),prError=make('p','pw-commit-error'),prTitle=make('input','pw-pr-title'),prBody=make('textarea','pw-commit-message pw-pr-body'),prMessage=make('textarea','pw-commit-message pw-pr-message'),prAction=make('select','pw-pr-action'),prDraft=make('input'),prInclude=make('input');
        prDialog.setAttribute('aria-label','创建 PR');prError.setAttribute('role','status');prTitle.setAttribute('aria-label','PR 标题');prTitle.maxLength=256;prTitle.placeholder='PR 标题';prBody.setAttribute('aria-label','PR 正文');prBody.maxLength=16000;prBody.rows=6;prBody.placeholder='PR 正文';prMessage.setAttribute('aria-label','PR 流程提交说明');prMessage.maxLength=4000;prMessage.rows=2;prMessage.placeholder='提交说明';prAction.setAttribute('aria-label','PR 操作阶段');
        const prOptions={};for(const [value,label]of [['create','创建 PR'],['push','推送并创建 PR'],['commit-push','提交、推送并创建 PR']]){const option=make('option','',label);option.value=value;prOptions[value]=option;prAction.append(option);}
        prDraft.type=prInclude.type='checkbox';prDraft.setAttribute('aria-label','草稿 PR');prInclude.setAttribute('aria-label','PR 包含未暂存更改');const draftLabel=make('label','pw-commit-selection'),includeLabel=make('label','pw-commit-selection');draftLabel.append(prDraft,make('span','','草稿 PR'));includeLabel.append(prInclude,make('span','','包含未暂存的更改'));
        const prGenerate=act('生成空白说明',()=>generatePr()),prSubmit=act('创建 PR',submitPr),prStop=act('停止',()=>prActive?.controller.abort()),prCheck=act('核对 PR 回执',checkPr),prAbandon=act('停止核对，按当前状态继续',abandonPr),prClose=act('关闭',()=>closePrDialog(true)),prLink=make('a','pw-pr-link','打开远程页面'),prActions=make('div','pw-toolbar');prLink.target='_blank';prLink.rel='noopener noreferrer';prLink.hidden=true;prGenerate.title='使用当前模型的默认思考强度；仅补空白字段。';prActions.append(prGenerate,prStop,prCheck,prAbandon,prClose,prSubmit);
        const prView=act('查看 PR',()=>displayPr('view')),prSummary=make('section','pw-pr-summary');
        prSummary.setAttribute('aria-label','PR 摘要');prView.hidden=true;prSummary.hidden=true;
        function prDesktop(){try{return (root.WorkbenchDesktop || root.parent?.WorkbenchDesktop)?.kind==='electron';}catch(_){return false;}}
        prLink.textContent='在浏览器中打开';prLink.addEventListener('click',event=>{
            if(prDesktop()){
                event.preventDefault();if(prStatus?.can_open_browser===true)void displayPr('open-browser');
            }
        });
        prDialog.append(prHeading,prInfo,prAction,prTitle,prBody,prMessage,includeLabel,draftLabel,prError,prView,prLink,prSummary,prActions);doc.body.append(prDialog);prDialog.addEventListener('cancel',event=>{event.preventDefault();closePrDialog(true);});
        const prNewBranch=make('input','pw-pr-new-branch');prNewBranch.setAttribute('aria-label','PR 新分支');prNewBranch.placeholder='新分支（可选，留空使用当前分支）';prDialog.insertBefore(prNewBranch,prAction);
        prNewBranch.addEventListener('input',()=>{prActive?.controller.abort();prStatus=null;savePr();});
        prNewBranch.addEventListener('change',()=>refreshPr(prContext));
        function prRecord(){return prRecords.get(pushKey());}
        function persistPr(){root.sessionStorage.setItem(prStorage,JSON.stringify([...prRecords.values()].map(({context,controller,version,...record})=>record)));}
        function currentPr(context){return context && prContext===context && currentCommit(context) && context.owner===openTargetOwner() && prDialog.open;}
        function savePr(){const record=prContext?.record;if(!record)return;Object.assign(record,{title:prTitle.value,body:prBody.value,message:prMessage.value,action:prAction.value,is_draft:prDraft.checked,include_unstaged:prInclude.checked,new_branch:prNewBranch.value.trim()});record.version++;try{persistPr();}catch(_){prError.textContent='草稿暂时无法保存；提交前必须能保存操作标识。';}updatePr();}
        for(const input of [prTitle,prBody,prMessage])input.addEventListener('input',savePr);
        for(const input of [prAction,prDraft,prInclude])input.addEventListener('change',()=>{prActive?.controller.abort();savePr();});
        function closePrDialog(focus=false){const context=prContext;prActive?.controller.abort();prContext=null;if(prDialog.open)prDialog.close();if(focus && currentCommit(context) && !panel.hidden)prButton.focus();}
        function unresolvedCheckout(){const record=pushRecord();return Boolean((record?.new_branch || ['running','unknown'].includes(record?.result?.branch_state)) && ['running','unknown'].includes(record?.result?.state));}
        function updatePr(){
            const record=prContext?.record,pending=['running','unknown'].includes(record?.result?.state),working=Boolean(prActive || gitWriting),combined=prAction.value==='commit-push';
            prButton.hidden=api.status?.capabilities?.workspace_git_pull_request!==true;prButton.disabled=Boolean(!gitStatus?.revision || branchWriting || gitWriting || saving || hunkLocked() || unresolvedCheckout());prGenerate.disabled=working || pending || !prStatus?.available || !getGenerationContext();prGenerate.hidden=api.status?.capabilities?.workspace_git_commit_message!==true;
            prMessage.hidden=includeLabel.hidden=!combined;prDraft.disabled=working || prStatus?.provider==='gitlab-form';prInclude.disabled=working || !canIncludeCommit();prAction.disabled=working || pending;
            prNewBranch.hidden=api.status?.capabilities?.workspace_git_new_branch!==true;prNewBranch.disabled=working || pending || Boolean(record?.completedBranch || record?.completedCommit || record?.completedPush);prOptions.create.disabled=Boolean(record?.new_branch);
            prOptions['commit-push'].disabled=Boolean(record?.completedCommit);prOptions.push.disabled=Boolean(record?.completedPush);
            prSubmit.disabled=working || pending || ['completed','form_ready'].includes(record?.result?.pr_state) || !prStatus?.available || combined && (record?.completedCommit || !commitEntries(prInclude.checked).length) || prAction.value==='create' && (!prStatus?.push?.upstream || prStatus?.push?.ahead!==0) || prAction.value==='push' && (record?.completedPush || !prStatus?.push?.available);
            prSubmit.textContent=prStatus?.provider==='gitlab-form'?'准备 MR 表单':({create:'创建 PR',push:'推送并创建 PR','commit-push':'提交、推送并创建 PR'}[prAction.value] || '创建 PR');prStop.hidden=!prActive;prCheck.hidden=!pending;prCheck.disabled=working;prAbandon.hidden=!pending || record?.result?.recoverable!==true;prAbandon.disabled=working;
            for(const input of [prTitle,prBody,prMessage])input.disabled=Boolean(prActive?.kind==='write');
        }
        async function openPrDialog(options={}){
            prSummary.hidden=true;prSummary.replaceChildren();prView.hidden=true;
            if(prButton.disabled || !project || !gitStatus?.revision)return;closeCommitDialog(false);const key=pushKey();let record=prRecords.get(key);
            if(!record){record={key,owner:openTargetOwner(),project:{...project},title:'',body:'',message:commitDrafts.get(commitDraftKey()) || '',action:commitEntries().length?'commit-push':pushStatus?.available?'push':'create',is_draft:root.AgentSettings?.get().git_pr_draft===true,include_unstaged:canIncludeCommit() && commitInclude.checked,version:0};prRecords.set(key,record);}
            if(options.fromChat){
                record.is_draft=options.draft || root.AgentSettings?.get().git_pr_draft===true;
                if(options.newBranch && !record.new_branch)record.new_branch=options.newBranch;
            }
            const context=prContext={project:{...project},owner:openTargetOwner(),navigation:contextKey(),revision:gitStatus.revision,record};prTitle.value=record.title || '';prBody.value=record.body || '';prMessage.value=record.message || '';prAction.value=record.action || 'create';prNewBranch.value=record.new_branch || '';prDraft.checked=record.is_draft===true;prInclude.checked=record.include_unstaged===true;prStatus=null;prInfo.textContent='正在检查仓库、登录与已有 PR…';prError.textContent=record.result?.message || '';prLink.hidden=true;prDialog.showModal();prTitle.focus();
            await refreshPr(context);
        }
        async function refreshPr(context){
            if(!currentPr(context))return;if(prActive){if(prActive.kind!=='status')return;prActive.controller.abort();}const record=context.record,active=prActive={kind:'status',controller:new root.AbortController()};
            if(record.new_branch && record.action==='create'){record.action=commitEntries(prInclude.checked).length?'commit-push':'push';prAction.value=record.action;}prStatus=null;updatePr();
            try{const result=await request('/git/pr-status'+(record.new_branch?'?new_branch='+encodeURIComponent(record.new_branch):''),{signal:active.controller.signal,refreshToken:false},context.project);if(!currentPr(context) || active.controller.signal.aborted)return;prStatus=result;
                if(record.head && record.head!==result.head && !['running','unknown'].includes(record.result?.state)){delete record.result;delete record.id;delete record.completedCommit;delete record.completedPush;record.action=commitEntries().length?'commit-push':result.push?.available?'push':'create';prAction.value=record.action;}
                if(!['running','unknown'].includes(record.result?.state))record.head=result.head;persistPr();context.revision=gitStatus.revision;
                prInfo.textContent=result.available?result.head+' → '+result.base+(result.provider==='gitlab-form'?' · 将打开 GitLab 表单；尚未创建 MR。':result.view_state==='MERGED'?' · 此分支有已合并的 PR。':''):result.reason;showPrLink(record.result?.url || result.view_url || result.existing_url);}
            catch(error){if(currentPr(context))prInfo.textContent=error.name==='AbortError'?'已停止检查。':error.message;}
            finally{if(prActive===active)prActive=null;updatePr();}
        }
        function showPrLink(url){
            if(prLink.getAttribute('href')!==url){prSummary.hidden=true;prSummary.replaceChildren();}
            prView.hidden=true;prLink.hidden=true;prLink.removeAttribute('href');
            if(typeof url==='string'){
                try{const parsed=new URL(url);
                    if(parsed.protocol==='https:' && !parsed.username && !parsed.password){
                        prLink.href=url;prLink.hidden=prDesktop() && prStatus?.can_open_browser!==true;
                        prView.hidden=prStatus?.can_view_summary!==true || !/\/pull\/[1-9]\d*$/.test(parsed.pathname);
                    }
                }catch(_){}
            }
        }
        async function displayPr(action){
            const context=prContext,record=context?.record,url=prLink.getAttribute('href');
            if(!currentPr(context) || prActive || !prStatus || !url)return;
            const active=prActive={kind:'read',controller:new AbortController()};
            prView.disabled=true;updatePr();
            try{
                const target={expected_root:record.project.path,head:prStatus.head,url};
                if(record.id && record.result?.url===url)target.operation_id=record.id;
                const details=await request('/git/pr/'+action,{method:'POST',body:target,signal:active.controller.signal,refreshToken:false},record.project);
                if(!currentPr(context) || active.controller.signal.aborted || prLink.getAttribute('href')!==url)return;
                if(action==='open-browser'){if(details.opened)prError.textContent='已交给默认浏览器打开。';return;}
                const status=details.state==='MERGED'?'已合并':details.state==='CLOSED'?'已关闭':details.isDraft?'草稿':'开放';
                prSummary.replaceChildren(make('h3','','#'+details.number+' '+details.title),
                    make('p','pw-hint',status+' · '+details.headRefName+' → '+details.baseRefName),make('div','pw-pr-description',details.body));
                prSummary.hidden=false;prError.textContent='';
            }catch(error){if(currentPr(context) && !active.controller.signal.aborted)prError.textContent=error.message;}
            finally{if(prActive===active){prActive=null;prView.disabled=false;updatePr();}}
        }
        async function generatePr(){
            const context=prContext,record=context?.record,selection=getGenerationContext();if(!currentPr(context) || prActive || !prStatus?.available)return false;savePr();const fields=record.action==='commit-push'?['title','body','message']:['title','body'];if(fields.every(name=>record[name]?.trim()))return true;if(!selection){prError.textContent='请选择模型或手动填完说明。';return false;}
            const active=prActive={kind:'generation',controller:new root.AbortController(),version:record.version,selection:JSON.stringify(selection)};prError.textContent='正在生成空白说明…';updatePr();
            try{const result=await request('/git/pr-message',{method:'POST',refreshToken:false,signal:active.controller.signal,body:{...selection,revision:context.revision,head:prStatus.head,base:prStatus.base,...(record.new_branch?{new_branch:record.new_branch}:{}),instructions:root.AgentSettings?.get().git_pr_instructions || '',commit_instructions:root.AgentSettings?.get().git_commit_instructions || '',title:record.title,body:record.body,message:record.message,with_commit:record.action==='commit-push',include_unstaged:record.include_unstaged}},context.project);
                if(!currentPr(context) || prActive!==active || active.controller.signal.aborted || active.version!==record.version || active.selection!==JSON.stringify(getGenerationContext()))return false;
                if(result?.revision!==context.revision || result?.model!==selection.model || fields.some(name=>typeof result[name]!=='string' || !result[name].trim()))throw new Error('PR 说明返回无效，原草稿已保留。');
                for(const name of fields)if(!record[name].trim())record[name]=result[name];prTitle.value=record.title;prBody.value=record.body;prMessage.value=record.message;persistPr();prError.textContent='说明已生成，可修改后创建。';return true;
            }catch(error){if(currentPr(context) && error.name!=='AbortError')prError.textContent=error.message;return false;}
            finally{if(prActive===active)prActive=null;updatePr();}
        }
        function acceptPr(record,result){
            if(result?.operation_id!==record.id || !['running','unknown','completed','failed','cancelled'].includes(result.state))throw new Error('PR 回执无法确认。');record.result=result;
            if(result.branch_state==='completed'){record.completedBranch=result.branch;record.new_branch='';if(prContext?.record===record)prNewBranch.value='';}
            if(result.commit_state==='completed')record.completedCommit=result.commit || true;if(result.push_state==='completed')record.completedPush=true;
            if(!['running','unknown'].includes(result.state) && (record.completedCommit || record.completedPush)){record.action=record.completedPush?'create':'push';if(prContext?.record===record)prAction.value=record.action;}persistPr();
            if(result.commit_state==='completed' && commitDrafts.get(commitDraftKey(record.project))===record.message)commitDrafts.delete(commitDraftKey(record.project));
            if(prContext?.record===record){prError.textContent=result.message || '';showPrLink(result.url);}updatePr();updateBranchControls();
        }
        async function submitPr(){
            const context=prContext;if(!currentPr(context) || prSubmit.disabled)return;const selection=JSON.stringify(getGenerationContext());if(!await generatePr() || !currentPr(context) || selection!==JSON.stringify(getGenerationContext()))return;const record=context.record;record.id=root.crypto.randomUUID();record.result={state:'running',commit_state:record.action==='commit-push'?'unknown':'not_applicable',pr_state:'not_started',message:'正在执行 PR 流程…'};persistPr();
            const active=prActive={kind:'write',controller:new root.AbortController()};gitWriting=true;updatePr();updateBranchControls();
            try{const result=await request('/git/pr',{method:'POST',refreshToken:false,signal:active.controller.signal,body:{operation_id:record.id,revision:context.revision,pr_revision:prStatus.pr_revision,...(record.new_branch?{new_branch:record.new_branch}:{}),action:record.action,title:record.title,body:record.body,is_draft:record.is_draft,message:record.message,include_unstaged:record.include_unstaged}},context.project);acceptPr(record,result);}
            catch(error){record.result={state:'unknown',commit_state:record.action==='commit-push'?'unknown':'not_applicable',pr_state:'unknown',message:'连接中断或请求失败，原 PR 结果待核对；不会重新提交或创建。'};try{persistPr();}catch(_){}if(currentPr(context))prError.textContent=record.result.message;}
            finally{if(prActive===active)prActive=null;if(currentPr(context))prStatus=null;updatePr();try{if(currentPr(context)){await loadGit();await refreshPr(context);}}finally{gitWriting=false;updatePr();updateBranchControls();}}
        }
        async function checkPr(){const context=prContext,record=context?.record;if(!currentPr(context) || prActive || !record?.id)return;const result=await request('/git/pr-result?operation_id='+encodeURIComponent(record.id)+'&expected_root='+encodeURIComponent(record.project.path),{refreshToken:false},record.project);acceptPr(record,result);if(currentPr(context)){await loadGit();await refreshPr(context);}}
        async function abandonPr(){const context=prContext,record=context?.record;if(!currentPr(context) || prActive || !record?.result?.recoverable)return;const result=await request('/git/pr/abandon',{method:'POST',refreshToken:false,body:{operation_id:record.id,expected_root:record.project.path}},record.project);if(result.acknowledged!==true || result.receipt?.operation_id!==record.id || result.receipt?.state!=='unknown')throw new Error('原 PR 仍需核对。');const previous=record.result;delete record.result;record.new_branch='';prNewBranch.value='';if(record.completedCommit || record.completedPush){record.action=record.completedPush?'create':'push';prAction.value=record.action;}try{persistPr();}catch(error){record.result=previous;throw error;}if(currentPr(context)){prError.textContent=result.message;await loadGit();await refreshPr(context);}updatePr();updateBranchControls();}
        const legacyGitPanels=make('div','pw-git-legacy-panels');legacyGitPanels.append(branchPanel,history);sections.git.append(gitToolbar,legacyGitPanels,gitList,diff);
        let gitMenu=null,gitPanelContext=null;
        const gitPanelDialog=make('div','pw-git-popover'),gitPanelHeading=make('h3'),gitPanelBody=make('div','pw-git-dialog-body'),gitPanelError=make('p','pw-commit-error'),gitPanelClose=act('关闭',()=>closeGitPanel(true));gitPanelHeading.id='pw-git-dialog-heading';gitPanelDialog.hidden=true;gitPanelDialog.setAttribute('popover','auto');gitPanelDialog.setAttribute('role','dialog');gitPanelDialog.setAttribute('aria-labelledby',gitPanelHeading.id);gitPanelError.setAttribute('role','status');gitPanelDialog.append(gitPanelHeading,gitPanelBody,gitPanelError,gitPanelClose);doc.body.append(gitPanelDialog);
        function closeGitMenu(focus=false){if(!gitMenu)return;gitMenu.remove();gitMenu=null;gitMenuButton.setAttribute('aria-expanded','false');if(focus && !panel.hidden)gitMenuButton.focus();}
        function showGitMenu(){
            if(gitMenu){closeGitMenu(true);return;}if(panel.hidden || currentTab!=='git')return;
            const menu=make('div','pw-file-menu pw-git-menu'),item=act('本地分支…',()=>{closeGitMenu();return openGitPanel('branches',gitMenuButton);});item.setAttribute('role','menuitem');menu.setAttribute('role','menu');menu.setAttribute('aria-label','Git 操作');menu.append(item);gitMenu=menu;gitMenuButton.setAttribute('aria-expanded','true');doc.body.append(menu);
            menu.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeGitMenu(true);}else if(event.key==='Tab')closeGitMenu();else if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){event.preventDefault();item.focus();}});
            const rect=gitMenuButton.getBoundingClientRect(),bounds=menu.getBoundingClientRect(),body=doc.body.getBoundingClientRect(),scale=body.width/(doc.body.offsetWidth || body.width) || 1;menu.style.left=(Math.max(6,Math.min(rect.right-bounds.width,root.innerWidth-bounds.width-6))-body.left)/scale+'px';menu.style.top=(Math.max(6,Math.min(rect.bottom,root.innerHeight-bounds.height-6))-body.top)/scale+'px';item.focus();
        }
        function closeGitPanel(focus=false){
            if(!gitPanelContext)return;const context=gitPanelContext;gitPanelContext=null;branchRead++;historyRead++;try{gitPanelDialog.hidePopover?.();}catch(_){}gitPanelDialog.hidden=true;context.origin?.setAttribute('aria-expanded','false');branchPanel.open=history.open=false;branchSummary.hidden=historySummary.hidden=false;legacyGitPanels.append(branchPanel,history);
            if(focus && currentCommit(context) && context.origin?.isConnected && !panel.hidden)context.origin.focus();
        }
        async function openGitPanel(kind,origin=doc.activeElement){
            if(!project || panel.hidden || currentTab!=='git')return;closeGitMenu();closeGitPanel(false);
            const context={project:{...project},navigation:contextKey(),origin};gitPanelContext=context;gitPanelHeading.textContent=kind==='branches'?'本地分支':'提交历史';gitPanelError.textContent='';
            const body=kind==='branches'?branchPanel:history;gitPanelBody.replaceChildren(body);body.hidden=false;body.open=true;(kind==='branches'?branchSummary:historySummary).hidden=true;gitPanelDialog.hidden=false;gitPanelDialog.showPopover?.();origin?.setAttribute('aria-expanded','true');
            const rect=origin?.getBoundingClientRect() || panel.getBoundingClientRect(),bounds=gitPanelDialog.getBoundingClientRect();gitPanelDialog.style.left=Math.max(6,Math.min(rect.right-bounds.width,root.innerWidth-bounds.width-6))+'px';gitPanelDialog.style.top=Math.max(6,Math.min(rect.bottom+4,root.innerHeight-bounds.height-6))+'px';(kind==='branches' && !branchSelect.disabled?branchSelect:gitPanelClose).focus();
            try {await (kind==='branches'?loadBranches():loadHistory());}catch(error){if(gitPanelContext===context && currentCommit(context))gitPanelError.textContent=error.message;}
        }
        async function runBranchAction(kind,name){const context=gitPanelContext,scope={project:{...project},navigation:contextKey()};try{await branchMutation(kind,name);}catch(error){if(!currentCommit(scope))return;if(context && gitPanelContext===context)gitPanelError.textContent=error.message;else throw error;}}
        gitPanelDialog.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeGitPanel(true);}});gitPanelDialog.addEventListener('toggle',event=>{if(event.newState==='closed')closeGitPanel(false);});
        doc.addEventListener('pointerdown',event=>{if(gitMenu && !gitMenu.contains(event.target) && !gitMenuButton.contains(event.target))closeGitMenu();if(gitPanelContext && !gitPanelDialog.contains(event.target) && !gitPanelContext.origin?.contains(event.target))closeGitPanel(false);});root.addEventListener('resize',()=>{closeGitMenu();closeGitPanel(false);});
        const changesHost=make('div','pw-changes');changesHost.hidden=true;sections.git.append(changesHost);
        const changesView=createChangesView({host:changesHost,api,getProject,getConversation,getOwner:openTargetOwner,contextKey,getLastTurnDiff,getReviewComments,onReviewCommentsChange,focusComposer,getModelReviewComments,onDismissModelReviewComment,reviewSuggestions,isVisible:()=>!panel.hidden && currentTab==='git',document:doc,notify,
            onStage:(operation,path)=>gitMutation('/git/'+operation,{paths:[path]}),onMode:mode=>{commit.hidden=!['uncommitted','staged','unstaged'].includes(mode);},isWriteLocked:()=>Boolean(hunkLocked() || gitWriting || branchWriting || saving),onHunk:applyHunk,onRevert:requestRevert,onIndex:requestIndex});
        const hunkPending=make('div','pw-hunk-pending'),hunkMessage=make('span'),hunkCheck=act('核对状态',()=>resolveHunk('check')),hunkAbandon=act('停止核对，按当前状态继续',()=>resolveHunk('abandon'));hunkPending.hidden=true;hunkPending.setAttribute('role','status');hunkPending.append(hunkMessage,hunkCheck,hunkAbandon);sections.git.append(hunkPending);
        function renderHunkPending(){const record=hunkActions.state(project);hunkPending.hidden=!record;if(!record)return;const count=hunkActions.count(project);hunkMessage.textContent=record.path+' · '+record.message+(count>1?'（共 '+count+' 项待核对）':'')+(record.phase==='unknown'?' 结果未确认期间，此项目的 Git 写入和文件保存暂不可用。':'')+(record.receipt?.state==='unknown'?' 停止核对不会撤销或重做任何 Git 更改。':'');hunkCheck.disabled=hunkActions.busy(project);hunkCheck.textContent=record.phase==='sending'?'正在应用…':record.phase==='checking'?'正在核对…':'核对状态';hunkAbandon.hidden=record.receipt?.state!=='unknown';hunkAbandon.disabled=hunkActions.busy(project);hunkAbandon.title='不撤销或重做任何 Git 更改；停止核对后重新读取当前索引。';}
        async function hunkResult(action,selected){
            if(hunkWorking.has(selected.id))return;hunkWorking.add(selected.id);updateBranchControls();const navigation=contextKey(),stamp=epoch,current=()=>stamp===epoch && navigation===contextKey() && selected.id===getProject()?.id && selected.path===getProject()?.path && !panel.hidden;
            try{const result=await action();if(!current())return;renderHunkPending();if(result && result.state!=='unknown'){const message=result.message || (result.state==='completed'?'单段暂存状态已更新。':'单段操作未完成。');try{await loadGit();if(current())status.textContent=message;}catch(error){if(current())status.textContent=message+' 状态刷新失败：'+error.message;}}}
            finally{hunkWorking.delete(selected.id);updateBranchControls();renderHunkPending();}
        }
        function applyHunk(hunk,selected){if(gitWriting || branchWriting || saving || hunkLocked(selected) || !api.status?.capabilities?.workspace_git_hunks)return;return hunkResult(()=>hunkActions.apply(selected,hunk),selected);}
        function resolveHunk(operation){const selected={...project};return hunkResult(()=>hunkActions[operation](selected),selected);}
        const indexPending=make('div','pw-hunk-pending pw-index-result'),indexMessage=make('span'),indexCheck=act('核对暂存结果',()=>resolveIndex('check')),indexAbandon=act('停止核对，按当前状态继续',()=>resolveIndex('abandon'));indexPending.hidden=true;indexPending.setAttribute('role','status');indexPending.append(indexMessage,indexCheck,indexAbandon);sections.git.append(indexPending);
        const indexKey=selected=>JSON.stringify([selected?.id,selected?.path]);
        function renderIndexPending(){const record=indexActions.state(project),receipt=indexOutcomes.get(indexKey(project)),working=indexWorking.has(project?.id);indexPending.hidden=!record&&!receipt&&!working;if(indexPending.hidden)return;indexMessage.textContent=record?record.path+' · '+record.message+' 结果未核实期间，此项目的 Git 写入和文件保存暂不可用。':receipt?.message || '正在准备暂存预览…';indexCheck.hidden=!record;indexCheck.disabled=indexActions.busy(project) || working;indexCheck.textContent=record?.phase==='sending'?'正在应用…':record?.phase==='checking'?'正在核对…':'核对暂存结果';indexAbandon.hidden=record?.receipt?.state!=='unknown';indexAbandon.disabled=indexCheck.disabled;indexAbandon.title='仅停止核对，不撤销或重做任何 Git 更改。';}
        async function acceptIndexResult(result,selected,current){if(result && result.state!=='unknown')indexOutcomes.set(indexKey(selected),result);if(!current())return;renderIndexPending();if(result && result.state!=='unknown')try{await loadGit();if(current())status.textContent=result.message;}catch(error){if(current())status.textContent=result.message+' 状态刷新失败：'+error.message;}}
        async function requestIndex(body,selected,selection){
            if(!api.status?.capabilities?.workspace_git_index_actions || hunkLocked(selected) || gitWriting || branchWriting || saving || !selection.isCurrent())return;
            const navigation=contextKey(),stamp=epoch,current=()=>stamp===epoch && navigation===contextKey() && selected.id===getProject()?.id && selected.path===getProject()?.path && !panel.hidden,valid=()=>current() && selection.isCurrent(),operation=body.mode==='staged'?'unstage':'stage';indexWorking.add(selected.id);indexOutcomes.delete(indexKey(selected));updateBranchControls();renderIndexPending();
            try{const preview=await request('/git/index-actions/preview',{method:'POST',body},selected);if(!valid())return;if(!preview.available){status.textContent=preview.reason || '这些更改暂不支持暂存操作。';return;}
                if(typeof preview.token!=='string' || !preview.token || preview.scope!==body.scope || preview.mode!==body.mode || preview.operation!==operation || preview.affects?.index!==true || preview.affects?.worktree!==false || !Number.isSafeInteger(preview.file_count) || !Array.isArray(preview.files) || body.path && !preview.files.some(file=>file.path===body.path))throw new Error('暂存预览身份不一致，请刷新后重试。');
                await acceptIndexResult(await indexActions.apply(selected,{token:preview.token,path:body.path || (body.mode==='staged'?'全部已暂存更改':'全部未暂存更改'),operation,scope:body.scope,mode:body.mode}),selected,current);
            }finally{indexWorking.delete(selected.id);updateBranchControls();renderIndexPending();if(valid())selection.restoreFocus();}
        }
        async function resolveIndex(operation){const selected={...project};if(indexWorking.has(selected.id) || indexActions.busy(selected))return;const navigation=contextKey(),stamp=epoch,current=()=>stamp===epoch && navigation===contextKey() && selected.id===getProject()?.id && selected.path===getProject()?.path && !panel.hidden;indexWorking.add(selected.id);updateBranchControls();try{await acceptIndexResult(await indexActions[operation](selected),selected,current);}finally{indexWorking.delete(selected.id);updateBranchControls();renderIndexPending();}}
        const revertPending=make('div','pw-hunk-pending pw-revert-result'),revertMessage=make('span'),revertSteps=make('ul'),revertCheck=act('核对撤销结果',()=>resolveRevert('check')),revertAbandon=act('停止核对，按当前状态继续',()=>resolveRevert('abandon'));revertPending.hidden=true;revertPending.setAttribute('role','status');revertPending.append(revertMessage,revertSteps,revertCheck,revertAbandon);sections.git.append(revertPending);
        const revertKey=selected=>JSON.stringify([selected?.id,selected?.path]);
        function renderRevertPending(){
            const record=revertActions.state(project),receipt=record?.receipt || revertOutcomes.get(revertKey(project)),preparation=revertPreparation.get(revertKey(project));revertPending.hidden=!record&&!receipt&&!preparation;if(revertPending.hidden)return;
            if(preparation && !record && !receipt){revertMessage.textContent=preparation;revertSteps.replaceChildren();revertCheck.hidden=revertAbandon.hidden=true;return;}
            revertMessage.textContent=(record?record.path+' · '+record.message:receipt.message)+(record?' 撤销结果未核实期间，此项目的 Git 写入和文件保存暂不可用。':'')+(record?.receipt?.state==='unknown'?' 停止核对不会撤销或重做任何 Git 更改。':'');revertSteps.replaceChildren();
            const states={not_started:'尚未执行',completed:'已完成',failed:'失败',unknown:'结果未知',not_applicable:'不涉及'};
            if(receipt?.steps?.index)revertSteps.append(make('li','','索引：'+(states[receipt.steps.index.state] || '结果未知')));
            for(const step of receipt?.steps?.worktree || [])revertSteps.append(make('li','',step.path+'：'+(states[step.state] || '结果未知')+(step.message?' · '+step.message:'')));
            revertCheck.hidden=!record;revertCheck.disabled=revertActions.busy(project) || revertWorking.has(project?.id);revertCheck.textContent=record?.phase==='sending'?'正在撤销…':record?.phase==='checking'?'正在核对…':'核对撤销结果';revertAbandon.hidden=record?.receipt?.state!=='unknown';revertAbandon.disabled=revertCheck.disabled;revertAbandon.title='仅停止核对，不撤销或重做任何 Git 更改。';
        }
        async function acceptRevertResult(result,selected,current){
            if(result && result.state!=='unknown')revertOutcomes.set(revertKey(selected),result);if(!current())return;renderRevertPending();
            if(result && result.state!=='unknown')try{await loadGit();if(current())status.textContent=result.message;}catch(error){if(current())status.textContent=result.message+' 状态刷新失败：'+error.message;}
        }
        async function requestRevert(body,selected,selection){
            if(!api.status?.capabilities?.workspace_git_revert || hunkLocked(selected) || gitWriting || branchWriting || saving || !selection.isCurrent())return;
            const navigation=contextKey(),stamp=epoch,current=()=>stamp===epoch && navigation===contextKey() && selected.id===getProject()?.id && selected.path===getProject()?.path && !panel.hidden,valid=()=>current() && selection.isCurrent();revertWorking.add(selected.id);revertOutcomes.delete(revertKey(selected));revertPreparation.set(revertKey(selected),'正在准备撤销预览…');updateBranchControls();renderRevertPending();
            try{const preview=await request('/git/revert/preview',{method:'POST',body},selected);if(!valid())return;if(!preview.available){status.textContent=preview.reason || '这些更改暂不支持撤销。';return;}
                if(typeof preview.token!=='string' || !preview.token || preview.scope!==body.scope || preview.mode!==body.mode || !Number.isSafeInteger(preview.file_count) || !Array.isArray(preview.files) || body.path && !preview.files.some(file=>file.path===body.path))throw new Error('撤销预览身份不一致，请刷新后重试。');
                revertPreparation.set(revertKey(selected),'等待确认撤销…');renderRevertPending();const summary=(preview.affects?.index?'索引和工作区':'工作区')+' · '+preview.file_count+' 个文件\n'+preview.files.map(file=>file.path).join('\n')+(body.scope==='hunk'?'\n仅此文件第 '+(Number(body.hunk_id.slice(5))+1)+' 处更改':''),confirmed=await revertConfirmation.confirm({summary,isCurrent:valid,origin:null});if(!confirmed || !valid())return;
                revertPreparation.delete(revertKey(selected));
                const result=await revertActions.apply(selected,{token:preview.token,path:body.path || '全部未暂存更改',operation:'revert',scope:body.scope,mode:body.mode});await acceptRevertResult(result,selected,current);
            }finally{revertPreparation.delete(revertKey(selected));revertWorking.delete(selected.id);updateBranchControls();renderRevertPending();if(valid())selection.restoreFocus();}
        }
        async function resolveRevert(operation){
            const selected={...project};if(revertWorking.has(selected.id) || revertActions.busy(selected))return;const navigation=contextKey(),stamp=epoch,current=()=>stamp===epoch && navigation===contextKey() && selected.id===getProject()?.id && selected.path===getProject()?.path && !panel.hidden;revertWorking.add(selected.id);updateBranchControls();
            try{await acceptRevertResult(await revertActions[operation](selected),selected,current);}finally{revertWorking.delete(selected.id);updateBranchControls();renderRevertPending();}
        }
        function pushKey(selected=project){return JSON.stringify([openTargetOwner(),selected?.id,selected?.path]);}
        function pushRecord(){return pushRecords.get(pushKey());}
        function persistPushRecords(){
            const pending=[...pushRecords.values()].filter(record=>['running','unknown'].includes(record.result?.state)).map(record=>({id:record.id,owner:record.owner,project:record.project,commit:record.commit,draft:record.draft,draftKey:record.draftKey,new_branch:record.new_branch,result:record.result}));
            root.sessionStorage.setItem(pushStorageKey,JSON.stringify(pending));
        }
        function applyPushReceipt(record,result){
            if(result?.operation_id!==record.id || !['running','completed','failed','cancelled','unknown'].includes(result.state))throw new Error('推送回执无法确认，请检查本地提交与远程分支。');
            record.result=result;try{persistPushRecords();}catch(_){}
            if(result.branch_state==='completed' && pushKey()===record.key){if(commitNewBranch.value.trim()===record.new_branch){commitNewBranch.value='';commitBranchPreview=null;}if(branchName.value.trim()===record.new_branch){branchDraft='';branchName.value='';}}
            if(result.commit_state==='completed' && record.commit){
                if(commitDrafts.get(record.draftKey)===record.draft)commitDrafts.delete(record.draftKey);
                if(pushKey()===record.key && commitDraftKey()===record.draftKey && commitMessage.value===record.draft)commitMessage.value='';
            }
            if(pushKey()!==record.key)return;
            pushNotice.textContent=result.message || '推送结果待核对。';
            if(record.commit && commitContext===record.context){
                if(result.commit_state==='completed')closeCommitDialog(true);
                else commitError.textContent=pushNotice.textContent;
            }
        }
        function stopPush(){
            if(!pushActive || pushActive.key!==pushKey())return;
            pushActive.controller.abort();pushNotice.textContent='已请求停止。远程可能已接收推送，请核对操作回执。';
        }
        async function checkPush(){
            const record=pushRecord();if(!record || pushActive)return;
            const navigation=contextKey(),stamp=epoch;
            try{const result=await request('/git/push-result?operation_id='+encodeURIComponent(record.id)+'&expected_root='+encodeURIComponent(record.project.path),{refreshToken:false},record.project);applyPushReceipt(record,result);if(stamp===epoch && navigation===contextKey())await loadGit();}
            catch(error){if(stamp===epoch && navigation===contextKey())pushNotice.textContent=error.message;}
            finally{updateBranchControls();}
        }
        async function abandonPush(){
            const record=pushRecord();if(!record || !record.result?.recoverable || pushActive)return;
            const navigation=contextKey(),stamp=epoch,result=await request('/git/push/abandon',{method:'POST',refreshToken:false,body:{operation_id:record.id,expected_root:record.project.path}},record.project);
            if(result?.acknowledged!==true || result.receipt?.operation_id!==record.id || result.receipt.state!=='unknown' || result.receipt.recoverable!==true || !result.status?.revision)throw new Error('尚不能停止核对，请继续检查原操作。');
            pushRecords.delete(record.key);try{persistPushRecords();}catch(error){pushRecords.set(record.key,record);throw new Error('无法保存核对状态，原操作仍保留。');}
            if(stamp===epoch && navigation===contextKey()){await loadGit();updateBranchControls();pushNotice.textContent=result.message;}
        }
        async function loadPushStatus(current){
            if(api.status?.capabilities?.workspace_git_push!==true){pushStatus=null;updateBranchControls();return;}
            const ticket=++pushRead;pushStatus=null;updateBranchControls();
            try{const result=await request('/git/push-status');if(current() && ticket===pushRead)pushStatus=result;}
            catch(error){if(current() && ticket===pushRead)pushStatus={available:false,can_commit_push:false,reason:error.message || '无法读取推送状态。'};}
            if(current() && ticket===pushRead)updateBranchControls();
        }
        async function startPush(withCommit,push=true,newPreview=null){
            updateBranchControls();const context=withCommit?commitContext:null;
            const button=withCommit?(push?commitPush:commitConfirm):push?pushButton:createCheckout;
            if(button.disabled || withCommit && !currentCommit(context))return;
            if(withCommit && !await prepareCommitMessage(context))return;updateBranchControls();if(button.disabled || withCommit && !currentCommit(context))return;
            const newBranch=newPreview?.name || (withCommit?commitNewBranch.value.trim():'');
            const preview=newPreview || (newBranch?commitBranchPreview:pushStatus);if(!preview || newBranch && preview.name!==newBranch || preview.revision!==gitStatus?.revision)return;
            const selected={...(context?.project || project)},navigation=contextKey(),stamp=epoch,key=pushKey(selected),value=commitMessage.value;
            const record={id:root.crypto.randomUUID(),key,owner:openTargetOwner(),project:selected,commit:withCommit,new_branch:newBranch,context,draft:value,draftKey:commitDraftKey(selected),controller:new root.AbortController(),result:{state:'running',commit_state:withCommit?'unknown':'not_applicable',message:'正在准备推送…'}};
            const previous=pushRecords.get(key);pushRecords.set(key,record);try{persistPushRecords();}catch(error){if(previous)pushRecords.set(key,previous);else pushRecords.delete(key);throw new Error('无法保存操作核对信息，尚未提交或推送。');}pushActive=record;gitWriting=true;if(withCommit)rememberCommitDraft();pushNotice.textContent=record.result.message;updateBranchControls();
            const current=()=>stamp===epoch && navigation===contextKey() && pushKey()===key;
            try{const result=await request(push?(withCommit?'/git/commit-and-push':'/git/push'):(withCommit?'/git/commit-new-branch':'/git/create-checkout'),{method:'POST',refreshToken:false,signal:record.controller.signal,body:{operation_id:record.id,revision:context?.revision || gitStatus.revision,push_revision:preview.push_revision ?? null,...(newBranch?{new_branch:newBranch}:{}),...(withCommit?{message:value.trim(),include_unstaged:canIncludeCommit() && commitInclude.checked}:{})}},selected);applyPushReceipt(record,result);}
            catch(error){record.result={state:'unknown',commit_state:withCommit?'unknown':'not_applicable',message:'连接已中断或请求失败，结果尚未确认。请核对操作回执，不要重复提交。'};try{persistPushRecords();}catch(_){}if(current()){pushNotice.textContent=record.result.message;if(withCommit && commitContext===context)commitError.textContent=record.result.message;}}
            finally{if(pushActive===record)pushActive=null;gitWriting=false;try{if(current()){await loadGit();if(context && record.result?.branch_state==='completed' && commitContext===context)context.revision=gitStatus.revision;}}finally{updateBranchControls();}}
        }
        function updateBranchControls() {
            updateBranchSuggestion();updatePr();
            const pendingPush=pushRecord(),pendingPr=prRecord(),unresolvedCommit=Boolean(pendingPush?.new_branch && ['running','unknown'].includes(pendingPush.result?.state) || pendingPr?.new_branch && ['running','unknown'].includes(pendingPr.result?.state) || pendingPush?.commit && ['running','unknown'].includes(pendingPush.result?.commit_state) || pendingPr?.action==='commit-push' && ['running','unknown'].includes(pendingPr.result?.commit_state)),busy=Boolean(branchWriting || gitWriting || saving || hunkLocked()),known=branchData?.status?.repository,choice=branchData?.branches?.find(item=>item.name===branchSelect.value);
            const include=canIncludeCommit() && commitInclude.checked;commitSelection.hidden=!canIncludeCommit();
            const newBranch=commitNewBranch.value.trim(),branchReady=!newBranch || commitBranchPreview?.name===newBranch && commitBranchPreview.revision===gitStatus?.revision,commitPushStatus=newBranch?commitBranchPreview:pushStatus;commitNewBranch.hidden=api.status?.capabilities?.workspace_git_new_branch!==true;commitNewBranch.disabled=busy || Boolean(commitGeneration);
            commit.disabled=busy || unresolvedCommit || !gitStatus?.repository || !commitEntries(canIncludeCommit()).length;
            const canGenerate=api.status?.capabilities?.workspace_git_commit_message===true && Boolean(getGenerationContext()) && currentCommit(commitContext);
            commitConfirm.disabled=!branchReady || Boolean(commitGeneration) || commit.disabled || !commitEntries().length || !commitMessage.value.trim() && !canGenerate;commitMessage.disabled=Boolean(gitWriting);commitInclude.disabled=busy || !canIncludeCommit();commitConfirm.textContent=gitWriting?'正在提交…':include?'提交更改':'提交暂存的更改';
            const pushing=Boolean(pushActive),supported=api.status?.capabilities?.workspace_git_push===true;
            pushButton.hidden=commitPush.hidden=!supported;pushButton.disabled=busy || pushing || unresolvedCommit || !pushStatus?.available || pushStatus.revision!==gitStatus?.revision || pendingPush?.result?.state==='running';pushButton.title=pushStatus?.reason || '推送当前分支';
            commitPush.disabled=commitConfirm.disabled || pushing || !commitPushStatus?.can_commit_push || commitPushStatus.revision!==gitStatus?.revision;commitPush.title=pushStatus?.can_commit_push?'提交后推送当前分支':pushStatus?.reason || '正在读取推送状态';
            pushStop.hidden=!pushActive || pushActive.key!==pushKey();pushCheck.hidden=!pendingPush || !['running','unknown'].includes(pendingPush.result?.state);pushCheck.disabled=pushing;pushAbandon.hidden=pendingPush?.result?.state!=='unknown' || pendingPush?.result?.recoverable!==true;pushAbandon.disabled=pushing;
            if(pendingPush && pushNotice.textContent!==pendingPush.result?.message && !pushing)pushNotice.textContent=pendingPush.result?.message || '';else if(!pendingPush)pushNotice.textContent='';
            commitGenerate.hidden=api.status?.capabilities?.workspace_git_commit_message!==true;commitGenerate.disabled=commitGenerate.hidden || busy || !commitContext || !currentCommit(commitContext) || !getGenerationContext() || Boolean(commitGeneration);commitStop.hidden=!commitGeneration;
            commitNote.textContent=(project?.name || '当前项目')+' · '+(include?'包含未暂存的 ':'仅提交已暂存的 ')+commitEntries().length+' 个文件；未保存的编辑不会自动保存。';
            createCheckout.hidden=api.status?.capabilities?.workspace_git_new_branch!==true;createCheckout.disabled=busy || unresolvedCommit || !known || !branchName.value.trim() || branchName.value.trim().endsWith('/') || hasProjectDrafts();
            branchSelect.disabled=busy || unresolvedCommit || !known || !branchData?.branches?.length;branchName.disabled=busy || !known;
            switchBranch.disabled=busy || unresolvedCommit || !known || !choice || choice.current || Boolean(choice.worktree_path) || hasProjectDrafts();
            createBranch.disabled=busy || unresolvedCommit || !known || !branchName.value.trim() || branchName.value.trim().endsWith('/');
            if(known)branchNote.textContent=hasProjectDrafts()?'当前项目有未保存草稿（包括已关闭标签），请先保存后切换分支。':branchData.truncated?'分支较多，当前显示服务器返回的部分本地分支。':'“创建分支”只创建；“创建并切换”保留当前修改。切换到已有分支要求先处理未提交的更改。';
            changesView.refreshWrites();if(file)save.disabled=!!file.readOnly || saving || hunkLocked() || text()===file.content;
            for(const action of legacyGitWrites)action.disabled=busy;
        }
        async function loadBranches() {
            const stamp=epoch,ticket=++branchRead,navigation=contextKey(),result=await request('/git/branches');if(stamp!==epoch || ticket!==branchRead || navigation!==contextKey())return;
            branchData=result;const previous=branchSelect.value;branchSelect.replaceChildren();
            for(const branch of result.branches || []) {const option=make('option','',branch.name+(branch.current?'（当前）':branch.worktree_path?'（其他工作区）':''));option.value=branch.name;option.disabled=Boolean(branch.worktree_path) && !branch.current;branchSelect.append(option);}
            branchSelect.value=(result.branches || []).some(branch=>branch.name===previous)?previous:result.current || result.branches?.[0]?.name || '';
            branchPanel.hidden=history.hidden=!result.status?.repository;updateBranchControls();
        }
        async function loadHistory(append=false) {
            if(append && historyOffset===null)return;
            const stamp=epoch,ticket=++historyRead,navigation=contextKey(),offset=append?historyOffset:0;historyMore.disabled=true;historyStatus.textContent='读取提交记录…';
            try {
                const result=await request('/git/history?limit=30&offset='+offset);if(stamp!==epoch || ticket!==historyRead || navigation!==contextKey())return;
                if(append && historyHead!==result.head)throw new Error('提交历史已变化，请点击刷新后重新查看。');
                if(!append)historyList.replaceChildren();historyHead=result.head;historyOffset=result.next_offset;
                for(const item of result.commits || []) {const row=make('li'),subject=make('div','pw-commit-subject',item.subject || '（无提交说明）'),meta=make('div','pw-commit-meta',[item.short_id,item.author,item.date].filter(Boolean).join(' · '));row.title=item.id;row.append(subject,meta);historyList.append(row);}
                historyStatus.textContent=historyList.children.length?'':'尚无提交记录。';historyMore.hidden=historyOffset===null;
            } catch(error) {if(stamp===epoch && ticket===historyRead && navigation===contextKey())throw error;}
            finally {if(stamp===epoch && ticket===historyRead && navigation===contextKey())historyMore.disabled=false;}
        }
        async function branchMutation(kind,name) {
            if(hunkLocked())throw new Error('请先核对此项目的 Git 操作结果，再修改分支。');
            if(branchWriting || gitWriting || saving)return;if(!name)throw new Error('请填写或选择分支名称。');
            if(kind==='switch' && hasProjectDrafts())throw new Error('当前项目有未保存草稿，请先保存后再切换分支。');
            const revision=branchData?.status?.revision || gitStatus?.revision;if(!revision)throw new Error('请先刷新分支状态。');
            const fileStores=new Set([openFiles,...[...views.values()].filter(view=>view.identity.owner===openTargetOwner() && view.identity.projectId===project.id && view.identity.root===project.path).map(view=>view.files)]);
            const stamp=epoch,selected=project,navigation=contextKey(),current=()=>stamp===epoch && navigation===contextKey(),activeFile=file || openFiles.get(activeFiles.get(projectKey(project)))?.file,activePath=activeFile?.path;branchWriting=kind;branchProjectId=selected.id;sections.files.inert=branchLocked();updateBranchControls();
            if(kind==='switch'){fileRead++;treeRead++;}
            try {
                const result=await request('/git/'+kind,{method:'POST',body:{name,revision}},selected);
                if(kind==='switch')for(const files of fileStores)for(const entry of files.values())if(entry.projectId===selected.id && !entry.file.target){entry.file={path:entry.file.path,...fileScope(entry.file)};entry.state=null;entry.stale=true;entry.scrollSnapshot=null;}
                if(!current())return;
                branchData=result;branchSelect.value=kind==='switch'?name:branchSelect.value;branchDraft=null;branchName.value='';
                let missing='';
                if(kind==='switch') {
                    clearEditor();renderFileTabs();await loadTree('').catch(error=>{missing='目录读取失败：'+error.message;});
                    if(!current())return;
                    if(activePath)try {await openFile(activePath,true,{...fileScope(activeFile),afterBranchSwitch:true});}catch(error){missing='先前文件尚未重新打开：'+error.message;}
                }
                if(!current())return;await loadGit();if(current())status.textContent=(kind==='switch'?'已切换到分支 '+name+'。':'已创建分支 '+name+'，当前分支未改变。')+(missing?' '+missing:'');
            } finally {branchWriting='';branchProjectId=null;sections.files.inert=false;updateBranchControls();}
        }
        async function loadGit() {
            const modern=api.status?.capabilities?.workspace_git_changes===true;changesHost.hidden=!modern;gitList.hidden=diff.hidden=modern;
            gitToolbar.hidden=legacyGitPanels.hidden=modern;gitMenuButton.hidden=!modern;
            if(modern)changesView.toolbar.append(gitActions);else{closeGitMenu();closeGitPanel(false);gitToolbar.append(gitActions);changesView.invalidate();commit.hidden=false;}
            const stamp=epoch,ticket=++gitRead,navigation=contextKey(),current=()=>stamp===epoch && ticket===gitRead && navigation===contextKey();if(api.status?.capabilities?.workspace_git_hunks || hunkActions.state(project)){await hunkActions.reconcile(project);if(!current())return;}if(api.status?.capabilities?.workspace_git_revert || revertActions.state(project)){const selected={...project},receipt=await revertActions.reconcile(selected);if(receipt && receipt.state!=='unknown')revertOutcomes.set(revertKey(selected),receipt);if(!current())return;}if(api.status?.capabilities?.workspace_git_index_actions || indexActions.state(project)){const selected={...project},receipt=await indexActions.reconcile(selected);if(receipt && receipt.state!=='unknown')indexOutcomes.set(indexKey(selected),receipt);if(!current())return;}renderHunkPending();renderRevertPending();renderIndexPending();const result=await request('/git/status');if(!current())return;
            gitStatus=result;await loadPushStatus(current);if(!current())return;gitList.replaceChildren();legacyGitWrites=[];gitBranch.textContent=result.branch || (result.available?'非 Git 项目':'Git 不可用');
            commit.disabled=!result.repository || gitWriting || saving || hunkLocked() || Boolean(branchWriting) || !commitEntries(canIncludeCommit()).length;
            if(modern){await changesView.refresh(result);if(!current())return;await loadBranches().catch(error=>{if(current()){branchData=null;branchNote.textContent=error.message;updateBranchControls();}});if(current() && history.open)await loadHistory().catch(error=>{if(current())historyStatus.textContent=error.message;});return;}
            for(const entry of result.entries || []) {
                const row=make('div','pw-git-row');row.append(make('span','pw-git-state',entry.index_status+entry.worktree_status));
                row.append(act(entry.path,()=>loadDiff(entry.path,false)));
                const write=(label,operation)=>{const action=act(label,()=>gitMutation('/git/'+operation,{paths:[entry.path]}));action.disabled=hunkLocked() || gitWriting || Boolean(branchWriting);legacyGitWrites.push(action);return action;};
                if(![' ','?'].includes(entry.index_status))row.append(act('已暂存',()=>loadDiff(entry.path,true)),write('取消暂存','unstage'));
                if(entry.worktree_status!==' ')row.append(write('暂存','stage'));
                gitList.append(row);
            }
            if(!result.entries?.length){diffRead++;diff.textContent='';gitList.append(make('p','pw-hint',result.repository?'工作区没有更改。':result.reason || '此项目尚未使用 Git。'));}
            await loadBranches().catch(error=>{if(stamp===epoch){branchData=null;branchNote.textContent=error.message;updateBranchControls();}});
            if(stamp===epoch && history.open)await loadHistory().catch(error=>historyStatus.textContent=error.message);
        }
        async function loadDiff(path,staged) {const stamp=epoch,ticket=++diffRead;const result=await request('/git/diff?path='+encodeURIComponent(path)+'&staged='+staged);if(stamp===epoch && ticket===diffRead)renderUnifiedDiff(diff,result.diff,doc);}
        async function gitMutation(path,body,isCommit=false,commitState=null) {
            if(hunkLocked())throw new Error('请先核对此项目的 Git 操作结果，再修改 Git。');
            if(gitWriting || branchWriting)return;if(isCommit&&!body.message)throw new Error('请填写提交说明。');
            if(commitState && !currentCommit(commitState))return false;
            const stamp=epoch,selected=commitState?.project || project,navigation=contextKey(),current=()=>stamp===epoch && navigation===contextKey();let succeeded=false;gitWriting=true;commit.disabled=true;updateBranchControls();
            try {
                await request(path,{method:'POST',body:{...body,revision:commitState?.revision || gitStatus.revision}},selected);
                succeeded=true;
                if(isCommit && commitState){if(commitDrafts.get(commitState.key)===commitState.value)commitDrafts.delete(commitState.key);if(commitDraftKey()===commitState.key && commitMessage.value===commitState.value)commitMessage.value='';}
                return true;
            } finally {
                const success=isCommit?'已创建本地提交。':'暂存状态已更新。';
                try {if(current()){await loadGit();if(succeeded && current())status.textContent=success;}}
                catch(error){if(succeeded && current())status.textContent=success+' 状态刷新失败：'+error.message;}
                finally {gitWriting=false;updateBranchControls();}
            }
        }
        const bottom=make('section','pw-terminal-bottom'),bottomStatus=make('p','pw-status');
        bottom.id='chatBottomPanel';bottom.hidden=true;bottom.setAttribute('aria-label','底部面板');bottomStatus.setAttribute('role','status');
        const bottomHide=act('隐藏底部面板',()=>{if(!touchView())return;setBottom(false,true);viewChanged();focusComposer?.();});
        bottomHide.hidden=true;doc.querySelector('.chat-main')?.append(bottom);bottom.append(bottomStatus);
        function setBottom(visible,userAction=false){
            if(visible===!bottom.hidden)return;
            if(userAction && boundView)boundView.bottomEditRevision=boundView.revision;
            bottom.hidden=!visible;bottomHide.hidden=!visible;
            doc.querySelector('#chatBottomPanelButton')?.setAttribute('aria-pressed',String(visible));
            if(visible){bottom.append(sections.terminal);sections.terminal.hidden=false;}
            else {content.append(sections.terminal);sections.terminal.hidden=currentTab!=='terminal';cancelTerminalActivation();}
        }
        function terminalVisible(){return !bottom.hidden || !panel.hidden && currentTab==='terminal';}
        function terminalNotice(){return bottom.hidden?status:bottomStatus;}
        async function openBottomTerminal(location,isCurrent){
            if(currentTab==='terminal'){
                if(!panel.hidden)closeWorkspace(false);
                await showTab('files',{focus:false,restoreFile:false});
                if(!isCurrent())return false;
            }
            setBottom(true,true);bottomStatus.textContent='';
            await openTerminalView(location.terminalId,{focus:location.focus!==false,launch:location.launchTerminal===true,
                expectedRegistry:location.terminalRegistryId,generation:location.generation});
            return isCurrent();
        }
        async function toggleTerminalPanel(location,isCurrent){
            const key=identityKey(viewIdentity());
            if(!key || !isCurrent() || !await syncView({restore:false}) || key!==identityKey(viewIdentity()) || !isCurrent() || !touchView())return;
            try {
                if(location==='bottom'){
                    if(!bottom.hidden){setBottom(false,true);focusComposer?.();return;}
                    await openBottomTerminal({launchTerminal:true},()=>key===identityKey(viewIdentity()) && isCurrent());
                }else{
                    if(!panel.hidden && currentTab==='terminal'){closeWorkspace(false);focusComposer?.();return;}
                    await open({tab:'terminal',terminalLocation:'right',launchTerminal:true,isCurrent});return;
                }
            }finally{if(isCurrent())viewChanged();}
        }
        const terminalToolbar=make('div','pw-toolbar pw-terminal-toolbar'),terminalTabs=make('div','pw-terminal-tabs'),terminalHost=make('div','pw-terminal-host');
        terminalTabs.setAttribute('role','tablist');terminalTabs.setAttribute('aria-label','终端会话');
        terminalHost.id='pw-terminal-output';terminalHost.setAttribute('role','tabpanel');terminalHost.setAttribute('aria-label','终端输出');
        const createTerminal=act('新建终端',newTerminal),claimTerminal=act('关联到当前聊天',claimLegacyTerminal);claimTerminal.hidden=true;terminalToolbar.append(terminalTabs,createTerminal,claimTerminal,act('关闭终端',closeTerminal),bottomHide);
        const terminalHint=make('p','pw-hint','终端在项目目录启动，使用当前 Windows 账户权限。');
        const checkPermission=act('重新检查权限',()=>openTerminalView(null,{launch:true}));checkPermission.hidden=true;
        sections.terminal.append(terminalToolbar,terminalHint,checkPermission,terminalHost);
        function selectTerminalTab(tab,focus){
            if(touchView())return attachTerminal(tab.value,false,{focus}).catch(report).finally(viewChanged);
        }
        function terminalTab(session){
            const tab=make('button','pw-terminal-tab',terminalLabel(session));tab.type='button';tab.value=session.id;tab.id='pw-terminal-tab-'+session.id;
            tab.setAttribute('role','tab');tab.setAttribute('aria-controls',terminalHost.id);tab.setAttribute('aria-selected','false');
            tab.tabIndex=terminalTabs.children.length?-1:0;
            tab.onclick=event=>selectTerminalTab(tab,event?.detail!==0);
            tab.onkeydown=event=>{
                if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
                event.preventDefault();
                const tabs=Array.from(terminalTabs.children),i=tabs.indexOf(tab);
                const next=event.key==='Home'?tabs[0]:event.key==='End'?tabs[tabs.length-1]:tabs[(i+tabs.length+(event.key==='ArrowRight'?1:-1))%tabs.length];
                next.focus({preventScroll:true});
                return selectTerminalTab(next,false);
            };
            return tab;
        }
        function markTerminalTab(id){
            terminalHost.removeAttribute('aria-labelledby');
            for(const tab of terminalTabs.children){
                const selected=tab.value===id;
                tab.setAttribute('aria-selected',String(selected));tab.tabIndex=selected?0:-1;
                if(selected){
                    terminalHost.setAttribute('aria-labelledby',tab.id);
                    tab.scrollIntoView?.({block:'nearest',inline:'nearest'});
                }
            }
        }
        function guestTerminal(){return root.ChatWslTerminalConnection?.binding(openTargetOwner(),getConversation()) || null;}
        const guestConnection=root.ChatWslTerminalConnection?.create({current:guestTerminal,call:(...args)=>api.call(...args),operationId:()=>root.crypto.randomUUID().replace(/-/g,'')});
        function terminalContext(){const identity=scopedViews && boundView?{...boundView.identity}:null;return {project:{...project},identity,guest:guestTerminal(),remote:Boolean(getTerminalHost()),bound:!!identity && identity.kind!=='draft' && (getConversation()?.wsl_target?api.status?.capabilities?.wsl_workspace_terminals:api.status?.capabilities?.conversation_terminals)===true,navigation:contextKey(),epoch};}
        function currentTerminal(context,target=terminal){return context && context.epoch===epoch && context.navigation===contextKey() && (context.remote?root.ChatWslTerminalConnection?.same(context.guest,guestTerminal()):!getTerminalHost()) && context.project.id===getProject()?.id && context.project.path===getProject()?.path && (!scopedViews || identityKey(context.identity)===identityKey(viewIdentity())) && target===terminal && terminalVisible();}
        function terminalRequest(path,options,context=terminalContext()){
            if(context.remote){
                if(!context.bound || !context.guest || !guestConnection)throw Error('当前服务无法访问此 WSL 聊天的终端。');
                return guestConnection.request(context.guest,path,options);
            }
            const prefix=context.bound?'/conversations/'+encodeURIComponent(context.identity.conversationId)+'/workspace':base(context.project);
            return api.call(prefix+'/terminals'+path,options);
        }
        function verifiedTerminal(session,context,registry,id){
            if(!session?.id || id && session.id!==id || context.bound && (session.conversation_id!==context.identity.conversationId || typeof session.registry_id!=='string' || !session.registry_id || registry && session.registry_id!==registry))throw new Error('终端身份已失效，请重新打开此聊天。');
            return session;
        }
        function terminalLabel(session){
            let title=session.title || session.id.slice(0,8);
            if(session.title){
                const sameTitle=terminalSessions.filter(item=>item.title===session.title);
                if(sameTitle.length>1)title+=' '+(sameTitle.indexOf(session)+1);
            }
            return title+({seeded:' · 待连接',activating:' · 连接中',exited:' · 已退出',closed:' · 已关闭',invalidated:' · 已失效',expired:' · 已过期',failed:' · 启动失败'}[session.activation_state] || (session.running?'':' · 已退出'));
        }
        function terminalStatus(session){
            terminalStatusRevision++;
            terminalState=session.activation_state || (session.running?'running':'exited');terminalRunning=terminalState==='running' && session.running!==false;
            const entry=terminalSessions.find(item=>item.id===(session.id || terminalId));
            if(entry){
                Object.assign(entry,session);
                const tab=Array.from(terminalTabs.children).find(item=>item.value===entry.id),label=terminalLabel(entry);
                if(tab && tab.textContent!==label)tab.textContent=label;
            }
            if(terminal){terminal.options.disableStdin=!terminalRunning;terminal.options.cursorBlink=terminalRunning;}
            const labels={seeded:'已继承终端输出，正在连接独立会话…',activating:'正在连接独立终端…',exited:'终端进程已退出。',closed:'终端已关闭。',invalidated:'终端所属聊天或目录已失效。',expired:'终端已过期。',failed:'终端启动失败。'};
            terminalNotice().textContent=terminalRunning?'':session.reason || labels[terminalState] || '终端暂不可用。';
        }
        function cancelTerminalActivation(){if(terminalActivationFrame!==null){root.cancelAnimationFrame(terminalActivationFrame);terminalActivationFrame=null;}}
        function scheduleTerminalActivation(context,target,id,registry){
            const key=registry+'\n'+id;cancelTerminalActivation();if(context.remote || !context.bound || terminalState!=='seeded' || terminalActivations.has(key))return;
            terminalActivationFrame=root.requestAnimationFrame(async()=>{
                terminalActivationFrame=null;if(!currentTerminal(context,target) || terminalId!==id || terminalRegistryId!==registry || terminalState!=='seeded' || terminalActivations.has(key))return;
                terminalActivations.add(key);terminalStatus({activation_state:'activating',running:false});
                try{const session=verifiedTerminal(await terminalRequest('/'+encodeURIComponent(id)+'/activate',{method:'POST',body:{expected_registry_id:registry,cols:target.cols,rows:target.rows}},context),context,registry,id);if(!currentTerminal(context,target) || terminalId!==id)return;terminalStatus(session);pollTerminal();}
                catch(error){if(currentTerminal(context,target) && terminalId===id){terminalRunning=false;target.options.disableStdin=true;target.options.cursorBlink=false;terminalNotice().textContent=error.message;}}
                finally{terminalActivations.delete(key);}
            });
        }
        async function openTerminalView(preferredId,{focus=true,expectedRegistry,generation,launch=false}={}) {
            const context=terminalContext();let result;try{result=await terminalRequest('',undefined,context);}catch(error){if(currentTerminal(context))throw error;return;}if(!currentTerminal(context))return;
            if(expectedRegistry && result.registry_id!==expectedRegistry)throw new Error('动作终端实例已变化，未创建或启动其他终端。');
            terminalGuestBound=context.remote;
            terminalHint.textContent=context.remote?'终端在项目目录启动，使用所选 WSL 用户的权限。':'终端在项目目录启动，使用当前 Windows 账户权限。';
            checkPermission.hidden=true;createTerminal.disabled=terminalStarting;
            terminalSessions=(result.sessions || []).map(session=>verifiedTerminal(session,context,result.registry_id));
            const preferred=preferredId && terminalSessions.find(session=>session.id===preferredId);
            if(preferredId && (!preferred || generation!=null && (preferred.generation??0)<generation))throw new Error('动作终端尚未找到，请重新打开原操作终端。');
            terminalClaim=null;claimTerminal.hidden=true;
            terminalTabs.replaceChildren();terminalHost.removeAttribute('aria-labelledby');
            if(!result.available){
                if(context.remote){
                    terminal?.dispose();terminal=null;fit=null;terminalRunning=false;terminalHost.replaceChildren();createTerminal.disabled=true;
                    checkPermission.hidden=false;
                    terminalNotice().textContent=result.reason==='terminal_permission_required'?root.ChatWslTerminalConnection.permissionText(result.permission_path):result.reason || 'WSL 终端暂不可用。';
                }else terminalNotice().textContent=result.reason || '终端组件不可用。';
                return;
            }
            if(context.remote)terminalNotice().textContent='';
            for(const session of terminalSessions)terminalTabs.append(terminalTab(session));
            if(preferredId && terminalSessions.some(s=>s.id===preferredId))await attachTerminal(preferredId,true,{focus});
            else if(terminalId && terminalSessions.some(s=>s.id===terminalId))await attachTerminal(terminalId,false,{focus});
            else if(launch && !terminalId && context.bound && terminalSessions.length)await attachTerminal(terminalSessions[0].id,false,{focus});
            else if(launch && !terminalId)await newTerminal();
            else {cancelTerminalActivation();terminal?.dispose();terminal=null;fit=null;const unavailable=scopedViews && [...forkViews.values()].find(item=>identityKey(item.destinationIdentity)===identityKey(context.identity) && item.terminalTransfer?.state==='unavailable');terminalHost.textContent=terminalId?'此聊天的终端已不可用，请新建或选择终端。':unavailable?unavailable.terminalTransfer.message || '来源终端不可用，未创建继承会话。':'点击“新建终端”开始，或选择已有终端。';
                if(terminalId && !terminalRegistryId && !context.remote && context.bound && result.scope?.conversation_id===context.identity.conversationId && result.scope.project_id===context.project.id && typeof result.registry_id==='string' && result.registry_id){terminalClaim={context,id:terminalId,registry:result.registry_id};claimTerminal.hidden=false;terminalHost.textContent='此终端尚未关联到当前聊天，可明确关联后继续使用。';}
            }
        }
        async function claimLegacyTerminal(){
            const claim=terminalClaim;if(!claim || !currentTerminal(claim.context) || claim.id!==terminalId)return;
            let result;try{result=await terminalRequest('/'+encodeURIComponent(claim.id)+'/claim',{method:'POST',body:{expected_registry_id:claim.registry}},claim.context);}catch(error){if(terminalClaim===claim && currentTerminal(claim.context) && claim.id===terminalId)throw error;return;}
            if(terminalClaim!==claim || !currentTerminal(claim.context) || claim.id!==terminalId)return;const session=verifiedTerminal(result,claim.context,claim.registry,claim.id);terminalRegistryId=session.registry_id;terminalClaim=null;claimTerminal.hidden=true;await openTerminalView(session.id);
        }
        async function newTerminal() {
            if(terminalStarting)return;terminalStarting=true;createTerminal.disabled=true;
            const context=terminalContext();cancelTerminalActivation();terminal?.dispose();terminal=null;terminalId=null;terminalRegistryId=null;terminalHost.textContent='正在新建终端…';
            try {const result=await terminalRequest('',{method:'POST',body:{cols:90,rows:24,shell:root.AgentSettings?.get().terminal_shell || 'powershell'}},context);
                if(!currentTerminal(context))return;const session=verifiedTerminal(result.session || result,context);await openTerminalView(session.id);
            } catch(error){if(currentTerminal(context))throw error;}finally {terminalStarting=false;createTerminal.disabled=false;}
        }
        async function attachTerminal(id,fresh=false,{focus=true}={}) {
            if(!id)return;const context=terminalContext();if(id===terminalId && terminalRegistryId && !context.bound)throw new Error('当前服务无法恢复已关联的终端。');const session=verifiedTerminal(terminalSessions.find(item=>item.id===id),context,id===terminalId?terminalRegistryId:null);if(!currentTerminal(context))return;
            markTerminalTab(id);
            if(terminal && terminalId===id && currentTerminal(terminalScope) && (session.generation??0)<(terminal.environmentGeneration??0))return;
            if(terminal && terminalId===id && currentTerminal(terminalScope) && (terminal.environmentGeneration??0)===(session.generation??0)){fit?.fit();if(focus)terminal.focus();pollTerminal();scheduleTerminalActivation(context,terminal,id,terminalRegistryId);return;}
            cancelTerminalActivation();terminal?.dispose();terminalHost.replaceChildren();terminalId=id;terminalScope=context;terminalRegistryId=context.bound?session.registry_id:null;sequence=0;terminalReplaying=!fresh;terminalStatus(session);
            const appearance=root.StudioAppearance?.get();
            const lib=root.WorkspaceLibraries;terminal=new lib.Terminal({cursorBlink:terminalRunning,disableStdin:!terminalRunning,convertEol:false,fontSize:appearance?.codeFontSize ?? 12,fontFamily:appearance?.codeFontFamily || 'Consolas,monospace',scrollback:5000,theme:terminalTheme()});terminal.environmentGeneration=session.generation??0;fit=new lib.FitAddon();terminal.loadAddon(fit);terminal.open(terminalHost);
            terminal.attachCustomKeyEventHandler?.(event=>!['toggleTerminal','toggleBottomPanel'].some(action=>root.AgentSettings?.matchesShortcut?.(action,event)));
            fit.fit();
            let inputChain=Promise.resolve();
            const inputTarget=terminal;
            const failure=error=>{if(currentTerminal(context,inputTarget))report(error);};
            terminal.onData(data=>{if(!currentTerminal(context,inputTarget) || !terminalRunning || (terminalReplaying && terminalReport(data)))return;for(let start=0;start<data.length;start+=8192){const chunk=data.slice(start,start+8192);inputChain=inputChain.then(()=>currentTerminal(context,inputTarget) && terminalRunning?terminalRequest('/'+encodeURIComponent(id)+'/input',{method:'POST',body:{data:chunk}},context):undefined);}inputChain=inputChain.catch(failure);});
            terminal.onResize(({cols,rows})=>{if(currentTerminal(context,inputTarget) && terminalRunning)terminalRequest('/'+encodeURIComponent(id)+'/resize',{method:'POST',body:{cols,rows}},context).catch(failure);});
            try{if(terminalRunning)await terminalRequest('/'+encodeURIComponent(id)+'/resize',{method:'POST',body:{cols:terminal.cols,rows:terminal.rows}},context);}catch(error){if(currentTerminal(context,inputTarget))throw error;return;}if(!currentTerminal(context,inputTarget))return;if(focus)terminal.focus();pollTerminal();scheduleTerminalActivation(context,inputTarget,id,terminalRegistryId);
        }
        function terminalTheme() {const style=root.getComputedStyle(panel);return {background:style.getPropertyValue('--chat-panel').trim()||'#181c24',foreground:style.getPropertyValue('--chat-text').trim()||'#ddd'};}
        async function pollTerminal() {
            if(!terminal || polling===terminal || !terminalId || !terminalVisible())return;
            const id=terminalId,context=terminalScope,target=terminal,stateRevision=terminalStatusRevision;if(!currentTerminal(context,target))return;polling=target;let more=false;
            try {const result=await terminalRequest('/'+encodeURIComponent(id)+'?after_sequence='+sequence,undefined,context);
                if(id!==terminalId || !currentTerminal(context,target))return;const session=verifiedTerminal(result.session,context,terminalRegistryId,id);
                if((session.generation??0)<(target.environmentGeneration??0))return;
                if((session.generation??0)!==(target.environmentGeneration??0)){
                    const listed=terminalSessions.find(item=>item.id===id);if(!listed)throw new Error('动作终端已不在当前聊天中，请重新读取终端列表。');
                    Object.assign(listed,session);await attachTerminal(id,false,{focus:false});return;
                }
                more=!!result.has_more;
                let output=result.truncated?'\r\n[较早的终端输出已省略]\r\n':'';
                for(const event of result.events || []){if(event.sequence>sequence){output+=event.data;sequence=event.sequence;}}
                if(output)target.write(output,()=>{if(target===terminal && !result.has_more)terminalReplaying=false;});
                else if(!result.has_more)terminalReplaying=false;
                if(!result.has_more && stateRevision===terminalStatusRevision)terminalStatus(session);
            } catch(error){if(id===terminalId && currentTerminal(context,target) && stateRevision===terminalStatusRevision){terminalNotice().textContent=error.message;terminalRunning=false;target.options.disableStdin=true;target.options.cursorBlink=false;}}
            finally{if(polling===target)polling=null;if(currentTerminal(context,target) && terminalId && (terminalRunning || more || terminalState==='activating'))root.setTimeout(()=>{if(currentTerminal(context,target))pollTerminal();},500);}
        }
        async function closeTerminal() {if(!terminalId)return;const id=terminalId,context=terminalScope || terminalContext();cancelTerminalActivation();try{await terminalRequest('/'+encodeURIComponent(id),{method:'DELETE'},context);}catch(error){if(id===terminalId && currentTerminal(context))throw error;return;}if(id===terminalId && currentTerminal(context)){terminal?.dispose();terminal=null;terminalId=null;terminalRegistryId=null;terminalHost.replaceChildren();await openTerminalView();}}
        const previewBar=make('form','pw-toolbar'), previewUrl=make('input','pw-preview-url'), preview=make('iframe','pw-preview-frame');previewUrl.type='url';previewUrl.placeholder='http://127.0.0.1:3000';previewUrl.setAttribute('aria-label','本机预览地址');
        preview.title='项目网页预览';preview.setAttribute('sandbox','allow-scripts allow-forms allow-downloads');preview.referrerPolicy='no-referrer';
        const go=make('button','pw-action','打开');go.type='submit';previewBar.append(previewUrl,go);sections.preview.append(previewBar,preview);
        previewBar.onsubmit=event=>{event.preventDefault();if(!touchView())return;try{preview.src=localPreviewUrl(previewUrl.value);status.textContent='正在加载本机页面；如页面拒绝嵌入，请在浏览器打开该地址。';viewChanged();}catch(error){report(error);}};
        preview.onload=()=>{if(preview.src)status.textContent='';};
        function viewIdentity() {
            const selected=getProject(),conversation=getConversation(),identity={owner:openTargetOwner(),conversationId:conversation?.id,projectId:selected?.id,root:selected?.path};
            if(conversation==null){identity.kind='draft';identity.conversationId=null;}
            if(!selected?.id && (api.status?.capabilities?.selected_folder_files===true || guestTerminal())){identity.filesOnly=true;identity.projectId=null;identity.root=null;}
            return identityKey(identity)?identity:null;
        }
        function identityKey(identity) {return draftScopeKey(identity) && (identity.kind==='draft'?identity.conversationId===null:typeof identity.conversationId==='string' && identity.conversationId.length>0)?JSON.stringify([identity.kind==='draft'?'draft':'chat',identity.owner,identity.conversationId,identity.projectId,identity.root]):null;}
        function draftScopeKey(identity) {if(identity?.filesOnly===true && identity.projectId===null && identity.root===null && typeof identity.owner==='string' && identity.owner)return JSON.stringify([identity.owner,'files-only',identity.kind,identity.conversationId]);return identity && ['owner','projectId','root'].every(key=>typeof identity[key]==='string' && identity[key].length>0)?JSON.stringify([identity.owner,identity.projectId,identity.root]):null;}
        function bindDrafts(identity) {
            const key=draftScopeKey(identity);if(!key){drafts=new Map();return;}
            if(!draftScopes.has(key))draftScopes.set(key,{identity:{owner:identity.owner,projectId:identity.projectId,root:identity.root,...(identity.filesOnly?{filesOnly:true,kind:identity.kind,conversationId:identity.conversationId}:{})},drafts:new Map()});
            drafts=draftScopes.get(key).drafts;
        }
        const copyState=value=>JSON.parse(JSON.stringify(value));
        function nextRevision(owner){const revision=(workspaceRevisions.get(owner) || 0)+1;workspaceRevisions.set(owner,revision);return revision;}
        function touchView() {
            if(!scopedViews || !boundView)return true;
            const key=identityKey(boundView.identity);if(key!==identityKey(viewIdentity()))return false;
            if(applyingViews.has(key)){notify?.('工作区状态正在保存，请稍后再试。');return false;}
            boundView.needsRestore=false;boundView.touched=true;boundView.revision=nextRevision(boundView.identity.owner);return true;
        }
        function viewChanged() {
            if(!scopedViews || !boundView || identityKey(boundView.identity)!==identityKey(viewIdentity()))return;
            const previous=JSON.stringify(boundView.snapshot || emptyView(boundView.identity));captureView();if(previous!==JSON.stringify(boundView.snapshot))onStateChange();
        }
        function emptyView(identity){return {version:1,identity:{...identity},open:false,tab:'files',files:[],activeFile:null,treePath:'',preview:{input:'',url:''},terminalId:null,terminalRegistryId:null};}
        function cleanSnapshot(value,owner) {
            if(![1,2].includes(value?.version) || !identityKey(value.identity) || value.identity.owner!==owner || typeof value.open!=='boolean' || !Object.hasOwn(sections,value.tab) || !Array.isArray(value.files))throw new Error('工作区描述无效。');
            const identity={owner,conversationId:value.identity.conversationId,projectId:value.identity.projectId,root:value.identity.root};if(value.identity.kind==='draft')identity.kind='draft';if(value.identity.filesOnly===true)identity.filesOnly=true;
            const descriptor=item=>{if(directFile(item)){if(typeof item.absolute_path!=='string'||!item.absolute_path||typeof item.name!=='string'||!item.name||/[\\/]/.test(item.name)||!item.target&&item.path!==item.name||!/^[A-Za-z0-9_-]{32}$/.test(item.scope_id)||!/^[a-f0-9]{32}$/.test(item.scope_epoch))throw new Error('精确文件描述无效。');}else if(picked(item)){if(typeof item.path!=='string'||!item.path||/[\\:\u0000-\u001f]/.test(item.path)||item.path.split('/').some(part=>!part||part==='.'||part==='..'))throw new Error('文件路径无效。');}else projectFilePath({id:identity.projectId,path:identity.root},item.path);if(value.version===2 && item.target && (typeof item.target!=='string' || !/^[A-Za-z0-9_-]{32,80}$/.test(item.target)))throw new Error('语言目标描述无效。');if(value.version===2 && !temporaryFile(item) && item.root_id && (!item.root || typeof item.root!=='string' || typeof item.root_id!=='string' || typeof item.roots_revision!=='string' || !item.roots_revision))throw new Error('工作区目录描述无效。');return {path:item.path,...(value.version===2?fileScope(item):{})};};
            const seen=new Set(),files=value.files.map(item=>{const entry=descriptor(item),key=fileKey(entry,{id:identity.projectId});if(seen.has(key))throw new Error('工作区文件重复。');seen.add(key);return {...entry,...(typeof item.tabId==='string' && /^pw-file-tab-\d+$/.test(item.tabId)?{tabId:item.tabId}:{})};});
            const active=value.activeFile===null?null:descriptor(typeof value.activeFile==='string'?{path:value.activeFile}:value.activeFile);
            if(active && !seen.has(fileKey(active,{id:identity.projectId})) || typeof value.treePath!=='string' || typeof value.preview?.input!=='string' || typeof value.preview?.url!=='string' || value.terminalId!==null && (typeof value.terminalId!=='string' || !value.terminalId) || value.terminalRegistryId!=null && (typeof value.terminalRegistryId!=='string' || !value.terminalRegistryId || !value.terminalId))throw new Error('工作区描述无效。');
            if(value.treePath){if(picked(value.treeScope)){if(/[\\:\u0000-\u001f]/.test(value.treePath)||value.treePath.split('/').some(part=>!part||part==='.'||part==='..'))throw new Error('文件路径无效。');}else projectFilePath({id:identity.projectId,path:identity.root},value.treePath);}if(value.preview.url)localPreviewUrl(value.preview.url);
            return {version:value.version,identity,open:value.open,...(value.wslTerminal===true?{wslTerminal:true}:{}),...(value.bottomTerminalOpen===true?{bottomTerminalOpen:true}:{}),tab:value.tab,files,activeFile:value.version===2?active:value.activeFile,treePath:value.treePath,...(value.version===2 && value.treeScope?{treeScope:fileScope(value.treeScope)}:{}),preview:{input:value.preview.input,url:value.preview.url},terminalId:value.terminalId,terminalRegistryId:value.terminalRegistryId || null};
        }
        function recordFromSnapshot(snapshot,revision=0,touched=false) {
            const p={id:snapshot.identity.projectId},files=new Map(),active=new Map();for(const item of snapshot.files){const key=fileKey(item,p);if(item.tabId)fileTabSequence=Math.max(fileTabSequence,Number(item.tabId.slice(12)));files.set(key,{key,projectId:p.id,file:{path:item.path,...fileScope(item)},tabId:item.tabId || 'pw-file-tab-'+(++fileTabSequence),stale:true});}
            if(snapshot.activeFile)active.set(p.id,fileKey(typeof snapshot.activeFile==='string'?{path:snapshot.activeFile}:snapshot.activeFile,p));
            return {identity:{...snapshot.identity},files,active,snapshot,revision,touched,needsRestore:snapshot.open || snapshot.bottomTerminalOpen===true};
        }
        function exportState(owner=openTargetOwner()) {
            if(!scopedViews || !owner || owner!==openTargetOwner())return null;
            if(boundView?.identity.owner===owner)captureView();
            const operations=new Map([...preparedForkViews,...forkViews]),owned=[...operations.values()].filter(item=>item.sourceIdentity.owner===owner),handoffs=owned.filter(item=>item.kind==='handoff');
            return copyState({schema:'890-workspace-state',version:1,owner,revision:workspaceRevisions.get(owner) || 0,views:[...views.values()].filter(record=>record.identity.owner===owner).map(record=>({snapshot:record.snapshot || emptyView(record.identity),revision:record.revision || 0,touched:!!record.touched})),forks:owned.filter(item=>item.kind!=='handoff'),...(handoffs.length?{handoffs}:{})});
        }
        function forkIdentity(source,destination) {
            return identityKey(source) && identityKey(destination) && source.kind!=='draft' && destination.kind!=='draft' && source.owner===destination.owner && source.projectId===destination.projectId && source.root===destination.root && source.conversationId!==destination.conversationId;
        }
        function handoffIdentity(source,destination) {
            return identityKey(source) && identityKey(destination) && source.kind!=='draft' && destination.kind!=='draft' && source.owner===destination.owner && source.root!==destination.root && source.conversationId!==destination.conversationId;
        }
        function captureHandoffState(identity) {
            if(!identityKey(identity) || identity.kind==='draft' || identity.owner!==openTargetOwner())throw new Error('交接工作区来源无效。');
            const view=snapshotFor(identity),scope=draftScopes.get(draftScopeKey(identity));
            return copyState({version:view?.version || 1,identity,view,files:[...scope?.drafts || []].map(([key,value])=>({...value,path:value.path || key.slice(identity.projectId.length+1)}))});
        }
        function copyHandoffDrafts(item,captured) {
            const key=item.sourceIdentity.owner+'\n'+item.operationId,previous=handoffDrafts.get(key);
            if(previous){if(identityKey(previous.sourceIdentity)!==identityKey(item.sourceIdentity) || identityKey(previous.destinationIdentity)!==identityKey(item.destinationIdentity))throw new Error('交接草稿操作身份不可更改。');item.snapshot=cleanSnapshot(previous.snapshot,item.sourceIdentity.owner);if(identityKey(item.snapshot.identity)!==identityKey(item.destinationIdentity) || item.snapshot.terminalId || item.snapshot.preview.url)throw new Error('交接工作区记录无效。');return;}
            const targetKey=draftScopeKey(item.destinationIdentity),target=draftScopes.get(targetKey);
            if(target?.drafts.size){item.state='conflict';return;}
            const source=draftScopes.get(draftScopeKey(item.sourceIdentity)),files=new Map();
            for(const value of captured || [...source?.drafts || []].map(([name,value])=>({...value,path:value.path || name.slice(item.sourceIdentity.projectId.length+1)}))){
                if(temporaryFile(value) || value.target || value.root_id && !value.primary)continue;
                const path=value.path;projectFilePath({id:item.destinationIdentity.projectId,path:item.destinationIdentity.root},path);
                const scope=item.mapped_primary || {},descriptor={path,...scope};
                files.set(fileKey(descriptor,{id:item.destinationIdentity.projectId}),{content:value.content,revision:value.revision,...(scope.root_id?{...descriptor,...(!value.root_id || value.scopeUnverified?{scopeUnverified:true}:{})}:{})});
            }
            const identity={owner:item.destinationIdentity.owner,projectId:item.destinationIdentity.projectId,root:item.destinationIdentity.root},next={identity,drafts:files},marker={operationId:item.operationId,sourceIdentity:copyState(item.sourceIdentity),destinationIdentity:copyState(item.destinationIdentity),snapshot:copyState(item.snapshot)};
            const scopes=new Map(draftScopes);scopes.set(targetKey,next);
            const saved=JSON.stringify({version:1,scopes:[...scopes.values()].filter(scope=>scope.drafts.size).map(scope=>({...scope.identity,files:[...scope.drafts]})),handoffs:[...handoffDrafts.values(),marker]});
            root.sessionStorage.setItem(scopedDraftKey,saved);
            if(root.sessionStorage.getItem(scopedDraftKey)!==saved)throw new Error('交接文件草稿未能保存，请保留原页面后重试。');
            draftScopes.set(targetKey,next);handoffDrafts.set(key,marker);
            if(draftScopeKey(boundView?.identity)===targetKey)drafts=files;
        }
        function cleanTerminalTransfer(value){
            if(value==null)return null;
            if(typeof value.registryId!=='string' || !value.registryId || typeof value.sourceSessionId!=='string' || !value.sourceSessionId || !['preparing','ready','unavailable'].includes(value.state) || value.state==='ready' && (typeof value.sessionId!=='string' || !value.sessionId || value.sessionId===value.sourceSessionId) || value.state!=='ready' && value.sessionId!=null)throw new Error('终端继承描述无效。');
            return {registryId:value.registryId,sourceSessionId:value.sourceSessionId,state:value.state,sessionId:value.sessionId || null,...(typeof value.message==='string'?{message:value.message.slice(0,500)}:{})};
        }
        // The debounced draft may still describe the previous layout when a tab reloads.
        const bottomReloadKey='890-workspace-bottom-reload';
        root.addEventListener('pagehide',()=>{
            const client=root.StudioSession?.clientId;
            if(!client || !boundView?.bottomEditRevision || identityKey(boundView.identity)!==identityKey(viewIdentity()))return;
            const saved=captureView();
            const checkpoint={client,identity:saved.identity,revision:boundView.revision,open:!!saved.bottomTerminalOpen};
            try{root.sessionStorage.setItem(bottomReloadKey,JSON.stringify(checkpoint));}catch(_){}
        });
        function bottomReloadCheckpoint(owner){
            try{
                const saved=JSON.parse(root.sessionStorage.getItem(bottomReloadKey));
                return saved && saved.client===root.StudioSession?.clientId && saved.identity?.owner===owner && identityKey(saved.identity) &&
                    Number.isSafeInteger(saved.revision) && saved.revision>0 && typeof saved.open==='boolean'?saved:null;
            }catch(_){return null;}
        }
        function restoreState(state) {
            const checkpoint=bottomReloadCheckpoint(openTargetOwner());
            if(!state && checkpoint)state={schema:'890-workspace-state',version:1,owner:checkpoint.identity.owner,revision:0,views:[],forks:[]};
            if(!scopedViews || state?.schema!=='890-workspace-state' || state.version!==1 || !state.owner || state.owner!==openTargetOwner() || !Number.isSafeInteger(state.revision) || state.revision<0 || !Array.isArray(state.views) || state.views.length>20 || !Array.isArray(state.forks) || state.handoffs!==undefined && !Array.isArray(state.handoffs))return false;
            if((workspaceRevisions.get(state.owner) || 0)>state.revision || [...views.values()].some(record=>record.identity.owner===state.owner && record.touched))return false;
            try {
                const records=new Map(),operations=new Map();
                for(const item of state.views){const snapshot=cleanSnapshot(item.snapshot,state.owner),key=identityKey(snapshot.identity);if(records.has(key) || !Number.isSafeInteger(item.revision) || item.revision<0 || item.revision>state.revision || typeof item.touched!=='boolean')return false;records.set(key,recordFromSnapshot(snapshot,item.revision,item.touched));}
                if(state.forks.some(item=>item.kind!==undefined) || (state.handoffs || []).some(item=>item.kind!=='handoff'))return false;
                for(const item of [...state.forks,...state.handoffs || []]){
                    if(typeof item.operationId!=='string' || !item.operationId || operations.has(item.operationId) || !(item.kind==='handoff'?handoffIdentity:forkIdentity)(item.sourceIdentity,item.destinationIdentity) || item.sourceIdentity.owner!==state.owner || !['preparing','pending','applied','conflict','unavailable'].includes(item.state) || !Number.isSafeInteger(item.targetRevision) || item.targetRevision<0 || item.targetRevision>state.revision)return false;
                    const snapshot=item.snapshot===null?null:cleanSnapshot(item.snapshot,state.owner),transfer=cleanTerminalTransfer(item.terminalTransfer);
                    if(item.kind==='handoff' && (transfer || snapshot?.terminalId || snapshot?.preview.url))return false;
                    if(snapshot && (identityKey(snapshot.identity)!==identityKey(item.destinationIdentity) || snapshot.terminalId!==null && (transfer?.state!=='ready' || snapshot.terminalId!==transfer.sessionId || snapshot.terminalRegistryId!==transfer.registryId)) || transfer?.state==='ready' && (!snapshot || snapshot.terminalId!==transfer.sessionId || snapshot.terminalRegistryId!==transfer.registryId) || ['preparing','pending','applied'].includes(item.state) && !snapshot || item.state==='preparing' && transfer?.state!=='preparing' || transfer?.state==='preparing' && item.state!=='preparing')return false;
                    operations.set(item.operationId,{...(item.kind==='handoff'?{kind:'handoff'}:{}),operationId:item.operationId,sourceIdentity:copyState(item.sourceIdentity),destinationIdentity:copyState(item.destinationIdentity),state:item.state,snapshot,targetRevision:item.targetRevision,unsupported:Array.isArray(item.unsupported)?item.unsupported.filter(kind=>kind==='terminal'):[],...(item.mapped_primary?{mapped_primary:fileScope(item.mapped_primary)}:{}),...(Array.isArray(item.unmapped_files)?{unmapped_files:item.unmapped_files.filter(entry=>entry && typeof entry.path==='string' && (entry.root_id || directFile(entry)) && identityKey(entry.sourceIdentity)===identityKey(item.sourceIdentity)).map(entry=>({path:entry.path,...fileScope(entry),sourceIdentity:copyState(item.sourceIdentity),dirty:entry.dirty===true,reason:'destination_root_not_registered'}))}:{}),...(transfer?{terminalTransfer:transfer}:{})});
                }
                let revision=state.revision;
                if(checkpoint){
                    const key=identityKey(checkpoint.identity),record=records.get(key);
                    if(checkpoint.revision>(record?.revision || 0) && (record || checkpoint.revision>state.revision)){
                        const snapshot=record?.snapshot || emptyView(checkpoint.identity);
                        if(checkpoint.open)snapshot.bottomTerminalOpen=true;else delete snapshot.bottomTerminalOpen;
                        records.set(key,recordFromSnapshot(snapshot,checkpoint.revision,true));revision=Math.max(revision,checkpoint.revision);
                    }
                }
                for(const [key,record] of views)if(record.identity.owner===state.owner)views.delete(key);for(const [key,record] of records)views.set(key,record);while(views.size>20)views.delete(views.keys().next().value);
                for(const [key,item] of forkViews)if(item.sourceIdentity.owner===state.owner)forkViews.delete(key);for(const [key,item] of operations)forkViews.set(state.owner+'\n'+key,item);workspaceRevisions.set(state.owner,revision);return true;
            }catch(_){return false;}
        }
        function serializeStateWrite(work){const pending=stateWrites.then(work);stateWrites=pending.catch(()=>{});return pending;}
        function transferResult(item){return {operationId:item.operationId,state:item.state,destinationIdentity:copyState(item.destinationIdentity),unsupported:[...item.unsupported],...(item.unmapped_files?.length?{unmapped_files:copyState(item.unmapped_files)}:{})};}
        async function saveTransfer(item,target) {
            const owner=item.sourceIdentity.owner,payload=exportState(owner);if(!payload || typeof commitState!=='function')throw new Error('工作区状态保存不可用。');
            const collection=item.kind==='handoff'?'handoffs':'forks';payload.revision=nextRevision(owner);payload[collection]=(payload[collection] || []).filter(value=>value.operationId!==item.operationId);payload[collection].push(copyState(item));
            if(target){payload.views=payload.views.filter(value=>identityKey(value.snapshot.identity)!==identityKey(target.identity));payload.views.push({snapshot:copyState(target.snapshot),revision:target.revision,touched:!!target.touched});}
            const targetKey=target && identityKey(target.identity),previous=targetKey && views.get(targetKey),previousRevision=previous?.revision;let published=false;
            const publish=()=>{
                if(published)return;forkViews.set(owner+'\n'+item.operationId,item);
                if(target && views.get(targetKey)===previous && previous?.revision===previousRevision && !previous?.touched){
                    views.set(targetKey,target);
                    // A late receipt publishes data only. The normal sync path renders it without replacing newer user choices.
                    if(boundView===previous){boundView=target;openFiles=target.files;activeFiles=target.active;target.needsApply=true;}
                }
                published=true;
            };
            if(await commitState(copyState(payload),publish)!==true || !published)throw new Error('工作区状态保存未确认，请重试。');
            return transferResult(item);
        }
        function stageForkView(args) {return stageView(args,false);}
        function stageHandoffView(args) {return stageView(args,true);}
        function stageView({operationId,sourceIdentity,destinationIdentity,capture}={},handoff=false) {
            return serializeStateWrite(async()=>{
                if(typeof operationId!=='string' || !operationId || !(handoff?handoffIdentity:forkIdentity)(sourceIdentity,destinationIdentity) || sourceIdentity.owner!==openTargetOwner())throw new Error('分叉工作区身份或目录无效。');
                const key=sourceIdentity.owner+'\n'+operationId,existing=forkViews.get(key) || preparedForkViews.get(key);
                if(existing){if((existing.kind==='handoff')!==handoff || identityKey(existing.sourceIdentity)!==identityKey(sourceIdentity) || identityKey(existing.destinationIdentity)!==identityKey(destinationIdentity))throw new Error('分叉操作身份不可更改。');if(!forkViews.has(key)){await saveTransfer(existing);preparedForkViews.delete(key);}return existing.state==='preparing'?finishTerminalTransfer(existing):transferResult(existing);}
                if(capture!==undefined && (!handoff || ![1,2].includes(capture?.version) || identityKey(capture.identity)!==identityKey(sourceIdentity) || !Array.isArray(capture.files) || capture.files.some(item=>typeof item?.content!=='string' || typeof item?.revision!=='string')))throw new Error('交接工作区快照无效。');
                if(capture)for(const item of capture.files)projectFilePath({id:sourceIdentity.projectId,path:sourceIdentity.root},item.path);
                const source=capture?capture.view===null?null:cleanSnapshot(capture.view,sourceIdentity.owner):snapshotFor(sourceIdentity);
                if(source && identityKey(source.identity)!==identityKey(sourceIdentity))throw new Error('交接工作区快照归属不符。');
                const target=views.get(identityKey(destinationIdentity)),snapshot=source?cleanSnapshot({...source,identity:destinationIdentity,terminalId:null,terminalRegistryId:null},sourceIdentity.owner):null,terminalTransfer=!handoff && !source?.wslTerminal && source?.terminalId && source.terminalRegistryId?{registryId:source.terminalRegistryId,sourceSessionId:source.terminalId,state:'preparing',sessionId:null}:null;
                const item={...(handoff?{kind:'handoff'}:{}),operationId,sourceIdentity:copyState(sourceIdentity),destinationIdentity:copyState(destinationIdentity),state:target?.touched?'conflict':source?terminalTransfer?'preparing':'pending':'unavailable',snapshot,targetRevision:target?.revision || 0,unsupported:source?.terminalId && !terminalTransfer?['terminal']:[],...(!target?.touched && terminalTransfer?{terminalTransfer}:{})};
                if(handoff && snapshot?.version===2){
                    const destination={id:destinationIdentity.projectId,path:destinationIdentity.root},mapped=await resolveFileScope(destination),draftItems=capture?.files || [...draftScopes.get(draftScopeKey(sourceIdentity))?.drafts || []].map(([key,value])=>({...value,path:value.path || key.slice(sourceIdentity.projectId.length+1)}));
                    if(!mapped.root_id)throw new Error('多目录工作区交接需要当前目录身份能力；来源草稿已保留。');
                    const unmapped=new Map();for(const entry of [...snapshot.files,...draftItems])if(temporaryFile(entry) || entry.target || entry.root_id && !entry.primary)unmapped.set(fileKey(entry,{id:sourceIdentity.projectId}),{path:entry.path,...fileScope(entry),sourceIdentity:copyState(sourceIdentity),dirty:draftItems.some(value=>value.root_id===entry.root_id && value.path===entry.path),reason:'destination_root_not_registered'});
                    item.unmapped_files=[...unmapped.values()];item.mapped_primary=mapped;
                    snapshot.files=snapshot.files.filter(entry=>!temporaryFile(entry) && !entry.target && (!entry.root_id || entry.primary)).map(entry=>({...entry,...mapped}));
                    const active=typeof snapshot.activeFile==='string'?{path:snapshot.activeFile}:snapshot.activeFile;
                    snapshot.activeFile=active && !temporaryFile(active) && !active.target && (!active.root_id || active.primary)?{path:active.path,...mapped}:null;
                    if(snapshot.treeScope?.root_id && !snapshot.treeScope.primary)snapshot.treePath='';snapshot.treeScope=mapped;
                    if(item.unmapped_files.length)notify?.('额外目录中的 '+item.unmapped_files.length+' 个文件未迁移；草稿保留在来源聊天，可返回来源继续编辑。');
                }
                if(source?.wslTerminal && snapshot){delete snapshot.wslTerminal;delete snapshot.bottomTerminalOpen;}
                if(snapshot?.tab==='terminal' && !terminalTransfer){snapshot.tab=snapshot.files.length?'files':'preview';if(!snapshot.files.length && !snapshot.preview.url)snapshot.open=false;}
                if(handoff && snapshot){snapshot.preview={input:snapshot.preview.input,url:''};if(snapshot.tab==='preview')snapshot.tab='files';}
                if(handoff && item.state==='pending')copyHandoffDrafts(item,capture?.files);
                preparedForkViews.set(key,item);await saveTransfer(item);preparedForkViews.delete(key);return item.state==='preparing'?finishTerminalTransfer(item):transferResult(item);
            });
        }
        async function finishTerminalTransfer(item){
            if(typeof inheritForkTerminals!=='function')throw new Error('终端继承接口尚不可用，请稍后重试此分叉。');
            const transfer=item.terminalTransfer,result=await inheritForkTerminals({operationId:item.operationId,sourceIdentity:copyState(item.sourceIdentity),destinationIdentity:copyState(item.destinationIdentity),registryId:transfer.registryId,sessionIds:[transfer.sourceSessionId]}),mapped=result?.sessions?.[0];
            if(result?.operation_id!==item.operationId || result.source_conversation_id!==item.sourceIdentity.conversationId || result.conversation_id!==item.destinationIdentity.conversationId || result.registry_id!==transfer.registryId || !['completed','partial','unavailable'].includes(result.status) || !Array.isArray(result.sessions) || result.sessions.length!==1 || mapped.source_session_id!==transfer.sourceSessionId || !['ready','unavailable'].includes(mapped.state) || result.status==='unavailable' && mapped.state==='ready' || mapped.state==='ready' && !['seeded','activating','running','exited','closed','invalidated','expired','failed'].includes(mapped.activation_state))throw new Error('终端继承回执身份不匹配。');
            const resolved=cleanTerminalTransfer({...transfer,state:mapped.state,sessionId:mapped.state==='ready'?mapped.session_id:null,message:mapped.message}),snapshot={...item.snapshot,terminalId:resolved.sessionId,terminalRegistryId:resolved.state==='ready'?resolved.registryId:null};
            return saveTransfer({...item,state:'pending',snapshot,terminalTransfer:resolved,unsupported:resolved.state==='ready'?[]:['terminal']});
        }
        function consumeForkView(identity) {
            const identityId=identityKey(identity);if(consumingViews.has(identityId))return consumingViews.get(identityId);
            if(![...forkViews.values()].some(value=>value.state==='pending' && identityKey(value.destinationIdentity)===identityKey(identity)))return Promise.resolve(false);
            const pending=serializeStateWrite(async()=>{
                const key=identityKey(identity),item=[...forkViews.values()].find(value=>value.state==='pending' && identityKey(value.destinationIdentity)===key);if(!item || identity.owner!==openTargetOwner())return false;
                const record=views.get(key);if(record?.touched || (record?.revision || 0)!==item.targetRevision){await saveTransfer({...item,state:'conflict'});return false;}
                applyingViews.add(key);
                try {const target=recordFromSnapshot(copyState(item.snapshot),nextRevision(identity.owner));await saveTransfer({...item,state:'applied'},target);return true;}
                finally {applyingViews.delete(key);}
            });
            consumingViews.set(identityId,pending);const release=()=>{if(consumingViews.get(identityId)===pending)consumingViews.delete(identityId);};pending.then(release,release);return pending;
        }
        function viewSnapshot() {
            const active=file || openFiles.get(activeFiles.get(projectKey(project)))?.file,multi=modernFiles() || [...openFiles.values()].some(entry=>entry.file.root_id || directFile(entry.file) || entry.file.target);
            return {version:multi?2:1,identity:{...boundView.identity},open:!panel.hidden,...(terminalGuestBound && (terminalId || !bottom.hidden || currentTab==='terminal')?{wslTerminal:true}:{}),...(!bottom.hidden?{bottomTerminalOpen:true}:{}),tab:viewerTabs.has(currentTab)?'files':currentTab,files:[...openFiles.values()].map(entry=>({path:entry.file.path,tabId:entry.tabId,...fileScope(entry.file)})),activeFile:active?(multi?{path:active.path,...fileScope(active)}:active.path):null,treePath,...(multi?{treeScope:fileScope(treeScope)}:{}),preview:{input:previewUrl.value,url:preview.getAttribute('src') || ''},terminalId,terminalRegistryId};
        }
        function captureView() {
            if(!boundView)return null;if(boundView.needsApply || boundView.needsRestore)return copyState(boundView.snapshot);remember();const snapshot=viewSnapshot();if(JSON.stringify(snapshot)!==JSON.stringify(boundView.snapshot || emptyView(boundView.identity))){boundView.revision=nextRevision(boundView.identity.owner);}boundView.snapshot=snapshot;return copyState(snapshot);
        }
        function snapshotFor(identity) {
            const key=identityKey(identity);if(!key || identity.kind==='draft' || identity.owner!==openTargetOwner())return null;
            if(key===identityKey(boundView?.identity))captureView();
            const snapshot=views.get(key)?.snapshot;return snapshot?JSON.parse(JSON.stringify(snapshot)):null;
        }
        function resetWorkspace(selected) {
            remember();retireAutosaves();rememberCommitDraft();setBottom(false);closeWorkspace(false);epoch++;workspaceNavigation=null;project=selected;treePath='';treeScope=null;clearEditor();fileTabsSignature='';renderFileTabs();tree.replaceChildren();location.textContent='';status.textContent='';
            gitStatus=null;branchData=null;branchRead++;historyRead++;branchSelect.replaceChildren();branchName.value='';branchNote.textContent='';historyList.replaceChildren();historyStatus.textContent='';historyOffset=null;historyMore.hidden=true;sections.files.inert=branchLocked();restoreCommitDraft();updateBranchControls();
            gitList.replaceChildren();legacyGitWrites=[];diff.textContent='';terminal?.dispose();terminal=null;terminalId=null;terminalRegistryId=null;terminalScope=null;terminalState=null;terminalClaim=null;claimTerminal.hidden=true;terminalRunning=false;fit=null;terminalHost.replaceChildren();terminalTabs.replaceChildren();terminalHost.removeAttribute('aria-labelledby');terminalSessions=[];preview.removeAttribute('src');previewUrl.value='';
        }
        function applyView(snapshot) {
            if(boundView)boundView.needsApply=false;
            currentTab=Object.hasOwn(sections,snapshot?.tab)?snapshot.tab:'files';treePath=snapshot?.treePath || '';treeScope=snapshot?.treeScope || null;terminalGuestBound=Boolean(getConversation()?.wsl_target);
            const sameHostKind=Boolean(snapshot?.wslTerminal)===terminalGuestBound;
            terminalId=sameHostKind?snapshot?.terminalId || null:null;terminalRegistryId=sameHostKind?snapshot?.terminalRegistryId || null:null;
            previewUrl.value=snapshot?.preview?.input || '';if(snapshot?.preview?.url)preview.src=localPreviewUrl(snapshot.preview.url);
            for(const [id,node] of Object.entries(sections)){node.hidden=id!==currentTab;tabButtons[id].setAttribute('aria-selected',String(id===currentTab));}
            fileTabsSignature='';renderFileTabs();
        }
        function syncView(options={}) {
            if(!scopedViews || options.restore===false)return syncViewNow(options);
            const key=identityKey(viewIdentity()),navigation=contextKey(),previous=syncingViews.get(key);if(previous?.navigation===navigation)return previous.promise;
            const promise=syncViewNow(options);syncingViews.set(key,{navigation,promise});const release=()=>{if(syncingViews.get(key)?.promise===promise)syncingViews.delete(key);};promise.then(release,release);return promise;
        }
        async function syncViewNow({restore=true,focus=false}={}) {
            if(!scopedViews)return true;
            const identity=viewIdentity(),key=identityKey(identity);
            if(!key || key!==identityKey(boundView?.identity) || boundView?.needsApply){
                captureView();resetWorkspace(identity?getProject():null);boundView=null;openFiles=new Map();activeFiles=new Map();bindDrafts(identity);
                if(!key){currentTab='files';renderFileTabs();return false;}
                let record=views.get(key);if(!record)record={identity:{...identity},files:new Map(),active:new Map(),snapshot:null,revision:0,touched:false};
                views.delete(key);views.set(key,record);while(views.size>20)views.delete(views.keys().next().value);
                boundView=record;openFiles=record.files;activeFiles=record.active;record.needsRestore=!!(record.snapshot?.open || record.snapshot?.bottomTerminalOpen);applyView(record.snapshot);
            }
            const stamp=epoch,navigation=contextKey();await consumeForkView(identity);
            if(stamp!==epoch || navigation!==contextKey() || key!==identityKey(viewIdentity()))return false;
            const record=views.get(key);
            // Restoring a saved draft may remove the provisional view while the fork check is pending.
            if(!record){boundView=null;return syncViewNow({restore,focus});}
            if(record!==boundView || record.needsApply){resetWorkspace(getProject());boundView=record;openFiles=record.files;activeFiles=record.active;applyView(record.snapshot);}
            if(restore && record.needsRestore){
                const snapshot=record.snapshot,bottomEditRevision=record.bottomEditRevision;
                if(snapshot?.open)await open({focus,restoring:true});
                if(record!==boundView || navigation!==contextKey())return false;
                if(snapshot?.bottomTerminalOpen && bottomEditRevision===record.bottomEditRevision && (getProject()?.id || guestTerminal())){
                    setBottom(true);await openTerminalView(null,{focus:false});
                }
                if(record===boundView)record.needsRestore=false;
            }return true;
        }
        function invalidateDisk(identity){
            if(!scopedViews || !identity || !['owner','root'].every(key=>typeof identity[key]==='string' && identity[key].length>0))return false;
            let matched=false;
            for(const record of views.values())if(record.identity.owner===identity.owner && record.identity.root===identity.root){
                if(record===boundView && identityKey(record.identity)===identityKey(viewIdentity()))record.snapshot=captureView();
                if(record===boundView)clearProjectImage();
                for(const entry of record.files.values()){entry.stale=true;destroyFileEditor(entry);}fileLanguage?.syncDocuments();
                if(record.snapshot){record.snapshot.preview.url='';record.snapshot.terminalId=null;record.snapshot.terminalRegistryId=null;}
                record.needsApply=true;matched=true;
            }
            return matched;
        }
        async function refreshDisk(identity) {
            const key=identityKey(identity),navigation=contextKey();
            if(!scopedViews || !key || key!==identityKey(viewIdentity()))return false;
            const snapshot=key===identityKey(boundView?.identity)?captureView():null;
            invalidateDisk(identity);
            if(snapshot){
                snapshot.preview.url='';snapshot.terminalId=null;snapshot.terminalRegistryId=null;
                boundView.snapshot=snapshot;
                await syncViewNow({focus:false});
            }
            return navigation===contextKey() && key===identityKey(viewIdentity());
        }
        async function restoreView(snapshot,{focus=false}={}) {
            if(!scopedViews || ![1,2].includes(snapshot?.version) || !identityKey(snapshot.identity) || identityKey(snapshot.identity)!==identityKey(viewIdentity()))return false;
            const navigation=contextKey(),syncing=syncView({restore:false}),stamp=epoch;await syncing;if(stamp!==epoch || navigation!==contextKey() || identityKey(viewIdentity())!==identityKey(snapshot.identity) || identityKey(boundView?.identity)!==identityKey(snapshot.identity))return false;
            const saved=cleanSnapshot(snapshot,openTargetOwner()),files=new Map();
            if(!Array.isArray(saved.files) || saved.files.some(entry=>typeof entry.path!=='string' || !entry.path))return false;
            if(saved.preview?.url)localPreviewUrl(saved.preview.url);
            // Keep the old editor alive until its accepted save and newer buffered input settle.
            const previousFiles=openFiles;
            for(const entry of previousFiles.values())if(entry.autosave?.state().saving){
                await entry.autosave.save();
                if(stamp!==epoch || navigation!==contextKey() || openFiles!==previousFiles || identityKey(viewIdentity())!==identityKey(snapshot.identity) || identityKey(boundView?.identity)!==identityKey(snapshot.identity))return false;
            }
            remember();for(const item of saved.files){const key=fileKey(item);files.set(key,openFiles.get(key) || {key,projectId:projectKey(project),file:{path:item.path,...fileScope(item)},tabId:'pw-file-tab-'+(++fileTabSequence),stale:true});}
            retireAutosaves();setBottom(false);closeWorkspace(false);epoch++;clearEditor();boundView.files=openFiles=files;boundView.active=activeFiles=new Map();
            const active=saved.activeFile && fileKey(typeof saved.activeFile==='string'?{path:saved.activeFile}:saved.activeFile);if(active && files.has(active))activeFiles.set(projectKey(project),active);
            terminal?.dispose();terminal=null;fit=null;terminalHost.replaceChildren();preview.removeAttribute('src');boundView.snapshot=saved;applyView(saved);
            if(saved.open)await open({focus,restoring:true});
            if(saved.bottomTerminalOpen && navigation===contextKey() && identityKey(viewIdentity())===identityKey(saved.identity)){
                setBottom(true);await openTerminalView(null,{focus:false});
            }
            return true;
        }
        async function open(location={}) {
            if(location.isCurrent && !location.isCurrent())return false;
            if(scopedViews){const key=identityKey(viewIdentity()),navigation=contextKey(),syncing=syncView({restore:false}),stamp=epoch;if(!await syncing || stamp!==epoch || navigation!==contextKey() || key!==identityKey(viewIdentity()))return;}
            if(location.isCurrent && !location.isCurrent())return false;
            if(scopedViews && location.focus!==false && !touchView())return;
            try {
            invalidateFileActions();
            closeGitMenu();if(gitPanelContext && !currentCommit(gitPanelContext))closeGitPanel(false);
            const selected=getProject();
            if(location.tab==='terminal' && location.terminalLocation && selected?.id){
                if(location.terminalLocation==='bottom'){
                    const navigation=contextKey(),key=identityKey(viewIdentity());
                    return await openBottomTerminal(location,()=>navigation===contextKey() && key===identityKey(viewIdentity()) && (!location.isCurrent || location.isCurrent()));
                }
                setBottom(false,true);
            }
            if(getTerminalHost() && !location.path && location.directory===undefined && (location.tab || currentTab)==='terminal'){
                if(!guestTerminal() || api.status?.capabilities?.wsl_workspace_terminals!==true)return false;
                title.textContent=guestTerminal().root;
                for(const [id,tab] of Object.entries(tabButtons))tab.disabled=id!=='terminal' && id!=='files' && !selected?.id;
                panel.hidden=false;doc.body.classList.add('project-workspace-open');
                await showTab('terminal',{focus:location.focus!==false,restoring:location.restoring,launchTerminal:location.launchTerminal===true});
                return !location.isCurrent || location.isCurrent();
            }
            if(!selected?.id && !temporaryFile(location) && !temporaryFile(treeScope)){notify?.('请先选择项目或文件夹，再打开文件。');return;}
            if(location.expectedRoot && !picked(location) && (!location.root_id && selected.path!==location.expectedRoot || location.projectId!==selected.id))return false;
            const navigation=contextKey(),changed=project?.id!==selected?.id || project?.path!==selected?.path || navigation!==workspaceNavigation;
            if(commitContext && !currentCommit(commitContext))closeCommitDialog(false);
            if(project?.id!==selected?.id){closeViewerTabs();remember();retireAutosaves();rememberCommitDraft();closeCommitDialog(false);epoch++;project=selected;treePath='';treeScope=null;clearEditor();renderFileTabs();gitStatus=null;branchData=null;branchSelect.replaceChildren();branchName.value='';branchNote.textContent='';historyList.replaceChildren();historyStatus.textContent='';historyOffset=null;historyMore.hidden=true;sections.files.inert=branchLocked();restoreCommitDraft();updateBranchControls();diff.textContent='';terminal?.dispose();terminal=null;terminalId=null;terminalHost.replaceChildren();preview.removeAttribute('src');previewUrl.value='';}
            if(changed){revertConfirmation.close();workspaceNavigation=navigation;gitRead++;diffRead++;gitStatus=null;gitList.replaceChildren();legacyGitWrites=[];diff.textContent='';updateBranchControls();changesView.prepare();}
            title.textContent=selected?.name || '文件';for(const [id,tab] of Object.entries(tabButtons))tab.disabled=!selected?.id && id!=='files';panel.hidden=false;doc.body.classList.add('project-workspace-open');
            const stamp=epoch;if(directFile(location)||directFile(treeScope)&&!location.path&&location.directory===undefined&&!location.root_id&&!picked(location)){if(await showExactFile(location.path?location:treeScope)===false)return false;}else if(picked(location)||picked(treeScope)){const authority=picked(location)?location:treeScope;if(!folders()?.live(authority)){treeScope=fileScope(authority);tree.replaceChildren(make('p','pw-hint','所选文件夹授权已失效，请重新选择原文件夹。'));}else if(await loadTree(location.directory!==undefined?location.directory:location.path?location.path.split('/').slice(0,-1).join('/'):treePath,0,location.expectedRoot,location)===false)return false;}else if(await loadTree(location.directory!==undefined?location.directory:location.path ? location.path.split('/').slice(0,-1).join('/') : treePath,0,location.expectedRoot,location)===false)return false;
            if(stamp!==epoch || project?.id!==selected?.id || getProject()?.id!==selected?.id || panel.hidden)return;
            await showTab(location.path || location.directory!==undefined ? 'files' : Object.hasOwn(sections,location.tab) ? location.tab : currentTab,{focus:location.focus!==false,restoring:location.restoring,launchTerminal:location.launchTerminal===true,restoreFile:!location.path && location.directory===undefined,terminalId:location.terminalId,terminalRegistryId:location.terminalRegistryId,generation:location.generation});
            if(stamp!==epoch || navigation!==contextKey() || panel.hidden || location.isCurrent && !location.isCurrent())return false;
            if(location.sourceCurrent && !location.sourceCurrent())return false;
            if(location.path && !await openFile(location.path,true,location))return false;
            if(scopedViews && boundView)boundView.needsRestore=false;
            return true;
            }finally{if(scopedViews && location.focus!==false)viewChanged();}
        }
        async function toggleNavigator(selected,isCurrent,focusChat){
            const matches=()=>isCurrent() && getProject()?.id===selected.id && getProject()?.path===selected.path;
            if(!matches())return;
            if(!panel.hidden && currentTab==='files' && !file && project?.id===selected.id && project.path===selected.path && !temporaryFile(treeScope) && (!treeScope?.root || treeScope.root===selected.path)){
                await close.onclick();
                if(matches() && panel.hidden)focusChat();
                return;
            }
            const previousFileTarget=fileReadTarget;
            fileRead++;
            if(filesBusy())await prepareFiles();
            if(!matches())return;
            const scope=await resolveFileScope(selected,{expectedRoot:selected.path},{isCurrent:matches});
            if(!matches() || previousFileTarget!==fileReadTarget)return;
            if(!await open({...scope,projectId:selected.id,expectedRoot:selected.path,directory:'',isCurrent:matches}) || !matches())return;
            // A file opened while the tree was loading is the user's newer navigation.
            if(previousFileTarget!==fileReadTarget)return;
            if(file){remember();clearEditor(false);activeFiles.delete(projectKey(project));renderFileTabs();viewChanged();}
            (tree.querySelector('.pw-file') || reloadTree).focus({preventScroll:true});
        }
        async function showExactFile(scope){
            const stamp=epoch,navigation=contextKey(),ticket=++treeRead;scope=fileScope(scope);tree.removeAttribute('role');delete tree.dataset.directory;
            if(picked(treeScope))folders()?.release(treeScope,'tree');treeScope=scope;treePath='';up.disabled=true;reloadTree.disabled=true;location.textContent=scope.absolute_path;tree.replaceChildren();
            const row=act(scope.name,()=>openFile(scope.name,true,scope)),more=act('⋯',()=>showFileMenu({...scope,file_scope_kind:'direct-file',kind:'file',path:scope.name},more)),wrapper=make('div','pw-file-row');row.classList.add('pw-file');more.setAttribute('aria-label',scope.name+' 更多操作');more.setAttribute('aria-haspopup','menu');more.setAttribute('aria-expanded','false');wrapper.append(row,more);tree.append(wrapper);
            if(!folders()?.live(scope)){tree.append(make('p','pw-hint','文件授权已失效，请重新打开原路径；草稿仍保留。'));return true;}
            const result=await folders().directAncestors(scope);
            if(ticket!==treeRead || stamp!==epoch || navigation!==contextKey() || scope.scope_id!==treeScope?.scope_id)return false;
            const ancestors=make('div','pw-file-ancestors');ancestors.setAttribute('aria-label','文件所在目录');
            for(const item of result.items){const button=act(item.label,async()=>{if(ticket!==treeRead || stamp!==epoch || navigation!==contextKey())return;button.disabled=true;try{const selected=await folders().directAncestor(scope,item.ancestor_id);folders().retain(selected,'handoff');try{if(ticket!==treeRead || stamp!==epoch || navigation!==contextKey())return;await open({...selected,directory:''});}finally{folders().release(selected,'handoff');}}finally{button.disabled=item.available!==true;}});button.disabled=item.available!==true;button.title=item.reason || item.absolute_path;ancestors.append(button);}tree.prepend(ancestors);return true;
        }
        async function openDirectSelection({scope,selection,signal,isCurrent,sourceCurrent,richPreview}){
            const current=()=>!signal?.aborted && (!isCurrent || isCurrent()) && scope.owner===openTargetOwner() && scope.navigation===contextKey() && (scope.projectId || null)===(getProject()?.id || null) && (scope.root || null)===(getProject()?.path || null) && (scope.conversationId || null)===(getConversation()?.id || null);
            if(!current() || !['file','directory'].includes(selection?.entry_kind))return {opened:false};
            if(selection.kind==='project')return openSearchResult({scope,item:{...selection,kind:selection.entry_kind},signal,isCurrent,sourceCurrent,richPreview});
            if(!temporaryFile(selection) || !folders()?.live(selection))return {opened:false};
            const opened=await open({...fileScope(selection),signal,isCurrent:current,sourceCurrent,richPreview,...(selection.entry_kind==='directory'?{directory:selection.path}:{path:directFile(selection)?selection.name:selection.path})});
            return {opened:!!opened&&current(),kind:selection.entry_kind,path:selection.absolute_path,focus:()=>{if(current()&&!panel.hidden){if(selection.entry_kind==='file')focusRichFile();else(tree.querySelector('button') || up).focus();}}};
        }
        async function openSearchResult({scope,item,signal,isCurrent,sourceCurrent,richPreview}) {
            if(scope.picked){const current=()=>!signal?.aborted && (!isCurrent || isCurrent()) && scope.owner===openTargetOwner() && scope.navigation===contextKey() && (scope.projectId || null)===(getProject()?.id || null) && (scope.root || null)===(getProject()?.path || null) && (getConversation()?.id || null)===(scope.conversationId || null);
                if(!current() || !folders()?.live(scope.picked) || item.root_id!==scope.picked.root_id || item.root!==scope.picked.root)return {opened:false};
                const opened=await open({...scope.picked,signal,isCurrent:current,sourceCurrent,richPreview,...(item.line?{line:item.line,column:item.column,richPreview:false}:{}),...(item.kind==='directory'?{directory:item.path}:{path:item.path})});return {opened:!!opened&&current(),kind:item.kind,path:item.path,focus:()=>{if(current()&&!panel.hidden)focusRichFile();}};
            }
            const current=()=>!signal?.aborted && (!isCurrent || isCurrent()) && scope.owner===openTargetOwner() && scope.navigation===contextKey() && scope.projectId===getProject()?.id && scope.root===getProject()?.path && (getConversation()?.id || null)===(scope.conversationId || null);
            if(api.status?.capabilities?.project_file_quick_open!==true || !current() || !['file','directory'].includes(item?.kind))return {opened:false};
            if(scope.multiRoot && (!scope.roots_revision || !scope.roots?.some(entry=>entry.root_id===item.root_id && entry.path===item.root)))return {opened:false};
            const location={richPreview,...(item.line?{line:item.line,column:item.column,richPreview:false}:{}),projectId:scope.projectId,expectedRoot:scope.multiRoot?item.root:scope.root,...(scope.multiRoot?{root_id:item.root_id,expected_roots_revision:scope.roots_revision}:{}),signal,isCurrent:current,sourceCurrent,...(item.kind==='directory'?{directory:item.path}:{path:item.path})};
            const opened=await open(location);
            if(!opened || !current() || panel.hidden)return {opened:false};
            return {opened:true,kind:item.kind,path:item.path,focus:()=>{if(scope.owner===openTargetOwner() && scope.navigation===contextKey() && scope.projectId===getProject()?.id && scope.root===getProject()?.path && !panel.hidden){if(item.kind==='file')focusRichFile();else (tree.querySelector('button') || up).focus();}}};
        }
        async function revealChatReview(target,isCurrent) {
            if(!isCurrent())return false;
            if(panel.hidden || currentTab!=='git' || workspaceNavigation!==contextKey() || project?.id!==target.projectId || project?.path!==target.path){
                if(!await open({tab:'git',projectId:target.projectId,expectedRoot:target.path,isCurrent}))return false;
            }
            if(!isCurrent() || panel.hidden || currentTab!=='git')return false;
            tabButtons.git.focus({preventScroll:true});return true;
        }
        function gitCommandReady(target){
            const selected={id:target.projectId,path:target.path},key=pushKey(selected);
            return !branchWriting && !gitWriting && !saving && !hunkLocked(selected) && !pushActive && !prActive
                && ![pushRecords.get(key),prRecords.get(key)].some(record=>['running','unknown'].includes(record?.result?.state));
        }
        async function openChatGitCommand(target,id,newBranch,isCurrent,revision){
            if(!await revealChatReview(target,isCurrent) || !isCurrent())return;
            if(gitStatus?.revision!==revision)await loadGit();
            if(!isCurrent() || panel.hidden || currentTab!=='git')return;
            if(!gitStatus?.repository || !gitStatus.revision || !touchView())return;
            if(id==='git.commit'){
                if(!commit.disabled){
                    openCommitDialog();
                    if(target.managed && !pushStatus?.branch && target.newBranch && !commitNewBranch.hidden){
                        commitNewBranch.value=target.newBranch;commitNewBranch.focus();await refreshCommitBranch();
                    }
                }else if(!pushButton.hidden && !pushButton.disabled)pushButton.focus({preventScroll:true});
                else status.textContent='当前没有可提交或推送的更改。';
            }else if(!prButton.hidden && !prButton.disabled){
                await openPrDialog({fromChat:true,draft:id==='git.createDraftPullRequest',newBranch});
            }
        }
        async function openReview(target) {
            const selected=getProject(),navigation=contextKey();
            await open({tab:'git',focus:false});
            if(navigation!==contextKey() || selected?.id!==getProject()?.id || selected?.path!==getProject()?.path || panel.hidden)return false;
            await changesView.selectReview(target);return true;
        }
        async function openFileLink(link) {
            const selected=getProject(),path=relativeFilePath(link,selected);
            if(selected?.id!==link.projectId || !path)throw new Error('此文件不属于当前项目，请重新打开原对话。');
            if(!link.line && !link.column && !link.target && htmlPreviewAvailable(path) && (!richView || richEnabled({path},link)))return previewHtml(selected,path);
            await open({...link,path});
        }
        button.onclick=()=>open().catch(report);
        async function hideForNavigation(){if(!panel.hidden)await close.onclick();return panel.hidden;}
        panel.addEventListener('keydown',event=>{if(event.key==='Escape' && !event.defaultPrevented){event.preventDefault();close.click();}});
        root.addEventListener('beforeunload',event=>{remember();if(filesBusy()){event.preventDefault();event.returnValue='';}});
        root.addEventListener('pagehide',()=>{closeViewerTabs();remember();retireAutosaves();clearEditor();});
        const observer=new root.ResizeObserver(()=>{editor?.requestMeasure();revealActiveFileTab();if(terminalVisible())try{fit?.fit();}catch(_) {}});observer.observe(panel);observer.observe(terminalHost);
        root.addEventListener('studio-appearance-change',event=>{
            const family=event.detail.codeFontFamily || 'Consolas,monospace';
            if(terminal && (terminal.options.fontSize!==event.detail.codeFontSize || terminal.options.fontFamily!==family)){
                terminal.options.fontSize=event.detail.codeFontSize;
                terminal.options.fontFamily=family;
                if(terminalVisible())fit?.fit();
            }
        });
        const themeObserver=new root.MutationObserver(()=>{if(terminal)terminal.options.theme=terminalTheme();});themeObserver.observe(doc.documentElement,{attributes:true,attributeFilter:['class','data-theme']});themeObserver.observe(doc.body,{attributes:true,attributeFilter:['class','data-theme']});
        function findFileTarget(){
            if(!editor || !file || panel.hidden || editorHost.hidden || currentTab!=='files' || scopedViews && identityKey(boundView?.identity)!==identityKey(viewIdentity()))return null;
            return {view:editor,title:file.path};
        }
        return {hasFileTabs:()=>openFiles.size>0,hasReviewEdits:changesView.hasReviewEdits,findDiffTarget:changesView.findTarget,findFileTarget,fileTabAction,toggleTerminalPanel,toggleNavigator,hideForNavigation,showRichSource,fileLanguageActions:()=>[...(fileLanguage?.actions() || []),...(goToLine?.actions() || [])],open,openSearchResult,openDirectSelection,openReview,revealChatReview,gitCommandReady,openChatGitCommand,openFileLink,captureView,snapshotFor,syncView,refreshDisk,invalidateDisk,restoreView,exportState,restoreState,stageForkView,stageHandoffView,captureHandoffState,resolveFileLinks:(references,selected)=>resolveFileLinks(references,selected,api),close:()=>close.click(),prepare:prepareFiles,isBusy:filesBusy,fullChatTabs,flushDrafts:()=>{remember();for(const entry of openFiles.values())entry.autosave?.flushDraft();persistDrafts();},isDirty:()=>scopedViews?[...draftScopes.values()].some(scope=>scope.drafts.size>0):drafts.size>0,refreshReviewComments:()=>changesView.refreshReviewComments(),panel};
    }
    const exported={create,localPreviewUrl,terminalReport,relativeFilePath,resolveFileLinks,fileConflictReview,fileConflictDiff,fileConflictRows,parseUnifiedDiff,fullContextModel,fullContextSegments,fullContextBlocks,renderUnifiedDiff,renderSplitDiff,createChangesView,createHunkActions,createRevertActions,createIndexActions,createRevertConfirmation,projectFilePath};if(typeof module!=='undefined'&&module.exports)module.exports=exported;root.ChatProjectWorkspace=exported;
})(typeof window!=='undefined'?window:globalThis);
