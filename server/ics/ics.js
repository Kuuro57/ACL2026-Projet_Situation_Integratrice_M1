import { DateTime, Duration } from "luxon";
import { MAX_INTERVAL, isValidTimeZone, lastOccurrenceDate, untilInstant } from "../recurrence/recurrence.js";

/*
 * Conversion entre nos rendez-vous et le format iCalendar (RFC 5545).
 * On ne gère que ce que notre modèle sait stocker : début, durée, titre, description, un rappel
 * et une répétition simple (RRULE tous les N jours / semaines / mois / ans, avec UNTIL ou COUNT).
 * Les occurrences retirées d'une série s'écrivent en EXDATE. Une occurrence modifiée à part est chez
 * nous un RDV séparé : elle est exportée comme tel, et à l'import un VEVENT avec RECURRENCE-ID
 * devient un RDV séparé plus une exception sur sa série (retrouvée par son UID).
 * Une répétition plus riche (« le lundi et le mercredi », « le 2e mardi »…) ou avec des dates
 * ajoutées (RDATE) ne peut pas être reprise telle quelle : l'import la compte dans « simplified ».
 */

// Nos fréquences <-> FREQ d'un RRULE
const RRULE_FREQUENCIES = { jour: "DAILY", semaine: "WEEKLY", mois: "MONTHLY", annee: "YEARLY" };
const FREQUENCIES_BY_RRULE = Object.fromEntries(
    Object.entries(RRULE_FREQUENCIES).map(([frequency, rrule]) => [rrule, frequency])
);
// Luxon numérote les jours de 1 (lundi) à 7 (dimanche)
const RRULE_WEEKDAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];

const CRLF = "\r\n";
// Durée donnée à un rendez-vous qui n'a ni DTEND ni DURATION
const DEFAULT_DURATION = 60;

// Les virgules, points-virgules, antislashs et retours à la ligne doivent être échappés dans un texte
function escapeText(value) {
    return value
        .replace(/\\/g, "\\\\")
        .replace(/;/g, "\\;")
        .replace(/,/g, "\\,")
        // Un \r seul compte aussi comme fin de ligne pour les lecteurs .ics : sans ça, un titre
        // pourrait ajouter ses propres lignes au fichier exporté
        .replace(/\r\n|\r|\n/g, "\\n");
}

function unescapeText(value) {
    return value.replace(/\\([\\;,nN])/g, (_, character) => (character.toLowerCase() === "n" ? "\n" : character));
}

// Une ligne ne doit pas dépasser 75 octets : on la coupe sans casser un caractère UTF-8
function foldLine(line) {
    const parts = [];
    let current = "";
    let size = 0;
    for (const character of line) {
        const characterSize = Buffer.byteLength(character);
        const limit = parts.length === 0 ? 75 : 74; // La suite commence par un espace
        if (size + characterSize > limit) {
            parts.push(current);
            current = "";
            size = 0;
        }
        current += character;
        size += characterSize;
    }
    parts.push(current);
    return parts.join(`${CRLF} `);
}

// 2026-11-26T09:30:00.000Z -> 20261126T093000Z
function formatUtc(date) {
    return DateTime.fromISO(date, { zone: "utc" }).toFormat("yyyyMMdd'T'HHmmss'Z'");
}

// Un RDV répété garde son heure locale : on écrit DTSTART avec son fuseau (TZID), sinon les
// autres agendas répéteraient l'heure UTC et le RDV se décalerait d'une heure au changement d'heure.
// Le fuseau IANA est écrit sans bloc VTIMEZONE, ce que Google, Apple et Thunderbird acceptent.
// NOM:20261201T090000Z, ou NOM;TZID=Europe/Paris:20261201T100000 pour un RDV répété
function formatDate(name, date, timeZone) {
    if (!timeZone || timeZone === "UTC") return `${name}:${formatUtc(date)}`;
    const local = DateTime.fromISO(date, { zone: "utc" }).setZone(timeZone).toFormat("yyyyMMdd'T'HHmmss");
    return `${name};TZID=${timeZone}:${local}`;
}

