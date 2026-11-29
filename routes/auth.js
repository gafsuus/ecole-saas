const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { validate, HttpError, nowLocal } = require('../lib/validate');
const U = require('../lib/util');
const { db, auth, audit, publicUser, idParam, ROLES } = U;
const { platform } = require('../lib/db');

const publicSchool = s => s && ({ slug: s.slug, nom: s.nom, ville: s.ville });
const withSchool = (req, u) => ({ ...publicUser(u), school: publicSchool(req.school) });
const platformUser = pu => ({ id: pu.id, role: 'superadmin', nom: pu.nom, prenom: pu.prenom, email: pu.email, actif: !!pu.actif });
function schoolGuard(req, school) {
  if (!school) throw new HttpError(400, 'Veuillez corriger les champs invalides', { fields: { school: 'Choisissez un établissement' } });
  if (req.schoolError === 'inactive') throw new HttpError(403, "Cet établissement est désactivé. Contactez l'administration de la plateforme.");
  if (!req.tenant) throw new HttpError(400, 'Veuillez corriger les champs invalides', { fields: { school: 'Établissement introuvable' } });
}

// ---- limitation des tentatives de connexion ----
const attempts = new Map();
const WINDOW = 15 * 60 * 1000, MAX_FAIL = 8;
function failures(key) {
  const now = Date.now();
  const arr = (attempts.get(key) || []).filter(t => now - t < WINDOW);
  attempts.set(key, arr);
  return arr;
}

router.post('/auth/login', (req, res) => {
  const v = validate(req.body, {
    school: { type: 'text', label: 'Établissement', max: 40 },
    email: { type: 'email', required: true, label: 'E-mail' },
    password: { type: 'text', required: true, label: 'Mot de passe', max: 200 },
  });
  const platformLogin = v.school === 'plateforme';
  if (!platformLogin) schoolGuard(req, v.school);
  const key = `${v.school || ''}:${v.email}`;
  if (failures(key).length >= MAX_FAIL) throw new HttpError(429, 'Trop de tentatives échouées. Réessayez dans 15 minutes.');
  if (platformLogin) {
    const pu = platform.prepare('SELECT * FROM platform_users WHERE email=?').get(v.email);
    if (!pu || !bcrypt.compareSync(v.password, pu.password_hash)) { failures(key).push(Date.now()); throw new HttpError(401, 'E-mail ou mot de passe incorrect'); }
    if (!pu.actif) throw new HttpError(403, 'Ce compte est désactivé.');
    attempts.delete(key);
    return res.json({ token: U.signPlatformToken(pu), user: platformUser(pu) });
  }
  const u = db.prepare('SELECT * FROM users WHERE email=? AND deleted_at IS NULL').get(v.email);
  if (!u || !bcrypt.compareSync(v.password, u.password_hash)) {
    failures(key).push(Date.now());
    throw new HttpError(401, 'E-mail ou mot de passe incorrect');
  }
  if (!u.actif) throw new HttpError(403, "Ce compte est désactivé. Contactez l'administration.");
  attempts.delete(key);
  res.json({ token: U.signToken(u, req.tenant.slug), user: withSchool(req, u) });
});

// Inscription publique : uniquement le rôle parent (avec consentement RGPD)
router.post('/auth/register', (req, res) => {
  const v = validate(req.body, {
    school: { type: 'text', label: 'Établissement', max: 40 },
    nom: { type: 'name', required: true, label: 'Nom' },
    prenom: { type: 'name', required: true, label: 'Prénom' },
    email: { type: 'email', required: true, label: 'E-mail' },
    telephone: { type: 'phone', label: 'Téléphone' },
    password: { type: 'password', required: true, label: 'Mot de passe' },
    consent: { type: 'bool', required: true, label: 'Consentement' },
  });
  schoolGuard(req, v.school);
  if (!v.consent) throw new HttpError(400, 'Veuillez corriger les champs invalides', { fields: { consent: 'Le consentement (RGPD) est obligatoire pour créer un compte' } });
  if (db.prepare('SELECT 1 FROM users WHERE email=? AND deleted_at IS NULL').get(v.email))
    throw new HttpError(409, 'Cet e-mail est déjà utilisé', { fields: { email: 'Cet e-mail est déjà utilisé' } });
  const id = db.prepare('INSERT INTO users(role,nom,prenom,email,password_hash,telephone,consent_at) VALUES(?,?,?,?,?,?,?)')
    .run('parent', v.nom, v.prenom, v.email, bcrypt.hashSync(v.password, 10), v.telephone || null, nowLocal()).lastInsertRowid;
  audit(id, 'user', id, 'register', null, { email: v.email, role: 'parent' });
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(id);
  res.status(201).json({ token: U.signToken(u, req.tenant.slug), user: withSchool(req, u) });
});

