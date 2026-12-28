import { describe, expect, it } from 'vitest'
import { renderKitchenHtml } from '../../electron/main/receipt'
import { formatMoney } from '../../src/shared/billing'
import { HOUR, T0, kitchenSetup, productByName, recordingHost, setup } from './helpers'
import type { Ctx } from './helpers'

const DENIED = "Bu amal uchun ruxsatingiz yo'q"

async function payAll(ctx: Ctx, sessionId: number) {
  const v = await ctx.svc.sessions.get(sessionId)
  return ctx.svc.checkout.pay(sessionId, [{ method: 'cash', amount: v.total }], null)
}

async function kitchenCtx() {
  const rec = recordingHost()
  const ctx = await setup({ host: rec.host })
  const k = await kitchenSetup(ctx.svc)
  const s = await ctx.svc.settings.get()
  await ctx.svc.settings.save({ ...s, kitchen: { ...s.kitchen, printerName: 'Oshxona-58', paperWidth: 58 } })
  return { ...ctx, ...rec, k }
}

describe('oshxona bo‘limi (kategoriya department)', () => {
  it('saveCategory: standart bar, kitchen saqlanadi, tahrirda saqlanib qoladi; noto‘g‘ri qiymat rad', async () => {
    const { svc } = await setup()
    const cats = await svc.catalog.categories()
    expect(cats.every((c) => c.department === 'bar')).toBe(true)
    const a = await svc.catalog.saveCategory({ name: 'Ichimlik 2' })
    expect(a.department).toBe('bar')
    const b = await svc.catalog.saveCategory({ name: 'Oshxona', department: 'kitchen' })
    expect(b).toMatchObject({ name: 'Oshxona', department: 'kitchen' })
    const b2 = await svc.catalog.saveCategory({ id: b.id, name: 'Issiq ovqat' })
    expect(b2).toMatchObject({ name: 'Issiq ovqat', department: 'kitchen' })
    const a2 = await svc.catalog.saveCategory({ id: a.id, name: 'Ichimlik 2', department: 'kitchen' })
    expect(a2.department).toBe('kitchen')
    await expect(svc.catalog.saveCategory({ name: 'X', department: 'sklad' as 'bar' })).rejects.toThrow("Bo'lim noto'g'ri")
    expect((await svc.catalog.categories()).find((c) => c.id === b.id)?.department).toBe('kitchen')
  })

  it('qator bo‘limni oladi: oshxona mahsuloti → kitchen, xizmat → null', async () => {
    const { svc, rooms, k } = await kitchenCtx()
    const beer = await productByName(svc, 'Pivo 0.5 L')
    const v0 = await svc.sessions.open(rooms.s1, 1, 60)
    await svc.lines.addService(v0.session.id, (await svc.catalog.services())[0].id, null, null)
    const v = await svc.lines.addProducts(v0.session.id, [{ productId: beer.id, qty: 1 }, { productId: k.osh.id, qty: 2 }], null)
    expect(v.lines.map((l) => [l.name, l.department])).toEqual([
      ['Klassik massaj', null],
      ['Pivo 0.5 L', 'bar'],
      ['Osh', 'kitchen']
    ])
  })
})

