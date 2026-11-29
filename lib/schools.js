const bcrypt = require('bcryptjs');
const { db, createSchool, openTenant, runInTenant } = require('./db');

/** « École Les Oliviers » → « ecole-les-oliviers » */
function slugify(nom) {
  return String(nom || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 38).replace(/-+$/g, '');
}

/** Crée l'établissement (base + dossier de fichiers isolés) et son compte administrateur. */
function provisionSchool({ slug, nom, ville, admin }) {
  const school = createSchool({ slug, nom, ville });
  runInTenant(openTenant(slug), () => {
    db.prepare('INSERT INTO users(role,nom,prenom,email,password_hash) VALUES(?,?,?,?,?)')
      .run('admin', admin.nom, admin.prenom, admin.email, bcrypt.hashSync(admin.password, 10));
  });
  return school;
}

module.exports = { slugify, provisionSchool };
