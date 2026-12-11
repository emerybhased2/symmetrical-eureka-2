// Starts master + account + one game server for local development.
const env = { ...process.env, MASTER_URL: "http://localhost:8080", ACCOUNT_URL: "http://localhost:9003" };
const run = (f: string, e: Record<string, string> = {}) => Bun.spawn(["bun", f], { env: { ...env, ...e }, stdout: "inherit", stderr: "inherit" });
const procs = [run("servers/account-server/main.ts"), run("servers/master-server/main.ts"), run("servers/game-server/main.ts", { GAME_PORT: "9001", REGION: "local" })];
process.on("SIGINT", () => { procs.forEach(p => p.kill()); process.exit(0); });
