# dalang-api

API **Dalang**: org chart agent (role, SOP, model, provider, maks run paralel, budget) yang nanti dipakai buat
nyuruh agent jalan lewat adapter runtime (Hermes dulu, nanti OpenClaw/Codex/Claude Code).

Stack standar: **Hono + TypeScript + Zod**, jalan di Cloudflare Workers + D1, dan kode yang sama jalan di Node + SQLite.

## Layer

| Folder | Isi | Boleh import |
|---|---|---|
| `src/core/` | Data agent, aturan, port (interface) | Zod aja |
| `src/http/` | App Hono, routes, auth, format error | `core`, Hono, Zod |
| `src/adapters/sql/` | Repository SQL yang dipakai D1 dan node:sqlite | `core` |
| `src/adapters/cloudflare/`, `node/`, `memory/` | Implementasi port per platform | `core` + SDK platform |
| `src/entry/` | Rakit adapter + app: `cloudflare.ts`, `node.ts` | Semua |

`npm run check:imports` gagal kalau `core/` atau `http/` nyentuh Cloudflare/Node/adapter.
Tes kontrak (`test/contract`) jalan ke 3 adapter: memory, node:sqlite, dan D1 lokal (Miniflare).

## API

Semua di bawah `/v1` pakai `Authorization: Bearer $DALANG_API_TOKEN`. `GET /health` publik.

| Method | Path | |
|---|---|---|
| GET | `/v1/agents` | List agent |
| GET | `/v1/agents/:id` | Satu agent |
| POST | `/v1/agents` | Tambah (`id, name, role, profile, provider, model` wajib) |
| PATCH | `/v1/agents/:id` | Ubah sebagian field |
| DELETE | `/v1/agents/:id` | Hapus |

Error selalu `{ "error": { "code", "message", "details?" } }`.

## Jalanin

```bash
npm install
npm run ci                 # typecheck, cek import, tes, smoke Node

# Node (Mac mini / VPS)
DALANG_API_TOKEN=... npm run dev:node        # http://127.0.0.1:8787, DB di data/dalang.sqlite

# Cloudflare lokal
cp .dev.vars.example .dev.vars
npm run db:migrate:local && npm run dev
```

## Deploy ke Cloudflare (sekali di awal)

```bash
npx wrangler d1 create dalang                # salin database_id ke wrangler.jsonc
npx wrangler d1 migrations apply dalang --remote
npx wrangler secret put DALANG_API_TOKEN
npm run deploy
```

Pindah ke Node: jalanin `src/entry/node.ts`, migrasi yang sama (`migrations/*.sql`) otomatis dipasang pas start.
