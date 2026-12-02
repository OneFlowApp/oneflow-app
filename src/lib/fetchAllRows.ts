/**
 * Reads every row of a Supabase query in pages of 1000 (one request returns at most 1000 rows, so
 * anything bigger was being cut off silently). `build` gets the row range for each page; give the
 * query a stable .order() so pages don't overlap.
 */
export async function fetchAllRows<T>(
  build: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>,
): Promise<{ data: T[]; error: unknown }> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) return { data: out, error };
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return { data: out, error: null };
}
