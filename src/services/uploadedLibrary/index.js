'use strict';

const { createInspector } = require('./files');
const { prepare, pageOf } = require('./search');
const { getBoundsMap } = require('../modelBounds');

// Cache file measurements only. Names, tags and world references can change
// independently of model files, including immediately before a confirmation.
function createLibrary(pool, inspect=createInspector(), bounds=getBoundsMap) {
  return async function library(req,res) {
    const input=req.query;
    const id=input.id;
    if (id!==undefined && (typeof id!=='string' || !/^[1-9]\d{0,9}$/.test(id) || Number(id)>2147483647)) {
      return res.status(400).json({success:false,error:'INVALID_MODEL_ID'});
    }
    try {
      const {rows}=await pool.query(
        "SELECT m.*, COALESCE(w.n,0) AS usage_count FROM uploaded_models m "+
        "LEFT JOIN (SELECT model_path,COUNT(*)::int AS n FROM world_objects GROUP BY model_path) w ON w.model_path=m.path "+
        "WHERE m.part_category='model' "+(id?'AND m.id=$1 ':'')+"ORDER BY m.created_at DESC, m.id DESC",
        id?[id]:[]);
      const q=typeof input.q==='string' ? input.q.trim().toLowerCase().slice(0,200) : '';
      const candidates=rows.map(row=>prepare(row,q)).filter(Boolean);
      const fresh=!!id || input.refresh==='1';
      const models=await Promise.all(candidates.map(row=>inspect(row,fresh)));
      const data=pageOf(models,input);
      const radii=await bounds(data.models.map(row=>row.path));
      for (const row of data.models) row.unit_radius=radii.get(row.path) ?? null;
      res.set('Cache-Control','no-store').json(data);
    } catch (error) {
      console.error('[uploaded library]',error.message);
      res.status(500).json({success:false,error:'LIBRARY_QUERY_FAILED'});
    }
  };
}
module.exports={createLibrary};
