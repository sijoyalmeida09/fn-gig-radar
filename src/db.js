const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const DATA_DIR = process.env.FN_DATA_DIR || path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, 'fn-radar.db');
let db;

function getDb() {
  if (db) return db;
  db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS gigs (
      id TEXT PRIMARY KEY,
      work_order_id TEXT UNIQUE,
      title TEXT,
      pay_amount REAL,
      pay_type TEXT,
      location_city TEXT,
      location_state TEXT,
      location_zip TEXT,
      buyer_name TEXT,
      work_type TEXT,
      schedule_date TEXT,
      schedule_time TEXT,
      work_order_url TEXT,
      score INTEGER DEFAULT 0,
      status TEXT DEFAULT 'new',
      filter_result TEXT DEFAULT 'pending',
      filter_reason TEXT,
      raw_email_subject TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      alerted_at TEXT,
      logged_at TEXT
    );

    CREATE TABLE IF NOT EXISTS buyers (
      name TEXT PRIMARY KEY,
      avg_pay REAL DEFAULT 0,
      gig_count INTEGER DEFAULT 0,
      notes TEXT DEFAULT '',
      priority TEXT DEFAULT 'normal',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS config (
      key TEXT PRIMARY KEY,
      value TEXT
    );

    CREATE TABLE IF NOT EXISTS poll_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      polled_at TEXT DEFAULT (datetime('now')),
      emails_found INTEGER DEFAULT 0,
      new_gigs INTEGER DEFAULT 0,
      errors TEXT
    );
  `);
}

// --- Config ---
function getConfig(key) {
  const row = getDb().prepare('SELECT value FROM config WHERE key = ?').get(key);
  return row ? JSON.parse(row.value) : null;
}

function setConfig(key, value) {
  getDb().prepare(`
    INSERT INTO config (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, JSON.stringify(value));
}

function getAllConfig() {
  const rows = getDb().prepare('SELECT key, value FROM config').all();
  const cfg = {};
  for (const r of rows) {
    try { cfg[r.key] = JSON.parse(r.value); } catch { cfg[r.key] = r.value; }
  }
  return cfg;
}

// Simple encryption for stored credentials
const CIPHER_KEY_PATH = path.join(DATA_DIR, '.key');
function getCipherKey() {
  if (fs.existsSync(CIPHER_KEY_PATH)) {
    return fs.readFileSync(CIPHER_KEY_PATH, 'utf8').trim();
  }
  const key = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(CIPHER_KEY_PATH, key, { mode: 0o600 });
  return key;
}

function encrypt(text) {
  const key = Buffer.from(getCipherKey(), 'hex');
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  return iv.toString('hex') + ':' + encrypted;
}

