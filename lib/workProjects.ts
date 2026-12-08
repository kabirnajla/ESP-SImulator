import { COMPONENT_CATALOG, ESP32_BOARD_DIMS } from './esp32Pinout';
import { DEFAULT_ENCLOSURE_CONFIG } from './enclosureBuilder';
import { mergeTemplateIntoWorkspace } from './templates';
import { getGlbAssetById } from './glbCatalog';
import type {
  CloudProjectKind,
  CloudProjectRecord,
  CloudProjectVisibility,
} from './firebaseSchemas';
import { generateSafeFirestoreId, sanitizeBoardPose, sanitizeTags } from './firebaseSchemas';
import type {
  BoardPose,
  EnclosureConfig,
  EnclosureStyle,
  Language,
  PlacedComponent,
  StarterPreset,
  WireConnection,
  WireEndpointRef,
} from './types';

export const LOCAL_WORKS_STORAGE_KEY = 'esp32_studio_local_works_v1';

export type WorkSource = 'cloud' | 'local';
export type WorkPreviewMode = 'circuit_case' | 'circuit';

export interface WorkItem extends CloudProjectRecord {
  source: WorkSource;
}

export interface WorkCardSummary {
  primaryBoardName: string;
  partCount: number;
  propCount: number;
  wireCount: number;
  firmwareKind: 'Arduino C++' | 'MicroPython' | 'RISC-V ASM';
  partNamesText: string;
  caseStyle: EnclosureStyle;
  caseStyleTh: string;
  caseStyleEn: string;
  outerWidthMm: number;
  outerLengthMm: number;
  outerHeightMm: number;
  hasLid: boolean;
  estFilamentGrams: number;
  estPrintMinutes: number;
}

export interface BomLineItem {
  category: 'mcu' | 'component' | 'wiring' | 'fastener' | 'enclosure';
  nameTh: string;
  nameEn: string;
  spec: string;
  qty: number;
  unitTh: string;
  unitEn: string;
}

export interface WiringLineItem {
  index: number;
  fromLabel: string;
  toLabel: string;
  color: string;
  signalRole: 'power' | 'ground' | 'signal' | 'bus';
}

export interface ProjectBuildPackReport {
  summary: WorkCardSummary;
  bom: BomLineItem[];
  wiring: WiringLineItem[];
}

const CASE_STYLE_LABELS: Record<EnclosureStyle, { th: string; en: string }> = {
  snap_fit: { th: 'ฝาล็อก Snap-Fit', en: 'Snap-Fit Case' },
  screw_lid: { th: 'สกรู M3 มุมกล่อง', en: 'M3 Screw Lid' },
  flanged_mount: { th: 'มีหูยึดผนัง Flange', en: 'Flanged Mount' },
  sloped_console: { th: 'คอนโซลหน้าเอียง', en: 'Sloped Console' },
  split_ribbed: { th: 'กล่องเสริมครีบแข็งแรง', en: 'Ribbed Heavy-Duty' },
  desk_stand: { th: 'ขาตั้งโต๊ะ Desk Stand', en: 'Desk Stand' },
  open_frame: { th: 'ถาดเฟรมเปิด Open Frame', en: 'Open Frame Tray' },
};

