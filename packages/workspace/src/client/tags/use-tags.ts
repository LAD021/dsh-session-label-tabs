import { useEffect, useMemo, useState } from 'react'

/** 标签记录，与服务端 /youxia-session-labels/api 的返回一致。 */
export interface Tag {
  id: string
  name: string
  color: string
  icon?: string
}

export interface TagSnapshot {
  tags: Tag[]
  assignments: Record<string, string[]>
  /**
   * 宿主给的空壳名单：绑定在工作区上、有日志、但**一次都没发过言**（没有标题、
   * sessionListMetadata.blank = true）的会话。侧栏据此把它们从列表里剔除。
   * 服务端读不到时缺省为空数组，等于不隐藏。
   */
  sessions?: { empty?: string[] }
  /**
   * 「压制」：会话 → 解锁时间（毫秒时间戳）。只由 AI 通过 API 写，界面没有入口。
   * 被压制的会话排在普通会话之后、「等待中」之前，并按解锁时间升序。
   */
  snoozes?: Record<string, number>
  /** 会话 → 目标状态（active / paused / blocked / complete…）。active 沉到分组末尾。 */
  goals?: Record<string, string>
  /** 会话 → 解除压制的时刻（毫秒）。到用户真正回话之前，行上挂个小图标。 */
  released?: Record<string, number>
}

export type TagSelection = 'all' | 'untagged' | string

export const TAGS_ENDPOINT = '/youxia-session-labels/api'
const ENDPOINT = TAGS_ENDPOINT
const SELECTION_KEY = 'youxia-session-labels:selected'
const EMPTY: TagSnapshot = { tags: [], assignments: {}, sessions: { empty: [] }, snoozes: {}, goals: {}, released: {} }

/** 最近一次成功读取的快照：换组件实例时先画上一次的，避免闪烁。 */
let cached: TagSnapshot = EMPTY

/** 读当前选中的标签（'all' / 'untagged' / 标签 id）。 */
export function readSelection(): TagSelection {
  try {
    const value = window.localStorage.getItem(SELECTION_KEY)
    return value && value.length > 0 ? value : 'all'
  } catch {
    return 'all'
  }
}

/** 记住当前选中的标签。 */
export function writeSelection(value: TagSelection): void {
  try {
    window.localStorage.setItem(SELECTION_KEY, value)
  } catch {
    /* 私密窗口：只影响下次启动的默认值 */
  }
}

/** 某个会话是否满足当前标签选择。 */
export function tagAllows(snapshot: TagSnapshot, selection: TagSelection, sessionId: string): boolean {
  if (selection === 'all') return true
  const ids = snapshot.assignments[sessionId] ?? []
  if (selection === 'untagged') return ids.length === 0
  return ids.includes(selection)
}

/** 每个标签下未归档可见会话的数量（角标）。 */
export function tagCounts(snapshot: TagSnapshot, visible: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>()
  let tagged = 0
  for (const id of visible) {
    const ids = snapshot.assignments[id]
    if (!ids || ids.length === 0) continue
    tagged += 1
    for (const tagId of ids) counts.set(tagId, (counts.get(tagId) ?? 0) + 1)
  }
  counts.set('__tagged', tagged)
  counts.set('__all', visible.length)
  counts.set('__untagged', Math.max(0, visible.length - tagged))
  return counts
}

/**
 * 读标签服务。侧栏是主界面的一部分：服务不可用时**静默降级**成「没有标签」，
 * 绝不让整个列表因为标签挂了而消失。
 */
export function useTags(): TagSnapshot {
  const [snapshot, setSnapshot] = useState<TagSnapshot>(cached)
  useEffect(() => {
    let alive = true
    const load = async (): Promise<void> => {
      try {
        const response = await fetch(ENDPOINT, { credentials: 'same-origin', cache: 'no-store' })
        if (!response.ok) return
        const value = (await response.json()) as Partial<TagSnapshot>
        if (!alive || !Array.isArray(value.tags)) return
        cached = {
          tags: value.tags,
          assignments: value.assignments ?? {},
          sessions: { empty: value.sessions?.empty ?? [] },
          snoozes: value.snoozes ?? {},
          goals: value.goals ?? {},
          released: value.released ?? {},
        }
        setSnapshot(cached)
      } catch {
        /* 服务没起来时保持上一次的快照 */
      }
    }
    void load()
    const timer = window.setInterval(() => { void load() }, 5000)
    const wake = (): void => { void load() }
    window.addEventListener('focus', wake)
    return () => {
      alive = false
      window.clearInterval(timer)
      window.removeEventListener('focus', wake)
    }
  }, [])
  return snapshot
}

/** 选中项在标签被删掉后失效：退回「全部」。 */
export function useSelection(snapshot: TagSnapshot): [TagSelection, (next: TagSelection) => void] {
  const [selection, setSelection] = useState<TagSelection>(readSelection)
  const valid = useMemo(() => {
    if (selection === 'all' || selection === 'untagged') return selection
    return snapshot.tags.some(tag => tag.id === selection) ? selection : 'all'
  }, [selection, snapshot.tags])
  const choose = (next: TagSelection): void => {
    setSelection(next)
    writeSelection(next)
  }
  return [valid, choose]
}
