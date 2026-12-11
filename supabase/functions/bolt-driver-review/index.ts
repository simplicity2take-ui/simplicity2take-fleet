import { handleFleetSync } from "../bolt-sync/handler.ts";
// Candidate endpoint. No production deployment or enablement by this change.
Deno.serve((req: Request) => handleFleetSync(req, false, true));
