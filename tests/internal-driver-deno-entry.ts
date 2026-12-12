// Disposable test-only entry point. Exercise the real Deno HTTP server and
// unmodified handler/SDK, overriding the listener address and port. For Drive only,
// map the two exact Google origins to a disposable loopback HTTP double.
const modulePath = Deno.args[0];
const port = Number(Deno.args[1]);
if (!modulePath?.startsWith("file:") || ![18321, 18322, 18323, 18324, 18325, 18326, 18328].includes(port)) {
  throw new Error("Invalid local Deno fixture");
}
const url = new URL(Deno.env.get("SUPABASE_URL") || "");
if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.port !== "54321") {
  throw new Error("Refusing nonlocal Supabase endpoint");
}
const google = Deno.env.get("FLEET_TEST_GOOGLE_MOCK");
if ([18325,18326,18328].includes(port)) {
  if (google !== "http://127.0.0.1:18327") throw new Error("Missing local Google fixture");
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const target = new URL(input instanceof Request ? input.url : String(input));
    if (target.origin === url.origin) return nativeFetch(input, init);
    if (target.origin !== "https://oauth2.googleapis.com" &&
        target.origin !== "https://www.googleapis.com") {
      throw new Error("Unexpected document fixture network destination");
    }
    if (input instanceof Request) throw new Error("Unexpected Google Request object");
    // Preserve the original method, headers and body. Only route to loopback.
    const local = new URL("/"+target.hostname+target.pathname+target.search, google);
    return nativeFetch(local, {...init,redirect:"error"});
  };
} else if (google) {
  throw new Error("Unexpected Google fixture for driver access");
}
const serve = Deno.serve;
Object.defineProperty(Deno, "serve", {
  value: (handler: Deno.ServeHandler) => serve({hostname:"127.0.0.1",port}, handler),
  configurable: true,
});
await import(modulePath);
