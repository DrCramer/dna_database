// Только для парсеров, не зависящих от имени локуса. Результаты читаются
// без изменений в пределах одного поиска. Ключ сохраняет исходный тип,
// порядок, повторы и специальные значения (например, «7» и «7,*»).
function createCachedLocusParser(parse) {
  const cache = new Map();
  return raw => {
    const reusable = typeof raw === 'string' && raw.length <= 128 ||
      Array.isArray(raw) && raw.length <= 8 && raw.every(part =>
        typeof part === 'string' ? part.length <= 128 : Number.isFinite(part));
    if (!reusable) return parse(raw);
    const key = JSON.stringify(raw);
    if (key.length > 128) return parse(raw);
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    const value = parse(raw);
    if (cache.size < 8192) cache.set(key, value);
    return value;
  };
}

module.exports = { createCachedLocusParser };
