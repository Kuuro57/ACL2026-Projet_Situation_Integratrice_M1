import { recurrenceFromRow } from "../recurrence/recurrence.js";
import { withExceptions } from "./eventRepository.js";

/**
 * Convertit une ligne du DAO en calendrier
 * @param {{ id: number, name: string, permission: ?string } | undefined} row Ligne renvoyée par le DAO
 * @returns {?{ id: number, name: string, permission: ?string }} Calendrier, ou null si la ligne est absente
 */
function toCalendar(row) {
    if (!row) {
        return null;
    }

    return { id: row.id, name: row.name, permission: row.permission };
}

/**
 * Convertit une ligne du DAO en rendez-vous, avec les mêmes champs que dans eventRepository
 * @param {{ id: number, start: string, duration: number, title: string, description: ?string,
 * reminderTime: ?number, calendar_id: number }} row Ligne renvoyée par le DAO
 * @returns {{ id: number, calendarId: number, start: string, duration: number, title: string,
 * description: ?string, reminderTime: ?number }} Rendez-vous
 */
function toEvent(row) {
    return {
        id: row.id,
        calendarId: row.calendar_id,
        start: row.start,
        duration: row.duration,
        title: row.title,
        description: row.description,
        reminderTime: row.reminderTime,
        recurrence: recurrenceFromRow(row)
    };
}





/**
 * Fait le lien entre les lignes du DAO et les objets utilisés par le service
 */
export class CalendarRepository {
    
    /**
     * @param {import("../dao/calendarDao.js").CalendarDAO} calendarDao DAO des calendriers
     */
    constructor(calendarDao) {
        this.calendarDao = calendarDao;
    }

    /**
     * Permet au service de faire ses vérifications et ses requêtes dans une seule transaction
     * @param {Function} callback Fonction synchrone à exécuter dans la transaction
     * @param {boolean} [immediate=false] true pour prendre le verrou d'écriture dès le début
     * @returns {*} Valeur renvoyée par le callback
     */
    transaction(callback, immediate = false) {
        return this.calendarDao.transaction(callback, immediate);
    }

    /**
     * Vérifie que l'utilisateur existe encore
     * @param {string} userId Identifiant de l'utilisateur
     * @returns {boolean} true si l'utilisateur existe
     */
    userExists(userId) {
        return this.calendarDao.userExists(userId);
    }

    /**
     * Récupère un calendrier avec le droit de l'utilisateur dessus
     * @param {number} calendarId Identifiant du calendrier
     * @param {string} userId Identifiant de l'utilisateur
     * @returns {?{ id: number, name: string, permission: ?string }} Calendrier trouvé, ou null
     */
    findAccess(calendarId, userId) {
        return toCalendar(this.calendarDao.findAccess(calendarId, userId));
    }

    /**
     * Récupère les calendriers visibles par un utilisateur.
     * @param {string} userId Identifiant de l'utilisateur
     * @returns {{ id: number, name: string, permission: string }[]} Calendriers accessibles
     */
    findVisibleByUser(userId) {
        return this.calendarDao.findVisibleByUser(userId).map(toCalendar);
    }

    /**
     * Récupère les rendez-vous du calendrier qui chevauchent la période
     * @param {number} calendarId Identifiant du calendrier
     * @param {string} start Début de la période (inclus), en ISO UTC
     * @param {string} end Fin de la période (exclue), en ISO UTC
     * @returns {{ id: number, calendarId: number, start: string, duration: number, title: string,
     * description: ?string, reminderTime: ?number }[]} Rendez-vous triés par date de début
     */
    findEvents(calendarId, start, end) {
        return withExceptions(
            this.calendarDao.findEvents(calendarId, start, end).map(toEvent),
            ids => this.calendarDao.findExceptionsFor(ids)
        );
    }

