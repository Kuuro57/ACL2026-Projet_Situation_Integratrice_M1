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
const calendarNameLabel = document.querySelector("#calendar-name");
const renameButton = document.querySelector("#rename-calendar");
const renameDialog = document.querySelector("#rename-dialog");
const renameForm = document.querySelector("#rename-form");
const renameFormMessage = document.querySelector("#rename-form-message");
const renameSubmitButton = document.querySelector("#rename-submit");
const manageSharingButton = document.querySelector("#manage-sharing");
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
const addExtraCalendarDialog = document.querySelector("#add-extra-calendar-dialog");
const addExtraCalendarForm = document.querySelector("#add-extra-calendar-form");
const addExtraCalendarSubmitButton = document.querySelector("#add-extra-calendar-submit");
const addExtraCalendarList = document.querySelector("#add-extra-calendar-list");
const addExtraCalendarMessage = document.querySelector("#add-extra-calendar-form-message");
const addExtraCalendarButton = document.querySelector("#add-extra-calendar-button");
const extraCalendarView = document.querySelector("#extra-calendars");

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
const ownerPermission = "proprietaire";
const writePermissions = new Set([ownerPermission, "editeur"]);

let view = "week";
let current = startOfDay(new Date());
let lastRequest = 0;
let hasScrolled = false;
let canWrite = false;
let editedEvent = null;
let calendarName = "";
let nowLine = null;
let nowLineDay = null;

let extraCalendars = []
let availableCalendars = []
let colors = {}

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

