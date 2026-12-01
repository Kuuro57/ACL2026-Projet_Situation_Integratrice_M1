import { DateTime, IANAZone } from "luxon";

/*
 * Rendez-vous répétés (table frequency2Event).
 *
 * Côté API, une répétition s'écrit :
 *   { frequency: "jour" | "semaine" | "mois" | "annee", interval: 2, until: "2027-06-30" | null, timeZone: "Europe/Paris" }
 * - interval : tous les N jours / semaines / mois / ans ;
 * - until : dernier jour (inclus) où une occurrence peut commencer, dans le fuseau de la répétition ;
 * - timeZone : fuseau dans lequel l'heure est gardée. Un rendez-vous à 10h reste à 10h après
 *   un changement d'heure, même si son heure UTC change.
 *
 * En base, until est stocké en ISO UTC (fin de ce jour-là dans le fuseau), comme les autres dates.
 *
 * Une occurrence peut être retirée de la série (table eventException) : elle a été supprimée,
 * ou modifiée à part et remplacée par un rendez-vous séparé. Les services passent ces débuts
 * d'occurrence (ISO UTC) dans event.exceptions ; ce champ n'est jamais renvoyé au client.
 * Les fréquences seconde, minute et heure existent dans la table mais ne sont pas proposées :
 * elles n'ont pas de sens pour un agenda et produiraient des milliers d'occurrences.
 */

export const DEFAULT_TIME_ZONE = "Europe/Paris";

// Libellé de la table frequency -> unité Luxon
const UNITS = {
    jour: "days",
    semaine: "weeks",
    mois: "months",
    annee: "years"
};

// Durée minimale entre deux occurrences, en minutes (un mois fait au moins 28 jours)
const MIN_UNIT_MINUTES = {
    jour: 24 * 60,
    semaine: 7 * 24 * 60,
    mois: 28 * 24 * 60,
    annee: 365 * 24 * 60
};

export const MAX_INTERVAL = 999;
// Protège le serveur si une période très longue est demandée
const MAX_OCCURRENCES = 1000;

export function isFrequency(value) {
    return Object.hasOwn(UNITS, value);
}

export function isValidTimeZone(value) {
    return typeof value === "string" && IANAZone.isValidZone(value);
}

/**
 * Durée minimale entre deux occurrences, pour refuser un rendez-vous qui chevaucherait le suivant
 * @param {{ frequency: string, interval: number }} recurrence
 * @returns {number} Minutes
 */
export function minimumGapMinutes({ frequency, interval }) {
    return MIN_UNIT_MINUTES[frequency] * interval;
}

/**
 * Instant de fin de la répétition (fin du jour until dans le fuseau), ou null sans fin
 * @returns {?DateTime}
 */
export function untilInstant({ until, timeZone }) {
    return until ? DateTime.fromISO(until, { zone: timeZone }).endOf("day") : null;
}

/**
 * Convertit une ligne SQL (repeat_until en ISO UTC) en répétition de l'API, ou null
 * @param {{ frequency: ?string, repeat_interval: ?number, repeat_until: ?string, time_zone: ?string }} row
 * @returns {?{ frequency: string, interval: number, until: ?string, timeZone: string }}
 */
export function recurrenceFromRow(row) {
    // Une ligne ajoutée à la main avec une fréquence non gérée (seconde, minute, heure) ou un intervalle
    // invalide est ignorée, pour ne pas rendre tout l'agenda illisible
    if (!row || !isFrequency(row.frequency) || !Number.isSafeInteger(row.repeat_interval)
        || row.repeat_interval < 1 || row.repeat_interval > MAX_INTERVAL) {
        return null;
    }

    const timeZone = isValidTimeZone(row.time_zone) ? row.time_zone : "UTC";
    return {
        frequency: row.frequency,
        interval: row.repeat_interval,
        until: row.repeat_until
            ? DateTime.fromISO(row.repeat_until, { zone: "utc" }).setZone(timeZone).toISODate()
            : null,
        timeZone
    };
}

