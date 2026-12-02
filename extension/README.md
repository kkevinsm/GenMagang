# GenMonev Auto-Open Extension (Chromium Manifest V3)

Ekstensi ringan untuk Chrome, Brave, Edge, Arc, dan browser berbasis Chromium lainnya agar otomatis membuka halaman **GenMonev** setiap hari kerja (**Senin–Jumat**) pukul **16:00**.

## Fitur Utama
- **Auto-Open Weekdays (16:00):** Berjalan di *background service worker* menggunakan `chrome.alarms`.
- **Catch-up Hari yang Sama:** Jika browser tertutup atau perangkat *sleep* saat jam 16:00, halaman GenMonev otomatis dibuka sekali ketika browser dibuka kembali di hari kerja yang sama.
- **Fokus Tab Tanpa Duplikat:** Jika tab `genmagang.web.id/monev` sudah terbuka, ekstensi akan langsung memfokuskan tab tersebut alih-alih membuka tab baru.
- **Anti-Duplikat Harian:** Menyimpan `lastOpenedDate` di `chrome.storage.local` agar tidak membuka berkali-kali di hari yang sama.
- **Pengaturan Fleksibel di Popup:** Toggle On/Off, ubah jam trigger, pilih zona waktu (**Waktu Lokal Device** atau **WIB `Asia/Jakarta`**), atur URL target, skip hari ini, notifikasi desktop, dan tombol **Buka GenMonev Sekarang**.

## Cara Pasang (Load Unpacked)
1. Buka `chrome://extensions` (atau `edge://extensions` / `brave://extensions`).
2. Aktifkan **Developer mode** di pojok kanan atas.
3. Klik **Load unpacked** dan pilih folder `extension/` ini.
