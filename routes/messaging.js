const router = require('express').Router();
const { validate, HttpError, nowLocal } = require('../lib/validate');
const U = require('../lib/util');
const { db, auth, audit, idParam } = U;

const guarded = fn => (req, res, next) => {
  try { return fn(req, res, next); } catch (e) { U.cleanupUploaded(req.files || []); throw e; }
};
const ROLE_FR = { admin: 'Administration', teacher: 'Enseignant', parent: 'Parent', student: 'Élève', accountant: 'Comptabilité' };
const fullName = u => `${u.prenom} ${u.nom}`;

// ---------- matrice des droits de communication (RBAC) ----------
function commonStudent(teacherId, parentId) {
  const classIds = U.teacherClassIds(teacherId);
  for (const sid of U.childrenIds(parentId)) {
    const s = db.prepare('SELECT classe_id FROM students WHERE id=?').get(sid);
    if (s && classIds.includes(s.classe_id)) return sid;
  }
  return null;
}
function canMessage(sender, rec) {
  if (sender.id === rec.id || rec.deleted_at || !rec.actif) return { ok: false };
  const staff = r => r === 'admin' || r === 'director'; // direction : peut écrire à tous et recevoir de tous
  if (staff(sender.role) || staff(rec.role)) return { ok: true };
  const pair = [sender.role, rec.role].sort().join('|');
  if (pair === 'parent|teacher') {
    const t = sender.role === 'teacher' ? sender : rec, p = sender.role === 'parent' ? sender : rec;
    const sid = commonStudent(t.id, p.id);
    return { ok: !!sid, studentId: sid };
  }
  if (pair === 'accountant|parent') return { ok: true };
  return { ok: false };
}

router.get('/messages/contacts', auth(), (req, res) => {
  const out = [];
  for (const u of db.prepare('SELECT * FROM users WHERE deleted_at IS NULL AND actif=1 ORDER BY role,nom,prenom').all()) {
    const c = canMessage(req.user, u);
    if (!c.ok) continue;
    const e = { id: u.id, nom: u.nom, prenom: u.prenom, role: u.role, role_label: ROLE_FR[u.role] };
    if (c.studentId) { const s = db.prepare('SELECT prenom,nom FROM students WHERE id=?').get(c.studentId); e.eleve = `${s.prenom} ${s.nom}`; e.student_id = c.studentId; }
    out.push(e);
  }
  res.json(out);
});

// ---------- création / modification de brouillon ----------
const msgRules = {
  subject: { type: 'text', required: true, label: 'Objet', min: 2, max: 150 },
  body: { type: 'text', required: true, label: 'Message', min: 1, max: 5000 },
  recipients: { type: 'ids', label: 'Destinataires' },
  student_id: { type: 'int', min: 1, label: 'Élève concerné' },
  reply_to: { type: 'int', min: 1, label: 'Réponse à' },
  draft: { type: 'bool', label: 'Brouillon' },
};

