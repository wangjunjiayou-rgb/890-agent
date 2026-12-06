// Native YG5A chooses Pele only through a trusted option; Mermaid remains the library default.
export async function chooseDiagramEngine({usePele=false,pele,mermaid,detectType}){
 if(usePele)try{return await pele();}catch(_){}
 try{return await mermaid();}catch(error){
  if(!usePele&&detectType()==='block')return pele();
  throw error;
 }
}
