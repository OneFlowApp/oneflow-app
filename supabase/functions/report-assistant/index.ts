import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

/**
 * Report assistant for directors. A plain-English question about the studio's data gets a short
 * answer, with a small table when useful. Claude writes read-only SQL that runs through
 * director_report_query as the signed-in director (read-only, max 500 rows, 10 s each).
 *
 * Secrets: ANTHROPIC_API_KEY (required), REPORT_ASSISTANT_MODEL (optional).
 */

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const MAX_STEPS = 10;

const SYSTEM = `You are the reporting assistant inside the One Flow admin app. One Flow is a yoga, sculpt, reformer pilates and wellness (sauna and cold plunge) studio in Cape Town. This app runs the Longkloof studio. Only directors talk to you.

Answer questions about the studio's data by querying the Postgres database with the run_sql tool (read-only, PostgreSQL). Use list_columns when you're not sure of a table's columns; never guess column names twice.

HOW TO ANSWER
- Lead with the answer in one or two plain sentences. Then, if it helps, one small markdown table (max 12 rows). Then at most one line on how you counted it if that matters (date range, what was excluded).
- Short, warm, direct. No jargon, no SQL, no table or column names in the answer.
- Money in Rand like R1 250. Percentages to whole numbers. Dates like Tue 9 Dec, times like 09:30.
- If the question doesn't say a period, use the last 90 days and say so.
- If the data can't answer it, say what's missing in one sentence. Never make numbers up.

DATA NOTES
- All timestamps are stored in UTC. Studio time is Africa/Johannesburg: use (col at time zone 'Africa/Johannesburg') for days, weekdays and clock times. Today is ${new Date().toISOString().slice(0, 10)}.
- classes: one row per class session. name (e.g. 'Reformer: Pilates Flow', 'Reformer: LIIT', 'Reformer: Strength & HIIT', 'Sculpt: HIIT', 'Sculpt: LIIT', 'Sculpt: Kettle Bell', 'Yoga: Power', 'Yoga: Warm Vinyasa', 'Pilates: Flow', 'Wellzone', 'Wellzone: Guided Sauna Journey'; names may end in ' by <partner>'), class_type, location ('Mat Room', 'Reformer Room', 'Wellzone'), starts_at, ends_at, capacity, booked_count, guide_id (-> guides.id), guide_name, is_cancelled. Leave out is_cancelled classes unless asked.
- bookings: class_id, profile_id, status ('confirmed', 'attended', 'cancelled', and others), payment_method, credit_id, created_at. A class's attendance = bookings with status in ('confirmed','attended') for past classes; 'attended' means checked in. Fill rate = those bookings / capacity.
- user_credits: one row per pass part a member holds. profile_id, product_id (-> products.id), product_name, category, credits_total, credits_remaining, is_unlimited, expires_at, purchased_at, created_at, refunded_at, access_scope ('longkloof' or 'open_access' = both studios), yoco_payment_id, amount_paid_zar.
  Sales rules: one pack can be several rows sharing one yoco_payment_id: count it once. Online sale = yoco_payment_id not starting with 'manual' and not null and not 'welcome_comp'; its value = max(amount_paid_zar) for that yoco_payment_id, else products.price_zar. yoco_payment_id 'manual_green_point%' or 'manual_studio%' = paid at a desk (amount_paid_zar). Other 'manual%' or null = comp/assigned, not revenue. Exclude refunded_at is not null from revenue.
- products: id, name, category, price_zar, credit_count, is_active.
- profiles: id, first_name, last_name, email, phone, created_at (joined), role. Members are profiles; staff have a role like 'director', 'management', 'front_desk', 'guide'.
- guides: id, profile_id (-> profiles.id), is_active. Guide names: classes.guide_name, or join guides -> profiles.
- class_reviews: member ratings of classes (check columns with list_columns).
- offline_revenue: takings rung up at the desk (check columns).
- Other tables you may find useful: waitlist_entries, guide_invoices, promotions, member_fees, pack_gifts, class_types, offline_revenue.`;

const TOOLS = [
  {
    name: "run_sql",
    description:
      "Run one read-only PostgreSQL SELECT (or WITH ... SELECT) on the studio database. Returns up to 500 rows as JSON. Aggregate in SQL rather than pulling raw rows.",
    input_schema: {
      type: "object",
      properties: { sql: { type: "string", description: "A single SELECT statement, no semicolon." } },
      required: ["sql"],
    },
  },
  {
    name: "list_columns",
    description: "List the columns and types of a table in the public schema.",
    input_schema: {
      type: "object",
      properties: { table: { type: "string" } },
      required: ["table"],
    },
  },
];

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
    if (!apiKey) return json({ error: "The report assistant isn't switched on yet (missing API key)." }, 500);

    const auth = req.headers.get("Authorization") ?? "";
    const db: any = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: auth } },
    });
    const { data: u } = await db.auth.getUser();
    if (!u?.user) return json({ error: "Please sign in." }, 401);
    // director_report_query refuses anyone who isn't a director.
    const { error: probe } = await db.rpc("director_report_query", { p_sql: "select 1 as ok" });
    if (probe) return json({ error: "The report assistant is for directors only." }, 403);

    const body = await req.json().catch(() => ({}));
    const question = String(body.question ?? "").trim().slice(0, 2000);
    if (!question) return json({ error: "Ask a question." }, 400);
    const history = (Array.isArray(body.history) ? body.history : [])
      .slice(-6)
      .filter((m: any) => (m?.role === "user" || m?.role === "assistant") && typeof m?.text === "string")
      .map((m: any) => ({ role: m.role, content: String(m.text).slice(0, 4000) }));

    const messages: any[] = [...history, { role: "user", content: question }];

    for (let step = 0; step < MAX_STEPS; step++) {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: Deno.env.get("REPORT_ASSISTANT_MODEL") || "claude-sonnet-5-5",
          max_tokens: 2000,
          system: SYSTEM,
          tools: TOOLS,
          messages,
        }),
      });
      if (!res.ok) {
        console.error("report-assistant: anthropic", res.status, await res.text());
        return json({ error: `The assistant couldn't answer right now (${res.status}). Please try again.` }, 502);
      }
      const msg = await res.json();
      messages.push({ role: "assistant", content: msg.content });

      const toolUses = (msg.content ?? []).filter((c: any) => c.type === "tool_use");
      if (msg.stop_reason !== "tool_use" || toolUses.length === 0) {
        const answer = (msg.content ?? [])
          .filter((c: any) => c.type === "text")
          .map((c: any) => c.text)
          .join("\n")
          .trim();
        return json({ answer: answer || "I couldn't find an answer to that." });
      }

      const results = [];
      for (const t of toolUses) {
        let sql = "";
        if (t.name === "run_sql") sql = String(t.input?.sql ?? "");
        else if (t.name === "list_columns") {
          const table = String(t.input?.table ?? "").replace(/[^a-z0-9_]/gi, "");
          sql = `select column_name, data_type from information_schema.columns where table_schema = 'public' and table_name = '${table}' order by ordinal_position`;
        }
        const { data, error } = await db.rpc("director_report_query", { p_sql: sql });
        const content = error
          ? `Error: ${error.message}`
          : JSON.stringify(data).slice(0, 60000);
        results.push({ type: "tool_result", tool_use_id: t.id, content, is_error: Boolean(error) });
      }
      messages.push({ role: "user", content: results });
    }
    return json({ answer: "That question needed more steps than I can take in one go. Try asking it more narrowly." });
  } catch (e) {
    console.error("report-assistant", e);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
});
