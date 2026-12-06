// Chromium paints transitions on the scroll host, but not on its native thumb.
const motion = matchMedia('(prefers-reduced-motion: no-preference) and (hover: hover) and (forced-colors: none)');
const fading = new WeakMap();
const frames = [
    {'--canvas-scrollbar-fading-thumb': 'var(--canvas-scrollbar-thumb)'},
    {'--canvas-scrollbar-fading-thumb': 'transparent'}
];

function fadeOnLeave(event) {
    const host = event.target;
    if (event.pointerType !== 'mouse' || !motion.matches || !(host instanceof HTMLElement)) return;
    const vertical = host.scrollHeight > host.clientHeight;
    const horizontal = host.scrollWidth > host.clientWidth;
    if (!vertical && !horizontal) return;

    const style = getComputedStyle(host);
    if (style.scrollbarWidth === 'none') return;
    if (host !== document.scrollingElement &&
        !(vertical && /^(auto|scroll)$/.test(style.overflowY)) &&
        !(horizontal && /^(auto|scroll)$/.test(style.overflowX))) return;

    fading.get(host)?.cancel();
    host.dataset.scrollbarFading = '';
    const animation = host.animate(frames, {delay: 300, duration: 200, fill: 'backwards', easing: 'cubic-bezier(.4, 0, .2, 1)'});
    fading.set(host, animation);
    animation.onfinish = animation.oncancel = () => {
        if (fading.get(host) === animation) {
            fading.delete(host);
            delete host.dataset.scrollbarFading;
        }
    };
}

if (CSS.supports('selector(::-webkit-scrollbar)')) {
    document.addEventListener('pointerleave', fadeOnLeave, {capture: true, passive: true});
}
