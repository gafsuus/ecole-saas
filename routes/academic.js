const router = require('express').Router();
const { validate, HttpError, nowLocal } = require('../lib/validate');
const U = require('../lib/util');
const { db, auth, audit, idParam, mustFind, NIVEAUX, currentYear } = U;

// ======================= CLASSES =======================
const classSelect = `SELECT c.*, u.prenom||' '||u.nom AS titulaire,
  (SELECT COUNT(*) FROM students s WHERE s.classe_id=c.id AND s.deleted_at IS NULL) AS effectif
  FROM classes c LEFT JOIN users u ON u.id=c.teacher_id`;
const withLabel = r => ({ ...r, label: `${r.niveau} ${r.section}` });

router.get('/classes', auth(), (req, res) => {
  const annee = req.query.annee || currentYear();
  let rows = db.prepare(`${classSelect} WHERE c.deleted_at IS NULL ${annee === 'all' ? '' : 'AND c.annee_scolaire=?'} ORDER BY c.niveau,c.section`)
    .all(...(annee === 'all' ? [] : [annee]));
  const u = req.user;
  if (u.role === 'teacher') { const ids = U.teacherClassIds(u.id); rows = rows.filter(r => ids.includes(r.id)); }
  if (u.role === 'parent' || u.role === 'student') {
    const sids = u.role === 'parent' ? U.childrenIds(u.id) : [U.studentIdOfUser(u.id)].filter(Boolean);
    const cids = sids.map(id => db.prepare('SELECT classe_id c FROM students WHERE id=?').get(id)?.c);
    rows = rows.filter(r => cids.includes(r.id));
  }
  res.json(rows.map(withLabel));
});

const classRules = {
  niveau: { type: 'enum', values: NIVEAUX, required: true, label: 'Niveau' },
  section: { type: 'text', required: true, label: 'Section', max: 10, pattern: /^[\p{L}0-9 -]+$/u, patternMsg: 'Section invalide (lettres/chiffres, ex. A)' },
  capacite: { type: 'int', required: true, label: 'Capacité maximale', min: 1, max: 60 },
  annee_scolaire: { type: 'year', label: 'Année scolaire' },
  teacher_id: { type: 'int', label: 'Enseignant titulaire', min: 1 },
};
function checkTitulaire(tid) {
  if (tid == null) return;
  if (!db.prepare("SELECT 1 FROM users WHERE id=? AND role='teacher' AND deleted_at IS NULL").get(tid))
    throw new HttpError(400, 'Veuillez corriger les champs invalides', { fields: { teacher_id: "L'enseignant titulaire doit être un compte enseignant existant" } });
}
function checkClassUnique(niveau, section, annee, exceptId = 0) {
  if (db.prepare('SELECT 1 FROM classes WHERE niveau=? AND section=? AND annee_scolaire=? AND deleted_at IS NULL AND id<>?').get(niveau, section, annee, exceptId))
    throw new HttpError(409, `La classe ${niveau} ${section} existe déjà pour ${annee}`);
}

router.post('/classes', auth('admin'), (req, res) => {
  const v = validate(req.body, classRules);
  v.annee_scolaire = v.annee_scolaire || currentYear();
  checkTitulaire(v.teacher_id);
  checkClassUnique(v.niveau, v.section, v.annee_scolaire);
  const id = db.prepare('INSERT INTO classes(niveau,section,capacite,annee_scolaire,teacher_id) VALUES(?,?,?,?,?)')
    .run(v.niveau, v.section, v.capacite, v.annee_scolaire, v.teacher_id || null).lastInsertRowid;
  audit(req.user.id, 'classe', id, 'create', null, v);
  res.status(201).json(withLabel(db.prepare(`${classSelect} WHERE c.id=?`).get(id)));
});

