module.exports = function installFixture(fullWeek = false, cartrackDemo = false) {
  const profile = { id: 'admin', role: 'admin', status: 'Ativo', full_name: 'Administrador de teste' };
  const vehicle = { id: 'vehicle', plate: 'AA-00-AA' };
  const driver = { id: 'driver', full_name: 'Motorista de teste' };
  const vehicleEvent = { driver_name: driver.full_name, vehicle_id: vehicle.id, driver_id: driver.id, vehicle_plate: vehicle.plate };
  const tables = {
    profiles: [profile], drivers: [driver], vehicles: [vehicle],
    platform_trip_records: [{
      ...vehicleEvent, id: 'trip', source_trip_id: 'source', platform: 'bolt', order_status: 'completed',
      finished_at: '2026-11-10T10:30:00Z'
    }],
    vehicle_shift_events: [
      { ...vehicleEvent, id: 'entry', source_row:2, declared_odometer_km:1100, event_kind: 'entry', registered_at: '2026-11-10T09:00:00Z' },
      { ...vehicleEvent, id: 'exit', source_row:3, declared_odometer_km:1200, event_kind: 'exit', registered_at: '2026-11-10T11:00:00Z' }
    ]
  };
  if (fullWeek) {
    // Tuesday keeps the single Bolt service. Sunday contains just the declaration.
    for (const date of ['09','11','12','13','14','15']) {
      const day = '2026-11-' + date;
      for (const [index, original] of tables.vehicle_shift_events.slice(0, 2).entries()) {
        tables.vehicle_shift_events.push({...original, id:original.id+'-'+date,
          source_row:Number(date)*2+index, registered_at:day+original.registered_at.slice(10),
          declared_odometer_km:1100+(Number(date)-10)*100+index*100});
      }
      const platforms = date === '15' ? [] : date === '14' ? ['uber'] : ['uber','bolt'];
      for (const platform of platforms) {
        const id = platform+'-'+date;
        tables.platform_trip_records.push({...vehicleEvent, id, source_trip_id:id, platform,
          order_status:'completed', accepted_at:day+'T09:30:00Z', finished_at:day+'T10:00:00Z'});
      }
    }
  }
  if (cartrackDemo) {
    tables.vehicles.push({id:'manual-vehicle',plate:'BB-11-BB'});
    tables.drivers.push({id:'manual-driver',full_name:'Motorista manual de teste'});
    for (const [index, original] of tables.vehicle_shift_events.slice(0,2).entries()) {
      tables.vehicle_shift_events.push({...original,id:'manual-'+original.id,source_row:4+index,
        driver_id:'manual-driver',driver_name:'Motorista manual de teste',vehicle_id:'manual-vehicle',
        vehicle_plate:'BB-11-BB',declared_odometer_km:2000+index*50});
    }
  }
  window.fixture = { partial: false, reads: 0, events: tables.vehicle_shift_events };
  if (cartrackDemo) {
    window.fixture.roster = ['AA00AA'];
    window.fixture.historyTrips = [{id:'synthetic-cartrack',registration:'AA00AA',
      start:'2026-11-10T09:00:00Z',end:'2026-11-10T11:00:00Z',
      startOdometerKm:1000,endOdometerKm:1120}];
  }
  window.supabase = { createClient: () => ({
    rpc:async name=>{if(name!=='s2t_list_internal_documents')throw Error('Unexpected RPC');return {data:[]};},
    auth: {
      onAuthStateChange() {},
      async getSession() { return { data: { session: { user: { id: profile.id } } } }; }
    },
    functions:{async invoke(name,{body}) {
      if (name!=='cartrack-history' || (body.includeVehicleRoster !== (body.page === 1) && !(cartrackDemo && body.includeVehicleRoster === undefined))) throw Error('Unexpected request');
      if (window.fixture.historyFailure === 'offline') throw Error('Network unavailable');
      if (window.fixture.historyFailure === 'second-page') {
        if (body.page === 2) return {error:{message:'Service unavailable'}};
        return {data:{success:true,meta:{last_page:2,total:2},registeredPlates:[],trips:[{id:'first',registration:'BB11BB'}]}};
      }
      const trips = (window.fixture.historyTrips || []).filter(trip =>
        Date.parse(trip.start) < Date.parse(body.end) && Date.parse(trip.end) > Date.parse(body.start));
      return {data:{success:true,meta:{last_page:1,total:trips.length},trips,registeredPlates:body.includeVehicleRoster ? window.fixture.roster : undefined}};
    }},
    from(table) {
      let rows = tables[table] || [];
      let count = rows.length;
      let single = false;
      return {
        select() { return this; },
        eq(key, value) { rows = rows.filter(row => row[key] === value); count = rows.length; return this; },
        in() { return this; }, order() { return this; }, limit() { return this; },
        or() { return this; }, gte() { return this; }, lt() { return this; },
        single() { single = true; return this; },
        range(start, end) { rows = rows.slice(start, end + 1); return this; },
        then(resolve) {
          window.fixture.reads++;
          if (table === 'vehicle_shift_events' && window.fixture.formUnavailable) return resolve({error:{message:'Offline'}});
          return resolve({ data: single ? rows[0] : rows, count: window.fixture.partial && table === 'vehicles' ? null : count });
        }
      };
    }
  }) };
};
