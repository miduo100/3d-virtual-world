'use strict';

// 一个模板动作只有一个当前任务。候选版本不可变，采用只修改工作室指针。
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { pool } = require('../database/db');
const { ALL_ANIM_KEYS, isTemplateId } = require('./federatedTemplateBundle');
const { parseJsonValue } = require('../utils/jsonValue');
const { readRig } = require('./motionRig');
const { defaults, ranges } = require('../../public/js/motionStudio/engine');

class StudioError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function uuid(value) {
  if (!isTemplateId(value)) throw new StudioError('ARG_INVALID', '需要有效的 UUID');
  return value.trim().toLowerCase();
}

function text(value, limit, field, optional = false) {
  if (optional && value == null) return '';
  if (typeof value !== 'string' || (!optional && !value.trim()) || value.trim().length > limit || value.includes('\0')) {
    throw new StudioError('ARG_INVALID', field + '长度应为 ' + (optional ? 0 : 1) + ' 至 ' + limit + ' 个字符');
  }
  return value.trim();
}

function checkRevision(slot, expected) {
  if (expected !== undefined && expected !== slot.revision) {
    throw new StudioError('VERSION_CONFLICT', '工作室已更新，请刷新后确认版本再操作', 409);
  }
}

function resolveParams(input, base) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.keys(input).length) {
    throw new StudioError('ARG_INVALID', '请提供至少一项动作参数');
  }
  const params = { ...base };
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(ranges, key)) throw new StudioError('ARG_INVALID', '不支持的动作参数');
    const [min, max] = ranges[key];
    if (!Number.isFinite(value) || value < min || value > max) {
      throw new StudioError('ARG_INVALID', key + ' 应在 ' + min + ' 至 ' + max + ' 之间');
    }
    params[key] = value;
  }
  if (sameParams(params, base)) throw new StudioError('NO_CHANGE', '参数与基准版本一致，请调整后再提交');
  return params;
}

function sameParams(a, b) {
  return Object.keys(defaults).every(key => a[key] === b[key]);
}

// 表由工作室首次使用时创建，与角色模板模块的懒初始化一致。进程间也串行建表。
let schemaReady;
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = pool.query(`
      SELECT pg_advisory_xact_lock(hashtext('motion_studio_schema'));
      CREATE TABLE IF NOT EXISTS motion_studio_slots (
        world_id text NOT NULL,
        template_id uuid NOT NULL REFERENCES character_templates(id) ON DELETE CASCADE,
        motion_key text NOT NULL,
        revision integer NOT NULL DEFAULT 0,
        task_id uuid,
        task jsonb,
        adopted_version_id uuid,
        PRIMARY KEY(world_id,template_id,motion_key),
        UNIQUE(world_id,task_id)
      );
      CREATE TABLE IF NOT EXISTS motion_studio_versions (
        world_id text NOT NULL,
        template_id uuid NOT NULL,
        motion_key text NOT NULL,
        revision integer NOT NULL,
        task_id uuid NOT NULL,
        request_id text,
        version jsonb NOT NULL,
        PRIMARY KEY(world_id,template_id,motion_key,revision),
        UNIQUE(world_id,task_id,request_id),
        FOREIGN KEY(world_id,template_id,motion_key)
          REFERENCES motion_studio_slots(world_id,template_id,motion_key) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS motion_studio_frames (
        world_id text NOT NULL,
        task_id uuid NOT NULL,
        frame integer NOT NULL,
        rotations jsonb NOT NULL,
        front bytea NOT NULL,
        side bytea NOT NULL,
        PRIMARY KEY(world_id,task_id,frame),
        FOREIGN KEY(world_id,task_id) REFERENCES motion_studio_slots(world_id,task_id) ON DELETE CASCADE
      );
    `).catch(error => { schemaReady = null; throw error; });
  }
  return schemaReady;
}

const columns = ALL_ANIM_KEYS.map(key => 'anim_' + key + '_url').join(', ');
async function readTemplate(db, templateId, key, includePlatform) {
  const { rows: [row] } = await db.query(
    'SELECT id, name, glb_url, anim_set, model_source_platform, ' + columns + ' FROM character_templates WHERE id=$1',
    [templateId]
  );
  if (!row) throw new StudioError('TEMPLATE_NOT_FOUND', '角色模板不存在', 404);
  const set = parseJsonValue(row.anim_set);
  const ids = ALL_ANIM_KEYS.map(k => set[k]).filter(isTemplateId);
  const library = new Map();
  if (ids.length) {
    const found = await db.query('SELECT id, glb_url FROM animation_library WHERE id=ANY($1) AND is_active=TRUE', [ids]);
    for (const item of found.rows) library.set(item.id, item.glb_url);
  }
  const urls = {};
  for (const k of ALL_ANIM_KEYS) {
    const direct = row['anim_' + k + '_url'];
    const source = direct && direct !== 'null' ? direct : library.get(set[k]);
    if (source) urls[k] = source;
  }
  return {
    templateName: row.name, modelUrl: row.glb_url || null,
    ...(includePlatform && { modelPlatform: row.model_source_platform }),
    sourceUrl: urls[key] || null, idleUrl: urls.idle || null, availableKeys: Object.keys(urls)
  };
}

