/**
 * PosService — Delfin Sauna ning barcha biznes mantig'i (PosApi shartnomasi).
 * Electron (IPC), dev-server (HTTP /rpc) va testlar shu bitta klassdan foydalanadi.
 *
 *  - Har bir metod ruxsatni `can(role, perm)` bilan tekshiradi.
 *  - Vaqt manbai `clock` inject qilinadi (testlarda soxta soat).
 *  - Mutatsiyalar `db.tx()` ichida — atomik, muvaffaqiyatdan keyin darhol faylga yoziladi.
 *  - Xato matnlari o'zbekcha (UI to'g'ridan-to'g'ri ko'rsatadi).
 */
import { EventEmitter } from 'events'
import type { PosApi, StaffInput } from '../../src/shared/api'
import type {
  AppSettings, Debt, DebtPayment, DebtorInput, Guest, GuestState, Id, OrderLine, Payment, PaymentInput, PayMethod,
  Permission, Product, ProductCategory, ReceiptData, ReceiptSettings, ReportRange, ReturnRecord, Role, Room, RoomCard,
  SalesReport, ServiceItem, Session, SessionKind, SessionView, Staff, TimeInterval, WaiterMonthRow, WaiterPayout, WaiterSessionRow,
  BarSaleRow, SessionDetail, DebtItem, DebtJournalPayment, DebtJournalRow, StockHistoryRow, Debtor,DebtPayMethod, Department, KitchenDayRow, KitchenShiftRow, KitchenRangeReport, KitchenSaleRow, Shift, ShiftRow, ShiftSummary, BotSnapshot, KitchenPayout, SessionHistoryRow, SoldItemRow, VoidedSessionRow, SalesFilter,
  Expense, ExpenseCategory, ProfitReport
} from '../../src/shared/types'
import { DEFAULT_ROLE_PERMISSIONS, EDITABLE_ROLES, ALL_PERMISSIONS, ROLE_LABELS, PREBILL_RETURN_NEEDS_PASSWORD, can, effectivePermissions } from '../../src/shared/permissions'
import {
  MS_MIN, buildGuestView, buildLineView, computeTotals, lineAmount, waiterCommission, waiterProductSales
} from '../../src/shared/billing'
import type { BillingOptions } from '../../src/shared/billing'
import { Db } from './db'
import { normalizePhone } from './db/phone'
import { hashPin, isValidPin, verifyPin } from './pin'
import { renderKitchenHtml, renderReceiptHtml } from './receipt'
import type { KitchenTicketData } from './receipt'

// ───────────── Tashqi muhit (Electron / dev-server) ─────────────
export interface PosHost {
  /** Chekni chop etish. Xato bo'lsa tushunarli Error tashlaydi. */
  printReceipt?(html: string, settings: ReceiptSettings): Promise<void>
  /** Tizim printerlari ro'yxati */
  listPrinters?(): Promise<{ name: string; displayName: string; isDefault: boolean }[]>
  /** Zaxira baytlarini saqlash (masalan fayl dialogi). Bekor qilinsa null. */
  saveBackup?(bytes: Uint8Array, suggestedName: string): Promise<string | null>
  /** Tiklash uchun zaxira faylni tanlash. Bekor qilinsa null. */
  openBackup?(): Promise<Uint8Array | null>
  /** LAN server boshqaruvi (asosiy kompyuter). Yo'q bo'lsa network.* xato beradi. */
  network?: PosApi['network']
  /** Telegram bot sinxronizatsiyasi (asosiy kompyuter). Yo'q bo'lsa bot.* xato beradi. */
  bot?: PosApi['bot']
  /** Ulanish rejimi (lokal konfiguratsiya). Yo'q bo'lsa: asosiy rejim, ulanish o'zgartirib bo'lmaydi. */
  connection?: PosApi['connection']
  /** Litsenziya (electron/main/license). Yo'q bo'lsa (testlar, dev-server standart) — holat doim 'active'. */
  license?: PosApi['license']
}

/** Ko'ruvchi (LAN, faqat o'qish) kontekstining sintetik xodimi — mavjud xodim emas (id 0). */
export const VIEWER_STAFF: Staff = {
  id: 0, name: "Ko'ruvchi", role: 'cashier', active: true, isProvider: false, isWaiter: false, commissionPct: 0
}
export const VIEWER_PERMISSIONS: Permission[] = ['reports.view']
export const VIEW_ONLY_ERROR = "Bu kompyuter faqat ko'rish rejimida"

export interface PosServiceOptions {
  clock?: () => number
  host?: PosHost
  /** Bo'sh bazaga standart xonalar/katalog/xizmatlarni darhol qo'shish (xodimlar yaratilmaydi) */
  seedDemo?: boolean
}

export class PosError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PosError'
  }
}

function fail(msg: string): never {
  throw new PosError(msg)
}

// ───────────── Standart qiymatlar ─────────────
export const DEFAULT_SETTINGS: AppSettings = {
  receipt: {
    businessName: 'Delfin Sauna',
    address: '',
    phone: '',
    footer: 'Tashrifingiz uchun rahmat!',
    paperWidth: 80,
    showGuestBreakdown: true,
    showStaff: true,
    showTimes: true,
    autoPrintOnPay: false,
    printerName: ''
  },
  roundTo: 1000,
  defaultHours: 1,
  serviceChargePct: 10,
  // 2026-10: aynan o'tirilgan daqiqa uchun (1 soat olingan, 01:01:00 → 61 daq)
  blockMinutes: 1,
  graceMinutes: 0,
  warnBeforeMinutes: 10,
  kitchen: { sharePct: 100, printerName: '', paperWidth: 80, autoPrint: true },
  theme: 'auto',
  lockEnabled: true,
  autoLockMinutes: 0,
  language: 'uz',
  instagram: { qrCodeBase64: '', handle: '' },
  rolePermissions: {
    admin: DEFAULT_ROLE_PERMISSIONS.admin.slice(),
    cashier: DEFAULT_ROLE_PERMISSIONS.cashier.slice(),
    waiter: DEFAULT_ROLE_PERMISSIONS.waiter.slice()
  }
}

const PERMISSION_DENIED = "Bu amal uchun ruxsatingiz yo'q"
const LOGIN_REQUIRED = 'Avval tizimga kiring'
const MAX_LOGIN_FAILS = 5
const LOGIN_LOCK_MS = 30_000
/** Bir martada olinadigan / qo'shiladigan vaqt chegarasi (daqiqa) */
const MAX_PAID_MINUTES = 24 * 60
/** Ochilgandan keyin shuncha vaqt o'tsa, kassir sessiyani bekor qila olmaydi (administrator kerak) */
const CANCEL_FREE_MS = MS_MIN
const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/
/** Xonasiz bar savdosi uchun sintetik xona (SessionView.room) */
export const BAR_ROOM: Room = { id: 0, name: 'Bar', pricePerHour: 0, capacity: 0, active: true, sortOrder: 0 }
/** Hisobotdagi byRoom qatori nomi (xonasiz bar savdolari) */
export const BAR_REPORT_ROOM_NAME = 'Bar (xonasiz)'
const BAR_NO_GUESTS = "Bar savdosida mehmonlar yo'q — bu amal faqat xona uchun"
const BAR_NO_TIME = "Bar savdosida vaqt hisoblanmaydi — bu amal faqat xona uchun"

// ───────────── Qator turlari (DB) ─────────────
interface ShiftDbRow { id: number; opened_at: number; opened_by: number; closed_at: number | null; closed_by: number | null; auto_closed: number }
interface StaffRow {
  id: number; name: string; role: Role; pin_hash: string; active: number; is_provider: number; is_waiter: number; commission_pct: number
}
interface RoomRow { id: number; name: string; price_per_hour: number; capacity: number; active: number; sort_order: number; deleted: number }
interface CategoryRow { id: number; name: string; sort_order: number; department: Department }
interface ProductRow { id: number; category_id: number; name: string; price: number; stock: number; track_stock: number; low_stock_at: number; active: number; deleted: number; cost_price: number; print_ticket: number }
interface ServiceRow { id: number; name: string; price: number; duration_min: number | null; active: number; deleted: number }
interface SessionRow {
  id: number; kind: SessionKind; room_id: number | null; status: 'open' | 'closed'; opened_at: number; closed_at: number | null; opened_by: number
  closed_by: number | null; discount: number; note: string; cancelled: number; receipt_no: number | null
  time_total: number | null; lines_total: number | null; discount_applied: number | null; total: number | null
  waiter_id: number | null; waiter_pct: number; product_sales: number | null; waiter_commission: number | null
  kitchen_sales: number | null; kitchen_share_pct: number | null
  service_charge_pct: number; service_charge: number
  prebill_at: number | null
}
interface GuestRow { id: number; session_id: number; label: string; state: GuestState; paid_minutes: number }
interface IntervalRow { id: number; guest_id: number; room_id: number; rate: number; start: number; end: number | null }
interface LineRow {
  id: number; session_id: number; guest_id: number | null; kind: 'product' | 'service'; ref_id: number; name: string
  unit_price: number; qty: number; returned_qty: number; provider_id: number | null; created_at: number; created_by: number
  department: Department | null; waiter_id: number | null; waiter_pct: number; cost_price: number; print_ticket: number
}
interface PaymentRow { id: number; session_id: number; method: PayMethod; amount: number; at: number; by: number }
interface DebtRow {
  id: number; debtor_id: number | null; session_id: number | null; customer_name: string; phone: string; amount: number; paid: number
  created_at: number; closed_at: number | null; note: string; created_by: number | null
  /** JOIN debtors (DEBT_SELECT) — qarzdorning hozirgi ismi/telefoni */
  debtor_name?: string | null; debtor_phone?: string | null
}
interface DebtPaymentRow { id: number; debt_id: number; method: DebtPayMethod; amount: number; at: number; by: number }
interface DebtorRow {
  id: number; name: string; phone: string; phone_key: string | null; created_at: number
  total: number | null; paid: number | null; n: number | null; last_at: number | null
  deleted_at: number | null; deleted_by: number | null; purged: number
}
interface KitchenPayoutRow { id: number; day: string; amount: number; note: string; at: number; by: number; shift_id: number | null; method: DebtPayMethod }
interface ReturnRow { id: number; line_id: number; session_id: number; qty: number; reason: string; at: number; by: number }
interface PayoutRow { id: number; staff_id: number; month: string; amount: number; note: string; at: number; by: number; method: DebtPayMethod }

const toStaff = (r: StaffRow): Staff => ({
  id: r.id, name: r.name, role: r.role, active: !!r.active, isProvider: !!r.is_provider, isWaiter: !!r.is_waiter, commissionPct: r.commission_pct ?? 0
})
const toRoom = (r: RoomRow): Room => ({ id: r.id, name: r.name, pricePerHour: r.price_per_hour, capacity: r.capacity, active: !!r.active, sortOrder: r.sort_order })
const toCategory = (r: CategoryRow): ProductCategory => ({
  id: r.id, name: r.name, sortOrder: r.sort_order, department: r.department === 'kitchen' ? 'kitchen' : 'bar'
})
const toProduct = (r: ProductRow): Product => ({
  id: r.id, categoryId: r.category_id, name: r.name, price: r.price, stock: r.stock, trackStock: !!r.track_stock, lowStockAt: r.low_stock_at, active: !!r.active,
  costPrice: r.cost_price ?? 0, printTicket: !!r.print_ticket
})
const toService = (r: ServiceRow): ServiceItem => ({ id: r.id, name: r.name, price: r.price, durationMin: r.duration_min, active: !!r.active })
const toSession = (r: SessionRow): Session => ({
  id: r.id, kind: r.kind === 'bar' ? 'bar' : 'room', roomId: r.kind === 'bar' ? 0 : r.room_id ?? 0, status: r.status, openedAt: r.opened_at, closedAt: r.closed_at, openedBy: r.opened_by, discount: r.discount, note: r.note,
  waiterId: r.waiter_id ?? null, waiterPct: r.waiter_pct ?? 0, prebillAt: r.prebill_at ?? null
})
const toInterval = (r: IntervalRow): TimeInterval => ({ roomId: r.room_id, rate: r.rate, start: r.start, end: r.end })
const toLine = (r: LineRow): OrderLine => ({
  id: r.id, sessionId: r.session_id, guestId: r.guest_id, kind: r.kind, refId: r.ref_id, name: r.name, unitPrice: r.unit_price,
  qty: r.qty, returnedQty: r.returned_qty, providerId: r.provider_id, createdAt: r.created_at, createdBy: r.created_by,
  department: r.kind === 'product' ? (r.department === 'kitchen' ? 'kitchen' : 'bar') : null,
  waiterId: r.waiter_id ?? null, waiterPct: r.waiter_pct ?? 0, costPrice: r.cost_price ?? 0
})
interface ExpenseRow {
  id: number; day: string; category_id: number; amount: number; note: string; created_by: number; created_at: number
  category_name: string; created_by_name: string | null
}
const EXPENSE_SELECT = `SELECT e.*, c.name AS category_name, st.name AS created_by_name FROM expenses e
  JOIN expense_categories c ON c.id=e.category_id LEFT JOIN staff st ON st.id=e.created_by`
const toExpense = (r: ExpenseRow): Expense => ({
  id: r.id, day: r.day, categoryId: r.category_id, categoryName: r.category_name, amount: r.amount, note: r.note,
  createdBy: r.created_by_name ?? '', createdAt: r.created_at
})
const toExpenseCategory = (r: { id: number; name: string; active: number }): ExpenseCategory => ({ id: r.id, name: r.name, active: !!r.active })
const toPayment = (r: PaymentRow): Payment => ({ id: r.id, sessionId: r.session_id, method: r.method, amount: r.amount, at: r.at, by: r.by })
const toDebt = (r: DebtRow): Debt => ({
  id: r.id, debtorId: r.debtor_id ?? 0, sessionId: r.session_id, customerName: r.debtor_name ?? r.customer_name, phone: r.debtor_phone ?? r.phone,
  amount: r.amount, paid: r.paid, createdAt: r.created_at, closedAt: r.closed_at
})
/** Qarz + qarzdorning hozirgi ismi/telefoni (qarzdor tahrirlansa barcha qarzlarida yangi ism ko'rinadi) */
const DEBT_SELECT = 'SELECT d.*, dr.name AS debtor_name, dr.phone AS debtor_phone FROM debts d LEFT JOIN debtors dr ON dr.id=d.debtor_id'
/** O'chirilgan qarzdorning qarzlari ro'yxatlarda ko'rinmaydi (dr — debtors) */
const NOT_DELETED = 'dr.deleted_at IS NULL'
/** Qarzdor + yig'indilar */
const DEBTOR_SELECT = `SELECT dr.*, SUM(d.amount) AS total, SUM(d.paid) AS paid, COUNT(d.id) AS n, MAX(d.created_at) AS last_at
  FROM debtors dr LEFT JOIN debts d ON d.debtor_id=dr.id`
const toDebtor = (r: DebtorRow): Debtor => {
  const total = r.total ?? 0
  const paid = r.paid ?? 0
  return { id: r.id, name: r.name, phone: r.phone, total, paid, balance: total - paid, debtsCount: r.n ?? 0, lastAt: r.last_at ?? r.created_at }
}
const toKitchenPayout = (r: KitchenPayoutRow): KitchenPayout => ({ id: r.id, day: r.day, shiftId: r.shift_id ?? null, method: r.method ?? 'cash', amount: r.amount, note: r.note, at: r.at, by: r.by })
const toDebtPayment = (r: DebtPaymentRow): DebtPayment => ({ id: r.id, debtId: r.debt_id, method: r.method, amount: r.amount, at: r.at, by: r.by })
const toReturn = (r: ReturnRow): ReturnRecord => ({ id: r.id, lineId: r.line_id, sessionId: r.session_id, qty: r.qty, reason: r.reason, at: r.at, by: r.by })
const toPayout = (r: PayoutRow): WaiterPayout => ({ id: r.id, staffId: r.staff_id, month: r.month, amount: r.amount, note: r.note, at: r.at, by: r.by, method: r.method ?? 'cash' })

// ───────────── Tekshiruv yordamchilari ─────────────
function isInt(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n)
}
function reqInt(n: unknown, msg: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (!isInt(n) || n < min || n > max) fail(msg)
  return n
}
function reqText(s: unknown, msg: string, max = 100): string {
  const t = typeof s === 'string' ? s.trim() : ''
  if (!t) fail(msg)
  if (t.length > max) fail(`Matn juda uzun (ko'pi bilan ${max} belgi)`)
  return t
}
function optText(s: unknown, max = 500): string {
  const t = typeof s === 'string' ? s.trim() : ''
  return t.length > max ? t.slice(0, max) : t
}
function bool(v: unknown, def: boolean): boolean {
  return typeof v === 'boolean' ? v : def
}
function b2i(b: boolean): number {
  return b ? 1 : 0
}
function pad2(n: number): string {
  return n.toString().padStart(2, '0')
}
function localDay(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}
/** 'YYYY-MM' → mahalliy vaqt bo'yicha [oy boshi, keyingi oy boshi) */
function monthRange(month: unknown): { month: string; from: number; to: number } {
  const m = typeof month === 'string' ? MONTH_RE.exec(month) : null
  if (!m) fail("Oy noto'g'ri (YYYY-MM ko'rinishida bo'lishi kerak)")
  const y = Number(m[1])
  const mo = Number(m[2])
  return { month: m[0], from: new Date(y, mo - 1, 1).getTime(), to: new Date(y, mo, 1).getTime() }
}
/** Ofitsiant foizi: 0..100, ko'pi bilan 2 kasr xona */
function reqPct(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) fail("Foiz 0 dan 100 gacha bo'lishi kerak")
  return Math.round(v * 100) / 100
}
const DAY_RE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/
/** 'YYYY-MM-DD' → mahalliy kun boshi (ms). Noto'g'ri sana — xato */
function dayStart(day: unknown): { day: string; from: number } {
  const m = typeof day === 'string' ? DAY_RE.exec(day) : null
  if (!m) fail("Kun noto'g'ri (YYYY-MM-DD ko'rinishida bo'lishi kerak)")
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  if (d.getDate() !== Number(m[3])) fail("Kun noto'g'ri (YYYY-MM-DD ko'rinishida bo'lishi kerak)")
  return { day: m[0], from: d.getTime() }
}
/** Kalendar kun qo'shish (DST xavfsiz) */
function addDaysMs(ts: number, n: number): number {
  const d = new Date(ts)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime()
}
/** Ofitsiant/oshxonaga pul berish usuli: berilmasa — naqd */
function payoutMethod(v: unknown): DebtPayMethod {
  if (v == null) return 'cash'
  if (typeof v !== 'string' || !(DEBT_PAY_METHODS as readonly string[]).includes(v)) fail("To'lov usuli noto'g'ri")
  return v as DebtPayMethod
}
const PAY_METHODS: readonly PayMethod[] = ['cash', 'card', 'terminal', 'debt']
const DEBT_PAY_METHODS: readonly DebtPayMethod[] = ['cash', 'card', 'terminal']
const PHONE_RE = /^[+\d][\d\s()-]{4,}$/
/** Qarzdor telefoni: shakl tekshiruvi + normallashtirilgan kalit */
function reqPhone(v: unknown): { phone: string; key: string } {
  const phone = reqText(v, 'Qarzdorning telefonini kiriting', 30)
  const key = normalizePhone(phone)
  if (!PHONE_RE.test(phone) || !key || key.length < 5) fail("Telefon raqami noto'g'ri")
  return { phone, key }
}
/** Qator bo'yicha ofitsiant haqi (yaxlitlash har bir qatorda) */
function lineCommission(l: Pick<LineRow, 'qty' | 'returned_qty' | 'unit_price' | 'waiter_pct'>): number {
  return waiterCommission(Math.max(0, l.qty - l.returned_qty) * l.unit_price, l.waiter_pct ?? 0)
}
const MAX_ADD_ITEMS = 200

function reqMinutes(v: unknown, what: string): number {
  return reqInt(v, `${what} 1 dan ${MAX_PAID_MINUTES} daqiqagacha butun son bo'lishi kerak`, 1, MAX_PAID_MINUTES)
}

