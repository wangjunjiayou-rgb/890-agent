(function (root) {
    'use strict';
    function create({variant, document, appearance, notify, onApplied, ui = chinese => chinese}) {
        const label = variant === 'light' ? '浅色' : '深色';
        const themeName = () => variant === 'light' ? 'Light' : 'Dark';
        const controls = document.createElement('div');
        controls.className = 'studio-theme-share';
        function action(title, icon, handler) {
            const button = document.createElement('button');
            button.type = 'button';
            button.title = title;
            button.setAttribute('aria-label', title);
            button.innerHTML = '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" aria-hidden="true" focusable="false">' + icon + '</svg>';
            button.addEventListener('click', handler);
            controls.append(button);
            return button;
        }
        const trigger = action(ui('导入' + label + '主题', 'Import ' + variant + ' theme'), '<path d="M16.6664 10.1685C17.0337 10.1685 17.3314 10.4662 17.3314 10.8335V14.1997C17.3312 15.9291 15.929 17.3315 14.1996 17.3315H5.80017C4.07076 17.3315 2.6686 15.9291 2.66833 14.1997V10.8335C2.66833 10.4662 2.9661 10.1685 3.33337 10.1685C3.70064 10.1685 3.99841 10.4662 3.99841 10.8335V14.1997C3.99868 15.1945 4.8053 16.0015 5.80017 16.0015H14.1996C15.1945 16.0015 16.0011 15.1945 16.0013 14.1997V10.8335C16.0013 10.4663 16.2993 10.1686 16.6664 10.1685Z" fill="currentColor"/> <path d="M10.0004 2.66846C10.3675 2.66864 10.6654 2.96634 10.6654 3.3335V10.27L13.0717 7.86377C13.3314 7.60407 13.7524 7.60407 14.0121 7.86377C14.2715 8.12349 14.2717 8.5446 14.0121 8.8042L10.765 12.0513L10.683 12.1255C10.2866 12.4487 9.71424 12.4485 9.31775 12.1255L9.23474 12.0513L5.98767 8.8042C5.72829 8.54464 5.72849 8.12345 5.98767 7.86377C6.24737 7.60407 6.66938 7.60407 6.92908 7.86377L9.33533 10.271V3.3335C9.33533 2.96623 9.6331 2.66846 10.0004 2.66846Z" fill="currentColor"/>', () => {
            const dialog = document.createElement('dialog');
            dialog.className = 'studio-theme-import';
            const form = document.createElement('form');
            const title = document.createElement('h2');
            const input = document.createElement('input');
            input.type = 'text';
            input.autofocus = true;
            input.spellcheck = false;
            input.autocomplete = 'off';
            input.placeholder = appearance.exportThemeString(variant);
            const error = document.createElement('div');
            error.setAttribute('role', 'alert');
            error.hidden = true;
            const buttons = document.createElement('div');
            const cancel = document.createElement('button');
            cancel.type = 'button';
            const submit = document.createElement('button');
            submit.type = 'submit';
            function refreshLanguage() {
                const titleText = ui('导入主题', 'Import theme');
                dialog.setAttribute('aria-label', titleText);
                title.textContent = submit.textContent = titleText;
                input.setAttribute('aria-label', ui(label + ' 主题分享字符串', themeName() + ' theme share string'));
                cancel.textContent = ui('取消', 'Cancel');
                error.textContent = ui('无法导入 ' + label + ' 主题', 'Couldn’t import ' + variant + ' theme');
            }
            refreshLanguage();
            root.addEventListener('studio-lang-change', refreshLanguage);
            submit.disabled = true;
            cancel.addEventListener('click', () => dialog.close());
            input.addEventListener('input', () => {
                submit.disabled = !appearance.canImportThemeString(input.value, variant);
                error.hidden = true;
            });
            form.addEventListener('submit', event => {
                event.preventDefault();
                if (submit.disabled) return;
                try {
                    appearance.importThemeString(input.value, variant);
                } catch (_) {
                    error.hidden = false;
                    return;
                }
                dialog.close();
                onApplied();
                notify(ui('已导入 ' + label + ' 主题', themeName() + ' theme imported'));
            });
            dialog.addEventListener('click', event => {
                if (event.target === dialog) dialog.close();
            });
            const settings = controls.closest('dialog') || controls;
            dialog.addEventListener('close', () => {
                root.removeEventListener('studio-lang-change', refreshLanguage);
                dialog.remove();
                settings.querySelector('[data-theme-share-import="' + variant + '"]')?.focus();
            }, {once: true});
            buttons.append(cancel, submit);
            form.append(title, input, error, buttons);
            dialog.append(form);
            settings.append(dialog);
            dialog.showModal();
        });
        trigger.dataset.themeShareImport = variant;
        action(ui('复制' + label + '主题', 'Copy ' + variant + ' theme'), '<path d="M15.1006 1.78516C16.793 1.78556 18.165 3.15808 18.165 4.85059V10.8838C18.1649 12.5762 16.7929 13.9478 15.1006 13.9482H13.998V15.0508C13.9976 16.7431 12.626 18.1151 10.9336 18.1152H4.90039C3.20789 18.1152 1.83537 16.7432 1.83496 15.0508V9.01758C1.83496 7.32482 3.20764 5.95215 4.90039 5.95215H6.00195V4.85059C6.00195 3.15783 7.37463 1.78516 9.06738 1.78516H15.1006ZM4.90039 7.28223C3.94218 7.28223 3.16504 8.05936 3.16504 9.01758V15.0508C3.16544 16.0087 3.94243 16.7852 4.90039 16.7852H10.9336C11.8914 16.785 12.6676 16.0086 12.668 15.0508V9.01758C12.668 8.05945 11.8917 7.28237 10.9336 7.28223H4.90039ZM9.06738 3.11523C8.10917 3.11523 7.33203 3.89237 7.33203 4.85059V5.95215H10.9336C12.6262 5.95229 13.998 7.32491 13.998 9.01758V12.6182H15.1006C16.0584 12.6178 16.8348 11.8416 16.835 10.8838V4.85059C16.835 3.89262 16.0585 3.11564 15.1006 3.11523H9.06738Z" fill-rule="evenodd" clip-rule="evenodd" fill="currentColor"/>', async () => {
            try {
                await root.navigator.clipboard.writeText(appearance.exportThemeString(variant));
                notify(ui('已复制' + label + '主题', themeName() + ' theme copied'));
            } catch (_) {
                notify(ui('无法复制' + label + '主题', 'Couldn’t copy ' + variant + ' theme'), true);
            }
        });
        return controls;
    }
    root.StudioThemeShareControls = {create};
})(window);