export function detectFirmwareKind(
  code: string,
): 'Arduino C++' | 'MicroPython' | 'RISC-V ASM' {
  const src = String(code ?? '');
  if (/^\s*;|^\s*\.text\b|\baddi\b|\blui\b|\bjal\b/m.test(src)) {
    return 'RISC-V ASM';
  }
  if (/^\s*(from\s+machine\s+import|import\s+machine\b|import\s+utime\b|def\s+\w+\s*\()/m.test(src)) {
    return 'MicroPython';
  }
  return 'Arduino C++';
}

export function normalizeEnclosureConfig(
  raw?: Partial<EnclosureConfig> | null,
): EnclosureConfig {
  return {
    ...DEFAULT_ENCLOSURE_CONFIG,
    ...(raw ?? {}),
    customCutouts: Array.isArray(raw?.customCutouts) ? raw!.customCutouts : [],
  };
}

export function computeWorkCardSummary(
  project: {
    boardPresent: boolean;
    code: string;
    components: PlacedComponent[];
    extraWires: WireConnection[];
    enclosureConfig?: Partial<EnclosureConfig> | null;
  },
  lang: Language = 'th',
): WorkCardSummary {
  const comps = project.components ?? [];
  const props = comps.filter((c) => COMPONENT_CATALOG[c.type]?.category === 'prop');
  const activeComps = comps.filter((c) => COMPONENT_CATALOG[c.type]?.category !== 'prop');
  const secondaryMcu = activeComps.find((c) => COMPONENT_CATALOG[c.type]?.category === 'mcu');

  const primaryBoardName = project.boardPresent
    ? 'ESP32 DevKit V1'
    : secondaryMcu
      ? COMPONENT_CATALOG[secondaryMcu.type]?.nameEn ?? secondaryMcu.label
      : lang === 'th'
        ? 'ไม่ใช้บอร์ดหลัก'
        : 'No MCU';

  const pinMapWireCount = comps.reduce(
    (acc, c) => acc + Object.values(c.pinMap ?? {}).filter(Boolean).length,
    0,
  );
  const wireCount = pinMapWireCount + (project.extraWires?.length ?? 0);

  const uniqueNames = Array.from(
    new Set(
      activeComps.map((c) => {
        if (c.type === 'cad_glb' && c.cadAssetId) {
          return getGlbAssetById(c.cadAssetId)?.nameEn ?? c.label;
        }
        const spec = COMPONENT_CATALOG[c.type];
        return spec ? (lang === 'th' ? spec.nameTh : spec.nameEn) : c.label;
      }),
    ),
  );

  const cfg = normalizeEnclosureConfig(project.enclosureConfig);
  const innerW = Math.max(34, cfg.innerWidthMm);
  const innerL = Math.max(50, cfg.innerLengthMm);
  const rawH = Math.max(14, cfg.innerHeightMm);
  const innerH = cfg.style === 'open_frame' ? Math.min(rawH, 18) : rawH;
  const wall = Math.max(1.2, cfg.wallThicknessMm);
  const floorT = Math.max(1.2, cfg.floorThicknessMm);
  const hasLid = cfg.style !== 'open_frame' && cfg.lidStyle !== 'none';
  const lidT = hasLid ? Math.max(1.2, cfg.lidThicknessMm) : 0;

  const outerWidthMm = Number((innerW + 2 * wall).toFixed(1));
  const outerLengthMm = Number((innerL + 2 * wall).toFixed(1));
  const outerHeightMm = Number((innerH + floorT + lidT).toFixed(1));

  // Fast analytical shell + floor + lid volume estimate (mm^3 -> cm^3 -> PLA 1.24 g/cm^3)
  const floorVolMm3 = outerWidthMm * outerLengthMm * floorT;
  const perimeterMm = 2 * (innerW + innerL) + 4 * wall;
  const wallVolMm3 = perimeterMm * wall * innerH;
  const lidVolMm3 = hasLid ? outerWidthMm * outerLengthMm * lidT * 0.88 : 0;
  const mountsVolMm3 =
    (cfg.includePcbStandoffs ? 1400 : 0) +
    (cfg.includeComponentBrackets ? Math.min(activeComps.length, 6) * 550 : 0);
  const totalVolCm3 = (floorVolMm3 + wallVolMm3 + lidVolMm3 + mountsVolMm3) / 1000;
  const estFilamentGrams = Number((totalVolCm3 * 1.24).toFixed(1));
  const estPrintMinutes = Math.max(12, Math.round(totalVolCm3 * 2.4 + 8));

  const styleLabels = CASE_STYLE_LABELS[cfg.style] ?? CASE_STYLE_LABELS.snap_fit;

  return {
    primaryBoardName,
    partCount: activeComps.length,
    propCount: props.length,
    wireCount,
    firmwareKind: detectFirmwareKind(project.code),
    partNamesText:
      uniqueNames.slice(0, 6).join(' · ') +
      (uniqueNames.length > 6 ? ` (+${uniqueNames.length - 6})` : ''),
    caseStyle: cfg.style,
    caseStyleTh: styleLabels.th,
    caseStyleEn: styleLabels.en,
    outerWidthMm,
    outerLengthMm,
    outerHeightMm,
    hasLid,
    estFilamentGrams,
    estPrintMinutes,
  };
}

function formatEndpointLabel(
  ep: WireEndpointRef,
  compById: Map<string, PlacedComponent>,
): string {
  if (ep.kind === 'esp32') {
    return `ESP32.${ep.pinLabel}`;
  }
  const comp = compById.get(ep.compId);
  const compName = comp?.label ?? ep.compId;
  const spec = comp ? COMPONENT_CATALOG[comp.type] : undefined;
  const pinDef = spec?.pins.find((p) => p.key === ep.pinKey);
  return `${compName}.${pinDef?.label ?? ep.pinKey}`;
}

function classifyWireRole(keyOrPin: string): WiringLineItem['signalRole'] {
  const low = keyOrPin.toLowerCase();
  if (/(gnd|cathode|neg|_n\b)/.test(low)) return 'ground';
  if (/(vcc|3v3|5v|vin|hv|out_pos|load_pos|_p\b)/.test(low)) return 'power';
  if (/(sda|scl|tx|rx|mosi|miso|sck|cs)/.test(low)) return 'bus';
  return 'signal';
}

export function generateProjectBuildPack(
  project: {
    boardPresent: boolean;
    code: string;
    components: PlacedComponent[];
    extraWires: WireConnection[];
    enclosureConfig?: Partial<EnclosureConfig> | null;
  },
  lang: Language = 'th',
): ProjectBuildPackReport {
  const summary = computeWorkCardSummary(project, lang);
  const cfg = normalizeEnclosureConfig(project.enclosureConfig);
  const comps = project.components ?? [];
  const compById = new Map(comps.map((c) => [c.id, c]));

  const bom: BomLineItem[] = [];
  if (project.boardPresent) {
    bom.push({
      category: 'mcu',
      nameTh: 'บอร์ดไมโครคอนโทรลเลอร์ ESP32 DevKit V1 (30-Pin)',
      nameEn: 'ESP32 DevKit V1 (30-Pin) Development Board',
      spec: `${ESP32_BOARD_DIMS.widthMm}×${ESP32_BOARD_DIMS.lengthMm} mm · USB-C / 3.3V Logic`,
      qty: 1,
      unitTh: 'บอร์ด',
      unitEn: 'pcs',
    });
  }

  const grouped = new Map<
    string,
    {
      comp: PlacedComponent;
      qty: number;
    }
  >();
  for (const comp of comps) {
    const spec = COMPONENT_CATALOG[comp.type];
    if (spec?.category === 'prop') continue;
    const key = [
      comp.type,
      comp.cadAssetId ?? '',
      comp.resistanceOhm ?? '',
      comp.color ?? '',
    ].join('|');
    const existing = grouped.get(key);
    if (existing) {
      existing.qty += 1;
    } else {
      grouped.set(key, { comp, qty: 1 });
    }
  }

  for (const { comp, qty } of grouped.values()) {
    const spec = COMPONENT_CATALOG[comp.type];
    const isGlb = comp.type === 'cad_glb' && comp.cadAssetId;
    const glbAsset = isGlb ? getGlbAssetById(comp.cadAssetId!) : null;
    const extraSpec: string[] = [];
    if (spec?.specTag) extraSpec.push(spec.specTag);
    if (typeof comp.resistanceOhm === 'number') extraSpec.push(`${comp.resistanceOhm} Ω`);
    if (comp.type === 'led' && comp.color) extraSpec.push(comp.color);

    bom.push({
      category: spec?.category === 'mcu' ? 'mcu' : 'component',
      nameTh: glbAsset ? glbAsset.nameTh : spec?.nameTh ?? comp.label,
      nameEn: glbAsset ? glbAsset.nameEn : spec?.nameEn ?? comp.label,
      spec: extraSpec.join(' · ') || `${comp.type}`,
      qty,
      unitTh: 'ชิ้น',
      unitEn: 'pcs',
    });
  }

  const wiring: WiringLineItem[] = [];
  let wireIdx = 1;
  for (const comp of comps) {
    const spec = COMPONENT_CATALOG[comp.type];
    for (const [pinKey, targetLabel] of Object.entries(comp.pinMap ?? {})) {
      if (!targetLabel) continue;
      const pinDef = spec?.pins.find((p) => p.key === pinKey);
      const role = classifyWireRole(`${pinKey} ${targetLabel}`);
      const color =
        role === 'ground'
          ? 'Black / GND'
          : role === 'power'
            ? 'Red / VCC'
            : role === 'bus'
              ? 'Blue / Bus'
              : 'Orange / GPIO';
      wiring.push({
        index: wireIdx++,
        fromLabel: `ESP32.${targetLabel}`,
        toLabel: `${comp.label}.${pinDef?.label ?? pinKey}`,
        color,
        signalRole: role,
      });
    }
  }

  for (const ew of project.extraWires ?? []) {
    const fromLabel = formatEndpointLabel(ew.from, compById);
    const toLabel = formatEndpointLabel(ew.to, compById);
    wiring.push({
      index: wireIdx++,
      fromLabel,
      toLabel,
      color: ew.color ?? '#0EA5E9',
      signalRole: classifyWireRole(`${fromLabel} ${toLabel}`),
    });
  }

  if (wiring.length > 0) {
    bom.push({
      category: 'wiring',
      nameTh: 'สายไฟจัมเปอร์ DuPont (Male-Female / Male-Male)',
      nameEn: 'DuPont Jumper Wires (Mixed M-F / M-M)',
      spec: `${wiring.length} เส้นตามผังต่อสาย`,
      qty: wiring.length,
      unitTh: 'เส้น',
      unitEn: 'wires',
    });
  }

  // Fasteners inferred from Enclosure CAD settings
  const pcbScrewSizeLabel =
    cfg.pcbScrewSize === 'M2' ? 'M2×6mm' : cfg.pcbScrewSize === 'M3' ? 'M3×6mm' : 'M2.5×6mm';
  if (
    cfg.includePcbStandoffs &&
    (cfg.pcbMountType === 'standoff_m25' || cfg.pcbMountType === 'screw_clamps') &&
    project.boardPresent
  ) {
    bom.push({
      category: 'fastener',
      nameTh: `น็อตสกรูยึดบอร์ด PCB (${pcbScrewSizeLabel})`,
      nameEn: `PCB Mounting Screws (${pcbScrewSizeLabel})`,
      spec: cfg.pcbMountType,
      qty: 4,
      unitTh: 'ตัว',
      unitEn: 'pcs',
    });
  }
  if (cfg.style === 'screw_lid') {
    bom.push({
      category: 'fastener',
      nameTh: 'น็อตสกรูปิดฝากล่อง M3×10mm',
      nameEn: 'Enclosure Lid Corner Screws (M3×10mm)',
      spec: '4 มุมกล่อง Screw Lid',
      qty: 4,
      unitTh: 'ตัว',
      unitEn: 'pcs',
    });
  }

  bom.push({
    category: 'enclosure',
    nameTh: `ชิ้นงานพิมพ์ 3D กล่องอุปกรณ์ (${summary.caseStyleTh})`,
    nameEn: `3D Printed Enclosure (${summary.caseStyleEn})`,
    spec: `${summary.outerWidthMm}×${summary.outerLengthMm}×${summary.outerHeightMm} mm · ~${summary.estFilamentGrams} g PLA (~${summary.estPrintMinutes} min)`,
    qty: summary.hasLid ? 2 : 1,
    unitTh: summary.hasLid ? 'ชิ้น (ฐาน+ฝา)' : 'ชิ้น (ฐาน)',
    unitEn: summary.hasLid ? 'parts (Base+Lid)' : 'part (Base)',
  });

  return { summary, bom, wiring };
}

export function formatBuildGuideMarkdown(
  report: ProjectBuildPackReport,
  meta: {
    title: string;
    authorName?: string;
    description?: string;
    labNote?: string;
  },
  lang: Language = 'th',
): string {
  const lines: string[] = [];
  const isTh = lang === 'th';

  lines.push(`# ${meta.title}`);
  if (meta.authorName) lines.push(isTh ? `ผู้สร้าง: ${meta.authorName}` : `Author: ${meta.authorName}`);
  if (meta.description) lines.push('', meta.description);
  lines.push('');
  lines.push(isTh ? '## สรุปสเปกโปรเจกต์' : '## Project Specifications');
  lines.push(`- MCU: ${report.summary.primaryBoardName}`);
  lines.push(
    isTh
      ? `- อุปกรณ์: ${report.summary.partCount} ชิ้น · สายไฟ: ${report.summary.wireCount} เส้น · Firmware: ${report.summary.firmwareKind}`
      : `- Parts: ${report.summary.partCount} · Wires: ${report.summary.wireCount} · Firmware: ${report.summary.firmwareKind}`,
  );
  lines.push(
    isTh
      ? `- กล่อง 3D: ${report.summary.caseStyleTh} (${report.summary.outerWidthMm} × ${report.summary.outerLengthMm} × ${report.summary.outerHeightMm} mm) · ~${report.summary.estFilamentGrams} g PLA (~${report.summary.estPrintMinutes} นาที)`
      : `- 3D Case: ${report.summary.caseStyleEn} (${report.summary.outerWidthMm} × ${report.summary.outerLengthMm} × ${report.summary.outerHeightMm} mm) · ~${report.summary.estFilamentGrams} g PLA (~${report.summary.estPrintMinutes} min)`,
  );

  lines.push('', isTh ? '## รายการอุปกรณ์และน็อต (BOM)' : '## Bill of Materials (BOM)');
  lines.push(isTh ? '| รายการ | สเปก | จำนวน |' : '| Item | Spec | Qty |');
  lines.push('| --- | --- | --- |');
  for (const item of report.bom) {
    const label = isTh ? item.nameTh : item.nameEn;
    const unit = isTh ? item.unitTh : item.unitEn;
    lines.push(`| ${label} | ${item.spec || '-'} | ${item.qty} ${unit} |`);
  }

  lines.push('', isTh ? '## ตารางต่อสายไฟ (Pin-to-Pin Wiring)' : '## Pin-to-Pin Wiring Schedule');
  if (report.wiring.length === 0) {
    lines.push(isTh ? '_ยังไม่มีสายไฟที่เชื่อมต่อไว้_' : '_No jumper wires connected._');
  } else {
    lines.push(isTh ? '| # | ต้นทาง | ปลายทาง | สี / หน้าที่ |' : '| # | From | To | Color / Role |');
    lines.push('| --- | --- | --- | --- |');
    for (const w of report.wiring) {
      lines.push(`| ${w.index} | \`${w.fromLabel}\` | \`${w.toLabel}\` | ${w.color} |`);
    }
  }

  if (meta.labNote) {
    lines.push('', isTh ? '## โน้ตเพิ่มเติม / Lab Note' : '## Notes / Lab Instructions', meta.labNote);
  }

  return lines.join('\n');
}

export function mergeWorkIntoWorkspace(opts: {
  work: {
    id: string;
    title: string;
    description?: string;
    boardPose: BoardPose;
    code: string;
    components: PlacedComponent[];
    extraWires: WireConnection[];
  };
  existingBoardPose: BoardPose;
  existingBoardPresent: boolean;
  existingComponents: PlacedComponent[];
  existingExtraWires: WireConnection[];
  existingCode: string;
  idSuffix?: string;
}) {
  const pseudoPreset: StarterPreset = {
    id: opts.work.id,
    titleTh: opts.work.title,
    titleEn: opts.work.title,
    descTh: opts.work.description ?? '',
    descEn: opts.work.description ?? '',
    boardPose: opts.work.boardPose,
    code: opts.work.code,
    components: opts.work.components,
    extraWires: opts.work.extraWires,
  };
  return mergeTemplateIntoWorkspace({
    preset: pseudoPreset,
    existingBoardPose: opts.existingBoardPose,
    existingBoardPresent: opts.existingBoardPresent,
    existingComponents: opts.existingComponents,
    existingExtraWires: opts.existingExtraWires,
    existingCode: opts.existingCode,
    idSuffix: opts.idSuffix,
  });
}

export function slugifyFilename(raw: string, fallback = 'esp32-work'): string {
  const clean = String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9ก-๙_-]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return clean || fallback;
}

