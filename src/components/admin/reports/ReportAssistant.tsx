import { useRef, useState, type ReactNode } from "react";
import { Send, Sparkles } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { edgeFunctionErrorMessage } from "@/lib/supabaseErrors";

type Turn = { role: "user" | "assistant"; text: string; error?: boolean };

const EXAMPLES = [
  "Which 09:30 reformer class fills best: Pilates Flow, LIIT or Strength & HIIT?",
  "Top 5 guides by average attendance this month",
  "How many new members joined in November, and how many have booked a class?",
];

/** **bold** inside a line. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") ? <strong key={i}>{part.slice(2, -2)}</strong> : part,
  );
}

/** Small markdown: paragraphs, bullet lists and tables. */
function Answer({ text }: { text: string }) {
  const lines = text.split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        const cells = lines[i].trim().slice(1, -1).split("|").map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
        i++;
      }
      const [head, ...body] = rows;
      out.push(
        <div key={`t${i}`} className="my-2 overflow-x-auto rounded-xl border border-border">
          <table className="w-full text-left text-sm">
            <thead className="bg-muted/40 text-xs text-muted-foreground">
              <tr>{head?.map((c, j) => <th key={j} className="px-3 py-1.5 font-semibold">{inline(c)}</th>)}</tr>
            </thead>
            <tbody>
              {body.map((r, k) => (
                <tr key={k} className="border-t border-border">
                  {r.map((c, j) => <td key={j} className="px-3 py-1.5 tabular-nums">{inline(c)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^\s*[-*] /.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*] /.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*] /, ""));
      out.push(
        <ul key={`u${i}`} className="my-1 list-disc space-y-0.5 pl-5">
          {items.map((it, k) => <li key={k}>{inline(it)}</li>)}
        </ul>,
      );
      continue;
    }
    if (line.trim()) out.push(<p key={`p${i}`} className="my-1">{inline(line.replace(/^#+\s*/, ""))}</p>);
    i++;
  }
  return <div className="text-sm leading-relaxed">{out}</div>;
}

/** Reports: quick-question assistant for directors. Answers from live data. */
export function ReportAssistant() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const ask = async (question: string) => {
    const text = question.trim();
    if (!text || busy) return;
    const history = turns.filter((t) => !t.error).map(({ role, text }) => ({ role, text }));
    setTurns((t) => [...t, { role: "user", text }]);
    setQ("");
    setBusy(true);
    const { data, error } = await supabase.functions.invoke("report-assistant", { body: { question: text, history } });
    const d = (data ?? {}) as { answer?: string };
    if (error || !d.answer) {
      const msg = await edgeFunctionErrorMessage(error, data, "Couldn't answer that. Please try again.");
      setTurns((t) => [...t, { role: "assistant", text: msg, error: true }]);
    } else {
      setTurns((t) => [...t, { role: "assistant", text: d.answer! }]);
    }
    setBusy(false);
    setTimeout(() => endRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 50);
  };

  return (
    <section className="rounded-2xl border border-[#c5d4b8]/80 bg-[#f4f7f0]/80 p-4 shadow-sm sm:p-5">
      <div className="mb-2 flex items-center gap-2">
        <Sparkles className="h-4 w-4 text-[#7d9268]" aria-hidden />
        <h3 className="font-display text-sm font-bold uppercase tracking-wide text-[#7d9268]">Ask your data</h3>
        <span className="text-xs text-muted-foreground">Directors only</span>
      </div>

      {turns.length === 0 ? (
        <div className="mb-3 flex flex-wrap gap-2">
          {EXAMPLES.map((e) => (
            <button
              key={e}
              type="button"
              onClick={() => void ask(e)}
              className="rounded-full border border-border bg-background px-3 py-1 text-left text-xs text-muted-foreground hover:text-foreground"
            >
              {e}
            </button>
          ))}
        </div>
      ) : (
        <div className="mb-3 max-h-[60vh] space-y-3 overflow-y-auto pr-1">
          {turns.map((t, i) =>
            t.role === "user" ? (
              <div key={i} className="ml-auto w-fit max-w-[85%] rounded-2xl bg-[#a3b693] px-3 py-2 text-sm text-white">
                {t.text}
              </div>
            ) : (
              <div
                key={i}
                className={`max-w-full rounded-2xl border bg-background px-3 py-2 ${t.error ? "border-destructive/40 text-destructive" : "border-border"}`}
              >
                {t.error ? <p className="text-sm">{t.text}</p> : <Answer text={t.text} />}
              </div>
            ),
          )}
          {busy && <p className="text-xs text-muted-foreground">Looking at the numbers…</p>}
          <div ref={endRef} />
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void ask(q);
        }}
        className="flex items-center gap-2"
      >
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Ask anything about classes, members, sales or guides…"
          className="min-w-0 flex-1 rounded-xl border border-border bg-background px-3 py-2 text-sm outline-none focus:border-[#a3b693]"
        />
        <button
          type="submit"
          disabled={busy || !q.trim()}
          className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[#a3b693] text-white disabled:opacity-50"
          aria-label="Ask"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>
      {turns.length > 0 && (
        <button type="button" onClick={() => setTurns([])} className="mt-2 text-xs text-muted-foreground underline">
          Start over
        </button>
      )}
    </section>
  );
}
