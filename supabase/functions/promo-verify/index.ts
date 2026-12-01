import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

/**
 * Work email verification for corporate promo codes.
 *   { action: "send", code, email }  -> checks the email is at the code's company domain, emails a 6-digit code
 *   { action: "confirm", code, otp } -> checks the 6-digit code; on success the member is verified for that promo
 * The signed-in member is taken from their session. Verified members keep it for as long as the promo runs.
 */

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

async function sha256(text: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function domainOk(email: string, domains: string[]) {
  const at = email.lastIndexOf("@");
  if (at < 1) return false;
  const host = email.slice(at + 1);
  return domains.some((d) => host === d || host.endsWith(`.${d}`));
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const auth = req.headers.get("Authorization") ?? "";
    const userClient = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
    const { data: u } = await userClient.auth.getUser();
    const profileId = u?.user?.id;
    if (!profileId) return json({ error: "Please sign in to use this code." }, 401);

    const sb: any = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const body = await req.json().catch(() => ({}));
    const action = String(body.action ?? "");
    const promoCode = String(body.code ?? "").trim().toUpperCase();

    const { data: promo } = await sb
      .from("promotions")
      .select("id, code, name, verify_email_domains, is_active, valid_until")
      .eq("code", promoCode)
      .maybeSingle();
    const domains = ((promo?.verify_email_domains ?? []) as string[]).map((d) => d.toLowerCase());
    if (!promo || !promo.is_active || domains.length === 0) return json({ error: "Code not found." }, 404);
    if (promo.valid_until && new Date(promo.valid_until).getTime() < Date.now()) {
      return json({ error: "Code has expired." }, 400);
    }

    const { data: already } = await sb
      .from("promo_verifications")
      .select("email")
      .eq("promotion_id", promo.id)
      .eq("profile_id", profileId)
      .maybeSingle();
    if (already) return json({ verified: true, email: already.email });

    if (action === "send") {
      const email = String(body.email ?? "").trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "Please enter your work email." }, 400);
      if (!domainOk(email, domains)) {
        return json({ error: `This code is for ${domains.map((d) => `@${d}`).join(" or ")} email addresses only.` }, 400);
      }
      const { data: taken } = await sb
        .from("promo_verifications")
        .select("profile_id")
        .eq("promotion_id", promo.id)
        .ilike("email", email)
        .maybeSingle();
      if (taken) return json({ error: "This work email is already verified on another account." }, 400);

      // At most 5 codes an hour per member.
      const hourAgo = new Date(Date.now() - 3600_000).toISOString();
      const { count } = await sb
        .from("promo_verification_codes")
        .select("id", { count: "exact", head: true })
        .eq("profile_id", profileId)
        .gte("created_at", hourAgo);
      if ((count ?? 0) >= 5) return json({ error: "Too many codes sent. Please try again in an hour." }, 429);

      const otp = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
      const id = crypto.randomUUID();
      const { error: insErr } = await sb.from("promo_verification_codes").insert({
        id,
        promotion_id: promo.id,
        profile_id: profileId,
        email,
        code_hash: await sha256(`${id}:${otp}`),
        expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
      });
      if (insErr) return json({ error: "Could not create a code. Please try again." }, 500);

      const apiKey = Deno.env.get("RESEND_API_KEY");
      if (!apiKey) return json({ error: "Email is not set up." }, 500);
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: "One Flow <noreply@oneflow.co.za>",
          to: [email],
          subject: `Your One Flow verification code: ${otp}`,
          html: `<!doctype html><html><body style="margin:0;background:#f4f2ee;font-family:Arial,sans-serif;color:#1f1f1f">
            <div style="max-width:480px;margin:0 auto;padding:24px">
              <p style="margin:0 0 12px">Here's your code to confirm your work email for <strong>${promo.code}</strong>:</p>
              <p style="font-size:32px;letter-spacing:6px;font-weight:700;margin:0 0 12px">${otp}</p>
              <p style="margin:0;color:#6b6b6b;font-size:13px">It expires in 15 minutes. If you didn't ask for this, you can ignore this email.</p>
            </div></body></html>`,
        }),
      });
      if (!res.ok) return json({ error: "Could not send the email. Please check the address and try again." }, 502);
      return json({ sent: true, email });
    }

    if (action === "confirm") {
      const otp = String(body.otp ?? "").replace(/\D/g, "");
      const { data: row } = await sb
        .from("promo_verification_codes")
        .select("id, email, code_hash, attempts, expires_at")
        .eq("profile_id", profileId)
        .eq("promotion_id", promo.id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!row || new Date(row.expires_at).getTime() < Date.now()) {
        return json({ error: "That code has expired. Please send a new one." }, 400);
      }
      if (row.attempts >= 5) return json({ error: "Too many tries. Please send a new code." }, 400);
      if ((await sha256(`${row.id}:${otp}`)) !== row.code_hash) {
        await sb.from("promo_verification_codes").update({ attempts: row.attempts + 1 }).eq("id", row.id);
        return json({ error: "That code isn't right. Please check the email and try again." }, 400);
      }
      const { error: vErr } = await sb
        .from("promo_verifications")
        .insert({ promotion_id: promo.id, profile_id: profileId, email: row.email });
      if (vErr && vErr.code !== "23505") return json({ error: "Could not save. Please try again." }, 500);
      if (vErr) return json({ error: "This work email is already verified on another account." }, 400);
      await sb.from("promo_verification_codes").delete().eq("profile_id", profileId).eq("promotion_id", promo.id);
      return json({ verified: true, email: row.email });
    }

    return json({ verified: false, domains });
  } catch (e) {
    console.error("promo-verify", e);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
});
