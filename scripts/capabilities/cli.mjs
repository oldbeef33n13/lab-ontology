import { readFileSync } from 'node:fs';
import { openCapabilities } from './runtime.mjs';

// 无数据库的发现和预检入口。请求来自标准输入，结果供模型工具或人工审阅。
const api = await openCapabilities({ model: process.env.IC_MODEL || 'dist/ic-model.wasm' });
try {
  const input = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  const report = input.method ? api.request(input.method, input)
    : input.discover ? api.discover(input.discover) : api.check(input);
  console.log(JSON.stringify(report, null, 2));
  if (report.status === 'Blocked') process.exitCode = 1;
} finally {
  await api.close();
}
