/**
 * Les requêtes SQL des calendriers et de leurs membres.
 */
export class CalendarDAO {
    
    /**
     * @param {import("better-sqlite3").Database} database Base SQLite
     */
    constructor(database) {
        this.database = database;
    }

    /**
     * Exécute le callback dans une transaction.
     * Le callback doit rester synchrone, comme les requêtes better-sqlite3.
     * @param {Function} callback Fonction à exécuter dans la transaction
     * @param {boolean} [immediate=false] true pour prendre le verrou d'écriture dès le début
     * @returns {*} Valeur renvoyée par le callback
     */
    transaction(callback, immediate = false) {
        const transaction = this.database.transaction(callback);
        return immediate ? transaction.immediate() : transaction();
    }

    /**
     * Vérifie que l'utilisateur existe encore dans la table user
     * @param {string} userId Identifiant de l'utilisateur
     * @returns {boolean} true si l'utilisateur existe
     */
    userExists(userId) {
        return this.database.prepare("SELECT 1 FROM user WHERE id = ?").get(userId) !== undefined;
    }

    /**
     * Renvoie le calendrier et le droit de cet utilisateur
     * @param {number} calendarId Identifiant du calendrier
     * @param {string} userId Identifiant de l'utilisateur
     * @returns {{ id: number, name: string, permission: ?string } | undefined}
     * La ligne trouvée (permission vaut null si l'utilisateur n'est pas membre), ou undefined
     */
    findAccess(calendarId, userId) {
        return this.database.prepare(`
            SELECT calendar.id, calendar.name, permissionType.label AS permission
            FROM calendar
            LEFT JOIN calendarUser
                ON calendarUser.calendar_id = calendar.id AND calendarUser.user_id = ?
            LEFT JOIN permissionType ON permissionType.id = calendarUser.permission_id
            WHERE calendar.id = ?
        `).get(userId, calendarId);
    }

    /**
     * Récupère les calendriers visibles par un utilisateur, avec son niveau d'accès.
     * @param {string} userId Identifiant de l'utilisateur
     * @returns {{ id: number, name: string, permission: string }[]} Calendriers accessibles, triés par nom
     */
    findVisibleByUser(userId) {
        return this.database.prepare(`
            SELECT calendar.id, calendar.name, permissionType.label AS permission
            FROM calendar
            JOIN calendarUser ON calendarUser.calendar_id = calendar.id
            JOIN permissionType ON permissionType.id = calendarUser.permission_id
            WHERE calendarUser.user_id = ?
            ORDER BY calendar.name COLLATE NOCASE, calendar.id
        `).all(userId);
    }

    /**
     * Récupère les rendez-vous du calendrier qui chevauchent la période [start, end[.
     * Les dates sont toutes au format ISO UTC avec millisecondes, on peut donc les comparer comme du texte.
     * @param {number} calendarId Identifiant du calendrier
     * @param {string} start Début de la période (inclus), en ISO UTC
     * @param {string} end Fin de la période (exclue), en ISO UTC
     * @returns {{ id: number, start: string, duration: number, title: string, description: ?string,
     * reminderTime: ?number, calendar_id: number }[]} Les lignes trouvées, triées par date de début
     */
    findEvents(calendarId, start, end) {
        // Un RDV répété est gardé s'il a commencé avant la fin de la période et que sa répétition
        // n'est pas terminée avant son début : le service calcule ensuite ses occurrences
        return this.database.prepare(`
            SELECT event.id, event.start, event.duration, event.title,
                event.description, event.reminderTime, calendar2Event.calendar_id,
                frequency.label AS frequency, frequency2Event.repeat_interval,
                frequency2Event.repeat_until, frequency2Event.time_zone
            FROM event
            JOIN calendar2Event ON calendar2Event.event_id = event.id
            LEFT JOIN frequency2Event ON frequency2Event.event_id = event.id
            LEFT JOIN frequency ON frequency.id = frequency2Event.frequency_id
            WHERE calendar2Event.calendar_id = ?
                AND event.start < ?
                AND (
                    strftime('%Y-%m-%dT%H:%M:%fZ', event.start, '+' || event.duration || ' minutes') > ?
                    OR (frequency2Event.event_id IS NOT NULL AND (
                        frequency2Event.repeat_until IS NULL
                        OR strftime('%Y-%m-%dT%H:%M:%fZ', frequency2Event.repeat_until,
                            '+' || event.duration || ' minutes') > ?
                    ))
                )
            ORDER BY event.start, event.id
        `).all(calendarId, end, start, start);
    }

    /**
     * Change le nom du calendrier
     * @param {number} calendarId Identifiant du calendrier
     * @param {string} name Nouveau nom
     * @returns {boolean} true si le calendrier a été trouvé et mis à jour
     */
    rename(calendarId, name) {
        const result = this.database.prepare(
            "UPDATE calendar SET name = ? WHERE id = ?"
        ).run(name, calendarId);

        return result.changes > 0;
    }

    /**
     * Ajoute le calendrier et son premier membre ensemble
     * @param {string} name Nom du calendrier
     * @param {string} userId Identifiant de l'utilisateur à rattacher
     * @param {string} permission Label de la permission donnée à cet utilisateur
     * @returns {{ id: number, name: string, permission: string }} Le calendrier créé avec le droit de l'utilisateur
     * @throws {Error} Si la permission n'existe pas dans permissionType
     */
    create(name, userId, permission) {
        return this.database.transaction(() => {
            const result = this.database.prepare(
                "INSERT INTO calendar (name) VALUES (?)"
            ).run(name);

            const link = this.addUser(result.lastInsertRowid, userId, permission);

            // Sans cette vérification, une permission absente donnerait un calendrier sans membre.
            if (link.changes === 0) {
                throw new Error(`La permission ${permission} est absente de la table permissionType.`);
            }

            return this.findAccess(result.lastInsertRowid, userId);
        })();
    }

