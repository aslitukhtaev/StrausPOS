import { describe, expect, it } from 'vitest'
import { MIGRATION_DATA } from '../../electron/main/db/schema'
import { HOUR, T0, setup } from './helpers'
import type { Ctx } from './helpers'

const DENIED = "Bu amal uchun ruxsatingiz yo'q"
const ALI = { debtorId: null, name: 'Ali', phone: '+998 90 111 22 33' }
const range = () => ({ from: T0 - HOUR, to: T0 + 48 * HOUR })

async function one(c: Ctx) {
  return (await c.svc.debtors.list(false))[0]
}

describe("qo'lda qarz yozish (+ Qarz)", () => {
  it("yangi odam va mavjud odamga; savdo va kassa o'zgarmaydi, jurnalda ko'rinadi", async () => {
    const c = await setup()
    await c.svc.debts.add(ALI, 150_000, 'qarzga naqd berildi')
    const d = await one(c)
    expect(d).toMatchObject({ name: 'Ali', balance: 150_000, debtsCount: 1 })
    await c.svc.debts.add({ debtorId: d.id, name: '', phone: '' }, 50_000, '')
    await c.svc.debts.add({ debtorId: null, name: 'Boshqa ism', phone: '901112233' }, 10_000, '') // shu telefon — shu odam
    expect(await c.svc.debtors.list(false)).toHaveLength(1)
    expect((await one(c)).balance).toBe(210_000)
    const rows = await c.svc.debts.journal()
    expect(rows.at(-1)).toMatchObject({ source: 'manual', roomName: "Qo'lda yozilgan", note: 'qarzga naqd berildi', sessionId: null, receiptNo: null, issuedByName: 'Ega', items: [] })
    expect((await c.svc.shifts.current())!.summary).toMatchObject({ total: 0, expectedCash: 0, byMethod: { cash: 0, debt: 0 } })
    // to'lovi kirimga kiradi (boshqa qarzlar kabi)
    await c.svc.debtors.pay(d.id, 'cash', 60_000)
    expect((await c.svc.shifts.current())!.summary).toMatchObject({ total: 60_000, expectedCash: 60_000, byMethod: { cash: 60_000 } })
  })

  it('ruxsat va tekshiruvlar', async () => {
    const c = await setup()
    await expect(c.svc.debts.add(ALI, 0, '')).rejects.toThrow('musbat')
    await expect(c.svc.debts.add({ debtorId: null, name: '', phone: '901112233' }, 1000, '')).rejects.toThrow('ismini')
    await expect(c.svc.debts.add(null as never, 1000, '')).rejects.toThrow('majburiy')
    await expect(c.svc.debts.add(ALI, 1000, 'x'.repeat(201))).rejects.toThrow('Izoh juda uzun')
    await c.loginAs('waiter')
    await expect(c.svc.debts.add(ALI, 1000, '')).rejects.toThrow(DENIED)
    // kassir: standart holatda yo'q (to'lov qabul qilsa ham); ega bersa — qo'shadi va ro'yxatni ko'radi
    await c.loginAs('cashier')
    await expect(c.svc.debts.add(ALI, 1000, '')).rejects.toThrow(DENIED)
    await c.loginAs('owner')
    const s = await c.svc.settings.get()
    await c.svc.settings.save({ ...s, rolePermissions: { ...s.rolePermissions, cashier: ['session.pay', 'debt.add'] } })
    expect((await c.svc.settings.get()).rolePermissions.cashier).toEqual(['session.pay', 'debt.view', 'debt.add'])
    await c.loginAs('cashier')
    await c.svc.debts.add(ALI, 1000, '')
    expect(await c.svc.debtors.list(false)).toHaveLength(1)
    await expect(c.svc.debtors.pay(1, 'cash', 100)).rejects.toThrow(DENIED)
  })
})

