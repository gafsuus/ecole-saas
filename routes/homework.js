const router = require('express').Router();
const path = require('path');
const { validate, HttpError, nowLocal } = require('../lib/validate');
const U = require('../lib/util');
const { db, auth, audit, idParam, mustFind } = U;

// Nettoie les fichiers déjà reçus si la requête est rejetée
const guarded = fn => (req, res, next) => {
  try { return fn(req, res, next); } catch (e) { U.cleanupUploaded(req.files || (req.file ? [req.file] : [])); throw e; }
};

const hwSelect = `SELECT h.*, m.nom AS matiere, c.niveau||' '||c.section AS classe, u.prenom||' '||u.nom AS enseignant
  FROM homework h JOIN matieres m ON m.id=h.matiere_id JOIN classes c ON c.id=h.classe_id JOIN users u ON u.id=h.teacher_id
  WHERE h.deleted_at IS NULL`;

const deadlinePassed = h => nowLocal().slice(0, 16) > h.date_remise;
const correctionVisible = h => !!h.correction_published && nowLocal().slice(0, 16) >= h.date_remise;
const isOwner = (u, h) => u.role === 'admin' || (u.role === 'teacher' && h.teacher_id === u.id);

function canViewHomework(u, h) {
  if (isOwner(u, h) || u.role === 'director') return true; // la direction consulte en lecture seule
  if (u.role === 'student') { const sid = U.studentIdOfUser(u.id); return !!sid && db.prepare('SELECT classe_id FROM students WHERE id=?').get(sid)?.classe_id === h.classe_id; }
  if (u.role === 'parent') return U.childrenIds(u.id).some(id => db.prepare('SELECT classe_id FROM students WHERE id=?').get(id)?.classe_id === h.classe_id);
  return false;
}
function mustViewHomework(req, id) {
  const h = db.prepare(hwSelect + ' AND h.id=?').get(id);
  if (!h) throw new HttpError(404, 'Devoir introuvable');
  if (!canViewHomework(req.user, h)) throw new HttpError(403, "Vous n'avez pas accès à ce devoir");
  return h;
}
function subStatus(h, sub) {
  if (!sub) return 'non_rendu';
  if (sub.note !== null && sub.note !== undefined) return 'note';
  return sub.en_retard ? 'en_retard' : 'rendu';
}
function shapeSub(sub, h, viewerIsTeacherSide) {
  if (!sub) return null;
  return {
    id: sub.id, student_id: sub.student_id, submitted_at: sub.submitted_at, updated_at: sub.updated_at, en_retard: !!sub.en_retard,
    commentaire_eleve: sub.commentaire_eleve, note: sub.note, bareme: h.bareme, commentaire_prof: sub.commentaire_prof, graded_at: sub.graded_at,
    fichiers: U.listFiles('submission', sub.id), statut: subStatus(h, sub),
  };
}
function baseShape(h, u) {
  const out = {
    id: h.id, titre: h.titre, description: h.description, matiere_id: h.matiere_id, matiere: h.matiere, classe_id: h.classe_id, classe: h.classe,
    enseignant: h.enseignant, teacher_id: h.teacher_id, date_remise: h.date_remise, bareme: h.bareme, created_at: h.created_at,
    echeance_depassee: deadlinePassed(h), fichiers: U.listFiles('homework', h.id),
    correction_publiee: !!h.correction_published, correction_visible: correctionVisible(h),
  };
  out.correction_fichiers = (isOwner(u, h) || out.correction_visible) ? U.listFiles('correction', h.id) : [];
  return out;
}
function classAudience(classeId) {
  const students = U.studentsOfClass(classeId);
  const ids = [];
  for (const s of students) { if (s.user_id) ids.push(s.user_id); U.parentsOf(s.id).forEach(p => ids.push(p.id)); }
  return ids;
}

