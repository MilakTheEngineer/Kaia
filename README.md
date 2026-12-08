# Kaia

A browser chat for a single household account. Railway runs the chat app. A Windows bridge makes outbound HTTPS requests to pick up work and sends prompts to Ollama on the HP over loopback.

## App service

Use Node.js 22 or later. The repository includes a Dockerfile and Railway health check. Set `BRIDGE_TOKEN` to a separate 32-byte random token encoded as unpadded base64url.

For email and password sign-in, set `KAIA_ACCOUNT_EMAIL`, `KAIA_ACCOUNT_FILE` (such as `/data/account.json` on a writable persistent volume), and `KAIA_ACCOUNT_INITIAL_HASH`. The initial hash is used until the account holder chooses a new password. Keep the account file on the volume across redeploys. Use `APP_PASSWORD_HASH` for deployments that use access-key sign-in.

Both hash variables use `saltHex:hashHex` format. Use a random 16-byte salt and a 64-byte derived key with Node's default scrypt parameters.

Run `npm test` for the server tests. Start the service with `npm start`. It listens on Railway's `PORT` variable or port 8080 locally. Use one replica because sign-ins and in-flight requests are kept in memory. Chats are stored in the signed-in browser tab and are cleared on sign-out.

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
