// Cloud API providers (NVIDIA NIM, Gemini, Groq, OpenAI, OpenRouter, xAI, DeepSeek, Together, Custom)
// + automatic key analysis & live model discovery.
// Stores config in ~/.vision-api-config.json (and mirrors Gemini keys to ~/.vision-gemini-key).

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { GEMINI_MODELS } from './gemini.js';

const CONFIG_FILE = path.join(os.homedir(), '.vision-api-config.json');
const GEMINI_KEY_FILE = path.join(os.homedir(), '.vision-gemini-key');

export const PROVIDERS = {
  gemini: {
    label: 'Google Gemini',
    baseUrl: '',
    models: GEMINI_MODELS,
  },
  nvidia: {
    label: 'NVIDIA NIM',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    models: [
      'nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b',
      'nvidia:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
      'nvidia:meta/llama-3.2-90b-vision-instruct',
      'nvidia:meta/llama-3.3-70b-instruct',
      'nvidia:nvidia/llama-3.1-nemotron-70b-instruct',
    ],
  },
  groq: {
    label: 'Groq (Fast)',
    baseUrl: 'https://api.groq.com/openai/v1',
    models: [
      'groq:llama-3.3-70b-versatile',
      'groq:llama-3.1-8b-instant',
      'groq:meta-llama/llama-4-scout-17b-16e-instruct',
    ],
  },
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    models: ['openai:gpt-4o-mini', 'openai:gpt-4o'],
  },
  openrouter: {
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    models: [
      'openrouter:meta-llama/llama-3.3-70b-instruct:free',
      'openrouter:google/gemini-2.5-flash',
    ],
  },
  xai: {
    label: 'xAI (Grok)',
    baseUrl: 'https://api.x.ai/v1',
    models: ['xai:grok-3-mini', 'xai:grok-3'],
  },
  deepseek: {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    models: ['deepseek:deepseek-chat', 'deepseek:deepseek-reasoner'],
  },
  together: {
    label: 'Together AI',
    baseUrl: 'https://api.together.xyz/v1',
    models: ['together:meta-llama/Llama-3.3-70B-Instruct-Turbo'],
  },
  custom: {
    label: 'Custom (OpenAI-compatible)',
    baseUrl: '',
    models: [],
  },
};

export function detectProviderFromKey(apiKey) {
  const k = String(apiKey || '').trim();
  if (!k) return null;
  if (k.startsWith('nvapi-')) return 'nvidia';
  if (k.startsWith('AIza')) return 'gemini';
  if (k.startsWith('gsk_')) return 'groq';
  if (k.startsWith('sk-or-')) return 'openrouter';
  if (k.startsWith('xai-')) return 'xai';
  if (k.startsWith('sk-')) return 'openai';
  return null;
}

export function loadApiConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {}
  return { provider: 'gemini', apiKey: '', baseUrl: '', model: '', detectedModels: [] };
}

