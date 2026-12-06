import mermaid from './engine.mjs';
import palette from './palette.mjs';
import {chooseDiagramEngine} from './route.mjs';
let chain=Promise.resolve();
const diagramOptions=Object.fromEntries(['flowchart','sequence','gantt','journey','class','state','er','pie','quadrantChart','xyChart','requirement','mindmap','kanban','timeline','gitGraph','c4','sankey','block','packet','architecture','radar'].map(name=>[name,{useMaxWidth:false}]));
function flowTheme(theme){return `
.node text{font-size:14px;font-weight:600;letter-spacing:normal;fill:${theme.flowchartTextColor}}
.edgeLabels text{font-size:13px;font-weight:600;letter-spacing:-0.08px;fill:${theme.flowchartTextColor}}
.node tspan[font-weight="normal"],.edgeLabels tspan[font-weight="normal"]{font-weight:600}
.edgeLabel .label rect{opacity:1;rx:13px;ry:13px;fill:${theme.flowchartEdgeLabelColor};stroke:${theme.flowchartEdgeLabelBorderColor};stroke-width:1px}
.node rect,.node circle,.node ellipse,.node polygon,.node path{fill:${theme.flowchartNodeColor};stroke:${theme.flowchartNodeBorderColor};stroke-width:1px}
.node rect{rx:16px;ry:16px}
.mermaid-decision .label-container{fill:${theme.flowchartDecisionColor};stroke:${theme.flowchartLineColor};stroke-dasharray:2 2}
.edgePaths .flowchart-link{stroke:${theme.lineColor};stroke-width:1px;stroke-linecap:round;stroke-linejoin:round}
.marker{fill:${theme.lineColor};stroke:${theme.lineColor}}
`;}
function healLabels(source){
 if(!/^\s*(?:flowchart|graph)\b/im.test(source))return source;
 const quote=(match,node,label,open,close)=>{if(!/[()|]/.test(label))return match;const text=label.trim();if(!text||text.startsWith('"')&&text.endsWith('"'))return match;return node+open+(label.match(/^\s*/)?.[0]||'')+'"'+text.replaceAll('"','\\"')+'"'+(label.match(/\s*$/)?.[0]||'')+close;};
 return source.replace(/(\b[A-Za-z0-9_][A-Za-z0-9_.:-]*)\[([^\]\n]*)\]/g,(match,node,label)=>quote(match,node,label,'[',']')).replace(/(\b[A-Za-z0-9_][A-Za-z0-9_.:-]*)\{([^}\n]*)\}/g,(match,node,label)=>quote(match,node,label,'{','}'));
}
function decorate(raw,source,theme,dark,id){
 const template=document.createElement('template');template.innerHTML=raw;const svg=template.content.querySelector('svg');if(!svg)throw Error('Invalid diagram SVG');if(!svg.id)svg.id=id;
 if(dark)for(const node of svg.querySelectorAll('.node > .label-container[style*="fill"],.node > .label-container.outer-path > path[style*="fill"],.pele-node > :is(rect,circle,ellipse,polygon,path)[style*="fill"],.pele-node > g > path[style*="fill"]')){const fill=node.style.getPropertyValue('fill');if(CSS.supports('color',fill)){if(fill.trim().toLowerCase()!=='transparent')node.style.setProperty('fill',`color-mix(in oklab, ${fill} 22%, ${theme.surfaceColor})`,'important');for(const text of node.closest('.node,.pele-node').querySelectorAll('text,tspan'))text.style.setProperty('fill',theme.textColor,'important');}}
 if(source.includes(':::')||/\bclass\s/.test(source)){
  const classes=new Set();for(const node of svg.querySelectorAll('.node,.pele-node'))for(const name of node.classList)if(Object.hasOwn(palette,name))classes.add(name);
  if(classes.size){const style=document.createElementNS('http://www.w3.org/2000/svg','style');style.textContent=[...classes].map(name=>{const [fill,line,text]=palette[name][Number(dark)],scope=`#${CSS.escape(svg.id)} :is(.node,.pele-node).${CSS.escape(name)}`;return `${scope} :is(rect,circle,ellipse,polygon,path):where(:not(.label *)){fill:${fill};stroke:${line}}
${scope} [fill="none"]:where(:not(.label *)){fill:none}
${scope} [stroke="none"]:where(:not(.label *)){stroke:none}
${scope} :where(text,.label,.nodeLabel){fill:${text};color:${text}}`;}).join('\n');svg.prepend(style);}
 }
 return template.innerHTML;
}
async function draw(id,source){
 const host=document.createElement('div');host.inert=true;host.setAttribute('aria-hidden','true');host.style.cssText='position:fixed;inset:0;visibility:hidden;pointer-events:none';document.body.append(host);
 const detached=new Set(),collect=records=>{for(const record of records)for(const node of record.removedNodes)if(node instanceof Element)detached.add(node);},observer=new MutationObserver(collect);observer.observe(host,{childList:true});
 try{
  await new Promise(resolve=>{const frame=requestAnimationFrame(()=>{clearTimeout(timeout);setTimeout(resolve,0);}),timeout=setTimeout(()=>{cancelAnimationFrame(frame);resolve();},50);});
  return (await mermaid.render(document.getElementById(id)?id+'-'+crypto.randomUUID():id,source,host)).svg;
 }finally{collect(observer.takeRecords());observer.disconnect();host.remove();detached.add(host);for(const node of detached){for(const child of node.querySelectorAll('*'))child.replaceChildren();node.replaceChildren();}}
}
window.addEventListener('message',event=>{
 if(event.source!==parent||event.origin!==location.origin||event.data?.type!=='workbench-mermaid-render')return;
 const {id,requestId,source,theme,dark,usePele}=event.data;
 if(typeof requestId!=='string'||!/^wb-mermaid-[a-f0-9-]+$/.test(requestId)||typeof id!=='string'||!/^wb-mermaid-[a-f0-9-]+$/.test(id)||typeof source!=='string'||!theme||typeof theme!=='object')return;
 chain=chain.catch(()=>{}).then(async()=>{
  try{
   const raw=await chooseDiagramEngine({usePele:usePele===true,
    pele:async()=>{const {renderPele}=await import('./pele-adapter.mjs');return renderPele({source,theme,diagramId:id});},
    mermaid:async()=>{
     const first=source.split(/\r?\n/).find(line=>line.trim()&&!line.trim().startsWith('%%')),flow=/^[\t ]*(?:flowchart|graph)\b/i.test(first||'');
     mermaid.initialize({startOnLoad:false,securityLevel:'strict',suppressErrorRendering:true,theme:'base',themeVariables:theme,layout:flow?'workbench-flowchart':'elk',htmlLabels:false,darkMode:dark,fontFamily:theme.fontFamily,...diagramOptions,...(flow?{themeCSS:flowTheme(theme)}:{})});
     let raw;try{raw=await draw(id,source);}catch(error){const healed=healLabels(source);if(healed===source)throw error;raw=await draw(id+'-healed',healed);}
     return raw;
    },detectType:()=>mermaid.detectType(source)});
   parent.postMessage({type:'workbench-mermaid-result',requestId,id,svg:decorate(raw,source,theme,dark,id)},location.origin);
  }catch(_){parent.postMessage({type:'workbench-mermaid-result',requestId,id,error:'Invalid or unsupported diagram'},location.origin);}
 });
});
parent.postMessage({type:'workbench-mermaid-ready'},location.origin);
