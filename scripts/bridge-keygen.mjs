// Makes an Ed25519 key pair for dalang-bridge.
//   public  -> wrangler.jsonc vars.DALANG_BRIDGE_PUBLIC_KEY (not a secret)
//   private -> DALANG_BRIDGE_PRIVATE_KEY on the Mac mini only (raw 32-byte seed, base64, same format as the HRMS Bridge)
import { generateKeyPairSync } from "node:crypto";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const pub = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
const seed = privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32);
console.log(`DALANG_BRIDGE_PUBLIC_KEY=${pub.toString("base64")}`);
console.log(`DALANG_BRIDGE_PRIVATE_KEY=${seed.toString("base64")}`);
