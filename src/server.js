const express = require('express');
const path = require('path');
const db = require('./db');
const poller = require('./imap-poller');
const alerts = require('./alerts');
const obsidianLogger = require('./obsidian-logger');
const rulesEngine = require('./rules-engine');
const mockData = require('./mock-data');
const fnConnector = require('./fn-connector');
const localLlm = require('./local-llm');

const app = express();
const PORT = process.env.PORT || 3847;
const HOST = process.env.HOST || '127.0.0.1';

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

// ===================== HEALTH / STATUS =====================

app.get('/api/health', (req, res) => {
  res.json({ ok: true, uptime: process.uptime(), pid: process.pid });
});

app.get('/api/status', (req, res) => {
  const pollerStatus = poller.getStatus();
  const gigStats = db.getGigStats();
  const logStats = obsidianLogger.getLogStats();
  const configured = !!(
    (db.getConfig('email_address') || db.getConfig('yahoo_email')) &&
    (db.getConfig('email_app_password') || db.getConfig('yahoo_app_password'))
  );
  const recentPolls = db.getRecentPolls(5);
  res.json({
    configured,
    poller: pollerStatus,
    gigs: gigStats,
    earnings: db.getEarningsStats(),
    todayGigs: db.getTodayGigCount(),
    logs: logStats,
    recentPolls,
    uptime: process.uptime(),
  });
});

// ===================== ONBOARDING =====================

app.get('/api/config', (req, res) => {
  const cfg = db.getAllConfig();
  // Never send decrypted passwords to the frontend
  if (cfg.yahoo_app_password) cfg.yahoo_app_password = '••••••••';
  if (cfg.email_app_password) cfg.email_app_password = '••••••••';
  if (cfg.fn_password) cfg.fn_password = '••••••••';
  res.json(cfg);
});

async function handleSaveEmailConfig(req, res) {
  const { email, app_password, provider, imap_host, imap_port } = req.body;
  if (!email || !app_password) {
    return res.status(400).json({ error: 'Email and app password required' });
  }
  db.setConfig('email_address', email.trim());
  db.setConfig('email_app_password', db.encrypt(app_password));
  db.setConfig('email_provider', provider || 'auto');
  if (imap_host) db.setConfig('imap_host', imap_host.trim());
  if (imap_port) db.setConfig('imap_port', Number(imap_port) || 993);

  // Keep legacy keys in sync for backward compatibility
  db.setConfig('yahoo_email', email.trim());
  db.setConfig('yahoo_app_password', db.encrypt(app_password));

  const test = await poller.testConnection();
  res.json({ saved: true, test });
}

app.post('/api/config/email', handleSaveEmailConfig);
app.post('/api/config/yahoo', handleSaveEmailConfig);

app.post('/api/config/email/test', async (req, res) => {
  const result = await poller.testConnection();
  res.json(result);
});

app.post('/api/config/yahoo/test', async (req, res) => {
  const result = await poller.testConnection();
  res.json(result);
});

app.post('/api/config/rules', (req, res) => {
  const rules = req.body;
  db.setConfig('rules', rules);
  res.json({ saved: true, rules: rulesEngine.getRules() });
});

app.get('/api/config/rules', (req, res) => {
  res.json(rulesEngine.getRules());
});

app.post('/api/config/alerts', (req, res) => {
  const alertConfig = req.body;
  db.setConfig('alerts', alertConfig);
  res.json({ saved: true });
});

app.post('/api/config/obsidian', (req, res) => {
  const { path: obsPath } = req.body;
  db.setConfig('obsidian_path', obsPath || null);
  res.json({ saved: true, stats: obsidianLogger.getLogStats() });
});

app.get('/api/config/is-setup', (req, res) => {
  const email = db.getConfig('email_address') || db.getConfig('yahoo_email');
  const pass = db.getConfig('email_app_password') || db.getConfig('yahoo_app_password');
  const hasSetup = !!(email && pass);
  res.json({ isSetup: hasSetup });
});

app.get('/api/config/api-key', (req, res) => {
  res.json({ apiKey: db.ensureApiKey() });
});

app.post('/api/config/api-key/rotate', (req, res) => {
  const crypto = require('crypto');
  const key = 'fnr_' + crypto.randomBytes(24).toString('hex');
  db.setConfig('radar_api_key', key);
  res.json({ apiKey: key });
});

