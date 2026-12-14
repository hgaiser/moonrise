import { ConfirmModal, showModal } from "@decky/ui";

/**
 * Ask whether to quit the app being streamed (on the host too) so another
 * one can start. Resolves true if the user confirms.
 */
export function confirmStopStream(running: string, next: string): Promise<boolean> {
  return new Promise((resolve) => {
    showModal(
      <ConfirmModal
        strTitle="Already streaming"
        strDescription={`${running} is still running. Quit it on the host and stream ${next} instead? Unsaved progress in ${running} will be lost.`}
        strOKButtonText="Quit and stream"
        onOK={() => resolve(true)}
        onCancel={() => resolve(false)}
      />,
    );
  });
}
