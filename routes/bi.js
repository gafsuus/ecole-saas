// Module « Business Intelligence & Aide à la décision » — destiné à la direction et à l'administration.
// Cinq tableaux de bord : général, financier, pédagogique, absences, détection des risques (Early Warning).
// Toutes les valeurs sont calculées à la demande à partir des données de l'établissement (aucune donnée inventée).
const router = require('express').Router();
const { validate, HttpError, todayStr, nowLocal } = require('../lib/validate');
const U = require('../lib/util');
const { db, auth, audit, notify, currentYear, NIVEAUX } = U;
const { balance } = require('./finance');

const guard = auth('admin', 'director');
const r1 = n => Math.round(n * 10) / 10;
const r2 = n => Math.round(n * 100) / 100;
const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const pct = (a, b) => (b ? r1((a / b) * 100) : 0);
const nivIdx = n => { const i = NIVEAUX.indexOf(n); return i < 0 ? 99 : i; };

function yearParam(req) {
  const v = validate({ annee: req.query.annee }, { annee: { type: 'year', label: 'Année scolaire' } });
  return v.annee || currentYear();
}
const yearStart = a => `${a.slice(0, 4)}-09-01`;
const yearEnd = a => `${a.slice(5, 9)}-06-30`;
const daysBetween = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 864e5);
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const monthKey = d => d.slice(0, 7);
function lastMonths(n, from = todayStr()) { // n mois se terminant au mois de `from`
  const [y, m] = from.split('-').map(Number); const out = [];
  for (let i = n - 1; i >= 0; i--) { const t = new Date(Date.UTC(y, m - 1 - i, 1)); out.push(t.toISOString().slice(0, 7)); }
  return out;
}
const nextMonths = (n, from = todayStr()) => {
  const [y, m] = from.split('-').map(Number); const out = [];
  for (let i = 1; i <= n; i++) out.push(new Date(Date.UTC(y, m - 1 + i, 1)).toISOString().slice(0, 7));
  return out;
};
/** Jours ouvrés (lundi→vendredi) écoulés depuis la rentrée jusqu'à aujourd'hui (borné à la fin de l'année). */
function schoolDays(annee) {
  const start = yearStart(annee), end = [todayStr(), yearEnd(annee)].sort()[0];
  if (end < start) return 0;
  let n = 0;
  for (let d = start; d <= end; d = addDays(d, 1)) { const wd = new Date(d + 'T00:00:00Z').getUTCDay(); if (wd !== 0 && wd !== 6) n++; }
  return n;
}
function pearson(xs, ys) {
  const n = xs.length; if (n < 5) return null;
  const mx = mean(xs), my = mean(ys);
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; syy += (ys[i] - my) ** 2; }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : null;
}

// ============ chargement des données ============
const activeStudents = () => db.prepare(`SELECT s.id,s.nom,s.prenom,s.sexe,s.classe_id,s.annee_entree,c.niveau,c.section
  FROM students s LEFT JOIN classes c ON c.id=s.classe_id WHERE s.deleted_at IS NULL ORDER BY s.nom,s.prenom`).all();
const classLabel = s => (s.niveau ? `${s.niveau} ${s.section}` : 'Sans classe');

function gradeRows(annee) {
  return db.prepare(`SELECT n.student_id sid, e.classe_id cid, e.matiere_id mid, e.trimestre t, e.annee_scolaire a, e.bareme b, n.valeur v,
      m.nom matiere, m.coefficient coef, c.niveau niveau, c.section section
    FROM notes n JOIN evaluations e ON e.id=n.evaluation_id AND e.deleted_at IS NULL
    JOIN matieres m ON m.id=e.matiere_id JOIN classes c ON c.id=e.classe_id
    JOIN students s ON s.id=n.student_id AND s.deleted_at IS NULL
    ${annee ? 'WHERE e.annee_scolaire=?' : ''}`).all(...(annee ? [annee] : []));
}
/** Moyennes par élève : moyenne de matière = Σ notes / Σ barèmes × 20 ; générale = moyenne pondérée par les coefficients. */
function studentGenerals(rows) {
  const by = new Map();
  for (const r of rows) {
    let s = by.get(r.sid); if (!s) by.set(r.sid, s = { sid: r.sid, cid: r.cid, niveau: r.niveau, section: r.section, m: new Map() });
    let m = s.m.get(r.mid); if (!m) s.m.set(r.mid, m = { mid: r.mid, nom: r.matiere, coef: r.coef, sv: 0, sb: 0 });
    m.sv += r.v; m.sb += r.b;
  }
  return [...by.values()].map(s => {
    const matieres = [...s.m.values()].map(m => ({ mid: m.mid, nom: m.nom, coef: m.coef, moyenne: (m.sv / m.sb) * 20 }));
    const cs = matieres.reduce((a, m) => a + m.coef, 0);
    return { sid: s.sid, cid: s.cid, niveau: s.niveau, section: s.section, matieres, general: cs ? matieres.reduce((a, m) => a + m.moyenne * m.coef, 0) / cs : null };
  }).filter(s => s.general !== null);
}
/** Moyenne générale de l'année + par trimestre + tendance (dernier trimestre vs précédent). */
function periodGenerals(annee) {
  const rows = gradeRows(annee);
  const year = new Map(studentGenerals(rows).map(s => [s.sid, s]));
  const byT = {};
  for (const t of [1, 2, 3]) byT[t] = new Map(studentGenerals(rows.filter(r => r.t === t)).map(s => [s.sid, s.general]));
  const out = new Map();
  for (const [sid, s] of year) {
    const ts = [1, 2, 3].filter(t => byT[t].has(sid));
    let tendance = null;
    if (ts.length >= 2) tendance = r2(byT[ts[ts.length - 1]].get(sid) - byT[ts[ts.length - 2]].get(sid));
    out.set(sid, { ...s, general: s.general, tendance, trimestres: Object.fromEntries(ts.map(t => [t, r2(byT[t].get(sid))])) });
  }
  return out;
}

