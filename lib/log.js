// 操作日志：滚动写文件，分两级——用户操作（user）和自动操作（auto）。
// 用户 2027-01-01：「记个日志会好一点，滚动日志」「分级，用户操作分一个等级，自动操作再分一个等级」。
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

/** 日志文件上限：超过就轮转（labels.log → labels.log.1 …）。 */
export const LOG_MAX_BYTES = 256 * 1024;
/** 保留几份旧日志（.1 ~ .N）。 */
export const LOG_BACKUPS = 3;
/** 两个等级：用户操作 / 自动操作。 */
export const LOG_LEVELS = ['user', 'auto'];

const pad = value => String(value).padStart(2, '0');
/** 本地时间 2027-01-01 16:20:03 */
export function stamp(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * 滚动日志写入器。
 * 每行：<时间> [user|auto] 消息
 * @param file 日志文件路径
 * @param options.maxBytes 单文件上限（默认 256 KB），超出就轮转
 * @param options.backups 保留份数（默认 3）
 * @param options.now 取时间的函数（测试用）
 */
export function createLog(file, options = {}) {
  const maxBytes = options.maxBytes ?? LOG_MAX_BYTES;
  const backups = options.backups ?? LOG_BACKUPS;
  const now = options.now ?? (() => new Date());
  mkdirSync(dirname(file), { recursive: true });

  function rotate() {
    const tail = `${file}.${backups}`;
    if (existsSync(tail)) rmSync(tail, { force: true });
    for (let index = backups - 1; index >= 1; index--) {
      const from = `${file}.${index}`;
      if (!existsSync(from)) continue;
      renameSync(from, `${file}.${index + 1}`);
    }
    if (existsSync(file)) renameSync(file, `${file}.1`);
  }

  return {
    file,
    /**
     * 写一行。level 只有 user / auto 两个等级（不认识的按 user 记）。
     * @returns 是否写入成功（写失败只告警，不拖垮主流程）
     */
    write(level, message) {
      try {
        const text = String(message ?? '').replace(/\s*\n\s*/g, ' ').slice(0, 500);
        const line = `${stamp(now())} [${level === 'auto' ? 'auto' : 'user'}] ${text}\n`;
        if (existsSync(file) && statSync(file).size + Buffer.byteLength(line) > maxBytes) rotate();
        appendFileSync(file, line, 'utf8');
        return true;
      } catch (error) {
        console.warn('[session-label-tabs] 日志写入失败：' + (error?.message ?? error));
        return false;
      }
    },
  };
}

/** 读日志末尾 n 行（给命令行用）；没有日志文件返回空数组。 */
export function readLogTail(file, lines = 50) {
  try {
    return readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-Math.max(1, lines));
  } catch { return []; }
}

const short = id => String(id ?? '').slice(0, 16);
const tagName = (state, id) => {
  const tag = (state?.tags || []).find(item => item.id === id);
  return tag ? tag.name : String(id ?? '').slice(0, 8);
};

/** 把一条命令变成一句看得懂的中文（写日志用）。state 是执行后的快照，尽量拿标签名。 */
export function describeCommand(command, state) {
  if (!command || typeof command !== 'object') return '';
  switch (command.op) {
    case 'create': return `新建${command.showInSidebar === false ? '标签' : '分组'}「${command.name}」`;
    case 'update': return `修改标签「${command.name}」`;
    case 'remove': return `删除标签「${tagName(state, command.id)}」`;
    case 'assign': return `会话 ${short(command.sessionId)} ${command.enabled ? '加上' : '去掉'}「${tagName(state, command.id)}」`;
    case 'clear': return `清空会话 ${short(command.sessionId)} 的标签`;
    case 'move': return `移动标签 ${command.id ? tagName(state, command.id) : ''} ${command.direction === 'up' ? '上移' : '下移'}`;
    case 'style': return `修改标签样式 ${command.id ? tagName(state, command.id) : command.name || ''}`;
    case 'reorder': return '调整标签顺序';
    case 'snooze': return `雪藏会话 ${short(command.sessionId)} 到 ${new Date(Number(command.until)).toLocaleString('zh-CN', { hour12: false })}`;
    case 'note': return `设置雪藏原因 ${short(command.sessionId)}`;
    case 'unsnooze': return `解除雪藏 ${short(command.sessionId)}`;
    case 'folderTags': {
      const names = (command.tagIds || []).map(id => tagName(state, id));
      return `文件夹 ${short(command.workspaceId)} 标签设为 ${names.join('、') || '空'}`;
    }
    case 'folderAuto': return `文件夹 ${short(command.workspaceId)} 改回自动汇总`;
    case 'folderSnooze': return `雪藏文件夹 ${short(command.workspaceId)}`;
    case 'folderUnsnooze': return `解除文件夹雪藏 ${short(command.workspaceId)}`;
    case 'folderPin': return `${command.pinned ? '置顶' : '取消置顶'}文件夹 ${short(command.workspaceId)}`;
    case 'followFolder': return `会话 ${short(command.sessionId)} 改回跟随文件夹`;
    case 'appearance': return `显示方式 → ${command.value}`;
    case 'progress': return `进度条统计范围 → ${command.value}`;
    case 'config': return '应用配置文件 labels.config.json';
    case 'title': return `改标题 ${short(command.sessionId)} → 「${command.title}」`;
    case 'archive': return `${command.archived ? '归档' : '取消归档'}会话 ${short(command.sessionId)}`;
    default: return String(command.op || '未知操作');
  }
}
