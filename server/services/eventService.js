import { ApplicationError } from "../errors/applicationError.js";
import { DateTime } from "luxon";
import { parseIcs, toIcs } from "../ics/ics.js";
import {
    DEFAULT_TIME_ZONE, MAX_INTERVAL, isFrequency, isValidTimeZone, localDate, minimumGapMinutes
} from "../recurrence/recurrence.js";

const editableFields = new Set(["start", "duration", "title", "description", "reminderTime", "recurrence"]);
const recurrenceFields = new Set(["frequency", "interval", "until", "timeZone"]);
const writePermissions = new Set(["proprietaire", "editeur"]);
const readPermissions = new Set(["proprietaire", "editeur", "visiteur"]);
// Évite qu'un seul fichier remplisse la base
const MAX_IMPORTED_EVENTS = 5000;

function invalidInput(message) {
    return new ApplicationError("INVALID_EVENT_INPUT", message);
}

// On refuse par exemple "12abc" : parseInt le transformerait quand même en 12.
function parseId(value) {
    if (typeof value === "string" && !/^[1-9]\d*$/.test(value)) {
        throw invalidInput("L'identifiant doit être un entier positif.");
    }

    const id = typeof value === "string" ? Number(value) : value;
    if (!Number.isSafeInteger(id) || id <= 0) {
        throw invalidInput("L'identifiant doit être un entier positif.");
    }
    return id;
}

// La date doit préciser son fuseau. On stocke ensuite tout en UTC pour les calendriers.
// On vérifie aussi les jours du mois : Date.parse accepte certaines dates comme le 30 février.
function normalizeStart(value) {
    const parts = typeof value === "string" && value.match(
        /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/
    );
    if (!parts) {
        throw invalidInput("La date de début doit être une date ISO avec un fuseau (Z ou +02:00 par exemple).");
    }

    const [, yearText, monthText, dayText, hourText, minuteText, secondText, , timezone] = parts;
    const year = Number(yearText);
    const month = Number(monthText);
    const day = Number(dayText);
    const leapYear = year % 400 === 0 || (year % 4 === 0 && year % 100 !== 0);
    const daysPerMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    const invalidOffset = timezone !== "Z"
        && (Number(timezone.slice(1, 3)) > 23 || Number(timezone.slice(4, 6)) > 59);
    const timestamp = Date.parse(value);

    if (month < 1 || month > 12 || day < 1 || day > daysPerMonth[month - 1]
        || Number(hourText) > 23 || Number(minuteText) > 59 || Number(secondText ?? 0) > 59
        || invalidOffset || !Number.isFinite(timestamp)) {
        throw invalidInput("La date de début est invalide.");
    }

    return new Date(timestamp).toISOString();
}

/**
 * Vérifie une répétition : null (aucune) ou { frequency, interval?, until?, timeZone? }.
 * Valeurs par défaut : tous les 1, sans fin, à l'heure de Paris.
 */
function parseRecurrence(value) {
    if (value === null) {
        return null;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw invalidInput("La répétition doit être un objet ou null.");
    }
    if (Object.keys(value).some(field => !recurrenceFields.has(field))) {
        throw invalidInput("La répétition contient un champ non reconnu.");
    }
    if (!isFrequency(value.frequency)) {
        throw invalidInput("La fréquence de répétition doit être jour, semaine, mois ou annee.");
    }

    const interval = value.interval ?? 1;
    if (!Number.isSafeInteger(interval) || interval < 1 || interval > MAX_INTERVAL) {
        throw invalidInput(`L'intervalle de répétition doit être un entier entre 1 et ${MAX_INTERVAL}.`);
    }

    const timeZone = value.timeZone ?? DEFAULT_TIME_ZONE;
    if (!isValidTimeZone(timeZone)) {
        throw invalidInput("Le fuseau de la répétition est invalide (Europe/Paris par exemple).");
    }

    const until = value.until ?? null;
    if (until !== null && (typeof until !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(until)
        || !DateTime.fromISO(until).isValid)) {
        throw invalidInput("La fin de la répétition doit être une date au format YYYY-MM-DD, ou null.");
    }

    return { frequency: value.frequency, interval, until, timeZone };
}

