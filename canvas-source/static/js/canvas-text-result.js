(function(root){
    'use strict';
    const pendingStatuses = new Set(['submitting', 'running', 'saving', 'ready', 'recoverable', 'failed', 'save_failed']);
    const failedStatuses = new Set(['recoverable', 'failed', 'save_failed']);
    function resultPlacement(source, occupied=[], resultSize=source){
        const gap = 24;
        const result = {x:source.x + source.w + gap, y:source.y, w:resultSize.w, h:resultSize.h};
        // Anchor to the actual source edge; use the output size when avoiding existing results.
        for(const rect of [...occupied].sort((a,b) => a.x - b.x)){
            if(result.x < rect.x + rect.w + gap && result.x + result.w + gap > rect.x
                && result.y < rect.y + rect.h && result.y + result.h > rect.y){
                result.x = rect.x + rect.w + gap;
            }
        }
        return result;
    }
    class Results {
        constructor(adapter){
            this.adapter = adapter;
            this.entries = new Map();
            this.frame = null;
        }
        update(state){
            const key = state.key || state.source?.key;
            if(!key) return;
            if(!state.requestId || !pendingStatuses.has(state.status) || state.saved){
                this.remove(key);
                return;
            }
            let entry = this.entries.get(key);
            if(!entry){
                const sourceRect = this.adapter.getSourceRect(state.source);
                if(!sourceRect) return;
                state.saveRecord ||= {};
                state.saveRecord.placement ||= resultPlacement(sourceRect, [
                    ...this.adapter.getOccupiedRects(state.source),
                    ...[...this.entries.values()].filter(item => this.adapter.isCurrent(item.state.source)).map(item => item.placement)
                ], this.adapter.getResultSize?.(state.source));
                const element = document.createElement('div');
                element.className = 'canvas-text-result';
                element.setAttribute('role', 'status');
                element.setAttribute('aria-live', 'polite');
                const label = document.createElement('div');
                label.className = 'canvas-text-result-label';
                const message = document.createElement('div');
                message.className = 'canvas-text-result-message';
                const button = document.createElement('button');
                button.type = 'button'; button.textContent = '查看任务';
                button.onclick = event => { event.stopPropagation(); this.adapter.reopen(entry.state.source); };
                element.addEventListener('pointerdown', event => event.stopPropagation());
                element.append(label, message, button);
                this.adapter.container.appendChild(element);
                entry = {state, element, label, message, button, placement:state.saveRecord.placement};
                this.entries.set(key, entry);
                this.adapter.placed?.(entry.placement, state);
            }
            entry.state = state;
            const failed = failedStatuses.has(state.status);
            entry.element.dataset.status = failed ? 'failed' : 'running';
            entry.label.textContent = this.adapter.label?.(state) || (failed ? (state.status === 'save_failed' ? '结果保存未完成' : '文字编辑未完成') : '文字编辑中');
            entry.message.textContent = failed ? (state.error || '请查看原任务，输入和已有结果已保留。') : '';
            entry.message.hidden = !failed;
            entry.button.hidden = !failed;
            this.sync();
        }
        sync(){
            for(const entry of this.entries.values()){
                const visible = this.adapter.isCurrent(entry.state.source)
                    && (failedStatuses.has(entry.state.status) || !this.adapter.hasResult(entry.state.saveRecord));
                entry.element.hidden = !visible;
                const rect = entry.placement;
                Object.assign(entry.element.style, {left:`${rect.x}px`, top:`${rect.y}px`, width:`${rect.w}px`, height:`${rect.h}px`});
            }
            if(this.entries.size && this.frame === null){
                this.frame = requestAnimationFrame(() => { this.frame = null; this.sync(); });
            }
        }
        remove(key){
            this.entries.get(key)?.element.remove();
            this.entries.delete(key);
            if(!this.entries.size && this.frame !== null){ cancelAnimationFrame(this.frame); this.frame = null; }
        }
    }
    const api = {Results, resultPlacement};
    if(typeof module !== 'undefined' && module.exports) module.exports = api;
    root.CanvasTextResult = api;
})(typeof window !== 'undefined' ? window : globalThis);
