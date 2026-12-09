-- The desktop client explicitly targets schema('rowe'). Creating its tables is
-- insufficient unless PostgREST exposes the schema too. Preserve other exposed
-- schemas and the authenticated-only grants/RLS from the original migration.
-- Self-hosted Postgres does not have a PostgREST authenticator role, so skip it.
do $$
declare
  exposed text;
begin
  if exists (select 1 from pg_roles where rolname = 'authenticator') then
    select split_part(setting, '=', 2) into exposed
      from pg_roles r cross join lateral unnest(r.rolconfig) setting
     where r.rolname = 'authenticator' and setting like 'pgrst.db_schemas=%';
    exposed := coalesce(nullif(exposed, ''), 'public, graphql_public');
    if exposed !~ '(^|,)\s*rowe\s*(,|$)' then
      execute format('alter role authenticator set pgrst.db_schemas to %L', exposed || ', rowe');
    end if;
    notify pgrst, 'reload config';
    notify pgrst, 'reload schema';
  end if;
end $$;
