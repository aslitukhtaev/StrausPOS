/**
 * To'lov usullari — yorliq va ikonkalar (to'lov oynasi, qarzlar, hisobot ekranlarida bir xil).
 * Naqd · Click (o'tkazma) · Terminal (POS) · Qarz.
 */
import type { DebtPayMethod, PayMethod } from '@shared/types'
import type { IconName } from '@/ui'

export const PAY_METHODS: PayMethod[] = ['cash', 'card', 'terminal', 'debt']
export const DEBT_PAY_METHODS: DebtPayMethod[] = ['cash', 'card', 'terminal']

export const METHOD_LABEL: Record<PayMethod, string> = { cash: 'Naqd', card: 'Click', terminal: 'Terminal', debt: 'Qarz' }
export const METHOD_ICON: Record<PayMethod, IconName> = { cash: 'cash', card: 'card', terminal: 'receipt', debt: 'wallet' }

/** Kalit ('card') yoki yorliq ('Click') bo'yicha usulni topadi; noma'lum bo'lsa null */
export function payMethodKey(v: string): PayMethod | null {
  const x = v.trim().toLowerCase()
  for (const m of PAY_METHODS) if (m === x || METHOD_LABEL[m].toLowerCase() === x) return m
  return null
}

/** Segmented uchun (qarzni to'lash usullari) */
export const DEBT_PAY_OPTIONS = DEBT_PAY_METHODS.map((m) => ({ value: m, label: METHOD_LABEL[m], icon: METHOD_ICON[m], pay: m }))

/**
 * Rang: yagona manba — tokens.css `--pay-cash|card|terminal|debt(-soft|-line|-fill)`; ui.css `[data-pay]` ularni --m-fg/--m-bg/--m-line/--m-fill ga bog'laydi.
 * Naqd = yashil · Click = ko'k · Terminal = binafsha · Qarz = qizil. Element: `data-pay={method}` yoki <MethodBadge />.
 * Diagramma/SVG uchun to'g'ridan-to'g'ri CSS o'zgaruvchisi (PAY_FILL), matn uchun PAY_COLOR.
 */
export const PAY_COLOR: Record<PayMethod, string> = { cash: 'var(--pay-cash)', card: 'var(--pay-card)', terminal: 'var(--pay-terminal)', debt: 'var(--pay-debt)' }
export const PAY_FILL: Record<PayMethod, string> = { cash: 'var(--pay-cash-fill)', card: 'var(--pay-card-fill)', terminal: 'var(--pay-terminal-fill)', debt: 'var(--pay-debt-fill)' }

/** Telefon: faqat raqamlar, mahalliy 9 ta (998 prefiksi olib tashlanadi) */
export function phoneDigits(raw: string): string {
  let d = raw.replace(/\D/g, '')
  if (d.length > 9 && d.indexOf('998') === 0) d = d.slice(3)
  return d.slice(0, 9)
}
