'use strict';

// 本地音色键是唯一可保存、跨世界传递的声音配置。
const profiles = new Set(['auto', 'off', 'cat', 'dog']);

exports.valid = value => profiles.has(value);
exports.fromWorld = value => value == null ? 'auto' : (profiles.has(value) ? value : 'off');
