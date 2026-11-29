/* Pages de l'application, organisées par rôle. */
'use strict';

const BI_MENU = [['bi', 'Pilotage (BI)'], ['bi/finance', 'BI · Finances'], ['bi/pedagogie', 'BI · Pédagogie'], ['bi/absences', 'BI · Absences'], ['bi/risques', 'BI · Risques']];
const MENUS = {
  superadmin: [['ecoles', 'Établissements']],
  director: [['dashboard', 'Tableau de bord'], ...BI_MENU, ['eleves', 'Élèves'], ['classes', 'Classes'], ['finance', 'Finances'], ['messages', 'Messagerie'], ['annonces', 'Annonces'], ['journaux', 'Journaux']],
  admin: [['dashboard', 'Tableau de bord'], ...BI_MENU, ['users', 'Comptes'], ['eleves', 'Élèves'], ['preinscriptions', 'Pré-inscriptions'], ['classes', 'Classes'], ['matieres', 'Matières'], ['affectations', 'Affectations'], ['salles', 'Salles'], ['edt', 'Emploi du temps'], ['devoirs', 'Devoirs'], ['evaluations', 'Notes'], ['absences', 'Absences'], ['finance', 'Finances'], ['messages', 'Messagerie'], ['annonces', 'Annonces'], ['journaux', 'Journaux']],
  teacher: [['dashboard', 'Tableau de bord'], ['devoirs', 'Devoirs'], ['evaluations', 'Notes'], ['absences', 'Absences'], ['edt', 'Emploi du temps'], ['messages', 'Messagerie'], ['annonces', 'Annonces']],
  parent: [['dashboard', 'Tableau de bord'], ['enfants', 'Mes enfants'], ['devoirs', 'Devoirs'], ['paiements', 'Paiements'], ['preinscrire', 'Pré-inscrire un enfant'], ['edt', 'Emploi du temps'], ['messages', 'Messagerie'], ['annonces', 'Annonces']],
  student: [['dashboard', 'Tableau de bord'], ['devoirs', 'Mes devoirs'], ['mes-notes', 'Mes notes'], ['edt', 'Emploi du temps'], ['messages', 'Messagerie'], ['annonces', 'Annonces']],
  accountant: [['dashboard', 'Tableau de bord'], ['finance', 'Finances'], ['messages', 'Messagerie'], ['annonces', 'Annonces']],
};
const PAGES = {};
const view = () => $('#view');
const setView = (...k) => { (window.__charts || []).forEach(c => { try { c.destroy(); } catch { /* ignore */ } }); window.__charts = []; if (!view()) return; fill(view(), ...k); window.scrollTo(0, 0); };
const RO = () => S.user && S.user.role === 'director'; // directeur : consultation seule
/** Mode consultation : retire formulaires, boutons d'action (sauf téléchargement de reçu) et colonnes « Actions » vides. */
function roize(root) {
  root.querySelectorAll('.card').forEach(c => { if (c.querySelector('form')) c.remove(); });
  root.querySelectorAll('button.btn').forEach(b => { if (!/Reçu|Bulletin/.test(b.textContent)) b.remove(); });
  root.querySelectorAll('.pagehead .row:empty, td .row:empty').forEach(e => e.remove());
  root.querySelectorAll('table').forEach(t => {
    const ths = [...t.querySelectorAll('thead th')], i = ths.findIndex(x => x.textContent === 'Actions');
    if (i < 0) return;
    const cells = [...t.querySelectorAll('tbody tr')].map(r => r.children[i]);
    if (cells.every(c => c && !c.textContent.trim() && !c.querySelector('button,a'))) { ths[i].remove(); cells.forEach(c => c && c.remove()); }
  });
}
const head = (t, ...actions) => h('div', { class: 'pagehead' }, h('h2', {}, t), h('div', { class: 'row' }, actions));
const btn = (label, onclick, cls = '') => h('button', { class: 'btn small ' + cls, type: 'button', onclick }, label);
const go = hash => { location.hash = hash; };
const mid = x => Number(x);
async function formModal(title, fields, o) {
  const close = modal(title, buildForm(fields, { ...o, onSubmit: async v => { await o.onSubmit(v); close(); } }), { wide: o.wide });
  return close;
}

// =============================================================== CRUD générique
async function crudPage(c) {
  const root = h('div'); setView(root);
  async function draw() {
    let rows, fields;
    try { [rows, fields] = await Promise.all([c.load(), RO() ? [] : c.fields()]); } catch (e) { return fill(root, h('p', { class: 'form-error' }, e.message)); }
    const openForm = row => {
      const close = modal(row ? `Modifier — ${c.label}` : `Nouveau — ${c.label}`, buildForm(fields, {
        initial: row ? (c.toInitial ? c.toInitial(row) : row) : (c.defaults || {}),
        submitLabel: row ? 'Enregistrer' : 'Créer',
        onSubmit: async v => {
          const body = c.toBody ? c.toBody(v, !!row) : clean(v);
          if (row) await c.update(row, body); else await c.create(body);
          close(); toast(row ? 'Modifié avec succès' : 'Créé avec succès'); draw();
        },
      }), { wide: fields.length > 6 });
    };
    const actions = r => h('div', { class: 'row' },
      c.update && btn('Modifier', () => openForm(r)),
      c.extra && c.extra(r, draw),
      c.remove && btn('Supprimer', async () => { if (await del(c.remove(r), c.name ? c.name(r) : 'cet élément')) draw(); }, 'danger'));
    fill(root, 
      head(c.title, c.toolbar && c.toolbar(draw), c.create && h('button', { class: 'btn primary', type: 'button', onclick: () => openForm() }, '+ Nouveau')),
      c.before && c.before(rows, draw),
      card(null, table([...c.cols, { h: 'Actions', f: actions }], rows, c.empty)));
    if (RO()) roize(root);
  }
  await draw();
}

// =============================================================== AUTHENTIFICATION
const PLATEFORME = 'plateforme';
async function loginAs(school, email, password) {
  const r = await api('POST', '/auth/login', { school, email, password });
  if (school !== PLATEFORME) lsSet('school', school);
  startSession(r);
}
function showAuth(meta, schools) {
  document.body.classList.add('auth');
  const slugs = schools.map(s => s.slug);
  let sel = lsGet('school');
  if (sel !== PLATEFORME && !slugs.includes(sel)) sel = slugs[0] || PLATEFORME;
  const body = h('div'), selectBox = h('div');
  let mode = 'login';
  const schoolName = s => (s === PLATEFORME ? 'Plateforme' : (schools.find(x => x.slug === s) || {}).nom || s);
  const drawSelector = () => {
    const opts = schools.map(s => h('option', { value: s.slug, selected: s.slug === sel }, `${s.nom}${s.ville ? ' — ' + s.ville : ''}`));
    if (mode === 'login') opts.push(h('option', { value: PLATEFORME, selected: sel === PLATEFORME }, 'Plateforme (super-administrateur)'));
    const only = schools.length === 1;
    fill(selectBox,
      (only && sel !== PLATEFORME) ? h('p', { class: 'school-one' }, '🏫 ', h('b', {}, schools[0].nom), schools[0].ville ? ` — ${schools[0].ville}` : '')
        : h('div', { class: 'field' }, h('label', { for: 'f_school' }, 'Établissement'),
          h('select', { id: 'f_school', name: 'school', 'aria-label': 'Établissement', onchange: e => { sel = e.target.value; draw(); } }, opts)),
      !schools.length && mode !== 'ecole' && h('p', { class: 'form-error' }, "Aucun établissement n'est encore disponible."),
      (mode === 'login' && sel !== PLATEFORME && only) && h('button', { class: 'linkbtn', type: 'button', onclick: () => { sel = PLATEFORME; draw(); } }, 'Espace plateforme (super-administrateur)'),
      (mode === 'login' && sel === PLATEFORME && only) && h('button', { class: 'linkbtn', type: 'button', onclick: () => { sel = slugs[0]; draw(); } }, '← Retour à mon établissement'));
  };
  const demoBlock = () => {
    if (!meta.demo) return null;
    const dom = DEMO_DOMAINS[sel];
    const profils = [['admin', 'Administrateur'], ['directeur', 'Directeur'], ['prof', 'Enseignant'], ['compta', 'Comptable'], ['parent', 'Parent'], ['eleve', 'Élève']];
    const go1 = async (school, e, p) => { try { await loginAs(school, e, p); } catch (x) { toast(x.message, 'err'); } };
    return h('div', { class: 'demo' }, h('b', {}, 'Comptes de démonstration'),
      dom ? h('small', {}, `Établissement : ${schoolName(sel)} — mot de passe : Demo@1234`) : h('small', {}, 'Choisissez une école de démonstration ci-dessus.'),
      dom && h('div', { class: 'row wrap' }, profils.map(([u, l]) => btn(l, () => go1(sel, `${u}@${dom}`, 'Demo@1234')))),
      h('div', { class: 'row wrap' }, btn('Super-administrateur', () => go1(PLATEFORME, 'super@plateforme.tn', 'Super@1234'), 'ghost')));
  };
  const drawLogin = () => {
    const f = buildForm([
      { name: 'email', label: 'E-mail', type: 'email', kind: 'email', required: true, autocomplete: 'username' },
      { name: 'password', label: 'Mot de passe', type: 'password', required: true, autocomplete: 'current-password' },
    ], { submitLabel: 'Se connecter', onSubmit: async v => {
      if (!sel) throw new Error("Choisissez un établissement");
      await loginAs(sel, v.email, v.password); } });
    fill(body, f, demoBlock());
  };
  const drawReg = () => {
    if (sel === PLATEFORME) sel = slugs[0];
    fill(body, buildForm([
      { name: 'nom', label: 'Nom', kind: 'name', required: true },
      { name: 'prenom', label: 'Prénom', kind: 'name', required: true },
      { name: 'email', label: 'E-mail', type: 'email', kind: 'email', required: true },
      { name: 'telephone', label: 'Téléphone', type: 'tel', kind: 'phone', placeholder: '98 123 456' },
      { name: 'password', label: 'Mot de passe', type: 'password', kind: 'password', required: true, hint: '8 caractères minimum, avec lettre et chiffre' },
      { name: 'consent', label: "J'accepte le traitement de mes données personnelles (RGPD)", type: 'checkbox', required: true },
    ], { submitLabel: 'Créer mon compte parent', onSubmit: async v => {
      if (!sel) throw new Error("Choisissez un établissement");
      const r = await api('POST', '/auth/register', { ...clean(v), consent: v.consent, school: sel }); lsSet('school', sel); startSession(r); } }));
  };
  const drawEcole = () => fill(body, buildForm([
    { name: 'nom', label: "Nom de l'établissement", required: true, min: 3, max: 80 },
    { name: 'ville', label: 'Ville', max: 60 },
    { name: 'slug', label: 'Identifiant (facultatif)', hint: 'Minuscules, chiffres et tirets ; généré depuis le nom si vide', max: 40 },
    { name: 'admin_nom', label: "Nom de l'administrateur", kind: 'name', required: true },
    { name: 'admin_prenom', label: "Prénom de l'administrateur", kind: 'name', required: true },
    { name: 'admin_email', label: "E-mail de l'administrateur", type: 'email', kind: 'email', required: true },
    { name: 'admin_password', label: "Mot de passe de l'administrateur", type: 'password', kind: 'password', required: true, hint: '8 caractères minimum, avec lettre et chiffre' },
    { name: 'consent', label: "J'accepte le traitement des données personnelles (RGPD)", type: 'checkbox', required: true },
  ], { submitLabel: "Créer mon établissement", onSubmit: async v => {
    const r = await api('POST', '/schools/register', { ...clean(v), consent: v.consent });
    lsSet('school', r.school.slug); toast('Établissement créé : connectez-vous avec le compte administrateur'); boot();
  } }));
  const draw = () => { drawSelector(); if (mode === 'login') drawLogin(); else if (mode === 'reg') drawReg(); else drawEcole(); };
  const items = [['login', 'Connexion'], ['reg', 'Créer un compte parent']];
  if (meta.signup_ecole) items.push(['ecole', 'Créer mon établissement']);
  const bar = tabs(items, 'login', k => { mode = k; draw(); });
  draw();
  $('#app').replaceChildren(h('div', { class: 'authwrap' },
    h('div', { class: 'authcard' },
      h('h1', {}, '🏫 École primaire'),
      h('p', { class: 'muted' }, 'Plateforme de gestion scolaire multi-établissements'),
      bar, mode !== 'ecole' ? selectBox : selectBox, body)));
}
function startSession(r) {
  S.token = r.token; S.user = r.user;
  lsSet('token', r.token);
  location.hash = r.user.role === 'superadmin' ? '#/ecoles' : '#/dashboard';
  boot();
}
function logout() {
  S.token = null; S.user = null;
  try { localStorage.removeItem('token'); } catch { /* ignore */ }
  clearInterval(window.__poll);
  location.hash = '';
  boot();
}

