/**
 * Enregistre les actions métier et expose l'historique d'un calendrier.
 */
export class ActivityService {
    /**
     * @param {import("../repositories/activityRepository.js").ActivityRepository} activityRepository
     * Repository de l'historique
     */
    constructor(activityRepository) {
        this.activityRepository = activityRepository;
    }

    record(userId, calendarId, action, description, details = {}, eventId = null) {
        return this.activityRepository.record({
            userId,
            calendarId,
            action,
            description,
            details,
            eventId
        });
    }

    findByCalendar(calendarId) {
        return this.activityRepository.findByCalendar(calendarId);
    }
}
