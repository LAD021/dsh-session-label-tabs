// 极简 clsx 替身：只覆盖 strings / numbers / arrays / objects 的常规用法。
function clsx(...args) {
  const out = [];
  const walk = value => {
    if (!value) return;
    const type = typeof value;
    if (type === 'string' || type === 'number') out.push(String(value));
    else if (Array.isArray(value)) value.forEach(walk);
    else if (type === 'object') for (const key of Object.keys(value)) if (value[key]) out.push(key);
  };
  args.forEach(walk);
  return out.join(' ');
}
module.exports = clsx;
module.exports.clsx = clsx;
module.exports.default = clsx;
