const signedOutPanel = document.querySelector("#signed-out-panel");
const signedInPanel = document.querySelector("#signed-in-panel");
const navigation = document.querySelector("#menu-navigation");
const currentUser = document.querySelector("#current-user");
const currentUserAvatar = document.querySelector("#current-user-avatar");
const currentUserName = document.querySelector("#current-user-name");
const ownedCalendarList = document.querySelector("#owned-calendar-list");
const firstCalendarForm = document.querySelector("#first-calendar-form");
const firstCalendarInput = document.querySelector("#first-calendar-name");
const firstCalendarMessage = document.querySelector("#first-calendar-message");
const sharedCalendarList = document.querySelector("#shared-calendar-list");
const sharedCalendarsEmpty = document.querySelector("#shared-calendars-empty");
const searchInput = document.querySelector("#calendar-search-input");
const ownedNoMatch = document.querySelector("#owned-calendars-no-match");
const sharedNoMatch = document.querySelector("#shared-calendars-no-match");
const message = document.querySelector("#menu-message");
const errorMessage = document.querySelector("#menu-error");
const logoutButton = document.querySelector("#logout-button");

// Un agenda dont l'utilisateur est propriétaire va dans « Mes agendas », les autres dans « Agendas partagés »
const ownerPermission = "proprietaire";

// Dernière liste reçue du serveur, filtrée ensuite selon la recherche
let calendars = [];

function showSignedOut() {
  signedInPanel.hidden = true;
  signedOutPanel.hidden = false;
  navigation.hidden = true;
  currentUser.hidden = true;
  logoutButton.hidden = true;
}

function showSignedIn(user) {
  signedOutPanel.hidden = true;
  signedInPanel.hidden = false;
  navigation.hidden = false;
  // Même affichage que dans un agenda : l'initiale dans une pastille, puis le nom
  currentUserAvatar.textContent = user.username.charAt(0);
  currentUserName.textContent = user.username;
  currentUser.title = `Connecté en tant que ${user.username}`;
  currentUser.hidden = false;
  logoutButton.hidden = false;
}

function createMenuItem(tag, text, className = "dropdown-item") {
  const element = document.createElement(tag);
  element.className = className;
  element.setAttribute("role", "menuitem");
  element.textContent = text;
  if (tag === "button") element.type = "button";
  return element;
}

// Menu « ⋯ » d'une carte : export pour tous, suppression pour le propriétaire
function createCalendarActions(calendar) {
  const dropdown = document.createElement("div");
  dropdown.className = "dropdown calendar-actions";

  const menuId = `calendar-actions-${calendar.id}`;
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "dropdown-toggle dropdown-toggle-icon calendar-actions-toggle";
  toggle.textContent = "⋯";
  toggle.setAttribute("aria-label", `Actions pour l’agenda ${calendar.name}`);
  toggle.setAttribute("aria-haspopup", "menu");
  toggle.setAttribute("aria-expanded", "false");
  toggle.setAttribute("aria-controls", menuId);

  const menu = document.createElement("div");
  menu.id = menuId;
  menu.className = "dropdown-menu dropdown-menu-end";
  menu.setAttribute("role", "menu");
  menu.hidden = true;

  // Le serveur envoie le fichier en pièce jointe : le lien le télécharge sans quitter la page
  const exportLink = createMenuItem("a", "Exporter (.ics)");
  exportLink.href = `/calendars/${encodeURIComponent(calendar.id)}/ics`;
  exportLink.download = `${calendar.name}.ics`;
  menu.append(exportLink);

  if (calendar.permission === ownerPermission) {
    const separator = document.createElement("div");
    separator.className = "dropdown-separator";
    separator.setAttribute("role", "separator");
    const deleteButton = createMenuItem("button", "Supprimer l’agenda", "dropdown-item dropdown-item-danger");
    deleteButton.addEventListener("click", () => deleteCalendar(calendar, deleteButton));
    menu.append(separator, deleteButton);
  }

  dropdown.append(toggle, menu);
  return dropdown;
}

function createCalendarItem(calendar) {
  const item = document.createElement("li");
  item.className = "calendar-item";
  const link = document.createElement("a");
  link.className = "calendar-button";
  link.textContent = calendar.name;
  link.dataset.calendarId = calendar.id;
  link.href = `/calendarview/${calendar.id}`;
  item.append(link, createCalendarActions(calendar));
  return item;
}

