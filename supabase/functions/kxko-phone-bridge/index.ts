import { createClient } from "npm:@supabase/supabase-js@2";

const AGENT_SECRET = Deno.env.get("KXKO_AGENT_SECRET") ?? "";
const OWNER_ID = Deno.env.get("KXKO_OWNER_ID") ?? "";
const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

const MAX_BYTES = 256_000;
const MESSAGE_TYPES = ["message", "question", "answer", "permission_request", "system"];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

const isUuid = (v: unknown): v is string =>
  typeof v === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

async function poll() {
  // Claimed permissions are excluded by looking for a kxko audit row.
  const { data: claimed, error: cErr } = await supabase.from("kxko_permission_audit")
    .select("request_id").eq("owner_id", OWNER_ID).eq("actor", "kxko");
  if (cErr) throw cErr;
  const claimedIds = new Set((claimed ?? []).map((r) => r.request_id));

  const { data: messages, error: mErr } = await supabase.from("kxko_messages")
    .select("id, conversation_id, message_type, body")
    .eq("owner_id", OWNER_ID).eq("sender", "user").eq("status", "sent")
    .order("created_at", { ascending: true }).limit(30);
  if (mErr) throw mErr;

  const { data: permissions, error: pErr } = await supabase.from("kxko_permission_requests")
    .select("id, action, decided_at, status")
    .eq("owner_id", OWNER_ID).eq("status", "approved")
    .order("decided_at", { ascending: true }).limit(30);
  if (pErr) throw pErr;

  return {
    messages: (messages ?? []).map((m) => ({
      message_id: m.id,
      conversation_id: m.conversation_id,
      type: m.message_type,
      text: m.body,
    })),
    permissions: (permissions ?? []).filter((p) => !claimedIds.has(p.id)),
  };
}

async function ackMessages(ids: unknown[]) {
  const valid = ids.filter(isUuid);
  if (!valid.length) return {};
  const { error } = await supabase.from("kxko_messages")
    .update({ status: "read" }).eq("owner_id", OWNER_ID).in("id", valid);
  if (error) throw error;
  return {};
}

async function auditPermission(requestId: string, actor: string) {
  const { data: row, error: rErr } = await supabase.from("kxko_permission_requests")
    .select("id, status").eq("owner_id", OWNER_ID).eq("id", requestId).maybeSingle();
  if (rErr) throw rErr;
  if (!row) return { error: "permission request not found" };
  const { error } = await supabase.from("kxko_permission_audit").insert({
    owner_id: OWNER_ID, request_id: requestId,
    from_status: row.status, to_status: row.status, actor,
  });
  if (error) throw error;
  return { status: row.status };
}

async function activity(b: any) {
  const sourceId = text(b.source_event_id, 200);
  const { data: existing } = await supabase.from("kxko_activities")
    .select("id").eq("owner_id", OWNER_ID).contains("details", { source_event_id: sourceId }).limit(1);
  if (existing?.length) return {};
  const details = { ...(typeof b.details === "object" && b.details ? b.details : {}), source_event_id: sourceId };
  const { error } = await supabase.from("kxko_activities").insert({
    owner_id: OWNER_ID, kind: text(b.kind, 60), summary: text(b.summary, 500),
    outcome: text(b.outcome, 40) || "completed", details,
  });
  if (error) throw error;
  return {};
}

async function thought(b: any) {
  const { error } = await supabase.from("kxko_thoughts").insert({
    owner_id: OWNER_ID, category: text(b.category, 60) || "reflection",
    body: text(b.body, 4000),
    source_kind: b.source_kind === "generated" ? "generated_summary" : "recorded",
  });
  if (error) throw error;
  return {};
}

async function message(b: any) {
  if (!isUuid(b.conversation_id)) return { error: "invalid conversation_id" };
  const type = MESSAGE_TYPES.includes(b.message_type) ? b.message_type : "message";
  const { error: convErr } = await supabase.from("kxko_conversations")
    .upsert({ id: b.conversation_id, owner_id: OWNER_ID }, { onConflict: "id", ignoreDuplicates: true });
  if (convErr) throw convErr;
  const row: Record<string, unknown> = {
    owner_id: OWNER_ID, conversation_id: b.conversation_id, sender: "kxko",
    message_type: type, body: text(b.body, 4000), status: "sent",
  };
  if (isUuid(b.id)) { row.id = b.id; row.client_id = b.id; }
  const { error } = await supabase.from("kxko_messages")
    .upsert(row, { onConflict: "id", ignoreDuplicates: true });
  if (error) throw error;
  return {};
}

async function notification(b: any) {
  const { error } = await supabase.from("kxko_notifications").insert({
    owner_id: OWNER_ID, kind: text(b.kind, 60) || "info",
    title: text(b.title, 200), body: text(b.body, 1000),
  });
  if (error) throw error;
  return {};
}

async function permissionRequest(b: any) {
  const hash = text(b.action_hash, 200);
  const { data: existing } = await supabase.from("kxko_permission_requests")
    .select("id").eq("owner_id", OWNER_ID).eq("status", "pending")
    .contains("action", { hash }).limit(1);
  if (existing?.length) return {};
  const { error } = await supabase.from("kxko_permission_requests").insert({
    owner_id: OWNER_ID, summary: text(b.summary, 500), reason: text(b.reason, 1000),
    action: { action: text(b.action, 200), hash },
  });
  if (error) throw error;
  return {};
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  if (!AGENT_SECRET || !OWNER_ID) return json({ error: "server not configured" }, 500);
  if (!safeEqual(req.headers.get("X-Kxko-Agent-Key") ?? "", AGENT_SECRET)) {
    return json({ error: "unauthorized" }, 401);
  }

  const raw = await req.text();
  if (raw.length > MAX_BYTES) return json({ error: "payload too large" }, 413);

  let b: any;
  try { b = JSON.parse(raw); } catch { return json({ error: "invalid json" }, 400); }

  try {
    switch (b?.command) {
      case "poll": return json(await poll());
      case "ack_messages": return json(await ackMessages(Array.isArray(b.ids) ? b.ids : []));
      case "ack_permissions": {
        const ids = Array.isArray(b.ids) ? b.ids.filter(isUuid) : [];
        for (const id of ids) await auditPermission(id, "kxko");
        return json({});
      }
      case "claim_permission":
        return json(isUuid(b.id) ? await auditPermission(b.id, "kxko") : { error: "invalid id" });
      case "activity": return json(await activity(b));
      case "thought": return json(await thought(b));
      case "message": return json(await message(b));
      case "notification": return json(await notification(b));
      case "permission_request": return json(await permissionRequest(b));
      default: return json({ error: "unknown command" }, 400);
    }
  } catch (error) {
    console.error(error);
    return json({ error: "database error" }, 500);
  }
});
