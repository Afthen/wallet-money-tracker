namespace WalletUIController {
  export interface ToastAction {
    label: string;
    run: () => unknown;
  }

  let toastTimer: number | null = null;

  function errorMessage(error: unknown): string {
    if (error && typeof error === "object" && "message" in error) {
      return String((error as { message: unknown }).message);
    }
    return String(error);
  }

  export function showScreen(screenId: string, getLocalDate: () => string): void {
    document.querySelectorAll<HTMLElement>(".screen").forEach(screen => {
      screen.classList.toggle("active", screen.id === screenId);
    });
    document.body.classList.toggle("add-overlay-open", screenId === "addScreen");
    document.body.dataset.activeScreen = screenId;
    const activeNavScreen = ["ledgerScreen", "accountsScreen", "partitionDetailScreen"].includes(screenId) ? "dashboardScreen" : screenId;
    document.querySelectorAll<HTMLElement>(".nav-item").forEach(button => {
      button.classList.toggle("active", button.dataset.screen === activeNavScreen);
    });
    const addDialog = document.getElementById("addDialog");
    if (addDialog instanceof HTMLDialogElement) {
      if (screenId === "addScreen" && !addDialog.open) addDialog.showModal();
      else if (screenId !== "addScreen" && addDialog.open) addDialog.close();
    }
    const dateInput = document.getElementById("dateInput") as HTMLInputElement | null;
    if (screenId === "addScreen" && dateInput && !dateInput.value) dateInput.value = getLocalDate();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  export function toast(message: string, action: ToastAction | null = null): void {
    const element = document.getElementById("toast");
    if (!element) throw new Error("The toast element is missing.");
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
        } catch (error) {
          toast("Could not undo: " + errorMessage(error));
        }
      }, { once: true });
      element.appendChild(button);
    }
    element.classList.add("show");
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      element.classList.remove("show");
      toastTimer = null;
    }, action ? 8000 : 2300);
  }
}

