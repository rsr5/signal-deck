import { describe, it, expect, vi } from 'vitest';
import { fulfillHostCall, isHostCall, isAnnotationWrite, ANNOTATION_WRITE_METHODS } from '../host-functions.js';
import { SemanticStore } from '../semantic-store.js';
import type { HomeAssistant, HassEntity } from '../../types/index.js';

/** Create a minimal mock hass object. */
function mockHass(states: Record<string, Partial<HassEntity>>): HomeAssistant {
  const fullStates: Record<string, HassEntity> = {};
  for (const [id, partial] of Object.entries(states)) {
    fullStates[id] = {
      entity_id: id,
      state: 'unknown',
      attributes: {},
      last_changed: '2026-02-15T10:00:00Z',
      last_updated: '2026-02-15T10:00:00Z',
      context: { id: '1', parent_id: null, user_id: null },
      ...partial,
    };
  }
  return {
    states: fullStates,
    callWS: async () => ({}),
    callApi: async () => ({}),
    callService: async () => {},
    language: 'en',
    locale: {},
  } as unknown as HomeAssistant;
}

describe('fulfillHostCall', () => {
  it('should return all states for get_states without domain', async () => {
    const hass = mockHass({
      'sensor.temp': { state: '22.5' },
      'binary_sensor.door': { state: 'off' },
    });
    const result = await fulfillHostCall(hass, 'get_states', {});
    const data = JSON.parse(result.data);
    expect(data).toHaveLength(2);
  });

  it('should filter states by domain', async () => {
    const hass = mockHass({
      'sensor.temp': { state: '22.5' },
      'binary_sensor.door': { state: 'off' },
    });
    const result = await fulfillHostCall(hass, 'get_states', { domain: 'sensor' });
    const data = JSON.parse(result.data);
    expect(data).toHaveLength(1);
    expect(data[0].entity_id).toBe('sensor.temp');
  });

  it('should return a single state for get_state', async () => {
    const hass = mockHass({
      'sensor.temp': { state: '22.5', attributes: { unit_of_measurement: '°C' } },
    });
    const result = await fulfillHostCall(hass, 'get_state', { entity_id: 'sensor.temp' });
    const data = JSON.parse(result.data);
    expect(data.entity_id).toBe('sensor.temp');
    expect(data.state).toBe('22.5');
  });

  it('should return error for missing entity', async () => {
    const hass = mockHass({});
    const result = await fulfillHostCall(hass, 'get_state', { entity_id: 'sensor.missing' });
    const data = JSON.parse(result.data);
    expect(data.error).toContain('not found');
  });

  it('should find entities by glob pattern', async () => {
    const hass = mockHass({
      'binary_sensor.lr_occupied': { state: 'on' },
      'binary_sensor.br_occupied': { state: 'off' },
      'sensor.temp': { state: '22.5' },
    });
    const result = await fulfillHostCall(hass, 'find_entities', { pattern: '*occupied*' });
    const data = JSON.parse(result.data);
    expect(data).toHaveLength(2);
  });

  it('should return error for unknown method', async () => {
    const hass = mockHass({});
    const result = await fulfillHostCall(hass, 'unknown_method', {});
    const data = JSON.parse(result.data);
    expect(data.error).toContain('Unknown');
  });
});

