/**
 * Requêtes SQL pour l'historique des actions sur les calendriers.
 */
export class ActivityDAO {
    /**
     * @param {import("better-sqlite3").Database} database Base SQLite
     */
    constructor(database) {
        this.database = database;
    }

    /**
     * Enregistre une action et son lien au calendrier dans une seule transaction.
     */
    record({ userId, calendarId, action, eventId = null, details, description }) {
        return this.database.transaction(() => {
            const actor = this.database.prepare("SELECT username FROM user WHERE id = ?").get(userId);
            if (!actor) {
                throw new Error("Impossible d'enregistrer l'historique : utilisateur introuvable.");
            }

            const result = this.database.prepare(`
                INSERT INTO logs (user_id, actor_username, description, action, event_id, details)
                VALUES (?, ?, ?, ?, ?, ?)
            `).run(userId, actor.username, description, action, eventId, JSON.stringify(details));

            this.database.prepare(`
                INSERT INTO history2Calendar (logs_id, calendar_id) VALUES (?, ?)
            `).run(result.lastInsertRowid, calendarId);

            return result.lastInsertRowid;
        })();
    }

    /**
     * Renvoie l'historique du calendrier, du plus récent au plus ancien.
     */
    findByCalendar(calendarId) {
        return this.database.prepare(`
            SELECT logs.id, logs.user_id, logs.actor_username AS username, logs.description, logs.date,
                logs.action, logs.event_id, logs.details
            FROM history2Calendar
            JOIN logs ON logs.id = history2Calendar.logs_id
            WHERE history2Calendar.calendar_id = ?
            ORDER BY logs.date DESC, logs.id DESC
        `).all(calendarId);
    }
}
