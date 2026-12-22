export type PasteChoice =
  | { kind: 'default' }
  | { kind: 'images' }
  | { kind: 'text'; text: string }
  | { kind: 'text-unavailable' }

/** Decide which representation to use when a clipboard source supplies both text and images. */
export function choosePasteContent(plainText: string, imageCount: number, pasteAsText: boolean): PasteChoice {
  if (pasteAsText) {
    return plainText ? { kind: 'text', text: plainText } : { kind: 'text-unavailable' }
  }
  return imageCount > 0 ? { kind: 'images' } : { kind: 'default' }
}