// ===================== POLLER CONTROLS =====================

app.post('/api/poller/start', (req, res) => {
  const interval = req.body.interval || 60000;
  const started = poller.start(interval);
  res.json({ started, status: poller.getStatus() });
});

app.post('/api/poller/stop', (req, res) => {
  const stopped = poller.stop();
  res.json({ stopped, status: poller.getStatus() });
});

app.post('/api/poller/poll-now', async (req, res) => {
  try {
    const result = await poller.pollOnce();
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ===================== GIGS =====================

app.get('/api/gigs', (req, res) => {
  const limit = parseInt(req.query.limit) || 100;
  const offset = parseInt(req.query.offset) || 0;
  const filter = req.query.filter || null;
  const gigs = db.getGigs(limit, offset, filter);
  const stats = db.getGigStats();
  res.json({ gigs, stats });
});

app.get('/api/gigs/stats', (req, res) => {
  res.json(db.getGigStats());
});

app.get('/api/gigs/stats/today', (req, res) => {
  res.json({ count: db.getTodayGigCount() });
});

app.post('/api/gigs/:workOrderId/accept', (req, res) => {
  db.updateGig(req.params.workOrderId, { status: 'accepted' });
  res.json({ accepted: true, work_order_id: req.params.workOrderId });
});

app.post('/api/gigs/:workOrderId/reject', (req, res) => {
  db.updateGig(req.params.workOrderId, { status: 'rejected' });
  res.json({ rejected: true, work_order_id: req.params.workOrderId });
});

app.post('/api/gigs/ingest', (req, res) => {
  const expectedKey = db.ensureApiKey();
  const authHeader = req.headers['authorization'] || '';
  const providedKey = req.headers['x-api-key'] || (authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '');
  if (!providedKey || providedKey !== expectedKey) {
    return res.status(401).json({ error: 'Invalid or missing API key' });
  }

  const payload = req.body || {};
  if (!payload.work_order_id) {
    return res.status(400).json({ error: 'work_order_id is required' });
  }

  const woId = String(payload.work_order_id);
  if (db.gigExists(woId)) {
    return res.json({ inserted: false, duplicate: true, work_order_id: woId });
  }

  const gig = {
    work_order_id: woId,
    title: payload.title || `Work Order ${woId}`,
    pay_amount: payload.pay_amount != null ? Number(payload.pay_amount) : null,
    pay_type: payload.pay_type || 'fixed',
    location_city: payload.location_city || null,
    location_state: payload.location_state || null,
    location_zip: payload.location_zip || null,
    buyer_name: payload.buyer_name || null,
    work_type: payload.work_type || null,
    schedule_date: payload.schedule_date || null,
    schedule_time: payload.schedule_time || null,
    work_order_url: payload.work_order_url || `https://app.fieldnation.com/workorders/${woId}`,
    raw_email_subject: payload.raw_email_subject || 'Webhook ingest',
  };

  const evalResult = rulesEngine.evaluateGig(gig);
  const rules = rulesEngine.getRules();
  const autoAccepted = !!(
    rules.auto_accept_enabled &&
    evalResult.filter_result === 'pass' &&
    evalResult.score >= (Number(rules.auto_accept_min_score) || 85)
  );

  const insertResult = db.insertGig({
    ...gig,
    score: evalResult.score,
    filter_result: evalResult.filter_result,
    filter_reason: evalResult.filter_reason,
    status: autoAccepted ? 'accepted' : 'new',
  });
  const inserted = !!(insertResult && insertResult.inserted);

  if (gig.buyer_name && gig.pay_amount) {
    db.upsertBuyer(gig.buyer_name, gig.pay_amount);
  }
  if (inserted) {
    obsidianLogger.logGig({ ...gig, ...evalResult });
  }

  res.json({
    inserted,
    duplicate: !inserted,
    auto_accepted: autoAccepted,
    score: evalResult.score,
    filter_result: evalResult.filter_result,
    filter_reason: evalResult.filter_reason,
  });
});

app.get('/api/schedule', (req, res) => {
  res.json({ gigs: db.getAcceptedGigs() });
});

// ===================== FIELD NATION CONNECTOR =====================

app.get('/api/fn/status', (req, res) => {
  res.json(fnConnector.getStatus());
});

app.post('/api/config/fn', (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: 'Field Nation email and password required' });
  }
  db.setConfig('fn_email', email.trim());
  db.setConfig('fn_password', db.encrypt(password));
  res.json({ saved: true, status: fnConnector.getStatus() });
});

