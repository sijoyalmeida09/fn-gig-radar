const fs = require('fs');
const path = require('path');
const db = require('./db');

const COOKIES_PATH = path.join(db.DATA_DIR, 'fn-cookies.json');
const SECURITY_LOG_PATH = path.join(db.DATA_DIR, 'fn-security.log');
const MIN_COOLDOWN_MS = 120 * 1000; // 2 minutes minimum
const MAX_COOLDOWN_MS = 240 * 1000; // up to 4 minutes randomized jitter
const DEFAULT_MAX_DAILY_ACTIONS = 20;
const HARD_MAX_DAILY_ACTIONS = 30;
const MAX_DAILY_LOGINS = 3;

let lastActionTs = 0;
let currentCooldownMs = MIN_COOLDOWN_MS;
let isBrowserBusy = false;

function auditSecurity(event, detail = '') {
  try {
    const line = `${new Date().toISOString()} [${event}] ${String(detail).replace(/[\r\n]+/g, ' ')}\n`;
    if (fs.existsSync(SECURITY_LOG_PATH) && fs.statSync(SECURITY_LOG_PATH).size > 512 * 1024) {
      const prev = fs.readFileSync(SECURITY_LOG_PATH, 'utf8');
      fs.writeFileSync(SECURITY_LOG_PATH, prev.slice(Math.floor(prev.length / 2)));
    }
    fs.appendFileSync(SECURITY_LOG_PATH, line);
  } catch {}
}

function getRecentAudit(limit = 15) {
  try {
    if (!fs.existsSync(SECURITY_LOG_PATH)) return [];
    const lines = fs.readFileSync(SECURITY_LOG_PATH, 'utf8').trim().split('\n').filter(Boolean);
    return lines.slice(-limit).reverse();
  } catch {
    return [];
  }
}

function humanDelay(minMs = 1200, maxMs = 3500) {
  const ms = Math.floor(minMs + Math.random() * (maxMs - minMs));
  return new Promise(r => setTimeout(r, ms));
}

async function humanType(page, selector, text) {
  await page.click(selector);
  await humanDelay(250, 600);
  for (const ch of text) {
    await page.keyboard.type(ch, { delay: Math.floor(45 + Math.random() * 85) });
  }
}

function getDailyCounter(key) {
  const today = new Date().toISOString().slice(0, 10);
  const state = db.getConfig(key) || { date: today, count: 0 };
  return state.date === today ? state.count : 0;
}

function incrementDailyCounter(key) {
  const today = new Date().toISOString().slice(0, 10);
  const count = getDailyCounter(key) + 1;
  db.setConfig(key, { date: today, count });
  return count;
}

function getSafetySettings() {
  const safeMode = db.getConfig('fn_safe_mode');
  const quietHours = db.getConfig('fn_quiet_hours');
  const maxDaily = Number(db.getConfig('fn_max_daily_actions'));
  return {
    safeMode: safeMode === null ? true : !!safeMode,
    quietHoursEnabled: quietHours === null ? true : !!quietHours,
    startHour: Number(db.getConfig('fn_active_start_hour') ?? 6),
    endHour: Number(db.getConfig('fn_active_end_hour') ?? 23),
    maxDailyActions: Math.min(
      HARD_MAX_DAILY_ACTIONS,
      Math.max(1, Number.isFinite(maxDaily) && maxDaily > 0 ? maxDaily : DEFAULT_MAX_DAILY_ACTIONS)
    ),
  };
}

function isWithinActiveHours(nowDate = new Date()) {
  const { quietHoursEnabled, startHour, endHour } = getSafetySettings();
  if (!quietHoursEnabled) return true;
  const h = nowDate.getHours();
  if (startHour <= endHour) return h >= startHour && h < endHour;
  return h >= startHour || h < endHour;
}

function checkGuardrails(opts = {}) {
  if (isBrowserBusy) {
    return { allowed: false, reason: 'Another Field Nation browser session is already active' };
  }
  if (db.getConfig('fn_circuit_open')) {
    return { allowed: false, reason: `Circuit breaker open: ${db.getConfig('fn_circuit_reason') || 'manual reset required'}` };
  }
  if (!opts.skipQuietHours && !isWithinActiveHours(opts.now)) {
    const { startHour, endHour } = getSafetySettings();
    return { allowed: false, reason: `Quiet hours active (allowed ${startHour}:00–${endHour}:00 local time)` };
  }
  const now = Date.now();
  if (lastActionTs && now - lastActionTs < currentCooldownMs) {
    const waitSec = Math.ceil((currentCooldownMs - (now - lastActionTs)) / 1000);
    return { allowed: false, reason: `Jittered cooldown active (${waitSec}s remaining) to prevent rate-limit flags` };
  }
  const { maxDailyActions } = getSafetySettings();
  if (getDailyCounter('fn_daily_actions') >= maxDailyActions) {
    return { allowed: false, reason: `Daily action cap (${maxDailyActions}) reached` };
  }
  if (opts.isLogin && getDailyCounter('fn_daily_logins') >= MAX_DAILY_LOGINS) {
    return { allowed: false, reason: `Daily login cap (${MAX_DAILY_LOGINS}) reached — avoid credential lockouts` };
  }
  return { allowed: true };
}

