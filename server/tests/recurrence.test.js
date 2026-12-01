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
import { expandOccurrences } from "../recurrence/recurrence.js";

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

    return { database, json, calendar, createEvent, updateEvent, week, rawFetch };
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

    // Un rdv de 25 h chaque jour chevaucherait le suivant
    const tooLong = await createEvent({ ...base, duration: 25 * 60, recurrence: { frequency: "jour" } });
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

test("l'import reprend les RRULE simples et simplifie les autres", async t => {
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
        // Série avec une date retirée : la répétition est gardée sans l'exception
        ...vevent("Avec exception", "20261208T110000", "FREQ=WEEKLY", ["EXDATE;TZID=Europe/Paris:20261215T110000"]),
        "END:VCALENDAR"
    ].join("\r\n");

    const response = await rawFetch(`/calendars/${calendar.id}/ics`, {
        method: "POST", headers: { "Content-Type": "text/calendar", Accept: "application/json" }, body: text
    });
    assert.deepEqual(await response.json(), { imported: 4, duplicates: 0, skipped: 0, simplified: 2 });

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
    assert.equal(byTitle["Avec exception"].length, 4);
});
