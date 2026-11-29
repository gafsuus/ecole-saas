# École primaire — Plateforme SaaS multi-établissements + pilotage décisionnel (BI)

Application web (PWA installable) de gestion d'écoles primaires, **multi-établissements** : chaque école est
totalement indépendante (une base SQLite et un dossier de fichiers par école) et dispose de ses propres
utilisateurs et rôles. Un **module BI** (5 tableaux de bord) aide la direction à décider.

**Rôles** : Super-administrateur (plateforme), Administrateur de l'établissement, Directeur (consultation + BI),
Enseignant, Comptable, Parent, Élève.

**Tableaux de bord BI** (Administrateur et Directeur) : vue générale (effectifs, classes surchargées/sous-remplies,
prévision d'effectif, recommandations) · financier (recouvrement, impayés, prévision de recettes) · pédagogique
(moyennes, réussite/échec, matières, carte de chaleur) · absences (taux, répétitions, lien avec les résultats) ·
détection précoce des élèves à risque (score + alertes envoyées aux responsables).

**Pile technique** : Node.js 20+ / Express 5, SQLite (`better-sqlite3`), JavaScript natif côté navigateur, PDF via `pdfkit`.

## Démarrage rapide

```bash
npm install
npm run start:demo          # http://localhost:3000  (crée le super-admin + 2 établissements de démonstration)
```

Avec Docker : `docker compose up --build` (⚠ si vous aviez l'ancienne version mono-école : `docker compose down -v` d'abord).
Sans données de démo : `npm start` (crée uniquement le super-administrateur ; il crée ensuite les écoles).

### Comptes de démonstration (`SEED_DEMO=1`) — comptes fictifs, mots de passe temporaires

Sur la page de connexion, choisissez l'établissement, puis connectez-vous (ou utilisez les boutons de démo).

| Rôle | École Les Oliviers (`oliviers`) | École Ibn Khaldoun (`ibn-khaldoun`) | Mot de passe |
|---|---|---|---|
| Administrateur | admin@oliviers.tn | admin@ibnkhaldoun.tn | Demo@1234 |
| Directeur | directeur@oliviers.tn | directeur@ibnkhaldoun.tn | Demo@1234 |
| Enseignant (CE2 A) | prof@oliviers.tn | prof@ibnkhaldoun.tn | Demo@1234 |
| Comptable | compta@oliviers.tn | compta@ibnkhaldoun.tn | Demo@1234 |
| Parent (Yassine + Lina) | parent@oliviers.tn | parent@ibnkhaldoun.tn | Demo@1234 |
| Élève (Yassine, CE2 A) | eleve@oliviers.tn | eleve@ibnkhaldoun.tn | Demo@1234 |
| Super-administrateur | super@plateforme.tn (choisir « Plateforme ») | | Super@1234 (à changer via `SUPERADMIN_PASSWORD`) |

## Scénarios à essayer (deux navigateurs / fenêtres privées)

1. **Devoir** — connectez-vous en *prof* → Devoirs → publier un devoir (avec fichier) pour CE1 A.
   Puis en *élève* : le devoir apparaît, déposez un fichier. Retour *prof* : voir le dépôt, noter.
   L'*élève* et le *parent* voient la note ; la correction n'apparaît qu'après la date de remise.
2. **Message** — *prof* → Messagerie → Nouveau message à *Mohamed Gharbi* (parent). En *parent* : pastille de
   non-lu + notification, le message est dans la Réception. Un message envoyé est **immuable**.
3. **Paiement** — *comptable* → Finances → enregistrer un paiement pour Yassine. Le *parent* reçoit
   automatiquement un message (montant, date, mode, nouveau solde, lien du reçu PDF) ; l'envoi est journalisé
   (Journaux → Envois, côté admin).
8. **Multi-école** — connectez-vous à *Oliviers* puis à *Ibn Khaldoun* (autre navigateur) : données totalement séparées.
9. **BI** — *directeur* → Pilotage : 5 tableaux de bord ; « Risques » → Envoyer les alertes.
10. **Plateforme** — *super-admin* → Établissements : créer / désactiver une école (connexion refusée tant qu'elle est désactivée).
4. **Notes / bulletin** — *prof* → Notes → créer une évaluation, saisir les notes ; le *parent* télécharge le
   bulletin PDF (moyenne pondérée par les coefficients).
5. **Inscription** — page de connexion → « Créer un compte parent » (consentement RGPD obligatoire),
   puis « Pré-inscrire un enfant » ; l'*admin* accepte ou refuse (le parent est notifié).
6. **Comptes** — *admin* → Comptes : créer enseignant, parent, élève, comptable, administrateur.
7. **Contrôle de saisie** — essayez un nom « 1234 », un e-mail « abc », un mot de passe trop court, une note
   supérieure au barème, un paiement supérieur au solde, une date passée pour une remise de devoir…
   Chaque erreur est affichée sous le champ concerné (et revalidée côté serveur).

## Tests automatisés

```bash
npm test               # 444 vérifications sur l'API (RBAC, validation, scénarios métier)
node test/ui.js        # 298 vérifications dans un vrai navigateur (Playwright/Chromium)
```

## Variables d'environnement

Voir `.env.example`. Les essentielles : `DATA_DIR` (dossier **persistant**), `SUPERADMIN_EMAIL`, `SUPERADMIN_PASSWORD`,
`NODE_ENV=production`, `SEED_DEMO`, `ALLOW_SCHOOL_SIGNUP`, et les `SMTP_*` pour l'envoi réel d'e-mails.

## Mise en ligne

### Option A — Démonstration immédiate (Cloudflare Quick Tunnel, chap. 12)

```bash
npm run start:demo                                # terminal 1
cloudflared tunnel --url http://localhost:3000    # terminal 2 → affiche https://xxxx.trycloudflare.com
```
Envoyez l'URL affichée à votre professeur. Limites : l'URL change à chaque lancement et votre ordinateur doit
rester allumé pendant la consultation.

### Option B — URL stable (Railway, chap. 13)

1. Poussez le dossier sur GitHub (le `.gitignore` exclut `node_modules/` et `data/`).
2. Sur railway.com : *New Project → Deploy from GitHub repo*.
3. Dans le service : *Settings → Volumes → Add Volume*, point de montage `/data`.
4. Onglet *Variables* : `NODE_ENV=production`, `DATA_DIR=/data`, `SUPERADMIN_PASSWORD`,
   et `SEED_DEMO=1` **uniquement** si c'est une démonstration.
5. *Settings → Networking → Generate Domain* → URL `https://….up.railway.app` (HTTPS fourni).

> ⚠ Il faut un **volume persistant** : sans lui, la base SQLite est perdue à chaque redéploiement.
> Sur Render, le plan gratuit n'a pas de disque persistant (un disque exige un plan payant).

## Sauvegarde et restauration (exigence : quotidienne, 30 jours)

```bash
npm run backup        # crée DATA_DIR/backups/ecole-AAAA-MM-JJ-HH-MM-SS.db, supprime les copies > 30 jours
```
- Planification : tâche cron de l'hébergeur (`node scripts/backup.js` chaque nuit) ou `crontab` sur un VPS.
- **Copiez régulièrement les sauvegardes hors du serveur** (elles sont sur le même volume que la base).
- Restauration : arrêter l'application, remplacer `DATA_DIR/schools/<école>/ecole.db` (ou `platform.db`) par la sauvegarde choisie (supprimer
  les fichiers `ecole.db-wal` et `ecole.db-shm` s'ils existent), puis relancer. Les fichiers déposés sont dans
  `DATA_DIR/schools/<école>/uploads/` : à sauvegarder aussi.

## Écarts connus par rapport au cahier des charges

- Pile technique **indicative** : SQLite à la place de PostgreSQL, JavaScript natif à la place de React/Vue,
  fichiers sur disque à la place de S3. Pour une vraie production multi-instances, migrer vers PostgreSQL + S3.
- Notifications **push (FCM)** non implémentées (priorité *Should*) ; notifications internes + e-mail (SMTP) oui.
- Non vérifiés : audit d'accessibilité WCAG 2.1 AA complet, montée en charge à ~500 utilisateurs simultanés.
- Interface en français uniquement (anglais prévu en V2).
