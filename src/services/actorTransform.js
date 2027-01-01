// Transform patches are merged into the existing JSONB position atomically.
module.exports = function actorTransform(req,res,next) {
  const {field,value} = req.body || {};
  const vector = Array.isArray(value) && value.length === 3 &&
    value.every(v => Number.isFinite(v) && Math.abs(v) <= 1e6);
  if (field === 'translate' && vector) {
    req.actorPatch = {x:value[0], y:value[1], z:value[2], manualHeight:true};
  } else if ((field === 'rotate' && vector) ||
             (field === 'scale' && vector && value.every(v => v >= .01 && v <= 100)) ||
             (field === 'collision' && typeof value === 'boolean')) {
    req.actorPatch = {[field]:value};
  } else return res.status(400).json({error:'无效的变换参数，缩放范围为 0.01 到 100'});
  next();
};
