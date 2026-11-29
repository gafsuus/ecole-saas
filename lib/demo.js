/* Données de démonstration : deux établissements indépendants, avec un compte pour chaque profil
   et un historique riche (2 années scolaires) pour alimenter les tableaux de bord décisionnels.
   Données 100 % fictives. Générateur déterministe (graine fixe) ; dates relatives à aujourd'hui. */
const bcrypt = require('bcryptjs');
const { db, platform, runInTenant, openTenant } = require('./db');
const { provisionSchool } = require('./schools');
const { currentYear } = require('./util');

const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'Demo@1234';

const SCHOOLS = [
  {
    slug: 'oliviers', nom: 'École Les Oliviers', ville: 'Sousse', domain: 'oliviers.tn', seed: 11, cap: 14,
    classes: [['CP', 'A', 13], ['CE1', 'A', 12], ['CE2', 'A', 11], ['CE2', 'B', 10], ['CM1', 'A', 11], ['CM2', 'A', 6]],
    abilityMean: 12.8, absRate: 1.0, lateRate: 0.16, noneRate: 0.05, ins: 60, sc: [780, 820, 860, 900, 940],
    famille: 'Trabelsi', admin: ['Ben Salah', 'Karim'], directeur: ['Mansouri', 'Sonia'], compta: ['Gharbi', 'Hichem'],
  },
  {
    slug: 'ibn-khaldoun', nom: 'École Ibn Khaldoun', ville: 'Tunis', domain: 'ibnkhaldoun.tn', seed: 29, cap: 12,
    classes: [['CP', 'A', 11], ['CE1', 'A', 11], ['CE2', 'A', 9], ['CM1', 'A', 8], ['CM2', 'A', 5]],
    abilityMean: 11.4, absRate: 1.8, lateRate: 0.28, noneRate: 0.09, ins: 50, sc: [650, 690, 730, 770, 810],
    famille: 'Jebali', admin: ['Khelifi', 'Rania'], directeur: ['Hamdi', 'Mourad'], compta: ['Ayari', 'Leila'],
  },
];

const NIV = ['CP', 'CE1', 'CE2', 'CM1', 'CM2'];
const BOYS = ['Mohamed', 'Ahmed', 'Youssef', 'Amine', 'Omar', 'Adam', 'Iyed', 'Mehdi', 'Bilel', 'Aymen', 'Rayen', 'Zied', 'Hamza', 'Wassim', 'Nour', 'Sami', 'Walid', 'Firas'];
const GIRLS = ['Yasmine', 'Sarra', 'Mariem', 'Aya', 'Nour', 'Rim', 'Ines', 'Salma', 'Emna', 'Jihen', 'Fatma', 'Eya', 'Cyrine', 'Hiba', 'Molka', 'Amal', 'Syrine', 'Ghofrane'];
const SURN = ['Ben Ali', 'Hammami', 'Bouzid', 'Chaabane', 'Dridi', 'Ferchichi', 'Gharsallah', 'Haddad', 'Jlassi', 'Kacem', 'Laabidi', 'Mejri', 'Naceur', 'Oueslati', 'Rezgui', 'Sassi', 'Tlili', 'Zouari', 'Belhadj', 'Cherif', 'Agrebi', 'Bouaziz', 'Karray', 'Maaloul'];
const PFN_M = ['Slim', 'Fathi', 'Anis', 'Chokri', 'Nabil', 'Lotfi', 'Ridha', 'Hatem', 'Tarek', 'Moez'];
const PFN_F = ['Samia', 'Houda', 'Najet', 'Sihem', 'Imen', 'Dorra', 'Nadia', 'Wided', 'Olfa', 'Hela'];
const TEACH_F = ['Amel', 'Rim', 'Nadia', 'Soumaya', 'Manel', 'Hajer', 'Wafa'];
const TEACH_S = ['Bakkar', 'Dhaouadi', 'Ghannouchi', 'Kefi', 'Lahmar', 'Msakni', 'Selmi'];
const MATIERES = [['Arabe', 3], ['Français', 3], ['Mathématiques', 3], ['Éveil scientifique', 2], ['Anglais', 2], ['Éducation artistique', 1]];
const MOTIFS = ['Maladie', 'Rendez-vous médical', 'Raison familiale', 'Mariage dans la famille', 'Grippe'];