/**
 * Prépare une répétition de l'API pour la base
 * @returns {?{ frequency: string, interval: number, until: ?string, timeZone: string }} until en ISO UTC
 */
export function recurrenceToRow(recurrence) {
    if (!recurrence) return null;
    return { ...recurrence, until: untilInstant(recurrence)?.toUTC().toISO() ?? null };
}

/**
 * Occurrence numéro « step » (en unités) à partir de la première, ou null si ce jour n'existe pas.
 * Comme dans la RFC 5545 (et Google Agenda), « tous les mois le 31 » saute les mois qui n'ont pas
 * de 31, et « tous les ans le 29 février » saute les années non bissextiles.
 */
function occurrenceAt(first, frequency, step) {
    const occurrence = first.plus({ [UNITS[frequency]]: step });
    if ((frequency === "mois" || frequency === "annee") && occurrence.day !== first.day) {
        return null;
    }
    return occurrence;
}

function firstOccurrence(start, timeZone) {
    return DateTime.fromISO(start, { zone: "utc" }).setZone(timeZone);
}

/**
 * Renvoie les occurrences d'un rendez-vous qui chevauchent la période [periodStart, periodEnd[
 * Un rendez-vous sans répétition est renvoyé tel quel s'il chevauche la période.
 * Chaque occurrence garde l'id du rendez-vous ; start est celui de l'occurrence et seriesStart celui
 * de la première, pour pouvoir modifier toute la série depuis n'importe quelle occurrence.
 * @param {{ start: string, duration: number, recurrence: ?Object, exceptions?: string[] }} event
 * Rendez-vous (start en ISO UTC) avec les occurrences retirées de sa série
 * @param {string} periodStart Début de la période (inclus), ISO
 * @param {string} periodEnd Fin de la période (exclue), ISO
 * @returns {Object[]} Occurrences triées par date
 */
export function expandOccurrences(event, periodStart, periodEnd) {
    const from = Date.parse(periodStart);
    const to = Date.parse(periodEnd);
    const { exceptions = [], ...series } = event;
    const durationMs = event.duration * 60 * 1000;

    if (!event.recurrence) {
        const start = Date.parse(event.start);
        return start < to && start + durationMs > from ? [series] : [];
    }
    const removed = new Set(exceptions);

    const { frequency, interval, timeZone } = event.recurrence;
    const unit = UNITS[frequency];
    const first = firstOccurrence(event.start, timeZone);
    const last = untilInstant(event.recurrence)?.toMillis() ?? Infinity;

    // On saute directement près de la période : une occurrence qui commence avant
    // peut encore la chevaucher, d'où le retrait de la durée et la marge d'un pas
    const lookFrom = DateTime.fromMillis(from - durationMs, { zone: timeZone });
    const elapsed = Math.floor(lookFrom.diff(first, unit).as(unit) / interval) - 1;
    let index = Math.max(0, elapsed);

    const occurrences = [];
    for (let guard = 0; guard < MAX_OCCURRENCES * 2 && occurrences.length < MAX_OCCURRENCES; guard++, index++) {
        const occurrence = occurrenceAt(first, frequency, index * interval);
        if (!occurrence) continue;

        const start = occurrence.toMillis();
        if (start >= to || start > last) break;
        const iso = occurrence.toUTC().toISO();
        if (start + durationMs > from && !removed.has(iso)) {
            occurrences.push({ ...series, start: iso, seriesStart: event.start });
        }
    }
    return occurrences;
}

/**
 * Date locale (YYYY-MM-DD) de la « count »-ième occurrence, pour traduire COUNT d'un RRULE en date de fin
 * @param {string} start Début de la première occurrence, ISO UTC
 * @param {{ frequency: string, interval: number, timeZone: string }} recurrence
 * @param {number} count Nombre d'occurrences (au moins 1)
 * @returns {?string} Date de la dernière occurrence, ou null si count est trop grand
 */
