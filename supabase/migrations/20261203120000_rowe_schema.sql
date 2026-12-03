-- Rowe on the shared Supabase project.
--
-- Rowe and Moppoo are separate codebases that share one Supabase project: one
-- sign-in (auth.users) and one Postgres database. Moppoo owns the public and
-- private schemas. Rowe owns the rowe schema below and never reads Moppoo's
-- tables; it reaches Moppoo's workflows through Moppoo's /api/mcp endpoint.
--
-- Every table has row-level security. The desktop app only ever connects with
-- the signed-in person's access token, so it can read and change only that
-- person's rows, plus the public Yellow Pages (owner_id is null), which only
-- the service role can write.

create extension if not exists vector with schema extensions;

create schema if not exists rowe;
grant usage on schema rowe to authenticated, service_role;
revoke all on schema rowe from anon;

-- ---------------------------------------------------------------------------
-- People
-- ---------------------------------------------------------------------------

-- Rowe-specific account state. Name, email and avatar live in auth.users (and
-- Moppoo's public.profiles); this table only holds what Rowe tracks.
create table rowe.accounts (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  first_seen_at timestamptz not null default now(),
  last_active_at timestamptz not null default now(),
  session_count integer not null default 0,
  github_login text check (length(github_login) <= 100),
  cursor_connected boolean not null default false,
  platform text check (length(platform) <= 40),
  tokens_saved bigint not null default 0 check (tokens_saved >= 0),
  updated_at timestamptz not null default now()
);

create index accounts_last_active_idx on rowe.accounts (last_active_at desc);

create table rowe.user_profiles (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  username text not null check (length(btrim(username)) between 1 and 60),
  roles text[] not null default '{}' check (cardinality(roles) <= 2),
  company text check (length(company) <= 120),
  industry text check (length(industry) <= 120),
  experience text check (length(experience) <= 500),
  goals text check (length(goals) <= 500),
  preferred_style text check (length(preferred_style) <= 300),
  timezone text check (length(timezone) <= 80),
  updated_at timestamptz not null default now()
);

-- Plans and usage are written only by the functions below, so a client cannot
-- pick its own budget or erase its own spend.
create table rowe.user_plans (
  user_id uuid primary key references auth.users (id) on delete cascade,
  plan_id text not null check (plan_id in ('free', 'pro')),
  plan_name text not null,
  price_usd numeric not null default 0,
  openrouter_budget_usd numeric not null default 9,
  status text not null default 'active' check (status in ('active')),
  selected_at timestamptz,
  period_key text not null,
  openrouter_spend_usd numeric not null default 0,
  prompt_tokens bigint not null default 0,
  completion_tokens bigint not null default 0,
  ask_count integer not null default 0,
  updated_at timestamptz not null default now()
);

create table rowe.usage_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  at timestamptz not null default now(),
  source text not null default 'app',
  period_key text not null,
  openrouter_spend_usd numeric not null default 0,
  prompt_tokens integer not null default 0,
  completion_tokens integer not null default 0,
  ask_count integer not null default 0,
  total_openrouter_spend_usd numeric not null default 0,
  total_prompt_tokens bigint not null default 0,
  total_completion_tokens bigint not null default 0,
  total_ask_count integer not null default 0
);

create index usage_logs_user_at_idx on rowe.usage_logs (user_id, at desc);

create table rowe.user_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (length(name) between 1 and 80),
  payload jsonb not null default '{}' check (pg_column_size(payload) <= 4096),
  at timestamptz not null default now()
);

create index user_events_user_at_idx on rowe.user_events (user_id, at desc);

-- ---------------------------------------------------------------------------
-- Project library (RAG)
-- ---------------------------------------------------------------------------

-- owner_id is null for public sources (the Yellow Pages).
create table rowe.rag_projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid default auth.uid() references auth.users (id) on delete cascade,
  name text not null,
  source_type text not null check (source_type in ('github', 'local', 'yellow_pages')),
  source_ref text not null,
  branch text,
  commit_sha text,
  selected boolean not null default true,
  status text not null default 'pending'
    check (status in ('pending', 'indexing', 'ready', 'failed')),
  files integer not null default 0,
  chunks integer not null default 0,
  error text,
  metadata jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique nulls not distinct (owner_id, source_ref)
);

