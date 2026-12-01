const calendarId = document.querySelector("#history").dataset.calendarId;
const message = document.querySelector("#history-message");
const list = document.querySelector("#history-list");

const actionLabels = {
    calendar_created: "Agenda créé",
    calendar_renamed: "Agenda renommé",
    member_added: "Membre ajouté",
    member_permission_changed: "Droit modifié",
    member_removed: "Membre retiré",
    event_created: "Rendez-vous créé",
    event_updated: "Rendez-vous modifié",
    event_deleted: "Rendez-vous supprimé",
    event_occurrence_updated: "Occurrence modifiée",
    event_occurrence_deleted: "Occurrence supprimée",
    ics_imported: "Import iCalendar"
};
const fieldLabels = {
    title: "Titre",
    start: "Début",
    duration: "Durée",
    description: "Description",
    reminderTime: "Rappel",
    recurrence: "Répétition"
};
const recurrenceUnits = { jour: "jours", semaine: "semaines", mois: "mois", annee: "ans" };
const permissionLabels = {
    proprietaire: "Propriétaire",
    editeur: "Éditeur",
    visiteur: "Visiteur"
};
const dateFormat = new Intl.DateTimeFormat("fr-FR", {
    dateStyle: "medium",
    timeStyle: "short"
});

// « toutes les 2 semaines jusqu'au 30/06/2027 »
function describeRecurrence({ frequency, interval, until }) {
    const every = frequency === "semaine" ? "toutes les" : "tous les";
    const period = `${every} ${interval > 1 ? `${interval} ` : ""}${recurrenceUnits[frequency] || frequency}`;
    if (!until) return period;
    const [year, month, day] = until.split("-").map(Number);
    return `${period} jusqu'au ${new Date(year, month - 1, day).toLocaleDateString("fr-FR")}`;
}

function displayValue(value, field) {
    if (field === "recurrence") return value ? describeRecurrence(value) : "aucune";
    if (value === null || value === undefined || value === "") return "aucun";
    if (field === "start") return dateFormat.format(new Date(value));
    if (field === "duration") return `${value} min`;
    if (field === "reminderTime") return `${value} min avant`;
    return String(value);
}

function permissionLabel(permission) {
    return permissionLabels[permission] || permission;
}

function addDetail(entry, text) {
    const detail = document.createElement("p");
    detail.textContent = text;
    entry.append(detail);
}

function renderDetails(entry, activity) {
    const { action, details } = activity;

    if (action === "calendar_created") {
        addDetail(entry, `Nom : ${details.name}`);
    } else if (action === "calendar_renamed") {
        addDetail(entry, `Nom : ${details.name.before} → ${details.name.after}`);
    } else if (action === "member_added") {
        addDetail(entry, `${details.username} (${permissionLabel(details.permission)})`);
    } else if (action === "member_permission_changed") {
        addDetail(entry, `${details.username} : ${permissionLabel(details.permission.before)} → ${permissionLabel(details.permission.after)}`);
    } else if (action === "member_removed") {
        addDetail(entry, `${details.username} (${permissionLabel(details.permission)})`);
    } else if (action === "event_occurrence_updated") {
        // L'occurrence a été remplacée par un rendez-vous séparé
        const event = details.event;
        addDetail(entry, `Occurrence du ${dateFormat.format(new Date(details.occurrenceStart))}`);
        addDetail(entry, `Remplacée par : ${event.title} — ${dateFormat.format(new Date(event.start))}`);
    } else if (action === "event_created" || action === "event_deleted" || action === "event_occurrence_deleted") {
        const event = details.event;
        addDetail(entry, `${event.title} — ${dateFormat.format(new Date(event.start))}`);
        if (event.recurrence) addDetail(entry, `Répétition : ${describeRecurrence(event.recurrence)}`);
    } else if (action === "event_updated") {
        const changes = document.createElement("ul");
        changes.className = "history-changes";
        for (const [field, values] of Object.entries(details.changes)) {
            const item = document.createElement("li");
            item.textContent = `${fieldLabels[field] || field} : ${displayValue(values.before, field)} → ${displayValue(values.after, field)}`;
            changes.append(item);
        }
        entry.append(changes);
    } else if (action === "ics_imported") {
        addDetail(
            entry,
            `${details.imported} ajouté(s), ${details.duplicates} doublon(s), ${details.skipped} ignoré(s)`
        );
        if (details.events.length > 0) {
            addDetail(entry, `Rendez-vous : ${details.events.map(event => event.title).join(", ")}`);
        }
    } else {
        addDetail(entry, activity.description);
    }
}

function renderActivity(activity) {
    const entry = document.createElement("li");
    entry.className = "history-entry";

    const title = document.createElement("h2");
    title.textContent = actionLabels[activity.action] || activity.description;
    entry.append(title);
    renderDetails(entry, activity);

    const meta = document.createElement("p");
    meta.className = "history-meta";
    meta.textContent = `${activity.username} · ${dateFormat.format(new Date(activity.date))}`;
    entry.append(meta);
    return entry;
}

async function loadHistory() {
    try {
        const response = await fetch(`/calendars/${encodeURIComponent(calendarId)}/history`, {
            headers: { "Accept": "application/json" }
        });
        const data = await response.json();

        if (!response.ok) {
            message.textContent = data.error || "Impossible de charger l'historique.";
            return;
        }

        if (data.length === 0) {
            message.textContent = "Aucune action enregistrée pour cet agenda.";
            return;
        }

        list.replaceChildren(...data.map(renderActivity));
        message.textContent = "";
    } catch (error) {
        console.error(error);
        message.textContent = "Le serveur est inaccessible, réessayez plus tard.";
    }
}

loadHistory();
