(function(root){
  'use strict';
  const shifts=typeof module==='object'&&module.exports?require('./shift-mileage.js'):root.ShiftMileage;
  const plate=value=>String(value||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
  const text=value=>String(value??'').trim();
  const nativeShifts=typeof module==='object'&&module.exports?require('./native-shifts.js'):root.NativeShifts;
  const stamp=shifts.timestamp;
  function resolve(row,kind,platform,entities){
    const id=row[kind+'_id'],uuid=text(row['platform_'+kind+'_uuid']);
    const field=platform+'_'+kind+'_uuid';
    let candidates=id?entities.filter(e=>e.id===id):entities;
    if(id&&candidates.length!==1)return null;
    if(uuid){
      const owners=entities.filter(e=>text(e[field])===uuid);
      // A UUID shared by multiple records never establishes identity.
      if(owners.length>1)return null;
      if(!id)candidates=owners;
      else if(owners.length===1&&owners[0].id!==id)return null;
      else if(text(candidates[0][field])&&text(candidates[0][field])!==uuid)return null;
    }
    if(kind==='vehicle'&&plate(row.vehicle_plate)){
      const key=plate(row.vehicle_plate);
      candidates=candidates.filter(e=>plate(e.plate)===key);
    }
    if(!id&&!uuid&&kind==='driver')return null;
    if(!id&&!uuid&&kind==='vehicle'&&!plate(row.vehicle_plate))return null;
    return candidates.length===1?candidates[0]:null;
  }
  function summarize({trips=[],drivers=[],vehicles=[],events=[],nativeSessions=[],cartrack=[],start,end,partial=false,vehicleRosterPartial=false}){
    if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start)throw Error('invalid_period');
    const declarations=shifts.sessions(events).map(s=>({...s,source:'form'}));
    const registeredPlates = new Map(vehicles.map(vehicle => [vehicle.id, plate(vehicle.plate)]));
    const seenPlates = new Set();
    const repeatedPlates = new Set();
    for (const registration of registeredPlates.values()) {
      if (seenPlates.has(registration)) repeatedPlates.add(registration);
      seenPlates.add(registration);
    }
    let excludedTestSessions=0;
    for (const shift of nativeSessions) {
      if (shift.is_test) { excludedTestSessions++; continue; }
      declarations.push({...nativeShifts.session(shift), source:'app'});
    }
    for (const declaration of declarations) {
      const { entry, exit } = declaration;
      if (!entry) continue;
      declaration.registration = plate(entry.vehicle_plate) || registeredPlates.get(entry.vehicle_id);
      if (!exit) continue;
      const plates = [registeredPlates.get(entry.vehicle_id), plate(entry.vehicle_plate), plate(exit.vehicle_plate)];
      if (new Set(plates.filter(Boolean)).size > 1) declaration.flags.push('conflicting_vehicle_plate');
    }
    // Native and form declarations are one review set; conflicting sources cannot validate each other.
    for(const s of declarations){
      if(!s.entry||!s.exit)continue;
      const a=stamp(s.entry.registered_at),b=stamp(s.exit.registered_at);
      if(a===null||b===null)continue;
      if(declarations.some(other=>{
        if(other===s||!other.entry)return false;
        const c=stamp(other.entry.registered_at),d=stamp(other.exit?.registered_at);
        if(c===null||!((c>=a&&c<b)||(d!==null&&c<b&&d>a)))return false;
        const sameDriver = other.entry.driver_id === s.entry.driver_id;
        const sameVehicleId = other.entry.vehicle_id === s.entry.vehicle_id;
        const samePlate = s.registration && s.registration === other.registration;
        return (sameDriver && !sameVehicleId) || (!sameDriver && (sameVehicleId || samePlate));
      }))s.flags.push('conflicting_declaration');
    }
    const result={groups:[],completed:0,excludedNonCompleted:0,undated:0,invalidTimes:0,identityPending:[],duplicateTrips:0,excludedTestSessions,partial,coverageVerified:false};
    const ambiguous = nativeShifts.tripReferenceConflicts(trips);
    const groups=new Map(),completedReferences=new Set(),otherReferences=new Set();
    for(const t of trips){
      if(!['uber','bolt'].includes(t.platform))continue;
      // A missing source ID cannot be safely deduplicated or compared.
      const sourceId = text(t.source_trip_id);
      if(!sourceId){result.identityPending.push({id:t.id,reason:'missing_source_trip_id'});continue;}
      const key=t.platform+'|'+sourceId;
      const completed = t.order_status === 'completed';
      const references = completed ? completedReferences : otherReferences;
      if (completedReferences.has(key) || otherReferences.has(key)) {
        result.duplicateTrips++;
        result.partial=true;
      }
      if (references.has(key)) continue;
      references.add(key);
      if (completed && ambiguous.has(key)) {
        const reason = ambiguous.get(key);
        if (reason === 'conflicting_trip_times') result.invalidTimes++;
        else result.identityPending.push({source_trip_id:sourceId, platform:t.platform, reason});
        result.partial=true;
        continue;
      }
      const recorded=[t.accepted_at,t.pickup_at,t.dropoff_at,t.finished_at,t.observed_at].map(stamp).filter(x=>x!==null);
      if(!recorded.length){result.undated++;continue;}
      // This is a dated-record view, not a claim to capture every service spanning the day.
      if(!recorded.some(at=>at>=start&&at<end))continue;
      if(!completed){result.excludedNonCompleted++;continue;}
      const serviceTimes=[t.accepted_at,t.pickup_at,t.dropoff_at,t.finished_at].map(stamp).filter(x=>x!==null);
      if(!serviceTimes.length){result.undated++;continue;}
      if(!serviceTimes.some(at=>at>=start&&at<end))continue;
      const driver=resolve(t,'driver',t.platform,drivers),vehicle=resolve(t,'vehicle',t.platform,vehicles);
      if(!driver||!vehicle){result.identityPending.push({id:t.id,source_trip_id:t.source_trip_id,reason:'identity_unconfirmed'});continue;}
      if (serviceTimes.some((time, i) => i > 0 && time < serviceTimes[i - 1])) {
        result.invalidTimes++;
        continue;
      }
      const first=serviceTimes[0],last=serviceTimes[serviceTimes.length - 1];
      const serviceStart=stamp(t.accepted_at)??stamp(t.pickup_at);
      const serviceEnd=stamp(t.finished_at)??stamp(t.dropoff_at);
      const registration = registeredPlates.get(vehicle.id);
      const groupKey=driver.id+'|'+vehicle.id;
      if(!groups.has(groupKey))groups.set(groupKey,{driverId:driver.id,driverName:String(driver.full_name||'Motorista identificado'),vehicleId:vehicle.id,plate:vehicle.plate,uber:0,bolt:0,firstObserved:first,lastObserved:last,missingServiceStart:0,missingServiceEnd:0,compatibleDeclarations:0,declarationPending:0,services:[],fleetPlateUnconfirmed:vehicleRosterPartial || repeatedPlates.has(registration),cartrackMatches:registration ? cartrack.filter(c=>plate(c.registration)===registration).length : 0});
      const g=groups.get(groupKey);g[t.platform]++;result.completed++;
      g.firstObserved=Math.min(g.firstObserved,first);g.lastObserved=Math.max(g.lastObserved,last);
      if(serviceStart===null)g.missingServiceStart++;
      if(serviceEnd===null)g.missingServiceEnd++;
      const matching = declarations.filter(s => {
        if (!s.entry || !s.exit || s.flags.length || s.entry.driver_id !== driver.id || s.entry.vehicle_id !== vehicle.id) return false;
        const entry = stamp(s.entry.registered_at), exit = stamp(s.exit.registered_at);
        if (first === last && serviceStart === null) return entry < last && last <= exit;
        if (first === last && serviceEnd === null) return entry <= first && first < exit;
        // A start and finish at one instant give no direction at a handover.
        if (first === last) return entry < first && first < exit;
        if (last <= entry || first >= exit) return false;
        return entry <= first + 300000 && exit >= last - 300000;
      });
      const matches=[...new Map(matching.map(s=>{
        const m={source:s.source,entry:stamp(s.entry.registered_at),exit:stamp(s.exit.registered_at)};
        return [m.source+'|'+m.entry+'|'+m.exit,m];
      })).values()];
      g.services.push({platform:t.platform,acceptedAt:stamp(t.accepted_at),pickupAt:stamp(t.pickup_at),endedAt:serviceEnd,firstObserved:first,matches,state:matches.length?'compatible':'pending'});
      g[matching.length?'compatibleDeclarations':'declarationPending']++;
    }
    for(const g of groups.values()){
      g.services.sort((a,b)=>a.firstObserved-b.firstObserved||a.platform.localeCompare(b.platform));
      if(result.partial){g.declarationPending+=g.compatibleDeclarations;g.compatibleDeclarations=0;for(const s of g.services){s.matches=[];s.state='partial';}}
    }
    result.groups=[...groups.values()].sort((a,b)=>a.driverName.localeCompare(b.driverName,'pt')||text(a.plate).localeCompare(text(b.plate)));
    return result;
  }
  const api={summarize};
  if(typeof module==='object'&&module.exports)module.exports=api;else root.TripConference=api;
})(typeof globalThis==='undefined'?this:globalThis);