// ============ 1. GÉNÉRAL ============
function overview(annee) {
  const studs = activeStudents();
  const classes = db.prepare(`SELECT c.*, u.prenom||' '||u.nom AS titulaire FROM classes c LEFT JOIN users u ON u.id=c.teacher_id
    WHERE c.deleted_at IS NULL AND c.annee_scolaire=? ORDER BY c.niveau,c.section`).all(currentYear())
    .sort((a, b) => nivIdx(a.niveau) - nivIdx(b.niveau) || a.section.localeCompare(b.section));
  const eff = new Map(); studs.forEach(s => eff.set(s.classe_id, (eff.get(s.classe_id) || 0) + 1));
  const classesOut = classes.map(c => {
    const e = eff.get(c.id) || 0, taux = pct(e, c.capacite);
    return { id: c.id, classe: `${c.niveau} ${c.section}`, niveau: c.niveau, effectif: e, capacite: c.capacite, taux_remplissage: taux,
      etat: taux >= 90 ? 'surchargée' : taux < 50 ? 'sous-remplie' : 'normale', titulaire: c.titulaire };
  });
  const niv = NIVEAUX.map(n => ({ niveau: n, effectif: studs.filter(s => s.niveau === n).length }));
  const sans = studs.filter(s => !s.niveau).length; if (sans) niv.push({ niveau: 'Sans classe', effectif: sans });
  const capTot = classesOut.reduce((a, c) => a + c.capacite, 0), effTot = classesOut.reduce((a, c) => a + c.effectif, 0);
  const cy = Number(currentYear().slice(0, 4));
  const years = [...new Set(studs.map(s => s.annee_entree))].sort();
  const firstY = years.length ? Number(years[0].slice(0, 4)) : cy;
  const inscriptions = [];
  for (let y = firstY; y <= cy; y++) {
    const a = `${y}-${y + 1}`;
    inscriptions.push({ annee: a, nouvelles: studs.filter(s => s.annee_entree === a).length, effectif_cumule: studs.filter(s => s.annee_entree <= a).length });
  }
  // prévision d'effectif (méthode transparente) : effectif actuel + moyenne des nouvelles inscriptions − sortants (CM2 quittent le primaire)
  const recents = inscriptions.slice(-3).map(i => i.nouvelles);
  const nouvellesPrev = Math.round(mean(recents) || 0);
  const sortants = studs.filter(s => s.niveau === 'CM2').length;
  const prevu = Math.max(0, studs.length + nouvellesPrev - sortants);
  const nbEns = db.prepare("SELECT COUNT(*) n FROM users WHERE role='teacher' AND deleted_at IS NULL AND actif=1").get().n;
  const ratio = nbEns ? studs.length / nbEns : null;
  const cible = 22;
  return {
    annee, annee_courante: currentYear(),
    totaux: { eleves: studs.length, enseignants: nbEns, classes: classes.length,
      parents: db.prepare("SELECT COUNT(*) n FROM users WHERE role='parent' AND deleted_at IS NULL").get().n },
    repartition_niveau: niv,
    repartition_sexe: [{ sexe: 'F', effectif: studs.filter(s => s.sexe === 'F').length }, { sexe: 'M', effectif: studs.filter(s => s.sexe === 'M').length }],
    classes: classesOut,
    capacite: { effectif: effTot, capacite: capTot, taux_occupation: pct(effTot, capTot) },
    seuils: { surchargee: 90, sous_remplie: 50 },
    alertes: {
      surchargees: classesOut.filter(c => c.etat === 'surchargée'),
      sous_remplies: classesOut.filter(c => c.etat === 'sous-remplie'),
    },
    evolution_inscriptions: inscriptions,
    prevision_effectif: {
      annee: `${cy + 1}-${cy + 2}`, effectif_prevu: prevu, effectif_actuel: studs.length, nouvelles_prevues: nouvellesPrev, sortants_estimes: sortants,
      enseignants_necessaires: Math.ceil(prevu / cible), enseignants_actuels: nbEns, ratio_eleves_par_enseignant: ratio === null ? null : r1(ratio),
      methode: `Effectif actuel + moyenne des nouvelles inscriptions (${recents.length} dernière(s) année(s)) − élèves de CM2 quittant l'école ; cible de ${cible} élèves par enseignant.`,
    },
  };
}

