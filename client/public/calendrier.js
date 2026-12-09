const SCROLL_TO_HOUR = 7;
const MONTH_EVENTS_SHOWN = 3;
const NOW_LINE_REFRESH = 60 * 1000;
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

const calendarId = document.querySelector("#calendar").dataset.calendarId;
const scrollArea = document.querySelector(".calendar-scroll");
const grid = document.querySelector("#calendar-grid");
const periodLabel = document.querySelector("#period-label");
const message = document.querySelector("#calendar-message");
const viewButtons = document.querySelectorAll("[data-view]");
const addButton = document.querySelector("#add-event");
const eventDialog = document.querySelector("#event-dialog");
const eventForm = document.querySelector("#event-form");
const eventFormMessage = document.querySelector("#event-form-message");
const eventDialogTitle = document.querySelector("#event-dialog-title");
const submitButton = document.querySelector("#event-submit");
const deleteButton = document.querySelector("#event-delete");
const recurrenceOptions = document.querySelector("#recurrence-options");
const editScope = document.querySelector("#edit-scope");
const frequencyField = document.querySelector("#frequency-field");
const intervalPrefix = document.querySelector("#event-interval-prefix");
const intervalUnit = document.querySelector("#event-interval-unit");
const deleteRecurringDialog = document.querySelector("#delete-recurring-dialog");
const deleteRecurringText = document.querySelector("#delete-recurring-text");
const deleteRecurringMessage = document.querySelector("#delete-recurring-message");
const deleteOccurrenceButton = document.querySelector("#delete-occurrence");
const deleteFollowingButton = document.querySelector("#delete-following");
const deleteSeriesButton = document.querySelector("#delete-series");
const calendarNameLabel = document.querySelector("#calendar-name");
const calendarRoleBadge = document.querySelector("#calendar-role");
const breadcrumbCurrent = document.querySelector("#breadcrumb-current");
const renameButton = document.querySelector("#rename-calendar");
const renameDialog = document.querySelector("#rename-dialog");
const renameForm = document.querySelector("#rename-form");
const renameFormMessage = document.querySelector("#rename-form-message");
const renameSubmitButton = document.querySelector("#rename-submit");
const manageSharingButton = document.querySelector("#manage-sharing");
const historyLink = document.querySelector("#calendar-history");
const shareDialog = document.querySelector("#share-dialog");
const shareForm = document.querySelector("#share-form");
const shareMessage = document.querySelector("#share-message");
const shareSubmitButton = document.querySelector("#share-submit");
const shareMembersList = document.querySelector("#share-members");
const exportButton = document.querySelector("#export-ics");
const importButton = document.querySelector("#import-ics");
const importFileInput = document.querySelector("#import-ics-file");
const actionsToggle = document.querySelector("#calendar-actions");
const deleteCalendarButton = document.querySelector("#delete-calendar");
const deleteCalendarSeparator = document.querySelector("#delete-calendar-separator");
const eventSearchInput = document.querySelector("#event-search");
const eventSearchFrom = document.querySelector("#event-search-from");
const eventSearchTo = document.querySelector("#event-search-to");
const eventSearchSuggestions = document.querySelector("#event-search-suggestions");
const eventSearchStatus = document.querySelector("#event-search-status");
const clearEventSearchButton = document.querySelector("#clear-event-search");
const toggleEventSearchButton = document.querySelector("#toggle-event-search");
const eventSearchPanel = document.querySelector("#event-search-panel");
const eventSearchToggleLabel = document.querySelector("#event-search-toggle-label");
const addExtraCalendarDialog = document.querySelector("#add-extra-calendar-dialog");
const addExtraCalendarForm = document.querySelector("#add-extra-calendar-form");
const addExtraCalendarSubmitButton = document.querySelector("#add-extra-calendar-submit");
const addExtraCalendarList = document.querySelector("#add-extra-calendar-list");
const addExtraCalendarMessage = document.querySelector("#add-extra-calendar-form-message");
const addExtraCalendarButton = document.querySelector("#add-extra-calendar-button");
const shownCalendarsSection = document.querySelector("#shown-calendars-section");
const shownCalendarsList = document.querySelector("#shown-calendars");
const mainCalendarItem = document.querySelector("#main-calendar-item");
const mainCalendarName = document.querySelector("#main-calendar-name");
const currentUser = document.querySelector("#current-user");
const currentUserAvatar = document.querySelector("#current-user-avatar");
const currentUserName = document.querySelector("#current-user-name");
const logoutButton = document.querySelector("#logout-button");

const weekdayFormat = new Intl.DateTimeFormat("fr-FR", { weekday: "short" });
const rangeFormat = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", year: "numeric" });
const dayFormat = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const monthFormat = new Intl.DateTimeFormat("fr-FR", { month: "long", year: "numeric" });
const timeFormat = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" });

const errorMessages = {
    401: "Vous devez être connecté pour voir ce calendrier",
    403: "Vous n'avez pas accès à ce calendrier",
    404: "Ce calendrier n'existe pas"
};
// Unité affichée après l'intervalle : [singulier, pluriel]
const recurrenceUnits = {
    jour: ["jour", "jours"],
    semaine: ["semaine", "semaines"],
    mois: ["mois", "mois"],
    annee: ["an", "ans"]
};
const ownerPermission = "proprietaire";
const writePermissions = new Set([ownerPermission, "editeur"]);
const readPermissions = new Set([ownerPermission, "editeur", "visiteur"]);
const permissionLabels = {
    proprietaire: "Propriétaire",
    editeur: "Éditeur",
    visiteur: "Visiteur"
};

let view = "week";
let current = startOfDay(new Date());
let lastRequest = 0;
let hasScrolled = false;
let canWrite = false;
let editedEvent = null;
let calendarName = "";
let nowLine = null;
let nowLineDay = null;
let searchTimer = null;
let searchRequest = 0;
let searchResults = [];
let activeSuggestion = -1;
let highlightedEventId = null;

// Agendas affichés en plus de l'agenda principal : { id, name, permission, color }
let extraCalendars = [];
// Droit de l'utilisateur sur chaque agenda affiché, pour savoir quels rdv il peut modifier
const calendarPermissions = new Map();
// Couleurs des agendas en plus, toujours dans le même ordre (l'agenda principal garde la couleur par défaut)
const EXTRA_COLORS = ["#2f6fdf", "#d9822b", "#2e9e6a", "#b4489c", "#c43c3c", "#6b5bd6", "#1c9aa6", "#8a6d3b"];

function mondayOf(date) {
    const result = new Date(date);
    result.setDate(result.getDate() - (result.getDay() + 6) % 7);
    result.setHours(0, 0, 0, 0);
    return result;
}

function startOfDay(date) {
    const result = new Date(date);
    result.setHours(0, 0, 0, 0);
    return result;
}

function firstOfMonth(date) {
    return new Date(date.getFullYear(), date.getMonth(), 1);
}

function addDays(date, days) {
    const result = new Date(date);
    result.setDate(result.getDate() + days);
    return result;
}

