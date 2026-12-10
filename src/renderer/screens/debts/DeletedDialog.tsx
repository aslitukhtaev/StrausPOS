/** O'chirilgan qarzdorlar: tiklash yoki butunlay o'chirish (ruxsat: debt.delete). */
import { useCallback, useEffect, useState } from 'react'
import type { Debtor } from '@shared/types'
import { api } from '@/api'
import { Button, Modal, Money, Spinner, confirmDialog, formatDateTime, toast } from '@/ui'

export function DeletedDialog({ onClose, onChanged }: { onClose: () => void; onChanged: () => void | Promise<unknown> }) {
  const [list, setList] = useState<Debtor[] | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      setList(await api.debtors.deleted())
    } catch (e) {
      toast.error(e)
      setList([])
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true)
    try {
      await fn()
      toast.success(done)
      await load()
      await onChanged()
    } catch (e) {
      toast.error(e)
    } finally {
      setBusy(false)
    }
  }

  const purge = async (people: Debtor[]) => {
    const ok = await confirmDialog({
      title: people.length === 1 ? `"${people[0].name}" butunlay o'chirilsinmi?` : `${people.length} ta qarzdor butunlay o'chirilsinmi?`,
      message: "Keyin tiklab bo'lmaydi. To'lanmagan qarzi ham o'chadi. Avval qabul qilingan to'lovlar hisobotlarda qoladi.",
      confirmText: "Butunlay o'chirish",
      cancelText: "Yo'q",
      danger: true
    })
    if (ok) await run(() => api.debtors.purge(people.map((d) => d.id)), "Butunlay o'chirildi")
  }

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="O'chirilgan qarzdorlar"
      footer={
        <>
          {list != null && list.length > 0 && (
            <Button variant="danger" icon="trash" disabled={busy} onClick={() => void purge(list)} data-testid="debtor-purge-all">
              Hammasini butunlay o'chirish
            </Button>
          )}
          <div className="spacer" />
          <Button variant="secondary" onClick={onClose}>Yopish</Button>
        </>
      }
    >
      {list == null ? (
        <div className="debts__loading"><Spinner size={40} /></div>
      ) : list.length === 0 ? (
        <div className="subtle">O'chirilgan qarzdor yo'q</div>
      ) : (
        <ul className="debts-pays" data-testid="debtor-deleted">
          {list.map((d) => (
            <li key={d.id} className="debts-pays__row">
              <div className="debts-pays__main">
                <span className="t-bold">{d.name} <span className="num subtle">{d.phone}</span></span>
                <span className="subtle t-xs">
                  O'chirdi: {d.deletedBy || '—'}{d.deletedAt ? ' · ' + formatDateTime(d.deletedAt) : ''}
                </span>
              </div>
              <Money value={d.balance} size="md" tone={d.balance > 0 ? 'danger' : 'muted'} />
              <Button variant="success" icon="undo" disabled={busy} onClick={() => void run(() => api.debtors.restore(d.id), 'Tiklandi: ' + d.name)} data-testid="debtor-restore">
                Tiklash
              </Button>
              <Button variant="ghost" icon="trash" disabled={busy} onClick={() => void purge([d])} data-testid="debtor-purge">
                Butunlay
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}
