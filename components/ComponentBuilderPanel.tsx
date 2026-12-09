'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  Plus,
  Trash2,
  RotateCw,
  Rotate3d,
  Cpu,
  Move,
  Cable,
  MousePointer2,
  Compass,
  Crosshair,
  Info,
  Search,
  X,
  CircuitBoard,
  Monitor,
  Radar,
  Thermometer,
  Waves,
  Sun,
  Eye,
  Lightbulb,
  Volume2,
  Sparkles,
  ToggleLeft,
  SlidersHorizontal,
  Cog,
  Droplets,
  Bot,
  Power,
  BatteryCharging,
  HardDrive,
  Grid3X3,
  Box,
  Car,
  GlassWater,
  RotateCcw,
  Zap,
  Gauge,
  Activity,
  Layers,
  Plug,
  CheckCircle2,
  AlertTriangle,
  FlipVertical2,
} from 'lucide-react';
import {
  COMPONENT_CATALOG,
  getComponentPinDefs,
  SELECTABLE_GPIO_PINS,
} from '@/lib/esp32Pinout';
import {
  GLB_CATALOG,
  GlbCategory,
  USABLE_GLB_CATALOG,
  USABLE_GLB_CATEGORY_COUNTS,
  USABLE_GLB_CATEGORY_ORDER,
  getGlbAssetById,
} from '@/lib/glbCatalog';
import type { UiCopy } from '@/lib/i18n/index';
import { getComponentSimulationSupport } from '@/lib/circuitNetlist';
import { getEffectiveRotXDeg, getEffectiveRotZDeg } from '@/lib/layoutPhysics';
import {
  buildHardwareItemPoseFromBoard,
  buildHardwareItemPoseFromComponent,
  evaluatePinMatingForItem,
  getHardwarePhysicalProfile,
  hasUpwardFemaleSockets,
  transformHardwareToWorld,
  type PinMatingReport,
} from '@/lib/pinMatingPhysics';
import { renderCatalogThumbnails } from '@/lib/thumbnailRenderer';
import {
  BoardPose,
  ComponentCatalogItem,
  ComponentType,
  Language,
  PlacedComponent,
  SelectionTarget,
  WireClearanceReport,
  WireClipAnchor,
  WireConnection,
  WireEndpointRef,
  WireRouteMode,
  WireRouteSpec,
} from '@/lib/types';
import {
  makeExtraWireId,
  makePinMapWireId,
  resolveWireRouteSpec,
} from '@/lib/wireOrganizer';
import type { InteractionTool, WireEndpoint } from './Workbench3D';

interface ComponentBuilderPanelProps {
  lang: Language;
  t: UiCopy;
  boardPresent: boolean;
  boardPose: BoardPose;
  onUpdateBoardPose: (pose: BoardPose) => void;
  onRestoreBoard: () => void;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  wireRoutes?: Record<string, WireRouteSpec>;
  wireClips?: WireClipAnchor[];
  wireFitReport?: WireClearanceReport | null;
  onUpdateWireRoute?: (wireId: string, spec: WireRouteSpec | null) => void;
  onDeleteWireClip?: (id: string) => void;
  selection: SelectionTarget;
  onSelect: (target: SelectionTarget, focusCamera?: boolean) => void;
  onFocusSelected: () => void;
  onDeleteSelected: () => void;
  onAddComponent: (type: ComponentType) => void;
  onAddCadAsset: (assetId: string) => void;
  onUpdateComponent: (id: string, patch: Partial<PlacedComponent>) => void;
  onRemoveComponent: (id: string) => void;
  onDisconnectWire: (compId: string, pinKey: string) => void;
  onDisconnectExtraWire: (wireId: string) => void;
  interactionTool: InteractionTool;
  onChangeTool: (tool: InteractionTool) => void;
  pendingWireFrom: WireEndpoint | null;
  onAutoSeat?: (movingId: string) => void;
}

const LED_COLORS = ['#EF4444', '#10B981', '#3B82F6', '#F59E0B', '#F8FAFC'];

type CatalogCategoryId = 'all' | ComponentCatalogItem['category'];

const CATEGORIES: Array<{
  id: CatalogCategoryId;
  th: string;
  en: string;
  sectionTh: string;
  sectionEn: string;
}> = [
  { id: 'all', th: 'ทั้งหมด', en: 'All', sectionTh: 'ทั้งหมด', sectionEn: 'All Hardware' },
  {
    id: 'mcu',
    th: 'บอร์ด MCU/Pi',
    en: 'Boards & Pi',
    sectionTh: 'บอร์ดไมโครคอนโทรลเลอร์ & Raspberry Pi',
    sectionEn: 'Microcontrollers & Raspberry Pi Boards',
  },
  {
    id: 'sensor',
    th: 'เซนเซอร์',
    en: 'Sensors',
    sectionTh: 'เซนเซอร์วัดระยะ แสง อุณหภูมิ & เรดาร์',
    sectionEn: 'Distance, Radar, Temp & Motion Sensors',
  },
  {
    id: 'actuator',
    th: 'มอเตอร์/ปั๊ม',
    en: 'Motors & Arms',
    sectionTh: 'มอเตอร์ ปั๊มน้ำ แขนกล & รีเลย์',
    sectionEn: 'Servos, Water Pumps, Robotic Arms & Relays',
  },
  {
    id: 'display',
    th: 'จอภาพ',
    en: 'Displays',
    sectionTh: 'หน้าจอแสดงผล OLED & LCD',
    sectionEn: 'OLED & LCD Display Modules',
  },
  {
    id: 'output',
    th: 'ไฟ/เสียง',
    en: 'LED & Audio',
    sectionTh: 'หลอดไฟ LED, RGB & ลำโพงเสียง',
    sectionEn: 'LEDs, RGB Rings & Acoustic Buzzers',
  },
  {
    id: 'input',
    th: 'ปุ่ม/วอลุ่ม',
    en: 'Inputs',
    sectionTh: 'ปุ่มกดและตัวหมุนปรับค่า',
    sectionEn: 'Buttons & Rotary Knobs',
  },
  {
    id: 'prop',
    th: 'วัตถุจำลอง',
    en: 'Test Props',
    sectionTh: 'วัตถุ 3D สำหรับทดสอบหน้าเซนเซอร์และปั๊มน้ำ',
    sectionEn: '3D Test Props for Sensors & Pumps',
  },
  {
    id: 'board',
    th: 'บอร์ดต่อสาย',
    en: 'Breadboard/SD',
    sectionTh: 'แผงต่อวงจร Breadboard & โมดูลเก็บข้อมูล',
    sectionEn: 'Prototyping Breadboards & Storage',
  },
  {
    id: 'power',
    th: 'พลังงาน',
    en: 'Power',
    sectionTh: 'แหล่งจ่ายไฟและแบตเตอรี่',
    sectionEn: 'Power & Battery Modules',
  },
];

type UnifiedCategoryId =
  | 'all'
  | 'basic'
  | 'input'
  | 'output'
  | 'sensor'
  | 'board_power'
  | 'cad_prop';

const UNIFIED_CATEGORIES: Array<{
  id: UnifiedCategoryId;
  th: string;
  en: string;
  sectionTh: string;
  sectionEn: string;
}> = [
  { id: 'all', th: 'ทั้งหมด', en: 'All', sectionTh: 'ทั้งหมด', sectionEn: 'All Hardware' },
  {
    id: 'basic',
    th: 'พื้นฐาน',
    en: 'Basic',
    sectionTh: 'พื้นฐาน: Breadboard, MOSFET/ทรานซิสเตอร์, L298N, Level Shifter & คาปาซิเตอร์',
    sectionEn: 'Basic: Breadboard, MOSFET/Transistors, L298N, Level Shifter & Capacitors',
  },
  {
    id: 'input',
    th: 'อินพุต',
    en: 'Input',
    sectionTh: 'อินพุต: ปุ่มกด สวิตช์ & ตัวหมุนปรับค่า (Potentiometer)',
    sectionEn: 'Input: Push Buttons, Switches & Potentiometers',
  },
  {
    id: 'output',
    th: 'เอาต์พุต',
    en: 'Output',
    sectionTh: 'เอาต์พุต: LED, RGB, จอ OLED/LCD, ลำโพง, เซอร์โว, ปั๊มน้ำ, พัดลม & รีเลย์',
    sectionEn: 'Output: LEDs, Displays, Buzzers, Servos, Pumps, Fans & Relays',
  },
  {
    id: 'sensor',
    th: 'เซนเซอร์',
    en: 'Sensors',
    sectionTh: 'เซนเซอร์: DHT22, อัลตราโซนิก, เรดาร์, PIR, แสง, น้ำ, ดิน, แก๊ส & INA219',
    sectionEn: 'Sensors: DHT22, Ultrasonic, Radar, PIR, Light, Soil, Gas & Power',
  },
  {
    id: 'board_power',
    th: 'บอร์ด & ไฟเลี้ยง',
    en: 'Boards & Power',
    sectionTh: 'บอร์ด MCU / Raspberry Pi, MicroSD & ระบบไฟเลี้ยง/แบตเตอรี่/โซลาร์',
    sectionEn: 'MCU / Pi Boards, MicroSD & Power / Battery / Solar Modules',
  },
  {
    id: 'cad_prop',
    th: 'วัตถุ 3D ทดสอบ',
    en: '3D Test Props',
    sectionTh: 'วัตถุจำลองทดสอบ 3D (กล่อง ทดสอบรถ ถังน้ำ)',
    sectionEn: '3D Test Props (Obstacle Box, Rover, Water Tank)',
  },
];

function mapSimTypeToUnified(type: ComponentType): UnifiedCategoryId {
  if (
    type === 'breadboard' ||
    type === 'mosfet_driver' ||
    type === 'npn_transistor' ||
    type === 'motor_driver' ||
    type === 'level_shifter' ||
    type === 'capacitor_module'
  ) {
    return 'basic';
  }
  const cat = COMPONENT_CATALOG[type].category;
  switch (cat) {
    case 'input':
      return 'input';
    case 'output':
    case 'display':
    case 'actuator':
      return 'output';
    case 'sensor':
      return 'sensor';
    case 'mcu':
    case 'power':
    case 'board':
      return 'board_power';
    case 'prop':
      return 'cad_prop';
  }
}

function mapGlbCatToUnified(cat: GlbCategory): UnifiedCategoryId {
  switch (cat) {
    case 'display':
      return 'output';
    case 'maker':
      return 'board_power';
    default:
      return 'cad_prop';
  }
}

function getGlbVisualBadge(cat: GlbCategory, isBoard: boolean): {
  icon: React.ComponentType<{ className?: string }>;
  bg: string;
  fg: string;
} {
  if (isBoard) {
    return { icon: CircuitBoard, bg: 'bg-emerald-50 border-emerald-200', fg: 'text-emerald-700' };
  }
  switch (cat) {
    case 'maker':
    case 'rf':
      return { icon: Cpu, bg: 'bg-orange-50 border-orange-200', fg: 'text-orange-700' };
    case 'display':
      return { icon: Monitor, bg: 'bg-sky-50 border-sky-200', fg: 'text-sky-700' };
    case 'relay':
      return { icon: Power, bg: 'bg-blue-50 border-blue-200', fg: 'text-blue-700' };
    case 'ic':
      return { icon: Cpu, bg: 'bg-indigo-50 border-indigo-200', fg: 'text-indigo-700' };
    case 'led':
      return { icon: Lightbulb, bg: 'bg-red-50 border-red-200', fg: 'text-red-600' };
    case 'buzzer':
      return { icon: Volume2, bg: 'bg-purple-50 border-purple-200', fg: 'text-purple-700' };
    case 'switch':
      return { icon: ToggleLeft, bg: 'bg-stone-100 border-stone-300', fg: 'text-stone-700' };
    case 'resistor':
    case 'capacitor':
      return { icon: Activity, bg: 'bg-amber-50 border-amber-200', fg: 'text-amber-700' };
    case 'usb':
    case 'header':
    case 'socket':
      return { icon: Cable, bg: 'bg-teal-50 border-teal-200', fg: 'text-teal-700' };
  }
}

