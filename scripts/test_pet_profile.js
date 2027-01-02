'use strict';
// node --test scripts/test_pet_profile.js  无网络、无数据库、无真实照片。
const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const fs = require('node:fs/promises');
const motion = require('../public/js/petMotion');
process.env.CONFIG_ENCRYPTION_KEY = 'test-only-config';
process.env.LLM_CALL_LOG = '1';
process.env.AI_QUOTA_PER_HOUR = '100';

function substitute(name, exports) {
  const id = require.resolve(name);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}

const pet = {
  id: 'pet-id', user_id: 'user-id', uploader_username: 'private', name: '橘子',
  photos: [{ slot: 'front', thumb: '/front.webp', full: '/original.webp' }],
  pos_x: 500, pos_z: 500, owner_alias: '果园', appearance: '白底橘斑',
  status: 'ready', appearance_revision: '42'
};
const behavior = { motionVersion: 1, phaseType: 'gather', gather: { x: 0, z: 0 }, gatherRadius: 10 };
let saved, described, provider, responses, callLog, override, respond;
substitute('../src/database/db', {
  // 保留真实配置解析、凭据读写、请求构造和调用账本，只替换数据库与网络。
  pool: { async query(sql, params) {
    if (sql.includes('FROM system_config')) return { rows: override ?
      [{ config_key: 'llm_provider_pet_vision', config_value: override }] : [] };
    if (sql.includes('INSERT INTO ai_call_log')) {
      callLog.push(params);
      return { rowCount: 1 };
    }
    if (sql.includes('FROM ai_providers p')) {
      assert.match(sql, /WHERE p\.is_enabled = true/);
      return { rows: provider?.is_enabled ? [{
        ...provider, configs: provider.configs.map(c => ({
          ...c, has_value: !!c.value, value: c.is_sensitive ? '********' : c.value
        }))
      }] : [] };
    }
    assert.equal(params[0], provider.id);
    if (sql.includes('FROM ai_providers WHERE')) return { rows: [{ ...provider }] };
    assert.match(sql, /FROM ai_provider_configs/);
    return { rows: provider.configs.map(c => ({
      config_key: c.key, config_value: c.value, is_sensitive: c.is_sensitive
    })) };
  } },
  async query(sql, params) {
    if (sql.includes('UPDATE pet_profiles SET name=')) saved = params;
    if (sql.includes('UPDATE pet_profiles SET appearance=')) {
      assert.match(sql, /appearance_revision=\$4/);
      described = params;
      return { rowCount: Number(params[3] === pet.appearance_revision) };
    }
    if (sql.includes('hidden = false')) {
      assert.match(sql, /status IN \('building','ready'\)/);
      assert.match(sql, /origin_pet_id IS NULL OR id = ANY/);
      assert.deepEqual(params, [['visitor']]);
    }
    return { rows: [{ ...pet }] };
  }
});
substitute('../src/services/petVisitService', { activeIds: () => ['visitor'] });
substitute('../src/services/petBehaviorCycleService', { getBehaviorState: async () => behavior });
const encrypted = require('../src/services/aiProviderService').encrypt('test-vision-key');
const resolver = require('../src/services/llmProviderResolver');
const routes = require('../src/routes/pets');
const { describeIfRequested } = require('../src/services/petAppearance');
async function submitFixture() {
  const buffer = await sharp({ create: { width: 50, height: 40, channels: 3, background: '#efc' } }).png().toBuffer();
  return describeIfRequested({
    userId: pet.user_id, body: { auto_describe: 'true' },
    files: { slot_front: [{ buffer, originalname: 'secret-photo-name.png' }] }
  }, pet, 'test-dir');
}
function answer(content = '{"appearance":"耳朵和尾巴呈橘色。"}') {
  return Response.json({ choices: [{ message: { content } }], usage: { total_tokens: 10 } });
}
async function run(path, req = {}) {
  const route = routes.stack.find(item => item.route?.path === path).route;
  const res = {
    code: 200, headers: {},
    status(n) { this.code = n; return this; },
    set(k, v) { this.headers[k] = v; },
    json(body) { this.body = body; }, end() {}
  };
  await route.stack.at(-1).handle({
    params: { id: pet.id }, userId: pet.user_id, query: {}, headers: {}, ...req
  }, res);
  return res;
}

