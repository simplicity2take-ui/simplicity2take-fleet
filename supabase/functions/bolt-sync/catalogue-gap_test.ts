import {exactCatalogueIds,safeBoltProviderCode} from "./catalogue-gap.ts";
function expect(value:unknown,expected:unknown){if(JSON.stringify(value)!==JSON.stringify(expected))throw new Error("Unexpected result");}
Deno.test("catalogue gap keeps exact identities and omits missing identifiers",()=>{
  expect(exactCatalogueIds(["id-A","","id-b"],x=>x),["id-A","id-b"]);
});
Deno.test("catalogue gap rejects whitespace, duplicates and overlong identifiers",()=>{
  for(const rows of [[" id"],["id","ID"],["x".repeat(257)]]){
    let rejected=false;try{exactCatalogueIds(rows,x=>x);}catch{rejected=true;}
    expect(rejected,true);
  }
});

Deno.test("complete catalogue must reject a missing external identity",()=>{
  let rejected=false;try{exactCatalogueIds(["id-A",""],x=>x,true);}catch{rejected=true;}
  expect(rejected,true);
  expect(exactCatalogueIds(["id-A","id-B"],x=>x,true),["id-A","id-B"]);
});

Deno.test("provider diagnostic is allowlisted and never echoes provider text",()=>{
  expect(safeBoltProviderCode("498813"),498813);
  expect(safeBoltProviderCode(702),702);
  for(const x of [0,"raw private data",null,{},12345," 503"])expect(safeBoltProviderCode(x),null);
});