function getPartVisualBadge(type: ComponentType): {
  icon: React.ComponentType<{ className?: string }>;
  bg: string;
  fg: string;
} {
  switch (type) {
    case 'rpi_5':
    case 'rpi_4b':
    case 'rpi_zero2w':
      return { icon: CircuitBoard, bg: 'bg-rose-50 border-rose-200', fg: 'text-rose-700' };
    case 'rpi_pico_w':
      return { icon: Cpu, bg: 'bg-emerald-50 border-emerald-200', fg: 'text-emerald-700' };
    case 'arduino_uno':
    case 'arduino_mega':
    case 'arduino_nano':
      return { icon: CircuitBoard, bg: 'bg-teal-50 border-teal-200', fg: 'text-teal-700' };
    case 'esp32_s3':
    case 'esp32_c3':
    case 'esp32_c6':
    case 'esp32_cam':
      return { icon: Cpu, bg: 'bg-orange-50 border-orange-200', fg: 'text-orange-700' };
    case 'esp8266_nodemcu':
    case 'wemos_d1_mini':
      return { icon: CircuitBoard, bg: 'bg-sky-50 border-sky-200', fg: 'text-sky-700' };
    case 'xiao_esp32c3':
      return { icon: Cpu, bg: 'bg-emerald-50 border-emerald-200', fg: 'text-emerald-700' };
    case 'teensy_41':
      return { icon: CircuitBoard, bg: 'bg-green-50 border-green-200', fg: 'text-green-700' };
    case 'stm32_bluepill':
      return { icon: Cpu, bg: 'bg-blue-50 border-blue-200', fg: 'text-blue-700' };
    case 'microbit_v2':
      return { icon: CircuitBoard, bg: 'bg-violet-50 border-violet-200', fg: 'text-violet-700' };
    case 'cad_glb':
      return { icon: Layers, bg: 'bg-emerald-50 border-emerald-200', fg: 'text-emerald-700' };
    case 'breadboard':
      return { icon: Grid3X3, bg: 'bg-stone-100 border-stone-300', fg: 'text-stone-700' };
    case 'microsd':
      return { icon: HardDrive, bg: 'bg-slate-100 border-slate-300', fg: 'text-slate-700' };
    case 'oled':
    case 'lcd1602':
      return { icon: Monitor, bg: 'bg-sky-50 border-sky-200', fg: 'text-sky-700' };
    case 'hcsr04':
      return { icon: Waves, bg: 'bg-cyan-50 border-cyan-200', fg: 'text-cyan-700' };
    case 'radar':
      return { icon: Radar, bg: 'bg-amber-50 border-amber-200', fg: 'text-amber-700' };
    case 'dht22':
      return { icon: Thermometer, bg: 'bg-sky-50 border-sky-200', fg: 'text-sky-700' };
    case 'ldr':
      return { icon: Sun, bg: 'bg-yellow-50 border-yellow-200', fg: 'text-yellow-700' };
    case 'pir':
      return { icon: Eye, bg: 'bg-amber-50 border-amber-200', fg: 'text-amber-700' };
    case 'led':
      return { icon: Lightbulb, bg: 'bg-red-50 border-red-200', fg: 'text-red-600' };
    case 'neopixel':
      return { icon: Sparkles, bg: 'bg-fuchsia-50 border-fuchsia-200', fg: 'text-fuchsia-700' };
    case 'buzzer':
      return { icon: Volume2, bg: 'bg-purple-50 border-purple-200', fg: 'text-purple-700' };
    case 'button':
      return { icon: ToggleLeft, bg: 'bg-stone-100 border-stone-300', fg: 'text-stone-700' };
    case 'potentiometer':
      return { icon: SlidersHorizontal, bg: 'bg-indigo-50 border-indigo-200', fg: 'text-indigo-700' };
    case 'servo':
      return { icon: Cog, bg: 'bg-orange-50 border-orange-200', fg: 'text-orange-700' };
    case 'water_pump':
      return { icon: Droplets, bg: 'bg-sky-50 border-sky-200', fg: 'text-sky-700' };
    case 'robot_arm':
      return { icon: Bot, bg: 'bg-orange-50 border-orange-200', fg: 'text-orange-700' };
    case 'relay':
      return { icon: Power, bg: 'bg-blue-50 border-blue-200', fg: 'text-blue-700' };
    case 'battery18650':
      return { icon: BatteryCharging, bg: 'bg-emerald-50 border-emerald-200', fg: 'text-emerald-700' };
    case 'prop_box':
      return { icon: Box, bg: 'bg-amber-50 border-amber-200', fg: 'text-amber-700' };
    case 'prop_car':
      return { icon: Car, bg: 'bg-blue-50 border-blue-200', fg: 'text-blue-700' };
    case 'prop_water_tank':
      return { icon: GlassWater, bg: 'bg-cyan-50 border-cyan-200', fg: 'text-cyan-700' };
    case 'mosfet_driver':
    case 'npn_transistor':
      return { icon: Zap, bg: 'bg-amber-50 border-amber-200', fg: 'text-amber-700' };
    case 'motor_driver':
      return { icon: Cog, bg: 'bg-red-50 border-red-200', fg: 'text-red-700' };
    case 'water_level_sensor':
      return { icon: Droplets, bg: 'bg-sky-50 border-sky-200', fg: 'text-sky-700' };
    case 'soil_moisture':
      return { icon: Waves, bg: 'bg-emerald-50 border-emerald-200', fg: 'text-emerald-700' };
    case 'ina219':
      return { icon: Activity, bg: 'bg-blue-50 border-blue-200', fg: 'text-blue-700' };
    case 'solar_panel':
      return { icon: Sun, bg: 'bg-teal-50 border-teal-200', fg: 'text-teal-700' };
    case 'tp4056_charger':
      return { icon: BatteryCharging, bg: 'bg-sky-50 border-sky-200', fg: 'text-sky-700' };
    case 'buck_converter':
      return { icon: Gauge, bg: 'bg-indigo-50 border-indigo-200', fg: 'text-indigo-700' };
    case 'boost_converter':
      return { icon: Zap, bg: 'bg-sky-50 border-sky-200', fg: 'text-sky-700' };
    case 'dc_power_12v':
      return { icon: Power, bg: 'bg-stone-100 border-stone-300', fg: 'text-stone-800' };
    case 'level_shifter':
      return { icon: Cpu, bg: 'bg-rose-50 border-rose-200', fg: 'text-rose-700' };
    case 'capacitor_module':
      return { icon: BatteryCharging, bg: 'bg-teal-50 border-teal-200', fg: 'text-teal-700' };
    case 'dc_fan':
      return { icon: Cog, bg: 'bg-cyan-50 border-cyan-200', fg: 'text-cyan-700' };
    case 'mq2_gas':
      return { icon: Activity, bg: 'bg-amber-50 border-amber-200', fg: 'text-amber-700' };
  }
}

function formatWireEndpoint(ep: WireEndpointRef, components: PlacedComponent[]): string {
  if (ep.kind === 'esp32') {
    return `ESP32.${ep.pinLabel}`;
  }
  const comp = components.find((c) => c.id === ep.compId);
  return `${comp?.label ?? ep.compId}.${ep.pinKey}`;
}

