import type { Permission, Role } from './types'

export const ALL_PERMISSIONS: Permission[] = [
  'session.open', 'session.manage', 'line.add', 'session.pay', 'line.return', 'bar.sale',
  'discount.apply', 'debt.view', 'debt.manage', 'debt.add', 'debt.delete', 'payment.edit', 'stock.manage', 'reports.view', 'expense.view', 'expense.manage',
  'profit.view', 'history.view', 'kitchen.view', 'waiters.view',
  'settings.manage', 'staff.manage', 'backup.manage', 'voidpass.manage'
]

/** Standart ruxsatlar (ega Sozlamalarda o'zgartirmaguncha). Ega — doim ALL_PERMISSIONS */
export const DEFAULT_ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  owner: ALL_PERMISSIONS,
  admin: ALL_PERMISSIONS.filter((p) => p !== 'staff.manage' && p !== 'settings.manage' && p !== 'backup.manage'),
  // Kassir: qarzlarni ko'radi va to'lovini qabul qiladi (ega 'debt.manage' ni olib tashlasa — faqat ko'radi); o'tgan savdo to'lovini o'zgartirmaydi
  cashier: ['session.open', 'session.manage', 'line.add', 'session.pay', 'line.return', 'bar.sale', 'discount.apply', 'debt.view', 'debt.manage'],
  waiter: ['session.open', 'session.manage', 'line.add', 'line.return']
}
/** Eski nom (standart jadval) */
export const ROLE_PERMISSIONS = DEFAULT_ROLE_PERMISSIONS

export const ROLE_LABELS: Record<Role, string> = { owner: 'Ega', admin: 'Administrator', cashier: 'Kassir', waiter: 'Ofitsiant' }
/** Ruxsatlari o'zgartiriladigan rollar (ega doim hamma narsaga ega) */
export const EDITABLE_ROLES = ['admin', 'cashier', 'waiter'] as const

export interface PermissionInfo {
  perm: Permission
  label: string
  description: string
  group: string
}

