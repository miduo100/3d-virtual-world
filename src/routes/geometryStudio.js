'use strict';

// Mounted behind the same admin write guard as /geometry-building/generate.
const router = require('express').Router();
const db = require('../database/db');
const templates = require('../services/geometryBuilder');
const models = require('../services/proceduralModels');
const legacy = templates.getTemplates();
const maxSeed = 2147483647;

function requireValue(ok) {
  if (!ok) throw new RangeError('Invalid studio options');
}

function recipe(body) {
  const { templateId, options } = body;
  requireValue(options && typeof options === 'object' && !Array.isArray(options));
  const params = {};
  if (templateId === 'procedural') {
    return {templateId, options:models.read(options)};
  } else {
    requireValue(legacy.some(item => item.id === templateId));
    if (templateId === 'box_primitive') {
      for (const key of ['width', 'height', 'depth']) {
        const v = options[key];
        requireValue(Number.isFinite(v) && v >= .01 && v <= 1000);
        params[key] = v;
      }
    }
    if (templateId === 'forest') {
      requireValue(Number.isInteger(options.seed) && options.seed >= 1 && options.seed <= maxSeed);
      params.seed = options.seed;
    }
  }
  return { templateId, options: params };
}

function build({templateId, options}, index=0) {
  if (templateId === 'procedural') return models.generate(options,index);
  return { ...templates.generateBuilding(templateId, options), recipe: options };
}

function failure(res, error) {
  if (error instanceof RangeError) return res.status(400).json({success:false, error:'INVALID_OPTIONS'});
  console.error('[geometry studio]', error.message);
  return res.status(500).json({success:false, error:'BUILDING_FAILED'});
}

router.get('/catalog', (_req, res) => res.json({success:true, ...models.catalog, templates:legacy}));

// A preview, including ten alternatives, never inserts a library row.
router.post('/preview', (req, res) => {
  try {
    const input = recipe(req.body || {});
    const count = req.body.count ?? 1;
    requireValue(count === 1 || (count === 10 && input.templateId === 'procedural'));
    const buildings = Array.from({length:count}, (_, i) => build(input, i));
    res.json({success:true, buildings});
  } catch (error) { failure(res, error); }
});

// Rebuild from the bounded recipe. Never trust a mesh supplied by the client.
router.post('/save', async (req, res) => {
  try {
    const input = recipe(req.body || {});
    const name = typeof req.body.name === 'string' && req.body.name.trim();
    requireValue(name && name.length <= 100);
    const data = { ...build(input), name, studioVersion:2 };
    const id = input.templateId === 'procedural' ? models.templateId(input.options) : input.templateId;
    const result = await db.query(
      'INSERT INTO geometry_buildings (user_id, name, template_id, geometry_data, created_at) ' +
      'VALUES ($1, $2, $3, $4, NOW()) RETURNING id, name, template_id AS "templateId"',
      [req.adminUser?.id || 1, name, id, JSON.stringify(data)]);
    res.status(201).json({success:true, building:result.rows[0]});
  } catch (error) { failure(res, error); }
});

module.exports = router;
