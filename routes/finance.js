const router = require('express').Router();
const PDFDocument = require('pdfkit');
const { validate, HttpError, todayStr, nowLocal } = require('../lib/validate');
const U = require('../lib/util');
const { db, auth, audit, idParam, mustFind, NIVEAUX, MODES, currentYear } = U;

const r2 = n => Math.round(n * 100) / 100;
const MODE_LABEL = { especes: 'Espèces', virement: 'Virement', mobile_money: 'Mobile money' };
const fmt = n => `${r2(n).toFixed(2)} DT`;

// ---------- solde d'un élève ----------
function balance(studentId, annee) {
  const s = db.prepare('SELECT * FROM students WHERE id=?').get(studentId);
  const cl = s.classe_id ? db.prepare('SELECT niveau FROM classes WHERE id=?').get(s.classe_id) : null;
  const lignes = db.prepare(`SELECT * FROM tarifs WHERE annee_scolaire=? AND deleted_at IS NULL AND (niveau IS NULL OR niveau=?) ORDER BY id`)
    .all(annee, cl ? cl.niveau : '__none__');
  const due = lignes.reduce((a, t) => a + t.montant, 0);
  const paid = db.prepare('SELECT COALESCE(SUM(montant),0) s FROM payments WHERE student_id=? AND annee_scolaire=? AND deleted_at IS NULL').get(studentId, annee).s;
  return { annee_scolaire: annee, du: r2(due), paye: r2(paid), solde: r2(due - paid), tarifs: lignes };
}

// ======================= GRILLE TARIFAIRE =======================
const tarifRules = {
  annee_scolaire: { type: 'year', label: 'Année scolaire' },
  libelle: { type: 'text', required: true, label: 'Libellé', min: 2, max: 80 },
  type: { type: 'enum', values: ['inscription', 'scolarite', 'tranche'], required: true, label: 'Type' },
  montant: { type: 'num', required: true, label: 'Montant', gt: 0, max: 100000 },
  niveau: { type: 'enum', values: NIVEAUX, label: 'Niveau (vide = tous)' },
};
router.get('/tarifs', auth(), (req, res) => {
  res.json(db.prepare('SELECT * FROM tarifs WHERE annee_scolaire=? AND deleted_at IS NULL ORDER BY id').all(req.query.annee || currentYear()));
});
router.post('/tarifs', auth('admin', 'accountant'), (req, res) => {
  const v = validate(req.body, tarifRules);
  v.annee_scolaire = v.annee_scolaire || currentYear();
  const id = db.prepare('INSERT INTO tarifs(annee_scolaire,libelle,type,montant,niveau) VALUES(?,?,?,?,?)').run(v.annee_scolaire, v.libelle, v.type, v.montant, v.niveau || null).lastInsertRowid;
  audit(req.user.id, 'tarif', id, 'create', null, v);
  res.status(201).json(db.prepare('SELECT * FROM tarifs WHERE id=?').get(id));
});
router.put('/tarifs/:id', auth('admin', 'accountant'), (req, res) => {
  const id = idParam(req);
  const old = mustFind('tarifs', id, 'Tarif');
  const v = validate(req.body, tarifRules, { partial: true });
  const n = { ...old, ...v };
  db.prepare('UPDATE tarifs SET annee_scolaire=?,libelle=?,type=?,montant=?,niveau=? WHERE id=?').run(n.annee_scolaire, n.libelle, n.type, n.montant, n.niveau || null, id);
  audit(req.user.id, 'tarif', id, 'update', old, v);
  res.json(db.prepare('SELECT * FROM tarifs WHERE id=?').get(id));
});
router.delete('/tarifs/:id', auth('admin', 'accountant'), (req, res) => {
  const id = idParam(req);
  const old = mustFind('tarifs', id, 'Tarif');
  const n = db.prepare('SELECT COUNT(*) n FROM payments WHERE tarif_id=? AND deleted_at IS NULL').get(id).n;
  if (n && req.query.confirm !== 'true')
    throw new HttpError(409, `${n} paiement(s) référencent ce tarif. Confirmez pour le supprimer (les paiements sont conservés).`, { needConfirm: true, references: { paiements: n } });
  U.softDelete('tarifs', id);
  audit(req.user.id, 'tarif', id, 'delete', old, null);
  res.json({ ok: true });
});

