/**
 * Delfin Sauna — domen turlari (SHARTNOMA). Bu fayl main va renderer uchun umumiy.
 * Pul: butun son, so'm (UZS). Vaqt: epoch millisekund (number).
 */

export type Id = number

// ───────────── Xodimlar va ruxsatlar ─────────────
export type Role = 'owner' | 'admin' | 'cashier' | 'waiter'

export interface Staff {
  id: Id
  name: string
  role: Role
  /** PIN faqat main jarayonda saqlanadi/tekshiriladi; UI ga hech qachon yuborilmaydi. */
  active: boolean
  /** Xizmat ko'rsatuvchi (masalan masseuse) — xizmat qo'shishda tanlanadi. */
  isProvider: boolean
  /** Ofitsiant — xonaga biriktirilmaydi; o'zi qo'shgan bar va oshxona mahsulotlaridan foiz oladi (xizmatlardan emas). */
  isWaiter: boolean
  /** Ofitsiant foizi, 0..100 (masalan 10). Biriktirilgan paytdagi qiymat sessiyada muzlatiladi. */
  commissionPct: number
}

export type Permission =
  | 'session.open'
  | 'session.manage' // vaqtni pauza/tugatish, mehmon qo'shish, xona/ofitsiant almashtirish, bekor qilish
  | 'line.add' // xonaga bar/oshxona mahsulotini qo'shish (alohida ruxsat)
  | 'session.pay'
  | 'line.return' // X tugmasi: qaytarish
  | 'bar.sale' // Xonasiz bar savdosi: ochish, mahsulot qo'shish, to'lov (qarz — debt.manage)
  | 'discount.apply'
  | 'debt.view' // Qarzlar sahifasi: qarzdorlar, jurnal, hisobot — faqat ko'rish (to'lov qabul qilish — debt.manage)
  | 'debt.manage' // Qarz to'lovini qabul qilish, qarzdor ismini tuzatish (debt.view ni o'z ichiga oladi)
  | 'debt.add' // «+ Qarz»: savdosiz qarz yozish (debt.view ni o'z ichiga oladi)
  | 'debt.delete' // Qarzdorni o'chirish, tiklash va butunlay o'chirish
  | 'payment.edit' // O'tgan (yopilgan) savdoning to'lov turi va summalarini o'zgartirish
  | 'stock.manage'
  | 'reports.view'
  | 'settings.manage' // xonalar, narxlar, mahsulotlar, chek, parol
  | 'staff.manage'
  | 'backup.manage'
  | 'voidpass.manage' // Hisobni bekor qilish parolini o'zgartirish (Sozlamalarning faqat shu qismi)
  | 'expense.manage' // xarajat qo'shish/o'zgartirish/o'chirish
  | 'expense.view' // Xarajatlar bo'limini ko'rish
  | 'profit.view' // Sof foyda bo'limini ko'rish
  | 'history.view' // Tarix (sessiyalar, sotuvlar) bo'limini ko'rish
  | 'kitchen.view' // Oshxona kunlik hisobini ko'rish
  | 'waiters.view' // Ofitsiantlar oylik hisobini ko'rish

// ───────────── Xonalar ─────────────
export interface Room {
  id: Id
  name: string
  /** Bir kishiga 1 soat narxi */
  pricePerHour: number
  /** Maksimal odam soni (ega belgilaydi) */
  capacity: number
  active: boolean
  sortOrder: number
}

// ───────────── Mahsulot / xizmat ─────────────
/** Bo'lim: bar (ichimlik/snek) yoki oshxona (ovqat — alohida jamoa yuritadi, oshxona cheki chiqadi) */
export type Department = 'bar' | 'kitchen'

export interface ProductCategory {
  id: Id
  name: string
  sortOrder: number
  /** Kategoriya qaysi bo'limga tegishli (mahsulotlar shu bo'limni oladi). Standart 'bar' */
  department: Department
}

export interface Product {
  id: Id
  categoryId: Id
  name: string
  price: number
  stock: number
  trackStock: boolean
  lowStockAt: number
  active: boolean
  /** Tannarx (bitta dona sotib olish narxi), 0 = kiritilmagan. Sotuv paytida qatorda muzlatiladi; sof foyda hisobida ishlatiladi */
  costPrice: number
  /** Buyurtma tushganda avtomatik chek chiqarish (oshxona printeriga). Oshxona bo'limi mahsulotlari uchun har doim */
  printTicket: boolean
}