function rng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const r2 = n => Math.round(n * 100) / 100;
const q = n => Math.round(n * 4) / 4;

function seedSchool(cfg) {
  const R = rng(cfg.seed);
  const pick = a => a[Math.floor(R() * a.length)];
  const gauss = () => Math.sqrt(-2 * Math.log(1 - R())) * Math.cos(2 * Math.PI * R());
  const today = new Date(); today.setHours(12, 0, 0, 0);
  const todayIso = iso(today);
  const cur = currentYear(), Y0 = parseInt(cur);
  const prev = `${Y0 - 1}-${Y0}`;
  const hash = bcrypt.hashSync(DEMO_PASSWORD, 10);
  const D = cfg.domain;

  provisionSchool({ slug: cfg.slug, nom: cfg.nom, ville: cfg.ville, admin: { nom: cfg.admin[0], prenom: cfg.admin[1], email: `admin@${D}`, password: DEMO_PASSWORD } });

  runInTenant(openTenant(cfg.slug), () => {
    db.exec('BEGIN');
    const addUser = (role, nom, prenom, email, tel) => db.prepare('INSERT INTO users(role,nom,prenom,email,password_hash,telephone,consent_at) VALUES(?,?,?,?,?,?,?)')
      .run(role, nom, prenom, email, hash, tel || null, new Date().toISOString().slice(0, 19)).lastInsertRowid;
    const phone = () => `${pick(['2', '5', '9'])}${Math.floor(1000000 + R() * 8999999)}`;

    // ---- personnel ----
    addUser('director', cfg.directeur[0], cfg.directeur[1], `directeur@${D}`, phone());
    const comptaId = addUser('accountant', cfg.compta[0], cfg.compta[1], `compta@${D}`, phone());
    const adminId = db.prepare("SELECT id FROM users WHERE role='admin'").get().id;
    const teachers = cfg.classes.map((_, i) => addUser('teacher', TEACH_S[i % TEACH_S.length], TEACH_F[i % TEACH_F.length], `${i === 2 ? 'prof' : i === 0 ? 'prof3' : 'prof' + (i + 1)}@${D}`, phone()));
    const anglaisId = addUser('teacher', 'Karoui', 'Mouna', `anglais@${D}`, phone());

    // ---- matières ----
    const mat = {};
    MATIERES.forEach(([n, c]) => { mat[n] = db.prepare('INSERT INTO matieres(nom,coefficient,niveau) VALUES(?,?,?)').run(n, c, 'Tous').lastInsertRowid; });
    const matNames = MATIERES.map(m => m[0]);
    const teacherFor = (ti, name) => (name === 'Anglais' ? anglaisId : teachers[ti]);

    // ---- classes courantes ----
    const cls = cfg.classes.map(([niveau, section, eff], i) => ({
      i, niveau, section, eff, ni: NIV.indexOf(niveau), teacher: teachers[i],
      id: db.prepare('INSERT INTO classes(niveau,section,capacite,annee_scolaire,teacher_id) VALUES(?,?,?,?,?)').run(niveau, section, cfg.cap, cur, teachers[i]).lastInsertRowid,
    }));
    const prevCls = {}; // clé niveau+section → classe année précédente (créée à la demande)
    const getPrevClass = (ni, section, ti) => {
      const key = NIV[ni] + section;
      if (!prevCls[key]) prevCls[key] = { ti, id: db.prepare('INSERT INTO classes(niveau,section,capacite,annee_scolaire,teacher_id) VALUES(?,?,?,?,?)').run(NIV[ni], section, cfg.cap, prev, teachers[ti]).lastInsertRowid };
      return prevCls[key];
    };

    // ---- affectations, salles, emploi du temps ----
    const salleIds = cls.map(c => db.prepare('INSERT INTO salles(nom,capacite) VALUES(?,?)').run(`Salle ${c.i + 1}`, cfg.cap + 4).lastInsertRowid);
    db.prepare('INSERT INTO salles(nom,capacite) VALUES(?,?)').run('Salle de sport', 40);
    const slotsT = [['08:00', '09:00'], ['09:00', '10:00'], ['10:15', '11:15'], ['11:15', '12:15']];
    cls.forEach(c => {
      matNames.forEach(m => db.prepare('INSERT OR IGNORE INTO assignments(teacher_id,matiere_id,classe_id) VALUES(?,?,?)').run(teacherFor(c.i, m), mat[m], c.id));
      const anglais = c.i < 5
        ? [[1 + c.i, '11:15'], [1 + ((c.i + 2) % 5), '08:00']]
        : [[1, '10:15'], [4, '09:00']];
      const taken = new Set(anglais.map(([j, d]) => `${j}${d}`));
      const rest = [];
      ['Arabe', 'Arabe', 'Arabe', 'Arabe', 'Arabe', 'Français', 'Français', 'Français', 'Français', 'Français', 'Mathématiques', 'Mathématiques', 'Mathématiques', 'Mathématiques', 'Éveil scientifique', 'Éveil scientifique', 'Éducation artistique', 'Éducation artistique'].forEach(x => rest.push(x));
      let k = c.i % rest.length;
      const ins = db.prepare('INSERT INTO timetable(classe_id,matiere_id,teacher_id,salle_id,jour,debut,fin,annee_scolaire) VALUES(?,?,?,?,?,?,?,?)');
      anglais.forEach(([j, d]) => { const s = slotsT.find(s => s[0] === d) || [d, `${pad(parseInt(d) + 1)}${d.slice(2)}`]; ins.run(c.id, mat['Anglais'], anglaisId, salleIds[c.i], j, s[0], s[1], cur); });
      for (let j = 1; j <= 5; j++) for (const s of slotsT) {
        if (taken.has(`${j}${s[0]}`)) continue;
        const m = rest[k++ % rest.length];
        ins.run(c.id, mat[m], teachers[c.i], salleIds[c.i], j, s[0], s[1], cur);
      }
    });

    // ---- tarifs ----
    const tarif = { [cur]: {}, [prev]: {} };
    [[cur, 1], [prev, 0.96]].forEach(([y, f]) => {
      tarif[y].ins = db.prepare('INSERT INTO tarifs(annee_scolaire,libelle,type,montant,niveau) VALUES(?,?,?,?,?)').run(y, "Frais d'inscription", 'inscription', r2(cfg.ins * f), null).lastInsertRowid;
      tarif[y].insAmt = r2(cfg.ins * f);
      tarif[y].sc = NIV.map((n, i) => ({ id: db.prepare('INSERT INTO tarifs(annee_scolaire,libelle,type,montant,niveau) VALUES(?,?,?,?,?)').run(y, `Scolarité ${n}`, 'scolarite', r2(cfg.sc[i] * f), n).lastInsertRowid, amt: r2(cfg.sc[i] * f) }));
    });

    // ---- élèves & familles ----
    const students = []; const families = []; let famN = 0;
    const birth = ni => { const y = Y0 - 6 - ni - (R() < 0.15 ? 1 : 0); return `${y}-${pad(1 + Math.floor(R() * 12))}-${pad(1 + Math.floor(R() * 28))}`; };
    const newFamily = (surname) => {
      const f = { surname, kids: [] };
      famN++;
      const mother = R() < 0.6;
      f.id = addUser('parent', surname, mother ? pick(PFN_F) : pick(PFN_M), `parent${famN}@${D}`, phone());
      families.push(f); return f;
    };
    const addStudent = (c, o) => {
      const sexe = o.sexe || (R() < 0.5 ? 'M' : 'F');
      const prenom = o.prenom || pick(sexe === 'M' ? BOYS : GIRLS);
      const fam = o.family || (R() < 0.18 && families.length > 3 ? pick(families.slice(3)) : newFamily(o.nom || pick(SURN)));
      const nom = fam.surname;
      let entree = `${Y0 - c.ni}-${Y0 - c.ni + 1}`;
      if (c.ni > 0 && R() < 0.15) { const y = Y0 - Math.floor(R() * c.ni); entree = `${y}-${y + 1}`; }
      let userId = null;
      if (o.account) userId = addUser('student', nom, prenom, o.account, null);
      const id = db.prepare('INSERT INTO students(user_id,nom,prenom,date_naissance,sexe,adresse,classe_id,annee_entree) VALUES(?,?,?,?,?,?,?,?)')
        .run(userId, nom, prenom, birth(c.ni), sexe, `${Math.floor(1 + R() * 90)} rue de la République, ${cfg.ville}`, c.id, entree).lastInsertRowid;
      db.prepare('INSERT INTO student_parents(student_id,parent_id) VALUES(?,?)').run(id, fam.id);
      fam.kids.push(id);
      const hasPrev = c.ni > 0 && parseInt(entree) <= Y0 - 1;
      const s = {
        id, c, fam, nom, prenom, hasPrev, entree,
        ability: Math.max(5, Math.min(18.5, cfg.abilityMean + gauss() * 2.4 + (o.abilityAdj || 0))),
        trend: o.trend != null ? o.trend : (R() < 0.08 ? -0.8 : R() < 0.2 ? 0.25 : 0),
        pay: o.pay || (R() < cfg.noneRate ? 'none' : R() < cfg.lateRate + cfg.noneRate ? 'late' : R() < 0.08 ? 'full' : 'good'),
        abs: o.abs != null ? o.abs : Math.max(0, Math.round(cfg.absRate * 3 * (-Math.log(1 - R() * 0.97)))),
        off: matNames.map(() => gauss() * 1.2),
      };
      students.push(s); return s;
    };

    const famDemo = newFamily(cfg.famille);
    db.prepare('UPDATE users SET email=?,prenom=? WHERE id=?').run(`parent@${D}`, 'Samia', famDemo.id);
    famN--; // parent@ n'occupe pas de numéro
    const forced = [];
    cls.forEach(c => {
      for (let k = 0; k < c.eff; k++) {
        if (c.i === 2 && k === 0) forced.push(addStudent(c, { family: famDemo, prenom: 'Yassine', sexe: 'M', account: `eleve@${D}`, abilityAdj: 1.2, trend: 0.3, pay: 'late', abs: 3 }));
        else if (c.i === 0 && k === 0) forced.push(addStudent(c, { family: famDemo, prenom: 'Lina', sexe: 'F', abilityAdj: 0.5, pay: 'late', abs: 2 }));
        else addStudent(c, {});
      }
    });
    // élèves à risque (scénario « alerte précoce »)
    const candidates = students.filter(s => s.c.ni >= 1 && s.hasPrev && !forced.includes(s));
    for (let k = 0; k < 4 && candidates.length; k++) {
      const s = candidates.splice(Math.floor(R() * candidates.length), 1)[0];
      Object.assign(s, { ability: 14, trend: -2.2, pay: 'none', abs: 34 + 2 * k, noJust: true });
    }
    const weak = candidates.splice(Math.floor(R() * candidates.length), 1)[0];
    if (weak) Object.assign(weak, { ability: 9, trend: 0, pay: 'late', abs: 4 });

    // ---- évaluations et notes ----
    const evalDates = (ys, t) => (t === 1 ? [[ys, 10, 14], [ys, 11, 18]] : t === 2 ? [[ys + 1, 1, 20], [ys + 1, 3, 3]] : [[ys + 1, 4, 21], [ys + 1, 5, 26]]);
    const insEval = db.prepare('INSERT INTO evaluations(classe_id,matiere_id,teacher_id,titre,type,trimestre,date,bareme,annee_scolaire) VALUES(?,?,?,?,?,?,?,?,?)');
    const insNote = db.prepare('INSERT INTO notes(evaluation_id,student_id,valeur) VALUES(?,?,?)');
    const genGrades = (classId, ti, ys, yearLabel, group, offset) => {
      for (let t = 1; t <= 3; t++) {
        evalDates(ys, t).forEach(([yy, mm, dd], k) => {
          const date = `${yy}-${pad(mm)}-${pad(dd)}`;
          if (date > todayIso) return;
          matNames.forEach((m, mi) => {
            const bareme = (k === 0 && mi % 2 === 1) ? 10 : 20;
            const type = k === 0 ? 'controle_continu' : (yearLabel === prev ? 'examen_trimestriel' : 'controle_continu');
            const eid = insEval.run(classId, mat[m], teacherFor(ti, m), `${k === 0 ? 'Contrôle' : 'Devoir de synthèse'} ${t}.${k + 1} — ${m}`, type, t, date, bareme, yearLabel).lastInsertRowid;
            group.forEach(s => {
              if (R() < 0.02) return; // élève absent à l'évaluation
              const idx = offset + (t - 1);
              const v = Math.max(0, Math.min(20, s.ability + s.off[mi] + s.trend * idx + gauss() * 1.4));
              insNote.run(eid, s.id, q(v * bareme / 20));
            });
          });
        });
      }
    };
    // année courante
    cls.forEach(c => genGrades(c.id, c.i, Y0, cur, students.filter(s => s.c === c), 3));
    // année précédente (élèves dans leur classe de l'an passé)
    const prevGroups = new Map();
    students.filter(s => s.hasPrev).forEach(s => {
      const secs = cls.filter(x => x.ni === s.c.ni - 1).map(x => x.section);
      const pool = secs.length ? secs : ['A'];
      s.prevSection = pool[(s.id + s.c.ni) % pool.length];
      const key = `${s.c.ni - 1}${s.prevSection}`;
      if (!prevGroups.has(key)) prevGroups.set(key, { ni: s.c.ni - 1, sec: s.prevSection, list: [] });
      prevGroups.get(key).list.push(s);
    });
    prevGroups.forEach(g => {
      const pc = getPrevClass(g.ni, g.sec, g.ni % teachers.length);
      genGrades(pc.id, pc.ti, Y0 - 1, prev, g.list, 0);
    });

    // ---- paiements ----
    const insPay = db.prepare('INSERT INTO payments(student_id,tarif_id,montant,mode,date_paiement,annee_scolaire,reference,created_by) VALUES(?,?,?,?,?,?,?,?)');
    const pay = (s, tid, amt, date, year) => {
      if (amt <= 0 || date > todayIso) return 0;
      const mode = pick(['especes', 'especes', 'virement', 'mobile_money']);
      const id = insPay.run(s.id, tid, r2(amt), mode, date, year, mode === 'virement' ? `VIR-${Math.floor(10000 + R() * 89999)}` : null, comptaId).lastInsertRowid;
      db.prepare('UPDATE payments SET receipt_no=? WHERE id=?').run(`R-${year.slice(0, 4)}-${String(id).padStart(6, '0')}`, id);
      return amt;
    };
    const monthsElapsed = Math.max(1, (today.getFullYear() - Y0) * 12 + today.getMonth() - 8 + 1); // sept = 1
    students.forEach(s => {
      const t = tarif[cur], sc = t.sc[s.c.ni];
      // année courante
      if (s.pay !== 'none') {
        pay(s, t.ins, t.insAmt, `${Y0}-09-${pad(2 + Math.floor(R() * 12))}`, cur);
        const part = r2(sc.amt / 9);
        const months = s.pay === 'full' ? 9 : s.pay === 'late' ? 1 : Math.max(3, monthsElapsed);
        let left = sc.amt;
        for (let m = 0; m < Math.min(months, 9); m++) {
          const mm = ((8 + m) % 12) + 1, yy = mm >= 9 ? Y0 : Y0 + 1;
          let amt = s.pay === 'full' && m === 0 ? sc.amt : part;
          if (s.pay === 'full' && m > 0) break;
          amt = Math.min(amt, left); left -= amt;
          pay(s, sc.id, amt, `${yy}-${pad(mm)}-${pad(3 + Math.floor(R() * 20))}`, cur);
        }
      }
      // année précédente (même niveau tarifaire que la classe actuelle, cohérent avec le calcul du solde)
      if (s.hasPrev) {
        const tp = tarif[prev], sp = tp.sc[s.c.ni];
        const ok = R() < 0.9;
        pay(s, tp.ins, tp.insAmt, `${Y0 - 1}-09-${pad(3 + Math.floor(R() * 10))}`, prev);
        const part = r2(sp.amt / 9), nm = ok ? 9 : 5 + Math.floor(R() * 3);
        let left = sp.amt;
        for (let m = 0; m < nm; m++) {
          const mm = ((8 + m) % 12) + 1, yy = mm >= 9 ? Y0 - 1 : Y0;
          const amt = Math.min(part, left); left -= amt;
          pay(s, sp.id, amt, `${yy}-${pad(mm)}-${pad(4 + Math.floor(R() * 18))}`, prev);
        }
      }
    });

    // ---- absences ----
    const insAbs = db.prepare('INSERT INTO absences(student_id,date,periode,motif,justification,justifiee,created_by,annee_scolaire) VALUES(?,?,?,?,?,?,?,?)');
    const schoolDays = (from, to) => { const out = []; for (let d = new Date(from); d <= to; d.setDate(d.getDate() + 1)) { const w = d.getDay(); if (w >= 1 && w <= 5) out.push(iso(d)); } return out; };
    const curDays = schoolDays(new Date(Y0, 8, 15), today);
    const prevDays = schoolDays(new Date(Y0 - 1, 8, 15), new Date(Y0, 5, 15));
    const progress = Math.min(1, curDays.length / 190);
    students.forEach(s => {
      const make = (days, n, year) => {
        const used = new Set();
        for (let k = 0; k < n && days.length; k++) {
          const date = pick(days), per = pick(['matin', 'apres-midi', 'journee']);
          if (used.has(date + per)) continue; used.add(date + per);
          const j = !s.noJust && R() < 0.55;
          insAbs.run(s.id, date, per, j ? pick(MOTIFS) : null, j ? 'Justificatif remis par le parent' : null, j ? 1 : 0, adminId, year);
        }
      };
      make(curDays, Math.round(s.abs * progress), cur);
      if (s.hasPrev) make(prevDays, Math.max(0, Math.round(s.abs * 0.9 + gauss())), prev);
    });

    // ---- devoirs & remises ----
    const insHw = db.prepare('INSERT INTO homework(titre,description,matiere_id,classe_id,teacher_id,date_remise,bareme,correction_published,annee_scolaire) VALUES(?,?,?,?,?,?,?,?,?)');
    const insSub = db.prepare('INSERT INTO submissions(homework_id,student_id,commentaire_eleve,submitted_at,updated_at,en_retard,note,commentaire_prof,graded_at) VALUES(?,?,?,?,?,?,?,?,?)');
    const day = off => { const d = new Date(today); d.setDate(d.getDate() + off); return iso(d); };
    const HW = [
      ['Exercices de conjugaison', 'Conjuguer les verbes du 1er groupe au présent (série de 10 phrases).', 'Français', -9, true],
      ['Problèmes de multiplication', 'Résoudre les problèmes 3, 4 et 5 de la page 56 du manuel.', 'Mathématiques', -3, true],
      ['Dictée préparée', 'Apprendre le texte « Le petit jardin » pour la dictée de la semaine.', 'Arabe', 4, false],
      ['Exposé : le cycle de l\'eau', 'Réaliser un petit dessin légendé du cycle de l\'eau.', 'Éveil scientifique', 8, false],
    ];
    cls.forEach(c => {
      const mine = students.filter(s => s.c === c);
      HW.forEach(([titre, desc, m, off, past]) => {
        const hid = insHw.run(titre, desc, mat[m], c.id, teacherFor(c.i, m), day(off), 20, past && off < -5 ? 1 : 0, cur).lastInsertRowid;
        mine.forEach(s => {
          const rate = past ? 0.85 : 0.35;
          if (R() > rate) return;
          const subAt = `${day(off - 1 - Math.floor(R() * 2))}T${pad(16 + Math.floor(R() * 5))}:${pad(Math.floor(R() * 60))}:00`;
          const graded = past && R() < 0.8;
          insSub.run(hid, s.id, null, subAt, subAt, 0, graded ? q(Math.max(0, Math.min(20, s.ability + gauss() * 2))) : null, graded ? 'Bon travail, continue ainsi.' : null, graded ? `${day(off + 1)}T10:00:00` : null);
        });
      });
    });

    // ---- messagerie, annonces, notifications ----
    const insMsg = db.prepare("INSERT INTO messages(sender_id,subject,body,student_id,status,sent_at) VALUES(?,?,?,?,'sent',?)");
    const insRec = db.prepare('INSERT INTO message_recipients(message_id,user_id,read_at) VALUES(?,?,?)');
    const insNot = db.prepare('INSERT INTO notifications(user_id,type,titre,corps,link,read_at) VALUES(?,?,?,?,?,?)');
    const send = (from, to, subject, body, sid, ts, read) => {
      const id = insMsg.run(from, subject, body, sid || null, ts).lastInsertRowid;
      db.prepare('UPDATE messages SET thread_id=? WHERE id=?').run(id, id);
      insRec.run(id, to, read ? ts : null);
      if (!read) insNot.run(to, 'message', `Nouveau message : ${subject}`, `De la part de l'établissement`, '#/messages', null);
      return id;
    };
    const yassine = forced[0], lina = forced[1];
    const ts = off => `${day(off)}T${pad(9 + Math.floor(R() * 8))}:${pad(Math.floor(R() * 60))}:00`;
    send(teachers[2], famDemo.id, 'Progrès de Yassine en mathématiques', 'Bonjour Madame, Yassine a fait de beaux progrès ce trimestre en mathématiques. Je vous invite à poursuivre les révisions à la maison.', yassine.id, ts(-4), false);
    send(teachers[2], famDemo.id, 'Réunion parents-professeurs', 'La réunion parents-professeurs aura lieu samedi à 10h00 en salle 3. Merci de confirmer votre présence.', yassine.id, ts(-6), true);
    send(famDemo.id, teachers[2], 'Re : Réunion parents-professeurs', 'Bonjour, nous serons présents samedi. Merci.', yassine.id, ts(-5), true);
    send(teachers[0], famDemo.id, 'Lina — lecture à la maison', 'Lina progresse bien en lecture. Un quart d\'heure de lecture par jour à la maison l\'aiderait beaucoup.', lina.id, ts(-2), false);
    const dirId = db.prepare("SELECT id FROM users WHERE role='director'").get().id;
    send(dirId, teachers[2], 'Calendrier des conseils de classe', 'Les conseils de classe du trimestre auront lieu la semaine prochaine. Merci de préparer vos bilans.', null, ts(-3), false);
    const insAnn = db.prepare('INSERT INTO announcements(author_id,titre,corps,audience,created_at) VALUES(?,?,?,?,?)');
    insAnn.run(dirId, 'Rentrée scolaire', 'Bienvenue à tous pour cette nouvelle année scolaire ! Les horaires sont affichés à l\'entrée de l\'école.', 'all', `${Y0}-09-14T08:30:00`);
    insAnn.run(dirId, 'Sortie pédagogique', 'Une sortie pédagogique est organisée le mois prochain. Une autorisation écrite des parents est demandée.', 'parents', ts(-7));
    insAnn.run(adminId, 'Réunion pédagogique', 'Réunion de l\'équipe enseignante mercredi à 16h00 en salle des professeurs.', 'teachers', ts(-1));

    // préinscriptions en attente (à traiter par l'administrateur)
    const pp = families[4] || famDemo;
    db.prepare('INSERT INTO preinscriptions(parent_id,nom,prenom,date_naissance,sexe,niveau,adresse,annee_scolaire) VALUES(?,?,?,?,?,?,?,?)')
      .run(pp.id, pp.surname, 'Malek', `${Y0 - 6}-04-12`, 'M', 'CP', `12 avenue Habib Bourguiba, ${cfg.ville}`, cur);

    db.exec('COMMIT');
  });
}

function seedDemo() {
  let n = 0;
  for (const cfg of SCHOOLS) {
    if (platform.prepare('SELECT 1 FROM schools WHERE slug=?').get(cfg.slug)) continue;
    try { seedSchool(cfg); n++; console.log(`[demo] établissement « ${cfg.nom} » créé (${cfg.slug})`); }
    catch (e) {
      console.error(`[demo] échec ${cfg.slug} :`, e.message);
      try { db.exec('ROLLBACK'); } catch (_) { /* ignore */ }
      throw e;
    }
  }
  return n;
}

module.exports = { seedDemo, SCHOOLS, DEMO_PASSWORD };