// ============ 2. FINANCIER ============
/** Part de la scolarité exigible à ce jour : échéancier par trimestre (1/3 jusqu'en décembre, 2/3 jusqu'en mars, puis 100 %). */
function echeance(annee) {
  if (annee !== currentYear()) return 1;
  const m = new Date().getMonth() + 1; // 1..12
  return (m >= 9 || m === 1 + 11) ? 1 / 3 : m <= 3 ? 2 / 3 : 1;
}
function finances(annee) {
  const studs = activeStudents();
  const last = new Map(db.prepare('SELECT student_id sid, MAX(date_paiement) d FROM payments WHERE deleted_at IS NULL GROUP BY student_id').all().map(r => [r.sid, r.d]));
  const par = new Map();
  db.prepare(`SELECT sp.student_id sid, u.id, u.nom, u.prenom, u.email, u.telephone FROM student_parents sp
    JOIN users u ON u.id=sp.parent_id AND u.deleted_at IS NULL`).all().forEach(r => { if (!par.has(r.sid)) par.set(r.sid, []); par.get(r.sid).push(r); });
  const today = todayStr(), start = yearStart(annee);
  let attendu = 0, encaisse = 0;
  const ech = echeance(annee);
  const impayes = [], cls = new Map();
  for (const s of studs) {
    const b = balance(s.id, annee);
    attendu += b.du; encaisse += b.paye;
    const label = classLabel(s);
    if (!cls.has(label)) cls.set(label, { classe: label, niveau: s.niveau, attendu: 0, encaisse: 0 });
    const c = cls.get(label); c.attendu += b.du; c.encaisse += b.paye;
    if (b.solde > 0 && b.du * ech - b.paye > 0.0001) {
      const lp = last.get(s.id) || null;
      const jours = lp ? daysBetween(lp, today) : null;
      const enRetard = lp ? jours > 45 : daysBetween(start, today) > 30;
      impayes.push({ student_id: s.id, nom: s.nom, prenom: s.prenom, classe: label, du: b.du, paye: b.paye, solde: b.solde,
        statut: b.paye > 0 ? 'partiel' : 'impayé', dernier_paiement: lp, jours_depuis_paiement: jours, en_retard: enRetard,
        parents: (par.get(s.id) || []).map(p => ({ nom: `${p.prenom} ${p.nom}`, email: p.email, telephone: p.telephone })) });
    }
  }
  impayes.sort((a, b) => b.solde - a.solde);
  // évolution mensuelle (12 derniers mois, toutes années scolaires confondues)
  const months = lastMonths(12);
  const sums = new Map(db.prepare(`SELECT substr(date_paiement,1,7) m, SUM(montant) s, COUNT(*) n FROM payments WHERE deleted_at IS NULL AND date_paiement>=? GROUP BY m`)
    .all(`${months[0]}-01`).map(r => [r.m, r]));
  let cum = 0;
  const evolution = months.map(m => { const x = sums.get(m); cum += x ? x.s : 0; return { mois: m, recettes: r2(x ? x.s : 0), paiements: x ? x.n : 0, cumul: r2(cum) }; });
  // prévision : moyenne des 3 derniers mois complets, plafonnée au solde restant à encaisser
  const complets = evolution.slice(-4, -1).map(e => e.recettes);
  const moy = mean(complets) || 0;
  let reste = Math.max(0, attendu - encaisse);
  const prevision = nextMonths(3).map(m => { const v = Math.min(moy, reste); reste -= v; return { mois: m, recettes_prevues: r2(v) }; });
  const modes = db.prepare('SELECT mode, SUM(montant) s, COUNT(*) n FROM payments WHERE deleted_at IS NULL AND annee_scolaire=? GROUP BY mode').all(annee)
    .map(r => ({ mode: r.mode, montant: r2(r.s), paiements: r.n }));
  const parentsRetard = new Set(impayes.filter(i => i.en_retard).flatMap(i => i.parents.map(p => p.email)));
  return {
    annee,
    attendu: r2(attendu), encaisse: r2(encaisse), restant: r2(Math.max(0, attendu - encaisse)),
    taux_recouvrement: pct(encaisse, attendu),
    echeance_a_date: r2(ech * 100), attendu_a_date: r2(attendu * ech), taux_recouvrement_a_date: Math.min(100, pct(encaisse, attendu * ech)),
    nb_eleves_impayes: impayes.length, nb_eleves_en_retard: impayes.filter(i => i.en_retard).length, nb_parents_en_retard: parentsRetard.size,
    impayes,
    evolution_mensuelle: evolution,
    prevision: { mois: prevision, methode: 'Moyenne des 3 derniers mois complets, plafonnée au solde restant à encaisser.', base_mensuelle: r2(moy) },
    par_classe: [...cls.values()].sort((a, b) => nivIdx(a.niveau) - nivIdx(b.niveau) || a.classe.localeCompare(b.classe))
      .map(c => ({ ...c, attendu: r2(c.attendu), encaisse: r2(c.encaisse), taux_recouvrement: pct(c.encaisse, c.attendu) })),
    par_mode: modes,
  };
}

