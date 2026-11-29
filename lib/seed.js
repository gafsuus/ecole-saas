const bcrypt = require('bcryptjs');
const { platform } = require('./db');

/** Crée le compte super-administrateur de la plateforme au tout premier démarrage. */
function seedPlatform() {
  if (platform.prepare('SELECT COUNT(*) n FROM platform_users').get().n > 0) return false;
  const email = (process.env.SUPERADMIN_EMAIL || 'super@plateforme.tn').toLowerCase();
  const pwd = process.env.SUPERADMIN_PASSWORD || 'Super@1234';
  platform.prepare('INSERT INTO platform_users(email,nom,prenom,password_hash) VALUES(?,?,?,?)')
    .run(email, 'Plateforme', 'Super-administrateur', bcrypt.hashSync(pwd, 10));
  console.log(`[seed] Super-administrateur créé : ${email}${process.env.SUPERADMIN_PASSWORD ? '' : ' / Super@1234  (CHANGEZ CE MOT DE PASSE)'}`);
  return true;
}

/** Deux établissements de démonstration avec des données riches (voir lib/demo.js). */
function seedDemo() { return require('./demo').seedDemo(); }

module.exports = { seedPlatform, seedDemo };
