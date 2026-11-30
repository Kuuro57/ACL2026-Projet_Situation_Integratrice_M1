/*
 * Menus déroulants partagés entre les pages.
 * Structure attendue :
 *   <div class="dropdown">
 *     <button type="button" class="dropdown-toggle" aria-haspopup="menu" aria-expanded="false">…</button>
 *     <div class="dropdown-menu" role="menu" hidden>
 *       <button type="button" class="dropdown-item" role="menuitem">…</button>
 *     </div>
 *   </div>
 * Les écouteurs sont posés sur le document : ça marche aussi pour les menus créés après le chargement.
 * Chaque page garde ses propres écouteurs de clic sur les éléments du menu.
 */
(() => {
    function menuOf(dropdown) {
        return dropdown.querySelector(".dropdown-menu");
    }

    function visibleItems(dropdown) {
        return [...menuOf(dropdown).querySelectorAll('[role="menuitem"]')]
            .filter(item => !item.hidden && !item.disabled);
    }

    function open(dropdown) {
        dropdown.classList.add("is-open");
        menuOf(dropdown).hidden = false;
        dropdown.querySelector(".dropdown-toggle").setAttribute("aria-expanded", "true");
        visibleItems(dropdown)[0]?.focus();
    }

    function close(dropdown, focusToggle = false) {
        dropdown.classList.remove("is-open");
        menuOf(dropdown).hidden = true;
        const toggle = dropdown.querySelector(".dropdown-toggle");
        toggle.setAttribute("aria-expanded", "false");
        if (focusToggle) toggle.focus();
    }

    function closeAll() {
        for (const dropdown of document.querySelectorAll(".dropdown.is-open")) close(dropdown);
    }

    // Ce clic arrive après celui de l'élément choisi : le menu se ferme une fois l'action lancée
    document.addEventListener("click", (event) => {
        const toggle = event.target.closest(".dropdown-toggle");
        if (!toggle) {
            closeAll();
            return;
        }

        // Le bouton peut être placé sur un lien (carte d'agenda) : on ne suit pas le lien
        event.preventDefault();
        const dropdown = toggle.closest(".dropdown");
        const wasOpen = dropdown.classList.contains("is-open");
        closeAll();
        if (!wasOpen) open(dropdown);
    });

    // Échap ferme le menu, les flèches passent d'un élément à l'autre
    document.addEventListener("keydown", (event) => {
        const dropdown = document.querySelector(".dropdown.is-open");
        if (!dropdown) return;

        if (event.key === "Escape") {
            close(dropdown, true);
            return;
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;

        event.preventDefault();
        const items = visibleItems(dropdown);
        const index = items.indexOf(document.activeElement);
        const step = event.key === "ArrowDown" ? 1 : -1;
        items[(index + step + items.length) % items.length]?.focus();
    });

    // Le menu se ferme quand le focus le quitte avec Tab
    document.addEventListener("focusin", (event) => {
        for (const dropdown of document.querySelectorAll(".dropdown.is-open")) {
            if (!dropdown.contains(event.target)) close(dropdown);
        }
    });
})();