function renderHours() {
    const column = createElement("div", "hours-column");

    for (let hour = 0; hour < 24; hour += 2) {
        const label = createElement("span", "hour-label", `${String(hour).padStart(2, "0")} h`);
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

// Bloc d'un rdv placé par layoutDay, l'heure affichée reste celle du rdv entier
function renderEvent({ event, from, to, lane, lanes }, dayStart, dayEnd) {
    const start = new Date(event.start);
    const end = eventEnd(event);

    const block = createElement("article", "event");
    if (!colors[event.calendarId]){
        colors[event.calendarId] = getRandomColor()
    }
    block.style.borderColor = colors[event.calendarId]
    block.style.top = `${(from - dayStart) / (dayEnd - dayStart) * 100}%`;
    block.style.height = `${(to - from) / (dayEnd - dayStart) * 100}%`;
    block.style.setProperty("--lane", lane);
    block.style.setProperty("--lanes", lanes);
    block.title = event.description ? `${event.title}\n${event.description}` : event.title;
    block.append(
        createElement("strong", "event-title", event.title),
        createElement("span", "event-time", `${timeFormat.format(start)} – ${timeFormat.format(end)}`)
    );

    if (canWrite) {
        block.tabIndex = 0;
        block.classList.add("editable");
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

    // On descend à 7h au premier affichage de la grille (et en revenant de la vue mois)
    if (!hasScrolled) {
        const hourHeight = columns[0].offsetHeight / 24;
        scrollArea.scrollTop = SCROLL_TO_HOUR * hourHeight;
        hasScrolled = true;
    }
}

function renderMonthEvent(event, day) {
    const start = new Date(event.start);
    const item = createElement("span", "month-event");
    item.textContent = `${start < day ? "(suite)" : timeFormat.format(start)} ${event.title}`;
    item.title = event.description ? `${event.title}\n${event.description}` : event.title;

    if (canWrite) {
        item.classList.add("editable");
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
    let response = await fetch(`/calendars/get/${encodeURIComponent(calendarId)}/${period}?${params}`, {
        method : "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({
            extraCalendars: extraCalendars
        })
    });
    return { response, data: await response.json() };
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
    for( const result of results) {
        
    
        for (const calendar of result.data) {
            for (const event of calendar.events) {
                events.set(event.id, event);
            }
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
// le menu « Actions » a donc toujours au moins un élément quand l'agenda est accessible
function setCanExport(value) {
    exportButton.hidden = !value;
    actionsToggle.hidden = !value;
}

// Seul le propriétaire voit le bouton pour renommer l'agenda
function setCanRename(value) {
    renameButton.hidden = !value;
}

// Seul le propriétaire gère le partage
function setCanManageSharing(value) {
    manageSharingButton.hidden = !value;
}

function setCanDelete(value) {
    deleteCalendarButton.hidden = !value;
    deleteCalendarSeparator.hidden = !value;
}

function showCalendar(calendar) {
    calendarName = calendar.name;
    calendarNameLabel.textContent = calendar.name;
    document.title = calendar.name;
    setCanRename(calendar.permission === ownerPermission);
    setCanManageSharing(calendar.permission === ownerPermission);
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
            setCanWrite(false);
            setCanExport(false);
            setCanRename(false);
            setCanManageSharing(false);
            setCanDelete(false);
            render(start, []);
            showMessage(errorMessages[failed.response.status] || failed.data.error || "Impossible de charger le calendrier");
            return;
        }
        showCalendar(results[0].data[0].calendar);
        setCanWrite(writePermissions.has(results[0].data[0].calendar.permission));
        setCanExport(true);
        render(start, mergeEvents(results));
    } catch (error) {
        console.error(error);
        if (request !== lastRequest) return;
        setCanWrite(false);
        setCanExport(false);
        setCanRename(false);
        setCanManageSharing(false);
        setCanDelete(false);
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
    eventFormMessage.textContent = "";
    eventDialogTitle.textContent = event ? "Modifier le rendez-vous" : "Nouveau rendez-vous";
    submitButton.textContent = event ? "Enregistrer" : "Ajouter";
    deleteButton.hidden = !event;

    const fields = eventForm.elements;
    if (event) {
        fields.title.value = event.title;
        fields.start.value = toInputValue(new Date(event.start));
        fields.end.value = toInputValue(eventEnd(event));
        fields.description.value = event.description ?? "";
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

    const url = editedEvent
        ? `/calendars/${encodeURIComponent(calendarId)}/events/${editedEvent.id}`
        : `/calendars/${encodeURIComponent(calendarId)}/events`;

    submitButton.disabled = true;
    try {
        const response = await fetch(url, {
            method: editedEvent ? "PATCH" : "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({
                start: start.toISOString(),
                duration: (end - start) / 60000,
                title,
                description: form.get("description").trim() || null,
                reminderTime: form.get("reminderTime") ? Number(form.get("reminderTime")) : null
            })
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
    if (!confirm(`Supprimer « ${editedEvent.title} » ?`)) return;

    deleteButton.disabled = true;
    try {
        const response = await fetch(`/calendars/${encodeURIComponent(calendarId)}/events/${editedEvent.id}`, {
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

const permissionLabels = {
    proprietaire: "Propriétaire",
    editeur: "Éditeur",
    visiteur: "Visiteur"
};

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

async function openAddCalendarDialog() {
    addExtraCalendarForm.reset();
    addExtraCalendarMessage.textContent = "";

    while (addExtraCalendarList.children.length > 0) {
        addExtraCalendarList.removeChild(addExtraCalendarList.children[0])
    }

    try {
        const url = `/calendars/allowed`;
        const response = await fetch(url, { method: "GET", headers: { "Accept": "application/json" } });
        const data = await response.json();

        if (!response.ok) {
            showShareMessage(data.error || "Erreur lors de la récupération des calendriers");
            return;
        }
        availableCalendars = data.filter((elt) => {return elt.calendar_id != calendarId})
        for(let i = 0; i < availableCalendars.length; i++) {
            if (extraCalendars.filter((elt) => {return elt.calendar_id == availableCalendars[i].calendar_id}) == 0){
                let option = document.createElement("option")
                option.value = i
                option.appendChild(document.createTextNode(availableCalendars[i].name))
                addExtraCalendarList.appendChild(option)
            }
            
        
        }

    } catch (error) {
        console.error(error);
        showShareMessage(error.message || "Le serveur est inaccessible, réessayez plus tard");
    } finally {
        shareSubmitButton.disabled = false;
    }

    addExtraCalendarDialog.showModal()
}

async function submitAddCalendar(submit) {
    submit.preventDefault();
    let calendar = availableCalendars[addExtraCalendarList.options[addExtraCalendarList.selectedIndex].value]
    showShareMessage("");

    if (!calendar) {
        showShareMessage("indiquez le nom d'un calendrier");
        return;
    }

    extraCalendars.push(calendar)
    addExtraCalendarView(calendar)
    addExtraCalendarDialog.close()
    loadPeriod()
    
}

function addExtraCalendarView(calendar) {
    let block = document.createElement("div")
    block.style.borderRadius = "solid 4px"
    block.appendChild(document.createTextNode(calendar.name))
    block.classList.add("extra-calendar-tag")
    
    let button = document.createElement("button")
    button.textContent = "x"
    button.addEventListener("click", () => {
        for(let i = 0; i < extraCalendars.length; i++){
            if(extraCalendars[i].calendar_id == calendar.calendar_id){
                extraCalendars.splice(i,1)
                return
            }
        }
        extraCalendarView.removeChild(block)
    })
    block.appendChild(button)
    extraCalendarView.appendChild(block)
}

function getRandomColor() {
  var letters = '0123456789ABCDEF';
  var color = '#';
  for (var i = 0; i < 6; i++) {
    color += letters[Math.floor(Math.random() * 16)];
  }
  return color;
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

function importSummary({ imported, duplicates, skipped }) {
    const parts = [`${imported} rendez-vous importé${imported > 1 ? "s" : ""}`];
    if (duplicates) parts.push(`${duplicates} déjà présent${duplicates > 1 ? "s" : ""}`);
    if (skipped) parts.push(`${skipped} ignoré${skipped > 1 ? "s" : ""} (invalide${skipped > 1 ? "s" : ""})`);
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

function move(step) {
    if (view === "day") current = addDays(current, step);
    if (view === "week") current = addDays(current, 7 * step);
    if (view === "month") current = new Date(current.getFullYear(), current.getMonth() + step, 1);
    loadPeriod();
}

for (const button of viewButtons) {
    button.addEventListener("click", () => setView(button.dataset.view));
}

addButton.addEventListener("click", () => openEventDialog());
eventForm.addEventListener("submit", submitEvent);
eventForm.elements.start.addEventListener("change", keepEndAfterStart);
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

setInterval(positionNowLine, NOW_LINE_REFRESH);
loadPeriod();