// Pas de toISOString ici : en UTC on tomberait sur la veille
function toDateParam(date) {
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${date.getFullYear()}-${month}-${day}`;
}

function isSameDay(first, second) {
    return first.toDateString() === second.toDateString();
}

function eventEnd(event) {
    return new Date(new Date(event.start).getTime() + event.duration * 60 * 1000);
}

function eventsOfDay(events, day) {
    const nextDay = addDays(day, 1);
    return events.filter(event => new Date(event.start) < nextDay && eventEnd(event) > day);
}

function showMessage(text, isError = true) {
    message.textContent = text;
    message.dataset.type = isError ? "error" : "success";
    message.hidden = !text;
}

// Les occurrences d'un rdv répété sont marquées d'un ↻
function displayTitle(event) {
    return event.recurrence ? `↻ ${event.title}` : event.title;
}

function appendLocation(element, location) {
    if (!location) return;

    const label = createElement("span", "event-location");
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.classList.add("event-location-icon");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("aria-hidden", "true");
    const pin = document.createElementNS("http://www.w3.org/2000/svg", "path");
    pin.setAttribute("d", "M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z");
    const center = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    center.setAttribute("cx", "12");
    center.setAttribute("cy", "10");
    center.setAttribute("r", "2.5");
    icon.append(pin, center);

    label.append(icon, document.createTextNode(location));
    element.append(label);
}

function describeRecurrence({ frequency, interval, until }) {
    const plural = recurrenceUnits[frequency][1];
    const every = frequency === "semaine" ? "Toutes les" : "Tous les";
    // « Tous les jours », « Toutes les 2 semaines »
    const period = interval > 1 ? `${every} ${interval} ${plural}` : `${every} ${plural}`;
    if (!until) return period;
    const [year, month, day] = until.split("-").map(Number);
    return `${period} jusqu'au ${new Date(year, month - 1, day).toLocaleDateString("fr-FR")}`;
}

function eventTooltip(event) {
    const lines = [event.title, `${timeFormat.format(new Date(event.start))} – ${timeFormat.format(eventEnd(event))}`];
    if (event.recurrence) lines.push(describeRecurrence(event.recurrence));
    if (event.description) lines.push(event.description);
    if (event.location) lines.push(`Lieu : ${event.location}`);
    return lines.join("\n");
}

function createElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
}

function periodStart() {
    if (view === "day") return current;
    if (view === "week") return mondayOf(current);
    return firstOfMonth(current);
}

function periodTitle(start) {
    if (view === "day") return dayFormat.format(start);
    if (view === "week") return rangeFormat.formatRange(start, addDays(start, 6));
    return monthFormat.format(start);
}

function renderDayHeader(day, today) {
    const header = createElement("div", "day-header");
    header.classList.toggle("today", isSameDay(day, today));
    header.append(
        createElement("span", "day-name", weekdayFormat.format(day)),
        createElement("strong", "day-number", String(day.getDate()))
    );
    return header;
}

// Une graduation par heure, centrée sur son trait : minuit est omis, il serait coupé par l'en-tête
function renderHours() {
    const column = createElement("div", "hours-column");

    for (let hour = 1; hour < 24; hour++) {
        const label = createElement("span", "hour-label", timeFormat.format(new Date(2000, 0, 1, hour)));
        label.style.top = `${hour / 24 * 100}%`;
        column.append(label);
    }

    return column;
}

// Range les rdv du jour en pistes côte à côte pour qu'ils ne se recouvrent pas
// Un groupe regroupe les rdv qui se chevauchent, même par chaîne, et partage la largeur de la colonne
function layoutDay(events, dayStart, dayEnd) {
    // On garde seulement la partie du rdv qui tombe dans ce jour
    const items = events
        .map(event => ({
            event,
            from: Math.max(new Date(event.start).getTime(), dayStart.getTime()),
            to: Math.min(eventEnd(event).getTime(), dayEnd.getTime())
        }))
        .filter(item => item.to > item.from)
        // Le plus long d'abord à début égal : il prend la piste de gauche
        .sort((first, second) => first.from - second.from || second.to - first.to);

    let group = [];
    let laneEnds = [];
    let groupEnd = -Infinity;

    const closeGroup = () => {
        for (const item of group) item.lanes = laneEnds.length;
        group = [];
        laneEnds = [];
    };

    for (const item of items) {
        if (item.from >= groupEnd) closeGroup();

        // Un rdv qui commence quand un autre finit réutilise sa piste
        let lane = laneEnds.findIndex(end => end <= item.from);
        if (lane === -1) lane = laneEnds.length;

        laneEnds[lane] = item.to;
        item.lane = lane;
        group.push(item);
        groupEnd = Math.max(groupEnd, item.to);
    }
    closeGroup();

    return items;
}

// Position dans la colonne en heure murale (0 à 1440 minutes), comme les graduations.
// Un jour de changement d'heure dure 23 h ou 25 h : un calcul en millisecondes décalerait les rdv.
function minuteOfDay(time, dayEnd) {
    if (time >= dayEnd.getTime()) return 24 * 60;
    const date = new Date(time);
    return date.getHours() * 60 + date.getMinutes();
}

// Bloc d'un rdv placé par layoutDay, l'heure affichée reste celle du rdv entier
function renderEvent({ event, from, to, lane, lanes }, dayStart, dayEnd) {
    const start = new Date(event.start);
    const end = eventEnd(event);
    const top = minuteOfDay(from, dayEnd);
    // Au passage à l'heure d'été, un rdv de 1h30 à 3h30 « saute » l'heure manquante : on garde au moins 1 min
    const bottom = Math.max(minuteOfDay(to, dayEnd), top + 1);

    const block = createElement("article", "event");
    // Les occurrences d'une série partagent leur id : on surligne seulement celle choisie
    block.classList.toggle("search-highlight", `${event.id}@${event.start}` === highlightedEventId);
    applyCalendarColor(block, event);
    block.style.top = `${top / (24 * 60) * 100}%`;
    block.style.height = `${(bottom - top) / (24 * 60) * 100}%`;
    block.style.setProperty("--lane", lane);
    block.style.setProperty("--lanes", lanes);
    // Moins de 45 min : pas la place pour deux lignes, le titre puis l'heure de début sur une seule
    // (l'heure de fin reste dans l'infobulle)
    const compact = bottom - top < 45;
    block.classList.toggle("compact", compact);
    block.title = eventTooltip(event);
    block.append(
        createElement("strong", "event-title", displayTitle(event)),
        createElement(
            "span",
            "event-time",
            compact ? timeFormat.format(start) : `${timeFormat.format(start)} – ${timeFormat.format(end)}`
        )
    );
    appendLocation(block, event.location);

    if (canView(event)) {
        block.tabIndex = 0;
        block.classList.toggle("editable", canEdit(event));
        block.addEventListener("click", () => openEventDialog(event));
        block.addEventListener("keydown", (keyEvent) => {
            if (keyEvent.key === "Enter") openEventDialog(event);
        });
    }
    return block;
}

// Place le trait rouge à l'heure actuelle. Au passage à minuit on redessine la grille
function positionNowLine() {
    if (!nowLine || !nowLine.isConnected) return;
    const now = new Date();
    if (!isSameDay(now, nowLineDay)) {
        loadPeriod();
        return;
    }
    const minutes = now.getHours() * 60 + now.getMinutes();
    nowLine.style.top = `${minutes / (24 * 60) * 100}%`;
}

// Heure pile (0-23) sous le pointeur dans une colonne jour
function hourAt(column, clientY) {
    const rect = column.getBoundingClientRect();
    const hour = Math.floor((clientY - rect.top) / rect.height * 24);
    return Math.min(Math.max(hour, 0), 23);
}