/** Xizmat (massaj va h.k.) — qat'iy narx, ulush yo'q. */
export interface ServiceItem {
  id: Id
  name: string
  price: number
  durationMin: number | null
  active: boolean
}

// ───────────── Sessiya (guruh tashrifi) ─────────────
export type SessionStatus = 'open' | 'closed'

/** 'room' — xona sessiyasi; 'bar' — xonasiz bar savdosi (vaqt, mehmon, ofitsiant yo'q) */
export type SessionKind = 'room' | 'bar'

export interface Session {
  id: Id
  /** Probniy chek birinchi marta chop etilgan payt (null = chiqarilmagan). Shundan keyin qaytarish (X) parol so'raydi */
  prebillAt?: number | null
  kind: SessionKind
  /** kind='bar' bo'lsa 0 (SessionView.room — sintetik "Bar" xonasi, id=0) */
  roomId: Id
  status: SessionStatus
  openedAt: number
  closedAt: number | null
  openedBy: Id
  /** Hisob umumiy chegirmasi, so'm (0 = yo'q) */
  discount: number
  note: string
  /** Biriktirilgan ofitsiant (null = biriktirilmagan — UI ogohlantiradi) */
  waiterId: Id | null
  /** Biriktirilgan paytdagi ofitsiant foizi (muzlatilgan) */
  waiterPct: number
}

/** Mehmonning bitta uzluksiz "ishlayotgan" oralig'i. Tarif shu paytdagi xona narxi. */
export interface TimeInterval {
  roomId: Id
  /** so'm/soat — oraliq boshlangan paytdagi xona narxi (muzlatilgan) */
  rate: number
  start: number
  /** null = hozir ishlayapti */
  end: number | null
}

export type GuestState = 'running' | 'paused' | 'finished'

export interface Guest {
  id: Id
  sessionId: Id
  label: string // "Mehmon 1"
  state: GuestState
  intervals: TimeInterval[]
  /**
   * Oldindan olingan (to'lanadigan) vaqt, daqiqa. Xona ochilganda 1/2/3... soat tanlanadi.
   * Mehmon kamroq o'tirsa ham shu vaqt to'liq to'lanadi; oshsa — keyingi bloklar (AppSettings.blockMinutes) qo'shiladi.
   */
  paidMinutes: number
}

// ───────────── Buyurtma qatorlari ─────────────
export type LineKind = 'product' | 'service'

export interface OrderLine {
  id: Id
  sessionId: Id
  /** null = butun guruhga */
  guestId: Id | null
  kind: LineKind
  /** productId yoki serviceId */
  refId: Id
  name: string
  unitPrice: number
  /** Dastlabki miqdor */
  qty: number
  /** Qaytarilgan miqdor (X tugmasi). Hisobga olinadigan miqdor = qty - returnedQty */
  returnedQty: number
  /** Xizmat ko'rsatuvchi xodim (faqat kind='service') */
  providerId: Id | null
  createdAt: number
  createdBy: Id
  /** Mahsulot bo'limi (kind='product'); xizmatlar uchun null */
  department: Department | null
  /**
   * Shu qatorni olib kelgan OFITSIANT (ofitsiant o'z profili bilan qo'shsa — avtomatik; kassir qo'shganda ixtiyoriy tanlanadi).
   * Ofitsiant haqi = shu qator summasi (qaytarishlar ayirilgan) × waiterPct%. Faqat bar va oshxona mahsulotlari; xizmatlar — yo'q.
   */
  waiterId: Id | null
  /** Qo'shilgan paytdagi ofitsiant foizi (muzlatilgan) */
  waiterPct: number
  /** Qo'shilgan paytdagi tannarx (muzlatilgan, bitta dona) */
  costPrice: number
}

export interface ReturnRecord {
  id: Id
  lineId: Id
  sessionId: Id
  qty: number
  reason: string
  at: number
  by: Id
}

// ───────────── To'lov va qarz ─────────────
/** Naqd · Click (o'tkazma) · Terminal (POS) · Qarz. Aralash to'lovda to'rttasi ham (qarz ham) bo'lishi mumkin */
export type PayMethod = 'cash' | 'card' | 'terminal' | 'debt'
/** Qarzni to'lash usullari */
export type DebtPayMethod = 'cash' | 'card' | 'terminal'

export interface PaymentInput {
  method: PayMethod
  amount: number
}