test.beforeEach(t => {
  responses = [];
  callLog = [];
  override = null;
  resolver.invalidate();
  pet.appearance_revision = '42';
  respond = () => answer();
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const request = { url, ...options, body: JSON.parse(options.body) };
    responses.push(request);
    return respond(request);
  });
  saved = described = null;
  provider = {
    id: 7, is_enabled: true, provider_type: 'chat', provider_name: 'test-service',
    configs: [{ key: 'api_key', value: encrypted, is_sensitive: true },
      { key: 'base_url', value: 'https://example.invalid/v1' }, { key: 'model', value: 'qwen-vl-plus' }]
  };
});

test('公开资料不暴露账号和完整照片，304 仍可校时，按实时位置过滤但保留锚点', async () => {
  const pos = motion.sample(motion.buildPlan([pet], behavior), pet.id, Date.now());
  const query = { x: pos.x, z: pos.z, r: 2 };
  const world = await run('/world', { query });
  const row = world.body.pets[0];
  assert.equal(row.pos_x, 500);
  assert.equal(row.owner_alias, '果园');
  assert.equal(row.appearance, '白底橘斑');
  assert.equal(row.photos[0].mid, row.photos[0].thumb);
  assert.doesNotMatch(JSON.stringify(row), /original|private|user-id|revision/);
  assert.equal(world.body.behavior.motionVersion, 1);
  const cached = await run('/world', { query, headers: { 'if-none-match': world.headers.ETag } });
  assert.equal(cached.code, 304);
  assert.ok(Number(cached.headers['X-Pet-Time']) >= Number(world.headers['X-Pet-Time']));
  const mine = await run('/mine', { query });
  assert.equal(mine.body.can_auto_describe, true);
  assert.equal(mine.body.pets[0].appearance, '白底橘斑');
  assert.deepEqual((await run('/mine', { query: { x: 500, z: 500, r: 2 } })).body.pets, []);
  assert.equal(responses.length, 0);
});

test('手工资料优先，空串可清空，不允许代他人上传或编辑超长文本', async () => {
  const body = { owner_alias: '  果园  ', appearance: '橘白猫', auto_describe: true };
  assert.equal((await run('/:id', { userId: 'someone', body })).code, 403);
  assert.equal((await run('/:id', { body: { owner_alias: '字'.repeat(21) } })).code, 400);
  assert.equal((await run('/:id', { body: { appearance: '字'.repeat(121) } })).code, 400);
  assert.equal(saved, null);
  assert.equal((await run('/:id', { body })).body.auto_describe_status, 'manual');
  assert.deepEqual(saved.slice(3, 6), ['果园', '橘白猫', true]);
  await run('/:id', { body: { owner_alias: '', appearance: '', auto_describe: 'false' } });
  assert.deepEqual(saved.slice(3, 6), ['', '', true]);
  assert.equal(responses.length, 0);
});

test('缺少配置或仅有文本模型仍可提交，保留原外貌', async () => {
  provider.configs[2].value = 'text-only';
  assert.equal((await run('/mine')).body.can_auto_describe, false);
  provider = null;
  const res = await run('/:id', { body: { auto_describe: true, owner_alias: '果园' } });
  assert.equal(res.body.success, true);
  assert.equal(res.body.auto_describe_status, 'unavailable');
  assert.equal(saved[4], null);
  assert.equal(responses.length, 0);
});

