/* Espace super-administrateur de la plateforme : gestion des établissements (multi-tenant). */
'use strict';

PAGES.ecoles = async () => {
  const root = h('div'); setView(root);
  const fieldsEcole = [
    { name: 'nom', label: "Nom de l'établissement", required: true, min: 3, max: 80 },
    { name: 'ville', label: 'Ville', max: 60 },
  ];
  async function draw() {
    let schools, st;
    try { [schools, st] = await Promise.all([api('GET', '/platform/schools'), api('GET', '/platform/stats')]); }
    catch (e) { return fill(root, h('p', { class: 'form-error' }, e.message)); }
    const create = () => {
      const close = modal('Nouvel établissement', buildForm([
        ...fieldsEcole,
        { name: 'slug', label: 'Identifiant (facultatif)', hint: 'Utilisé à la connexion : minuscules, chiffres et tirets. Généré depuis le nom si vide.', max: 40 },
        { name: 'admin_nom', label: "Nom de l'administrateur", kind: 'name', required: true },
        { name: 'admin_prenom', label: "Prénom de l'administrateur", kind: 'name', required: true },
        { name: 'admin_email', label: "E-mail de l'administrateur", type: 'email', kind: 'email', required: true },
        { name: 'admin_password', label: "Mot de passe de l'administrateur", type: 'password', kind: 'password', required: true, hint: 'Mot de passe temporaire : 8 caractères minimum, lettre et chiffre' },
      ], { submitLabel: "Créer l'établissement", onSubmit: async v => { const r = await api('POST', '/platform/schools', clean(v)); close(); toast(`Établissement « ${r.nom} » créé`); draw(); } }), { wide: true });
    };
    const edit = s => {
      const close = modal('Modifier — ' + s.nom, buildForm(fieldsEcole, { initial: s, onSubmit: async v => { await api('PUT', '/platform/schools/' + s.id, clean(v)); close(); toast('Établissement modifié'); draw(); } }));
    };
    const toggle = async s => {
      const to = !s.actif;
      if (!to && !(await confirmBox(`Désactiver « ${s.nom} » ? Plus aucun utilisateur de cet établissement ne pourra se connecter (les données sont conservées).`, 'Désactiver'))) return;
      try { await api('PUT', '/platform/schools/' + s.id, { actif: to }); toast(to ? 'Établissement activé' : 'Établissement désactivé'); draw(); } catch (e) { toast(e.message, 'err'); }
    };
    fill(root,
      head('Établissements', h('button', { class: 'btn primary', type: 'button', onclick: create }, '+ Nouvel établissement')),
      h('div', { class: 'stats' }, kpi('Établissements', st.etablissements, `${st.actifs} actif(s)`), kpi('Élèves', st.eleves), kpi('Enseignants', st.enseignants), kpi('Parents', st.parents), kpi('Utilisateurs', st.utilisateurs)),
      card('Établissements de la plateforme', h('p', { class: 'muted' }, 'Chaque établissement possède sa propre base de données et ses propres fichiers : aucune donnée n\'est partagée entre établissements.'),
        table([
          { h: 'Établissement', f: s => h('b', {}, s.nom) }, { h: 'Identifiant', f: s => h('code', {}, s.slug) }, { h: 'Ville', f: s => s.ville || '—' },
          { h: 'Élèves', f: s => s.stats.eleves }, { h: 'Enseignants', f: s => s.stats.enseignants }, { h: 'Parents', f: s => s.stats.parents }, { h: 'Classes', f: s => s.stats.classes },
          { h: 'Statut', f: s => badge(s.actif ? 'Actif' : 'Désactivé', s.actif ? 'ok' : 'off') },
          { h: 'Actions', f: s => h('div', { class: 'row' }, btn('Modifier', () => edit(s)), btn(s.actif ? 'Désactiver' : 'Activer', () => toggle(s), s.actif ? 'danger' : '')) },
        ], schools, 'Aucun établissement')));
  }
  await draw();
};
