// Contrôle de saisie côté serveur (source de vérité). Le client reproduit les mêmes règles pour le confort.
class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra || {}; }
}

const NAME_RE = /^[\p{L}][\p{L}\p{M}'’ -]{1,49}$/u;
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
const PHONE_RE = /^\+?[0-9][0-9 .-]{6,17}$/;

function isRealDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const nowLocal = () => {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

function coerce(v, r, label) {
  switch (r.type) {
    case 'name': {
      if (typeof v !== 'string') throw new Error(`${label} doit être une chaîne de caractères (pas un nombre)`);
      const s = v.trim().replace(/\s+/g, ' ');
      if (!NAME_RE.test(s)) throw new Error(`${label} invalide : lettres uniquement (2 à 50 caractères), sans chiffres ni symboles`);
      return s;
    }
    case 'email': {
      if (typeof v !== 'string') throw new Error(`${label} doit être du texte`);
      const s = v.trim().toLowerCase();
      if (s.length > 254 || !EMAIL_RE.test(s)) throw new Error(`${label} invalide (exemple : nom@domaine.com)`);
      return s;
    }
    case 'phone': {
      if (typeof v !== 'string' && typeof v !== 'number') throw new Error(`${label} invalide`);
      const s = String(v).trim();
      if (!PHONE_RE.test(s)) throw new Error(`${label} invalide (chiffres, espaces, + autorisés ; 7 à 18 caractères)`);
      return s;
    }
    case 'password': {
      if (typeof v !== 'string') throw new Error(`${label} doit être du texte`);
      if (v.length < 8) throw new Error(`${label} : 8 caractères minimum`);
      if (v.length > 72) throw new Error(`${label} : 72 caractères maximum`);
      if (!/[A-Za-z]/.test(v) || !/\d/.test(v)) throw new Error(`${label} doit contenir au moins une lettre et un chiffre`);
      return v;
    }
    case 'text': {
      if (typeof v !== 'string') throw new Error(`${label} doit être du texte`);
      const s = v.trim();
      const min = r.min || 1, max = r.max || 1000;
      if (s.length < min) throw new Error(`${label} : ${min} caractère(s) minimum`);
      if (s.length > max) throw new Error(`${label} : ${max} caractères maximum`);
      if (r.pattern && !r.pattern.test(s)) throw new Error(r.patternMsg || `${label} invalide`);
      return s;
    }
    case 'int': case 'num': {
      if (typeof v === 'boolean' || v === null || typeof v === 'object') throw new Error(`${label} doit être un nombre`);
      const raw = typeof v === 'string' ? v.trim().replace(',', '.') : v;
      if (typeof raw === 'string' && !/^-?\d+(\.\d+)?$/.test(raw)) throw new Error(`${label} doit être un nombre`);
      const n = Number(raw);
      if (!Number.isFinite(n)) throw new Error(`${label} doit être un nombre`);
      if (r.type === 'int' && !Number.isInteger(n)) throw new Error(`${label} doit être un nombre entier`);
      if (r.min !== undefined && n < r.min) throw new Error(`${label} doit être ≥ ${r.min}`);
      if (r.max !== undefined && n > r.max) throw new Error(`${label} doit être ≤ ${r.max}`);
      if (r.gt !== undefined && !(n > r.gt)) throw new Error(`${label} doit être > ${r.gt}`);
      return n;
    }
    case 'date': {
      if (typeof v !== 'string' || !isRealDate(v.trim())) throw new Error(`${label} invalide (format AAAA-MM-JJ)`);
      const s = v.trim();
      if (r.notFuture && s > todayStr()) throw new Error(`${label} ne peut pas être dans le futur`);
      if (r.notPast && s < todayStr()) throw new Error(`${label} ne peut pas être dans le passé`);
      if (r.min && s < r.min) throw new Error(`${label} trop ancienne`);
      if (r.max && s > r.max) throw new Error(`${label} trop récente`);
      return s;
    }
    case 'datetime': {
      const m = typeof v === 'string' && v.trim().match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(:\d{2})?$/);
      if (!m || !isRealDate(m[1]) || +m[2] > 23 || +m[3] > 59) throw new Error(`${label} invalide (format AAAA-MM-JJ HH:MM)`);
      const s = `${m[1]}T${m[2]}:${m[3]}`;
      if (r.notPast && s < nowLocal().slice(0, 16)) throw new Error(`${label} ne peut pas être dans le passé`);
      return s;
    }
    case 'time': {
      if (typeof v !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v.trim())) throw new Error(`${label} invalide (format HH:MM)`);
      return v.trim();
    }
    case 'enum': {
      if (!r.values.includes(v)) throw new Error(`${label} invalide (valeurs possibles : ${r.values.join(', ')})`);
      return v;
    }
    case 'bool': {
      if (v === true || v === 'true' || v === 1 || v === '1' || v === 'on') return true;
      if (v === false || v === 'false' || v === 0 || v === '0') return false;
      throw new Error(`${label} doit être vrai ou faux`);
    }
    case 'year': {
      const m = typeof v === 'string' && v.match(/^(\d{4})-(\d{4})$/);
      if (!m || +m[2] !== +m[1] + 1) throw new Error(`${label} invalide (format 2026-2027)`);
      return v;
    }
    case 'ids': {
      let arr = v;
      if (typeof v === 'string') arr = v.trim().startsWith('[') ? JSON.parse(v) : v.split(',').map(s => s.trim()).filter(Boolean);
      if (!Array.isArray(arr)) throw new Error(`${label} invalide`);
      const out = arr.map(Number);
      if (out.some(n => !Number.isInteger(n) || n < 1)) throw new Error(`${label} invalide`);
      return [...new Set(out)];
    }
    default: throw new Error('règle inconnue ' + r.type);
  }
}

function validate(body, rules, { partial = false } = {}) {
  body = body && typeof body === 'object' ? body : {};
  const errors = {}, out = {};
  for (const [k, r] of Object.entries(rules)) {
    const label = r.label || k;
    const v = body[k];
    const provided = v !== undefined;
    const empty = v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
    if (empty) {
      if (r.required && (!partial || provided)) errors[k] = `${label} est obligatoire`;
      else if (provided) out[k] = null;
      else if (!partial && r.default !== undefined) out[k] = r.default;
      continue;
    }
    try { out[k] = coerce(v, r, label); } catch (e) { errors[k] = e.message; }
  }
  if (Object.keys(errors).length) throw new HttpError(400, 'Veuillez corriger les champs invalides', { fields: errors });
  return out;
}

module.exports = { validate, HttpError, todayStr, nowLocal, isRealDate, NAME_RE, EMAIL_RE };