// Clic sur un créneau vide : nouveau rdv d'une heure, avec un aperçu au survol
function enableSlotCreation(column, day) {
    const preview = createElement("div", "slot-preview");
    preview.hidden = true;
    preview.style.height = `${1 / 24 * 100}%`;
    column.classList.add("can-add");
    column.append(preview);

    const slotStart = (hour) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour);

    column.addEventListener("mousemove", (mouseEvent) => {
        // Au survol d'un rdv, le clic ouvre sa modification
        if (mouseEvent.target.closest(".event")) {
            preview.hidden = true;
            return;
        }
        const hour = hourAt(column, mouseEvent.clientY);
        preview.style.top = `${hour / 24 * 100}%`;
        preview.textContent = `${timeFormat.format(slotStart(hour))} – ${timeFormat.format(slotStart(hour + 1))}`;
        preview.hidden = false;
    });

    column.addEventListener("mouseleave", () => {
        preview.hidden = true;
    });

    column.addEventListener("click", (clickEvent) => {
        if (clickEvent.target.closest(".event")) return;
        preview.hidden = true;
        openEventDialog(null, slotStart(hourAt(column, clickEvent.clientY)));
    });
}

// Vue jour (1 colonne) et vue semaine (7 colonnes)
function renderTimeGrid(days, events) {
    const today = new Date();
    nowLine = null;

    grid.className = "time-grid";
    grid.style.setProperty("--days", days.length);
    grid.replaceChildren(createElement("div", "corner"));

    for (const day of days) {
        grid.append(renderDayHeader(day, today));
    }

    grid.append(renderHours());

    const columns = days.map((day) => {
        const column = createElement("div", "day-column");
        column.classList.toggle("today", isSameDay(day, today));
        column.classList.toggle("weekend", day.getDay() === 0 || day.getDay() === 6);
        if (canWrite) enableSlotCreation(column, day);
        grid.append(column);
        return column;
    });

    days.forEach((day, index) => {
        const nextDay = addDays(day, 1);
        for (const item of layoutDay(events, day, nextDay)) {
            columns[index].append(renderEvent(item, day, nextDay));
        }
    });

    // Ajouté après les rdv pour être dessiné par-dessus
    const todayIndex = days.findIndex(day => isSameDay(day, today));
    if (todayIndex !== -1) {
        nowLine = createElement("div", "now-line");
        nowLineDay = days[todayIndex];
        columns[todayIndex].append(nowLine);
        positionNowLine();
    }

    // On descend à 7h au premier affichage de la grille (et en revenant de la vue mois),
    // un peu au-dessus pour que la graduation de 7h, centrée sur son trait, ne soit pas coupée
    if (!hasScrolled) {
        const hourHeight = columns[0].offsetHeight / 24;
        scrollArea.scrollTop = SCROLL_TO_HOUR * hourHeight - 12;
        hasScrolled = true;
    }
}

function renderMonthEvent(event, day) {
    const start = new Date(event.start);
    const item = createElement("span", "month-event");
    const label = createElement("span", "month-event-title");
    label.append(
        createElement("span", "month-event-time", start < day ? "(suite)" : timeFormat.format(start)),
        document.createTextNode(` ${displayTitle(event)}`)
    );
    item.append(label);
    appendLocation(item, event.location);
    item.title = eventTooltip(event);
    applyCalendarColor(item, event);

    if (canView(event)) {
        item.classList.toggle("editable", canEdit(event));
        item.addEventListener("click", (clickEvent) => {
            // Sinon le clic ouvre aussi la vue jour de la case
            clickEvent.stopPropagation();
            openEventDialog(event);
        });
    }
    return item;
}

// Les jours du mois précédent/suivant complètent les semaines, en grisé
function renderMonth(firstDay, events) {
    const today = new Date();
    const gridStart = mondayOf(firstDay);
    const nextMonth = new Date(firstDay.getFullYear(), firstDay.getMonth() + 1, 1);
    const weeks = Math.ceil((addDays(nextMonth, -1).getDate() + (firstDay.getDay() + 6) % 7) / 7);

    grid.className = "month-grid";
    grid.style.removeProperty("--days");
    grid.replaceChildren();

    for (let index = 0; index < 7; index++) {
        grid.append(createElement("div", "month-weekday", weekdayFormat.format(addDays(gridStart, index))));
    }

    for (let index = 0; index < weeks * 7; index++) {
        const day = addDays(gridStart, index);
        const inMonth = day.getMonth() === firstDay.getMonth();
        const cell = createElement("button", "month-day");
        cell.type = "button";
        cell.classList.toggle("outside", !inMonth);
        cell.classList.toggle("today", isSameDay(day, today));
        cell.setAttribute("aria-label", dayFormat.format(day));
        cell.append(createElement("span", "month-day-number", String(day.getDate())));

        const dayEvents = eventsOfDay(events, day);
        for (const event of dayEvents.slice(0, MONTH_EVENTS_SHOWN)) {
            cell.append(renderMonthEvent(event, day));
        }
        if (dayEvents.length > MONTH_EVENTS_SHOWN) {
            cell.append(createElement("span", "month-more", `+ ${dayEvents.length - MONTH_EVENTS_SHOWN} autre(s)`));
        }

        cell.addEventListener("click", () => {
            current = day;
            setView("day");
        });
        grid.append(cell);
    }

    scrollArea.scrollTop = 0;
    hasScrolled = false;
}

function render(start, events) {
    if (view === "month") {
        renderMonth(start, events);
    } else {
        const length = view === "day" ? 1 : 7;
        renderTimeGrid(Array.from({ length }, (_, index) => addDays(start, index)), events);
    }
}

async function fetchPeriod(period, date) {
    const params = new URLSearchParams({ date: toDateParam(date), timeZone });
    if (extraCalendars.length > 0) params.set("extra", extraCalendars.map(calendar => calendar.id).join(","));
    const response = await fetch(`/calendars/${encodeURIComponent(calendarId)}/${period}?${params}`, {
        headers: { "Accept": "application/json" }
    });
    return { response, data: await response.json() };
}

function dateInputBoundary(value, inclusiveEnd = false) {
    if (!value) return null;
    const [year, month, day] = value.split("-").map(Number);
    const date = new Date(year, month - 1, day);
    if (inclusiveEnd) date.setDate(date.getDate() + 1);
    return date.toISOString();
}

function hideSearchSuggestions() {
    eventSearchSuggestions.hidden = true;
    eventSearchInput.setAttribute("aria-expanded", "false");
    eventSearchInput.removeAttribute("aria-activedescendant");
    activeSuggestion = -1;
}

function setSearchPanelOpen(open) {
    eventSearchPanel.hidden = !open;
    toggleEventSearchButton.setAttribute("aria-expanded", String(open));
    toggleEventSearchButton.setAttribute(
        "aria-label",
        open ? "Masquer la recherche" : "Ouvrir la recherche"
    );
    eventSearchToggleLabel.textContent = open ? "Masquer" : "Rechercher";

    if (open) {
        eventSearchInput.focus();
    } else {
        hideSearchSuggestions();
    }
}

function renderSearchSuggestions(events) {
    searchResults = events;
    activeSuggestion = -1;
    eventSearchInput.removeAttribute("aria-activedescendant");
    eventSearchSuggestions.replaceChildren();

    events.forEach((event, index) => {
        const option = createElement("li", "event-search-suggestion");
        option.id = `event-search-option-${index}`;
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", "false");
        option.append(
            createElement("span", "event-search-suggestion-title", displayTitle(event)),
            createElement(
                "span",
                "event-search-suggestion-details",
                // Pour une série, la date affichée est celle de l'occurrence trouvée
                `${dayFormat.format(new Date(event.start))} · ${timeFormat.format(new Date(event.start))}`
                    + (event.recurrence ? ` · ${describeRecurrence(event.recurrence).toLowerCase()}` : "")
                    // Résultat d'un agenda affiché en plus : on indique lequel
                    + (extraCalendars.some(calendar => calendar.id === event.calendarId)
                        ? ` · ${extraCalendars.find(calendar => calendar.id === event.calendarId).name}` : "")
            ),
            createElement(
                "span",
                "event-search-suggestion-creator",
                `Créé par : ${event.creatorUsername || "Créateur inconnu"}`
            )
        );
        option.addEventListener("click", () => selectSearchResult(event));
        eventSearchSuggestions.append(option);
    });

    eventSearchSuggestions.hidden = events.length === 0;
    eventSearchInput.setAttribute("aria-expanded", String(events.length > 0));
}

