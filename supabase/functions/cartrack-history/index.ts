import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.105.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "https://fleet.simplicity2take.com",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Cache-Control": "private, no-store",
};

const BASE = "https://fleetapi-pt.cartrack.com/rest";

function pageNumber(value: unknown): number {
  if (typeof value !== "number" && !(typeof value === "string" && /^\d+$/.test(value))) return NaN;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : NaN;
}

// Only a complete inventory can establish that a vehicle is absent from the roster.
async function registeredPlates(headers: Record<string,string>): Promise<string[] | null> {
  const pageSize = 1000, maxPages = 10;
  const plates = new Set<string>();
  const vehicleIds = new Set<string>();
  const signal = AbortSignal.timeout(10000);
  let lastPage = 1, total = 0;
  try {
    for (let page = 1; page <= lastPage; page++) {
      const response = await fetch(BASE + "/vehicles?limit=" + pageSize + "&page=" + page, {headers,signal});
      if (!response.ok) return null;
      const {data,meta,links} = await response.json();
      const last = pageNumber(meta?.last_page), count = pageNumber(meta?.total);
      if (!Array.isArray(data) || data.length > pageSize || pageNumber(meta?.current_page) !== page ||
          !Number.isFinite(last) || !Number.isFinite(count) || last < page || last > maxPages) return null;
      if (page === 1) {
        lastPage = last;
        total = count;
        if (total > lastPage * pageSize) return null;
      } else if (last !== lastPage || count !== total) return null;
      // Conflicting continuation on the terminal page cannot prove absence.
      if (page === lastPage && (links?.next || meta?.next_page_url)) return null;
      for (const row of data) {
        const plate = typeof row?.registration === "string" ? row.registration.toUpperCase().replace(/[^A-Z0-9]/g,"") : "";
        if (!plate || plates.has(plate)) return null;
        const vehicleId = row.vehicle_id;
        if (vehicleId != null) {
          const id = typeof vehicleId === "number" && Number.isSafeInteger(vehicleId) && vehicleId >= 0
            ? String(vehicleId)
            : typeof vehicleId === "string" && vehicleId.trim() && vehicleId === vehicleId.trim() ? vehicleId : null;
          if (id === null || vehicleIds.has(id)) return null;
          vehicleIds.add(id);
        }
        plates.add(plate);
      }
      if (page < lastPage && (!data.length || plates.size >= total)) return null;
    }
    return plates.size === total ? [...plates] : null;
  } catch {
    return null;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  if (req.method !== "POST") return new Response(JSON.stringify({success:false,error:"Método não permitido."}), {status:405,headers:{...corsHeaders,"Content-Type":"application/json"}});

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, serviceKey);
  const cronKey = req.headers.get("x-cartrack-sync-key");
  const token = req.headers.get("Authorization")?.replace(/^Bearer /i, "");
  let authorizedUserId: string | null = null;
  const denied = (error: string, status: number) => new Response(JSON.stringify({success:false,error}), {
    status,headers:{...corsHeaders,"Content-Type":"application/json"}
  });
  async function checkAuthorization(): Promise<Response | null> {
    try {
      if (cronKey) {
        const { data: allowed, error } = await supabase.rpc("verify_cartrack_sync_key", { candidate: cronKey });
        return error || allowed !== true ? denied("Não autorizado.", 403) : null;
      }
      if (!token) return denied("Não autenticado.", 401);
      const {data: {user}, error} = await supabase.auth.getUser(token);
      if (error || !user || (authorizedUserId !== null && user.id !== authorizedUserId)) {
        return denied("Sessão inválida.", 401);
      }
      const {data: profile, error: profileError} = await supabase.from("profiles").select("role,status").eq("id", user.id).maybeSingle();
      if (profileError || profile?.role !== "admin" || profile?.status !== "Ativo") {
        return denied("Apenas o administrador pode sincronizar.", 403);
      }
      authorizedUserId = user.id;
      return null;
    } catch {
      return denied("Não foi possível verificar a autorização.", 503);
    }
  }
  const initialDenial = await checkAuthorization();
  if (initialDenial) return initialDenial;
  const username = Deno.env.get("CARTRACK_USERNAME");
  const password = Deno.env.get("CARTRACK_PASSWORD");

  if (!username || !password) {
    return new Response(JSON.stringify({ success:false, error:"Cartrack credentials are not configured." }), {
      status:500, headers:{...corsHeaders,"Content-Type":"application/json"}
    });
  }

  const auth = "Basic " + btoa(username + ":" + password);
  const headers = { "Accept":"application/json", "Authorization":auth };


  try {
    const body = await req.json().catch(() => ({}));
    const end = new Date(body.end || Date.now());
    const start = new Date(body.start || end.getTime() - 86400000);
    const page = Number(body.page || 1);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start || end.getTime()-start.getTime() > 31*86400000 || !Number.isInteger(page) || page<1 || page>100) {
      return new Response(JSON.stringify({success:false,error:"Período inválido. Escolhe até 31 dias."}),{status:400,headers:{...corsHeaders,"Content-Type":"application/json"}});
    }
    const params = new URLSearchParams({start_timestamp:start.toISOString().slice(0,19).replace("T"," "),end_timestamp:end.toISOString().slice(0,19).replace("T"," "),page:String(page),limit:"1000",incl_private:"false"});
    const response = await fetch(BASE + "/trips?" + params, {headers,signal:AbortSignal.timeout(45000)});
    if (!response.ok) return new Response(JSON.stringify({success:false,upstreamStatus:response.status,error:"A Cartrack não disponibilizou o histórico da ignição nesta consulta."}),{status:502,headers:{...corsHeaders,"Content-Type":"application/json"}});
    const payload = await response.json();
    if (!Array.isArray(payload?.data)) throw new Error("Unexpected response");
    const odometerKm = (value: unknown): number | null => {
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
      return value / 1000;
    };
    const trips = payload.data.map((trip:any)=>({
      id:trip.trip_id,
      registration:typeof trip.registration === "string" ? trip.registration.trim().toUpperCase() : "",
      start:trip.start_timestamp ?? null,
      end:trip.end_timestamp ?? null,
      startOdometerKm:odometerKm(trip.start_odometer),
      endOdometerKm:odometerKm(trip.end_odometer),
      durationSeconds:trip.trip_duration_seconds == null ? null : Number(trip.trip_duration_seconds),
      duration:trip.trip_duration ?? null
    }));
    const tripDenial = await checkAuthorization();
    if (tripDenial) return tripDenial;
    const roster = body.includeVehicleRoster === true && page === 1 ? await registeredPlates(headers) : undefined;
    if (body.includeVehicleRoster === true && page === 1) {
      const rosterDenial = await checkAuthorization();
      if (rosterDenial) return rosterDenial;
    }
    return new Response(JSON.stringify({success:true,trips,registeredPlates:roster,meta:payload.meta ?? null,hasNextPage:Boolean(payload.links?.next || payload.meta?.next_page_url),start:start.toISOString(),end:end.toISOString(),privateTripsIncluded:false}),{status:200,headers:{...corsHeaders,"Content-Type":"application/json"}});
  } catch {
    return new Response(JSON.stringify({success:false,error:"Não foi possível consultar o histórico da Cartrack. Tenta novamente mais tarde."}),{status:502,headers:{...corsHeaders,"Content-Type":"application/json"}});
  }
});