// ======================= LISTE =======================
router.get('/homework', auth(), (req, res) => {
  const u = req.user;
  let rows = [];
  if (u.role === 'teacher' || u.role === 'admin' || u.role === 'director') {
    let sql = hwSelect; const args = [];
    if (u.role === 'teacher') { sql += ' AND h.teacher_id=?'; args.push(u.id); }
    if (req.query.classe_id) { sql += ' AND h.classe_id=?'; args.push(Number(req.query.classe_id)); }
    rows = db.prepare(sql + ' ORDER BY h.date_remise DESC').all(...args).map(h => ({
      ...baseShape(h, u),
      nb_eleves: U.studentsOfClass(h.classe_id).length,
      nb_depots: db.prepare('SELECT COUNT(*) n FROM submissions WHERE homework_id=?').get(h.id).n,
    }));
  } else if (u.role === 'student' || u.role === 'parent') {
    const sids = u.role === 'student' ? [U.studentIdOfUser(u.id)].filter(Boolean) : U.childrenIds(u.id);
    const wanted = req.query.student_id ? Number(req.query.student_id) : null;
    if (wanted && !sids.includes(wanted)) throw new HttpError(403, "Vous n'avez pas accès à cet élève");
    for (const sid of sids.filter(id => !wanted || id === wanted)) {
      const s = db.prepare('SELECT * FROM students WHERE id=?').get(sid);
      if (!s.classe_id) continue;
      for (const h of db.prepare(hwSelect + ' AND h.classe_id=? ORDER BY h.date_remise DESC').all(s.classe_id)) {
        const sub = db.prepare('SELECT * FROM submissions WHERE homework_id=? AND student_id=?').get(h.id, sid);
        const row = { ...baseShape(h, u), student_id: sid, student_prenom: s.prenom, statut: subStatus(h, sub), depot: shapeSub(sub, h) };
        if (u.role === 'parent') row.vu = !!db.prepare('SELECT 1 FROM homework_seen WHERE homework_id=? AND student_id=? AND parent_id=?').get(h.id, sid, u.id);
        rows.push(row);
      }
    }
  } else throw new HttpError(403, 'Accès refusé pour votre rôle');
  res.json(rows);
});

// ======================= DÉTAIL =======================
router.get('/homework/:id', auth(), (req, res) => {
  const h = mustViewHomework(req, idParam(req));
  const u = req.user;
  const out = baseShape(h, u);
  if (isOwner(u, h) || u.role === 'director') {
    out.depots = U.studentsOfClass(h.classe_id).map(s => {
      const sub = db.prepare('SELECT * FROM submissions WHERE homework_id=? AND student_id=?').get(h.id, s.id);
      return { student_id: s.id, nom: s.nom, prenom: s.prenom, statut: subStatus(h, sub), depot: shapeSub(sub, h) };
    });
  } else {
    const sids = u.role === 'student' ? [U.studentIdOfUser(u.id)] : U.childrenIds(u.id);
    out.enfants = sids.map(sid => db.prepare('SELECT * FROM students WHERE id=?').get(sid)).filter(s => s && s.classe_id === h.classe_id).map(s => {
      const sub = db.prepare('SELECT * FROM submissions WHERE homework_id=? AND student_id=?').get(h.id, s.id);
      return { student_id: s.id, prenom: s.prenom, nom: s.nom, statut: subStatus(h, sub), depot: shapeSub(sub, h),
        vu: u.role === 'parent' ? !!db.prepare('SELECT 1 FROM homework_seen WHERE homework_id=? AND student_id=? AND parent_id=?').get(h.id, s.id, u.id) : undefined };
    });
  }
  res.json(out);
});

// ======================= CRÉATION / MODIFICATION / SUPPRESSION (enseignant) =======================
const hwRules = {
  titre: { type: 'text', required: true, label: 'Titre', min: 2, max: 120 },
  description: { type: 'text', label: 'Description', max: 3000 },
  matiere_id: { type: 'int', required: true, min: 1, label: 'Matière' },
  classe_id: { type: 'int', required: true, min: 1, label: 'Classe' },
  date_remise: { type: 'datetime', required: true, label: 'Date de remise' },
  bareme: { type: 'num', label: 'Barème', min: 1, max: 100, default: 20 },
};
router.post('/homework', auth('teacher'), U.upload.array('files', 5), guarded((req, res) => {
  const v = validate(req.body, { ...hwRules, date_remise: { ...hwRules.date_remise, notPast: true } });
  mustFind('classes', v.classe_id, 'Classe'); mustFind('matieres', v.matiere_id, 'Matière');
  if (!U.teacherTeaches(req.user.id, v.classe_id, v.matiere_id)) throw new HttpError(403, "Vous n'enseignez pas cette matière dans cette classe");
  const id = db.transaction(() => {
    const annee = db.prepare('SELECT annee_scolaire FROM classes WHERE id=?').get(v.classe_id).annee_scolaire;
    const hid = db.prepare('INSERT INTO homework(titre,description,matiere_id,classe_id,teacher_id,date_remise,bareme,annee_scolaire) VALUES(?,?,?,?,?,?,?,?)')
      .run(v.titre, v.description || null, v.matiere_id, v.classe_id, req.user.id, v.date_remise, v.bareme ?? 20, annee).lastInsertRowid;
    U.saveFiles('homework', hid, req.files);
    return hid;
  })();
  audit(req.user.id, 'devoir', id, 'create', null, v);
  const m = db.prepare('SELECT nom FROM matieres WHERE id=?').get(v.matiere_id);
  U.notify(classAudience(v.classe_id), { type: 'homework', titre: `Nouveau devoir : ${v.titre}`, corps: `${m.nom} — à rendre avant le ${v.date_remise.replace('T', ' ')}`, link: `#/devoirs/${id}` }, { email: true });
  res.status(201).json(baseShape(db.prepare(hwSelect + ' AND h.id=?').get(id), req.user));
}));

