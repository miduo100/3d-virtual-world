'use strict';
const express = require('express');
const {query} = require('../database/db');
const {authenticateAdminToken} = require('../middleware/adminAuth');
const {authenticateToken} = require('../middleware/auth');
const service = require('../services/translationService');

const router = express.Router();
const admin = express.Router();
const handle = fn => async (req, res) => {
  res.set('Cache-Control','no-store');
  try {
    await service.ensureSchema();
    return res.json(await fn(req));
  } catch (e) {
    const code = e.status ? e.code : 'TRANSLATION_UNAVAILABLE';
    if (!e.status) console.error('[translations]', e.message);
    res.status(e.status || 500).json({error: code, code});
  }
};

function personal(kind, auth, getId) {
  const path = '/language-preferences/' + kind;
  router.get(path, auth, handle(async req => {
    const result = await query('SELECT language FROM language_preferences WHERE account_kind=$1 AND account_id=$2', [kind, getId(req)]);
    return {language: result.rows[0]?.language || null};
  }));
  router.put(path, auth, handle(async req => {
    const language = req.body?.language;
    if (!service.validLocale(language) || !getId(req)) throw service.failure('INVALID_INPUT');
    await query('INSERT INTO language_preferences(account_kind,account_id,language) VALUES($1,$2,$3) ON CONFLICT(account_kind,account_id) DO UPDATE SET language=EXCLUDED.language', [kind,getId(req),language]);
    return {language};
  }));
}
personal('admin',authenticateAdminToken,req => req.adminUser.id);
personal('player',authenticateToken,req => req.userId);

router.get('/display-translations',handle(async () => {
  const result = await query('SELECT kind,original,source_locale AS "sourceLocale",translation FROM display_translations ORDER BY kind,original');
  return {items:result.rows};
}));

router.use('/admin/translations',authenticateAdminToken,admin);
admin.get('/settings',handle(async () => {
  const [config, providers, usage, site] = await Promise.all([
    service.readSettings(), service.providers(),
    query('SELECT requests FROM translation_daily_usage WHERE day=CURRENT_DATE'),
    query("SELECT config_value FROM system_config WHERE config_key='default_language'")
  ]);
  return {...config, providers, used:usage.rows[0]?.requests || 0, site:site.rows[0]?.config_value || 'zh-CN'};
}));
admin.put('/settings',handle(req => service.writeSettings(req.body || {})));
admin.post('/draft',handle(req => service.translate(req.body || {})));

const kinds = ['character','scene','reward','region','task','intro','interaction'];
function check(body) {
  const {kind, original} = body;
  if (!kinds.includes(kind) || typeof original !== 'string' || !original.trim() ||
      original.length > 500 || /[<>\u0000]/.test(original)) throw service.failure('INVALID_INPUT');
}
admin.put('/entry',handle(async req => {
  const body = req.body || {};
  check(body);
  const {kind,original,sourceLocale,translation} = body;
  if (!service.validLocale(sourceLocale) || typeof translation !== 'string' || !translation.trim() ||
      translation.length > 1000 || /[<>\u0000]/.test(translation)) throw service.failure('INVALID_INPUT');
  await query('INSERT INTO display_translations(kind,original,source_locale,translation) VALUES($1,$2,$3,$4) ON CONFLICT(kind,original) DO UPDATE SET translation=EXCLUDED.translation,source_locale=EXCLUDED.source_locale,updated_at=now()', [kind,original.trim(),sourceLocale,translation.trim()]);
  return {ok:true};
}));
admin.delete('/entry',handle(async req => {
  const body = req.body || {};
  check(body);
  await query('DELETE FROM display_translations WHERE kind=$1 AND original=$2',[body.kind,body.original]);
  return {ok:true};
}));
module.exports = router;
