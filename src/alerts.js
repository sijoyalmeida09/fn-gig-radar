const db = require('./db');

async function sendAlert(gig) {
  const alertConfig = db.getConfig('alerts') || {};
  const results = [];

  // --- ntfy.sh (free, no account needed) ---
  if (alertConfig.ntfy_topic) {
    try {
      const title = `$${gig.pay_amount || '?'} ${gig.pay_type || ''} — ${gig.location_city || '?'}, ${gig.location_state || '?'}`;
      const body = [
        gig.title || 'New Field Nation gig',
        gig.buyer_name ? `Buyer: ${gig.buyer_name}` : '',
        gig.schedule_date ? `Date: ${gig.schedule_date}` : '',
        `Score: ${gig.score}/100`,
      ].filter(Boolean).join('\n');

      const resp = await fetch(`https://ntfy.sh/${alertConfig.ntfy_topic}`, {
        method: 'POST',
        headers: {
          'Title': title,
          'Priority': gig.score >= 80 ? 'high' : 'default',
          'Tags': gig.score >= 80 ? 'moneybag,zap' : 'briefcase',
          ...(gig.work_order_url ? { 'Click': gig.work_order_url } : {}),
        },
        body,
      });
      results.push({ channel: 'ntfy', success: resp.ok });
    } catch (e) {
      results.push({ channel: 'ntfy', success: false, error: e.message });
    }
  }

  // --- Telegram Bot ---
  if (alertConfig.telegram_bot_token && alertConfig.telegram_chat_id) {
    try {
      const text = [
        `🎯 *New Gig — Score ${gig.score}/100*`,
        `💰 $${gig.pay_amount || '?'} ${gig.pay_type || ''}`,
        `📍 ${gig.location_city || '?'}, ${gig.location_state || '?'}`,
        gig.buyer_name ? `🏢 ${gig.buyer_name}` : '',
        gig.schedule_date ? `📅 ${gig.schedule_date}` : '',
        gig.title ? `📋 ${gig.title}` : '',
        gig.work_order_url ? `[Open on Field Nation](${gig.work_order_url})` : '',
      ].filter(Boolean).join('\n');

      const resp = await fetch(
        `https://api.telegram.org/bot${alertConfig.telegram_bot_token}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: alertConfig.telegram_chat_id,
            text,
            parse_mode: 'Markdown',
            disable_web_page_preview: true,
          }),
        }
      );
      results.push({ channel: 'telegram', success: resp.ok });
    } catch (e) {
      results.push({ channel: 'telegram', success: false, error: e.message });
    }
  }

  // If nothing is configured, just log to console
  if (results.length === 0) {
    const line = `[ALERT] Score ${gig.score} | $${gig.pay_amount || '?'} | ${gig.location_city || '?'}, ${gig.location_state || '?'} | ${gig.title || 'Gig'}`;
    console.log(line);
    results.push({ channel: 'console', success: true });
  }

  return results;
}

async function testAlerts() {
  const testGig = {
    work_order_id: 'test-123',
    title: 'Test Gig — POS Install',
    pay_amount: 175,
    pay_type: 'fixed',
    location_city: 'Chicago',
    location_state: 'IL',
    buyer_name: 'Test Buyer Corp',
    schedule_date: new Date().toISOString().split('T')[0],
    score: 85,
    work_order_url: 'https://app.fieldnation.com/workorder/12345',
  };
  return sendAlert(testGig);
}

module.exports = { sendAlert, testAlerts };