// ============ 3. PÉDAGOGIQUE ============
function pedagogie(annee) {
  const rows = gradeRows(annee);
  const studs = studentGenerals(rows);
  const info = new Map(db.prepare('SELECT id,nom,prenom FROM students WHERE deleted_at IS NULL').all().map(s => [s.id, s]));
  const pg = periodGenerals(annee);
  const ok = studs.filter(s => s.general >= 10);
  const group = (keyFn, labelFn) => {
    const g = new Map();
    for (const s of studs) { const k = keyFn(s); if (!g.has(k)) g.set(k, { label: labelFn(s), niveau: s.niveau, list: [] }); g.get(k).list.push(s); }
    return [...g.values()].map(x => ({ label: x.label, niveau: x.niveau, effectif: x.list.length, moyenne: r2(mean(x.list.map(s => s.general))),
      taux_reussite: pct(x.list.filter(s => s.general >= 10).length, x.list.length), list: x.list }));
  };
  const parClasse = group(s => s.cid, s => `${s.niveau} ${s.section}`).sort((a, b) => nivIdx(a.niveau) - nivIdx(b.niveau) || a.label.localeCompare(b.label));
  const parNiveau = group(s => s.niveau, s => s.niveau).sort((a, b) => nivIdx(a.niveau) - nivIdx(b.niveau));
  const mat = new Map();
  for (const s of studs) for (const m of s.matieres) { if (!mat.has(m.mid)) mat.set(m.mid, { matiere: m.nom, coefficient: m.coef, vals: [] }); mat.get(m.mid).vals.push(m.moyenne); }
  const parMatiere = [...mat.values()].map(m => ({ matiere: m.matiere, coefficient: m.coefficient, effectif: m.vals.length, moyenne: r2(mean(m.vals)),
    taux_reussite: pct(m.vals.filter(v => v >= 10).length, m.vals.length) })).sort((a, b) => b.moyenne - a.moyenne).map((m, i) => ({ rang: i + 1, ...m }));
  const matNames = parMatiere.map(m => m.matiere);
  const matrice = {
    classes: parClasse.map(c => c.label), matieres: matNames,
    valeurs: parClasse.map(c => matNames.map(n => { const v = c.list.map(s => s.matieres.find(m => m.nom === n)).filter(Boolean).map(m => m.moyenne); return v.length ? r2(mean(v)) : null; })),
  };
  const nom = sid => { const i = info.get(sid); return i ? { nom: i.nom, prenom: i.prenom } : { nom: '?', prenom: '' }; };
  const difficulte = studs.filter(s => s.general < 10).sort((a, b) => a.general - b.general).map(s => ({
    student_id: s.sid, ...nom(s.sid), classe: `${s.niveau} ${s.section}`, moyenne: r2(s.general), tendance: pg.get(s.sid) ? pg.get(s.sid).tendance : null,
    matieres_faibles: s.matieres.filter(m => m.moyenne < 10).map(m => ({ matiere: m.nom, moyenne: r2(m.moyenne) })) }));
  const accompagnement = studs.map(s => {
    const faibles = s.matieres.filter(m => m.moyenne < 10), t = pg.get(s.sid) ? pg.get(s.sid).tendance : null, motifs = [];
    if (s.general < 10) motifs.push(`Moyenne générale ${r2(s.general)}/20`);
    if (faibles.length >= 2) motifs.push(`${faibles.length} matières sous 10 (${faibles.map(m => m.nom).join(', ')})`);
    if (t !== null && t <= -2) motifs.push(`Baisse de ${Math.abs(t)} points entre les deux derniers trimestres`);
    return motifs.length ? { student_id: s.sid, ...nom(s.sid), classe: `${s.niveau} ${s.section}`, moyenne: r2(s.general), motifs } : null;
  }).filter(Boolean).sort((a, b) => a.moyenne - b.moyenne);
  // évolution sur toutes les périodes (année × trimestre) → comparaison entre trimestres et entre années
  const all = gradeRows(null), per = new Map();
  for (const r of all) { const k = `${r.a}|${r.t}`; if (!per.has(k)) per.set(k, []); per.get(k).push(r); }
  const evolution = [...per.entries()].map(([k, rs]) => {
    const [a, t] = k.split('|'); const g = studentGenerals(rs);
    return { annee: a, trimestre: Number(t), label: `${a} T${t}`, moyenne: r2(mean(g.map(x => x.general))), taux_reussite: pct(g.filter(x => x.general >= 10).length, g.length), eleves: g.length };
  }).sort((a, b) => a.annee.localeCompare(b.annee) || a.trimestre - b.trimestre);
  const years = [...new Set(all.map(r => r.a))].sort();
  const comparaison = years.map(a => { const g = studentGenerals(all.filter(r => r.a === a));
    return { annee: a, moyenne: r2(mean(g.map(x => x.general))), taux_reussite: pct(g.filter(x => x.general >= 10).length, g.length), eleves: g.length }; });
  const strip = ({ list, ...x }) => x;
  return {
    annee, eleves_notes: studs.length,
    moyenne_etablissement: studs.length ? r2(mean(studs.map(s => s.general))) : null,
    taux_reussite: pct(ok.length, studs.length), taux_echec: studs.length ? r1(100 - pct(ok.length, studs.length)) : 0,
    nb_reussite: ok.length, nb_echec: studs.length - ok.length,
    par_niveau: parNiveau.map(strip), par_classe: parClasse.map(strip), par_matiere: parMatiere, matrice,
    eleves_en_difficulte: difficulte, accompagnement, evolution, comparaison_annees: comparaison,
  };
}