// ======================= PAIEMENTS =======================
const paySelect = `SELECT p.*, s.nom, s.prenom, t.libelle AS tarif FROM payments p JOIN students s ON s.id=p.student_id
  LEFT JOIN tarifs t ON t.id=p.tarif_id WHERE p.deleted_at IS NULL`;

router.get('/payments', auth('admin', 'director', 'accountant', 'parent'), (req, res) => {
  let sql = paySelect; const args = [];
  if (req.user.role === 'parent') {
    const ids = U.childrenIds(req.user.id);
    if (!ids.length) return res.json([]);
    sql += ` AND p.student_id IN (${ids.map(() => '?').join(',')})`; args.push(...ids);
  }
  if (req.query.student_id) {
    U.requireStudent(req.user, Number(req.query.student_id));
    sql += ' AND p.student_id=?'; args.push(Number(req.query.student_id));
  }
  if (req.query.annee) { sql += ' AND p.annee_scolaire=?'; args.push(req.query.annee); }
  res.json(db.prepare(sql + ' ORDER BY p.date_paiement DESC, p.id DESC').all(...args));
});

router.get('/students/:id/balance', auth('admin', 'director', 'accountant', 'parent'), (req, res) => {
  const s = U.requireStudent(req.user, idParam(req));
  res.json({ eleve: { id: s.id, nom: s.nom, prenom: s.prenom }, ...balance(s.id, req.query.annee || currentYear()) });
});

const payRules = {
  student_id: { type: 'int', required: true, min: 1, label: 'Élève' },
  montant: { type: 'num', required: true, label: 'Montant', gt: 0, max: 100000 },
  mode: { type: 'enum', values: MODES, required: true, label: 'Mode de paiement' },
  date_paiement: { type: 'date', required: true, label: 'Date de paiement', notFuture: true },
  tarif_id: { type: 'int', min: 1, label: 'Tarif' },
  reference: { type: 'text', label: 'Référence', max: 60 },
};

/** Envoie au(x) parent(s) le message automatique après paiement + journalise l'envoi. */
function sendPaymentMessage(pay, sender, student) {
  const bal = balance(student.id, pay.annee_scolaire);
  const parents = U.parentsOf(student.id);
  const subject = `Paiement reçu — ${student.prenom} ${student.nom} (reçu ${pay.receipt_no})`;
  const body = [
    `Bonjour,`, '',
    `Nous avons bien enregistré un paiement pour ${student.prenom} ${student.nom}.`,
    `• Montant payé : ${fmt(pay.montant)}`,
    `• Date : ${pay.date_paiement}`,
    `• Mode de paiement : ${MODE_LABEL[pay.mode]}`,
    `• Nouveau solde restant : ${fmt(bal.solde)}`, '',
    `Télécharger le reçu : /api/payments/${pay.id}/receipt`, '',
    `Cordialement, le secrétariat.`,
  ].join('\n');
  if (!parents.length) {
    U.logDelivery('message', null, null, subject, 'échec : aucun parent rattaché', 'payment', pay.id);
    return { envoyes: 0, solde: bal.solde };
  }
  const mid = db.prepare("INSERT INTO messages(sender_id,subject,body,student_id,status,sent_at) VALUES(?,?,?,?, 'sent', ?)")
    .run(sender.id, subject, body, student.id, nowLocal()).lastInsertRowid;
  db.prepare('UPDATE messages SET thread_id=? WHERE id=?').run(mid, mid);
  for (const p of parents) {
    db.prepare('INSERT INTO message_recipients(message_id,user_id) VALUES(?,?)').run(mid, p.id);
    U.logDelivery('message', p.id, p.email, subject, 'envoyé', 'payment', pay.id);
  }
  U.notify(parents.map(p => p.id), { type: 'payment', titre: 'Paiement enregistré', corps: `${fmt(pay.montant)} — solde restant ${fmt(bal.solde)}`, link: `#/messages/${mid}` }, { email: true });
  return { envoyes: parents.length, solde: bal.solde, message_id: mid };
}

