/*
 * Rendez-vous répétés : le calcul des occurrences seul, puis les routes HTTP (création, lecture
 * d'une période, modification, suppression, import et export .ics) avec une base SQLite en mémoire.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import Database from "better-sqlite3";
import { createApp } from "../app.js";
import { expandOccurrences, hasRemainingOccurrences, lastOccurrenceDate } from "../recurrence/recurrence.js";
import { parseIcs } from "../ics/ics.js";

const secret = "test-only-secret-for-recurrence-regressions";
const schema = readFileSync(new URL("../database/schema.sql", import.meta.url), "utf8");
const password = createHash("sha256").update("mot-de-passe-test").digest("hex");

const startsOf = occurrences => occurrences.map(occurrence => occurrence.start);

function recurring(start, duration, recurrence) {
    return { id: 1, start, duration, title: "RDV", recurrence: { interval: 1, until: null, timeZone: "UTC", ...recurrence } };
}

test("une répétition hebdomadaire garde l'heure locale au changement d'heure", () => {
    // 10h à Paris : 08:00Z en heure d'été, 09:00Z après le 25 octobre 2026
    const event = recurring("2026-10-14T08:00:00.000Z", 60, { frequency: "semaine", timeZone: "Europe/Paris" });
    assert.deepEqual(startsOf(expandOccurrences(event, "2026-10-12T00:00:00Z", "2026-11-05T00:00:00Z")), [
        "2026-10-14T08:00:00.000Z",
        "2026-10-21T08:00:00.000Z",
        "2026-10-28T09:00:00.000Z",
        "2026-11-04T09:00:00.000Z"
    ]);
});

test("les mois sans 31 et les années sans 29 février sont sautés", () => {
    const monthly = recurring("2026-01-31T09:00:00.000Z", 30, { frequency: "mois" });
    assert.deepEqual(startsOf(expandOccurrences(monthly, "2026-01-01T00:00:00Z", "2026-08-01T00:00:00Z")), [
        "2026-01-31T09:00:00.000Z",
        "2026-03-31T09:00:00.000Z",
        "2026-05-31T09:00:00.000Z",
        "2026-07-31T09:00:00.000Z"
    ]);

    const yearly = recurring("2028-02-29T09:00:00.000Z", 30, { frequency: "annee" });
    assert.deepEqual(startsOf(expandOccurrences(yearly, "2028-01-01T00:00:00Z", "2037-01-01T00:00:00Z")), [
        "2028-02-29T09:00:00.000Z",
        "2032-02-29T09:00:00.000Z",
        "2036-02-29T09:00:00.000Z"
    ]);
});

test("l'intervalle et la date de fin (incluse) limitent les occurrences", () => {
    const event = recurring("2026-12-01T09:00:00.000Z", 60, {
        frequency: "jour", interval: 2, until: "2026-12-09", timeZone: "Europe/Paris"
    });
    const occurrences = expandOccurrences(event, "2026-12-04T00:00:00Z", "2027-01-01T00:00:00Z");
    assert.deepEqual(startsOf(occurrences), [
        "2026-12-05T09:00:00.000Z",
        "2026-12-07T09:00:00.000Z",
        "2026-12-09T09:00:00.000Z"
    ]);
    assert.ok(occurrences.every(occurrence => occurrence.seriesStart === event.start && occurrence.id === 1));
});

test("une occurrence commencée avant la période mais qui la chevauche est gardée, même des années après", () => {
    // Tous les jours de 23h à 2h (UTC)
    const event = recurring("2026-12-01T23:00:00.000Z", 180, { frequency: "jour" });
    assert.deepEqual(startsOf(expandOccurrences(event, "2031-06-02T00:00:00Z", "2031-06-03T00:00:00Z")), [
        "2031-06-01T23:00:00.000Z",
        "2031-06-02T23:00:00.000Z"
    ]);
});

test("un rendez-vous sans répétition est renvoyé seulement s'il chevauche la période", () => {
    const event = { id: 1, start: "2026-12-01T09:00:00.000Z", duration: 60, recurrence: null };
    assert.deepEqual(expandOccurrences(event, "2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z"), [event]);
    assert.deepEqual(expandOccurrences(event, "2026-12-02T00:00:00Z", "2026-12-03T00:00:00Z"), []);
});

// Prépare une base, un serveur et un propriétaire avec un agenda
async function fixture(t) {
    const database = new Database(":memory:");
    database.pragma("foreign_keys = ON");
    database.exec(schema);
    const server = createApp({ database, secret }).listen(0, "127.0.0.1");
    await once(server, "listening");
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    t.after(async () => {
        server.closeAllConnections();
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        if (database.open) database.close();
    });

    let cookie = null;
    async function json(path, { method = "GET", body } = {}) {
        const headers = { Accept: "application/json" };
        if (body !== undefined) headers["Content-Type"] = "application/json";
        if (cookie) headers.Cookie = cookie;
        const response = await fetch(`${baseUrl}${path}`, {
            method, headers, body: body === undefined ? undefined : JSON.stringify(body)
        });
        return { response, data: response.status === 204 ? null : await response.json() };
    }

    await json("/users/add", { method: "POST", body: { username: "owner", password } });
    const login = await json("/users/login", { method: "POST", body: { username: "owner", password } });
    cookie = login.response.headers.get("set-cookie").split(";")[0];
    const calendar = (await json("/calendars", { method: "POST", body: { name: "Cours" } })).data;

    const eventsUrl = `/calendars/${calendar.id}/events`;
    const createEvent = body => json(eventsUrl, { method: "POST", body });
    const updateEvent = (id, body) => json(`${eventsUrl}/${id}`, { method: "PATCH", body });
    const week = date => json(`/calendars/${calendar.id}/week?date=${date}&timeZone=Europe/Paris`);

    async function rawFetch(path, options = {}) {
        return fetch(`${baseUrl}${path}`, { ...options, headers: { ...options.headers, Cookie: cookie } });
    }

    const occurrenceUrl = (id, start) => `${eventsUrl}/${id}/occurrences/${encodeURIComponent(start)}`;
    const updateOccurrence = (id, start, body) => json(occurrenceUrl(id, start), { method: "PATCH", body });
    const deleteOccurrence = (id, start) => json(occurrenceUrl(id, start), { method: "DELETE" });

    // Un second compte, membre de l'agenda avec le droit donné ; renvoie sa fonction de requête
    async function member(username, permission) {
        await json("/users/add", { method: "POST", body: { username, password } });
        const response = await fetch(`${baseUrl}/users/login`, {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password })
        });
        const memberCookie = response.headers.get("set-cookie").split(";")[0];
        const { id } = database.prepare("SELECT id FROM user WHERE username = ?").get(username);
        database.prepare(`
            INSERT INTO calendarUser (calendar_id, user_id, permission_id)
            SELECT ?, ?, id FROM permissionType WHERE label = ?
        `).run(calendar.id, id, permission);
        return (path, method, body) => fetch(`${baseUrl}${path}`, {
            method,
            headers: { Cookie: memberCookie, ...(body ? { "Content-Type": "application/json" } : {}) },
            body: body ? JSON.stringify(body) : undefined
        });
    }

    return {
        database, json, calendar, createEvent, updateEvent, week, rawFetch, updateOccurrence, deleteOccurrence,
        occurrenceUrl, member
    };
}

// Cours tous les mardis à 10h (heure de Paris) à partir du 1er décembre 2026
const weeklyCourse = {
    start: "2026-12-01T09:00:00Z",
    duration: 90,
    title: "Cours",
    recurrence: { frequency: "semaine", interval: 1, until: null, timeZone: "Europe/Paris" }
};

test("un rendez-vous répété apparaît chaque semaine dans les périodes demandées", async t => {
    const { createEvent, week, json, calendar } = await fixture(t);
    const created = await createEvent(weeklyCourse);
    assert.equal(created.response.status, 201);
    assert.deepEqual(created.data.recurrence, weeklyCourse.recurrence);

    // Trois semaines plus tard, et après le passage à l'heure d'été (10h = 08:00Z)
    const december = await week("2026-12-22");
    assert.deepEqual(december.data.events.map(({ id, start, seriesStart }) => ({ id, start, seriesStart })), [
        { id: created.data.id, start: "2026-12-22T09:00:00.000Z", seriesStart: "2026-12-01T09:00:00.000Z" }
    ]);
    const april = await week("2027-04-06");
    assert.deepEqual(april.data.events.map(event => event.start), ["2027-04-06T08:00:00.000Z"]);

    // Avant le début de la série : rien
    const before = await week("2026-11-24");
    assert.deepEqual(before.data.events, []);

    const month = await json(`/calendars/${calendar.id}/month?date=2026-12-15&timeZone=Europe/Paris`);
    assert.equal(month.data.events.length, 5);
});

test("une répétition a des valeurs par défaut et refuse les valeurs invalides", async t => {
    const { createEvent } = await fixture(t);
    const base = { start: "2026-12-01T09:00:00Z", duration: 60, title: "RDV" };

    const defaults = await createEvent({ ...base, recurrence: { frequency: "jour" } });
    assert.equal(defaults.response.status, 201);
    assert.deepEqual(defaults.data.recurrence, { frequency: "jour", interval: 1, until: null, timeZone: "Europe/Paris" });

    const invalid = [
        { frequency: "heure" },
        { frequency: "jour", interval: 0 },
        { frequency: "jour", interval: 1.5 },
        { frequency: "jour", until: "01/12/2026" },
        { frequency: "jour", until: "2026-11-30" },
        { frequency: "jour", timeZone: "Mars/Olympus" },
        { frequency: "jour", couleur: "rouge" },
        "semaine"
    ];
    for (const recurrence of invalid) {
        const { response } = await createEvent({ ...base, recurrence });
        assert.equal(response.status, 400, JSON.stringify(recurrence));
    }

    // Plus de 25 h chaque jour chevaucherait le suivant (25 h pile est permis : journée du changement d'heure)
    const tooLong = await createEvent({ ...base, duration: 25 * 60 + 1, recurrence: { frequency: "jour" } });
    assert.equal(tooLong.response.status, 400);
    assert.match(tooLong.data.error, /plus longtemps/);
});

test("on peut modifier, raccourcir puis retirer la répétition d'une série", async t => {
    const { createEvent, updateEvent, week, database } = await fixture(t);
    const { data: event } = await createEvent(weeklyCourse);

    // Modifier le titre garde la répétition
    const renamed = await updateEvent(event.id, { title: "Cours de maths" });
    assert.deepEqual(renamed.data.recurrence, weeklyCourse.recurrence);

    // « Cette occurrence et les suivantes » : la série s'arrête la veille du 15 décembre
    const shortened = await updateEvent(event.id, { recurrence: { ...weeklyCourse.recurrence, until: "2026-12-14" } });
    assert.equal(shortened.response.status, 200);
    assert.equal((await week("2026-12-08")).data.events.length, 1);
    assert.deepEqual((await week("2026-12-15")).data.events, []);

    // Une durée trop longue pour la répétition existante est refusée
    const tooLong = await updateEvent(event.id, { duration: 8 * 24 * 60 });
    assert.equal(tooLong.response.status, 400);

    const single = await updateEvent(event.id, { recurrence: null });
    assert.equal(single.data.recurrence, null);
    assert.deepEqual((await week("2026-12-08")).data.events, []);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM frequency2Event").get().count, 0);
});

test("supprimer un rendez-vous répété supprime toute la série et sa répétition", async t => {
    const { createEvent, json, calendar, week, database } = await fixture(t);
    const { data: event } = await createEvent(weeklyCourse);

    const { response } = await json(`/calendars/${calendar.id}/events/${event.id}`, { method: "DELETE" });
    assert.equal(response.status, 204);
    assert.deepEqual((await week("2026-12-08")).data.events, []);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM frequency2Event").get().count, 0);
});

test("l'historique garde l'ancienne et la nouvelle répétition", async t => {
    const { createEvent, updateEvent, json, calendar } = await fixture(t);
    const { data: event } = await createEvent(weeklyCourse);
    await updateEvent(event.id, { recurrence: { ...weeklyCourse.recurrence, interval: 2 } });

    const history = await json(`/calendars/${calendar.id}/history`);
    const update = history.data.find(activity => activity.action === "event_updated");
    assert.equal(update.details.changes.recurrence.before.interval, 1);
    assert.equal(update.details.changes.recurrence.after.interval, 2);
});

test("l'export écrit un RRULE avec le fuseau, et l'import recrée la même série", async t => {
    const { createEvent, json, rawFetch, calendar } = await fixture(t);
    await createEvent({ ...weeklyCourse, recurrence: { ...weeklyCourse.recurrence, interval: 2, until: "2027-06-30" } });

    const text = await (await rawFetch(`/calendars/${calendar.id}/ics`)).text();
    const lines = text.split("\r\n");
    assert.ok(lines.includes("DTSTART;TZID=Europe/Paris:20261201T100000"));
    assert.ok(lines.includes("DTEND;TZID=Europe/Paris:20261201T113000"));
    assert.ok(lines.includes("RRULE:FREQ=WEEKLY;INTERVAL=2;UNTIL=20270630T215959Z"));

    const other = (await json("/calendars", { method: "POST", body: { name: "Copie" } })).data;
    const imported = await rawFetch(`/calendars/${other.id}/ics?timeZone=Europe/Paris`, {
        method: "POST", headers: { "Content-Type": "text/calendar", Accept: "application/json" }, body: text
    });
    assert.deepEqual(await imported.json(), { imported: 1, duplicates: 0, skipped: 0, simplified: 0 });

    const week = await json(`/calendars/${other.id}/week?date=2026-12-15&timeZone=Europe/Paris`);
    assert.deepEqual(week.data.events.map(({ start, recurrence }) => ({ start, recurrence })), [{
        start: "2026-12-15T09:00:00.000Z",
        recurrence: { frequency: "semaine", interval: 2, until: "2027-06-30", timeZone: "Europe/Paris" }
    }]);
});

test("l'import reprend les RRULE simples et EXDATE, et simplifie les autres", async t => {
    const { json, rawFetch, calendar } = await fixture(t);
    const vevent = (summary, start, rule, extra = []) => [
        "BEGIN:VEVENT",
        `DTSTART;TZID=Europe/Paris:${start}`,
        "DURATION:PT1H",
        `SUMMARY:${summary}`,
        `RRULE:${rule}`,
        ...extra,
        "END:VEVENT"
    ];
    const text = [
        "BEGIN:VCALENDAR",
        // Lundi 7 décembre 2026 : BYDAY=MO ne fait que répéter le jour du début, COUNT=3 -> jusqu'au 21
        ...vevent("Hebdo", "20261207T090000", "FREQ=WEEKLY;WKST=MO;BYDAY=MO;COUNT=3"),
        // UNTIL à 08:00Z le 30 : l'occurrence de 9h (08:00Z) ce jour-là est incluse
        ...vevent("Quotidien", "20261228T090000", "FREQ=DAILY;UNTIL=20261230T080000Z"),
        // Deux jours par semaine : impossible à représenter, importé une seule fois
        ...vevent("Lundi et mercredi", "20261207T140000", "FREQ=WEEKLY;BYDAY=MO,WE"),
        // Série avec une date retirée (EXDATE) : l'occurrence du 15 n'apparaît pas
        ...vevent("Avec exception", "20261208T110000", "FREQ=WEEKLY", ["EXDATE;TZID=Europe/Paris:20261215T110000"]),
        "END:VCALENDAR"
    ].join("\r\n");

    const response = await rawFetch(`/calendars/${calendar.id}/ics`, {
        method: "POST", headers: { "Content-Type": "text/calendar", Accept: "application/json" }, body: text
    });
    assert.deepEqual(await response.json(), { imported: 4, duplicates: 0, skipped: 0, simplified: 1 });

    const month = await json(`/calendars/${calendar.id}/month?date=2026-12-01&timeZone=Europe/Paris`);
    const byTitle = {};
    for (const event of month.data.events) (byTitle[event.title] ??= []).push(event);

    assert.deepEqual(byTitle.Hebdo.map(event => event.start),
        ["2026-12-07T08:00:00.000Z", "2026-12-14T08:00:00.000Z", "2026-12-21T08:00:00.000Z"]);
    assert.equal(byTitle.Hebdo[0].recurrence.until, "2026-12-21");
    assert.deepEqual(byTitle.Quotidien.map(event => event.start),
        ["2026-12-28T08:00:00.000Z", "2026-12-29T08:00:00.000Z", "2026-12-30T08:00:00.000Z"]);
    assert.equal(byTitle["Lundi et mercredi"].length, 1);
    assert.equal(byTitle["Lundi et mercredi"][0].recurrence, null);
    assert.deepEqual(byTitle["Avec exception"].map(event => event.start),
        ["2026-12-08T10:00:00.000Z", "2026-12-22T10:00:00.000Z", "2026-12-29T10:00:00.000Z"]);
});

// --- Une seule occurrence --------------------------------------------------------------------------

const weekStarts = response => response.data.events.map(event => `${event.title} ${event.start}`);

test("on peut supprimer une seule occurrence, les autres restent", async t => {
    const { createEvent, deleteOccurrence, week, json, calendar } = await fixture(t);
    const { data: event } = await createEvent(weeklyCourse);

    const { response } = await deleteOccurrence(event.id, "2026-12-08T09:00:00.000Z");
    assert.equal(response.status, 204);
    assert.deepEqual((await week("2026-12-08")).data.events, []);
    assert.deepEqual(weekStarts(await week("2026-12-01")), ["Cours 2026-12-01T09:00:00.000Z"]);
    assert.deepEqual(weekStarts(await week("2026-12-15")), ["Cours 2026-12-15T09:00:00.000Z"]);

    // Déjà supprimée, jamais existé, mal écrite, ou rdv qui ne se répète pas
    assert.equal((await deleteOccurrence(event.id, "2026-12-08T09:00:00.000Z")).response.status, 404);
    assert.equal((await deleteOccurrence(event.id, "2026-12-09T09:00:00.000Z")).response.status, 404);
    assert.equal((await deleteOccurrence(event.id, "hier")).response.status, 400);
    const { data: single } = await createEvent({ start: "2026-12-02T09:00:00Z", duration: 30, title: "Unique" });
    assert.equal((await deleteOccurrence(single.id, "2026-12-02T09:00:00.000Z")).response.status, 400);

    const history = await json(`/calendars/${calendar.id}/history`);
    const removed = history.data.find(activity => activity.action === "event_occurrence_deleted");
    assert.equal(removed.details.occurrenceStart, "2026-12-08T09:00:00.000Z");
});

test("modifier une seule occurrence la remplace par un rendez-vous séparé", async t => {
    const { createEvent, updateOccurrence, week, json, calendar } = await fixture(t);
    const { data: event } = await createEvent({ ...weeklyCourse, description: "Salle B", reminderTime: 15 });

    // Le cours du 8 est décalé à 14h et change de titre ; le reste vient de la série
    const { response, data } = await updateOccurrence(event.id, "2026-12-08T09:00:00.000Z", {
        start: "2026-12-08T13:00:00Z", title: "Cours (rattrapage)"
    });
    assert.equal(response.status, 200);
    assert.notEqual(data.id, event.id);
    assert.deepEqual(
        { start: data.start, duration: data.duration, title: data.title, description: data.description,
            reminderTime: data.reminderTime, recurrence: data.recurrence },
        { start: "2026-12-08T13:00:00.000Z", duration: 90, title: "Cours (rattrapage)", description: "Salle B",
            reminderTime: 15, recurrence: null }
    );

    assert.deepEqual(weekStarts(await week("2026-12-08")), ["Cours (rattrapage) 2026-12-08T13:00:00.000Z"]);
    assert.deepEqual(weekStarts(await week("2026-12-15")), ["Cours 2026-12-15T09:00:00.000Z"]);

    // Sans start, l'occurrence garde son horaire
    const kept = await updateOccurrence(event.id, "2026-12-15T09:00:00.000Z", { title: "Cours annulé ?" });
    assert.equal(kept.data.start, "2026-12-15T09:00:00.000Z");

    // Une occurrence seule ne peut pas avoir de répétition
    const withRecurrence = await updateOccurrence(event.id, "2026-12-22T09:00:00.000Z", {
        recurrence: { frequency: "jour" }
    });
    assert.equal(withRecurrence.response.status, 400);

    const history = await json(`/calendars/${calendar.id}/history`);
    const updated = history.data.filter(activity => activity.action === "event_occurrence_updated");
    assert.equal(updated.length, 2);
});

test("les occurrences retirées suivent la série quand elle est décalée", async t => {
    const { createEvent, deleteOccurrence, updateEvent, week } = await fixture(t);
    const { data: event } = await createEvent(weeklyCourse);
    await deleteOccurrence(event.id, "2026-12-08T09:00:00.000Z");

    // La série passe du mardi 10h au mercredi 11h : le cours retiré est celui du mercredi 9
    await updateEvent(event.id, { start: "2026-12-02T10:00:00Z" });
    assert.deepEqual(weekStarts(await week("2026-12-08")), []);
    assert.deepEqual(weekStarts(await week("2026-12-15")), ["Cours 2026-12-16T10:00:00.000Z"]);

    // Changer la règle (toutes les semaines -> tous les jours) garde l'exception du 9, qui tombe encore
    // sur une occurrence : 6 jours sur 7 cette semaine-là
    await updateEvent(event.id, { recurrence: { ...weeklyCourse.recurrence, frequency: "jour" } });
    const days = (await week("2026-12-08")).data.events.map(item => item.start);
    assert.equal(days.length, 6);
    assert.ok(!days.includes("2026-12-09T10:00:00.000Z"));
});

test("supprimer la dernière occurrence d'une série qui a une fin supprime le rendez-vous", async t => {
    const { createEvent, deleteOccurrence, database } = await fixture(t);
    const { data: event } = await createEvent({
        ...weeklyCourse, recurrence: { ...weeklyCourse.recurrence, until: "2026-12-08" }
    });

    await deleteOccurrence(event.id, "2026-12-01T09:00:00.000Z");
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM event").get().count, 1);
    await deleteOccurrence(event.id, "2026-12-08T09:00:00.000Z");
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM event").get().count, 0);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM eventException").get().count, 0);
});

test("un visiteur ne peut ni modifier ni supprimer une occurrence", async t => {
    const { createEvent, occurrenceUrl, member, week } = await fixture(t);
    const { data: event } = await createEvent(weeklyCourse);
    const asVisitor = await member("visitor", "visiteur");

    const url = occurrenceUrl(event.id, "2026-12-08T09:00:00.000Z");
    assert.equal((await asVisitor(url, "DELETE")).status, 403);
    assert.equal((await asVisitor(url, "PATCH", { title: "Piraté" })).status, 403);
    assert.equal((await week("2026-12-08")).data.events.length, 1);
});

test("l'export écrit EXDATE et l'occurrence modifiée ; le réimport donne les mêmes occurrences", async t => {
    const { createEvent, deleteOccurrence, updateOccurrence, json, rawFetch, calendar } = await fixture(t);
    const { data: event } = await createEvent(weeklyCourse);
    await deleteOccurrence(event.id, "2026-12-08T09:00:00.000Z");
    await updateOccurrence(event.id, "2026-12-15T09:00:00.000Z", { start: "2026-12-16T09:00:00Z" });

    const text = await (await rawFetch(`/calendars/${calendar.id}/ics`)).text();
    const lines = text.split("\r\n");
    assert.ok(lines.includes("EXDATE;TZID=Europe/Paris:20261208T100000"));
    assert.ok(lines.includes("EXDATE;TZID=Europe/Paris:20261215T100000"));
    assert.ok(lines.includes("DTSTART:20261216T090000Z"));

    const other = (await json("/calendars", { method: "POST", body: { name: "Copie" } })).data;
    const imported = await rawFetch(`/calendars/${other.id}/ics`, {
        method: "POST", headers: { "Content-Type": "text/calendar", Accept: "application/json" }, body: text
    });
    assert.deepEqual(await imported.json(), { imported: 2, duplicates: 0, skipped: 0, simplified: 0 });

    const monthOf = async id => (await json(`/calendars/${id}/month?date=2026-12-01&timeZone=Europe/Paris`))
        .data.events.map(item => item.start);
    assert.deepEqual(await monthOf(other.id), await monthOf(calendar.id));
    assert.deepEqual(await monthOf(other.id), [
        "2026-12-01T09:00:00.000Z", "2026-12-16T09:00:00.000Z", "2026-12-22T09:00:00.000Z", "2026-12-29T09:00:00.000Z"
    ]);
});

test("l'import relie une occurrence modifiée (RECURRENCE-ID) à sa série par l'UID", async t => {
    const { json, rawFetch, calendar } = await fixture(t);
    // Comme Google : l'occurrence modifiée est un VEVENT à part, avec le même UID que la série
    const text = [
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT",
        "UID:abc@google.com",
        "RECURRENCE-ID;TZID=Europe/Paris:20261208T100000",
        "DTSTART;TZID=Europe/Paris:20261208T160000",
        "DTEND;TZID=Europe/Paris:20261208T170000",
        "SUMMARY:Cours déplacé",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "UID:abc@google.com",
        "DTSTART;TZID=Europe/Paris:20261201T100000",
        "DTEND;TZID=Europe/Paris:20261201T110000",
        "RRULE:FREQ=WEEKLY;COUNT=3",
        "SUMMARY:Cours",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "UID:orpheline@google.com",
        "RECURRENCE-ID:20261210T090000Z",
        "DTSTART:20261210T130000Z",
        "DURATION:PT1H",
        "SUMMARY:Sans sa série",
        "END:VEVENT",
        "END:VCALENDAR"
    ].join("\r\n");

    const response = await rawFetch(`/calendars/${calendar.id}/ics`, {
        method: "POST", headers: { "Content-Type": "text/calendar", Accept: "application/json" }, body: text
    });
    assert.deepEqual(await response.json(), { imported: 3, duplicates: 0, skipped: 0, simplified: 1 });

    const month = await json(`/calendars/${calendar.id}/month?date=2026-12-01&timeZone=Europe/Paris`);
    assert.deepEqual(month.data.events.map(event => `${event.title} ${event.start}`), [
        "Cours 2026-12-01T09:00:00.000Z",
        "Cours déplacé 2026-12-08T15:00:00.000Z",
        "Sans sa série 2026-12-10T13:00:00.000Z",
        "Cours 2026-12-15T09:00:00.000Z"
    ]);
});


// --- Non-régression : cas trouvés à la relecture ------------------------------------------------

const importText = (rawFetch, calendarId, lines) => rawFetch(`/calendars/${calendarId}/ics?timeZone=Europe/Paris`, {
    method: "POST",
    headers: { "Content-Type": "text/calendar", Accept: "application/json" },
    body: ["BEGIN:VCALENDAR", ...lines.flat(), "END:VCALENDAR"].join("\r\n")
}).then(response => response.json());

test("import : une occurrence modifiée à l'heure de sa série n'est pas prise pour un doublon", async t => {
    const { rawFetch, json, calendar } = await fixture(t);
    // Google : seule la description de la 1re occurrence a changé ; l'ordre du fichier ne compte pas
    const result = await importText(rawFetch, calendar.id, [
        ["BEGIN:VEVENT", "UID:x@g", "RECURRENCE-ID;TZID=Europe/Paris:20261201T100000",
            "DTSTART;TZID=Europe/Paris:20261201T100000", "DURATION:PT1H", "SUMMARY:Cours", "DESCRIPTION:Salle B", "END:VEVENT"],
        ["BEGIN:VEVENT", "UID:x@g", "DTSTART;TZID=Europe/Paris:20261201T100000", "DURATION:PT1H",
            "RRULE:FREQ=WEEKLY;COUNT=3", "SUMMARY:Cours", "END:VEVENT"]
    ]);
    assert.deepEqual(result, { imported: 2, duplicates: 0, skipped: 0, simplified: 0 });

    const month = await json(`/calendars/${calendar.id}/month?date=2026-12-01&timeZone=Europe/Paris`);
    assert.deepEqual(month.data.events.map(event => [event.start, event.description, Boolean(event.recurrence)]), [
        ["2026-12-01T09:00:00.000Z", "Salle B", false],
        ["2026-12-08T09:00:00.000Z", null, true],
        ["2026-12-15T09:00:00.000Z", null, true]
    ]);
});

test("import : une série n'est pas le doublon d'un rendez-vous ponctuel au même horaire", async t => {
    const { rawFetch, createEvent, json, calendar } = await fixture(t);
    await createEvent({ start: "2026-12-01T09:00:00Z", duration: 60, title: "Cours" });
    const result = await importText(rawFetch, calendar.id, [["BEGIN:VEVENT", "DTSTART;TZID=Europe/Paris:20261201T100000",
        "DURATION:PT1H", "RRULE:FREQ=WEEKLY;COUNT=2", "SUMMARY:Cours", "END:VEVENT"]]);
    assert.deepEqual(result, { imported: 1, duplicates: 0, skipped: 0, simplified: 0 });
    const month = await json(`/calendars/${calendar.id}/month?date=2026-12-01&timeZone=Europe/Paris`);
    assert.equal(month.data.events.length, 3);
});

test("import : un COUNT énorme reste rapide, et un agenda interdit est refusé avant la lecture", async t => {
    const { rawFetch, json, calendar } = await fixture(t);
    const huge = index => ["BEGIN:VEVENT", "DTSTART:20261231T090000Z", "DURATION:PT1H",
        `RRULE:FREQ=${index % 2 ? "MONTHLY" : "DAILY"};COUNT=99999`, `SUMMARY:X${index}`, "END:VEVENT"];

    let begin = Date.now();
    const denied = await importText(rawFetch, 999999, Array.from({ length: 2000 }, (_, index) => huge(index)));
    assert.match(denied.error, /introuvable/);
    assert.ok(Date.now() - begin < 1000, `refus trop lent : ${Date.now() - begin} ms`);

    begin = Date.now();
    const result = await importText(rawFetch, calendar.id, Array.from({ length: 200 }, (_, index) => huge(index)));
    assert.ok(Date.now() - begin < 3000, `import trop lent : ${Date.now() - begin} ms`);
    assert.deepEqual(result, { imported: 200, duplicates: 0, skipped: 0, simplified: 0 });

    // 99 999 jours après le 31/12/2026 : 2300 ; tous les 31 du mois : la date est au-delà de l'an 9999, donc sans fin
    const week = await json(`/calendars/${calendar.id}/week?date=2026-12-31&timeZone=Europe/Paris`);
    const byTitle = Object.fromEntries(week.data.events.map(event => [event.title, event.recurrence.until]));
    assert.equal(byTitle.X0, "2300-10-14");
    assert.equal(byTitle.X1, null);
});

test("import : UNTIL avant DTSTART garde une occurrence, INTERVAL trop grand devient un rendez-vous simple", async t => {
    const { rawFetch, json, calendar } = await fixture(t);
    const result = await importText(rawFetch, calendar.id, [
        ["BEGIN:VEVENT", "DTSTART;TZID=Europe/Paris:20261201T100000", "DURATION:PT1H",
            "RRULE:FREQ=DAILY;UNTIL=20261201T000000Z", "SUMMARY:Une fois", "END:VEVENT"],
        ["BEGIN:VEVENT", "DTSTART;TZID=Europe/Paris:20261202T100000", "DURATION:PT1H",
            "RRULE:FREQ=DAILY;INTERVAL=1000", "SUMMARY:Intervalle", "END:VEVENT"]
    ]);
    assert.deepEqual(result, { imported: 2, duplicates: 0, skipped: 0, simplified: 1 });
    const week = await json(`/calendars/${calendar.id}/week?date=2026-12-01&timeZone=Europe/Paris`);
    assert.deepEqual(week.data.events.map(event => event.title), ["Une fois", "Intervalle"]);
});

test("import : une occurrence modifiée est rattachée à la bonne série quand deux séries partagent un UID", async t => {
    const { rawFetch, json, calendar } = await fixture(t);
    const result = await importText(rawFetch, calendar.id, [
        ["BEGIN:VEVENT", "UID:s@g", "DTSTART;TZID=Europe/Paris:20261201T100000", "DURATION:PT1H",
            "RRULE:FREQ=WEEKLY;UNTIL=20261208T235959Z", "SUMMARY:Cours", "END:VEVENT"],
        ["BEGIN:VEVENT", "UID:s@g", "DTSTART;TZID=Europe/Paris:20261215T110000", "DURATION:PT1H",
            "RRULE:FREQ=WEEKLY;COUNT=2", "SUMMARY:Cours", "END:VEVENT"],
        ["BEGIN:VEVENT", "UID:s@g", "RECURRENCE-ID;TZID=Europe/Paris:20261208T100000",
            "DTSTART;TZID=Europe/Paris:20261209T100000", "DURATION:PT1H", "SUMMARY:Cours", "END:VEVENT"]
    ]);
    assert.equal(result.simplified, 0);
    const month = await json(`/calendars/${calendar.id}/month?date=2026-12-01&timeZone=Europe/Paris`);
    assert.deepEqual(month.data.events.map(event => event.start), [
        "2026-12-01T09:00:00.000Z", "2026-12-09T09:00:00.000Z", "2026-12-15T10:00:00.000Z", "2026-12-22T10:00:00.000Z"
    ]);
});

test("modifier la série depuis une occurrence la décale en heure locale, même à travers un changement d'heure", async t => {
    const { createEvent, updateEvent, json, calendar } = await fixture(t);
    // Tous les samedis à 10h depuis le 27/03/2027 ; le passage à l'heure d'été est le 28/03
    const { data: event } = await createEvent({ ...weeklyCourse, start: "2027-03-27T09:00:00Z" });

    // On déplace l'occurrence du samedi 03/04 (10h) au dimanche 04/04 à 10h, pour toute la série
    const { data } = await updateEvent(event.id, {
        start: "2027-04-04T08:00:00Z", occurrenceStart: "2027-04-03T08:00:00.000Z"
    });
    assert.equal(data.start, "2027-03-28T08:00:00.000Z");

    const week = await json(`/calendars/${calendar.id}/week?date=2027-04-05&timeZone=Europe/Paris`);
    assert.deepEqual(week.data.events.map(item => item.start), ["2027-04-11T08:00:00.000Z"]);

    // occurrenceStart sans start, ou sur un rdv qui ne se répète pas : refusé
    assert.equal((await updateEvent(event.id, { occurrenceStart: "2027-04-03T08:00:00Z" })).response.status, 400);
    const { data: single } = await createEvent({ start: "2027-04-01T08:00:00Z", duration: 30, title: "Unique" });
    const refused = await updateEvent(single.id, { start: "2027-04-02T08:00:00Z", occurrenceStart: "2027-04-01T08:00:00Z" });
    assert.equal(refused.response.status, 400);
});

test("une série dont il ne reste aucune occurrence est supprimée, pas laissée invisible", async t => {
    const { createEvent, updateEvent, updateOccurrence, deleteOccurrence, database } = await fixture(t);
    const count = () => database.prepare("SELECT COUNT(*) AS count FROM event").get().count;

    // « Celle-ci et les suivantes » sur la 2e occurrence alors que la 1re est déjà supprimée
    const { data: first } = await createEvent(weeklyCourse);
    await deleteOccurrence(first.id, "2026-12-01T09:00:00.000Z");
    const shortened = await updateEvent(first.id, { recurrence: { ...weeklyCourse.recurrence, until: "2026-12-07" } });
    assert.equal(shortened.data.deleted, true);
    assert.equal(count(), 0);

    // Série avec une fin dont on modifie chaque occurrence à part : il ne reste que les rdv séparés
    const { data: second } = await createEvent({ ...weeklyCourse, recurrence: { ...weeklyCourse.recurrence, until: "2026-12-08" } });
    await updateOccurrence(second.id, "2026-12-01T09:00:00.000Z", { title: "A" });
    await updateOccurrence(second.id, "2026-12-08T09:00:00.000Z", { title: "B" });
    assert.deepEqual(database.prepare("SELECT title FROM event ORDER BY start").all().map(row => row.title), ["A", "B"]);
});

test("enregistrer une occurrence sans rien changer la laisse dans sa série", async t => {
    const { createEvent, updateOccurrence, updateEvent, week, database } = await fixture(t);
    const { data: event } = await createEvent(weeklyCourse);

    const { response, data } = await updateOccurrence(event.id, "2026-12-08T09:00:00.000Z", {
        start: "2026-12-08T09:00:00Z", duration: 90, title: "Cours", description: null, reminderTime: null
    });
    assert.equal(response.status, 200);
    assert.equal(data.id, event.id);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM eventException").get().count, 0);

    await updateEvent(event.id, { title: "Maths" });
    assert.deepEqual(weekStarts(await week("2026-12-08")), ["Maths 2026-12-08T09:00:00.000Z"]);
});

test("un PATCH partiel de la répétition garde les autres champs", async t => {
    const { createEvent, updateEvent } = await fixture(t);
    const { data: event } = await createEvent({
        ...weeklyCourse, recurrence: { frequency: "semaine", interval: 2, timeZone: "America/New_York" }
    });
    const { data } = await updateEvent(event.id, { recurrence: { until: "2027-06-30" } });
    assert.deepEqual(data.recurrence, {
        frequency: "semaine", interval: 2, until: "2027-06-30", timeZone: "America/New_York"
    });
});

test("une répétition invalide ajoutée à la main en base n'empêche pas de lire l'agenda", async t => {
    const { createEvent, week, database } = await fixture(t);
    const { data: event } = await createEvent({ start: "2026-12-08T09:00:00Z", duration: 30, title: "RDV" });
    database.prepare(`
        INSERT INTO frequency2Event (frequency_id, event_id, repeat_interval, time_zone)
        SELECT id, ?, 1, 'UTC' FROM frequency WHERE label = 'seconde'
    `).run(event.id);

    const { response, data } = await week("2026-12-08");
    assert.equal(response.status, 200);
    assert.deepEqual(data.events.map(item => [item.title, item.recurrence]), [["RDV", null]]);
});

// --- Non-régression : seconde relecture --------------------------------------------------------

test("une série avec des milliers d'occurrences retirées n'est pas crue vide", () => {
    const start = Date.parse("2026-01-01T09:00:00.000Z");
    const exceptions = Array.from({ length: 2101 }, (_, index) => new Date(start + index * 86400000).toISOString());
    const event = { start: "2026-01-01T09:00:00.000Z", duration: 60, exceptions,
        recurrence: { frequency: "jour", interval: 1, until: "2032-12-31", timeZone: "UTC" } };
    assert.equal(hasRemainingOccurrences(event), true);
    assert.equal(hasRemainingOccurrences({ ...event, recurrence: { ...event.recurrence, until: "2031-10-02" } }), false);
});

test("COUNT mensuel est calculé directement, et reste rapide le 31", () => {
    const monthly = { frequency: "mois", interval: 1, timeZone: "UTC" };
    let begin = Date.now();
    assert.equal(lastOccurrenceDate("2026-12-01T09:00:00.000Z", monthly, 100000), null); // après l'an 9999
    assert.equal(lastOccurrenceDate("2026-12-01T09:00:00.000Z", monthly, 13), "2027-12-01");
    for (let index = 0; index < 1000; index++) lastOccurrenceDate("2026-12-31T09:00:00.000Z", monthly, 1000);
    assert.ok(Date.now() - begin < 3000, `trop lent : ${Date.now() - begin} ms`);
    assert.equal(lastOccurrenceDate("2026-12-31T09:00:00.000Z", monthly, 2), "2027-01-31");
    assert.equal(lastOccurrenceDate("2026-12-31T09:00:00.000Z", monthly, 1001), null);
});

test("parseIcs : minuscules, point-virgule final, décalage fixe, EXDATE sans fuseau, VEVENT non fermé", () => {
    const parsed = parseIcs([
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT", "DTSTART:20261110t100000z", "DURATION:PT1H", "RRULE:FREQ=WEEKLY;", "SUMMARY:A", "END:VEVENT",
        "BEGIN:VEVENT", "DTSTART;TZID=UTC+1:20261110T100000", "DURATION:PT1H", "RRULE:FREQ=DAILY", "SUMMARY:B", "END:VEVENT",
        "BEGIN:VEVENT", "DTSTART;TZID=America/New_York:20261120T100000", "DURATION:PT1H", "RRULE:FREQ=DAILY",
        "EXDATE:20261127T100000", "SUMMARY:C", "END:VEVENT",
        "BEGIN:VEVENT", "DTSTART:20261110T100000Z", "SUMMARY:Jamais fermé",
        "BEGIN:VEVENT", "DTSTART:20261111T100000Z", "DURATION:PT1H", "SUMMARY:D", "END:VEVENT",
        "END:VCALENDAR"
    ].join("\r\n"), "Europe/Paris");

    assert.equal(parsed.skipped, 1);
    assert.equal(parsed.simplified, 0);
    const [a, b, c, d] = parsed.events;
    assert.deepEqual([a.start, a.recurrence.frequency], ["2026-11-10T10:00:00.000Z", "semaine"]);
    assert.deepEqual([b.start, b.recurrence.timeZone], ["2026-11-10T09:00:00.000Z", "Etc/GMT-1"]);
    assert.deepEqual(parsed.meta[2].exceptions, ["2026-11-27T15:00:00.000Z"]);
    assert.equal(c.recurrence.timeZone, "America/New_York");
    assert.equal(d.title, "D");
});

test("réimporter un fichier avec une occurrence modifiée ne la compte pas comme simplifiée", async t => {
    const { rawFetch, calendar } = await fixture(t);
    const lines = [
        ["BEGIN:VEVENT", "UID:r@g", "DTSTART;TZID=Europe/Paris:20261201T100000", "DURATION:PT1H",
            "RRULE:FREQ=WEEKLY;COUNT=3", "SUMMARY:Cours", "END:VEVENT"],
        ["BEGIN:VEVENT", "UID:r@g", "RECURRENCE-ID;TZID=Europe/Paris:20261208T100000",
            "DTSTART;TZID=Europe/Paris:20261209T100000", "DURATION:PT1H", "SUMMARY:Cours", "END:VEVENT"]
    ];
    assert.deepEqual(await importText(rawFetch, calendar.id, lines), { imported: 2, duplicates: 0, skipped: 0, simplified: 0 });
    assert.deepEqual(await importText(rawFetch, calendar.id, lines), { imported: 0, duplicates: 2, skipped: 0, simplified: 0 });
});

test("occurrenceStart doit être une occurrence présente ; sans répétition, la date choisie est gardée", async t => {
    const { createEvent, updateEvent, deleteOccurrence } = await fixture(t);
    const { data: event } = await createEvent(weeklyCourse);
    await deleteOccurrence(event.id, "2026-12-08T09:00:00.000Z");

    // Occurrence déjà supprimée (onglet resté ouvert), ou hors de la grille : refusé, série intacte
    for (const occurrenceStart of ["2026-12-08T09:00:00.000Z", "2026-12-09T09:00:00.000Z"]) {
        const { response } = await updateEvent(event.id, { start: "2026-12-08T10:00:00Z", occurrenceStart });
        assert.equal(response.status, 404, occurrenceStart);
    }

    // « Toute la série » + « Ne se répète pas » depuis l'occurrence du 15 : le rdv unique reste le 15
    const { data } = await updateEvent(event.id, {
        start: "2026-12-15T13:00:00Z", occurrenceStart: "2026-12-15T09:00:00.000Z", recurrence: null
    });
    assert.deepEqual([data.start, data.recurrence], ["2026-12-15T13:00:00.000Z", null]);
});


// --- Recherche et rendez-vous répétés --------------------------------------------------------------

test("la recherche par période trouve une série à sa première occurrence présente dans la période", async t => {
    const { createEvent, deleteOccurrence, json, calendar } = await fixture(t);
    const { data: event } = await createEvent(weeklyCourse);
    await deleteOccurrence(event.id, "2027-01-05T09:00:00.000Z");
    const search = params => json(`/calendars/${calendar.id}/events/search?${new URLSearchParams(params)}`);

    // La série a commencé en décembre ; le 05/01 est supprimé, donc la 1re occurrence de janvier est le 12
    const january = await search({ from: "2027-01-01T00:00:00.000Z", to: "2027-02-01T00:00:00.000Z" });
    assert.deepEqual(january.data.events.map(item => [item.id, item.start, item.seriesStart]),
        [[event.id, "2027-01-12T09:00:00.000Z", "2026-12-01T09:00:00.000Z"]]);

    // Avant le début de la série : rien
    const before = await search({ from: "2026-11-01T00:00:00.000Z", to: "2026-12-01T00:00:00.000Z" });
    assert.deepEqual(before.data.events, []);

    // Texte et période ensemble
    const both = await search({ q: "cour", from: "2026-12-02T00:00:00.000Z" });
    assert.equal(both.data.events[0].start, "2026-12-08T09:00:00.000Z");
});

test("la recherche de texte seule montre la prochaine occurrence d'une série", async t => {
    const { createEvent, json, calendar } = await fixture(t);
    await createEvent({ ...weeklyCourse, start: "2020-01-07T09:00:00Z", title: "Yoga" });
    await createEvent({ ...weeklyCourse, start: "2020-01-07T09:00:00Z", title: "Yoga fini",
        recurrence: { ...weeklyCourse.recurrence, until: "2020-01-21" } });

    const { data } = await json(`/calendars/${calendar.id}/events/search?q=yoga`);
    const byTitle = Object.fromEntries(data.events.map(item => [item.title, item.start]));
    const next = Date.parse(byTitle.Yoga);
    assert.ok(next >= Date.now() && next < Date.now() + 8 * 86400000, byTitle.Yoga);
    // Série terminée : sa première occurrence
    assert.equal(byTitle["Yoga fini"], "2020-01-07T09:00:00.000Z");
});

test("la recherche donne le créateur d'une occurrence modifiée à part", async t => {
    const { createEvent, updateOccurrence, json, calendar } = await fixture(t);
    const { data: event } = await createEvent(weeklyCourse);
    await updateOccurrence(event.id, "2026-12-08T09:00:00.000Z", { title: "Rattrapage" });

    const { data } = await json(`/calendars/${calendar.id}/events/search?q=rattrapage`);
    assert.deepEqual(data.events.map(item => [item.title, item.creatorUsername, item.recurrence]),
        [["Rattrapage", "owner", null]]);
});
