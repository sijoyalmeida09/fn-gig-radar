const fs = require('fs');
const path = require('path');
const db = require('./db');

function getLogDir() {
  const configured = db.getConfig('obsidian_path');
  return configured || path.join(db.DATA_DIR, 'gig-logs');
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function logGig(gig) {
  try {
    const baseDir = getLogDir();
    const now = new Date();
    const monthDir = path.join(baseDir, `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`);
    ensureDir(monthDir);

    const filename = `WO-${gig.work_order_id || 'unknown'}.md`;
    const filepath = path.join(monthDir, filename);

    // Don't overwrite existing logs
    if (fs.existsSync(filepath)) return filepath;

    const content = `---
work_order_id: "${gig.work_order_id || ''}"
title: "${(gig.title || '').replace(/"/g, '\\"')}"
pay_amount: ${gig.pay_amount || 0}
pay_type: "${gig.pay_type || ''}"
location: "${gig.location_city || ''}, ${gig.location_state || ''} ${gig.location_zip || ''}"
buyer: "${(gig.buyer_name || '').replace(/"/g, '\\"')}"
work_type: "${(gig.work_type || '').replace(/"/g, '\\"')}"
schedule_date: "${gig.schedule_date || ''}"
schedule_time: "${gig.schedule_time || ''}"
score: ${gig.score || 0}
filter_result: "${gig.filter_result || ''}"
filter_reason: "${(gig.filter_reason || '').replace(/"/g, '\\"')}"
status: "${gig.status || 'new'}"
created: "${now.toISOString()}"
---

# ${gig.title || `Work Order ${gig.work_order_id}`}

## Details

| Field | Value |
|-------|-------|
| Pay | $${gig.pay_amount || '?'} ${gig.pay_type || ''} |
| Location | ${gig.location_city || '?'}, ${gig.location_state || '?'} ${gig.location_zip || ''} |
| Buyer | ${gig.buyer_name || 'Unknown'} |
| Schedule | ${gig.schedule_date || '?'} ${gig.schedule_time || ''} |
| Score | ${gig.score || 0}/100 |
| Filter | ${gig.filter_result || '?'} ${gig.filter_reason ? '— ' + gig.filter_reason : ''} |

## Link

${gig.work_order_url ? `[Open on Field Nation](${gig.work_order_url})` : 'No link available'}

## Notes

_Add your notes here._

`;

    fs.writeFileSync(filepath, content);
    db.updateGig(gig.work_order_id, { logged_at: now.toISOString() });
    return filepath;
  } catch (e) {
    console.error('Obsidian logger error:', e.message);
    return null;
  }
}

function getLogStats() {
  const baseDir = getLogDir();
  if (!fs.existsSync(baseDir)) return { total: 0, path: baseDir };
  let total = 0;
  const months = fs.readdirSync(baseDir).filter(f =>
    fs.statSync(path.join(baseDir, f)).isDirectory()
  );
  for (const m of months) {
    total += fs.readdirSync(path.join(baseDir, m)).filter(f => f.endsWith('.md')).length;
  }
  return { total, path: baseDir, months: months.length };
}

module.exports = { logGig, getLogStats, getLogDir };
