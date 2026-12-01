# Skaner — PWA sənəd skaneri

Telefonda sənədi çək → kənarlar avtomatik tapılır → kölgə/ləkə təmizlənir → PDF kimi WhatsApp və s. ilə paylaş.
Heç bir xarici kitabxana yoxdur, hər şey telefonun özündə işləyir (şəkillər heç yerə göndərilmir).

## Telefona necə qurmaq olar

Kamera yalnız **HTTPS** üzərində işləyir, ona görə qovluğu pulsuz hostinqə yükləyin:

1. https://app.netlify.com/drop saytını açın və bu qovluğu ora sürüşdürün (ən asan yol).
   Alternativ: GitHub Pages, Cloudflare Pages, Vercel.
2. Verilən linki telefonda açın.
3. Əsas ekrana əlavə edin:
   - **Android (Chrome):** ⋮ menyu → "Tətbiqi quraşdır" / "Ana ekrana əlavə et"
   - **iPhone (Safari):** Paylaş düyməsi → "Ana ekrana əlavə et"

## Kompüterdə sınaq

```bash
python3 -m http.server 8765
```
Sonra `http://localhost:8765` açın.

## Fayllar

- `js/scanner.js` — kənar aşkarlama, perspektiv düzəltmə, kölgə/ləkə təmizləmə
- `js/pdf.js` — PDF yaradıcı
- `js/app.js` — interfeys, kamera, paylaşma
- `js/store.js` — səhifələrin telefonda saxlanması (IndexedDB)
- `sw.js` — oflayn işləmə

Kodu dəyişdikdən sonra `sw.js`-dəki `CACHE` versiyasını artırın (`skaner-v2` və s.).