router.get('/auth/me', auth('superadmin', ...ROLES), (req, res) => {
  if (req.user.role === 'superadmin') return res.json({ user: platformUser(req.user) });
  const u = withSchool(req, req.user);
  if (u.role === 'student') u.student_id = U.studentIdOfUser(u.id);
  res.json({ user: u });
});

router.post('/auth/change-password', auth('superadmin', ...ROLES), (req, res) => {
  const v = validate(req.body, {
    ancien: { type: 'text', required: true, label: 'Ancien mot de passe', max: 200 },
    nouveau: { type: 'password', required: true, label: 'Nouveau mot de passe' },
  });
  if (!bcrypt.compareSync(v.ancien, req.user.password_hash))
    throw new HttpError(400, 'Veuillez corriger les champs invalides', { fields: { ancien: 'Ancien mot de passe incorrect' } });
  if (req.user.role === 'superadmin') platform.prepare('UPDATE platform_users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(v.nouveau, 10), req.user.id);
  else {
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(v.nouveau, 10), req.user.id);
    audit(req.user.id, 'user', req.user.id, 'change_password');
  }
  res.json({ ok: true });
});

// Portabilité RGPD : export des données de l'utilisateur connecté
router.get('/me/export', auth(), (req, res) => {
  const u = req.user;
  const data = { profil: publicUser(u), exporte_le: nowLocal() };
  if (u.role === 'parent') {
    data.enfants = U.childrenIds(u.id).map(id => db.prepare('SELECT id,nom,prenom,date_naissance,classe_id FROM students WHERE id=?').get(id));
    data.preinscriptions = db.prepare('SELECT * FROM preinscriptions WHERE parent_id=? AND deleted_at IS NULL').all(u.id);
  }
  data.messages_envoyes = db.prepare("SELECT id,subject,body,sent_at FROM messages WHERE sender_id=? AND status='sent'").all(u.id);
  data.notifications = db.prepare('SELECT titre,corps,created_at FROM notifications WHERE user_id=?').all(u.id);
  res.setHeader('Content-Disposition', 'attachment; filename="mes-donnees.json"');
  res.json(data);
});

// ================= GESTION DES COMPTES (administrateur) =================
const userRules = {
  nom: { type: 'name', required: true, label: 'Nom' },
  prenom: { type: 'name', required: true, label: 'Prénom' },
  email: { type: 'email', required: true, label: 'E-mail' },
  telephone: { type: 'phone', label: 'Téléphone' },
};

router.get('/users', auth('admin'), (req, res) => {
  const { role, q } = req.query;
  let sql = 'SELECT * FROM users WHERE deleted_at IS NULL';
  const args = [];
  if (role) { if (!ROLES.includes(role)) throw new HttpError(400, 'Rôle invalide'); sql += ' AND role=?'; args.push(role); }
  if (q) { sql += ' AND (nom LIKE ? OR prenom LIKE ? OR email LIKE ?)'; args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  sql += ' ORDER BY role, nom, prenom';
  res.json(db.prepare(sql).all(...args).map(publicUser));
});

router.post('/users', auth('admin'), (req, res) => {
  const v = validate(req.body, {
    ...userRules,
    role: { type: 'enum', values: ROLES, required: true, label: 'Rôle' },
    password: { type: 'password', required: true, label: 'Mot de passe' },
  });
  if (db.prepare('SELECT 1 FROM users WHERE email=? AND deleted_at IS NULL').get(v.email))
    throw new HttpError(409, 'Cet e-mail est déjà utilisé', { fields: { email: 'Cet e-mail est déjà utilisé' } });
  const id = db.prepare('INSERT INTO users(role,nom,prenom,email,password_hash,telephone) VALUES(?,?,?,?,?,?)')
    .run(v.role, v.nom, v.prenom, v.email, bcrypt.hashSync(v.password, 10), v.telephone || null).lastInsertRowid;
  audit(req.user.id, 'user', id, 'create', null, { role: v.role, email: v.email });
  res.status(201).json(publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(id)));
});

router.get('/users/:id', auth('admin'), (req, res) => {
  res.json(publicUser(U.mustFind('users', idParam(req), 'Utilisateur')));
});

