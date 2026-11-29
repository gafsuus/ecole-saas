/* Module BI & aide à la décision : 5 tableaux de bord (Chart.js vendorisé, aucun CDN). */
'use strict';

const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const num = (n, d = 0) => (n === null || n === undefined || Number.isNaN(n) ? '—' : Number(n).toLocaleString('fr-FR', { maximumFractionDigits: d }));
const dt = n => `${num(n, 0)} DT`;
const pc = n => `${num(n, 1)} %`;
const MOIS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const moisLabel = m => { const [y, mm] = String(m).split('-'); return `${MOIS[Number(mm) - 1]} ${y.slice(2)}`; };
const pal = () => [css('--brand'), css('--sky'), css('--sun'), css('--berry'), css('--lilac'), '#64748b'];
const LEVEL_COLOR = { critique: '--danger', attention: '--sun', info: '--sky' };

function themeChart() {
  if (typeof Chart === 'undefined') return false;
  Chart.defaults.color = css('--ink') || '#1d2f22';
  Chart.defaults.borderColor = css('--line') || '#e8e0c6';
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  Chart.defaults.font.size = 12;
  Chart.defaults.maintainAspectRatio = false;
  return true;
}

/** Zone de graphique accessible : <figure> + canvas, instancié après insertion dans le DOM. */
function chartBox(title, config, { height = 260, desc } = {}) {
  const canvas = h('canvas', { role: 'img', 'aria-label': `${title}${desc ? ' — ' + desc : ''}` });
  const box = h('div', { class: 'chartbox', style: `height:${height}px` }, canvas);
  const fig = h('figure', { class: 'chartfig' }, h('figcaption', {}, title), box);
  setTimeout(() => {
    if (!canvas.isConnected || !themeChart()) return;
    window.__charts = window.__charts || [];
    window.__charts.push(new Chart(canvas, config));
  }, 0);
  return fig;
}
const kpi = (label, value, sub, tone) => h('div', { class: 'stat kpi' + (tone ? ' ' + tone : '') }, h('b', {}, value), h('span', {}, label), sub && h('small', {}, sub));
const empty = msg => h('p', { class: 'empty' }, msg);
const noData = (ok, msg) => (ok ? null : empty(msg));
const axisOpt = (title, extra = {}) => ({ title: { display: !!title, text: title }, grid: { color: css('--line') }, ...extra });
const legendBottom = { legend: { position: 'bottom' } };

let biYears = null, biYear = null;
async function biPage(key, title, loader, render) {
  if (!biYears) { try { biYears = await api('GET', '/bi/years'); } catch { biYears = { annees: [] }; } }
  if (!biYear) biYear = biYears.courante || (biYears.annees || [])[0] || '';
  const nav = h('nav', { class: 'binav', 'aria-label': 'Tableaux de bord' }, BI_MENU.map(([k, l]) => h('a', { href: '#/' + k, class: k === key ? 'on' : '' }, l.replace('BI · ', '').replace('Pilotage (BI)', 'Vue générale'))));
  const yearSel = (biYears.annees || []).length > 1
    ? h('label', { class: 'yearsel' }, 'Année scolaire ', h('select', { 'aria-label': 'Année scolaire', onchange: e => { biYear = e.target.value; route(); } },
      biYears.annees.map(a => h('option', { value: a, selected: a === biYear }, a + (a === biYears.courante ? ' (en cours)' : '')))))
    : null;
  let data;
  try { data = await api('GET', `${loader}${biYear ? '?annee=' + encodeURIComponent(biYear) : ''}`); }
  catch (e) { return setView(head(title), nav, h('p', { class: 'form-error' }, e.message)); }
  setView(head(title, yearSel), nav, ...[].concat(render(data)).filter(Boolean));
}

