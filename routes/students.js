const router = require('express').Router();
const bcrypt = require('bcryptjs');
const path = require('path');
const { validate, HttpError, todayStr, nowLocal } = require('../lib/validate');
const U = require('../lib/util');
const { db, auth, audit, idParam, mustFind, NIVEAUX, AGE_NIVEAU, currentYear } = U;

// ---------- helpers ----------
function schoolStartYear() { return Number(currentYear().slice(0, 4)); }
function nivFromBirth(date) { return AGE_NIVEAU[schoolStartYear() - Number(date.slice(0, 4))] || null; }
function minBirth() { return `${schoolStartYear() - 15}-01-01`; }
function maxBirth() { return `${schoolStartYear() - 3}-12-31`; }

function classWithRoom(niveau, section) {
  let sql = `SELECT c.*, (SELECT COUNT(*) FROM students s WHERE s.classe_id=c.id AND s.deleted_at IS NULL) AS effectif
    FROM classes c WHERE c.deleted_at IS NULL AND c.annee_scolaire=? AND c.niveau=?`;
  const args = [currentYear(), niveau];
  if (section) { sql += ' AND c.section=?'; args.push(section); }
  return db.prepare(sql + ' ORDER BY c.section').all(...args).find(c => c.effectif < c.capacite) || null;
}
function checkRoom(classeId, exceptStudentId = 0) {
  const c = mustFind('classes', classeId, 'Classe');
  const n = db.prepare('SELECT COUNT(*) n FROM students WHERE classe_id=? AND deleted_at IS NULL AND id<>?').get(classeId, exceptStudentId).n;
  if (n >= c.capacite) throw new HttpError(409, `La classe ${c.niveau} ${c.section} est complète (${c.capacite}/${c.capacite})`, { fields: { classe_id: 'Classe complète' } });
  return c;
}
function checkParents(ids) {
  for (const pid of ids) {
    if (!db.prepare("SELECT 1 FROM users WHERE id=? AND role='parent' AND deleted_at IS NULL").get(pid))
      throw new HttpError(400, 'Veuillez corriger les champs invalides', { fields: { parent_ids: `Parent #${pid} inexistant (le compte doit avoir le rôle parent)` } });
  }
}
function setParents(studentId, ids) {
  db.prepare('DELETE FROM student_parents WHERE student_id=?').run(studentId);
  const ins = db.prepare('INSERT INTO student_parents(student_id,parent_id) VALUES(?,?)');
  ids.forEach(p => ins.run(studentId, p));
}
function shape(s) {
  const c = s.classe_id ? db.prepare('SELECT niveau,section FROM classes WHERE id=?').get(s.classe_id) : null;
  const parents = db.prepare(`SELECT u.id,u.nom,u.prenom,u.email FROM student_parents sp JOIN users u ON u.id=sp.parent_id
    WHERE sp.student_id=? AND u.deleted_at IS NULL`).all(s.id);
  const acc = s.user_id ? db.prepare('SELECT id,email FROM users WHERE id=? AND deleted_at IS NULL').get(s.user_id) : null;
  return {
    id: s.id, nom: s.nom, prenom: s.prenom, date_naissance: s.date_naissance, sexe: s.sexe,
    adresse: s.adresse, antecedents_medicaux: s.antecedents_medicaux, classe_id: s.classe_id,
    classe: c ? `${c.niveau} ${c.section}` : null, annee_entree: s.annee_entree, parents,
    compte_eleve: acc ? { id: acc.id, email: acc.email } : null, photo_file_id: s.photo_file_id || null,
  };
}
const studentRules = {
  nom: { type: 'name', required: true, label: 'Nom' },
  prenom: { type: 'name', required: true, label: 'Prénom' },
  date_naissance: { type: 'date', required: true, label: 'Date de naissance', notFuture: true, min: undefined },
  sexe: { type: 'enum', values: ['M', 'F'], required: true, label: 'Sexe' },
  adresse: { type: 'text', label: 'Adresse', max: 200 },
  antecedents_medicaux: { type: 'text', label: 'Antécédents médicaux', max: 1000 },
  classe_id: { type: 'int', min: 1, label: 'Classe' },
  annee_entree: { type: 'year', label: "Année d'entrée" },
  parent_ids: { type: 'ids', label: 'Parents' },
  student_email: { type: 'email', label: 'E-mail du compte élève' },
  student_password: { type: 'password', label: 'Mot de passe du compte élève' },
};
function birthCheck(d) {
  if (d < minBirth() || d > maxBirth())
    throw new HttpError(400, 'Veuillez corriger les champs invalides', { fields: { date_naissance: "L'âge doit être compris entre 4 et 15 ans pour une école primaire" } });
}

