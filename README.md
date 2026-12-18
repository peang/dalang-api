# dalang-api

API **Dalang**: org chart agent (role, SOP, model, provider, maks run paralel, budget) dan antrian tugas yang
dijalanin runner lewat adapter runtime (Hermes dulu, nanti OpenClaw/Codex/Claude Code).

```
dalang-web / dalang-apk / ...  ->  dalang-api (Cloudflare)  <-  runner di Mac mini  ->  hermes chat --oneshot
                                    org chart + antrian          narik tugas (keluar aja, tanpa tunnel)
```

Stack standar: **Hono + TypeScript + Zod**, jalan di Cloudflare Workers + D1, dan kode yang sama jalan di Node + SQLite.

## Layer

| Folder | Isi | Boleh import |
|---|---|---|
| `src/core/` | Data agent, aturan, port (interface) | Zod aja |
| `src/http/` | App Hono, routes, auth, format error | `core`, Hono, Zod |
| `src/adapters/sql/` | Repository SQL yang dipakai D1 dan node:sqlite | `core` |
| `src/adapters/cloudflare/`, `node/`, `memory/` | Implementasi port per platform | `core` + SDK platform |
| `src/adapters/hermes/` | `AgentRuntime` buat Hermes (jalan di mesin runner) | `core` + Node |
| `src/runner/` | Loop runner: klaim tugas, jalanin, lapor | `core` aja, ngomong ke API lewat HTTP |
| `src/entry/` | Rakit: `cloudflare.ts`, `node.ts` (API), `runner.ts` (runner) | Semua |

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
| DELETE | `/v1/agents/:id` | Hapus (ditolak kalau udah punya run; pause aja) |
| POST | `/v1/runs` | Antriin tugas: `{ agentId, prompt, timeoutMinutes? }` |
| GET | `/v1/runs?status=&agentId=&limit=` | List run, terbaru dulu |
| GET | `/v1/runs/:id` | Satu run (hasil, token, biaya) |
| POST | `/v1/runs/:id/cancel` | Batalin run yang masih antre |

Runner pakai token terpisah, `Authorization: Bearer $DALANG_RUNNER_TOKEN` + header `x-runner-id`:
`POST /v1/runner/heartbeat` (tiap poll), `POST /v1/runner/claim` (204 kalau gak ada tugas), dan
`POST /v1/runner/runs/:id/complete`. Admin bisa lihat `GET /v1/runners`: runner mana yang online (heartbeat < 1 menit),
berapa tugas yang lagi jalan, dan kapan terakhir ngabarin.
Kalau `DALANG_RUNNER_TOKEN` belum diisi, route runner jawab 503.

Aturan antrian: tugas paling lama duluan, agent `paused` dilewatin, dan satu agent gak pernah jalan lebih dari
`maxParallel` sekaligus. Role, SOP, dan model diambil dari org chart pas tugas diklaim, jadi perubahan langsung
kepake di tugas berikutnya tanpa restart Hermes. Run yang runner-nya diam lewat timeout + 5 menit ditandai gagal.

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
# D1 `dalang` udah dibuat, id-nya ada di wrangler.jsonc
npx wrangler d1 migrations apply dalang --remote
npx wrangler secret put DALANG_API_TOKEN
npm run deploy
```

## Runner di Mac mini

```bash
npx wrangler secret put DALANG_RUNNER_TOKEN       # token acak, beda dari DALANG_API_TOKEN
# di Mac mini, checkout di disk internal (bukan /Volumes/Hermes), Node >= 22.18
DALANG_URL=https://dalang-api.peang-cookie.workers.dev DALANG_RUNNER_TOKEN=... HERMES_BIN=$(which hermes) npm run runner
```

Buat jalan terus pakai launchd: `deploy/com.arshakastudio.dalang-runner.plist`.
Tiap tugas = `hermes -p <profile> chat -q <prompt> --oneshot -Q --format stream-json --model <model> --provider <provider>`
dengan role/SOP di env `HERMES_EPHEMERAL_SYSTEM_PROMPT`.

Pindah ke Node: jalanin `src/entry/node.ts`, migrasi yang sama (`migrations/*.sql`) otomatis dipasang pas start.
