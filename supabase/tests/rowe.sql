-- Checks the rowe schema's row-level security and functions against a plain
-- Postgres with pgvector. Run with scripts/test-supabase-sql.sh. Never run on a
-- real project.
\set ON_ERROR_STOP 1

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000000a', 'ada@example.com'),
  ('00000000-0000-0000-0000-00000000000b', 'ben@example.com');

-- A public Yellow Pages project written by the service role.
set role service_role;
insert into rowe.rag_projects (id, owner_id, name, source_type, source_ref, status)
values ('10000000-0000-0000-0000-000000000001', null, 'Yellow Pages', 'yellow_pages', 'yellow-pages:public', 'ready');
insert into rowe.rag_documents (id, project_id, path, content_hash, byte_size)
values ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'entries/bakery.md', 'h', 10);
insert into rowe.rag_chunks (document_id, project_id, chunk_index, start_line, end_line, content)
values ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 0, 1, 1, 'Kingston bakery open late');
reset role;

create function pg_temp.as_user(p_id text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', p_id, false);
$$;

-- Ada signs in.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
set role authenticated;

do $$ begin
  assert (rowe.start_session('mac')).session_count = 1, 'first session';
  assert (rowe.start_session(null)).session_count = 2, 'second session';
  assert rowe.sync_tokens_saved(50) = 50, 'tokens saved';
  assert rowe.sync_tokens_saved(10) = 50, 'tokens saved never go down';
  perform rowe.track_presence('ada-gh', true, null);
  assert (select github_login from rowe.accounts) = 'ada-gh', 'presence saved';
  assert (select users from rowe.presence_stats()) = 1, 'presence stats';
end $$;

-- Plans: only the server's Free plan, and usage only goes up.
do $$
declare v rowe.user_plans;
begin
  assert rowe.record_usage('app', 1, 10, 10, 1) is null, 'no usage without a plan';
  begin
    perform rowe.select_plan('pro');
    raise exception 'pro should be refused';
  exception when sqlstate 'PT400' then null;
  end;
  v := rowe.select_plan('free');
  assert v.openrouter_budget_usd = 9, 'budget comes from the server';
  v := rowe.record_usage('app', 0.5, 100, 20, 1);
  v := rowe.record_usage('app', -5, -1, -1, -1);
  assert v.openrouter_spend_usd = 0.5 and v.ask_count = 1, 'negative usage ignored';
  assert (select count(*) from rowe.usage_logs) = 1, 'one usage log';
end $$;

-- Direct writes to plans and accounts are refused.
do $$ begin
  begin
    update rowe.user_plans set openrouter_budget_usd = 1000;
    raise exception 'plan update should be refused';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into rowe.usage_logs (user_id, period_key) values (auth.uid(), 'x');
    raise exception 'usage insert should be refused';
  exception when insufficient_privilege then null;
  end;
end $$;

-- Profiles.
insert into rowe.user_profiles (username, roles) values ('ada', '{Developer}');

-- Ada's library.
insert into rowe.rag_projects (id, name, source_type, source_ref, status)
values ('10000000-0000-0000-0000-00000000000a', 'moppoo', 'local', '/code/moppoo', 'ready');
insert into rowe.rag_documents (id, project_id, path, content_hash, byte_size)
values ('20000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000a', 'src/auth/session.ts', 'h', 10);
insert into rowe.rag_chunks (id, document_id, project_id, chunk_index, start_line, end_line, symbol, content)
values
  ('30000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000a', 0, 1, 20, 'refreshSession', 'export function refreshSession() { return supabase.auth.refresh() }'),
  ('30000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000a', 1, 21, 40, null, 'export function signOut() {}');

do $$
declare v_vec text := '[' || array_to_string(array_fill(0.1::float, array[1536]), ',') || ']';
begin
  assert (select count(*) from rowe.rag_projects) = 2, 'own and public projects visible';
  assert rowe.set_chunk_embeddings(
    array['30000000-0000-0000-0000-000000000001'::uuid], array[v_vec]) = 1, 'embedding set';
  assert (select count(*) from rowe.search_keyword('refreshsession', array['10000000-0000-0000-0000-00000000000a'::uuid, '10000000-0000-0000-0000-000000000001'::uuid], 10, array['%session%'], '{}', '{}')) >= 1, 'keyword search';
  assert (select count(*) from rowe.search_keyword('bakery', array['10000000-0000-0000-0000-000000000001'::uuid], 10, array['%bakery%'], '{}', '{}')) = 1, 'public search';
  assert (select count(*) from rowe.search_vector(v_vec, array['10000000-0000-0000-0000-00000000000a'::uuid], 5)) = 1, 'vector search';
  assert (select count(*) from rowe.search_paths(array['10000000-0000-0000-0000-00000000000a'::uuid], array['%auth/session.ts%'], array['%session.ts%'], 10, 1, 5)) = 1, 'path search with lines';
  assert (select count(*) from rowe.chunk_neighbors(array['10000000-0000-0000-0000-00000000000a'::uuid], array['20000000-0000-0000-0000-00000000000a'::uuid], array[0], array[1])) = 2, 'neighbors';
  assert (select count(*) from rowe.project_files(array['10000000-0000-0000-0000-00000000000a'::uuid])) = 1, 'project files';
  assert (select chunks from rowe.document_chunk_counts('10000000-0000-0000-0000-00000000000a')) = 2, 'chunk counts';
end $$;

-- Ada cannot change the public project or add her own Yellow Pages.
do $$
declare n integer;
begin
  update rowe.rag_projects set name = 'mine' where id = '10000000-0000-0000-0000-000000000001';
  get diagnostics n = row_count;
  assert n = 0, 'public project is read-only';
  delete from rowe.rag_chunks where project_id = '10000000-0000-0000-0000-000000000001';
  get diagnostics n = row_count;
  assert n = 0, 'public chunks are read-only';
  begin
    insert into rowe.rag_projects (name, source_type, source_ref) values ('x', 'yellow_pages', 'x');
    raise exception 'yellow pages insert should be refused';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into rowe.rag_chunks (document_id, project_id, chunk_index, content)
    values ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 5, 'spam');
    raise exception 'public chunk insert should be refused';
  exception when insufficient_privilege then null;
  end;