export default function ComponentBuilderPanel({
  lang,
  t,
  boardPresent,
  boardPose,
  onUpdateBoardPose,
  onRestoreBoard,
  components,
  extraWires,
  wireRoutes,
  wireClips,
  wireFitReport,
  onUpdateWireRoute,
  onDeleteWireClip,
  selection,
  onSelect,
  onFocusSelected,
  onDeleteSelected,
  onAddComponent,
  onAddCadAsset,
  onUpdateComponent,
  onRemoveComponent,
  onDisconnectWire,
  onDisconnectExtraWire,
  interactionTool,
  onChangeTool,
  pendingWireFrom,
  onAutoSeat,
}: ComponentBuilderPanelProps) {
  const [catalogSource, setCatalogSource] = useState<'all' | 'sim' | 'glb'>('all');
  const [unifiedCatFilter, setUnifiedCatFilter] = useState<UnifiedCategoryId>('all');
  const [catFilter, setCatFilter] = useState<CatalogCategoryId>('all');
  const [glbCatFilter, setGlbCatFilter] = useState<'all' | GlbCategory>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [thumbnails, setThumbnails] = useState<Partial<Record<ComponentType, string>>>({});

  const allCatalogTypes = useMemo(
    () => (Object.keys(COMPONENT_CATALOG) as ComponentType[]).filter((t) => t !== 'cad_glb'),
    [],
  );
  const totalCatalogCount = allCatalogTypes.length + USABLE_GLB_CATALOG.length;

  useEffect(() => {
    let active = true;
    void renderCatalogThumbnails(allCatalogTypes).then((urls) => {
      if (active && urls) setThumbnails(urls);
    });
    return () => {
      active = false;
    };
  }, [allCatalogTypes]);

  const isBoardSelected = selection?.kind === 'esp32';
  const isWireSelected = selection?.kind === 'wire';
  const isExtraWireSelected = selection?.kind === 'extra_wire';
  const selectedWireComp = isWireSelected
    ? components.find((c) => c.id === selection.compId) ?? null
    : null;
  const selectedExtraWire = isExtraWireSelected
    ? extraWires.find((w) => w.id === selection.id) ?? null
    : null;
  const selectedComp =
    selection?.kind === 'comp'
      ? components.find((c) => c.id === selection.id) ?? null
      : null;

  const filteredGlbCatalog = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return USABLE_GLB_CATALOG.filter((asset) => {
      if (catalogSource === 'glb' && glbCatFilter !== 'all' && asset.category !== glbCatFilter) {
        return false;
      }
      if (
        catalogSource === 'all' &&
        unifiedCatFilter !== 'all' &&
        mapGlbCatToUnified(asset.category) !== unifiedCatFilter
      ) {
        return false;
      }
      if (!q) return true;
      return (
        asset.nameTh.toLowerCase().includes(q) ||
        asset.nameEn.toLowerCase().includes(q) ||
        asset.label.toLowerCase().includes(q) ||
        asset.id.toLowerCase().includes(q) ||
        asset.category.toLowerCase().includes(q) ||
        asset.descTh.toLowerCase().includes(q) ||
        asset.descEn.toLowerCase().includes(q)
      );
    });
  }, [catalogSource, glbCatFilter, searchQuery, unifiedCatFilter]);

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { all: allCatalogTypes.length };
    for (const type of allCatalogTypes) {
      const cat = COMPONENT_CATALOG[type].category;
      counts[cat] = (counts[cat] ?? 0) + 1;
    }
    return counts;
  }, [allCatalogTypes]);

  const unifiedCategoryCounts = useMemo(() => {
    const counts: Record<string, number> = { all: totalCatalogCount };
    for (const type of allCatalogTypes) {
      const u = mapSimTypeToUnified(type);
      counts[u] = (counts[u] ?? 0) + 1;
    }
    for (const asset of USABLE_GLB_CATALOG) {
      const u = mapGlbCatToUnified(asset.category);
      counts[u] = (counts[u] ?? 0) + 1;
    }
    return counts;
  }, [allCatalogTypes, totalCatalogCount]);

  const filteredCatalog = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allCatalogTypes.filter((type) => {
      const spec = COMPONENT_CATALOG[type];
      if (catalogSource === 'sim' && catFilter !== 'all' && spec.category !== catFilter) {
        return false;
      }
      if (
        catalogSource === 'all' &&
        unifiedCatFilter !== 'all' &&
        mapSimTypeToUnified(type) !== unifiedCatFilter
      ) {
        return false;
      }
      if (!q) return true;
      return (
        spec.nameTh.toLowerCase().includes(q) ||
        spec.nameEn.toLowerCase().includes(q) ||
        spec.descTh.toLowerCase().includes(q) ||
        spec.descEn.toLowerCase().includes(q) ||
        (spec.specTag?.toLowerCase().includes(q) ?? false) ||
        type.toLowerCase().includes(q)
      );
    });
  }, [allCatalogTypes, catalogSource, catFilter, searchQuery, unifiedCatFilter]);

  // Group into clear labeled sections when viewing "All" without an active search query
  const groupedSections = useMemo(() => {
    if (catFilter !== 'all' || searchQuery.trim().length > 0) {
      return [
        {
          id: catFilter,
          title:
            searchQuery.trim().length > 0
              ? lang === 'th'
                ? `ผลการค้นหา (${filteredCatalog.length})`
                : `Search Results (${filteredCatalog.length})`
              : lang === 'th'
                ? CATEGORIES.find((c) => c.id === catFilter)?.sectionTh ?? ''
                : CATEGORIES.find((c) => c.id === catFilter)?.sectionEn ?? '',
          items: filteredCatalog,
        },
      ];
    }
    return CATEGORIES.filter((c) => c.id !== 'all')
      .map((c) => ({
        id: c.id,
        title: lang === 'th' ? c.sectionTh : c.sectionEn,
        items: filteredCatalog.filter((type) => COMPONENT_CATALOG[type].category === c.id),
      }))
      .filter((sec) => sec.items.length > 0);
  }, [catFilter, filteredCatalog, lang, searchQuery]);

  type UnifiedCardEntry =
    | { kind: 'sim'; type: ComponentType }
    | { kind: 'glb'; asset: (typeof GLB_CATALOG)[number] };

  const unifiedSections = useMemo(() => {
    if (unifiedCatFilter !== 'all' || searchQuery.trim().length > 0) {
      const items: UnifiedCardEntry[] = [
        ...filteredCatalog.map((type): UnifiedCardEntry => ({ kind: 'sim', type })),
        ...filteredGlbCatalog.map((asset): UnifiedCardEntry => ({ kind: 'glb', asset })),
      ];
      return [
        {
          id: unifiedCatFilter,
          title:
            searchQuery.trim().length > 0
              ? lang === 'th'
                ? `ผลการค้นหา (${items.length})`
                : `Search Results (${items.length})`
              : lang === 'th'
                ? UNIFIED_CATEGORIES.find((c) => c.id === unifiedCatFilter)?.sectionTh ?? ''
                : UNIFIED_CATEGORIES.find((c) => c.id === unifiedCatFilter)?.sectionEn ?? '',
          items,
        },
      ];
    }
    return UNIFIED_CATEGORIES.filter((c) => c.id !== 'all')
      .map((c) => {
        const simItems = filteredCatalog
          .filter((type) => mapSimTypeToUnified(type) === c.id)
          .map((type): UnifiedCardEntry => ({ kind: 'sim', type }));
        const glbItems = filteredGlbCatalog
          .filter((asset) => mapGlbCatToUnified(asset.category) === c.id)
          .map((asset): UnifiedCardEntry => ({ kind: 'glb', asset }));
        return {
          id: c.id,
          title: lang === 'th' ? c.sectionTh : c.sectionEn,
          items: [...simItems, ...glbItems],
        };
      })
      .filter((sec) => sec.items.length > 0);
  }, [filteredCatalog, filteredGlbCatalog, lang, searchQuery, unifiedCatFilter]);

  // Build flat wire list for inspection & deletion
  const wireList: Array<{ compId: string; compLabel: string; pinKey: string; espPin: string }> = [];
  if (boardPresent) {
    for (const c of components) {
      for (const [pinKey, espPin] of Object.entries(c.pinMap)) {
        if (!espPin) continue;
        wireList.push({
          compId: c.id,
          compLabel: c.label,
          pinKey,
          espPin,
        });
      }
    }
  }

  const hasFemaleSocketTargetInScene = useMemo(() => {
    for (const c of components) {
      const state = transformHardwareToWorld(buildHardwareItemPoseFromComponent(c));
      if (hasUpwardFemaleSockets(state)) return true;
    }
    return false;
  }, [components]);

  const selectedMatingInfo = useMemo(() => {
    if (selection?.kind === 'esp32' && boardPresent) {
      const movingPose = buildHardwareItemPoseFromBoard(boardPose);
      const profile = getHardwarePhysicalProfile(movingPose);
      const hasMalePins = profile.pins.some((p) => p.gender === 'male');
      const otherPoses = components.map((c) => buildHardwareItemPoseFromComponent(c));
      const report = evaluatePinMatingForItem(movingPose, otherPoses);
      return { movingId: '__esp32__', hasMalePins, report };
    }
    if (selection?.kind === 'comp') {
      const comp = components.find((c) => c.id === selection.id);
      if (!comp) return null;
      const movingPose = buildHardwareItemPoseFromComponent(comp);
      const profile = getHardwarePhysicalProfile(movingPose);
      const hasMalePins = profile.pins.some((p) => p.gender === 'male');
      const otherPoses = [
        ...(boardPresent ? [buildHardwareItemPoseFromBoard(boardPose)] : []),
        ...components.filter((c) => c.id !== comp.id).map((c) => buildHardwareItemPoseFromComponent(c)),
      ];
      const report = evaluatePinMatingForItem(movingPose, otherPoses);
      return { movingId: comp.id, hasMalePins, report };
    }
    return null;
  }, [boardPose, boardPresent, components, selection]);

  const renderPinMatingCard = (
    movingId: string,
    report: PinMatingReport | null,
    hasMalePins: boolean,
  ) => {
    if (!hasMalePins && (!report || report.status === 'none')) return null;

    const status = report?.status ?? 'none';
    const isSeated = status === 'seated';
    const isWarning =
      status === 'partial_obstructed' ||
      status === 'short_circuit_risk' ||
      status === 'incompatible_gender' ||
      status === 'misaligned';
    const isOverhead = status === 'overhead_clear';

    const cardTone = isSeated
      ? 'border-emerald-300 bg-emerald-50/90 text-emerald-950'
      : status === 'short_circuit_risk'
        ? 'border-red-300 bg-red-50/90 text-red-950'
        : isWarning
          ? 'border-amber-300 bg-amber-50/90 text-amber-950'
          : isOverhead
            ? 'border-sky-300 bg-sky-50/90 text-sky-950'
            : 'border-[#D6C6AF] bg-[#FAF3E6] text-stone-800';

    const badgeText = (() => {
      if (isSeated) {
        return lang === 'th'
          ? `เสียบแน่นนำไฟฟ้า (${report!.matchedPinCount} ขา)`
          : `Seated & Connected (${report!.matchedPinCount} pins)`;
      }
      if (status === 'short_circuit_risk') {
        return lang === 'th' ? 'เสี่ยงลัดวงจรบนแถวเดียวกัน' : 'Short-Circuit Risk';
      }
      if (status === 'partial_obstructed') {
        return lang === 'th' ? 'ขาเสียบไม่สุด — ติดชิ้นส่วน' : 'Partial Insertion — Obstructed';
      }
      if (status === 'incompatible_gender') {
        return lang === 'th' ? 'ขั้วไม่ตรงกัน (ผู้/เมีย)' : 'Incompatible Pin Gender';
      }
      if (status === 'misaligned') {
        return lang === 'th' ? 'ระยะขาไม่ตรงรูเสียบ' : 'Pins Misaligned';
      }
      if (isOverhead) {
        return lang === 'th' ? 'ลอยเคลียร์เหนือบอร์ด (ลากผ่านได้)' : 'Clear Overhead (Free Drag)';
      }
      return lang === 'th' ? 'พร้อมเสียบลงช่องตัวเมีย' : 'Ready to Plug Into Sockets';
    })();

    const depthPct = report
      ? Math.max(0, Math.min(100, (report.insertionDepthMm / Math.max(0.1, report.minRequiredDepthMm)) * 100))
      : 0;

    return (
      <div
        data-testid="pin-mating-card"
        data-mating-status={status}
        className={`rounded-lg border p-2.5 space-y-2 ${cardTone}`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            {isSeated ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            ) : isWarning ? (
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
            ) : (
              <Plug className="w-3.5 h-3.5 text-[#EA580C] shrink-0" />
            )}
            <span className="text-[11px] font-bold truncate">
              {lang === 'th' ? 'ระบบวิเคราะห์การเสียบขา 3D' : '3D Direct Pin-Mating Analysis'}
            </span>
          </div>
          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-white/75 border border-black/10 shrink-0">
            {badgeText}
          </span>
        </div>

        {report && report.status !== 'none' && (
          <p className="text-[10.5px] leading-snug opacity-90">
            {lang === 'th' ? report.summaryTh : report.summaryEn}
          </p>
        )}

        {report && (isSeated || status === 'partial_obstructed' || isOverhead) && report.targetId && (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px] font-mono tabular-nums opacity-85">
              <span>{lang === 'th' ? 'ความลึกขาในช่องเสียบ' : 'Pin Insertion Depth'}</span>
              <span>
                {report.insertionDepthMm.toFixed(1)} / {report.minRequiredDepthMm.toFixed(1)} mm
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-black/10 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${
                  isSeated ? 'bg-emerald-500' : status === 'partial_obstructed' ? 'bg-amber-500' : 'bg-sky-500'
                }`}
                style={{ width: `${depthPct}%` }}
              />
            </div>
          </div>
        )}

        {hasMalePins && onAutoSeat && (
          <button
            type="button"
            data-testid="auto-seat-btn"
            disabled={!hasFemaleSocketTargetInScene}
            onClick={() => onAutoSeat(movingId)}
            className={`w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md text-[11px] font-semibold transition-colors ${
              hasFemaleSocketTargetInScene
                ? 'bg-[#EA580C] hover:bg-[#C2410C] text-white cursor-pointer shadow-xs'
                : 'bg-stone-200 text-stone-500 cursor-not-allowed'
            }`}
          >
            <Plug className="w-3.5 h-3.5" />
            <span>
              {hasFemaleSocketTargetInScene
                ? lang === 'th'
                  ? 'หาตำแหน่งเสียบพอดี (เสียบลงบอร์ดอัตโนมัติ)'
                  : 'Find Fit & Auto-Seat into Socket'
                : lang === 'th'
                  ? 'เพิ่ม Breadboard หรือบอร์ดช่องตัวเมียเพื่อเสียบตรง'
                  : 'Add a Breadboard or Female-Socket Board to Plug In'}
            </span>
          </button>
        )}
      </div>
    );
  };

  const render3DRotationControls = (opts: {
    rotX: number;
    rotY: number;
    rotZ: number;
    yMm: number;
    onApply: (next: { rotXDeg: number; rotationDeg: number; rotZDeg: number; yMm: number }) => void;
    testIdPrefix: string;
  }) => {
    const { rotX, rotY, rotZ, yMm, onApply, testIdPrefix } = opts;
    const isUpright = Math.abs(rotX) >= 75 && Math.abs(rotX) <= 105 && Math.abs(rotZ) < 15;
    const isFlat = Math.abs(rotX) < 5 && Math.abs(rotZ) < 5;
    const isFlipped =
      (Math.abs(Math.abs(rotX) - 180) < 10 && Math.abs(rotZ) < 10) ||
      (Math.abs(Math.abs(rotZ) - 180) < 10 && Math.abs(rotX) < 10);
    const isSideways = Math.abs(rotZ) >= 75 && Math.abs(rotZ) <= 105;

    return (
      <div className="rounded-lg border border-[#D6C6AF] bg-[#F2E8DA] p-2.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-stone-800 flex items-center gap-1.5">
            <Rotate3d className="w-3.5 h-3.5 text-[#EA580C]" />
            <span>{lang === 'th' ? 'หมุนอิสระ 360° & ระดับความสูง' : 'Free 360° 3D Orientation & Height'}</span>
          </span>
          <button
            type="button"
            onClick={() => onChangeTool(interactionTool === 'rotate' ? 'orbit' : 'rotate')}
            className={`px-2 py-0.5 rounded text-[10px] font-semibold cursor-pointer transition-colors ${
              interactionTool === 'rotate'
                ? 'bg-[#EA580C] text-white'
                : 'bg-[#FAF3E6] border border-[#CDBEAA] text-stone-700 hover:border-[#EA580C]'
            }`}
          >
            {interactionTool === 'rotate'
              ? lang === 'th'
                ? 'กำลังเปิดวงแหวน 3D'
                : '3D Gizmo Active'
              : lang === 'th'
                ? 'เปิดวงแหวน 3D'
                : '3D Gizmo'}
          </button>
        </div>

        {/* Quick 1-click orientation presets (including 180° flip for direct socket plug-in) */}
        <div className="grid grid-cols-3 gap-1">
          <button
            type="button"
            data-testid={`${testIdPrefix}-preset-flat`}
            onClick={() => onApply({ rotXDeg: 0, rotationDeg: rotY, rotZDeg: 0, yMm })}
            className={`px-1.5 py-1 rounded text-[10px] font-semibold cursor-pointer border ${
              isFlat
                ? 'border-[#EA580C] bg-[#FCEBD9] text-[#C2410C]'
                : 'border-[#CDBEAA] bg-[#FAF3E6] text-stone-700 hover:bg-[#EAE0D0]'
            }`}
          >
            {lang === 'th' ? 'นอนราบ' : 'Flat'}
          </button>
          <button
            type="button"
            data-testid={`${testIdPrefix}-preset-flip180`}
            onClick={() =>
              onApply({
                rotXDeg: 0,
                rotationDeg: rotY,
                rotZDeg: 180,
                yMm: Math.max(yMm, 12),
              })
            }
            title={
              lang === 'th'
                ? 'กลับด้านบอร์ด 180° ให้ขาตัวผู้ชี้ลง พร้อมยกสูงเพื่อลากข้ามบอร์ด'
                : 'Flip 180° pins-down and lift clear to drag over sockets'
            }
            className={`inline-flex items-center justify-center gap-1 px-1.5 py-1 rounded text-[10px] font-semibold cursor-pointer border ${
              isFlipped
                ? 'border-[#EA580C] bg-[#FCEBD9] text-[#C2410C]'
                : 'border-[#CDBEAA] bg-[#FAF3E6] text-stone-700 hover:bg-[#EAE0D0]'
            }`}
          >
            <FlipVertical2 className="w-2.5 h-2.5 shrink-0" />
            <span>{lang === 'th' ? 'กลับด้าน 180°' : 'Flip 180°'}</span>
          </button>
          <button
            type="button"
            data-testid={`${testIdPrefix}-preset-upright`}
            onClick={() => onApply({ rotXDeg: 90, rotationDeg: rotY, rotZDeg: 0, yMm })}
            className={`px-1.5 py-1 rounded text-[10px] font-semibold cursor-pointer border ${
              isUpright
                ? 'border-[#EA580C] bg-[#FCEBD9] text-[#C2410C]'
                : 'border-[#CDBEAA] bg-[#FAF3E6] text-stone-700 hover:bg-[#EAE0D0]'
            }`}
          >
            {lang === 'th' ? 'ตั้ง 90°' : 'Stand'}
          </button>
          <button
            type="button"
            data-testid={`${testIdPrefix}-preset-tilt45`}
            onClick={() => onApply({ rotXDeg: 45, rotationDeg: rotY, rotZDeg: 0, yMm })}
            className={`px-1.5 py-1 rounded text-[10px] font-semibold cursor-pointer border ${
              Math.abs(rotX - 45) < 5
                ? 'border-[#EA580C] bg-[#FCEBD9] text-[#C2410C]'
                : 'border-[#CDBEAA] bg-[#FAF3E6] text-stone-700 hover:bg-[#EAE0D0]'
            }`}
          >
            {lang === 'th' ? 'เอียง 45°' : 'Tilt 45°'}
          </button>
          <button
            type="button"
            data-testid={`${testIdPrefix}-preset-side`}
            onClick={() => onApply({ rotXDeg: 0, rotationDeg: rotY, rotZDeg: 90, yMm })}
            className={`px-1.5 py-1 rounded text-[10px] font-semibold cursor-pointer border ${
              isSideways
                ? 'border-[#EA580C] bg-[#FCEBD9] text-[#C2410C]'
                : 'border-[#CDBEAA] bg-[#FAF3E6] text-stone-700 hover:bg-[#EAE0D0]'
            }`}
          >
            {lang === 'th' ? 'ตั้งข้าง 90°' : 'Side 90°'}
          </button>
          <button
            type="button"
            data-testid={`${testIdPrefix}-preset-reset`}
            onClick={() => onApply({ rotXDeg: 0, rotationDeg: 0, rotZDeg: 0, yMm: 0 })}
            title={lang === 'th' ? 'รีเซ็ตมุมและความสูงทั้งหมด' : 'Reset all angles & height'}
            className="inline-flex items-center justify-center gap-0.5 px-1.5 py-1 rounded text-[10px] font-semibold cursor-pointer border border-[#CDBEAA] bg-[#FAF3E6] text-stone-700 hover:bg-[#EAE0D0] hover:text-stone-900"
          >
            <RotateCcw className="w-2.5 h-2.5" />
            <span>{lang === 'th' ? 'รีเซ็ต 0°' : 'Reset 0°'}</span>
          </button>
        </div>

        {/* 3-Axis 360° Sliders + Elevation Y */}
        <div className="grid grid-cols-2 gap-x-3 gap-y-2">
          <label className="block space-y-0.5">
            <div className="flex justify-between text-[10.5px]">
              <span className="font-semibold text-red-700">
                {lang === 'th' ? 'ก้ม-เงย X' : 'Pitch X'}
              </span>
              <span className="font-mono tabular-nums text-stone-700">{rotX}°</span>
            </div>
            <input
              type="range"
              min={-180}
              max={180}
              step={1}
              value={rotX}
              onChange={(e) =>
                onApply({ rotXDeg: Number(e.target.value), rotationDeg: rotY, rotZDeg: rotZ, yMm })
              }
              className="w-full accent-red-600"
            />
          </label>

          <label className="block space-y-0.5">
            <div className="flex justify-between text-[10.5px]">
              <span className="font-semibold text-emerald-700">
                {lang === 'th' ? 'หมุนรอบ Y' : 'Yaw Y'}
              </span>
              <span className="font-mono tabular-nums text-stone-700">{rotY}°</span>
            </div>
            <input
              type="range"
              min={0}
              max={360}
              step={1}
              value={rotY}
              onChange={(e) =>
                onApply({ rotXDeg: rotX, rotationDeg: Number(e.target.value) % 360, rotZDeg: rotZ, yMm })
              }
              className="w-full accent-emerald-600"
            />
          </label>

          <label className="block space-y-0.5">
            <div className="flex justify-between text-[10.5px]">
              <span className="font-semibold text-blue-700">
                {lang === 'th' ? 'เอียงข้าง Z' : 'Roll Z'}
              </span>
              <span className="font-mono tabular-nums text-stone-700">{rotZ}°</span>
            </div>
            <input
              type="range"
              min={-180}
              max={180}
              step={1}
              value={rotZ}
              onChange={(e) =>
                onApply({ rotXDeg: rotX, rotationDeg: rotY, rotZDeg: Number(e.target.value), yMm })
              }
              className="w-full accent-blue-600"
            />
          </label>

          <label className="block space-y-0.5">
            <div className="flex justify-between text-[10.5px]">
              <span className="font-semibold text-[#C2410C]">
                {lang === 'th' ? 'ยกสูง Y' : 'Height Y'}
              </span>
              <span className="font-mono tabular-nums text-stone-700">{yMm} mm</span>
            </div>
            <input
              type="range"
              min={0}
              max={80}
              step={1}
              value={yMm}
              onChange={(e) =>
                onApply({ rotXDeg: rotX, rotationDeg: rotY, rotZDeg: rotZ, yMm: Number(e.target.value) })
              }
              className="w-full accent-[#EA580C]"
            />
          </label>
        </div>
      </div>
    );
  };

  return (
    <div className="flex flex-col h-full gap-3.5 overflow-y-auto pr-0.5">
      {/* 3D Workbench Tool Switcher (Orbit | Drag | Rotate 360° | Wire) */}
      <div className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-2.5 space-y-2">
        <div className="grid grid-cols-4 gap-1">
          {(
            [
              { id: 'orbit', label: t.orbitTool, icon: MousePointer2 },
              { id: 'move', label: t.moveTool, icon: Move },
              { id: 'rotate', label: t.rotateTool, icon: Rotate3d },
              { id: 'wire', label: t.wireTool, icon: Cable },
            ] as const
          ).map((tool) => {
            const Icon = tool.icon;
            const active = interactionTool === tool.id;
            return (
              <button
                key={tool.id}
                type="button"
                onClick={() => onChangeTool(tool.id)}
                className={`inline-flex items-center justify-center gap-1 px-1.5 py-1.5 rounded-lg text-[10.5px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-[#EA580C] text-white'
                    : 'bg-[#F2E8DA] text-stone-700 border border-[#D6C6AF] hover:bg-[#EAE0D0]'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{tool.label}</span>
              </button>
            );
          })}
        </div>
        <div className="text-[11px] text-stone-600 px-1 leading-snug">
          {interactionTool === 'rotate'
            ? lang === 'th'
              ? 'คลิกเลือกบอร์ดหรืออุปกรณ์ แล้วจับวงแหวน แดง(X) / เขียว(Y) / น้ำเงิน(Z) หรือลูกศรส้มเพื่อหมุน 360° และยกสูงได้อิสระ (กด Shift เพื่อล็อกทีละ 15°)'
              : 'Select any board or module, then drag the Red(X) / Green(Y) / Blue(Z) rings or orange arrow to rotate 360° or lift freely (hold Shift for 15° snap).'
            : interactionTool === 'wire'
              ? pendingWireFrom
                ? lang === 'th'
                  ? `เลือกต้นทาง ${formatWireEndpoint(pendingWireFrom, components)} แล้ว — คลิกขาใดก็ได้บน ESP32, Breadboard หรืออุปกรณ์เพื่อเชื่อมสาย`
                  : `Picked ${formatWireEndpoint(pendingWireFrom, components)} — click any pin on ESP32, Breadboard, or modules to connect.`
                : lang === 'th'
                  ? 'คลิก หรือ กดลากระหว่างขาใดก็ได้ (ESP32, Breadboard, บอร์ด/อุปกรณ์) และลากปลั๊กสายเดิมเพื่อเปลี่ยนขาได้ทันที'
                  : 'Click or drag between any pins (ESP32, Breadboard, boards, or modules), or drag an existing plug to rewire.'
              : lang === 'th'
                ? 'คลิกวัตถุ กล่อง หรือสายไฟเพื่อโฟกัสกล้อง · กด Delete เพื่อลบที่เลือก · ลากปลั๊กสายไฟเพื่อย้ายขาได้ทันที'
                : 'Click any part, case, or wire to focus camera · Press Delete to remove selected · Drag plugs to rewire.'}
        </div>
      </div>

      {/* Redesigned, Self-Explanatory Hardware & Board Catalog */}
      <div className="space-y-2.5" data-testid="hardware-catalog-panel">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-bold text-stone-800">{t.addComponent}</h3>
          <span className="text-[10.5px] font-mono text-stone-500" data-testid="catalog-count-badge">
            {catalogSource === 'all'
              ? `${filteredCatalog.length + filteredGlbCatalog.length}/${totalCatalogCount}`
              : catalogSource === 'sim'
                ? `${filteredCatalog.length}/${allCatalogTypes.length}`
                : `${filteredGlbCatalog.length}/${USABLE_GLB_CATALOG.length}`}
          </span>
        </div>

        {/* 3-Way Source Switcher: All | Interactive Sim | KiCad 3D Assemblies */}
        <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#E6D9C5] border border-[#D6C6AF]">
          <button
            type="button"
            data-testid="catalog-source-all"
            onClick={() => setCatalogSource('all')}
            className={`px-1.5 py-1.5 rounded-lg text-[10.5px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
              catalogSource === 'all'
                ? 'bg-stone-900 text-white shadow-sm'
                : 'text-stone-700 hover:text-stone-900'
            }`}
          >
            {lang === 'th' ? `ทั้งหมด (${totalCatalogCount})` : `All (${totalCatalogCount})`}
          </button>
          <button
            type="button"
            data-testid="catalog-source-sim"
            onClick={() => setCatalogSource('sim')}
            className={`px-1.5 py-1.5 rounded-lg text-[10.5px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
              catalogSource === 'sim'
                ? 'bg-[#FAF3E6] text-stone-900 shadow-sm'
                : 'text-stone-700 hover:text-stone-900'
            }`}
          >
            {lang === 'th' ? `จำลอง (${allCatalogTypes.length})` : `Sim (${allCatalogTypes.length})`}
          </button>
          <button
            type="button"
            data-testid="catalog-source-glb"
            onClick={() => setCatalogSource('glb')}
            className={`px-1.5 py-1.5 rounded-lg text-[10.5px] font-bold transition-colors cursor-pointer whitespace-nowrap flex items-center justify-center gap-1 ${
              catalogSource === 'glb'
                ? 'bg-[#EA580C] text-white shadow-sm'
                : 'text-stone-700 hover:text-stone-900'
            }`}
          >
            <Layers className="w-3 h-3 shrink-0" />
            <span>
              {lang === 'th' ? `ชุดโมเดล 3D (${USABLE_GLB_CATALOG.length})` : `3D Sets (${USABLE_GLB_CATALOG.length})`}
            </span>
          </button>
        </div>

        {/* Instant Search Input */}
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-stone-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            data-testid="catalog-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              lang === 'th'
                ? 'ค้นหา ESP32, Arduino, micro:bit, Pico W, LCD 1602, เซนเซอร์, รีเลย์...'
                : 'Search ESP32, Arduino, micro:bit, Pico W, LCD 1602, sensors, relay...'
            }
            className="w-full pl-8 pr-7 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#FAF3E6] text-xs text-stone-900 placeholder:text-stone-400 focus:outline-none focus:border-[#EA580C]"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-700 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {catalogSource === 'all' ? (
          <>
            {/* Unified Category Tabs summing to all 154 items */}
            <div className="flex flex-wrap gap-1" data-testid="unified-category-tabs">
              {UNIFIED_CATEGORIES.map((c) => {
                const count = unifiedCategoryCounts[c.id] ?? 0;
                const active = unifiedCatFilter === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    data-testid={`unified-cat-${c.id}`}
                    onClick={() => setUnifiedCatFilter(c.id)}
                    className={`px-2 py-1 rounded-md text-[10.5px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-stone-900 text-white'
                        : 'bg-[#E6D9C5] text-stone-700 hover:bg-[#D6C6AF] hover:text-stone-900'
                    }`}
                  >
                    {lang === 'th' ? c.th : c.en}{' '}
                    <span className={active ? 'text-stone-300' : 'text-stone-500'}>({count})</span>
                  </button>
                );
              })}
            </div>

            {/* Unified List: All 54 Interactive Parts + All 100 KiCad 3D CAD GLB Models */}
            <div className="max-h-[360px] overflow-y-auto space-y-3 pr-1" data-testid="unified-catalog-list">
              {filteredCatalog.length + filteredGlbCatalog.length === 0 ? (
                <div className="p-4 rounded-lg border border-dashed border-[#CDBEAA] bg-[#FAF3E6] text-xs text-stone-500 text-center">
                  {lang === 'th'
                    ? 'ไม่พบอุปกรณ์หรือโมเดล 3D CAD ที่ตรงกับคำค้นหา'
                    : 'No matching hardware or KiCad 3D CAD model found.'}
                </div>
              ) : (
                unifiedSections.map((sec) => (
                  <div key={sec.id} className="space-y-1.5">
                    <div className="flex items-center justify-between px-0.5 pt-1 border-b border-[#D6C6AF] pb-1">
                      <span className="text-[11px] font-bold text-stone-700">{sec.title}</span>
                      <span className="text-[10px] font-mono text-stone-500">{sec.items.length}</span>
                    </div>
                    <div className="space-y-1.5">
                      {sec.items.map((entry) => {
                        if (entry.kind === 'sim') {
                          const spec = COMPONENT_CATALOG[entry.type];
                          const thumb = thumbnails[entry.type];
                          const visual = getPartVisualBadge(entry.type);
                          const PartIcon = visual.icon;
                          const support = getComponentSimulationSupport({ type: entry.type });
                          return (
                            <button
                              key={`sim-${entry.type}`}
                              type="button"
                              data-testid={`add-part-${entry.type}`}
                              onClick={() => onAddComponent(entry.type)}
                              className="group w-full flex items-center gap-2.5 p-2 rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] hover:border-[#EA580C] hover:bg-[#FDF8EE] text-left transition-colors cursor-pointer"
                            >
                              {thumb ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={thumb}
                                  alt={spec.nameEn}
                                  className="w-11 h-11 object-contain rounded-lg bg-[#F2E8DA] border border-[#D6C6AF] shrink-0"
                                />
                              ) : (
                                <div
                                  className={`w-11 h-11 rounded-lg border flex items-center justify-center shrink-0 ${visual.bg}`}
                                >
                                  <PartIcon className={`w-5 h-5 ${visual.fg}`} />
                                </div>
                              )}
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="text-[12px] font-bold text-stone-900 leading-tight group-hover:text-[#C2410C] transition-colors truncate">
                                    {lang === 'th' ? spec.nameTh : spec.nameEn}
                                  </span>
                                  <span
                                    className={`text-[9px] font-semibold px-1.5 py-0.2 rounded shrink-0 ${
                                      support.tier === 'live_sim'
                                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                        : support.tier === 'power_passive'
                                          ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                          : 'bg-[#EAE0D0] text-stone-600 border border-[#CDBEAA]'
                                    }`}
                                  >
                                    {lang === 'th' ? support.badgeTh : support.badgeEn}
                                  </span>
                                </div>
                                <div className="text-[11px] text-stone-600 leading-snug line-clamp-1 mt-0.5">
                                  {lang === 'th' ? spec.descTh : spec.descEn}
                                </div>
                                <div className="text-[10px] font-mono text-stone-500 mt-0.5 truncate">
                                  {spec.specTag ? `${spec.specTag} · ` : ''}
                                  {spec.footprintMm.width}×{spec.footprintMm.length}mm
                                  {spec.pins.length > 0
                                    ? ` · ${spec.pins.length} ${lang === 'th' ? 'ขา' : 'pins'}`
                                    : ''}
                                </div>
                              </div>
                              <div className="shrink-0 inline-flex items-center gap-0.5 px-2 py-1 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] group-hover:bg-[#EA580C] group-hover:border-[#EA580C] group-hover:text-white text-[10.5px] font-semibold text-stone-700 transition-colors">
                                <Plus className="w-3 h-3" />
                                <span>{lang === 'th' ? 'เพิ่ม' : 'Add'}</span>
                              </div>
                            </button>
                          );
                        }

                        const asset = entry.asset;
                        const glbBadge = getGlbVisualBadge(asset.category, asset.isBoard);
                        const GlbIcon = glbBadge.icon;
                        return (
                          <button
                            key={`glb-${asset.id}`}
                            type="button"
                            data-testid={`add-glb-${asset.id}`}
                            onClick={() => onAddCadAsset(asset.id)}
                            className="group w-full flex items-center gap-2.5 p-2 rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] hover:border-[#EA580C] hover:bg-[#FDF8EE] text-left transition-colors cursor-pointer"
                          >
                            <div
                              className={`w-11 h-11 rounded-lg border flex flex-col items-center justify-center shrink-0 ${glbBadge.bg} ${glbBadge.fg}`}
                            >
                              <GlbIcon className="w-4 h-4" />
                              <span className="text-[8px] font-mono font-bold uppercase leading-none mt-0.5">
                                KiCad
                              </span>
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="text-[12px] font-bold text-stone-900 leading-tight group-hover:text-[#C2410C] transition-colors truncate">
                                  {lang === 'th' ? asset.nameTh : asset.nameEn}
                                </span>
                                <span className="text-[9px] font-semibold px-1.5 py-0.2 rounded shrink-0 bg-[#EAE0D0] text-stone-600 border border-[#CDBEAA]">
                                  {lang === 'th' ? '3D เท่านั้น' : '3D Only'}
                                </span>
                              </div>
                              <div className="text-[10.5px] text-stone-600 leading-snug line-clamp-1 mt-0.5">
                                {lang === 'th' ? asset.descTh : asset.descEn}
                              </div>
                              <div className="text-[10px] font-mono text-stone-500 mt-0.5 truncate">
                                3D CAD · {asset.footprintMm.width}×{asset.footprintMm.length}×{asset.footprintMm.height}mm
                                {asset.pins.length > 0
                                  ? ` · ${asset.pins.length} ${lang === 'th' ? 'ขา' : 'pins'}`
                                  : ''}
                              </div>
                            </div>
                            <div className="shrink-0 inline-flex items-center gap-0.5 px-2 py-1 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] group-hover:bg-[#EA580C] group-hover:border-[#EA580C] group-hover:text-white text-[10.5px] font-semibold text-stone-700 transition-colors">
                              <Plus className="w-3 h-3" />
                              <span>{lang === 'th' ? 'เพิ่ม' : 'Add'}</span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        ) : catalogSource === 'sim' ? (
          <>
            {/* Clean Multi-Row Category Tabs with Counts */}
            <div className="flex flex-wrap gap-1" data-testid="catalog-category-tabs">
              {CATEGORIES.map((c) => {
                const count = categoryCounts[c.id] ?? 0;
                const active = catFilter === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    data-testid={`cat-tab-${c.id}`}
                    onClick={() => setCatFilter(c.id)}
                    className={`px-2 py-1 rounded-md text-[10.5px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-stone-900 text-white'
                        : 'bg-[#E6D9C5] text-stone-700 hover:bg-[#D6C6AF] hover:text-stone-900'
                    }`}
                  >
                    {lang === 'th' ? c.th : c.en}{' '}
                    <span className={active ? 'text-stone-300' : 'text-stone-500'}>({count})</span>
                  </button>
                );
              })}
            </div>

            {/* Grouped, Scannable 1-Column Hardware Cards */}
            <div className="max-h-[340px] overflow-y-auto space-y-3 pr-1">
              {filteredCatalog.length === 0 ? (
                <div className="p-4 rounded-lg border border-dashed border-[#CDBEAA] bg-[#FAF3E6] text-xs text-stone-500 text-center">
                  {lang === 'th'
                    ? 'ไม่พบอุปกรณ์ที่ตรงกับคำค้นหา — ลองสลับไปแท็บ ทั้งหมด หรือ ชุดโมเดล 3D'
                    : 'No matching hardware found — try the All or 3D Sets tab.'}
                </div>
              ) : (
                groupedSections.map((sec) => (
                  <div key={sec.id} className="space-y-1.5">
                    <div className="flex items-center justify-between px-0.5 pt-1 border-b border-[#D6C6AF] pb-1">
                      <span className="text-[11px] font-bold text-stone-700">{sec.title}</span>
                      <span className="text-[10px] font-mono text-stone-500">{sec.items.length}</span>
                    </div>
                    <div className="space-y-1.5">
                      {sec.items.map((type) => {
                        const spec = COMPONENT_CATALOG[type];
                        const thumb = thumbnails[type];
                        const visual = getPartVisualBadge(type);
                        const PartIcon = visual.icon;
                        const support = getComponentSimulationSupport({ type });
                        return (
                          <button
                            key={type}
                            type="button"
                            data-testid={`add-part-${type}`}
                            onClick={() => onAddComponent(type)}
                            className="group w-full flex items-center gap-2.5 p-2 rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] hover:border-[#EA580C] hover:bg-[#FDF8EE] text-left transition-colors cursor-pointer"
                          >
                            {thumb ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={thumb}
                                alt={spec.nameEn}
                                className="w-11 h-11 object-contain rounded-lg bg-[#F2E8DA] border border-[#D6C6AF] shrink-0"
                              />
                            ) : (
                              <div
                                className={`w-11 h-11 rounded-lg border flex items-center justify-center shrink-0 ${visual.bg}`}
                              >
                                <PartIcon className={`w-5 h-5 ${visual.fg}`} />
                              </div>
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="text-[12px] font-bold text-stone-900 leading-tight group-hover:text-[#C2410C] transition-colors truncate">
                                  {lang === 'th' ? spec.nameTh : spec.nameEn}
                                </span>
                                <span
                                  className={`text-[9px] font-semibold px-1.5 py-0.2 rounded shrink-0 ${
                                    support.tier === 'live_sim'
                                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                      : support.tier === 'power_passive'
                                        ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                        : 'bg-[#EAE0D0] text-stone-600 border border-[#CDBEAA]'
                                  }`}
                                >
                                  {lang === 'th' ? support.badgeTh : support.badgeEn}
                                </span>
                              </div>
                              <div className="text-[11px] text-stone-600 leading-snug line-clamp-1 mt-0.5">
                                {lang === 'th' ? spec.descTh : spec.descEn}
                              </div>
                              <div className="text-[10px] font-mono text-stone-500 mt-0.5 truncate">
                                {spec.specTag ? `${spec.specTag} · ` : ''}
                                {spec.footprintMm.width}×{spec.footprintMm.length}mm
                                {spec.pins.length > 0
                                  ? ` · ${spec.pins.length} ${lang === 'th' ? 'ขา' : 'pins'}`
                                  : ''}
                              </div>
                            </div>
                            <div className="shrink-0 inline-flex items-center gap-0.5 px-2 py-1 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] group-hover:bg-[#EA580C] group-hover:border-[#EA580C] group-hover:text-white text-[10.5px] font-semibold text-stone-700 transition-colors">
                              <Plus className="w-3 h-3" />
                              <span>{lang === 'th' ? 'เพิ่ม' : 'Add'}</span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        ) : (
          <>
            {/* KiCad 3D CAD (.glb) Usable Assembly Category Chips */}
            <div className="flex flex-wrap gap-1" data-testid="glb-category-tabs">
              <button
                type="button"
                data-testid="glb-cat-all"
                onClick={() => setGlbCatFilter('all')}
                className={`px-2 py-1 rounded-md text-[10.5px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  glbCatFilter === 'all'
                    ? 'bg-stone-900 text-white'
                    : 'bg-[#E6D9C5] text-stone-700 hover:bg-[#D6C6AF]'
                }`}
              >
                {lang === 'th' ? 'ทั้งหมด' : 'All'}{' '}
                <span className={glbCatFilter === 'all' ? 'text-stone-300' : 'text-stone-500'}>
                  ({USABLE_GLB_CATALOG.length})
                </span>
              </button>
              {USABLE_GLB_CATEGORY_ORDER.map((cat) => {
                const count = USABLE_GLB_CATEGORY_COUNTS[cat.id] ?? 0;
                const active = glbCatFilter === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    data-testid={`glb-cat-${cat.id}`}
                    onClick={() => setGlbCatFilter(cat.id)}
                    className={`px-2 py-1 rounded-md text-[10.5px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-stone-900 text-white'
                        : 'bg-[#E6D9C5] text-stone-700 hover:bg-[#D6C6AF]'
                    }`}
                  >
                    {lang === 'th' ? cat.labelTh : cat.labelEn}{' '}
                    <span className={active ? 'text-stone-300' : 'text-stone-500'}>({count})</span>
                  </button>
                );
              })}
            </div>

            {/* 100 KiCad Draco GLB Models List */}
            <div className="max-h-[340px] overflow-y-auto space-y-1.5 pr-1" data-testid="glb-catalog-list">
              {filteredGlbCatalog.length === 0 ? (
                <div className="p-4 rounded-lg border border-dashed border-[#CDBEAA] bg-[#FAF3E6] text-xs text-stone-500 text-center">
                  {lang === 'th'
                    ? 'ไม่พบโมเดล 3D CAD ที่ตรงกับคำค้นหา'
                    : 'No matching KiCad 3D CAD model found.'}
                </div>
              ) : (
                filteredGlbCatalog.map((asset) => {
                  const glbBadge = getGlbVisualBadge(asset.category, asset.isBoard);
                  const GlbIcon = glbBadge.icon;
                  return (
                    <button
                      key={asset.id}
                      type="button"
                      data-testid={`add-glb-${asset.id}`}
                      onClick={() => onAddCadAsset(asset.id)}
                      className="group w-full flex items-center gap-2.5 p-2 rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] hover:border-[#EA580C] hover:bg-[#FDF8EE] text-left transition-colors cursor-pointer"
                    >
                      <div
                        className={`w-10 h-10 rounded-lg border flex flex-col items-center justify-center shrink-0 ${glbBadge.bg} ${glbBadge.fg}`}
                      >
                        <GlbIcon className="w-4 h-4" />
                        <span className="text-[8px] font-mono font-bold uppercase leading-none mt-0.5">
                          KiCad
                        </span>
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-[12px] font-bold text-stone-900 leading-tight group-hover:text-[#C2410C] transition-colors truncate">
                          {lang === 'th' ? asset.nameTh : asset.nameEn}
                        </div>
                        <div className="text-[10.5px] text-stone-600 leading-snug line-clamp-1 mt-0.5">
                          {lang === 'th' ? asset.descTh : asset.descEn}
                        </div>
                        <div className="text-[10px] font-mono text-stone-500 mt-0.5 truncate">
                          {asset.footprintMm.width}×{asset.footprintMm.length}×{asset.footprintMm.height}mm
                          {asset.pins.length > 0
                            ? ` · ${asset.pins.length} ${lang === 'th' ? 'ขา' : 'pins'}`
                            : ''}
                          {asset.selectableCount > 0
                            ? ` · ${asset.selectableCount} ${lang === 'th' ? 'ชิ้นย่อย' : 'parts'}`
                            : ''}
                        </div>
                      </div>
                      <div className="shrink-0 inline-flex items-center gap-0.5 px-2 py-1 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] group-hover:bg-[#EA580C] group-hover:border-[#EA580C] group-hover:text-white text-[10.5px] font-semibold text-stone-700 transition-colors">
                        <Plus className="w-3 h-3" />
                        <span>{lang === 'th' ? 'เพิ่ม' : 'Add'}</span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>

      {/* Placed Hardware & Wires List */}
      <div className="border-t border-[#D6C6AF] pt-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-stone-700">
            {t.placedComponents} ({components.length + (boardPresent ? 1 : 0)})
          </h3>
          {selection && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={onFocusSelected}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-[10px] font-semibold text-stone-700 cursor-pointer"
              >
                <Crosshair className="w-3 h-3 text-[#EA580C]" />
                <span>{t.focusSelected}</span>
              </button>
              <button
                type="button"
                onClick={onDeleteSelected}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-200 bg-red-50 hover:bg-red-100 text-[10px] font-semibold text-red-700 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                <span>{t.deleteSelected}</span>
              </button>
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          {/* ESP32 Board Entry or Restore */}
          {boardPresent ? (
            <div
              className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border transition-colors ${
                isBoardSelected
                  ? 'border-[#EA580C] bg-orange-50/50'
                  : 'border-[#D6C6AF] bg-[#FAF3E6] hover:border-[#CDBEAA]'
              }`}
            >
              <button
                type="button"
                onClick={() => onSelect({ kind: 'esp32' }, true)}
                className="flex-1 text-left min-w-0 cursor-pointer"
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold text-stone-900">
                  <Cpu className="w-3.5 h-3.5 text-[#EA580C]" />
                  <span>ESP32 DevKit V1 (Main MCU)</span>
                </div>
                <div className="text-[10px] font-mono text-stone-500">
                  X:{boardPose.xMm} · Z:{boardPose.zMm} · ({getEffectiveRotXDeg(boardPose)}°/{boardPose.rotationDeg}°/{getEffectiveRotZDeg(boardPose)}°)
                </div>
              </button>
              <button
                type="button"
                onClick={() => {
                  onSelect({ kind: 'esp32' }, false);
                  onDeleteSelected();
                }}
                aria-label="Remove ESP32 Board"
                className="p-1.5 rounded-md text-stone-400 hover:text-red-600 hover:bg-red-50 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onRestoreBoard}
              className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-dashed border-[#EA580C] bg-orange-50/50 hover:bg-orange-50 text-xs font-semibold text-[#C2410C] cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{t.restoreEsp32}</span>
            </button>
          )}

          {components.length === 0 ? (
            <div className="p-3 rounded-lg border border-dashed border-[#CDBEAA] bg-[#FAF3E6] text-xs text-stone-500 text-center">
              {t.noComponents}
            </div>
          ) : (
            components.map((comp) => {
              const active = selectedComp?.id === comp.id;
              const pinSummary = Object.entries(comp.pinMap)
                .map(([k, v]) => `${k}:${v}`)
                .join(' · ');
              return (
                <div
                  key={comp.id}
                  className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border transition-colors ${
                    active
                      ? 'border-[#EA580C] bg-orange-50/50'
                      : 'border-[#D6C6AF] bg-[#FAF3E6] hover:border-[#CDBEAA]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelect({ kind: 'comp', id: comp.id }, true)}
                    className="flex-1 text-left min-w-0 cursor-pointer"
                  >
                    <div className="text-xs font-semibold text-stone-900 truncate">
                      {comp.label}
                    </div>
                    <div className="text-[10px] font-mono text-stone-500 truncate">
                      {pinSummary ||
                        `X:${comp.xMm} · Z:${comp.zMm} · (${getEffectiveRotXDeg(comp)}°/${comp.rotationDeg}°/${getEffectiveRotZDeg(comp)}°)`}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemoveComponent(comp.id)}
                    aria-label={`${t.deleteComp} ${comp.label}`}
                    className="p-1.5 rounded-md text-stone-400 hover:text-red-600 hover:bg-red-50 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Connected Wires List (Direct pinMap + Breadboard / Component-to-Component extraWires) */}
      {(wireList.length > 0 || extraWires.length > 0) && (
        <div className="border-t border-[#D6C6AF] pt-3 space-y-1.5">
          <div className="text-xs font-semibold text-stone-700">
            {lang === 'th'
              ? `สายไฟที่เชื่อมอยู่ (${wireList.length + extraWires.length} เส้น)`
              : `Active Jumper Wires (${wireList.length + extraWires.length})`}
          </div>
          <div className="max-h-40 overflow-y-auto space-y-1 pr-0.5">
            {wireList.map((w) => {
              const active =
                selection?.kind === 'wire' &&
                selection.compId === w.compId &&
                selection.pinKey === w.pinKey;
              return (
                <div
                  key={`${w.compId}-${w.pinKey}`}
                  className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-[11px] ${
                    active
                      ? 'border-[#EA580C] bg-orange-50/70'
                      : 'border-[#D6C6AF] bg-[#FAF3E6] hover:border-[#CDBEAA]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() =>
                      onSelect({ kind: 'wire', compId: w.compId, pinKey: w.pinKey }, true)
                    }
                    className="flex-1 text-left font-mono truncate cursor-pointer text-stone-800"
                  >
                    {w.compLabel}.{w.pinKey} <span className="text-[#EA580C]">↔</span> {w.espPin}
                  </button>
                  <button
                    type="button"
                    onClick={() => onDisconnectWire(w.compId, w.pinKey)}
                    aria-label={`Delete wire ${w.compLabel} ${w.pinKey}`}
                    className="p-1 text-stone-400 hover:text-red-600 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              );
            })}
            {extraWires.map((ew) => {
              const active = selection?.kind === 'extra_wire' && selection.id === ew.id;
              const fromLabel = formatWireEndpoint(ew.from, components);
              const toLabel = formatWireEndpoint(ew.to, components);
              return (
                <div
                  key={ew.id}
                  className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-[11px] ${
                    active
                      ? 'border-[#EA580C] bg-orange-50/70'
                      : 'border-[#D6C6AF] bg-[#FAF3E6] hover:border-[#CDBEAA]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelect({ kind: 'extra_wire', id: ew.id }, true)}
                    className="flex-1 text-left font-mono truncate cursor-pointer text-stone-800"
                  >
                    {fromLabel} <span className="text-[#EA580C]">↔</span> {toLabel}
                  </button>
                  <button
                    type="button"
                    onClick={() => onDisconnectExtraWire(ew.id)}
                    aria-label={`Delete wire ${fromLabel} to ${toLabel}`}
                    className="p-1 text-stone-400 hover:text-red-600 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Connected Cable Clips Summary */}
      {wireClips && wireClips.length > 0 && (
        <div className="border-t border-[#D6C6AF] pt-3 space-y-1.5">
          <div className="text-xs font-semibold text-stone-700">
            {lang === 'th'
              ? `คลิปรัดสายไฟบนบอร์ด (${wireClips.length})`
              : `Workbench Cable Clips (${wireClips.length})`}
          </div>
          <div className="space-y-1 max-h-28 overflow-y-auto pr-0.5">
            {wireClips.map((clip) => (
              <div
                key={clip.id}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-[#D6C6AF] bg-[#FAF3E6] text-[11px] font-mono text-stone-800"
              >
                <span>
                  {clip.id} · X:{clip.xMm.toFixed(1)} Z:{clip.zMm.toFixed(1)}
                </span>
                {onDeleteWireClip && (
                  <button
                    type="button"
                    onClick={() => onDeleteWireClip(clip.id)}
                    aria-label={`Remove clip ${clip.id}`}
                    className="p-0.5 text-stone-400 hover:text-red-600 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Selected Wire Inspector (PinMap OR Extra Point-to-Point) */}
      {(isWireSelected || isExtraWireSelected) &&
        ((isWireSelected && selectedWireComp) || (isExtraWireSelected && selectedExtraWire)) &&
        (() => {
          const activeWireId =
            isWireSelected && selection?.kind === 'wire'
              ? makePinMapWireId(selection.compId, selection.pinKey)
              : isExtraWireSelected && selectedExtraWire
                ? makeExtraWireId(selectedExtraWire.id)
                : '';
          const routeSpec = resolveWireRouteSpec(
            activeWireId,
            wireRoutes,
            isExtraWireSelected ? selectedExtraWire : undefined,
          );
          const wireStat = wireFitReport?.perWireStats.find((s) => s.wireId === activeWireId);
          const wireCol = wireFitReport?.collidingSegments.find((c) => c.wireId === activeWireId);
          const wireBend = wireFitReport?.bendRadiusWarnings.find((b) => b.wireId === activeWireId);
          const waypoints = routeSpec.waypoints ?? [];

          const seedPoint = (() => {
            if (isWireSelected && selectedWireComp) {
              return {
                xMm: Number(((boardPose.xMm + selectedWireComp.xMm) / 2).toFixed(1)),
                yMm: 10,
                zMm: Number(((boardPose.zMm + selectedWireComp.zMm) / 2).toFixed(1)),
              };
            }
            return { xMm: Number(boardPose.xMm.toFixed(1)), yMm: 10, zMm: Number(boardPose.zMm.toFixed(1)) };
          })();

          const ROUTE_MODES: Array<{ id: WireRouteMode; th: string; en: string }> = [
            { id: 'auto', th: 'อัตโนมัติ', en: 'Auto' },
            { id: 'direct', th: 'ตรง', en: 'Direct' },
            { id: 'perimeter', th: 'อ้อมขอบ', en: 'Perimeter' },
            { id: 'low_profile', th: 'แนบต่ำ', en: 'Low' },
            { id: 'under_pcb', th: 'ใต้ PCB', en: 'Under' },
            { id: 'custom', th: 'กำหนดเอง', en: 'Custom' },
          ];

          return (
            <div
              data-testid="selected-wire-inspector"
              className="border-t border-[#D6C6AF] pt-3 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-stone-800 truncate">
                  {isWireSelected && selectedWireComp && selection?.kind === 'wire' ? (
                    <>
                      {lang === 'th' ? 'สายไฟที่เลือก' : 'Selected Wire'}:{' '}
                      <span className="font-mono text-[#EA580C]">
                        {selectedWireComp.label}.{selection.pinKey}
                      </span>
                    </>
                  ) : (
                    <span>
                      {lang === 'th' ? 'สายเชื่อมอิสระที่เลือก' : 'Selected Point-to-Point Wire'}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (isWireSelected && selection?.kind === 'wire') {
                      onDisconnectWire(selection.compId, selection.pinKey);
                    } else if (isExtraWireSelected && selectedExtraWire) {
                      onDisconnectExtraWire(selectedExtraWire.id);
                    }
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-red-200 bg-red-50 hover:bg-red-100 text-xs font-semibold text-red-700 cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>{t.deleteSelected}</span>
                </button>
              </div>

              {isWireSelected && selectedWireComp && selection?.kind === 'wire' ? (
                <label className="block space-y-1">
                  <span className="text-[11px] text-stone-500">
                    {lang === 'th' ? 'ปลายทางบนบอร์ด ESP32' : 'Connected ESP32 Pin'}
                  </span>
                  <select
                    value={selectedWireComp.pinMap[selection.pinKey] ?? ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) {
                        onDisconnectWire(selection.compId, selection.pinKey);
                      } else {
                        onUpdateComponent(selection.compId, {
                          pinMap: { ...selectedWireComp.pinMap, [selection.pinKey]: val },
                        });
                      }
                    }}
                    className="w-full px-2 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#FAF3E6] text-xs font-mono text-stone-800"
                  >
                    <option value="">-- {lang === 'th' ? 'ถอดสาย' : 'Disconnected'} --</option>
                    <option value="GND">GND</option>
                    <option value="GND_L">GND_L (Left)</option>
                    <option value="GND_R">GND_R (Right)</option>
                    <option value="3V3">3V3 (3.3V)</option>
                    <option value="VIN">VIN (5V)</option>
                    {SELECTABLE_GPIO_PINS.map((gp) => (
                      <option key={`wire-${gp.side}-${gp.label}`} value={gp.label}>
                        {gp.label} (GPIO{gp.gpio})
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                selectedExtraWire && (
                  <div className="px-2.5 py-2 rounded-lg border border-[#D6C6AF] bg-[#FAF3E6] font-mono text-xs text-stone-800">
                    {formatWireEndpoint(selectedExtraWire.from, components)}{' '}
                    <span className="text-[#EA580C]">↔</span>{' '}
                    {formatWireEndpoint(selectedExtraWire.to, components)}
                  </div>
                )
              )}

              {/* Freeform 3D Route Dressing & Sculpting Controls */}
              {onUpdateWireRoute && (
                <div className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-stone-800">
                      {lang === 'th' ? 'จัดเส้นทางสาย 3D' : '3D Wire Routing Mode'}
                    </span>
                    {wireStat && (
                      <span className="text-[10.5px] font-mono tabular-nums text-stone-600">
                        H:{wireStat.peakYmm.toFixed(1)}mm · R:{wireStat.minBendRadiusMm.toFixed(1)}mm ·{' '}
                        {wireStat.lengthMm.toFixed(0)}mm
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-3 gap-1">
                    {ROUTE_MODES.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        data-testid={`wire-mode-${m.id}`}
                        onClick={() => {
                          if (m.id === 'auto') {
                            onUpdateWireRoute(activeWireId, null);
                          } else {
                            onUpdateWireRoute(activeWireId, {
                              ...routeSpec,
                              mode: m.id,
                              waypoints:
                                m.id === 'custom' && waypoints.length === 0
                                  ? [seedPoint]
                                  : routeSpec.waypoints,
                            });
                          }
                        }}
                        className={`px-1.5 py-1 rounded border text-[10.5px] font-semibold cursor-pointer transition-colors ${
                          routeSpec.mode === m.id
                            ? 'border-[#EA580C] bg-[#FCEBD9] text-[#C2410C]'
                            : 'border-[#CDBEAA] bg-[#F2E8DA] text-stone-700 hover:bg-[#EAE0D0]'
                        }`}
                      >
                        {lang === 'th' ? m.th : m.en}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap gap-1 pt-0.5">
                    <button
                      type="button"
                      data-testid="wire-add-waypoint-btn"
                      onClick={() => {
                        const baseWps = waypoints.length > 0 ? waypoints : [seedPoint];
                        const lastWp = baseWps[baseWps.length - 1];
                        const nextWp =
                          waypoints.length === 0
                            ? seedPoint
                            : {
                                xMm: Number((lastWp.xMm + 8).toFixed(1)),
                                yMm: lastWp.yMm,
                                zMm: Number((lastWp.zMm + 6).toFixed(1)),
                              };
                        onUpdateWireRoute(activeWireId, {
                          ...routeSpec,
                          mode: 'custom',
                          waypoints: waypoints.length === 0 ? [nextWp] : [...baseWps, nextWp],
                        });
                      }}
                      className="px-2 py-1 rounded border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-[10.5px] font-semibold text-stone-800 cursor-pointer"
                    >
                      {lang === 'th' ? '+ เพิ่มจุดดัด' : '+ Waypoint'}
                    </button>
                    <button
                      type="button"
                      data-testid="wire-y-up-btn"
                      onClick={() => {
                        const baseWps = waypoints.length > 0 ? waypoints : [seedPoint];
                        onUpdateWireRoute(activeWireId, {
                          ...routeSpec,
                          mode: 'custom',
                          waypoints: baseWps.map((wp) => ({
                            ...wp,
                            yMm: Number(Math.min(55, wp.yMm + 2).toFixed(1)),
                          })),
                        });
                      }}
                      className="px-2 py-1 rounded border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-[10.5px] font-semibold text-stone-800 cursor-pointer"
                    >
                      Y +2mm
                    </button>
                    <button
                      type="button"
                      data-testid="wire-y-down-btn"
                      onClick={() => {
                        const baseWps = waypoints.length > 0 ? waypoints : [seedPoint];
                        onUpdateWireRoute(activeWireId, {
                          ...routeSpec,
                          mode: 'custom',
                          waypoints: baseWps.map((wp) => ({
                            ...wp,
                            yMm: Number(Math.max(-10, wp.yMm - 2).toFixed(1)),
                          })),
                        });
                      }}
                      className="px-2 py-1 rounded border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-[10.5px] font-semibold text-stone-800 cursor-pointer"
                    >
                      Y -2mm
                    </button>
                    {waypoints.length > 0 && (
                      <button
                        type="button"
                        data-testid="wire-clear-waypoints-btn"
                        onClick={() => onUpdateWireRoute(activeWireId, null)}
                        className="px-2 py-1 rounded border border-red-200 bg-red-50 hover:bg-red-100 text-[10.5px] font-semibold text-red-700 cursor-pointer"
                      >
                        {lang === 'th' ? 'ล้างจุดดัด' : 'Reset Path'}
                      </button>
                    )}
                  </div>

                  <p className="text-[10.5px] text-stone-500 leading-snug">
                    {lang === 'th'
                      ? `มีจุดดัดอิสระ ${waypoints.length} จุด · ลากลูกบอลสีส้ม/เหลืองใน 3D (กด Shift หรือจับกรวยด้านบนเพื่อปรับความสูง Y)`
                      : `${waypoints.length} control point(s) · Drag the amber node in 3D (hold Shift or pull orange cone for Y height).`}
                  </p>

                  {wireCol && (
                    <div className="rounded border border-red-300 bg-red-50 px-2 py-1 text-[10.5px] text-red-800">
                      {lang === 'th' ? wireCol.causeTh : wireCol.causeEn}
                    </div>
                  )}
                  {wireBend && (
                    <div className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[10.5px] text-amber-900">
                      {lang === 'th' ? wireBend.messageTh : wireBend.messageEn}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })()}

      {/* Inspector: ESP32 Board Pose OR Selected Component */}
      {isBoardSelected && boardPresent ? (
        <div className="border-t border-[#D6C6AF] pt-3 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-stone-800">
              <Compass className="w-3.5 h-3.5 text-[#EA580C]" />
              <span>{t.boardPose}</span>
            </div>
            <button
              type="button"
              onClick={() =>
                onUpdateBoardPose({
                  ...boardPose,
                  rotationDeg: (boardPose.rotationDeg + 90) % 360,
                })
              }
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-xs font-medium text-stone-700 cursor-pointer"
            >
              <RotateCw className="w-3 h-3" />
              <span>+90°</span>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1">
              <div className="flex justify-between text-[11px] text-stone-600">
                <span>{t.positionX}</span>
                <span className="font-mono tabular-nums">{boardPose.xMm} mm</span>
              </div>
              <input
                type="range"
                min={-Math.max(150, Math.ceil((Math.abs(boardPose.xMm) + 50) / 50) * 50)}
                max={Math.max(150, Math.ceil((Math.abs(boardPose.xMm) + 50) / 50) * 50)}
                step={1}
                value={boardPose.xMm}
                onChange={(e) =>
                  onUpdateBoardPose({ ...boardPose, xMm: Number(e.target.value) })
                }
                className="w-full accent-[#EA580C]"
              />
            </label>
            <label className="block space-y-1">
              <div className="flex justify-between text-[11px] text-stone-600">
                <span>{t.positionZ}</span>
                <span className="font-mono tabular-nums">{boardPose.zMm} mm</span>
              </div>
              <input
                type="range"
                min={-Math.max(150, Math.ceil((Math.abs(boardPose.zMm) + 50) / 50) * 50)}
                max={Math.max(150, Math.ceil((Math.abs(boardPose.zMm) + 50) / 50) * 50)}
                step={1}
                value={boardPose.zMm}
                onChange={(e) =>
                  onUpdateBoardPose({ ...boardPose, zMm: Number(e.target.value) })
                }
                className="w-full accent-[#EA580C]"
              />
            </label>
          </div>

          {render3DRotationControls({
            rotX: getEffectiveRotXDeg(boardPose),
            rotY: boardPose.rotationDeg,
            rotZ: getEffectiveRotZDeg(boardPose),
            yMm: boardPose.yMm ?? 0,
            testIdPrefix: 'board',
            onApply: (next) =>
              onUpdateBoardPose({
                ...boardPose,
                rotXDeg: next.rotXDeg,
                rotationDeg: next.rotationDeg,
                rotZDeg: next.rotZDeg,
                yMm: next.yMm,
                standVertical: Math.abs(next.rotXDeg) >= 60 && Math.abs(next.rotXDeg) <= 120,
              }),
          })}

          {selectedMatingInfo?.movingId === '__esp32__' &&
            renderPinMatingCard(
              '__esp32__',
              selectedMatingInfo.report,
              selectedMatingInfo.hasMalePins,
            )}

          {/* Static ESP32 DevKit V1 Technical Summary */}
          <div className="rounded-lg border border-[#D6C6AF] bg-[#FAF3E6] p-2.5 space-y-1.5">
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-stone-800">
              <Info className="w-3.5 h-3.5 text-[#EA580C]" />
              <span>
                {lang === 'th' ? 'สเปกบอร์ด ESP32 DevKit V1 (30 ขา)' : 'ESP32 DevKit V1 Specs (30-Pin)'}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-[10.5px] text-stone-600">
              <div>
                <span className="font-semibold text-stone-800">MCU:</span> Xtensa Dual 240MHz
              </div>
              <div>
                <span className="font-semibold text-stone-800">Logic:</span> 3.3V (VIN 5V)
              </div>
              <div>
                <span className="font-semibold text-stone-800">I2C:</span> D21 (SDA) / D22 (SCL)
              </div>
              <div>
                <span className="font-semibold text-stone-800">SPI:</span> D5/18/19/23
              </div>
              <div className="col-span-2 text-stone-500">
                {lang === 'th'
                  ? 'ชี้เมาส์บนชิ้นส่วนย่อย (ชิป, ตัวต้านทาน, C, LED) ใน 3D เพื่อยกดูคำอธิบายทีละชิ้น'
                  : 'Hover individual SMD parts (ICs, resistors, caps, LEDs) in 3D to lift & inspect.'}
              </div>
            </div>
          </div>
        </div>
      ) : (
        selectedComp && (
          <div className="border-t border-[#D6C6AF] pt-3 space-y-3">
            <div className="flex items-center justify-between gap-1.5">
              <input
                type="text"
                aria-label="Component Label"
                value={selectedComp.label}
                onChange={(e) =>
                  onUpdateComponent(selectedComp.id, { label: e.target.value })
                }
                className="flex-1 min-w-0 px-2 py-1 rounded-md border border-[#CDBEAA] bg-[#FAF3E6] text-xs font-semibold text-stone-900"
              />
              <button
                type="button"
                onClick={() =>
                  onUpdateComponent(selectedComp.id, {
                    rotationDeg: (selectedComp.rotationDeg + 90) % 360,
                  })
                }
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-xs font-medium text-stone-700 cursor-pointer shrink-0"
              >
                <RotateCw className="w-3 h-3" />
                <span>+90°</span>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <div className="flex justify-between text-[11px] text-stone-600">
                  <span>{t.positionX}</span>
                  <span className="font-mono tabular-nums">{selectedComp.xMm} mm</span>
                </div>
                <input
                  type="range"
                  min={-Math.max(150, Math.ceil((Math.abs(selectedComp.xMm) + 50) / 50) * 50)}
                  max={Math.max(150, Math.ceil((Math.abs(selectedComp.xMm) + 50) / 50) * 50)}
                  step={1}
                  value={selectedComp.xMm}
                  onChange={(e) =>
                    onUpdateComponent(selectedComp.id, { xMm: Number(e.target.value) })
                  }
                  className="w-full accent-[#EA580C]"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex justify-between text-[11px] text-stone-600">
                  <span>{t.positionZ}</span>
                  <span className="font-mono tabular-nums">{selectedComp.zMm} mm</span>
                </div>
                <input
                  type="range"
                  min={-Math.max(150, Math.ceil((Math.abs(selectedComp.zMm) + 50) / 50) * 50)}
                  max={Math.max(150, Math.ceil((Math.abs(selectedComp.zMm) + 50) / 50) * 50)}
                  step={1}
                  value={selectedComp.zMm}
                  onChange={(e) =>
                    onUpdateComponent(selectedComp.id, { zMm: Number(e.target.value) })
                  }
                  className="w-full accent-[#EA580C]"
                />
              </label>
            </div>

            {render3DRotationControls({
              rotX: getEffectiveRotXDeg(selectedComp),
              rotY: selectedComp.rotationDeg,
              rotZ: getEffectiveRotZDeg(selectedComp),
              yMm: selectedComp.yMm ?? 0,
              testIdPrefix: 'comp',
              onApply: (next) =>
                onUpdateComponent(selectedComp.id, {
                  rotXDeg: next.rotXDeg,
                  rotationDeg: next.rotationDeg,
                  rotZDeg: next.rotZDeg,
                  yMm: next.yMm,
                  standVertical: Math.abs(next.rotXDeg) >= 60 && Math.abs(next.rotXDeg) <= 120,
                }),
            })}

            {selectedMatingInfo?.movingId === selectedComp.id &&
              renderPinMatingCard(
                selectedComp.id,
                selectedMatingInfo.report,
                selectedMatingInfo.hasMalePins,
              )}

            {selectedComp.type === 'led' && (
              <div className="flex items-center justify-between">
                <span className="text-xs text-stone-600">LED Color</span>
                <div className="flex items-center gap-1.5">
                  {LED_COLORS.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      aria-label={`Set LED color ${hex}`}
                      onClick={() => onUpdateComponent(selectedComp.id, { color: hex })}
                      style={{ backgroundColor: hex }}
                      className={`w-5 h-5 rounded-full border cursor-pointer ${
                        selectedComp.color === hex
                          ? 'ring-2 ring-[#EA580C] ring-offset-1 border-stone-800'
                          : 'border-stone-300'
                      }`}
                    />
                  ))}
                </div>
              </div>
            )}

            {selectedComp.type === 'breadboard' ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-stone-700">
                    {lang === 'th' ? 'ช่องเสียบบน Breadboard (400 จุดต่อ)' : 'Breadboard Sockets (400 Tie Points)'}
                  </span>
                  <button
                    type="button"
                    onClick={() => onChangeTool('wire')}
                    className="text-[10px] font-semibold text-[#EA580C] hover:underline cursor-pointer"
                  >
                    {lang === 'th' ? 'เปิดโหมดต่อสาย →' : 'Open Wire Tool →'}
                  </button>
                </div>
                <p className="text-[11px] text-stone-500 leading-snug">
                  {lang === 'th'
                    ? 'แถว a–e และ f–j เชื่อมไฟฟ้าถึงกันตามแนวนอน ส่วนราง +/- เชื่อมตลอดแนวตั้ง คลิกที่รูทองเหลืองบน 3D เพื่อต่อสายได้ทันที'
                    : 'Rows a–e and f–j share internal tie strips; +/- rails run vertically. Click any brass socket in 3D Wire mode to connect.'}
                </p>
                {(() => {
                  const bbWires = extraWires.filter(
                    (w) =>
                      (w.from.kind === 'comp' && w.from.compId === selectedComp.id) ||
                      (w.to.kind === 'comp' && w.to.compId === selectedComp.id),
                  );
                  if (bbWires.length === 0) {
                    return (
                      <div className="p-2.5 rounded-lg border border-dashed border-[#CDBEAA] bg-[#F2E8DA] text-[11px] text-stone-500 text-center">
                        {lang === 'th' ? 'ยังไม่มีสายเสียบบน Breadboard นี้' : 'No wires plugged into this breadboard yet.'}
                      </div>
                    );
                  }
                  return (
                    <div className="space-y-1 max-h-32 overflow-y-auto">
                      {bbWires.map((w) => (
                        <div
                          key={w.id}
                          className="flex items-center justify-between gap-2 px-2 py-1 rounded border border-[#D6C6AF] bg-[#FAF3E6] text-[11px] font-mono"
                        >
                          <button
                            type="button"
                            onClick={() => onSelect({ kind: 'extra_wire', id: w.id }, true)}
                            className="flex-1 text-left truncate cursor-pointer text-stone-800"
                          >
                            {formatWireEndpoint(w.from, components)} ↔ {formatWireEndpoint(w.to, components)}
                          </button>
                          <button
                            type="button"
                            onClick={() => onDisconnectExtraWire(w.id)}
                            aria-label="Remove breadboard wire"
                            className="p-0.5 text-stone-400 hover:text-red-600 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  );
                })()}
              </div>
            ) : (
              <div className="space-y-3">
                {selectedComp.type === 'cad_glb' && selectedComp.cadAssetId && (() => {
                  const cadAsset = getGlbAssetById(selectedComp.cadAssetId);
                  if (!cadAsset) return null;
                  return (
                    <div className="p-2.5 rounded-lg border border-emerald-200 bg-emerald-50/70 text-[11px] text-emerald-950 space-y-1">
                      <div className="font-bold">
                        {lang === 'th' ? cadAsset.nameTh : cadAsset.nameEn}
                      </div>
                      <div className="font-mono text-[10px] text-emerald-800">
                        {cadAsset.footprintMm.width}×{cadAsset.footprintMm.length}×{cadAsset.footprintMm.height}mm · {cadAsset.license}
                      </div>
                    </div>
                  );
                })()}
                {getComponentPinDefs(selectedComp).length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-stone-700">{t.pinWiring}</span>
                      <span className="text-[10px] font-mono text-stone-500">
                        {getComponentPinDefs(selectedComp).length}{' '}
                        {lang === 'th' ? 'ขา' : 'pins'}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 max-h-60 overflow-y-auto pr-1">
                      {getComponentPinDefs(selectedComp).map((p) => {
                        const currentPin = selectedComp.pinMap[p.key] ?? '';
                        return (
                          <label key={p.key} className="block space-y-1">
                            <span className="text-[11px] text-stone-500 truncate block">{p.label}</span>
                            <select
                              value={String(currentPin)}
                              onChange={(e) => {
                                const val = e.target.value;
                                if (!val) {
                                  onDisconnectWire(selectedComp.id, p.key);
                                } else {
                                  onUpdateComponent(selectedComp.id, {
                                    pinMap: { ...selectedComp.pinMap, [p.key]: val },
                                  });
                                }
                              }}
                              className="w-full px-2 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#FAF3E6] text-xs font-mono text-stone-800 focus:outline-none focus:border-[#EA580C]"
                            >
                              <option value="">-- {lang === 'th' ? 'ไม่ต่อสาย' : 'Unconnected'} --</option>
                              <option value="GND">GND</option>
                              <option value="GND_L">GND_L (Left)</option>
                              <option value="GND_R">GND_R (Right)</option>
                              <option value="3V3">3V3 (3.3V)</option>
                              <option value="VIN">VIN (5V)</option>
                              {SELECTABLE_GPIO_PINS.map((gp) => (
                                <option key={`${gp.side}-${gp.label}`} value={gp.label}>
                                  {gp.label} (GPIO{gp.gpio})
                                </option>
                              ))}
                            </select>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                {(() => {
                  const compExtraWires = extraWires.filter(
                    (w) =>
                      (w.from.kind === 'comp' && w.from.compId === selectedComp.id) ||
                      (w.to.kind === 'comp' && w.to.compId === selectedComp.id),
                  );
                  if (compExtraWires.length === 0) return null;
                  return (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold text-stone-600">
                        {lang === 'th' ? 'สายไฟที่ต่อในโหมด 3D' : '3D Connected Wires'} ({compExtraWires.length})
                      </div>
                      <div className="space-y-1 max-h-32 overflow-y-auto pr-1">
                        {compExtraWires.map((w) => (
                          <div
                            key={w.id}
                            className="flex items-center justify-between gap-2 px-2 py-1 rounded border border-[#D6C6AF] bg-[#FAF3E6] text-[11px] font-mono"
                          >
                            <button
                              type="button"
                              onClick={() => onSelect({ kind: 'extra_wire', id: w.id }, true)}
                              className="flex-1 text-left truncate cursor-pointer text-stone-800"
                            >
                              {formatWireEndpoint(w.from, components)} ↔ {formatWireEndpoint(w.to, components)}
                            </button>
                            <button
                              type="button"
                              onClick={() => onDisconnectExtraWire(w.id)}
                              aria-label="Remove connected wire"
                              className="p-0.5 text-stone-400 hover:text-red-600 cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}
          </div>
        )
      )}
    </div>
  );
}