// =============================================================== COQUE
async function showShell() {
  document.body.classList.remove('auth');
  const menu = MENUS[S.user.role];
  const nav = h('nav', { id: 'nav', 'aria-label': 'Navigation principale' }, menu.map(([k, l]) => h('a', { href: '#/' + k, 'data-k': k }, l, k === 'messages' && h('span', { class: 'dot', id: 'msgdot', hidden: true }))));
  const bell = h('button', { class: 'icon bell', type: 'button', id: 'bell', 'aria-label': 'Notifications', onclick: openNotifs }, '🔔', h('span', { class: 'dot', id: 'belldot', hidden: true }));
  $('#app').replaceChildren(
    h('header', { class: 'top' },
      h('button', { class: 'icon burger', type: 'button', 'aria-label': 'Menu', onclick: () => document.body.classList.toggle('navopen') }, '☰'),
      h('strong', { class: 'brand' }, '🏫 ', S.user.school ? S.user.school.nom : 'Plateforme'),
      h('span', { class: 'sp' }), S.user.role !== 'superadmin' && bell,
      h('a', { href: '#/profil', class: 'who' }, `${S.user.prenom} ${S.user.nom}`, h('small', {}, roleLabel(S.user.role))),
      h('button', { class: 'btn small', type: 'button', onclick: logout }, 'Déconnexion')),
    h('div', { class: 'layout' }, nav, h('main', { id: 'view', tabindex: '-1' })));
  nav.addEventListener('click', () => document.body.classList.remove('navopen'));
  if (S.user.role !== 'superadmin') { refreshCounters(); clearInterval(window.__poll); window.__poll = setInterval(refreshCounters, 30000); }
  route();
}
async function refreshCounters() {
  try {
    const [n, m] = await Promise.all([api('GET', '/notifications'), api('GET', '/messages/unread-count')]);
    const bd = $('#belldot'); if (bd) { bd.hidden = !n.unread; bd.textContent = n.unread; }
    const md = $('#msgdot'); if (md) { md.hidden = !m.count; md.textContent = m.count; }
  } catch { /* silencieux */ }
}
async function openNotifs() {
  const data = await api('GET', '/notifications');
  const body = h('div', {});
  const draw = d => fill(body, 
    h('div', { class: 'row end' }, btn('Tout marquer comme lu', async () => { await api('POST', '/notifications/read-all'); draw(await api('GET', '/notifications')); refreshCounters(); })),
    d.items.length ? h('ul', { class: 'notifs' }, d.items.map(n => h('li', { class: n.lu ? '' : 'unread' },
      h('a', { href: n.link || '#', onclick: async e => { if (!n.link) e.preventDefault(); await api('POST', `/notifications/${n.id}/read`); close(); refreshCounters(); } },
        h('b', {}, n.titre), n.corps && h('span', {}, n.corps), h('small', {}, fmtDT(n.created_at)))))) : h('p', { class: 'empty' }, 'Aucune notification'));
  draw(data);
  const close = modal(`Notifications (${data.unread} non lue${data.unread > 1 ? 's' : ''})`, body);
}

// =============================================================== ROUTEUR
let routing = false, rerun = false;
async function route() {
  if (!S.user) return;
  if (routing) { rerun = true; return; } // un seul rendu à la fois : le dernier clic gagne
  routing = true;
  try {
    do {
      rerun = false;
      const home = MENUS[S.user.role][0][0];
      const [, page = home, arg] = location.hash.split('/');
      const allowed = new Set([...MENUS[S.user.role].map(m => m[0].split('/')[0]), 'profil']);
      const key = allowed.has(page) ? page : home;
      const navKey = key === 'bi' ? (arg ? 'bi/' + arg : 'bi') : key;
      document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('on', a.dataset.k === navKey));
      setView(h('p', { class: 'muted' }, 'Chargement…'));
      try { await PAGES[key](arg); } catch (e) { setView(h('p', { class: 'form-error' }, e.message)); }
    } while (rerun);
  } finally { routing = false; }
  const v = view(); if (v) v.focus({ preventScroll: true });
}
window.addEventListener('hashchange', route);

// =============================================================== TABLEAU DE BORD
PAGES.dashboard = async () => {
  const role = S.user.role, blocks = [];
  if (role === 'admin' || role === 'director') {
    const s = await api('GET', '/stats');
    const stat = (l, v, link) => h('a', { class: 'stat', href: link || '#' }, h('b', {}, v), h('span', {}, l));
    blocks.push(h('div', { class: 'stats' }, stat('Élèves', s.eleves, '#/eleves'), stat('Enseignants', s.enseignants, '#/users'), stat('Parents', s.parents, '#/users'), stat('Classes', s.classes, '#/classes'),
      stat('Pré-inscriptions en attente', s.preinscriptions_en_attente, '#/preinscriptions'), stat('Devoirs', s.devoirs, '#/devoirs'), stat('Messages envoyés', s.messages, '#/messages'), stat('Encaissé (DT)', s.encaisse, '#/finance')));
    if (role === 'director') blocks.push(card('Pilotage de l\'établissement', h('p', {}, 'Tableaux de bord décisionnels : vue générale, finances, pédagogie, absences et détection des élèves à risque.'), h('div', { class: 'row wrap' }, h('a', { class: 'btn primary', href: '#/bi' }, '📊 Ouvrir le pilotage'), h('a', { class: 'btn', href: '#/bi/risques' }, '⚠️ Élèves à risque'))));
  } else if (role === 'teacher') {
    const [hw, cl] = await Promise.all([api('GET', '/homework'), api('GET', '/classes')]);
    blocks.push(card('Mes classes', cl.length ? h('div', { class: 'row wrap' }, cl.map(c => badge(`${c.label} (${c.effectif} élèves)`))) : h('p', { class: 'empty' }, "Aucune classe ne vous est encore affectée : contactez l'administration.")));
    blocks.push(card('Devoirs récents', table([{ h: 'Titre', f: r => h('a', { href: '#/devoirs/' + r.id }, r.titre) }, { h: 'Classe', f: r => r.classe }, { h: 'Échéance', f: r => fmtDT(r.date_remise) }, { h: 'Dépôts', f: r => `${r.nb_depots}/${r.nb_eleves}` }], hw.slice(0, 5), 'Aucun devoir publié')));
  } else if (role === 'parent') {
    const kids = await api('GET', '/students');
    blocks.push(card('Mes enfants', kids.length ? h('div', { class: 'kids' }, kids.map(k => h('a', { class: 'kid', href: '#/enfants/' + k.id }, h('b', {}, `${k.prenom} ${k.nom}`), h('span', {}, k.classe || 'Classe non affectée')))) : h('p', { class: 'empty' }, 'Aucun enfant rattaché. Utilisez « Pré-inscrire un enfant ».')));
  } else if (role === 'student') {
    const hw = await api('GET', '/homework');
    const todo = hw.filter(x => x.statut === 'non_rendu' && !x.echeance_depassee);
    blocks.push(card('Devoirs à rendre', table([{ h: 'Devoir', f: r => h('a', { href: '#/devoirs/' + r.id }, r.titre) }, { h: 'Matière', f: r => r.matiere }, { h: 'Avant le', f: r => fmtDT(r.date_remise) }], todo, 'Rien à rendre 🎉')));
  } else if (role === 'accountant') {
    const u = await api('GET', '/finance/unpaid');
    blocks.push(card('Impayés', h('p', {}, `${u.length} élève(s) avec un solde à régler — total ${money(u.reduce((a, x) => a + x.solde, 0))}`), h('a', { class: 'btn', href: '#/finance' }, 'Ouvrir les finances')));
  }
  const [an, nt] = await Promise.all([api('GET', '/announcements'), api('GET', '/notifications')]);
  blocks.push(card('Dernières annonces', an.length ? an.slice(0, 3).map(a => h('div', { class: 'ann' }, h('b', {}, a.titre), h('small', {}, `${fmtDT(a.created_at)} — ${a.auteur}`), h('p', {}, a.corps))) : h('p', { class: 'empty' }, 'Aucune annonce')));
  blocks.push(card('Notifications récentes', nt.items.length ? h('ul', { class: 'notifs' }, nt.items.slice(0, 5).map(n => h('li', { class: n.lu ? '' : 'unread' }, h('a', { href: n.link || '#/dashboard' }, h('b', {}, n.titre), n.corps && h('span', {}, n.corps), h('small', {}, fmtDT(n.created_at)))))) : h('p', { class: 'empty' }, 'Aucune notification')));
  setView(head(`Bonjour ${S.user.prenom} 👋`), ...blocks);
};

