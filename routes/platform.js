const router = require('express').Router();
const { validate, HttpError } = require('../lib/validate');
const U = require('../lib/util');
const { platform, db, listSchools, resolveSchool, openTenant, runInTenant } = require('../lib/db');
const { provisionSchool, slugify } = require('../lib/schools');

const publicSchool = s => ({ slug: s.slug, nom: s.nom, ville: s.ville });
const signupEnabled = () => ['1', 'true'].includes(String(process.env.ALLOW_SCHOOL_SIGNUP || '')) ;
const MAX_SCHOOLS = Number(process.env.MAX_SCHOOLS || 30);

function schoolStats(slug) {
  return runInTenant(openTenant(slug), () => {
    const n = (sql, ...a) => db.prepare(sql).get(...a).n;
    return {
      eleves: n('SELECT COUNT(*) n FROM students WHERE deleted_at IS NULL'),
      enseignants: n("SELECT COUNT(*) n FROM users WHERE role='teacher' AND deleted_at IS NULL"),
      parents: n("SELECT COUNT(*) n FROM users WHERE role='parent' AND deleted_at IS NULL"),
      utilisateurs: n('SELECT COUNT(*) n FROM users WHERE deleted_at IS NULL'),
      classes: n('SELECT COUNT(*) n FROM classes WHERE deleted_at IS NULL AND annee_scolaire=?', U.currentYear()),
    };
  });
}

const schoolRules = {
  nom: { type: 'text', required: true, label: "Nom de l'établissement", min: 3, max: 80, pattern: /^[\p{L}0-9][\p{L}\p{M}0-9'’ .,&()-]*$/u, patternMsg: "Nom d'établissement invalide" },
  ville: { type: 'text', label: 'Ville', max: 60, pattern: /^[\p{L}][\p{L}\p{M}'’ .-]*$/u, patternMsg: 'Ville invalide (lettres uniquement)' },
  slug: { type: 'text', label: 'Identifiant', min: 3, max: 40, pattern: /^[a-z0-9][a-z0-9-]*[a-z0-9]$/, patternMsg: 'Identifiant : minuscules, chiffres et tirets (3 à 40 caractères)' },
};
const adminRules = {
  admin_nom: { type: 'name', required: true, label: "Nom de l'administrateur" },
  admin_prenom: { type: 'name', required: true, label: "Prénom de l'administrateur" },
  admin_email: { type: 'email', required: true, label: "E-mail de l'administrateur" },
  admin_password: { type: 'password', required: true, label: "Mot de passe de l'administrateur" },
};

function createFrom(v) {
  const slug = v.slug || slugify(v.nom);
  const fail = (msg) => { throw new HttpError(400, 'Veuillez corriger les champs invalides', { fields: { slug: msg } }); };
  if (!/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(slug)) fail("Identifiant invalide : indiquez-en un (3 à 40 caractères : minuscules, chiffres, tirets)");
  if (listSchools().length >= MAX_SCHOOLS) throw new HttpError(409, `Limite de ${MAX_SCHOOLS} établissements atteinte`);
  try {
    return provisionSchool({ slug, nom: v.nom, ville: v.ville, admin: { nom: v.admin_nom, prenom: v.admin_prenom, email: v.admin_email, password: v.admin_password } });
  } catch (e) {
    if (e.code === 'DUP_SLUG') throw new HttpError(409, 'Cet identifiant est déjà utilisé', { fields: { slug: 'Cet identifiant est déjà utilisé' } });
    if (e.code === 'BAD_SLUG') fail('Identifiant réservé ou invalide');
    throw e;
  }
}

// ---------- public : liste des établissements pour l'écran de connexion ----------
router.get('/schools', (req, res) => res.json(listSchools(true).map(publicSchool)));

// ---------- public (optionnel) : un établissement s'inscrit lui-même ----------
const signups = new Map();
router.post('/schools/register', (req, res) => {
  if (!signupEnabled()) throw new HttpError(403, "La création d'établissement en libre-service est désactivée");
  const hits = (signups.get(req.ip) || []).filter(t => Date.now() - t < 3600e3);
  if (hits.length >= 3) throw new HttpError(429, 'Trop de créations depuis cette adresse. Réessayez plus tard.');
  const v = validate(req.body, { ...schoolRules, ...adminRules, consent: { type: 'bool', required: true, label: 'Consentement' } });
  if (!v.consent) throw new HttpError(400, 'Veuillez corriger les champs invalides', { fields: { consent: 'Le consentement est obligatoire' } });
  const school = createFrom(v);
  signups.set(req.ip, [...hits, Date.now()]);
  res.status(201).json({ school: publicSchool(school) });
});

// ---------- super-administrateur de la plateforme ----------
router.get('/platform/schools', U.auth('superadmin'), (req, res) => {
  res.json(listSchools().map(s => ({ ...s, actif: !!s.actif, stats: schoolStats(s.slug) })));
});

router.get('/platform/stats', U.auth('superadmin'), (req, res) => {
  const all = listSchools();
  const tot = all.reduce((a, s) => { const x = schoolStats(s.slug); for (const k in x) a[k] = (a[k] || 0) + x[k]; return a; }, {});
  res.json({ etablissements: all.length, actifs: all.filter(s => s.actif).length, ...tot });
});

router.post('/platform/schools', U.auth('superadmin'), (req, res) => {
  const v = validate(req.body, { ...schoolRules, ...adminRules });
  const school = createFrom(v);
  res.status(201).json({ ...school, actif: !!school.actif, stats: schoolStats(school.slug) });
});

router.put('/platform/schools/:id', U.auth('superadmin'), (req, res) => {
  const id = U.idParam(req);
  const old = platform.prepare('SELECT * FROM schools WHERE id=?').get(id);
  if (!old) throw new HttpError(404, 'Établissement introuvable');
  const v = validate(req.body, { nom: schoolRules.nom, ville: schoolRules.ville, actif: { type: 'bool', label: 'Actif' } }, { partial: true });
  const n = { ...old, ...v };
  platform.prepare('UPDATE schools SET nom=?,ville=?,actif=? WHERE id=?').run(n.nom, n.ville || null, v.actif === undefined ? old.actif : (v.actif ? 1 : 0), id);
  const s = platform.prepare('SELECT * FROM schools WHERE id=?').get(id);
  res.json({ ...s, actif: !!s.actif, stats: schoolStats(s.slug) });
});

module.exports = router;