create index rag_projects_owner_idx on rowe.rag_projects (owner_id);

create table rowe.rag_documents (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references rowe.rag_projects (id) on delete cascade,
  path text not null,
  language text,
  content_hash text not null,
  byte_size integer not null,
  updated_at timestamptz,
  unique (project_id, path)
);

create table rowe.rag_chunks (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references rowe.rag_documents (id) on delete cascade,
  project_id uuid not null references rowe.rag_projects (id) on delete cascade,
  chunk_index integer not null,
  start_line integer,
  end_line integer,
  symbol text,
  content text not null,
  content_tsv tsvector generated always as (to_tsvector('simple', content)) stored,
  embedding extensions.vector(1536),
  unique (document_id, chunk_index)
);

create index rag_chunks_project_idx on rowe.rag_chunks (project_id);
create index rag_chunks_tsv_idx on rowe.rag_chunks using gin (content_tsv);
create index rag_chunks_embedding_idx on rowe.rag_chunks
  using hnsw (embedding extensions.vector_cosine_ops);

create table rowe.rag_index_runs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references rowe.rag_projects (id) on delete cascade,
  embedding_model text not null default 'none',
  files_seen integer not null default 0,
  chunks_written integer not null default 0,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  error text
);

create index rag_index_runs_project_idx on rowe.rag_index_runs (project_id);

-- ---------------------------------------------------------------------------
-- Public Yellow Pages (written by the service role only)
-- ---------------------------------------------------------------------------

create table rowe.yellow_pages_directories (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid references auth.users (id) on delete cascade,
  name text not null,
  status text not null default 'pending'
    check (status in ('pending', 'indexing', 'ready', 'failed')),
  entry_count integer not null default 0,
  rag_project_id uuid references rowe.rag_projects (id) on delete set null,
  metadata jsonb not null default '{}',
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique nulls not distinct (owner_id, name)
);

create table rowe.yellow_pages_entries (
  id uuid primary key default gen_random_uuid(),
  directory_id uuid not null references rowe.yellow_pages_directories (id) on delete cascade,
  title text not null,
  category text,
  phone text,
  email text,
  website text,
  address text,
  city text,
  region text,
  country text,
  tags text[] not null default '{}',
  body text,
  metadata jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index yellow_pages_entries_directory_idx on rowe.yellow_pages_entries (directory_id);
create index yellow_pages_entries_category_idx on rowe.yellow_pages_entries (category);

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

-- Security definer so the chunk and document policies don't re-run the
-- rag_projects policy for every row.
create function rowe.can_read_project(p_project_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from rowe.rag_projects p
     where p.id = p_project_id
       and (p.owner_id is null or p.owner_id = (select auth.uid()))
  )
$$;

create function rowe.owns_project(p_project_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from rowe.rag_projects p
     where p.id = p_project_id and p.owner_id = (select auth.uid())
  )
$$;

revoke execute on function rowe.can_read_project(uuid) from public, anon;
revoke execute on function rowe.owns_project(uuid) from public, anon;
grant execute on function rowe.can_read_project(uuid) to authenticated;
grant execute on function rowe.owns_project(uuid) to authenticated;

alter table rowe.accounts enable row level security;
alter table rowe.user_profiles enable row level security;
alter table rowe.user_plans enable row level security;
alter table rowe.usage_logs enable row level security;
alter table rowe.user_events enable row level security;
alter table rowe.rag_projects enable row level security;
alter table rowe.rag_documents enable row level security;
alter table rowe.rag_chunks enable row level security;
alter table rowe.rag_index_runs enable row level security;
alter table rowe.yellow_pages_directories enable row level security;
alter table rowe.yellow_pages_entries enable row level security;

create policy "own account" on rowe.accounts
  for select to authenticated using (user_id = (select auth.uid()));

create policy "own profile" on rowe.user_profiles
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "own plan" on rowe.user_plans
  for select to authenticated using (user_id = (select auth.uid()));

create policy "own usage" on rowe.usage_logs
  for select to authenticated using (user_id = (select auth.uid()));

create policy "own events" on rowe.user_events
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "read own and public projects" on rowe.rag_projects
  for select to authenticated
  using (owner_id is null or owner_id = (select auth.uid()));
create policy "add own projects" on rowe.rag_projects
  for insert to authenticated
  with check (owner_id = (select auth.uid()) and source_type <> 'yellow_pages');
create policy "change own projects" on rowe.rag_projects
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()) and source_type <> 'yellow_pages');
create policy "remove own projects" on rowe.rag_projects
  for delete to authenticated using (owner_id = (select auth.uid()));