// =============================================================== PROFIL
PAGES.profil = async () => {
  const pw = buildForm([
    { name: 'ancien', label: 'Ancien mot de passe', type: 'password', required: true },
    { name: 'nouveau', label: 'Nouveau mot de passe', type: 'password', kind: 'password', required: true, hint: '8 caractères minimum, avec lettre et chiffre' },
  ], { submitLabel: 'Changer le mot de passe', onSubmit: async v => { await api('POST', '/auth/change-password', v); toast('Mot de passe modifié'); pw.reset(); } });
  setView(head('Mon profil'),
    card('Informations', h('p', {}, h('b', {}, 'Nom : '), `${S.user.prenom} ${S.user.nom}`), h('p', {}, h('b', {}, 'E-mail : '), S.user.email), h('p', {}, h('b', {}, 'Rôle : '), roleLabel(S.user.role)), S.user.school && h('p', {}, h('b', {}, 'Établissement : '), `${S.user.school.nom}${S.user.school.ville ? ' — ' + S.user.school.ville : ''}`)),
    card('Sécurité', pw),
    S.user.role !== 'superadmin' && card('Mes données (RGPD)', h('p', { class: 'muted' }, 'Vous pouvez télécharger une copie de vos données personnelles.'), btn('Exporter mes données', () => downloadFile('/me/export', 'mes-donnees.json'))));
};

// =============================================================== COMPTES (admin)
PAGES.users = async () => {
  let role = '', q = '';
  const root = h('div'); setView(root);
  async function draw() {
    const rows = await api('GET', `/users?role=${role}&q=${encodeURIComponent(q)}`);
    const baseFields = [
      { name: 'nom', label: 'Nom', kind: 'name', required: true }, { name: 'prenom', label: 'Prénom', kind: 'name', required: true },
      { name: 'email', label: 'E-mail', type: 'email', kind: 'email', required: true }, { name: 'telephone', label: 'Téléphone', type: 'tel', kind: 'phone' },
    ];
    const form = row => {
      const fields = row ? [...baseFields, { name: 'password', label: 'Nouveau mot de passe', type: 'password', kind: 'password', hint: 'Laisser vide pour ne pas changer' }]
        : [{ name: 'role', label: 'Type de compte', type: 'select', required: true, options: Object.entries(ROLE_FR).map(([v, l]) => ({ v, l })) }, ...baseFields, { name: 'password', label: 'Mot de passe', type: 'password', kind: 'password', required: true, hint: '8 caractères minimum, avec lettre et chiffre' }];
      const close = modal(row ? 'Modifier le compte' : 'Créer un compte', buildForm(fields, { initial: row || {}, onSubmit: async v => { if (row) await api('PUT', '/users/' + row.id, clean(v)); else await api('POST', '/users', clean(v)); close(); toast(row ? 'Compte modifié' : 'Compte créé'); draw(); } }));
    };
    fill(root, head('Comptes utilisateurs', h('button', { class: 'btn primary', onclick: () => form() }, '+ Créer un compte')),
      h('div', { class: 'row wrap filters' },
        h('select', { 'aria-label': 'Filtrer par rôle', onchange: e => { role = e.target.value; draw(); } }, h('option', { value: '' }, 'Tous les rôles'), Object.entries(ROLE_FR).map(([v, l]) => h('option', { value: v, selected: v === role }, l))),
        h('input', { type: 'search', placeholder: 'Rechercher nom / e-mail', value: q, 'aria-label': 'Recherche', onkeydown: e => { if (e.key === 'Enter') { q = e.target.value; draw(); } } })),
      card(null, table([
        { h: 'Nom', f: r => `${r.prenom} ${r.nom}` }, { h: 'E-mail', f: r => r.email }, { h: 'Rôle', f: r => badge(ROLE_FR[r.role], r.role) },
        { h: 'Statut', f: r => badge(r.actif ? 'Actif' : 'Désactivé', r.actif ? 'ok' : 'off') },
        { h: 'Actions', f: r => h('div', { class: 'row' }, btn('Modifier', () => form(r)),
          btn(r.actif ? 'Désactiver' : 'Activer', async () => { try { await api('PUT', '/users/' + r.id, { actif: !r.actif }); toast('Statut modifié'); draw(); } catch (e) { toast(e.message, 'err'); } }),
          btn('Supprimer', async () => { if (await del('/users/' + r.id, `le compte de ${r.prenom} ${r.nom}`)) draw(); }, 'danger')) }], rows)));
  }
  await draw();
};

// =============================================================== CLASSES / MATIÈRES / SALLES / AFFECTATIONS
const NIV = ['CP', 'CE1', 'CE2', 'CM1', 'CM2'];
PAGES.classes = () => crudPage({
  title: 'Classes', label: 'classe', load: () => api('GET', '/classes'),
  fields: async () => { const t = await api('GET', '/users?role=teacher'); return [
    { name: 'niveau', label: 'Niveau', type: 'select', required: true, options: NIV.map(n => ({ v: n, l: n })) },
    { name: 'section', label: 'Section', required: true, max: 10, placeholder: 'A' },
    { name: 'capacite', label: 'Capacité maximale', kind: 'int', required: true, min: 1, max: 60 },
    { name: 'teacher_id', label: 'Enseignant titulaire', type: 'select', options: opts(t, 'id', x => `${x.prenom} ${x.nom}`) }]; },
  toInitial: r => r, create: b => api('POST', '/classes', b), update: (r, b) => api('PUT', '/classes/' + r.id, b), remove: r => '/classes/' + r.id, name: r => `la classe ${r.label}`,
  cols: [{ h: 'Classe', f: r => r.label }, { h: 'Année', f: r => r.annee_scolaire }, { h: 'Effectif', f: r => `${r.effectif} / ${r.capacite}` }, { h: 'Titulaire', f: r => r.titulaire || '—' }],
});
PAGES.matieres = () => crudPage({
  title: 'Matières', label: 'matière', load: () => api('GET', '/matieres'),
  fields: async () => [{ name: 'nom', label: 'Nom', required: true, min: 2, max: 60 }, { name: 'coefficient', label: 'Coefficient', kind: 'num', required: true, min: 0.5, max: 10 },
    { name: 'niveau', label: 'Niveau', type: 'select', options: [{ v: 'Tous', l: 'Tous les niveaux' }, ...NIV.map(n => ({ v: n, l: n }))] }],
  defaults: { niveau: 'Tous' }, create: b => api('POST', '/matieres', b), update: (r, b) => api('PUT', '/matieres/' + r.id, b), remove: r => '/matieres/' + r.id, name: r => `la matière ${r.nom}`,
  cols: [{ h: 'Matière', f: r => r.nom }, { h: 'Coefficient', f: r => r.coefficient }, { h: 'Niveau', f: r => r.niveau }],
});
PAGES.salles = () => crudPage({
  title: 'Salles', label: 'salle', load: () => api('GET', '/salles'),
  fields: async () => [{ name: 'nom', label: 'Nom', required: true, max: 40 }, { name: 'capacite', label: 'Capacité', kind: 'int', required: true, min: 1, max: 200 }, { name: 'disponible', label: 'Disponible', type: 'checkbox', default: true }],
  create: b => api('POST', '/salles', b), update: (r, b) => api('PUT', '/salles/' + r.id, b), remove: r => '/salles/' + r.id, name: r => `la salle ${r.nom}`,
  toBody: v => ({ ...clean(v), disponible: v.disponible }),
  cols: [{ h: 'Salle', f: r => r.nom }, { h: 'Capacité', f: r => r.capacite }, { h: 'Disponibilité', f: r => badge(r.disponible ? 'Disponible' : 'Indisponible', r.disponible ? 'ok' : 'off') }],
});
PAGES.affectations = async () => {
  const [teachers, mats, cls] = await Promise.all([api('GET', '/users?role=teacher'), api('GET', '/matieres'), api('GET', '/classes')]);
  const root = h('div'); setView(root);
  async function draw() {
    const rows = await api('GET', '/assignments');
    const form = buildForm([
      { name: 'teacher_id', label: 'Enseignant', type: 'select', required: true, options: opts(teachers, 'id', x => `${x.prenom} ${x.nom}`) },
      { name: 'matiere_id', label: 'Matière', type: 'select', required: true, options: opts(mats, 'id', m => `${m.nom} (${m.niveau})`) },
      { name: 'classe_id', label: 'Classe', type: 'select', required: true, options: opts(cls, 'id', 'label') },
    ], { submitLabel: 'Affecter', onSubmit: async v => { await api('POST', '/assignments', clean(v)); toast('Affectation créée'); draw(); } });
    fill(root, head('Affectations enseignant ↔ matière ↔ classe'), card('Nouvelle affectation', form),
      card(null, table([{ h: 'Enseignant', f: r => r.enseignant }, { h: 'Matière', f: r => r.matiere }, { h: 'Classe', f: r => r.classe },
        { h: 'Actions', f: r => btn('Retirer', async () => { if (await del('/assignments/' + r.id, 'cette affectation')) draw(); }, 'danger') }], rows)));
  }
  await draw();
};

