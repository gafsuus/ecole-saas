const router = require('express').Router();
const PDFDocument = require('pdfkit');
const { validate, HttpError } = require('../lib/validate');
const U = require('../lib/util');
const { db, auth, audit, idParam, mustFind, currentYear } = U;

const r2 = n => Math.round(n * 100) / 100;

// ---------- calcul des moyennes (pondérées par coefficient) ----------
function computeGrades(studentId, annee, trimestre) {
  let sql = `SELECT e.id eid, e.titre, e.type, e.trimestre, e.date, e.bareme, m.id mid, m.nom matiere, m.coefficient coef, n.valeur, n.commentaire
    FROM notes n JOIN evaluations e ON e.id=n.evaluation_id JOIN matieres m ON m.id=e.matiere_id
    WHERE n.student_id=? AND e.deleted_at IS NULL AND e.annee_scolaire=?`;
  const args = [studentId, annee];
  if (trimestre) { sql += ' AND e.trimestre=?'; args.push(trimestre); }
  const rows = db.prepare(sql + ' ORDER BY m.nom, e.date').all(...args);
  const byMat = new Map();
  for (const r of rows) {
    if (!byMat.has(r.mid)) byMat.set(r.mid, { matiere_id: r.mid, matiere: r.matiere, coefficient: r.coef, evaluations: [], sv: 0, sb: 0 });
    const g = byMat.get(r.mid);
    g.evaluations.push({ id: r.eid, titre: r.titre, type: r.type, trimestre: r.trimestre, date: r.date, valeur: r.valeur, bareme: r.bareme, commentaire: r.commentaire });
    g.sv += r.valeur; g.sb += r.bareme;
  }
  const matieres = [...byMat.values()].map(g => ({
    matiere_id: g.matiere_id, matiere: g.matiere, coefficient: g.coefficient,
    moyenne: r2((g.sv / g.sb) * 20), evaluations: g.evaluations,
  }));
  const coefSum = matieres.reduce((a, m) => a + m.coefficient, 0);
  const moyenne_generale = coefSum ? r2(matieres.reduce((a, m) => a + m.moyenne * m.coefficient, 0) / coefSum) : null;
  return { annee_scolaire: annee, trimestre: trimestre || null, matieres, moyenne_generale };
}

// ======================= ÉVALUATIONS =======================
const evalRules = {
  classe_id: { type: 'int', required: true, min: 1, label: 'Classe' },
  matiere_id: { type: 'int', required: true, min: 1, label: 'Matière' },
  titre: { type: 'text', required: true, label: 'Titre', min: 2, max: 100 },
  type: { type: 'enum', values: ['controle_continu', 'examen_trimestriel'], required: true, label: "Type d'évaluation" },
  trimestre: { type: 'int', required: true, min: 1, max: 3, label: 'Trimestre' },
  date: { type: 'date', required: true, label: 'Date' },
  bareme: { type: 'num', label: 'Barème', min: 1, max: 100, default: 20 },
};
function canManageEval(user, ev) {
  if (user.role === 'admin') return true;
  return user.role === 'teacher' && ev.teacher_id === user.id;
}
const evalSelect = `SELECT e.*, m.nom AS matiere, c.niveau||' '||c.section AS classe,
  (SELECT COUNT(*) FROM notes n WHERE n.evaluation_id=e.id) AS nb_notes
  FROM evaluations e JOIN matieres m ON m.id=e.matiere_id JOIN classes c ON c.id=e.classe_id WHERE e.deleted_at IS NULL`;

router.get('/evaluations', auth('admin', 'director', 'teacher'), (req, res) => {
  let sql = evalSelect; const args = [];
  if (req.user.role === 'teacher') { sql += ' AND e.teacher_id=?'; args.push(req.user.id); }
  for (const k of ['classe_id', 'matiere_id', 'trimestre']) if (req.query[k]) { sql += ` AND e.${k}=?`; args.push(Number(req.query[k])); }
  sql += ' AND e.annee_scolaire=?'; args.push(req.query.annee || currentYear());
  res.json(db.prepare(sql + ' ORDER BY e.date DESC, e.id DESC').all(...args));
});

