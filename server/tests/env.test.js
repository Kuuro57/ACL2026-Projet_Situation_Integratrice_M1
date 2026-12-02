/*
 * Démarrage sans configuration : loadEnv doit créer un SECRET dans .env si besoin.
 * Chaque test utilise un .env dans un dossier temporaire, jamais celui du projet.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadEnv } from "../env.js";

// dotenv ne remplace pas une variable déjà présente : on repart d'un environnement sans SECRET
function freshEnv(t) {
    const directory = mkdtempSync(join(tmpdir(), "agenda-env-"));
    const saved = process.env.SECRET;
    delete process.env.SECRET;
    t.after(() => {
        rmSync(directory, { recursive: true, force: true });
        if (saved === undefined) delete process.env.SECRET;
        else process.env.SECRET = saved;
    });
    return join(directory, ".env");
}

const secretIn = path => readFileSync(path, "utf8").match(/^SECRET=(.*)$/m)?.[1];

test("sans .env, un SECRET aléatoire est créé puis réutilisé au démarrage suivant", t => {
    const path = freshEnv(t);
    const first = loadEnv(path);
    assert.equal(first.created, true);
    assert.match(secretIn(path), /^[0-9a-f]{96}$/);
    assert.equal(process.env.SECRET, secretIn(path));

    // Nouveau démarrage : le même secret est relu, rien n'est réécrit
    const secret = secretIn(path);
    delete process.env.SECRET;
    assert.equal(loadEnv(path).created, false);
    assert.equal(process.env.SECRET, secret);
});

test("un .env sans SECRET, vide ou copié de .env.example reçoit un vrai secret, le reste est gardé", t => {
    for (const content of [
        "NODE_ENV=development",
        "SECRET=\nNODE_ENV=development\n",
        "SECRET=change-me-with-a-long-random-secret\nNODE_ENV=development\n"
    ]) {
        const path = freshEnv(t);
        writeFileSync(path, content);
        assert.equal(loadEnv(path).created, true, content);
        const written = readFileSync(path, "utf8");
        assert.match(secretIn(path), /^[0-9a-f]{96}$/);
        assert.equal(written.match(/^SECRET=/gm).length, 1);
        assert.match(written, /^NODE_ENV=development$/m);
        delete process.env.SECRET;
    }
});

test("un SECRET déjà défini n'est jamais remplacé", t => {
    const path = freshEnv(t);
    writeFileSync(path, "SECRET=mon-secret-perso\n");
    assert.equal(loadEnv(path).created, false);
    assert.equal(process.env.SECRET, "mon-secret-perso");

    // Défini dans l'environnement (ex. serveur de prod) : pas de .env créé
    const other = freshEnv(t);
    process.env.SECRET = "secret-de-l-environnement";
    assert.equal(loadEnv(other).created, false);
    assert.equal(existsSync(other), false);
});
