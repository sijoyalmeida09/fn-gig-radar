/**
 * Generates realistic mock Field Nation gig notification emails
 * for testing without waiting for live gigs.
 */

const MOCK_GIGS = [
  {
    wo_id: '1048372',
    title: 'POS System Install',
    pay: 185, pay_type: 'Fixed',
    city: 'Chicago', state: 'IL', zip: '60601',
    buyer: 'RetailTech Solutions',
    date: '2026-12-15', time: '9:00 AM - 1:00 PM',
    type: 'POS Install',
  },
  {
    wo_id: '1048399',
    title: 'Network Switch Replacement',
    pay: 65, pay_type: '/hr',
    city: 'Boston', state: 'MA', zip: '02101',
    buyer: 'NetServ Pro',
    date: '2026-12-11', time: '8:00 AM - 5:00 PM',
    type: 'Networking',
  },
  {
    wo_id: '1048415',
    title: 'Digital Signage Setup',
    pay: 225, pay_type: 'Fixed',
    city: 'New York', state: 'NY', zip: '10001',
    buyer: 'SignageWorld Inc',
    date: '2026-12-16', time: '10:00 AM - 3:00 PM',
    type: 'AV Install',
  },
  {
    wo_id: '1048430',
    title: 'Printer Fleet Deployment',
    pay: 45, pay_type: '/hr',
    city: 'Los Angeles', state: 'CA', zip: '90001',
    buyer: 'QuickPrint Corp',
    date: '2026-12-20', time: '7:00 AM - 12:00 PM',
    type: 'Printer Setup',
  },
  {
    wo_id: '1048442',
    title: 'Emergency Cabling Run',
    pay: 350, pay_type: 'Fixed',
    city: 'Denver', state: 'CO', zip: '80201',
    buyer: 'CableMasters LLC',
    date: '2026-12-10', time: '6:00 AM - 2:00 PM',
    type: 'Low Voltage',
  },
  {
    wo_id: '1048460',
    title: 'Wireless AP Survey & Install',
    pay: 75, pay_type: '/hr',
    city: 'Seattle', state: 'WA', zip: '98101',
    buyer: 'CloudNet Services',
    date: '2026-12-18', time: '9:00 AM - 5:00 PM',
    type: 'Networking',
  },
  {
    wo_id: '1048478',
    title: 'Server Rack Mount',
    pay: 150, pay_type: 'Fixed',
    city: 'Phoenix', state: 'AZ', zip: '85201',
    buyer: 'DataCenter West',
    date: '2026-12-12', time: '8:00 AM - 12:00 PM',
    type: 'Server Install',
  },
  {
    wo_id: '1048490',
    title: 'Security Camera Install (8 cams)',
    pay: 500, pay_type: 'Fixed',
    city: 'Miami', state: 'FL', zip: '33101',
    buyer: 'SecureView Partners',
    date: '2026-12-14', time: '7:00 AM - 4:00 PM',
    type: 'Security Install',
  },
];

function generateMockEmailHtml(gig) {
  return `<!DOCTYPE html>
<html>
<body style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
  <div style="background: #1a73e8; color: white; padding: 20px; text-align: center;">
    <h1 style="margin: 0; font-size: 20px;">Field Nation</h1>
  </div>
  <div style="padding: 20px;">
    <h2>New Work Order Available</h2>
    <p>A new work order matching your skills is available.</p>

    <table style="width: 100%; border-collapse: collapse; margin: 15px 0;">
      <tr>
        <td style="padding: 8px; border-bottom: 1px solid #eee;"><strong>Work Order</strong></td>
        <td style="padding: 8px; border-bottom: 1px solid #eee;">#${gig.wo_id}</td>
      </tr>
      <tr>
        <td style="padding: 8px; border-bottom: 1px solid #eee;"><strong>Type</strong></td>
        <td style="padding: 8px; border-bottom: 1px solid #eee;">${gig.type}</td>
      </tr>
      <tr>
        <td style="padding: 8px; border-bottom: 1px solid #eee;"><strong>Pay</strong></td>
        <td style="padding: 8px; border-bottom: 1px solid #eee;">$${gig.pay}.00 ${gig.pay_type}</td>
      </tr>
      <tr>
        <td style="padding: 8px; border-bottom: 1px solid #eee;"><strong>Location</strong></td>
        <td style="padding: 8px; border-bottom: 1px solid #eee;">${gig.city}, ${gig.state} ${gig.zip}</td>
      </tr>
      <tr>
        <td style="padding: 8px; border-bottom: 1px solid #eee;"><strong>Schedule</strong></td>
        <td style="padding: 8px; border-bottom: 1px solid #eee;">${gig.date} ${gig.time}</td>
      </tr>
      <tr>
        <td style="padding: 8px; border-bottom: 1px solid #eee;"><strong>Company</strong></td>
        <td style="padding: 8px; border-bottom: 1px solid #eee;">${gig.buyer}</td>
      </tr>
    </table>

    <p><a href="https://app.fieldnation.com/workorder/${gig.wo_id}" style="background: #1a73e8; color: white; padding: 12px 24px; text-decoration: none; border-radius: 4px; display: inline-block;">View Work Order</a></p>

    <p style="color: #666; font-size: 12px; margin-top: 20px;">
      Posted by ${gig.buyer}. You are receiving this email because you are
      registered as a provider on Field Nation.
    </p>
  </div>
</body>
</html>`;
}

function generateMockEmailSubject(gig) {
  return `New Work Order Available: ${gig.title} - ${gig.city}, ${gig.state}`;
}

function getAllMockGigs() {
  return MOCK_GIGS.map(g => ({
    html: generateMockEmailHtml(g),
    subject: generateMockEmailSubject(g),
    from: 'noreply@fieldnation.com',
    raw: g,
  }));
}

function ingestMockGigs() {
  const { parseFieldNationEmail } = require('./email-parser');
  const { evaluateGig } = require('./rules-engine');
  const db = require('./db');
  const obsidianLogger = require('./obsidian-logger');

  const mocks = getAllMockGigs();
  const results = [];
  for (const mock of mocks) {
    const gig = parseFieldNationEmail(mock.html, mock.subject);
    if (!gig.work_order_id) continue;
    if (db.gigExists(gig.work_order_id)) {
      results.push({ id: gig.work_order_id, status: 'duplicate' });
      continue;
    }
    const evaluated = evaluateGig(gig);
    const ins = db.insertGig(evaluated);
    if (ins.inserted) {
      if (gig.buyer_name && gig.pay_amount) {
        db.upsertBuyer(gig.buyer_name, gig.pay_amount);
      }
      obsidianLogger.logGig(evaluated);
      results.push({ id: gig.work_order_id, status: 'inserted', score: evaluated.score, filter: evaluated.filter_result });
    } else {
      results.push({ id: gig.work_order_id, status: 'duplicate' });
    }
  }
  return results;
}

module.exports = { getAllMockGigs, generateMockEmailHtml, generateMockEmailSubject, ingestMockGigs, MOCK_GIGS };