test('只按明确授权发送缩小且去元数据的正图，识别过期时不覆盖人工修改', async t => {
  const fixture = await sharp({ create: { width: 820, height: 400, channels: 3, background: '#abc' } })
    .withMetadata().jpeg().toBuffer();
  t.mock.method(fs, 'readFile', async file => {
    assert.ok(file.endsWith('front_mid.webp'));
    return fixture;
  });
  const body = { auto_describe: 'true', name: '不要传这个名字', owner_alias: '不要传这个称呼' };
  const res = await run('/:id', { body });
  assert.equal(res.body.auto_describe_status, 'generated');
  assert.equal(responses.length, 1);
  const call = responses[0];
  assert.equal(call.url, 'https://example.invalid/v1/chat/completions');
  assert.equal(call.method, 'POST');
  assert.equal(call.redirect, 'error');
  assert.equal(call.headers.Authorization, 'Bearer test-vision-key');
  assert.equal(call.body.model, 'qwen-vl-plus');
  assert.doesNotMatch(JSON.stringify(call.body), /不要传|user-id|pet-id|test-vision-key/);
  const messages = call.body.messages;
  assert.deepEqual(messages.map(m => m.role), ['system', 'user']);
  const url = messages[1].content.find(c => c.type === 'image_url').image_url.url;
  assert.match(url, /^data:image\/jpeg;base64,/);
  const meta = await sharp(Buffer.from(url.split(',')[1], 'base64')).metadata();
  assert.equal(meta.width, 512);
  assert.equal(meta.exif, undefined);
  assert.deepEqual(described, ['耳朵和尾巴呈橘色。', 'pet-id', 'user-id', '42']);
  assert.equal(callLog.length, 1);
  assert.equal(callLog[0][0], 'pet_vision');
  assert.equal(callLog[0][11], 10);
  assert.doesNotMatch(JSON.stringify(callLog), /不要传|user-id|pet-id|test-vision-key|image\/jpeg|耳朵/);
  respond = () => {
    pet.appearance_revision = '43';
    return answer('{"appearance":"过期结果"}');
  };
  assert.equal((await run('/:id', { body })).body.auto_describe_status, 'skipped');
});

test('旧版千问地址使用同域兼容接口。自定义视觉接入点只按管理员指定选择', async () => {
  provider.configs[1] = { key: 'endpoint', value: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/text-generation/generation' };
  assert.equal(await submitFixture(), 'generated');
  assert.equal(responses[0].url, 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
  provider.configs[1].value = 'https://example.invalid/ark/api/v3';
  provider.configs[2] = { key: 'endpoint_id', value: 'ep-custom' };
  assert.equal(await submitFixture(), 'unavailable');
  override = 'unconfigured';
  resolver.invalidate();
  assert.equal(await submitFixture(), 'unavailable');
  override = '7';
  resolver.invalidate();
  assert.equal(await submitFixture(), 'generated');
  assert.equal(responses[1].body.model, 'ep-custom');
  assert.equal(responses.length, 2);
  assert.doesNotMatch(JSON.stringify(responses), /secret-photo-name/);
});

test('传输失败、上游异常和重定向只调用一次，不在失败日志或玩家响应中夹带照片、密钥', async () => {
  const secret = 'test-vision-key : private-image-data';
  for (const simulate of [
    () => { throw new TypeError(secret); },
    () => Response.json({ error: { message: secret } }, { status: 503 }),
    () => new Response('', { status: 307, headers: { Location: 'https://away.invalid' } })
  ]) {
    respond = simulate;
    const n = responses.length;
    assert.equal(await submitFixture(), 'failed');
    assert.equal(responses.length, n + 1);
    assert.equal(responses[n].redirect, 'error');
    assert.equal(callLog[n][6], false);
    assert.doesNotMatch(JSON.stringify(callLog[n]), /test-vision-key|private-image-data|image\/jpeg|secret-photo/);
    assert.equal(described, null);
  }
});

test('兼容带围栏的 JSON，拒绝未知、超长、链接或含凭据的模型输出', async () => {
  for (const appearance of [null, '超'.repeat(121), 'https://example.invalid', 'test-vision-key']) {
    respond = () => answer(JSON.stringify({ appearance }));
    assert.equal(await submitFixture(), 'failed');
    assert.equal(described, null);
  }
  respond = () => answer('```json\n{"appearance":"橘白相间。"}\n```');
  assert.equal(await submitFixture(), 'generated');
  assert.equal(described[0], '橘白相间。');
});
