// Only exact nonempty provider identifiers are needed by the diagnostic RPC.
// A catalogue row without an external identifier does not establish a match.
export function exactCatalogueIds<T>(rows:T[],identify:(row:T)=>string):string[]{
  const ids:string[]=[];
  const seen=new Set<string>();
  for(const row of rows){
    const id=identify(row);
    if(!id)continue;
    if(id!==id.trim()||id.length>256||seen.has(id.toUpperCase()))throw new Error("Invalid Bolt catalogue identifiers");
    seen.add(id.toUpperCase());
    ids.push(id);
  }
  if(ids.length>10000)throw new Error("Bolt catalogue exceeds safe limit");
  return ids;
}
