import { useEffect, useState } from 'react'
import { api } from '@/api'
import { Button, Field, Input, Segmented, Switch, toast } from '@/ui'
import { useStaff } from '@/store/auth'
import { ROLE_LABELS } from '@shared/permissions'
import { Note, SaveBar, SectionHead, useReportDirty, type SectionProps } from './common'

const AUTO_LOCK = [0, 1, 2, 5, 10, 30]

export function SecuritySection({ settings, save, onDirty }: SectionProps) {
  const staff = useStaff()
  const [lockEnabled, setLockEnabled] = useState(settings.lockEnabled)
  const [autoLock, setAutoLock] = useState(settings.autoLockMinutes)
  const [saving, setSaving] = useState(false)

  const [pin1, setPin1] = useState('')
  const [pin2, setPin2] = useState('')
  const [pinSaving, setPinSaving] = useState(false)

  const [vpDirty, setVpDirty] = useState(false)

  useEffect(() => {
    setLockEnabled(settings.lockEnabled)
    setAutoLock(settings.autoLockMinutes)
  }, [settings.lockEnabled, settings.autoLockMinutes])

  const dirty = lockEnabled !== settings.lockEnabled || autoLock !== settings.autoLockMinutes
  const pinDirty = pin1.length > 0 || pin2.length > 0
  useReportDirty(dirty || pinDirty || vpDirty, onDirty)

  const onSave = async () => {
    setSaving(true)
    await save({ ...settings, lockEnabled, autoLockMinutes: autoLock }, 'Xavfsizlik sozlamalari saqlandi')
    setSaving(false)
  }

  const digits = (v: string) => v.replace(/\D/g, '').slice(0, 6)
  const pin1Err = pin1 && pin1.length < 4 ? "PIN 4–6 ta raqamdan iborat bo'lsin" : null
  const pin2Err = pin2 && pin1 !== pin2 && pin2.length >= pin1.length ? 'PINlar bir xil emas' : null
  const pinOk = pin1.length >= 4 && pin1 === pin2

  const changePin = async () => {
    if (!staff || !pinOk) return
    setPinSaving(true)
    try {
      await api.staff.changePin(staff.id, pin1)
      toast.success('PIN o\'zgartirildi', { description: 'Keyingi kirishda yangi PIN bilan kiring' })
      setPin1('')
      setPin2('')
    } catch (e) {
      toast.error(e)
    } finally {
      setPinSaving(false)
    }
  }

  return (
    <div className="set-section">
      <SectionHead icon="shield" title="Xavfsizlik" description="Qulf ekrani va kirish PIN kodi" />
      <div className="set-section__body">
        <div className="set-group">
          <div className="set-group__title">Qulf ekrani</div>
          <Switch
            checked={lockEnabled}
            onChange={setLockEnabled}
            label="Qulf ekrani yoqilgan"
            description="Xodim PIN bilan kiradi; yuqoridagi qulf tugmasi bilan ekranni yopish mumkin"
            data-testid="sec-lock"
          />
          <Field as="div"
            label="Avtomatik qulflash"
            hint={
              !lockEnabled
                ? 'Avval qulf ekranini yoqing'
                : autoLock === 0
                  ? "Ekran o'zi qulflanmaydi"
                  : `${autoLock} daqiqa hech narsa bosilmasa ekran o'zi qulflanadi`
            }
          >
            <Segmented
              block
              size="lg"
              value={autoLock}
              onChange={setAutoLock}
              options={AUTO_LOCK.map((m) => ({ value: m, label: m === 0 ? 'Hech qachon' : `${m} daq`, disabled: !lockEnabled }))}
            />
          </Field>
        </div>

        <div className="set-group">
          <div className="set-group__title">
            PIN kodni o'zgartirish
            {staff && <span className="set-group__sub"> · {staff.name} ({ROLE_LABELS[staff.role]})</span>}
          </div>
          <form
            className="set-form__row"
            onSubmit={(e) => {
              e.preventDefault()
              void changePin()
            }}
          >
            <Field label="Yangi PIN" error={pin1Err} hint="4–6 ta raqam">
              <Input
                size="lg"
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                icon="key"
                value={pin1}
                onChange={(e) => setPin1(digits(e.target.value))}
                invalid={!!pin1Err}
                data-testid="pin1"
              />
            </Field>
            <Field label="Yangi PIN (qayta)" error={pin2Err} hint={pinOk ? 'PINlar mos ✓' : 'Xato bo\'lmasligi uchun qayta kiriting'}>
              <Input
                size="lg"
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                icon="key"
                value={pin2}
                onChange={(e) => setPin2(digits(e.target.value))}
                invalid={!!pin2Err}
                data-testid="pin2"
              />
            </Field>
            <button type="submit" hidden />
          </form>
          <div className="row">
            <Button icon="key" variant="success" onClick={() => void changePin()} disabled={!pinOk} loading={pinSaving} data-testid="pin-save">
              PINni o'zgartirish
            </Button>
            {pinDirty && (
              <Button variant="ghost" onClick={() => { setPin1(''); setPin2('') }}>Tozalash</Button>
            )}
          </div>
          <Note tone="warning" icon="alert">
            Yangi PINni unutmang va hech kimga aytmang. Ega PINi barcha sozlamalar va hisobotlarga kirish kaliti.
          </Note>
        </div>

        <VoidPasswordGroup onDirty={setVpDirty} />
      </div>
      <SaveBar dirty={dirty} saving={saving} onSave={() => void onSave()} onReset={() => { setLockEnabled(settings.lockEnabled); setAutoLock(settings.autoLockMinutes) }} />
    </div>
  )
}

