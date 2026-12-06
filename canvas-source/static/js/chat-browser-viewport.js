(function(root) {
    'use strict';

    function create({body, current, snapshot, request, notify}) {
        const doc = body.ownerDocument, view = doc.defaultView;
        const panel = doc.createElement('section'), image = doc.createElement('img');
        const keyboard = doc.createElement('textarea'), hint = doc.createElement('p');
        panel.className = 'la-browser-viewport';
        panel.setAttribute('aria-label','当前网页');
        image.alt = '当前聊天浏览器的网页画面';
        image.draggable = false;
        keyboard.className = 'la-browser-viewport-keyboard';
        keyboard.setAttribute('aria-label','向当前网页输入');
        keyboard.autocomplete = 'off'; keyboard.spellcheck = false;
        hint.className = 'la-hint';
        panel.hidden = true;
        panel.append(image,keyboard,hint);
        const navigation = body.querySelector('.la-browser-navigation');
        if (navigation) navigation.after(panel); else body.prepend(panel);
        let generation = 0, session = '', revision = -1, timer = null, capturing = false;
        let displayed = '', pointer = null, composing = false, queued = 0, serial = Promise.resolve();
        const open = () => current() && !doc.hidden && session &&
            snapshot()?.session_id === session && snapshot()?.revision === revision;
        const editable = () => open() && snapshot().status === 'user_control' && !snapshot().operation_running;

        function clearImage() {
            displayed = ''; image.removeAttribute('src'); image.hidden = true;
            keyboard.value = '';
        }
        function stop() {
            generation++; session = ''; revision = -1; pointer = null; composing = false;
            capturing = false; queued = 0; serial = Promise.resolve();
            if (timer !== null) view.clearTimeout(timer);
            timer = null; panel.hidden = true; clearImage();
        }
        function schedule(delay = 500) {
            if (timer !== null) view.clearTimeout(timer);
            timer = open() ? view.setTimeout(capture,delay) : null;
        }
        async function capture() {
            timer = null;
            if (!open()) return;
            if (capturing || queued || pointer || composing) {schedule(); return;}
            const stamp = generation;
            capturing = true;
            try {
                const result = await request({command:'frame'});
                if (stamp !== generation || !open() || queued || pointer || composing) return;
                if (result?.state !== 'ready') {
                    clearImage(); hint.textContent = '正在等待当前网页画面…'; hint.hidden = false; return;
                }
                const url = 'data:image/jpeg;base64,' + result.image;
                if (image.getAttribute('src') !== url) {
                    const next = new view.Image(); next.src = url;
                    await next.decode();
                    if (stamp !== generation || !open() || queued || pointer || composing) return;
                    image.src = url;
                }
                displayed = result.view_id; image.hidden = false; hint.hidden = true;
            } catch {
                if (stamp === generation) {clearImage(); hint.textContent = '正在重新连接当前网页…'; hint.hidden = false;}
            } finally {
                if (stamp === generation) {capturing = false; if (open()) schedule();}
            }
        }
        function sync() {
            const state = snapshot();
            if (!current() || doc.hidden || !state?.session_id || !['ready','running','user_control','needs_review'].includes(state.status)) {
                if (session) stop();
                return;
            }
            if (session !== state.session_id || revision !== state.revision) {
                stop(); session = state.session_id; revision = state.revision; panel.hidden = false;
                hint.textContent = '正在读取网页画面…'; hint.hidden = false; schedule(0);
            }
            keyboard.disabled = !editable();
            image.classList.toggle('editable',Boolean(editable()));
        }
        function input(command, fields, id = displayed) {
            if (!id || !editable()) return;
            const stamp = generation;
            queued++;
            serial = serial.then(async () => {
                if (stamp !== generation || !editable() || id !== displayed) return;
                const result = await request({command,view_id:id,...fields});
                if (stamp !== generation || !open() || result?.state === 'dispatched') return;
                clearImage();
                notify(result?.state === 'changed' ? '网页已变化，请在新画面中操作。' : '请核对网页上的操作结果。');
            }).catch(() => {if (stamp === generation) {clearImage();notify('连接已中断，请核对网页上的操作结果。');}})
              .finally(() => {
                  if (stamp === generation) {queued--; if (!queued && open()) schedule(0);}
              });
        }
        function coordinates(event) {
            const box = image.getBoundingClientRect();
            return {x:Math.max(0,Math.min(1,(event.clientX-box.left)/box.width)),
                y:Math.max(0,Math.min(1,(event.clientY-box.top)/box.height))};
        }
        image.addEventListener('pointerdown',event => {
            if (!editable() || !displayed || event.button !== 0 || pointer) return;
            event.preventDefault(); keyboard.focus({preventScroll:true});
            image.setPointerCapture(event.pointerId);
            pointer = {id:event.pointerId,point:coordinates(event),x:event.clientX,y:event.clientY,frame:displayed};
        });
        image.addEventListener('pointerup',event => {
            if (pointer?.id !== event.pointerId) return;
            const start = pointer, end = coordinates(event); pointer = null;
            if (Math.hypot(event.clientX-start.x,event.clientY-start.y) < 4) input('click',start.point,start.frame);
            else input('drag',{...start.point,to_x:end.x,to_y:end.y},start.frame);
        });
        image.addEventListener('lostpointercapture',() => {pointer = null;});
        image.addEventListener('wheel',event => {
            if (!editable() || !displayed || event.ctrlKey || event.metaKey) return;
            event.preventDefault();
            const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? image.clientHeight : 1;
            const delta = n => Math.max(-4096,Math.min(4096,n*unit));
            input('wheel',{...coordinates(event),delta_x:delta(event.deltaX),delta_y:delta(event.deltaY)});
        },{passive:false});
        function committed() {
            const text = keyboard.value; keyboard.value = '';
            if (text) input('text',{text});
        }
        keyboard.addEventListener('compositionstart',() => {composing = true;});
        keyboard.addEventListener('compositionend',() => {composing = false; committed();});
        keyboard.addEventListener('input',event => {if (!composing && !event.isComposing) committed();});
        keyboard.addEventListener('keydown',event => {
            if (event.isComposing || composing) return;
            let key = event.key;
            if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === 'a') key = 'Control+a';
            else if (event.ctrlKey || event.metaKey || event.altKey) return;
            else if (key === 'Tab' && event.shiftKey) key = 'Shift+Tab';
            if (!['Enter','Tab','Shift+Tab','Backspace','Delete','ArrowLeft','ArrowRight','ArrowUp','ArrowDown',
                'Home','End','PageUp','PageDown','Control+a'].includes(key)) return;
            event.preventDefault(); event.stopPropagation(); input('key',{key});
        });
        async function copyScreenshot() {
            if (!open() || !displayed) throw new Error('请等待当前网页画面加载。');
            const stamp=generation, id=displayed;
            async function png() {
                const result=await request({command:'screenshot',view_id:id});
                if (stamp!==generation || !open() || id!==displayed || result?.state==='changed') {
                    throw new Error('当前网页已变化，请重新截图。');
                }
                if (result?.state!=='ready' || result.view_id!==id) throw new Error('无法截取当前网页。');
                const bytes=typeof Uint8Array.fromBase64==='function' ? Uint8Array.fromBase64(result.image) :
                    Uint8Array.from(view.atob(result.image),c=>c.charCodeAt(0));
                return new view.Blob([bytes],{type:'image/png'});
            }
            // Start the clipboard write in the click handler. The browser receives the PNG when the capture completes.
            const item=new view.ClipboardItem({'image/png':png()});
            await view.navigator.clipboard.write([item]);
        }
        doc.addEventListener('visibilitychange',sync);
        return {sync,stop,copyScreenshot,destroy(){stop();doc.removeEventListener('visibilitychange',sync);panel.remove();}};
    }
    root.WorkbenchBrowserViewport = {create};
})(typeof window !== 'undefined' ? window : globalThis);
