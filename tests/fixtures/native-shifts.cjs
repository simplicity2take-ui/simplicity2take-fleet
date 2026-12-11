module.exports = function installShiftFixture() {
 const user={id:'fixture-user',email:'driver@example.test'};
 const profile={id:user.id,role:'driver',status:'Ativo',full_name:'Motorista de teste',email:user.email};
 const driver={id:'fixture-driver',profile_id:user.id,full_name:profile.full_name,status:'Ativo'};
 const read=()=>JSON.parse(localStorage.getItem('fixture-shifts')||'[]');
 const callbacks=[];
 const client={auth:{onAuthStateChange:fn=>{callbacks.push(fn);return {data:{subscription:{unsubscribe(){}}}}},getSession:async()=>({data:{session:localStorage.getItem('fixture-login')?{user}:null}}),signInWithPassword:async({email,password})=>{if(email!==user.email||password!=='synthetic-password')return {error:{message:'Invalid test credentials'}};localStorage.setItem('fixture-login','yes');return {data:{user}}},signOut:async()=>{localStorage.removeItem('fixture-login');callbacks.forEach(fn=>fn('SIGNED_OUT'));return {error:null}}},
 from:table=>{const q={select(){return q},eq(){return q},in(){return q},order(){return q},range(){return q},limit(){return q},single(){return q},then(resolve){return Promise.resolve({data:table==='profiles'?profile:table==='drivers'?[driver]:table==='driver_shift_sessions'?read():[],count:0,error:null}).then(resolve)}};return q},
 rpc:async(name,args)=>{
  if(name==='fleet_shift_access')return {data:{can_start:true,has_open_shift:read().some(x=>!x.ended_at)}};
  if(name==='fleet_shift_vehicle'){
   if(!['a'.repeat(32),'b'.repeat(32)].includes(args.p_token))return {error:{message:'Unknown test QR'}};
   const second=args.p_token==='b'.repeat(32);
   return {data:{id:second?'second-vehicle':'fixture-vehicle',plate:second?'BB-11-BB':'AA-00-AA',brand:'Marca',model:'Modelo'}};
  }
  const rows=read();
  if(name==='fleet_shift_start'){
   if(!['a'.repeat(32),'b'.repeat(32)].includes(args.p_token))return {error:{message:'Unknown test QR'}};
   const existing=rows.find(x=>x.start_request_id===args.p_request_id);if(existing)return {data:existing};
   if(rows.some(x=>!x.ended_at))return {error:{message:'open'}};
   const shift={id:'fixture-shift-'+args.p_request_id,driver_id:driver.id,driver_name:profile.full_name,vehicle_id:args.p_token==='b'.repeat(32)?'second-vehicle':'fixture-vehicle',vehicle_plate:args.p_token==='b'.repeat(32)?'BB-11-BB':'AA-00-AA',started_at:new Date().toISOString(),ended_at:null,start_request_id:args.p_request_id};rows.unshift(shift);localStorage.setItem('fixture-shifts',JSON.stringify(rows));return {data:shift};
  }
  if(name==='fleet_shift_end'){const shift=rows.find(x=>x.id===args.p_shift_id);shift.ended_at=new Date().toISOString();localStorage.setItem('fixture-shifts',JSON.stringify(rows));return {data:shift};}
  return {data:[]};
 },functions:{invoke:async()=>({data:{success:true},error:null})}};
 window.supabase={createClient:()=>client};
};