function persistMessage(req, existing) {
  const v = validate(req.body, msgRules, { partial: !!existing });
  const draft = v.draft === undefined ? !!existing : v.draft;
  const me = req.user;
  let recipientIds = v.recipients;
  if (!recipientIds) recipientIds = existing ? db.prepare('SELECT user_id FROM message_recipients WHERE message_id=?').all(existing.id).map(r => r.user_id) : [];
  if (!draft && !recipientIds.length)
    throw new HttpError(400, 'Veuillez corriger les champs invalides', { fields: { recipients: 'Choisissez au moins un destinataire' } });
  let studentId = v.student_id || (existing && existing.student_id) || null;
  const recs = recipientIds.map(id => {
    const u = db.prepare('SELECT * FROM users WHERE id=? AND deleted_at IS NULL').get(id);
    if (!u) throw new HttpError(400, 'Veuillez corriger les champs invalides', { fields: { recipients: `Destinataire #${id} introuvable` } });
    const c = canMessage(me, u);
    if (!c.ok) throw new HttpError(403, `Vous n'êtes pas autorisé à écrire à ${fullName(u)} (${ROLE_FR[u.role]}) avec votre rôle`, { fields: { recipients: `Destinataire non autorisé : ${fullName(u)}` } });
    if (c.studentId && !studentId) studentId = c.studentId;
    return u;
  });
  if (studentId && !db.prepare('SELECT 1 FROM students WHERE id=? AND deleted_at IS NULL').get(studentId)) studentId = null;
  // fil de discussion
  let threadId = existing ? existing.thread_id : null;
  if (v.reply_to) {
    const o = db.prepare("SELECT * FROM messages WHERE id=? AND status='sent'").get(v.reply_to);
    const involved = o && (o.sender_id === me.id || db.prepare('SELECT 1 FROM message_recipients WHERE message_id=? AND user_id=?').get(o.id, me.id));
    if (!involved) throw new HttpError(404, 'Message auquel répondre introuvable');
    threadId = o.thread_id || o.id;
    studentId = studentId || o.student_id;
  }
  const rm = req.body && req.body.remove_file_ids ? validate({ r: req.body.remove_file_ids }, { r: { type: 'ids' } }).r : [];
  const id = db.transaction(() => {
    let mid;
    const subject = v.subject ?? existing.subject, body = v.body ?? existing.body;
    if (existing) {
      mid = existing.id;
      db.prepare('UPDATE messages SET subject=?,body=?,student_id=?,thread_id=COALESCE(?,thread_id),updated_at=? WHERE id=?')
        .run(subject, body, studentId, threadId, nowLocal(), mid);
    } else {
      mid = db.prepare('INSERT INTO messages(thread_id,sender_id,subject,body,student_id,status) VALUES(?,?,?,?,?,?)')
        .run(threadId, me.id, subject, body, studentId, 'draft').lastInsertRowid;
      if (!threadId) db.prepare('UPDATE messages SET thread_id=? WHERE id=?').run(mid, mid);
    }
    db.prepare('DELETE FROM message_recipients WHERE message_id=?').run(mid);
    recs.forEach(r => db.prepare('INSERT INTO message_recipients(message_id,user_id) VALUES(?,?)').run(mid, r.id));
    if (rm.length) U.removeFileRows(db.prepare(`SELECT * FROM files WHERE owner_type='message' AND owner_id=? AND id IN (${rm.map(() => '?').join(',')})`).all(mid, ...rm));
    U.saveFiles('message', mid, req.files || []);
    if (!draft) db.prepare("UPDATE messages SET status='sent',sent_at=? WHERE id=?").run(nowLocal(), mid);
    return mid;
  })();
  if (!draft) {
    const m = db.prepare('SELECT * FROM messages WHERE id=?').get(id);
    for (const r of recs) U.logDelivery('message', r.id, r.email, m.subject, 'envoyé', 'message', id);
    U.notify(recs.map(r => r.id), { type: 'message', titre: `Nouveau message de ${fullName(me)}`, corps: m.subject, link: `#/messages/${id}` }, { email: true });
    audit(me.id, 'message', id, 'send', null, { destinataires: recs.map(r => r.id), objet: m.subject });
  }
  return id;
}

router.post('/messages', auth(), U.upload.array('files', 5), guarded((req, res) => {
  const id = persistMessage(req, null);
  res.status(201).json(db.prepare('SELECT id,subject,status,sent_at,thread_id FROM messages WHERE id=?').get(id));
}));

router.put('/messages/:id', auth(), U.upload.array('files', 5), guarded((req, res) => {
  const m = db.prepare('SELECT * FROM messages WHERE id=?').get(idParam(req));
  if (!m || m.sender_id !== req.user.id) throw new HttpError(404, 'Message introuvable');
  if (m.status !== 'draft') throw new HttpError(403, 'Message déjà envoyé : il est immuable et ne peut plus être modifié');
  const id = persistMessage(req, m);
  res.json(db.prepare('SELECT id,subject,status,sent_at,thread_id FROM messages WHERE id=?').get(id));
}));

router.delete('/messages/:id', auth(), (req, res) => {
  const m = db.prepare('SELECT * FROM messages WHERE id=?').get(idParam(req));
  if (!m) throw new HttpError(404, 'Message introuvable');
  if (m.sender_id !== req.user.id) {
    if (db.prepare('SELECT 1 FROM message_recipients WHERE message_id=? AND user_id=?').get(m.id, req.user.id))
      throw new HttpError(403, 'Vous ne pouvez pas supprimer ce message : utilisez « Masquer » pour le retirer de votre boîte');
    throw new HttpError(404, 'Message introuvable');
  }
  if (m.status !== 'draft') throw new HttpError(403, 'Message déjà envoyé : il est immuable et ne peut être ni modifié ni supprimé par son expéditeur');
  db.transaction(() => {
    U.removeFilesOf('message', m.id);
    db.prepare('DELETE FROM message_recipients WHERE message_id=?').run(m.id);
    db.prepare('DELETE FROM messages WHERE id=?').run(m.id);
  })();
  res.json({ ok: true });
});

