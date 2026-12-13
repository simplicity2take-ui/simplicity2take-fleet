// A bounded, read-only comparison. Provider raw values never leave the server.
import { clean, first, normalizeDriverId, normalizeVehicleId, normalizePlate } from "./normalization.ts";
export type CrossReference = {kind:"driver"|"vehicle";a:string;b:string};
const email=(x:unknown)=>clean(x).trim().toLowerCase();
const phone=(x:unknown)=>{
  const raw=clean(x).trim();
  if(!/^[+0-9 ()-]+$/.test(raw))return "";
  let p=raw.replace(/[^0-9]/g,"");
  if(p.startsWith("00351")&&p.length===14)p=p.slice(2);
  if(/^9\d{8}$/.test(p))p="351"+p;
  return /^\d{9,15}$/.test(p)?p:"";
};
const plate=(x:unknown)=>clean(x).trim().toUpperCase().replace(/[ -]/g,"");
const vin=(x:unknown)=>clean(x).trim().toUpperCase();
export function parseCrossReference(raw:unknown):CrossReference|null {
  if(!raw||typeof raw!=="object")return null;
  const r=raw as Record<string,unknown>;
  if(Object.keys(r).some(k=>!["kind","a","b"].includes(k))||typeof r.a!=="string"||typeof r.b!=="string"||r.a.length>200||r.b.length>200)return null;
  if(r.kind==="driver"){
    const a=email(r.a),b=phone(r.b);
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a)&&b?{kind:r.kind,a,b}:null;
  }
  if(r.kind==="vehicle"){
    const a=plate(r.a),b=vin(r.b);
    return /^[A-Z0-9]{6}$/.test(a)&&/^[A-HJ-NPR-Z0-9]{17}$/.test(b)?{kind:r.kind,a,b}:null;
  }
  return null;
}
export function compareCrossReference(ref:CrossReference,drivers:any[],vehicles:any[]){
  const rows=ref.kind==="driver"?drivers:vehicles;
  let firstMatches=0,secondMatches=0;const sameIds:string[]=[];
  for(const row of rows){
    const a=ref.kind==="driver"?email(first(row,["email"])):plate(normalizePlate(row));
    const b=ref.kind==="driver"?phone(first(row,["phone","phone_number"])):vin(first(row,["vin","VIN"]));
    if(a===ref.a)firstMatches++;
    if(b===ref.b)secondMatches++;
    if(a===ref.a&&b===ref.b)sameIds.push(ref.kind==="driver"?normalizeDriverId(row):normalizeVehicleId(row));
  }
  const bothMatches=sameIds.length;
  const status=bothMatches===1&&firstMatches===1&&secondMatches===1?"unique_pair":
    bothMatches>0||firstMatches>1||secondMatches>1||(firstMatches&&secondMatches)?"ambiguous":
    firstMatches||secondMatches?"one_field_only":"no_match";
  return {firstMatches,secondMatches,bothMatches,status,sameIds};
}
