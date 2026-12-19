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
| POST | `/v1/bridge/claim` | `{"runtime":"hermes","bridgeId","taskSlots"?,"busyProfiles"?}` | `200 {run, spec}` atau `204` kalau gak ada tugas |
| POST | `/v1/bridge/runs/:id/complete` | `{"ok","output","error","sessionId","tokens":{},"costUsd"}` | `200 {run}`, `409` kalau bukan run bridge ini |
| POST | `/v1/bridge/runs/:id/actions` | `{"kind","title","content"}` | `200 {decision, approvalId, message}`, `409` kalau bukan run bridge ini |
| POST | `/v1/bridge/heartbeat` | `{"runtimes","running","concurrency","version","startedAt","folders"?}` | `204`. Pas bridge nyala, lalu tiap 60 detik |

`spec` = `{runId, runtime, agent:{id,name,role,profile,provider,model}, systemPrompt, prompt, timeoutMs, conversationId, workOrder, sessionKey}`.

**Langkah tugas.** `workOrder` = `{taskId, projectId, folders, readFolders}`, atau `null` buat obrolan dan run biasa. Isinya nama folder,
bukan path. Bridge yang tau lokasi aslinya, nolak nama yang gak dikenal, dan jalanin langkahnya di container sendiri yang cuma
dapat folder itu; `readFolders` dipasang baca-saja. `taskSlots` = sisa tempat container di mesin itu; `0` atau gak diisi = gak dikasih langkah tugas.
`busyProfiles` = profile yang container-nya lagi kepakai.

**Aksi berisiko.** Sebelum ngelepas aksi keluar uang (`money`), posting (`publish`), rilis (`release`), ubah harga (`price`), atau
hapus data (`delete`), bridge nanya dulu. `title` = satu baris buat user (maks 300 karakter). `content` = isi lengkap aksinya (maks 100.000
karakter), **tanpa key**; isi yang besar diganti hash-nya. Dua-duanya harus sama persis kalau aksinya sama, jadi jangan masukin
waktu atau id acak. `decision`: `allow` = jalanin sekarang, sekali; `wait` = user lagi ditanya; `deny` = dilarang. Selain `allow`, aksinya
gak boleh keluar, dan `message` diterusin ke agent. Kalau Dalang gak jawab, anggap `deny`.

- `sessionKey` sama buat semua pesan di satu obrolan (`dalang-conv-<id>`), dan unik buat tugas biasa
  (`dalang-run-<id>`). Bridge pakai ini sebagai id sesi runtime, jadi konteks obrolan nyambung.
- `systemPrompt` (role + SOP) dikirim di tiap run, jadi SOP yang diubah langsung kepake di pesan berikutnya.
- `sessionId` di `complete` = id sesi versi runtime, disimpan buat info aja.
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
