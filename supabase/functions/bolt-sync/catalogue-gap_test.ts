import {exactCatalogueIds} from "./catalogue-gap.ts";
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