router.put('/homework/:id', auth('teacher', 'admin'), U.upload.array('files', 5), guarded((req, res) => {
  const id = idParam(req);
  const h = mustFind('homework', id, 'Devoir');
  if (!isOwner(req.user, h)) throw new HttpError(403, "Ce devoir ne vous appartient pas");
  const v = validate(req.body, { titre: hwRules.titre, description: hwRules.description, date_remise: hwRules.date_remise, bareme: hwRules.bareme }, { partial: true });
  if (v.bareme) {
    const over = db.prepare('SELECT COUNT(*) n FROM submissions WHERE homework_id=? AND note>?').get(id, v.bareme).n;
    if (over) throw new HttpError(409, `${over} note(s) dépassent le nouveau barème`, { fields: { bareme: 'Trop bas' } });
  }
  const rm = req.body.remove_file_ids ? validate({ r: req.body.remove_file_ids }, { r: { type: 'ids' } }).r : [];
  const n = { ...h, ...v };
  db.transaction(() => {
    db.prepare('UPDATE homework SET titre=?,description=?,date_remise=?,bareme=? WHERE id=?').run(n.titre, n.description || null, n.date_remise, n.bareme, id);
    if (rm.length) U.removeFileRows(db.prepare(`SELECT * FROM files WHERE owner_type='homework' AND owner_id=? AND id IN (${rm.map(() => '?').join(',')})`).all(id, ...rm));
    U.saveFiles('homework', id, req.files);
  })();
  audit(req.user.id, 'devoir', id, 'update', h, v);
  if (v.date_remise && v.date_remise !== h.date_remise)
    U.notify(classAudience(h.classe_id), { type: 'homework', titre: `Devoir modifié : ${n.titre}`, corps: `Nouvelle date de remise : ${v.date_remise.replace('T', ' ')}`, link: `#/devoirs/${id}` });
  res.json(baseShape(db.prepare(hwSelect + ' AND h.id=?').get(id), req.user));
}));

router.delete('/homework/:id', auth('teacher', 'admin'), (req, res) => {
  const id = idParam(req);
  const h = mustFind('homework', id, 'Devoir');
  if (!isOwner(req.user, h)) throw new HttpError(403, "Ce devoir ne vous appartient pas");
  const nb = db.prepare('SELECT COUNT(*) n FROM submissions WHERE homework_id=?').get(id).n;
  if (nb && req.query.confirm !== 'true')
    throw new HttpError(409, `${nb} travail(aux) d'élèves ont déjà été déposé(s). Confirmez pour supprimer le devoir.`, { needConfirm: true, references: { depots: nb } });
  U.softDelete('homework', id);
  audit(req.user.id, 'devoir', id, 'delete', h, { depots: nb });
  res.json({ ok: true });
});

