/**
 * Runs a Supabase query for a long list of ids in batches and joins the results.
 * One query with hundreds of ids makes the web address too long, and the server answers "Bad Request".
 */
export async function selectInChunks<T>(
  ids: string[],
  run: (chunk: string[]) => PromiseLike<{ data: T[] | null; error: unknown }>,
  size = 150,
): Promise<{ data: T[]; error: unknown }> {
  const unique = [...new Set(ids)];
  const out: T[] = [];
  for (let i = 0; i < unique.length; i += size) {
    const { data, error } = await run(unique.slice(i, i + size));
    if (error) return { data: out, error };
    out.push(...(data ?? []));
  }
  return { data: out, error: null };
}
