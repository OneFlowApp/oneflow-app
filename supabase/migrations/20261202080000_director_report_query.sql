-- Report assistant (directors only): runs one read-only SQL query and returns the rows as JSON.
--   * STABLE + EXECUTE: Postgres refuses any insert, update, delete or schema change inside it.
--   * Runs as the signed-in director (security invoker), so the normal access rules apply.
--   * One statement, max 500 rows, 10 second limit.
-- Used by the report-assistant Edge Function.

create or replace function public.director_report_query(p_sql text)
returns jsonb
language plpgsql
stable
security invoker
set search_path to 'public'
set statement_timeout to '10s'
as $$
declare
  v_sql text := btrim(coalesce(p_sql, ''));
  v_rows jsonb;
begin
  if not public.has_any_role(array['director']) then
    raise exception 'forbidden';
  end if;
  v_sql := regexp_replace(v_sql, ';\s*$', '');
  if v_sql !~* '^\s*(select|with)\s' then
    raise exception 'Only SELECT queries are allowed';
  end if;
  if position(';' in v_sql) > 0 then
    raise exception 'One query at a time';
  end if;
  execute format('select coalesce(jsonb_agg(q), ''[]''::jsonb) from (select * from (%s) s limit 500) q', v_sql)
    into v_rows;
  return v_rows;
end;
$$;

revoke all on function public.director_report_query(text) from public, anon;
grant execute on function public.director_report_query(text) to authenticated;
