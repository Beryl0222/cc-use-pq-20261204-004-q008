
import assert from 'node:assert/strict';
import test from 'node:test';
import { runScenarioVerification } from '../src/lineage/verify-scenario.js';

// 端到端合成场景：谷口分裂再汇合、远侧缺站与补测重判、真实新生、同分不唯一、
// 两端追溯、证据缺口与重叠记账。该测试与 `npm run lineage:demo` 使用同一套核对。
test('valley-lineage 合成场景满足全部区域追查叙事核对', () => {
  const verification = runScenarioVerification();
  const failed = verification.checks.filter(check => !check.ok);
  assert.deepEqual(
    failed.map(check => `${check.id}: ${check.detail}`),
    [],
    '场景核对失败',
  );
  assert.equal(verification.ok, true);
  // 两轮补测重判都应产生缺口解决/证据增强记录。
  assert.equal(verification.reassessments[0].gapResolutions[0]?.resolved, true);
  assert.ok(verification.reassessments[1].linkChanges.some(change => change.addedStations.includes('PX')));
});