function formatDates(event, end) {
    const timeZone = event.recurrence?.timeZone;
    return [formatDate("DTSTART", event.start, timeZone), formatDate("DTEND", end, timeZone)];
}

// FREQ=WEEKLY;INTERVAL=2;UNTIL=20270630T215959Z (UNTIL doit être en UTC quand DTSTART a un TZID)
function formatRule(recurrence) {
    const parts = [`FREQ=${RRULE_FREQUENCIES[recurrence.frequency]}`];
    if (recurrence.interval > 1) parts.push(`INTERVAL=${recurrence.interval}`);
    const until = untilInstant(recurrence);
    if (until) parts.push(`UNTIL=${until.toUTC().toFormat("yyyyMMdd'T'HHmmss'Z'")}`);
    return parts.join(";");
}

/**
 * Transforme un agenda et ses rendez-vous en fichier .ics
 * @param {{ id: number, name: string }} calendar Agenda exporté
 * @param {{ id: number, start: string, duration: number, title: string, description: ?string,
 * location: ?string, reminderTime: ?number }[]} events Rendez-vous de l'agenda
 * @param {Date} [now] Date de l'export (DTSTAMP)
 * @returns {string} Contenu du fichier, lignes séparées par CRLF
 */
export function toIcs(calendar, events, now = new Date()) {
    const stamp = formatUtc(now.toISOString());
    const lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//ACL2026//Agenda//FR",
        "CALSCALE:GREGORIAN",
        `X-WR-CALNAME:${escapeText(calendar.name)}`
    ];

    for (const event of events) {
        const end = DateTime.fromISO(event.start, { zone: "utc" }).plus({ minutes: event.duration }).toISO();
        lines.push(
            "BEGIN:VEVENT",
            `UID:event-${event.id}-calendar-${calendar.id}@acl2026-agenda`,
            `DTSTAMP:${stamp}`,
            ...formatDates(event, end),
            `SUMMARY:${escapeText(event.title)}`
        );
        if (event.recurrence) {
            lines.push(`RRULE:${formatRule(event.recurrence)}`);
            // Même format que DTSTART, comme le demande la RFC
            for (const exception of event.exceptions ?? []) {
                lines.push(formatDate("EXDATE", exception, event.recurrence.timeZone));
            }
        }
        if (event.description) {
            lines.push(`DESCRIPTION:${escapeText(event.description)}`);
        }
        if (event.location) {
            lines.push(`LOCATION:${escapeText(event.location)}`);
        }
        if (event.reminderTime !== null && event.reminderTime !== undefined) {
            lines.push(
                "BEGIN:VALARM",
                "ACTION:DISPLAY",
                `DESCRIPTION:${escapeText(event.title)}`,
                `TRIGGER:-PT${event.reminderTime}M`,
                "END:VALARM"
            );
        }
        lines.push("END:VEVENT");
    }

    lines.push("END:VCALENDAR");
    return lines.map(foldLine).join(CRLF) + CRLF;
}

// Une ligne qui commence par un espace ou une tabulation continue la précédente
function unfoldLines(text) {
    return text.replace(/\r\n|\r/g, "\n").replace(/\n[ \t]/g, "").split("\n").filter(line => line.trim());
}

// NOM;PARAM=VALEUR;PARAM2="VALEUR":valeur (les deux-points entre guillemets ne comptent pas)
function parseLine(line) {
    let inQuotes = false;
    let separator = -1;
    for (let index = 0; index < line.length; index++) {
        if (line[index] === "\"") inQuotes = !inQuotes;
        if (line[index] === ":" && !inQuotes) {
            separator = index;
            break;
        }
    }
    if (separator === -1) return null;

    const [name, ...rawParams] = line.slice(0, separator).split(";");
    const params = {};
    for (const param of rawParams) {
        const [key, ...value] = param.split("=");
        params[key.toUpperCase()] = value.join("=").replace(/^"|"$/g, "");
    }
    return { name: name.toUpperCase(), params, value: line.slice(separator + 1) };
}