    /**
     * Ajoute un utilisateur à un calendrier avec le type de permission donné
     * @param {number} calendarId Identifiant du calendrier
     * @param {string} userId Identifiant de l'utilisateur à rattacher
     * @param {string} permission Label de la permission donnée à cet utilisateur
     * @returns {import("better-sqlite3").RunResult} Résultat de l'insertion (changes vaut 0 si la permission est inconnue)
     */
    addUser(calendarId, userId, permission) {
        return this.database.prepare(`
            INSERT INTO calendarUser (calendar_id, user_id, permission_id)
            SELECT ?, ?, id FROM permissionType WHERE label = ?
        `).run(calendarId, userId, permission);
    }

    /**
     * Supprime le calendrier et les rendez-vous qui n'appartiennent qu'à lui
     * Un rendez-vous encore lié à un autre calendrier est gardé : seul son lien disparaît
     * Les membres, les liens et l'historique sont supprimés par les clés étrangères (ON DELETE CASCADE)
     * @param {number} calendarId Identifiant du calendrier
     * @returns {boolean} true si le calendrier existait et a été supprimé
     */
    delete(calendarId) {
        this.database.prepare(`
            DELETE FROM event
            WHERE id IN (SELECT event_id FROM calendar2Event WHERE calendar_id = ?)
                AND NOT EXISTS (
                    SELECT 1 FROM calendar2Event AS other
                    WHERE other.event_id = event.id AND other.calendar_id <> ?
                )
        `).run(calendarId, calendarId);

        this.database.prepare(`
            DELETE FROM logs
            WHERE id IN (
                SELECT logs_id FROM history2Calendar WHERE calendar_id = ?
            )
            AND NOT EXISTS (
                SELECT 1 FROM history2Calendar AS other
                WHERE other.logs_id = logs.id AND other.calendar_id <> ?
            )
        `).run(calendarId, calendarId);
        const result = this.database.prepare("DELETE FROM calendar WHERE id = ?").run(calendarId);
        return result.changes > 0;
    }

    /**
     * Liste les membres du calendrier avec leur droit, le propriétaire en premier
     * @param {number} calendarId Identifiant du calendrier
     * @returns {{ username: string, permission: string }[]} Membres triés par nom
     */
    findMembers(calendarId) {
        return this.database.prepare(`
            SELECT user.username, permissionType.label AS permission
            FROM calendarUser
            JOIN user ON user.id = calendarUser.user_id
            JOIN permissionType ON permissionType.id = calendarUser.permission_id
            WHERE calendarUser.calendar_id = ?
            ORDER BY permissionType.label = 'proprietaire' DESC, user.username COLLATE NOCASE
        `).all(calendarId);
    }

    /**
     * Renvoie un membre du calendrier avec son droit
     * @param {number} calendarId Identifiant du calendrier
     * @param {string} userId Identifiant de l'utilisateur
     * @returns {{ username: string, permission: string } | undefined} Le membre, ou undefined s'il n'en fait pas partie
     */
    findMember(calendarId, userId) {
        return this.database.prepare(`
            SELECT user.username, permissionType.label AS permission
            FROM calendarUser
            JOIN user ON user.id = calendarUser.user_id
            JOIN permissionType ON permissionType.id = calendarUser.permission_id
            WHERE calendarUser.calendar_id = ? AND calendarUser.user_id = ?
        `).get(calendarId, userId);
    }

    /**
     * Change le droit d'un membre
     * @param {number} calendarId Identifiant du calendrier
     * @param {string} userId Identifiant du membre
     * @param {string} permission Label du nouveau droit
     * @returns {boolean} true si le membre a été trouvé et le droit existe
     */
    updateMemberPermission(calendarId, userId, permission) {
        const result = this.database.prepare(`
            UPDATE calendarUser
            SET permission_id = (SELECT id FROM permissionType WHERE label = ?)
            WHERE calendar_id = ? AND user_id = ?
                AND EXISTS (SELECT 1 FROM permissionType WHERE label = ?)
        `).run(permission, calendarId, userId, permission);

        return result.changes > 0;
    }

    /**
     * Retire un membre du calendrier
     * @param {number} calendarId Identifiant du calendrier
     * @param {string} userId Identifiant du membre
     * @returns {boolean} true si le membre a été retiré
     */
    removeMember(calendarId, userId) {
        const result = this.database.prepare(
            "DELETE FROM calendarUser WHERE calendar_id = ? AND user_id = ?"
        ).run(calendarId, userId);

        return result.changes > 0;
    }

    /**
     * Occurrences retirées de plusieurs RDV répétés, en une requête
     * @param {number[]} eventIds Identifiants des RDV
     * @returns {{ event_id: number, occurrence_start: string }[]} Lignes triées par date
     */
    findExceptionsFor(eventIds) {
        if (eventIds.length === 0) return [];
        return this.database.prepare(`
            SELECT event_id, occurrence_start FROM eventException
            WHERE event_id IN (SELECT value FROM json_each(?))
            ORDER BY event_id, occurrence_start
        `).all(JSON.stringify(eventIds));
    }

    getEveryAccessibleCalendar(userId) {
        return this.database.prepare(
            `SELECT calendar_id, Calendar.name FROM CalendarUser 
                JOIN Calendar ON Calendar.id = CalendarUser.calendar_id 
                WHERE user_id = ?`
        ).all(userId);
    }
}
