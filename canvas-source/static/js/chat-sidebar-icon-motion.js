// Codex desktop sidebar timelines. The static glyph remains active outside playback.
(() => {
    'use strict';
    const artwork = {
        'new-chat': `
            <path transform="translate(10.05 9.949)" d="M-1.218 -6.782C-1.218 -6.415 -1.516 -6.117 -1.883 -6.117C-1.883 -6.117 -4.216 -6.117 -4.216 -6.117C-5.321 -6.117 -6.218 -5.221 -6.218 -4.115C-6.218 -4.115 -6.218 4.218 -6.218 4.218C-6.218 5.323 -5.321 6.22 -4.216 6.22C-4.216 6.22 4.117 6.22 4.117 6.22C5.223 6.22 6.119 5.323 6.119 4.218C6.119 4.218 6.119 1.885 6.119 1.885C6.119 1.518 6.417 1.22 6.784 1.22C7.151 1.22 7.449 1.518 7.449 1.885C7.449 1.885 7.449 4.218 7.449 4.218C7.449 6.058 5.957 7.55 4.117 7.55C4.117 7.55 -4.216 7.55 -4.216 7.55C-6.056 7.55 -7.548 6.058 -7.548 4.218C-7.548 4.218 -7.548 -4.115 -7.548 -4.115C-7.548 -5.955 -6.056 -7.447 -4.216 -7.447C-4.216 -7.447 -1.883 -7.447 -1.883 -7.447C-1.516 -7.447 -1.218 -7.149 -1.218 -6.782Z"/>
            <g>
            <animateTransform attributeName="transform" type="translate" dur="0.666666667s" fill="freeze" keyTimes="0;0.025;0.05;0.075;0.1;0.125;0.15;0.175;0.2;0.225;0.25;0.275;0.3;0.325;0.35;0.375;0.4;0.425;0.45;0.475;0.5;0.525;0.55;0.575;0.6;0.625;0.65;0.675;0.7;0.725;0.75;0.775;0.8;0.825;0.85;0.875;0.9;0.925;0.95;0.975;1" values="6.797 13.176;6.792 13.167;6.774 13.139;6.747 13.091;6.712 13.023;6.672 12.933;6.63 12.822;6.591 12.685;6.563 12.527;6.554 12.35;6.576 12.157;6.637 11.958;6.742 11.764;6.89 11.586;7.07 11.432;7.33 11.282;7.619 11.207;7.913 11.218;8.195 11.311;8.446 11.473;8.656 11.687;8.817 11.94;8.921 12.224;8.956 12.522;8.913 12.817;8.792 13.088;8.603 13.319;8.446 13.426;8.251 13.524;8.04 13.591;7.825 13.617;7.62 13.606;7.432 13.563;7.266 13.501;7.126 13.429;7.01 13.355;6.922 13.289;6.857 13.234;6.815 13.194;6.797 13.176;6.797 13.176"/>
            <g>
            <animateTransform attributeName="transform" type="rotate" dur="0.666666667s" fill="freeze" keyTimes="0;0.35;0.65;0.975;1" values="0;6;-6;0;0" calcMode="spline" keySplines="0.333 0 0.667 1;0.333 0 0.667 1;0.333 0 0.667 1;0 0 1 1"/>
            <path transform="translate(3.252 -3.227)" d="M6.83 -6.832C5.878 -7.784 4.336 -7.79 3.377 -6.845C3.377 -6.845 -1.847 -1.699 -1.847 -1.699C-2.278 -1.275 -2.577 -0.734 -2.707 -0.144C-2.707 -0.144 -3.232 2.236 -3.232 2.236C-3.361 2.817 -2.843 3.336 -2.262 3.208C-2.262 3.208 0.125 2.684 0.125 2.684C0.713 2.554 1.251 2.257 1.675 1.83C1.675 1.83 6.837 -3.372 6.837 -3.372C7.788 -4.33 7.784 -5.878 6.83 -6.832ZM4.311 -5.898C4.749 -6.33 5.454 -6.327 5.89 -5.892C6.326 -5.455 6.327 -4.748 5.893 -4.31C5.893 -4.31 0.73 0.893 0.73 0.893C0.487 1.139 0.177 1.31 -0.161 1.385C-0.161 1.385 -1.76 1.736 -1.76 1.736C-1.76 1.736 -1.408 0.142 -1.408 0.142C-1.333 -0.197 -1.161 -0.508 -0.913 -0.752C-0.913 -0.752 4.311 -5.898 4.311 -5.898Z"/>
            </g>
            </g>
        `,
        'search': `
            <g stroke="currentColor" fill="none">
            <path transform="translate(11.111 11.138) scale(0.1)" stroke-linecap="round" stroke-width="13" d="M26.272 26.098C26.272 26.098 59.839 59.541 59.839 59.541"/>
            <ellipse transform="translate(9.172 9.082) rotate(-45) scale(0.12125)" stroke-width="11" rx="50" ry="50">
            <animate attributeName="rx" dur="0.666666667s" fill="freeze" keyTimes="0;0.2564;0.5;1" values="50;0.5;50;50" calcMode="spline" keySplines="1 0 1 1;0 0 0 1;0 0 1 1"/>
            </ellipse>
            </g>
        `,
        'tasks': `
            <g transform="translate(9.998 9.988)">
            <g transform="scale(0.833 0.833)">
            <circle r="9" stroke="currentColor" stroke-width="1.6" fill="none"/>
            </g>
            </g>
            <g transform="translate(9.998 9.988)">
            <g transform="scale(0.833 0.833)">
            <g transform="translate(-1.25 -1.25)">
            <path d="M-1.25 3.75C-1.25 3.75 1.25 1.25 1.25 1.25" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linecap="round"/>
            </g>
            </g>
            </g>
            <g transform="translate(9.998 9.988)">
            <g>
            <animateTransform attributeName="transform" type="rotate" dur="0.666666667s" fill="freeze" keyTimes="0;1" values="0;360" calcMode="spline" keySplines="0.333 0 0 1"/>
            <g transform="scale(0.833 0.833)">
            <g transform="translate(-1.25 -1.25)">
            <path d="M1.25 1.25C1.25 1.25 1.25 -3.75 1.25 -3.75" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linecap="round"/>
            </g>
            </g>
            </g>
            </g>
        `,
        'plugins': `
            <g transform="translate(9.999 9.975)">
            <g>
            <animateTransform attributeName="transform" type="rotate" dur="0.666666667s" fill="freeze" keyTimes="0;0.5;0.75;0.975;1" values="0;-20;5;0;0" calcMode="spline" keySplines="0.333 0 0 1;0.333 0 0 1;0.333 0 0 1;0 0 1 1"/>
            <path d="M4.38 6.236C3.182 7.085 1.569 7.454 -0.001 7.454C-4.651 7.454 -7.718 3.781 -7.418 -0.519C-7.145 -4.416 -3.667 -7.454 0.313 -7.454C4.865 -7.454 7.703 -3.928 7.418 0.159C7.217 3.039 4.328 4.163 2.524 2.218" stroke="currentColor" stroke-width="1.33" fill="none" stroke-linecap="round">
            <animate attributeName="d" dur="0.666666667s" fill="freeze" keyTimes="0;0.5;0.75;0.975;1" values="M4.38 6.236C3.182 7.085 1.569 7.454 -0.001 7.454C-4.651 7.454 -7.718 3.781 -7.418 -0.519C-7.145 -4.416 -3.667 -7.454 0.313 -7.454C4.865 -7.454 7.703 -3.928 7.418 0.159C7.217 3.039 4.328 4.163 2.524 2.218;M2.929 7.729C1.586 8.139 -0.935 7.939 -2.467 7.226C-5.315 5.901 -7.827 3.93 -7.646 -0.457C-7.471 -4.669 -3.699 -7.695 0.293 -7.516C4.839 -7.313 8.272 -4.127 7.895 -0.048C7.659 2.502 5.42 3.787 3.581 2.611;M4.566 5.615C3.369 6.463 1.631 7.143 0.061 7.143C-4.589 7.143 -7.511 3.781 -7.21 -0.519C-6.938 -4.416 -3.77 -7.185 0.21 -7.185C4.761 -7.185 7.455 -3.928 7.169 0.159C6.968 3.039 3.7 3.911 2.151 2.259;M4.38 6.236C3.182 7.085 1.569 7.454 -0.001 7.454C-4.651 7.454 -7.718 3.781 -7.418 -0.519C-7.145 -4.416 -3.667 -7.454 0.313 -7.454C4.865 -7.454 7.703 -3.928 7.418 0.159C7.217 3.039 4.328 4.163 2.524 2.218;M4.38 6.236C3.182 7.085 1.569 7.454 -0.001 7.454C-4.651 7.454 -7.718 3.781 -7.418 -0.519C-7.145 -4.416 -3.667 -7.454 0.313 -7.454C4.865 -7.454 7.703 -3.928 7.418 0.159C7.217 3.039 4.328 4.163 2.524 2.218" calcMode="spline" keySplines="0.333 0 0 1;0.333 0 0 1;0.333 0 0 1;0 0 1 1"/>
            </path>
            <g>
            <animateTransform attributeName="transform" type="translate" dur="0.666666667s" fill="freeze" keyTimes="0;0.5;0.75;0.975;1" values="0.105 0.117;0.934 0.676;-0.269 -0.091;0.105 0.117;0.105 0.117" calcMode="spline" keySplines="0.333 0 0 1;0.333 0 0 1;0.333 0 0 1;0 0 1 1"/>
            <g>
            <animateTransform attributeName="transform" type="rotate" dur="0.666666667s" fill="freeze" keyTimes="0;0.5;0.975;1" values="0;-12;0;0" calcMode="spline" keySplines="0.333 0 0 1;0.333 0 0 1;0 0 1 1"/>
            <path d="M-3.218 0.786C-3.218 0.786 0.924 -3.201 0.924 -3.201C1.008 -3.281 1.14 -3.278 1.22 -3.195C1.22 -3.195 2.523 -1.826 2.523 -1.826C3.749 -0.568 3.393 1.023 2.143 2.226C0.894 3.429 -0.736 3.681 -1.92 2.45C-1.92 2.45 -2.69 1.638 -3.224 1.08C-3.303 0.997 -3.301 0.866 -3.218 0.786Z" stroke="currentColor" stroke-width="1.33" fill="none"/>
            <g transform="translate(-3.181 -0.561)">
            <g transform="rotate(-43.907)">
            <path d="M0 0.792C0 0.792 0 -0.792 0 -0.792" stroke="currentColor" stroke-width="1.33" fill="none" stroke-linecap="round"/>
            </g>
            </g>
            <g transform="translate(-0.43 -3.208)">
            <g transform="rotate(-43.907)">
            <path d="M0 0.792C0 0.792 0 -0.792 0 -0.792" stroke="currentColor" stroke-width="1.33" fill="none" stroke-linecap="round"/>
            </g>
            </g>
            </g>
            </g>
            </g>
            </g>
        `,
    };
    const managementIcons = {
        'tasks': `<circle cx="10" cy="10" r="7.5" stroke="currentColor" stroke-width="1.33"/><path d="M9.99996 5.8335V9.82757C9.99996 9.93808 9.95606 10.0441 9.87792 10.1222L7.91663 12.0835" stroke="currentColor" stroke-width="1.33" stroke-linecap="round"/>`,
        'plugins': `<path fill-rule="evenodd" clip-rule="evenodd" d="M10.3123 1.85547C15.2771 1.85547 18.391 5.73725 18.0809 10.1797C17.9647 11.8429 17.0564 13.0834 15.8231 13.5879C14.7326 14.0337 13.47 13.8674 12.4461 13.0293C11.7934 13.5786 11.0359 13.9386 10.2449 14.0049C9.32652 14.0816 8.42804 13.757 7.70197 13.0029L7.66389 12.9639C7.642 12.9408 7.61006 12.9054 7.57014 12.8633C7.49037 12.7791 7.3782 12.6616 7.24982 12.5264C6.99227 12.2551 6.66818 11.9143 6.40217 11.6367L6.34357 11.5684C6.06899 11.2168 6.099 10.707 6.42756 10.3906L6.63459 10.1904L5.89533 9.4209C5.64063 9.15629 5.64831 8.73517 5.91291 8.48047C6.17753 8.22606 6.59874 8.23452 6.85334 8.49902L7.59357 9.26758L9.38557 7.54297L8.64533 6.77344C8.39063 6.50883 8.39831 6.08771 8.66291 5.83301C8.92752 5.57835 9.34866 5.58697 9.60334 5.85156L10.3436 6.62012L10.5604 6.41309C10.9126 6.07453 11.4734 6.08657 11.8104 6.44043L13.1072 7.80371C13.8503 8.56878 14.1444 9.47864 14.0252 10.3955C13.9486 10.9833 13.7041 11.5416 13.3485 12.0479C13.9958 12.5468 14.7208 12.6019 15.3192 12.3574C16.0315 12.0661 16.6687 11.3039 16.7537 10.0869C17.0141 6.35655 14.4499 3.18555 10.3123 3.18555C6.6529 3.18579 3.49073 5.98227 3.24494 9.50195C2.97008 13.4404 5.75621 16.7634 9.99787 16.7637C11.4792 16.7637 12.9444 16.412 13.9949 15.668C14.2945 15.4561 14.7094 15.527 14.9217 15.8262C15.134 16.1259 15.0632 16.5416 14.7635 16.7539C13.4191 17.7061 11.6557 18.0938 9.99787 18.0938C4.9396 18.0934 1.5924 14.0706 1.91779 9.40918C2.21615 5.13666 6.01184 1.85571 10.3123 1.85547ZM7.67072 11.04C7.8573 11.2357 8.04954 11.4365 8.21369 11.6094C8.34275 11.7453 8.45587 11.8647 8.53596 11.9492C8.57591 11.9914 8.60776 12.0257 8.62971 12.0488L8.66389 12.084C9.12159 12.5574 9.62959 12.7208 10.1336 12.6787C10.6588 12.6348 11.2424 12.3601 11.785 11.8379C12.3336 11.3098 12.6385 10.7414 12.7059 10.2246C12.77 9.7323 12.6301 9.21889 12.1502 8.72656L12.1444 8.7207L11.1571 7.68457L7.67072 11.04Z" fill="currentColor"/>`,
    };

    const motionReduced = () => window.StudioAppearance?.isMotionReduced?.() ?? window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    function bind(button, idle, name) {
        const listeners = new AbortController();
        const options = {signal:listeners.signal};
        let timer;
        let moving;
        function reset() {
            clearTimeout(timer);
            if (moving) {
                moving.replaceWith(idle);
                moving = null;
            }
        }
        function play() {
            if (moving || motionReduced() || !idle.isConnected) return;
            moving = idle.cloneNode(false);
            moving.setAttribute('viewBox', '0 0 20 20');
            moving.setAttribute('data-sidebar-motion', name);
            moving.innerHTML = artwork[name];
            moving.querySelector('animate, animateTransform').addEventListener('endEvent', reset, {once: true});
            idle.replaceWith(moving);
            moving.setCurrentTime(0);
        }
        button.addEventListener('pointerenter', event => {
            if (event.pointerType !== 'mouse' || motionReduced()) return;
            clearTimeout(timer);
            timer = setTimeout(play, 300);
        }, options);
        button.addEventListener('focus', () => {
            if (!button.matches(':focus-visible')) return;
            clearTimeout(timer);
            play();
        }, options);
        button.addEventListener('pointerleave', reset, options);
        button.addEventListener('blur', reset, options);
        window.addEventListener('studio-appearance-change', () => {if (motionReduced()) reset();}, options);
        return () => { listeners.abort(); reset(); };
    }
    function bindHeaderButtons() {
        for (const name of ['new-chat','search']) {
            const idle = document.querySelector('[data-desktop-icon="' + name + '"]');
            const button = idle?.closest('button');
            if (button) bind(button, idle, name);
        }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindHeaderButtons, {once:true});
    else bindHeaderButtons();
    window.ChatSidebarIconMotion = {
        attachManagement(button, name) {
            const idle = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            idle.setAttribute('class', 'chat-desktop-icon');
            idle.setAttribute('data-desktop-icon', name);
            idle.setAttribute('viewBox', '0 0 20 20');
            idle.setAttribute('fill', 'none');
            idle.setAttribute('aria-hidden', 'true');
            idle.setAttribute('focusable', 'false');
            idle.innerHTML = managementIcons[name];
            button.firstElementChild.replaceWith(idle);
            return bind(button, idle, name);
        }
    };
})();