export function lastOccurrenceDate(start, { frequency, interval, timeZone }, count) {
    if (!Number.isSafeInteger(count) || count < 1) return null;
    const first = firstOccurrence(start, timeZone);
    // Au-delà de l'an 9999, la date ne s'écrit plus en AAAA-MM-JJ : autant dire « sans fin »
    const dateOrEndless = (year, month, day) => year > 9999 ? null : DateTime.utc(year, month, day).toISODate();

    // Jours et semaines : aucune date n'est sautée, on calcule directement
    if (frequency === "jour" || frequency === "semaine") {
        const last = first.plus({ [UNITS[frequency]]: (count - 1) * interval });
        return dateOrEndless(last.year, last.month, last.day);
    }

    const monthsPerStep = frequency === "mois" ? interval : interval * 12;
    // Jour qui existe dans tous les mois (1 à 28), ou date annuelle autre que le 29 février :
    // aucune date n'est sautée, on calcule directement
    if (frequency === "mois" ? first.day <= 28 : !(first.month === 2 && first.day === 29)) {
        const months = first.month - 1 + (count - 1) * monthsPerStep;
        return dateOrEndless(first.year + Math.floor(months / 12), months % 12 + 1, first.day);
    }

    // 29, 30, 31 du mois ou 29 février : on saute les mois sans ce jour en comptant sur des entiers.
    // Au-delà de 1000 occurrences (plus de 80 ans), la série est gardée sans fin pour rester rapide.
    // Le mois de départ revient au plus tous les 12 pas et un 29 février au plus tous les 8 ans.
    if (count > 1000) return null;
    const daysInMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();
    let found = 0;
    for (let step = 0; step < count * 12 + 400; step++) {
        const months = first.month - 1 + step * monthsPerStep;
        const year = first.year + Math.floor(months / 12);
        const month = months % 12 + 1;
        if (year > 9999) return null;
        if (daysInMonth(year, month) >= first.day && ++found === count) return dateOrEndless(year, month, first.day);
    }
    return null;
}

/**
 * Date locale (YYYY-MM-DD) d'un instant dans le fuseau donné
 */
export function localDate(instant, timeZone) {
    return DateTime.fromISO(instant, { zone: "utc" }).setZone(timeZone).toISODate();
}

/**
 * Indique si « start » (ISO UTC) est une occurrence encore présente de la série
 */
export function isOccurrence(event, start) {
    const end = new Date(Date.parse(start) + 1).toISOString();
    return expandOccurrences(event, start, end).some(occurrence => occurrence.start === start);
}

/**
 * Indique s'il reste au moins une occurrence. Une série sans fin en a toujours une.
 */
export function hasRemainingOccurrences(event) {
    const last = event.recurrence && untilInstant(event.recurrence);
    if (!last) return true;

    // On cherche la première occurrence non retirée, sans le plafond d'expandOccurrences : avec des
    // milliers d'exceptions, ce plafond ferait croire la série vide et la supprimerait à tort.
    // Chaque exception cache une occurrence, et un jour valide revient au moins tous les 8 pas.
    const { frequency, interval, timeZone } = event.recurrence;
    const first = firstOccurrence(event.start, timeZone);
    const removed = new Set(event.exceptions ?? []);
    for (let step = 0; step < (removed.size + 1) * 100; step++) {
        const occurrence = occurrenceAt(first, frequency, step * interval);
        if (!occurrence) continue;
        if (occurrence > last) return false;
        if (!removed.has(occurrence.toUTC().toISO())) return true;
    }
    // Dans le doute, on garde la série plutôt que de la supprimer
    return true;
}

/**
 * Recalcule les occurrences retirées quand la série est modifiée.
 * Si seul le début change (même fréquence, intervalle et fuseau), chaque exception suit son
 * occurrence : la 3e occurrence retirée reste la 3e, à sa nouvelle date. Si la règle change,
 * on garde les exceptions qui tombent encore sur une occurrence, et on abandonne les autres.
 * @param {{ start: string, recurrence: ?Object }} before Série avant modification
 * @param {{ start: string, recurrence: ?Object }} after Série après modification
 * @param {string[]} exceptions Débuts (ISO UTC) des occurrences retirées
 * @returns {string[]} Exceptions à garder
 */
