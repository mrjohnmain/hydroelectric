// Educational content: the Big Ideas and one card per part, linking water to electronics.

export interface PartDoc {
  water: string;      // what it is in the water world
  elec: string;       // what it is in electronics
  rule: string;       // the key rule / formula
  sizes: string;      // how sizes change behaviour
  real: string;       // where you'd find it
  fun: string;        // a fun fact
  symbol: string;     // inner SVG for the schematic symbol, viewBox 0 0 90 40
}

import parts from '../config/parts.json';
import lessons from '../config/lessons.json';

/** The wording for each part comes from config/parts.json (the "docs" block of each part). */
export const PART_DOCS: Record<string, PartDoc> = Object.fromEntries(
  Object.entries((parts as unknown as { parts: Record<string, { docs: PartDoc }> }).parts).map(([type, p]) => [type, p.docs]));

export interface Lesson { emoji: string; title: string; text: string }
export const LESSONS: Lesson[] = lessons as Lesson[];