function decrypt(text) {
  if (!text || !text.includes(':')) return text;
  const key = Buffer.from(getCipherKey(), 'hex');
  const [ivHex, encrypted] = text.split(':');
  const iv = Buffer.from(ivHex, 'hex');
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
  let decrypted = decipher.update(encrypted, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

// --- Gigs ---
function insertGig(gig) {
  const id = gig.work_order_id || crypto.randomUUID();
  try {
    getDb().prepare(`
      INSERT INTO gigs (id, work_order_id, title, pay_amount, pay_type,
        location_city, location_state, location_zip, buyer_name, work_type,
        schedule_date, schedule_time, work_order_url, score, status,
        filter_result, filter_reason, raw_email_subject)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, gig.work_order_id, gig.title, gig.pay_amount, gig.pay_type,
      gig.location_city, gig.location_state, gig.location_zip,
      gig.buyer_name, gig.work_type, gig.schedule_date, gig.schedule_time,
      gig.work_order_url, gig.score || 0, 'new',
      gig.filter_result || 'pending', gig.filter_reason || null,
      gig.raw_email_subject || null
    );
    return { inserted: true, id };
  } catch (e) {
    if (e.message.includes('UNIQUE')) return { inserted: false, id, reason: 'duplicate' };
    throw e;
  }
}

function gigExists(workOrderId) {
  const row = getDb().prepare('SELECT 1 FROM gigs WHERE work_order_id = ?').get(workOrderId);
  return !!row;
}

function getGigs(limit = 100, offset = 0, filter) {
  let where = '1=1';
  const params = [];
  if (filter === 'matched') { where += " AND filter_result = 'pass'"; }
  else if (filter === 'filtered') { where += " AND filter_result = 'fail'"; }
  return getDb().prepare(`
    SELECT * FROM gigs WHERE ${where}
    ORDER BY created_at DESC LIMIT ? OFFSET ?
  `).all(limit, offset);
}

function getGigStats() {
  return getDb().prepare(`
    SELECT
      COUNT(*) as total,
      SUM(CASE WHEN filter_result = 'pass' THEN 1 ELSE 0 END) as matched,
      SUM(CASE WHEN filter_result = 'fail' THEN 1 ELSE 0 END) as filtered,
      SUM(CASE WHEN status = 'new' THEN 1 ELSE 0 END) as unread,
      SUM(CASE WHEN alerted_at IS NOT NULL THEN 1 ELSE 0 END) as alerted,
      ROUND(AVG(pay_amount), 2) as avg_pay,
      MAX(created_at) as last_gig_at
    FROM gigs
  `).get();
}

function getTodayGigCount() {
  const row = getDb().prepare(`
    SELECT COUNT(*) as count FROM gigs
    WHERE created_at >= datetime('now', '-24 hours')
  `).get();
  return row ? row.count : 0;
}

function getEarningsStats() {
  return getDb().prepare(`
    SELECT
      SUM(CASE WHEN status = 'accepted' THEN COALESCE(pay_amount, 0) ELSE 0 END) as accepted_earnings,
      SUM(CASE WHEN status = 'accepted' THEN 1 ELSE 0 END) as accepted_count,
      SUM(CASE WHEN filter_result = 'pass' AND status = 'new' THEN 1 ELSE 0 END) as pending_count
    FROM gigs
  `).get();
}

function getAcceptedGigs() {
  return getDb().prepare(`
    SELECT * FROM gigs
    WHERE status = 'accepted'
    ORDER BY schedule_date ASC, schedule_time ASC, created_at DESC
  `).all();
}

function ensureApiKey() {
  let key = getConfig('radar_api_key');
  if (!key) {
    key = 'fnr_' + crypto.randomBytes(24).toString('hex');
    setConfig('radar_api_key', key);
  }
  return key;
}

function updateGig(workOrderId, fields) {
  const sets = Object.keys(fields).map(k => `${k} = ?`).join(', ');
  const vals = Object.values(fields);
  getDb().prepare(`UPDATE gigs SET ${sets}, updated_at = datetime('now') WHERE work_order_id = ?`)
    .run(...vals, workOrderId);
}

// --- Buyers ---
function upsertBuyer(name, payAmount) {
  getDb().prepare(`
    INSERT INTO buyers (name, avg_pay, gig_count)
    VALUES (?, ?, 1)
    ON CONFLICT(name) DO UPDATE SET
      avg_pay = (avg_pay * gig_count + ?) / (gig_count + 1),
      gig_count = gig_count + 1,
      updated_at = datetime('now')
  `).run(name, payAmount, payAmount);
}

function getBuyers() {
  return getDb().prepare('SELECT * FROM buyers ORDER BY gig_count DESC').all();
}

function updateBuyerNotes(name, notes, priority) {
  getDb().prepare(`
    UPDATE buyers SET notes = ?, priority = ?, updated_at = datetime('now')
    WHERE name = ?
  `).run(notes, priority, name);
}

// --- Poll log ---
function logPoll(emailsFound, newGigs, errors) {
  getDb().prepare(`INSERT INTO poll_log (emails_found, new_gigs, errors) VALUES (?, ?, ?)`)
    .run(emailsFound, newGigs, errors || null);
}

function getRecentPolls(limit = 20) {
  return getDb().prepare('SELECT * FROM poll_log ORDER BY polled_at DESC LIMIT ?').all(limit);
}

module.exports = {
  getDb, getConfig, setConfig, getAllConfig,
  encrypt, decrypt,
  insertGig, gigExists, getGigs, getGigStats, getTodayGigCount, getEarningsStats, getAcceptedGigs, ensureApiKey, updateGig,
  upsertBuyer, getBuyers, updateBuyerNotes,
  logPoll, getRecentPolls,
  DATA_DIR
};