// ======================= DÉPÔTS (élève) =======================
router.post('/homework/:id/submissions', auth('student'), U.upload.array('files', 5), guarded((req, res) => {
  const h = mustViewHomework(req, idParam(req));
  const sid = U.studentIdOfUser(req.user.id);
  const v = validate(req.body, { commentaire: { type: 'text', label: 'Commentaire', max: 500 } });
  if (!req.files || !req.files.length) throw new HttpError(400, 'Veuillez corriger les champs invalides', { fields: { files: 'Joignez au moins un fichier' } });
  const existing = db.prepare('SELECT * FROM submissions WHERE homework_id=? AND student_id=?').get(h.id, sid);
  const now = nowLocal();
  let subId;
  if (existing) {
    if (existing.note !== null) throw new HttpError(403, 'Ce travail a déjà été noté : il ne peut plus être modifié');
    if (deadlinePassed(h)) throw new HttpError(403, 'La date de remise est dépassée : le dépôt ne peut plus être remplacé');
    db.transaction(() => {
      U.removeFilesOf('submission', existing.id);
      U.saveFiles('submission', existing.id, req.files);
      db.prepare('UPDATE submissions SET commentaire_eleve=?,updated_at=? WHERE id=?').run(v.commentaire || null, now, existing.id);
    })();
    subId = existing.id;
  } else {
    subId = db.transaction(() => {
      const id = db.prepare('INSERT INTO submissions(homework_id,student_id,commentaire_eleve,submitted_at,updated_at,en_retard) VALUES(?,?,?,?,?,?)')
        .run(h.id, sid, v.commentaire || null, now, now, deadlinePassed(h) ? 1 : 0).lastInsertRowid;
      U.saveFiles('submission', id, req.files);
      return id;
    })();
  }
  audit(req.user.id, 'depot', subId, existing ? 'replace' : 'create', null, { homework_id: h.id });
  const s = db.prepare('SELECT prenom,nom FROM students WHERE id=?').get(sid);
  U.notify([h.teacher_id], { type: 'submission', titre: `Travail déposé : ${h.titre}`, corps: `${s.prenom} ${s.nom}${deadlinePassed(h) ? ' (en retard)' : ''}`, link: `#/devoirs/${h.id}` });
  res.status(existing ? 200 : 201).json(shapeSub(db.prepare('SELECT * FROM submissions WHERE id=?').get(subId), h));
}));

router.delete('/homework/:id/submissions/me', auth('student'), (req, res) => {
  const h = mustViewHomework(req, idParam(req));
  const sid = U.studentIdOfUser(req.user.id);
  const sub = db.prepare('SELECT * FROM submissions WHERE homework_id=? AND student_id=?').get(h.id, sid);
  if (!sub) throw new HttpError(404, "Vous n'avez rien déposé pour ce devoir");
  if (sub.note !== null) throw new HttpError(403, 'Ce travail a déjà été noté');
  if (deadlinePassed(h)) throw new HttpError(403, 'La date de remise est dépassée');
  U.removeFilesOf('submission', sub.id);
  db.prepare('DELETE FROM submissions WHERE id=?').run(sub.id);
  audit(req.user.id, 'depot', sub.id, 'delete', sub, null);
  res.json({ ok: true });
});

// ======================= NOTATION (enseignant) =======================
router.put('/submissions/:id/grade', auth('teacher', 'admin'), (req, res) => {
  const sub = db.prepare('SELECT * FROM submissions WHERE id=?').get(idParam(req));
  if (!sub) throw new HttpError(404, 'Dépôt introuvable');
  const h = mustFind('homework', sub.homework_id, 'Devoir');
  if (!isOwner(req.user, h)) throw new HttpError(403, "Ce devoir ne vous appartient pas");
  const v = validate(req.body, {
    note: { type: 'num', required: true, label: `Note (sur ${h.bareme})`, min: 0, max: h.bareme },
    commentaire: { type: 'text', label: 'Commentaire', max: 500 },
  });
  db.prepare('UPDATE submissions SET note=?,commentaire_prof=?,graded_at=? WHERE id=?').run(v.note, v.commentaire || null, nowLocal(), sub.id);
  audit(req.user.id, 'depot', sub.id, 'grade', { note: sub.note }, v);
  const s = db.prepare('SELECT * FROM students WHERE id=?').get(sub.student_id);
  const targets = U.parentsOf(s.id).map(p => p.id); if (s.user_id) targets.push(s.user_id);
  U.notify(targets, { type: 'grade', titre: `Devoir noté : ${h.titre}`, corps: `${s.prenom} : ${v.note}/${h.bareme}`, link: `#/devoirs/${h.id}` });
  res.json(shapeSub(db.prepare('SELECT * FROM submissions WHERE id=?').get(sub.id), h));
});

