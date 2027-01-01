'use strict';

// World Brain 的基础约束从注册表读取。这里补齐 evaluator 实际消费的嵌套字段。
const gameplay = require('../../../worldai/gameplay/gameplayDefs');
const taskService = require('../../../worldai/gameplay/taskService');
const number = { type: 'number' };
const positiveInt = { type: 'integer', minimum: 1 };
const string = { type: 'string', minLength: 1 };
const bool = { type: 'boolean' };
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const id = { anyOf: [string, { type: 'integer' }] };
const objectives = {
  reach_region: { regionKey: string, regionId: string },
  reach_position: { x: number, z: number, radius: { type: 'number', minimum: 0.5, default: 3 } },
  talk_to: { targetType: { type: 'string', enum: ['npc', 'human', 'agent'] }, targetId: id,
    distinct: bool, distinctCount: positiveInt, radius: { type: 'number', minimum: 5 } },
  object_interact: { key: string, interactionKey: string, distinct: bool },
  object_exists: { tag: string, nameContains: string, regionKey: string, min: positiveInt },
  chat_contains: { keywords: { type: 'array', minItems: 1, maxItems: 5, items: string }, selfOnly: bool, min: positiveInt },
};
const objectiveRequired = {
  reach_position: ['x', 'z'], chat_contains: ['keywords'],
};
const alternatives = { reach_region: ['regionKey', 'regionId'], object_exists: ['tag', 'nameContains'] };
const objective = {
  type: 'object',
  description: '1 至 5 个目标并行累计，全部达成才完成。object_interact 用 key 匹配交互点，object_exists 用 tag 匹配对象名称。',
  oneOf: taskService.OBJECTIVE_TYPES.map(type => {
    const spec = object({ type: { type: 'string', enum: [type] }, count: positiveInt, ...objectives[type] },
      ['type', ...(objectiveRequired[type] || [])]);
    if (alternatives[type]) spec.anyOf = alternatives[type].map(k => ({ required: [k] }));
    return spec;
  }),
};
const spawn = object({ count: { ...positiveInt, maximum: 50 }, x: number, z: number,
  spread: { type: 'number', exclusiveMinimum: 0 }, namePrefix: string, modelPath: string }, ['count']);
const fields = {
  schedule: { properties: { startAt: {type:'string',format:'date-time',description:'带时区的 ISO 8601 时间。依赖现有活动调度器'} } },
  objectives: { type: 'array', items: objective, minItems: 1, maxItems: 5 },
  visibility: { default: 'agent_only', description: 'AI 任务的可见范围。此项不控制玩家面板，玩家任务请在后台「玩法设置」发布。' },
  questType: { default: 'side' },
  kind: { enum: gameplay.KINDS, description: '寻宝、清扫、社交、竞速、建造比赛。创建后为 scheduled，尚未开始。' },
  winWhen: { minItems: 1, items: object({
    event: { type: 'string', enum: gameplay.WIN_EVENTS },
    where: { ...object(Object.fromEntries(gameplay.WHERE_KEYS.map(k => [k, id]))),
      description: '结算实际筛选 regionKey、objectTag、objectId、interactionKey。actorType、actorId 仅兼容存储。' },
    count: { type: 'number', exclusiveMinimum: 0 },
  }, ['event']) },
  rules: object({ minLevel: { type: 'integer', minimum: 0 }, teamSize: positiveInt,
    allowAgent: bool, allowHuman: bool, maxParticipants: positiveInt }),
  gameplayParams: { properties: { spawn, spawnPoints: spawn, rewardPoolKey: string } },
  reward: { description: '由已有奖励池提供，poolKey 为池名。', properties: {
    type: { type: 'string', enum: ['reward_codes'] }, poolKey: string, count: positiveInt,
  } },
  items: { items: object({ name: { ...string, maxLength: 100 }, description: { type: 'string', maxLength: 500 },
    price: { type: 'number', minimum: 0 }, quantity: positiveInt }, ['name', 'price', 'quantity']) },
};
function toSchema(def) {
  const props = {};
  for (const [key, source] of Object.entries(def.params.properties)) {
    const { min, max, ...prop } = source;
    if (min !== undefined) prop.minimum = min;
    if (max !== undefined) prop.maximum = max;
    props[key] = { ...prop, ...fields[key] };
  }
  if (def.name === 'create_event') props.kind.default = 'social_mixer';
  props.requestId = { ...string, maxLength: 120, description: '同一世界每次不同操作使用新键；重试时沿用原键。' };
  return object(props, def.params.required);
}

// 不依赖 MCP 客户端执行 schema 校验，阻止不可能完成的目标及空参数进入执行器。
function validateCall(name, args, schema) {
  if (name === 'create_task') {
    const result = taskService.validateObjectives(args.objectives);
    if (!result.ok) return ['OBJECTIVES_INVALID', result.reason];
    for (const [i, obj] of args.objectives.entries()) {
      const missing = (objectiveRequired[obj.type] || []).filter(k => obj[k] == null);
      const either = alternatives[obj.type];
      if (either && !either.some(k => typeof obj[k] === 'string' && obj[k].trim())) missing.push(either.join(' 或 '));
      if (missing.length) return ['OBJECTIVES_INVALID', `objectives[${i}] 缺少 ${missing.join('、')}`];
      if (obj.type === 'reach_position' && (!Number.isFinite(obj.x) || !Number.isFinite(obj.z))) {
        return ['OBJECTIVES_INVALID', `objectives[${i}] 的 x/z 必须是有限数值`];
      }
      if (obj.type === 'chat_contains' && (!Array.isArray(obj.keywords) || !obj.keywords.length || obj.keywords.length > 5
        || obj.keywords.some(k => typeof k !== 'string' || !k.trim()))) {
        return ['OBJECTIVES_INVALID', `objectives[${i}].keywords 必须是 1 至 5 个非空关键词`];
      }
    }
  }
  for (const k of schema.required) {
    if (args[k] == null || (typeof args[k] === 'string' && !args[k].trim())) return ['ARG_MISSING', k + ' 必填'];
  }
  if (args.requestId !== undefined && (typeof args.requestId !== 'string' || !args.requestId.trim() || args.requestId.length > 120)) {
    return ['ARG_INVALID', 'requestId 必须是 1 至 120 字符的字符串'];
  }
  if (/^(create|modify)_(game|event)$/.test(name)) {
    const result = gameplay.validateActivity({ title: 'patch', ...args });
    if (!result.ok) return ['GAMEPLAY_DEF_INVALID', result.errors.map(e => e.path + ' ' + e.message).join('；')];
  }
  return null;
}

module.exports = { toSchema, validateCall };
