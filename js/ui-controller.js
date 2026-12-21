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
        if (previousScreen !== screenId)
            screenScrollPositions.set(previousScreen, window.scrollY);
        document.querySelectorAll(".screen").forEach(screen => {
            screen.classList.toggle("active", screen.id === screenId);
        });
        document.body.classList.toggle("add-overlay-open", screenId === "addScreen");
        document.body.dataset.activeScreen = screenId;
        const activeNavScreen = ["ledgerScreen", "accountsScreen", "partitionDetailScreen"].includes(screenId) ? "dashboardScreen" : screenId;
        document.querySelectorAll(".nav-item").forEach(button => {
            button.classList.toggle("active", button.dataset.screen === activeNavScreen);
        });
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
        const restoreY = screenScrollPositions.get(screenId) ?? 0;
        window.requestAnimationFrame(() => window.scrollTo(0, restoreY));
    }
    WalletUIController.showScreen = showScreen;
    function installEdgeNavigation(navigate) {
        if (edgeNavigationInstalled)
            return;
        edgeNavigationInstalled = true;
        let gesture = null;
        const clearPull = () => {
            if (!gesture)
                return;
            document.removeEventListener("touchmove", handleTouchMove);
            gesture.screen.classList.remove("edge-pulling");
            gesture.screen.style.transform = "";
            gesture = null;
        };
        const handleTouchMove = (event) => {
            if (!gesture || event.touches.length !== 1) {
                clearPull();
                return;
            }
            const touch = event.touches[0];
            if (!touch)
                return;
            const deltaY = touch.clientY - gesture.startY;
            const deltaX = touch.clientX - gesture.startX;
            if (Math.abs(deltaX) > Math.abs(deltaY) * 0.7) {
                clearPull();
                return;
            }
            const movingTowardDestination = gesture.direction === "up" ? deltaY < 0 : deltaY > 0;
            if (!movingTowardDestination) {
                clearPull();
                return;
            }
            if (Math.abs(deltaY) > 4 && event.cancelable)
                event.preventDefault();
            const pull = gesture.direction === "up" ? Math.max(-44, Math.min(0, deltaY * 0.28)) : Math.min(44, Math.max(0, deltaY * 0.28));
            if (pull !== 0) {
                gesture.screen.classList.add("edge-pulling");
                gesture.screen.style.transform = "translateY(" + pull + "px)";
            }
        };
        document.addEventListener("touchstart", event => {
            if (event.touches.length !== 1) {
                clearPull();
                return;
            }
            const active = document.body.dataset.activeScreen || "dashboardScreen";
            const touch = event.touches[0];
            const target = event.target instanceof Element ? event.target : null;
            if (!touch || target?.closest("button,input,select,textarea,a,[contenteditable=true],dialog"))
                return;
            const atDocumentBottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
            const screen = document.getElementById(active);
            if (!screen)
                return;
            if (active === "dashboardScreen" && atDocumentBottom) {
                gesture = { screenId: active, startX: touch.clientX, startY: touch.clientY, direction: "up", screen };
            }
            else if (active === "ledgerScreen" && window.scrollY <= 1) {
                gesture = { screenId: active, startX: touch.clientX, startY: touch.clientY, direction: "down", screen };
            }
            if (gesture)
                document.addEventListener("touchmove", handleTouchMove, { passive: false });
        }, { passive: true });
        document.addEventListener("touchend", event => {
            if (!gesture)
                return;
            const touch = event.changedTouches[0];
            if (!touch) {
                clearPull();
                return;
            }
            const deltaY = touch.clientY - gesture.startY;
            const shouldNavigate = Math.abs(touch.clientX - gesture.startX) < Math.abs(deltaY) * 0.7 &&
                (gesture.direction === "up" ? deltaY <= -92 : deltaY >= 92);
            const destination = gesture.direction === "up" ? "ledgerScreen" : "dashboardScreen";
            const source = gesture.screenId;
            clearPull();
            if (shouldNavigate && document.body.dataset.activeScreen === source)
                navigate(destination);
        }, { passive: true });
        document.addEventListener("touchcancel", clearPull, { passive: true });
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
