/**
 * Hisobot ekrani: davr tanlash, KPI, to'lov ulushi, kunlar grafigi (SVG), xonalar, mahsulotlar,
 * xizmat ko'rsatuvchilar, kassirlar va qaytarishlar. Tashqi kutubxonasiz.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PayMethod, ReportRange, Room, SalesFilter, SalesReport, Staff } from '@shared/types'
import type { IconName } from '../../ui'
import { api } from '../../api'
import { useApp } from '../../store/app'
import { useNav } from '../../store/nav'
import { useCan } from '../../store/auth'
import { METHOD_ICON, METHOD_LABEL, PAY_FILL, PAY_METHODS } from '../checkout/methods'
import { MethodBadge } from '../checkout/MethodBadge'
import ProfitView from '../profit/ProfitView'
import { ShiftSelect } from '../history/ShiftSelect'
import { ShiftsTab } from './ShiftsTab'
import { fromInputDT, toInputDT } from '../history/common'
import {
  Button, Card, EmptyState, Field, Icon, Input, Money, PageHeader, Segmented, Select, Spinner, formatDate, formatDateShort,
  formatDateTime, formatMoney, getNow, toast, cx
} from '../../ui'
import './reports.css'

type Preset = 'today' | 'yesterday' | 'week' | 'month' | 'custom' | 'shift'
type ReturnRow = Awaited<ReturnType<typeof api.reports.returns>>[number]

const DAY = 86_400_000
const startOfDay = (ts: number) => {
  const d = new Date(ts)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}
/** Kalendar kuni qo'shish (DST xavfsiz) */
const addDays = (ts: number, n: number) => {
  const d = new Date(ts)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime()
}
const p2 = (n: number) => (n < 10 ? '0' + n : '' + n)
const toInput = (ts: number) => {
  const d = new Date(ts)
  return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate())
}
const fromInput = (s: string): number | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : null
}

function presetRange(p: Exclude<Preset, 'custom' | 'shift'>, now: number): ReportRange {
  const today = startOfDay(now)
  const tomorrow = addDays(today, 1)
  switch (p) {
    case 'today': return { from: today, to: tomorrow }
    case 'yesterday': return { from: addDays(today, -1), to: today }
    case 'week': return { from: addDays(today, -6), to: tomorrow }
    case 'month': {
      const d = new Date(today)
      return { from: new Date(d.getFullYear(), d.getMonth(), 1).getTime(), to: tomorrow }
    }
  }
}

function rangeLabel(r: ReportRange): string {
  const last = r.to - 1
  return startOfDay(r.from) === startOfDay(last) ? formatDate(r.from, false) : formatDateShort(r.from) + ' – ' + formatDateShort(last)
}

// Yorliq/ikonka/rang — checkout/methods.ts va tokens.css (--pay-*) dagi yagona manba
const METHODS = PAY_METHODS.map((key) => ({ key, label: METHOD_LABEL[key], color: PAY_FILL[key], icon: METHOD_ICON[key] }))

const pct = (v: number, total: number) => (total > 0 ? Math.round((v / total) * 1000) / 10 : 0)