router.post('/evaluations', auth('admin', 'teacher'), (req, res) => {
  const v = validate(req.body, evalRules);
  mustFind('classes', v.classe_id, 'Classe'); mustFind('matieres', v.matiere_id, 'Matière');
  let teacherId = req.user.id;
  if (req.user.role === 'teacher') {
    if (!U.teacherTeaches(req.user.id, v.classe_id, v.matiere_id)) throw new HttpError(403, "Vous n'enseignez pas cette matière dans cette classe");
  } else {
    const t = Number(req.body.teacher_id);
    const a = db.prepare('SELECT teacher_id FROM assignments WHERE classe_id=? AND matiere_id=? AND teacher_id=?').get(v.classe_id, v.matiere_id, t)
      || db.prepare('SELECT teacher_id FROM assignments WHERE classe_id=? AND matiere_id=?').get(v.classe_id, v.matiere_id);
    if (!a) throw new HttpError(409, "Aucun enseignant n'est affecté à cette matière dans cette classe");
    teacherId = a.teacher_id;
  }
  const classe = db.prepare('SELECT annee_scolaire FROM classes WHERE id=?').get(v.classe_id);
  const id = db.prepare('INSERT INTO evaluations(classe_id,matiere_id,teacher_id,titre,type,trimestre,date,bareme,annee_scolaire) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(v.classe_id, v.matiere_id, teacherId, v.titre, v.type, v.trimestre, v.date, v.bareme ?? 20, classe.annee_scolaire).lastInsertRowid;
  audit(req.user.id, 'evaluation', id, 'create', null, v);
  res.status(201).json(db.prepare(evalSelect + ' AND e.id=?').get(id));
});

router.put('/evaluations/:id', auth('admin', 'teacher'), (req, res) => {
  const id = idParam(req);
  const old = mustFind('evaluations', id, 'Évaluation');
  if (!canManageEval(req.user, old)) throw new HttpError(403, "Cette évaluation ne vous appartient pas");
  const v = validate(req.body, { titre: evalRules.titre, type: evalRules.type, trimestre: evalRules.trimestre, date: evalRules.date, bareme: evalRules.bareme }, { partial: true });
  const n = { ...old, ...v };
  if (v.bareme) {
    const over = db.prepare('SELECT COUNT(*) n FROM notes WHERE evaluation_id=? AND valeur>?').get(id, v.bareme).n;
    if (over) throw new HttpError(409, `Impossible : ${over} note(s) dépassent le nouveau barème`, { fields: { bareme: 'Trop bas pour les notes existantes' } });
  }
  db.prepare('UPDATE evaluations SET titre=?,type=?,trimestre=?,date=?,bareme=? WHERE id=?').run(n.titre, n.type, n.trimestre, n.date, n.bareme, id);
  audit(req.user.id, 'evaluation', id, 'update', old, v);
  res.json(db.prepare(evalSelect + ' AND e.id=?').get(id));
});

router.delete('/evaluations/:id', auth('admin', 'teacher'), (req, res) => {
  const id = idParam(req);
  const old = mustFind('evaluations', id, 'Évaluation');
  if (!canManageEval(req.user, old)) throw new HttpError(403, "Cette évaluation ne vous appartient pas");
  const nb = db.prepare('SELECT COUNT(*) n FROM notes WHERE evaluation_id=?').get(id).n;
  if (nb && req.query.confirm !== 'true')
    throw new HttpError(409, `Cette évaluation contient ${nb} note(s). Confirmez pour la supprimer avec ses notes.`, { needConfirm: true, references: { notes: nb } });
  db.transaction(() => { db.prepare('DELETE FROM notes WHERE evaluation_id=?').run(id); U.softDelete('evaluations', id); })();
  audit(req.user.id, 'evaluation', id, 'delete', { ...old, notes_supprimees: nb }, null);
  res.json({ ok: true });
});

// ======================= NOTES =======================
router.get('/evaluations/:id/notes', auth('admin', 'teacher'), (req, res) => {
  const id = idParam(req);
  const ev = mustFind('evaluations', id, 'Évaluation');
  if (!canManageEval(req.user, ev)) throw new HttpError(403, "Cette évaluation ne vous appartient pas");
  const eleves = db.prepare(`SELECT s.id student_id, s.nom, s.prenom, n.id note_id, n.valeur, n.commentaire FROM students s
    LEFT JOIN notes n ON n.student_id=s.id AND n.evaluation_id=? WHERE s.classe_id=? AND s.deleted_at IS NULL ORDER BY s.nom,s.prenom`).all(id, ev.classe_id);
  res.json({ evaluation: db.prepare(evalSelect + ' AND e.id=?').get(id), eleves });
});

router.put('/evaluations/:id/notes', auth('admin', 'teacher'), (req, res) => {
  const id = idParam(req);
  const ev = mustFind('evaluations', id, 'Évaluation');
  if (!canManageEval(req.user, ev)) throw new HttpError(403, "Cette évaluation ne vous appartient pas");
  const list = req.body && req.body.notes;
  if (!Array.isArray(list) || !list.length) throw new HttpError(400, 'Liste de notes vide ou invalide', { fields: { notes: 'Au moins une note est requise' } });
  const classIds = new Set(U.studentsOfClass(ev.classe_id).map(s => s.id));
  const matiere = db.prepare('SELECT nom FROM matieres WHERE id=?').get(ev.matiere_id);
  const errors = {};
  const clean = list.map((it, i) => {
    const key = `notes[${i}]`;
    try {
      const sid = Number(it.student_id);
      if (!classIds.has(sid)) throw new Error("cet élève n'appartient pas à la classe");
      const empty = it.valeur === null || it.valeur === undefined || it.valeur === '';
      if (empty) return { sid, del: true };
      const v = validate({ valeur: it.valeur, commentaire: it.commentaire }, {
        valeur: { type: 'num', required: true, min: 0, max: ev.bareme, label: `Note (sur ${ev.bareme})` },
        commentaire: { type: 'text', max: 300, label: 'Commentaire' },
      });
      return { sid, valeur: v.valeur, commentaire: v.commentaire || null };
    } catch (e) { errors[key] = e.extra && e.extra.fields ? Object.values(e.extra.fields).join(' ; ') : e.message; return null; }
  });
  if (Object.keys(errors).length) throw new HttpError(400, 'Veuillez corriger les notes invalides', { fields: errors });
  const changed = [];
  db.transaction(() => {
    for (const c of clean) {
      const ex = db.prepare('SELECT * FROM notes WHERE evaluation_id=? AND student_id=?').get(id, c.sid);
      if (c.del) { if (ex) { db.prepare('DELETE FROM notes WHERE id=?').run(ex.id); audit(req.user.id, 'note', ex.id, 'delete', ex, null); } continue; }
      if (ex) {
        if (ex.valeur !== c.valeur || (ex.commentaire || null) !== c.commentaire) {
          db.prepare("UPDATE notes SET valeur=?,commentaire=?,updated_at=strftime('%Y-%m-%dT%H:%M:%S','now','localtime') WHERE id=?").run(c.valeur, c.commentaire, ex.id);
          audit(req.user.id, 'note', ex.id, 'update', ex, c); changed.push(c);
        }
      } else {
        const nid = db.prepare('INSERT INTO notes(evaluation_id,student_id,valeur,commentaire) VALUES(?,?,?,?)').run(id, c.sid, c.valeur, c.commentaire).lastInsertRowid;
        audit(req.user.id, 'note', nid, 'create', null, c); changed.push(c);
      }
    }
  })();
  for (const c of changed) {
    const s = db.prepare('SELECT * FROM students WHERE id=?').get(c.sid);
    const targets = U.parentsOf(c.sid).map(p => p.id);
    if (s.user_id) targets.push(s.user_id);
    U.notify(targets, { type: 'note', titre: `Nouvelle note en ${matiere.nom}`, corps: `${s.prenom} : ${c.valeur}/${ev.bareme} (${ev.titre})`, link: '#/enfants' });
  }
  res.json({ ok: true, enregistrees: changed.length });
});

router.delete('/notes/:id', auth('admin', 'teacher'), (req, res) => {
  const n = db.prepare('SELECT * FROM notes WHERE id=?').get(idParam(req));
  if (!n) throw new HttpError(404, 'Note introuvable');
  const ev = db.prepare('SELECT * FROM evaluations WHERE id=?').get(n.evaluation_id);
  if (!canManageEval(req.user, ev)) throw new HttpError(403, 'Cette note ne vous appartient pas');
  db.prepare('DELETE FROM notes WHERE id=?').run(n.id);
  audit(req.user.id, 'note', n.id, 'delete', n, null);
  res.json({ ok: true });
});

// ======================= CONSULTATION & BULLETIN =======================
function periodParams(req) {
  const annee = req.query.annee || currentYear();
  const t = req.query.trimestre ? Number(req.query.trimestre) : null;
  if (t !== null && ![1, 2, 3].includes(t)) throw new HttpError(400, 'Trimestre invalide (1, 2 ou 3)');
  return { annee, t };
}
router.get('/students/:id/grades', auth(), (req, res) => {
  const s = U.requireStudent(req.user, idParam(req));
  const { annee, t } = periodParams(req);
  res.json({ eleve: { id: s.id, nom: s.nom, prenom: s.prenom }, ...computeGrades(s.id, annee, t) });
});

router.get('/students/:id/bulletin.pdf', auth(), (req, res) => {
  const s = U.requireStudent(req.user, idParam(req));
  const { annee, t } = periodParams(req);
  const g = computeGrades(s.id, annee, t);
  const cl = s.classe_id ? db.prepare('SELECT niveau,section FROM classes WHERE id=?').get(s.classe_id) : null;
  const abs = db.prepare('SELECT COUNT(*) n, SUM(justifiee) j FROM absences WHERE student_id=? AND deleted_at IS NULL AND annee_scolaire=?').get(s.id, annee);
  const doc = new PDFDocument({ size: 'A4', margin: 50 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="bulletin-${s.nom}-${s.prenom}.pdf"`);
  doc.pipe(res);
  doc.fontSize(20).text("Bulletin scolaire", { align: 'center' });
  doc.fontSize(11).fillColor('#555').text(`Année scolaire ${annee} — ${t ? 'Trimestre ' + t : 'Année complète'}`, { align: 'center' });
  doc.moveDown().fillColor('#000').fontSize(13).text(`${s.prenom} ${s.nom}`);
  doc.fontSize(10).text(`Né(e) le ${s.date_naissance} — Classe : ${cl ? cl.niveau + ' ' + cl.section : 'non affecté(e)'}`);
  doc.moveDown();
  const x = [50, 270, 340, 420];
  let y = doc.y;
  doc.font('Helvetica-Bold').text('Matière', x[0], y).text('Coef.', x[1], y).text('Moyenne /20', x[2], y).text('Évaluations', x[3], y);
  doc.moveTo(50, y + 14).lineTo(545, y + 14).stroke();
  doc.font('Helvetica');
  y += 20;
  if (!g.matieres.length) doc.text('Aucune note enregistrée pour cette période.', 50, y);
  for (const m of g.matieres) {
    doc.text(m.matiere, x[0], y, { width: 210 }).text(String(m.coefficient), x[1], y).text(m.moyenne.toFixed(2), x[2], y).text(String(m.evaluations.length), x[3], y);
    y += 18;
    if (y > 740) { doc.addPage(); y = 50; }
  }
  doc.moveTo(50, y).lineTo(545, y).stroke();
  y += 8;
  doc.font('Helvetica-Bold').fontSize(12).text(`Moyenne générale : ${g.moyenne_generale === null ? '—' : g.moyenne_generale.toFixed(2) + ' / 20'}`, 50, y);
  doc.font('Helvetica').fontSize(10).text(`Absences : ${abs.n || 0} (dont justifiées : ${abs.j || 0})`, 50, y + 22);
  doc.fontSize(8).fillColor('#777').text(`Document généré le ${new Date().toLocaleDateString('fr-FR')}`, 50, 780);
  doc.end();
});

module.exports = router;
module.exports.computeGrades = computeGrades;