function setActiveSuggestion(index) {
    if (searchResults.length === 0) return;
    activeSuggestion = (index + searchResults.length) % searchResults.length;
    for (const [optionIndex, option] of [...eventSearchSuggestions.children].entries()) {
        const selected = optionIndex === activeSuggestion;
        option.setAttribute("aria-selected", String(selected));
        if (selected) {
            eventSearchInput.setAttribute("aria-activedescendant", option.id);
            option.scrollIntoView({ block: "nearest" });
        }
    }
}

async function searchEvents() {
    const request = ++searchRequest;
    const query = eventSearchInput.value.trim();
    const from = dateInputBoundary(eventSearchFrom.value);
    const to = dateInputBoundary(eventSearchTo.value, true);

    if (!query && !from && !to) {
        eventSearchStatus.textContent = "";
        hideSearchSuggestions();
        return;
    }
    if (query && query.length < 2) {
        eventSearchStatus.textContent = "Saisissez au moins 2 caractères pour rechercher.";
        hideSearchSuggestions();
        return;
    }
    if (from && to && from >= to) {
        eventSearchStatus.textContent = "La date de début doit précéder la date de fin.";
        hideSearchSuggestions();
        return;
    }

    const params = new URLSearchParams();
    if (query) params.set("q", query);
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    // On cherche aussi dans les agendas affichés en plus
    if (extraCalendars.length > 0) params.set("extra", extraCalendars.map(calendar => calendar.id).join(","));

    eventSearchStatus.textContent = "Recherche en cours…";
    try {
        const response = await fetch(
            `/calendars/${encodeURIComponent(calendarId)}/events/search?${params}`,
            { headers: { "Accept": "application/json" } }
        );
        const data = await response.json();
        if (request !== searchRequest) return;
        if (!response.ok) {
            throw new Error(data.error || "La recherche a échoué.");
        }

        renderSearchSuggestions(data.events);
        eventSearchStatus.textContent = data.events.length
            ? data.hasMore ? "Affinez la recherche pour voir d'autres résultats." : `${data.events.length} résultat(s).`
            : "Aucun rendez-vous trouvé.";
    } catch (error) {
        if (request !== searchRequest) return;
        console.error(error);
        hideSearchSuggestions();
        eventSearchStatus.textContent = error.message || "La recherche est indisponible.";
    }
}

function scheduleEventSearch() {
    clearTimeout(searchTimer);
    searchRequest++;
    searchTimer = setTimeout(searchEvents, 250);
}

function selectSearchResult(event) {
    clearTimeout(searchTimer);
    eventSearchInput.value = event.title;
    eventSearchStatus.textContent = "Rendez-vous sélectionné.";
    setSearchPanelOpen(false);
    highlightedEventId = `${event.id}@${event.start}`;
    current = startOfDay(new Date(event.start));
    setView("day");
}

// La grille déborde sur les mois voisins, on demande aussi ses semaines de début et de fin
function monthRequests(firstDay) {
    const lastDay = new Date(firstDay.getFullYear(), firstDay.getMonth() + 1, 0);
    const requests = [fetchPeriod("month", firstDay)];
    if (firstDay.getDay() !== 1) requests.push(fetchPeriod("week", firstDay));
    if (lastDay.getDay() !== 0) requests.push(fetchPeriod("week", lastDay));
    return requests;
}

// Un rdv peut revenir dans plusieurs réponses (le mois et une semaine)
function mergeEvents(results) {
    const events = new Map();
    for (const { data } of results) {
        // Les rdv de l'agenda principal, puis ceux des agendas affichés en plus.
        // Les occurrences d'un rdv répété partagent son id : on les distingue par leur début
        for (const event of [data.events, ...(data.extra ?? []).map(calendar => calendar.events)].flat()) {
            events.set(`${event.id}@${event.start}`, event);
        }
    }

    return [...events.values()].sort((a, b) => new Date(a.start) - new Date(b.start));
}

function setCanWrite(value) {
    canWrite = value;
    addButton.hidden = !value;
    importButton.hidden = !value;
}

// Tous les membres peuvent exporter, y compris les visiteurs :
// le menu « ⋯ » a donc toujours au moins un élément quand l'agenda est accessible.
// Afficher d'autres agendas à côté est aussi ouvert à tous
function setCanExport(value) {
    exportButton.hidden = !value;
    actionsToggle.hidden = !value;
    addExtraCalendarButton.hidden = !value;
}

// Seul le propriétaire voit le bouton pour renommer l'agenda
function setCanRename(value) {
    renameButton.hidden = !value;
}

// Seul le propriétaire gère le partage
function setCanManageSharing(value) {
    manageSharingButton.hidden = !value;
}

function setCanViewHistory(value) {
    historyLink.hidden = !value;
}


function setCanDelete(value) {
    deleteCalendarButton.hidden = !value;
    deleteCalendarSeparator.hidden = !value;
}

/**
 * Retire toutes les actions de la page quand l'agenda n'a pas pu être chargé
 */
function disableCalendarActions() {
    setCanWrite(false);
    setCanExport(false);
    setCanRename(false);
    setCanManageSharing(false);
    setCanViewHistory(false);
    setCanDelete(false);
    calendarRoleBadge.hidden = true;
    shownCalendarsSection.hidden = true;
}

function showCalendar(calendar) {
    calendarName = calendar.name;
    calendarNameLabel.textContent = calendar.name;
    breadcrumbCurrent.textContent = calendar.name;
    mainCalendarName.textContent = calendar.name;
    mainCalendarName.title = calendar.name;
    shownCalendarsSection.hidden = false;
    document.title = calendar.name;
    calendarRoleBadge.textContent = permissionLabels[calendar.permission] ?? calendar.permission;
    calendarRoleBadge.hidden = false;
    setCanRename(calendar.permission === ownerPermission);
    setCanManageSharing(calendar.permission === ownerPermission);
    setCanViewHistory(calendar.permission === ownerPermission);
    setCanDelete(calendar.permission === ownerPermission);
}

async function loadPeriod() {
    const request = ++lastRequest;
    const start = periodStart();
    periodLabel.textContent = periodTitle(start);
    showMessage("");

    try {
        const results = await Promise.all(view === "month" ? monthRequests(start) : [fetchPeriod(view, start)]);
        // Réponse d'une période qu'on a déjà quittée
        if (request !== lastRequest) return;

        const failed = results.find(({ response }) => !response.ok);
        if (failed) {
            disableCalendarActions();
            render(start, []);
            showMessage(errorMessages[failed.response.status] || failed.data.error || "Impossible de charger le calendrier");
            return;
        }
        const { calendar, extra = [] } = results[0].data;
        showCalendar(calendar);
        setCanWrite(writePermissions.has(calendar.permission));
        calendarPermissions.clear();
        calendarPermissions.set(calendar.id, calendar.permission);
        for (const { calendar: other } of extra) calendarPermissions.set(other.id, other.permission);
        // Un agenda en plus qui n'est pas revenu n'est plus accessible (partage retiré, supprimé)
        const kept = extraCalendars.filter(other => calendarPermissions.has(other.id));
        if (kept.length !== extraCalendars.length) {
            extraCalendars = kept;
            renderExtraCalendars();
            showMessage("Un agenda affiché en plus n'est plus accessible : il a été retiré de la vue.");
        }
        setCanExport(true);
        render(start, mergeEvents(results));
    } catch (error) {
        console.error(error);
        if (request !== lastRequest) return;
        disableCalendarActions();
        render(start, []);
        showMessage("Le serveur est inaccessible, réessayez plus tard");
    }
}

