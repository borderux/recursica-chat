// SPDX-License-Identifier: AGPL-3.0-only
// The key that signs internal apps' tickets (CIRCLECHAT_APP_TICKET_KEY, server/src/apptickets.ts).
//   node tools/app-ticket-key.ts --generate <path>   writes a new Ed25519 private key (PEM, mode 0600);
//                                                    refuses a path that exists
//   node tools/app-ticket-key.ts --public <path>     prints the public key (SPKI PEM) and its kid, for
//                                                    the apps that check the tickets
// Neither ever prints the private key.
import { generateKeyPairSync, createPublicKey } from "node:crypto";
import { existsSync, writeFileSync, chmodSync } from "node:fs";
import { keyId, readTicketKey } from "../server/src/apptickets.ts";

const [what, file] = process.argv.slice(2);
const usage = () => {
  console.error("Usage: node tools/app-ticket-key.ts --generate <path> | --public <path>");
  process.exit(2);
};
if (!file) usage();

function showPublic(path: string): void {
  const key = readTicketKey(path);
  process.stdout.write(createPublicKey(key).export({ type: "spki", format: "pem" }).toString());
  console.log(`kid: ${keyId(key)}`);
}

try {
  if (what === "--generate") {
    if (existsSync(file)) throw new Error(`${file} already exists; nothing was written`);
    const { privateKey } = generateKeyPairSync("ed25519");
    writeFileSync(file, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600, flag: "wx" });
    chmodSync(file, 0o600);
    console.log(`Wrote a new Ed25519 private key to ${file}. Its public key:`);
    showPublic(file);
  } else if (what === "--public") showPublic(file);
  else usage();
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
