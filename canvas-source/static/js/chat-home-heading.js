(function(root) {
    'use strict';
    let active = null;

    function paint(view) {
        const english = root.StudioI18n.lang() === 'en';
        if (!view.project) {
            view.node.textContent = english ? 'What should we build?' : '我们要构建什么？';
        } else if (english) {
            view.prefix.data = view.repository ? 'What should we build in ' : 'What should we work on in ';
            view.name.textContent = view.project.name+'?';
            view.suffix.data = '';
        } else {
            view.prefix.data = view.repository ? '你想让我们在 ' : '我们应该在';
            view.name.textContent = view.project.name;
            view.suffix.data = view.repository ? ' 中构建什么？' : '中做些什么？';
        }
    }

    function inspect(view) {
        const agent = root.localAgentChat;
        if (!view?.node.isConnected || !view.project?.id || agent?.wslTarget ||
            !agent?.api?.status?.capabilities?.workspace_git_repository_check) return;
        const url = '/projects/'+encodeURIComponent(view.project.id)+'/workspace/git/status?repository_only=true';
        const request = view.request || agent.api.call(url);
        view.request = request;
        request.then(status => {
            if (active === view && view.node.isConnected) {
                view.repository = status.repository === true;
                paint(view);
            }
        }, () => {}).finally(() => { if (view.request === request) view.request = null; });
    }

    function mount(node, project, chooseProject) {
        const previous = active;
        const sameProject = project?.id && previous?.project?.id === project.id && previous.project.path === project.path;
        const view = {node, project:project?.name ? project : null, repository:Boolean(sameProject && previous.repository),
            request:sameProject ? previous.request : null};
        active = view;
        if (view.project) {
            const name = document.createElement(chooseProject ? 'button' : 'span');
            view.name = name;
            if (chooseProject) {
                name.type = 'button';
                name.className = 'chat-home-project';
                name.disabled = document.querySelector('.la-project-trigger')?.disabled !== false;
                name.setAttribute('aria-haspopup','dialog');
                name.setAttribute('aria-expanded','false');
                name.addEventListener('click', () => chooseProject(name));
            }
            view.prefix = document.createTextNode('');
            view.suffix = document.createTextNode('');
            node.replaceChildren(view.prefix, name, view.suffix);
        }
        paint(view);
        inspect(view);
    }

    root.addEventListener('studio-lang-change', () => { if (active?.node.isConnected) paint(active); });
    root.addEventListener('focus', () => { if (!active?.request) inspect(active); });
    root.ChatHomeHeading = {mount};
})(window);
