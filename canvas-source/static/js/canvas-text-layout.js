(function(root){
    'use strict';

    function boxOf(region){
        const box = region.originalBox || region.box;
        if(!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite)) throw new Error('文字范围无效，请重新识别');
        const [x,y,w,h] = box;
        if(x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1.000000001 || y + h > 1.000000001) throw new Error('文字范围无效，请重新识别');
        return [x,y,Math.min(w,1-x),Math.min(h,1-y)];
    }
    function lineUnits(text){
        return String(text || '').split(/\r?\n/).map(line => Array.from(line).reduce((sum,char) => {
            if(/[\p{Mark}\u200d\ufe0e\ufe0f]/u.test(char)) return sum;
            if(/\s/.test(char)) return sum + .32;
            if(/[A-Z0-9]/.test(char)) return sum + .62;
            if(/[a-z]/.test(char)) return sum + .52;
            if(/[\x00-\x7f]/.test(char)) return sum + .35;
            return sum + 1;
        },0));
    }
    function overlaps(a,b,c,d){ return a < d && c < b; }
    function unchangedBoxes(state){
        return (state.regions || []).filter(region => region.value === region.text).map(boxOf);
    }
    function planChanges(state){
        if(!(state.width > 0) || !(state.height > 0)) throw new Error('无法读取图片尺寸');
        const unchanged = unchangedBoxes(state);
        return (state.regions || []).filter(region => region.value !== region.text).map(region => {
            const originalBox = boxOf(region);
            const [x,y,w,h] = originalBox;
            const oldLines = lineUnits(region.text), newLines = lineUnits(region.value);
            const originalLineCount = oldLines.length;
            const widthRatio = Math.max(...newLines) / Math.max(.1, ...oldLines);
            const heightRatio = Math.max(1,newLines.length / originalLineCount);
            const lineHeight = h / originalLineCount;
            // The OCR bounds are a measured footprint, not a hard crop. Give letters,
            // antialiasing and model positioning some room on every side.
            const padX = Math.max(3/state.width, lineHeight * state.height/state.width * .22);
            const padY = Math.max(2/state.height, lineHeight * .2);
            const wantedWidth = w * Math.max(1, widthRatio) * (widthRatio > 1 ? 1.12 : 1);
            const wantedHeight = h * heightRatio;
            let left = Math.max(0,x-padX), top = Math.max(0,y-padY);
            let right = Math.min(1,x+Math.max(w,wantedWidth)+padX);
            let bottom = Math.min(1,y+wantedHeight+padY);
            // Constrain expansion with nearby unchanged text. Original OCR rectangles
            // may already overlap; do not shrink their original text footprint.
            for(let pass=0;pass<2;pass++){
                for(const [nx,ny,nw,nh] of unchanged){
                    const nr=nx+nw, nb=ny+nh;
                    if(overlaps(top,bottom,ny,nb)){
                        if(nx >= x+w-1e-9) right=Math.min(right,Math.max(x+w,nx-1/state.width));
                        if(nr <= x+1e-9) left=Math.max(left,Math.min(x,nr+1/state.width));
                    }
                    if(overlaps(left,right,nx,nr)){
                        if(ny >= y+h-1e-9) bottom=Math.min(bottom,Math.max(y+h,ny-1/state.height));
                        if(nb <= y+1e-9) top=Math.max(top,Math.min(y,nb+1/state.height));
                    }
                }
            }
            const layoutWidth = Math.max(w,Math.min(wantedWidth,right-x-padX));
            const layoutHeight = Math.max(h,Math.min(wantedHeight,bottom-y-padY));
            const suggestedFontScale = Math.min(1,layoutWidth / Math.max(w,w*widthRatio),layoutHeight/wantedHeight);
            return {
                id:region.id, originalText:region.text, replacementText:region.value,
                originalBox, layoutBox:[x,y,layoutWidth,layoutHeight], editBox:[left,top,right-left,bottom-top],
                originalLineCount, suggestedFontScale:Number(suggestedFontScale.toFixed(3)),
            };
        });
    }

    const api = {planChanges, lineUnits};
    if(typeof module !== 'undefined' && module.exports) module.exports = api;
    if(root) root.CanvasTextLayout = api;
})(typeof window !== 'undefined' ? window : globalThis);