async function deleteCalendar(calendar, button) {
  const confirmed = confirm(
    `Supprimer l’agenda « ${calendar.name} » ?\n\n`
    + "Ses rendez-vous et ses partages seront supprimés pour tout le monde. Cette action est irréversible."
  );
  if (!confirmed) return;

  button.disabled = true;
  errorMessage.textContent = "";
  try {
    const response = await fetch(`/calendars/${encodeURIComponent(calendar.id)}`, {
      method: "DELETE",
      headers: { Accept: "application/json" },
    });

    // 204 : pas de corps à lire
    if (!response.ok) {
      const data = await response.json();
      throw new Error(data.error || "L’agenda n’a pas pu être supprimé.");
    }

    // Si c'était son dernier agenda, l'utilisateur retrouve la question du premier agenda
    await loadCalendars();
  } catch (error) {
    errorMessage.textContent = error.message || "Le serveur est inaccessible. Réessayez plus tard.";
    button.disabled = false;
  }
}

// Sans accents ni majuscules
function normalize(text) {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("fr");
}

// Remplit la liste d'une zone. Si elle est vide, affiche son contenu de remplacement,
// ou le message « aucun résultat » pendant une recherche
function renderCalendarSection(list, emptyMessage, noMatchMessage, items, searching) {
  list.replaceChildren(...items.map(createCalendarItem));
  list.hidden = items.length === 0;
  emptyMessage.hidden = items.length > 0 || searching;
  noMatchMessage.hidden = items.length > 0 || !searching;
}

// Affiche les agendas dont le nom contient le texte recherché
function renderCalendars() {
  const search = normalize(searchInput.value.trim());
  const matching = calendars.filter((calendar) => normalize(calendar.name).includes(search));

  // Le serveur trie déjà par nom et filter garde cet ordre
  const ownedCalendars = matching.filter((calendar) => calendar.permission === ownerPermission);
  const sharedCalendars = matching.filter((calendar) => calendar.permission !== ownerPermission);
  const searching = search !== "";

  // Sans agenda à lui, l'utilisateur est invité à nommer son premier agenda
  renderCalendarSection(ownedCalendarList, firstCalendarForm, ownedNoMatch, ownedCalendars, searching);
  renderCalendarSection(sharedCalendarList, sharedCalendarsEmpty, sharedNoMatch, sharedCalendars, searching);
}

async function loadCalendars() {
  const response = await fetch("/calendars", {
    headers: { Accept: "application/json" },
  });
  const data = await response.json();

  if (!response.ok) {
    throw new Error(data.error || "Impossible de charger les agendas.");
  }

  calendars = data;
  message.textContent = "";
  renderCalendars();
}

async function initializeMenu() {
  try {
    const response = await fetch("/users/me", {
      headers: { Accept: "application/json" },
    });

    if (response.status === 401) {
      showSignedOut();
      return;
    }

    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || "Impossible de vérifier la connexion.");
    }

    showSignedIn(data.user);
    await loadCalendars();
  } catch (error) {
    errorMessage.textContent = error.message || "Le serveur est inaccessible. Réessayez plus tard.";
  }
}

firstCalendarForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submitButton = firstCalendarForm.querySelector('button[type="submit"]');
  firstCalendarMessage.textContent = "";

  const name = firstCalendarInput.value.trim();
  if (!name) {
    firstCalendarMessage.textContent = "Le nom de l’agenda est requis.";
    return;
  }

  submitButton.disabled = true;
  try {
    const response = await fetch("/calendars", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ name }),
    });
    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "La création de l’agenda a échoué.");
    }

    // Le bouton reste désactivé pendant la redirection pour éviter un double envoi
    window.location.assign(`/calendarview/${encodeURIComponent(data.id)}`);
  } catch (error) {
    firstCalendarMessage.textContent = error.message || "Le serveur est inaccessible. Réessayez plus tard.";
    submitButton.disabled = false;
  }
});

// La croix du champ et Échap le vident aussi en déclenchant « input »
searchInput.addEventListener("input", renderCalendars);

logoutButton.addEventListener("click", async () => {
  logoutButton.disabled = true;
  errorMessage.textContent = "";

  try {
    const response = await fetch("/users/logout", { method: "POST" });
    if (!response.ok) {
      throw new Error("La déconnexion a échoué.");
    }
    window.location.assign("/");
  } catch (error) {
    errorMessage.textContent = error.message || "Le serveur est inaccessible. Réessayez plus tard.";
    logoutButton.disabled = false;
  }
});

initializeMenu();
