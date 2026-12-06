(function(root) {
    'use strict';
    // Exact filenames and extensions registered with the file editor. Names such as
    // Makefile are case-sensitive before falling back to the lower-case lookup.
    const registered=new Set(('1c Appraisals BUCK BUILD Berksfile Brewfile CMakeLists.txt CODEOWNERS COMMIT_EDITMSG Capfile Dangerfile Dockerfile Gemfile Guardfile Makefile P PACKAGE R Rakefile Thorfile Tiltfile Vagrantfile WORKSPACE abap ada adb ado adoc ads apl applescript ara arb as asciidoc asm astro awk bal bas bash bat bazel be beancount bib bicep blade.php bsl builder bxl bzl bzlmod c cairo cbl cc cdc cfg cjs cl clar clj cljc cljs cls cmake cmd cob cobol coffee component.html component.ts conf config cpp cql cr cs cshtml css csv cts cue cxx cyp cypher d dart dax desktop device diff dm do dockerfile dta edge el elm env erb erl ex exs f f03 f08 f18 f77 f90 f95 feature fish fnl for frag fs fsi fsx ftl fx gd gdshader gemspec git-rebase-todo gjs gleam glsl gnuplot go gp gql graphql groovy gs gts gvy h hack haml handlebars hbs hcl hh hjson hlsl hpp hrl hs htaccess htm html http hx hxml hy imba ini j2 jade java jbuilder jinja jinja2 jison jl js json json5 jsonc jsonl jsonnet jssm jsx kql kt kts lean less lhs libsonnet liquid lisp lit ll log logo lsp ltx lua luau m makefile markdown marko mat md mdc mdown mdx mediawiki mermaid mips mjs mk mkd ml mli mll mly mm mmd mojo move mts nar nb nf nim nimble nims nix nu odin p p6 pas patch pcss php phtml pl pl6 pls plt pm po podspec polar pot potx pp pq pqm prisma pro properties proto ps1 psd1 psm1 pug purs py pyi pyw ql qml qmldir qss r rabl rake raku razor rb rbw reg regex rel res rest rkt rktl rq rs rst ru s sas sass sc scala scm scpt scss sdbl service sh shader shadergraph sky sld socket sol soy sparql spl sql ss st star sty styl stylus sv svelte svh swift t talon tasl tcl templ tex tf tfvars timer toml tres trigger ts tsp tsrx tsv tsx ttl twig txt typ v vala vapi vb vbs vert vh vhd vhdl vim vine.ts vue vv vy wasm wat wgsl wiki wit wl wy xml xsl xslt yaml yml zig zs zsh 🔥').split(' '));
    const otherPreviews=new Set('pdf doc docx odt rtf ppt pptx odp xls xlsx ods gif png jpeg jpg webp avif ico bmp tif tiff svg apng heic heif mp3 wav flac m4a ogg opus aac mp4 mov webm avi mkv m4v ipynb html htm tex zip gz 7z rar tar wasm'.split(' '));
    function applies(path) {
        const name=String(path).split(/[\\/]/).pop(),lower=name.toLowerCase(),parts=name.split('.');
        const registeredName=value=>registered.has(value)||registered.has(value.toLowerCase());
        return !!name && !otherPreviews.has(lower.split('.').pop()) && !registeredName(name)
            && !(parts.length>1 && (registeredName(parts.at(-1)) || registeredName(parts.slice(-2).join('.'))));
    }
    function create({document:doc,host,edit,notify}) {
        const make=(tag,text)=>{const n=doc.createElement(tag);if(text!==undefined)n.textContent=text;return n;};
        const controls=make('div'),menu=make('details'),trigger=make('summary','文件选项'),toggle=make('button','显示 Git 署名'),editButton=make('button','打开编辑器');
        const status=make('div'),code=make('div');
        menu.append(trigger,toggle);controls.append(menu,editButton);status.setAttribute('role','status');
        controls.className='pw-source-controls';code.className='pw-source-content';host.append(controls,status,code);
        let current=null,view=null,lookup=null,compartment=null,expanded=null,originButton=null;
        let rows=new Map(),repository=null,enabled=false,preference='';
        function closeDetails(focus=false) {
            expanded?.remove();expanded=null;
            if(originButton){originButton.setAttribute('aria-expanded','false');if(focus&&originButton.isConnected)originButton.focus();}
            originButton=null;
        }
        function addLink(label,href,parent) {
            const link=make('a',label);link.href=href;link.target='_blank';link.rel='noopener noreferrer';
            link.addEventListener('click',event=>{
                if(!current?.valid()){event.preventDefault();return;}
                const bridge=root.top?.WorkbenchDesktop;
                if(bridge?.kind==='electron'){
                    event.preventDefault();if(!event.isTrusted)return;
                    if(typeof bridge.openSourceCommitLink!=='function'){notify('重新打开桌面工作台后可打开此 GitHub 链接。');return;}
                    bridge.openSourceCommitLink(href).then(ok=>{if(!ok)notify('无法打开 GitHub 链接。');},()=>notify('无法打开 GitHub 链接。'));
                }
            });
            parent.append(link);
        }
        function details(button,row) {
            if(!current?.valid())return;
            if(originButton===button){closeDetails(true);return;}
            closeDetails();originButton=button;
            const panel=make('div');expanded=panel;panel.className='pw-source-blame-card';panel.setAttribute('role','dialog');
            panel.setAttribute('aria-label',row.summary||row.commitSha.slice(0,8));
            const title=make('strong',row.summary||row.commitSha.slice(0,8));panel.append(title);
            const field=label=>{const line=make('div');line.append(make('span',label));panel.append(line);return line;};
            const author=field('作者');if(typeof row.authorLogin==='string'&&/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?(?:\[bot\])?$/i.test(row.authorLogin))addLink('@'+row.authorLogin,'https://github.com/'+encodeURIComponent(row.authorLogin),author);else author.append(make('span',row.author||''));
            if(Number.isFinite(row.authorTime)){const date=new Date(row.authorTime*1000);if(Number.isFinite(date.getTime()))field('日期').append(make('span',date.toISOString().slice(0,10)));}
            const sha=row.commitSha.slice(0,8),commit=field('提交');
            if(repository)addLink(sha,repository+'/commit/'+row.commitSha,commit);else commit.append(make('span',sha));
            if(repository&&typeof row.summary==='string'){
                const number=row.summary.match(/\(#(\d+)\)\s*$/)?.[1]??row.summary.match(/^Merge pull request #(\d+)\b/)?.[1];
                const id=Number.parseInt(number,10);
                if(Number.isSafeInteger(id))addLink('#'+id,repository+'/pull/'+id,field('PR'));
            }
            button.setAttribute('aria-expanded','true');
            host.append(panel);
            const r=button.getBoundingClientRect(),bounds=host.getBoundingClientRect();
            panel.style.left=Math.max(0,Math.min(r.left-bounds.left,host.clientWidth-panel.offsetWidth))+'px';
            panel.style.top=Math.max(0,Math.min(r.bottom-bounds.top,host.clientHeight-panel.offsetHeight))+'px';
            panel.tabIndex=-1;panel.focus();
        }
        function decorations(lib) {
            class Author extends lib.WidgetType {
                constructor(row){super();this.row=row;}
                eq(other){return this.row===other.row;}
                toDOM(){const row=this.row,button=make('button',row.author||row.commitSha.slice(0,8));
                    button.type='button';button.className='pw-source-author';button.setAttribute('aria-label',[row.author,row.commitSha.slice(0,8),row.summary].filter(Boolean).join(' '));
                    button.setAttribute('aria-expanded','false');button.setAttribute('aria-haspopup','dialog');button.onclick=()=>details(button,row);return button;}
            }
            function visible(view){
                const marks=[];
                for(const {from,to} of view.visibleRanges){
                    for(let n=view.state.doc.lineAt(from).number,last=view.state.doc.lineAt(to).number;n<=last;n++){
                        const row=rows.get(n);if(row)marks.push(lib.Decoration.widget({widget:new Author(row),side:-1}).range(view.state.doc.line(n).from));
                    }
                }
                return lib.Decoration.set(marks,true);
            }
            return lib.ViewPlugin.fromClass(class {
                constructor(view){this.decorations=visible(view);}
                update(update){if(update.viewportChanged||update.docChanged){closeDetails();this.decorations=visible(update.view);}}
            },{decorations:v=>v.decorations});
        }
        function refreshRows(){if(view)view.dispatch({effects:compartment.reconfigure(rows.size?decorations(root.WorkspaceLibraries):[])});}
        async function read() {
            lookup?.abort();lookup=null;rows=new Map();repository=null;closeDetails();refreshRows();
            toggle.textContent=enabled?'隐藏 Git 署名':'显示 Git 署名';toggle.setAttribute('aria-pressed',String(enabled));
            status.textContent='';if(!enabled||!current?.valid())return;
            const source=current,controller=new AbortController();lookup=controller;status.textContent='正在读取 Git 提交信息…';
            try {
                const result=await source.blame(controller.signal);
                if(current!==source||controller.signal.aborted||!source.valid())return;
                if(result.revision!==source.revision)throw new Error('文件版本已变化，请重新打开。');
                if(!result.available){status.textContent=result.reason||'未找到已提交的行。';return;}
                const url=result.repositoryWebUrl;
                if(typeof url==='string' && /^https:\/\/(?:[a-z0-9-]+\.)*github\.com\/[\w.-]+\/[\w.-]+$/i.test(url))repository=url;
                for(const row of result.lines||[])if(Number.isInteger(row.lineNumber)&&row.lineNumber>0&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(row.commitSha)&&!/^0+$/.test(row.commitSha))rows.set(row.lineNumber,row);
                status.textContent='';refreshRows();
            } catch(error){if(!controller.signal.aborted&&current===source&&source.valid())status.textContent=error.message||'无法读取提交信息。';}
        }
        function clear() {
            lookup?.abort();lookup=null;current=null;closeDetails();view?.destroy();view=null;
            rows=new Map();repository=null;menu.open=false;host.hidden=true;status.textContent='';
        }
        function show(source) {
            if(current?.key===source.key&&current.owner===source.owner&&current.revision===source.revision){Object.assign(current,source);host.hidden=false;return;}
            const key='890-source-viewer-blame-'+source.owner;
            if(preference!==key){preference=key;try{enabled=root.localStorage.getItem(key)==='true';}catch{enabled=false;}}
            clear();current=source;host.hidden=false;
            const lib=root.WorkspaceLibraries;compartment=new lib.Compartment();
            view=new lib.EditorView({parent:code,state:lib.EditorState.create({doc:source.content,
                extensions:[lib.basicSetup,lib.EditorState.readOnly.of(true),lib.EditorView.editable.of(false),compartment.of([])]})});
            code.setAttribute('aria-label','只读源码');read();
        }
        toggle.onclick=()=>{if(!current?.valid())return;menu.open=false;enabled=!enabled;try{root.localStorage.setItem(preference,String(enabled));}catch{}read();trigger.focus();};
        editButton.onclick=()=>{if(current?.valid())edit();};
        host.addEventListener('keydown',event=>{if(event.key==='Escape'&&expanded){event.preventDefault();event.stopPropagation();closeDetails(true);}});
        host.addEventListener('pointerdown',event=>{if(expanded&&!expanded.contains(event.target)&&!originButton?.contains(event.target))closeDetails();});
        return {show,clear};
    }
    const api={applies,create};if(typeof module!=='undefined'&&module.exports)module.exports=api;root.ChatFileSourceViewer=api;
})(typeof window!=='undefined'?window:globalThis);