function setView(nextView) {
    view = nextView;
    for (const button of viewButtons) {
        button.setAttribute("aria-pressed", String(button.dataset.view === view));
    }
    loadPeriod();
}

// Format attendu par un input datetime-local : AAAA-MM-JJTHH:MM, en heure locale
function toInputValue(date) {
    const hours = String(date.getHours()).padStart(2, "0");
    const minutes = String(date.getMinutes()).padStart(2, "0");
    return `${toDateParam(date)}T${hours}:${minutes}`;
}

// new Date(année, mois, jour, h, min) garde l'heure saisie comme une heure locale
function fromInputValue(value) {
    const [date, time] = value.split("T");
    const [year, month, day] = date.split("-").map(Number);
    const [hours, minutes] = time.split(":").map(Number);
    return new Date(year, month - 1, day, hours, minutes);
}

// start : début proposé pour un nouveau rdv (créneau cliqué), sinon 9h le jour affiché
function openEventDialog(event = null, start = null) {
    editedEvent = event;
    eventForm.reset();
    const editable = event ? canEdit(event) : canWrite;
    eventFormMessage.textContent = "";
    eventDialogTitle.textContent = event ? (editable ? "Modifier le rendez-vous" : "Consulter le rendez-vous") : "Nouveau rendez-vous";
    submitButton.textContent = event ? "Enregistrer" : "Ajouter";
    submitButton.hidden = event ? !editable : false;
    deleteButton.hidden = !event || !editable;
    eventForm.querySelectorAll("input, select, textarea").forEach(field => {
        field.disabled = event ? !editable : false;
    });
    document.querySelector("#event-cancel").textContent = editable ? "Annuler" : "Fermer";
    // Sur un rdv répété, on choisit de modifier cette occurrence (par défaut) ou toute la série
    editScope.hidden = !event?.recurrence || !editable;

    const fields = eventForm.elements;
    fields.frequency.value = event?.recurrence?.frequency ?? "";
    fields.interval.value = event?.recurrence?.interval ?? 1;
    fields.until.value = event?.recurrence?.until ?? "";
    updateRecurrenceFields();

    if (event) {
        fields.title.value = event.title;
        fields.start.value = toInputValue(new Date(event.start));
        fields.end.value = toInputValue(eventEnd(event));
        fields.description.value = event.description ?? "";
        fields.location.value = event.location ?? "";
        // Un rappel absent de la liste serait effacé en enregistrant
        if (event.reminderTime !== null && !fields.reminderTime.querySelector(`option[value="${event.reminderTime}"]`)) {
            fields.reminderTime.add(new Option(`${event.reminderTime} minutes avant`, event.reminderTime));
        }
        fields.reminderTime.value = event.reminderTime ?? "";
    } else {
        const begin = start ? new Date(start) : new Date(current);
        if (!start) begin.setHours(9, 0, 0, 0);
        fields.start.value = toInputValue(begin);
        fields.end.value = toInputValue(new Date(begin.getTime() + 60 * 60 * 1000));
    }

    eventDialog.showModal();
    fields.title.focus();
}

// Vrai si on modifie une seule occurrence d'un rdv répété
function editingSingleOccurrence() {
    return Boolean(editedEvent?.recurrence) && eventForm.elements.scope.value === "occurrence";
}

// Affiche l'intervalle et la date de fin seulement quand le rdv se répète.
// Une occurrence modifiée seule devient un rdv à part : elle n'a pas de répétition à choisir.
function updateRecurrenceFields() {
    const fields = eventForm.elements;
    const frequency = fields.frequency.value;
    const single = editingSingleOccurrence();
    frequencyField.hidden = single;
    recurrenceOptions.hidden = single || !frequency;
    if (single || !frequency) return;

    const interval = Number(fields.interval.value);
    intervalPrefix.textContent = frequency === "semaine" ? "Toutes les" : "Tous les";
    intervalUnit.textContent = recurrenceUnits[frequency][interval > 1 ? 1 : 0];
}

// Répétition à envoyer au serveur, ou une chaîne d'erreur
function readRecurrence(form) {
    const frequency = form.get("frequency");
    if (!frequency) return null;

    const interval = Number(form.get("interval"));
    if (!Number.isInteger(interval) || interval < 1 || interval > 999) {
        return "L'intervalle doit être un nombre entier entre 1 et 999";
    }
    return {
        frequency,
        interval,
        until: form.get("until") || null,
        // Une série garde son fuseau ; une nouvelle prend celui du navigateur
        timeZone: editedEvent?.recurrence?.timeZone ?? timeZone
    };
}

// Si on décale le début après la fin, la fin suit avec une heure d'écart
function keepEndAfterStart() {
    const fields = eventForm.elements;
    if (!fields.start.value || !fields.end.value) return;

    const start = fromInputValue(fields.start.value);
    if (fromInputValue(fields.end.value) <= start) {
        fields.end.value = toInputValue(new Date(start.getTime() + 60 * 60 * 1000));
    }
}

async function submitEvent(submit) {
    submit.preventDefault();
    const form = new FormData(eventForm);
    const title = form.get("title").trim();
    eventFormMessage.textContent = "";

    if (!title || !form.get("start") || !form.get("end")) {
        eventFormMessage.textContent = "Le titre, le début et la fin sont obligatoires";
        return;
    }

    const start = fromInputValue(form.get("start"));
    const end = fromInputValue(form.get("end"));
    if (end <= start) {
        eventFormMessage.textContent = "La fin doit être après le début";
        return;
    }

    const fields = {
        start: start.toISOString(),
        duration: (end - start) / 60000,
        title,
        description: form.get("description").trim() || null,
        location: form.get("location").trim() || null,
        reminderTime: form.get("reminderTime") ? Number(form.get("reminderTime")) : null
    };
    // Un rdv modifié l'est dans son propre agenda (il peut venir d'un agenda affiché en plus)
    const eventsUrl = `/calendars/${encodeURIComponent(editedEvent?.calendarId ?? calendarId)}/events`;
    let url = eventsUrl;
    let body = fields;

    if (editingSingleOccurrence()) {
        // L'occurrence est retirée de la série et remplacée par un rdv séparé
        url = `${eventsUrl}/${editedEvent.id}/occurrences/${encodeURIComponent(editedEvent.start)}`;
    } else {
        const recurrence = readRecurrence(form);
        if (typeof recurrence === "string") {
            eventFormMessage.textContent = recurrence;
            return;
        }

        // Toute la série devient un rdv unique : les autres occurrences vont disparaître
        if (editedEvent?.recurrence && !recurrence
            && !confirm("Ce rendez-vous ne se répétera plus : toutes les autres occurrences seront supprimées. Continuer ?")) {
            return;
        }
        if (editedEvent) url = `${eventsUrl}/${editedEvent.id}`;
        body = { ...fields, recurrence };
        // Toute la série est modifiée depuis cette occurrence : le serveur décale la série comme
        // l'occurrence, en heure locale (un écart en millisecondes se tromperait d'une heure si un
        // changement d'heure les sépare). Si la répétition est retirée, le rdv garde la date choisie.
        if (editedEvent?.seriesStart && recurrence) body.occurrenceStart = editedEvent.start;
    }

    submitButton.disabled = true;
    try {
        const response = await fetch(url, {
            method: editedEvent ? "PATCH" : "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify(body)
        });
        const data = await response.json();

        if (!response.ok) {
            eventFormMessage.textContent = data.error || "Le rendez-vous n'a pas pu être enregistré";
            return;
        }

        eventDialog.close();
        current = startOfDay(start);
        loadPeriod();
    } catch (error) {
        console.error(error);
        eventFormMessage.textContent = "Le serveur est inaccessible, réessayez plus tard";
    } finally {
        submitButton.disabled = false;
    }
}