// ============ 4. ABSENCES ============
function absences(annee) {
  const studs = activeStudents();
  const byId = new Map(studs.map(s => [s.id, s]));
  const rows = db.prepare(`SELECT a.* FROM absences a JOIN students s ON s.id=a.student_id AND s.deleted_at IS NULL
    WHERE a.deleted_at IS NULL AND a.annee_scolaire=?`).all(annee);
  const w = a => (a.periode === 'journee' ? 2 : 1); // unité : demi-journée
  const jours = schoolDays(annee);
  const totalW = rows.reduce((a, x) => a + w(x), 0), justW = rows.filter(x => x.justifiee).reduce((a, x) => a + w(x), 0);
  const per = new Map();
  for (const a of rows) {
    if (!per.has(a.student_id)) per.set(a.student_id, { total: 0, nj: 0, enr: 0, enrNj: 0 });
    const p = per.get(a.student_id); p.total += w(a); p.enr++; if (!a.justifiee) { p.nj += w(a); p.enrNj++; }
  }
  const base = e => e * 2 * jours;
  const cls = new Map();
  for (const s of studs) {
    const k = classLabel(s); if (!cls.has(k)) cls.set(k, { classe: k, niveau: s.niveau, effectif: 0, total: 0, nj: 0 });
    const c = cls.get(k); c.effectif++; const p = per.get(s.id); if (p) { c.total += p.total; c.nj += p.nj; }
  }
  const parClasse = [...cls.values()].sort((a, b) => nivIdx(a.niveau) - nivIdx(b.niveau) || a.classe.localeCompare(b.classe))
    .map(c => ({ classe: c.classe, effectif: c.effectif, demi_journees: c.total, non_justifiees: c.nj, taux_absenteisme: pct(c.total, base(c.effectif)) }));
  const parEleve = studs.filter(s => per.has(s.id)).map(s => { const p = per.get(s.id);
    return { student_id: s.id, nom: s.nom, prenom: s.prenom, classe: classLabel(s), demi_journees: p.total, non_justifiees: p.nj, absences_non_justifiees: p.enrNj, taux_absenteisme: pct(p.total, base(1)) }; })
    .sort((a, b) => b.demi_journees - a.demi_journees);
  const SEUIL = 3;
  const mois = lastMonths(12);
  const mm = new Map();
  for (const a of rows) { const k = monthKey(a.date); if (!mm.has(k)) mm.set(k, { t: 0, j: 0 }); const m = mm.get(k); m.t += w(a); if (a.justifiee) m.j += w(a); }
  // toutes années confondues pour l'évolution mensuelle
  const evoRows = db.prepare(`SELECT a.date, a.periode, a.justifiee FROM absences a JOIN students s ON s.id=a.student_id AND s.deleted_at IS NULL
    WHERE a.deleted_at IS NULL AND a.date>=?`).all(`${mois[0]}-01`);
  const em = new Map();
  for (const a of evoRows) { const k = monthKey(a.date); if (!em.has(k)) em.set(k, { t: 0, j: 0 }); const m = em.get(k); const ww = a.periode === 'journee' ? 2 : 1; m.t += ww; if (a.justifiee) m.j += ww; }
  const evolution = mois.map(m => { const x = em.get(m) || { t: 0, j: 0 }; return { mois: m, demi_journees: x.t, justifiees: x.j, non_justifiees: x.t - x.j }; });
  // lien absentéisme ↔ résultats
  const pg = periodGenerals(annee);
  const pairs = studs.filter(s => pg.has(s.id)).map(s => ({ abs: (per.get(s.id) || { total: 0 }).total, moy: pg.get(s.id).general }));
  const r = pearson(pairs.map(p => p.abs), pairs.map(p => p.moy));
  const tranches = [['Aucune', 0, 0], ['1 à 2', 1, 2], ['3 à 5', 3, 5], ['6 et plus', 6, 1e9]].map(([label, lo, hi]) => {
    const g = pairs.filter(p => p.abs >= lo && p.abs <= hi); return { tranche: `${label} demi-journée(s)`, eleves: g.length, moyenne: g.length ? r2(mean(g.map(x => x.moy))) : null }; });
  const interp = r === null ? 'Données insuffisantes (au moins 5 élèves avec notes requis).'
    : r <= -0.5 ? 'Corrélation négative forte : plus un élève est absent, plus sa moyenne baisse.'
    : r <= -0.3 ? 'Corrélation négative modérée : l\'absentéisme est associé à de moins bons résultats.'
    : r <= -0.1 ? 'Corrélation négative faible.' : 'Pas de lien net entre absentéisme et résultats.';
  return {
    annee, jours_ecoules: jours, seuil_repetition: SEUIL,
    total_demi_journees: totalW, justifiees: justW, non_justifiees: totalW - justW,
    nb_absences: rows.length, nb_absences_justifiees: rows.filter(x => x.justifiee).length, nb_absences_non_justifiees: rows.filter(x => !x.justifiee).length,
    taux_absenteisme: pct(totalW, base(studs.length)),
    par_classe: parClasse, eleves_absents: parEleve.slice(0, 15),
    repetitives: parEleve.filter(e => e.absences_non_justifiees >= SEUIL).map(e => ({ ...e, parents: (db.prepare(`SELECT u.prenom||' '||u.nom nom, u.email FROM student_parents sp JOIN users u ON u.id=sp.parent_id WHERE sp.student_id=?`).all(e.student_id)) })),
    evolution_mensuelle: evolution,
    lien_resultats: { coefficient_correlation: r === null ? null : r2(r), interpretation: interp, eleves_analyses: pairs.length, tranches },
  };
}

