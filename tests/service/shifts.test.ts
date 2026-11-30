import { describe, expect, it } from 'vitest'
import type { ShiftRow } from '../../src/shared/types'
import { HOUR, MIN, productByName, setup } from './helpers'

const DENIED = "Bu amal uchun ruxsatingiz yo'q"

describe('smena (kassir sessiyasi)', () => {
  it('smenasiz to‘lov qabul qilinmaydi; ochilgach qilinadi', async () => {
    const { svc, rooms, loginAs } = await setup()
    await svc.shifts.close()
    await loginAs('cashier')
    const v0 = await svc.sessions.open(rooms.s1, 1, 60)
    await expect(svc.checkout.pay(v0.session.id, [{ method: 'cash', amount: 50_000 }], null)).rejects.toThrow('Avval smenani oching')
    expect(await svc.shifts.current()).toBeNull()
    const o = await svc.shifts.open()
    expect(o.closed).toBeNull()
    expect(o.shift.shift).toMatchObject({ openedByName: 'Kassir', closedAt: null, autoClosed: false })
    await svc.checkout.pay(v0.session.id, [{ method: 'cash', amount: 50_000 }], null)
    // qarz to'lovi ham smenani talab qiladi
    await svc.shifts.close()
    await expect(svc.debts.pay(1, 'cash', 1)).rejects.toThrow('Avval smenani oching')
  })

  it('yangi smena ochilsa oldingisi avtomatik yopiladi; xulosa smena oralig‘i bo‘yicha', async () => {
    const { svc, rooms, clock, loginAs } = await setup() // ega smenasi (setup ochgan)
    const beer = await productByName(svc, 'Pivo 0.5 L')
    const opened: ShiftRow[] = []
    const closed: ShiftRow[] = []
    svc.events.on('shiftOpened', (r: ShiftRow) => opened.push(r))
    svc.events.on('shiftClosed', (r: ShiftRow) => closed.push(r))

    // 1-smena (ega): Sauna 1 — 50 000 + 2 pivo 40 000 = 90 000 naqd
    const a = await svc.sessions.open(rooms.s1, 1, 60)
    await svc.lines.addProduct(a.session.id, beer.id, 2, null)
    clock.advanceMin(60)
    await svc.checkout.pay(a.session.id, [{ method: 'cash', amount: 90_000 }], null)
    clock.advanceMin(5)

    // 2-smena: kassir keldi — oldingi (ega) avtomatik yopiladi
    await loginAs('cashier')
    const o = await svc.shifts.open()
    expect(o.closed!.shift).toMatchObject({ openedByName: 'Ega', closedByName: 'Kassir', autoClosed: true })
    expect(o.closed!.summary).toMatchObject({ total: 90_000, expectedCash: 90_000, byMethod: { cash: 90_000, card: 0, terminal: 0, debt: 0 }, sessionsCount: 1 })
    expect(closed).toHaveLength(1)
    expect(opened.map((x) => x.shift.openedByName)).toEqual(['Kassir'])

    // 2-smena: Sauna 2 — 60 000 Click
    clock.advanceMin(10)
    const b = await svc.sessions.open(rooms.s2, 1, 60)
    await svc.checkout.pay(b.session.id, [{ method: 'card', amount: 60_000 }], null)
    const cur = (await svc.shifts.current())!
    expect(cur.summary).toMatchObject({ total: 60_000, expectedCash: 0, byMethod: { card: 60_000 } })

    // qo'lda yopish
    clock.advance(30 * MIN)
    const c = await svc.shifts.close()
    expect(c.shift).toMatchObject({ closedByName: 'Kassir', autoClosed: false })
    expect(c.summary!.total).toBe(60_000)
    expect(await svc.shifts.current()).toBeNull()
    await expect(svc.shifts.close()).rejects.toThrow("Ochiq smena yo'q")

    await loginAs('owner')
    const list = await svc.shifts.list()
    expect(list.map((r) => r.shift.openedByName)).toEqual(['Kassir', 'Ega'])
    expect(list.map((r) => r.summary!.total)).toEqual([60_000, 90_000])
    expect(HOUR).toBeGreaterThan(0)
  })

  it('eski qarz to‘lovi: o‘z to‘lov turiga va jami tushumga qo‘shiladi; kassaga faqat naqdi', async () => {
    const { svc, rooms, clock } = await setup()
    // 1-smena: Sauna 2 — 60 000 va Sauna 1 — 50 000 qarzga
    const a = await svc.sessions.open(rooms.s2, 1, 60)
    await svc.checkout.pay(a.session.id, [{ method: 'debt', amount: 60_000 }], { name: 'Ali', phone: '901112233' })
    clock.advanceMin(90)
    await svc.shifts.close()

    // 2-smena: faqat eski qarz to'lanadi — hali savdo yo'q
    clock.advanceMin(10)
    await svc.shifts.open()
    const id = (await svc.debtors.list(true))[0].id
    await svc.debtors.pay(id, 'cash', 30_000)
    await svc.debtors.pay(id, 'card', 20_000)
    await svc.debtors.pay(id, 'terminal', 10_000)
    expect((await svc.shifts.current())!.summary).toMatchObject({
      total: 60_000, byMethod: { cash: 30_000, card: 20_000, terminal: 10_000, debt: 0 }, debtCollected: 30_000, debtPaidTotal: 60_000, expectedCash: 30_000
    })

    // shu smenada naqd savdo ham: kassada savdo + naqd qarz to'lovi (ikki marta emas)
    const b = await svc.sessions.open(rooms.s1, 1, 60)
    await svc.checkout.pay(b.session.id, [{ method: 'cash', amount: 50_000 }], null)
    clock.advanceMin(1)
    const closed = await svc.shifts.close()
    expect(closed.summary).toMatchObject({
      total: 110_000, byMethod: { cash: 80_000, card: 20_000, terminal: 10_000, debt: 0 }, debtPaidTotal: 60_000, expectedCash: 80_000,
      waiterShare: 0, kitchenShare: 0
    })
    // 1-smena o'zgarmaydi; Telegram nusxasida (bugun) qarz to'lovi kunning o'z savdosiga qayta qo'shilmaydi
    expect((await svc.shifts.list())[1].summary).toMatchObject({ total: 60_000, byMethod: { cash: 0, card: 0, terminal: 0, debt: 60_000 }, debtPaidTotal: 0 })
    expect(svc.botSnapshot().today).toMatchObject({ total: 110_000, byMethod: { cash: 80_000, card: 20_000, terminal: 10_000, debt: 60_000 } })
  })

  it('shu smenada yozilgan qarz to‘lansa: usulga qo‘shiladi, jami tushum ikki marta sanalmaydi; filtrli hisobotga qo‘shilmaydi', async () => {
    const { svc, rooms, clock } = await setup()
    const a = await svc.sessions.open(rooms.s1, 1, 60)
    await svc.checkout.pay(a.session.id, [{ method: 'debt', amount: 50_000 }], { name: 'Ali', phone: '901112233' })
    clock.advanceMin(5)
    await svc.debtors.pay((await svc.debtors.list(true))[0].id, 'card', 50_000)
    clock.advanceMin(1)
    expect((await svc.shifts.current())!.summary).toMatchObject({
      total: 50_000, byMethod: { cash: 0, card: 50_000, terminal: 0, debt: 50_000 }, debtPaidTotal: 50_000, expectedCash: 0
    })
    const range = { from: clock.t - HOUR, to: clock.t + 1 }
    for (const filter of [{ roomId: rooms.s1 }, { cashierId: 1 }, { method: 'debt' as const }]) {
      expect((await svc.reports.sales(range, filter)).byMethod).toMatchObject({ card: 0, debt: 50_000 })
    }
    // bo'sh filtr (ekran shunday yuboradi) — filtrsiz bilan bir xil
    expect((await svc.reports.sales(range, { roomId: null, cashierId: null, method: null })).byMethod.card).toBe(50_000)
  })

  it('ruxsatlar: ofitsiant smena ocha olmaydi va summani ko‘rmaydi; ro‘yxat — hisobot ruxsati bilan', async () => {
    const { svc, loginAs } = await setup()
    await loginAs('waiter')
    await expect(svc.shifts.open()).rejects.toThrow(DENIED)
    await expect(svc.shifts.close()).rejects.toThrow(DENIED)
    await expect(svc.shifts.list()).rejects.toThrow(DENIED)
    const cur = await svc.shifts.current()
    expect(cur!.summary).toBeNull()
    await loginAs('cashier')
    expect((await svc.shifts.current())!.summary).not.toBeNull()
    await expect(svc.shifts.list()).rejects.toThrow(DENIED)
  })
})