async function deleteEvent() {
    if (editedEvent.recurrence) {
        openDeleteRecurringDialog();
        return;
    }
    if (!confirm(`Supprimer « ${editedEvent.title} » ?`)) return;

    deleteButton.disabled = true;
    try {
        const response = await fetch(`/calendars/${encodeURIComponent(editedEvent.calendarId)}/events/${editedEvent.id}`, {
            method: "DELETE",
            headers: { "Accept": "application/json" }
        });

        // 204 : pas de corps à lire
        if (!response.ok) {
            const data = await response.json();
            eventFormMessage.textContent = data.error || "Le rendez-vous n'a pas pu être supprimé";
            return;
        }

        eventDialog.close();
        loadPeriod();
    } catch (error) {
        console.error(error);
        eventFormMessage.textContent = "Le serveur est inaccessible, réessayez plus tard";
    } finally {
        deleteButton.disabled = false;
    }
}

// Date (YYYY-MM-DD) de la veille d'un instant, dans le fuseau de la série
function dayBefore(instant, zone) {
    const local = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" })
        .format(new Date(instant));
    const [year, month, day] = local.split("-").map(Number);
    return new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);
}

function openDeleteRecurringDialog() {
    deleteRecurringMessage.textContent = "";
    deleteRecurringText.textContent = `« ${editedEvent.title} » se répète (${describeRecurrence(editedEvent.recurrence).toLowerCase()}).`;
    // Sur la première occurrence, « celle-ci et les suivantes » revient à toute la série
    deleteFollowingButton.hidden = editedEvent.start === editedEvent.seriesStart;
    deleteRecurringDialog.showModal();
}

// scope : "occurrence" (celle-ci seulement), "following" (celle-ci et les suivantes : la série
// s'arrête la veille) ou "series" (toute la série)
async function deleteRecurring(scope) {
    const buttons = [deleteOccurrenceButton, deleteFollowingButton, deleteSeriesButton];
    for (const button of buttons) button.disabled = true;
    deleteRecurringMessage.textContent = "";

    const url = `/calendars/${encodeURIComponent(editedEvent.calendarId)}/events/${editedEvent.id}`;
    const requests = {
        occurrence: () => [
            `${url}/occurrences/${encodeURIComponent(editedEvent.start)}`,
            { method: "DELETE", headers: { "Accept": "application/json" } }
        ],
        following: () => [url, {
            method: "PATCH",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({
                recurrence: { ...editedEvent.recurrence, until: dayBefore(editedEvent.start, editedEvent.recurrence.timeZone) }
            })
        }],
        series: () => [url, { method: "DELETE", headers: { "Accept": "application/json" } }]
    };

    try {
        const response = await fetch(...requests[scope]());
        // DELETE réussi : 204 sans corps
        if (!response.ok) {
            const data = await response.json();
            deleteRecurringMessage.textContent = data.error || "Le rendez-vous n'a pas pu être supprimé";
            return;
        }

        deleteRecurringDialog.close();
        eventDialog.close();
        loadPeriod();
    } catch (error) {
        console.error(error);
        deleteRecurringMessage.textContent = "Le serveur est inaccessible, réessayez plus tard";
    } finally {
        for (const button of buttons) button.disabled = false;
    }
}

function openRenameDialog() {
    renameForm.reset();
    renameFormMessage.textContent = "";
    const field = renameForm.elements.name;
    field.value = calendarName;

    renameDialog.showModal();
    field.focus();
    field.select();
}

async function submitRename(submit) {
    submit.preventDefault();
    const name = new FormData(renameForm).get("name").trim();
    renameFormMessage.textContent = "";

    if (!name) {
        renameFormMessage.textContent = "Le nom de l'agenda est obligatoire";
        return;
    }

    // Rien à enregistrer si le nom n'a pas changé
    if (name === calendarName) {
        renameDialog.close();
        return;
    }

    renameSubmitButton.disabled = true;
    try {
        const response = await fetch(`/calendars/${encodeURIComponent(calendarId)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({ name })
        });
        const data = await response.json();

        if (!response.ok) {
            renameFormMessage.textContent = data.error || "L'agenda n'a pas pu être renommé";
            return;
        }

        // On affiche le nom renvoyé par le serveur, c'est celui qui est enregistré
        showCalendar(data);
        renameDialog.close();
    } catch (error) {
        console.error(error);
        renameFormMessage.textContent = "Le serveur est inaccessible, réessayez plus tard";
    } finally {
        renameSubmitButton.disabled = false;
    }
}

function membersUrl(username = "") {
    const base = `/calendars/${encodeURIComponent(calendarId)}/members`;
    return username ? `${base}/${encodeURIComponent(username)}` : base;
}

function showShareMessage(text, isError = true) {
    shareMessage.textContent = text;
    shareMessage.dataset.type = isError ? "error" : "success";
}

// Une ligne par membre : le propriétaire est affiché sans contrôle, les autres ont un choix de droit et « Retirer »
function renderMember(member) {
    const item = createElement("li", "share-member");
    const name = createElement("span", "share-member-name", member.username);
    item.append(name);

    if (member.permission === ownerPermission) {
        item.append(createElement("span", "share-member-owner", permissionLabels.proprietaire));
        return item;
    }

    const select = document.createElement("select");
    select.setAttribute("aria-label", `Droit de ${member.username}`);
    for (const permission of ["editeur", "visiteur"]) {
        const option = new Option(permissionLabels[permission], permission, false, permission === member.permission);
        select.append(option);
    }
    select.addEventListener("change", () => updateMember(member, select));

    const remove = createElement("button", "button-secondary share-member-remove", "Retirer");
    remove.type = "button";
    remove.setAttribute("aria-label", `Retirer ${member.username}`);
    remove.addEventListener("click", () => removeMember(member, remove));

    item.append(select, remove);
    return item;
}

async function loadMembers() {
    const response = await fetch(membersUrl(), { headers: { "Accept": "application/json" } });
    const data = await response.json();
    if (!response.ok) {
        throw new Error(data.error || "Impossible de charger les membres");
    }

    shareMembersList.replaceChildren(...data.map(renderMember));
    // Le propriétaire est toujours dans la liste : un seul membre veut dire « pas encore partagé »
    if (data.length <= 1) {
        shareMembersList.append(createElement("li", "share-empty", "L'agenda n'est partagé avec personne."));
    }
}

async function openShareDialog() {
    shareForm.reset();
    showShareMessage("");
    shareMembersList.replaceChildren();
    shareDialog.showModal();
    shareForm.elements.username.focus();

    try {
        await loadMembers();
    } catch (error) {
        console.error(error);
        showShareMessage(error.message || "Le serveur est inaccessible, réessayez plus tard");
    }
}

async function submitShare(submit) {
    submit.preventDefault();
    const form = new FormData(shareForm);
    const username = form.get("username").trim();
    const permission = form.get("permission");
    showShareMessage("");

    if (!username) {
        showShareMessage("Indiquez le nom d'un utilisateur");
        return;
    }

    shareSubmitButton.disabled = true;
    try {
        const url = `/calendars/${encodeURIComponent(calendarId)}/addUser/${encodeURIComponent(username)}/${permission}`;
        const response = await fetch(url, { method: "POST", headers: { "Accept": "application/json" } });
        const data = await response.json();

        if (!response.ok) {
            showShareMessage(data.error || "La personne n'a pas pu être ajoutée");
            return;
        }

        shareForm.elements.username.value = "";
        await loadMembers();
        showShareMessage(`${username} a été ajouté en ${permissionLabels[permission].toLowerCase()}.`, false);
    } catch (error) {
        console.error(error);
        showShareMessage(error.message || "Le serveur est inaccessible, réessayez plus tard");
    } finally {
        shareSubmitButton.disabled = false;
    }
}

// Un rdv est modifiable si l'utilisateur peut écrire dans l'agenda d'où il vient
function canEdit(event) {
    return writePermissions.has(calendarPermissions.get(event.calendarId));
}

// Un rdv est consultable si l'utilisateur a au moins le droit visiteur sur son agenda
function canView(event) {
    return readPermissions.has(calendarPermissions.get(event.calendarId));
}

// La couleur est choisie à l'ajout et reste la même tant que l'agenda est affiché
function extraColor(id) {
    return extraCalendars.find(calendar => calendar.id === id)?.color ?? null;
}

function nextExtraColor() {
    const used = new Set(extraCalendars.map(calendar => calendar.color));
    return EXTRA_COLORS.find(color => !used.has(color)) ?? EXTRA_COLORS[extraCalendars.length % EXTRA_COLORS.length];
}

// Les rdv d'un agenda en plus prennent sa couleur (bordure et fond teinté, voir --event-color) ;
// ceux de l'agenda principal gardent la couleur par défaut (--calendar-main)
function applyCalendarColor(element, event) {
    const color = extraColor(event.calendarId);
    if (color) element.style.setProperty("--event-color", color);
}

// Liste « Agendas affichés » de la barre latérale : l'agenda principal, puis ceux en plus avec leur croix
function renderExtraCalendars() {
    shownCalendarsList.replaceChildren(mainCalendarItem, ...extraCalendars.map(calendar => {
        const item = createElement("li", "shown-calendar");

        const swatch = createElement("span", "calendar-swatch");
        swatch.style.setProperty("--calendar-color", extraColor(calendar.id));
        swatch.setAttribute("aria-hidden", "true");

        const name = createElement("span", "shown-calendar-name", calendar.name);
        name.title = calendar.name;

        const remove = createElement("button", "shown-calendar-remove");
        remove.type = "button";
        remove.title = "Ne plus afficher";
        remove.setAttribute("aria-label", `Ne plus afficher l'agenda ${calendar.name}`);
        remove.textContent = "✕";
        remove.addEventListener("click", () => {
            extraCalendars = extraCalendars.filter(other => other.id !== calendar.id);
            renderExtraCalendars();
            // La ligne disparaît : le focus revient sur le bouton d'ajout plutôt que sur la page
            addExtraCalendarButton.focus();
            loadPeriod();
        });

        item.append(swatch, name, remove);
        return item;
    }));
}

