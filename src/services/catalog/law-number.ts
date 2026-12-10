/**
 * @fileoverview Parse published and cited Japanese law numbers.
 * @module services/catalog/law-number
 */

import { z } from '@cyanheads/mcp-ts-core';

import { eras } from '@/services/egov/reference.js';
import { parseJapaneseNumber } from '@/services/law/provision-address.js';

const numberToken = '[0-9〇零一二三四五六七八九十百千]+';
const citationPattern = new RegExp(
  `^(明治|大正|昭和|平成|令和)?(元|${numberToken})年(?:(${numberToken})月(${numberToken})日)?(?:(.*?)第(${numberToken})号|(憲法)|(人事院規則)((?:${numberToken}[-―‐−－])+${numberToken}))$`,
  'u',
);

/** A numbered instrument with its exact issuer label and optional promulgation date. */
export function parseLawNumber(value: string) {
  const match = citationPattern.exec(value.normalize('NFKC').replace(/\s/gu, ''));
  if (!match?.[2]) return;

  const eraIndex = eras.findIndex(({ label }) => label === match[1]);
  const era = eras[eraIndex];
  const year = match[2] === '元' && era ? 1 : parseJapaneseNumber(match[2]);
  const issuer = match[5] ?? match[7] ?? match[8];
  if (!year || issuer === undefined || (!era && year < 1000)) return;
  const serialTokens = match[6] ? [match[6]] : (match[9]?.split(/[-―‐−－]/u) ?? []);
  const serials = serialTokens.map(parseJapaneseNumber);
  if (serials.includes(undefined)) return;
  const serialLabel = match[6] ? `第${serials[0]}号` : serials.join('―');

  const gregorianYear = year + (era?.year_offset ?? 0);
  if (gregorianYear > 9999) return;

  let date: string | undefined;
  let dateLabel = '';
  if (match[3] && match[4]) {
    const month = parseJapaneseNumber(match[3]);
    const day = parseJapaneseNumber(match[4]);
    if (!month || !day) return;
    date = `${gregorianYear}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if (!z.iso.date().safeParse(date).success) return;
    const followingEra = eras[eraIndex + 1];
    if (era && (date < era.start_date || (followingEra && date >= followingEra.start_date))) {
      return;
    }
    dateLabel = `${month}月${day}日`;
  }

  return {
    era: era?.code,
    year,
    gregorianYear,
    date,
    issuer,
    serialKey: serials.join('_'),
    arabic: `${era?.label ?? ''}${year}年${dateLabel}${issuer}${serialLabel}`,
  };
}

const actBillOrigins = ['0000000', '1000000', '0100000'] as const;
const actSerialPattern = /^[1-9]\d{0,2}$/u;

/**
 * Derive candidate 15-character e-Gov Act IDs grouped by matching Japanese era.
 * Each era group orders bill-origin codes by corpus frequency: Cabinet, House of
 * Representatives, then House of Councillors.
 */
export function amendingActCandidates(
  value: string,
): { date?: string; eraGroups: string[][] } | undefined {
  const parsed = parseLawNumber(value);
  if (parsed?.issuer !== '法律' || !actSerialPattern.test(parsed.serialKey)) {
    return undefined;
  }
  const serial = parsed.serialKey.padStart(3, '0');
  const eraGroups: string[][] = [];

  for (const [index, era] of eras.entries()) {
    const nextEra = eras[index + 1];
    const nextStartYear = nextEra ? Number(nextEra.start_date.slice(0, 4)) : Infinity;
    if (parsed.era) {
      if (era.code !== parsed.era || parsed.gregorianYear > nextStartYear) continue;
    } else if (parsed.date) {
      if (parsed.date < era.start_date || (nextEra && parsed.date >= nextEra.start_date)) {
        continue;
      }
    } else {
      const startYear = Number(era.start_date.slice(0, 4));
      if (parsed.gregorianYear < startYear || parsed.gregorianYear > nextStartYear) continue;
    }

    const eraYear = parsed.gregorianYear - era.year_offset;
    if (eraYear < 1 || eraYear > 99) continue;
    const prefix = `${index + 1}${String(eraYear).padStart(2, '0')}AC`;
    eraGroups.push(actBillOrigins.map((origin) => `${prefix}${origin}${serial}`));
  }

  if (!eraGroups.length) return undefined;
  return { ...(parsed.date && { date: parsed.date }), eraGroups };
}
