import { ApplicationError } from "../errors/applicationError.js";

const errorStatuses = {
    INVALID_EVENT_INPUT: 400,
    AUTHENTICATION_REQUIRED: 401,
    CALENDAR_ACCESS_DENIED: 403,
    CALENDAR_NOT_FOUND: 404,
    EVENT_NOT_FOUND: 404
};

// On renvoie les erreurs prévues en JSON. Les détails d'une panne SQL restent dans la console.
function respondToError(error, res, fallbackMessage) {
    const status = error instanceof ApplicationError && errorStatuses[error.code];
    if (status) {
        return res.status(status).json({ error: error.message });
    }

    console.error(error);
    return res.status(500).json({ error: fallbackMessage });
}

/**
 * Les routes récupèrent l'utilisateur connecté et passent les données au service.
 * Le contrôleur gère seulement les paramètres HTTP et la réponse.
 */
export function createEventController(eventService) {
    return {
        // On renvoie les données du rendez-vous créé, avec son id généré par SQLite.
        create(req, res) {
            try {
                const event = eventService.create(res.locals.user?.id, req.params.calendarId, req.body);
                return res.status(201).json(event);
            } catch (error) {
                return respondToError(error, res, "Erreur lors de la création du rendez-vous.");
            }
        },

        // Le body contient uniquement les champs que le client veut modifier.
        update(req, res) {
            try {
                const event = eventService.update(
                    res.locals.user?.id, req.params.calendarId, req.params.eventId, req.body
                );
                return res.status(200).json(event);
            } catch (error) {
                return respondToError(error, res, "Erreur lors de la modification du rendez-vous.");
            }
        },

        search(req, res) {
            try {
                const result = eventService.search(res.locals.user?.id, req.params.calendarId, req.query);
                return res.status(200).json(result);
            } catch (error) {
                return respondToError(error, res, "Erreur lors de la recherche des rendez-vous.");
            }
        },

        // Modifie une seule occurrence d'un RDV répété : renvoie le RDV séparé qui la remplace
        updateOccurrence(req, res) {
            try {
                const event = eventService.updateOccurrence(
                    res.locals.user?.id, req.params.calendarId, req.params.eventId, req.params.occurrenceStart, req.body
                );
                return res.status(200).json(event);
            } catch (error) {
                return respondToError(error, res, "Erreur lors de la modification de l'occurrence.");
            }
        },

        // Supprime une seule occurrence d'un RDV répété : 204, sans corps
        deleteOccurrence(req, res) {
            try {
                eventService.deleteOccurrence(
                    res.locals.user?.id, req.params.calendarId, req.params.eventId, req.params.occurrenceStart
                );
                return res.status(204).end();
            } catch (error) {
                return respondToError(error, res, "Erreur lors de la suppression de l'occurrence.");
            }
        },

        // Une suppression réussie renvoie 204, sans corps de réponse.
        delete(req, res) {
            try {
                eventService.delete(res.locals.user?.id, req.params.calendarId, req.params.eventId);
                return res.status(204).end();
            } catch (error) {
                return respondToError(error, res, "Erreur lors de la suppression du rendez-vous.");
            }
        },

        // Le fichier est proposé au téléchargement avec le nom de l'agenda
        exportIcs(req, res) {
            try {
                const { name, content } = eventService.exportIcs(res.locals.user?.id, req.params.calendarId);
                const fileName = `${name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").trim() || "agenda"}.ics`;
                res.attachment(fileName);
                res.set("Content-Type", "text/calendar; charset=utf-8");
                return res.send(content);
            } catch (error) {
                return respondToError(error, res, "Erreur lors de l'export de l'agenda.");
            }
        },

        // Le corps est le texte brut du fichier .ics ; le fuseau du navigateur sert aux heures sans fuseau
        importIcs(req, res) {
            try {
                const result = eventService.importIcs(
                    res.locals.user?.id, req.params.calendarId, req.body, req.query.timeZone
                );
                return res.status(200).json(result);
            } catch (error) {
                return respondToError(error, res, "Erreur lors de l'import du fichier .ics.");
            }
        }
    };
}
