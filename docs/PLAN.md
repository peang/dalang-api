# Rencana Dalang

Dalang gantiin HRMS sepenuhnya, bertahap. File ini tempat semua rencana yang udah disepakati tapi belum dikerjain.
Satu tahap = satu PR di dalang-api (plus pasangannya di dalang-bridge kalau perlu). Tahap berikutnya mulai setelah
tahap sebelumnya di-merge.

## Pembagian peran

| Siapa | Tugasnya | Yang gak dilakuin |
|---|---|---|
| **Dalang** | Nyimpen project, tugas, hasil, aturan, dan persetujuan | Gak ngerjain tugas, gak nyimpen key, gak tau path |
| **Bridge** | Program biasa (bukan AI) di Mac mini: ambil tugas, siapin tempat kerja, nyalain agent | Gak mutusin apa-apa di luar aturan |
| **Agent** | Ngerjain satu langkah di dalam container | Gak megang key asli |
| **Pintu** | Satu-satunya jalan keluar dari container, masangin key sesuai aturan | Gak nurutin permintaan di luar aturan |

Dalang gak terikat ke Hermes. Hermes cuma salah satu runtime di balik bridge.

## Tahap

| # | Isi | Status |
|---|---|---|
| 1 | Project, tugas, dan langkah yang diatur PM | Jalan |
| 2 | Folder dan surat tugas | Jalan |
| 3 | Persetujuan | PR ini |
| 4 | Key dan pintu | Belum |
| 5 | Kabar ke Telegram | Belum |
| 6 | Biaya dan budget | Belum |
| 7 | Jadwal | Belum |
| 8 | Sisa HRMS, pindah data, lalu HRMS dimatiin | Belum |

### 1. Project, tugas, langkah

- Project = satu tujuan bisnis dengan satu PM. Gak ada project "Umum". Tugas wajib punya project, obrolan boleh tanpa project.
- Status project: Ide (`idea`), Jalan (`active`), Tunda (`paused`), Selesai (`done`). Prioritas: Tinggi, Normal, Rendah.
- Status tugas: Antre (`queued`), Dikerjain (`working`), Nunggu lu (`waiting`), Selesai (`done`), Gagal (`failed`), Batal (`cancelled`).
- PM langsung jalan tanpa nunjukin rencana dulu. Dia bikin satu langkah, cek hasilnya, baru bikin langkah berikutnya.
- Hasil tiap langkah disimpan di Dalang dan diterusin ke langkah yang butuh. File besar tetap di folder, yang dicatat lokasinya.

### 2. Folder dan surat tugas

- Bridge ngirim daftar **nama** folder di dalam Works. Irvan centang per project di dalang-web.
- Pas klaim, Dalang ngasih surat tugas: tugas, nama folder, nama key (mulai tahap 4), aturan. Bridge yang nerjemahin nama ke lokasi asli
  dan nolak apa pun di luar Works. Socket cuma buat bel "ada kerjaan".
- Satu container per langkah yang lagi dikerjain, dihapus setelahnya. Folder asli tetap ada. Tugas yang nunggu Irvan
  dan obrolan biasa gak makan container.
- Kunci per folder: dua tugas di folder yang sama antre, walaupun beda project. Tugas bisa milih sebagian folder project.
- Tiap folder di project dipilih ubah atau baca. Yang baca dipasang gak bisa ditulis dan gak ikut antre. Tugas yang perlu ngubahnya minta sendiri.
- Jumlah container maksimal ngikutin memori Docker. Satu agent ngerjain satu langkah dalam satu waktu.
- Agent yang alatnya masih jalan di luar container (browser, cron, dan sejenisnya) ditolak bridge buat tugas, sampai profile-nya
  disiapin. Obrolan tetap bisa.

### 3. Persetujuan