router.put('/users/:id', auth('admin'), (req, res) => {
  const id = idParam(req);
  const old = U.mustFind('users', id, 'Utilisateur');
  const v = validate(req.body, {
    ...userRules,
    actif: { type: 'bool', label: 'Actif' },
    password: { type: 'password', label: 'Mot de passe' },
  }, { partial: true });
  if (v.email && v.email !== old.email && db.prepare('SELECT 1 FROM users WHERE email=? AND deleted_at IS NULL AND id<>?').get(v.email, id))
    throw new HttpError(409, 'Cet e-mail est déjà utilisé', { fields: { email: 'Cet e-mail est déjà utilisé' } });
  if (v.actif === false) {
    if (id === req.user.id) throw new HttpError(409, 'Vous ne pouvez pas désactiver votre propre compte');
    if (old.role === 'admin' && db.prepare("SELECT COUNT(*) n FROM users WHERE role='admin' AND actif=1 AND deleted_at IS NULL AND id<>?").get(id).n === 0)
      throw new HttpError(409, 'Impossible : ce serait le dernier administrateur actif');
  }
  const n = {
    nom: v.nom ?? old.nom, prenom: v.prenom ?? old.prenom, email: v.email ?? old.email,
    telephone: v.telephone === undefined ? old.telephone : v.telephone,
    actif: v.actif === undefined ? old.actif : (v.actif ? 1 : 0),
    password_hash: v.password ? bcrypt.hashSync(v.password, 10) : old.password_hash,
  };
  db.prepare('UPDATE users SET nom=?,prenom=?,email=?,telephone=?,actif=?,password_hash=? WHERE id=?')
    .run(n.nom, n.prenom, n.email, n.telephone, n.actif, n.password_hash, id);
  audit(req.user.id, 'user', id, 'update', publicUser(old), { ...publicUser({ ...old, ...n }), password_reset: !!v.password });
  res.json(publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(id)));
});

router.delete('/users/:id', auth('admin'), (req, res) => {
  const id = idParam(req);
  const u = U.mustFind('users', id, 'Utilisateur');
  const confirm = req.query.confirm === 'true';
  if (id === req.user.id) throw new HttpError(409, 'Vous ne pouvez pas supprimer votre propre compte');
  if (u.role === 'admin' && db.prepare("SELECT COUNT(*) n FROM users WHERE role='admin' AND actif=1 AND deleted_at IS NULL AND id<>?").get(id).n === 0)
    throw new HttpError(409, 'Impossible : ce serait le dernier administrateur actif');
  const refs = {};
  if (u.role === 'teacher') {
    refs.affectations = db.prepare('SELECT COUNT(*) n FROM assignments WHERE teacher_id=?').get(id).n;
    refs.classes_titulaire = db.prepare('SELECT COUNT(*) n FROM classes WHERE teacher_id=? AND deleted_at IS NULL').get(id).n;
    refs.creneaux = db.prepare('SELECT COUNT(*) n FROM timetable WHERE teacher_id=? AND deleted_at IS NULL').get(id).n;
  }
  if (u.role === 'parent') refs.enfants_lies = db.prepare('SELECT COUNT(*) n FROM student_parents WHERE parent_id=?').get(id).n;
  if (u.role === 'student') refs.dossier_eleve = db.prepare('SELECT COUNT(*) n FROM students WHERE user_id=? AND deleted_at IS NULL').get(id).n;
  const used = Object.entries(refs).filter(([, n]) => n > 0);
  if (used.length && !confirm)
    throw new HttpError(409, `Suppression bloquée : ce compte est référencé (${used.map(([k, n]) => `${k}: ${n}`).join(', ')}). Confirmez pour supprimer et détacher ces liens.`, { needConfirm: true, references: refs });
  db.transaction(() => {
    if (u.role === 'teacher') {
      db.prepare('DELETE FROM assignments WHERE teacher_id=?').run(id);
      db.prepare('UPDATE classes SET teacher_id=NULL WHERE teacher_id=?').run(id);
      db.prepare('UPDATE timetable SET deleted_at=? WHERE teacher_id=? AND deleted_at IS NULL').run(nowLocal(), id);
    }
    if (u.role === 'parent') db.prepare('DELETE FROM student_parents WHERE parent_id=?').run(id);
    if (u.role === 'student') db.prepare('UPDATE students SET user_id=NULL WHERE user_id=?').run(id);
    U.softDelete('users', id);
  })();
  audit(req.user.id, 'user', id, 'delete', publicUser(u), null);
  res.json({ ok: true });
});

module.exports = router;
