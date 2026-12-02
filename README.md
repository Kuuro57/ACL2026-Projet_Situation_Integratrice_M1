# Projet_Situation_Integratrice_M1    

Nilecramm : Marcelin Ray     
Kuuro57 : Noah Allart   
Maev975 : Maxence Eva   
EliasKho : Elias Khodjaoui    
GabinM : Gabin Mathieu   
BaptisteHeq : Baptiste Hennequin

## Backend

Le backend suit la chaîne `Controller → Service → Repository → DAO → SQLite` :

| Dossier | Responsabilité |
| --- | --- |
| `server/controllers/` | Lire la requête HTTP, appeler un service et produire la réponse (statut, JSON, cookie). |
| `server/services/` | Appliquer la logique métier : validation, UUID, hash des mots de passe et JWT. |
| `server/repositories/` | Convertir les données de stockage en objets utilisateur et traduire les conflits de données. |
| `server/dao/` | Exécuter les requêtes SQL paramétrées. |
| `server/database/` | Ouvrir et initialiser la base SQLite. |

`server/app.js` assemble les couches et déclare les routes. `server/server.js` charge la configuration et démarre l'écoute HTTP. Les dépendances sont passées aux constructeurs pour pouvoir utiliser une base SQLite en mémoire dans les tests.

### Lancer le projet

```sh
npm install
npm start
```

Au premier lancement, `npm start` crée `.env` avec un `SECRET` aléatoire (clé de signature des JWT) s'il n'existe pas, s'il est vide ou s'il vaut encore la valeur de `.env.example`. Le secret est ensuite réutilisé à chaque démarrage. Un `SECRET` déjà défini, dans `.env` ou dans l'environnement, n'est jamais modifié.

### Routes utilisateur

- `POST /users/add` : création avec `username`, `password` et `email` facultatif, dans un corps JSON/formulaire ou les paramètres de requête existants.
- `POST /users/login` : connexion avec `username` et `password` dans le corps ; le JWT est placé dans le cookie `accessToken`.
- `GET /users/me` : retourne les données du JWT vérifié, avec le cookie de connexion.

### Routes calendrier

Ces routes utilisent aussi le cookie `accessToken`.

| Méthode | Route | Réponse |
| --- | --- | --- |
| `POST` | `/calendars` | `201` avec le calendrier créé. |
| `GET` | `/calendars/:calendarId/:period` | `200` avec la période demandée (`day`, `week` ou `month`) et ses rendez-vous. |
| `GET` | `/calendars/:calendarId/members` | `200` avec la liste des membres `{ username, permission }`, le propriétaire en premier (propriétaire uniquement). |
| `PATCH` | `/calendars/:calendarId/members/:userName` | `200` avec le membre après changement de droit ; corps `{ "permission": "editeur" }` ou `"visiteur"` (propriétaire uniquement). |
| `DELETE` | `/calendars/:calendarId/members/:userName` | `204` sans corps : le membre perd l'accès à l'agenda (propriétaire uniquement). |
| `DELETE` | `/calendars/:calendarId` | `204` sans corps : l'agenda, ses partages et ses rendez-vous sont supprimés (propriétaire uniquement). |
| `GET` | `/calendars/:calendarId/ics` | `200` avec tous les rendez-vous de l'agenda en fichier iCalendar (`text/calendar`). |
| `POST` | `/calendars/:calendarId/ics` | `200` avec `{ imported, duplicates, skipped }` après l'import d'un fichier `.ics`. |

`POST /calendars` attend `{"name":"Perso"}` (texte non vide, aucun autre champ) dans un corps JSON/formulaire. L'utilisateur connecté devient `proprietaire` du calendrier. La réponse contient `id`, `name` et `permission`.

`GET /calendars/:calendarId/:period` est accessible à tous les membres du calendrier, y compris les `visiteur`. `:period` vaut `day`, `week` ou `month` ; toute autre valeur renvoie `400`. Deux paramètres facultatifs choisissent la période :