export interface DebtorInput {
  /** Mavjud qarzdor tanlangan bo'lsa — uning id si (yangi yozuv yaratilmaydi, qarz shu odamga qo'shiladi) */
  debtorId?: Id | null
  name: string
  phone: string
}

/** Qarzdor (bitta odam — bitta yozuv; telefon raqami bo'yicha takrorlanmaydi) */
export interface Debtor {
  id: Id
  name: string
  phone: string
  /** Jami olingan qarz */
  total: number
  paid: number
  /** total − paid */
  balance: number
  debtsCount: number
  lastAt: number
  /** Faqat o'chirilganlar ro'yxatida (debtors.deleted) */
  deletedAt?: number
  deletedBy?: string
}

export interface Payment {
  id: Id
  sessionId: Id
  method: PayMethod
  amount: number
  at: number
  by: Id
}

export interface Debt {
  id: Id
  debtorId: Id
  sessionId: Id | null
  customerName: string
  phone: string
  amount: number
  paid: number
  createdAt: number
  closedAt: number | null
}

export interface DebtPayment {
  id: Id
  debtId: Id
  method: DebtPayMethod
  amount: number
  at: number
  by: Id
}

/** Qarz olingan hisobdagi mahsulot/xizmat (qaytarilganlari ayirilgan) */
export interface DebtItem {
  name: string
  qty: number
  unitPrice: number
  amount: number
}

export interface DebtJournalPayment extends DebtPayment {
  /** To'lovni qabul qilgan xodim */
  byName: string
}

/** Qarzlar jurnali qatori: qarz + qaysi chekdan, kim bergan, nima olingan, to'lovlari */
export interface DebtJournalRow extends Debt {
  receiptNo: number | null
  /** manual — «+ Qarz» bilan qo'lda yozilgan (cheksiz) */
  source: 'room' | 'bar' | 'manual'
  /** Qo'lda yozilgan qarzning izohi */
  note: string
  /** Xona nomi, "Bar" yoki "Qo'lda yozilgan" */
  roomName: string
  /** Shu chekning umumiy summasi (qarz qismi — amount) */
  sessionTotal: number
  /** Qarzga bergan xodim */
  issuedById: Id | null
  issuedByName: string
  items: DebtItem[]
  payments: DebtJournalPayment[]
}

/** Ombor harakati: in — kirim, out — hisobdan chiqarish/kamaytirish, sale — sotuv, return — qaytarish */
export type StockMoveKind = 'in' | 'out' | 'sale' | 'return'

export interface StockHistoryRow {
  id: Id
  at: number
  productId: Id
  productName: string
  categoryId: Id
  categoryName: string
  department: Department
  delta: number
  reason: string
  kind: StockMoveKind
  staffId: Id | null
  staffName: string
  /** Sotuv/qaytarish bo'lsa — chek raqami (yopilmagan bo'lsa null) va xona */
  receiptNo: number | null
  roomName: string
}

// ───────────── Sozlamalar ─────────────
export interface ReceiptSettings {
  businessName: string
  address: string
  phone: string
  footer: string
  paperWidth: 58 | 80
  showGuestBreakdown: boolean
  showStaff: boolean
  showTimes: boolean
  autoPrintOnPay: boolean
  /** Bo'sh = tizimning standart printeri */
  printerName: string
}

export interface AppSettings {
  receipt: ReceiptSettings
  /** Vaqt summasi shu songa yaxlitlanadi (masalan 1000). 1 = yaxlitlamaslik */
  roundTo: number
  /** Xona ochilganda standart tanlanadigan soat (1, 2, ...) */
  defaultHours: number
  /**
   * Rollar ruxsatlari (ega belgilaydi: Sozlamalar → Rollar va ruxsatlar). Ega (owner) HAR DOIM hamma ruxsatga ega — o'zgartirib bo'lmaydi.
   * To'liq ro'yxat (samarali ruxsatlar); standart — shared/permissions.ts DEFAULT_ROLE_PERMISSIONS.
   */
  rolePermissions: Record<'admin' | 'cashier' | 'waiter', Permission[]>
  /** Obsluga (xizmat haqi) foizi: (vaqt + buyurtmalar − chegirma) dan. 0 = o'chiq. Standart 10. Bar savdosida yo'q. */
  serviceChargePct: number
  /** Olingan vaqtdan oshsa, shu daqiqalik bloklar bilan qo'shiladi. Standart 1 = aynan o'tirilgan daqiqa uchun (01:01 → 61 daq) */
  blockMinutes: number
  /** Oshib ketganda keyingi blok hisoblanishidan oldingi imtiyozli daqiqalar (0 = qattiq) */
  graceMinutes: number
  /** Vaqt tugashiga necha daqiqa qolganda ogohlantirilsin */
  warnBeforeMinutes: number
  /** Oshxona: ulush foizi (oshxona savdosidan oshxonaga beriladigan qism, standart 100), oshxona printeri, avtomatik chek */
  kitchen: { sharePct: number; printerName: string; paperWidth: 58 | 80; autoPrint: boolean }
  /** Interfeys rejimi: kunduzgi / tungi / tizimga qarab */
  theme: 'light' | 'dark' | 'auto'
  /** Qulf ekrani yoqilganmi */
  lockEnabled: boolean
  /** Hech narsa bosilmasa necha daqiqada qulflansin (0 = hech qachon) */
  autoLockMinutes: number
  language: 'uz'
  /** Instagram QR kodi va nomi */
  instagram: { qrCodeBase64: string; handle: string }
}

