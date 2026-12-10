/**
 * «+ Qarz»: savdosiz qarz yozish (`debts.add`). Odam ro'yxatdan tanlanadi yoki yangi ism va telefon yoziladi.
 * Kassa va savdo hisobiga ta'sir qilmaydi — faqat odamning qarziga qo'shiladi.
 */
import { useState } from 'react'
import type { Debtor } from '@shared/types'
import { api } from '@/api'
import { Button, Field, Input, Modal, Money, Select, formatMoney, formatPhone, toast } from '@/ui'
import { DebtorPicker } from '../checkout/DebtorPicker'

export function AddDebtDialog({ debtors, onClose, onAdded }: { debtors: Debtor[]; onClose: () => void; onAdded: () => void | Promise<unknown> }) {
  const [selected, setSelected] = useState<Debtor | null>(null)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [showErrors, setShowErrors] = useState(false)
  const [busy, setBusy] = useState(false)
  const sum = Number(amount || 0)
  const who = selected != null || (!!name.trim() && phone.length === 9)

  const save = async () => {
    if (busy) return
    if (!who || sum <= 0) {
      setShowErrors(true)
      return toast.warning(who ? 'Summani kiriting' : "Qarzdorni tanlang yoki ism va telefonini yozing")
    }
    setBusy(true)
    try {
      const debtor = selected
        ? { debtorId: selected.id, name: selected.name, phone: selected.phone }
        : { debtorId: null, name: name.trim(), phone: '+998 ' + formatPhone(phone) }
      await api.debts.add(debtor, sum, note)
      toast.success("Qarz yozildi", { description: debtor.name + ': ' + formatMoney(sum) + " so'm" })
      await onAdded()
      onClose()
    } catch (e) {
      toast.error(e)
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      size="md"
      title="Qarz qo'shish"
      dismissible={!busy && !amount && !name}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>Bekor</Button>
          <div className="spacer" />
          <Button variant="primary" icon="check" loading={busy} onClick={() => void save()} data-testid="debt-add-save">
            {sum > 0 ? formatMoney(sum) + " so'm qarz yozish" : 'Qarz yozish'}
          </Button>
        </>
      }
    >
      <div className="debts-form">
        {!selected && debtors.length > 0 && (
          <Field label="Ro'yxatdan tanlash">
            <Select size="lg" value="" onChange={(e) => setSelected(debtors.find((d) => d.id === Number(e.target.value)) ?? null)} data-testid="debt-add-list">
              <option value="">— yoki pastda yangi ism yozing —</option>
              {[...debtors].sort((a, b) => a.name.localeCompare(b.name)).map((d) => (
                <option key={d.id} value={d.id}>{d.name} · {d.phone || "telefon yo'q"}</option>
              ))}
            </Select>
          </Field>
        )}
        <DebtorPicker
          name={name} phone={phone} selected={selected} showErrors={showErrors}
          onName={setName} onPhone={setPhone} onSelect={setSelected}
        />
        <Field label="Summa (so'm)" required error={showErrors && sum <= 0 ? 'Summani kiriting' : undefined}>
          <Input size="lg" inputMode="numeric" value={amount} placeholder="0" maxLength={12} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} data-testid="debt-add-amount" />
        </Field>
        {sum > 0 && <Money value={sum} size="xl" tone="danger" />}
        <Field label="Izoh (nima uchun)">
          <Input size="lg" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="Masalan: qarzga naqd berildi" data-testid="debt-add-note" />
        </Field>
      </div>
    </Modal>
  )
}