// =============================================================== 1. VUE GÉNÉRALE
PAGES.bi = async arg => {
  if (arg === 'finance') return biFinance();
  if (arg === 'pedagogie') return biPedagogie();
  if (arg === 'absences') return biAbsences();
  if (arg === 'risques') return biRisques();
  await biPage('bi', 'Pilotage — vue générale', '/bi/overview', d => {
    const t = d.totaux, k = d.indicateurs_cles || {}, pv = d.prevision_effectif;
    const hasClasses = d.classes && d.classes.length;
    return [
      h('div', { class: 'stats' },
        kpi('Élèves', num(t.eleves), `Année ${d.annee}`), kpi('Enseignants', num(t.enseignants)), kpi('Classes', num(t.classes)), kpi('Parents', num(t.parents)),
        kpi("Taux d'occupation", pc(d.capacite && d.capacite.taux_occupation), d.capacite ? `${d.capacite.effectif} / ${d.capacite.capacite} places` : ''),
        kpi('Moyenne générale', k.moyenne_etablissement == null ? '—' : `${num(k.moyenne_etablissement, 2)}/20`), kpi('Taux de réussite', pc(k.taux_reussite)),
        kpi("Taux d'absentéisme", pc(k.taux_absenteisme)), kpi('Élèves à risque élevé', num(k.eleves_a_risque_eleve), '', k.eleves_a_risque_eleve ? 'alert' : '')),
      card('Recommandations automatiques', (d.recommandations || []).length
        ? h('ul', { class: 'recos' }, d.recommandations.map(r => h('li', { class: 'reco ' + r.niveau, style: `--rc:var(${LEVEL_COLOR[r.niveau] || '--sky'})` },
          h('span', { class: 'badge ' + (r.niveau === 'critique' ? 'off' : r.niveau === 'attention' ? 'warn' : 'info') }, r.niveau), h('div', {}, h('b', {}, r.titre), h('p', {}, r.detail)))))
        : empty('Aucune alerte : les indicateurs sont dans les seuils.')),
      !hasClasses ? card(null, empty("Aucune classe pour cette année : créez des classes et inscrivez des élèves pour alimenter les tableaux de bord.")) : null,
      hasClasses && h('div', { class: 'grid2' },
        card('Répartition par niveau', t.eleves ? chartBox('Élèves par niveau', { type: 'doughnut', data: { labels: d.repartition_niveau.map(x => x.niveau), datasets: [{ data: d.repartition_niveau.map(x => x.effectif), backgroundColor: pal(), borderWidth: 0 }] }, options: { plugins: legendBottom } }, { desc: d.repartition_niveau.map(x => `${x.niveau} : ${x.effectif}`).join(', ') }) : empty('Aucun élève inscrit')),
        card('Répartition par sexe', t.eleves ? chartBox('Filles / garçons', { type: 'doughnut', data: { labels: d.repartition_sexe.map(x => (x.sexe === 'F' ? 'Filles' : 'Garçons')), datasets: [{ data: d.repartition_sexe.map(x => x.effectif), backgroundColor: [css('--berry'), css('--sky')], borderWidth: 0 }] }, options: { plugins: legendBottom } }) : empty('Aucun élève inscrit'))),
      hasClasses && card('Remplissage des classes', chartBox('Taux de remplissage par classe (%)', {
        type: 'bar', data: { labels: d.classes.map(c => c.classe), datasets: [{ label: 'Remplissage (%)', data: d.classes.map(c => c.taux_remplissage), borderRadius: 8,
          backgroundColor: d.classes.map(c => (c.etat === 'surchargée' ? css('--danger') : c.etat === 'sous-remplie' ? css('--sun') : css('--brand'))) }] },
        options: { plugins: { legend: { display: false } }, scales: { y: axisOpt('%', { beginAtZero: true, suggestedMax: 110 }), x: { grid: { display: false } } } } }, { height: 240, desc: 'surchargée ≥ 90 %, sous-remplie < 50 %' }),
        h('p', { class: 'muted legend-note' }, `Seuils : classe surchargée ≥ ${d.seuils.surchargee} %, sous-remplie < ${d.seuils.sous_remplie} %.`),
        table([{ h: 'Classe', f: c => c.classe }, { h: 'Titulaire', f: c => c.titulaire || '—' }, { h: 'Effectif', f: c => `${c.effectif} / ${c.capacite}` }, { h: 'Remplissage', f: c => pc(c.taux_remplissage) },
          { h: 'État', f: c => badge(c.etat, c.etat === 'surchargée' ? 'off' : c.etat === 'sous-remplie' ? 'warn' : 'ok') }], d.classes)),
      (d.evolution_inscriptions || []).length ? card("Évolution des inscriptions et prévision d'effectif", (() => {
        const ev = d.evolution_inscriptions, labels = ev.map(x => x.annee);
        if (pv) labels.push(pv.annee + ' (prévu)');
        const cum = ev.map(x => x.effectif_cumule), pad = pv ? [null] : [];
        return chartBox('Nouvelles inscriptions et effectif', { data: { labels, datasets: [
          { type: 'bar', label: 'Nouvelles inscriptions', data: [...ev.map(x => x.nouvelles), ...(pv ? [pv.nouvelles_prevues] : [])], backgroundColor: [...ev.map(() => css('--sky')), ...(pv ? [css('--sky') + '77'] : [])], borderRadius: 8 },
          { type: 'line', label: 'Effectif cumulé', data: [...cum, ...pad], borderColor: css('--brand'), backgroundColor: css('--brand'), tension: .25 },
          ...(pv ? [{ type: 'line', label: 'Effectif prévu', data: [...ev.map((_, i) => (i === ev.length - 1 ? cum[i] : null)), pv.effectif_prevu], borderColor: css('--sun'), backgroundColor: css('--sun'), borderDash: [6, 5], tension: .25 }] : [])] },
        options: { plugins: legendBottom, scales: { y: axisOpt('Élèves', { beginAtZero: true }), x: { grid: { display: false } } } } }, { height: 280 });
      })(), pv && h('div', { class: 'prevbox' }, h('b', {}, `Prévision ${pv.annee} : ${pv.effectif_prevu} élèves`),
        h('p', {}, `Effectif actuel ${pv.effectif_actuel} + ${pv.nouvelles_prevues} nouvelles inscriptions prévues − ${pv.sortants_estimes} sortants (CM2). Besoin estimé : ${pv.enseignants_necessaires} enseignant(s) (actuellement ${pv.enseignants_actuels}, ratio actuel ${pv.ratio_eleves_par_enseignant} élèves par enseignant).`),
        h('small', {}, pv.methode))) : null,
    ];
  });
};