router.put('/classes/:id', auth('admin'), (req, res) => {
  const id = idParam(req);
  const old = db.prepare(`${classSelect} WHERE c.id=? AND c.deleted_at IS NULL`).get(id);
  if (!old) throw new HttpError(404, 'Classe introuvable');
  const v = validate(req.body, classRules, { partial: true });
  const n = { ...old, ...v };
  checkTitulaire(n.teacher_id);
  checkClassUnique(n.niveau, n.section, n.annee_scolaire, id);
  if (n.capacite < old.effectif) throw new HttpError(409, `Capacité insuffisante : la classe compte déjà ${old.effectif} élève(s)`, { fields: { capacite: `Doit être ≥ ${old.effectif}` } });
  db.prepare('UPDATE classes SET niveau=?,section=?,capacite=?,annee_scolaire=?,teacher_id=? WHERE id=?')
    .run(n.niveau, n.section, n.capacite, n.annee_scolaire, n.teacher_id || null, id);
  audit(req.user.id, 'classe', id, 'update', old, v);
  res.json(withLabel(db.prepare(`${classSelect} WHERE c.id=?`).get(id)));
});

router.delete('/classes/:id', auth('admin'), (req, res) => {
  const id = idParam(req);
  const c = db.prepare(`${classSelect} WHERE c.id=? AND c.deleted_at IS NULL`).get(id);
  if (!c) throw new HttpError(404, 'Classe introuvable');
  const target = req.query.reassign_to ? Number(req.query.reassign_to) : null;
  const confirm = req.query.confirm === 'true';
  if (c.effectif > 0 && !target && !confirm)
    throw new HttpError(409, `Suppression bloquée : ${c.effectif} élève(s) sont affectés à cette classe. Réaffectez-les ou confirmez explicitement.`, { needConfirm: true, references: { eleves: c.effectif } });
  db.transaction(() => {
    if (c.effectif > 0) {
      if (target) {
        const t = db.prepare(`${classSelect} WHERE c.id=? AND c.deleted_at IS NULL`).get(target);
        if (!t || t.id === id) throw new HttpError(400, 'Classe de réaffectation invalide');
        if (t.effectif + c.effectif > t.capacite) throw new HttpError(409, `La classe ${t.niveau} ${t.section} n'a pas assez de places (${t.capacite - t.effectif} restantes)`);
        db.prepare('UPDATE students SET classe_id=? WHERE classe_id=? AND deleted_at IS NULL').run(target, id);
      } else db.prepare('UPDATE students SET classe_id=NULL WHERE classe_id=?').run(id);
    }
    db.prepare('DELETE FROM assignments WHERE classe_id=?').run(id);
    db.prepare('UPDATE timetable SET deleted_at=? WHERE classe_id=? AND deleted_at IS NULL').run(nowLocal(), id);
    U.softDelete('classes', id);
  })();
  audit(req.user.id, 'classe', id, 'delete', c, { reassign_to: target });
  res.json({ ok: true });
});

router.get('/classes/:id/students', auth('admin', 'director', 'teacher', 'accountant'), (req, res) => {
  const id = idParam(req);
  mustFind('classes', id, 'Classe');
  if (req.user.role === 'teacher' && !U.teacherClassIds(req.user.id).includes(id)) throw new HttpError(403, "Cette classe ne vous est pas affectée");
  res.json(U.studentsOfClass(id).map(s => ({ id: s.id, nom: s.nom, prenom: s.prenom, date_naissance: s.date_naissance })));
});

