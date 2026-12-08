import * as path from "path";
import * as vscode from "vscode";
import { getWebviewMessageString, openNotebookOutputLink } from "./repl";

// The notebook renderer runs in every notebook, so it asks here before
// treating an output as Macaulay2's, and sends clicked links here to open.
const rendererId = "macaulay2.notebookRenderer";

// Jupyter notebooks keep the ipynb metadata under metadata.metadata, and the
// ipynb extension gives code cells the kernel's language, lowercased.
export function isMacaulay2Notebook(notebook: {
  metadata: { [key: string]: any };
  getCells(): {
    kind: vscode.NotebookCellKind;
    document: { languageId: string };
  }[];
}): boolean {
  if (
    notebook
      .getCells()
      .some(
        (cell) =>
          cell.kind === vscode.NotebookCellKind.Code &&
          cell.document.languageId === "macaulay2",
      )
  )
    return true;
  const metadata = notebook.metadata?.metadata;
  const language =
    metadata?.language_info?.name ?? metadata?.kernelspec?.language;
  return typeof language === "string" && language.toLowerCase() === "macaulay2";
}

// Where the Jupyter extension starts the kernel, which M2 may give source
// locations relative to: the notebook's folder, or for an unsaved notebook,
// the workspace folder, failing which the extension host's own directory.
export function kernelDir(notebook: { uri: vscode.Uri }): string {
  if (notebook.uri.scheme === "file") return path.dirname(notebook.uri.fsPath);
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
}

type Notebook = Parameters<typeof isMacaulay2Notebook>[0] &
  Parameters<typeof kernelDir>[0];

// Links are checked as the REPL checks its webview's messages, since a
// notebook's outputs come from whatever .ipynb file is open.
export function handleRendererMessage(
  message: any,
  notebook: Notebook,
  reply: (message: object) => void,
  openLink = openNotebookOutputLink,
) {
  if (!message || typeof message.type !== "string") return;
  switch (message.type) {
    case "isMacaulay2":
      reply({
        type: "isMacaulay2",
        requestId: message.requestId,
        value: isMacaulay2Notebook(notebook),
      });
      break;
    case "open":
    case "openHelp": {
      const target = getWebviewMessageString(message, 8192);
      if (target === undefined) break;
      openLink(message.type, target, kernelDir(notebook));
      break;
    }
  }
}

export function activate(context: vscode.ExtensionContext) {
  const messaging = vscode.notebooks.createRendererMessaging(rendererId);
  context.subscriptions.push(
    messaging.onDidReceiveMessage(({ editor, message }) =>
      handleRendererMessage(message, editor.notebook, (reply) =>
        messaging.postMessage(reply, editor),
      ),
    ),
  );
}
