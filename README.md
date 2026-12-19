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

Semua di bawah `/v1` butuh salah satu dari dua ini: `Authorization: Bearer $DALANG_API_TOKEN` (buat script/mesin),
atau cookie login Google (buat dalang-web). `GET /health` publik.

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
| GET | `/v1/projects` | List project (yang jalan dulu, lalu prioritas) |
| POST | `/v1/projects` | Tambah: `{ id, name, pmAgentId, goal?, rules?, status?, priority?, budgetMonthlyUsd? }` |
| GET / PATCH | `/v1/projects/:id` | Satu project / ubah sebagian field |
| GET | `/v1/projects/:id/tasks?status=&parentId=` | Tugas project itu (`parentId=none` = tugas utama aja) |
| POST | `/v1/projects/:id/tasks` | Tugas baru: `{ title, brief?, labels?, assigneeId?, dependsOn? }`. Tanpa `assigneeId` masuk ke PM |
| GET | `/v1/tasks?projectId=&status=&parentId=` | List tugas |
| GET | `/v1/tasks/:id` | Tugas + langkah yang dia tunggu + subtugas + run-nya |
| PATCH | `/v1/tasks/:id` | Ubah judul, brief, label, atau agent, selama belum mulai |
| POST | `/v1/tasks/:id/cancel` | Batalin tugas dan semua subtugasnya; yang lagi jalan dihentiin |
| POST | `/v1/tasks/:id/retry` | Ulang tugas yang gagal atau batal |

Bridge (Mac mini) gak pakai token: dia tanda tangan pakai Ed25519, lihat [docs/bridge-protocol.md](docs/bridge-protocol.md).
Admin bisa lihat `GET /v1/bridges`: bridge mana yang online, berapa tugas yang lagi jalan, kapan terakhir ngabarin.

Aturan antrian: tugas paling lama duluan, agent `paused` dilewatin, dan satu agent gak pernah jalan lebih dari
`maxParallel` sekaligus. Role, SOP, dan model diambil dari org chart pas tugas diklaim, jadi perubahan langsung
kepake di tugas berikutnya tanpa restart Hermes. Run yang bridge-nya diam lewat timeout + 5 menit ditandai gagal.

### Project dan tugas

Status project: `idea` (Ide), `active` (Jalan), `paused` (Tunda), `done` (Selesai). Prioritas: `high`, `normal`,
`low`. Status tugas: `queued` (Antre), `running` (Dikerjain), `waiting` (Nunggu lu, dipakai tahap persetujuan),
`done`, `failed`, `cancelled`. Kode API pakai bahasa Inggris, label di layar bahasa Indonesia.

Aturan jalannya:
- Tugas cuma jalan kalau project-nya `active`. Project ditunda: yang lagi jalan diselesaiin, yang antre ditahan.
- Satu project satu tugas jalan sekaligus (mereka kerja di folder yang sama). Project beda bisa barengan, yang
  prioritasnya tinggi duluan.
- Tugas masuk ke PM project. PM boleh ngerjain sendiri, atau nutup jawabannya dengan blok ` ```dalang ` berisi
  subtugas (`ref, title, brief, assignee, labels, after`). Dalang bikin subtugasnya, jalanin sesuai urutan `after`,
  dan ngasih hasil langkah sebelumnya ke langkah berikutnya. Setelah semua subtugas selesai (atau gak bisa jalan
  karena langkah yang ditunggu gagal), PM dibangunin lagi dengan semua hasilnya: dia bisa bikin langkah tambahan
  atau nutup tugas dengan hasil akhir. Subtugas yang masih ketahan dibatalin pas tugas ditutup.
- Blok yang gak valid (JSON rusak, agent gak ada) dibalikin ke PM sebagai catatan di putaran berikutnya.
- Maks 10 putaran per tugas, biar PM gak muter terus. `retry` ngereset hitungannya.
- Satu tugas = satu sesi Hermes (`dalang-task-<id>`), jadi PM inget rencananya waktu ngecek hasil.
- Tujuan dan aturan project ditambahin ke system prompt tiap run, diambil pas run diklaim.

Blok rencana sengaja teks biasa di jawaban agent, bukan panggilan API: agent gak butuh key ke Dalang, dan
caranya sama buat runtime apa pun.

### Chat dan streaming

Kirim pesan, ambil `run.id`, lalu buka `GET /v1/runs/:id/events` (EventSource di browser). Event-nya:
`session`, `text` (potongan jawaban, sambung urut), `tool`, `tool_result`, dan terakhir `end`
(`{status, output, error, sessionId}`). Tiap event punya `id: <seq>`: kalau koneksi putus, buka lagi dengan
`?after=<seq terakhir>` (atau biarin EventSource kirim `Last-Event-ID`). Run yang udah selesai langsung dapat
event tersimpan + `end`.

Pesan berikutnya di obrolan yang sama lanjut ke sesi Hermes yang sama. Role/SOP dikirim tiap pesan, jadi kalau
diubah, langsung kepake di pesan berikutnya tanpa mutus konteks.

### Login Google (dalang-web)

| Method | Path | |
|---|---|---|
| GET | `/v1/auth/google/start?back=<url dalang-web>` | Lempar browser ke Google |
| GET | `/v1/auth/google/callback` | Google balik ke sini; set cookie `dalang_session` (7 hari), lalu balik ke `back` |
| GET | `/v1/auth/me` | `{ user: { email } }` atau 401 |
| POST | `/v1/auth/logout` | Hapus cookie |

- Cuma email di `DALANG_ALLOWED_EMAILS` yang bisa masuk. Hapus email dari situ = orangnya langsung ketendang di
  request berikutnya. Gagal login dibalikin ke `<web>/login?error=<alasan>`.
- dalang-web panggil API pakai `credentials: "include"` (EventSource: `withCredentials: true`). Cuma origin
  `DALANG_WEB_ORIGIN` yang dapat CORS, dan request yang ngubah data pakai cookie wajib dari origin itu.
- Setup sekali: di Google Cloud Console, OAuth client yang sama dengan hrms, tambah *Authorized redirect URI*
  `https://dalang-api.arshaka.id/v1/auth/google/callback`. Lalu isi secret di Worker dalang-api:
  `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `DALANG_SESSION_SECRET` (acak, ≥ 32 karakter, misalnya
  `openssl rand -base64 48`), `DALANG_ALLOWED_EMAILS`. Selama ada yang kurang, `/v1/auth/*` jawab 503 dan nyebut
  yang kurang; API lain tetap jalan.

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