/**
 * Vérifie la répétition par rapport au RDV complet (après fusion en modification) :
 * elle ne doit pas finir avant le début, et deux occurrences ne doivent pas se chevaucher.
 */
function checkRecurrence({ start, duration, recurrence }) {
    if (!recurrence) {
        return;
    }
    if (duration > minimumGapMinutes(recurrence)) {
        throw invalidInput("Le rendez-vous dure plus longtemps que l'écart entre deux répétitions.");
    }
    if (recurrence.until && recurrence.until < localDate(start, recurrence.timeZone)) {
        throw invalidInput("La fin de la répétition doit être après le début du rendez-vous.");
    }
}

/**
 * Vérifie les champs envoyés et prépare les valeurs à enregistrer.
 * En modification, un champ absent doit rester inchangé ; null efface un champ facultatif.
 */
function validateData(data, partial = false) {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw invalidInput("Les données du rendez-vous doivent être un objet.");
    }

    const fields = Object.keys(data);
    if (fields.some(field => !editableFields.has(field))) {
        throw invalidInput("Les données contiennent un champ de rendez-vous non reconnu.");
    }
    if (partial && fields.length === 0) {
        throw invalidInput("Il faut renseigner au moins un champ à modifier.");
    }

    const event = {};
    if (!partial || Object.hasOwn(data, "start")) {
        event.start = normalizeStart(data.start);
    }
    if (!partial || Object.hasOwn(data, "duration")) {
        if (!Number.isSafeInteger(data.duration) || data.duration <= 0) {
            throw invalidInput("La durée doit être un entier positif, en minutes.");
        }
        event.duration = data.duration;
    }
    if (!partial || Object.hasOwn(data, "title")) {
        if (typeof data.title !== "string" || !data.title.trim()) {
            throw invalidInput("Le titre du rendez-vous est obligatoire.");
        }
        event.title = data.title.trim();
    }
    if (Object.hasOwn(data, "description")) {
        if (data.description !== null && typeof data.description !== "string") {
            throw invalidInput("La description doit être un texte ou null.");
        }
        event.description = data.description;
    } else if (!partial) {
        event.description = null;
    }
    if (Object.hasOwn(data, "reminderTime")) {
        if (data.reminderTime !== null
            && (!Number.isSafeInteger(data.reminderTime) || data.reminderTime < 0)) {
            throw invalidInput("Le rappel doit être un entier positif ou nul, en minutes, ou null.");
        }
        event.reminderTime = data.reminderTime;
    } else if (!partial) {
        event.reminderTime = null;
    }
    if (Object.hasOwn(data, "recurrence")) {
        event.recurrence = parseRecurrence(data.recurrence);
    } else if (!partial) {
        event.recurrence = null;
    }

    return event;
}

export class EventService {
    constructor(eventRepository, activityService) {
        this.eventRepository = eventRepository;
        this.activityService = activityService;
    }

    // L'identité vient du JWT vérifié, pas d'un userId que le client pourrait choisir.
    requireUser(userId) {
        if (typeof userId !== "string" || !userId) {
            throw new ApplicationError("AUTHENTICATION_REQUIRED", "Authentification requise.");
        }
    }

    // On utilise les labels des permissions : leurs identifiants peuvent changer selon la BDD.
    requireCalendarWrite(userId, calendarId) {
        const calendar = this.eventRepository.findCalendarAccess(calendarId, userId);
        if (!calendar) {
            throw new ApplicationError("CALENDAR_NOT_FOUND", "Calendrier introuvable.");
        }
        if (!writePermissions.has(calendar.permission)) {
            throw new ApplicationError("CALENDAR_ACCESS_DENIED", "Vous ne pouvez pas modifier ce calendrier.");
        }
    }

