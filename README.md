# Kaia

A browser chat for a single household account. Railway runs the chat app. A Windows bridge makes outbound HTTPS requests to pick up work and sends prompts to Ollama on the HP over loopback.

## Kaia Desktop for Windows

Run `powershell -NoProfile -ExecutionPolicy RemoteSigned -File .\desktop\Build-Desktop.ps1` to build the Windows x64 portable ZIP. Extract the ZIP, open **Kaia Desktop.exe**, and sign in with your Kaia account.

In the main chat, select **Choose project folder**, then describe the change normally. Kaia searches the chosen folder and uses relevant excerpts to propose an edit or a new text or source file up to 256 KB. Review the diff in **Changes**, then select **Apply change** to write it on that PC. Say `Find files named app.css` or `Search project files for "home-accent"` to list matches. Kaia sends the excerpts needed for edit proposals to Tauariki. Kaia Desktop remembers the selected project and trusted folder and stores its sign-in using Windows encryption.

In a local project chat, ask Kaia to search the web for public information. Citation links open their sources. To save a file, say `Download https://example.org/report.pdf` or `Download source 1 as report.pdf` after a search. Review the URL and destination, then select **Download**. Download links must use public HTTPS, and Kaia saves files up to 25 MB inside the project.

## App service

Use Node.js 22 or later. The repository includes a Dockerfile and Railway health check. Set `BRIDGE_TOKEN` to a separate 32-byte random token encoded as unpadded base64url.

For email and password sign-in, set `KAIA_ACCOUNT_EMAIL`, `KAIA_ACCOUNT_FILE` (such as `/data/account.json` on a writable persistent volume), and `KAIA_ACCOUNT_INITIAL_HASH`. The initial hash is used until the account holder chooses a new password. Keep the account file on the volume across redeploys. Use `APP_PASSWORD_HASH` for deployments that use access-key sign-in.

Both hash variables use `saltHex:hashHex` format. Use a random 16-byte salt and a 64-byte derived key with Node's default scrypt parameters.

Run `node --check public/app.js` and `node --test` from the repository root. Start the service with `npm start`. It listens on Railway's `PORT` variable or port 8080 locally. Use one replica because sign-ins and in-flight requests are kept in memory. Projects, sources and completed chats are saved in `projects.local.json` locally or `projects.json` on Railway's mounted volume. Set `KAIA_PROJECTS_FILE` to use a different writable path. Older chats in the current browser tab are saved to the service when you continue them.

Kaia shows its release version in the top-right corner. On Railway, the app records each new Git commit on its persistent volume and increments the patch number. Restarting a release or restoring a previously deployed commit shows that commit's existing version.

## Chat history

Use **Search chats** in the sidebar to find words or phrases from a chat title, your messages, or Kaia's replies. Select a result to open its transcript. In the browser, **Ctrl+K** or **Cmd+K** also opens search.

Open the **•••** menu beside a chat and choose **Archive** to hide it from its usual chat list. You can still open it from search. In **Settings → Archived chats**, choose **Unarchive** to return it to its original list or **Delete** to remove it from history and search. The browser also offers **Delete** in the chat menu. Delete requires confirmation.

## Chat attachments

Open **+** in the message box, choose **Add files** or **Add photos & files**, and ask about the attachments. You can ask follow-up questions in the same chat after reopening it. Mention the filename to refer to an older attachment.

Kaia accepts up to four attachments per message. UTF-8 TXT, Markdown, CSV, TSV, JSON, HTML, XML, YAML, and Python files can be up to 20 KB each. When the updated bridge detects vision support for the selected Ollama model, you can attach up to two PNG or JPEG images per message, up to 2 MB and 16 megapixels each. You can also paste an image or drag it into the composer. Hold **Shift** while dropping it in Kaia Desktop.

Attachments are stored alongside the conversation store, in a directory with the suffix `.attachments`. To preserve them when moving the service, keep that directory and the conversation store together. Large text attachments provide excerpts to the model.

## Web search in chat

Set `TAVILY_API_KEY` on the Kaia server and run the updated Windows bridge to enable search. Kaia uses Tavily's basic search at one credit per request. Kaia can search automatically when a question needs current or sourced information. In the browser, select **+ → Web search** before sending to request a search explicitly. In either client, ask Kaia to search the web in the message itself.

Inline citations open the linked source. In the browser, use **Sources** to see the links returned for that reply. The bridge prepares a short public search phrase using the conversation. The search provider receives that phrase, and Kaia uses the result excerpts to write its answer.

## Projects

Choose **New project** in the sidebar, name it and choose a memory mode. Open **Sources** on the project page to add up to five UTF-8 TXT, Markdown, CSV or JSON files of 20 KB each. Use **••• → Project settings** to set instructions or change memory. Send a message from the project page to start a chat there. Reopen it from the same page.

Default memory can reference general chats and chats in other projects with default memory. Project-only memory limits references to other chats in the same project and excludes those chats from reference elsewhere. Files and instructions are scoped to their own project in both modes. Settings changes affect subsequent replies. Kaia sends excerpts of relevant sources and chat messages to Ollama.

## Windows bridge

Create `bridge.local.json` next to `bridge.ps1` with these settings. Keep it on the home PC.

```json
{
  "server": "https://your-app.up.railway.app",
  "bridgeToken": "<the same BRIDGE_TOKEN configured on Railway>",
  "ollamaRoot": "C:\\path\\to\\work\\local-ai"
}
```

Run `powershell -NoProfile -ExecutionPolicy RemoteSigned -File .\bridge.ps1`. The bridge uses the workspace's Ollama installation and model files. If Ollama is already running at `127.0.0.1:11436`, `ollamaRoot` is optional. The home PC needs to remain awake while serving requests.
