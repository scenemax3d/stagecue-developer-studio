import type { Show } from "./model";

export async function sha256(data: ArrayBuffer | string) {
  const bytes =
    typeof data === "string" ? new TextEncoder().encode(data) : data;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

// Match the portal validator for libraries imported before package receipts existed.
export async function scriptIdentity(scripts: Show[]) {
  const keys = await Promise.all(
    scripts.map((s) =>
      sha256(
        JSON.stringify([
          s.scenePackage?.id ?? "",
          s.title,
          s.states.map((c) => [c.id, c.kind, c.actor, c.expectedText]),
        ]),
      ),
    ),
  );
  return sha256(keys.sort().join(""));
}
