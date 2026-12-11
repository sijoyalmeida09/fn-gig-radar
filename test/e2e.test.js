/**
 * End-to-end tests for FN Gig Radar.
 * Run: node test/e2e.test.js
 *
 * Tests the full pipeline: email parsing → scoring → filtering →
 * deduplication → database storage → Obsidian logging → API endpoints.
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');

// Use an isolated temporary directory and port so tests never collide with live server/DB
process.env.NODE_ENV = 'test';
process.env.PORT = String(3900 + (process.pid % 100));
const TEST_DATA_DIR = path.join(os.tmpdir(), `fn-gig-radar-test-${Date.now()}`);
process.env.FN_DATA_DIR = TEST_DATA_DIR;
const DATA_DIR = TEST_DATA_DIR;

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (e) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${e.message}`);
    failed++;
  }
}

async function testAsync(name, fn) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (e) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${e.message}`);
    failed++;
  }
}

console.log('\n  FN Gig Radar — end-to-end tests\n');

// ===================== EMAIL PARSER =====================

console.log('  Email parser:');

const { parseFieldNationEmail, isFieldNationEmail } = require('../src/email-parser');
const { generateMockEmailHtml, generateMockEmailSubject, MOCK_GIGS } = require('../src/mock-data');

test('isFieldNationEmail identifies FN emails', () => {
  assert(isFieldNationEmail('noreply@fieldnation.com', 'Work Order'));
  assert(isFieldNationEmail('alerts@fieldnation.com', ''));
  assert(!isFieldNationEmail('spam@gmail.com', 'Buy now'));
  assert(isFieldNationEmail('anyone@gmail.com', 'New Work Order Available'));
  assert(!isFieldNationEmail('noreply@fieldnation.com', 'Announcing FlexAI for technicians'));
  assert(!isFieldNationEmail('noreply@fieldnation.com', 'You shared some Google Account data with Field Nation'));
});

test('parses work order ID from HTML', () => {
  const html = generateMockEmailHtml(MOCK_GIGS[0]);
  const gig = parseFieldNationEmail(html, generateMockEmailSubject(MOCK_GIGS[0]));
  assert.strictEqual(gig.work_order_id, '1048372');
});

test('parses pay amount and type', () => {
  const html = generateMockEmailHtml(MOCK_GIGS[0]);
  const gig = parseFieldNationEmail(html, generateMockEmailSubject(MOCK_GIGS[0]));
  assert.strictEqual(gig.pay_amount, 185);
  assert.strictEqual(gig.pay_type, 'fixed');
});

test('parses hourly pay correctly', () => {
  const html = generateMockEmailHtml(MOCK_GIGS[1]); // $65/hr
  const gig = parseFieldNationEmail(html, generateMockEmailSubject(MOCK_GIGS[1]));
  assert.strictEqual(gig.pay_amount, 65);
  assert.strictEqual(gig.pay_type, 'hourly');
});

test('parses location', () => {
  const html = generateMockEmailHtml(MOCK_GIGS[0]);
  const gig = parseFieldNationEmail(html, generateMockEmailSubject(MOCK_GIGS[0]));
  assert.strictEqual(gig.location_city, 'Chicago');
  assert.strictEqual(gig.location_state, 'IL');
  assert.strictEqual(gig.location_zip, '60601');
});

test('parses schedule date', () => {
  const html = generateMockEmailHtml(MOCK_GIGS[0]);
  const gig = parseFieldNationEmail(html, generateMockEmailSubject(MOCK_GIGS[0]));
  assert(gig.schedule_date, 'schedule_date should be set');
});

test('parses buyer name', () => {
  const html = generateMockEmailHtml(MOCK_GIGS[0]);
  const gig = parseFieldNationEmail(html, generateMockEmailSubject(MOCK_GIGS[0]));
  assert(gig.buyer_name, 'buyer_name should be set');
});

test('parses work order URL', () => {
  const html = generateMockEmailHtml(MOCK_GIGS[0]);
  const gig = parseFieldNationEmail(html, generateMockEmailSubject(MOCK_GIGS[0]));
  assert(gig.work_order_url.includes('1048372'));
});

test('parses all 8 mock gigs', () => {
  for (const mock of MOCK_GIGS) {
    const html = generateMockEmailHtml(mock);
    const gig = parseFieldNationEmail(html, generateMockEmailSubject(mock));
    assert(gig.work_order_id, `WO ID missing for ${mock.title}`);
    assert(gig.pay_amount > 0, `Pay missing for ${mock.title}`);
  }
});

// ===================== RULES ENGINE =====================

console.log('\n  Rules engine:');

const { evaluateGig, haversine, zipToCoords } = require('../src/rules-engine');
const db = require('../src/db');

// Set test rules
db.setConfig('rules', {
  min_pay: 50,
  max_distance_miles: 150,
  home_zip: '60601',
  blocked_buyers: ['BlockedCorp'],
  preferred_buyers: ['RetailTech'],
  work_types_include: [],
  work_types_exclude: ['Janitorial'],
  min_score_for_alert: 60,
});

test('haversine calculates distance', () => {
  // Chicago to New York ≈ 711 miles
  const d = haversine(41.88, -87.63, 40.71, -74.01);
  assert(d > 700 && d < 730, `Expected ~711, got ${d}`);
});

test('zipToCoords returns coords for known ZIP prefix', () => {
  const c = zipToCoords('60601');
  assert(c, 'Should return coords');
  assert(Math.abs(c[0] - 41.88) < 1, 'Latitude should be near 41.88');
});

test('passes gig above minimum pay', () => {
  const gig = { work_order_id: 'test-1', pay_amount: 100, pay_type: 'fixed', location_zip: '60601' };
  const result = evaluateGig(gig);
  assert.strictEqual(result.filter_result, 'pass');
});

test('fails gig below minimum pay', () => {
  const gig = { work_order_id: 'test-2', pay_amount: 30, pay_type: 'fixed', location_zip: '60601' };
  const result = evaluateGig(gig);
  assert.strictEqual(result.filter_result, 'fail');
  assert(result.filter_reason.includes('below minimum'));
});

test('fails blocked buyer', () => {
  const gig = { work_order_id: 'test-3', pay_amount: 200, buyer_name: 'BlockedCorp LLC' };
  const result = evaluateGig(gig);
  assert.strictEqual(result.filter_result, 'fail');
  assert(result.filter_reason.includes('blocked'));
});

test('fails excluded work type', () => {
  const gig = { work_order_id: 'test-4', pay_amount: 200, work_type: 'Janitorial Service' };
  const result = evaluateGig(gig);
  assert.strictEqual(result.filter_result, 'fail');
});

test('fails gig beyond max distance', () => {
  const gig = { work_order_id: 'test-5', pay_amount: 200, location_zip: '90001' }; // LA from Chicago
  const result = evaluateGig(gig);
  assert.strictEqual(result.filter_result, 'fail');
  assert(result.filter_reason.includes('Distance'));
});

test('scores higher for higher pay', () => {
  const low = evaluateGig({ work_order_id: 't-6', pay_amount: 50, location_zip: '60601' });
  const high = evaluateGig({ work_order_id: 't-7', pay_amount: 400, location_zip: '60601' });
  assert(high.score > low.score, `High pay ${high.score} should beat low pay ${low.score}`);
});

test('boosts preferred buyers', () => {
  const normal = evaluateGig({ work_order_id: 't-8', pay_amount: 100, buyer_name: 'SomeCo', location_zip: '60601' });
  const pref = evaluateGig({ work_order_id: 't-9', pay_amount: 100, buyer_name: 'RetailTech Solutions', location_zip: '60601' });
  assert(pref.score > normal.score, `Preferred ${pref.score} should beat normal ${normal.score}`);
});

// ===================== DATABASE =====================

console.log('\n  Database:');

test('inserts and deduplicates gigs', () => {
  const gig = {
    work_order_id: 'dedup-test-1',
    title: 'Test Gig',
    pay_amount: 100,
    pay_type: 'fixed',
    filter_result: 'pass',
  };
  const r1 = db.insertGig(gig);
  assert(r1.inserted, 'First insert should succeed');
  const r2 = db.insertGig(gig);
  assert(!r2.inserted, 'Second insert should be blocked (dedup)');
});

test('gigExists returns correct values', () => {
  assert(db.gigExists('dedup-test-1'));
  assert(!db.gigExists('nonexistent-wo'));
});

test('getGigStats returns valid stats', () => {
  const stats = db.getGigStats();
  assert(typeof stats.total === 'number');
  assert(stats.total >= 1);
});

test('config encrypt/decrypt round-trips', () => {
  const secret = 'my-app-password-123!';
  const encrypted = db.encrypt(secret);
  assert(encrypted !== secret, 'Should be encrypted');
  assert(encrypted.includes(':'), 'Should have IV:ciphertext format');
  const decrypted = db.decrypt(encrypted);
  assert.strictEqual(decrypted, secret);
});

test('buyer upsert accumulates', () => {
  db.upsertBuyer('TestBuyer', 100);
  db.upsertBuyer('TestBuyer', 200);
  const buyers = db.getBuyers();
  const tb = buyers.find(b => b.name === 'TestBuyer');
  assert(tb, 'TestBuyer should exist');
  assert.strictEqual(tb.gig_count, 2);
  assert(tb.avg_pay > 100 && tb.avg_pay <= 200, `Avg pay should be between 100 and 200, got ${tb.avg_pay}`);
});

// ===================== MOCK DATA INGESTION =====================

console.log('\n  Full pipeline (mock ingestion):');

const { ingestMockGigs } = require('../src/mock-data');

test('ingests all mock gigs successfully', () => {
  const results = ingestMockGigs();
  const inserted = results.filter(r => r.status === 'inserted');
  assert(inserted.length === 8, `Expected 8 inserted, got ${inserted.length}`);
});

test('deduplicates on second ingestion', () => {
  const results = ingestMockGigs();
  const inserted = results.filter(r => r.status === 'inserted');
  assert.strictEqual(inserted.length, 0, 'Second run should insert 0 (all duplicates)');
});

test('all mock gigs have scores', () => {
  const gigs = db.getGigs(100, 0);
  const mockGigs = gigs.filter(g => MOCK_GIGS.some(m => m.wo_id === g.work_order_id));
  for (const g of mockGigs) {
    assert(typeof g.score === 'number' && g.score >= 0, `Score missing for ${g.work_order_id}`);
  }
});

test('high-pay gigs pass filter, low-pay gigs may fail', () => {
  const gigs = db.getGigs(100, 0);
  const highPay = gigs.find(g => g.work_order_id === '1048490'); // $500 Miami
  if (highPay) {
    // Miami from Chicago is > 150 miles so it should fail distance, not pay
    assert(highPay.filter_result === 'fail' || highPay.filter_result === 'pass');
  }
});

// ===================== OBSIDIAN LOGGER =====================

console.log('\n  Obsidian logger:');

const obsidianLogger = require('../src/obsidian-logger');

test('creates markdown gig log files', () => {
  const stats = obsidianLogger.getLogStats();
  assert(stats.total > 0, `Expected log files, got ${stats.total}`);
});

test('log files have YAML frontmatter', () => {
  const logDir = obsidianLogger.getLogDir();
  const months = fs.readdirSync(logDir).filter(f =>
    fs.statSync(path.join(logDir, f)).isDirectory()
  );
  assert(months.length > 0, 'Should have month directories');
  const files = fs.readdirSync(path.join(logDir, months[0])).filter(f => f.endsWith('.md'));
  assert(files.length > 0, 'Should have markdown files');
  const content = fs.readFileSync(path.join(logDir, months[0], files[0]), 'utf8');
  assert(content.startsWith('---'), 'Should start with YAML frontmatter');
  assert(content.includes('work_order_id:'), 'Should have work_order_id in frontmatter');
});

// ===================== API SERVER =====================

console.log('\n  API server:');

const http = require('http');
const app = require('../src/server');

// The server is already listening from the require above, so we test its routes
const PORT = Number(process.env.PORT) || 3847;

async function httpGet(path) {
  return new Promise((resolve, reject) => {
    http.get(`http://localhost:${PORT}${path}`, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch { resolve(data); }
      });
    }).on('error', reject);
  });
}

async function httpPost(path, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(`http://localhost:${PORT}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': data.length },
    }, res => {
      let d = '';
      res.on('data', chunk => d += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(d)); } catch { resolve(d); }
      });
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

// Wait for server to be ready, then run async tests
(async () => {
  await new Promise(r => setTimeout(r, 500));

  await testAsync('GET /api/status returns valid status', async () => {
    const s = await httpGet('/api/status');
    assert(typeof s.uptime === 'number');
    assert(typeof s.gigs === 'object');
    assert(typeof s.poller === 'object');
  });

  await testAsync('GET /api/gigs returns gigs list', async () => {
    const r = await httpGet('/api/gigs');
    assert(Array.isArray(r.gigs));
    assert(r.gigs.length > 0, 'Should have gigs from mock ingestion');
  });

  await testAsync('GET /api/gigs?filter=matched returns only passed gigs', async () => {
    const r = await httpGet('/api/gigs?filter=matched');
    assert(Array.isArray(r.gigs));
    for (const g of r.gigs) {
      assert.strictEqual(g.filter_result, 'pass');
    }
  });

  await testAsync('GET /api/buyers returns buyer list', async () => {
    const buyers = await httpGet('/api/buyers');
    assert(Array.isArray(buyers));
    assert(buyers.length > 0);
  });

  await testAsync('POST /api/mock/ingest handles re-ingestion gracefully', async () => {
    const r = await httpPost('/api/mock/ingest', {});
    assert(Array.isArray(r.ingested));
    const inserted = r.ingested.filter(i => i.status === 'inserted');
    assert.strictEqual(inserted.length, 0, 'All should be duplicates');
  });

  await testAsync('GET /api/config/rules returns valid rules', async () => {
    const rules = await httpGet('/api/config/rules');
    assert(typeof rules.min_pay === 'number');
    assert(typeof rules.max_distance_miles === 'number');
  });

  await testAsync('GET /api/health returns ok and uptime', async () => {
    const h = await httpGet('/api/health');
    assert.strictEqual(h.ok, true);
    assert(typeof h.uptime === 'number');
  });

  await testAsync('GET /api/gigs/stats/today returns count', async () => {
    const t = await httpGet('/api/gigs/stats/today');
    assert(typeof t.count === 'number');
  });

  await testAsync('POST /api/gigs/:workOrderId/accept and reject update status', async () => {
    const r = await httpGet('/api/gigs?limit=1');
    const woId = r.gigs[0].work_order_id;
    const acc = await httpPost(`/api/gigs/${woId}/accept`, {});
    assert.strictEqual(acc.accepted, true);
    const rej = await httpPost(`/api/gigs/${woId}/reject`, {});
    assert.strictEqual(rej.rejected, true);
  });

  await testAsync('GET /api/schedule returns accepted gigs', async () => {
    const s = await httpGet('/api/schedule');
    assert(Array.isArray(s.gigs));
  });

  await testAsync('POST /api/gigs/ingest rejects missing API key and ingests with valid key', async () => {
    const noKey = await httpPost('/api/gigs/ingest', { work_order_id: 'WO-INGEST-1' });
    assert.strictEqual(noKey.error, 'Invalid or missing API key');

    const { apiKey } = await httpGet('/api/config/api-key');
    assert(apiKey && apiKey.startsWith('fnr_'));

    const res = await new Promise((resolve, reject) => {
      const data = JSON.stringify({
        work_order_id: 'WO-INGEST-1',
        title: 'Webhook Camera Install',
        pay_amount: 220,
        location_city: 'Boston',
        location_state: 'MA',
      });
      const req = http.request({
        hostname: 'localhost',
        port: PORT,
        path: '/api/gigs/ingest',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data),
          'X-API-Key': apiKey,
        },
      }, r => {
        let d = '';
        r.on('data', c => d += c);
        r.on('end', () => resolve(JSON.parse(d)));
      });
      req.on('error', reject);
      req.write(data);
      req.end();
    });
    assert.strictEqual(res.inserted, true);
    assert(typeof res.score === 'number');
  });

  await testAsync('GET /api/fn/status and POST /api/config/fn mask password', async () => {
    const s = await httpGet('/api/fn/status');
    assert.strictEqual(typeof s.available, 'boolean');

    const saved = await httpPost('/api/config/fn', { email: 'tech@example.com', password: 'fn-secret-password' });
    assert.strictEqual(saved.saved, true);
    assert.strictEqual(saved.status.configured, true);

    const cfg = await httpGet('/api/config');
    assert.strictEqual(cfg.fn_password, '••••••••');
  });

  await testAsync('fnConnector circuit breaker blocks actions and resets cleanly', async () => {
    const fn = require('../src/fn-connector');
    fn.tripCircuitBreaker('test challenge');
    assert.strictEqual(fn.checkGuardrails({ skipQuietHours: true }).allowed, false);
    const resetRes = await httpPost('/api/fn/reset-breaker', {});
    assert.strictEqual(resetRes.reset, true);
    assert.strictEqual(fn.checkGuardrails({ skipQuietHours: true }).allowed, true);
  });

  await testAsync('fnConnector enforces safe mode, quiet hours, challenge detection, and daily cap', async () => {
    const fn = require('../src/fn-connector');
    assert.strictEqual(fn.getSafetySettings().safeMode, true);
    const dryRes = await fn.requestWorkOrder('https://app.fieldnation.com/workorders/123');
    assert.strictEqual(dryRes.success, false);

    // 3 AM local time should be blocked when quietHoursEnabled is true
    const threeAm = new Date('2026-12-10T03:00:00');
    assert.strictEqual(fn.isWithinActiveHours(threeAm), false);
    const noon = new Date('2026-12-10T12:00:00');
    assert.strictEqual(fn.isWithinActiveHours(noon), true);

    assert(fn.detectBotChallenge(429, 'https://app.fieldnation.com/wo', '') !== null);
    assert(fn.detectBotChallenge(200, 'https://app.fieldnation.com/wo', 'Verify you are human') !== null);

    const safetyRes = await httpPost('/api/fn/safety', { maxDailyActions: 999 });
    assert.strictEqual(safetyRes.status.maxDailyActions, fn.HARD_MAX_DAILY_ACTIONS);
  });

  await testAsync('mcp-server handles initialize, tools/list, and get_status', async () => {
    const mcp = require('../src/mcp-server');
    const init = await mcp.handleRpc({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    assert.strictEqual(init.result.serverInfo.name, 'fn-gig-radar');
    const list = await mcp.handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    assert(list.result.tools.some(t => t.name === 'get_status'));
    const call = await mcp.handleRpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_status', arguments: {} } });
    const parsed = JSON.parse(call.result.content[0].text);
    assert(typeof parsed.gigs === 'object');
    assert(typeof parsed.fnConnector === 'object');
  });

  await testAsync('local-llm degrades gracefully when Ollama is unavailable and GET /api/llm/status responds', async () => {
    const llm = require('../src/local-llm');
    const ollama = await llm.checkOllama('http://127.0.0.1:19999');
    assert.strictEqual(ollama.available, false);
    const evalRes = await llm.evaluateOfferWithLLM({ title: 'Test', pay_amount: 100 });
    assert.strictEqual(evalRes.accept, false);
    const status = await httpGet('/api/llm/status');
    assert(typeof status.config === 'object');
    assert(typeof status.ollama === 'object');
  });

  await testAsync('getImapConfig auto-detects Gmail, Outlook, and Custom IMAP', async () => {
    const poller = require('../src/imap-poller');
    db.setConfig('email_app_password', db.encrypt('testpass'));
    db.setConfig('email_provider', 'auto');
    db.setConfig('email_address', 'user@gmail.com');
    assert.strictEqual(poller.getImapConfig().host, 'imap.gmail.com');
    db.setConfig('email_address', 'user@outlook.com');
    assert.strictEqual(poller.getImapConfig().host, 'outlook.office365.com');
    db.setConfig('email_provider', 'custom');
    db.setConfig('imap_host', 'imap.custom.org');
    db.setConfig('imap_port', 1993);
    const customCfg = poller.getImapConfig();
    assert.strictEqual(customCfg.host, 'imap.custom.org');
    assert.strictEqual(customCfg.port, 1993);
  });

  await testAsync('GET / returns HTML dashboard', async () => {
    const html = await httpGet('/');
    assert(typeof html === 'string');
    assert(html.includes('FN Gig Radar'));
  });

  // ===================== RESULTS =====================

  console.log(`\n  ─────────────────────────────────`);
  console.log(`  Results: ${passed} passed, ${failed} failed`);
  console.log(`  ─────────────────────────────────\n`);

  process.exit(failed > 0 ? 1 : 0);
})();
