export const documentByteLimit = 512_000;
const utf8 = new TextEncoder();

export function fitsDocument(text: string, limit = documentByteLimit): boolean {
    return text.length * 3 <= limit || (text.length <= limit && utf8.encode(text).byteLength <= limit);
}
