/**
 * Qarzdor tafsiloti: jami / to'langan / qoldiq, barcha qarzlari (chek, kim bergan, nima olingan) va to'lovlari
 * (kim qabul qilgan) — `debts.journal` dan. Ism/telefonni tuzatish (`debtors.rename`). "To'lash" — odam bo'yicha.
 */
import { useState } from 'react'
import type { DebtJournalRow, Debtor } from '@shared/types'
import { api } from '@/api'
import {
  Avatar, Badge, Button, Field, Icon, Input, Modal, Money, confirmDialog, formatDateShort, formatDateTime, formatMoney, formatPhone, toast
} from '@/ui'
import { phoneDigits } from '../checkout/methods'
import { MethodBadge } from '../checkout/MethodBadge'
import { ReceiptDialog } from '../history/ReceiptDialog'
import { itemsText } from './model'

export function DebtorDialog({ debtor, debts, canManage, canDelete, onClose, onPay, onChanged, onDeleted }: {
  debtor: Debtor
  /** Shu odamning qarzlari (eng yangisi birinchi) */
  debts: DebtJournalRow[]
  canManage: boolean
  canDelete: boolean
  onDeleted: () => void | Promise<unknown>
  onClose: () => void
  onPay: () => void
  onChanged: () => void | Promise<unknown>
}) {
  const [edit, setEdit] = useState(false)
  const [receiptOf, setReceiptOf] = useState<number | null>(null)
  const pays = debts
    .flatMap((d) => d.payments.map((p) => ({ ...p, debtAt: d.createdAt, receiptNo: d.receiptNo })))
    .sort((a, b) => b.at - a.at)

  const remove = async () => {
    const ok = await confirmDialog({
      title: `"${debtor.name}" ro'yxatdan o'chirilsinmi?`,
      message: debtor.balance > 0 ? 'Qarzi bor: ' + formatMoney(debtor.balance) + " so'm. «O'chirilganlar» dan tiklash mumkin." : "«O'chirilganlar» dan tiklash mumkin.",
      confirmText: "O'chirish",
      cancelText: "Yo'q",
      danger: true
    })
    if (!ok) return
    try {
      await api.debtors.remove(debtor.id)
      toast.success("O'chirildi: " + debtor.name)
      await onDeleted()
    } catch (e) {
      toast.error(e)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      size="xl"
      title={
        <span className="debts-dlg__title">
          <Avatar name={debtor.name} size={40} />
          <span className="ellipsis">{debtor.name}</span>
        </span>
      }
      subtitle={(debtor.phone || 'Telefon yo\'q') + ' · ' + debtor.debtsCount + ' ta qarz'}
      footer={
        <>
          {canManage && (
            <Button variant="ghost" icon="edit" onClick={() => setEdit(true)} data-testid="debtor-edit">
              Ism / telefon
            </Button>
          )}
          {canDelete && (
            <Button variant="ghost" icon="trash" onClick={() => void remove()} data-testid="debtor-remove">
              O'chirish
            </Button>
          )}
          <span className="spacer" />
          <Button variant="secondary" onClick={onClose}>Yopish</Button>
          {canManage && debtor.balance > 0 && (
            <Button variant="success" icon="cash" onClick={onPay} data-testid="debtor-pay">
              To'lash
            </Button>
          )}
        </>
      }
    >
      <div className="debts-sum">
        <div><div className="subtle t-xs">Jami olingan</div><Money value={debtor.total} size="lg" /></div>
        <div><div className="subtle t-xs">To'langan</div><Money value={debtor.paid} size="lg" tone="success" /></div>
        <div><div className="subtle t-xs">Qoldiq</div><Money value={debtor.balance} size="xl" tone={debtor.balance > 0 ? 'danger' : 'success'} /></div>
      </div>

      <div className="debts-dlg is-stack">
        <section className="debts-panel">
          <div className="debts-panel__head">
            <span className="debts-panel__title">Qarzlar</span>
            <Badge tone="neutral" size="sm">{debts.length} ta</Badge>
          </div>
          {debts.length === 0 ? (
            <div className="subtle debts-hist__empty">Qarz yo'q</div>
          ) : (
            <div className="debts-panel__scroll">
              <table className="ui-table debts-mini" data-testid="debtor-debts">
                <thead>
                  <tr><th>Sana</th><th>Chek №</th><th>Kim bergan</th><th>Nima olingan</th><th className="r">Summa</th><th className="r">To'langan</th><th className="r">Qoldiq</th></tr>
                </thead>
                <tbody>
                  {debts.map((d) => {
                    const left = Math.max(0, d.amount - d.paid)
                    return (
                      <tr key={d.id}>
                        <td className="num nowrap">{formatDateTime(d.createdAt)}</td>
                        <td className="num nowrap">
                          {d.receiptNo != null && d.sessionId != null ? (
                            <button type="button" className="debts-link" title="Chekni ko'rish" onClick={() => setReceiptOf(d.sessionId)}>№{d.receiptNo}</button>
                          ) : '—'}
                        </td>
                        <td className="nowrap t-bold">{d.issuedByName || '—'}</td>
                        <td className="debts-mini__items">{d.roomName}{d.items.length ? ' · ' + itemsText(d) : ''}{d.note ? ' · ' + d.note : ''}</td>
                        <td className="r"><Money value={d.amount} size="sm" currency={false} /></td>
                        <td className="r"><Money value={d.paid} size="sm" currency={false} tone={d.paid ? 'success' : 'muted'} /></td>
                        <td className="r">
                          {left > 0 ? <Money value={left} size="sm" currency={false} tone="danger" /> : <Badge tone="success" size="sm" icon="check">Yopilgan</Badge>}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <section className="debts-panel">
          <div className="debts-panel__head">
            <span className="debts-panel__title">To'lovlar</span>
            <Badge tone="neutral" size="sm">{pays.length} ta</Badge>
          </div>
          {pays.length === 0 ? (
            <div className="subtle debts-hist__empty">Hali to'lov qilinmagan</div>
          ) : (
            <div className="debts-panel__scroll">
              <ul className="debts-pays" data-testid="debtor-pays">
                {pays.map((p) => (
                  <li key={p.id} className="debts-pays__row">
                    <div className="debts-pays__main">
                      <span className="num">{formatDateTime(p.at)}</span>
                      <span className="subtle t-xs">
                        {formatDateShort(p.debtAt)} dagi qarzga{p.receiptNo != null ? ' (№' + p.receiptNo + ')' : ''} · qabul qildi: {p.byName || '—'}
                      </span>
                    </div>
                    <MethodBadge method={p.method} />
                    <Money value={p.amount} size="md" tone="success" />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </div>
      <div className="debts-dlg__note subtle">
        <Icon name="info" size={20} />
        <span>To'lov odam bo'yicha qabul qilinadi va eng eski qarzdan boshlab yopiladi.</span>
      </div>

      {receiptOf != null && <ReceiptDialog sessionId={receiptOf} onClose={() => setReceiptOf(null)} />}

      {edit && (
        <RenameDialog
          debtor={debtor}
          onClose={() => setEdit(false)}
          onSaved={async () => {
            setEdit(false)
            await onChanged()
          }}
        />
      )}
    </Modal>
  )
}

function RenameDialog({ debtor, onClose, onSaved }: { debtor: Debtor; onClose: () => void; onSaved: () => void | Promise<void> }) {
  const [name, setName] = useState(debtor.name)
  const [phone, setPhone] = useState(phoneDigits(debtor.phone))
  const [busy, setBusy] = useState(false)
  const nameOk = !!name.trim()
  const phoneOk = phone.length === 9

  const save = async () => {
    if (!nameOk) return toast.warning('Ismni kiriting')
    if (!phoneOk) return toast.warning("Telefon raqamini to'liq kiriting (9 ta raqam)")
    setBusy(true)
    try {
      await api.debtors.rename(debtor.id, name.trim(), '+998 ' + formatPhone(phone))
      toast.success('Saqlandi')
      await onSaved()
    } catch (e) {
      toast.error(e)
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title="Qarzdor ma'lumotlari"
      dismissible={!busy}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>Bekor</Button>
          <Button variant="primary" icon="check" loading={busy} disabled={!nameOk || !phoneOk} onClick={() => void save()} data-testid="debtor-rename-save">
            Saqlash
          </Button>
        </>
      }
    >
      <div className="debts-form">
        <Field label="Ism" required>
          <Input size="lg" icon="user" data-autofocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void save()} />
        </Field>
        <Field label="Telefon (+998)" required error={!phoneOk && phone ? '9 ta raqam: 90 123 45 67' : undefined}>
          <Input
            size="lg"
            icon="phone"
            inputMode="tel"
            value={phone.length === 9 ? formatPhone(phone) : phone}
            placeholder="90 123 45 67"
            onChange={(e) => setPhone(phoneDigits(e.target.value))}
            onKeyDown={(e) => e.key === 'Enter' && void save()}
          />
        </Field>
      </div>
    </Modal>
  )
}
