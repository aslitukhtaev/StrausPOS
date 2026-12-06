import { describe, expect, it } from 'vitest'
import { DEFAULT_ROLE_PERMISSIONS, effectivePermissions } from '../../src/shared/permissions'
import { MIGRATIONS, MIGRATION_DATA } from '../../electron/main/db/schema'
import { HOUR, T0, setup } from './helpers'
import type { Ctx } from './helpers'

const DENIED = "Bu amal uchun ruxsatingiz yo'q"
const ALI = { debtorId: null, name: 'Ali', phone: '+998 90 111 22 33' }

async function setPerms(c: Ctx, rp: Record<string, string[]>) {
  await c.loginAs('owner')
  const s = await c.svc.settings.get()
  await c.svc.settings.save({ ...s, rolePermissions: { ...s.rolePermissions, ...rp } as never })
}

describe("qarzdorlar ro'yxati va to'lov qabul qilish ruxsatlari", () => {
  it('kassir: ega to‘lov qabul qilishni olib tashlasa — ko‘radi, lekin to‘lov qabul qila olmaydi', async () => {
    const c = await setup()
    await setPerms(c, { cashier: DEFAULT_ROLE_PERMISSIONS.cashier.filter((p) => p !== 'debt.manage') })
    const sale = await c.svc.barSales.open()
    const p = (await c.svc.catalog.products(true)).find((x) => x.active && x.stock >= 1)!
    const v = await c.svc.lines.addProduct(sale.session.id, p.id, 1, null)
    await c.loginAs('cashier')
    await c.svc.checkout.pay(sale.session.id, [{ method: 'debt', amount: v.total }], ALI)

    const people = await c.svc.debtors.list(false)
    expect(people).toHaveLength(1)
    expect(people[0].balance).toBe(v.total)
    expect(await c.svc.debts.list(false)).toHaveLength(1)
    expect(await c.svc.debts.journal()).toHaveLength(1)
    expect((await c.svc.debtors.search('Ali'))[0].balance).toBe(v.total) // summalar ham ko'rinadi
    await expect(c.svc.debtors.pay(people[0].id, 'cash', 1000)).rejects.toThrow(DENIED)
    await expect(c.svc.debts.pay((await c.svc.debts.list(false))[0].id, 'cash', 1000)).rejects.toThrow(DENIED)
    await expect(c.svc.debtors.rename(people[0].id, 'Vali', '+998 90 111 22 33')).rejects.toThrow(DENIED)
  })

  it('debt.manage berilsa debt.view avtomatik qo‘shiladi va to‘lov qabul qilinadi', async () => {
    const c = await setup()
    await setPerms(c, { cashier: ['session.pay', 'debt.manage'] })
    expect((await c.svc.settings.get()).rolePermissions.cashier).toEqual(['session.pay', 'debt.view', 'debt.manage'])
    expect(effectivePermissions('cashier', { cashier: ['debt.manage'] } as never)).toContain('debt.view')
  })

  it('debt.view olib tashlansa ro‘yxat yopiladi', async () => {
    const c = await setup()
    await setPerms(c, { cashier: DEFAULT_ROLE_PERMISSIONS.cashier.filter((p) => p !== 'debt.view' && p !== 'debt.manage') })
    await c.loginAs('cashier')
    await expect(c.svc.debtors.list(false)).rejects.toThrow(DENIED)
  })

  it('eski sozlama ko‘chiriladi: kassir ko‘radi, admin to‘lovni o‘zgartiradi', () => {
    const rows: Record<string, string> = {
      settings: JSON.stringify({ rolePermissions: { admin: ['session.pay', 'debt.manage'], cashier: ['session.pay'], waiter: ['session.open'] } })
    }
    MIGRATION_DATA[12]({
      all: () => [{ value: rows.settings }],
      run: (_sql, params) => { rows.settings = String((params ?? [])[0]) }
    })
    const rp = JSON.parse(rows.settings).rolePermissions
    expect(rp.cashier).toEqual(['session.pay', 'debt.view'])
    expect(rp.admin).toEqual(['session.pay', 'debt.manage', 'debt.view', 'payment.edit'])
    expect(rp.waiter).toEqual(['session.open'])
    expect(MIGRATIONS.length).toBe(12)
  })
})