function recordActionCooldown() {
  lastActionTs = Date.now();
  currentCooldownMs = Math.floor(MIN_COOLDOWN_MS + Math.random() * (MAX_COOLDOWN_MS - MIN_COOLDOWN_MS));
}

function tripCircuitBreaker(reason) {
  db.setConfig('fn_circuit_open', true);
  db.setConfig('fn_circuit_reason', reason);
  auditSecurity('CIRCUIT_TRIPPED', reason);
}

function resetCircuitBreaker() {
  db.setConfig('fn_circuit_open', false);
  db.setConfig('fn_circuit_reason', null);
  auditSecurity('CIRCUIT_RESET', 'Manual reset by user');
}

function detectBotChallenge(status, url, bodyText = '') {
  if ([401, 403, 429, 503].includes(status)) {
    return `HTTP ${status} anti-bot/rate-limit response`;
  }
  if (/captcha|challenge|verify|suspended|blocked/i.test(url || '')) {
    return `Suspicious redirect to ${url}`;
  }
  if (/verify you are human|cf-browser-verification|unusual activity|account (?:has been )?suspended|two-factor|one-time passcode/i.test(bodyText || '')) {
    return 'Challenge / verification / suspension prompt detected on page';
  }
  return null;
}

function detectEngine() {
  for (const pkg of ['rebrowser-playwright', 'playwright', 'puppeteer']) {
    try {
      require.resolve(pkg);
      return pkg;
    } catch {}
  }
  return null;
}

function isAvailable() {
  return detectEngine() !== null;
}

function getStatus() {
  const safety = getSafetySettings();
  const remainingCooldownSec = lastActionTs
    ? Math.max(0, Math.ceil((currentCooldownMs - (Date.now() - lastActionTs)) / 1000))
    : 0;
  return {
    available: isAvailable(),
    engine: detectEngine(),
    configured: !!(db.getConfig('fn_email') && db.getConfig('fn_password')),
    hasCookies: fs.existsSync(COOKIES_PATH),
    circuitOpen: !!db.getConfig('fn_circuit_open'),
    circuitReason: db.getConfig('fn_circuit_reason') || null,
    safeMode: safety.safeMode,
    quietHoursEnabled: safety.quietHoursEnabled,
    activeHours: `${safety.startHour}:00–${safety.endHour}:00`,
    dailyActions: getDailyCounter('fn_daily_actions'),
    maxDailyActions: safety.maxDailyActions,
    dailyLogins: getDailyCounter('fn_daily_logins'),
    maxDailyLogins: MAX_DAILY_LOGINS,
    cooldownRemainingSec: remainingCooldownSec,
    recentAudit: getRecentAudit(10),
  };
}

async function launchStealthBrowser() {
  const engine = detectEngine();
  if (!engine) {
    throw new Error('No headless browser engine installed. Run: npm install rebrowser-playwright');
  }
  const launchArgs = [
    '--no-sandbox',
    '--disable-blink-features=AutomationControlled',
    '--disable-dev-shm-usage',
  ];
  if (engine === 'puppeteer') {
    const puppeteer = require('puppeteer');
    const browser = await puppeteer.launch({ headless: 'new', args: launchArgs });
    return { engine, browser };
  }
  const pw = require(engine);
  const browser = await pw.chromium.launch({ headless: true, args: launchArgs });
  return { engine, browser };
}

function saveSecureCookies(data) {
  fs.writeFileSync(COOKIES_PATH, JSON.stringify(data), { mode: 0o600 });
  if (process.platform !== 'win32') {
    try { fs.chmodSync(COOKIES_PATH, 0o600); } catch {}
  }
}

async function createStealthContext(browser, engine) {
  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  const stealthInit = () => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });
    if (!window.chrome) window.chrome = { runtime: {} };
  };

  if (engine === 'puppeteer') {
    const page = await browser.newPage();
    await page.setUserAgent(ua);
    await page.setViewport({ width: 1366, height: 768 });
    await page.evaluateOnNewDocument(stealthInit);
    if (fs.existsSync(COOKIES_PATH)) {
      try {
        const cookies = JSON.parse(fs.readFileSync(COOKIES_PATH, 'utf8'));
        if (Array.isArray(cookies)) await page.setCookie(...cookies);
      } catch {}
    }
    return { context: null, page };
  }

  const contextOpts = {
    userAgent: ua,
    viewport: { width: 1366, height: 768 },
    locale: 'en-US',
  };
  if (fs.existsSync(COOKIES_PATH)) {
    try { contextOpts.storageState = COOKIES_PATH; } catch {}
  }
  const context = await browser.newContext(contextOpts);
  await context.addInitScript(stealthInit);
  const page = await context.newPage();
  return { context, page };
}

