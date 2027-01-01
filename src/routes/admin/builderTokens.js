/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * builderTokens.js — 后台 builder token 管理（2026-12-16）
 *
 * POST   /api/admin/builder-tokens            生成（返回明文仅一次）
 * GET    /api/admin/builder-tokens            列表（摘要，不含 hash）
 * POST   /api/admin/builder-tokens/:id/revoke 吊销
 * 鉴权：authenticateAdminToken（挂载时注入）。
 */
'use strict';

const express = require('express');
const router = express.Router();
const { query } = require('../../database/db');
const { getWorldId } = require('../../worldai/config');
const tokenService = require('../../builder/tokenService');
const configService = require('../../services/configService');

/** 生成：POST { name, role?, scopes?, expiresInDays? } → { token(明文), row } */
router.post('/', async (req, res) => {
  try {
    const name = String((req.body && req.body.name) || '').trim();
    if (!name) return res.status(400).json({ ok: false, error: 'name 必填' });
    const expiresInDays = parseInt((req.body && req.body.expiresInDays), 10);
    const expiresAt = Number.isFinite(expiresInDays) && expiresInDays > 0
      ? new Date(Date.now() + expiresInDays * 86400 * 1000).toISOString() : null;
    const { row, token } = await tokenService.issueToken({
      name,
      role: (req.body && req.body.role) || 'owner',
      scopes: (req.body && req.body.scopes) || undefined,
      createdBy: (req.adminUser && req.adminUser.username) || 'admin',
      expiresAt,
    });
    res.json({ ok: true, token, row });
  } catch (e) {
    res.status(e.statusCode || 500).json({ ok: false, error: String(e.message) });
  }
});

/** 列表（摘要） */
router.get('/', async (req, res) => {
  try {
    const rows = await tokenService.listTokens();
    res.json({ ok: true, tokens: rows });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message) });
  }
});

/** 吊销 */
router.post('/:id/revoke', async (req, res) => {
  try {
    const ok = await tokenService.revokeToken(req.params.id);
    if (!ok) return res.status(404).json({ ok: false, error: '令牌不存在' });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message) });
  }
});

/** 开关与资产源：GET/PUT /api/admin/builder-tokens/settings */
router.get('/settings', async (req, res) => {
  try {
    const { isLocalMode } = require('../../builder/envGuard');
    const enabled = await configService.getConfig('mcp_build_enabled');
    const sourcesR = await query(
      "SELECT config_value FROM system_config WHERE config_key = 'mcp_build_asset_sources' LIMIT 1"
    );
    let sources = [{ id: 'local', enabled: true }];
    try {
      if (sourcesR.rows.length && sourcesR.rows[0].config_value) sources = JSON.parse(sourcesR.rows[0].config_value);
    } catch (e) { /* 保持默认 */ }
    res.json({
      ok: true,
      mode: isLocalMode() ? 'local' : 'server',
      mcp_build_enabled: enabled === true || enabled === 'true' || enabled === '1' || enabled === 1,
      asset_sources: sources,
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message) });
  }
});

/** 更新开关/资产源：PUT { mcp_build_enabled?, asset_sources? } */
router.put('/settings', async (req, res) => {
  try {
    const body = req.body || {};
    if (typeof body.mcp_build_enabled === 'boolean') {
      await configService.setConfig('mcp_build_enabled', body.mcp_build_enabled ? 'true' : 'false', (req.adminUser && req.adminUser.id) || null);
    }
    if (Array.isArray(body.asset_sources) && body.asset_sources.length) {
      const normalized = body.asset_sources.map((s) => ({
        id: String(s.id), enabled: !!s.enabled,
        ...(s.id === 'polyfork' ? { licenseAckBy: s.licenseAckBy || null, ackAt: s.ackAt || null } : {}),
      }));
      await configService.setConfig('mcp_build_asset_sources', JSON.stringify(normalized), (req.adminUser && req.adminUser.id) || null);
    }
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message) });
  }
});

router.use('/studio', require('./builderStudio'));
module.exports = router;
