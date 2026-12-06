import {render,forgetTextWidths} from '/static/vendor/pele/1.3.0/pele.js';
export async function renderPele({source,theme,diagramId}){
 await document.fonts.ready;forgetTextWidths();
 const result=render(source,{idPrefix:diagramId,fontFamily:theme.fontFamily,fontSize:Number.parseFloat(theme.fontSize),responsive:false,autoDirection:false,links:false,images:false,limit:50000,outputLimit:4000000,maxEdges:500});
 const svg=new DOMParser().parseFromString(result.svg,'image/svg+xml').documentElement,flow=result.type==='flowchart';
 const variables={'--pele-bg':theme.surfaceColor,'--pele-fg':flow?theme.flowchartTextColor:theme.textColor,'--pele-muted':theme.lineColor,'--pele-line':flow?theme.flowchartLineColor:theme.lineColor,'--pele-surface':flow?theme.flowchartNodeColor:theme.primaryColor,'--pele-surface-alt':theme.secondaryColor,'--pele-border':flow?theme.flowchartNodeBorderColor:theme.primaryBorderColor,'--pele-accent':theme.cScale0,'--pele-critical':theme.critBorderColor,'--pele-font':theme.fontFamily};
 for(const [key,value]of Object.entries(variables))svg.style.setProperty(key,value);
 for(let i=0;i<8;i++)svg.style.setProperty('--pele-series-'+(i+1),theme['cScale'+i]);
 return new XMLSerializer().serializeToString(svg);
}