/** Ruxsatlar katalogi (UI matritsasi tartibi shu) */
export const PERMISSION_CATALOG: PermissionInfo[] = [
  { perm: 'session.open', group: 'Xonalar', label: 'Xonani ochish', description: "Xonani ochish: mehmonlar soni, vaqt, ofitsiant tanlash" },
  { perm: 'session.manage', group: 'Xonalar', label: 'Sessiyani boshqarish', description: "Pauza, tugatish, +1 soat, mehmon qo'shish, xona va ofitsiantni almashtirish, bekor qilish" },
  { perm: 'line.add', group: 'Xonalar', label: "Xonaga mahsulot qo'shish", description: "Xonaga bar va oshxona mahsulotini qo'shish (ofitsiant faqat o'ziga biriktirilgan xonaga)" },
  { perm: 'session.pay', group: 'Xonalar', label: "To'lovni qabul qilish", description: "Hisobni yopish va to'lov (naqd, Click, terminal), hisobni qarzga yozish" },
  { perm: 'line.return', group: 'Xonalar', label: 'Qaytarish (X)', description: "Qo'shilgan mahsulot yoki xizmatni qaytarish" },
  { perm: 'discount.apply', group: 'Xonalar', label: 'Chegirma berish', description: 'Hisobga chegirma qo\'llash' },
  { perm: 'bar.sale', group: 'Xonalar', label: 'Bar savdosi (xonasiz)', description: "Xonasiz bar savdosi: ochish, mahsulot qo'shish, to'lov qabul qilish yoki qarzga yozish" },
  { perm: 'debt.view', group: 'Qarzlar', label: "Qarzdorlar ro'yxatini ko'rish", description: "Qarzlar sahifasi: qarzdorlar, jurnal, hisobot — faqat ko'rish, to'lov qabul qilmaydi" },
  { perm: 'debt.manage', group: 'Qarzlar', label: "Qarz to'lovini qabul qilish", description: "Qarz to'lovini qabul qilish va qarzdor ma'lumotini tuzatish (ko'rishni o'z ichiga oladi; qarzga berish bu ruxsatsiz ham mumkin)" },
  { perm: 'debt.add', group: 'Qarzlar', label: "Qo'lda qarz qo'shish", description: "Qarzlar sahifasidagi «+ Qarz»: savdosiz qarz yozish (ko'rishni o'z ichiga oladi)" },
  { perm: 'debt.delete', group: 'Qarzlar', label: "Qarzdorni o'chirish va tiklash", description: "Qarzdorni ro'yxatdan o'chirish, o'chirilganlarni tiklash yoki butunlay o'chirish" },
  { perm: 'payment.edit', group: 'Xonalar', label: "O'tgan savdo to'lovini o'zgartirish", description: "Yopilgan savdoning to'lov turi (naqd, Click, terminal) va summasini Tarixda o'zgartirish. Har bir o'zgarish yozib boriladi" },
  { perm: 'stock.manage', group: 'Bar va ombor', label: 'Bar va ombor', description: "Mahsulot, kategoriya, xizmatlar, ombor qoldig'i, tannarx" },
  { perm: 'reports.view', group: 'Hisobotlar', label: 'Savdo hisoboti', description: 'Hisobot bo\'limi' },
  { perm: 'history.view', group: 'Hisobotlar', label: 'Tarix', description: 'Sessiyalar tarixi va sotuvlar (kim sotgani)' },
  { perm: 'waiters.view', group: 'Hisobotlar', label: 'Ofitsiantlar hisobi', description: "Ofitsiantlar oylik hisob-kitobi (to'lov berish — Xodimlar ruxsati)" },
  { perm: 'kitchen.view', group: 'Hisobotlar', label: 'Oshxona hisobi', description: "Oshxona kunlik hisob-kitobi (pul berish — Xodimlar ruxsati)" },
  { perm: 'expense.view', group: 'Moliya', label: "Xarajatlarni ko'rish", description: "Xarajatlar bo'limi" },
  { perm: 'expense.manage', group: 'Moliya', label: 'Xarajat kiritish', description: "Xarajat qo'shish, o'zgartirish, o'chirish" },
  { perm: 'profit.view', group: 'Moliya', label: "Sof foydani ko'rish", description: 'Sof foyda hisoboti' },
  { perm: 'staff.manage', group: 'Boshqaruv', label: 'Xodimlar', description: "Xodim qo'shish, PIN, ofitsiantlar va oshxonaga pul berish" },
  { perm: 'settings.manage', group: 'Boshqaruv', label: 'Sozlamalar', description: "Xonalar, chek, hisob-kitob, tarmoq, rollar ruxsatlari" },
  { perm: 'voidpass.manage', group: 'Boshqaruv', label: "Bekor qilish paroli", description: "Hisobni bekor qilish va probniy chekdan keyin qaytarish parolini o'zgartirish (Sozlamalarda faqat shu qism ko'rinadi)" },
  { perm: 'backup.manage', group: 'Boshqaruv', label: 'Zaxira nusxa', description: "Zaxira olish va tiklash, ma'lumotlarni tozalash" }
]

/** Rolning samarali ruxsatlari: ega — hamma; boshqalar — sozlamadagi ro'yxat (noto'g'ri qiymatlar tashlanadi), yo'q bo'lsa standart */
export function effectivePermissions(
  role: Role,
  overrides?: Partial<Record<Role, Permission[]>> | null
): Permission[] {
  if (role === 'owner') return ALL_PERMISSIONS.slice()
  const o = overrides?.[role]
  if (!Array.isArray(o)) return DEFAULT_ROLE_PERMISSIONS[role].slice()
  // To'lov qabul qilish va qarz qo'shish ruxsati qarzlarni ko'rishni ham beradi
  return ALL_PERMISSIONS.filter((p) => o.includes(p) || (p === 'debt.view' && (o.includes('debt.manage') || o.includes('debt.add'))))
}

export function can(
  role: Role | null | undefined,
  perm: Permission,
  overrides?: Partial<Record<Role, Permission[]>> | null
): boolean {
  return !!role && effectivePermissions(role, overrides).includes(perm)
}

/** Probniy chek chiqqan hisobda qaytarish uchun parol kerakligi haqidagi xabar (UI shu matn bo'yicha parol maydonini ochadi) */
export const PREBILL_RETURN_NEEDS_PASSWORD = "Probniy chek chiqarilgan — qaytarish uchun administrator parolini kiriting"
