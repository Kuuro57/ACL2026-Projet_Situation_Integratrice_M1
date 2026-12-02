import db from "./database/db.js";
import { createApp } from "./app.js";
import { loadEnv } from "./env.js";

// Crée .env avec un SECRET aléatoire au premier lancement : `npm start` suffit pour démarrer
const env = loadEnv();
if (env.created) {
    console.log(`SECRET généré et enregistré dans ${env.path}`);
}

const app = createApp({ database: db, secret: process.env.SECRET });
const port = 3000;



app.listen(port, () => {
    console.log(`Serveur démarré sur http://localhost:${port}`);
});
