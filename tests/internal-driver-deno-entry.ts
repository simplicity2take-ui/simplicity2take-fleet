// Disposable test-only entry point. Exercise the real Deno HTTP server and
// unmodified handler/SDK, overriding only the listener address and port.
const modulePath = Deno.args[0];
const port = Number(Deno.args[1]);
if (!modulePath?.startsWith("file:") || ![18321, 18322, 18323, 18324].includes(port)) {
  throw new Error("Invalid local Deno fixture");
}
const url = new URL(Deno.env.get("SUPABASE_URL") || "");
if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.port !== "54321") {
  throw new Error("Refusing nonlocal Supabase endpoint");
}
const serve = Deno.serve;
Object.defineProperty(Deno, "serve", {
  value: (handler: Deno.ServeHandler) => serve({hostname:"127.0.0.1",port}, handler),
  configurable: true,
});
await import(modulePath);