// ============ 5. RISQUES (Early Warning System) ============
const REGLES = {
  echec_scolaire: 'Moyenne < 10 (+40) ; entre 10 et 11 (+15)',
  baisse: 'Baisse ≥ 2 points entre les deux derniers trimestres (+25) ; ≥ 1 point (+10)',
  absences: '≥ 6 demi-journées non justifiées (+25) ; sinon ≥ 8 demi-journées au total (+10)',
  impayes: 'Au moins 50 % des frais restent dus (+20) ; solde dû sans paiement depuis > 60 jours (+10)',
  abandon: '≥ 5 demi-journées non justifiées sur 30 jours ET (≥ 50 % des frais impayés OU moyenne < 10) (+10)',
  niveaux: 'Score ≥ 60 : risque élevé ; 30 à 59 : risque moyen ; < 30 : faible',
};
function risques(annee) {
  const studs = activeStudents();
  const pg = periodGenerals(annee);
  const today = todayStr(), d30 = addDays(today, -30);
  const abs = new Map();
  db.prepare(`SELECT student_id sid, date, periode, justifiee FROM absences WHERE deleted_at IS NULL AND annee_scolaire=?`).all(annee).forEach(a => {
    if (!abs.has(a.sid)) abs.set(a.sid, { total: 0, nj: 0, nj30: 0 });
    const x = abs.get(a.sid), ww = a.periode === 'journee' ? 2 : 1;
    x.total += ww; if (!a.justifiee) { x.nj += ww; if (a.date >= d30) x.nj30 += ww; }
  });
  const last = new Map(db.prepare('SELECT student_id sid, MAX(date_paiement) d FROM payments WHERE deleted_at IS NULL GROUP BY student_id').all().map(r => [r.sid, r.d]));
  const out = [];
  for (const s of studs) {
    const g = pg.get(s.id), a = abs.get(s.id) || { total: 0, nj: 0, nj30: 0 }, b = balance(s.id, annee);
    const facteurs = []; let score = 0;
    const flags = { echec: false, abandon: false, double_risque: false, impaye: false };
    const moy = g ? g.general : null, tend = g ? g.tendance : null;
    if (moy !== null && moy < 10) { score += 40; facteurs.push(`Moyenne ${r2(moy)}/20 (< 10)`); flags.echec = true; }
    else if (moy !== null && moy < 11) { score += 15; facteurs.push(`Moyenne fragile : ${r2(moy)}/20`); }
    let baisse = false;
    if (tend !== null && tend <= -2) { score += 25; facteurs.push(`Résultats en baisse de ${Math.abs(tend)} points`); baisse = true; }
    else if (tend !== null && tend <= -1) { score += 10; facteurs.push(`Résultats en léger recul (${tend})`); }
    let absRep = false;
    if (a.nj >= 6) { score += 25; facteurs.push(`${a.nj} demi-journées d'absence non justifiées`); absRep = true; }
    else if (a.total >= 8) { score += 10; facteurs.push(`${a.total} demi-journées d'absence`); }
    const duDate = b.du * echeance(annee), retard = Math.max(0, duDate - b.paye);
    const ratio = duDate > 0 ? retard / duDate : 0;
    const lp = last.get(s.id), jours = lp ? daysBetween(lp, today) : null;
    if (duDate > 0 && ratio >= 0.5) { score += 20; facteurs.push(`${Math.round(ratio * 100)} % des frais exigibles restent dus (${r2(retard)} DT)`); flags.impaye = true; }
    else if (b.solde > 0 && jours !== null && jours > 60) { score += 10; facteurs.push(`Aucun paiement depuis ${jours} jours`); flags.impaye = true; }
    if (a.nj30 >= 5 && (ratio >= 0.5 || (moy !== null && moy < 10))) { score += 10; facteurs.push(`${a.nj30} absences non justifiées ces 30 derniers jours`); flags.abandon = true; }
    if (absRep && (baisse || flags.echec)) flags.double_risque = true;
    score = Math.min(100, score);
    out.push({ student_id: s.id, nom: s.nom, prenom: s.prenom, classe: classLabel(s), classe_id: s.classe_id, score,
      niveau: score >= 60 ? 'élevé' : score >= 30 ? 'moyen' : 'faible', facteurs, moyenne: moy === null ? null : r2(moy), tendance: tend,
      absences_non_justifiees: a.nj, solde: b.solde, flags });
  }
  out.sort((a, b) => b.score - a.score);
  const liste = out.filter(e => e.score >= 30);
  const count = f => out.filter(e => e.flags[f]).length;
  return {
    annee, regles: REGLES,
    resume: {
      eleves_analyses: out.length, risque_eleve: out.filter(e => e.niveau === 'élevé').length, risque_moyen: out.filter(e => e.niveau === 'moyen').length,
      risque_faible: out.filter(e => e.niveau === 'faible').length,
      echec_scolaire: count('echec'), abandon: count('abandon'), double_risque: count('double_risque'), impayes: count('impaye'),
    },
    eleves: liste.slice(0, 100),
  };
}