// ---------- CSV ----------
function parseCsv(text) {
  text = text.replace(/^﻿/, '');
  const first = text.split(/\r?\n/)[0] || '';
  const delim = (first.match(/;/g) || []).length >= (first.match(/,/g) || []).length ? ';' : ',';
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim() !== ''));
}
const csvCell = v => { const s = v == null ? '' : String(v); return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

// ======================= ÉLÈVES =======================
router.get('/students', auth(), (req, res) => {
  const u = req.user;
  let rows = db.prepare('SELECT * FROM students WHERE deleted_at IS NULL ORDER BY nom,prenom').all();
  if (u.role === 'parent') { const ids = U.childrenIds(u.id); rows = rows.filter(r => ids.includes(r.id)); }
  else if (u.role === 'student') rows = rows.filter(r => r.user_id === u.id);
  else if (u.role === 'teacher') { const c = U.teacherClassIds(u.id); rows = rows.filter(r => c.includes(r.classe_id)); }
  if (req.query.classe_id) rows = rows.filter(r => r.classe_id === Number(req.query.classe_id));
  if (req.query.q) { const q = String(req.query.q).toLowerCase(); rows = rows.filter(r => (r.nom + ' ' + r.prenom).toLowerCase().includes(q)); }
  res.json(rows.map(shape));
});

router.get('/students/export.csv', auth('admin'), (req, res) => {
  const rows = db.prepare('SELECT * FROM students WHERE deleted_at IS NULL ORDER BY nom,prenom').all().map(shape);
  const lines = [['nom', 'prenom', 'date_naissance', 'sexe', 'classe', 'annee_entree', 'parent_emails'].join(';')];
  rows.forEach(s => lines.push([s.nom, s.prenom, s.date_naissance, s.sexe, s.classe || '', s.annee_entree, s.parents.map(p => p.email).join(',')].map(csvCell).join(';')));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="eleves.csv"');
  res.send('﻿' + lines.join('\r\n'));
});

router.post('/students/import', auth('admin'), (req, res) => {
  const csv = req.body && req.body.csv;
  if (typeof csv !== 'string' || !csv.trim()) throw new HttpError(400, 'Fichier CSV vide ou invalide', { fields: { csv: 'Contenu CSV obligatoire' } });
  const rows = parseCsv(csv);
  if (rows.length < 2) throw new HttpError(400, 'Le CSV doit contenir un en-tête et au moins une ligne');
  if (rows.length > 1001) throw new HttpError(400, 'Maximum 1000 lignes par import');
  const head = rows[0].map(h => h.trim().toLowerCase());
  for (const need of ['nom', 'prenom', 'date_naissance', 'sexe'])
    if (!head.includes(need)) throw new HttpError(400, `Colonne obligatoire manquante : ${need}`);
  const col = (r, n) => { const i = head.indexOf(n); return i < 0 ? undefined : (r[i] || '').trim(); };
  const errors = []; let imported = 0;
  const dry = req.query.dry === 'true';
  db.transaction(() => {
    rows.slice(1).forEach((r, idx) => {
      const ligne = idx + 2;
      try {
        const v = validate({
          nom: col(r, 'nom'), prenom: col(r, 'prenom'), date_naissance: col(r, 'date_naissance'),
          sexe: (col(r, 'sexe') || '').toUpperCase(),
        }, { nom: studentRules.nom, prenom: studentRules.prenom, date_naissance: studentRules.date_naissance, sexe: studentRules.sexe });
        birthCheck(v.date_naissance);
        const emails = (col(r, 'parent_emails') || col(r, 'parent_email') || '').split(/[,\s]+/).filter(Boolean);
        const pids = emails.map(e => {
          const p = db.prepare("SELECT id FROM users WHERE email=? AND role='parent' AND deleted_at IS NULL").get(e.toLowerCase());
          if (!p) throw new Error(`parent introuvable : ${e}`);
          return p.id;
        });
        let cl = null;
        const clTxt = col(r, 'classe') || '';
        const m = clTxt.match(/^(CP|CE1|CE2|CM1|CM2)\s*(.*)$/i);
        const niv = m ? m[1].toUpperCase() : (col(r, 'niveau') || '').toUpperCase() || nivFromBirth(v.date_naissance);
        if (niv && NIVEAUX.includes(niv)) cl = classWithRoom(niv, m && m[2] ? m[2].trim() : null);
        if (!dry) {
          const id = db.prepare('INSERT INTO students(nom,prenom,date_naissance,sexe,classe_id,annee_entree) VALUES(?,?,?,?,?,?)')
            .run(v.nom, v.prenom, v.date_naissance, v.sexe, cl ? cl.id : null, col(r, 'annee_entree') || currentYear()).lastInsertRowid;
          setParents(id, pids);
        }
        imported++;
      } catch (e) {
        const msg = e.extra && e.extra.fields ? Object.values(e.extra.fields).join(' ; ') : e.message;
        errors.push({ ligne, erreur: msg });
      }
    });
  })();
  if (!dry) audit(req.user.id, 'eleve', null, 'import', null, { imported, erreurs: errors.length });
  res.json({ imported, errors, dry });
});

router.post('/students', auth('admin'), (req, res) => {
  const v = validate(req.body, studentRules);
  birthCheck(v.date_naissance);
  const parents = v.parent_ids || [];
  checkParents(parents);
  if ((v.student_email && !v.student_password) || (!v.student_email && v.student_password))
    throw new HttpError(400, 'Veuillez corriger les champs invalides', { fields: { student_email: 'E-mail et mot de passe du compte élève vont ensemble' } });
  if (v.student_email && db.prepare('SELECT 1 FROM users WHERE email=? AND deleted_at IS NULL').get(v.student_email))
    throw new HttpError(409, 'Cet e-mail est déjà utilisé', { fields: { student_email: 'Cet e-mail est déjà utilisé' } });
  let warning = null, classeId = v.classe_id || null;
  if (classeId) checkRoom(classeId);
  else {
    const niv = nivFromBirth(v.date_naissance);
    const c = niv && classWithRoom(niv);
    if (c) classeId = c.id; else warning = "Aucune classe disponible n'a pu être attribuée automatiquement";
  }
  const id = db.transaction(() => {
    let uid = null;
    if (v.student_email) uid = db.prepare('INSERT INTO users(role,nom,prenom,email,password_hash) VALUES(?,?,?,?,?)')
      .run('student', v.nom, v.prenom, v.student_email, bcrypt.hashSync(v.student_password, 10)).lastInsertRowid;
    const sid = db.prepare(`INSERT INTO students(user_id,nom,prenom,date_naissance,sexe,adresse,antecedents_medicaux,classe_id,annee_entree)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(uid, v.nom, v.prenom, v.date_naissance, v.sexe, v.adresse || null, v.antecedents_medicaux || null, classeId, v.annee_entree || currentYear()).lastInsertRowid;
    setParents(sid, parents);
    return sid;
  })();
  audit(req.user.id, 'eleve', id, 'create', null, { ...v, student_password: undefined });
  U.notify(parents, { type: 'student', titre: 'Dossier élève créé', corps: `${v.prenom} ${v.nom} a été inscrit(e).` });
  res.status(201).json({ ...shape(db.prepare('SELECT * FROM students WHERE id=?').get(id)), warning });
});

router.get('/students/:id', auth(), (req, res) => {
  res.json(shape(U.requireStudent(req.user, idParam(req))));
});

router.put('/students/:id', auth('admin'), (req, res) => {
  const id = idParam(req);
  const old = mustFind('students', id, 'Élève');
  const v = validate(req.body, studentRules, { partial: true });
  if (v.date_naissance) birthCheck(v.date_naissance);
  if (v.parent_ids) checkParents(v.parent_ids);
  if (v.classe_id && v.classe_id !== old.classe_id) checkRoom(v.classe_id, id);
  db.transaction(() => {
    const n = { ...old, ...v };
    db.prepare(`UPDATE students SET nom=?,prenom=?,date_naissance=?,sexe=?,adresse=?,antecedents_medicaux=?,classe_id=?,annee_entree=? WHERE id=?`)
      .run(n.nom, n.prenom, n.date_naissance, n.sexe, n.adresse || null, n.antecedents_medicaux || null,
        'classe_id' in v ? (v.classe_id || null) : old.classe_id, n.annee_entree, id);
    if (v.parent_ids) setParents(id, v.parent_ids);
    if (v.student_email || v.student_password) {
      if (old.user_id) {
        const acc = db.prepare('SELECT * FROM users WHERE id=?').get(old.user_id);
        if (v.student_email && v.student_email !== acc.email && db.prepare('SELECT 1 FROM users WHERE email=? AND deleted_at IS NULL AND id<>?').get(v.student_email, acc.id))
          throw new HttpError(409, 'Cet e-mail est déjà utilisé', { fields: { student_email: 'Cet e-mail est déjà utilisé' } });
        db.prepare('UPDATE users SET email=?,password_hash=?,nom=?,prenom=? WHERE id=?')
          .run(v.student_email || acc.email, v.student_password ? bcrypt.hashSync(v.student_password, 10) : acc.password_hash, n.nom, n.prenom, acc.id);
      } else {
        if (!v.student_email || !v.student_password) throw new HttpError(400, 'Veuillez corriger les champs invalides', { fields: { student_email: 'E-mail et mot de passe requis pour créer le compte élève' } });
        if (db.prepare('SELECT 1 FROM users WHERE email=? AND deleted_at IS NULL').get(v.student_email))
          throw new HttpError(409, 'Cet e-mail est déjà utilisé', { fields: { student_email: 'Cet e-mail est déjà utilisé' } });
        const uid = db.prepare('INSERT INTO users(role,nom,prenom,email,password_hash) VALUES(?,?,?,?,?)')
          .run('student', n.nom, n.prenom, v.student_email, bcrypt.hashSync(v.student_password, 10)).lastInsertRowid;
        db.prepare('UPDATE students SET user_id=? WHERE id=?').run(uid, id);
      }
    }
  })();
  audit(req.user.id, 'eleve', id, 'update', old, { ...v, student_password: undefined });
  res.json(shape(db.prepare('SELECT * FROM students WHERE id=?').get(id)));
});

router.delete('/students/:id', auth('admin'), (req, res) => {
  const id = idParam(req);
  const s = mustFind('students', id, 'Élève');
  const refs = {
    notes: db.prepare('SELECT COUNT(*) n FROM notes WHERE student_id=?').get(id).n,
    paiements: db.prepare('SELECT COUNT(*) n FROM payments WHERE student_id=? AND deleted_at IS NULL').get(id).n,
    depots: db.prepare('SELECT COUNT(*) n FROM submissions WHERE student_id=?').get(id).n,
  };
  const used = Object.entries(refs).filter(([, n]) => n > 0);
  if (used.length && req.query.confirm !== 'true')
    throw new HttpError(409, `Cet élève a un historique (${used.map(([k, n]) => `${k}: ${n}`).join(', ')}). Confirmez pour le supprimer (suppression logique, historique conservé).`, { needConfirm: true, references: refs });
  db.transaction(() => {
    U.softDelete('students', id);
    if (s.user_id) { U.softDelete('users', s.user_id); }
  })();
  audit(req.user.id, 'eleve', id, 'delete', shape(s), null);
  res.json({ ok: true });
});

router.post('/students/:id/photo', auth('admin'), U.upload.single('photo'), (req, res) => {
  const id = idParam(req);
  const s = mustFind('students', id, 'Élève');
  if (!req.file) throw new HttpError(400, 'Photo obligatoire', { fields: { photo: 'Photo obligatoire' } });
  const ext = path.extname(req.file.originalname).toLowerCase();
  if (!['.png', '.jpg', '.jpeg'].includes(ext)) { U.cleanupUploaded([req.file]); throw new HttpError(400, 'La photo doit être au format PNG ou JPG', { fields: { photo: 'PNG ou JPG uniquement' } }); }
  if (s.photo_file_id) U.removeFileRows(db.prepare('SELECT * FROM files WHERE id=?').all(s.photo_file_id));
  const [fid] = U.saveFiles('student_photo', id, [req.file]);
  db.prepare('UPDATE students SET photo_file_id=? WHERE id=?').run(fid, id);
  audit(req.user.id, 'eleve', id, 'photo', null, null);
  res.json({ photo_file_id: fid });
});

// ======================= PRÉ-INSCRIPTIONS =======================
const preRules = {
  nom: { type: 'name', required: true, label: 'Nom' },
  prenom: { type: 'name', required: true, label: 'Prénom' },
  date_naissance: studentRules.date_naissance,
  sexe: studentRules.sexe,
  niveau: { type: 'enum', values: NIVEAUX, label: 'Niveau souhaité' },
  adresse: studentRules.adresse,
  antecedents_medicaux: studentRules.antecedents_medicaux,
};
router.get('/preinscriptions', auth('admin', 'director', 'parent'), (req, res) => {
  let sql = `SELECT p.*, u.prenom||' '||u.nom AS parent, u.email AS parent_email FROM preinscriptions p JOIN users u ON u.id=p.parent_id WHERE p.deleted_at IS NULL`;
  const args = [];
  if (req.user.role === 'parent') { sql += ' AND p.parent_id=?'; args.push(req.user.id); }
  if (req.query.statut) { sql += ' AND p.statut=?'; args.push(req.query.statut); }
  res.json(db.prepare(sql + ' ORDER BY p.id DESC').all(...args));
});
router.post('/preinscriptions', auth('parent'), (req, res) => {
  const v = validate(req.body, preRules);
  birthCheck(v.date_naissance);
  const id = db.prepare(`INSERT INTO preinscriptions(parent_id,nom,prenom,date_naissance,sexe,niveau,adresse,antecedents_medicaux,annee_scolaire)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(req.user.id, v.nom, v.prenom, v.date_naissance, v.sexe, v.niveau || null, v.adresse || null, v.antecedents_medicaux || null, currentYear()).lastInsertRowid;
  audit(req.user.id, 'preinscription', id, 'create', null, v);
  const admins = db.prepare("SELECT id FROM users WHERE role='admin' AND actif=1 AND deleted_at IS NULL").all().map(a => a.id);
  U.notify(admins, { type: 'preinscription', titre: 'Nouvelle pré-inscription', corps: `${v.prenom} ${v.nom} (parent : ${req.user.prenom} ${req.user.nom})`, link: '#/preinscriptions' });
  res.status(201).json(db.prepare('SELECT * FROM preinscriptions WHERE id=?').get(id));
});
function ownPending(req) {
  const p = mustFind('preinscriptions', idParam(req), 'Pré-inscription');
  if (p.parent_id !== req.user.id) throw new HttpError(403, 'Cette demande ne vous appartient pas');
  if (p.statut !== 'en_attente') throw new HttpError(409, 'Cette demande a déjà été traitée et ne peut plus être modifiée');
  return p;
}
router.put('/preinscriptions/:id', auth('parent'), (req, res) => {
  const old = ownPending(req);
  const v = validate(req.body, preRules, { partial: true });
  if (v.date_naissance) birthCheck(v.date_naissance);
  const n = { ...old, ...v };
  db.prepare('UPDATE preinscriptions SET nom=?,prenom=?,date_naissance=?,sexe=?,niveau=?,adresse=?,antecedents_medicaux=? WHERE id=?')
    .run(n.nom, n.prenom, n.date_naissance, n.sexe, n.niveau || null, n.adresse || null, n.antecedents_medicaux || null, old.id);
  audit(req.user.id, 'preinscription', old.id, 'update', old, v);
  res.json(db.prepare('SELECT * FROM preinscriptions WHERE id=?').get(old.id));
});
router.delete('/preinscriptions/:id', auth('parent'), (req, res) => {
  const old = ownPending(req);
  U.softDelete('preinscriptions', old.id);
  audit(req.user.id, 'preinscription', old.id, 'delete', old, null);
  res.json({ ok: true });
});
router.post('/preinscriptions/:id/accept', auth('admin'), (req, res) => {
  const p = mustFind('preinscriptions', idParam(req), 'Pré-inscription');
  if (p.statut !== 'en_attente') throw new HttpError(409, 'Cette demande a déjà été traitée');
  const v = validate(req.body, { classe_id: { type: 'int', min: 1, label: 'Classe' } });
  let classeId = v.classe_id || null;
  if (classeId) checkRoom(classeId);
  else {
    const niv = p.niveau || nivFromBirth(p.date_naissance);
    const c = niv && classWithRoom(niv);
    if (c) classeId = c.id;
  }
  const sid = db.transaction(() => {
    const id = db.prepare(`INSERT INTO students(nom,prenom,date_naissance,sexe,adresse,antecedents_medicaux,classe_id,annee_entree)
      VALUES(?,?,?,?,?,?,?,?)`).run(p.nom, p.prenom, p.date_naissance, p.sexe, p.adresse, p.antecedents_medicaux, classeId, currentYear()).lastInsertRowid;
    setParents(id, [p.parent_id]);
    db.prepare("UPDATE preinscriptions SET statut='acceptee',student_id=?,decided_at=? WHERE id=?").run(id, nowLocal(), p.id);
    return id;
  })();
  audit(req.user.id, 'preinscription', p.id, 'accept', null, { student_id: sid, classe_id: classeId });
  const cl = classeId ? db.prepare('SELECT niveau,section FROM classes WHERE id=?').get(classeId) : null;
  U.notify([p.parent_id], { type: 'preinscription', titre: 'Inscription acceptée',
    corps: `${p.prenom} ${p.nom} est inscrit(e)${cl ? ' en ' + cl.niveau + ' ' + cl.section : ' (classe à définir)'}.` }, { email: true });
  res.json({ ok: true, student_id: sid, classe_id: classeId });
});
router.post('/preinscriptions/:id/reject', auth('admin'), (req, res) => {
  const p = mustFind('preinscriptions', idParam(req), 'Pré-inscription');
  if (p.statut !== 'en_attente') throw new HttpError(409, 'Cette demande a déjà été traitée');
  const v = validate(req.body, { motif: { type: 'text', required: true, label: 'Motif du refus', min: 3, max: 300 } });
  db.prepare("UPDATE preinscriptions SET statut='refusee',motif_rejet=?,decided_at=? WHERE id=?").run(v.motif, nowLocal(), p.id);
  audit(req.user.id, 'preinscription', p.id, 'reject', null, v);
  U.notify([p.parent_id], { type: 'preinscription', titre: 'Inscription refusée', corps: `${p.prenom} ${p.nom} : ${v.motif}` }, { email: true });
  res.json({ ok: true });
});

// ======================= ABSENCES =======================
router.get('/absences', auth(), (req, res) => {
  const sid = Number(req.query.student_id);
  if (!sid) throw new HttpError(400, 'student_id obligatoire');
  U.requireStudent(req.user, sid);
  res.json(db.prepare('SELECT * FROM absences WHERE student_id=? AND deleted_at IS NULL ORDER BY date DESC').all(sid).map(a => ({ ...a, justifiee: !!a.justifiee })));
});
const absRules = {
  student_id: { type: 'int', required: true, min: 1, label: 'Élève' },
  date: { type: 'date', required: true, label: 'Date', notFuture: true },
  periode: { type: 'enum', values: ['matin', 'apres-midi', 'journee'], required: true, label: 'Période' },
  motif: { type: 'text', label: 'Motif', max: 300 },
};
router.post('/absences', auth('admin', 'teacher'), (req, res) => {
  const v = validate(req.body, absRules);
  const s = U.requireStudent(req.user, v.student_id);
  if (db.prepare('SELECT 1 FROM absences WHERE student_id=? AND date=? AND periode=? AND deleted_at IS NULL').get(v.student_id, v.date, v.periode))
    throw new HttpError(409, 'Cette absence est déjà enregistrée');
  const id = db.prepare('INSERT INTO absences(student_id,date,periode,motif,created_by,annee_scolaire) VALUES(?,?,?,?,?,?)')
    .run(v.student_id, v.date, v.periode, v.motif || null, req.user.id, currentYear()).lastInsertRowid;
  audit(req.user.id, 'absence', id, 'create', null, v);
  U.notify(U.parentsOf(s.id).map(p => p.id), { type: 'absence', titre: `Absence de ${s.prenom}`, corps: `${v.date} (${v.periode})`, link: '#/enfants' }, { email: true });
  res.status(201).json(db.prepare('SELECT * FROM absences WHERE id=?').get(id));
});
router.put('/absences/:id', auth('admin', 'teacher'), (req, res) => {
  const old = mustFind('absences', idParam(req), 'Absence');
  U.requireStudent(req.user, old.student_id);
  const v = validate(req.body, { date: absRules.date, periode: absRules.periode, motif: absRules.motif }, { partial: true });
  const n = { ...old, ...v };
  db.prepare('UPDATE absences SET date=?,periode=?,motif=? WHERE id=?').run(n.date, n.periode, n.motif || null, old.id);
  audit(req.user.id, 'absence', old.id, 'update', old, v);
  res.json(db.prepare('SELECT * FROM absences WHERE id=?').get(old.id));
});
router.delete('/absences/:id', auth('admin', 'teacher'), (req, res) => {
  const old = mustFind('absences', idParam(req), 'Absence');
  U.requireStudent(req.user, old.student_id);
  U.softDelete('absences', old.id);
  audit(req.user.id, 'absence', old.id, 'delete', old, null);
  res.json({ ok: true });
});
router.post('/absences/:id/justify', auth('parent'), (req, res) => {
  const a = mustFind('absences', idParam(req), 'Absence');
  U.requireStudent(req.user, a.student_id);
  const v = validate(req.body, { texte: { type: 'text', required: true, label: 'Justification', min: 5, max: 500 } });
  db.prepare('UPDATE absences SET justification=?,justifiee=1 WHERE id=?').run(v.texte, a.id);
  audit(req.user.id, 'absence', a.id, 'justify', null, v);
  const s = db.prepare('SELECT * FROM students WHERE id=?').get(a.student_id);
  const admins = db.prepare("SELECT id FROM users WHERE role='admin' AND actif=1 AND deleted_at IS NULL").all().map(x => x.id);
  U.notify(admins, { type: 'absence', titre: `Absence justifiée : ${s.prenom} ${s.nom}`, corps: v.texte });
  res.json({ ok: true });
});

module.exports = router;