describe('isHostCall', () => {
  it('should return true for host_call spec', () => {
    expect(isHostCall({ type: 'host_call', call_id: '1', method: 'x', params: {} })).toBe(true);
  });

  it('should return false for text spec', () => {
    expect(isHostCall({ type: 'text', content: 'hello' })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Annotation host functions
// ---------------------------------------------------------------------------

/** Create a mock hass + loaded semantic store. */
async function mockHassWithStore(
  states: Record<string, Partial<HassEntity>>,
): Promise<{ hass: HomeAssistant; store: SemanticStore }> {
  const fullStates: Record<string, HassEntity> = {};
  for (const [id, partial] of Object.entries(states)) {
    fullStates[id] = {
      entity_id: id,
      state: 'unknown',
      attributes: {},
      last_changed: '2026-02-15T10:00:00Z',
      last_updated: '2026-02-15T10:00:00Z',
      context: { id: '1', parent_id: null, user_id: null },
      ...partial,
    };
  }
  const hass = {
    states: fullStates,
    callWS: vi.fn(async () => ({ value: null })),
    callApi: async () => ({}),
    callService: async () => {},
    language: 'en',
    locale: {},
  } as unknown as HomeAssistant;

  const store = new SemanticStore(hass);
  await store.load();
  return { hass, store };
}

describe('annotation host functions', () => {
  it('should set and get annotation via host calls', async () => {
    const { hass, store } = await mockHassWithStore({
      'sensor.temp': { state: '22.5' },
    });

    // Set annotation
    const setResult = await fulfillHostCall(hass, 'set_annotation', {
      entity_id: 'sensor.temp',
      notes: 'Living room temp sensor',
      tags: ['climate'],
    }, store);
    const setData = JSON.parse(setResult.data);
    expect(setData.notes).toBe('Living room temp sensor');
    expect(setData.tags).toEqual(['climate']);

    // Get single annotation
    const getResult = await fulfillHostCall(hass, 'get_annotations', {
      entity_id: 'sensor.temp',
    }, store);
    const getData = JSON.parse(getResult.data);
    expect(getData.notes).toBe('Living room temp sensor');

    // Get all annotations
    const allResult = await fulfillHostCall(hass, 'get_annotations', {}, store);
    const allData = JSON.parse(allResult.data);
    expect(Object.keys(allData)).toHaveLength(1);
  });

  it('should delete annotation via host call', async () => {
    const { hass, store } = await mockHassWithStore({});

    await fulfillHostCall(hass, 'set_annotation', {
      entity_id: 'sensor.temp',
      notes: 'Test',
    }, store);

    const delResult = await fulfillHostCall(hass, 'delete_annotation', {
      entity_id: 'sensor.temp',
    }, store);
    expect(JSON.parse(delResult.data).deleted).toBe(true);

    const getResult = await fulfillHostCall(hass, 'get_annotations', {
      entity_id: 'sensor.temp',
    }, store);
    expect(JSON.parse(getResult.data)).toBeNull();
  });

  it('should set and get global notes', async () => {
    const { hass, store } = await mockHassWithStore({});

    await fulfillHostCall(hass, 'set_global_note', { text: 'Three floors' }, store);
    await fulfillHostCall(hass, 'set_global_note', { text: 'Ground floor = gf_' }, store);

    const result = await fulfillHostCall(hass, 'get_global_notes', {}, store);
    const data = JSON.parse(result.data);
    expect(data).toHaveLength(2);
    expect(data[0].text).toBe('Three floors');
  });

  it('should get and set tags', async () => {
    const { hass, store } = await mockHassWithStore({});

    await fulfillHostCall(hass, 'set_tags', {
      entity_id: 'sensor.temp',
      tags: ['kitchen', 'cyclic'],
    }, store);

    // Get all tags
    const allResult = await fulfillHostCall(hass, 'get_tags', {}, store);
    expect(JSON.parse(allResult.data)).toEqual(['cyclic', 'kitchen']);

    // Get entities by tag
    const byTagResult = await fulfillHostCall(hass, 'get_tags', { tag: 'kitchen' }, store);
    expect(JSON.parse(byTagResult.data)).toEqual(['sensor.temp']);
  });

  it('should enrich entities in get_state when store available', async () => {
    const { hass, store } = await mockHassWithStore({
      'sensor.temp': { state: '22.5' },
    });

    await store.setAnnotation('sensor.temp', 'Living room', ['climate']);

    const result = await fulfillHostCall(hass, 'get_state', {
      entity_id: 'sensor.temp',
    }, store);
    const data = JSON.parse(result.data);
    expect(data._annotation).toBeDefined();
    expect(data._annotation.notes).toBe('Living room');
  });

  it('should enrich entities in get_states when store available', async () => {
    const { hass, store } = await mockHassWithStore({
      'sensor.temp': { state: '22.5' },
      'sensor.humidity': { state: '60' },
    });

    await store.setAnnotation('sensor.temp', 'Temperature');

    const result = await fulfillHostCall(hass, 'get_states', { domain: 'sensor' }, store);
    const data = JSON.parse(result.data);
    const temp = data.find((e: Record<string, unknown>) => e.entity_id === 'sensor.temp');
    const humidity = data.find((e: Record<string, unknown>) => e.entity_id === 'sensor.humidity');
    expect(temp._annotation).toBeDefined();
    expect(humidity._annotation).toBeUndefined();
  });

  it('should return error when store not loaded', async () => {
    const hass = mockHass({});
    const result = await fulfillHostCall(hass, 'get_annotations', {});
    const data = JSON.parse(result.data);
    expect(data.error).toContain('not loaded');
  });
});

describe('isAnnotationWrite', () => {
  it('should return true for annotation write methods', () => {
    expect(isAnnotationWrite('set_annotation')).toBe(true);
    expect(isAnnotationWrite('delete_annotation')).toBe(true);
    expect(isAnnotationWrite('set_global_note')).toBe(true);
    expect(isAnnotationWrite('set_tags')).toBe(true);
  });

  it('should return false for annotation read methods', () => {
    expect(isAnnotationWrite('get_annotations')).toBe(false);
    expect(isAnnotationWrite('get_global_notes')).toBe(false);
    expect(isAnnotationWrite('get_tags')).toBe(false);
  });

  it('should return false for non-annotation methods', () => {
    expect(isAnnotationWrite('get_states')).toBe(false);
    expect(isAnnotationWrite('call_service')).toBe(false);
    expect(isAnnotationWrite('get_history')).toBe(false);
  });

  it('ANNOTATION_WRITE_METHODS should contain exactly 4 methods', () => {
    expect(ANNOTATION_WRITE_METHODS.size).toBe(4);
  });
});