// Propose les agendas accessibles qui ne sont pas déjà affichés (GET /calendars)
async function openAddCalendarDialog() {
    addExtraCalendarForm.reset();
    addExtraCalendarMessage.textContent = "";
    addExtraCalendarList.replaceChildren();
    addExtraCalendarSubmitButton.disabled = true;
    addExtraCalendarDialog.showModal();

    try {
        const response = await fetch("/calendars", { headers: { "Accept": "application/json" } });
        const data = await response.json();
        if (!response.ok) {
            addExtraCalendarMessage.textContent = data.error || "Impossible de charger vos agendas";
            return;
        }

        const shown = new Set([Number(calendarId), ...extraCalendars.map(calendar => calendar.id)]);
        const available = data.filter(calendar => !shown.has(calendar.id));
        if (available.length === 0) {
            addExtraCalendarMessage.textContent = "Tous vos agendas sont déjà affichés.";
            return;
        }
        for (const calendar of available) {
            const option = new Option(calendar.name, calendar.id);
            option.dataset.permission = calendar.permission;
            addExtraCalendarList.add(option);
        }
        addExtraCalendarSubmitButton.disabled = false;
    } catch (error) {
        console.error(error);
        addExtraCalendarMessage.textContent = "Le serveur est inaccessible, réessayez plus tard";
    }
}

function submitAddCalendar(submit) {
    submit.preventDefault();
    const option = addExtraCalendarList.selectedOptions[0];
    if (!option) {
        addExtraCalendarMessage.textContent = "Choisissez un agenda";
        return;
    }

    extraCalendars.push({
        id: Number(option.value),
        name: option.textContent,
        permission: option.dataset.permission,
        color: nextExtraColor()
    });
    renderExtraCalendars();
    addExtraCalendarDialog.close();
    loadPeriod();
}

async function updateMember(member, select) {
    const permission = select.value;
    showShareMessage("");
    select.disabled = true;
    try {
        const response = await fetch(membersUrl(member.username), {
            method: "PATCH",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({ permission })
        });
        const data = await response.json();

        if (!response.ok) {
            // On remet l'ancien droit, puisque le changement n'a pas été enregistré
            select.value = member.permission;
            showShareMessage(data.error || "Le droit n'a pas pu être modifié");
            return;
        }

        member.permission = data.permission;
        showShareMessage(`${member.username} est maintenant ${permissionLabels[data.permission].toLowerCase()}.`, false);
    } catch (error) {
        console.error(error);
        select.value = member.permission;
        showShareMessage("Le serveur est inaccessible, réessayez plus tard");
    } finally {
        select.disabled = false;
    }
}

async function removeMember(member, button) {
    if (!confirm(`Retirer l'accès de ${member.username} à cet agenda ?`)) return;

    showShareMessage("");
    button.disabled = true;
    try {
        const response = await fetch(membersUrl(member.username), {
            method: "DELETE",
            headers: { "Accept": "application/json" }
        });

        // 204 : pas de corps à lire
        if (!response.ok) {
            const data = await response.json();
            showShareMessage(data.error || "La personne n'a pas pu être retirée");
            button.disabled = false;
            return;
        }

        await loadMembers();
        showShareMessage(`${member.username} n'a plus accès à l'agenda.`, false);
    } catch (error) {
        console.error(error);
        showShareMessage("Le serveur est inaccessible, réessayez plus tard");
        button.disabled = false;
    }
}

// On passe par fetch pour pouvoir afficher l'erreur dans la page si l'export échoue
async function exportIcs() {
    exportButton.disabled = true;
    showMessage("");
    try {
        const response = await fetch(`/calendars/${encodeURIComponent(calendarId)}/ics`);
        if (!response.ok) {
            const data = await response.json();
            showMessage(data.error || "L'export a échoué");
            return;
        }

        const link = document.createElement("a");
        link.href = URL.createObjectURL(await response.blob());
        link.download = `${calendarName || "agenda"}.ics`;
        link.click();
        URL.revokeObjectURL(link.href);
    } catch (error) {
        console.error(error);
        showMessage("Le serveur est inaccessible, réessayez plus tard");
    } finally {
        exportButton.disabled = false;
    }
}