- Yang disetujui satu aksi yang persis, bukan akses. Isinya dikunci: sekali setuju, sekali jalan; kalau isinya beda, ditolak.
- Yang diatur: keluar uang, posting atau kirim pesan ke orang lain, rilis ke production, ubah harga, hapus data.
- Pilihan per project: Tanya dulu (bawaan), Boleh langsung, Dilarang. Cuma Irvan lewat login Google yang bisa ngubah.
- Aksi yang ditahan dicatat dengan isi persisnya. Langkahnya ditutup, container-nya dihapus, dan tugasnya jadi Nunggu lu.
- Disetujui = PM lanjut sendiri, dan aksi yang sama persis boleh lewat sekali. Ditolak = PM dikasih tau alasannya.
- Permintaan gak pernah hangus, harus dijawab. Yang batal cuma kalau tugasnya selesai atau dibatalin.
- Yang beneran nahan aksinya itu pintu (tahap 4). Sebelum itu belum ada aksi yang ketahan.

### 4. Key dan pintu

- Dalang nyimpen nama key, layanannya, project mana yang boleh, dan aturannya. Nilai key tetap di Mac mini.
- Container cuma dapat key palsu. Pintu yang ganti ke key asli pas request-nya lolos aturan.
- Agent push dan buka PR sendiri. Pintu nolak push ke `main` dan ke repo di luar project.
- Layanan yang requestnya ditandatangani (misalnya R2) ditandatangani ulang di pintu.
- Aksi yang butuh persetujuan ditahan di pintu sampai ada jawaban dari tahap 3.
- Ganti nama project: nama di Dalang langsung berubah, ID tetap. Isi kode diganti lewat tugas biasa. Repo GitHub dan folder
  diganti sekali jalan setelah disetujui, pas gak ada tugas yang makai foldernya, lalu nama folder di Dalang ikut diganti.
- Tanda tangan rilis Android dikerjain langkah khusus di luar container.
- Pintu versi percobaan udah jalan di Mac mini, nanti dipindah ke repo dalang-bridge.
- Semua agent pindah ke container per project, bukan sekaligus.

### 5. Kabar ke Telegram

- Bot baru khusus Dalang, grup baru selama masa coba.
- Tiap project punya tujuan kabar sendiri: topic dibikinin, atau disambungin pakai `/hubungkan KODE`.
- Yang dikabarin: tugas selesai, gagal, nunggu lu, dan persetujuan. Bisa dijawab langsung dari Telegram.
- Persetujuan yang belum dijawab diingetin tiap 1 jam sampai dijawab.

### 6. Biaya dan budget

- Biaya per run dihitung dari token dan daftar harga model, lalu direkap per tugas, project, agent, dan model.
- Budget bulanan per project dan per agent beneran ngerem: lewat batas = tugas baru ditahan dan Irvan dikabarin.

### 7. Jadwal

- Jadwal bikin tugas di project pada waktunya, lewat alur PM yang sama. Ada jalanin sekarang, jeda, dan hasil terakhir.
- Project ditunda = jadwalnya ikut berhenti.

### 8. Sisa HRMS

- Agent tau keadaan kantor pas diajak ngobrol, dan usulan di obrolan bisa jadi tugas.
- Obrolan baca-saja, kirim gambar, arsip obrolan.
- Inbox: semua yang nunggu Irvan di satu daftar, dengan tombol jawaban.
- Live update satu layar, bukan cuma per run.
- Dokumen project, hasil dan galeri, workflow, skill, siapa lapor ke siapa.
- Pindahin project dan data dari HRMS, jalan berdampingan sebentar, lalu HRMS dimatiin.

## Di luar dalang-api

- dalang-web: layarnya didesain di Rupa dulu, baru code. Semua pengaturan lewat UI. Mulai setelah API yang dipakai layarnya ada.
- dalang-apk, dalang-kampoeng, dalang-kantor: belakangan, pakai API yang sama.

## Belum diputusin

| Hal | Saran | Perlu sebelum |
|---|---|---|
| Internet dari container | Terbuka, tapi key dan layanan Mac mini ketutup. Project sensitif pakai daftar situs | Tahap 4 |
| Pengingat persetujuan pas malam | Diam jam 22.00-07.00 WIB, lalu lanjut | Tahap 5 |
| Repo ini public | Jadiin private | Kapan aja |

## Dicek nanti

- File yang ditulis agent tapi nanti dijalanin di luar container (git hook, script build) belum dijaga. Tahap 4.
- Obrolan dan langkah tugas di agent yang sama makai container yang sama selama langkahnya jalan.
- Stop dari Dalang production dengan bridge versi terbaru, pas login Google udah kepakai.