const slotWhere = 'world_id=$1 AND template_id=$2 AND motion_key=$3';

// 待机是摆姿势时的参考，不能替换原动作的 sourceUrl 或改变模板的 availableKeys。
async function resolveIdle(db, state) {
  let { versions, adoptedVersionId } = state;
  if (state.key !== 'idle') {
    // 轮询其他动作时只取当前模型的最新稿和采用稿，不传回全部待机历史。
    const { rows } = await db.query(`
      WITH candidates AS (
        SELECT v.version, v.revision, s.adopted_version_id
        FROM motion_studio_slots s JOIN motion_studio_versions v USING (world_id,template_id,motion_key)
        WHERE world_id=$1 AND template_id=$2 AND motion_key='idle' AND v.version->>'modelUrl'=$3
      )
      SELECT version, adopted_version_id FROM candidates
      WHERE revision=(SELECT MAX(revision) FROM candidates) OR version->>'id'=adopted_version_id::text
      ORDER BY revision DESC`, [state.worldId, state.templateId, state.modelUrl]);
    versions = rows.map(r => r.version);
    adoptedVersionId = rows[0]?.adopted_version_id;
  }
  const usable = v => state.modelUrl && v.modelUrl === state.modelUrl && (v.assetUrl || v.sourceUrl);
  const adopted = versions.find(v => v.id === adoptedVersionId && usable(v));
  const latest = versions.find(usable);
  state.idleUrl = adopted?.assetUrl || adopted?.sourceUrl || state.idleUrl;
  state.idleParams = adopted?.params || null;
  state.idleVersionId = adopted?.id || null;
  state.idleName = adopted?.name || null;
  state.idleDraftId = latest && latest !== adopted ? latest.id : null;
}

// 读使用同一快照。所有写操作先锁定当前槽位，在一个事务内验证基准、插入版本、更新指针。
async function withSlot(ctx, locator, mode, action) {
  const worldId = ctx?.worldId;
  if (!worldId || typeof worldId !== 'string' || worldId === 'default') {
    throw new StudioError('WORLD_REQUIRED', '当前世界尚未就绪', 503);
  }
  const byTask = Object.hasOwn(locator, 'taskId');
  const where = byTask ? 'world_id=$1 AND task_id=$2' : slotWhere;
  const selector = byTask ? [worldId, uuid(locator.taskId)] : [worldId, uuid(locator.templateId), locator.key];
  if (!byTask && !ALL_ANIM_KEYS.includes(locator.key)) throw new StudioError('ARG_INVALID', '不支持的动作类型');

  await ensureSchema();
  const db = await pool.connect();
  const readOnly = mode === 'read' || mode === 'poses';
  try {
    await db.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
    if (mode === 'create') {
      // 仅已有模板允许创建槽位；并发首次提交使用同一行锁。
      await db.query(`INSERT INTO motion_studio_slots(world_id,template_id,motion_key)
        SELECT $1, id, $3 FROM character_templates WHERE id=$2
        ON CONFLICT(world_id,template_id,motion_key) DO NOTHING`, selector);
    }
    const lock = readOnly ? '' : ' FOR UPDATE';
    const { rows: [row] } = await db.query('SELECT * FROM motion_studio_slots WHERE ' + where + lock, selector);
    if (byTask && !row) throw new StudioError('TASK_NOT_FOUND', '任务不存在或已被新任务替换，请重新获取当前任务', 404);
    const templateId = row?.template_id || selector[1];
    const key = row?.motion_key || locator.key;
    const template = await readTemplate(db, templateId, key, mode === 'mcp');
    const ids = [worldId, templateId, key];
    const { rows } = row && mode !== 'poses' ? await db.query(
      'SELECT request_id, version FROM motion_studio_versions WHERE ' + slotWhere + ' ORDER BY revision DESC', ids
    ) : { rows: [] };
    const state = {
      worldId, templateId, key, ...template, revision: row?.revision || 0,
      task: row?.task || null, versions: rows.map(r => r.version),
      adoptedVersionId: row?.adopted_version_id || null
    };
    if (action) {
      const change = await action(state, rows, db);
      if (change) {
        if (!change.readOnlyMarker) {
          state.revision++;
          state.task.updatedAt = new Date().toISOString();
        }
        if (change.version) {
          await db.query(`INSERT INTO motion_studio_versions
            (world_id,template_id,motion_key,revision,task_id,request_id,version)
            VALUES($1,$2,$3,$4,$5,$6,$7)`, [...ids, state.revision, state.task.id, change.requestId, change.version]);
          state.versions.unshift(change.version);
        }
        // 新任务只替换当前任务的帧，不动历史版本。三步写入处在同一事务。
        if (mode === 'create' && row?.task?.poses) {
          await db.query('DELETE FROM motion_studio_frames WHERE world_id=$1 AND task_id=$2', [worldId, row.task_id]);
        }
        await db.query(`UPDATE motion_studio_slots SET revision=$4, task_id=$5, task=$6, adopted_version_id=$7
          WHERE ` + slotWhere, [...ids, state.revision, state.task.id, state.task, state.adoptedVersionId]);
        if (change.frames) {
          await require('./motionPoses').saveFrames(db, worldId, state.task.id, change.frames);
        }
      }
    }
    if (mode !== 'poses') await resolveIdle(db, state);
    await db.query('COMMIT');
    return state;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    db.release();
  }
}