/** Hisobni bekor qilish paroli (tarixda hisobni bekor qilish va probniy chekdan keyin qaytarish). Ruxsat: voidpass.manage */
export function VoidPasswordGroup({ onDirty }: { onDirty?: (d: boolean) => void }) {
  const [vpCur, setVpCur] = useState('')
  const [vpNew, setVpNew] = useState('')
  const [vpSaving, setVpSaving] = useState(false)
  const dirty = vpCur.length > 0 || vpNew.length > 0
  useEffect(() => onDirty?.(dirty), [dirty, onDirty])

  const changeVoidPassword = async () => {
    if (!vpCur || !vpNew) return
    setVpSaving(true)
    try {
      await api.sessions.setVoidPassword(vpCur, vpNew)
      toast.success("Bekor qilish paroli o'zgartirildi")
      setVpCur('')
      setVpNew('')
    } catch (e) {
      toast.error(e)
    } finally {
      setVpSaving(false)
    }
  }

  return (
    <div className="set-group">
      <div className="set-group__title">Hisobni bekor qilish paroli</div>
      <div className="set-form__row">
        <Field label="Hozirgi parol" hint="Boshlang'ich parol: 2">
          <Input size="lg" type="password" autoComplete="off" icon="key" value={vpCur} onChange={(e) => setVpCur(e.target.value)} data-testid="vp-cur" />
        </Field>
        <Field label="Yangi parol" hint="1–32 belgi">
          <Input size="lg" type="password" autoComplete="new-password" icon="key" maxLength={32} value={vpNew} onChange={(e) => setVpNew(e.target.value)} data-testid="vp-new" />
        </Field>
      </div>
      <div className="row">
        <Button icon="key" variant="success" onClick={() => void changeVoidPassword()} disabled={!vpCur || !vpNew} loading={vpSaving} data-testid="vp-save">
          Parolni o'zgartirish
        </Button>
      </div>
      <Note tone="info" icon="info">Tarixda yopilgan hisobni bekor qilishda va probniy chekdan keyin mahsulotni qaytarishda shu parol so'raladi.</Note>
    </div>
  )
}

/** Sozlamalarga kirish huquqi yo'q (faqat 'voidpass.manage' bor) xodim uchun: faqat parol qismi */
export function VoidPasswordOnly({ onDirty }: { onDirty: (d: boolean) => void }) {
  return (
    <div className="set-section">
      <SectionHead icon="shield" title="Bekor qilish paroli" description="Hisobni bekor qilish va probniy chekdan keyin qaytarish paroli" />
      <div className="set-section__body">
        <VoidPasswordGroup onDirty={onDirty} />
      </div>
    </div>
  )
}