// ───────────── Ko'rinish modellari (UI uchun, hisoblangan) ─────────────
export interface GuestView extends Guest {
  /** Barcha oraliqlar bo'yicha jami millisekund (hozirgi `now` ga qadar) */
  elapsedMs: number
  /** Vaqt uchun summa (yaxlitlangan) */
  timeAmount: number
  /** Qolgan vaqt (ms): paidMinutes − o'tgan vaqt. Manfiy = oshib ketgan (overtime) */
  remainingMs: number
  /** Hisoblanadigan daqiqalar (olingan vaqt + oshgan bloklar) */
  billedMinutes: number
  /** Hozirgi ishlayotgan oraliq tarifi (running bo'lsa), aks holda 0 */
  runningRate: number
  /** Ushbu mehmonga tegishli (guestId) qatorlar summasi */
  linesAmount: number
}

export interface LineView extends OrderLine {
  /** Qatorni qo'shgan xodim ismi (qachon — createdAt) */
  createdByName: string
  activeQty: number // qty - returnedQty
  amount: number // activeQty * unitPrice
  providerName: string | null
}

export interface SessionView {
  session: Session
  room: Room
  /** Biriktirilgan ofitsiant ismi (null = yo'q) */
  waiterName: string | null
  guests: GuestView[]
  lines: LineView[]
  /** Hisoblangan `now` (server vaqti) — UI shu bilan har soniya o'zi yangilaydi */
  computedAt: number
  timeTotal: number
  linesTotal: number
  discount: number
  /** Obsluga foizi (ochiq sessiyada joriy sozlama; yopilganda muzlatilgan) */
  serviceChargePct: number
  /** Obsluga summasi = round((timeTotal + linesTotal − discount) × pct/100). Ofitsiant haqi/oshxona ulushiga kirmaydi */
  serviceCharge: number
  /** timeTotal + linesTotal - discount + serviceCharge */
  total: number
  paid: number
  /** total - paid (>= 0) */
  due: number
  payments: Payment[]
}

export interface RoomCard {
  room: Room
  /** null = bo'sh */
  session: SessionView | null
  guestsActive: number
  /** Hozirgi hisob summasi (bo'sh bo'lsa 0) */
  currentTotal: number
}

// ───────────── Chek ─────────────
export interface ReceiptData {
  settings: ReceiptSettings
  receiptNo: number
  roomName: string
  openedAt: number
  closedAt: number
  cashier: string
  guests: { label: string; elapsedMs: number; timeAmount: number }[]
  lines: { name: string; qty: number; unitPrice: number; amount: number; guestLabel: string | null; providerName: string | null }[]
  timeTotal: number
  linesTotal: number
  discount: number
  /** Obsluga: chekda alohida qator (pct=0 bo'lsa chiqmaydi) */
  serviceCharge: { pct: number; amount: number }
  total: number
  payments: { method: PayMethod; amount: number }[]
  debtor: DebtorInput | null
  /** true — sessiya yopilmagan, oraliq hisob ("To'lanmagan") */
  provisional: boolean
  /** Chek pastida: Instagram QR (data:image/...) va nomi; bo'sh = chiqmaydi */
  instagram?: { qrCodeBase64: string; handle: string }
}

// ───────────── Hisobotlar ─────────────
export interface ReportRange {
  from: number
  to: number
}

