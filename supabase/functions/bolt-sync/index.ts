import { handleFleetSync } from "./handler.ts";

Deno.serve((req: Request) => handleFleetSync(req));
