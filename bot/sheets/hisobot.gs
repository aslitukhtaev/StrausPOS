/**
 * Delfin Sauna boti uchun jadvaldan o'qish (Google Apps Script). Jadvalga hech narsa YOZMAYDI.
 *
 * O'rnatish: jadval → Kengaytmalar (Extensions) → Apps Script → shu kodni qo'ying → KALIT ni almashtiring →
 * Deploy → New deployment → Web app → "Execute as: Me", "Who has access: Anyone" → havolani nusxalang.
 */
const KALIT = 'SHU_YERGA_MAXFIY_KALIT';

/** ?key=...&date=2026-11-29 → shu kunning NAQD, CLICK, TERMINAL va TARQALADI (faqat musbatlari) yig'indisi */
function doGet(e) {
  const p = (e && e.parameter) || {};
  if (KALIT === 'SHU_YERGA_MAXFIY_KALIT' || p.key !== KALIT) return javob({ ok: false, error: 'kalit' });
  const sana = String(p.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(sana)) return javob({ ok: false, error: 'sana' });

  const ss = SpreadsheetApp.getActive();
  const sh = ss.getSheetByName('Jurnal');
  if (!sh) return javob({ ok: false, error: 'Jurnal varagi topilmadi' });

  const tz = ss.getSpreadsheetTimeZone();
  const last = sh.getLastRow();
  // Tezlik: varaqda ~6000 formulali qator bor, hammasini A..P o'qish ~25 soniya oladi.
  // Avval faqat P (Kun) ustuni o'qiladi, keyin faqat shu kunning qatorlari.
  const shuKun = function (kun) {
    // instanceof Date ishlatilmaydi: veb-ilovada jadvaldan kelgan sana uchun false qaytaradi
    return Object.prototype.toString.call(kun) === '[object Date]' && Utilities.formatDate(kun, tz, 'yyyy-MM-dd') === sana;
  };
  const kunlar = last >= 5 ? sh.getRange(5, 16, last - 4, 1).getValues() : []; // P
  let bosh = -1;
  let oxir = -1;
  kunlar.forEach(function (r, i) {
    if (!shuKun(r[0])) return;
    if (bosh < 0) bosh = i;
    oxir = i;
  });
  const rows = bosh < 0 ? [] : sh.getRange(5 + bosh, 1, oxir - bosh + 1, 16).getValues(); // A..P
  let naqd = 0;
  let click = 0;
  let terminal = 0;
  let massaj = 0;
  rows.forEach(function (r) {
    if (!shuKun(r[15])) return; // P — Kun
    naqd += Number(r[9]) || 0; // J — NAQD
    click += Number(r[4]) || 0; // E — CLICK
    terminal += Number(r[5]) || 0; // F — TERMINAL
    const t = Number(r[13]) || 0; // N — TARQALADI
    if (t > 0) massaj += t;
  });
  return javob({ ok: true, date: sana, naqd: naqd, click: click, terminal: terminal, massaj: massaj });
}

function javob(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
