# dalang-api

API **Dalang**: org chart agent (role, SOP, model, provider, maks run paralel, budget) dan antrian tugas yang
dijalanin bridge lewat adapter runtime (Hermes dulu, nanti OpenClaw/Codex/Claude Code).

```
dalang-web / dalang-apk / ...  ->  dalang-api (Cloudflare)  <==ws==  dalang-bridge (Mac mini)  ->  hermes
                                    org chart, antrian, hub          konek keluar, tanpa tunnel
```

Stack standar: **Hono + TypeScript + Zod**, jalan di Cloudflare Workers + D1, dan kode yang sama jalan di Node + SQLite.

## Layer

| Folder | Isi | Boleh import |
|---|---|---|
| `src/core/` | Data agent, aturan, port (interface) | Zod aja |
| `src/http/` | App Hono, routes, auth, format error | `core`, Hono, Zod |
| `src/adapters/sql/` | Repository SQL yang dipakai D1 dan node:sqlite | `core` |
| `src/adapters/cloudflare/`, `node/`, `memory/` | Implementasi port per platform | `core` + SDK platform |
| `src/core/hub/` | Hub socket bridge: hello, status, dorong `work` | `core` |
| `src/adapters/cloudflare/hub-do.ts` | Hub di Durable Object (hibernation) | `core` + Cloudflare |
| `src/adapters/node/hub-ws.ts` | Hub di Node (`ws`) | `core` + Node |
| `src/entry/` | Rakit: `cloudflare.ts`, `node.ts` | Semua |

`npm run check:imports` gagal kalau `core/` atau `http/` nyentuh Cloudflare/Node/adapter.
Tes kontrak (`test/contract`) jalan ke memory, node:sqlite, dan D1 lokal. Hub dites di Node (`test/hub`) dan di
workerd lokal beneran: Worker + D1 + Durable Object + socket bertanda tangan (`test/worker`).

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
| POST | `/v1/runs/:id/stop` | Hentiin run: yang antre dibatalin, yang jalan diterusin ke bridge |
| GET | `/v1/runs/:id/events?after=` | Progres live (server-sent events), lihat di bawah |
| GET | `/v1/conversations?agentId=` | List obrolan, yang terakhir aktif dulu |
| POST | `/v1/conversations` | Obrolan baru: `{ agentId, title? }` |
| GET | `/v1/conversations/:id` | Obrolan + pesan-pesannya (tiap pesan = satu run: `prompt` dan `output`) |
| POST | `/v1/conversations/:id/messages` | Kirim pesan: `{ text }`, balikin run-nya. Satu pesan sekali jalan (409 kalau masih proses) |

Bridge (Mac mini) gak pakai token: dia tanda tangan pakai Ed25519, lihat [docs/bridge-protocol.md](docs/bridge-protocol.md).
Admin bisa lihat `GET /v1/bridges`: bridge mana yang online, berapa tugas yang lagi jalan, kapan terakhir ngabarin.

Aturan antrian: tugas paling lama duluan, agent `paused` dilewatin, dan satu agent gak pernah jalan lebih dari
`maxParallel` sekaligus. Role, SOP, dan model diambil dari org chart pas tugas diklaim, jadi perubahan langsung
kepake di tugas berikutnya tanpa restart Hermes. Run yang bridge-nya diam lewat timeout + 5 menit ditandai gagal.

### Chat dan streaming

Kirim pesan, ambil `run.id`, lalu buka `GET /v1/runs/:id/events` (EventSource di browser). Event-nya:
`session`, `text` (potongan jawaban, sambung urut), `tool`, `tool_result`, dan terakhir `end`
(`{status, output, error, sessionId}`). Tiap event punya `id: <seq>`: kalau koneksi putus, buka lagi dengan
`?after=<seq terakhir>` (atau biarin EventSource kirim `Last-Event-ID`). Run yang udah selesai langsung dapat
event tersimpan + `end`.

Pesan berikutnya di obrolan yang sama lanjut ke sesi Hermes yang sama. Kalau role/SOP agent diubah, pesan
berikutnya mulai sesi baru, karena Hermes ngunci system prompt per sesi.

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

## Bridge di Mac mini

dalang-bridge (Go) ada di repo `peang/dalang-bridge`. Kontraknya di [docs/bridge-protocol.md](docs/bridge-protocol.md).

```bash
npm run bridge:keygen     # public key -> wrangler.jsonc vars.DALANG_BRIDGE_PUBLIC_KEY, private key -> Mac mini
```

Pindah ke Node: jalanin `src/entry/node.ts`, migrasi yang sama (`migrations/*.sql`) otomatis dipasang pas start.
