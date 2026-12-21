"use strict";
var WalletUIController;
(function (WalletUIController) {
    let toastTimer = null;
    const screenScrollPositions = new Map();
    let edgeNavigationInstalled = false;
    function errorMessage(error) {
        if (error && typeof error === "object" && "message" in error) {
            return String(error.message);
        }
        return String(error);
    }
    function showScreen(screenId, getLocalDate) {
        const previousScreen = document.body.dataset.activeScreen || document.querySelector(".screen.active")?.id || "dashboardScreen";
        if (previousScreen !== screenId && previousScreen !== "ledgerScreen")
            screenScrollPositions.set(previousScreen, window.scrollY);
        const ledger = document.getElementById("ledgerScreen");
        const dashboard = document.getElementById("dashboardScreen");
        const isLedger = screenId === "ledgerScreen";
        if (dashboard) {
            dashboard.inert = isLedger;
            dashboard.setAttribute("aria-hidden", String(isLedger));
        }
        document.querySelectorAll(".screen").forEach(screen => {
            if (screen.id === "ledgerScreen")
                return;
            screen.classList.toggle("active", screen.id === screenId);
        });
        if (ledger) {
            ledger.classList.add("transactions-drawer");
            ledger.classList.toggle("active", isLedger);
            ledger.classList.toggle("drawer-open", isLedger);
            ledger.classList.remove("drawer-dragging");
            ledger.style.transform = "";
            ledger.setAttribute("aria-hidden", String(!isLedger));
            ledger.inert = !isLedger;
        }
        document.body.classList.toggle("transaction-drawer-open", isLedger);
        document.body.classList.toggle("add-overlay-open", screenId === "addScreen");
        document.body.dataset.activeScreen = screenId;
        const activeNavScreen = ["ledgerScreen", "accountsScreen", "partitionDetailScreen"].includes(screenId) ? "dashboardScreen" : screenId;
        document.querySelectorAll(".nav-item").forEach(button => button.classList.toggle("active", button.dataset.screen === activeNavScreen));
        const addDialog = document.getElementById("addDialog");
        if (addDialog instanceof HTMLDialogElement) {
            if (screenId === "addScreen" && !addDialog.open)
                addDialog.showModal();
            else if (screenId !== "addScreen" && addDialog.open)
                addDialog.close();
        }
        const dateInput = document.getElementById("dateInput");
        if (screenId === "addScreen" && dateInput && !dateInput.value)
            dateInput.value = getLocalDate();
        if (screenId !== "ledgerScreen") {
            const restoreY = screenScrollPositions.get(screenId) ?? 0;
            window.requestAnimationFrame(() => window.scrollTo(0, restoreY));
        }
    }
    WalletUIController.showScreen = showScreen;
    function installEdgeNavigation(navigate) {
        if (edgeNavigationInstalled)
            return;
        edgeNavigationInstalled = true;
        let gesture = null;
        const resetIndicator = (indicator) => {
            if (!indicator)
                return;
            indicator.classList.remove("is-visible", "is-ready");
            indicator.style.setProperty("--pull-offset", "0px");
            indicator.style.setProperty("--pull-progress", "0");
            indicator.setAttribute("aria-hidden", "true");
            indicator.querySelector("[data-pull-label]")?.replaceChildren(document.createTextNode("Pull up to add"));
        };
        const detach = () => {
            document.removeEventListener("touchmove", move);
            if (gesture?.source === "ledger")
                gesture.drawer.classList.remove("drawer-dragging");
            if (gesture?.source === "home")
                resetIndicator(gesture.indicator);
            gesture = null;
        };
        const move = (event) => {
            if (!gesture || event.touches.length !== 1) {
                detach();
                return;
            }
            const touch = event.touches[0];
            if (!touch)
                return;
            const dy = touch.clientY - gesture.startY;
            const dx = touch.clientX - gesture.startX;
            if (Math.abs(dx) > Math.abs(dy) * .75) {
                detach();
                return;
            }
            const opening = gesture.source === "home" && dy < 0;
            const closing = gesture.source === "ledger" && dy > 0;
            if (!opening && !closing)
                return;
            if (Math.abs(dy) > 3 && event.cancelable)
                event.preventDefault();
            if (gesture.source === "home") {
                const distance = Math.max(0, -dy);
                const progress = Math.min(1, distance / 128);
                const offset = Math.min(148, distance * .82);
                const indicator = gesture.indicator;
                if (indicator) {
                    indicator.classList.add("is-visible");
                    indicator.classList.toggle("is-ready", progress >= 1);
                    indicator.setAttribute("aria-hidden", "false");
                    indicator.style.setProperty("--pull-offset", offset + "px");
                    indicator.style.setProperty("--pull-progress", String(progress));
                    const label = indicator.querySelector("[data-pull-label]");
                    if (label)
                        label.textContent = progress >= 1 ? "Release to add" : "Pull up to add";
                }
            }
            else {
                gesture.drawer.style.transform = "translate3d(0," + Math.max(0, dy) + "px,0)";
            }
        };
        document.addEventListener("touchstart", event => {
            if (event.touches.length !== 1) {
                detach();
                return;
            }
            const active = document.body.dataset.activeScreen || "dashboardScreen";
            const touch = event.touches[0];
            const target = event.target instanceof Element ? event.target : null;
            const drawer = document.getElementById("ledgerScreen");
            if (!touch || !drawer || target?.closest("button,input,select,textarea,a,[contenteditable=true],dialog"))
                return;
            const atBottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
            const atGestureHandle = touch.clientY >= window.innerHeight - 88;
            const atDrawerHandle = touch.clientY <= 84;
            if (active === "dashboardScreen" && atBottom && atGestureHandle) {
                gesture = { source: "home", startX: touch.clientX, startY: touch.clientY, height: window.innerHeight, drawer, indicator: document.getElementById("pullCreateIndicator") };
            }
            else if (active === "ledgerScreen" && atDrawerHandle && drawer.scrollTop <= 1) {
                gesture = { source: "ledger", startX: touch.clientX, startY: touch.clientY, height: window.innerHeight, drawer, indicator: null };
            }
            if (gesture) {
                if (gesture.source === "ledger")
                    drawer.classList.add("drawer-dragging");
                document.addEventListener("touchmove", move, { passive: false });
            }
        }, { passive: true });
        document.addEventListener("touchend", event => {
            if (!gesture)
                return;
            const current = gesture;
            const touch = event.changedTouches[0];
            if (!touch) {
                detach();
                current.drawer.style.transform = "";
                return;
            }
            const dy = touch.clientY - current.startY;
            const vertical = Math.abs(touch.clientX - current.startX) < Math.abs(dy) * .75;
            const settle = vertical && (current.source === "home"
                ? dy <= -128
                : dy >= Math.max(72, current.height * .12));
            const destination = current.source === "home" ? "addScreen" : "dashboardScreen";
            detach();
            current.drawer.style.transform = "";
            if (settle)
                navigate(destination);
        }, { passive: true });
        document.addEventListener("touchcancel", () => {
            if (!gesture)
                return;
            const drawer = gesture.drawer;
            detach();
            drawer.style.transform = "";
        }, { passive: true });
    }
    WalletUIController.installEdgeNavigation = installEdgeNavigation;
    function toast(message, action = null) {
        const element = document.getElementById("toast");
        if (!element)
            throw new Error("The toast element is missing.");
        element.replaceChildren(document.createTextNode(message));
        if (action?.label && typeof action.run === "function") {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "toast-action";
            button.textContent = action.label;
            button.addEventListener("click", async () => {
                button.disabled = true;
                try {
                    await action.run();
                    element.classList.remove("show");
                }
                catch (error) {
                    toast("Could not undo: " + errorMessage(error));
                }
            }, { once: true });
            element.appendChild(button);
        }
        element.classList.add("show");
        if (toastTimer !== null)
            window.clearTimeout(toastTimer);
        toastTimer = window.setTimeout(() => {
            element.classList.remove("show");
            toastTimer = null;
        }, action ? 8000 : 2300);
    }
    WalletUIController.toast = toast;
})(WalletUIController || (WalletUIController = {}));