router.post('/payments', auth('admin', 'accountant'), (req, res) => {
  const v = validate(req.body, payRules);
  const s = mustFind('students', v.student_id, 'Élève');
  const annee = currentYear();
  if (v.tarif_id) mustFind('tarifs', v.tarif_id, 'Tarif');
  const bal = balance(s.id, annee);
  if (bal.du > 0 && v.montant > bal.solde + 0.0001)
    throw new HttpError(409, `Le montant (${fmt(v.montant)}) dépasse le solde restant (${fmt(bal.solde)})`, { fields: { montant: `Maximum ${fmt(bal.solde)}` } });
  const id = db.prepare('INSERT INTO payments(student_id,tarif_id,montant,mode,date_paiement,annee_scolaire,reference,created_by) VALUES(?,?,?,?,?,?,?,?)')
    .run(s.id, v.tarif_id || null, v.montant, v.mode, v.date_paiement, annee, v.reference || null, req.user.id).lastInsertRowid;
  const receipt = `R-${annee.slice(0, 4)}-${String(id).padStart(6, '0')}`;
  db.prepare('UPDATE payments SET receipt_no=? WHERE id=?').run(receipt, id);
  audit(req.user.id, 'paiement', id, 'create', null, v);
  const pay = db.prepare('SELECT * FROM payments WHERE id=?').get(id);
  const notification = sendPaymentMessage(pay, req.user, s);
  res.status(201).json({ ...db.prepare(paySelect + ' AND p.id=?').get(id), notification });
});

router.put('/payments/:id', auth('admin', 'accountant'), (req, res) => {
  const id = idParam(req);
  const old = mustFind('payments', id, 'Paiement');
  const v = validate(req.body, { montant: payRules.montant, mode: payRules.mode, date_paiement: payRules.date_paiement, reference: payRules.reference }, { partial: true });
  const n = { ...old, ...v };
  const bal = balance(old.student_id, old.annee_scolaire);
  if (bal.du > 0 && n.montant > bal.solde + old.montant + 0.0001)
    throw new HttpError(409, 'Le nouveau montant dépasse le solde restant', { fields: { montant: 'Dépasse le solde' } });
  db.prepare('UPDATE payments SET montant=?,mode=?,date_paiement=?,reference=? WHERE id=?').run(n.montant, n.mode, n.date_paiement, n.reference || null, id);
  audit(req.user.id, 'paiement', id, 'update', old, v);
  const s = db.prepare('SELECT * FROM students WHERE id=?').get(old.student_id);
  U.notify(U.parentsOf(s.id).map(p => p.id), { type: 'payment', titre: 'Paiement corrigé', corps: `Reçu ${old.receipt_no} : ${fmt(n.montant)}`, link: '#/enfants' });
  res.json(db.prepare(paySelect + ' AND p.id=?').get(id));
});

router.delete('/payments/:id', auth('admin', 'accountant'), (req, res) => {
  const id = idParam(req);
  const old = mustFind('payments', id, 'Paiement');
  U.softDelete('payments', id);
  audit(req.user.id, 'paiement', id, 'delete', old, null);
  const s = db.prepare('SELECT * FROM students WHERE id=?').get(old.student_id);
  U.notify(U.parentsOf(s.id).map(p => p.id), { type: 'payment', titre: 'Paiement annulé', corps: `Le paiement ${old.receipt_no} (${fmt(old.montant)}) a été annulé.`, link: '#/enfants' });
  res.json({ ok: true });
});

