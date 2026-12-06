// The character creator's dot field has an idle focus which follows the pointer on entry.
export function mountRoleDots(canvas,dialog){
    const ctx=canvas.getContext('2d'),background=document.createElement('canvas'),cache=background.getContext('2d');
    let width=0,height=0,spacing=0,reach=0,ox=0,oy=0,dpr=1,x=0,y=0,target=null,frame=0,last=0,loading=false;
    const reduce=matchMedia('(prefers-reduced-motion: reduce)');
    const smooth=v=>{v=Math.max(0,Math.min(1,v));return v*v*(3-2*v);};
    function dots(surface,x0,y0,x1,y1,highlight){
        for(let row=Math.max(0,Math.ceil((y0-oy)/spacing));oy+row*spacing<=y1;row++){
            const py=oy+row*spacing;
            for(let col=Math.max(0,Math.ceil((x0-ox)/spacing));ox+col*spacing<=x1;col++){
                const px=ox+col*spacing,edge=Math.min(px,py,width-px,height-py);if(edge<=0)continue;
                const weight=highlight?smooth(1-smooth(Math.hypot(px-x,py-y)/reach)):0;
                const step=Math.round(weight*63)/63,blend=Math.min(1,step*.672);
                const radius=.46+(Math.max(.42,spacing*.05)*1.35-.46)*step;
                surface.globalAlpha=smooth(edge/(5*spacing))*(.34+.62*step)*(.5+((loading ? .2 : .05)-.5)*blend);
                surface.beginPath();surface.arc(px,py,radius,0,2*Math.PI);surface.fill();
            }
        }
        surface.globalAlpha=1;
    }
    function resize(){
        width=canvas.clientWidth;height=canvas.clientHeight;if(!width || !height)return;
        dpr=Math.min(devicePixelRatio || 1,2);canvas.width=background.width=Math.round(width*dpr);canvas.height=background.height=Math.round(height*dpr);
        const side=Math.min(width,height);spacing=side/44;reach=Math.max(2*spacing,side*.27);
        ox=(width-Math.ceil(width/spacing)*spacing)/2;oy=(height-Math.ceil(height/spacing)*spacing)/2;
        x=width/2;y=height/2;cache.setTransform(dpr,0,0,dpr,0,0);cache.fillStyle='#242424';cache.fillRect(0,0,width,height);
        cache.fillStyle='#fff';dots(cache,0,0,width,height,false);request();
    }
    function request(){if(!document.hidden && !frame)frame=requestAnimationFrame(draw);}
    function draw(now){
        frame=0;if(!width || !height)return;
        if(now-last<32){request();return;}
        const dt=last?Math.min(50,now-last):16.67;last=now;const phase=reduce.matches?0:now*(.00008+.000012*(loading?70:66));
        const aim=target || {x:width*(.5+.24*Math.sin(phase)),y:height*(.5+.22*Math.cos(phase*.83))};
        const blend=1-Math.pow(.88,dt/16.67);x+=(aim.x-x)*blend;y+=(aim.y-y)*blend;
        ctx.setTransform(1,0,0,1,0,0);ctx.drawImage(background,0,0);ctx.setTransform(dpr,0,0,dpr,0,0);
        const x0=Math.max(0,Math.floor((x-reach-ox)/spacing)*spacing+ox-spacing*.5),y0=Math.max(0,Math.floor((y-reach-oy)/spacing)*spacing+oy-spacing*.5);
        const x1=Math.min(width,Math.ceil((x+reach-ox)/spacing)*spacing+ox+spacing*.5),y1=Math.min(height,Math.ceil((y+reach-oy)/spacing)*spacing+oy+spacing*.5);
        ctx.fillStyle='#242424';ctx.fillRect(x0,y0,x1-x0,y1-y0);ctx.fillStyle='#fff';dots(ctx,x0,y0,x1,y1,true);
        if(!reduce.matches || Math.abs(aim.x-x)+Math.abs(aim.y-y)>.2)request();
    }
    function move(event){
        const rect=canvas.getBoundingClientRect(),px=(event.clientX-rect.left)*width/rect.width,py=(event.clientY-rect.top)*height/rect.height;
        target=px>=0 && px<=width && py>=0 && py<=height?{x:px,y:py}:null;request();
    }
    function leave(){target=null;request();}
    const observer=new ResizeObserver(resize);observer.observe(canvas);resize();
    dialog.addEventListener('pointermove',move);dialog.addEventListener('pointerleave',leave);document.addEventListener('visibilitychange',request);
    return {setLoading(value){loading=value;request();},dispose(){
        observer.disconnect();cancelAnimationFrame(frame);dialog.removeEventListener('pointermove',move);dialog.removeEventListener('pointerleave',leave);document.removeEventListener('visibilitychange',request);
    }};
}
