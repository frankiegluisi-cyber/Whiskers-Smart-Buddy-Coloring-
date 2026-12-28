export interface PaletteColor {
  id: string;
  name: string;
  hex: string;
  ringHex: string;
  softBg: string;
}

export interface BrushSizeOption {
  id: 'small' | 'medium' | 'jumbo';
  label: string;
  px: number;
}

export interface BrushMaterialOption {
  id: 'crayon' | 'marker' | 'sparkle';
  label: string;
  opacity: number;
}

export const PALETTE_COLORS: PaletteColor[] = [
  {
    id: 'berry',
    name: 'Berry Pink',
    hex: '#FF5D8F',
    ringHex: '#BE185D',
    softBg: '#FFF0F5',
  },
  {
    id: 'tangerine',
    name: 'Tangerine',
    hex: '#FF8C42',
    ringHex: '#C2410C',
    softBg: '#FFF5EB',
  },
  {
    id: 'sunshine',
    name: 'Sunshine',
    hex: '#FFD166',
    ringHex: '#B45309',
    softBg: '#FEFCE8',
  },
  {
    id: 'mint',
    name: 'Minty',
    hex: '#38D399',
    ringHex: '#047857',
    softBg: '#ECFDF5',
  },
  {
    id: 'sky',
    name: 'Sky Blue',
    hex: '#4CC9F0',
    ringHex: '#0369A1',
    softBg: '#F0F9FF',
  },
  {
    id: 'grape',
    name: 'Grape',
    hex: '#9B72FF',
    ringHex: '#6D28D9',
    softBg: '#F5F3FF',
  },
  {
    id: 'coral',
    name: 'Coral',
    hex: '#FF6B6B',
    ringHex: '#B91C1C',
    softBg: '#FEF2F2',
  },
  {
    id: 'cocoa',
    name: 'Cocoa',
    hex: '#8D5B4C',
    ringHex: '#5C3A2E',
    softBg: '#FDF6F3',
  },
];

export const BRUSH_SIZES: BrushSizeOption[] = [
  { id: 'small', label: 'Fine', px: 10 },
  { id: 'medium', label: 'Bold', px: 18 },
  { id: 'jumbo', label: 'Jumbo', px: 28 },
];

export const BRUSH_MATERIALS: BrushMaterialOption[] = [
  { id: 'crayon', label: 'Crayon', opacity: 0.88 },
  { id: 'marker', label: 'Marker', opacity: 0.96 },
  { id: 'sparkle', label: 'Sparkle', opacity: 0.92 },
];

export function getPaletteColorById(id?: string): PaletteColor {
  if (id) {
    const found = PALETTE_COLORS.find((color) => color.id === id);
    if (found) return found;
  }
  return PALETTE_COLORS[0];
}