export interface SalesReport {
  /** Obsluga jami (umumiy tushumga kiradi; ofitsiant/oshxona ulushiga kirmaydi) */
  serviceCharge: number
  range: ReportRange
  /** Faqat xona seanslari (bar savdolari — barSales.count) */
  sessionsCount: number
  timeRevenue: number
  productRevenue: number
  serviceRevenue: number
  discounts: number
  /** Nechta chekda chegirma berilgan */
  discountCount: number
  /** Jami tushum: savdo (qarzga yozilgani ham) + eski qarzlardan to'lovlar (shu davr savdosida sanalgan qarz to'lovi qayta qo'shilmaydi). byDay ham shunday */
  total: number
  /** cash/card/terminal: savdo to'lovlari + shu davrdagi qarz to'lovlari (filtrsiz); debt: savdoda qarzga yozilgan */
  byMethod: { cash: number; card: number; terminal: number; debt: number }
  /** Shu davrda qarzdan undirilgan to'lovlar (byMethod ichida ham bor) */
  debtPayments: { cash: number; card: number; terminal: number }
  /** Shu davrda hisoblangan ulushlar (filtrsiz) — naqddan ayiriladigan xarajat sifatida ko'rsatiladi; byMethod va cashDrawer ga ta'sir qilmaydi */
  shares: { waiters: number; kitchen: number }
  /** Shu davrda undirilgan qarzlar: har biri — qachon, kim, QACHONGI qarz (debtDate), usul, summa. byRoom/byStaff va savdo turlariga kirmaydi */
  debtCollections: { at: number; debtorName: string; debtDate: number; method: DebtPayMethod; amount: number }[]
  /** Shu davrda bekor qilingan hisoblar (sessions.void): soni va qaytarilgan pul (naqd qismi alohida) */
  voided: { count: number; refund: number; cashRefund: number }
  /**
   * Kassadagi naqd (hisob-kitob): naqd savdo + naqd qarz undirildi − naqd qaytarilgan pul − xarajatlar − ofitsiantlarga va
   * oshxonaga berilgan pul (hammasi naqd deb olinadi). Hammasi shu davr ichidagi amal vaqti bo'yicha.
   */
  cashDrawer: { sales: number; debtCollected: number; refunds: number; expenses: number; waiterPayouts: number; kitchenPayouts: number; expected: number }
  returnsAmount: number
  byDay: { day: string; total: number }[]
  byRoom: { roomId: Id; roomName: string; sessions: number; total: number }[]
  byProduct: { name: string; qty: number; amount: number }[]
  byProvider: { staffId: Id; name: string; count: number; amount: number }[]
  byStaff: { staffId: Id; name: string; sessions: number; total: number }[]
  /** Ofitsiantlar: bar savdosi va hisoblangan haq */
  byWaiter: { staffId: Id; name: string; sessions: number; productSales: number; commission: number }[]
  /** Xonasiz bar savdolari (jami summalar yuqoridagi umumiy ko'rsatkichlarga ham kiradi) */
  barSales: { count: number; total: number }
}

// ───────────── Ofitsiantlar hisob-kitobi ─────────────
export interface WaiterMonthRow {
  staffId: Id
  name: string
  /** Hozirgi foiz (ma'lumot uchun; hisob sessiyalardagi muzlatilgan foiz bilan) */
  commissionPct: number
  /** Shu oyda yopilgan, ofitsiant biriktirilgan sessiyalar soni */
  sessions: number
  /** Shu sessiyalardagi bar mahsulotlari savdosi (qaytarishlar ayirilgan, xizmatlar kirmaydi) */
  productSales: number
  /** Hisoblangan haq */
  commission: number
  /** Shu oy uchun berilgan to'lovlar */
  paid: number
  /** commission − paid */
  balance: number
}

export interface WaiterPayout {
  id: Id
  staffId: Id
  /** Qanday berilgan: naqd / Click / terminal */
  method: DebtPayMethod
  /** 'YYYY-MM' */
  month: string
  amount: number
  note: string
  at: number
  by: Id
}

export interface WaiterSessionRow {
  sessionId: Id
  closedAt: number
  roomName: string
  productSales: number
  pct: number
  commission: number
}

