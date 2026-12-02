import { ApplicationError } from "../errors/applicationError.js";
import { DateTime } from "luxon";
import { parseIcs, toIcs } from "../ics/ics.js";
import {
    DEFAULT_TIME_ZONE, MAX_INTERVAL, hasRemainingOccurrences, isFrequency, isOccurrence, isValidTimeZone,
    localDate, minimumGapMinutes, remapExceptions, shiftSeriesStart, nextOccurrence
} from "../recurrence/recurrence.js";

const editableFields = new Set(["start", "duration", "title", "description", "location", "reminderTime", "recurrence"]);
const recurrenceFields = new Set(["frequency", "interval", "until", "timeZone"]);
const writePermissions = new Set(["proprietaire", "editeur"]);
const readPermissions = new Set(["proprietaire", "editeur", "visiteur"]);
// Évite qu'un seul fichier remplisse la base
const MAX_IMPORTED_EVENTS = 5000;
const MAX_SEARCH_RESULTS = 10;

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

function parseSearchOptions(options) {
    if (!options || typeof options !== "object" || Array.isArray(options)
        || Object.keys(options).some(key => !["q", "from", "to", "extra"].includes(key))) {
        throw invalidInput("Les paramètres acceptés sont q, from, to et extra.");
    }

    // extra=2,5 : chercher aussi dans les agendas affichés en plus (vue multi-agenda)
    if (options.extra !== undefined && typeof options.extra !== "string") {
        throw invalidInput("Le paramètre extra doit être une liste d'identifiants séparés par des virgules.");
    }
    const extra = [...new Set((options.extra ?? "").split(",").filter(Boolean).map(parseId))];
    if (extra.length > 10) {
        throw invalidInput("On peut chercher dans au plus 10 agendas en plus.");
    }

    const query = options.q === undefined ? "" : options.q;
    if (typeof query !== "string" || query.length > 100) {
        throw invalidInput("La recherche doit contenir au maximum 100 caractères.");
    }
    const normalizedQuery = query.trim();
    if (normalizedQuery && normalizedQuery.length < 2) {
        throw invalidInput("La recherche doit contenir au moins 2 caractères.");
    }

    const parseBoundary = (value, name) => {
        if (value === undefined) return null;
        if (typeof value !== "string"
            || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
            || !Number.isFinite(Date.parse(value))
            || new Date(value).toISOString() !== value) {
            throw invalidInput(`La borne ${name} doit être une date ISO UTC valide.`);
        }
        return value;
    };

    const from = parseBoundary(options.from, "from");
    const to = parseBoundary(options.to, "to");
    if (!normalizedQuery && !from && !to) {
        throw invalidInput("Renseignez un texte ou une période pour lancer la recherche.");
    }
    if (from && to && from >= to) {
        throw invalidInput("La borne from doit précéder la borne to.");
    }

    return { query: normalizedQuery, from, to, extra };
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
    // Une heure de marge : une journée entière dure 25 h le jour du passage à l'heure d'hiver
    if (duration > minimumGapMinutes(recurrence) + 60) {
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
    if (Object.hasOwn(data, "location")) {
        if (data.location !== null && typeof data.location !== "string") {
            throw invalidInput("Le lieu doit être un texte ou null.");
        }
        event.location = data.location;
    } else if (!partial) {
        event.location = null;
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
    // occurrenceStart (facultatif) : on modifie toute la série depuis cette occurrence, et start est
    // alors son nouveau début. Le serveur en déduit le début de la série, en heure locale.
    update(userId, calendarId, eventId, data) {
        this.requireUser(userId);
        const calendar = parseId(calendarId);
        const id = parseId(eventId);
        let anchor = null;
        if (data && typeof data === "object" && !Array.isArray(data) && Object.hasOwn(data, "occurrenceStart")) {
            const { occurrenceStart, ...fields } = data;
            if (!Object.hasOwn(fields, "start")) {
                throw invalidInput("occurrenceStart s'utilise avec start, le nouveau début de cette occurrence.");
            }
            anchor = normalizeStart(occurrenceStart);
            data = fields;
        }
        // Une répétition envoyée en partie est complétée avec celle de la série, donc validée plus bas
        let partialRecurrence = null;
        if (data && typeof data === "object" && data.recurrence && typeof data.recurrence === "object"
            && !Array.isArray(data.recurrence)) {
            ({ recurrence: partialRecurrence, ...data } = data);
        }
        const changes = partialRecurrence && Object.keys(data).length === 0 ? {} : validateData(data, true);

        return this.eventRepository.transaction(() => {
            this.requireCalendarWrite(userId, calendar);
            const current = this.requireEventWrite(userId, calendar, id);
            const linkedCalendars = this.eventRepository.findLinkedCalendarAccess(id, userId);

            if (anchor) {
                if (!current.recurrence) throw invalidInput("Ce rendez-vous ne se répète pas.");
                // L'ancre doit être une occurrence encore présente (un onglet resté ouvert peut en montrer une
                // déjà supprimée) : sinon toute la série serait décalée à partir d'une date qui n'existe pas
                if (!isOccurrence({ ...current, exceptions: this.eventRepository.findExceptions(id) }, anchor)) {
                    throw new ApplicationError("EVENT_NOT_FOUND", "Cette occurrence n'existe pas dans la série.");
                }
                // Répétition retirée : le rdv unique garde la date choisie pour l'occurrence
                if (changes.recurrence !== null) {
                    changes.start = shiftSeriesStart(current.start, current.recurrence.timeZone, anchor, changes.start);
                }
            }
            // Les champs absents de la répétition gardent leur valeur actuelle
            if (partialRecurrence) {
                changes.recurrence = parseRecurrence({ ...current.recurrence, ...partialRecurrence });
            }

            // Les règles de répétition dépendent aussi du début et de la durée déjà enregistrés
            const merged = { ...current, ...changes };
            checkRecurrence(merged);
            const updated = this.eventRepository.update(calendar, id, merged);

            // Les occurrences déjà retirées suivent la série si elle est décalée
            let exceptions = this.eventRepository.findExceptions(id);
            if (exceptions.length > 0) {
                exceptions = remapExceptions(current, updated, exceptions);
                this.eventRepository.setExceptions(id, exceptions);
            }

            // Plus aucune occurrence (ex. « celle-ci et les suivantes » alors que les précédentes sont
            // déjà retirées) : on supprime la série au lieu de la laisser invisible en base
            if (!hasRemainingOccurrences({ ...updated, exceptions })) {
                this.eventRepository.delete(calendar, id);
                for (const linkedCalendar of linkedCalendars) {
                    this.activityService.record(
                        userId, linkedCalendar.calendarId, "event_deleted",
                        `Rendez-vous supprimé : ${current.title}`, { event: current }, id
                    );
                }
                return { ...updated, deleted: true };
            }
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
     * Recherche des rendez-vous sur tout l'agenda après vérification des droits de lecture.
     * @returns {{ events: Object[], hasMore: boolean }}
     */
    search(userId, calendarId, options) {
        this.requireUser(userId);
        const id = parseId(calendarId);
        const search = parseSearchOptions(options);

        return this.eventRepository.transaction(() => {
            this.requireCalendarRead(userId, id);
            // Les agendas en plus inaccessibles sont ignorés, comme dans la vue multi-agenda
            const calendars = [id, ...search.extra.filter(other => other !== id && readPermissions.has(
                this.eventRepository.findCalendarAccess(other, userId)?.permission
            ))];
            const now = new Date().toISOString();
            const seen = new Set();
            // Une série apparaît une fois : à sa première occurrence dans la période demandée, ou pour une
            // recherche de texte seule, à sa prochaine occurrence (sinon la première de la série)
            const events = calendars.flatMap(calendar => this.eventRepository.searchByCalendar(calendar, {
                ...search,
                limit: MAX_SEARCH_RESULTS + 1
            })).flatMap(event => {
                if (!event.recurrence) return [event];
                const found = search.from || search.to
                    ? nextOccurrence(event, search.from ?? event.start, search.to)
                    : nextOccurrence(event, now) ?? nextOccurrence(event, event.start);
                return found ? [found] : [];
            })
                // Un rdv lié à deux des agendas affichés ne sort qu'une fois
                .filter(event => !seen.has(event.id) && seen.add(event.id))
                .sort((first, second) => Date.parse(first.start) - Date.parse(second.start) || first.id - second.id);
            return {
                events: events.slice(0, MAX_SEARCH_RESULTS),
                hasMore: events.length > MAX_SEARCH_RESULTS
            };
        });
    }

    /**
     * Vérifie le RDV répété et l'occurrence demandée, dans une transaction déjà ouverte.
     * @returns {{ series: Object, exceptions: string[], linkedCalendars: Object[] }}
     */
    requireOccurrence(userId, calendarId, eventId, occurrenceStart) {
        this.requireCalendarWrite(userId, calendarId);
        const series = this.requireEventWrite(userId, calendarId, eventId);
        if (!series.recurrence) {
            throw invalidInput("Ce rendez-vous ne se répète pas : modifiez-le directement.");
        }

        const exceptions = this.eventRepository.findExceptions(eventId);
        if (!isOccurrence({ ...series, exceptions }, occurrenceStart)) {
            throw new ApplicationError("EVENT_NOT_FOUND", "Cette occurrence n'existe pas dans la série.");
        }
        return { series, exceptions, linkedCalendars: this.eventRepository.findLinkedCalendarAccess(eventId, userId) };
    }

    /**
     * Modifie une seule occurrence d'un RDV répété : elle est retirée de la série et remplacée par un
     * RDV séparé, rattaché aux mêmes calendriers. Les champs absents reprennent ceux de la série.
     * @param {string} occurrenceStart Début de l'occurrence modifiée (ISO avec fuseau)
     * @param {Object} data Champs à changer (start, duration, title, description, location, reminderTime)
     * @returns {Object} Le nouveau RDV
     */
    updateOccurrence(userId, calendarId, eventId, occurrenceStart, data) {
        this.requireUser(userId);
        const calendar = parseId(calendarId);
        const id = parseId(eventId);
        const occurrence = normalizeStart(occurrenceStart);
        const changes = validateData(data, true);
        if (Object.hasOwn(changes, "recurrence")) {
            throw invalidInput("Une occurrence seule ne peut pas avoir sa propre répétition.");
        }

        return this.eventRepository.transaction(() => {
            const { series, exceptions, linkedCalendars } = this.requireOccurrence(userId, calendar, id, occurrence);
            const { start, duration, title, description, location, reminderTime } = series;
            const detached = { start, duration, title, description, location, reminderTime, ...changes, recurrence: null };
            if (!Object.hasOwn(changes, "start")) detached.start = occurrence;

            // Rien n'a changé : l'occurrence reste dans sa série (elle suivra ses prochaines modifications)
            const unchanged = ["duration", "title", "description", "location", "reminderTime"]
                .every(field => detached[field] === series[field]) && detached.start === occurrence;
            if (unchanged) {
                return { ...series, start: occurrence, seriesStart: series.start };
            }

            this.eventRepository.addException(id, occurrence);
            const created = this.eventRepository.create(calendar, detached);
            for (const linkedCalendar of linkedCalendars) {
                this.eventRepository.linkToCalendar(created.id, linkedCalendar.calendarId);
            }
            // C'était la dernière occurrence d'une série qui a une fin : la série n'a plus lieu d'être
            if (!hasRemainingOccurrences({ ...series, exceptions: [...exceptions, occurrence] })) {
                this.eventRepository.delete(calendar, id);
            }

            for (const linkedCalendar of linkedCalendars) {
                this.activityService.record(
                    userId,
                    linkedCalendar.calendarId,
                    "event_occurrence_updated",
                    `Occurrence modifiée : ${created.title}`,
                    { occurrenceStart: occurrence, event: created },
                    id
                );
            }
            return created;
        });
    }

    /**
     * Supprime une seule occurrence d'un RDV répété. Si c'était la dernière d'une série qui a une fin,
     * le RDV est supprimé.
     * @param {string} occurrenceStart Début de l'occurrence (ISO avec fuseau)
     * @returns {{ seriesDeleted: boolean }}
     */
    deleteOccurrence(userId, calendarId, eventId, occurrenceStart) {
        this.requireUser(userId);
        const calendar = parseId(calendarId);
        const id = parseId(eventId);
        const occurrence = normalizeStart(occurrenceStart);

        return this.eventRepository.transaction(() => {
            const { series, exceptions, linkedCalendars } = this.requireOccurrence(userId, calendar, id, occurrence);
            this.eventRepository.addException(id, occurrence);
            const seriesDeleted = !hasRemainingOccurrences({ ...series, exceptions: [...exceptions, occurrence] })
                && this.eventRepository.delete(calendar, id);

            for (const linkedCalendar of linkedCalendars) {
                this.activityService.record(
                    userId,
                    linkedCalendar.calendarId,
                    "event_occurrence_deleted",
                    `Occurrence supprimée : ${series.title}`,
                    { occurrenceStart: occurrence, event: { ...series, start: occurrence } },
                    id
                );
            }
            return { seriesDeleted };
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

        // Les droits sont vérifiés avant de lire le fichier : sa lecture coûte du temps de calcul
        this.eventRepository.transaction(() => this.requireCalendarWrite(userId, id));

        // Un fuseau inconnu envoyé par le client ne doit pas faire rejeter tout le fichier
        const zone = typeof timeZone === "string" && DateTime.now().setZone(timeZone).isValid ? timeZone : undefined;
        const parsed = parseIcs(text, zone, MAX_IMPORTED_EVENTS);
        if (!parsed) {
            throw invalidInput("Le fichier n'est pas un fichier iCalendar (.ics) valide.");
        }
        if (parsed.tooMany) {
            throw invalidInput(`Le fichier contient trop de rendez-vous (${MAX_IMPORTED_EVENTS} au maximum).`);
        }

        // On repasse par la même validation qu'un rendez-vous créé à la main
        const events = [];
        let skipped = parsed.skipped;
        parsed.events.forEach((event, index) => {
            try {
                const valid = validateData(event);
                checkRecurrence(valid);
                events.push({ event: valid, meta: parsed.meta[index] });
            } catch {
                skipped++;
            }
        });

        // La répétition fait partie de la clé : une série n'est pas le doublon d'un RDV ponctuel au même
        // horaire (ni de l'occurrence modifiée de sa propre première date)
        const keyOf = ({ start, duration, title, recurrence }) => JSON.stringify([
            start, duration, title,
            recurrence && [recurrence.frequency, recurrence.interval, recurrence.until, recurrence.timeZone]
        ]);
        return this.eventRepository.transaction(() => {
            this.requireCalendarWrite(userId, id);
            const existing = new Map(this.eventRepository.findAllByCalendar(id).map(event => [keyOf(event), event]));

            let imported = 0;
            let duplicates = 0;
            let simplified = parsed.simplified;
            const importedEvents = [];
            // UID du fichier -> séries chez nous, pour y rattacher les occurrences modifiées.
            // Un même UID peut désigner plusieurs séries (série coupée en deux dans Google).
            const seriesByUid = new Map();
            const replacedOccurrences = [];

            for (const { event, meta } of events) {
                const key = keyOf(event);
                let target = existing.get(key);
                if (target) {
                    duplicates++;
                } else {
                    target = this.eventRepository.create(id, event);
                    importedEvents.push({
                        id: target.id,
                        title: target.title,
                        start: target.start,
                        duration: target.duration
                    });
                    existing.set(key, target);
                    imported++;
                }

                if (target.recurrence) {
                    for (const exception of meta.exceptions) this.eventRepository.addException(target.id, exception);
                    if (meta.uid) seriesByUid.set(meta.uid, [...seriesByUid.get(meta.uid) ?? [], target]);
                }
                if (meta.recurrenceId) replacedOccurrences.push(meta);
            }

            // Une occurrence modifiée est importée comme un RDV séparé : on la retire de sa série.
            // Sans sa série dans le fichier, elle reste un RDV séparé et la série n'est pas touchée.
            for (const { uid, recurrenceId } of replacedOccurrences) {
                // Sans les exceptions : au réimport, la série en base a déjà retiré cette occurrence
                const series = (seriesByUid.get(uid) ?? [])
                    .find(candidate => isOccurrence({ ...candidate, exceptions: [] }, recurrenceId));
                if (series) this.eventRepository.addException(series.id, recurrenceId);
                else simplified++;
            }

            const result = { imported, duplicates, skipped, simplified };
            this.activityService.record(
                userId,
                id,
                "ics_imported",
                `Import iCalendar : ${imported} ajouté(s), ${duplicates} doublon(s), ${skipped} ignoré(s), `
                    + `${simplified} répétition(s) simplifiée(s)`,
                { ...result, events: importedEvents }
            );
            return result;
        });
    }
}