/**
 * Lit une date iCalendar : 20261126T093000Z (UTC), 20261126T093000 avec ou sans TZID, ou 20261126 (journée)
 * @returns {{ date: DateTime, allDay: boolean, zone: string } | null} zone : fuseau utilisé (UTC pour un Z)
 */
// TZID -> fuseau IANA utilisable. Un décalage fixe (« UTC+1 ») devient Etc/GMT-1 (signe inversé
// dans la base IANA). Un fuseau inconnu (ex. Windows « Romance Standard Time ») donne le fuseau par défaut.
function knownZone(tzid, defaultZone) {
    if (!tzid) return defaultZone;
    if (isValidTimeZone(tzid)) return tzid;
    const zone = DateTime.now().setZone(tzid);
    if (zone.isValid && zone.zone.isUniversal && zone.offset % 60 === 0) {
        const hours = zone.offset / 60;
        return hours === 0 ? "UTC" : `Etc/GMT${hours > 0 ? "-" : "+"}${Math.abs(hours)}`;
    }
    return defaultZone;
}

function parseDate(property, defaultZone) {
    const value = property.value.trim().toUpperCase();
    const dateOnly = value.match(/^(\d{4})(\d{2})(\d{2})$/);
    const dateTime = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
    if (!dateOnly && !dateTime) return null;

    const parts = (dateOnly ?? dateTime).slice(1, dateOnly ? 4 : 7).map(Number);
    const [year, month, day, hour = 0, minute = 0, second = 0] = parts;
    // Une heure sans Z ni TZID est une heure « flottante » : on la lit dans le fuseau de l'utilisateur
    const zone = dateTime?.[7] === "Z" ? "UTC" : knownZone(property.params.TZID, defaultZone);
    const date = DateTime.fromObject({ year, month, day, hour, minute, second }, { zone });

    return date.isValid ? { date, allDay: Boolean(dateOnly), zone } : null;
}

/**
 * Traduit un RRULE en répétition, ou null s'il ne peut pas être représenté exactement.
 * Les options BYxxx sont acceptées seulement quand elles ne font que répéter le début du RDV
 * (Google écrit par exemple « FREQ=WEEKLY;BYDAY=MO » pour un RDV du lundi).
 */
function parseRule(value, start) {
    const parts = {};
    for (const part of value.split(";")) {
        // « FREQ=WEEKLY; » : un point-virgule final ne doit pas faire refuser la règle
        if (!part.trim()) continue;
        const [key, ...rest] = part.split("=");
        parts[key.trim().toUpperCase()] = rest.join("=").trim().toUpperCase();
    }

    const frequency = FREQUENCIES_BY_RRULE[parts.FREQ];
    const interval = parts.INTERVAL === undefined ? 1 : Number(parts.INTERVAL);
    if (!frequency || !Number.isSafeInteger(interval) || interval < 1 || interval > MAX_INTERVAL) return null;

    const local = start.date;
    const sameAsStart = {
        BYDAY: rule => frequency === "semaine" && rule === RRULE_WEEKDAYS[local.weekday - 1],
        BYMONTHDAY: rule => (frequency === "mois" || frequency === "annee") && Number(rule) === local.day,
        BYMONTH: rule => frequency === "annee" && Number(rule) === local.month,
        WKST: () => true
    };
    for (const [key, rule] of Object.entries(parts)) {
        if (["FREQ", "INTERVAL", "UNTIL", "COUNT"].includes(key)) continue;
        if (!sameAsStart[key] || !sameAsStart[key](rule)) return null;
    }

    const recurrence = { frequency, interval, until: null, timeZone: start.zone };
    if (parts.UNTIL) {
        const until = parseDate({ value: parts.UNTIL, params: {} }, start.zone);
        if (!until) return null;
        // UNTIL est un instant : si l'heure de l'occurrence ce jour-là est après lui, ce jour est exclu
        const untilLocal = until.date.setZone(start.zone);
        const occurrenceThatDay = untilLocal.set({ hour: local.hour, minute: local.minute, second: local.second });
        recurrence.until = (until.allDay || occurrenceThatDay <= untilLocal ? untilLocal : untilLocal.minus({ days: 1 }))
            .toISODate();
        // La RFC compte toujours DTSTART comme première occurrence, même si UNTIL est avant
        if (recurrence.until < local.toISODate()) recurrence.until = local.toISODate();
    } else if (parts.COUNT) {
        const count = Number(parts.COUNT);
        if (!Number.isSafeInteger(count) || count < 1) return null;
        // null : la dernière occurrence tombe après l'an 9999, la série est gardée sans fin
        recurrence.until = lastOccurrenceDate(start.date.toUTC().toISO(), recurrence, count);
    }
    return recurrence;
}