export interface SessionHistoryRow {
  /** Chek raqami (bar savdosi ham); bekor qilinganlar ro'yxatda yo'q */
  receiptNo: number | null
  /** Hisobni yopgan (to'lovni qabul qilgan) xodim ismi */
  cashier: string | null
  /** Obsluga summasi (total ga kiradi) */
  serviceCharge: number
  sessionId: Id
  roomName: string
  roomId: Id
  openedAt: number
  closedAt: number
  openedBy: string
  guestCount: number
  timeTotal: number
  productSales: number
  serviceRevenue: number
  discount: number
  total: number
  paid: number
  paymentMethods: string
  /** To'lovlar usul bo'yicha (summalar filtr natijasida jamlanadi) */
  payments: { method: PayMethod; amount: number }[]
  items: { name: string; qty: number; amount: number }[]
}

/** Sotilgan mahsulot/xizmat qatori: AYNAN qaysi xodim sotgani bilan ("Tarix" → Sotuvlar) */
export interface SoldItemRow {
  lineId: Id
  /** Qator qo'shilgan vaqt */
  at: number
  sessionId: Id
  receiptNo: number | null
  /** Xona nomi yoki "Bar" */
  roomName: string
  name: string
  kind: LineKind
  department: Department | null
  qty: number
  /** Qaytarilgan miqdor */
  returnedQty: number
  unitPrice: number
  /** (qty − returnedQty) × unitPrice */
  amount: number
  /** Qatorni qo'shgan (sotgan) xodim */
  staffId: Id
  staffName: string
  /** Ofitsiant (haq oladigan) — bo'lsa ismi */
  waiterName: string | null
}

// ───────────── Tarmoq: ikkinchi kompyuter "faqat ko'rish" rejimida ─────────────
/**
 * main — asosiy kompyuter ("miya", baza shu yerda);
 * terminal — Wi-Fi orqali asosiyga ulangan TO'LIQ ishlaydigan kompyuter (masalan ofitsiantlar monobloki):
 *   o'z login'i (xodim PIN), barcha amallar asosiy bazada bajariladi, ikkala ekran sinxron.
 */
export type AppMode = 'main' | 'terminal'

export interface NetworkStatus {
  /** Ko'ruvchi kompyuterlarga ruxsat berilganmi */
  enabled: boolean
  port: number
  /** Ulanish kodi (6 raqam) — ko'ruvchi kompyuterda bir marta kiritiladi */
  code: string
  /** Shu kompyuterning Wi-Fi/LAN manzillari (masalan 192.168.1.10) */
  addresses: string[]
  /** Oxirgi 2 daqiqada so'rov yuborgan terminallar (kompyuter nomi, IP, kirgan xodim) */
  terminals: { ip: string; name: string; staffName: string | null; lastSeen: number }[]
}

export interface DiscoveredServer {
  host: string
  port: number
  /** Biznes nomi */
  name: string
}

export interface ConnectionInfo {
  mode: AppMode
  /** terminal rejimida: asosiy kompyuter manzili */
  host: string | null
  port: number | null
  /** terminal rejimida: hozir aloqa bormi */
  connected: boolean
}

export interface BarSaleRow {
  sessionId: Id
  receiptNo: number | null
  closedAt: number
  /** Mahsulotlar soni (qaytarilganlar ayirilgan) */
  items: number
  total: number
  cashier: string
}

// ───────────── Litsenziya (oflayn aktivatsiya) ─────────────
/**
 * trial — 1 kunlik sinov; active — imzolangan kalit amalda; expired — sinov/kalit muddati tugagan yoki kalit yo'q;
 * tampered — kompyuter soati orqaga surilgani aniqlandi (expired kabi cheklanadi).
 * expired/tampered: dastur FAQAT KO'RISH rejimida (ma'lumotlar saqlanadi; hisobot, qarzlar, zaxira ishlaydi).
 */
export type LicenseState = 'trial' | 'active' | 'expired' | 'tampered'

export interface LicenseStatus {
  state: LicenseState
  /** Mijoz ishlab chiquvchiga yuboradigan kod, masalan "7K3Q9-XPM2A-B4C" */
  machineCode: string
  /** Sinov tugash vaqti (trial/expired holatida) */
  trialEndsAt: number | null
  /** Kalit tugash vaqti; null — doimiy yoki kalit yo'q */
  expiresAt: number | null
  permanent: boolean
  /** Ishlab chiquvchi bilan bog'lanish (telefon) */
  contact: string
}

