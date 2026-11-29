const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const { db, platform, DATA_DIR, currentTenant } = require('./db');
const { HttpError, nowLocal } = require('./validate');

// ---------- secret JWT (persisté pour survivre aux redémarrages) ----------
function loadSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const f = path.join(DATA_DIR, '.jwt_secret');
  if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8');
  const s = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(f, s, { mode: 0o600 });
  return s;
}
const SECRET = loadSecret();
// Le jeton porte l'établissement : il ne donne jamais accès à un autre établissement.
const signToken = (user, school) => jwt.sign({ id: user.id, school }, SECRET, { expiresIn: '8h' });
const signPlatformToken = pu => jwt.sign({ pid: pu.id, sa: true }, SECRET, { expiresIn: '8h' });
const verifyToken = t => jwt.verify(t, SECRET);

// ---------- constantes métier ----------
const NIVEAUX = ['CP', 'CE1', 'CE2', 'CM1', 'CM2'];
const AGE_NIVEAU = { 6: 'CP', 7: 'CE1', 8: 'CE2', 9: 'CM1', 10: 'CM2' };
const ROLES = ['admin', 'director', 'teacher', 'parent', 'student', 'accountant'];
const STAFF = ['admin', 'director']; // direction de l'établissement
const MODES = ['especes', 'virement', 'mobile_money'];

function currentYear() {
  const d = new Date(), y = d.getFullYear();
  return d.getMonth() >= 8 ? `${y}-${y + 1}` : `${y - 1}-${y}`;
}
const classLabel = c => (c ? `${c.niveau} ${c.section}` : '—');

// ---------- audit & journaux ----------
function audit(userId, entity, entityId, action, oldV, newV) {
  db.prepare('INSERT INTO audit_log(user_id,entity,entity_id,action,old_value,new_value) VALUES(?,?,?,?,?,?)')
    .run(userId || null, entity, entityId || null, action,
      oldV == null ? null : JSON.stringify(oldV), newV == null ? null : JSON.stringify(newV));
}
function logDelivery(kind, userId, dest, sujet, statut, refType, refId) {
  return db.prepare('INSERT INTO delivery_log(kind,user_id,destinataire,sujet,statut,ref_type,ref_id) VALUES(?,?,?,?,?,?,?)')
    .run(kind, userId || null, dest || null, sujet || null, statut, refType || null, refId || null).lastInsertRowid;
}

// ---------- e-mail (SMTP si configuré, sinon simulé et journalisé) ----------
let transporter = null;
if (process.env.SMTP_HOST) {
  try {
    transporter = require('nodemailer').createTransport({
      host: process.env.SMTP_HOST, port: +(process.env.SMTP_PORT || 587),
      secure: process.env.SMTP_SECURE === 'true',
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    });
  } catch (e) { console.error('SMTP indisponible', e.message); }
}
function sendEmail(userId, to, subject, text, refType, refId) {
  const logId = logDelivery('email', userId, to, subject, transporter ? 'en cours' : 'simulé (SMTP non configuré)', refType, refId);
  if (transporter) {
    transporter.sendMail({ from: process.env.SMTP_FROM || 'no-reply@ecole.local', to, subject, text })
      .then(() => db.prepare("UPDATE delivery_log SET statut='envoyé' WHERE id=?").run(logId))
      .catch(e => db.prepare('UPDATE delivery_log SET statut=? WHERE id=?').run('échec : ' + String(e.message).slice(0, 120), logId));
  }
}

// ---------- notifications internes (+ e-mail optionnel) ----------
function notify(userIds, { type, titre, corps, link }, { email = false } = {}) {
  const ins = db.prepare('INSERT INTO notifications(user_id,type,titre,corps,link) VALUES(?,?,?,?,?)');
  for (const id of new Set(userIds.filter(Boolean))) {
    ins.run(id, type || null, titre, corps || null, link || null);
    if (email) {
      const u = db.prepare('SELECT email FROM users WHERE id=? AND deleted_at IS NULL').get(id);
      if (u) sendEmail(id, u.email, titre, corps || titre, type, null);
    }
  }
}

// ---------- authentification / autorisation ----------
// req.jwt et req.tenant sont posés par le middleware d'isolation (server.js) AVANT toute route.
function auth(...roles) {
  return (req, res, next) => {
    const p = req.jwt;
    if (!p) throw new HttpError(401, req.jwtError ? 'Session expirée, veuillez vous reconnecter' : 'Authentification requise');
    if (p.sa) { // super-administrateur de la plateforme
      if (!roles.includes('superadmin')) throw new HttpError(403, 'Accès refusé pour votre rôle');
      const pu = platform.prepare('SELECT * FROM platform_users WHERE id=? AND actif=1').get(p.pid);
      if (!pu) throw new HttpError(401, 'Compte introuvable ou désactivé');
      req.user = { ...pu, role: 'superadmin' };
      return next();
    }
    if (!req.tenant) throw new HttpError(401, 'Établissement introuvable ou désactivé');
    const u = db.prepare('SELECT * FROM users WHERE id=? AND deleted_at IS NULL').get(p.id);
    if (!u || !u.actif) throw new HttpError(401, 'Compte introuvable ou désactivé');
    req.user = u;
    if (roles.length && !roles.includes(u.role)) throw new HttpError(403, 'Accès refusé pour votre rôle');
    next();
  };
}
const publicUser = u => u && ({
  id: u.id, role: u.role, nom: u.nom, prenom: u.prenom, email: u.email,
  telephone: u.telephone, actif: !!u.actif, created_at: u.created_at,
});

