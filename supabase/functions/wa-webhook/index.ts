// Recebe os avisos do provedor do WhatsApp e grava no banco. Publicar com verify_jwt = false:
// quem chama é o provedor, conferido por usuário e senha (segredo WA_WEBHOOK_AUTH = "usuario:senha").
const env = (k: string) => Deno.env.get(k) ?? "";
const secretKey = () => (env("SUPABASE_SECRET_KEYS") ? JSON.parse(env("SUPABASE_SECRET_KEYS")).default : "") || env("SUPABASE_SERVICE_ROLE_KEY");

async function same(a: string, b: string) {
  const h = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([h(a), h(b)]);
  return x.reduce((d, v, i) => d | (v ^ y[i]), 0) === 0;
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("ok", { status: req.method === "GET" ? 200 : 405 });
  const auth = env("WA_WEBHOOK_AUTH");
  if (!auth || !(await same(req.headers.get("authorization") ?? "", "Basic " + btoa(auth)))) return new Response("nao autorizado", { status: 401 });
  let payload: unknown;
  try { payload = await req.json(); } catch { return new Response("json invalido", { status: 400 }); }
  const key = secretKey();
  const headers: Record<string, string> = { "content-type": "application/json", apikey: key };
  if (!key.startsWith("sb_")) headers.authorization = "Bearer " + key; // chave antiga (JWT)
  const r = await fetch(env("SUPABASE_URL") + "/rest/v1/rpc/wa_ingest", { method: "POST", headers, body: JSON.stringify({ payload }) });
  // Erro aqui faz o provedor tentar de novo; mensagem repetida é ignorada pelo banco.
  if (!r.ok) { console.error("wa_ingest", r.status); return new Response("erro", { status: 500 }); }
  return new Response("ok");
});
