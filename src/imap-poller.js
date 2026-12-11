const { ImapFlow } = require('imapflow');
const db = require('./db');
const { parseFieldNationEmail, isFieldNationEmail } = require('./email-parser');
const { evaluateGig } = require('./rules-engine');
const alerts = require('./alerts');
const obsidianLogger = require('./obsidian-logger');

let pollerInterval = null;
let isPolling = false;
let lastError = null;
let lastPollTime = null;
let pollCount = 0;

function getImapConfig() {
  const email = db.getConfig('email_address') || db.getConfig('yahoo_email');
  const appPassword = db.getConfig('email_app_password') || db.getConfig('yahoo_app_password');
  const provider = db.getConfig('email_provider') || 'auto';
  if (!email || !appPassword) return null;

  let host = 'imap.mail.yahoo.com';
  let port = 993;
  const domain = (email.split('@')[1] || '').toLowerCase();

  if (provider === 'gmail' || (provider === 'auto' && /^(gmail|googlemail)\.com$/.test(domain))) {
    host = 'imap.gmail.com';
  } else if (provider === 'outlook' || (provider === 'auto' && /^(outlook|hotmail|live)\.com$/.test(domain))) {
    host = 'outlook.office365.com';
  } else if (provider === 'yahoo' || (provider === 'auto' && /^(yahoo|ymail)\.com$/.test(domain))) {
    host = 'imap.mail.yahoo.com';
  } else if (provider === 'custom' || provider === 'auto') {
    const customHost = db.getConfig('imap_host');
    const customPort = Number(db.getConfig('imap_port'));
    if (customHost) host = customHost;
    if (customPort && Number.isFinite(customPort)) port = customPort;
  }

  return {
    host,
    port,
    secure: true,
    auth: {
      user: email,
      pass: db.decrypt(appPassword),
    },
    logger: false,
  };
}

async function testConnection() {
  const config = getImapConfig();
  if (!config) return { success: false, error: 'Email or app password not configured' };
  let client;
  try {
    client = new ImapFlow(config);
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    const status = await client.status('INBOX', { messages: true, unseen: true });
    lock.release();
    await client.logout();
    return {
      success: true,
      totalMessages: status.messages,
      unseenMessages: status.unseen,
    };
  } catch (e) {
    return { success: false, error: e.message };
  } finally {
    if (client) try { await client.logout(); } catch {}
  }
}

async function pollOnce() {
  if (isPolling) return { skipped: true, reason: 'already polling' };
  isPolling = true;
  lastError = null;

  const config = getImapConfig();
  if (!config) {
    isPolling = false;
    lastError = 'Not configured';
    return { error: 'Not configured' };
  }

  let client;
  let emailsFound = 0;
  let newGigs = 0;
  const errors = [];

  try {
    client = new ImapFlow(config);
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');

    try {
      // Search for unseen emails from Field Nation (last 7 days)
      const since = new Date();
      since.setDate(since.getDate() - 7);

      // Search for all recent unseen messages — we'll filter by sender in code
      const messages = [];
      for await (const msg of client.fetch(
        { seen: false, since },
        { envelope: true, source: true, uid: true }
      )) {
        messages.push(msg);
      }

      emailsFound = messages.length;

      for (const msg of messages) {
        try {
          const from = msg.envelope?.from?.[0] || {};
          const subject = msg.envelope?.subject || '';
          const fromAddr = from.address || '';

          if (!isFieldNationEmail(fromAddr, subject)) continue;

          // Get full HTML body
          const source = msg.source?.toString('utf-8') || '';
          // Extract HTML part (simple boundary split)
          let html = '';
          const htmlMatch = source.match(/Content-Type:\s*text\/html[\s\S]*?\r?\n\r?\n([\s\S]*?)(?:--[\w-]+|$)/i);
          if (htmlMatch) {
            html = htmlMatch[1];
            // Handle base64 encoding
            if (/Content-Transfer-Encoding:\s*base64/i.test(source)) {
              try { html = Buffer.from(html.replace(/\s/g, ''), 'base64').toString('utf-8'); } catch {}
            }
            // Handle quoted-printable
            if (/Content-Transfer-Encoding:\s*quoted-printable/i.test(source)) {
              html = html.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g,
                (_, hex) => String.fromCharCode(parseInt(hex, 16)));
            }
          }

          // Parse the email
          const gig = parseFieldNationEmail(html, subject);
          if (!gig.work_order_id) {
            // Generate a deterministic ID from subject + date to prevent duplicates
            const hash = require('crypto').createHash('md5')
              .update(subject + (msg.envelope?.date || '')).digest('hex').slice(0, 12);
            gig.work_order_id = `email-${hash}`;
          }

          // Dedup check
          if (db.gigExists(gig.work_order_id)) continue;

          // Score and filter
          const evaluated = evaluateGig(gig);

          // Insert
          const result = db.insertGig(evaluated);
          if (result.inserted) {
            newGigs++;

            // Update buyer intelligence
            if (gig.buyer_name && gig.pay_amount) {
              db.upsertBuyer(gig.buyer_name, gig.pay_amount);
            }

            // Send alert if score is high enough
            if (evaluated.filter_result === 'pass') {
              const rules = require('./rules-engine').getRules();
              if (evaluated.score >= rules.min_score_for_alert) {
                await alerts.sendAlert(evaluated);
                db.updateGig(evaluated.work_order_id, { alerted_at: new Date().toISOString() });
              }
            }

            // Log to Obsidian/Markdown
            obsidianLogger.logGig(evaluated);
          }

          // Mark as seen in IMAP
          try {
            await client.messageFlagsAdd(msg.uid, ['\\Seen'], { uid: true });
          } catch {}

        } catch (msgErr) {
          errors.push(`Message error: ${msgErr.message}`);
        }
      }
    } finally {
      lock.release();
    }

    await client.logout();
  } catch (e) {
    lastError = e.message;
    errors.push(e.message);
  } finally {
    isPolling = false;
    lastPollTime = new Date().toISOString();
    pollCount++;
    db.logPoll(emailsFound, newGigs, errors.length > 0 ? errors.join('; ') : null);
  }

  return { emailsFound, newGigs, errors: errors.length > 0 ? errors : null };
}

function start(intervalMs = 60000) {
  if (pollerInterval) return false;
  // Poll immediately, then on interval
  pollOnce().catch(() => {});
  pollerInterval = setInterval(() => pollOnce().catch(() => {}), intervalMs);
  return true;
}

function stop() {
  if (!pollerInterval) return false;
  clearInterval(pollerInterval);
  pollerInterval = null;
  return true;
}

function getStatus() {
  return {
    running: !!pollerInterval,
    isPolling,
    lastPollTime,
    lastError,
    pollCount,
  };
}

module.exports = { start, stop, pollOnce, testConnection, getStatus, getImapConfig };