function getState({ templateId, key }, ctx) {
  return withSlot(ctx, { templateId, key }, 'read');
}

// 仅详情请求读取图片。轮询与普通 motion_get 只读 task.poses 中的轻量摘要。
async function getPoses(taskId, ctx, { frame, images = true } = {}) {
  const { templateId, key, task } = await withSlot(ctx, { taskId }, 'poses', async (state, _, db) => {
    const { task, worldId } = state;
    if (!task.poses) throw new StudioError('NO_POSES', '该任务未记录关键姿势', 404);
    if (task.modelUrl !== state.modelUrl) throw new StudioError('MODEL_CHANGED', '角色模型已更换，请重新记录姿势', 409);
    task.poses.frames = await require('./motionPoses').readFrames(db, worldId, task, frame, images);
  });
  return { templateId, key, poses: task.poses };
}

function requireVersion(state, id) {
  if (id === null) return null;
  const versionId = uuid(id);
  const version = state.versions.find(v => v.id === versionId);
  if (!version) throw new StudioError('VERSION_CONFLICT', '该版本不属于当前角色动作，请刷新后重试', 409);
  if (version.modelUrl !== state.modelUrl) {
    throw new StudioError('MODEL_CHANGED', '角色模型已更换，请基于当前原版创建新任务', 409);
  }
  return version;
}

async function createTask({ templateId, key, prompt, baseVersionId = null, expectedRevision, poses }, ctx) {
  const instruction = text(prompt, 4000, '动作描述', poses != null) || '按记录的关键姿势依次合成动作，保持关节自然过渡。';
  // 解码截图比较耗时，必须在获取数据库行锁之前完成。
  const snapshot = poses == null ? null : await require('./motionPoses').prepare(poses);
  return withSlot(ctx, { templateId, key }, 'create', async state => {
    checkRevision(state, expectedRevision);
    const base = requireVersion(state, baseVersionId);
    const now = new Date().toISOString();
    state.task = {
      id: randomUUID(), prompt: instruction, status: 'pending',
      baseVersionId: base?.id || null, sourceUrl: base ? base.sourceUrl : state.sourceUrl,
      modelUrl: state.modelUrl, createdAt: now, updatedAt: now, readAt: null, reviewedAt: null
    };
    if (snapshot) {
      await require('./motionPoses').checkRig(state.modelUrl, snapshot.summary.boneNames);
      state.task.poses = snapshot.summary;
      return { frames: snapshot.frames };
    }
    return {};
  });
}

async function getTask(taskId, ctx, markRead = true) {
  if (!markRead) return withSlot(ctx, { taskId }, 'read');
  const { modelPlatform, ...state } = await withSlot(ctx, { taskId }, 'mcp', state => {
    if (state.task.readAt) return;
    state.task.readAt = new Date().toISOString();
    return { readOnlyMarker: true };
  });
  // 已释放数据库行锁，按需读取骨骼，不影响网页的状态轮询。
  state.rig = await readRig(state.modelUrl, modelPlatform);
  if (state.task.poses) state.rig.boneNames = state.task.poses.boneNames;
  return state;
}

function versionMetadata(args) {
  const taskId = uuid(args.taskId);
  const { requestId = null } = args;
  const name = text(args.name, 80, '版本名称');
  const note = text(args.note, 1000, '说明', true);
  if (requestId !== null && (typeof requestId !== 'string' || !/^[A-Za-z0-9_.:-]{1,120}$/.test(requestId))) {
    throw new StudioError('ARG_INVALID', '无效的 requestId');
  }
  return { taskId, name, note, requestId };
}

