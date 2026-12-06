(function(root){
    'use strict';
    const decisions={accept:'已接受',decline:'已拒绝',cancel:'已取消'};
    function choices(schema){
        if(Array.isArray(schema?.enum))return schema.enum.map((value,i)=>({value,label:schema.enumNames?.[i]??value}));
        return (schema?.oneOf||schema?.anyOf||[]).map(item=>({value:item.const,label:item.title??item.const}));
    }
    function urlTarget(value){
        try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password?u:null;}catch(_){return null;}
    }
    function createField({make,property,name,required,draft}){
        const label=make('label','la-question la-mcp-field'),title=property.title||name;
        label.append(make('strong','',title+(required?' *':'')));
        if(property.description)label.append(make('small','la-hint',property.description));
        const multiple=property.type==='array',boolean=property.type==='boolean';
        const options=boolean?[{value:'true',label:'是'},{value:'false',label:'否'}]:choices(multiple?property.items:property);
        const pick=boolean||multiple||options.length>0;
        const control=make(pick?'select':'input','la-mcp-input');
        const defaultValue=draft===undefined?property.default:draft;
        if(pick){
            if(multiple)control.multiple=true;
            else{const blank=make('option','','请选择');blank.value='';control.append(blank);}
            for(const [i,option] of options.entries()){
                const item=make('option','',option.label);item.value=multiple||boolean?String(option.value):String(i);control.append(item);
                if(multiple)item.selected=Array.isArray(defaultValue)&&defaultValue.includes(option.value);
            }
            if(!multiple)control.value=defaultValue===undefined?'':boolean?String(defaultValue):String(options.findIndex(o=>o.value===defaultValue));
        }else{
            const numeric=['number','integer'].includes(property.type);
            control.type=numeric?'number':property.format==='email'?'email':property.format==='date'?'date':property.format==='uri'?'url':'text';
            control.autocomplete='off';
            if(numeric){control.step='any';if(property.minimum!=null)control.min=String(property.minimum);if(property.maximum!=null)control.max=String(property.maximum);}
            if(defaultValue!==undefined)control.value=String(defaultValue);
        }
        control.required=required&&!multiple;control.setAttribute('aria-label',title);label.append(control);
        return {label,control,name,raw(){return multiple?Array.from(control.selectedOptions,o=>o.value):pick&&!boolean?options[control.value===''?-1:Number(control.value)]?.value:control.value;},
            read(){
                const value=this.raw();
                if(multiple){if(!required&&!value.length)return undefined;if(value.length<(property.minItems??0)||property.maxItems!=null&&value.length>property.maxItems)throw Error('请选择符合数量要求的选项。');return value;}
                if(value===undefined||value===''&&!pick||boolean&&value==='')return undefined;
                if(boolean)return value==='true';
                if(property.type==='integer'&&!Number.isSafeInteger(Number(value)))throw Error('请输入有效整数。');
                if(property.type==='number'||property.type==='integer')return Number(value);
                const length=Array.from(value).length;
                if(length<(property.minLength??0)||property.maxLength!=null&&length>property.maxLength)throw Error('输入的字符数与要求不符。');
                if(property.format==='date-time'&&(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(value)||Number.isNaN(Date.parse(value))))throw Error('请输入包含时区的完整日期和时间。');
                return value;
            }};
    }
    function card({doc,make,button,item,taskId,valid,answered,pending,awaiting,readOnly,drafts,draftKey,dialogs,send,openUrl,urlOpened,copyUrl,isPreparing}){
        const request=item.payload,urlMode=request.mode==='url',node=make('section','la-question-card');
        node.dataset.questionId=item.id;node.tabIndex=-1;
        node.append(make('strong','la-mcp-server','MCP · '+request.server_name),make('p','la-question-prompt',request.message));
        if(!pending||awaiting||readOnly){
            const state=answered?(decisions[item.answer?.action]||'已回答'):awaiting?(item.delivery==='unknown'?'答复是否送达尚未确认':'答复已提交，等待确认'):readOnly&&pending?'等待执行设备处理':'请求已结束';
            node.append(make('span','la-hint',state));return node;
        }
        let openedUrl=item.url_opened===true;
        const opener=button(urlMode?'查看链接请求':'查看表单',show,'la-button la-question-open');
        opener.setAttribute('aria-haspopup','dialog');node.append(opener);return node;
        function show(){
            if(!valid()||isPreparing())return;
            openedUrl=openedUrl||urlOpened();
            for(const other of dialogs)if(other.dialog.open)other.dialog.close();
            const dialog=make('dialog','la-dialog la-question-dialog'),form=make('form','la-question-form');
            dialog.setAttribute('aria-label','来自 '+request.server_name+' 的 MCP 请求');
            const head=make('div','la-dialog-head'),body=make('div','la-dialog-body'),foot=make('div','la-dialog-foot');
            head.append(make('h2','',urlMode?'需要采取行动':'填写表单'),button('关闭',()=>dialog.close()));
            body.append(make('p','la-question-prompt',request.message));
            const source=make('p','la-hint','由 '+request.server_name+' 发起请求');body.append(source);
            const fields=[],draft=drafts.get(draftKey),target=urlMode&&urlTarget(request.url);
            if(urlMode&&target){
                body.append(make('strong','',target.host),make('p','la-mcp-url',target.href));
                const links=make('div','la-dialog-foot');body.append(links);
                links.append(button('复制链接',()=>perform(()=>copyUrl(target.href),'已复制链接。')));
            }else if(urlMode)body.append(make('p','la-error','当前链接不可用。'));
            else for(const [name,property] of Object.entries(request.schema?.properties||{})){
                const field=createField({make,property,name,required:request.schema.required?.includes(name)===true,draft:draft&&Object.hasOwn(draft,name)?draft[name]:undefined});
                fields.push(field);body.append(field.label);
            }
            const notice=make('p','la-hint');notice.setAttribute('role','status');body.append(notice);
            const submit=button(urlMode?(openedUrl?'继续':'打开链接'):'提交回答',event=>{
                if(urlMode&&!openedUrl){
                    if(event.isTrusted)void perform(async()=>{await openUrl();openedUrl=true;submit.textContent='继续';},'已请求打开浏览器。');
                }else void reply('accept');
            },'la-button la-primary');
            submit.disabled=urlMode&&!target;
            foot.append(button('取消请求',()=>reply('cancel')),button('拒绝',()=>reply('decline')),submit);
            form.addEventListener('submit',event=>event.preventDefault());
            const save=()=>drafts.set(draftKey,Object.fromEntries(fields.map(f=>[f.name,f.raw()??null])));
            for(const event of ['input','change'])form.addEventListener(event,save);
            form.append(head,body,foot);dialog.append(form);doc.body.append(dialog);
            const entry={taskId,dialog};dialogs.add(entry);
            dialog.addEventListener('close',()=>{dialogs.delete(entry);dialog.remove();if(opener.isConnected)opener.focus();},{once:true});
            dialog.addEventListener('cancel',event=>{event.preventDefault();void reply('cancel');});
            dialog.showModal();(fields[0]?.control||submit).focus();
            let busy=false;
            async function perform(action,message){
                if(busy||!dialog.open||!valid()||isPreparing())return;
                busy=true;const controls=Array.from(form.elements).filter(n=>!n.disabled);
                controls.forEach(n=>{n.disabled=true;});notice.textContent='';
                try{await action();if(dialog.open && message)notice.textContent=message;}
                catch(error){if(dialog.open)notice.textContent=error.message||'操作未完成，请重试。';}
                finally{busy=false;if(dialog.open&&valid())controls.forEach(n=>{n.disabled=false;});}
            }
            async function reply(action){
                if(busy||!dialog.open||!valid()||isPreparing())return;
                let content=null;
                if(action==='accept'&&!urlMode){
                    const entries=[];
                    for(const field of fields){
                        if(!field.control.reportValidity())return;
                        try{const value=field.read();if(value!==undefined)entries.push([field.name,value]);}
                        catch(error){notice.textContent=error.message;field.control.focus();return;}
                    }
                    content=Object.fromEntries(entries);
                }
                if(action==='accept'&&urlMode&&(!target||!openedUrl))return;
                return perform(async()=>{await send({action,content});if(dialog.open)dialog.close();});
            }
        }
    }
    root.ChatMcpElicitation={card,choices,urlTarget};
    if(typeof module!=='undefined'&&module.exports)module.exports=root.ChatMcpElicitation;
})(typeof window==='undefined'?globalThis:window);
