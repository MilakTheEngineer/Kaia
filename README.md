# Kaia

A browser chat for a single household account. Railway runs the chat app. A Windows bridge makes outbound HTTPS requests to pick up work and sends prompts to Ollama on the HP over loopback.

## App service

Use Node.js 22 or later. The repository includes a Dockerfile and Railway health check. Set `BRIDGE_TOKEN` to a separate 32-byte random token encoded as unpadded base64url.

For email and password sign-in, set `KAIA_ACCOUNT_EMAIL`, `KAIA_ACCOUNT_FILE` (such as `/data/account.json` on a writable persistent volume), and `KAIA_ACCOUNT_INITIAL_HASH`. The initial hash is used until the account holder chooses a new password. Keep the account file on the volume across redeploys. Use `APP_PASSWORD_HASH` for deployments that use access-key sign-in.

Both hash variables use `saltHex:hashHex` format. Use a random 16-byte salt and a 64-byte derived key with Node's default scrypt parameters.

Run `npm test` for the server tests. Start the service with `npm start`. It listens on Railway's `PORT` variable or port 8080 locally. Use one replica because sign-ins and in-flight requests are kept in memory. Chats are stored in the signed-in browser tab and are cleared on sign-out.

Kaia shows its release version in the top-right corner. On Railway, the app records each new Git commit on its persistent volume and increments the patch number. Restarting a release or restoring a previously deployed commit shows that commit's existing version.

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

## Build and deploy from Kaia

Attach a writable volume and set `KAIA_BUILD_FILE` to a separate file path on it, such as `/data/build.json`. Set `KAIA_BUILD_TOKEN` to a distinct, random 32-byte base64url secret. The Build tab appears after sign-in when both variables are present. Use one app replica.

On Tauariki, clone the Kaia repository and create a separate directory for worktrees. Start Ollama on port 11436. Start Docker in Linux container mode and provision the test image with `docker pull node:24-bookworm`. The worker can fetch missing commits from the clone's `origin`.

Run `powershell -NoProfile -ExecutionPolicy RemoteSigned -File .\build-worker.ps1 -ConfigPath C:\path\to\build.local.json` with Node.js 22 or later. Keep the JSON file outside the checkout and worktree directory. It contains `server` (the Kaia HTTPS origin), `token` (the build token), `repo` (the clone's absolute path), `workspace` (the worktree directory's absolute path), and `node` (the absolute path to Node.exe). Git and Docker use PATH by default. Set `git` or `docker` to their executable paths if needed.

Each build starts from the commit recorded when you submit the request. Kaia reads `AGENTS.md`, searches the worktree, and edits or creates files. The GitHub App's existing permissions cover source, tests, and configuration outside GitHub Actions workflow files.

Kaia runs `node --check public/app.js && node --test` in a Linux container using a read-only copy of the job's files. The container has no external network and receives no worker credentials or Git metadata. Kaia can make two repairs after the initial test run. Build shows each test attempt for the current instructions and opens the patch for review after checks pass. GitHub CI still tests the pull request and builds the app image.

Use **Build** to start a coding chat. Send follow-ups with **Steer** while a build is queued or running. The worker reads them between tool actions and runs tests for the latest instructions. When a patch is ready, open **Changes** for the Git diff. Send a follow-up from the Build chat to revise the draft and run the checks again before opening a pull request.

When upgrading, finish any open build, stop the old coding worker, deploy the new service, and start the matching worker. Builds with follow-ups wait for a worker that can receive them.

Install a GitHub App restricted to MilakTheEngineer/Kaia with Contents and Pull requests write access. Set `KAIA_GITHUB_APP_ID`, `KAIA_GITHUB_INSTALLATION_ID` and `KAIA_GITHUB_PRIVATE_KEY` in Railway. In Build, review the proposed files, then select **Open pull request** to start GitHub CI. Select **Deploy change** after CI passes to merge the reviewed commit into `main`. Railway deploys from its existing GitHub connection. Use the pull request and Railway deployment history to check rollout status. The web app continues to accept the earlier chat bridge protocol.
