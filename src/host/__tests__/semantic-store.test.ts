import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SemanticStore, type SemanticData } from '../semantic-store.js';
import type { HomeAssistant } from '../../types/index.js';

/** Create a minimal mock hass with callWS support. */
function mockHass(storedData?: SemanticData): HomeAssistant {
  const store: Record<string, unknown> = {};
  if (storedData) {
    store['signal_deck'] = storedData;
  }

  return {
    states: {},
    callWS: vi.fn(async (msg: Record<string, unknown>) => {
      if (msg.type === 'frontend/get_user_data') {
        return { value: store[msg.key as string] ?? null };
      }
      if (msg.type === 'frontend/set_user_data') {
        store[msg.key as string] = msg.value;
        return {};
      }
      return {};
    }),
    callApi: async () => ({}),
    callService: async () => {},
    language: 'en',
    locale: {},
  } as unknown as HomeAssistant;
}

describe('SemanticStore', () => {
  let hass: HomeAssistant;
  let ss: SemanticStore;

  beforeEach(async () => {
    hass = mockHass();
    ss = new SemanticStore(hass);
    await ss.load();
  });

  it('should load empty on first use', async () => {
    expect(ss.loaded).toBe(true);
    expect(ss.annotationCount).toBe(0);
    expect(ss.globalNoteCount).toBe(0);
  });

  it('should load existing data', async () => {
    const existing: SemanticData = {
      version: 1,
      annotations: {
        'sensor.temp': {
          notes: 'Living room temp',
          tags: ['climate'],
          related: [],
          updated: '2026-02-20T10:00:00Z',
        },
      },
      global_notes: [{ text: 'Three floors', updated: '2026-02-20T10:00:00Z' }],
    };
    const h = mockHass(existing);
    const s = new SemanticStore(h);
    await s.load();
    expect(s.annotationCount).toBe(1);
    expect(s.globalNoteCount).toBe(1);
    expect(s.getAnnotation('sensor.temp')?.notes).toBe('Living room temp');
  });

  // -----------------------------------------------------------------------
  // Entity annotations
  // -----------------------------------------------------------------------

  it('should set and get an annotation', async () => {
    const result = await ss.setAnnotation('sensor.temp', 'Living room temp', ['climate']);
    expect(result.notes).toBe('Living room temp');
    expect(result.tags).toEqual(['climate']);
    expect(ss.getAnnotation('sensor.temp')?.notes).toBe('Living room temp');
    // Verify it was persisted via callWS
    expect(hass.callWS).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'frontend/set_user_data', key: 'signal_deck' }),
    );
  });

  it('should merge notes when updating', async () => {
    await ss.setAnnotation('sensor.temp', 'First note', ['a']);
    await ss.setAnnotation('sensor.temp', 'Updated note');
    const ann = ss.getAnnotation('sensor.temp');
    expect(ann?.notes).toBe('Updated note');
    // Tags preserved from first set since not overridden
    expect(ann?.tags).toEqual(['a']);
  });

  it('should override tags when explicitly set', async () => {
    await ss.setAnnotation('sensor.temp', 'Note', ['a', 'b']);
    await ss.setAnnotation('sensor.temp', undefined, ['c']);
    expect(ss.getAnnotation('sensor.temp')?.tags).toEqual(['c']);
  });

  it('should delete an annotation', async () => {
    await ss.setAnnotation('sensor.temp', 'Note');
    expect(await ss.deleteAnnotation('sensor.temp')).toBe(true);
    expect(ss.getAnnotation('sensor.temp')).toBeUndefined();
    // Deleting again returns false
    expect(await ss.deleteAnnotation('sensor.temp')).toBe(false);
  });

  it('should return all annotations', async () => {
    await ss.setAnnotation('sensor.temp', 'Temp');
    await ss.setAnnotation('sensor.humidity', 'Humidity');
    const all = ss.getAllAnnotations();
    expect(Object.keys(all)).toHaveLength(2);
  });

  // -----------------------------------------------------------------------
  // Tags
  // -----------------------------------------------------------------------

  it('should set tags via setTags()', async () => {
    await ss.setTags('sensor.temp', ['kitchen', 'cyclic']);
    expect(ss.getAnnotation('sensor.temp')?.tags).toEqual(['kitchen', 'cyclic']);
  });

  it('should find entities by tag', async () => {
    await ss.setAnnotation('sensor.temp', 'T', ['kitchen']);
    await ss.setAnnotation('sensor.humidity', 'H', ['kitchen', 'bathroom']);
    await ss.setAnnotation('sensor.light', 'L', ['bathroom']);
    expect(ss.getEntitiesByTag('kitchen')).toEqual(['sensor.temp', 'sensor.humidity']);
    expect(ss.getEntitiesByTag('bathroom')).toEqual(['sensor.humidity', 'sensor.light']);
  });

  it('should list all unique tags', async () => {
    await ss.setAnnotation('sensor.temp', 'T', ['kitchen', 'cyclic']);
    await ss.setAnnotation('sensor.humidity', 'H', ['kitchen', 'bathroom']);
    expect(ss.getAllTags()).toEqual(['bathroom', 'cyclic', 'kitchen']);
  });

  // -----------------------------------------------------------------------
  // Global notes
  // -----------------------------------------------------------------------

  it('should add and get global notes', async () => {
    await ss.addGlobalNote('Three floors');
    await ss.addGlobalNote('Ground floor sensors start with gf_');
    const notes = ss.getGlobalNotes();
    expect(notes).toHaveLength(2);
    expect(notes[0].text).toBe('Three floors');
  });

  it('should delete a global note by index', async () => {
    await ss.addGlobalNote('Note 1');
    await ss.addGlobalNote('Note 2');
    expect(await ss.deleteGlobalNote(0)).toBe(true);
    expect(ss.getGlobalNotes()).toHaveLength(1);
    expect(ss.getGlobalNotes()[0].text).toBe('Note 2');
    // Invalid index
    expect(await ss.deleteGlobalNote(5)).toBe(false);
  });

  // -----------------------------------------------------------------------
  // Entity enrichment
  // -----------------------------------------------------------------------

  it('should enrich entity with annotation', async () => {
    await ss.setAnnotation('sensor.temp', 'Living room temp', ['climate']);
    const entity: Record<string, unknown> = { entity_id: 'sensor.temp', state: '22.5' };
    ss.enrichEntity(entity);
    expect(entity._annotation).toBeDefined();
    expect((entity._annotation as { notes: string }).notes).toBe('Living room temp');
  });

  it('should not enrich entity without annotation', () => {
    const entity: Record<string, unknown> = { entity_id: 'sensor.missing', state: '0' };
    ss.enrichEntity(entity);
    expect(entity._annotation).toBeUndefined();
  });

  // -----------------------------------------------------------------------
  // Context summary
  // -----------------------------------------------------------------------

  it('should build context summary', async () => {
    await ss.addGlobalNote('Three floors');
    await ss.setAnnotation('sensor.temp', 'Living room temp', ['climate']);
    const summary = ss.buildContextSummary();
    expect(summary).toContain('Three floors');
    expect(summary).toContain('sensor.temp');
    expect(summary).toContain('Living room temp');
    expect(summary).toContain('[climate]');
  });

  it('should return empty string when no annotations', () => {
    expect(ss.buildContextSummary()).toBe('');
  });

  // -----------------------------------------------------------------------
  // hassRef update
  // -----------------------------------------------------------------------

  it('should update hass reference', () => {
    const newHass = mockHass();
    ss.hassRef = newHass;
    // No assertion needed — just verify it doesn't throw
  });
});
