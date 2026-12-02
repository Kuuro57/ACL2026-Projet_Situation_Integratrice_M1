/*
 * Tests de l'export et de l'import iCalendar (.ics) : d'abord la conversion seule, puis les routes HTTP
 * avec une base SQLite en mémoire.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import Database from "better-sqlite3";
import { createApp } from "../app.js";
import { parseIcs, toIcs } from "../ics/ics.js";

const secret = "test-only-secret-for-ics-regressions";
const schema = readFileSync(new URL("../database/schema.sql", import.meta.url), "utf8");
const password = createHash("sha256").update("mot-de-passe-test").digest("hex");

test("toIcs écrit un VCALENDAR valide, échappe le texte et coupe les lignes longues", () => {
    const content = toIcs({ id: 3, name: "Cours, TD; exams" }, [{
        id: 7,
        start: "2026-11-26T09:30:00.000Z",
        duration: 90,
        title: "Réunion; équipe, projet",
        description: "Ligne 1\nLigne 2 avec \\ antislash",
        location: "VG 320, bâtiment; A",
        reminderTime: 15
    }, {
        id: 8,
        start: "2026-11-27T08:00:00.000Z",
        duration: 30,
        title: "é".repeat(60),
        description: null,
        location: null,
        reminderTime: null
    }], new Date("2026-11-20T00:00:00.000Z"));

    const lines = content.split("\r\n");
    assert.equal(lines[0], "BEGIN:VCALENDAR");
    assert.ok(content.endsWith("END:VCALENDAR\r\n"));
    assert.ok(lines.includes("X-WR-CALNAME:Cours\\, TD\\; exams"));
    assert.ok(lines.includes("DTSTART:20261126T093000Z"));
    assert.ok(lines.includes("DTEND:20261126T110000Z"));
    assert.ok(lines.includes("SUMMARY:Réunion\\; équipe\\, projet"));
    assert.ok(lines.includes("DESCRIPTION:Ligne 1\\nLigne 2 avec \\\\ antislash"));
    assert.ok(lines.includes("LOCATION:VG 320\\, bâtiment\\; A"));
    assert.ok(lines.includes("TRIGGER:-PT15M"));
    // Une seule alarme : le second rendez-vous n'a pas de rappel
    assert.equal(lines.filter(line => line === "BEGIN:VALARM").length, 1);
    for (const line of lines) {
        assert.ok(Buffer.byteLength(line) <= 75, `ligne trop longue : ${line}`);
    }
});

test("un titre ou un nom contenant des retours à la ligne ne peut pas ajouter de lignes au fichier", () => {
    const title = "Piège\rATTACH:https://exemple.invalid/a\nURL:https://exemple.invalid/b\r\nX-FIN:1";
    const content = toIcs({ id: 1, name: "Agenda\rX-NOM:1" }, [{
        id: 1, start: "2026-11-26T09:00:00.000Z", duration: 30, title, description: title, reminderTime: 5
    }]);

    // Le seul \r du fichier est celui des fins de ligne CRLF
    assert.ok(!/\r(?!\n)/.test(content));
    const lines = content.split("\r\n");
    assert.ok(!lines.some(line => /^(ATTACH|URL|X-FIN|X-NOM)[:;]/.test(line)));
    assert.equal(parseIcs(content).events[0].title, title.replace(/\r\n|\r/g, "\n"));
});

test("parseIcs relit ce que toIcs écrit", () => {
    const events = [{
        id: 1,
        start: "2026-11-26T09:30:00.000Z",
        duration: 90,
        title: "Réunion; équipe, projet " + "x".repeat(80),
        description: "Ligne 1\nLigne 2",
        location: "VG 320",
        reminderTime: 15
    }];
    const parsed = parseIcs(toIcs({ id: 1, name: "Agenda" }, events));

    assert.deepEqual(parsed, {
        events: [{
            start: "2026-11-26T09:30:00.000Z",
            duration: 90,
            title: events[0].title,
            description: "Ligne 1\nLigne 2",
            location: "VG 320",
            reminderTime: 15,
            recurrence: null
        }],
        meta: [{ uid: "event-1-calendar-1@acl2026-agenda", recurrenceId: null, exceptions: [] }],
        skipped: 0,
        simplified: 0
    });
});

test("parseIcs gère TZID, heures flottantes, journées entières, DURATION et fuseaux Windows", () => {
    const text = [
        "BEGIN:VCALENDAR",
        "BEGIN:VTIMEZONE",
        "TZID:Europe/Paris",
        "BEGIN:STANDARD",
        "DTSTART:19701025T030000",
        "END:STANDARD",
        "END:VTIMEZONE",
        "BEGIN:VEVENT",
        "DTSTART;TZID=Europe/Paris:20260710T100000",
        "DTEND;TZID=Europe/Paris:20260710T113000",
        "SUMMARY:Été à Paris",
        "LOCATION:VG 320",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "DTSTART:20261201T080000",
        "DURATION:PT45M",
        "SUMMARY:Heure flottante",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "DTSTART;VALUE=DATE:20261225",
        "DTEND;VALUE=DATE:20261227",
        "SUMMARY:Noël",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "DTSTART;TZID=\"Romance Standard Time\":20261201T090000",
        "DTEND;TZID=\"Romance Standard Time\":20261201T100000",
        "SUMMARY:Outlook",
        "END:VEVENT",
        "END:VCALENDAR"
    ].join("\r\n");

    const { events, skipped } = parseIcs(text, "Europe/Paris");
    assert.equal(skipped, 0);
    assert.deepEqual(events.map(({ start, duration, title, location }) => ({ start, duration, title, location })), [
        { start: "2026-07-10T08:00:00.000Z", duration: 90, title: "Été à Paris", location: "VG 320" },
        { start: "2026-12-01T07:00:00.000Z", duration: 45, title: "Heure flottante", location: null },
        { start: "2026-12-24T23:00:00.000Z", duration: 2880, title: "Noël", location: null },
        { start: "2026-12-01T08:00:00.000Z", duration: 60, title: "Outlook", location: null }
    ]);
});

test("parseIcs ignore les VEVENT inutilisables et refuse un fichier qui n'est pas un iCalendar", () => {
    const text = [
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT",
        "SUMMARY:Sans date",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "DTSTART:20261201T100000Z",
        "DTEND:20261201T090000Z",
        "SUMMARY:Fin avant le début",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "DTSTART:20261201T100000Z",
        "END:VEVENT",
        "END:VCALENDAR"
    ].join("\n");

    const { events, skipped } = parseIcs(text);
    assert.equal(skipped, 2);
    // Sans titre ni fin : titre par défaut et durée d'une heure
    assert.deepEqual(events, [{
        start: "2026-12-01T10:00:00.000Z", duration: 60, title: "Sans titre", description: null, location: null,
        reminderTime: null,
        recurrence: null
    }]);
    assert.equal(parseIcs("bonjour"), null);
});

// Prépare une base et un serveur pour un test de route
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

    async function json(path, { method = "GET", body, cookie } = {}) {
        const headers = { Accept: "application/json" };
        if (body !== undefined) headers["Content-Type"] = "application/json";
        if (cookie) headers.Cookie = cookie;
        const response = await fetch(`${baseUrl}${path}`, {
            method, headers, body: body === undefined ? undefined : JSON.stringify(body)
        });
        return { response, data: await response.json() };
    }

    async function signUp(username) {
        const created = await json("/users/add", { method: "POST", body: { username, password } });
        const login = await json("/users/login", { method: "POST", body: { username, password } });
        return { id: created.data.id, cookie: login.response.headers.get("set-cookie").split(";")[0] };
    }

    async function importIcs(calendarId, text, cookie) {
        const response = await fetch(`${baseUrl}/calendars/${calendarId}/ics?timeZone=Europe/Paris`, {
            method: "POST",
            headers: { "Content-Type": "text/calendar", Accept: "application/json", Cookie: cookie },
            body: text
        });
        return { response, data: await response.json() };
    }

    function addMember(calendarId, userId, permission) {
        database.prepare(`
            INSERT INTO calendarUser (calendar_id, user_id, permission_id)
            SELECT ?, ?, id FROM permissionType WHERE label = ?
        `).run(calendarId, userId, permission);
    }

    return { baseUrl, json, signUp, importIcs, addMember };
}

test("un agenda exporté puis réimporté dans un autre agenda garde ses rendez-vous, sans doublon", async (t) => {
    const { baseUrl, json, signUp, importIcs } = await fixture(t);
    const owner = await signUp("owner");
    const source = (await json("/calendars", { method: "POST", body: { name: "Source" }, cookie: owner.cookie })).data;
    const target = (await json("/calendars", { method: "POST", body: { name: "Cible" }, cookie: owner.cookie })).data;

    await json(`/calendars/${source.id}/events`, {
        method: "POST",
        cookie: owner.cookie,
        body: {
            start: "2026-11-26T09:30:00Z", duration: 90, title: "Réunion", description: "Salle B",
            location: "VG 320", reminderTime: 15
        }
    });
    await json(`/calendars/${source.id}/events`, {
        method: "POST",
        cookie: owner.cookie,
        body: { start: "2026-11-27T14:00:00Z", duration: 60, title: "TD" }
    });

    const exported = await fetch(`${baseUrl}/calendars/${source.id}/ics`, { headers: { Cookie: owner.cookie } });
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get("content-type"), /^text\/calendar/);
    assert.match(exported.headers.get("content-disposition"), /attachment; filename="Source\.ics"/);
    const text = await exported.text();
    assert.match(text, /LOCATION:VG 320/);

    const first = await importIcs(target.id, text, owner.cookie);
    assert.equal(first.response.status, 200);
    assert.deepEqual(first.data, { imported: 2, duplicates: 0, skipped: 0, simplified: 0 });

    const again = await importIcs(target.id, text, owner.cookie);
    assert.deepEqual(again.data, { imported: 0, duplicates: 2, skipped: 0, simplified: 0 });

    const history = await json(`/calendars/${target.id}/history`, { cookie: owner.cookie });
    const imports = history.data.filter(activity => activity.action === "ics_imported");
    assert.equal(imports.length, 2);
    assert.deepEqual(imports.map(activity => activity.details.imported), [0, 2]);
    assert.equal(imports[1].details.events.length, 2);
    assert.deepEqual(imports[1].details.events.map(event => event.title), ["Réunion", "TD"]);

    const search = await json(`/calendars/${target.id}/events/search?q=Réunion`, { cookie: owner.cookie });
    assert.equal(search.response.status, 200);
    assert.equal(search.data.events[0].creatorUsername, "owner");

    const week = await json(`/calendars/${target.id}/week?date=2026-11-26&timeZone=Europe/Paris`, { cookie: owner.cookie });
    assert.deepEqual(
        week.data.events.map(({ start, duration, title, description, location, reminderTime }) =>
            ({ start, duration, title, description, location, reminderTime })),
        [
            {
                start: "2026-11-26T09:30:00.000Z", duration: 90, title: "Réunion", description: "Salle B",
                location: "VG 320", reminderTime: 15
            },
            {
                start: "2026-11-27T14:00:00.000Z", duration: 60, title: "TD", description: null,
                location: null, reminderTime: null
            }
        ]
    );
});

test("un visiteur peut exporter mais pas importer, un non-membre ne peut rien faire", async (t) => {
    const { baseUrl, json, signUp, importIcs, addMember } = await fixture(t);
    const owner = await signUp("owner");
    const visitor = await signUp("visitor");
    const stranger = await signUp("stranger");
    const calendar = (await json("/calendars", { method: "POST", body: { name: "Agenda" }, cookie: owner.cookie })).data;
    addMember(calendar.id, visitor.id, "visiteur");
    const text = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:20261201T100000Z\r\nSUMMARY:A\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

    const visitorExport = await fetch(`${baseUrl}/calendars/${calendar.id}/ics`, { headers: { Cookie: visitor.cookie } });
    assert.equal(visitorExport.status, 200);
    assert.equal((await importIcs(calendar.id, text, visitor.cookie)).response.status, 403);

    const strangerExport = await fetch(`${baseUrl}/calendars/${calendar.id}/ics`, { headers: { Cookie: stranger.cookie } });
    assert.equal(strangerExport.status, 403);
    assert.equal((await importIcs(calendar.id, text, stranger.cookie)).response.status, 403);

    const anonymous = await fetch(`${baseUrl}/calendars/${calendar.id}/ics`);
    assert.equal(anonymous.status, 401);
});

test("l'import refuse un fichier vide ou qui n'est pas un iCalendar", async (t) => {
    const { json, signUp, importIcs } = await fixture(t);
    const owner = await signUp("owner");
    const calendar = (await json("/calendars", { method: "POST", body: { name: "Agenda" }, cookie: owner.cookie })).data;

    const empty = await importIcs(calendar.id, "", owner.cookie);
    assert.equal(empty.response.status, 400);
    const notIcs = await importIcs(calendar.id, "ceci n'est pas un agenda", owner.cookie);
    assert.equal(notIcs.response.status, 400);
    assert.match(notIcs.data.error, /iCalendar/);
});
