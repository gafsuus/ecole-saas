/* Noyau de l'interface : DOM, API, formulaires avec contrôle de saisie, tableaux, fenêtres modales. */
'use strict';

const S = { token: null, user: null };
try { S.token = localStorage.getItem('token'); } catch { /* stockage indisponible */ }

function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'value') e.value = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    e.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return e;
}
/** Remplit un élément : aplatit les tableaux, ignore null/false (évite « [object HTMLElement] »). */
function fill(el, ...kids) {
  el.replaceChildren(...kids.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false).map(c => (c.nodeType ? c : document.createTextNode(String(c)))));
  return el;
}
const $ = (s, r = document) => r.querySelector(s);
const fmtDT = s => (s ? String(s).replace('T', ' ').slice(0, 16) : '—');
const money = n => `${(Math.round(n * 100) / 100).toFixed(2)} DT`;
const ROLE_FR = { admin: 'Administrateur', director: 'Directeur', teacher: 'Enseignant', parent: 'Parent', student: 'Élève', accountant: 'Comptable' };

const roleLabel = r => (r === 'superadmin' ? 'Super-administrateur' : ROLE_FR[r] || r);
const DEMO_DOMAINS = { oliviers: 'oliviers.tn', 'ibn-khaldoun': 'ibnkhaldoun.tn' };
const lsGet = k => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

// ---------------- API ----------------
async function api(method, url, body) {
  const opt = { method, headers: {} };
  if (S.token) opt.headers.authorization = 'Bearer ' + S.token;
  if (body instanceof FormData) opt.body = body;
  else if (body !== undefined) { opt.headers['content-type'] = 'application/json'; opt.body = JSON.stringify(body); }
  let r;
  try { r = await fetch('/api' + url, opt); } catch { throw Object.assign(new Error('Serveur injoignable'), { status: 0 }); }
  const data = (r.headers.get('content-type') || '').includes('json') ? await r.json() : null;
  if (!r.ok) {
    if (r.status === 401 && S.token && !url.startsWith('/auth/login')) { logout(); toast('Session expirée, reconnectez-vous', 'err'); }
    throw Object.assign(new Error((data && data.error) || 'Erreur ' + r.status), { status: r.status, data });
  }
  return data;
}
async function downloadFile(url, name) {
  const r = await fetch('/api' + url, { headers: { authorization: 'Bearer ' + S.token } });
  if (!r.ok) { let m = 'Téléchargement impossible'; try { m = (await r.json()).error; } catch { /* ignore */ } return toast(m, 'err'); }
  const u = URL.createObjectURL(await r.blob());
  const a = h('a', { href: u, download: name || 'fichier' });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 5000);
}
const fileLinks = files => (files || []).map(f => h('a', { href: '#', class: 'filelink', onclick: e => { e.preventDefault(); downloadFile('/files/' + f.id, f.name); } }, '📎 ' + f.name));

