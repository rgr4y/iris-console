// Shared dialogs can be opened by many different cards or rows. Remember
// the stable button, even when the action came from a transient menu item.
export function useDialogOpener() {
  let opener: HTMLElement | undefined;
  function remember(target: EventTarget | null) {
    opener = target instanceof HTMLElement ? target : undefined;
  }
  function onCloseAutoFocus(event: Event) {
    if (opener?.isConnected) {
      event.preventDefault();
      opener.focus({ preventScroll: true });
    }
    opener = undefined;
  }
  return { remember, content: { onCloseAutoFocus } };
}
