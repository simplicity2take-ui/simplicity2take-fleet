// Only exact nonempty provider identifiers are needed by the diagnostic RPC.
// A catalogue row without an external identifier does not establish a match.
export function exactCatalogueIds<T>(rows:T[],identify:(row:T)=>string,requireEveryId=false):string[]{
  const ids:string[]=[];
  const seen=new Set<string>();
  for(const row of rows){
    const id=identify(row);
    if(!id){if(requireEveryId)throw new Error("Missing Bolt catalogue identifier");continue;}
    if(id!==id.trim()||id.length>256||seen.has(id.toUpperCase()))throw new Error("Invalid Bolt catalogue identifiers");
    seen.add(id.toUpperCase());
    ids.push(id);
  }
  if(ids.length>10000)throw new Error("Bolt catalogue exceeds safe limit");
  return ids;
}

// Only documented numeric codes may leave the provider response boundary.
export function safeBoltProviderCode(code:unknown):number|null {
  const known=[503,498811,498812,498813,498810,25810,702,1005,999];
  const n=typeof code==="number"?code:typeof code==="string"&&/^\d+$/.test(code)?Number(code):NaN;
  return known.includes(n)?n:null;
}