function formatModels(provider, ids) {
  let list = [...ids];
  if (provider === 'openai') {
    list = list.filter(id => /^(gpt-|o[134]-|chatgpt-)/i.test(id) && !/realtime|audio|transcribe|tts|image|search/i.test(id));
    list.sort((a, b) => (/mini/.test(b) - /mini/.test(a)) || a.localeCompare(b));
  } else if (provider === 'groq') {
    list = list.filter(id => !/whisper|guard|tts|playai/i.test(id));
    list.sort();
  } else if (provider === 'nvidia') {
    list = list.filter(id => !/embed|rerank|bge-|nvclip|deplot|kosmos|vila|safety-guard|nemoguard|content-safety|pii|video-detector|translate/i.test(id));
    list.sort((a, b) => (/llama-3\.3-70b|nemotron-3\.5-lightning/.test(b) - /llama-3\.3-70b|nemotron-3\.5-lightning/.test(a)) || a.localeCompare(b));
    list = list.slice(0, 60);
  } else if (provider === 'openrouter') {
    const score = id => {
      if (id.endsWith(':free')) return 0;
      if (/^(google|openai|anthropic|meta-llama|deepseek|qwen|nvidia)\//i.test(id)) return 1;
      return 2;
    };
    list.sort((a, b) => (score(a) - score(b)) || a.localeCompare(b));
    list = list.slice(0, 60);
  } else if (provider === 'together') {
    list = list.slice(0, 60);
  }

  const prefixed = list.filter(Boolean).map(id => (id.startsWith(`${provider}:`) ? id : `${provider}:${id}`));
  const fallback = PROVIDERS[provider]?.models || [];
  return [...new Set([...prefixed, ...fallback])].filter(Boolean).slice(0, 60);
}

async function queryModelsRaw(provider, apiKey, baseUrl = '') {
  if (provider === 'gemini') {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { ok: false, status: res.status, models: [] };
    const j = await res.json();
    const list = (j.models || [])
      .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map(m => String(m.name || '').replace(/^models\//, ''))
      .filter(n => /^gemini-/.test(n) && !/embedding|imagen|veo|tts|aqa/i.test(n));
    list.sort((a, b) => (/flash/.test(b) - /flash/.test(a)) || a.localeCompare(b));
    return { ok: true, status: 200, models: [...new Set([...GEMINI_MODELS, ...list])].slice(0, 40) };
  }

  const url = ((provider === 'custom' ? baseUrl : PROVIDERS[provider]?.baseUrl) || baseUrl || '').replace(/\/$/, '');
  if (!url) return { ok: false, status: 0, models: [] };
  const res = await fetch(`${url}/models`, {
    headers: { authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return { ok: false, status: res.status, models: [] };
  const j = await res.json();
  const ids = (j.data || j.models || []).map(m => m.id || m.name).filter(Boolean);
  return { ok: true, status: 200, models: formatModels(provider, ids) };
}

// Probes OpenAI-compatible providers in parallel when a key prefix is unknown or ambiguous (e.g. sk- for DeepSeek).
async function probeProviderForKey(apiKey) {
  const candidates = ['openai', 'deepseek', 'together', 'nvidia', 'groq', 'openrouter', 'xai'];
  const checks = candidates.map(async p => {
    const r = await queryModelsRaw(p, apiKey);
    if (!r.ok) throw new Error('nope');
    return { provider: p, models: r.models };
  });
  try {
    return await Promise.any(checks);
  } catch {
    return null;
  }
}

export async function fetchProviderModels(provider, apiKey, baseUrl = '') {
  if (!apiKey) return [];
  try {
    const r = await queryModelsRaw(provider, apiKey, baseUrl);
    if (r.ok && r.models.length) return r.models;
    return [...(PROVIDERS[provider]?.models || [])];
  } catch {
    return [...(PROVIDERS[provider]?.models || [])];
  }
}

const belongsToProvider = (p, id) => !!id && (p === 'gemini' ? /^gemini-/i.test(id) : String(id).startsWith(`${p}:`));

export async function saveApiConfig({ provider, apiKey, baseUrl, model, clear, autoDetect = true }) {
  if (clear) {
    await fsp.rm(CONFIG_FILE, { force: true }).catch(() => {});
    await fsp.rm(GEMINI_KEY_FILE, { force: true }).catch(() => {});
    return { provider: 'gemini', apiKey: '', baseUrl: '', model: '', detectedModels: [] };
  }
  const prev = loadApiConfig();
  const prevKeys = (prev.keys && typeof prev.keys === 'object') ? { ...prev.keys } : {};
  if (prev.provider && prev.apiKey && !prevKeys[prev.provider]) {
    prevKeys[prev.provider] = prev.apiKey;
  }
  const detectedByProvider = (prev.detectedByProvider && typeof prev.detectedByProvider === 'object')
    ? { ...prev.detectedByProvider }
    : {};
  if (prev.provider && Array.isArray(prev.detectedModels) && prev.detectedModels.length && !detectedByProvider[prev.provider]?.length) {
    const cleanPrev = prev.detectedModels.filter(m => belongsToProvider(prev.provider, m));
    if (cleanPrev.length) detectedByProvider[prev.provider] = cleanPrev;
  }
  const nextBase = typeof baseUrl === 'string' ? baseUrl.trim().replace(/\/$/, '') : (prev.baseUrl || '');

  const rawKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  const prefixMatch = autoDetect && rawKey ? detectProviderFromKey(rawKey) : null;
  let nextProvider = (rawKey && prefixMatch) ? prefixMatch : (PROVIDERS[provider] ? provider : (prev.provider || 'gemini'));
  const nextKey = rawKey || prevKeys[nextProvider] || (nextProvider === prev.provider ? (prev.apiKey || '') : '');
  const keyChanged = !!rawKey && rawKey !== prevKeys[nextProvider];
  const providerChanged = nextProvider !== prev.provider;

  if (nextKey) prevKeys[nextProvider] = nextKey;

  let detectedModels = Array.isArray(detectedByProvider[nextProvider])
    ? detectedByProvider[nextProvider].filter(m => belongsToProvider(nextProvider, m))
    : [];
  if (nextKey && (keyChanged || !detectedModels.length)) {
    if (autoDetect && nextProvider !== 'custom' && (!prefixMatch || prefixMatch === 'openai')) {
      const primary = await queryModelsRaw(nextProvider, nextKey, nextBase).catch(() => ({ ok: false, models: [] }));
      if (primary.ok) {
        detectedModels = primary.models;
      } else {
        const probed = await probeProviderForKey(nextKey);
        if (probed) {
          nextProvider = probed.provider;
          prevKeys[nextProvider] = nextKey;
          detectedModels = probed.models;
        } else {
          detectedModels = [...(PROVIDERS[nextProvider]?.models || [])];
        }
      }
    } else {
      detectedModels = await fetchProviderModels(nextProvider, nextKey, nextBase);
    }
  }
  detectedModels = detectedModels.filter(Boolean);
  if (detectedModels.length) detectedByProvider[nextProvider] = detectedModels;

  let nextModel = typeof model === 'string' ? model.trim() : (providerChanged ? '' : (prev.model || ''));
  if ((keyChanged || providerChanged) && !model?.trim()) {
    nextModel = detectedModels[0] || '';
  }

  const cfg = {
    provider: nextProvider,
    apiKey: nextKey,
    keys: prevKeys,
    baseUrl: nextBase,
    model: nextModel,
    detectedModels,
    detectedByProvider,
  };
  await fsp.writeFile(CONFIG_FILE, JSON.stringify(cfg, null, 2), { mode: 0o600 });

  const gemKey = prevKeys.gemini || (nextProvider === 'gemini' ? nextKey : '');
  if (gemKey) {
    await fsp.writeFile(GEMINI_KEY_FILE, gemKey, { mode: 0o600 });
  }
  return cfg;
}

export function publicApiConfig() {
  const cfg = loadApiConfig();
  const keys = (cfg.keys && typeof cfg.keys === 'object') ? { ...cfg.keys } : {};
  if (cfg.provider && cfg.apiKey && !keys[cfg.provider]) keys[cfg.provider] = cfg.apiKey;
  const byProv = (cfg.detectedByProvider && typeof cfg.detectedByProvider === 'object') ? cfg.detectedByProvider : {};
  const mask = k => (k.length > 8 ? `${k.slice(0, 4)}••••${k.slice(-4)}` : (k ? '••••' : ''));
  const providerStatus = {};
  for (const p of Object.keys(PROVIDERS)) {
    const k = keys[p] || '';
    const rawModels = Array.isArray(byProv[p]) && byProv[p].length
      ? byProv[p]
      : (p === cfg.provider && Array.isArray(cfg.detectedModels) ? cfg.detectedModels : []);
    const models = rawModels.filter(m => belongsToProvider(p, m));
    providerStatus[p] = {
      hasKey: !!k,
      maskedKey: mask(k),
      modelCount: models.length,
    };
  }
  const activeProv = cfg.provider || 'gemini';
  const key = keys[activeProv] || cfg.apiKey || '';
  const savedProviders = Object.entries(keys).filter(([, v]) => !!v).map(([k]) => k);
  const activeModels = (Array.isArray(byProv[activeProv]) && byProv[activeProv].length
    ? byProv[activeProv]
    : (Array.isArray(cfg.detectedModels) ? cfg.detectedModels : [])).filter(m => belongsToProvider(activeProv, m));
  return {
    provider: activeProv,
    hasKey: !!key,
    maskedKey: mask(key),
    savedProviders,
    providerStatus,
    baseUrl: cfg.baseUrl || '',
    model: cfg.model || '',
    detectedModels: activeModels,
  };
}

export function isCloudOpenAI(model) {
  return /^(nvidia|groq|openai|openrouter|xai|deepseek|together|custom):/.test(model || '');
}

export function cloudModels() {
  const cfg = loadApiConfig();
  const keys = (cfg.keys && typeof cfg.keys === 'object') ? { ...cfg.keys } : {};
  if (cfg.provider && cfg.apiKey && !keys[cfg.provider]) keys[cfg.provider] = cfg.apiKey;
  const byProv = (cfg.detectedByProvider && typeof cfg.detectedByProvider === 'object') ? cfg.detectedByProvider : {};
  const out = [];
  for (const [p, k] of Object.entries(keys)) {
    if (!k || p === 'gemini') continue;
    const rawDetected = Array.isArray(byProv[p]) && byProv[p].length
      ? byProv[p]
      : (p === cfg.provider && Array.isArray(cfg.detectedModels) ? cfg.detectedModels : []);
    const detected = rawDetected.filter(m => belongsToProvider(p, m));
    const preset = PROVIDERS[p]?.models || [];
    out.push(...detected, ...preset);
  }
  if (cfg.model && cfg.provider && cfg.provider !== 'gemini') {
    const tagged = cfg.model.startsWith(`${cfg.provider}:`) ? cfg.model : `${cfg.provider}:${cfg.model}`;
    if (!out.includes(tagged)) out.unshift(tagged);
  }
  return [...new Set(out)].filter(Boolean);
}

export function defaultCloudModel(cfg) {
  if (!cfg?.apiKey) return null;
  if (cfg.model) {
    if (cfg.provider === 'gemini') return cfg.model.replace(/^gemini:/, '');
    return cfg.model.startsWith(`${cfg.provider}:`) ? cfg.model : `${cfg.provider}:${cfg.model}`;
  }
  if (Array.isArray(cfg.detectedModels) && cfg.detectedModels.length) return cfg.detectedModels[0];
  if (cfg.provider === 'gemini') return GEMINI_MODELS[0];
  return PROVIDERS[cfg.provider]?.models[0] || null;
}

export function cloudHasVision(model) {
  return /(gpt-4o|gpt-4\.1|gpt-5|gemini|llama-4|vision|claude-3|claude-4|pixtral|qwen.*vl|neva|nemotron.*vl|nemotron.*omni)/i.test(model || '');
}

const FAILOVER_ORDER = ['nvidia', 'groq', 'openai', 'openrouter', 'deepseek', 'xai', 'together'];

export function isRateLimitError(err) {
  return /\b429\b|rate limit|quota|usage limit|too many requests|resource exhausted|limit reached|credit|exceeded|timed out/i.test(
    String(err?.message || err || ''),
  );
}

export function savedProviderKey(cfg, provider) {
  if (!cfg) return '';
  if (cfg.keys && typeof cfg.keys === 'object' && cfg.keys[provider]) return cfg.keys[provider];
  if (cfg.provider === provider && cfg.apiKey) return cfg.apiKey;
  return '';
}

const SIGNATURES = { '/9j/': 'image/jpeg', iVBOR: 'image/png', UklGR: 'image/webp', R0lGO: 'image/gif' };
const imageMime = b64 => Object.entries(SIGNATURES).find(([sig]) => b64.startsWith(sig))?.[1] || 'image/jpeg';

function toOpenAIMessages(messages) {
  return messages.map(m => {
    if (!m.images || !m.images.length) return { role: m.role, content: m.content || '' };
    const parts = [];
    if (m.content) parts.push({ type: 'text', text: m.content });
    for (const img of m.images) {
      parts.push({ type: 'image_url', image_url: { url: `data:${imageMime(img)};base64,${img}` } });
    }
    return { role: m.role, content: parts };
  });
}

// Streaming OpenAI-compatible chat completion. Yields text chunks as they arrive.
export async function* streamOpenAIChat({
  baseUrl,
  apiKey = '',
  model,
  messages,
  signal,
  options = {},
  stats,
  temperature = 0.6,
  label = 'openai',
} = {}) {
  const url = String(baseUrl || '').replace(/\/$/, '');
  if (!url) throw new Error('No API base URL configured');

  const body = {
    model,
    messages: toOpenAIMessages(messages),
    stream: true,
    temperature: options.temperature ?? temperature,
    max_tokens: options.num_predict > 0 ? options.num_predict : 4096,
  };
  if (Array.isArray(options.stop) && options.stop.length) {
    body.stop = options.stop.slice(0, 4);
  }

  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;

  const t0 = Date.now();
  let tFirst = 0;
  let chars = 0;
  let outTokens = 0;

  const ac = new AbortController();
  const onParentAbort = () => ac.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });
  let timedOut = false;
  const firstTimer = setTimeout(() => { timedOut = true; ac.abort(); }, 10000);

  let res;
  try {
    res = await fetch(`${url}/chat/completions`, {
      method: 'POST',
      signal: ac.signal,
      headers,
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      clearTimeout(firstTimer);
      const errBody = await res.text().catch(() => '');
      let msg = errBody;
      try { msg = JSON.parse(errBody).error?.message || errBody; } catch {}
      throw new Error(`${label} ${res.status}: ${String(msg).split('\n')[0].slice(0, 180)}`);
    }

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        let j;
        try { j = JSON.parse(payload); } catch { continue; }
        if (j.error) throw new Error(`${label}: ${j.error.message || JSON.stringify(j.error)}`);
        if (j.usage?.completion_tokens) outTokens = j.usage.completion_tokens;
        const text = j.choices?.[0]?.delta?.content;
        if (text) {
          if (!tFirst) {
            tFirst = Date.now();
            clearTimeout(firstTimer);
            if (stats) stats.firstTokenMs = tFirst - t0;
          }
          chars += text.length;
          yield text;
        }
      }
    }
  } catch (err) {
    clearTimeout(firstTimer);
    if (timedOut && !signal?.aborted) {
      throw new Error(`${label} timed out after 10s`);
    }
    throw err;
  } finally {
    clearTimeout(firstTimer);
    signal?.removeEventListener('abort', onParentAbort);
  }

  const secs = Math.max((Date.now() - (tFirst || t0)) / 1000, 0.05);
  const estTokens = outTokens || (chars / 4);
  if (stats && estTokens) stats.tokensPerSec = estTokens / secs;
}

// Streaming OpenAI-compatible cloud chat completion with automatic rate-limit failover.
export async function* cloudChat(model, messages, { signal, options = {}, stats, temperature = 0.6 } = {}) {
  const cfg = loadApiConfig();
  const idx = model.indexOf(':');
  const primaryPrefix = idx > 0 ? model.slice(0, idx) : cfg.provider;
  const primaryModel = idx > 0 ? model.slice(idx + 1) : model;
  const primaryKey = savedProviderKey(cfg, primaryPrefix) || cfg.apiKey;
  if (!primaryKey) throw new Error('No cloud API key configured');

  const attempts = [{ prefix: primaryPrefix, remoteModel: primaryModel, apiKey: primaryKey }];
  for (const backup of FAILOVER_ORDER) {
    if (backup === primaryPrefix) continue;
    const bKey = savedProviderKey(cfg, backup);
    const bDefault = PROVIDERS[backup]?.models?.[0];
    if (bKey && bDefault) {
      attempts.push({
        prefix: backup,
        remoteModel: bDefault.slice(backup.length + 1),
        apiKey: bKey,
      });
    }
  }

  let firstErr;
  for (let i = 0; i < attempts.length; i++) {
    const { prefix, remoteModel, apiKey } = attempts[i];
    const baseUrl = (prefix === 'custom' ? cfg.baseUrl : PROVIDERS[prefix]?.baseUrl) || cfg.baseUrl;
    if (!baseUrl) continue;
    let yielded = false;
    try {
      for await (const chunk of streamOpenAIChat({
        baseUrl,
        apiKey,
        model: remoteModel,
        messages,
        signal,
        options,
        stats,
        temperature,
        label: prefix,
      })) {
        yielded = true;
        yield chunk;
      }
      return;
    } catch (err) {
      if (!firstErr) firstErr = err;
      if (yielded || signal?.aborted) throw err;
      if (i === 0 && !isRateLimitError(err)) throw err;
      if (i === attempts.length - 1) throw firstErr;
      console.log(`  ↻ ${prefix} failed (${err.message}) — failing over to next saved API`);
    }
  }
  throw firstErr || new Error('All cloud API providers failed');
}
