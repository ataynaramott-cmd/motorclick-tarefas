// Envia uma resposta pelo WhatsApp. Chamado pelo CRM com o login da pessoa.
// Segredos: WA_KEYS = {"<phone_number_id>":"<chave do provedor>"}; WA_API_URL (opcional).
const env = (k: string) => Deno.env.get(k) ?? "";
const pick = (novo: string, antigo: string) => (env(novo) ? JSON.parse(env(novo)).default : "") || env(antigo);
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, x-client-info, apikey, content-type" };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, "content-type": "application/json" } });

async function rpc(name: string, args: unknown, apikey: string, bearer?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", apikey };
  if (bearer) headers.authorization = bearer; else if (!apikey.startsWith("sb_")) headers.authorization = "Bearer " + apikey;
  const r = await fetch(env("SUPABASE_URL") + "/rest/v1/rpc/" + name, { method: "POST", headers, body: JSON.stringify(args) });
  const t = await r.text();
  return { ok: r.ok, data: t ? JSON.parse(t) : null };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "metodo" }, 405);
  const user = req.headers.get("authorization");
  if (!user) return json({ error: "sem_acesso" }, 401);
  let b: { id?: string; chat_id?: string; text?: string };
  try { b = await req.json(); } catch { return json({ error: "json" }, 400); }

  const begin = await rpc("wa_send_begin", { p_id: b.id, p_chat: b.chat_id, p_text: b.text }, pick("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY"), user);
  if (!begin.ok) return json({ error: begin.data?.message ?? "erro" }, 400);
  if (!begin.data.go) return json({ ok: true, repeated: true });

  const done = (wa: string | null, status: string, error: string | null) =>
    rpc("wa_send_done", { p_id: b.id, p_wa: wa, p_status: status, p_error: error }, pick("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY"));

  const key = JSON.parse(env("WA_KEYS") || "{}")[begin.data.number_id];
  if (!key) { await done(null, "failed", "Número ainda não conectado ao provedor"); return json({ error: "sem_chave" }, 400); }
  // Telefone vai em "to"; cliente sem telefone visível vai em "recipient".
  const dest = /^\+?\d+$/.test(begin.data.to) ? { to: begin.data.to } : { recipient: begin.data.to };
  let r: Response;
  try {
    r = await fetch(env("WA_API_URL") || "https://waba-v2.360dialog.io/messages", {
      method: "POST", headers: { "content-type": "application/json", "D360-API-KEY": key }, signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", ...dest, type: "text", text: { body: b.text } }),
    });
  } catch {
    await done(null, "unknown", "Sem resposta do provedor. Confira no celular antes de reenviar");
    return json({ error: "sem_resposta" }, 502);
  }
  const res = await r.json().catch(() => null);
  const wa = res?.messages?.[0]?.id;
  if (r.ok && wa) { await done(wa, "sent", null); return json({ ok: true }); }
  if (r.ok || r.status >= 500) { await done(null, "unknown", "Resposta inesperada do provedor. Confira no celular antes de reenviar"); return json({ error: "incerto" }, 502); }
  await done(null, "failed", String(res?.error?.error_data?.details ?? res?.error?.message ?? "Recusada pelo provedor (" + r.status + ")").slice(0, 300));
  return json({ error: "recusada" }, 400);
});
