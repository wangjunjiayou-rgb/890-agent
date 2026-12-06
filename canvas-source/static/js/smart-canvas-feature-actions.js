export const sourceIcons={
    video:{capture:'capture','capture-current':'capture','capture-first':'capture','capture-last':'capture',replace:'remix',
        tracks:'separate-av',separate:'separate-av',
        vocals:'vocals',background:'background',breakdown:'breakdown',depth:'mocap',opening:'opening',crop:'crop',
        subject:'remove','subject-remove':'remove','subject-modify':'modify','subject-replace':'replace',trim:'trim',matting:'matting',reverse:'prompt-reverse'},
    image:{replace:'elements',angle:'angles',slices:'grid-split',grid:'grid-split',layers:'layers',panorama:'panorama','portrait-options':'face',
        portrait:'face',rotate:'rotate',mark:'annotate',extend:'outpaint',presets:'grid',relight:'light',cutout:'matting',
        erase:'remove',redraw:'modify',crop:'crop',reverse:'prompt-reverse','gridPreset:turnaround':'around','gridPreset:character':'character',
        'gridPreset:face':'face','gridPreset:scene':'scene','gridPreset:film':'light'},
    audio:{trim:'trim',custom:'audio-custom-split',smart:'audio-smart-split',speed:'speed'},
    utility:{cast:'character-studio',director:'director',script:'script',edit:'trim',toolbox:'toolbox'}
};

// IDs also identify the user's recently used tools across reloads.
export function createFeatureSections(actions){
    function tool(mediaType,mode,label,icon){
        const id=mediaType+'.'+mode;
        return {id,label,icon,sourceIcon:sourceIcons[mediaType][mode] || 'grid',mediaType,
            run:source=>actions[mediaType](source,mode)};
    }
    const video=(...entry)=>tool('video',...entry);
    const image=(...entry)=>tool('image',...entry);
    const audio=(...entry)=>tool('audio',...entry);
    const group=(id,label,icon,children)=>{
        const [section,mode]=id.split('.');
        return {id,label,icon,sourceIcon:sourceIcons[section][mode],children};
    };
    const utility=(mode,label,icon)=>({id:'utility.'+mode,label,icon,sourceIcon:sourceIcons.utility[mode],run:(source,point)=>actions.utility(mode,point)});
    const grids=[2,3,4,5].map(size=>({
        id:'image.grid-'+size,label:size*size+'宫格 ('+size+'×'+size+')',icon:'grid-3x3',sourceIcon:'grid-split',mediaType:'image',
        run:source=>actions.image(source,'grid',size)
    }));
    const presets=actions.gridPresets.map(preset=>image('gridPreset:'+preset.id,preset.name,'grid-3x3'));
    return [
        {id:'video',title:'视频编辑',items:[
            group('video.capture','片段截图','scan-line',[
                video('capture-current','截取当前帧','camera'),video('capture-first','截取首帧','skip-back'),video('capture-last','截取尾帧','skip-forward')
            ]),
            {...video('replace','元素替换','replace'),modelHint:'使用选定的视频模型编辑素材'},
            group('video.tracks','分离音视频','audio-lines',[
                video('separate','分离音视频','split'),video('vocals','人声提取','mic-vocal'),video('background','背景音提取','music-2')
            ]),
            {...video('breakdown','逐帧拉片','film'),modelHint:'使用视觉模型分析镜头'},video('depth','相对深度图','scan-face'),
            video('opening','创意片头','clapperboard'),video('crop','画面裁切','crop'),
            group('video.subject','主体消除','eraser',[
                video('subject-remove','主体消除','eraser'),video('subject-modify','主体修改','pencil'),
                video('subject-replace','主体替换','replace')
            ]),
            video('trim','片段截取','scissors'),video('matting','人像抠像','wand-sparkles'),
            {...video('reverse','视频提示词反推','scan-text'),badge:'New'}
        ]},
        {id:'image',title:'图片编辑',items:[
            image('replace','元素编辑','wand-sparkles'),image('angle','多角度','orbit'),
            group('image.slices','宫格切分','grid-3x3',[...grids,image('grid','自定义','grid-3x3')]),
            image('layers','图层分离','layers'),image('panorama','720度全景图','view'),
            group('image.portrait-options','人像质感调节','scan-face',[
                image('portrait','人像调节','scan-face')
            ]),
            image('rotate','旋转','rotate-cw'),image('mark','标注','pencil-line'),image('extend','扩图','expand'),
            group('image.presets','九宫格','grid-3x3',presets),image('relight','打光','sun'),image('cutout','抠图','scan'),
            image('erase','擦除','eraser'),image('redraw','重绘','brush'),image('crop','裁剪','crop'),image('reverse','图片提示词反推','scan-text')
        ]},
        {id:'audio',title:'音频编辑',items:[
            audio('trim','截取','scissors'),audio('custom','自定义切分','split'),audio('smart','智能切分','audio-lines'),audio('speed','变速','gauge')
        ]},
        {id:'utilities',title:'小工具',items:[
            utility('cast','角色造型室','contact-round'),utility('director','导演台','box'),utility('script','剧本设定器','scroll-text'),
            utility('toolbox','工具箱','briefcase-business')
        ]}
    ];
}