// ───────────── Oshxona hisobi ─────────────
/** Oshxona kunlik hisobi: oshxona mahsulotlari savdosi va oshxonaga beriladigan ulush (AppSettings.kitchen.sharePct) */
export interface KitchenDayRow {
  /** 'YYYY-MM-DD' (mahalliy) */
  day: string
  /** Oshxona mahsulotlari savdosi (qaytarishlar ayirilgan; yopilgan sessiyalar) */
  sales: number
  /** Oshxonaga hisoblangan summa = sales × sharePct% (sessiya yopilgan paytdagi foiz bilan) */
  due: number
  /** Shu kun uchun berilgan pul */
  paid: number
  balance: number
  orders: number
}

/** Oshxona smena hisobi: smena davomida YOPILGAN sessiyalardagi oshxona savdosi va unga tegishli ulush */
export interface KitchenShiftRow {
  shiftId: Id
  openedAt: number
  /** null — smena hozir ochiq */
  closedAt: number | null
  openedByName: string
  sales: number
  due: number
  /** Shu smena hisobidan berilgan pul */
  paid: number
  balance: number
  orders: number
}

/** Oshxona hisobi ixtiyoriy vaqt oralig'i (soat:daqiqagacha) uchun. Savdo — hisob yopilgan vaqt, berilgan pul — berilgan vaqt bo'yicha */
export interface KitchenRangeReport {
  range: ReportRange
  orders: number
  sales: number
  due: number
  paid: number
  balance: number
  /** Kunlar kesimi (oraliq ichidagi) */
  days: KitchenDayRow[]
  /** Oraliqda berilgan pullar */
  payouts: KitchenPayout[]
}

/** Oshxona tarixi: oshxonaga AYNAN nima sotilgan, qaysi sessiyada va kim qo'shgan */
export interface KitchenSaleRow {
  lineId: Id
  sessionId: Id
  /** Chek raqami (sessiya hali yopilmagan bo'lsa null) */
  receiptNo: number | null
  /** 'Bar' — xonasiz savdo */
  roomName: string
  status: 'open' | 'closed'
  /** Qator qo'shilgan vaqt */
  at: number
  name: string
  qty: number
  returnedQty: number
  unitPrice: number
  /** (qty − returnedQty) × unitPrice */
  amount: number
  addedBy: string
  waiterName: string | null
}

export interface KitchenPayout {
  id: Id
  day: string
  /** Qanday berilgan: naqd / Click / terminal (kassadagi naqd faqat 'cash' ni ayiradi) */
  method: DebtPayMethod
  /** Qaysi smena hisobidan berilgan (eski yozuvlarda vaqt mos smena topilmasa null) */
  shiftId: Id | null
  amount: number
  note: string
  at: number
  by: Id
}

/** Yopilgan sessiya to'liq tafsiloti ("Tarix" ekrani) */
/** Bekor qilingan (parol bilan) yopilgan hisob. `refund` — qaytarilgan pul (naqd + Click + terminal; qarz hisobga kirmaydi) */
/** Savdo hisoboti filtri (ixtiyoriy). Filtr yoqilganda savdo bo'limlari filtrlanadi; kassa hisobi va qarz undirish filtrlanmaydi */
export interface SalesFilter {
  /** Xona id; 0 = xonasiz bar savdosi */
  roomId?: Id | null
  /** Hisobni yopgan xodim */
  cashierId?: Id | null
  /** Shu usul bilan to'lov bor hisoblar; byMethod faqat shu usul summasini ko'rsatadi */
  method?: PayMethod | null
}

// ───────────── Smena (kassir sessiyasi) ─────────────
/** Smena: kassir ishga kelib ochadi; keyingi kassir ochsa oldingisi avtomatik yopiladi. Hisob vaqt oralig'i bo'yicha: [openedAt, closedAt) */
export interface Shift {
  id: Id
  openedAt: number
  openedBy: Id
  openedByName: string
  closedAt: number | null
  closedBy: Id | null
  closedByName: string | null
  /** Keyingi smena ochilishi bilan avtomatik yopilgan */
  autoClosed: boolean
}

export interface ShiftSummary {
  /** Jami tushum (obsluga bilan; qarzga yozilganlari va eski qarzlardan to'lovlar ham — SalesReport.total) */
  total: number
  byMethod: { cash: number; card: number; terminal: number; debt: number }
  discounts: number
  discountCount: number
  sessionsCount: number
  barSalesCount: number
  expenses: number
  waiterPayouts: number
  kitchenPayouts: number
  /** Eski qarzlardan naqd undirilgan */
  debtCollected: number
  /** Qarzlardan undirilgan jami (naqd + Click + terminal) */
  debtPaidTotal: number
  /** Hisoblangan ofitsiantlar va oshxona ulushi (SalesReport.shares) */
  waiterShare: number
  kitchenShare: number
  voidedCount: number
  refunds: number
  /** Kassada bo'lishi kerak naqd = topshirilishi kerak (naqd savdo + naqd qarz undirish − qaytarilgan naqd − xarajat − berilgan pullar) */
  expectedCash: number
}

