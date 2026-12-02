// Colonnes lues pour un RDV : le RDV, son calendrier et sa répétition éventuelle
const EVENT_COLUMNS = `
    event.id, event.start, event.duration, event.title, event.description, event.location, event.reminderTime,
    calendar2Event.calendar_id, frequency.label AS frequency, frequency2Event.repeat_interval,
    frequency2Event.repeat_until, frequency2Event.time_zone`;

// Un RDV sans répétition n'a pas de ligne dans frequency2Event : on garde ses colonnes à NULL
const RECURRENCE_JOIN = `
    LEFT JOIN frequency2Event ON frequency2Event.event_id = event.id
    LEFT JOIN frequency ON frequency.id = frequency2Event.frequency_id`;

/**
 * Les requêtes SQL des rendez-vous et de leurs liens avec les calendriers.
 */
export class EventDAO {
    /**
     * @param {import("better-sqlite3").Database} database Base SQLite
     */
    constructor(database) {
        this.database = database;
    }

    /**
     * On regroupe les vérifications et l'écriture pour éviter qu'un droit change entre les deux.
     * Le callback doit rester synchrone, comme les requêtes better-sqlite3.
     */
    transaction(callback) {
        return this.database.transaction(callback).immediate();
    }

    /**
     * Renvoie le calendrier et le droit de cet utilisateur, même s'il n'est pas membre.
     */
    findCalendarAccess(calendarId, userId) {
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
     * On cherche le RDV dans le calendrier demandé, pas seulement par son id.
     */
    findById(calendarId, eventId) {
        return this.database.prepare(`
            SELECT ${EVENT_COLUMNS}
            FROM event
            JOIN calendar2Event ON calendar2Event.event_id = event.id
            ${RECURRENCE_JOIN}
            WHERE calendar2Event.calendar_id = ? AND event.id = ?
        `).get(calendarId, eventId);
    }

    /**
     * Un même RDV peut être partagé : on récupère les droits sur tous ses calendriers.
     */
    findLinkedCalendarAccess(eventId, userId) {
        return this.database.prepare(`
            SELECT calendar2Event.calendar_id, permissionType.label AS permission
            FROM calendar2Event
            LEFT JOIN calendarUser
                ON calendarUser.calendar_id = calendar2Event.calendar_id
                AND calendarUser.user_id = ?
            LEFT JOIN permissionType ON permissionType.id = calendarUser.permission_id
            WHERE calendar2Event.event_id = ?
            ORDER BY calendar2Event.calendar_id
        `).all(userId, eventId);
    }

    /**
     * Tous les RDV du calendrier, pour l'export et pour repérer les doublons à l'import.
     */
    findAllByCalendar(calendarId) {
        return this.database.prepare(`
            SELECT ${EVENT_COLUMNS}
            FROM event
            JOIN calendar2Event ON calendar2Event.event_id = event.id
            ${RECURRENCE_JOIN}
            WHERE calendar2Event.calendar_id = ?
            ORDER BY event.start, event.id
        `).all(calendarId);
    }

    /**
     * Recherche les rendez-vous de l'agenda et récupère leur auteur depuis l'historique.
     * Renvoie les RDV simples (au plus « limit ») puis toutes les séries répétées candidates.
     */
    searchByCalendar(calendarId, { query, from, to, limit }) {
        const conditions = ["calendar2Event.calendar_id = ?"];
        const values = [calendarId];

        if (query) {
            const pattern = `%${query.replace(/[!%_]/g, "!$&")}%`;
            conditions.push(`(
                event.title LIKE ? ESCAPE '!' COLLATE NOCASE
                OR COALESCE(event.description, '') LIKE ? ESCAPE '!' COLLATE NOCASE
            )`);
            values.push(pattern, pattern);
        }
        // RDV simples : leur début doit tomber dans la période ; SQL trie et limite
        const single = [...conditions, "frequency2Event.event_id IS NULL"];
        const singleValues = [...values];
        if (from) {
            single.push("event.start >= ?");
            singleValues.push(from);
        }
        if (to) {
            single.push("event.start < ?");
            singleValues.push(to);
        }

        // RDV répétés : toutes les séries qui peuvent avoir une occurrence dans la période.
        // Le service choisit ensuite l'occurrence à montrer (sans limite ici : une série compte pour un résultat).
        const recurring = [...conditions, "frequency2Event.event_id IS NOT NULL"];
        const recurringValues = [...values];
        if (to) {
            recurring.push("event.start < ?");
            recurringValues.push(to);
        }
        if (from) {
            recurring.push("(frequency2Event.repeat_until IS NULL OR frequency2Event.repeat_until >= ?)");
            recurringValues.push(from);
        }

        const select = where => `
            SELECT ${EVENT_COLUMNS},
                (
                    WITH creator_logs AS (
                        SELECT creator.actor_username, creator.date, creator.id
                        FROM logs AS creator
                        WHERE creator.action = 'event_created' AND creator.event_id = event.id
                        UNION ALL
                        SELECT importer.actor_username, importer.date, importer.id
                        FROM logs AS importer
                        JOIN json_each(
                            CASE WHEN json_valid(importer.details) THEN importer.details ELSE '{}' END,
                            '$.events'
                        ) AS imported_event
                        WHERE importer.action = 'ics_imported'
                            AND CAST(json_extract(imported_event.value, '$.id') AS INTEGER) = event.id
                        UNION ALL
                        -- Occurrence modifiée à part : le RDV séparé est créé par ce log
                        SELECT detacher.actor_username, detacher.date, detacher.id
                        FROM logs AS detacher
                        WHERE detacher.action = 'event_occurrence_updated'
                            AND json_valid(detacher.details)
                            AND CAST(json_extract(detacher.details, '$.event.id') AS INTEGER) = event.id
                    )
                    SELECT actor_username
                    FROM creator_logs
                    ORDER BY date DESC, id DESC
                    LIMIT 1
                ) AS creator_username
            FROM event
            JOIN calendar2Event ON calendar2Event.event_id = event.id
            ${RECURRENCE_JOIN}
            WHERE ${where.join(" AND ")}
            ORDER BY event.start, event.id`;

        return [
            ...this.database.prepare(`${select(single)} LIMIT ?`).all(...singleValues, limit),
            ...this.database.prepare(select(recurring)).all(...recurringValues)
        ];
    }

    /**
     * On ajoute le RDV et son lien ensemble, pour ne pas laisser de RDV sans calendrier.
     */
    create(calendarId, {
        start, duration, title, description = null, location = null, reminderTime = null, recurrence = null
    }) {
        return this.transaction(() => {
            const result = this.database.prepare(`
                INSERT INTO event (start, duration, title, description, location, reminderTime)
                VALUES (?, ?, ?, ?, ?, ?)
            `).run(start, duration, title, description, location, reminderTime);

            this.database.prepare(`
                INSERT INTO calendar2Event (calendar_id, event_id) VALUES (?, ?)
            `).run(calendarId, result.lastInsertRowid);
            this.setRecurrence(result.lastInsertRowid, recurrence);

            return this.findById(calendarId, result.lastInsertRowid);
        });
    }

    /**
     * Le service a déjà fusionné les champs : ici on écrit le RDV complet.
     */
    update(calendarId, eventId, {
        start, duration, title, description, location, reminderTime, recurrence = null
    }) {
        const result = this.database.prepare(`
            UPDATE event
            SET start = ?, duration = ?, title = ?, description = ?, location = ?, reminderTime = ?
            WHERE id = ? AND EXISTS (
                SELECT 1 FROM calendar2Event
                WHERE calendar_id = ? AND event_id = event.id
            )
        `).run(start, duration, title, description, location, reminderTime, eventId, calendarId);
        if (result.changes > 0) this.setRecurrence(eventId, recurrence);

        return this.findById(calendarId, eventId);
    }

    /**
     * Supprime le RDV lui-même ; les liens sont supprimés par les clés étrangères.
     */
    delete(calendarId, eventId) {
        const result = this.database.prepare(`
            DELETE FROM event
            WHERE id = ? AND EXISTS (
                SELECT 1 FROM calendar2Event
                WHERE calendar_id = ? AND event_id = event.id
            )
        `).run(eventId, calendarId);

        return result.changes > 0;
    }

    /**
     * Remplace la répétition du RDV (null la retire). Un RDV a au plus une répétition.
     * @param {number} eventId Identifiant du RDV
     * @param {?{ frequency: string, interval: number, until: ?string, timeZone: string }} recurrence
     * Répétition avec until en ISO UTC
     */
    setRecurrence(eventId, recurrence) {
        this.database.prepare("DELETE FROM frequency2Event WHERE event_id = ?").run(eventId);
        if (!recurrence) return;

        const { frequency, interval, until, timeZone } = recurrence;
        const result = this.database.prepare(`
            INSERT INTO frequency2Event (frequency_id, event_id, repeat_interval, repeat_until, time_zone)
            SELECT id, ?, ?, ?, ? FROM frequency WHERE label = ?
        `).run(eventId, interval, until, timeZone, frequency);
        if (result.changes === 0) {
            throw new Error(`La fréquence ${frequency} est absente de la table frequency.`);
        }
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

    /**
     * Retire une occurrence de la série (sans effet si elle l'est déjà)
     * @param {number} eventId Identifiant du RDV répété
     * @param {string} occurrenceStart Début de l'occurrence, ISO UTC
     */
    addException(eventId, occurrenceStart) {
        this.database.prepare(`
            INSERT OR IGNORE INTO eventException (event_id, occurrence_start) VALUES (?, ?)
        `).run(eventId, occurrenceStart);
    }

    /**
     * Remplace toutes les occurrences retirées de la série
     * @param {number} eventId Identifiant du RDV répété
     * @param {string[]} occurrenceStarts Débuts des occurrences, ISO UTC
     */
    setExceptions(eventId, occurrenceStarts) {
        this.database.prepare("DELETE FROM eventException WHERE event_id = ?").run(eventId);
        for (const start of occurrenceStarts) this.addException(eventId, start);
    }

    /**
     * Rattache un RDV à un calendrier de plus (sans effet s'il y est déjà)
     */
    linkToCalendar(eventId, calendarId) {
        this.database.prepare(`
            INSERT OR IGNORE INTO calendar2Event (calendar_id, event_id) VALUES (?, ?)
        `).run(calendarId, eventId);
    }
}
