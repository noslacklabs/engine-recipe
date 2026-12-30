// Replacing malformed UTF-8 can make a decoded reply larger than its raw bytes.
// encodeInto also stops before a partial code point at the reply boundary.
/**
 * A stream's bytes as text. Bytes that are not UTF-8 become U+FFFD and the reply says so (valid: false), so a grader
 * can refuse them instead of comparing replacement characters. `cut` drops a character the output cap split. A
 * leading U+FEFF is kept (ignoreBOM): it is a character the program wrote (e9-trial.md section 6.12).
 */
export function decodeOutput(bytes, cut = false) {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes, { stream: cut }), valid: true };
  } catch {
    return { text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes, { stream: cut }), valid: false };
  }
}

export function boundedText(bytes, budget, dropPartial = false) {
  const text = new TextDecoder().decode(bytes, { stream: dropPartial });
  const { read, written } = new TextEncoder().encodeInto(text, new Uint8Array(budget));
  return { text: text.slice(0, read), size: written, clipped: read < text.length };
}
