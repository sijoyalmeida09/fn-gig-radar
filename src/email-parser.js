const cheerio = require('cheerio');

/**
 * Parse a Field Nation notification email into a structured gig object.
 *
 * Field Nation sends several email types. The main ones we care about:
 * - "New Work Order Available" — the gig notification
 * - "Work Order Updated" — schedule/pay changes
 *
 * The HTML varies, so we use multiple extraction strategies and fall back
 * through them. Every field is optional — the gig is valid if we get at
 * least a work_order_id.
 */
function parseFieldNationEmail(html, subject = '') {
  const $ = cheerio.load(html || '');
  const text = $.text().replace(/\s+/g, ' ').trim();

  const gig = {
    work_order_id: null,
    title: null,
    pay_amount: null,
    pay_type: null,       // 'fixed' | 'hourly' | 'blended' | 'device'
    location_city: null,
    location_state: null,
    location_zip: null,
    buyer_name: null,
    work_type: null,
    schedule_date: null,
    schedule_time: null,
    work_order_url: null,
    raw_email_subject: subject,
  };

  // --- Work order ID ---
  // Pattern 1: URL contains /workorder/12345 or /wo/12345
  const urlMatch = html.match(/fieldnation\.com\/[^"]*(?:workorder|wo)\/(\d+)/i);
  if (urlMatch) {
    gig.work_order_id = urlMatch[1];
    gig.work_order_url = `https://app.fieldnation.com/workorder/${urlMatch[1]}`;
  }
  // Pattern 2: "Work Order #12345" or "WO #12345" in text
  if (!gig.work_order_id) {
    const woTextMatch = text.match(/(?:Work\s*Order|WO)\s*#?\s*(\d{4,})/i);
    if (woTextMatch) {
      gig.work_order_id = woTextMatch[1];
      gig.work_order_url = `https://app.fieldnation.com/workorder/${woTextMatch[1]}`;
    }
  }
  // Pattern 3: subject line
  if (!gig.work_order_id) {
    const subjMatch = subject.match(/(?:Work\s*Order|WO)\s*#?\s*(\d{4,})/i);
    if (subjMatch) {
      gig.work_order_id = subjMatch[1];
      gig.work_order_url = `https://app.fieldnation.com/workorder/${subjMatch[1]}`;
    }
  }

  // --- Title / Work Type ---
  // Often the email subject contains "New Work Order: POS Install - Chicago, IL"
  const titleMatch = subject.match(/(?:New Work Order|Work Order Available)[:\s]+(.+?)(?:\s*[-–]\s*[\w\s]+,\s*[A-Z]{2})?$/i);
  if (titleMatch) {
    gig.title = titleMatch[1].trim();
    gig.work_type = gig.title;
  }
  // Fallback: first bold text or h2 in body
  if (!gig.title) {
    const h2 = $('h2').first().text().trim();
    if (h2 && h2.length > 3 && h2.length < 200) gig.title = h2;
  }
  if (!gig.title) {
    const bold = $('strong, b').first().text().trim();
    if (bold && bold.length > 3 && bold.length < 200) gig.title = bold;
  }

  // --- Pay ---
  // Pattern: "$150.00" or "$45.00/hr" or "$150 Fixed" or "$45/hour"
  const payPatterns = [
    /\$\s*([\d,]+(?:\.\d{2})?)\s*\/\s*h(?:ou)?r/i,       // hourly
    /\$\s*([\d,]+(?:\.\d{2})?)\s*(?:per\s*hour|hourly)/i, // hourly alt
    /\$\s*([\d,]+(?:\.\d{2})?)\s*(?:fixed|flat)/i,        // fixed
    /\$\s*([\d,]+(?:\.\d{2})?)\s*\/\s*device/i,           // per device
    /(?:pay|rate|amount)[:\s]*\$\s*([\d,]+(?:\.\d{2})?)/i, // generic labeled
    /\$\s*([\d,]+(?:\.\d{2})?)/,                           // bare dollar amount
  ];
  for (const pat of payPatterns) {
    const m = text.match(pat);
    if (m) {
      gig.pay_amount = parseFloat(m[1].replace(/,/g, ''));
      // Determine type
      if (/\/\s*h|hour/i.test(m[0])) gig.pay_type = 'hourly';
      else if (/fixed|flat/i.test(m[0])) gig.pay_type = 'fixed';
      else if (/device/i.test(m[0])) gig.pay_type = 'device';
      else gig.pay_type = 'fixed'; // default assumption
      break;
    }
  }

  // --- Location ---
  // We want the LAST "City, ST ZIP" or "City, ST" match because earlier
  // matches in the subject often include the work title before the dash.
  // Also try the email body HTML where location is in a table cell.
  const locPatterns = [
    /([A-Z][a-z][a-zA-Z\s.'-]{0,30}),\s*([A-Z]{2})\s+(\d{5}(?:-\d{4})?)/g,
    /([A-Z][a-z][a-zA-Z\s.'-]{0,30}),\s*([A-Z]{2})\b/g,
  ];
  // Collect all matches and take the last one (most likely the actual location)
  for (const pat of locPatterns) {
    const allMatches = [];
    let m;
    // Search subject then body
    const searchIn = subject + ' ' + text;
    while ((m = pat.exec(searchIn)) !== null) {
      let city = m[1].trim();
      // Skip if city contains obvious non-city words
      const FALSE_WORDS = /^.*?\b(?:Fixed|Hourly|Remote|Pay|Rate|Install|Setup|Order|Available|Location|Type|Company|Schedule|New|Work)\b\s*/i;
      // Strip repeatedly until no false-positive prefix remains
      for (let i = 0; i < 5 && FALSE_WORDS.test(city); i++) {
        city = city.replace(FALSE_WORDS, '').trim();
      }
      // Also try splitting on dash if nothing clean remains
      if (!city || city.length < 2) {
        const parts = m[1].trim().split(/\s*[-–]\s*/);
        city = parts[parts.length - 1].trim();
        for (let i = 0; i < 3 && FALSE_WORDS.test(city); i++) {
          city = city.replace(FALSE_WORDS, '').trim();
        }
      }
      if (city.length >= 2 && /^[A-Z]/.test(city)) {
        allMatches.push({ city, state: m[2], zip: m[3] || null });
      }
    }
    if (allMatches.length > 0) {
      // Prefer a match with a ZIP code, otherwise take the last one
      const withZip = allMatches.find(m => m.zip);
      const best = withZip || allMatches[allMatches.length - 1];
      gig.location_city = best.city;
      gig.location_state = best.state;
      gig.location_zip = best.zip;
      break;
    }
  }

  // --- Schedule ---
  // Pattern: dates like "12/15/2026" or "December 15, 2026" or "2026-12-15"
  const datePatterns = [
    /(\d{1,2})\/(\d{1,2})\/(\d{4})/,
    /((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\w*)\s+(\d{1,2}),?\s*(\d{4})/i,
    /(\d{4})-(\d{2})-(\d{2})/,
  ];
  for (const pat of datePatterns) {
    const m = text.match(pat);
    if (m) {
      gig.schedule_date = m[0];
      break;
    }
  }
  // Time window: "8:00 AM - 5:00 PM" or "08:00-17:00"
  const timeMatch = text.match(/(\d{1,2}:\d{2}\s*(?:AM|PM)?)\s*[-–to]+\s*(\d{1,2}:\d{2}\s*(?:AM|PM)?)/i);
  if (timeMatch) {
    gig.schedule_time = `${timeMatch[1]} - ${timeMatch[2]}`;
  }

  // --- Buyer ---
  // Often in "Company: Acme Corp" or "Client: Acme Corp" or "Posted by Acme"
  const buyerPatterns = [
    /(?:company|client|buyer|posted\s*by|from)[:\s]+([A-Z][A-Za-z0-9\s&.,'-]{2,60})/i,
  ];
  for (const pat of buyerPatterns) {
    const m = text.match(pat);
    if (m) {
      gig.buyer_name = m[1]
        .trim()
        .replace(/\s+/g, ' ')
        .replace(/\s+(?:View Work Order|Posted by|You are|Click).*$/i, '')
        .trim();
      break;
    }
  }

  return gig;
}

/**
 * Quick check if an email is from Field Nation.
 */
function isFieldNationEmail(from, subject = '') {
  if (!from) return false;
  const f = typeof from === 'string' ? from : (from.address || from.text || '');
  if (/field\s*replay|announcing|google account data|user profile|password reset|security alert|newsletter|privacy policy|verification code/i.test(subject)) {
    return false;
  }
  return /fieldnation/i.test(f) ||
         /field\s*nation/i.test(subject) ||
         /work\s*order/i.test(subject);
}

module.exports = { parseFieldNationEmail, isFieldNationEmail };
