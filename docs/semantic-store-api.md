# Semantic Store — Storage API Reference

Signal Deck's **SemanticStore** provides a persistent per-user annotation layer for entity metadata, tags, and global notes. This document describes the Home Assistant APIs it uses for persistence and the data model it stores.

---

## Home Assistant WebSocket APIs

The semantic layer is stored via **Home Assistant's built-in frontend user data WebSocket API**. These are two WebSocket message types exposed through `hass.callWS()`:

### `frontend/get_user_data`

```ts
const result = await this.hass.callWS<{ value: SemanticData | null }>({
  type: 'frontend/get_user_data',
  key: 'signal_deck',
});
```

| Field | Value |
|---|---|
| **Message type** | `frontend/get_user_data` |
| **Parameter** | `key` — the storage key (`"signal_deck"`) |
| **Returns** | `{ value: <stored object> \| null }` — `null` on first use |
| **Called** | Once at card initialisation via `load()` |

Reads a JSON blob stored server-side, scoped to the current HA user.

### `frontend/set_user_data`

```ts
await this.hass.callWS({
  type: 'frontend/set_user_data',
  key: 'signal_deck',
  value: this.data,
});
```

| Field | Value |
|---|---|
| **Message type** | `frontend/set_user_data` |
| **Parameters** | `key` — storage key; `value` — the full `SemanticData` object |
| **Returns** | `{}` (empty acknowledgement) |
| **Called** | On every mutation via the private `_save()` method |

Writes the full JSON blob back to HA's server-side storage for the current user.

---

## Key Characteristics

| Property | Detail |
|---|---|
| **Storage key** | `"signal_deck"` |
| **Scope** | Per-user (tied to the logged-in HA user, not the device or browser) |
| **Durability** | Server-side — survives HA restarts and works across browsers |
| **Schema** | Versioned (`version: 1`) for future migration |
| **Strategy** | Full-document read/write (no partial updates — the entire `SemanticData` blob is replaced on every save) |
| **Caching** | Write-through — reads are synchronous against an in-memory copy; writes persist immediately to HA |

---

## Data Model (`SemanticData`)

```ts
interface SemanticData {
  version: 1;
  annotations: Record<string, EntityAnnotation>;
  global_notes: GlobalNote[];
}
```

### `EntityAnnotation`

Attached to a specific entity by `entity_id`.

```ts
interface EntityAnnotation {
  notes: string;       // Free-form note text
  tags: string[];      // Semantic tags (e.g. "kitchen", "cyclic", "appliance")
  related: string[];   // Entity IDs this one is related to
  updated: string;     // ISO 8601 timestamp of last update
}
```

### `GlobalNote`

A note not attached to any specific entity.

```ts
interface GlobalNote {
  text: string;        // Note text
  updated: string;     // ISO 8601 timestamp
}
```

### Example stored document

```json
{
  "version": 1,
  "annotations": {
    "sensor.temp": {
      "notes": "Living room temperature sensor",
      "tags": ["climate", "cyclic"],
      "related": ["sensor.humidity"],
      "updated": "2026-02-20T10:00:00Z"
    }
  },
  "global_notes": [
    {
      "text": "Three floors — ground floor sensors prefixed gf_",
      "updated": "2026-02-20T10:00:00Z"
    }
  ]
}
```

---

## Store Operations

### Lifecycle

| Method | Description |
|---|---|
| `new SemanticStore(hass)` | Create store instance with a `HomeAssistant` reference |
| `load()` | Load stored data from HA (call once at card init) |
| `set hassRef(hass)` | Update the hass reference (e.g. on reconnect) |
| `loaded` | Whether the store has been loaded from HA |

### Entity Annotations

| Method | Description | Persists |
|---|---|---|
| `getAnnotation(entityId)` | Get annotation for an entity, or `undefined` | No |
| `getAllAnnotations()` | Get all entity annotations (shallow copy) | No |
| `setAnnotation(entityId, notes?, tags?, related?)` | Set or merge annotation for an entity | Yes |
| `deleteAnnotation(entityId)` | Delete annotation; returns `true` if it existed | Yes |

`setAnnotation` **merges** with existing data — omitted fields are preserved from the previous annotation.

### Tags

| Method | Description | Persists |
|---|---|---|
| `setTags(entityId, tags)` | Set tags on an entity (creates annotation if needed) | Yes |
| `getEntitiesByTag(tag)` | Get all entity IDs that have a specific tag | No |
| `getAllTags()` | Get all unique tags across all annotations (sorted) | No |

### Global Notes

| Method | Description | Persists |
|---|---|---|
| `getGlobalNotes()` | Get all global notes (shallow copy) | No |
| `addGlobalNote(text)` | Add a global note | Yes |
| `deleteGlobalNote(index)` | Delete a global note by index; returns `true` if valid | Yes |

### Bulk / Context Helpers

| Method | Description |
|---|---|
| `getAll()` | Get the full `SemanticData` object (for serialization to Rust) |
| `buildContextSummary()` | Build a text summary for the analyst LLM; empty string if no annotations |
| `enrichEntity(entity)` | Mutate an entity state object by adding `_annotation` key if annotation exists |
| `annotationCount` | Number of entity annotations stored |
| `globalNoteCount` | Number of global notes stored |

---

## Architecture Notes

- **All HA I/O lives in TypeScript** — the store calls `hass.callWS()` and is part of the TypeScript host layer.
- **Rust receives data, not access** — the shell engine gets semantic data via `getAll()` passed across the WASM ABI as serialized JSON.
- **The analyst LLM** receives semantic context via `buildContextSummary()`, which formats annotations and global notes into a text block injected into the system prompt.
