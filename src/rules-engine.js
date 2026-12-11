const db = require('./db');

// --- Haversine distance (miles) ---
function haversine(lat1, lon1, lat2, lon2) {
  const R = 3958.8; // Earth radius in miles
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Rough ZIP-to-lat/lon (US only, first 3 digits → region centroid)
// This is intentionally approximate — good enough for 50-mile radius filtering
const ZIP_REGIONS = {
  '100': [40.71, -74.01], '606': [41.88, -87.63], '900': [34.05, -118.24],
  '770': [29.76, -95.37], '852': [33.45, -112.07], '191': [39.95, -75.17],
  '782': [29.42, -98.49], '922': [32.72, -117.16], '752': [32.78, -96.80],
  '951': [33.95, -117.40], '300': [33.75, -84.39], '331': [25.76, -80.19],
  '981': [47.61, -122.33], '551': [44.98, -93.27], '802': [39.74, -104.99],
  '631': [38.63, -90.20], '212': [39.29, -76.61], '020': [42.36, -71.06],
  '372': [36.16, -86.78], '462': [39.77, -86.16], '432': [39.96, -82.99],
  '601': [41.88, -87.63], '941': [37.77, -122.42], '482': [42.33, -83.05],
  '233': [36.85, -75.98], '273': [35.78, -78.64], '841': [40.76, -111.89],
};

function zipToCoords(zip) {
  if (!zip) return null;
  const prefix = zip.substring(0, 3);
  return ZIP_REGIONS[prefix] || null;
}

function getDefaultRules() {
  return {
    min_pay: 0,
    max_distance_miles: 9999,
    home_zip: '',
    blocked_buyers: [],
    preferred_buyers: [],
    work_types_include: [],   // empty = all
    work_types_exclude: [],
    min_score_for_alert: 60,
    weights: {
      pay: 0.40,
      distance: 0.20,
      buyer_reputation: 0.15,
      urgency: 0.15,
      type_match: 0.10,
    }
  };
}

function getRules() {
  const saved = db.getConfig('rules');
  return { ...getDefaultRules(), ...saved };
}

/**
 * Score and filter a gig. Returns the gig with score, filter_result, filter_reason.
 */
function evaluateGig(gig) {
  const rules = getRules();
  const result = { ...gig, score: 0, filter_result: 'pass', filter_reason: null };

  // --- Hard filters (pass/fail) ---

  // Minimum pay
  if (rules.min_pay > 0 && gig.pay_amount !== null && gig.pay_amount < rules.min_pay) {
    result.filter_result = 'fail';
    result.filter_reason = `Pay $${gig.pay_amount} below minimum $${rules.min_pay}`;
    return result;
  }

  // Blocked buyers
  if (rules.blocked_buyers.length > 0 && gig.buyer_name) {
    const blocked = rules.blocked_buyers.some(b =>
      gig.buyer_name.toLowerCase().includes(b.toLowerCase())
    );
    if (blocked) {
      result.filter_result = 'fail';
      result.filter_reason = `Buyer "${gig.buyer_name}" is blocked`;
      return result;
    }
  }

  // Work type exclusions
  if (rules.work_types_exclude.length > 0 && gig.work_type) {
    const excluded = rules.work_types_exclude.some(t =>
      gig.work_type.toLowerCase().includes(t.toLowerCase())
    );
    if (excluded) {
      result.filter_result = 'fail';
      result.filter_reason = `Work type "${gig.work_type}" is excluded`;
      return result;
    }
  }

  // Distance check
  let distanceMiles = null;
  if (rules.home_zip && gig.location_zip) {
    const home = zipToCoords(rules.home_zip);
    const dest = zipToCoords(gig.location_zip);
    if (home && dest) {
      distanceMiles = Math.round(haversine(home[0], home[1], dest[0], dest[1]));
      if (distanceMiles > rules.max_distance_miles) {
        result.filter_result = 'fail';
        result.filter_reason = `Distance ${distanceMiles} mi exceeds max ${rules.max_distance_miles} mi`;
        return result;
      }
    }
  }

  // Work type inclusions (if set, gig must match one)
  if (rules.work_types_include.length > 0 && gig.work_type) {
    const included = rules.work_types_include.some(t =>
      gig.work_type.toLowerCase().includes(t.toLowerCase())
    );
    if (!included) {
      result.filter_result = 'fail';
      result.filter_reason = `Work type "${gig.work_type}" not in include list`;
      return result;
    }
  }

  // --- Scoring (0–100) ---
  const w = rules.weights;
  let score = 0;

  // Pay score (0–100): $0=0, $500+=100
  if (gig.pay_amount !== null) {
    const payScore = Math.min(100, (gig.pay_amount / 500) * 100);
    score += payScore * w.pay;
  } else {
    score += 50 * w.pay; // unknown pay gets middle score
  }

  // Distance score (0–100): 0 mi = 100, 200+ mi = 0
  if (distanceMiles !== null) {
    const distScore = Math.max(0, 100 - (distanceMiles / 2));
    score += distScore * w.distance;
  } else {
    score += 50 * w.distance;
  }

  // Buyer reputation (placeholder — enhanced when buyer data accumulates)
  let buyerScore = 50;
  if (gig.buyer_name) {
    if (rules.preferred_buyers.some(b => gig.buyer_name.toLowerCase().includes(b.toLowerCase()))) {
      buyerScore = 90;
    }
  }
  score += buyerScore * w.buyer_reputation;

  // Urgency (same-day or next-day gets a boost)
  let urgencyScore = 30;
  if (gig.schedule_date) {
    try {
      const gigDate = new Date(gig.schedule_date);
      const now = new Date();
      const hoursUntil = (gigDate - now) / (1000 * 60 * 60);
      if (hoursUntil < 24) urgencyScore = 100;      // same-day premium
      else if (hoursUntil < 48) urgencyScore = 80;   // next-day
      else if (hoursUntil < 168) urgencyScore = 50;   // this week
    } catch {}
  }
  score += urgencyScore * w.urgency;

  // Type match
  let typeScore = 50;
  if (rules.work_types_include.length > 0 && gig.work_type) {
    const match = rules.work_types_include.some(t =>
      gig.work_type.toLowerCase().includes(t.toLowerCase())
    );
    typeScore = match ? 100 : 20;
  }
  score += typeScore * w.type_match;

  result.score = Math.round(score);
  return result;
}

module.exports = { evaluateGig, getRules, getDefaultRules, haversine, zipToCoords };