// 仅文件接收服务可通过第三个参数指定已校验的资产。外部请求中的 URL 一律不采纳。
function submitVersion(args, ctx, assetUrl = null, assetHash = null, composition = null) {
  const { taskId, name, note, requestId } = versionMetadata(args);
  const { baseVersionId, expectedRevision } = args;
  if (assetUrl !== null && (typeof assetUrl !== 'string' || !/^\/uploads\/motion-studio\/[0-9a-f-]{36}\.glb$/i.test(assetUrl)
    || !isTemplateId(assetUrl.slice(-40, -4)))) {
    throw new StudioError('ARG_INVALID', '无效的动作文件');
  }
  return withSlot(ctx, { taskId }, 'write', (state, rows) => {
    const { task } = state;
    // 未指定版本始终从任务起点出发。显式指定时也可以接着本任务已返回的任一稿修改。
    const startId = baseVersionId === undefined ? task.baseVersionId : baseVersionId === null ? null : uuid(baseVersionId);
    const prior = requestId && rows.find(r => r.request_id === requestId && r.version.taskId === task.id)?.version;
    if (prior && prior.baseVersionId !== startId) {
      throw new StudioError('REQUEST_CONFLICT', '此 requestId 已用于其他基准版本', 409);
    }
    const base = requireVersion(state, startId);
    if (startId !== task.baseVersionId && base?.taskId !== task.id) {
      throw new StudioError('VERSION_CONFLICT', '只能从任务基准或本任务已返回的版本继续编辑', 409);
    }
    if (task.modelUrl !== state.modelUrl) {
      throw new StudioError('MODEL_CHANGED', '角色模型已更换，请基于当前模型创建新任务', 409);
    }
    if (task.poses && !assetUrl && !(base?.taskId === taskId && base.assetUrl)) {
      throw new StudioError('POSES_REQUIRED', '请先用 motion_compose 合成关键姿势或回传 GLB，之后才能接续调整该版本');
    }
    if (!assetUrl && !base?.assetUrl && !task.sourceUrl) {
      throw new StudioError('SOURCE_REQUIRED', '此动作没有可调节的原片，请上传含骨骼动画的 GLB');
    }
    const params = assetUrl ? { ...defaults } : resolveParams(args.params, base?.params || defaults);
    if (!assetUrl && task.poses?.options.lockPoses &&
        ['lean', 'headTilt', 'armSwing'].some(key => params[key] !== base.params[key])) {
      throw new StudioError('POSE_MISMATCH', '已锁定关键姿势。请只调整速度，或用 motion_compose 改变过渡节奏', 422);
    }
    if (prior) {
      if (prior.name !== name || prior.note !== note || prior.uploaded !== Boolean(assetUrl) ||
          !isDeepStrictEqual(prior.composition || null, composition) ||
          (prior.assetHash ?? null) !== assetHash || !sameParams(prior.params, params)) {
        throw new StudioError('REQUEST_CONFLICT', '此 requestId 已用于其他提交', 409);
      }
      state.submittedVersionId = prior.id;
      state.deduplicated = true;
      return;
    }
    checkRevision(state, expectedRevision);
    const version = {
      id: randomUUID(), taskId: task.id, baseVersionId: startId,
      prompt: task.prompt, name, note, params,
      uploaded: Boolean(assetUrl), assetUrl: assetUrl || base?.assetUrl || null, assetHash,
      ...(composition && { composition }),
      sourceUrl: base ? base.sourceUrl : task.sourceUrl, modelUrl: task.modelUrl, createdAt: new Date().toISOString()
    };
    task.readAt ||= version.createdAt;
    task.reviewedAt = null;
    task.status = 'ready';
    state.submittedVersionId = version.id;
    state.deduplicated = false;
    return { version, requestId };
  });
}

function adopt(taskId, { versionId, expectedRevision }, ctx) {
  return withSlot(ctx, { taskId }, 'write', state => {
    checkRevision(state, expectedRevision);
    const choice = requireVersion(state, versionId);
    if (state.adoptedVersionId === versionId && state.task.reviewedAt) return;
    state.adoptedVersionId = choice?.id || null;
    state.task.reviewedAt = new Date().toISOString();
    const current = state.versions.some(v => v.taskId === state.task.id);
    state.task.status = choice?.taskId === state.task.id ? 'adopted' : current ? 'ready' : 'pending';
    return {};
  });
}

module.exports = { StudioError, getState, createTask, getTask, getPoses, submitVersion, adopt, versionMetadata };