export function remapExceptions(before, after, exceptions) {
    const previous = before.recurrence;
    const next = after.recurrence;
    if (!previous || !next) return [];
    // Nouvelle règle : on garde seulement les exceptions qui sont encore des occurrences de la série.
    // Sinon une occurrence modifiée à part réapparaîtrait en double.
    if (previous.frequency !== next.frequency || previous.interval !== next.interval
        || previous.timeZone !== next.timeZone) {
        return exceptions.filter(exception => isOccurrence({ ...after, exceptions: [] }, exception));
    }
    if (before.start === after.start) return exceptions;

    const unit = UNITS[previous.frequency];
    const oldFirst = firstOccurrence(before.start, previous.timeZone);
    const newFirst = firstOccurrence(after.start, next.timeZone);
    return exceptions.flatMap(exception => {
        const local = firstOccurrence(exception, previous.timeZone);
        const step = Math.round(local.diff(oldFirst, unit).as(unit));
        if (occurrenceAt(oldFirst, previous.frequency, step)?.toMillis() !== local.toMillis()) return [];
        const moved = occurrenceAt(newFirst, next.frequency, step);
        return moved ? [moved.toUTC().toISO()] : [];
    });
}

/**
 * Nouveau début d'une série quand on la modifie depuis une de ses occurrences.
 * Le calcul se fait en heure locale dans le fuseau de la série : déplacer l'occurrence de mars au
 * lendemain à 10h donne une série le lendemain à 10h, même si un changement d'heure les sépare
 * (un écart en millisecondes la décalerait d'une heure).
 * @param {string} seriesStart Début actuel de la série (ISO UTC)
 * @param {string} timeZone Fuseau de la série
 * @param {string} from Début d'origine de l'occurrence modifiée (ISO UTC)
 * @param {string} to Nouveau début de cette occurrence (ISO UTC)
 * @returns {string} Nouveau début de la série (ISO UTC)
 */
export function shiftSeriesStart(seriesStart, timeZone, from, to) {
    const series = firstOccurrence(seriesStart, timeZone);
    const before = firstOccurrence(from, timeZone);
    const after = firstOccurrence(to, timeZone);
    const days = Math.round(after.startOf("day").diff(before.startOf("day"), "days").days);
    return series.plus({ days })
        .set({ hour: after.hour, minute: after.minute, second: after.second, millisecond: after.millisecond })
        .toUTC().toISO();
}

/**
 * Première occurrence encore présente qui commence à partir de « after » (et avant « before »).
 * Sert à la recherche : une série y apparaît une seule fois, à cette occurrence.
 * @param {Object} event Rendez-vous (avec ses exceptions)
 * @param {string} after Début minimal (inclus), ISO
 * @param {?string} [before] Début maximal (exclu), ISO
 * @returns {?Object} L'occurrence (start, seriesStart), ou null
 */
export function nextOccurrence(event, after, before = null) {
    const { exceptions = [], ...series } = event;
    const from = Date.parse(after);
    const limit = before ? Date.parse(before) : Infinity;
    if (!event.recurrence) {
        const start = Date.parse(event.start);
        return start >= from && start < limit ? series : null;
    }

    const { frequency, interval, timeZone } = event.recurrence;
    const unit = UNITS[frequency];
    const first = firstOccurrence(event.start, timeZone);
    const last = untilInstant(event.recurrence)?.toMillis() ?? Infinity;
    const removed = new Set(exceptions);
    // On saute près de « after », puis on avance ; chaque exception cache au plus une occurrence
    const elapsed = Math.floor(DateTime.fromMillis(from, { zone: timeZone }).diff(first, unit).as(unit) / interval) - 1;
    let step = Math.max(0, elapsed);
    for (let checked = 0; checked < (removed.size + 1) * 100; checked++, step++) {
        const occurrence = occurrenceAt(first, frequency, step * interval);
        if (!occurrence) continue;
        const start = occurrence.toMillis();
        if (start > last || start >= limit) return null;
        const iso = occurrence.toUTC().toISO();
        if (start >= from && !removed.has(iso)) return { ...series, start: iso, seriesStart: event.start };
    }
    return null;
}

