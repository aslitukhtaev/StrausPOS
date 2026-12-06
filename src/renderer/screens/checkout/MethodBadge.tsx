/**
 * MethodBadge — to'lov usuli yorlig'i (rang + ikonka + matn). Ranglar tokens.css `--pay-*` dan (ui.css `[data-pay]`).
 *   <MethodBadge method="card" />              // Click (ko'k)
 *   <MethodBadge method={p.method} size="sm" />
 * Noma'lum usul (eski/tashqi qiymat) — neytral yorliq.
 */
import { Badge, type BadgeProps } from '@/ui'
import { METHOD_ICON, METHOD_LABEL, payMethodKey } from './methods'

export function MethodBadge({ method, size = 'md', icon = true, className, children }: { method: string; icon?: boolean } & Pick<BadgeProps, 'size' | 'className' | 'children'>) {
  const m = payMethodKey(method) // kalit ('card') yoki yorliq ('Click') qabul qilinadi
  return (
    <Badge pay={m ?? undefined} size={size} className={className} icon={m && icon ? METHOD_ICON[m] : undefined}>
      {children ?? (m ? METHOD_LABEL[m] : method)}
    </Badge>
  )
}
