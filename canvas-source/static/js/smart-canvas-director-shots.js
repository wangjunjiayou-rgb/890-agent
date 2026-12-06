export function cameraShots(panel, cameras, changed, send, beforeEdit) {
    const make=(tag, text, cls)=>{
        const el=document.createElement(tag);
        if(text)el.textContent=text;
        if(cls)el.className=cls;
        return el;
    };
    function button(text, click, icon) {
        const b=make('button',icon?'':text);
        b.type='button';b.onclick=click;
        if(icon){
            b.title=text;b.setAttribute('aria-label',text);
            const glyph=make('i');glyph.dataset.lucide=icon;b.append(glyph);
        }
        return b;
    }
    const tabs=make('div','','director-shot-tabs'),gallery=make('section','','director-shot-gallery');
    const fields=panel.querySelector('.scene-fields');
    fields.before(tabs);fields.after(gallery);
    let camera=null,open=false;
    const attr=button('属性',()=>switchTab(false)),shots=button('截图',()=>switchTab(true));
    tabs.append(attr,shots);
    function preview(url,label) {
        const view=make('dialog','','director-shot-preview'),head=make('header'),image=make('img');
        view.setAttribute('aria-label',label);image.src=url;image.alt=label;
        head.append(make('strong',label),button('关闭截图预览',()=>view.close(),'x'));
        view.append(head,image);panel.append(view);
        view.onclick=e=>{if(e.target===view)view.close();};
        view.onclose=()=>view.remove();
        window.lucide?.createIcons({root:view});view.showModal();
    }
    function grid(cam, aggregate) {
        const list=make('div','','director-shot-grid');
        (cam.screenshots || []).forEach((shot,i)=>{
            if(!shot.imageUrl)return;
            const label=cam.name+'-'+(aggregate?'截图'+String(i+1).padStart(2,'0'):shot.label);
            const card=make('div','','director-shot-card'),thumb=make('div'),img=make('img'),actions=make('div','','director-shot-actions');
            img.src=shot.imageUrl;img.alt=label;img.draggable=false;
            actions.append(
                button('删除'+label,()=>{
                    beforeEdit();cam.screenshots=cam.screenshots.filter(s=>s.id!==shot.id);changed();refresh();
                },'trash-2'),
                button('发送'+label+'到画布',()=>send([{cam,shot}]),'send'),
                button('全屏查看'+label,()=>preview(shot.imageUrl,label),'maximize-2')
            );
            thumb.append(img,actions);card.append(thumb,make('span',label));list.append(card);
        });
        return list;
    }
    const current=make('section','','director-current-shots');
    function refresh() {
        current.replaceChildren();gallery.replaceChildren();
        if(!camera)return;
        current.append(make('h4','相机截图'),grid(camera,false));
        const groups=cameras().filter(c=>c.screenshots?.length);
        const body=make('div','','director-shot-groups'),foot=make('footer');
        for(const cam of groups)body.append(make('h4',cam.name+'截图'),grid(cam,true));
        if(!groups.length)body.append(make('p','暂无摄像机截图'));
        const clear=button('全部清空',()=>{
            if(foot.querySelector('[role=alertdialog]'))return;
            const confirm=make('div','','director-shot-confirm');confirm.setAttribute('role','alertdialog');confirm.setAttribute('aria-label','确认清空所有截图？');
            confirm.append(make('p','确认清空所有截图？'),button('取消',()=>confirm.remove()),button('确认',()=>{
                beforeEdit();for(const cam of cameras())if(cam.screenshots?.length)cam.screenshots=[];changed();refresh();
            }));
            foot.append(confirm);confirm.querySelector('button').focus();
        });
        const sendAll=button('发送到画布',()=>send(groups.flatMap(cam=>cam.screenshots.map(shot=>({cam,shot})))));
        clear.disabled=!groups.length;sendAll.disabled=!groups.length;
        foot.append(clear,sendAll);gallery.append(body,foot);
        window.lucide?.createIcons({root:panel});
    }
    function switchTab(show) {
        open=Boolean(camera&&show);tabs.hidden=!camera;fields.hidden=open;gallery.hidden=!open;
        attr.setAttribute('aria-pressed',String(!open));shots.setAttribute('aria-pressed',String(open));
    }
    return {
        current,
        select(cam) {
            camera=cam;switchTab(open);refresh();
        },
        refresh
    };
}
