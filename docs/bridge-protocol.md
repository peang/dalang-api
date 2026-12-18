# Protokol dalang-bridge

Kontrak antara **dalang-api** (Cloudflare atau Node) dan **dalang-bridge** (Go, di Mac mini). Bridge selalu
nyambung keluar; Mac mini gak pernah dibuka ke internet. Implementasi bridge: repo `peang/dalang-bridge`.

```
dalang-web / apk  ->  dalang-api  <==ws==  dalang-bridge (Mac mini)  ->  Hermes
```

## Auth (sama kayak HRMS Bridge)

Tiap koneksi socket dan tiap request HTTP bridge bawa header:

```
Authorization: Bridge <unix detik>.<base64 tanda tangan Ed25519 atas "dalang-bridge:<unix detik>">
```

- Private key: 32 byte mentah (seed), base64, di env `DALANG_BRIDGE_PRIVATE_KEY` di Mac mini.
- Public key: 32 byte mentah, base64, di `DALANG_BRIDGE_PUBLIC_KEY` (wrangler vars, bukan rahasia).
- Selisih jam maksimal 120 detik. Bikin pasangan kunci: `npm run bridge:keygen`.

## Socket: `GET /v1/bridge/connect` (WebSocket)

Frame teks JSON. Plus teks polos `ping` → `pong` (dijawab otomatis tanpa bangunin Durable Object). Kirim `ping`
tiap 25 detik; kalau gak ada `pong` 60 detik, sambung ulang.

| Arah | Frame | Kapan |
|---|---|---|
| bridge → api | `{"t":"hello","bridgeId","runtimes":["hermes"],"concurrency","version","startedAt"}` | pertama kali setelah konek |
| api → bridge | `{"t":"welcome","bridgeId"}` | balasan hello |
| bridge → api | `{"t":"status","running"}` | tiap jumlah tugas jalan berubah, dan tiap 20 detik |
| api → bridge | `{"t":"work"}` | ada tugas baru atau slot kosong: klaim sekarang |
| bridge → api | `{"t":"events","runId","events":[{"seq","type","data"}]}` | progres live run yang lagi jalan (dikumpulin ~150 ms) |
| api → bridge | `{"t":"stop","runId"}` | user minta run dihentiin |

Satu `bridgeId` satu socket: konek ulang dengan id yang sama nutup socket lama (kode 4000). Frame yang gak dikenal
diabaikan, jadi frame baru (misalnya chat) bisa ditambah tanpa mutusin bridge lama.

## HTTP (semua pakai header `Authorization: Bridge ...` + `x-bridge-id`)

| Method | Path | Body | Jawaban |
|---|---|---|---|
| POST | `/v1/bridge/claim` | `{"runtime":"hermes","bridgeId"}` | `200 {run, spec}` atau `204` kalau gak ada tugas |
| POST | `/v1/bridge/runs/:id/complete` | `{"ok","output","error","sessionId","tokens":{},"costUsd"}` | `200 {run}`, `409` kalau bukan run bridge ini |
| POST | `/v1/bridge/heartbeat` | `{"runtimes","running","concurrency","version","startedAt"}` | `204` (cadangan kalau socket putus) |

`spec` = `{runId, runtime, agent:{id,name,role,profile,provider,model}, systemPrompt, prompt, timeoutMs, conversationId, resumeSessionId}`.

- `resumeSessionId` keisi kalau run ini pesan chat dan sesi sebelumnya dimulai dengan system prompt yang sama.
  Bridge harus lanjutin sesi itu. Kalau `null`, mulai sesi baru (SOP berubah, atau pesan pertama).
- `sessionId` di `complete` dipakai buat pesan berikutnya di obrolan yang sama.
Bridge jalanin `spec` di runtime-nya lalu lapor lewat `complete`. Kalau bridge diam lewat `timeoutMs + 5 menit`,
Dalang nandain run itu gagal dan slot-nya dipakai lagi.

Klaim tetap lewat HTTP walau ada socket: socket cuma bangunin, jadi bridge yang ketinggalan `work` tetap nemu
tugasnya di poll berikutnya (disarankan tiap 60 detik).

## Event live

`seq` mulai dari 1, naik terus per run. Dalang nyimpen event cuma dari bridge yang lagi jalanin run itu, cuma
selama status `running`, dan `seq` yang sama diabaikan. Event yang nyampe setelah `complete` dibuang, jadi kirim
semua event dulu baru `complete`. Jawaban lengkap tetap di `output` pas `complete`.

| type | data |
|---|---|
| `session` | `{"sessionId"}`: id sesi runtime, sedini mungkin |
| `text` | `{"text"}`: potongan jawaban, disambung urut `seq` |
| `tool` | `{"id","name","input"}`: agent mulai pakai tool |
| `tool_result` | `{"id","name","output","isError"}`: hasil tool (dipotong 20.000 karakter) |

## Stop

Pas dapat `{"t":"stop","runId"}`, bridge harus beneran ngebatalin kerjaan di runtime (bukan cuma matiin proses
klien), lalu `complete` dengan `{"ok":false,"error":"Dihentikan"}`. Run tetap `running` sampai bridge lapor.