    // Tous les membres de l'agenda peuvent le lire, donc l'exporter.
    requireCalendarRead(userId, calendarId) {
        const calendar = this.eventRepository.findCalendarAccess(calendarId, userId);
        if (!calendar) {
            throw new ApplicationError("CALENDAR_NOT_FOUND", "Calendrier introuvable.");
        }
        if (!readPermissions.has(calendar.permission)) {
            throw new ApplicationError("CALENDAR_ACCESS_DENIED", "Vous ne pouvez pas consulter ce calendrier.");
        }
        return calendar;
    }

    // Un même rendez-vous peut apparaître dans plusieurs calendriers.
    // Avant de le changer pour tout le monde, on vérifie les droits sur chacun d'eux.
    requireEventWrite(userId, calendarId, eventId) {
        const event = this.eventRepository.findById(calendarId, eventId);
        if (!event) {
            throw new ApplicationError("EVENT_NOT_FOUND", "Rendez-vous introuvable dans ce calendrier.");
        }

        const calendars = this.eventRepository.findLinkedCalendarAccess(eventId, userId);
        if (calendars.some(calendar => !writePermissions.has(calendar.permission))) {
            throw new ApplicationError(
                "CALENDAR_ACCESS_DENIED",
                "Vous devez pouvoir modifier tous les calendriers liés à ce rendez-vous."
            );
        }
        return event;
    }

    /**
     * Crée un rendez-vous et le rattache au calendrier demandé.
     * Les droits et l'enregistrement sont vérifiés dans la même transaction.
     */
    create(userId, calendarId, data) {
        this.requireUser(userId);
        const id = parseId(calendarId);
        const event = validateData(data);
        checkRecurrence(event);

        return this.eventRepository.transaction(() => {
            this.requireCalendarWrite(userId, id);
            const created = this.eventRepository.create(id, event);
            this.activityService.record(
                userId, id, "event_created", `Rendez-vous créé : ${created.title}`,
                { event: created }, created.id
            );
            return created;
        });
    }

    // PATCH garde les champs déjà enregistrés quand ils ne sont pas envoyés dans le body.
    update(userId, calendarId, eventId, data) {
        this.requireUser(userId);
        const calendar = parseId(calendarId);
        const id = parseId(eventId);
        const changes = validateData(data, true);

        return this.eventRepository.transaction(() => {
            this.requireCalendarWrite(userId, calendar);
            const current = this.requireEventWrite(userId, calendar, id);
            const linkedCalendars = this.eventRepository.findLinkedCalendarAccess(id, userId);
            // Les règles de répétition dépendent aussi du début et de la durée déjà enregistrés
            const merged = { ...current, ...changes };
            checkRecurrence(merged);
            const updated = this.eventRepository.update(calendar, id, merged);
            // Le formulaire renvoie tous les champs : on ne garde que ceux qui ont vraiment changé
            const changedFields = Object.fromEntries(Object.keys(changes)
                .filter(field => JSON.stringify(current[field]) !== JSON.stringify(updated[field]))
                .map(field => [field, { before: current[field], after: updated[field] }]));

            // Un enregistrement sans aucun changement n'ajoute rien à l'historique
            for (const linkedCalendar of Object.keys(changedFields).length > 0 ? linkedCalendars : []) {
                this.activityService.record(
                    userId,
                    linkedCalendar.calendarId,
                    "event_updated",
                    `Rendez-vous modifié : ${updated.title}`,
                    { changes: changedFields },
                    id
                );
            }
            return updated;
        });
    }

