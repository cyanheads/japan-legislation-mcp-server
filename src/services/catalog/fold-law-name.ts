/** ASCII width and case comparison for published Japanese law titles and abbreviations. */

/** Fold printable full-width ASCII and ASCII letter case for comparisons only. */
export function foldLawName(name: string): string {
  return name.replace(/[A-Z！-～]/gu, (character) => {
    const codePoint = character.charCodeAt(0);
    return (
      codePoint >= 0xff01 ? String.fromCharCode(codePoint - 0xfee0) : character
    ).toLowerCase();
  });
}