export interface ShiftRow {
  shift: Shift
  /** Ruxsat bo'lmasa (faqat kassa/hisobot ruxsati bor xodimlarga) null */
  summary: ShiftSummary | null
}

// ───────────── Telegram bot (PHP, cron) bilan sinxronizatsiya ─────────────
export interface BotStatus {
  enabled: boolean
  url: string
  /** Maxfiy kalit saqlanganmi (qiymati hech qachon qaytarilmaydi) */
  secretSet: boolean
  lastOkAt: number | null
  lastError: string | null
  /** Yuborilmay turgan voqealar soni (aloqa bo'lmaganda) */
  pending: number
}

/** Serverdagi PHP botga yuboriladigan holat nusxasi (JSON) */
export interface BotSnapshot {
  at: number
  business: string
  shift: ShiftRow | null
  shifts: ShiftRow[]
  today: { total: number; byMethod: { cash: number; card: number; terminal: number; debt: number }; discounts: number; sessions: number }
  rooms: { name: string; open: boolean; guests: number; openedAt: number | null; waiter: string | null; total: number }[]
  stock: { name: string; category: string; stock: number; low: boolean }[]
}

export interface VoidedSessionRow {
  sessionId: Id
  receiptNo: number | null
  roomName: string
  closedAt: number
  voidedAt: number
  voidedBy: string
  reason: string
  total: number
  refund: number
  paymentMethods: string
}

export interface SessionDetail {
  view: SessionView
  receiptNo: number | null
  openedBy: string
  cashier: string | null
  /** Chegirmani kim va qachon bergan (chegirma bo'lmasa null) */
  discountBy: { name: string; at: number } | null
  /** Qaytarishlar (X) — kim, nima, sabab */
  returns: { lineId: Id; name: string; qty: number; reason: string; at: number; byName: string }[]
  /** To'lov turi/summasi o'zgartirilgan bo'lsa — har bir o'zgartirish (eskisi birinchi): kim, qachon, nima edi, nima bo'ldi */
  paymentChanges: PaymentChange[]
}

/** O'tgan savdoning to'lovi o'zgartirilgani (qarz qismi o'zgarmaydi) */
export interface PaymentChange {
  at: number
  byName: string
  note: string
  before: { method: PayMethod; amount: number }[]
  after: { method: PayMethod; amount: number }[]
}

// ───────────── Xarajatlar va sof foyda ─────────────
export interface ExpenseCategory {
  id: Id
  name: string
  active: boolean
}

export interface Expense {
  id: Id
  /** 'YYYY-MM-DD' (mahalliy) */
  day: string
  categoryId: Id
  categoryName: string
  amount: number
  note: string
  createdBy: string
  createdAt: number
}

/** Sof foyda hisoboti (oraliq bo'yicha). Hisob "hisoblangan" (accrual) asosida: ofitsiant haqi va oshxona ulushi — hisoblangan summa, berilgan pul emas */
export interface ProfitReport {
  range: ReportRange
  /** Jami tushum (yopilgan sessiyalar jami, obslugasi bilan; qarzga yozilganlari ham) */
  revenue: number
  /** shundan obsluga */
  serviceCharge: number
  /** Sotilgan mahsulotlar tannarxi: Σ (qty − returnedQty) × costPrice */
  cogs: number
  /** Tannarxi kiritilmagan mahsulotlar sotuvi (foyda aniqligi uchun ogohlantirish) */
  noCostSales: number
  /** Ofitsiantlarga hisoblangan haq */
  waiterCommission: number
  /** Oshxonaga hisoblangan ulush */
  kitchenDue: number
  /** Xarajatlar jami */
  expenses: number
  expensesByCategory: { categoryId: Id; name: string; amount: number }[]
  /** revenue − cogs − waiterCommission − kitchenDue − expenses */
  netProfit: number
  /** netProfit / revenue × 100 (revenue 0 bo'lsa 0) */
  marginPct: number
  /** Shu oraliqda qarzga yozilgan (hali tushmagan) summa — ma'lumot uchun */
  debtIssued: number
  byDay: { day: string; revenue: number; expenses: number; profit: number }[]
}
