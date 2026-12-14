import { ConfirmModal, showModal } from "@decky/ui";

/**
 * Ask whether to stop the stream that's running so another one can start.
 * Resolves true if the user confirms.
 */
export function confirmStopStream(running: string, next: string): Promise<boolean> {
  return new Promise((resolve) => {
    showModal(
      <ConfirmModal
        strTitle="Already streaming"
        strDescription={`${running} is still running. Stop it and stream ${next} instead?`}
        strOKButtonText="Stop and stream"
        onOK={() => resolve(true)}
        onCancel={() => resolve(false)}
      />,
    );
  });
}
