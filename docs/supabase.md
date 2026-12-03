# Supabase setup

Rowe and Moppoo share one Supabase project: one set of accounts and one Postgres database. Moppoo owns the `public` and `private` schemas. Rowe owns the `rowe` schema in [`supabase/migrations`](../supabase/migrations).

## What lives where

| Data                         | Where                                                                | Who can write it                                |
| ---------------------------- | -------------------------------------------------------------------- | ----------------------------------------------- |
| Accounts, sign-in            | `auth.users` (Supabase Auth)                                         | Supabase Auth                                   |
| Rowe account state, profile  | `rowe.accounts`, `rowe.user_profiles`                                | The person (accounts only through functions)    |
| Plan and usage               | `rowe.user_plans`, `rowe.usage_logs`                                 | Only `rowe.select_plan` and `rowe.record_usage` |
| Project library (RAG)        | `rowe.rag_projects`, `rag_documents`, `rag_chunks`, `rag_index_runs` | The project's owner                             |
| Yellow Pages                 | Same tables with `owner_id` null, plus `rowe.yellow_pages_*`         | The service role (scripts) only                 |
| Workflows, runs, connections | Moppoo's schemas                                                     | Moppoo, through its own functions               |

Search runs in the database through `rowe.search_keyword`, `rowe.search_vector`, `rowe.search_paths`, `rowe.chunk_neighbors` and `rowe.project_intros`. These run as the caller, so row-level security applies.

## Setting up the hosted project

1. **Apply the migration.** The shared project's migration history lives with Moppoo, so apply Rowe's SQL from there: copy `supabase/migrations/20261203120000_rowe_schema.sql` into Moppoo's `supabase/migrations` and run `supabase db push`. Or run it once with `psql "$SUPABASE_DB_URL" -f supabase/migrations/20261203120000_rowe_schema.sql`.
2. **Expose the schema.** In the dashboard, open Project Settings > Data API > Exposed schemas and add `rowe`. If you use the CLI config, add `"rowe"` to `[api] schemas`.
3. **GitHub sign-in.** In Authentication > Sign In / Providers, turn on GitHub with your GitHub OAuth app's client ID and secret. The GitHub app's callback URL is `https://<project>.supabase.co/auth/v1/callback`.
4. **Redirect URL.** In Authentication > URL Configuration, add `http://127.0.0.1:8792/auth/callback` to the redirect URLs. Rowe listens there for the GitHub sign-in.
5. **Seed the Yellow Pages (optional).** From a trusted machine: `SUPABASE_DB_URL=... npm run yellow-pages:seed`, or `npm run yellow-pages:import -- data/yellow-pages-jamaica.csv`. These need the database connection string; never put it in Rowe's `.env`.
6. **Configure Rowe.** Set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` (or the `MAIN_VITE_` versions for release builds), and `MOPPOO_URL`.

## Local development

`supabase start` in this repo uses [`supabase/config.toml`](../supabase/config.toml), which exposes the `rowe` schema and allows the GitHub redirect. Use the printed API URL and publishable key in `.env`. To try Moppoo locally against the same stack, apply both repos' migrations to it.

`npm run test:sql` applies the migrations to a throwaway database and checks the policies and functions in [`supabase/tests/rowe.sql`](../supabase/tests/rowe.sql). It needs Postgres 15 or newer with pgvector; set `TEST_DATABASE_URL` to an admin connection.

## Moving from the local Postgres setup

Earlier versions of Rowe kept the project library in a local Postgres (`RAG_DATABASE_URL`) and used Firebase for sign-in. Firebase is gone. `RAG_DATABASE_URL` is no longer read; to keep using your own Postgres, set `ROWE_DATABASE=postgres` and `ROWE_DATABASE_URL`, and Rowe creates its new `rowe` schema there. Either way, re-add your projects so they're indexed again: the old tables are not migrated. Agents, chat history and settings stay on your computer as before.

## Self-hosted databases

`ROWE_DATABASE=postgres` or `ROWE_DATABASE=sqlite` keeps everything on infrastructure you run. There is one local person and no sign-in; Rowe makes an id for them once and keeps it in `local-user.json` in its data folder. The plan is "Self-hosted" with no usage cap, since you pay your AI provider directly. Moppoo and the public Yellow Pages are only available with Supabase.

- **Postgres** needs version 15 or later with `pgvector` installed. On first connect Rowe checks for an `auth` schema. If there is none, it adds a small stand-in (the `anon` and `authenticated` roles, `auth.users` and `auth.uid()`), then runs `supabase/migrations`. Each query runs as `authenticated` with the local person's id, so the same row-level security applies. The login needs rights to create schemas and roles the first time. Later migrations are not applied automatically yet; run them with `psql` when you upgrade.
- **SQLite** uses Electron's built-in `node:sqlite`. Keyword search uses FTS5, and vector search compares embeddings in memory, which suits a personal library of up to a few hundred thousand chunks.

The code is in `src/main/rag/store/`: one `RagStore` interface with a Supabase, a Postgres and a SQLite implementation, and one behaviour test (`store.test.ts`) that runs against SQLite and, when `TEST_DATABASE_URL` is set, Postgres.
