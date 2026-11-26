import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { advertise, discover } from '../server/discovery.js';

test('UDP 发现能够找到服务实例并按实例 ID 去重', async t => {
  const id = randomUUID();
  const stop = advertise(id, 4310);
  t.after(stop);
  const services = await discover(800);
  const matching = services.filter(service => service.id === id);
  assert.equal(matching.length, 1);
  assert.match(matching[0].url, /^http:\/\/[0-9.]+:4310$/);
});