router.post('/messages/:id/hide', auth(), (req, res) => {
  const id = idParam(req);
  const m = db.prepare("SELECT * FROM messages WHERE id=? AND status='sent'").get(id);
  const r = m && db.prepare('SELECT * FROM message_recipients WHERE message_id=? AND user_id=?').get(id, req.user.id);
  if (!r) throw new HttpError(m && m.sender_id === req.user.id ? 403 : 404, m && m.sender_id === req.user.id ? "L'expéditeur ne peut pas retirer un message envoyé" : 'Message introuvable');
  db.prepare('UPDATE message_recipients SET hidden=1 WHERE message_id=? AND user_id=?').run(id, req.user.id);
  res.json({ ok: true });
});

// ---------- consultation ----------
router.get('/messages/unread-count', auth(), (req, res) => {
  const n = db.prepare(`SELECT COUNT(*) n FROM message_recipients r JOIN messages m ON m.id=r.message_id
    WHERE r.user_id=? AND r.hidden=0 AND r.read_at IS NULL AND m.status='sent'`).get(req.user.id).n;
  res.json({ count: n });
});

router.get('/messages', auth(), (req, res) => {
  const box = req.query.box || 'inbox';
  const me = req.user.id;
  let rows;
  const base = `SELECT m.id,m.subject,m.sent_at,m.created_at,m.status,m.thread_id,m.student_id,
    su.prenom||' '||su.nom AS expediteur, su.role AS expediteur_role,
    (SELECT group_concat(u2.prenom||' '||u2.nom, ', ') FROM message_recipients r2 JOIN users u2 ON u2.id=r2.user_id WHERE r2.message_id=m.id) AS destinataires,
    substr(m.body,1,120) AS apercu,
    (SELECT COUNT(*) FROM files f WHERE f.owner_type='message' AND f.owner_id=m.id) AS nb_fichiers`;
  if (box === 'inbox') {
    rows = db.prepare(`${base}, (r.read_at IS NULL) AS non_lu FROM messages m JOIN message_recipients r ON r.message_id=m.id AND r.user_id=?
      JOIN users su ON su.id=m.sender_id WHERE m.status='sent' AND r.hidden=0 ORDER BY m.sent_at DESC, m.id DESC`).all(me);
  } else if (box === 'sent') {
    rows = db.prepare(`${base}, 0 AS non_lu FROM messages m JOIN users su ON su.id=m.sender_id WHERE m.sender_id=? AND m.status='sent' ORDER BY m.sent_at DESC, m.id DESC`).all(me);
  } else if (box === 'drafts') {
    rows = db.prepare(`${base}, 0 AS non_lu FROM messages m JOIN users su ON su.id=m.sender_id WHERE m.sender_id=? AND m.status='draft' ORDER BY m.updated_at DESC, m.id DESC`).all(me);
  } else throw new HttpError(400, 'Boîte invalide (inbox, sent, drafts)');
  res.json(rows.map(r => ({ ...r, non_lu: !!r.non_lu })));
});

function shapeMessage(m) {
  const sender = db.prepare('SELECT id,nom,prenom,role FROM users WHERE id=?').get(m.sender_id);
  const recs = db.prepare(`SELECT u.id,u.nom,u.prenom,u.role,r.read_at FROM message_recipients r JOIN users u ON u.id=r.user_id WHERE r.message_id=?`).all(m.id);
  const s = m.student_id ? db.prepare('SELECT prenom,nom FROM students WHERE id=?').get(m.student_id) : null;
  return {
    id: m.id, thread_id: m.thread_id, subject: m.subject, body: m.body, status: m.status, sent_at: m.sent_at,
    expediteur: { id: sender.id, nom: `${sender.prenom} ${sender.nom}`, role: sender.role },
    destinataires: recs.map(r => ({ id: r.id, nom: `${r.prenom} ${r.nom}`, role: r.role, lu: !!r.read_at })),
    eleve: s ? `${s.prenom} ${s.nom}` : null, student_id: m.student_id, fichiers: U.listFiles('message', m.id),
  };
}

