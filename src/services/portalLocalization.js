'use strict';

// The original always stays in portals.name / description. A translation is
// display-only, and can be reviewed independently after either field changes.
const other = locale => locale === 'zh-CN' ? 'en-US' : 'zh-CN';
const infer = text => /[\u3400-\u9fff]/.test(text) ? 'zh-CN' : 'en-US';
const invalid = () => { throw Object.assign(new Error('Invalid portal translation'), { code: 'INVALID_PORTAL_TRANSLATION' }); };
const isRecord = value => value && typeof value === 'object' && !Array.isArray(value);

function portalText(input, previous = {}) {
  const name = input.name ?? previous.name ?? '';
  const description = input.description === undefined ? previous.description || '' : input.description || '';
  const source = input.source_locale ?? previous.source_locale ?? infer(name + description);
  if (source !== 'zh-CN' && source !== 'en-US') invalid();
  const target = other(source);
  const old = previous.translations?.[target] || {};
  const supplied = input.translations;
  if (supplied !== undefined && (!isRecord(supplied) ||
      Object.keys(supplied).some(key => key !== target || !isRecord(supplied[key])))) invalid();
  const incoming = supplied?.[target] || {};
  if (incoming.locked !== undefined && typeof incoming.locked !== 'boolean') invalid();
  const entry = { locked: incoming.locked ?? old.locked ?? true, needs_review: {} };
  const original = { name, description };
  for (const field of ['name', 'description']) {
    const value = incoming[field] ?? old[field] ?? '';
    if (typeof value !== 'string' || value.includes('\0') || value.length > (field === 'name' ? 200 : 10000)) invalid();
    entry[field] = value.trim();
    if (!entry[field]) continue;
    const unchanged = entry[field] === old[field];
    const changedSource = (previous[field] || '') !== original[field];
    // A legacy PUT (no translations) must never wipe a hand-written draft.
    // A changed original hides its old translation until explicitly reviewed.
    if (incoming.needs_review?.[field] === true ||
        (unchanged && (old.needs_review?.[field] || changedSource) && incoming.reviewed?.[field] !== true)) {
      entry.needs_review[field] = true;
    }
  }
  return { source_locale: source, translations: entry.name || entry.description ? { [target]: entry } : {} };
}

function returnText(name, localized) {
  const source = localized.source_locale;
  const target = other(source);
  const suffix = locale => locale === 'zh-CN' ? ' (返回)' : ' (Return)';
  const entry = localized.translations[target];
  const translated = entry ? { ...entry, name: (entry.name || name) + suffix(target) }
    : { name: name + suffix(target), locked: false };
  return {
    name: Array.from(name).slice(0, 100 - suffix(source).length).join('') + suffix(source),
    translations: { [target]: { ...translated, name: translated.name.slice(0, 200) } }
  };
}

module.exports = { portalText, returnText };
