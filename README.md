# dalang-api

API **Dalang**: org chart agent (role, SOP, model, provider, maks run paralel, budget) dan antrian tugas yang
dijalanin bridge lewat adapter runtime (Hermes dulu, nanti OpenClaw/Codex/Claude Code).

```
dalang-web / dalang-apk / ...  ->  dalang-api (Cloudflare)  <==ws==  dalang-bridge (Mac mini)  ->  hermes
                                    org chart, antrian, hub          konek keluar, tanpa tunnel
```

Stack standar: **Hono + TypeScript + Zod**, jalan di Cloudflare Workers + D1, dan kode yang sama jalan di Node + SQLite.

Rencana dan tahapnya: [docs/PLAN.md](docs/PLAN.md).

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
| GET | `/v1/runs/:id` | Satu run: hasil, token, biaya, dan `source` (`{ type: "conversation" \| "task" \| "api", id }`) |
| POST | `/v1/runs/:id/cancel` | Batalin run yang masih antre |
| POST | `/v1/runs/:id/stop` | Hentiin run: yang antre dibatalin, yang jalan diterusin ke bridge |
| GET | `/v1/runs/:id/events?after=` | Progres live (server-sent events), lihat di bawah |
| GET | `/v1/conversations?agentId=` | List obrolan, yang terakhir aktif dulu |
| POST | `/v1/conversations` | Obrolan baru: `{ agentId, title? }` |
| GET | `/v1/conversations/:id` | Obrolan + pesan-pesannya (tiap pesan = satu run: `prompt` dan `output`) |
| POST | `/v1/conversations/:id/messages` | Kirim pesan: `{ text }`, balikin run-nya. Satu pesan sekali jalan (409 kalau masih proses) |
| GET | `/v1/projects?status=` | List project, prioritas tinggi dulu |
| GET | `/v1/projects/:id` | Satu project |
| POST | `/v1/projects` | Tambah: `{ id, name, goal, pmAgentId, rules?, folders?, readFolders?, status?, priority? }`. Nama folder harus ada di daftar dari bridge (`folders` di `GET /v1/bridges`) |
| PATCH | `/v1/projects/:id` | Ubah sebagian field. `status: "paused"` nahan semua langkah baru |
| DELETE | `/v1/projects/:id` | Hapus (ditolak kalau udah punya tugas) |
| PATCH | `/v1/projects/:id/approvals` | Aturan aksi berisiko: `{ money?, publish?, release?, price?, delete? }`, isinya `ask`, `allow`, atau `deny`. **Cuma lewat login Google** |
| GET | `/v1/tasks?projectId=&status=&label=&limit=` | List tugas, terbaru dulu |
| POST | `/v1/tasks` | Kasih tugas ke PM: `{ projectId, title, description?, labels?, priority?, stepTimeoutMinutes? }` |
| GET | `/v1/tasks/:id` | Tugas + semua langkahnya (tiap langkah bawa run-nya) |
| PATCH | `/v1/tasks/:id` | Ubah `title`, `labels`, `priority` |
| POST | `/v1/tasks/:id/reply` | Jawab PM, atau lanjutin tugas yang udah berhenti: `{ text }` |
| POST | `/v1/tasks/:id/cancel` | Batalin, langkah yang lagi jalan dihentiin |
| GET | `/v1/approvals?status=&projectId=&taskId=&limit=` | List persetujuan, terbaru dulu. `status=pending` = yang nunggu jawaban |
| GET | `/v1/approvals/:id` | Satu persetujuan dengan isi lengkap aksinya |
| POST | `/v1/approvals/:id/decide` | Jawab: `{ decision: "approve" \| "reject", reason? }`. **Cuma lewat login Google** |

Bridge (Mac mini) gak pakai token: dia tanda tangan pakai Ed25519, lihat [docs/bridge-protocol.md](docs/bridge-protocol.md).
Admin bisa lihat `GET /v1/bridges`: bridge mana yang online, berapa tugas yang lagi jalan, kapan terakhir ngabarin.

Aturan antrian: prioritas project, lalu prioritas tugas, lalu yang paling lama; agent `paused` dilewatin, dan satu agent gak pernah jalan lebih dari
`maxParallel` sekaligus. Role, SOP, dan model diambil dari org chart pas tugas diklaim, jadi perubahan langsung
kepake di tugas berikutnya tanpa restart Hermes. Run yang bridge-nya diam lewat timeout + 5 menit ditandai gagal.

### Tugas dan langkah

Tugas masuk ke PM project-nya. Tiap giliran PM nutup jawabannya dengan satu blok ` ```dalang ` berisi JSON, salah satu dari:

| `action` | Isi | Yang terjadi |
|---|---|---|
| `step` | `agentId, title, instructions, uses` | Agent itu ngerjain satu langkah, lalu balik ke PM. `uses` = nomor langkah yang hasilnya ikut dikirim |
| `ask` | `question` | Tugas `waiting` sampai ada `reply` |
| `done` | `summary` | Tugas selesai |
| `fail` | `reason` | Tugas gagal |

- Semua yang PM butuhin ada di prompt-nya, jadi gak bergantung ke ingatan runtime dan aman kalau Mac mini mati di tengah.
  Langkah yang putus dilaporin ke PM sebagai gagal, langkah yang udah beres gak diulang.
- Jawaban PM yang gak kebaca dibalikin bareng alasannya. Tiga kali berturut-turut = tugas gagal.
- Tiap 30 langkah tanpa jawaban dari user, Dalang berhenti dan nanya.
- Dua tugas gak pernah kerja di folder yang sama barengan, walaupun beda project. Folder di dalam folder juga dihitung sama.
  `readFolders` cuma bisa dibaca dan gak ikut antre. Tugas yang perlu ngubahnya nyebut folder itu di `folders`-nya sendiri.
  Biar gak antre, tugas bisa dikasih `folders` sendiri: sebagian dari folder project-nya. Tugas yang `waiting` ngelepas foldernya.
- Progres live langkah yang lagi jalan: `GET /v1/runs/:runId/events`.

### Persetujuan

Lima jenis aksi: `money` (keluar uang), `publish` (posting atau kirim pesan ke orang lain), `release` (rilis ke production),
`price` (ubah harga), `delete` (hapus data). Yang belum diatur di project = `ask`.

- Yang disetujui satu aksi yang persis, sekali jalan. Beda satu karakter = aksi lain, ditanya lagi.
- Selama ada yang `pending`, tugasnya `waiting` dengan `question: null`, dan gak ada yang jalan. `reply` ditolak (409) sampai semua
  dijawab. Setelah itu PM lanjut sendiri.
- `pending` gak pernah hangus. Status lain: `approved` (boleh sekali), `used` (udah lewat), `rejected`, `cancelled` (tugasnya keburu berakhir).
- `deny` ngalahin persetujuan yang udah dikasih tapi belum kepakai.
- Token admin gak bisa nyetujuin atau ngubah aturan, karena token itu dipegang script.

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