create policy "read documents" on rowe.rag_documents
  for select to authenticated using (rowe.can_read_project(project_id));
create policy "write own documents" on rowe.rag_documents
  for all to authenticated
  using (rowe.owns_project(project_id))
  with check (rowe.owns_project(project_id));

create policy "read chunks" on rowe.rag_chunks
  for select to authenticated using (rowe.can_read_project(project_id));
create policy "write own chunks" on rowe.rag_chunks
  for all to authenticated
  using (rowe.owns_project(project_id))
  with check (rowe.owns_project(project_id));

create policy "own index runs" on rowe.rag_index_runs
  for all to authenticated
  using (rowe.owns_project(project_id))
  with check (rowe.owns_project(project_id));

create policy "read public directories" on rowe.yellow_pages_directories
  for select to authenticated
  using (owner_id is null or owner_id = (select auth.uid()));

create policy "read public entries" on rowe.yellow_pages_entries
  for select to authenticated
  using (exists (
    select 1 from rowe.yellow_pages_directories d
     where d.id = directory_id
       and (d.owner_id is null or d.owner_id = (select auth.uid()))
  ));

-- Table privileges. RLS narrows these to the person's own rows.
grant select on all tables in schema rowe to authenticated;
grant insert, update, delete on rowe.user_profiles, rowe.user_events,
  rowe.rag_projects, rowe.rag_documents, rowe.rag_chunks, rowe.rag_index_runs
  to authenticated;
grant all on all tables in schema rowe to service_role;
revoke all on all tables in schema rowe from anon;

-- ---------------------------------------------------------------------------
-- Account functions
-- ---------------------------------------------------------------------------

create function rowe.require_user() returns uuid
language plpgsql stable set search_path = '' as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'Sign in to continue.' using errcode = 'PT401';
  end if;
  return v_user;
end $$;

-- Called once per sign-in. Creates the account on first use.
create function rowe.start_session(p_platform text default null) returns rowe.accounts
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := rowe.require_user();
  v_row rowe.accounts;
begin
  insert into rowe.accounts as a (user_id, session_count, platform)
  values (v_user, 1, left(p_platform, 40))
  on conflict (user_id) do update set
    session_count = a.session_count + 1,
    platform = coalesce(left(excluded.platform, 40), a.platform),
    last_active_at = now(),
    updated_at = now()
  returning * into v_row;
  return v_row;
end $$;

