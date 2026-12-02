/*
 * On teste les routes des calendriers avec de vraies requêtes HTTP et une base SQLite en mémoire.
 * Chaque test repart avec une base vide, sans toucher au fichier app.db du projet.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import Database from "better-sqlite3";
import { createApp } from "../app.js";

const secret = "test-only-secret-for-calendar-regressions";
const schema = readFileSync(new URL("../database/schema.sql", import.meta.url), "utf8");
const password = createHash("sha256").update("mot-de-passe-test").digest("hex");

// Prépare une base et un serveur pour un test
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

    // Envoie le corps en JSON quand il y en a un, avec le cookie de l'utilisateur s'il est donné
    async function request(path, { method = "GET", body, cookie } = {}) {
        const headers = {};
        if (body !== undefined) headers["Content-Type"] = "application/json";
        if (cookie) headers.Cookie = cookie;
        const response = await fetch(`${baseUrl}${path}`, {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        assert.match(response.headers.get("content-type"), /^application\/json/);
        return { response, data: await response.json() };
    }

    // Crée un compte, se connecte et renvoie son id avec le cookie à réutiliser
    async function signUp(username) {
        const created = await request("/users/add", { method: "POST", body: { username, password } });
        assert.equal(created.response.status, 201);
        const login = await request("/users/login", { method: "POST", body: { username, password } });
        assert.equal(login.response.status, 200);
        return { id: created.data.id, cookie: login.response.headers.get("set-cookie").split(";")[0] };
    }

    // Crée un calendrier dont l'utilisateur devient propriétaire
    async function createCalendar(user, name = "Agenda initial") {
        const { response, data } = await request("/calendars", {
            method: "POST", body: { name }, cookie: user.cookie
        });
        assert.equal(response.status, 201);
        return data;
    }

    // Le partage n'existe pas encore : on ajoute directement le membre en base
    function addMember(calendarId, userId, permission) {
        database.prepare(`
            INSERT INTO calendarUser (calendar_id, user_id, permission_id)
            SELECT ?, ?, id FROM permissionType WHERE label = ?
        `).run(calendarId, userId, permission);
    }

    function storedName(calendarId) {
        return database.prepare("SELECT name FROM calendar WHERE id = ?").get(calendarId)?.name;
    }

    // Un DELETE réussi renvoie 204 sans corps : on ne lit le JSON qu'en cas d'erreur
    async function deleteCalendar(calendarId, cookie) {
        const headers = cookie ? { Cookie: cookie } : {};
        const response = await fetch(`${baseUrl}/calendars/${calendarId}`, { method: "DELETE", headers });
        const data = response.status === 204 ? null : await response.json();
        return { response, data };
    }

    // Comme deleteCalendar : un retrait réussi renvoie 204 sans corps
    async function removeMember(calendarId, username, cookie) {
        const headers = cookie ? { Cookie: cookie } : {};
        const response = await fetch(`${baseUrl}/calendars/${calendarId}/members/${encodeURIComponent(username)}`, {
            method: "DELETE", headers
        });
        const data = response.status === 204 ? null : await response.json();
        return { response, data };
    }

    return { database, request, signUp, createCalendar, addMember, storedName, deleteCalendar, removeMember };
}

// Le propriétaire renomme son calendrier : le nom est nettoyé et enregistré en base
test("the owner can rename a calendar, with surrounding spaces removed", async t => {
    const { request, signUp, createCalendar, storedName } = await fixture(t);
    const owner = await signUp("owner");
    const calendar = await createCalendar(owner);

    const { response, data } = await request(`/calendars/${calendar.id}`, {
        method: "PATCH", body: { name: "  Agenda perso  " }, cookie: owner.cookie
    });

    assert.equal(response.status, 200);
    assert.deepEqual(data, { id: calendar.id, name: "Agenda perso", permission: "proprietaire" });
    assert.equal(storedName(calendar.id), "Agenda perso");

    const list = await request("/calendars", { cookie: owner.cookie });
    assert.deepEqual(list.data, [data]);
});

// La liste donne le droit de l'utilisateur sur chaque calendrier : le menu s'en sert pour séparer ses agendas des agendas partagés
test("the calendar list gives the user's permission on owned and shared calendars", async t => {
    const { request, signUp, createCalendar, addMember } = await fixture(t);
    const alice = await signUp("alice");
    const bob = await signUp("bob");
    const own = await createCalendar(alice, "Perso");
    const edited = await createCalendar(bob, "Equipe");
    const visited = await createCalendar(bob, "Famille");
    await createCalendar(bob, "Prive");
    addMember(edited.id, alice.id, "editeur");
    addMember(visited.id, alice.id, "visiteur");

    const { response, data } = await request("/calendars", { cookie: alice.cookie });

    assert.equal(response.status, 200);
    assert.deepEqual(data, [
        { id: edited.id, name: "Equipe", permission: "editeur" },
        { id: visited.id, name: "Famille", permission: "visiteur" },
        { id: own.id, name: "Perso", permission: "proprietaire" }
    ]);
});

// Un éditeur, un visiteur ou un non-membre ne peuvent pas renommer : le nom ne change pas
test("editors, visitors and non-members cannot rename a calendar", async t => {
    const { request, signUp, createCalendar, addMember, storedName } = await fixture(t);
    const owner = await signUp("owner");
    const editor = await signUp("editor");
    const visitor = await signUp("visitor");
    const stranger = await signUp("stranger");
    const calendar = await createCalendar(owner);
    addMember(calendar.id, editor.id, "editeur");
    addMember(calendar.id, visitor.id, "visiteur");

    for (const user of [editor, visitor, stranger]) {
        const { response, data } = await request(`/calendars/${calendar.id}`, {
            method: "PATCH", body: { name: "Piraté" }, cookie: user.cookie
        });
        assert.equal(response.status, 403);
        assert.deepEqual(data, { error: "Seul le propriétaire peut renommer ce calendrier." });
    }
    assert.equal(storedName(calendar.id), "Agenda initial");
});

// Un calendrier inexistant donne 404, un identifiant mal formé donne 400
test("renaming an unknown calendar returns 404 and a malformed id returns 400", async t => {
    const { request, signUp } = await fixture(t);
    const owner = await signUp("owner");

    const missing = await request("/calendars/999", {
        method: "PATCH", body: { name: "Nouveau nom" }, cookie: owner.cookie
    });
    assert.equal(missing.response.status, 404);
    assert.deepEqual(missing.data, { error: "Calendrier introuvable." });

    for (const id of ["12abc", "0", "-1"]) {
        const { response } = await request(`/calendars/${id}`, {
            method: "PATCH", body: { name: "Nouveau nom" }, cookie: owner.cookie
        });
        assert.equal(response.status, 400, `Unexpected status for id ${id}`);
    }
});

// Les noms vides, du mauvais type ou accompagnés d'autres champs sont refusés sans modifier la base
test("invalid rename data returns 400 without changing the name", async t => {
    const { request, signUp, createCalendar, storedName } = await fixture(t);
    const owner = await signUp("owner");
    const calendar = await createCalendar(owner);
    const invalidBodies = [
        {},
        { name: "" },
        { name: "   " },
        { name: 42 },
        { name: null },
        { name: ["Agenda"] },
        { name: "Agenda", other: 1 },
        ["Agenda"]
    ];

    for (const body of invalidBodies) {
        const { response, data } = await request(`/calendars/${calendar.id}`, {
            method: "PATCH", body, cookie: owner.cookie
        });
        assert.equal(response.status, 400, `Unexpected status for ${JSON.stringify(body)}`);
        assert.deepEqual(Object.keys(data), ["error"]);
    }
    assert.equal(storedName(calendar.id), "Agenda initial");
});

// Sans cookie de connexion, la route refuse l'accès
test("renaming without being logged in returns 401", async t => {
    const { request, signUp, createCalendar, storedName } = await fixture(t);
    const owner = await signUp("owner");
    const calendar = await createCalendar(owner);

    const { response } = await request(`/calendars/${calendar.id}`, {
        method: "PATCH", body: { name: "Nouveau nom" }
    });
    assert.equal(response.status, 401);
    assert.equal(storedName(calendar.id), "Agenda initial");
});

// Un ancien token peut survivre à la suppression du compte : il ne doit plus permettre de renommer
test("renaming with the token of a deleted account returns 401", async t => {
    const { database, request, signUp, createCalendar, storedName } = await fixture(t);
    const owner = await signUp("owner");
    const calendar = await createCalendar(owner);
    database.prepare("DELETE FROM user WHERE id = ?").run(owner.id);

    const { response } = await request(`/calendars/${calendar.id}`, {
        method: "PATCH", body: { name: "Nouveau nom" }, cookie: owner.cookie
    });
    assert.equal(response.status, 401);
    assert.equal(storedName(calendar.id), "Agenda initial");
});

// La validation partagée avec le renommage ne doit pas changer le comportement de la création
test("calendar creation still validates and trims the name", async t => {
    const { database, request, signUp } = await fixture(t);
    const owner = await signUp("owner");

    for (const body of [{}, { name: "" }, { name: "   " }, { name: 42 }, { name: "Agenda", other: 1 }]) {
        const { response } = await request("/calendars", { method: "POST", body, cookie: owner.cookie });
        assert.equal(response.status, 400, `Unexpected status for ${JSON.stringify(body)}`);
    }
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM calendar").get().count, 0);

    const { response, data } = await request("/calendars", {
        method: "POST", body: { name: "  Travail  " }, cookie: owner.cookie
    });
    assert.equal(response.status, 201);
    assert.equal(data.name, "Travail");
    assert.equal(data.permission, "proprietaire");
});

// Nombre de membres d'un calendrier, pour vérifier qu'un partage refusé n'écrit rien
function memberCount(database, calendarId) {
    return database.prepare("SELECT COUNT(*) AS count FROM calendarUser WHERE calendar_id = ?").get(calendarId).count;
}

test("the owner can share a calendar and the new member sees it", async t => {
    const { request, signUp, createCalendar } = await fixture(t);
    const owner = await signUp("owner");
    const friend = await signUp("friend");
    const calendar = await createCalendar(owner);

    const { response, data } = await request(`/calendars/${calendar.id}/addUser/friend/editeur`, {
        method: "POST", cookie: owner.cookie
    });
    assert.equal(response.status, 200);
    assert.deepEqual(data, { id: calendar.id, name: "Agenda initial", permission: "editeur" });

    const list = await request("/calendars", { cookie: friend.cookie });
    assert.deepEqual(list.data.map(c => c.id), [calendar.id]);
});

test("sharing with an unknown or already added user returns a clear error", async t => {
    const { database, request, signUp, createCalendar } = await fixture(t);
    const owner = await signUp("owner");
    await signUp("friend");
    const calendar = await createCalendar(owner);

    const unknown = await request(`/calendars/${calendar.id}/addUser/ghost/editeur`, {
        method: "POST", cookie: owner.cookie
    });
    assert.equal(unknown.response.status, 404);
    assert.equal(unknown.data.error, "Utilisateur introuvable.");

    await request(`/calendars/${calendar.id}/addUser/friend/visiteur`, { method: "POST", cookie: owner.cookie });
    for (const name of ["friend", "owner"]) {
        const again = await request(`/calendars/${calendar.id}/addUser/${name}/editeur`, {
            method: "POST", cookie: owner.cookie
        });
        assert.equal(again.response.status, 409, `Unexpected status for ${name}`);
    }
    assert.equal(memberCount(database, calendar.id), 2);
});

test("only the owner can share a calendar", async t => {
    const { database, request, signUp, createCalendar, addMember } = await fixture(t);
    const owner = await signUp("owner");
    const editor = await signUp("editor");
    const outsider = await signUp("outsider");
    await signUp("target");
    const calendar = await createCalendar(owner);
    addMember(calendar.id, editor.id, "editeur");

    for (const user of [editor, outsider]) {
        const { response } = await request(`/calendars/${calendar.id}/addUser/target/editeur`, {
            method: "POST", cookie: user.cookie
        });
        assert.equal(response.status, 403);
    }
    assert.equal(memberCount(database, calendar.id), 2);
});

test("sharing rejects invalid permissions, unknown calendars and malformed ids", async t => {
    const { database, request, signUp, createCalendar } = await fixture(t);
    const owner = await signUp("owner");
    await signUp("friend");
    const calendar = await createCalendar(owner);

    for (const permission of ["proprietaire", "nimporte"]) {
        const { response } = await request(`/calendars/${calendar.id}/addUser/friend/${permission}`, {
            method: "POST", cookie: owner.cookie
        });
        assert.equal(response.status, 400, `Unexpected status for ${permission}`);
    }
    assert.equal(memberCount(database, calendar.id), 1);

    const unknown = await request("/calendars/999/addUser/friend/editeur", { method: "POST", cookie: owner.cookie });
    assert.equal(unknown.response.status, 404);
    const malformed = await request("/calendars/abc/addUser/friend/editeur", { method: "POST", cookie: owner.cookie });
    assert.equal(malformed.response.status, 400);
});

test("a username with special characters can be shared when encoded", async t => {
    const { request, signUp, createCalendar } = await fixture(t);
    const owner = await signUp("owner");
    const calendar = await createCalendar(owner);

    const { response } = await request(`/calendars/${calendar.id}/addUser/${encodeURIComponent("a/b?c")}/editeur`, {
        method: "POST", cookie: owner.cookie
    });
    assert.equal(response.status, 404);
});

// Suppression : l'agenda, ses membres et ses rendez-vous propres disparaissent
test("the owner can delete a calendar with its members and events", async t => {
    const { database, request, signUp, createCalendar, addMember, deleteCalendar } = await fixture(t);
    const owner = await signUp("owner");
    const friend = await signUp("friend");
    const calendar = await createCalendar(owner, "A supprimer");
    const kept = await createCalendar(owner, "Garde");
    addMember(calendar.id, friend.id, "editeur");
    await request(`/calendars/${calendar.id}/events`, {
        method: "POST", cookie: owner.cookie, body: { start: "2026-11-30T09:00:00Z", duration: 30, title: "RDV" }
    });
    await request(`/calendars/${kept.id}/events`, {
        method: "POST", cookie: owner.cookie, body: { start: "2026-11-30T10:00:00Z", duration: 30, title: "Autre" }
    });

    const { response } = await deleteCalendar(calendar.id, owner.cookie);
    assert.equal(response.status, 204);

    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM calendar WHERE id = ?").get(calendar.id).count, 0);
    assert.equal(memberCount(database, calendar.id), 0);
    assert.deepEqual(database.prepare("SELECT title FROM event").all(), [{ title: "Autre" }]);

    const ownerList = await request("/calendars", { cookie: owner.cookie });
    assert.deepEqual(ownerList.data.map(item => item.name), ["Garde"]);
    const friendList = await request("/calendars", { cookie: friend.cookie });
    assert.deepEqual(friendList.data, []);
    const again = await deleteCalendar(calendar.id, owner.cookie);
    assert.equal(again.response.status, 404);
});

// Un rendez-vous lié aussi à un autre agenda ne doit pas disparaître de cet autre agenda
test("deleting a calendar keeps events that are also linked to another calendar", async t => {
    const { database, request, signUp, createCalendar, deleteCalendar } = await fixture(t);
    const owner = await signUp("owner");
    const calendar = await createCalendar(owner, "A supprimer");
    const other = await createCalendar(owner, "Autre");
    const { data: event } = await request(`/calendars/${calendar.id}/events`, {
        method: "POST", cookie: owner.cookie, body: { start: "2026-11-30T09:00:00Z", duration: 30, title: "Commun" }
    });
    database.prepare("INSERT INTO calendar2Event (calendar_id, event_id) VALUES (?, ?)").run(other.id, event.id);

    assert.equal((await deleteCalendar(calendar.id, owner.cookie)).response.status, 204);
    assert.deepEqual(
        database.prepare("SELECT calendar_id FROM calendar2Event WHERE event_id = ?").all(event.id),
        [{ calendar_id: other.id }]
    );
});

test("only the owner can delete a calendar", async t => {
    const { database, signUp, createCalendar, addMember, deleteCalendar } = await fixture(t);
    const owner = await signUp("owner");
    const editor = await signUp("editor");
    const visitor = await signUp("visitor");
    const stranger = await signUp("stranger");
    const calendar = await createCalendar(owner);
    addMember(calendar.id, editor.id, "editeur");
    addMember(calendar.id, visitor.id, "visiteur");

    for (const user of [editor, visitor, stranger]) {
        const { response, data } = await deleteCalendar(calendar.id, user.cookie);
        assert.equal(response.status, 403);
        assert.match(data.error, /propriétaire/);
    }
    assert.equal((await deleteCalendar(calendar.id)).response.status, 401);
    assert.equal(memberCount(database, calendar.id), 3);
});

test("deleting rejects unknown calendars and malformed ids", async t => {
    const { signUp, deleteCalendar } = await fixture(t);
    const owner = await signUp("owner");

    assert.equal((await deleteCalendar(999, owner.cookie)).response.status, 404);
    assert.equal((await deleteCalendar("abc", owner.cookie)).response.status, 400);
    assert.equal((await deleteCalendar("1abc", owner.cookie)).response.status, 400);
});

// Panneau de partage : le propriétaire voit les membres, change leur droit et peut les retirer
test("the owner lists members, owner first then by name", async t => {
    const { request, signUp, createCalendar, addMember } = await fixture(t);
    const owner = await signUp("owner");
    const zoe = await signUp("zoe");
    const alice = await signUp("Alice");
    const calendar = await createCalendar(owner);
    addMember(calendar.id, zoe.id, "visiteur");
    addMember(calendar.id, alice.id, "editeur");

    const { response, data } = await request(`/calendars/${calendar.id}/members`, { cookie: owner.cookie });
    assert.equal(response.status, 200);
    assert.deepEqual(data, [
        { username: "owner", permission: "proprietaire" },
        { username: "Alice", permission: "editeur" },
        { username: "zoe", permission: "visiteur" }
    ]);
});

test("the owner can change a member's permission and the member's access follows", async t => {
    const { request, signUp, createCalendar, addMember } = await fixture(t);
    const owner = await signUp("owner");
    const friend = await signUp("friend");
    const calendar = await createCalendar(owner);
    addMember(calendar.id, friend.id, "editeur");

    const { response, data } = await request(`/calendars/${calendar.id}/members/friend`, {
        method: "PATCH", body: { permission: "visiteur" }, cookie: owner.cookie
    });
    assert.equal(response.status, 200);
    assert.deepEqual(data, { username: "friend", permission: "visiteur" });

    // En visiteur, il ne peut plus ajouter de rendez-vous
    const created = await request(`/calendars/${calendar.id}/events`, {
        method: "POST", cookie: friend.cookie, body: { start: "2026-12-01T09:00:00Z", duration: 30, title: "RDV" }
    });
    assert.equal(created.response.status, 403);
});

test("the owner can remove a member, who then loses access", async t => {
    const { request, signUp, createCalendar, addMember, removeMember } = await fixture(t);
    const owner = await signUp("owner");
    const friend = await signUp("friend");
    const calendar = await createCalendar(owner);
    addMember(calendar.id, friend.id, "editeur");

    const { response } = await removeMember(calendar.id, "friend", owner.cookie);
    assert.equal(response.status, 204);

    const members = await request(`/calendars/${calendar.id}/members`, { cookie: owner.cookie });
    assert.deepEqual(members.data, [{ username: "owner", permission: "proprietaire" }]);
    const friendList = await request("/calendars", { cookie: friend.cookie });
    assert.deepEqual(friendList.data, []);
    const week = await request(`/calendars/${calendar.id}/week`, { cookie: friend.cookie });
    assert.equal(week.response.status, 403);

    // On peut le rajouter ensuite
    const again = await request(`/calendars/${calendar.id}/addUser/friend/visiteur`, { method: "POST", cookie: owner.cookie });
    assert.equal(again.response.status, 200);
});

test("the owner's own access cannot be changed or removed", async t => {
    const { request, signUp, createCalendar, removeMember } = await fixture(t);
    const owner = await signUp("owner");
    const calendar = await createCalendar(owner);

    const patched = await request(`/calendars/${calendar.id}/members/owner`, {
        method: "PATCH", body: { permission: "visiteur" }, cookie: owner.cookie
    });
    assert.equal(patched.response.status, 400);
    const removed = await removeMember(calendar.id, "owner", owner.cookie);
    assert.equal(removed.response.status, 400);

    const members = await request(`/calendars/${calendar.id}/members`, { cookie: owner.cookie });
    assert.deepEqual(members.data, [{ username: "owner", permission: "proprietaire" }]);
});

test("only the owner can list, change or remove members", async t => {
    const { request, signUp, createCalendar, addMember, removeMember } = await fixture(t);
    const owner = await signUp("owner");
    const editor = await signUp("editor");
    const visitor = await signUp("visitor");
    const stranger = await signUp("stranger");
    const calendar = await createCalendar(owner);
    addMember(calendar.id, editor.id, "editeur");
    addMember(calendar.id, visitor.id, "visiteur");

    for (const user of [editor, visitor, stranger]) {
        const list = await request(`/calendars/${calendar.id}/members`, { cookie: user.cookie });
        assert.equal(list.response.status, 403);
        const patched = await request(`/calendars/${calendar.id}/members/visitor`, {
            method: "PATCH", body: { permission: "editeur" }, cookie: user.cookie
        });
        assert.equal(patched.response.status, 403);
        const removed = await removeMember(calendar.id, "visitor", user.cookie);
        assert.equal(removed.response.status, 403);
    }
    const anonymous = await request(`/calendars/${calendar.id}/members`);
    assert.equal(anonymous.response.status, 401);

    const members = await request(`/calendars/${calendar.id}/members`, { cookie: owner.cookie });
    assert.deepEqual(members.data.map(member => member.permission), ["proprietaire", "editeur", "visiteur"]);
});

test("member changes reject unknown users, non-members, bad permissions and bad calendars", async t => {
    const { request, signUp, createCalendar, addMember, removeMember } = await fixture(t);
    const owner = await signUp("owner");
    const friend = await signUp("friend");
    await signUp("outsider");
    const calendar = await createCalendar(owner);
    addMember(calendar.id, friend.id, "editeur");

    for (const username of ["ghost", "outsider"]) {
        const patched = await request(`/calendars/${calendar.id}/members/${username}`, {
            method: "PATCH", body: { permission: "visiteur" }, cookie: owner.cookie
        });
        assert.equal(patched.response.status, 404, `PATCH ${username}`);
        assert.equal((await removeMember(calendar.id, username, owner.cookie)).response.status, 404, `DELETE ${username}`);
    }
    for (const permission of ["proprietaire", "admin", undefined]) {
        const { response } = await request(`/calendars/${calendar.id}/members/friend`, {
            method: "PATCH", body: { permission }, cookie: owner.cookie
        });
        assert.equal(response.status, 400, `permission ${permission}`);
    }
    assert.equal((await request("/calendars/999/members", { cookie: owner.cookie })).response.status, 404);
    assert.equal((await request("/calendars/abc/members", { cookie: owner.cookie })).response.status, 400);
});

test("calendar search returns matching appointments, their creator and date-filtered results", async t => {
    const { request, signUp, createCalendar, addMember } = await fixture(t);
    const owner = await signUp("owner");
    const editor = await signUp("editor");
    const outsider = await signUp("outsider");
    const calendar = await createCalendar(owner);
    addMember(calendar.id, editor.id, "editeur");

    await request(`/calendars/${calendar.id}/events`, {
        method: "POST",
        cookie: owner.cookie,
        body: {
            start: "2026-11-30T09:00:00Z",
            duration: 30,
            title: "Planification",
            description: "Préparer le lancement"
        }
    });
    await request(`/calendars/${calendar.id}/events`, {
        method: "POST",
        cookie: editor.cookie,
        body: {
            start: "2026-12-02T14:00:00Z",
            duration: 45,
            title: "Point d'équipe",
            description: "Suivi de planification"
        }
    });

    const byText = await request(`/calendars/${calendar.id}/events/search?q=planification`, {
        cookie: owner.cookie
    });
    assert.equal(byText.response.status, 200);
    assert.deepEqual(
        byText.data.events.map(({ title, creatorUsername }) => ({ title, creatorUsername })),
        [
            { title: "Planification", creatorUsername: "owner" },
            { title: "Point d'équipe", creatorUsername: "editor" }
        ]
    );
    assert.equal(byText.data.hasMore, false);

    const params = new URLSearchParams({
        q: "planification",
        from: "2026-12-01T00:00:00.000Z",
        to: "2026-12-03T00:00:00.000Z"
    });
    const byDate = await request(`/calendars/${calendar.id}/events/search?${params}`, {
        cookie: owner.cookie
    });
    assert.deepEqual(byDate.data.events.map(event => event.title), ["Point d'équipe"]);

    const denied = await request(`/calendars/${calendar.id}/events/search?q=planification`, {
        cookie: outsider.cookie
    });
    assert.equal(denied.response.status, 403);
    assert.equal((await request(`/calendars/${calendar.id}/events/search?q=x`, {
        cookie: owner.cookie
    })).response.status, 400);
});

test("calendar search uses the latest creator when SQLite reuses an event id", async t => {
    const { database, request, signUp, createCalendar, addMember } = await fixture(t);
    const owner = await signUp("owner");
    const editor = await signUp("editor");
    const calendar = await createCalendar(owner);
    addMember(calendar.id, editor.id, "editeur");

    const original = await request(`/calendars/${calendar.id}/events`, {
        method: "POST",
        cookie: owner.cookie,
        body: { start: "2026-12-01T09:00:00Z", duration: 30, title: "Ancien événement" }
    });
    database.prepare("DELETE FROM event WHERE id = ?").run(original.data.id);
    const replacement = await request(`/calendars/${calendar.id}/events`, {
        method: "POST",
        cookie: editor.cookie,
        body: { start: "2026-12-02T09:00:00Z", duration: 30, title: "Nouvel événement" }
    });
    assert.equal(replacement.data.id, original.data.id);

    const search = await request(`/calendars/${calendar.id}/events/search?q=nouvel`, {
        cookie: owner.cookie
    });
    assert.equal(search.response.status, 200);
    assert.equal(search.data.events[0].creatorUsername, "editor");
});


// Vue multi-agenda : ?extra=… ajoute les rdv d'autres agendas accessibles
test("the period view can include other accessible calendars with ?extra", async t => {
    const { request, signUp, createCalendar, addMember } = await fixture(t);
    const owner = await signUp("owner");
    const friend = await signUp("friend");
    const main = await createCalendar(owner, "Principal");
    const second = await createCalendar(owner, "Second");
    const shared = await createCalendar(friend, "Partagé");
    const hidden = await createCalendar(friend, "Privé");
    addMember(shared.id, owner.id, "visiteur");
    for (const [calendar, user, title] of [[second, owner, "RDV second"], [shared, friend, "RDV partagé"], [hidden, friend, "Secret"]]) {
        await request(`/calendars/${calendar.id}/events`, {
            method: "POST", cookie: user.cookie, body: { start: "2026-12-02T09:00:00Z", duration: 60, title }
        });
    }
    const week = extra => request(`/calendars/${main.id}/week?date=2026-12-02&timeZone=Europe/Paris&extra=${extra}`, {
        cookie: owner.cookie
    });

    // Sans extra, la réponse ne change pas de forme
    const plain = await request(`/calendars/${main.id}/week?date=2026-12-02`, { cookie: owner.cookie });
    assert.equal(plain.data.extra, undefined);

    // L'agenda privé d'un autre utilisateur et l'agenda principal lui-même sont ignorés, sans erreur
    const { response, data } = await week(`${second.id},${shared.id},${hidden.id},${main.id},${second.id}`);
    assert.equal(response.status, 200);
    assert.deepEqual(data.extra.map(item => [item.calendar.name, item.calendar.permission, item.events.map(e => e.title)]), [
        ["Second", "proprietaire", ["RDV second"]],
        ["Partagé", "visiteur", ["RDV partagé"]]
    ]);
    assert.ok(data.extra.flatMap(item => item.events).every(event => event.calendarId !== main.id));

    assert.equal((await week("abc")).response.status, 400);
    assert.equal((await week(Array.from({ length: 11 }, (_, index) => index + 100).join(","))).response.status, 400);
});

test("the search can include other accessible calendars with ?extra", async t => {
    const { database, request, signUp, createCalendar, addMember } = await fixture(t);
    const owner = await signUp("owner");
    const friend = await signUp("friend");
    const main = await createCalendar(owner, "Principal");
    const second = await createCalendar(owner, "Second");
    const hidden = await createCalendar(friend, "Privé");
    const create = async (calendar, user, title) => (await request(`/calendars/${calendar.id}/events`, {
        method: "POST", cookie: user.cookie, body: { start: "2026-12-02T09:00:00Z", duration: 60, title }
    })).data;
    await create(main, owner, "Réunion principale");
    await create(second, owner, "Réunion seconde");
    await create(hidden, friend, "Réunion secrète");
    // Un même rdv lié aux deux agendas affichés ne doit sortir qu'une fois
    const shared = await create(main, owner, "Réunion commune");
    database.prepare("INSERT INTO calendar2Event (calendar_id, event_id) VALUES (?, ?)").run(second.id, shared.id);

    const search = extra => request(`/calendars/${main.id}/events/search?q=r%C3%A9union${extra ? `&extra=${extra}` : ""}`, {
        cookie: owner.cookie
    });
    const titles = response => response.data.events.map(event => event.title).sort();

    assert.deepEqual(titles(await search()), ["Réunion commune", "Réunion principale"]);
    const all = await search(`${second.id},${hidden.id}`);
    assert.equal(all.response.status, 200);
    assert.deepEqual(titles(all), ["Réunion commune", "Réunion principale", "Réunion seconde"]);
    assert.equal(all.data.events.find(event => event.title === "Réunion seconde").calendarId, second.id);
    assert.equal((await search("abc")).response.status, 400);
});
