/// <reference types="vite/client" />
/**
 * Ekranlar registri. Har bir ekran: `src/renderer/screens/<id>/index.tsx` → `export default function XScreen() {...}`
 * (props yo'q). Fayl hali yo'q bo'lsa — vaqtinchalik "tayyorlanmoqda" placeholder ko'rsatiladi.
 * Ekranlar `import.meta.glob(..., { eager: true })` bilan avtomatik topiladi — bu faylni tahrirlash shart emas.
 */
import type { ComponentType } from 'react'
import type { Permission } from '@shared/types'
import type { IconName } from '../ui/Icon'
import { EmptyState } from '../ui/EmptyState'

// ─── REGISTRY (bir qator) ───
export const SCREEN_IDS = ['rooms', 'sale', 'bar', 'debts', 'reports', 'expenses', 'history', 'waiters', 'kitchen', 'staff', 'settings'] as const

export type ScreenId = (typeof SCREEN_IDS)[number]

export interface ScreenDef {
  id: ScreenId
  label: string
  icon: IconName
  /** Ko'rinishi uchun kerakli ruxsat (yo'q = har bir kirgan xodim) */
  permission?: Permission
  Component: ComponentType
}

const META: Record<ScreenId, { label: string; icon: IconName; permission?: Permission }> = {
  rooms: { label: 'Xonalar', icon: 'rooms' },
  sale: { label: 'Bar savdo', icon: 'receipt', permission: 'bar.sale' },
  bar: { label: 'Bar', icon: 'bar', permission: 'stock.manage' },
  debts: { label: 'Qarzlar', icon: 'debts', permission: 'debt.view' },
  reports: { label: 'Hisobot', icon: 'reports', permission: 'reports.view' },
  expenses: { label: 'Xarajatlar', icon: 'wallet', permission: 'expense.view' },
  history: { label: 'Tarix', icon: 'clock', permission: 'history.view' },
  waiters: { label: 'Ofitsiantlar', icon: 'cash', permission: 'waiters.view' },
  kitchen: { label: 'Oshxona', icon: 'flame', permission: 'kitchen.view' },
  staff: { label: 'Xodimlar', icon: 'staff', permission: 'staff.manage' },
  settings: { label: 'Sozlamalar', icon: 'settings', permission: 'settings.manage' }
}

const modules = import.meta.glob<{ default?: ComponentType }>('../screens/*/index.tsx', { eager: true })

function placeholder(label: string, icon: IconName): ComponentType {
  const P = () => (
    <EmptyState
      size="lg"
      icon={icon}
      title={label + ' — tayyorlanmoqda'}
      description="Bu bo'lim tez orada qo'shiladi."
    />
  )
  P.displayName = 'Placeholder(' + label + ')'
  return P
}

export const SCREENS: ScreenDef[] = SCREEN_IDS.map((id) => {
  const m = META[id]
  const mod = modules['../screens/' + id + '/index.tsx']
  return { id, ...m, Component: (mod && mod.default) || placeholder(m.label, m.icon) }
})

export function screenAllowed(def: ScreenDef, can: (p: Permission) => boolean): boolean {
  // Sozlamalar: to'liq (settings.manage) yoki faqat bekor qilish paroli (voidpass.manage)
  if (def.id === 'settings') return can('settings.manage') || can('voidpass.manage')
  return !def.permission || can(def.permission)
}