// ======================= MATIÈRES =======================
const matRules = {
  nom: { type: 'text', required: true, label: 'Nom', min: 2, max: 60, pattern: /^[\p{L}][\p{L}\p{M}0-9'’ .&-]*$/u, patternMsg: 'Nom de matière invalide' },
  coefficient: { type: 'num', required: true, label: 'Coefficient', min: 0.5, max: 10 },
  niveau: { type: 'enum', values: ['Tous', ...NIVEAUX], label: 'Niveau', default: 'Tous' },
};
router.get('/matieres', auth(), (req, res) => {
  res.json(db.prepare('SELECT * FROM matieres WHERE deleted_at IS NULL ORDER BY nom').all());
});
router.post('/matieres', auth('admin'), (req, res) => {
  const v = validate(req.body, matRules);
  v.niveau = v.niveau || 'Tous';
  if (db.prepare('SELECT 1 FROM matieres WHERE nom=? AND niveau=? AND deleted_at IS NULL').get(v.nom, v.niveau))
    throw new HttpError(409, 'Cette matière existe déjà pour ce niveau');
  const id = db.prepare('INSERT INTO matieres(nom,coefficient,niveau) VALUES(?,?,?)').run(v.nom, v.coefficient, v.niveau).lastInsertRowid;
  audit(req.user.id, 'matiere', id, 'create', null, v);
  res.status(201).json(db.prepare('SELECT * FROM matieres WHERE id=?').get(id));
});
router.put('/matieres/:id', auth('admin'), (req, res) => {
  const id = idParam(req);
  const old = mustFind('matieres', id, 'Matière');
  const v = validate(req.body, matRules, { partial: true });
  const n = { ...old, ...v, niveau: v.niveau || old.niveau };
  if (db.prepare('SELECT 1 FROM matieres WHERE nom=? AND niveau=? AND deleted_at IS NULL AND id<>?').get(n.nom, n.niveau, id))
    throw new HttpError(409, 'Cette matière existe déjà pour ce niveau');
  db.prepare('UPDATE matieres SET nom=?,coefficient=?,niveau=? WHERE id=?').run(n.nom, n.coefficient, n.niveau, id);
  audit(req.user.id, 'matiere', id, 'update', old, v);
  res.json(db.prepare('SELECT * FROM matieres WHERE id=?').get(id));
});
router.delete('/matieres/:id', auth('admin'), (req, res) => {
  const id = idParam(req);
  const m = mustFind('matieres', id, 'Matière');
  const refs = {
    evaluations: db.prepare('SELECT COUNT(*) n FROM evaluations WHERE matiere_id=? AND deleted_at IS NULL').get(id).n,
    affectations: db.prepare('SELECT COUNT(*) n FROM assignments WHERE matiere_id=?').get(id).n,
    devoirs: db.prepare('SELECT COUNT(*) n FROM homework WHERE matiere_id=? AND deleted_at IS NULL').get(id).n,
    creneaux: db.prepare('SELECT COUNT(*) n FROM timetable WHERE matiere_id=? AND deleted_at IS NULL').get(id).n,
  };
  const used = Object.entries(refs).filter(([, n]) => n > 0);
  if (used.length) throw new HttpError(409, `Suppression impossible : matière utilisée (${used.map(([k, n]) => `${k}: ${n}`).join(', ')})`, { references: refs });
  U.softDelete('matieres', id);
  audit(req.user.id, 'matiere', id, 'delete', m, null);
  res.json({ ok: true });
});

// ======================= AFFECTATIONS ENSEIGNANT ↔ MATIÈRE ↔ CLASSE =======================
router.get('/assignments', auth('admin', 'director', 'teacher'), (req, res) => {
  let sql = `SELECT a.id,a.teacher_id,a.matiere_id,a.classe_id, u.prenom||' '||u.nom AS enseignant, m.nom AS matiere,
    c.niveau||' '||c.section AS classe, c.annee_scolaire FROM assignments a
    JOIN users u ON u.id=a.teacher_id JOIN matieres m ON m.id=a.matiere_id JOIN classes c ON c.id=a.classe_id
    WHERE c.deleted_at IS NULL AND m.deleted_at IS NULL`;
  const args = [];
  if (req.user.role === 'teacher') { sql += ' AND a.teacher_id=?'; args.push(req.user.id); }
  else if (req.query.teacher_id) { sql += ' AND a.teacher_id=?'; args.push(Number(req.query.teacher_id)); }
  if (req.query.classe_id) { sql += ' AND a.classe_id=?'; args.push(Number(req.query.classe_id)); }
  res.json(db.prepare(sql + ' ORDER BY classe, matiere').all(...args));
});
router.post('/assignments', auth('admin'), (req, res) => {
  const v = validate(req.body, {
    teacher_id: { type: 'int', required: true, min: 1, label: 'Enseignant' },
    matiere_id: { type: 'int', required: true, min: 1, label: 'Matière' },
    classe_id: { type: 'int', required: true, min: 1, label: 'Classe' },
  });
  if (!db.prepare("SELECT 1 FROM users WHERE id=? AND role='teacher' AND deleted_at IS NULL").get(v.teacher_id))
    throw new HttpError(400, 'Veuillez corriger les champs invalides', { fields: { teacher_id: 'Enseignant inexistant' } });
  const m = mustFind('matieres', v.matiere_id, 'Matière');
  const c = mustFind('classes', v.classe_id, 'Classe');
  if (m.niveau !== 'Tous' && m.niveau !== c.niveau)
    throw new HttpError(400, `La matière ${m.nom} est réservée au niveau ${m.niveau} (classe ${c.niveau})`);
  if (db.prepare('SELECT 1 FROM assignments WHERE teacher_id=? AND matiere_id=? AND classe_id=?').get(v.teacher_id, v.matiere_id, v.classe_id))
    throw new HttpError(409, 'Cette affectation existe déjà');
  const id = db.prepare('INSERT INTO assignments(teacher_id,matiere_id,classe_id) VALUES(?,?,?)').run(v.teacher_id, v.matiere_id, v.classe_id).lastInsertRowid;
  audit(req.user.id, 'affectation', id, 'create', null, v);
  U.notify([v.teacher_id], { type: 'assignment', titre: 'Nouvelle affectation', corps: `${m.nom} — ${c.niveau} ${c.section}` });
  res.status(201).json({ id, ...v });
});
router.delete('/assignments/:id', auth('admin'), (req, res) => {
  const id = idParam(req);
  const a = db.prepare('SELECT * FROM assignments WHERE id=?').get(id);
  if (!a) throw new HttpError(404, 'Affectation introuvable');
  const used = db.prepare('SELECT COUNT(*) n FROM evaluations WHERE teacher_id=? AND classe_id=? AND matiere_id=? AND deleted_at IS NULL').get(a.teacher_id, a.classe_id, a.matiere_id).n
    + db.prepare('SELECT COUNT(*) n FROM homework WHERE teacher_id=? AND classe_id=? AND matiere_id=? AND deleted_at IS NULL').get(a.teacher_id, a.classe_id, a.matiere_id).n;
  if (used && req.query.confirm !== 'true')
    throw new HttpError(409, `Cette affectation a ${used} évaluation(s)/devoir(s) associés. Confirmez pour la supprimer (l'historique est conservé).`, { needConfirm: true });
  db.prepare('DELETE FROM assignments WHERE id=?').run(id);
  audit(req.user.id, 'affectation', id, 'delete', a, null);
  res.json({ ok: true });
});

// ======================= SALLES =======================
const salleRules = {
  nom: { type: 'text', required: true, label: 'Nom', min: 1, max: 40 },
  capacite: { type: 'int', required: true, label: 'Capacité', min: 1, max: 200 },
  disponible: { type: 'bool', label: 'Disponibilité', default: true },
};
router.get('/salles', auth(), (req, res) => {
  res.json(db.prepare('SELECT * FROM salles WHERE deleted_at IS NULL ORDER BY nom').all().map(s => ({ ...s, disponible: !!s.disponible })));
});
router.post('/salles', auth('admin'), (req, res) => {
  const v = validate(req.body, salleRules);
  if (db.prepare('SELECT 1 FROM salles WHERE nom=? AND deleted_at IS NULL').get(v.nom)) throw new HttpError(409, 'Une salle porte déjà ce nom');
  const id = db.prepare('INSERT INTO salles(nom,capacite,disponible) VALUES(?,?,?)').run(v.nom, v.capacite, v.disponible === false ? 0 : 1).lastInsertRowid;
  audit(req.user.id, 'salle', id, 'create', null, v);
  res.status(201).json(db.prepare('SELECT * FROM salles WHERE id=?').get(id));
});
router.put('/salles/:id', auth('admin'), (req, res) => {
  const id = idParam(req);
  const old = mustFind('salles', id, 'Salle');
  const v = validate(req.body, salleRules, { partial: true });
  const n = { ...old, ...v };
  if (db.prepare('SELECT 1 FROM salles WHERE nom=? AND deleted_at IS NULL AND id<>?').get(n.nom, id)) throw new HttpError(409, 'Une salle porte déjà ce nom');
  db.prepare('UPDATE salles SET nom=?,capacite=?,disponible=? WHERE id=?').run(n.nom, n.capacite, n.disponible ? 1 : 0, id);
  audit(req.user.id, 'salle', id, 'update', old, v);
  res.json(db.prepare('SELECT * FROM salles WHERE id=?').get(id));
});
router.delete('/salles/:id', auth('admin'), (req, res) => {
  const id = idParam(req);
  const s = mustFind('salles', id, 'Salle');
  const n = db.prepare('SELECT COUNT(*) n FROM timetable WHERE salle_id=? AND deleted_at IS NULL').get(id).n;
  if (n) throw new HttpError(409, `Suppression impossible : la salle est affectée à ${n} cours dans l'emploi du temps`, { references: { creneaux: n } });
  U.softDelete('salles', id);
  audit(req.user.id, 'salle', id, 'delete', s, null);
  res.json({ ok: true });
});

// ======================= EMPLOI DU TEMPS =======================
const JOURS = ['', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
const ttSelect = `SELECT t.*, m.nom AS matiere, c.niveau||' '||c.section AS classe, u.prenom||' '||u.nom AS enseignant, s.nom AS salle
  FROM timetable t JOIN matieres m ON m.id=t.matiere_id JOIN classes c ON c.id=t.classe_id
  JOIN users u ON u.id=t.teacher_id LEFT JOIN salles s ON s.id=t.salle_id WHERE t.deleted_at IS NULL`;
const addJour = r => ({ ...r, jour_nom: JOURS[r.jour] });

router.get('/timetable', auth(), (req, res) => {
  const u = req.user;
  let sql = ttSelect, args = [];
  if (u.role === 'teacher') { sql += ' AND t.teacher_id=?'; args.push(u.id); }
  else if (u.role === 'parent' || u.role === 'student') {
    let sid = req.query.student_id ? Number(req.query.student_id) : (u.role === 'student' ? U.studentIdOfUser(u.id) : null);
    if (!sid) throw new HttpError(400, 'Précisez student_id');
    const s = U.requireStudent(u, sid);
    sql += ' AND t.classe_id=?'; args.push(s.classe_id || 0);
  } else {
    if (req.query.classe_id) { sql += ' AND t.classe_id=?'; args.push(Number(req.query.classe_id)); }
    if (req.query.teacher_id) { sql += ' AND t.teacher_id=?'; args.push(Number(req.query.teacher_id)); }
  }
  res.json(db.prepare(sql + ' ORDER BY t.jour,t.debut').all(...args).map(addJour));
});

const ttRules = {
  classe_id: { type: 'int', required: true, min: 1, label: 'Classe' },
  matiere_id: { type: 'int', required: true, min: 1, label: 'Matière' },
  teacher_id: { type: 'int', required: true, min: 1, label: 'Enseignant' },
  salle_id: { type: 'int', min: 1, label: 'Salle' },
  jour: { type: 'int', required: true, min: 1, max: 6, label: 'Jour (1=lundi … 6=samedi)' },
  debut: { type: 'time', required: true, label: 'Heure de début' },
  fin: { type: 'time', required: true, label: "Heure de fin" },
};
function checkSlot(s, exceptId = 0) {
  if (s.debut >= s.fin) throw new HttpError(400, 'Veuillez corriger les champs invalides', { fields: { fin: "L'heure de fin doit être après l'heure de début" } });
  const c = mustFind('classes', s.classe_id, 'Classe');
  mustFind('matieres', s.matiere_id, 'Matière');
  if (!db.prepare("SELECT 1 FROM users WHERE id=? AND role='teacher' AND deleted_at IS NULL").get(s.teacher_id))
    throw new HttpError(400, 'Veuillez corriger les champs invalides', { fields: { teacher_id: 'Enseignant inexistant' } });
  if (s.salle_id) {
    const salle = mustFind('salles', s.salle_id, 'Salle');
    if (!salle.disponible) throw new HttpError(409, `La salle ${salle.nom} est indisponible`);
  }
  const conflicts = db.prepare(`SELECT t.*, u.prenom||' '||u.nom AS ens, sa.nom AS salle_nom, cl.niveau||' '||cl.section AS cl_nom
    FROM timetable t JOIN users u ON u.id=t.teacher_id LEFT JOIN salles sa ON sa.id=t.salle_id JOIN classes cl ON cl.id=t.classe_id
    WHERE t.deleted_at IS NULL AND t.id<>? AND t.jour=? AND t.debut<? AND t.fin>? AND t.annee_scolaire=?
    AND (t.teacher_id=? OR t.classe_id=? OR (? IS NOT NULL AND t.salle_id=?))`)
    .all(exceptId, s.jour, s.fin, s.debut, c.annee_scolaire, s.teacher_id, s.classe_id, s.salle_id || null, s.salle_id || null);
  if (conflicts.length) {
    const x = conflicts[0];
    const why = x.teacher_id === s.teacher_id ? `l'enseignant ${x.ens} a déjà cours`
      : x.classe_id === s.classe_id ? `la classe ${x.cl_nom} a déjà cours` : `la salle ${x.salle_nom} est déjà occupée`;
    throw new HttpError(409, `Conflit d'emploi du temps : ${why} le ${JOURS[x.jour]} de ${x.debut} à ${x.fin}`, { conflict: true });
  }
  return c;
}
function ttPermission(user, s) {
  if (user.role === 'admin') return;
  if (user.role === 'teacher') {
    if (s.teacher_id !== user.id) throw new HttpError(403, 'Vous ne pouvez gérer que vos propres créneaux');
    if (!U.teacherTeaches(user.id, s.classe_id, s.matiere_id)) throw new HttpError(403, "Vous n'êtes pas affecté à cette matière dans cette classe");
    return;
  }
  throw new HttpError(403, 'Accès refusé pour votre rôle');
}
router.post('/timetable', auth('admin', 'teacher'), (req, res) => {
  const v = validate(req.body, ttRules);
  if (req.user.role === 'teacher' && v.teacher_id === undefined) v.teacher_id = req.user.id;
  ttPermission(req.user, v);
  const c = checkSlot(v);
  const id = db.prepare('INSERT INTO timetable(classe_id,matiere_id,teacher_id,salle_id,jour,debut,fin,annee_scolaire) VALUES(?,?,?,?,?,?,?,?)')
    .run(v.classe_id, v.matiere_id, v.teacher_id, v.salle_id || null, v.jour, v.debut, v.fin, c.annee_scolaire).lastInsertRowid;
  audit(req.user.id, 'emploi_du_temps', id, 'create', null, v);
  res.status(201).json(addJour(db.prepare(ttSelect + ' AND t.id=?').get(id)));
});
router.put('/timetable/:id', auth('admin', 'teacher'), (req, res) => {
  const id = idParam(req);
  const old = mustFind('timetable', id, 'Créneau');
  const v = validate(req.body, ttRules, { partial: true });
  const n = { ...old, ...v };
  ttPermission(req.user, old); ttPermission(req.user, n);
  const c = checkSlot(n, id);
  db.prepare('UPDATE timetable SET classe_id=?,matiere_id=?,teacher_id=?,salle_id=?,jour=?,debut=?,fin=?,annee_scolaire=? WHERE id=?')
    .run(n.classe_id, n.matiere_id, n.teacher_id, n.salle_id || null, n.jour, n.debut, n.fin, c.annee_scolaire, id);
  audit(req.user.id, 'emploi_du_temps', id, 'update', old, v);
  res.json(addJour(db.prepare(ttSelect + ' AND t.id=?').get(id)));
});
router.delete('/timetable/:id', auth('admin', 'teacher'), (req, res) => {
  const id = idParam(req);
  const old = mustFind('timetable', id, 'Créneau');
  ttPermission(req.user, old);
  U.softDelete('timetable', id);
  audit(req.user.id, 'emploi_du_temps', id, 'delete', old, null);
  res.json({ ok: true });
});

module.exports = router;