// =============================================================== 2. FINANCES
async function biFinance() {
  await biPage('bi/finance', 'Pilotage — finances', '/bi/finance', d => {
    const rows = d.impayes || [], ev = d.evolution_mensuelle || [];
    return [
      h('div', { class: 'stats' },
        kpi('Frais attendus', dt(d.attendu), `Année ${d.annee}`), kpi('Encaissé', dt(d.encaisse)), kpi('Reste à encaisser', dt(d.restant)),
        kpi('Recouvrement annuel', pc(d.taux_recouvrement)), kpi('Recouvrement à date', pc(d.taux_recouvrement_a_date), `${num(d.echeance_a_date, 0)} % de la scolarité exigible`),
        kpi('Élèves en retard', num(d.nb_eleves_en_retard), `${d.nb_parents_en_retard} parent(s)`, d.nb_eleves_en_retard ? 'alert' : '')),
      d.attendu ? null : card(null, empty("Aucun tarif ou aucun élève pour cette année : définissez une grille tarifaire (rôle Comptable ou Administrateur).")),
      h('div', { class: 'grid2' },
        card('Recettes mensuelles', chartBox('Recettes par mois et cumul', { data: { labels: ev.map(e => moisLabel(e.mois)), datasets: [
          { type: 'bar', label: 'Recettes (DT)', data: ev.map(e => e.recettes), backgroundColor: css('--brand'), borderRadius: 6, yAxisID: 'y' },
          { type: 'line', label: 'Cumul (DT)', data: ev.map(e => e.cumul), borderColor: css('--sun'), backgroundColor: css('--sun'), tension: .25, yAxisID: 'y1' }] },
        options: { plugins: legendBottom, scales: { y: axisOpt('DT', { beginAtZero: true }), y1: { position: 'right', grid: { display: false }, beginAtZero: true }, x: { grid: { display: false } } } } })),
        card('Prévision des recettes', chartBox('Recettes prévues (3 prochains mois)', { type: 'bar', data: { labels: (d.prevision.mois || []).map(m => moisLabel(m.mois)), datasets: [{ label: 'Recettes prévues (DT)', data: (d.prevision.mois || []).map(m => m.recettes_prevues), backgroundColor: css('--sky') + 'aa', borderColor: css('--sky'), borderWidth: 2, borderDash: [4, 4], borderRadius: 8 }] },
          options: { plugins: { legend: { display: false } }, scales: { y: axisOpt('DT', { beginAtZero: true }), x: { grid: { display: false } } } } }),
          h('p', { class: 'muted' }, `${d.prevision.methode} Base mensuelle : ${dt(d.prevision.base_mensuelle)}.`))),
      h('div', { class: 'grid2' },
        card('Recouvrement par classe', (d.par_classe || []).length ? chartBox('Attendu et encaissé par classe (DT)', { type: 'bar', data: { labels: d.par_classe.map(c => c.classe), datasets: [
          { label: 'Attendu', data: d.par_classe.map(c => c.attendu), backgroundColor: css('--line'), borderRadius: 6 }, { label: 'Encaissé', data: d.par_classe.map(c => c.encaisse), backgroundColor: css('--brand'), borderRadius: 6 }] },
        options: { plugins: legendBottom, scales: { y: axisOpt('DT', { beginAtZero: true }), x: { grid: { display: false } } } } }) : empty('Aucune donnée')),
        card('Modes de paiement', (d.par_mode || []).length ? chartBox('Répartition des encaissements', { type: 'doughnut', data: { labels: d.par_mode.map(m => ({ especes: 'Espèces', virement: 'Virement', mobile_money: 'Mobile money' }[m.mode] || m.mode)), datasets: [{ data: d.par_mode.map(m => m.montant), backgroundColor: pal(), borderWidth: 0 }] }, options: { plugins: legendBottom } }) : empty('Aucun paiement'))),
      card(`Élèves en retard de paiement (${rows.length})`, table([
        { h: 'Élève', f: r => `${r.prenom} ${r.nom}` }, { h: 'Classe', f: r => r.classe }, { h: 'Dû', f: r => dt(r.du) }, { h: 'Payé', f: r => dt(r.paye) }, { h: 'Solde', f: r => h('b', {}, dt(r.solde)) },
        { h: 'Statut', f: r => badge(r.statut, r.statut === 'impayé' ? 'off' : 'warn') }, { h: 'Dernier paiement', f: r => (r.dernier_paiement ? `${r.dernier_paiement} (${r.jours_depuis_paiement} j)` : 'Aucun') },
        { h: 'Retard', f: r => (r.en_retard ? badge('En retard', 'off') : badge('À jour du rythme', 'ok')) },
        { h: 'Parents à relancer', f: r => (r.parents || []).map(p => `${p.nom}${p.telephone ? ' · ' + p.telephone : ''}`).join(' ; ') || '—' }], rows.slice(0, 60), 'Aucun impayé : bravo !'),
        rows.length > 60 && h('p', { class: 'muted' }, `Affichage des 60 plus gros soldes sur ${rows.length}.`)),
    ];
  });
}

