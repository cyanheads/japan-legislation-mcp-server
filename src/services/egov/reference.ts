/**
 * @fileoverview e-Gov query vocabulary shared by the catalog and offline reference.
 * @module services/egov/reference
 */

import { z } from '@cyanheads/mcp-ts-core';

/** Official API specification for the codes below. */
export const specificationUrl = 'https://laws.e-gov.go.jp/api/2/swagger-ui/lawapi-v2.yaml';

/** Earliest supported date for point-in-time reads. */
export const coverageFloor = '2017-04-01';

/** Elementary law types and their Japanese names. These also serve as law-number types. */
export const lawNumberTypes = {
  Constitution: '憲法',
  Act: '法律',
  CabinetOrder: '政令',
  ImperialOrder: '勅令',
  MinisterialOrdinance: '府省令',
  Rule: '規則',
  Misc: 'その他',
} as const;

/** Law types accepted by filters, including the compound Potsdam classifications. */
export const lawTypes = {
  ...lawNumberTypes,
  'Act,ImperialOrder': '法律・勅令（ポツダム命令）',
  'Act,CabinetOrder': '法律・政令（ポツダム命令）',
  'Act,MinisterialOrdinance': '法律・府省令（ポツダム命令）',
} as const;

/** All official 事項別分類 codes. */
export const categories = {
  '001': '憲法',
  '002': '刑事',
  '003': '財務通則',
  '004': '水産業',
  '005': '観光',
  '006': '国会',
  '007': '警察',
  '008': '国有財産',
  '009': '鉱業',
  '010': '郵務',
  '011': '行政組織',
  '012': '消防',
  '013': '国税',
  '014': '工業',
  '015': '電気通信',
  '016': '国家公務員',
  '017': '国土開発',
  '018': '事業',
  '019': '商業',
  '020': '労働',
  '021': '行政手続',
  '022': '土地',
  '023': '国債',
  '024': '金融・保険',
  '025': '環境保全',
  '026': '統計',
  '027': '都市計画',
  '028': '教育',
  '029': '外国為替・貿易',
  '030': '厚生',
  '031': '地方自治',
  '032': '道路',
  '033': '文化',
  '034': '陸運',
  '035': '社会福祉',
  '036': '地方財政',
  '037': '河川',
  '038': '産業通則',
  '039': '海運',
  '040': '社会保険',
  '041': '司法',
  '042': '災害対策',
  '043': '農業',
  '044': '航空',
  '045': '防衛',
  '046': '民事',
  '047': '建築・住宅',
  '048': '林業',
  '049': '貨物運送',
  '050': '外事',
} as const;

/** Numeric classification codes accepted by the e-Gov API. */
export const categoryCodeSchema = z.enum(Object.keys(categories) as (keyof typeof categories)[]);

/** Public law-type filter vocabulary. Compound values are exact catalog classifications. */
export const lawTypeSchema = z.enum(Object.keys(lawTypes) as (keyof typeof lawTypes)[]);

/** Add year_offset to an era year. Meiji's date is the Gregorian proclamation date. */
export const eras = [
  { code: 'Meiji', label: '明治', start_date: '1868-10-23', year_offset: 1867 },
  { code: 'Taisho', label: '大正', start_date: '1912-07-30', year_offset: 1911 },
  { code: 'Showa', label: '昭和', start_date: '1926-12-25', year_offset: 1925 },
  { code: 'Heisei', label: '平成', start_date: '1989-01-08', year_offset: 1988 },
  { code: 'Reiwa', label: '令和', start_date: '2019-05-01', year_offset: 2018 },
] as const;

/** e-Gov revision status code and Japanese label. */
export const revisionStatusLabels = {
  CurrentEnforced: '現行施行法令',
  PreviousEnforced: '過去施行法令',
  UnEnforced: '未施行法令',
  Repeal: '廃止法令（廃止・失効・実効性喪失）',
} as const;

/** e-Gov repeal status code and Japanese label. */
export const repealStatusLabels = {
  None: '廃止・失効等の状態なし',
  Repeal: '廃止',
  Expire: '失効',
  Suspend: '停止',
  LossOfEffectiveness: '実効性喪失',
} as const;

/** Accepted revision status filter values. */
export const revisionStatuses = Object.keys(
  revisionStatusLabels,
) as (keyof typeof revisionStatusLabels)[];

/** Accepted repeal status filter values. */
export const repealStatuses = Object.keys(
  repealStatusLabels,
) as (keyof typeof repealStatusLabels)[];
