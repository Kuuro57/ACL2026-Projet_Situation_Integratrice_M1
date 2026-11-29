import { DateTime, Duration } from "luxon";

/*
 * Conversion entre nos rendez-vous et le format iCalendar (RFC 5545).
 * On ne gère que ce que notre modèle sait stocker : début, durée, titre, description et un rappel.
 * Les récurrences (RRULE) ne sont pas reprises : seule la première occurrence est importée.
 */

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

/**
 * Transforme un agenda et ses rendez-vous en fichier .ics
 * @param {{ id: number, name: string }} calendar Agenda exporté
 * @param {{ id: number, start: string, duration: number, title: string, description: ?string,
 * reminderTime: ?number }[]} events Rendez-vous de l'agenda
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
            `DTSTART:${formatUtc(event.start)}`,
            `DTEND:${formatUtc(end)}`,
            `SUMMARY:${escapeText(event.title)}`
        );
        if (event.description) {
            lines.push(`DESCRIPTION:${escapeText(event.description)}`);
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
 * @returns {{ date: DateTime, allDay: boolean } | null}
 */
function parseDate(property, defaultZone) {
    const value = property.value.trim();
    const dateOnly = value.match(/^(\d{4})(\d{2})(\d{2})$/);
    const dateTime = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
    if (!dateOnly && !dateTime) return null;

    const parts = (dateOnly ?? dateTime).slice(1, dateOnly ? 4 : 7).map(Number);
    const [year, month, day, hour = 0, minute = 0, second = 0] = parts;
    // Une heure sans Z ni TZID est une heure « flottante » : on la lit dans le fuseau de l'utilisateur
    // Outlook écrit parfois des fuseaux Windows (« Romance Standard Time ») : on retombe alors sur le fuseau par défaut
    const tzid = property.params.TZID;
    const knownZone = tzid && DateTime.now().setZone(tzid).isValid ? tzid : defaultZone;
    const zone = dateTime?.[7] === "Z" ? "utc" : knownZone;
    const date = DateTime.fromObject({ year, month, day, hour, minute, second }, { zone });

    return date.isValid ? { date, allDay: Boolean(dateOnly) } : null;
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

// Construit un rendez-vous à partir des propriétés d'un VEVENT, ou null s'il est inutilisable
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

    const description = properties.DESCRIPTION ? unescapeText(properties.DESCRIPTION.value).trim() : "";
    return {
        start: start.date.toUTC().toISO(),
        duration,
        title: title || "Sans titre",
        description: description || null,
        reminderTime: parseReminder(alarms)
    };
}

/**
 * Lit les VEVENT d'un fichier .ics
 * @param {string} text Contenu du fichier
 * @param {string} [defaultZone="Europe/Paris"] Fuseau des heures sans fuseau précisé
 * @returns {{ events: { start: string, duration: number, title: string, description: ?string,
 * reminderTime: ?number }[], skipped: number } | null} null si ce n'est pas un fichier iCalendar
 */
export function parseIcs(text, defaultZone = "Europe/Paris") {
    const lines = unfoldLines(text);
    if (!lines.some(line => line.trim().toUpperCase() === "BEGIN:VCALENDAR")) return null;

    const events = [];
    let skipped = 0;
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
                const event = toEvent(properties, alarms, defaultZone);
                if (event) events.push(event);
                else skipped++;
                properties = null;
            }
            continue;
        }

        const current = stack.at(-1);
        // Une propriété répétée garde sa première valeur
        if (current === "VEVENT" && properties && !properties[property.name]) {
            properties[property.name] = property;
        } else if (current === "VALARM" && stack.at(-2) === "VEVENT" && alarms.length > 0) {
            alarms.at(-1)[property.name] ??= property;
        }
    }

    return { events, skipped };
}