    // On supprime le rendez-vous complet. SQLite enlève ses liens grâce aux clés étrangères.
    delete(userId, calendarId, eventId) {
        this.requireUser(userId);
        const calendar = parseId(calendarId);
        const id = parseId(eventId);

        return this.eventRepository.transaction(() => {
            this.requireCalendarWrite(userId, calendar);
            const current = this.requireEventWrite(userId, calendar, id);
            const linkedCalendars = this.eventRepository.findLinkedCalendarAccess(id, userId);
            const deleted = this.eventRepository.delete(calendar, id);
            if (deleted) {
                for (const linkedCalendar of linkedCalendars) {
                    this.activityService.record(
                        userId,
                        linkedCalendar.calendarId,
                        "event_deleted",
                        `Rendez-vous supprimé : ${current.title}`,
                        { event: current },
                        id
                    );
                }
            }
            return deleted;
        });
    }

    /**
     * Exporte tous les rendez-vous de l'agenda au format iCalendar.
     * @returns {{ name: string, content: string }} Nom de l'agenda et contenu du fichier .ics
     */
    exportIcs(userId, calendarId) {
        this.requireUser(userId);
        const id = parseId(calendarId);

        return this.eventRepository.transaction(() => {
            const calendar = this.requireCalendarRead(userId, id);
            const events = this.eventRepository.findAllByCalendar(id);
            return { name: calendar.name, content: toIcs(calendar, events) };
        });
    }

    /**
     * Importe les VEVENT d'un fichier .ics dans l'agenda, en une seule transaction.
     * Un rendez-vous déjà présent (même début, durée et titre) n'est pas recréé,
     * ce qui permet de réimporter un fichier sans tout dupliquer.
     * @param {string} userId Utilisateur connecté
     * @param {string|number} calendarId Agenda de destination
     * @param {string} text Contenu du fichier
     * @param {string} [timeZone] Fuseau IANA des heures sans fuseau dans le fichier
     * @returns {{ imported: number, duplicates: number, skipped: number, simplified: number }}
     * simplified : RDV dont la répétition n'a pas pu être reprise exactement (voir ics.js)
     */
    importIcs(userId, calendarId, text, timeZone) {
        this.requireUser(userId);
        const id = parseId(calendarId);
        if (typeof text !== "string" || !text.trim()) {
            throw invalidInput("Le fichier .ics est vide.");
        }

        // Un fuseau inconnu envoyé par le client ne doit pas faire rejeter tout le fichier
        const zone = typeof timeZone === "string" && DateTime.now().setZone(timeZone).isValid ? timeZone : undefined;
        const parsed = parseIcs(text, zone);
        if (!parsed) {
            throw invalidInput("Le fichier n'est pas un fichier iCalendar (.ics) valide.");
        }
        if (parsed.events.length > MAX_IMPORTED_EVENTS) {
            throw invalidInput(`Le fichier contient trop de rendez-vous (${MAX_IMPORTED_EVENTS} au maximum).`);
        }

        // On repasse par la même validation qu'un rendez-vous créé à la main
        const events = [];
        let skipped = parsed.skipped;
        for (const event of parsed.events) {
            try {
                const valid = validateData(event);
                checkRecurrence(valid);
                events.push(valid);
            } catch {
                skipped++;
            }
        }

        const keyOf = event => `${event.start}|${event.duration}|${event.title}`;
        return this.eventRepository.transaction(() => {
            this.requireCalendarWrite(userId, id);
            const existing = new Set(this.eventRepository.findAllByCalendar(id).map(keyOf));

            let imported = 0;
            let duplicates = 0;
            const importedEvents = [];
            for (const event of events) {
                const key = keyOf(event);
                if (existing.has(key)) {
                    duplicates++;
                    continue;
                }
                const created = this.eventRepository.create(id, event);
                importedEvents.push({
                    id: created.id,
                    title: created.title,
                    start: created.start,
                    duration: created.duration
                });
                existing.add(key);
                imported++;
            }
            const result = { imported, duplicates, skipped, simplified: parsed.simplified };
            this.activityService.record(
                userId,
                id,
                "ics_imported",
                `Import iCalendar : ${imported} ajouté(s), ${duplicates} doublon(s), ${skipped} ignoré(s), `
                    + `${parsed.simplified} répétition(s) simplifiée(s)`,
                { ...result, events: importedEvents }
            );
            return result;
        });
    }
}
