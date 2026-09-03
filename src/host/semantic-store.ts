/**
 * SemanticStore — persistent per-user annotation layer.
 *
 * Uses the HA `frontend/set_user_data` / `frontend/get_user_data` WebSocket
 * API to store annotations server-side. This store survives HA restarts and
 * is available from any browser for the same HA user.
 *
 * Storage key: "signal_deck"
 * Schema version: 1
 */

import type { HomeAssistant } from '../types/index.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Annotation attached to a specific entity. */
export interface EntityAnnotation {
  /** Free-form note text. */
  notes: string;
  /** Semantic tags (e.g. "kitchen", "cyclic", "appliance"). */
  tags: string[];
  /** Entities this one is related to. */
  related: string[];
  /** ISO timestamp of last update. */
  updated: string;
}

/** A global note (not attached to any specific entity). */
export interface GlobalNote {
  text: string;
  updated: string;
}

/** The full stored value under the "signal_deck" user data key. */
export interface SemanticData {
  version: 1;
  annotations: Record<string, EntityAnnotation>;
  global_notes: GlobalNote[];
}

const STORAGE_KEY = 'signal_deck';
const EMPTY_DATA: SemanticData = {
  version: 1,
  annotations: {},
  global_notes: [],
};

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

/**
 * In-memory cache backed by HA's frontend user data store.
 *
 * Call `load()` once at card init, then use the sync accessors.
 * Writes go through `_save()` which calls `frontend/set_user_data`.
 */
export class SemanticStore {
  private hass: HomeAssistant;
  private data: SemanticData = { ...EMPTY_DATA, annotations: {}, global_notes: [] };
  private _loaded = false;

  constructor(hass: HomeAssistant) {
    this.hass = hass;
  }

  /** Update the hass reference (e.g. on reconnect). */
  set hassRef(hass: HomeAssistant) {
    this.hass = hass;
  }

  /** Whether the store has been loaded from HA. */
  get loaded(): boolean {
    return this._loaded;
  }

  // -----------------------------------------------------------------------
  // Load / Save
  // -----------------------------------------------------------------------

  /** Load stored annotations from HA. Call once at card init. */
  async load(): Promise<void> {
    try {
      const result = await this.hass.callWS<{ value: SemanticData | null }>({
        type: 'frontend/get_user_data',
        key: STORAGE_KEY,
      });
      if (result?.value && typeof result.value === 'object' && result.value.version === 1) {
        this.data = result.value;
      } else {
        this.data = { ...EMPTY_DATA, annotations: {}, global_notes: [] };
      }
    } catch {
      // First time — no data yet. That's fine.
      this.data = { ...EMPTY_DATA, annotations: {}, global_notes: [] };
    }
    this._loaded = true;
  }

  /** Persist the current data to HA. */
  private async _save(): Promise<void> {
    await this.hass.callWS({
      type: 'frontend/set_user_data',
      key: STORAGE_KEY,
      value: this.data,
    });
  }

  // -----------------------------------------------------------------------
  // Entity annotations
  // -----------------------------------------------------------------------

  /** Get annotation for a specific entity, or undefined. */
  getAnnotation(entityId: string): EntityAnnotation | undefined {
    return this.data.annotations[entityId];
  }

  /** Get all entity annotations. */
  getAllAnnotations(): Record<string, EntityAnnotation> {
    return { ...this.data.annotations };
  }

  /** Set or update annotation for an entity. Merges with existing. */
  async setAnnotation(
    entityId: string,
    notes?: string,
    tags?: string[],
    related?: string[],
  ): Promise<EntityAnnotation> {
    const existing = this.data.annotations[entityId];
    const now = new Date().toISOString();

    const updated: EntityAnnotation = {
      notes: notes ?? existing?.notes ?? '',
      tags: tags ?? existing?.tags ?? [],
      related: related ?? existing?.related ?? [],
      updated: now,
    };

    this.data.annotations[entityId] = updated;
    await this._save();
    return updated;
  }

  /** Delete annotation for an entity. Returns true if it existed. */
  async deleteAnnotation(entityId: string): Promise<boolean> {
    if (!(entityId in this.data.annotations)) return false;
    delete this.data.annotations[entityId];
    await this._save();
    return true;
  }

  // -----------------------------------------------------------------------
  // Tags
  // -----------------------------------------------------------------------

  /** Set tags on an entity annotation (creates annotation if needed). */
  async setTags(entityId: string, tags: string[]): Promise<EntityAnnotation> {
    return this.setAnnotation(entityId, undefined, tags);
  }

  /** Get all entities that have a specific tag. */
  getEntitiesByTag(tag: string): string[] {
    const result: string[] = [];
    for (const [entityId, ann] of Object.entries(this.data.annotations)) {
      if (ann.tags.includes(tag)) {
        result.push(entityId);
      }
    }
    return result;
  }

  /** Get all unique tags used across all annotations. */
  getAllTags(): string[] {
    const tags = new Set<string>();
    for (const ann of Object.values(this.data.annotations)) {
      for (const tag of ann.tags) {
        tags.add(tag);
      }
    }
    return [...tags].sort();
  }

  // -----------------------------------------------------------------------
  // Global notes
  // -----------------------------------------------------------------------

  /** Get all global notes. */
  getGlobalNotes(): GlobalNote[] {
    return [...this.data.global_notes];
  }

  /** Add a global note. */
  async addGlobalNote(text: string): Promise<GlobalNote> {
    const note: GlobalNote = {
      text,
      updated: new Date().toISOString(),
    };
    this.data.global_notes.push(note);
    await this._save();
    return note;
  }

  /** Delete a global note by index. Returns true if valid index. */
  async deleteGlobalNote(index: number): Promise<boolean> {
    if (index < 0 || index >= this.data.global_notes.length) return false;
    this.data.global_notes.splice(index, 1);
    await this._save();
    return true;
  }

  // -----------------------------------------------------------------------
  // Bulk / context helpers
  // -----------------------------------------------------------------------

  /** Get the full data (for serialization to Rust). */
  getAll(): SemanticData {
    return this.data;
  }

  /**
   * Build a context summary for the analyst LLM.
   * Returns empty string if no annotations exist.
   */
  buildContextSummary(): string {
    const parts: string[] = [];

    // Global notes
    if (this.data.global_notes.length > 0) {
      parts.push('PREVIOUS OBSERVATIONS (global):');
      for (const note of this.data.global_notes) {
        parts.push(`  - ${note.text}`);
      }
    }

    // Entity annotations
    const entries = Object.entries(this.data.annotations);
    if (entries.length > 0) {
      parts.push('PREVIOUS OBSERVATIONS (per-entity):');
      for (const [entityId, ann] of entries) {
        const tagStr = ann.tags.length > 0 ? ` [${ann.tags.join(', ')}]` : '';
        const relStr = ann.related.length > 0 ? ` (related: ${ann.related.join(', ')})` : '';
        parts.push(`  ${entityId}:${tagStr}${relStr} ${ann.notes}`);
      }
    }

    return parts.join('\n');
  }

  /**
   * Enrich an entity state object with its annotation (if any).
   * Mutates the object by adding an `_annotation` key.
   */
  enrichEntity(entity: Record<string, unknown>): void {
    const entityId = entity.entity_id as string;
    if (!entityId) return;
    const ann = this.data.annotations[entityId];
    if (ann) {
      entity._annotation = ann;
    }
  }

  /** Number of entity annotations stored. */
  get annotationCount(): number {
    return Object.keys(this.data.annotations).length;
  }

  /** Number of global notes stored. */
  get globalNoteCount(): number {
    return this.data.global_notes.length;
  }
}
