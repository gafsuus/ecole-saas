const router = require('express').Router();
const U = require('../lib/util');
const { db, auth, NIVEAUX, ROLES, MODES, currentYear } = U;

router.get('/meta', (req, res) => {
  res.json({ niveaux: NIVEAUX, roles: ROLES, modes_paiement: MODES, annee_scolaire: currentYear(), demo: process.env.SEED_DEMO === '1' || process.env.SEED_DEMO === 'true',
    signup_ecole: ['1', 'true'].includes(String(process.env.ALLOW_SCHOOL_SIGNUP || '')) });
});
router.get('/health', (req, res) => res.json({ ok: true }));

router.get('/stats', auth('admin', 'director'), (req, res) => {
  const n = (sql, ...a) => db.prepare(sql).get(...a).n;
  const annee = currentYear();
  const paid = db.prepare('SELECT COALESCE(SUM(montant),0) s FROM payments WHERE annee_scolaire=? AND deleted_at IS NULL').get(annee).s;
  res.json({
    annee_scolaire: annee,
    eleves: n('SELECT COUNT(*) n FROM students WHERE deleted_at IS NULL'),
    enseignants: n("SELECT COUNT(*) n FROM users WHERE role='teacher' AND deleted_at IS NULL"),
    parents: n("SELECT COUNT(*) n FROM users WHERE role='parent' AND deleted_at IS NULL"),
    classes: n('SELECT COUNT(*) n FROM classes WHERE deleted_at IS NULL AND annee_scolaire=?', annee),
    preinscriptions_en_attente: n("SELECT COUNT(*) n FROM preinscriptions WHERE statut='en_attente' AND deleted_at IS NULL"),
    devoirs: n('SELECT COUNT(*) n FROM homework WHERE deleted_at IS NULL'),
    messages: n("SELECT COUNT(*) n FROM messages WHERE status='sent'"),
    encaisse: Math.round(paid * 100) / 100,
  });
});

router.get('/audit', auth('admin'), (req, res) => {
  let sql = `SELECT a.*, u.prenom||' '||u.nom AS utilisateur FROM audit_log a LEFT JOIN users u ON u.id=a.user_id WHERE 1=1`;
  const args = [];
  if (req.query.entity) { sql += ' AND a.entity=?'; args.push(req.query.entity); }
  if (req.query.entity_id) { sql += ' AND a.entity_id=?'; args.push(Number(req.query.entity_id)); }
  res.json(db.prepare(sql + ' ORDER BY a.id DESC LIMIT ?').all(...args, Math.min(Number(req.query.limit) || 100, 500)));
});
router.get('/delivery-log', auth('admin', 'director', 'accountant'), (req, res) => {
  res.json(db.prepare('SELECT * FROM delivery_log ORDER BY id DESC LIMIT ?').all(Math.min(Number(req.query.limit) || 100, 500)));
});
router.get('/access-log', auth('admin'), (req, res) => {
  res.json(db.prepare(`SELECT l.*, u.prenom||' '||u.nom AS utilisateur, m.subject AS objet FROM access_log l
    JOIN users u ON u.id=l.user_id JOIN messages m ON m.id=l.message_id ORDER BY l.id DESC LIMIT ?`).all(Math.min(Number(req.query.limit) || 100, 500)));
});

module.exports = router;
