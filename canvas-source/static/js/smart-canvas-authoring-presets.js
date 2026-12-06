export const authoringPresets = {
    firstFrame: {
        prompt: '以当前图为首帧生成视频。',
        frames: [{name:'首帧',width:1280,height:853,file:'first-frame.png'}],
    },
    firstLastFrame: {
        prompt: '手从白帆布包中取出青柠气泡水罐的特写，过渡到短发女生在户外草地闭眼仰头喝同款气泡水的中景，日系清新治愈风格，明亮自然光，柔和暖调，胶片质感，动作流畅自然',
        frames: [
            {name:'首帧',width:480,height:358,file:'lime-first.png'},
            {name:'尾帧',width:480,height:358,file:'lime-last.png'},
        ],
    },
    "textToVideo": [
        "爆款情绪短片\n傍晚的城市天台，一个年轻人迎着晚风张开双手，镜头从远景缓慢推进到中景，头发被风吹起，夕阳逆光，光晕明显，空气中有漂浮微尘，电影级色彩分级，浅景深，情绪张力强，慢动作",
        "电影级人物镜头\n雨夜街头，霓虹灯反射在湿漉漉的地面，女主撑伞站在路灯下，表情克制而坚定，镜头环绕人物360度缓慢移动，浅景深，光影对比强烈，电影级调色，真实皮肤质感",
        "高级广告镜头\n黑色背景中一款高端腕表悬浮出现，镜头从极近距离微距开始，缓慢拉远，金属表面光泽细腻，细节清晰，柔光灯打亮轮廓，商业广告级质感，干净构图，慢速旋转展示"
    ],
    "textToMusic": "生成一首现代品牌电子音乐（约 110 BPM），干净有力的低频贝斯，清晰电子鼓点，整体风格高级、未来感强。开场节奏型贝斯与简洁合成器音色建立律动。主段加入稳定鼓点，节奏清晰，保持克制的张力。强化段加入更丰富的音层，合成器音色提升，律动增强但不过度拥挤。结尾鼓点减弱，仅保留低频与氛围音渐出，干净利落收尾。",
    "reverseImage": "image-to-prompt.png",
    "script": "《我在盛唐写天下》 \n\n**类型**：古风 / 穿越 / 爽文漫剧 \n\n**时长建议**：60–90秒 \n\n**基调**：热血 \\xd7 盛唐史诗感 \\xd7 爽点节奏 \n\n【序幕】\n\n 【现代 \\xb7 深夜办公室】 \n\n键盘声急促。电脑屏幕蓝光刺眼。 沈昭昭（女，28岁），面色苍白，伏案加班。 手机提示音不断。 她抬头，视线模糊—— 黑屏。 \n\n【第一幕】\n\n【盛唐 \\xb7 金銮殿 \\xb7 日】 \n\n鼓声震天。 沈昭昭猛然睁眼，已跪在大殿中央，身着男装官服，双手被押。 百官列立，殿宇巍峨。 大臣厉声： “大逆不道！假称诗才惊世，欺君罔上，当斩！” 沈昭昭震惊低语： “这是……唐朝？” 龙椅之上，皇帝目光沉沉。 皇帝： “既言才华盖世，当殿作诗。若不能——斩。” 刀光映入她瞳孔。 大殿死寂。 【第二幕】 沈昭昭缓缓起身。 呼吸渐稳。 她望向殿外—— 长安城阳光万里。 她低声： “既来盛唐……便与盛唐争一争。” 抬头，高声吟诵： “君不见黄河之水天上来——” 声音回荡大殿。 群臣震动。 皇帝缓缓站起。 诗声激昂，如惊雷落殿。 【第三幕】 殿外风起。 长安街市灯火连绵。 皇帝低声： “此诗，当传万世。” 沈昭昭目光坚定。 她轻声自语： “既然来了……那便写尽三万里长安。” 镜头推远。 盛唐山河展开。",
    "characters": [
        "character-1.png",
        "character-2.png"
    ]
};

const oldFrameHashes={
    first_frame:'737d6a70441bdf6f6bc04b8a013daa03e40e765087c98a827ed3bf2429d6991e',
    last_frame:'d67801d6ff2dd79cfe7625e9b4adc69ce13753c64c74ee5fd5373f1487311d8f',
};
const oldPrompts=['镜头缓慢推进，保留首帧的山脊和天空。','从首帧平稳过渡到尾帧，保持山脊轮廓，太阳缓慢移动。'];
const oldFrameFields=new Set(['id','type','title','x','y','url','prompt','pixelSize','sliceGroup']);

async function isOldFrame(node,role,edges){
    if(node?.type!=='image' || node.title!==(role==='first_frame'?'首帧示例.png':'尾帧示例.png') || node.prompt ||
        !/^\/assets\/input\/ai_ref_[a-f0-9]{12}\.png$/.test(node.url) || Object.keys(node).some(k=>!oldFrameFields.has(k)) ||
        edges.some(e=>e.to===node.id) || edges.filter(e=>e.from===node.id).length!==1)return false;
    const response=await fetch(node.url);
    if(!response.ok)return false;
    const expectedBytes=role==='first_frame'?29302:29617;
    if(response.headers.has('Content-Length') && Number(response.headers.get('Content-Length'))!==expectedBytes)return false;
    const bytes=await response.arrayBuffer();
    if(bytes.byteLength!==expectedBytes)return false;
    const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
    return Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('')===oldFrameHashes[role];
}

export async function restoreFrameExamples(graph,importExample,changed){
    for(const video of graph.nodes.filter(n=>n.type==='video' && !n.url && !n.job && !n.receipt)){
        const inputs=graph.connections.filter(e=>e.to===video.id);
        const frames=['first_frame','last_frame'].map(role=>inputs.find(e=>e.role===role));
        if(!frames[0] || inputs.length!==(frames[1]?2:1))continue;
        const preset=frames[1]?authoringPresets.firstLastFrame:authoringPresets.firstFrame;
        const edits=await Promise.all(inputs.map(async edge=>{
            const src=graph.nodes.find(n=>n.id===edge.from);
            if(!await isOldFrame(src,edge.role,graph.connections))return null;
            const sample=preset.frames[edge.role==='last_frame'?1:0];
            return {src,sample,url:await importExample(sample.file)};
        }));
        for(const edit of edits.filter(Boolean)){
            const {src,sample,url}=edit;
            Object.assign(src,{title:sample.name,url,pixelSize:{url,width:sample.width,height:sample.height}});
        }
        if(edits.every(Boolean) && video.prompt===oldPrompts[inputs.length-1])video.prompt=preset.prompt;
        if(edits.some(Boolean))changed();
    }
}
