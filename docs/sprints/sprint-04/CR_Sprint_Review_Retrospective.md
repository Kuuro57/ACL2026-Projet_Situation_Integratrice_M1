## Sprint review

Les 14 fonctionnalités du backlog ont été réalisées, y compris l’historique des modifications reporté du sprint 3. Grâce à une semaine supplémentaire accordée jusqu’au 09/12, 21 pull requests (fonctionnalités, ajouts hors backlog, correctifs et refonte graphique) ont été mergées entre le 21/11 et le 09/12. Le projet est désormais complet.

| ID | fonctionnalité | priorité | Sprint | Status |
| ----- | ----- | ----- | ----- | ----- |
| 1 | Connecter automatiquement l’utilisateur lors de la création d’un compte | 1 | 4 | Terminée |
| 2 | Zone “Mes agendas” et “Agendas partagés” | 1 | 4 | Terminée |
| 3 | Agenda par défaut à la création d’un compte | 1 | 4 | Terminée |
| 4 | Ajouter un RDV en cliquant sur un endroit de l’agenda | 3 | 4 | Terminée |
| 5 | Supprimer agenda | 1 | 4 | Terminée |
| 6 | Visualisation d’événements sous forme de liste cliquable (pour le filtrage) | 2 | 4 | Terminée |
| 7 | Filtre de recherche par texte | 3 | 4 | Terminée |
| 8 | Filtre de recherche par agenda | 5 | 4 | Terminée |
| 9 | Panel de gestion des rôles des utilisateurs partagés | 1 | 4 | Terminée |
| 10 | Gestion des chevauchements des RDV | 1 | 4 | Terminée |
| 11 | Log et vision de l’historique des modifications d’agendas | 3 | 4 | Terminée (reportée du sprint 3) |
| 12 | Export/Import agenda en .ics | 7 | 4 | Terminée |
| 13 | Visualisation de plusieurs agendas à la fois | 1 | 4 | Terminée |
| 14 | Rendez-vous récurrent | 7 | 4 | Terminée |

**Compte et page d’accueil :** après la création d’un compte, l’utilisateur est connecté directement. L’accueil sépare « Mes agendas » et « Agendas partagés ». S’il n’a encore aucun agenda, il lui demande comment nommer le premier (« Mon agenda » est proposé par défaut). Hors backlog, une barre de recherche permet de retrouver un agenda par son nom, et la création d’un agenda (y compris le premier) redirige désormais directement vers celui-ci.

**Gestion des agendas :** un agenda se supprime depuis l’accueil ou depuis sa page. Pour ne pas multiplier les boutons, les actions sur un agenda sont regroupées dans un menu déroulant « Actions » sur l’accueil, tandis que sur la page d’un agenda, le bouton « Partager » reste directement accessible et les autres actions (renommage, historique, import/export `.ics`, suppression) sont rassemblées dans un menu déroulant « ⋯ ». Le propriétaire dispose d’un panneau de partage pour ajouter une personne en éditeur ou en visiteur, changer son droit ou lui retirer l’accès. Il peut aussi consulter l’historique des modifications de l’agenda : création, renommage, partage, rendez-vous ajoutés, modifiés ou supprimés, imports, avec l’auteur et la date de chaque action.

**Rendez-vous :**
- Cliquer sur un créneau vide crée un rendez-vous à cette heure, avec un aperçu au survol.
- Les rendez-vous qui se chevauchent s’affichent côte à côte au lieu de se recouvrir.
- Hors backlog, une barre rouge indique l’heure actuelle dans les vues jour et semaine, et la case du jour est mise en évidence dans la vue mois.
- Un rendez-vous peut se répéter tous les jours, toutes les semaines, tous les mois ou tous les ans, avec un intervalle (« toutes les 2 semaines ») et une date de fin facultative. L’heure locale est conservée au changement d’heure. On peut modifier ou supprimer une seule occurrence, une occurrence et les suivantes, ou toute la série.
- Hors backlog, un champ « lieu » facultatif a été ajouté aux rendez-vous (formulaire, affichage dans la grille et prise en charge dans l’import/export `.ics`).
- Un utilisateur ayant le droit visiteur peut désormais cliquer sur un rendez-vous pour en consulter les détails en lecture seule, sans pouvoir le modifier ni le supprimer.

**Recherche et vues :**
- Un panneau de recherche filtre les rendez-vous par texte (titre ou description) et par période. Les résultats s’affichent dans une liste cliquable qui ouvre le rendez-vous dans la vue jour.
- Plusieurs agendas peuvent être affichés en même temps, chacun avec sa couleur. La recherche porte alors sur tous les agendas affichés.

**Import/Export .ics :** un agenda s’exporte au format iCalendar et un fichier .ics peut être importé, ce qui le rend compatible avec Google Agenda, Apple Calendrier ou Outlook. Les rendez-vous récurrents et leurs exceptions sont pris en charge, et réimporter un même fichier ne crée pas de doublons.

**Démarrage (hors backlog) :** conformément au sujet, l’application démarre avec un simple `npm start`. Au premier lancement, le fichier `.env` et sa clé secrète sont générés automatiquement s’ils n’existent pas.

**Interface et style (semaine supplémentaire, hors backlog) :**
- Refonte globale du CSS et de la mise en page du calendrier avec un style plus clair et épuré (grille, cartes de rendez-vous, fenêtres modales, badge de rôle, boutons et panneau de recherche repliable).
- Ajout d’une barre latérale dédiée sur la page calendrier regroupant le bouton « Nouveau rendez-vous » et la section « Agendas affichés » (liste des agendas actifs avec leurs couleurs et bouton « Afficher un autre agenda »).
- Création d’un en-tête commun (`header.css`) partagé entre l’accueil et la vue calendrier, affichant le titre de l’application, le fil d’Ariane, l’avatar et le nom de l’utilisateur connecté ainsi que le bouton de déconnexion.

\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_\_

## Rétrospective :

Le point avec les professeurs nous a fait prendre conscience qu’il manquait beaucoup trop de fonctionnalités à notre projet. Nous avons réagi tout de suite, sans attendre la fin des deux semaines du sprint en cours. Juste après le rendez-vous, nous avons rédigé le backlog du sprint 4 et l’avons rentré proprement dans GitHub Project. Le développement a pu commencer immédiatement.

Cette réactivité a payé car tout le backlog a été terminé, et nous avons rattrapé une grande partie du retard accumulé lors des sprints précédents.

La communication de l’équipe s’est fortement améliorée, ce qui était notre principal problème au sprint 1, 2 et surtout 3. Nous échangeons désormais mieux sur Discord, chacun y annonce ses pull requests dès qu’elles sont poussées et y pose directement ses questions. Les blocages sont levés plus vite et les relectures se font au fur et à mesure.

La semaine supplémentaire (du 03/12 au 09/12) a été mise à profit pour soigner l’expérience utilisateur (redirection automatique après création d’agenda, ajout du champ lieu, consultation en lecture seule pour les visiteurs) et réaliser une refonte du CSS et de l’ergonomie générale (barre latérale dédiée et en-tête commun). Un oubli lors de la résolution d’un conflit de merge sur cette refonte graphique a nécessité un correctif rapide en toute fin de sprint, ce qui nous rappelle l’importance de revérifier les fonctionnalités existantes après les gros merges.