export default function ReportsScreen() {
  const businessName = useApp((s) => s.businessName)
  const go = useNav((s) => s.go)
  const canProfit = useCan('profit.view')
  const [tab, setTab] = useState<'sales' | 'profit' | 'shifts'>('sales')
  const [preset, setPreset] = useState<Preset>('today')
  const [fromStr, setFromStr] = useState(() => toInputDT(startOfDay(getNow())))
  const [toStr, setToStr] = useState(() => toInputDT(getNow()))
  const [range, setRange] = useState<ReportRange>(() => presetRange('today', getNow()))
  const [data, setData] = useState<{ sales: SalesReport; returns: ReturnRow[]} | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [roomId, setRoomId] = useState('all')
  const [cashierId, setCashierId] = useState('all')
  const [method, setMethod] = useState('all')
  const [rooms, setRooms] = useState<Room[]>([])
  const [staffList, setStaffList] = useState<Staff[]>([])
  const seq = useRef(0)
  const filter = useMemo<SalesFilter>(() => ({
    roomId: roomId === 'all' ? null : Number(roomId),
    cashierId: cashierId === 'all' ? null : Number(cashierId),
    method: method === 'all' ? null : (method as PayMethod)
  }), [roomId, cashierId, method])
  const filtered = roomId !== 'all' || cashierId !== 'all' || method !== 'all'

  useEffect(() => {
    api.rooms.list().then(setRooms).catch(() => undefined)
    api.staff.list().then(setStaffList).catch(() => undefined)
  }, [])

  const load = useCallback((r: ReportRange, f: SalesFilter) => {
    const my = ++seq.current
    setLoading(true)
    setFailed(false)
    Promise.all([api.reports.sales(r, f), api.reports.returns(r)])
      .then(([sales, returns]) => {
        if (my !== seq.current) return
        setData({ sales, returns })
        setLoading(false)
      })
      .catch((e) => {
        if (my !== seq.current) return
        toast.error(e)
        setFailed(true)
        setLoading(false)
      })
  }, [])

  useEffect(() => load(range, filter), [range, filter, load])

  const pickPreset = (p: Preset) => {
    setPreset(p)
    if (p !== 'custom' && p !== 'shift') {
      const r = presetRange(p, getNow())
      setRange(r)
      setFromStr(toInputDT(r.from))
      setToStr(toInputDT(r.to - 1))
    }
  }

  const applyCustom = () => {
    const f = fromInputDT(fromStr)
    const t = fromInputDT(toStr)
    if (f === null || t === null) return toast.warning('Sana va vaqtni kiriting')
    if (t < f) return toast.warning("Oxirgi vaqt boshlanishidan oldin bo'lishi mumkin emas")
    setRange({ from: f, to: t + 60_000 })
  }

  const s = data?.sales
  const empty = !!s && s.sessionsCount === 0 && (s.barSales ? s.barSales.count : 0) === 0 && data!.returns.length === 0 && s.debtCollections.length === 0

  return (
    <div className="rep">
      <PageHeader
        title="Hisobot"
        icon="reports"
        subtitle={rangeLabel(range)}
        actions={
          <>
            <Button variant="ghost" icon="flame" onClick={() => go('kitchen')}>
              Oshxona hisobi
            </Button>
            <Button variant="secondary" icon="printer" onClick={() => window.print()} disabled={!data}>
              Chop etish
            </Button>
          </>
        }
      />

      <div className="rep-print-head">
        <div className="rep-print-head__biz">{businessName || 'Delfin Sauna'}</div>
        <div>Savdo hisoboti: {rangeLabel(range)}</div>
        <div>Chop etildi: {formatDateTime(getNow())}</div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <Segmented
          size="lg"
          value={tab}
          onChange={(v) => setTab(v as 'sales' | 'profit' | 'shifts')}
          options={[
            { value: 'sales', label: 'Savdo', icon: 'reports' },
            { value: 'shifts', label: 'Smenalar', icon: 'clock' },
            ...(canProfit ? [{ value: 'profit' as const, label: 'Sof foyda', icon: 'percent' as const }] : [])
          ]}
          data-testid="rep-tabs"
        />
        <div className="rep-period">
          <Segmented
            size="lg"
            value={preset}
            onChange={(v) => pickPreset(v as Preset)}
            options={[
              { value: 'today', label: 'Bugun' },
              { value: 'yesterday', label: 'Kecha' },
              { value: 'week', label: '7 kun' },
              { value: 'month', label: 'Bu oy' },
              { value: 'shift', label: 'Smena', icon: 'clock' },
              { value: 'custom', label: 'Oraliq', icon: 'calendar' }
            ]}
          />
          {preset === 'shift' && <ShiftSelect onPick={(r) => { setRange(r); setFromStr(toInputDT(r.from)); setToStr(toInputDT(r.to - 1)) }} />}
          {preset === 'custom' && (
            <div className="rep-period__custom">
              <Field label="Dan">
                <Input type="datetime-local" value={fromStr} max={toStr || undefined} onChange={(e) => setFromStr(e.target.value)} />
              </Field>
              <Field label="Gacha">
                <Input type="datetime-local" value={toStr} min={fromStr || undefined} onChange={(e) => setToStr(e.target.value)} />
              </Field>
              <Button variant="primary" icon="check" onClick={applyCustom}>Ko'rsatish</Button>
            </div>
          )}
          {loading && data && <Spinner size={24} />}
        </div>
        {tab === 'sales' && (
          <div className="rep-filters" data-testid="rep-filters">
            <Select size="lg" value={roomId} onChange={(e) => setRoomId(e.target.value)} aria-label="Xona" data-testid="rep-room">
              <option value="all">Barcha xonalar</option>
              <option value="0">Bar (xonasiz)</option>
              {rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
            <Select size="lg" value={cashierId} onChange={(e) => setCashierId(e.target.value)} aria-label="Kassir" data-testid="rep-cashier">
              <option value="all">Barcha kassirlar</option>
              {staffList.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
            </Select>
            <Select size="lg" value={method} onChange={(e) => setMethod(e.target.value)} aria-label="To'lov usuli" data-testid="rep-method">
              <option value="all">Barcha to'lovlar</option>
              <option value="cash">Naqd</option>
              <option value="card">Click</option>
              <option value="terminal">Terminal</option>
              <option value="debt">Qarz</option>
            </Select>
            {filtered && (
              <>
                <Button variant="ghost" icon="x" onClick={() => { setRoomId('all'); setCashierId('all'); setMethod('all') }}>Filtrni tozalash</Button>
                <span className="subtle">Filtr yoqilgan: kassa hisobi va qarz undirish ko'rsatilmaydi</span>
              </>
            )}
          </div>
        )}
      </div>

      {tab === 'profit' && canProfit && <ProfitView range={range} />}
      {tab === 'shifts' && <ShiftsTab onPick={(r) => { setPreset('shift'); setRange(r); setFromStr(toInputDT(r.from)); setToStr(toInputDT(r.to - 1)); setTab('sales') }} />}

      {tab === 'sales' && !data && loading && <div className="rep-center"><Spinner size={40} /></div>}
      {tab === 'sales' && !data && failed && (
        <EmptyState
          size="lg"
          icon="alert"
          title="Hisobotni yuklab bo'lmadi"
          action={<Button variant="primary" icon="refresh" onClick={() => load(range, filter)}>Qayta urinish</Button>}
        />
      )}

      {tab === 'sales' && s && empty && (
        <EmptyState
          size="lg"
          icon="reports"
          title="Bu davrda savdo bo'lmagan"
          description={rangeLabel(range) + ' oralig\'ida yopilgan sessiya ham, qaytarish ham yo\'q. Boshqa davrni tanlang.'}
          action={preset !== 'week' ? <Button variant="secondary" onClick={() => pickPreset('week')}>Oxirgi 7 kunni ko'rish</Button> : undefined}
        />
      )}

      {tab === 'sales' && s && !empty && (
        <div className={cx('rep__content', loading && 'is-loading')}>
          {!filtered && <CashDrawer s={s} />}
          <Kpis s={s} />

          <div className="rep-row rep-row--pay">
            <PaymentShare s={s} />
            <DayChart s={s} range={range} />
          </div>

          <div className="rep-row">
            <Card title="Xonalar bo'yicha" subtitle="Tushum va sessiyalar" padding="md">
              {s.byRoom.length === 0 ? <Mute>Ma'lumot yo'q</Mute> : (
                <BarList
                  rows={s.byRoom.map((r) => ({ key: r.roomId, label: r.roomId === 0 ? r.roomName || 'Bar (xonasiz)' : r.roomName, value: r.total, extra: r.sessions + (r.roomId === 0 ? ' ta savdo' : ' ta sessiya') }))}
                />
              )}
            </Card>
            <TableCard title="Eng ko'p sotilgan mahsulotlar" subtitle="Qaytarilganlar chiqarilgan">
              {s.byProduct.length === 0 ? <div className="rep-pad"><Mute>Mahsulot sotilmagan</Mute></div> : (
                <table className="ui-table rep-table">
                  <thead><tr><th>#</th><th>Mahsulot</th><th className="r">Soni</th><th className="r">Summa</th></tr></thead>
                  <tbody>
                    {s.byProduct.slice(0, 10).map((p, i) => (
                      <tr key={p.name}>
                        <td className="rep-table__n">{i + 1}</td>
                        <td>{p.name}</td>
                        <td className="r num">{p.qty}</td>
                        <td className="r"><Money value={p.amount} size="sm" currency={false} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </TableCard>
          </div>

          <div className="rep-row">
            <TableCard title="Xizmat ko'rsatuvchilar" subtitle="Ko'rsatilgan xizmatlar summasi (ulush emas)">
              {s.byProvider.length === 0 ? <div className="rep-pad"><Mute>Xizmat ko'rsatilmagan</Mute></div> : (
                <table className="ui-table rep-table">
                  <thead><tr><th>Xodim</th><th className="r">Xizmatlar</th><th className="r">Summa</th></tr></thead>
                  <tbody>
                    {s.byProvider.map((p) => (
                      <tr key={p.staffId}>
                        <td>{p.name || '—'}</td>
                        <td className="r num">{p.count} ta</td>
                        <td className="r"><Money value={p.amount} size="sm" currency={false} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </TableCard>
            <TableCard title="Kassirlar bo'yicha" subtitle="Hisobni yopgan xodim">
              {s.byStaff.length === 0 ? <div className="rep-pad"><Mute>Ma'lumot yo'q</Mute></div> : (
                <table className="ui-table rep-table">
                  <thead><tr><th>Xodim</th><th className="r">Sessiyalar</th><th className="r">Tushum</th></tr></thead>
                  <tbody>
                    {s.byStaff.map((p) => (
                      <tr key={p.staffId}>
                        <td>{p.name || '—'}</td>
                        <td className="r num">{p.sessions} ta</td>
                        <td className="r"><Money value={p.total} size="sm" currency={false} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </TableCard>
          </div>

          <TableCard
            title="Ofitsiantlar"
            subtitle="Ofitsiant o'zi olib borgan bar va oshxona mahsulotlaridan (qaytarishlar ayirilgan); xizmatlar va xona vaqti kirmaydi"
            actions={<Button variant="ghost" size="sm" iconRight="chevronRight" onClick={() => go('waiters')}>Oylik hisob</Button>}
          >
            {s.byWaiter.length === 0 ? <div className="rep-pad"><Mute>Ofitsiantlar olib borgan buyurtma yo'q</Mute></div> : (
              <table className="ui-table rep-table" data-testid="rep-waiters">
                <thead><tr><th>Ofitsiant</th><th className="r">Sessiyalar</th><th className="r">Olib borgani</th><th className="r">Haq</th></tr></thead>
                <tbody>
                  {s.byWaiter.map((w) => (
                    <tr key={w.staffId}>
                      <td>{w.name || '—'}</td>
                      <td className="r num">{w.sessions} ta</td>
                      <td className="r"><Money value={w.productSales} size="sm" currency={false} /></td>
                      <td className="r"><Money value={w.commission} size="sm" currency={false} tone="accent" /></td>
                    </tr>
                  ))}
                </tbody>
                {s.byWaiter.length > 1 && (
                  <tfoot>
                    <tr className="rep-table__total">
                      <td>Jami</td>
                      <td className="r num">{s.byWaiter.reduce((a, w) => a + w.sessions, 0)} ta</td>
                      <td className="r"><Money value={s.byWaiter.reduce((a, w) => a + w.productSales, 0)} size="sm" currency={false} /></td>
                      <td className="r"><Money value={s.byWaiter.reduce((a, w) => a + w.commission, 0)} size="sm" currency={false} /></td>
                    </tr>
                  </tfoot>
                )}
              </table>
            )}
          </TableCard>

          {!filtered && (
          <TableCard
            title="Eski qarzlardan kirim"
            subtitle={s.debtCollections.length ? 'Jami ' + formatMoney(s.debtCollections.reduce((a, d) => a + d.amount, 0)) + " so'm, to'lov turlariga qo'shilgan — qachongi qarz ekani ko'rsatilgan" : undefined}
          >
            {s.debtCollections.length === 0 ? (
              <div className="rep-pad"><Mute>Bu davrda qarz undirilmagan</Mute></div>
            ) : (
              <table className="ui-table rep-table" data-testid="rep-debt-payments">
                <thead><tr><th>Qachon to'ladi</th><th>Qarzdor</th><th>Qarz sanasi</th><th>Usul</th><th className="r">Summa</th></tr></thead>
                <tbody>
                  {s.debtCollections.map((d, i) => (
                    <tr key={d.at + '-' + i}>
                      <td className="num nowrap">{formatDateTime(d.at)}</td>
                      <td>{d.debtorName}</td>
                      <td className="num nowrap">{formatDateShort(d.debtDate)}</td>
                      <td><MethodBadge method={d.method} size="sm" /></td>
                      <td className="r"><Money value={d.amount} size="sm" currency={false} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </TableCard>
          )}

          <TableCard
            title="Qaytarishlar"
            subtitle={data!.returns.length ? data!.returns.length + ' ta, jami ' + formatMoney(s.returnsAmount) + " so'm" : undefined}
          >
            {data!.returns.length === 0 ? (
              <div className="rep-pad"><Mute>Bu davrda qaytarish bo'lmagan</Mute></div>
            ) : (
              <table className="ui-table rep-table">
                <thead>
                  <tr><th>Vaqt</th><th>Mahsulot</th><th className="r">Soni</th><th className="r">Summa</th><th>Sabab</th><th>Kim</th><th>Xona</th></tr>
                </thead>
                <tbody>
                  {data!.returns.map((r, i) => (
                    <tr key={r.at + '-' + i}>
                      <td className="num nowrap">{formatDateTime(r.at)}</td>
                      <td>{r.productName}</td>
                      <td className="r num">{r.qty}</td>
                      <td className="r"><Money value={r.amount} size="sm" currency={false} /></td>
                      <td className="rep-table__reason">{r.reason || '—'}</td>
                      <td>{r.by || '—'}</td>
                      <td>{r.roomName}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </TableCard>
        </div>
      )}

    </div>
  )
}

function TableCard({ title, subtitle, actions, children }: {
  title: string; subtitle?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode
}) {
  return (
    <Card padding="none" className="rep-tcard">
      <div className="rep-tcard__head">
        <div className="rep-tcard__titles">
          <div className="rep-tcard__title">{title}</div>
          {subtitle && <div className="rep-tcard__sub">{subtitle}</div>}
        </div>
        {actions && <div className="rep-tcard__actions">{actions}</div>}
      </div>
      {children}
    </Card>
  )
}

const Mute = ({ children }: { children: React.ReactNode }) => <div className="rep-mute">{children}</div>

/* ───────────── KPI ───────────── */
function Kpis({ s }: { s: SalesReport }) {
  const bar = s.barSales || { count: 0, total: 0 }
  const tiles: { label: string; icon: IconName; value: number; tone?: 'warning' | 'danger'; sign?: boolean; note?: string }[] = [
    { label: 'Vaqt', icon: 'clock', value: s.timeRevenue },
    { label: 'Bar + oshxona', icon: 'bar', value: s.productRevenue },
    { label: 'Xizmat', icon: 'sparkles', value: s.serviceRevenue },
    { label: 'Obsluga', icon: 'tag', value: s.serviceCharge || 0 },
    { label: 'Chegirma', icon: 'percent', value: s.discounts, tone: 'warning', note: s.discountCount > 0 ? s.discountCount + ' ta chekdan' : undefined },
    { label: 'Qaytarilgan', icon: 'undo', value: s.returnsAmount, tone: 'danger' }
  ]
  return (
    <div className="rep-kpis">
      <Card tone="accent" padding="lg" className="rep-kpi rep-kpi--main">
        <div className="rep-kpi__label"><Icon name="cash" size={22} /> Jami tushum</div>
        <Money value={s.total} size="3xl" tone="accent" />
        <div className="rep-kpi__note">Qaytarishlar va chegirmalar hisobga olingan</div>
        <div className="rep-kpi__bar" data-testid="rep-bar-sales" title="Xonaga bog'lanmagan bar savdolari (jami tushumga kiradi, ofitsiant ulushi yo'q)">
          <div className="rep-kpi__label"><Icon name="receipt" size={22} /> Bar (xonasiz)</div>
          <div className="rep-kpi__barval">
            <span className="rep-kpi__count num">{bar.count}<span className="rep-kpi__unit"> ta</span></span>
            <Money value={bar.total} size="xl" />
          </div>
        </div>
      </Card>
      {tiles.map((t) => (
        <Card key={t.label} padding="md" className="rep-kpi">
          <div className="rep-kpi__label"><Icon name={t.icon} size={22} /> {t.label}</div>
          <Money value={t.value} size="xl" tone={t.value > 0 && t.tone ? t.tone : 'default'} />
          {t.note && <div className="rep-kpi__note" data-testid="rep-discount-count">{t.note}</div>}
        </Card>
      ))}
      <Card padding="md" className="rep-kpi">
        <div className="rep-kpi__label"><Icon name="rooms" size={22} /> Xona seanslari</div>
        <div className="rep-kpi__count num">{s.sessionsCount}<span className="rep-kpi__unit"> ta</span></div>
      </Card>
    </div>
  )
}

/* ───────────── Kassadagi naqd ───────────── */
function CashDrawer({ s }: { s: SalesReport }) {
  const c = s.cashDrawer
  const rows: { label: string; value: number; sign: '+' | '−' }[] = [
    { label: 'Naqd savdo', value: c.sales, sign: '+' },
    { label: "Eski qarzlardan naqd kirim", value: c.debtCollected, sign: '+' },
    { label: 'Bekor qilingan hisoblar (qaytarilgan naqd)', value: c.refunds, sign: '−' },
    { label: 'Xarajatlar', value: c.expenses, sign: '−' },
    { label: 'Ofitsiantlarga berilgan (naqd)', value: c.waiterPayouts, sign: '−' },
    { label: 'Oshxonaga berilgan (naqd)', value: c.kitchenPayouts, sign: '−' }
  ]
  return (
    <Card tone="accent" padding="lg" className="rep-cash" data-testid="rep-cash">
      <div className="rep-cash__head">
        <div>
          <div className="rep-kpi__label"><Icon name="cash" size={22} /> Kassada bo'lishi kerak naqd</div>
          <Money value={c.expected} size="3xl" tone="accent" />
        </div>
        {s.voided.count > 0 && (
          <div className="rep-cash__void" data-testid="rep-voided">
            Bekor qilingan: <b className="num">{s.voided.count} ta</b> · qaytarilgan pul <b className="num">{formatMoney(s.voided.refund)}</b> so'm
          </div>
        )}
      </div>
      <div className="rep-cash__rows">
        {rows.filter((r) => r.value !== 0).map((r) => (
          <div key={r.label} className="rep-cash__row">
            <span>{r.sign} {r.label}</span>
            <Money value={r.value} size="md" currency={false} tone={r.sign === '−' ? 'muted' : 'default'} />
          </div>
        ))}
      </div>
    </Card>
  )
}

/* ───────────── To'lov turlari ───────────── */
function PaymentShare({ s }: { s: SalesReport }) {
  const bm = { cash: s.byMethod.cash || 0, card: s.byMethod.card || 0, terminal: s.byMethod.terminal || 0, debt: s.byMethod.debt || 0 }
  const sum = bm.cash + bm.card + bm.terminal + bm.debt
  const shares = [
    { label: 'Ofitsiantlar ulushi', value: s.shares?.waiters || 0 },
    { label: 'Oshxona ulushi', value: s.shares?.kitchen || 0 }
  ].filter((x) => x.value > 0)
  const cost = shares.reduce((a, x) => a + x.value, 0)
  return (
    <Card title="To'lov turlari" subtitle="Ulushi, jami to'lovga nisbatan" padding="md" className="rep-pay">
      {sum === 0 && cost === 0 ? <Mute>To'lovlar yo'q</Mute> : (
        <>
          <div className="rep-stack" role="img" aria-label="To'lov turlari ulushi">
            {METHODS.map((m) => bm[m.key] > 0 && (
              <div key={m.key} className="rep-stack__seg" style={{ width: pct(bm[m.key], sum) + '%', background: m.color }} title={m.label} />
            ))}
          </div>
          <div className="rep-pay__rows">
            {METHODS.map((m) => (
              <div key={m.key} className="rep-pay__row" data-method={m.key} data-pay={m.key}>
                <span className="rep-pay__dot" style={{ background: m.color }} />
                <Icon name={m.icon} size={22} />
                <span className="rep-pay__name pay-text">{m.label}</span>
                <span className="rep-pay__pct num">{pct(bm[m.key], sum)}%</span>
                <Money value={bm[m.key]} size="md" currency={false} />
              </div>
            ))}
          </div>
          {cost > 0 && (
            <div className="rep-pay__rows rep-pay__shares" data-testid="rep-shares">
              {shares.map((x) => (
                <div key={x.label} className="rep-pay__row">
                  <span className="rep-pay__name">− {x.label}<span className="rep-pay__sub">Xarajat, naqddan ayiriladi</span></span>
                  <Money value={x.value} size="md" currency={false} tone="muted" />
                </div>
              ))}
              <div className="rep-pay__row">
                <span className="rep-pay__name">Naqd qoldiq</span>
                <Money value={bm.cash - cost} size="md" currency={false} />
              </div>
              <div className="rep-pay__row">
                <span className="rep-pay__name">Jami qoldiq<span className="rep-pay__sub">Naqd qoldiq + Click + terminal</span></span>
                <Money value={bm.cash - cost + bm.card + bm.terminal} size="md" currency={false} />
              </div>
            </div>
          )}
        </>
      )}
    </Card>
  )
}

/* ───────────── Kunlar bo'yicha ustunli grafik (SVG) ───────────── */
function compact(v: number): string {
  if (v >= 1_000_000) return (Math.round(v / 10_000) / 100).toString().replace('.', ',') + ' mln'
  if (v >= 1000) return Math.round(v / 1000) + ' ming'
  return String(v)
}

/** 4 ta bo'lakka bo'linadigan "chiroyli" yuqori chegara: {step, top} */
function niceScale(v: number): { step: number; top: number } {
  if (v <= 0) return { step: 1, top: 4 }
  const raw = v / 4
  const pow = Math.pow(10, Math.floor(Math.log10(raw)))
  const n = raw / pow
  const m = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10
  const step = m * pow
  return { step, top: step * Math.max(1, Math.ceil(v / step - 1e-9)) }
}

function DayChart({ s, range }: { s: SalesReport; range: ReportRange }) {
  const [hover, setHover] = useState<number | null>(null)
  const days = useMemo(() => {
    const map = new Map(s.byDay.map((d) => [d.day, d.total]))
    const out: { key: string; ts: number; total: number }[] = []
    const first = startOfDay(range.from)
    const last = startOfDay(range.to - 1)
    const span = Math.round((last - first) / DAY) + 1
    if (span > 92) return s.byDay.map((d) => ({ key: d.day, ts: fromInput(d.day) ?? 0, total: d.total }))
    for (let t = first; t <= last; t = addDays(t, 1)) {
      const k = toInput(t)
      out.push({ key: k, ts: t, total: map.get(k) ?? 0 })
    }
    return out
  }, [s, range])

  const W = 760
  const H = 260
  const L = 88
  const R = 12
  const T = 22
  const B = 40
  const sc = niceScale(Math.max(0, ...days.map((d) => d.total)))
  const max = sc.top
  const n = Math.max(days.length, 1)
  const slot = (W - L - R) / n
  const bw = Math.min(64, slot * 0.64)
  const ticks: number[] = []
  for (let v = 0; v <= max + 1e-6; v += sc.step) ticks.push(v / max)
  const labelEvery = Math.ceil(n / 14)
  const showVals = n <= 10

  return (
    <Card title="Kunlar bo'yicha tushum" subtitle={days.length + ' kun'} padding="md" className="rep-days">
      <svg viewBox={'0 0 ' + W + ' ' + H} className="rep-svg" role="img" aria-label="Kunlar bo'yicha tushum ustunli grafigi">
        {ticks.map((t) => {
          const y = T + (H - T - B) * (1 - t)
          return (
            <g key={t}>
              <line x1={L} x2={W - R} y1={y} y2={y} className={t === 0 ? 'rep-svg__axis' : 'rep-svg__grid'} />
              <text x={L - 8} y={y + 5} textAnchor="end" className="rep-svg__tick">{compact(max * t)}</text>
            </g>
          )
        })}
        {days.map((d, i) => {
          const h = (H - T - B) * (d.total / max)
          const x = L + slot * i + (slot - bw) / 2
          const y = H - B - h
          const dt = new Date(d.ts)
          const active = hover === i
          return (
            <g key={d.key} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={L + slot * i} y={T} width={slot} height={H - T - B} fill="transparent" />
              {d.total > 0 && (
                <rect x={x} y={y} width={bw} height={Math.max(h, 2)} rx={4} className={cx('rep-svg__bar', active && 'is-active')}>
                  <title>{formatDateShort(d.ts) + ': ' + formatMoney(d.total) + " so'm"}</title>
                </rect>
              )}
              {(showVals || active) && d.total > 0 && (
                <text x={x + bw / 2} y={y - 6} textAnchor="middle" className="rep-svg__val">{compact(d.total)}</text>
              )}
              {i % labelEvery === 0 && (
                <text x={x + bw / 2} y={H - B + 22} textAnchor="middle" className="rep-svg__tick">{p2(dt.getDate()) + '.' + p2(dt.getMonth() + 1)}</text>
              )}
            </g>
          )
        })}
      </svg>
      {hover !== null && days[hover] && (
        <div className="rep-days__hover num">{formatDate(days[hover].ts) + ' — ' + formatMoney(days[hover].total) + " so'm"}</div>
      )}
    </Card>
  )
}

/* ───────────── Gorizontal ustunlar ro'yxati ───────────── */
function BarList({ rows }: { rows: { key: number; label: string; value: number; extra?: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value))
  return (
    <div className="rep-bars">
      {rows.map((r) => (
        <div key={r.key} className="rep-bars__row">
          <div className="rep-bars__head">
            <span className="rep-bars__name ellipsis">{r.label}</span>
            {r.extra && <span className="rep-bars__extra">{r.extra}</span>}
            <Money value={r.value} size="sm" currency={false} />
          </div>
          <div className="rep-bars__track"><div className="rep-bars__fill" style={{ width: Math.max(2, (r.value / max) * 100) + '%' }} /></div>
        </div>
      ))}
    </div>
  )
}
