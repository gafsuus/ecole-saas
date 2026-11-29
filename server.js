process.env.TZ = process.env.TZ || 'Africa/Tunis';
const express = require('express');
const path = require('path');
const multer = require('multer');
const { HttpError } = require('./lib/validate');
const { resolveSchool, runInTenant } = require('./lib/db');
const U = require('./lib/util');
const { seedPlatform, seedDemo } = require('./lib/seed');

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

// HTTPS obligatoire en production (derrière le proxy de l'hébergeur)
app.use((req, res, next) => {
  if (process.env.NODE_ENV === 'production' && req.headers['x-forwarded-proto'] === 'http' && req.path !== '/api/health')
    return res.redirect(301, 'https://' + req.headers.host + req.originalUrl);
  next();
});
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-src 'self' blob:; object-src 'self' blob:; connect-src 'self'");
  next();
});
app.use(express.json({ limit: '2mb' }));

// ---------- ISOLATION MULTI-ÉTABLISSEMENT ----------
// L'établissement vient TOUJOURS du jeton signé (jamais du corps de la requête quand un jeton est présent).
// Sans jeton (connexion, inscription), il est lu dans le champ « school ».
app.use('/api', (req, res, next) => {
  const h = req.headers.authorization || '';
  let slug = null;
  if (h.startsWith('Bearer ')) {
    try { req.jwt = U.verifyToken(h.slice(7)); } catch { req.jwtError = true; }
    if (req.jwt && !req.jwt.sa) slug = req.jwt.school;
  } else {
    slug = (req.body && typeof req.body.school === 'string' && req.body.school)
      || (typeof req.query.school === 'string' && req.query.school) || null;
  }
  if (slug && slug !== 'plateforme') {
    const r = resolveSchool(slug);
    if (r.status === 'ok') { req.tenant = r.tenant; req.school = r.school; }
    else req.schoolError = r.status;
  }
  next();
});

/** Fait exécuter chaque handler dans le contexte de l'établissement de la requête
 *  (indispensable après multer, dont les callbacks perdent le contexte asynchrone). */
function bindTenant(router) {
  const wrap = h => h.length === 4
    ? (err, req, res, next) => runInTenant(req.tenant, () => h(err, req, res, next))
    : (req, res, next) => runInTenant(req.tenant, () => h(req, res, next));
  for (const layer of router.stack) {
    if (layer.route) layer.route.stack.forEach(l => { l.handle = wrap(l.handle); });
    else layer.handle = wrap(layer.handle);
  }
  return router;
}
['auth', 'academic', 'students', 'grades', 'finance', 'homework', 'messaging', 'admin', 'platform', 'bi']
  .forEach(r => app.use('/api', bindTenant(require('./routes/' + r))));
app.use('/api', (req, res) => res.status(404).json({ error: 'Route inconnue' }));

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

// ---- gestion centralisée des erreurs ----
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...err.extra });
  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Fichier trop volumineux (5 Mo maximum)'
      : err.code === 'LIMIT_FILE_COUNT' ? 'Trop de fichiers (5 maximum)' : `Envoi de fichier invalide (${err.code})`;
    return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: msg });
  }
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Corps de requête JSON invalide' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Requête trop volumineuse' });
  if (String(err.code || '').startsWith('SQLITE_CONSTRAINT')) return res.status(409).json({ error: 'Conflit : cette opération viole une contrainte de données (doublon ou référence)' });
  console.error(err);
  res.status(500).json({ error: 'Erreur interne du serveur' });
});

seedPlatform();
if (process.env.SEED_DEMO === '1' || process.env.SEED_DEMO === 'true') seedDemo();

if (require.main === module) {
  const port = process.env.PORT || 3000;
  app.listen(port, '0.0.0.0', () => console.log(`École — application démarrée sur http://localhost:${port}`));
}
module.exports = app;
