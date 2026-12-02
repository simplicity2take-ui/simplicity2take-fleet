(function(root){
 'use strict';
 const stamp=value=>typeof value==='string'&&/(Z|[+-]\d{2}(?::?\d{2})?)$/i.test(value)?Date.parse(value.replace(' ','T').replace(/([+-]\d{2})$/,'$1:00')):NaN;
 const plate=value=>String(value||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
 function qrToken(value,origin){
   const text=String(value||'').trim();
   if(/^[a-f0-9]{32}$/i.test(text))return text.toLowerCase();
   try{const url=new URL(text,origin);if(url.origin!==new URL(origin).origin)return '';const token=url.searchParams.get('vehicle')||'';return /^[a-f0-9]{32}$/i.test(token)?token.toLowerCase():'';}catch{return '';}
 }
 function session(shift){
   const event=(kind,at)=>({driver_id:shift.driver_id,vehicle_id:shift.vehicle_id,driver_name:shift.driver_name,vehicle_plate:shift.vehicle_plate,event_kind:kind,registered_at:at});
   const duration=stamp(shift.ended_at)-stamp(shift.started_at);
   const flags=!shift.ended_at?['missing_exit']:shift.closure_kind==='admin'?['admin_closure_requires_review']:!Number.isFinite(duration)||duration<=0||duration>36*3600000?['invalid_or_long_shift']:[];
   return {entry:event('entry',shift.started_at),exit:shift.ended_at?event('exit',shift.ended_at):null,flags};
 }
 // A platform reference identifies one service. Inspect all completed copies
 // before assigning any of them to a driver or vehicle.
 function tripReferenceConflicts(trips) {
   const firstCopies = new Map();
   const conflicts = new Map();
   for (const trip of trips) {
     if (trip.order_status !== 'completed' || !['uber','bolt'].includes(trip.platform)) continue;
     const reference = String(trip.source_trip_id ?? '').trim();
     if (!reference) continue;
     const key = trip.platform + '|' + reference;
     const identity = JSON.stringify([trip.driver_id, trip.platform_driver_uuid,
       trip.vehicle_id, trip.platform_vehicle_uuid, plate(trip.vehicle_plate)]);
     const serviceTimes = [trip.accepted_at, trip.pickup_at, trip.dropoff_at, trip.finished_at]
       .map(value => {
         if (value == null || value === '') return null;
         const instant = stamp(value);
         return Number.isFinite(instant) ? instant : String(value);
       });
     const times = JSON.stringify(serviceTimes);
     const first = firstCopies.get(key);
     if (!first) firstCopies.set(key, {identity, times});
     else if (first.identity !== identity) conflicts.set(key, 'conflicting_trip_owners');
     else if (first.times !== times && !conflicts.has(key)) conflicts.set(key, 'conflicting_trip_times');
   }
   return conflicts;
 }
 function conflictingTripOwners(trips) {
   return new Set([...tripReferenceConflicts(trips)]
     .filter(([, reason]) => reason === 'conflicting_trip_owners').map(([key]) => key));
 }
 function reviewTrips(shift,trips,driver,partial=false){
   const flags=new Set(['platform_coverage_unconfirmed']),counts={uber:0,bolt:0};
   if(shift.is_test)flags.add('test_shift');
   const start=stamp(shift.started_at),end=stamp(shift.ended_at);let conflicts=0;
   if(!Number.isFinite(start)||!Number.isFinite(end)||end<start)return {state:'pending',flags:['incomplete_shift'],counts};
   if(end-start>36*3600000||end===start){flags.add('shift_duration_review');conflicts++;}
   if(shift.closure_kind==='admin'){flags.add('admin_closure_requires_review');conflicts++;}
   if(partial)flags.add('partial_trip_history');
   const ambiguous = tripReferenceConflicts(trips);
   const seen=new Set();
   for(const t of trips){
     if (t.order_status !== 'completed' || !['uber','bolt'].includes(t.platform)) continue;
     const uuid=t.platform==='uber'?driver.uber_driver_uuid:driver.bolt_driver_uuid;
     const own=t.driver_id===shift.driver_id||Boolean(uuid&&t.platform_driver_uuid===uuid);
     const sameVehicle=t.vehicle_id===shift.vehicle_id||Boolean(plate(t.vehicle_plate)&&plate(t.vehicle_plate)===plate(shift.vehicle_plate));
     if (!own && !sameVehicle) continue;
     const times = [t.accepted_at, t.pickup_at, t.dropoff_at, t.finished_at]
       .filter(Boolean).map(stamp);
     if (!times.length || !times.every(Number.isFinite)) {
       if (own) flags.add('undated_driver_trips');
       continue;
     }
     if (Math.min(...times) > end || Math.max(...times) < start) continue;
     if (times.some((time, i) => i > 0 && time < times[i - 1])) {
       flags.add('trip_time_conflict');
       conflicts++;
       continue;
     }
     const a = times[0], b = times[times.length - 1];
     // A trip ending at entry or starting at exit belongs outside this shift.
     if (a < b && (b === start || a === end)) continue;
     if (a === b && a === start && !t.accepted_at && !t.pickup_at) continue;
     if (a === b && a === end && !t.dropoff_at && !t.finished_at) continue;
     if (a === b && (a === start || a === end) &&
         (t.accepted_at || t.pickup_at) && (t.dropoff_at || t.finished_at)) {
       flags.add('trip_at_shift_boundary');
       conflicts++;
       continue;
     }
     const sourceId = String(t.source_trip_id ?? '').trim();
     if (!sourceId) {
       flags.add('missing_source_trip_id');
       conflicts++;
       continue;
     }
     const key = t.platform + '|' + sourceId;
     if (ambiguous.has(key)) {
       flags.add(ambiguous.get(key));
       conflicts++;
       continue;
     }
     if (seen.has(key)) {
       flags.add('duplicate_source_trip_id');
       conflicts++;
       continue;
     }
     seen.add(key);
     if(own&&((t.driver_id&&t.driver_id!==shift.driver_id)||(uuid&&t.platform_driver_uuid&&t.platform_driver_uuid!==uuid))){flags.add('trip_identity_conflict');conflicts++;}
     if(sameVehicle&&((t.vehicle_id&&t.vehicle_id!==shift.vehicle_id)||(plate(t.vehicle_plate)&&plate(t.vehicle_plate)!==plate(shift.vehicle_plate)))){flags.add('trip_vehicle_identity_conflict');conflicts++;}
     if(own){counts[t.platform]++;if(!sameVehicle){flags.add('trip_vehicle_mismatch');conflicts++;}}
     if(sameVehicle&&!own){flags.add(t.driver_id||t.platform_driver_uuid?'trip_driver_mismatch':'trip_driver_unconfirmed');conflicts++;}
     if(own&&sameVehicle&&(a<start-300000||b>end+300000)){flags.add('trip_crosses_shift_boundary');conflicts++;}
   }
   return {state:conflicts?'review':partial||(!counts.uber&&!counts.bolt)?'pending':'checked_available_data',flags:[...flags],counts};
 }
 const api={qrToken,session,reviewTrips,conflictingTripOwners,tripReferenceConflicts};
 if(typeof module==='object'&&module.exports)module.exports=api;else root.NativeShifts=api;
})(typeof globalThis==='undefined'?this:globalThis);
