process.env.TZ = process.env.TZ || 'Africa/Tunis';
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');

/* Architecture multi-établissement (SaaS) :
   - une base « plateforme » (platform.db) : registre des établissements + super-administrateurs ;
   - UNE BASE SQLITE ET UN DOSSIER DE FICHIERS PAR ÉTABLISSEMENT (schools/<slug>/) → isolation totale des données ;
   - `db` est un proxy qui pointe vers la base de l'établissement de la requête en cours (AsyncLocalStorage). */
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const SCHOOLS_DIR = path.join(DATA_DIR, 'schools');
fs.mkdirSync(SCHOOLS_DIR, { recursive: true });

const NOW = "(strftime('%Y-%m-%dT%H:%M:%S','now','localtime'))";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  role TEXT NOT NULL CHECK(role IN ('admin','director','teacher','parent','student','accountant')),
  nom TEXT NOT NULL, prenom TEXT NOT NULL, email TEXT NOT NULL,
  password_hash TEXT NOT NULL, telephone TEXT,
  actif INTEGER NOT NULL DEFAULT 1, consent_at TEXT,
  created_at TEXT NOT NULL DEFAULT ${NOW}, deleted_at TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS ux_users_email ON users(email) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS classes(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  niveau TEXT NOT NULL, section TEXT NOT NULL, capacite INTEGER NOT NULL,
  annee_scolaire TEXT NOT NULL, teacher_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT ${NOW}, deleted_at TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS ux_classes ON classes(niveau,section,annee_scolaire) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS matieres(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nom TEXT NOT NULL, coefficient REAL NOT NULL, niveau TEXT NOT NULL DEFAULT 'Tous',
  created_at TEXT NOT NULL DEFAULT ${NOW}, deleted_at TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS ux_matieres ON matieres(nom,niveau) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS assignments(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  teacher_id INTEGER NOT NULL REFERENCES users(id),
  matiere_id INTEGER NOT NULL REFERENCES matieres(id),
  classe_id INTEGER NOT NULL REFERENCES classes(id),
  UNIQUE(teacher_id,matiere_id,classe_id));

CREATE TABLE IF NOT EXISTS salles(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nom TEXT NOT NULL, capacite INTEGER NOT NULL, disponible INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT ${NOW}, deleted_at TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS ux_salles ON salles(nom) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS students(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  nom TEXT NOT NULL, prenom TEXT NOT NULL, date_naissance TEXT NOT NULL, sexe TEXT NOT NULL,
  adresse TEXT, antecedents_medicaux TEXT,
  classe_id INTEGER REFERENCES classes(id), annee_entree TEXT NOT NULL,
  photo_file_id INTEGER,
  created_at TEXT NOT NULL DEFAULT ${NOW}, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS student_parents(
  student_id INTEGER NOT NULL REFERENCES students(id),
  parent_id INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY(student_id,parent_id));

CREATE TABLE IF NOT EXISTS preinscriptions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  parent_id INTEGER NOT NULL REFERENCES users(id),
  nom TEXT NOT NULL, prenom TEXT NOT NULL, date_naissance TEXT NOT NULL, sexe TEXT NOT NULL,
  niveau TEXT, adresse TEXT, antecedents_medicaux TEXT,
  statut TEXT NOT NULL DEFAULT 'en_attente', motif_rejet TEXT, student_id INTEGER,
  annee_scolaire TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT ${NOW}, decided_at TEXT, deleted_at TEXT);

CREATE TABLE IF NOT EXISTS timetable(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  classe_id INTEGER NOT NULL REFERENCES classes(id),
  matiere_id INTEGER NOT NULL REFERENCES matieres(id),
  teacher_id INTEGER NOT NULL REFERENCES users(id),
  salle_id INTEGER REFERENCES salles(id),
  jour INTEGER NOT NULL, debut TEXT NOT NULL, fin TEXT NOT NULL, annee_scolaire TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT ${NOW}, deleted_at TEXT);

CREATE TABLE IF NOT EXISTS evaluations(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  classe_id INTEGER NOT NULL REFERENCES classes(id),
  matiere_id INTEGER NOT NULL REFERENCES matieres(id),
  teacher_id INTEGER NOT NULL REFERENCES users(id),
  titre TEXT NOT NULL, type TEXT NOT NULL, trimestre INTEGER NOT NULL, date TEXT NOT NULL,
  bareme REAL NOT NULL DEFAULT 20, annee_scolaire TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT ${NOW}, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS notes(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  evaluation_id INTEGER NOT NULL REFERENCES evaluations(id),
  student_id INTEGER NOT NULL REFERENCES students(id),
  valeur REAL NOT NULL, commentaire TEXT,
  updated_at TEXT NOT NULL DEFAULT ${NOW},
  UNIQUE(evaluation_id,student_id));

CREATE TABLE IF NOT EXISTS absences(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES students(id),
  date TEXT NOT NULL, periode TEXT NOT NULL, motif TEXT,
  justification TEXT, justifiee INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id), annee_scolaire TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT ${NOW}, deleted_at TEXT);

CREATE TABLE IF NOT EXISTS tarifs(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  annee_scolaire TEXT NOT NULL, libelle TEXT NOT NULL, type TEXT NOT NULL,
  montant REAL NOT NULL, niveau TEXT,
  created_at TEXT NOT NULL DEFAULT ${NOW}, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS payments(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES students(id),
  tarif_id INTEGER REFERENCES tarifs(id),
  montant REAL NOT NULL, mode TEXT NOT NULL, date_paiement TEXT NOT NULL,
  annee_scolaire TEXT NOT NULL, reference TEXT, receipt_no TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT ${NOW}, deleted_at TEXT);

CREATE TABLE IF NOT EXISTS homework(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  titre TEXT NOT NULL, description TEXT,
  matiere_id INTEGER NOT NULL REFERENCES matieres(id),
  classe_id INTEGER NOT NULL REFERENCES classes(id),
  teacher_id INTEGER NOT NULL REFERENCES users(id),
  date_remise TEXT NOT NULL, bareme REAL NOT NULL DEFAULT 20,
  correction_published INTEGER NOT NULL DEFAULT 0, annee_scolaire TEXT,
  created_at TEXT NOT NULL DEFAULT ${NOW}, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS submissions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  homework_id INTEGER NOT NULL REFERENCES homework(id),
  student_id INTEGER NOT NULL REFERENCES students(id),
  commentaire_eleve TEXT, submitted_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  en_retard INTEGER NOT NULL DEFAULT 0,
  note REAL, commentaire_prof TEXT, graded_at TEXT,
  UNIQUE(homework_id,student_id));
CREATE TABLE IF NOT EXISTS homework_seen(
  homework_id INTEGER NOT NULL, student_id INTEGER NOT NULL, parent_id INTEGER NOT NULL,
  seen_at TEXT NOT NULL DEFAULT ${NOW},
  PRIMARY KEY(homework_id,student_id,parent_id));

CREATE TABLE IF NOT EXISTS files(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_type TEXT NOT NULL, owner_id INTEGER NOT NULL,
  original_name TEXT NOT NULL, stored_name TEXT NOT NULL, mime TEXT, size INTEGER,
  created_at TEXT NOT NULL DEFAULT ${NOW});
CREATE INDEX IF NOT EXISTS ix_files_owner ON files(owner_type,owner_id);

CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id INTEGER, sender_id INTEGER NOT NULL REFERENCES users(id),
  subject TEXT NOT NULL, body TEXT NOT NULL, student_id INTEGER,
  status TEXT NOT NULL DEFAULT 'draft', sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT ${NOW}, updated_at TEXT);
CREATE TABLE IF NOT EXISTS message_recipients(
  message_id INTEGER NOT NULL REFERENCES messages(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  read_at TEXT, hidden INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(message_id,user_id));
CREATE TABLE IF NOT EXISTS announcements(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  author_id INTEGER NOT NULL REFERENCES users(id),
  titre TEXT NOT NULL, corps TEXT NOT NULL, audience TEXT NOT NULL DEFAULT 'all',
  created_at TEXT NOT NULL DEFAULT ${NOW});
CREATE TABLE IF NOT EXISTS notifications(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  type TEXT, titre TEXT NOT NULL, corps TEXT, link TEXT, read_at TEXT,
  created_at TEXT NOT NULL DEFAULT ${NOW});
CREATE INDEX IF NOT EXISTS ix_notif_user ON notifications(user_id,read_at);

CREATE TABLE IF NOT EXISTS audit_log(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER, entity TEXT NOT NULL, entity_id INTEGER, action TEXT NOT NULL,
  old_value TEXT, new_value TEXT, created_at TEXT NOT NULL DEFAULT ${NOW});
CREATE TABLE IF NOT EXISTS access_log(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL, message_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT ${NOW});
CREATE TABLE IF NOT EXISTS delivery_log(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL, user_id INTEGER, destinataire TEXT, sujet TEXT,
  statut TEXT NOT NULL, ref_type TEXT, ref_id INTEGER,
  created_at TEXT NOT NULL DEFAULT ${NOW});
`;

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const RESERVED = new Set(['plateforme', 'platform', 'api', 'admin', 'www', 'static', 'public']);

function open(file) {
  const d = new Database(file);
  d.pragma('journal_mode = WAL');
  d.pragma('foreign_keys = ON');
  return d;
}

// ---------- registre de la plateforme ----------
const platform = open(path.join(DATA_DIR, 'platform.db'));
platform.exec(`
CREATE TABLE IF NOT EXISTS schools(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE, nom TEXT NOT NULL, ville TEXT,
  actif INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT ${NOW});
CREATE TABLE IF NOT EXISTS platform_users(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE, nom TEXT NOT NULL, prenom TEXT NOT NULL,
  password_hash TEXT NOT NULL, actif INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT ${NOW});
`);

// ---------- bases des établissements ----------
const tenants = new Map(); // slug -> { slug, db, uploadDir }
function openTenant(slug) {
  if (!SLUG_RE.test(slug)) throw new Error('Identifiant d\'établissement invalide');
  let t = tenants.get(slug);
  if (t) return t;
  const dir = path.join(SCHOOLS_DIR, slug);
  const uploadDir = path.join(dir, 'uploads');
  fs.mkdirSync(uploadDir, { recursive: true });
  const d = open(path.join(dir, 'ecole.db'));
  d.exec(SCHEMA);
  t = { slug, db: d, uploadDir };
  tenants.set(slug, t);
  return t;
}
/** Résout un établissement : { status: 'ok' | 'unknown' | 'inactive', school, tenant } */
function resolveSchool(slug) {
  if (typeof slug !== 'string' || !SLUG_RE.test(slug)) return { status: 'unknown' };
  const school = platform.prepare('SELECT * FROM schools WHERE slug=?').get(slug);
  if (!school) return { status: 'unknown' };
  if (!school.actif) return { status: 'inactive', school };
  return { status: 'ok', school, tenant: openTenant(slug) };
}
function createSchool({ slug, nom, ville }) {
  if (!SLUG_RE.test(slug) || RESERVED.has(slug)) throw Object.assign(new Error('slug invalide'), { code: 'BAD_SLUG' });
  if (platform.prepare('SELECT 1 FROM schools WHERE slug=?').get(slug)) throw Object.assign(new Error('slug déjà utilisé'), { code: 'DUP_SLUG' });
  const id = platform.prepare('INSERT INTO schools(slug,nom,ville) VALUES(?,?,?)').run(slug, nom, ville || null).lastInsertRowid;
  openTenant(slug);
  return platform.prepare('SELECT * FROM schools WHERE id=?').get(id);
}
const listSchools = (onlyActive = false) =>
  platform.prepare(`SELECT * FROM schools ${onlyActive ? 'WHERE actif=1' : ''} ORDER BY nom`).all();

// ---------- contexte de requête ----------
const als = new AsyncLocalStorage();
const runInTenant = (tenant, fn) => als.run(tenant, fn);
const currentTenant = () => als.getStore();

const db = new Proxy({}, {
  get(_, prop) {
    const t = als.getStore();
    if (!t) throw new Error('Aucun établissement actif : accès base hors contexte');
    const v = t.db[prop];
    return typeof v === 'function' ? v.bind(t.db) : v;
  },
});

module.exports = {
  db, platform, DATA_DIR, SCHOOLS_DIR, SLUG_RE, RESERVED,
  openTenant, resolveSchool, createSchool, listSchools, runInTenant, currentTenant,
};
