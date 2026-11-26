import { useMemo } from 'react'
import clsx from 'clsx'
import { tagCounts, type TagSnapshot, type TagSelection } from './use-tags.ts'
import css from './TagsBar.module.css'

export interface TagsBarProps {
  snapshot: TagSnapshot
  selection: TagSelection
  visibleSessionIds: readonly string[]
  onSelect: (next: TagSelection) => void
}

/**
 * 标签页签条：全部 / 未打标 / 每个标签。点一下只显示该标签的会话。
 * 侧栏自己画的，不再依赖外层包裹或 DOM 注入。
 */
export function TagsBar({ snapshot, selection, visibleSessionIds, onSelect }: TagsBarProps) {
  const counts = useMemo(() => tagCounts(snapshot, visibleSessionIds), [snapshot, visibleSessionIds])
  if (snapshot.tags.length === 0) return null
  const entries = [
    { key: 'all', name: '全部', color: 'var(--dsw-alias-label-primary, currentColor)', icon: '' },
    { key: 'untagged', name: '未打标', color: 'var(--dsw-alias-label-tertiary, #888)', icon: '' },
    ...snapshot.tags.map(tag => ({ key: tag.id, name: tag.name, color: tag.color, icon: tag.icon ?? '' })),
  ]
  return (
    <div className={css.bar} role="tablist" aria-label="标签">
      {entries.map(entry => {
        const countKey = entry.key === 'all' ? '__all' : entry.key === 'untagged' ? '__untagged' : entry.key
        const on = selection === entry.key
        return (
          <button
            key={entry.key}
            type="button"
            role="tab"
            aria-selected={on}
            title={entry.name}
            className={clsx(css.chip, on && css.chipOn)}
            style={{ '--tag': entry.color } as React.CSSProperties}
            onClick={() => { onSelect(on ? 'all' : entry.key) }}
          >
            {entry.icon
              ? <span className={css.icon} style={{ color: entry.color }}>{entry.icon}</span>
              : <span className={css.dot} />}
            <span>{entry.name}</span>
            <span className={css.count}>{counts.get(countKey) ?? 0}</span>
          </button>
        )
      })}
    </div>
  )
}