export function loadLocalWorks(): WorkItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(LOCAL_WORKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.id === 'string' && Array.isArray(item.components))
      .map((item) => ({
        ...(item as CloudProjectRecord),
        source: 'local' as const,
      }))
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  } catch {
    return [];
  }
}

export function saveLocalWork(params: {
  existingId?: string | null;
  title: string;
  description?: string;
  kind?: CloudProjectKind;
  visibility?: CloudProjectVisibility;
  boardPresent: boolean;
  boardPose: BoardPose;
  code: string;
  boardCodes?: Record<string, string>;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  enclosureConfig: EnclosureConfig;
  tags?: string[];
  labNote?: string;
  remixedFromId?: string;
  remixedFromTitle?: string;
  ownerName?: string;
}): WorkItem {
  const existing = loadLocalWorks();
  const now = Date.now();
  const match = params.existingId ? existing.find((w) => w.id === params.existingId) : undefined;
  const id = match?.id ?? generateSafeFirestoreId('local');
  const nextItem: WorkItem = {
    id,
    source: 'local',
    ownerId: 'local_browser',
    ownerName: params.ownerName?.trim() || 'Local Maker',
    title: params.title.trim() || 'โปรเจกต์ใหม่',
    description: (params.description ?? '').trim(),
    kind: params.kind ?? 'project',
    visibility: 'private',
    boardPresent: Boolean(params.boardPresent),
    boardPose: sanitizeBoardPose(params.boardPose),
    code: String(params.code ?? ''),
    boardCodes: { ...(params.boardCodes ?? {}) },
    components: params.components.map((c) => ({ ...c, pinMap: { ...c.pinMap } })),
    extraWires: params.extraWires.map((w) => ({ ...w })),
    enclosureConfig: normalizeEnclosureConfig(params.enclosureConfig),
    tags: sanitizeTags(params.tags ?? []),
    labNote: (params.labNote ?? '').trim(),
    remixedFromId: params.remixedFromId,
    remixedFromTitle: params.remixedFromTitle,
    createdAtMs: match?.createdAtMs ?? now,
    updatedAtMs: now,
  };

  const nextList = [nextItem, ...existing.filter((w) => w.id !== id)].slice(0, 40);
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(LOCAL_WORKS_STORAGE_KEY, JSON.stringify(nextList));
    } catch {
      // Ignore quota exceeded
    }
  }
  return nextItem;
}

export function deleteLocalWork(workId: string): WorkItem[] {
  const existing = loadLocalWorks();
  const next = existing.filter((w) => w.id !== workId);
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(LOCAL_WORKS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota exceeded
    }
  }
  return next;
}