// =============================================================== 3. PÉDAGOGIE
async function biPedagogie() {
  await biPage('bi/pedagogie', 'Pilotage — résultats pédagogiques', '/bi/pedagogy', d => {
    const none = !d.eleves_notes;
    const dark = window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches;
    const heat = v => { const hue = Math.max(0, Math.min(120, (v / 20) * 150)); return `hsl(${hue} ${dark ? '45%' : '70%'} ${dark ? '28%' : '80%'})`; };
    const m = d.matrice || { classes: [], matieres: [], valeurs: [] };
    return [
      h('div', { class: 'stats' },
        kpi('Moyenne générale', d.moyenne_etablissement == null ? '—' : `${num(d.moyenne_etablissement, 2)}/20`, `${d.eleves_notes} élèves évalués`), kpi('Taux de réussite', pc(d.taux_reussite), `${d.nb_reussite} élèves ≥ 10`),
        kpi("Taux d'échec", pc(d.taux_echec), `${d.nb_echec} élèves < 10`, d.taux_echec > 25 ? 'alert' : ''), kpi('Élèves en difficulté', num((d.eleves_en_difficulte || []).length))),
      none ? card(null, empty("Aucune note saisie pour cette année : les graphiques apparaîtront dès que les enseignants auront saisi des évaluations.")) : null,
      !none && h('div', { class: 'grid2' },
        card('Par niveau', chartBox('Moyenne par niveau', { type: 'bar', data: { labels: d.par_niveau.map(x => x.label), datasets: [{ label: 'Moyenne /20', data: d.par_niveau.map(x => x.moyenne), backgroundColor: css('--brand'), borderRadius: 8 }] },
          options: { plugins: { legend: { display: false } }, scales: { y: axisOpt('/20', { min: 0, max: 20 }), x: { grid: { display: false } } } } }, { height: 240 })),
        card('Par matière (classement)', chartBox('Moyenne par matière', { type: 'bar', data: { labels: d.par_matiere.map(x => `${x.rang}. ${x.matiere}`), datasets: [{ label: 'Moyenne /20', data: d.par_matiere.map(x => x.moyenne), backgroundColor: d.par_matiere.map(x => (x.moyenne < 10 ? css('--danger') : css('--sky'))), borderRadius: 8 }] },
          options: { indexAxis: 'y', plugins: { legend: { display: false } }, scales: { x: axisOpt('/20', { min: 0, max: 20 }), y: { grid: { display: false } } } } }, { height: 240 }))),
      !none && card('Par classe', chartBox('Moyenne et taux de réussite par classe', { data: { labels: d.par_classe.map(x => x.label), datasets: [
        { type: 'bar', label: 'Moyenne /20', data: d.par_classe.map(x => x.moyenne), backgroundColor: css('--brand'), borderRadius: 8, yAxisID: 'y' },
        { type: 'line', label: 'Réussite (%)', data: d.par_classe.map(x => x.taux_reussite), borderColor: css('--sun'), backgroundColor: css('--sun'), yAxisID: 'y1' }] },
      options: { plugins: legendBottom, scales: { y: axisOpt('/20', { min: 0, max: 20 }), y1: { position: 'right', min: 0, max: 100, grid: { display: false } }, x: { grid: { display: false } } } } })),
      !none && (d.evolution || []).length ? card('Évolution par trimestre', chartBox('Moyenne et réussite par trimestre', { data: { labels: d.evolution.map(x => x.label), datasets: [
        { type: 'line', label: 'Moyenne /20', data: d.evolution.map(x => x.moyenne), borderColor: css('--brand'), backgroundColor: css('--brand'), tension: .25, yAxisID: 'y' },
        { type: 'line', label: 'Réussite (%)', data: d.evolution.map(x => x.taux_reussite), borderColor: css('--berry'), backgroundColor: css('--berry'), borderDash: [6, 4], tension: .25, yAxisID: 'y1' }] },
      options: { plugins: legendBottom, scales: { y: axisOpt('/20', { min: 0, max: 20 }), y1: { position: 'right', min: 0, max: 100, grid: { display: false } } } } }),
      (d.comparaison_annees || []).length > 1 ? table([{ h: 'Année', f: x => x.annee }, { h: 'Moyenne', f: x => `${num(x.moyenne, 2)}/20` }, { h: 'Réussite', f: x => pc(x.taux_reussite) }, { h: 'Élèves', f: x => x.eleves }], d.comparaison_annees) : null) : null,
      !none && m.classes.length ? card('Carte de chaleur classes × matières (moyenne /20)', h('div', { class: 'tablewrap' }, h('table', { class: 'heat' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Classe'), m.matieres.map(x => h('th', {}, x)))),
        h('tbody', {}, m.classes.map((c, i) => h('tr', {}, h('th', { scope: 'row' }, c), m.valeurs[i].map(v => h('td', { style: v == null ? '' : `background:${heat(v)}`, title: v == null ? 'pas de note' : `${num(v, 2)}/20` }, v == null ? '—' : num(v, 1)))))))),
      h('p', { class: 'muted' }, 'Rouge : moyenne faible ; vert : moyenne élevée.')) : null,
      !none && card(`Élèves en difficulté (${(d.eleves_en_difficulte || []).length})`, table([
        { h: 'Élève', f: r => `${r.prenom} ${r.nom}` }, { h: 'Classe', f: r => r.classe }, { h: 'Moyenne', f: r => h('b', {}, `${num(r.moyenne, 2)}/20`) },
        { h: 'Tendance', f: r => (r.tendance == null ? '—' : badge(`${r.tendance > 0 ? '+' : ''}${num(r.tendance, 1)}`, r.tendance < 0 ? 'off' : 'ok')) },
        { h: 'Matières les plus faibles', f: r => (r.matieres_faibles || []).slice().sort((a, b) => a.moyenne - b.moyenne).slice(0, 3).map(x => `${x.matiere} (${num(x.moyenne, 1)})`).join(', ') }], d.eleves_en_difficulte, 'Aucun élève en difficulté')),
      !none && (d.accompagnement || []).length ? card('Élèves à accompagner', table([{ h: 'Élève', f: r => `${r.prenom} ${r.nom}` }, { h: 'Classe', f: r => r.classe }, { h: 'Moyenne', f: r => `${num(r.moyenne, 2)}/20` }, { h: 'Motifs', f: r => (r.motifs || []).join(' ; ') }], d.accompagnement.slice(0, 30))) : null,
    ];
  });
}

// =============================================================== 4. ABSENCES
async function biAbsences() {
  await biPage('bi/absences', 'Pilotage — absences', '/bi/absences', d => {
    const lr = d.lien_resultats || {}, ev = d.evolution_mensuelle || [];
    const tot = d.total_demi_journees || 0;
    return [
      h('div', { class: 'stats' },
        kpi("Taux d'absentéisme", pc(d.taux_absenteisme), `${d.jours_ecoules} jours ouvrés écoulés`), kpi('Demi-journées d\'absence', num(tot)), kpi('Justifiées', num(d.justifiees)), kpi('Non justifiées', num(d.non_justifiees), '', d.non_justifiees ? 'alert' : ''),
        kpi('Absences répétées', num((d.repetitives || []).length), `≥ ${d.seuil_repetition} non justifiées`)),
      !tot ? card(null, empty("Aucune absence enregistrée pour cette année.")) : null,
      tot ? h('div', { class: 'grid2' },
        card('Par classe', chartBox("Taux d'absentéisme par classe (%)", { type: 'bar', data: { labels: d.par_classe.map(c => c.classe), datasets: [{ label: 'Absentéisme (%)', data: d.par_classe.map(c => c.taux_absenteisme), backgroundColor: css('--berry'), borderRadius: 8 }] },
          options: { plugins: { legend: { display: false } }, scales: { y: axisOpt('%', { beginAtZero: true }), x: { grid: { display: false } } } } }, { height: 240 })),
        card('Justifiées / non justifiées', chartBox('Répartition', { type: 'doughnut', data: { labels: ['Justifiées', 'Non justifiées'], datasets: [{ data: [d.justifiees, d.non_justifiees], backgroundColor: [css('--brand'), css('--danger')], borderWidth: 0 }] }, options: { plugins: legendBottom } }, { height: 240 }))) : null,
      tot ? card('Évolution mensuelle', chartBox('Demi-journées d\'absence par mois', { type: 'bar', data: { labels: ev.map(e => moisLabel(e.mois)), datasets: [
        { label: 'Justifiées', data: ev.map(e => e.justifiees), backgroundColor: css('--brand'), borderRadius: 4 }, { label: 'Non justifiées', data: ev.map(e => e.non_justifiees), backgroundColor: css('--danger'), borderRadius: 4 }] },
      options: { plugins: legendBottom, scales: { x: { stacked: true, grid: { display: false } }, y: axisOpt('Demi-journées', { stacked: true, beginAtZero: true }) } } })) : null,
      tot && (lr.tranches || []).length ? card('Lien absences ↔ résultats scolaires', chartBox('Moyenne selon le nombre d\'absences', { type: 'bar', data: { labels: lr.tranches.map(t => `${t.tranche} (${t.eleves} él.)`), datasets: [{ label: 'Moyenne /20', data: lr.tranches.map(t => t.moyenne), backgroundColor: css('--lilac'), borderRadius: 8 }] },
        options: { plugins: { legend: { display: false } }, scales: { y: axisOpt('/20', { min: 0, max: 20 }), x: { grid: { display: false } } } } }, { height: 240 }),
        h('p', {}, h('b', {}, `Coefficient de corrélation : ${lr.coefficient_correlation == null ? '—' : num(lr.coefficient_correlation, 2)}`), ' — ', lr.interpretation)) : null,
      card(`Élèves à absences répétées (${(d.repetitives || []).length})`, table([
        { h: 'Élève', f: r => `${r.prenom} ${r.nom}` }, { h: 'Classe', f: r => r.classe }, { h: 'Demi-journées', f: r => r.demi_journees }, { h: 'Non justifiées', f: r => badge(String(r.non_justifiees), 'off') }, { h: 'Taux', f: r => pc(r.taux_absenteisme) },
        { h: 'Parents', f: r => (r.parents || []).map(p => `${p.nom}${p.telephone ? ' · ' + p.telephone : ''}`).join(' ; ') || '—' }], d.repetitives, 'Aucune absence répétée non justifiée')),
      tot ? card('Élèves les plus absents', table([{ h: 'Élève', f: r => `${r.prenom} ${r.nom}` }, { h: 'Classe', f: r => r.classe }, { h: 'Demi-journées', f: r => r.demi_journees }, { h: 'Non justifiées', f: r => r.non_justifiees }, { h: 'Taux', f: r => pc(r.taux_absenteisme) }], (d.eleves_absents || []).slice(0, 15))) : null,
    ];
  });
}

// =============================================================== 5. RISQUES (Early Warning)
async function biRisques() {
  let filtre = 'tous';
  await biPage('bi/risques', 'Pilotage — détection des élèves à risque', '/bi/risks', d => {
    const r = d.resume || {}, list = d.eleves || [];
    const pane = h('div');
    const nivBadge = n => badge(n, n === 'élevé' ? 'off' : n === 'moyen' ? 'warn' : 'ok');
    const drawList = () => {
      const rows = list.filter(e => filtre === 'tous' || e.niveau === filtre);
      fill(pane, table([
        { h: 'Score', f: e => h('b', { class: 'score ' + e.niveau }, e.score) }, { h: 'Niveau', f: e => nivBadge(e.niveau) }, { h: 'Élève', f: e => `${e.prenom} ${e.nom}` }, { h: 'Classe', f: e => e.classe },
        { h: 'Facteurs de risque', f: e => h('ul', { class: 'facteurs' }, (e.facteurs || []).map(f => h('li', {}, f))) },
        { h: 'Moyenne', f: e => (e.moyenne == null ? '—' : `${num(e.moyenne, 2)}/20`) }, { h: 'Abs. non just.', f: e => e.absences_non_justifiees }, { h: 'Solde dû', f: e => dt(e.solde) }], rows, 'Aucun élève dans cette catégorie'));
    };
    const filters = tabs([['tous', `Tous (${list.length})`], ['élevé', `Risque élevé (${r.risque_eleve || 0})`], ['moyen', `Risque moyen (${r.risque_moyen || 0})`]], 'tous', k => { filtre = k; drawList(); });
    drawList();
    const sendAlerts = async () => {
      if (!(await confirmBox(`Envoyer une alerte à la direction et aux titulaires concernés pour ${r.risque_eleve || 0} élève(s) à risque élevé ?`, 'Envoyer'))) return;
      try { const x = await api('POST', '/bi/risks/alerts'); toast(`Alertes envoyées : ${x.notifications_envoyees} notification(s), ${x.titulaires_alertes} titulaire(s) prévenu(s)`); } catch (e) { toast(e.message, 'err'); }
    };
    return [
      h('div', { class: 'stats' },
        kpi('Élèves analysés', num(r.eleves_analyses)), kpi('Risque élevé', num(r.risque_eleve), '', r.risque_eleve ? 'alert' : ''), kpi('Risque moyen', num(r.risque_moyen)), kpi('Risque faible', num(r.risque_faible)),
        kpi('Échec scolaire', num(r.echec_scolaire)), kpi('Risque d\'abandon', num(r.abandon)), kpi('Double risque', num(r.double_risque), 'absences + résultats'), kpi('Impayés', num(r.impayes))),
      card('Comment le score est calculé', h('ul', { class: 'rules' }, Object.entries(d.regles || {}).map(([k, v]) => h('li', {}, h('b', {}, ({ echec_scolaire: 'Échec scolaire', baisse: 'Baisse des résultats', absences: 'Absences', impayes: 'Impayés', abandon: 'Abandon', niveaux: 'Niveaux de risque' })[k] || k), ' : ', v)))),
      card(`Élèves à surveiller`, h('div', { class: 'row wrap between' }, filters, h('button', { class: 'btn primary', type: 'button', onclick: sendAlerts, disabled: !r.risque_eleve }, '🔔 Envoyer les alertes')), pane,
        h('p', { class: 'muted' }, 'Données personnelles d\'élèves : usage réservé à la direction et à l\'équipe pédagogique.')),
    ];
  });
}
