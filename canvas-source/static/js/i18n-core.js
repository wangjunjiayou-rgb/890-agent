(function(){
    const KEY = 'studio_language_preference';
    const DEFAULT_LANG = 'zh';
    const dict = { zh: {}, en: {} };
    let appliedLanguage = '';
    let appliedPreference = '';

    function preference(){
        const saved = localStorage.getItem(KEY);
        if(saved === 'auto' || saved === 'en' || saved === 'zh') return saved;
        const legacy = localStorage.getItem('studio_lang');
        return legacy === 'en' || legacy === 'zh' ? legacy : 'auto';
    }

    function lang(){
        const mode = preference();
        if(mode !== 'auto') return mode;
        const system = window.navigator;
        for(const locale of system?.languages?.length ? system.languages : [system?.language]){
            const language = locale?.split('-')[0].toLowerCase();
            if(language === 'en' || language === 'zh') return language;
        }
        return 'en';
    }

    function normalizeEntry(key, entry){
        if(entry && typeof entry === 'object' && !Array.isArray(entry) && ('zh' in entry || 'en' in entry)){
            return {
                zh: entry.zh == null ? (entry.en == null ? key : String(entry.en)) : String(entry.zh),
                en: entry.en == null ? (entry.zh == null ? key : String(entry.zh)) : String(entry.en),
            };
        }
        const value = entry == null ? key : String(entry);
        return { zh: value, en: value };
    }

    function register(bundle){
        if(!bundle || typeof bundle !== 'object') return;
        if(bundle.zh || bundle.en){
            Object.assign(dict.zh, bundle.zh || {});
            Object.assign(dict.en, bundle.en || {});
            return;
        }
        Object.entries(bundle).forEach(([key, entry]) => {
            const normalized = normalizeEntry(key, entry);
            dict.zh[key] = normalized.zh;
            dict.en[key] = normalized.en;
        });
    }

    function t(key){
        const current = lang();
        return dict[current]?.[key] || dict[DEFAULT_LANG]?.[key] || key;
    }

    function apply(root=document){
        root.querySelectorAll('[data-i18n]').forEach(el => {
            el.textContent = t(el.dataset.i18n);
        });
        root.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
            el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder));
        });
        root.querySelectorAll('[data-i18n-title]').forEach(el => {
            el.setAttribute('title', t(el.dataset.i18nTitle));
        });
        const current = lang();
        root.documentElement?.setAttribute('lang', current === 'en' ? 'en' : 'zh-CN');
        if(current !== appliedLanguage){
            appliedLanguage = current;
            window.dispatchEvent(new CustomEvent('studio-lang-change', { detail:{ lang:current } }));
        }
        notifyPreference(current);
    }

    function notifyPreference(current){
        const mode = preference();
        if(mode !== appliedPreference){
            const hadPreference = appliedPreference !== '';
            appliedPreference = mode;
            if(hadPreference) window.dispatchEvent(new CustomEvent('studio-language-preference-change', { detail:{ preference:mode, lang:current } }));
        }
    }

    function sync(){
        const current = lang();
        if(current !== appliedLanguage) apply();
        else notifyPreference(current);
    }

    function setPreference(next){
        if(next !== 'auto' && next !== 'en' && next !== 'zh') return;
        if(localStorage.getItem(KEY) !== next) localStorage.setItem(KEY, next);
        sync();
    }

    function toggle(){
        setPreference(lang() === 'en' ? 'zh' : 'en');
    }

    function entries(){
        return JSON.parse(JSON.stringify(dict));
    }

    window.StudioI18n = { t, apply, sync, set:setPreference, setPreference, preference, toggle, lang, register, entries };
    window.addEventListener?.('storage', event => {
        if(event.key === KEY || event.key === null || event.key === 'studio_lang' && localStorage.getItem(KEY) === null) sync();
    });
    window.addEventListener?.('languagechange', () => { if(preference() === 'auto') sync(); });
    document.addEventListener('DOMContentLoaded', () => {
        if(localStorage.getItem(KEY) === null) localStorage.setItem(KEY, preference());
        apply();
    });
})();
