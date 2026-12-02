import { ApplicationError } from "../errors/applicationError.js";

const errorStatuses = {
    INVALID_CALENDAR_INPUT: 400,
    AUTHENTICATION_REQUIRED: 401,
    CALENDAR_ACCESS_DENIED: 403,
    CALENDAR_NOT_FOUND: 404,
    USER_NOT_FOUND: 404,
    USER_ALREADY_ADDED: 409
};

/**
 * Traduit les erreurs connues en codes HTTP (400, 401, 403, 404, 409)
 * @param {Error} error Erreur levée
 * @param {import("express").Response} res Réponse
 * @param {string} fallbackMessage Message renvoyé au client si l'erreur est imprévue
 * @returns {import("express").Response} Réponse JSON contenant le message d'erreur
 */
function respondToError(error, res, fallbackMessage) {
    const status = error instanceof ApplicationError && errorStatuses[error.code];
    if (status) {
        return res.status(status).json({ error: error.message });
    }

    console.error(error);
    return res.status(500).json({ error: fallbackMessage });
}

/**
 * Crée le contrôleur des calendriers
 * @param {import("../services/calendarService.js").CalendarService} calendarService Service des calendriers
 * @param {import("../services/userService.js").UserService} userService Service des utilisateurs
 * @returns {{ create: import("express").RequestHandler, list: import("express").RequestHandler,
 * get: import("express").RequestHandler, rename: import("express").RequestHandler,
 * addUser: import("express").RequestHandler, delete: import("express").RequestHandler,
 * listMembers: import("express").RequestHandler, updateMember: import("express").RequestHandler,
 * removeMember: import("express").RequestHandler }}
 * Les handlers des routes calendrier
 */