- `date` : un jour compris dans la période voulue, au format `AAAA-MM-JJ` (aujourd'hui par défaut) ;
- `timeZone` : le fuseau IANA dans lequel la période est découpée, par exemple `America/New_York` (`Europe/Paris` par défaut). Côté navigateur, il s'obtient avec `Intl.DateTimeFormat().resolvedOptions().timeZone`.
- `extra` (vue multi-agenda) : identifiants d'autres agendas à afficher en même temps, séparés par des virgules (10 au maximum), par exemple `extra=2,5`. La réponse contient alors `extra: [{ calendar, events }]`, avec le droit de l'utilisateur sur chacun. Un agenda inaccessible (non membre, supprimé) est ignoré sans erreur. Chaque rendez-vous garde son `calendarId` : c'est dans cet agenda qu'il se modifie.

Les bornes sont calculées à l'heure locale du fuseau, avec Luxon qui gère les changements d'heure :

| `:period` | Début (inclus) | Fin (exclue) |
| --- | --- | --- |
| `day` | le jour de `date` à 00:00 | le lendemain à 00:00 |
| `week` | le lundi à 00:00 | le lundi suivant à 00:00 |
| `month` | le 1er du mois à 00:00 | le 1er du mois suivant à 00:00 |

Exemple : `GET /calendars/1/week?date=2026-10-14` renvoie

```json
{
  "calendar": { "id": 1, "name": "Perso", "permission": "proprietaire" },
  "period": {
    "start": "2026-10-11T22:00:00.000Z",
    "end": "2026-10-18T22:00:00.000Z",
    "timeZone": "Europe/Paris"
  },
  "events": [
    { "id": 4, "calendarId": 1, "start": "2026-10-14T10:00:00.000Z", "duration": 60,
      "title": "Rendez-vous de projet", "description": null, "reminderTime": null }
  ]
}
```

Avec la même date, `day` renvoie `2026-10-13T22:00:00.000Z` → `2026-10-14T22:00:00.000Z` et `month` renvoie `2026-09-30T22:00:00.000Z` → `2026-10-31T23:00:00.000Z` (le passage à l'heure d'hiver le 25 octobre décale la fin d'une heure en UTC).

#### Gestion des membres

Les routes `/calendars/:calendarId/members` sont réservées au `proprietaire` (`403` pour les autres membres et les non-membres). Le droit du propriétaire ne peut être ni changé ni retiré (`400`). Un nom d'utilisateur inconnu, ou qui n'est pas membre de l'agenda, renvoie `404`. L'ajout d'un membre se fait toujours avec `POST /calendars/:calendarId/addUser/:userName/:permission`.

#### Suppression d'un agenda

`DELETE /calendars/:calendarId` est réservé au `proprietaire` (`403` pour les autres membres et les non-membres, `404` si l'agenda n'existe pas). Les membres et l'historique de l'agenda sont supprimés avec lui. Ses rendez-vous aussi, sauf ceux qui sont encore liés à un autre agenda : seul leur lien avec l'agenda supprimé disparaît.

#### Export et import iCalendar (.ics)

`GET /calendars/:calendarId/ics` est accessible à tous les membres (y compris `visiteur`) et renvoie le fichier en pièce jointe, nommé d'après l'agenda. Chaque rendez-vous devient un `VEVENT` en UTC, avec un `VALARM` s'il a un rappel. Un rendez-vous répété est écrit avec son fuseau (`DTSTART;TZID=Europe/Paris:…`) et un `RRULE` (`FREQ`, `INTERVAL`, `UNTIL`), pour que les autres agendas gardent la même heure locale après un changement d'heure. Ses occurrences retirées sont écrites en `EXDATE`, et une occurrence modifiée à part est exportée comme le rendez-vous séparé qu'elle est devenue.

`POST /calendars/:calendarId/ics` est réservé au `proprietaire` et aux `editeur`. Le corps est le texte brut du fichier, envoyé avec `Content-Type: text/calendar` (2 Mo au maximum). Le paramètre facultatif `timeZone` sert à lire les heures sans fuseau (`Europe/Paris` par défaut). L'import :

- reprend `DTSTART`, `DTEND` ou `DURATION`, `SUMMARY`, `DESCRIPTION` et le premier rappel `TRIGGER` avant le début ;
- gère les dates en UTC, avec `TZID`, sans fuseau, ou sur une journée entière (un fuseau Windows inconnu est remplacé par `timeZone`) ;
- reprend la répétition d'un `RRULE` simple : `FREQ` `DAILY`, `WEEKLY`, `MONTHLY` ou `YEARLY`, avec `INTERVAL`, `UNTIL` ou `COUNT`. Les options `BYDAY`, `BYMONTHDAY` et `BYMONTH` sont acceptées quand elles ne font que redire le jour du début (Google écrit par exemple `FREQ=WEEKLY;BYDAY=MO` pour un rendez-vous du lundi) ;
- reprend les occurrences retirées (`EXDATE`) et les occurrences modifiées : un `VEVENT` avec `RECURRENCE-ID` devient un rendez-vous séparé, et l'occurrence qu'il remplace est retirée de la série qui a le même `UID` dans le fichier ;
- importe une seule fois un rendez-vous dont la répétition ne peut pas être représentée (« le lundi et le mercredi », « le 2e mardi du mois »…), ignore les dates ajoutées (`RDATE`), et importe comme simple rendez-vous une occurrence modifiée dont la série n'est pas dans le fichier : ces cas sont comptés dans `simplified` ;
- ne recrée pas un rendez-vous déjà présent avec le même début, la même durée et le même titre (`duplicates`) ;
- ignore les `VEVENT` inutilisables, par exemple sans date ou qui finissent avant de commencer (`skipped`).

Un fichier vide ou qui n'est pas un iCalendar renvoie `400`.

`period.start` et `period.end` sont les bornes de la période en UTC (`end` exclu). `events` contient les rendez-vous qui chevauchent cette période, y compris ceux commencés avant son début, triés par date de début. Un rendez-vous répété y apparaît une fois par occurrence : chaque occurrence garde l'`id` du rendez-vous, son `start` est celui de l'occurrence et `seriesStart` celui de la première.

Erreurs : `400` pour un nom, un identifiant, une période, une date ou un fuseau invalide, `401` sans authentification valide ou si le compte connecté a été supprimé, `403` si l'utilisateur n'est pas membre du calendrier, `404` si le calendrier n'existe pas.

La page d'accueil range les calendriers de `GET /calendars` en deux zones : « Mes agendas » pour ceux dont l'utilisateur est `proprietaire`, et « Agendas partagés » pour ceux où un autre utilisateur l'a ajouté (`editeur` ou `visiteur`). Une zone vide affiche un message à la place de la liste.

La page `/calendarview/:calendarId` (ouverte depuis l'accueil) affiche l'agenda en vue jour, semaine ou mois, avec `GET /calendars/:calendarId/:period`. Les vues jour et semaine couvrent toute la journée (00h00 à 23h59), la grille défile et s'ouvre à 7h. En vue mois, cliquer sur un jour ouvre sa vue jour ; les jours des mois voisins (en grisé) affichent aussi leurs rendez-vous, récupérés avec la première et la dernière semaine de la grille. Le bouton `+` ouvre un formulaire qui crée un rendez-vous avec `POST /calendars/:calendarId/events` ; il n'apparaît que pour un `proprietaire` ou un `editeur`. Pour eux, cliquer sur un rendez-vous rouvre ce formulaire pour le modifier (`PATCH`) ou le supprimer (`DELETE`). Sans connexion, la page redirige vers `/connexion`.

### Routes rendez-vous

Ces routes utilisent le cookie `accessToken` obtenu à la connexion. Le calendrier doit déjà exister et l'utilisateur doit y être `proprietaire` ou `editeur` dans `calendarUser` ; un `visiteur` ne peut pas écrire. Les données viennent du corps JSON de la requête.

| Méthode | Route | Réponse |
| --- | --- | --- |
| `POST` | `/calendars/:calendarId/events` | `201` avec le rendez-vous créé. |
| `PATCH` | `/calendars/:calendarId/events/:eventId` | `200` avec le rendez-vous mis à jour. |
| `DELETE` | `/calendars/:calendarId/events/:eventId` | `204`, sans corps. |
| `PATCH` | `/calendars/:calendarId/events/:eventId/occurrences/:occurrenceStart` | `200` avec le rendez-vous séparé qui remplace cette occurrence. |
| `DELETE` | `/calendars/:calendarId/events/:eventId/occurrences/:occurrenceStart` | `204`, sans corps : cette occurrence est retirée de la série. |

Exemple de création dans le calendrier `1` :

```http
POST /calendars/1/events
Content-Type: application/json
Cookie: accessToken=<JWT de connexion>

{
  "start": "2026-10-15T09:00:00+02:00",
  "duration": 60,
  "title": "Rendez-vous de projet",
  "description": "Faire le point sur le sprint",
  "reminderTime": 15
}
```

`start` doit être une date ISO réelle avec un fuseau (`Z` ou un décalage), puis est enregistrée en UTC. `duration` est un entier strictement positif en minutes. `title` est un texte non vide. `description` est facultatif (texte ou `null`) et `reminderTime` est facultatif (entier supérieur ou égal à zéro, en minutes avant le rendez-vous, ou `null` pour aucun rappel).

La réponse contient `id`, `calendarId`, `start`, `duration`, `title`, `description`, `reminderTime` et `recurrence`. Les champs facultatifs absents à la création valent `null`.

#### Rendez-vous répétés

`recurrence` est facultatif : `null` (par défaut) pour un rendez-vous unique, ou un objet stocké dans la table `frequency2Event` :

```json
{ "frequency": "semaine", "interval": 2, "until": "2027-06-30", "timeZone": "Europe/Paris" }
```

- `frequency` : `jour`, `semaine`, `mois` ou `annee` (les fréquences `seconde`, `minute` et `heure` de la table ne sont pas proposées) ;
- `interval` : tous les N jours / semaines / mois / ans, entier de 1 à 999 (`1` par défaut) ;
- `until` : dernier jour (inclus) où une occurrence peut commencer, au format `AAAA-MM-JJ`, ou `null` pour une répétition sans fin (par défaut). Il ne peut pas être avant le jour du début ;
- `timeZone` : fuseau IANA dans lequel l'heure est gardée (`Europe/Paris` par défaut). Un cours à 10h reste à 10h après un changement d'heure, même si son heure UTC change.

Comme dans Google Agenda et la RFC 5545, « tous les mois le 31 » saute les mois qui n'ont pas de 31, et « tous les ans le 29 février » saute les années non bissextiles. Un rendez-vous ne peut pas durer plus longtemps que l'écart entre deux occurrences (`400`).

Une modification (`PATCH`) ou une suppression (`DELETE`) sur `/events/:eventId` s'applique à toute la série. Pour arrêter une série à partir d'une occurrence (« cette occurrence et les suivantes » dans l'interface), on change son `until` pour la veille de cette occurrence. Une `recurrence` envoyée en partie (par exemple `{"until":"2027-06-30"}`) garde les autres champs de la série.

Pour modifier toute la série depuis une de ses occurrences, envoyer `occurrenceStart` (début d'origine de l'occurrence) avec `start` (son nouveau début) : le serveur décale la série du même nombre de jours et lui donne la nouvelle heure locale, ce qui reste juste à travers un changement d'heure. `occurrenceStart` doit être une occurrence encore présente de la série (`404` sinon). Si la règle change dans le même `PATCH`, la série est décalée de la même façon puis suit sa nouvelle règle ; si la répétition est retirée (`"recurrence": null`), le rendez-vous unique prend simplement le `start` envoyé.

Si une modification ne laisse plus aucune occurrence (par exemple `until` avant la seule occurrence restante), le rendez-vous est supprimé et la réponse contient `"deleted": true`.

Pour une seule occurrence, `:occurrenceStart` est son début en ISO (le `start` renvoyé par la période, par exemple `2026-12-08T09:00:00.000Z`, à encoder dans l'URL) :

- `DELETE …/occurrences/:occurrenceStart` la retire de la série (table `eventException`). Si c'était la dernière occurrence d'une série qui a une fin, le rendez-vous est supprimé ;
- `PATCH …/occurrences/:occurrenceStart` la retire de la série et crée à sa place un rendez-vous séparé, rattaché aux mêmes calendriers. Le corps accepte `start`, `duration`, `title`, `description` et `reminderTime` ; les champs absents reprennent ceux de la série (et `start` celui de l'occurrence). `recurrence` est refusé.

Une occurrence inexistante ou déjà retirée renvoie `404`, un rendez-vous qui ne se répète pas `400`. Les droits sont les mêmes que pour modifier la série.

Quand la série est décalée (même fréquence, même intervalle, même fuseau), les occurrences retirées la suivent : la 3e occurrence supprimée reste la 3e, à sa nouvelle date. Si la fréquence, l'intervalle ou le fuseau changent, elles sont abandonnées ; les rendez-vous séparés restent.

Pour modifier uniquement le titre, envoyer par exemple `PATCH /calendars/1/events/5` avec `{"title":"Nouveau titre"}`. Les champs absents restent inchangés. Pour effacer une description ou un rappel, envoyer explicitement `null`. Un corps vide ou un champ inconnu est refusé.

Un rendez-vous peut être lié à plusieurs calendriers. Sa modification ou sa suppression concerne le rendez-vous complet et nécessite donc les droits d'écriture sur **tous** ses calendriers. La suppression enlève aussi ses liens avec les calendriers, tags et fréquences grâce aux clés étrangères.

Les erreurs sont renvoyées en JSON : `400` pour des données, identifiants ou un JSON invalides, `401` sans authentification valide, `403` sans droits, `404` si le calendrier ou le rendez-vous dans ce calendrier n'existe pas, `413` si le corps dépasse la limite Express de 100 Ko, et `500` pour une erreur interne.

### Mots de passe

On utilise Argon2id côté serveur, recommandé aujourd'hui pour stocker les mots de passe plutôt qu'un SHA-256 seul comme vu en cours ([recommandations OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)). Les paramètres utilisés sont 19 Mio de mémoire, 2 passages et un parallélisme de 1, le minimum recommandé par OWASP. La bibliothèque génère un sel aléatoire et stocke le sel et les paramètres avec le hash dans `password_hash`.

À la connexion, `argon2.verify` vérifie la valeur reçue avec le hash enregistré. 

### Tests

```sh
npm test
```

Les tests utilisent SQLite en mémoire et ne modifient pas `server/database/app.db`.