router.get('/messages/:id', auth(), (req, res) => {
  const id = idParam(req);
  const m = db.prepare('SELECT * FROM messages WHERE id=?').get(id);
  const me = req.user.id;
  const rec = m && db.prepare('SELECT * FROM message_recipients WHERE message_id=? AND user_id=?').get(id, me);
  const allowed = m && (m.sender_id === me || (m.status === 'sent' && rec));
  if (!allowed) throw new HttpError(404, 'Message introuvable'); // ne révèle pas l'existence aux tiers
  if (m.status === 'sent') {
    db.prepare('INSERT INTO access_log(user_id,message_id) VALUES(?,?)').run(me, id);
    if (rec && !rec.read_at) db.prepare('UPDATE message_recipients SET read_at=? WHERE message_id=? AND user_id=?').run(nowLocal(), id, me);
  }
  const out = shapeMessage(db.prepare('SELECT * FROM messages WHERE id=?').get(id));
  out.fil = db.prepare(`SELECT m2.* FROM messages m2 WHERE m2.thread_id=? AND m2.status='sent'
    AND (m2.sender_id=? OR EXISTS(SELECT 1 FROM message_recipients r WHERE r.message_id=m2.id AND r.user_id=?)) ORDER BY m2.sent_at, m2.id`)
    .all(m.thread_id || m.id, me, me).map(shapeMessage);
  res.json(out);
});

// ======================= ANNONCES =======================
const AUDIENCES = ['all', 'parents', 'teachers', 'students'];
const audRole = { parents: 'parent', teachers: 'teacher', students: 'student' };

router.get('/announcements', auth(), (req, res) => {
  const u = req.user;
  const rows = db.prepare(`SELECT a.*, us.prenom||' '||us.nom AS auteur FROM announcements a JOIN users us ON us.id=a.author_id ORDER BY a.id DESC`).all();
  res.json(rows.filter(a => u.role === 'admin' || u.role === 'director' || a.audience === 'all' || audRole[a.audience] === u.role));
});
router.post('/announcements', auth('admin', 'director'), (req, res) => {
  const v = validate(req.body, {
    titre: { type: 'text', required: true, label: 'Titre', min: 3, max: 120 },
    corps: { type: 'text', required: true, label: 'Contenu', min: 3, max: 3000 },
    audience: { type: 'enum', values: AUDIENCES, label: 'Audience', default: 'all' },
  });
  v.audience = v.audience || 'all';
  const id = db.prepare('INSERT INTO announcements(author_id,titre,corps,audience) VALUES(?,?,?,?)').run(req.user.id, v.titre, v.corps, v.audience).lastInsertRowid;
  audit(req.user.id, 'annonce', id, 'create', null, v);
  const users = db.prepare('SELECT id,role FROM users WHERE deleted_at IS NULL AND actif=1 AND id<>?').all(req.user.id)
    .filter(u => v.audience === 'all' || audRole[v.audience] === u.role);
  U.notify(users.map(u => u.id), { type: 'announcement', titre: `Annonce : ${v.titre}`, corps: v.corps.slice(0, 140), link: '#/annonces' }, { email: true });
  res.status(201).json(db.prepare('SELECT * FROM announcements WHERE id=?').get(id));
});
const immutableAnnouncement = (req, res) => {
  throw new HttpError(403, "Une annonce publiée est immuable : elle ne peut être ni modifiée ni supprimée. Publiez une annonce corrective.");
};
router.put('/announcements/:id', auth('admin'), immutableAnnouncement);
router.patch('/announcements/:id', auth('admin'), immutableAnnouncement);
router.delete('/announcements/:id', auth('admin'), immutableAnnouncement);

// ======================= NOTIFICATIONS =======================
router.get('/notifications', auth(), (req, res) => {
  const items = db.prepare('SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 50').all(req.user.id).map(n => ({ ...n, lu: !!n.read_at }));
  const unread = db.prepare('SELECT COUNT(*) n FROM notifications WHERE user_id=? AND read_at IS NULL').get(req.user.id).n;
  res.json({ unread, items });
});
router.post('/notifications/read-all', auth(), (req, res) => {
  db.prepare('UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL').run(nowLocal(), req.user.id);
  res.json({ ok: true });
});
router.post('/notifications/:id/read', auth(), (req, res) => {
  const r = db.prepare('UPDATE notifications SET read_at=? WHERE id=? AND user_id=?').run(nowLocal(), idParam(req), req.user.id);
  if (!r.changes) throw new HttpError(404, 'Notification introuvable');
  res.json({ ok: true });
});
router.delete('/notifications/:id', auth(), (req, res) => {
  const r = db.prepare('DELETE FROM notifications WHERE id=? AND user_id=?').run(idParam(req), req.user.id);
  if (!r.changes) throw new HttpError(404, 'Notification introuvable');
  res.json({ ok: true });
});

module.exports = router;