describe('oshxona cheki', () => {
  it('oshxona mahsuloti qo‘shilganda oshxona printeriga (nom, qog‘oz) — xona, miqdor, ofitsiant, kim, vaqt, №', async () => {
    const { svc, rooms, k, printed, staff, clock } = await kitchenCtx()
    const beer = await productByName(svc, 'Pivo 0.5 L')
    const v0 = await svc.sessions.open(rooms.vip, 2, 60)
    // Faqat bar mahsuloti — oshxona cheki chiqmaydi
    await svc.lines.addProduct(v0.session.id, beer.id, 1, null)
    await svc.flushKitchenPrints()
    expect(printed).toHaveLength(0)

    await svc.lines.addProduct(v0.session.id, k.lagmon.id, 2, null, staff.waiter.id)
    await svc.flushKitchenPrints()
    expect(printed).toHaveLength(1)
    expect(printed[0]).toMatchObject({ printerName: 'Oshxona-58', paperWidth: 58 })
    const html = printed[0].html
    expect(html).toContain('OSHXONA')
    expect(html).toContain('VIP xona')
    expect(html).toMatch(/2 ×<\/span> <span class="n">Lag&#39;mon/)
    expect(html).toContain('Ofitsiant: <b>Sardor</b>')
    expect(html).toContain("Qo'shdi: Ega (Ega)")
    expect(html).toContain('15.01.2026 10:00')
    expect(html).toContain('size: 58mm')
    const t = svc.listKitchenTickets(v0.session.id)
    expect(t).toEqual([{ id: t[0].id, kind: 'order', items: [{ name: "Lag'mon", qty: 2, price: 35_000 }], printed: true, error: null }])
    expect(html).toContain(`Buyurtma № <b>${t[0].id}</b>`)
    // Sotuv narxi: miqdor × narx, qator summasi va jami
    expect(html).toContain(`<span class="pu">2 × ${formatMoney(35_000)}</span><span class="pa">${formatMoney(70_000)}</span>`)
    expect(html).toContain(`<span class="pu">JAMI:</span><span class="pa">${formatMoney(70_000)} so'm</span>`)
    expect(clock.t).toBe(T0)
  })

  it('addProducts: bitta tranzaksiya va BITTA oshxona cheki (faqat oshxona mahsulotlari)', async () => {
    const { svc, rooms, k, printed, loginAs } = await kitchenCtx()
    const beer = await productByName(svc, 'Pivo 0.5 L')
    await loginAs('waiter')
    const v0 = await svc.sessions.open(rooms.s1, 1, 60)
    await svc.lines.addProducts(
      v0.session.id,
      [{ productId: k.osh.id, qty: 1 }, { productId: beer.id, qty: 2 }, { productId: k.manti.id, qty: 3 }, { productId: k.osh.id, qty: 1 }],
      null
    )
    await svc.flushKitchenPrints()
    expect(printed).toHaveLength(1)
    expect(printed[0].html).toContain('Osh')
    expect(printed[0].html).toContain('Manti')
    expect(printed[0].html).not.toContain('Pivo')
    expect(printed[0].html).toContain('Ofitsiant: <b>Sardor</b>')
    expect(printed[0].html).toContain("Qo'shdi: Sardor (Ofitsiant)")
    expect(svc.listKitchenTickets(v0.session.id).map((t) => t.items)).toEqual([[{ name: 'Osh', qty: 2, price: 40_000 }, { name: 'Manti', qty: 3, price: 30_000 }]])
  })

  it('xonasiz bar savdosi: oshxona chekida "Bar", ofitsiant yo‘q', async () => {
    const { svc, k, printed, loginAs } = await kitchenCtx()
    await loginAs('cashier')
    const b = await svc.barSales.open()
    await svc.lines.addProduct(b.session.id, k.manti.id, 1, null)
    await svc.flushKitchenPrints()
    expect(printed[0].html).toContain('<div class="center room">Bar</div>')
    expect(printed[0].html).not.toContain('Ofitsiant:')
    expect(printed[0].html).toContain("Qo'shdi: Kassir (Kassir)")
  })

  it('qaytarishda "BEKOR" cheki; bar mahsuloti qaytsa — chiqmaydi', async () => {
    const { svc, rooms, k, printed, loginAs } = await kitchenCtx()
    const beer = await productByName(svc, 'Pivo 0.5 L')
    const v0 = await svc.sessions.open(rooms.s1, 1, 60)
    const v = await svc.lines.addProducts(v0.session.id, [{ productId: k.osh.id, qty: 3 }, { productId: beer.id, qty: 1 }], null)
    await loginAs('admin')
    await svc.lines.returnLine(v.lines[1].id, 1, '') // pivo
    await svc.lines.returnLine(v.lines[0].id, 2, 'Mijoz voz kechdi')
    await svc.flushKitchenPrints()
    expect(printed).toHaveLength(2)
    expect(printed[1].html).toContain('BEKOR')
    expect(printed[1].html).not.toContain('OSHXONA')
    expect(printed[1].html).toContain('−2 ×')
    expect(printed[1].html).toContain('Osh')
    expect(printed[1].html).toContain(`<span class="pu">2 × ${formatMoney(40_000)}</span><span class="pa">−${formatMoney(80_000)}</span>`)
    expect(printed[1].html).toContain(`<span class="pu">BEKOR SUMMA:</span><span class="pa">−${formatMoney(80_000)} so'm</span>`)
    expect(svc.listKitchenTickets(v0.session.id).map((t) => [t.kind, t.items])).toEqual([
      ['order', [{ name: 'Osh', qty: 3, price: 40_000 }]],
      ['cancel', [{ name: 'Osh', qty: 2, price: 40_000 }]]
    ])
  })

  it('autoPrint=false — chek chiqmaydi, jurnal yozilmaydi; reprint baribir ishlaydi', async () => {
    const { svc, rooms, k, printed } = await kitchenCtx()
    const s = await svc.settings.get()
    await svc.settings.save({ ...s, kitchen: { ...s.kitchen, autoPrint: false } })
    const v0 = await svc.sessions.open(rooms.s1, 1, 60)
    await svc.lines.addProduct(v0.session.id, k.osh.id, 1, null)
    await svc.flushKitchenPrints()
    expect(printed).toHaveLength(0)
    expect(svc.listKitchenTickets(v0.session.id)).toEqual([])
    await svc.kitchen.reprint(v0.session.id)
    expect(printed).toHaveLength(1)
    expect(printed[0].html).toContain('(qayta chop etildi)')
  })

  it('printer xatosi amalni bekor qilmaydi: qator va ombor joyida, jurnalda xato; reprint xatoni ko‘rsatadi, keyin chiqadi', async () => {
    const { svc, rooms, k, printed, fail } = await kitchenCtx()
    fail.kitchen = true
    const v0 = await svc.sessions.open(rooms.s1, 1, 60)
    const v = await svc.lines.addProducts(v0.session.id, [{ productId: k.osh.id, qty: 1 }, { productId: k.lagmon.id, qty: 1 }], null)
    expect(v.lines).toHaveLength(2)
    await svc.flushKitchenPrints()
    expect(printed).toHaveLength(0)
    expect(svc.listKitchenTickets(v0.session.id)).toEqual([expect.objectContaining({ kind: 'order', printed: false, error: 'Printer topilmadi' })])
    expect((await svc.sessions.get(v0.session.id)).lines).toHaveLength(2)

    await expect(svc.kitchen.reprint(v0.session.id)).rejects.toThrow('Printer topilmadi')
    fail.kitchen = false
    await svc.kitchen.reprint(v0.session.id)
    expect(printed).toHaveLength(1)
    expect(printed[0].html).toContain('Osh')
    expect(printed[0].html).toContain("Lag&#39;mon")
  })

  it('reprint: faqat faol oshxona qatorlari; yo‘q bo‘lsa xato; ruxsat session.manage', async () => {
    const { svc, rooms, k, printed, loginAs } = await kitchenCtx()
    const beer = await productByName(svc, 'Pivo 0.5 L')
    const v0 = await svc.sessions.open(rooms.s1, 1, 60)
    await svc.lines.addProduct(v0.session.id, beer.id, 1, null)
    await expect(svc.kitchen.reprint(v0.session.id)).rejects.toThrow("oshxona mahsulotlari yo'q")
    const v = await svc.lines.addProduct(v0.session.id, k.osh.id, 2, null)
    await loginAs('admin')
    await svc.lines.returnLine(v.lines[1].id, 1, '')
    await svc.flushKitchenPrints()
    printed.length = 0
    await loginAs('waiter')
    await svc.kitchen.reprint(v0.session.id)
    expect(printed[0].html).toMatch(/1 ×<\/span> <span class="n">Osh/)
    await svc.auth.logout()
    await expect(svc.kitchen.reprint(v0.session.id)).rejects.toThrow('Avval tizimga kiring')
  })

  it('renderKitchenHtml: HTML escape, 80 mm standart', () => {
    const html = renderKitchenHtml({
      kind: 'order', orderNo: 7, roomName: '<VIP>', items: [{ name: 'Osh & non', qty: 1 }], waiterName: null, addedBy: 'Ali (Kassir)', at: T0, paperWidth: 80
    })
    expect(html).toContain('&lt;VIP&gt;')
    expect(html).toContain('Osh &amp; non')
    expect(html).toContain('size: 80mm')
    expect(html).toContain('Buyurtma № <b>7</b>')
    // Narxsiz (eski jurnal) yozuvi: narx va jami chiqmaydi, qulamaydi
    expect(html).not.toContain('class="pl')
    expect(html).not.toContain('JAMI')
  })

  it('renderKitchenHtml: narxli qatorlar, jami, 58 mm; narxsiz qator aralash bo‘lsa ham ishlaydi', () => {
    const base = { orderNo: 3, roomName: 'Sauna 1', waiterName: null, addedBy: 'Ali (Kassir)', at: T0 }
    const html = renderKitchenHtml({
      ...base, kind: 'reprint', paperWidth: 58,
      items: [{ name: 'Osh', qty: 2, price: 40_000 }, { name: 'Non', qty: 3, price: 4_000 }, { name: 'Eski', qty: 1 }]
    })
    expect(html).toContain('size: 58mm')
    expect(html).toContain(`2 × ${formatMoney(40_000)}</span><span class="pa">${formatMoney(80_000)}`)
    expect(html).toContain(`3 × ${formatMoney(4_000)}</span><span class="pa">${formatMoney(12_000)}`)
    expect(html).toContain(`JAMI:</span><span class="pa">${formatMoney(92_000)} so'm`)
    expect(html).not.toContain('BEKOR')
    const cancel = renderKitchenHtml({ ...base, kind: 'cancel', paperWidth: 80, items: [{ name: 'Osh', qty: 1, price: 40_000 }] })
    expect(cancel).toContain(`BEKOR SUMMA:</span><span class="pa">−${formatMoney(40_000)} so'm`)
  })

  it('jurnaldagi eski (narxsiz) yozuv o‘qiladi', async () => {
    const { svc, rooms } = await kitchenCtx()
    const v0 = await svc.sessions.open(rooms.s1, 1, 60)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(svc as any).db.insert('INSERT INTO kitchen_tickets(session_id, kind, items, at, by, printed, error) VALUES(?,?,?,?,?,1,NULL)', [
      v0.session.id, 'order', JSON.stringify([{ name: 'Osh', qty: 2 }]), T0, 1
    ])
    expect(svc.listKitchenTickets(v0.session.id)[0].items).toEqual([{ name: 'Osh', qty: 2 }])
  })

  it('reprint: narxlar sotilgan narxda (qator narxi) chiqadi', async () => {
    const { svc, rooms, k, printed } = await kitchenCtx()
    const v0 = await svc.sessions.open(rooms.s1, 1, 60)
    await svc.lines.addProduct(v0.session.id, k.osh.id, 2, null)
    await svc.flushKitchenPrints()
    printed.length = 0
    await svc.kitchen.reprint(v0.session.id)
    expect(printed[0].html).toContain(`JAMI:</span><span class="pa">${formatMoney(80_000)} so'm`)
    expect(svc.listKitchenTickets(v0.session.id).at(-1)?.items).toEqual([{ name: 'Osh', qty: 2, price: 40_000 }])
  })
})

describe('oshxona kunlik hisobi', () => {
  it('daily: savdo × sessiya yopilgan paytdagi ulush; qaytarish ayiriladi; payout/payouts; balans', async () => {
    const ctx = await kitchenCtx()
    const { svc, rooms, k, clock, loginAs } = ctx
    const beer = await productByName(svc, 'Pivo 0.5 L')
    // 15-yanvar: 1) Osh 2 (80 000) + Pivo → ulush 100% → 80 000
    const a = await svc.sessions.open(rooms.s1, 1, 60)
    await svc.lines.addProducts(a.session.id, [{ productId: k.osh.id, qty: 2 }, { productId: beer.id, qty: 1 }], null)
    await payAll(ctx, a.session.id)
    // ulush 40% ga o'zgaradi
    const s = await svc.settings.get()
    await svc.settings.save({ ...s, kitchen: { ...s.kitchen, sharePct: 40 } })
    // 2) Manti 3 (90 000), 1 tasi qaytdi → 60 000 × 40% = 24 000
    const b = await svc.sessions.open(rooms.s2, 1, 60)
    const vb = await svc.lines.addProduct(b.session.id, k.manti.id, 3, null)
    await loginAs('admin')
    await svc.lines.returnLine(vb.lines[0].id, 1, '')
    await payAll(ctx, b.session.id)
    // 3) faqat bar — oshxona hisobiga kirmaydi
    const c = await svc.barSales.open()
    await svc.lines.addProduct(c.session.id, beer.id, 1, null)
    await payAll(ctx, c.session.id)
    // 16-yanvar: Lag'mon 1 (35 000) × 40% = 14 000; ulush keyin 50% bo'lsa ham o'zgarmaydi
    clock.t = new Date(2026, 0, 16, 12, 0).getTime()
    const d = await svc.barSales.open()
    await svc.lines.addProduct(d.session.id, k.lagmon.id, 1, null)
    await payAll(ctx, d.session.id)
    await loginAs('owner')
    await svc.settings.save({ ...(await svc.settings.get()), kitchen: { ...s.kitchen, sharePct: 50 } })
    // Ochiq sessiya hisobga kirmaydi
    const e = await svc.sessions.open(rooms.vip, 1, 60)
    await svc.lines.addProduct(e.session.id, k.osh.id, 1, null)

    const sid = (await svc.shifts.current())!.shift.id
    await svc.kitchen.payout(sid, 100_000, ' kechki ')
    await svc.kitchen.payout(sid, 4_000, '')
    expect((await svc.kitchen.daily('2026-01')).map((d) => [d.day, d.sales, d.due, d.orders])).toEqual([
      ['2026-01-15', 140_000, 104_000, 2],
      ['2026-01-16', 35_000, 14_000, 1]
    ])
    expect(await svc.kitchen.daily('2026-02')).toEqual([])
    // Smena bo'yicha: bitta smena ichida ikkala kun
    expect(await svc.kitchen.shifts('2026-01')).toEqual([
      { shiftId: sid, openedAt: T0, closedAt: null, openedByName: 'Ega', sales: 175_000, due: 118_000, paid: 104_000, balance: 14_000, orders: 3 }
    ])
    expect(await svc.kitchen.shifts('2026-02')).toEqual([])
    const pays = await svc.kitchen.payouts('2026-01')
    expect(pays.map((p) => [p.shiftId, p.amount, p.note])).toEqual([
      [sid, 100_000, 'kechki'],
      [sid, 4_000, '']
    ])
    expect(pays[0]).toMatchObject({ by: ctx.staff.owner.id, at: clock.t })
    // Hisobot: oshxona mahsulotlari ham mahsulot tushumida
    const rep = await svc.reports.sales({ from: T0 - HOUR, to: clock.t + HOUR })
    expect(rep.productRevenue).toBe(80_000 + 20_000 + 60_000 + 20_000 + 35_000)
  })

  it('tekshiruvlar va ruxsatlar: payout — staff.manage, daily/payouts — reports.view', async () => {
    const { svc, loginAs } = await kitchenCtx()
    const sid = (await svc.shifts.current())!.shift.id
    await expect(svc.kitchen.payout(99_999, 1000, '')).rejects.toThrow('Smena topilmadi')
    await expect(svc.kitchen.payout(1.5, 1000, '')).rejects.toThrow('Smena topilmadi')
    await expect(svc.kitchen.payout(sid, 0, '')).rejects.toThrow('Summa')
    await expect(svc.kitchen.payout(sid, 10.5, '')).rejects.toThrow('Summa')
    await expect(svc.kitchen.daily('2026-13')).rejects.toThrow('Oy noto')
    await expect(svc.kitchen.shifts('2026-13')).rejects.toThrow('Oy noto')
    await loginAs('admin')
    await expect(svc.kitchen.daily('2026-01')).resolves.toEqual([])
    await expect(svc.kitchen.shifts('2026-01')).resolves.toHaveLength(1)
    await expect(svc.kitchen.payouts('2026-01')).resolves.toEqual([])
    await expect(svc.kitchen.payout(sid, 1000, '')).rejects.toThrow(DENIED)
    for (const who of ['cashier', 'waiter'] as const) {
      await loginAs(who)
      await expect(svc.kitchen.daily('2026-01')).rejects.toThrow(DENIED)
      await expect(svc.kitchen.shifts('2026-01')).rejects.toThrow(DENIED)
      await expect(svc.kitchen.payouts('2026-01')).rejects.toThrow(DENIED)
      await expect(svc.kitchen.payout(sid, 1000, '')).rejects.toThrow(DENIED)
    }
  })

  it('sozlama: ulush 0..100, oshxona qog‘ozi 58/80', async () => {
    const { svc } = await setup()
    const s = await svc.settings.get()
    await expect(svc.settings.save({ ...s, kitchen: { ...s.kitchen, sharePct: 101 } })).rejects.toThrow('Oshxona ulushi')
    await expect(svc.settings.save({ ...s, kitchen: { ...s.kitchen, sharePct: -1 } })).rejects.toThrow('Oshxona ulushi')
    await expect(svc.settings.save({ ...s, kitchen: { ...s.kitchen, paperWidth: 57 as 58 } })).rejects.toThrow("Oshxona cheki qog'ozi")
    const saved = await svc.settings.save({ ...s, kitchen: { sharePct: 30.555, printerName: '  XP-58  ', paperWidth: 58, autoPrint: false } })
    expect(saved.kitchen).toEqual({ sharePct: 30.56, printerName: 'XP-58', paperWidth: 58, autoPrint: false })
  })
})

describe('mahsulot bo‘yicha chek (printTicket)', () => {
  it('belgilangan bar mahsuloti qo‘shilganda chek chiqadi, boshqasida chiqmaydi; qaytarishda BEKOR cheki', async () => {
    const { svc, rooms, printed } = await kitchenCtx()
    const beer = await productByName(svc, 'Pivo 0.5 L')
    const cola = await productByName(svc, 'Suv 0.5 L')
    const v0 = await svc.sessions.open(rooms.s1, 1, 60)

    await svc.lines.addProduct(v0.session.id, cola.id, 1, null)
    expect(printed).toHaveLength(0)

    const saved = await svc.catalog.saveProduct({ ...beer, printTicket: true })
    expect(saved.printTicket).toBe(true)
    expect((await productByName(svc, 'Pivo 0.5 L')).printTicket).toBe(true)
    const v = await svc.lines.addProduct(v0.session.id, beer.id, 2, null)
    await svc.flushKitchenPrints()
    expect(printed).toHaveLength(1)
    expect(printed[0].html).toContain('Pivo 0.5 L')
    expect(printed[0].html).not.toContain('Suv 0.5')
    // bar mahsuloti bo'lib qoladi (oshxona ulushiga kirmaydi)
    expect(v.lines.find((l) => l.name === 'Pivo 0.5 L')!.department).toBe('bar')

    await svc.lines.returnLine(v.lines.find((l) => l.name === 'Pivo 0.5 L')!.id, 1, '')
    await svc.flushKitchenPrints()
    expect(printed).toHaveLength(2)
    expect(printed[1].html).toContain('BEKOR')

    // belgi olib tashlansa — keyingi buyurtmada chek yo'q
    await svc.catalog.saveProduct({ ...beer, printTicket: false })
    await svc.lines.addProduct(v0.session.id, beer.id, 1, null)
    await svc.flushKitchenPrints()
    expect(printed).toHaveLength(2)
  })
})

describe('oshxona hisobi: vaqt oralig‘i (soat:daqiqa)', () => {
  it('kitchen.range: faqat oraliqdagi savdo va berilgan pul; kunlar kesimi', async () => {
    const { svc, rooms, k, clock } = await kitchenCtx()
    const sellAt = async (hh: number, mm: number, qty: number) => {
      clock.t = new Date(2026, 0, 15, hh, mm, 0, 0).getTime()
      const v0 = await svc.sessions.open(rooms.s1, 1, 60)
      await svc.lines.addProduct(v0.session.id, k.osh.id, qty, null)
      const v = await svc.sessions.get(v0.session.id)
      await svc.checkout.pay(v0.session.id, [{ method: 'cash', amount: v.total }], null)
    }
    await sellAt(10, 0, 1) // Osh 40 000 (sessiya yopilishi 10:00)
    await sellAt(12, 30, 2) // 80 000
    await sellAt(15, 0, 1) // 40 000
    clock.t = new Date(2026, 0, 15, 12, 45).getTime()
    await svc.kitchen.payout((await svc.shifts.current())!.shift.id, 30_000, 'oshpaz')
    const at = (hh: number, mm: number) => new Date(2026, 0, 15, hh, mm).getTime()

    const mid = await svc.kitchen.range({ from: at(12, 0), to: at(13, 0) })
    expect(mid).toMatchObject({ orders: 1, sales: 80_000, due: 80_000, paid: 30_000, balance: 50_000 })
    expect(mid.days).toEqual([{ day: '2026-01-15', sales: 80_000, due: 80_000, paid: 30_000, balance: 50_000, orders: 1 }])
    expect(mid.payouts).toHaveLength(1)

    const all = await svc.kitchen.range({ from: at(0, 0), to: at(23, 59) })
    expect(all).toMatchObject({ orders: 3, sales: 160_000, paid: 30_000 })
    const none = await svc.kitchen.range({ from: at(12, 46), to: at(14, 0) })
    expect(none).toMatchObject({ orders: 0, sales: 0, paid: 0, days: [], payouts: [] })
    await expect(svc.kitchen.range({ from: 5, to: 1 })).rejects.toThrow("noto'g'ri")
  })
})

describe('oshxona: tarix va pul berish chegarasi', () => {
  it('kitchen.history: nima sotildi, qaysi sessiyada, kim qo‘shdi; faqat oshxona mahsulotlari', async () => {
    const { svc, rooms, k, staff, clock, loginAs } = await kitchenCtx()
    const beer = await productByName(svc, 'Pivo 0.5 L')
    const v0 = await svc.sessions.open(rooms.s1, 1, 60, staff.waiter.id)
    await loginAs('cashier')
    await svc.lines.addProducts(v0.session.id, [{ productId: k.osh.id, qty: 2 }, { productId: beer.id, qty: 1 }], null)
    await loginAs('owner')
    const range = { from: clock.t - 1000, to: clock.t + 60_000 }
    let h = await svc.kitchen.history(range)
    expect(h).toHaveLength(1)
    expect(h[0]).toMatchObject({ sessionId: v0.session.id, name: 'Osh', qty: 2, unitPrice: 40_000, amount: 80_000, addedBy: 'Kassir', waiterName: 'Sardor', status: 'open', receiptNo: null, roomName: 'Sauna 1' })
    await svc.lines.returnLine((await svc.sessions.get(v0.session.id)).lines.find((l) => l.name === 'Osh')!.id, 1, '')
    h = await svc.kitchen.history(range)
    expect(h[0]).toMatchObject({ returnedQty: 1, amount: 40_000 })
    clock.advanceMin(60)
    const total = (await svc.sessions.get(v0.session.id)).total
    await svc.checkout.pay(v0.session.id, [{ method: 'cash', amount: total }], null)
    h = await svc.kitchen.history({ from: range.from, to: clock.t + 1000 })
    expect(h[0]).toMatchObject({ status: 'closed', receiptNo: 1 })
    expect(await svc.kitchen.history({ from: clock.t + 5000, to: clock.t + 9000 })).toEqual([])
  })

  it('oshxonaga balansdan ortiq pul berib bo‘lmaydi', async () => {
    const { svc, rooms, k, clock, loginAs } = await kitchenCtx()
    const v0 = await svc.sessions.open(rooms.s1, 1, 60)
    await svc.lines.addProduct(v0.session.id, k.osh.id, 1, null) // 40 000 × 100%
    clock.advanceMin(60)
    const total = (await svc.sessions.get(v0.session.id)).total
    await svc.checkout.pay(v0.session.id, [{ method: 'cash', amount: total }], null)
    await loginAs('owner')
    const key = (await svc.shifts.current())!.shift.id
    await expect(svc.kitchen.payout(key, 40_001, '')).rejects.toThrow('balansi yetarli emas')
    await svc.kitchen.payout(key, 25_000, '')
    await expect(svc.kitchen.payout(key, 15_001, '')).rejects.toThrow('berilishi mumkin: 15000')
    await svc.kitchen.payout(key, 15_000, '')
    await expect(svc.kitchen.payout(key, 1, '')).rejects.toThrow('balansi yetarli emas')
  })
})

describe('oshxona: smena bo\'yicha pul berish', () => {
  it('har smena alohida hisoblanadi; yopilgan smena qoldig\'i ham beriladi; boshqa smena hisobidan berib bo\'lmaydi', async () => {
    const ctx = await kitchenCtx()
    const { svc, rooms, k, clock, loginAs } = ctx
    const sell = async (qty: number) => {
      const v0 = await svc.sessions.open(rooms.s1, 1, 60)
      await svc.lines.addProduct(v0.session.id, k.osh.id, qty, null) // Osh 40 000
      await payAll(ctx, v0.session.id)
    }
    await loginAs('owner')
    const s1 = (await svc.shifts.current())!.shift.id
    await sell(1) // 1-smena: 40 000
    clock.advanceMin(600)
    const opened = await svc.shifts.open() // 1-smena yopiladi, 2-smena ochiladi
    const s2 = opened.shift.shift.id
    expect(s2).not.toBe(s1)
    await sell(2) // 2-smena: 80 000
    const rows = await svc.kitchen.shifts('2026-01')
    expect(rows.map((r) => [r.shiftId, r.sales, r.due, r.balance, r.orders, r.closedAt == null])).toEqual([
      [s2, 80_000, 80_000, 80_000, 1, true],
      [s1, 40_000, 40_000, 40_000, 1, false]
    ])
    // Yopilgan 1-smena uchun pul berish mumkin, lekin faqat o'z qoldig'i ichida
    await expect(svc.kitchen.payout(s1, 40_001, '')).rejects.toThrow('berilishi mumkin: 40000')
    await svc.kitchen.payout(s1, 40_000, 'kecha')
    await svc.kitchen.payout(s2, 30_000, '')
    const after = await svc.kitchen.shifts('2026-01')
    expect(after.map((r) => [r.shiftId, r.paid, r.balance])).toEqual([[s2, 30_000, 50_000], [s1, 40_000, 0]])
    await expect(svc.kitchen.payout(s1, 1, '')).rejects.toThrow('balansi yetarli emas')
    const pays = await svc.kitchen.payouts('2026-01')
    expect(pays.filter((p) => p.shiftId === s1)).toHaveLength(1)
  })
})

describe('oshxona: pul berish usuli', () => {
  it('usul saqlanadi; kassadagi naqddan faqat naqd ayiriladi; noto‘g‘ri usul rad', async () => {
    const ctx = await kitchenCtx()
    const { svc, rooms, k, clock, loginAs } = ctx
    const v0 = await svc.sessions.open(rooms.s1, 1, 60)
    await svc.lines.addProduct(v0.session.id, k.osh.id, 2, null) // 80 000
    await payAll(ctx, v0.session.id)
    await loginAs('owner')
    const sid = (await svc.shifts.current())!.shift.id
    const a = await svc.kitchen.payout(sid, 10_000, '')
    const b = await svc.kitchen.payout(sid, 20_000, 'Click', 'card')
    const c = await svc.kitchen.payout(sid, 5_000, '', 'terminal')
    expect([a.method, b.method, c.method]).toEqual(['cash', 'card', 'terminal'])
    await expect(svc.kitchen.payout(sid, 1, '', 'debt' as never)).rejects.toThrow("To'lov usuli noto'g'ri")
    expect((await svc.kitchen.shifts('2026-01'))[0]).toMatchObject({ paid: 35_000, balance: 45_000 })
    expect((await svc.kitchen.payouts('2026-01')).map((p) => p.method)).toEqual(['cash', 'card', 'terminal'])
    const rep = await svc.reports.sales({ from: 0, to: clock.t + 86_400_000 })
    expect(rep.cashDrawer.kitchenPayouts).toBe(10_000)
  })
})