end $$;

-- Ben sees none of Ada's data, only the public project.
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
set role authenticated;

do $$
declare n integer;
begin
  assert (select count(*) from rowe.rag_projects) = 1, 'only public project visible to Ben';
  assert (select count(*) from rowe.rag_chunks where project_id = '10000000-0000-0000-0000-00000000000a') = 0, 'Ada chunks hidden';
  assert (select count(*) from rowe.search_keyword('refreshsession', array['10000000-0000-0000-0000-00000000000a'::uuid], 10, array['%session%'], '{}', '{}')) = 0, 'search respects RLS';
  assert (select count(*) from rowe.user_profiles) = 0, 'Ada profile hidden';
  assert (select count(*) from rowe.user_plans) = 0, 'Ada plan hidden';
  assert (select count(*) from rowe.accounts) = 0, 'Ada account hidden';
  update rowe.rag_projects set selected = false where id = '10000000-0000-0000-0000-00000000000a';
  get diagnostics n = row_count;
  assert n = 0, 'Ben cannot change Ada project';
  assert rowe.set_chunk_embeddings(array['30000000-0000-0000-0000-000000000001'::uuid],
    array['[' || array_to_string(array_fill(0.2::float, array[1536]), ',') || ']']) = 0, 'Ben cannot set Ada embeddings';
  assert (select users from rowe.presence_stats()) = 1, 'stats are aggregate only';
end $$;

-- Signed out: nothing.
reset role;
select pg_temp.as_user('');
set role anon;
do $$ begin
  begin
    perform count(*) from rowe.rag_projects;
    raise exception 'anon should not read rowe';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

select 'rowe schema checks passed' as result;
