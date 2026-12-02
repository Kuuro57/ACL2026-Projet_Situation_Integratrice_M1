import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import Database from "better-sqlite3";
import { createApp } from "../app.js";
import { migrateDatabase } from "../database/migration.js";

const secret = "test-only-secret-for-activity-regressions";
const schema = readFileSync(new URL("../database/schema.sql", import.meta.url), "utf8");
const password = createHash("sha256").update("mot-de-passe-test").digest("hex");

async function fixture(t) {
    const database = new Database(":memory:");
    database.pragma("foreign_keys = ON");
    database.exec(schema);
    const server = createApp({ database, secret }).listen(0, "127.0.0.1");
    await once(server, "listening");
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    t.after(async () => {
        server.closeAllConnections();
        await new Promise((resolve, reject) => {
            server.close(error => error ? reject(error) : resolve());
        });
        if (database.open) database.close();
    });

    async function request(path, { method = "GET", body, cookie } = {}) {
        const headers = {};
        if (body !== undefined) headers["Content-Type"] = "application/json";
        if (cookie) headers.Cookie = cookie;
        const response = await fetch(`${baseUrl}${path}`, {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        const data = response.status === 204 ? null : await response.json();
        return { response, data };
    }

    async function signUp(username) {
        const created = await request("/users/add", { method: "POST", body: { username, password } });
        assert.equal(created.response.status, 201);
        const login = await request("/users/login", { method: "POST", body: { username, password } });
        assert.equal(login.response.status, 200);
        return {
            id: created.data.id,
            cookie: login.response.headers.get("set-cookie").split(";")[0]
        };
    }

    async function createCalendar(user, name = "Agenda") {
        const result = await request("/calendars", {
            method: "POST", body: { name }, cookie: user.cookie
        });
        assert.equal(result.response.status, 201);
        return result.data;
    }

    return { database, baseUrl, request, signUp, createCalendar };
}

test("the owner sees structured calendar, member and event activity; other members cannot", async t => {
    const { baseUrl, request, signUp, createCalendar } = await fixture(t);
    const owner = await signUp("owner");
    const editor = await signUp("editor");
    const calendar = await createCalendar(owner);
    const page = await fetch(`${baseUrl}/calendarview/${calendar.id}/history`, {
        headers: { Cookie: owner.cookie }
    });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Historique de l'agenda/);

    await request(`/calendars/${calendar.id}`, {
        method: "PATCH", body: { name: "Agenda renommé" }, cookie: owner.cookie
    });
    const added = await request(
        `/calendars/${calendar.id}/addUser/editor/editeur`,
        { method: "POST", cookie: owner.cookie }
    );
    assert.equal(added.response.status, 200);

    const denied = await request(`/calendars/${calendar.id}/history`, { cookie: editor.cookie });
    assert.equal(denied.response.status, 403);
    const anonymous = await request(`/calendars/${calendar.id}/history`);
    assert.equal(anonymous.response.status, 401);

    await request(`/calendars/${calendar.id}/members/editor`, {
        method: "PATCH", body: { permission: "visiteur" }, cookie: owner.cookie
    });
    await request(`/calendars/${calendar.id}/members/editor`, { method: "DELETE", cookie: owner.cookie });

    const event = await request(`/calendars/${calendar.id}/events`, {
        method: "POST",
        body: {
            start: "2026-12-01T10:00:00.000Z",
            duration: 30,
            title: "Premier titre",
            description: null,
            reminderTime: null
        },
        cookie: owner.cookie
    });
    assert.equal(event.response.status, 201);

    const updated = await request(`/calendars/${calendar.id}/events/${event.data.id}`, {
        method: "PATCH",
        body: { title: "Titre corrigé", description: "Détail" },
        cookie: owner.cookie
    });
    assert.equal(updated.response.status, 200);
    await request(`/calendars/${calendar.id}/events/${event.data.id}`, {
        method: "DELETE", cookie: owner.cookie
    });

    const history = await request(`/calendars/${calendar.id}/history`, { cookie: owner.cookie });
    assert.equal(history.response.status, 200);
    assert.deepEqual(history.data.map(item => item.action), [
        "event_deleted",
        "event_updated",
        "event_created",
        "member_removed",
        "member_permission_changed",
        "member_added",
        "calendar_renamed",
        "calendar_created"
    ]);

    const update = history.data.find(item => item.action === "event_updated");
    assert.equal(update.username, "owner");
    assert.equal(update.eventId, event.data.id);
    assert.deepEqual(update.details.changes.title, {
        before: "Premier titre",
        after: "Titre corrigé"
    });
    assert.deepEqual(update.details.changes.description, { before: null, after: "Détail" });
    assert.equal(history.data.find(item => item.action === "member_added").details.username, "editor");
});

test("deleting a calendar removes its complete history", async t => {
    const { database, request, signUp, createCalendar } = await fixture(t);
    const owner = await signUp("owner");
    const calendar = await createCalendar(owner);

    assert.ok(database.prepare("SELECT COUNT(*) AS count FROM logs").get().count > 0);
    const deleted = await request(`/calendars/${calendar.id}`, {
        method: "DELETE", cookie: owner.cookie
    });
    assert.equal(deleted.response.status, 204);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM logs").get().count, 0);
    assert.equal(
        database.prepare("SELECT COUNT(*) AS count FROM history2Calendar").get().count,
        0
    );
});

test("a shared event update is recorded in every linked calendar history", async t => {
    const { database, request, signUp, createCalendar } = await fixture(t);
    const owner = await signUp("owner");
    const first = await createCalendar(owner, "Premier agenda");
    const second = await createCalendar(owner, "Second agenda");
    const created = await request(`/calendars/${first.id}/events`, {
        method: "POST",
        body: {
            start: "2026-12-01T10:00:00.000Z",
            duration: 30,
            title: "Rendez-vous partagé"
        },
        cookie: owner.cookie
    });
    database.prepare("INSERT INTO calendar2Event (calendar_id, event_id) VALUES (?, ?)")
        .run(second.id, created.data.id);

    const updated = await request(`/calendars/${first.id}/events/${created.data.id}`, {
        method: "PATCH",
        body: { title: "Rendez-vous modifié" },
        cookie: owner.cookie
    });
    assert.equal(updated.response.status, 200);

    for (const calendar of [first, second]) {
        const history = await request(`/calendars/${calendar.id}/history`, { cookie: owner.cookie });
        const activity = history.data.find(item => item.action === "event_updated");
        assert.ok(activity);
        assert.equal(activity.eventId, created.data.id);
        assert.equal(activity.details.changes.title.after, "Rendez-vous modifié");
    }
});

test("the migration adds structured activity columns without losing old log rows", () => {
    const database = new Database(":memory:");
    database.pragma("foreign_keys = ON");
    database.exec(`
        CREATE TABLE user (id TEXT PRIMARY KEY, username TEXT NOT NULL);
        CREATE TABLE calendar (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
        CREATE TABLE event (id INTEGER PRIMARY KEY, title TEXT NOT NULL);
        CREATE TABLE logs (
            id INTEGER PRIMARY KEY,
            user_id TEXT NOT NULL,
            description TEXT NOT NULL,
            date TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
            FOREIGN KEY (user_id) REFERENCES user(id) ON DELETE RESTRICT
        );
        CREATE TABLE history2Calendar (
            logs_id INTEGER NOT NULL,
            calendar_id INTEGER NOT NULL,
            PRIMARY KEY (logs_id, calendar_id),
            FOREIGN KEY (logs_id) REFERENCES logs(id) ON DELETE CASCADE,
            FOREIGN KEY (calendar_id) REFERENCES calendar(id) ON DELETE CASCADE
        );
        INSERT INTO user VALUES ('user-1', 'owner');
        INSERT INTO calendar VALUES (1, 'Agenda');
        INSERT INTO logs (user_id, description) VALUES ('user-1', 'Ancienne action');
        INSERT INTO history2Calendar VALUES (1, 1);
    `);

    migrateDatabase(database);
    migrateDatabase(database);

    const columns = database.prepare("PRAGMA table_info(logs)").all().map(column => column.name);
    assert.ok(columns.includes("action"));
    assert.ok(columns.includes("event_id"));
    assert.ok(columns.includes("details"));
    assert.ok(columns.includes("actor_username"));
    assert.ok(database.prepare("PRAGMA table_info(event)").all().some(column => column.name === "location"));
    assert.deepEqual(
        database.prepare("SELECT description, action, details, actor_username FROM logs WHERE id = 1").get(),
        {
            description: "Ancienne action",
            action: "legacy",
            details: "{}",
            actor_username: "owner"
        }
    );
    assert.deepEqual(database.pragma("foreign_key_check"), []);
    database.prepare("DELETE FROM user WHERE id = 'user-1'").run();
    assert.equal(database.prepare("SELECT user_id, actor_username FROM logs WHERE id = 1").get().user_id, null);
    database.close();
});