// ---------- accès aux données élèves ----------
function childrenIds(parentId) {
  return db.prepare(`SELECT sp.student_id id FROM student_parents sp JOIN students s ON s.id=sp.student_id
    WHERE sp.parent_id=? AND s.deleted_at IS NULL`).all(parentId).map(r => r.id);
}
function studentIdOfUser(userId) {
  const r = db.prepare('SELECT id FROM students WHERE user_id=? AND deleted_at IS NULL').get(userId);
  return r ? r.id : null;
}
function teacherClassIds(teacherId) {
  const a = db.prepare('SELECT DISTINCT classe_id id FROM assignments WHERE teacher_id=?').all(teacherId).map(r => r.id);
  const b = db.prepare('SELECT id FROM classes WHERE teacher_id=? AND deleted_at IS NULL').all(teacherId).map(r => r.id);
  return [...new Set([...a, ...b])];
}
function canAccessStudent(user, studentId) {
  const s = db.prepare('SELECT * FROM students WHERE id=? AND deleted_at IS NULL').get(studentId);
  if (!s) return false;
  if (user.role === 'admin' || user.role === 'director' || user.role === 'accountant') return true;
  if (user.role === 'parent') return childrenIds(user.id).includes(s.id);
  if (user.role === 'student') return s.user_id === user.id;
  if (user.role === 'teacher') return s.classe_id != null && teacherClassIds(user.id).includes(s.classe_id);
  return false;
}
function requireStudent(user, studentId) {
  const id = Number(studentId);
  const s = Number.isInteger(id) && db.prepare('SELECT * FROM students WHERE id=? AND deleted_at IS NULL').get(id);
  if (!s) throw new HttpError(404, 'Élève introuvable');
  if (!canAccessStudent(user, id)) throw new HttpError(403, "Vous n'avez pas accès à cet élève");
  return s;
}
function teacherTeaches(teacherId, classeId, matiereId) {
  return !!db.prepare('SELECT 1 FROM assignments WHERE teacher_id=? AND classe_id=? AND matiere_id=?').get(teacherId, classeId, matiereId);
}
function parentsOf(studentId) {
  return db.prepare(`SELECT u.* FROM student_parents sp JOIN users u ON u.id=sp.parent_id
    WHERE sp.student_id=? AND u.deleted_at IS NULL AND u.actif=1`).all(studentId);
}
function studentsOfClass(classeId) {
  return db.prepare('SELECT * FROM students WHERE classe_id=? AND deleted_at IS NULL ORDER BY nom,prenom').all(classeId);
}
function idParam(req, name = 'id') {
  const n = Number(req.params[name]);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, 'Identifiant invalide');
  return n;
}
function mustFind(table, id, label = 'Élément', soft = true) {
  const r = db.prepare(`SELECT * FROM ${table} WHERE id=?${soft ? ' AND deleted_at IS NULL' : ''}`).get(id);
  if (!r) throw new HttpError(404, `${label} introuvable`);
  return r;
}
const softDelete = (table, id) => db.prepare(`UPDATE ${table} SET deleted_at=? WHERE id=?`).run(nowLocal(), id);

// ---------- fichiers ----------
const ALLOWED_EXT = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.doc', '.docx', '.txt', '.xls', '.xlsx', '.ppt', '.pptx', '.zip', '.csv']);
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, req.tenant.uploadDir),
    filename: (req, file, cb) => cb(null, crypto.randomUUID() + path.extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: 5 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXT.has(ext)) return cb(new HttpError(400, `Type de fichier non autorisé (${ext || 'sans extension'}). Autorisés : PDF, images, documents Office, txt, zip.`));
    cb(null, true);
  },
});
function saveFiles(ownerType, ownerId, files = []) {
  const ins = db.prepare('INSERT INTO files(owner_type,owner_id,original_name,stored_name,mime,size) VALUES(?,?,?,?,?,?)');
  return files.map(f => ins.run(ownerType, ownerId, Buffer.from(f.originalname, 'latin1').toString('utf8'), f.filename, f.mimetype, f.size).lastInsertRowid);
}
function listFiles(ownerType, ownerId) {
  return db.prepare('SELECT id,original_name name,mime,size FROM files WHERE owner_type=? AND owner_id=? ORDER BY id').all(ownerType, ownerId);
}
function removeFileRows(rows) {
  for (const f of rows) {
    try { fs.unlinkSync(path.join(currentTenant().uploadDir, f.stored_name)); } catch { /* déjà supprimé */ }
    db.prepare('DELETE FROM files WHERE id=?').run(f.id);
  }
}
function removeFilesOf(ownerType, ownerId) {
  removeFileRows(db.prepare('SELECT * FROM files WHERE owner_type=? AND owner_id=?').all(ownerType, ownerId));
}
function cleanupUploaded(files = []) {
  for (const f of files) { try { fs.unlinkSync(f.path); } catch { /* ignore */ } }
}

module.exports = {
  db, SECRET, signToken, signPlatformToken, verifyToken, NIVEAUX, AGE_NIVEAU, ROLES, STAFF, MODES, currentYear, classLabel,
  audit, logDelivery, sendEmail, notify, auth, publicUser,
  childrenIds, studentIdOfUser, teacherClassIds, canAccessStudent, requireStudent, teacherTeaches,
  parentsOf, studentsOfClass, idParam, mustFind, softDelete,
  upload, saveFiles, listFiles, removeFileRows, removeFilesOf, cleanupUploaded,
  uploadDir: () => currentTenant().uploadDir,
};