describe("qarzdorni o'chirish, tiklash, butunlay o'chirish", () => {
  it("o'chirilgan qarzdor ro'yxat, jurnal va qidiruvda ko'rinmaydi; tiklansa qaytadi", async () => {
    const c = await setup()
    await c.svc.debts.add(ALI, 100_000, '')
    const d = await one(c)
    await c.svc.debtors.remove(d.id)
    expect(await c.svc.debtors.list(false)).toEqual([])
    expect(await c.svc.debts.list(false)).toEqual([])
    expect(await c.svc.debts.journal()).toEqual([])
    expect(await c.svc.debtors.search('Ali')).toEqual([])
    await expect(c.svc.debtors.pay(d.id, 'cash', 1000)).rejects.toThrow("o'chirilgan")
    await expect(c.svc.debts.pay(1, 'cash', 1000)).rejects.toThrow("o'chirilgan")
    expect((await c.svc.debtors.deleted())[0]).toMatchObject({ id: d.id, balance: 100_000, deletedBy: 'Ega' })
    await c.svc.debtors.restore(d.id)
    expect(await one(c)).toMatchObject({ id: d.id, balance: 100_000 })
    expect(await c.svc.debtors.deleted()).toEqual([])
    await expect(c.svc.debtors.restore(d.id)).rejects.toThrow("ro'yxatida yo'q")
  })

  it("o'chirilgan odam yana qarz olsa avtomatik tiklanadi", async () => {
    const c = await setup()
    await c.svc.debts.add(ALI, 100_000, '')
    await c.svc.debtors.remove((await one(c)).id)
    await c.svc.debts.add(ALI, 20_000, '')
    expect(await one(c)).toMatchObject({ balance: 120_000 })
    expect(await c.svc.debtors.deleted()).toEqual([])
  })

  it("butunlay o'chirish: to'lovsiz — izsiz; to'lov tushgani — kirim saqlanadi; telefon bo'shaydi", async () => {
    const c = await setup()
    await c.svc.debts.add(ALI, 100_000, '')
    await c.svc.debts.add({ debtorId: null, name: 'Vali', phone: '935556677' }, 40_000, '')
    const people = await c.svc.debtors.list(false)
    const ali = people.find((p) => p.name === 'Ali')!
    const vali = people.find((p) => p.name === 'Vali')!
    await c.svc.debtors.pay(ali.id, 'cash', 30_000)
    await expect(c.svc.debtors.purge([ali.id])).rejects.toThrow("o'chirilgan qarzdorni")
    await c.svc.debtors.remove(ali.id)
    await c.svc.debtors.remove(vali.id)
    expect(await c.svc.debtors.purge([ali.id, vali.id])).toBe(2)
    expect(await c.svc.debtors.deleted()).toEqual([])
    await expect(c.svc.debtors.restore(ali.id)).rejects.toThrow()
    expect((await c.svc.reports.sales(range())).byMethod.cash).toBe(30_000)
    expect(c.svc.db.all('SELECT * FROM debtors WHERE id=?', [vali.id])).toEqual([])
    // shu telefon bilan yangi qarzdor — eskisi qaytmaydi
    await c.svc.debts.add(ALI, 5_000, '')
    expect(await one(c)).toMatchObject({ balance: 5_000, debtsCount: 1 })
    expect((await one(c)).id).not.toBe(ali.id)
  })

  it('ruxsat: ega va administrator — bor, kassir — yo‘q; eski sozlamada admin oladi', async () => {
    const c = await setup()
    await c.svc.debts.add(ALI, 100_000, '')
    const d = await one(c)
    await c.loginAs('cashier')
    await expect(c.svc.debtors.remove(d.id)).rejects.toThrow(DENIED)
    await expect(c.svc.debtors.deleted()).rejects.toThrow(DENIED)
    await expect(c.svc.debtors.purge([d.id])).rejects.toThrow(DENIED)
    await c.loginAs('admin')
    await c.svc.debtors.remove(d.id)
    await c.svc.debtors.restore(d.id)

    let settings = JSON.stringify({ rolePermissions: { admin: ['session.pay'], cashier: ['session.pay'] } })
    MIGRATION_DATA[13]({ all: () => [{ value: settings }], run: (_sql, p) => { settings = String((p ?? [])[0]) } })
    expect(JSON.parse(settings).rolePermissions).toEqual({ admin: ['session.pay', 'debt.add', 'debt.delete'], cashier: ['session.pay'] })
  })
})
