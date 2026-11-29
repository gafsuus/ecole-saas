// Sauvegarde de TOUTES les bases (plateforme + chaque établissement), via l'API de sauvegarde SQLite
// (sûre même en cours d'utilisation). Usage : node scripts/backup.js
// Conserve 30 jours (BACKUP_RETENTION_DAYS). Les fichiers déposés sont dans DATA_DIR/schools/<slug>/uploads.
const fs = require('fs'), path = require('path');
const { platform, DATA_DIR, listSchools, openTenant } = require('../lib/db');
const dir = process.env.BACKUP_DIR || path.join(DATA_DIR, 'backups');
const keep = Number(process.env.BACKUP_RETENTION_DAYS || 30);
fs.mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');

(async () => {
  const jobs = [['plateforme', platform], ...listSchools().map(s => [s.slug, openTenant(s.slug).db])];
  for (const [name, d] of jobs) {
    const file = path.join(dir, `${name}-${stamp}.db`);
    await d.backup(file);
    console.log('Sauvegarde créée :', file);
  }
  const limit = Date.now() - keep * 864e5;
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (f.endsWith('.db') && fs.statSync(p).mtimeMs < limit) { fs.unlinkSync(p); console.log('Ancienne sauvegarde supprimée :', f); }
  }
})().catch(e => { console.error('Échec de la sauvegarde', e); process.exit(1); });
