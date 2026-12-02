import { recurrenceFromRow, recurrenceToRow } from "../recurrence/recurrence.js";

/**
 * On garde les mêmes champs côté service, sans lui faire connaître les noms des colonnes SQL.
 */
function toEvent(row) {
    if (!row) {
        return null;
    }

    return {
        id: row.id,
        calendarId: row.calendar_id,
        start: row.start,
        duration: row.duration,
        title: row.title,
        description: row.description,
        location: row.location,
        reminderTime: row.reminderTime,
        creatorUsername: row.creator_username ?? null,
        recurrence: recurrenceFromRow(row)
    };
}

/**
 * Ajoute à chaque RDV répété la liste de ses occurrences retirées (exceptions)
 * @param {Object[]} events RDV
 * @param {function(number[]): { event_id: number, occurrence_start: string }[]} findExceptionsFor Requête du DAO
 * @returns {Object[]} Les mêmes RDV ; exceptions vaut [] pour un RDV répété sans exception
 */
export function withExceptions(events, findExceptionsFor) {
    const recurring = events.filter(event => event.recurrence);
    const byEvent = new Map(recurring.map(event => [event.id, []]));
    for (const row of findExceptionsFor(recurring.map(event => event.id))) {
        byEvent.get(row.event_id)?.push(row.occurrence_start);
    }
    return events.map(event => byEvent.has(event.id) ? { ...event, exceptions: byEvent.get(event.id) } : event);
}

/**
 * Fait le lien entre les lignes du DAO et les objets utilisés par le service.
 */
export class EventRepository {
    /**
     * @param {import("../dao/eventDao.js").EventDAO} eventDao DAO des rendez-vous
     */
    constructor(eventDao) {
        this.eventDao = eventDao;
    }

    /**
     * Le service peut vérifier les droits et modifier le RDV dans une seule transaction.
     */
    transaction(callback) {
        return this.eventDao.transaction(callback);
    }

    /**
     * Un calendrier absent donne null, un utilisateur absent du calendrier n'a pas de droit.
     */
    findCalendarAccess(calendarId, userId) {
        const row = this.eventDao.findCalendarAccess(calendarId, userId);

        if (!row) {
            return null;
        }

        return { id: row.id, name: row.name, permission: row.permission };
    }

    /**
     * Récupère un RDV lié à ce calendrier, ou null s'il n'y est pas.
     */
    findById(calendarId, eventId) {
        return toEvent(this.eventDao.findById(calendarId, eventId));
    }

    /**
     * Renvoie les calendriers du RDV avec le droit de l'utilisateur sur chacun.
     */
    findLinkedCalendarAccess(eventId, userId) {
        return this.eventDao.findLinkedCalendarAccess(eventId, userId).map((row) => ({
            calendarId: row.calendar_id,
            permission: row.permission
        }));
    }

    /**
     * Renvoie tous les RDV du calendrier, triés par date de début.
     */
    findAllByCalendar(calendarId) {
        return withExceptions(
            this.eventDao.findAllByCalendar(calendarId).map(toEvent),
            ids => this.eventDao.findExceptionsFor(ids)
        );
    }

    /**
     * Débuts (ISO UTC) des occurrences retirées de la série
     */
    findExceptions(eventId) {
        return this.eventDao.findExceptionsFor([eventId]).map(row => row.occurrence_start);
    }

    addException(eventId, occurrenceStart) {
        this.eventDao.addException(eventId, occurrenceStart);
    }

    setExceptions(eventId, occurrenceStarts) {
        this.eventDao.setExceptions(eventId, occurrenceStarts);
    }

    linkToCalendar(eventId, calendarId) {
        this.eventDao.linkToCalendar(eventId, calendarId);
    }

    /**
     * Recherche des rendez-vous par texte et/ou intervalle de dates.
     */
    searchByCalendar(calendarId, options) {
        return withExceptions(
            this.eventDao.searchByCalendar(calendarId, options).map(toEvent),
            ids => this.eventDao.findExceptionsFor(ids)
        );
    }

    /**
     * Enregistre les champs du rendez-vous et renvoie l'objet créé avec son id.
     */
    create(calendarId, {
        start, duration, title, description = null, location = null, reminderTime = null, recurrence = null
    }) {
        return toEvent(this.eventDao.create(calendarId, {
            start,
            duration,
            title,
            description,
            location,
            reminderTime,
            recurrence: recurrenceToRow(recurrence)
        }));
    }

    /**
     * Transmet les champs déjà validés par le service au DAO.
     */
    update(calendarId, eventId, {
        start, duration, title, description, location, reminderTime, recurrence = null
    }) {
        return toEvent(this.eventDao.update(calendarId, eventId, {
            start,
            duration,
            title,
            description,
            location,
            reminderTime,
            recurrence: recurrenceToRow(recurrence)
        }));
    }

    /**
     * Renvoie true si le rendez-vous a bien été supprimé.
     */
    delete(calendarId, eventId) {
        return this.eventDao.delete(calendarId, eventId);
    }
}
