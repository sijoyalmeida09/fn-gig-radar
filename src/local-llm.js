/**
 * Optional lightweight local LLM client (Ollama at http://127.0.0.1:11434).
 * Designed for low-RAM local models (e.g., qwen2.5:1.5b, llama3.2:3b, phi3:mini).
 * Always fails safe/gracefully if Ollama is not running.
 */
const db = require('./db');

const DEFAULT_OLLAMA_URL = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
const DEFAULT_MODEL = process.env.FN_LLM_MODEL || 'qwen2.5:1.5b';

function getLlmConfig() {
  return {
    enabled: !!db.getConfig('llm_enabled'),
    autoAcceptViaLlm: !!db.getConfig('llm_auto_accept'),
    model: db.getConfig('llm_model') || DEFAULT_MODEL,
    url: db.getConfig('llm_url') || DEFAULT_OLLAMA_URL,
  };
}

async function checkOllama(customUrl) {
  const baseUrl = customUrl || getLlmConfig().url;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(`${baseUrl}/api/tags`, { signal: controller.signal });
    if (!res.ok) return { available: false, models: [] };
    const data = await res.json();
    const models = (data.models || []).map(m => m.name);
    return { available: true, models };
  } catch {
    return { available: false, models: [] };
  } finally {
    clearTimeout(timer);
  }
}

async function evaluateOfferWithLLM(gig, rules = {}) {
  const cfg = getLlmConfig();
  if (!cfg.enabled) {
    return { used: false, accept: false, reason: 'Local LLM disabled' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const prompt = [
      'You are a strict Field Nation gig triage assistant.',
      'Respond ONLY with compact JSON: {"accept":true|false,"confidence":0.0-1.0,"reason":"short"}',
      `User rules: min_pay=${rules.min_pay || 0}, max_distance=${rules.max_distance_miles || 9999}, preferred_buyers=${JSON.stringify(rules.preferred_buyers || [])}.`,
      `Gig: title=${gig.title}, pay=$${gig.pay_amount} ${gig.pay_type}, city=${gig.location_city}, state=${gig.location_state}, buyer=${gig.buyer_name}, score=${gig.score}.`,
    ].join('\n');

    const res = await fetch(`${cfg.url}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({ model: cfg.model, prompt, stream: false }),
    });
    if (!res.ok) return { used: false, accept: false, reason: `Ollama HTTP ${res.status}` };
    const data = await res.json();
    const parsed = JSON.parse(data.response);
    return {
      used: true,
      accept: !!parsed.accept && Number(parsed.confidence || 0) >= 0.75,
      confidence: Number(parsed.confidence || 0),
      reason: String(parsed.reason || ''),
    };
  } catch {
    return { used: false, accept: false, reason: 'Local Ollama unavailable or invalid JSON' };
  } finally {
    clearTimeout(timer);
  }
}

async function fallbackParseEmail(html, subject) {
  const cfg = getLlmConfig();
  if (!cfg.enabled) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const prompt = `Extract JSON fields (work_order_id, pay_amount, pay_type, location_city, location_state, location_zip, buyer_name, schedule_date) from this Field Nation email. Subject: "${subject}". Respond ONLY with valid JSON.\n\n${String(html || '').slice(0, 3000)}`;
    const res = await fetch(`${cfg.url}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({ model: cfg.model, prompt, stream: false }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return JSON.parse(data.response);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  getLlmConfig,
  checkOllama,
  evaluateOfferWithLLM,
  fallbackParseEmail,
};
