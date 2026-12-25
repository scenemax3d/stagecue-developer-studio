const port = Number(globalThis.location?.port);
export const installed = port === 21870 || port === 21880;
export const hosted = false;
export const developer = import.meta.env?.MODE === "developer";
export const localGateway = hosted
  ? new URL(import.meta.env.BASE_URL + "gateway/", location.origin.replace(/^http/, "ws")).href
  : "ws://127.0.0.1:" + (installed ? port + 2 : 21972);
// The tab and its embedded player share a private relay. Saved shows contain only the base URL.
export const rehearsalGateway = hosted ? localGateway + crypto.randomUUID() : localGateway;
export const localAsr = "ws://127.0.0.1:" + (installed ? port + 1 : 8765);