async function login() {
  const guard = checkGuardrails({ isLogin: true, skipQuietHours: true });
  if (!guard.allowed) {
    auditSecurity('LOGIN_BLOCKED', guard.reason);
    return { success: false, blocked: true, error: guard.reason };
  }
  const email = db.getConfig('fn_email');
  const encPass = db.getConfig('fn_password');
  if (!email || !encPass) {
    return { success: false, error: 'Field Nation credentials not configured' };
  }
  if (!isAvailable()) {
    return { success: false, error: 'Headless browser not installed (npm install rebrowser-playwright)' };
  }

  isBrowserBusy = true;
  recordActionCooldown();
  incrementDailyCounter('fn_daily_logins');
  auditSecurity('LOGIN_ATTEMPT', 'Initiating guarded Field Nation login');

  const password = db.decrypt(encPass);
  const { engine, browser } = await launchStealthBrowser();
  try {
    const { context, page } = await createStealthContext(browser, engine);
    await humanDelay(1000, 2200);
    const resp = await page.goto('https://app.fieldnation.com/login', { waitUntil: 'domcontentloaded', timeout: 30000 });
    const status = resp ? resp.status() : 200;
    const bodyText = await page.evaluate(() => document.body?.innerText?.slice(0, 4000) || '').catch(() => '');
    const challenge = detectBotChallenge(status, page.url(), bodyText);
    if (challenge) {
      tripCircuitBreaker(challenge);
      return { success: false, blocked: true, error: challenge };
    }

    await humanType(page, 'input[type="email"], input[name="username"]', email);
    await humanDelay(400, 900);
    await humanType(page, 'input[type="password"]', password);
    await humanDelay(500, 1100);
    await page.click('button[type="submit"]');
    await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});

    const postText = await page.evaluate(() => document.body?.innerText?.slice(0, 4000) || '').catch(() => '');
    const postChallenge = detectBotChallenge(200, page.url(), postText);
    if (postChallenge || /\/login/i.test(page.url())) {
      tripCircuitBreaker(postChallenge || 'Login failed or MFA/verification required');
      return { success: false, blocked: true, error: postChallenge || 'Login did not complete; circuit breaker tripped' };
    }

    if (context) {
      await context.storageState({ path: COOKIES_PATH });
      if (process.platform !== 'win32') try { fs.chmodSync(COOKIES_PATH, 0o600); } catch {}
    } else {
      saveSecureCookies(await page.cookies());
    }
    auditSecurity('LOGIN_SUCCESS', 'Session cookies saved securely');
    return { success: true };
  } catch (e) {
    auditSecurity('LOGIN_ERROR', e.message);
    return { success: false, error: e.message };
  } finally {
    isBrowserBusy = false;
    await browser.close();
  }
}

async function requestWorkOrder(url) {
  const { safeMode } = getSafetySettings();
  const guard = checkGuardrails();
  if (!guard.allowed) {
    auditSecurity('REQUEST_BLOCKED', `${url} -> ${guard.reason}`);
    return { success: false, blocked: true, error: guard.reason };
  }
  if (safeMode) {
    auditSecurity('DRY_RUN', `Safe Mode blocked live click for ${url}`);
    return {
      success: false,
      dryRun: true,
      error: 'Safe Mode is ON (dry-run only). Disable Safe Mode in settings only if you explicitly want live clicks.',
    };
  }
  if (!isAvailable()) {
    return { success: false, error: 'Headless browser not installed (npm install rebrowser-playwright)' };
  }

  isBrowserBusy = true;
  recordActionCooldown();
  const { engine, browser } = await launchStealthBrowser();
  try {
    const { page } = await createStealthContext(browser, engine);
    await humanDelay(1200, 2800);
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    const status = resp ? resp.status() : 200;
    const currentUrl = page.url();
    const bodyText = await page.evaluate(() => document.body?.innerText?.slice(0, 4000) || '').catch(() => '');
    const challenge = detectBotChallenge(status, currentUrl, bodyText) || (/\/login/i.test(currentUrl) ? 'Redirected to login' : null);
    if (challenge) {
      tripCircuitBreaker(`${challenge} at ${currentUrl}`);
      return { success: false, blocked: true, error: `Circuit breaker tripped: ${challenge}` };
    }
    await humanDelay(1800, 4000);
    // Selector may need updating if Field Nation changes their UI
    const reqBtn = await page.$('button:has-text("Request"), button:has-text("Accept")');
    if (!reqBtn) {
      auditSecurity('REQUEST_MISS', `Button not found on ${url}`);
      return { success: false, error: 'Request/Accept button not found (login or manual check required)' };
    }
    await reqBtn.click();
    incrementDailyCounter('fn_daily_actions');
    auditSecurity('REQUEST_SENT', url);
    return { success: true, url };
  } catch (e) {
    auditSecurity('REQUEST_ERROR', e.message);
    return { success: false, error: e.message };
  } finally {
    isBrowserBusy = false;
    await browser.close();
  }
}

module.exports = {
  detectEngine,
  isAvailable,
  getStatus,
  getSafetySettings,
  isWithinActiveHours,
  detectBotChallenge,
  login,
  requestWorkOrder,
  checkGuardrails,
  tripCircuitBreaker,
  resetCircuitBreaker,
  HARD_MAX_DAILY_ACTIONS,
};