// =============================================================== ÉLÈVES (admin)
PAGES.eleves = async () => {
  const [parents, cls] = await Promise.all([RO() ? [] : api('GET', '/users?role=parent'), api('GET', '/classes')]);
  let q = '', cf = '';
  const root = h('div'); setView(root);
  const fields = [
    { name: 'nom', label: 'Nom', kind: 'name', required: true }, { name: 'prenom', label: 'Prénom', kind: 'name', required: true },
    { name: 'date_naissance', label: 'Date de naissance', type: 'date', required: true }, { name: 'sexe', label: 'Sexe', type: 'select', required: true, options: [{ v: 'M', l: 'Garçon' }, { v: 'F', l: 'Fille' }] },
    { name: 'classe_id', label: 'Classe', type: 'select', options: opts(cls, 'id', c => `${c.label} (${c.effectif}/${c.capacite})`), hint: 'Vide = affectation automatique selon l’âge' },
    { name: 'parent_ids', label: 'Parents / tuteurs', type: 'select', multiple: true, options: opts(parents, 'id', p => `${p.prenom} ${p.nom} — ${p.email}`), hint: 'Ctrl/Cmd + clic pour en choisir plusieurs' },
    { name: 'adresse', label: 'Adresse', max: 200 }, { name: 'antecedents_medicaux', label: 'Antécédents médicaux', type: 'textarea', max: 1000, rows: 2 },
    { name: 'student_email', label: 'E-mail du compte élève (facultatif)', type: 'email', kind: 'email' },
    { name: 'student_password', label: 'Mot de passe du compte élève', type: 'password', kind: 'password' },
  ];
  async function draw() {
    const rows = await api('GET', `/students?q=${encodeURIComponent(q)}${cf ? '&classe_id=' + cf : ''}`);
    const open = row => {
      const close = modal(row ? 'Modifier le dossier élève' : 'Inscrire un élève', buildForm(fields, {
        initial: row ? { ...row, parent_ids: row.parents.map(p => p.id), student_email: row.compte_eleve && row.compte_eleve.email } : {},
        onSubmit: async v => { const b = clean(v); if (row) await api('PUT', '/students/' + row.id, b); else { const r = await api('POST', '/students', b); if (r.warning) toast(r.warning, 'err'); } close(); toast('Dossier enregistré'); draw(); } }), { wide: true });
    };
    const importer = () => {
      let csvText = '';
      const out = h('div');
      const file = h('input', { type: 'file', accept: '.csv,text/csv', 'aria-label': 'Fichier CSV', onchange: async e => { csvText = await e.target.files[0].text(); } });
      const run = async dry => {
        if (!csvText) return toast('Choisissez un fichier CSV', 'err');
        try {
          const r = await api('POST', '/students/import' + (dry ? '?dry=true' : ''), { csv: csvText });
          fill(out, h('p', {}, dry ? `Simulation : ${r.imported} ligne(s) valide(s)` : `${r.imported} élève(s) importé(s)`),
            r.errors.length ? h('ul', { class: 'errlist' }, r.errors.map(x => h('li', {}, `Ligne ${x.ligne} : ${x.erreur}`))) : null);
          if (!dry) draw();
        } catch (e) { toast(e.message, 'err'); }
      };
      modal('Importer des élèves (CSV)', h('div', {}, h('p', { class: 'muted' }, 'Colonnes : nom;prenom;date_naissance;sexe;classe;parent_emails (séparateur ; ou ,)'), file,
        h('div', { class: 'row' }, btn('Simuler', () => run(true)), btn('Importer', () => run(false), 'primary')), out), { wide: true });
    };
    const photo = r => {
      const f = h('input', { type: 'file', accept: 'image/png,image/jpeg', 'aria-label': 'Photo' });
      const close = modal('Photo — ' + r.prenom, h('div', {}, f, h('div', { class: 'row end' }, btn('Envoyer', async () => {
        if (!f.files[0]) return toast('Choisissez une image', 'err');
        const fd = new FormData(); fd.append('photo', f.files[0]);
        try { await api('POST', `/students/${r.id}/photo`, fd); toast('Photo enregistrée'); close(); } catch (e) { toast(e.message, 'err'); }
      }, 'primary'))));
    };
    fill(root, head('Élèves', btn('Importer CSV', importer), btn('Exporter CSV', () => downloadFile('/students/export.csv', 'eleves.csv')), h('button', { class: 'btn primary', onclick: () => open() }, '+ Inscrire un élève')),
      h('div', { class: 'row wrap filters' },
        h('input', { type: 'search', placeholder: 'Rechercher un élève', value: q, 'aria-label': 'Recherche', onkeydown: e => { if (e.key === 'Enter') { q = e.target.value; draw(); } } }),
        h('select', { 'aria-label': 'Classe', onchange: e => { cf = e.target.value; draw(); } }, h('option', { value: '' }, 'Toutes les classes'), cls.map(c => h('option', { value: c.id, selected: String(c.id) === cf }, c.label)))),
      card(null, table([{ h: 'Élève', f: r => `${r.prenom} ${r.nom}` }, { h: 'Naissance', f: r => r.date_naissance }, { h: 'Classe', f: r => r.classe || '—' },
        { h: 'Parents', f: r => r.parents.map(p => `${p.prenom} ${p.nom}`).join(', ') || '—' }, { h: 'Compte', f: r => (r.compte_eleve ? badge('Oui', 'ok') : '—') },
        { h: 'Actions', f: r => h('div', { class: 'row' }, btn('Modifier', () => open(r)), btn('Photo', () => photo(r)), btn('Bulletin', () => downloadFile(`/students/${r.id}/bulletin.pdf`, `bulletin-${r.nom}.pdf`)),
          btn('Supprimer', async () => { if (await del('/students/' + r.id, `${r.prenom} ${r.nom}`)) draw(); }, 'danger')) }], rows)));
    if (RO()) roize(root);
  }
  await draw();
};

// =============================================================== PRÉ-INSCRIPTIONS
PAGES.preinscriptions = async () => {
  const cls = await api('GET', '/classes');
  const root = h('div'); setView(root);
  async function draw() {
    const rows = await api('GET', '/preinscriptions');
    const accept = p => {
      const close = modal('Accepter la pré-inscription', buildForm([{ name: 'classe_id', label: 'Classe', type: 'select', options: opts(cls, 'id', c => `${c.label} (${c.effectif}/${c.capacite})`), hint: 'Vide = affectation automatique' }],
        { submitLabel: 'Accepter', onSubmit: async v => { await api('POST', `/preinscriptions/${p.id}/accept`, clean(v)); close(); toast('Inscription acceptée, le parent est notifié'); draw(); } }));
    };
    const reject = p => {
      const close = modal('Refuser la pré-inscription', buildForm([{ name: 'motif', label: 'Motif du refus', type: 'textarea', required: true, min: 3, max: 300 }],
        { submitLabel: 'Refuser', onSubmit: async v => { await api('POST', `/preinscriptions/${p.id}/reject`, v); close(); toast('Refus enregistré'); draw(); } }));
    };
    const lab = { en_attente: ['En attente', 'warn'], acceptee: ['Acceptée', 'ok'], refusee: ['Refusée', 'off'] };
    fill(root, head('Pré-inscriptions'), card(null, table([
      { h: 'Enfant', f: r => `${r.prenom} ${r.nom}` }, { h: 'Naissance', f: r => r.date_naissance }, { h: 'Niveau', f: r => r.niveau || '—' }, { h: 'Parent', f: r => `${r.parent} (${r.parent_email})` },
      { h: 'Statut', f: r => [badge(...lab[r.statut]), r.motif_rejet && h('small', {}, ' ' + r.motif_rejet)] },
      { h: 'Actions', f: r => r.statut === 'en_attente' ? h('div', { class: 'row' }, btn('Accepter', () => accept(r), 'primary'), btn('Refuser', () => reject(r), 'danger')) : '—' }], rows)));
  }
  await draw();
};
PAGES.preinscrire = async () => {
  const root = h('div'); setView(root);
  async function draw() {
    const rows = await api('GET', '/preinscriptions');
    const lab = { en_attente: ['En attente', 'warn'], acceptee: ['Acceptée', 'ok'], refusee: ['Refusée', 'off'] };
    const form = buildForm([
      { name: 'nom', label: "Nom de l'enfant", kind: 'name', required: true }, { name: 'prenom', label: "Prénom de l'enfant", kind: 'name', required: true },
      { name: 'date_naissance', label: 'Date de naissance', type: 'date', required: true }, { name: 'sexe', label: 'Sexe', type: 'select', required: true, options: [{ v: 'M', l: 'Garçon' }, { v: 'F', l: 'Fille' }] },
      { name: 'niveau', label: 'Niveau souhaité', type: 'select', options: NIV.map(n => ({ v: n, l: n })) }, { name: 'adresse', label: 'Adresse', max: 200 },
      { name: 'antecedents_medicaux', label: 'Antécédents médicaux', type: 'textarea', rows: 2, max: 1000 },
    ], { submitLabel: 'Envoyer la demande', onSubmit: async v => { await api('POST', '/preinscriptions', clean(v)); toast('Demande envoyée à l’administration'); draw(); } });
    fill(root, head('Pré-inscription en ligne'), card('Nouvelle demande', form), card('Mes demandes', table([
      { h: 'Enfant', f: r => `${r.prenom} ${r.nom}` }, { h: 'Statut', f: r => [badge(...lab[r.statut]), r.motif_rejet && h('small', {}, ' ' + r.motif_rejet)] },
      { h: 'Actions', f: r => r.statut === 'en_attente' ? btn('Annuler', async () => { if (await del('/preinscriptions/' + r.id, 'cette demande')) draw(); }, 'danger') : '—' }], rows, 'Aucune demande')));
  }
  await draw();
};

