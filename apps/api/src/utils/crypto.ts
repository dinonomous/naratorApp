function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

// AES-256-GCM unwrap under MODEL_KEY_MASTER, base64(iv‖ciphertext‖tag) — the
// same WebCrypto layout apps/desktop/main/ml/modelFormat.ts's wrapKey writes.
// Duplicated rather than imported: that file is Node (touches node:fs) and
// this runs in Workers; the two sides only need to agree on the wire format.
export async function unwrapModelKey(wrapped: string, masterB64: string): Promise<string> {
  const master = base64ToBytes(masterB64);
  const raw = base64ToBytes(wrapped);
  const masterKey = await crypto.subtle.importKey("raw", master, "AES-GCM", false, ["decrypt"]);
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.subarray(0, 12) }, masterKey, raw.subarray(12));
  return bytesToBase64(new Uint8Array(plaintext));
}