router.get('/payments/:id/receipt', auth('admin', 'director', 'accountant', 'parent'), (req, res) => {
  const p = mustFind('payments', idParam(req), 'Paiement');
  const s = U.requireStudent(req.user, p.student_id);
  const bal = balance(s.id, p.annee_scolaire);
  const cl = s.classe_id ? db.prepare('SELECT niveau,section FROM classes WHERE id=?').get(s.classe_id) : null;
  const doc = new PDFDocument({ size: 'A5', margin: 40 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="recu-${p.receipt_no}.pdf"`);
  doc.pipe(res);
  doc.fontSize(18).text('REÇU DE PAIEMENT', { align: 'center' });
  doc.fontSize(11).fillColor('#555').text(`N° ${p.receipt_no}`, { align: 'center' });
  doc.moveDown(1.5).fillColor('#000').fontSize(11);
  const row = (k, v) => { doc.font('Helvetica-Bold').text(k + ' : ', { continued: true }).font('Helvetica').text(v); };
  row('Élève', `${s.prenom} ${s.nom}`);
  row('Classe', cl ? `${cl.niveau} ${cl.section}` : '—');
  row('Année scolaire', p.annee_scolaire);
  row('Date de paiement', p.date_paiement);
  row('Mode de paiement', MODE_LABEL[p.mode]);
  if (p.reference) row('Référence', p.reference);
  doc.moveDown().fontSize(14).font('Helvetica-Bold').text(`Montant payé : ${fmt(p.montant)}`);
  doc.fontSize(11).font('Helvetica').text(`Solde restant : ${fmt(bal.solde)}`);
  doc.moveDown(2).fontSize(8).fillColor('#777').text(`Émis le ${new Date().toLocaleDateString('fr-FR')}`);
  doc.end();
});

// ======================= IMPAYÉS & RELANCES =======================
function unpaidList(annee) {
  return db.prepare('SELECT * FROM students WHERE deleted_at IS NULL ORDER BY nom,prenom').all()
    .map(s => ({ s, b: balance(s.id, annee) })).filter(x => x.b.solde > 0)
    .map(({ s, b }) => ({ student_id: s.id, nom: s.nom, prenom: s.prenom, du: b.du, paye: b.paye, solde: b.solde }));
}
router.get('/finance/unpaid', auth('admin', 'director', 'accountant'), (req, res) => {
  res.json(unpaidList(req.query.annee || currentYear()));
});
router.post('/finance/reminders', auth('admin', 'accountant'), (req, res) => {
  const v = validate(req.body, { student_ids: { type: 'ids', label: 'Élèves' } });
  const annee = currentYear();
  let list = unpaidList(annee);
  if (v.student_ids && v.student_ids.length) list = list.filter(x => v.student_ids.includes(x.student_id));
  let sent = 0, sansParent = 0;
  for (const x of list) {
    const parents = U.parentsOf(x.student_id);
    if (!parents.length) { sansParent++; U.logDelivery('message', null, null, `Relance ${x.prenom} ${x.nom}`, 'échec : aucun parent rattaché', 'reminder', x.student_id); continue; }
    const subject = `Rappel de paiement — ${x.prenom} ${x.nom}`;
    const body = `Bonjour,\n\nSauf erreur de notre part, il reste ${fmt(x.solde)} à régler pour la scolarité de ${x.prenom} ${x.nom} (année ${annee}).\nMerci de régulariser dès que possible.\n\nCordialement, le secrétariat.`;
    const mid = db.prepare("INSERT INTO messages(sender_id,subject,body,student_id,status,sent_at) VALUES(?,?,?,?, 'sent', ?)")
      .run(req.user.id, subject, body, x.student_id, nowLocal()).lastInsertRowid;
    db.prepare('UPDATE messages SET thread_id=? WHERE id=?').run(mid, mid);
    for (const p of parents) { db.prepare('INSERT INTO message_recipients(message_id,user_id) VALUES(?,?)').run(mid, p.id); U.logDelivery('message', p.id, p.email, subject, 'envoyé', 'reminder', x.student_id); }
    U.notify(parents.map(p => p.id), { type: 'reminder', titre: subject, corps: `Solde restant : ${fmt(x.solde)}`, link: `#/messages/${mid}` }, { email: true });
    sent++;
  }
  audit(req.user.id, 'finance', null, 'reminders', null, { relances: sent, sans_parent: sansParent });
  res.json({ relances_envoyees: sent, sans_parent: sansParent, total_impayes: list.length });
});

module.exports = router;
module.exports.balance = balance;