export function createCalendarController(calendarService, userService) {
    return {
        /**
         * Crée un calendrier
         * @param {import("express").Request} req Requête
         * @param {import("express").Response} res Réponse
         * @returns {import("express").Response} Calendrier créé (201) ou erreur
         */
        create(req, res) {
            try {
                const calendar = calendarService.create(res.locals.user?.id, req.body);
                return res.status(201).json(calendar);
            } catch (error) {
                return respondToError(error, res, "Erreur lors de la création du calendrier.");
            }
        },

        /**
         * Renvoie les calendriers visibles par l'utilisateur connecté
         * @param {import("express").Request} req Requête
         * @param {import("express").Response} res Réponse
         * @returns {import("express").Response} Liste des calendriers (200) ou erreur
         */
        list(req, res) {
            try {
                const calendars = calendarService.listVisible(res.locals.user?.id);
                return res.status(200).json(calendars);
            } catch (error) {
                return respondToError(error, res, "Erreur lors de la récupération des calendriers.");
            }
        },

        /**
         * Renvoie une semaine du calendrier avec ses rendez-vous
         * @param {import("express").Request} req Requête
         * @param {import("express").Response} res Réponse
         * @returns {import("express").Response} Période demandée (200) ou erreur
         */
        get(req, res) {
            try {
                const calendar = calendarService.get(res.locals.user?.id, req.params.calendarId, {
                    date: req.query.date,
                    timeZone: req.query.timeZone,
                    period: req.params.period
                });
                let result = [calendar]
                if(req.body) {
                    for(let i = 0; i < req.body.extraCalendars.length; i++) {
                        console.log("c")
                        result.push(calendarService.get(res.locals.user?.id, req.body.extraCalendars[i].calendar_id, {
                            date: req.query.date,
                            timeZone: req.query.timeZone,
                            period: req.params.period
                        }))
                    }
                }
                return res.status(200).json(result);
            } catch (error) {
                return respondToError(error, res, "Erreur lors de la récupération du calendrier.");
            }
        },

        /**
         * Renomme un calendrier dont l'utilisateur connecté est propriétaire
         * @param {import("express").Request} req Requête
         * @param {import("express").Response} res Réponse
         * @returns {import("express").Response} Calendrier renommé (200) ou erreur
         */
        rename(req, res) {
            try {
                const calendar = calendarService.rename(res.locals.user?.id, req.params.calendarId, req.body);
                return res.status(200).json(calendar);
            } catch (error) {
                return respondToError(error, res, "Erreur lors du renommage du calendrier.");
            }
        },

        /**
         * Partage un calendrier dont l'utilisateur connecté est propriétaire
         * @param {import("express").Request} req Requête
         * @param {import("express").Response} res Réponse
         * @returns {import("express").Response} Calendrier avec le droit du nouvel utilisateur (200) ou erreur
         */
        addUser(req, res) {
            try {
                const newUser = userService.findByUsername(req.params.userName);
                const calendar = calendarService.addUser(
                    res.locals.user?.id, req.params.calendarId, newUser?.id ?? null, req.params.permission
                );
                return res.status(200).json(calendar);
            } catch (error) {
                return respondToError(error, res, "Erreur lors de l'ajout d'un nouvel utilisateur.");
            }
        },

        /**
         * Supprime un calendrier dont l'utilisateur connecté est propriétaire
         * @param {import("express").Request} req Requête
         * @param {import("express").Response} res Réponse
         * @returns {import("express").Response} 204 sans corps, ou erreur
         */
        delete(req, res) {
            try {
                calendarService.delete(res.locals.user?.id, req.params.calendarId);
                return res.status(204).end();
            } catch (error) {
                return respondToError(error, res, "Erreur lors de la suppression du calendrier.");
            }
        },

        /**
         * Liste les membres d'un calendrier dont l'utilisateur connecté est propriétaire
         * @param {import("express").Request} req Requête
         * @param {import("express").Response} res Réponse
         * @returns {import("express").Response} Membres (200) ou erreur
         */
        listMembers(req, res) {
            try {
                return res.status(200).json(calendarService.listMembers(res.locals.user?.id, req.params.calendarId));
            } catch (error) {
                return respondToError(error, res, "Erreur lors de la récupération des membres.");
            }
        },

        /**
         * Renvoie l'historique du calendrier (propriétaire uniquement).
         */
        history(req, res) {
            try {
                const history = calendarService.listHistory(res.locals.user?.id, req.params.calendarId);
                return res.status(200).json(history);
            } catch (error) {
                return respondToError(error, res, "Erreur lors de la récupération de l'historique.");
            }
        },

        /**
         * Change le droit d'un membre : le corps contient { "permission": "editeur" | "visiteur" }
         * @param {import("express").Request} req Requête
         * @param {import("express").Response} res Réponse
         * @returns {import("express").Response} Membre modifié (200) ou erreur
         */
        updateMember(req, res) {
            try {
                const member = userService.findByUsername(req.params.userName);
                const updated = calendarService.updateMember(
                    res.locals.user?.id, req.params.calendarId, member?.id ?? null, req.body?.permission
                );
                return res.status(200).json(updated);
            } catch (error) {
                return respondToError(error, res, "Erreur lors de la modification du droit.");
            }
        },

        /**
         * Retire un membre du calendrier
         * @param {import("express").Request} req Requête
         * @param {import("express").Response} res Réponse
         * @returns {import("express").Response} 204 sans corps, ou erreur
         */
        removeMember(req, res) {
            try {
                const member = userService.findByUsername(req.params.userName);
                calendarService.removeMember(res.locals.user?.id, req.params.calendarId, member?.id ?? null);
                return res.status(204).end();
            } catch (error) {
                return respondToError(error, res, "Erreur lors du retrait du membre.");
            }
        },

        getEveryAccessibleCalendar(req, res) {
            try {
                return res.status(200).json(calendarService.getEveryAccessibleCalendar(res.locals.user?.id));
            } catch (error) {
                return respondToError(error, res, "Erreur lors de la récupération des membres.");
            }
        }
    };
}
