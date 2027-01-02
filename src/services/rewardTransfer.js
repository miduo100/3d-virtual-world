'use strict';

// 身份从本次已验证的会话传到领奖事务。禁止根据用户最近去过的世界猜测目的地。
const { getHome } = require('./federatedHome');
const { problem } = require('./worldEntry');
const delivery = require('./homeDelivery');

function from(req) {
  const home = getHome(req);
  if (!home) return null;
  if (!home.grant) throw problem('HOME_AUTH_REQUIRED', '请重新从家园出发后领取', 403);
  return { userId: req.sceneUser?.id || req.user.userId, home };
}

// 普通奖励用本地库存 UUID 作投递号，怪物沿用原有 drop.id。
// 写入和本地背包同一事务，防止只领到一边后无法补发。
async function stage(client, transfer, userId, inventoryId, code) {
  if (!transfer) return;
  if (!inventoryId || !code?.id || !transfer.home?.grant || userId !== transfer.userId || transfer.id) {
    throw problem('HOME_MISMATCH', '奖励与当前家园身份不匹配', 403);
  }
  await delivery.enqueue(client, { id: inventoryId, code_id: code.id }, userId, transfer.home, code);
  transfer.id = inventoryId;
}

// 先提交再联网。即使这次网络调用失败，后台任务也能在玩家离开后补发。
async function send(transfer) {
  if (!transfer?.id) return {};
  const receipt = await delivery.deliver(transfer.id).catch(() => null);
  return { pending: !receipt, sentHome: !!receipt };
}

module.exports = { from, stage, send };
