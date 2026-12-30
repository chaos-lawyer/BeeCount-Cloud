import { useState, type ReactNode, type Ref } from 'react'
import { ChevronDown, ChevronUp, SlidersHorizontal } from 'lucide-react'
import { useT } from '@beecount/ui'

type Block = { id: string; title: string; content: ReactNode }
type Entry = {id: string; hidden: boolean}

export function restoreAnalysis(ids: string[], saved: unknown): Entry[] {
  const remaining = new Set(ids)
  const order: Entry[] = []
  if (Array.isArray(saved)) {
    for (const item of saved) {
      if (item && remaining.delete(item.id)) order.push({id: item.id, hidden: item.hidden === true})
    }
  }
  return [...order, ...Array.from(remaining, id => ({id, hidden: false}))]
}

export function AnalysisArea({ blocks, preference, settingsRef, displaySettings, hidden, renderOverview }: {
  blocks: Block[]
  preference: string
  displaySettings?: ReactNode
  settingsRef?: Ref<HTMLDetailsElement>
  hidden?: boolean
  renderOverview?: (featured?: ReactNode) => ReactNode
}) {
  const t = useT()
  const [order, setOrder] = useState(() => {
    let saved: unknown
    try { saved = JSON.parse(localStorage.getItem(preference) || 'null') } catch { /* Fresh defaults. */ }
    return restoreAnalysis(blocks.map(block => block.id), saved)
  })
  const byId = new Map(blocks.map(block => [block.id, block]))
  const update = (next: Entry[]) => {
    setOrder(next)
    try { localStorage.setItem(preference, JSON.stringify(next)) } catch { /* Session only. */ }
  }
  const move = (index: number, delta: number) => {
    const next = order.slice()
    next.splice(index + delta, 0, ...next.splice(index, 1))
    update(next)
  }
  // Respect the user's analysis order and visibility, including when the
  // category chart has been moved further down the page.
  const visible = order.filter(item => !item.hidden)
  const featured = !hidden && renderOverview && visible[0]?.id === 'categories'
  return <>
    {renderOverview?.(featured ? byId.get('categories')?.content : undefined)}
    {!hidden && <>
      <details ref={settingsRef} className="scroll-mt-2">
        <summary className="flex min-h-11 cursor-pointer items-center gap-3">
          <h2 className="text-sm font-semibold">{t('analytics.ext.title')}</h2>
          <span className="h-px flex-1 bg-border/60" aria-hidden />
          <span className="flex items-center gap-2 text-xs text-muted-foreground">
            <SlidersHorizontal aria-hidden className="size-4" />{t('home.ux.organize')}
          </span>
        </summary>
        {displaySettings}
        <ul className="divide-y rounded-xl border bg-card px-3 text-sm">
          {order.map((entry, i) => {
            const title = byId.get(entry.id)!.title
            return <li className="flex min-h-11 items-center gap-2" key={entry.id}>
              <label className="flex flex-1 cursor-pointer items-center gap-2">
                <input type="checkbox" checked={!entry.hidden}
                  onChange={() => update(order.map(item => item === entry ? {...entry, hidden: !item.hidden} : item))} />
                {title}
              </label>
              <button type="button" className="p-2 disabled:opacity-30" disabled={!i}
                aria-label={t('home.ux.up', {title})} onClick={() => move(i, -1)}><ChevronUp className="size-4" /></button>
              <button type="button" className="p-2 disabled:opacity-30" disabled={i === order.length - 1}
                aria-label={t('home.ux.down', {title})} onClick={() => move(i, 1)}><ChevronDown className="size-4" /></button>
            </li>
          })}
        </ul>
      </details>
      <div className="grid gap-4 lg:grid-cols-2">
        {visible.slice(featured ? 1 : 0).map(({id}) => <div key={id} className="grid min-w-0">
          {byId.get(id)?.content}
        </div>)}
      </div>
    </>}
  </>
}