app.post('/api/fn/request/:workOrderId', async (req, res) => {
  const url = `https://app.fieldnation.com/workorders/${encodeURIComponent(req.params.workOrderId)}`;
  const result = await fnConnector.requestWorkOrder(url);
  if (result.success) {
    db.updateGig(req.params.workOrderId, { status: 'accepted' });
  }
  res.json(result);
});

app.post('/api/fn/reset-breaker', (req, res) => {
  fnConnector.resetCircuitBreaker();
  res.json({ reset: true, status: fnConnector.getStatus() });
});

app.post('/api/fn/safety', (req, res) => {
  const { safeMode, quietHoursEnabled, maxDailyActions } = req.body || {};
  if (typeof safeMode === 'boolean') db.setConfig('fn_safe_mode', safeMode);
  if (typeof quietHoursEnabled === 'boolean') db.setConfig('fn_quiet_hours', quietHoursEnabled);
  if (maxDailyActions != null) {
    const capped = Math.min(fnConnector.HARD_MAX_DAILY_ACTIONS, Math.max(1, Number(maxDailyActions) || 20));
    db.setConfig('fn_max_daily_actions', capped);
  }
  res.json({ saved: true, status: fnConnector.getStatus() });
});

// ===================== OPTIONAL LOCAL LLM =====================

app.get('/api/llm/status', async (req, res) => {
  const config = localLlm.getLlmConfig();
  const ollama = await localLlm.checkOllama();
  res.json({ config, ollama });
});

app.post('/api/llm/config', (req, res) => {
  const { enabled, autoAcceptViaLlm, model, url } = req.body || {};
  if (typeof enabled === 'boolean') db.setConfig('llm_enabled', enabled);
  if (typeof autoAcceptViaLlm === 'boolean') db.setConfig('llm_auto_accept', autoAcceptViaLlm);
  if (model) db.setConfig('llm_model', String(model).trim());
  if (url) db.setConfig('llm_url', String(url).trim());
  res.json({ saved: true, config: localLlm.getLlmConfig() });
});

// ===================== BUYERS =====================

app.get('/api/buyers', (req, res) => {
  res.json(db.getBuyers());
});

app.post('/api/buyers/:name/notes', (req, res) => {
  const { notes, priority } = req.body;
  db.updateBuyerNotes(req.params.name, notes || '', priority || 'normal');
  res.json({ saved: true });
});

// ===================== ALERTS =====================

app.post('/api/alerts/test', async (req, res) => {
  const result = await alerts.testAlerts();
  res.json(result);
});

// ===================== MOCK DATA =====================

app.post('/api/mock/ingest', (req, res) => {
  const results = mockData.ingestMockGigs();
  res.json({ ingested: results });
});

// ===================== LOGS =====================

app.get('/api/logs', (req, res) => {
  res.json({
    polls: db.getRecentPolls(50),
    logStats: obsidianLogger.getLogStats(),
  });
});

// ===================== SPA FALLBACK =====================

app.get('/{*path}', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// ===================== START =====================

const server = app.listen(PORT, HOST, () => {
  console.log(`\n  ┌─────────────────────────────────────────┐`);
  console.log(`  │                                         │`);
  console.log(`  │   FN Gig Radar running on port ${PORT}    │`);
  console.log(`  │                                         │`);
  console.log(`  │   Dashboard: http://localhost:${PORT}      │`);
  console.log(`  │                                         │`);
  console.log(`  └─────────────────────────────────────────┘\n`);

  // Auto-open browser on first run if not configured
  const isSetup = (db.getConfig('email_address') || db.getConfig('yahoo_email')) &&
                  (db.getConfig('email_app_password') || db.getConfig('yahoo_app_password'));
  if (!isSetup) {
    console.log('  First run detected — opening setup wizard...\n');
    import('open').then(mod => mod.default(`http://localhost:${PORT}`)).catch(() => {});
  } else {
    // Auto-start poller if already configured
    console.log('  Configuration found — starting email poller...\n');
    poller.start();
  }
});

function shutdown() {
  poller.stop();
  server.close(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

module.exports = app;
