// Older cached canvas entry points still import this module.
export function canvasEditor(api,{json}){
    let ready=false;
    return {
        open:()=>json(api),
        start(){ready=true;},
        get writable(){return ready;},
        saveHeaders(){return {};},
        lost(){}
    };
}
