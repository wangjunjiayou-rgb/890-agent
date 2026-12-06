(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.WorkbenchReasoningPicker = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
    'use strict';
    const labels = {none:'无', minimal:'最低', low:'轻度', medium:'中度', high:'重度', xhigh:'极高', max:'最高', ultra:'Ultra'};

    function create(options) {
        const container = options.container, doc = container.ownerDocument;
        const values = new Map();
        let model = '', supported = [], available = [], defaultValue = null, revision=0, pending=false, warningTimer=null;
        function element(tag, className, text) {
            const node = doc.createElement(tag);
            node.className = className;
            if (text) node.textContent = text;
            return node;
        }
        const panel = element('div', 'chat-reasoning-picker');
        const header = element('div', 'chat-reasoning-heading');
        const icon = element('span', 'chat-reasoning-icon');
        icon.setAttribute('aria-hidden', 'true');
        icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="m13 2-9 12h7l-1 8 10-12h-7l1-8Z"/></svg>';
        const valueLabel = element('strong', 'chat-reasoning-value');
        const reset = element('button', 'chat-reasoning-reset');
        reset.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10a9 9 0 1 1 2.5 8M3 4v6h6"/></svg>';
        reset.type = 'button'; reset.title = '恢复模型默认强度';
        reset.setAttribute('aria-label', '恢复模型默认思考强度');
        header.append(icon, valueLabel, reset);
        const modelButton = element('button', 'chat-reasoning-model');
        modelButton.type = 'button'; modelButton.disabled = !options.onModelPicker;
        const modelLabel = element('span', 'chat-reasoning-model-label');
        const chevron = element('span', 'chat-reasoning-model-chevron');
        chevron.setAttribute('aria-hidden', 'true');
        chevron.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m6 4 4 4-4 4"/></svg>';
        modelButton.append(modelLabel, chevron);
        const range = element('input', 'chat-reasoning-range');
        range.type = 'range'; range.min = '0'; range.step = '1';
        range.setAttribute('aria-label', '思考强度');
        const track = element('div','chat-effort-track');
        track.setAttribute('aria-hidden','true');
        const stops=element('div','chat-effort-stops');
        track.append(stops,element('span','chat-effort-thumb'));
        panel.append(header, modelButton, range, track); container.append(panel);

        function getValue() {
            const value = values.get(model);
            return available.includes(value) ? value : null;
        }
        function paint() {
            const displayed=options.getDisplayValue?.(model),unavailable=displayed!=null && !available.includes(displayed);
            const value = unavailable ? displayed : getValue() || defaultValue;
            const index = Math.max(0, supported.indexOf(value));
            Array.from(stops.children).forEach((stop,i)=>{stop.dataset.filled=String(i<index);});
            range.value = String(index);
            const caption=(labels[value] || value || '默认')+(unavailable?'（不可用）':'');
            range.setAttribute('aria-valuetext', caption);
            valueLabel.textContent = caption;
            reset.disabled = !unavailable && getValue() === null;
            panel.dataset.effort = value || '';
            panel.dataset.maximum = String(value==='ultra');
            const progress=(supported.length > 1 ? index / (supported.length - 1) * 100 : 0) + '%';
            panel.style.setProperty('--effort-fraction',String(supported.length>1 ? index/(supported.length-1) : 0));
            range.style.setProperty('--reasoning-progress',progress);
        }
        function render(nextModel) {
            const selectedModel = String(nextModel === undefined ? options.getModel?.() || model : nextModel);
            if (model !== selectedModel) {revision++;pending=false;}
            if(warningTimer!==null){clearTimeout(warningTimer);warningTimer=null;}modelLabel.classList?.remove('chat-reasoning-usage-warning');
            model = selectedModel;
            const info = options.getCatalog?.()?.[model];
            available = [...new Set((info?.options || []).filter(value => typeof value === 'string' && value))];
            supported = options.visibleEfforts ? options.visibleEfforts(available) : available;
            if(stops.children.length!==supported.length)stops.replaceChildren(...supported.map(()=>element('i','')));
            defaultValue = available.includes(info?.default) ? info.default : null;
            container.hidden = !supported.length;
            range.max = String(Math.max(0, supported.length - 1));
            range.disabled = pending || supported.length < 2;
            modelLabel.textContent = options.getModelLabel?.(model) || model;
            modelButton.setAttribute('aria-label', modelLabel.textContent + '，选择模型');
            paint();
        }
        function setValue(value, notify = false) {
            if (value !== null && !(notify ? supported : available).includes(value)) return false;
            if(notify && options.beforeChange){
                if(pending){paint();return false;}
                const ticket=revision,selectedModel=model,allowed=options.beforeChange(value,model);
                if(allowed && typeof allowed.then==='function'){
                    pending=true;paint();range.disabled=true;
                    return Promise.resolve(allowed).then(accepted=>{
                        if(ticket!==revision || model!==selectedModel)return false;
                        pending=false;range.disabled=supported.length<2;
                        if(accepted!==true || value!==null && !supported.includes(value) || !setValue(value)){paint();return false;}
                        options.onChange?.(value,model);return true;
                    },()=>{if(ticket===revision){pending=false;range.disabled=supported.length<2;paint();}return false;});
                }
                if(allowed!==true){paint();return false;}
            }
            if (value === null) values.delete(model);
            else values.set(model, value);
            paint();
            if (notify) options.onChange?.(value, model);
            return true;
        }
        function adjust(action) {
            if(pending || !supported.length)return false;
            const current=options.getDisplayValue?.(model) ?? getValue() ?? defaultValue;
            const index=supported.indexOf(current),last=supported.length-1;
            if(last===0 && index===0)return false;
            let next;
            switch(action){
                case 'effortIncrease': next=Math.min(index+1,last);break;
                case 'effortDecrease': next=Math.max(index-1,0);break;
                case 'effortCycle': next=index===last?0:index+1;break;
                default:return false;
            }
            return next===index || setValue(supported[next],true);
        }
        range.addEventListener('input', () => {
            const value = supported[Number(range.value)];
            if (value) {
                setValue(value, true);
                if(value==='ultra' && options.isExplicitModelSelection?.()===true){
                    if(warningTimer!==null)clearTimeout(warningTimer);
                    modelLabel.textContent='额度消耗更快';modelLabel.classList?.add('chat-reasoning-usage-warning');
                    warningTimer=setTimeout(()=>{warningTimer=null;modelLabel.classList?.remove('chat-reasoning-usage-warning');modelLabel.textContent=options.getModelLabel?.(model) || model;},2000);
                }
            }
        });
        range.addEventListener('keydown', event => {
            if (['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(event.key)) event.stopPropagation();
        });
        modelButton.addEventListener('click', () => options.onModelPicker?.(model));
        reset.addEventListener('click', () => setValue(null, true));
        render();
        return {render, getValue, setValue, setModel: render, adjust};
    }
    return {create, labels};
});