describe("o'tgan savdoning to'lov turini o'zgartirish", () => {
  async function paid(c: Ctx, payments: { method: 'cash' | 'card' | 'terminal' | 'debt'; amount: number }[], debtor: typeof ALI | null = null) {
    const room = await c.svc.sessions.open(c.rooms.s1, 1, 60)
    c.clock.advance(HOUR)
    const v = await c.svc.sessions.get(room.session.id)
    expect(payments.reduce((a, p) => a + p.amount, 0)).toBe(v.total)
    await c.svc.checkout.pay(room.session.id, payments, debtor)
    return { id: room.session.id, total: v.total }
  }

  it('ruxsat: ega va administrator — bor; kassir — yo‘q, ega bersa — bor', async () => {
    const c = await setup()
    const { id } = await paid(c, [{ method: 'cash', amount: 50_000 }])
    await c.loginAs('cashier')
    await expect(c.svc.sessions.changePayments(id, [{ method: 'card', amount: 50_000 }], '')).rejects.toThrow(DENIED)
    await setPerms(c, { cashier: [...DEFAULT_ROLE_PERMISSIONS.cashier, 'payment.edit'] })
    await c.loginAs('cashier')
    await c.svc.sessions.changePayments(id, [{ method: 'card', amount: 50_000 }], '')
    await setPerms(c, { cashier: DEFAULT_ROLE_PERMISSIONS.cashier })
    await c.loginAs('admin')
    await c.svc.sessions.changePayments(id, [{ method: 'terminal', amount: 50_000 }], 'Terminaldan o‘tgan')
    await c.loginAs('owner')
    await c.svc.sessions.changePayments(id, [{ method: 'cash', amount: 50_000 }], '')
  })

  it('usulni almashtirish: smena va hisobotlar yangilanadi, kassa o‘zgaradi, jami o‘zgarmaydi', async () => {
    const c = await setup()
    const { id, total } = await paid(c, [{ method: 'cash', amount: 50_000 }])
    expect((await c.svc.shifts.current())!.summary).toMatchObject({ total, expectedCash: 50_000, byMethod: { cash: 50_000, card: 0 } })
    const d = await c.svc.sessions.changePayments(id, [{ method: 'card', amount: 50_000 }], 'Click bilan to‘langan')
    expect(d.view.payments.map((p) => [p.method, p.amount])).toEqual([['card', 50_000]])
    expect((await c.svc.shifts.current())!.summary).toMatchObject({ total, expectedCash: 0, byMethod: { cash: 0, card: 50_000 } })
    const rep = await c.svc.reports.sales({ from: T0 - HOUR, to: c.clock.t + HOUR })
    expect(rep.total).toBe(total)
    expect(rep.byMethod).toMatchObject({ cash: 0, card: 50_000 })
    expect(rep.cashDrawer.expected).toBe(0)
    expect(d.paymentChanges).toHaveLength(1)
    expect(d.paymentChanges[0]).toMatchObject({
      byName: 'Ega', note: 'Click bilan to‘langan', before: [{ method: 'cash', amount: 50_000 }], after: [{ method: 'card', amount: 50_000 }]
    })
  })

  it('summani bo‘lib berish va qarz qismi o‘zgarmasligi', async () => {
    const c = await setup()
    const { id } = await paid(c, [{ method: 'cash', amount: 30_000 }, { method: 'debt', amount: 20_000 }], ALI)
    const d = await c.svc.sessions.changePayments(id, [{ method: 'cash', amount: 10_000 }, { method: 'card', amount: 12_000 }, { method: 'terminal', amount: 8_000 }], '')
    expect(d.view.payments.map((p) => [p.method, p.amount]).sort()).toEqual([['card', 12_000], ['cash', 10_000], ['debt', 20_000], ['terminal', 8_000]])
    expect((await c.svc.debts.list(false))[0]).toMatchObject({ amount: 20_000, paid: 0 })
    expect((await c.svc.shifts.current())!.summary).toMatchObject({ byMethod: { cash: 10_000, card: 12_000, terminal: 8_000, debt: 20_000 }, expectedCash: 10_000 })
  })

  it('xatolar: yig‘indi, qarz usuli, o‘zgarmagan, ochiq va bekor qilingan hisob', async () => {
    const c = await setup()
    const { id } = await paid(c, [{ method: 'cash', amount: 30_000 }, { method: 'debt', amount: 20_000 }], ALI)
    await expect(c.svc.sessions.changePayments(id, [{ method: 'card', amount: 29_000 }], '')).rejects.toThrow("yig'indisi 30000")
    await expect(c.svc.sessions.changePayments(id, [{ method: 'card', amount: 31_000 }], '')).rejects.toThrow("yig'indisi 30000")
    await expect(c.svc.sessions.changePayments(id, [{ method: 'debt', amount: 30_000 }], '')).rejects.toThrow('naqd, Click yoki terminal')
    await expect(c.svc.sessions.changePayments(id, [{ method: 'cash', amount: 30_000 }], '')).rejects.toThrow("o'zgarmagan")
    await expect(c.svc.sessions.changePayments(id, [{ method: 'card', amount: -1 }], '')).rejects.toThrow('musbat')
    await expect(c.svc.sessions.changePayments(id, [{ method: 'card', amount: 30_000 }], 'x'.repeat(201))).rejects.toThrow('Izoh juda uzun')
    await expect(c.svc.sessions.changePayments(99999, [{ method: 'card', amount: 30_000 }], '')).rejects.toThrow()
    const open = await c.svc.sessions.open(c.rooms.s2, 1, 60)
    await expect(c.svc.sessions.changePayments(open.session.id, [{ method: 'card', amount: 1 }], '')).rejects.toThrow('yopilgan')
    // hammasi qarzga yozilgan hisobda o'zgartiriladigan to'lov yo'q
    const all = await paid(c, [{ method: 'debt', amount: 50_000 }], { ...ALI, phone: '+998 90 999 88 77', name: 'Vali' })
    await expect(c.svc.sessions.changePayments(all.id, [{ method: 'cash', amount: 50_000 }], '')).rejects.toThrow("o'zgartiriladigan to'lov yo'q")
    // bekor qilingan hisob
    const x = await paid(c, [{ method: 'cash', amount: 50_000 }])
    await c.svc.sessions.void(x.id, '2', 'xato')
    await expect(c.svc.sessions.changePayments(x.id, [{ method: 'card', amount: 50_000 }], '')).rejects.toThrow('bekor qilingan')
  })

  it('o‘tgan smenadagi savdo o‘z smenasida qoladi; to‘lov vaqti va qabul qilgan xodim saqlanadi', async () => {
    const c = await setup()
    await c.loginAs('cashier')
    const { id } = await paid(c, [{ method: 'cash', amount: 50_000 }])
    c.clock.advanceMin(1)
    const closed = await c.svc.shifts.close()
    expect(closed.summary).toMatchObject({ byMethod: { cash: 50_000 }, expectedCash: 50_000 })
    c.clock.advanceMin(600)
    await c.loginAs('admin')
    await c.svc.shifts.open()
    const before = (await c.svc.sessions.detail(id)).view.payments[0]
    const d = await c.svc.sessions.changePayments(id, [{ method: 'card', amount: 50_000 }], 'kechagi')
    expect(d.view.payments[0]).toMatchObject({ method: 'card', at: before.at, by: before.by })
    const list = await c.svc.shifts.list()
    expect(list.find((r) => r.shift.id === closed.shift.id)!.summary).toMatchObject({ byMethod: { cash: 0, card: 50_000 }, expectedCash: 0 })
    expect(list[0].summary).toMatchObject({ total: 0, byMethod: { card: 0 } }) // yangi smena o'zgarmaydi
  })
})