// ============ RECOMMANDATIONS AUTOMATIQUES ============
function recommandations(ov, fin, ped, ab, rk) {
  const R = [];
  const add = (niveau, titre, detail) => R.push({ niveau, titre, detail });
  for (const c of ov.classes) {
    if (c.taux_remplissage >= 100) add('critique', `Classe ${c.classe} complète`, `${c.effectif}/${c.capacite} élèves : ouvrir une nouvelle section ou réorienter les nouvelles inscriptions.`);
    else if (c.etat === 'surchargée') add('attention', `Classe ${c.classe} presque saturée (${c.taux_remplissage} %)`, 'Anticiper l\'ouverture d\'une section ou d\'une salle supplémentaire.');
    else if (c.etat === 'sous-remplie') add('info', `Classe ${c.classe} sous-remplie (${c.taux_remplissage} %)`, 'Envisager un regroupement ou une campagne d\'inscription ciblée sur ce niveau.');
  }
  if (fin.attendu > 0) {
    if (fin.taux_recouvrement_a_date < 60) add('critique', `Recouvrement faible : ${fin.taux_recouvrement_a_date} % des frais exigibles`, `${fin.nb_parents_en_retard} parent(s) en retard, ${fin.restant} DT restant à encaisser sur l'année : lancer une campagne de relance dès maintenant.`);
    else if (fin.taux_recouvrement_a_date < 80) add('attention', `Recouvrement à améliorer : ${fin.taux_recouvrement_a_date} % des frais exigibles`, `${fin.nb_eleves_en_retard} élève(s) en retard de paiement : programmer des relances.`);
  }
  if (ped.eleves_notes > 0) {
    if (ped.taux_echec > 25) add('critique', `Taux d'échec élevé : ${ped.taux_echec} %`, `${ped.nb_echec} élève(s) sous 10/20 : mettre en place un dispositif de soutien.`);
    else if (ped.taux_echec > 15) add('attention', `Taux d'échec à surveiller : ${ped.taux_echec} %`, `${ped.nb_echec} élève(s) sous 10/20.`);
    const faible = ped.par_matiere[ped.par_matiere.length - 1];
    if (faible && faible.moyenne < 11) add('attention', `Matière la plus faible : ${faible.matiere} (${faible.moyenne}/20)`, 'Prévoir du soutien ou un échange pédagogique avec les enseignants concernés.');
    const ev = ped.evolution.filter(e => e.annee === ped.annee);
    if (ev.length >= 2 && ev[ev.length - 1].moyenne - ev[ev.length - 2].moyenne <= -0.5) add('attention', 'Moyenne de l\'établissement en baisse', `${ev[ev.length - 2].label} → ${ev[ev.length - 1].label} : ${r2(ev[ev.length - 1].moyenne - ev[ev.length - 2].moyenne)} point(s).`);
  }
  if (ab.taux_absenteisme > 8) add('attention', `Absentéisme élevé : ${ab.taux_absenteisme} %`, 'Analyser les classes les plus touchées et rappeler les règles de justification aux parents.');
  if (ab.repetitives.length) add('attention', `${ab.repetitives.length} élève(s) avec absences répétées non justifiées`, 'Convoquer les parents et assurer un suivi individuel.');
  if (rk.resume.risque_eleve) add('critique', `${rk.resume.risque_eleve} élève(s) à risque élevé`, 'Déclencher une intervention précoce (entretien, soutien, plan de suivi) — voir le tableau « Détection des risques ».');
  if (ov.prevision_effectif.enseignants_necessaires > ov.prevision_effectif.enseignants_actuels)
    add('info', 'Besoin prévisible en enseignants', `Effectif prévu ${ov.prevision_effectif.effectif_prevu} élèves : ${ov.prevision_effectif.enseignants_necessaires} enseignant(s) nécessaires pour ${ov.prevision_effectif.enseignants_actuels} en poste.`);
  const ordre = { critique: 0, attention: 1, info: 2 };
  return R.sort((a, b) => ordre[a.niveau] - ordre[b.niveau]);
}

