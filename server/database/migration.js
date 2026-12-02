/**
 * Applique les évolutions du schéma aux bases déjà initialisées.
 * @param {import("better-sqlite3").Database} database Base SQLite
 */
export function migrateDatabase(database) {
    database.transaction(() => {
        const columns = new Set(
            database.prepare("PRAGMA table_info(logs)").all().map(column => column.name)
        );

        if (!columns.has("action")) {
            database.exec("ALTER TABLE logs ADD COLUMN action TEXT NOT NULL DEFAULT 'legacy'");
        }
        if (!columns.has("event_id")) {
            database.exec("ALTER TABLE logs ADD COLUMN event_id INTEGER");
        }
        if (!columns.has("details")) {
            database.exec("ALTER TABLE logs ADD COLUMN details TEXT NOT NULL DEFAULT '{}'");
        }

        const eventColumns = new Set(
            database.prepare("PRAGMA table_info(event)").all().map(column => column.name)
        );
        if (eventColumns.size > 0 && !eventColumns.has("location")) {
            database.exec("ALTER TABLE event ADD COLUMN location TEXT");
        }

    })();

    const columns = new Set(
        database.prepare("PRAGMA table_info(logs)").all().map(column => column.name)
    );
    if (!columns.has("actor_username")) {
        database.pragma("foreign_keys = OFF");
        try {
            database.transaction(() => {
                database.exec(`
                    CREATE TABLE logs_rebuilt (
                        id INTEGER PRIMARY KEY,
                        user_id TEXT,
                        actor_username TEXT NOT NULL,
                        description TEXT NOT NULL,
                        date TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
                        action TEXT NOT NULL DEFAULT 'legacy',
                        event_id INTEGER,
                        details TEXT NOT NULL DEFAULT '{}',
                        FOREIGN KEY (user_id) REFERENCES user(id) ON DELETE SET NULL
                    );
                    INSERT INTO logs_rebuilt
                        (id, user_id, actor_username, description, date, action, event_id, details)
                    SELECT logs.id, CASE WHEN user.id IS NULL THEN NULL ELSE logs.user_id END,
                        COALESCE(user.username, 'Utilisateur inconnu'),
                        logs.description, logs.date,
                        logs.action, logs.event_id, logs.details
                    FROM logs
                    LEFT JOIN user ON user.id = logs.user_id;
                    DROP TABLE logs;
                    ALTER TABLE logs_rebuilt RENAME TO logs;
                `);
            })();
        } finally {
            database.pragma("foreign_keys = ON");
        }
    }

    // Occurrences retirées d'un rendez-vous répété (voir schema.sql)
    database.exec(`
        CREATE TABLE IF NOT EXISTS eventException (
            event_id INTEGER NOT NULL,
            occurrence_start TEXT NOT NULL,
            PRIMARY KEY (event_id, occurrence_start),
            FOREIGN KEY (event_id) REFERENCES event(id) ON DELETE CASCADE
        );
    `);

    database.exec(`
        CREATE INDEX IF NOT EXISTS idx_history2Calendar_calendar
            ON history2Calendar (calendar_id, logs_id);
        CREATE INDEX IF NOT EXISTS idx_logs_date ON logs (date, id);
        CREATE INDEX IF NOT EXISTS idx_logs_event_creator ON logs (action, event_id, date, id);
    `);
}