function importSummary({ imported, duplicates, skipped, simplified }) {
    const parts = [`${imported} rendez-vous importé${imported > 1 ? "s" : ""}`];
    if (duplicates) parts.push(`${duplicates} déjà présent${duplicates > 1 ? "s" : ""}`);
    if (skipped) parts.push(`${skipped} ignoré${skipped > 1 ? "s" : ""} (invalide${skipped > 1 ? "s" : ""})`);
    // Répétitions trop complexes (plusieurs jours par semaine, exceptions...) : voir server/ics/ics.js
    if (simplified) parts.push(`${simplified} répétition${simplified > 1 ? "s" : ""} simplifiée${simplified > 1 ? "s" : ""}`);
    return `${parts.join(", ")}.`;
}

async function importIcs() {
    const file = importFileInput.files[0];
    // On vide le champ pour pouvoir réimporter le même fichier ensuite
    importFileInput.value = "";
    if (!file) return;

    importButton.disabled = true;
    showMessage("");
    try {
        const params = new URLSearchParams({ timeZone });
        const response = await fetch(`/calendars/${encodeURIComponent(calendarId)}/ics?${params}`, {
            method: "POST",
            headers: { "Content-Type": "text/calendar", "Accept": "application/json" },
            body: await file.text()
        });
        const data = await response.json();

        if (!response.ok) {
            showMessage(data.error || "L'import a échoué");
            return;
        }

        await loadPeriod();
        showMessage(importSummary(data), false);
    } catch (error) {
        console.error(error);
        showMessage("Le serveur est inaccessible, réessayez plus tard");
    } finally {
        importButton.disabled = false;
    }
}

async function deleteCalendar() {
    const confirmed = confirm(
        `Supprimer l'agenda « ${calendarName} » ?\n\n`
        + "Ses rendez-vous et ses partages seront supprimés pour tout le monde. Cette action est irréversible."
    );
    if (!confirmed) return;

    deleteCalendarButton.disabled = true;
    showMessage("");
    try {
        const response = await fetch(`/calendars/${encodeURIComponent(calendarId)}`, {
            method: "DELETE",
            headers: { "Accept": "application/json" }
        });

        // 204 : pas de corps à lire
        if (!response.ok) {
            const data = await response.json();
            showMessage(data.error || "L'agenda n'a pas pu être supprimé");
            return;
        }

        window.location.assign("/");
    } catch (error) {
        console.error(error);
        showMessage("Le serveur est inaccessible, réessayez plus tard");
    } finally {
        deleteCalendarButton.disabled = false;
    }
}

/**
 * Affiche l'utilisateur connecté dans l'en-tête, avec le bouton de déconnexion.
 * Sans session, l'en-tête reste vide : le message d'erreur de l'agenda suffit
 */
async function loadCurrentUser() {
    try {
        const response = await fetch("/users/me", { headers: { "Accept": "application/json" } });
        if (!response.ok) return;

        const { user } = await response.json();
        currentUserName.textContent = user.username;
        currentUserAvatar.textContent = user.username.charAt(0);
        currentUser.title = `Connecté en tant que ${user.username}`;
        currentUser.hidden = false;
        logoutButton.hidden = false;
    } catch (error) {
        console.error(error);
    }
}

/**
 * Ferme la session puis renvoie vers l'accueil
 */
async function logout() {
    logoutButton.disabled = true;
    try {
        const response = await fetch("/users/logout", { method: "POST" });
        if (!response.ok) {
            throw new Error("La déconnexion a échoué");
        }
        window.location.assign("/");
    } catch (error) {
        console.error(error);
        showMessage("La déconnexion a échoué, réessayez plus tard");
        logoutButton.disabled = false;
    }
}

function move(step) {
    if (view === "day") current = addDays(current, step);
    if (view === "week") current = addDays(current, 7 * step);
    if (view === "month") current = new Date(current.getFullYear(), current.getMonth() + step, 1);
    loadPeriod();
}

for (const button of viewButtons) {
    button.addEventListener("click", () => setView(button.dataset.view));
}

toggleEventSearchButton.addEventListener("click", () => {
    setSearchPanelOpen(eventSearchPanel.hidden);
});
eventSearchInput.addEventListener("input", scheduleEventSearch);
eventSearchFrom.addEventListener("change", scheduleEventSearch);
eventSearchTo.addEventListener("change", scheduleEventSearch);
eventSearchInput.addEventListener("keydown", (keyEvent) => {
    if (keyEvent.key === "ArrowDown" && !eventSearchSuggestions.hidden) {
        keyEvent.preventDefault();
        setActiveSuggestion(activeSuggestion + 1);
    } else if (keyEvent.key === "ArrowUp" && !eventSearchSuggestions.hidden) {
        keyEvent.preventDefault();
        setActiveSuggestion(activeSuggestion < 0 ? searchResults.length - 1 : activeSuggestion - 1);
    } else if (keyEvent.key === "Enter" && activeSuggestion >= 0) {
        keyEvent.preventDefault();
        selectSearchResult(searchResults[activeSuggestion]);
    } else if (keyEvent.key === "Escape") {
        hideSearchSuggestions();
    }
});
clearEventSearchButton.addEventListener("click", () => {
    clearTimeout(searchTimer);
    searchRequest++;
    eventSearchInput.value = "";
    eventSearchFrom.value = "";
    eventSearchTo.value = "";
    eventSearchStatus.textContent = "";
    hideSearchSuggestions();
});
document.addEventListener("click", (clickEvent) => {
    if (!clickEvent.target.closest(".calendar-search")) hideSearchSuggestions();
});

addButton.addEventListener("click", () => openEventDialog());
eventForm.addEventListener("submit", submitEvent);
eventForm.elements.start.addEventListener("change", keepEndAfterStart);
eventForm.elements.frequency.addEventListener("change", updateRecurrenceFields);
eventForm.elements.interval.addEventListener("input", updateRecurrenceFields);
deleteOccurrenceButton.addEventListener("click", () => deleteRecurring("occurrence"));
deleteFollowingButton.addEventListener("click", () => deleteRecurring("following"));
deleteSeriesButton.addEventListener("click", () => deleteRecurring("series"));
for (const radio of eventForm.elements.scope) radio.addEventListener("change", updateRecurrenceFields);
document.querySelector("#delete-recurring-cancel").addEventListener("click", () => deleteRecurringDialog.close());
deleteButton.addEventListener("click", deleteEvent);
document.querySelector("#event-cancel").addEventListener("click", () => eventDialog.close());

renameButton.addEventListener("click", openRenameDialog);
renameForm.addEventListener("submit", submitRename);
document.querySelector("#rename-cancel").addEventListener("click", () => renameDialog.close());

exportButton.addEventListener("click", exportIcs);
importButton.addEventListener("click", () => importFileInput.click());
addExtraCalendarButton.addEventListener("click", () => openAddCalendarDialog())
document.querySelector("#add-extra-calendar-cancel").addEventListener("click", () => addExtraCalendarDialog.close());
addExtraCalendarForm.addEventListener("submit", submitAddCalendar)
importFileInput.addEventListener("change", importIcs);

deleteCalendarButton.addEventListener("click", deleteCalendar);

manageSharingButton.addEventListener("click", openShareDialog);
shareForm.addEventListener("submit", submitShare);
document.querySelector("#share-close").addEventListener("click", () => shareDialog.close());

document.querySelector("#previous-period").addEventListener("click", () => move(-1));
document.querySelector("#next-period").addEventListener("click", () => move(1));

document.querySelector("#current-period").addEventListener("click", () => {
    current = startOfDay(new Date());
    loadPeriod();
});

logoutButton.addEventListener("click", logout);

setInterval(positionNowLine, NOW_LINE_REFRESH);
loadCurrentUser();
loadPeriod();