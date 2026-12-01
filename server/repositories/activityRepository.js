function toActivity(row) {
    return {
        id: row.id,
        userId: row.user_id,
        username: row.username,
        description: row.description,
        date: row.date,
        action: row.action,
        eventId: row.event_id,
        details: JSON.parse(row.details)
    };
}

/**
 * Convertit les lignes SQL en entrées d'historique utilisées par les services.
 */
export class ActivityRepository {
    /**
     * @param {import("../dao/activityDao.js").ActivityDAO} activityDao DAO de l'historique
     */
    constructor(activityDao) {
        this.activityDao = activityDao;
    }

    record(activity) {
        return this.activityDao.record(activity);
    }

    findByCalendar(calendarId) {
        return this.activityDao.findByCalendar(calendarId).map(toActivity);
    }
}
