import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

// .env à la racine du projet, quel que soit le dossier d'où l'on lance node
const ENV_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", ".env");
// Valeur de .env.example : un .env simplement copié n'a pas encore de vrai secret
const EXAMPLE_SECRET = "change-me-with-a-long-random-secret";

/**
 * Charge .env et garantit qu'un SECRET utilisable existe, pour que `npm start` marche tout seul.
 * Au premier lancement (pas de .env, SECRET absent, vide ou encore celui de .env.example), on génère
 * un secret aléatoire et on l'écrit dans .env : il reste le même aux démarrages suivants, donc les
 * sessions déjà ouvertes restent valides. Un SECRET défini dans l'environnement n'est jamais touché.
 * @param {string} [path] Chemin du fichier .env (modifiable pour les tests)
 * @returns {{ created: boolean, path: string }} created vaut true si un secret vient d'être écrit
 */
export function loadEnv(path = ENV_PATH) {
    dotenv.config({ path, quiet: true });
    const current = process.env.SECRET?.trim();
    if (current && current !== EXAMPLE_SECRET) {
        return { created: false, path };
    }

    const secret = randomBytes(48).toString("hex");
    const content = existsSync(path) ? readFileSync(path, "utf8") : "";
    // On remplace une ligne SECRET existante (vide ou d'exemple), sinon on en ajoute une
    const updated = /^\s*SECRET\s*=.*$/m.test(content)
        ? content.replace(/^\s*SECRET\s*=.*$/m, `SECRET=${secret}`)
        : `${content}${content && !content.endsWith("\n") ? "\n" : ""}SECRET=${secret}\n`;
    // 0o600 : seul l'utilisateur peut lire le fichier s'il est créé ici
    writeFileSync(path, updated, { mode: 0o600 });

    process.env.SECRET = secret;
    return { created: true, path };
}