create function rowe.track_presence(
  p_github text default null,
  p_cursor boolean default null,
  p_platform text default null
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := rowe.require_user();
begin
  insert into rowe.accounts as a (user_id) values (v_user)
  on conflict (user_id) do update set
    last_active_at = now(),
    updated_at = now(),
    github_login = coalesce(left(p_github, 100), a.github_login),
    cursor_connected = coalesce(p_cursor, a.cursor_connected),
    platform = coalesce(left(p_platform, 40), a.platform);
end $$;

create function rowe.sync_tokens_saved(p_tokens bigint) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := rowe.require_user();
  v_total bigint;
begin
  insert into rowe.accounts as a (user_id, tokens_saved)
  values (v_user, greatest(0, coalesce(p_tokens, 0)))
  on conflict (user_id) do update set
    tokens_saved = greatest(a.tokens_saved, excluded.tokens_saved),
    updated_at = now()
  returning tokens_saved into v_total;
  return v_total;
end $$;

-- Aggregate counts only; no one can list other people's accounts.
create function rowe.presence_stats()
returns table (active_last_5m integer, active_last_24h integer, users integer)
language sql stable security definer set search_path = '' as $$
  select
    count(*) filter (where last_active_at >= now() - interval '5 minutes')::integer,
    count(*) filter (where last_active_at >= now() - interval '24 hours')::integer,
    count(*)::integer
  from rowe.accounts
$$;

create function rowe.current_period() returns text
language sql stable set search_path = '' as $$
  select to_char(now() at time zone 'utc', 'YYYY-MM')
$$;

-- The server decides what each plan costs and includes.
create function rowe.select_plan(p_plan_id text) returns rowe.user_plans
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := rowe.require_user();
  v_period text := rowe.current_period();
  v_row rowe.user_plans;
begin
  -- Pro is not for sale yet, so only Free can be chosen.
  if p_plan_id is distinct from 'free' then
    raise exception 'That plan is not available yet.' using errcode = 'PT400';
  end if;
  insert into rowe.user_plans as p (
    user_id, plan_id, plan_name, price_usd, openrouter_budget_usd, status, selected_at, period_key
  ) values (v_user, 'free', 'Free', 0, 9, 'active', now(), v_period)
  on conflict (user_id) do update set
    plan_id = excluded.plan_id,
    plan_name = excluded.plan_name,
    price_usd = excluded.price_usd,
    openrouter_budget_usd = excluded.openrouter_budget_usd,
    status = 'active',
    selected_at = now(),
    period_key = v_period,
    openrouter_spend_usd = case when p.period_key = v_period then p.openrouter_spend_usd else 0 end,
    prompt_tokens = case when p.period_key = v_period then p.prompt_tokens else 0 end,
    completion_tokens = case when p.period_key = v_period then p.completion_tokens else 0 end,
    ask_count = case when p.period_key = v_period then p.ask_count else 0 end,
    updated_at = now()
  returning * into v_row;
  return v_row;
end $$;

-- Adds one ask's usage to this month's totals and logs it. Totals only go up.
create function rowe.record_usage(
  p_source text default 'app',
  p_spend_usd numeric default 0,
  p_prompt_tokens integer default 0,
  p_completion_tokens integer default 0,
  p_ask_count integer default 0
) returns rowe.user_plans
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := rowe.require_user();
  v_period text := rowe.current_period();
  v_spend numeric := least(greatest(coalesce(p_spend_usd, 0), 0), 100);
  v_prompt integer := least(greatest(coalesce(p_prompt_tokens, 0), 0), 10000000);
  v_completion integer := least(greatest(coalesce(p_completion_tokens, 0), 0), 10000000);
  v_asks integer := least(greatest(coalesce(p_ask_count, 0), 0), 100);
  v_row rowe.user_plans;
begin
  update rowe.user_plans p set
    openrouter_spend_usd = case when p.period_key = v_period then p.openrouter_spend_usd else 0 end + v_spend,
    prompt_tokens = case when p.period_key = v_period then p.prompt_tokens else 0 end + v_prompt,
    completion_tokens = case when p.period_key = v_period then p.completion_tokens else 0 end + v_completion,
    ask_count = case when p.period_key = v_period then p.ask_count else 0 end + v_asks,
    period_key = v_period,
    updated_at = now()
  where p.user_id = v_user
  returning * into v_row;

  if v_row.user_id is null then
    return null;
  end if;

  if v_spend > 0 or v_prompt > 0 or v_completion > 0 or v_asks > 0 then
    insert into rowe.usage_logs (
      user_id, source, period_key, openrouter_spend_usd, prompt_tokens, completion_tokens, ask_count,
      total_openrouter_spend_usd, total_prompt_tokens, total_completion_tokens, total_ask_count
    ) values (
      v_user, left(coalesce(p_source, 'app'), 40), v_period, v_spend, v_prompt, v_completion, v_asks,
      v_row.openrouter_spend_usd, v_row.prompt_tokens, v_row.completion_tokens, v_row.ask_count
    );
  end if;
  return v_row;
end $$;

-- ---------------------------------------------------------------------------
-- Library and search functions. These run as the caller, so RLS applies.
-- ---------------------------------------------------------------------------

create function rowe.document_chunk_counts(p_project_id uuid)
returns table (document_id uuid, chunks integer)
language sql stable set search_path = '' as $$
  select c.document_id, count(*)::integer
    from rowe.rag_chunks c
   where c.project_id = p_project_id
   group by c.document_id
$$;

create function rowe.set_chunk_embeddings(p_ids uuid[], p_embeddings text[]) returns integer
language plpgsql set search_path = '' as $$
declare
  v_count integer;
begin
  if cardinality(p_ids) is distinct from cardinality(p_embeddings) then
    raise exception 'Each chunk needs one embedding.' using errcode = 'PT400';
  end if;
  update rowe.rag_chunks c
     set embedding = e.embedding::extensions.vector
    from unnest(p_ids, p_embeddings) as e (id, embedding)
   where c.id = e.id;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

create function rowe.project_files(p_project_ids uuid[])
returns table (project_id uuid, project_name text, source_type text, files integer, path text)
language sql stable set search_path = '' as $$
  select p.id, p.name, p.source_type, p.files, d.path
    from rowe.rag_projects p
    left join rowe.rag_documents d on d.project_id = p.id
   where p.selected and p.id = any (p_project_ids)
   order by p.name, d.path
$$;

create function rowe.project_manifests(p_project_ids uuid[])
returns table (project_name text, path text, content text)
language sql stable set search_path = '' as $$
  select p.name, d.path, c.content
    from rowe.rag_chunks c
    join rowe.rag_documents d on d.id = c.document_id
    join rowe.rag_projects p on p.id = c.project_id
   where p.selected and c.project_id = any (p_project_ids)
     and c.chunk_index = 0
     and d.path ~* '(^|/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|requirements\.txt|pyproject\.toml|Cargo\.toml|go\.mod|composer\.json|Gemfile|Podfile|pubspec\.yaml)$'
   order by p.name, d.path
   limit 24
$$;

-- All search functions return the same row shape.
create type rowe.search_hit as (
  id uuid,
  document_id uuid,
  chunk_index integer,
  project_id uuid,
  project_name text,
  path text,
  language text,
  symbol text,
  start_line integer,
  end_line integer,
  content text,
  score double precision
);

create function rowe.search_keyword(
  p_tsquery text,
  p_project_ids uuid[],
  p_limit integer,
  p_like text[],
  p_path_like text[],
  p_symbols text[],
  p_line_start integer default null,
  p_line_end integer default null
) returns setof rowe.search_hit
language sql stable set search_path = '' as $$
  select c.id, c.document_id, c.chunk_index, c.project_id, p.name, d.path, d.language,
         c.symbol, c.start_line, c.end_line, c.content,
         (
           case when p_tsquery <> '' and c.content_tsv @@ to_tsquery('simple', p_tsquery)
                then ts_rank_cd(c.content_tsv, to_tsquery('simple', p_tsquery)) * 2 else 0 end
           + case when d.path ilike any (p_like) then 1.6 else 0 end
           + case when cardinality(p_path_like) > 0 and d.path ilike any (p_path_like) then 2.4 else 0 end
           + case when cardinality(p_symbols) > 0 and c.symbol ilike any (p_symbols) then 2.2 else 0 end
           + case when c.content ilike any (p_like) then 0.4 else 0 end
           + case when p_line_start is not null and c.start_line <= p_line_end and c.end_line >= p_line_start then 3 else 0 end
         )::double precision as score
    from rowe.rag_chunks c
    join rowe.rag_documents d on d.id = c.document_id
    join rowe.rag_projects p on p.id = c.project_id
   where p.selected and c.project_id = any (p_project_ids)
     and d.path !~* '(^|/)(package-lock\.json|.+\.lock)$'
     and (
       (p_tsquery <> '' and c.content_tsv @@ to_tsquery('simple', p_tsquery))
       or d.path ilike any (p_like)
       or (cardinality(p_path_like) > 0 and d.path ilike any (p_path_like))
       or (cardinality(p_symbols) > 0 and c.symbol ilike any (p_symbols))
       or c.content ilike any (p_like)
     )
   order by score desc, c.chunk_index, c.id
   limit least(greatest(p_limit, 1), 100)
$$;

create function rowe.search_vector(
  p_embedding text,
  p_project_ids uuid[],
  p_limit integer
) returns setof rowe.search_hit
language sql stable set search_path = '' as $$
  select c.id, c.document_id, c.chunk_index, c.project_id, p.name, d.path, d.language,
         c.symbol, c.start_line, c.end_line, c.content,
         (1 - (c.embedding operator(extensions.<=>) p_embedding::extensions.vector))::double precision
    from rowe.rag_chunks c
    join rowe.rag_documents d on d.id = c.document_id
    join rowe.rag_projects p on p.id = c.project_id
   where p.selected and c.project_id = any (p_project_ids)
     and c.embedding is not null
     and d.path !~* '(^|/)(package-lock\.json|.+\.lock)$'
   order by c.embedding operator(extensions.<=>) p_embedding::extensions.vector
   limit least(greatest(p_limit, 1), 100)
$$;

create function rowe.search_paths(
  p_project_ids uuid[],
  p_paths text[],
  p_names text[],
  p_limit integer,
  p_line_start integer default null,
  p_line_end integer default null
) returns setof rowe.search_hit
language sql stable set search_path = '' as $$
  select c.id, c.document_id, c.chunk_index, c.project_id, p.name, d.path, d.language,
         c.symbol, c.start_line, c.end_line, c.content,
         (case when p_line_start is not null and c.start_line <= p_line_end and c.end_line >= p_line_start
               then 4 else 1.8 end)::double precision as score
    from rowe.rag_chunks c
    join rowe.rag_documents d on d.id = c.document_id
    join rowe.rag_projects p on p.id = c.project_id
   where p.selected and c.project_id = any (p_project_ids)
     and (d.path ilike any (p_paths) or d.path ilike any (p_names))
     and (p_line_start is null or (c.start_line <= p_line_end and c.end_line >= p_line_start))
   order by score desc, c.chunk_index
   limit least(greatest(p_limit, 1), 100)
$$;

-- Chunks next to the given hits: chunk_index between p_from[i] and p_to[i] of p_document_ids[i].
create function rowe.chunk_neighbors(
  p_project_ids uuid[],
  p_document_ids uuid[],
  p_from integer[],
  p_to integer[]
) returns setof rowe.search_hit
language sql stable set search_path = '' as $$
  select c.id, c.document_id, c.chunk_index, c.project_id, p.name, d.path, d.language,
         c.symbol, c.start_line, c.end_line, c.content, 0.35::double precision
    from unnest(p_document_ids, p_from, p_to) as k (document_id, from_index, to_index)
    join rowe.rag_chunks c
      on c.document_id = k.document_id and c.chunk_index between k.from_index and k.to_index
    join rowe.rag_documents d on d.id = c.document_id
    join rowe.rag_projects p on p.id = c.project_id
   where p.selected and c.project_id = any (p_project_ids)
$$;

-- README and package.json openings, for "what is in this project" questions.
create function rowe.project_intros(p_project_ids uuid[])
returns setof rowe.search_hit
language sql stable set search_path = '' as $$
  select c.id, c.document_id, c.chunk_index, c.project_id, p.name, d.path, d.language,
         c.symbol, c.start_line, c.end_line, c.content, 1.2::double precision
    from rowe.rag_chunks c
    join rowe.rag_documents d on d.id = c.document_id
    join rowe.rag_projects p on p.id = c.project_id
   where p.selected and c.project_id = any (p_project_ids)
     and (d.path ~* '(^|/)readme(\.(md|txt|rst))?$' or d.path ~* '(^|/)package\.json$')
     and c.chunk_index = 0
   order by p.name, d.path
   limit 50
$$;

-- Function privileges: signed-in people only.
revoke execute on all functions in schema rowe from public, anon;
grant execute on all functions in schema rowe to authenticated, service_role;
