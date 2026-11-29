// Test navigateur (Playwright) : parcours de toutes les pages par rôle + scénarios clés via l'interface.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const SHOTS = process.env.SHOTS || '';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecole-ui-'));
const PORT = 3200 + Math.floor(Math.random() * 500);
let pass = 0, fail = 0; const fails = [];
const ok = (c, n, x) => { if (c) pass++; else { fail++; fails.push(n); console.log('   ✗ ' + n + (x ? ' → ' + x : '')); } };

(async () => {
  const srv = spawn('node', ['server.js'], { env: { ...process.env, DATA_DIR: dir, PORT, SEED_DEMO: '1' }, stdio: 'ignore' });
  for (let i = 0; i < 40; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) break; } catch { /* attente */ } await new Promise(r => setTimeout(r, 250)); }
  const browser = await chromium.launch();
  const base = `http://127.0.0.1:${PORT}`;
  const problems = [];
  async function session(label) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    page.on('pageerror', e => problems.push(`[${label}] pageerror: ${e.message}`));
    page.on('console', m => { if (m.type() === 'error' && !/status of (4\d\d)/.test(m.text())) problems.push(`[${label}] console: ${m.text()}`); });
    page.on('response', r => { if (r.status() >= 500) problems.push(`[${label}] HTTP ${r.status()} ${r.url()}`); });
    return page;
  }
  const schoolOf = email => (/@plateforme\.tn$/.test(email) ? 'plateforme' : /@ibnkhaldoun\.tn$/.test(email) ? 'ibn-khaldoun' : 'oliviers');
  const chooseSchool = async (page, school) => { await page.waitForSelector('#f_school'); await page.selectOption('#f_school', school); await page.waitForSelector('#f_email'); };
  const login = async (page, email, pw, school) => {
    await page.goto(base + '/#/dashboard');
    await page.waitForSelector('#f_school');
    await chooseSchool(page, school || schoolOf(email));
    await page.fill('#f_email', email); await page.fill('#f_password', pw);
    await page.click('button[type=submit]');
    await page.waitForSelector('#nav');
  };
  const toast = async page => (await page.waitForSelector('.toast', { timeout: 5000 })).textContent();
  // attend qu'un toast correspondant apparaisse (évite de lire un ancien toast)
  const toastIs = async (page, re) => {
    try { await page.waitForFunction(src => [...document.querySelectorAll('.toast')].some(t => new RegExp(src).test(t.textContent)), re.source, { timeout: 6000 }); return true; }
    catch { const all = await page.$$eval('.toast', t => t.map(x => x.textContent)); const fe = await page.$$eval('.form-error:not([hidden]), .field-error:not(:empty)', t => t.map(x => x.textContent)); console.log('      toasts=', JSON.stringify(all), 'erreurs=', JSON.stringify(fe)); return false; }
  };

  // ------- 1. parcours de toutes les pages de chaque rôle
  console.log('\n▶ Parcours de toutes les pages par rôle');
  const roles = [['admin@oliviers.tn', 'Demo@1234', 'admin'], ['directeur@oliviers.tn', 'Demo@1234', 'director'], ['prof@oliviers.tn', 'Demo@1234', 'teacher'], ['parent@oliviers.tn', 'Demo@1234', 'parent'], ['eleve@oliviers.tn', 'Demo@1234', 'student'], ['compta@oliviers.tn', 'Demo@1234', 'accountant'],
    ['admin@ibnkhaldoun.tn', 'Demo@1234', 'admin-ibn'], ['directeur@ibnkhaldoun.tn', 'Demo@1234', 'director-ibn'], ['super@plateforme.tn', 'Super@1234', 'superadmin']];
  for (const [e, p, role] of roles) {
    const page = await session(role);
    await login(page, e, p);
    const links = await page.$$eval('#nav a', as => as.map(a => [a.dataset.k, a.textContent]));
    for (const [k] of links.concat([['profil', '']])) {
      await page.goto(`${base}/#/${k}`); await page.waitForTimeout(/^bi/.test(k) ? 700 : 350);
      const err = await page.$('#view p.form-error');
      ok(!err, `${role}: page ${k} s'affiche sans erreur`, err && await err.textContent());
      const txt = (await page.textContent('#view')).trim();
      ok(txt.length > 20, `${role}: page ${k} non vide`);
      if (SHOTS && ['dashboard', 'ecoles'].includes(k)) await page.screenshot({ path: `${SHOTS}/${role}-${k}.png` });
    }
    await page.context().close();
  }

  // ------- 2. contrôle de saisie dans l'interface
  console.log('\n▶ Contrôle de saisie dans les formulaires');
  {
    const page = await session('saisie');
    await page.goto(base + '/'); await chooseSchool(page, 'oliviers');
    await page.click('text=Créer un compte parent');
    await page.fill('#f_nom', '12345'); await page.fill('#f_prenom', 'A'); await page.fill('#f_email', 'pas-un-email'); await page.fill('#f_telephone', 'abc'); await page.fill('#f_password', 'court');
    await page.click('button[type=submit]');
    const errs = await page.$$eval('.field-error', els => els.map(e => e.textContent).filter(Boolean));
    ok(errs.length >= 6, 'erreurs affichées pour nom/prénom/email/téléphone/mot de passe/consentement', JSON.stringify(errs));
    ok(errs.some(e => /Nom invalide/.test(e)), 'nom numérique refusé');
    ok(errs.some(e => /E-mail invalide/.test(e)), 'e-mail invalide refusé');
    ok(errs.some(e => /8 caractères/.test(e)), 'mot de passe trop court refusé');
    ok(errs.some(e => /cochée/.test(e)), 'consentement obligatoire');
    // inscription valide
    await page.fill('#f_nom', 'Haddad'); await page.fill('#f_prenom', 'Amel'); await page.fill('#f_email', 'amel@test.tn'); await page.fill('#f_telephone', '55 123 456'); await page.fill('#f_password', 'Secret@123'); await page.check('#f_consent');
    await page.click('button[type=submit]'); await page.waitForSelector('#nav');
    ok((await page.textContent('.who')).includes('Amel Haddad'), 'inscription parent réussie puis connexion automatique');
    await page.click('text=Déconnexion'); await page.waitForSelector('#f_email');
    ok((await page.inputValue('#f_school')) === 'oliviers', "l'établissement choisi est mémorisé après déconnexion");
    await page.fill('#f_email', 'amel@test.tn'); await page.fill('#f_password', 'faux'); await page.click('button[type=submit]');
    await page.waitForSelector('.form-error:not([hidden])');
    ok(/incorrect/.test(await page.textContent('.form-error:not([hidden])')), 'mauvais mot de passe : message clair');
    await page.fill('#f_password', 'Secret@123'); await page.click('button[type=submit]'); await page.waitForSelector('#nav');
    ok(true, 'reconnexion OK');
    // pré-inscription invalide puis valide
    await page.goto(base + '/#/preinscrire'); await page.waitForSelector('#f_nom');
    await page.fill('#f_nom', 'Haddad2'); await page.fill('#f_prenom', 'Lina'); await page.fill('#f_date_naissance', '2020-05-01'); await page.selectOption('#f_sexe', 'F');
    await page.click('button[type=submit]');
    ok(/Nom/.test(await page.textContent('#f_nom ~ .field-error').catch(() => '') || await page.textContent('.field-error:not(:empty)')), 'nom enfant avec chiffre refusé');
    await page.fill('#f_nom', 'Haddad'); await page.click('button[type=submit]');
    ok(await toastIs(page, /Demande envoyée/), 'pré-inscription envoyée');
    await page.context().close();
  }

  // ------- 3. scénario : enseignant publie un devoir → élève et parent le voient
  console.log('\n▶ Scénario devoirs : enseignant → élève → note');
  const tp = await session('prof'); await login(tp, 'prof@oliviers.tn', 'Demo@1234');
  await tp.goto(base + '/#/devoirs'); await tp.click('text=+ Publier un devoir'); await tp.waitForSelector('#f_titre');
  await tp.click('.modal button[type=submit]');
  ok((await tp.$$eval('.modal .field-error', e => e.map(x => x.textContent).filter(Boolean))).length >= 3, 'formulaire devoir : champs obligatoires signalés');
  await tp.selectOption('#f_aff', { index: 1 }); await tp.fill('#f_titre', 'Problèmes de géométrie'); await tp.fill('#f_description', 'Exercices 3 et 4 page 40');
  const d = new Date(Date.now() + 2 * 864e5); const pad = n => String(n).padStart(2, '0');
  await tp.fill('#f_date_remise', `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T17:30`);
  fs.writeFileSync(path.join(dir, 'consigne.pdf'), 'consigne');
  await tp.setInputFiles('#f_files', path.join(dir, 'consigne.pdf'));
  await tp.click('.modal button[type=submit]');
  ok(await toastIs(tp, /Devoir publié/), 'devoir publié par l’enseignant');

  const sp = await session('eleve'); await login(sp, 'eleve@oliviers.tn', 'Demo@1234');
  await sp.goto(base + '/#/devoirs'); await sp.waitForSelector('text=Problèmes de géométrie');
  ok(true, '✔ l’élève voit le devoir publié par l’enseignant');
  await sp.click('text=Problèmes de géométrie'); await sp.waitForSelector('text=Mon travail');
  ok(await sp.$('text=consigne.pdf') !== null, "l'élève voit la pièce jointe de la consigne");
  await sp.click('button[type=submit]');
  ok(/Mon travail.*obligatoire|obligatoire/.test(await sp.textContent('#view .field-error:not(:empty)')), 'dépôt sans fichier refusé');
  fs.writeFileSync(path.join(dir, 'reponse.txt'), 'ma réponse');
  await sp.setInputFiles('#f_files', path.join(dir, 'reponse.txt')); await sp.fill('#f_commentaire', 'Voici mon travail');
  await sp.click('button[type=submit]');
  ok(await toastIs(sp, /Travail déposé/), "l'élève dépose son travail");

  const pp = await session('parent'); await login(pp, 'parent@oliviers.tn', 'Demo@1234');
  await pp.goto(base + '/#/devoirs'); await pp.waitForSelector('text=Problèmes de géométrie');
  ok(true, '✔ le parent voit le devoir de son enfant');
  await pp.click('text=Problèmes de géométrie'); await pp.click('text=Marquer comme vu'); ok(await toastIs(pp, /vu/), 'le parent marque « vu »');

  await tp.goto(base + '/#/devoirs'); await tp.click('text=Problèmes de géométrie'); await tp.waitForSelector('text=Travaux remis');
  await tp.click('text=Yassine Trabelsi >> xpath=../.. >> text=Noter');
  await tp.fill('#f_note', '25'); await tp.click('.modal button[type=submit]');
  ok(/Note.*≤ 20/.test(await tp.textContent('.modal .field-error:not(:empty)')), 'note > barème refusée dans le formulaire');
  await tp.fill('#f_note', '18'); await tp.fill('#f_commentaire', 'Excellent'); await tp.click('.modal button[type=submit]');
  ok(await toastIs(tp, /Note enregistrée/), "l'enseignant note le travail");
  await sp.goto(base + '/#/devoirs'); await sp.waitForSelector('text=18/20');
  ok(true, "l'élève voit sa note 18/20");
  await pp.goto(base + '/#/devoirs'); await pp.waitForSelector('text=18/20'); ok(true, 'le parent voit la note 18/20');

  // ------- 4. scénario : enseignant → message → parent
  console.log('\n▶ Scénario messagerie : enseignant → parent');
  await tp.goto(base + '/#/messages'); await tp.click('text=✉ Nouveau message'); await tp.waitForSelector('#f_recipients');
  await tp.click('.modal button[type=submit]');
  ok((await tp.$$eval('.modal .field-error', e => e.map(x => x.textContent).filter(Boolean))).length >= 3, 'message vide : champs obligatoires signalés');
  const opts = await tp.$$eval('#f_recipients option', o => o.map(x => x.textContent));
  ok(opts.some(o => /Trabelsi.*parent de.*Yassine/.test(o)), "l'enseignant peut choisir le parent de son élève", JSON.stringify(opts.slice(0, 5)));
  ok(opts.length < 40, 'contacts limités (parents de ses élèves, pas tous les parents de l\'école)', String(opts.length));
  await tp.selectOption('#f_recipients', { label: opts.find(o => /Trabelsi.*Yassine/.test(o)) });
  await tp.fill('#f_subject', 'Réunion parents-professeurs'); await tp.fill('#f_body', 'Bonjour, la réunion aura lieu jeudi à 17h.');
  await tp.click('.modal button[type=submit]');
  ok(await toastIs(tp, /Message envoyé/), "l'enseignant envoie le message");
  await pp.goto(base + '/#/messages'); await pp.waitForSelector('text=Réunion parents-professeurs');
  ok(true, '✔ le PARENT REÇOIT le message dans sa boîte de réception');
  ok(await pp.$('.badge.info:has-text("Nouveau")') !== null, 'message marqué « Nouveau »');
  await pp.click('text=Réunion parents-professeurs'); await pp.waitForSelector('.card .pre:has-text("jeudi à 17h")');
  ok(true, 'le parent lit le message');
  await pp.click('text=↩ Répondre'); await pp.waitForSelector('#f_body'); await pp.fill('#f_body', 'Merci, je serai présent.'); await pp.click('.modal button[type=submit]');
  ok(await toastIs(pp, /Message envoyé/), 'le parent répond');
  await pp.waitForSelector('.card .pre:has-text("je serai présent")');
  await tp.goto(base + '/#/dashboard'); await tp.goto(base + '/#/messages'); await tp.waitForTimeout(800); if (!(await tp.$('text=Re: Réunion parents-professeurs'))) { console.log('      VUE ENSEIGNANT:', (await tp.textContent('#view')).replace(/\s+/g,' ').slice(0,600)); console.log('      VUE PARENT:', (await pp.textContent('#view')).replace(/\s+/g,' ').slice(0,600)); } await tp.waitForSelector('text=Re: Réunion parents-professeurs'); ok(true, "l'enseignant reçoit la réponse");
  // immuabilité visible côté API
  console.log('      TP:', (await tp.textContent('#view')).replace(/\s+/g,' ').slice(0,300)); await tp.click('.tab:has-text("Envoy")'); await tp.waitForSelector('#view td:has-text("Réunion parents-professeurs")');

  // ------- 5. comptable : paiement → message au parent
  console.log('\n▶ Scénario paiement : comptable → parent');
  const cp = await session('compta'); await login(cp, 'compta@oliviers.tn', 'Demo@1234');
  await cp.goto(base + '/#/finance'); await cp.waitForSelector('#f_montant');
  await cp.click('button[type=submit]');
  ok((await cp.$$eval('.field-error', e => e.map(x => x.textContent).filter(Boolean))).length >= 3, 'paiement vide : champs obligatoires signalés');
  await cp.selectOption('#f_student_id', { label: (await cp.$$eval('#f_student_id option', o => o.map(x => x.textContent))).find(t => /Yassine Trabelsi/.test(t)) });
  await cp.fill('#f_montant', '-5'); await cp.selectOption('#f_mode', 'virement'); await cp.click('button[type=submit]');
  ok(/montant/i.test(await cp.textContent('#f_montant ~ .field-error')), 'montant négatif refusé');
  await cp.fill('#f_montant', '250'); await cp.click('button[type=submit]');
  ok(await toastIs(cp, /Paiement enregistré.*message envoyé au parent.*514\.44 DT/), 'paiement enregistré, message envoyé, solde 514.44 DT');
  await pp.goto(base + '/#/messages'); await pp.waitForSelector('text=Paiement reçu');
  ok(true, '✔ le PARENT REÇOIT le message de paiement');
  await pp.click('text=Paiement reçu'); await pp.waitForSelector('text=514.44 DT'); ok(true, 'le message affiche le nouveau solde');
  const [dl] = await Promise.all([pp.waitForEvent('download'), pp.goto(base + '/#/paiements').then(() => pp.click('text=📄 PDF'))]);
  ok(/recu-R-/.test(dl.suggestedFilename()), 'reçu PDF téléchargé : ' + dl.suggestedFilename());

  // ------- 6. admin : création de tous les types de comptes
  console.log('\n▶ Admin : création de comptes via l’interface');
  const ap = await session('admin2'); await login(ap, 'admin@oliviers.tn', 'Demo@1234');
  await ap.goto(base + '/#/users');
  for (const [role, nom, prenom, email] of [['teacher', 'Zouari', 'Nadia', 'nadia@test.tn'], ['parent', 'Kefi', 'Ali', 'ali@test.tn'], ['accountant', 'Riahi', 'Sami', 'sami@test.tn'], ['admin', 'Chebbi', 'Rim', 'rim@test.tn'], ['student', 'Kefi', 'Sara', 'sara@test.tn']]) {
    await ap.click('text=+ Créer un compte'); await ap.waitForSelector('#f_role');
    await ap.selectOption('#f_role', role); await ap.fill('#f_nom', nom); await ap.fill('#f_prenom', prenom); await ap.fill('#f_email', email); await ap.fill('#f_password', 'Compte@123');
    await ap.click('.modal button[type=submit]'); ok(await toastIs(ap, /Compte créé/), `compte ${role} créé`);
    await ap.waitForSelector('.modal', { state: 'detached' }); await ap.waitForTimeout(250);
    await ap.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
  }
  await ap.click('text=+ Créer un compte'); await ap.waitForSelector('#f_role');
  await ap.selectOption('#f_role', 'teacher'); await ap.fill('#f_nom', 'X1'); await ap.fill('#f_prenom', 'Y'); await ap.fill('#f_email', 'mauvais@'); await ap.fill('#f_password', 'abc');
  await ap.click('.modal button[type=submit]');
  const e2 = await ap.$$eval('.modal .field-error', e => e.map(x => x.textContent).filter(Boolean));
  ok(e2.length >= 3, 'création de compte : nom/prénom/e-mail/mot de passe invalides refusés', JSON.stringify(e2));
  await ap.click('.modal .icon');
  for (const em of ['nadia@test.tn', 'ali@test.tn', 'sami@test.tn', 'rim@test.tn', 'sara@test.tn']) {
    const c = await session('check'); await login(c, em, 'Compte@123', 'oliviers'); ok(true, `${em} se connecte`); await c.context().close();
  }

  // ------- 7. multi-établissement : écran de connexion, isolation, boutons de démo
  console.log('\n▶ Multi-établissement : connexion et isolation');
  {
    const page = await session('multi');
    await page.goto(base + '/'); await page.waitForSelector('#f_school');
    const options = await page.$$eval('#f_school option', o => o.map(x => x.textContent));
    ok(options.some(o => /Oliviers/.test(o)) && options.some(o => /Ibn Khaldoun/.test(o)), "le sélecteur liste les deux établissements", JSON.stringify(options));
    ok(options.some(o => /Plateforme/.test(o)), "option « Plateforme (super-administrateur) » présente");
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/login.png` });
    // parent d'une école refusé dans l'autre
    await chooseSchool(page, 'ibn-khaldoun');
    await page.fill('#f_email', 'parent@oliviers.tn'); await page.fill('#f_password', 'Demo@1234'); await page.click('button[type=submit]');
    await page.waitForSelector('.form-error:not([hidden])');
    ok(/incorrect/.test(await page.textContent('.form-error:not([hidden])')), "un parent d'Oliviers ne peut pas se connecter à Ibn Khaldoun");
    ok(await page.$('#nav') === null, 'aucune session ouverte après refus');
    // boutons de démonstration de l'école choisie
    await page.click('.demo button:has-text("Directeur")'); await page.waitForSelector('#nav');
    ok(/Ibn Khaldoun/.test(await page.textContent('.brand')), "bouton de démo « Directeur » : en-tête = École Ibn Khaldoun");
    ok(/Directeur/.test(await page.textContent('.who')), 'rôle affiché : Directeur');
    await page.click('text=Déconnexion'); await page.waitForSelector('#f_school');
    await chooseSchool(page, 'oliviers');
    await page.click('.demo button:has-text("Super-administrateur")'); await page.waitForSelector('#nav');
    ok(/Super-administrateur/.test(await page.textContent('.who')), 'bouton de démo « Super-administrateur »');
    await page.context().close();
  }

  // ------- 8. directeur : pilotage BI
  console.log('\n▶ Directeur : tableaux de bord décisionnels');
  const dp = await session('directeur'); await login(dp, 'directeur@oliviers.tn', 'Demo@1234');
  {
    const menu = await dp.$$eval('#nav a', as => as.map(a => a.textContent));
    ok(menu.some(m => /Pilotage/.test(m)) && menu.some(m => /Risques/.test(m)), 'menu Directeur : entrées BI', JSON.stringify(menu));
    ok(!menu.some(m => /Comptes|Matières|Salles|Affectations/.test(m)), 'le directeur n\'a pas les menus d\'administration');
    const charts = async () => dp.$$eval('canvas', cs => cs.filter(c => c.width > 50 && c.height > 50).length);
    const visit = async (hash, min, label) => {
      await dp.goto(`${base}/#/${hash}`); await dp.waitForSelector('#view canvas', { timeout: 8000 }).catch(() => {}); await dp.waitForTimeout(900);
      ok(!(await dp.$('#view p.form-error')), `${label} : s'affiche sans erreur`);
      ok((await charts()) >= min, `${label} : ≥ ${min} graphiques dessinés`, String(await charts()));
    };
    await visit('bi', 4, 'BI vue générale');
    const txt = (await dp.textContent('#view')).replace(/\s+/g, ' ');
    ok(/Recommandations automatiques/.test(txt) && /surchargée/.test(txt) && /sous-remplie/.test(txt), 'vue générale : recommandations + classes surchargée / sous-remplie');
    ok(/Prévision 20\d\d-20\d\d : \d+ élèves/.test(txt), "vue générale : prévision d'effectif");
    if (SHOTS) await dp.screenshot({ path: `${SHOTS}/bi-general.png`, fullPage: true });
    await visit('bi/finance', 4, 'BI finances');
    ok(/Élèves en retard de paiement \(\d+\)/.test(await dp.textContent('#view')), 'finances : tableau des impayés');
    if (SHOTS) await dp.screenshot({ path: `${SHOTS}/bi-finance.png`, fullPage: true });
    await visit('bi/pedagogie', 4, 'BI pédagogie');
    ok(await dp.$('#view table.heat') !== null, 'pédagogie : carte de chaleur classes × matières');
    await visit('bi/absences', 3, 'BI absences');
    ok(/Coefficient de corrélation/.test(await dp.textContent('#view')), 'absences : lien absences / résultats interprété');
    await dp.goto(`${base}/#/bi/risques`); await dp.waitForSelector('#view table tbody tr'); 
    const nRows = await dp.$$eval('#view table tbody tr', r => r.length);
    ok(nRows >= 3, 'risques : élèves à risque listés', String(nRows));
    ok(/Moyenne .*< 10/.test(await dp.textContent('#view')), 'risques : facteurs expliqués');
    await dp.click('.tab:has-text("Risque élevé")'); await dp.waitForTimeout(200);
    const high = await dp.$$eval('#view table tbody tr .badge', b => b.map(x => x.textContent));
    ok(high.length > 0 && high.every(x => x === 'élevé'), 'risques : filtre « risque élevé »', JSON.stringify(high));
    if (SHOTS) await dp.screenshot({ path: `${SHOTS}/bi-risques.png`, fullPage: true });
    await dp.click('button:has-text("Envoyer les alertes")'); await dp.click('.modal button:has-text("Envoyer")');
    ok(await toastIs(dp, /Alertes envoyées/), 'alertes envoyées à la direction et aux titulaires');
    // consultation seule
    await dp.goto(base + '/#/eleves'); await dp.waitForSelector('#view table');
    ok(!(await dp.$('button:has-text("Inscrire")')) && !(await dp.$('button:has-text("Supprimer")')), 'élèves : consultation seule pour le directeur');
    await dp.goto(base + '/#/classes'); await dp.waitForSelector('#view table');
    ok(!(await dp.$('button:has-text("+ Nouveau")')), 'classes : consultation seule pour le directeur');
    await dp.goto(base + '/#/finance'); await dp.waitForSelector('#view table');
    ok(!(await dp.$('#f_montant')), "finances : pas de saisie de paiement pour le directeur");
    // le directeur peut publier une annonce
    await dp.goto(base + '/#/annonces'); await dp.waitForSelector('#f_titre');
    await dp.fill('#f_titre', 'Fête de fin de trimestre'); await dp.fill('#f_corps', 'Chers parents, la fête aura lieu vendredi.'); await dp.click('button[type=submit]');
    ok(await toastIs(dp, /Annonce publiée/), 'le directeur publie une annonce');
  }
  await pp.goto(base + '/#/annonces'); await pp.waitForSelector('text=Fête de fin de trimestre'); ok(true, '✔ le PARENT voit l’annonce du directeur');

  // ------- 9. super-administrateur : gestion des établissements
  console.log('\n▶ Super-administrateur : établissements');
  const sa = await session('superadmin'); await login(sa, 'super@plateforme.tn', 'Super@1234');
  {
    const menu = await sa.$$eval('#nav a', as => as.map(a => a.textContent));
    ok(menu.length === 1 && /Établissements/.test(menu[0]), 'menu super-admin : une seule entrée', JSON.stringify(menu));
    await sa.waitForSelector('#view table tbody tr');
    const names = await sa.$$eval('#view table tbody tr', r => r.map(x => x.textContent));
    ok(names.length >= 2 && names.some(n => /Oliviers/.test(n)) && names.some(n => /Ibn Khaldoun/.test(n)), 'la liste montre les 2 établissements de démo', String(names.length));
    ok(/Sousse6\d/.test(names.find(n => /Oliviers/.test(n))), "statistiques d'élèves affichées", names.find(n => /Oliviers/.test(n)));
    if (SHOTS) await sa.screenshot({ path: `${SHOTS}/superadmin-ecoles.png`, fullPage: true });
    await sa.click('text=+ Nouvel établissement'); await sa.waitForSelector('#f_admin_email');
    await sa.click('.modal button[type=submit]');
    ok((await sa.$$eval('.modal .field-error', e => e.map(x => x.textContent).filter(Boolean))).length >= 4, 'création établissement : champs obligatoires signalés');
    await sa.fill('#f_nom', 'École Test Ui'); await sa.fill('#f_ville', 'Monastir'); await sa.fill('#f_slug', 'oliviers');
    await sa.fill('#f_admin_nom', '1234'); await sa.fill('#f_admin_prenom', 'Salma'); await sa.fill('#f_admin_email', 'admin@testui.tn'); await sa.fill('#f_admin_password', 'Temp@1234');
    await sa.click('.modal button[type=submit]');
    ok(/nom|Nom/.test((await sa.$$eval('.modal .field-error', e => e.map(x => x.textContent).filter(Boolean))).join(' ')), "nom d'administrateur numérique refusé");
    await sa.fill('#f_admin_nom', 'Gharbi'); await sa.click('.modal button[type=submit]');
    await sa.waitForSelector('.modal .field-error:not(:empty), .modal .form-error:not([hidden])');
    ok(/déjà utilisé/.test(await sa.textContent('.modal')), 'identifiant déjà utilisé : erreur serveur affichée sur le champ');
    await sa.fill('#f_slug', 'test-ui'); await sa.click('.modal button[type=submit]');
    ok(await toastIs(sa, /créé/), 'établissement créé');
    await sa.waitForSelector('#view tr:has-text("École Test Ui")');
    // le nouvel établissement fonctionne (base vide) puis est désactivé
    const np = await session('nouveau'); await login(np, 'admin@testui.tn', 'Temp@1234', 'test-ui');
    ok(/École Test Ui/.test(await np.textContent('.brand')), 'le nouvel administrateur se connecte à son établissement vide');
    await np.goto(base + '/#/bi'); await np.waitForTimeout(700);
    ok(!(await np.$('#view p.form-error')) && /Aucune classe/.test(await np.textContent('#view')), 'BI sur établissement vide : message explicite, pas d\'erreur');
    await np.goto(base + '/#/eleves'); await np.waitForSelector('#view table, #view .empty');
    ok(/Aucun/.test(await np.textContent('#view')) || (await np.$$('#view tbody tr')).length === 0, "le nouvel établissement ne voit aucun élève des autres écoles");
    await sa.click('#view tr:has-text("École Test Ui") button:has-text("Désactiver")'); await sa.click('.modal button:has-text("Désactiver")');
    ok(await toastIs(sa, /désactivé/), 'établissement désactivé');
    const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ school: 'test-ui', email: 'admin@testui.tn', password: 'Temp@1234' }) });
    ok(r.status >= 400 && r.status < 500, "connexion refusée pour un établissement désactivé", String(r.status));
    await np.goto(base + '/#/dashboard'); await np.waitForTimeout(600);
    await sa.click('#view tr:has-text("École Test Ui") button:has-text("Activer")');
    ok(await toastIs(sa, /activé/), 'établissement réactivé');
    await np.context().close();
  }

  // ------- 10. mobile
  console.log('\n▶ Affichage mobile');
  const mctx = await browser.newContext({ viewport: { width: 390, height: 800 } }); const mp = await mctx.newPage();
  await mp.goto(base + '/'); await chooseSchool(mp, 'oliviers');
  const wide = await mp.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
  ok(!wide, 'pas de défilement horizontal sur mobile (connexion)');
  await mp.fill('#f_email', 'parent@oliviers.tn'); await mp.fill('#f_password', 'Demo@1234'); await mp.click('button[type=submit]'); await mp.waitForSelector('#nav', { state: 'attached' });
  await mp.click('.burger'); ok(await mp.isVisible('#nav a'), 'menu burger fonctionne');
  await mp.click('#nav a[data-k="dashboard"]').catch(() => {});
  if (SHOTS) { await mp.screenshot({ path: `${SHOTS}/mobile-menu.png` }); await tp.goto(base + '/#/devoirs'); await tp.waitForTimeout(400); await tp.screenshot({ path: `${SHOTS}/teacher-devoirs.png` }); }

  await browser.close(); srv.kill();
  fs.rmSync(dir, { recursive: true, force: true });
  ok(problems.length === 0, 'aucune erreur JavaScript ni réponse 5xx pendant tout le parcours', problems.slice(0, 5).join(' | '));
  console.log(`\n══════════════════════════════════════════\n  UI : ${pass} vérifications réussies, ${fail} échec(s)\n══════════════════════════════════════════`);
  if (fail) console.log('Échecs :\n - ' + fails.join('\n - '));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(2); });