    /**
     * Enregistre un calendrier dont l'utilisateur devient le propriétaire
     * @param {string} userId Identifiant du créateur
     * @param {Object} calendar Calendrier à enregistrer
     * @param {string} calendar.name Nom du calendrier
     * @returns {{ id: number, name: string, permission: string }} Calendrier créé avec son id
     */
    create(userId, { name }) {
        return toCalendar(this.calendarDao.create(name, userId, "proprietaire"));
    }

    /**
     * Renomme un calendrier et le renvoie avec le droit de l'utilisateur dessus
     * @param {number} calendarId Identifiant du calendrier
     * @param {string} userId Identifiant de l'utilisateur
     * @param {Object} calendar Nouvelles données du calendrier
     * @param {string} calendar.name Nouveau nom du calendrier
     * @returns {?{ id: number, name: string, permission: ?string }} Calendrier renommé, ou null s'il n'existe pas
     */
    rename(calendarId, userId, { name }) {
        this.calendarDao.rename(calendarId, name);
        return this.findAccess(calendarId, userId);
    }

    /**
     * Ajoute un utilisateur à un calendrier avec le type de permission donné
     * @param {number} calendarId Identifiant du calendrier
     * @param {string} newUserId Identifiant de l'utilisateur à rattacher
     * @param {string} permission Label de la permission donnée à cet utilisateur
     * @returns {?{ id: number, name: string, permission: ?string }} Le calendrier avec le droit du nouvel utilisateur
     * @throws {Error} Si la permission n'existe pas dans permissionType
     */
    addUser(calendarId, newUserId, permission) {
        const link = this.calendarDao.addUser(calendarId, newUserId, permission);
        if (link.changes === 0) {
            throw new Error(`La permission ${permission} est absente de la table permissionType.`);
        }
        return this.findAccess(calendarId, newUserId);
    }

    /**
     * Supprime le calendrier et ses rendez-vous propres
     * @param {number} calendarId Identifiant du calendrier
     * @returns {boolean} true si le calendrier a été supprimé
     */
    delete(calendarId) {
        return this.calendarDao.delete(calendarId);
    }

    /**
     * Liste les membres du calendrier, le propriétaire en premier
     * @param {number} calendarId Identifiant du calendrier
     * @returns {{ username: string, permission: string }[]} Membres du calendrier
     */
    findMembers(calendarId) {
        return this.calendarDao.findMembers(calendarId).map(({ username, permission }) => ({ username, permission }));
    }

    /**
     * Renvoie un membre du calendrier
     * @param {number} calendarId Identifiant du calendrier
     * @param {string} userId Identifiant de l'utilisateur
     * @returns {?{ username: string, permission: string }} Le membre, ou null s'il n'en fait pas partie
     */
    findMember(calendarId, userId) {
        const row = this.calendarDao.findMember(calendarId, userId);
        return row ? { username: row.username, permission: row.permission } : null;
    }

    /**
     * Change le droit d'un membre et le renvoie
     * @param {number} calendarId Identifiant du calendrier
     * @param {string} userId Identifiant du membre
     * @param {string} permission Label du nouveau droit
     * @returns {{ username: string, permission: string }} Le membre avec son nouveau droit
     * @throws {Error} Si le membre ou la permission n'existe pas
     */
    updateMemberPermission(calendarId, userId, permission) {
        if (!this.calendarDao.updateMemberPermission(calendarId, userId, permission)) {
            throw new Error(`Impossible de donner le droit ${permission} à ce membre.`);
        }
        return this.findMember(calendarId, userId);
    }

    /**
     * Retire un membre du calendrier
     * @param {number} calendarId Identifiant du calendrier
     * @param {string} userId Identifiant du membre
     * @returns {boolean} true si le membre a été retiré
     */
    removeMember(calendarId, userId) {
        return this.calendarDao.removeMember(calendarId, userId);
    }

    getEveryAccessibleCalendar(userId) {
        return this.calendarDao.getEveryAccessibleCalendar(userId)
    }
}