// ============ ROUTES ============
router.get('/bi/years', guard, (req, res) => {
  const set = new Set([currentYear()]);
  for (const sql of ['SELECT DISTINCT annee_scolaire a FROM classes WHERE deleted_at IS NULL', 'SELECT DISTINCT annee_scolaire a FROM evaluations WHERE deleted_at IS NULL',
    'SELECT DISTINCT annee_scolaire a FROM payments WHERE deleted_at IS NULL', 'SELECT DISTINCT annee_scolaire a FROM absences WHERE deleted_at IS NULL'])
    db.prepare(sql).all().forEach(r => r.a && set.add(r.a));
  res.json({ courante: currentYear(), annees: [...set].sort().reverse() });
});
router.get('/bi/overview', guard, (req, res) => {
  const annee = yearParam(req);
  const ov = overview(annee), fin = finances(annee), ped = pedagogie(annee), ab = absences(annee), rk = risques(annee);
  res.json({ ...ov, recommandations: recommandations(ov, fin, ped, ab, rk),
    indicateurs_cles: { taux_recouvrement: fin.taux_recouvrement, taux_recouvrement_a_date: fin.taux_recouvrement_a_date, taux_reussite: ped.taux_reussite, taux_absenteisme: ab.taux_absenteisme, eleves_a_risque_eleve: rk.resume.risque_eleve, moyenne_etablissement: ped.moyenne_etablissement } });
});
router.get('/bi/finance', guard, (req, res) => res.json(finances(yearParam(req))));
router.get('/bi/pedagogy', guard, (req, res) => res.json(pedagogie(yearParam(req))));
router.get('/bi/absences', guard, (req, res) => res.json(absences(yearParam(req))));
router.get('/bi/risks', guard, (req, res) => res.json(risques(yearParam(req))));

/** Génère des alertes : résumé à la direction + liste des élèves à risque élevé à chaque titulaire de classe. */
router.post('/bi/risks/alerts', guard, (req, res) => {
  const annee = currentYear();
  const rk = risques(annee);
  const hauts = rk.eleves.filter(e => e.niveau === 'élevé');
  const direction = db.prepare("SELECT id FROM users WHERE role IN ('admin','director') AND actif=1 AND deleted_at IS NULL").all().map(u => u.id);
  let envoyees = 0;
  if (hauts.length || rk.resume.risque_moyen) {
    notify(direction, { type: 'risk', titre: `Alerte précoce : ${hauts.length} élève(s) à risque élevé`,
      corps: `${rk.resume.risque_moyen} à risque moyen — échec : ${rk.resume.echec_scolaire}, abandon : ${rk.resume.abandon}, impayés : ${rk.resume.impayes}.`, link: '#/bi/risques' }, { email: true });
    envoyees += direction.length;
  }
  const parClasse = new Map();
  hauts.forEach(e => { if (!parClasse.has(e.classe_id)) parClasse.set(e.classe_id, []); parClasse.get(e.classe_id).push(e); });
  let titulaires = 0;
  for (const [cid, list] of parClasse) {
    const c = db.prepare('SELECT teacher_id FROM classes WHERE id=? AND deleted_at IS NULL').get(cid);
    if (c && c.teacher_id) {
      notify([c.teacher_id], { type: 'risk', titre: `Élèves à suivre en priorité (${list.length})`,
        corps: list.map(e => `${e.prenom} ${e.nom} : ${e.facteurs.slice(0, 2).join(' ; ')}`).join(' | ').slice(0, 500) });
      titulaires++; envoyees++;
    }
  }
  audit(req.user.id, 'bi', null, 'alertes_risques', null, { eleves_risque_eleve: hauts.length, notifications: envoyees });
  res.json({ ok: true, eleves_risque_eleve: hauts.length, notifications_envoyees: envoyees, titulaires_alertes: titulaires });
});

module.exports = router;
module.exports.compute = { overview, finances, pedagogie, absences, risques };