// PT1H30M, P1D, -PT15M... -> minutes (négatif si la durée commence par -)
function parseDurationMinutes(value) {
    const trimmed = value.trim();
    const negative = trimmed.startsWith("-");
    const duration = Duration.fromISO(trimmed.replace(/^[+-]/, ""));
    if (!duration.isValid) return null;
    const minutes = Math.round(duration.as("minutes"));
    return negative ? -minutes : minutes;
}

// On ne garde qu'un rappel « X minutes avant le début » : c'est ce que notre modèle sait stocker
function parseReminder(alarms) {
    for (const alarm of alarms) {
        const trigger = alarm.TRIGGER;
        if (!trigger || (trigger.params.RELATED && trigger.params.RELATED.toUpperCase() !== "START")) continue;
        if (trigger.params.VALUE && trigger.params.VALUE.toUpperCase() !== "DURATION") continue;
        const minutes = parseDurationMinutes(trigger.value);
        if (minutes !== null && minutes <= 0) return -minutes;
    }
    return null;
}

// Début d'occurrence (ISO UTC) désigné par EXDATE ou RECURRENCE-ID. Une date seule (VALUE=DATE)
// dans une série à heure fixe désigne l'occurrence de ce jour-là, à l'heure de la série.
// Une date sans fuseau est lue dans le fuseau du début de la série, comme DTSTART.
function parseOccurrenceDate(property, value, start) {
    const date = parseDate({ value, params: property.params }, start.zone);
    if (!date) return null;
    if (!date.allDay || start.allDay) return date.date.toUTC().toISO();

    const { hour, minute, second } = start.date;
    return DateTime.fromObject(
        { year: date.date.year, month: date.date.month, day: date.date.day, hour, minute, second },
        { zone: start.zone }
    ).toUTC().toISO();
}

// Construit un rendez-vous à partir des propriétés d'un VEVENT, ou null s'il est inutilisable.
// simplified vaut true quand la répétition du fichier n'a pas pu être reprise exactement.
// uid, recurrenceId et exceptions servent à relier les occurrences modifiées à leur série.
function toEvent(properties, alarms, defaultZone) {
    const title = properties.SUMMARY ? unescapeText(properties.SUMMARY.value).trim() : "";
    const start = properties.DTSTART && parseDate(properties.DTSTART, defaultZone);
    if (!start) return null;

    let duration = null;
    if (properties.DTEND) {
        const end = parseDate(properties.DTEND, defaultZone);
        if (!end) return null;
        duration = Math.round(end.date.diff(start.date, "minutes").minutes);
    } else if (properties.DURATION) {
        duration = parseDurationMinutes(properties.DURATION.value);
    } else {
        duration = start.allDay ? 24 * 60 : DEFAULT_DURATION;
    }
    if (!Number.isSafeInteger(duration) || duration <= 0) return null;

    // RDATE : dates ajoutées à la série, que notre modèle ne sait pas stocker
    const recurrence = properties.RRULE ? parseRule(properties.RRULE.value, start) : null;
    const simplified = Boolean(properties.RRULE && !recurrence) || Boolean(recurrence && properties.RDATE);

    // Une ligne EXDATE peut contenir plusieurs dates séparées par des virgules
    const exceptions = recurrence
        ? [...new Set((properties.EXDATE ?? []).flatMap(property => property.value.split(",")
            .map(value => parseOccurrenceDate(property, value.trim(), start))
            .filter(Boolean)))]
        : [];
    const recurrenceIdProperty = properties["RECURRENCE-ID"];
    const recurrenceId = recurrenceIdProperty
        ? parseOccurrenceDate(recurrenceIdProperty, recurrenceIdProperty.value.trim(), start)
        : null;

    const description = properties.DESCRIPTION ? unescapeText(properties.DESCRIPTION.value).trim() : "";
    const location = properties.LOCATION ? unescapeText(properties.LOCATION.value).trim() : "";
    return {
        event: {
            start: start.date.toUTC().toISO(),
            duration,
            title: title || "Sans titre",
            description: description || null,
            location: location || null,
            reminderTime: parseReminder(alarms),
            recurrence
        },
        meta: { uid: properties.UID?.value.trim() || null, recurrenceId, exceptions },
        simplified
    };
}