// ======================= CORRECTION =======================
router.post('/homework/:id/correction', auth('teacher', 'admin'), U.upload.array('files', 5), guarded((req, res) => {
  const h = mustFind('homework', idParam(req), 'Devoir');
  if (!isOwner(req.user, h)) throw new HttpError(403, "Ce devoir ne vous appartient pas");
  const v = validate(req.body, { publier: { type: 'bool', label: 'Publier', default: true } });
  const have = db.prepare("SELECT COUNT(*) n FROM files WHERE owner_type='correction' AND owner_id=?").get(h.id).n;
  if (!req.files.length && !have) throw new HttpError(400, 'Veuillez corriger les champs invalides', { fields: { files: 'Joignez le fichier du corrigé' } });
  U.saveFiles('correction', h.id, req.files);
  const publier = v.publier !== false;
  db.prepare('UPDATE homework SET correction_published=? WHERE id=?').run(publier ? 1 : 0, h.id);
  audit(req.user.id, 'devoir', h.id, 'correction', null, { publier, fichiers: req.files.length });
  if (publier) U.notify(classAudience(h.classe_id), { type: 'correction', titre: `Correction publiée : ${h.titre}`, corps: `Disponible à partir du ${h.date_remise.replace('T', ' ')}`, link: `#/devoirs/${h.id}` });
  res.json(baseShape(db.prepare(hwSelect + ' AND h.id=?').get(h.id), req.user));
}));
router.post('/homework/:id/correction/publish', auth('teacher', 'admin'), (req, res) => {
  const h = mustFind('homework', idParam(req), 'Devoir');
  if (!isOwner(req.user, h)) throw new HttpError(403, "Ce devoir ne vous appartient pas");
  const v = validate(req.body, { publie: { type: 'bool', required: true, label: 'Publié' } });
  db.prepare('UPDATE homework SET correction_published=? WHERE id=?').run(v.publie ? 1 : 0, h.id);
  audit(req.user.id, 'devoir', h.id, v.publie ? 'correction_publish' : 'correction_unpublish', null, null);
  res.json({ ok: true, correction_publiee: v.publie });
});
router.delete('/homework/:id/correction/:fileId', auth('teacher', 'admin'), (req, res) => {
  const h = mustFind('homework', idParam(req), 'Devoir');
  if (!isOwner(req.user, h)) throw new HttpError(403, "Ce devoir ne vous appartient pas");
  const f = db.prepare("SELECT * FROM files WHERE id=? AND owner_type='correction' AND owner_id=?").get(idParam(req, 'fileId'), h.id);
  if (!f) throw new HttpError(404, 'Fichier introuvable');
  U.removeFileRows([f]);
  res.json({ ok: true });
});

// ======================= « VU » PAR LE PARENT =======================
router.post('/homework/:id/seen', auth('parent'), (req, res) => {
  const h = mustViewHomework(req, idParam(req));
  const v = validate(req.body, { student_id: { type: 'int', required: true, min: 1, label: 'Élève' } });
  const s = U.requireStudent(req.user, v.student_id);
  if (s.classe_id !== h.classe_id) throw new HttpError(403, "Ce devoir ne concerne pas cet élève");
  db.prepare('INSERT OR IGNORE INTO homework_seen(homework_id,student_id,parent_id) VALUES(?,?,?)').run(h.id, s.id, req.user.id);
  res.json({ ok: true });
});

// ======================= TÉLÉCHARGEMENT DE FICHIERS =======================
router.get('/files/:id', auth(), (req, res) => {
  const f = db.prepare('SELECT * FROM files WHERE id=?').get(idParam(req));
  if (!f) throw new HttpError(404, 'Fichier introuvable');
  const u = req.user;
  let ok = false;
  if (f.owner_type === 'homework' || f.owner_type === 'correction') {
    const h = db.prepare(hwSelect + ' AND h.id=?').get(f.owner_id);
    ok = !!h && canViewHomework(u, h) && (f.owner_type === 'homework' || isOwner(u, h) || correctionVisible(h));
  } else if (f.owner_type === 'submission') {
    const sub = db.prepare('SELECT * FROM submissions WHERE id=?').get(f.owner_id);
    const h = sub && db.prepare('SELECT * FROM homework WHERE id=?').get(sub.homework_id);
    ok = !!sub && (isOwner(u, h) || U.canAccessStudent(u, sub.student_id) && (u.role === 'student' || u.role === 'parent'));
  } else if (f.owner_type === 'message') {
    const m = db.prepare('SELECT * FROM messages WHERE id=?').get(f.owner_id);
    ok = !!m && (m.sender_id === u.id || (m.status === 'sent' && !!db.prepare('SELECT 1 FROM message_recipients WHERE message_id=? AND user_id=?').get(m.id, u.id)));
  } else if (f.owner_type === 'student_photo') ok = U.canAccessStudent(u, f.owner_id);
  if (!ok) throw new HttpError(403, "Vous n'avez pas accès à ce fichier");
  res.download(path.join(U.uploadDir(), f.stored_name), f.original_name);
});

module.exports = router;