// ---------------- toasts & modales ----------------
function toast(msg, kind) {
  let box = $('#toasts');
  if (!box) { box = h('div', { id: 'toasts', 'aria-live': 'polite' }); document.body.append(box); }
  const t = h('div', { class: 'toast ' + (kind || 'ok'), role: 'status' }, msg);
  box.append(t); setTimeout(() => t.remove(), 5000);
}
function modal(title, content, opts = {}) {
  const close = () => { ov.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  const ov = h('div', { class: 'overlay', onclick: e => { if (e.target === ov) close(); } },
    h('div', { class: 'modal' + (opts.wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true' },
      h('div', { class: 'modal-head' }, h('h3', {}, title), h('button', { class: 'icon', type: 'button', 'aria-label': 'Fermer', onclick: close }, '✕')),
      h('div', { class: 'modal-body' }, content)));
  document.body.append(ov); document.addEventListener('keydown', onKey);
  const first = ov.querySelector('input,select,textarea'); if (first) first.focus();
  return close;
}
function confirmBox(msg, okLabel = 'Confirmer') {
  return new Promise(res => {
    const done = v => { close(); res(v); };
    const close = modal('Confirmation', h('div', {},
      h('p', {}, msg),
      h('div', { class: 'row end' },
        h('button', { class: 'btn', type: 'button', onclick: () => done(false) }, 'Annuler'),
        h('button', { class: 'btn danger', type: 'button', onclick: () => done(true) }, okLabel))));
  });
}
/** Suppression avec gestion de la confirmation exigée par le serveur (409 needConfirm). */
async function del(url, label = 'cet élément') {
  if (!(await confirmBox(`Supprimer ${label} ?`, 'Supprimer'))) return false;
  try { await api('DELETE', url); toast('Supprimé'); return true; }
  catch (e) {
    if (e.status === 409 && e.data && e.data.needConfirm) {
      if (!(await confirmBox(e.message, 'Supprimer quand même'))) return false;
      try { await api('DELETE', url + (url.includes('?') ? '&' : '?') + 'confirm=true'); toast('Supprimé'); return true; }
      catch (e2) { toast(e2.message, 'err'); return false; }
    }
    toast(e.message, 'err'); return false;
  }
}

// ---------------- contrôle de saisie côté client (miroir du serveur) ----------------
const RE = {
  name: /^[\p{L}][\p{L}\p{M}'’ -]{1,49}$/u,
  email: /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/,
  phone: /^\+?[0-9][0-9 .-]{6,17}$/,
};
function checkField(f, v) {
  if (f.type === 'checkbox') return f.required && !v ? 'Cette case doit être cochée pour continuer' : null;
  const empty = v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && !v.length);
  if (empty) return f.required ? `${f.label} est obligatoire` : null;
  const s = typeof v === 'string' ? v.trim() : v;
  switch (f.kind) {
    case 'name': return RE.name.test(s.replace(/\s+/g, ' ')) ? null : `${f.label} invalide : lettres uniquement (2 à 50), sans chiffres ni symboles`;
    case 'email': return RE.email.test(s) && s.length <= 254 ? null : `${f.label} invalide (exemple : nom@domaine.com)`;
    case 'phone': return RE.phone.test(s) ? null : `${f.label} invalide (chiffres, espaces, + ; 7 à 18 caractères)`;
    case 'password':
      if (s.length < 8) return `${f.label} : 8 caractères minimum`;
      if (!/[A-Za-z]/.test(s) || !/\d/.test(s)) return `${f.label} doit contenir au moins une lettre et un chiffre`;
      return null;
    case 'int': case 'num': {
      const n = Number(String(s).replace(',', '.'));
      if (!/^-?\d+([.,]\d+)?$/.test(String(s).trim()) || !Number.isFinite(n)) return `${f.label} doit être un nombre`;
      if (f.kind === 'int' && !Number.isInteger(n)) return `${f.label} doit être un nombre entier`;
      if (f.min !== undefined && n < f.min) return `${f.label} doit être ≥ ${f.min}`;
      if (f.max !== undefined && n > f.max) return `${f.label} doit être ≤ ${f.max}`;
      if (f.gt !== undefined && !(n > f.gt)) return `${f.label} doit être > ${f.gt}`;
      return null;
    }
    default:
      if (typeof s === 'string') {
        if (f.min && s.length < f.min) return `${f.label} : ${f.min} caractère(s) minimum`;
        if (f.max && s.length > f.max) return `${f.label} : ${f.max} caractères maximum`;
      }
      return null;
  }
}

/**
 * Construit un formulaire.
 * fields: [{name,label,type,kind,required,options,min,max,hint,multiple,accept,rows,placeholder}]
 * opts: {initial, submitLabel, onSubmit(values, files), secondary:[{label,onClick(values)}], multipart}
 */
function buildForm(fields, opts = {}) {
  const init = opts.initial || {};
  const errEls = {}, inputs = {};
  const form = h('form', { class: 'form', novalidate: true });
  const banner = h('div', { class: 'form-error', role: 'alert', hidden: true });
  form.append(banner);
  for (const f of fields) {
    let el;
    const common = { id: 'f_' + f.name, name: f.name, 'aria-label': f.label };
    if (f.type === 'select') {
      el = h('select', { ...common, multiple: f.multiple },
        !f.multiple && h('option', { value: '' }, f.placeholder || '— choisir —'),
        (f.options || []).map(o => h('option', { value: o.v }, o.l)));
      const cur = init[f.name];
      if (f.multiple) [].forEach.call(el.options, o => { o.selected = Array.isArray(cur) && cur.map(String).includes(o.value); });
      else if (cur !== undefined && cur !== null) el.value = String(cur);
      if (f.multiple) el.size = Math.min(6, Math.max(3, (f.options || []).length));
    } else if (f.type === 'textarea') {
      el = h('textarea', { ...common, rows: f.rows || 4, placeholder: f.placeholder }); el.value = init[f.name] ?? '';
    } else if (f.type === 'checkbox') {
      el = h('input', { ...common, type: 'checkbox' }); el.checked = init[f.name] !== undefined ? !!init[f.name] : !!f.default;
    } else if (f.type === 'file') {
      el = h('input', { ...common, type: 'file', multiple: f.multiple, accept: f.accept });
    } else {
      el = h('input', { ...common, type: f.type || 'text', placeholder: f.placeholder, autocomplete: f.autocomplete || 'off', step: f.type === 'number' ? 'any' : undefined });
      if (init[f.name] !== undefined && init[f.name] !== null) el.value = init[f.name];
    }
    inputs[f.name] = el;
    const err = h('div', { class: 'field-error', role: 'alert' });
    errEls[f.name] = err;
    const lbl = h('label', { for: 'f_' + f.name }, f.label, f.required && h('span', { class: 'req' }, ' *'));
    form.append(h('div', { class: 'field' + (f.type === 'checkbox' ? ' check' : '') }, f.type === 'checkbox' ? [el, lbl] : [lbl, el], f.hint && h('small', { class: 'hint' }, f.hint), err));
    el.addEventListener('blur', () => { const m = checkField(f, read(f)); err.textContent = m || ''; el.classList.toggle('invalid', !!m); });
  }
  function read(f) {
    const el = inputs[f.name];
    if (f.type === 'checkbox') return el.checked;
    if (f.type === 'file') return [...el.files];
    if (f.type === 'select' && f.multiple) return [...el.selectedOptions].map(o => o.value);
    return el.value;
  }
  function collect() { const o = {}; for (const f of fields) o[f.name] = read(f); return o; }
  function showErrors(map, general) {
    for (const f of fields) { errEls[f.name].textContent = ''; inputs[f.name].classList.remove('invalid'); }
    banner.hidden = true;
    let first = null, extra = [];
    for (const [k, m] of Object.entries(map || {})) {
      if (errEls[k]) { errEls[k].textContent = m; inputs[k].classList.add('invalid'); first = first || inputs[k]; } else extra.push(m);
    }
    const msgs = [general, ...extra].filter(Boolean);
    if (msgs.length) { banner.textContent = msgs.join(' · '); banner.hidden = false; }
    if (first) first.focus();
  }
  const submitBtn = h('button', { class: 'btn primary', type: 'submit' }, opts.submitLabel || 'Enregistrer');
  const actions = h('div', { class: 'row end' }, (opts.secondary || []).map(s => h('button', { class: 'btn', type: 'button', onclick: () => run(s.onClick, s.skipValidate) }, s.label)), submitBtn);
  form.append(actions);
  async function run(handler, skip) {
    const values = collect(), errs = {};
    if (!skip) for (const f of fields) { const m = checkField(f, values[f.name]); if (m) errs[f.name] = m; }
    if (Object.keys(errs).length) return showErrors(errs, 'Veuillez corriger les champs signalés');
    showErrors({});
    submitBtn.disabled = true;
    try { await handler(values); }
    catch (e) { showErrors((e.data && e.data.fields) || {}, e.message); }
    finally { submitBtn.disabled = false; }
  }
  form.addEventListener('submit', e => { e.preventDefault(); run(opts.onSubmit); });
  form.values = collect; form.setError = showErrors;
  return form;
}
/** Valeurs d'un formulaire → JSON (champs vides retirés) */
function clean(values, numeric = []) {
  const o = {};
  for (const [k, v] of Object.entries(values)) {
    if (v === '' || v === undefined || v === null || (Array.isArray(v) && !v.length)) continue;
    o[k] = numeric.includes(k) ? Number(String(v).replace(',', '.')) : v;
  }
  return o;
}
/** Valeurs d'un formulaire → FormData (avec fichiers dans `fileField`) */
function toFormData(values, fileField = 'files', extra = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ ...values, ...extra })) {
    if (k === fileField) { (v || []).forEach(f => fd.append(fileField, f)); continue; }
    if (Array.isArray(v)) { if (v.length) fd.append(k, v.join(',')); continue; }
    if (v === '' || v === undefined || v === null) continue;
    fd.append(k, String(v));
  }
  return fd;
}

// ---------------- composants ----------------
function table(cols, rows, empty = 'Aucun élément') {
  if (!rows || !rows.length) return h('p', { class: 'empty' }, empty);
  return h('div', { class: 'tablewrap' }, h('table', {},
    h('thead', {}, h('tr', {}, cols.map(c => h('th', {}, c.h)))),
    h('tbody', {}, rows.map(r => h('tr', {}, cols.map(c => h('td', { 'data-label': c.h }, c.f(r))))))));
}
const badge = (txt, kind) => h('span', { class: 'badge ' + (kind || '') }, txt);
const card = (title, ...kids) => h('section', { class: 'card' }, title && h('h3', {}, title), ...kids);
function tabs(items, active, onChange) {
  const bar = h('div', { class: 'tabs', role: 'tablist' });
  const draw = cur => { bar.replaceChildren(...items.map(([k, l]) => h('button', { class: 'tab' + (k === cur ? ' on' : ''), role: 'tab', type: 'button', onclick: () => { draw(k); onChange(k); } }, l))); };
  draw(active); return bar;
}
const opts = (list, v, l) => list.map(x => ({ v: typeof v === 'function' ? v(x) : x[v], l: typeof l === 'function' ? l(x) : x[l] }));