/**
 * Lit les VEVENT d'un fichier .ics
 * @param {string} text Contenu du fichier
 * @param {string} [defaultZone="Europe/Paris"] Fuseau des heures sans fuseau précisé
 * @returns {{ events: { start: string, duration: number, title: string, description: ?string,
 * location: ?string, reminderTime: ?number, recurrence: ?Object }[], meta: { uid: ?string, recurrenceId: ?string,
 * exceptions: string[] }[], skipped: number, simplified: number } | null}
 * null si ce n'est pas un fichier iCalendar. tooMany vaut true si le fichier a plus de maxEvents VEVENT
 * (la lecture s'arrête alors). meta[i] accompagne events[i] : UID du VEVENT, occurrence
 * qu'il remplace (RECURRENCE-ID) et occurrences retirées (EXDATE). simplified compte les répétitions
 * reprises incomplètement.
 */
export function parseIcs(text, defaultZone = "Europe/Paris", maxEvents = Infinity) {
    const lines = unfoldLines(text);
    if (!lines.some(line => line.trim().toUpperCase() === "BEGIN:VCALENDAR")) return null;

    const events = [];
    const meta = [];
    let skipped = 0;
    let simplified = 0;
    // Pile des composants ouverts : on ne lit que les propriétés directement dans VEVENT ou VALARM
    const stack = [];
    let properties = null;
    let alarms = [];

    for (const line of lines) {
        const property = parseLine(line.trim());
        if (!property) continue;

        if (property.name === "BEGIN") {
            const component = property.value.trim().toUpperCase();
            stack.push(component);
            if (component === "VEVENT") {
                // Un VEVENT précédent jamais fermé (END:VEVENT manquant) est compté comme ignoré
                if (properties) skipped++;
                properties = {};
                alarms = [];
            } else if (component === "VALARM" && properties) {
                alarms.push({});
            }
            continue;
        }

        if (property.name === "END") {
            const component = stack.pop();
            if (component === "VEVENT" && properties) {
                const result = toEvent(properties, alarms, defaultZone);
                if (result) {
                    // On s'arrête dès que le fichier dépasse la limite, sans lire la suite
                    if (events.length >= maxEvents) return { events, meta, skipped, simplified, tooMany: true };
                    events.push(result.event);
                    meta.push(result.meta);
                    if (result.simplified) simplified++;
                } else {
                    skipped++;
                }
                properties = null;
            }
            continue;
        }

        const current = stack.at(-1);
        // EXDATE peut être répété ; les autres propriétés gardent leur première valeur
        if (current === "VEVENT" && properties && property.name === "EXDATE") {
            (properties.EXDATE ??= []).push(property);
        } else if (current === "VEVENT" && properties && !properties[property.name]) {
            properties[property.name] = property;
        } else if (current === "VALARM" && stack.at(-2) === "VEVENT" && alarms.length > 0) {
            alarms.at(-1)[property.name] ??= property;
        }
    }

    return { events, meta, skipped, simplified };
}
