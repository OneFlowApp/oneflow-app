// Sends waiting rows from public.klaviyo_outbox to Klaviyo (runs every 5 minutes from pg_cron).
// Secrets: KLAVIYO_PRIVATE_KEY (Klaviyo private API key) and KLAVIYO_LIST_ID (marketing list).
// Deploy with Verify JWT OFF (pg_cron calls it without a sign-in).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const REVISION = "2026-10-15";
const API = "https://a.klaviyo.com/api";
const BATCH = 120;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

type Outbox = {
  id: number;
  kind: "profile" | "event";
  profile_id: string;
  metric: string | null;
  properties: Record<string, unknown> | null;
  value: number | null;
  occurred_at: string;
  unique_id: string | null;
  attempts: number;
};

type Payload = {
  email: string | null;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  city: string | null;
  country: string | null;
  marketing_opt_in: boolean;
  marketing_opt_in_at: string | null;
  [k: string]: unknown;
};

/** South African mobiles to +27…; anything else that already looks international is kept. */
function e164(phone: string | null): string | undefined {
  const raw = String(phone ?? "").trim();
  if (!raw) return undefined;
  const digits = raw.replace(/\D/g, "");
  if (/^0[678]\d{8}$/.test(digits)) return `+27${digits.slice(1)}`;
  if (/^27[678]\d{8}$/.test(digits)) return `+${digits}`;
  if (raw.startsWith("+") && digits.length >= 8 && digits.length <= 15) return `+${digits}`;
  return undefined;
}

/** Past time, no milliseconds (Klaviyo rejects anything else for historical consent). */
function consentedAt(optInAt: string | null, memberSince?: unknown): string {
  // The earliest date we know they agreed: when they joined (marketing is part of sign-up).
  const times = [optInAt, memberSince]
    .map((v) => (v ? new Date(String(v)).getTime() : NaN))
    .filter((n) => Number.isFinite(n));
  const t = times.length ? Math.min(...times) : NaN;
  const safe = Number.isFinite(t) ? Math.min(t, Date.now() - 3_600_000) : Date.now() - 3_600_000;
  return new Date(safe).toISOString().replace(/\.\d{3}Z$/, "Z");
}

async function klaviyo(key: string, path: string, body: unknown): Promise<void> {
  const res = await fetch(`${API}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Klaviyo-API-Key ${key}`,
      accept: "application/vnd.api+json",
      "content-type": "application/vnd.api+json",
      revision: REVISION,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`${path} ${res.status}: ${text.slice(0, 400)}`);
  }
}

function profileAttributes(p: Payload) {
  const {
    email,
    first_name,
    last_name,
    phone,
    city,
    country,
    marketing_opt_in: _optIn,
    marketing_opt_in_at: _optInAt,
    ...rest
  } = p;
  void _optIn;
  void _optInAt;
  const phone_number = e164(phone);
  return {
    email: email ?? undefined,
    first_name: first_name ?? undefined,
    last_name: last_name ?? undefined,
    ...(phone_number ? { phone_number } : {}),
    location: { city: city ?? undefined, country: country ?? undefined },
    properties: { ...rest, marketing_opt_in: p.marketing_opt_in, source: "One Flow app" },
  };
}

async function sendProfile(key: string, listId: string, p: Payload) {
  if (!p.email) return;
  await klaviyo(key, "/profile-import", { data: { type: "profile", attributes: profileAttributes(p) } });

  const job = (type: string, consent: "SUBSCRIBED" | "UNSUBSCRIBED") => ({
    data: {
      type,
      attributes: {
        ...(consent === "SUBSCRIBED" ? { custom_source: "One Flow app", historical_import: true } : {}),
        profiles: {
          data: [
            {
              type: "profile",
              attributes: {
                email: p.email,
                subscriptions: {
                  email: {
                    marketing:
                      consent === "SUBSCRIBED"
                        ? { consent, consented_at: consentedAt(p.marketing_opt_in_at, p.member_since) }
                        : { consent },
                  },
                },
              },
            },
          ],
        },
      },
      relationships: { list: { data: { type: "list", id: listId } } },
    },
  });

  if (p.marketing_opt_in) {
    try {
      await klaviyo(
        key,
        "/profile-subscription-bulk-create-jobs",
        job("profile-subscription-bulk-create-job", "SUBSCRIBED"),
      );
    } catch (e) {
      // Already subscribed in Klaviyo from before (e.g. an earlier sign-up form): nothing to do.
      if (!/backdated consent date .* is after current subscription date/i.test(String((e as Error)?.message ?? e))) {
        throw e;
      }
    }
  } else {
    await klaviyo(key, "/profile-subscription-bulk-delete-jobs", job("profile-subscription-bulk-delete-job", "UNSUBSCRIBED"));
  }
}

async function sendEvent(key: string, row: Outbox, p: Payload) {
  if (!p.email) return;
  await klaviyo(key, "/events", {
    data: {
      type: "event",
      attributes: {
        properties: row.properties ?? {},
        time: row.occurred_at,
        ...(row.value != null ? { value: Number(row.value) } : {}),
        ...(row.unique_id ? { unique_id: row.unique_id } : {}),
        metric: { data: { type: "metric", attributes: { name: row.metric } } },
        profile: {
          data: {
            type: "profile",
            attributes: { email: p.email, first_name: p.first_name ?? undefined, last_name: p.last_name ?? undefined },
          },
        },
      },
    },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  const key = Deno.env.get("KLAVIYO_PRIVATE_KEY") ?? "";
  const listId = Deno.env.get("KLAVIYO_LIST_ID") ?? "";
  if (!key || !listId) return json({ ok: false, error: "KLAVIYO_PRIVATE_KEY or KLAVIYO_LIST_ID not set" }, 500);

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: rows, error } = await sb
    .from("klaviyo_outbox")
    .select("id, kind, profile_id, metric, properties, value, occurred_at, unique_id, attempts")
    .is("sent_at", null)
    .lt("attempts", 5)
    .order("id")
    .limit(BATCH);
  if (error) return json({ ok: false, error: error.message }, 500);

  const payloads = new Map<string, Payload | null>();
  const payloadFor = async (id: string) => {
    if (!payloads.has(id)) {
      const { data } = await sb.rpc("klaviyo_profile_payload", { p_profile_id: id });
      payloads.set(id, (data as Payload | null) ?? null);
    }
    return payloads.get(id) ?? null;
  };

  let sent = 0;
  let failed = 0;
  const work = (rows ?? []) as Outbox[];
  // A few at a time keeps well under Klaviyo's rate limits.
  for (let i = 0; i < work.length; i += 4) {
    await Promise.all(
      work.slice(i, i + 4).map(async (row) => {
        try {
          const p = await payloadFor(row.profile_id);
          if (p) {
            if (row.kind === "profile") await sendProfile(key, listId, p);
            else await sendEvent(key, row, p);
          }
          await sb.from("klaviyo_outbox").update({ sent_at: new Date().toISOString(), last_error: null }).eq("id", row.id);
          sent++;
        } catch (e) {
          failed++;
          await sb
            .from("klaviyo_outbox")
            .update({ attempts: row.attempts + 1, last_error: String((e as Error)?.message ?? e).slice(0, 500) })
            .eq("id", row.id);
        }
      }),
    );
  }

  return json({ ok: true, sent, failed, batch: work.length });
});