function sanitizeSettings(input: unknown, base: AppSettings): AppSettings {
  const s = (input && typeof input === 'object' ? input : {}) as Partial<AppSettings>
  const r = (s.receipt && typeof s.receipt === 'object' ? s.receipt : {}) as Partial<ReceiptSettings>
  const b = base.receipt
  const paperWidth = r.paperWidth === undefined ? b.paperWidth : r.paperWidth
  if (paperWidth !== 58 && paperWidth !== 80) fail("Chek qog'ozi kengligi 58 yoki 80 mm bo'lishi kerak")
  const roundTo = s.roundTo === undefined ? base.roundTo : s.roundTo
  reqInt(roundTo, "Yaxlitlash qiymati musbat butun son bo'lishi kerak", 1, 1_000_000)
  const autoLock = s.autoLockMinutes === undefined ? base.autoLockMinutes : s.autoLockMinutes
  reqInt(autoLock, "Avto-qulf daqiqasi 0 yoki musbat butun son bo'lishi kerak", 0, 24 * 60)
  const pick = <K extends keyof AppSettings>(k: K): AppSettings[K] => (s[k] === undefined ? base[k] : (s[k] as AppSettings[K]))
  const defaultHours = reqInt(pick('defaultHours'), "Standart soat 1 dan 24 gacha butun son bo'lishi kerak", 1, 24)
  const scp = pick('serviceChargePct')
  if (typeof scp !== 'number' || !Number.isFinite(scp) || scp < 0 || scp > 100) fail("Obsluga foizi 0 dan 100 gacha bo'lishi kerak")
  const blockMinutes = reqInt(pick('blockMinutes'), "Blok daqiqasi 1 dan 1440 gacha butun son bo'lishi kerak", 1, 24 * 60)
  const graceMinutes = reqInt(pick('graceMinutes'), "Imtiyozli daqiqalar 0 dan 1440 gacha butun son bo'lishi kerak", 0, 24 * 60)
  const warnBeforeMinutes = reqInt(pick('warnBeforeMinutes'), "Ogohlantirish daqiqasi 0 dan 1440 gacha butun son bo'lishi kerak", 0, 24 * 60)
  const theme = pick('theme')
  if (theme !== 'light' && theme !== 'dark' && theme !== 'auto') fail("Interfeys rejimi noto'g'ri")
  const str = (v: unknown, d: string, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : d)
  const k = (s.kitchen && typeof s.kitchen === 'object' ? s.kitchen : {}) as Partial<AppSettings['kitchen']>
  const bk = base.kitchen ?? DEFAULT_SETTINGS.kitchen
  const kitchenPaper = k.paperWidth === undefined ? bk.paperWidth : k.paperWidth
  if (kitchenPaper !== 58 && kitchenPaper !== 80) fail("Oshxona cheki qog'ozi kengligi 58 yoki 80 mm bo'lishi kerak")
  const sharePct = k.sharePct === undefined ? bk.sharePct : k.sharePct
  if (typeof sharePct !== 'number' || !Number.isFinite(sharePct) || sharePct < 0 || sharePct > 100) fail("Oshxona ulushi 0 dan 100 foizgacha bo'lishi kerak")
  const ig = (s.instagram && typeof s.instagram === 'object' ? s.instagram : {}) as Partial<AppSettings['instagram']>
  const big = base.instagram ?? DEFAULT_SETTINGS.instagram
  const qr = ig.qrCodeBase64 === undefined ? big.qrCodeBase64 : ig.qrCodeBase64
  if (typeof qr !== 'string' || (qr !== '' && (qr.length > 600_000 || !/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(qr)))) {
    fail("QR kod rasmi noto'g'ri yoki juda katta (PNG/JPG/WEBP, 400 KB gacha)")
  }
  const rolePermissions = sanitizeRolePermissions(s.rolePermissions, base.rolePermissions)
  return {
    receipt: {
      businessName: str(r.businessName, b.businessName, 100),
      address: str(r.address, b.address, 200),
      phone: str(r.phone, b.phone, 50),
      footer: str(r.footer, b.footer, 300),
      paperWidth,
      showGuestBreakdown: bool(r.showGuestBreakdown, b.showGuestBreakdown),
      showStaff: bool(r.showStaff, b.showStaff),
      showTimes: bool(r.showTimes, b.showTimes),
      autoPrintOnPay: bool(r.autoPrintOnPay, b.autoPrintOnPay),
      printerName: str(r.printerName, b.printerName, 200)
    },
    roundTo,
    defaultHours,
    serviceChargePct: Math.round(scp * 100) / 100,
    blockMinutes,
    graceMinutes,
    warnBeforeMinutes,
    kitchen: {
      sharePct: Math.round(sharePct * 100) / 100,
      printerName: str(k.printerName, bk.printerName, 200),
      paperWidth: kitchenPaper,
      autoPrint: bool(k.autoPrint, bk.autoPrint)
    },
    theme,
    lockEnabled: bool(s.lockEnabled, base.lockEnabled),
    autoLockMinutes: autoLock,
    language: 'uz',
    instagram: {
      qrCodeBase64: qr,
      handle: str(ig.handle, big.handle, 100)
    },
    rolePermissions
  }
}

/** Rollar ruxsatlari: faqat 3 ta rol, faqat tanish ruxsatlar; expense.manage → expense.view avtomatik. Yo'q bo'lsa — base/standart */
function sanitizeRolePermissions(input: unknown, base: AppSettings['rolePermissions'] | undefined): AppSettings['rolePermissions'] {
  const out = {} as AppSettings['rolePermissions']
  const cur = (r: (typeof EDITABLE_ROLES)[number]): Permission[] => effectivePermissions(r, base)
  if (input !== undefined && input !== null && (typeof input !== 'object' || Array.isArray(input))) fail("Rollar ruxsatlari noto'g'ri")
  const inp = (input ?? {}) as Record<string, unknown>
  for (const k of Object.keys(inp)) {
    if (!(EDITABLE_ROLES as readonly string[]).includes(k)) fail(k === 'owner' ? "Ega ruxsatlarini o'zgartirib bo'lmaydi" : `Noma'lum rol: ${k}`)
  }
  for (const role of EDITABLE_ROLES) {
    const v = inp[role]
    if (v === undefined) {
      out[role] = cur(role)
      continue
    }
    if (!Array.isArray(v)) fail(`${ROLE_LABELS[role]} ruxsatlari ro'yxat bo'lishi kerak`)
    for (const p of v) {
      if (p === 'price.override') continue // eski (olib tashlangan) ruxsat — e'tiborsiz
      if (typeof p !== 'string' || !(ALL_PERMISSIONS as string[]).includes(p)) fail(`Noma'lum ruxsat: ${String(p)}`)
    }
    const set = new Set<string>(v as string[])
    if (set.has('expense.manage')) set.add('expense.view')
    if (set.has('debt.manage') || set.has('debt.add')) set.add('debt.view')
    out[role] = ALL_PERMISSIONS.filter((p) => set.has(p))
  }
  return out
}

// ───────────── Servis ─────────────
export class PosService implements PosApi {
  readonly db: Db
  clock: () => number
  host: PosHost
  private currentId: Id | null = null
  private loginFails = new Map<Id, { count: number; until: number }>()
  /** true → ko'ruvchi konteksti (forViewer): login yo'q, faqat o'qish */
  private readonly viewer: boolean = false
  /** Voqealar (hamma kontekstlar uchun umumiy): 'shiftOpened' | 'shiftClosed' — ShiftRow bilan */
  events: EventEmitter = new EventEmitter()

  constructor(db: Db, opts: PosServiceOptions = {}) {
    this.db = db
    this.clock = opts.clock ?? (() => Date.now())
    this.host = opts.host ?? {}
    if (opts.seedDemo) this.seedDefaults()
  }

  /**
   * Ko'ruvchi konteksti: o'sha Db ustida alohida servis, sintetik ko'ruvchi bilan.
   * Asosiy kontekstning login holatiga (currentId) ta'sir qilmaydi va unga bog'liq emas.
   * Ruxsatlar: faqat VIEWER_PERMISSIONS + o'qish metodlari (needRead); yozish amallari rad etiladi.
   */
  forViewer(): PosService {
    const v = new PosService(this.db, { clock: () => this.clock(), host: {} })
    v.events = this.events
    ;(v as unknown as { viewer: boolean }).viewer = true
    return v
  }

  get isViewer(): boolean {
    return this.viewer
  }

  /**
   * TERMINAL konteksti (LAN server, har bir terminal uchun bittadan): o'sha Db va host ustida alohida servis,
   * O'Z login holati (currentId) bilan — asosiy kompyuterdagi login'ga ta'sir qilmaydi (va aksincha).
   * Ruxsatlar odatdagidek kirgan xodim roliga qarab. Qulf o'chirilgan bo'lsa ham avtomatik kirish YO'Q (PIN shart).
   * PIN brute-force hisoblagichi asosiy kontekst bilan umumiy.
   */
  forTerminal(): PosService {
    const t = new PosService(this.db, { clock: () => this.clock(), host: this.host })
    t.loginFails = this.loginFails
    t.events = this.events
    t.terminal = true
    return t
  }

  /** true → LAN terminal konteksti (forTerminal) */
  private terminal = false

  /** Lokal kalit-qiymat (masalan tarmoq sozlamasi). Ruxsat tekshiruvi chaqiruvchida. */
  readKv(key: string): string | null {
    return this.db.get<{ value: string }>('SELECT value FROM kv WHERE key=?', [key])?.value ?? null
  }

  writeKv(key: string, value: string): void {
    this.db.run('INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', [key, value])
  }

  /** Bazani ochib servis yaratish. file=null → faqat xotirada. */
  static async create(opts: PosServiceOptions & { file?: string | null } = {}): Promise<PosService> {
    const db = await Db.open({ file: opts.file ?? null })
    return new PosService(db, opts)
  }

  // ═════════════ Ichki yordamchilar ═════════════
  private now(): number {
    return this.clock()
  }

  private loadSettings(): AppSettings {
    const row = this.db.get<{ value: string }>("SELECT value FROM kv WHERE key='settings'")
    if (!row) return JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as AppSettings
    try {
      return sanitizeSettings(JSON.parse(row.value), DEFAULT_SETTINGS)
    } catch {
      return JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as AppSettings
    }
  }

  private billingOpts(s: AppSettings = this.loadSettings()): BillingOptions {
    return { roundTo: s.roundTo, blockMinutes: s.blockMinutes, graceMinutes: s.graceMinutes }
  }

  /** Biriktirish uchun ofitsiant: mavjud, faol va isWaiter bo'lishi shart. */
  private waiterRow(id: unknown): StaffRow {
    const r = isInt(id) ? this.staffRow(id) : undefined
    if (!r || !r.is_waiter) fail('Ofitsiant topilmadi')
    if (!r.active) fail('Ofitsiant faol emas')
    return r
  }