// =============================================================== EMPLOI DU TEMPS
PAGES.edt = async () => {
  const role = S.user.role;
  const root = h('div'); setView(root);
  let student = null, kids = [];
  if (role === 'parent' || role === 'student') { kids = await api('GET', '/students'); student = kids[0] && kids[0].id; }
  const canEdit = role === 'admin' || role === 'teacher';
  const [cls, mats, teachers, salles] = canEdit ? await Promise.all([api('GET', '/classes'), api('GET', '/matieres'), role === 'admin' ? api('GET', '/users?role=teacher') : Promise.resolve([S.user]), api('GET', '/salles')]) : [[], [], [], []];
  const JOURS = ['', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
  let cf = '';
  async function draw() {
    let rows = [];
    if (canEdit) rows = await api('GET', '/timetable' + (cf ? '?classe_id=' + cf : ''));
    else if (student) rows = await api('GET', '/timetable?student_id=' + student);
    const form = () => {
      const close = modal('Ajouter un créneau', buildForm([
        { name: 'classe_id', label: 'Classe', type: 'select', required: true, options: opts(cls, 'id', 'label') },
        { name: 'matiere_id', label: 'Matière', type: 'select', required: true, options: opts(mats, 'id', m => `${m.nom}`) },
        ...(role === 'admin' ? [{ name: 'teacher_id', label: 'Enseignant', type: 'select', required: true, options: opts(teachers, 'id', x => `${x.prenom} ${x.nom}`) }] : []),
        { name: 'salle_id', label: 'Salle', type: 'select', options: opts(salles, 'id', s => s.nom + (s.disponible ? '' : ' (indisponible)')) },
        { name: 'jour', label: 'Jour', type: 'select', required: true, options: JOURS.slice(1).map((j, i) => ({ v: i + 1, l: j })) },
        { name: 'debut', label: 'Début', type: 'time', required: true }, { name: 'fin', label: 'Fin', type: 'time', required: true },
      ], { onSubmit: async v => { await api('POST', '/timetable', clean(v)); close(); toast('Créneau ajouté'); draw(); } }));
    };
    fill(root, head('Emploi du temps', canEdit && h('button', { class: 'btn primary', onclick: form }, '+ Ajouter un créneau')),
      role === 'admin' && h('div', { class: 'row filters' }, h('select', { 'aria-label': 'Classe', onchange: e => { cf = e.target.value; draw(); } }, h('option', { value: '' }, 'Toutes les classes'), cls.map(c => h('option', { value: c.id, selected: String(c.id) === cf }, c.label)))),
      kids.length > 1 && h('div', { class: 'row filters' }, h('select', { 'aria-label': 'Enfant', onchange: e => { student = e.target.value; draw(); } }, kids.map(k => h('option', { value: k.id, selected: String(k.id) === String(student) }, `${k.prenom} ${k.nom}`)))),
      h('div', { class: 'week', role: 'list', 'aria-label': 'Vue hebdomadaire' }, JOURS.slice(1).map((j, i) => {
        const slots = rows.filter(r => r.jour === i + 1);
        return h('div', { class: 'daycol', role: 'listitem' }, h('h4', {}, j),
          slots.length ? slots.map(r => h('div', { class: 'slot' }, h('b', {}, `${r.debut} – ${r.fin}`), h('span', {}, r.matiere), h('small', {}, `${r.classe} · ${r.enseignant}${r.salle ? ' · ' + r.salle : ''}`),
            canEdit && btn('Supprimer', async () => { if (await del('/timetable/' + r.id, 'ce créneau')) draw(); }, 'danger'))) : h('p', { class: 'empty small' }, '—'));
      })));
  }
  await draw();
};

// =============================================================== NOTES & BULLETINS
function gradesView(sid, name) {
  const root = h('div');
  async function draw(t = '') {
    const g = await api('GET', `/students/${sid}/grades${t ? '?trimestre=' + t : ''}`);
    fill(root, 
      h('div', { class: 'row wrap filters' }, h('select', { 'aria-label': 'Trimestre', onchange: e => draw(e.target.value) }, h('option', { value: '' }, 'Année complète'), [1, 2, 3].map(n => h('option', { value: n, selected: String(n) === String(t) }, 'Trimestre ' + n))),
        btn('📄 Télécharger le bulletin PDF', () => downloadFile(`/students/${sid}/bulletin.pdf${t ? '?trimestre=' + t : ''}`, `bulletin-${name}.pdf`))),
      h('div', { class: 'avg' }, 'Moyenne générale : ', h('b', {}, g.moyenne_generale === null ? '—' : g.moyenne_generale.toFixed(2) + ' / 20')),
      g.matieres.length ? g.matieres.map(m => card(`${m.matiere} — moyenne ${m.moyenne.toFixed(2)}/20 (coef. ${m.coefficient})`,
        table([{ h: 'Évaluation', f: e => e.titre }, { h: 'Type', f: e => (e.type === 'controle_continu' ? 'Contrôle continu' : 'Examen trimestriel') }, { h: 'Trim.', f: e => e.trimestre }, { h: 'Date', f: e => e.date }, { h: 'Note', f: e => `${e.valeur} / ${e.bareme}` }, { h: 'Commentaire', f: e => e.commentaire || '' }], m.evaluations))) : h('p', { class: 'empty' }, 'Aucune note pour cette période'));
  }
  draw(); return root;
}
PAGES['mes-notes'] = async () => {
  const kids = await api('GET', '/students');
  if (!kids.length) return setView(head('Mes notes'), card(null, h('p', { class: 'empty' }, 'Votre compte n’est pas encore lié à un dossier élève.')));
  setView(head('Mes notes'), gradesView(kids[0].id, kids[0].nom));
};

PAGES.evaluations = async () => {
  const asg = await api('GET', '/assignments');
  const root = h('div'); setView(root);
  async function list() {
    const rows = await api('GET', '/evaluations');
    const create = () => {
      const close = modal('Nouvelle évaluation', buildForm([
        { name: 'aff', label: 'Classe — matière', type: 'select', required: true, options: asg.map(a => ({ v: `${a.classe_id}:${a.matiere_id}`, l: `${a.classe} — ${a.matiere}${S.user.role === 'admin' ? ' (' + a.enseignant + ')' : ''}` })) },
        { name: 'titre', label: 'Titre', required: true, min: 2, max: 100 },
        { name: 'type', label: 'Type', type: 'select', required: true, options: [{ v: 'controle_continu', l: 'Contrôle continu' }, { v: 'examen_trimestriel', l: 'Examen trimestriel' }] },
        { name: 'trimestre', label: 'Trimestre', type: 'select', required: true, options: [1, 2, 3].map(n => ({ v: n, l: 'Trimestre ' + n })) },
        { name: 'date', label: 'Date', type: 'date', required: true }, { name: 'bareme', label: 'Barème (sur)', kind: 'num', min: 1, max: 100, placeholder: '20' },
      ], { onSubmit: async v => { const [c, m] = v.aff.split(':'); const b = clean({ ...v, classe_id: c, matiere_id: m }); delete b.aff; const a = asg.find(x => `${x.classe_id}:${x.matiere_id}` === v.aff); if (S.user.role === 'admin') b.teacher_id = a.teacher_id; await api('POST', '/evaluations', b); close(); toast('Évaluation créée'); list(); } }));
    };
    fill(root, head('Évaluations et notes', h('button', { class: 'btn primary', onclick: create }, '+ Nouvelle évaluation')), card(null, table([
      { h: 'Titre', f: r => r.titre }, { h: 'Classe', f: r => r.classe }, { h: 'Matière', f: r => r.matiere }, { h: 'Trim.', f: r => r.trimestre }, { h: 'Date', f: r => r.date }, { h: 'Notes saisies', f: r => r.nb_notes },
      { h: 'Actions', f: r => h('div', { class: 'row' }, btn('Saisir les notes', () => grid(r), 'primary'), btn('Supprimer', async () => { if (await del('/evaluations/' + r.id, 'cette évaluation')) list(); }, 'danger')) }], rows, 'Aucune évaluation')));
  }
  async function grid(ev) {
    const d = await api('GET', `/evaluations/${ev.id}/notes`);
    const inputs = {};
    const body = h('div', {}, h('p', { class: 'muted' }, `${ev.titre} — ${ev.classe} — ${ev.matiere} — note sur ${ev.bareme}. Laisser vide pour effacer.`),
      h('div', { class: 'tablewrap' }, h('table', {}, h('thead', {}, h('tr', {}, ['Élève', 'Note', 'Commentaire'].map(x => h('th', {}, x)))),
        h('tbody', {}, d.eleves.map(s => { const n = h('input', { type: 'number', step: '0.25', min: 0, max: ev.bareme, value: s.valeur ?? '', 'aria-label': 'Note ' + s.nom }); const c = h('input', { type: 'text', maxlength: 300, value: s.commentaire || '', 'aria-label': 'Commentaire ' + s.nom }); inputs[s.student_id] = [n, c];
          return h('tr', {}, h('td', {}, `${s.prenom} ${s.nom}`), h('td', {}, n), h('td', {}, c)); })))),
      h('div', { class: 'form-error', id: 'gridErr', hidden: true }),
      h('div', { class: 'row end' }, btn('Enregistrer les notes', async () => {
        const notes = Object.entries(inputs).map(([id, [n, c]]) => ({ student_id: Number(id), valeur: n.value, commentaire: c.value }));
        try { const r = await api('PUT', `/evaluations/${ev.id}/notes`, { notes }); toast(`${r.enregistrees} note(s) enregistrée(s), parents et élèves notifiés`); close(); list(); }
        catch (e) { const el = $('#gridErr'); el.hidden = false; el.textContent = e.message + (e.data && e.data.fields ? ' — ' + Object.values(e.data.fields).join(' ; ') : ''); }
      }, 'primary')));
    const close = modal('Saisie des notes', body, { wide: true });
  }
  await list();
};

// =============================================================== ABSENCES
PAGES.absences = async () => {
  const studs = await api('GET', '/students');
  const root = h('div'); setView(root);
  let sid = studs[0] && studs[0].id;
  async function draw() {
    const rows = sid ? await api('GET', '/absences?student_id=' + sid) : [];
    const today = new Date().toISOString().slice(0, 10);
    const form = buildForm([
      { name: 'student_id', label: 'Élève', type: 'select', required: true, options: opts(studs, 'id', s => `${s.prenom} ${s.nom} (${s.classe || '—'})`) },
      { name: 'date', label: 'Date', type: 'date', required: true }, { name: 'periode', label: 'Période', type: 'select', required: true, options: [{ v: 'matin', l: 'Matin' }, { v: 'apres-midi', l: 'Après-midi' }, { v: 'journee', l: 'Journée entière' }] },
      { name: 'motif', label: 'Motif', max: 300 },
    ], { initial: { student_id: sid, date: today }, submitLabel: 'Enregistrer l’absence', onSubmit: async v => { await api('POST', '/absences', clean(v)); toast('Absence enregistrée, parent notifié'); sid = Number(v.student_id); draw(); } });
    fill(root, head('Absences'), card('Signaler une absence', form),
      h('div', { class: 'row filters' }, h('select', { 'aria-label': 'Voir les absences de', onchange: e => { sid = e.target.value; draw(); } }, studs.map(s => h('option', { value: s.id, selected: s.id === Number(sid) }, `${s.prenom} ${s.nom}`)))),
      card('Historique', table([{ h: 'Date', f: r => r.date }, { h: 'Période', f: r => r.periode }, { h: 'Motif', f: r => r.motif || '—' }, { h: 'Justification', f: r => (r.justifiee ? badge('Justifiée', 'ok') + ' ' + (r.justification || '') : badge('Non justifiée', 'warn')) },
        { h: 'Actions', f: r => btn('Supprimer', async () => { if (await del('/absences/' + r.id, 'cette absence')) draw(); }, 'danger') }], rows, 'Aucune absence')));
  }
  await draw();
};

// =============================================================== PARENT : MES ENFANTS
PAGES.enfants = async arg => {
  const kids = await api('GET', '/students');
  if (!kids.length) return setView(head('Mes enfants'), card(null, h('p', { class: 'empty' }, 'Aucun enfant rattaché à votre compte pour le moment.'), h('a', { class: 'btn primary', href: '#/preinscrire' }, 'Pré-inscrire un enfant')));
  const k = kids.find(x => String(x.id) === arg) || kids[0];
  const pane = h('div');
  const show = async tab => {
    if (tab === 'notes') fill(pane, gradesView(k.id, k.nom));
    else if (tab === 'absences') {
      const rows = await api('GET', '/absences?student_id=' + k.id);
      const justify = a => { const close = modal('Justifier l’absence', buildForm([{ name: 'texte', label: 'Justification', type: 'textarea', required: true, min: 5, max: 500 }], { submitLabel: 'Envoyer', onSubmit: async v => { await api('POST', `/absences/${a.id}/justify`, v); close(); toast('Justification envoyée'); show('absences'); } })); };
      fill(pane, table([{ h: 'Date', f: r => r.date }, { h: 'Période', f: r => r.periode }, { h: 'Motif', f: r => r.motif || '—' }, { h: 'Statut', f: r => (r.justifiee ? badge('Justifiée', 'ok') : badge('Non justifiée', 'warn')) },
        { h: 'Actions', f: r => (r.justifiee ? r.justification : btn('Justifier', () => justify(r), 'primary')) }], rows, 'Aucune absence 🎉'));
    } else if (tab === 'paiements') {
      const [b, pays] = await Promise.all([api('GET', `/students/${k.id}/balance`), api('GET', `/payments?student_id=${k.id}`)]);
      fill(pane, h('div', { class: 'stats' }, h('div', { class: 'stat' }, h('b', {}, money(b.du)), h('span', {}, 'Total dû')), h('div', { class: 'stat' }, h('b', {}, money(b.paye)), h('span', {}, 'Payé')), h('div', { class: 'stat' }, h('b', {}, money(b.solde)), h('span', {}, 'Solde restant'))),
        table([{ h: 'Date', f: r => r.date_paiement }, { h: 'Montant', f: r => money(r.montant) }, { h: 'Mode', f: r => r.mode }, { h: 'Reçu', f: r => btn('📄 PDF', () => downloadFile(`/payments/${r.id}/receipt`, `recu-${r.receipt_no}.pdf`)) }], pays, 'Aucun paiement'));
    } else if (tab === 'devoirs') {
      const hw = await api('GET', '/homework?student_id=' + k.id);
      fill(pane, table([{ h: 'Devoir', f: r => h('a', { href: '#/devoirs/' + r.id }, r.titre) }, { h: 'Matière', f: r => r.matiere }, { h: 'Échéance', f: r => fmtDT(r.date_remise) }, { h: 'Statut', f: r => statusBadge(r.statut) }, { h: 'Note', f: r => (r.depot && r.depot.note !== null ? `${r.depot.note}/${r.bareme}` : '—') }], hw, 'Aucun devoir'));
    }
  };
  const bar = tabs([['notes', 'Notes & bulletin'], ['devoirs', 'Devoirs'], ['absences', 'Absences'], ['paiements', 'Paiements']], 'notes', show);
  setView(head('Mes enfants'), kids.length > 1 && h('div', { class: 'row wrap' }, kids.map(x => h('a', { class: 'btn small' + (x.id === k.id ? ' primary' : ''), href: '#/enfants/' + x.id }, `${x.prenom} ${x.nom}`))),
    card(`${k.prenom} ${k.nom}`, h('p', { class: 'muted' }, `${k.classe || 'Classe non affectée'} — né(e) le ${k.date_naissance}`), bar, pane));
  show('notes');
};
PAGES.paiements = async () => {
  const kids = await api('GET', '/students');
  const out = [];
  for (const k of kids) {
    const [b, pays] = await Promise.all([api('GET', `/students/${k.id}/balance`), api('GET', `/payments?student_id=${k.id}`)]);
    out.push(card(`${k.prenom} ${k.nom} — solde restant : ${money(b.solde)}`, table([{ h: 'Date', f: r => r.date_paiement }, { h: 'Montant', f: r => money(r.montant) }, { h: 'Mode', f: r => r.mode }, { h: 'Reçu', f: r => btn('📄 PDF', () => downloadFile(`/payments/${r.id}/receipt`, `recu-${r.receipt_no}.pdf`)) }], pays, 'Aucun paiement')));
  }
  setView(head('Paiements'), ...(out.length ? out : [card(null, h('p', { class: 'empty' }, 'Aucun enfant rattaché'))]));
};

// =============================================================== DEVOIRS
const STAT = { non_rendu: ['Non rendu', 'off'], rendu: ['Rendu', 'ok'], en_retard: ['Rendu en retard', 'warn'], note: ['Noté', 'info'] };
const statusBadge = s => badge(...STAT[s]);
PAGES.devoirs = async arg => {
  if (arg) return homeworkDetail(Number(arg));
  const role = S.user.role;
  const rows = await api('GET', '/homework');
  if (role === 'teacher' || role === 'admin') {
    const asg = await api('GET', '/assignments');
    const create = () => {
      const close = modal('Publier un devoir', buildForm([
        { name: 'aff', label: 'Classe — matière', type: 'select', required: true, options: asg.map(a => ({ v: `${a.classe_id}:${a.matiere_id}`, l: `${a.classe} — ${a.matiere}` })) },
        { name: 'titre', label: 'Titre', required: true, min: 2, max: 120 }, { name: 'description', label: 'Consignes', type: 'textarea', max: 3000 },
        { name: 'date_remise', label: 'À rendre avant le', type: 'datetime-local', required: true }, { name: 'bareme', label: 'Barème (sur)', kind: 'num', min: 1, max: 100, placeholder: '20' },
        { name: 'files', label: 'Pièces jointes (5 Mo max)', type: 'file', multiple: true, hint: 'PDF, images, documents Office, zip' },
      ], { submitLabel: 'Publier', onSubmit: async v => { const [c, m] = v.aff.split(':'); const x = { ...v, classe_id: c, matiere_id: m }; delete x.aff; await api('POST', '/homework', toFormData(x)); close(); toast('Devoir publié — élèves et parents notifiés'); PAGES.devoirs(); } }), { wide: true });
    };
    return setView(head('Devoirs', role === 'teacher' && h('button', { class: 'btn primary', onclick: create }, '+ Publier un devoir')), card(null, table([
      { h: 'Titre', f: r => h('a', { href: '#/devoirs/' + r.id }, r.titre) }, { h: 'Matière', f: r => r.matiere }, { h: 'Classe', f: r => r.classe }, { h: 'Échéance', f: r => fmtDT(r.date_remise) },
      { h: 'Dépôts', f: r => `${r.nb_depots}/${r.nb_eleves}` }, { h: 'Actions', f: r => h('div', { class: 'row' }, btn('Ouvrir', () => go('#/devoirs/' + r.id)), btn('Supprimer', async () => { if (await del('/homework/' + r.id, 'ce devoir')) PAGES.devoirs(); }, 'danger')) }], rows, 'Aucun devoir')));
  }
  setView(head(role === 'student' ? 'Mes devoirs' : 'Devoirs de mes enfants'), card(null, table([
    { h: 'Devoir', f: r => h('a', { href: '#/devoirs/' + r.id }, r.titre) }, role === 'parent' && { h: 'Enfant', f: r => r.student_prenom }, { h: 'Matière', f: r => r.matiere }, { h: 'Enseignant', f: r => r.enseignant },
    { h: 'À rendre avant', f: r => fmtDT(r.date_remise) }, { h: 'Statut', f: r => statusBadge(r.statut) }, { h: 'Note', f: r => (r.depot && r.depot.note !== null ? `${r.depot.note}/${r.bareme}` : '—') },
    role === 'parent' && { h: 'Vu', f: r => (r.vu ? '✓' : '') }].filter(Boolean), rows, 'Aucun devoir pour le moment')));
};

async function homeworkDetail(id) {
  const role = S.user.role;
  const hw = await api('GET', '/homework/' + id);
  const owner = role === 'admin' || (role === 'teacher' && hw.teacher_id === S.user.id);
  const info = card(hw.titre, h('p', { class: 'muted' }, `${hw.matiere} — ${hw.classe} — par ${hw.enseignant}`), h('p', {}, h('b', {}, 'À rendre avant le : '), fmtDT(hw.date_remise), hw.echeance_depassee && badge(' échéance dépassée', 'warn')),
    h('p', {}, h('b', {}, 'Barème : '), `sur ${hw.bareme}`), hw.description && h('p', { class: 'pre' }, hw.description), hw.fichiers.length ? h('div', { class: 'files' }, fileLinks(hw.fichiers)) : null);
  const blocks = [head('Devoir', btn('← Retour', () => go('#/devoirs'))), info];
  if (owner) {
    const corr = card('Correction',
      h('p', { class: 'muted' }, hw.correction_publiee ? 'Publiée : visible par les élèves et parents après la date de remise.' : 'Non publiée.'), hw.correction_fichiers.length ? h('div', { class: 'files' }, fileLinks(hw.correction_fichiers)) : null,
      buildForm([{ name: 'files', label: 'Fichier du corrigé', type: 'file', multiple: true, required: true }], { submitLabel: 'Publier la correction', onSubmit: async v => { await api('POST', `/homework/${id}/correction`, toFormData({ files: v.files, publier: 'true' })); toast('Correction publiée'); homeworkDetail(id); } }));
    const edit = btn('Modifier le devoir', () => { const close = modal('Modifier le devoir', buildForm([
      { name: 'titre', label: 'Titre', required: true, min: 2, max: 120 }, { name: 'description', label: 'Consignes', type: 'textarea', max: 3000 },
      { name: 'date_remise', label: 'À rendre avant le', type: 'datetime-local', required: true }, { name: 'bareme', label: 'Barème', kind: 'num', min: 1, max: 100 },
    ], { initial: { ...hw, date_remise: hw.date_remise }, onSubmit: async v => { await api('PUT', '/homework/' + id, toFormData(v)); close(); toast('Devoir modifié'); homeworkDetail(id); } })); });
    const grade = (d) => { const close = modal(`Noter — ${d.prenom} ${d.nom}`, buildForm([
      { name: 'note', label: `Note (sur ${hw.bareme})`, kind: 'num', required: true, min: 0, max: hw.bareme }, { name: 'commentaire', label: 'Commentaire', type: 'textarea', max: 500 }],
      { initial: { note: d.depot.note ?? '', commentaire: d.depot.commentaire_prof || '' }, onSubmit: async v => { await api('PUT', `/submissions/${d.depot.id}/grade`, clean(v)); close(); toast('Note enregistrée, élève et parents notifiés'); homeworkDetail(id); } })); };
    blocks.push(h('div', { class: 'row' }, edit), card('Travaux remis', table([
      { h: 'Élève', f: d => `${d.prenom} ${d.nom}` }, { h: 'Statut', f: d => statusBadge(d.statut) }, { h: 'Remis le', f: d => (d.depot ? fmtDT(d.depot.submitted_at) : '—') },
      { h: 'Fichiers', f: d => (d.depot ? h('div', { class: 'files' }, fileLinks(d.depot.fichiers)) : '—') }, { h: 'Commentaire élève', f: d => (d.depot && d.depot.commentaire_eleve) || '' },
      { h: 'Note', f: d => (d.depot && d.depot.note !== null ? `${d.depot.note}/${hw.bareme}` : '—') }, { h: 'Actions', f: d => (d.depot ? btn('Noter', () => grade(d), 'primary') : '') }], hw.depots)), corr);
  } else {
    for (const e of hw.enfants) {
      const d = e.depot;
      const body = [h('p', {}, 'Statut : ', statusBadge(e.statut))];
      if (d) {
        body.push(h('p', {}, `Remis le ${fmtDT(d.submitted_at)}`), h('div', { class: 'files' }, fileLinks(d.fichiers)), d.commentaire_eleve && h('p', { class: 'pre' }, d.commentaire_eleve));
        if (d.note !== null) body.push(h('div', { class: 'grade' }, h('b', {}, `Note : ${d.note} / ${hw.bareme}`), d.commentaire_prof && h('p', {}, 'Commentaire de l’enseignant : ' + d.commentaire_prof)));
      }
      if (role === 'student') {
        const locked = d && d.note !== null;
        if (locked) body.push(h('p', { class: 'muted' }, 'Ce travail est noté : il ne peut plus être modifié.'));
        else if (d && hw.echeance_depassee) body.push(h('p', { class: 'muted' }, 'La date de remise est dépassée : le dépôt ne peut plus être remplacé.'));
        else {
          body.push(buildForm([{ name: 'commentaire', label: 'Commentaire (facultatif)', type: 'textarea', max: 500, rows: 2 }, { name: 'files', label: d ? 'Remplacer mon travail' : 'Mon travail', type: 'file', multiple: true, required: true, hint: '5 Mo max par fichier' }],
            { submitLabel: d ? 'Remplacer mon dépôt' : 'Déposer mon travail', onSubmit: async v => { await api('POST', `/homework/${id}/submissions`, toFormData(v)); toast(hw.echeance_depassee ? 'Travail déposé (en retard)' : 'Travail déposé, enseignant notifié'); homeworkDetail(id); } }));
          if (d) body.push(btn('Retirer mon dépôt', async () => { if (await del(`/homework/${id}/submissions/me`, 'votre dépôt')) homeworkDetail(id); }, 'danger'));
        }
      } else if (role === 'parent' && !e.vu) body.push(btn('✓ Marquer comme vu', async () => { await api('POST', `/homework/${id}/seen`, { student_id: e.student_id }); toast('Marqué comme vu'); homeworkDetail(id); }));
      blocks.push(card(role === 'parent' ? `${e.prenom} ${e.nom}` : 'Mon travail', ...body));
    }
    blocks.push(card('Correction', hw.correction_visible && hw.correction_fichiers.length ? h('div', { class: 'files' }, fileLinks(hw.correction_fichiers)) : h('p', { class: 'muted' }, hw.correction_publiee ? 'La correction sera visible après la date de remise.' : 'Pas encore de correction.')));
  }
  setView(...blocks);
}

// =============================================================== FINANCES (admin + comptable)
PAGES.finance = async () => {
  const studs = await api('GET', '/students');
  const root = h('div'); setView(root);
  const pane = h('div');
  const lab = { especes: 'Espèces', virement: 'Virement', mobile_money: 'Mobile money' };
  async function payments() {
    const [rows, tarifs] = await Promise.all([api('GET', '/payments'), api('GET', '/tarifs')]);
    const today = new Date().toISOString().slice(0, 10);
    const form = buildForm([
      { name: 'student_id', label: 'Élève', type: 'select', required: true, options: opts(studs, 'id', s => `${s.prenom} ${s.nom} (${s.classe || '—'})`) },
      { name: 'montant', label: 'Montant (DT)', kind: 'num', required: true, gt: 0, max: 100000 },
      { name: 'mode', label: 'Mode de paiement', type: 'select', required: true, options: Object.entries(lab).map(([v, l]) => ({ v, l })) },
      { name: 'date_paiement', label: 'Date de paiement', type: 'date', required: true }, { name: 'tarif_id', label: 'Imputer sur le tarif', type: 'select', options: opts(tarifs, 'id', t => `${t.libelle} (${money(t.montant)})`) }, { name: 'reference', label: 'Référence', max: 60 },
    ], { initial: { date_paiement: today }, submitLabel: 'Enregistrer le paiement', onSubmit: async v => { const r = await api('POST', '/payments', clean(v)); toast(r.notification.envoyes ? `Paiement enregistré — reçu ${r.receipt_no}, message envoyé au parent (solde : ${money(r.notification.solde)})` : `Paiement enregistré — aucun parent à notifier`); payments(); } });
    fill(pane, card('Enregistrer un paiement', form), card('Historique', table([{ h: 'Reçu', f: r => r.receipt_no }, { h: 'Date', f: r => r.date_paiement }, { h: 'Élève', f: r => `${r.prenom} ${r.nom}` }, { h: 'Montant', f: r => money(r.montant) }, { h: 'Mode', f: r => lab[r.mode] },
      { h: 'Actions', f: r => h('div', { class: 'row' }, btn('📄 Reçu', () => downloadFile(`/payments/${r.id}/receipt`, `recu-${r.receipt_no}.pdf`)), btn('Annuler', async () => { if (await del('/payments/' + r.id, `le paiement ${r.receipt_no}`)) payments(); }, 'danger')) }], rows, 'Aucun paiement')));
  }
  async function tarifs() {
    const rows = await api('GET', '/tarifs');
    const form = buildForm([{ name: 'libelle', label: 'Libellé', required: true, min: 2, max: 80 }, { name: 'type', label: 'Type', type: 'select', required: true, options: [{ v: 'inscription', l: 'Inscription' }, { v: 'scolarite', l: 'Scolarité' }, { v: 'tranche', l: 'Tranche' }] },
      { name: 'montant', label: 'Montant (DT)', kind: 'num', required: true, gt: 0, max: 100000 }, { name: 'niveau', label: 'Niveau', type: 'select', options: NIV.map(n => ({ v: n, l: n })), hint: 'Vide = tous les niveaux' }],
    { submitLabel: 'Ajouter', onSubmit: async v => { await api('POST', '/tarifs', clean(v)); toast('Tarif ajouté'); tarifs(); } });
    fill(pane, card('Nouveau tarif', form), card('Grille tarifaire', table([{ h: 'Libellé', f: r => r.libelle }, { h: 'Type', f: r => r.type }, { h: 'Niveau', f: r => r.niveau || 'Tous' }, { h: 'Montant', f: r => money(r.montant) },
      { h: 'Actions', f: r => btn('Supprimer', async () => { if (await del('/tarifs/' + r.id, 'ce tarif')) tarifs(); }, 'danger') }], rows)));
  }
  async function unpaid() {
    const rows = await api('GET', '/finance/unpaid');
    fill(pane, card('Élèves avec un solde à régler', h('div', { class: 'row' }, btn('📨 Envoyer une relance à tous', async () => { if (!(await confirmBox(`Envoyer une relance aux parents de ${rows.length} élève(s) ?`))) return; try { const r = await api('POST', '/finance/reminders', {}); toast(`${r.relances_envoyees} relance(s) envoyée(s)${r.sans_parent ? `, ${r.sans_parent} sans parent` : ''}`); } catch (e) { toast(e.message, 'err'); } }, 'primary')),
      table([{ h: 'Élève', f: r => `${r.prenom} ${r.nom}` }, { h: 'Dû', f: r => money(r.du) }, { h: 'Payé', f: r => money(r.paye) }, { h: 'Solde', f: r => h('b', {}, money(r.solde)) },
        { h: 'Actions', f: r => btn('Relancer', async () => { try { const x = await api('POST', '/finance/reminders', { student_ids: [r.student_id] }); toast(x.relances_envoyees ? 'Relance envoyée' : 'Aucun parent rattaché', x.relances_envoyees ? 'ok' : 'err'); } catch (e) { toast(e.message, 'err'); } }) }], rows, 'Aucun impayé 🎉')));
  }
  async function journal() {
    const rows = await api('GET', '/delivery-log');
    fill(pane, card("Journal d'envoi des messages et e-mails", table([{ h: 'Date', f: r => fmtDT(r.created_at) }, { h: 'Type', f: r => r.kind }, { h: 'Destinataire', f: r => r.destinataire || '—' }, { h: 'Sujet', f: r => r.sujet }, { h: 'Statut', f: r => r.statut }], rows)));
  }
  const map = { payments, tarifs, unpaid, journal };
  const run = async k => { await map[k](); if (RO()) roize(pane); };
  fill(root, head('Finances'), tabs([['payments', 'Paiements'], ['unpaid', RO() ? 'Impayés' : 'Impayés & relances'], ['tarifs', 'Grille tarifaire'], ['journal', "Journal d'envoi"]], 'payments', run), pane);
  await run('payments');
};

// =============================================================== MESSAGERIE
PAGES.messages = async arg => {
  if (arg) return openMessage(Number(arg));
  let box = 'inbox';
  const root = h('div'); setView(root);
  const pane = h('div');
  async function list() {
    const rows = await api('GET', '/messages?box=' + box);
    fill(pane, table([
      { h: box === 'inbox' ? 'De' : 'À', f: r => (box === 'inbox' ? r.expediteur : r.destinataires || '—') },
      { h: 'Objet', f: r => h('a', { href: box === 'drafts' ? '#' : '#/messages/' + r.id, onclick: box === 'drafts' ? e => { e.preventDefault(); composeMessage({ draftId: r.id, onDone: list }); } : null }, r.non_lu ? h('b', {}, r.subject) : r.subject, r.nb_fichiers ? ' 📎' : '') },
      { h: 'Aperçu', f: r => r.apercu }, { h: 'Date', f: r => fmtDT(r.sent_at || r.created_at) }, { h: '', f: r => (r.non_lu ? badge('Nouveau', 'info') : '') },
      { h: 'Actions', f: r => (box === 'inbox' ? btn('Masquer', async () => { await api('POST', `/messages/${r.id}/hide`); list(); refreshCounters(); }) : box === 'drafts' ? btn('Supprimer', async () => { if (await del('/messages/' + r.id, 'ce brouillon')) list(); }, 'danger') : '') }], rows,
    box === 'inbox' ? 'Boîte de réception vide' : box === 'sent' ? 'Aucun message envoyé' : 'Aucun brouillon'));
  }
  fill(root, head('Messagerie', h('button', { class: 'btn primary', onclick: () => composeMessage({ onDone: list }) }, '✉ Nouveau message')),
    tabs([['inbox', 'Réception'], ['sent', 'Envoyés'], ['drafts', 'Brouillons']], 'inbox', k => { box = k; list(); }), card(null, pane));
  await list();
};

async function composeMessage({ draftId, replyTo, defaults = {}, onDone }) {
  const contacts = await api('GET', '/messages/contacts');
  const draft = draftId ? await api('GET', '/messages/' + draftId) : null;
  const fields = [
    { name: 'recipients', label: 'Destinataire(s)', type: 'select', multiple: true, required: true, options: contacts.map(c => ({ v: c.id, l: `${c.prenom} ${c.nom} — ${c.role_label}${c.eleve ? ' (parent de ' + c.eleve + ')' : ''}` })), hint: 'Ctrl/Cmd + clic pour en choisir plusieurs' },
    { name: 'subject', label: 'Objet', required: true, min: 2, max: 150 }, { name: 'body', label: 'Message', type: 'textarea', required: true, max: 5000, rows: 6 },
    { name: 'files', label: 'Pièces jointes (5 Mo max)', type: 'file', multiple: true },
  ];
  const initial = draft ? { recipients: draft.destinataires.map(d => d.id), subject: draft.subject, body: draft.body } : defaults;
  const send = asDraft => async v => {
    const extra = { draft: asDraft ? 'true' : 'false' }; if (replyTo) extra.reply_to = replyTo;
    if (asDraft && !String(v.body).trim()) v = { ...v, body: '(brouillon)' };
    const fd = toFormData(v, 'files', extra);
    if (draftId) await api('PUT', '/messages/' + draftId, fd); else await api('POST', '/messages', fd);
    close(); toast(asDraft ? 'Brouillon enregistré' : 'Message envoyé au destinataire'); onDone && onDone();
  };
  const form = buildForm(fields, { initial, submitLabel: 'Envoyer', onSubmit: send(false),
    secondary: [{ label: 'Enregistrer en brouillon', skipValidate: true, onClick: async v => { if (!String(v.subject).trim()) { form.setError({ subject: "L'objet est obligatoire pour enregistrer un brouillon" }); return; } await send(true)(v); } }] });
  const close = modal(replyTo ? 'Répondre' : draftId ? 'Modifier le brouillon' : 'Nouveau message', form, { wide: true });
}
async function openMessage(id) {
  const m = await api('GET', '/messages/' + id);
  refreshCounters();
  const me = S.user.id;
  const doReply = () => composeMessage({ replyTo: m.id, onDone: () => openMessage(id),
    defaults: { recipients: [m.expediteur.id === me ? (m.destinataires[0] || {}).id : m.expediteur.id], subject: m.subject.startsWith('Re:') ? m.subject : 'Re: ' + m.subject } });
  setView(head(m.subject, btn('← Retour', () => go('#/messages')), m.status === 'sent' && h('button', { class: 'btn primary', onclick: doReply }, '↩ Répondre')),
    m.eleve && h('p', { class: 'muted' }, 'Concernant : ' + m.eleve),
    m.fil.map(x => card(null, h('div', { class: 'msghead' }, h('b', {}, x.expediteur.nom), h('small', {}, ` (${roleLabel(x.expediteur.role)}) → ${x.destinataires.map(d => d.nom + (d.lu ? ' ✓' : '')).join(', ')}`), h('small', { class: 'right' }, fmtDT(x.sent_at))),
      h('p', { class: 'pre' }, x.body), x.fichiers.length ? h('div', { class: 'files' }, fileLinks(x.fichiers)) : null)));
}

// =============================================================== ANNONCES
PAGES.annonces = async () => {
  const root = h('div'); setView(root);
  async function draw() {
    const rows = await api('GET', '/announcements');
    const form = (S.user.role === 'admin' || S.user.role === 'director') ? card('Publier une annonce', buildForm([
      { name: 'titre', label: 'Titre', required: true, min: 3, max: 120 }, { name: 'corps', label: 'Contenu', type: 'textarea', required: true, min: 3, max: 3000 },
      { name: 'audience', label: 'Destinataires', type: 'select', required: true, options: [{ v: 'all', l: 'Tout le monde' }, { v: 'parents', l: 'Parents' }, { v: 'teachers', l: 'Enseignants' }, { v: 'students', l: 'Élèves' }] },
    ], { initial: { audience: 'all' }, submitLabel: 'Publier', onSubmit: async v => { await api('POST', '/announcements', v); toast('Annonce publiée'); draw(); } }), h('p', { class: 'muted' }, 'Une annonce publiée est immuable : en cas d’erreur, publiez une annonce corrective.')) : null;
    fill(root, head('Annonces'), form, rows.length ? rows.map(a => card(a.titre, h('small', { class: 'muted' }, `${fmtDT(a.created_at)} — ${a.auteur} — ${a.audience === 'all' ? 'tous' : a.audience}`), h('p', { class: 'pre' }, a.corps))) : card(null, h('p', { class: 'empty' }, 'Aucune annonce')));
  }
  await draw();
};

// =============================================================== JOURNAUX (admin)
PAGES.journaux = async () => {
  const root = h('div'); setView(root);
  const pane = h('div');
  const show = async k => {
    if (k === 'audit') { const r = await api('GET', '/audit?limit=200'); fill(pane, table([{ h: 'Date', f: x => fmtDT(x.created_at) }, { h: 'Utilisateur', f: x => x.utilisateur || '—' }, { h: 'Entité', f: x => `${x.entity}${x.entity_id ? ' #' + x.entity_id : ''}` }, { h: 'Action', f: x => x.action },
      { h: 'Avant', f: x => h('code', {}, (x.old_value || '').slice(0, 80)) }, { h: 'Après', f: x => h('code', {}, (x.new_value || '').slice(0, 80)) }], r)); }
    if (k === 'delivery') { const r = await api('GET', '/delivery-log?limit=200'); fill(pane, table([{ h: 'Date', f: x => fmtDT(x.created_at) }, { h: 'Type', f: x => x.kind }, { h: 'Destinataire', f: x => x.destinataire || '—' }, { h: 'Sujet', f: x => x.sujet }, { h: 'Statut', f: x => x.statut }], r)); }
    if (k === 'access') { const r = await api('GET', '/access-log?limit=200'); fill(pane, table([{ h: 'Date', f: x => fmtDT(x.created_at) }, { h: 'Utilisateur', f: x => x.utilisateur }, { h: 'Message consulté', f: x => x.objet }], r)); }
  };
  const dir = RO();
  fill(root, head('Journaux'), dir ? null : tabs([['audit', 'Modifications'], ['delivery', "Envois"], ['access', "Accès à l'historique"]], 'audit', show), card(null, pane));
  await show(dir ? 'delivery' : 'audit');
};

// =============================================================== DÉMARRAGE
async function boot() {
  if (!S.token) {
    let meta = {}, schools = [];
    try { [meta, schools] = await Promise.all([api('GET', '/meta'), api('GET', '/schools')]); } catch { /* ignore */ }
    return showAuth(meta, schools);
  }
  try { S.user = (await api('GET', '/auth/me')).user; } catch { S.token = null; try { localStorage.removeItem('token'); } catch { /* ignore */ } return boot(); }
  if (!location.hash) location.hash = S.user.role === 'superadmin' ? '#/ecoles' : '#/dashboard';
  showShell();
}
boot();
if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
