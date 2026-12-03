# Rowe

Rowe is a desktop AI assistant for developers, for Windows and macOS. It sits in your tray and answers with your screen, your code and your meetings in mind:

- **System AI** answers questions about your projects. Add GitHub repositories or local folders, and Rowe indexes them so answers cite real files and lines.
- **Agents** work through a goal step by step. They can read and edit files in folders you grant, and they ask before risky actions.
- **Jarvis** is a quick-ask overlay that reads the app you're in and drafts a reply you can insert.
- **Meeting Mode** transcribes calls live and answers questions while you talk, without taking focus from the call.
- **Cursor handoff** sends a curated brief to a Cursor agent when you want it to implement something.
- **Moppoo workflows**: Rowe can build, test and run [Moppoo](#moppoo) workflows for you, such as "summarize new Sentry issues into Slack every morning".

## How Rowe fits together

Rowe is open source. By default it runs on a hosted Supabase project that it shares with Moppoo, its workflow subsystem. You can also run it on your own database (see [Database](#database)).

```text
Rowe (this repo, Electron)          Moppoo (separate app, Next.js)
   │  Supabase Auth session              │
   ├── rowe schema (RLS) ───┐   ┌─── public / private schemas (RLS)
   │                        Supabase project
   └── POST /api/mcp with the person's token ──► Moppoo workflows
```

- **One sign-in.** Rowe and Moppoo use the same Supabase Auth accounts (email or GitHub).
- **One database, separate schemas.** Rowe's tables live in the `rowe` schema. Row-level security limits every row to its owner, and the public Yellow Pages directory is read-only.
- **No secrets in the app.** In Supabase mode Rowe only holds the Supabase URL, the publishable key and the person's own session. It has no database connection string and no service key.
- **Moppoo through its API.** Rowe never reads Moppoo's tables. It calls Moppoo's MCP endpoint as the signed-in person, so Moppoo's own roles and checks apply. Rowe asks before any Moppoo action that changes or runs something.

See [docs/supabase.md](docs/supabase.md) for the setup details.

## Getting started

You need Node.js 22.

```bash
npm install
cp .env.example .env    # then fill it in
npm run dev
```

In `.env`, pick a database and at least one AI provider. With nothing but an AI key, Rowe stores everything in a local SQLite file.

### Database

`ROWE_DATABASE` decides where Rowe keeps accounts and the RAG library (indexed projects, chunks and embeddings). Search, embeddings and project lists work the same on all three.

| `ROWE_DATABASE` | What you set                                                         | Accounts                             |
| --------------- | -------------------------------------------------------------------- | ------------------------------------ |
| `supabase`      | `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`                           | Supabase sign-in, shared with Moppoo |
| `postgres`      | `ROWE_DATABASE_URL` (Postgres 15+ with the `pgvector` extension)     | One local person, no sign-in         |
| `sqlite`        | Nothing. Optional `ROWE_SQLITE_PATH`. `sql` is accepted as an alias. | One local person, no sign-in         |

When `ROWE_DATABASE` is empty, Rowe uses Supabase if it is configured, then Postgres if `ROWE_DATABASE_URL` is set, and otherwise SQLite. On Postgres, Rowe creates the same `rowe` schema, functions and row-level security it uses on Supabase the first time it connects. Moppoo needs Supabase, because it knows people by their Supabase account.

### AI models

Add a key for any of these. Rowe uses each one you configure and falls back to the next if one fails. `AI_PROVIDER` picks which goes first.

| `AI_PROVIDER` | Key                                              | Model setting                         |
| ------------- | ------------------------------------------------ | ------------------------------------- |
| `claude`      | `ANTHROPIC_API_KEY`                              | `ANTHROPIC_MODEL` (`claude-opus-5-5`) |
| `openai`      | `OPENAI_API_KEY`                                 | `OPENAI_CHAT_MODEL`                   |
| `openrouter`  | `OPENROUTER_API_KEY`                             | `OPENROUTER_CHAT_MODEL`               |
| `omniroute`   | `RAG_OMNIROUTE_API_KEY`                          | `RAG_CHAT_MODEL`                      |
| `custom`      | `AI_BASE_URL` (and `AI_API_KEY` if it needs one) | `AI_MODEL`                            |

`custom` is any OpenAI-compatible server, such as Ollama, LM Studio, vLLM or Groq. Vector search needs an embeddings provider: OpenAI, OpenRouter, OmniRoute or a custom server with `AI_EMBEDDING_MODEL`. Claude has no embeddings API, so with only a Claude key Rowe uses keyword search. See `.env.example` for every setting.

Packaged builds read keys from `%APPDATA%\rowe\.env` on Windows and `~/Library/Application Support/rowe/.env` on macOS.

### Build

```bash
npm run build:win     # Windows
npm run build:mac     # macOS
npm run build:linux   # Linux
```

### Releases

Pushing a version tag builds the installers and publishes them as a GitHub Release:

```bash
git tag v1.2.0
git push origin v1.2.0
```

The [Release workflow](.github/workflows/release.yml) builds a Windows installer (`rowe-1.2.0-setup.exe`) and macOS disk images for Apple silicon and Intel (`rowe-1.2.0-arm64.dmg`, `rowe-1.2.0-x64.dmg`). The app version comes from the tag. To install the latest release:

```bash
# macOS
curl -fsSL https://raw.githubusercontent.com/KhriseanStewart/rowe/main/scripts/install.sh | bash
```

```powershell
# Windows
irm https://raw.githubusercontent.com/KhriseanStewart/rowe/main/scripts/install.ps1 | iex
```

Set `MAIN_VITE_SUPABASE_URL`, `MAIN_VITE_SUPABASE_PUBLISHABLE_KEY` and `MAIN_VITE_MOPPOO_URL` under Settings → Secrets and variables → Actions, so releases sign in to the hosted project. The builds are not code-signed yet: Windows SmartScreen may warn, and the macOS app is ad-hoc signed (the install script clears the download quarantine).

Release builds can bake in the public defaults with `MAIN_VITE_SUPABASE_URL`, `MAIN_VITE_SUPABASE_PUBLISHABLE_KEY` and `MAIN_VITE_MOPPOO_URL`.

### Checks

```bash
npm run typecheck
npx eslint .
npm test              # unit tests, including the SQLite library store
npm run test:sql      # database policies; needs a local Postgres with pgvector
TEST_DATABASE_URL=postgresql://postgres@localhost:5432/postgres \
  node --import tsx --test src/main/rag/store/store.test.ts   # library store on Postgres too
```

## Moppoo

Moppoo is a workflow automation app: triggers, AI steps, app tools, Slack messages and approvals. Inside Rowe, ask something like "make a Moppoo workflow that posts failed runs to #alerts". System AI uses Moppoo's tools to build the workflow and test it before anything is sent. Moppoo is a separate, private codebase; Rowe only talks to its public API.

## Contributors

- [Khrisean Stewart (@KhriseanStewart)](https://github.com/KhriseanStewart): creator and maintainer
- [@Quad3211](https://github.com/Quad3211): security hardening, Windows support, CI, and Meeting Mode

Contributions are welcome. Open an issue or a pull request against `main`. Commits on `main` must be signed.

## License

[MIT](LICENSE)
