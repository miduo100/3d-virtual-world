// 独立处理大型模型。配置在主线程读取，Worker 不需要数据库连接。
const { parentPort, workerData } = require('worker_threads');
const { _generatePrepared } = require('./modelLod');

_generatePrepared(workerData).then(result => parentPort.postMessage(result));
