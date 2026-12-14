/**
 * 雪藏的时间解析。默认以**每天凌晨 4 点**为一天的分界线：
 * 四点之前还算「昨天」，所以「明天」指下一个 04:00 之后的那个业务日。
 * 不给时间就直接压到下一个 04:00——这是默认值，也是提示词里写的那条。
 */
export const DAY_CUTOFF_HOUR = 4;

/** 永久雪藏的标记时刻（2145 年才到，等同永不自动解除），与 store 的 FOREVER 一致。 */
export const FOREVER = 4102444800000;

/** 当前业务日的起点（最近一个 04:00）。 */
export function businessStart(now = Date.now()) {
  const d = new Date(now);
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), DAY_CUTOFF_HOUR, 0, 0, 0);
  if (d.getTime() < start.getTime()) start.setDate(start.getDate() - 1);
  return start;
}

/** 下一个 04:00。也是「明天」的等价含义。 */
export function nextCutoff(now = Date.now()) {
  const start = businessStart(now);
  start.setDate(start.getDate() + 1);
  return start.getTime();
}

const DAY_WORDS = { '今天': 1, '明天': 1, '明日': 1, '后天': 2, '後天': 2 };

export function parseWhen(text, now = Date.now()) {
  const raw = String(text ?? '').trim();
  // 空 = 默认：永久雪藏（用户 2026-12-14：「我没有说时间的雪藏都是永久雪藏」）。
  // 以前这里是 nextCutoff()，结果 AI 不给时间时只压一天就自己弹回来，看起来像雪藏失败。
  if (!raw) return FOREVER;

  const relative = /^\+(\d+(?:\.\d+)?)\s*([mhd])$/i.exec(raw);
  if (relative) {
    const amount = Number(relative[1]);
    const unit = relative[2].toLowerCase();
    const ms = unit === 'm' ? amount * 60000 : unit === 'h' ? amount * 3600000 : amount * 86400000;
    return now + ms;
  }

  const dayWord = /^(今天|明天|明日|后天|後天)\s*(?:(\d{1,2}):(\d{2}))?$/.exec(raw);
  if (dayWord) {
    const days = DAY_WORDS[dayWord[1]];
    if (!dayWord[2]) return days === 2 ? businessStart(now).getTime() + 2 * 86400000 : nextCutoff(now);
    const at = businessStart(now);
    at.setDate(at.getDate() + days);
    at.setHours(Number(dayWord[2]), Number(dayWord[3]), 0, 0);
    while (at.getTime() <= now) at.setDate(at.getDate() + 1);
    return at.getTime();
  }

  const clock = /^(\d{1,2}):(\d{2})$/.exec(raw);
  if (clock) {
    const when = new Date(now);
    when.setHours(Number(clock[1]), Number(clock[2]), 0, 0);
    while (when.getTime() <= now) when.setDate(when.getDate() + 1);
    return when.getTime();
  }

  const parsed = Date.parse(raw);
  if (!Number.isNaN(parsed)) return parsed;
  throw new Error('看不懂的时间：' + raw + '（支持 空=下一个04:00 / 明天 / 后天 14:00 / +90m / +2h / +3d / 14:00 / ISO）');
}