  private storeSettings(s: AppSettings): void {
    this.db.run("INSERT INTO kv(key, value) VALUES('settings', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [JSON.stringify(s)])
  }

  private staffRow(id: Id): StaffRow | undefined {
    return this.db.get<StaffRow>('SELECT * FROM staff WHERE id=?', [id])
  }

  private me(): Staff | null {
    if (this.viewer) return { ...VIEWER_STAFF }
    if (this.currentId == null) return null
    const r = this.staffRow(this.currentId)
    if (!r || !r.active) {
      this.currentId = null
      return null
    }
    return toStaff(r)
  }

  private requireLogin(): Staff {
    const s = this.me()
    if (!s) {
      const auto = this.autoLoginIfUnlocked()
      if (auto) return auto
      fail(LOGIN_REQUIRED)
    }
    return s
  }

  private need(perm: Permission): Staff {
    const s = this.requireLogin()
    if (this.viewer) {
      if (!VIEWER_PERMISSIONS.includes(perm)) fail(VIEW_ONLY_ERROR)
      return s
    }
    if (!this.can(s.role, perm)) fail(PERMISSION_DENIED)
    return s
  }

  /**
   * Sessiya amali uchun ruxsat: oddiy `perm` yoki — XONASIZ BAR savdosi sessiyasida — 'bar.sale' (ofitsiantga alohida beriladi).
   * Ruxsatsiz foydalanuvchi sessiya bor-yo'qligini bilmasligi uchun avval ruxsat tekshiriladi.
   */
  private needForId(sessionId: Id, perm: Permission): Staff {
    if (this.viewer) return this.need(perm)
    const me = this.requireLogin()
    if (this.can(me.role, perm)) return me
    if (this.can(me.role, 'bar.sale')) {
      const s = this.db.get<SessionRow>('SELECT * FROM sessions WHERE id=?', [sessionId])
      if (s && s.kind === 'bar') return me
    }
    return fail(PERMISSION_DENIED)
  }

  /** Rolning samarali ruxsatlari (sozlamadan, har safar yangi o'qiladi — o'zgarish darhol amal qiladi) */
  private can(role: Staff['role'], perm: Permission): boolean {
    return can(role, perm, this.loadSettings().rolePermissions)
  }

  /** O'qish uchun ruxsat: ko'ruvchi kontekstiga ham ochiq (faqat ma'lumot ko'rish metodlarida). */
  private needRead(perm: Permission): Staff {
    if (this.viewer) return this.requireLogin()
    return this.need(perm)
  }

  /** Ko'ruvchi kontekstida yozish/maxsus amallarni rad etish. */
  private noViewer(): void {
    if (this.viewer) fail(VIEW_ONLY_ERROR)
  }

  /** Qulf o'chirilgan bo'lsa — birinchi faol ega avtomatik kiritiladi. */
  private autoLoginIfUnlocked(): Staff | null {
    if (this.viewer || this.terminal) return null
    if (this.loadSettings().lockEnabled) return null
    const r = this.db.get<StaffRow>("SELECT * FROM staff WHERE role='owner' AND active=1 ORDER BY id LIMIT 1")
    if (!r) return null
    this.currentId = r.id
    return toStaff(r)
  }

  private authInfo(s: Staff): { staff: Staff; permissions: Permission[] } {
    if (this.viewer) return { staff: s, permissions: [...VIEWER_PERMISSIONS] }
    return { staff: s, permissions: effectivePermissions(s.role, this.loadSettings().rolePermissions) }
  }

  private roomRow(id: Id): RoomRow {
    const r = this.db.get<RoomRow>('SELECT * FROM rooms WHERE id=? AND deleted=0', [id])
    if (!r) fail('Xona topilmadi')
    return r
  }

  private sessionRow(id: Id): SessionRow {
    const r = this.db.get<SessionRow>('SELECT * FROM sessions WHERE id=?', [id])
    if (!r) fail('Sessiya topilmadi')
    return r
  }

  private openSessionRow(id: Id): SessionRow {
    const r = this.sessionRow(id)
    if (r.status !== 'open') fail('Sessiya yopilgan')
    return r
  }

  private openSessionForRoom(roomId: Id): SessionRow | undefined {
    return this.db.get<SessionRow>("SELECT * FROM sessions WHERE kind='room' AND room_id=? AND status='open'", [roomId])
  }

  /** Faqat xona sessiyasi uchun amallar: bar savdosida tushunarli xato bilan rad etiladi. */
  private requireRoomSession(s: SessionRow, msg: string): SessionRow & { room_id: number } {
    if (s.kind === 'bar' || s.room_id == null) fail(msg)
    return s as SessionRow & { room_id: number }
  }

  /** Mehmon amallari: mehmonning ochiq xona sessiyasi */
  private guestSession(g: GuestRow): SessionRow & { room_id: number } {
    return this.requireRoomSession(this.openSessionRow(g.session_id), BAR_NO_GUESTS)
  }

  private guestRow(id: Id): GuestRow {
    const g = this.db.get<GuestRow>('SELECT * FROM guests WHERE id=?', [id])
    if (!g) fail('Mehmon topilmadi')
    return g
  }

  private activeGuestCount(sessionId: Id): number {
    const r = this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM guests WHERE session_id=? AND state<>'finished'", [sessionId])
    return r?.n ?? 0
  }

  private openInterval(guestId: Id, roomId: Id, rate: number, start: number): void {
    this.db.run('INSERT INTO intervals(guest_id, room_id, rate, start, end) VALUES(?,?,?,?,NULL)', [guestId, roomId, rate, start])
  }

  private closeIntervals(guestId: Id, end: number): void {
    this.db.run('UPDATE intervals SET end=? WHERE guest_id=? AND end IS NULL', [end, guestId])
  }

  private loadGuests(sessionId: Id): Guest[] {
    const gs = this.db.all<GuestRow>('SELECT * FROM guests WHERE session_id=? ORDER BY id', [sessionId])
    const ivs = this.db.all<IntervalRow>(
      'SELECT i.* FROM intervals i JOIN guests g ON g.id=i.guest_id WHERE g.session_id=? ORDER BY i.start, i.id',
      [sessionId]
    )
    return gs.map((g) => ({
      id: g.id,
      sessionId: g.session_id,
      label: g.label,
      state: g.state,
      intervals: ivs.filter((i) => i.guest_id === g.id).map(toInterval),
      paidMinutes: g.paid_minutes ?? 0
    }))
  }

  private staffNames(): Map<Id, string> {
    const m = new Map<Id, string>()
    for (const r of this.db.all<{ id: number; name: string }>('SELECT id, name FROM staff')) m.set(r.id, r.name)
    return m
  }

  /** Sessiyaning to'liq ko'rinishi (hisob-kitob bilan). Yopiq sessiyada `now` = yopilgan vaqt. */
  private view(sessionId: Id, nowArg?: number): SessionView {
    const sr = this.sessionRow(sessionId)
    const now = sr.status === 'closed' && sr.closed_at != null ? sr.closed_at : nowArg ?? this.now()
    let room: Room
    if (sr.kind === 'bar') room = { ...BAR_ROOM }
    else {
      const roomR = this.db.get<RoomRow>('SELECT * FROM rooms WHERE id=?', [sr.room_id])
      if (!roomR) fail('Xona topilmadi')
      room = toRoom(roomR)
    }
    const settings = this.loadSettings()
    const guests = this.loadGuests(sessionId)
    const lines = this.db.all<LineRow>('SELECT * FROM order_lines WHERE session_id=? ORDER BY id', [sessionId]).map(toLine)
    const names = this.staffNames()
    const opts = this.billingOpts(settings)
    const guestViews = guests.map((g) => buildGuestView(g, lines, now, opts))
    const lineViews = lines.map((l) =>
      buildLineView(l, l.providerId != null ? names.get(l.providerId) ?? null : null, names.get(l.createdBy) ?? '')
    )
    // Obsluga: bar savdosida yo'q; yopilgan sessiyada muzlatilgan foiz/summa
    const closed = sr.status === 'closed'
    const pct = sr.kind === 'bar' ? 0 : closed ? sr.service_charge_pct ?? 0 : settings.serviceChargePct
    const totals = computeTotals(guestViews, lineViews, sr.discount, pct)
    const serviceCharge = closed ? sr.service_charge ?? 0 : totals.serviceCharge
    const grandTotal = totals.timeTotal + totals.linesTotal - totals.discount + serviceCharge
    const payments = this.db.all<PaymentRow>('SELECT * FROM payments WHERE session_id=? ORDER BY id', [sessionId]).map(toPayment)
    const paid = payments.reduce((s, p) => s + p.amount, 0)
    return {
      session: toSession(sr),
      room,
      waiterName: sr.waiter_id != null ? names.get(sr.waiter_id) ?? null : null,
      guests: guestViews,
      lines: lineViews,
      computedAt: now,
      timeTotal: totals.timeTotal,
      linesTotal: totals.linesTotal,
      discount: totals.discount,
      serviceChargePct: pct,
      serviceCharge,
      total: grandTotal,
      paid,
      due: Math.max(0, grandTotal - paid),
      payments
    }
  }

  private buildReceipt(sessionId: Id, provisional: { by: Staff } | null = null): ReceiptData {
    const v = this.view(sessionId)
    const sr = this.sessionRow(sessionId)
    const settings = this.loadSettings()
    const names = this.staffNames()
    const labelOf = new Map(v.guests.map((g) => [g.id, g.label]))
    const debtRow = this.db.get<DebtRow>(`${DEBT_SELECT} WHERE d.session_id=? ORDER BY d.id LIMIT 1`, [sessionId])
    // Bir xil usuldagi to'lovlarni birlashtiramiz
    const byMethod = new Map<PayMethod, number>()
    for (const p of v.payments) byMethod.set(p.method, (byMethod.get(p.method) ?? 0) + p.amount)
    return {
      settings: settings.receipt,
      instagram: settings.instagram,
      // Oraliq chekda raqam YO'Q (chek raqami faqat to'lovda beriladi)
      receiptNo: provisional ? 0 : sr.receipt_no ?? 0,
      roomName: v.room.name,
      openedAt: sr.opened_at,
      closedAt: sr.closed_at ?? v.computedAt,
      cashier: provisional ? provisional.by.name : names.get(sr.closed_by ?? sr.opened_by) ?? '',
      guests: v.guests.map((g) => ({ label: g.label, elapsedMs: g.elapsedMs, timeAmount: g.timeAmount })),
      lines: v.lines
        .filter((l) => l.activeQty > 0)
        .map((l) => ({
          name: l.name,
          qty: l.activeQty,
          unitPrice: l.unitPrice,
          amount: l.amount,
          guestLabel: l.guestId != null ? labelOf.get(l.guestId) ?? null : null,
          providerName: l.providerName
        })),
      timeTotal: v.timeTotal,
      linesTotal: v.linesTotal,
      discount: v.discount,
      serviceCharge: { pct: v.serviceChargePct, amount: v.serviceCharge },
      total: v.total,
      payments: Array.from(byMethod, ([method, amount]) => ({ method, amount })),
      debtor: debtRow
        ? { debtorId: debtRow.debtor_id ?? null, name: debtRow.debtor_name ?? debtRow.customer_name, phone: debtRow.debtor_phone ?? debtRow.phone }
        : null,
      provisional: !!provisional
    }
  }

  private addStockMove(productId: Id, delta: number, reason: string, lineId: Id | null, by: Id | null): void {
    this.db.run('INSERT INTO stock_moves(product_id, delta, reason, line_id, at, by) VALUES(?,?,?,?,?,?)', [
      productId, delta, reason, lineId, this.now(), by
    ])
  }

  // ───── Oshxona cheklari ─────
  /** Chop etish navbati (ketma-ket; amal javobini kutdirmaydi). Testlar: `await svc.flushKitchenPrints()` */
  private kitchenQueue: Promise<unknown> = Promise.resolve()

  /** Xodim yorlig'i chek uchun: "Sardor (Ofitsiant)" */
  private staffLabel(st: Staff): string {
    return `${st.name} (${ROLE_LABELS[st.role] ?? st.role})`
  }

  /** Oshxona cheki uchun xona nomi (xonasiz bar savdosi — "Bar") */
  private sessionRoomName(sessionId: Id): string {
    const r = this.db.get<{ kind: SessionKind; name: string | null }>(
      'SELECT s.kind, rm.name FROM sessions s LEFT JOIN rooms rm ON rm.id=s.room_id WHERE s.id=?',
      [sessionId]
    )
    return !r || r.kind === 'bar' ? BAR_ROOM.name : r.name ?? ''
  }

  /** Oshxona cheki jurnaliga yozuv (tranzaksiya ichida). Qaytaradi: buyurtma № */
  private insertKitchenTicket(sessionId: Id, kind: KitchenTicketData['kind'], items: KitchenTicketData['items'], by: Id, at: number): number {
    return this.db.insert('INSERT INTO kitchen_tickets(session_id, kind, items, at, by, printed, error) VALUES(?,?,?,?,?,0,NULL)', [
      sessionId, kind, JSON.stringify(items), at, by
    ])
  }

  /**
   * Oshxona chekini oshxona printeriga yuborish (host.printReceipt, printer/qog'oz — settings.kitchen).
   * Xato amalni bekor qilmaydi: jurnalga (kitchen_tickets.error) yoziladi va log qilinadi; keyin kitchen.reprint.
   * Natija: xato matni yoki null.
   */
  private printKitchenTicket(ticketId: number, settings: AppSettings, data: KitchenTicketData): Promise<string | null> {
    const job = async (): Promise<string | null> => {
      if (!this.host.printReceipt) return null
      let error: string | null = null
      try {
        const html = renderKitchenHtml({ ...data, paperWidth: settings.kitchen.paperWidth })
        await this.host.printReceipt(html, { ...settings.receipt, printerName: settings.kitchen.printerName, paperWidth: settings.kitchen.paperWidth })
      } catch (e) {
        error = (e instanceof Error ? e.message : String(e)) || 'Chop etishda xato'
        console.warn(`[oshxona] chek №${ticketId} chop etilmadi: ${error}`)
      }
      try {
        this.db.run('UPDATE kitchen_tickets SET printed=?, error=? WHERE id=?', [error ? 0 : 1, error ? error.slice(0, 300) : null, ticketId])
      } catch {
        /* baza yopilgan/almashtirilgan bo'lishi mumkin */
      }
      return error
    }
    const p = this.kitchenQueue.then(job, job)
    this.kitchenQueue = p.catch(() => undefined)
    return p
  }

  /** Navbatdagi oshxona cheklari tugashini kutish (testlar va yopishdan oldin). */
  async flushKitchenPrints(): Promise<void> {
    await this.kitchenQueue
  }

  /** Oshxona cheklari jurnali (testlar/diagnostika uchun). */
  listKitchenTickets(sessionId: Id): { id: number; kind: string; items: KitchenTicketData['items']; printed: boolean; error: string | null }[] {
    return this.db
      .all<{ id: number; kind: string; items: string; printed: number; error: string | null }>(
        'SELECT id, kind, items, printed, error FROM kitchen_tickets WHERE session_id=? ORDER BY id',
        [sessionId]
      )
      .map((r) => ({ id: r.id, kind: r.kind, items: JSON.parse(r.items) as KitchenTicketData['items'], printed: !!r.printed, error: r.error }))
  }

  /** Standart xonalar, kategoriyalar, mahsulotlar, xizmatlar (faqat bo'sh bazaga). */
  private seedDefaults(): void {
    const has = this.db.get<{ n: number }>('SELECT (SELECT COUNT(*) FROM rooms) + (SELECT COUNT(*) FROM categories) + (SELECT COUNT(*) FROM services) AS n')
    if ((has?.n ?? 0) > 0) return
    this.db.tx(() => {
      const rooms: [string, number, number][] = [
        ['Sauna 1', 50_000, 6],
        ['Sauna 2', 60_000, 8],
        ['VIP xona', 100_000, 10]
      ]
      rooms.forEach(([name, price, cap], i) =>
        this.db.run('INSERT INTO rooms(name, price_per_hour, capacity, active, sort_order) VALUES(?,?,?,1,?)', [name, price, cap, i + 1])
      )
      const cats: [string, [string, number, number][]][] = [
        ['Ichimliklar', [['Suv 0.5 L', 5_000, 48], ['Coca-Cola 1 L', 15_000, 24], ['Sharbat 1 L', 18_000, 12], ['Pivo 0.5 L', 20_000, 24]]],
        ['Choy va qahva', [['Ko‘k choy (choynak)', 10_000, 0], ['Qora choy (choynak)', 10_000, 0], ['Qahva', 15_000, 0]]],
        ['Taomlar', [['Shashlik', 25_000, 0], ['Non', 4_000, 0], ['Salat', 20_000, 0]]],
        ['Gazaklar', [['Chips', 12_000, 20], ['Yong‘oq', 15_000, 20], ['Pista', 25_000, 10]]]
      ]
      cats.forEach(([cat, products], i) => {
        const catId = this.db.insert('INSERT INTO categories(name, sort_order) VALUES(?,?)', [cat, i + 1])
        for (const [name, price, stock] of products) {
          const track = stock > 0 ? 1 : 0
          this.db.run(
            'INSERT INTO products(category_id, name, price, stock, track_stock, low_stock_at, active) VALUES(?,?,?,?,?,?,1)',
            [catId, name, price, stock, track, track ? 5 : 0]
          )
        }
      })
      const services: [string, number, number | null][] = [
        ['Klassik massaj', 150_000, 60],
        ['Peeling', 80_000, 30],
        ['Supurgi (venik)', 30_000, null]
      ]
      for (const [name, price, dur] of services)
        this.db.run('INSERT INTO services(name, price, duration_min, active) VALUES(?,?,?,1)', [name, price, dur])
    })
  }

  /** Biznes nomi (LAN e'lon / hello uchun; maxfiy emas). */
  businessName(): string {
    return this.loadSettings().receipt.businessName || 'Delfin Sauna'
  }

  /** Interfeys rejimi (Electron oyna foni uchun; ruxsat talab qilinmaydi — maxfiy emas). */
  currentTheme(): AppSettings['theme'] {
    return this.loadSettings().theme
  }

  // ═════════════ Zaxira (to'g'ridan-to'g'ri, testlar va host uchun) ═════════════
  /** Bazaning to'liq nusxasi (sql.js eksport baytlari). */
  exportBytes(): Uint8Array {
    return this.db.export()
  }

  /** Bazani zaxiradan tiklash. Joriy foydalanuvchi chiqariladi. */
  async restoreBytes(bytes: Uint8Array): Promise<void> {
    await this.db.replace(bytes)
    this.currentId = null
    this.loginFails.clear()
  }

  // ═════════════ AUTH ═════════════
  auth: PosApi['auth'] = {
    listLoginStaff: async () =>
      this.db
        .all<StaffRow>("SELECT * FROM staff WHERE active=1 ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'cashier' THEN 2 ELSE 3 END, name")
        .map(toStaff),

    login: async (staffId, pin) => {
      this.noViewer()
      const now = this.now()
      const r = isInt(staffId) ? this.staffRow(staffId) : undefined
      if (!r) fail('Xodim topilmadi')
      if (!r.active) fail('Xodim faol emas')
      const lock = this.loginFails.get(r.id)
      if (lock && lock.until > now) fail(`Juda ko'p noto'g'ri urinish. ${Math.ceil((lock.until - now) / 1000)} soniyadan keyin qayta urinib ko'ring`)
      if (typeof pin !== 'string' || !verifyPin(pin, r.pin_hash)) {
        const count = (lock && lock.until <= now && lock.until > 0 ? 0 : lock?.count ?? 0) + 1
        this.loginFails.set(r.id, { count, until: count >= MAX_LOGIN_FAILS ? now + LOGIN_LOCK_MS : 0 })
        fail("PIN noto'g'ri")
      }
      this.loginFails.delete(r.id)
      this.currentId = r.id
      return this.authInfo(toStaff(r))
    },

    logout: async () => {
      this.noViewer()
      this.currentId = null
    },

    current: async () => {
      const s = this.me() ?? this.autoLoginIfUnlocked()
      return s ? this.authInfo(s) : null
    },

    needsSetup: async () => (this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM staff')?.n ?? 0) === 0,

    setupOwner: async (name, pin, businessName) => {
      this.noViewer()
      if (!(await this.auth.needsSetup())) fail("Dastur allaqachon sozlangan")
      const n = reqText(name, 'Ismni kiriting', 60)
      if (!isValidPin(pin)) fail("PIN 4–8 ta raqamdan iborat bo'lishi kerak")
      const biz = reqText(businessName, 'Biznes nomini kiriting', 100)
      const id = this.db.tx(() => {
        const sid = this.db.insert('INSERT INTO staff(name, role, pin_hash, active, is_provider, is_waiter, commission_pct, created_at) VALUES(?,?,?,1,0,0,0,?)', [
          n, 'owner', hashPin(pin), this.now()
        ])
        const s = this.loadSettings()
        s.receipt.businessName = biz
        this.storeSettings(s)
        this.seedDefaults()
        return sid
      })
      this.currentId = id
    }
  }

  // ═════════════ ROOMS ═════════════
  rooms: PosApi['rooms'] = {
    board: async () => {
      this.requireLogin()
      const now = this.now()
      const rooms = this.db.all<RoomRow>(
        `SELECT * FROM rooms r WHERE (r.deleted=0 AND r.active=1)
           OR EXISTS (SELECT 1 FROM sessions s WHERE s.kind='room' AND s.room_id=r.id AND s.status='open')
         ORDER BY r.sort_order, r.id`
      )
      return rooms.map((r): RoomCard => {
        const s = this.openSessionForRoom(r.id)
        const view = s ? this.view(s.id, now) : null
        return {
          room: toRoom(r),
          session: view,
          guestsActive: view ? view.guests.filter((g) => g.state !== 'finished').length : 0,
          currentTotal: view ? view.total : 0
        }
      })
    },

    list: async () => {
      this.requireLogin()
      return this.db.all<RoomRow>('SELECT * FROM rooms WHERE deleted=0 ORDER BY sort_order, id').map(toRoom)
    },

    save: async (room) => {
      this.need('settings.manage')
      const name = reqText(room.name, 'Xona nomini kiriting', 60)
      const price = reqInt(room.pricePerHour, "Narx 0 yoki musbat butun son bo'lishi kerak", 0, 100_000_000)
      const cap = reqInt(room.capacity, "Sig'im 1 dan 100 gacha bo'lishi kerak", 1, 100)
      if (room.id != null) {
        const cur = this.roomRow(room.id)
        const active = bool(room.active, !!cur.active)
        const sortOrder = room.sortOrder === undefined ? cur.sort_order : reqInt(room.sortOrder, "Tartib raqami noto'g'ri", -1_000_000, 1_000_000)
        const open = this.openSessionForRoom(cur.id)
        if (open) {
          if (!active) fail("Xonada ochiq sessiya bor — avval uni yoping")
          const n = this.activeGuestCount(open.id)
          if (cap < n) fail(`Xonada hozir ${n} mehmon bor — sig'im undan kam bo'lmasligi kerak`)
        }
        this.db.tx(() =>
          this.db.run('UPDATE rooms SET name=?, price_per_hour=?, capacity=?, active=?, sort_order=? WHERE id=?', [
            name, price, cap, b2i(active), sortOrder, cur.id
          ])
        )
        return toRoom(this.roomRow(cur.id))
      }
      const maxSort = this.db.get<{ m: number | null }>('SELECT MAX(sort_order) AS m FROM rooms WHERE deleted=0')?.m ?? 0
      const sortOrder = room.sortOrder === undefined ? (maxSort ?? 0) + 1 : reqInt(room.sortOrder, "Tartib raqami noto'g'ri", -1_000_000, 1_000_000)
      const id = this.db.tx(() =>
        this.db.insert('INSERT INTO rooms(name, price_per_hour, capacity, active, sort_order) VALUES(?,?,?,?,?)', [
          name, price, cap, b2i(bool(room.active, true)), sortOrder
        ])
      )
      return toRoom(this.roomRow(id))
    },

    remove: async (id) => {
      this.need('settings.manage')
      const r = this.roomRow(id)
      if (this.openSessionForRoom(r.id)) fail("Xonada ochiq sessiya bor — avval uni yoping")
      this.db.tx(() => this.db.run('UPDATE rooms SET deleted=1, active=0 WHERE id=?', [r.id]))
    }
  }

  // ═════════════ SESSIONS ═════════════
  sessions: PosApi['sessions'] = {
    soldItems: async (range, staffId) => {
      this.needRead('history.view')
      const { from, to } = this.checkRange(range)
      if (staffId !== null && !isInt(staffId)) fail('Xodim noto\'g\'ri')
      const rows = this.db.all<
        LineRow & { receipt_no: number | null; kind_s: string; room_name: string | null; staff_name: string | null; waiter_name: string | null }
      >(
        `SELECT l.*, s.receipt_no, s.kind AS kind_s, rm.name AS room_name, cb.name AS staff_name, w.name AS waiter_name
         FROM order_lines l JOIN sessions s ON s.id=l.session_id
         LEFT JOIN rooms rm ON rm.id=s.room_id LEFT JOIN staff cb ON cb.id=l.created_by LEFT JOIN staff w ON w.id=l.waiter_id
         WHERE s.status='closed' AND s.cancelled=0 AND s.closed_at>=? AND s.closed_at<?
           ${staffId === null ? '' : 'AND l.created_by=?'}
         ORDER BY l.created_at DESC, l.id DESC`,
        staffId === null ? [from, to] : [from, to, staffId]
      )
      return rows.map(
        (l): SoldItemRow => ({
          lineId: l.id,
          at: l.created_at,
          sessionId: l.session_id,
          receiptNo: l.receipt_no ?? null,
          roomName: l.kind_s === 'bar' ? BAR_ROOM.name : l.room_name ?? '',
          name: l.name,
          kind: l.kind,
          department: l.kind === 'product' ? (l.department === 'kitchen' ? 'kitchen' : 'bar') : null,
          qty: l.qty,
          returnedQty: l.returned_qty,
          unitPrice: l.unit_price,
          amount: (l.qty - l.returned_qty) * l.unit_price,
          staffId: l.created_by,
          staffName: l.staff_name ?? '',
          waiterName: l.waiter_id == null ? null : l.waiter_name ?? ''
        })
      )
    },

    open: async (roomId, guestCount, paidMinutes, waiterId) => {
      const me = this.need('session.open')
      const room = this.roomRow(roomId)
      if (!room.active) fail('Xona faol emas')
      if (this.openSessionForRoom(room.id)) fail('Xona band')
      if (!isInt(guestCount) || guestCount < 1) fail("Mehmonlar soni kamida 1 bo'lishi kerak")
      if (guestCount > room.capacity) fail(`Xona sig'imi ${room.capacity} kishi`)
      const paid = reqMinutes(paidMinutes, 'Olingan vaqt')
      const now = this.now()
      // 2.0.3: har bir xonaga bitta ofitsiant biriktiriladi (ochganda tanlanadi). 'waiter' roli ochsa — o'ziga biriktiriladi.
      const wRow = me.role === 'waiter' ? this.staffRow(me.id) : waiterId != null ? this.waiterRow(waiterId) : null
      const id = this.db.tx(() => {
        const sid = this.db.insert(
          "INSERT INTO sessions(kind, room_id, status, opened_at, opened_by, waiter_id, waiter_pct) VALUES('room', ?, 'open', ?, ?, ?, ?)",
          [room.id, now, me.id, wRow ? wRow.id : null, wRow ? wRow.commission_pct ?? 0 : 0]
        )
        for (let i = 1; i <= guestCount; i++) {
          const gid = this.db.insert("INSERT INTO guests(session_id, label, state, paid_minutes) VALUES(?, ?, 'running', ?)", [
            sid, `Mehmon ${i}`, paid
          ])
          this.openInterval(gid, room.id, room.price_per_hour, now)
        }
        return sid
      })
      return this.view(id)
    },

    get: async (sessionId) => {
      this.requireLogin()
      return this.view(sessionId)
    },

    detail: async (sessionId) => {
      this.needRead('history.view')
      return this.sessionDetail(sessionId)
    },

    addGuest: async (sessionId, paidMinutes) => {
      this.need('session.manage')
      const s = this.requireRoomSession(this.openSessionRow(sessionId), "Bar savdosiga mehmon qo'shib bo'lmaydi")
      const paid = reqMinutes(paidMinutes, 'Olingan vaqt')
      const room = this.roomRow(s.room_id)
      const n = this.activeGuestCount(s.id)
      if (n + 1 > room.capacity) fail(`Xona sig'imi ${room.capacity} kishi`)
      const total = this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM guests WHERE session_id=?', [s.id])?.n ?? 0
      const now = this.now()
      this.db.tx(() => {
        const gid = this.db.insert("INSERT INTO guests(session_id, label, state, paid_minutes) VALUES(?, ?, 'running', ?)", [
          s.id, `Mehmon ${total + 1}`, paid
        ])
        this.openInterval(gid, room.id, room.price_per_hour, now)
      })
      return this.view(s.id)
    },

    extendGuest: async (guestId, minutes) => {
      this.need('session.manage')
      const g = this.guestRow(guestId)
      this.guestSession(g)
      const add = reqMinutes(minutes, "Qo'shiladigan vaqt")
      if (g.state === 'finished') fail('Mehmon chiqib ketgan — avval vaqtini davom ettiring')
      this.db.tx(() => this.db.run('UPDATE guests SET paid_minutes=paid_minutes+? WHERE id=?', [add, g.id]))
      return this.view(g.session_id)
    },

    extendAll: async (sessionId, minutes) => {
      this.need('session.manage')
      const s = this.requireRoomSession(this.openSessionRow(sessionId), BAR_NO_TIME)
      const add = reqMinutes(minutes, "Qo'shiladigan vaqt")
      if (this.activeGuestCount(s.id) === 0) fail("Sessiyada faol mehmon yo'q")
      this.db.tx(() =>
        this.db.run("UPDATE guests SET paid_minutes=paid_minutes+? WHERE session_id=? AND state<>'finished'", [add, s.id])
      )
      return this.view(s.id)
    },

    guestPause: async (guestId) => {
      this.need('session.manage')
      const g = this.guestRow(guestId)
      this.guestSession(g)
      if (g.state !== 'running') fail(g.state === 'paused' ? 'Mehmon vaqti allaqachon to‘xtatilgan' : 'Mehmon chiqib ketgan')
      const now = this.now()
      this.db.tx(() => {
        this.closeIntervals(g.id, now)
        this.db.run("UPDATE guests SET state='paused' WHERE id=?", [g.id])
      })
      return this.view(g.session_id)
    },

    guestResume: async (guestId) => {
      this.need('session.manage')
      const g = this.guestRow(guestId)
      const s = this.guestSession(g)
      if (g.state === 'running') fail('Mehmon vaqti allaqachon ishlayapti')
      const room = this.roomRow(s.room_id)
      if (g.state === 'finished' && this.activeGuestCount(s.id) + 1 > room.capacity) fail(`Xona sig'imi ${room.capacity} kishi`)
      const now = this.now()
      this.db.tx(() => {
        this.closeIntervals(g.id, now) // xavfsizlik uchun (ochiq oraliq bo'lmasligi kerak)
        this.openInterval(g.id, room.id, room.price_per_hour, now)
        this.db.run("UPDATE guests SET state='running' WHERE id=?", [g.id])
      })
      return this.view(s.id)
    },

    guestFinish: async (guestId) => {
      this.need('session.manage')
      const g = this.guestRow(guestId)
      this.guestSession(g)
      if (g.state === 'finished') fail('Mehmon allaqachon chiqib ketgan')
      const now = this.now()
      this.db.tx(() => {
        this.closeIntervals(g.id, now)
        this.db.run("UPDATE guests SET state='finished' WHERE id=?", [g.id])
      })
      return this.view(g.session_id)
    },

    renameGuest: async (guestId, label) => {
      this.need('session.manage')
      const g = this.guestRow(guestId)
      this.guestSession(g)
      const l = reqText(label, 'Mehmon nomini kiriting', 40)
      this.db.tx(() => this.db.run('UPDATE guests SET label=? WHERE id=?', [l, g.id]))
      return this.view(g.session_id)
    },

    moveRoom: async (sessionId, newRoomId) => {
      this.need('session.manage')
      const s = this.requireRoomSession(this.openSessionRow(sessionId), "Bar savdosini xonaga o'tkazib bo'lmaydi")
      const target = this.roomRow(newRoomId)
      if (target.id === s.room_id) fail('Mehmonlar allaqachon shu xonada')
      if (!target.active) fail('Xona faol emas')
      if (this.openSessionForRoom(target.id)) fail('Xona band')
      const n = this.activeGuestCount(s.id)
      if (n > target.capacity) fail(`Xona sig'imi ${target.capacity} kishi, mehmonlar esa ${n} kishi`)
      const now = this.now()
      this.db.tx(() => {
        const running = this.db.all<GuestRow>("SELECT * FROM guests WHERE session_id=? AND state='running'", [s.id])
        for (const g of running) {
          this.closeIntervals(g.id, now)
          this.openInterval(g.id, target.id, target.price_per_hour, now)
        }
        // Pauzadagi mehmonlar: qolgan oldindan olingan vaqti yangi xona narxida hisoblansin —
        // yangi narx bilan 0 uzunlikdagi interval (billing qoldiqni oxirgi interval tarifi bilan hisoblaydi)
        const paused = this.db.all<GuestRow>("SELECT * FROM guests WHERE session_id=? AND state='paused'", [s.id])
        for (const g of paused) {
          this.openInterval(g.id, target.id, target.price_per_hour, now)
          this.closeIntervals(g.id, now)
        }
        this.db.run('UPDATE sessions SET room_id=? WHERE id=?', [target.id, s.id])
      })
      return this.view(s.id)
    },

    setDiscount: async (sessionId, amount) => {
      const me = this.need('discount.apply')
      const s = this.openSessionRow(sessionId)
      reqInt(amount, "Chegirma 0 yoki musbat butun son bo'lishi kerak", 0)
      const v = this.view(s.id)
      if (amount > v.timeTotal + v.linesTotal) fail('Chegirma jami summadan oshmasligi kerak')
      this.db.tx(() =>
        this.db.run('UPDATE sessions SET discount=?, discount_by=?, discount_at=? WHERE id=?', [amount, amount > 0 ? me.id : null, amount > 0 ? this.now() : null, s.id])
      )
      return this.view(s.id)
    },

    stopAll: async (sessionId) => {
      this.need('session.manage')
      const s = this.openSessionRow(sessionId)
      const now = this.now()
      this.db.tx(() => {
        this.db.run(
          'UPDATE intervals SET end=? WHERE end IS NULL AND guest_id IN (SELECT id FROM guests WHERE session_id=?)',
          [now, s.id]
        )
        this.db.run("UPDATE guests SET state='finished' WHERE session_id=? AND state<>'finished'", [s.id])
      })
      return this.view(s.id)
    },

    setWaiter: async (sessionId, waiterId) => {
      const me = this.need('session.manage')
      if (me.role === 'waiter') fail("Ofitsiantni almashtirish uchun ruxsatingiz yo'q")
      const s = this.requireRoomSession(this.openSessionRow(sessionId), "Bar savdosiga ofitsiant biriktirib bo'lmaydi")
      const w = waiterId == null ? null : this.waiterRow(waiterId)
      this.db.tx(() =>
        this.db.run('UPDATE sessions SET waiter_id=?, waiter_pct=? WHERE id=?', [w ? w.id : null, w ? w.commission_pct ?? 0 : 0, s.id])
      )
      return this.view(s.id)
    },

    cancel: async (sessionId) => {
      const me = this.needForId(sessionId, 'session.manage')
      const s = this.openSessionRow(sessionId)
      const v = this.view(s.id)
      if (v.lines.some((l) => l.activeQty > 0)) fail("Sessiyada buyurtmalar bor — bekor qilib bo'lmaydi")
      if (v.payments.length > 0) fail("Sessiyada to'lovlar bor — bekor qilib bo'lmaydi")
      // Oldindan olingan vaqt darhol hisoblanadi, shuning uchun "vaqt o'tganmi" bo'yicha tekshiramiz
      if (v.guests.some((g) => g.elapsedMs >= CANCEL_FREE_MS) && !this.can(me.role, 'discount.apply'))
        fail('Vaqt hisoblangan — bekor qilish uchun administrator ruxsati kerak')
      const now = this.now()
      this.db.tx(() => {
        this.db.run(
          'UPDATE intervals SET end=? WHERE end IS NULL AND guest_id IN (SELECT id FROM guests WHERE session_id=?)',
          [now, s.id]
        )
        this.db.run("UPDATE guests SET state='finished' WHERE session_id=?", [s.id])
        this.db.run("UPDATE sessions SET status='closed', cancelled=1, closed_at=?, closed_by=? WHERE id=?", [now, me.id, s.id])
      })
    },

    void: async (sessionId, password, reason) => {
      const me = this.need('history.view')
      this.checkVoidPassword(password)
      const s = this.sessionRow(sessionId)
      if (s.status !== 'closed' || s.cancelled) fail("Faqat yopilgan va bekor qilinmagan hisobni bekor qilish mumkin")
      const why = typeof reason === 'string' ? reason.trim().slice(0, 200) : ''
      const debts = this.db.all<DebtRow>('SELECT * FROM debts WHERE session_id=?', [s.id])
      for (const d of debts) {
        const n = this.db.get<{ c: number }>('SELECT COUNT(*) AS c FROM debt_payments WHERE debt_id=?', [d.id])?.c ?? 0
        if (n > 0) fail("Bu hisobdagi qarz qisman to'langan — bekor qilib bo'lmaydi")
      }
      const pays = this.db.all<PaymentRow>('SELECT * FROM payments WHERE session_id=?', [s.id])
      const refund = pays.filter((p) => p.method !== 'debt').reduce((a, p) => a + p.amount, 0)
      const now = this.now()
      this.db.tx(() => {
        // Sotilgan (qaytarilmagan) mahsulotlar omborga qaytadi
        const rows = this.db.all<LineRow>("SELECT * FROM order_lines WHERE session_id=? AND kind='product'", [s.id])
        for (const l of rows) {
          const q = l.qty - l.returned_qty
          if (q <= 0) continue
          const p = this.db.get<ProductRow>('SELECT * FROM products WHERE id=?', [l.ref_id])
          if (p && p.track_stock) {
            this.db.run('UPDATE products SET stock=stock+? WHERE id=?', [q, p.id])
            this.addStockMove(p.id, q, 'Hisob bekor qilindi' + (why ? ': ' + why : ''), l.id, me.id)
          }
        }
        this.db.run('DELETE FROM debts WHERE session_id=?', [s.id])
        this.db.run('UPDATE sessions SET cancelled=1, voided_at=?, voided_by=?, void_reason=?, void_refund=? WHERE id=?', [now, me.id, why, refund, s.id])
      })
    },

    voided: async (range) => {
      this.needRead('history.view')
      const { from, to } = this.checkRange(range)
      const rows = this.db.all<SessionRow & { room_name: string | null; by_name: string | null; voided_at: number; void_reason: string; void_refund: number }>(
        `SELECT s.*, r.name AS room_name, st.name AS by_name FROM sessions s
         LEFT JOIN rooms r ON r.id=s.room_id LEFT JOIN staff st ON st.id=s.voided_by
         WHERE s.voided_at IS NOT NULL AND s.voided_at>=? AND s.voided_at<? ORDER BY s.voided_at DESC`,
        [from, to]
      )
      return rows.map((s): VoidedSessionRow => {
        const pays = this.db.all<PaymentRow>('SELECT * FROM payments WHERE session_id=? ORDER BY id', [s.id])
        const names: Record<string, string> = { cash: 'Naqd', card: 'Click', terminal: 'Terminal', debt: 'Qarz' }
        return {
          sessionId: s.id,
          receiptNo: s.receipt_no ?? null,
          roomName: s.kind === 'bar' ? BAR_ROOM.name : s.room_name ?? '',
          closedAt: s.closed_at ?? 0,
          voidedAt: s.voided_at,
          voidedBy: s.by_name ?? '',
          reason: s.void_reason,
          total: s.total ?? 0,
          refund: s.void_refund,
          paymentMethods: pays.map((p) => names[p.method] || p.method).join(', ') || '—'
        }
      })
    },

    changePayments: async (sessionId, payments, note) => {
      const me = this.need('payment.edit')
      this.noViewer()
      const s = this.sessionRow(sessionId)
      if (s.status !== 'closed') fail("Faqat yopilgan (to'langan) savdoning to'lovini o'zgartirish mumkin")
      if (s.cancelled) fail('Hisob bekor qilingan')
      const reason = typeof note === 'string' ? note.trim() : ''
      if (reason.length > 200) fail("Izoh juda uzun (ko'pi bilan 200 belgi)")
      if (!Array.isArray(payments)) fail("To'lov ma'lumotlari noto'g'ri")
      const old = this.db.all<PaymentRow>('SELECT * FROM payments WHERE session_id=? ORDER BY id', [s.id])
      const oldPaid = old.filter((p) => p.method !== 'debt')
      const paidTotal = oldPaid.reduce((a, p) => a + p.amount, 0)
      if (paidTotal <= 0) fail("Bu savdoda o'zgartiriladigan to'lov yo'q (hammasi qarzga yozilgan)")
      const merged = new Map<PayMethod, number>()
      for (const p of payments as PaymentInput[]) {
        if (!p || !DEBT_PAY_METHODS.includes(p.method as DebtPayMethod)) fail("To'lov usuli naqd, Click yoki terminal bo'lishi kerak (qarz qismi o'zgarmaydi)")
        if (!isInt(p.amount) || p.amount < 0) fail("To'lov summasi musbat butun son bo'lishi kerak")
        if (p.amount > 0) merged.set(p.method, (merged.get(p.method) ?? 0) + p.amount)
      }
      const sum = Array.from(merged.values()).reduce((a, b) => a + b, 0)
      if (sum !== paidTotal) fail(`To'lovlar yig'indisi ${paidTotal} bo'lishi kerak (kiritildi: ${sum})`)
      const norm = (list: { method: PayMethod; amount: number }[]) =>
        DEBT_PAY_METHODS.map((m) => `${m}:${list.filter((p) => p.method === m).reduce((a, p) => a + p.amount, 0)}`).join('|')
      const after = DEBT_PAY_METHODS.filter((m) => merged.has(m)).map((m) => ({ method: m as PayMethod, amount: merged.get(m)! }))
      const before = DEBT_PAY_METHODS.map((m) => ({ method: m as PayMethod, amount: oldPaid.filter((p) => p.method === m).reduce((a, p) => a + p.amount, 0) })).filter((p) => p.amount > 0)
      if (norm(before) === norm(after)) fail("To'lov o'zgarmagan")
      const now = this.now()
      // To'lov vaqti va qabul qilgan xodim saqlanadi (savdo shu smenada qoladi); faqat usul va summa almashadi
      const at = Math.min(...oldPaid.map((p) => p.at))
      const by = oldPaid[0].by
      this.db.tx(() => {
        this.db.run("DELETE FROM payments WHERE session_id=? AND method<>'debt'", [s.id])
        for (const p of after) this.db.insert('INSERT INTO payments(session_id, method, amount, at, by) VALUES(?,?,?,?,?)', [s.id, p.method, p.amount, at, by])
        this.db.insert('INSERT INTO payment_changes(session_id, at, by, note, before_json, after_json) VALUES(?,?,?,?,?,?)', [
          s.id, now, me.id, reason, JSON.stringify(before), JSON.stringify(after)
        ])
      })
      return this.sessionDetail(s.id)
    },

    setVoidPassword: async (current, next) => {
      this.need('voidpass.manage')
      this.checkVoidPassword(current)
      if (typeof next !== 'string' || next.length < 1 || next.length > 32) fail("Yangi parol 1 dan 32 belgigacha bo'lishi kerak")
      this.db.tx(() =>
        this.db.run("INSERT INTO kv(key, value) VALUES('voidPass', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [hashPin(next)])
      )
    }
  }

  /** Sessiya tafsiloti (ruxsat tekshiruvisiz — sessions.detail va changePayments ishlatadi) */
  private sessionDetail(sessionId: Id): SessionDetail {
    const sr = this.sessionRow(sessionId)
    const view = this.view(sr.id)
    const names = this.staffNames()
    const returns = this.db
      .all<{ line_id: number; name: string; qty: number; reason: string; at: number; by: number }>(
        `SELECT r.line_id, l.name, r.qty, r.reason, r.at, r.by FROM returns r JOIN order_lines l ON l.id=r.line_id
         WHERE r.session_id=? ORDER BY r.at, r.id`,
        [sr.id]
      )
      .map((r) => ({ lineId: r.line_id, name: r.name, qty: r.qty, reason: r.reason, at: r.at, byName: names.get(r.by) ?? '' }))
    return {
      view,
      receiptNo: sr.receipt_no ?? null,
      openedBy: names.get(sr.opened_by) ?? '',
      cashier: sr.closed_by != null ? names.get(sr.closed_by) ?? null : null,
      discountBy: (() => {
        const r = this.db.get<{ discount_by: number | null; discount_at: number | null }>('SELECT discount_by, discount_at FROM sessions WHERE id=?', [sr.id])
        return r && r.discount_by != null && r.discount_at != null ? { name: names.get(r.discount_by) ?? '', at: r.discount_at } : null
      })(),
      returns,
      paymentChanges: this.db
        .all<{ at: number; by: number; note: string; before_json: string; after_json: string }>(
          'SELECT at, by, note, before_json, after_json FROM payment_changes WHERE session_id=? ORDER BY at, id',
          [sr.id]
        )
        .map((c) => ({
          at: c.at, byName: names.get(c.by) ?? '', note: c.note,
          before: JSON.parse(c.before_json) as { method: PayMethod; amount: number }[],
          after: JSON.parse(c.after_json) as { method: PayMethod; amount: number }[]
        }))
    }
  }

  private voidFails: number[] = []
  /** Bekor qilish parolini tekshirish (standart "2"); 5 marta xato — 1 daqiqa to'siq */
  private checkVoidPassword(pw: unknown): void {
    const now = this.now()
    this.voidFails = this.voidFails.filter((t) => now - t < 60_000)
    if (this.voidFails.length >= 5) fail("Parol ko'p marta noto'g'ri kiritildi — 1 daqiqadan keyin urinib ko'ring")
    const row = this.db.get<{ value: string }>("SELECT value FROM kv WHERE key='voidPass'")
    const ok = typeof pw === 'string' && (row ? verifyPin(pw, row.value) : pw === '2')
    if (!ok) {
      this.voidFails.push(now)
      fail("Bekor qilish paroli noto'g'ri")
    }
  }

  // ═════════════ LINES ═════════════
  /**
   * Mahsulot(lar)ni qo'shish — bitta tranzaksiya (ombor hammasi uchun oldindan tekshiriladi).
   * Ofitsiant: joriy xodim isWaiter bo'lsa — u o'zi (parametr e'tiborsiz); aks holda `waiterId` (faol ofitsiant) yoki null.
   * Bar savdosida ofitsiant yo'q. Oshxona mahsulotlari bo'lsa — bitta oshxona cheki (autoPrint yoqilgan bo'lsa).
   */
  private addItems(sessionId: Id, rawItems: unknown, guestId: Id | null, waiterId: Id | null | undefined): SessionView {
    const me = this.needForId(sessionId, 'line.add')
    const s = this.openSessionRow(sessionId)
    if (!Array.isArray(rawItems) || rawItems.length === 0) fail('Hech qanday mahsulot tanlanmagan')
    if (rawItems.length > MAX_ADD_ITEMS) fail(`Bir martada ko'pi bilan ${MAX_ADD_ITEMS} xil mahsulot qo'shish mumkin`)
    const wanted = new Map<number, number>()
    for (const it of rawItems as { productId?: unknown; qty?: unknown }[]) {
      if (!it || typeof it !== 'object') fail("Mahsulot ma'lumotlari noto'g'ri")
      const qty = reqInt(it.qty, "Miqdor musbat butun son bo'lishi kerak", 1, 10_000)
      if (!isInt(it.productId)) fail('Mahsulot topilmadi')
      const sum = (wanted.get(it.productId) ?? 0) + qty
      if (sum > 10_000) fail("Miqdor juda katta (ko'pi bilan 10 000)")
      wanted.set(it.productId, sum)
    }
    if (s.kind === 'bar' && guestId != null) fail("Bar savdosida mahsulot mehmonga bog'lanmaydi")
    if (guestId != null) {
      const g = this.guestRow(guestId)
      if (g.session_id !== s.id) fail('Mehmon bu sessiyaga tegishli emas')
    }
    const items: { p: ProductRow; dep: Department; qty: number }[] = []
    for (const [productId, qty] of wanted) {
      const p = this.db.get<ProductRow & { department: Department | null }>(
        'SELECT p.*, c.department FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE p.id=? AND p.deleted=0',
        [productId]
      )
      if (!p) fail('Mahsulot topilmadi')
      // Bitta mahsulot — eski (qisqa) matn; bir nechta bo'lsa qaysi biri ekanini aytamiz
      const who = wanted.size > 1 ? `"${p.name}": ` : ''
      if (!p.active) fail(who ? `${who}sotuvda emas` : 'Mahsulot sotuvda emas')
      if (p.track_stock && p.stock < qty) fail(`${who}${who ? 'omborda' : 'Omborda'} yetarli emas (qoldi: ${p.stock})`)
      items.push({ p, dep: p.department === 'kitchen' ? 'kitchen' : 'bar', qty })
    }
    // Kim olib bordi
    // Ofitsiant roli faqat o'ziga biriktirilgan xonaga qo'sha oladi. Xonada ofitsiant biriktirilgan bo'lsa, qator unga yoziladi,
    // haq esa sessiya bo'yicha (biriktirilgan ofitsiantga) hisoblanadi (qator haqi ikkinchi marta hisoblanmaydi).
    if (s.kind === 'room' && me.role === 'waiter' && s.waiter_id !== me.id) fail("Bu xona sizga biriktirilmagan — faqat o'z xonangizga mahsulot qo'sha olasiz")
    let waiter: { id: Id; pct: number; name: string } | null = null
    if (s.kind !== 'bar' && s.waiter_id != null) {
      // Xonaga biriktirilgan ofitsiant: qator unga yoziladi (ko'rsatish uchun); haq sessiya bo'yicha hisoblanadi
      waiter = { id: s.waiter_id, pct: s.waiter_pct ?? 0, name: this.staffRow(s.waiter_id)?.name ?? '' }
    } else if (s.kind !== 'bar') {
      if (me.isWaiter) waiter = { id: me.id, pct: me.commissionPct, name: me.name }
      else if (waiterId != null) {
        const w = this.waiterRow(waiterId)
        waiter = { id: w.id, pct: w.commission_pct ?? 0, name: w.name }
      }
    }
    const settings = this.loadSettings()
    const kitchenItems = items.filter((x) => x.dep === 'kitchen' || x.p.print_ticket).map((x) => ({ name: x.p.name, qty: x.qty, price: x.p.price }))
    const now = this.now()
    const ticketId = this.db.tx(() => {
      for (const { p, dep, qty } of items) {
        const params: (number | string)[] = [s.id, p.id, p.price, dep, p.cost_price ?? 0, p.print_ticket ? 1 : 0]
        let where = 'session_id=? AND kind=\'product\' AND ref_id=? AND unit_price=? AND department=? AND cost_price=? AND print_ticket=?'
        if (guestId == null) where += ' AND guest_id IS NULL'
        else {
          where += ' AND guest_id=?'
          params.push(guestId)
        }
        if (waiter == null) where += ' AND waiter_id IS NULL'
        else {
          where += ' AND waiter_id=? AND waiter_pct=?'
          params.push(waiter.id, waiter.pct)
        }
        const existing = this.db.get<LineRow>(`SELECT * FROM order_lines WHERE ${where} ORDER BY id DESC LIMIT 1`, params)
        let lineId: number
        if (existing) {
          this.db.run('UPDATE order_lines SET qty=qty+? WHERE id=?', [qty, existing.id])
          lineId = existing.id
        } else {
          lineId = this.db.insert(
            `INSERT INTO order_lines(session_id, guest_id, kind, ref_id, name, unit_price, qty, returned_qty, provider_id, created_at, created_by,
               department, waiter_id, waiter_pct, cost_price, print_ticket)
             VALUES(?,?,'product',?,?,?,?,0,NULL,?,?,?,?,?,?,?)`,
            [s.id, guestId ?? null, p.id, p.name, p.price, qty, now, me.id, dep, waiter ? waiter.id : null, waiter ? waiter.pct : 0, p.cost_price ?? 0, p.print_ticket ? 1 : 0]
          )
        }
        if (p.track_stock) {
          // Shart bilan: parallel o'zgarishda ham ombor manfiy bo'lmasin
          const r = this.db.run('UPDATE products SET stock=stock-? WHERE id=? AND stock>=?', [qty, p.id, qty])
          if (r.changes !== 1) fail(`"${p.name}" omborda yetarli emas`)
          this.addStockMove(p.id, -qty, 'Sotuv', lineId, me.id)
        }
      }
      return kitchenItems.length > 0 && settings.kitchen.autoPrint ? this.insertKitchenTicket(s.id, 'order', kitchenItems, me.id, now) : null
    })
    if (ticketId != null) {
      void this.printKitchenTicket(ticketId, settings, {
        kind: 'order', orderNo: ticketId, roomName: this.sessionRoomName(s.id), items: kitchenItems,
        waiterName: waiter ? waiter.name : null, addedBy: this.staffLabel(me), at: now
      })
    }
    return this.view(s.id)
  }

  lines: PosApi['lines'] = {
    addProduct: async (sessionId, productId, qty, guestId, waiterId) =>
      this.addItems(sessionId, [{ productId, qty }], guestId, waiterId),

    addProducts: async (sessionId, items, guestId, waiterId) => this.addItems(sessionId, items, guestId, waiterId),

    addService: async (sessionId, serviceId, guestId, providerId) => {
      const me = this.need('session.manage')
      const s = this.requireRoomSession(this.openSessionRow(sessionId), "Bar savdosiga xizmat qo'shib bo'lmaydi — xizmatlar faqat xonada")
      const sv = this.db.get<ServiceRow>('SELECT * FROM services WHERE id=? AND deleted=0', [serviceId])
      if (!sv) fail('Xizmat topilmadi')
      if (!sv.active) fail('Xizmat faol emas')
      if (guestId != null) {
        const g = this.guestRow(guestId)
        if (g.session_id !== s.id) fail('Mehmon bu sessiyaga tegishli emas')
      }
      if (providerId != null) {
        const pr = this.staffRow(providerId)
        if (!pr || !pr.active) fail('Xizmat ko‘rsatuvchi xodim topilmadi')
      }
      const now = this.now()
      this.db.tx(() =>
        this.db.insert(
          `INSERT INTO order_lines(session_id, guest_id, kind, ref_id, name, unit_price, qty, returned_qty, provider_id, created_at, created_by)
           VALUES(?,?,'service',?,?,?,1,0,?,?,?)`,
          [s.id, guestId ?? null, sv.id, sv.name, sv.price, providerId ?? null, now, me.id]
        )
      )
      return this.view(s.id)
    },

    returnLine: async (lineId, qty, reason, password) => {
      // To'lanmagan BAR savdosi savatidan olib tashlash — kassir ham qila oladi (session.manage);
      // xona sessiyasidagi qaytarish esa line.return ruxsatini talab qiladi.
      if (!this.viewer && !this.can(this.requireLogin().role, 'session.manage') && !this.can(this.requireLogin().role, 'bar.sale')) fail(PERMISSION_DENIED)
      const l = this.db.get<LineRow>('SELECT * FROM order_lines WHERE id=?', [lineId])
      if (!l) fail('Qator topilmadi')
      const s = this.openSessionRow(l.session_id)
      const me = s.kind === 'bar' ? this.needForId(s.id, 'session.manage') : (this.need('session.manage'), this.need('line.return'))
      const active = l.qty - l.returned_qty
      if (active <= 0) fail('Bu qator allaqachon to‘liq qaytarilgan')
      reqInt(qty, `Qaytarish miqdori 1 dan ${active} gacha bo'lishi kerak`, 1, active)
      let why = optText(reason, 200)
      // Probniy chek chiqarilgandan keyin qaytarish — administrator (bekor qilish) paroli bilan; sabab hisobotda ko'rinadi
      if (s.prebill_at != null) {
        if (typeof password !== 'string' || password === '') fail(PREBILL_RETURN_NEEDS_PASSWORD)
        this.checkVoidPassword(password)
        why = 'Probniy chekdan keyin' + (why ? ': ' + why : '')
      }
      const now = this.now()
      const settings = this.loadSettings()
      const cancelKitchen = l.kind === 'product' && (l.department === 'kitchen' || !!l.print_ticket) && settings.kitchen.autoPrint
      const ticketId = this.db.tx(() => {
        this.db.run('UPDATE order_lines SET returned_qty=returned_qty+? WHERE id=?', [qty, l.id])
        this.db.insert('INSERT INTO returns(line_id, session_id, qty, reason, at, by) VALUES(?,?,?,?,?,?)', [l.id, s.id, qty, why, now, me.id])
        if (l.kind === 'product') {
          const p = this.db.get<ProductRow>('SELECT * FROM products WHERE id=?', [l.ref_id])
          if (p && p.track_stock) {
            this.db.run('UPDATE products SET stock=stock+? WHERE id=?', [qty, p.id])
            this.addStockMove(p.id, qty, 'Qaytarish' + (why ? ': ' + why : ''), l.id, me.id)
          }
        }
        // Qaytarishdan keyin chegirma jami summadan oshib ketmasin
        const v = this.view(s.id, now)
        const gross = v.timeTotal + v.linesTotal
        if (v.session.discount > gross) this.db.run('UPDATE sessions SET discount=? WHERE id=?', [gross, s.id])
        // Oshxona mahsuloti qaytarilsa — oshxonaga "BEKOR" cheki
        return cancelKitchen ? this.insertKitchenTicket(s.id, 'cancel', [{ name: l.name, qty, price: l.unit_price }], me.id, now) : null
      })
      if (ticketId != null) {
        void this.printKitchenTicket(ticketId, settings, {
          kind: 'cancel', orderNo: ticketId, roomName: this.sessionRoomName(s.id), items: [{ name: l.name, qty, price: l.unit_price }],
          waiterName: l.waiter_id != null ? this.staffRow(l.waiter_id)?.name ?? null : null, addedBy: this.staffLabel(me), at: now
        })
      }
      return this.view(s.id)
    }
  }

  // ═════════════ CHECKOUT ═════════════
  /**
   * Qarz yoziladigan odam (tranzaksiya ichida): debtorId berilsa — shu qarzdor; aks holda telefon bo'yicha mavjudi
   * (ism farq qilsa ham — eski ism saqlanadi) yoki yangisi yaratiladi.
   */
  private resolveDebtor(input: { debtorId: Id | null; name: string; phone: string; key: string }): DebtorRow {
    const found = input.debtorId != null
      ? this.debtorRow(input.debtorId)
      : this.db.get<DebtorRow>('SELECT * FROM debtors WHERE phone_key=?', [input.key])
    if (found) {
      // O'chirilgan qarzdor yana qarz oldi — ro'yxatga qaytadi (tranzaksiya ichida)
      if (found.deleted_at != null) this.db.run('UPDATE debtors SET deleted_at=NULL, deleted_by=NULL WHERE id=?', [found.id])
      return found
    }
    const id = this.db.insert('INSERT INTO debtors(name, phone, phone_key, created_at) VALUES(?,?,?,?)', [input.name, input.phone, input.key, this.now()])
    return this.debtorRow(id)
  }

  private debtorRow(id: unknown): DebtorRow {
    const r = isInt(id) ? this.db.get<DebtorRow>('SELECT * FROM debtors WHERE id=?', [id]) : undefined
    if (!r) fail('Qarzdor topilmadi')
    return r
  }

  checkout: PosApi['checkout'] = {
    pay: async (sessionId, payments, debtor) => {
      const me = this.needForId(sessionId, 'session.pay')
      this.requireShift()
      const s = this.openSessionRow(sessionId)
      const now = this.now()
      const v = this.view(s.id, now)

      if (!Array.isArray(payments)) fail("To'lov ma'lumotlari noto'g'ri")
      const merged = new Map<PayMethod, number>()
      for (const p of payments as PaymentInput[]) {
        if (!p || !PAY_METHODS.includes(p.method)) fail("To'lov usuli noto'g'ri")
        if (!isInt(p.amount) || p.amount < 0) fail("To'lov summasi musbat butun son bo'lishi kerak")
        if (p.amount === 0) continue
        merged.set(p.method, (merged.get(p.method) ?? 0) + p.amount)
      }
      const sum = Array.from(merged.values()).reduce((a, b) => a + b, 0)
      if (sum !== v.total) fail(`To'lov summasi jami summaga teng emas (jami: ${v.total}, kiritildi: ${sum})`)
      const debtAmount = merged.get('debt') ?? 0
      let debtorInput: { debtorId: Id | null; name: string; phone: string; key: string } | null = null
      if (debtAmount > 0) {
        // Qarzga yozish uchun to'lov ruxsati (yuqorida tekshirilgan) yetarli; 'debt.manage' — faqat Qarzlar sahifasi bilan ishlash
        debtorInput = this.debtorInput(debtor)
      }
      const kitchenPct = this.loadSettings().kitchen.sharePct

      this.db.tx(() => {
        this.db.run(
          'UPDATE intervals SET end=? WHERE end IS NULL AND guest_id IN (SELECT id FROM guests WHERE session_id=?)',
          [now, s.id]
        )
        this.db.run("UPDATE guests SET state='finished' WHERE session_id=?", [s.id])
        for (const [method, amount] of merged)
          this.db.insert('INSERT INTO payments(session_id, method, amount, at, by) VALUES(?,?,?,?,?)', [s.id, method, amount, now, me.id])
        if (debtorInput) {
          const d = this.resolveDebtor(debtorInput)
          this.db.insert(
            'INSERT INTO debts(debtor_id, session_id, customer_name, phone, amount, paid, created_at, closed_at) VALUES(?,?,?,?,?,0,?,NULL)',
            [d.id, s.id, d.name, d.phone, debtAmount, now]
          )
        }
        const next = (this.db.get<{ m: number | null }>('SELECT MAX(receipt_no) AS m FROM sessions')?.m ?? 0) + 1
        // Mahsulotlar savdosi (bar + oshxona, qaytarishlar ayirilgan) va ofitsiant haqi:
        //  - eski (2026-10 gacha ochilgan, sessiyaga biriktirilgan) — sessiya foizi bilan;
        //  - yangi — har bir qator o'z ofitsianti va muzlatilgan foizi bilan (yaxlitlash qator bo'yicha).
        const rows = this.db.all<LineRow>("SELECT * FROM order_lines WHERE session_id=? AND kind='product'", [s.id])
        const productSales = waiterProductSales(v.lines)
        const commission =
          s.kind === 'bar'
            ? 0
            : s.waiter_id != null
              ? waiterCommission(productSales, s.waiter_pct ?? 0)
              : rows.filter((l) => l.waiter_id != null).reduce((a, l) => a + lineCommission(l), 0)
        const kitchenSales = rows
          .filter((l) => l.department === 'kitchen')
          .reduce((a, l) => a + lineAmount({ qty: l.qty, returnedQty: l.returned_qty, unitPrice: l.unit_price }), 0)
        this.db.run(
          `UPDATE sessions SET status='closed', closed_at=?, closed_by=?, receipt_no=?, discount=?,
             time_total=?, lines_total=?, discount_applied=?, total=?, product_sales=?, waiter_commission=?,
             kitchen_sales=?, kitchen_share_pct=?, service_charge_pct=?, service_charge=? WHERE id=?`,
          [now, me.id, next, v.discount, v.timeTotal, v.linesTotal, v.discount, v.total, productSales, commission, kitchenSales, kitchenPct,
            v.serviceChargePct, v.serviceCharge, s.id]
        )
      })
      return this.buildReceipt(s.id)
    },

    receipt: async (sessionId) => {
      this.requireLogin()
      const s = this.sessionRow(sessionId)
      if (s.cancelled) fail('Sessiya bekor qilingan')
      return this.buildReceipt(s.id)
    },

    preBill: async (sessionId) => {
      const me = this.needForId(sessionId, 'session.manage')
      const s = this.sessionRow(sessionId)
      if (s.status !== 'open') fail("Sessiya yopilgan — to'langan chekni qayta chop eting")
      this.db.tx(() => this.db.run('UPDATE sessions SET prebill_at=COALESCE(prebill_at, ?) WHERE id=?', [this.now(), s.id]))
      return this.buildReceipt(s.id, { by: me })
    }
  }

  // ═════════════ BAR SAVDOSI (xonasiz) ═════════════
  barSales: PosApi['barSales'] = {
    open: async () => {
      const me = this.need('bar.sale')
      const now = this.now()
      const id = this.db.tx(() =>
        this.db.insert(
          "INSERT INTO sessions(kind, room_id, status, opened_at, opened_by, waiter_id, waiter_pct) VALUES('bar', NULL, 'open', ?, ?, NULL, 0)",
          [now, me.id]
        )
      )
      return this.view(id)
    },

    openList: async () => {
      this.needRead('bar.sale')
      const now = this.now()
      return this.db
        .all<{ id: number }>("SELECT id FROM sessions WHERE kind='bar' AND status='open' ORDER BY opened_at DESC, id DESC")
        .map((r) => this.view(r.id, now))
    },

    history: async (range) => {
      this.needRead('bar.sale')
      const { from, to } = this.checkRange(range)
      return this.db
        .all<{ id: number; receipt_no: number | null; closed_at: number; total: number | null; items: number | null; cashier: string | null }>(
          `SELECT s.id, s.receipt_no, s.closed_at, s.total, st.name AS cashier,
             (SELECT SUM(l.qty - l.returned_qty) FROM order_lines l WHERE l.session_id=s.id AND l.kind='product') AS items
           FROM sessions s LEFT JOIN staff st ON st.id=COALESCE(s.closed_by, s.opened_by)
           WHERE s.kind='bar' AND s.status='closed' AND s.cancelled=0 AND s.closed_at>=? AND s.closed_at<?
           ORDER BY s.closed_at DESC, s.id DESC`,
          [from, to]
        )
        .map(
          (r): BarSaleRow => ({
            sessionId: r.id,
            receiptNo: r.receipt_no ?? null,
            closedAt: r.closed_at,
            items: r.items ?? 0,
            total: r.total ?? 0,
            cashier: r.cashier ?? ''
          })
        )
    }
  }

  // ═════════════ CATALOG ═════════════
  catalog: PosApi['catalog'] = {
    categories: async () => {
      this.requireLogin()
      return this.db.all<CategoryRow>('SELECT * FROM categories WHERE deleted=0 ORDER BY sort_order, id').map(toCategory)
    },

    saveCategory: async (c) => {
      this.need('settings.manage')
      const name = reqText(c.name, 'Kategoriya nomini kiriting', 60)
      if (c.department !== undefined && c.department !== 'bar' && c.department !== 'kitchen') fail("Bo'lim noto'g'ri (bar yoki oshxona)")
      if (c.id != null) {
        const cur = this.db.get<CategoryRow>('SELECT * FROM categories WHERE id=? AND deleted=0', [c.id])
        if (!cur) fail('Kategoriya topilmadi')
        const sortOrder = c.sortOrder === undefined ? cur.sort_order : reqInt(c.sortOrder, "Tartib raqami noto'g'ri", -1_000_000, 1_000_000)
        const department: Department = c.department ?? (cur.department === 'kitchen' ? 'kitchen' : 'bar')
        this.db.tx(() => this.db.run('UPDATE categories SET name=?, sort_order=?, department=? WHERE id=?', [name, sortOrder, department, cur.id]))
        return toCategory({ id: cur.id, name, sort_order: sortOrder, department })
      }
      const max = this.db.get<{ m: number | null }>('SELECT MAX(sort_order) AS m FROM categories WHERE deleted=0')?.m ?? 0
      const sortOrder = c.sortOrder === undefined ? (max ?? 0) + 1 : reqInt(c.sortOrder, "Tartib raqami noto'g'ri", -1_000_000, 1_000_000)
      const department: Department = c.department ?? 'bar'
      const id = this.db.tx(() => this.db.insert('INSERT INTO categories(name, sort_order, department) VALUES(?,?,?)', [name, sortOrder, department]))
      return toCategory({ id, name, sort_order: sortOrder, department })
    },

    removeCategory: async (id) => {
      this.need('settings.manage')
      const cur = this.db.get<CategoryRow>('SELECT * FROM categories WHERE id=? AND deleted=0', [id])
      if (!cur) fail('Kategoriya topilmadi')
      const n = this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM products WHERE category_id=? AND deleted=0', [id])?.n ?? 0
      if (n > 0) fail("Kategoriyada mahsulotlar bor — avval ularni o'chiring yoki boshqa kategoriyaga o'tkazing")
      this.db.tx(() => this.db.run('UPDATE categories SET deleted=1 WHERE id=?', [id]))
    },

    products: async (includeInactive) => {
      this.requireLogin()
      return this.db
        .all<ProductRow>(
          `SELECT p.* FROM products p JOIN categories c ON c.id=p.category_id
           WHERE p.deleted=0 ${includeInactive ? '' : 'AND p.active=1'}
           ORDER BY c.sort_order, c.id, p.name`
        )
        .map(toProduct)
    },

    saveProduct: async (p) => {
      const me = this.need('settings.manage')
      const name = reqText(p.name, 'Mahsulot nomini kiriting', 80)
      const price = reqInt(p.price, "Narx 0 yoki musbat butun son bo'lishi kerak", 0, 100_000_000)
      const costMsg = "Tannarx 0 yoki musbat butun son bo'lishi kerak"
      const cost = p.costPrice === undefined ? undefined : reqInt(p.costPrice, costMsg, 0, 100_000_000)
      const cat = this.db.get<CategoryRow>('SELECT * FROM categories WHERE id=? AND deleted=0', [p.categoryId])
      if (!cat) fail('Kategoriya topilmadi')
      if (p.id != null) {
        const cur = this.db.get<ProductRow>('SELECT * FROM products WHERE id=? AND deleted=0', [p.id])
        if (!cur) fail('Mahsulot topilmadi')
        const stock = p.stock === undefined ? cur.stock : reqInt(p.stock, "Qoldiq 0 yoki musbat butun son bo'lishi kerak", 0)
        const low = p.lowStockAt === undefined ? cur.low_stock_at : reqInt(p.lowStockAt, "Kam qoldiq chegarasi noto'g'ri", 0)
        const track = bool(p.trackStock, !!cur.track_stock)
        const active = bool(p.active, !!cur.active)
        this.db.tx(() => {
          this.db.run(
            'UPDATE products SET category_id=?, name=?, price=?, stock=?, track_stock=?, low_stock_at=?, active=?, cost_price=?, print_ticket=? WHERE id=?',
            [cat.id, name, price, stock, b2i(track), low, b2i(active), cost ?? cur.cost_price ?? 0, b2i(bool(p.printTicket, !!cur.print_ticket)), cur.id]
          )
          if (stock !== cur.stock) this.addStockMove(cur.id, stock - cur.stock, 'Tahrirlash', null, me.id)
        })
        return toProduct(this.db.get<ProductRow>('SELECT * FROM products WHERE id=?', [cur.id])!)
      }
      const stock = p.stock === undefined ? 0 : reqInt(p.stock, "Qoldiq 0 yoki musbat butun son bo'lishi kerak", 0)
      const low = p.lowStockAt === undefined ? 5 : reqInt(p.lowStockAt, "Kam qoldiq chegarasi noto'g'ri", 0)
      const id = this.db.tx(() => {
        const nid = this.db.insert(
          'INSERT INTO products(category_id, name, price, stock, track_stock, low_stock_at, active, cost_price, print_ticket) VALUES(?,?,?,?,?,?,?,?,?)',
          [cat.id, name, price, stock, b2i(bool(p.trackStock, true)), low, b2i(bool(p.active, true)), cost ?? 0, b2i(bool(p.printTicket, false))]
        )
        if (stock > 0) this.addStockMove(nid, stock, 'Boshlang‘ich qoldiq', null, me.id)
        return nid
      })
      return toProduct(this.db.get<ProductRow>('SELECT * FROM products WHERE id=?', [id])!)
    },

    removeProduct: async (id) => {
      this.need('settings.manage')
      const cur = this.db.get<ProductRow>('SELECT * FROM products WHERE id=? AND deleted=0', [id])
      if (!cur) fail('Mahsulot topilmadi')
      this.db.tx(() => this.db.run('UPDATE products SET deleted=1, active=0 WHERE id=?', [id]))
    },

    adjustStock: async (productId, delta, reason) => {
      const me = this.need('stock.manage')
      const cur = this.db.get<ProductRow>('SELECT * FROM products WHERE id=? AND deleted=0', [productId])
      if (!cur) fail('Mahsulot topilmadi')
      if (!isInt(delta) || delta === 0) fail("O'zgarish nolga teng bo'lmagan butun son bo'lishi kerak")
      if (cur.stock + delta < 0) fail(`Ombor manfiy bo'lib qololmaydi (qoldiq: ${cur.stock})`)
      const why = optText(reason, 200) || (delta > 0 ? 'Kirim' : 'Hisobdan chiqarish')
      this.db.tx(() => {
        this.db.run('UPDATE products SET stock=stock+? WHERE id=?', [delta, cur.id])
        this.addStockMove(cur.id, delta, why, null, me.id)
      })
      return toProduct(this.db.get<ProductRow>('SELECT * FROM products WHERE id=?', [cur.id])!)
    },

    stockHistory: async (range) => {
      this.needRead('stock.manage')
      const { from, to } = this.checkRange(range)
      return this.db
        .all<{
          id: number; at: number; product_id: number; delta: number; reason: string; line_id: number | null; by: number | null
          product_name: string; category_id: number; category_name: string | null; department: string | null
          staff_name: string | null; receipt_no: number | null; kind: string | null; room_name: string | null
        }>(
          `SELECT m.id, m.at, m.product_id, m.delta, m.reason, m.line_id, m.by, p.name AS product_name, p.category_id,
             c.name AS category_name, c.department, st.name AS staff_name, s.receipt_no, s.kind, r.name AS room_name
           FROM stock_moves m
           JOIN products p ON p.id=m.product_id
           LEFT JOIN categories c ON c.id=p.category_id
           LEFT JOIN staff st ON st.id=m.by
           LEFT JOIN order_lines l ON l.id=m.line_id
           LEFT JOIN sessions s ON s.id=l.session_id
           LEFT JOIN rooms r ON r.id=s.room_id
           WHERE m.at>=? AND m.at<?
           ORDER BY m.at DESC, m.id DESC`,
          [from, to]
        )
        .map((m): StockHistoryRow => ({
          id: m.id,
          at: m.at,
          productId: m.product_id,
          productName: m.product_name,
          categoryId: m.category_id,
          categoryName: m.category_name ?? '',
          department: m.department === 'kitchen' ? 'kitchen' : 'bar',
          delta: m.delta,
          reason: m.reason,
          // line_id bor — sotuv yoki qaytarish; yo'q — qo'lda kirim / hisobdan chiqarish
          kind: m.line_id != null ? (m.delta < 0 ? 'sale' : 'return') : m.delta > 0 ? 'in' : 'out',
          staffId: m.by,
          staffName: m.staff_name ?? '',
          receiptNo: m.receipt_no ?? null,
          roomName: m.kind === 'bar' ? 'Bar' : m.room_name ?? ''
        }))
    },

    services: async (includeInactive) => {
      this.requireLogin()
      return this.db
        .all<ServiceRow>(`SELECT * FROM services WHERE deleted=0 ${includeInactive ? '' : 'AND active=1'} ORDER BY name`)
        .map(toService)
    },

    saveService: async (sv) => {
      this.need('settings.manage')
      const name = reqText(sv.name, 'Xizmat nomini kiriting', 80)
      const price = reqInt(sv.price, "Narx 0 yoki musbat butun son bo'lishi kerak", 0, 100_000_000)
      const dur = sv.durationMin == null ? null : reqInt(sv.durationMin, "Davomiylik musbat butun son bo'lishi kerak", 1, 24 * 60)
      if (sv.id != null) {
        const cur = this.db.get<ServiceRow>('SELECT * FROM services WHERE id=? AND deleted=0', [sv.id])
        if (!cur) fail('Xizmat topilmadi')
        const durFinal = sv.durationMin === undefined ? cur.duration_min : dur
        this.db.tx(() =>
          this.db.run('UPDATE services SET name=?, price=?, duration_min=?, active=? WHERE id=?', [
            name, price, durFinal, b2i(bool(sv.active, !!cur.active)), cur.id
          ])
        )
        return toService(this.db.get<ServiceRow>('SELECT * FROM services WHERE id=?', [cur.id])!)
      }
      const id = this.db.tx(() =>
        this.db.insert('INSERT INTO services(name, price, duration_min, active) VALUES(?,?,?,?)', [name, price, dur, b2i(bool(sv.active, true))])
      )
      return toService(this.db.get<ServiceRow>('SELECT * FROM services WHERE id=?', [id])!)
    },

    removeService: async (id) => {
      this.need('settings.manage')
      const cur = this.db.get<ServiceRow>('SELECT * FROM services WHERE id=? AND deleted=0', [id])
      if (!cur) fail('Xizmat topilmadi')
      this.db.tx(() => this.db.run('UPDATE services SET deleted=1, active=0 WHERE id=?', [id]))
    }
  }

  // ═════════════ DEBTS ═════════════
  /** Bitta qarzga to'lov (tranzaksiya ichida). */
  private applyDebtPayment(d: DebtRow, method: DebtPayMethod, amount: number, by: Id, now: number): void {
    this.db.insert('INSERT INTO debt_payments(debt_id, method, amount, at, by) VALUES(?,?,?,?,?)', [d.id, method, amount, now, by])
    const paid = d.paid + amount
    this.db.run('UPDATE debts SET paid=?, closed_at=? WHERE id=?', [paid, paid >= d.amount ? now : null, d.id])
  }

  /** O'chirilmagan qarzdor (aks holda xato) */
  private activeDebtor(id: unknown): DebtorRow {
    const r = this.debtorRow(id)
    if (r.deleted_at != null) fail("Qarzdor o'chirilgan — avval «O'chirilganlar» dan tiklang")
    return r
  }

  /** Qarzga yozish uchun odam ma'lumotini tekshirish (to'lov oynasi va qo'lda qarz) */
  private debtorInput(debtor: DebtorInput | null): { debtorId: Id | null; name: string; phone: string; key: string } {
    if (!debtor || typeof debtor !== 'object') fail('Qarzdorning ismi va telefoni majburiy')
    if (debtor.debtorId != null) {
      const d = this.debtorRow(debtor.debtorId)
      if (d.purged) fail('Qarzdor topilmadi')
      return { debtorId: d.id, name: d.name, phone: d.phone, key: d.phone_key ?? '' }
    }
    const name = reqText(debtor.name, 'Qarzdorning ismini kiriting', 80)
    const ph = reqPhone(debtor.phone)
    return { debtorId: null, name, phone: ph.phone, key: ph.key }
  }

  private debtorById(id: Id): Debtor {
    const r = this.db.get<DebtorRow>(`${DEBTOR_SELECT} WHERE dr.id=? GROUP BY dr.id`, [id])
    if (!r) fail('Qarzdor topilmadi')
    return toDebtor(r)
  }

  debts: PosApi['debts'] = {
    list: async (onlyOpen) => {
      this.needRead('debt.view')
      return this.db
        .all<DebtRow>(`${DEBT_SELECT} WHERE ${NOT_DELETED} ${onlyOpen ? 'AND d.closed_at IS NULL' : ''} ORDER BY d.created_at DESC, d.id DESC`)
        .map(toDebt)
    },

    pay: async (debtId, method, amount) => {
      const me = this.need('debt.manage')
      this.requireShift()
      const d = this.db.get<DebtRow>('SELECT * FROM debts WHERE id=?', [debtId])
      if (!d) fail('Qarz topilmadi')
      if (d.debtor_id != null) this.activeDebtor(d.debtor_id)
      if (d.closed_at != null) fail('Qarz allaqachon to‘langan')
      if (!DEBT_PAY_METHODS.includes(method)) fail("To'lov usuli noto'g'ri")
      const left = d.amount - d.paid
      reqInt(amount, `To'lov summasi 1 dan ${left} gacha bo'lishi kerak`, 1, left)
      const now = this.now()
      this.db.tx(() => this.applyDebtPayment(d, method, amount, me.id, now))
      return toDebt(this.db.get<DebtRow>(`${DEBT_SELECT} WHERE d.id=?`, [d.id])!)
    },

    add: async (debtor, amount, note) => {
      const me = this.need('debt.add')
      this.noViewer()
      const input = this.debtorInput(debtor)
      reqInt(amount, "Qarz summasi musbat butun son bo'lishi kerak", 1, 1_000_000_000_000)
      const text = typeof note === 'string' ? note.trim() : ''
      if (text.length > 200) fail("Izoh juda uzun (ko'pi bilan 200 belgi)")
      const now = this.now()
      const id = this.db.tx(() => {
        const d = this.resolveDebtor(input)
        return this.db.insert(
          'INSERT INTO debts(debtor_id, session_id, customer_name, phone, amount, paid, created_at, closed_at, note, created_by) VALUES(?,NULL,?,?,?,0,?,NULL,?,?)',
          [d.id, d.name, d.phone, amount, now, text, me.id]
        )
      })
      return toDebt(this.db.get<DebtRow>(`${DEBT_SELECT} WHERE d.id=?`, [id])!)
    },

    payments: async (debtId) => {
      this.needRead('debt.view')
      return this.db.all<DebtPaymentRow>('SELECT * FROM debt_payments WHERE debt_id=? ORDER BY at, id', [debtId]).map(toDebtPayment)
    },

    journal: async () => {
      this.needRead('debt.view')
      // Kim bergan: qarzga yozilgan to'lovni qabul qilgan xodim (bo'lmasa — hisobni yopgan)
      const rows = this.db.all<DebtRow & {
        receipt_no: number | null; kind: string | null; room_name: string | null; session_total: number | null
        issued_by: number | null; issued_name: string | null
      }>(
        `SELECT x.*, st.name AS issued_name FROM (
           SELECT d.*, dr.name AS debtor_name, dr.phone AS debtor_phone, s.receipt_no, s.kind, r.name AS room_name, s.total AS session_total,
             COALESCE((SELECT p.by FROM payments p WHERE p.session_id=d.session_id AND p.method='debt' ORDER BY p.id LIMIT 1), s.closed_by, d.created_by) AS issued_by
           FROM debts d
           LEFT JOIN debtors dr ON dr.id=d.debtor_id
           LEFT JOIN sessions s ON s.id=d.session_id
           LEFT JOIN rooms r ON r.id=s.room_id
           WHERE ${NOT_DELETED}
         ) x LEFT JOIN staff st ON st.id=x.issued_by
         ORDER BY x.created_at DESC, x.id DESC`
      )
      const items = new Map<number, DebtItem[]>()
      for (const l of this.db.all<{ session_id: number; name: string; qty: number; unit_price: number }>(
        `SELECT l.session_id, l.name, l.qty - l.returned_qty AS qty, l.unit_price FROM order_lines l
         WHERE l.session_id IN (SELECT session_id FROM debts) AND l.qty > l.returned_qty ORDER BY l.id`
      )) {
        const list = items.get(l.session_id) ?? []
        const same = list.find((i) => i.name === l.name && i.unitPrice === l.unit_price)
        if (same) {
          same.qty += l.qty
          same.amount += l.qty * l.unit_price
        } else list.push({ name: l.name, qty: l.qty, unitPrice: l.unit_price, amount: l.qty * l.unit_price })
        items.set(l.session_id, list)
      }
      const pays = new Map<number, DebtJournalPayment[]>()
      for (const p of this.db.all<DebtPaymentRow & { by_name: string | null }>(
        'SELECT dp.*, st.name AS by_name FROM debt_payments dp LEFT JOIN staff st ON st.id=dp.by ORDER BY dp.at, dp.id'
      )) {
        const list = pays.get(p.debt_id) ?? []
        list.push({ ...toDebtPayment(p), byName: p.by_name ?? '' })
        pays.set(p.debt_id, list)
      }
      return rows.map((r): DebtJournalRow => ({
        ...toDebt(r),
        receiptNo: r.receipt_no ?? null,
        source: r.session_id == null ? 'manual' : r.kind === 'bar' ? 'bar' : 'room',
        roomName: r.session_id == null ? "Qo'lda yozilgan" : r.kind === 'bar' ? 'Bar' : r.room_name ?? '',
        note: r.note ?? '',
        sessionTotal: r.session_total ?? r.amount,
        issuedById: r.issued_by ?? null,
        issuedByName: r.issued_name ?? '',
        items: r.session_id != null ? items.get(r.session_id) ?? [] : [],
        payments: pays.get(r.id) ?? []
      }))
    }
  }

  // ═════════════ QARZDORLAR ═════════════
  debtors: PosApi['debtors'] = {
    search: async (query) => {
      // To'lov oynasidagi taklif: qarz yozayotgan (to'lov qabul qiluvchi) xodimga ham ochiq, lekin summalarsiz
      const me = this.requireLogin()
      const manage = !!this.viewer || this.can(me.role, 'debt.view')
      if (!manage) {
        if (this.can(me.role, 'bar.sale')) this.need('bar.sale')
        else this.need('session.pay')
      }
      const q = typeof query === 'string' ? query.trim().slice(0, 60) : ''
      if (!q) return []
      const digits = q.replace(/\D/g, '')
      const like = '%' + q.toLowerCase().replace(/[\\%_]/g, (m) => '\\' + m) + '%'
      const params: (string | number)[] = [like]
      let where = "LOWER(dr.name) LIKE ? ESCAPE '\\'"
      if (digits.length >= 2) {
        where += ' OR dr.phone_key LIKE ?'
        params.push('%' + digits + '%')
      }
      return this.db
        .all<DebtorRow>(`${DEBTOR_SELECT} WHERE ${NOT_DELETED} AND (${where}) GROUP BY dr.id ORDER BY COALESCE(MAX(d.created_at), dr.created_at) DESC, dr.id DESC LIMIT 20`, params)
        .map(toDebtor)
        .map((d) => (manage ? d : { ...d, total: 0, paid: 0, balance: 0, debtsCount: 0, lastAt: 0 }))
    },

    list: async (onlyOpen) => {
      this.needRead('debt.view')
      return this.db
        .all<DebtorRow>(
          `${DEBTOR_SELECT} WHERE ${NOT_DELETED} GROUP BY dr.id ${onlyOpen ? 'HAVING COALESCE(SUM(d.amount), 0) - COALESCE(SUM(d.paid), 0) > 0' : ''}
           ORDER BY COALESCE(MAX(d.created_at), dr.created_at) DESC, dr.id DESC`
        )
        .map(toDebtor)
    },

    debts: async (debtorId) => {
      this.needRead('debt.view')
      const dr = this.activeDebtor(debtorId)
      return this.db.all<DebtRow>(`${DEBT_SELECT} WHERE d.debtor_id=? ORDER BY d.created_at DESC, d.id DESC`, [dr.id]).map(toDebt)
    },

    pay: async (debtorId, method, amount) => {
      const me = this.need('debt.manage')
      this.requireShift()
      const dr = this.activeDebtor(debtorId)
      if (!DEBT_PAY_METHODS.includes(method)) fail("To'lov usuli noto'g'ri")
      const open = this.db.all<DebtRow>('SELECT * FROM debts WHERE debtor_id=? AND closed_at IS NULL ORDER BY created_at, id', [dr.id])
      const balance = open.reduce((a, d) => a + (d.amount - d.paid), 0)
      if (balance <= 0) fail("Bu odamning to'lanmagan qarzi yo'q")
      reqInt(amount, `To'lov summasi 1 dan ${balance} gacha bo'lishi kerak`, 1, balance)
      const now = this.now()
      // FIFO: eng eski qarzdan boshlab yopiladi
      this.db.tx(() => {
        let left = amount
        for (const d of open) {
          if (left <= 0) break
          const part = Math.min(left, d.amount - d.paid)
          if (part <= 0) continue
          this.applyDebtPayment(d, method, part, me.id, now)
          left -= part
        }
      })
      return this.debtorById(dr.id)
    },

    remove: async (debtorId) => {
      const me = this.need('debt.delete')
      this.noViewer()
      const dr = this.activeDebtor(debtorId)
      this.db.tx(() => this.db.run('UPDATE debtors SET deleted_at=?, deleted_by=? WHERE id=?', [this.now(), me.id, dr.id]))
    },

    deleted: async () => {
      this.needRead('debt.delete')
      const names = this.staffNames()
      return this.db
        .all<DebtorRow>(`${DEBTOR_SELECT} WHERE dr.deleted_at IS NOT NULL AND dr.purged=0 GROUP BY dr.id ORDER BY dr.deleted_at DESC, dr.id DESC`)
        .map((r) => ({ ...toDebtor(r), deletedAt: r.deleted_at!, deletedBy: r.deleted_by != null ? names.get(r.deleted_by) ?? '' : '' }))
    },

    restore: async (debtorId) => {
      this.need('debt.delete')
      this.noViewer()
      const dr = this.debtorRow(debtorId)
      if (dr.deleted_at == null || dr.purged) fail('Bu qarzdor o\'chirilganlar ro\'yxatida yo\'q')
      this.db.tx(() => this.db.run('UPDATE debtors SET deleted_at=NULL, deleted_by=NULL WHERE id=?', [dr.id]))
      return this.debtorById(dr.id)
    },

    purge: async (debtorIds) => {
      this.need('debt.delete')
      this.noViewer()
      if (!Array.isArray(debtorIds) || debtorIds.length === 0) fail('Hech kim tanlanmagan')
      const rows = debtorIds.map((id) => this.debtorRow(id))
      if (rows.some((r) => r.deleted_at == null || r.purged)) fail('Butunlay faqat o\'chirilgan qarzdorni o\'chirish mumkin')
      this.db.tx(() => {
        for (const r of rows) {
          // To'lovi yo'q qarzlar butunlay o'chadi. To'lov tushgan qarzlar qoladi: ular o'tgan smenalar kirimiga kiradi
          this.db.run('DELETE FROM debts WHERE debtor_id=? AND id NOT IN (SELECT debt_id FROM debt_payments)', [r.id])
          const left = this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM debts WHERE debtor_id=?', [r.id])?.n ?? 0
          if (left === 0) this.db.run('DELETE FROM debtors WHERE id=?', [r.id])
          // Telefon raqami bo'shatiladi — shu raqam bilan yangi qarzdor ochish mumkin
          else this.db.run('UPDATE debtors SET purged=1, phone_key=NULL WHERE id=?', [r.id])
        }
      })
      return rows.length
    },

    rename: async (debtorId, name, phone) => {
      this.need('debt.manage')
      const dr = this.activeDebtor(debtorId)
      const n = reqText(name, 'Qarzdorning ismini kiriting', 80)
      const ph = reqPhone(phone)
      const other = this.db.get<{ id: number; name: string }>('SELECT id, name FROM debtors WHERE phone_key=? AND id<>?', [ph.key, dr.id])
      if (other) fail(`Bu telefon raqami boshqa qarzdorga tegishli (${other.name})`)
      this.db.tx(() => this.db.run('UPDATE debtors SET name=?, phone=?, phone_key=? WHERE id=?', [n, ph.phone, ph.key, dr.id]))
      return this.debtorById(dr.id)
    }
  }

  // ═════════════ SMENA ═════════════
  private currentShiftRaw(): ShiftDbRow | undefined {
    return this.db.get<ShiftDbRow>('SELECT * FROM shifts WHERE closed_at IS NULL ORDER BY id DESC LIMIT 1')
  }

  /** To'lov/qarz undirish uchun ochiq smena shart */
  private requireShift(): void {
    if (!this.currentShiftRaw()) fail("Avval smenani oching (yuqoridagi «Smenani ochish» tugmasi) — smenasiz to'lov qabul qilinmaydi")
  }

  private toShiftRow(r: ShiftDbRow, names: Map<Id, string>, withSummary: boolean): ShiftRow {
    const shift: Shift = {
      id: r.id, openedAt: r.opened_at, openedBy: r.opened_by, openedByName: names.get(r.opened_by) ?? '',
      closedAt: r.closed_at, closedBy: r.closed_by, closedByName: r.closed_by != null ? names.get(r.closed_by) ?? '' : null, autoClosed: !!r.auto_closed
    }
    return { shift, summary: withSummary ? this.shiftSummary(r) : null }
  }

  private shiftSummary(r: ShiftDbRow): ShiftSummary {
    const to = r.closed_at ?? this.now() + 1
    const x = this.salesCore({ from: r.opened_at, to: Math.max(to, r.opened_at) })
    return {
      total: x.total,
      byMethod: { ...x.byMethod },
      discounts: x.discounts,
      discountCount: x.discountCount,
      sessionsCount: x.sessionsCount,
      barSalesCount: x.barSales.count,
      expenses: x.cashDrawer.expenses,
      waiterPayouts: x.cashDrawer.waiterPayouts,
      kitchenPayouts: x.cashDrawer.kitchenPayouts,
      debtCollected: x.cashDrawer.debtCollected,
      debtPaidTotal: x.debtPayments.cash + x.debtPayments.card + x.debtPayments.terminal,
      waiterShare: x.shares.waiters,
      kitchenShare: x.shares.kitchen,
      voidedCount: x.voided.count,
      refunds: x.voided.refund,
      expectedCash: x.cashDrawer.expected
    }
  }

  /** Ichki: oxirgi smenalar (ruxsatsiz) — Telegram sinxronizatsiyasi uchun. */
  shiftRowsInternal(limit: number): ShiftRow[] {
    const names = this.staffNames()
    return this.db.all<ShiftDbRow>('SELECT * FROM shifts ORDER BY id DESC LIMIT ?', [limit]).map((r) => this.toShiftRow(r, names, true))
  }

  shifts: PosApi['shifts'] = {
    current: async () => {
      const me = this.requireLogin()
      const r = this.currentShiftRaw()
      if (!r) return null
      const allow = this.viewer || this.can(me.role, 'session.pay') || this.can(me.role, 'reports.view')
      return this.toShiftRow(r, this.staffNames(), allow)
    },

    open: async () => {
      const me = this.need('session.pay')
      const now = this.now()
      let prevId: number | null = null
      const id = this.db.tx(() => {
        const prev = this.currentShiftRaw()
        if (prev) {
          prevId = prev.id
          this.db.run('UPDATE shifts SET closed_at=?, closed_by=?, auto_closed=1 WHERE id=?', [now, me.id, prev.id])
        }
        return this.db.insert('INSERT INTO shifts(opened_at, opened_by) VALUES(?,?)', [now, me.id])
      })
      const names = this.staffNames()
      const closed = prevId != null ? this.toShiftRow(this.db.get<ShiftDbRow>('SELECT * FROM shifts WHERE id=?', [prevId])!, names, true) : null
      const shift = this.toShiftRow(this.db.get<ShiftDbRow>('SELECT * FROM shifts WHERE id=?', [id])!, names, true)
      if (closed) this.events.emit('shiftClosed', closed)
      this.events.emit('shiftOpened', shift)
      return { shift, closed }
    },

    close: async () => {
      const me = this.need('session.pay')
      const cur = this.currentShiftRaw()
      if (!cur) fail("Ochiq smena yo'q")
      this.db.tx(() => this.db.run('UPDATE shifts SET closed_at=?, closed_by=?, auto_closed=0 WHERE id=?', [this.now(), me.id, cur.id]))
      const row = this.toShiftRow(this.db.get<ShiftDbRow>('SELECT * FROM shifts WHERE id=?', [cur.id])!, this.staffNames(), true)
      this.events.emit('shiftClosed', row)
      return row
    },

    list: async (limit) => {
      this.needRead('reports.view')
      const n = isInt(limit) ? Math.min(Math.max(limit, 1), 200) : 30
      return this.shiftRowsInternal(n)
    }
  }

  // ═════════════ OSHXONA ═════════════
  /** Smena davomida (opened_at ≤ yopilgan vaqt < closed_at; ochiq smenada — hozirgacha) yopilgan sessiyalardagi oshxona savdosi va ulushi */
  private kitchenShiftTotals(sh: ShiftDbRow): { sales: number; due: number; orders: number } {
    const to = sh.closed_at ?? this.now() + 1
    const out = { sales: 0, due: 0, orders: 0 }
    for (const s of this.db.all<{ kitchen_sales: number; kitchen_share_pct: number | null }>(
      `SELECT kitchen_sales, kitchen_share_pct FROM sessions WHERE status='closed' AND cancelled=0 AND kitchen_sales > 0 AND closed_at>=? AND closed_at<?`,
      [sh.opened_at, Math.max(to, sh.opened_at)]
    )) {
      out.sales += s.kitchen_sales
      out.due += waiterCommission(s.kitchen_sales, s.kitchen_share_pct ?? 100)
      out.orders++
    }
    return out
  }

  kitchen: PosApi['kitchen'] = {
    daily: async (month) => {
      this.needRead('kitchen.view')
      const r = monthRange(month)
      const days = new Map<string, KitchenDayRow>()
      const row = (day: string): KitchenDayRow => {
        let x = days.get(day)
        if (!x) {
          x = { day, sales: 0, due: 0, paid: 0, balance: 0, orders: 0 }
          days.set(day, x)
        }
        return x
      }
      for (const s of this.db.all<{ closed_at: number; kitchen_sales: number; kitchen_share_pct: number | null }>(
        `SELECT closed_at, kitchen_sales, kitchen_share_pct FROM sessions
         WHERE status='closed' AND cancelled=0 AND kitchen_sales > 0 AND closed_at>=? AND closed_at<?`,
        [r.from, r.to]
      )) {
        const x = row(localDay(s.closed_at))
        x.sales += s.kitchen_sales
        // Sessiya yopilgan paytdagi (muzlatilgan) ulush
        x.due += waiterCommission(s.kitchen_sales, s.kitchen_share_pct ?? 100)
        x.orders++
      }
      for (const p of this.db.all<{ day: string; a: number }>(
        'SELECT day, SUM(amount) AS a FROM kitchen_payouts WHERE day LIKE ? GROUP BY day',
        [r.month + '-%']
      )) row(p.day).paid += p.a ?? 0
      for (const x of days.values()) x.balance = x.due - x.paid
      return Array.from(days.values()).sort((a, b) => a.day.localeCompare(b.day))
    },

    range: async (range) => {
      this.needRead('kitchen.view')
      const { from, to } = this.checkRange(range)
      const days = new Map<string, KitchenDayRow>()
      const row = (day: string): KitchenDayRow => {
        let x = days.get(day)
        if (!x) {
          x = { day, sales: 0, due: 0, paid: 0, balance: 0, orders: 0 }
          days.set(day, x)
        }
        return x
      }
      const out: KitchenRangeReport = { range: { from, to }, orders: 0, sales: 0, due: 0, paid: 0, balance: 0, days: [], payouts: [] }
      for (const s of this.db.all<{ closed_at: number; kitchen_sales: number; kitchen_share_pct: number | null }>(
        `SELECT closed_at, kitchen_sales, kitchen_share_pct FROM sessions
         WHERE status='closed' AND cancelled=0 AND kitchen_sales > 0 AND closed_at>=? AND closed_at<?`,
        [from, to]
      )) {
        const due = waiterCommission(s.kitchen_sales, s.kitchen_share_pct ?? 100)
        const x = row(localDay(s.closed_at))
        x.sales += s.kitchen_sales
        x.due += due
        x.orders++
        out.orders++
        out.sales += s.kitchen_sales
        out.due += due
      }
      out.payouts = this.db
        .all<KitchenPayoutRow>('SELECT * FROM kitchen_payouts WHERE at>=? AND at<? ORDER BY at DESC, id DESC', [from, to])
        .map(toKitchenPayout)
      for (const p of out.payouts) {
        row(localDay(p.at)).paid += p.amount
        out.paid += p.amount
      }
      for (const x of days.values()) x.balance = x.due - x.paid
      out.balance = out.due - out.paid
      out.days = Array.from(days.values()).sort((a, b) => a.day.localeCompare(b.day))
      return out
    },

    history: async (range) => {
      this.needRead('kitchen.view')
      const { from, to } = this.checkRange(range)
      return this.db
        .all<{
          id: number; session_id: number; skind: SessionKind; status: 'open' | 'closed'; receipt_no: number | null; room_name: string | null
          created_at: number; name: string; qty: number; returned_qty: number; unit_price: number; by_name: string | null; waiter_name: string | null
        }>(
          `SELECT l.id, l.session_id, s.kind AS skind, s.status, s.receipt_no, rm.name AS room_name, l.created_at, l.name, l.qty, l.returned_qty,
             l.unit_price, cb.name AS by_name, w.name AS waiter_name
           FROM order_lines l JOIN sessions s ON s.id=l.session_id LEFT JOIN rooms rm ON rm.id=s.room_id
           LEFT JOIN staff cb ON cb.id=l.created_by LEFT JOIN staff w ON w.id=l.waiter_id
           WHERE l.kind='product' AND l.department='kitchen' AND s.cancelled=0 AND l.created_at>=? AND l.created_at<?
           ORDER BY l.created_at DESC, l.id DESC LIMIT 5000`,
          [from, to]
        )
        .map((r): KitchenSaleRow => ({
          lineId: r.id,
          sessionId: r.session_id,
          receiptNo: r.receipt_no ?? null,
          roomName: r.skind === 'bar' ? BAR_ROOM.name : r.room_name ?? '',
          status: r.status,
          at: r.created_at,
          name: r.name,
          qty: r.qty,
          returnedQty: r.returned_qty,
          unitPrice: r.unit_price,
          amount: (r.qty - r.returned_qty) * r.unit_price,
          addedBy: r.by_name ?? '',
          waiterName: r.waiter_name ?? null
        }))
    },

    shifts: async (month) => {
      this.needRead('kitchen.view')
      const r = monthRange(month)
      const names = this.staffNames()
      return this.db
        .all<ShiftDbRow>('SELECT * FROM shifts WHERE opened_at>=? AND opened_at<? ORDER BY id DESC', [r.from, r.to])
        .map((sh): KitchenShiftRow => {
          const k = this.kitchenShiftTotals(sh)
          const paid = this.db.get<{ a: number | null }>('SELECT SUM(amount) AS a FROM kitchen_payouts WHERE shift_id=?', [sh.id])?.a ?? 0
          return {
            shiftId: sh.id, openedAt: sh.opened_at, closedAt: sh.closed_at, openedByName: names.get(sh.opened_by) ?? '',
            sales: k.sales, due: k.due, paid, balance: k.due - paid, orders: k.orders
          }
        })
    },

    payout: async (shiftId, amount, note, method) => {
      const me = this.need('staff.manage')
      const pm = payoutMethod(method)
      if (!isInt(shiftId)) fail('Smena topilmadi')
      const sh = this.db.get<ShiftDbRow>('SELECT * FROM shifts WHERE id=?', [shiftId])
      if (!sh) fail('Smena topilmadi')
      reqInt(amount, "Summa musbat butun son bo'lishi kerak", 1, 1_000_000_000)
      // Smena balansidan ortiq pul berib bo'lmaydi (smena yopilgan bo'lsa ham qoldiq berilishi mumkin)
      const due = this.kitchenShiftTotals(sh).due
      const given = this.db.get<{ a: number | null }>('SELECT SUM(amount) AS a FROM kitchen_payouts WHERE shift_id=?', [sh.id])?.a ?? 0
      if (amount > due - given) fail(`Oshxonaning balansi yetarli emas (berilishi mumkin: ${Math.max(0, due - given)} so'm)`)
      const now = this.now()
      const id = this.db.tx(() =>
        this.db.insert('INSERT INTO kitchen_payouts(day, amount, note, at, by, shift_id, method) VALUES(?,?,?,?,?,?,?)', [localDay(now), amount, optText(note, 200), now, me.id, sh.id, pm])
      )
      return toKitchenPayout(this.db.get<KitchenPayoutRow>('SELECT * FROM kitchen_payouts WHERE id=?', [id])!)
    },

    payouts: async (month) => {
      this.needRead('kitchen.view')
      const r = monthRange(month)
      return this.db
        .all<KitchenPayoutRow>('SELECT * FROM kitchen_payouts WHERE day LIKE ? ORDER BY day, at, id', [r.month + '-%'])
        .map(toKitchenPayout)
    },

    reprint: async (sessionId) => {
      const me = this.need('session.manage')
      const s = this.sessionRow(sessionId)
      if (s.cancelled) fail('Sessiya bekor qilingan')
      const lines = this.db.all<LineRow>(
        "SELECT * FROM order_lines WHERE session_id=? AND kind='product' AND (department='kitchen' OR print_ticket=1) AND qty>returned_qty ORDER BY id",
        [s.id]
      )
      if (lines.length === 0) fail("Bu buyurtmada oshxona mahsulotlari yo'q")
      // Nom + sotuv narxi bo'yicha guruhlanadi (narxi turlicha qatorlar alohida chiqadi)
      const byKey = new Map<string, { name: string; qty: number; price: number }>()
      for (const l of lines) {
        const key = `${l.name}\u0000${l.unit_price}`
        const cur = byKey.get(key) ?? { name: l.name, qty: 0, price: l.unit_price }
        cur.qty += l.qty - l.returned_qty
        byKey.set(key, cur)
      }
      const items = Array.from(byKey.values())
      const names = this.staffNames()
      const waiterIds = Array.from(new Set(lines.map((l) => l.waiter_id).filter((x): x is number => x != null)))
      const waiterName = waiterIds.length ? waiterIds.map((id) => names.get(id) ?? '').join(', ') : null
      const settings = this.loadSettings()
      const now = this.now()
      const ticketId = this.db.tx(() => this.insertKitchenTicket(s.id, 'reprint', items, me.id, now))
      const err = await this.printKitchenTicket(ticketId, settings, {
        kind: 'reprint', orderNo: ticketId, roomName: this.sessionRoomName(s.id), items, waiterName, addedBy: this.staffLabel(me), at: now
      })
      if (err) fail(err)
    }
  }

  // ═════════════ STAFF ═════════════
  staff: PosApi['staff'] = {
    list: async () => {
      this.requireLogin()
      return this.db
        .all<StaffRow>("SELECT * FROM staff ORDER BY active DESC, CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'cashier' THEN 2 ELSE 3 END, name")
        .map(toStaff)
    },

    save: async (input: Partial<Staff> & StaffInput) => {
      this.need('staff.manage')
      const name = reqText(input.name, 'Xodim ismini kiriting', 60)
      const role = input.role
      if (role !== 'owner' && role !== 'admin' && role !== 'cashier' && role !== 'waiter') fail("Lavozim noto'g'ri")
      const active = bool(input.active, true)
      const pin = typeof input.pin === 'string' ? input.pin : ''
      const cur = input.id != null ? this.staffRow(input.id) : undefined
      if (input.id != null && !cur) fail('Xodim topilmadi')
      const isProvider = bool(input.isProvider, cur ? !!cur.is_provider : false)
      // 'waiter' rolidagi xodim har doim ofitsiant; admin/kassir ham ofitsiant bo'lishi mumkin
      const isWaiter = role === 'waiter' ? true : bool(input.isWaiter, cur ? !!cur.is_waiter : false)
      const commissionPct = input.commissionPct === undefined ? (cur ? cur.commission_pct ?? 0 : 0) : reqPct(input.commissionPct)
      if (cur) {
        if (pin && !isValidPin(pin)) fail("PIN 4–8 ta raqamdan iborat bo'lishi kerak")
        if (cur.role === 'owner' && cur.active && (role !== 'owner' || !active)) {
          const owners = this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM staff WHERE role='owner' AND active=1")?.n ?? 0
          if (owners <= 1) fail("Kamida bitta faol ega bo'lishi kerak")
        }
        this.db.tx(() => {
          this.db.run('UPDATE staff SET name=?, role=?, active=?, is_provider=?, is_waiter=?, commission_pct=? WHERE id=?', [
            name, role, b2i(active), b2i(isProvider), b2i(isWaiter), commissionPct, cur.id
          ])
          if (pin) this.db.run('UPDATE staff SET pin_hash=? WHERE id=?', [hashPin(pin), cur.id])
        })
        this.loginFails.delete(cur.id)
        return toStaff(this.staffRow(cur.id)!)
      }
      if (!isValidPin(pin)) fail("PIN 4–8 ta raqamdan iborat bo'lishi kerak")
      const id = this.db.tx(() =>
        this.db.insert(
          'INSERT INTO staff(name, role, pin_hash, active, is_provider, is_waiter, commission_pct, created_at) VALUES(?,?,?,?,?,?,?,?)',
          [name, role, hashPin(pin), b2i(active), b2i(isProvider), b2i(isWaiter), commissionPct, this.now()]
        )
      )
      return toStaff(this.staffRow(id)!)
    },

    changePin: async (staffId, newPin) => {
      this.noViewer()
      const me = this.requireLogin()
      if (me.id !== staffId && !this.can(me.role, 'staff.manage')) fail(PERMISSION_DENIED)
      const cur = this.staffRow(staffId)
      if (!cur) fail('Xodim topilmadi')
      if (!isValidPin(newPin)) fail("PIN 4–8 ta raqamdan iborat bo'lishi kerak")
      this.db.tx(() => this.db.run('UPDATE staff SET pin_hash=? WHERE id=?', [hashPin(newPin), cur.id]))
      this.loginFails.delete(cur.id)
    }
  }

  /**
   * Ofitsiantlar haqi oraliq bo'yicha (yopilgan, bekor qilinmagan sessiyalar):
   *  - eski sessiyalar (sessions.waiter_id) — muzlatilgan product_sales/waiter_commission;
   *  - yangi — qatorlar (order_lines.waiter_id): faol summa × qator foizi (yaxlitlash qator bo'yicha). Bar savdosi kirmaydi.
   */
  private waiterAgg(from: number, to: number): Map<Id, { sessions: Set<number>; productSales: number; commission: number }> {
    const m = new Map<Id, { sessions: Set<number>; productSales: number; commission: number }>()
    const get = (id: Id) => {
      let x = m.get(id)
      if (!x) {
        x = { sessions: new Set<number>(), productSales: 0, commission: 0 }
        m.set(id, x)
      }
      return x
    }
    for (const s of this.db.all<{ id: number; waiter_id: number; product_sales: number | null; waiter_commission: number | null }>(
      `SELECT id, waiter_id, product_sales, waiter_commission FROM sessions
       WHERE kind='room' AND waiter_id IS NOT NULL AND status='closed' AND cancelled=0 AND closed_at>=? AND closed_at<?`,
      [from, to]
    )) {
      const x = get(s.waiter_id)
      x.sessions.add(s.id)
      x.productSales += s.product_sales ?? 0
      x.commission += s.waiter_commission ?? 0
    }
    for (const l of this.db.all<LineRow>(
      `SELECT l.* FROM order_lines l JOIN sessions s ON s.id=l.session_id
       WHERE l.kind='product' AND l.waiter_id IS NOT NULL AND l.qty>l.returned_qty AND s.kind='room' AND s.waiter_id IS NULL
         AND s.status='closed' AND s.cancelled=0 AND s.closed_at>=? AND s.closed_at<?`,
      [from, to]
    )) {
      const x = get(l.waiter_id!)
      x.sessions.add(l.session_id)
      x.productSales += (l.qty - l.returned_qty) * l.unit_price
      x.commission += lineCommission(l)
    }
    return m
  }

  // ═════════════ EXPENSES / PROFIT ═════════════
  private expenseCategoryRow(id: unknown): { id: number; name: string; active: number } {
    const c = isInt(id) ? this.db.get<{ id: number; name: string; active: number }>('SELECT * FROM expense_categories WHERE id=?', [id]) : undefined
    if (!c) fail('Xarajat turi topilmadi')
    return c
  }

  private expenseById(id: Id): Expense {
    const r = this.db.get<ExpenseRow>(`${EXPENSE_SELECT} WHERE e.id=?`, [id])
    if (!r) fail('Xarajat topilmadi')
    return toExpense(r)
  }

  /** Oraliqdagi (ms, [from, to)) mahalliy kunlar xarajatlari; bo'sh oraliq — hech narsa */
  private expenseRows(from: number, to: number): ExpenseRow[] {
    if (to <= from) return []
    return this.db.all<ExpenseRow>(`${EXPENSE_SELECT} WHERE e.day>=? AND e.day<=? ORDER BY e.day, e.id`, [localDay(from), localDay(to - 1)])
  }

  expenses: PosApi['expenses'] = {
    list: async (range) => {
      this.needRead('expense.view')
      const { from, to } = this.checkRange(range)
      return this.expenseRows(from, to).map(toExpense)
    },

    save: async (e) => {
      const me = this.need('expense.manage')
      if (!e || typeof e !== 'object') fail("Xarajat ma'lumotlari noto'g'ri")
      const d = dayStart(e.day)
      if (d.day > localDay(this.now())) fail("Kelajak kun uchun xarajat yozib bo'lmaydi")
      const amount = reqInt(e.amount, "Summa musbat butun son bo'lishi kerak", 1, 1_000_000_000_000)
      const note = typeof e.note === 'string' ? e.note.trim() : ''
      if (note.length > 200) fail("Izoh juda uzun (ko'pi bilan 200 belgi)")
      const cat = this.expenseCategoryRow(e.categoryId)
      if (e.id != null) {
        const cur = isInt(e.id) ? this.db.get<{ id: number; category_id: number }>('SELECT id, category_id FROM expenses WHERE id=?', [e.id]) : undefined
        if (!cur) fail('Xarajat topilmadi')
        if (!cat.active && cat.id !== cur.category_id) fail('Xarajat turi faol emas')
        this.db.tx(() =>
          this.db.run('UPDATE expenses SET day=?, category_id=?, amount=?, note=? WHERE id=?', [d.day, cat.id, amount, note, cur.id])
        )
        return this.expenseById(cur.id)
      }
      if (!cat.active) fail('Xarajat turi faol emas')
      const id = this.db.tx(() =>
        this.db.insert('INSERT INTO expenses(day, category_id, amount, note, created_by, created_at) VALUES(?,?,?,?,?,?)', [
          d.day, cat.id, amount, note, me.id, this.now()
        ])
      )
      return this.expenseById(id)
    },

    remove: async (id) => {
      this.need('expense.manage')
      if (!isInt(id) || !this.db.get('SELECT id FROM expenses WHERE id=?', [id])) fail('Xarajat topilmadi')
      this.db.tx(() => this.db.run('DELETE FROM expenses WHERE id=?', [id]))
    },

    categories: async () => {
      this.needRead('expense.view')
      return this.db.all<{ id: number; name: string; active: number }>('SELECT * FROM expense_categories ORDER BY id').map(toExpenseCategory)
    },

    saveCategory: async (c) => {
      this.need('expense.manage')
      if (!c || typeof c !== 'object') fail("Xarajat turi ma'lumotlari noto'g'ri")
      const name = reqText(c.name, 'Xarajat turi nomini kiriting', 60)
      const dup = this.db.get<{ id: number }>('SELECT id FROM expense_categories WHERE name=? COLLATE NOCASE', [name])
      if (dup && dup.id !== c.id) fail('Bunday xarajat turi allaqachon bor')
      const active = bool(c.active, true)
      const id = this.db.tx(() => {
        if (c.id != null) {
          const cur = this.expenseCategoryRow(c.id)
          this.db.run('UPDATE expense_categories SET name=?, active=? WHERE id=?', [name, b2i(active), cur.id])
          return cur.id
        }
        return this.db.insert('INSERT INTO expense_categories(name, active) VALUES(?,?)', [name, b2i(active)])
      })
      return toExpenseCategory(this.expenseCategoryRow(id))
    }
  }

  profit: PosApi['profit'] = {
    report: async (range) => {
      this.needRead('profit.view')
      const { from, to } = this.checkRange(range)
      const days = new Map<string, { revenue: number; expenses: number; cost: number }>()
      const day = (k: string) => {
        let x = days.get(k)
        if (!x) {
          x = { revenue: 0, expenses: 0, cost: 0 }
          days.set(k, x)
        }
        return x
      }
      const r: ProfitReport = {
        range: { from, to }, revenue: 0, serviceCharge: 0, cogs: 0, noCostSales: 0, waiterCommission: 0, kitchenDue: 0,
        expenses: 0, expensesByCategory: [], netProfit: 0, marginPct: 0, debtIssued: 0, byDay: []
      }
      const sessions = this.db.all<SessionRow>(
        "SELECT * FROM sessions WHERE status='closed' AND cancelled=0 AND closed_at>=? AND closed_at<?",
        [from, to]
      )
      const byId = new Map<number, { s: SessionRow; day: string }>()
      for (const s of sessions) {
        const k = localDay(s.closed_at ?? s.opened_at)
        byId.set(s.id, { s, day: k })
        const x = day(k)
        const total = s.total ?? 0
        // Oshxona ulushi va eski (sessiyadagi) ofitsiant haqi — reports/kitchen bilan bir xil muzlatilgan manba
        const kitchen = s.kitchen_sales && s.kitchen_sales > 0 ? waiterCommission(s.kitchen_sales, s.kitchen_share_pct ?? 100) : 0
        const legacy = s.kind === 'room' && s.waiter_id != null ? s.waiter_commission ?? 0 : 0
        r.revenue += total
        r.serviceCharge += s.service_charge ?? 0
        r.kitchenDue += kitchen
        r.waiterCommission += legacy
        x.revenue += total
        x.cost += kitchen + legacy
      }
      if (sessions.length) {
        const inList = sessions.map((s) => s.id).join(',')
        for (const l of this.db.all<LineRow>(`SELECT * FROM order_lines WHERE kind='product' AND session_id IN (${inList})`)) {
          const q = l.qty - l.returned_qty
          if (q <= 0) continue
          const { s, day: k } = byId.get(l.session_id)!
          const x = day(k)
          const cogs = q * (l.cost_price ?? 0)
          r.cogs += cogs
          x.cost += cogs
          if (!l.cost_price) r.noCostSales += q * l.unit_price
          if (l.waiter_id != null && s.kind === 'room' && s.waiter_id == null) {
            const c = lineCommission(l)
            r.waiterCommission += c
            x.cost += c
          }
        }
      }
      const byCat = new Map<Id, { categoryId: Id; name: string; amount: number }>()
      for (const e of this.expenseRows(from, to)) {
        r.expenses += e.amount
        day(e.day).expenses += e.amount
        const c = byCat.get(e.category_id) ?? { categoryId: e.category_id, name: e.category_name, amount: 0 }
        c.amount += e.amount
        byCat.set(e.category_id, c)
      }
      r.expensesByCategory = Array.from(byCat.values()).sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name))
      r.netProfit = r.revenue - r.cogs - r.waiterCommission - r.kitchenDue - r.expenses
      r.marginPct = r.revenue > 0 ? Math.round((r.netProfit / r.revenue) * 1000) / 10 : 0
      r.debtIssued = this.db.get<{ a: number | null }>('SELECT SUM(amount) AS a FROM debts WHERE created_at>=? AND created_at<?', [from, to])?.a ?? 0
      r.byDay = Array.from(days, ([k, x]) => ({ day: k, revenue: x.revenue, expenses: x.expenses, profit: x.revenue - x.cost - x.expenses }))
        .filter((x) => x.revenue !== 0 || x.expenses !== 0)
        .sort((a, b) => a.day.localeCompare(b.day))
      return r
    }
  }

  // ═════════════ WAITERS ═════════════
  waiters: PosApi['waiters'] = {
    list: async () => {
      if (!this.viewer && !this.can(this.requireLogin().role, 'waiters.view')) this.need('session.open')
      else this.requireLogin()
      return this.db.all<StaffRow>('SELECT * FROM staff WHERE active=1 AND is_waiter=1 ORDER BY name, id').map(toStaff)
    },

    monthly: async (month) => {
      this.needRead('waiters.view')
      const r = monthRange(month)
      const agg = this.waiterAgg(r.from, r.to)
      const paidRows = this.db.all<{ staff_id: number; a: number | null }>(
        'SELECT staff_id, SUM(amount) AS a FROM waiter_payouts WHERE month=? GROUP BY staff_id',
        [r.month]
      )
      const ids = new Set<number>()
      for (const w of this.db.all<{ id: number }>('SELECT id FROM staff WHERE is_waiter=1 AND active=1')) ids.add(w.id)
      for (const id of agg.keys()) ids.add(id)
      for (const p of paidRows) ids.add(p.staff_id)
      const rows: WaiterMonthRow[] = []
      for (const id of ids) {
        const st = this.staffRow(id)
        if (!st) continue
        const a = agg.get(id)
        const commission = a?.commission ?? 0
        const paid = paidRows.find((x) => x.staff_id === id)?.a ?? 0
        rows.push({
          staffId: id,
          name: st.name,
          commissionPct: st.commission_pct ?? 0,
          sessions: a?.sessions.size ?? 0,
          productSales: a?.productSales ?? 0,
          commission,
          paid,
          balance: commission - paid
        })
      }
      return rows.sort((x, y) => x.name.localeCompare(y.name) || x.staffId - y.staffId)
    },

    sessions: async (staffId, month) => {
      this.needRead('waiters.view')
      const r = monthRange(month)
      const sid = isInt(staffId) ? staffId : -1
      const out: WaiterSessionRow[] = []
      // Eski (sessiyaga biriktirilgan) — muzlatilgan summalar
      for (const x of this.db.all<{ id: number; closed_at: number; room_name: string | null; product_sales: number | null; waiter_pct: number; waiter_commission: number | null }>(
        `SELECT s.id, s.closed_at, rm.name AS room_name, s.product_sales, s.waiter_pct, s.waiter_commission
         FROM sessions s LEFT JOIN rooms rm ON rm.id=s.room_id
         WHERE s.kind='room' AND s.waiter_id=? AND s.status='closed' AND s.cancelled=0 AND s.closed_at>=? AND s.closed_at<?`,
        [sid, r.from, r.to]
      ))
        out.push({
          sessionId: x.id, closedAt: x.closed_at, roomName: x.room_name ?? '', productSales: x.product_sales ?? 0,
          pct: x.waiter_pct ?? 0, commission: x.waiter_commission ?? 0
        })
      // Yangi — ofitsiantning qatorlari, sessiya (xona) bo'yicha
      const bySession = new Map<number, WaiterSessionRow & { pcts: Set<number> }>()
      for (const l of this.db.all<LineRow & { closed_at: number; room_name: string | null; skind: SessionKind }>(
        `SELECT l.*, s.closed_at, rm.name AS room_name, s.kind AS skind FROM order_lines l JOIN sessions s ON s.id=l.session_id
         LEFT JOIN rooms rm ON rm.id=s.room_id
         WHERE l.kind='product' AND l.waiter_id=? AND l.qty>l.returned_qty AND s.waiter_id IS NULL
           AND s.status='closed' AND s.cancelled=0 AND s.closed_at>=? AND s.closed_at<?`,
        [sid, r.from, r.to]
      )) {
        if (l.skind === 'bar') continue
        const x = bySession.get(l.session_id) ?? {
          sessionId: l.session_id, closedAt: l.closed_at, roomName: l.room_name ?? '', productSales: 0, pct: l.waiter_pct ?? 0, commission: 0, pcts: new Set<number>()
        }
        x.productSales += (l.qty - l.returned_qty) * l.unit_price
        x.commission += lineCommission(l)
        x.pcts.add(l.waiter_pct ?? 0)
        bySession.set(l.session_id, x)
      }
      for (const { pcts, ...x } of bySession.values()) {
        // Sessiya ichida foiz o'zgargan bo'lsa — samarali foiz
        if (pcts.size > 1) x.pct = x.productSales > 0 ? Math.round((x.commission * 10000) / x.productSales) / 100 : 0
        out.push(x)
      }
      return out.sort((a, b) => a.closedAt - b.closedAt || a.sessionId - b.sessionId)
    },

    payout: async (staffId, month, amount, note, method) => {
      const me = this.need('staff.manage')
      const pm = payoutMethod(method)
      const r = monthRange(month)
      if (r.from > this.now()) fail("Kelajak oy uchun pul berib bo'lmaydi")
      const st = isInt(staffId) ? this.staffRow(staffId) : undefined
      if (!st) fail('Xodim topilmadi')
      const hasSessions =
        (this.db.get<{ n: number }>(
          'SELECT (SELECT COUNT(*) FROM sessions WHERE waiter_id=?) + (SELECT COUNT(*) FROM order_lines WHERE waiter_id=?) AS n',
          [st.id, st.id]
        )?.n ?? 0) > 0
      if (!st.is_waiter && !hasSessions) fail('Xodim ofitsiant emas')
      reqInt(amount, "Summa musbat butun son bo'lishi kerak", 1, 1_000_000_000)
      // Balansdan ortiq pul berib bo'lmaydi (manfiy qoldiq bo'lmasin)
      const earned = this.waiterAgg(r.from, r.to).get(st.id)?.commission ?? 0
      const given = this.db.get<{ a: number | null }>('SELECT SUM(amount) AS a FROM waiter_payouts WHERE staff_id=? AND month=?', [st.id, r.month])?.a ?? 0
      if (amount > earned - given) fail(`Ofitsiantning balansi yetarli emas (berilishi mumkin: ${Math.max(0, earned - given)} so'm)`)
      const id = this.db.tx(() =>
        this.db.insert('INSERT INTO waiter_payouts(staff_id, month, amount, note, at, by, method) VALUES(?,?,?,?,?,?,?)', [
          st.id, r.month, amount, optText(note, 200), this.now(), me.id, pm
        ])
      )
      return toPayout(this.db.get<PayoutRow>('SELECT * FROM waiter_payouts WHERE id=?', [id])!)
    },

    payouts: async (staffId, month) => {
      this.needRead('waiters.view')
      const r = monthRange(month)
      return this.db
        .all<PayoutRow>('SELECT * FROM waiter_payouts WHERE staff_id=? AND month=? ORDER BY at, id', [isInt(staffId) ? staffId : -1, r.month])
        .map(toPayout)
    }
  }

  // ═════════════ SETTINGS ═════════════
  settings: PosApi['settings'] = {
    // Kirishdan oldin ham kerak (qulf ekrani, biznes nomi) — maxfiy ma'lumot yo'q.
    get: async () => this.loadSettings(),

    save: async (s) => {
      const me = this.need('settings.manage')
      const prev = this.loadSettings()
      const clean = sanitizeSettings(s, prev)
      if (me.role !== 'owner') {
        for (const role of EDITABLE_ROLES) {
          if (clean.rolePermissions[role].includes('settings.manage') && !prev.rolePermissions[role].includes('settings.manage')) {
            fail("Sozlamalar ruxsatini faqat ega bera oladi")
          }
        }
      }
      this.db.tx(() => this.storeSettings(clean))
      return this.loadSettings()
    }
  }

  // ═════════════ REPORTS ═════════════
  reports: PosApi['reports'] = {
    sales: async (range: ReportRange, filter?: SalesFilter): Promise<SalesReport> => {
      this.needRead('reports.view')
      return this.salesCore(range, filter)
    },

    returns: async (range) => {
      this.needRead('reports.view')
      const { from, to } = this.checkRange(range)
      return this.db
        .all<{ at: number; name: string; qty: number; unit_price: number; reason: string; by_name: string | null; room_name: string }>(
          `SELECT r.at, l.name, r.qty, l.unit_price, r.reason, st.name AS by_name,
             CASE WHEN s.kind='bar' THEN ? ELSE rm.name END AS room_name
           FROM returns r JOIN order_lines l ON l.id=r.line_id JOIN sessions s ON s.id=r.session_id
           LEFT JOIN rooms rm ON rm.id=s.room_id LEFT JOIN staff st ON st.id=r.by
           WHERE r.at>=? AND r.at<? ORDER BY r.at DESC, r.id DESC`,
          [BAR_ROOM.name, from, to]
        )
        .map((r) => ({
          at: r.at,
          productName: r.name,
          qty: r.qty,
          amount: r.qty * r.unit_price,
          reason: r.reason,
          by: r.by_name ?? '',
          roomName: r.room_name
        }))
    },

    sessions: async (range) => {
      this.needRead('history.view')
      const { from, to } = this.checkRange(range)
      const sessions = this.db.all<SessionRow & { room_name: string; staff_name: string | null; cashier_name: string | null }>(
        `SELECT s.*, r.name AS room_name, st.name AS staff_name, cs.name AS cashier_name FROM sessions s
         LEFT JOIN rooms r ON r.id=s.room_id LEFT JOIN staff st ON st.id=s.opened_by LEFT JOIN staff cs ON cs.id=s.closed_by
         WHERE s.status='closed' AND s.cancelled=0 AND s.closed_at>=? AND s.closed_at<? ORDER BY s.closed_at DESC`,
        [from, to]
      )
      const ids = sessions.map((s) => s.id)
      const inList = ids.length ? ids.join(',') : '-1'
      const lines = this.db.all<LineRow>(
        `SELECT * FROM order_lines WHERE session_id IN (${inList})`
      )
      const guests = this.db.all<GuestRow>(
        `SELECT * FROM guests WHERE session_id IN (${inList})`
      )
      const pays = this.db.all<PaymentRow>(
        `SELECT * FROM payments WHERE session_id IN (${inList})`
      )

      return sessions.map((s) => {
        const sessionLines = lines.filter((l) => l.session_id === s.id)
        const sessionGuests = guests.filter((g) => g.session_id === s.id)
        const sessionPays = pays.filter((p) => p.session_id === s.id)

        let productSales = 0
        let serviceRevenue = 0
        const items: { name: string; qty: number; amount: number }[] = []

        for (const l of sessionLines) {
          const q = l.qty - l.returned_qty
          if (q <= 0) continue
          const amount = q * l.unit_price
          if (l.kind === 'product') {
            productSales += amount
          } else {
            serviceRevenue += amount
          }
          items.push({ name: l.name, qty: q, amount })
        }

        const paymentMethods = sessionPays.length > 0
          ? sessionPays.map((p) => {
            const methods: Record<string, string> = {
              cash: 'Naqd',
              card: 'Click',
              terminal: 'Terminal',
              debt: 'Qarz'
            }
            return methods[p.method] || p.method
          }).join(', ')
          : '—'

        const total = s.total ?? 0
        const paid = sessionPays.reduce((sum, p) => sum + (p.amount ?? 0), 0)

        return {
          sessionId: s.id,
          roomName: s.kind === 'bar' ? BAR_ROOM.name : s.room_name ?? '',
          roomId: s.kind === 'bar' ? BAR_ROOM.id : s.room_id ?? 0,
          openedAt: s.opened_at,
          closedAt: s.closed_at ?? 0,
          openedBy: s.staff_name ?? '',
          receiptNo: s.receipt_no ?? null,
          cashier: s.cashier_name ?? null,
          guestCount: sessionGuests.length,
          timeTotal: s.time_total ?? 0,
          productSales,
          serviceRevenue,
          discount: s.discount_applied ?? 0,
          serviceCharge: s.service_charge ?? 0,
          total,
          paid,
          paymentMethods,
          payments: sessionPays.map((p) => ({ method: p.method, amount: p.amount })),
          items
        }
      })
    }
  }

  /** Savdo hisoboti (ruxsat tekshiruvisiz — ichki: smena xulosasi, Telegram sinxronizatsiyasi). */
  private salesCore(range: ReportRange, filter?: SalesFilter): SalesReport {
    const { from, to } = this.checkRange(range)
    const allSessions = this.db.all<SessionRow & { room_name: string; staff_name: string | null }>(
      `SELECT s.*, r.name AS room_name, st.name AS staff_name FROM sessions s
       LEFT JOIN rooms r ON r.id=s.room_id LEFT JOIN staff st ON st.id=s.closed_by
       WHERE s.status='closed' AND s.cancelled=0 AND s.closed_at>=? AND s.closed_at<? ORDER BY s.closed_at`,
      [from, to]
    )
    const allPays = this.db.all<PaymentRow>(
      `SELECT * FROM payments WHERE session_id IN (${allSessions.length ? allSessions.map((s) => s.id).join(',') : '-1'})`
    )
    const fMethod = filter && filter.method ? filter.method : null
    if (fMethod && !PAY_METHODS.includes(fMethod)) fail("To'lov usuli noto'g'ri")
    const sessions = allSessions.filter((s) => {
      if (filter && isInt(filter.roomId) && (s.kind === 'bar' ? BAR_ROOM.id : s.room_id ?? 0) !== filter.roomId) return false
      if (filter && isInt(filter.cashierId) && (s.closed_by ?? s.opened_by) !== filter.cashierId) return false
      if (fMethod && !allPays.some((p) => p.session_id === s.id && p.method === fMethod)) return false
      return true
    })
    const ids = sessions.map((s) => s.id)
    const inList = ids.length ? ids.join(',') : '-1'
    const lines = this.db.all<LineRow & { provider_name: string | null }>(
      `SELECT l.*, st.name AS provider_name FROM order_lines l LEFT JOIN staff st ON st.id=l.provider_id
       WHERE l.session_id IN (${inList})`
    )
    const pays = allPays.filter((p) => ids.includes(p.session_id) && (!fMethod || p.method === fMethod))

    const report: SalesReport = {
      range: { from, to },
      // Faqat xona seanslari; xonasiz bar savdolari alohida — barSales.count
      sessionsCount: sessions.filter((s) => s.kind !== 'bar').length,
      timeRevenue: 0,
      productRevenue: 0,
      serviceRevenue: 0,
      discounts: 0,
      discountCount: 0,
      serviceCharge: 0,
      total: 0,
      byMethod: { cash: 0, card: 0, terminal: 0, debt: 0 },
      debtPayments: { cash: 0, card: 0, terminal: 0 },
      shares: { waiters: 0, kitchen: 0 },
      debtCollections: [],
      voided: { count: 0, refund: 0, cashRefund: 0 },
      cashDrawer: { sales: 0, debtCollected: 0, refunds: 0, expenses: 0, waiterPayouts: 0, kitchenPayouts: 0, expected: 0 },
      returnsAmount: 0,
      byDay: [],
      byRoom: [],
      byProduct: [],
      byProvider: [],
      byStaff: [],
      byWaiter: [],
      barSales: { count: 0, total: 0 }
    }
    const byDay = new Map<string, number>()
    const byRoom = new Map<Id, { roomId: Id; roomName: string; sessions: number; total: number }>()
    const byStaff = new Map<Id, { staffId: Id; name: string; sessions: number; total: number }>()
    const names = this.staffNames()
    // Ofitsiantlar: qatorlar bo'yicha (eski sessiyalar — muzlatilgan sessiya haqi); xonasiz bar savdosi kirmaydi
    const byWaiter: SalesReport['byWaiter'] = Array.from(this.waiterAgg(from, to), ([staffId, a]) => ({
      staffId, name: names.get(staffId) ?? '', sessions: a.sessions.size, productSales: a.productSales, commission: a.commission
    }))
    for (const s of sessions) {
      const isBar = s.kind === 'bar'
      const total = s.total ?? 0
      report.timeRevenue += s.time_total ?? 0
      report.discounts += s.discount_applied ?? 0
      if ((s.discount_applied ?? 0) > 0) report.discountCount += 1
      report.serviceCharge += s.service_charge ?? 0
      report.total += total
      const day = localDay(s.closed_at ?? s.opened_at)
      byDay.set(day, (byDay.get(day) ?? 0) + total)
      if (isBar) {
        report.barSales.count++
        report.barSales.total += total
      }
      const roomId = isBar ? BAR_ROOM.id : s.room_id ?? 0
      const r = byRoom.get(roomId) ?? { roomId, roomName: isBar ? BAR_REPORT_ROOM_NAME : s.room_name ?? '', sessions: 0, total: 0 }
      r.sessions++
      r.total += total
      byRoom.set(roomId, r)
      const staffId = s.closed_by ?? s.opened_by
      const st = byStaff.get(staffId) ?? { staffId, name: s.staff_name ?? '', sessions: 0, total: 0 }
      st.sessions++
      st.total += total
      byStaff.set(staffId, st)
    }
    const byProduct = new Map<string, { name: string; qty: number; amount: number }>()
    const byProvider = new Map<Id, { staffId: Id; name: string; count: number; amount: number }>()
    for (const l of lines) {
      const q = l.qty - l.returned_qty
      if (q <= 0) continue
      const amount = q * l.unit_price
      if (l.kind === 'product') {
        report.productRevenue += amount
        const p = byProduct.get(l.name) ?? { name: l.name, qty: 0, amount: 0 }
        p.qty += q
        p.amount += amount
        byProduct.set(l.name, p)
      } else {
        report.serviceRevenue += amount
        if (l.provider_id != null) {
          const p = byProvider.get(l.provider_id) ?? { staffId: l.provider_id, name: l.provider_name ?? '', count: 0, amount: 0 }
          p.count += q
          p.amount += amount
          byProvider.set(l.provider_id, p)
        }
      }
    }
    for (const p of pays) if (p.method in report.byMethod) report.byMethod[p.method] += p.amount
    for (const d of this.db.all<{ method: DebtPayMethod; a: number }>(
      'SELECT method, SUM(amount) AS a FROM debt_payments WHERE at>=? AND at<? GROUP BY method',
      [from, to]
    )) if (d.method in report.debtPayments) report.debtPayments[d.method] += d.a ?? 0
    const collected = this.db.all<{
      at: number; method: DebtPayMethod; amount: number; created_at: number; session_id: number | null; name: string | null; customer_name: string
    }>(
      `SELECT dp.at, dp.method, dp.amount, d.created_at, d.session_id, dr.name AS name, d.customer_name
       FROM debt_payments dp JOIN debts d ON d.id=dp.debt_id LEFT JOIN debtors dr ON dr.id=d.debtor_id
       WHERE dp.at>=? AND dp.at<? ORDER BY dp.at DESC, dp.id DESC`,
      [from, to]
    )
    report.debtCollections = collected.map((r) => ({ at: r.at, debtorName: r.name ?? r.customer_name, debtDate: r.created_at, method: r.method, amount: r.amount }))
    // Kassadagi naqd hisobi uchun: faqat savdo paytidagi naqd (qarz undirilgani alohida qo'shiladi)
    const cashSales = report.byMethod.cash
    // Qarz to'lovlari ham tushum (filtrsiz hisobotda): har biri o'z to'lov usuliga qo'shiladi
    if (!fMethod && !isInt(filter?.roomId) && !isInt(filter?.cashierId)) {
      // Hisoblangan ulushlar (berilgan-berilmaganidan qat'i nazar) — oshxona va ofitsiantlar bo'limlari bilan bir xil manba
      report.shares.waiters = byWaiter.reduce((a, w) => a + w.commission, 0)
      report.shares.kitchen = allSessions.reduce(
        (a, s) => a + (s.kitchen_sales && s.kitchen_sales > 0 ? waiterCommission(s.kitchen_sales, s.kitchen_share_pct ?? 100) : 0), 0
      )
      for (const m of DEBT_PAY_METHODS) report.byMethod[m] += report.debtPayments[m]
      // Jami tushumga — shu davr savdosida hali sanalmagan qarzlar to'lovi (aks holda bitta pul ikki marta sanaladi)
      const counted = new Set(ids)
      for (const r of collected) {
        if (r.session_id != null && counted.has(r.session_id)) continue
        report.total += r.amount
        const day = localDay(r.at)
        byDay.set(day, (byDay.get(day) ?? 0) + r.amount)
      }
    }
    const vs = this.db.all<{ id: number; void_refund: number }>('SELECT id, void_refund FROM sessions WHERE voided_at>=? AND voided_at<?', [from, to])
    report.voided.count = vs.length
    report.voided.refund = vs.reduce((a, r) => a + r.void_refund, 0)
    report.voided.cashRefund = vs.length
      ? this.db.get<{ a: number | null }>(
          `SELECT SUM(amount) AS a FROM payments WHERE method='cash' AND session_id IN (${vs.map((r) => r.id).join(',')})`
        )?.a ?? 0
      : 0
    const sum1 = (sql: string): number => this.db.get<{ a: number | null }>(sql, [from, to])?.a ?? 0
    const cd = report.cashDrawer
    cd.sales = cashSales
    cd.debtCollected = report.debtPayments.cash
    cd.refunds = report.voided.cashRefund
    cd.expenses = sum1('SELECT SUM(amount) AS a FROM expenses WHERE created_at>=? AND created_at<?')
    // Kassadagi naqddan faqat NAQD berilgan pul ayiriladi (Click/terminal orqali berilgani kassaga tegmaydi)
    cd.waiterPayouts = sum1("SELECT SUM(amount) AS a FROM waiter_payouts WHERE method='cash' AND at>=? AND at<?")
    cd.kitchenPayouts = sum1("SELECT SUM(amount) AS a FROM kitchen_payouts WHERE method='cash' AND at>=? AND at<?")
    cd.expected = cd.sales + cd.debtCollected - cd.refunds - cd.expenses - cd.waiterPayouts - cd.kitchenPayouts
    const ret = this.db.get<{ a: number | null }>(
      `SELECT SUM(r.qty * l.unit_price) AS a FROM returns r JOIN order_lines l ON l.id=r.line_id
       JOIN sessions s ON s.id=r.session_id WHERE s.cancelled=0 AND r.at>=? AND r.at<?`,
      [from, to]
    )
    report.returnsAmount = ret?.a ?? 0
    report.byDay = Array.from(byDay, ([day, total]) => ({ day, total })).sort((a, b) => a.day.localeCompare(b.day))
    report.byRoom = Array.from(byRoom.values()).sort((a, b) => b.total - a.total)
    report.byProduct = Array.from(byProduct.values()).sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name))
    report.byProvider = Array.from(byProvider.values()).sort((a, b) => b.amount - a.amount)
    report.byStaff = Array.from(byStaff.values()).sort((a, b) => b.total - a.total)
    report.byWaiter = byWaiter.sort((a, b) => b.commission - a.commission || a.name.localeCompare(b.name))
    return report
  }

  private checkRange(range: ReportRange): ReportRange {
    if (!range || !isInt(range.from) || !isInt(range.to) || range.to < range.from) fail("Hisobot oralig'i noto'g'ri")
    return { from: range.from, to: range.to }
  }

  // ═════════════ SYSTEM ═════════════
  system: PosApi['system'] = {
    printReceipt: async (data) => {
      this.noViewer()
      this.requireLogin()
      if (!data || typeof data !== 'object' || !data.settings) fail("Chek ma'lumotlari noto'g'ri")
      if (!this.host.printReceipt) return
      await this.host.printReceipt(renderReceiptHtml(data), data.settings)
    },

    listPrinters: async () => {
      this.noViewer()
      this.requireLogin()
      return this.host.listPrinters ? this.host.listPrinters() : []
    },

    receiptHtml: async (data) => {
      this.requireLogin()
      if (!data || typeof data !== 'object' || !data.settings) fail("Chek ma'lumotlari noto'g'ri")
      return renderReceiptHtml(data)
    },

    backup: async () => {
      this.need('backup.manage')
      if (!this.host.saveBackup) fail('Zaxira nusxa bu muhitda mavjud emas')
      const d = new Date(this.now())
      const name = `delfin-zaxira-${localDay(this.now())}-${pad2(d.getHours())}${pad2(d.getMinutes())}.db`
      const path = await this.host.saveBackup(this.exportBytes(), name)
      return path ? { path } : null
    },

    restore: async () => {
      this.need('backup.manage')
      if (!this.host.openBackup) fail('Tiklash bu muhitda mavjud emas')
      const bytes = await this.host.openBackup()
      if (!bytes) return false
      await this.restoreBytes(bytes)
      return true
    },

    now: async () => this.now()
  }

  // ═════════════ NETWORK (asosiy kompyuter LAN serveri; amalga oshirish host.network da) ═════════════
  /** Telegram bot (PHP) uchun holat nusxasi. Ruxsat tekshiruvisiz (faqat ishonchli ichki chaqiruv: BotSync). */
  botSnapshot(): BotSnapshot {
    const now = this.now()
    const d = new Date(now)
    const dayFrom = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
    const t = this.salesCore({ from: dayFrom, to: now + 1 })
    const names = this.staffNames()
    const rooms = this.db.all<RoomRow>('SELECT * FROM rooms WHERE deleted=0 AND active=1 ORDER BY sort_order, id').map((r) => {
      const s = this.openSessionForRoom(r.id)
      if (!s) return { name: r.name, open: false, guests: 0, openedAt: null, waiter: null, total: 0 }
      const v = this.view(s.id, now)
      return {
        name: r.name, open: true, guests: v.guests.filter((g) => g.state !== 'finished').length, openedAt: s.opened_at,
        waiter: v.session.waiterId != null ? names.get(v.session.waiterId) ?? null : null, total: v.total
      }
    })
    const stock = this.db
      .all<{ name: string; cat: string | null; stock: number; low_stock_at: number }>(
        `SELECT p.name, c.name AS cat, p.stock, p.low_stock_at FROM products p LEFT JOIN categories c ON c.id=p.category_id
         WHERE p.deleted=0 AND p.active=1 AND p.track_stock=1 ORDER BY (p.stock <= p.low_stock_at) DESC, p.stock ASC, p.name`
      )
      .map((p) => ({ name: p.name, category: p.cat ?? '', stock: p.stock, low: p.stock <= p.low_stock_at }))
    const shifts = this.shiftRowsInternal(6)
    return {
      at: now,
      business: this.businessName(),
      shift: shifts.find((x) => x.shift.closedAt == null) ?? null,
      shifts,
      today: { total: t.total, byMethod: { ...t.byMethod }, discounts: t.discounts, sessions: t.sessionsCount + t.barSales.count },
      rooms,
      stock
    }
  }

  bot: PosApi['bot'] = {
    status: async () => {
      this.noViewer()
      this.need('settings.manage')
      if (!this.host.bot) fail('Telegram bot bu muhitda mavjud emas')
      return this.host.bot.status()
    },
    save: async (input) => {
      this.noViewer()
      this.need('settings.manage')
      if (!this.host.bot) fail('Telegram bot bu muhitda mavjud emas')
      return this.host.bot.save(input)
    },
    test: async () => {
      this.noViewer()
      this.need('settings.manage')
      if (!this.host.bot) fail('Telegram bot bu muhitda mavjud emas')
      return this.host.bot.test()
    }
  }

  network: PosApi['network'] = {
    status: async () => {
      this.noViewer()
      this.need('settings.manage')
      if (!this.host.network) fail('Tarmoq bu muhitda mavjud emas')
      return this.host.network.status()
    },
    setEnabled: async (enabled) => {
      this.noViewer()
      this.need('settings.manage')
      if (typeof enabled !== 'boolean') fail("Qiymat noto'g'ri")
      if (!this.host.network) fail('Tarmoq bu muhitda mavjud emas')
      return this.host.network.setEnabled(enabled)
    },
    regenerateCode: async () => {
      this.noViewer()
      this.need('settings.manage')
      if (!this.host.network) fail('Tarmoq bu muhitda mavjud emas')
      return this.host.network.regenerateCode()
    }
  }

  // ═════════════ CONNECTION (lokal rejim; login talab qilinmaydi — shartnoma bo'yicha) ═════════════
  connection: PosApi['connection'] = {
    info: async () => {
      if (this.host.connection) return this.host.connection.info()
      return { mode: 'main', host: null, port: null, connected: true }
    },
    discover: async () => {
      this.noViewer()
      return this.host.connection ? this.host.connection.discover() : []
    },
    connectTerminal: async (host, port, code) => {
      this.noViewer()
      if (!this.host.connection) fail('Ulanish bu muhitda mavjud emas')
      // Sozlangan asosiy kompyuterni terminalga aylantirish — faqat ega (bazasi bor kompyuterni tasodifan "o'chirib qo'ymaslik")
      if (!(await this.auth.needsSetup())) this.need('settings.manage')
      return this.host.connection.connectTerminal(host, port, code)
    },
    disconnect: async () => {
      this.noViewer()
      if (!this.host.connection) fail('Ulanish bu muhitda mavjud emas')
      return this.host.connection.disconnect()
    }
  }

  // ═════════════ LICENSE (login talab qilinmaydi; majburlash — license/guard.ts, IPC darajasida) ═════════════
  license: PosApi['license'] = {
    status: async () => {
      if (this.host.license) return this.host.license.status()
      return { state: 'active', machineCode: '', trialEndsAt: null, expiresAt: null, permanent: true, contact: '' }
    },
    activate: async (key) => {
      this.noViewer()
      if (!this.host.license) fail('Litsenziya bu muhitda mavjud emas')
      return this.host.license.activate(key)
    }
  }

  /** Testlar uchun: qaytarish yozuvlari. */
  listReturns(sessionId: Id): ReturnRecord[] {
    return this.db.all<ReturnRow>('SELECT * FROM returns WHERE session_id=? ORDER BY id', [sessionId]).map(toReturn)
  }
}
