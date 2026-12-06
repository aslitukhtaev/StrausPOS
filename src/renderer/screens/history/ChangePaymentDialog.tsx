/**
 * Yopilgan savdoning to'lov turi va summalarini o'zgartirish (sessions.changePayments, ruxsat: payment.edit).
 * Faqat naqd / Click / terminal; savdodagi qarz qismi va jami summa o'zgarmaydi. Har bir o'zgarish Tarixda yozib boriladi.
 */
import { useMemo, useState } from 'react'
import type { PayMethod, SessionDetail } from '@shared/types'
import { api } from '@/api'
import { Button, Field, Input, Modal, Money, formatMoney, toast } from '@/ui'
import { METHOD_LABEL } from './common'

const METHODS: PayMethod[] = ['cash', 'card', 'terminal']
const digits = (s: string) => Number(s.replace(/\D/g, '')) || 0

export function ChangePaymentDialog({ detail, onClose, onDone }: { detail: SessionDetail; onClose: () => void; onDone: (d: SessionDetail) => void }) {
  const pays = detail.view.payments
  const paid = useMemo(() => pays.filter((p) => p.method !== 'debt').reduce((a, p) => a + p.amount, 0), [pays])
  const debt = useMemo(() => pays.filter((p) => p.method === 'debt').reduce((a, p) => a + p.amount, 0), [pays])
  const was = useMemo(
    () => Object.fromEntries(METHODS.map((m) => [m, pays.filter((p) => p.method === m).reduce((a, p) => a + p.amount, 0)])) as Record<PayMethod, number>,
    [pays]
  )
  const [vals, setVals] = useState<Record<string, string>>(() => Object.fromEntries(METHODS.map((m) => [m, was[m] > 0 ? String(was[m]) : ''])))
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  const sum = METHODS.reduce((a, m) => a + digits(vals[m] ?? ''), 0)
  const left = paid - sum
  const changed = METHODS.some((m) => digits(vals[m] ?? '') !== was[m])
  const ok = left === 0 && changed

  const setAll = (m: PayMethod) => setVals(Object.fromEntries(METHODS.map((x) => [x, x === m ? String(paid) : ''])))
  const fill = (m: PayMethod) => {
    // Qolgan summani shu usulga qo'yish
    const others = METHODS.filter((x) => x !== m).reduce((a, x) => a + digits(vals[x] ?? ''), 0)
    setVals({ ...vals, [m]: String(Math.max(0, paid - others)) })
  }

  const submit = async () => {
    if (busy || !ok) return
    setBusy(true)
    try {
      const d = await api.sessions.changePayments(
        detail.view.session.id,
        METHODS.filter((m) => digits(vals[m] ?? '') > 0).map((m) => ({ method: m, amount: digits(vals[m] ?? '') })),
        note
      )
      toast.success("To'lov o'zgartirildi", { description: detail.receiptNo != null ? 'Chek №' + detail.receiptNo : undefined })
      onDone(d)
    } catch (e) {
      toast.error(e)
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={busy ? () => undefined : onClose}
      title="To'lov turini o'zgartirish"
      subtitle={`${detail.receiptNo != null ? '№' + detail.receiptNo + ' · ' : ''}jami ${formatMoney(detail.view.total)} so'm`}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>Bekor</Button>
          <div className="spacer" />
          <Button variant="primary" icon="check" loading={busy} disabled={!ok} onClick={() => void submit()} data-testid="paychange-save">Saqlash</Button>
        </>
      }
    >
      <div className="hist-paychange" data-testid="paychange">
        <p className="subtle">
          Savdo qaysi smenada yopilgan bo'lsa, o'sha smena hisobi qayta hisoblanadi. Har bir o'zgarish kim va qachon qilgani bilan yozib boriladi.
        </p>
        {METHODS.map((m) => (
          <div key={m} className="hist-paychange__row" data-method={m} data-pay={m}>
            <span className="hist-paychange__name">{METHOD_LABEL[m]}</span>
            <Input
              size="lg" inputMode="numeric" value={vals[m] ?? ''} placeholder="0" data-testid={'paychange-' + m}
              onChange={(e) => setVals({ ...vals, [m]: e.target.value.replace(/\D/g, '') })}
            />
            <Button size="lg" variant="ghost" onClick={() => setAll(m)} title="Hamma summani shu usulga o'tkazish" data-testid={'paychange-all-' + m}>Hammasi</Button>
            <Button size="lg" variant="ghost" onClick={() => fill(m)} title="Qolgan summani shu usulga qo'yish" disabled={left <= 0}>Qolgani</Button>
          </div>
        ))}
        {debt > 0 && (
          <div className="hist-paychange__row">
            <span className="hist-paychange__name hist-debt">Qarz (o'zgarmaydi)</span>
            <Money value={debt} tone="danger" />
          </div>
        )}
        <div className="hist-paychange__sum" data-testid="paychange-left">
          <span>To'lov summasi</span>
          <b className="num">{formatMoney(sum)} / {formatMoney(paid)}</b>
          {left !== 0 && <span className={left > 0 ? 'subtle' : 'hist-debt'}>{left > 0 ? 'Yetmayapti: ' + formatMoney(left) : 'Ortiqcha: ' + formatMoney(-left)}</span>}
        </div>
        <Field label="Sabab (ixtiyoriy)">
          <Input size="lg" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="Masalan: Click o'rniga naqd olingan" data-testid="paychange-note" />
        </Field>
      </div>
    </Modal>
  )
}
