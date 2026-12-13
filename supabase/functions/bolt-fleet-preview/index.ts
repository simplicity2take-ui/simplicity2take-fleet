import { handleFleetSync } from "../bolt-sync/handler.ts";

Deno.serve((req: Request) => handleFleetSync(req, true));
