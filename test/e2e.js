// Tests de bout en bout : démarre l'application sur une base temporaire et rejoue les scénarios métier.
const fs = require('fs');
const os = require('os');
const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecole-test-'));
process.env.DATA_DIR = dir;
process.env.SUPERADMIN_EMAIL = 'super@test.tn';
process.env.SUPERADMIN_PASSWORD = 'Super@1234';
process.env.SEED_DEMO = '0';
const app = require('../server');

let base, pass = 0, fail = 0;
const failures = [];
const ok = (cond, name, extra) => {
  if (cond) { pass++; return; }
  fail++; failures.push(name);
  console.log('   ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 400) : ''));
};
const section = t => console.log('\n▶ ' + t);

let SCHOOL = 'test'; // établissement ciblé par défaut pour login/inscription
async function call(method, url, { token, json, form } = {}) {
  const headers = {};
  if (json && /^\/api\/auth\/(login|register)$/.test(url) && json.school === undefined) json = { ...json, school: SCHOOL };
  if (token) headers.authorization = 'Bearer ' + token;
  let body;
  if (json !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(json); }
  else if (form) body = form;
  const r = await fetch(base + url, { method, headers, body });
  const ct = r.headers.get('content-type') || '';
  let data;
  if (ct.includes('json')) data = await r.json();
  else { const buf = Buffer.from(await r.arrayBuffer()); data = { _buf: buf, _text: buf.toString('utf8') }; }
  return { status: r.status, data, headers: r.headers };
}
const login = async (email, password) => (await call('POST', '/api/auth/login', { json: { email, password } }));
const fileForm = (fields, files = [['files', 'devoir.pdf', 'contenu du fichier']]) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, String(v));
  for (const [f, n, c] of files) fd.append(f, new Blob([c], { type: 'application/pdf' }), n);
  return fd;
};
const pad = n => String(n).padStart(2, '0');
const dt = (offsetDays, hh = 18) => { const d = new Date(Date.now() + offsetDays * 864e5); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(hh)}:00`; };
const day = (offsetDays = 0) => dt(offsetDays).slice(0, 10);

(async () => {
  const server = app.listen(0);
  base = 'http://127.0.0.1:' + server.address().port;
  const PW = 'Test@1234';

  // Établissement de test créé par le super-administrateur de la plateforme
  const sa = await call('POST', '/api/auth/login', { json: { school: 'plateforme', email: 'super@test.tn', password: 'Super@1234' } });
  const SA = sa.data.token;
  const mkSchool = (slug, nom, email) => call('POST', '/api/platform/schools', { token: SA, json: { nom, ville: 'Sousse', slug, admin_nom: 'Admin', admin_prenom: 'Test', admin_email: email, admin_password: 'Admin@1234' } });
  let r0 = await mkSchool('test', 'École Test', 'admin@test.tn'); if (r0.status !== 201) console.log('création école test :', r0.status, r0.data);

  // ---------------------------------------------------------------- AUTH
  section('1. Authentification et contrôle de saisie');
  let r = await login('admin@test.tn', 'Admin@1234');
  ok(r.status === 200 && r.data.token, 'admin se connecte');
  const A = r.data.token;
  r = await login('admin@test.tn', 'mauvais'); ok(r.status === 401, 'mauvais mot de passe → 401', r.data);
  r = await login('pas-un-email', 'x'); ok(r.status === 400 && r.data.fields.email, 'e-mail invalide refusé à la connexion', r.data);
  r = await call('GET', '/api/users'); ok(r.status === 401, 'sans jeton → 401');
  r = await call('GET', '/api/users', { token: 'faux.jeton.ici' }); ok(r.status === 401, 'jeton falsifié → 401');

  const reg = body => call('POST', '/api/auth/register', { json: body });
  const good = { nom: 'Gharbi', prenom: 'Mohamed', email: 'parent1@test.tn', telephone: '98123456', password: PW, consent: true };
  r = await reg({ ...good, nom: '12345' }); ok(r.status === 400 && r.data.fields.nom, 'nom numérique refusé', r.data);
  r = await reg({ ...good, nom: 12345 }); ok(r.status === 400 && /cha[iî]ne/.test(r.data.fields.nom || ''), 'nom de type nombre refusé (pas une chaîne)', r.data);
  r = await reg({ ...good, prenom: 'Jean@!' }); ok(r.status === 400 && r.data.fields.prenom, 'prénom avec symboles refusé');
  r = await reg({ ...good, nom: 'A' }); ok(r.status === 400 && r.data.fields.nom, 'nom trop court refusé');
  r = await reg({ ...good, email: 'abc' }); ok(r.status === 400 && r.data.fields.email, 'e-mail sans @ refusé');
  r = await reg({ ...good, email: 'a@b' }); ok(r.status === 400 && r.data.fields.email, 'e-mail sans domaine complet refusé');
  r = await reg({ ...good, email: 'a b@c.com' }); ok(r.status === 400 && r.data.fields.email, 'e-mail avec espace refusé');
  r = await reg({ ...good, telephone: 'abcdefgh' }); ok(r.status === 400 && r.data.fields.telephone, 'téléphone invalide refusé');
  r = await reg({ ...good, password: 'court1' }); ok(r.status === 400 && r.data.fields.password, 'mot de passe trop court refusé');
  r = await reg({ ...good, password: 'motdepasseseul' }); ok(r.status === 400 && r.data.fields.password, 'mot de passe sans chiffre refusé');
  r = await reg({ ...good, consent: false }); ok(r.status === 400 && r.data.fields.consent, 'consentement RGPD obligatoire');
  r = await reg({ ...good, nom: undefined, email: undefined }); ok(r.status === 400 && r.data.fields.nom && r.data.fields.email, 'champs obligatoires manquants signalés');
  r = await reg(good); ok(r.status === 201 && r.data.user.role === 'parent' && r.data.token, 'inscription parent valide → 201', r.data);
  const parent1 = r.data.user, P1 = r.data.token;
  r = await reg(good); ok(r.status === 409 && r.data.fields.email, 'e-mail déjà utilisé → 409');
  r = await reg({ ...good, email: 'PARENT1@test.tn' }); ok(r.status === 409, "unicité de l'e-mail insensible à la casse");
  r = await call('GET', '/api/auth/me', { token: P1 }); ok(r.status === 200 && r.data.user.email === 'parent1@test.tn', '/me renvoie le profil');
  r = await login('Parent1@Test.tn', PW); ok(r.status === 200, 'connexion insensible à la casse de l’e-mail');
  r = await call('POST', '/api/auth/change-password', { token: P1, json: { ancien: 'faux', nouveau: 'Nouveau@123' } }); ok(r.status === 400, 'ancien mot de passe incorrect refusé');
  r = await call('POST', '/api/auth/change-password', { token: P1, json: { ancien: PW, nouveau: 'Nouveau@123' } }); ok(r.status === 200, 'changement de mot de passe OK');
  r = await login('parent1@test.tn', PW); ok(r.status === 401, 'ancien mot de passe ne marche plus');
  r = await login('parent1@test.tn', 'Nouveau@123'); ok(r.status === 200, 'nouveau mot de passe fonctionne');
  const P1t = r.data.token;
  r = await call('GET', '/api/me/export', { token: P1t }); ok(r.status === 200 && r.data.profil.email === 'parent1@test.tn', 'export RGPD des données personnelles');

  // ---------------------------------------------------------------- COMPTES
  section('2. Création de tous les types de comptes (administrateur)');
  const mk = (role, nom, prenom, email, extra = {}) => call('POST', '/api/users', { token: A, json: { role, nom, prenom, email, password: PW, ...extra } });
  r = await mk('teacher', 'Ben Ali', 'Salma', 'salma@test.tn', { telephone: '+216 20 111 222' }); ok(r.status === 201, 'création enseignant', r.data);
  const T1 = r.data;
  r = await mk('teacher', 'Trabelsi', 'Karim', 'karim@test.tn'); ok(r.status === 201, 'création 2e enseignant'); const T2 = r.data;
  r = await mk('accountant', 'Jaziri', 'Hedi', 'compta@test.tn'); ok(r.status === 201, 'création comptable'); const ACC = r.data;
  r = await mk('admin', 'Direction', 'Adjoint', 'adjoint@test.tn'); ok(r.status === 201, 'création administrateur'); const ADM2 = r.data;
  r = await mk('parent', 'Mansour', 'Leila', 'parent2@test.tn'); ok(r.status === 201, 'création parent (par admin)'); const parent2 = r.data;
  r = await mk('parent', 'Outsider', 'Sami', 'parent3@test.tn'); ok(r.status === 201, 'création parent tiers'); const parent3 = r.data;
  r = await mk('student', 'Test', 'Eleve', 'eleve-direct@test.tn'); ok(r.status === 201, 'création compte élève direct');
  r = await mk('superhero', 'Aaa', 'Bbb', 'x@test.tn'); ok(r.status === 400 && r.data.fields.role, 'rôle inconnu refusé');
  r = await mk('teacher', 'Jean2', 'Paul', 'jp@test.tn'); ok(r.status === 400 && r.data.fields.nom, 'nom avec chiffre refusé (création)');
  r = await mk('teacher', 'Dupont', 'Paul', 'pas-un-email'); ok(r.status === 400 && r.data.fields.email, 'e-mail invalide refusé (création)');
  r = await mk('teacher', 'Dupont', 'Paul', 'salma@test.tn'); ok(r.status === 409, 'doublon e-mail → 409');
  r = await call('POST', '/api/users', { token: A, json: { role: 'teacher', nom: 'Dupont', prenom: 'Paul', email: 'p@test.tn' } }); ok(r.status === 400 && r.data.fields.password, 'mot de passe obligatoire');
  r = await call('GET', '/api/users', { token: P1t }); ok(r.status === 403, 'un parent ne peut pas lister les comptes (RBAC)');
  r = await call('GET', '/api/users?role=teacher', { token: A }); ok(r.status === 200 && r.data.length === 2, 'liste filtrée par rôle', r.data.length);
  r = await call('PUT', `/api/users/${T2.id}`, { token: A, json: { telephone: '99887766', nom: 'Trabelsi-Mejri' } }); ok(r.status === 200 && r.data.nom === 'Trabelsi-Mejri', 'modification de compte');
  r = await call('PUT', `/api/users/${T2.id}`, { token: A, json: { nom: '999' } }); ok(r.status === 400, 'modification avec nom invalide refusée');
  const tok = {};
  for (const [k, e] of [['T1', 'salma@test.tn'], ['T2', 'karim@test.tn'], ['ACC', 'compta@test.tn'], ['P2', 'parent2@test.tn'], ['P3', 'parent3@test.tn'], ['ADM2', 'adjoint@test.tn']]) {
    const x = await login(e, PW); ok(x.status === 200, 'connexion ' + e); tok[k] = x.data.token;
  }
  r = await call('PUT', `/api/users/${ACC.id}`, { token: A, json: { actif: false } }); ok(r.status === 200 && r.data.actif === false, 'désactivation de compte');
  r = await login('compta@test.tn', PW); ok(r.status === 403, 'compte désactivé ne peut plus se connecter');
  r = await call('GET', '/api/auth/me', { token: tok.ACC }); ok(r.status === 401, 'jeton existant invalidé par la désactivation');
  r = await call('PUT', `/api/users/${ACC.id}`, { token: A, json: { actif: true } }); ok(r.status === 200, 'réactivation');

  // ---------------------------------------------------------------- ACADÉMIQUE
  section('3. Classes, matières, affectations, salles');
  r = await call('POST', '/api/classes', { token: A, json: { niveau: 'CE9', section: 'A', capacite: 20 } }); ok(r.status === 400 && r.data.fields.niveau, 'niveau invalide refusé');
  r = await call('POST', '/api/classes', { token: A, json: { niveau: 'CE1', section: 'A', capacite: 0 } }); ok(r.status === 400 && r.data.fields.capacite, 'capacité 0 refusée');
  r = await call('POST', '/api/classes', { token: A, json: { niveau: 'CE1', section: 'A', capacite: 'beaucoup' } }); ok(r.status === 400 && r.data.fields.capacite, 'capacité non numérique refusée');
  r = await call('POST', '/api/classes', { token: A, json: { niveau: 'CE1', section: 'A', capacite: 2, teacher_id: T1.id } }); ok(r.status === 201, 'création classe CE1 A', r.data);
  const CE1 = r.data;
  r = await call('POST', '/api/classes', { token: A, json: { niveau: 'CE1', section: 'A', capacite: 5 } }); ok(r.status === 409, 'classe en double refusée');
  r = await call('POST', '/api/classes', { token: A, json: { niveau: 'CE2', section: 'A', capacite: 5, teacher_id: parent2.id } }); ok(r.status === 400 && r.data.fields.teacher_id, 'titulaire non enseignant refusé');
  r = await call('POST', '/api/classes', { token: A, json: { niveau: 'CE2', section: 'B', capacite: 10 } }); ok(r.status === 201, 'création classe CE2 B'); const CE2 = r.data;
  r = await call('POST', '/api/classes', { token: tok.T1, json: { niveau: 'CP', section: 'A', capacite: 10 } }); ok(r.status === 403, 'un enseignant ne peut pas créer une classe');
  r = await call('PUT', `/api/classes/${CE1.id}`, { token: A, json: { capacite: 3 } }); ok(r.status === 200 && r.data.capacite === 3, 'modification de classe');
  r = await call('PUT', `/api/classes/${CE1.id}`, { token: A, json: { capacite: 2 } }); ok(r.status === 200, 'remise à 2');

  r = await call('POST', '/api/matieres', { token: A, json: { nom: 'Mathématiques', coefficient: -1 } }); ok(r.status === 400 && r.data.fields.coefficient, 'coefficient négatif refusé');
  r = await call('POST', '/api/matieres', { token: A, json: { nom: 'Mathématiques', coefficient: 'abc' } }); ok(r.status === 400, 'coefficient texte refusé');
  r = await call('POST', '/api/matieres', { token: A, json: { nom: '123', coefficient: 2 } }); ok(r.status === 400 && r.data.fields.nom, 'nom de matière numérique refusé');
  r = await call('POST', '/api/matieres', { token: A, json: { nom: 'Mathématiques', coefficient: 3 } }); ok(r.status === 201, 'création matière'); const MATHS = r.data;
  r = await call('POST', '/api/matieres', { token: A, json: { nom: 'Français', coefficient: 2 } }); ok(r.status === 201, 'création matière 2'); const FR = r.data;
  r = await call('POST', '/api/matieres', { token: A, json: { nom: 'Mathématiques', coefficient: 3 } }); ok(r.status === 409, 'matière en double refusée');
  r = await call('PUT', `/api/matieres/${FR.id}`, { token: A, json: { coefficient: 2.5 } }); ok(r.status === 200 && r.data.coefficient === 2.5, 'modification matière');
  r = await call('PUT', `/api/matieres/${FR.id}`, { token: A, json: { coefficient: 2 } });

  r = await call('POST', '/api/assignments', { token: A, json: { teacher_id: T1.id, matiere_id: MATHS.id, classe_id: CE1.id } }); ok(r.status === 201, 'affectation Salma → Maths CE1');
  r = await call('POST', '/api/assignments', { token: A, json: { teacher_id: T1.id, matiere_id: MATHS.id, classe_id: CE1.id } }); ok(r.status === 409, 'affectation en double refusée');
  r = await call('POST', '/api/assignments', { token: A, json: { teacher_id: T1.id, matiere_id: FR.id, classe_id: CE1.id } }); ok(r.status === 201, 'affectation Salma → Français CE1');
  r = await call('POST', '/api/assignments', { token: A, json: { teacher_id: T2.id, matiere_id: MATHS.id, classe_id: CE2.id } }); ok(r.status === 201, 'affectation Karim → Maths CE2');
  r = await call('POST', '/api/assignments', { token: A, json: { teacher_id: parent2.id, matiere_id: FR.id, classe_id: CE1.id } }); ok(r.status === 400, 'affectation à un non-enseignant refusée');
  r = await call('GET', '/api/assignments', { token: tok.T1 }); ok(r.status === 200 && r.data.length === 2, 'un enseignant voit ses affectations', r.data.length);

  r = await call('POST', '/api/salles', { token: A, json: { nom: 'Salle 1', capacite: 'x' } }); ok(r.status === 400, 'salle capacité invalide refusée');
  r = await call('POST', '/api/salles', { token: A, json: { nom: 'Salle 1', capacite: 25 } }); ok(r.status === 201, 'création salle'); const S1 = r.data;
  r = await call('POST', '/api/salles', { token: A, json: { nom: 'Salle 2', capacite: 25, disponible: false } }); ok(r.status === 201, 'création salle indisponible'); const S2 = r.data;
  r = await call('PUT', `/api/salles/${S1.id}`, { token: A, json: { capacite: 30 } }); ok(r.status === 200 && r.data.capacite === 30, 'modification salle');

  // ---------------------------------------------------------------- ÉLÈVES
  section('4. Élèves : saisie, capacité, affectation, CSV');
  const stu = body => call('POST', '/api/students', { token: A, json: body });
  const okStu = { nom: 'Gharbi', prenom: 'Yassine', date_naissance: '2019-03-14', sexe: 'M', classe_id: CE1.id, parent_ids: [parent1.id], student_email: 'yassine@test.tn', student_password: PW };
  r = await stu({ ...okStu, nom: 'Y4ss1ne' }); ok(r.status === 400 && r.data.fields.nom, 'nom élève avec chiffres refusé');
  r = await stu({ ...okStu, prenom: 42 }); ok(r.status === 400 && r.data.fields.prenom, 'prénom de type nombre refusé');
  r = await stu({ ...okStu, date_naissance: '2099-01-01' }); ok(r.status === 400, 'date de naissance future refusée');
  r = await stu({ ...okStu, date_naissance: '2019-02-30' }); ok(r.status === 400 && r.data.fields.date_naissance, 'date inexistante refusée');
  r = await stu({ ...okStu, date_naissance: '1990-01-01' }); ok(r.status === 400 && r.data.fields.date_naissance, 'âge hors primaire refusé');
  r = await stu({ ...okStu, sexe: 'X' }); ok(r.status === 400 && r.data.fields.sexe, 'sexe invalide refusé');
  r = await stu({ ...okStu, parent_ids: [99999] }); ok(r.status === 400 && r.data.fields.parent_ids, 'parent inexistant refusé');
  r = await stu({ ...okStu, parent_ids: [T1.id] }); ok(r.status === 400, 'un enseignant ne peut pas être parent');
  r = await stu({ ...okStu, student_password: undefined }); ok(r.status === 400, 'compte élève : e-mail sans mot de passe refusé');
  r = await stu({ ...okStu, student_email: 'parent1@test.tn' }); ok(r.status === 409, 'compte élève : e-mail déjà pris');
  r = await stu(okStu); ok(r.status === 201 && r.data.compte_eleve, 'création élève + compte élève', r.data);
  const Y = r.data;
  r = await stu({ nom: 'Mansour', prenom: 'Omar', date_naissance: '2019-06-21', sexe: 'M', classe_id: CE1.id, parent_ids: [parent2.id] }); ok(r.status === 201, 'création 2e élève'); const O = r.data;
  r = await stu({ nom: 'Autre', prenom: 'Zied', date_naissance: '2019-01-05', sexe: 'M', classe_id: CE1.id }); ok(r.status === 409, 'classe complète → 409 (contrôle des effectifs)', r.data);
  r = await stu({ nom: 'Autre', prenom: 'Zied', date_naissance: '2019-01-05', sexe: 'M' }); ok(r.status === 201 && (r.data.warning || r.data.classe_id), 'affectation automatique / avertissement si aucune place');
  const Z = r.data;
  r = await stu({ nom: 'Outsider', prenom: 'Lina', date_naissance: '2018-02-02', sexe: 'F', classe_id: CE2.id, parent_ids: [parent3.id] }); ok(r.status === 201, 'élève dans une autre classe (CE2)'); const L = r.data;
  r = await call('GET', '/api/students', { token: A }); ok(r.status === 200 && r.data.length === 4, 'liste des élèves (admin)', r.data.length);
  r = await call('GET', '/api/students', { token: P1t }); ok(r.data.length === 1 && r.data[0].prenom === 'Yassine', 'le parent ne voit que son enfant', r.data.length);
  r = await call('GET', '/api/students', { token: tok.T1 }); ok(r.data.length === 2 || r.data.length === 3, "l'enseignant ne voit que ses classes", r.data.length);
  r = await call('GET', `/api/students/${L.id}`, { token: P1t }); ok(r.status === 403, "un parent ne peut pas ouvrir le dossier d'un autre enfant");
  r = await call('PUT', `/api/students/${O.id}`, { token: A, json: { adresse: '12 rue de Tunis', antecedents_medicaux: 'Aucun' } }); ok(r.status === 200 && r.data.adresse === '12 rue de Tunis', "modification dossier élève");
  r = await call('PUT', `/api/students/${O.id}`, { token: A, json: { classe_id: CE2.id } }); ok(r.status === 200 && r.data.classe_id === CE2.id, 'changement de classe');
  r = await call('PUT', `/api/students/${O.id}`, { token: A, json: { classe_id: CE1.id } }); ok(r.status === 200, 'retour en CE1');
  const stuLogin = await login('yassine@test.tn', PW); ok(stuLogin.status === 200 && stuLogin.data.user.role === 'student', "l'élève se connecte avec son compte"); const S = stuLogin.data.token;
  r = await call('GET', '/api/auth/me', { token: S }); ok(r.data.user.student_id === Y.id, 'compte élève lié au dossier');
  // photo
  const fdPhoto = new FormData(); fdPhoto.append('photo', new Blob([Buffer.from([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }), 'p.png');
  r = await call('POST', `/api/students/${Y.id}/photo`, { token: A, form: fdPhoto }); ok(r.status === 200 && r.data.photo_file_id, 'upload photo élève');
  const photoId = r.data.photo_file_id;
  r = await call('GET', `/api/files/${photoId}`, { token: P1t }); ok(r.status === 200, 'le parent voit la photo de son enfant');
  r = await call('GET', `/api/files/${photoId}`, { token: tok.P3 }); ok(r.status === 403, 'un autre parent ne voit pas la photo');
  const fdBad = new FormData(); fdBad.append('photo', new Blob(['x'], { type: 'application/pdf' }), 'p.pdf');
  r = await call('POST', `/api/students/${Y.id}/photo`, { token: A, form: fdBad }); ok(r.status === 400, 'photo non image refusée');
  const fdExe = new FormData(); fdExe.append('photo', new Blob(['x']), 'virus.exe');
  r = await call('POST', `/api/students/${Y.id}/photo`, { token: A, form: fdExe }); ok(r.status === 400, 'extension .exe refusée');
  // CSV
  r = await call('GET', '/api/students/export.csv', { token: A }); ok(r.status === 200 && r.data._text.includes('Gharbi') , 'export CSV des élèves');
  const csv = 'nom;prenom;date_naissance;sexe;classe;parent_emails\nBen Salah;Aya;2018-05-05;F;CE2 B;parent3@test.tn\nX1;Bad;2018-05-05;F;;\nDurand;Paul;2018-13-45;M;;\nDurand;Marc;2018-05-05;M;;inconnu@test.tn';
  r = await call('POST', '/api/students/import', { token: A, json: { csv } }); ok(r.status === 200 && r.data.imported === 1 && r.data.errors.length === 3, 'import CSV : 1 ligne OK, 3 erreurs signalées', r.data);
  r = await call('POST', '/api/students/import', { token: A, json: { csv: '' } }); ok(r.status === 400, 'CSV vide refusé');
  r = await call('POST', '/api/students/import', { token: P1t, json: { csv } }); ok(r.status === 403, 'import réservé à l’admin');

  // ---------------------------------------------------------------- PRÉ-INSCRIPTION
  section("5. Pré-inscription en ligne → validation par l'administration");
  r = await call('POST', '/api/preinscriptions', { token: tok.P2, json: { nom: 'Mansour', prenom: 'Nour', date_naissance: '2020-04-04', sexe: 'F', niveau: 'CP' } }); ok(r.status === 201, 'le parent dépose une pré-inscription'); const PRE = r.data;
  r = await call('POST', '/api/preinscriptions', { token: tok.P2, json: { nom: '1234', prenom: 'Nour', date_naissance: '2020-04-04', sexe: 'F' } }); ok(r.status === 400, 'pré-inscription invalide refusée');
  r = await call('POST', '/api/preinscriptions', { token: tok.T1, json: { nom: 'Mansour', prenom: 'Nour', date_naissance: '2020-04-04', sexe: 'F' } }); ok(r.status === 403, "seul un parent peut pré-inscrire");
  r = await call('GET', '/api/preinscriptions', { token: A }); ok(r.data.some(p => p.id === PRE.id), "l'admin voit la demande");
  r = await call('GET', '/api/notifications', { token: A }); ok(r.data.items.some(n => n.type === 'preinscription'), "l'admin est notifié");
  r = await call('PUT', `/api/preinscriptions/${PRE.id}`, { token: tok.P2, json: { adresse: 'Sousse' } }); ok(r.status === 200, 'le parent modifie sa demande en attente');
  r = await call('POST', `/api/classes`, { token: A, json: { niveau: 'CP', section: 'A', capacite: 10 } }); const CP = r.data;
  r = await call('POST', `/api/preinscriptions/${PRE.id}/accept`, { token: A, json: {} }); ok(r.status === 200 && r.data.student_id && r.data.classe_id === CP.id, 'acceptation + affectation automatique au CP', r.data);
  r = await call('GET', '/api/students', { token: tok.P2 }); ok(r.data.some(s => s.prenom === 'Nour'), "l'enfant apparaît chez le parent");
  r = await call('GET', '/api/notifications', { token: tok.P2 }); ok(r.data.items.some(n => /accept/i.test(n.titre)), 'le parent est notifié de l’acceptation');
  r = await call('POST', `/api/preinscriptions/${PRE.id}/accept`, { token: A, json: {} }); ok(r.status === 409, 'déjà traitée → 409');
  r = await call('PUT', `/api/preinscriptions/${PRE.id}`, { token: tok.P2, json: { adresse: 'x' } }); ok(r.status === 409, 'plus modifiable après décision');
  r = await call('POST', '/api/preinscriptions', { token: tok.P2, json: { nom: 'Mansour', prenom: 'Rim', date_naissance: '2020-04-04', sexe: 'F' } }); const PRE2 = r.data;
  r = await call('POST', `/api/preinscriptions/${PRE2.id}/reject`, { token: A, json: {} }); ok(r.status === 400, 'refus sans motif impossible');
  r = await call('POST', `/api/preinscriptions/${PRE2.id}/reject`, { token: A, json: { motif: 'Dossier incomplet' } }); ok(r.status === 200, 'refus avec motif');
  r = await call('POST', '/api/preinscriptions', { token: tok.P2, json: { nom: 'Mansour', prenom: 'Sana', date_naissance: '2020-04-04', sexe: 'F' } });
  r = await call('DELETE', `/api/preinscriptions/${r.data.id}`, { token: tok.P2 }); ok(r.status === 200, 'le parent supprime sa demande en attente');

  // ---------------------------------------------------------------- EMPLOI DU TEMPS
  section('6. Emploi du temps et détection des conflits');
  const slot = (o, t = A) => call('POST', '/api/timetable', { token: t, json: o });
  r = await slot({ classe_id: CE1.id, matiere_id: MATHS.id, teacher_id: T1.id, salle_id: S1.id, jour: 1, debut: '08:00', fin: '09:00' }); ok(r.status === 201, 'création créneau', r.data); const SL = r.data;
  r = await slot({ classe_id: CE1.id, matiere_id: MATHS.id, teacher_id: T1.id, jour: 1, debut: '09:00', fin: '08:00' }); ok(r.status === 400, 'fin avant début refusée');
  r = await slot({ classe_id: CE1.id, matiere_id: MATHS.id, teacher_id: T1.id, jour: 1, debut: '25:00', fin: '26:00' }); ok(r.status === 400, 'heure invalide refusée');
  r = await slot({ classe_id: CE1.id, matiere_id: MATHS.id, teacher_id: T1.id, jour: 9, debut: '08:00', fin: '09:00' }); ok(r.status === 400, 'jour invalide refusé');
  r = await slot({ classe_id: CE2.id, matiere_id: MATHS.id, teacher_id: T1.id, jour: 1, debut: '08:30', fin: '09:30' }); ok(r.status === 409 && /enseignant/.test(r.data.error), 'conflit enseignant détecté', r.data);
  r = await slot({ classe_id: CE2.id, matiere_id: MATHS.id, teacher_id: T2.id, salle_id: S1.id, jour: 1, debut: '08:30', fin: '09:30' }); ok(r.status === 409 && /salle/.test(r.data.error), 'conflit de salle détecté', r.data);
  r = await slot({ classe_id: CE1.id, matiere_id: FR.id, teacher_id: T2.id, jour: 1, debut: '08:30', fin: '09:30' }); ok(r.status === 409 && /classe/.test(r.data.error), 'conflit de classe détecté', r.data);
  r = await slot({ classe_id: CE2.id, matiere_id: MATHS.id, teacher_id: T2.id, salle_id: S2.id, jour: 2, debut: '08:00', fin: '09:00' }); ok(r.status === 409 && /indisponible/.test(r.data.error), 'salle indisponible refusée');
  r = await slot({ classe_id: CE1.id, matiere_id: FR.id, teacher_id: T1.id, jour: 1, debut: '09:00', fin: '10:00' }); ok(r.status === 201, 'créneaux adjacents autorisés (pas de chevauchement)');
  r = await slot({ classe_id: CE1.id, matiere_id: MATHS.id, teacher_id: T1.id, jour: 3, debut: '08:00', fin: '09:00' }, tok.T1); ok(r.status === 201, "l'enseignant crée son propre créneau");
  r = await slot({ classe_id: CE2.id, matiere_id: MATHS.id, teacher_id: T2.id, jour: 3, debut: '08:00', fin: '09:00' }, tok.T1); ok(r.status === 403, "l'enseignant ne peut pas créer le créneau d'un collègue");
  r = await call('GET', '/api/timetable', { token: tok.T1 }); ok(r.status === 200 && r.data.length === 3, "vue enseignant", r.data.length);
  r = await call('GET', `/api/timetable?student_id=${Y.id}`, { token: P1t }); ok(r.status === 200 && r.data.length === 3 && r.data[0].jour_nom, "vue parent par enfant", r.data.length);
  r = await call('GET', `/api/timetable?student_id=${Y.id}`, { token: S }); ok(r.status === 200 && r.data.length === 3, "vue élève");
  r = await call('GET', `/api/timetable?student_id=${L.id}`, { token: P1t }); ok(r.status === 403, "un parent ne voit pas l'emploi du temps d'un autre enfant");
  r = await call('PUT', `/api/timetable/${SL.id}`, { token: A, json: { fin: '08:30' } }); ok(r.status === 200 && r.data.fin === '08:30', 'modification créneau');
  r = await call('PUT', `/api/timetable/${SL.id}`, { token: A, json: { fin: '09:00' } });
  r = await call('DELETE', `/api/timetable/${SL.id}`, { token: A }); ok(r.status === 200, 'suppression créneau');

  // ---------------------------------------------------------------- DEVOIRS
  section("7. Devoirs : l'enseignant publie → l'élève et le parent voient, déposent, notes, correction");
  const hwBody = (o = {}) => ({ titre: 'Exercices de soustraction', description: 'Page 24, exercices 1 à 5', matiere_id: MATHS.id, classe_id: CE1.id, date_remise: dt(1), bareme: 20, ...o });
  r = await call('POST', '/api/homework', { token: tok.T1, form: fileForm(hwBody({ titre: 'X' })) }); ok(r.status === 400 && r.data.fields.titre, 'titre trop court refusé');
  r = await call('POST', '/api/homework', { token: tok.T1, form: fileForm(hwBody({ date_remise: dt(-2) })) }); ok(r.status === 400 && r.data.fields.date_remise, 'date de remise dans le passé refusée');
  r = await call('POST', '/api/homework', { token: tok.T1, form: fileForm(hwBody({ date_remise: 'demain' })) }); ok(r.status === 400, 'date de remise invalide refusée');
  r = await call('POST', '/api/homework', { token: tok.T1, form: fileForm(hwBody({ bareme: -5 })) }); ok(r.status === 400 && r.data.fields.bareme, 'barème négatif refusé');
  r = await call('POST', '/api/homework', { token: tok.T2, form: fileForm(hwBody()) }); ok(r.status === 403, "un enseignant non affecté ne peut pas publier");
  r = await call('POST', '/api/homework', { token: S, form: fileForm(hwBody()) }); ok(r.status === 403, "un élève ne peut pas publier de devoir");
  r = await call('POST', '/api/homework', { token: P1t, form: fileForm(hwBody()) }); ok(r.status === 403, "un parent ne peut pas publier de devoir");
  r = await call('POST', '/api/homework', { token: tok.T1, form: fileForm(hwBody(), [['files', 'script.exe', 'MZ']]) }); ok(r.status === 400, 'pièce jointe .exe refusée');
  r = await call('POST', '/api/homework', { token: tok.T1, form: fileForm(hwBody()) }); ok(r.status === 201 && r.data.fichiers.length === 1, "l'enseignant publie un devoir avec pièce jointe", r.data);
  const HW = r.data;
  r = await call('GET', '/api/homework', { token: S }); ok(r.status === 200 && r.data.some(h => h.id === HW.id && h.statut === 'non_rendu'), "✔ l'ÉLÈVE VOIT le devoir publié par l'enseignant", r.data);
  r = await call('GET', '/api/homework', { token: P1t }); ok(r.data.some(h => h.id === HW.id && h.student_prenom === 'Yassine'), '✔ le PARENT voit le devoir de son enfant');
  r = await call('GET', '/api/homework', { token: tok.P3 }); ok(!r.data.some(h => h.id === HW.id), "un parent d'une autre classe ne voit pas le devoir");
  r = await call('GET', `/api/homework/${HW.id}`, { token: tok.P3 }); ok(r.status === 403, 'accès direct refusé hors classe');
  r = await call('GET', '/api/notifications', { token: S }); ok(r.data.items.some(n => n.type === 'homework' && n.titre.includes(HW.titre)), "l'élève est notifié du nouveau devoir");
  r = await call('GET', '/api/notifications', { token: P1t }); ok(r.data.items.some(n => n.type === 'homework'), 'le parent est notifié du nouveau devoir');
  r = await call('GET', `/api/files/${HW.fichiers[0].id}`, { token: S }); ok(r.status === 200 && r.data._text.includes('contenu du fichier'), "l'élève télécharge la pièce jointe");
  r = await call('GET', `/api/files/${HW.fichiers[0].id}`, { token: tok.P3 }); ok(r.status === 403, "un étranger ne télécharge pas la pièce jointe");
  r = await call('POST', `/api/homework/${HW.id}/seen`, { token: P1t, json: { student_id: Y.id } }); ok(r.status === 200, 'le parent marque « vu »');
  r = await call('GET', '/api/homework', { token: P1t }); ok(r.data.find(h => h.id === HW.id).vu === true, 'état « vu » mémorisé');

  r = await call('POST', `/api/homework/${HW.id}/submissions`, { token: S, form: fileForm({ commentaire: 'Voilà' }, []) }); ok(r.status === 400 && r.data.fields.files, 'dépôt sans fichier refusé');
  r = await call('POST', `/api/homework/${HW.id}/submissions`, { token: S, form: fileForm({ commentaire: 'Voilà mon travail' }, [['files', 'travail.pdf', 'réponse v1']]) }); ok(r.status === 201 && r.data.statut === 'rendu', "l'élève dépose son travail", r.data);
  const SUB = r.data;
  r = await call('POST', `/api/homework/${HW.id}/submissions`, { token: S, form: fileForm({ commentaire: 'Version corrigée' }, [['files', 'travail-v2.pdf', 'réponse v2']]) }); ok(r.status === 200 && r.data.fichiers.length === 1 && r.data.fichiers[0].name === 'travail-v2.pdf', 'remplacement du dépôt avant la date limite', r.data);
  r = await call('POST', `/api/homework/${HW.id}/submissions`, { token: tok.T1, form: fileForm({}, [['files', 'a.pdf', 'x']]) }); ok(r.status === 403, "un enseignant ne dépose pas à la place de l'élève");
  r = await call('GET', '/api/notifications', { token: tok.T1 }); ok(r.data.items.some(n => n.type === 'submission'), "l'enseignant est notifié du dépôt");
  r = await call('GET', `/api/homework/${HW.id}`, { token: tok.T1 }); const row = r.data.depots.find(d => d.student_id === Y.id);
  ok(r.status === 200 && row.statut === 'rendu' && row.depot.fichiers.length === 1, "l'enseignant consulte les dépôts avec statut", r.data.depots);
  ok(r.data.depots.some(d => d.student_id === O.id && d.statut === 'non_rendu'), 'élèves sans dépôt marqués « non rendu »');
  r = await call('GET', `/api/files/${row.depot.fichiers[0].id}`, { token: tok.T1 }); ok(r.status === 200 && r.data._text.includes('réponse v2'), "l'enseignant télécharge le travail");
  r = await call('GET', `/api/files/${row.depot.fichiers[0].id}`, { token: P1t }); ok(r.status === 200, 'le parent télécharge le travail de son enfant');
  r = await call('GET', `/api/files/${row.depot.fichiers[0].id}`, { token: tok.P2 }); ok(r.status === 403, "le parent d'un autre élève ne peut pas");
  r = await call('PUT', `/api/submissions/${SUB.id}/grade`, { token: tok.T1, json: { note: 25, commentaire: 'x' } }); ok(r.status === 400 && r.data.fields.note, 'note supérieure au barème refusée');
  r = await call('PUT', `/api/submissions/${SUB.id}/grade`, { token: tok.T1, json: { note: 'abc' } }); ok(r.status === 400, 'note non numérique refusée');
  r = await call('PUT', `/api/submissions/${SUB.id}/grade`, { token: tok.T2, json: { note: 10 } }); ok(r.status === 403, "un autre enseignant ne peut pas noter");
  r = await call('PUT', `/api/submissions/${SUB.id}/grade`, { token: S, json: { note: 20 } }); ok(r.status === 403, "l'élève ne peut pas se noter");
  r = await call('PUT', `/api/submissions/${SUB.id}/grade`, { token: tok.T1, json: { note: 17.5, commentaire: 'Très bien' } }); ok(r.status === 200 && r.data.note === 17.5, "l'enseignant note le travail");
  r = await call('GET', '/api/homework', { token: S }); const mine = r.data.find(h => h.id === HW.id);
  ok(mine.statut === 'note' && mine.depot.note === 17.5 && mine.depot.commentaire_prof === 'Très bien', "✔ l'élève voit sa note et le commentaire", mine);
  r = await call('GET', '/api/homework', { token: P1t }); ok(r.data.find(h => h.id === HW.id).depot.note === 17.5, '✔ le parent voit la note');
  r = await call('GET', '/api/notifications', { token: S }); ok(r.data.items.some(n => n.type === 'grade'), "l'élève est notifié de la note");
  r = await call('POST', `/api/homework/${HW.id}/submissions`, { token: S, form: fileForm({}, [['files', 'z.pdf', 'z']]) }); ok(r.status === 403, 'dépôt déjà noté non modifiable');
  // correction
  r = await call('POST', `/api/homework/${HW.id}/correction`, { token: tok.T1, form: fileForm({ publier: 'true' }, [['files', 'corrige.pdf', 'CORRIGÉ SECRET']]) }); ok(r.status === 200 && r.data.correction_publiee, 'upload de la correction');
  r = await call('GET', `/api/homework/${HW.id}`, { token: S }); ok(r.data.correction_fichiers.length === 0 && r.data.correction_visible === false, "correction masquée avant la date de remise");
  const corrId = (await call('GET', `/api/homework/${HW.id}`, { token: tok.T1 })).data.correction_fichiers[0].id;
  r = await call('GET', `/api/files/${corrId}`, { token: S }); ok(r.status === 403, "téléchargement de la correction refusé avant la date de remise");
  r = await call('PUT', `/api/homework/${HW.id}`, { token: tok.T1, json: { date_remise: dt(-1) } }); ok(r.status === 200, "l'enseignant avance la date de remise (clôture)");
  r = await call('GET', `/api/homework/${HW.id}`, { token: S }); ok(r.data.correction_visible === true && r.data.correction_fichiers.length === 1, '✔ correction visible par l’élève après la date de remise');
  r = await call('GET', `/api/files/${corrId}`, { token: P1t }); ok(r.status === 200 && r.data._text.includes('CORRIGÉ'), 'le parent télécharge la correction');
  r = await call('GET', `/api/files/${corrId}`, { token: tok.P3 }); ok(r.status === 403, 'un étranger ne télécharge pas la correction');
  // dépôt tardif
  const HW2r = await call('POST', '/api/homework', { token: tok.T1, form: fileForm(hwBody({ titre: 'Devoir bientôt échu', date_remise: dt(0, 23) })) }); const HW2 = HW2r.data;
  await call('PUT', `/api/homework/${HW2.id}`, { token: tok.T1, json: { date_remise: dt(-1) } });
  r = await call('POST', `/api/homework/${HW2.id}/submissions`, { token: S, form: fileForm({}, [['files', 'tard.pdf', 'tard']]) }); ok(r.status === 201 && r.data.statut === 'en_retard', 'dépôt tardif accepté et marqué « en retard »', r.data);
  r = await call('POST', `/api/homework/${HW2.id}/submissions`, { token: S, form: fileForm({}, [['files', 'tard2.pdf', 'tard']]) }); ok(r.status === 403, 'remplacement impossible après la date de remise');
  // modification / suppression
  r = await call('PUT', `/api/homework/${HW.id}`, { token: tok.T2, json: { titre: 'Piraté' } }); ok(r.status === 403, "un autre enseignant ne peut pas modifier le devoir");
  r = await call('PUT', `/api/homework/${HW.id}`, { token: tok.T1, json: { titre: 'Exercices de soustraction (v2)' } }); ok(r.status === 200 && r.data.titre.endsWith('(v2)'), "modification du devoir");
  r = await call('DELETE', `/api/homework/${HW.id}`, { token: tok.T1 }); ok(r.status === 409 && r.data.needConfirm, 'suppression bloquée : des travaux sont déposés');
  r = await call('DELETE', `/api/homework/${HW.id}?confirm=true`, { token: tok.T1 }); ok(r.status === 200, 'suppression confirmée');
  r = await call('GET', '/api/homework', { token: S }); ok(!r.data.some(h => h.id === HW.id), 'devoir supprimé disparaît chez l’élève');
  const HW3 = (await call('POST', '/api/homework', { token: tok.T1, form: fileForm(hwBody({ titre: 'Devoir sans dépôt' })) })).data;
  r = await call('DELETE', `/api/homework/${HW3.id}`, { token: tok.T1 }); ok(r.status === 200, 'suppression directe sans dépôt');

  // ---------------------------------------------------------------- MESSAGERIE
  section('8. Messagerie : enseignant ↔ parent, administration, annonces');
  const msg = (token, fields, files = []) => call('POST', '/api/messages', { token, form: fileForm(fields, files) });
  r = await msg(tok.T1, { subject: 'Réunion', body: 'Bonjour', recipients: String(parent1.id) }); ok(r.status === 201 && r.data.status === 'sent', "l'enseignant envoie un message au parent de son élève", r.data);
  const M1 = r.data;
  r = await call('GET', '/api/messages?box=inbox', { token: P1t }); ok(r.data.some(m => m.id === M1.id && m.non_lu), '✔ le PARENT REÇOIT le message (non lu)', r.data);
  r = await call('GET', '/api/messages/unread-count', { token: P1t }); ok(r.data.count >= 1, 'compteur de non-lus');
  r = await call('GET', '/api/notifications', { token: P1t }); ok(r.data.items.some(n => n.type === 'message'), 'notification de nouveau message');
  r = await call('GET', `/api/messages/${M1.id}`, { token: P1t }); ok(r.status === 200 && r.data.body === 'Bonjour' && r.data.eleve === 'Yassine Gharbi', 'le parent lit le message (fil par élève)', r.data);
  r = await call('GET', '/api/messages?box=inbox', { token: P1t }); ok(r.data.find(m => m.id === M1.id).non_lu === false, 'message marqué comme lu');
  r = await call('GET', '/api/messages?box=sent', { token: tok.T1 }); ok(r.data.some(m => m.id === M1.id), 'visible dans les envoyés');
  r = await call('GET', `/api/messages/${M1.id}`, { token: tok.P3 }); ok(r.status === 404, 'un tiers ne peut pas lire le message');
  r = await call('GET', `/api/messages/${M1.id}`, { token: S }); ok(r.status === 404, "l'élève ne peut pas lire le message du parent");
  r = await msg(P1t, { subject: 'Re: Réunion', body: 'Merci, je serai là', recipients: String(T1.id), reply_to: M1.id }); ok(r.status === 201, 'le parent répond'); const M2 = r.data;
  r = await call('GET', `/api/messages/${M2.id}`, { token: tok.T1 }); ok(r.status === 200 && r.data.fil.length === 2, "l'enseignant reçoit la réponse dans le même fil", r.data.fil && r.data.fil.length);
  r = await msg(tok.T1, { subject: 'Hors périmètre', body: 'x', recipients: String(parent3.id) }); ok(r.status === 403, "l'enseignant ne peut pas écrire à un parent qui n'a pas d'élève dans ses classes");
  r = await msg(S, { subject: 'Salut prof', body: 'x', recipients: String(T1.id) }); ok(r.status === 403, "l'élève ne peut pas écrire à l'enseignant (RBAC)");
  r = await msg(S, { subject: 'Question', body: "Bonjour l'administration", recipients: String(ADM2.id) }); ok(r.status === 201, "l'élève écrit à l'administration");
  r = await msg(P1t, { subject: 'Entre parents', body: 'x', recipients: String(parent2.id) }); ok(r.status === 403, 'parent → parent interdit');
  r = await msg(A, { subject: 'Convocation', body: 'Merci de passer', recipients: `${parent1.id},${Y.id}` }); ok(r.status === 400 || r.status === 201 || r.status === 403, 'ids erronés traités');
  r = await msg(A, { subject: 'Info élève', body: 'Bonjour', recipients: String((await call('GET', `/api/students/${Y.id}`, { token: A })).data.compte_eleve.id) }); ok(r.status === 201, "l'administration écrit à un élève");
  r = await call('GET', '/api/messages?box=inbox', { token: S }); ok(r.data.some(m => m.subject === 'Info élève'), "l'élève reçoit le message de l'administration");
  r = await msg(A, { subject: 'Avec pièce jointe', body: 'Voir le fichier', recipients: String(parent1.id) }, [['files', 'note.pdf', 'PJ-CONTENU']]); ok(r.status === 201, 'message avec pièce jointe'); const M3 = r.data;
  const m3 = (await call('GET', `/api/messages/${M3.id}`, { token: P1t })).data;
  r = await call('GET', `/api/files/${m3.fichiers[0].id}`, { token: P1t }); ok(r.status === 200 && r.data._text.includes('PJ-CONTENU'), 'le parent télécharge la pièce jointe');
  r = await call('GET', `/api/files/${m3.fichiers[0].id}`, { token: tok.P3 }); ok(r.status === 403, 'pièce jointe protégée');
  // validation
  r = await msg(tok.T1, { subject: '', body: 'x', recipients: String(parent1.id) }); ok(r.status === 400 && r.data.fields.subject, 'objet obligatoire');
  r = await msg(tok.T1, { subject: 'Test', body: '', recipients: String(parent1.id) }); ok(r.status === 400 && r.data.fields.body, 'corps obligatoire');
  r = await msg(tok.T1, { subject: 'Test', body: 'x' }); ok(r.status === 400 && r.data.fields.recipients, 'destinataire obligatoire');
  r = await msg(tok.T1, { subject: 'Test', body: 'x', recipients: '99999' }); ok(r.status === 400, 'destinataire inexistant refusé');
  r = await msg(tok.T1, { subject: 'Test', body: 'x'.repeat(5001), recipients: String(parent1.id) }); ok(r.status === 400, 'message trop long refusé');
  // immuabilité
  r = await call('PUT', `/api/messages/${M1.id}`, { token: tok.T1, json: { body: 'modifié' } }); ok(r.status === 403 && /immuable/.test(r.data.error), '✔ message envoyé : modification interdite (immuable)');
  r = await call('DELETE', `/api/messages/${M1.id}`, { token: tok.T1 }); ok(r.status === 403 && /immuable/.test(r.data.error), '✔ message envoyé : suppression interdite pour l’expéditeur');
  r = await call('DELETE', `/api/messages/${M1.id}`, { token: P1t }); ok(r.status === 403, 'le destinataire ne peut pas supprimer (seulement masquer)');
  r = await call('POST', `/api/messages/${M1.id}/hide`, { token: tok.T1 }); ok(r.status === 403, "l'expéditeur ne peut pas masquer son envoi");
  r = await call('POST', `/api/messages/${M1.id}/hide`, { token: P1t }); ok(r.status === 200, 'le destinataire masque le message de sa boîte');
  r = await call('GET', '/api/messages?box=inbox', { token: P1t }); ok(!r.data.some(m => m.id === M1.id), 'masqué côté destinataire');
  r = await call('GET', '/api/messages?box=sent', { token: tok.T1 }); ok(r.data.some(m => m.id === M1.id), "copie de l'expéditeur intacte");
  // brouillons
  r = await msg(tok.T1, { subject: 'Brouillon', body: 'à finaliser', recipients: String(parent1.id), draft: 'true' }); ok(r.status === 201 && r.data.status === 'draft', 'enregistrement en brouillon'); const D = r.data;
  r = await call('GET', '/api/messages?box=inbox', { token: P1t }); ok(!r.data.some(m => m.id === D.id), 'brouillon invisible du destinataire');
  r = await call('GET', `/api/messages/${D.id}`, { token: P1t }); ok(r.status === 404, 'brouillon inaccessible au destinataire');
  r = await call('GET', '/api/messages?box=drafts', { token: tok.T1 }); ok(r.data.some(m => m.id === D.id), 'brouillon listé');
  r = await call('PUT', `/api/messages/${D.id}`, { token: tok.T1, json: { body: 'texte final' } }); ok(r.status === 200, 'brouillon modifiable');
  r = await call('PUT', `/api/messages/${D.id}`, { token: tok.T1, json: { draft: false } }); ok(r.status === 200 && r.data.status === 'sent', 'envoi du brouillon');
  r = await call('GET', `/api/messages/${D.id}`, { token: P1t }); ok(r.data.body === 'texte final', 'le destinataire reçoit la version finale');
  r = await msg(tok.T1, { subject: 'Brouillon 2', body: 'x', recipients: String(parent1.id), draft: 'true' }); const D2 = r.data;
  r = await call('DELETE', `/api/messages/${D2.id}`, { token: tok.T1 }); ok(r.status === 200, 'brouillon supprimable');
  // journal d'accès
  r = await call('GET', '/api/access-log', { token: A }); ok(r.status === 200 && r.data.length > 3 && r.data[0].utilisateur, "journalisation des accès à l'historique");
  r = await call('GET', '/api/access-log', { token: P1t }); ok(r.status === 403, 'journal réservé à l’admin');
  // annonces
  r = await call('POST', '/api/announcements', { token: A, json: { titre: 'Rentrée', corps: 'La rentrée aura lieu le 15 septembre', audience: 'parents' } }); ok(r.status === 201, "l'admin publie une annonce pour les parents"); const AN = r.data;
  r = await call('POST', '/api/announcements', { token: A, json: { titre: 'Réunion profs', corps: 'Réunion pédagogique mardi', audience: 'teachers' } }); ok(r.status === 201, 'annonce pour les enseignants'); const AN2 = r.data;
  r = await call('POST', '/api/announcements', { token: A, json: { titre: 'Ok', corps: 'x' } }); ok(r.status === 400, 'annonce trop courte refusée');
  r = await call('POST', '/api/announcements', { token: tok.T1, json: { titre: 'Pirate', corps: 'Annonce interdite', audience: 'all' } }); ok(r.status === 403, 'un enseignant ne publie pas d’annonce');
  r = await call('GET', '/api/announcements', { token: P1t }); ok(r.data.some(a => a.id === AN.id) && !r.data.some(a => a.id === AN2.id), 'annonces filtrées par audience (parent)');
  r = await call('GET', '/api/announcements', { token: tok.T1 }); ok(r.data.some(a => a.id === AN2.id) && !r.data.some(a => a.id === AN.id), 'annonces filtrées par audience (enseignant)');
  r = await call('GET', '/api/notifications', { token: P1t }); ok(r.data.items.some(n => n.type === 'announcement'), 'notification d’annonce');
  r = await call('PUT', `/api/announcements/${AN.id}`, { token: A, json: { titre: 'Modifié' } }); ok(r.status === 403 && /immuable/.test(r.data.error), '✔ annonce immuable : modification interdite');
  r = await call('DELETE', `/api/announcements/${AN.id}`, { token: A }); ok(r.status === 403, '✔ annonce immuable : suppression interdite');
  // notifications
  r = await call('GET', '/api/notifications', { token: P1t }); const nid = r.data.items[0].id;
  r = await call('POST', `/api/notifications/${nid}/read`, { token: P1t }); ok(r.status === 200, 'notification marquée lue');
  r = await call('POST', `/api/notifications/${nid}/read`, { token: tok.P3 }); ok(r.status === 404, "on ne lit pas la notification d'autrui");
  r = await call('POST', '/api/notifications/read-all', { token: P1t }); r = await call('GET', '/api/notifications', { token: P1t }); ok(r.data.unread === 0, 'tout marquer comme lu');

  // ---------------------------------------------------------------- NOTES
  section('9. Évaluations, notes, moyennes pondérées, bulletin PDF');
  const ev = (token, o) => call('POST', '/api/evaluations', { token, json: { classe_id: CE1.id, matiere_id: MATHS.id, titre: 'Contrôle 1', type: 'controle_continu', trimestre: 1, date: day(-3), bareme: 20, ...o } });
  r = await ev(tok.T1, { trimestre: 5 }); ok(r.status === 400 && r.data.fields.trimestre, 'trimestre invalide refusé');
  r = await ev(tok.T1, { type: 'devoir' }); ok(r.status === 400, "type d'évaluation invalide refusé");
  r = await ev(tok.T1, { bareme: 0 }); ok(r.status === 400, 'barème 0 refusé');
  r = await ev(tok.T2, {}); ok(r.status === 403, "enseignant non affecté refusé");
  r = await ev(P1t, {}); ok(r.status === 403, 'un parent ne crée pas d’évaluation');
  r = await ev(tok.T1, {}); ok(r.status === 201, 'création évaluation Maths'); const EV1 = r.data;
  r = await ev(tok.T1, { matiere_id: FR.id, titre: 'Dictée', type: 'examen_trimestriel' }); ok(r.status === 201, 'création évaluation Français'); const EV2 = r.data;
  r = await call('PUT', `/api/evaluations/${EV1.id}/notes`, { token: tok.T1, json: { notes: [{ student_id: Y.id, valeur: 25 }] } }); ok(r.status === 400, 'note > barème refusée');
  r = await call('PUT', `/api/evaluations/${EV1.id}/notes`, { token: tok.T1, json: { notes: [{ student_id: Y.id, valeur: -3 }] } }); ok(r.status === 400, 'note négative refusée');
  r = await call('PUT', `/api/evaluations/${EV1.id}/notes`, { token: tok.T1, json: { notes: [{ student_id: Y.id, valeur: 'bien' }] } }); ok(r.status === 400, 'note texte refusée');
  r = await call('PUT', `/api/evaluations/${EV1.id}/notes`, { token: tok.T1, json: { notes: [{ student_id: L.id, valeur: 10 }] } }); ok(r.status === 400, "élève hors classe refusé");
  r = await call('PUT', `/api/evaluations/${EV1.id}/notes`, { token: tok.T2, json: { notes: [{ student_id: Y.id, valeur: 10 }] } }); ok(r.status === 403, 'autre enseignant refusé');
  r = await call('PUT', `/api/evaluations/${EV1.id}/notes`, { token: tok.T1, json: { notes: [{ student_id: Y.id, valeur: 16, commentaire: 'Bravo' }, { student_id: O.id, valeur: '12,5' }] } }); ok(r.status === 200 && r.data.enregistrees === 2, 'saisie des notes (virgule décimale acceptée)', r.data);
  r = await call('PUT', `/api/evaluations/${EV2.id}/notes`, { token: tok.T1, json: { notes: [{ student_id: Y.id, valeur: 14 }] } }); ok(r.status === 200, 'notes Français');
  r = await call('GET', `/api/students/${Y.id}/grades`, { token: P1t }); ok(r.status === 200 && r.data.moyenne_generale === 15.2, '✔ moyenne générale pondérée = (16×3 + 14×2) / 5 = 15.2', r.data.moyenne_generale);
  ok(r.data.matieres.find(m => m.matiere === 'Mathématiques').moyenne === 16, 'moyenne par matière correcte');
  r = await call('GET', `/api/students/${Y.id}/grades`, { token: S }); ok(r.status === 200, "l'élève consulte ses notes");
  r = await call('GET', `/api/students/${Y.id}/grades`, { token: tok.P3 }); ok(r.status === 403, "un autre parent ne voit pas les notes");
  r = await call('GET', '/api/notifications', { token: P1t }); ok(r.data.items.some(n => n.type === 'note'), 'le parent est notifié de la note');
  r = await call('PUT', `/api/evaluations/${EV1.id}/notes`, { token: tok.T1, json: { notes: [{ student_id: Y.id, valeur: 18 }] } }); r = await call('GET', `/api/students/${Y.id}/grades?trimestre=1`, { token: A }); ok(r.data.matieres.find(m => m.matiere === 'Mathématiques').moyenne === 18, 'modification de note recalcule la moyenne');
  r = await call('GET', `/api/students/${Y.id}/grades?trimestre=2`, { token: A }); ok(r.data.moyenne_generale === null, 'trimestre sans note → pas de moyenne');
  r = await call('GET', `/api/students/${Y.id}/bulletin.pdf?trimestre=1`, { token: P1t }); ok(r.status === 200 && r.data._text.startsWith('%PDF'), '✔ bulletin PDF généré pour le parent');
  r = await call('GET', `/api/students/${Y.id}/bulletin.pdf`, { token: tok.P3 }); ok(r.status === 403, 'bulletin protégé');
  r = await call('GET', `/api/evaluations/${EV1.id}/notes`, { token: tok.T1 }); ok(r.data.eleves.length >= 2, "grille de saisie de l'enseignant");
  r = await call('DELETE', `/api/evaluations/${EV2.id}`, { token: tok.T1 }); ok(r.status === 409 && r.data.needConfirm, "suppression d'évaluation avec notes bloquée");
  r = await call('DELETE', `/api/evaluations/${EV2.id}?confirm=true`, { token: tok.T1 }); ok(r.status === 200, 'suppression confirmée');
  r = await call('GET', `/api/students/${Y.id}/grades`, { token: P1t }); ok(r.data.matieres.length === 1, "notes de l'évaluation supprimée exclues");

  // ---------------------------------------------------------------- ABSENCES
  section('10. Absences');
  r = await call('POST', '/api/absences', { token: tok.T1, json: { student_id: Y.id, date: day(-1), periode: 'matin' } }); ok(r.status === 201, "l'enseignant enregistre une absence"); const AB = r.data;
  r = await call('POST', '/api/absences', { token: tok.T1, json: { student_id: Y.id, date: day(-1), periode: 'matin' } }); ok(r.status === 409, 'absence en double refusée');
  r = await call('POST', '/api/absences', { token: tok.T1, json: { student_id: Y.id, date: day(5), periode: 'matin' } }); ok(r.status === 400, 'absence dans le futur refusée');
  r = await call('POST', '/api/absences', { token: tok.T1, json: { student_id: L.id, date: day(-1), periode: 'matin' } }); ok(r.status === 403, "pas d'absence pour un élève hors classe");
  r = await call('GET', '/api/notifications', { token: P1t }); ok(r.data.items.some(n => n.type === 'absence'), 'le parent est notifié de l’absence');
  r = await call('POST', `/api/absences/${AB.id}/justify`, { token: P1t, json: { texte: 'abc' } }); ok(r.status === 400, 'justification trop courte refusée');
  r = await call('POST', `/api/absences/${AB.id}/justify`, { token: P1t, json: { texte: 'Rendez-vous médical' } }); ok(r.status === 200, 'le parent justifie l’absence');
  r = await call('GET', `/api/absences?student_id=${Y.id}`, { token: P1t }); ok(r.data[0].justifiee === true, 'absence marquée justifiée');
  r = await call('POST', `/api/absences/${AB.id}/justify`, { token: tok.P3, json: { texte: 'Je suis un intrus' } }); ok(r.status === 403, "un autre parent ne justifie pas");

  // ---------------------------------------------------------------- FINANCES
  section('11. Paiements : solde, reçu PDF, message automatique au parent');
  const tarif = o => call('POST', '/api/tarifs', { token: tok.ACC, json: o });
  r = await tarif({ libelle: 'Inscription', type: 'inscription', montant: -10 }); ok(r.status === 400 && r.data.fields.montant, 'tarif négatif refusé');
  r = await tarif({ libelle: 'Inscription', type: 'inscription', montant: 'cent' }); ok(r.status === 400, 'tarif texte refusé');
  r = await tarif({ libelle: 'Inscription', type: 'inscription', montant: 100 }); ok(r.status === 201, 'création tarif inscription'); const TA = r.data;
  r = await tarif({ libelle: 'Scolarité', type: 'scolarite', montant: 900 }); ok(r.status === 201, 'création tarif scolarité');
  r = await call('POST', '/api/tarifs', { token: P1t, json: { libelle: 'Gratuit', type: 'tranche', montant: 1 } }); ok(r.status === 403, 'un parent ne crée pas de tarif');
  r = await call('GET', `/api/students/${Y.id}/balance`, { token: P1t }); ok(r.data.du === 1000 && r.data.paye === 0 && r.data.solde === 1000, 'solde initial = 1000');
  const pay = (o, t = tok.ACC) => call('POST', '/api/payments', { token: t, json: { student_id: Y.id, montant: 300, mode: 'especes', date_paiement: day(0), ...o } });
  r = await pay({ montant: 0 }); ok(r.status === 400 && r.data.fields.montant, 'montant 0 refusé');
  r = await pay({ montant: -50 }); ok(r.status === 400, 'montant négatif refusé');
  r = await pay({ montant: 'abc' }); ok(r.status === 400, 'montant texte refusé');
  r = await pay({ mode: 'bitcoin' }); ok(r.status === 400 && r.data.fields.mode, 'mode de paiement invalide refusé');
  r = await pay({ date_paiement: day(10) }); ok(r.status === 400, 'date de paiement future refusée');
  r = await pay({ student_id: 99999 }); ok(r.status === 404, 'élève inexistant refusé');
  r = await pay({ montant: 5000 }); ok(r.status === 409, 'paiement supérieur au solde refusé');
  r = await pay({}, P1t); ok(r.status === 403, 'un parent ne peut pas enregistrer de paiement');
  r = await pay({}, S); ok(r.status === 403, 'un élève ne peut pas enregistrer de paiement');
  r = await pay({ montant: 300, mode: 'virement', reference: 'VIR-123' }); ok(r.status === 201 && /^R-\d{4}-\d{6}$/.test(r.data.receipt_no), 'paiement enregistré avec n° de reçu', r.data);
  const PAY = r.data;
  ok(PAY.notification.envoyes === 1 && PAY.notification.solde === 700, '✔ message automatique envoyé, nouveau solde = 700', PAY.notification);
  r = await call('GET', '/api/messages?box=inbox', { token: P1t }); const pm = r.data.find(m => m.subject.includes('Paiement reçu'));
  ok(!!pm && pm.non_lu, '✔ le PARENT REÇOIT le message de paiement');
  r = await call('GET', `/api/messages/${pm.id}`, { token: P1t }); ok(/300\.00 DT/.test(r.data.body) && /700\.00 DT/.test(r.data.body) && /virement/i.test(r.data.body) && r.data.body.includes(`/api/payments/${PAY.id}/receipt`) && r.data.body.includes(day(0)), 'le message contient montant, date, mode, solde et lien du reçu', r.data.body);
  r = await call('GET', `/api/payments/${PAY.id}/receipt`, { token: P1t }); ok(r.status === 200 && r.data._text.startsWith('%PDF'), '✔ reçu PDF téléchargeable par le parent');
  r = await call('GET', `/api/payments/${PAY.id}/receipt`, { token: tok.P3 }); ok(r.status === 403, 'reçu protégé');
  r = await call('GET', `/api/payments/${PAY.id}/receipt`, { token: S }); ok(r.status === 403, "l'élève n'a pas accès aux reçus");
  r = await call('GET', '/api/delivery-log', { token: A }); ok(r.data.some(l => l.ref_type === 'payment' && l.statut === 'envoyé' && l.destinataire === 'parent1@test.tn'), "✔ envoi journalisé (date, destinataire, statut)");
  r = await call('GET', `/api/students/${Y.id}/balance`, { token: P1t }); ok(r.data.solde === 700 && r.data.paye === 300, 'solde mis à jour automatiquement');
  r = await call('GET', '/api/payments', { token: P1t }); ok(r.data.length === 1, 'le parent voit ses paiements');
  r = await call('GET', '/api/payments', { token: tok.P3 }); ok(r.data.length === 0, "un autre parent ne voit aucun paiement d'autrui");
  r = await call('GET', '/api/payments', { token: S }); ok(r.status === 403, "l'élève n'a pas accès aux paiements");
  r = await call('PUT', `/api/payments/${PAY.id}`, { token: tok.ACC, json: { montant: 350 } }); ok(r.status === 200 && r.data.montant === 350, 'modification de paiement');
  r = await call('PUT', `/api/payments/${PAY.id}`, { token: tok.ACC, json: { montant: 5000 } }); ok(r.status === 409, 'modification au-delà du solde refusée');
  r = await call('GET', '/api/finance/unpaid', { token: tok.ACC }); ok(r.data.some(x => x.student_id === Y.id && x.solde === 650), 'liste des impayés');
  r = await call('POST', '/api/finance/reminders', { token: tok.ACC, json: {} }); ok(r.status === 200 && r.data.relances_envoyees >= 1, 'relances automatiques envoyées', r.data);
  r = await call('GET', '/api/messages?box=inbox', { token: P1t }); ok(r.data.some(m => m.subject.startsWith('Rappel de paiement')), 'le parent reçoit la relance');
  r = await call('DELETE', `/api/payments/${PAY.id}`, { token: tok.ACC }); ok(r.status === 200, 'suppression (logique) du paiement');
  r = await call('GET', `/api/students/${Y.id}/balance`, { token: P1t }); ok(r.data.solde === 1000, 'solde recalculé après suppression');
  r = await call('GET', `/api/payments/${PAY.id}/receipt`, { token: P1t }); ok(r.status === 404, 'reçu d’un paiement supprimé introuvable');
  r = await call('POST', '/api/payments', { token: tok.ACC, json: { student_id: Z.id, montant: 10, mode: 'mobile_money', date_paiement: day(0) } }); ok(r.status === 201 && r.data.notification.envoyes === 0, 'paiement sans parent rattaché : journalisé en échec, pas de plantage');
  r = await call('GET', '/api/delivery-log', { token: A }); ok(r.data.some(l => /aucun parent/.test(l.statut)), "échec d'envoi journalisé");

  // ---------------------------------------------------------------- SUPPRESSIONS CONTRÔLÉES
  section('12. Suppressions contrôlées et journal des modifications');
  r = await slot({ classe_id: CE1.id, matiere_id: FR.id, teacher_id: T1.id, salle_id: S1.id, jour: 5, debut: '10:00', fin: '11:00' }); ok(r.status === 201, 'créneau avec salle (préparation)');
  r = await call('DELETE', `/api/matieres/${MATHS.id}`, { token: A }); ok(r.status === 409, 'matière utilisée : suppression impossible', r.data);
  r = await call('DELETE', `/api/salles/${S1.id}`, { token: A }); ok(r.status === 409, 'salle utilisée : suppression impossible');
  r = await call('DELETE', `/api/classes/${CE1.id}`, { token: A }); ok(r.status === 409 && r.data.needConfirm, 'classe avec élèves : suppression bloquée');
  const CE3 = (await call('POST', '/api/classes', { token: A, json: { niveau: 'CM1', section: 'Z', capacite: 1 } })).data;
  r = await call('DELETE', `/api/classes/${CE1.id}?reassign_to=${CE3.id}`, { token: A }); ok(r.status === 409, 'réaffectation refusée si la classe cible est trop petite', r.data);
  r = await call('DELETE', `/api/users/${T1.id}`, { token: A }); ok(r.status === 409 && r.data.needConfirm, 'enseignant affecté : suppression bloquée');
  r = await call('DELETE', `/api/users/${T1.id}?confirm=true`, { token: A }); ok(r.status === 200, 'suppression confirmée de l’enseignant');
  r = await login('salma@test.tn', PW); ok(r.status === 401, 'compte supprimé ne peut plus se connecter');
  r = await call('GET', '/api/auth/me', { token: tok.T1 }); ok(r.status === 401, 'jeton du compte supprimé invalidé');
  r = await call('DELETE', `/api/students/${Y.id}`, { token: A }); ok(r.status === 409 && r.data.needConfirm, 'élève avec historique : suppression bloquée');
  r = await call('DELETE', `/api/students/${Y.id}?confirm=true`, { token: A }); ok(r.status === 200, 'suppression logique confirmée');
  r = await login('yassine@test.tn', PW); ok(r.status === 401, 'compte élève supprimé avec le dossier');
  r = await call('GET', '/api/students', { token: P1t }); ok(r.data.length === 0, "l'élève supprimé disparaît des listes");
  const adminId = (await call('GET', '/api/auth/me', { token: A })).data.user.id;
  r = await call('DELETE', `/api/users/${adminId}`, { token: A }); ok(r.status === 409, 'on ne se supprime pas soi-même');
  r = await call('DELETE', `/api/users/${ADM2.id}`, { token: A }); ok(r.status === 200, 'suppression du 2e admin');
  r = await call('PUT', `/api/users/${adminId}`, { token: A, json: { actif: false } }); ok(r.status === 409, 'dernier administrateur protégé');
  r = await call('DELETE', `/api/classes/${CE2.id}?confirm=true`, { token: A }); ok(r.status === 200, 'suppression de classe confirmée');
  r = await call('GET', '/api/audit?limit=500', { token: A }); ok(r.status === 200 && r.data.some(a => a.action === 'update' && a.old_value && a.new_value && a.utilisateur), '✔ modifications journalisées (utilisateur, date, anciennes/nouvelles valeurs)');
  ok(r.data.some(a => a.entity === 'paiement' && a.action === 'create') && r.data.some(a => a.entity === 'devoir') && r.data.some(a => a.entity === 'note'), 'audit couvre paiements, devoirs, notes');
  r = await call('GET', '/api/audit', { token: P1t }); ok(r.status === 403, 'audit réservé à l’admin');
  r = await call('GET', '/api/stats', { token: A }); ok(r.status === 200 && r.data.eleves >= 1, 'statistiques du tableau de bord');
  r = await call('GET', '/api/nimporte-quoi', { token: A }); ok(r.status === 404, 'route inconnue → 404 JSON');
  r = await call('POST', '/api/auth/login', { json: undefined, form: undefined }); ok(r.status === 400, 'corps vide → 400 (pas de plantage)');
  const bad = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{pas du json' }); ok(bad.status === 400, 'JSON invalide → 400');
  r = await call('GET', '/api/users/abc', { token: A }); ok(r.status === 400, 'identifiant invalide → 400');
  r = await call('GET', '/api/classes?annee=2020-2021', { token: A }); ok(r.status === 200 && r.data.length === 0, 'historique par année scolaire (annee_scolaire)');
  r = await fetch(base + '/'); ok(r.status === 200 && (await r.text()).includes('<html'), "l'interface web est servie");

  // ---------------------------------------------------------------- MULTI-ÉTABLISSEMENT
  section('14. SaaS multi-établissement : isolation des données');
  r = await mkSchool('autre', 'École Autre', 'admin@autre.tn'); ok(r.status === 201, 'le super-admin crée un 2e établissement', r.data);
  r = await mkSchool('autre', 'Doublon', 'x@autre.tn'); ok(r.status === 409, 'identifiant d\'établissement en double refusé');
  r = await mkSchool('Mauvais Slug!', 'Bad', 'y@autre.tn'); ok(r.status === 400, 'identifiant invalide refusé', r.data);
  r = await mkSchool('plateforme', 'Réservé', 'z@autre.tn'); ok(r.status >= 400 && r.status < 500, 'identifiant réservé refusé', r.status);
  r = await call('POST', '/api/platform/schools', { token: SA, json: { nom: '1234', ville: 'X', admin_nom: 'a', admin_prenom: 'b', admin_email: 'pasunmail', admin_password: 'x' } }); ok(r.status === 400, 'création d\'établissement : saisie invalide refusée');
  r = await call('POST', '/api/platform/schools', { token: A, json: { nom: 'Pirate', admin_email: 'p@p.tn' } }); ok(r.status === 403 || r.status === 401, 'un administrateur d\'établissement ne gère pas les établissements', r.status);
  r = await call('GET', '/api/platform/schools', { token: SA }); ok(r.status === 200 && r.data.length >= 2, 'liste des établissements (super-admin)');
  r = await call('GET', '/api/schools'); ok(r.status === 200 && r.data.some(s => s.slug === 'autre') && !JSON.stringify(r.data).includes('@'), 'liste publique des établissements (sans donnée sensible)');
  r = await call('GET', '/api/users', { token: SA }); ok(r.status === 403 || r.status === 401, 'le super-admin n\'accède pas aux données d\'un établissement', r.status);
  r = await login('admin@test.tn', 'Admin@1234'); const A1 = r.data.token;
  r = await call('POST', '/api/auth/login', { json: { school: 'autre', email: 'admin@test.tn', password: 'Admin@1234' } }); ok(r.status === 401, 'un compte d\'une école ne se connecte pas dans une autre', r.status);
  r = await call('POST', '/api/auth/login', { json: { school: 'inconnue', email: 'admin@test.tn', password: 'Admin@1234' } }); ok(r.status >= 400 && r.status < 500, 'établissement inconnu refusé', r.status);
  r = await call('POST', '/api/auth/login', { json: { school: 'autre', email: 'admin@autre.tn', password: 'Admin@1234' } }); ok(r.status === 200, 'admin de l\'école « autre » se connecte');
  const A2 = r.data.token;
  r = await call('GET', '/api/users', { token: A2 }); ok(r.status === 200 && r.data.length === 1 && r.data[0].email === 'admin@autre.tn', 'l\'école « autre » ne voit que ses propres utilisateurs', r.data.length);
  r = await call('GET', '/api/students', { token: A2 }); ok(r.status === 200 && r.data.length === 0, 'aucun élève de l\'école test visible dans « autre »');
  r = await call('GET', '/api/students', { token: A1 }); const someStu = r.data[0];
  r = await call('GET', `/api/students/${someStu.id}`, { token: A2 }); ok(r.status === 404 || r.status === 403, 'accès à un élève d\'une autre école impossible', r.status);
  r = await call('POST', '/api/auth/register', { json: { school: 'autre', nom: 'Gharbi', prenom: 'Mohamed', email: 'parent1@test.tn', telephone: '98123456', password: PW, consent: true } }); ok(r.status === 201 || r.status === 200, 'même e-mail utilisable dans deux écoles différentes', r.data);
  r = await call('POST', '/api/auth/register', { json: { nom: 'Gharbi', prenom: 'Mohamed', email: 'parent1@test.tn', telephone: '98123456', password: PW, consent: true, school: 'test' } }); ok(r.status === 409, 'doublon d\'e-mail refusé au sein d\'une même école');
  r = await call('GET', '/api/files/1', { token: A2 }); ok(r.status !== 200, 'fichiers cloisonnés par établissement', r.status);

  section('15. Établissement désactivé / réactivé');
  const sid = (await call('GET', '/api/platform/schools', { token: SA })).data.find(s => s.slug === 'autre').id;
  r = await call('PUT', `/api/platform/schools/${sid}`, { token: SA, json: { actif: false } }); ok(r.status === 200, 'désactivation de l\'établissement');
  r = await call('POST', '/api/auth/login', { json: { school: 'autre', email: 'admin@autre.tn', password: 'Admin@1234' } }); ok(r.status === 403 || r.status === 401, 'connexion refusée si l\'établissement est désactivé', r.status);
  r = await call('GET', '/api/users', { token: A2 }); ok(r.status === 401 || r.status === 403, 'jeton existant refusé après désactivation', r.status);
  r = await call('GET', '/api/schools'); ok(!r.data.some(s => s.slug === 'autre'), 'établissement désactivé absent de la liste publique');
  r = await call('PUT', `/api/platform/schools/${sid}`, { token: SA, json: { actif: true } }); ok(r.status === 200, 'réactivation');
  r = await call('POST', '/api/auth/login', { json: { school: 'autre', email: 'admin@autre.tn', password: 'Admin@1234' } }); ok(r.status === 200, 'connexion de nouveau possible');
  const A2b = r.data.token;

  section('16. Rôle Directeur : droits en lecture, aucune écriture');
  r = await call('POST', '/api/users', { token: A1, json: { role: 'director', nom: 'Mansouri', prenom: 'Sonia', email: 'directeur@test.tn', password: PW } }); ok(r.status === 201, 'l\'admin crée un compte Directeur', r.data);
  r = await login('directeur@test.tn', PW); ok(r.status === 200 && r.data.user.role === 'director', 'le directeur se connecte');
  const DIR = r.data.token;
  r = await call('GET', '/api/students', { token: DIR }); ok(r.status === 200 && r.data.length >= 1, 'le directeur consulte les élèves');
  r = await call('GET', '/api/classes', { token: DIR }); ok(r.status === 200, 'le directeur consulte les classes');
  r = await call('GET', '/api/payments', { token: DIR }); ok(r.status === 200, 'le directeur consulte les paiements');
  r = await call('GET', '/api/stats', { token: DIR }); ok(r.status === 200, 'le directeur consulte les statistiques');
  r = await call('POST', '/api/classes', { token: DIR, json: { niveau: 'CP', section: 'Z', capacite: 10 } }); ok(r.status === 403, 'le directeur ne crée pas de classe');
  r = await call('POST', '/api/users', { token: DIR, json: { role: 'teacher', nom: 'Xx', prenom: 'Yy', email: 'x@y.tn', password: PW } }); ok(r.status === 403, 'le directeur ne crée pas de compte');
  r = await call('POST', '/api/payments', { token: DIR, json: { student_id: someStu.id, montant: 10, mode: 'especes', date_paiement: day(0) } }); ok(r.status === 403, 'le directeur n\'enregistre pas de paiement');
  r = await call('POST', '/api/announcements', { token: DIR, json: { titre: 'Mot du directeur', corps: 'Bonne semaine à tous.', audience: 'all' } }); ok(r.status === 201, 'le directeur publie une annonce', r.data);

  section('17. Module BI : accès, exactitude des indicateurs, école vide');
  r = await call('POST', '/api/users', { token: A1, json: { role: 'teacher', nom: 'Bakkar', prenom: 'Amel', email: 'prof.bi@test.tn', password: PW } }); ok(r.status === 201, 'enseignant de test pour la BI');
  const TBI = (await login('prof.bi@test.tn', PW)).data.token;
  const bi = (p, t) => call('GET', '/api/bi/' + p, { token: t });
  for (const p of ['overview', 'finance', 'pedagogy', 'absences', 'risks', 'years']) {
    r = await bi(p, DIR); ok(r.status === 200, `BI /${p} accessible au directeur`, r.status);
    r = await bi(p, A1); ok(r.status === 200, `BI /${p} accessible à l'administrateur`, r.status);
    r = await bi(p, TBI); ok(r.status === 403, `BI /${p} refusé à l'enseignant`, r.status);
    r = await bi(p, tok.ACC); ok(r.status === 403, `BI /${p} refusé au comptable`, r.status);
    r = await bi(p, P1t); ok(r.status === 403, `BI /${p} refusé au parent`, r.status);
    r = await bi(p, undefined); ok(r.status === 401, `BI /${p} refusé sans connexion`, r.status);
  }
  r = await bi('overview', A1); const ov = r.data;
  const nbStu = (await call('GET', '/api/students', { token: A1 })).data.length;
  ok(ov.totaux.eleves === nbStu, 'BI : effectif total = nombre d\'élèves', [ov.totaux.eleves, nbStu]);
  ok(ov.classes.every(c => c.taux_remplissage === Math.round(c.effectif / c.capacite * 1000) / 10), 'BI : taux de remplissage = effectif / capacité');
  const clsFull = ov.classes.find(c => c.effectif / c.capacite >= 0.9);
  ok(!clsFull || ov.alertes.surchargees.some(c => c.classe === clsFull.classe), 'BI : classe ≥ 90 % signalée surchargée');
  r = await bi('finance', A1); const fi = r.data;
  const pays = (await call('GET', '/api/payments', { token: A1 })).data;
  const sumPay = Math.round(pays.reduce((a, p) => a + p.montant, 0) * 100) / 100;
  ok(Math.abs(fi.encaisse - sumPay) < 0.01, 'BI : encaissé = somme des paiements', [fi.encaisse, sumPay]);
  ok(Math.abs(fi.attendu - fi.encaisse - fi.restant) < 0.01 || fi.restant === 0, 'BI : restant = attendu − encaissé', fi);
  ok(fi.taux_recouvrement >= 0 && fi.taux_recouvrement <= 100.01, 'BI : taux de recouvrement entre 0 et 100');
  ok(Array.isArray(fi.prevision.mois) && fi.prevision.mois.length === 3, 'BI : prévision de recettes sur 3 mois');
  r = await bi('pedagogy', A1); ok(r.data.moyenne_etablissement === null || (r.data.moyenne_etablissement >= 0 && r.data.moyenne_etablissement <= 20), 'BI : moyenne d\'établissement entre 0 et 20');
  ok(Math.abs(r.data.taux_reussite + r.data.taux_echec - 100) < 0.2 || r.data.eleves_notes === 0, 'BI : réussite + échec = 100 %');
  r = await bi('absences', A1); ok(r.data.taux_absenteisme >= 0 && r.data.taux_absenteisme <= 100, 'BI : taux d\'absentéisme valide');
  r = await bi('risks', A1); ok(Array.isArray(r.data.eleves) && r.data.eleves.every(e => e.score >= 0 && ['faible', 'moyen', 'élevé'].includes(e.niveau)), 'BI : scores de risque valides', r.data.eleves[0]);
  r = await call('POST', '/api/bi/risks/alerts', { token: DIR }); ok(r.status === 200 && r.data.ok, 'BI : envoi des alertes de risque');
  r = await call('POST', '/api/bi/risks/alerts', { token: TBI }); ok(r.status === 403, 'BI : alertes interdites à l\'enseignant');
  for (const p of ['overview', 'finance', 'pedagogy', 'absences', 'risks']) {
    r = await bi(p, A2b); ok(r.status === 200, `BI /${p} sur une école vide : pas d'erreur`, r.status);
  }
  r = await bi('overview', A2b); ok(r.data.totaux.eleves === 0, 'BI : école vide → 0 élève (aucune fuite de l\'autre école)');
  r = await bi('finance', A2b); ok(r.data.attendu === 0 && r.data.encaisse === 0, 'BI : finances d\'une école vide à zéro');

  // ---- anti-bruteforce (en dernier pour ne pas bloquer les autres tests)
  section('13. Protection contre la force brute');
  let last; for (let i = 0; i < 9; i++) last = await login('parent3@test.tn', 'mauvais' + i);
  ok(last.status === 429, 'blocage après trop de tentatives échouées');

  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n══════════════════════════════════════════\n  ${pass} tests réussis, ${fail} échec(s)\n══════════════════════════════════════════`);
  if (fail) { console.log('Échecs :\n - ' + failures.join('\n - ')); process.exit(1); }
  process.exit(0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(2); });
